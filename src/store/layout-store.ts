import { create } from "zustand";

/** sizes of the panels, in pixels (dragged by their edges, remembered between sessions) */
type Sizes = {
    /** right panel width */
    inspectorW: number;
    /** share of the right panel's height taken by the top half (layers), 0..1 */
    inspectorSplit: number;
    /** pose view width and distance from the top of the window */
    previewW: number;
    previewTop: number;
    /** timeline height */
    timelineH: number;
    /** width of the tool panel on the left (measured, so panels beside it never overlap it) */
    leftW: number;
};

const DEFAULTS: Sizes = {
    inspectorW: Math.round(window.innerWidth * 0.2),
    inspectorSplit: 0.5,
    previewW: Math.round((window.innerWidth * 0.8 - 152) / 2),
    previewTop: 8,
    timelineH: 250,
    leftW: 136,
};

const KEY = "skeletor-layout";
const load = (): Sizes => {
    try {
        return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
    } catch {
        return DEFAULTS;
    }
};

export const useLayoutStore = create<Sizes & { set: (v: Partial<Sizes>) => void }>()(
    (set) => ({
        ...load(),
        set: (v) =>
            set((s) => {
                const next = { ...s, ...v };
                try {
                    const { set: _s, ...sizes } = next;
                    localStorage.setItem(KEY, JSON.stringify(sizes));
                } catch {
                    /* no storage: sizes just aren't remembered */
                }
                return next;
            }),
    }),
);

export const clamp = (v: number, lo: number, hi: number) =>
    Math.max(lo, Math.min(hi, v));
