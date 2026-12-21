/**
 * Runs the effect clips of the current animation at the playhead, for the editor (the pose canvas and the preview).
 * Scrubbing is deterministic: a clip is re-simulated from its start frame up to the playhead, with the emitter
 * following its bone / point through the animation. Playing forward only steps what is already running.
 */
import { createSim, type EffectDef, type Origin, type Sim } from "./effect";
import { useEffectsStore } from "../store/effects-store";
import { useObjectsStore } from "../store/object-store";
import {
    sample,
    useAnimationStore,
    type FxClip,
    type Tracks,
} from "../game/game-components/animation";
import { Bone } from "../game/game-components/objects/objetcs/Bone";
import { skeleton, type PreviewBone } from "../game/game-components/preview";
import { defAt, transformAt } from "./clip";

const STEP = 1 / 60;
const DEG = Math.PI / 180;

/** an animation's clips and the motion they follow (the open animation by default, or any saved one) */
export type ClipSource = {
    name: string;
    fps: number;
    end: number;
    tracks: Tracks;
    fx: FxClip[];
    /**
     * Imported characters (movie): their effects and where an emitter is come from the character's own data instead
     * of the editor's. `defs` replaces the effect list, `origin` places a clip's emitter at a frame, `sig` changes
     * whenever the motion does (so cached runs restart).
     */
    defs?: EffectDef[];
    origin?: (clip: FxClip, frame: number) => Origin | null;
    sig?: string;
};

export type Playing = { sim: Sim; origin: Origin; tint?: string };

type Runner = {
    sig: string;
    sim: Sim;
    /** seconds simulated so far */
    t: number;
};

/** a stable number from a string, for the effect's random seed */
const seedOf = (s: string) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
};

/** the effect as this clip plays it: never loops, a stream stops after its window */
export function clipDef(def: EffectDef, clip: FxClip, fps: number, end: number): EffectDef {
    const d: EffectDef = { ...def, loop: false };
    if (d.mode === "stream" || d.type === "trail") {
        if (clip.length > 0) d.duration = clip.length / fps;
        else if (d.duration <= 0) d.duration = Math.max(0.01, (end - clip.frame) / fps);
    }
    return d;
}

const lerpAngle = (a: number, b: number, t: number) => {
    const TAU = Math.PI * 2;
    let d = (b - a) % TAU;
    if (d > Math.PI) d -= TAU;
    else if (d < -Math.PI) d += TAU;
    return a + d * t;
};

export class FxPlayer {
    private runners = new Map<string, Runner>();
    /** skeleton at whole frames, cleared when anything that moves the skeleton changes */
    private skel = new Map<number, Map<Bone, PreviewBone>>();
    private skelSig = "";

    private tracks: Tracks = {};

    private skeletonAt(frame: number, tracksSig: string) {
        if (tracksSig !== this.skelSig) {
            this.skelSig = tracksSig;
            this.skel.clear();
        }
        let m = this.skel.get(frame);
        if (!m) {
            const tracks = this.tracks;
            const bones = useObjectsStore
                .getState()
                .objects.filter((o): o is Bone => o instanceof Bone && o.alive);
            m = skeleton(bones, (b) => {
                const s = tracks[b.id] ? sample(tracks[b.id], frame) : null;
                return s ?? { rot: 0, x: 0, y: 0 };
            });
            this.skel.set(frame, m);
        }
        return m;
    }

    /** where the clip's emitter is at an animation frame (null = its bone / point doesn't exist) */
    private originAt(clip: FxClip, frame: number, tracksSig: string): Origin | null {
        // keyed offset / scale / rotation at this moment of the clip
        const tr = transformAt(clip, frame - clip.frame);
        const rot0 = tr.rot * DEG;
        if (clip.kind === "world")
            return { x: tr.x, y: tr.y, rot: rot0, scale: tr.scale };
        // the pose between two whole frames: blend the two neighbours
        const f0 = Math.floor(frame);
        const f1 = Math.ceil(frame);
        const at = (f: number) => {
            const sk = this.skeletonAt(f, tracksSig);
            let bone: Bone | undefined;
            let px = 0;
            let py = 0;
            let prot = 0;
            if (clip.kind === "bone" || clip.kind === "tip") {
                bone = [...sk.keys()].find((b) => b.id === clip.target);
            } else {
                for (const b of sk.keys()) {
                    const p = b.points.find((q) => q.name === clip.target);
                    if (p) {
                        bone = b;
                        px = p.x;
                        py = p.y;
                        prot = p.rot;
                        break;
                    }
                }
            }
            const tf = bone && sk.get(bone);
            if (!tf) return null;
            if (clip.kind === "tip") return { x: tf.tipX, y: tf.tipY, rot: tf.rot };
            const c = Math.cos(tf.rot);
            const s = Math.sin(tf.rot);
            return {
                x: tf.x + px * c - py * s,
                y: tf.y + px * s + py * c,
                rot: tf.rot + prot,
            };
        };
        const a = at(f0);
        if (!a) return null;
        let o = a;
        if (f1 !== f0) {
            const b = at(f1);
            if (b) {
                const t = frame - f0;
                o = {
                    x: a.x + (b.x - a.x) * t,
                    y: a.y + (b.y - a.y) * t,
                    rot: lerpAngle(a.rot, b.rot, t),
                };
            }
        }
        // the clip's own offset, in the target's rotated frame
        const c = Math.cos(o.rot);
        const s = Math.sin(o.rot);
        return {
            x: o.x + (tr.x * c - tr.y * s) * tr.scale,
            y: o.y + (tr.x * s + tr.y * c) * tr.scale,
            rot: o.rot + rot0,
            scale: tr.scale,
        };
    }

    /** everything playing at `frame` (a whole or fractional animation frame) */
    at(frame: number, source?: ClipSource): Playing[] {
        const st = useAnimationStore.getState();
        const an: ClipSource = source ?? {
            name: st.currentName,
            fps: st.fps,
            end: st.end,
            tracks: st.tracks,
            fx: st.fx,
        };
        this.tracks = an.tracks;
        if (!an.fx.length) {
            this.runners.clear();
            return [];
        }
        const effects = an.defs ?? useEffectsStore.getState().effects;
        // anything that changes the skeleton's motion invalidates the cached runs
        const tracksSig = an.origin
            ? `${an.name}|${an.fps}|${an.sig ?? ""}`
            : `${an.name}|${an.fps}|${idOf(an.tracks)}|${setupSig()}`;
        const originOf = (clip: FxClip, f: number) => (an.origin ? an.origin(clip, f) : this.originAt(clip, f, tracksSig));
        const out: Playing[] = [];
        const alive = new Set<string>();
        for (const clip of an.fx) {
            if (frame < clip.frame) continue;
            const def = effects.find((e) => e.id === clip.effect);
            if (!def) continue;
            const d = clipDef(def, clip, an.fps, an.end);
            const sig = `${JSON.stringify(clip)}|${JSON.stringify(d)}|${tracksSig}|${an.end}`;
            let r = this.runners.get(clip.id);
            const want = (frame - clip.frame) / an.fps;
            // a burst with a duration is shown for that long, then cut
            if (def.type !== "trail" && def.mode === "burst" && clip.length > 0 && want >= clip.length / an.fps) {
                this.runners.delete(clip.id);
                continue;
            }
            if (!r || r.sig !== sig || want < r.t - 1e-6) {
                r = { sig, sim: createSim(d, seedOf(clip.id)), t: 0 };
                this.runners.set(clip.id, r);
            }
            alive.add(clip.id);
            // step up to the playhead, the emitter following its target through the animation
            while (r.t + STEP / 2 < want) {
                const tf = (r.t + STEP) * an.fps;
                const o = originOf(clip, clip.frame + tf);
                if (!o) break;
                // keyed parameters: the effect as it is at this moment
                r.sim.def = defAt(d, clip, tf);
                r.sim.step(STEP, o);
                r.t += STEP;
            }
            const origin = originOf(clip, frame);
            if (origin && r.sim.particles.length)
                out.push({
                    sim: r.sim,
                    origin,
                    tint: transformAt(clip, frame - clip.frame).tint || undefined,
                });
        }
        for (const id of [...this.runners.keys()])
            if (!alive.has(id)) this.runners.delete(id);
        return out;
    }
}

const ids = new WeakMap<object, number>();
let idCounter = 0;
const idOf = (o: object) => {
    let n = ids.get(o);
    if (!n) ids.set(o, (n = ++idCounter));
    return n;
};

/** the numbers that define the setup skeleton (so editing a bone restarts the cached runs) */
const setupSig = () =>
    [...Bone.all]
        .filter((b) => b.alive)
        .map(
            (b) =>
                `${b.id}:${b.rel}:${b.baseX}:${b.baseY}:${b.offX}:${b.offY}:${b.length}:${b.points.map((p) => `${p.name}${p.x}${p.y}${p.rot}`).join()}`,
        )
        .join("|");

/** one shared player for the editor */
export const fxPlayer = new FxPlayer();
