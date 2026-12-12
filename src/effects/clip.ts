/**
 * Keyframes on effect clips. Any number or colour of the effect (and the clip's own offset / scale / rotation / tint)
 * can be keyed over the clip's playing time. Keys are in frames since the clip started, linearly blended.
 *
 * Keyed values act like a live particle system being changed: look and spawn values (speed, lifetime, size, colours,
 * opacity, angle, spread, rate, shape) apply to particles born AFTER the key; gravity and drag act on every living particle.
 */
import { hex, type EffectDef } from "./effect";
/** the parts of an effect clip this file reads (the editor's `FxClip` fits; so does the game's converted export clip) */
export type FxClip = {
    x: number;
    y: number;
    scale: number;
    /** degrees */
    rot: number;
    tint: string;
    length: number;
    keys?: Record<string, { t: number; v: number | string }[]>;
    overrides?: Record<string, number | string>;
};

export type ParamInfo = {
    key: string;
    label: string;
    group: string;
    kind: "num" | "color";
    step?: number;
    min?: number;
    max?: number;
    /** "clip": a field of the clip itself (x, y, scale, rot, tint). "effect": a field of the effect. */
    scope: "clip" | "effect";
    hint?: string;
};

const n = (
    key: string,
    label: string,
    group: string,
    step = 1,
    min?: number,
    max?: number,
    hint?: string,
): ParamInfo => ({ key, label, group, kind: "num", step, min, max, scope: "effect", hint });
const col = (key: string, label: string, group: string): ParamInfo => ({
    key,
    label,
    group,
    kind: "color",
    scope: "effect",
});

export const FX_PARAMS: ParamInfo[] = [
    { key: "x", label: "Offset X", group: "Placement", kind: "num", step: 1, scope: "clip" },
    { key: "y", label: "Offset Y", group: "Placement", kind: "num", step: 1, scope: "clip" },
    { key: "scale", label: "Scale", group: "Placement", kind: "num", step: 0.1, min: 0.01, scope: "clip" },
    { key: "rot", label: "Rotation °", group: "Placement", kind: "num", step: 5, scope: "clip" },
    { key: "tint", label: "Tint", group: "Placement", kind: "color", scope: "clip" },
    n("rate", "Rate /s", "Emission", 1, 0, 2000, "Stream: particles per second"),
    n("count", "Burst count", "Emission", 1, 0, 2000, "Burst: only the value at the start counts"),
    n("shapeW", "Shape W / radius", "Emission", 1, 0),
    n("shapeH", "Shape height", "Emission", 1, 0),
    n("angle", "Angle °", "Motion", 1),
    n("spread", "Spread °", "Motion", 1, 0, 360),
    n("speedMin", "Speed min", "Motion", 5, 0),
    n("speedMax", "Speed max", "Motion", 5, 0),
    n("lifeMin", "Life min s", "Motion", 0.05, 0.01),
    n("lifeMax", "Life max s", "Motion", 0.05, 0.01),
    n("gravityX", "Gravity X", "Motion", 10, undefined, undefined, "Acts on every living particle"),
    n("gravityY", "Gravity Y", "Motion", 10, undefined, undefined, "Acts on every living particle"),
    n("drag", "Drag", "Motion", 0.1, 0, undefined, "Acts on every living particle"),
    n("trailWidth", "Trail width", "Trail", 1, 0),
    n("trailWidthEnd", "Trail width at end", "Trail", 0.1, 0),
    n("trailLife", "Trail life s", "Trail", 0.05, 0.01),
    n("sizeMin", "Size min", "Look", 1, 0),
    n("sizeMax", "Size max", "Look", 1, 0),
    n("sizeEnd", "Size at end", "Look", 0.1, 0),
    col("colorStart", "Colour start", "Look"),
    col("colorEnd", "Colour end", "Look"),
    n("alphaStart", "Alpha start", "Look", 0.1, 0, 1),
    n("alphaEnd", "Alpha end", "Look", 0.1, 0, 1),
    n("rotMin", "Rotation min °", "Look", 5),
    n("rotMax", "Rotation max °", "Look", 5),
    n("spinMin", "Spin min °/s", "Look", 10),
    n("spinMax", "Spin max °/s", "Look", 10),
];

export const PARAM_BY_KEY = new Map(FX_PARAMS.map((p) => [p.key, p]));

export type Keys = NonNullable<FxClip["keys"]>;
export type Key = { t: number; v: number | string };

const toHex = (rgb: number[]) =>
    "#" +
    rgb
        .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
        .join("");

/** blend two keys' values (numbers or "#rrggbb" colours) */
const mix = (a: number | string, b: number | string, k: number): number | string => {
    if (typeof a === "number" && typeof b === "number") return a + (b - a) * k;
    const x = hex(String(a));
    const y = hex(String(b));
    return toHex(x.map((v, i) => v + (y[i] - v) * k));
};

/** the keyed value at `t` frames since the clip started (undefined when the parameter has no keys) */
export function keyedAt(keys: Key[] | undefined, t: number): number | string | undefined {
    if (!keys || keys.length === 0) return undefined;
    if (t <= keys[0].t) return keys[0].v;
    const last = keys[keys.length - 1];
    if (t >= last.t) return last.v;
    for (let i = 1; i < keys.length; i++) {
        if (t <= keys[i].t) {
            const a = keys[i - 1];
            const b = keys[i];
            return mix(a.v, b.v, (t - a.t) / (b.t - a.t || 1));
        }
    }
    return last.v;
}

/** the clip's own field behind a "clip" parameter */
export const clipField = (c: FxClip, key: string): number | string =>
    (c as unknown as Record<string, number | string>)[key];

/** the value of any parameter at `t` frames since the clip started */
export function paramAt(
    clip: FxClip,
    def: EffectDef,
    key: string,
    t: number,
): number | string {
    const keyed = keyedAt(clip.keys?.[key], t);
    if (keyed !== undefined) return keyed;
    const info = PARAM_BY_KEY.get(key);
    if (info?.scope === "clip") return clipField(clip, key);
    const over = clip.overrides?.[key];
    if (over !== undefined) return over;
    return (def as unknown as Record<string, number | string>)[key];
}

/** the effect as it is `t` frames into this clip: its settings, the clip's fixed overrides, then the keys */
export function defAt(def: EffectDef, clip: FxClip, t: number): EffectDef {
    const out = { ...def } as unknown as Record<string, number | string>;
    for (const p of FX_PARAMS) {
        if (p.scope !== "effect") continue;
        const v = paramAt(clip, def, p.key, t);
        if (v !== out[p.key]) out[p.key] = v;
    }
    return out as unknown as EffectDef;
}

/** the clip's transform at `t` frames since it started */
export function transformAt(clip: FxClip, t: number) {
    const v = (k: string, d: number) => {
        const r = keyedAt(clip.keys?.[k], t);
        return typeof r === "number" ? r : d;
    };
    const tint = keyedAt(clip.keys?.tint, t);
    return {
        x: v("x", clip.x),
        y: v("y", clip.y),
        scale: Math.max(0.001, v("scale", clip.scale)),
        rot: v("rot", clip.rot),
        tint: typeof tint === "string" ? tint : clip.tint,
    };
}

/** every parameter that has keys or a fixed override on this clip */
export const touchedParams = (c: FxClip) =>
    FX_PARAMS.filter(
        (p) => (c.keys?.[p.key]?.length ?? 0) > 0 || c.overrides?.[p.key] !== undefined,
    );
