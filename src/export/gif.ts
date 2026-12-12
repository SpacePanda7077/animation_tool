/**
 * An animated GIF encoder with no dependencies: one shared palette (median cut) for the whole animation, a
 * transparent colour when asked, and exact timing (GIF only knows hundredths of a second, so delays are spread out).
 */

export type GifOptions = {
    /** frames per second (the average speed is exact, delays alternate between hundredths) */
    fps: number;
    /** keep the transparent pixels transparent (GIF has no half-transparency: > 50% opaque = solid) */
    transparent: boolean;
    /** play forever (otherwise once) */
    loop: boolean;
};

type Box = { colors: number[]; counts: number[] };

/** median cut over a 5-bit-per-channel histogram: returns up to `max` RGB colours */
function buildPalette(hist: Map<number, number>, max: number): number[][] {
    const colors = [...hist.keys()];
    const counts = colors.map((k) => hist.get(k)!);
    if (colors.length <= max)
        return colors.map((k) => [((k >> 10) & 31) << 3 | 4, ((k >> 5) & 31) << 3 | 4, (k & 31) << 3 | 4]);
    const boxes: Box[] = [{ colors, counts }];
    const spread = (b: Box) => {
        const lo = [31, 31, 31];
        const hi = [0, 0, 0];
        for (const k of b.colors) {
            const c = [(k >> 10) & 31, (k >> 5) & 31, k & 31];
            for (let i = 0; i < 3; i++) {
                lo[i] = Math.min(lo[i], c[i]);
                hi[i] = Math.max(hi[i], c[i]);
            }
        }
        const r = hi.map((h, i) => h - lo[i]);
        const axis = r[0] >= r[1] && r[0] >= r[2] ? 0 : r[1] >= r[2] ? 1 : 2;
        return { axis, range: r[axis] };
    };
    while (boxes.length < max) {
        // split the box that has the most pixels and can still be split
        let bi = -1;
        let best = 0;
        boxes.forEach((b, i) => {
            if (b.colors.length < 2) return;
            const w = b.counts.reduce((a, c) => a + c, 0) * (1 + spread(b).range);
            if (w > best) {
                best = w;
                bi = i;
            }
        });
        if (bi < 0) break;
        const b = boxes[bi];
        const { axis } = spread(b);
        const shift = [10, 5, 0][axis];
        const order = b.colors.map((_, i) => i).sort(
            (x, y) => ((b.colors[x] >> shift) & 31) - ((b.colors[y] >> shift) & 31),
        );
        const total = b.counts.reduce((a, c) => a + c, 0);
        let acc = 0;
        let cut = 1;
        for (let i = 0; i < order.length - 1; i++) {
            acc += b.counts[order[i]];
            cut = i + 1;
            if (acc >= total / 2) break;
        }
        const a: Box = { colors: [], counts: [] };
        const c: Box = { colors: [], counts: [] };
        order.forEach((idx, i) => {
            const dst = i < cut ? a : c;
            dst.colors.push(b.colors[idx]);
            dst.counts.push(b.counts[idx]);
        });
        boxes.splice(bi, 1, a, c);
    }
    return boxes.map((b) => {
        let r = 0;
        let g = 0;
        let bl = 0;
        let n = 0;
        b.colors.forEach((k, i) => {
            const w = b.counts[i];
            r += (((k >> 10) & 31) << 3 | 4) * w;
            g += (((k >> 5) & 31) << 3 | 4) * w;
            bl += ((k & 31) << 3 | 4) * w;
            n += w;
        });
        return [Math.round(r / n), Math.round(g / n), Math.round(bl / n)];
    });
}

class Bytes {
    data: number[] = [];
    u8(v: number) {
        this.data.push(v & 255);
    }
    u16(v: number) {
        this.data.push(v & 255, (v >> 8) & 255);
    }
    str(s: string) {
        for (let i = 0; i < s.length; i++) this.data.push(s.charCodeAt(i));
    }
    block(bytes: number[]) {
        for (let i = 0; i < bytes.length; i += 255) {
            const part = bytes.slice(i, i + 255);
            this.data.push(part.length, ...part);
        }
        this.data.push(0);
    }
}

/** GIF's variable-width LZW */
function lzw(indices: Uint8Array, minCode: number): number[] {
    const out: number[] = [];
    let cur = 0;
    let bits = 0;
    const emit = (code: number, size: number) => {
        cur |= code << bits;
        bits += size;
        while (bits >= 8) {
            out.push(cur & 255);
            cur >>>= 8;
            bits -= 8;
        }
    };
    const clear = 1 << minCode;
    const eoi = clear + 1;
    let size = minCode + 1;
    let next = eoi + 1;
    let table = new Map<number, number>();
    emit(clear, size);
    let code = indices[0];
    for (let i = 1; i < indices.length; i++) {
        const k = indices[i];
        const key = (code << 8) | k;
        const hit = table.get(key);
        if (hit !== undefined) {
            code = hit;
            continue;
        }
        emit(code, size);
        if (next === 4096) {
            emit(clear, size);
            next = eoi + 1;
            size = minCode + 1;
            table = new Map();
        } else {
            if (next >= 1 << size) size++;
            table.set(key, next++);
        }
        code = k;
    }
    emit(code, size);
    emit(eoi, size);
    if (bits > 0) out.push(cur & 255);
    return out;
}

export function encodeGif(
    canvases: HTMLCanvasElement[],
    opts: GifOptions,
    onProgress?: (done: number, total: number) => void,
): Uint8Array {
    const w = canvases[0].width;
    const h = canvases[0].height;
    const pixels = canvases.map((c) => c.getContext("2d")!.getImageData(0, 0, w, h).data);

    // one palette for everything: a histogram of (a sample of) all the opaque pixels
    const hist = new Map<number, number>();
    let hasClear = false;
    const stride = Math.max(1, Math.floor((w * h * canvases.length) / 400000));
    for (const px of pixels) {
        for (let i = 0; i < w * h; i += stride) {
            if (px[i * 4 + 3] < 128) {
                hasClear = true;
                continue;
            }
            const k = ((px[i * 4] >> 3) << 10) | ((px[i * 4 + 1] >> 3) << 5) | (px[i * 4 + 2] >> 3);
            hist.set(k, (hist.get(k) ?? 0) + 1);
        }
    }
    // transparent pixels outside the sample still need to be noticed
    if (opts.transparent && !hasClear)
        for (const px of pixels) {
            for (let i = 0; i < w * h; i++)
                if (px[i * 4 + 3] < 128) {
                    hasClear = true;
                    break;
                }
            if (hasClear) break;
        }
    const useClear = opts.transparent && hasClear;
    const colors = buildPalette(hist, useClear ? 255 : 256);
    if (colors.length === 0) colors.push([0, 0, 0]);
    // index 0 = transparent when used
    const palette = useClear ? [[0, 0, 0], ...colors] : colors;
    let bitsPerColor = 1;
    while (1 << bitsPerColor < palette.length) bitsPerColor++;
    const tableSize = 1 << bitsPerColor;
    const base = useClear ? 1 : 0;

    // nearest palette colour, remembered per 15-bit colour
    const memo = new Int16Array(32768).fill(-1);
    const nearest = (r: number, g: number, b: number) => {
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        const m = memo[key];
        if (m >= 0) return m;
        const cr = ((key >> 10) & 31) << 3 | 4;
        const cg = ((key >> 5) & 31) << 3 | 4;
        const cb = (key & 31) << 3 | 4;
        let best = 0;
        let bd = Infinity;
        for (let i = 0; i < colors.length; i++) {
            const d =
                (colors[i][0] - cr) ** 2 + (colors[i][1] - cg) ** 2 + (colors[i][2] - cb) ** 2;
            if (d < bd) {
                bd = d;
                best = i;
            }
        }
        memo[key] = best + base;
        return best + base;
    };

    const out = new Bytes();
    out.str("GIF89a");
    out.u16(w);
    out.u16(h);
    out.u8(0x80 | ((bitsPerColor - 1) << 4) | (bitsPerColor - 1)); // global colour table
    out.u8(0);
    out.u8(0);
    for (let i = 0; i < tableSize; i++) {
        const c = palette[i] ?? [0, 0, 0];
        out.u8(c[0]);
        out.u8(c[1]);
        out.u8(c[2]);
    }
    if (opts.loop) {
        // Netscape extension: loop forever
        out.u8(0x21);
        out.u8(0xff);
        out.u8(11);
        out.str("NETSCAPE2.0");
        out.u8(3);
        out.u8(1);
        out.u16(0);
        out.u8(0);
    }

    const minCode = Math.max(2, bitsPerColor);
    pixels.forEach((px, f) => {
        // exact timing: the delay of a frame is the difference of the rounded times
        const delay =
            Math.round(((f + 1) * 100) / opts.fps) - Math.round((f * 100) / opts.fps);
        out.u8(0x21);
        out.u8(0xf9);
        out.u8(4);
        out.u8((useClear ? 2 << 2 : 1 << 2) | (useClear ? 1 : 0)); // dispose / transparent flag
        out.u16(Math.max(1, delay));
        out.u8(0);
        out.u8(0);
        out.u8(0x2c);
        out.u16(0);
        out.u16(0);
        out.u16(w);
        out.u16(h);
        out.u8(0);
        const idx = new Uint8Array(w * h);
        for (let i = 0; i < w * h; i++) {
            idx[i] =
                useClear && px[i * 4 + 3] < 128
                    ? 0
                    : nearest(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
        }
        out.u8(minCode);
        out.block(lzw(idx, minCode));
        onProgress?.(f + 1, pixels.length);
    });
    out.u8(0x3b);
    return Uint8Array.from(out.data);
}
