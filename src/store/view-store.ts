import { create } from "zustand";

/** how the editor window is laid out (not part of the project, not undone) */
type view_store_type = {
    /** a live pose-mode preview beside the editor */
    split: boolean;
    /** which tab the right panel shows */
    tab: "inspector" | "mesh";
    /** the timeline is folded to its header (the split view then takes the space) */
    timelineCollapsed: boolean;
    setTimelineCollapsed: (v: boolean) => void;
    toggleSplit: () => void;
    setTab: (tab: "inspector" | "mesh") => void;
};

export const useViewStore = create<view_store_type>()((set) => ({
    split: false,
    tab: "inspector",
    timelineCollapsed: false,
    setTimelineCollapsed: (timelineCollapsed) => set({ timelineCollapsed }),
    toggleSplit: () => set((s) => ({ split: !s.split })),
    setTab: (tab) => set({ tab }),
}));
