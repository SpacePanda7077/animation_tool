import { create } from "zustand";
import type { Mesh } from "../game/game-components/objects/objetcs/Mesh";
import type { Bone } from "../game/game-components/objects/objetcs/Bone";

/** outline = draw the shape, bones = pick the bones, vertices = fine tune */
export type MeshTool = "outline" | "bones" | "vertices";

/** the mesh that is being edited on the canvas (null = not editing) */
type mesh_edit_store_type = {
    target: Mesh | null;
    tool: MeshTool;
    /** the drawn outline, in the mesh's unit space */
    draft: { x: number; y: number }[];
    closed: boolean;
    /** the bones picked for the segments */
    bones: Bone[];
    perBone: number;
    notice: string | null;

    begin: (mesh: Mesh, tool?: MeshTool) => void;
    end: () => void;
    setTool: (tool: MeshTool) => void;
    setDraft: (draft: { x: number; y: number }[], closed?: boolean) => void;
    toggleBone: (bone: Bone) => void;
    setPerBone: (n: number) => void;
    generate: () => void;
};

export const useMeshEditStore = create<mesh_edit_store_type>()((set, get) => ({
    target: null,
    tool: "vertices",
    draft: [],
    closed: false,
    bones: [],
    perBone: 4,
    notice: null,

    begin: (mesh, tool = "vertices") =>
        set({
            target: mesh,
            tool,
            draft: mesh.drawn.map((p) => ({ ...p })),
            closed: mesh.drawn.length >= 3,
            bones: [],
            notice: null,
        }),
    end: () => set({ target: null, notice: null }),
    setTool: (tool) => set({ tool, notice: null }),
    setDraft: (draft, closed = false) => set({ draft, closed, notice: null }),
    toggleBone: (bone) =>
        set((s) => ({
            bones: s.bones.includes(bone)
                ? s.bones.filter((b) => b !== bone)
                : [...s.bones, bone],
            notice: null,
        })),
    setPerBone: (n) =>
        set({ perBone: Math.max(1, Math.min(12, Math.round(n) || 1)) }),
    generate: () => {
        const { target, draft, closed, bones, perBone } = get();
        if (!target) return;
        const problem = closed
            ? target.generateSegments(draft, bones, perBone)
            : "Close the outline first (click the first point or press Enter).";
        set({
            notice:
                problem ??
                `Done: ${target.vertices.length} vertices. Click Done, then try it in pose mode.`,
        });
    },
}));
