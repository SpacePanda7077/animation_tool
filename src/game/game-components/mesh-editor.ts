import type { Scene, GameObjects, Input } from "phaser";
import { Bone } from "./objects/objetcs/Bone";
import { Rect } from "./objects/objetcs/Rect";
import { useMeshEditStore } from "../../store/mesh-edit-store";
import { useObjectsStore } from "../../store/object-store";
import { BoxSelect } from "./box-select";
import { Mesh } from "./objects/objetcs/Mesh";
import { boneColor } from "./objects/objetcs/mesh-tools";
import { distToSegment, snapUnit } from "./objects/objetcs/mesh-math";
import { animation, useAnimationStore } from "./animation";

/**
 * Spine-style mesh editing on the canvas (see mesh-edit-store for the tool in use):
 *  - modify: drag a vertex.
 *  - create: like Spine. Click = new vertex. Drag = a forced edge (orange): it can start and end on a vertex,
 *            the outline or an empty spot (vertices are made as needed). Shift = no snapping on press,
 *            horizontal / vertical while dragging.
 *  - double click a vertex (modify / create) deletes it; right click cycles modify -> create -> delete.
 *  - delete: click a vertex or an orange edge.
 *  - new:    click around the picture, click the first point or press Enter; the mesh is generated.
 *            Backspace removes the last point.
 *  - bind:   click bones to bind / unbind them.
 *  - paint:  drag to give the chosen bone more weight (Shift = less).
 *
 * It works in setup AND pose mode. While posing you click on the bent picture; the change is made to the
 * setup shape (Mesh.inSetup) and shows up bent right away. The "pose" tool hands the mouse back to the bones.
 *
 * While it runs, bones, IK handles and every rectangle stop catching the mouse (so you can't drag them by accident)
 * and box select is off. Esc or deleting the mesh ends it.
 *
 * It also draws the bones of the selected mesh in their colours, so you can see which belong to it.
 */
export class MeshEditor {
    private scene: Scene;
    private gfx: GameObjects.Graphics;
    private mesh: Mesh | null = null;
    private dragging = -1;
    private moved = false;
    private painting = false;
    /** where the dragged vertex was (setup shape) */
    private from: { x: number; y: number } | null = null;
    /** where the drag started on screen, and how far the pose turns the picture there */
    private grab = { x: 0, y: 0, turn: 0 };
    /** create tool: where the press started (world) */
    private stroke: { x: number; y: number; snap: boolean } | null = null;
    /** Shift is held while dragging a stroke */
    private straight = false;
    private lastClick = { time: 0, vertex: -1 };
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
        window.addEventListener("contextmenu", this.onMenu);
        this.unsub = useMeshEditStore.subscribe(() => this.sync());
    }

    destroy() {
        this.unsub();
        window.removeEventListener("keydown", this.onKey);
        window.removeEventListener("contextmenu", this.onMenu);
        const input = this.scene.input;
        input?.off("pointerdown", this.onDown, this);
        input?.off("pointermove", this.onMove, this);
        input?.off("pointerup", this.onUp, this);
        input?.off("pointerupoutside", this.onUp, this);
        this.exit();
        this.gfx.destroy();
    }

    private get posing() {
        return useObjectsStore.getState().mode === "pose";
    }

    /** every frame: redraw the overlay, and stop if editing no longer makes sense */
    update() {
        if (!this.mesh) {
            this.gfx.clear();
            const sel = useObjectsStore.getState().selected;
            if (sel instanceof Mesh && sel.alive && !sel.hidden)
                this.drawBones(sel);
            return;
        }
        if (!this.mesh.alive) {
            useMeshEditStore.getState().end();
            return;
        }
        // drawing a new outline only makes sense in setup, moving bones for testing only in pose
        const { tool, setTool } = useMeshEditStore.getState();
        if (tool === (this.posing ? "new" : "pose")) setTool("modify");
        this.draw();
    }

    private sync() {
        const { target, tool } = useMeshEditStore.getState();
        if (target !== this.mesh) {
            this.exit();
            if (target) this.enter(target);
        }
        if (!this.mesh) return;
        // the pose tool gives the mouse back to the bones; every other tool keeps it
        const bones = tool === "pose";
        if (Bone.selectionLocked === bones) {
            Bone.selectionLocked = !bones;
            this.setGhost(!bones);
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
        this.stroke = null;
        this.painting = false;
        this.gfx.clear();
    }

    private onKey = (e: KeyboardEvent) => {
        if (!this.mesh) return;
        const t = e.target as HTMLElement | null;
        if (t && /^(input|textarea|select)$/i.test(t.tagName)) return;
        const s = useMeshEditStore.getState();
        if (e.key === "Escape") {
            // first Esc drops a half drawn outline, the next one leaves the editor
            if (s.draft.length) s.set({ draft: [] });
            else s.end();
        }
        if (s.tool !== "new") return;
        if (e.key === "Enter") s.finishOutline();
        if (e.key === "Backspace") s.set({ draft: s.draft.slice(0, -1) });
    };

    // ------------------------------------------------------------------ pointer

    /** right click switches tools while editing, so no browser menu on the canvas */
    private onMenu = (e: Event) => {
        const t = e.target as HTMLElement | null;
        if (this.mesh && t?.tagName === "CANVAS") e.preventDefault();
    };

    /** where the stroke being dragged would end (Shift keeps it level or upright) */
    private strokeEnd() {
        const from = this.stroke!;
        let { x, y } = this.mesh!.toRest(
            this.pointer!.x,
            this.pointer!.y,
            10 * Rect.ui,
        );
        if (this.straight) {
            if (Math.abs(x - from.x) > Math.abs(y - from.y)) y = from.y;
            else x = from.x;
        }
        return { x, y };
    }

    /** let go in the create tool: a click adds a vertex, a drag adds a forced edge */
    private finishStroke() {
        const mesh = this.mesh!;
        const from = this.stroke!;
        const to = this.strokeEnd(); // read the screen before the mesh changes
        mesh.inSetup(() => this.addStroke(from, to));
    }

    private addStroke(
        from: { x: number; y: number; snap: boolean },
        to: { x: number; y: number },
    ) {
        const mesh = this.mesh!;
        const ui = Rect.ui;
        const a = mesh.spotAt(from.x, from.y, ui, from.snap);
        if (!a) return;
        if (Math.hypot(to.x - from.x, to.y - from.y) < 5 * ui) {
            if (a.vertex < 0) mesh.vertexFor(from.x, from.y, ui, from.snap);
            return;
        }
        const b = mesh.spotAt(to.x, to.y, ui);
        if (!b || (a.vertex >= 0 && a.vertex === b.vertex)) return;
        // check first, so a refused line leaves no stray vertices behind
        if (!mesh.canConnect(a, b)) {
            useMeshEditStore.getState().set({
                notice: "An edge can't leave the shape, follow the outline or cross another edge.",
            });
            return;
        }
        const i = mesh.vertexFor(a.x, a.y, ui, from.snap);
        const j = mesh.vertexFor(b.x, b.y, ui);
        if (i >= 0 && j >= 0 && i !== j) mesh.addEdge(i, j);
    }

    /** the bone under the mouse, or null */
    private boneAt(x: number, y: number): Bone | null {
        let best: Bone | null = null;
        let bestD = 10 * Rect.ui;
        for (const b of Bone.all) {
            if (!b.alive || b.hidden) continue;
            const d = distToSegment(x, y, b.pivot.x, b.pivot.y, b.poll.x, b.poll.y);
            if (d <= bestD) {
                bestD = d;
                best = b;
            }
        }
        return best;
    }

    private drawDown(x: number, y: number) {
        const s = useMeshEditStore.getState();
        const mesh = this.mesh!;
        if (s.draft.length >= 3) {
            const first = mesh.rigidPoint(s.draft[0]);
            if (Math.hypot(first.x - x, first.y - y) <= 10 * Rect.ui) {
                s.finishOutline();
                return;
            }
        }
        const u = mesh.unitFromWorld(x, y);
        s.set({ draft: [...s.draft, snapUnit(u.x, u.y)], notice: null }); // kept inside the picture
    }

    private brush(x: number, y: number, less: boolean) {
        const s = useMeshEditStore.getState();
        const mesh = this.mesh;
        const bone = s.brushBone;
        if (!mesh || !bone?.alive) return;
        const shown = mesh.shownPoints();
        // nothing under the brush: don't touch the mesh
        const radius = s.brushSize * Rect.ui;
        if (!shown.some((p) => Math.hypot(p.x - x, p.y - y) <= radius)) return;
        mesh.inSetup(() =>
            mesh.paint(
                bone,
                x,
                y,
                radius,
                less ? -s.brushStrength : s.brushStrength,
                shown,
            ),
        );
    }

    /** the vertex drawn within `radius` of a point, or -1 */
    private shownAt(x: number, y: number, radius: number) {
        let best = -1;
        let bestD = radius;
        this.mesh!.shownPoints().forEach((p, i) => {
            const d = Math.hypot(p.x - x, p.y - y);
            if (d <= bestD) {
                bestD = d;
                best = i;
            }
        });
        return best;
    }

    /** how far the pose turns the picture around a vertex (0 in setup) */
    private turnAt(i: number) {
        const mesh = this.mesh!;
        const t = mesh.indices.indexOf(i);
        if (!this.posing || t < 0) return 0;
        const j = mesh.indices[t - (t % 3) + (((t % 3) + 1) % 3)];
        const angle = (pts: { x: number; y: number }[]) =>
            Math.atan2(pts[j].y - pts[i].y, pts[j].x - pts[i].x);
        return angle(mesh.shownPoints()) - angle(mesh.restPoints());
    }

    private onDown(p: Input.Pointer) {
        const mesh = this.mesh;
        if (!mesh) return;
        const button = (p.event as MouseEvent).button ?? 0;
        if (button === 2) {
            const s = useMeshEditStore.getState();
            const cycle = ["modify", "create", "delete"] as const;
            const at = cycle.indexOf(s.tool as (typeof cycle)[number]);
            if (at >= 0) s.setTool(cycle[(at + 1) % cycle.length]);
            return;
        }
        if (button !== 0) return;
        const { worldX: x, worldY: y } = p;
        this.pointer = { x, y };
        const s = useMeshEditStore.getState();
        const near = 10 * Rect.ui;

        if (s.tool === "pose") return;
        // a moving picture can't be edited
        if (useAnimationStore.getState().playing) animation.stop();
        if (s.tool === "new") return this.drawDown(x, y);
        if (s.tool === "bind") {
            const b = this.boneAt(x, y);
            if (b) s.toggleBone(b);
            return;
        }
        if (s.tool === "paint") {
            this.painting = true;
            this.brush(x, y, (p.event as MouseEvent).shiftKey);
            return;
        }

        const hit = this.shownAt(x, y, near);

        // double click on a vertex deletes it
        if (s.tool === "modify" || s.tool === "create") {
            const now = Date.now();
            const twice =
                hit >= 0 &&
                hit === this.lastClick.vertex &&
                now - this.lastClick.time < 300;
            this.lastClick = { time: now, vertex: twice ? -1 : hit };
            if (twice) {
                mesh.inSetup(() => mesh.removeVertex(hit));
                return;
            }
        }

        if (s.tool === "modify") {
            if (hit < 0) return;
            this.dragging = hit;
            this.moved = false;
            this.from = mesh.restPoints()[hit];
            this.grab = { x, y, turn: this.turnAt(hit) };
        } else if (s.tool === "create") {
            // nothing happens until you let go: it is either a click or a drag
            this.straight = false;
            const at = mesh.toRest(x, y, near);
            this.stroke = { ...at, snap: !(p.event as MouseEvent).shiftKey };
        } else {
            if (hit >= 0) mesh.inSetup(() => mesh.removeVertex(hit));
            else {
                const at = mesh.toRest(x, y, near);
                const ei = mesh.atRest(() =>
                    mesh.edgeAt(at.x, at.y, 8 * Rect.ui),
                );
                if (ei >= 0)
                    mesh.inSetup(() => mesh.removeEdge(...mesh.edges[ei]));
            }
        }
    }

    private onMove(p: Input.Pointer) {
        const mesh = this.mesh;
        if (!mesh) return;
        this.pointer = { x: p.worldX, y: p.worldY };
        const ev = p.event as MouseEvent;
        if ((ev.buttons & 1) === 0) {
            this.onUp();
            return;
        }
        if (this.stroke) this.straight = ev.shiftKey;
        else if (this.painting) this.brush(p.worldX, p.worldY, ev.shiftKey);
        else if (this.dragging >= 0) {
            // a tiny wobble during a click is not a drag
            if (
                !this.moved &&
                Math.hypot(p.worldX - this.grab.x, p.worldY - this.grab.y) <
                    3 * Rect.ui
            )
                return;
            let to = { x: p.worldX, y: p.worldY };
            if (this.posing && this.from) {
                // the drag on screen, turned back into the setup shape
                const dx = p.worldX - this.grab.x;
                const dy = p.worldY - this.grab.y;
                const c = Math.cos(-this.grab.turn);
                const sn = Math.sin(-this.grab.turn);
                to = {
                    x: this.from.x + dx * c - dy * sn,
                    y: this.from.y + dx * sn + dy * c,
                };
            }
            const i = this.dragging;
            mesh.inSetup(() => mesh.moveVertex(i, to.x, to.y));
            this.moved = true;
        }
    }

    private onUp() {
        const mesh = this.mesh;
        // a press that turned into a drag is not the first half of a double click
        let length = 0;
        if (this.stroke && mesh && this.pointer) {
            const end = this.strokeEnd();
            length = Math.hypot(end.x - this.stroke.x, end.y - this.stroke.y);
        }
        const dragged = this.moved || length >= 5 * Rect.ui;
        if (dragged) this.lastClick = { time: 0, vertex: -1 };
        if (this.stroke && mesh && this.pointer) {
            this.finishStroke();
        } else if (mesh && this.dragging >= 0 && this.moved) {
            const i = this.dragging;
            mesh.inSetup(() => {
                // an outline that crosses itself can't be filled: put the point back
                if (mesh.outlineCrosses() && this.from) {
                    mesh.moveVertex(i, this.from.x, this.from.y);
                    useMeshEditStore
                        .getState()
                        .set({ notice: "The outline can't cross itself." });
                }
                mesh.retriangulate();
            });
        }
        this.dragging = -1;
        this.stroke = null;
        this.moved = false;
        this.painting = false;
    }

    // ------------------------------------------------------------------ overlay

    /**
     * Sizes on screen. Dots and lines shrink when you zoom out, and dots never grow past a part of the
     * distance between vertices, so they don't cover the picture.
     */
    private sizes(mesh: Mesh, pts: { x: number; y: number }[]) {
        const ui = Rect.ui;
        const shrink = Math.max(0.4, Math.min(1, 1 / ui));
        const lengths: number[] = [];
        for (let t = 0; t < mesh.indices.length; t += 3) {
            const a = pts[mesh.indices[t]];
            const b = pts[mesh.indices[t + 1]];
            if (a && b) lengths.push(Math.hypot(a.x - b.x, a.y - b.y) / ui);
        }
        lengths.sort((a, b) => a - b);
        const gap = lengths[lengths.length >> 1] ?? 100;
        const { dotSize } = useMeshEditStore.getState();
        const dot = Math.max(1.2, Math.min(3.2 * shrink, gap * 0.16)) * dotSize;
        return { dot: dot * ui, line: shrink * ui };
    }

    /** the mesh's bones, each in its own colour */
    private drawBones(mesh: Mesh) {
        const g = this.gfx;
        const ui = Rect.ui * Math.max(0.4, Math.min(1, 1 / Rect.ui));
        mesh.boundBones().forEach((b, i) => {
            g.lineStyle(4 * ui, boneColor(i), 0.9);
            g.lineBetween(b.pivot.x, b.pivot.y, b.poll.x, b.poll.y);
            g.fillStyle(boneColor(i), 1);
            g.fillCircle(b.pivot.x, b.pivot.y, 4 * ui);
        });
    }

    private draw() {
        const mesh = this.mesh;
        const g = this.gfx;
        g.clear();
        if (!mesh) return;
        const ui = Rect.ui;
        const s = useMeshEditStore.getState();
        const pts = mesh.shownPoints();
        const { dot, line: thin } = this.sizes(mesh, pts);
        const line = (a: { x: number; y: number }, b: { x: number; y: number }) =>
            g.lineBetween(a.x, a.y, b.x, b.y);

        this.drawBones(mesh);

        if (s.tool === "new") {
            const draft = mesh.atRest(() =>
                s.draft.map((v) => mesh.rigidPoint(v)),
            );
            g.lineStyle(1.5 * thin, 0x4fc3f7, 1);
            draft.forEach((p, i) => i > 0 && line(draft[i - 1], p));
            if (draft.length && this.pointer) {
                g.lineStyle(thin, 0x4fc3f7, 0.5);
                line(draft[draft.length - 1], this.pointer);
            }
            draft.forEach((p, i) => {
                g.fillStyle(i === 0 ? 0xffb300 : 0x4fc3f7, 1);
                g.fillCircle(p.x, p.y, (i === 0 ? 5 : 3.5) * thin * s.dotSize);
            });
            return;
        }

        if (s.showTriangles) {
            g.lineStyle(0.8 * thin, 0xffffff, 0.3);
            for (let t = 0; t < mesh.indices.length; t += 3) {
                const [a, b, c] = [0, 1, 2].map((k) => pts[mesh.indices[t + k]]);
                line(a, b);
                line(b, c);
                line(c, a);
            }
        }
        // outline
        g.lineStyle(1.5 * thin, 0x4fc3f7, 1);
        mesh.outline.forEach((i, k) =>
            line(pts[i], pts[mesh.outline[(k + 1) % mesh.outline.length]]),
        );
        // forced edges
        g.lineStyle(1.5 * thin, 0xff9800, 1);
        for (const [a, b] of mesh.edges) if (pts[a] && pts[b]) line(pts[a], pts[b]);

        // create tool: the line being dragged and where its ends will land
        if (s.tool === "create" && this.pointer) {
            const near = 10 * ui;
            const from = this.stroke;
            const end = from
                ? this.strokeEnd()
                : mesh.toRest(this.pointer.x, this.pointer.y, near);
            const { a, b, ok } = mesh.atRest(() => {
                const b = mesh.spotAt(end.x, end.y, ui);
                const a = from
                    ? mesh.spotAt(from.x, from.y, ui, from.snap)
                    : null;
                return { a, b, ok: !!a && !!b && mesh.canConnect(a, b) };
            });
            const target = mesh.toShown(b ?? end, near);
            if (a) {
                const start = mesh.toShown(a, near);
                g.lineStyle(1.5 * thin, ok ? 0xff9800 : 0xff5252, 0.9);
                line(start, target);
                g.fillStyle(0xff9800, 1);
                g.fillCircle(start.x, start.y, dot * 1.2);
            }
            if (b) {
                g.lineStyle(thin, 0xff9800, 1);
                g.strokeCircle(target.x, target.y, dot * 1.8);
            }
        }

        const weighted = s.tool === "bind" || s.tool === "paint";
        const hover =
            this.pointer && !weighted && s.tool !== "pose"
                ? this.shownAt(this.pointer.x, this.pointer.y, 10 * ui)
                : -1;
        const bones = mesh.boundBones();
        const onHull = new Set(mesh.outline);

        pts.forEach((p, i) => {
            const r = dot * (weighted ? 1.5 : i === hover ? 1.5 : 1);
            const weights = mesh.vertices[i].weights;
            if (weighted && weights.length) {
                // a pie: how much each bone pulls on this vertex
                let from = -Math.PI / 2;
                for (const w of weights) {
                    const k = bones.findIndex((b) => b.id === w.boneId);
                    const to = from + w.weight * Math.PI * 2;
                    g.fillStyle(k < 0 ? 0x777777 : boneColor(k), 1);
                    g.slice(p.x, p.y, r, from, to, false);
                    g.fillPath();
                    from = to;
                }
            } else {
                g.fillStyle(
                    i === hover
                        ? s.tool === "delete"
                            ? 0xff5252
                            : 0xffffff
                        : onHull.has(i)
                          ? 0x4fc3f7
                          : 0xb0bec5,
                    1,
                );
                g.fillCircle(p.x, p.y, r);
            }
            g.lineStyle(0.6 * thin, 0x000000, 0.7);
            g.strokeCircle(p.x, p.y, r);
        });

        if (s.tool === "paint" && this.pointer) {
            const k = bones.indexOf(s.brushBone!);
            g.lineStyle(1.5 * ui, k < 0 ? 0xffffff : boneColor(k), 1);
            g.strokeCircle(this.pointer.x, this.pointer.y, s.brushSize * ui);
        }
    }
}
