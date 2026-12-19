import { Bone } from "./objetcs/Bone";
import { IKConstraint } from "../ik";
import { flipName } from "../animation";
import type { ObjectBuilder } from "./object-builder";
import { useObjectsStore } from "../../../store/object-store";

const EPS = 0.5;

/** the root of the hierarchy a bone belongs to */
const rootOf = (b: Bone) => {
    let r = b;
    while (r.parent) r = r.parent;
    return r;
};

/** the symmetry line (world x): the setting, else the pivot of the root bone of the first picked bone */
export function symmetryAxis(picked: Bone[]): number {
    if (Bone.symmetryAxis !== null) return Bone.symmetryAxis;
    return picked.length ? rootOf(picked[0]).pivot.x : 0;
}

const byName = (name: string) =>
    [...Bone.all].find((b) => b.alive && b.name === name) ?? null;

/**
 * Blender's Symmetrize: mirror the selected bones (and everything below them) across a vertical line.
 * - names flip ("Arm L" -> "Arm R", "hand.L" -> "hand.R"); an unmarked "Arm" becomes "Arm L" / "Arm R",
 *   the one on the right of the line being "L" (as in Blender, +X is left)
 * - a mirrored bone hangs off the mirror of its parent, or off the same parent when that one is on the line
 * - attachment points and 2-bone IKs between mirrored bones are mirrored too
 * - bones that already have a partner (same flipped name, or made by an earlier Symmetrize) are skipped
 * The images stay as they are: draw / flip them yourself. Setup mode only. Returns the new bones.
 */
export function symmetrizeSelection(builder: ObjectBuilder): Bone[] {
    if (Bone.mode !== "setup") return [];
    const picked = [...Bone.selection].filter((b) => b.alive);
    if (!picked.length) return [];
    const axis = symmetryAxis(picked);
    const mx = (x: number) => 2 * axis - x;

    // the picked bones and everything below them, parents first
    const set: Bone[] = [];
    const seen = new Set<Bone>();
    const visit = (b: Bone) => {
        if (seen.has(b) || !b.alive) return;
        seen.add(b);
        set.push(b);
        b.children.forEach(visit);
    };
    picked
        .filter((b) => !picked.some((o) => o !== b && b.isDescendantOf(o)))
        .forEach(visit);

    const partner = new Map<Bone, Bone>(); // source -> its mirror (new or already existing)
    const made: Bone[] = [];
    const onLine = (b: Bone) =>
        Math.abs(b.pivot.x - axis) < EPS &&
        Math.abs(b.poll.x - axis) < EPS &&
        Math.abs(Math.cos(b.angle)) < 1e-3;

    for (const src of set) {
        // a bone lying on the line (a spine) is its own mirror
        if (onLine(src)) {
            partner.set(src, src);
            continue;
        }
        const existing =
            (src.mirror && [...Bone.all].find((b) => b.alive && b.id === src.mirror)) ||
            (flipName(src.name) ? byName(flipName(src.name)!) : null);
        if (existing && existing !== src) {
            partner.set(src, existing);
            continue;
        }
        // names
        let mirrorName = flipName(src.name);
        if (!mirrorName) {
            const right = src.pivot.x + (src.poll.x - src.pivot.x) / 2 > axis;
            const base = src.name.trim();
            src.name = `${base} ${right ? "L" : "R"}`;
            mirrorName = `${base} ${right ? "R" : "L"}`;
        }
        // geometry: the mirror image of the pivot and of the direction
        const px = mx(src.pivot.x);
        const py = src.pivot.y;
        const angle = Math.PI - src.angle;
        const sp = src.parent;
        const parent = sp ? (partner.get(sp) ?? sp) : null;
        const nb = new Bone(builder.scene, px, py, src.length, parent);
        nb.name = mirrorName;
        nb.hidden = src.hidden;
        if (src.hidden) nb.setVisible(false);
        // connected stays connected when the parent is mirrored, or when the parent's tip is on the line
        nb.connected = !!sp && src.connected && (partner.get(sp) !== sp || Math.abs(sp.poll.x - axis) < EPS);
        if (!sp) {
            nb.baseX = px;
            nb.baseY = py;
        }
        nb.angle = angle;
        nb.layout();
        if (sp && !nb.connected) nb.setPivot(px, py);
        // attachment points: the frame is mirrored, so y and the angle flip
        nb.points = src.points.map((q) => ({
            name: mirroredPointName(q.name),
            x: q.x,
            y: -q.y,
            rot: -q.rot,
        }));
        nb.mirror = src.id;
        src.mirror = nb.id;
        partner.set(src, nb);
        made.push(nb);
        nb.layout();
    }
    // whatever is on the line keeps its mirror link to itself unset

    // IKs whose two bones were both mirrored (and are not already mirrored)
    for (const c of [...IKConstraint.all]) {
        const a = partner.get(c.boneA);
        const b = partner.get(c.boneB);
        if (!a || !b || a === c.boneA || b === c.boneB) continue;
        if (!made.includes(a) && !made.includes(b)) continue;
        const prev = [...Bone.selection];
        Bone.setSelection([a, b]);
        const ik = IKConstraint.createFromSelection(builder.scene);
        if (prev.length) Bone.setSelection(prev);
        if (!ik) continue;
        ik.setName(flipName(c.name) ?? `${c.name} mirror`);
        ik.setTargetName(flipName(c.targetName) ?? `${ik.name} target`);
        ik.setPoleName(flipName(c.poleName) ?? `${ik.name} pole`);
        ik.setTargetPos(mx(c.targetX), c.targetY);
        ik.setPolePos(mx(c.poleX), c.poleY);
    }

    if (made.length) {
        Bone.setSelection([...picked, ...made]);
        Bone.onStructureChange?.();
        useObjectsStore.getState().bump();
    }
    return made;
}

function mirroredPointName(name: string) {
    const flipped = flipName(name);
    let base = flipped ?? `${name} mirror`;
    if (base === name) base = `${name} mirror`;
    // keep point names unique
    let n = base;
    let i = 2;
    const taken = (x: string) => [...Bone.all].some((b) => b.points.some((p) => p.name === x));
    while (taken(n)) n = `${base} ${i++}`;
    return n;
}
