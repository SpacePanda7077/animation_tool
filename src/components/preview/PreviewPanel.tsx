import { useEffect, useRef, useState } from "react";
import { EventBus } from "../../game/EventBus";
import { useObjectsStore } from "../../store/object-store";
import { useViewStore } from "../../store/view-store";
import {
    animation,
    sample,
    useAnimationStore,
} from "../../game/game-components/animation";
import { drawPreview, previewScene } from "../../game/game-components/preview";
import type { Bone } from "../../game/game-components/objects/objetcs/Bone";
import { Rect } from "../../game/game-components/objects/objetcs/Rect";

/**
 * The right half of the split view: the pose, live, while you edit on the left.
 * In pose mode it follows the timeline. In setup mode (no timeline) it has its own play button and slider.
 */
export default function PreviewPanel() {
    const split = useViewStore((s) => s.split);
    return split ? <Preview /> : null;
}

function Preview() {
    const mode = useObjectsStore((s) => s.mode);
    const posing = mode === "pose";
    const { end, fps, loop, playing, frame, tracks, currentName, animations } =
        useAnimationStore();
    const panel = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    /** setup mode: the preview's own playhead */
    const [own, setOwn] = useState({ frame: 0, playing: false });
    const ownRef = useRef(own);
    ownRef.current = own;
    const [showBones, setShowBones] = useState(true);
    const bonesRef = useRef(showBones);
    bonesRef.current = showBones;
    /** zoom and pan on top of "fit everything" */
    const view = useRef({ zoom: 1, x: 0, y: 0 });
    const fit = useRef<{ x: number; y: number; scale: number } | null>(null);

    // the editor slides left, so what you were looking at is not hidden under the preview
    useEffect(() => {
        const width = panel.current?.offsetWidth ?? 0;
        EventBus.emit("split-shift", width / 2);
        return () => {
            EventBus.emit("split-shift", -width / 2);
        };
    }, []);

    // setup mode playback
    useEffect(() => {
        if (posing || !own.playing) return;
        let raf = 0;
        let last = performance.now();
        const tick = (now: number) => {
            const step = ((now - last) / 1000) * fps;
            last = now;
            setOwn((o) => {
                let f = o.frame + step;
                if (f >= end) {
                    if (!loop) return { frame: end, playing: false };
                    f = end > 0 ? f % end : 0;
                }
                return { ...o, frame: f };
            });
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [posing, own.playing, fps, end, loop]);

    // draw every frame: anything in the editor may have changed
    useEffect(() => {
        let raf = 0;
        const draw = () => {
            raf = requestAnimationFrame(draw);
            const el = canvas.current;
            const ctx = el?.getContext("2d");
            if (!el || !ctx) return;
            const dpr = window.devicePixelRatio || 1;
            const w = el.clientWidth;
            const h = el.clientHeight;
            if (!w || !h) return;
            if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
                el.width = Math.round(w * dpr);
                el.height = Math.round(h * dpr);
            }

            const objects = useObjectsStore.getState().objects;
            const inPose = useObjectsStore.getState().mode === "pose";
            const anim = useAnimationStore.getState();
            const pose = (b: Bone) => {
                // pose mode: the bones already hold what you see. setup: read the keys at the preview's frame
                const key =
                    !inPose && anim.tracks[b.id]
                        ? sample(anim.tracks[b.id], ownRef.current.frame)
                        : null;
                return key ?? { rot: b.poseRel, x: b.poseX, y: b.poseY };
            };
            const scene = previewScene(objects, pose);

            if (!fit.current) {
                const xs: number[] = [];
                const ys: number[] = [];
                const add = (x: number, y: number) => {
                    xs.push(x);
                    ys.push(y);
                };
                for (const p of scene.parts)
                    if (p.kind === "mesh") p.points.forEach((q) => add(q.x, q.y));
                    else {
                        const r = Math.hypot(p.width, p.height) / 2;
                        add(p.x - r, p.y - r);
                        add(p.x + r, p.y + r);
                    }
                for (const b of scene.bones) {
                    add(b.x, b.y);
                    add(b.tipX, b.tipY);
                }
                if (xs.length) {
                    const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
                    const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
                    fit.current = {
                        x: (x0 + x1) / 2,
                        y: (y0 + y1) / 2,
                        // some room to bend
                        scale: Math.min(
                            w / ((x1 - x0) * 1.4 + 1),
                            h / ((y1 - y0) * 1.4 + 1),
                            3,
                        ),
                    };
                }
            }
            const f = fit.current ?? { x: 0, y: 0, scale: 1 };
            const v = view.current;
            const scale = f.scale * v.zoom;

            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.fillStyle = "#393939";
            ctx.fillRect(0, 0, el.width, el.height);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.translate(w / 2 + v.x, h / 2 + v.y);
            ctx.scale(scale, scale);
            ctx.translate(-f.x, -f.y);

            const sceneOf = objects.find((o) => o instanceof Rect)?.scene;
            drawPreview(
                ctx,
                scene.parts,
                (key) =>
                    (sceneOf?.textures
                        .get(key)
                        .getSourceImage() as HTMLImageElement) ?? null,
                0.6 / scale,
            );
            if (bonesRef.current) {
                ctx.lineCap = "round";
                for (const b of scene.bones) {
                    ctx.strokeStyle = "rgba(255,255,255,0.55)";
                    ctx.lineWidth = 3 / scale;
                    ctx.beginPath();
                    ctx.moveTo(b.x, b.y);
                    ctx.lineTo(b.tipX, b.tipY);
                    ctx.stroke();
                    ctx.fillStyle = "#fff000";
                    ctx.beginPath();
                    ctx.arc(b.x, b.y, 2.5 / scale, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
        };
        raf = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(raf);
    }, []);

    // wheel = zoom (non-passive, so the page doesn't scroll), drag = pan
    useEffect(() => {
        const el = canvas.current;
        if (!el) return;
        const wheel = (e: WheelEvent) => {
            e.preventDefault();
            const v = view.current;
            const next = Math.max(
                0.1,
                Math.min(20, v.zoom * (e.deltaY > 0 ? 0.9 : 1.1)),
            );
            const box = el.getBoundingClientRect();
            const mx = e.clientX - box.left - box.width / 2;
            const my = e.clientY - box.top - box.height / 2;
            v.x = mx - (mx - v.x) * (next / v.zoom);
            v.y = my - (my - v.y) * (next / v.zoom);
            v.zoom = next;
        };
        el.addEventListener("wheel", wheel, { passive: false });
        return () => el.removeEventListener("wheel", wheel);
    }, []);

    const pan = (e: React.PointerEvent<HTMLCanvasElement>) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        e.preventDefault();
    };
    const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        view.current.x += e.movementX;
        view.current.y += e.movementY;
    };

    const isPlaying = posing ? playing : own.playing;
    const shown = Math.round(posing ? frame : own.frame);
    const nothing = Object.keys(tracks).length === 0;
    const button =
        "text-xs rounded bg-[#4c4747] hover:bg-[#5d5757] text-white px-2 py-1";

    return (
        <div
            ref={panel}
            className="absolute z-10 top-2 flex flex-col rounded-lg border-2 border-[#ffd54f] bg-[#2e2c2c] overflow-hidden"
            style={{
                right: "calc(20vw + 0.5rem)",
                width: "calc((80vw - 9.5rem) / 2)",
                bottom: posing ? 266 : 8,
            }}
        >
            <div className="flex items-center gap-2 px-2 py-1.5 border-b border-[#5a5555] text-xs text-white">
                <span className="font-semibold flex-1">Pose preview</span>
                <label className="flex items-center gap-1 text-[#b5b0b0]">
                    <input
                        type="checkbox"
                        checked={showBones}
                        onChange={(e) => setShowBones(e.target.checked)}
                    />
                    bones
                </label>
                <button
                    className={button}
                    onClick={() => {
                        fit.current = null;
                        view.current = { zoom: 1, x: 0, y: 0 };
                    }}
                >
                    Fit
                </button>
                <button
                    className={button}
                    onClick={() => useViewStore.getState().toggleSplit()}
                >
                    ✕
                </button>
            </div>
            <canvas
                ref={canvas}
                className="flex-1 min-h-0 w-full cursor-grab touch-none"
                onPointerDown={pan}
                onPointerMove={move}
            />
            <div className="flex items-center gap-2 px-2 py-1.5 border-t border-[#5a5555] text-xs text-white">
                <button
                    className={button}
                    onClick={() => {
                        if (posing) animation.toggle();
                        else
                            setOwn((o) => ({
                                frame: o.frame >= end ? 0 : o.frame,
                                playing: !o.playing,
                            }));
                    }}
                >
                    {isPlaying ? "⏸" : "▶"}
                </button>
                <select
                    value={currentName}
                    onChange={(e) => animation.switchTo(e.target.value)}
                    onKeyDown={(e) => e.stopPropagation()}
                    className="bg-[#1f1d1d] rounded px-1 py-1 border border-[#5a5555] max-w-[110px]"
                >
                    {Object.keys(animations).map((n) => (
                        <option key={n} value={n}>
                            {n}
                        </option>
                    ))}
                </select>
                <input
                    type="range"
                    min={0}
                    max={end}
                    value={shown}
                    onKeyDown={(e) => e.stopPropagation()}
                    onChange={(e) => {
                        const f = Number(e.target.value);
                        if (posing) {
                            animation.stop();
                            animation.setFrame(f);
                        } else setOwn({ frame: f, playing: false });
                    }}
                    className="flex-1 min-w-0"
                />
                <span className="w-8 text-right text-[#b5b0b0]">{shown}</span>
            </div>
            {nothing && (
                <div className="px-2 pb-1 text-[11px] text-[#878080]">
                    No keys in this animation yet: this shows the last pose you
                    made in pose mode.
                </div>
            )}
        </div>
    );
}
