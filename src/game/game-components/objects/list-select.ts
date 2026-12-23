import { Bone } from "./objetcs/Bone";
import { Rect } from "./objetcs/Rect";
import { useObjectsStore, type Obj } from "../../../store/object-store";

/** is this object part of what is selected in the editor right now (a bone of the bone selection, or a rect of the pick)? */
export function isPicked(o: Obj): boolean {
    if (o instanceof Bone) return Bone.selection.has(o);
    const sel = useObjectsStore.getState().selected;
    return Rect.group.has(o) || sel === o;
}

/** the rects currently picked: the group (outlined), or the single rect that has handles */
function pickedRects(): Rect[] {
    if (Rect.group.size > 1) return [...Rect.group];
    const sel = useObjectsStore.getState().selected;
    return sel instanceof Rect ? [sel] : [];
}

/**
 * A click on a row of the layers list, applied to the editor:
 *  - plain click: that object alone is selected
 *  - `add` (Ctrl / Cmd / Shift click): it is toggled in the selection, so several rows can be picked one by one.
 *    Bones go into the bone selection, rects into the rect group. Bones and rects are not mixed: add-clicking the
 *    other kind starts a new selection of that kind.
 * Hidden objects can't be selected (same as on the canvas).
 */
export function pickFromList(o: Obj, add: boolean) {
    if (o.hidden) return;
    const objects = useObjectsStore.getState().objects;
    const rects = () => objects.filter((x): x is Rect => x instanceof Rect);

    const bonesPicked = Bone.selection.size > 0;
    const rectsPicked = pickedRects().length > 0;
    const sameKind =
        o instanceof Bone ? !rectsPicked : !bonesPicked;

    if (!add || !sameKind) {
        if (o instanceof Bone) {
            Rect.setGroup([]);
            for (const r of rects()) r.deselect();
            o.select();
        } else {
            Bone.setSelection([]);
            Rect.setGroup([]);
            o.select();
        }
    } else if (o instanceof Bone) {
        const list = [...Bone.selection];
        if (Bone.selection.has(o)) {
            const rest = list.filter((b) => b !== o);
            const active =
                Bone.active && rest.includes(Bone.active)
                    ? Bone.active
                    : (rest[rest.length - 1] ?? null);
            Bone.setSelection(rest, active);
        } else Bone.setSelection([...list, o], o);
    } else {
        const current = pickedRects();
        const next = current.includes(o)
            ? current.filter((r) => r !== o)
            : [...current, o];
        for (const r of rects()) r.deselect();
        if (next.length > 1) Rect.setGroup(next);
        else {
            Rect.setGroup([]);
            if (next.length === 1) next[0].select();
        }
        if (!next.length) useObjectsStore.getState().setSelected(null);
    }
    // the list re-reads which rows are picked
    useObjectsStore.getState().bump();
}
