import type { Scene, GameObjects } from "phaser";
import { Bone } from "./objects/objetcs/Bone";
import { useObjectsStore } from "../../store/object-store";
import { history } from "./history";
import { solveChain } from "../../export/runtime";

/**
 * 2-bone IK constraint. The target and the pole are real bones (Bone.ikRole), so they can be named, coloured, parented,
 * keyed, copied and flipped like any other bone; this class reads their positions and solves the chain.
 *
 * - Target & pole live in WORLD space: they do not follow the chain's parent
 *   bone. Move / rotate the body and the target stays planted (the chain just
 *   re-solves to keep reaching it); only dragging the handles moves them.
 * - The joint between the two bones (knee / elbow) bends toward the pole: it
 *   always sits on the same side of the root -> target line as the pole.
 * - Bones under an active IK cannot be rotated/moved manually in pose mode;
 *   only the handles drive them.
 * - The pole can be PARENTED to the target: it then keeps its offset from the target and travels with it
 *   (dragging the pole while parented just changes the offset). Target and pole can each be hidden.
 * - A new IK keeps the chain exactly as it is and puts the pole on the side
 *   the chain currently bends to.
 */

export type IKState = {
    id: string;
    name: string;
    boneAId: string;
    boneBId: string;
    /** target (world) - only in files from before the target / pole were bones */
    targetX: number;
    targetY: number;
    /** pole (world) - only in files from before the target / pole were bones */
    poleX: number;
    poleY: number;
    /** the target / pole bones (older files: missing, they are made on load) */
    targetBoneId?: string;
    poleBoneId?: string;
    /** the bones follow the chain's tip until you move them in setup mode (older files: true) */
    autoBase?: boolean;
    enabled: boolean;
    /** pole follows the target, keeping poleOffX / poleOffY (older files: missing = not parented) */
    poleParented?: boolean;
    poleOffX?: number;
    poleOffY?: number;
    /** handle hidden in the editor (older files: missing = visible) */
    targetHidden?: boolean;
    poleHidden?: boolean;
};

let nextId = 1;

/** Analytic 2-bone IK with pole vector. Returns world angles (radians). */
export function solve2BoneIK(
    rootX: number,
    rootY: number,
    lenA: number,
    lenB: number,
    targetX: number,
    targetY: number,
    poleX: number,
    poleY: number,
): { angleA: number; angleB: number } | null {
    const dx = targetX - rootX;
    const dy = targetY - rootY;
    let dist = Math.hypot(dx, dy);

    const maxReach = lenA + lenB - 1e-4;
    const minReach = Math.abs(lenA - lenB) + 1e-4;
    if (dist > maxReach) dist = maxReach;
    if (dist < minReach) dist = minReach;
    if (dist < 1e-6) return null;

    const cosMid =
        (lenA * lenA + dist * dist - lenB * lenB) / (2 * lenA * dist);
    const cosClamped = Math.max(-1, Math.min(1, cosMid));
    const midAngle = Math.acos(cosClamped);

    const dirToTarget = Math.atan2(dy, dx);

    // Which side of the root -> target line the pole is on (cross product).
    // The first bone is turned off the root -> target line by midAngle toward that
    // same side, so the joint (knee / elbow) bends TOWARD the pole.
    const px = poleX - rootX;
    const py = poleY - rootY;
    const cross = dx * py - dy * px;
    const sign = cross >= 0 ? 1 : -1;

    const angleA = dirToTarget + sign * midAngle;
    const midX = rootX + Math.cos(angleA) * lenA;
    const midY = rootY + Math.sin(angleA) * lenA;
    const angleB = Math.atan2(targetY - midY, targetX - midX);

    return { angleA, angleB };
}

export class IKConstraint {
    /** only ever replaced when a project is loaded (animation tracks refer to it) */
    id: string;
    name: string;
    boneA: Bone;
    boneB: Bone;
    /** the bones strictly between boneA and boneB, root first (empty for a normal two-bone IK) */
    mid: Bone[] = [];
    enabled = true;

    /** the target and the pole are bones (small markers, not exported as bones) */
    targetBone!: Bone;
    poleBone!: Bone;
    /** while true, the two bones are re-placed on the chain's tip / bend side when you enter pose mode */
    autoBase = true;

    private scene: Scene;
    private line: GameObjects.Graphics;
    private destroyed = false;

    static all: IKConstraint[] = [];

    /** IKs picked together (A = select all): both handles show the white ring, and I keys them all */
    static group = new Set<IKConstraint>();

    static setGroup(list: IKConstraint[]) {
        const touched = new Set([...IKConstraint.group, ...list]);
        IKConstraint.group = new Set(list);
        touched.forEach((c) => c.draw());
    }

    /** Bones that are currently driven by an active IK (cannot be edited manually). */
    static lockedBones = new Set<Bone>();

    private constructor(
        scene: Scene,
        chain: Bone[],
        existing?: { target?: Bone; pole?: Bone },
    ) {
        const boneA = chain[0];
        const boneB = chain[chain.length - 1];
        this.mid = chain.slice(1, -1);
        this.id = `ik-${nextId++}`;
        this.name = `IK ${nextId - 1}`;
        this.scene = scene;
        this.boneA = boneA;
        this.boneB = boneB;
        this.line = scene.add.graphics().setDepth(Bone.DEPTH + 15);

        // the target sits on the tip of the chain, the pole beside the knee on the side it bends to now: creating an
        // IK does not change the pose. Both are measured from the SETUP pose, so they stay right if you create the IK
        // while posing.
        const setup = this.setupGeometry();
        // a bone you picked is used as it is (it stays an ordinary bone); a missing one becomes a new marker bone
        this.targetBone =
            existing?.target ?? this.makeMarker("target", setup.tip.x, setup.tip.y);
        this.poleBone =
            existing?.pole ?? this.makeMarker("pole", setup.pole.x, setup.pole.y);
        this.tag();

        IKConstraint.all.push(this);
        this.updateLockedSet();
        this.solve();
        this.draw();
    }

    /** make a target / pole marker bone without disturbing the selection */
    private makeMarker(role: "target" | "pole", x: number, y: number): Bone {
        const prev = [...Bone.selection];
        const active = Bone.active;
        const b = new Bone(this.scene, x, y, 14, null);
        b.ikRole = role;
        b.ikOwner = this.id;
        b.name = `${this.name} ${role}`;
        b.color = role === "target" ? 0x4caf50 : 0x9c27b0;
        Bone.setSelection(prev.filter((q) => q.alive), active);
        b.refresh();
        return b;
    }

    /** (re)label the marker bones this constraint owns with its id (picked ordinary bones stay untouched) */
    private tag() {
        for (const b of [this.targetBone, this.poleBone])
            if (b.ikRole) b.ikOwner = this.id;
    }

    /** every bone of the chain, root first (a tail or cape has more than two) */
    get chain(): Bone[] {
        return [this.boneA, ...this.mid, this.boneB];
    }

    /**
     * The chain a selection stands for: the picked bones must lie on one line of parent -> child; the bones between
     * the first and the last are included. null when they don't (or fewer than two).
     */
    static chainOf(bones: Bone[]): Bone[] | null {
        const sel = bones.filter((b) => b.alive && !b.ikRole);
        if (sel.length < 2) return null;
        const depth = (b: Bone): number => (b.parent ? 1 + depth(b.parent) : 0);
        const low = sel.reduce((a, b) => (depth(b) > depth(a) ? b : a));
        const line: Bone[] = [];
        let top: Bone | null = low;
        while (top) {
            line.unshift(top);
            if (sel.every((b) => line.includes(b))) break;
            top = top.parent;
        }
        if (!top || !sel.every((b) => line.includes(b)) || line.length < 2) return null;
        return line;
    }

    private owns(b: Bone) {
        return b.ikRole !== null && b.ikOwner === this.id;
    }

    // ---------- the target / pole as positions ----------

    /** target in world space */
    get targetX() {
        return this.targetBone.pivot.x;
    }
    get targetY() {
        return this.targetBone.pivot.y;
    }
    /** pole in world space */
    get poleX() {
        return this.poleBone.pivot.x;
    }
    get poleY() {
        return this.poleBone.pivot.y;
    }

    /** setup position (world) of a bone's pivot and angle, ignoring any pose */
    private static setupOf(b: Bone): { x: number; y: number; ang: number } {
        if (!b.parent) return { x: b.baseX, y: b.baseY, ang: b.rel };
        const p = IKConstraint.setupOf(b.parent);
        const tx = p.x + Math.cos(p.ang) * b.parent.length;
        const ty = p.y + Math.sin(p.ang) * b.parent.length;
        const c = Math.cos(p.ang);
        const s = Math.sin(p.ang);
        return b.connected
            ? { x: tx, y: ty, ang: p.ang + b.rel }
            : {
                  x: p.x + b.offX * c - b.offY * s,
                  y: p.y + b.offX * s + b.offY * c,
                  ang: p.ang + b.rel,
              };
    }

    /** where the chain's tip, knee and a pole on its bend side are in the SETUP pose */
    private setupGeometry() {
        const a = IKConstraint.setupOf(this.boneA);
        const b = IKConstraint.setupOf(this.boneB);
        const knee = { x: b.x, y: b.y };
        const tip = {
            x: b.x + Math.cos(b.ang) * this.boneB.length,
            y: b.y + Math.sin(b.ang) * this.boneB.length,
        };
        const dx = tip.x - a.x;
        const dy = tip.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const cross = dx * (knee.y - a.y) - dy * (knee.x - a.x);
        const side = cross >= 0 ? 1 : -1;
        return {
            root: { x: a.x, y: a.y },
            knee,
            tip,
            pole: {
                x: knee.x + side * (-dy / len) * 60,
                y: knee.y + side * (dx / len) * 60,
            },
        };
    }

    /** the user moved a marker in setup mode: stop re-placing it on the chain */
    static userMoved(b: Bone) {
        const c = IKConstraint.all.find((q) => q.id === b.ikOwner);
        if (c) c.autoBase = false;
    }

    // ---------- names / selection ----------

    /** name of the target bone ("IK 1 target" unless you renamed it) */
    get targetName(): string {
        return this.targetBone.name;
    }
    /** name of the pole bone */
    get poleName(): string {
        return this.poleBone.name;
    }

    setName(v: string) {
        const t = v.trim();
        if (!t) return;
        // markers still called "<old name> target" follow the rename
        if (this.targetBone.name === `${this.name} target`)
            this.targetBone.name = `${t} target`;
        if (this.poleBone.name === `${this.name} pole`)
            this.poleBone.name = `${t} pole`;
        this.name = t;
        useObjectsStore.getState().bump();
    }
    setTargetName(v: string) {
        this.targetBone.setName(v);
    }
    setPoleName(v: string) {
        this.poleBone.setName(v);
    }

    /** hide a marker in the editor (the IK keeps working) */
    get targetHidden() {
        return this.targetBone.hidden;
    }
    get poleHidden() {
        return this.poleBone.hidden;
    }
    setTargetHidden(v: boolean) {
        this.targetBone.setVisible(!v);
        this.draw();
    }
    setPoleHidden(v: boolean) {
        this.poleBone.setVisible(!v);
        this.draw();
    }

    /** type exact numbers (the chain follows right away in pose mode) */
    setTargetPos(x: number, y: number) {
        this.targetBone.setPivot(x, y);
        this.solve();
        this.draw();
        useObjectsStore.getState().bump();
    }
    setPolePos(x: number, y: number) {
        this.poleBone.setPivot(x, y);
        this.solve();
        this.draw();
        useObjectsStore.getState().bump();
    }

    select(part: "ik" | "target" | "pole" = "ik") {
        IKConstraint.setGroup([]);
        if (part === "target") Bone.setSelection([this.targetBone]);
        else if (part === "pole") Bone.setSelection([this.poleBone]);
        else useObjectsStore.getState().setSelectedIK({ ik: this, part });
        this.draw();
    }

    // ---------- bend side ----------

    /** use the id a saved project gave this constraint (keeps animation tracks attached) */
    adoptId(id: string) {
        this.id = id;
        const n = parseInt(id.replace(/\D+/g, ""), 10);
        if (Number.isFinite(n) && n >= nextId) nextId = n + 1;
        this.tag();
    }

    /**
     * Entering pose mode: a marker that was never moved by hand and carries no pose goes back onto the chain's setup tip /
     * bend side, so changes made to the chain in setup mode don't make it jump to an old target.
     */
    anchor() {
        if (this.destroyed || !this.enabled) return;
        if (!this.autoBase) return;
        if (!this.owns(this.targetBone) || !this.owns(this.poleBone)) return;
        const t = this.targetBone;
        const p = this.poleBone;
        if (t.poseX || t.poseY || p.poseX || p.poseY) return;
        const g = this.setupGeometry();
        t.baseX = g.tip.x;
        t.baseY = g.tip.y;
        p.baseX = g.pole.x;
        p.baseY = g.pole.y;
        t.layout();
        p.layout();
    }

    /** World position of boneA's pivot using only parent transforms (pose of A/B ignored). */
    private getChainRootWorld(): { x: number; y: number } {
        if (this.boneA.parent) {
            const p = this.boneA.parent;
            if (this.boneA.connected) {
                return { x: p.poll.x, y: p.poll.y };
            }
            // offset child: parent pivot + rotated offset (setup off, ignore pose of A)
            const a = p.angle;
            const c = Math.cos(a);
            const s = Math.sin(a);
            return {
                x: p.pivot.x + this.boneA.offX * c - this.boneA.offY * s,
                y: p.pivot.y + this.boneA.offX * s + this.boneA.offY * c,
            };
        }
        return {
            x: this.boneA.baseX + (Bone.mode === "pose" ? this.boneA.poseX : 0),
            y: this.boneA.baseY + (Bone.mode === "pose" ? this.boneA.poseY : 0),
        };
    }

    // ---------- public API ----------

    static createFromSelection(
        scene: Scene,
        existing?: { target?: Bone; pole?: Bone },
    ): IKConstraint | null {
        const chain = IKConstraint.chainOf([...Bone.selection]);
        if (!chain) return null;
        const upper = chain[0];
        const lower = chain[chain.length - 1];

        if (
            IKConstraint.all.some(
                (c) => !c.destroyed && c.boneA === upper && c.boneB === lower,
            )
        ) {
            return null;
        }

        return new IKConstraint(scene, chain, existing);
    }

    /** Is this bone driven by any active IK? */
    static isLocked(bone: Bone): boolean {
        return IKConstraint.lockedBones.has(bone);
    }

    private updateLockedSet() {
        IKConstraint.lockedBones.clear();
        for (const c of IKConstraint.all) {
            if (c.destroyed || !c.enabled) continue;
            for (const b of c.chain) IKConstraint.lockedBones.add(b);
        }
    }

    solve() {
        if (!this.enabled || this.destroyed) return;
        if (Bone.mode !== "pose") return;
        if (!this.chain.every((b) => b.alive)) return;
        if (!this.targetBone.alive || !this.poleBone.alive) return;

        const root = this.getChainRootWorld();

        if (this.mid.length) {
            // a long chain (tail, cape): reach for the target from the chain's setup shape, no pole
            const chain = this.chain;
            const start: number[] = [];
            let prev = this.boneA.parent ? this.boneA.parent.angle : 0;
            for (const b of chain) {
                prev += b.rel;
                start.push(prev);
            }
            const out = solveChain(
                root.x,
                root.y,
                chain.map((b) => b.length),
                start,
                this.targetX,
                this.targetY,
            );
            history.silent(() => {
                let parentAngle = this.boneA.parent ? this.boneA.parent.angle : 0;
                chain.forEach((b, i) => {
                    b.poseRel = out[i] - parentAngle - b.rel;
                    b.poseX = 0;
                    b.poseY = 0;
                    parentAngle = out[i];
                });
                (this.boneA.parent ? this.findRoot(this.boneA) : this.boneA).layout();
            });
            useObjectsStore.getState().bump();
            return;
        }

        const result = solve2BoneIK(
            root.x,
            root.y,
            this.boneA.length,
            this.boneB.length,
            this.targetX,
            this.targetY,
            this.poleX,
            this.poleY,
        );
        if (!result) return;

        history.silent(() => {
            const parentAngle = this.boneA.parent ? this.boneA.parent.angle : 0;
            this.boneA.poseRel = result.angleA - parentAngle - this.boneA.rel;
            // Keep IK bones from carrying extra translation
            this.boneA.poseX = 0;
            this.boneA.poseY = 0;
            this.boneA.layout();

            const aWorld = this.boneA.angle;
            this.boneB.poseRel = result.angleB - aWorld - this.boneB.rel;
            this.boneB.poseX = 0;
            this.boneB.poseY = 0;

            const chainRoot = this.boneA.parent
                ? this.findRoot(this.boneA)
                : this.boneA;
            chainRoot.layout();
        });

        useObjectsStore.getState().bump();
    }

    private findRoot(b: Bone): Bone {
        let r = b;
        while (r.parent) r = r.parent;
        return r;
    }

    /** the guide lines (knee -> pole, tip -> target) in pose mode */
    draw() {
        if (this.destroyed) return;
        const ghost = Bone.ghost;
        this.line.setAlpha(ghost ? 0.3 : 1);
        const visible = Bone.mode === "pose" && this.enabled;
        const showTarget = visible && !this.targetBone.hidden;
        const showPole = visible && !this.poleBone.hidden;
        this.line.setVisible(showTarget || showPole);
        this.line.clear();
        if (!showTarget && !showPole) return;

        if (showPole) {
            this.line.lineStyle(1, 0x9c27b0, 0.6);
            this.line.beginPath();
            this.line.moveTo(this.boneA.poll.x, this.boneA.poll.y);
            this.line.lineTo(this.poleX, this.poleY);
            this.line.strokePath();
        }
        if (showTarget) {
            this.line.lineStyle(1, 0x4caf50, 0.4);
            this.line.beginPath();
            this.line.moveTo(this.boneB.poll.x, this.boneB.poll.y);
            this.line.lineTo(this.targetX, this.targetY);
            this.line.strokePath();
        }
    }

    /**
     * Call after the body / chain root has moved so the chain re-solves toward its (world) target.
     * Safe to call every frame or after any layout.
     */
    sync() {
        if (this.destroyed || !this.enabled) return;
        if (Bone.mode !== "pose") {
            this.draw();
            return;
        }
        this.solve();
        this.draw();
    }

    /**
     * Which side of the root -> target line the pole is on: +1 / -1. This is the same test the solver uses to
     * pick the bend direction, and it is what gets exported as `bend`.
     */
    bendSign(): 1 | -1 {
        const r = this.getChainRootWorld();
        const cross =
            (this.targetX - r.x) * (this.poleY - r.y) -
            (this.targetY - r.y) * (this.poleX - r.x);
        return cross >= 0 ? 1 : -1;
    }

    snapshot(): IKState {
        return {
            id: this.id,
            name: this.name,
            boneAId: this.boneA.id,
            boneBId: this.boneB.id,
            targetX: this.targetX,
            targetY: this.targetY,
            poleX: this.poleX,
            poleY: this.poleY,
            enabled: this.enabled,
            targetBoneId: this.targetBone.id,
            poleBoneId: this.poleBone.id,
            autoBase: this.autoBase,
        };
    }

    /** remove the constraint and its two marker bones */
    destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        IKConstraint.group.delete(this);
        const st = useObjectsStore.getState();
        if (st.selectedIK?.ik === this) st.setSelectedIK(null);
        this.line.destroy();
        IKConstraint.all = IKConstraint.all.filter((c) => c !== this);
        this.updateLockedSet();
        const gone = [this.targetBone, this.poleBone].filter(
            (b) => b.alive && this.owns(b),
        );
        for (const b of gone) b.kill();
        if (gone.length)
            st.setObjects(st.objects.filter((o) => !gone.includes(o as Bone)));
    }

    /** after undo / redo: a marker without its IK goes away, an IK without its markers is dropped */
    static prune() {
        for (const c of [...IKConstraint.all])
            if (!c.targetBone.alive || !c.poleBone.alive) c.destroy();
        const st = useObjectsStore.getState();
        const orphans = st.objects.filter(
            (o): o is Bone =>
                o instanceof Bone &&
                o.alive &&
                !!o.ikRole &&
                !IKConstraint.all.some(
                    (c) => c.targetBone === o || c.poleBone === o,
                ),
        );
        for (const b of orphans) b.kill();
        if (orphans.length)
            st.setObjects(st.objects.filter((o) => !orphans.includes(o as Bone)));
    }

    static destroyAll() {
        [...IKConstraint.all].forEach((c) => c.destroy());
        IKConstraint.lockedBones.clear();
    }

    static refreshAll() {
        for (const c of IKConstraint.all) {
            if (Bone.mode === "pose") c.anchor();
            c.draw();
        }
    }

    /** Reset pose: the markers' pose is zero again, so they sit on their setup places; just re-solve. */
    static resetAll() {
        if (Bone.mode !== "pose") return;
        for (const c of IKConstraint.all) {
            if (c.destroyed || !c.enabled) continue;
            c.solve();
            c.draw();
        }
    }

    /** redraw only (zoom / ghost changed); never moves anything */
    static restyleAll() {
        for (const c of IKConstraint.all) c.draw();
    }

    /** Re-solve every IK after hierarchy / body movement. */
    static syncAll() {
        for (const c of IKConstraint.all) c.sync();
    }
}

export function addIKFromSelection(
    scene: Scene,
    existing?: { target?: Bone; pole?: Bone },
): IKConstraint | null {
    return IKConstraint.createFromSelection(scene, existing);
}
