import { useEffect, useMemo, useRef, useState } from "react";
import { useAnimationStore } from "../../game/game-components/animation";
import {
    frameList,
    hasEffects,
    measure,
    renderFrames,
    type RenderOptions,
} from "../../export/render-frames";
import { encodeGif } from "../../export/gif";
import { recordVideo, videoFormats } from "../../export/video-export";
import {
    buildSequence,
    buildSheet,
    saveBlob,
    sheetLayout,
} from "../../export/image-export";

const field =
    "bg-[#1f1d1d] text-white rounded px-1.5 py-1 border border-[#5a5555] w-20 text-xs";

/** Sprite sheet (+ atlas) and PNG sequence, drawn with the same renderer as the pose view. */
export default function ImageExport() {
    const currentName = useAnimationStore((s) => s.currentName);
    const animations = useAnimationStore((s) => s.animations);
    const [animation, setAnimation] = useState(currentName);
    const [kind, setKind] = useState<"sheet" | "sequence" | "gif" | "video">(
        "sheet",
    );
    const formats = useMemo(() => videoFormats(), []);
    const [formatId, setFormatId] = useState(formats[0]?.id ?? "");
    const [repeat, setRepeat] = useState(1);
    const [gifLoop, setGifLoop] = useState(true);
    const [step, setStep] = useState(1);
    const [scale, setScale] = useState(1);
    const [padding, setPadding] = useState(2);
    const [columns, setColumns] = useState(8);
    const [solid, setSolid] = useState(false);
    const [color, setColor] = useState("#393939");
    const [dropLoop, setDropLoop] = useState(true);
    const [fxOn, setFxOn] = useState(true);
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState("");
    const view = useRef<HTMLCanvasElement>(null);

    const names = Object.keys(animations);
    const opts: RenderOptions = {
        animation: names.includes(animation) ? animation : currentName,
        step,
        scale: Math.max(0.05, scale),
        padding: Math.max(0, padding),
        // a video can't be transparent: it always gets the background colour
        background: solid || kind === "video" ? color : null,
        dropLoopFrame: dropLoop,
        effects: fxOn && hasEffects(names.includes(animation) ? animation : currentName),
    };
    const key = JSON.stringify(opts);
    const count = useMemo(() => frameList(opts).length, [key]); // eslint-disable-line
    const size = useMemo(() => measure(opts), [key]); // eslint-disable-line
    const lay = size
        ? sheetLayout(
              { canvases: new Array(count), width: size.width, height: size.height } as never,
              columns,
          )
        : null;
    const tooBig = !!lay && (lay.width > 8192 || lay.height > 8192);

    // a preview of the first image
    useEffect(() => {
        const c = view.current;
        const ctx = c?.getContext("2d");
        if (!c || !ctx || !size) return;
        const r = renderFrames({ ...opts, step: 1000000 }); // just the first frame
        ctx.clearRect(0, 0, c.width, c.height);
        if (!r) return;
        const k = Math.min(c.width / r.width, c.height / r.height, 1);
        const w = r.width * k;
        const h = r.height * k;
        ctx.fillStyle = "#393939";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(r.canvases[0], (c.width - w) / 2, (c.height - h) / 2, w, h);
    }, [key]); // eslint-disable-line

    const run = async () => {
        setBusy(true);
        setMsg("");
        try {
            // let the button show "working" before the heavy part
            await new Promise((r) => setTimeout(r, 20));
            const r = renderFrames(opts);
            if (!r) return setMsg("Nothing to draw.");
            const base = opts.animation.replace(/[^\w.-]+/g, "_") || "animation";
            if (kind === "gif") {
                setMsg("Encoding the GIF…");
                await new Promise((res) => setTimeout(res, 20));
                const bytes = encodeGif(r.canvases, {
                    fps: r.fps,
                    transparent: !solid,
                    loop: gifLoop,
                });
                await saveBlob(new Blob([bytes as BlobPart], { type: "image/gif" }), `${base}.gif`);
                setMsg(`Saved ${base}.gif (${(bytes.length / 1024).toFixed(0)} KB)`);
            } else if (kind === "video") {
                const f = formats.find((x) => x.id === formatId) ?? formats[0];
                if (!f) return setMsg("This webview can't record video. Use the GIF or the PNG sequence.");
                const blob = await recordVideo(
                    r.canvases,
                    { fps: r.fps, format: f, repeat },
                    (d, t) => setMsg(`Recording… ${Math.round((d / t) * 100)}%`),
                );
                await saveBlob(blob, `${base}.${f.ext}`);
                setMsg(`Saved ${base}.${f.ext} (${(blob.size / 1024).toFixed(0)} KB)`);
            } else if (kind === "sheet") {
                const out = await buildSheet(r, base, columns);
                await saveBlob(out.png, `${base}.png`);
                await saveBlob(new Blob([out.json], { type: "application/json" }), `${base}.json`);
                setMsg(`Saved ${base}.png and ${base}.json`);
            } else {
                await saveBlob(await buildSequence(r, base), `${base}_frames.zip`);
                setMsg(`Saved ${base}_frames.zip (${r.canvases.length} images)`);
            }
        } catch (e) {
            console.error(e);
            setMsg("Could not export: " + (e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const num = (v: number, set: (n: number) => void, min = 0) => (
        <input
            className={field}
            value={v}
            inputMode="decimal"
            onChange={(e) => {
                const n = parseFloat(e.target.value);
                set(Number.isFinite(n) ? Math.max(min, n) : min);
            }}
        />
    );

    return (
        <div className="flex flex-col gap-3 text-xs text-[#b5b0b0]">
            <div className="flex gap-3">
                <canvas
                    ref={view}
                    width={160}
                    height={160}
                    className="rounded border border-[#5a5555] shrink-0"
                />
                <div className="flex flex-col gap-1.5 flex-1">
                    <label className="flex items-center gap-2">
                        Animation
                        <select
                            value={opts.animation}
                            onChange={(e) => setAnimation(e.target.value)}
                            className={field + " w-auto"}
                        >
                            {names.map((n) => (
                                <option key={n}>{n}</option>
                            ))}
                        </select>
                    </label>
                    <div className="flex gap-x-3 gap-y-1 flex-wrap">
                        <label className="flex items-center gap-2">
                            <input type="radio" checked={kind === "sheet"} onChange={() => setKind("sheet")} />
                            Sprite sheet + atlas
                        </label>
                        <label className="flex items-center gap-2">
                            <input type="radio" checked={kind === "sequence"} onChange={() => setKind("sequence")} />
                            PNG sequence (.zip)
                        </label>
                        <label className="flex items-center gap-2">
                            <input type="radio" checked={kind === "gif"} onChange={() => setKind("gif")} />
                            Animated GIF
                        </label>
                        <label className="flex items-center gap-2">
                            <input type="radio" checked={kind === "video"} onChange={() => setKind("video")} />
                            Video
                        </label>
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 items-center">
                        <span>Every Nth frame</span>
                        {num(step, (n) => setStep(Math.round(n)), 1)}
                        <span>Scale</span>
                        {num(scale, setScale, 0.05)}
                        <span>Padding (px)</span>
                        {num(padding, (n) => setPadding(Math.round(n)))}
                        {kind === "sheet" && (
                            <>
                                <span>Columns</span>
                                {num(columns, (n) => setColumns(Math.round(n)), 1)}
                            </>
                        )}
                        {kind === "gif" && (
                            <>
                                <span>Loop forever</span>
                                <input type="checkbox" checked={gifLoop} onChange={(e) => setGifLoop(e.target.checked)} />
                            </>
                        )}
                        {kind === "video" && (
                            <>
                                <span>Format</span>
                                {formats.length ? (
                                    <select value={formatId} onChange={(e) => setFormatId(e.target.value)} className={field + " w-auto"}>
                                        {formats.map((f) => (
                                            <option key={f.id} value={f.id}>
                                                {f.label}
                                            </option>
                                        ))}
                                    </select>
                                ) : (
                                    <span className="text-[#ffd54f]">not supported here</span>
                                )}
                                <span>Play it N times</span>
                                {num(repeat, (n) => setRepeat(Math.round(n)), 1)}
                            </>
                        )}
                    </div>
                </div>
            </div>
            <div className="flex items-center gap-4">
                <label className="flex items-center gap-2">
                    <input type="checkbox" checked={solid} onChange={(e) => setSolid(e.target.checked)} />
                    {kind === "video" ? "Background (a video can't be transparent)" : "Solid background"}
                </label>
                {(solid || kind === "video") && (
                    <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="w-8 h-6 bg-transparent p-0 border-0" />
                )}
                <label className="flex items-center gap-2" title="In a loop the last frame is the first one again">
                    <input type="checkbox" checked={dropLoop} onChange={(e) => setDropLoop(e.target.checked)} />
                    Skip the repeated loop frame
                </label>
            </div>
            <label
                className="flex items-center gap-2"
                title="Particles and trails started by the animation's effect clips are drawn into the images"
            >
                <input
                    type="checkbox"
                    checked={fxOn}
                    disabled={!hasEffects(opts.animation)}
                    onChange={(e) => setFxOn(e.target.checked)}
                />
                Include effects
                {!hasEffects(opts.animation) && (
                    <span className="text-[#878080]">(this animation has no effect clips)</span>
                )}
            </label>
            <div>
                {size ? (
                    <>
                        {count} images of {size.width}×{size.height}px
                        {kind === "sheet" && lay && <> → sheet {lay.width}×{lay.height}px</>}
                    </>
                ) : (
                    "Nothing to draw yet."
                )}
            </div>
            {tooBig && (
                <div className="text-[#ffd54f]">
                    This sheet is very large (many engines limit textures to 4096 or 8192 px). Use fewer frames, a smaller scale, or the PNG sequence.
                </div>
            )}
            <div className="text-[11px] text-[#878080]">
                Every image has the same size and the same origin, so frames line up. Keys are played back as in the editor; an IK
                only shows through the bone keys you made.
            </div>
            <div className="flex items-center justify-end gap-3">
                {msg && <span className="text-[#ffd54f]">{msg}</span>}
                <button
                    disabled={busy || !size}
                    onClick={run}
                    className="px-3 py-1 rounded bg-[#ffd54f] text-black text-sm cursor-pointer hover:brightness-110 disabled:opacity-40"
                >
                    {busy
                        ? "Working…"
                        : kind === "sheet"
                          ? "Save sprite sheet"
                          : kind === "gif"
                            ? "Save GIF"
                            : kind === "video"
                              ? "Record video"
                              : "Save PNG sequence"}
                </button>
            </div>
        </div>
    );
}
