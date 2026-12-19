import { create } from "zustand";
import { Bone } from "../game/game-components/objects/objetcs/Bone";

/**
 * Adding an IK the way Blender does it: pick the two bones of the chain, press IK, then click the bone the chain
 * should reach (target) and, if you like, a bone for the knee / elbow to bend toward (pole).
 */
type PickState = {
    active: boolean;
    upper: Bone | null;
    lower: Bone | null;
    target: Bone | null;
    pole: Bone | null;
    /** the slot the next click on a bone fills */
    slot: "target" | "pole";
    /** short message under the panel (why a click was refused) */
    hint: string;
    start: (upper: Bone, lower: Bone) => void;
    setSlot: (s: "target" | "pole") => void;
    /** a bone was clicked in the viewport */
    pick: (b: Bone) => void;
    clear: (s: "target" | "pole") => void;
    cancel: () => void;
    /** the IK button was pressed without a usable selection */
    fail: (msg: string) => void;
};

/** set by the scene: makes the IK from the chosen bones */
export const ikPickHooks: { confirm: (() => void) | null } = { confirm: null };

const isBelow = (b: Bone, root: Bone) => b === root || b.isDescendantOf(root);

export const useIkPickStore = create<PickState>((set, get) => ({
    active: false,
    upper: null,
    lower: null,
    target: null,
    pole: null,
    slot: "target",
    hint: "",
    start: (upper, lower) => {
        set({ active: true, upper, lower, target: null, pole: null, slot: "target", hint: "" });
        Bone.pickHandler = (b) => get().pick(b);
    },
    setSlot: (slot) => set({ slot, hint: "" }),
    pick: (b) => {
        const s = get();
        if (!s.active || !s.upper) return;
        if (b.ikRole) return set({ hint: "That is an IK marker of another IK. Pick a normal bone." });
        if (isBelow(b, s.upper))
            return set({ hint: "The target can't be one of the chain's own bones (or a child of them)." });
        if (s.slot === "target") {
            if (b === s.pole) return set({ hint: "That bone is already the pole." });
            set({ target: b, slot: "pole", hint: "" });
        } else {
            if (b === s.target) return set({ hint: "That bone is already the target." });
            set({ pole: b, hint: "" });
        }
    },
    fail: (hint) => set({ active: true, upper: null, lower: null, target: null, pole: null, hint }),
    clear: (slot) => set(slot === "target" ? { target: null, slot: "target" } : { pole: null }),
    cancel: () => {
        Bone.pickHandler = null;
        set({ active: false, upper: null, lower: null, target: null, pole: null, hint: "" });
    },
}));

export function confirmIkPick() {
    ikPickHooks.confirm?.();
}
