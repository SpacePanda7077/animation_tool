import { create } from "zustand";
import type { Mesh } from "../game/game-components/objects/objetcs/Mesh";

/** the mesh whose vertices are being edited on the canvas (null = not editing) */
type mesh_edit_store_type = {
    target: Mesh | null;
    begin: (mesh: Mesh) => void;
    end: () => void;
};

export const useMeshEditStore = create<mesh_edit_store_type>()((set) => ({
    target: null,
    begin: (mesh) => set({ target: mesh }),
    end: () => set({ target: null }),
}));
