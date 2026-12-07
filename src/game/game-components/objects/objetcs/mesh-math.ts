/**
 * The maths behind skinned meshes, with no Phaser in it (so it can be tested on its own).
 *
 * Vertices live in the mesh's UNIT space: x, y in -0.5..0.5 across the rectangle (0, 0 = its center, +y down),
 * and u, v are the matching texture coordinates (0..1, v = 0 at the top of the image). Because the vertices are
 * relative to the rectangle, resizing the rectangle resizes the mesh with it.
 */

/** one bone's pull on a vertex (the weights of a vertex should add up to 1) */
export type Weight = { boneId: string; weight: number };

export type GridVertex = { x: number; y: number; u: number; v: number };

/** a bone as a line segment in world space (pivot -> tip) */
export type BoneSegment = {
    id: string;
    ax: number;
    ay: number;
    bx: number;
    by: number;
};

export const MAX_GRID = 30;

/** (cols + 1) x (rows + 1) vertices, two triangles per cell; `tris` holds 3 vertex indices per triangle */
export function makeGrid(
    cols: number,
    rows: number,
): { verts: GridVertex[]; tris: number[] } {
    const verts: GridVertex[] = [];
    for (let j = 0; j <= rows; j++) {
        for (let i = 0; i <= cols; i++) {
            const u = i / cols;
            const v = j / rows;
            verts.push({ x: u - 0.5, y: v - 0.5, u, v });
        }
    }
    const tris: number[] = [];
    const stride = cols + 1;
    for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
            const a = j * stride + i;
            const b = a + 1;
            const c = a + stride;
            const d = c + 1;
            tris.push(a, b, c, b, d, c);
        }
    }
    return { verts, tris };
}

/** distance from a point to a line segment */
export function distToSegment(
    px: number,
    py: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
): number {
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t =
        len2 < 1e-9
            ? 0
            : Math.max(
                  0,
                  Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2),
              );
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Bendy-bone weights. `chain` is the bones of one bendy chain in order (root first), as line segments in world
 * space (setup pose). Every point is projected onto the chain; where it lands decides which bones pull on it:
 *
 *  - Each bone has its full say at the middle of its own segment.
 *  - Between two neighbouring middles the pull passes smoothly from one bone to the next, so the picture bends
 *    like a rope instead of folding at the joints.
 *  - Before the first middle / after the last one the end bone has it all.
 *
 * A point never gets more than two bones, and the two weights add up to 1. No painting needed.
 */
export function chainWeights(
    points: { x: number; y: number }[],
    chain: BoneSegment[],
): Weight[][] {
    const n = chain.length;
    if (n === 0) return points.map(() => []);
    if (n === 1) return points.map(() => [{ boneId: chain[0].id, weight: 1 }]);

    return points.map((p) => {
        // where along the chain is the closest point? u = segment index + how far along that segment (0..1)
        let bestD = Infinity;
        let u = 0;
        for (let i = 0; i < n; i++) {
            const s = chain[i];
            const dx = s.bx - s.ax;
            const dy = s.by - s.ay;
            const len2 = dx * dx + dy * dy;
            const t =
                len2 < 1e-9
                    ? 0
                    : Math.max(
                          0,
                          Math.min(
                              1,
                              ((p.x - s.ax) * dx + (p.y - s.ay) * dy) / len2,
                          ),
                      );
            const d = Math.hypot(p.x - (s.ax + t * dx), p.y - (s.ay + t * dy));
            if (d < bestD) {
                bestD = d;
                u = i + t;
            }
        }

        // u is measured in segments; the middle of bone k is at k + 0.5
        const m = u - 0.5;
        if (m <= 0) return [{ boneId: chain[0].id, weight: 1 }];
        if (m >= n - 1) return [{ boneId: chain[n - 1].id, weight: 1 }];
        const k = Math.floor(m);
        const f = m - k;
        if (f < 1e-4) return [{ boneId: chain[k].id, weight: 1 }];
        return [
            { boneId: chain[k].id, weight: 1 - f },
            { boneId: chain[k + 1].id, weight: f },
        ];
    });
}

/** a world point -> the bone's own frame (origin = its pivot, x axis along the bone) */
export function toBoneLocal(
    wx: number,
    wy: number,
    pivotX: number,
    pivotY: number,
    angle: number,
): { x: number; y: number } {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const dx = wx - pivotX;
    const dy = wy - pivotY;
    return { x: dx * c + dy * s, y: -dx * s + dy * c };
}

/** a point in the bone's own frame -> world */
export function fromBoneLocal(
    lx: number,
    ly: number,
    pivotX: number,
    pivotY: number,
    angle: number,
): { x: number; y: number } {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return { x: pivotX + lx * c - ly * s, y: pivotY + lx * s + ly * c };
}

// ---------------------------------------------------------------------------
// Triangulation
// ---------------------------------------------------------------------------

/** a vertex this close to the picture's outline (in unit space) is moved onto it, so the outline never gets slivers */
export const SNAP = 0.005;

/** keep a vertex inside the picture (-0.5..0.5) and snap it onto the outline when it is nearly there */
export function snapUnit(x: number, y: number): { x: number; y: number } {
    const f = (v: number) => {
        const c = Math.max(-0.5, Math.min(0.5, v));
        if (0.5 - Math.abs(c) < SNAP) return Math.sign(c || 1) * 0.5;
        return c;
    };
    return { x: f(x), y: f(y) };
}

/** the four corners of the picture hold the outline: they can be neither moved nor deleted */
export const isCorner = (x: number, y: number) =>
    Math.abs(Math.abs(x) - 0.5) < 1e-9 && Math.abs(Math.abs(y) - 0.5) < 1e-9;

type P2 = { x: number; y: number };

/**
 * Delaunay triangulation of a point set (Bowyer-Watson). Returns 3 point indices per triangle covering the convex
 * hull of the points. Points on top of an earlier point are skipped (they end up in no triangle).
 */
export function delaunay(pts: P2[]): number[] {
    const n = pts.length;
    if (n < 3) return [];

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
    }
    const d = Math.max(maxX - minX, maxY - minY, 1e-6);
    const mx = (minX + maxX) / 2;
    const my = (minY + maxY) / 2;
    // The super triangle stands in for "infinity". It has to be much bigger than any hull sliver's circumcircle:
    // a vertex that is 0.5% of the image from the outline needs k > 50 (see snapUnit, which keeps vertices out of that zone).
    const k = 200;
    const P: P2[] = [
        ...pts,
        { x: mx - k * d, y: my - d },
        { x: mx, y: my + k * d },
        { x: mx + k * d, y: my - d },
    ];

    // Triangles are kept counter-clockwise so the in-circle test below has a known sign.
    // (A determinant test instead of a stored circumcircle: slivers have enormous circumcircles that lose precision.)
    type Tri = { a: number; b: number; c: number; flat: boolean };
    const orient = (a: number, b: number, c: number) =>
        (P[b].x - P[a].x) * (P[c].y - P[a].y) -
        (P[b].y - P[a].y) * (P[c].x - P[a].x);
    const make = (a: number, b: number, c: number): Tri => {
        const o = orient(a, b, c);
        return o < 0
            ? { a, b: c, c: b, flat: false }
            : { a, b, c, flat: o < 1e-14 };
    };
    const inCircle = (t: Tri, p: P2) => {
        const A = P[t.a];
        const B = P[t.b];
        const C = P[t.c];
        const ax = A.x - p.x;
        const ay = A.y - p.y;
        const bx = B.x - p.x;
        const by = B.y - p.y;
        const cx = C.x - p.x;
        const cy = C.y - p.y;
        const det =
            (ax * ax + ay * ay) * (bx * cy - cx * by) -
            (bx * bx + by * by) * (ax * cy - cx * ay) +
            (cx * cx + cy * cy) * (ax * by - bx * ay);
        return det > 1e-14;
    };

    let tris: Tri[] = [make(n, n + 1, n + 2)];
    const seen: P2[] = [];

    for (let i = 0; i < n; i++) {
        const p = P[i];
        if (seen.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 1e-9)) continue;
        seen.push(p);

        const keep: Tri[] = [];
        const edges = new Map<string, [number, number, number]>(); // key -> [u, v, count]
        for (const t of tris) {
            if (!t.flat && !inCircle(t, p)) {
                keep.push(t);
                continue;
            }
            for (const [u, v] of [
                [t.a, t.b],
                [t.b, t.c],
                [t.c, t.a],
            ]) {
                const key = u < v ? `${u}_${v}` : `${v}_${u}`;
                const e = edges.get(key);
                if (e) e[2]++;
                else edges.set(key, [u, v, 1]);
            }
        }
        tris = keep;
        for (const [u, v, count] of edges.values())
            if (count === 1) tris.push(make(u, v, i));
    }

    const out: number[] = [];
    for (const t of tris) {
        if (t.a >= n || t.b >= n || t.c >= n) continue;
        const A = P[t.a];
        const B = P[t.b];
        const C = P[t.c];
        const area =
            Math.abs((B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y)) / 2;
        if (area < 1e-12) continue;
        out.push(t.a, t.b, t.c);
    }
    return out;
}

/** ordered edge key so (a,b) and (b,a) are the same */
export function edgeKey(a: number, b: number): string {
    return a < b ? `${a},${b}` : `${b},${a}`;
}

/** true if segments ab and cd properly cross (share an interior point) */
export function segmentsCross(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    cx: number,
    cy: number,
    dx: number,
    dy: number,
): boolean {
    const orient = (
        px: number,
        py: number,
        qx: number,
        qy: number,
        rx: number,
        ry: number,
    ) => (qy - py) * (rx - qx) - (qx - px) * (ry - qy);
    const o1 = orient(ax, ay, bx, by, cx, cy);
    const o2 = orient(ax, ay, bx, by, dx, dy);
    const o3 = orient(cx, cy, dx, dy, ax, ay);
    const o4 = orient(cx, cy, dx, dy, bx, by);
    // proper intersection only (ignore shared endpoints)
    if (Math.abs(o1) < 1e-14 || Math.abs(o2) < 1e-14) return false;
    if (Math.abs(o3) < 1e-14 || Math.abs(o4) < 1e-14) return false;
    return o1 > 0 !== o2 > 0 && o3 > 0 !== o4 > 0;
}

/**
 * Delaunay triangulation that also keeps the given constrained edges.
 * Constraints that cross each other or sit outside the point set are skipped.
 * Implementation: unconstrained Delaunay, then force each constraint in with edge flips.
 */
export function constrainedDelaunay(
    pts: P2[],
    constraints: [number, number][],
): number[] {
    let tris = delaunay(pts);
    if (tris.length === 0 || constraints.length === 0) return tris;

    const n = pts.length;
    const hasEdge = (a: number, b: number, list: number[]) => {
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        for (let t = 0; t < list.length; t += 3) {
            const v = [list[t], list[t + 1], list[t + 2]];
            for (let i = 0; i < 3; i++) {
                const u = v[i];
                const w = v[(i + 1) % 3];
                if (Math.min(u, w) === lo && Math.max(u, w) === hi) return true;
            }
        }
        return false;
    };

    // find the two triangles that share edge (u,v); returns [opp0, opp1] or null
    const opposites = (
        u: number,
        v: number,
        list: number[],
    ): [number, number] | null => {
        const found: number[] = [];
        for (let t = 0; t < list.length; t += 3) {
            const a = list[t];
            const b = list[t + 1];
            const c = list[t + 2];
            const verts = [a, b, c];
            if (
                verts.includes(u) &&
                verts.includes(v) &&
                verts.filter((x) => x !== u && x !== v).length === 1
            ) {
                found.push(verts.find((x) => x !== u && x !== v)!);
            }
        }
        return found.length === 2 ? [found[0], found[1]] : null;
    };

    // an edge that is itself a constraint must never be flipped away again
    const protectedKeys = new Set(constraints.map(([a, b]) => edgeKey(a, b)));

    for (const [ca, cb] of constraints) {
        if (
            ca === cb ||
            ca < 0 ||
            cb < 0 ||
            ca >= n ||
            cb >= n ||
            hasEdge(ca, cb, tris)
        )
            continue;

        // flip edges that cross the constraint until (ca,cb) is present or we give up
        for (let guard = 0; guard < 256 && !hasEdge(ca, cb, tris); guard++) {
            let flipped = false;
            for (let t = 0; t < tris.length && !flipped; t += 3) {
                const a = tris[t];
                const b = tris[t + 1];
                const c = tris[t + 2];
                const edges: [number, number][] = [
                    [a, b],
                    [b, c],
                    [c, a],
                ];
                for (const [u, v] of edges) {
                    if (protectedKeys.has(edgeKey(u, v))) continue;
                    if (
                        !segmentsCross(
                            pts[ca].x,
                            pts[ca].y,
                            pts[cb].x,
                            pts[cb].y,
                            pts[u].x,
                            pts[u].y,
                            pts[v].x,
                            pts[v].y,
                        )
                    )
                        continue;
                    const opp = opposites(u, v, tris);
                    if (!opp) continue;
                    const [p, q] = opp;
                    // a flip is only valid when the quad u-p-v-q is convex, i.e. pq really crosses uv.
                    // Otherwise it would fold a triangle over its neighbour: try another crossing edge first.
                    if (
                        !segmentsCross(
                            pts[p].x,
                            pts[p].y,
                            pts[q].x,
                            pts[q].y,
                            pts[u].x,
                            pts[u].y,
                            pts[v].x,
                            pts[v].y,
                        )
                    )
                        continue;
                    // flip uv -> pq: replace the two triangles (u,v,p) and (u,v,q) with (p,q,u) and (p,q,v)
                    const next: number[] = [];
                    for (let i = 0; i < tris.length; i += 3) {
                        const ta = tris[i];
                        const tb = tris[i + 1];
                        const tc = tris[i + 2];
                        const set = new Set([ta, tb, tc]);
                        const isUVP =
                            set.has(u) &&
                            set.has(v) &&
                            set.has(p) &&
                            set.size === 3;
                        const isUVQ =
                            set.has(u) &&
                            set.has(v) &&
                            set.has(q) &&
                            set.size === 3;
                        if (isUVP || isUVQ) continue;
                        next.push(ta, tb, tc);
                    }
                    next.push(p, q, u, p, q, v);
                    tris = next;
                    flipped = true;
                    break;
                }
            }
            if (!flipped) break; // cannot force this constraint (e.g. crosses another constraint)
        }
    }
    return tris;
}

// ---------------------------------------------------------------------------
// Outline (hull) meshes, Spine-style
// ---------------------------------------------------------------------------

/** is the point inside the polygon (even-odd rule) */
export function pointInPolygon(p: P2, poly: P2[]): boolean {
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

/** true if two edges of the closed polygon cross each other (a figure-8, for example) */
export function polygonSelfIntersects(poly: P2[]): boolean {
    const n = poly.length;
    if (n < 4) return false;
    for (let i = 0; i < n; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % n];
        for (let j = i + 1; j < n; j++) {
            if (j === i + 1 || (i === 0 && j === n - 1)) continue; // neighbours share a vertex
            const c = poly[j];
            const d = poly[(j + 1) % n];
            if (segmentsCross(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y))
                return true;
        }
    }
    return false;
}

/** unsigned area of a polygon */
export function polygonArea(poly: P2[]): number {
    let a = 0;
    for (let i = 0; i < poly.length; i++) {
        const p = poly[i];
        const q = poly[(i + 1) % poly.length];
        a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a) / 2;
}

/**
 * Triangulate only the inside of an outline. `hull` lists the point indices around the outline in order.
 * The outline edges (and any extra forced edges) are kept, and every triangle whose centre lies outside
 * the outline is thrown away. Works for concave outlines too.
 */
export function triangulateInHull(
    pts: P2[],
    hull: number[],
    extra: [number, number][] = [],
): number[] {
    const ring = hull.map((i) => pts[i]);
    const boundary: [number, number][] = hull.map((h, i) => [
        h,
        hull[(i + 1) % hull.length],
    ]);
    const tris = constrainedDelaunay(pts, [...boundary, ...extra]);
    const out: number[] = [];
    for (let t = 0; t < tris.length; t += 3) {
        const A = pts[tris[t]];
        const B = pts[tris[t + 1]];
        const C = pts[tris[t + 2]];
        const centre = { x: (A.x + B.x + C.x) / 3, y: (A.y + B.y + C.y) / 3 };
        if (pointInPolygon(centre, ring))
            out.push(tris[t], tris[t + 1], tris[t + 2]);
    }
    return out;
}

/**
 * What the "Generate" button does: from the outline the user drew, make the vertices of a mesh.
 *
 *  - every outline edge longer than the spacing gets extra vertices along it (`auto[i]` is true for those),
 *    so the border is as fine as the inside;
 *  - the inside is filled with an offset (hexagonal) lattice of points, which triangulates into
 *    nicely shaped, even triangles. Lattice points too close to the border are left out so no slivers form.
 *
 * `outline` is in unit space (-0.5..0.5); width / height are the rectangle's size in world units, so the
 * spacing is the same in x and y. `detail` is roughly how many vertices fit across the longest side.
 * The first `hullCount` returned points are the outline (in order), the rest are interior points.
 */
export function generateHullMesh(
    outline: P2[],
    width: number,
    height: number,
    detail: number,
): { points: P2[]; auto: boolean[]; hullCount: number } {
    const W = Math.max(width, 1e-6);
    const H = Math.max(height, 1e-6);
    const s = Math.max(W, H) / Math.max(1, detail);
    const px = outline.map((p) => ({ x: p.x * W, y: p.y * H }));

    // the border: the user's points plus however many extra ones keep every gap <= s
    const ring: P2[] = [];
    const auto: boolean[] = [];
    for (let i = 0; i < px.length; i++) {
        const a = px[i];
        const b = px[(i + 1) % px.length];
        const k = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / s));
        for (let j = 0; j < k; j++) {
            const t = j / k;
            ring.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
            auto.push(j > 0);
        }
    }

    // the inside
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of ring) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
    }
    const rowH = (s * Math.sqrt(3)) / 2;
    const minGap = s * 0.6;
    const inner: P2[] = [];
    for (
        let r = 0, y = minY + rowH / 2;
        y < maxY && inner.length < 4000;
        y += rowH, r++
    ) {
        for (let x = minX + (r % 2 ? s : s / 2); x < maxX; x += s) {
            const p = { x, y };
            if (!pointInPolygon(p, ring)) continue;
            let near = Infinity;
            for (let i = 0; i < ring.length && near >= minGap; i++) {
                const a = ring[i];
                const b = ring[(i + 1) % ring.length];
                near = Math.min(near, distToSegment(x, y, a.x, a.y, b.x, b.y));
            }
            if (near >= minGap) inner.push(p);
        }
    }

    const toUnit = (p: P2) => ({
        x: Math.max(-0.5, Math.min(0.5, p.x / W)),
        y: Math.max(-0.5, Math.min(0.5, p.y / H)),
    });
    return {
        points: [...ring, ...inner].map(toUnit),
        auto,
        hullCount: ring.length,
    };
}

// ---------------------------------------------------------------------------
// Bend zones: you choose where (and how softly) a joint bends
// ---------------------------------------------------------------------------

/** a bend zone with its world geometry worked out, ready to evaluate */
export type ResolvedZone = {
    /** the upper bone of the joint (stays rigid before the zone) */
    parentId: string;
    /** the lower bone of the joint (takes over after the zone) */
    childId: string;
    /** the joint (world): the zone sits here when center = 0 */
    jx: number;
    jy: number;
    /** unit vector along the limb, from the upper bone towards the lower bone */
    ax: number;
    ay: number;
    /** distance along that vector from the joint to the middle of the zone (+ = towards the lower bone) */
    center: number;
    /** how far the bend spreads, in world units */
    width: number;
    /** 0 = a straight ramp from one bone to the other, 1 = a smooth S-curve */
    curve: number;
};

/** how far across the zone a world point is: 0 = fully the upper bone, 1 = fully the lower bone */
export function zoneBlend(z: ResolvedZone, x: number, y: number): number {
    const t = (x - z.jx) * z.ax + (y - z.jy) * z.ay - z.center;
    const l = Math.max(0, Math.min(1, t / Math.max(z.width, 1e-6) + 0.5));
    const smooth = l * l * (3 - 2 * l);
    return l + (smooth - l) * Math.max(0, Math.min(1, z.curve));
}

/**
 * Put zones in chains, root joint first (shoulder -> elbow -> wrist ...): a zone follows another when its
 * upper bone is the other's lower bone. Anything that loops back is ignored.
 */
export function buildBendChains(zones: ResolvedZone[]): ResolvedZone[][] {
    const lower = new Set(zones.map((z) => z.childId));
    const used = new Set<ResolvedZone>();
    const chains: ResolvedZone[][] = [];
    for (const root of zones.filter((z) => !lower.has(z.parentId))) {
        const chain: ResolvedZone[] = [];
        let cur: ResolvedZone | undefined = root;
        while (cur && !used.has(cur)) {
            used.add(cur);
            chain.push(cur);
            const id: string = cur.childId;
            cur = zones.find((z) => z.parentId === id);
        }
        chains.push(chain);
    }
    return chains;
}

/**
 * Re-split the weight the chain's bones already share, according to the zones. For every point:
 *  - `mass` = the weight it currently gives to the bones of the chain; other bones' weights are not touched,
 *    so a hand or a torso bone keeps its pull;
 *  - before the first zone that mass is all the first bone, after the last zone all the last bone, and inside a
 *    zone it is blended: bone k gets (product of the earlier blends) x (1 - its own blend).
 * The mass does not change, so applying the same zones again gives the same result (you can drag the handles live).
 * A point with no weights at all counts as mass 1 when `emptyIsFull` (a mesh that was never weighted).
 */
export function applyBendChain(
    points: P2[],
    current: Weight[][],
    chain: ResolvedZone[],
    emptyIsFull: boolean,
): Weight[][] {
    if (chain.length === 0) return current;
    const ids = [chain[0].parentId, ...chain.map((z) => z.childId)];
    return points.map((p, i) => {
        const cur = current[i] ?? [];
        let mass = 0;
        const rest: Weight[] = [];
        for (const w of cur) {
            if (ids.includes(w.boneId)) mass += w.weight;
            else rest.push(w);
        }
        let total = cur.reduce((s, w) => s + w.weight, 0);
        if (cur.length === 0) {
            if (!emptyIsFull) return cur;
            mass = 1;
            total = 1;
        } else if (mass < 1e-9) return cur;

        const out = [...rest];
        let carry = 1;
        chain.forEach((z, k) => {
            const s = zoneBlend(z, p.x, p.y);
            out.push({ boneId: ids[k], weight: mass * carry * (1 - s) });
            carry *= s;
        });
        out.push({ boneId: ids[ids.length - 1], weight: mass * carry });

        // keep the strongest few, and keep the total the vertex had (a leftover rigid share stays rigid)
        const kept = out
            .filter((w) => w.weight > 1e-3)
            .sort((a, b) => b.weight - a.weight)
            .slice(0, MAX_INFLUENCES);
        const sum = kept.reduce((s, w) => s + w.weight, 0);
        if (sum < 1e-9) return [];
        return kept.map((w) => ({
            boneId: w.boneId,
            weight: (w.weight / sum) * total,
        }));
    });
}

// ---------------------------------------------------------------------------
// Hand-made faces (Godot-style): you pick the points of a quad, the triangles are worked out for you
// ---------------------------------------------------------------------------

/**
 * Split one polygon into triangles (ear clipping). Returns indices into `pts` (so a face's vertex numbers can be
 * mapped straight back). Works for triangles, quads (a convex quad is cut along its shorter diagonal, a dented
 * one along the diagonal that stays inside) and any simple polygon, concave ones too. A polygon that crosses
 * itself still gets a result (a fan), so nothing crashes mid-drag; the editor refuses such faces when you make them.
 */
export function triangulatePolygon(pts: P2[]): number[] {
    const n = pts.length;
    if (n < 3) return [];
    if (n === 3) return [0, 1, 2];

    // work counter-clockwise
    let area2 = 0;
    for (let i = 0; i < n; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % n];
        area2 += a.x * b.y - b.x * a.y;
    }
    const idx = pts.map((_, i) => i);
    if (area2 < 0) idx.reverse();
    if (Math.abs(area2) < 1e-12) return fan(n);

    const cross = (a: P2, b: P2, c: P2) =>
        (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const inside = (p: P2, a: P2, b: P2, c: P2) =>
        cross(a, b, p) >= -1e-12 &&
        cross(b, c, p) >= -1e-12 &&
        cross(c, a, p) >= -1e-12;

    const out: number[] = [];
    const ring = [...idx];
    while (ring.length > 3) {
        let best = -1;
        let bestLen = Infinity;
        for (let k = 0; k < ring.length; k++) {
            const ia = ring[(k + ring.length - 1) % ring.length];
            const ib = ring[k];
            const ic = ring[(k + 1) % ring.length];
            const a = pts[ia];
            const b = pts[ib];
            const c = pts[ic];
            if (cross(a, b, c) <= 1e-12) continue; // a dent (or flat): not an ear
            let ok = true;
            for (const j of ring) {
                if (j === ia || j === ib || j === ic) continue;
                if (inside(pts[j], a, b, c)) {
                    ok = false;
                    break;
                }
            }
            if (!ok) continue;
            // of the ears, cut the one with the shortest new edge: nicer triangles, and the short diagonal of a quad
            const len = Math.hypot(a.x - c.x, a.y - c.y);
            if (len < bestLen) {
                bestLen = len;
                best = k;
            }
        }
        if (best < 0) return fan(n); // not a simple polygon
        const k = best;
        out.push(
            ring[(k + ring.length - 1) % ring.length],
            ring[k],
            ring[(k + 1) % ring.length],
        );
        ring.splice(k, 1);
    }
    out.push(ring[0], ring[1], ring[2]);
    return out;
}

function fan(n: number): number[] {
    const out: number[] = [];
    for (let i = 1; i + 1 < n; i++) out.push(0, i, i + 1);
    return out;
}

/** the triangles of every hand-made face. A face is a list of vertex indices in order around it. */
export function triangulateFaces(pts: P2[], faces: number[][]): number[] {
    const out: number[] = [];
    for (const face of faces) {
        if (face.length < 3 || face.some((i) => !pts[i])) continue;
        const local = triangulatePolygon(face.map((i) => pts[i]));
        for (const t of local) out.push(face[t]);
    }
    return out;
}

/**
 * Drop the triangles that only cover see-through parts of the picture.
 * A triangle stays if any of a small lattice of sample points inside it is opaque (`opaque` gets unit-space x, y).
 */
export function keepOpaqueTriangles(
    verts: P2[],
    tris: number[],
    opaque: (x: number, y: number) => boolean,
    steps = 4,
): number[] {
    const out: number[] = [];
    for (let t = 0; t < tris.length; t += 3) {
        const A = verts[tris[t]];
        const B = verts[tris[t + 1]];
        const C = verts[tris[t + 2]];
        let hit = false;
        for (let i = 0; i <= steps && !hit; i++) {
            for (let j = 0; i + j <= steps && !hit; j++) {
                const a = steps - i - j;
                const x = (A.x * a + B.x * i + C.x * j) / steps;
                const y = (A.y * a + B.y * i + C.y * j) / steps;
                if (opaque(x, y)) hit = true;
            }
        }
        if (hit) out.push(tris[t], tris[t + 1], tris[t + 2]);
    }
    return out;
}

/** barycentric coordinates of p in triangle abc (null for a degenerate triangle) */
export function barycentric(
    p: P2,
    a: P2,
    b: P2,
    c: P2,
): [number, number, number] | null {
    const d = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    if (Math.abs(d) < 1e-14) return null;
    const wa = ((b.y - c.y) * (p.x - c.x) + (c.x - b.x) * (p.y - c.y)) / d;
    const wb = ((c.y - a.y) * (p.x - c.x) + (a.x - c.x) * (p.y - c.y)) / d;
    return [wa, wb, 1 - wa - wb];
}

// ---------------------------------------------------------------------------
// Weight helpers (used when a vertex is added inside a bound mesh)
// ---------------------------------------------------------------------------

/** a vertex can be pulled by at most this many bones */
export const MAX_INFLUENCES = 4;

/** clean up a weight list: biggest first, at most `max` bones, tiny ones dropped, adding up to exactly 1 (or empty) */
export function normalizeWeights(ws: Weight[], max = MAX_INFLUENCES): Weight[] {
    const sorted = ws
        .filter((w) => w.weight > 1e-4)
        .sort((a, b) => b.weight - a.weight)
        .slice(0, max);
    const sum = sorted.reduce((s, w) => s + w.weight, 0);
    if (sum < 1e-9) return [];
    const scaled = sorted.map((w) => ({
        boneId: w.boneId,
        weight: w.weight / sum,
    }));
    // a leftover sliver is not worth an influence
    const kept = scaled.filter((w) => w.weight >= 0.01);
    const keptSum = kept.reduce((s, w) => s + w.weight, 0);
    return kept.map((w) => ({ boneId: w.boneId, weight: w.weight / keptSum }));
}

/** the weights of a new vertex placed inside a triangle: its three corners' weights mixed by barycentric coordinates */
export function mixWeights(corners: Weight[][], coords: number[]): Weight[] {
    const acc = new Map<string, number>();
    corners.forEach((ws, i) => {
        const c = Math.max(0, coords[i]);
        for (const w of ws)
            acc.set(w.boneId, (acc.get(w.boneId) ?? 0) + w.weight * c);
    });
    return normalizeWeights(
        [...acc].map(([boneId, weight]) => ({ boneId, weight })),
    );
}
