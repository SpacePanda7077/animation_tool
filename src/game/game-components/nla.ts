import { lerpAngle, lookAt, sample, type AnimData, type BodyKey, type AnimEvent, type FxClip, type Interp, type Key } from "./animation";
import { DEFAULT_LOOK, type Look } from "./look";

/**
 * NLA: sequences that combine whole animations. A sequence has tracks, a track holds strips, a strip plays one
 * animation (or part of it) at some place on the sequence's timeline.
 * Tracks are listed top to bottom; a track further UP overrides / adds on top of the ones below it.
 * Dependency light on purpose: the editor, the exporter and the tests all use it.
 */
export type BlendMode = "replace" | "add";

export type Strip = {
    id: string;
    /** name of the animation it plays */
    anim: string;
    /** frame of the sequence where it starts */
    start: number;
    /** the part of the animation that plays: frames inF .. outF */
    inF: number;
    outF: number;
    /** 1 = normal, 2 = twice as fast */
    speed: number;
    /** how many times the part plays in a row (may be fractional) */
    repeat: number;
    reverse: boolean;
    /** replace = blend toward its pose. add = its pose is added on top of what is below (rotation / offsets only) */
    blend: BlendMode;
    /** 0..1 */
    influence: number;
    /** frames (sequence time) to fade in / out */
    fadeIn: number;
    fadeOut: number;
    mute: boolean;
};

/** `cast` = the id of the imported character whose animations the strips play; missing = this project's own character */
export type NlaTrack = { id: string; name: string; mute: boolean; strips: Strip[]; cast?: string };

/** a keyed move of the whole character (added to its root bones; IK targets move with it) */
export type ActorKey = {
    id: string;
    frame: number;
    x: number;
    y: number;
    rot: number;
    /** size of the character in the shot (1 = normal). Shot only: not part of the baked animation. */
    scale: number;
    /** mirrored left-right in the shot (holds until the next key) */
    flip: boolean;
    interp: Interp;
};
/**
 * A key of a bone override on an imported character: what the bone does at `frame` INSTEAD of its animation
 * (rotation / x / y added to the setup pose, like an animation's own offsets), blended in by `mix` (0 = the
 * animation, 1 = this). The override only acts between its first and last key, so key a "release" (mix 0) to fade out.
 */
export type BoneKey = {
    id: string;
    frame: number;
    rot: number;
    x: number;
    y: number;
    mix: number;
    interp: Interp;
};
/** a keyed camera: the world point in the middle of the shot, zoom, roll (radians) */
export type CamKey = { id: string; frame: number; x: number; y: number; zoom: number; rot: number; interp: Interp };

/** a picture behind the character */
export type BgLayer = {
    id: string;
    name: string;
    /** data URL of the image */
    src: string;
    /** where its centre sits in the world, and its size multiplier */
    x: number;
    y: number;
    scale: number;
    /** 1 = moves with the world, 0 = glued to the screen, 0.5 = half speed (distant) */
    parallax: number;
    /** repeat sideways without end */
    tileX: boolean;
    hidden: boolean;
};

/**
 * A character imported into the movie from a saved project. It carries its own copy of the rig and animations
 * (`pack`, the same data a game export holds), so the movie plays even if the original project changes or is gone.
 */
export type CastMember = {
    id: string;
    name: string;
    /** the rig, parts, animations and pictures (ExportData); typed loosely so this file stays light */
    pack: unknown;
    /** keyed moves of the whole character in the shot */
    move: ActorKey[];
    /** bone overrides keyed over the animation (bone name -> keys sorted by frame; missing = none) */
    bones?: Record<string, BoneKey[]>;
    hidden: boolean;
    /** the project file it came from (for the list only) */
    source: string;
};

export type Sequence = {
    id: string;
    name: string;
    fps: number;
    loop: boolean;
    tracks: NlaTrack[];
    actor: ActorKey[];
    /** imported characters, drawn in this order after the project's own character (missing = none) */
    cast?: CastMember[];
    camera: CamKey[];
    follow: CamFollow;
    bg: { color: string; layers: BgLayer[] };
    /** size of the finished picture / video */
    width: number;
    height: number;
};

/** make the camera look at something: it follows a bone's position instead of using the camera keys' x / y */
export type CamFollow = {
    on: boolean;
    /** id of the bone to look at (the character = its root bone) */
    target: string;
    /** frames of the past the camera averages over: 0 = glued to it, higher = lazier, smoother */
    smooth: number;
    /** the camera sits this far from the target (also what dragging the camera changes while it follows) */
    offX: number;
    offY: number;
    /** follow sideways / up-down (a platformer camera follows X only) */
    followX: boolean;
    followY: boolean;
};

export const DEFAULT_FOLLOW: CamFollow = { on: false, target: "", smooth: 0, offX: 0, offY: 0, followX: true, followY: true };

export type Camera = { x: number; y: number; zoom: number; rot: number };

const ease = (k: { interp: Interp }, t: number) => (k.interp === "smooth" ? t * t * (3 - 2 * t) : t);

/** blend two numeric keys; `angle` fields take the short way round */
function blendKeys<T extends { frame: number; interp: Interp }>(keys: T[], f: number, num: (keyof T)[], angle: (keyof T)[]): T | null {
    const n = keys.length;
    if (!n) return null;
    if (f <= keys[0].frame) return keys[0];
    if (f >= keys[n - 1].frame) return keys[n - 1];
    let i = 0;
    while (keys[i + 1].frame <= f) i++;
    const a = keys[i];
    const b = keys[i + 1];
    if (a.interp === "step") return a;
    const t = ease(a, (f - a.frame) / (b.frame - a.frame));
    const out = { ...a };
    for (const k of num) (out[k] as number) = (a[k] as number) + ((b[k] as number) - (a[k] as number)) * t;
    for (const k of angle) (out[k] as number) = lerpAngle(a[k] as number, b[k] as number, t);
    return out;
}

export const actorAt = (keys: ActorKey[], f: number) => blendKeys(keys, f, ["x", "y", "scale"], ["rot"]);
export const cameraAt = (keys: CamKey[], f: number) => blendKeys(keys, f, ["x", "y", "zoom"], ["rot"]);

export type Kind = "bone" | "ik" | "look" | null;

export type Evaluated = {
    bones: Record<string, { rot: number; x: number; y: number }>;
    iks: Record<string, { x: number; y: number; px?: number; py?: number }>;
    looks: Record<string, Look>;
};

const EPS = 1e-6;

/** frames of the animation part (never 0) */
export const stripSpan = (s: Strip) => Math.max(1, s.outF - s.inF);
/** how long the strip lasts on the sequence timeline */
export const stripLength = (s: Strip) => (stripSpan(s) * Math.max(0.01, s.repeat)) / Math.max(0.01, s.speed);
export const stripEnd = (s: Strip) => s.start + stripLength(s);

/** last frame used by any strip */
export function sequenceEnd(seq: Sequence): number {
    let end = 0;
    for (const k of seq.actor ?? []) end = Math.max(end, k.frame);
    for (const k of seq.camera ?? []) end = Math.max(end, k.frame);
    for (const c of seq.cast ?? []) for (const k of c.move) end = Math.max(end, k.frame);
    for (const t of seq.tracks) for (const s of t.strips) end = Math.max(end, stripEnd(s));
    return Math.max(1, Math.ceil(end - EPS));
}

/** the animation frame a strip shows at sequence frame `g` (null when `g` is outside the strip) */
export function localFrame(s: Strip, g: number): number | null {
    const len = stripLength(s);
    if (g < s.start - EPS || g > s.start + len + EPS) return null;
    const span = stripSpan(s);
    const total = span * Math.max(0.01, s.repeat);
    const u = Math.min(total, Math.max(0, (g - s.start) * s.speed));
    let r = u % span;
    if (r < EPS && u > EPS && u >= total - EPS) r = span; // the very end shows the last frame
    if (s.reverse) r = span - r;
    return s.inF + r;
}

/** 0..1 strength of the strip at `g` (influence times the fades) */
export function stripWeight(s: Strip, g: number): number {
    let w = Math.min(1, Math.max(0, s.influence));
    if (s.fadeIn > 0) w *= Math.min(1, Math.max(0, (g - s.start) / s.fadeIn));
    if (s.fadeOut > 0) w *= Math.min(1, Math.max(0, (stripEnd(s) - g) / s.fadeOut));
    return w;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Evaluate the sequence at frame `g`. Only the things a strip animates appear in the result. */
export function evaluate(
    seq: Sequence,
    anims: Record<string, AnimData>,
    g: number,
    kindOf: (id: string) => Kind,
    /** ids of the root bones: the character's own move is added to them */
    roots: string[] = [],
): Evaluated {
    const out: Evaluated = { bones: {}, iks: {}, looks: {} };
    const sololess = seq.tracks.filter((t) => !t.cast);
    // bottom track first, so the top one ends up on top
    for (let ti = sololess.length - 1; ti >= 0; ti--) {
        const track = sololess[ti];
        if (track.mute) continue;
        for (const s of track.strips) {
            if (s.mute) continue;
            const data = anims[s.anim];
            if (!data) continue;
            const lf = localFrame(s, g);
            if (lf === null) continue;
            const w = stripWeight(s, g);
            if (w <= 0) continue;
            for (const id of Object.keys(data.tracks)) {
                const keys = data.tracks[id];
                if (!keys.length) continue;
                const kind = kindOf(id);
                if (kind === "bone") {
                    const p = sample(keys, lf)!;
                    const cur = out.bones[id] ?? { rot: 0, x: 0, y: 0 };
                    out.bones[id] =
                        s.blend === "add"
                            ? { rot: cur.rot + p.rot * w, x: cur.x + p.x * w, y: cur.y + p.y * w }
                            : {
                                  rot: lerpAngle(cur.rot, p.rot, w),
                                  x: lerp(cur.x, p.x, w),
                                  y: lerp(cur.y, p.y, w),
                              };
                } else if (kind === "ik") {
                    const p = sample(keys, lf)!;
                    const cur = out.iks[id];
                    if (!cur) out.iks[id] = { x: p.x, y: p.y, px: p.px, py: p.py };
                    else
                        out.iks[id] = {
                            x: lerp(cur.x, p.x, w),
                            y: lerp(cur.y, p.y, w),
                            px: cur.px !== undefined && p.px !== undefined ? lerp(cur.px, p.px, w) : (p.px ?? cur.px),
                            py: cur.py !== undefined && p.py !== undefined ? lerp(cur.py, p.py, w) : (p.py ?? cur.py),
                        };
                } else if (kind === "look") {
                    const p = lookAt(keys, lf);
                    const cur = out.looks[id] ?? { ...DEFAULT_LOOK };
                    out.looks[id] = {
                        sx: lerp(cur.sx, p.sx, w),
                        sy: lerp(cur.sy, p.sy, w),
                        alpha: lerp(cur.alpha, p.alpha, w),
                        flash: lerp(cur.flash, p.flash, w),
                        tint: w >= 0.5 || p.flash > cur.flash ? p.tint : cur.tint,
                        img: w >= 0.5 ? p.img : cur.img,
                    };
                }
            }
        }
    }
    const a = seq.actor?.length ? actorAt(seq.actor, g) : null;
    if (a) {
        for (const id of roots) {
            const cur = out.bones[id] ?? { rot: 0, x: 0, y: 0 };
            out.bones[id] = { rot: cur.rot + a.rot, x: cur.x + a.x, y: cur.y + a.y };
        }
        // IK targets live in the world: they travel with the character
        for (const id of Object.keys(out.iks)) {
            const p = out.iks[id];
            out.iks[id] = { ...p, x: p.x + a.x, y: p.y + a.y, px: p.px === undefined ? p.px : p.px + a.x, py: p.py === undefined ? p.py : p.py + a.y };
        }
    }
    return out;
}

const same = (a: Key, b: Key) =>
    Math.abs(a.rot - b.rot) < 1e-5 &&
    Math.abs(a.x - b.x) < 1e-4 &&
    Math.abs(a.y - b.y) < 1e-4 &&
    Math.abs((a.px ?? 0) - (b.px ?? 0)) < 1e-4 &&
    Math.abs((a.py ?? 0) - (b.py ?? 0)) < 1e-4 &&
    a.tint === b.tint &&
    a.img === b.img;

/** drop keys that sit on a straight, unchanging line between their neighbours (they carry no information) */
function prune(keys: Key[]): Key[] {
    return keys.filter((k, i) => i === 0 || i === keys.length - 1 || !(same(keys[i - 1], k) && same(k, keys[i + 1])));
}

/** where strip-animation frame `lf` (inside inF..outF) lands on the sequence timeline in cycle `c`, or null if cut off */
function mapFrame(s: Strip, lf: number, c: number): number | null {
    if (lf < s.inF - EPS || lf > s.outF + EPS) return null;
    const span = stripSpan(s);
    let r = lf - s.inF;
    if (s.reverse) r = span - r;
    const u = c * span + r;
    if (u > span * Math.max(0.01, s.repeat) + EPS) return null;
    return s.start + u / Math.max(0.01, s.speed);
}

let bakeCounter = 1;

/**
 * Turn a sequence into an ordinary animation (a key on every frame, the events and effect clips of the strips
 * placed where they now happen). Exporters and the game need nothing new for it.
 */
export function bakeSequence(
    seq: Sequence,
    anims: Record<string, AnimData>,
    kindOf: (id: string) => Kind,
    roots: string[] = [],
): AnimData {
    const end = sequenceEnd(seq);
    const tracks: Record<string, Key[]> = {};
    const looks = new Set<string>();
    for (let f = 0; f <= end; f++) {
        const ev = evaluate(seq, anims, f, kindOf, roots);
        for (const [id, p] of Object.entries(ev.bones)) {
            (tracks[id] ??= []).push({ frame: f, rot: p.rot, x: p.x, y: p.y, interp: "linear" });
        }
        for (const [id, p] of Object.entries(ev.iks)) {
            (tracks[id] ??= []).push({ frame: f, rot: 0, x: p.x, y: p.y, px: p.px, py: p.py, interp: "linear" });
        }
        for (const [id, l] of Object.entries(ev.looks)) {
            looks.add(id);
            (tracks[id] ??= []).push({
                frame: f,
                rot: 0,
                x: l.sx,
                y: l.sy,
                px: l.alpha,
                py: l.flash,
                tint: l.tint,
                img: l.img || undefined,
                interp: "linear",
            });
        }
    }
    for (const id of Object.keys(tracks)) tracks[id] = prune(tracks[id]);

    const events: AnimEvent[] = [];
    const fx: FxClip[] = [];
    seq.tracks.forEach((t) => {
        if (t.mute || t.cast) return;
        for (const s of t.strips) {
            const data = anims[s.anim];
            if (s.mute || !data) continue;
            const cycles = Math.ceil(Math.max(0.01, s.repeat) - EPS);
            for (let c = 0; c < cycles; c++) {
                for (const e of data.events) {
                    const g = mapFrame(s, e.frame, c);
                    if (g !== null) events.push({ ...e, id: `ev-nla-${bakeCounter++}`, frame: Math.round(g) });
                }
                for (const clip of data.fx ?? []) {
                    const g = mapFrame(s, clip.frame, c);
                    if (g === null) continue;
                    const k = 1 / Math.max(0.01, s.speed);
                    fx.push({
                        ...clip,
                        id: `fx-nla-${bakeCounter++}`,
                        frame: Math.round(g),
                        length: clip.length > 0 ? Math.max(1, Math.round(clip.length * k)) : 0,
                        keys: clip.keys
                            ? Object.fromEntries(
                                  Object.entries(clip.keys).map(([n, arr]) => [
                                      n,
                                      arr.map((q) => ({ ...q, t: q.t * k })),
                                  ]),
                              )
                            : undefined,
                    });
                }
            }
        }
    });
    // size / mirroring of the whole character, a key on every frame it differs
    const body: BodyKey[] = [];
    if (seq.actor?.some((k) => k.scale !== 1 || k.flip)) {
        for (let f = 0; f <= end; f++) {
            const a = actorAt(seq.actor, f)!;
            const cur = { frame: f, scale: a.scale, flip: a.flip };
            const p = body[body.length - 1];
            const q = body[body.length - 2];
            // a key that continues the straight line of the two before it carries nothing new
            if (p && q && p.flip === cur.flip && q.flip === cur.flip && Math.abs(p.scale - q.scale) < 1e-4 && Math.abs(cur.scale - p.scale) < 1e-4) body.pop();
            body.push(cur);
        }
    }
    events.sort((a, b) => a.frame - b.frame);
    fx.sort((a, b) => a.frame - b.frame);
    // editor-only lanes: stack overlapping clips greedily so the baked animation opens tidily
    const laneEnds: number[] = [];
    for (const c of fx) {
        const len = c.length > 0 ? c.length : 12;
        let lane = laneEnds.findIndex((e) => e <= c.frame);
        if (lane < 0) lane = laneEnds.length;
        laneEnds[lane] = c.frame + len;
        c.lane = lane;
    }
    void looks;
    return { fps: seq.fps, end, loop: seq.loop, tracks, events, fx, ...(body.length ? { body } : {}) };
}
