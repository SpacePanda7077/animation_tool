import { Events, Scene } from "phaser";
import { EventBus } from "../EventBus";
import { ObjectBuilder } from "../game-components/objects/object-builder";
import { EventHandler } from "../game-components/EventHandler/EventHandler";
import { Grid } from "../game-components/grid";
import { history } from "../game-components/history";
import { animation } from "../game-components/animation";
import { IKConstraint } from "../game-components/ik";
import { useIkPickStore, ikPickHooks } from "../../store/ik-pick-store";
import { FxLayer } from "../game-components/fx-layer";
import { initProjectPersistence } from "../game-components/project";
import { useObjectsStore } from "../../store/object-store";
import { Rect } from "../game-components/objects/objetcs/Rect";
import { Bone } from "../game-components/objects/objetcs/Bone";
import { Mesh } from "../game-components/objects/objetcs/Mesh";
import { MeshEditor } from "../game-components/mesh-editor";
import { BendyTool } from "../game-components/bendy-tool";
import { useBendyStore } from "../../store/bendy-store";
import { useMeshEditStore } from "../../store/mesh-edit-store";
import { BoxSelect } from "../game-components/box-select";

export class Game extends Scene {
    objectBuilder: ObjectBuilder;
    EventHandler: EventHandler;
    grid: Grid;
    private unsubMode: (() => void) | null = null;
    private boxSelect: BoxSelect | null = null;
    private meshEditor: MeshEditor | null = null;
    private bendyTool: BendyTool | null = null;
    private fxLayer: FxLayer | null = null;

    constructor() {
        super("Game");
    }

    preload() {
        this.load.setPath("assets");

        this.load.image("star", "star.png");
        this.load.image("background", "bg.png");
        this.load.image("logo", "logo.png");
    }

    /** Hold the middle mouse button and drag to pan the camera (the grid follows the camera by itself). */
    setupCameraPan() {
        let panning = false;
        let lastX = 0;
        let lastY = 0;

        this.input.on("pointerdown", (p: Phaser.Input.Pointer) => {
            if (((p.event as MouseEvent).button ?? 0) !== 1) return;
            panning = true;
            lastX = p.x;
            lastY = p.y;
        });
        this.input.on("pointermove", (p: Phaser.Input.Pointer) => {
            if (!panning) return;
            // button released outside the canvas, or released while the page didn't see it
            if (!((p.event as MouseEvent).buttons & 4)) {
                panning = false;
                return;
            }
            const cam = this.cameras.main;
            cam.scrollX -= (p.x - lastX) / cam.zoom;
            cam.scrollY -= (p.y - lastY) / cam.zoom;
            lastX = p.x;
            lastY = p.y;
        });
        const stop = () => (panning = false);
        this.input.on("pointerup", stop);
        this.input.on("pointerupoutside", stop);

        // stop the browser's middle-click auto-scroll circle from appearing
        const canvas = this.game.canvas;
        const block = (e: MouseEvent) => {
            if (e.button === 1) e.preventDefault();
        };
        canvas.addEventListener("mousedown", block);
        this.events.once("shutdown", () =>
            canvas.removeEventListener("mousedown", block),
        );
    }

    /** Mouse wheel = zoom towards the cursor. Handles keep their size on screen, so small images get easy to reach. */
    setupCameraZoom() {
        this.input.on(
            "wheel",
            (p: Phaser.Input.Pointer, _o: unknown, _dx: number, dy: number) => {
                const cam = this.cameras.main;
                const old = cam.zoom;
                const next = Math.min(
                    8,
                    Math.max(0.2, old * (dy > 0 ? 0.9 : 1.1)),
                );
                if (next === old) return;
                // keep the world point under the cursor where it is
                const midX = cam.width / 2;
                const midY = cam.height / 2;
                const wx = (p.x - midX) / old + cam.scrollX + midX;
                const wy = (p.y - midY) / old + cam.scrollY + midY;
                cam.setZoom(next);
                cam.scrollX = wx - (p.x - midX) / next - midX;
                cam.scrollY = wy - (p.y - midY) / next - midY;
                Bone.setView({ zoom: next });
                Rect.setUi(1 / next);
            },
        );
    }

    /** B: bones + IK handles go faint and stop catching clicks, so you can pick / move the images under them */
    private setGhost(on: boolean) {
        Bone.setView({ ghost: on });
        EventBus.emit("ghost-changed", on);
    }
    /** Ctrl+H hides everything except the selection, Alt+H shows everything again (like Blender). */
    private onHideKey = (e: KeyboardEvent) => {
        const t = e.target as HTMLElement | null;
        if (t && /^(input|textarea|select)$/i.test(t.tagName)) return;
        // e.code: on a Mac, Alt changes the character in e.key
        const hide = (e.ctrlKey || e.metaKey) && !e.altKey;
        const show = e.altKey && !e.ctrlKey && !e.metaKey;
        if (e.code !== "KeyH" || (!hide && !show)) return;
        e.preventDefault(); // Ctrl+H is the browser's history
        if (Bone.modal || Bone.selectionLocked) return;
        const { objects, selected } = useObjectsStore.getState();
        if (show) {
            for (const o of objects) if (o.alive && o.hidden) o.setVisible(true);
        } else {
            const keep = new Set<unknown>([...Bone.selection, ...Rect.group, selected]);
            for (const c of IKConstraint.group) keep.add(c.targetBone).add(c.poleBone);
            if (![...keep].some(Boolean)) return; // nothing selected: don't blank the screen
            for (const o of objects) if (o.alive && !o.hidden && !keep.has(o)) o.setVisible(false);
        }
        useObjectsStore.getState().bump();
    };
    private onPointKey = (e: KeyboardEvent) => {
        if (e.code !== "Delete" && e.code !== "Backspace") return;
        const t = e.target as HTMLElement | null;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
        if (Bone.deleteSelectedPoint()) e.preventDefault();
    };

    private onGhostKey = (e: KeyboardEvent) => {
        const t = e.target as HTMLElement | null;
        if (t && /^(input|textarea|select)$/i.test(t.tagName)) return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.key.toLowerCase() !== "b")
            return;
        this.setGhost(!Bone.ghost);
    };
    private onToggleGhost = () => this.setGhost(!Bone.ghost);
    /** the split view opened / closed: slide the camera by this many screen (CSS) pixels */
    private onSplitShift = (pixels: number) => {
        const cam = this.cameras.main;
        const box = this.game.canvas.getBoundingClientRect();
        if (box.width)
            cam.scrollX += (pixels * (this.scale.width / box.width)) / cam.zoom;
    };

    /** A: select everything. In pose mode only the bones (objects just follow them). */
    private onSelectAllKey = (e: KeyboardEvent) => {
        const t = e.target as HTMLElement | null;
        if (t && /^(input|textarea|select)$/i.test(t.tagName)) return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.key.toLowerCase() !== "a")
            return;
        if (Bone.selectionLocked) return; // editing a mesh / placing a bendy bone
        const { objects, mode } = useObjectsStore.getState();
        const visible = objects.filter((o) => o.alive && !o.hidden);

        Rect.setGroup([]);
        for (const o of objects) if (o instanceof Rect) o.deselect();
        Bone.setSelection(visible.filter((o): o is Bone => o instanceof Bone));
        if (mode === "pose") {
            // the IK handles too (I then keys them all)
            useObjectsStore.getState().setSelectedIK(null);
            IKConstraint.setGroup(IKConstraint.all.filter((c) => c.enabled));
            return;
        }

        // locked (🔒) objects stay out, like with the box select
        const rects = visible.filter(
            (o): o is Rect => o instanceof Rect && !o.noPick,
        );
        if (rects.length > 1) Rect.setGroup(rects);
        else rects[0]?.select();
    };

    /** every frame: skinned meshes follow their bones (bones can move, be animated or IK-solved at any time) */
    update() {
        Mesh.updateAll();
        this.meshEditor?.update();
        this.bendyTool?.update();
        this.fxLayer?.update();
    }

    create() {
        this.cameras.main.centerOn(0, 0);
        // in your scene's create()
        this.grid = new Grid(this, { backgroundColor: 0x393939 });

        // snapping, e.g. while dragging a rect or bone pivot
        // this.grid.snapPoint(pos);      // snaps { x, y } to the finest visible lines
        // this.grid.snap(value);         // snaps a single number

        this.setupCameraPan();
        this.setupCameraZoom();
        Bone.setView({ zoom: 1, ghost: false });
        Rect.setUi(1);
        this.input.keyboard?.on("keydown", this.onGhostKey);
        this.input.keyboard?.on("keydown", this.onSelectAllKey);
        this.input.keyboard?.on("keydown", this.onHideKey);
        EventBus.on("toggle-ghost", this.onToggleGhost);
        EventBus.on("split-shift", this.onSplitShift);

        this.objectBuilder = new ObjectBuilder(this, this.grid);
        this.EventHandler = new EventHandler(this.objectBuilder);
        this.EventHandler.handleEvents();
        this.boxSelect = new BoxSelect(this);
        this.fxLayer = new FxLayer(this);
        this.meshEditor = new MeshEditor(this, (on) => this.setGhost(on));
        this.bendyTool = new BendyTool(this, (on) => this.setGhost(on));
        animation.init(this, this.objectBuilder);
        history.init(this, this.objectBuilder);
        // Register scene for manual Save / Load (no auto-restore on refresh)
        initProjectPersistence(this, this.objectBuilder);

        // IK: create from UI, refresh handles on mode change
        // like Blender: select the two bones of the chain, press IK, then click the target (and a pole) bone
        EventBus.on("add-ik", () => {
            const sel = [...Bone.selection].filter((b) => b.alive && !b.ikRole);
            if (sel.length < 2) {
                useIkPickStore
                    .getState()
                    .fail("Select the first and the last bone of the chain (a thigh and shin, or the first and last bone of a tail), then press IK.");
                return;
            }
            const chain = IKConstraint.chainOf(sel);
            if (!chain) {
                useIkPickStore
                    .getState()
                    .fail("The selected bones must lie on one chain: each one a child of the one before (the bones in between are included).");
                return;
            }
            useIkPickStore.getState().start(chain[0], chain[chain.length - 1]);
        });
        ikPickHooks.confirm = () => {
            const s = useIkPickStore.getState();
            if (!s.active || !s.upper || !s.lower) return;
            const { upper, lower, target, pole } = s;
            s.cancel();
            Bone.setSelection([upper, lower]);
            const ik = IKConstraint.createFromSelection(this, {
                target: target ?? undefined,
                pole: pole ?? undefined,
            });
            if (ik) {
                Bone.setSelection([ik.targetBone]);
                useObjectsStore.getState().bump();
            } else {
                useIkPickStore.getState().fail("An IK already exists on this chain.");
            }
        };
        this.input.keyboard?.on("keydown", (e: KeyboardEvent) => {
            if (e.key === "Escape" && useIkPickStore.getState().active)
                useIkPickStore.getState().cancel();
        });
        EventBus.on("delete-ik", (id: string) => {
            const c = IKConstraint.all.find((x) => x.id === id);
            c?.destroy();
            useObjectsStore.getState().bump();
        });
        this.unsubMode = useObjectsStore.subscribe((s, prev) => {
            if (s.mode !== prev.mode) IKConstraint.refreshAll();
            // redraw the white ring when a target / pole gets picked or dropped
            else if (s.selectedIK !== prev.selectedIK)
                IKConstraint.all.forEach((c) => c.draw());
        });
        // clicking anything that isn't an IK handle drops the IK selection
        this.input.on(
            "pointerdown",
            (
                p: Phaser.Input.Pointer,
                over: Phaser.GameObjects.GameObject[],
            ) => {
                if (((p.event as MouseEvent).button ?? 0) !== 0) return;
                // clicking anywhere but on a point drops the selected point
                if (Bone.selectedPoint && !over.some((o) => o.getData?.("point")))
                    Bone.selectPoint(null);
                if (over.some((o) => o.getData?.("ik"))) return;
                if (IKConstraint.group.size) IKConstraint.setGroup([]);
                if (useObjectsStore.getState().selectedIK)
                    useObjectsStore.getState().setSelectedIK(null);
            },
        );

        // Delete / Backspace removes the point selected on the canvas
        this.input.keyboard?.on("keydown", this.onPointKey);

        EventBus.emit("current-scene-ready", this);

        const cleanup = () => {
            this.EventHandler.destroy();
            useMeshEditStore.getState().end();
            this.meshEditor?.destroy();
            this.meshEditor = null;
            useBendyStore.getState().end();
            this.bendyTool?.destroy();
            this.bendyTool = null;
            this.fxLayer?.destroy();
            this.fxLayer = null;
            this.boxSelect?.destroy();
            this.boxSelect = null;
            Rect.setGroup([]);
            animation.destroy();
            history.destroy();
            IKConstraint.destroyAll();
            EventBus.off("add-ik");
            ikPickHooks.confirm = null;
            useIkPickStore.getState().cancel();
            EventBus.off("delete-ik");
            EventBus.off("toggle-ghost", this.onToggleGhost);
            EventBus.off("split-shift", this.onSplitShift);
            this.input?.keyboard?.off("keydown", this.onPointKey);
            this.input?.keyboard?.off("keydown", this.onHideKey);
            this.input?.keyboard?.off("keydown", this.onGhostKey);
            this.input?.keyboard?.off("keydown", this.onSelectAllKey);
            Bone.all.clear();
            Mesh.all.clear();
            this.unsubMode?.();
            this.unsubMode = null;
        };
        this.events.on("shutdown", cleanup);
        this.events.on("destroy", cleanup);
    }
}
