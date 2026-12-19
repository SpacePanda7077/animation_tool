/**
 * Skeletor for Phaser 4: plays an exported animation ("animation_tool" JSON or .skel binary).
 *
 * Copy these files into your game (keep the relative layout):
 *     export/format.ts  export/binary.ts  export/runtime.ts  export/phaser/skeletor-phaser.ts
 *     effects/effect.ts  effects/clip.ts
 *
 *   import "./export/phaser/skeletor-phaser";      // adds this.add.skeleton() and this.load.skeleton()
 *
 *   // preload: loads the .skel / .json, and the pictures next to it unless they are embedded in the file
 *   this.load.skeleton("hero", "assets/hero/hero.skel");
 *   //   or by hand: this.load.binary("hero", "hero.skel") / this.load.json("hero", "hero.json"), then one
 *   //   this.load.image per picture, under the file name ("hero_arm.png") or the name without ".png".
 *
 *   // create
 *   const hero = this.add.skeleton(400, 500, "hero", "idle");   // or this.skeletor.add(...) with the scene plugin
 *   hero.on("event", (e) => { if (e.name === "footstep") ... });
 *
 *   // every frame
 *   hero.faceTowards(this.input.activePointer.worldX, 0.12);   // flip left / right
 *   hero.play(moving ? "run" : "idle", { fade: 0.15 });        // crossfade, safe to call every frame
 *   hero.aimBone("arm", pointer.worldX, pointer.worldY);       // procedural aiming on top of the animation
 *   hero.setIK("Left leg", groundX, groundY);                  // IK from the editor: the leg reaches this point
 *
 * Also here: animation layers (playLayer) and blend(), bone overrides, IK poles / weights / bound objects, foot planting
 * (plantBone), skins (setSkin), lighting (setLit) and bone attachments (attachToBone). Effects started by the animation
 * play automatically (particles and trails, drawn by two Graphics objects); their simulation runs in game-world space.
 *
 * The rig is authored around (0, 0) in the editor: (0, 0) is where add.skeleton(x, y) puts it, so build your
 * character with its feet (or whatever you want to stand on) at the origin.
 */
import {
    Events,
    GameObjects,
    Loader,
    Math as PhaserMath,
    Plugins,
    Scene,
    TintModes,
    Tweens,
} from "phaser";
import { decodeBinary, isBinary } from "../binary";
import type {
    ExportAnimation,
    ExportBone,
    ExportData,
    ExportEvent,
    ExportFxClip,
    ExportKey,
} from "../format";
import {
    eventsBetween,
    effectsBetween,
    sampleKeys,
    solve,
    solvePoint,
    type IKInput,
    type PoseControl,
    type PoseDelta,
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

export type Facing = "left" | "right";

/** a bone's current transform */
export type BonePose = {
    x: number;
    y: number;
    rotation: number;
    tipX: number;
    tipY: number;
};

export type PlayOptions = {
    /** seconds to crossfade from whatever is playing now (default 0 = cut) */
    fade?: number;
    /** override the animation's own loop flag */
    loop?: boolean;
    /** 1 = normal, 2 = twice as fast */
    speed?: number;
    /** start this many seconds in */
    startTime?: number;
    /** same as startTime (the name older versions used) */
    from?: number;
    /** play from the start even if this animation is already the current one */
    restart?: boolean;
};

export type SkeletonOptions = {
    /** texture key for a part's image file name. Default: the file name without its extension. */
    texture?: (image: string) => string;
    /** animation to start with */
    animation?: string;
    speed?: number;
    /** which way it should face first (default: the way it was drawn) */
    facing?: Facing;
    /** which way the art faces in the editor (default "right"); setFacing flips relative to this */
    authoredFacing?: Facing;
    /** start with the parts affected by the scene's lights (see setLit) */
    lit?: boolean;
};

export type LayerOptions = {
    /** only these bones (and, by default, everything below them) play the animation, e.g. ["spine"] for an upper body. Default: all bones */
    bones?: string[];
    /** include the bones below the listed ones (default true) */
    children?: boolean;
    /** leave these bones (and the ones below them, if children) out, e.g. except: ["arm_L"] */
    except?: string[];
    /**
     * "replace" (default): the layer takes over the masked bones that it has keys for.
     * "add": its movement is added on top of what is already playing (breathing, a flinch, a hit reaction).
     */
    mode?: "replace" | "add";
    /**
     * Which layer wins where two layers touch the same bone: the higher number is applied last, so it wins (default 0).
     * Layers with the same number: the one started later wins. Give a throw priority 1 and an "idle upper body" layer 0.
     */
    priority?: number;
    /** 0..1: how strongly it applies (default 1). Calling again with another weight changes it */
    weight?: number;
    /** seconds to fade in (default 0.1) */
    fade?: number;
    /** seconds to fade out at the end of a non-looping animation, or when stopLayer is called (default = fade) */
    fadeOut?: number;
    loop?: boolean;
    speed?: number;
    startTime?: number;
    /** start over even if this animation is already playing in this slot */
    restart?: boolean;
    /**
     * true (default): only bones the animation has keys for are touched, so the rest keeps playing the base animation
     * (a throw that only keys the arm leaves the legs running). false: every masked bone is forced to this animation,
     * a bone with no keys goes to its setup pose.
     */
    keyedOnly?: boolean;
};

export type PlantOptions = {
    /**
     * Your ground check (a raycast): given a WORLD point near the foot, return the world y of the ground under it, or
     * null if there is none (then the animation plays untouched).
     */
    ground: (worldX: number, worldY: number) => number | null;
    /** the bone whose tip is checked against the ground (a foot bone below the IK chain). Default: the IK's lower bone */
    bone?: string;
    /** the world y of the flat ground the animation was made for. Default: the skeleton's own y (its feet) */
    groundLevel?: number | (() => number);
    /**
     * how close to the flat ground the animated foot must be to count as "planted", in pixels (default 48).
     * Higher = the foot sticks to the ground for longer in each step, lower = only when it really touches.
     */
    plantHeight?: number;
    /** keep the foot this many pixels above the ground (default 0) */
    offset?: number;
    /** never move the foot more than this many pixels up or down from the animation (default 100) */
    maxShift?: number;
    /** seconds to ease the plant on and off, so the foot doesn't pop (default 0.05; 0 = none) */
    smooth?: number;
};

/** what plantBone decided on the last update, for debugging (read it with getPlantInfo) */
export type PlantInfo = {
    /** the IK this belongs to */
    ik: string;
    /** the bone whose tip is checked against the ground */
    bone: string;
    /** your ground check found ground under the foot this frame */
    hit: boolean;
    /** the ground y your check returned (null = no ground) */
    groundY: number | null;
    /** world: the tip of `bone` as the animation alone places it. This is the point your ground check was asked about */
    footX: number;
    footY: number;
    /** world: the tip of the IK chain's lower bone as the animation places it (what the IK moves) */
    chainX: number;
    chainY: number;
    /** world: where the chain tip is sent this frame (chain tip + shift) */
    targetX: number;
    targetY: number;
    /** the flat ground line used (groundLevel) */
    level: number;
    /** how high the animated foot is above that line (level - footY); 0 = on it, negative = below it */
    lift: number;
    /** pixels the foot is moved up (negative) or down (positive) to meet the ground, after offset and maxShift */
    shift: number;
    /** maxShift cut the movement short */
    clamped: boolean;
    /** 0..1: how planted the animation says the foot is (1 = on the floor, 0 = swinging) */
    planted: number;
    /** the IK weight actually used (planted, eased by `smooth`) */
    weight: number;
};

export type BoneOverrideOptions = {
    /** 0..1, how much the override wins over the animation (default 1) */
    weight?: number;
    /** keep the bone within this many radians of its setup rotation (e.g. a head that can't turn around) */
    limit?: number;
};

export const SkeletonEvents = {
    /** (name) a play() started */
    START: "animationstart",
    /** (name) a non-looping animation reached its end */
    COMPLETE: "animationcomplete",
    /** (name) a looping animation wrapped around */
    LOOP: "animationloop",
} as const;

/** any Phaser object with a position: a sprite, a physics body's sprite, a Zone ... */
export type IKFollower = GameObjects.GameObject & {
    x: number;
    y: number;
    setPosition(x?: number, y?: number): unknown;
    parentContainer: GameObjects.Container | null;
    getWorldTransformMatrix(
        tempMatrix?: GameObjects.Components.TransformMatrix,
        parentMatrix?: GameObjects.Components.TransformMatrix,
    ): GameObjects.Components.TransformMatrix;
};

export type AttachOptions = {
    /** draw just BELOW this part (by its name in the editor), e.g. a gun under the right hand */
    below?: string;
    /** draw just ABOVE this part */
    above?: string;
    /**
     * Where on the bone it is glued: "pivot" (the start of the bone, default), "tip" (the end of the bone), or a
     * number along it: 0 = pivot, 0.5 = the middle, 1 = tip.
     */
    at?: "pivot" | "tip" | number;
    /** offset from that point, in the bone's own space (x along the bone, y across it) */
    x?: number;
    y?: number;
    /** extra rotation in radians */
    rotation?: number;
    /** false = only follow the bone's position, keep the object's own rotation (default true) */
    followRotation?: boolean;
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

/** channel by channel a * b, the same as a MULTIPLY tint */
function multiplyColor(a: number, b: number): number {
    const ch = (shift: number) =>
        Math.round((((a >> shift) & 255) * ((b >> shift) & 255)) / 255) <<
        shift;
    return ch(16) | ch(8) | ch(0);
}

/** blend two 0xrrggbb colours */
const mixColor = (a: number, b: number, t: number) => {
    const ch = (sh: number) =>
        Math.round(((a >> sh) & 255) * (1 - t) + ((b >> sh) & 255) * t);
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
};

const seed = () => (Math.random() * 0xffffffff) >>> 0;

// ---------------------------------------------------------------------------------------------------------------------
// maths
// ---------------------------------------------------------------------------------------------------------------------

const TAU = Math.PI * 2;

/** the short way round, never more than half a turn */
function lerpAngle(a: number, b: number, t: number): number {
    let d = (b - a) % TAU;
    if (d > Math.PI) d -= TAU;
    else if (d < -Math.PI) d += TAU;
    return a + d * t;
}

/** angle into -PI..PI */
function wrapAngle(a: number): number {
    let d = a % TAU;
    if (d > Math.PI) d -= TAU;
    else if (d < -Math.PI) d += TAU;
    return d;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

// ---------------------------------------------------------------------------------------------------------------------
// the rig: what about a file can be shared by every skeleton made from it
// ---------------------------------------------------------------------------------------------------------------------

type IKDef = {
    name: string;
    /** names of the target / pole objects from the editor */
    target: string;
    pole: string;
    /** bone indices: upper, lower */
    a: number;
    b: number;
    bend: 1 | -1;
};
type Rig = {
    data: ExportData;
    bones: ExportBone[];
    ik: IKDef[];
    ikByName: Map<string, number>;
    targetByName: Map<string, number>;
    poleByName: Map<string, number>;
    /** parent bone index, -1 for roots (bones are listed parents first) */
    parent: Int32Array;
    index: Map<string, number>;
};
const rigs = new WeakMap<ExportData, Rig>();
function rigOf(data: ExportData): Rig {
    let rig = rigs.get(data);
    if (rig) return rig;
    const bones = data.bones;
    const index = new Map<string, number>();
    bones.forEach((b, i) => index.set(b.name, i));
    const parent = new Int32Array(bones.length);
    bones.forEach(
        (b, i) =>
            (parent[i] = b.parent === null ? -1 : (index.get(b.parent) ?? -1)),
    );
    const ik: IKDef[] = [];
    const ikByName = new Map<string, number>();
    const targetByName = new Map<string, number>();
    const poleByName = new Map<string, number>();
    for (const c of data.ik ?? []) {
        const a = index.get(c.boneA);
        const b = index.get(c.boneB);
        // the lower bone has to be below the upper one (a long chain: a tail, a cape, any number of bones between)
        let below = false;
        if (a !== undefined && b !== undefined)
            for (let q = parent[b]; q >= 0; q = parent[q]) if (q === a) below = true;
        if (a === undefined || b === undefined || !below) {
            console.warn(
                `[skeletor] IK "${c.name}" needs two bones where the second is a child of the first, skipping it`,
            );
            continue;
        }
        ikByName.set(c.name, ik.length);
        const target = c.target ?? `${c.name} target`;
        const pole = c.pole ?? `${c.name} pole`;
        targetByName.set(target, ik.length);
        poleByName.set(pole, ik.length);
        ik.push({
            name: c.name,
            target,
            pole,
            a,
            b,
            bend: c.bend < 0 ? -1 : 1,
        });
    }
    rig = {
        data,
        bones,
        ik,
        ikByName,
        targetByName,
        poleByName,
        parent,
        index,
    };
    rigs.set(data, rig);
    return rig;
}

/** keys per bone index of one animation (undefined = the animation doesn't touch the bone) */
const trackCache = new WeakMap<ExportAnimation, (ExportKey[] | undefined)[]>();
function tracksOf(data: ExportData, anim: ExportAnimation) {
    let t = trackCache.get(anim);
    if (!t) {
        t = data.bones.map((b) => {
            const k = anim.bones[b.name];
            return k && k.length ? k : undefined;
        });
        trackCache.set(anim, t);
    }
    return t;
}

/** image file names a file needs (sprites, meshes and the pictures its look keys swap in) */
function imageNames(data: ExportData): Set<string> {
    const names = new Set<string>();
    for (const p of data.parts) if (p.image) names.add(p.image);
    for (const a of Object.values(data.animations))
        for (const keys of Object.values(a.look ?? {}))
            for (const k of keys) if (k.image) names.add(k.image);
    return names;
}

/** one animation being played; several at once while crossfading or blending */
type Layer = {
    name: string;
    anim: ExportAnimation;
    tracks: (ExportKey[] | undefined)[];
    /** seconds */
    dur: number;
    /** seconds into the animation (not wrapped) */
    time: number;
    speed: number;
    loop: boolean;
    weight: number;
    target: number;
    /** weight change per second towards target */
    rate: number;
    /** a non-looping animation that reached its end (COMPLETE was emitted) */
    done: boolean;
    /** driven by the shared blend phase instead of its own clock */
    synced: boolean;
    /** frame to sample, set once per update */
    frame: number;
    /** frame of the last animation-event check */
    lastFrame: number;
};
/** an animation playing on top of the base one, on some bones only (see playLayer) */
type Overlay = Layer & {
    slot: string;
    /** per bone, 0..1 (0 = not affected) */
    mask: Float32Array;
    mode: "replace" | "add";
    keyedOnly: boolean;
    /** the weight it fades to */
    strength: number;
    priority: number;
    fadeOut: number;
    /** fading out because it was stopped or replaced */
    leaving: boolean;
    /** fading out because it reached its end (the animation completed on its own) */
    ending: boolean;
    /** replaced by a newer animation in the same slot: it holds its weight until that one is fully in, then fades */
    replacedBy: Overlay | null;
};
type Override = {
    mode: "add" | "local" | "world" | "aim";
    /** radians (add / local / world) */
    value: number;
    /** aim: world position to point at */
    wx: number;
    wy: number;
    /** aim: radians added to the angle (for art that doesn't point along its bone) */
    offset: number;
    weight: number;
    limit: number | undefined;
};
/** what the game told one IK constraint */
type IKState = {
    hasTarget: boolean;
    /** objects the chain follows (world position, read every frame); tZone / pZone are the ones made by getIKTarget / getIKPole */
    tObj: IKFollower | null;
    pObj: IKFollower | null;
    tZone: GameObjects.Zone | null;
    pZone: GameObjects.Zone | null;
    /** world */
    tx: number;
    ty: number;
    hasPole: boolean;
    px: number;
    py: number;
    bend: 1 | -1;
    /** 0 = the animation, 1 = full IK */
    weight: number;
    weightTarget: number;
    weightRate: number;
};
type Plant = {
    ik: number;
    /** bone index checked against the ground */
    sample: number;
    opts: PlantOptions;
    info: PlantInfo;
};
/** an object glued to a bone (see attachToBone) */
type BoneAttachment = {
    obj: GameObjects.GameObject & {
        x: number;
        y: number;
        rotation: number;
        setPosition(x?: number, y?: number): unknown;
        setRotation(r?: number): unknown;
    };
    bone: number;
    /** where along the bone it sits: 0 = the pivot (start), 1 = the tip (end) */
    along: number;
    x: number;
    y: number;
    rotation: number;
    followRotation: boolean;
    below?: string;
    above?: string;
};

function frameOf(l: Layer): number {
    const a = l.anim;
    if (a.end <= 0) return 0;
    const f = Math.max(0, l.time) * a.fps;
    return l.loop ? f % a.end : Math.min(f, a.end);
}

/** the skeleton data behind a loader key (binary or JSON), parsed once per loaded file */
const parsedFiles = new WeakMap<object, ExportData>();
export function resolveSkeleton(
    scene: Scene,
    source: string | ExportData,
): ExportData {
    if (typeof source !== "string") return source;
    const raw = scene.cache.binary.has(source)
        ? scene.cache.binary.get(source)
        : scene.cache.json.get(source);
    if (!raw)
        throw new Error(
            `Skeletor: "${source}" is not loaded. Call this.load.skeleton("${source}", "path/file.skel") in preload() (or this.load.binary / this.load.json).`,
        );
    if (typeof raw !== "object") return parseSkeleton(raw);
    let d = parsedFiles.get(raw);
    if (!d) {
        d = parseSkeleton(raw);
        parsedFiles.set(raw, d);
    }
    return d;
}

/** an exported skeleton as a Phaser container. Add it, call play(), done. */
export class Skeleton extends GameObjects.Container {
    /**
     * the skeleton file this was made from. (Not called `data`: Phaser game objects already have a `data` property of
     * their own, which setData / getData use.)
     */
    readonly rigData: ExportData;
    /** "event" (ExportEvent, world point or null), "complete" (name), "loop" (name) */
    readonly signals = new Events.EventEmitter();

    private rig: Rig;
    private pose: SolvedPose;
    private parts: (GameObjects.GameObject | null)[] = [];
    private attached: {
        obj: GameObjects.Components.Transform;
        point: string;
        rotate: boolean;
    }[] = [];
    private boneAttachments: BoneAttachment[] = [];
    private fxRunning: Active[] = [];
    private effects = new Map<string, EffectDef>();
    private gNormal: GameObjects.Graphics;
    private gAdd: GameObjects.Graphics;
    private tmp = new GameObjects.Components.TransformMatrix();

    // playback
    private layers: Layer[] = [];
    private overlays: Overlay[] = [];
    private isPaused = false;
    private playbackSpeed = 1;
    private phase = 0;
    private blendSpeed = 1;
    private pending: [string, string, string?][] = [];
    // procedural control
    private overrides: (Override | undefined)[];
    private overrideCount = 0;
    private iks: IKState[];
    private plants: Plant[] = [];
    private plantGfx: GameObjects.Graphics | null = null;
    private plantTip = { x: 0, y: 0 };
    private tmpPose: BonePose = { x: 0, y: 0, rotation: 0, tipX: 0, tipY: 0 };
    private control: PoseControl;
    private solveMatrix: GameObjects.Components.TransformMatrix | null = null;
    // look
    private lit = false;
    private skin = new Map<string, string>();
    private colorTint = 0xffffff;
    private partIndexByName = new Map<string, number>();
    private _facing: Facing;
    private authored: Facing;
    private mag = 1;
    private turnTween: Tweens.Tween | null = null;
    private m1 = new GameObjects.Components.TransformMatrix();
    private m2 = new GameObjects.Components.TransformMatrix();
    private m3 = new GameObjects.Components.TransformMatrix();
    private m4 = new GameObjects.Components.TransformMatrix();
    private pt = new PhaserMath.Vector2();

    constructor(
        scene: Scene,
        x: number,
        y: number,
        data: ExportData,
        optionsIn: SkeletonOptions | string = {},
    ) {
        super(scene, x, y);
        const options: SkeletonOptions =
            typeof optionsIn === "string"
                ? { animation: optionsIn }
                : optionsIn;
        this.rigData = data;
        const rig = (this.rig = rigOf(data));
        this.overrides = new Array(rig.bones.length).fill(undefined);
        this.iks = rig.ik.map((d) => ({
            hasTarget: false,
            tObj: null,
            pObj: null,
            tZone: null,
            pZone: null,
            tx: 0,
            ty: 0,
            hasPole: false,
            px: 0,
            py: 0,
            bend: d.bend,
            weight: 0,
            weightTarget: 0,
            weightRate: 0,
        }));
        this.control = {
            delta: (i, _b, o) => this.sampleDelta(i, o),
            rotate: (i, r, x, y, pr) => this.rotateBone(i, r, x, y, pr),
        };
        data.parts.forEach((p, i) => {
            if (!this.partIndexByName.has(p.name))
                this.partIndexByName.set(p.name, i);
        });
        this.authored = options.authoredFacing ?? "right";
        this._facing = this.authored;
        if (options.speed !== undefined) this.playbackSpeed = options.speed;
        this.lit = !!options.lit;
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
        if (options.facing && options.facing !== this._facing)
            this.setFacing(options.facing);
        // "postupdate": after your scene's update() has moved the player, rotated it and set aim / IK targets, and just
        // before the frame is drawn, so the pose always matches this frame (no one-frame lag, even on a tilting body)
        scene.events.on("postupdate", this.onUpdate, this);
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
        const data = this.rigData;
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
        if (this.lit) this.applyLit();
        if (missing.size)
            console.warn(
                `Skeletor: missing textures: ${[...missing].join(", ")}. Load each one in preload(), e.g. this.load.image("${[...missing][0]}", "path/to/${[...missing][0]}") (the key may also be the name without ".png").`,
            );
        this.applyPose();
        // objects attached before the parts existed
        for (const a of this.boneAttachments) this.orderAttachment(a);
    }

    // ---------------------------------------------------------------- playback

    animations() {
        return Object.keys(this.rigData.animations);
    }

    getAnimationNames(): string[] {
        return this.animations();
    }

    has(name: string): boolean {
        return name in this.rigData.animations;
    }

    /** the animation that play() started last (null after stop() or blend()) */
    private current(): Layer | null {
        for (let i = this.layers.length - 1; i >= 0; i--) {
            const l = this.layers[i];
            if (l.target > 0 && !l.synced) return l;
        }
        return null;
    }

    /** the current animation's data (null when none is playing) */
    get animation(): ExportAnimation | null {
        return this.current()?.anim ?? null;
    }
    /** the current animation's name (null when none is playing, or while blend() is in charge) */
    get animationName(): string | null {
        return this.current()?.name ?? null;
    }
    /** seconds into the current animation */
    get time() {
        return this.current()?.time ?? 0;
    }
    set time(v: number) {
        const c = this.current();
        if (c) {
            c.time = v;
            c.done = false;
        }
    }
    /** playback speed of the current animation, 1 = normal */
    get speed() {
        return this.current()?.speed ?? 1;
    }
    set speed(v: number) {
        const c = this.current();
        if (c) c.speed = v;
    }
    get loop() {
        return this.current()?.loop ?? false;
    }
    set loop(v: boolean) {
        const c = this.current();
        if (c) c.loop = v;
    }
    get paused() {
        return this.isPaused;
    }
    set paused(v: boolean) {
        this.isPaused = v;
    }

    isPlaying(name?: string): boolean {
        const cur = this.current();
        if (!cur || this.isPaused) return false;
        return name === undefined || cur.name === name;
    }

    private animOf(name: string): ExportAnimation | null {
        const a = this.rigData.animations[name];
        if (!a)
            console.warn(
                `[skeletor] no animation called "${name}" (the file has: ${this.animations().join(", ")})`,
            );
        return a ?? null;
    }

    private makeLayer(
        name: string,
        a: ExportAnimation,
        o: { startTime?: number; speed?: number; loop?: boolean },
    ): Layer {
        const l: Layer = {
            name,
            anim: a,
            tracks: tracksOf(this.rigData, a),
            dur: a.fps > 0 ? a.end / a.fps : 0,
            time: o.startTime ?? 0,
            speed: o.speed ?? 1,
            loop: o.loop ?? a.loop,
            weight: 1,
            target: 1,
            rate: 0,
            done: false,
            synced: false,
            frame: 0,
            lastFrame: -1,
        };
        if (l.time > 0) l.lastFrame = frameOf(l) - 1e-6;
        return l;
    }

    /**
     * Start an animation. Events on frame 0 fire right away. Calling it again for the animation that is already
     * playing does nothing (so it is safe every frame), unless you pass `restart` or `startTime`; a finished
     * non-looping animation starts over. `fade` crossfades from what was playing.
     */
    play(name: string, options: PlayOptions = {}) {
        const a = this.rigData.animations[name];
        if (!a)
            throw new Error(
                `Skeletor: no animation "${name}" (have: ${this.animations().join(", ")})`,
            );
        this.isPaused = false;
        const start = options.startTime ?? options.from;
        const cur = this.current();
        if (
            !options.restart &&
            start === undefined &&
            cur &&
            cur.name === name &&
            !cur.done
        ) {
            if (options.speed !== undefined) cur.speed = options.speed;
            if (options.loop !== undefined) cur.loop = options.loop;
            return this;
        }
        const layer = this.makeLayer(name, a, {
            startTime: start,
            speed: options.speed,
            loop: options.loop,
        });
        const fade = Math.max(0, options.fade ?? 0);
        if (fade > 0 && this.layers.length) {
            for (const l of this.layers) {
                l.target = 0;
                l.rate = l.weight / fade;
            }
            layer.weight = 0;
            layer.rate = 1 / fade;
        } else {
            this.layers.length = 0; // a cut
        }
        this.layers.push(layer);
        this.refresh();
        this.emit(SkeletonEvents.START, name);
        this.signals.emit("start", name);
        return this;
    }

    /**
     * Play several animations at once, each at its own weight, kept in step (a walk and a run blended by speed).
     * `blend({ walk: 0.3, run: 0.7 })`. Animations left out fade away. All of them loop in sync.
     */
    blend(
        weights: Record<string, number>,
        opts: { speed?: number; fade?: number } = {},
    ): this {
        const fade = Math.max(0, opts.fade ?? 0);
        if (opts.speed !== undefined) this.blendSpeed = opts.speed;
        if (!this.layers.some((l) => l.synced)) {
            let lead: Layer | null = null;
            for (const l of this.layers)
                if (!lead || l.weight > lead.weight) lead = l;
            this.phase =
                lead && lead.dur > 0
                    ? (((lead.time / lead.dur) % 1) + 1) % 1
                    : 0;
        }
        for (const l of this.layers) {
            if (l.name in weights && l.target > 0) continue;
            l.target = 0;
            if (fade > 0) l.rate = l.weight / fade;
            else l.weight = 0;
        }
        for (const [name, w] of Object.entries(weights)) {
            const anim = this.animOf(name);
            if (!anim) continue;
            let l = this.layers.find((x) => x.name === name && x.target > 0);
            if (!l) {
                l = this.makeLayer(name, anim, { loop: true });
                l.weight = fade > 0 ? 0 : w;
                l.target = w;
                l.synced = true;
                this.layers.push(l);
            }
            l.synced = true;
            l.loop = true;
            l.target = Math.max(0, w);
            if (fade > 0) l.rate = Math.abs(l.target - l.weight) / fade;
            else l.weight = l.target;
        }
        this.refresh();
        return this;
    }

    /** go back to the setup pose (stops layers too) */
    stop() {
        this.layers.length = 0;
        this.overlays.length = 0;
        this.refresh();
        return this;
    }

    pause(): this {
        this.isPaused = true;
        return this;
    }

    resume(): this {
        this.isPaused = false;
        return this;
    }

    /** 1 = normal, 0.5 = slow motion; affects everything (animations, layers, IK fades, foot planting) */
    setTimeScale(s: number): this {
        this.playbackSpeed = s;
        return this;
    }

    /** jump the current animation to this many seconds in */
    setTime(seconds: number): this {
        const cur = this.current();
        if (cur) {
            cur.time = seconds;
            cur.done = false;
        }
        this.refresh();
        return this;
    }

    /** the animation frame now (fractional) */
    frame() {
        const l = this.current();
        return l ? frameOf(l) : 0;
    }

    // ---------------------------------------------------------------- animation layers

    /**
     * Play an animation on top of the base one, on some bones only (an upper-body attack over running legs), in a
     * named slot. See LayerOptions. A new animation in the same slot replaces the old one.
     */
    playLayer(slot: string, name: string, opts: LayerOptions = {}): this {
        const anim = this.animOf(name);
        if (!anim) return this;
        const fade = Math.max(0, opts.fade ?? 0.1);
        const strength = clamp01(opts.weight ?? 1);
        const live = this.overlays.find(
            (o) => o.slot === slot && o.target > 0 && !o.leaving && !o.ending,
        );
        if (live && live.name === name && !opts.restart && !live.done) {
            if (opts.speed !== undefined) live.speed = opts.speed;
            if (opts.weight !== undefined && live.strength !== strength) {
                live.strength = strength;
                live.target = strength;
                live.rate =
                    Math.abs(strength - live.weight) / Math.max(fade, 1e-4);
            }
            return this;
        }
        const mask = this.maskFor(opts);
        if (!mask) return this;
        const base = this.makeLayer(name, anim, {
            startTime: opts.startTime,
            speed: opts.speed,
            loop: opts.loop,
        });
        const layer: Overlay = {
            ...base,
            weight: fade > 0 ? 0 : strength,
            target: strength,
            rate: fade > 0 ? strength / fade : 0,
            slot,
            mask,
            mode: opts.mode ?? "replace",
            keyedOnly: opts.keyedOnly ?? true,
            strength,
            priority: opts.priority ?? 0,
            fadeOut: Math.max(0, opts.fadeOut ?? fade),
            leaving: false,
            ending: false,
            replacedBy: null,
        };
        for (const o of this.overlays) {
            if (o.slot !== slot || o.leaving || o.ending) continue;
            o.leaving = true;
            o.target = o.weight;
            o.rate = 0;
            o.replacedBy = layer;
        }
        this.overlays.push(layer);
        this.overlays.sort((a, b) => a.priority - b.priority); // stable: same priority keeps start order
        this.refresh();
        this.emit(SkeletonEvents.START, name, slot);
        this.signals.emit("start", name, slot);
        return this;
    }

    /** fade a layer out and remove it (all layers without a slot name). */
    stopLayer(slot?: string, fadeSeconds = 0.1): this {
        for (let i = this.overlays.length - 1; i >= 0; i--) {
            const o = this.overlays[i];
            if (slot !== undefined && o.slot !== slot) continue;
            if (fadeSeconds > 0) {
                o.target = 0;
                o.rate = o.weight / fadeSeconds;
                o.leaving = true;
                o.replacedBy = null;
            } else this.overlays.splice(i, 1);
        }
        this.refresh();
        return this;
    }

    /** is something playing in this layer slot (optionally: this animation) */
    isLayerPlaying(slot: string, name?: string): boolean {
        return this.overlays.some(
            (o) =>
                o.slot === slot &&
                !o.leaving &&
                o.target > 0 &&
                (name === undefined || o.name === name),
        );
    }

    /** which bones a layer touches (null + a warning if a bone name is wrong) */
    private maskFor(opts: LayerOptions): Float32Array | null {
        const rig = this.rig;
        const n = rig.bones.length;
        const mask = new Float32Array(n);
        const kids = opts.children ?? true;
        const mark = (names: string[]): Uint8Array | null => {
            const flag = new Uint8Array(n);
            for (const name of names) {
                const i = rig.index.get(name);
                if (i === undefined) {
                    console.warn(
                        `[skeletor] no bone called "${name}" (the file has: ${rig.bones.map((b) => b.name).join(", ")})`,
                    );
                    return null;
                }
                flag[i] = 1;
            }
            // bones are listed parents first, so one pass passes the flag down
            if (kids)
                for (let i = 0; i < n; i++) {
                    const p = rig.parent[i];
                    if (p >= 0 && flag[p]) flag[i] = 1;
                }
            return flag;
        };
        const inc = opts.bones && opts.bones.length ? mark(opts.bones) : null;
        if (opts.bones && opts.bones.length && !inc) return null;
        const exc =
            opts.except && opts.except.length ? mark(opts.except) : null;
        if (opts.except && opts.except.length && !exc) return null;
        for (let i = 0; i < n; i++)
            mask[i] = (inc ? inc[i] : 1) && !(exc && exc[i]) ? 1 : 0;
        return mask;
    }

    // ---------------------------------------------------------------- facing

    /**
     * Where this skeleton's origin is in the WORLD. Its own x / y are relative to its parent when it sits inside a
     * container (a player body, say), so anything compared with a world position must use this instead.
     */
    private worldOrigin() {
        const m = this.getWorldTransformMatrix(this.m3, this.m4);
        return { x: m.tx, y: m.ty };
    }

    /** "left" or "right" */
    get facing(): Facing {
        return this._facing;
    }

    /**
     * Flip to face left or right (a mirror of the whole character, sprites included).
     * With turnSeconds > 0 it squashes through the middle over that time instead of snapping.
     */
    setFacing(dir: Facing, turnSeconds = 0): this {
        this._facing = dir;
        this.turnTween?.stop();
        this.turnTween = null;
        const mag = Math.abs(this.scaleX) || this.mag;
        this.mag = mag;
        const target = (dir === this.authored ? 1 : -1) * mag;
        if (turnSeconds > 0 && this.scaleX !== target) {
            this.turnTween = this.scene.tweens.add({
                targets: this,
                scaleX: target,
                duration: turnSeconds * 1000,
                ease: "Sine.easeInOut",
                onComplete: () => {
                    this.turnTween = null;
                },
            });
        } else {
            this.scaleX = target;
        }
        return this;
    }

    faceLeft(turnSeconds = 0): this {
        return this._facing === "left"
            ? this
            : this.setFacing("left", turnSeconds);
    }

    faceRight(turnSeconds = 0): this {
        return this._facing === "right"
            ? this
            : this.setFacing("right", turnSeconds);
    }

    flip(turnSeconds = 0): this {
        return this.setFacing(
            this._facing === "left" ? "right" : "left",
            turnSeconds,
        );
    }

    /** face a world x position (ignored while within deadZone pixels of it, so it doesn't jitter) */
    faceTowards(worldX: number, turnSeconds = 0, deadZone = 1): this {
        const ox = this.worldOrigin().x;
        if (Math.abs(worldX - ox) < deadZone) return this;
        return worldX < ox
            ? this.faceLeft(turnSeconds)
            : this.faceRight(turnSeconds);
    }

    // ---------------------------------------------------------------- bone overrides

    /**
     * Steer a bone by code on top of the animation (procedural animation).
     *   "add"   : turn it by `radians` more than the animation does (e.g. breathing, recoil)
     *   "local" : set its rotation relative to its parent
     *   "world" : set its rotation in the skeleton's space
     * Stays active until clearBoneOverride().
     */
    setBoneRotation(
        bone: string,
        radians: number,
        mode: "add" | "local" | "world" = "add",
        opts: BoneOverrideOptions = {},
    ): this {
        return this.setOverride(
            bone,
            { mode, value: radians, wx: 0, wy: 0, offset: 0 },
            opts,
        );
    }

    /**
     * Point a bone at a world position (aiming, looking). Call it every frame with the target's position.
     * `offset` (radians) is for art that doesn't point along its bone; `limit` keeps it within that many radians of rest.
     * Flipping is handled: aiming while facing left just works.
     */
    aimBone(
        bone: string,
        worldX: number,
        worldY: number,
        opts: BoneOverrideOptions & { offset?: number } = {},
    ): this {
        return this.setOverride(
            bone,
            {
                mode: "aim",
                value: 0,
                wx: worldX,
                wy: worldY,
                offset: opts.offset ?? 0,
            },
            opts,
        );
    }

    /** remove the override of one bone, or of all bones */
    clearBoneOverride(bone?: string): this {
        if (bone === undefined) {
            this.overrides.fill(undefined);
            this.overrideCount = 0;
            return this;
        }
        const i = this.rig.index.get(bone);
        if (i !== undefined && this.overrides[i]) {
            this.overrides[i] = undefined;
            this.overrideCount--;
        }
        return this;
    }

    private setOverride(
        bone: string,
        o: Pick<Override, "mode" | "value" | "wx" | "wy" | "offset">,
        opts: BoneOverrideOptions,
    ): this {
        const i = this.rig.index.get(bone);
        if (i === undefined) {
            console.warn(`[skeletor] no bone called "${bone}"`);
            return this;
        }
        if (!this.overrides[i]) this.overrideCount++;
        this.overrides[i] = {
            ...o,
            weight: opts.weight ?? 1,
            limit: opts.limit,
        };
        return this;
    }

    // ---------------------------------------------------------------- IK

    /** a bone's pivot and tip in the skeleton's own space (before the container's position / flip / scale) */
    getBoneLocal(
        name: string,
        out: BonePose = { x: 0, y: 0, rotation: 0, tipX: 0, tipY: 0 },
    ): BonePose | null {
        const b = this.pose.bones[name];
        if (!b) return null;
        out.x = b.x;
        out.y = b.y;
        out.rotation = b.rotation;
        out.tipX = b.tipX;
        out.tipY = b.tipY;
        return out;
    }

    /** names of the IK constraints in the file (as named in the editor) */
    getIKNames(): string[] {
        return this.rig.ik.map((k) => k.name);
    }

    /**
     * Pull an IK constraint toward a WORLD position (game coordinates), every frame until clearIK. `weight` 0..1
     * blends from the animation; without it the IK switches fully on (and stays at whatever setIKWeight gave it).
     */
    setIK(name: string, worldX: number, worldY: number, weight?: number): this {
        const k = this.ikState(name);
        if (!k) return this;
        k.tObj = null; // plain numbers take over from an object
        k.hasTarget = true;
        k.tx = worldX;
        k.ty = worldY;
        if (weight !== undefined) this.setIKWeight(name, weight);
        else if (k.weightTarget <= 0) this.setIKWeight(name, 1);
        return this;
    }

    /** same as setIK */
    setIKTarget(
        name: string,
        worldX: number,
        worldY: number,
        weight?: number,
    ): this {
        return this.setIK(name, worldX, worldY, weight);
    }

    /**
     * Which way the middle joint (knee / elbow) bends: towards this WORLD position. Without a pole it bends the way
     * it did in the editor, relative to the character, so it keeps bending forward when the character flips.
     */
    setIKPole(name: string, worldX: number, worldY: number): this {
        const k = this.ikState(name);
        if (!k) return this;
        k.pObj = null;
        k.hasPole = true;
        k.px = worldX;
        k.py = worldY;
        return this;
    }

    /** go back to the exported bend direction after setIKPole */
    clearIKPole(name: string): this {
        const k = this.ikState(name);
        if (k) {
            k.hasPole = false;
            k.pObj = null;
        }
        return this;
    }

    /** force the bend direction: 1 or -1 (-1 = the other way round than in the editor) */
    setIKBend(name: string, side: 1 | -1): this {
        const k = this.ikState(name);
        if (k) k.bend = side < 0 ? -1 : 1;
        return this;
    }

    /**
     * How much the IK wins over the animation, 0..1 (0 = off, the bones just play the animation).
     * With fadeSeconds it eases there, e.g. setIKWeight("leg", 0, 0.2) lets go of the ground smoothly.
     */
    setIKWeight(name: string, weight: number, fadeSeconds = 0): this {
        const k = this.ikState(name);
        if (!k) return this;
        k.weightTarget = clamp01(weight);
        if (fadeSeconds > 0) {
            k.weightRate = Math.abs(k.weightTarget - k.weight) / fadeSeconds;
        } else {
            k.weight = k.weightTarget;
            k.weightRate = 0;
        }
        return this;
    }

    /** give the IK back to the animation (one constraint, or all of them) */
    clearIK(name?: string): this {
        const list = name === undefined ? this.iks : [this.ikState(name)];
        for (const k of list) {
            if (!k) continue;
            k.hasTarget = false;
            k.hasPole = false;
            k.tObj = null; // the Zones made by getIKTarget / getIKPole stay; asking for them again switches the IK back on
            k.pObj = null;
            k.weight = 0;
            k.weightTarget = 0;
            k.weightRate = 0;
        }
        return this;
    }

    /** is this IK doing something right now (it has a target and a weight above 0) */
    isIKActive(name: string): boolean {
        const k = this.ikState(name);
        return !!k && k.hasTarget && k.weight > 0;
    }

    /**
     * The object that controls an IK target, found by the NAME it has in the editor ("Left leg target"; the IK's own
     * name, "Left leg", works too). Move it, tween it, or attach it to a sprite / physics body (set its x / y, or
     * `hero.bindIKTarget(name, sprite)`): the chain reaches it every frame. Its x / y are WORLD coordinates.
     *
     * The first call makes an invisible Zone on the tip of the chain (so nothing jumps), switches the IK on and returns
     * it. If you bound your own object it returns that one.
     *   const foot = hero.getIKTarget("Left leg target");
     *   foot.setPosition(groundX, groundY);     // or this.tweens.add({ targets: foot, y: 300 }) ...
     * The IK reads the object when the skeleton updates (before your update()): call hero.step(0) after moving it if
     * you need the very same frame.
     */
    getIKTarget(name: string): IKFollower {
        const i = this.ikIndex(name, this.rig.targetByName);
        if (i === undefined) return this.detachedZone(); // unknown name: warned already; a loose object so your code keeps running
        const k = this.iks[i];
        if (!k.tObj) {
            if (!k.tZone) {
                const tip = this.getBone(
                    this.rig.bones[this.rig.ik[i].b].name,
                    this.tmpPose,
                )!;
                k.tZone = this.makeZone(tip.tipX, tip.tipY);
            }
            k.tObj = k.tZone;
        }
        k.hasTarget = true;
        this.readFollower(k.tObj, this.pt);
        k.tx = this.pt.x;
        k.ty = this.pt.y;
        if (k.weightTarget <= 0) this.setIKWeight(this.rig.ik[i].name, 1);
        return k.tObj!;
    }

    /**
     * The object that controls where the knee / elbow bends, found by its editor name ("Left leg pole"). The joint
     * bends towards it. It starts in front of the joint, on the side the editor had it. Same rules as getIKTarget.
     */
    getIKPole(name: string): IKFollower {
        const i = this.ikIndex(name, this.rig.poleByName);
        if (i === undefined) return this.detachedZone();
        const k = this.iks[i];
        if (!k.pObj) {
            if (!k.pZone) {
                const def = this.rig.ik[i];
                const a = this.getBoneLocal(
                    this.rig.bones[def.a].name,
                    this.tmpPose,
                )!;
                const rx = a.x;
                const ry = a.y;
                const b = this.getBoneLocal(
                    this.rig.bones[def.b].name,
                    this.tmpPose,
                )!;
                const dx = b.tipX - rx;
                const dy = b.tipY - ry;
                const len = Math.hypot(dx, dy) || 1;
                const side = k.bend;
                // in front of the joint along the bend side, in the skeleton's space; then into the world
                const lx = b.x + (side * -dy * 60) / len;
                const ly = b.y + (side * dx * 60) / len;
                const m = this.getWorldTransformMatrix(this.m3, this.m4);
                m.transformPoint(lx, ly, this.pt);
                k.pZone = this.makeZone(this.pt.x, this.pt.y);
            }
            k.pObj = k.pZone;
        }
        k.hasPole = true;
        this.readFollower(k.pObj, this.pt);
        k.px = this.pt.x;
        k.py = this.pt.y;
        return k.pObj!;
    }

    /** make your own object (a sprite, a physics body's sprite ...) the IK target; null lets go of it */
    bindIKTarget(name: string, obj: IKFollower | null): this {
        const i = this.ikIndex(name, this.rig.targetByName);
        if (i === undefined) return this;
        const k = this.iks[i];
        k.tObj = obj;
        if (obj) {
            k.hasTarget = true;
            if (k.weightTarget <= 0) this.setIKWeight(this.rig.ik[i].name, 1);
        }
        return this;
    }

    /** make your own object the IK pole; null lets go of it */
    bindIKPole(name: string, obj: IKFollower | null): this {
        const i = this.ikIndex(name, this.rig.poleByName);
        if (i === undefined) return this;
        const k = this.iks[i];
        k.pObj = obj;
        k.hasPole = !!obj;
        return this;
    }

    /** names of the target objects, as named in the editor */
    getIKTargetNames(): string[] {
        return this.rig.ik.map((k) => k.target);
    }

    /** names of the pole objects, as named in the editor */
    getIKPoleNames(): string[] {
        return this.rig.ik.map((k) => k.pole);
    }

    /** a throw-away object for a name that doesn't exist, so `getIKTarget("typo").setPosition(...)` doesn't crash */
    private detachedZone(): GameObjects.Zone {
        return new GameObjects.Zone(this.scene, 0, 0, 1, 1);
    }

    private makeZone(x: number, y: number): GameObjects.Zone {
        const z = new GameObjects.Zone(this.scene, x, y, 1, 1);
        this.scene.add.existing(z);
        return z;
    }

    /** world position of a follower (handles being inside a Container) */
    private readFollower(o: IKFollower, out: { x: number; y: number }) {
        if (o.parentContainer) {
            const m = o.getWorldTransformMatrix(this.m3, this.m4);
            out.x = m.tx;
            out.y = m.ty;
        } else {
            out.x = o.x;
            out.y = o.y;
        }
    }

    /** pull the followed objects' positions into the IK states (a destroyed object lets go) */
    private readFollowers() {
        for (const k of this.iks) {
            if (k.tObj) {
                if (!k.tObj.scene) k.tObj = null;
                else {
                    this.readFollower(k.tObj, this.pt);
                    k.tx = this.pt.x;
                    k.ty = this.pt.y;
                }
            }
            if (k.pObj) {
                if (!k.pObj.scene) {
                    k.pObj = null;
                    k.hasPole = false;
                } else {
                    this.readFollower(k.pObj, this.pt);
                    k.px = this.pt.x;
                    k.py = this.pt.y;
                }
            }
        }
    }

    /** an IK by the name of the IK, or by the name of its target / pole object */
    private ikIndex(
        name: string,
        byObjectName: Map<string, number>,
    ): number | undefined {
        const i = byObjectName.get(name) ?? this.rig.ikByName.get(name);
        if (i === undefined) {
            console.warn(
                `[skeletor] nothing called "${name}" (IK: ${this.getIKNames().join(", ") || "none"}; ` +
                    `targets: ${this.getIKTargetNames().join(", ") || "none"}; poles: ${this.getIKPoleNames().join(", ") || "none"})`,
            );
        }
        return i;
    }

    /**
     * An IK by its own name ("IK 3"), by the name of its target object ("r-hand-target") or by the name of its pole
     * object ("IK 3 pole"). Every IK method that takes a `name` goes through here.
     */
    private ikState(name: string): IKState | undefined {
        const i =
            this.rig.ikByName.get(name) ??
            this.rig.targetByName.get(name) ??
            this.rig.poleByName.get(name);
        if (i === undefined) {
            console.warn(
                `[skeletor] nothing called "${name}" (IK: ${this.getIKNames().join(", ") || "none"}; ` +
                    `targets: ${this.getIKTargetNames().join(", ") || "none"}; poles: ${this.getIKPoleNames().join(", ") || "none"})`,
            );
            return undefined;
        }
        return this.iks[i];
    }

    // ---------------------------------------------------------------- foot planting

    /**
     * Keep a leg (an IK from the editor) on the ground while the animation plays. Call it ONCE; after that it runs
     * every frame by itself. Each frame it asks where the animation alone would put the foot, asks YOUR raycast where
     * the ground is under it, and moves the foot to the ground while it is planted, and lets the animation lift it when
     * it is swinging. So running up a slope or over a step keeps the feet on the floor and the animation intact.
     *
     *   hero.plantBone("Left leg", { ground: (x, y) => this.groundYAt(x, y, this.body), bone: "Foot_L" });
     *   hero.plantBone("Right leg", { ground: (x, y) => this.groundYAt(x, y, this.body), bone: "Foot_R" });
     *
     * `name` is the IK (or its target's name) from the editor. It takes over that IK: don't also call
     * setIKTarget / getIKTarget on it. unplantBone(name) gives it back.
     */
    plantBone(name: string, opts: PlantOptions): this {
        const i = this.ikIndex(name, this.rig.targetByName);
        if (i === undefined) return this;
        const def = this.rig.ik[i];
        let sample = def.b;
        if (opts.bone !== undefined) {
            const bi = this.rig.index.get(opts.bone);
            if (bi === undefined) {
                console.warn(
                    `[skeletor] plantBone: no bone called "${opts.bone}" (the file has: ${this.rig.bones.map((b) => b.name).join(", ")})`,
                );
                return this;
            }
            sample = bi;
        }
        const k = this.iks[i];
        const existing = this.plants.find((p) => p.ik === i);
        if (existing) {
            existing.sample = sample;
            existing.opts = opts;
            existing.info.bone = this.rig.bones[sample].name;
        } else {
            this.plants.push({
                ik: i,
                sample,
                opts,
                info: {
                    ik: def.name,
                    bone: this.rig.bones[sample].name,
                    hit: false,
                    groundY: null,
                    footX: 0,
                    footY: 0,
                    chainX: 0,
                    chainY: 0,
                    targetX: 0,
                    targetY: 0,
                    level: 0,
                    lift: 0,
                    shift: 0,
                    clamped: false,
                    planted: 0,
                    weight: 0,
                },
            });
            k.tObj = null; // numbers from the plant take over from any object
            k.hasTarget = true;
        }
        return this;
    }

    /** stop planting this leg: the IK goes back to what the animation does (fades over `fadeSeconds`) */
    unplantBone(name: string, fadeSeconds = 0.1): this {
        const i = this.ikIndex(name, this.rig.targetByName);
        if (i === undefined) return this;
        const at = this.plants.findIndex((p) => p.ik === i);
        if (at >= 0) {
            this.plants.splice(at, 1);
            this.setIKWeight(this.rig.ik[i].name, 0, fadeSeconds);
        }
        return this;
    }

    private updatePlants(dt: number) {
        this.plantGfx?.clear();
        if (!this.plants.length) return;
        // where the animation alone puts the feet (no IK), in world space
        const base = this.solveNow(true);
        const world = (
            name: string,
            tip: boolean,
            out: { x: number; y: number },
        ) => {
            const b = base.bones[name];
            const w = tip
                ? this.toWorld(b.tipX, b.tipY, 0)
                : this.toWorld(b.x, b.y, 0);
            out.x = w.x;
            out.y = w.y;
        };
        const foot = { x: 0, y: 0 };
        for (const p of this.plants) {
            const def = this.rig.ik[p.ik];
            const k = this.iks[p.ik];
            const o = p.opts;
            const tip = this.plantTip;
            world(this.rig.bones[p.sample].name, true, foot);
            const sx = foot.x;
            const sy = foot.y;
            world(this.rig.bones[def.b].name, true, tip);
            const level =
                typeof o.groundLevel === "function"
                    ? o.groundLevel()
                    : (o.groundLevel ?? this.worldOrigin().y);
            const gy = o.ground(sx, sy);
            let planted = 0;
            let shift = 0;
            let clamped = false;
            const hit = gy !== null && gy !== undefined && Number.isFinite(gy);
            if (hit) {
                const lift = level - sy; // how high the animation holds the foot above the flat ground
                const height = Math.max(o.plantHeight ?? 48, 1e-3);
                planted = clamp01(1 - lift / height);
                const max = Math.abs(o.maxShift ?? 100);
                const want = (gy as number) - level - (o.offset ?? 0);
                shift = Math.max(-max, Math.min(max, want));
                clamped = shift !== want;
            }
            k.tObj = null;
            k.hasTarget = true;
            k.tx = tip.x;
            k.ty = tip.y + shift;
            const smooth = o.smooth ?? 0.05;
            k.weightTarget = planted;
            if (smooth > 0 && dt > 0) {
                const d = dt / smooth;
                k.weight += (planted - k.weight) * Math.min(1, d);
                if (Math.abs(planted - k.weight) < 1e-3) k.weight = planted;
            } else k.weight = planted;
            k.weightRate = 0;
            const inf = p.info;
            inf.hit = hit;
            inf.groundY = hit ? (gy as number) : null;
            inf.footX = sx;
            inf.footY = sy;
            inf.chainX = tip.x;
            inf.chainY = tip.y;
            inf.targetX = k.tx;
            inf.targetY = k.ty;
            inf.level = level;
            inf.lift = level - sy;
            inf.shift = shift;
            inf.clamped = clamped;
            inf.planted = planted;
            inf.weight = k.weight;
            if (this.plantGfx) this.drawPlant(this.plantGfx, inf);
        }
    }

    /**
     * What plantBone decided on the last update (see PlantInfo): the foot position, where the ground check hit, where
     * the leg is sent, how planted it is ... Handy to log or draw. It is a live object that updates every frame.
     *   const info = hero.getPlantInfo("IK 1");   console.log(info?.hit, info?.groundY, info?.planted);
     * null if that leg isn't planted (plantBone not called for it).
     */
    getPlantInfo(name: string): Readonly<PlantInfo> | null {
        const i =
            this.rig.ikByName.get(name) ?? this.rig.targetByName.get(name);
        if (i === undefined) return null;
        return this.plants.find((p) => p.ik === i)?.info ?? null;
    }

    /**
     * Draw the planting on screen (world space) so you can see what it does. Call it once with true; false removes it.
     *   white dot  = the foot tip your ground check was asked about
     *   yellow line= the ray down to the ground, green dot = hit and planted, orange dot = hit but the foot is in the air
     *   red ring   = no ground found
     *   cyan dot   = where the leg is sent, with a line from the chain tip
     */
    setPlantDebug(on = true): this {
        if (on && !this.plantGfx) {
            this.plantGfx = this.scene.add.graphics();
            this.plantGfx.setDepth(100000);
        } else if (!on && this.plantGfx) {
            this.plantGfx.destroy();
            this.plantGfx = null;
        }
        return this;
    }

    private drawPlant(g: GameObjects.Graphics, i: PlantInfo) {
        if (i.hit && i.groundY !== null) {
            g.lineStyle(1, 0xffff00, 0.9);
            g.lineBetween(i.footX, i.footY, i.footX, i.groundY);
            g.fillStyle(i.planted > 0.5 ? 0x00ff88 : 0xff9900, 1);
            g.fillCircle(i.footX, i.groundY, 5);
        } else {
            g.lineStyle(2, 0xff3b3b, 1);
            g.strokeCircle(i.footX, i.footY, 9);
        }
        g.fillStyle(0xffffff, 1);
        g.fillCircle(i.footX, i.footY, 3);
        g.lineStyle(1, 0x00e5ff, 0.8);
        g.lineBetween(i.chainX, i.chainY, i.targetX, i.targetY);
        g.fillStyle(0x00e5ff, 1);
        g.fillCircle(i.targetX, i.targetY, 4);
    }

    // ---------------------------------------------------------------- parts, skins, lighting

    /** true when the file has a bone with this name */
    hasBone(name: string): boolean {
        return this.rig.index.has(name);
    }

    getPartNames(): string[] {
        return this.rigData.parts.map((p) => p.name);
    }

    /** the game object drawing a part (by its name in the editor), null before it exists (embedded pictures) or when there is none */
    getPart(name: string): GameObjects.GameObject | null {
        const i = this.partIndexByName.get(name);
        if (i === undefined) {
            console.warn(
                `[skeletor] no part called "${name}" (the file has: ${this.getPartNames().join(", ")})`,
            );
            return null;
        }
        return this.parts[i] ?? null;
    }

    /** the texture a part is drawn with: its skin, else the picture the file names */
    private skinFor(part: string, image: string): string {
        return this.skin.get(part) ?? this.texFor(image);
    }

    /** swap one part's picture for another loaded texture (kept until setSkin(null) or another swap) */
    setPartImage(part: string, textureKey: string): this {
        const i = this.partIndexByName.get(part);
        if (i === undefined) {
            console.warn(
                `[skeletor] no part called "${part}" (the file has: ${this.getPartNames().join(", ")})`,
            );
            return this;
        }
        const p = this.rigData.parts[i];
        if (p.type === "rect" || !p.image) {
            console.warn(
                `[skeletor] "${part}" is not a picture part, so its picture can't be swapped`,
            );
            return this;
        }
        if (!this.scene.textures.exists(textureKey)) {
            console.warn(
                `[skeletor] image "${textureKey}" is not loaded (this.load.image("${textureKey}", ...) in preload)`,
            );
            return this;
        }
        this.skin.set(part, textureKey);
        this.refresh();
        return this;
    }

    /**
     * Swap several parts' pictures at once: { partName: textureKey }. Parts not listed go back to their own picture;
     * null removes the skin.
     */
    setSkin(images: Record<string, string> | null): this {
        this.skin.clear();
        if (images)
            for (const [name, key] of Object.entries(images)) {
                if (!this.partIndexByName.has(name)) {
                    console.warn(
                        `[skeletor] setSkin: no part called "${name}" (the file has: ${this.getPartNames().join(", ")})`,
                    );
                    continue;
                }
                if (!this.scene.textures.exists(key)) {
                    console.warn(
                        `[skeletor] setSkin: image "${key}" is not loaded`,
                    );
                    continue;
                }
                this.skin.set(name, key);
            }
        this.refresh();
        return this;
    }

    /**
     * multiply every part by a colour, like Sprite.setTint (WebGL only for pictures). Stays until clearTint().
     * A keyed flash still shows over it. Particle effects and attached objects keep their own colours.
     */
    setTint(color: number): this {
        this.colorTint = color;
        this.applyPose();
        return this;
    }

    clearTint(): this {
        return this.setTint(0xffffff);
    }

    /** let the scene's lights affect the picture parts (needs lights enabled in your scene) */
    setLit(on = true): this {
        this.lit = on;
        this.applyLit();
        return this;
    }

    private applyLit() {
        const on = this.lit;
        for (const obj of this.parts) {
            if (!obj) continue;
            const o = obj as unknown as {
                setLighting?: (v: boolean) => unknown;
                setPipeline?: (v: string) => unknown;
                resetPipeline?: () => unknown;
            };
            if (typeof o.setLighting === "function") o.setLighting(on);
            else if (on && typeof o.setPipeline === "function")
                o.setPipeline("Light2D");
            else if (!on && typeof o.resetPipeline === "function")
                o.resetPipeline();
        }
    }

    get isLit(): boolean {
        return this.lit;
    }

    // ---------------------------------------------------------------- points, bones, attachments

    /** an attachment point in world (game) coordinates */
    getPoint(name: string): { x: number; y: number; rotation: number } | null {
        const p = solvePoint(this.rigData, this.pose, name);
        return p ? this.toWorld(p.x, p.y, p.rotation) : null;
    }

    /** a bone's pivot and tip in world (game) coordinates (with the animation, IK and overrides applied) */
    getBone(
        name: string,
        out: BonePose = { x: 0, y: 0, rotation: 0, tipX: 0, tipY: 0 },
    ): BonePose | null {
        const b = this.pose.bones[name];
        if (!b) return null;
        return this.boneToWorld(b, out);
    }

    /** same as getBone (the name older versions used) */
    getBoneWorld(name: string, out?: BonePose): BonePose | null {
        return this.getBone(name, out);
    }

    /** where the animation alone puts a bone, ignoring IK targets, in world coordinates */
    getAnimatedBoneWorld(
        name: string,
        out: BonePose = { x: 0, y: 0, rotation: 0, tipX: 0, tipY: 0 },
    ): BonePose | null {
        if (!this.rig.index.has(name)) return null;
        const b = this.solveNow(true).bones[name];
        return b ? this.boneToWorld(b, out) : null;
    }

    private boneToWorld(
        b: {
            x: number;
            y: number;
            rotation: number;
            tipX: number;
            tipY: number;
        },
        out: BonePose,
    ): BonePose {
        const o = this.toWorld(b.x, b.y, b.rotation);
        const t = this.toWorld(b.tipX, b.tipY, b.rotation);
        out.x = o.x;
        out.y = o.y;
        out.rotation = o.rotation;
        out.tipX = t.x;
        out.tipY = t.y;
        return out;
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

    /**
     * Glue a game object to a BONE. It becomes a child of this skeleton, so it flips and scales with it. See AttachOptions
     * (draw it below / above a part, where along the bone, an offset).
     */
    attachToBone(
        obj: BoneAttachment["obj"],
        bone: string,
        opts: AttachOptions = {},
    ): this {
        const bi = this.rig.index.get(bone);
        if (bi === undefined) {
            console.warn(`[skeletor] no bone called "${bone}" (attachToBone)`);
            return this;
        }
        this.detach(obj, false);
        this.add(obj); // also takes it out of wherever it was
        const attachment: BoneAttachment = {
            obj,
            bone: bi,
            along:
                opts.at === "tip"
                    ? 1
                    : typeof opts.at === "number"
                      ? opts.at
                      : 0,
            x: opts.x ?? 0,
            y: opts.y ?? 0,
            rotation: opts.rotation ?? 0,
            followRotation: opts.followRotation ?? true,
            below: opts.below,
            above: opts.above,
        };
        this.boneAttachments.push(attachment);
        // before the parts exist, build() does this instead
        if (this.built) this.orderAttachment(attachment);
        this.placeBoneAttachments();
        return this;
    }

    /**
     * Point an attached object (a gun) at a WORLD position, correctly whether the character faces left or right.
     * Attach it with `followRotation: false`, then call this every frame:
     *   hero.attachToBone(gun, "hand_R", { below: "Hand R", followRotation: false });
     *   hero.aimAttached(gun, pointer.worldX, pointer.worldY);
     * `offset` (radians) is for art that doesn't point to the right at rotation 0.
     * Don't use gun.setRotation(angleInTheWorld): inside a flipped skeleton that angle is mirrored.
     */
    aimAttached(
        obj: BoneAttachment["obj"],
        worldX: number,
        worldY: number,
        offset = 0,
    ): this {
        const m = this.getWorldTransformMatrix(this.m3, this.m4);
        m.applyInverse(worldX, worldY, this.pt);
        if (Number.isFinite(this.pt.x) && Number.isFinite(this.pt.y))
            obj.setRotation(
                Math.atan2(this.pt.y - obj.y, this.pt.x - obj.x) + offset,
            );
        return this;
    }

    /** let go of an object put on the skeleton by attach() or attachToBone() (and, for the latter, take it out of the skeleton) */
    detach(obj: GameObjects.Components.Transform, remove = true): this {
        this.attached = this.attached.filter((a) => a.obj !== obj);
        const i = this.boneAttachments.findIndex((a) => a.obj === obj);
        if (i >= 0) {
            this.boneAttachments.splice(i, 1);
            if (remove) this.remove(obj as unknown as GameObjects.GameObject);
        }
        return this;
    }

    /** put an attached object just below / above its part, or on top of everything */
    private orderAttachment(a: BoneAttachment) {
        const obj = a.obj;
        this.bringToTop(obj);
        const ref = a.below ?? a.above;
        if (ref === undefined) return;
        const part = this.getPart(ref);
        if (!part) {
            console.warn(
                `[skeletor] no part called "${ref}" (attachToBone), drawing on top. The file has: ${this.getPartNames().join(", ")}`,
            );
            return;
        }
        this.moveTo(obj, this.getIndex(part) + (a.below !== undefined ? 0 : 1));
    }

    private placeBoneAttachments() {
        const list = this.boneAttachments;
        for (let k = list.length - 1; k >= 0; k--) {
            const a = list[k];
            if (!a.obj.scene) {
                list.splice(k, 1); // destroyed
                continue;
            }
            const b = this.pose.bones[this.rig.bones[a.bone].name];
            if (!b) continue;
            const c = Math.cos(b.rotation);
            const s = Math.sin(b.rotation);
            const d = a.along * Math.hypot(b.tipX - b.x, b.tipY - b.y);
            a.obj.setPosition(
                b.x + (d + a.x) * c - a.y * s,
                b.y + (d + a.x) * s + a.y * c,
            );
            if (a.followRotation) a.obj.setRotation(b.rotation + a.rotation);
        }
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
        this.fxRunning = [];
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
        this.fxRunning.push({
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
                ? solvePoint(this.rigData, this.pose, clip.target)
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
        this.step(Math.min(deltaMs, 100) / 1000);
    }

    /**
     * Advance by `dt` seconds and redraw. Runs by itself every frame; call it yourself (step(0) re-solves without
     * advancing) when you move things after the scene update and want this frame's pose to see them.
     */
    step(dt: number) {
        const rawDt = dt;
        if (!this.isPaused) {
            dt *= this.playbackSpeed;
            for (const k of this.iks) {
                if (k.weight === k.weightTarget) continue;
                const d = k.weightRate * dt;
                k.weight =
                    k.weight < k.weightTarget
                        ? Math.min(k.weightTarget, k.weight + d)
                        : Math.max(k.weightTarget, k.weight - d);
            }
            // blended animations share one phase, advancing at the weighted average of their durations
            let wsum = 0;
            let dsum = 0;
            for (const l of this.layers) {
                if (l.synced && l.weight > 0 && l.dur > 0) {
                    wsum += l.weight;
                    dsum += l.weight * l.dur;
                }
            }
            if (wsum > 0)
                this.phase =
                    (this.phase + (dt * this.blendSpeed) / (dsum / wsum)) % 1;
            for (let i = this.layers.length - 1; i >= 0; i--) {
                const l = this.layers[i];
                if (l.weight !== l.target) {
                    const d = l.rate * dt;
                    l.weight =
                        l.weight < l.target
                            ? Math.min(l.target, l.weight + d)
                            : Math.max(l.target, l.weight - d);
                }
                if (l.synced) {
                    l.time = this.phase * l.dur;
                } else {
                    const prev = l.time;
                    l.time += dt * l.speed;
                    if (l.dur > 0 && l.target > 0) {
                        const wrapped =
                            l.loop &&
                            Math.floor(l.time / l.dur) >
                                Math.floor(prev / l.dur);
                        if (wrapped)
                            this.pending.push([SkeletonEvents.LOOP, l.name]);
                        else if (!l.loop && !l.done && l.time >= l.dur) {
                            l.done = true;
                            this.pending.push([
                                SkeletonEvents.COMPLETE,
                                l.name,
                            ]);
                        }
                        this.fireLayer(l, wrapped);
                    }
                }
                if (l.target === 0 && l.weight === 0) this.layers.splice(i, 1);
            }
            for (let i = this.overlays.length - 1; i >= 0; i--) {
                const o = this.overlays[i];
                if (o.weight !== o.target) {
                    const d = o.rate * dt;
                    o.weight =
                        o.weight < o.target
                            ? Math.min(o.target, o.weight + d)
                            : Math.max(o.target, o.weight - d);
                }
                if (o.replacedBy) {
                    const r = o.replacedBy;
                    const gone = !this.overlays.includes(r) || r.target === 0;
                    if (gone || r.weight >= r.strength - 1e-9) {
                        o.replacedBy = null;
                        o.target = 0;
                        o.rate = o.weight / Math.max(o.fadeOut, 1e-4);
                    }
                }
                const prev = o.time;
                o.time += dt * o.speed;
                if (o.dur > 0) {
                    let wrapped = false;
                    if (o.loop) {
                        wrapped =
                            !o.leaving &&
                            Math.floor(o.time / o.dur) >
                                Math.floor(prev / o.dur);
                        if (wrapped)
                            this.pending.push([
                                SkeletonEvents.LOOP,
                                o.name,
                                o.slot,
                            ]);
                    } else {
                        if (
                            !o.leaving &&
                            !o.ending &&
                            o.time >= o.dur - o.fadeOut
                        ) {
                            o.ending = true;
                            o.target = 0;
                            const left =
                                Math.max(o.dur - o.time, 0) || o.fadeOut;
                            o.rate = o.weight / Math.max(left, 1e-4);
                        }
                        if (!o.done && !o.leaving && o.time >= o.dur) {
                            o.done = true;
                            this.pending.push([
                                SkeletonEvents.COMPLETE,
                                o.name,
                                o.slot,
                            ]);
                        }
                    }
                    if (!o.leaving) this.fireLayer(o, wrapped);
                }
                if (o.target === 0 && o.weight === 0)
                    this.overlays.splice(i, 1);
            }
        }
        this.updatePlants(this.isPaused ? 0 : dt);
        this.refresh();
        this.stepEffects(rawDt);
        if (this.pending.length) {
            for (const [event, name, slot] of this.pending.splice(0)) {
                this.emit(event, name, slot);
                this.signals.emit(
                    event === SkeletonEvents.LOOP ? "loop" : "complete",
                    name,
                    slot,
                );
            }
        }
    }

    /** animation events and effect clips between the last check and now */
    private fireLayer(l: Layer, wrapped: boolean) {
        const f = frameOf(l);
        this.fireBetween(
            l.anim,
            l.lastFrame,
            wrapped ? Math.min(f, l.lastFrame - 1e-6) : f,
        );
        l.lastFrame = f;
    }

    /** solve and draw the pose as it is now (no time passes) */
    private refresh() {
        this.pose = this.solveNow(false);
        this.applyPose();
        this.followAttached();
        this.placeBoneAttachments();
    }

    /** the world -> skeleton-space matrix of this object, made once per solve */
    private worldMatrix() {
        return (this.solveMatrix ??= this.getWorldTransformMatrix(
            this.m1,
            this.m2,
        ));
    }

    /** the pose from every playing animation, layer, IK target and override. ikOff = the animation alone. */
    private solveNow(ikOff: boolean): SolvedPose {
        let lead: Layer | null = null;
        for (const l of this.layers) {
            l.frame = frameOf(l);
            if (!lead || l.weight > lead.weight) lead = l;
        }
        for (const o of this.overlays) o.frame = frameOf(o);
        this.readFollowers();
        this.solveMatrix = null;
        let ik: Record<string, IKInput> | undefined;
        if (!ikOff) {
            for (let i = 0; i < this.iks.length; i++) {
                const k = this.iks[i];
                if (!k.hasTarget || k.weight <= 0) continue;
                const world = this.worldMatrix();
                world.applyInverse(k.tx, k.ty, this.pt);
                const x = this.pt.x;
                const y = this.pt.y;
                if (!Number.isFinite(x) || !Number.isFinite(y)) continue; // mid-turn the object is flat
                const input: IKInput = { x, y, weight: k.weight, bend: k.bend };
                if (k.hasPole) {
                    world.applyInverse(k.px, k.py, this.pt);
                    if (
                        Number.isFinite(this.pt.x) &&
                        Number.isFinite(this.pt.y)
                    )
                        input.pole = { x: this.pt.x, y: this.pt.y };
                }
                (ik ??= {})[this.rig.ik[i].name] = input;
            }
        }
        return solve(
            this.rigData,
            lead ? lead.name : null,
            lead ? lead.frame : 0,
            ik,
            this.control,
        );
    }

    /** one bone's offsets from the setup pose: every base layer blended, then the animation layers on top */
    private sampleDelta(i: number, out: PoseDelta) {
        let dr = 0;
        let dx = 0;
        let dy = 0;
        let wsum = 0;
        for (const l of this.layers) {
            const w = l.weight;
            if (w <= 0) continue;
            let r = 0;
            let x = 0;
            let y = 0;
            const keys = l.tracks[i];
            if (keys) {
                const d = sampleKeys(keys, l.frame);
                if (d) {
                    r = d.rotation;
                    x = d.x;
                    y = d.y;
                }
            }
            wsum += w;
            if (wsum === w) {
                dr = r;
                dx = x;
                dy = y;
            } else {
                const t = w / wsum;
                dr = lerpAngle(dr, r, t);
                dx += (x - dx) * t;
                dy += (y - dy) * t;
            }
        }
        for (const o of this.overlays) {
            const m = o.mask[i];
            if (m === 0 || o.weight <= 0) continue;
            const keys = o.tracks[i];
            if (!keys && o.keyedOnly) continue;
            let r = 0;
            let x = 0;
            let y = 0;
            if (keys) {
                const d = sampleKeys(keys, o.frame);
                if (d) {
                    r = d.rotation;
                    x = d.x;
                    y = d.y;
                }
            }
            const w = o.weight * m;
            if (o.mode === "add") {
                dr += r * w;
                dx += x * w;
                dy += y * w;
            } else {
                dr = lerpAngle(dr, r, w);
                dx += (x - dx) * w;
                dy += (y - dy) * w;
            }
        }
        out.rotation = dr;
        out.x = dx;
        out.y = dy;
    }

    /** bone overrides (aimBone, setBoneRotation): the world rotation a bone ends up with */
    private rotateBone(
        i: number,
        rotation: number,
        x: number,
        y: number,
        parentRotation: number,
    ): number {
        if (this.overrideCount === 0) return rotation;
        const o = this.overrides[i];
        if (!o || o.weight <= 0) return rotation;
        const lr = rotation - parentRotation;
        let target = lr;
        if (o.mode === "add") target = lr + o.value;
        else if (o.mode === "local") target = o.value;
        else if (o.mode === "world") target = o.value - parentRotation;
        else {
            this.worldMatrix().applyInverse(o.wx, o.wy, this.pt);
            if (!Number.isFinite(this.pt.x) || !Number.isFinite(this.pt.y))
                return rotation; // mid-turn the object is flat (scale 0), there is no direction to aim in
            target =
                Math.atan2(this.pt.y - y, this.pt.x - x) +
                o.offset -
                parentRotation;
        }
        if (o.limit !== undefined) {
            const setup = this.rig.bones[i].rotation;
            const d = wrapAngle(target - setup);
            target = setup + Math.max(-o.limit, Math.min(o.limit, d));
        }
        return parentRotation + lerpAngle(lr, target, Math.min(1, o.weight));
    }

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
                setTint?(c: number): unknown;
                setTintMode?(m: number): unknown;
                setFillStyle?(c: number, a?: number): unknown;
            };
            g.setAlpha(l?.alpha ?? 1);
            if (l?.image && g.setTexture) g.setTexture(this.texFor(l.image));
            else if (p.image && g.setTexture)
                g.setTexture(this.skinFor(p.name, p.image));
            const flashing = !!l && l.flash > 0.001;
            g.setTint?.(
                flashing ? parseInt(l!.tint.slice(1), 16) : this.colorTint,
            );
            g.setTintMode?.(flashing ? TintModes.FILL : TintModes.MULTIPLY);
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
            if (p.type === "rect" && g.setFillStyle) {
                // shapes have no tint in Phaser, so it is mixed into the fill colour
                const base = multiplyColor(
                    parseInt(p.color.slice(1), 16),
                    this.colorTint,
                );
                g.setFillStyle(
                    flashing
                        ? mixColor(
                              base,
                              parseInt(l!.tint.slice(1), 16),
                              l!.flash,
                          )
                        : base,
                    l?.alpha ?? 1,
                );
            }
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
        for (const a of this.fxRunning) {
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
        this.fxRunning = this.fxRunning.filter((a) => !a.done);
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
        this.scene?.events.off("postupdate", this.onUpdate, this);
        this.turnTween?.stop();
        this.turnTween = null;
        this.layers.length = 0;
        this.overlays.length = 0;
        this.boneAttachments.length = 0;
        this.plants.length = 0;
        this.plantGfx?.destroy();
        this.plantGfx = null;
        for (const k of this.iks) {
            k.tZone?.destroy();
            k.pZone?.destroy();
            k.tObj = k.pObj = k.tZone = k.pZone = null;
        }
        this.gNormal?.destroy();
        this.gAdd?.destroy();
        this.signals.removeAllListeners();
        super.destroy(fromScene);
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// this.add.skeleton(), this.load.skeleton(), and the scene plugin
// ---------------------------------------------------------------------------------------------------------------------

let registered = false;
/** adds this.add.skeleton() and this.load.skeleton(). Runs when this file is imported, and again (harmlessly) from the plugin. */
export function registerSkeletor() {
    if (registered) return;
    registered = true;
    GameObjects.GameObjectFactory.register(
        "skeleton",
        function (
            this: GameObjects.GameObjectFactory,
            x: number,
            y: number,
            source: string | ExportData,
            options?: string | SkeletonOptions,
        ) {
            return this.existing(
                new Skeleton(
                    this.scene,
                    x,
                    y,
                    resolveSkeleton(this.scene, source),
                    options,
                ),
            );
        },
    );
    Loader.FileTypesManager.register(
        "skeleton",
        function (
            this: Loader.LoaderPlugin,
            key: string,
            url: string,
            imageFolder?: string,
        ) {
            const folder =
                imageFolder ?? url.slice(0, url.lastIndexOf("/") + 1);
            // a .skel / .bin file is the binary format, anything else is the JSON export
            const binary = /\.(skel|bin)$/i.test(url);
            if (binary) this.binary(key, url);
            else this.json(key, url);
            this.once(
                `filecomplete-${binary ? "binary" : "json"}-${key}`,
                (_key: string, _type: string, raw: unknown) => {
                    let data: ExportData;
                    try {
                        data = parseSkeleton(raw);
                    } catch {
                        return; // the loader reports the broken file itself
                    }
                    for (const name of imageNames(data)) {
                        if (data.images?.[name]) continue; // embedded in the file
                        const bare = name.replace(/\\.[^.]+$/, "");
                        if (
                            !this.textureManager.exists(name) &&
                            !this.textureManager.exists(bare)
                        )
                            this.image(name, folder + name);
                    }
                },
            );
            return this;
        },
    );
}
registerSkeletor();

/** scene plugin: `this.skeletor.add(x, y, "hero")` (see the header for the config). this.add.skeleton() works without it. */
export class SkeletorPlugin extends Plugins.ScenePlugin {
    constructor(
        scene: Scene,
        pluginManager: Plugins.PluginManager,
        pluginKey: string,
    ) {
        super(scene, pluginManager, pluginKey);
        registerSkeletor();
    }

    /** the skeleton data behind a loader key (binary or JSON), parsed once */
    data(key: string): ExportData {
        return resolveSkeleton(this.scene as Scene, key);
    }

    /** create a skeleton and put it in the scene */
    add(x: number, y: number, key: string, options?: SkeletonOptions | string) {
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

// lets TypeScript know about `this.skeletor`, `this.add.skeleton` and `this.load.skeleton`
declare global {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Phaser {
        interface Scene {
            skeletor: SkeletorPlugin;
        }
        namespace GameObjects {
            interface GameObjectFactory {
                skeleton(
                    x: number,
                    y: number,
                    source: string | ExportData,
                    options?: string | SkeletonOptions,
                ): Skeleton;
            }
        }
        namespace Loader {
            interface LoaderPlugin {
                /** load a skeleton file (.skel binary or .json) and the pictures next to it (unless embedded in the file) */
                skeleton(
                    key: string,
                    url: string,
                    imageFolder?: string,
                ): LoaderPlugin;
            }
        }
    }
}
