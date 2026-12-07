import type { Scene } from "phaser";
import { Bone } from "./objects/objetcs/Bone";
import { Mesh } from "./objects/objetcs/Mesh";
import { deleteObject } from "./objects/delete";
import { IKConstraint } from "./ik";
import { Rect } from "./objects/objetcs/Rect";

/**
 * Can this chain be rebuilt with another number of segments without losing anything?
 * Not when bones hang off it (other than the chain itself), when something other than a mesh is attached to it,
 * or when an IK uses one of its bones: those would be lost / broken by the rebuild.
 */
export function canResegment(chain: Bone[]): boolean {
    if (chain.length === 0 || Bone.mode !== "setup") return false;
    const set = new Set(chain);
    for (const b of chain) {
        if (b.children.some((c) => c.alive && !set.has(c))) return false;
        if (b.attachments.some((a) => a instanceof Rect && !(a instanceof Mesh)))
            return false;
    }
    return !IKConstraint.all.some(
        (c) => set.has(c.boneA) || set.has(c.boneB),
    );
}

/**
 * Replace a chain by a straight one with `count` segments between the same two end points
 * (the first bone's pivot and the last bone's tip). Meshes that were bound to the old chain are bound to the
 * new one. Returns the new bones (root first), or the old ones when nothing could be done.
 */
export function resegmentChain(
    scene: Scene,
    chain: Bone[],
    count: number,
): Bone[] {
    const live = chain.filter((b) => b.alive);
    if (live.length === 0 || !canResegment(live)) return live;
    const n = Math.max(1, Math.round(count));
    if (n === live.length) return live;

    const first = live[0];
    const last = live[live.length - 1];
    const ax = first.pivot.x;
    const ay = first.pivot.y;
    const bx = last.poll.x;
    const by = last.poll.y;
    const parent = first.parent; // an offset parent (a connected one would be part of the chain)
    const label = first.name.replace(/\.1$/, "");
    const meshes = [...Mesh.all].filter((m) => m.alive && m.usesAnyBone(live));

    deleteObject(first); // the whole chain: nothing else hangs off it (see canResegment)
    const bones = Bone.createChain(scene, ax, ay, bx, by, n, label);
    if (bones.length === 0) return live;
    if (parent && parent.alive) bones[0].parentTo(parent);
    for (const m of meshes) m.bindToChain(bones);
    Bone.setSelection([bones[0]]);
    return bones;
}
