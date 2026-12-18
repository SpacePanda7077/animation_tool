import { create } from "zustand";
import type { Scene } from "phaser";
import { Bone } from "./objects/objetcs/Bone";
import { Rect } from "./objects/objetcs/Rect";
import { IKConstraint } from "./ik";
import { useEffectsStore } from "../../store/effects-store";
import type { ObjectBuilder } from "./objects/object-builder";
import { useObjectsStore } from "../../store/object-store";
import { history } from "./history";
import { DEFAULT_LOOK, type Look } from "./look";
import { useViewStore } from "../../store/view-store";
import type { Evaluated, Kind } from "./nla";

/** things that react to animations being renamed / deleted (the sequences keep their strips pointing at them) */
export const animHooks: {
    renamed: Array<(from: string, to: string) => void>;
    deleted: Array<(name: string) => void>;
} = { renamed: [], deleted: [] };

/** is there a pose view to animate? pose mode, or the split view's pose side next to the setup editor */
const animating = () =>
    useObjectsStore.getState().mode === "pose" || useViewStore.getState().split;

/** how the value moves from a key to the NEXT key */
export type Interp = "linear" | "smooth" | "step";

/** One keyframe of one bone: the bone's POSE (rotation / translation offsets on top of its setup). */
export type Key = {
    frame: number;
    rot: number; // bone.poseRel (radians)
    x: number; // bone.poseX
    y: number; // bone.poseY
    interp: Interp;
    /**
     * true = blend the rotation straight from this key's value to the next key's value (it can go the long way
     * round). Default (missing / false) = the short way round. Use it for limbs that must swing through a
     * range of motion instead of taking the shortest path.
     */
    direct?: boolean;
    /** look tracks only (the track id is a rect / sprite / mesh id): see look.ts. x = sx, y = sy, px = alpha, py = flash */
    tint?: string;
    img?: string;
    /**
     * IK tracks only (the track id is the IK's id): x / y are the TARGET in world space and px / py the POLE.
     * Bone tracks never have them.
     */
    px?: number;
    py?: number;
};

/**
 * A named moment in the animation that your game reacts to (a footstep, a hit, a muzzle flash).
 * `int`, `float` and `text` are free parameters, `point` optionally names an attachment point it happens at.
 */
export type AnimEvent = {
    id: string;
    frame: number;
    name: string;
    int: number;
    float: number;
    text: string;
    /** name of a bone attachment point, "" = none */
    point: string;
};

/**
 * A particle effect started by the animation: from `frame` on, the effect `effect` (an id from the effect designer)
 * plays at its target. The effect's own loop setting is ignored here: a burst fires once, a stream emits for its
 * duration (or `length` frames when set, or until the animation ends).
 */
export type FxClip = {
    id: string;
    frame: number;
    /** id of the effect in the designer */
    effect: string;
    /** "world": fixed place. "bone": a bone's pivot. "tip": the far end of a bone. "point": an attachment point. */
    kind: "world" | "bone" | "tip" | "point";
    /** bone id (kind "bone" / "tip") or point name (kind "point") */
    target: string;
    /** offset from the target, in the target's frame (world axes for "world") */
    x: number;
    y: number;
    scale: number;
    /** degrees, added to the target's rotation */
    rot: number;
    /** colour multiplied onto the effect, "" = none */
    tint: string;
    /** timeline lane (0 = top); clips on different lanes stack like layers. Editor-only, missing = 0. */
    lane?: number;
    /**
     * Keyed parameters (see effects/clip.ts): parameter name -> keys sorted by `t` (frames since the clip started).
     * Names: x, y, scale, rot, tint, and any number / colour of the effect. Missing on older clips.
     */
    keys?: Record<string, { t: number; v: number | string }[]>;
    /** fixed values that replace the effect's own for this clip only (parameter name -> value) */
    overrides?: Record<string, number | string>;
    /** how long it plays, in frames. Stream: emits for this long. Burst: shown for this long, then cut. 0 = automatic. */
    length: number;
};

/** a moment of the whole character's size / mirroring (only made by sequences, baked into the animation) */
export type BodyKey = { frame: number; scale: number; flip: boolean };

/** keys per bone id, always sorted by frame, at most one key per frame */
export type Tracks = Record<string, Key[]>;

/** the part of the animation that is saved / undone */
export type AnimData = {
    fps: number;
    /** last frame of the animation (frames run 0..end) */
    end: number;
    loop: boolean;
    tracks: Tracks;
    /** events, sorted by frame (several may share a frame) */
    events: AnimEvent[];
    /** effect clips, sorted by frame */
    fx: FxClip[];
    /** size / mirroring of the whole character per frame (made by baking a sequence; not edited on the timeline) */
    body?: BodyKey[];
};

const DEFAULT_ANIM: AnimData = {
    fps: 24,
    end: 60,
    loop: true,
    tracks: {},
    events: [],
    fx: [],
};

/** every animation and which one is open (what undo / redo saves) */
export type AnimSnapshot = {
    currentName: string;
    animations: Record<string, AnimData>;
};

type AnimStore = AnimData & {
    /** playhead; fractional while playing, whole when you scrub */
    frame: number;
    playing: boolean;
    /** selected keys, see keyId() */
    selected: string[];
    /** the selected event (its id) */
    selectedEvent: string | null;
    /** the selected effect clip (its id) */
    selectedFx: string | null;
    /** the last event that fired while playing, for the timeline to flash */
    fired: { text: string; at: number } | null;
    /** name of the currently active animation */
    currentName: string;
    /** all named animations (working state is always mirrored into this for the current one) */
    animations: Record<string, AnimData>;
    /** copied keys / pose (see copyClip) */
    clip: Clip | null;
    /** how a flipped paste treats the values: swap = other side does the same, mirror = other side does the mirror image */
    flipMode: FlipMode;
    /** short message for the timeline header (e.g. why a flip paste did nothing) */
    notice: string;
};

export type FlipMode = "auto" | "swap" | "mirror";

const wrapPi = (a: number) => {
    const t = Math.PI * 2;
    a = ((a % t) + t) % t;
    return a > Math.PI ? a - t : a;
};
/** setup (not posed) world angle of a bone */
const setupAngle = (b: Bone): number => b.rel + (b.parent ? setupAngle(b.parent) : 0);

/**
 * Auto mode: should values copied from `src` be mirrored onto `dst`? Looks at how the two bones sit in the setup:
 * pointing in mirrored directions (arms out to the sides) or on opposite sides of the symmetry line = a front view,
 * so mirror; pointing the same way on top of each other (side view, walk cycle) = do the same motion.
 */
function looksMirrored(src: Bone, dst: Bone): boolean {
    const a = setupAngle(src);
    const b = setupAngle(dst);
    const same = Math.abs(wrapPi(b - a)) < 0.3;
    const mirror = Math.abs(wrapPi(b + a - Math.PI)) < 0.3;
    if (mirror !== same) return mirror;
    // vertical bones fit both: decide by which side of the symmetry line they stand on
    let root: Bone = src;
    while (root.parent) root = root.parent;
    const axis = Bone.symmetryAxis ?? root.baseX;
    const dx = src.pivot.x - axis;
    const dy = dst.pivot.x - axis;
    return Math.abs(dx) > 3 && Math.abs(dy) > 3 && dx * dy < 0;
}
type ClipKey = {
    boneId: string;
    name: string;
    /** frames after the first copied frame */
    df: number;
    rot: number;
    x: number;
    y: number;
    interp: Interp;
    direct?: boolean;
    /** an IK key: boneId is the IK's id, x / y the target and px / py the pole */
    ik?: boolean;
    px?: number;
    py?: number;
};
export type Clip = { keys: ClipKey[]; span: number };

export const useAnimationStore = create<AnimStore>(() => ({
    ...DEFAULT_ANIM,
    frame: 0,
    playing: false,
    selected: [],
    selectedEvent: null,
    selectedFx: null,
    fired: null,
    currentName: "idle",
    animations: { idle: { ...DEFAULT_ANIM, tracks: {}, events: [], fx: [] } },
    clip: null,
    flipMode: "auto",
    notice: "",
}));

export const keyId = (boneId: string, frame: number) => `${boneId}|${frame}`;
const parseId = (id: string): [string, number] => {
    const i = id.lastIndexOf("|");
    return [id.slice(0, i), Number(id.slice(i + 1))];
};

const copyTracks = (t: Tracks): Tracks => {
    const out: Tracks = {};
    for (const id of Object.keys(t)) out[id] = t[id].map((k) => ({ ...k }));
    return out;
};

const copyAnimData = (d: AnimData): AnimData => ({
    fps: d.fps,
    end: d.end,
    loop: d.loop,
    tracks: copyTracks(d.tracks),
    events: (d.events ?? []).map((e) => ({ ...e })),
    fx: (d.fx ?? []).map((c) => ({ ...c })),
    ...(d.body?.length ? { body: d.body.map((k) => ({ ...k })) } : {}),
});

const matchCase = (from: string, to: string) =>
    from === from.toUpperCase() && from.length > 1
        ? to.toUpperCase()
        : from[0] === from[0].toUpperCase()
          ? to[0].toUpperCase() + to.slice(1)
          : to;

/**
 * Name of the opposite-side bone: "Arm L" -> "Arm R", "left_leg" -> "right_leg", "hand.R" -> "hand.L",
 * "LeftArm" -> "RightArm". Returns null when the name has no side marker.
 */
export function flipName(name: string): string | null {
    const flip = (w: string) => {
        const l = w.toLowerCase();
        const to =
            l === "left"
                ? "right"
                : l === "right"
                  ? "left"
                  : l === "l"
                    ? "r"
                    : "l";
        return matchCase(w, to);
    };
    // separated token: "L", "R", "left", "right"
    const sep = /(^|[\s_.\-])(left|right|l|r)(?=$|[\s_.\-])/i;
    let m = sep.exec(name);
    if (m) {
        const at = m.index + m[1].length;
        return name.slice(0, at) + flip(m[2]) + name.slice(at + m[2].length);
    }
    // camel case: LeftArm, armLeft, RightLeg
    const camel = /(Left|Right)(?=[A-Z0-9]|$)/;
    m = camel.exec(name);
    if (m) {
        return (
            name.slice(0, m.index) +
            flip(m[1]) +
            name.slice(m.index + m[1].length)
        );
    }
    return null;
}

/** insert / replace the key at key.frame, keeping the list sorted */
const putKey = (keys: Key[], key: Key): Key[] =>
    [...keys.filter((k) => k.frame !== key.frame), key].sort(
        (a, b) => a.frame - b.frame,
    );

/**
 * Blend two angles along the SHORT way round (never more than half a turn), so a key stored as -4.47 rad
 * behaves like 1.82 rad instead of making the bone spin almost a full turn the other way.
 * To turn more than half a turn between two keys, put another key in between.
 */
export function lerpAngle(a: number, b: number, t: number): number {
    const TAU = Math.PI * 2;
    let d = (b - a) % TAU;
    if (d > Math.PI) d -= TAU;
    else if (d < -Math.PI) d += TAU;
    return a + d * t;
}

/** the look of a part at frame `f` from its look track (the part's own look when there are no keys) */
export function lookAt(keys: Key[] | undefined, f: number): Look {
    if (!keys || !keys.length) return { ...DEFAULT_LOOK };
    const s = sample(keys, f)!;
    // the colour and the picture hold until the next key that changes them
    let held = keys[0];
    let next: Key | undefined;
    for (const k of keys) if (k.frame <= f) held = k;
    for (const k of keys) if (k.frame > f) { next = k; break; }
    // a key without flash has no colour of its own: fade in toward the next key's colour
    const fromNext = held.py !== undefined && held.py <= 0 && !!next && (next.py ?? 0) > 0;
    return {
        sx: s.x,
        sy: s.y,
        alpha: s.px ?? 1,
        flash: s.py ?? 0,
        tint: (fromNext ? next!.tint : held.tint) || DEFAULT_LOOK.tint,
        img: held.img ?? "",
    };
}

/** The pose of a track at frame `f` (holds the first / last key outside the range). Null if there are no keys. */
export function sample(
    keys: Key[],
    f: number,
): { rot: number; x: number; y: number; px?: number; py?: number } | null {
    const n = keys.length;
    if (!n) return null;
    if (f <= keys[0].frame) return keys[0];
    if (f >= keys[n - 1].frame) return keys[n - 1];
    let i = 0;
    while (keys[i + 1].frame <= f) i++;
    const a = keys[i];
    const b = keys[i + 1];
    if (a.interp === "step") return a;
    let t = (f - a.frame) / (b.frame - a.frame);
    if (a.interp === "smooth") t = t * t * (3 - 2 * t);
    return {
        rot: a.direct ? a.rot + (b.rot - a.rot) * t : lerpAngle(a.rot, b.rot, t),
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        ...(a.px !== undefined && b.px !== undefined
            ? {
                  px: a.px + (b.px - a.px) * t,
                  py: (a.py ?? 0) + ((b.py ?? 0) - (a.py ?? 0)) * t,
              }
            : {}),
    };
}

/**
 * Keyframe animation for the bones' POSE (so pose mode only).
 * Supports multiple named animations.
 *  - Pose a bone, press I (or the Key button): every selected bone gets a key on the current frame.
 *  - Moving the playhead (or playing) sets the pose of every animated bone; the rects follow as usual.
 *  - Frame changes / playback are not undo steps. Inserting, deleting and moving keys are.
 * The UI lives in components/timeline/Timeline.tsx and only talks to this object + useAnimationStore.
 */
class Animation {
    private scene: Scene | null = null;
    private builder: ObjectBuilder | null = null;
    private unsubscribe: (() => void) | null = null;
    private raf = 0;
    private last = 0;

    private onKey = (e: KeyboardEvent) => {
        if (e.ctrlKey || e.metaKey) {
            const t = e.target as HTMLElement | null;
            if (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return;
            if (!animating()) return;
            if (e.code === "KeyC") {
                e.preventDefault();
                this.copyClip();
            } else if (e.code === "KeyV") {
                e.preventDefault();
                this.pasteClip(e.shiftKey);
            }
            return;
        }
        if (!animating()) return;
        const st = useAnimationStore.getState();
        if (e.code === "KeyI") {
            e.preventDefault();
            if (e.altKey) this.deleteKeysAtFrame();
            else this.insertKeys();
        } else if (e.code === "Space") {
            e.preventDefault();
            this.toggle();
        } else if (e.code === "ArrowLeft") {
            e.preventDefault();
            this.setFrame(Math.round(st.frame) - 1);
        } else if (e.code === "ArrowRight") {
            e.preventDefault();
            this.setFrame(Math.round(st.frame) + 1);
        } else if (e.code === "ArrowUp") {
            e.preventDefault();
            this.jumpKey(1);
        } else if (e.code === "ArrowDown") {
            e.preventDefault();
            this.jumpKey(-1);
        } else if (e.code === "Delete") {
            if (Bone.selectedPoint) return; // that Delete removes the point
            this.deleteSelected();
        }
    };

    init(scene: Scene, builder: ObjectBuilder) {
        this.destroy();
        this.scene = scene;
        this.builder = builder;
        // a fresh scene starts with a single empty "idle" animation
        const empty = copyAnimData(DEFAULT_ANIM);
        useAnimationStore.setState({
            ...empty,
            frame: 0,
            playing: false,
            selected: [],
            currentName: "idle",
            animations: { idle: empty },
        });
        this.unsubscribe = useObjectsStore.subscribe((s, prev) => {
            if (s.mode === prev.mode) return;
            if (s.mode === "pose") this.apply();
            else this.stop();
        });
        scene.input.keyboard?.on("keydown", this.onKey);
    }

    destroy() {
        this.stop();
        this.unsubscribe?.();
        this.unsubscribe = null;
        this.scene?.input?.keyboard?.off("keydown", this.onKey);
        this.scene = null;
        this.builder = null;
    }

    // ---------- multi-animation management ----------

    /** Persist the current working state into the animations map. */
    private saveCurrent() {
        const st = useAnimationStore.getState();
        const data: AnimData = {
            fps: st.fps,
            end: st.end,
            loop: st.loop,
            tracks: copyTracks(st.tracks),
            events: st.events.map((e) => ({ ...e })),
            fx: st.fx.map((c) => ({ ...c })),
            // not editable here, but it stays with the animation
            ...(st.animations[st.currentName]?.body?.length
                ? { body: st.animations[st.currentName].body!.map((k) => ({ ...k })) }
                : {}),
        };
        useAnimationStore.setState({
            animations: { ...st.animations, [st.currentName]: data },
        });
    }

    /** Load a named animation into the working state (does not change currentName). */
    private loadIntoWorking(name: string) {
        const st = useAnimationStore.getState();
        const data = st.animations[name] ?? copyAnimData(DEFAULT_ANIM);
        useAnimationStore.setState({
            fps: data.fps,
            end: data.end,
            loop: data.loop,
            tracks: copyTracks(data.tracks),
            events: (data.events ?? []).map((e) => ({ ...e })),
            fx: (data.fx ?? []).map((c) => ({ ...c })),
            frame: 0,
            playing: false,
            selected: [],
            selectedEvent: null,
            selectedFx: null,
        });
        this.apply();
    }

    /** Switch to another animation (saves the current one first). */
    switchTo(name: string) {
        const st = useAnimationStore.getState();
        if (name === st.currentName || !st.animations[name]) return;
        this.stop();
        // choosing which animation to look at is not an edit (like moving the playhead): no undo step
        history.silent(() => {
            this.saveCurrent();
            useAnimationStore.setState({ currentName: name });
            this.loadIntoWorking(name);
        });
    }

    /** Create a new empty animation and switch to it. */
    create(name?: string) {
        this.stop();
        history.checkpoint(); // an edit made a moment ago stays its own undo step
        this.saveCurrent();
        const st = useAnimationStore.getState();
        let base = (name?.trim() || "anim").replace(/\s+/g, " ");
        if (!base) base = "anim";
        let finalName = base;
        let i = 2;
        while (st.animations[finalName]) {
            finalName = `${base} ${i++}`;
        }
        const empty = copyAnimData(DEFAULT_ANIM);
        useAnimationStore.setState({
            animations: { ...st.animations, [finalName]: empty },
            currentName: finalName,
            ...empty,
            frame: 0,
            playing: false,
            selected: [],
        });
        this.apply();
        this.touch();
        return finalName;
    }

    /** Duplicate the current animation under a new name and switch to the copy. */
    duplicate(name?: string) {
        this.stop();
        history.checkpoint();
        this.saveCurrent();
        const st = useAnimationStore.getState();
        const src = st.animations[st.currentName] ?? copyAnimData(DEFAULT_ANIM);
        let base = (name?.trim() || `${st.currentName} copy`).replace(
            /\s+/g,
            " ",
        );
        if (!base) base = `${st.currentName} copy`;
        let finalName = base;
        let i = 2;
        while (st.animations[finalName]) {
            finalName = `${base} ${i++}`;
        }
        const copy = copyAnimData(src);
        useAnimationStore.setState({
            animations: { ...st.animations, [finalName]: copy },
            currentName: finalName,
            ...copy,
            frame: 0,
            playing: false,
            selected: [],
        });
        this.apply();
        this.touch();
        return finalName;
    }

    /** Rename the current animation. Returns the final name (or null on failure). */
    rename(newName: string): string | null {
        const st = useAnimationStore.getState();
        const name = newName.trim().replace(/\s+/g, " ");
        if (!name || name === st.currentName) return st.currentName;
        if (st.animations[name]) return null; // name already taken
        history.checkpoint();
        this.saveCurrent();
        const { [st.currentName]: data, ...rest } = st.animations;
        useAnimationStore.setState({
            animations: { ...rest, [name]: data },
            currentName: name,
        });
        animHooks.renamed.forEach((f) => f(st.currentName, name));
        this.touch();
        return name;
    }

    /** Delete an animation. Cannot delete the last one. Switches to another if deleting current. */
    delete(name?: string) {
        const st = useAnimationStore.getState();
        const target = name ?? st.currentName;
        const names = Object.keys(st.animations);
        if (names.length <= 1 || !st.animations[target]) return false;
        this.stop();
        history.checkpoint();
        const { [target]: _, ...rest } = st.animations;
        const nextName =
            target === st.currentName ? Object.keys(rest)[0] : st.currentName;
        useAnimationStore.setState({
            animations: rest,
            currentName: nextName,
        });
        if (target === st.currentName) {
            this.loadIntoWorking(nextName);
        }
        animHooks.deleted.forEach((f) => f(target));
        this.touch();
        return true;
    }

    /** List of animation names (stable order). */
    list(): string[] {
        return Object.keys(useAnimationStore.getState().animations);
    }

    // ---------- playhead / playback ----------

    /** move the playhead and pose every animated bone (pose mode) */
    setFrame(f: number) {
        const { end } = useAnimationStore.getState();
        useAnimationStore.setState({ frame: Math.min(end, Math.max(0, f)) });
        this.apply();
    }

    /** Set the pose of every animated bone from its keys at the playhead, then lay everything out. */
    apply() {
        if (!this.builder || !animating()) return;
        const { tracks, frame } = useAnimationStore.getState();
        const registry = this.builder.registry;
        // scrubbing / playing must not become undo steps
        history.silent(() => {
            for (const id of Object.keys(tracks)) {
                const b = registry.get(id);
                if (!(b instanceof Bone) || !b.alive) continue;
                const s = sample(tracks[id], frame);
                if (!s) continue;
                b.poseRel = s.rot;
                b.poseX = s.x;
                b.poseY = s.y;
            }
            for (const o of useObjectsStore.getState().objects) {
                if (o instanceof Bone && o.alive && !o.parent) o.layout();
            }
            // parts: stretch, picture swap, opacity, flash (pose mode only: setup always shows the plain image)
            for (const o of useObjectsStore.getState().objects) {
                if (!(o instanceof Rect) || !o.alive) continue;
                const keys = tracks[o.id];
                o.setLook(keys?.length && Bone.mode === "pose" ? lookAt(keys, frame) : null);
            }
            // IK handles follow their keys (the chain re-solves toward them); an IK without keys just sits on its chain
            if (Bone.mode === "pose") {
                for (const c of IKConstraint.all) {
                    const keys = tracks[c.id];
                    const s = keys && sample(keys, frame);
                    if (s) c.setPlayback(s.x, s.y, s.px, s.py);
                    else c.anchor();
                }
            }
        });
    }

    /** what a track id is: a bone (pose), an IK (target + pole) or a part (look) */
    kindOf = (id: string): Kind => {
        const o = this.builder?.registry.get(id);
        if (o instanceof Bone) return o.alive ? "bone" : null;
        if (o instanceof Rect) return o.alive ? "look" : null;
        return IKConstraint.all.some((c) => c.id === id) ? "ik" : null;
    };

    /** Show a sequence's result (see nla.ts): every bone gets its pose (0 = setup pose when nothing animates it). */
    applyResolved(ev: Evaluated) {
        if (!this.builder || !animating()) return;
        history.silent(() => {
            const objs = useObjectsStore.getState().objects;
            for (const o of objs) {
                if (!(o instanceof Bone) || !o.alive) continue;
                const p = ev.bones[o.id];
                o.poseRel = p?.rot ?? 0;
                o.poseX = p?.x ?? 0;
                o.poseY = p?.y ?? 0;
            }
            for (const o of objs) if (o instanceof Bone && o.alive && !o.parent) o.layout();
            for (const o of objs) {
                if (!(o instanceof Rect) || !o.alive) continue;
                o.setLook(Bone.mode === "pose" ? (ev.looks[o.id] ?? null) : null);
            }
            if (Bone.mode === "pose") {
                for (const c of IKConstraint.all) {
                    const p = ev.iks[c.id];
                    if (p) c.setPlayback(p.x, p.y, p.px, p.py);
                    else c.anchor();
                }
            }
        });
    }

    /** Add a finished animation under a free name (used by "bake to animation"). Returns the name. */
    addAnimation(name: string, data: AnimData): string {
        this.saveCurrent();
        history.checkpoint();
        const st = useAnimationStore.getState();
        let final = name.trim() || "sequence";
        for (let i = 2; st.animations[final]; i++) final = `${name.trim() || "sequence"} ${i}`;
        useAnimationStore.setState({
            animations: { ...st.animations, [final]: copyAnimData(data) },
        });
        this.touch();
        return final;
    }

    toggle() {
        if (useAnimationStore.getState().playing) this.stop();
        else this.play();
    }

    play() {
        const st = useAnimationStore.getState();
        if (st.playing || !animating()) return;
        const start = !st.loop && st.frame >= st.end ? 0 : st.frame;
        useAnimationStore.setState({ playing: true, frame: start });
        history.hold();
        this.last = performance.now();

        const tick = (now: number) => {
            const s = useAnimationStore.getState();
            if (!s.playing) return;
            const before = s.frame;
            let f = s.frame + ((now - this.last) / 1000) * s.fps;
            this.last = now;
            let finished = false;
            if (f >= s.end) {
                if (s.loop) f = s.end > 0 ? f % s.end : 0;
                else {
                    f = s.end;
                    finished = true;
                }
            }
            useAnimationStore.setState({ frame: f });
            this.fire(before, f, s.end);
            this.apply();
            if (finished) this.stop();
            else this.raf = requestAnimationFrame(tick);
        };
        this.raf = requestAnimationFrame(tick);
    }

    /** events passed between two playhead positions (wrapping round the end of a loop) show in the timeline */
    private fire(from: number, to: number, end: number) {
        const { events } = useAnimationStore.getState();
        if (!events.length) return;
        const wrapped = to < from;
        const hit = events.filter((e) =>
            wrapped
                ? e.frame > from || e.frame <= to
                : e.frame > from && e.frame <= to,
        );
        if (!hit.length) return;
        void end;
        useAnimationStore.setState({
            fired: {
                text: hit.map((e) => e.name).join(", "),
                at: performance.now(),
            },
        });
    }

    stop() {
        if (!useAnimationStore.getState().playing) return;
        cancelAnimationFrame(this.raf);
        useAnimationStore.setState((s) => ({
            playing: false,
            frame: Math.round(s.frame),
        }));
        this.apply();
        history.release();
    }

    // ---------- settings ----------

    setFps(v: number) {
        useAnimationStore.setState({
            fps: Math.min(240, Math.max(1, Math.round(v))),
        });
        this.saveCurrent();
        this.touch();
    }

    setEnd(v: number) {
        const end = Math.min(2000, Math.max(1, Math.round(v)));
        useAnimationStore.setState((s) => ({
            end,
            frame: Math.min(s.frame, end),
        }));
        this.saveCurrent();
        this.touch();
    }

    setLoop(v: boolean) {
        useAnimationStore.setState({ loop: v });
        this.saveCurrent();
        this.touch();
    }

    // ---------- keyframes ----------

    /** I: key the pose of every selected bone on the current frame */
    insertKeys() {
        if (!animating()) return;
        const st = useAnimationStore.getState();
        const frame = Math.round(st.frame);
        const tracks = copyTracks(st.tracks);
        const ids: string[] = [];
        for (const b of Bone.selection) {
            if (!b.alive) continue;
            const old = tracks[b.id] ?? [];
            const same = old.find((k) => k.frame === frame);
            const interp: Interp =
                same?.interp ?? old[old.length - 1]?.interp ?? "linear";
            tracks[b.id] = putKey(old, {
                frame,
                rot: b.poseRel,
                x: b.poseX,
                y: b.poseY,
                interp,
                ...(same?.direct ? { direct: true } : {}),
            });
            ids.push(keyId(b.id, frame));
        }
        // IK handles: the selected IK, and every IK whose chain has a selected bone
        const picked = useObjectsStore.getState().selectedIK?.ik;
        for (const c of IKConstraint.all) {
            if (!c.enabled) continue;
            if (
                c !== picked &&
                !IKConstraint.group.has(c) &&
                !Bone.selection.has(c.boneA) &&
                !Bone.selection.has(c.boneB)
            )
                continue;
            const old = tracks[c.id] ?? [];
            const same = old.find((k) => k.frame === frame);
            tracks[c.id] = putKey(old, {
                frame,
                rot: 0,
                x: c.targetX,
                y: c.targetY,
                px: c.poleX,
                py: c.poleY,
                interp: same?.interp ?? old[old.length - 1]?.interp ?? "linear",
            });
            ids.push(keyId(c.id, frame));
            // the chain's own bones get a key too, so a game that doesn't solve IK still plays the motion
            for (const b of [c.boneA, c.boneB]) {
                if (!b.alive || Bone.selection.has(b)) continue;
                const ob = tracks[b.id] ?? [];
                tracks[b.id] = putKey(ob, {
                    frame,
                    rot: b.poseRel,
                    x: b.poseX,
                    y: b.poseY,
                    interp:
                        ob.find((k) => k.frame === frame)?.interp ??
                        ob[ob.length - 1]?.interp ??
                        "linear",
                });
                ids.push(keyId(b.id, frame));
            }
        }
        if (ids.length) this.commit(tracks, ids);
    }

    /** key one bone on any frame (double click in the timeline): keeps what the track already says there */
    /** the look of a part on the current frame (its keys blended, or the plain one) */
    lookOf(partId: string): Look {
        const st = useAnimationStore.getState();
        return lookAt(st.tracks[partId], Math.round(st.frame));
    }

    /** change the look of a part on the current frame: makes (or updates) a key there */
    setLook(partId: string, patch: Partial<Look>) {
        if (!animating() || !this.builder) return;
        const st = useAnimationStore.getState();
        const f = Math.min(st.end, Math.max(0, Math.round(st.frame)));
        const tracks = copyTracks(st.tracks);
        const old = tracks[partId] ?? [];
        const now = { ...lookAt(old, f), ...patch };
        const prev = old.find((k) => k.frame === f);
        tracks[partId] = putKey(old, {
            frame: f,
            rot: 0,
            x: now.sx,
            y: now.sy,
            px: now.alpha,
            py: now.flash,
            tint: now.tint,
            img: now.img,
            // a picture swap must not blend: hold it until the next key
            interp: prev?.interp ?? (patch.img !== undefined ? "step" : "linear"),
        });
        this.commit(tracks, [keyId(partId, f)]);
    }

    /** drop every look key of a part */
    clearLook(partId: string) {
        const st = useAnimationStore.getState();
        if (!st.tracks[partId]) return;
        const tracks = copyTracks(st.tracks);
        delete tracks[partId];
        this.commit(tracks, []);
    }

    insertKeyAt(boneId: string, frame: number) {
        if (!animating() || !this.builder) return;
        const st = useAnimationStore.getState();
        const f = Math.min(st.end, Math.max(0, Math.round(frame)));
        const ik = IKConstraint.all.find((c) => c.id === boneId);
        if (ik) {
            const tracks = copyTracks(st.tracks);
            const old = tracks[ik.id] ?? [];
            const s = sample(old, f) ?? {
                rot: 0,
                x: ik.targetX,
                y: ik.targetY,
                px: ik.poleX,
                py: ik.poleY,
            };
            tracks[ik.id] = putKey(old, {
                frame: f,
                rot: 0,
                x: s.x,
                y: s.y,
                px: s.px ?? ik.poleX,
                py: s.py ?? ik.poleY,
                interp: old.find((k) => k.frame === f)?.interp ?? "linear",
            });
            this.commit(tracks, [keyId(ik.id, f)]);
            return;
        }
        const b = this.builder.registry.get(boneId);
        if (!(b instanceof Bone) || !b.alive) return;
        const tracks = copyTracks(st.tracks);
        const old = tracks[boneId] ?? [];
        const s = sample(old, f) ?? { rot: b.poseRel, x: b.poseX, y: b.poseY };
        tracks[boneId] = putKey(old, {
            frame: f,
            rot: s.rot,
            x: s.x,
            y: s.y,
            interp: old.find((k) => k.frame === f)?.interp ?? "linear",
            ...(old.find((k) => k.frame === f)?.direct ? { direct: true } : {}),
        });
        this.commit(tracks, [keyId(boneId, f)]);
    }

    /** Alt+I: remove the keys of the selected bones on the current frame */
    deleteKeysAtFrame() {
        const st = useAnimationStore.getState();
        const frame = Math.round(st.frame);
        const ids = [...Bone.selection].map((b) => keyId(b.id, frame));
        for (const c of IKConstraint.all)
            if (Bone.selection.has(c.boneA) || Bone.selection.has(c.boneB))
                ids.push(keyId(c.id, frame));
        this.removeKeys(new Set(ids));
    }

    deleteSelected() {
        const st = useAnimationStore.getState();
        if (st.selectedEvent && st.selected.length === 0) {
            this.deleteEvent(st.selectedEvent);
            return;
        }
        if (st.selectedFx && st.selected.length === 0) {
            this.deleteFx(st.selectedFx);
            return;
        }
        this.removeKeys(new Set(useAnimationStore.getState().selected));
    }

    private removeKeys(ids: Set<string>) {
        const st = useAnimationStore.getState();
        const tracks: Tracks = {};
        let removed = false;
        for (const bid of Object.keys(st.tracks)) {
            const keep = st.tracks[bid].filter(
                (k) => !ids.has(keyId(bid, k.frame)),
            );
            if (keep.length !== st.tracks[bid].length) removed = true;
            if (keep.length) tracks[bid] = keep.map((k) => ({ ...k }));
        }
        if (!removed) return;
        this.commit(tracks, []);
    }

    /** move the selected keys by `delta` frames (clamped to 0..end, they replace keys they land on) */
    moveSelected(delta: number) {
        const st = useAnimationStore.getState();
        if (!st.selected.length || !delta) return;
        const frames = st.selected.map((id) => parseId(id)[1]);
        const d = Math.max(
            -Math.min(...frames),
            Math.min(st.end - Math.max(...frames), delta),
        );
        if (!d) return;
        const sel = new Set(st.selected);
        const tracks: Tracks = {};
        const newSel: string[] = [];
        for (const bid of Object.keys(st.tracks)) {
            const keys = st.tracks[bid];
            const moved = keys
                .filter((k) => sel.has(keyId(bid, k.frame)))
                .map((k) => ({ ...k, frame: k.frame + d }));
            const landing = new Set(moved.map((k) => k.frame));
            const stay = keys
                .filter(
                    (k) =>
                        !sel.has(keyId(bid, k.frame)) && !landing.has(k.frame),
                )
                .map((k) => ({ ...k }));
            tracks[bid] = [...stay, ...moved].sort((a, b) => a.frame - b.frame);
            for (const k of moved) newSel.push(keyId(bid, k.frame));
        }
        this.commit(tracks, newSel);
    }

    // ---------- copy / paste / flip ----------

    selectKeys(ids: string[], additive: boolean) {
        const cur = useAnimationStore.getState().selected;
        const next = additive ? [...new Set([...cur, ...ids])] : ids;
        useAnimationStore.setState({ selected: next });
    }

    setFlipMode(m: FlipMode) {
        useAnimationStore.setState({ flipMode: m });
    }

    /**
     * Ctrl+C. With keys selected in the timeline: copies those keys (keeping their spacing).
     * Otherwise copies the CURRENT POSE of the selected bones (all bones when none is selected) as one frame.
     */
    copyClip(): boolean {
        if (!this.builder) return false;
        const st = useAnimationStore.getState();
        const reg = this.builder.registry;
        const out: ClipKey[] = [];
        let base = 0;
        if (st.selected.length) {
            const items = st.selected
                .map((id) => parseId(id))
                .filter(
                    ([bid]) =>
                        reg.get(bid) instanceof Bone ||
                        IKConstraint.all.some((c) => c.id === bid),
                );
            if (!items.length) return false;
            base = Math.min(...items.map(([, f]) => f));
            let last = base;
            for (const [bid, f] of items) {
                const k = st.tracks[bid]?.find((x) => x.frame === f);
                const ikc = IKConstraint.all.find((c) => c.id === bid);
                if (!k) continue;
                last = Math.max(last, f);
                if (ikc) {
                    out.push({
                        boneId: bid,
                        name: ikc.name,
                        df: f - base,
                        rot: k.rot,
                        x: k.x,
                        y: k.y,
                        interp: k.interp,
                        ik: true,
                        px: k.px,
                        py: k.py,
                    });
                    continue;
                }
                const b = reg.get(bid) as Bone;
                out.push({
                    boneId: bid,
                    name: b.name,
                    df: f - base,
                    rot: k.rot,
                    x: k.x,
                    y: k.y,
                    interp: k.interp,
                    ...(k.direct ? { direct: true } : {}),
                });
            }
            if (!out.length) return false;
            useAnimationStore.setState({
                clip: { keys: out, span: last - base },
            });
            return true;
        }
        const bones = Bone.selection.size
            ? [...Bone.selection]
            : useObjectsStore
                  .getState()
                  .objects.filter((o): o is Bone => o instanceof Bone);
        for (const b of bones) {
            if (!b.alive) continue;
            out.push({
                boneId: b.id,
                name: b.name,
                df: 0,
                rot: b.poseRel,
                x: b.poseX,
                y: b.poseY,
                interp: "linear",
            });
        }
        // the IK constraints too (their target and pole are what really place the limbs): all of them, or the ones
        // whose chain contains a selected bone
        for (const ik of IKConstraint.all) {
            if (
                Bone.selection.size &&
                !Bone.selection.has(ik.boneA) &&
                !Bone.selection.has(ik.boneB)
            )
                continue;
            out.push({
                boneId: ik.id,
                name: ik.name,
                df: 0,
                rot: 0,
                x: ik.targetX,
                y: ik.targetY,
                px: ik.poleX,
                py: ik.poleY,
                interp: "linear",
                ik: true,
            });
        }
        if (!out.length) return false;
        useAnimationStore.setState({ clip: { keys: out, span: 0 } });
        return true;
    }

    /** the bone a flipped paste puts `name` on: the opposite-side bone, or the bone itself when it has none */
    private counterpart(boneId: string, name: string): Bone | null {
        const reg = this.builder?.registry;
        const self = reg?.get(boneId);
        // a partner made by Symmetrize wins over names
        if (self instanceof Bone && self.mirror) {
            const m = reg?.get(self.mirror);
            if (m instanceof Bone && m.alive) return m;
        }
        const other = flipName(name);
        if (other) {
            const found = useObjectsStore
                .getState()
                .objects.find(
                    (o): o is Bone =>
                        o instanceof Bone && o.alive && o.name === other,
                );
            if (found) return found;
        }
        return self instanceof Bone && self.alive ? self : null;
    }

    /** Ctrl+V pastes at the playhead; Ctrl+Shift+V pastes flipped onto the opposite-side bones */
    pasteClip(flip: boolean) {
        if (!animating() || !this.builder) return;
        const st = useAnimationStore.getState();
        const clip = st.clip;
        if (!clip) return;
        const at = Math.max(0, Math.round(st.frame));
        const tracks = copyTracks(st.tracks);
        const ids: string[] = [];
        let end = st.end;
        let moved = 0;
        const unpaired: string[] = [];
        const drivenBy: string[] = [];
        // Auto: mirror the whole paste (the bones on the centre line too) when the pairs are set up as mirror images
        let autoMirror = false;
        if (flip && st.flipMode === "auto") {
            let pairs = 0;
            let mirrored = 0;
            for (const c of clip.keys) {
                if (c.ik) continue;
                const src = this.builder.registry.get(c.boneId);
                const dst = this.counterpart(c.boneId, c.name);
                if (!(src instanceof Bone) || !dst || dst === src) continue;
                pairs++;
                if (looksMirrored(src, dst)) mirrored++;
            }
            autoMirror = pairs > 0 && mirrored * 2 >= pairs;
        }
        for (const c of clip.keys) {
            if (c.ik) {
                const other = flip ? flipName(c.name) : null;
                const srcIk = IKConstraint.all.find((q) => q.id === c.boneId);
                // the opposite IK: by name ("Leg IK L" -> "Leg IK R"), else the IK on the opposite-side bones
                let ik: IKConstraint | undefined =
                    (other && IKConstraint.all.find((q) => q.name === other)) ||
                    undefined;
                if (!ik && flip && srcIk) {
                    const a = this.counterpart(srcIk.boneA.id, srcIk.boneA.name);
                    if (a && a !== srcIk.boneA)
                        ik = IKConstraint.all.find((q) => q.boneA === a);
                }
                ik ??= srcIk;
                if (!ik) continue;
                if (flip && ik === srcIk && !unpaired.includes(c.name))
                    unpaired.push(c.name);
                const frame = at + c.df;
                end = Math.max(end, frame);
                let { x, y, px, py } = c;
                if (flip && (st.flipMode === "mirror" || autoMirror)) {
                    // the target and the pole are world points: mirror them across the symmetry line
                    let root: Bone = ik.boneA;
                    while (root.parent) root = root.parent;
                    const axis = Bone.symmetryAxis ?? root.baseX;
                    x = 2 * axis - x;
                    if (px !== undefined) px = 2 * axis - px;
                }
                tracks[ik.id] = putKey(tracks[ik.id] ?? [], {
                    frame,
                    rot: c.rot,
                    x,
                    y,
                    px,
                    py,
                    interp: c.interp,
                });
                ids.push(keyId(ik.id, frame));
                continue;
            }
            const reg = this.builder.registry.get(c.boneId);
            const target = flip
                ? this.counterpart(c.boneId, c.name)
                : reg instanceof Bone && reg.alive
                  ? reg
                  : null;
            if (!target) continue;
            if (flip) {
                const driver = IKConstraint.all.find(
                    (q) =>
                        (q.boneA === target || q.boneB === target) &&
                        (tracks[q.id]?.length ?? 0) > 0,
                );
                if (driver && !drivenBy.includes(driver.name))
                    drivenBy.push(driver.name);
                if (target.id !== c.boneId) moved++;
                else if (!unpaired.includes(c.name)) unpaired.push(c.name);
            }
            let { rot, x, y } = c;
            // mirror: the target does the mirror image (turns the other way). A child's x runs along its parent,
            // so only y flips; a root's x is across the world, so x flips.
            const linked =
                flip &&
                reg instanceof Bone &&
                reg.mirror === target.id;
            const mirrorIt =
                flip &&
                (linked || st.flipMode === "mirror" || autoMirror);
            if (mirrorIt) {
                rot = -rot;
                if (target.parent) y = -y;
                else x = -x;
            }
            const frame = at + c.df;
            end = Math.max(end, frame);
            tracks[target.id] = putKey(tracks[target.id] ?? [], {
                frame,
                rot,
                x,
                y,
                interp: c.interp,
                ...(c.direct ? { direct: true } : {}),
            });
            ids.push(keyId(target.id, frame));
        }
        if (!ids.length) return;
        if (flip) {
            const ikNote = drivenBy.length
                ? `Flip paste: ${drivenBy.join(", ")} has IK keys, and IK overrides the bones. Select the IK keys too when copying (or delete that IK's keys).`
                : "";
            const msg =
                ikNote ||
                (moved === 0
                    ? `Flip paste: no opposite-side bones found. Name bones with L/R or Left/Right (e.g. "Arm L" / "Arm R").`
                    : unpaired.length
                      ? `Flip paste: ${unpaired.join(", ")} has no opposite bone, pasted onto itself.`
                      : "");
            useAnimationStore.setState({ notice: msg });
            if (msg)
                setTimeout(
                    () => useAnimationStore.setState({ notice: "" }),
                    6000,
                );
        }
        if (end !== st.end) useAnimationStore.setState({ end });
        this.commit(tracks, ids);
    }

    /** change how the selected keys blend into the next key */
    setInterp(interp: Interp) {
        const st = useAnimationStore.getState();
        if (!st.selected.length) return;
        const sel = new Set(st.selected);
        const tracks: Tracks = {};
        for (const bid of Object.keys(st.tracks)) {
            tracks[bid] = st.tracks[bid].map((k) =>
                sel.has(keyId(bid, k.frame)) ? { ...k, interp } : { ...k },
            );
        }
        this.commit(tracks, st.selected);
    }

    /** selected keys: rotate straight to the next key's value (true) or the short way round (false) */
    setDirect(direct: boolean) {
        const st = useAnimationStore.getState();
        if (!st.selected.length) return;
        const sel = new Set(st.selected);
        const tracks: Tracks = {};
        for (const bid of Object.keys(st.tracks)) {
            tracks[bid] = st.tracks[bid].map((k) => {
                if (!sel.has(keyId(bid, k.frame))) return { ...k };
                const { direct: _old, ...rest } = k;
                return direct ? { ...rest, direct: true } : rest;
            });
        }
        this.commit(tracks, st.selected);
    }

    /** jump to the next (1) / previous (-1) key of the selected bones (of all bones when none is selected) */
    jumpKey(dir: 1 | -1) {
        const st = useAnimationStore.getState();
        const picked = [...Bone.selection].map((b) => b.id);
        const ids = picked.length ? picked : Object.keys(st.tracks);
        const cur = Math.round(st.frame);
        const frames: number[] = [];
        for (const id of ids)
            for (const k of st.tracks[id] ?? []) frames.push(k.frame);
        const pool = frames.filter((f) => (dir > 0 ? f > cur : f < cur));
        if (!pool.length) return;
        this.setFrame(dir > 0 ? Math.min(...pool) : Math.max(...pool));
    }

    // ---------- key selection (not part of undo) ----------

    selectKey(id: string, additive: boolean) {
        const cur = useAnimationStore.getState().selected;
        if (!additive) useAnimationStore.setState({ selected: [id] });
        else if (cur.includes(id))
            useAnimationStore.setState({
                selected: cur.filter((x) => x !== id),
            });
        else useAnimationStore.setState({ selected: [...cur, id] });
    }

    /** select every key (of every bone) that sits on `frame`; additive adds to the current selection */
    selectFrame(frame: number, additive = false) {
        const { tracks } = useAnimationStore.getState();
        const ids: string[] = [];
        for (const bid of Object.keys(tracks))
            if (tracks[bid].some((k) => k.frame === frame))
                ids.push(keyId(bid, frame));
        this.selectKeys(ids, additive);
    }

    clearSelection() {
        if (useAnimationStore.getState().selected.length)
            useAnimationStore.setState({ selected: [] });
    }

    // ---------- events ----------

    private commitEvents(events: AnimEvent[], selectedEvent: string | null) {
        events.sort((a, b) => a.frame - b.frame);
        useAnimationStore.setState({ events, selectedEvent });
        this.saveCurrent();
        this.touch();
    }

    /** add an event on the playhead (or on `frame`) and select it */
    addEvent(frame?: number) {
        const st = useAnimationStore.getState();
        const f = Math.max(0, Math.min(st.end, Math.round(frame ?? st.frame)));
        const e: AnimEvent = {
            id: `ev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            frame: f,
            name: "event",
            int: 0,
            float: 0,
            text: "",
            point: "",
        };
        this.commitEvents([...st.events, e], e.id);
        return e;
    }

    updateEvent(id: string, patch: Partial<Omit<AnimEvent, "id">>) {
        const st = useAnimationStore.getState();
        const events = st.events.map((e) => {
            if (e.id !== id) return e;
            const next = { ...e, ...patch };
            next.frame = Math.max(0, Math.min(st.end, Math.round(next.frame)));
            if (!next.name.trim()) next.name = e.name;
            return next;
        });
        this.commitEvents(events, st.selectedEvent);
    }

    deleteEvent(id: string) {
        const st = useAnimationStore.getState();
        this.commitEvents(
            st.events.filter((e) => e.id !== id),
            st.selectedEvent === id ? null : st.selectedEvent,
        );
    }

    selectEvent(id: string | null) {
        useAnimationStore.setState({
            selectedEvent: id,
            ...(id ? { selected: [], selectedFx: null } : {}),
        });
    }

    // ---------- effect clips ----------

    private commitFx(fx: FxClip[], selectedFx: string | null) {
        fx.sort((a, b) => a.frame - b.frame);
        useAnimationStore.setState({ fx, selectedFx });
        this.saveCurrent();
        this.touch();
    }

    /** start an effect at the playhead (or `frame`); `effect` = designer effect id, default the first one */
    addFx(frame?: number, effect?: string, lane?: number) {
        const st = useAnimationStore.getState();
        const fxId = effect ?? useEffectsStore.getState().effects[0]?.id;
        if (!fxId) {
            useAnimationStore.setState({
                notice: "Make an effect first (top bar: effects).",
            });
            setTimeout(() => useAnimationStore.setState({ notice: "" }), 5000);
            return null;
        }
        const f = Math.max(0, Math.min(st.end, Math.round(frame ?? st.frame)));
        // by default follow the selected bone, so "add an effect to the hand" is one click
        const sp = Bone.selectedPoint;
        const point = sp && sp.bone.alive ? sp.bone.points[sp.index] : null;
        const bone = Bone.active && Bone.active.alive ? Bone.active : null;
        const c: FxClip = {
            id: `fx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            frame: f,
            effect: fxId,
            kind: point ? "point" : bone ? "bone" : "world",
            target: point ? point.name : bone ? bone.id : "",
            x: 0,
            y: 0,
            scale: 1,
            rot: 0,
            tint: "",
            length: 0,
        };
        c.lane = lane ?? this.freeLane(st.fx, c);
        this.commitFx([...st.fx, c], c.id);
        useAnimationStore.setState({ selectedEvent: null, selected: [] });
        return c;
    }

    /** frames a clip occupies on the timeline (mirrors the timeline block) */
    fxExtent(c: FxClip) {
        if (c.length > 0) return c.length;
        const st = useAnimationStore.getState();
        const def = useEffectsStore.getState().effects.find((e) => e.id === c.effect);
        if (!def) return 1;
        if (def.type !== "trail" && def.mode === "burst")
            return Math.max(1, Math.round(def.lifeMax * st.fps));
        return def.duration > 0
            ? Math.max(1, Math.round(def.duration * st.fps))
            : Math.max(1, st.end - c.frame);
    }

    /** the first lane where `c` overlaps nothing */
    private freeLane(fx: FxClip[], c: FxClip) {
        const a0 = c.frame;
        const a1 = c.frame + this.fxExtent(c);
        for (let lane = 0; ; lane++) {
            const clash = fx.some(
                (o) =>
                    o.id !== c.id &&
                    (o.lane ?? 0) === lane &&
                    o.frame < a1 &&
                    o.frame + this.fxExtent(o) > a0,
            );
            if (!clash) return lane;
        }
    }

    updateFx(id: string, patch: Partial<Omit<FxClip, "id">>) {
        const st = useAnimationStore.getState();
        const fx = st.fx.map((c) => {
            if (c.id !== id) return c;
            const next = { ...c, ...patch };
            next.frame = Math.max(0, Math.min(st.end, Math.round(next.frame)));
            next.length = Math.max(0, Math.round(next.length));
            if (next.lane !== undefined) next.lane = Math.max(0, Math.round(next.lane));
            return next;
        });
        this.commitFx(fx, st.selectedFx);
    }

    deleteFx(id: string) {
        const st = useAnimationStore.getState();
        this.commitFx(
            st.fx.filter((c) => c.id !== id),
            st.selectedFx === id ? null : st.selectedFx,
        );
    }

    selectFx(id: string | null) {
        useAnimationStore.setState({
            selectedFx: id,
            ...(id ? { selected: [], selectedEvent: null } : {}),
        });
    }

    // ---------- undo / redo support ----------

    /** a copy of every animation (the open one is read from the working fields) and which one is open */
    snapshot(): AnimSnapshot {
        const st = useAnimationStore.getState();
        const animations: Record<string, AnimData> = {};
        for (const [name, d] of Object.entries(st.animations))
            animations[name] = copyAnimData(d);
        animations[st.currentName] = copyAnimData({
            fps: st.fps,
            end: st.end,
            loop: st.loop,
            tracks: st.tracks,
            events: st.events,
            fx: st.fx,
            body: st.animations[st.currentName]?.body,
        });
        return { currentName: st.currentName, animations };
    }

    load(snap: AnimSnapshot) {
        this.stop();
        const st = useAnimationStore.getState();
        const animations: Record<string, AnimData> = {};
        for (const [name, d] of Object.entries(snap.animations))
            animations[name] = copyAnimData(d);
        const currentName = animations[snap.currentName]
            ? snap.currentName
            : Object.keys(animations)[0];
        const cur = animations[currentName] ?? copyAnimData(DEFAULT_ANIM);
        const tracks = copyTracks(cur.tracks);
        const selected = st.selected.filter((id) => {
            const [bid, f] = parseId(id);
            return tracks[bid]?.some((k) => k.frame === f);
        });
        useAnimationStore.setState({
            animations,
            currentName,
            fps: cur.fps,
            end: cur.end,
            loop: cur.loop,
            tracks,
            events: cur.events,
            fx: cur.fx ?? [],
            selectedFx: (cur.fx ?? []).some((c) => c.id === st.selectedFx)
                ? st.selectedFx
                : null,
            selected,
            selectedEvent: cur.events.some((e) => e.id === st.selectedEvent)
                ? st.selectedEvent
                : null,
            frame: Math.min(st.frame, cur.end),
        });
        this.apply();
    }

    // ---------- helpers ----------

    private commit(tracks: Tracks, selected: string[]) {
        useAnimationStore.setState({ tracks, selected });
        this.saveCurrent();
        this.touch();
        this.apply();
    }

    /** tell the history (it listens to the object store) that something worth an undo step changed */
    private touch() {
        useObjectsStore.getState().bump();
    }
}

export const animation = new Animation();

