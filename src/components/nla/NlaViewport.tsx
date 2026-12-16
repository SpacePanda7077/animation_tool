import { useEffect, useRef } from "react";
import { useNlaStore, bakedOf } from "../../store/nla-store";
import { useLayoutStore, clamp } from "../../store/layout-store";
import { actorAt } from "../../game/game-components/nla";
import { cameraOf, drawShot } from "../../export/nla-render";
import { FxPlayer } from "../../effects/player";
import Resizer from "../Resizer";

type Tool = "character" | "camera";
type Drag = {
    tool: Tool;
    x0: number;
    y0: number;
    /** value when the drag began */
    from: { x: number; y: number; rot: number; zoom: number; camRot: number };
    frame: number;
    rotating: boolean;
    /** the camera centre when the drag began */
    camStart: { x: number; y: number };
    /** the follow offset when the drag began */
    offStart: { x: number; y: number };
};

/**
 * The camera view of the sequence: what the finished video shows (background, character, effects).
 * Drag to move the character (it is keyed on the playhead as you go) or the camera; wheel zooms the camera.
 */
export default function NlaViewport() {
    const open = useNlaStore((s) => s.open);
    const layout = useLayoutStore();
    const { inspectorW, previewW, previewTop, timelineH, leftW } = layout;
    const canvas = useRef<HTMLCanvasElement>(null);
    const tool = useNlaStore((s) => s.tool);
    const axis = useNlaStore((s) => s.axis);
    const frameNow = useNlaStore((s) => s.frame);
    const setTool = (t: Tool) => st().setTool(t);
    const toolRef = useRef(tool);
    toolRef.current = tool;
    const player = useRef(new FxPlayer());
    const drag = useRef<Drag | null>(null);
    /** where the shot sits inside the canvas (letterboxed) */
    const box = useRef({ ox: 0, oy: 0, k: 1 });
    const st = () => useNlaStore.getState();

    useEffect(() => {
        if (!open) return;
        let raf = 0;
        const draw = () => {
            raf = requestAnimationFrame(draw);
            const el = canvas.current;
            const ctx = el?.getContext("2d");
            const s = st();
            const seq = s.sequences.find((q) => q.id === s.selectedId);
            if (!el || !ctx || !seq) return;
            const dpr = window.devicePixelRatio || 1;
            const cw = el.clientWidth;
            const ch = el.clientHeight;
            if (!cw || !ch) return;
            if (el.width !== Math.round(cw * dpr) || el.height !== Math.round(ch * dpr)) {
                el.width = Math.round(cw * dpr);
                el.height = Math.round(ch * dpr);
            }
            const k = Math.min(cw / seq.width, ch / seq.height);
            const ox = (cw - seq.width * k) / 2;
            const oy = (ch - seq.height * k) / 2;
            box.current = { ox, oy, k };
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.fillStyle = "#1b1a1a";
            ctx.fillRect(0, 0, el.width, el.height);
            ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * ox, dpr * oy);
            drawShot(ctx, seq.width, seq.height, seq, bakedOf(seq), s.frame, player.current);
        };
        raf = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(raf);
    }, [open]);

    // wheel zooms the camera (non-passive so the page does not scroll)
    useEffect(() => {
        const el = canvas.current;
        if (!el || !open) return;
        const wheel = (e: WheelEvent) => {
            e.preventDefault();
            const s = st();
            const seq = s.sequences.find((q) => q.id === s.selectedId);
            if (!seq) return;
            const f = Math.round(s.frame);
            const cam = cameraOf(seq, bakedOf(seq), f, seq.width, seq.height);
            s.stop();
            const factor = e.deltaY > 0 ? 0.92 : 1.08;
            if (toolRef.current === "character") {
                // wheel on the character tool sizes the character
                const a = actorAt(seq.actor, f);
                s.setActor(f, { scale: Math.max(0.05, (a?.scale ?? 1) * factor) });
                return;
            }
            s.setCamera(f, { zoom: Math.max(0.05, cam.zoom * factor) }, cam);
        };
        el.addEventListener("wheel", wheel, { passive: false });
        return () => el.removeEventListener("wheel", wheel);
    }, [open]);

    if (!open) return null;

    const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const s = st();
        const seq = s.sequences.find((q) => q.id === s.selectedId);
        if (!seq) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        s.stop();
        const f = Math.round(s.frame);
        const a = actorAt(seq.actor, f) ?? { x: 0, y: 0, rot: 0 };
        const cam = cameraOf(seq, bakedOf(seq), f, seq.width, seq.height);
        drag.current = {
            tool: toolRef.current,
            x0: e.clientX,
            y0: e.clientY,
            from: { x: a.x, y: a.y, rot: a.rot, zoom: cam.zoom, camRot: cam.rot },
            frame: f,
            rotating: e.shiftKey,
            camStart: { x: cam.x, y: cam.y },
            offStart: { x: seq.follow.offX, y: seq.follow.offY },
        };
        (document.activeElement as HTMLElement | null)?.blur();
    };

    const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const d = drag.current;
        if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const s = st();
        const seq = s.sequences.find((q) => q.id === s.selectedId);
        if (!seq) return;
        const k = box.current.k;
        // pixels moved, in shot pixels, then in the world (undo the camera's roll and zoom)
        // an axis lock keeps the move on the screen's horizontal or vertical line
        const ax = st().axis;
        const sx = ax === "y" ? 0 : (e.clientX - d.x0) / k;
        const sy = ax === "x" ? 0 : (e.clientY - d.y0) / k;
        const cam = cameraOf(seq, bakedOf(seq), d.frame, seq.width, seq.height);
        const c = Math.cos(cam.rot);
        const si = Math.sin(cam.rot);
        const wx = (sx * c - sy * si) / cam.zoom;
        const wy = (sx * si + sy * c) / cam.zoom;
        if (d.tool === "character") {
            if (d.rotating) s.setActor(d.frame, { rot: d.from.rot + sx * 0.01 });
            else s.setActor(d.frame, { x: d.from.x + wx, y: d.from.y + wy });
        } else if (d.rotating) {
            s.setCamera(d.frame, { rot: d.from.camRot - sx * 0.005 }, cam);
        } else {
            // dragging the picture: the camera goes the other way (while it looks at something, that changes how far from it)
            if (seq.follow.on) s.setFollow({ offX: d.offStart.x - wx, offY: d.offStart.y - wy });
            else s.setCamera(d.frame, { x: d.camStart.x - wx, y: d.camStart.y - wy }, cam);
        }
    };

    const btn = (active: boolean) =>
        `text-xs rounded px-2 py-1 cursor-pointer ${active ? "bg-[#ffd54f] text-black" : "bg-[#4c4747] hover:bg-[#5d5757] text-white"}`;

    return (
        <div
            className="absolute z-20 flex flex-col rounded-lg border-2 border-[#ffd54f] bg-[#2e2c2c]"
            style={{
                right: inspectorW + 8,
                width: Math.min(previewW, window.innerWidth - leftW - inspectorW - 40),
                top: previewTop,
                bottom: timelineH + 16,
            }}
            onPointerDown={(e) => e.stopPropagation()}
        >
            <Resizer
                edge="left"
                onDrag={(dx) =>
                    layout.set({ previewW: clamp(previewW - dx, 240, window.innerWidth - leftW - inspectorW - 40) })
                }
            />
            <div className="flex items-center gap-2 px-2 py-1.5 border-b border-[#5a5555] text-xs text-white">
                <span className="font-semibold flex-1">CAMERA</span>
                <button className={btn(tool === "character")} title="Drag to move the character (Shift = turn it). Keys the playhead frame." onClick={() => setTool("character")}>
                    character
                </button>
                <button className={btn(tool === "camera")} title="Drag to move the camera (Shift = roll), wheel to zoom. Keys the playhead frame." onClick={() => setTool("camera")}>
                    camera
                </button>
            </div>
            <div className="flex items-center gap-1.5 px-2 py-1 border-b border-[#5a5555] text-xs text-white flex-wrap">
                <span className="text-[#c9c3c3]">move along</span>
                <button className={btn(axis === "free")} title="Move freely" onClick={() => st().setAxis("free")}>
                    free
                </button>
                <button
                    className={btn(axis === "x")}
                    title="Only sideways (key X)"
                    onClick={() => st().setAxis(axis === "x" ? "free" : "x")}
                >
                    X ↔
                </button>
                <button
                    className={btn(axis === "y")}
                    title="Only up / down (key Y)"
                    onClick={() => st().setAxis(axis === "y" ? "free" : "y")}
                >
                    Y ↕
                </button>
                <span className="flex-1" />
                <button
                    className={btn(false)}
                    title="Add a character key on the playhead frame with its current values"
                    onClick={() => st().setActor(Math.round(frameNow), {})}
                >
                    + key character
                </button>
                <button
                    className={btn(false)}
                    title="Add a camera key on the playhead frame with its current values"
                    onClick={() => {
                        const s = st();
                        const seq = s.sequences.find((q) => q.id === s.selectedId);
                        if (!seq) return;
                        const f = Math.round(s.frame);
                        s.setCamera(f, {}, cameraOf(seq, bakedOf(seq), f, seq.width, seq.height));
                    }}
                >
                    + key camera
                </button>
            </div>
            <canvas
                ref={canvas}
                className={`flex-1 min-h-0 w-full touch-none ${tool === "camera" ? "cursor-grab" : "cursor-move"}`}
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={() => (drag.current = null)}
            />
            <div className="px-2 py-1 border-t border-[#5a5555] text-[11px] text-[#878080]">
                {tool === "character"
                    ? "Drag to move the character, Shift-drag to turn it, wheel to resize it. X / Y lock the direction. Each change keys the playhead frame; “+ key” keys it without moving."
                    : "Drag to move the camera, wheel to zoom, Shift-drag to roll. X / Y lock the direction. While the camera looks at something, dragging changes how far from it."}
            </div>
        </div>
    );
}
