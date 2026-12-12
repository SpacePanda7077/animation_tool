/**
 * Particle effects.
 *
 * An effect is DATA (`EffectDef`): the editor edits it, the export writes it, and your game recreates it with its own
 * particle system. Particles are random, so two runs never look identical, but every parameter means the same
 * thing everywhere. The units are documented on each field.
 *
 * This file also holds a small reference simulation (`EffectSim`) and a canvas drawer (`drawEffect`). The designer
 * previews with them and the sprite sheet / video export bakes with them. It has no dependencies, so you can copy it
 * into a game as a reference for what each parameter does.
 *
 * Conventions: angles in DEGREES (0 = right, 90 = down, because y points down), time in SECONDS, distances in pixels.
 */

export type EffectShape = "point" | "circle" | "rect" | "line";
export type EffectParticle = "circle" | "square" | "streak";

export type EffectDef = {
    /** stable id inside the project (the export uses `name`) */
    id: string;
    /** unique name, what your game asks for */
    name: string;
    /**
     * "particles": the particle fields below. "trail": a ribbon that follows the emitter's path (sword swings, dashes,
     * projectiles) and fades out behind it. A trail uses `duration`, `blend`, the colour / alpha fields and the `trail*` fields only.
     */
    type: "particles" | "trail";

    // ---------- trail (type "trail") ----------
    /** seconds a point of the trail lives: the length of the tail */
    trailLife: number;
    /** width (px) at the newest end. "swipe": the length of the edge. */
    trailWidth: number;
    /** width at the oldest end, as a fraction of `trailWidth` (0 = tapers to a point) */
    trailWidthEnd: number;
    /** "ribbon": a band centred on the path. "swipe": an edge that sweeps through the air (a blade): from the emitter, `trailWidth` px along the emitter's rotation. */
    trailStyle: "ribbon" | "swipe";
    /** a new point is added once the emitter moved this far (px); smaller = smoother */
    trailMinDist: number;

    // ---------- emission ----------
    /** "burst": `count` particles at once. "stream": `rate` particles per second. */
    mode: "burst" | "stream";
    /** burst: how many particles */
    count: number;
    /** stream: particles per second */
    rate: number;
    /** stream: emits for this long (0 = never stops). Burst: length of one cycle when `loop` is on (0 = longest lifetime). */
    duration: number;
    /** start over again once the cycle is over */
    loop: boolean;
    /** never more than this many particles alive at once */
    maxParticles: number;

    // ---------- where they appear (relative to the emitter, which is placed by the animation) ----------
    shape: EffectShape;
    /** circle: radius = shapeW. rect: width x height. line: length = shapeW, along the emit direction's side. */
    shapeW: number;
    shapeH: number;

    // ---------- how they move ----------
    /** direction of the cone's centre */
    angle: number;
    /** total width of the cone (360 = every direction) */
    spread: number;
    /** start speed, px/s, random between the two */
    speedMin: number;
    speedMax: number;
    /** lifetime, seconds, random between the two */
    lifeMin: number;
    lifeMax: number;
    /** acceleration, px/s^2 */
    gravityX: number;
    gravityY: number;
    /** slows particles down: speed *= (1 - drag * dt). 0 = none */
    drag: number;
    /** "world": particles stay where they were born when the emitter moves. "local": they move with the emitter. */
    space: "world" | "local";

    // ---------- how they look ----------
    particle: EffectParticle;
    /** start size (px), random between the two. For "streak" it is the length. */
    sizeMin: number;
    sizeMax: number;
    /** size at the end of life, as a fraction of the start size (1 = unchanged, 0 = shrinks to nothing) */
    sizeEnd: number;
    /** "#rrggbb" at birth and at death (blended in between) */
    colorStart: string;
    colorEnd: string;
    alphaStart: number;
    alphaEnd: number;
    /** "add" makes overlapping particles glow (fire, sparks) */
    blend: "normal" | "add";
    /** start rotation, degrees, random between the two */
    rotMin: number;
    rotMax: number;
    /** spin, degrees/s, random between the two */
    spinMin: number;
    spinMax: number;
    /** turn each particle to face the way it is moving (overrides rotation) */
    faceVelocity: boolean;
};

export const DEFAULT_EFFECT: Omit<EffectDef, "id" | "name"> = {
    type: "particles",
    trailLife: 0.4,
    trailWidth: 16,
    trailWidthEnd: 0,
    trailStyle: "ribbon",
    trailMinDist: 3,
    mode: "burst",
    count: 24,
    rate: 40,
    duration: 0,
    loop: true,
    maxParticles: 500,
    shape: "point",
    shapeW: 0,
    shapeH: 0,
    angle: -90,
    spread: 360,
    speedMin: 60,
    speedMax: 180,
    lifeMin: 0.4,
    lifeMax: 0.9,
    gravityX: 0,
    gravityY: 200,
    drag: 0,
    space: "world",
    particle: "circle",
    sizeMin: 4,
    sizeMax: 8,
    sizeEnd: 0,
    colorStart: "#ffd54f",
    colorEnd: "#ff5722",
    alphaStart: 1,
    alphaEnd: 0,
    blend: "add",
    rotMin: 0,
    rotMax: 0,
    spinMin: 0,
    spinMax: 0,
    faceVelocity: false,
};

/** starting points for new effects */
export const EFFECT_PRESETS: Record<
    string,
    { label: string; values: Partial<Omit<EffectDef, "id" | "name">> }
> = {
    blank: { label: "Blank", values: {} },
    explosion: {
        label: "Explosion",
        values: {
            count: 60,
            speedMin: 80,
            speedMax: 320,
            lifeMin: 0.4,
            lifeMax: 1,
            gravityY: 80,
            drag: 2,
            sizeMin: 6,
            sizeMax: 16,
            colorStart: "#fff3b0",
            colorEnd: "#d84315",
        },
    },
    sparks: {
        label: "Sparks",
        values: {
            count: 18,
            angle: -90,
            spread: 70,
            speedMin: 150,
            speedMax: 380,
            lifeMin: 0.25,
            lifeMax: 0.6,
            gravityY: 700,
            particle: "streak",
            sizeMin: 8,
            sizeMax: 16,
            sizeEnd: 0.3,
            faceVelocity: true,
            colorStart: "#ffe082",
            colorEnd: "#ff8f00",
        },
    },
    smoke: {
        label: "Smoke",
        values: {
            mode: "stream",
            rate: 14,
            angle: -90,
            spread: 40,
            speedMin: 20,
            speedMax: 50,
            lifeMin: 1.2,
            lifeMax: 2.2,
            gravityY: -20,
            sizeMin: 14,
            sizeMax: 24,
            sizeEnd: 2.2,
            colorStart: "#9e9e9e",
            colorEnd: "#424242",
            alphaStart: 0.5,
            alphaEnd: 0,
            blend: "normal",
        },
    },
    muzzle: {
        label: "Muzzle flash",
        values: {
            count: 8,
            angle: 0,
            spread: 35,
            speedMin: 120,
            speedMax: 300,
            lifeMin: 0.06,
            lifeMax: 0.16,
            gravityY: 0,
            particle: "streak",
            sizeMin: 14,
            sizeMax: 28,
            faceVelocity: true,
            colorStart: "#ffffff",
            colorEnd: "#ffb300",
            loop: false,
        },
    },
    dust: {
        label: "Dust puff",
        values: {
            count: 10,
            angle: -90,
            spread: 140,
            speedMin: 20,
            speedMax: 70,
            lifeMin: 0.4,
            lifeMax: 0.8,
            gravityY: 0,
            drag: 2.5,
            sizeMin: 8,
            sizeMax: 14,
            sizeEnd: 1.8,
            colorStart: "#c8b7a0",
            colorEnd: "#8d7b68",
            alphaStart: 0.6,
            blend: "normal",
        },
    },
    trail: {
        label: "Trail (ribbon)",
        values: {
            type: "trail",
            trailLife: 0.45,
            trailWidth: 14,
            trailWidthEnd: 0,
            colorStart: "#ffffff",
            colorEnd: "#4fc3f7",
            alphaStart: 0.9,
            alphaEnd: 0,
            blend: "add",
        },
    },
    swipe: {
        label: "Sword swipe",
        values: {
            type: "trail",
            trailStyle: "swipe",
            trailLife: 0.18,
            trailWidth: 70,
            trailWidthEnd: 1,
            trailMinDist: 2,
            colorStart: "#ffffff",
            colorEnd: "#90caf9",
            alphaStart: 0.85,
            alphaEnd: 0,
            blend: "add",
        },
    },
    fire: {
        label: "Fire",
        values: {
            mode: "stream",
            rate: 50,
            shape: "circle",
            shapeW: 8,
            angle: -90,
            spread: 24,
            speedMin: 50,
            speedMax: 110,
            lifeMin: 0.4,
            lifeMax: 0.9,
            gravityY: -60,
            sizeMin: 8,
            sizeMax: 16,
            sizeEnd: 0,
            colorStart: "#ffee58",
            colorEnd: "#e53935",
        },
    },
};

export function makeEffect(
    presetKey: string,
    name: string,
    id: string,
): EffectDef {
    const preset = EFFECT_PRESETS[presetKey] ?? EFFECT_PRESETS.blank;
    return { ...DEFAULT_EFFECT, ...preset.values, id, name };
}

/** an effect read from an old / hand-edited file: every missing field gets its default */
export function normalizeEffect(e: Partial<EffectDef>, fallbackId: string): EffectDef {
    return {
        ...DEFAULT_EFFECT,
        ...e,
        id: e.id ?? fallbackId,
        name: e.name ?? "effect",
    };
}

// ---------------------------------------------------------------------------
// reference simulation
// ---------------------------------------------------------------------------

type Particle = {
    /** position in the effect's space (world, or the emitter's frame for "local") */
    x: number;
    y: number;
    vx: number;
    vy: number;
    age: number;
    life: number;
    size: number;
    rot: number;
    spin: number;
    /** the look this particle was born with: keyed colour / opacity / size changes only affect later particles */
    c0: number[];
    c1: number[];
    a0: number;
    a1: number;
    sizeEnd: number;
};

/** where the effect is placed: a world position, a rotation (radians) and a scale */
export type Origin = { x: number; y: number; rot?: number; scale?: number };

function rng(seed: number) {
    let a = seed >>> 0 || 1;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const DEG = Math.PI / 180;

export class EffectSim implements Sim {
    particles: Particle[] = [];
    /** seconds since this cycle started */
    time = 0;
    private acc = 0;
    private burstDone = false;
    private rand: () => number;
    private seed: number;

    constructor(
        public def: EffectDef,
        seed = 1,
    ) {
        this.seed = seed;
        this.rand = rng(seed);
    }

    reset() {
        this.particles = [];
        this.time = 0;
        this.acc = 0;
        this.burstDone = false;
        this.rand = rng(this.seed);
    }

    /** length of one cycle in seconds */
    get cycle() {
        const d = this.def;
        return d.duration > 0 ? d.duration : d.mode === "burst" ? d.lifeMax : 0;
    }

    /** nothing alive and nothing more to emit (a non-looping effect has finished) */
    get finished() {
        const d = this.def;
        if (d.loop) return false;
        if (this.particles.length) return false;
        if (d.mode === "burst") return this.burstDone;
        return d.duration > 0 && this.time >= d.duration;
    }

    private between(a: number, b: number) {
        return a + (b - a) * this.rand();
    }

    private spawn(o: Origin) {
        const d = this.def;
        if (this.particles.length >= d.maxParticles) return;
        const orot = o.rot ?? 0;
        const sc = o.scale ?? 1;
        // position inside the emitter shape (the emitter's own frame)
        let lx = 0;
        let ly = 0;
        if (d.shape === "circle") {
            const r = d.shapeW * Math.sqrt(this.rand());
            const a = this.rand() * Math.PI * 2;
            lx = Math.cos(a) * r;
            ly = Math.sin(a) * r;
        } else if (d.shape === "rect") {
            lx = (this.rand() - 0.5) * d.shapeW;
            ly = (this.rand() - 0.5) * d.shapeH;
        } else if (d.shape === "line") {
            const a = d.angle * DEG + Math.PI / 2;
            const t = (this.rand() - 0.5) * d.shapeW;
            lx = Math.cos(a) * t;
            ly = Math.sin(a) * t;
        }
        const dir = (d.angle + (this.rand() - 0.5) * d.spread) * DEG;
        const speed = this.between(d.speedMin, d.speedMax);
        // direction + start point in the emitter's frame
        let vx = Math.cos(dir) * speed;
        let vy = Math.sin(dir) * speed;
        let x = lx;
        let y = ly;
        if (d.space === "world") {
            // born in the world: turn / scale / move with the emitter once, then it is on its own
            const c = Math.cos(orot);
            const s = Math.sin(orot);
            [x, y] = [o.x + (lx * c - ly * s) * sc, o.y + (lx * s + ly * c) * sc];
            [vx, vy] = [(vx * c - vy * s) * sc, (vx * s + vy * c) * sc];
        }
        this.particles.push({
            x,
            y,
            vx,
            vy,
            age: 0,
            life: Math.max(0.01, this.between(d.lifeMin, d.lifeMax)),
            size: this.between(d.sizeMin, d.sizeMax) * (d.space === "world" ? sc : 1),
            rot: this.between(d.rotMin, d.rotMax) * DEG,
            spin: this.between(d.spinMin, d.spinMax) * DEG,
            c0: hex(d.colorStart),
            c1: hex(d.colorEnd),
            a0: d.alphaStart,
            a1: d.alphaEnd,
            sizeEnd: d.sizeEnd,
        });
    }

    /** advance by `dt` seconds; `origin` is where the emitter is now */
    step(dt: number, origin: Origin) {
        const d = this.def;
        if (dt <= 0) return;
        // restart a finished cycle
        const cyc = this.cycle;
        if (d.loop && cyc > 0 && this.time >= cyc) {
            this.time -= cyc;
            this.burstDone = false;
            this.acc = 0;
        }
        // emit
        if (d.mode === "burst") {
            if (!this.burstDone) {
                this.burstDone = true;
                for (let i = 0; i < d.count; i++) this.spawn(origin);
            }
        } else if (d.duration <= 0 || this.time < d.duration) {
            this.acc += d.rate * dt;
            while (this.acc >= 1) {
                this.acc -= 1;
                this.spawn(origin);
            }
        }
        this.time += dt;
        // move
        const k = Math.max(0, 1 - d.drag * dt);
        const sc = origin.scale ?? 1;
        for (const p of this.particles) {
            p.age += dt;
            p.vx = (p.vx + d.gravityX * sc * dt) * k;
            p.vy = (p.vy + d.gravityY * sc * dt) * k;
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.rot += p.spin * dt;
        }
        this.particles = this.particles.filter((p) => p.age < p.life);
    }
}

// ---------------------------------------------------------------------------
// trails
// ---------------------------------------------------------------------------

type Sample = {
    x: number;
    y: number;
    /** swipe style: the other end of the edge */
    ax: number;
    ay: number;
    age: number;
    life: number;
    /** the look this point was born with */
    w0: number;
    wEnd: number;
    c0: number[];
    c1: number[];
    a0: number;
    a1: number;
};

/** what the editor needs from either kind of effect */
export interface Sim {
    def: EffectDef;
    /** alive things: particles or trail points (empty = nothing to draw) */
    readonly particles: readonly unknown[];
    step(dt: number, origin: Origin): void;
    reset(): void;
}

/** a ribbon that follows the emitter and fades behind it */
export class TrailSim implements Sim {
    samples: Sample[] = [];
    /** where the emitter is right now (the newest end of the ribbon) */
    head: Sample | null = null;
    time = 0;

    constructor(
        public def: EffectDef,
        _seed = 1,
    ) {}

    get particles() {
        return this.samples;
    }

    reset() {
        this.samples = [];
        this.head = null;
        this.time = 0;
    }

    private make(o: Origin): Sample {
        const d = this.def;
        const sc = o.scale ?? 1;
        const w = d.trailWidth * sc;
        const rot = o.rot ?? 0;
        return {
            x: o.x,
            y: o.y,
            ax: o.x + Math.cos(rot) * w,
            ay: o.y + Math.sin(rot) * w,
            age: 0,
            life: Math.max(0.01, d.trailLife),
            w0: w,
            wEnd: d.trailWidthEnd,
            c0: hex(d.colorStart),
            c1: hex(d.colorEnd),
            a0: d.alphaStart,
            a1: d.alphaEnd,
        };
    }

    step(dt: number, o: Origin) {
        const d = this.def;
        if (dt <= 0) return;
        const emitting = d.duration <= 0 || this.time < d.duration;
        if (emitting) {
            const s = this.make(o);
            this.head = s;
            const last = this.samples[this.samples.length - 1];
            if (!last || Math.hypot(s.x - last.x, s.y - last.y) >= Math.max(0.1, d.trailMinDist))
                this.samples.push({ ...s });
        } else this.head = null;
        for (const s of this.samples) s.age += dt;
        this.samples = this.samples.filter((s) => s.age < s.life);
        this.time += dt;
    }
}

export function createSim(def: EffectDef, seed = 1): Sim {
    return def.type === "trail" ? new TrailSim(def, seed) : new EffectSim(def, seed);
}

/** one piece of a trail ribbon: four corners, in order */
export type Quad = { pts: number[]; r: number; g: number; b: number; a: number };

/** the trail as quads (each with its own colour / opacity, from its age) for any renderer */
export function eachQuad(sim: TrailSim, tint: string | undefined, fn: (q: Quad) => void) {
    const d = sim.def;
    const tn = tint ? hex(tint).map((v) => v / 255) : null;
    const pts = sim.head ? [...sim.samples, sim.head] : sim.samples;
    if (pts.length < 2) return;
    // the two edge points of the ribbon at every sample
    const edges = pts.map((p, i) => {
        const t = Math.min(1, p.age / p.life);
        const wf = 1 + (p.wEnd - 1) * t;
        if (d.trailStyle === "swipe") {
            return {
                x1: p.x,
                y1: p.y,
                x2: p.x + (p.ax - p.x) * wf,
                y2: p.y + (p.ay - p.y) * wf,
            };
        }
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(pts.length - 1, i + 1)];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        const h = (p.w0 * wf) / 2;
        return {
            x1: p.x - dy * h,
            y1: p.y + dx * h,
            x2: p.x + dy * h,
            y2: p.y - dx * h,
        };
    });
    for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i];
        const q = pts[i + 1];
        const t = Math.min(1, (p.age + q.age) / 2 / p.life);
        const a = p.a0 + (p.a1 - p.a0) * t;
        if (a <= 0.002) continue;
        const rgb = [0, 1, 2].map((k) => {
            const v = p.c0[k] + (p.c1[k] - p.c0[k]) * t;
            return Math.round(tn ? v * tn[k] : v);
        });
        const e = edges[i];
        const f = edges[i + 1];
        fn({
            pts: [e.x1, e.y1, e.x2, e.y2, f.x2, f.y2, f.x1, f.y1],
            r: rgb[0],
            g: rgb[1],
            b: rgb[2],
            a: Math.max(0, Math.min(1, a)),
        });
    }
}

export const hex = (c: string) => {
    const n = parseInt(c.replace("#", "").padEnd(6, "0").slice(0, 6), 16) || 0;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** what a particle looks like right now, in world pixels */
export type Visual = {
    x: number;
    y: number;
    /** size in pixels (streak: length) */
    size: number;
    /** radians */
    rot: number;
    r: number;
    g: number;
    b: number;
    a: number;
};

/** every visible particle with its final position / size / colour / opacity (shared by every renderer) */
export function eachParticle(
    sim: EffectSim,
    origin: Origin,
    tint: string | undefined,
    fn: (v: Visual) => void,
) {
    const d = sim.def;
    const tn = tint ? hex(tint).map((v) => v / 255) : null;
    const orot = origin.rot ?? 0;
    const oc = Math.cos(orot);
    const os = Math.sin(orot);
    const sc = origin.scale ?? 1;
    for (const p of sim.particles) {
        const t = Math.min(1, p.age / p.life);
        let x = p.x;
        let y = p.y;
        if (d.space === "local") {
            [x, y] = [
                origin.x + (p.x * oc - p.y * os) * sc,
                origin.y + (p.x * os + p.y * oc) * sc,
            ];
        }
        const size =
            p.size * (1 + (p.sizeEnd - 1) * t) * (d.space === "local" ? sc : 1);
        if (size <= 0.01) continue;
        const a = p.a0 + (p.a1 - p.a0) * t;
        if (a <= 0.002) continue;
        const rgb = [0, 1, 2].map((i) => {
            const v = p.c0[i] + (p.c1[i] - p.c0[i]) * t;
            return Math.round(tn ? v * tn[i] : v);
        });
        const rot = d.faceVelocity
            ? Math.atan2(p.vy, p.vx)
            : p.rot + (d.space === "local" ? orot : 0);
        fn({
            x,
            y,
            size,
            rot,
            r: rgb[0],
            g: rgb[1],
            b: rgb[2],
            a: Math.max(0, Math.min(1, a)),
        });
    }
}

/** paint the particles on a 2D canvas. `tint` multiplies the colours (an effect clip can recolour an effect). */
export function drawEffect(
    ctx: CanvasRenderingContext2D,
    sim: Sim,
    origin: Origin,
    tint?: string,
) {
    const d = sim.def;
    if (sim instanceof TrailSim) {
        ctx.save();
        ctx.globalCompositeOperation = d.blend === "add" ? "lighter" : "source-over";
        eachQuad(sim, tint, (q) => {
            ctx.fillStyle = `rgb(${q.r},${q.g},${q.b})`;
            ctx.globalAlpha = q.a;
            ctx.beginPath();
            ctx.moveTo(q.pts[0], q.pts[1]);
            for (let i = 2; i < 8; i += 2) ctx.lineTo(q.pts[i], q.pts[i + 1]);
            ctx.closePath();
            ctx.fill();
        });
        ctx.restore();
        return;
    }
    if (!(sim instanceof EffectSim)) return;
    ctx.save();
    ctx.globalCompositeOperation = d.blend === "add" ? "lighter" : "source-over";
    eachParticle(sim, origin, tint, (v) => {
        ctx.fillStyle = `rgb(${v.r},${v.g},${v.b})`;
        ctx.globalAlpha = v.a;
        ctx.save();
        ctx.translate(v.x, v.y);
        ctx.rotate(v.rot);
        if (d.particle === "circle") {
            ctx.beginPath();
            ctx.arc(0, 0, v.size / 2, 0, Math.PI * 2);
            ctx.fill();
        } else if (d.particle === "square") {
            ctx.fillRect(-v.size / 2, -v.size / 2, v.size, v.size);
        } else {
            // streak: `size` long, a quarter as thick
            ctx.fillRect(-v.size / 2, -v.size / 8, v.size, v.size / 4);
        }
        ctx.restore();
    });
    ctx.restore();
}
