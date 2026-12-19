/**
 * Binary form of the export ("SKEL", version 1). Same data as the JSON (`ExportData`), about 5-10x smaller and
 * loaded without parsing text. `encodeBinary` / `decodeBinary` are dependency free: copy this file and format.ts
 * into your game. The byte layout is documented in BINARY.md next to this file.
 *
 * Everything is little endian. Float arrays start on a 4 byte boundary (so engines can view them in place).
 */
import type {
    ExportAnimation,
    ExportBone,
    ExportData,
    ExportEffect,
    ExportEvent,
    ExportFxClip,
    ExportIK,
    ExportInterp,
    ExportKey,
    ExportLookKey,
    ExportMeshVertex,
    ExportPart,
    ExportPoint,
} from "./format";

export const MAGIC = 0x4c454b53; // "SKEL" as bytes S K E L
/** the newest format. Files only use version 3 when an animation has size / flip keys, so older readers keep working otherwise. */
export const BINARY_VERSION = 3;
const NONE = 0xffff;

/** field order of an effect record: n = float32, s = string, b = byte (0 / 1) */
export const EFFECT_SCHEMA: [keyof ExportEffect, "n" | "s" | "b"][] = [
    ["name", "s"], ["type", "s"],
    ["trailLife", "n"], ["trailWidth", "n"], ["trailWidthEnd", "n"], ["trailStyle", "s"], ["trailMinDist", "n"],
    ["mode", "s"], ["count", "n"], ["rate", "n"], ["duration", "n"], ["loop", "b"], ["maxParticles", "n"],
    ["shape", "s"], ["shapeW", "n"], ["shapeH", "n"], ["angle", "n"], ["spread", "n"],
    ["speedMin", "n"], ["speedMax", "n"], ["lifeMin", "n"], ["lifeMax", "n"],
    ["gravityX", "n"], ["gravityY", "n"], ["drag", "n"], ["space", "s"], ["particle", "s"],
    ["sizeMin", "n"], ["sizeMax", "n"], ["sizeEnd", "n"],
    ["colorStart", "s"], ["colorEnd", "s"], ["alphaStart", "n"], ["alphaEnd", "n"], ["blend", "s"],
    ["rotMin", "n"], ["rotMax", "n"], ["spinMin", "n"], ["spinMax", "n"], ["faceVelocity", "b"],
];

const PART_TYPES = ["rect", "sprite", "mesh"] as const;
const KINDS = ["world", "bone", "tip", "point"] as const;
const INTERPS: ExportInterp[] = ["linear", "smooth", "step"];

// ---------------------------------------------------------------- writer

class Writer {
    buf = new Uint8Array(1024);
    view = new DataView(this.buf.buffer);
    pos = 0;
    private strings = new Map<string, number>();
    list: string[] = [];

    private need(n: number) {
        if (this.pos + n <= this.buf.length) return;
        let len = this.buf.length;
        while (len < this.pos + n) len *= 2;
        const b = new Uint8Array(len);
        b.set(this.buf);
        this.buf = b;
        this.view = new DataView(b.buffer);
    }
    u8(v: number) { this.need(1); this.buf[this.pos++] = v; }
    u16(v: number) { this.need(2); this.view.setUint16(this.pos, v, true); this.pos += 2; }
    u32(v: number) { this.need(4); this.view.setUint32(this.pos, v >>> 0, true); this.pos += 4; }
    f32(v: number) { this.need(4); this.view.setFloat32(this.pos, v, true); this.pos += 4; }
    /** unsigned LEB128 */
    uv(v: number) {
        v = Math.max(0, Math.floor(v));
        while (v >= 0x80) { this.u8((v % 0x80) | 0x80); v = Math.floor(v / 0x80); }
        this.u8(v);
    }
    align4() { while (this.pos % 4) this.u8(0); }
    /** string: index into the string table */
    s(v: string) {
        let i = this.strings.get(v);
        if (i === undefined) { i = this.list.length; this.strings.set(v, i); this.list.push(v); }
        this.uv(i);
    }
    f32s(a: number[]) { this.align4(); for (const v of a) this.f32(v); }
    u32s(a: number[]) { this.align4(); for (const v of a) this.u32(v); }
    /** "#rrggbb" -> 3 bytes */
    rgb(c: string) {
        const n = parseInt(c.replace("#", ""), 16) || 0;
        this.u8((n >> 16) & 255); this.u8((n >> 8) & 255); this.u8(n & 255);
    }
}

const rgbOf = (c: string | undefined) => c ?? "#ffffff";

export function encodeBinary(data: ExportData): Uint8Array {
    const w = new Writer();
    // header, patched at the end
    const version = Object.values(data.animations).some((a) => a.body?.length) ? 3 : 2;
    w.u32(MAGIC); w.u16(version); w.u16(0); w.u32(0);

    const boneIdx = new Map(data.bones.map((b, i) => [b.name, i]));
    const bi = (n: string | null | undefined) => (n == null ? NONE : (boneIdx.get(n) ?? NONE));
    const effects = data.effects ?? [];
    const fxIdx = new Map(effects.map((e, i) => [e.name, i]));

    // bones
    w.uv(data.bones.length);
    for (const b of data.bones) {
        w.s(b.name); w.u16(bi(b.parent)); w.u8(b.connected ? 1 : 0);
        w.f32(b.length); w.f32(b.x); w.f32(b.y); w.f32(b.rotation);
    }

    // parts
    w.uv(data.parts.length);
    for (const p of data.parts) {
        const mesh = p.type === "mesh" && p.vertices && p.indices;
        const wide = !!mesh && p.vertices!.length > 0xffff;
        w.s(p.name); w.u8(PART_TYPES.indexOf(p.type));
        w.u8(
            (p.visible ? 1 : 0) | (p.image ? 2 : 0) | (p.bone != null ? 4 : 0) |
            (mesh ? 8 : 0) | (p.curve?.length ? 16 : 0) | (wide ? 32 : 0),
        );
        if (p.image) w.s(p.image);
        if (p.bone != null) w.u16(bi(p.bone));
        w.rgb(rgbOf(p.color));
        w.f32(p.x); w.f32(p.y); w.f32(p.rotation); w.f32(p.width); w.f32(p.height);
        if (mesh) {
            const v = p.vertices!;
            w.uv(v.length);
            w.f32s(v.map((q) => q.x)); w.f32s(v.map((q) => q.y));
            w.f32s(v.map((q) => q.u)); w.f32s(v.map((q) => q.v));
            for (const q of v) {
                w.u8(q.weights.length);
                for (const k of q.weights) { w.u16(bi(k.bone)); w.f32(k.weight); }
            }
            w.uv(p.indices!.length);
            w.align4();
            for (const i of p.indices!) (wide ? w.u32(i) : w.u16(i));
        }
        if (p.curve?.length) { w.uv(p.curve.length); for (const n of p.curve) w.u16(bi(n)); }
    }

    // IK
    const ik = data.ik ?? [];
    w.uv(ik.length);
    for (const c of ik) {
        w.s(c.name); w.u16(bi(c.boneA)); w.u16(bi(c.boneB));
        w.u8((c.bend === -1 ? 1 : 0) | (c.target ? 2 : 0) | (c.pole ? 4 : 0) | (c.chain && c.chain.length > 2 ? 8 : 0));
        if (c.target) w.s(c.target);
        if (c.pole) w.s(c.pole);
        if (c.chain && c.chain.length > 2) {
            w.u8(c.chain.length);
            for (const n of c.chain) w.u16(bi(n));
        }
    }

    // points
    const points = data.points ?? [];
    w.uv(points.length);
    for (const p of points) { w.s(p.name); w.u16(bi(p.bone)); w.f32(p.x); w.f32(p.y); w.f32(p.rotation); }

    // effects
    w.uv(effects.length);
    for (const e of effects) {
        for (const [k, t] of EFFECT_SCHEMA) {
            const v = (e as Record<string, unknown>)[k];
            if (t === "s") w.s(String(v ?? ""));
            else if (t === "b") w.u8(v ? 1 : 0);
            else w.f32(typeof v === "number" ? v : 0);
        }
    }

    // animations
    const names = Object.keys(data.animations);
    w.uv(names.length);
    for (const name of names) {
        const a = data.animations[name];
        w.s(name); w.f32(a.fps); w.uv(a.end); w.u8((a.loop ? 1 : 0) | (a.baked ? 2 : 0));
        const tracks = Object.entries(a.bones).filter(([n]) => boneIdx.has(n));
        w.uv(tracks.length);
        for (const [bn, keys] of tracks) {
            w.u16(bi(bn)); w.uv(keys.length);
            w.u32s(keys.map((k) => k.frame));
            w.f32s(keys.map((k) => k.rotation)); w.f32s(keys.map((k) => k.x)); w.f32s(keys.map((k) => k.y));
            for (const k of keys) w.u8(INTERPS.indexOf(k.interp) | (k.direct ? 4 : 0));
        }
        const ev = a.events ?? [];
        w.uv(ev.length);
        for (const e of ev) {
            w.uv(e.frame); w.s(e.name);
            const hasI = e.int != null && e.int !== 0, hasF = e.float != null && e.float !== 0;
            w.u8((hasI ? 1 : 0) | (hasF ? 2 : 0) | (e.text ? 4 : 0) | (e.point ? 8 : 0));
            if (hasI) w.f32(e.int!);
            if (hasF) w.f32(e.float!);
            if (e.text) w.s(e.text);
            if (e.point) w.s(e.point);
        }
        const fx = (a.effects ?? []).filter((c) => fxIdx.has(c.effect));
        w.uv(fx.length);
        for (const c of fx) {
            const ov = c.overrides ? Object.entries(c.overrides) : [];
            const ks = c.keys ? Object.entries(c.keys) : [];
            w.uv(fxIdx.get(c.effect)!); w.uv(c.frame); w.u8(KINDS.indexOf(c.kind));
            w.u8((c.target != null ? 1 : 0) | (c.tint ? 2 : 0) | (c.length ? 4 : 0) | (ov.length ? 8 : 0) | (ks.length ? 16 : 0));
            if (c.target != null) w.s(c.target);
            if (c.tint) w.s(c.tint);
            if (c.length) w.uv(c.length);
            w.f32(c.x); w.f32(c.y); w.f32(c.scale); w.f32(c.rotation);
            if (ov.length) {
                w.uv(ov.length);
                for (const [k, v] of ov) {
                    w.s(k);
                    if (typeof v === "number") { w.u8(0); w.f32(v); } else { w.u8(1); w.s(v); }
                }
            }
            if (ks.length) {
                w.uv(ks.length);
                for (const [k, list] of ks) {
                    const str = list.length > 0 && typeof list[0].value === "string";
                    w.s(k); w.u8(str ? 1 : 0); w.uv(list.length);
                    for (const q of list) w.uv(q.frame);
                    if (str) for (const q of list) w.s(String(q.value));
                    else w.f32s(list.map((q) => Number(q.value)));
                }
            }
        }
        // look keys (version 2): smear / flash / opacity / picture swap per part
        const look = Object.entries(a.look ?? {}).filter(([, k]) => k.length);
        w.uv(look.length);
        for (const [part, keys] of look) {
            w.s(part); w.uv(keys.length);
            w.u32s(keys.map((k) => k.frame));
            w.f32s(keys.map((k) => k.sx)); w.f32s(keys.map((k) => k.sy));
            w.f32s(keys.map((k) => k.alpha)); w.f32s(keys.map((k) => k.flash));
            for (const k of keys) {
                w.u8(INTERPS.indexOf(k.interp) | (k.tint ? 4 : 0) | (k.image ? 8 : 0));
                if (k.tint) w.s(k.tint);
                if (k.image) w.s(k.image);
            }
        }
        // size / mirroring of the whole character (version 3)
        if (version >= 3) {
            const bd = a.body ?? [];
            w.uv(bd.length);
            if (bd.length) {
                w.u32s(bd.map((k) => k.frame));
                w.f32s(bd.map((k) => k.scale));
                for (const k of bd) w.u8(INTERPS.indexOf(k.interp) | (k.flip ? 4 : 0));
            }
        }
    }

    // embedded images (optional section; older readers stop before it)
    const images = Object.entries(data.images ?? {});
    w.uv(images.length);
    for (const [name, url] of images) {
        const bin = atob(url.slice(url.indexOf(",") + 1));
        w.s(name);
        w.uv(bin.length);
        for (let i = 0; i < bin.length; i++) w.u8(bin.charCodeAt(i));
    }

    // string table at the end
    const tableAt = w.pos;
    const enc = new TextEncoder();
    w.uv(w.list.length);
    for (const s of w.list) { const b = enc.encode(s); w.uv(b.length); for (const x of b) w.u8(x); }
    w.view.setUint32(8, tableAt, true);
    return w.buf.slice(0, w.pos);
}

// ---------------------------------------------------------------- reader

class Reader {
    view: DataView;
    pos = 0;
    strings: string[] = [];
    constructor(public buf: Uint8Array) {
        this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    u8() { return this.buf[this.pos++]; }
    u16() { const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
    u32() { const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
    f32() { const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
    uv() {
        let v = 0, m = 1, b: number;
        do { b = this.u8(); v += (b & 0x7f) * m; m *= 0x80; } while (b & 0x80);
        return v;
    }
    align4() { this.pos = (this.pos + 3) & ~3; }
    s() { return this.strings[this.uv()]; }
    f32s(n: number) { this.align4(); const a: number[] = []; for (let i = 0; i < n; i++) a.push(this.f32()); return a; }
    u32s(n: number) { this.align4(); const a: number[] = []; for (let i = 0; i < n; i++) a.push(this.u32()); return a; }
    rgb() {
        const n = (this.u8() << 16) | (this.u8() << 8) | this.u8();
        return "#" + n.toString(16).padStart(6, "0");
    }
}

export function isBinary(bytes: Uint8Array | ArrayBuffer): boolean {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return b.length >= 12 && new DataView(b.buffer, b.byteOffset).getUint32(0, true) === MAGIC;
}

export function decodeBinary(input: Uint8Array | ArrayBuffer): ExportData {
    const r = new Reader(input instanceof Uint8Array ? input : new Uint8Array(input));
    if (!isBinary(r.buf)) throw new Error("not a SKEL file");
    r.pos = 4;
    const version = r.u16();
    if (version < 1 || version > 3) throw new Error(`unsupported SKEL version ${version}`);
    r.u16();
    const tableAt = r.u32();
    // string table
    const body = r.pos;
    r.pos = tableAt;
    const dec = new TextDecoder();
    const n = r.uv();
    for (let i = 0; i < n; i++) {
        const len = r.uv();
        if (r.pos + len > r.buf.length) throw new Error("SKEL file is truncated");
        r.strings.push(dec.decode(r.buf.subarray(r.pos, r.pos + len)));
        r.pos += len;
    }
    r.pos = body;

    const bnames: string[] = [];
    const bn = (i: number) => (i === NONE ? null : bnames[i]);
    const bones: ExportBone[] = [];
    const nb = r.uv();
    const raw: { name: string; parent: number; connected: boolean; length: number; x: number; y: number; rotation: number }[] = [];
    for (let i = 0; i < nb; i++) {
        const name = r.s(), parent = r.u16(), connected = !!r.u8();
        raw.push({ name, parent, connected, length: r.f32(), x: r.f32(), y: r.f32(), rotation: r.f32() });
        bnames.push(name);
    }
    for (const b of raw)
        bones.push({ name: b.name, parent: bn(b.parent), length: b.length, x: b.x, y: b.y, rotation: b.rotation, connected: b.connected });

    const parts: ExportPart[] = [];
    const np = r.uv();
    for (let i = 0; i < np; i++) {
        const name = r.s(), type = PART_TYPES[r.u8()], f = r.u8();
        const image = f & 2 ? r.s() : undefined;
        const bone = f & 4 ? bn(r.u16()) : null;
        const color = r.rgb();
        const p: ExportPart = {
            name, type, ...(image ? { image } : {}), bone,
            x: r.f32(), y: r.f32(), rotation: r.f32(), width: r.f32(), height: r.f32(),
            color, visible: !!(f & 1),
        };
        if (f & 8) {
            const nv = r.uv();
            const xs = r.f32s(nv), ys = r.f32s(nv), us = r.f32s(nv), vs = r.f32s(nv);
            const vertices: ExportMeshVertex[] = [];
            for (let v = 0; v < nv; v++) {
                const c = r.u8();
                const weights = [];
                for (let k = 0; k < c; k++) weights.push({ bone: bnames[r.u16()], weight: r.f32() });
                vertices.push({ x: xs[v], y: ys[v], u: us[v], v: vs[v], weights });
            }
            const ni = r.uv();
            r.align4();
            const indices: number[] = [];
            for (let k = 0; k < ni; k++) indices.push(f & 32 ? r.u32() : r.u16());
            p.vertices = vertices; p.indices = indices;
        }
        if (f & 16) {
            const c = r.uv(); const curve: string[] = [];
            for (let k = 0; k < c; k++) curve.push(bnames[r.u16()]);
            p.curve = curve;
        }
        parts.push(p);
    }

    const ik: ExportIK[] = [];
    const ni = r.uv();
    for (let i = 0; i < ni; i++) {
        const name = r.s(), boneA = bnames[r.u16()], boneB = bnames[r.u16()], f = r.u8();
        const c: ExportIK = { name, boneA, boneB, bend: f & 1 ? -1 : 1 };
        if (f & 2) c.target = r.s();
        if (f & 4) c.pole = r.s();
        if (f & 8) {
            const n = r.u8();
            c.chain = [];
            for (let j = 0; j < n; j++) c.chain.push(bnames[r.u16()]);
        }
        ik.push(c);
    }

    const points: ExportPoint[] = [];
    const npt = r.uv();
    for (let i = 0; i < npt; i++)
        points.push({ name: r.s(), bone: bnames[r.u16()], x: r.f32(), y: r.f32(), rotation: r.f32() });

    const effects: ExportEffect[] = [];
    const ne = r.uv();
    for (let i = 0; i < ne; i++) {
        const e: Record<string, unknown> = {};
        for (const [k, t] of EFFECT_SCHEMA) e[k] = t === "s" ? r.s() : t === "b" ? !!r.u8() : r.f32();
        effects.push(e as unknown as ExportEffect);
    }

    const animations: Record<string, ExportAnimation> = {};
    const na = r.uv();
    for (let i = 0; i < na; i++) {
        const name = r.s(), fps = r.f32(), end = r.uv(), f = r.u8();
        const tracks: Record<string, ExportKey[]> = {};
        const nt = r.uv();
        for (let t = 0; t < nt; t++) {
            const bone = bnames[r.u16()], n = r.uv();
            const fr = r.u32s(n), rot = r.f32s(n), xs = r.f32s(n), ys = r.f32s(n);
            const keys: ExportKey[] = [];
            for (let k = 0; k < n; k++) {
                const m = r.u8();
                keys.push({
                    frame: fr[k], time: fr[k] / fps, rotation: rot[k], x: xs[k], y: ys[k],
                    interp: INTERPS[m & 3], ...(m & 4 ? { direct: true } : {}),
                });
            }
            tracks[bone] = keys;
        }
        const a: ExportAnimation = { fps, end, duration: end / fps, loop: !!(f & 1), baked: !!(f & 2), bones: tracks };
        const nev = r.uv();
        if (nev) {
            a.events = [];
            for (let k = 0; k < nev; k++) {
                const frame = r.uv(), nm = r.s(), m = r.u8();
                const e: ExportEvent = { frame, time: frame / fps, name: nm };
                if (m & 1) e.int = r.f32();
                if (m & 2) e.float = r.f32();
                if (m & 4) e.text = r.s();
                if (m & 8) e.point = r.s();
                a.events.push(e);
            }
        }
        const nf = r.uv();
        if (nf) {
            a.effects = [];
            for (let k = 0; k < nf; k++) {
                const eff = effects[r.uv()].name, frame = r.uv(), kind = KINDS[r.u8()], m = r.u8();
                const target = m & 1 ? r.s() : undefined;
                const tint = m & 2 ? r.s() : undefined;
                const length = m & 4 ? r.uv() : undefined;
                const c: ExportFxClip = {
                    effect: eff, frame, time: frame / fps, kind, ...(target !== undefined ? { target } : {}),
                    x: r.f32(), y: r.f32(), scale: r.f32(), rotation: r.f32(),
                };
                if (tint) c.tint = tint;
                if (length) c.length = length;
                if (m & 8) {
                    c.overrides = {};
                    const c2 = r.uv();
                    for (let q = 0; q < c2; q++) {
                        const key = r.s();
                        c.overrides[key] = r.u8() ? r.s() : r.f32();
                    }
                }
                if (m & 16) {
                    c.keys = {};
                    const c2 = r.uv();
                    for (let q = 0; q < c2; q++) {
                        const key = r.s(), str = r.u8(), cnt = r.uv();
                        const frames: number[] = [];
                        for (let z = 0; z < cnt; z++) frames.push(r.uv());
                        const vals: (number | string)[] = str ? frames.map(() => r.s()) : r.f32s(cnt);
                        c.keys[key] = frames.map((fr, z) => ({ frame: fr, time: fr / fps, value: vals[z] }));
                    }
                }
                a.effects.push(c);
            }
        }
        if (version >= 2) {
            const nl = r.uv();
            if (nl) a.look = {};
            for (let k = 0; k < nl; k++) {
                const part = r.s(), n = r.uv();
                const fr = r.u32s(n), sx = r.f32s(n), sy = r.f32s(n), al = r.f32s(n), fl = r.f32s(n);
                const keys: ExportLookKey[] = [];
                for (let q = 0; q < n; q++) {
                    const m = r.u8();
                    const key: ExportLookKey = {
                        frame: fr[q], time: fr[q] / fps, sx: sx[q], sy: sy[q], alpha: al[q], flash: fl[q],
                        interp: INTERPS[m & 3],
                    };
                    if (m & 4) key.tint = r.s();
                    if (m & 8) key.image = r.s();
                    keys.push(key);
                }
                a.look![part] = keys;
            }
        }
        if (version >= 3) {
            const nb = r.uv();
            if (nb) {
                const fr = r.u32s(nb), sc = r.f32s(nb);
                a.body = [];
                for (let q = 0; q < nb; q++) {
                    const m = r.u8();
                    a.body.push({ frame: fr[q], time: fr[q] / fps, scale: sc[q], flip: !!(m & 4), interp: INTERPS[m & 3] });
                }
            }
        }
        animations[name] = a;
    }

    // images are optional: files written before them end here
    let images: Record<string, string> | undefined;
    if (r.pos < tableAt) {
        const count = r.uv();
        if (count) images = {};
        for (let i = 0; i < count; i++) {
            const name = r.s(), len = r.uv();
            let bin = "";
            for (let k = 0; k < len; k += 0x8000)
                bin += String.fromCharCode(...r.buf.subarray(r.pos + k, r.pos + Math.min(len, k + 0x8000)));
            r.pos += len;
            images![name] = "data:image/png;base64," + btoa(bin);
        }
    }

    return {
        ...(images ? { images } : {}),
        format: "animation_tool", version: 1,
        units: { angle: "radians", position: "pixels", time: "frames" },
        bones, parts, animations,
        ...(effects.length ? { effects } : {}),
        ...(points.length ? { points } : {}),
        ...(ik.length ? { ik } : {}),
    };
}
