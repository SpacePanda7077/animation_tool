/**
 * Skeletor for Phaser 4: plays an exported animation ("animation_tool" JSON or .skel binary).
 *
 * Copy these files into your game (keep the relative layout):
 *     export/format.ts  export/binary.ts  export/runtime.ts  export/phaser/skeletor-phaser.ts
 *     effects/effect.ts  effects/clip.ts
 *
 *   // main config
 *   plugins: { scene: [{ key: "SkeletorPlugin", plugin: SkeletorPlugin, mapping: "skeletor" }] }
 *
 *   // preload
 *   this.load.binary("hero", "hero.skel");      // or this.load.json("hero", "hero.json")
 *   // images: nothing to load when the file was exported with "Embed images". Otherwise one this.load.image per picture,
 *   // under the file name ("hero_arm.png") or the name without ".png".
 *
 *   // create
 *   const hero = this.skeletor.add(400, 300, "hero");
 *   hero.play("walk");
 *   hero.on("event", (e) => { if (e.name === "footstep") ... });
 *   hero.setIK("Left leg", mouseX, mouseY);        // world position, optional weight 0..1
 *   const gun = hero.attach(this.add.image(0, 0, "gun"), "muzzle");
 *
 * Effects started by the animation play automatically (particles and trails, drawn by two Graphics objects). Their
 * simulation runs in game-world space, so a "world" particle effect leaves smoke behind a walking character.
 */
import { Events, GameObjects, Plugins, Scene } from "phaser";
import { decodeBinary, isBinary } from "../binary";
import type {
    ExportAnimation,
    ExportData,
    ExportEvent,
    ExportFxClip,
} from "../format";
import {
    eventsBetween,
    effectsBetween,
    solve,
    solvePoint,
    type IKInput,
    type SolvedPose,
} from "../runtime";
import {
    EffectSim,
    TrailSim,
    createSim,
    eachParticle,
    eachQuad,
    normalizeEffect,
    type EffectDef,
    type Origin,
    type Sim,
} from "../../effects/effect";
import { defAt, transformAt, type FxClip } from "../../effects/clip";

const STEP = 1 / 60;
const DEG = 180 / Math.PI;

/** turn file contents (parsed JSON, JSON text, or .skel bytes) into skeleton data */
export function parseSkeleton(input: unknown): ExportData {
    if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
        const bytes =
            input instanceof ArrayBuffer
                ? new Uint8Array(input)
                : new Uint8Array(
                      input.buffer,
                      input.byteOffset,
                      input.byteLength,
                  );
        if (isBinary(bytes)) return decodeBinary(bytes);
        return JSON.parse(new TextDecoder().decode(bytes)) as ExportData;
    }
    if (typeof input === "string") return JSON.parse(input) as ExportData;
    return input as ExportData;
}

export type SkeletonOptions = {
    /** texture key for a part's image file name. Default: the file name without its extension. */
    texture?: (image: string) => string;
    /** play this animation right away */
    animation?: string;
};

export type PlayOptions = {
    loop?: boolean;
    /** playback speed, 1 = normal */
    speed?: number;
    /** start this many seconds in */
    from?: number;
};

type Active = {
    clip: ExportFxClip;
    fx: FxClip;
    def: EffectDef;
    sim: Sim;
    fps: number;
    /** seconds since the clip started */
    t: number;
    done: boolean;
    /** manual effects keep this fixed origin instead of following a clip target */
    manual?: {
        bone?: string;
        point?: string;
        tip?: boolean;
        x: number;
        y: number;
        rotation: number;
        scale: number;
    };
    last: Origin | null;
};

/** blend two 0xrrggbb colours */
const mixColor = (a: number, b: number, t: number) => {
    const ch = (sh: number) =>
        Math.round(((a >> sh) & 255) * (1 - t) + ((b >> sh) & 255) * t);
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
};

const seed = () => (Math.random() * 0xffffffff) >>> 0;

/** an exported skeleton as a Phaser container. Add it, call play(), done. */
export class Skeleton extends GameObjects.Container {
    readonly data: ExportData;
    animation: ExportAnimation | null = null;
    animationName: string | null = null;
    /** seconds into the current animation */
    time = 0;
    speed = 1;
    loop = true;
    paused = false;
    /** "event" (ExportEvent, world point or null), "complete" (name), "loop" (name) */
    readonly signals = new Events.EventEmitter();

    private pose: SolvedPose;
    private parts: (GameObjects.GameObject | null)[] = [];
    private ik: Record<string, IKInput> = {};
    private attached: {
        obj: GameObjects.Components.Transform;
        point: string;
        rotate: boolean;
    }[] = [];
    private lastFrame = -1;
    private active: Active[] = [];
    private effects = new Map<string, EffectDef>();
    private gNormal: GameObjects.Graphics;
    private gAdd: GameObjects.Graphics;
    private tmp = new GameObjects.Components.TransformMatrix();

    constructor(
        scene: Scene,
        x: number,
        y: number,
        data: ExportData,
        options: SkeletonOptions = {},
    ) {
        super(scene, x, y);
        this.data = data;
        this.texture = options.texture;
        // pictures embedded in the file become textures first (unless you already loaded one under that name)
        const pending: Promise<void>[] = [];
        for (const [name, url] of Object.entries(data.images ?? {})) {
            if (
                scene.textures.exists(name) ||
                scene.textures.exists(name.replace(/\.[^.]+$/, ""))
            )
                continue;
            pending.push(
                new Promise((resolve) => {
                    const img = new Image();
                    img.onload = () => {
                        if (scene.textures && !scene.textures.exists(name))
                            scene.textures.addImage(name, img);
                        resolve();
                    };
                    img.onerror = () => {
                        console.warn(
                            `Skeletor: could not decode the embedded image "${name}"`,
                        );
                        resolve();
                    };
                    img.src = url;
                }),
            );
        }
        // effects are drawn in world space, outside this container
        this.gNormal = scene.add.graphics();
        this.gAdd = scene.add.graphics().setBlendMode(1);

        this.pose = solve(data, null, 0);
        if (pending.length === 0) this.build();
        else
            void Promise.all(pending).then(
                () => this.scene && !this.built && this.build(),
            );
        this.applyPose();
        scene.events.on("update", this.onUpdate, this);
        scene.events.once("shutdown", this.destroy, this);
        if (options.animation) this.play(options.animation);
    }

    private texture: SkeletonOptions["texture"];
    private texFor: (image: string) => string = (n) => n;
    private built = false;
    /** true once the parts exist (embedded pictures take a moment to decode) */
    get ready() {
        return this.built;
    }

    private build() {
        const scene = this.scene;
        const data = this.data;
        this.built = true;
        // the part's image name is the file name as imported ("arm.png"). Use a texture loaded under that exact
        // name, else under the name without its extension ("arm"), else warn once with what to load.
        const missing = new Set<string>();
        const texture =
            this.texture ??
            ((n: string) => {
                const bare = n.replace(/\.[^.]+$/, "");
                if (scene.textures.exists(n)) return n;
                if (scene.textures.exists(bare)) return bare;
                missing.add(n);
                return n;
            });
        this.texFor = texture;
        for (const e of data.effects ?? [])
            this.effects.set(
                e.name,
                normalizeEffect(e as unknown as Partial<EffectDef>, e.name),
            );

        for (const p of data.parts) {
            let o: GameObjects.GameObject | null = null;
            if (p.type === "rect") {
                o = scene.add.rectangle(
                    0,
                    0,
                    p.width,
                    p.height,
                    parseInt(p.color.slice(1), 16),
                );
            } else if (p.type === "sprite" && p.image) {
                o = scene.add.image(0, 0, texture(p.image));
            } else if (
                p.type === "mesh" &&
                p.image &&
                p.vertices &&
                p.indices
            ) {
                const verts: number[] = [];
                for (const v of p.vertices) verts.push(0, 0, v.u, v.v);
                const idx: number[] = [];
                for (let i = 0; i < p.indices.length; i += 3)
                    idx.push(
                        p.indices[i],
                        p.indices[i + 1],
                        p.indices[i + 2],
                        0,
                    );
                // our v = 0 is the top of the picture, so flipV
                const m = scene.add.mesh2d(
                    0,
                    0,
                    texture(p.image),
                    verts,
                    idx,
                    true,
                );
                m.setRenderAsTriangles(true);
                o = m;
            }
            if (o) this.add(o);
            this.parts.push(o);
        }
        if (missing.size)
            console.warn(
                `Skeletor: missing textures: ${[...missing].join(", ")}. Load each one in preload(), e.g. this.load.image("${[...missing][0]}", "path/to/${[...missing][0]}") (the key may also be the name without ".png").`,
            );
        this.applyPose();
    }

    // ---------------------------------------------------------------- playback

    animations() {
        return Object.keys(this.data.animations);
    }

    /** start an animation from the beginning. Events on frame 0 fire right away. */
    play(name: string, options: PlayOptions = {}) {
        const a = this.data.animations[name];
        if (!a)
            throw new Error(
                `Skeletor: no animation "${name}" (have: ${this.animations().join(", ")})`,
            );
        this.animation = a;
        this.animationName = name;
        this.loop = options.loop ?? a.loop;
        this.speed = options.speed ?? 1;
        this.time = options.from ?? 0;
        this.lastFrame = options.from ? this.frame() - 1e-6 : -1;
        this.paused = false;
        return this;
    }

    /** go back to the setup pose */
    stop() {
        this.animation = null;
        this.animationName = null;
        this.time = 0;
        this.lastFrame = -1;
        this.pose = solve(this.data, null, 0, this.ik);
        this.applyPose();
        return this;
    }

    /** the animation frame now (fractional) */
    frame() {
        const a = this.animation;
        if (!a || a.end <= 0) return 0;
        const f = this.time * a.fps;
        return this.loop ? f % a.end : Math.min(f, a.end);
    }

    // ---------------------------------------------------------------- IK, points, bones

    /** pull the IK constraint toward a WORLD position (game coordinates). weight 0..1 blends from the animation. */
    setIK(name: string, worldX: number, worldY: number, weight = 1) {
        const m = this.getWorldTransformMatrix();
        const p = m.applyInverse(worldX, worldY);
        this.ik[name] = { x: p.x, y: p.y, weight };
        return this;
    }

    /** give the IK back to the animation */
    clearIK(name?: string) {
        if (name) delete this.ik[name];
        else this.ik = {};
        return this;
    }

    /** an attachment point in world (game) coordinates */
    getPoint(name: string): { x: number; y: number; rotation: number } | null {
        const p = solvePoint(this.data, this.pose, name);
        return p ? this.toWorld(p.x, p.y, p.rotation) : null;
    }

    /** a bone's pivot and tip in world (game) coordinates */
    getBone(name: string) {
        const b = this.pose.bones[name];
        if (!b) return null;
        const o = this.toWorld(b.x, b.y, b.rotation);
        const t = this.toWorld(b.tipX, b.tipY, b.rotation);
        return { x: o.x, y: o.y, rotation: o.rotation, tipX: t.x, tipY: t.y };
    }

    /** keep a game object on an attachment point (position, and rotation unless rotate = false). Returns the object. */
    attach<T extends GameObjects.Components.Transform>(
        obj: T,
        point: string,
        rotate = true,
    ): T {
        this.attached.push({ obj, point, rotate });
        return obj;
    }

    detach(obj: GameObjects.Components.Transform) {
        this.attached = this.attached.filter((a) => a.obj !== obj);
    }

    /** the current solved pose, in this skeleton's own space (before the container's transform) */
    solved() {
        return this.pose;
    }

    // ---------------------------------------------------------------- effects

    /**
     * Start an effect by hand (an animation's own effect clips start by themselves).
     * Follows a bone, its tip or an attachment point; with none it sits at (x, y) in the skeleton's space.
     */
    playEffect(
        name: string,
        at: {
            bone?: string;
            tip?: boolean;
            point?: string;
            x?: number;
            y?: number;
            rotation?: number;
            scale?: number;
            tint?: string;
            length?: number;
        } = {},
    ) {
        const kind = at.point
            ? "point"
            : at.bone
              ? at.tip
                  ? "tip"
                  : "bone"
              : "world";
        const clip: ExportFxClip = {
            effect: name,
            frame: 0,
            time: 0,
            kind,
            target: at.point ?? at.bone,
            x: at.x ?? 0,
            y: at.y ?? 0,
            scale: at.scale ?? 1,
            rotation: at.rotation ?? 0,
            ...(at.tint ? { tint: at.tint } : {}),
            ...(at.length ? { length: at.length } : {}),
        };
        return this.startClip(
            clip,
            this.animation?.fps ?? 30,
            this.animation?.end ?? 0,
        );
    }

    /** stop every running effect */
    clearEffects() {
        this.active = [];
        this.gNormal.clear();
        this.gAdd.clear();
    }

    private startClip(clip: ExportFxClip, fps: number, end: number) {
        const base = this.effects.get(clip.effect);
        if (!base) return false;
        const fx: FxClip = {
            x: clip.x,
            y: clip.y,
            scale: clip.scale,
            rot: clip.rotation * DEG,
            tint: clip.tint ?? "",
            length: clip.length ?? 0,
            overrides: clip.overrides,
            keys:
                clip.keys &&
                Object.fromEntries(
                    Object.entries(clip.keys).map(([k, list]) => {
                        const rad = k === "rotation";
                        return [
                            rad ? "rot" : k,
                            list.map((q) => ({
                                t: q.frame,
                                v: rad ? (q.value as number) * DEG : q.value,
                            })),
                        ];
                    }),
                ),
        };
        // never loops; a stream stops after its window
        const def: EffectDef = { ...base, loop: false };
        if (def.mode === "stream" || def.type === "trail") {
            if (fx.length > 0) def.duration = fx.length / fps;
            else if (def.duration <= 0)
                def.duration = Math.max(0.01, (end - clip.frame) / fps);
        }
        this.active.push({
            clip,
            fx,
            def,
            sim: createSim(def, seed()),
            fps,
            t: 0,
            done: false,
            last: null,
        });
        return true;
    }

    // ---------------------------------------------------------------- per frame

    private toWorld(x: number, y: number, rotation: number) {
        const m = this.getWorldTransformMatrix(this.tmp);
        const c = Math.cos(rotation),
            s = Math.sin(rotation);
        return {
            x: m.a * x + m.c * y + m.tx,
            y: m.b * x + m.d * y + m.ty,
            rotation: Math.atan2(m.b * c + m.d * s, m.a * c + m.c * s),
            scale: Math.hypot(m.a, m.b),
        };
    }

    private originOf(a: Active): Origin | null {
        const clip = a.clip;
        const tr = transformAt(a.fx, a.t * a.fps);
        let x = 0,
            y = 0,
            rot = 0;
        if (clip.kind === "bone" || clip.kind === "tip") {
            const b = clip.target ? this.pose.bones[clip.target] : null;
            if (!b) return null;
            [x, y, rot] =
                clip.kind === "tip"
                    ? [b.tipX, b.tipY, b.rotation]
                    : [b.x, b.y, b.rotation];
        } else if (clip.kind === "point") {
            const p = clip.target
                ? solvePoint(this.data, this.pose, clip.target)
                : null;
            if (!p) return null;
            [x, y, rot] = [p.x, p.y, p.rotation];
        }
        const c = Math.cos(rot),
            s = Math.sin(rot);
        x += (tr.x * c - tr.y * s) * (clip.kind === "world" ? 1 : tr.scale);
        y += (tr.x * s + tr.y * c) * (clip.kind === "world" ? 1 : tr.scale);
        const w = this.toWorld(x, y, rot + tr.rot / DEG);
        return { x: w.x, y: w.y, rot: w.rotation, scale: tr.scale * w.scale };
    }

    private onUpdate(_time: number, deltaMs: number) {
        if (!this.scene?.sys) return;
        const dt = Math.min(deltaMs, 100) / 1000;
        const a = this.animation;
        if (a && !this.paused) {
            const prev = this.lastFrame;
            const before = this.time;
            this.time += dt * this.speed;
            const f = this.frame();
            const ended = !this.loop && this.time * a.fps >= a.end;
            const wrapped =
                this.loop &&
                a.end > 0 &&
                Math.floor((this.time * a.fps) / a.end) >
                    Math.floor((before * a.fps) / a.end);
            this.pose = solve(this.data, this.animationName, f, this.ik);
            this.fireBetween(a, prev, wrapped ? Math.min(f, prev - 1e-6) : f);
            this.lastFrame = f;
            if (wrapped) this.signals.emit("loop", this.animationName);
            if (ended && !this.completed) {
                this.completed = true;
                this.signals.emit("complete", this.animationName);
            }
            if (!ended) this.completed = false;
        } else {
            this.pose = solve(
                this.data,
                this.animationName,
                this.animation ? this.frame() : 0,
                this.ik,
            );
        }
        this.applyPose();
        this.followAttached();
        this.stepEffects(dt);
    }
    private completed = false;

    private fireBetween(a: ExportAnimation, from: number, to: number) {
        // a wrap is "to the end, then from the start"; `to` < `from` makes the helpers do exactly that
        for (const e of eventsBetween(a, from, to)) this.emitEvent(e);
        for (const c of effectsBetween(a, from, to))
            this.startClip(c, a.fps, a.end);
    }

    private emitEvent(e: ExportEvent) {
        const p = e.point ? this.getPoint(e.point) : null;
        this.signals.emit("event", e, p);
        this.emit("event", e, p);
        this.emit(`event:${e.name}`, e, p);
    }

    private applyPose() {
        const parts = this.pose.parts;
        for (let i = 0; i < parts.length; i++) {
            const o = this.parts[i];
            const p = parts[i];
            if (!o) continue;
            (o as GameObjects.GameObject & { visible: boolean }).visible =
                p.visible;
            // the keyed look: stretch (along the part's own axes, around its centre), opacity, flash, picture swap
            const l = p.look;
            const sx = l?.sx ?? 1,
                sy = l?.sy ?? 1;
            const g = o as unknown as {
                setAlpha(a: number): unknown;
                setTexture?(k: string): unknown;
                setTintFill?(c: number): unknown;
                clearTint?(): unknown;
                setFillStyle?(c: number, a?: number): unknown;
            };
            g.setAlpha(l?.alpha ?? 1);
            if (l?.image && g.setTexture) g.setTexture(this.texFor(l.image));
            else if (p.image && g.setTexture)
                g.setTexture(this.texFor(p.image));
            const flashing = !!l && l.flash > 0.001;
            if (flashing && g.setTintFill)
                g.setTintFill(parseInt(l!.tint.slice(1), 16));
            else g.clearTint?.();
            if (p.type === "mesh" && p.vertices) {
                const out = (o as GameObjects.Mesh2D).vertices;
                const v = p.vertices;
                const c = Math.cos(p.rotation),
                    s = Math.sin(p.rotation);
                for (let k = 0; k < v.length; k++) {
                    let x = v[k].x,
                        y = v[k].y;
                    if (sx !== 1 || sy !== 1) {
                        const dx = x - p.x,
                            dy = y - p.y;
                        const lx = (dx * c + dy * s) * sx,
                            ly = (-dx * s + dy * c) * sy;
                        x = p.x + lx * c - ly * s;
                        y = p.y + lx * s + ly * c;
                    }
                    out[k * 4] = x;
                    out[k * 4 + 1] = y;
                }
                continue;
            }
            const t = o as unknown as GameObjects.Image;
            t.setPosition(p.x, p.y).setRotation(p.rotation);
            t.setDisplaySize(p.width * sx, p.height * sy);
            if (p.type === "rect" && g.setFillStyle)
                g.setFillStyle(
                    flashing
                        ? mixColor(
                              parseInt(p.color.slice(1), 16),
                              parseInt(l!.tint.slice(1), 16),
                              l!.flash,
                          )
                        : parseInt(p.color.slice(1), 16),
                    l?.alpha ?? 1,
                );
        }
    }

    private followAttached() {
        for (const at of this.attached) {
            const p = this.getPoint(at.point);
            if (!p) continue;
            at.obj.x = p.x;
            at.obj.y = p.y;
            if (at.rotate) at.obj.rotation = p.rotation;
        }
    }

    private stepEffects(dt: number) {
        const gn = this.gNormal,
            ga = this.gAdd;
        gn.clear();
        ga.clear();
        gn.setDepth(this.depth + 0.5);
        ga.setDepth(this.depth + 0.5);
        for (const a of this.active) {
            // keep the last known origin if the target disappeared
            const o = this.originOf(a) ?? a.last;
            if (!o) {
                a.done = true;
                continue;
            }
            a.last = o;
            const burst = a.def.type !== "trail" && a.def.mode === "burst";
            if (burst && a.clip.length && a.t >= a.clip.length / a.fps) {
                a.done = true;
                continue;
            }
            let left = dt;
            while (left > 1e-6) {
                const h = Math.min(STEP, left);
                a.sim.def = defAt(a.def, a.fx, a.t * a.fps);
                a.sim.step(h, o);
                a.t += h;
                left -= h;
            }
            const window =
                (a.def.type === "trail" || a.def.mode === "stream"
                    ? a.def.duration
                    : 0) +
                Math.max(a.def.lifeMax, a.def.trailLife ?? 0) +
                0.1;
            if (a.t > window) a.done = true;
            this.draw(a, o, a.def.blend === "add" ? ga : gn);
        }
        this.active = this.active.filter((a) => !a.done);
    }

    private draw(a: Active, origin: Origin, g: GameObjects.Graphics) {
        const tint = transformAt(a.fx, a.t * a.fps).tint || undefined;
        const sim = a.sim;
        if (sim instanceof TrailSim) {
            eachQuad(sim, tint, (q) => {
                g.fillStyle((q.r << 16) | (q.g << 8) | q.b, q.a);
                g.fillPoints(
                    [0, 2, 4, 6].map((i) => ({ x: q.pts[i], y: q.pts[i + 1] })),
                    true,
                );
            });
            return;
        }
        if (!(sim instanceof EffectSim)) return;
        const kind = sim.def.particle;
        eachParticle(sim, origin, tint, (v) => {
            g.fillStyle((v.r << 16) | (v.g << 8) | v.b, v.a);
            if (kind === "circle") {
                g.fillCircle(v.x, v.y, v.size / 2);
                return;
            }
            const hw = v.size / 2,
                hh = kind === "square" ? hw : v.size / 8;
            const c = Math.cos(v.rot),
                s = Math.sin(v.rot);
            const pt = (x: number, y: number) => ({
                x: v.x + x * c - y * s,
                y: v.y + x * s + y * c,
            });
            g.fillPoints(
                [pt(-hw, -hh), pt(hw, -hh), pt(hw, hh), pt(-hw, hh)],
                true,
            );
        });
    }

    destroy(fromScene?: boolean) {
        this.scene?.events.off("update", this.onUpdate, this);
        this.gNormal?.destroy();
        this.gAdd?.destroy();
        this.signals.removeAllListeners();
        super.destroy(fromScene);
    }
}

/** scene plugin: `this.skeletor.add(x, y, "hero")` (see the header for the config) */
export class SkeletorPlugin extends Plugins.ScenePlugin {
    private cache = new Map<string, ExportData>();

    /** the skeleton data behind a loader key (binary or JSON), parsed once */
    data(key: string): ExportData {
        let d = this.cache.get(key);
        if (!d) {
            const scene = this.scene as Scene;
            const raw = scene.cache.binary.has(key)
                ? scene.cache.binary.get(key)
                : scene.cache.json.get(key);
            if (!raw)
                throw new Error(
                    `Skeletor: "${key}" is not loaded (this.load.binary / this.load.json)`,
                );
            d = parseSkeleton(raw);
            this.cache.set(key, d);
        }
        return d;
    }

    /** create a skeleton and put it in the scene */
    add(x: number, y: number, key: string, options?: SkeletonOptions) {
        const s = new Skeleton(
            this.scene as Scene,
            x,
            y,
            this.data(key),
            options,
        );
        (this.scene as Scene).add.existing(s);
        return s;
    }
}

// lets TypeScript know about `this.skeletor` in every scene (the key matches `mapping: "skeletor"` in the config)
declare global {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Phaser {
        interface Scene {
            skeletor: SkeletorPlugin;
        }
    }
}
