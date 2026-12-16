import { useMemo, useRef, useState } from "react";
import { useObjectsStore } from "../../store/object-store";
import { Bone } from "../../game/game-components/objects/objetcs/Bone";
import { useNlaStore } from "../../store/nla-store";
import { Btn, Field, Num, inputCls } from "./nla-ui";
import type { Sequence } from "../../game/game-components/nla";
import { prepareShot, sequenceGif } from "../../export/nla-render";
import { recordVideoLazy, videoFormats } from "../../export/video-export";
import { saveBlob } from "../../export/image-export";

const st = () => useNlaStore.getState();

/** the selected key of the character / camera rows */
export function NlaKeyPanel({ seq }: { seq: Sequence }) {
    const sel = useNlaStore((s) => s.selectedKey);
    const key =
        sel?.lane === "actor"
            ? seq.actor.find((k) => k.id === sel.id)
            : sel?.lane === "camera"
              ? seq.camera.find((k) => k.id === sel.id)
              : undefined;
    if (!sel || !key) return null;
    const cam = sel.lane === "camera";
    const set = (p: Record<string, unknown>) => st().updateKey(sel.lane, sel.id, p);
    const deg = (r: number) => Math.round(((r * 180) / Math.PI) * 10) / 10;
    return (
        <>
            <div className="text-xs font-semibold">{cam ? "Camera key" : "Character key"}</div>
            <Field label="frame">
                <Num value={key.frame} min={0} onChange={(v) => set({ frame: v })} />
            </Field>
            <Field label="x">
                <Num value={key.x} onChange={(v) => set({ x: v })} />
            </Field>
            <Field label="y">
                <Num value={key.y} onChange={(v) => set({ y: v })} />
            </Field>
            {cam && (
                <Field label="zoom">
                    <Num value={(key as unknown as { zoom: number }).zoom} min={0.05} step={0.1} onChange={(v) => set({ zoom: v })} />
                </Field>
            )}
            {!cam && (
                <>
                    <Field label="size">
                        <Num value={(key as unknown as { scale: number }).scale ?? 1} min={0.05} step={0.1} onChange={(v) => set({ scale: v })} />
                    </Field>
                    <label className="flex items-center gap-1 text-xs cursor-pointer">
                        <input
                            type="checkbox"
                            checked={!!(key as unknown as { flip: boolean }).flip}
                            onChange={(e) => set({ flip: e.target.checked })}
                        />
                        face the other way (flip)
                    </label>
                </>
            )}
            <Field label="turn (deg)">
                <Num value={deg(key.rot)} onChange={(v) => set({ rot: (v * Math.PI) / 180 })} />
            </Field>
            <Field label="to next">
                <select className={inputCls} value={key.interp} onChange={(e) => set({ interp: e.target.value })}>
                    <option value="linear">Linear</option>
                    <option value="smooth">Smooth</option>
                    <option value="step">Hold</option>
                </select>
            </Field>
            <Btn onClick={() => st().removeKey(sel.lane, sel.id)}>delete key</Btn>
            <div className="text-[11px] text-[#878080]">
                Drag the character or camera in the camera view to add keys on the playhead frame. Size and flip show in the shot / video only (not in a baked animation).
            </div>
        </>
    );
}

/** make the camera look at the character or a bone */
export function NlaCamera({ seq }: { seq: Sequence }) {
    const objects = useObjectsStore((s) => s.objects);
    const bones = objects.filter((o): o is Bone => o instanceof Bone && o.alive);
    const f = seq.follow;
    return (
        <>
            <div className="text-xs font-semibold">Camera look-at</div>
            <label className="flex items-center gap-1 text-xs cursor-pointer">
                <input type="checkbox" checked={f.on} onChange={(e) => st().setFollow({ on: e.target.checked })} />
                look at / follow something
            </label>
            <Field label="target">
                <select className={inputCls} value={f.target} onChange={(e) => st().setFollow({ target: e.target.value })}>
                    <option value="">The character (root bone)</option>
                    {bones.map((b) => (
                        <option key={b.id} value={b.id}>
                            {b.name}
                        </option>
                    ))}
                </select>
            </Field>
            <Field label="smooth">
                <Num value={f.smooth} min={0} max={60} onChange={(v) => st().setFollow({ smooth: Math.round(v) })} />
            </Field>
            <Field label="offset x">
                <Num value={f.offX} onChange={(v) => st().setFollow({ offX: v })} />
            </Field>
            <Field label="offset y">
                <Num value={f.offY} onChange={(v) => st().setFollow({ offY: v })} />
            </Field>
            <div className="flex gap-3 text-xs">
                <label className="flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={f.followX} onChange={(e) => st().setFollow({ followX: e.target.checked })} />
                    follow sideways
                </label>
                <label className="flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={f.followY} onChange={(e) => st().setFollow({ followY: e.target.checked })} />
                    follow up/down
                </label>
            </div>
            <div className="text-[11px] text-[#878080] leading-relaxed">
                While this is on, the camera's position comes from the target (the camera keys still control zoom and roll). “Smooth” averages
                the target's last N frames, so the camera lags a little instead of being glued to it. Turn off “follow up/down” for a
                platformer camera. In the camera view, dragging the camera changes the offset.
            </div>
        </>
    );
}

/** background colour and picture layers */
export function NlaBackground({ seq }: { seq: Sequence }) {
    const file = useRef<HTMLInputElement>(null);
    const addFiles = (files: FileList | null) => {
        for (const f of Array.from(files ?? [])) {
            const r = new FileReader();
            r.onload = () => st().addLayer(f.name.replace(/\.[^.]+$/, ""), String(r.result));
            r.readAsDataURL(f);
        }
    };
    return (
        <>
            <div className="text-xs font-semibold">Background</div>
            <Field label="colour">
                <input
                    type="color"
                    value={seq.bg.color}
                    onChange={(e) => st().update(seq.id, { bg: { ...seq.bg, color: e.target.value } })}
                />
            </Field>
            <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => (addFiles(e.target.files), (e.target.value = ""))} />
            <Btn title="Add a picture behind the character" onClick={() => file.current?.click()}>
                + add picture…
            </Btn>
            {[...seq.bg.layers].reverse().map((l) => (
                <div key={l.id} className="border border-[#5a5555] rounded p-1.5 flex flex-col gap-1">
                    <div className="flex items-center gap-1">
                        <span className="text-xs truncate flex-1" title={l.name}>
                            {l.name}
                        </span>
                        <Btn title="Move to the front" onClick={() => st().moveLayer(l.id, 1)}>▲</Btn>
                        <Btn title="Move to the back" onClick={() => st().moveLayer(l.id, -1)}>▼</Btn>
                        <Btn title="Hide / show" active={l.hidden} onClick={() => st().updateLayer(l.id, { hidden: !l.hidden })}>👁</Btn>
                        <Btn title="Remove" onClick={() => st().removeLayer(l.id)}>✕</Btn>
                    </div>
                    <Field label="x">
                        <Num value={l.x} onChange={(v) => st().updateLayer(l.id, { x: v })} />
                    </Field>
                    <Field label="y">
                        <Num value={l.y} onChange={(v) => st().updateLayer(l.id, { y: v })} />
                    </Field>
                    <Field label="scale">
                        <Num value={l.scale} min={0.01} step={0.1} onChange={(v) => st().updateLayer(l.id, { scale: v })} />
                    </Field>
                    <Field label="parallax">
                        <Num value={l.parallax} step={0.1} onChange={(v) => st().updateLayer(l.id, { parallax: v })} />
                    </Field>
                    <label className="flex items-center gap-1 text-xs cursor-pointer">
                        <input type="checkbox" checked={l.tileX} onChange={(e) => st().updateLayer(l.id, { tileX: e.target.checked })} />
                        repeat sideways
                    </label>
                </div>
            ))}
            <div className="text-[11px] text-[#878080] leading-relaxed">
                Pictures are drawn first-to-last, the top of the list in front. Parallax 1 moves with the world, 0.5 is far away (moves half as much),
                0 stays glued to the screen.
            </div>
        </>
    );
}

/** picture size and video / GIF export */
export function NlaOutput({ seq }: { seq: Sequence }) {
    const formats = useMemo(() => videoFormats(), []);
    const [formatId, setFormatId] = useState(formats[0]?.id ?? "");
    const [scale, setScale] = useState(1);
    const [fx, setFx] = useState(true);
    const [repeat, setRepeat] = useState(1);
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState("");
    const base = seq.name.replace(/[^\w.-]+/g, "_") || "sequence";
    const opts = { scale: Math.max(0.1, scale), effects: fx, dropLoopFrame: seq.loop };

    const run = async (kind: "video" | "gif") => {
        setBusy(true);
        setMsg("");
        st().stop();
        try {
            await new Promise((r) => setTimeout(r, 20));
            if (kind === "gif") {
                setMsg("Rendering the GIF…");
                const bytes = await sequenceGif(seq, opts, seq.loop, (d, t) => setMsg(`Rendering… ${Math.round((d / t) * 100)}%`));
                await saveBlob(new Blob([bytes as BlobPart], { type: "image/gif" }), `${base}.gif`);
                setMsg(`Saved ${base}.gif (${(bytes.length / 1024).toFixed(0)} KB)`);
            } else {
                const f = formats.find((x) => x.id === formatId) ?? formats[0];
                if (!f) return setMsg("This webview can't record video. Use the GIF.");
                const shot = await prepareShot(seq, opts);
                const blob = await recordVideoLazy(
                    shot.count,
                    (i) => shot.draw(i),
                    { fps: seq.fps, format: f, repeat },
                    (d, t) => setMsg(`Recording… ${Math.round((d / t) * 100)}%`),
                );
                await saveBlob(blob, `${base}.${f.ext}`);
                setMsg(`Saved ${base}.${f.ext} (${(blob.size / 1024).toFixed(0)} KB)`);
            }
        } catch (e) {
            console.error(e);
            setMsg("Could not export: " + (e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <div className="text-xs font-semibold">Shot size</div>
            <Field label="width">
                <Num value={seq.width} min={16} max={4096} onChange={(v) => st().update(seq.id, { width: Math.round(v) })} />
            </Field>
            <Field label="height">
                <Num value={seq.height} min={16} max={4096} onChange={(v) => st().update(seq.id, { height: Math.round(v) })} />
            </Field>
            <div className="flex gap-1 flex-wrap">
                {[
                    ["16:9", 1280, 720],
                    ["9:16", 720, 1280],
                    ["1:1", 1000, 1000],
                    ["4:3", 1024, 768],
                ].map(([n, w, h]) => (
                    <Btn key={n as string} onClick={() => st().update(seq.id, { width: w as number, height: h as number })}>
                        {n}
                    </Btn>
                ))}
            </div>
            <div className="text-xs font-semibold mt-2">Export the sequence</div>
            <Field label="scale">
                <Num value={scale} min={0.1} max={4} step={0.25} onChange={setScale} />
            </Field>
            <Field label="video">
                <select className={inputCls} value={formatId} onChange={(e) => setFormatId(e.target.value)}>
                    {formats.map((f) => (
                        <option key={f.id} value={f.id}>
                            {f.label}
                        </option>
                    ))}
                </select>
            </Field>
            <Field label="repeat">
                <Num value={repeat} min={1} max={20} onChange={(v) => setRepeat(Math.round(v))} />
            </Field>
            <label className="flex items-center gap-1 text-xs cursor-pointer">
                <input type="checkbox" checked={fx} onChange={(e) => setFx(e.target.checked)} />
                draw effects
            </label>
            <div className="flex gap-1">
                <Btn disabled={busy || !formats.length} onClick={() => run("video")} title="Records the finished shot in real time">
                    {busy ? "working…" : "export video"}
                </Btn>
                <Btn disabled={busy} onClick={() => run("gif")} title="Use a low scale for long shots: every frame is held in memory">
                    export GIF
                </Btn>
            </div>
            {msg && <div className="text-[11px] text-[#ffd54f]">{msg}</div>}
            <div className="text-[11px] text-[#878080] leading-relaxed">
                The video is {Math.round(seq.width * scale)}×{Math.round(seq.height * scale)} at {seq.fps} fps and takes as long as the sequence to record.
            </div>
        </>
    );
}
