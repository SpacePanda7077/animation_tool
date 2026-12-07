import type { Scene, GameObjects } from "phaser";
import { Rect, type RectState } from "./Rect";
import { Bone } from "./Bone";
import type { sprite_config } from "../configuration";
import {
    MAX_GRID,
    applyBendChain,
    autoWeights,
    barycentric,
    buildBendChains,
    constrainedDelaunay,
    edgeKey,
    generateHullMesh,
    isCorner,
    keepOpaqueTriangles,
    makeGrid,
    mixWeights,
    neighborLists,
    paintWeight,
    pointInPolygon,
    polygonArea,
    polygonSelfIntersects,
    smoothWeight,
    snapUnit,
    toBoneLocal,
    triangulateFaces,
    triangulateInHull,
    type ResolvedZone,
    type Weight,
} from "./mesh-math";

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
    /** an outline vertex that Generate added along an outline edge (the ones you drew have no flag). Generate rebuilds these. */
    auto?: boolean;
};

/**
 * A bend zone at a joint: you choose where along the limb the two bones hand over to each other, and how
 * softly. `child` is the lower bone of the joint (the upper bone is its parent). The zone sits on the joint
 * (the child's pivot) and is measured along the limb in world units.
 */
export type BendZone = {
    child: string;
    center: number;
    width: number;
    /** 0 = straight ramp, 1 = smooth S-curve */
    curve: number;
};

/** a bone's pose in the world: where it starts, where its tip is, and which way it points */
type BoneFrame = { px: number; py: number; tx: number; ty: number; angle: number };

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
    /** the outline: vertex indices in order around the shape. Empty = no outline (plain rectangle mesh). */
    hull: number[];
    /** the bend zones (the weights they produced are saved with the vertices) */
    zones: BendZone[];
    /** hand-made faces (see Mesh.faces) and whether the mesh is made of them */
    faces: number[][];
    manual: boolean;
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
    /**
     * The outline (Spine's "hull"): vertex indices in order around the shape you drew. When it has 3 or more
     * vertices the mesh only covers the inside of it, and the four-corner rule no longer applies.
     */
    hull: number[] = [];
    /** bend zones, see BendZone. They only decide how the upper / lower bone weights are split. */
    zones: BendZone[] = [];
    /**
     * Hand-made faces (Godot-style): each is a list of vertex indices in order around it (a quad, usually).
     * In manual mode the triangles come ONLY from these faces, cut up for you, and nothing is triangulated
     * automatically, so you decide exactly where the edges (and the bends) go.
     */
    faces: number[][] = [];
    /** manual mode: true once you start making faces (stays true even if you delete them all) */
    manual = false;

    /**
     * The setup pose, remembered when pose mode starts. Vertices and weights always belong to the SETUP pose, so
     * to edit them while you are looking at a pose the mesh works out setup positions from these.
     */
    private setupRect: {
        x: number;
        y: number;
        rotation: number;
        w: number;
        h: number;
    } | null = null;
    private setupFrames = new Map<string, BoneFrame>();
    /** where each vertex is on screen right now (written with the vertices, used to hit-test while posed) */
    private shown: { x: number; y: number }[] = [];

    /** pose mode: per vertex, per weight, the bone and the vertex in that bone's frame at bind time */
    private bound = false;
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

        // flipV = true: Phaser 4 textures are uploaded upside-down for the GPU (its own images use v = 1 at the top),
        // while the vertices here use v = 0 at the top (also what the export and the transparency lookup expect).
        // The flag flips at draw time only, so every stored u / v stays as it is.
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
        this.hull = [];
        this.faces = [];
        this.manual = false;
        this.indices = this.trimmed(tris);
        this.neighbors = null;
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
     * Throw away every extra vertex (and the outline) and go back to just the four corners.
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
        const r = this.rect;
        const lx = v.x * r.displayWidth;
        const ly = v.y * r.displayHeight;
        const c = Math.cos(r.rotation);
        const s = Math.sin(r.rotation);
        return { x: r.x + lx * c - ly * s, y: r.y + lx * s + ly * c };
    }

    /** true while a pose is shown and the setup pose is remembered (so vertices / weights can still be edited) */
    get posed(): boolean {
        return Bone.mode === "pose" && this.setupRect !== null;
    }

    /** vertices and weights can be edited: in setup mode, and in pose mode too (see `posed`) */
    private get editable(): boolean {
        return !this.locked || this.posed;
    }

    /** where a vertex is in the SETUP pose (world). Same as rigidPoint in setup mode. */
    basePoint(v: { x: number; y: number }): { x: number; y: number } {
        const r = this.posed ? this.setupRect : null;
        if (!r) return this.rigidPoint(v);
        const lx = v.x * r.w;
        const ly = v.y * r.h;
        const c = Math.cos(r.rotation);
        const s = Math.sin(r.rotation);
        return { x: r.x + lx * c - ly * s, y: r.y + lx * s + ly * c };
    }

    /** a world point in the SETUP pose -> unit space (the opposite of basePoint) */
    baseUnit(wx: number, wy: number): { x: number; y: number } {
        const r = this.posed ? this.setupRect : null;
        if (!r) return this.unitFromWorld(wx, wy);
        const dx = wx - r.x;
        const dy = wy - r.y;
        const c = Math.cos(r.rotation);
        const s = Math.sin(r.rotation);
        return {
            x: (dx * c + dy * s) / (r.w || 1),
            y: (-dx * s + dy * c) / (r.h || 1),
        };
    }

    /** where vertex i is on screen right now (skinned by the pose when one is shown) */
    displayPoint(i: number): { x: number; y: number } {
        const v = this.vertices[i];
        if (this.posed && this.bound && this.shown.length === this.vertices.length)
            return this.shown[i];
        return this.rigidPoint(v);
    }

    /** a bone's setup pose while posed (what the vertices were bound to), otherwise its live pose */
    private frameOf(b: Bone): BoneFrame {
        const saved = this.posed ? this.setupFrames.get(b.id) : undefined;
        return (
            saved ?? {
                px: b.pivot.x,
                py: b.pivot.y,
                tx: b.poll.x,
                ty: b.poll.y,
                angle: b.angle,
            }
        );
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
        this.hull = this.hull.filter((h) => h >= 0 && h < this.vertices.length);
        this.faces = this.faces.filter((f) =>
            f.every((k) => k >= 0 && k < this.vertices.length),
        );
        // manual mode: only your faces. With an outline: only its inside (the user's cut, so no alpha trim).
        this.indices = this.manual
            ? triangulateFaces(this.vertices, this.faces)
            : this.hasHull
              ? triangulateInHull(this.vertices, this.hull, this.edges)
              : this.trimmed(constrainedDelaunay(this.vertices, this.edges));
        this.neighbors = null;
        if (this.posed) this.rebindAll(); // vertices may have been added / removed
        this.rebuildGeometry();
        this.syncMesh();
        this.onChange?.(this);
    }

    // ------------------------------------------------------------------
    // Outline + Generate (Spine-style)
    // ------------------------------------------------------------------

    /** true once an outline has been drawn */
    get hasHull() {
        return this.hull.length >= 3;
    }

    /** the outline vertices, in order (unit space) */
    private hullRing(): MeshVertex[] {
        return this.hull.map((i) => this.vertices[i]);
    }

    /**
     * Use the outline you drew (points in unit space, in order around the shape) as the whole mesh: the
     * old vertices are replaced by just these points. Weights painted before are carried over to where
     * the new points land. Returns false if the outline is unusable (too few points, too small, or it crosses itself).
     * Call generate() afterwards to fill it in.
     */
    setHull(outline: { x: number; y: number }[]): boolean {
        if (this.locked || outline.length < 3) return false;
        const pts = outline.map((p) => snapUnit(p.x, p.y));
        if (polygonArea(pts) < 1e-4 || polygonSelfIntersects(pts)) return false;
        const carried = this.hasWeights
            ? pts.map((p) => this.weightsAt(p))
            : null;
        this.vertices = pts.map((p, i) => ({
            x: p.x,
            y: p.y,
            u: p.x + 0.5,
            v: p.y + 0.5,
            weights: carried ? carried[i] : [],
        }));
        this.hull = pts.map((_, i) => i);
        this.edges = [];
        this.faces = [];
        this.manual = false;
        this.bound = false;
        this.retriangulate();
        return true;
    }

    /**
     * Fill the outline with vertices and triangles. `detail` is roughly how many vertices fit across the longest
     * side (bigger = finer mesh). Vertices that Generate added earlier are rebuilt, the ones you drew are kept,
     * so you can try other detail levels. Forced edges are cleared. Weights are carried over.
     */
    generate(detail: number): boolean {
        if (this.locked || !this.hasHull) return false;
        const drawn = this.hullRing().filter((v) => !v.auto);
        const outline = drawn.length >= 3 ? drawn : this.hullRing();
        const r = this.rect;
        const gen = generateHullMesh(
            outline,
            r.displayWidth,
            r.displayHeight,
            detail,
        );
        const carried = this.hasWeights
            ? gen.points.map((p) => this.weightsAt(p))
            : null;
        this.vertices = gen.points.map((p, i) => ({
            x: p.x,
            y: p.y,
            u: p.x + 0.5,
            v: p.y + 0.5,
            weights: carried ? carried[i] : [],
            ...(i < gen.hullCount && gen.auto[i] ? { auto: true } : {}),
        }));
        this.hull = Array.from({ length: gen.hullCount }, (_, i) => i);
        this.edges = [];
        this.faces = [];
        this.manual = false;
        this.bound = false;
        this.retriangulate();
        return true;
    }

    /** is this vertex part of the outline */
    isHullVertex(i: number): boolean {
        return this.hull.includes(i);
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
        if (!this.editable) return false;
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
        if (!this.editable) return false;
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
        const pts = this.vertices.map((_, i) => this.displayPoint(i));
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
        const r = this.rect;
        const dx = wx - r.x;
        const dy = wy - r.y;
        const c = Math.cos(r.rotation);
        const s = Math.sin(r.rotation);
        return {
            x: (dx * c + dy * s) / (r.displayWidth || 1),
            y: (-dx * s + dy * c) / (r.displayHeight || 1),
        };
    }

    /** the closest vertex within `radius` (world units) of a world point, or -1 */
    vertexAt(wx: number, wy: number, radius: number): number {
        let best = -1;
        let bestD = radius;
        this.vertices.forEach((_, i) => {
            const p = this.displayPoint(i);
            const d = Math.hypot(p.x - wx, p.y - wy);
            if (d <= bestD) {
                bestD = d;
                best = i;
            }
        });
        return best;
    }

    /** the four picture corners are pinned, but only while there is no outline and no hand-made faces */
    isCornerVertex(i: number) {
        const v = this.vertices[i];
        return !this.hasHull && !this.manual && !!v && isCorner(v.x, v.y);
    }

    /**
     * Drag a vertex. The picture moves with it (the texture coordinates follow the vertex), so the image is not
     * distorted. The triangles are only worked out again when you let go: call retriangulate().
     */
    moveVertex(i: number, wx: number, wy: number) {
        const v = this.vertices[i];
        if (!this.editable || !v || this.isCornerVertex(i)) return;
        const u = this.posed
            ? this.setupUnitUnder(i, wx, wy)
            : this.unitFromWorld(wx, wy);
        if (!u) return;
        const p = snapUnit(u.x, u.y);
        if (this.hasHull) {
            // the outline must not cross itself, and inside points must stay inside it
            const ring = this.hullRing();
            if (this.isHullVertex(i)) {
                const k = this.hull.indexOf(i);
                if (
                    polygonSelfIntersects(ring.map((q, j) => (j === k ? p : q)))
                )
                    return;
            } else if (!pointInPolygon(p, ring)) return;
        }
        v.x = p.x;
        v.y = p.y;
        v.u = p.x + 0.5;
        v.v = p.y + 0.5;
        this.mesh.vertices[i * 4 + 2] = v.u;
        this.mesh.vertices[i * 4 + 3] = v.v;
        if (this.posed) this.rebindAll();
        this.syncMesh();
        this.onChange?.(this);
    }

    /**
     * While a pose is shown you drag a vertex where you SEE it, but it has to be stored in the setup pose. Near one
     * vertex the skinning is a rotation (scaled by how much the weights agree), so undoing it is a small sum:
     * move the setup position by the pointer's offset, turned back by that rotation. Null if the bones pull in
     * opposite directions there (no sensible answer).
     */
    private setupUnitUnder(
        i: number,
        wx: number,
        wy: number,
    ): { x: number; y: number } | null {
        const v = this.vertices[i];
        const rect = this.setupRect;
        if (!rect) return null;
        let m = 0;
        let n = 0;
        let covered = 0;
        const bones = this.bound ? this.bindBones[i] : undefined;
        if (bones) {
            v.weights.forEach((w, k) => {
                const b = bones[k];
                const f = b && b.alive ? this.setupFrames.get(b.id) : undefined;
                if (!b || !f || w.weight <= 0) return;
                const d = b.angle - f.angle;
                m += w.weight * Math.cos(d);
                n += w.weight * Math.sin(d);
                covered += w.weight;
            });
        }
        // whatever the weights do not cover follows the rectangle
        const rest = Math.max(0, 1 - covered);
        const dr = this.rect.rotation - rect.rotation;
        m += rest * Math.cos(dr);
        n += rest * Math.sin(dr);
        const det = m * m + n * n;
        if (det < 0.05) return null;
        const now = this.displayPoint(i);
        const dx = wx - now.x;
        const dy = wy - now.y;
        const base = this.basePoint(v);
        return this.baseUnit(
            base.x + (m * dx + n * dy) / det,
            base.y + (-n * dx + m * dy) / det,
        );
    }

    /**
     * A point you clicked on the posed mesh -> unit space in the setup pose: find the triangle it is in on screen and
     * use the same spot of that triangle in the setup pose. Null outside the mesh.
     */
    private setupUnitInMesh(
        wx: number,
        wy: number,
    ): { x: number; y: number } | null {
        const at = { x: wx, y: wy };
        for (let t = 0; t < this.indices.length; t += 3) {
            const ids = [this.indices[t], this.indices[t + 1], this.indices[t + 2]];
            const b = barycentric(
                at,
                this.displayPoint(ids[0]),
                this.displayPoint(ids[1]),
                this.displayPoint(ids[2]),
            );
            if (!b || !b.every((c) => c >= -1e-9)) continue;
            let x = 0;
            let y = 0;
            ids.forEach((id, k) => {
                const p = this.basePoint(this.vertices[id]);
                x += p.x * b[k];
                y += p.y * b[k];
            });
            return this.baseUnit(x, y);
        }
        return null;
    }

    /** add a vertex where you click (it takes its weights from the triangle it lands in). Returns its index, or -1. */
    addVertexAt(wx: number, wy: number): number {
        if (!this.editable) return -1;
        const u = this.posed
            ? this.setupUnitInMesh(wx, wy)
            : this.unitFromWorld(wx, wy);
        if (!u) return -1;
        if (Math.abs(u.x) > 0.5 + 1e-9 || Math.abs(u.y) > 0.5 + 1e-9) return -1;
        const before = this.vertices.length;
        const i = this.addVertexUnit(u);
        if (i >= before) this.retriangulate();
        return i;
    }

    /**
     * Add a vertex at a unit-space point (it takes its weights from the triangle it lands in) without touching the
     * triangles. Returns its index, an existing vertex's index if one is already there, or -1 (outside the outline).
     */
    addVertexUnit(u: { x: number; y: number }): number {
        const p = snapUnit(u.x, u.y);
        const near = this.vertices.findIndex(
            (v) => Math.hypot(v.x - p.x, v.y - p.y) < 0.004,
        );
        if (near >= 0) return near;
        // with an outline, points can only be added inside it
        if (this.hasHull && !pointInPolygon(p, this.hullRing())) return -1;

        const weights = this.weightsAt(p);

        this.vertices.push({
            x: p.x,
            y: p.y,
            u: p.x + 0.5,
            v: p.y + 0.5,
            weights,
        });
        return this.vertices.length - 1;
    }

    // ------------------------------------------------------------------
    // Hand-made faces (Godot-style quads)
    // ------------------------------------------------------------------

    /**
     * Start making faces by hand. A fresh mesh (just the four corners, nothing painted) is cleared so you start
     * from nothing; a mesh that already has work in it keeps its triangles, as faces, so nothing disappears.
     */
    private ensureManual() {
        if (this.manual) return;
        const pristine =
            this.vertices.length === 4 &&
            !this.hasHull &&
            !this.hasWeights &&
            this.vertices.every((v) => isCorner(v.x, v.y));
        if (pristine) {
            this.vertices = [];
            this.indices = [];
            this.faces = [];
        } else {
            this.faces = [];
            for (let t = 0; t < this.indices.length; t += 3)
                this.faces.push([
                    this.indices[t],
                    this.indices[t + 1],
                    this.indices[t + 2],
                ]);
        }
        this.edges = [];
        this.hull = [];
        this.manual = true;
    }

    /** switch to hand-made faces now (see ensureManual); the editor calls this just before it creates points */
    startManual() {
        if (this.editable) this.ensureManual();
    }

    /**
     * A point under the pointer as unit space in the SETUP pose, for placing new points: plain mapping in setup mode,
     * through the triangle you are over while a pose is shown (null if you are not over the mesh then).
     */
    setupUnitAt(wx: number, wy: number): { x: number; y: number } | null {
        const u = this.posed
            ? this.setupUnitInMesh(wx, wy)
            : this.unitFromWorld(wx, wy);
        if (!u) return null;
        return {
            x: Math.max(-0.5, Math.min(0.5, u.x)),
            y: Math.max(-0.5, Math.min(0.5, u.y)),
        };
    }

    /**
     * Make a face from vertices, listed in order around it. A quad is cut into two triangles for you (along its
     * shorter diagonal), any other polygon is cut up too. Returns false if it is not a usable face (fewer than three
     * different vertices, crosses itself, or has no area) or already exists.
     */
    addFace(ids: number[]): boolean {
        if (!this.editable) return false;
        if (
            new Set(ids).size !== ids.length ||
            ids.length < 3 ||
            ids.some((i) => i < 0 || i >= this.vertices.length)
        )
            return false;
        const ring = ids.map((i) => this.vertices[i]);
        if (polygonArea(ring) < 1e-6 || polygonSelfIntersects(ring))
            return false;
        const key = [...ids].sort((a, b) => a - b).join(",");
        if (
            this.faces.some(
                (f) => [...f].sort((a, b) => a - b).join(",") === key,
            )
        )
            return false;
        this.ensureManual();
        this.faces.push([...ids]);
        this.retriangulate();
        this.onChange?.(this);
        return true;
    }

    /** the topmost hand-made face under a world point (as you see it), or -1 */
    faceAt(wx: number, wy: number): number {
        const at = { x: wx, y: wy };
        for (let f = this.faces.length - 1; f >= 0; f--) {
            const ring = this.faces[f].map((k) => this.displayPoint(k));
            if (ring.length >= 3 && pointInPolygon(at, ring)) return f;
        }
        return -1;
    }

    /** delete a face (its vertices stay) */
    removeFace(f: number): boolean {
        if (!this.editable || f < 0 || f >= this.faces.length) return false;
        this.faces.splice(f, 1);
        this.retriangulate();
        this.onChange?.(this);
        return true;
    }

    /** start over in manual mode with no vertices at all (the weights go with them) */
    clearMesh() {
        if (!this.editable) return;
        this.vertices = [];
        this.indices = [];
        this.edges = [];
        this.hull = [];
        this.faces = [];
        this.manual = true;
        this.bound = false;
        this.retriangulate();
        this.onChange?.(this);
    }

    /**
     * The weights a new vertex at unit point p should start with: its three triangle corners' weights mixed;
     * outside every triangle, a copy of the nearest vertex's. Empty if the mesh has no weights.
     */
    private weightsAt(p: { x: number; y: number }): VertexWeight[] {
        if (!this.hasWeights) return [];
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
                const w = mixWeights(
                    [ia, ib, ic].map((k) => this.vertices[k].weights),
                    b,
                );
                if (w.length > 0) return w;
                break;
            }
        }
        let best = 0;
        let bestD = Infinity;
        this.vertices.forEach((v, i) => {
            const d = Math.hypot(v.x - p.x, v.y - p.y);
            if (d < bestD) {
                bestD = d;
                best = i;
            }
        });
        return this.vertices[best].weights.map((w) => ({ ...w }));
    }

    /**
     * Delete a vertex. Without an outline the four corners stay (and at least four vertices).
     * With one, any vertex can go, as long as the outline keeps 3 points and does not cross itself.
     */
    removeVertex(i: number): boolean {
        if (!this.editable || !this.vertices[i] || this.isCornerVertex(i))
            return false;
        if (this.hasHull) {
            if (this.isHullVertex(i)) {
                if (this.hull.length <= 3) return false;
                const rest = this.hull.filter((h) => h !== i);
                if (polygonSelfIntersects(rest.map((h) => this.vertices[h])))
                    return false;
            }
        } else if (!this.manual && this.vertices.length <= 4) return false;
        // a vertex taken out of a face leaves a smaller face (a quad becomes a triangle); too small or crossing = gone
        this.faces = this.faces
            .map((f) => f.filter((k) => k !== i).map((k) => (k > i ? k - 1 : k)))
            .filter(
                (f) =>
                    f.length >= 3 &&
                    !polygonSelfIntersects(
                        f.map((k) => this.vertices[k >= i ? k + 1 : k]),
                    ),
            );
        this.hull = this.hull
            .filter((h) => h !== i)
            .map((h) => (h > i ? h - 1 : h));
        this.vertices.splice(i, 1);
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
    // Weight painting (setup mode)
    // ------------------------------------------------------------------

    /** how much of `boneId` a vertex has (0 if it has none) */
    weightOf(i: number, boneId: string): number {
        return (
            this.vertices[i]?.weights.find((w) => w.boneId === boneId)
                ?.weight ?? 0
        );
    }

    /**
     * One dab of the brush at a world point. Vertices closer than `radius` are changed, most in the middle.
     *  add: more of the bone, remove: less of it, smooth: blend towards the neighbouring vertices.
     */
    paintAt(
        wx: number,
        wy: number,
        radius: number,
        boneId: string,
        mode: PaintMode,
        strength: number,
    ) {
        if (!this.editable || radius <= 0) return;
        if (mode === "smooth" && !this.neighbors)
            this.neighbors = neighborLists(this.vertices.length, this.indices);
        const nb = this.neighbors;

        const next = new Map<number, VertexWeight[]>();
        this.vertices.forEach((v, i) => {
            const p = this.displayPoint(i); // what you see, so it also works on a posed mesh
            const d = Math.hypot(p.x - wx, p.y - wy);
            if (d > radius) return;
            const amount = strength * (1 - (d / radius) ** 2);
            if (mode === "add")
                next.set(i, paintWeight(v.weights, boneId, amount));
            else if (mode === "remove")
                next.set(i, paintWeight(v.weights, boneId, -amount));
            else
                next.set(
                    i,
                    smoothWeight(
                        v.weights,
                        (nb?.[i] ?? []).map((j) => this.vertices[j].weights),
                        Math.min(1, amount),
                    ),
                );
        });
        if (next.size === 0) return;
        // applied after the loop so "smooth" reads the weights from before this dab
        for (const [i, w] of next) this.vertices[i].weights = w;
        if (this.posed) this.rebindAll();
        this.syncMesh();
        this.onChange?.(this);
    }

    // ------------------------------------------------------------------
    // Weights
    // ------------------------------------------------------------------

    /** true if at least one vertex follows a bone directly */
    get hasWeights() {
        return this.vertices.some((v) => v.weights.length > 0);
    }

    /**
     * Give every vertex weights from the bones that are nearest to it (measured in the setup pose).
     * Distance is measured to the whole bone, from its base to its tip.
     */
    autoWeight(bones: Bone[], maxBones = 2) {
        if (!this.editable) return;
        const live = bones.filter((b) => b.alive);
        if (live.length === 0) return;

        const segs = live.map((b) => {
            const f = this.frameOf(b);
            return { id: b.id, ax: f.px, ay: f.py, bx: f.tx, by: f.ty };
        });
        const size = Math.max(this.rect.displayWidth, this.rect.displayHeight);
        const w = autoWeights(
            this.vertices.map((v) => this.basePoint(v)),
            segs,
            maxBones,
            size * 0.02,
        );
        this.vertices.forEach((v, i) => (v.weights = w[i]));
        if (this.posed) this.rebindAll();
        this.syncMesh();
        this.onChange?.(this);
    }

    /** back to a rigid mesh */
    clearWeights() {
        if (!this.editable) return;
        for (const v of this.vertices) v.weights = [];
        if (this.posed) this.rebindAll();
        this.syncMesh();
        this.onChange?.(this);
    }

    /** point weights at other bones (used when a bone chain is duplicated); bones that are not in the map stay as they are */
    remapBones(map: Map<string, string>) {
        this.zones = this.zones.map((z) => ({
            ...z,
            child: map.get(z.child) ?? z.child,
        }));
        for (const v of this.vertices)
            v.weights = v.weights.map((w) => ({
                boneId: map.get(w.boneId) ?? w.boneId,
                weight: w.weight,
            }));
        this.syncMesh();
    }

    // ------------------------------------------------------------------
    // Bend zones (setup mode)
    // ------------------------------------------------------------------

    private boneById(id: string): Bone | null {
        for (const b of Bone.all) if (b.alive && b.id === id) return b;
        return null;
    }

    /** the world geometry of a zone; null when its bones are gone or the lower bone has no parent any more */
    zoneGeometry(z: BendZone): ResolvedZone | null {
        const c = this.boneById(z.child);
        const p = c?.parent;
        if (!c || !p || !p.alive) return null;
        const cf = this.frameOf(c); // the setup pose, even while a pose is shown
        const pf = this.frameOf(p);
        let ax = cf.tx - pf.px;
        let ay = cf.ty - pf.py;
        const len = Math.hypot(ax, ay);
        if (len < 1e-6) {
            ax = Math.cos(cf.angle);
            ay = Math.sin(cf.angle);
        } else {
            ax /= len;
            ay /= len;
        }
        return {
            parentId: p.id,
            childId: c.id,
            jx: cf.px,
            jy: cf.py,
            ax,
            ay,
            center: z.center,
            width: z.width,
            curve: z.curve,
        };
    }

    /** re-split the upper / lower bone weights of every zone (they are applied together, so chains agree) */
    private applyZones() {
        if (!this.editable) return;
        const resolved = this.zones
            .map((z) => this.zoneGeometry(z))
            .filter((z): z is ResolvedZone => !!z);
        if (resolved.length === 0) return;
        const pts = this.vertices.map((v) => this.basePoint(v));
        const emptyIsFull = !this.hasWeights;
        let cur = this.vertices.map((v) => v.weights);
        for (const chain of buildBendChains(resolved))
            cur = applyBendChain(pts, cur, chain, emptyIsFull);
        this.vertices.forEach((v, i) => (v.weights = cur[i]));
        if (this.posed) this.rebindAll();
        this.syncMesh();
    }

    /**
     * Add a bend zone at the joint where `bone` (the lower bone) meets its parent. Returns why it could not be
     * added, or null when it worked.
     */
    addZone(bone: Bone): string | null {
        if (!this.editable) return "Bend zones can not be edited right now.";
        const parent = bone.parent;
        if (!bone.alive || !parent)
            return "Pick the lower bone of a joint (it needs a parent bone), e.g. the forearm.";
        if (this.zones.some((z) => z.child === bone.id))
            return "That joint already has a bend zone.";
        if (this.zones.some((z) => this.boneById(z.child)?.parent === parent))
            return "The upper bone already has a bend zone to another bone.";
        const size = Math.max(this.rect.displayWidth, this.rect.displayHeight);
        this.zones.push({
            child: bone.id,
            center: 0,
            width: Math.max(
                6,
                Math.min(size, Math.min(parent.length, bone.length) * 0.5),
            ),
            curve: 0.6,
        });
        this.applyZones();
        this.onChange?.(this);
        return null;
    }

    /** move / resize / reshape a zone (the weights follow live) */
    updateZone(child: string, patch: Partial<Omit<BendZone, "child">>) {
        const z = this.zones.find((q) => q.child === child);
        if (!z || !this.editable) return;
        const size = Math.max(this.rect.displayWidth, this.rect.displayHeight);
        if (patch.center !== undefined)
            z.center = Math.max(-size * 2, Math.min(size * 2, patch.center));
        if (patch.width !== undefined)
            z.width = Math.max(2, Math.min(size * 2, patch.width));
        if (patch.curve !== undefined)
            z.curve = Math.max(0, Math.min(1, patch.curve));
        this.applyZones();
        this.onChange?.(this);
    }

    /** forget a zone. The weights it made stay as they are (paint or re-add a zone to change them). */
    removeZone(child: string) {
        if (!this.editable) return;
        this.zones = this.zones.filter((z) => z.child !== child);
        this.onChange?.(this);
    }

    // ------------------------------------------------------------------
    // Binding & skinning
    // ------------------------------------------------------------------

    /**
     * Remember every vertex in the frame of each bone that pulls on it. Must run while the rectangle and the bones
     * are in their setup pose (that is exactly when enterPose() runs).
     */
    private bindPose() {
        const r = this.rect;
        this.setupRect = {
            x: r.x,
            y: r.y,
            rotation: r.rotation,
            w: r.displayWidth,
            h: r.displayHeight,
        };
        this.setupFrames = new Map();
        for (const b of Bone.all)
            if (b.alive)
                this.setupFrames.set(b.id, {
                    px: b.pivot.x,
                    py: b.pivot.y,
                    tx: b.poll.x,
                    ty: b.poll.y,
                    angle: b.angle,
                });
        this.rebindAll();
    }

    /**
     * (Re)work out every vertex in the frame of each bone that pulls on it, from the SETUP pose. Runs when pose mode
     * starts, and again after any edit made while a pose is shown (the edit changed vertices or weights).
     */
    private rebindAll() {
        this.bound = false;
        this.bindBones = [];
        this.bindX = [];
        this.bindY = [];
        if (!this.hasWeights) return;

        const byId = new Map<string, Bone>();
        for (const b of Bone.all) if (b.alive) byId.set(b.id, b);

        for (const v of this.vertices) {
            const p = this.basePoint(v);
            const bones: (Bone | null)[] = [];
            const xs: number[] = [];
            const ys: number[] = [];
            for (const w of v.weights) {
                const b = byId.get(w.boneId) ?? null;
                bones.push(b);
                const f = b ? this.frameOf(b) : null;
                const l = f
                    ? toBoneLocal(p.x, p.y, f.px, f.py, f.angle)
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

        for (let i = 0; i < this.vertices.length; i++) {
            const v = this.vertices[i];
            let pos: { x: number; y: number } | null = null;

            if (skinned && v.weights.length > 0) {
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
            this.shown[i] = pos;
        }
        this.shown.length = this.vertices.length;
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
        this.setupRect = null;
        this.setupFrames = new Map();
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
                ...(v.auto ? { auto: true } : {}),
            })),
            indices: [...this.indices],
            edges: this.edges.map(([a, b]) => [a, b]),
            hull: [...this.hull],
            zones: this.zones.map((z) => ({ ...z })),
            faces: this.faces.map((f) => [...f]),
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
            hull?: number[];
            zones?: BendZone[];
            faces?: number[][];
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
        if (s.cols !== undefined) this.cols = clampGrid(s.cols);
        if (s.rows !== undefined) this.rows = clampGrid(s.rows);
        if (s.vertices && s.indices) {
            this.vertices = s.vertices.map((v) => ({
                ...v,
                weights: v.weights.map((w) => ({ ...w })),
            }));
            this.indices = [...s.indices];
            this.edges = (s.edges ?? []).map(([a, b]) => [a, b]);
            this.hull = [...(s.hull ?? [])];
            this.zones = (s.zones ?? []).map((z) => ({ ...z }));
            this.faces = (s.faces ?? []).map((f) => [...f]);
            this.manual = s.manual ?? false;
            this.neighbors = null;
            this.rebuildGeometry();
        }
        // while a pose is shown the new vertices / weights must be bound again; otherwise bind when pose mode starts
        if (this.posed) this.rebindAll();
        else this.bound = false;
        this.syncMesh();
    }
}
