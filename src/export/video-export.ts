/**
 * Video from rendered frames with the browser's MediaRecorder (WebM, and MP4 where the webview can write it).
 * It records in real time: a two second animation takes about two seconds.
 */

export type VideoFormat = { id: string; label: string; mime: string; ext: string };

const CANDIDATES: VideoFormat[] = [
    { id: "mp4", label: "MP4 (H.264)", mime: "video/mp4;codecs=avc1", ext: "mp4" },
    { id: "webm-vp9", label: "WebM (VP9)", mime: "video/webm;codecs=vp9", ext: "webm" },
    { id: "webm-vp8", label: "WebM (VP8)", mime: "video/webm;codecs=vp8", ext: "webm" },
    { id: "webm", label: "WebM", mime: "video/webm", ext: "webm" },
];

/** the formats this webview can actually write */
export function videoFormats(): VideoFormat[] {
    if (typeof MediaRecorder === "undefined") return [];
    return CANDIDATES.filter((f) => MediaRecorder.isTypeSupported(f.mime));
}

export async function recordVideo(
    canvases: HTMLCanvasElement[],
    opts: {
        fps: number;
        format: VideoFormat;
        /** play the animation this many times in a row */
        repeat: number;
    },
    onProgress?: (done: number, total: number) => void,
): Promise<Blob> {
    const first = canvases[0];
    // video codecs want even sizes
    const w = first.width + (first.width % 2);
    const h = first.height + (first.height % 2);
    const view = document.createElement("canvas");
    view.width = w;
    view.height = h;
    const ctx = view.getContext("2d")!;
    const stream = view.captureStream(0);
    const track = stream.getVideoTracks()[0] as MediaStreamTrack & { requestFrame?: () => void };
    if (!track.requestFrame) throw new Error("This webview can't record a canvas.");

    const rec = new MediaRecorder(stream, {
        mimeType: opts.format.mime,
        videoBitsPerSecond: Math.min(40_000_000, Math.max(2_000_000, Math.round(w * h * opts.fps * 0.2))),
    });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const finished = new Promise<void>((res) => (rec.onstop = () => res()));

    const total = canvases.length * Math.max(1, opts.repeat);
    const gap = 1000 / opts.fps;
    rec.start();
    const t0 = performance.now();
    for (let i = 0; i < total; i++) {
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(canvases[i % canvases.length], 0, 0);
        track.requestFrame();
        onProgress?.(i + 1, total);
        // wait until this frame's time is over, measured from the start so errors don't add up
        const wait = t0 + (i + 1) * gap - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    rec.stop();
    await finished;
    stream.getTracks().forEach((t) => t.stop());
    return new Blob(chunks, { type: opts.format.mime.split(";")[0] });
}

/**
 * Like recordVideo, but frames are drawn one at a time by `draw` (a long video never sits in memory).
 * `draw(i)` returns the canvas to show for frame i; it may reuse one canvas.
 */
export async function recordVideoLazy(
    count: number,
    draw: (i: number) => HTMLCanvasElement | Promise<HTMLCanvasElement>,
    opts: { fps: number; format: VideoFormat; repeat: number },
    onProgress?: (done: number, total: number) => void,
): Promise<Blob> {
    const first = await draw(0);
    const w = first.width + (first.width % 2);
    const h = first.height + (first.height % 2);
    const view = document.createElement("canvas");
    view.width = w;
    view.height = h;
    const ctx = view.getContext("2d")!;
    const stream = view.captureStream(0);
    const track = stream.getVideoTracks()[0] as MediaStreamTrack & { requestFrame?: () => void };
    if (!track.requestFrame) throw new Error("This webview can't record a canvas.");
    const rec = new MediaRecorder(stream, {
        mimeType: opts.format.mime,
        videoBitsPerSecond: Math.min(40_000_000, Math.max(2_000_000, Math.round(w * h * opts.fps * 0.2))),
    });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const finished = new Promise<void>((res) => (rec.onstop = () => res()));
    const total = count * Math.max(1, opts.repeat);
    const gap = 1000 / opts.fps;
    rec.start();
    const t0 = performance.now();
    for (let i = 0; i < total; i++) {
        // effects are simulated in order, so a repeat draws the frames again from the start
        const c = i === 0 ? first : await draw(i % count);
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(c, 0, 0);
        track.requestFrame();
        onProgress?.(i + 1, total);
        const wait = t0 + (i + 1) * gap - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    rec.stop();
    await finished;
    stream.getTracks().forEach((t) => t.stop());
    return new Blob(chunks, { type: opts.format.mime.split(";")[0] });
}
