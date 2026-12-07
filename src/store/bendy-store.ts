import { create } from "zustand";
import type { Bone } from "../game/game-components/objects/objetcs/Bone";

/**
 * off      = the tool is not running
 * first    = waiting for the first point
 * second   = waiting for the second point (a preview line follows the mouse)
 * adjust   = the chain exists; change the number of segments until it feels right, then Done
 */
export type BendyPhase = "off" | "first" | "second" | "adjust";

export const MAX_SEGMENTS = 30;
const clamp = (n: number) =>
    Math.max(1, Math.min(MAX_SEGMENTS, Math.round(n) || 1));

type bendy_store_type = {
    phase: BendyPhase;
    /** how many bone segments the chain gets between the two points */
    segments: number;
    /** the chain made by this run of the tool (root first), only while adjusting */
    chain: Bone[];

    begin: () => void;
    end: () => void;
    setSegments: (n: number) => void;
    setPhase: (p: BendyPhase) => void;
    setChain: (c: Bone[]) => void;
};

export const useBendyStore = create<bendy_store_type>()((set) => ({
    phase: "off",
    segments: 4,
    chain: [],

    begin: () => set({ phase: "first", chain: [] }),
    end: () => set({ phase: "off", chain: [] }),
    setSegments: (n) => set({ segments: clamp(n) }),
    setPhase: (phase) => set({ phase }),
    setChain: (chain) => set({ chain }),
}));
