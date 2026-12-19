import type { Scene, GameObjects, Geom } from "phaser";
import { Rect, type RectState } from "./Rect";
import { Bone } from "./Bone";
import {
    bindToCurve,
    followCurve,
    type CurveBind,
} from "../../../../export/runtime";
import type { sprite_config } from "../configuration";
import {
    MAX_GRID,
    barycentric,
    chainWeights,
    constrainedDelaunay,
    edgeKey,
    isCorner,
    keepOpaqueTriangles,
    makeGrid,
    distToSegment,
    mixWeights,
    normalizeWeights,
    snapUnit,
    toBoneLocal,
    type Weight,
} from "./mesh-math";
import {
    pointInPolygon,
    segmentsCross as crosses,
    selfIntersects,
    sliceOutline,
    triangulateOutline,
} from "./mesh-segments";
import {
    distanceWeights,
    fillPoints,
    isLine,
    paintWeight,
    smoothWeights,
    traceOutline,
} from "./mesh-tools";

/** one bone's pull on a vertex (the weights of a vertex add up to 1) */
export type VertexWeight = Weight;

/**
 * A vertex in the mesh's UNIT space: x, y run from -0.5 to 0.5 across the rectangle (0, 0 = its center),
 * u, v are the texture coordinates. It is relative to the rectangle, so scaling the rectangle scales the mesh.
 */
export type MeshVertex = {
    x: number;
    y: number;
    u: number;
    v: number;
    weights: VertexWeight[];
};

export type MeshState = RectState & {
    texture: string;
    cols: number;
    rows: number;
    /** leave out the triangles that only cover transparent parts of the picture */
    trim: boolean;
    vertices: MeshVertex[];
    /** triangle corners (flat list of vertex indices, 3 per triangle) */
    indices: number[];
    /** forced edges [a, b] vertex indices (Spine-style); triangulation will not cross them */
    edges: [number, number][];
    /** outline meshes: the outline as vertex indices in order (empty = not an outline mesh) */
    outline?: number[];
    /** outline meshes: the points as you drew them (unit space), to generate again */
    drawn?: { x: number; y: number }[];
    /** follow a smooth curve through the bones instead of folding at the joints */
    smooth?: boolean;
    /** the bones bound to this mesh */
    boneIds?: string[];
    /** weights were painted by hand: don't work them out again by themselves */
    manual?: boolean;
};

export type mesh_config = sprite_config & {
    /** grid subdivision (default 1x1 = just the four corners) */
    cols?: number;
    rows?: number;
};

const clampGrid = (n: number) =>
    Math.max(1, Math.min(MAX_GRID, Math.round(n) || 1));

/**
 * A skinned mesh: textured triangles whose vertices follow the bones of a bendy chain.
 *
 * The weights are never painted by hand: bindToChain() works them out from where each vertex sits along the chain
 * (see chainWeights in mesh-math), so the picture bends smoothly wherever two bone segments meet.
 *
 * Same pattern as Sprite: an invisible Rect does all the editing (handles, pivot, dragging, layers, the single
 * "controlled by" bone) and a Phaser Mesh2D draws the picture on top of it.
 *
 *  - setup mode: the mesh is rigid, it sits where its rectangle is.
 *  - pose mode: a vertex with weights goes to the weighted average of where each of its bones would carry it
 *    (linear blend skinning). A vertex without weights stays rigid, following the rectangle (and so its bone).
 *
 * The bind pose is not stored anywhere: it is captured from the skeleton every time pose mode is entered (the
 * rectangle and the bones are in their setup pose at that moment), so it can never be out of date, and undo /
 * redo / save / load only need the vertices and their weights.
 */
export class Mesh extends Rect {
    /** every live mesh in the scene */
    static all = new Set<Mesh>();

    /** call once per frame: re-skin every bound mesh (the bones may have moved, rotated, been animated, IK-solved...) */
    static updateAll() {
        if (Bone.mode !== "pose") return;
        for (const m of Mesh.all)
            if (m.alive && !m.hidden && m.bound) m.writeVertices(true);
    }

    /** the Phaser object that draws the triangles; it stays at (0, 0), its vertices are written in world space */
    mesh: GameObjects.Mesh2D;
    textureKey: string;

    cols: number;
    rows: number;
    /** leave out the triangles that only cover transparent parts of the picture */
    trim = true;
    vertices: MeshVertex[] = [];
    /** triangle corners, 3 vertex indices per triangle (the export uses this list as it is) */
    indices: number[] = [];
    /** forced edges (Spine-style orange lines); triangulation will not cross them */
    edges: [number, number][] = [];
    /** outline meshes: the outline as vertex indices in order (empty = not an outline mesh) */
    outline: number[] = [];
    /** outline meshes: the points as you drew them (unit space) */
    drawn: { x: number; y: number }[] = [];

    /** the bones bound to this mesh (their order gives them their colour) */
    boneIds: string[] = [];
    /** weights were painted by hand: don't work them out again by themselves */
    manual = false;

    /** follow a smooth curve through the bones instead of folding at the joints (needs 2+ bones) */
    smooth = false;
    /** pose mode, smooth bend: the bones of the curve and where every vertex sits on it */
    private curveBones: Bone[] = [];
    private curveBinds: CurveBind[] = [];

    /** pose mode: per vertex, per weight, the bone and the vertex in that bone's frame at bind time */
    private bound = false;
    /** inside atRest(): rigidPoint answers for the setup placement */
    private atSetup = false;
    private bindBones: (Bone | null)[][] = [];
    private bindX: number[][] = [];
    private bindY: number[][] = [];
    /** is the picture opaque here? (unit space) undefined = not read yet, null = can't be read (everything counts as opaque) */
    private opaque: ((x: number, y: number) => boolean) | null | undefined;
    private readonly texScene: Scene;

    constructor(scene: Scene, config: mesh_config) {
        // Rect's constructor already calls updateHandles(); syncMesh() ignores that call because there is no mesh yet
        super(scene, {
            x: config.x,
            y: config.y,
            width: config.width,
            height: config.height,
            color: 0xffffff,
        });
        this.texScene = scene;
        this.textureKey = config.texture;
        this.name = config.name ?? config.texture;
        this.cols = clampGrid(config.cols ?? 1);
        this.rows = clampGrid(config.rows ?? 1);

        // invisible, but still there to be clicked
        this.rect.setFillStyle(0xffffff, 0);

        // last argument flipV: our v = 0 is the TOP of the picture, Phaser's default is the bottom
        this.mesh = scene.add.mesh2d(0, 0, config.texture, [], [], true);
        // the vertices change every frame while posing, so let the renderer draw plain triangles
        this.mesh.setRenderAsTriangles(true);

        Mesh.all.add(this);
        this.buildGrid();
    }

    // ------------------------------------------------------------------
    // Geometry
    // ------------------------------------------------------------------

    /** a fresh regular grid over the picture. This clears every weight and every forced edge. */
    buildGrid() {
        const { verts, tris } = makeGrid(this.cols, this.rows);
        this.vertices = verts.map((v) => ({ ...v, weights: [] }));
        this.edges = [];
        this.outline = [];
        this.drawn = [];
        this.boneIds = [];
        this.manual = false;
        this.indices = this.trimmed(tris);
        this.bound = false;
        this.rebuildGeometry();
        this.syncMesh();
        this.onChange?.(this);
    }

    /** change the grid detail (setup mode only; this clears every weight) */
    setGrid(cols: number, rows: number) {
        if (this.locked) return;
        const c = clampGrid(cols);
        const r = clampGrid(rows);
        if (c === this.cols && r === this.rows) return;
        this.cols = c;
        this.rows = r;
        this.buildGrid();
    }

    /**
     * Throw away every extra vertex and go back to just the four corners.
     * Use this when the auto grid (or previous edits) left you with vertices you don't want.
     * Clears weights.
     */
    resetToCorners() {
        if (this.locked) return;
        this.cols = 1;
        this.rows = 1;
        this.buildGrid();
    }

    /** hand the vertices (x, y, u, v) and triangles (a, b, c, page) to the Phaser object */
    private rebuildGeometry() {
        const verts: number[] = [];
        for (const v of this.vertices) verts.push(0, 0, v.u, v.v);
        const idx: number[] = [];
        for (let i = 0; i < this.indices.length; i += 3)
            idx.push(
                this.indices[i],
                this.indices[i + 1],
                this.indices[i + 2],
                0,
            );
        this.mesh.vertices = verts;
        this.mesh.indices = idx;
    }

    /** where the rectangle puts a vertex in the world (the rigid placement) */
    rigidPoint(v: { x: number; y: number }): { x: number; y: number } {
        const r = this.frame();
        const lx = v.x * this.rect.displayWidth;
        const ly = v.y * this.rect.displayHeight;
        const c = Math.cos(r.rot);
        const s = Math.sin(r.rot);
        return { x: r.x + lx * c - ly * s, y: r.y + lx * s + ly * c };
    }

    /** the placement rigidPoint works from: where the rect is now, or its setup place inside atRest() */
    private frame() {
        if (this.atSetup) return this.placement();
        const r = this.rect;
        return { x: r.x, y: r.y, rot: r.rotation };
    }

    // ------------------------------------------------------------------
    // Editing while posed
    // ------------------------------------------------------------------

    /** ask questions about the SETUP shape (vertexAt, hullEdgeAt, canConnect...), also while posing */
    atRest<T>(fn: () => T): T {
        const before = this.atSetup;
        this.atSetup = true;
        try {
            return fn();
        } finally {
            this.atSetup = before;
        }
    }

    /**
     * Change the mesh in any mode. While posing, the skeleton and this rectangle go back to setup for the
     * length of the change, the mesh is bound again, and the pose comes back, so you see the result bent.
     */
    inSetup<T>(fn: () => T): T {
        if (Bone.mode !== "pose") return fn();
        const roots = [...Bone.all].filter((b) => b.alive && !b.parent);
        Bone.mode = "setup";
        roots.forEach((b) => b.layout());
        const back = this.borrowSetup();
        try {
            return fn();
        } finally {
            this.bindPose();
            Bone.mode = "pose";
            back();
            roots.forEach((b) => b.layout());
            this.updateHandles();
        }
    }

    /** the vertices of the setup shape (world) */
    restPoints() {
        return this.atRest(() => this.vertices.map((v) => this.rigidPoint(v)));
    }

    /** the vertices where they are drawn right now (bent, while posing) */
    shownPoints() {
        if (Bone.mode !== "pose") return this.restPoints();
        const out = this.mesh.vertices;
        return this.vertices.map((_, i) => ({ x: out[i * 4], y: out[i * 4 + 1] }));
    }

    /** a point on the picture as it is drawn -> the same spot of the setup shape */
    toRest(wx: number, wy: number, near: number) {
        if (Bone.mode !== "pose") return { x: wx, y: wy };
        return this.carry(
            { x: wx, y: wy },
            this.shownPoints(),
            this.restPoints(),
            near,
        );
    }

    /** the opposite of toRest */
    toShown(p: { x: number; y: number }, near: number) {
        if (Bone.mode !== "pose") return p;
        return this.carry(p, this.restPoints(), this.shownPoints(), near);
    }

    /** move a point from one shape of the mesh to the same spot in another shape */
    private carry(
        p: { x: number; y: number },
        from: { x: number; y: number }[],
        to: { x: number; y: number }[],
        near: number,
    ) {
        let best = -1;
        let bestD = Infinity;
        from.forEach((q, i) => {
            const d = Math.hypot(q.x - p.x, q.y - p.y);
            if (d < bestD) {
                bestD = d;
                best = i;
            }
        });
        if (best < 0) return p;
        const beside = () => ({
            x: to[best].x + p.x - from[best].x,
            y: to[best].y + p.y - from[best].y,
        });
        if (bestD <= near) return beside();
        // on the outline: stay exactly on it
        for (let i = 0; i < this.outline.length; i++) {
            const a = this.outline[i];
            const b = this.outline[(i + 1) % this.outline.length];
            const A = from[a];
            const B = from[b];
            if (distToSegment(p.x, p.y, A.x, A.y, B.x, B.y) > near * 0.7) continue;
            const dx = B.x - A.x;
            const dy = B.y - A.y;
            const t = Math.max(
                0,
                Math.min(
                    1,
                    ((p.x - A.x) * dx + (p.y - A.y) * dy) / (dx * dx + dy * dy || 1),
                ),
            );
            return {
                x: to[a].x + (to[b].x - to[a].x) * t,
                y: to[a].y + (to[b].y - to[a].y) * t,
            };
        }
        for (let t = 0; t < this.indices.length; t += 3) {
            const ids = [this.indices[t], this.indices[t + 1], this.indices[t + 2]];
            const w = barycentric(p, from[ids[0]], from[ids[1]], from[ids[2]]);
            if (!w || w.some((c) => c < -1e-6)) continue;
            return {
                x: to[ids[0]].x * w[0] + to[ids[1]].x * w[1] + to[ids[2]].x * w[2],
                y: to[ids[0]].y * w[0] + to[ids[1]].y * w[1] + to[ids[2]].y * w[2],
            };
        }
        return beside();
    }

    // ------------------------------------------------------------------
    // Transparency
    // ------------------------------------------------------------------

    /** reads the picture once; afterwards "is it opaque here?" is a lookup */
    private alpha(): (x: number, y: number) => boolean {
        if (this.opaque === undefined) {
            try {
                const img = this.texScene.textures
                    .get(this.textureKey)
                    .getSourceImage() as HTMLImageElement | HTMLCanvasElement;
                const w = img.width;
                const h = img.height;
                const canvas = document.createElement("canvas");
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext("2d", {
                    willReadFrequently: true,
                })!;
                ctx.drawImage(img, 0, 0);
                const data = ctx.getImageData(0, 0, w, h).data;
                this.opaque = (x, y) => {
                    const px = Math.max(
                        0,
                        Math.min(w - 1, Math.floor((x + 0.5) * w)),
                    );
                    const py = Math.max(
                        0,
                        Math.min(h - 1, Math.floor((y + 0.5) * h)),
                    );
                    return data[(py * w + px) * 4 + 3] > 10;
                };
            } catch {
                this.opaque = null; // the picture can't be read: keep everything
            }
        }
        const f = this.opaque;
        return f ?? (() => true);
    }

    /** the triangles that cover something visible (or all of them if trimming is off or nothing would be left) */
    private trimmed(tris: number[]): number[] {
        if (!this.trim) return tris;
        const kept = keepOpaqueTriangles(this.vertices, tris, this.alpha());
        return kept.length > 0 ? kept : tris;
    }

    /** turn the trimming of transparent areas on / off */
    setTrim(on: boolean) {
        if (this.locked || on === this.trim) return;
        this.trim = on;
        this.retriangulate();
    }

    // ------------------------------------------------------------------
    // Picking
    // ------------------------------------------------------------------

    /** only the visible part of the picture, where it is drawn now (also when bent), can be clicked */
    protected hits(area: Geom.Rectangle, x: number, y: number): boolean {
        if (!this.mesh) return super.hits(area, x, y);
        const p = this.rigidPoint({
            x: x / this.rect.width - 0.5,
            y: y / this.rect.height - 0.5,
        });
        const out = this.mesh.vertices;
        const at = (i: number) => ({ x: out[i * 4], y: out[i * 4 + 1] });
        for (let t = 0; t < this.indices.length; t += 3) {
            const ids = [this.indices[t], this.indices[t + 1], this.indices[t + 2]];
            const w = barycentric(p, at(ids[0]), at(ids[1]), at(ids[2]));
            if (!w || w.some((c) => c < -1e-6)) continue;
            let u = 0;
            let v = 0;
            ids.forEach((id, k) => {
                u += this.vertices[id].u * w[k];
                v += this.vertices[id].v * w[k];
            });
            if (this.alpha()(u - 0.5, v - 0.5)) return true;
        }
        return false;
    }

    // ------------------------------------------------------------------
    // Vertex editing (setup mode)
    // ------------------------------------------------------------------

    /** work out the triangles again from the vertices (after adding / removing / moving them) */
    retriangulate() {
        // drop edges that point at missing vertices
        this.edges = this.edges.filter(
            ([a, b]) =>
                a >= 0 &&
                b >= 0 &&
                a < this.vertices.length &&
                b < this.vertices.length &&
                a !== b,
        );
        // an outline mesh covers exactly what you drew; the others cover the picture
        this.indices =
            this.outline.length >= 3
                ? triangulateOutline(
                      this.vertices.map((v) => this.pixels(v)),
                      this.outline,
                      this.edges,
                  )
                : this.trimmed(constrainedDelaunay(this.vertices, this.edges));
        this.rebuildGeometry();
        this.syncMesh();
        this.onChange?.(this);
    }

    /** true if these two vertices are already joined by a forced edge */
    hasEdge(a: number, b: number): boolean {
        const k = edgeKey(a, b);
        return this.edges.some(([u, v]) => edgeKey(u, v) === k);
    }

    /**
     * Force an edge between two vertices (Spine-style orange line).
     * Triangles will not cross it. Returns false if the edge already exists or the indices are bad.
     */
    addEdge(a: number, b: number): boolean {
        if (this.locked) return false;
        if (
            a === b ||
            a < 0 ||
            b < 0 ||
            a >= this.vertices.length ||
            b >= this.vertices.length
        )
            return false;
        if (this.hasEdge(a, b)) return false;
        this.edges.push(a < b ? [a, b] : [b, a]);
        this.retriangulate();
        return true;
    }

    /** remove a forced edge if it exists */
    removeEdge(a: number, b: number): boolean {
        if (this.locked) return false;
        const k = edgeKey(a, b);
        const before = this.edges.length;
        this.edges = this.edges.filter(([u, v]) => edgeKey(u, v) !== k);
        if (this.edges.length === before) return false;
        this.retriangulate();
        return true;
    }

    /**
     * The closest forced edge within `radius` (world units) of a world point, or -1.
     * Distance is measured to the segment in world space.
     */
    edgeAt(wx: number, wy: number, radius: number): number {
        let best = -1;
        let bestD = radius;
        const pts = this.vertices.map((v) => this.rigidPoint(v));
        this.edges.forEach(([a, b], i) => {
            const A = pts[a];
            const B = pts[b];
            if (!A || !B) return;
            const dx = B.x - A.x;
            const dy = B.y - A.y;
            const len2 = dx * dx + dy * dy;
            const t =
                len2 < 1e-9
                    ? 0
                    : Math.max(
                          0,
                          Math.min(
                              1,
                              ((wx - A.x) * dx + (wy - A.y) * dy) / len2,
                          ),
                      );
            const d = Math.hypot(wx - (A.x + t * dx), wy - (A.y + t * dy));
            if (d <= bestD) {
                bestD = d;
                best = i;
            }
        });
        return best;
    }

    /** a world point -> unit space (the opposite of rigidPoint) */
    unitFromWorld(wx: number, wy: number): { x: number; y: number } {
        const r = this.frame();
        const dx = wx - r.x;
        const dy = wy - r.y;
        const c = Math.cos(r.rot);
        const s = Math.sin(r.rot);
        return {
            x: (dx * c + dy * s) / (this.rect.displayWidth || 1),
            y: (-dx * s + dy * c) / (this.rect.displayHeight || 1),
        };
    }

    /** the closest vertex within `radius` (world units) of a world point, or -1 */
    vertexAt(wx: number, wy: number, radius: number): number {
        let best = -1;
        let bestD = radius;
        this.vertices.forEach((v, i) => {
            const p = this.rigidPoint(v);
            const d = Math.hypot(p.x - wx, p.y - wy);
            if (d <= bestD) {
                bestD = d;
                best = i;
            }
        });
        return best;
    }

    isCornerVertex(i: number) {
        const v = this.vertices[i];
        return !!v && isCorner(v.x, v.y);
    }

    /**
     * Drag a vertex. The picture moves with it (the texture coordinates follow the vertex), so the image is not
     * distorted. The triangles are only worked out again when you let go: call retriangulate().
     */
    moveVertex(i: number, wx: number, wy: number) {
        const v = this.vertices[i];
        // (an old grid mesh keeps its picture corners; on an outline mesh every point can move)
        if (this.locked || !v || (!this.outline.length && isCorner(v.x, v.y)))
            return;
        this.drawn = [];
        const u = this.unitFromWorld(wx, wy);
        const p = snapUnit(u.x, u.y);
        v.x = p.x;
        v.y = p.y;
        v.u = p.x + 0.5;
        v.v = p.y + 0.5;
        this.mesh.vertices[i * 4 + 2] = v.u;
        this.mesh.vertices[i * 4 + 3] = v.v;
        this.reweight(); // the vertex sits somewhere else along the chain now
        this.syncMesh();
        this.onChange?.(this);
    }

    /** add a vertex where you click (it takes its weights from the triangle it lands in). Returns its index, or -1. */
    addVertexAt(wx: number, wy: number): number {
        if (this.locked) return -1;
        const u = this.unitFromWorld(wx, wy);
        if (Math.abs(u.x) > 0.5 + 1e-9 || Math.abs(u.y) > 0.5 + 1e-9) return -1;
        const p = snapUnit(u.x, u.y);
        if (
            this.outline.length >= 3 &&
            !pointInPolygon(p, this.outline.map((i) => this.vertices[i]))
        )
            return -1;
        const near = this.vertices.findIndex(
            (v) => Math.hypot(v.x - p.x, v.y - p.y) < 0.004,
        );
        if (near >= 0) return near;

        // weights: mix the corners of the triangle it lands in; outside every triangle, copy the nearest vertex
        let weights: VertexWeight[] = [];
        for (let t = 0; t < this.indices.length; t += 3) {
            const ia = this.indices[t];
            const ib = this.indices[t + 1];
            const ic = this.indices[t + 2];
            const b = barycentric(
                p,
                this.vertices[ia],
                this.vertices[ib],
                this.vertices[ic],
            );
            if (b && b.every((c) => c >= -1e-9)) {
                weights = mixWeights(
                    [ia, ib, ic].map((k) => this.vertices[k].weights),
                    b,
                );
                break;
            }
        }
        if (weights.length === 0 && this.hasWeights) {
            let best = 0;
            let bestD = Infinity;
            this.vertices.forEach((v, i) => {
                const d = Math.hypot(v.x - p.x, v.y - p.y);
                if (d < bestD) {
                    bestD = d;
                    best = i;
                }
            });
            weights = this.vertices[best].weights.map((w) => ({ ...w }));
        }

        this.vertices.push({
            x: p.x,
            y: p.y,
            u: p.x + 0.5,
            v: p.y + 0.5,
            weights,
        });
        this.retriangulate();
        this.reweight();
        return this.vertices.length - 1;
    }

    /** delete a vertex (the four corners stay, and so do at least four vertices) */
    removeVertex(i: number): boolean {
        if (this.locked) return false;
        if (
            !this.outline.length &&
            (this.isCornerVertex(i) || this.vertices.length <= 4)
        )
            return false;
        if (!this.vertices[i]) return false;
        if (this.outline.includes(i) && this.outline.length <= 3) return false;
        if (this.outline.includes(i)) this.drawn = [];
        this.vertices.splice(i, 1);
        this.outline = this.outline
            .filter((k) => k !== i)
            .map((k) => (k > i ? k - 1 : k));
        // drop edges that used this vertex; renumber the rest
        this.edges = this.edges
            .filter(([a, b]) => a !== i && b !== i)
            .map(
                ([a, b]) =>
                    [a > i ? a - 1 : a, b > i ? b - 1 : b] as [number, number],
            );
        this.retriangulate();
        return true;
    }

    // ------------------------------------------------------------------
    // Weights
    // ------------------------------------------------------------------

    /** true if at least one vertex follows a bone directly */
    get hasWeights() {
        return this.vertices.some((v) => v.weights.length > 0);
    }

    /**
     * Bind the mesh to a bendy chain (bones in order, root first; setup mode only).
     * Every vertex gets the one or two bones of the chain that sit beside it, blended smoothly from one to the next.
     *
     * A mesh that is still a plain grid gets enough rows / columns along the chain to bend nicely. A mesh whose
     * vertices were placed or moved by hand keeps them exactly as they are.
     */
    bindToChain(chain: Bone[]) {
        if (this.locked || Bone.mode !== "setup") return;
        const live = chain.filter((b) => b.alive);
        if (live.length === 0) return;

        this.refineAlong(live);
        this.manual = false;
        this.weightTo(live);
        this.syncMesh();
        this.onChange?.(this);
    }

    /** weight every vertex to these bones (root first) */
    private weightTo(live: Bone[]) {
        this.boneIds = live.map((b) => b.id);
        const segs = live.map((b) => ({
            id: b.id,
            ax: b.pivot.x,
            ay: b.pivot.y,
            bx: b.poll.x,
            by: b.poll.y,
        }));
        const points = this.vertices.map((v) => this.rigidPoint(v));
        const w = isLine(segs)
            ? chainWeights(points, segs)
            : distanceWeights(points, segs);
        this.vertices.forEach((v, i) => (v.weights = w[i]));
    }

    /**
     * Build the mesh from a drawn outline (unit space) and the chosen bones: cut it into `perBone` slices per
     * bone and weight it to those bones. Returns what is wrong, or null when it worked.
     */
    generateSegments(
        drawn: { x: number; y: number }[],
        bones: Bone[],
        perBone: number,
    ): string | null {
        if (this.locked || Bone.mode !== "setup")
            return "Switch to setup mode first.";
        if (drawn.length < 3) return "Draw at least 3 outline points.";
        if (selfIntersects(drawn)) return "The outline crosses itself.";

        const depth = (b: Bone) => {
            let d = 0;
            for (let p = b.parent; p; p = p.parent) d++;
            return d;
        };
        const chain = bones.filter((b) => b.alive).sort((a, b) => depth(a) - depth(b));
        if (chain.length === 0) return "Pick at least one bone.";
        if (chain.some((b, i) => i > 0 && b.parent !== chain[i - 1]))
            return "The bones must follow each other (parent, child, grandchild...).";

        const cut = sliceOutline(
            drawn.map((p) => this.rigidPoint(p)),
            chain.map((b) => ({
                id: b.id,
                ax: b.pivot.x,
                ay: b.pivot.y,
                bx: b.poll.x,
                by: b.poll.y,
            })),
            perBone,
        );
        if (cut.cuts.length === 0)
            return "No segments: the bones must run through the outline.";

        this.vertices = cut.points.map((w) => {
            const p = this.unitFromWorld(w.x, w.y);
            return { x: p.x, y: p.y, u: p.x + 0.5, v: p.y + 0.5, weights: [] };
        });
        this.outline = cut.outline;
        this.edges = cut.cuts;
        this.drawn = drawn.map((p) => ({ x: p.x, y: p.y }));
        this.manual = false;
        this.weightTo(chain);
        this.smooth = chain.length >= 2;
        this.bound = false;
        this.retriangulate();
        return null;
    }

    /** vertices were added / moved: work the weights out again, unless they were painted by hand */
    private reweight() {
        if (this.manual || !this.hasWeights) return;
        const bones = this.boundBones();
        if (bones.length) this.weightTo(bones);
        this.syncMesh();
    }

    // ------------------------------------------------------------------
    // Spine-style editing: outline, fill, bones, weights
    // ------------------------------------------------------------------

    /** unit space -> pixels of the rectangle (same proportions in x and y) */
    private pixels(v: { x: number; y: number }) {
        return {
            x: v.x * (this.rect.displayWidth || 1),
            y: v.y * (this.rect.displayHeight || 1),
        };
    }

    private fresh(p: { x: number; y: number }): MeshVertex {
        return { x: p.x, y: p.y, u: p.x + 0.5, v: p.y + 0.5, weights: [] };
    }

    /** the outline's points in order (unit space) */
    hullPoints() {
        return this.outline.map((i) => ({
            x: this.vertices[i].x,
            y: this.vertices[i].y,
        }));
    }

    /**
     * Older grid meshes have no outline. Take the border of their triangles as one (or the four corners
     * if the border isn't a single loop), so every tool works on them too.
     */
    ensureHull() {
        if (this.locked || this.outline.length >= 3) return;
        const count = new Map<string, [number, number, number]>();
        for (let t = 0; t < this.indices.length; t += 3)
            for (let i = 0; i < 3; i++) {
                const a = this.indices[t + i];
                const b = this.indices[t + ((i + 1) % 3)];
                const e = count.get(edgeKey(a, b));
                if (e) e[2]++;
                else count.set(edgeKey(a, b), [a, b, 1]);
            }
        const border = [...count.values()].filter((e) => e[2] === 1);
        const next = new Map(border.map(([a, b]) => [a, b]));
        const loop: number[] = [];
        let at: number | undefined = border[0]?.[0];
        while (at !== undefined && !loop.includes(at)) {
            loop.push(at);
            at = next.get(at);
        }
        if (loop.length < 3 || loop.length !== border.length) {
            this.reset();
            return;
        }
        this.outline = loop;
        this.retriangulate();
    }

    /** a new outline (unit space): the mesh is generated inside it. Returns what is wrong, or null. */
    setOutline(
        points: { x: number; y: number }[],
        detail: number,
    ): string | null {
        if (this.locked) return "Switch to setup mode first.";
        if (points.length < 3) return "Draw at least 3 outline points.";
        if (selfIntersects(points)) return "The outline crosses itself.";
        this.vertices = points.map((p) => this.fresh(p));
        this.outline = points.map((_, i) => i);
        this.drawn = points.map((p) => ({ ...p }));
        this.generate(detail);
        return null;
    }

    /** keep the outline, replace everything inside it with an even fill */
    generate(detail: number) {
        if (this.locked) return;
        this.ensureHull();
        const hull = this.hullPoints();
        const w = this.rect.displayWidth || 1;
        const h = this.rect.displayHeight || 1;
        const inner = fillPoints(
            hull.map((p) => this.pixels(p)),
            detail,
        ).map((p) => ({ x: p.x / w, y: p.y / h }));
        const bones = this.boundBones();
        this.vertices = [...hull, ...inner].map((p) => this.fresh(p));
        this.outline = hull.map((_, i) => i);
        this.edges = [];
        this.manual = false;
        if (bones.length) this.weightTo(bones);
        this.bound = false;
        this.retriangulate();
    }

    /** find the outline of the visible part of the picture and generate inside it */
    trace(detail: number): string | null {
        if (this.locked) return "Switch to setup mode first.";
        const opaque = this.alpha();
        const img = this.texScene.textures
            .get(this.textureKey)
            .getSourceImage() as HTMLImageElement;
        const scale = Math.min(1, 200 / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const found = traceOutline(w, h, (x, y) => {
            // a few samples per cell, so thin parts are not lost
            for (const ox of [0.2, 0.5, 0.8])
                for (const oy of [0.2, 0.5, 0.8])
                    if (opaque((x + ox) / w - 0.5, (y + oy) / h - 0.5))
                        return true;
            return false;
        });
        if (!found) return "The picture has nothing visible to trace.";
        return this.setOutline(
            found.map((p) => snapUnit(p.x / w - 0.5, p.y / h - 0.5)),
            detail,
        );
    }

    /** back to the plain four-corner shape (bones stay bound) */
    reset() {
        if (this.locked) return;
        const bones = this.boundBones();
        this.vertices = [
            { x: -0.5, y: -0.5 },
            { x: 0.5, y: -0.5 },
            { x: 0.5, y: 0.5 },
            { x: -0.5, y: 0.5 },
        ].map((p) => this.fresh(p));
        this.outline = [0, 1, 2, 3];
        this.drawn = [];
        this.edges = [];
        this.manual = false;
        if (bones.length) this.weightTo(bones);
        this.bound = false;
        this.retriangulate();
    }

    /** the outline side within `radius` of a world point (index of its first point in `outline`), or -1 */
    hullEdgeAt(wx: number, wy: number, radius: number): number {
        let best = -1;
        let bestD = radius;
        const pts = this.outline.map((i) => this.rigidPoint(this.vertices[i]));
        pts.forEach((a, i) => {
            const b = pts[(i + 1) % pts.length];
            const d = distToSegment(wx, wy, a.x, a.y, b.x, b.y);
            if (d <= bestD) {
                bestD = d;
                best = i;
            }
        });
        return best;
    }

    /** put a new point into an outline side. Returns its vertex index, or -1. */
    splitHullEdge(edge: number, wx: number, wy: number): number {
        if (this.locked) return -1;
        const ia = this.outline[edge];
        const ib = this.outline[(edge + 1) % this.outline.length];
        const a = this.vertices[ia];
        const b = this.vertices[ib];
        if (!a || !b) return -1;
        // exactly on the side you clicked
        const u = this.unitFromWorld(wx, wy);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const t = Math.max(
            0.02,
            Math.min(
                0.98,
                ((u.x - a.x) * dx + (u.y - a.y) * dy) / (dx * dx + dy * dy || 1),
            ),
        );
        const p = this.fresh({ x: a.x + dx * t, y: a.y + dy * t });
        p.weights = mixWeights([a.weights, b.weights], [1 - t, t]);
        const id = this.vertices.push(p) - 1;
        this.outline.splice(edge + 1, 0, id);
        this.drawn = [];
        this.retriangulate();
        this.reweight();
        return id;
    }

    // ---------- the Create tool: points and lines ----------

    /**
     * Where a point at (wx, wy) would go: onto a vertex, onto an outline side, or a free spot inside.
     * null = outside the mesh. snap = false (Shift) only uses a vertex or side you are practically on.
     */
    spotAt(
        wx: number,
        wy: number,
        ui: number,
        snap = true,
    ): { x: number; y: number; vertex: number; side: number } | null {
        const vertex = this.vertexAt(wx, wy, (snap ? 10 : 2) * ui);
        if (vertex >= 0)
            return { ...this.rigidPoint(this.vertices[vertex]), vertex, side: -1 };
        const side = this.hullEdgeAt(wx, wy, (snap ? 7 : 2) * ui);
        if (side >= 0) {
            const a = this.rigidPoint(this.vertices[this.outline[side]]);
            const b = this.rigidPoint(
                this.vertices[this.outline[(side + 1) % this.outline.length]],
            );
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const t = Math.max(
                0,
                Math.min(
                    1,
                    ((wx - a.x) * dx + (wy - a.y) * dy) / (dx * dx + dy * dy || 1),
                ),
            );
            return { x: a.x + dx * t, y: a.y + dy * t, vertex: -1, side };
        }
        const hull = this.outline.map((i) => this.rigidPoint(this.vertices[i]));
        if (!pointInPolygon({ x: wx, y: wy }, hull)) return null;
        return { x: wx, y: wy, vertex: -1, side: -1 };
    }

    /** can a forced edge run between these two world points? It may not leave the shape or cross a line. */
    canConnect(
        a: { x: number; y: number },
        b: { x: number; y: number },
    ): boolean {
        const pts = this.vertices.map((v) => this.rigidPoint(v));
        const hull = this.outline.map((i) => pts[i]);
        // trim the ends a little: touching another line there is fine
        const at = (t: number) => ({
            x: a.x + (b.x - a.x) * t,
            y: a.y + (b.y - a.y) * t,
        });
        const p = at(0.001);
        const q = at(0.999);
        const mid = at(0.5);
        const onOutline = hull.some(
            (h, i) =>
                distToSegment(
                    mid.x,
                    mid.y,
                    h.x,
                    h.y,
                    hull[(i + 1) % hull.length].x,
                    hull[(i + 1) % hull.length].y,
                ) < 0.05,
        );
        if (onOutline || !pointInPolygon(mid, hull)) return false;
        if (hull.some((h, i) => crosses(p, q, h, hull[(i + 1) % hull.length])))
            return false;
        return !this.edges.some(([u, v]) => crosses(p, q, pts[u], pts[v]));
    }

    /** make sure there is a vertex at this spot (see spotAt) and return its index, or -1 */
    vertexFor(x: number, y: number, ui: number, snap = true): number {
        const spot = this.spotAt(x, y, ui, snap);
        if (!spot) return -1;
        if (spot.vertex >= 0) return spot.vertex;
        if (spot.side >= 0) return this.splitHullEdge(spot.side, spot.x, spot.y);
        return this.addVertexAt(spot.x, spot.y);
    }

    /** would the outline cross itself right now? */
    outlineCrosses() {
        return this.outline.length >= 3 && selfIntersects(this.hullPoints());
    }

    /** the bones bound to this mesh, in binding order (older meshes: read from the weights) */
    boundBones(): Bone[] {
        const ids = new Set(this.boneIds);
        for (const v of this.vertices)
            for (const w of v.weights) ids.add(w.boneId);
        const byId = new Map<string, Bone>();
        for (const b of Bone.all) if (b.alive) byId.set(b.id, b);
        const bones = [...ids]
            .map((id) => byId.get(id))
            .filter((b): b is Bone => !!b);
        const depth = (b: Bone): number => (b.parent ? 1 + depth(b.parent) : 0);
        return bones.sort((a, b) => depth(a) - depth(b));
    }

    bindBone(bone: Bone) {
        if (this.locked) return;
        const bones = this.boundBones();
        if (bones.includes(bone)) return;
        const depth = (b: Bone): number => (b.parent ? 1 + depth(b.parent) : 0);
        const next = [...bones, bone].sort((a, b) => depth(a) - depth(b));
        // painted weights are kept: the new bone starts empty, paint it (or press Auto)
        if (this.manual) this.boneIds = next.map((b) => b.id);
        else this.weightTo(next);
        this.syncMesh();
        this.onChange?.(this);
    }

    unbindBone(bone: Bone) {
        if (this.locked) return;
        const rest = this.boundBones().filter((b) => b !== bone);
        this.boneIds = rest.map((b) => b.id);
        for (const v of this.vertices)
            v.weights = normalizeWeights(
                v.weights.filter((w) => w.boneId !== bone.id),
            );
        if (!this.manual && rest.length) this.weightTo(rest);
        else if (rest.length) {
            // vertices that only followed the removed bone take the closest of the others
            const loose = this.vertices.filter((v) => !v.weights.length);
            const w = distanceWeights(
                loose.map((v) => this.rigidPoint(v)),
                rest.map((b) => ({
                    id: b.id,
                    ax: b.pivot.x,
                    ay: b.pivot.y,
                    bx: b.poll.x,
                    by: b.poll.y,
                })),
            );
            loose.forEach((v, i) => (v.weights = w[i]));
        }
        this.syncMesh();
        this.onChange?.(this);
    }

    /** work the weights out from where the bones are */
    autoWeights() {
        const bones = this.boundBones();
        if (this.locked || !bones.length) return;
        this.manual = false;
        this.weightTo(bones);
        this.syncMesh();
        this.onChange?.(this);
    }

    /**
     * Auto weights from the skeleton: bind to `bones` (any bones, not just one chain) and give every vertex the
     * bones it sits closest to. `sharp` = how fast a bone's pull fades with distance (higher = harder edges),
     * `passes` = extra smoothing over the triangles. The result counts as hand-made, so it is kept as it is.
     * Returns how many bones were used.
     */
    autoWeightsFromBones(bones: Bone[], sharp = 3, passes = 2): number {
        if (this.locked || Bone.mode !== "setup") return 0;
        const depth = (b: Bone): number => (b.parent ? 1 + depth(b.parent) : 0);
        const live = bones
            .filter((b) => b.alive && !b.ikRole)
            .sort((a, b) => depth(a) - depth(b));
        if (!live.length) return 0;
        this.boneIds = live.map((b) => b.id);
        const segs = live.map((b) => ({
            id: b.id,
            ax: b.pivot.x,
            ay: b.pivot.y,
            bx: b.poll.x,
            by: b.poll.y,
        }));
        const points = this.vertices.map((v) => this.rigidPoint(v));
        const w = distanceWeights(points, segs, sharp);
        this.vertices.forEach((v, i) => (v.weights = w[i]));
        for (let i = 0; i < passes; i++) {
            const next = smoothWeights(
                this.vertices.map((v) => v.weights),
                this.indices,
            );
            this.vertices.forEach((v, j) => (v.weights = next[j]));
        }
        this.manual = true;
        this.smooth = false;
        this.syncMesh();
        this.onChange?.(this);
        return live.length;
    }

    smoothAllWeights() {
        if (this.locked || !this.hasWeights) return;
        const next = smoothWeights(
            this.vertices.map((v) => v.weights),
            this.indices,
        );
        this.vertices.forEach((v, i) => (v.weights = next[i]));
        this.manual = true;
        this.smooth = false;
        this.syncMesh();
        this.onChange?.(this);
    }

    /** brush: add (amount > 0) or take away this bone around a world point, strongest in the middle */
    paint(
        bone: Bone,
        wx: number,
        wy: number,
        radius: number,
        amount: number,
        /** where the vertices are on screen (posing); default: the setup shape */
        at?: { x: number; y: number }[],
    ) {
        if (this.locked) return;
        let hit = false;
        for (const [i, v] of this.vertices.entries()) {
            const p = at?.[i] ?? this.rigidPoint(v);
            const d = Math.hypot(p.x - wx, p.y - wy);
            if (d > radius) continue;
            v.weights = paintWeight(
                v.weights,
                bone.id,
                amount * (1 - (d / radius) * 0.5),
            );
            hit = true;
        }
        if (!hit) return;
        this.manual = true;
        this.smooth = false; // the smooth bend ignores weights, so painting turns it off
        if (!this.boneIds.includes(bone.id)) this.boneIds.push(bone.id);
        this.syncMesh();
        this.onChange?.(this);
    }

    /** the number of bones this mesh is bound to (0 = rigid) */
    get boundBoneCount(): number {
        const ids = new Set<string>();
        for (const v of this.vertices) for (const w of v.weights) ids.add(w.boneId);
        return ids.size;
    }

    /** true if any vertex follows one of these bones */
    usesAnyBone(bones: Bone[]): boolean {
        const ids = new Set(bones.map((b) => b.id));
        return this.vertices.some((v) => v.weights.some((w) => ids.has(w.boneId)));
    }

    /**
     * Make sure a plain grid has about four rows per bone along the chain's direction (and a few across).
     * Does nothing once the vertices were edited by hand (extra / moved vertices or forced edges).
     */
    private refineAlong(chain: Bone[]) {
        const plainGrid =
            this.outline.length === 0 &&
            this.edges.length === 0 &&
            this.vertices.length === (this.cols + 1) * (this.rows + 1);
        if (!plainGrid) return;

        // chain direction, from the first pivot to the last tip, in the rectangle's own axes
        const first = chain[0];
        const last = chain[chain.length - 1];
        const r = this.rect.rotation;
        const dx = last.poll.x - first.pivot.x;
        const dy = last.poll.y - first.pivot.y;
        const lx = dx * Math.cos(r) + dy * Math.sin(r);
        const ly = -dx * Math.sin(r) + dy * Math.cos(r);
        const alongX = Math.abs(lx) * this.rect.displayWidth >= Math.abs(ly) * this.rect.displayHeight;

        const want = clampGrid(chain.length * 4);
        const across = 4;
        const cols = alongX ? want : across;
        const rows = alongX ? across : want;
        if (cols <= this.cols && rows <= this.rows) return;
        this.cols = Math.max(this.cols, cols);
        this.rows = Math.max(this.rows, rows);
        const { verts, tris } = makeGrid(this.cols, this.rows);
        this.vertices = verts.map((v) => ({ ...v, weights: [] }));
        this.indices = this.trimmed(tris);
        this.rebuildGeometry();
    }

    setSmooth(on: boolean) {
        if (this.locked || on === this.smooth) return;
        this.smooth = on;
        this.onChange?.(this);
    }

    /** the bones of the smooth bend, root first (empty = ordinary skinning) */
    curveChain(): Bone[] {
        if (!this.smooth) return [];
        const ids = new Set(
            this.vertices.flatMap((v) => v.weights.map((w) => w.boneId)),
        );
        const used = [...Bone.all].filter((b) => b.alive && ids.has(b.id));
        const depth = (b: Bone): number => (b.parent ? 1 + depth(b.parent) : 0);
        used.sort((a, b) => depth(a) - depth(b));
        if (used.length < 2) return [];
        // walk up from the last bone to the first one
        const chain: Bone[] = [];
        for (let b: Bone | null = used[used.length - 1]; b; b = b.parent) {
            chain.unshift(b);
            if (b === used[0]) return chain;
        }
        return []; // not one line of parents and children
    }

    /** the curve's control points right now */
    private joints(bones: Bone[]) {
        const last = bones[bones.length - 1];
        return [
            ...bones.map((b) => ({ x: b.pivot.x, y: b.pivot.y })),
            { x: last.poll.x, y: last.poll.y },
        ];
    }

    /** back to a rigid mesh (setup mode only) */
    clearWeights() {
        if (this.locked) return;
        for (const v of this.vertices) v.weights = [];
        this.boneIds = [];
        this.manual = false;
        this.syncMesh();
        this.onChange?.(this);
    }

    /** point weights at other bones (used when a bone chain is duplicated); bones that are not in the map stay as they are */
    remapBones(map: Map<string, string>) {
        this.boneIds = this.boneIds.map((id) => map.get(id) ?? id);
        for (const v of this.vertices)
            v.weights = v.weights.map((w) => ({
                boneId: map.get(w.boneId) ?? w.boneId,
                weight: w.weight,
            }));
        this.syncMesh();
    }

    // ------------------------------------------------------------------
    // Binding & skinning
    // ------------------------------------------------------------------

    /**
     * Remember every vertex in the frame of each bone that pulls on it. Must run while the rectangle and the bones
     * are in their setup pose (that is exactly when enterPose() runs).
     */
    private bindPose() {
        this.bound = false;
        this.bindBones = [];
        this.bindX = [];
        this.bindY = [];
        this.curveBones = this.curveChain();
        this.curveBinds = [];
        if (!this.hasWeights) return;
        if (this.curveBones.length) {
            const joints = this.joints(this.curveBones);
            this.curveBinds = this.vertices.map((v) =>
                bindToCurve(joints, this.rigidPoint(v)),
            );
        }

        const byId = new Map<string, Bone>();
        for (const b of Bone.all) if (b.alive) byId.set(b.id, b);

        for (const v of this.vertices) {
            const p = this.rigidPoint(v);
            const bones: (Bone | null)[] = [];
            const xs: number[] = [];
            const ys: number[] = [];
            for (const w of v.weights) {
                const b = byId.get(w.boneId) ?? null;
                bones.push(b);
                const l = b
                    ? toBoneLocal(p.x, p.y, b.pivot.x, b.pivot.y, b.angle)
                    : { x: 0, y: 0 };
                xs.push(l.x);
                ys.push(l.y);
            }
            this.bindBones.push(bones);
            this.bindX.push(xs);
            this.bindY.push(ys);
        }
        this.bound = true;
    }

    /**
     * Write the world position of every vertex into the Phaser object.
     * skinned = vertices with weights follow their bones; otherwise (or without weights) they follow the rectangle.
     */
    private writeVertices(skinned: boolean) {
        const out = this.mesh.vertices;
        // a bone's cosine / sine are the same for all of its vertices: work them out once per call
        const frames = new Map<Bone, { c: number; s: number }>();

        const curve =
            skinned &&
            this.curveBinds.length === this.vertices.length &&
            this.curveBones.every((b) => b.alive)
                ? this.joints(this.curveBones)
                : null;

        for (let i = 0; i < this.vertices.length; i++) {
            const v = this.vertices[i];
            let pos: { x: number; y: number } | null = curve
                ? followCurve(curve, this.curveBinds[i])
                : null;

            if (!pos && skinned && v.weights.length > 0) {
                let sx = 0;
                let sy = 0;
                let total = 0;
                const bones = this.bindBones[i];
                for (let k = 0; k < v.weights.length; k++) {
                    const b = bones[k];
                    const w = v.weights[k].weight;
                    if (!b || !b.alive || w <= 0) continue;
                    let f = frames.get(b);
                    if (!f) {
                        const a = b.angle;
                        f = { c: Math.cos(a), s: Math.sin(a) };
                        frames.set(b, f);
                    }
                    const lx = this.bindX[i][k];
                    const ly = this.bindY[i][k];
                    sx += (b.pivot.x + lx * f.c - ly * f.s) * w;
                    sy += (b.pivot.y + lx * f.s + ly * f.c) * w;
                    total += w;
                }
                // weights may add up to less than 1: the leftover share stays rigid under the rectangle
                let declared = 0;
                for (const w of v.weights) declared += w.weight;
                const rest = Math.max(0, 1 - declared);
                if (total > 1e-6) {
                    const r = rest > 1e-6 ? this.rigidPoint(v) : null;
                    const den = total + rest;
                    pos = r
                        ? {
                              x: (sx + r.x * rest) / den,
                              y: (sy + r.y * rest) / den,
                          }
                        : { x: sx / total, y: sy / total };
                }
            }

            // no weights (or no bone left to follow): rigid under the rectangle
            if (!pos) pos = this.rigidPoint(v);
            out[i * 4] = pos.x;
            out[i * 4 + 1] = pos.y;
        }
    }

    /** put the Phaser object in step with the rectangle (visibility, layer, vertices) */
    private syncMesh() {
        const m = this.mesh;
        if (!m) return;
        const visible = this.alive && !this.hidden;
        m.setVisible(visible).setDepth(this.rect.depth);
        if (visible) this.writeVertices(this.bound && Bone.mode === "pose");
    }

    // ------------------------------------------------------------------
    // Keep the mesh in step with the rectangle (same pattern as Sprite)
    // ------------------------------------------------------------------

    updateHandles() {
        super.updateHandles();
        this.syncMesh();
    }

    setLayer(depth: number) {
        super.setLayer(depth);
        this.syncMesh();
    }

    setVisible(v: boolean) {
        super.setVisible(v);
        this.syncMesh();
    }

    kill() {
        super.kill();
        Mesh.all.delete(this);
        this.syncMesh();
    }

    revive() {
        super.revive();
        Mesh.all.add(this);
        this.syncMesh();
    }

    /** meshes have no fill color (the rectangle must stay invisible) */
    setColor(_color: number) {
        void _color;
    }

    /** entering pose mode: the skeleton and the rectangle are in setup pose right now, so bind to them */
    enterPose() {
        super.enterPose();
        this.bindPose();
        this.syncMesh();
    }

    /** back to setup mode: rigid again */
    exitPose() {
        super.exitPose();
        this.bound = false;
        this.syncMesh();
    }

    // ------------------------------------------------------------------
    // Undo / redo / save
    // ------------------------------------------------------------------

    snapshot(): MeshState {
        return {
            ...super.snapshot(),
            texture: this.textureKey,
            cols: this.cols,
            rows: this.rows,
            trim: this.trim,
            vertices: this.vertices.map((v) => ({
                x: v.x,
                y: v.y,
                u: v.u,
                v: v.v,
                weights: v.weights.map((w) => ({ ...w })),
            })),
            indices: [...this.indices],
            edges: this.edges.map(([a, b]) => [a, b]),
            outline: [...this.outline],
            drawn: this.drawn.map((p) => ({ ...p })),
            smooth: this.smooth,
            boneIds: [...this.boneIds],
            manual: this.manual,
        };
    }

    restore(
        s: Omit<RectState, "id" | "parentBone"> & {
            texture?: string;
            cols?: number;
            rows?: number;
            trim?: boolean;
            vertices?: MeshVertex[];
            indices?: number[];
            edges?: [number, number][];
            outline?: number[];
            drawn?: { x: number; y: number }[];
            smooth?: boolean;
            boneIds?: string[];
            manual?: boolean;
        },
    ) {
        super.restore(s); // this also gives the rectangle a fill again...
        this.rect.setFillStyle(0xffffff, 0); // ...so take it away
        if (s.texture && s.texture !== this.textureKey) {
            this.textureKey = s.texture;
            this.mesh.setTexture(s.texture);
            this.opaque = undefined; // another picture: read it again when needed
        }
        if (s.trim !== undefined) this.trim = s.trim;
        this.smooth = s.smooth ?? false;
        this.boneIds = [...(s.boneIds ?? [])];
        this.manual = s.manual ?? false;
        if (s.cols !== undefined) this.cols = clampGrid(s.cols);
        if (s.rows !== undefined) this.rows = clampGrid(s.rows);
        if (s.vertices && s.indices) {
            this.vertices = s.vertices.map((v) => ({
                ...v,
                weights: v.weights.map((w) => ({ ...w })),
            }));
            this.indices = [...s.indices];
            this.edges = (s.edges ?? []).map(([a, b]) => [a, b]);
            this.outline = [...(s.outline ?? [])];
            this.drawn = (s.drawn ?? []).map((p) => ({ ...p }));
            this.rebuildGeometry();
        }
        this.bound = false;
        this.syncMesh();
    }
}

