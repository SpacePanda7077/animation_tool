import { Scene, GameObjects, Input, Math as PMath } from "phaser";
import type { Grid } from "../../grid";
import { IKConstraint } from "../../ik";

/**
 * setup = build the skeleton: bones can move, change length and change hierarchy,
 *         attached objects stay where they are (they don't follow the bones).
 * pose  = bones can only rotate and move (length is locked, no hierarchy edits),
 *         attached objects follow their bones.
 */
export type BoneMode = "setup" | "pose";

/**
 * A named spot on a bone (a muzzle, a foot, a hand) for the game to attach things to: spawn an effect there,
 * hold a weapon... Placed in the bone's own frame: x along the bone from its pivot, y across it, rotation relative to it.
 */
export type BonePoint = { name: string; x: number; y: number; rot: number };

/** plain-data copy of everything that defines a bone (used by undo / redo) */
export type BoneState = {
    id: string;
    name: string;
    hidden: boolean;
    parent: string | null;
    children: string[];
    connected: boolean;
    baseX: number;
    baseY: number;
    offX: number;
    offY: number;
    rel: number;
    length: number;
    poseRel: number;
    poseX: number;
    poseY: number;
    /** older projects don't have it */
    points?: BonePoint[];
    /** own colour (0xrrggbb), null / missing = by side */
    color?: number | null;
    /** an IK target / pole bone: which one, and the id of the IK it belongs to */
    ikRole?: "target" | "pole" | null;
    ikOwner?: string | null;
    /** the bone this one was mirrored from / to (Symmetrize); older projects don't have it */
    mirror?: string | null;
};

/** Anything that can follow a bone: Rect now, a Sprite/Image class later. */
export interface BoneAttachment {
    /** called (in pose mode only) every time the bone moves / rotates; update your world transform from the bone */
    followBone(): void;
}

export class Bone {
    /** All selected bones (Shift+click to add more). Edits apply to bones in here. */
    static selection = new Set<Bone>();
    /** The active bone = the last one you selected. Ctrl+K parents the others to it. */
    static active: Bone | null = null;
    /** while true, clicking empty canvas does NOT clear the bone selection (mesh editing needs the active bone to paint) */
    static selectionLocked = false;
    private static readyScenes = new WeakSet<Scene>();

    /** a press on a bone's body: it may turn into a drag that moves every selected bone */
    private static press: {
        bone: Bone;
        /** pointer (world / screen) and the pressed bone's pivot when the press started */
        wx: number;
        wy: number;
        sx: number;
        sy: number;
        pivotX: number;
        pivotY: number;
        /** how far the selection has been moved so far */
        doneX: number;
        doneY: number;
        moved: boolean;
        /** a plain click (no drag) on one of several selected bones narrows the selection to it */
        collapse: boolean;
    } | null = null;

    /** Set this to a Grid to enable snapping: hold Ctrl while dragging a pivot or pole. */
    static grid: Grid | null = null;
    /** true = always snap (Ctrl then does nothing) */
    static snapAlways = false;

    /** UI hooks: called when the active bone changes / when any bone's numbers change */
    static onSelectionChange: ((active: Bone | null) => void) | null = null;
    static onChange: ((bone: Bone) => void) | null = null;
    /** a bone was created (root bones and extruded ones) */
    static onCreate: ((bone: Bone) => void) | null = null;
    /** the hierarchy changed (Ctrl+K / Ctrl+D) */
    static onStructureChange: (() => void) | null = null;
    private static count = 0;

    /** after a project is loaded: new bones must get ids above every loaded one, or they would share an id with a loaded bone */
    static reserveIds(ids: Iterable<string>) {
        for (const id of ids) {
            const n = Number(/^bone-(\d+)$/.exec(id)?.[1]);
            if (Number.isFinite(n)) Bone.count = Math.max(Bone.count, n);
        }
    }
    /** bones are always drawn in front of everything (they don't take part in layering) */
    static readonly DEPTH = 100000;

    /** current mode for every bone; switch it through the store's setMode so objects get prepared too */
    static mode: BoneMode = "setup";

    /** every bone ever created in this scene (dead ones are skipped by `alive`) */
    static all = new Set<Bone>();
    /** world units per screen pixel (1 / camera zoom): handles keep the same size on screen when you zoom */
    static ui = 1;
    /**
     * Ghost mode: bones and IK handles are drawn faint and can't be clicked, so they never get in the way
     * of picking / moving the images underneath. Toggle with the B key (or the toolbar).
     */
    static ghost = false;

    /** change zoom compensation and/or ghost mode and restyle everything */
    static setView(opts: { zoom?: number; ghost?: boolean }) {
        if (opts.zoom !== undefined) Bone.ui = 1 / Math.max(0.05, opts.zoom);
        if (opts.ghost !== undefined) Bone.ghost = opts.ghost;
        for (const b of Bone.all) if (b.alive) b.applyView();
        IKConstraint.restyleAll();
    }

    /** never changes (used as React key / drag identity), unlike `name` */
    readonly id = `bone-${++Bone.count}`;
    /** shown in the layers list and the inspector; rename with setName */
    name = `Bone ${Bone.count}`;
    /** named attachment points (see BonePoint) */
    points: BonePoint[] = [];
    /** the point selected on the canvas (drag it, Delete removes it) */
    /** world x of the symmetry line used by Symmetrize; null = automatic (the pivot of the skeleton's root bone) */
    static symmetryAxis: number | null = null;

    static selectedPoint: { bone: Bone; index: number } | null = null;
    /** invisible round click areas, one per point (so points can be picked and dragged) */
    private pointDots: GameObjects.Arc[] = [];
    /** things (rects, images...) that follow this bone */
    attachments: BoneAttachment[] = [];
    /** hidden bones are not drawn and can't be selected */
    hidden = false;
    /** false = removed from the scene (e.g. undo of a create), kept around so redo can bring it back */
    alive = true;

    private static snapPoint(x: number, y: number, p: Input.Pointer) {
        const ctrl = (p.event as MouseEvent | undefined)?.ctrlKey ?? false;
        if (!Bone.grid || !(ctrl || Bone.snapAlways)) return { x, y };
        return { x: Bone.grid.snap(x), y: Bone.grid.snap(y) };
    }

    scene: Scene;
    graphics: GameObjects.Graphics;
    body: GameObjects.Rectangle; // invisible hit area so the bone can be clicked
    pivot: GameObjects.Arc; // base of the bone
    poll: GameObjects.Arc; // tip of the bone (rotate + length handle)

    parent: Bone | null;
    children: Bone[] = [];

    /**
     * true  = pivot is glued to the parent's tip (what E creates)
     * false = pivot keeps an offset from the parent (Ctrl+K "keep offset", or after Ctrl+D)
     */
    connected = true;
    /** pivot offset in the parent's frame (origin = parent pivot, rotated with the parent) */
    offX = 0;
    offY = 0;

    length: number;
    minLength = 10;
    /** a bone made by createChain is never shorter than this */
    static readonly MIN_LENGTH = 10;

    /** angle relative to the parent (or the world angle for a root bone) */
    rel = 0;

    /** setup position of a ROOT bone's pivot (world). Child bones get theirs from the parent. */
    baseX = 0;
    baseY = 0;

    /**
     * Pose offsets, only applied in pose mode (setup values are never touched by posing):
     * poseRel = extra rotation, poseX/poseY = extra translation (parent's frame, world for a root).
     */
    poseRel = 0;
    poseX = 0;
    poseY = 0;

    /** id of the opposite-side partner made by Symmetrize (flip paste uses it before looking at names) */
    mirror: string | null = null;

    /** set on the target / pole bones that belong to an IK constraint (they are not exported as bones) */
    ikRole: "target" | "pole" | null = null;
    ikOwner: string | null = null;

    /** own colour (0xrrggbb); null = automatic: by side (L blue, R red, centre green) */
    color: number | null = null;
    /** colour bones by side when they have no colour of their own */
    static sideColors = true;
    static readonly COLOR_LEFT = 0x4aa3ff;
    static readonly COLOR_RIGHT = 0xff5a5a;
    static readonly COLOR_CENTER = 0x6fd36f;

    /** "L" / "R" from the name ("Arm L", "hand.R", "LeftLeg", "right_leg"), null for centre bones */
    get side(): "L" | "R" | null {
        const n = this.name;
        const m =
            /(^|[\s_.\-])(left|right|l|r)(?=$|[\s_.\-])/i.exec(n) ??
            /(Left|Right)(?=[A-Z0-9]|$)/.exec(n);
        if (!m) return null;
        return m[m.length === 3 ? 2 : 1].toLowerCase().startsWith("l")
            ? "L"
            : "R";
    }

    /** the colour the bone is drawn with (its own, else by side, else neutral white) */
    get displayColor(): number {
        if (this.color !== null) return this.color;
        if (!Bone.sideColors) return 0xffffff;
        const s = this.side;
        return s === "L"
            ? Bone.COLOR_LEFT
            : s === "R"
              ? Bone.COLOR_RIGHT
              : Bone.COLOR_CENTER;
    }

    setColor(c: number | null) {
        this.color = c;
        this.drawBone();
        Bone.onChange?.(this);
    }

    constructor(
        scene: Scene,
        x = 0,
        y = 0,
        length = 100,
        parent: Bone | null = null,
    ) {
        this.scene = scene;
        this.length = length;
        this.parent = parent;
        this.baseX = x;
        this.baseY = y;
        if (parent) parent.children.push(this);

        this.graphics = scene.add.graphics().setDepth(Bone.DEPTH);

        this.body = scene.add
            .rectangle(x, y, 100, 14, 0xffffff)
            .setDepth(Bone.DEPTH + 1)
            .setAlpha(0.001)
            .setInteractive()
            .setData("bone", this)
            .on("pointerdown", (p: Input.Pointer) => Bone.pressBody(this, p));

        this.pivot = scene.add
            .circle(x, y, 6, 0xfff000)
            .setDepth(Bone.DEPTH + 5)
            .setInteractive()
            .setData("bone", this);

        this.poll = scene.add
            .circle(x + length, y, 4, 0xff0000)
            .setDepth(Bone.DEPTH + 5)
            .setInteractive()
            .setData("bone", this);

        scene.input.setDraggable([this.pivot, this.poll]);

        this.pivot.on(
            "drag",
            (p: Input.Pointer, rawX: number, rawY: number) => {
                if (Bone.modal || !this.isSelected || !this.canMovePivot)
                    return;
                // IK-driven bones cannot be moved manually in pose mode
                if (this.posing && IKConstraint.isLocked(this)) return;
                const { x, y } = Bone.snapPoint(rawX, rawY, p);
                if (Bone.selection.size > 1) {
                    // several bones selected: they all move by the same amount
                    Bone.moveSelectedBy(x - this.pivot.x, y - this.pivot.y);
                } else {
                    this.movePivotTo(x, y);
                    // After moving a bone that is an IK chain root / parent, re-sync IKs
                    if (this.posing) IKConstraint.syncAll();
                }
            },
        );

        // dragging the pole controls the angle, and the length too (setup mode only)
        this.poll.on("drag", (p: Input.Pointer) => {
            if (Bone.modal || !this.isSelected || this.ikRole) return;
            // IK-driven bones cannot be rotated manually in pose mode
            if (this.posing && IKConstraint.isLocked(this)) return;
            const t = Bone.snapPoint(p.worldX, p.worldY, p);
            const dx = t.x - this.pivot.x;
            const dy = t.y - this.pivot.y;
            if (!this.posing)
                this.length = Math.max(this.minLength, Math.hypot(dx, dy));
            this.angle = Math.atan2(dy, dx);
            this.layout();
            if (this.posing) IKConstraint.syncAll();
        });

        Bone.initScene(scene);
        Bone.all.add(this);
        this.applyView(false);
        this.layout();
        if (!parent) Bone.setSelection([this]);
        Bone.onCreate?.(this);
    }

    addAttachment(a: BoneAttachment) {
        if (!this.attachments.includes(a)) this.attachments.push(a);
    }

    removeAttachment(a: BoneAttachment) {
        this.attachments = this.attachments.filter((x) => x !== a);
    }

    // ---------- angle (world) ----------

    /** World angle in radians (0 = pointing right). Children inherit their parent's rotation. */
    get angle(): number {
        const base = this.parent ? this.parent.angle : 0;
        return base + this.relEff;
    }
    /** in setup mode this edits the setup angle, in pose mode only the pose offset */
    set angle(v: number) {
        const r = v - (this.parent ? this.parent.angle : 0);
        if (this.posing) this.poseRel = r - this.rel;
        else this.rel = r;
    }

    get posing() {
        return Bone.mode === "pose";
    }

    /** angle relative to the parent as it is right now (setup + pose offset when posing) */
    get relEff(): number {
        return this.rel + (this.posing ? this.poseRel : 0);
    }

    get angleDeg() {
        return PMath.RadToDeg(this.angle);
    }

    get isSelected() {
        return Bone.selection.has(this);
    }

    get isActive() {
        return Bone.active === this;
    }

    isDescendantOf(other: Bone) {
        for (let p = this.parent; p; p = p.parent) if (p === other) return true;
        return false;
    }

    // ---------- selection ----------

    static setSelection(
        bones: Bone[],
        active: Bone | null = bones[bones.length - 1] ?? null,
    ) {
        if (IKConstraint.group.size) IKConstraint.setGroup([]);
        const touched = new Set<Bone>([...Bone.selection, ...bones]);
        Bone.selection = new Set(bones);
        Bone.active = active;
        if (Bone.selectedPoint && !Bone.selection.has(Bone.selectedPoint.bone))
            Bone.selectedPoint = null;
        touched.forEach((b) => b.refresh());
        Bone.onSelectionChange?.(Bone.active);
    }

    /** Click on a bone. Plain click = select only it, Shift+click = add / make active / remove. */
    static click(bone: Bone, shift: boolean) {
        if (!shift) {
            Bone.setSelection([bone]);
            return;
        }
        const list = [...Bone.selection];
        if (!Bone.selection.has(bone)) {
            Bone.setSelection([...list, bone], bone);
        } else if (Bone.active === bone) {
            const rest = list.filter((b) => b !== bone);
            Bone.setSelection(rest, rest[rest.length - 1] ?? null);
        } else {
            Bone.setSelection(list, bone);
        }
    }

    /** One-time (per scene) key + click-away handlers shared by all bones. */
    private static initScene(scene: Scene) {
        if (Bone.readyScenes.has(scene)) return;
        Bone.readyScenes.add(scene);

        scene.input.keyboard?.on("keydown", (e: KeyboardEvent) => {
            const ctrl = e.ctrlKey || e.metaKey;
            const key = e.key.toLowerCase();
            if (Bone.modal) {
                if (key === "escape") Bone.modalCancel();
                else if (key === "enter") Bone.modalConfirm();
                return;
            }
            if (ctrl && key === "k") {
                e.preventDefault();
                Bone.parentSelectedToActive();
            } else if (ctrl && key === "d") {
                e.preventDefault();
                Bone.disconnectSelected();
            } else if (!ctrl && key === "e") {
                Bone.extrudeSelected();
            }
        });

        scene.input.on("pointermove", (p: Input.Pointer) => {
            if (Bone.modal) Bone.modalAim(p);
            else Bone.dragBody(p);
        });
        scene.input.on("pointerup", (p: Input.Pointer) => {
            // the left click that ends an extrude (confirmed on release so the click never starts a box select)
            if (Bone.modal && ((p.event as MouseEvent).button ?? 0) === 0)
                Bone.modalConfirm();
            Bone.releaseBody();
        });
        scene.input.on("pointerupoutside", () => Bone.releaseBody());

        // clicking anything that isn't part of a bone deselects (unless Shift is held)
        scene.input.on(
            "pointerdown",
            (p: Input.Pointer, over: GameObjects.GameObject[]) => {
                if (Bone.modal) {
                    if (((p.event as MouseEvent).button ?? 0) === 2)
                        Bone.modalCancel();
                    return;
                }
                if (Bone.selectionLocked) return;
                if ((p.event as MouseEvent).shiftKey) return;
                if (!over.some((o) => o.getData("bone"))) Bone.setSelection([]);
            },
        );
    }

    // ---------- moving the selection ----------

    /** Press on a bone's body. Shift toggles it in the selection; otherwise a drag moves every selected bone. */
    private static pressBody(bone: Bone, p: Input.Pointer) {
        if (Bone.modal) return;
        if (Bone.pickHandler && ((p.event as MouseEvent).button ?? 0) === 0) {
            Bone.pickHandler(bone);
            return;
        }
        const ev = p.event as MouseEvent;
        if ((ev.button ?? 0) !== 0 || ev.shiftKey) {
            Bone.click(bone, ev.shiftKey);
            return;
        }
        const several = Bone.selection.has(bone) && Bone.selection.size > 1;
        if (several) {
            // keep the whole selection so it can be dragged; the pressed bone becomes the active one
            Bone.setSelection([...Bone.selection], bone);
        } else {
            Bone.click(bone, false);
        }
        Bone.press = {
            bone,
            wx: p.worldX,
            wy: p.worldY,
            sx: p.x,
            sy: p.y,
            pivotX: bone.pivot.x,
            pivotY: bone.pivot.y,
            doneX: 0,
            doneY: 0,
            moved: false,
            collapse: several,
        };
    }

    private static dragBody(p: Input.Pointer) {
        const d = Bone.press;
        if (!d) return;
        if (!((p.event as MouseEvent).buttons & 1)) {
            Bone.press = null; // button was released somewhere we didn't see
            return;
        }
        if (!d.moved && Math.hypot(p.x - d.sx, p.y - d.sy) < 4) return;
        d.moved = true;
        // where the pressed bone's pivot should be now (snapped to the grid with Ctrl)
        const t = Bone.snapPoint(
            d.pivotX + (p.worldX - d.wx),
            d.pivotY + (p.worldY - d.wy),
            p,
        );
        const totalX = t.x - d.pivotX;
        const totalY = t.y - d.pivotY;
        Bone.moveSelectedBy(totalX - d.doneX, totalY - d.doneY);
        d.doneX = totalX;
        d.doneY = totalY;
    }

    private static releaseBody() {
        const d = Bone.press;
        Bone.press = null;
        if (d && !d.moved && d.collapse) Bone.setSelection([d.bone]);
    }

    /**
     * Move every selected bone by (dx, dy) in world space.
     * A bone is left out when something above it is moving too (it is carried along), or when it can't be
     * moved by hand (a connected child in setup mode, an IK-driven bone in pose mode).
     */
    static moveSelectedBy(dx: number, dy: number) {
        if (!dx && !dy) return;
        const movable = [...Bone.selection].filter(
            (b) => b.alive && !b.hidden && b.canMovePivot,
        );
        const set = new Set(movable);
        const movers = movable.filter((b) => {
            for (let a = b.parent; a; a = a.parent)
                if (set.has(a)) return false;
            return true;
        });
        for (const b of movers) b.movePivotTo(b.pivot.x + dx, b.pivot.y + dy);
        if (movers.length && Bone.mode === "pose") IKConstraint.syncAll();
    }

    // ---------- hierarchy operations ----------

    // ---------- bendy chains ----------

    /** how many bendy chains were made (only used for naming) */
    private static bendyCount = 0;

    /**
     * Bendy bone: `count` connected bones laid end to end on the straight line from (ax, ay) to (bx, by).
     * They are ordinary bones (so they can be rotated, keyed, exported and posed one by one); each one
     * continues the one before it, so rotating a segment bends everything after it.
     * Returns the bones root first. Setup mode only.
     */
    static createChain(
        scene: Scene,
        ax: number,
        ay: number,
        bx: number,
        by: number,
        count: number,
        label?: string,
    ): Bone[] {
        if (Bone.mode !== "setup") return [];
        const n = Math.max(1, Math.round(count));
        const dx = bx - ax;
        const dy = by - ay;
        const segLength = Math.max(Bone.MIN_LENGTH, Math.hypot(dx, dy) / n);

        label = label ?? `Bendy ${++Bone.bendyCount}`;
        const root = new Bone(scene, ax, ay, segLength);
        root.rel = Math.atan2(dy, dx); // a root's angle is its world angle
        root.name = n === 1 ? label : `${label}.1`;
        const bones: Bone[] = [root];
        for (let i = 1; i < n; i++) {
            const child = bones[i - 1].createChild(); // connected, continues in the same direction
            child.length = segLength;
            child.name = `${label}.${i + 1}`;
            bones.push(child);
        }
        root.layout(); // positions every segment and tells the UI
        return bones;
    }

    /**
     * The straight run of connected bones that `bone` is part of, root first.
     * Goes up while a bone is glued to its parent's tip, then down along connected children
     * (taking the branch that leads to `bone` when there is a fork).
     */
    static chainOf(bone: Bone): Bone[] {
        let top: Bone = bone;
        while (top.parent && top.connected) top = top.parent;

        const out: Bone[] = [top];
        let cur: Bone = top;
        for (;;) {
            const kids = cur.children.filter((c) => c.alive && c.connected);
            if (kids.length === 0) break;
            const next: Bone =
                kids.find((k) => k === bone || bone.isDescendantOf(k)) ??
                kids[0];
            out.push(next);
            cur = next;
        }
        return out;
    }

    createChild() {
        return new Bone(
            this.scene,
            this.poll.x,
            this.poll.y,
            this.length,
            this,
        );
    }

    // ---------- setters used by the inspector ----------

    select() {
        if (this.hidden) return;
        Bone.setSelection([this]);
    }

    get visible() {
        return !this.hidden;
    }

    // ---------- undo / redo support ----------

    snapshot(): BoneState {
        return {
            id: this.id,
            name: this.name,
            hidden: this.hidden,
            parent: this.parent ? this.parent.id : null,
            children: this.children.filter((c) => c.alive).map((c) => c.id),
            connected: this.connected,
            baseX: this.baseX,
            baseY: this.baseY,
            offX: this.offX,
            offY: this.offY,
            rel: this.rel,
            length: this.length,
            poseRel: this.poseRel,
            poseX: this.poseX,
            poseY: this.poseY,
            points: this.points.map((p) => ({ ...p })),
            mirror: this.mirror,
            color: this.color,
            ikRole: this.ikRole,
            ikOwner: this.ikOwner,
        };
    }

    /** put the saved numbers + hierarchy back (call layout() on the roots afterwards) */
    restore(s: BoneState, get: (id: string) => Bone | undefined) {
        this.name = s.name;
        this.hidden = s.hidden;
        this.connected = s.connected;
        this.baseX = s.baseX;
        this.baseY = s.baseY;
        this.offX = s.offX;
        this.offY = s.offY;
        this.rel = s.rel;
        this.length = s.length;
        this.poseRel = s.poseRel;
        this.poseX = s.poseX;
        this.poseY = s.poseY;
        this.points = (s.points ?? []).map((p) => ({ ...p }));
        this.mirror = s.mirror ?? null;
        this.color = s.color ?? null;
        this.ikRole = s.ikRole ?? null;
        this.ikOwner = s.ikOwner ?? null;
        this.parent = s.parent ? (get(s.parent) ?? null) : null;
        this.children = s.children
            .map(get)
            .filter((c): c is Bone => c !== undefined);
        if (this.alive) {
            this.graphics.setVisible(!this.hidden);
            this.body.setVisible(!this.hidden);
        }
    }

    /** take the bone out of the scene (it can be revived later) */
    kill() {
        if (!this.alive) return;
        this.alive = false;
        if (this.isSelected) {
            const rest = [...Bone.selection].filter((b) => b !== this);
            Bone.setSelection(
                rest,
                Bone.active === this
                    ? (rest[rest.length - 1] ?? null)
                    : Bone.active,
            );
        }
        if (Bone.selectedPoint?.bone === this) Bone.selectedPoint = null;
        this.graphics.setVisible(false);
        this.body.setVisible(false);
        this.pivot.setVisible(false);
        this.poll.setVisible(false);
        this.syncDots();
    }

    revive() {
        if (this.alive) return;
        this.alive = true;
        this.graphics.setVisible(!this.hidden);
        this.body.setVisible(!this.hidden);
        this.refresh();
    }

    /** select a point on the canvas (its bone becomes the selected bone), or pass null to drop it */
    static selectPoint(bone: Bone | null, index = 0) {
        const prev = Bone.selectedPoint?.bone;
        if (bone) {
            if (!bone.isSelected || Bone.selection.size !== 1)
                Bone.setSelection([bone]);
            Bone.selectedPoint = { bone, index };
        } else Bone.selectedPoint = null;
        prev?.drawBone();
        bone?.drawBone();
        Bone.onSelectionChange?.(Bone.active);
    }

    /** remove the point selected on the canvas; true when there was one */
    static deleteSelectedPoint() {
        const sp = Bone.selectedPoint;
        if (!sp || !sp.bone.alive) return false;
        sp.bone.removePoint(sp.index);
        return true;
    }

    /** keep one invisible, draggable circle on top of every point */
    private syncDots() {
        const show = this.alive && !this.hidden;
        const n = show ? this.points.length : 0;
        while (this.pointDots.length < n) {
            const dot = this.scene.add
                .circle(0, 0, 9, 0xffffff)
                .setDepth(Bone.DEPTH + 6)
                .setAlpha(0.001)
                .setInteractive()
                .setData("bone", this)
                .setData("point", true);
            this.scene.input.setDraggable(dot);
            dot.on("pointerdown", (p: Input.Pointer) => {
                if (((p.event as MouseEvent).button ?? 0) !== 0) return;
                Bone.selectPoint(this, this.pointDots.indexOf(dot));
            });
            dot.on("drag", (p: Input.Pointer) => {
                const i = this.pointDots.indexOf(dot);
                const pt = this.points[i];
                if (!pt) return;
                const dx = p.worldX - this.pivot.x;
                const dy = p.worldY - this.pivot.y;
                const a = this.angle;
                const c = Math.cos(a);
                const s = Math.sin(a);
                this.points = this.points.map((q, k) =>
                    k === i
                        ? { ...q, x: dx * c + dy * s, y: -dx * s + dy * c }
                        : q,
                );
                this.drawBone();
                Bone.onChange?.(this);
            });
            this.pointDots.push(dot);
        }
        while (this.pointDots.length > n) this.pointDots.pop()!.destroy();
        this.pointDots.forEach((dot, i) => {
            const w = this.pointWorld(this.points[i]);
            dot.setPosition(w.x, w.y).setScale(Bone.ui);
            if (dot.input) dot.input.enabled = !Bone.ghost;
        });
    }

    // ---------- attachment points ----------

    /** where a point is in the world right now (follows the pose) */
    pointWorld(p: BonePoint) {
        const a = this.angle;
        const c = Math.cos(a);
        const s = Math.sin(a);
        return {
            x: this.pivot.x + p.x * c - p.y * s,
            y: this.pivot.y + p.x * s + p.y * c,
            rot: a + p.rot,
        };
    }

    /** a name no other point in the scene uses */
    static freePointName(base = "point") {
        const used = new Set<string>();
        for (const b of Bone.all) for (const p of b.points) used.add(p.name);
        let name = base;
        for (let i = 2; used.has(name); i++) name = `${base} ${i}`;
        return name;
    }

    /** add a point (at the tip of the bone unless told otherwise) and return it */
    addPoint(at?: Partial<BonePoint>) {
        const p: BonePoint = {
            name: Bone.freePointName(),
            x: this.length,
            y: 0,
            rot: 0,
            ...at,
        };
        this.points = [...this.points, p];
        this.drawBone();
        Bone.onChange?.(this);
        return p;
    }

    /** change a point; a name another point already has is refused */
    setPoint(index: number, patch: Partial<BonePoint>) {
        const old = this.points[index];
        if (!old) return;
        const next = { ...old, ...patch };
        next.name = next.name.trim();
        if (
            !next.name ||
            (next.name !== old.name &&
                [...Bone.all].some((b) =>
                    b.points.some((q) => q !== old && q.name === next.name),
                ))
        )
            next.name = old.name;
        this.points = this.points.map((p, i) => (i === index ? next : p));
        this.drawBone();
        Bone.onChange?.(this);
    }

    removePoint(index: number) {
        const sp = Bone.selectedPoint;
        if (sp && sp.bone === this) {
            if (sp.index === index) Bone.selectedPoint = null;
            else if (sp.index > index) sp.index--;
        }
        this.points = this.points.filter((_, i) => i !== index);
        this.drawBone();
        Bone.onChange?.(this);
    }

    /** rename (empty names are ignored) */
    setName(v: string) {
        const n = v.trim();
        if (!n || n === this.name) return;
        this.name = n;
        Bone.onChange?.(this);
    }

    /** show / hide the bone (a hidden bone is deselected and can't be clicked) */
    setVisible(v: boolean) {
        this.hidden = !v;
        this.graphics.setVisible(v);
        this.body.setVisible(v);
        if (!v && this.isSelected) {
            Bone.setSelection([...Bone.selection].filter((b) => b !== this));
        } else {
            this.refresh();
        }
        Bone.onChange?.(this);
    }

    /** setup: root bones and offset children can be moved. pose: every bone can be moved (except IK-locked). */
    get canMovePivot() {
        if (this.posing && IKConstraint.isLocked(this)) return false;
        return this.posing || !this.parent || !this.connected;
    }

    /** length can only change in setup mode */
    setLength(v: number) {
        if (this.posing) return;
        this.length = Math.max(this.minLength, v);
        this.layout();
    }

    /** world angle in degrees */
    setAngleDeg(deg: number) {
        if (this.posing && IKConstraint.isLocked(this)) return;
        this.angle = PMath.DegToRad(deg);
        this.layout();
        if (this.posing) IKConstraint.syncAll();
    }

    /** angle relative to the parent in degrees (same as world angle for a root bone) */
    setRelativeAngleDeg(deg: number) {
        if (this.posing && IKConstraint.isLocked(this)) return;
        const r = PMath.DegToRad(deg);
        if (this.posing) this.poseRel = r - this.rel;
        else this.rel = r;
        this.layout();
        if (this.posing) IKConstraint.syncAll();
    }

    /** world position of the pivot */
    setPivot(x: number, y: number) {
        if (!this.canMovePivot) return;
        this.movePivotTo(x, y);
    }

    /**
     * Move the pivot to a world position.
     * setup: changes the setup pose (root: base position, offset child: offset from the parent).
     * pose:  changes only the pose translation, the setup pose stays as it was.
     */
    private movePivotTo(wx: number, wy: number) {
        const p = this.parent;
        if (this.posing) {
            if (!p) {
                this.poseX = wx - this.baseX;
                this.poseY = wy - this.baseY;
            } else {
                const pa = p.angle;
                const c = Math.cos(pa);
                const s = Math.sin(pa);
                const ax = this.connected ? p.poll.x : p.pivot.x;
                const ay = this.connected ? p.poll.y : p.pivot.y;
                const dx = wx - ax;
                const dy = wy - ay;
                const lx = dx * c + dy * s;
                const ly = -dx * s + dy * c;
                this.poseX = lx - (this.connected ? 0 : this.offX);
                this.poseY = ly - (this.connected ? 0 : this.offY);
            }
        } else if (!p) {
            this.baseX = wx;
            this.baseY = wy;
            if (this.ikRole) IKConstraint.userMoved(this);
        } else if (!this.connected) {
            const pa = p.angle;
            const dx = wx - p.pivot.x;
            const dy = wy - p.pivot.y;
            this.offX = dx * Math.cos(pa) + dy * Math.sin(pa);
            this.offY = -dx * Math.sin(pa) + dy * Math.cos(pa);
        } else {
            return; // connected pivots are glued to the parent's tip
        }
        this.layout();
    }

    /** forget the pose of this bone (back to the setup pose) */
    resetPose() {
        this.poseRel = 0;
        this.poseX = 0;
        this.poseY = 0;
    }

    /** Create a connected child at this bone's tip (continuing in the same direction) and select it. */
    extrude() {
        if (Bone.mode !== "setup") return null;
        const child = this.createChild();
        Bone.setSelection([child]);
        return child;
    }

    /**
     * E: extrude from every selected bone, like Blender: the new bones' tips follow the mouse until you left click
     * (keep), or press Esc / right click (cancel, the new bones are removed again).
     */
    static modal: { kids: Bone[]; parents: Bone[] } | null = null;
    /** while set, a click on a bone goes here instead of selecting it (picking an IK target / pole) */
    static pickHandler: ((b: Bone) => void) | null = null;
    /** removes a bone completely (set by the object builder; used when an extrude is cancelled) */
    static onDiscard: ((b: Bone) => void) | null = null;

    static extrudeSelected() {
        if (Bone.mode !== "setup" || Bone.modal) return;
        const parents = [...Bone.selection].filter((b) => b.alive && !b.ikRole);
        const kids = parents.map((b) => b.createChild());
        if (!kids.length) return;
        for (const k of kids) k.length = k.minLength;
        Bone.setSelection(kids);
        Bone.modal = { kids, parents };
        Bone.modalAim(kids[0].scene.input.activePointer);
    }

    /** the extruded bones point at the mouse; their length is the distance to it */
    private static modalAim(p: Input.Pointer) {
        if (!Bone.modal) return;
        const t = Bone.snapPoint(p.worldX, p.worldY, p);
        for (const k of Bone.modal.kids) {
            const dx = t.x - k.pivot.x;
            const dy = t.y - k.pivot.y;
            k.length = Math.max(k.minLength, Math.hypot(dx, dy));
            k.angle = Math.atan2(dy, dx);
            k.layout();
        }
    }

    static modalConfirm() {
        const m = Bone.modal;
        if (!m) return;
        Bone.modal = null;
        Bone.setSelection(m.kids);
        for (const k of m.kids) Bone.onChange?.(k);
        Bone.onStructureChange?.();
    }

    static modalCancel() {
        const m = Bone.modal;
        if (!m) return;
        Bone.modal = null;
        for (const k of m.kids) {
            if (Bone.onDiscard) Bone.onDiscard(k);
            else k.kill();
        }
        Bone.setSelection(m.parents.filter((b) => b.alive));
        Bone.onStructureChange?.();
    }

    /**
     * Ctrl+K: parent every other selected bone to the active bone, KEEPING OFFSET:
     * they stay exactly where they are, but from now on follow the active bone.
     */
    static parentSelectedToActive() {
        if (Bone.mode !== "setup") return;
        const target = Bone.active;
        if (!target) return;
        for (const b of Bone.selection) b.parentTo(target);
        Bone.onStructureChange?.();
    }

    /**
     * Make this bone a child of `target`, KEEPING OFFSET (it stays where it is and follows `target` from now on).
     * Returns false when nothing changed (not in setup mode, onto itself, or it would make a cycle).
     */
    parentTo(target: Bone): boolean {
        if (Bone.mode !== "setup") return false;
        if (this === target || target.isDescendantOf(this)) return false; // no cycles

        const worldAngle = this.angle;
        const pa = target.angle;
        const dx = this.pivot.x - target.pivot.x;
        const dy = this.pivot.y - target.pivot.y;

        if (this.parent)
            this.parent.children = this.parent.children.filter(
                (c) => c !== this,
            );
        this.parent = target;
        target.children.push(this);

        this.connected = false;
        this.resetPose();
        this.offX = dx * Math.cos(pa) + dy * Math.sin(pa);
        this.offY = -dx * Math.sin(pa) + dy * Math.cos(pa);
        this.angle = worldAngle; // keep the same world angle
        this.layout();
        return true;
    }

    /** Ctrl+D: detach selected bones from their parent. They stay put and start their own hierarchy. */
    static disconnectSelected() {
        for (const b of Bone.selection) b.disconnect();
    }

    /**
     * Can this bone be un-glued from its parent's tip? (setup mode, connected child, and not the lower bone of an
     * IK chain: that one has to stay at the tip of the upper bone.)
     */
    get canDisconnectKeepOffset(): boolean {
        if (this.posing || !this.parent || !this.connected) return false;
        return !IKConstraint.all.some((ik) => ik.chain.slice(1).includes(this));
    }

    /**
     * Button: stop being glued to the parent's tip but KEEP THE PARENT. The bone stays exactly where it is;
     * the distance from the parent's pivot is stored as its offset, so it can be moved by hand from now on.
     */
    disconnectKeepOffset(): boolean {
        const p = this.parent;
        if (!p || !this.canDisconnectKeepOffset) return false;
        const worldAngle = this.angle;
        const pa = p.angle;
        const dx = this.pivot.x - p.pivot.x;
        const dy = this.pivot.y - p.pivot.y;
        this.connected = false;
        this.offX = dx * Math.cos(pa) + dy * Math.sin(pa);
        this.offY = -dx * Math.sin(pa) + dy * Math.cos(pa);
        this.angle = worldAngle; // same world angle as before
        this.layout(); // pivot stays where it is; children follow
        Bone.onStructureChange?.();
        return true;
    }

    /** every selected bone that can (plus `extra`, the one shown in the inspector) */
    static keepOffsetTargets(extra?: Bone): Bone[] {
        const set = new Set<Bone>(Bone.selection);
        if (extra) set.add(extra);
        return [...set].filter((b) => b.canDisconnectKeepOffset);
    }

    /** Keep offset for all selected bones at once; returns how many changed. Every bone stays where it is. */
    static keepOffsetSelected(extra?: Bone): number {
        const list = Bone.keepOffsetTargets(extra);
        for (const b of list) b.disconnectKeepOffset();
        return list.length;
    }

    /** Cut this bone (and its own children) out of the hierarchy so it becomes the root of its own. */
    disconnect() {
        const p = this.parent;
        if (!p || this.posing) return;
        const worldAngle = this.angle; // read while the parent still exists
        p.children = p.children.filter((c) => c !== this);
        this.parent = null;
        this.connected = true;
        this.offX = 0;
        this.offY = 0;
        this.baseX = this.pivot.x; // a root's position is stored in base, so keep where it is now
        this.baseY = this.pivot.y;
        this.resetPose();
        this.angle = worldAngle; // no parent now, so rel becomes the world angle
        this.layout(); // pivot stays where it is; children follow
        Bone.onStructureChange?.();
    }

    // ---------- layout / drawing ----------

    /** Recompute positions from pivot + angle + length, lay out all children, tell the UI. */
    layout() {
        this.layoutTree();
        Bone.onChange?.(this);
    }

    private layoutTree() {
        const pose = this.posing;
        const p = this.parent;
        if (p) {
            // anchor = parent's tip (connected) or parent's pivot (offset); then add offset + pose translation
            const pa = p.angle;
            const c = Math.cos(pa);
            const s = Math.sin(pa);
            const ax = this.connected ? p.poll.x : p.pivot.x;
            const ay = this.connected ? p.poll.y : p.pivot.y;
            const lx =
                (this.connected ? 0 : this.offX) + (pose ? this.poseX : 0);
            const ly =
                (this.connected ? 0 : this.offY) + (pose ? this.poseY : 0);
            this.pivot.setPosition(ax + lx * c - ly * s, ay + lx * s + ly * c);
        } else {
            this.pivot.setPosition(
                this.baseX + (pose ? this.poseX : 0),
                this.baseY + (pose ? this.poseY : 0),
            );
        }
        const a = this.angle;
        this.poll.setPosition(
            this.pivot.x + Math.cos(a) * this.length,
            this.pivot.y + Math.sin(a) * this.length,
        );
        this.drawBone();
        // attached objects only follow the bone in pose mode
        if (pose) for (const a of this.attachments) a.followBone();
        for (const c of this.children) c.layoutTree();
    }

    /** zoom compensation + ghost mode for this bone's handles */
    applyView(redraw = true) {
        const g = Bone.ghost;
        const u = Bone.ui;
        this.pivot.setScale(u).setAlpha(g ? 0.35 : 1);
        this.poll.setScale(u).setAlpha(g ? 0.35 : 1);
        this.graphics.setAlpha(g ? 0.25 : 1);
        // a disabled interactive object is skipped by Phaser's picking, so clicks fall through to what's below
        if (this.body.input) this.body.input.enabled = !g;
        this.syncHandleInput();
        if (redraw) this.drawBone();
    }

    /**
     * The pivot / tip handles only take the mouse while they are shown (bone selected). A hidden handle is still
     * pickable otherwise, and when it sits on the same spot as the handle you are dragging (an IK target and pole on
     * one point, a child at its parent's tip) it steals the press, ignores it because its bone is not selected, and
     * the drag does nothing.
     */
    private syncHandleInput() {
        const g = Bone.ghost;
        const s = this.isSelected && !this.hidden && this.alive;
        if (this.pivot.input) this.pivot.input.enabled = s && !g;
        if (this.poll.input) this.poll.input.enabled = s && !this.ikRole && !g;
    }

    /** Show handles only while selected. */
    refresh() {
        const s = this.isSelected && !this.hidden && this.alive;
        this.pivot.setVisible(s);
        this.poll.setVisible(s && !this.ikRole);
        this.syncHandleInput();
        this.drawBone();
    }

    drawBone() {
        const color = this.isActive
            ? 0xffd54f
            : this.isSelected
              ? 0xff9800
              : 0xffffff;
        this.graphics.clear();

        // relationship line for children that are not glued to the parent's tip
        if (this.parent && !this.connected) {
            this.graphics.lineStyle(1 * Bone.ui, 0x888888);
            this.graphics.beginPath();
            this.graphics.moveTo(this.pivot.x, this.pivot.y);
            this.graphics.lineTo(this.parent.pivot.x, this.parent.pivot.y);
            this.graphics.strokePath();
        }

        if (this.ikRole) {
            // IK target (disc) / pole (diamond): a small marker, no bone body
            const r = 7 * Bone.ui;
            const x = this.pivot.x;
            const y = this.pivot.y;
            this.graphics.fillStyle(
                this.displayColor,
                this.isSelected ? 1 : 0.85,
            );
            if (this.ikRole === "target") this.graphics.fillCircle(x, y, r);
            else
                this.graphics.fillPoints(
                    [
                        { x, y: y - r * 1.2 },
                        { x: x + r, y },
                        { x, y: y + r * 1.2 },
                        { x: x - r, y },
                    ] as never,
                    true,
                );
            this.graphics.lineStyle(
                (this.isSelected ? 2.5 : 1.2) * Bone.ui,
                this.isSelected ? 0xffffff : 0x101010,
            );
            if (this.ikRole === "target") this.graphics.strokeCircle(x, y, r);
            else
                this.graphics.strokePoints(
                    [
                        { x, y: y - r * 1.2 },
                        { x: x + r, y },
                        { x, y: y + r * 1.2 },
                        { x: x - r, y },
                    ] as never,
                    true,
                );
        } else {
            // Blender-style octahedral bone: a thin diamond, widest a little way out from the pivot
            const px = this.pivot.x;
            const py = this.pivot.y;
            const dx = this.poll.x - px;
            const dy = this.poll.y - py;
            const len = Math.hypot(dx, dy) || 1;
            const ux = dx / len;
            const uy = dy / len;
            const w = Math.max(3 * Bone.ui, Math.min(len * 0.12, 13 * Bone.ui));
            const t = 0.15;
            const mx = px + dx * t;
            const my = py + dy * t;
            const ax = mx - uy * w;
            const ay = my + ux * w;
            const bx = mx + uy * w;
            const by = my - ux * w;
            const fill = this.displayColor;
            this.graphics.fillStyle(fill, this.isSelected ? 0.85 : 0.6);
            this.graphics.fillPoints(
                [
                    { x: px, y: py },
                    { x: ax, y: ay },
                    { x: this.poll.x, y: this.poll.y },
                    { x: bx, y: by },
                ] as never,
                true,
            );
            this.graphics.lineStyle(
                (this.isSelected ? 2 : 1.2) * Bone.ui,
                this.isActive || this.isSelected ? color : 0x101010,
                this.isSelected ? 1 : 0.9,
            );
            this.graphics.beginPath();
            this.graphics.moveTo(px, py);
            this.graphics.lineTo(ax, ay);
            this.graphics.lineTo(this.poll.x, this.poll.y);
            this.graphics.lineTo(bx, by);
            this.graphics.closePath();
            this.graphics.strokePath();
            // the spine of the bone
            this.graphics.lineStyle(1 * Bone.ui, 0x000000, 0.35);
            this.graphics.lineBetween(px, py, this.poll.x, this.poll.y);
        }

        // attachment points: a small ring with a dot
        this.points.forEach((p, i) => {
            const w = this.pointWorld(p);
            const r = 5 * Bone.ui;
            const sel =
                Bone.selectedPoint?.bone === this &&
                Bone.selectedPoint.index === i;
            const col = sel ? 0xffd54f : 0x4fc3f7;
            this.graphics.lineStyle(1.5 * Bone.ui, col);
            this.graphics.strokeCircle(w.x, w.y, sel ? r * 1.4 : r);
            this.graphics.fillStyle(col, 1);
            this.graphics.fillCircle(w.x, w.y, r * 0.35);
            this.graphics.lineBetween(
                w.x,
                w.y,
                w.x + Math.cos(w.rot) * r * 2,
                w.y + Math.sin(w.rot) * r * 2,
            );
        });
        this.syncDots();

        // keep the click area on top of the line
        this.body
            .setPosition(
                (this.pivot.x + this.poll.x) / 2,
                (this.pivot.y + this.poll.y) / 2,
            )
            .setRotation(this.angle)
            .setScale(this.length / 100, Bone.ui);
    }
}
