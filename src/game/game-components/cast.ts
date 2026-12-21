/**
 * Imported characters of a movie, played straight from their pack (the data a game export holds) with the export
 * runtime: no editor objects, so any number of characters can stand on one stage.
 * Pure on purpose (no Phaser, no stores): the editor, the video export and the tests all use it.
 */
import type { ExportAnimation, ExportData } from "../../export/format";
import { sampleKeys, solve, type PoseControl, type SolvedBone, type SolvedPart } from "../../export/runtime";
import {
    actorAt,
    localFrame,
    stripWeight,
    type BoneKey,
    type CastMember,
    type Sequence,
} from "./nla";
import type { Look } from "./look";
import type { PreviewPart } from "./preview";

export const packOf = (m: CastMember) => m.pack as ExportData;

/** the animations of a character: name and last frame */
export function packAnimations(m: CastMember): { name: string; end: number }[] {
    const anims = packOf(m)?.animations ?? {};
    return Object.keys(anims).map((name) => ({ name, end: Math.max(1, anims[name].end) }));
}

const TAU = Math.PI * 2;
function lerpAngle(a: number, b: number, t: number): number {
    let d = (b - a) % TAU;
    if (d > Math.PI) d -= TAU;
    else if (d < -Math.PI) d += TAU;
    return a + d * t;
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** a bone's override at sequence frame g (null = none acts there) */
export function boneKeyAt(keys: BoneKey[] | undefined, g: number): { rot: number; x: number; y: number; mix: number } | null {
    if (!keys?.length || g < keys[0].frame || g > keys[keys.length - 1].frame) return null;
    let i = 0;
    while (i + 1 < keys.length && keys[i + 1].frame <= g) i++;
    const a = keys[i];
    const b = keys[i + 1];
    if (!b || a.interp === "step") return { rot: a.rot, x: a.x, y: a.y, mix: a.mix };
    let t = (g - a.frame) / Math.max(1e-6, b.frame - a.frame);
    if (a.interp === "smooth") t = t * t * (3 - 2 * t);
    return {
        rot: lerpAngle(a.rot, b.rot, t),
        x: lerp(a.x, b.x, t),
        y: lerp(a.y, b.y, t),
        mix: lerp(a.mix, b.mix, t),
    };
}

export type CastFrame = {
    /** every bone's offset from its setup pose at this frame (animation + overrides), what the keys of a bone start from */
    local: Record<string, { rotation: number; x: number; y: number }>;
    bones: Record<string, SolvedBone>;
    parts: SolvedPart[];
    /** the root bone's pivot (what the character's own move, size and mirroring turn around) */
    root: { x: number; y: number };
};

const MIX = "__movie__";

/** the character at sequence frame `g`: its strips blended (top track wins), then solved on its skeleton */
export function castFrame(m: CastMember, seq: Sequence, g: number): CastFrame {
    const data = packOf(m);
    const cur: Record<string, { rotation: number; x: number; y: number }> = {};
    // the strip whose look keys (smears, flashes) are shown: the top-most one playing
    let lookAnim: ExportAnimation | undefined;
    let lookFrame = 0;

    const tracks = seq.tracks.filter((t) => t.cast === m.id);
    // bottom track first, so the top one ends up on top
    for (let ti = tracks.length - 1; ti >= 0; ti--) {
        const track = tracks[ti];
        if (track.mute) continue;
        for (const s of track.strips) {
            if (s.mute) continue;
            const anim = data.animations?.[s.anim];
            if (!anim) continue;
            const lf = localFrame(s, g);
            if (lf === null) continue;
            const w = stripWeight(s, g);
            if (w <= 0) continue;
            if (anim.look) {
                lookAnim = anim;
                lookFrame = lf;
            }
            for (const name of Object.keys(anim.bones)) {
                const p = sampleKeys(anim.bones[name], lf);
                if (!p) continue;
                const c = cur[name] ?? { rotation: 0, x: 0, y: 0 };
                cur[name] =
                    s.blend === "add"
                        ? { rotation: c.rotation + p.rotation * w, x: c.x + p.x * w, y: c.y + p.y * w }
                        : {
                              rotation: lerpAngle(c.rotation, p.rotation, w),
                              x: lerp(c.x, p.x, w),
                              y: lerp(c.y, p.y, w),
                          };
            }
        }
    }

    // bone overrides (keyed by hand on top of the animation)
    for (const [name, keys] of Object.entries(m.bones ?? {})) {
        const o = boneKeyAt(keys, g);
        if (!o || o.mix <= 0) continue;
        const c = cur[name] ?? { rotation: 0, x: 0, y: 0 };
        cur[name] = {
            rotation: lerpAngle(c.rotation, o.rot, Math.min(1, o.mix)),
            x: lerp(c.x, o.x, Math.min(1, o.mix)),
            y: lerp(c.y, o.y, Math.min(1, o.mix)),
        };
    }

    // the blended offsets drive the skeleton; the top strip's animation only supplies the look keys (smears, flashes)
    const control: PoseControl = {
        delta: (_i, bone, out) => {
            const d = cur[bone.name];
            if (d) {
                out.rotation = d.rotation;
                out.x = d.x;
                out.y = d.y;
            }
        },
    };
    const posed = lookAnim
        ? solve(
              { ...data, animations: { ...data.animations, [MIX]: { ...lookAnim, bones: {}, body: undefined } } },
              MIX,
              lookFrame,
              undefined,
              control,
          )
        : solve(data, null, 0, undefined, control);
    const parts = posed.parts;

    let root = { x: 0, y: 0 };
    for (const b of data.bones)
        if (!b.parent) {
            const sb = posed.bones[b.name];
            if (sb) root = { x: sb.x, y: sb.y };
            break;
        }
    return { local: cur, bones: posed.bones, parts, root };
}

/** where the character's own move puts it (null = no keys: it stays where it was made) */
export const castMoveAt = (m: CastMember, g: number) => (m.move.length ? actorAt(m.move, g) : null);

const hex = (c: string) => {
    const n = parseInt((c || "#ffffff").replace("#", ""), 16);
    return Number.isFinite(n) ? n : 0xffffff;
};

/** the key of a picture of the cast, for the image lookup (the pack's image names can clash between characters) */
export const castTexture = (m: CastMember, image: string) => `${m.id}|${image}`;

/** the parts ready for drawPreview */
export function castPreviewParts(m: CastMember, f: CastFrame): PreviewPart[] {
    const out: PreviewPart[] = [];
    for (const p of f.parts) {
        if (!p.visible) continue;
        const look: Look | null = p.look
            ? { sx: p.look.sx, sy: p.look.sy, alpha: p.look.alpha, flash: p.look.flash, tint: p.look.tint, img: p.look.image }
            : null;
        const texture = castTexture(m, p.look?.image || p.image || "");
        if (p.type === "mesh" && p.vertices && p.indices) {
            out.push({
                kind: "mesh",
                texture,
                points: p.vertices.map((v) => ({ x: v.x, y: v.y })),
                uvs: p.vertices.map((v) => ({ u: v.u, v: v.v })),
                indices: p.indices,
                cx: p.x,
                cy: p.y,
                rot: p.rotation,
                look,
            });
        } else {
            out.push({
                kind: p.type === "rect" ? "rect" : "sprite",
                texture,
                x: p.x,
                y: p.y,
                rot: p.rotation,
                width: p.width,
                height: p.height,
                color: hex(p.color),
                look,
            });
        }
    }
    return out;
}

/** the setup-pose box of a character, for placing it on the stage */
export function castBox(m: CastMember, seq: Sequence): { x0: number; y0: number; x1: number; y1: number } | null {
    const f = castFrame(m, seq, 0);
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const b of Object.values(f.bones)) {
        for (const [x, y] of [
            [b.x, b.y],
            [b.tipX, b.tipY],
        ]) {
            box.x0 = Math.min(box.x0, x);
            box.y0 = Math.min(box.y0, y);
            box.x1 = Math.max(box.x1, x);
            box.y1 = Math.max(box.y1, y);
        }
    }
    return isFinite(box.x0) ? box : null;
}
