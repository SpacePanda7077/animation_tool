import type { Scene, GameObjects, Input } from "phaser";
import { Bone } from "./objects/objetcs/Bone";
import { Rect } from "./objects/objetcs/Rect";
import { useMeshEditStore, type MeshTool } from "../../store/mesh-edit-store";
import { useObjectsStore } from "../../store/object-store";
import { BoxSelect } from "./box-select";
import type { Mesh } from "./objects/objetcs/Mesh";
import {
    polygonArea,
    polygonSelfIntersects,
    segmentsCross,
} from "./objects/objetcs/mesh-math";

/** blue (0) -> cyan -> green -> yellow -> red (1) */
function heat(t: number): number {
    const h = (1 - Math.max(0, Math.min(1, t))) * 4; // 0..4
    const seg = Math.floor(h);
    const f = h - seg;
    const [r, g, b] =
        seg === 0
            ? [1, f, 0]
            : seg === 1
              ? [1 - f, 1, 0]
              : seg === 2
                ? [0, 1, f]
                : [0, 1 - f, 1];
    return (
        (Math.round(r * 255) << 16) |
        (Math.round(g * 255) << 8) |
        Math.round(b * 255)
    );
}

/**
 * Edits a mesh on the canvas (see mesh-edit-store for what is being edited):
 *
 *  quads tool:    Godot-style. Click four points to make a quad; it is cut into two triangles for you. Click an
 *                 existing point to reuse it, so neighbouring quads share edges (put one right on a joint).
 *                 Enter closes a triangle / polygon early, clicking the first point does too, Backspace removes
 *                 the last point, Esc cancels, Shift+click a face deletes it.
 *  outline tool:  click around the part of the picture you want as a mesh. Click the first point (or press Enter)
 *                 to close the shape, Backspace removes the last point, Esc cancels the shape. Then press
 *                 Generate in the panel to fill it with vertices and triangles.
 *  vertices tool:
 *    - drag a vertex to move it
 *    - click an empty spot to add one
 *    - Shift + click a vertex to delete it
 *    - Ctrl + drag from one vertex to another to create a forced edge (orange)
 *    - Shift + click near an edge to delete it
 *  bend tool:     choose where a joint bends. Pick the lower bone of the joint in the layers list and press
 *                 "Add bend zone". A band appears across the limb: drag its middle handle to move where the
 *                 bend happens, drag the edge handles to change how far it spreads. Vertex colours show the
 *                 lower bone's pull (blue = none, red = all) live.
 *  weights tool:  paint with the brush. It paints the active bone (pick it in the layers list). Alt flips
 *                 add / remove while you hold it.
 *
 * In setup mode, bones, IK handles and every rectangle stop catching the mouse (so you can't drag them by accident)
 * and box select is off. Esc or deleting the mesh ends it.
 *
 * It also works in POSE mode, to preview what you do: the mesh is drawn deformed by the current pose, the brush and
 * the vertices act on what you see (they are stored in the setup pose), and the bones stay draggable so you can
 * pose them between strokes (a press on a bone handle never paints). Outlines and bend-zone handles are setup-mode
 * only (the bend sliders in the panel still work).
 */
export class MeshEditor {
    private scene: Scene;
    private gfx: GameObjects.Graphics;
    private mesh: Mesh | null = null;
    private dragging = -1;
    private moved = false;
    /** Ctrl+drag: vertex we started from when drawing a forced edge */
    private linking = -1;
    private pointer: { x: number; y: number } | null = null;
    /** outline tool: the points of the shape being drawn (unit space), not part of the mesh until it is closed */
    private draft: { x: number; y: number }[] = [];
    /** quads tool: the points of the face being made. `idx` = an existing vertex, otherwise a new point (unit space). */
    private quad: { idx?: number; x: number; y: number; wx: number; wy: number }[] =
        [];
    /** bend tool: the handle being dragged (centre of a zone, or one of its edges) */
    private zoneDrag: { child: string; kind: "center" | "edge" } | null = null;
    private prevGhost = false;
    /** the mode we last set the bones' ghost state for */
    private wasPosed = false;
    private disabled: Rect[] = [];
    private unsub: () => void;

    constructor(
        scene: Scene,
        private setGhost: (on: boolean) => void,
    ) {
        this.scene = scene;
        this.gfx = scene.add.graphics().setDepth(Bone.DEPTH + 40);
        scene.input.on("pointerdown", this.onDown, this);
        scene.input.on("pointermove", this.onMove, this);
        scene.input.on("pointerup", this.onUp, this);
        scene.input.on("pointerupoutside", this.onUp, this);
        window.addEventListener("keydown", this.onKey);
        this.unsub = useMeshEditStore.subscribe(() => this.sync());
    }

    destroy() {
        this.unsub();
        window.removeEventListener("keydown", this.onKey);
        const input = this.scene.input;
        input?.off("pointerdown", this.onDown, this);
        input?.off("pointermove", this.onMove, this);
        input?.off("pointerup", this.onUp, this);
        input?.off("pointerupoutside", this.onUp, this);
        this.exit();
        this.gfx.destroy();
    }

    /** every frame: redraw the overlay, and stop if editing no longer makes sense */
    update() {
        if (!this.mesh) return;
        if (!this.mesh.alive) {
            useMeshEditStore.getState().end();
            return;
        }
        // bones are ghosted (and un-clickable) in setup mode; in pose mode they must stay draggable
        const posed = useObjectsStore.getState().mode === "pose";
        if (posed !== this.wasPosed) {
            this.wasPosed = posed;
            this.setGhost(!posed);
        }
        this.draw();
    }

    private sync() {
        const { target, tool } = useMeshEditStore.getState();
        if (tool !== this.tool) {
            this.draft = [];
            this.quad = [];
        }
        this.tool = tool;
        if (target !== this.mesh) {
            this.exit();
            if (target) this.enter(target);
        }
    }

    private enter(mesh: Mesh) {
        this.mesh = mesh;
        BoxSelect.suspended = true;
        Bone.selectionLocked = true; // a brush press must not clear the active bone
        this.prevGhost = Bone.ghost;
        this.wasPosed = useObjectsStore.getState().mode === "pose";
        this.setGhost(!this.wasPosed);
        // nothing else may be picked or dragged while editing
        this.disabled = [];
        for (const o of useObjectsStore.getState().objects) {
            if (!(o instanceof Rect)) continue;
            o.deselect();
            const input = o.rect.input;
            if (input?.enabled) {
                input.enabled = false;
                this.disabled.push(o);
            }
        }
    }

    private exit() {
        if (!this.mesh) return;
        for (const r of this.disabled)
            if (r.rect.input) r.rect.input.enabled = true;
        this.disabled = [];
        BoxSelect.suspended = false;
        Bone.selectionLocked = false;
        this.setGhost(this.prevGhost);
        this.mesh = null;
        this.draft = [];
        this.quad = [];
        this.zoneDrag = null;
        this.painting = false;
        this.dragging = -1;
        this.linking = -1;
        this.gfx.clear();
    }

    private onKey = (e: KeyboardEvent) => {
        if (!this.mesh) return;
        const t = e.target as HTMLElement | null;
        if (t && /^(input|textarea|select)$/i.test(t.tagName)) return;
        const store = useMeshEditStore.getState();
        if (e.key === "Escape") {
            // first Esc throws away a half-drawn outline, the next one leaves mesh editing
            if (this.draft.length > 0 || this.quad.length > 0) {
                this.draft = [];
                this.quad = [];
                store.setNotice(null);
            } else store.end();
        } else if (this.tool === "quads" && this.quad.length > 0) {
            if (e.key === "Enter") {
                e.preventDefault();
                this.closeQuad();
            } else if (e.key === "Backspace") {
                e.preventDefault();
                this.quad.pop();
                store.setNotice(null);
            }
        } else if (this.tool === "outline" && this.draft.length > 0) {
            if (e.key === "Enter") {
                e.preventDefault();
                this.closeDraft();
            } else if (e.key === "Backspace") {
                e.preventDefault();
                this.draft.pop();
                store.setNotice(null);
            }
        }
    };

    /** quads tool: a click adds a point to the face (an existing vertex if you click one, else a new point) */
    private pressQuad(p: Input.Pointer, shift: boolean) {
        const mesh = this.mesh;
        if (!mesh) return;
        const store = useMeshEditStore.getState();
        // Shift+click deletes the face under the pointer
        if (shift) {
            const f = mesh.faceAt(p.worldX, p.worldY);
            if (f >= 0) {
                mesh.removeFace(f);
                store.setNotice(null);
            }
            return;
        }
        const hit = mesh.vertexAt(p.worldX, p.worldY, 12 * Rect.ui);
        if (hit >= 0) {
            const at = this.quad.findIndex((q) => q.idx === hit);
            if (at === 0 && this.quad.length >= 3) {
                this.closeQuad(); // back on the first point: close the shape
                return;
            }
            if (at >= 0) return; // already part of this face
            const v = mesh.vertices[hit];
            this.quad.push({ idx: hit, x: v.x, y: v.y, wx: p.worldX, wy: p.worldY });
        } else {
            const u = mesh.setupUnitAt(p.worldX, p.worldY);
            if (!u) {
                store.setNotice(
                    "While posing, new points can only go on top of the mesh. Switch to setup mode to add points elsewhere.",
                );
                return;
            }
            this.quad.push({ x: u.x, y: u.y, wx: p.worldX, wy: p.worldY });
        }
        store.setNotice(null);
        if (store.autoQuad && this.quad.length === 4) this.closeQuad();
    }

    /** make the face from the points clicked so far (new points become vertices now) */
    private closeQuad() {
        const mesh = this.mesh;
        if (!mesh) return;
        const store = useMeshEditStore.getState();
        if (this.quad.length < 3) {
            store.setNotice("A face needs at least 3 points.");
            return;
        }
        const pts = this.quad.map((q) => ({ x: q.x, y: q.y }));
        if (polygonArea(pts) < 1e-6 || polygonSelfIntersects(pts)) {
            store.setNotice(
                "Those points cross each other. Click them in order around the shape (Backspace removes the last one).",
            );
            this.quad.pop();
            return;
        }
        mesh.startManual(); // before creating points, so an old outline can not refuse them
        const ids = this.quad.map(
            (q) => q.idx ?? mesh.addVertexUnit({ x: q.x, y: q.y }),
        );
        this.quad = [];
        if (!mesh.addFace(ids)) {
            store.setNotice(
                "Could not make that face (two of its points are on top of each other, or it already exists).",
            );
            return;
        }
        store.setNotice(null);
    }

    /** turn the shape being drawn into the mesh outline */
    private closeDraft() {
        const mesh = this.mesh;
        const store = useMeshEditStore.getState();
        if (!mesh) return;
        if (this.draft.length < 3) {
            store.setNotice("An outline needs at least 3 points.");
            return;
        }
        if (!mesh.setHull(this.draft)) {
            store.setNotice(
                "That outline crosses itself or is too small. Backspace removes the last point.",
            );
            return;
        }
        this.draft = [];
        store.setNotice(null);
    }

    /** add a point to the shape being drawn (refuses a point whose line would cross the shape) */
    private addDraftPoint(wx: number, wy: number) {
        const mesh = this.mesh;
        if (!mesh) return;
        const store = useMeshEditStore.getState();
        const u = mesh.unitFromWorld(wx, wy);
        const p = {
            x: Math.max(-0.5, Math.min(0.5, u.x)),
            y: Math.max(-0.5, Math.min(0.5, u.y)),
        };
        const d = this.draft;
        const last = d[d.length - 1];
        if (last && Math.hypot(last.x - p.x, last.y - p.y) < 0.004) return;
        // the new line (last -> p) must not cross the earlier ones
        if (last) {
            for (let i = 0; i + 1 < d.length - 1; i++) {
                if (
                    segmentsCross(
                        last.x,
                        last.y,
                        p.x,
                        p.y,
                        d[i].x,
                        d[i].y,
                        d[i + 1].x,
                        d[i + 1].y,
                    )
                ) {
                    store.setNotice("That line would cross the outline.");
                    return;
                }
            }
        }
        // (the closing line is checked when the shape is closed, see Mesh.setHull)
        store.setNotice(null);
        d.push(p);
    }

    // ------------------------------------------------------------------ pointer

    private onDown(p: Input.Pointer, over?: GameObjects.GameObject[]) {
        const mesh = this.mesh;
        if (!mesh || ((p.event as MouseEvent).button ?? 0) !== 0) return;
        this.pointer = { x: p.worldX, y: p.worldY };
        const ev = p.event as MouseEvent;

        // posing: a press on a bone / IK handle is for the bone (rotate it to test the weights), not for the brush
        if (mesh.posed && over && over.length > 0) return;

        if (this.tool === "quads") {
            this.pressQuad(p, ev.shiftKey);
            return;
        }

        if (this.tool === "outline") {
            if (mesh.posed) {
                useMeshEditStore
                    .getState()
                    .setNotice("Drawing an outline needs setup mode.");
                return;
            }
            // clicking the first point closes the shape
            if (this.draft.length >= 3) {
                const f = mesh.rigidPoint(this.draft[0]);
                if (
                    Math.hypot(f.x - p.worldX, f.y - p.worldY) <=
                    12 * Rect.ui
                ) {
                    this.closeDraft();
                    return;
                }
            }
            this.addDraftPoint(p.worldX, p.worldY);
            return;
        }

        if (this.tool === "bend") {
            const hit = this.zoneHandleAt(p.worldX, p.worldY);
            if (hit) {
                useMeshEditStore.getState().setZone(hit.child);
                this.zoneDrag = hit;
            }
            return;
        }

        if (this.tool === "weights") {
            this.painting = true;
            this.dab(p);
            return;
        }

        const hit = mesh.vertexAt(p.worldX, p.worldY, 10 * Rect.ui);
        if (hit >= 0) {
            if (ev.shiftKey) {
                mesh.removeVertex(hit);
            } else if (ev.ctrlKey || ev.metaKey) {
                // start drawing a forced edge from this vertex
                this.linking = hit;
            } else {
                this.dragging = hit;
                this.moved = false;
            }
            return;
        }

        // Shift + click near an edge deletes it
        if (ev.shiftKey) {
            const ei = mesh.edgeAt(p.worldX, p.worldY, 8 * Rect.ui);
            if (ei >= 0) {
                const [a, b] = mesh.edges[ei];
                mesh.removeEdge(a, b);
            }
            return;
        }

        // empty spot: new vertex, and you can keep dragging it
        const added = mesh.addVertexAt(p.worldX, p.worldY);
        if (added >= 0) {
            this.dragging = added;
            this.moved = false;
        }
    }

    private onMove(p: Input.Pointer) {
        const mesh = this.mesh;
        if (!mesh) return;
        this.pointer = { x: p.worldX, y: p.worldY };
        const held = ((p.event as MouseEvent).buttons & 1) !== 0;
        if (!held) {
            this.onUp();
            return;
        }
        if (this.zoneDrag) {
            this.dragZone(p.worldX, p.worldY);
            return;
        }
        if (this.linking >= 0) {
            // only update the ghost line (drawn in draw())
            return;
        }
        if (this.dragging >= 0) {
            mesh.moveVertex(this.dragging, p.worldX, p.worldY);
            this.moved = true;
        }
    }

    private onUp() {
        const mesh = this.mesh;
        if (this.linking >= 0 && mesh && this.pointer) {
            const target = mesh.vertexAt(
                this.pointer.x,
                this.pointer.y,
                12 * Rect.ui,
            );
            if (target >= 0 && target !== this.linking) {
                mesh.addEdge(this.linking, target);
            }
        } else if (this.dragging >= 0 && this.moved) {
            mesh?.retriangulate();
        }
        this.dragging = -1;
        this.linking = -1;
        this.moved = false;
        this.painting = false;
        this.zoneDrag = null;
    }

    /** the zone handle under a world point (the closest one within reach), selected zone first on ties */
    private zoneHandleAt(
        wx: number,
        wy: number,
    ): { child: string; kind: "center" | "edge" } | null {
        const mesh = this.mesh;
        if (!mesh || mesh.posed) return null; // the bands live in the setup pose
        const selected = useMeshEditStore.getState().zone;
        const reach = 11 * Rect.ui;
        let best: { child: string; kind: "center" | "edge" } | null = null;
        let bestD = Infinity;
        const zones = [...mesh.zones].sort(
            (a, b) => Number(b.child === selected) - Number(a.child === selected),
        );
        for (const z of zones) {
            const g = mesh.zoneGeometry(z);
            if (!g) continue;
            const handles: [number, "center" | "edge"][] = [
                [z.center, "center"],
                [z.center - z.width / 2, "edge"],
                [z.center + z.width / 2, "edge"],
            ];
            for (const [t, kind] of handles) {
                const d = Math.hypot(
                    g.jx + g.ax * t - wx,
                    g.jy + g.ay * t - wy,
                );
                if (d <= reach && d < bestD - 1e-6) {
                    bestD = d;
                    best = { child: z.child, kind };
                }
            }
        }
        return best;
    }

    /** drag the handle: the pointer's position along the limb sets the zone's centre or half-width */
    private dragZone(wx: number, wy: number) {
        const mesh = this.mesh;
        const d = this.zoneDrag;
        if (!mesh || !d) return;
        const z = mesh.zones.find((q) => q.child === d.child);
        const g = z && mesh.zoneGeometry(z);
        if (!z || !g) return;
        const t = (wx - g.jx) * g.ax + (wy - g.jy) * g.ay;
        if (d.kind === "center") mesh.updateZone(z.child, { center: t });
        else mesh.updateZone(z.child, { width: 2 * Math.abs(t - z.center) });
    }

    private dab(p: Input.Pointer) {
        const bone = Bone.active;
        const mesh = this.mesh;
        if (!mesh || !bone || !bone.alive) return;
        const { brush, strength, paint } = useMeshEditStore.getState();
        const alt = (p.event as MouseEvent).altKey;
        const mode = alt
            ? paint === "add"
                ? "remove"
                : paint === "remove"
                  ? "add"
                  : paint
            : paint;
        mesh.paintAt(
            p.worldX,
            p.worldY,
            brush * Rect.ui,
            bone.id,
            mode,
            strength,
        );
    }

    // ------------------------------------------------------------------ overlay

    private drawZones(mesh: Mesh, g: GameObjects.Graphics, ui: number) {
        const selected = useMeshEditStore.getState().zone;
        const half = Math.max(mesh.rect.displayWidth, mesh.rect.displayHeight);
        for (const z of mesh.zones) {
            const geo = mesh.zoneGeometry(z);
            if (!geo) continue;
            const on = z.child === selected;
            const color = on ? 0xffd54f : 0xff9800;
            const nx = -geo.ay;
            const ny = geo.ax;
            const at = (t: number, side: number) => ({
                x: geo.jx + geo.ax * t + nx * side * half,
                y: geo.jy + geo.ay * t + ny * side * half,
            });
            const a0 = at(z.center - z.width / 2, -1);
            const a1 = at(z.center - z.width / 2, 1);
            const b0 = at(z.center + z.width / 2, -1);
            const b1 = at(z.center + z.width / 2, 1);

            // the band
            g.fillStyle(color, on ? 0.16 : 0.08);
            g.beginPath();
            g.moveTo(a0.x, a0.y);
            g.lineTo(a1.x, a1.y);
            g.lineTo(b1.x, b1.y);
            g.lineTo(b0.x, b0.y);
            g.closePath();
            g.fillPath();
            // its two edges, and the middle
            g.lineStyle(1.5 * ui, color, on ? 0.9 : 0.5);
            for (const [p, q] of [
                [a0, a1],
                [b0, b1],
            ]) {
                g.beginPath();
                g.moveTo(p.x, p.y);
                g.lineTo(q.x, q.y);
                g.strokePath();
            }
            const m0 = at(z.center, -1);
            const m1 = at(z.center, 1);
            g.lineStyle(1 * ui, color, on ? 0.7 : 0.35);
            g.beginPath();
            g.moveTo(m0.x, m0.y);
            g.lineTo(m1.x, m1.y);
            g.strokePath();

            // the joint
            g.fillStyle(0xffffff, 0.9);
            g.fillCircle(geo.jx, geo.jy, 3 * ui);

            // handles on the limb's axis: middle (round), edges (small)
            const ctr = at(z.center, 0);
            g.lineStyle(1.5 * ui, 0x000000, 0.9);
            g.fillStyle(on ? 0xffffff : color, 1);
            g.fillCircle(ctr.x, ctr.y, 8 * ui);
            g.strokeCircle(ctr.x, ctr.y, 8 * ui);
            for (const sgn of [-1, 1]) {
                const e = at(z.center + (sgn * z.width) / 2, 0);
                g.fillStyle(color, 1);
                g.fillCircle(e.x, e.y, 5.5 * ui);
                g.strokeCircle(e.x, e.y, 5.5 * ui);
            }
        }
    }

    private draw() {
        const mesh = this.mesh;
        const g = this.gfx;
        g.clear();
        if (!mesh) return;
        const ui = Rect.ui;
        // where the vertices are on screen (deformed by the pose while one is shown)
        const pts = mesh.vertices.map((_, i) => mesh.displayPoint(i));

        // triangles (faint white)
        g.lineStyle(1 * ui, 0xffffff, 0.35);
        for (let t = 0; t < mesh.indices.length; t += 3) {
            const a = pts[mesh.indices[t]];
            const b = pts[mesh.indices[t + 1]];
            const c = pts[mesh.indices[t + 2]];
            g.beginPath();
            g.moveTo(a.x, a.y);
            g.lineTo(b.x, b.y);
            g.lineTo(c.x, c.y);
            g.closePath();
            g.strokePath();
        }

        // hand-made faces: their borders, so the quads stand out from the triangles inside them
        if (mesh.manual) {
            g.lineStyle(1.5 * ui, 0x80deea, 0.9);
            for (const f of mesh.faces) {
                g.beginPath();
                f.forEach((vi, k) => {
                    const q = pts[vi];
                    if (!q) return;
                    if (k === 0) g.moveTo(q.x, q.y);
                    else g.lineTo(q.x, q.y);
                });
                g.closePath();
                g.strokePath();
            }
        }

        // the face being made
        if (this.tool === "quads" && this.quad.length > 0) {
            const dp = this.quad.map((q) =>
                q.idx !== undefined && mesh.vertices[q.idx]
                    ? mesh.displayPoint(q.idx)
                    : { x: q.wx, y: q.wy },
            );
            const closable =
                dp.length >= 3 &&
                !!this.pointer &&
                Math.hypot(dp[0].x - this.pointer.x, dp[0].y - this.pointer.y) <=
                    12 * ui;
            if (dp.length >= 3) {
                g.fillStyle(0xffeb3b, 0.15);
                g.beginPath();
                dp.forEach((q, k) => {
                    if (k === 0) g.moveTo(q.x, q.y);
                    else g.lineTo(q.x, q.y);
                });
                g.closePath();
                g.fillPath();
            }
            g.lineStyle(2 * ui, 0xffeb3b, 1);
            g.beginPath();
            dp.forEach((q, k) => {
                if (k === 0) g.moveTo(q.x, q.y);
                else g.lineTo(q.x, q.y);
            });
            if (closable) g.lineTo(dp[0].x, dp[0].y);
            g.strokePath();
            if (this.pointer && !closable) {
                const q = dp[dp.length - 1];
                g.lineStyle(2 * ui, 0xffeb3b, 0.5);
                g.beginPath();
                g.moveTo(q.x, q.y);
                g.lineTo(this.pointer.x, this.pointer.y);
                g.strokePath();
            }
            dp.forEach((q, k) => {
                const big = k === 0 && closable;
                g.fillStyle(big ? 0xffffff : 0xffeb3b, 1);
                g.fillCircle(q.x, q.y, (big ? 7 : 4.5) * ui);
                g.lineStyle(1 * ui, 0x000000, 0.8);
                g.strokeCircle(q.x, q.y, (big ? 7 : 4.5) * ui);
            });
        }

        // the outline: the border of the mesh
        if (mesh.hasHull) {
            g.lineStyle(2 * ui, 0x66bb6a, 1);
            g.beginPath();
            mesh.hull.forEach((vi, k) => {
                const q = pts[vi];
                if (!q) return;
                if (k === 0) g.moveTo(q.x, q.y);
                else g.lineTo(q.x, q.y);
            });
            g.closePath();
            g.strokePath();
        }

        // forced edges (Spine-style orange)
        g.lineStyle(2 * ui, 0xff9800, 1);
        for (const [a, b] of mesh.edges) {
            const A = pts[a];
            const B = pts[b];
            if (!A || !B) continue;
            g.beginPath();
            g.moveTo(A.x, A.y);
            g.lineTo(B.x, B.y);
            g.strokePath();
        }

        // ghost edge while Ctrl+dragging
        if (this.linking >= 0 && this.pointer && pts[this.linking]) {
            const A = pts[this.linking];
            g.lineStyle(2 * ui, 0xff9800, 0.6);
            g.beginPath();
            g.moveTo(A.x, A.y);
            g.lineTo(this.pointer.x, this.pointer.y);
            g.strokePath();
        }

        // bend zones: a band across the limb with handles
        if (this.tool === "bend" && !mesh.posed) this.drawZones(mesh, g, ui);

        // the outline being drawn
        if (this.tool === "outline" && this.draft.length > 0) {
            const dp = this.draft.map((q) => mesh.rigidPoint(q));
            const closable =
                dp.length >= 3 &&
                !!this.pointer &&
                Math.hypot(
                    dp[0].x - this.pointer.x,
                    dp[0].y - this.pointer.y,
                ) <=
                    12 * ui;
            g.lineStyle(2 * ui, 0xffeb3b, 1);
            g.beginPath();
            dp.forEach((q, k) => {
                if (k === 0) g.moveTo(q.x, q.y);
                else g.lineTo(q.x, q.y);
            });
            if (closable) g.lineTo(dp[0].x, dp[0].y);
            g.strokePath();
            if (this.pointer && !closable) {
                const q = dp[dp.length - 1];
                g.lineStyle(2 * ui, 0xffeb3b, 0.5);
                g.beginPath();
                g.moveTo(q.x, q.y);
                g.lineTo(this.pointer.x, this.pointer.y);
                g.strokePath();
            }
            dp.forEach((q, k) => {
                const big = k === 0 && closable;
                g.fillStyle(big ? 0xffffff : 0xffeb3b, 1);
                g.fillCircle(q.x, q.y, (big ? 7 : 4.5) * ui);
                g.lineStyle(1 * ui, 0x000000, 0.8);
                g.strokeCircle(q.x, q.y, (big ? 7 : 4.5) * ui);
            });
        }

        // vertices
        const bone = Bone.active && Bone.active.alive ? Bone.active : null;
        const zoneId = useMeshEditStore.getState().zone;
        const zoneBone =
            mesh.zones.find((z) => z.child === zoneId && mesh.zoneGeometry(z))
                ?.child ?? null;
        const hover =
            this.tool === "vertices" && this.pointer
                ? mesh.vertexAt(this.pointer.x, this.pointer.y, 10 * ui)
                : -1;
        pts.forEach((p, i) => {
            let color: number;
            if (this.tool === "weights" || this.tool === "bend") {
                const v = mesh.vertices[i];
                const id = this.tool === "bend" ? zoneBone : (bone?.id ?? null);
                color =
                    !id || v.weights.length === 0
                        ? 0x555555
                        : heat(mesh.weightOf(i, id));
            } else
                color =
                    i === this.linking
                        ? 0xff9800
                        : mesh.isCornerVertex(i)
                          ? 0xffb300
                          : i === hover
                            ? 0xffffff
                            : mesh.isHullVertex(i)
                              ? 0x81c784
                              : 0x4fc3f7;
            g.fillStyle(color, 1);
            g.fillCircle(
                p.x,
                p.y,
                (i === hover || i === this.linking ? 6 : 4.5) * ui,
            );
            g.lineStyle(1 * ui, 0x000000, 0.8);
            g.strokeCircle(
                p.x,
                p.y,
                (i === hover || i === this.linking ? 6 : 4.5) * ui,
            );
        });
    }
}

