/**
 * The scene as pose mode shows it, worked out without touching the real objects, so the split view can show
 * the pose while you keep editing in setup. Same maths as Bone.layout and Mesh's skinning.
 */
import { bindToCurve, followCurve, solveChain } from "../../export/runtime";
import { IKConstraint, solve2BoneIK } from "./ik";
import { isDefaultLook, lookColor, type Look } from "./look";
import type { Obj } from "../../store/object-store";
import { Bone } from "./objects/objetcs/Bone";
import { Rect } from "./objects/objetcs/Rect";
import { Sprite } from "./objects/objetcs/Sprite";
import { Mesh } from "./objects/objetcs/Mesh";

type P = { x: number; y: number };
export type PreviewBone = P & { rot: number; tipX: number; tipY: number };
export type PosedValues = { rot: number; x: number; y: number };

export type PreviewPart =
    | {
          kind: "mesh";
          texture: string;
          points: P[];
          uvs: { u: number; v: number }[];
          indices: number[];
          /** the part's centre and angle (the stretch is around it) */
          cx: number;
          cy: number;
          rot: number;
          look?: Look | null;
      }
    | {
          kind: "sprite" | "rect";
          texture: string;
          x: number;
          y: number;
          rot: number;
          width: number;
          height: number;
          color: number;
          look?: Look | null;
      };

/** point in a bone's frame -> world */
const out = (b: PreviewBone, p: P): P => {
    const c = Math.cos(b.rot);
    const s = Math.sin(b.rot);
    return { x: b.x + p.x * c - p.y * s, y: b.y + p.x * s + p.y * c };
};
/** world -> a bone's frame */
const into = (b: PreviewBone, p: P): P => {
    const c = Math.cos(b.rot);
    const s = Math.sin(b.rot);
    const dx = p.x - b.x;
    const dy = p.y - b.y;
    return { x: dx * c + dy * s, y: -dx * s + dy * c };
};

/** every bone's transform; `pose` gives a bone's pose values, null = the setup skeleton */
export function skeleton(
    bones: Bone[],
    pose: ((b: Bone) => PosedValues) | null,
): Map<Bone, PreviewBone> {
    const result = new Map<Bone, PreviewBone>();
    const walk = (b: Bone) => {
        const d = pose ? pose(b) : { rot: 0, x: 0, y: 0 };
        const parent = b.parent ? result.get(b.parent) : undefined;
        let at: P = { x: b.baseX + d.x, y: b.baseY + d.y };
        let rot = b.rel + d.rot;
        if (parent) {
            const anchor = b.connected
                ? { x: parent.tipX, y: parent.tipY }
                : parent;
            const c = Math.cos(parent.rot);
            const s = Math.sin(parent.rot);
            const lx = (b.connected ? 0 : b.offX) + d.x;
            const ly = (b.connected ? 0 : b.offY) + d.y;
            at = {
                x: anchor.x + lx * c - ly * s,
                y: anchor.y + lx * s + ly * c,
            };
            rot += parent.rot;
        }
        result.set(b, {
            x: at.x,
            y: at.y,
            rot,
            tipX: at.x + Math.cos(rot) * b.length,
            tipY: at.y + Math.sin(rot) * b.length,
        });
        b.children.filter((c) => c.alive).forEach(walk);
    };
    bones.filter((b) => !b.parent).forEach(walk);
    return result;
}

/**
 * Wrap `pose` so the IK limbs reach for their targets, like pose mode does live. IK rotations are never keyed (the
 * animation only keys the target and pole bones), so without this a hand / foot / tail driven by IK would just sit
 * in its setup shape in every rendered frame.
 */
export function withIK(
    bones: Bone[],
    pose: ((b: Bone) => PosedValues) | null,
): ((b: Bone) => PosedValues) | null {
    if (!pose) return pose;
    const live = IKConstraint.all.filter(
        (c) =>
            c.enabled &&
            c.chain.every((b) => b.alive) &&
            c.targetBone.alive &&
            c.poleBone.alive,
    );
    if (!live.length) return pose;
    const solved = new Map<Bone, PosedValues>();
    const read = (b: Bone) => solved.get(b) ?? pose(b);
    for (const c of live) {
        const sk = skeleton(bones, read);
        const a = c.boneA;
        const parent = a.parent ? sk.get(a.parent) : undefined;
        const target = sk.get(c.targetBone);
        const pole = sk.get(c.poleBone);
        if (!target || !pole) continue;
        // where the chain starts: the parent's tip (connected) / its offset pivot, or the bone's own place
        let root: P;
        if (parent) {
            root = a.connected
                ? { x: parent.tipX, y: parent.tipY }
                : out(parent, { x: a.offX, y: a.offY });
        } else {
            const d = read(a);
            root = { x: a.baseX + d.x, y: a.baseY + d.y };
        }
        const parentRot = parent ? parent.rot : 0;
        if (c.mid.length) {
            const chain = c.chain;
            const start: number[] = [];
            let prev = parentRot;
            for (const b of chain) {
                prev += b.rel;
                start.push(prev);
            }
            const angles = solveChain(
                root.x,
                root.y,
                chain.map((b) => b.length),
                start,
                target.x,
                target.y,
            );
            let before = parentRot;
            chain.forEach((b, i) => {
                solved.set(b, { rot: angles[i] - before - b.rel, x: 0, y: 0 });
                before = angles[i];
            });
            continue;
        }
        const r = solve2BoneIK(
            root.x,
            root.y,
            a.length,
            c.boneB.length,
            target.x,
            target.y,
            pole.x,
            pole.y,
        );
        if (!r) continue;
        solved.set(a, { rot: r.angleA - parentRot - a.rel, x: 0, y: 0 });
        solved.set(c.boneB, { rot: r.angleB - r.angleA - c.boneB.rel, x: 0, y: 0 });
    }
    return read;
}

/** parts are listed back to front, ready to draw */
export function previewScene(
    objects: Obj[],
    pose: ((b: Bone) => PosedValues) | null,
    /** the keyed look of a part (stretch / flash / opacity / picture swap), null = plain */
    look?: (r: Rect) => Look | null,
) {
    const bones = objects.filter(
        (o): o is Bone => o instanceof Bone && o.alive,
    );
    const setup = skeleton(bones, null);
    const posed = skeleton(bones, withIK(bones, pose));
    const byId = new Map(bones.map((b) => [b.id, b]));
    const parts: PreviewPart[] = [];

    const rects = objects.filter(
        (o): o is Rect => o instanceof Rect && o.alive && !o.hidden,
    );
    // the first one in the list is in front
    for (const r of [...rects].reverse()) {
        const home = r.placement();
        const width = r.rect.displayWidth;
        const height = r.rect.displayHeight;
        let center: P = home;
        let rot = home.rot;
        const parent = r.parentBone;
        const from = parent ? setup.get(parent) : undefined;
        const to = parent ? posed.get(parent) : undefined;
        if (from && to) {
            center = out(to, into(from, home));
            rot = to.rot + (home.rot - from.rot);
        }

        if (!(r instanceof Mesh)) {
            parts.push({
                kind: r instanceof Sprite ? "sprite" : "rect",
                texture: r instanceof Sprite ? r.textureKey : "",
                x: center.x,
                y: center.y,
                rot,
                width,
                height,
                color: r.rect.fillColor,
                look: look?.(r),
            });
            continue;
        }

        const place = (v: P, c: P, angle: number): P => {
            const lx = v.x * width;
            const ly = v.y * height;
            return {
                x: c.x + lx * Math.cos(angle) - ly * Math.sin(angle),
                y: c.y + lx * Math.sin(angle) + ly * Math.cos(angle),
            };
        };
        const chain = r.curveChain();
        const joints = (set: Map<Bone, PreviewBone>) => {
            const list = chain.map((b) => set.get(b)!);
            const last = list[list.length - 1];
            return [...list, { x: last.tipX, y: last.tipY }];
        };
        const curve =
            chain.length && chain.every((b) => setup.has(b))
                ? { from: joints(setup), to: joints(posed) }
                : null;

        const points = r.vertices.map((v) => {
            const bind = place(v, home, home.rot);
            if (curve)
                return followCurve(curve.to, bindToCurve(curve.from, bind));
            const rigid = place(v, center, rot);
            let sx = 0;
            let sy = 0;
            let total = 0;
            let declared = 0;
            for (const w of v.weights) {
                declared += w.weight;
                const bone = byId.get(w.boneId);
                if (!bone || w.weight <= 0) continue;
                const p = out(posed.get(bone)!, into(setup.get(bone)!, bind));
                sx += p.x * w.weight;
                sy += p.y * w.weight;
                total += w.weight;
            }
            if (total <= 1e-6) return rigid;
            // weights may add up to less than 1: the leftover share stays rigid
            const rest = Math.max(0, 1 - declared);
            const share = rest > 1e-6 ? rest : 0;
            return {
                x: (sx + rigid.x * share) / (total + share),
                y: (sy + rigid.y * share) / (total + share),
            };
        });
        parts.push({
            kind: "mesh",
            texture: r.textureKey,
            points,
            uvs: r.vertices.map((v) => ({ u: v.u, v: v.v })),
            indices: r.indices,
            cx: center.x,
            cy: center.y,
            rot,
            look: look?.(r),
        });
    }

    return { parts, bones: [...posed.values()], posed };
}

type Img = CanvasImageSource & { width: number; height: number };

/** a part's corners / points after its look's stretch */
export function stretched(part: PreviewPart): P[] {
    const l = part.look;
    if (part.kind === "mesh") {
        if (!l || (l.sx === 1 && l.sy === 1)) return part.points;
        const c = Math.cos(part.rot);
        const s = Math.sin(part.rot);
        return part.points.map((p) => {
            const dx = p.x - part.cx;
            const dy = p.y - part.cy;
            const lx = (dx * c + dy * s) * l.sx;
            const ly = (-dx * s + dy * c) * l.sy;
            return { x: part.cx + lx * c - ly * s, y: part.cy + lx * s + ly * c };
        });
    }
    const c = Math.cos(part.rot);
    const s = Math.sin(part.rot);
    const hw = (part.width / 2) * (l?.sx ?? 1);
    const hh = (part.height / 2) * (l?.sy ?? 1);
    return [
        [-hw, -hh],
        [hw, -hh],
        [hw, hh],
        [-hw, hh],
    ].map(([x, y]) => ({ x: part.x + x * c - y * s, y: part.y + x * s + y * c }));
}

/** draw one part, no look effects except stretch and the picture swap */
function drawPart(
    ctx: CanvasRenderingContext2D,
    part: PreviewPart,
    image: (key: string) => Img | null,
    pixel: number,
) {
    const l = part.look;
    if (part.kind !== "mesh") {
        ctx.save();
        ctx.translate(part.x, part.y);
        ctx.rotate(part.rot);
        ctx.scale(l?.sx ?? 1, l?.sy ?? 1);
        const img =
            part.kind === "sprite"
                ? image(l?.img || part.texture) ?? image(part.texture)
                : null;
        if (img)
            ctx.drawImage(img, -part.width / 2, -part.height / 2, part.width, part.height);
        else if (part.kind === "rect") {
            ctx.fillStyle = `#${part.color.toString(16).padStart(6, "0")}`;
            ctx.fillRect(-part.width / 2, -part.height / 2, part.width, part.height);
        }
        ctx.restore();
        return;
    }

    const img = image(l?.img || part.texture) ?? image(part.texture);
    if (!img) return;
    const pts = stretched(part);
    for (let t = 0; t + 2 < part.indices.length; t += 3) {
        const ids = [part.indices[t], part.indices[t + 1], part.indices[t + 2]];
        const d = ids.map((i) => pts[i]);
        const s = ids.map((i) => ({
            x: part.uvs[i].u * img.width,
            y: part.uvs[i].v * img.height,
        }));
        // the affine transform that carries the picture's triangle onto the posed one
        const det =
            (s[1].x - s[0].x) * (s[2].y - s[0].y) -
            (s[2].x - s[0].x) * (s[1].y - s[0].y);
        if (Math.abs(det) < 1e-9) continue;
        const solve = (v0: number, v1: number, v2: number) => {
            const a =
                ((v1 - v0) * (s[2].y - s[0].y) - (v2 - v0) * (s[1].y - s[0].y)) / det;
            const b =
                ((v2 - v0) * (s[1].x - s[0].x) - (v1 - v0) * (s[2].x - s[0].x)) / det;
            return [a, b, v0 - a * s[0].x - b * s[0].y];
        };
        const [a, c, e] = solve(d[0].x, d[1].x, d[2].x);
        const [b, e2, f] = solve(d[0].y, d[1].y, d[2].y);

        const mx = (d[0].x + d[1].x + d[2].x) / 3;
        const my = (d[0].y + d[1].y + d[2].y) / 3;
        ctx.save();
        ctx.beginPath();
        d.forEach((p, i) => {
            const len = Math.hypot(p.x - mx, p.y - my) || 1;
            const x = p.x + ((p.x - mx) / len) * pixel;
            const y = p.y + ((p.y - my) / len) * pixel;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.closePath();
        ctx.clip();
        ctx.transform(a, b, c, e2, e, f);
        ctx.drawImage(img, 0, 0);
        ctx.restore();
    }
}

/** draw the parts on a 2D canvas (the context is already in world coordinates) */
export function drawPreview(
    ctx: CanvasRenderingContext2D,
    parts: PreviewPart[],
    image: (key: string) => Img | null,
    /** world units per screen pixel: neighbouring triangles overlap by this much, so no seams show */
    pixel: number,
) {
    for (const part of parts) {
        const l = part.look;
        const alpha = l ? l.alpha : 1;
        const flash = l ? l.flash : 0;
        if (alpha <= 0.001) continue;
        if (isDefaultLook(l) || (alpha >= 0.999 && flash <= 0.001)) {
            drawPart(ctx, part, image, pixel);
            continue;
        }
        // opacity and flash act on the finished part (not on each triangle): draw it to its own canvas first
        const pts = stretched(part);
        const xs = pts.map((p) => p.x);
        const ys = pts.map((p) => p.y);
        const x0 = Math.min(...xs) - pixel;
        const y0 = Math.min(...ys) - pixel;
        const w = Math.max(1, Math.min(4096, Math.ceil((Math.max(...xs) + pixel - x0) / pixel)));
        const h = Math.max(1, Math.min(4096, Math.ceil((Math.max(...ys) + pixel - y0) / pixel)));
        const tmp = document.createElement("canvas");
        tmp.width = w;
        tmp.height = h;
        const t = tmp.getContext("2d");
        if (!t) {
            drawPart(ctx, part, image, pixel);
            continue;
        }
        t.setTransform(1 / pixel, 0, 0, 1 / pixel, -x0 / pixel, -y0 / pixel);
        drawPart(t, part, image, pixel);
        if (flash > 0.001) {
            t.setTransform(1, 0, 0, 1, 0, 0);
            t.globalCompositeOperation = "source-atop";
            t.globalAlpha = Math.min(1, flash);
            t.fillStyle = `#${lookColor(l!.tint).toString(16).padStart(6, "0")}`;
            t.fillRect(0, 0, w, h);
        }
        ctx.save();
        ctx.globalAlpha *= Math.min(1, alpha);
        ctx.drawImage(tmp, x0, y0, w * pixel, h * pixel);
        ctx.restore();
    }
}

/** the bone under a point of the pose view (nearest within `reach`), and whether the point is on its pivot */
export function pickBone(
    posed: Map<Bone, PreviewBone>,
    p: P,
    reach: number,
): { bone: Bone; pivot: boolean } | null {
    let best: Bone | null = null;
    let bestD = reach;
    for (const [bone, q] of posed) {
        if (bone.hidden) continue;
        const dx = q.tipX - q.x;
        const dy = q.tipY - q.y;
        const t = Math.max(
            0,
            Math.min(1, ((p.x - q.x) * dx + (p.y - q.y) * dy) / (dx * dx + dy * dy || 1)),
        );
        const d = Math.hypot(p.x - q.x - dx * t, p.y - q.y - dy * t);
        // <= : where two bones meet, the child (listed later) wins
        if (d <= bestD) {
            bestD = d;
            best = bone;
        }
    }
    if (!best) return null;
    const q = posed.get(best)!;
    return { bone: best, pivot: Math.hypot(p.x - q.x, p.y - q.y) <= reach };
}

/** the pose translation that puts a bone's pivot on `to` (the reverse of skeleton()) */
export function poseOffsetFor(
    bone: Bone,
    posed: Map<Bone, PreviewBone>,
    to: P,
): P {
    const parent = bone.parent ? posed.get(bone.parent) : undefined;
    if (!parent) return { x: to.x - bone.baseX, y: to.y - bone.baseY };
    const anchor = bone.connected ? { x: parent.tipX, y: parent.tipY } : parent;
    const local = into({ ...parent, x: anchor.x, y: anchor.y }, to);
    return {
        x: local.x - (bone.connected ? 0 : bone.offX),
        y: local.y - (bone.connected ? 0 : bone.offY),
    };
}
