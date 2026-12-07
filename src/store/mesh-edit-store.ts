import { create } from "zustand";
import type {
    Mesh,
    PaintMode,
} from "../game/game-components/objects/objetcs/Mesh";

export type MeshTool =
    | "outline"
    | "quads"
    | "vertices"
    | "weights"
    | "bend";

/** the mesh that is being edited on the canvas, and the settings of the tools */
type mesh_edit_store_type = {
    /** null = not editing a mesh */
    target: Mesh | null;
    tool: MeshTool;
    /** brush radius, in screen pixels (it keeps its size when you zoom) */
    brush: number;
    /** how much one dab changes a weight, 0..1 */
    strength: number;
    paint: PaintMode;
    /** Generate: roughly how many vertices fit across the longest side of the picture (bigger = finer mesh) */
    detail: number;
    /** a short message for the panel (e.g. why an outline point was refused), null = nothing to say */
    notice: string | null;
    /** bend tool: the zone being edited (the id of its lower bone) */
    zone: string | null;
    /** quads tool: make the face as soon as the fourth point is placed */
    autoQuad: boolean;

    begin: (mesh: Mesh, tool: MeshTool) => void;
    end: () => void;
    setTool: (tool: MeshTool) => void;
    setBrush: (px: number) => void;
    setStrength: (s: number) => void;
    setPaint: (p: PaintMode) => void;
    setDetail: (n: number) => void;
    setNotice: (text: string | null) => void;
    setZone: (child: string | null) => void;
    setAutoQuad: (on: boolean) => void;
};

export const useMeshEditStore = create<mesh_edit_store_type>()((set) => ({
    target: null,
    tool: "weights",
    brush: 40,
    strength: 0.15,
    paint: "add",
    detail: 10,
    notice: null,
    zone: null,
    autoQuad: true,

    begin: (mesh, tool) =>
        set({ target: mesh, tool, notice: null, zone: null }),
    end: () => set({ target: null, notice: null }),
    setTool: (tool) => set({ tool, notice: null }),
    setBrush: (px) => set({ brush: Math.max(5, Math.min(300, px)) }),
    setStrength: (s) => set({ strength: Math.max(0.01, Math.min(1, s)) }),
    setPaint: (paint) => set({ paint }),
    setDetail: (n) => set({ detail: Math.max(2, Math.min(40, Math.round(n))) }),
    setNotice: (notice) => set({ notice }),
    setZone: (zone) => set({ zone }),
    setAutoQuad: (autoQuad) => set({ autoQuad }),
}));
