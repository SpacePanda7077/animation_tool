/**
 * Maths for the Spine-style mesh editor: auto fill, outline tracing and weights. No Phaser in here.
 */
import {
    distToSegment,
    normalizeWeights,
    type BoneSegment,
    type Weight,
} from "./mesh-math";
import { pointInPolygon, selfIntersects } from "./mesh-segments";

type P = { x: number; y: number };

/** one colour per bound bone (by its place in the mesh's bone list) */
export const BONE_COLORS = [
    0xef5350, 0x42a5f5, 0x66bb6a, 0xffca28, 0xab47bc, 0x26c6da, 0xff7043,
    0x9ccc65, 0xec407a, 0x7e57c2,
];
export const boneColor = (i: number) => BONE_COLORS[i % BONE_COLORS.length];
export const cssColor = (c: number) => `#${c.toString(16).padStart(6, "0")}`;

/**
 * Points to put inside an outline: an even triangle lattice. `detail` 1..10 = how many.
 * Works in pixels (give the outline in pixels) so the spacing is the same in both directions.
 */
export function fillPoints(hull: P[], detail: number): P[] {
    if (detail <= 0 || hull.length < 3) return [];
    const xs = hull.map((p) => p.x);
    const ys = hull.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const step = Math.max(maxX - minX, maxY - minY) / (detail + 2);
    if (!(step > 0)) return [];
    const rowH = step * 0.866;
    const out: P[] = [];
    for (let row = 1, y = minY + rowH; y < maxY; row++, y += rowH) {
        for (
            let x = minX + (row % 2 ? step : step / 2);
            x < maxX;
            x += step
        ) {
            const p = { x, y };
            if (!pointInPolygon(p, hull)) continue;
            // not right against the outline: that only makes slivers
            const near = hull.some((a, i) => {
                const b = hull[(i + 1) % hull.length];
                return distToSegment(x, y, a.x, a.y, b.x, b.y) < step * 0.4;
            });
            if (!near) out.push(p);
        }
    }
    return out;
}

/** Douglas-Peucker on an open line */
function simplifyLine(pts: P[], eps: number): P[] {
    if (pts.length < 3) return pts;
    const a = pts[0];
    const b = pts[pts.length - 1];
    let far = 0;
    let at = 0;
    for (let i = 1; i < pts.length - 1; i++) {
        const d = distToSegment(pts[i].x, pts[i].y, a.x, a.y, b.x, b.y);
        if (d > far) {
            far = d;
            at = i;
        }
    }
    if (far <= eps) return [a, b];
    return [
        ...simplifyLine(pts.slice(0, at + 1), eps).slice(0, -1),
        ...simplifyLine(pts.slice(at), eps),
    ];
}

function simplifyLoop(loop: P[], eps: number): P[] {
    // split the loop at the point farthest from the start, then simplify both halves
    let split = 0;
    let far = -1;
    loop.forEach((p, i) => {
        const d = Math.hypot(p.x - loop[0].x, p.y - loop[0].y);
        if (d > far) {
            far = d;
            split = i;
        }
    });
    return [
        ...simplifyLine(loop.slice(0, split + 1), eps).slice(0, -1),
        ...simplifyLine([...loop.slice(split), loop[0]], eps).slice(0, -1),
    ];
}

/**
 * An outline around the visible part of a picture. `opaque(px, py)` answers for a w x h grid.
 * Returns points in grid units (the biggest visible piece), or null if nothing is visible.
 * The outline is grown by `pad` cells so it doesn't cut into the edge of the art.
 */
export function traceOutline(
    w: number,
    h: number,
    opaque: (x: number, y: number) => boolean,
    pad = 2,
    maxPoints = 40,
): P[] | null {
    const solid = new Set<number>();
    const W = w + 1;
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            if (!opaque(x, y)) continue;
            for (let dy = -pad; dy <= pad; dy++)
                for (let dx = -pad; dx <= pad; dx++) {
                    const nx = x + dx;
                    const ny = y + dy;
                    if (nx >= 0 && ny >= 0 && nx < w && ny < h)
                        solid.add(ny * W + nx);
                }
        }
    const has = (x: number, y: number) =>
        x >= 0 && y >= 0 && x < w && y < h && solid.has(y * W + x);

    // the sides of solid cells that face empty ones, as arrows with the solid side on the right
    const next = new Map<number, number[]>();
    const add = (x1: number, y1: number, x2: number, y2: number) => {
        const k = y1 * W + x1;
        (next.get(k) ?? next.set(k, []).get(k)!).push(y2 * W + x2);
    };
    for (const k of solid) {
        const x = k % W;
        const y = Math.floor(k / W);
        if (!has(x, y - 1)) add(x, y, x + 1, y);
        if (!has(x + 1, y)) add(x + 1, y, x + 1, y + 1);
        if (!has(x, y + 1)) add(x + 1, y + 1, x, y + 1);
        if (!has(x - 1, y)) add(x, y + 1, x, y);
    }

    let best: P[] | null = null;
    let bestArea = 0;
    for (const start of next.keys()) {
        while (next.get(start)?.length) {
            const loop: P[] = [];
            let k = start;
            do {
                loop.push({ x: k % W, y: Math.floor(k / W) });
                const to = next.get(k)?.pop();
                if (to === undefined) break;
                k = to;
            } while (k !== start);
            let area = 0;
            loop.forEach((a, i) => {
                const b = loop[(i + 1) % loop.length];
                area += a.x * b.y - b.x * a.y;
            });
            // outer loops run one way round, holes the other
            if (area > bestArea) {
                bestArea = area;
                best = loop;
            }
        }
    }
    if (!best) return null;

    let result = best;
    for (let eps = 1.2; eps < Math.max(w, h); eps *= 1.3) {
        const s = simplifyLoop(best, eps);
        if (s.length < 3) break;
        if (selfIntersects(s)) continue;
        result = s;
        if (s.length <= maxPoints) break;
    }
    return result;
}

/** do the bones (given root first) form one line, each starting where the one before ends? */
const isLine = (segs: BoneSegment[]) =>
    segs.every(
        (s, i) =>
            i === 0 || Math.hypot(s.ax - segs[i - 1].bx, s.ay - segs[i - 1].by) < 1,
    );

/** weights by distance, for bones that don't form one line (e.g. a body with arms) */
export function distanceWeights(
    points: P[],
    segs: BoneSegment[],
    power = 4,
): Weight[][] {
    return points.map((p) => {
        const d = segs.map((s) =>
            distToSegment(p.x, p.y, s.ax, s.ay, s.bx, s.by),
        );
        const min = Math.max(1, Math.min(...d));
        return normalizeWeights(
            segs.map((s, i) => ({
                boneId: s.id,
                weight: Math.pow(min / Math.max(1, d[i]), power),
            })),
        );
    });
}

export { isLine };

/** brush: raise (amount > 0) or lower one bone's share; the other bones take up the difference */
export function paintWeight(
    weights: Weight[],
    boneId: string,
    amount: number,
): Weight[] {
    if (weights.length === 0)
        return amount > 0 ? [{ boneId, weight: 1 }] : weights;
    const old = weights.find((w) => w.boneId === boneId)?.weight ?? 0;
    const others = weights.filter((w) => w.boneId !== boneId);
    const rest = others.reduce((s, w) => s + w.weight, 0);
    if (rest < 1e-6) return [{ boneId, weight: 1 }]; // nobody else to hand it to
    const now = Math.max(0, Math.min(1, old + amount));
    return normalizeWeights(
        [
            { boneId, weight: now },
            ...others.map((w) => ({
                boneId: w.boneId,
                weight: (w.weight / rest) * (1 - now),
            })),
        ],
    );
}

/** every vertex moves half way to the average of the vertices it shares a triangle with */
export function smoothWeights(
    weights: Weight[][],
    tris: number[],
): Weight[][] {
    const around = weights.map(() => new Set<number>());
    for (let t = 0; t < tris.length; t += 3)
        for (let i = 0; i < 3; i++) {
            const a = tris[t + i];
            const b = tris[t + ((i + 1) % 3)];
            around[a].add(b);
            around[b].add(a);
        }
    return weights.map((own, i) => {
        if (!around[i].size) return own;
        const acc = new Map<string, number>();
        const put = (ws: Weight[], share: number) => {
            for (const w of ws)
                acc.set(w.boneId, (acc.get(w.boneId) ?? 0) + w.weight * share);
        };
        put(own, 0.5);
        for (const n of around[i]) put(weights[n], 0.5 / around[i].size);
        return normalizeWeights(
            [...acc].map(([boneId, weight]) => ({ boneId, weight })),
        );
    });
}
