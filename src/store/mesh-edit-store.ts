import { create } from "zustand";
import type { Mesh } from "../game/game-components/objects/objetcs/Mesh";
import { Bone } from "../game/game-components/objects/objetcs/Bone";

/** Spine-style tools. modify / create / delete / new shape the mesh; bind / paint work on bones and weights */
export type MeshTool =
    | "modify"
    | "create"
    | "delete"
    | "new"
    | "bind"
    | "paint"
    /** pose mode only: leave the mesh alone and move bones */
    | "pose";

type P = { x: number; y: number };

/** the mesh that is being edited on the canvas (null = not editing) */
type mesh_edit_store_type = {
    target: Mesh | null;
    tool: MeshTool;
    /** "new": the outline being drawn, in the mesh's unit space */
    draft: P[];
    /** how many points are generated inside the outline (0 = none) */
    detail: number;
    perBone: number;
    showTriangles: boolean;
    /** size of the vertex dots (1 = normal) */
    dotSize: number;
    /** "paint": the bone being painted, brush size (screen pixels) and strength */
    brushBone: Bone | null;
    brushSize: number;
    brushStrength: number;
    notice: string | null;

    begin: (mesh: Mesh) => void;
    end: () => void;
    setTool: (tool: MeshTool) => void;
    set: (
        v: Partial<
            Pick<
                mesh_edit_store_type,
                | "draft"
                | "detail"
                | "perBone"
                | "showTriangles"
                | "dotSize"
                | "brushBone"
                | "brushSize"
                | "brushStrength"
                | "notice"
            >
        >,
    ) => void;
    /** close the drawn outline: the mesh is generated inside it */
    finishOutline: () => void;
    generate: () => void;
    trace: () => void;
    reset: () => void;
    toggleBone: (bone: Bone) => void;
    /** cut the mesh across the bound bones (the bendy-bone slices) */
    cut: () => void;
};

const summary = (m: Mesh) =>
    `${m.vertices.length} vertices, ${m.indices.length / 3} triangles.`;

export const useMeshEditStore = create<mesh_edit_store_type>()((set, get) => ({
    target: null,
    tool: "modify",
    draft: [],
    detail: 1,
    perBone: 4,
    showTriangles: true,
    dotSize: 1,
    brushBone: null,
    brushSize: 30,
    brushStrength: 0.15,
    notice: null,

    begin: (mesh) => {
        // a mesh nobody has shaped yet starts with drawing its outline (that needs setup mode)
        const fresh =
            mesh.outline.length === 0 &&
            !mesh.hasWeights &&
            Bone.mode === "setup";
        mesh.inSetup(() => mesh.ensureHull());
        set({
            target: mesh,
            tool: fresh ? "new" : "modify",
            draft: [],
            brushBone: mesh.boundBones()[0] ?? null,
            notice: null,
        });
    },
    end: () => set({ target: null, draft: [], notice: null }),
    setTool: (tool) => {
        const { target, brushBone } = get();
        const bones = target?.boundBones() ?? [];
        set({
            tool,
            draft: [],
            notice: null,
            brushBone:
                brushBone && bones.includes(brushBone)
                    ? brushBone
                    : (bones[0] ?? null),
        });
    },
    set: (v) => set(v),

    finishOutline: () => {
        const { target, draft, detail } = get();
        if (!target) return;
        const problem = target.inSetup(() => target.setOutline(draft, detail));
        if (problem) set({ notice: problem });
        else set({ draft: [], tool: "modify", notice: summary(target) });
    },
    generate: () => {
        const { target, detail } = get();
        if (!target) return;
        target.inSetup(() => target.generate(detail));
        set({ notice: summary(target) });
    },
    trace: () => {
        const { target, detail } = get();
        if (!target) return;
        const problem = target.inSetup(() => target.trace(detail));
        set({ draft: [], tool: "modify", notice: problem ?? summary(target) });
    },
    reset: () => {
        const { target } = get();
        if (!target) return;
        target.inSetup(() => target.reset());
        set({ draft: [], tool: "modify", notice: summary(target) });
    },
    toggleBone: (bone) => {
        const { target, brushBone } = get();
        if (!target) return;
        if (target.boundBones().includes(bone)) {
            target.inSetup(() => target.unbindBone(bone));
            set({
                brushBone:
                    brushBone === bone
                        ? (target.boundBones()[0] ?? null)
                        : brushBone,
                notice: `Unbound ${bone.name}.`,
            });
        } else {
            target.inSetup(() => target.bindBone(bone));
            set({ brushBone: bone, notice: `Bound ${bone.name}.` });
        }
    },
    cut: () => {
        const { target, perBone } = get();
        if (!target) return;
        const outline = target.drawn.length
            ? target.drawn
            : target.hullPoints();
        const problem = target.inSetup(() =>
            target.generateSegments(outline, target.boundBones(), perBone),
        );
        set({ notice: problem ?? summary(target) });
    },
}));
