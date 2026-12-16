import { fxPlayer } from "../../effects/player";
import { drawEffect } from "../../effects/effect";
import { useEffect, useRef, useState } from "react";
import { EventBus } from "../../game/EventBus";
import { useObjectsStore } from "../../store/object-store";
import { useViewStore } from "../../store/view-store";
import { animation, lookAt, useAnimationStore } from "../../game/game-components/animation";
import {
    drawPreview,
    pickBone,
    poseOffsetFor,
    previewScene,
    type PreviewBone,
} from "../../game/game-components/preview";
import { Bone } from "../../game/game-components/objects/objetcs/Bone";
import { clamp, useLayoutStore } from "../../store/layout-store";
import Resizer from "../Resizer";
import { Rect } from "../../game/game-components/objects/objetcs/Rect";

/**
 * The right half of the split view: POSE. The editor on the left is always in setup while this is open.
 * Drag a bone here to pose it; the timeline below animates this side (I keys the selected bones).
 * Pose values don't show in setup, so posing here never disturbs what you edit on the left.
 */
export default function PreviewPanel() {
    const split = useViewStore((s) => s.split);
    return split ? <Preview /> : null;
}

type Drag =
    | { kind: "pan" }
    | { kind: "rotate"; bone: Bone; last: number }
    | { kind: "move"; bone: Bone; dx: number; dy: number };

const readPose = (b: Bone) => ({ rot: b.poseRel, x: b.poseX, y: b.poseY });
/** the keyed look of a part at the playhead (stretch, picture swap, opacity, flash) */
const readLook = (r: Rect) => {
    const st = useAnimationStore.getState();
    const keys = st.tracks[r.id];
    return keys?.length ? lookAt(keys, st.frame) : null;
};

function Preview() {
    const mode = useObjectsStore((s) => s.mode);
    const layout = useLayoutStore();
    const { inspectorW, previewW, previewTop, timelineH } = layout;
    const collapsed = useViewStore((s) => s.timelineCollapsed);
    const panel = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const [showBones, setShowBones] = useState(true);
    const bonesRef = useRef(showBones);
    bonesRef.current = showBones;
    /** zoom and pan on top of "fit everything" */
    const view = useRef({ zoom: 1, x: 0, y: 0 });
    const fit = useRef<{ x: number; y: number; scale: number } | null>(null);
    /** what was drawn last, to find bones under the mouse */
    const drawn = useRef<Map<Bone, PreviewBone>>(new Map());
    const drag = useRef<Drag | null>(null);

    // the left side stays in setup (undo can bring pose mode back)
    useEffect(() => {
        if (mode === "pose") useObjectsStore.getState().setMode("setup");
    }, [mode]);

    // take the pose of the playhead when opening, stop playing when closing
    useEffect(() => {
        useObjectsStore.getState().setMode("setup");
        animation.apply();
        return () => animation.stop();
    }, []);

    // the editor slides left, so what you were looking at is not hidden under the preview
    useEffect(() => {
        const width = panel.current?.offsetWidth ?? 0;
        EventBus.emit("split-shift", width / 2);
        return () => {
            EventBus.emit("split-shift", -width / 2);
        };
    }, []);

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
            const scene = previewScene(objects, readPose, readLook);
            drawn.current = scene.posed;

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
            // effect clips of the animation, at the playhead
            for (const p of fxPlayer.at(useAnimationStore.getState().frame))
                drawEffect(ctx, p.sim, p.origin, p.tint);
            if (bonesRef.current) {
                ctx.lineCap = "round";
                for (const [bone, b] of scene.posed) {
                    if (bone.hidden) continue;
                    ctx.strokeStyle = Bone.selection.has(bone)
                        ? "#ffd54f"
                        : "rgba(255,255,255,0.65)";
                    ctx.lineWidth = 4 / scale;
                    ctx.beginPath();
                    ctx.moveTo(b.x, b.y);
                    ctx.lineTo(b.tipX, b.tipY);
                    ctx.stroke();
                    ctx.fillStyle = "#fff000";
                    ctx.beginPath();
                    ctx.arc(b.x, b.y, 3.5 / scale, 0, Math.PI * 2);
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

    /** a mouse position in the pose view's world, and the size of one screen pixel there */
    const toWorld = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const box = e.currentTarget.getBoundingClientRect();
        const f = fit.current ?? { x: 0, y: 0, scale: 1 };
        const v = view.current;
        const scale = f.scale * v.zoom;
        return {
            x: (e.clientX - box.left - box.width / 2 - v.x) / scale + f.x,
            y: (e.clientY - box.top - box.height / 2 - v.y) / scale + f.y,
            pixel: 1 / scale,
        };
    };

    const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        (document.activeElement as HTMLElement | null)?.blur();
        const m = toWorld(e);
        const hit =
            e.button === 0 && bonesRef.current
                ? pickBone(drawn.current, m, 9 * m.pixel)
                : null;
        if (!hit) {
            drag.current = { kind: "pan" };
            return;
        }
        animation.stop();
        const { bone } = hit;
        if (e.shiftKey || !Bone.selection.has(bone))
            Bone.click(bone, e.shiftKey);
        else Bone.setSelection([...Bone.selection], bone);
        const at = drawn.current.get(bone)!;
        // grab the pivot to move (a bone glued to its parent's tip only turns), anywhere else to rotate
        drag.current =
            hit.pivot && !(bone.parent && bone.connected)
                ? { kind: "move", bone, dx: at.x - m.x, dy: at.y - m.y }
                : {
                      kind: "rotate",
                      bone,
                      last: Math.atan2(m.y - at.y, m.x - at.x),
                  };
    };

    const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const d = drag.current;
        if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        if (d.kind === "pan") {
            view.current.x += e.movementX;
            view.current.y += e.movementY;
            return;
        }
        const m = toWorld(e);
        const at = drawn.current.get(d.bone);
        if (!at) return;
        if (d.kind === "rotate") {
            const angle = Math.atan2(m.y - at.y, m.x - at.x);
            // the short way round
            d.bone.poseRel += Math.atan2(
                Math.sin(angle - d.last),
                Math.cos(angle - d.last),
            );
            d.last = angle;
        } else {
            const to = poseOffsetFor(d.bone, drawn.current, {
                x: m.x + d.dx,
                y: m.y + d.dy,
            });
            d.bone.poseX = to.x;
            d.bone.poseY = to.y;
        }
        d.bone.layout(); // tells the editor something changed (undo, inspector)
        drawn.current = previewScene(
            useObjectsStore.getState().objects,
            readPose,
        ).posed;
    };

    const button =
        "text-xs rounded bg-[#4c4747] hover:bg-[#5d5757] text-white px-2 py-1";

    return (
        <div
            ref={panel}
            className="absolute z-10 top-2 flex flex-col rounded-lg border-2 border-[#ffd54f] bg-[#2e2c2c]"
            style={{
                right: inspectorW + 8,
                width: previewW,
                top: previewTop,
                bottom: collapsed ? 64 : timelineH + 16, // above the timeline
            }}
        >
            <Resizer
                edge="left"
                onDrag={(dx) =>
                    layout.set({
                        previewW: clamp(previewW - dx, 200, window.innerWidth - 400),
                    })
                }
            />
            <Resizer
                edge="top"
                onDrag={(_, dy) =>
                    layout.set({
                        previewTop: clamp(previewTop + dy, 0, window.innerHeight - 300),
                    })
                }
            />
            <div className="flex items-center gap-2 px-2 py-1.5 border-b border-[#5a5555] text-xs text-white">
                <span className="font-semibold flex-1">POSE</span>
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
                className="flex-1 min-h-0 w-full cursor-crosshair touch-none"
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={() => (drag.current = null)}
            />
            <div className="px-2 py-1 border-t border-[#5a5555] text-[11px] text-[#878080]">
                Drag a bone to rotate it, a root's yellow dot to move it. I keys
                the selected bones. Drag empty space to pan, wheel to zoom.
            </div>
        </div>
    );
}
