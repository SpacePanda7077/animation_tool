import { lookAt, sample, type AnimData } from "../game/game-components/animation";
import { actorAt, cameraAt, sequenceEnd, type Camera, type Sequence } from "../game/game-components/nla";
import { drawPreview, previewScene, stretched } from "../game/game-components/preview";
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
export function autoCamera(baked: AnimData, W: number, H: number): Camera {
    let m = autoCams.get(baked);
    if (!m) autoCams.set(baked, (m = new Map()));
    const k = `${W}x${H}`;
    const hit = m.get(k);
    if (hit) return hit;
    const box = [Infinity, Infinity, -Infinity, -Infinity];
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
    const path = bonePath(baked, seq.follow.target);
    const at = (f: number) => {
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
    const cam = k ? { x: k.x, y: k.y, zoom: k.zoom, rot: k.rot } : autoCamera(baked, W, H);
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
    ctx.restore();
    ctx.restore();
}

export type ShotOptions = { scale: number; effects: boolean; dropLoopFrame: boolean };

const frameCount = (seq: Sequence, o: ShotOptions) => {
    const end = sequenceEnd(seq);
    return seq.loop && o.dropLoopFrame && end > 1 ? end : end + 1;
};

/** a ready-to-draw shot: `draw(i)` returns a canvas holding frame i (the same canvas every time) */
export async function prepareShot(seq: Sequence, o: ShotOptions) {
    await loadBackgrounds(seq);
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
