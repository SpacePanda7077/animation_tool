/**
 * Outline meshes: you draw the shape, and it is cut into slices across a bone chain so it bends like a bendy bone.
 * No Phaser in here (so it can be tested on its own).
 */
import { barycentric, edgeKey, type BoneSegment } from "./mesh-math";

type P = { x: number; y: number };

const cross = (a: P, b: P, c: P) =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);

export const segmentsCross = (a: P, b: P, c: P, d: P) =>
    cross(a, b, c) * cross(a, b, d) < -1e-12 &&
    cross(c, d, a) * cross(c, d, b) < -1e-12;

export function pointInPolygon(p: P, poly: P[]): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i];
        const b = poly[j];
        if (
            a.y > p.y !== b.y > p.y &&
            p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
        )
            inside = !inside;
    }
    return inside;
}

/** true if two sides of the outline cross each other */
export function selfIntersects(poly: P[]): boolean {
    const n = poly.length;
    for (let i = 0; i < n; i++)
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue;
            if (
                segmentsCross(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n])
            )
                return true;
        }
    return false;
}

/**
 * Cut the outline across the bones: `perBone` slices for every bone.
 * Everything is in world space. Returns all points (the drawn ones first, then the new ones on the outline),
 * the outline as indices in order, and the cuts as pairs of indices.
 */
export function sliceOutline(
    drawn: P[],
    chain: BoneSegment[],
    perBone: number,
): { points: P[]; outline: number[]; cuts: [number, number][] } {
    const points: P[] = drawn.map((p) => ({ x: p.x, y: p.y }));
    let outline = drawn.map((_, i) => i);
    const cuts: [number, number][] = [];
    const n = chain.length;
    const per = Math.max(1, Math.round(perBone));

    const dirs = chain.map((s) => {
        const len = Math.hypot(s.bx - s.ax, s.by - s.ay) || 1;
        return { x: (s.bx - s.ax) / len, y: (s.by - s.ay) / len };
    });

    for (let k = 0; k <= n * per; k++) {
        const i = Math.min(n - 1, Math.floor(k / per));
        const t = k / per - i;
        const s = chain[i];
        const c = { x: s.ax + (s.bx - s.ax) * t, y: s.ay + (s.by - s.ay) * t };
        let d = dirs[i];
        // at a joint, cut half way between the two bones
        if (t === 0 && i > 0)
            d = { x: d.x + dirs[i - 1].x, y: d.y + dirs[i - 1].y };
        const len = Math.hypot(d.x, d.y);
        if (len < 1e-6) continue;
        const nx = -d.y / len;
        const ny = d.x / len;

        // where the cut line meets the outline: at = distance along the line from the bone
        const hits: { at: number; edge: number; along: number }[] = [];
        for (let e = 0; e < outline.length; e++) {
            const a = points[outline[e]];
            const b = points[outline[(e + 1) % outline.length]];
            // which side of the (endless) line through c, along (nx, ny)
            const sa = (a.x - c.x) * ny - (a.y - c.y) * nx;
            const sb = (b.x - c.x) * ny - (b.y - c.y) * nx;
            if (sa >= 0 === sb >= 0) continue;
            const along = sa / (sa - sb);
            const x = a.x + (b.x - a.x) * along;
            const y = a.y + (b.y - a.y) * along;
            hits.push({ at: (x - c.x) * nx + (y - c.y) * ny, edge: e, along });
        }
        hits.sort((p, q) => p.at - q.at);

        // pairs of hits are the inside stretches; take the one the bone runs through (or the nearest)
        let best = -1;
        let bestD = Infinity;
        for (let h = 0; h + 1 < hits.length; h += 2) {
            const away = Math.max(0, hits[h].at, -hits[h + 1].at);
            // a bone far outside the shape does not cut it
            if (away > (hits[h + 1].at - hits[h].at) / 2) continue;
            if (away < bestD) {
                bestD = away;
                best = h;
            }
        }
        if (best < 0) continue;

        const ends = [hits[best], hits[best + 1]].map((h) => {
            const ia = outline[h.edge];
            const ib = outline[(h.edge + 1) % outline.length];
            const a = points[ia];
            const b = points[ib];
            const p = {
                x: a.x + (b.x - a.x) * h.along,
                y: a.y + (b.y - a.y) * h.along,
            };
            // very close to a point that is already there: use that one
            const near = Math.max(0.5, dist(a, b) * 0.02);
            const reuse = dist(p, a) < near ? ia : dist(p, b) < near ? ib : -1;
            return { p, reuse, after: ia };
        });

        const [A, B] = ends.map((e) => (e.reuse >= 0 ? points[e.reuse] : e.p));
        // tight bends: never let two cuts cross
        if (cuts.some(([u, v]) => segmentsCross(A, B, points[u], points[v])))
            continue;

        const ids = ends.map((e) => {
            if (e.reuse >= 0) return e.reuse;
            const id = points.push(e.p) - 1;
            const at = outline.indexOf(e.after);
            outline = [...outline.slice(0, at + 1), id, ...outline.slice(at + 1)];
            return id;
        });
        const [u, v] = ids;
        const iu = outline.indexOf(u);
        const iv = outline.indexOf(v);
        const gap = Math.abs(iu - iv);
        // not a cut if both ends are the same point or already neighbours on the outline
        if (u === v || gap === 1 || gap === outline.length - 1) continue;
        if (!cuts.some(([a, b]) => edgeKey(a, b) === edgeKey(u, v)))
            cuts.push([u, v]);
    }
    return { points, outline, cuts };
}

/** the smallest angle's cosine, negated: bigger = better shaped triangle */
function shape(a: P, b: P, c: P): number {
    const la = dist(b, c);
    const lb = dist(c, a);
    const lc = dist(a, b);
    const cos = (x: number, y: number, z: number) =>
        (y * y + z * z - x * x) / (2 * y * z || 1);
    return -Math.max(cos(la, lb, lc), cos(lb, lc, la), cos(lc, la, lb));
}

/** ear clipping of a simple polygon given as indices; always takes the best shaped ear first */
function earClip(points: P[], poly: number[], out: number[]) {
    let area = 0;
    for (let i = 0; i < poly.length; i++) {
        const a = points[poly[i]];
        const b = points[poly[(i + 1) % poly.length]];
        area += a.x * b.y - b.x * a.y;
    }
    const sign = area >= 0 ? 1 : -1;
    const left = [...poly];
    while (left.length >= 3) {
        let best = -1;
        let bestQ = -Infinity;
        for (let i = 0; i < left.length; i++) {
            const ia = left[(i + left.length - 1) % left.length];
            const ib = left[i];
            const ic = left[(i + 1) % left.length];
            const a = points[ia];
            const b = points[ib];
            const c = points[ic];
            if (cross(a, b, c) * sign <= 1e-12) continue;
            const blocked = left.some((j) => {
                if (j === ia || j === ib || j === ic) return false;
                const p = points[j];
                return (
                    cross(a, b, p) * sign >= -1e-12 &&
                    cross(b, c, p) * sign >= -1e-12 &&
                    cross(c, a, p) * sign >= -1e-12
                );
            });
            if (blocked) continue;
            const q = shape(a, b, c);
            if (q > bestQ) {
                bestQ = q;
                best = i;
            }
        }
        if (best < 0) break; // only flat corners (or a broken outline) left
        out.push(
            left[(best + left.length - 1) % left.length],
            left[best],
            left[(best + 1) % left.length],
        );
        left.splice(best, 1);
    }
}

/**
 * Triangles for an outline mesh: the outline is split along the forced edges (the cuts), every piece is
 * filled on its own, and vertices inside the shape are then worked in.
 */
export function triangulateOutline(
    points: P[],
    outline: number[],
    edges: [number, number][],
): number[] {
    let pieces: number[][] = [outline];
    for (const [u, v] of edges) {
        const k = pieces.findIndex((piece) => {
            const i = piece.indexOf(u);
            const j = piece.indexOf(v);
            if (i < 0 || j < 0) return false;
            const gap = Math.abs(i - j);
            if (gap <= 1 || gap === piece.length - 1) return false;
            const a = points[u];
            const b = points[v];
            const poly = piece.map((id) => points[id]);
            return (
                pointInPolygon({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, poly) &&
                !poly.some((p, n) =>
                    segmentsCross(a, b, p, poly[(n + 1) % poly.length]),
                )
            );
        });
        if (k < 0) continue;
        const piece = pieces[k];
        const [i, j] = [piece.indexOf(u), piece.indexOf(v)].sort((a, b) => a - b);
        pieces = [
            ...pieces.slice(0, k),
            piece.slice(i, j + 1),
            [...piece.slice(j), ...piece.slice(0, i + 1)],
            ...pieces.slice(k + 1),
        ];
    }

    let tris: number[] = [];
    for (const piece of pieces) earClip(points, piece, tris);

    // vertices that are not on the outline: split the triangle(s) they land in
    const onOutline = new Set(outline);
    for (let p = 0; p < points.length; p++) {
        if (onOutline.has(p)) continue;
        const next: number[] = [];
        for (let t = 0; t < tris.length; t += 3) {
            const v = [tris[t], tris[t + 1], tris[t + 2]];
            const w = barycentric(points[p], points[v[0]], points[v[1]], points[v[2]]);
            if (!w || w.some((c) => c < -1e-9)) {
                next.push(...v);
                continue;
            }
            // one new triangle per side, except a side the point sits on
            for (let s = 0; s < 3; s++)
                if (w[(s + 2) % 3] > 1e-9) next.push(v[s], v[(s + 1) % 3], p);
        }
        tris = next;
    }
    return relax(points, tris, outline, edges);
}

/** flip inner edges until the triangles are as well shaped as they can be (outline and forced edges stay) */
function relax(
    points: P[],
    tris: number[],
    outline: number[],
    edges: [number, number][],
): number[] {
    const fixed = new Set(edges.map(([a, b]) => edgeKey(a, b)));
    outline.forEach((a, i) =>
        fixed.add(edgeKey(a, outline[(i + 1) % outline.length])),
    );
    const t: number[][] = [];
    for (let i = 0; i < tris.length; i += 3)
        t.push([tris[i], tris[i + 1], tris[i + 2]]);

    const angle = (at: number, a: number, b: number) => {
        const p = points[at];
        const ux = points[a].x - p.x;
        const uy = points[a].y - p.y;
        const vx = points[b].x - p.x;
        const vy = points[b].y - p.y;
        return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
    };

    for (let pass = 0; pass < 50; pass++) {
        let flipped = false;
        const owner = new Map<string, number>();
        const touched = new Set<number>();
        for (let i = 0; i < t.length; i++) {
            for (let s = 0; s < 3; s++) {
                const a = t[i][s];
                const b = t[i][(s + 1) % 3];
                const key = edgeKey(a, b);
                const j = owner.get(key);
                if (j === undefined) {
                    owner.set(key, i);
                    continue;
                }
                if (fixed.has(key) || touched.has(i) || touched.has(j)) continue;
                const c = t[i][(s + 2) % 3];
                const d = t[j].find((v) => v !== a && v !== b);
                if (d === undefined) continue;
                if (angle(c, a, b) + angle(d, a, b) <= Math.PI + 1e-6) continue;
                // only a convex pair can be flipped
                if (!segmentsCross(points[a], points[b], points[c], points[d]))
                    continue;
                const turn = Math.sign(cross(points[a], points[b], points[c]));
                const make = (x: number, y: number, z: number) =>
                    Math.sign(cross(points[x], points[y], points[z])) === turn
                        ? [x, y, z]
                        : [x, z, y];
                t[i] = make(c, d, a);
                t[j] = make(c, d, b);
                touched.add(i).add(j);
                flipped = true;
                break;
            }
        }
        if (!flipped) break;
    }
    return t.flat();
}
