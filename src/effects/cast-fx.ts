/**
 * The effects of an imported character in a movie: the effect clips of the animations its strips play, laid on the
 * sequence's timeline, with their emitters following the character's own skeleton.
 */
import type { ExportData, ExportFxClip } from "../export/format";
import { castFrame, packOf } from "../game/game-components/cast";
import type { FxClip } from "../game/game-components/animation";
import { sequenceEnd, stripEnd, type CastMember, type Sequence } from "../game/game-components/nla";
import type { EffectDef, Origin } from "./effect";
import { transformAt } from "./clip";
import type { ClipSource } from "./player";

const DEG = Math.PI / 180;

/** an exported clip as the editor's player wants it (rotation in degrees, key times in frames) */
function toClip(c: ExportFxClip, id: string, frame: number, speed: number): FxClip {
    const keys: NonNullable<FxClip["keys"]> = {};
    for (const [k, list] of Object.entries(c.keys ?? {})) {
        const name = k === "rotation" ? "rot" : k;
        keys[name] = list.map((q) => ({
            t: q.frame / speed,
            v: k === "rotation" && typeof q.value === "number" ? q.value / DEG : q.value,
        }));
    }
    return {
        id,
        frame,
        effect: c.effect,
        kind: c.kind,
        target: c.target ?? "",
        x: c.x,
        y: c.y,
        scale: c.scale,
        rot: c.rotation / DEG,
        tint: c.tint ?? "",
        length: (c.length ?? 0) / speed,
        ...(Object.keys(keys).length ? { keys } : {}),
        ...(c.overrides ? { overrides: c.overrides } : {}),
    };
}

const cache = new WeakMap<Sequence, Map<string, ClipSource>>();
const uids = new WeakMap<Sequence, number>();
let uidN = 0;
/** a new number for every edited copy of the sequence, so running effects restart when the motion may have changed */
const uidOf = (s: Sequence) => {
    let n = uids.get(s);
    if (!n) uids.set(s, (n = ++uidN));
    return n;
};

/** the clips and emitter placement of one character, or null when it has no effects in the movie */
export function castFxSource(m: CastMember, seq: Sequence): ClipSource | null {
    let per = cache.get(seq);
    if (!per) cache.set(seq, (per = new Map()));
    if (per.has(m.id)) return per.get(m.id) ?? null;

    const data: ExportData = packOf(m);
    const clips: FxClip[] = [];
    for (const t of seq.tracks) {
        if (t.cast !== m.id || t.mute) continue;
        for (const s of t.strips) {
            if (s.mute || s.reverse) continue;
            const anim = data.animations?.[s.anim];
            if (!anim?.effects?.length) continue;
            const cycle = (s.outF - s.inF) / s.speed;
            if (cycle <= 0) continue;
            const end = stripEnd(s);
            for (let k = 0; k < Math.ceil(s.repeat - 1e-6); k++)
                anim.effects.forEach((c, i) => {
                    if (c.frame < s.inF || c.frame >= s.outF) return;
                    const g0 = s.start + k * cycle + (c.frame - s.inF) / s.speed;
                    if (g0 >= end - 1e-6) return;
                    clips.push(toClip(c, `${s.id}:${k}:${i}`, g0, s.speed));
                });
        }
    }
    if (!clips.length) {
        per.set(m.id, null as never);
        return null;
    }
    clips.sort((a, b) => a.frame - b.frame);

    const defs: EffectDef[] = (data.effects ?? []).map((e) => ({ ...e, id: e.name }) as EffectDef);
    const sig = `${m.id}|${uidOf(seq)}`;
    const posed = new Map<number, ReturnType<typeof castFrame>>();
    const poseAt = (f: number) => {
        let p = posed.get(f);
        if (!p) {
            p = castFrame(m, seq, f);
            posed.set(f, p);
        }
        return p;
    };
    const boneAt = (name: string, f: number) => poseAt(f).bones[name];

    const originAt = (clip: FxClip, frame: number): Origin | null => {
        const tr = transformAt(clip, frame - clip.frame);
        const rot0 = tr.rot * DEG;
        if (clip.kind === "world") return { x: tr.x, y: tr.y, rot: rot0, scale: tr.scale };
        const at = (f: number) => {
            let bone = clip.target;
            let px = 0;
            let py = 0;
            let prot = 0;
            if (clip.kind === "point") {
                const p = data.points?.find((q) => q.name === clip.target);
                if (!p) return null;
                bone = p.bone;
                px = p.x;
                py = p.y;
                prot = p.rotation;
            }
            const tf = boneAt(bone, f);
            if (!tf) return null;
            if (clip.kind === "tip") return { x: tf.tipX, y: tf.tipY, rot: tf.rotation };
            const c = Math.cos(tf.rotation);
            const s = Math.sin(tf.rotation);
            return { x: tf.x + px * c - py * s, y: tf.y + px * s + py * c, rot: tf.rotation + prot };
        };
        const f0 = Math.floor(frame);
        const a = at(f0);
        if (!a) return null;
        let o = a;
        if (Math.ceil(frame) !== f0) {
            const b = at(Math.ceil(frame));
            if (b) {
                const t = frame - f0;
                let d = (b.rot - a.rot) % (Math.PI * 2);
                if (d > Math.PI) d -= Math.PI * 2;
                else if (d < -Math.PI) d += Math.PI * 2;
                o = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, rot: a.rot + d * t };
            }
        }
        const c = Math.cos(o.rot);
        const s = Math.sin(o.rot);
        return {
            x: o.x + (tr.x * c - tr.y * s) * tr.scale,
            y: o.y + (tr.x * s + tr.y * c) * tr.scale,
            rot: o.rot + rot0,
            scale: tr.scale,
        };
    };

    const src: ClipSource = {
        name: `cast:${m.id}`,
        fps: seq.fps,
        end: Math.max(1, sequenceEnd(seq)),
        tracks: {},
        fx: clips,
        defs,
        origin: originAt,
        sig,
    };
    per.set(m.id, src);
    return src;
}
