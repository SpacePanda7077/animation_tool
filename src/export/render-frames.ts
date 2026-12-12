import { sample, useAnimationStore } from "../game/game-components/animation";
import {
    drawPreview,
    previewScene,
    type PreviewPart,
} from "../game/game-components/preview";
import { FxPlayer } from "../effects/player";
import { TrailSim, drawEffect, eachParticle, eachQuad, EffectSim } from "../effects/effect";
import { Rect } from "../game/game-components/objects/objetcs/Rect";
import { useObjectsStore } from "../store/object-store";

/** Renders animation frames to images with the same drawing code as the pose view (nothing in the editor is touched). */
export type RenderOptions = {
    animation: string;
    /** 1 = every frame, 2 = every second frame... */
    step: number;
    /** pixels per world unit */
    scale: number;
    padding: number;
    /** "#rrggbb", or null for a transparent background */
    background: string | null;
    /** the last frame repeats the first one in a loop: leave it out */
    dropLoopFrame: boolean;
    /** draw the animation's effect clips (particles, trails) into the images */
    effects?: boolean;
};

export type RenderedFrames = {
    canvases: HTMLCanvasElement[];
    /** the animation frame number of each image */
    frames: number[];
    width: number;
    height: number;
    fps: number;
    loop: boolean;
};

const animationData = (name: string) => {
    const s = useAnimationStore.getState();
    // the open animation lives in the working state until it is saved into the map
    if (name === s.currentName)
        return { name, fps: s.fps, end: s.end, loop: s.loop, tracks: s.tracks, fx: s.fx };
    const a = s.animations[name];
    return { name, ...a, fx: a.fx ?? [] };
};

/** does this animation start any effects? */
export const hasEffects = (name: string) => animationData(name).fx.length > 0;

const sceneAt = (name: string, frame: number) => {
    const data = animationData(name);
    return previewScene(useObjectsStore.getState().objects, (b) => {
        const keys = data.tracks[b.id];
        return (keys && sample(keys, frame)) || { rot: 0, x: 0, y: 0 };
    });
};

const extent = (parts: PreviewPart[], box: number[]) => {
    const add = (x: number, y: number) => {
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x);
        box[3] = Math.max(box[3], y);
    };
    for (const p of parts) {
        if (p.kind === "mesh") p.points.forEach((q) => add(q.x, q.y));
        else {
            const c = Math.cos(p.rot);
            const s = Math.sin(p.rot);
            for (const [lx, ly] of [
                [-1, -1],
                [1, -1],
                [1, 1],
                [-1, 1],
            ])
                add(
                    p.x + (lx * p.width * c - ly * p.height * s) / 2,
                    p.y + (lx * p.width * s + ly * p.height * c) / 2,
                );
        }
    }
};

export function frameList(o: Pick<RenderOptions, "animation" | "step" | "dropLoopFrame">) {
    const d = animationData(o.animation);
    const last = o.dropLoopFrame && d.loop && d.end > 0 ? d.end - 1 : d.end;
    const out: number[] = [];
    for (let f = 0; f <= last; f += Math.max(1, Math.round(o.step))) out.push(f);
    return out;
}

/** grow the box around everything the effects draw at a frame */
const fxExtent = (player: FxPlayer, o: RenderOptions, f: number, box: number[]) => {
    const add = (x: number, y: number, r = 0) => {
        box[0] = Math.min(box[0], x - r);
        box[1] = Math.min(box[1], y - r);
        box[2] = Math.max(box[2], x + r);
        box[3] = Math.max(box[3], y + r);
    };
    for (const p of player.at(f, animationData(o.animation))) {
        if (p.sim instanceof TrailSim)
            eachQuad(p.sim, undefined, (q) => {
                for (let i = 0; i < 8; i += 2) add(q.pts[i], q.pts[i + 1]);
            });
        else if (p.sim instanceof EffectSim)
            eachParticle(p.sim, p.origin, undefined, (v) => add(v.x, v.y, v.size));
    }
};

/** the size every image will have (the union of all poses, so frames line up) */
export function measure(o: RenderOptions) {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const f of frameList(o)) extent(sceneAt(o.animation, f).parts, box);
    if (o.effects) {
        // effects can reach far outside the body: run them once over every frame to find out how far
        const player = new FxPlayer();
        const end = animationData(o.animation).end;
        // step through every frame (not just the ones that are exported) so the particles behave the same
        for (let f = 0; f <= end; f++) fxExtent(player, o, f, box);
    }
    if (!isFinite(box[0])) return null;
    const pad = o.padding;
    return {
        minX: box[0],
        minY: box[1],
        width: Math.max(1, Math.ceil((box[2] - box[0]) * o.scale) + pad * 2),
        height: Math.max(1, Math.ceil((box[3] - box[1]) * o.scale) + pad * 2),
    };
}

export function renderFrames(o: RenderOptions): RenderedFrames | null {
    const size = measure(o);
    const textures = useObjectsStore
        .getState()
        .objects.find((x): x is Rect => x instanceof Rect)?.scene.textures;
    if (!size || !textures) return null;
    const data = animationData(o.animation);
    const frames = frameList(o);
    const image = (key: string) =>
        (textures.get(key).getSourceImage() as HTMLImageElement) ?? null;

    // effects are simulated frame by frame, in order, with their own fresh player (deterministic)
    const player = o.effects ? new FxPlayer() : null;
    const source = animationData(o.animation);
    let simFrame = 0;
    const canvases = frames.map((f) => {
        const c = document.createElement("canvas");
        c.width = size.width;
        c.height = size.height;
        const ctx = c.getContext("2d")!;
        if (o.background) {
            ctx.fillStyle = o.background;
            ctx.fillRect(0, 0, c.width, c.height);
        }
        ctx.setTransform(
            o.scale,
            0,
            0,
            o.scale,
            o.padding - size.minX * o.scale,
            o.padding - size.minY * o.scale,
        );
        drawPreview(ctx, sceneAt(o.animation, f).parts, image, 0.6 / o.scale);
        if (player) {
            // run the effects through the frames we skipped (step > 1) so they match a full-rate play
            for (; simFrame < f; simFrame++) player.at(simFrame, source);
            simFrame = f;
            for (const p of player.at(f, source)) drawEffect(ctx, p.sim, p.origin, p.tint);
        }
        return c;
    });
    return {
        canvases,
        frames,
        width: size.width,
        height: size.height,
        fps: data.fps / Math.max(1, Math.round(o.step)),
        loop: data.loop,
    };
}
