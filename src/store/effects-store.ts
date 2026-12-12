import { create } from "zustand";
import {
    makeEffect,
    normalizeEffect,
    type EffectDef,
} from "../effects/effect";

/** the particle effects of the project (saved with it; not part of undo) */
type EffectsStore = {
    effects: EffectDef[];
    selectedId: string | null;
    /** the designer window is open */
    open: boolean;
    setOpen: (v: boolean) => void;
    select: (id: string | null) => void;
    add: (preset: string) => EffectDef;
    update: (id: string, patch: Partial<Omit<EffectDef, "id">>) => void;
    remove: (id: string) => void;
    duplicate: (id: string) => void;
    /** replace everything (loading a project) */
    load: (list: Partial<EffectDef>[] | undefined) => void;
};

let counter = 1;
const newId = () => `fx-${Date.now().toString(36)}-${counter++}`;

const freeName = (list: EffectDef[], base: string, skip?: string) => {
    const used = new Set(list.filter((e) => e.id !== skip).map((e) => e.name));
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base} ${i}`;
    return name;
};

export const useEffectsStore = create<EffectsStore>()((set, get) => ({
    effects: [],
    selectedId: null,
    open: false,
    setOpen: (open) => set({ open }),
    select: (selectedId) => set({ selectedId }),
    add: (preset) => {
        const list = get().effects;
        const label = preset === "blank" ? "effect" : preset;
        const e = makeEffect(preset, freeName(list, label), newId());
        set({ effects: [...list, e], selectedId: e.id });
        return e;
    },
    update: (id, patch) =>
        set((s) => ({
            effects: s.effects.map((e) => {
                if (e.id !== id) return e;
                const next = { ...e, ...patch };
                // names stay unique and never empty
                if ("name" in patch) {
                    const n = (patch.name ?? "").trim();
                    next.name = n ? freeName(s.effects, n, id) : e.name;
                }
                return next;
            }),
        })),
    remove: (id) =>
        set((s) => {
            const effects = s.effects.filter((e) => e.id !== id);
            return {
                effects,
                selectedId:
                    s.selectedId === id
                        ? (effects[effects.length - 1]?.id ?? null)
                        : s.selectedId,
            };
        }),
    duplicate: (id) =>
        set((s) => {
            const src = s.effects.find((e) => e.id === id);
            if (!src) return s;
            const copy = {
                ...src,
                id: newId(),
                name: freeName(s.effects, `${src.name} copy`),
            };
            return { effects: [...s.effects, copy], selectedId: copy.id };
        }),
    load: (list) => {
        const effects = (list ?? []).map((e, i) => normalizeEffect(e, `fx-load-${i}`));
        set({ effects, selectedId: effects[0]?.id ?? null });
    },
}));
