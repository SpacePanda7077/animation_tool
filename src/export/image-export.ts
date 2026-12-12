import { isDesktop } from "../platform/desktop";
import type { RenderedFrames } from "./render-frames";

const blobOf = (c: HTMLCanvasElement) =>
    new Promise<Blob>((res, rej) =>
        c.toBlob((b) => (b ? res(b) : rej(new Error("no image"))), "image/png"),
    );

export type SheetLayout = { columns: number; width: number; height: number };

export function sheetLayout(r: RenderedFrames, columns: number): SheetLayout {
    const cols = Math.max(1, Math.min(r.canvases.length, Math.round(columns)));
    const rows = Math.ceil(r.canvases.length / cols);
    return { columns: cols, width: cols * r.width, height: rows * r.height };
}

/** all frames in a grid + an atlas in Phaser's JSON-hash format (with an extra "animations" block most loaders ignore) */
export async function buildSheet(
    r: RenderedFrames,
    name: string,
    columns: number,
) {
    const lay = sheetLayout(r, columns);
    const sheet = document.createElement("canvas");
    sheet.width = lay.width;
    sheet.height = lay.height;
    const ctx = sheet.getContext("2d")!;
    const frames: Record<string, unknown> = {};
    const names: string[] = [];
    r.canvases.forEach((c, i) => {
        const x = (i % lay.columns) * r.width;
        const y = Math.floor(i / lay.columns) * r.height;
        ctx.drawImage(c, x, y);
        const key = `${name}_${String(r.frames[i]).padStart(4, "0")}`;
        names.push(key);
        frames[key] = {
            frame: { x, y, w: r.width, h: r.height },
            rotated: false,
            trimmed: false,
            spriteSourceSize: { x: 0, y: 0, w: r.width, h: r.height },
            sourceSize: { w: r.width, h: r.height },
        };
    });
    const atlas = {
        frames,
        animations: { [name]: { fps: r.fps, loop: r.loop, frames: names } },
        meta: {
            app: "Skeletor",
            image: `${name}.png`,
            format: "RGBA8888",
            size: { w: lay.width, h: lay.height },
            scale: "1",
        },
    };
    return { png: await blobOf(sheet), json: JSON.stringify(atlas, null, 2), layout: lay };
}

// ---------- a tiny zip writer (no compression: PNGs are compressed already) ----------

const table = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();
const crc32 = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = table[(c ^ b[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
};

export function zip(files: { name: string; data: Uint8Array }[]): Blob {
    const parts: BlobPart[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    const enc = new TextEncoder();
    for (const f of files) {
        const name = enc.encode(f.name);
        const crc = crc32(f.data);
        const head = new DataView(new ArrayBuffer(30));
        head.setUint32(0, 0x04034b50, true);
        head.setUint16(4, 20, true);
        head.setUint16(6, 0x0800, true); // utf-8 names
        head.setUint32(14, crc, true);
        head.setUint32(18, f.data.length, true);
        head.setUint32(22, f.data.length, true);
        head.setUint16(26, name.length, true);
        parts.push(head.buffer, name, f.data as BlobPart);
        const c = new DataView(new ArrayBuffer(46));
        c.setUint32(0, 0x02014b50, true);
        c.setUint16(4, 20, true);
        c.setUint16(6, 20, true);
        c.setUint16(8, 0x0800, true);
        c.setUint32(16, crc, true);
        c.setUint32(20, f.data.length, true);
        c.setUint32(24, f.data.length, true);
        c.setUint16(28, name.length, true);
        c.setUint32(42, offset, true);
        central.push(new Uint8Array(c.buffer), name);
        offset += 30 + name.length + f.data.length;
    }
    const size = central.reduce((t, c) => t + c.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, size, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...(central as BlobPart[]), end.buffer], { type: "application/zip" });
}

export async function buildSequence(r: RenderedFrames, name: string) {
    const files = await Promise.all(
        r.canvases.map(async (c, i) => ({
            name: `${name}_${String(r.frames[i]).padStart(4, "0")}.png`,
            data: new Uint8Array(await (await blobOf(c)).arrayBuffer()),
        })),
    );
    return zip(files);
}

/** save a file: native dialog in the desktop app, a download in the browser */
export async function saveBlob(blob: Blob, fileName: string) {
    if (isDesktop()) {
        try {
            const { desktopSaveBytes } = await import("../platform/desktop");
            await desktopSaveBytes(new Uint8Array(await blob.arrayBuffer()), fileName);
        } catch (e) {
            console.error("[export] could not save the file", e);
        }
        return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
