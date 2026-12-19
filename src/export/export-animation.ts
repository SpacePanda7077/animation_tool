import { Bone } from "../game/game-components/objects/objetcs/Bone";
import { Rect } from "../game/game-components/objects/objetcs/Rect";
import { Sprite } from "../game/game-components/objects/objetcs/Sprite";
import { Mesh } from "../game/game-components/objects/objetcs/Mesh";
import { IKConstraint } from "../game/game-components/ik";
import { useObjectsStore } from "../store/object-store";
import { useEffectsStore } from "../store/effects-store";
import { PARAM_BY_KEY } from "../effects/clip";
import { animation, type FxClip } from "../game/game-components/animation";
import { rootIds, useNlaStore } from "../store/nla-store";
import { bakeSequence } from "../game/game-components/nla";
import { isDesktop, desktopSaveText } from "../platform/desktop";
import {
    sample,
    lookAt,
    useAnimationStore,
    type AnimData,
    type Key,
} from "../game/game-components/animation";
import type {
    ExportAnimation,
    ExportBone,
    ExportData,
    ExportEffect,
    ExportFxClip,
    ExportEvent,
    ExportIK,
    ExportPoint,
    ExportKey,
    ExportLookKey,
    ExportPart,
    ExportMeshVertex,
} from "./format";

export type ExportOptions = {
    /**
     * When provided, only this animation is exported (legacy single-anim mode).
     * When omitted, every named animation is exported.
     */
    name?: string;
    /** write a key on every frame (exact at whole frames) so a runtime needs no smooth / step blending */
    bake: boolean;
};

export type ExportResult = {
    data: ExportData;
    /** the file as text */
    json: string;
    /** things worth knowing before you use the file (renamed duplicates, empty animation, ...) */
    warnings: string[];
    stats: {
        bones: number;
        parts: number;
        keys: number;
        seconds: number;
        animations: number;
    };
};

/** round away float noise (1e-6 of a pixel / radian) */
const round = (_: string, v: unknown) =>
    typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v;

const hex = (n: number) => `#${(n & 0xffffff).toString(16).padStart(6, "0")}`;

/** "Arm" -> "Arm" the first time, then "Arm 2", "Arm 3" ... */
/** a clip's fixed overrides and keyed parameters, in export form (rotation in radians, times from the clip start) */
function exportClipKeys(c: FxClip, fps: number) {
    const overrides: Record<string, number | string> = {};
    for (const [k, v] of Object.entries(c.overrides ?? {}))
        if (PARAM_BY_KEY.get(k)?.scope === "effect") overrides[k] = v;
    const keys: NonNullable<ExportFxClip["keys"]> = {};
    for (const [k, list] of Object.entries(c.keys ?? {})) {
        if (!list?.length || !PARAM_BY_KEY.has(k)) continue;
        const name = k === "rot" ? "rotation" : k;
        keys[name] = list
            .slice()
            .sort((a, b) => a.t - b.t)
            .map((q) => ({
                frame: q.t,
                time: q.t / fps,
                value:
                    k === "rot" && typeof q.v === "number"
                        ? (q.v * Math.PI) / 180
                        : q.v,
            }));
    }
    return {
        ...(Object.keys(overrides).length ? { overrides } : {}),
        ...(Object.keys(keys).length ? { keys } : {}),
    };
}

function uniqueNames(names: string[], kind: string, warnings: string[]) {
    const used = new Set<string>();
    return names.map((name) => {
        let out = name;
        for (let i = 2; used.has(out); i++) out = `${name} ${i}`;
        used.add(out);
        if (out !== name)
            warnings.push(
                `Two ${kind} were called "${name}"; the second one is exported as "${out}".`,
            );
        return out;
    });
}

function buildOneAnimation(
    anim: AnimData,
    ordered: Bone[],
    boneNames: Map<Bone, string>,
    byId: Map<string, Bone>,
    bake: boolean,
    warnings: string[],
    pointNames: Set<string> = new Set(),
    effectNames: Map<string, string> = new Map(),
    partIdToName: Map<string, string> = new Map(),
): { animation: ExportAnimation; keyCount: number } {
    const animBones: Record<string, ExportKey[]> = {};
    let keyCount = 0;
    for (const [boneId, keys] of Object.entries(anim.tracks)) {
        const bone = byId.get(boneId);
        if (!bone || keys.length === 0) continue;
        let out: ExportKey[];
        if (bake) {
            out = [];
            for (let f = 0; f <= anim.end; f++) {
                const v = sample(keys, f)!;
                out.push({
                    frame: f,
                    time: f / anim.fps,
                    rotation: v.rot,
                    x: v.x,
                    y: v.y,
                    interp: "linear",
                });
            }
        } else {
            out = keys.map((k) => ({
                frame: k.frame,
                time: k.frame / anim.fps,
                rotation: k.rot,
                x: k.x,
                y: k.y,
                interp: k.interp,
                ...(k.direct ? { direct: true } : {}),
            }));
        }
        // make the rotations continuous (each key within half a turn of the one before), so a game that
        // blends them with plain linear interpolation gets the same short-way-round motion as the editor
        // (a key whose PREVIOUS key is "direct" keeps its own value: that segment must not be re-wrapped)
        let prev: number | null = null;
        let prevDirect = false;
        for (const k of out) {
            if (prev !== null && !prevDirect) {
                const TAU = Math.PI * 2;
                let d = (k.rotation - prev) % TAU;
                if (d > Math.PI) d -= TAU;
                else if (d < -Math.PI) d += TAU;
                k.rotation = prev + d;
            }
            prev = k.rotation;
            prevDirect = !!k.direct;
        }
        animBones[boneNames.get(bone)!] = out;
        keyCount += out.length;
    }
    if (Object.keys(animBones).length === 0)
        warnings.push(
            "An animation has no keyframes yet, so only the skeleton is exported for it.",
        );

    const events: ExportEvent[] = (anim.events ?? [])
        .slice()
        .sort((a, b) => a.frame - b.frame)
        .map((e) => {
            const frame = Math.max(0, Math.min(anim.end, e.frame));
            const out: ExportEvent = {
                frame,
                time: frame / anim.fps,
                name: e.name,
            };
            if (e.int) out.int = e.int;
            if (e.float) out.float = e.float;
            if (e.text) out.text = e.text;
            if (e.point) {
                if (pointNames.has(e.point)) out.point = e.point;
                else
                    warnings.push(
                        `Event "${e.name}" uses the point "${e.point}", which doesn't exist any more; it is exported without a point.`,
                    );
            }
            return out;
        });

    const clips: ExportFxClip[] = [];
    for (const c of (anim.fx ?? []).slice().sort((a, b) => a.frame - b.frame)) {
        const effect = effectNames.get(c.effect);
        if (!effect) {
            warnings.push(
                `An effect clip at frame ${c.frame} uses an effect that no longer exists; it was left out.`,
            );
            continue;
        }
        let target: string | undefined;
        if (c.kind === "bone" || c.kind === "tip") {
            const b = byId.get(c.target);
            if (!b) {
                warnings.push(
                    `The effect "${effect}" at frame ${c.frame} follows a bone that no longer exists; it was left out.`,
                );
                continue;
            }
            target = boneNames.get(b);
        } else if (c.kind === "point") {
            if (!pointNames.has(c.target)) {
                warnings.push(
                    `The effect "${effect}" at frame ${c.frame} follows the point "${c.target}", which doesn't exist; it was left out.`,
                );
                continue;
            }
            target = c.target;
        }
        const frame = Math.max(0, Math.min(anim.end, c.frame));
        clips.push({
            effect,
            frame,
            time: frame / anim.fps,
            kind: c.kind,
            ...(target !== undefined ? { target } : {}),
            x: c.x,
            y: c.y,
            scale: c.scale,
            rotation: (c.rot * Math.PI) / 180,
            ...(c.tint ? { tint: c.tint } : {}),
            ...(c.length > 0 ? { length: c.length } : {}),
            ...exportClipKeys(c, anim.fps),
        });
    }

    // look keys (smear / flash / opacity) per part
    const look: Record<string, ExportLookKey[]> = {};
    for (const [id, keys] of Object.entries(anim.tracks)) {
        const part = partIdToName.get(id);
        if (!part || !keys.length) continue;
        const at = (frame: number, k?: Key): ExportLookKey => {
            const l = lookAt(keys, frame);
            return {
                frame,
                time: frame / anim.fps,
                sx: l.sx,
                sy: l.sy,
                alpha: l.alpha,
                flash: l.flash,
                ...(l.flash > 0 ? { tint: l.tint } : {}),
                ...(l.img ? { image: l.img } : {}),
                interp: bake ? "linear" : (k?.interp ?? "linear"),
            };
        };
        if (bake) {
            const out: ExportLookKey[] = [];
            for (let f = 0; f <= anim.end; f++) out.push(at(f));
            look[part] = out;
        } else look[part] = keys.map((k) => at(k.frame, k));
    }

    return {
        animation: {
            fps: anim.fps,
            end: anim.end,
            duration: anim.end / anim.fps,
            loop: anim.loop,
            baked: bake,
            bones: animBones,
            ...(events.length ? { events } : {}),
            ...(clips.length ? { effects: clips } : {}),
            ...(Object.keys(look).length ? { look } : {}),
            ...(anim.body?.length
                ? {
                      body: anim.body.map((k) => ({
                          frame: k.frame,
                          time: k.frame / anim.fps,
                          scale: k.scale,
                          flip: k.flip,
                          interp: "linear" as const,
                      })),
                  }
                : {}),
        },
        keyCount,
    };
}

/**
 * Read the scene + animations and turn them into the export format.
 * Always exports the SETUP pose plus the keyframes, whichever mode you are in and wherever the playhead is.
 * By default exports every named animation. Pass `name` to export only one.
 */
export function buildExport(options: ExportOptions): ExportResult {
    const warnings: string[] = [];
    const objects = useObjectsStore.getState().objects;
    const store = useAnimationStore.getState();

    // Make sure the current working state is saved into the map
    const currentData: AnimData = {
        fps: store.fps,
        end: store.end,
        loop: store.loop,
        tracks: store.tracks,
        events: store.events,
        fx: store.fx,
        body: store.animations[store.currentName]?.body,
    };
    const allAnims: Record<string, AnimData> = {
        ...store.animations,
        [store.currentName]: currentData,
    };
    // sequences (NLA) are exported as ordinary animations, baked
    for (const q of useNlaStore.getState().sequences) {
        if (!q.tracks.some((t) => t.strips.length)) continue;
        let n = q.name;
        for (let i = 2; allAnims[n]; i++) n = `${q.name} ${i}`;
        allAnims[n] = bakeSequence(q, allAnims, animation.kindOf, rootIds());
    }

    // ---------- bones (parents first) ----------
    // IK target / pole markers are bones in the editor only; the file describes them as `ik` entries
    const allBones = objects.filter(
        (o): o is Bone => o instanceof Bone && o.alive && !o.ikRole,
    );
    const ordered: Bone[] = [];
    const walk = (b: Bone) => {
        ordered.push(b);
        b.children.filter((c) => c.alive).forEach(walk);
    };
    allBones.filter((b) => !b.parent).forEach(walk);

    const boneNames = new Map<Bone, string>();
    uniqueNames(
        ordered.map((b) => b.name),
        "bones",
        warnings,
    ).forEach((n, i) => boneNames.set(ordered[i], n));

    // setup world transform of every bone, from the stored numbers (not from the Phaser objects, which may be posed)
    const world = new Map<Bone, { x: number; y: number; rot: number }>();
    const bones: ExportBone[] = ordered.map((b) => {
        const p = b.parent;
        const connected = !!p && b.connected;
        const x = !p ? b.baseX : connected ? p.length : b.offX;
        const y = !p ? b.baseY : connected ? 0 : b.offY;
        const pw = p ? world.get(p)! : null;
        if (pw) {
            const c = Math.cos(pw.rot);
            const s = Math.sin(pw.rot);
            world.set(b, {
                x: pw.x + x * c - y * s,
                y: pw.y + x * s + y * c,
                rot: pw.rot + b.rel,
            });
        } else {
            world.set(b, { x, y, rot: b.rel });
        }
        return {
            name: boneNames.get(b)!,
            parent: p ? boneNames.get(p)! : null,
            length: b.length,
            x,
            y,
            rotation: b.rel,
            connected,
        };
    });

    // ---------- parts (the store lists the front rect first, the file lists the back one first) ----------
    const rects = objects
        .filter((o): o is Rect => o instanceof Rect && o.alive)
        .reverse();
    const partNames = uniqueNames(
        rects.map((r) => r.name),
        "parts",
        warnings,
    );
    // bone id -> export name (for mesh weights)
    const boneIdToName = new Map<string, string>();
    for (const [bone, name] of boneNames) boneIdToName.set(bone.id, name);

    const partIdToName = new Map<string, string>(rects.map((r, i) => [r.id, partNames[i]]));

    const parts: ExportPart[] = rects.map((r, i) => {
        const s = r.snapshot(); // setup placement, also while posing
        const width = r.rect.width * s.scaleX;
        const height = r.rect.height * s.scaleY;
        const b = r.parentBone && r.parentBone.alive ? r.parentBone : null;
        let x = s.x;
        let y = s.y;
        let rotation = s.rot;
        if (b) {
            const w = world.get(b)!;
            const dx = s.x - w.x;
            const dy = s.y - w.y;
            const c = Math.cos(w.rot);
            const sn = Math.sin(w.rot);
            x = dx * c + dy * sn;
            y = -dx * sn + dy * c;
            rotation = s.rot - w.rot;
        }

        let type: ExportPart["type"] = "rect";
        if (r instanceof Mesh) type = "mesh";
        else if (r instanceof Sprite) type = "sprite";

        const part: ExportPart = {
            name: partNames[i],
            type,
            bone: b ? boneNames.get(b)! : null,
            x,
            y,
            rotation,
            width,
            height,
            color: type === "rect" ? hex(s.color) : "#ffffff",
            visible: !r.hidden,
        };
        if (r instanceof Sprite || r instanceof Mesh) {
            part.image = r.textureKey;
        }
        if (r instanceof Mesh) {
            const verts: ExportMeshVertex[] = r.vertices.map((v) => ({
                // the editor keeps vertices in unit space (-0.5..0.5 across the part); the file wants pixels
                x: v.x * width,
                y: v.y * height,
                u: v.u,
                v: v.v,
                weights: v.weights
                    .map((w) => {
                        const boneName = boneIdToName.get(w.boneId);
                        if (!boneName) return null;
                        return { bone: boneName, weight: w.weight };
                    })
                    .filter((w): w is { bone: string; weight: number } => !!w),
            }));
            part.vertices = verts;
            part.indices = [...r.indices];
            const curve = r.curveChain().map((b) => boneIdToName.get(b.id));
            if (curve.length && curve.every((n) => n !== undefined))
                part.curve = curve as string[];
        }
        return part;
    });

    const images = [
        ...new Set(parts.flatMap((p) => (p.image ? [p.image] : []))),
    ];
    if (images.length)
        warnings.push(
            `Sprites/meshes refer to their images by file name (${images.join(", ")}); load them in your game under the same names.`,
        );
    const meshCount = parts.filter((p) => p.type === "mesh").length;
    if (meshCount)
        warnings.push(
            `${meshCount} skinned mesh(es) exported. Use solve() + the vertices/indices/weights to deform them at runtime.`,
        );

    // ---------- IK (the game drives these from code; animations don't key them) ----------
    const liveIK = IKConstraint.all.filter(
        (c) => c.chain.every((b) => boneNames.has(b)),
    );
    const ikNames = uniqueNames(
        liveIK.map((c) => c.name),
        "IK constraints",
        warnings,
    );
    const targetNames = uniqueNames(
        liveIK.map((c) => c.targetName),
        "IK targets",
        warnings,
    );
    const poleNames = uniqueNames(
        liveIK.map((c) => c.poleName),
        "IK poles",
        warnings,
    );
    const ik: ExportIK[] = liveIK.map((c, i) => ({
        name: ikNames[i],
        boneA: boneNames.get(c.boneA)!,
        boneB: boneNames.get(c.boneB)!,
        bend: c.bendSign(),
        ...(c.chain.length > 2
            ? { chain: c.chain.map((b) => boneNames.get(b)!) }
            : {}),
        target: targetNames[i],
        pole: poleNames[i],
    }));

    // ---------- animations ----------
    const byId = new Map<string, Bone>();
    for (const b of ordered) byId.set(b.id, b);

    const namesToExport = options.name
        ? [options.name.trim() || store.currentName]
        : [...Object.keys(allAnims)];

    const points: ExportPoint[] = [];
    for (const b of ordered)
        for (const p of b.points)
            points.push({
                name: p.name,
                bone: boneNames.get(b)!,
                x: p.x,
                y: p.y,
                rotation: p.rot,
            });
    const pointNames = new Set(points.map((p) => p.name));

    const effectList = useEffectsStore.getState().effects;
    const effects: ExportEffect[] = effectList.map(({ id: _id, ...e }) => ({ ...e }));
    const effectNames = new Map<string, string>(
        effectList.map((e) => [e.id, e.name] as [string, string]),
    );

    const animations: Record<string, ExportAnimation> = {};
    let totalKeys = 0;
    let totalSeconds = 0;

    for (const animName of namesToExport) {
        const animData = allAnims[animName] ?? currentData;
        const { animation, keyCount } = buildOneAnimation(
            animData,
            ordered,
            boneNames,
            byId,
            options.bake,
            warnings,
            pointNames,
            effectNames,
            partIdToName,
        );
        animations[animName] = animation;
        totalKeys += keyCount;
        totalSeconds += animation.duration;
    }

    if (bones.length === 0) warnings.push("There are no bones in the scene.");

    const data: ExportData = {
        format: "animation_tool",
        version: 1,
        units: { angle: "radians", position: "pixels", time: "frames" },
        bones,
        parts,
        animations,
        ...(points.length ? { points } : {}),
        ...(effects.length ? { effects } : {}),
        ...(ik.length ? { ik } : {}),
    };

    return {
        data,
        json: JSON.stringify(data, round, 2),
        warnings,
        stats: {
            bones: bones.length,
            parts: parts.length,
            keys: totalKeys,
            seconds: totalSeconds,
            animations: Object.keys(animations).length,
        },
    };
}

/** a safe file name for the animation / project */
export const fileNameFor = (name: string) =>
    `${name.trim().replace(/[^\w\- ]+/g, "_") || "animation"}.json`;

/**
 * Save text as a file. In the desktop app this opens a native "Save As" dialog; in a browser it
 * downloads the file.
 */
export async function downloadText(text: string, fileName: string) {
    if (isDesktop()) {
        try {
            await desktopSaveText(text, fileName);
        } catch (e) {
            console.error("[export] could not save the file", e);
        }
        return;
    }
    const url = URL.createObjectURL(
        new Blob([text], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
