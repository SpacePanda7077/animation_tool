/**
 * Tiny runtime for the exported file. No dependencies (not even Phaser): copy this file and format.ts into your game.
 *
 *   const pose = solve(data, "walk", frameAtTime(data.animations.walk, seconds));
 *   for (const p of pose.parts) sprite[p.name].setPosition(p.x, p.y).setRotation(p.rotation);
 *
 * It follows the editor exactly: same blending, same hierarchy maths.
 */
import type {
    ExportAnimation,
    ExportBone,
    ExportData,
    ExportEvent,
    ExportFxClip,
    ExportIK,
    ExportKey,
    ExportBodyKey,
    ExportLookKey,
} from "./format";

export type PoseDelta = { rotation: number; x: number; y: number };

/** Blend two angles along the SHORT way round (never more than half a turn). Same as the editor. */
function lerpAngle(a: number, b: number, t: number): number {
    const TAU = Math.PI * 2;
    let d = (b - a) % TAU;
    if (d > Math.PI) d -= TAU;
    else if (d < -Math.PI) d += TAU;
    return a + d * t;
}

/** the pose offsets of one bone at `frame` (holds the first / last key outside the range). Null without keys. */
export function sampleKeys(
    keys: ExportKey[] | undefined,
    frame: number,
): PoseDelta | null {
    const n = keys?.length ?? 0;
    if (!keys || n === 0) return null;
    if (frame <= keys[0].frame) return keys[0];
    if (frame >= keys[n - 1].frame) return keys[n - 1];
    let i = 0;
    while (keys[i + 1].frame <= frame) i++;
    const a = keys[i];
    const b = keys[i + 1];
    if (a.interp === "step") return a;
    let t = (frame - a.frame) / (b.frame - a.frame);
    if (a.interp === "smooth") t = t * t * (3 - 2 * t);
    return {
        rotation: a.direct
            ? a.rotation + (b.rotation - a.rotation) * t
            : lerpAngle(a.rotation, b.rotation, t),
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
    };
}

/** which frame to show `seconds` after the animation started (wraps when it loops, holds the last frame when not) */
export function frameAtTime(anim: ExportAnimation, seconds: number): number {
    const f = Math.max(0, seconds) * anim.fps;
    if (anim.end <= 0) return 0;
    return anim.loop ? f % anim.end : Math.min(f, anim.end);
}

// ---------------------------------------------------------------------------
// Smooth bend: a mesh follows one curve through its bones instead of folding at the joints
// ---------------------------------------------------------------------------

type Point = { x: number; y: number };

/**
 * A point on the bend curve. `joints` = the pivot of every bone in the chain, then the tip of the last one.
 * The curve starts and ends exactly there, and every middle joint pulls on it (quadratic B-spline).
 * `u` runs from 0 to joints.length - 2. Also returns the direction of the curve.
 */
export function curveFrame(joints: Point[], u: number) {
    const pieces = joints.length - 2;
    const i = Math.max(0, Math.min(pieces - 1, Math.floor(u)));
    const t = Math.max(0, Math.min(1, u - i));
    const mid = (a: Point, b: Point) => ({
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
    });
    const a = i === 0 ? joints[0] : mid(joints[i], joints[i + 1]);
    const c = joints[i + 1];
    const b =
        i === pieces - 1 ? joints[i + 2] : mid(joints[i + 1], joints[i + 2]);
    const s = 1 - t;
    return {
        x: s * s * a.x + 2 * s * t * c.x + t * t * b.x,
        y: s * s * a.y + 2 * s * t * c.y + t * t * b.y,
        angle: Math.atan2(
            s * (c.y - a.y) + t * (b.y - c.y),
            s * (c.x - a.x) + t * (b.x - c.x),
        ),
    };
}

/** a point as seen from the setup curve: where along it (u), and how far ahead (x) and to the side (y) */
export type CurveBind = { u: number; x: number; y: number };

export function bindToCurve(joints: Point[], p: Point): CurveBind {
    const end = joints.length - 2;
    const away = (u: number) => {
        const f = curveFrame(joints, u);
        return Math.hypot(p.x - f.x, p.y - f.y);
    };
    let u = 0;
    let step = end / (end * 64);
    for (let k = 1; k <= end * 64; k++) if (away(k * step) < away(u)) u = k * step;
    // close in on the nearest spot
    for (let k = 0; k < 20; k++) {
        step /= 2;
        for (const next of [u - step, u + step])
            if (next >= 0 && next <= end && away(next) < away(u)) u = next;
    }
    const f = curveFrame(joints, u);
    const dx = p.x - f.x;
    const dy = p.y - f.y;
    const c = Math.cos(f.angle);
    const s = Math.sin(f.angle);
    return { u, x: dx * c + dy * s, y: -dx * s + dy * c };
}

/** where a bound point is now, on the posed curve */
export function followCurve(joints: Point[], bind: CurveBind): Point {
    const f = curveFrame(joints, bind.u);
    const c = Math.cos(f.angle);
    const s = Math.sin(f.angle);
    return { x: f.x + bind.x * c - bind.y * s, y: f.y + bind.x * s + bind.y * c };
}

/** where each vertex sits on its setup curve never changes, so it is worked out once per part */
const curveBinds = new WeakMap<object, CurveBind[]>();

export type SolvedBone = {
    /** world position of the bone's pivot */
    x: number;
    y: number;
    /** world rotation */
    rotation: number;
    /** world position of the bone's tip */
    tipX: number;
    tipY: number;
};

export type SolvedVertex = {
    /** world position after skinning */
    x: number;
    y: number;
    u: number;
    v: number;
};

export type SolvedLook = { sx: number; sy: number; alpha: number; flash: number; tint: string; image: string };

/** a part's look at `frame` from its look keys: numbers blend as the key says, tint and image hold */
export function sampleLook(keys: ExportLookKey[], frame: number): SolvedLook {
    const n = keys.length;
    let i = 0;
    while (i + 1 < n && keys[i + 1].frame <= frame) i++;
    const a = keys[i];
    const b = keys[Math.min(n - 1, i + 1)];
    let t = 0;
    if (frame > a.frame && b !== a && a.interp !== "step") {
        t = (frame - a.frame) / (b.frame - a.frame);
        if (a.interp === "smooth") t = t * t * (3 - 2 * t);
    }
    const mix = (x: number, y: number) => x + (y - x) * t;
    return {
        sx: mix(a.sx, b.sx),
        sy: mix(a.sy, b.sy),
        alpha: mix(a.alpha, b.alpha),
        flash: mix(a.flash, b.flash),
        tint: (a.flash <= 0 && b.flash > 0 ? b.tint : a.tint) ?? "#ffffff",
        image: a.image ?? "",
    };
}

export type SolvedPart = {
    name: string;
    type: "rect" | "sprite" | "mesh";
    /** sprites and meshes: the image file name to draw */
    image?: string;
    x: number;
    y: number;
    rotation: number;
    width: number;
    height: number;
    color: string;
    visible: boolean;
    /** smear / flash / opacity of this part at this frame (missing = plain) */
    look?: SolvedLook;
    /** meshes only: skinned vertex positions in world space + UVs */
    vertices?: SolvedVertex[];
    /** meshes only: triangle indices (same as export) */
    indices?: number[];
};

/** the character's size / mirroring at `frame` (scale blends, flip holds) */
export function sampleBody(keys: ExportBodyKey[], frame: number): { scale: number; flip: boolean } {
    const n = keys.length;
    let i = 0;
    while (i + 1 < n && keys[i + 1].frame <= frame) i++;
    const a = keys[i];
    const b = keys[Math.min(n - 1, i + 1)];
    let t = 0;
    if (frame > a.frame && b !== a && a.interp !== "step") {
        t = (frame - a.frame) / (b.frame - a.frame);
        if (a.interp === "smooth") t = t * t * (3 - 2 * t);
    }
    return { scale: a.scale + (b.scale - a.scale) * t, flip: a.flip };
}

export type SolvedPose = {
    /** set when the animation scales / mirrors the character: the pose below already includes it (see solvePoint) */
    body?: { scale: number; flip: boolean };
    bones: Record<string, SolvedBone>;
    /** same order as data.parts (back to front) */
    parts: SolvedPart[];
};

/**
 * where to put an IK constraint's target (in the skeleton's own space); `weight` 0..1 blends from the animation (default 1).
 * `pole` (a point in the same space) makes the joint (knee / elbow) bend towards that point; `bend` forces a side (1 / -1).
 * With neither, the constraint's own bend from the file is used.
 */
export type IKInput = {
    x: number;
    y: number;
    weight?: number;
    pole?: { x: number; y: number };
    bend?: 1 | -1;
};

/**
 * Optional hooks that let a game drive the pose instead of one plain animation (the Phaser runtime uses them for
 * crossfades, blends, animation layers and bone overrides). Without them solve() samples `animationName` as always.
 */
export type PoseControl = {
    /**
     * Fill `out` with bone `index`'s local offsets (rotation / x / y added to the setup pose). When set, it is used
     * instead of sampling the animation's bone keys. (The animation still supplies look, body and mesh keys.)
     */
    delta?: (index: number, bone: ExportBone, out: PoseDelta) => void;
    /**
     * Called for every bone once its world position is known and before IK: `rotation` is the bone's world rotation
     * with its animation applied, `parentRotation` its parent's world rotation. Return the world rotation to use.
     */
    rotate?: (
        index: number,
        rotation: number,
        x: number,
        y: number,
        parentRotation: number,
    ) => number;
};

/** two bones reaching for a point; the joint bends to `bend` (1 / -1, the side of the root -> target line). Same as the editor. */
export function solve2Bone(
    rootX: number,
    rootY: number,
    lenA: number,
    lenB: number,
    targetX: number,
    targetY: number,
    bend: 1 | -1,
): { angleA: number; angleB: number } | null {
    const dx = targetX - rootX;
    const dy = targetY - rootY;
    let dist = Math.hypot(dx, dy);
    dist = Math.min(dist, lenA + lenB - 1e-4);
    dist = Math.max(dist, Math.abs(lenA - lenB) + 1e-4);
    if (dist < 1e-6 || lenA < 1e-6) return null;
    const cos = (lenA * lenA + dist * dist - lenB * lenB) / (2 * lenA * dist);
    const mid = Math.acos(Math.max(-1, Math.min(1, cos)));
    const angleA = Math.atan2(dy, dx) + bend * mid;
    const mx = rootX + Math.cos(angleA) * lenA;
    const my = rootY + Math.sin(angleA) * lenA;
    return { angleA, angleB: Math.atan2(targetY - my, targetX - mx) };
}

/**
 * A chain of any length (a tail, a cape, a tentacle) reaching for a point, solved with FABRIK from the chain's
 * setup shape: `lens` are the bone lengths root -> tip and `angles` the world angles the chain starts from.
 * Out of reach it stretches straight at the target. Returns the new world angle of every bone.
 */
export function solveChain(
    rootX: number,
    rootY: number,
    lens: number[],
    angles: number[],
    targetX: number,
    targetY: number,
): number[] {
    const n = lens.length;
    const px = [rootX];
    const py = [rootY];
    for (let i = 0; i < n; i++) {
        px.push(px[i] + Math.cos(angles[i]) * lens[i]);
        py.push(py[i] + Math.sin(angles[i]) * lens[i]);
    }
    const total = lens.reduce((s, l) => s + l, 0);
    const reach = Math.hypot(targetX - rootX, targetY - rootY);
    if (reach >= total - 1e-4) {
        const a = Math.atan2(targetY - rootY, targetX - rootX);
        return lens.map(() => a);
    }
    // pull joint i towards `fx, fy` so it sits `len` away from it
    const pull = (i: number, fx: number, fy: number, len: number, ang: number) => {
        let dx = px[i] - fx;
        let dy = py[i] - fy;
        let d = Math.hypot(dx, dy);
        if (d < 1e-9) {
            dx = Math.cos(ang);
            dy = Math.sin(ang);
            d = 1;
        }
        px[i] = fx + (dx / d) * len;
        py[i] = fy + (dy / d) * len;
    };
    for (let it = 0; it < 24; it++) {
        if (Math.hypot(px[n] - targetX, py[n] - targetY) < 0.05) break;
        px[n] = targetX;
        py[n] = targetY;
        for (let i = n - 1; i >= 0; i--) pull(i, px[i + 1], py[i + 1], lens[i], angles[i] + Math.PI);
        px[0] = rootX;
        py[0] = rootY;
        for (let i = 1; i <= n; i++) pull(i, px[i - 1], py[i - 1], lens[i - 1], angles[i - 1]);
    }
    return lens.map((_, i) => Math.atan2(py[i + 1] - py[i], px[i + 1] - px[i]));
}

/**
 * World transforms of every bone and part at `frame`.
 * Pass animationName = null for the setup pose.
 */
export function solve(
    data: ExportData,
    animationName: string | null,
    frame: number,
    ik?: Record<string, IKInput>,
    control?: PoseControl,
): SolvedPose {
    const pose = solveBase(data, animationName, frame, ik, control);
    const keys = animationName ? data.animations[animationName]?.body : undefined;
    if (!keys?.length) return pose;
    const body = sampleBody(keys, frame);
    if (body.scale === 1 && !body.flip) return pose;
    // scale and mirror everything around the root bone's pivot
    const root = data.bones.find((b) => !b.parent);
    const pv = (root && pose.bones[root.name]) || { x: 0, y: 0 };
    const s = body.scale;
    const f = body.flip ? -1 : 1;
    const tx = (x: number) => pv.x + (x - pv.x) * s * f;
    const ty = (y: number) => pv.y + (y - pv.y) * s;
    const dir = (r: number) => (body.flip ? Math.PI - r : r);
    for (const b of Object.values(pose.bones)) {
        b.x = tx(b.x);
        b.y = ty(b.y);
        b.tipX = tx(b.tipX);
        b.tipY = ty(b.tipY);
        b.rotation = dir(b.rotation);
    }
    for (const p of pose.parts) {
        p.x = tx(p.x);
        p.y = ty(p.y);
        // a mirrored picture: turn the other way and draw with a negative width
        p.rotation = body.flip ? -p.rotation : p.rotation;
        p.width = p.width * s * f;
        p.height = p.height * s;
        if (p.vertices) for (const v of p.vertices) ((v.x = tx(v.x)), (v.y = ty(v.y)));
    }
    pose.body = body;
    return pose;
}

function solveBase(
    data: ExportData,
    animationName: string | null,
    frame: number,
    ik?: Record<string, IKInput>,
    control?: PoseControl,
): SolvedPose {
    const anim = animationName ? data.animations[animationName] : undefined;
    const bones: Record<string, SolvedBone> = {};
    // active IK constraints by the name of their upper / lower bone
    const ikA = new Map<string, ExportIK>();
    const ikB = new Map<string, { angle: number; w: number }>();
    if (ik)
        for (const c of data.ik ?? [])
            if (ik[c.name] && (ik[c.name].weight ?? 1) > 0) ikA.set(c.boneA, c);

    for (let bi = 0; bi < data.bones.length; bi++) {
        const b = data.bones[bi];
        let d: PoseDelta;
        if (control?.delta) {
            d = { rotation: 0, x: 0, y: 0 };
            control.delta(bi, b, d);
        } else
            d = sampleKeys(anim?.bones[b.name], frame) ?? {
                rotation: 0,
                x: 0,
                y: 0,
            };
        const lx = b.x + d.x;
        const ly = b.y + d.y;
        const lr = b.rotation + d.rotation;
        const p = b.parent ? bones[b.parent] : null;
        let x = lx;
        let y = ly;
        let rotation = lr;
        if (p) {
            const c = Math.cos(p.rotation);
            const s = Math.sin(p.rotation);
            x = p.x + lx * c - ly * s;
            y = p.y + lx * s + ly * c;
            rotation = p.rotation + lr;
        }
        if (control?.rotate)
            rotation = control.rotate(bi, rotation, x, y, p ? p.rotation : 0);
        const driven = ikA.get(b.name);
        if (driven) {
            const input = ik![driven.name];
            const w = Math.min(1, input.weight ?? 1);
            const lower = data.bones.find((q) => q.name === driven.boneB);
            const links = driven.chain
                ?.map((n) => data.bones.find((q) => q.name === n))
                .filter((q): q is ExportBone => !!q);
            if (links && driven.chain && links.length === driven.chain.length && links.length > 2) {
                // a long chain (tail, cape): FABRIK from the setup shape, under whatever the parent bones are doing
                const lens = links.map((q, i) => (i < links.length - 1 ? Math.hypot(links[i + 1].x, links[i + 1].y) || q.length : q.length));
                const start: number[] = [(p ? p.rotation : 0) + b.rotation];
                for (let i = 1; i < links.length; i++) start.push(start[i - 1] + links[i].rotation);
                const out = solveChain(x, y, lens, start, input.x, input.y);
                rotation = lerpAngle(rotation, out[0], w);
                for (let i = 1; i < links.length; i++) ikB.set(links[i].name, { angle: out[i], w });
            } else if (lower) {
                let side: 1 | -1 = input.bend ?? driven.bend;
                if (input.pole)
                    side =
                        (input.x - x) * (input.pole.y - y) -
                            (input.y - y) * (input.pole.x - x) >=
                        0
                            ? 1
                            : -1;
                const r = solve2Bone(
                    x, y, Math.hypot(lower.x, lower.y) || b.length, lower.length,
                    input.x, input.y, side,
                );
                if (r) {
                    rotation = lerpAngle(rotation, r.angleA, w);
                    ikB.set(driven.boneB, { angle: r.angleB, w });
                }
            }
        }
        const lowerIK = ikB.get(b.name);
        if (lowerIK) rotation = lerpAngle(rotation, lowerIK.angle, lowerIK.w);
        bones[b.name] = {
            x,
            y,
            rotation,
            tipX: x + Math.cos(rotation) * b.length,
            tipY: y + Math.sin(rotation) * b.length,
        };
    }

    const parts = data.parts.map((p): SolvedPart => {
        const base = {
            name: p.name,
            type: p.type,
            image: p.image,
            width: p.width,
            height: p.height,
            color: p.color,
            visible: p.visible,
            ...(anim?.look?.[p.name]?.length
                ? { look: sampleLook(anim.look[p.name], frame) }
                : {}),
        };
        const b = p.bone ? bones[p.bone] : null;

        // mesh world center / rotation (from hierarchy parent, same as rect/sprite)
        let mx = p.x;
        let my = p.y;
        let mrot = p.rotation;
        if (b) {
            const c = Math.cos(b.rotation);
            const s = Math.sin(b.rotation);
            mx = b.x + p.x * c - p.y * s;
            my = b.y + p.x * s + p.y * c;
            mrot = b.rotation + p.rotation;
        }

        if (p.type !== "mesh" || !p.vertices || !p.indices) {
            return { ...base, x: mx, y: my, rotation: mrot };
        }

        // Linear Blend Skinning
        // Bind pose = setup pose of the skeleton (keys = 0).
        // Vertex local coords are relative to the mesh center at bind.
        const mcos = Math.cos(mrot);
        const msin = Math.sin(mrot);

        // Build bind bone poses (setup only — keys are already applied in `bones`)
        // For LBS we need the bind (setup) bone world transforms.
        // We reconstruct them the same way solve does, but with zero deltas.
        const bindBones: Record<string, SolvedBone> = {};
        for (const eb of data.bones) {
            const lx = eb.x;
            const ly = eb.y;
            const lr = eb.rotation;
            const parent = eb.parent ? bindBones[eb.parent] : null;
            let x = lx;
            let y = ly;
            let rotation = lr;
            if (parent) {
                const c = Math.cos(parent.rotation);
                const s = Math.sin(parent.rotation);
                x = parent.x + lx * c - ly * s;
                y = parent.y + lx * s + ly * c;
                rotation = parent.rotation + lr;
            }
            bindBones[eb.name] = {
                x,
                y,
                rotation,
                tipX: x + Math.cos(rotation) * eb.length,
                tipY: y + Math.sin(rotation) * eb.length,
            };
        }

        // Mesh bind center (setup placement)
        let bindMx = p.x;
        let bindMy = p.y;
        let bindMrot = p.rotation;
        if (p.bone && bindBones[p.bone]) {
            const bb = bindBones[p.bone];
            const c = Math.cos(bb.rotation);
            const s = Math.sin(bb.rotation);
            bindMx = bb.x + p.x * c - p.y * s;
            bindMy = bb.y + p.x * s + p.y * c;
            bindMrot = bb.rotation + p.rotation;
        }
        const bmcos = Math.cos(bindMrot);
        const bmsin = Math.sin(bindMrot);

        // smooth bend: the whole mesh follows one curve through these bones
        if (
            p.curve &&
            p.curve.length >= 2 &&
            p.curve.every((n) => bones[n] && bindBones[n])
        ) {
            const joints = (set: Record<string, SolvedBone>) => {
                const chain = p.curve!.map((n) => set[n]);
                const last = chain[chain.length - 1];
                return [...chain, { x: last.tipX, y: last.tipY }];
            };
            const posed = joints(bones);
            let binds = curveBinds.get(p);
            if (!binds) {
                const setup = joints(bindBones);
                binds = p.vertices.map((v) =>
                    bindToCurve(setup, {
                        x: bindMx + v.x * bmcos - v.y * bmsin,
                        y: bindMy + v.x * bmsin + v.y * bmcos,
                    }),
                );
                curveBinds.set(p, binds);
            }
            return {
                ...base,
                x: mx,
                y: my,
                rotation: mrot,
                vertices: p.vertices.map((v, i) => ({
                    ...followCurve(posed, binds![i]),
                    u: v.u,
                    v: v.v,
                })),
                indices: p.indices,
            };
        }

        const skinned: SolvedVertex[] = p.vertices.map((v) => {
            // vertex world position at bind
            const bindWx = bindMx + v.x * bmcos - v.y * bmsin;
            const bindWy = bindMy + v.x * bmsin + v.y * bmcos;

            if (!v.weights.length) {
                // rigid under current mesh transform
                return {
                    x: mx + v.x * mcos - v.y * msin,
                    y: my + v.x * msin + v.y * mcos,
                    u: v.u,
                    v: v.v,
                };
            }

            let sx = 0;
            let sy = 0;
            let totalW = 0;
            for (const w of v.weights) {
                if (w.weight <= 0) continue;
                const cur = bones[w.bone];
                const bind = bindBones[w.bone];
                if (!cur || !bind) continue;

                // into bind-bone local
                const dx = bindWx - bind.x;
                const dy = bindWy - bind.y;
                const bca = Math.cos(-bind.rotation);
                const bsa = Math.sin(-bind.rotation);
                const lx = dx * bca - dy * bsa;
                const ly = dx * bsa + dy * bca;

                // out through current bone
                const cca = Math.cos(cur.rotation);
                const csa = Math.sin(cur.rotation);
                const wx = cur.x + lx * cca - ly * csa;
                const wy = cur.y + lx * csa + ly * cca;

                sx += wx * w.weight;
                sy += wy * w.weight;
                totalW += w.weight;
            }

            if (totalW < 1e-6) {
                return {
                    x: mx + v.x * mcos - v.y * msin,
                    y: my + v.x * msin + v.y * mcos,
                    u: v.u,
                    v: v.v,
                };
            }
            // weights may add up to less than 1: the leftover share stays rigid under the mesh transform
            let declared = 0;
            for (const w of v.weights) declared += w.weight;
            const rest = Math.max(0, 1 - declared);
            if (rest > 1e-6) {
                const rx = mx + v.x * mcos - v.y * msin;
                const ry = my + v.x * msin + v.y * mcos;
                const den = totalW + rest;
                return {
                    x: (sx + rx * rest) / den,
                    y: (sy + ry * rest) / den,
                    u: v.u,
                    v: v.v,
                };
            }
            return {
                x: sx / totalW,
                y: sy / totalW,
                u: v.u,
                v: v.v,
            };
        });

        return {
            ...base,
            x: mx,
            y: my,
            rotation: mrot,
            vertices: skinned,
            indices: p.indices,
        };
    });

    return { bones, parts };
}

// ---------------------------------------------------------------------------
// Events and attachment points
// ---------------------------------------------------------------------------

/**
 * The events that happen while the animation moves from `fromFrame` to `toFrame` (the previous frame you
 * showed, and the new one). Handles a loop wrapping round the end. Call it every update and react to what it returns:
 *
 *   for (const e of eventsBetween(anim, last, now)) if (e.name === "footstep") playSound("step");
 */
export function eventsBetween(
    anim: ExportAnimation,
    fromFrame: number,
    toFrame: number,
): ExportEvent[] {
    const list = anim.events;
    if (!list || list.length === 0) return [];
    if (toFrame >= fromFrame)
        return list.filter((e) => e.frame > fromFrame && e.frame <= toFrame);
    // wrapped: the end of the previous lap, then the start of the new one (frame 0 counts)
    return [
        ...list.filter((e) => e.frame > fromFrame),
        ...list.filter((e) => e.frame <= toFrame),
    ];
}

/** where an attachment point is in the world, from a pose returned by `solve` */
export function solvePoint(
    data: ExportData,
    pose: SolvedPose,
    name: string,
): { x: number; y: number; rotation: number } | null {
    const p = data.points?.find((q) => q.name === name);
    const b = p && pose.bones[p.bone];
    if (!p || !b) return null;
    const c = Math.cos(b.rotation);
    const s = Math.sin(b.rotation);
    // a scaled / mirrored character (see sampleBody): the bone already carries it, the point's offset follows
    const k = pose.body?.scale ?? 1;
    const py = pose.body?.flip ? -p.y : p.y;
    return {
        x: b.x + (p.x * c - py * s) * k,
        y: b.y + (p.x * s + py * c) * k,
        rotation: pose.body?.flip ? b.rotation - p.rotation : b.rotation + p.rotation,
    };
}

/**
 * The effects an animation starts while it moves from `fromFrame` to `toFrame` (same rules as `eventsBetween`).
 * For each one, create the particle effect named `clip.effect` (see `data.effects`) at its target:
 *   "world": at (x, y); "bone": at the bone's pivot; "tip": at the far end of the bone (pivot + its `length` along its rotation); "point": at the attachment point (`solvePoint`),
 * then offset by (x, y) in the target's rotated frame, rotate by `rotation`, scale by `scale`, tint with `tint`.
 */
export function effectsBetween(
    anim: ExportAnimation,
    fromFrame: number,
    toFrame: number,
): ExportFxClip[] {
    const list = anim.effects;
    if (!list || list.length === 0) return [];
    if (toFrame >= fromFrame)
        return list.filter((e) => e.frame > fromFrame && e.frame <= toFrame);
    return [
        ...list.filter((e) => e.frame > fromFrame),
        ...list.filter((e) => e.frame <= toFrame),
    ];
}
