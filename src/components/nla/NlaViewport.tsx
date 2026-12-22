import { useEffect, useRef } from "react";
import { useNlaStore, bakedOf } from "../../store/nla-store";
import { useLayoutStore, clamp } from "../../store/layout-store";
import { actorAt, type Sequence } from "../../game/game-components/nla";
import { cameraOf, drawCastBones, drawShot, pickBone, pickCharacter, toCharacterSpace } from "../../export/nla-render";
import { castFrame, castMoveAt, packOf } from "../../game/game-components/cast";
import { FxPlayer } from "../../effects/player";
import Resizer from "../Resizer";

type Tool = "character" | "camera" | "bone";
/** the move keys of the selected character (null = this project's own) */
const moveKeys = (seq: Sequence, actor: string | null) =>
    actor ? ((seq.cast ?? []).find((c) => c.id === actor)?.move ?? []) : seq.actor;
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
    /** bone tool: the bone grabbed, and the pose it had when the drag began */
    bone?: {
        name: string;
        cast: string;
        cf: ReturnType<typeof castFrame>;
        mv: ReturnType<typeof castMoveAt>;
        head: { x: number; y: number };
        p0: number;
        rot: number;
        x: number;
        y: number;
        parentRot: number;
    };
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
            // the bone tool shows the selected imported character's bones
            const cm = s.tool === "bone" ? (seq.cast ?? []).find((c) => c.id === s.selectedActor) : undefined;
            if (cm) drawCastBones(ctx, seq.width, seq.height, seq, bakedOf(seq), s.frame, cm, s.selectedBone);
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
                const a = actorAt(moveKeys(seq, s.selectedActor), f);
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
        const cam = cameraOf(seq, bakedOf(seq), f, seq.width, seq.height);
        if (toolRef.current === "character") {
            // click a character to pick it (and drag it right away): shot pixel -> world, undoing the camera
            const r = e.currentTarget.getBoundingClientRect();
            const { ox, oy, k } = box.current;
            const sx = (e.clientX - r.left - ox) / k - seq.width / 2;
            const sy = (e.clientY - r.top - oy) / k - seq.height / 2;
            const c = Math.cos(cam.rot);
            const si = Math.sin(cam.rot);
            const hit = pickCharacter(
                seq,
                bakedOf(seq),
                f,
                cam.x + (sx * c - sy * si) / cam.zoom,
                cam.y + (sx * si + sy * c) / cam.zoom,
                8 / (k * cam.zoom),
            );
            if (hit !== undefined && (hit || null) !== st().selectedActor) {
                s.selectActor(hit || null);
                const own = seq.tracks.find((t) => (t.cast ?? "") === hit);
                if (own) s.selectTrack(own.id);
            }
        }
        let grabbed: Drag["bone"];
        if (toolRef.current === "bone") {
            const m = (seq.cast ?? []).find((c) => c.id === st().selectedActor);
            if (!m) return;
            const r = e.currentTarget.getBoundingClientRect();
            const { ox, oy, k } = box.current;
            const sx = (e.clientX - r.left - ox) / k - seq.width / 2;
            const sy = (e.clientY - r.top - oy) / k - seq.height / 2;
            const c = Math.cos(cam.rot);
            const si = Math.sin(cam.rot);
            const wx = cam.x + (sx * c - sy * si) / cam.zoom;
            const wy = cam.y + (sx * si + sy * c) / cam.zoom;
            // grab the bone under the pointer, else keep the one chosen in the panel
            const name = pickBone(seq, m, f, wx, wy, 10 / (k * cam.zoom)) ?? st().selectedBone;
            if (!name) return;
            if (name !== st().selectedBone) s.selectBone(name);
            const cf = castFrame(m, seq, f);
            const b = cf.bones[name];
            if (!b) return;
            const mv = castMoveAt(m, f);
            const p = toCharacterSpace(cf, mv, wx, wy, 0);
            const parent = packOf(m).bones.find((q) => q.name === name)?.parent;
            const now = cf.local[name] ?? { rotation: 0, x: 0, y: 0 };
            grabbed = {
                name,
                cast: m.id,
                cf,
                mv,
                head: { x: b.x, y: b.y },
                p0: Math.atan2(p.y - b.y, p.x - b.x),
                rot: now.rotation,
                x: now.x,
                y: now.y,
                parentRot: (parent && cf.bones[parent]?.rotation) || 0,
            };
        }
        const a = actorAt(moveKeys(seq, st().selectedActor), f) ?? { x: 0, y: 0, rot: 0 };
        drag.current = {
            tool: toolRef.current,
            x0: e.clientX,
            y0: e.clientY,
            from: { x: a.x, y: a.y, rot: a.rot, zoom: cam.zoom, camRot: cam.rot },
            frame: f,
            rotating: e.shiftKey,
            camStart: { x: cam.x, y: cam.y },
            offStart: { x: seq.follow.offX, y: seq.follow.offY },
            bone: grabbed,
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
        if (d.tool === "bone" && d.bone) {
            const bd = d.bone;
            if (d.rotating) {
                // shift: slide the bone (in its parent's frame)
                const p0 = toCharacterSpace(bd.cf, bd.mv, 0, 0, 0);
                const p1 = toCharacterSpace(bd.cf, bd.mv, wx, wy, 0);
                const dx = p1.x - p0.x;
                const dy = p1.y - p0.y;
                const c2 = Math.cos(-bd.parentRot);
                const s2 = Math.sin(-bd.parentRot);
                s.setBoneKey(d.frame, bd.name, { x: bd.x + dx * c2 - dy * s2, y: bd.y + dx * s2 + dy * c2 });
            } else {
                // turn: the bone follows the pointer around its pivot
                const r = e.currentTarget.getBoundingClientRect();
                const sx2 = (e.clientX - r.left - box.current.ox) / k - seq.width / 2;
                const sy2 = (e.clientY - r.top - box.current.oy) / k - seq.height / 2;
                const wx2 = cam.x + (sx2 * c - sy2 * si) / cam.zoom;
                const wy2 = cam.y + (sx2 * si + sy2 * c) / cam.zoom;
                const p = toCharacterSpace(bd.cf, bd.mv, wx2, wy2, 0);
                const turn = Math.atan2(p.y - bd.head.y, p.x - bd.head.x) - bd.p0;
                s.setBoneKey(d.frame, bd.name, { rot: bd.rot + Math.atan2(Math.sin(turn), Math.cos(turn)) });
            }
            return;
        }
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
            className="absolute z-20 flex flex-col select-none rounded-lg border-2 border-[#ffd54f] bg-[#2e2c2c]"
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
                <button className={btn(tool === "bone")} title="Pick an imported character's bone and drag it to turn it (Shift = slide it). Keys an override on the playhead frame." onClick={() => setTool("bone")}>
                    bone
                </button>
                <button
                    className={btn(false)}
                    title="Turn the selected character to face the other way, from the playhead frame (keys it)"
                    onClick={() => {
                        const q = st().sequences.find((x) => x.id === st().selectedId);
                        if (!q) return;
                        const f = Math.round(st().frame);
                        const cur = actorAt(moveKeys(q, st().selectedActor), f);
                        st().setActor(f, { flip: !cur?.flip });
                    }}
                >
                    flip ⇋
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
                className={`flex-1 min-h-0 w-full touch-none ${tool === "camera" ? "cursor-grab" : tool === "bone" ? "cursor-crosshair" : "cursor-move"}`}
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={() => (drag.current = null)}
            />
            <div className="px-2 py-1 border-t border-[#5a5555] text-[11px] text-[#878080]">
                {tool === "character"
                    ? "Drag to move the character, Shift-drag to turn it, wheel to resize it. X / Y lock the direction. Each change keys the playhead frame; “+ key” keys it without moving."
                    : tool === "bone"
                    ? "Select an imported character, then drag one of its bones to turn it around its pivot (Shift-drag slides it). Each change keys an override on the playhead frame; set a key's override to 0 to hand the bone back to the animation."
                    : "Drag to move the camera, wheel to zoom, Shift-drag to roll. X / Y lock the direction. While the camera looks at something, dragging changes how far from it."}
            </div>
        </div>
    );
}
