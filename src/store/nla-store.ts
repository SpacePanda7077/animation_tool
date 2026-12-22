import { create } from "zustand";
import {
    animation,
    animHooks,
    useAnimationStore,
    type AnimData,
} from "../game/game-components/animation";
import {
    bakeSequence,
    evaluate,
    localFrame,
    sequenceEnd,
    stripEnd,
    stripLength,
    type Sequence,
    type Strip,
    type NlaTrack,
} from "../game/game-components/nla";
import { useObjectsStore } from "./object-store";
import { Bone } from "../game/game-components/objects/objetcs/Bone";
import {
    actorAt,
    type ActorKey,
    type BgLayer,
    type Camera,
    type CamKey,
    DEFAULT_FOLLOW,
    type CamFollow,
    type BoneKey,
    type CastMember,
} from "../game/game-components/nla";
import { castFrame, packOf } from "../game/game-components/cast";
import type { ExportData } from "../export/format";

/** ids of the root bones (the character's own move is added to them). The IK target / pole markers are root bones too: they are world points and travel with the character. */
export function rootIds(): string[] {
    return useObjectsStore
        .getState()
        .objects.filter((o): o is Bone => o instanceof Bone && o.alive && !o.parent)
        .map((b) => b.id);
}

const bakedCache = new WeakMap<Sequence, { sig: unknown[]; data: AnimData }>();
/** the sequence as an ordinary animation, kept until the sequence or any animation changes */
export function bakedOf(q: Sequence): AnimData {
    const st = useAnimationStore.getState();
    const roots = rootIds();
    const sig = [st.animations, st.tracks, st.events, st.fx, st.currentName, st.end, st.fps, roots.join()];
    const hit = bakedCache.get(q);
    if (hit && hit.sig.every((v, i) => v === sig[i])) return hit.data;
    const data = bakeSequence(q, liveAnimations(), animation.kindOf, roots);
    bakedCache.set(q, { sig, data });
    return data;
}

/** every animation, the open one from its working fields (cheap: nothing is copied) */
export function liveAnimations(): Record<string, AnimData> {
    const st = useAnimationStore.getState();
    return {
        ...st.animations,
        [st.currentName]: {
            fps: st.fps,
            end: st.end,
            loop: st.loop,
            tracks: st.tracks,
            events: st.events,
            fx: st.fx,
        },
    };
}

type NlaStore = {
    sequences: Sequence[];
    selectedId: string | null;
    selectedStrip: string | null;
    selectedTrack: string | null;
    /** the selected key of the character / camera rows */
    selectedKey: { lane: "actor" | "camera" | "bone"; id: string } | null;
    /** the bone (of the selected imported character) whose override the bone row and the bone tool work on */
    selectedBone: string | null;
    selectBone: (name: string | null) => void;
    /** key a bone override at a frame; fields not given start from the bone's pose at that frame (animation included) */
    setBoneKey: (frame: number, bone: string, patch: Partial<Pick<BoneKey, "rot" | "x" | "y" | "mix" | "interp">>) => void;
    /** remove every override key of a bone */
    clearBone: (bone: string) => void;
    /** which character the "Character" row, the camera view's character tool and + track act on: a cast id, null = this project's own */
    selectedActor: string | null;
    selectActor: (id: string | null) => void;
    /** put an imported character (its pack) into the selected sequence */
    addCast: (name: string, pack: ExportData, source: string) => string | null;
    removeCast: (id: string) => void;
    updateCast: (id: string, patch: Partial<Pick<CastMember, "name" | "hidden">>) => void;
    moveCast: (id: string, dir: -1 | 1) => void;
    /** the camera view's tool and axis lock */
    tool: "character" | "camera" | "bone";
    axis: "free" | "x" | "y";
    setTool: (t: "character" | "camera" | "bone") => void;
    setAxis: (a: "free" | "x" | "y") => void;
    setFollow: (patch: Partial<CamFollow>) => void;
    open: boolean;
    frame: number;
    playing: boolean;
    setOpen: (v: boolean) => void;
    select: (id: string | null) => void;
    selectStrip: (id: string | null) => void;
    selectTrack: (id: string | null) => void;
    add: () => void;
    remove: (id: string) => void;
    duplicate: (id: string) => void;
    update: (id: string, patch: Partial<Omit<Sequence, "id" | "tracks">>) => void;
    addTrack: (cast?: string | null) => void;
    removeTrack: (trackId: string) => void;
    updateTrack: (trackId: string, patch: Partial<Omit<NlaTrack, "id" | "strips">>) => void;
    moveTrack: (trackId: string, dir: -1 | 1) => void;
    addStrip: (anim: string) => void;
    updateStrip: (id: string, patch: Partial<Omit<Strip, "id">>) => void;
    /** move / resize a strip; refuses (returns false) when it would overlap a strip on that track */
    placeStrip: (id: string, trackId: string, patch: Partial<Strip>) => boolean;
    removeStrip: (id: string) => void;
    duplicateStrip: (id: string) => void;
    selectKey: (k: NlaStore["selectedKey"]) => void;
    /** the copied keys: character move keys, camera keys and bone override keys (`bone` = which bone, for bone keys) */
    keyClip: { lane: "actor" | "camera" | "bone"; bone?: string; key: ActorKey | CamKey | BoneKey }[] | null;
    /** copy the selected key */
    copyKey: () => void;
    /** copy every key of the selected character (its moves and all its bone overrides) and the camera's, or just those from `from` to `to` frames */
    copyAllKeys: (range?: { from: number; to: number }) => void;
    /** paste the copied keys with the first one on the playhead frame (moves go to the selected character, bone keys to the bone of the same name, or the selected bone for a single key) */
    pasteKey: () => void;
    /** set values of the character's key on `frame` (made from the current motion when there is none) */
    setActor: (frame: number, patch: Partial<Omit<ActorKey, "id" | "frame">>) => void;
    setCamera: (frame: number, patch: Partial<Omit<CamKey, "id" | "frame">>, base: Camera) => void;
    updateKey: (lane: "actor" | "camera" | "bone", id: string, patch: Partial<Omit<ActorKey & CamKey & BoneKey, "id">>) => void;
    removeKey: (lane: "actor" | "camera" | "bone", id: string) => void;
    addLayer: (name: string, src: string) => void;
    updateLayer: (id: string, patch: Partial<Omit<BgLayer, "id">>) => void;
    removeLayer: (id: string) => void;
    moveLayer: (id: string, dir: -1 | 1) => void;
    splitStrip: () => void;
    setFrame: (f: number) => void;
    undo: () => void;
    redo: () => void;
    undoN: number;
    redoN: number;
    play: () => void;
    stop: () => void;
    bake: () => string | null;
    load: (list: Partial<Sequence>[] | undefined) => void;
};

let counter = 1;
const newId = (p: string) => `${p}-${Date.now().toString(36)}-${counter++}`;

const newTrack = (name: string): NlaTrack => ({ id: newId("nt"), name, mute: false, strips: [] });

export const newSequence = (name: string): Sequence => ({
    id: newId("seq"),
    name,
    fps: 24,
    loop: true,
    tracks: [newTrack("Track 2"), newTrack("Track 1")],
    actor: [],
    camera: [],
    follow: { ...DEFAULT_FOLLOW },
    bg: { color: "#2b3a4a", layers: [] },
    width: 1280,
    height: 720,
});

const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);

const normalizeMoves = (list: ActorKey[] | undefined): ActorKey[] =>
    (list ?? []).map((k) => ({
        id: k.id ?? newId("ak"),
        frame: num(k.frame, 0),
        x: num(k.x, 0),
        y: num(k.y, 0),
        rot: num(k.rot, 0),
        scale: Math.max(0.05, num(k.scale, 1)),
        flip: !!k.flip,
        interp: k.interp ?? "linear",
    }));

/** make strips of loaded / older data complete and sane */
export function normalizeSequence(raw: Partial<Sequence>, i: number): Sequence {
    const tracks = (raw.tracks ?? []).map((t, ti) => ({
        id: t.id ?? newId("nt"),
        name: t.name ?? `Track ${ti + 1}`,
        mute: !!t.mute,
        ...(typeof t.cast === "string" ? { cast: t.cast } : {}),
        strips: (t.strips ?? []).map((s) => ({
            id: s.id ?? newId("st"),
            anim: String(s.anim ?? ""),
            start: num(s.start, 0),
            inF: num(s.inF, 0),
            outF: Math.max(num(s.inF, 0) + 1, num(s.outF, 1)),
            speed: Math.max(0.05, num(s.speed, 1)),
            repeat: Math.max(0.05, num(s.repeat, 1)),
            reverse: !!s.reverse,
            blend: s.blend === "add" ? ("add" as const) : ("replace" as const),
            influence: Math.min(1, Math.max(0, num(s.influence, 1))),
            fadeIn: Math.max(0, num(s.fadeIn, 0)),
            fadeOut: Math.max(0, num(s.fadeOut, 0)),
            mute: !!s.mute,
        })),
    }));
    return {
        id: raw.id ?? newId("seq"),
        name: raw.name || `sequence ${i + 1}`,
        fps: Math.min(240, Math.max(1, Math.round(num(raw.fps, 24)))),
        loop: raw.loop !== false,
        tracks: tracks.length ? tracks : [newTrack("Track 1")],
        actor: normalizeMoves(raw.actor),
        ...(raw.cast?.length
            ? {
                  cast: raw.cast
                      .filter((c) => c && c.pack)
                      .map((c, ci) => ({
                          id: c.id ?? newId("cast"),
                          name: c.name || `character ${ci + 1}`,
                          pack: c.pack,
                          move: normalizeMoves(c.move),
                          ...(c.bones && Object.keys(c.bones).length
                              ? {
                                    bones: Object.fromEntries(
                                        Object.entries(c.bones)
                                            .filter(([, l]) => Array.isArray(l) && l.length)
                                            .map(([n, l]) => [
                                                n,
                                                l
                                                    .map((k) => ({
                                                        id: k.id ?? newId("bk"),
                                                        frame: num(k.frame, 0),
                                                        rot: num(k.rot, 0),
                                                        x: num(k.x, 0),
                                                        y: num(k.y, 0),
                                                        mix: Math.min(1, Math.max(0, num(k.mix, 1))),
                                                        interp: k.interp ?? "linear",
                                                    }))
                                                    .sort((a, b) => a.frame - b.frame),
                                            ]),
                                    ),
                                }
                              : {}),
                          hidden: !!c.hidden,
                          source: c.source ?? "",
                      })),
              }
            : {}),
        camera: (raw.camera ?? []).map((k) => ({
            id: k.id ?? newId("ck"),
            frame: num(k.frame, 0),
            x: num(k.x, 0),
            y: num(k.y, 0),
            zoom: Math.max(0.05, num(k.zoom, 1)),
            rot: num(k.rot, 0),
            interp: k.interp ?? "linear",
        })),
        follow: {
            on: !!raw.follow?.on,
            target: raw.follow?.target ?? "",
            smooth: Math.max(0, num(raw.follow?.smooth, 0)),
            offX: num(raw.follow?.offX, 0),
            offY: num(raw.follow?.offY, 0),
            followX: raw.follow?.followX !== false,
            followY: raw.follow?.followY !== false,
        },
        bg: {
            color: raw.bg?.color ?? "#2b3a4a",
            layers: (raw.bg?.layers ?? []).map((l) => ({
                id: l.id ?? newId("bg"),
                name: l.name ?? "layer",
                src: l.src ?? "",
                x: num(l.x, 0),
                y: num(l.y, 0),
                scale: num(l.scale, 1),
                parallax: num(l.parallax, 1),
                tileX: !!l.tileX,
                hidden: !!l.hidden,
            })),
        },
        width: Math.min(4096, Math.max(16, Math.round(num(raw.width, 1280)))),
        height: Math.min(4096, Math.max(16, Math.round(num(raw.height, 720)))),
    };
}

/** the move keys of a character (null = this project's own) */
const moveList = (q: Sequence, actor: string | null): ActorKey[] =>
    actor ? ((q.cast ?? []).find((c) => c.id === actor)?.move ?? []) : q.actor;
const withMove = (q: Sequence, actor: string | null, fn: (l: ActorKey[]) => ActorKey[]): Sequence =>
    actor
        ? { ...q, cast: (q.cast ?? []).map((c) => (c.id === actor ? { ...c, move: fn(c.move) } : c)) }
        : { ...q, actor: fn(q.actor) };

const freeName = (list: Sequence[], base: string, skip?: string) => {
    const used = new Set(list.filter((s) => s.id !== skip).map((s) => s.name));
    let n = base;
    for (let i = 2; used.has(n); i++) n = `${base} ${i}`;
    return n;
};

/** first start >= `from` where a strip of `len` frames fits on the track (ignoring strip `skip`) */
function freeStart(track: NlaTrack, from: number, len: number, skip?: string) {
    let start = Math.max(0, from);
    const strips = track.strips.filter((s) => s.id !== skip).sort((a, b) => a.start - b.start);
    for (const s of strips) {
        if (s.start < start + len - 1e-6 && stripEnd(s) > start + 1e-6) start = stripEnd(s);
    }
    return start;
}

const current = (s: { sequences: Sequence[]; selectedId: string | null }) =>
    s.sequences.find((q) => q.id === s.selectedId) ?? null;

let raf = 0;
let last = 0;

// ---------- undo / redo of sequence edits ----------
// Edits are immutable, so a snapshot is just the old array. A burst of changes (a drag, typing a number) is one step.
const undoStack: Sequence[][] = [];
const redoStack: Sequence[][] = [];
let restoring = false;
let lastChange = 0;

function restore(from: Sequence[][], to: Sequence[][]) {
    const prev = from.pop();
    if (!prev) return;
    const s = useNlaStore.getState();
    s.stop();
    to.push(s.sequences);
    restoring = true;
    const stillThere = prev.some((q) => q.id === s.selectedId);
    useNlaStore.setState({
        sequences: prev,
        selectedId: stillThere ? s.selectedId : (prev[0]?.id ?? null),
        selectedStrip: null,
        selectedKey: null,
        undoN: undoStack.length,
        redoN: redoStack.length,
    });
    restoring = false;
    lastChange = 0;
    const q = prev.find((x) => x.id === useNlaStore.getState().selectedId);
    if (q) animation.applyResolved(evaluate(q, liveAnimations(), useNlaStore.getState().frame, animation.kindOf, rootIds()));
}

export const useNlaStore = create<NlaStore>()((set, get) => {
    /** change the selected sequence */
    const edit = (fn: (q: Sequence) => Sequence) =>
        set((s) => ({
            sequences: s.sequences.map((q) => (q.id === s.selectedId ? fn(q) : q)),
        }));
    const show = () => {
        const q = current(get());
        if (!q || !useObjectsStore.getState()) return;
        animation.applyResolved(evaluate(q, liveAnimations(), get().frame, animation.kindOf, rootIds()));
    };

    return {
        sequences: [],
        selectedId: null,
        selectedStrip: null,
        selectedTrack: null,
        selectedKey: null,
        selectedActor: null,
        selectActor: (selectedActor) => set({ selectedActor, selectedKey: null, selectedBone: null }),
        selectedBone: null,
        selectBone: (selectedBone) => set({ selectedBone, selectedKey: null }),
        setBoneKey: (frame, bone, patch) => {
            const q = current(get());
            const id = get().selectedActor;
            const m = id ? q?.cast?.find((c) => c.id === id) : undefined;
            if (!q || !m) return;
            const f = Math.round(frame);
            const list = m.bones?.[bone] ?? [];
            const at = list.find((k) => k.frame === f);
            // start from what the bone does right now (the animation, or an override already acting)
            const now = castFrame(m, q, f).local[bone] ?? { rotation: 0, x: 0, y: 0 };
            const next: BoneKey = {
                id: at?.id ?? newId("bk"),
                frame: f,
                rot: at?.rot ?? now.rotation,
                x: at?.x ?? now.x,
                y: at?.y ?? now.y,
                mix: at?.mix ?? 1,
                interp: at?.interp ?? "linear",
                ...patch,
            };
            edit((s) => ({
                ...s,
                cast: (s.cast ?? []).map((c) =>
                    c.id === id
                        ? {
                              ...c,
                              bones: {
                                  ...c.bones,
                                  [bone]: [...list.filter((k) => k.frame !== f), next].sort((a, b) => a.frame - b.frame),
                              },
                          }
                        : c,
                ),
            }));
            set({ selectedKey: { lane: "bone", id: next.id } });
            show();
        },
        clearBone: (bone) => {
            const id = get().selectedActor;
            edit((s) => ({
                ...s,
                cast: (s.cast ?? []).map((c) => {
                    if (c.id !== id || !c.bones) return c;
                    const { [bone]: _drop, ...rest } = c.bones;
                    return { ...c, bones: rest };
                }),
            }));
            set({ selectedKey: null });
            show();
        },
        addCast: (name, pack, source) => {
            const q = current(get());
            if (!q) return null;
            const names = new Set((q.cast ?? []).map((c) => c.name));
            let nm = name || "character";
            for (let i = 2; names.has(nm); i++) nm = `${name || "character"} ${i}`;
            const member: CastMember = { id: newId("cast"), name: nm, pack, move: [], hidden: false, source };
            const track = newTrack(`${nm} 1`);
            track.cast = member.id;
            edit((s) => ({ ...s, cast: [...(s.cast ?? []), member], tracks: [track, ...s.tracks] }));
            set({ selectedActor: member.id, selectedTrack: track.id });
            return member.id;
        },
        removeCast: (id) => {
            edit((q) => {
                const tracks = q.tracks.filter((t) => t.cast !== id);
                return {
                    ...q,
                    cast: (q.cast ?? []).filter((c) => c.id !== id),
                    tracks: tracks.length ? tracks : [newTrack("Track 1")],
                    follow: q.follow.target === `cast:${id}` ? { ...q.follow, on: false, target: "" } : q.follow,
                };
            });
            set((s) => ({
                selectedActor: s.selectedActor === id ? null : s.selectedActor,
                selectedStrip: null,
                selectedTrack: null,
                selectedKey: null,
            }));
        },
        updateCast: (id, patch) =>
            edit((q) => ({ ...q, cast: (q.cast ?? []).map((c) => (c.id === id ? { ...c, ...patch } : c)) })),
        moveCast: (id, dir) =>
            edit((q) => {
                const list = [...(q.cast ?? [])];
                const i = list.findIndex((c) => c.id === id);
                const j = i + dir;
                if (i < 0 || j < 0 || j >= list.length) return q;
                [list[i], list[j]] = [list[j], list[i]];
                return { ...q, cast: list };
            }),
        tool: "character",
        axis: "free",
        setTool: (tool) => set({ tool }),
        setAxis: (axis) => set({ axis }),
        setFollow: (patch) => edit((q) => ({ ...q, follow: { ...q.follow, ...patch } })),
        undoN: 0,
        redoN: 0,
        undo: () => restore(undoStack, redoStack),
        redo: () => restore(redoStack, undoStack),
        open: false,
        frame: 0,
        playing: false,
        setOpen: (open) => {
            if (!open) {
                get().stop();
                set({ open });
                animation.apply(); // back to the open animation's pose
                return;
            }
            if (!get().sequences.length) get().add();
            set({ open });
            show();
        },
        select: (selectedId) => {
            get().stop();
            set({ selectedId, selectedStrip: null, selectedTrack: null, selectedKey: null, selectedActor: null, selectedBone: null, frame: 0 });
            show();
        },
        selectStrip: (selectedStrip) => set({ selectedStrip }),
        selectTrack: (selectedTrack) => {
            const q = current(get());
            const t = q?.tracks.find((x) => x.id === selectedTrack);
            // picking a track picks the character it belongs to
            set(
                t
                    ? {
                          selectedTrack,
                          selectedActor: t.cast ?? null,
                          selectedKey: null,
                          selectedBone: (t.cast ?? null) === get().selectedActor ? get().selectedBone : null,
                      }
                    : { selectedTrack },
            );
        },
        add: () => {
            const q = newSequence(freeName(get().sequences, "sequence"));
            set((s) => ({ sequences: [...s.sequences, q] }));
            get().select(q.id);
        },
        remove: (id) => {
            get().stop();
            const sequences = get().sequences.filter((q) => q.id !== id);
            set({ sequences, selectedId: sequences[sequences.length - 1]?.id ?? null, selectedStrip: null });
            show();
        },
        duplicate: (id) => {
            const src = get().sequences.find((q) => q.id === id);
            if (!src) return;
            const copy = normalizeSequence(JSON.parse(JSON.stringify(src)), 0);
            copy.id = newId("seq");
            copy.name = freeName(get().sequences, `${src.name} copy`);
            copy.tracks.forEach((t) => {
                t.id = newId("nt");
                t.strips.forEach((s) => (s.id = newId("st")));
            });
            set((s) => ({ sequences: [...s.sequences, copy] }));
            get().select(copy.id);
        },
        update: (id, patch) =>
            set((s) => ({
                sequences: s.sequences.map((q) => {
                    if (q.id !== id) return q;
                    const next = { ...q, ...patch };
                    if (patch.name !== undefined) {
                        const n = patch.name.trim();
                        next.name = n ? freeName(s.sequences, n, id) : q.name;
                    }
                    if (patch.fps !== undefined) next.fps = Math.min(240, Math.max(1, Math.round(patch.fps)));
                    return next;
                }),
            })),
        addTrack: (cast) =>
            edit((q) => {
                const t = newTrack(`Track ${q.tracks.length + 1}`);
                if (cast) t.cast = cast;
                return { ...q, tracks: [t, ...q.tracks] };
            }),
        removeTrack: (trackId) => {
            edit((q) => (q.tracks.length <= 1 ? q : { ...q, tracks: q.tracks.filter((t) => t.id !== trackId) }));
            show();
        },
        updateTrack: (trackId, patch) => {
            edit((q) => ({ ...q, tracks: q.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t)) }));
            show();
        },
        moveTrack: (trackId, dir) => {
            edit((q) => {
                const i = q.tracks.findIndex((t) => t.id === trackId);
                const j = i + dir;
                if (i < 0 || j < 0 || j >= q.tracks.length) return q;
                const tracks = [...q.tracks];
                [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
                return { ...q, tracks };
            });
            show();
        },
        addStrip: (anim) => {
            const st = get();
            const q = current(st);
            if (!q) return;
            const track =
                q.tracks.find((t) => t.id === st.selectedTrack) ??
                q.tracks.find((t) => (t.cast ?? null) === st.selectedActor) ??
                q.tracks[q.tracks.length - 1];
            const member = track.cast ? q.cast?.find((c) => c.id === track.cast) : undefined;
            // an empty strip ("") plays nothing: it just holds the setup pose (and carries bone overrides, effects...) for a while
            const data = anim === "" ? { end: 24 } : member ? packOf(member).animations?.[anim] : liveAnimations()[anim];
            if (!data) return;
            const strip: Strip = {
                id: newId("st"),
                anim,
                start: 0,
                inF: 0,
                outF: Math.max(1, data.end),
                speed: 1,
                repeat: 1,
                reverse: false,
                blend: "replace",
                influence: 1,
                fadeIn: 0,
                fadeOut: 0,
                mute: false,
            };
            strip.start = freeStart(track, Math.round(st.frame), stripLength(strip));
            edit((s) => ({
                ...s,
                tracks: s.tracks.map((t) => (t.id === track.id ? { ...t, strips: [...t.strips, strip] } : t)),
            }));
            set({ selectedStrip: strip.id, selectedTrack: track.id });
            show();
        },
        updateStrip: (id, patch) => {
            const q = current(get());
            if (!q) return;
            const track = q.tracks.find((t) => t.strips.some((s) => s.id === id));
            if (!track) return;
            get().placeStrip(id, track.id, patch);
        },
        placeStrip: (id, trackId, patch) => {
            const q = current(get());
            if (!q) return false;
            const from = q.tracks.find((t) => t.strips.some((s) => s.id === id));
            const to = q.tracks.find((t) => t.id === trackId);
            const old = from?.strips.find((s) => s.id === id);
            if (!from || !to || !old) return false;
            // a strip plays its own character's animations: it stays on that character's tracks
            if (from.cast !== to.cast) return false;
            const next: Strip = { ...old, ...patch };
            next.start = Math.max(0, next.start);
            next.outF = Math.max(next.inF + 1, next.outF);
            next.speed = Math.max(0.05, next.speed);
            next.repeat = Math.max(0.05, next.repeat);
            next.influence = Math.min(1, Math.max(0, next.influence));
            const len = stripLength(next);
            const clash = to.strips.some(
                (s) => s.id !== id && s.start < next.start + len - 1e-6 && stripEnd(s) > next.start + 1e-6,
            );
            if (clash) return false;
            edit((s) => ({
                ...s,
                tracks: s.tracks.map((t) => {
                    const rest = t.strips.filter((x) => x.id !== id);
                    return t.id === trackId ? { ...t, strips: [...rest, next] } : { ...t, strips: rest };
                }),
            }));
            show();
            return true;
        },
        removeStrip: (id) => {
            edit((q) => ({ ...q, tracks: q.tracks.map((t) => ({ ...t, strips: t.strips.filter((s) => s.id !== id) })) }));
            set((s) => (s.selectedStrip === id ? { selectedStrip: null } : s));
            show();
        },
        duplicateStrip: (id) => {
            const q = current(get());
            const track = q?.tracks.find((t) => t.strips.some((s) => s.id === id));
            const src = track?.strips.find((s) => s.id === id);
            if (!q || !track || !src) return;
            const copy: Strip = { ...src, id: newId("st") };
            // right after the original, or the first free place after it on the track
            copy.start = freeStart(track, stripEnd(src), stripLength(src));
            edit((s) => ({
                ...s,
                tracks: s.tracks.map((t) => (t.id === track.id ? { ...t, strips: [...t.strips, copy] } : t)),
            }));
            set({ selectedStrip: copy.id });
            show();
        },
        selectKey: (selectedKey) => set({ selectedKey }),
        keyClip: null,
        copyKey: () => {
            const q = current(get());
            const k = get().selectedKey;
            if (!q || !k) return;
            const sel = get().selectedActor;
            const bone = get().selectedBone;
            const list: { id: string }[] | undefined =
                k.lane === "camera"
                    ? q.camera
                    : k.lane === "actor"
                    ? moveList(q, sel)
                    : sel && bone
                    ? q.cast?.find((c) => c.id === sel)?.bones?.[bone]
                    : undefined;
            const key = list?.find((x) => x.id === k.id);
            if (key) set({ keyClip: [{ lane: k.lane, key: JSON.parse(JSON.stringify(key)) }] });
        },
        copyAllKeys: (range) => {
            const q = current(get());
            if (!q) return;
            const sel = get().selectedActor;
            const inR = (f: number) => !range || (f >= range.from && f <= range.to);
            const clip: NonNullable<NlaStore["keyClip"]> = [];
            const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
            for (const k of moveList(q, sel)) if (inR(k.frame)) clip.push({ lane: "actor", key: clone(k) });
            const m = sel ? q.cast?.find((c) => c.id === sel) : undefined;
            for (const [bone, list] of Object.entries(m?.bones ?? {}))
                for (const k of list) if (inR(k.frame)) clip.push({ lane: "bone", bone, key: clone(k) });
            for (const k of q.camera) if (inR(k.frame)) clip.push({ lane: "camera", key: clone(k) });
            if (clip.length) set({ keyClip: clip });
        },
        pasteKey: () => {
            const q = current(get());
            const clip = get().keyClip;
            if (!q || !clip?.length) return;
            const at = Math.max(0, Math.round(get().frame));
            const sel = get().selectedActor;
            const selBone = get().selectedBone;
            const member = sel ? q.cast?.find((c) => c.id === sel) : undefined;
            const boneNames = new Set(member ? packOf(member).bones.map((b) => b.name) : []);
            const first = Math.min(...clip.map((c) => c.key.frame));
            const put = <T extends { id: string; frame: number }>(list: T[], items: T[]) => {
                const frames = new Set(items.map((i) => i.frame));
                return [...list.filter((k) => !frames.has(k.frame)), ...items].sort((a, b) => a.frame - b.frame);
            };
            const moves: ActorKey[] = [];
            const cams: CamKey[] = [];
            const bones: Record<string, BoneKey[]> = {};
            let last: { lane: "actor" | "camera" | "bone"; id: string } | null = null;
            for (const c of clip) {
                const frame = Math.max(0, at + c.key.frame - first);
                const id = newId(c.lane === "camera" ? "ck" : c.lane === "bone" ? "bk" : "ak");
                const next = { ...c.key, id, frame };
                if (c.lane === "camera") cams.push(next as CamKey);
                else if (c.lane === "actor") moves.push(next as ActorKey);
                else {
                    // a bone key goes to the bone it came from (when this character has it); a single copied key goes to the selected bone
                    const bone = clip.length === 1 || !c.bone ? selBone : boneNames.has(c.bone) ? c.bone : null;
                    if (!member || !bone) continue;
                    (bones[bone] ??= []).push(next as BoneKey);
                }
                last = { lane: c.lane, id };
            }
            if (!moves.length && !cams.length && !Object.keys(bones).length) return;
            edit((s) => {
                let out: Sequence = s;
                if (moves.length) out = withMove(out, sel, (l) => put(l, moves));
                if (cams.length) out = { ...out, camera: put(out.camera, cams) };
                if (Object.keys(bones).length)
                    out = {
                        ...out,
                        cast: (out.cast ?? []).map((c) =>
                            c.id === sel
                                ? {
                                      ...c,
                                      bones: {
                                          ...c.bones,
                                          ...Object.fromEntries(Object.entries(bones).map(([b, l]) => [b, put(c.bones?.[b] ?? [], l)])),
                                      },
                                  }
                                : c,
                        ),
                    };
                return out;
            });
            set({ selectedKey: clip.length === 1 ? last : null });
            show();
        },
        setActor: (frame, patch) => {
            const q = current(get());
            if (!q) return;
            const f = Math.round(frame);
            const sel = get().selectedActor;
            const list = moveList(q, sel);
            const at = list.find((k) => k.frame === f);
            const base = actorAt(list, f) ?? { x: 0, y: 0, rot: 0, scale: 1, flip: false, interp: "linear" as const };
            const next: ActorKey = {
                id: at?.id ?? newId("ak"),
                frame: f,
                x: base.x,
                y: base.y,
                rot: base.rot,
                scale: base.scale ?? 1,
                flip: base.flip ?? false,
                interp: at?.interp ?? "linear",
                ...patch,
            };
            edit((s) =>
                withMove(s, sel, (l) => [...l.filter((k) => k.frame !== f), next].sort((a, b) => a.frame - b.frame)),
            );
            set({ selectedKey: { lane: "actor", id: next.id } });
            show();
        },
        setCamera: (frame, patch, baseCam) => {
            const q = current(get());
            if (!q) return;
            const f = Math.round(frame);
            const at = q.camera.find((k) => k.frame === f);
            const next: CamKey = {
                id: at?.id ?? newId("ck"),
                frame: f,
                x: baseCam.x,
                y: baseCam.y,
                zoom: baseCam.zoom,
                rot: baseCam.rot,
                interp: at?.interp ?? "smooth",
                ...patch,
            };
            edit((s) => ({
                ...s,
                camera: [...s.camera.filter((k) => k.frame !== f), next].sort((a, b) => a.frame - b.frame),
            }));
            set({ selectedKey: { lane: "camera", id: next.id } });
        },
        updateKey: (lane, id, patch) => {
            const sel = get().selectedActor;
            if (lane === "bone") {
                const bone = get().selectedBone;
                edit((q) => ({
                    ...q,
                    cast: (q.cast ?? []).map((c) => {
                        const list = bone ? c.bones?.[bone] : undefined;
                        const old = list?.find((k) => k.id === id);
                        if (c.id !== sel || !bone || !list || !old) return c;
                        const next = { ...old, ...(patch as Partial<BoneKey>) };
                        if (patch.frame !== undefined) next.frame = Math.max(0, Math.round(patch.frame));
                        next.mix = Math.min(1, Math.max(0, next.mix));
                        const merged = [...list.filter((k) => k.id !== id && k.frame !== next.frame), next].sort(
                            (a, b) => a.frame - b.frame,
                        );
                        return { ...c, bones: { ...c.bones, [bone]: merged } };
                    }),
                }));
                show();
                return;
            }
            edit((q) => {
                const key = lane === "actor" ? "actor" : "camera";
                const list = (lane === "actor" ? moveList(q, sel) : q.camera) as (ActorKey & CamKey)[];
                const old = list.find((k) => k.id === id);
                if (!old) return q;
                const next = { ...old, ...patch };
                if (patch.frame !== undefined) next.frame = Math.max(0, Math.round(patch.frame));
                if (next.zoom !== undefined && "zoom" in old) next.zoom = Math.max(0.05, next.zoom);
                if (next.scale !== undefined && "scale" in old) next.scale = Math.max(0.05, next.scale);
                const merged = [...list.filter((k) => k.id !== id && k.frame !== next.frame), next].sort(
                    (a, b) => a.frame - b.frame,
                );
                return lane === "actor" ? withMove(q, sel, () => merged) : { ...q, [key]: merged };
            });
            show();
        },
        removeKey: (lane, id) => {
            const sel = get().selectedActor;
            if (lane === "bone") {
                const bone = get().selectedBone;
                edit((q) => ({
                    ...q,
                    cast: (q.cast ?? []).map((c) =>
                        c.id === sel && bone && c.bones?.[bone]
                            ? { ...c, bones: { ...c.bones, [bone]: c.bones[bone].filter((k) => k.id !== id) } }
                            : c,
                    ),
                }));
                set((s) => (s.selectedKey?.id === id ? { selectedKey: null } : s));
                show();
                return;
            }
            edit((q) =>
                lane === "actor"
                    ? withMove(q, sel, (l) => l.filter((k) => k.id !== id))
                    : { ...q, camera: q.camera.filter((k) => k.id !== id) },
            );
            set((s) => (s.selectedKey?.id === id ? { selectedKey: null } : s));
            show();
        },
        addLayer: (name, src) =>
            edit((q) => ({
                ...q,
                bg: {
                    ...q.bg,
                    layers: [
                        ...q.bg.layers,
                        { id: newId("bg"), name, src, x: 0, y: 0, scale: 1, parallax: 1, tileX: false, hidden: false },
                    ],
                },
            })),
        updateLayer: (id, patch) =>
            edit((q) => ({ ...q, bg: { ...q.bg, layers: q.bg.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) } })),
        removeLayer: (id) => edit((q) => ({ ...q, bg: { ...q.bg, layers: q.bg.layers.filter((l) => l.id !== id) } })),
        moveLayer: (id, dir) =>
            edit((q) => {
                const a = [...q.bg.layers];
                const i = a.findIndex((l) => l.id === id);
                const j = i + dir;
                if (i < 0 || j < 0 || j >= a.length) return q;
                [a[i], a[j]] = [a[j], a[i]];
                return { ...q, bg: { ...q.bg, layers: a } };
            }),
        /** cut the selected strip in two at the playhead */
        splitStrip: () => {
            const st = get();
            const q = current(st);
            if (!q) return;
            for (const t of q.tracks) {
                const s = t.strips.find((x) => x.id === st.selectedStrip);
                if (!s) continue;
                const lf = localFrame(s, st.frame);
                if (lf === null || st.frame <= s.start + 0.5 || st.frame >= stripEnd(s) - 0.5) return;
                // only whole repeats and plain playback split cleanly: the second half plays the rest
                const span = s.outF - s.inF;
                const u = (st.frame - s.start) * s.speed; // animation time since the strip started
                const cut = s.reverse ? s.outF - (u % span) : s.inF + (u % span);
                const cyclesDone = Math.floor(u / span + 1e-9);
                const rest = Math.max(0.05, s.repeat - cyclesDone);
                const a: Strip = { ...s, repeat: Math.max(0.05, cyclesDone + (u % span) / span), fadeOut: 0 };
                const b: Strip = {
                    ...s,
                    id: newId("st"),
                    start: st.frame,
                    fadeIn: 0,
                    inF: s.reverse ? s.inF : cut,
                    outF: s.reverse ? cut : s.outF,
                    repeat: 1,
                };
                void rest;
                // the simple, exact case (no repeats): first half keeps its start, second half gets the rest
                if (s.repeat <= 1 + 1e-9) {
                    a.repeat = 1;
                    if (s.reverse) {
                        a.inF = cut;
                        a.outF = s.outF;
                        b.inF = s.inF;
                        b.outF = cut;
                    } else {
                        a.inF = s.inF;
                        a.outF = cut;
                    }
                    edit((q2) => ({
                        ...q2,
                        tracks: q2.tracks.map((tr) =>
                            tr.id === t.id ? { ...tr, strips: [...tr.strips.filter((x) => x.id !== s.id), a, b] } : tr,
                        ),
                    }));
                    set({ selectedStrip: b.id });
                    show();
                }
                return;
            }
        },
        setFrame: (f) => {
            const q = current(get());
            const end = q ? sequenceEnd(q) : 0;
            set({ frame: Math.min(end, Math.max(0, f)) });
            show();
        },
        play: () => {
            const q = current(get());
            if (!q || get().playing) return;
            const end = sequenceEnd(q);
            if (get().frame >= end) set({ frame: 0 });
            set({ playing: true });
            last = performance.now();
            const tick = (now: number) => {
                const s = get();
                const cur = current(s);
                if (!s.playing || !cur) return;
                const e = sequenceEnd(cur);
                let f = s.frame + ((now - last) / 1000) * cur.fps;
                last = now;
                let done = false;
                if (f >= e) {
                    if (cur.loop) f = f % e;
                    else {
                        f = e;
                        done = true;
                    }
                }
                set({ frame: f });
                show();
                if (done) get().stop();
                else raf = requestAnimationFrame(tick);
            };
            raf = requestAnimationFrame(tick);
        },
        stop: () => {
            if (!get().playing) return;
            cancelAnimationFrame(raf);
            set((s) => ({ playing: false, frame: Math.round(s.frame) }));
            show();
        },
        bake: () => {
            const q = current(get());
            if (!q) return null;
            const data = bakedOf(q);
            return animation.addAnimation(q.name, data);
        },
        load: (list) => {
            get().stop();
            const sequences = (list ?? []).map((q, i) => normalizeSequence(q, i));
            undoStack.length = 0;
            redoStack.length = 0;
            restoring = true;
            set({ sequences, selectedId: sequences[0]?.id ?? null, selectedStrip: null, selectedTrack: null, selectedActor: null, selectedBone: null, frame: 0, undoN: 0, redoN: 0 });
            restoring = false;
        },
    };
});

// strips follow their animation when it is renamed; deleting it leaves the strips (shown red) so nothing is lost
animHooks.renamed.push((from, to) =>
    useNlaStore.setState((s) => ({
        sequences: s.sequences.map((q) => ({
            ...q,
            tracks: q.tracks.map((t) =>
                t.cast
                    ? t
                    : {
                          ...t,
                          strips: t.strips.map((st) => (st.anim === from ? { ...st, anim: to } : st)),
                      },
            ),
        })),
    })),
);

useNlaStore.subscribe((s, prev) => {
    if (restoring || s.sequences === prev.sequences) return;
    const now = performance.now();
    if (now - lastChange > 600) {
        undoStack.push(prev.sequences);
        if (undoStack.length > 100) undoStack.shift();
        redoStack.length = 0;
        useNlaStore.setState({ undoN: undoStack.length, redoN: 0 });
    }
    lastChange = now;
});
