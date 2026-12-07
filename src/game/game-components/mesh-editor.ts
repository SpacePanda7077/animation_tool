import type { Scene, GameObjects, Input } from "phaser";
import { Bone } from "./objects/objetcs/Bone";
import { Rect } from "./objects/objetcs/Rect";
import { useMeshEditStore } from "../../store/mesh-edit-store";
import { useObjectsStore } from "../../store/object-store";
import { BoxSelect } from "./box-select";
import type { Mesh } from "./objects/objetcs/Mesh";
import { distToSegment, snapUnit } from "./objects/objetcs/mesh-math";

/**
 * Mesh editing on the canvas, one tool at a time:
 *  - outline: click around the picture, click the first point (or Enter) to close. Drag a point to move it,
 *    Backspace removes the last one.
 *  - bones: click bones to pick / unpick them, then "Generate segments" in the inspector.
 *  - vertices (below).
 *
 * Edits the vertices of a mesh on the canvas (see mesh-edit-store for what is being edited):
 *    - drag a vertex to move it
 *    - click an empty spot to add one
 *    - Shift + click a vertex to delete it
 *    - Ctrl + drag from one vertex to another to create a forced edge (orange)
 *    - Shift + click near an edge to delete it
 *
 * (Weights are not edited here: a mesh follows a bendy chain automatically, see Mesh.bindToChain.)
 *
 * While it runs, bones, IK handles and every rectangle stop catching the mouse (so you can't drag them by accident)
 * and box select is off. Esc, pose mode or deleting the mesh ends it.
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
    private prevGhost = false;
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
        if (useObjectsStore.getState().mode !== "setup" || !this.mesh.alive) {
            useMeshEditStore.getState().end();
            return;
        }
        this.draw();
    }

    private sync() {
        const { target } = useMeshEditStore.getState();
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
        this.setGhost(true);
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
        this.dragging = -1;
        this.linking = -1;
        this.gfx.clear();
    }

    private onKey = (e: KeyboardEvent) => {
        if (!this.mesh) return;
        const t = e.target as HTMLElement | null;
        if (t && /^(input|textarea|select)$/i.test(t.tagName)) return;
        const s = useMeshEditStore.getState();
        if (e.key === "Escape") s.end();
        if (s.tool !== "outline") return;
        if (e.key === "Enter" && s.draft.length >= 3) this.closeOutline();
        if (e.key === "Backspace") s.setDraft(s.draft.slice(0, -1));
    };

    // ------------------------------------------------------------------ outline and bones

    private closeOutline() {
        const s = useMeshEditStore.getState();
        s.setDraft(s.draft, true);
        s.setTool("bones");
    }

    /** the draft point under the mouse, or -1 */
    private draftAt(x: number, y: number): number {
        const mesh = this.mesh!;
        return useMeshEditStore.getState().draft.findIndex((v) => {
            const p = mesh.rigidPoint(v);
            return Math.hypot(p.x - x, p.y - y) <= 10 * Rect.ui;
        });
    }

    private outlineDown(x: number, y: number) {
        const s = useMeshEditStore.getState();
        const hit = this.draftAt(x, y);
        if (hit === 0 && !s.closed && s.draft.length >= 3) {
            this.closeOutline();
        } else if (hit >= 0) {
            this.dragging = hit;
        } else if (!s.closed) {
            const u = this.mesh!.unitFromWorld(x, y);
            s.setDraft([...s.draft, snapUnit(u.x, u.y)]); // kept inside the picture
        }
    }

    /** click near a bone to pick or unpick it */
    private bonesDown(x: number, y: number) {
        let best: Bone | null = null;
        let bestD = 10 * Rect.ui;
        for (const b of Bone.all) {
            if (!b.alive) continue;
            const d = distToSegment(x, y, b.pivot.x, b.pivot.y, b.poll.x, b.poll.y);
            if (d <= bestD) {
                bestD = d;
                best = b;
            }
        }
        if (best) useMeshEditStore.getState().toggleBone(best);
    }

    // ------------------------------------------------------------------ pointer

    private onDown(p: Input.Pointer) {
        const mesh = this.mesh;
        if (!mesh || ((p.event as MouseEvent).button ?? 0) !== 0) return;
        this.pointer = { x: p.worldX, y: p.worldY };
        const ev = p.event as MouseEvent;

        const { tool } = useMeshEditStore.getState();
        if (tool === "outline") return this.outlineDown(p.worldX, p.worldY);
        if (tool === "bones") return this.bonesDown(p.worldX, p.worldY);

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
        const s = useMeshEditStore.getState();
        if (s.tool === "outline") {
            if (this.dragging >= 0) {
                const u = mesh.unitFromWorld(p.worldX, p.worldY);
                const next = [...s.draft];
                next[this.dragging] = snapUnit(u.x, u.y);
                s.setDraft(next, s.closed);
            }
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
        } else if (
            useMeshEditStore.getState().tool === "vertices" &&
            this.dragging >= 0 &&
            this.moved
        ) {
            mesh?.retriangulate();
        }
        this.dragging = -1;
        this.linking = -1;
        this.moved = false;
    }

    // ------------------------------------------------------------------ overlay

    private draw() {
        const mesh = this.mesh;
        const g = this.gfx;
        g.clear();
        if (!mesh) return;
        const ui = Rect.ui;
        const s = useMeshEditStore.getState();
        if (s.tool !== "vertices") {
            const line = (a: { x: number; y: number }, b: { x: number; y: number }) =>
                g.lineBetween(a.x, a.y, b.x, b.y);
            // picked bones (green)
            g.lineStyle(5 * ui, 0x66bb6a, 0.9);
            for (const b of s.bones) if (b.alive) line(b.pivot, b.poll);

            const draft = s.draft.map((v) => mesh.rigidPoint(v));
            g.lineStyle(2 * ui, 0xff9800, 1);
            draft.forEach((p, i) => {
                if (i > 0) line(draft[i - 1], p);
            });
            if (s.closed) line(draft[draft.length - 1], draft[0]);
            else if (s.tool === "outline" && draft.length && this.pointer) {
                g.lineStyle(1 * ui, 0xff9800, 0.5);
                line(draft[draft.length - 1], this.pointer);
            }
            draft.forEach((p, i) => {
                g.fillStyle(i === 0 ? 0xffb300 : 0x4fc3f7, 1);
                g.fillCircle(p.x, p.y, (i === 0 && !s.closed ? 6 : 4.5) * ui);
            });
            return;
        }
        const pts = mesh.vertices.map((v) => mesh.rigidPoint(v));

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

        // vertices
        const hover = this.pointer
            ? mesh.vertexAt(this.pointer.x, this.pointer.y, 10 * ui)
            : -1;
        pts.forEach((p, i) => {
            const color =
                i === this.linking
                    ? 0xff9800
                    : mesh.isCornerVertex(i)
                      ? 0xffb300
                      : i === hover
                        ? 0xffffff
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

