import { useEffect, useRef, useState } from "react";
import { Bone } from "../../game/game-components/objects/objetcs/Bone";
import { IKConstraint } from "../../game/game-components/ik";
import { Rect } from "../../game/game-components/objects/objetcs/Rect";
import { useObjectsStore } from "../../store/object-store";
import {
    animation,
    keyId,
    useAnimationStore,
    type FlipMode,
    type Interp,
} from "../../game/game-components/animation";
import { EventBus } from "../../game/EventBus";
import ExportDialog from "./ExportDialog";
import { useViewStore } from "../../store/view-store";
import { clamp, useLayoutStore } from "../../store/layout-store";
import Resizer from "../Resizer";
import ClipParams from "./ClipParams";
import { FX_PARAMS } from "../../effects/clip";
import { useEffectsStore } from "../../store/effects-store";

/** what a timeline row needs: a bone, or an IK standing in for one */
type Row = {
    id: string;
    name: string;
    icon?: string;
    isActive: boolean;
    isSelected: boolean;
    select: () => void;
};

const NAME_W = 150; // width of the bone names column
const PAD = 14; // space left / right of the frame range
const ROW_H = 26;
const RULER_H = 26;
const EVENT_H = 24;
const FX_H = 24;

/** vertical tick for every frame, drawn with a gradient so 2000 frames cost nothing */
const ticks = (ppf: number, color: string) => ({
    backgroundImage: `repeating-linear-gradient(to right, ${color} 0 1px, transparent 1px ${ppf}px)`,
    backgroundPosition: `${PAD}px 0`,
});

export default function Timeline() {
    const mode = useObjectsStore((s) => s.mode);
    const objects = useObjectsStore((s) => s.objects);
    useObjectsStore((s) => s.version); // selection / names / hierarchy changes
    const {
        fps,
        end,
        frame,
        playing,
        loop,
        tracks,
        selected,
        currentName,
        animations,
        clip,
        flipMode,
        notice,
        events,
        selectedEvent,
        fired,
        fx,
        selectedFx,
    } = useAnimationStore();
    const effectList = useEffectsStore((s) => s.effects);
    const [fxDrag, setFxDrag] = useState<{ id: string; frame: number; lane: number } | null>(
        null,
    );
    const selFx = fx.find((c) => c.id === selectedFx) ?? null;
    const [evDrag, setEvDrag] = useState<{ id: string; frame: number } | null>(
        null,
    );
    const [, setFlash] = useState(0);
    // the "fired" label disappears by itself
    useEffect(() => {
        if (!fired) return;
        const t = setTimeout(() => setFlash((n) => n + 1), 700);
        return () => clearTimeout(t);
    }, [fired]);
    const firedText =
        fired && performance.now() - fired.at < 650 ? fired.text : "";
    const [fxPanel, setFxPanel] = useState(false);
    const fxStart = useRef<{ x: number; y: number; frame: number; lane: number } | null>(null);
    const [fxLen, setFxLen] = useState<{ id: string; len: number } | null>(null);
    const lenStart = useRef<{ x: number; len: number } | null>(null);
    /** how many frames a clip covers on the timeline (its set duration, or what the effect would take by itself) */
    const extentOf = (c: (typeof fx)[number]) => {
        if (c.length > 0) return c.length;
        const def = effectList.find((e) => e.id === c.effect);
        if (!def) return 1;
        if (def.type !== "trail" && def.mode === "burst")
            return Math.max(1, Math.round(def.lifeMax * fps));
        return def.duration > 0
            ? Math.max(1, Math.round(def.duration * fps))
            : Math.max(1, end - c.frame);
    };
    // CapCut-style lanes: one row per lane, plus an empty one to drop a clip onto
    const laneCount = Math.max(
        2,
        fx.reduce((m, c) => Math.max(m, (c.lane ?? 0) + 2), 0),
        fxDrag ? fxDrag.lane + 2 : 0,
    );
    const allBones = [...Bone.all].filter((b) => b.alive);
    const selEv = events.find((e) => e.id === selectedEvent) ?? null;
    const pointNames = [...Bone.all].flatMap((b) => b.points.map((p) => p.name));
    const [box, setBox] = useState<{
        x1: number;
        y1: number;
        x2: number;
        y2: number;
    } | null>(null);

    const [ppf, setPpf] = useState(14); // pixels per frame (Ctrl + wheel to zoom)
    const [dragDelta, setDragDelta] = useState(0);
    const ppfRef = useRef(14);
    ppfRef.current = ppf;
    const collapsed = useViewStore((s) => s.timelineCollapsed);
    const setCollapsed = (f: (c: boolean) => boolean) =>
        useViewStore.getState().setTimelineCollapsed(f(collapsed));
    const [exporting, setExporting] = useState(false);
    const [renaming, setRenaming] = useState(false);
    const [renameValue, setRenameValue] = useState("");

    const animNames = Object.keys(animations);
    // pose mode, or the split view's pose side
    const split = useViewStore((s) => s.split);
    const layout = useLayoutStore();
    const { inspectorW, timelineH, leftW } = layout;
    const posing = mode === "pose" || split;
    const cur = Math.round(frame);
    const scrollRef = useRef<HTMLDivElement>(null);
    const rulerRef = useRef<HTMLDivElement>(null);
    const scrubbing = useRef(false);
    const keyDrag = useRef<{ startX: number } | null>(null);
    const grabbing = useRef(false);

    /**
     * press on empty track space: a plain click selects the bone, dragging draws a box that selects keys.
     * The box is anchored to the track content, so scrolling while dragging grows it instead of dropping the
     * keys that scrolled away; the selection follows the box live.
     */
    const startBox = (e: React.PointerEvent, bone: Row) => {
        if (e.button !== 0) return;
        const add = e.shiftKey;
        const scroller = scrollRef.current;
        const sl0 = scroller?.scrollLeft ?? 0;
        const st0 = scroller?.scrollTop ?? 0;
        const sx = e.clientX;
        const sy = e.clientY;
        let px = sx;
        let py = sy;
        let active = false;
        const base = add ? [...useAnimationStore.getState().selected] : [];
        if (!add) {
            bone.select();
            animation.clearSelection();
        }
        if (!posing) return;
        const update = () => {
            if (!active) return;
            // the start corner in screen space for the current scroll
            const x1 = sx + sl0 - (scroller?.scrollLeft ?? 0);
            const y1 = sy + st0 - (scroller?.scrollTop ?? 0);
            setBox({ x1, y1, x2: px, y2: py });
            const l = Math.min(x1, px);
            const r = Math.max(x1, px);
            const t = Math.min(y1, py);
            const b = Math.max(y1, py);
            const ids = [...base];
            scroller
                ?.querySelectorAll<HTMLElement>("[data-key]")
                .forEach((el) => {
                    const q = el.getBoundingClientRect();
                    if (
                        q.right >= l &&
                        q.left <= r &&
                        q.bottom >= t &&
                        q.top <= b
                    )
                        ids.push(el.dataset.key!);
                });
            animation.selectKeys(ids, false);
        };
        const move = (ev: PointerEvent) => {
            px = ev.clientX;
            py = ev.clientY;
            if (!active && Math.hypot(px - sx, py - sy) < 4) return;
            active = true;
            update();
        };
        const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            scroller?.removeEventListener("scroll", update);
            setBox(null);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        scroller?.addEventListener("scroll", update);
    };

    // G: grab the selected keys and move them with the mouse (click / Enter = drop, Esc / right click = cancel)
    const mouseX = useRef(0);
    useEffect(() => {
        const track = (e: PointerEvent) => (mouseX.current = e.clientX);
        window.addEventListener("pointermove", track);
        return () => window.removeEventListener("pointermove", track);
    }, []);
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.code !== "KeyG" || e.ctrlKey || e.metaKey || e.altKey) return;
            const t = e.target as HTMLElement | null;
            if (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return;
            if (!posing || grabbing.current) return;
            if (useAnimationStore.getState().selected.length === 0) return;
            e.preventDefault();
            e.stopPropagation();
            grabbing.current = true;
            const startX = mouseX.current;
            let d = 0;
            const move = (ev: PointerEvent) => {
                d = Math.round((ev.clientX - startX) / ppfRef.current);
                setDragDelta(d);
            };
            const end = (apply: boolean) => {
                grabbing.current = false;
                window.removeEventListener("pointermove", move);
                window.removeEventListener("pointerdown", click, true);
                window.removeEventListener("keydown", keys, true);
                setDragDelta(0);
                if (apply && d) animation.moveSelected(d);
            };
            const click = (ev: PointerEvent) => {
                ev.preventDefault();
                ev.stopPropagation();
                end(ev.button === 0);
            };
            const keys = (ev: KeyboardEvent) => {
                if (ev.code === "Escape") end(false);
                else if (ev.code === "Enter") end(true);
                else return;
                ev.preventDefault();
                ev.stopPropagation();
            };
            window.addEventListener("pointermove", move);
            window.addEventListener("pointerdown", click, true);
            window.addEventListener("keydown", keys, true);
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [posing]);

    // Ctrl + wheel = zoom (needs a non-passive listener to stop the page from zooming)
    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            if (!e.ctrlKey) return;
            e.preventDefault();
            setPpf((p) =>
                Math.min(40, Math.max(4, p * (e.deltaY < 0 ? 1.1 : 0.9))),
            );
        };
        el.addEventListener("wheel", onWheel, { passive: false });
        return () => el.removeEventListener("wheel", onWheel);
    }, [collapsed, mode, split]);

    // keep the playhead in view while playing
    useEffect(() => {
        const el = scrollRef.current;
        if (!el || !playing) return;
        const x = NAME_W + PAD + frame * ppf;
        if (x < el.scrollLeft + NAME_W || x > el.scrollLeft + el.clientWidth)
            el.scrollLeft = Math.max(0, x - NAME_W - 40);
    }, [frame, playing, ppf]);

    // one row per live bone, parents first
    const bones = objects.filter(
        (o): o is Bone => o instanceof Bone && o.alive,
    );
    const rows: { bone: Row; depth: number }[] = [];
    const walk = (b: Bone, depth: number) => {
        rows.push({ bone: b, depth });
        b.children.filter((c) => c.alive).forEach((c) => walk(c, depth + 1));
    };
    [...bones]
        .reverse()
        .filter((b) => !b.parent)
        .forEach((b) => walk(b, 0));
    // one row per IK: its keys move the target and the pole
    for (const c of IKConstraint.all) {
        rows.push({
            depth: 0,
            bone: {
                id: c.id,
                name: `${c.name} (IK)`,
                icon: "🎯",
                get isActive() {
                    return useObjectsStore.getState().selectedIK?.ik === c;
                },
                get isSelected() {
                    return useObjectsStore.getState().selectedIK?.ik === c;
                },
                select: () => c.select("target"),
            },
        });
    }

    // parts with a look track (smear / flash / opacity keys) get a row too
    for (const o of objects) {
        if (!(o instanceof Rect) || !o.alive || !tracks[o.id]?.length) continue;
        rows.push({
            depth: 0,
            bone: {
                id: o.id,
                name: `${o.name} (look)`,
                icon: "✨",
                get isActive() {
                    return useObjectsStore.getState().selected === o;
                },
                get isSelected() {
                    return useObjectsStore.getState().selected === o;
                },
                select: () => o.select(),
            },
        });
    }

    const selectedSet = new Set(selected);
    const firstSel = selected.length ? parseSel(selected[0]) : null;
    const selInterp: Interp =
        (firstSel &&
            tracks[firstSel.bone]?.find((k) => k.frame === firstSel.frame)
                ?.interp) ||
        "linear";

    const selDirect = !!(
        firstSel &&
        tracks[firstSel.bone]?.find((k) => k.frame === firstSel.frame)?.direct
    );

    const frameAt = (clientX: number, el: HTMLElement) =>
        Math.round((clientX - el.getBoundingClientRect().left - PAD) / ppf);

    const labelStep =
        [1, 2, 5, 10, 20, 50, 100, 200, 500].find((s) => s * ppf >= 44) ?? 500;
    const labels: number[] = [];
    for (let f = 0; f <= end; f += labelStep) labels.push(f);

    const areaW = PAD * 2 + end * ppf;

    // no pose view to animate: in plain setup the space belongs to the canvas
    if (!posing) return null;

    return (
        <div
            className="absolute bottom-2 z-10"
            style={{ left: leftW, right: inspectorW + 8 }}
        >
            {!collapsed && (
                <Resizer
                    edge="top"
                    onDrag={(_, dy) =>
                        layout.set({
                            timelineH: clamp(
                                timelineH - dy,
                                120,
                                window.innerHeight - 120,
                            ),
                        })
                    }
                />
            )}
            <div
                className="bg-[#2e2c2c] rounded-lg border-2 border-[#878080] flex flex-col overflow-hidden"
                style={{ height: collapsed ? "auto" : timelineH }}
            >
                {/* ---------- controls ---------- */}
                <div className="flex flex-wrap items-center gap-2 px-2 py-1.5 border-b border-[#5a5555] text-sm">
                    <Btn
                        title="Collapse / expand"
                        onClick={() => setCollapsed((c) => !c)}
                    >
                        {collapsed ? "▸" : "▾"}
                    </Btn>
                    <span className="text-white font-semibold">Timeline</span>

                    {/* ---------- multi-animation controls ---------- */}
                    <span className="w-px h-5 bg-[#5a5555]" />
                    {renaming ? (
                        <input
                            autoFocus
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === "Enter") {
                                    const result =
                                        animation.rename(renameValue);
                                    if (result) setRenaming(false);
                                } else if (e.key === "Escape") {
                                    setRenaming(false);
                                }
                            }}
                            onBlur={() => {
                                const result = animation.rename(renameValue);
                                if (result) setRenaming(false);
                                else setRenaming(false);
                            }}
                            className="bg-[#1f1d1d] text-white text-xs rounded px-2 py-1 border border-[#ffd54f] outline-none w-28"
                            title="Enter to confirm, Esc to cancel"
                        />
                    ) : (
                        <select
                            title="Switch animation"
                            value={currentName}
                            onChange={(e) => animation.switchTo(e.target.value)}
                            onKeyDown={(e) => e.stopPropagation()}
                            className="bg-[#1f1d1d] text-white text-xs rounded px-1.5 py-1 border border-[#5a5555] max-w-[140px]"
                        >
                            {animNames.map((n) => (
                                <option key={n} value={n}>
                                    {n}
                                </option>
                            ))}
                        </select>
                    )}
                    <Btn
                        title="New empty animation"
                        onClick={() => animation.create()}
                    >
                        + New
                    </Btn>
                    <Btn
                        title="Duplicate current animation"
                        onClick={() => animation.duplicate()}
                    >
                        ⧉ Dup
                    </Btn>
                    <Btn
                        title="Rename current animation"
                        onClick={() => {
                            setRenameValue(currentName);
                            setRenaming(true);
                        }}
                    >
                        ✎
                    </Btn>
                    <Btn
                        title="Delete current animation (keeps at least one)"
                        disabled={animNames.length <= 1}
                        onClick={() => {
                            if (
                                animNames.length > 1 &&
                                confirm(`Delete animation “${currentName}”?`)
                            ) {
                                animation.delete();
                            }
                        }}
                    >
                        ✕
                    </Btn>
                    <span className="w-px h-5 bg-[#5a5555]" />

                    <Btn
                        title="First frame"
                        disabled={!posing}
                        onClick={() => {
                            animation.stop();
                            animation.setFrame(0);
                        }}
                    >
                        ⏮
                    </Btn>
                    <Btn
                        title="Previous key (Down)"
                        disabled={!posing}
                        onClick={() => animation.jumpKey(-1)}
                    >
                        ◀◆
                    </Btn>
                    <Btn
                        title="Play / pause (Space)"
                        disabled={!posing}
                        active={playing}
                        onClick={() => animation.toggle()}
                    >
                        {playing ? "⏸" : "▶"}
                    </Btn>
                    <Btn
                        title="Next key (Up)"
                        disabled={!posing}
                        onClick={() => animation.jumpKey(1)}
                    >
                        ◆▶
                    </Btn>
                    <Btn
                        title="Last frame"
                        disabled={!posing}
                        onClick={() => {
                            animation.stop();
                            animation.setFrame(end);
                        }}
                    >
                        ⏭
                    </Btn>

                    <IntField
                        label="Frame"
                        value={cur}
                        disabled={!posing}
                        onCommit={(v) => {
                            animation.stop();
                            animation.setFrame(v);
                        }}
                    />
                    <IntField
                        label="End"
                        value={end}
                        onCommit={(v) => animation.setEnd(v)}
                    />
                    <IntField
                        label="FPS"
                        value={fps}
                        onCommit={(v) => animation.setFps(v)}
                    />
                    <span className="text-xs text-[#878080] w-12">
                        {(cur / fps).toFixed(2)}s
                    </span>
                    <label className="flex items-center gap-1 text-xs text-[#b5b0b0] cursor-pointer">
                        <input
                            type="checkbox"
                            checked={loop}
                            onChange={(e) =>
                                animation.setLoop(e.target.checked)
                            }
                        />
                        Loop
                    </label>

                    <span className="w-px h-5 bg-[#5a5555]" />

                    <Btn
                        title="Key the pose of the selected bones on this frame (I)"
                        disabled={!posing || Bone.selection.size === 0}
                        onClick={() => animation.insertKeys()}
                    >
                        ◆ Key
                    </Btn>
                    <Btn
                        title="Delete the selected keys (Delete)"
                        disabled={!posing || selected.length === 0}
                        onClick={() => animation.deleteSelected()}
                    >
                        ✕ Delete
                    </Btn>
                    <select
                        title="How the selected keys blend into the next key"
                        disabled={!posing || selected.length === 0}
                        value={selInterp}
                        onChange={(e) =>
                            animation.setInterp(e.target.value as Interp)
                        }
                        onKeyDown={(e) => e.stopPropagation()}
                        className="bg-[#1f1d1d] text-white text-xs rounded px-1 py-1 border border-[#5a5555] disabled:opacity-40"
                    >
                        <option value="linear">Linear</option>
                        <option value="smooth">Smooth</option>
                        <option value="step">Step</option>
                    </select>
                    <select
                        title="How the rotation of the selected keys reaches the next key. Short = the shortest way round. Direct = straight from this key's angle to the next key's angle (use it when a limb must swing the long way, e.g. an elbow through its range)."
                        disabled={!posing || selected.length === 0}
                        value={selDirect ? "direct" : "short"}
                        onChange={(e) =>
                            animation.setDirect(e.target.value === "direct")
                        }
                        onKeyDown={(e) => e.stopPropagation()}
                        className="bg-[#1f1d1d] text-white text-xs rounded px-1 py-1 border border-[#5a5555] disabled:opacity-40"
                    >
                        <option value="short">Rot: short way</option>
                        <option value="direct">Rot: direct</option>
                    </select>

                    <span className="w-px h-5 bg-[#5a5555]" />

                    <Btn
                        title="Copy the selected keys, or the current pose of the selected bones when no key is selected (Ctrl+C)"
                        disabled={!posing}
                        onClick={() => animation.copyClip()}
                    >
                        ⧉ Copy
                    </Btn>
                    <Btn
                        title="Paste at the playhead (Ctrl+V)"
                        disabled={!posing || !clip}
                        onClick={() => animation.pasteClip(false)}
                    >
                        Paste
                    </Btn>
                    <Btn
                        title="Paste at the playhead onto the opposite-side bones, e.g. Arm L → Arm R (Ctrl+Shift+V)"
                        disabled={!posing || !clip}
                        onClick={() => animation.pasteClip(true)}
                    >
                        ⇋ Flip paste
                    </Btn>
                    <select
                        title="Auto: mirrors when the two bones are set up as mirror images (arms out to the sides), else does the same motion. Swap: the other side does the same motion (run / walk cycles). Mirror: the other side does the mirror image (front view)"
                        value={flipMode}
                        onChange={(e) =>
                            animation.setFlipMode(e.target.value as FlipMode)
                        }
                        onKeyDown={(e) => e.stopPropagation()}
                        className="bg-[#1f1d1d] text-white text-xs rounded px-1 py-1 border border-[#5a5555]"
                    >
                        <option value="auto">Auto</option>
                        <option value="swap">Swap</option>
                        <option value="mirror">Mirror</option>
                    </select>

                    <span className="w-px h-5 bg-[#5a5555]" />

                    <Btn
                        title="Add 2-bone IK (select a parent bone and its child first)"
                        disabled={Bone.selection.size !== 2}
                        onClick={() => EventBus.emit("add-ik")}
                    >
                        🦾 IK
                    </Btn>

                    <Btn
                        title="Export the skeleton and the animation as a JSON file for your game"
                        onClick={() => setExporting(true)}
                    >
                        ⭳ Export
                    </Btn>

                    {notice && (
                        <span className="text-xs text-[#ff8a65]">{notice}</span>
                    )}

                </div>

                {/* ---------- selected event ---------- */}
                {!collapsed && selEv && (
                    <div className="flex flex-wrap items-center gap-2 px-2 py-1 border-b border-[#5a5555] bg-[#2a2828] text-xs text-[#b5b0b0]">
                        <span className="text-[#4fc3f7]">⚑ Event</span>
                        <EvText
                            label="Name"
                            width={110}
                            value={selEv.name}
                            onCommit={(v) =>
                                animation.updateEvent(selEv.id, { name: v })
                            }
                        />
                        <EvText
                            label="Frame"
                            width={48}
                            value={String(selEv.frame)}
                            onCommit={(v) => {
                                const n = parseFloat(v);
                                if (Number.isFinite(n))
                                    animation.updateEvent(selEv.id, {
                                        frame: n,
                                    });
                            }}
                        />
                        <EvText
                            label="Int"
                            width={48}
                            value={String(selEv.int)}
                            onCommit={(v) => {
                                const n = parseInt(v, 10);
                                if (Number.isFinite(n))
                                    animation.updateEvent(selEv.id, { int: n });
                            }}
                        />
                        <EvText
                            label="Float"
                            width={56}
                            value={String(selEv.float)}
                            onCommit={(v) => {
                                const n = parseFloat(v);
                                if (Number.isFinite(n))
                                    animation.updateEvent(selEv.id, {
                                        float: n,
                                    });
                            }}
                        />
                        <EvText
                            label="Text"
                            width={110}
                            value={selEv.text}
                            allowEmpty
                            onCommit={(v) =>
                                animation.updateEvent(selEv.id, { text: v })
                            }
                        />
                        <label className="flex items-center gap-1">
                            Point
                            <select
                                value={selEv.point}
                                onChange={(e) =>
                                    animation.updateEvent(selEv.id, {
                                        point: e.target.value,
                                    })
                                }
                                onKeyDown={(e) => e.stopPropagation()}
                                className="bg-[#1f1d1d] text-white text-xs rounded px-1 py-0.5 border border-[#5a5555]"
                            >
                                <option value="">none</option>
                                {selEv.point &&
                                    !pointNames.includes(selEv.point) && (
                                        <option value={selEv.point}>
                                            {selEv.point} (missing)
                                        </option>
                                    )}
                                {pointNames.map((n) => (
                                    <option key={n} value={n}>
                                        {n}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <button
                            className="text-[#e57373] px-1"
                            title="Delete the event (Delete)"
                            onClick={() => animation.deleteEvent(selEv.id)}
                        >
                            ✕
                        </button>
                    </div>
                )}

                {/* ---------- selected effect clip ---------- */}
                {!collapsed && selFx && (
                    <div className="flex flex-wrap items-center gap-2 px-2 py-1 border-b border-[#5a5555] bg-[#2a2828] text-xs text-[#b5b0b0]">
                        <span className="text-[#ff9800]">✦ Effect</span>
                        <select
                            value={selFx.effect}
                            onChange={(e) =>
                                animation.updateFx(selFx.id, {
                                    effect: e.target.value,
                                })
                            }
                            onKeyDown={(e) => e.stopPropagation()}
                            className="bg-[#1f1d1d] text-white text-xs rounded px-1 py-0.5 border border-[#5a5555]"
                        >
                            {!effectList.some((e) => e.id === selFx.effect) && (
                                <option value={selFx.effect}>(deleted)</option>
                            )}
                            {effectList.map((e) => (
                                <option key={e.id} value={e.id}>
                                    {e.name}
                                </option>
                            ))}
                        </select>
                        <EvText
                            label="Frame"
                            width={44}
                            value={String(selFx.frame)}
                            onCommit={(v) => {
                                const n = parseFloat(v);
                                if (Number.isFinite(n))
                                    animation.updateFx(selFx.id, { frame: n });
                            }}
                        />
                        <label
                            className="flex items-center gap-1"
                            title="What the effect sticks to while the animation plays"
                        >
                            Attach to
                            <select
                                value={
                                    selFx.kind === "world"
                                        ? "world"
                                        : `${selFx.kind}:${selFx.target}`
                                }
                                onChange={(e) => {
                                    const v = e.target.value;
                                    if (v === "world")
                                        animation.updateFx(selFx.id, {
                                            kind: "world",
                                            target: "",
                                        });
                                    else {
                                        const i = v.indexOf(":");
                                        animation.updateFx(selFx.id, {
                                            kind: v.slice(0, i) as "bone" | "tip" | "point",
                                            target: v.slice(i + 1),
                                        });
                                    }
                                }}
                                onKeyDown={(e) => e.stopPropagation()}
                                className="bg-[#1f1d1d] text-white text-xs rounded px-1 py-0.5 border border-[#5a5555] max-w-[170px]"
                            >
                                <option value="world">Nothing (fixed in the world)</option>
                                <optgroup label="Bone (pivot)">
                                    {allBones.map((b) => (
                                        <option key={b.id} value={`bone:${b.id}`}>
                                            {b.name}
                                        </option>
                                    ))}
                                </optgroup>
                                <optgroup label="Bone tip">
                                    {allBones.map((b) => (
                                        <option key={b.id} value={`tip:${b.id}`}>
                                            {b.name} (tip)
                                        </option>
                                    ))}
                                </optgroup>
                                <optgroup label="Points">
                                    {pointNames.length === 0 && (
                                        <option disabled value="">
                                            (no points yet: add one in the bone's Inspector)
                                        </option>
                                    )}
                                    {pointNames.map((n) => (
                                        <option key={n} value={`point:${n}`}>
                                            {n}
                                        </option>
                                    ))}
                                </optgroup>
                            </select>
                        </label>
                        {(
                            [
                                ["X", "x", 44],
                                ["Y", "y", 44],
                                ["Scale", "scale", 44],
                                ["Rot °", "rot", 44],
                                ["Duration (frames)", "length", 44],
                            ] as const
                        ).map(([label, key, width]) => (
                            <EvText
                                key={key}
                                label={label}
                                width={width}
                                value={String(selFx[key])}
                                onCommit={(v) => {
                                    const n = parseFloat(v);
                                    if (Number.isFinite(n))
                                        animation.updateFx(selFx.id, {
                                            [key]: key === "scale" ? Math.max(0.01, n) : n,
                                        });
                                }}
                            />
                        ))}
                        <label
                            className="flex items-center gap-1"
                            title="Multiplied onto the effect's colours"
                        >
                            Tint
                            <input
                                type="color"
                                value={selFx.tint || "#ffffff"}
                                onChange={(e) =>
                                    animation.updateFx(selFx.id, {
                                        tint: e.target.value,
                                    })
                                }
                                className="w-6 h-5 bg-transparent p-0 border-0"
                            />
                            {selFx.tint && (
                                <button
                                    className="text-[#b5b0b0]"
                                    title="No tint"
                                    onClick={() =>
                                        animation.updateFx(selFx.id, {
                                            tint: "",
                                        })
                                    }
                                >
                                    ✕
                                </button>
                            )}
                        </label>
                        <button
                            className={`rounded px-2 py-0.5 ${fxPanel ? "bg-[#ffd54f] text-black" : "bg-[#3a3535] text-white"}`}
                            title="Key any parameter of the effect over the clip's time (speed, colour, rate, size...)"
                            onClick={() => setFxPanel((v) => !v)}
                        >
                            ◆ Animate
                        </button>
                        <button
                            className="text-[#e57373] px-1"
                            title="Delete the clip (Delete)"
                            onClick={() => animation.deleteFx(selFx.id)}
                        >
                            ✕
                        </button>
                    </div>
                )}

                {fxPanel && selFx && <ClipParams onClose={() => setFxPanel(false)} />}

                {/* ---------- tracks ---------- */}
                {!collapsed && (
                    <div
                        ref={scrollRef}
                        className={[
                            "flex-1 min-h-0 overflow-auto",
                            posing ? "" : "opacity-60",
                        ].join(" ")}
                    >
                        <div
                            className="relative"
                            style={{
                                width: NAME_W + areaW,
                                minWidth: "100%",
                            }}
                        >
                            {/* ruler */}
                            <div
                                className="sticky top-0 z-20 flex"
                                style={{ height: RULER_H }}
                            >
                                <div
                                    className="sticky left-0 z-30 bg-[#262424] border-b border-r border-[#5a5555] text-[11px] text-[#878080] flex items-center px-2"
                                    style={{ width: NAME_W }}
                                >
                                    Bones
                                </div>
                                <div
                                    ref={rulerRef}
                                    className="relative bg-[#262424] border-b border-[#5a5555] cursor-pointer select-none"
                                    style={{
                                        width: areaW,
                                        ...(ppf >= 6
                                            ? ticks(ppf, "#4a4646")
                                            : {}),
                                    }}
                                    onPointerDown={(e) => {
                                        if (!posing || e.button !== 0) return;
                                        animation.stop();
                                        e.currentTarget.setPointerCapture(
                                            e.pointerId,
                                        );
                                        scrubbing.current = true;
                                        animation.setFrame(
                                            frameAt(e.clientX, e.currentTarget),
                                        );
                                    }}
                                    onPointerMove={(e) => {
                                        if (!scrubbing.current) return;
                                        animation.setFrame(
                                            frameAt(e.clientX, e.currentTarget),
                                        );
                                    }}
                                    onPointerUp={() => {
                                        scrubbing.current = false;
                                    }}
                                    // double-click a time: select every key on that frame
                                    onDoubleClick={(e) => {
                                        if (!posing) return;
                                        animation.selectFrame(
                                            frameAt(e.clientX, e.currentTarget),
                                            e.shiftKey,
                                        );
                                    }}
                                >
                                    {labels.map((f) => (
                                        <span
                                            key={f}
                                            className="absolute top-0 text-[10px] text-[#b5b0b0] pointer-events-none"
                                            style={{
                                                left: PAD + f * ppf + 3,
                                            }}
                                        >
                                            {f}
                                        </span>
                                    ))}
                                    {/* playhead handle */}
                                    <div
                                        className="absolute bottom-0 -translate-x-1/2 bg-[#ff5252] text-white text-[10px] leading-none px-1 py-0.5 rounded-sm pointer-events-none"
                                        style={{ left: PAD + frame * ppf }}
                                    >
                                        {cur}
                                    </div>
                                </div>
                            </div>

                            {/* events */}
                            <div
                                className="flex border-b border-[#3a3737]"
                                style={{ height: EVENT_H }}
                            >
                                <div
                                    className="sticky left-0 z-10 bg-[#2e2c2c] border-r border-[#5a5555] text-xs text-[#4fc3f7] flex items-center justify-between px-2"
                                    style={{ width: NAME_W }}
                                >
                                    <span className="truncate">
                                        ⚑ {firedText || "Events"}
                                    </span>
                                    <button
                                        className="text-[11px] rounded bg-[#3a3535] px-1.5 text-white disabled:opacity-40"
                                        title="Add an event on the playhead"
                                        disabled={!posing}
                                        onClick={() => animation.addEvent()}
                                    >
                                        +
                                    </button>
                                </div>
                                <div
                                    className="relative"
                                    style={{
                                        width: areaW,
                                        ...(ppf >= 6
                                            ? ticks(ppf, "#363333")
                                            : {}),
                                    }}
                                    onPointerDown={(e) => {
                                        if (e.target === e.currentTarget)
                                            animation.selectEvent(null);
                                    }}
                                    onDoubleClick={(e) => {
                                        if (!posing) return;
                                        if (e.target !== e.currentTarget) return;
                                        animation.addEvent(
                                            frameAt(e.clientX, e.currentTarget),
                                        );
                                    }}
                                >
                                    {events.map((ev) => {
                                        const f =
                                            evDrag?.id === ev.id
                                                ? evDrag.frame
                                                : ev.frame;
                                        const on = ev.id === selectedEvent;
                                        return (
                                            <div
                                                key={ev.id}
                                                title={`${ev.name} · frame ${ev.frame}`}
                                                className={[
                                                    "absolute top-1/2 -translate-y-1/2 -translate-x-1/2 z-[7] flex items-center gap-0.5 text-[10px] leading-none whitespace-nowrap select-none",
                                                    posing
                                                        ? "cursor-grab"
                                                        : "",
                                                    on
                                                        ? "text-[#ffd54f]"
                                                        : "text-[#4fc3f7]",
                                                ].join(" ")}
                                                style={{
                                                    left: PAD + f * ppf,
                                                }}
                                                onPointerDown={(e) => {
                                                    if (e.button !== 0) return;
                                                    e.stopPropagation();
                                                    animation.selectEvent(
                                                        ev.id,
                                                    );
                                                    if (!posing) return;
                                                    const lane = e.currentTarget
                                                        .parentElement!;
                                                    e.currentTarget.setPointerCapture(
                                                        e.pointerId,
                                                    );
                                                    setEvDrag({
                                                        id: ev.id,
                                                        frame: ev.frame,
                                                    });
                                                    (
                                                        e.currentTarget as HTMLElement & {
                                                            _lane?: HTMLElement;
                                                        }
                                                    )._lane = lane;
                                                }}
                                                onPointerMove={(e) => {
                                                    const lane = (
                                                        e.currentTarget as HTMLElement & {
                                                            _lane?: HTMLElement;
                                                        }
                                                    )._lane;
                                                    if (!evDrag || !lane) return;
                                                    setEvDrag({
                                                        id: ev.id,
                                                        frame: Math.max(
                                                            0,
                                                            Math.min(
                                                                end,
                                                                frameAt(
                                                                    e.clientX,
                                                                    lane,
                                                                ),
                                                            ),
                                                        ),
                                                    });
                                                }}
                                                onPointerUp={(e) => {
                                                    (
                                                        e.currentTarget as HTMLElement & {
                                                            _lane?: HTMLElement;
                                                        }
                                                    )._lane = undefined;
                                                    if (
                                                        evDrag &&
                                                        evDrag.id === ev.id &&
                                                        evDrag.frame !==
                                                            ev.frame
                                                    )
                                                        animation.updateEvent(
                                                            ev.id,
                                                            {
                                                                frame: evDrag.frame,
                                                            },
                                                        );
                                                    setEvDrag(null);
                                                }}
                                            >
                                                <span>⚑</span>
                                                <span>{ev.name}</span>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* effect clips */}
                            <div
                                className="flex border-b border-[#3a3737]"
                                style={{ height: FX_H * laneCount }}
                            >
                                <div
                                    className="sticky left-0 z-10 bg-[#2e2c2c] border-r border-[#5a5555] text-xs text-[#ff9800] flex items-start justify-between px-2"
                                    style={{ width: NAME_W, paddingTop: (FX_H - 16) / 2 }}
                                >
                                    <span className="truncate">✦ Effects ({laneCount - 1} lanes)</span>
                                    <button
                                        className="text-[11px] rounded bg-[#3a3535] px-1.5 text-white disabled:opacity-40"
                                        title="Start an effect on the playhead (it follows the selected bone)"
                                        disabled={!posing}
                                        onClick={() => animation.addFx()}
                                    >
                                        +
                                    </button>
                                </div>
                                <div
                                    className="relative"
                                    style={{
                                        width: areaW,
                                        backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${FX_H - 1}px, #3a3737 ${FX_H - 1}px, #3a3737 ${FX_H}px)`,
                                    }}
                                    onPointerDown={(e) => {
                                        if (e.target === e.currentTarget)
                                            animation.selectFx(null);
                                    }}
                                    onDoubleClick={(e) => {
                                        if (!posing) return;
                                        if (e.target !== e.currentTarget) return;
                                        const r = e.currentTarget.getBoundingClientRect();
                                        animation.addFx(
                                            frameAt(e.clientX, e.currentTarget),
                                            undefined,
                                            Math.floor((e.clientY - r.top) / FX_H),
                                        );
                                    }}
                                >
                                    {fx.map((c) => {
                                        const f =
                                            fxDrag?.id === c.id
                                                ? fxDrag.frame
                                                : c.frame;
                                        const lane =
                                            fxDrag?.id === c.id
                                                ? fxDrag.lane
                                                : (c.lane ?? 0);
                                        const on = c.id === selectedFx;
                                        const name =
                                            effectList.find(
                                                (e) => e.id === c.effect,
                                            )?.name ?? "(deleted)";
                                        return (
                                            <div
                                                key={c.id}
                                                title={`${name} · frame ${c.frame}`}
                                                className={[
                                                    "absolute -translate-y-1/2 z-[7] flex items-center gap-0.5 text-[10px] leading-none whitespace-nowrap select-none rounded-sm px-1 py-0.5 border",
                                                    posing ? "cursor-grab" : "",
                                                    on
                                                        ? "bg-[#ffd54f] text-black border-white"
                                                        : "bg-[#ff9800]/30 text-[#ffcc80] border-[#ff9800]",
                                                ].join(" ")}
                                                style={{
                                                    left: PAD + f * ppf,
                                                    top: lane * FX_H + FX_H / 2,
                                                    width: Math.max(
                                                        18,
                                                        (fxLen?.id === c.id
                                                            ? fxLen.len
                                                            : extentOf(c)) * ppf,
                                                    ),
                                                    opacity: c.length > 0 ? 1 : 0.8,
                                                }}
                                                onPointerDown={(e) => {
                                                    if (e.button !== 0) return;
                                                    e.stopPropagation();
                                                    animation.selectFx(c.id);
                                                    if (!posing) return;
                                                    e.currentTarget.setPointerCapture(
                                                        e.pointerId,
                                                    );
                                                    setFxDrag({
                                                        id: c.id,
                                                        frame: c.frame,
                                                        lane: c.lane ?? 0,
                                                    });
                                                    fxStart.current = {
                                                        x: e.clientX,
                                                        y: e.clientY,
                                                        frame: c.frame,
                                                        lane: c.lane ?? 0,
                                                    };
                                                }}
                                                onPointerMove={(e) => {
                                                    if (!fxDrag || !fxStart.current)
                                                        return;
                                                    setFxDrag({
                                                        id: c.id,
                                                        lane: Math.max(
                                                            0,
                                                            fxStart.current.lane +
                                                                Math.round(
                                                                    (e.clientY -
                                                                        fxStart.current.y) /
                                                                        FX_H,
                                                                ),
                                                        ),
                                                        frame: Math.max(
                                                            0,
                                                            Math.min(
                                                                end,
                                                                fxStart.current.frame +
                                                                    Math.round(
                                                                        (e.clientX -
                                                                            fxStart
                                                                                .current
                                                                                .x) /
                                                                            ppf,
                                                                    ),
                                                            ),
                                                        ),
                                                    });
                                                }}
                                                onPointerUp={() => {
                                                    if (
                                                        fxDrag &&
                                                        fxDrag.id === c.id &&
                                                        (fxDrag.frame !== c.frame ||
                                                            fxDrag.lane !== (c.lane ?? 0))
                                                    )
                                                        animation.updateFx(c.id, {
                                                            frame: fxDrag.frame,
                                                            lane: fxDrag.lane,
                                                        });
                                                    setFxDrag(null);
                                                    fxStart.current = null;
                                                }}
                                            >
                                                <span className="truncate pr-2">
                                                    ✦ {name}
                                                </span>
                                                {/* keys of this clip */}
                                                {[
                                                    ...new Set(
                                                        FX_PARAMS.flatMap((p) =>
                                                            (c.keys?.[p.key] ?? []).map(
                                                                (k) => k.t,
                                                            ),
                                                        ),
                                                    ),
                                                ].map((kt) => (
                                                    <div
                                                        key={kt}
                                                        className="absolute bottom-0 w-1.5 h-1.5 bg-white border border-black rotate-45 pointer-events-none"
                                                        style={{
                                                            left: kt * ppf - 3,
                                                        }}
                                                    />
                                                ))}
                                                {/* drag the right edge to set how long it plays */}
                                                {posing && (
                                                    <div
                                                        title="Drag to set the duration"
                                                        className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-white/30 hover:bg-white/60"
                                                        onPointerDown={(e) => {
                                                            if (e.button !== 0) return;
                                                            e.stopPropagation();
                                                            animation.selectFx(c.id);
                                                            e.currentTarget.setPointerCapture(
                                                                e.pointerId,
                                                            );
                                                            const len = extentOf(c);
                                                            lenStart.current = {
                                                                x: e.clientX,
                                                                len,
                                                            };
                                                            setFxLen({ id: c.id, len });
                                                        }}
                                                        onPointerMove={(e) => {
                                                            const st = lenStart.current;
                                                            if (!st) return;
                                                            setFxLen({
                                                                id: c.id,
                                                                len: Math.max(
                                                                    1,
                                                                    st.len +
                                                                        Math.round(
                                                                            (e.clientX -
                                                                                st.x) /
                                                                                ppf,
                                                                        ),
                                                                ),
                                                            });
                                                        }}
                                                        onPointerUp={() => {
                                                            if (
                                                                fxLen &&
                                                                fxLen.id === c.id
                                                            )
                                                                animation.updateFx(
                                                                    c.id,
                                                                    { length: fxLen.len },
                                                                );
                                                            lenStart.current = null;
                                                            setFxLen(null);
                                                        }}
                                                    />
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* one row per bone */}
                            {rows.length === 0 && (
                                <div
                                    className="sticky left-0 p-3 text-xs text-[#878080]"
                                    style={{ width: 360 }}
                                >
                                    Add a bone, switch to Pose mode, pose it and
                                    press I.
                                </div>
                            )}
                            {rows.map(({ bone, depth }) => {
                                const keys = tracks[bone.id] ?? [];
                                const isSel = bone.isSelected;
                                return (
                                    <div
                                        key={bone.id}
                                        className="flex border-b border-[#3a3737]"
                                        style={{ height: ROW_H }}
                                    >
                                        <div
                                            className={[
                                                "sticky left-0 z-10 border-r border-[#5a5555] text-xs flex items-center truncate cursor-pointer",
                                                bone.isActive
                                                    ? "bg-[#4c4747] text-white"
                                                    : isSel
                                                      ? "bg-[#403c3c] text-white"
                                                      : "bg-[#2e2c2c] text-[#d0c9c9]",
                                            ].join(" ")}
                                            style={{
                                                width: NAME_W,
                                                paddingLeft: 8 + depth * 10,
                                            }}
                                            onClick={() => bone.select()}
                                        >
                                            <span className="mr-1 text-[#878080]">
                                                {bone.icon ?? "🦴"}
                                            </span>
                                            <span className="truncate">
                                                {bone.name}
                                            </span>
                                        </div>
                                        <div
                                            className="relative"
                                            style={{
                                                width: areaW,
                                                ...(ppf >= 6
                                                    ? ticks(ppf, "#363333")
                                                    : {}),
                                            }}
                                            onPointerDown={(e) =>
                                                startBox(e, bone)
                                            }
                                            onDoubleClick={(e) => {
                                                if (!posing) return;
                                                animation.insertKeyAt(
                                                    bone.id,
                                                    frameAt(
                                                        e.clientX,
                                                        e.currentTarget,
                                                    ),
                                                );
                                            }}
                                        >
                                            {keys.map((k) => {
                                                const id = keyId(
                                                    bone.id,
                                                    k.frame,
                                                );
                                                const sel = selectedSet.has(id);
                                                const f =
                                                    k.frame +
                                                    (sel ? dragDelta : 0);
                                                return (
                                                    <div
                                                        key={k.frame}
                                                        data-key={id}
                                                        title={`${bone.name} · frame ${k.frame} · ${k.interp}`}
                                                        className={[
                                                            "absolute top-1/2 rotate-45 -translate-y-1/2 z-[7] border",
                                                            posing
                                                                ? "cursor-grab"
                                                                : "",
                                                            sel
                                                                ? "bg-[#ffd54f] border-white"
                                                                : "bg-[#d0c9c9] border-[#2e2c2c]",
                                                            k.interp === "step"
                                                                ? "rounded-none"
                                                                : "rounded-[2px]",
                                                        ].join(" ")}
                                                        style={{
                                                            width: 10,
                                                            height: 10,
                                                            left:
                                                                PAD +
                                                                f * ppf -
                                                                5,
                                                        }}
                                                        onPointerDown={(e) => {
                                                            if (
                                                                !posing ||
                                                                e.button !== 0
                                                            )
                                                                return;
                                                            e.stopPropagation();
                                                            if (e.shiftKey)
                                                                animation.selectKey(
                                                                    id,
                                                                    true,
                                                                );
                                                            else if (!sel)
                                                                animation.selectKey(
                                                                    id,
                                                                    false,
                                                                );
                                                            e.currentTarget.setPointerCapture(
                                                                e.pointerId,
                                                            );
                                                            keyDrag.current = {
                                                                startX: e.clientX,
                                                            };
                                                            setDragDelta(0);
                                                        }}
                                                        onPointerMove={(e) => {
                                                            if (
                                                                !keyDrag.current
                                                            )
                                                                return;
                                                            setDragDelta(
                                                                Math.round(
                                                                    (e.clientX -
                                                                        keyDrag
                                                                            .current
                                                                            .startX) /
                                                                        ppf,
                                                                ),
                                                            );
                                                        }}
                                                        onPointerUp={() => {
                                                            if (
                                                                !keyDrag.current
                                                            )
                                                                return;
                                                            keyDrag.current =
                                                                null;
                                                            const d = dragDelta;
                                                            setDragDelta(0);
                                                            if (d)
                                                                animation.moveSelected(
                                                                    d,
                                                                );
                                                        }}
                                                        onDoubleClick={(e) => {
                                                            e.stopPropagation();
                                                            animation.stop();
                                                            animation.setFrame(
                                                                k.frame,
                                                            );
                                                            // ...and pick every key on this frame
                                                            animation.selectFrame(
                                                                k.frame,
                                                                e.shiftKey,
                                                            );
                                                        }}
                                                    />
                                                );
                                            })}
                                        </div>
                                    </div>
                                );
                            })}

                            {/* playhead line */}
                            <div
                                className="absolute w-px bg-[#ff5252] pointer-events-none z-[6]"
                                style={{
                                    left: NAME_W + PAD + frame * ppf,
                                    top: RULER_H,
                                    bottom: 0,
                                }}
                            />
                        </div>
                    </div>
                )}
            </div>

            {box && (
                <div
                    className="fixed pointer-events-none z-50 border border-[#ffd54f] bg-[#ffd54f]/15"
                    style={{
                        left: Math.min(box.x1, box.x2),
                        top: Math.min(box.y1, box.y2),
                        width: Math.abs(box.x2 - box.x1),
                        height: Math.abs(box.y2 - box.y1),
                    }}
                />
            )}

            {exporting && <ExportDialog onClose={() => setExporting(false)} />}
        </div>
    );
}

function parseSel(id: string) {
    const i = id.lastIndexOf("|");
    return { bone: id.slice(0, i), frame: Number(id.slice(i + 1)) };
}

function Btn({
    children,
    onClick,
    disabled,
    active,
    title,
}: {
    children: React.ReactNode;
    onClick: () => void;
    disabled?: boolean;
    active?: boolean;
    title?: string;
}) {
    return (
        <button
            title={title}
            disabled={disabled}
            // keep focus off the button so Space (play / pause) doesn't also "click" it
            onMouseDown={(e) => e.preventDefault()}
            onClick={onClick}
            className={[
                "px-2 py-0.5 rounded text-xs text-white",
                active ? "bg-[#ffd54f] !text-black" : "bg-[#4c4747]",
                disabled ? "opacity-40" : "cursor-pointer hover:bg-[#5d5757]",
            ].join(" ")}
        >
            {children}
        </button>
    );
}

/** Whole-number input: type, Enter / click away applies, Esc cancels. */
function IntField({
    label,
    value,
    onCommit,
    disabled,
}: {
    label: string;
    value: number;
    onCommit: (v: number) => void;
    disabled?: boolean;
}) {
    const [text, setText] = useState(String(value));
    const editing = useRef(false);
    const cancelled = useRef(false);

    useEffect(() => {
        if (!editing.current) setText(String(value));
    });

    const commit = () => {
        editing.current = false;
        if (cancelled.current) {
            cancelled.current = false;
            setText(String(value));
            return;
        }
        const n = parseInt(text, 10);
        if (Number.isFinite(n)) onCommit(n);
        else setText(String(value));
    };

    return (
        <label className="flex items-center gap-1 text-xs text-[#b5b0b0]">
            {label}
            <input
                value={text}
                disabled={disabled}
                inputMode="numeric"
                onChange={(e) => setText(e.target.value)}
                onFocus={() => (editing.current = true)}
                onBlur={commit}
                onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    if (e.key === "Escape") {
                        cancelled.current = true;
                        e.currentTarget.blur();
                    }
                    e.stopPropagation(); // typed keys must not reach Phaser (I, E, Space ...)
                }}
                className="w-12 bg-[#1f1d1d] text-white rounded px-1.5 py-0.5 border border-[#5a5555] focus:border-[#ffd54f] outline-none disabled:opacity-40"
            />
        </label>
    );
}

/** small text box for the event bar: Enter / click away applies, Esc cancels */
function EvText({
    label,
    value,
    width,
    onCommit,
    allowEmpty,
}: {
    label: string;
    value: string;
    width: number;
    onCommit: (v: string) => void;
    allowEmpty?: boolean;
}) {
    const [text, setText] = useState(value);
    const editing = useRef(false);
    const cancelled = useRef(false);
    useEffect(() => {
        if (!editing.current) setText(value);
    });
    return (
        <label className="flex items-center gap-1">
            {label}
            <input
                value={text}
                spellCheck={false}
                style={{ width }}
                className="bg-[#1f1d1d] text-white text-xs rounded px-1 py-0.5 border border-[#5a5555]"
                onChange={(e) => setText(e.target.value)}
                onFocus={() => (editing.current = true)}
                onBlur={() => {
                    editing.current = false;
                    if (cancelled.current) {
                        cancelled.current = false;
                        setText(value);
                    } else if (allowEmpty || text.trim()) onCommit(text);
                    else setText(value);
                }}
                onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    if (e.key === "Escape") {
                        cancelled.current = true;
                        e.currentTarget.blur();
                    }
                    e.stopPropagation();
                }}
            />
        </label>
    );
}
