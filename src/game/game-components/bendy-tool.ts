import type { Scene, GameObjects, Input } from "phaser";
import { Bone } from "./objects/objetcs/Bone";
import { Rect } from "./objects/objetcs/Rect";
import { useBendyStore } from "../../store/bendy-store";
import { useObjectsStore } from "../../store/object-store";
import { BoxSelect } from "./box-select";
import { resegmentChain } from "./bendy";

/**
 * Bendy bone tool: click two points, choose how many bone segments go between them.
 *
 *  1. click the first point, then the second point (Ctrl snaps to the grid). A preview shows the segments.
 *  2. the chain appears: connected bones laid end to end between the two points. Change "Segments" in the
 *     inspector and the chain is rebuilt on the spot.
 *  3. Done / Enter / Esc keeps it. (Esc before the second point cancels.)
 *
 * The result is a normal bone chain: rotate its segments in pose mode and it bends. Bind a mesh to it to
 * make a picture bend with it.
 *
 * While placing points, bones and rectangles stop catching the mouse (like while editing a mesh).
 */
export class BendyTool {
    private scene: Scene;
    private gfx: GameObjects.Graphics;
    private running = false;
    private a: { x: number; y: number } | null = null;
    private pointer: { x: number; y: number } | null = null;
    private chain: Bone[] = [];
    private builtSegments = 0;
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
        window.addEventListener("keydown", this.onKey);
        this.unsub = useBendyStore.subscribe(() => this.sync());
    }

    destroy() {
        this.unsub();
        window.removeEventListener("keydown", this.onKey);
        const input = this.scene.input;
        input?.off("pointerdown", this.onDown, this);
        input?.off("pointermove", this.onMove, this);
        this.exit();
        this.gfx.destroy();
    }

    /** every frame: draw the preview, and stop if this no longer makes sense (pose mode) */
    update() {
        if (!this.running) return;
        if (useObjectsStore.getState().mode !== "setup") {
            useBendyStore.getState().end();
            return;
        }
        this.draw();
    }

    // ------------------------------------------------------------------ state

    private sync() {
        const { phase, segments } = useBendyStore.getState();
        if (phase === "off") {
            if (this.running) this.exit();
            return;
        }
        if (!this.running) this.enter();
        // the number of segments was changed while the chain exists: rebuild it
        if (phase === "adjust" && segments !== this.builtSegments) {
            const next = resegmentChain(this.scene, this.chain, segments);
            this.chain = next;
            this.builtSegments = segments; // the number asked for, so a refused rebuild can't loop
            useBendyStore.getState().setChain(next);
        }
    }

    private enter() {
        this.running = true;
        this.a = null;
        this.chain = [];
        BoxSelect.suspended = true;
        Bone.selectionLocked = true; // a click on empty canvas must not clear the selection
        this.prevGhost = Bone.ghost;
        this.setGhost(true); // bones can't be grabbed while you place the points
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
        if (!this.running) return;
        this.running = false;
        for (const r of this.disabled)
            if (r.rect.input) r.rect.input.enabled = true;
        this.disabled = [];
        BoxSelect.suspended = false;
        Bone.selectionLocked = false;
        this.setGhost(this.prevGhost);
        this.gfx.clear();
        this.a = null;
        const keep = this.chain.filter((b) => b.alive);
        this.chain = [];
        if (keep.length) Bone.setSelection([keep[0]]);
    }

    // ------------------------------------------------------------------ input

    private snap(p: Input.Pointer) {
        const ev = p.event as MouseEvent | undefined;
        const ctrl = (ev?.ctrlKey ?? false) || (ev?.metaKey ?? false);
        if (!Bone.grid || !(ctrl || Bone.snapAlways))
            return { x: p.worldX, y: p.worldY };
        return { x: Bone.grid.snap(p.worldX), y: Bone.grid.snap(p.worldY) };
    }

    private onDown(p: Input.Pointer) {
        if (!this.running || ((p.event as MouseEvent).button ?? 0) !== 0)
            return;
        const store = useBendyStore.getState();
        const pt = this.snap(p);

        if (store.phase === "first") {
            this.a = pt;
            store.setPhase("second");
        } else if (store.phase === "second" && this.a) {
            // two points on top of each other make no chain
            if (Math.hypot(pt.x - this.a.x, pt.y - this.a.y) < 8 * Rect.ui)
                return;
            const bones = Bone.createChain(
                this.scene,
                this.a.x,
                this.a.y,
                pt.x,
                pt.y,
                store.segments,
            );
            if (bones.length === 0) return;
            this.chain = bones;
            this.builtSegments = bones.length;
            this.a = null;
            this.gfx.clear();
            this.setGhost(this.prevGhost); // show the new bones normally while you adjust
            store.setChain(bones);
            store.setPhase("adjust");
        }
    }

    private onMove(p: Input.Pointer) {
        if (!this.running) return;
        this.pointer = this.snap(p);
    }

    private onKey = (e: KeyboardEvent) => {
        if (!this.running) return;
        if (e.key !== "Escape" && e.key !== "Enter") return;
        const t = e.target as HTMLElement | null;
        if (t && /^(input|textarea|select)$/i.test(t.tagName)) return;
        useBendyStore.getState().end(); // adjusting: keeps the chain; placing: cancels
    };

    // ------------------------------------------------------------------ preview

    private draw() {
        const g = this.gfx;
        g.clear();
        const { phase, segments } = useBendyStore.getState();
        const ui = Rect.ui;
        const pt = this.pointer;
        if (phase === "adjust" || !pt) return;

        if (phase === "first") {
            g.lineStyle(1.5 * ui, 0xffd54f, 1);
            g.strokeCircle(pt.x, pt.y, 7 * ui);
            return;
        }
        const a = this.a;
        if (!a) return;

        // the line and where the segments will meet
        g.lineStyle(2 * ui, 0xffd54f, 0.7);
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(pt.x, pt.y);
        g.strokePath();
        for (let i = 0; i <= segments; i++) {
            const t = i / segments;
            const x = a.x + (pt.x - a.x) * t;
            const y = a.y + (pt.y - a.y) * t;
            const end = i === 0 || i === segments;
            g.fillStyle(end ? 0xfff000 : 0xffffff, 1);
            g.fillCircle(x, y, (end ? 6 : 4) * ui);
            g.lineStyle(1 * ui, 0x000000, 0.8);
            g.strokeCircle(x, y, (end ? 6 : 4) * ui);
        }
    }
}
