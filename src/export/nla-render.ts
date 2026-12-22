import { lookAt, sample, type AnimData } from "../game/game-components/animation";
import { actorAt, cameraAt, sequenceEnd, type Camera, type CastMember, type Sequence } from "../game/game-components/nla";
import { castFrame, castMoveAt, castPreviewParts, packOf } from "../game/game-components/cast";
import { castFxSource } from "../effects/cast-fx";
import { drawPreview, previewScene, stretched, type PreviewPart } from "../game/game-components/preview";
import { FxPlayer, type ClipSource } from "../effects/player";
import { drawEffect } from "../effects/effect";
import { Rect } from "../game/game-components/objects/objetcs/Rect";
import { useObjectsStore } from "../store/object-store";
import { bakedOf } from "../store/nla-store";
import { encodeGif } from "./gif";

/**
 * Draws one picture of a sequence: background, then the character and its effects seen through the camera.
 * The NLA viewport and the video / GIF export both use it, so what you see is what you get.
 */

const images = new Map<string, HTMLImageElement>();
/** a decoded background image, or null while it still loads */
export function bgImage(src: string): HTMLImageElement | null {
    let img = images.get(src);
    if (!img) {
        img = new Image();
        img.src = src;
        images.set(src, img);
    }
    return img.complete && img.naturalWidth ? img : null;
}

/** wait until every background picture of the sequence is decoded (before exporting) */
export async function loadBackgrounds(seq: Sequence) {
    for (const l of seq.bg.layers) {
        bgImage(l.src);
        try {
            await images.get(l.src)?.decode();
        } catch {
            /* a broken picture is simply not drawn */
        }
    }
}

const castImages = new Map<string, HTMLImageElement>();
/** a picture of an imported character (key = "<cast id>|<image name>"), or null while it loads */
function castImage(seq: Sequence, key: string): HTMLImageElement | null {
    let img = castImages.get(key);
    if (!img) {
        const i = key.indexOf("|");
        const m = seq.cast?.find((c) => c.id === key.slice(0, i));
        const src = m ? packOf(m).images?.[key.slice(i + 1)] : undefined;
        if (!src) return null;
        img = new Image();
        img.src = src;
        castImages.set(key, img);
    }
    return img.complete && img.naturalWidth ? img : null;
}

/** wait until the pictures of every imported character are decoded (before exporting) */
export async function loadCast(seq: Sequence) {
    for (const m of seq.cast ?? []) {
        for (const name of Object.keys(packOf(m).images ?? {})) {
            castImage(seq, `${m.id}|${name}`);
            try {
                await castImages.get(`${m.id}|${name}`)?.decode();
            } catch {
                /* a broken picture is simply not drawn */
            }
        }
    }
}

/** the box (world pixels) every imported character covers while the sequence plays; null without any */
function castBounds(seq: Sequence): number[] | null {
    if (!seq.cast?.length) return null;
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    const end = sequenceEnd(seq);
    const stepN = Math.max(1, Math.floor(end / 12));
    for (const m of seq.cast) {
        if (m.hidden) continue;
        for (let f = 0; f <= end; f += stepN) {
            const cf = castFrame(m, seq, f);
            const mv = castMoveAt(m, f);
            for (const p of castPreviewParts(m, cf))
                for (const q of stretched(p)) {
                    let x = q.x;
                    let y = q.y;
                    if (mv) {
                        const dx = (x - cf.root.x) * mv.scale * (mv.flip ? -1 : 1);
                        const dy = (y - cf.root.y) * mv.scale;
                        x = cf.root.x + mv.x + dx * Math.cos(mv.rot) - dy * Math.sin(mv.rot);
                        y = cf.root.y + mv.y + dx * Math.sin(mv.rot) + dy * Math.cos(mv.rot);
                    }
                    box[0] = Math.min(box[0], x);
                    box[1] = Math.min(box[1], y);
                    box[2] = Math.max(box[2], x);
                    box[3] = Math.max(box[3], y);
                }
        }
    }
    return isFinite(box[0]) ? box : null;
}

const sourceOf = (seq: Sequence, baked: AnimData): ClipSource => ({
    name: `seq:${seq.id}`,
    fps: seq.fps,
    end: baked.end,
    tracks: baked.tracks,
    fx: baked.fx,
});

const poseAt = (baked: AnimData, g: number) => (b: { id: string }) =>
    (baked.tracks[b.id] && sample(baked.tracks[b.id], g)) || { rot: 0, x: 0, y: 0 };

/** the character at sequence frame g */
export function sceneAtFrame(baked: AnimData, g: number) {
    return previewScene(
        useObjectsStore.getState().objects,
        poseAt(baked, g) as never,
        (r) => {
            const keys = baked.tracks[r.id];
            return keys?.length ? lookAt(keys, g) : null;
        },
    );
}

const autoCams = new WeakMap<AnimData, Map<string, Camera>>();
/** a camera that shows the whole character through the sequence (used while the camera has no keys) */
export function autoCamera(baked: AnimData, W: number, H: number, extra: number[] | null = null): Camera {
    let m = autoCams.get(baked);
    if (!m) autoCams.set(baked, (m = new Map()));
    const k = `${W}x${H}:${extra?.join(",") ?? ""}`;
    const hit = m.get(k);
    if (hit) return hit;
    const box = extra ? [...extra] : [Infinity, Infinity, -Infinity, -Infinity];
    const stepN = Math.max(1, Math.floor(baked.end / 12));
    for (let f = 0; f <= baked.end; f += stepN)
        for (const p of sceneAtFrame(baked, f).parts)
            for (const q of stretched(p)) {
                box[0] = Math.min(box[0], q.x);
                box[1] = Math.min(box[1], q.y);
                box[2] = Math.max(box[2], q.x);
                box[3] = Math.max(box[3], q.y);
            }
    let cam: Camera = { x: 0, y: 0, zoom: 1, rot: 0 };
    if (isFinite(box[0])) {
        const bw = Math.max(1, box[2] - box[0]);
        const bh = Math.max(1, box[3] - box[1]);
        cam = {
            x: (box[0] + box[2]) / 2,
            y: (box[1] + box[3]) / 2,
            zoom: Math.min(3, (W * 0.8) / bw, (H * 0.7) / bh),
            rot: 0,
        };
    }
    m.set(k, cam);
    return cam;
}

const paths = new WeakMap<AnimData, Map<string, { x: number; y: number }[]>>();
/** where a bone's pivot is on every frame (empty id = the root bone, i.e. the character) */
function bonePath(baked: AnimData, id: string) {
    let m = paths.get(baked);
    if (!m) paths.set(baked, (m = new Map()));
    let path = m.get(id);
    if (path) return path;
    path = [];
    for (let f = 0; f <= baked.end; f++) {
        const posed = sceneAtFrame(baked, f).posed;
        let at: { x: number; y: number } | undefined;
        for (const [bone, pb] of posed) {
            if (id ? bone.id === id : !bone.parent) {
                at = { x: pb.x, y: pb.y };
                break;
            }
        }
        path.push(at ?? path[path.length - 1] ?? { x: 0, y: 0 });
    }
    m.set(id, path);
    return path;
}

/** where the camera looks at frame g: the target's position averaged over the last `smooth` frames */
export function followPoint(seq: Sequence, baked: AnimData, g: number) {
    // "cast:<id>" = an imported character: its root bone with its move on top
    const castId = seq.follow.target.startsWith("cast:") ? seq.follow.target.slice(5) : "";
    const member = castId ? seq.cast?.find((c) => c.id === castId) : undefined;
    const path = member ? [] : bonePath(baked, seq.follow.target);
    const at = (f: number) => {
        if (member) {
            const cf = castFrame(member, seq, Math.max(0, f));
            const mv = castMoveAt(member, Math.max(0, f));
            return { x: cf.root.x + (mv?.x ?? 0), y: cf.root.y + (mv?.y ?? 0) };
        }
        const c = Math.min(path.length - 1, Math.max(0, f));
        const i = Math.floor(c);
        const j = Math.min(path.length - 1, i + 1);
        const t = c - i;
        return { x: path[i].x + (path[j].x - path[i].x) * t, y: path[i].y + (path[j].y - path[i].y) * t };
    };
    const n = Math.max(0, Math.round(seq.follow.smooth));
    let x = 0;
    let y = 0;
    for (let k = 0; k <= n; k++) {
        const p = at(g - k);
        x += p.x;
        y += p.y;
    }
    return { x: x / (n + 1), y: y / (n + 1) };
}

/** the camera at frame g: its keys (or the automatic one), looking at the follow target when that is on */
export function cameraOf(seq: Sequence, baked: AnimData, g: number, W: number, H: number): Camera {
    const k = seq.camera.length ? cameraAt(seq.camera, g) : null;
    const cam = k ? { x: k.x, y: k.y, zoom: k.zoom, rot: k.rot } : autoCamera(baked, W, H, castBounds(seq));
    const f = seq.follow;
    if (!f.on) return cam;
    const p = followPoint(seq, baked, g);
    return { ...cam, x: f.followX ? p.x + f.offX : cam.x, y: f.followY ? p.y + f.offY : cam.y };
}

const textures = () =>
    useObjectsStore.getState().objects.find((x): x is Rect => x instanceof Rect)?.scene.textures;

/** draw the picture of frame `g` into a W x H area of the context (at its current origin) */
export function drawShot(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    seq: Sequence,
    baked: AnimData,
    g: number,
    player: FxPlayer | null,
) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();
    ctx.fillStyle = seq.bg.color;
    ctx.fillRect(0, 0, W, H);
    const cam = cameraOf(seq, baked, g, W, H);

    // background pictures, back to front, each with its own parallax
    for (const l of seq.bg.layers) {
        if (l.hidden) continue;
        const img = bgImage(l.src);
        if (!img) continue;
        const p = l.parallax;
        const z = 1 + (cam.zoom - 1) * p;
        ctx.save();
        ctx.translate(W / 2, H / 2);
        ctx.rotate(-cam.rot * p);
        ctx.scale(z, z);
        ctx.translate(-cam.x * p, -cam.y * p);
        ctx.translate(l.x, l.y);
        ctx.scale(l.scale, l.scale);
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        if (l.tileX) {
            const span = Math.hypot(W, H) / 2 / (z * l.scale);
            const cx = (cam.x * p - l.x) / l.scale;
            const k0 = Math.floor((cx - span + w / 2) / w);
            const k1 = Math.ceil((cx + span + w / 2) / w);
            for (let k = k0; k <= k1 && k - k0 < 300; k++) ctx.drawImage(img, k * w - w / 2, -h / 2);
        } else ctx.drawImage(img, -w / 2, -h / 2);
        ctx.restore();
    }

    // the world through the camera
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-cam.rot);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);
    const tex = textures();
    const scene = sceneAtFrame(baked, g);
    // the character's size / mirroring in the shot, around its root bone
    const a = seq.actor.length ? actorAt(seq.actor, g) : null;
    if (a && (a.scale !== 1 || a.flip)) {
        let px = 0;
        let py = 0;
        for (const [bone, pb] of scene.posed)
            if (!bone.parent) {
                px = pb.x;
                py = pb.y;
                break;
            }
        ctx.translate(px, py);
        ctx.scale(a.scale * (a.flip ? -1 : 1), a.scale);
        ctx.translate(-px, -py);
    }
    drawPreview(
        ctx,
        scene.parts,
        (key) => (tex?.exists(key) ? ((tex.get(key).getSourceImage() as HTMLImageElement) ?? null) : null),
        0.6 / (cam.zoom * (a?.scale ?? 1)),
    );
    if (player) for (const p of player.at(g, sourceOf(seq, baked))) drawEffect(ctx, p.sim, p.origin, p.tint);
    drawCast(ctx, seq, g, cam.zoom, !!player);
    ctx.restore();
    ctx.restore();
}

/** the imported characters, in cast order (later = in front), each with its own move, size and mirroring */
const castPlayers = new Map<string, FxPlayer>();
function drawCast(ctx: CanvasRenderingContext2D, seq: Sequence, g: number, zoom: number, withFx: boolean) {
    for (const m of seq.cast ?? []) {
        if (m.hidden) continue;
        const cf = castFrame(m, seq, g);
        const mv = castMoveAt(m, g);
        ctx.save();
        if (mv) {
            ctx.translate(cf.root.x + mv.x, cf.root.y + mv.y);
            ctx.rotate(mv.rot);
            ctx.scale(mv.scale * (mv.flip ? -1 : 1), mv.scale);
            ctx.translate(-cf.root.x, -cf.root.y);
        }
        drawPreview(ctx, castPreviewParts(m, cf), (key) => castImage(seq, key), 0.6 / (zoom * (mv?.scale ?? 1)));
        // its effects, inside the same move / size / mirroring (a flipped character flips its trail too)
        const src = withFx ? castFxSource(m, seq) : null;
        if (src) {
            let pl = castPlayers.get(m.id);
            if (!pl) castPlayers.set(m.id, (pl = new FxPlayer()));
            for (const p of pl.at(g, src)) drawEffect(ctx, p.sim, p.origin, p.tint);
        } else castPlayers.delete(m.id);
        ctx.restore();
    }
}

/** the bones of one imported character, drawn over the shot (so they can be picked and dragged); the chosen bone is highlighted */
export function drawCastBones(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    seq: Sequence,
    baked: AnimData,
    g: number,
    m: CastMember,
    chosen: string | null,
) {
    const cam = cameraOf(seq, baked, g, W, H);
    const cf = castFrame(m, seq, g);
    const mv = castMoveAt(m, g);
    const keyed = m.bones ?? {};
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-cam.rot);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);
    if (mv) {
        ctx.translate(cf.root.x + mv.x, cf.root.y + mv.y);
        ctx.rotate(mv.rot);
        ctx.scale(mv.scale * (mv.flip ? -1 : 1), mv.scale);
        ctx.translate(-cf.root.x, -cf.root.y);
    }
    const px = 1 / (cam.zoom * (mv?.scale ?? 1));
    for (const [name, b] of Object.entries(cf.bones)) {
        const dx = b.tipX - b.x;
        const dy = b.tipY - b.y;
        const len = Math.hypot(dx, dy) || 1;
        const w = Math.min(len * 0.14, 9 * px) + 2 * px;
        const nx = (-dy / len) * w;
        const ny = (dx / len) * w;
        const hx = b.x + dx * 0.15;
        const hy = b.y + dy * 0.15;
        const on = name === chosen;
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(hx + nx, hy + ny);
        ctx.lineTo(b.tipX, b.tipY);
        ctx.lineTo(hx - nx, hy - ny);
        ctx.closePath();
        ctx.fillStyle = on ? "rgba(255,213,79,0.85)" : keyed[name]?.length ? "rgba(120,220,140,0.6)" : "rgba(120,170,255,0.45)";
        ctx.fill();
        ctx.lineWidth = (on ? 2 : 1) * px;
        ctx.strokeStyle = on ? "#fff3c0" : "rgba(20,30,60,0.9)";
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(b.x, b.y, 3 * px, 0, Math.PI * 2);
        ctx.fillStyle = on ? "#fff" : "#1b1a1a";
        ctx.fill();
    }
    ctx.restore();
}

const inTriangle = (px: number, py: number, a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) => {
    const d1 = (px - b.x) * (a.y - b.y) - (a.x - b.x) * (py - b.y);
    const d2 = (px - c.x) * (b.y - c.y) - (b.x - c.x) * (py - c.y);
    const d3 = (px - a.x) * (c.y - a.y) - (c.x - a.x) * (py - a.y);
    return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};

const hitsPart = (p: PreviewPart, x: number, y: number) => {
    const pts = stretched(p);
    if (p.kind === "mesh") {
        for (let i = 0; i + 2 < p.indices.length; i += 3)
            if (inTriangle(x, y, pts[p.indices[i]], pts[p.indices[i + 1]], pts[p.indices[i + 2]])) return true;
        return false;
    }
    return inTriangle(x, y, pts[0], pts[1], pts[2]) || inTriangle(x, y, pts[0], pts[2], pts[3]);
};

/** a world point in a character's own space: undo its move, turn, size and mirroring */
export function toCharacterSpace(
    cf: { root: { x: number; y: number } },
    mv: { x: number; y: number; rot: number; scale: number; flip: boolean } | null,
    wx: number,
    wy: number,
    slop: number,
) {
    if (!mv) return { x: wx, y: wy, tol: slop };
    const dx = wx - (cf.root.x + mv.x);
    const dy = wy - (cf.root.y + mv.y);
    const c = Math.cos(-mv.rot);
    const s = Math.sin(-mv.rot);
    const sc = mv.scale * (mv.flip ? -1 : 1);
    return {
        x: cf.root.x + (dx * c - dy * s) / sc,
        y: cf.root.y + (dx * s + dy * c) / mv.scale,
        tol: slop / mv.scale,
    };
}

/** the bone of an imported character nearest to a world point (within `slop`), or null */
export function pickBone(seq: Sequence, m: CastMember, g: number, wx: number, wy: number, slop: number): string | null {
    const cf = castFrame(m, seq, g);
    const { x, y, tol } = toCharacterSpace(cf, castMoveAt(m, g), wx, wy, slop);
    let best: string | null = null;
    let bestD = tol;
    for (const [name, b] of Object.entries(cf.bones)) {
        const vx = b.tipX - b.x;
        const vy = b.tipY - b.y;
        const l2 = vx * vx + vy * vy || 1;
        const t = Math.max(0, Math.min(1, ((x - b.x) * vx + (y - b.y) * vy) / l2));
        const d = Math.hypot(x - (b.x + vx * t), y - (b.y + vy * t));
        if (d <= bestD) {
            best = name;
            bestD = d;
        }
    }
    return best;
}

/**
 * What is under a world point at sequence frame g: the id of the front-most imported character, "" for the
 * project's own character, undefined for nothing. `slop` (world pixels) also catches a character by its bones.
 */
export function pickCharacter(seq: Sequence, baked: AnimData, g: number, wx: number, wy: number, slop: number): string | undefined {
    const list = seq.cast ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
        const m = list[i];
        if (m.hidden) continue;
        const cf = castFrame(m, seq, g);
        const mv = castMoveAt(m, g);
        // the point in the character's own space: undo its move, turn, size and mirroring
        const { x, y, tol } = toCharacterSpace(cf, mv, wx, wy, slop);
        if (castPreviewParts(m, cf).some((p) => hitsPart(p, x, y))) return m.id;
        for (const b of Object.values(cf.bones)) {
            const vx = b.tipX - b.x;
            const vy = b.tipY - b.y;
            const l2 = vx * vx + vy * vy || 1;
            const t = Math.max(0, Math.min(1, ((x - b.x) * vx + (y - b.y) * vy) / l2));
            if (Math.hypot(x - (b.x + vx * t), y - (b.y + vy * t)) <= tol) return m.id;
        }
    }
    const own = sceneAtFrame(baked, g).parts.some((p) => hitsPart(p, wx, wy));
    return own ? "" : undefined;
}

export type ShotOptions = { scale: number; effects: boolean; dropLoopFrame: boolean };

const frameCount = (seq: Sequence, o: ShotOptions) => {
    const end = sequenceEnd(seq);
    return seq.loop && o.dropLoopFrame && end > 1 ? end : end + 1;
};

/** a ready-to-draw shot: `draw(i)` returns a canvas holding frame i (the same canvas every time) */
export async function prepareShot(seq: Sequence, o: ShotOptions) {
    await loadBackgrounds(seq);
    await loadCast(seq);
    const baked = bakedOf(seq);
    const W = Math.max(2, Math.round(seq.width * o.scale));
    const H = Math.max(2, Math.round(seq.height * o.scale));
    const count = frameCount(seq, o);
    const player = o.effects ? new FxPlayer() : null;
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d")!;
    return {
        width: W,
        height: H,
        count,
        draw(i: number) {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, W, H);
            ctx.setTransform(o.scale, 0, 0, o.scale, 0, 0);
            drawShot(ctx, seq.width, seq.height, seq, baked, i, player);
            return c;
        },
    };
}

/** the whole sequence as a GIF (keep the scale low: every frame is held in memory) */
export async function sequenceGif(seq: Sequence, o: ShotOptions, loop: boolean, onProgress?: (d: number, t: number) => void) {
    const shot = await prepareShot(seq, o);
    const frames: HTMLCanvasElement[] = [];
    for (let i = 0; i < shot.count; i++) {
        const copy = document.createElement("canvas");
        copy.width = shot.width;
        copy.height = shot.height;
        copy.getContext("2d")!.drawImage(shot.draw(i), 0, 0);
        frames.push(copy);
        onProgress?.(i + 1, shot.count);
        if (i % 8 === 7) await new Promise((r) => setTimeout(r, 0));
    }
    return encodeGif(frames, { fps: seq.fps, transparent: false, loop });
}
