import { useEffect, useRef, useState } from "react";
import { Btn, Field, Num, inputCls } from "./nla-ui";
import {
    NlaBackground,
    NlaCamera,
    NlaCast,
    NlaKeyPanel,
    NlaOutput,
} from "./NlaPanels";
import { packAnimations } from "../../game/game-components/cast";
import { cameraOf } from "../../export/nla-render";
import { bakedOf, useNlaStore } from "../../store/nla-store";
import { useAnimationStore } from "../../game/game-components/animation";
import { useObjectsStore } from "../../store/object-store";
import { useLayoutStore, clamp } from "../../store/layout-store";
import Resizer from "../Resizer";
import {
    sequenceEnd,
    stripEnd,
    stripLength,
    type NlaTrack,
    type Sequence,
    type Strip,
} from "../../game/game-components/nla";

const HEAD_W = 150;
const ROW_H = 36;
const RULER_H = 22;
const PAD = 10;
const KEY_H = 24;

/** a steady colour per animation name */
const hue = (name: string) => {
    let h = 0;
    for (let i = 0; i < name.length; i++)
        h = (h * 31 + name.charCodeAt(i)) % 360;
    return h;
};

type Drag =
    | { kind: "move"; id: string; x0: number; start0: number; moved: boolean }
    | { kind: "left"; id: string; x0: number; s0: Strip }
    | { kind: "right"; id: string; x0: number; s0: Strip; animEnd: number }
    | {
          kind: "key";
          lane: "actor" | "camera" | "bone";
          id: string;
          x0: number;
          f0: number;
      }
    | { kind: "scrub" };

export default function NlaEditor() {
    const open = useNlaStore((s) => s.open);
    const sequences = useNlaStore((s) => s.sequences);
    const selectedId = useNlaStore((s) => s.selectedId);
    const selectedStrip = useNlaStore((s) => s.selectedStrip);
    const selectedTrack = useNlaStore((s) => s.selectedTrack);
    const frame = useNlaStore((s) => s.frame);
    const playing = useNlaStore((s) => s.playing);
    const keyClip = useNlaStore((s) => s.keyClip);
    const animations = useAnimationStore((s) => s.animations);
    const currentName = useAnimationStore((s) => s.currentName);
    const liveEnd = useAnimationStore((s) => s.end);
    const { inspectorW, timelineH, leftW } = useLayoutStore();
    const layout = useLayoutStore();
    const [ppf, setPpf] = useState(8);
    const [notice, setNotice] = useState("");
    const [tab, setTab] = useState<"strip" | "cast" | "bg" | "out" | "cam">(
        "strip",
    );
    const selectedActor = useNlaStore((s) => s.selectedActor);
    const selectedKey = useNlaStore((s) => s.selectedKey);
    const undoN = useNlaStore((s) => s.undoN);
    const redoN = useNlaStore((s) => s.redoN);
    const rowsRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const drag = useRef<Drag | null>(null);
    const st = () => useNlaStore.getState();

    const seq: Sequence | undefined = sequences.find(
        (q) => q.id === selectedId,
    );

    // keys belong to this panel while it is open (Space plays the sequence, Delete removes the strip)
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            const inField = (e.target as HTMLElement | null)?.tagName?.match(
                /^(INPUT|SELECT|TEXTAREA)$/,
            );
            e.stopImmediatePropagation();
            if (
                (e.ctrlKey || e.metaKey) &&
                !inField &&
                (e.code === "KeyZ" || e.code === "KeyY")
            ) {
                e.preventDefault();
                if (e.code === "KeyY" || e.shiftKey) st().redo();
                else st().undo();
                return;
            }
            if (inField) return;
            if (
                (e.ctrlKey || e.metaKey) &&
                (e.code === "KeyC" || e.code === "KeyV")
            ) {
                // copy / paste the selected key (paste goes on the playhead frame)
                e.preventDefault();
                if (e.code === "KeyC") {
                    if (e.shiftKey || !st().selectedKey) st().copyAllKeys();
                    else st().copyKey();
                } else st().pasteKey();
                return;
            }
            if (e.code === "Space") {
                e.preventDefault();
                if (st().playing) st().stop();
                else st().play();
            } else if (e.code === "Delete" || e.code === "Backspace") {
                const k = st().selectedKey;
                if (k) st().removeKey(k.lane, k.id);
                else if (st().selectedStrip)
                    st().removeStrip(st().selectedStrip!);
            } else if (e.code === "KeyD" && e.shiftKey) {
                if (st().selectedStrip)
                    st().duplicateStrip(st().selectedStrip!);
            } else if (e.code === "ArrowLeft")
                st().setFrame(Math.round(st().frame) - 1);
            else if (e.code === "ArrowRight")
                st().setFrame(Math.round(st().frame) + 1);
            else if (e.code === "KeyS") st().splitStrip();
            else if (e.code === "KeyX")
                st().setAxis(st().axis === "x" ? "free" : "x");
            else if (e.code === "KeyY")
                st().setAxis(st().axis === "y" ? "free" : "y");
            else if (e.code === "KeyC") st().setTool("character");
            else if (e.code === "KeyV") st().setTool("camera");
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [open]);

    // the sequence needs a pose view
    useEffect(() => {
        if (open && useObjectsStore.getState().mode !== "pose")
            useObjectsStore.getState().setMode("pose");
    }, [open]);

    // window-level drag handling for strips / scrubbing
    useEffect(() => {
        if (!open) return;
        const frameAt = (clientX: number) => {
            const r = rowsRef.current?.getBoundingClientRect();
            if (!r) return 0;
            return (clientX - r.left - PAD) / ppf;
        };
        const onMove = (e: PointerEvent) => {
            const d = drag.current;
            const q = st().sequences.find((x) => x.id === st().selectedId);
            if (!d || !q) return;
            if (d.kind === "scrub") {
                st().setFrame(Math.round(frameAt(e.clientX)));
                return;
            }
            const df = (e.clientX - d.x0) / ppf;
            if (d.kind === "key") {
                st().updateKey(d.lane, d.id, {
                    frame: Math.max(0, Math.round(d.f0 + df)),
                });
            } else if (d.kind === "move") {
                const r = rowsRef.current?.getBoundingClientRect();
                const ti = r
                    ? clamp(
                          Math.floor((e.clientY - r.top) / ROW_H),
                          0,
                          q.tracks.length - 1,
                      )
                    : 0;
                const start = Math.max(0, Math.round(d.start0 + df));
                if (st().placeStrip(d.id, q.tracks[ti].id, { start })) {
                    d.moved = true;
                    st().selectTrack(q.tracks[ti].id);
                }
            } else if (d.kind === "left") {
                const s0 = d.s0;
                // trim the start: the strip keeps its speed, so the animation part moves with it
                let dd = Math.round(df);
                dd = Math.max(
                    dd,
                    -Math.floor(s0.start),
                    -Math.floor(s0.inF / s0.speed),
                );
                const inF = s0.inF + dd * s0.speed;
                if (inF >= s0.outF - 0.5) return;
                st().placeStrip(d.id, st().selectedTrack ?? q.tracks[0].id, {
                    start: s0.start + dd,
                    inF,
                });
            } else if (d.kind === "right") {
                const s0 = d.s0;
                const len = Math.max(1, Math.round(stripLength(s0) + df));
                const anim = len * s0.speed; // animation frames covered
                const room = d.animEnd - s0.inF;
                if (s0.repeat <= 1 + 1e-9 && anim <= room + 1e-9) {
                    st().placeStrip(d.id, trackOf(q, d.id), {
                        outF: Math.max(s0.inF + 1, s0.inF + anim),
                        repeat: 1,
                    });
                } else {
                    const outF = s0.repeat > 1 + 1e-9 ? s0.outF : d.animEnd;
                    const span = Math.max(1, outF - s0.inF);
                    st().placeStrip(d.id, trackOf(q, d.id), {
                        outF,
                        repeat: Math.round((anim / span) * 100) / 100,
                    });
                }
            }
        };
        const onUp = () => {
            drag.current = null;
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        return () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
        };
    }, [open, ppf]);

    // hooks must run on every render, so this one sits above the early return below
    const selectedBone = useNlaStore((s) => s.selectedBone);

    if (!open) return null;

    const trackOf = (q: Sequence, stripId: string) =>
        q.tracks.find((t) => t.strips.some((s) => s.id === stripId))?.id ??
        q.tracks[0].id;

    const end = seq ? sequenceEnd(seq) : 0;
    const width = PAD * 2 + Math.max(end + 30, 60) * ppf;
    const names = Object.keys(animations).includes(currentName)
        ? Object.keys(animations)
        : [...Object.keys(animations), currentName];
    const strip = seq?.tracks
        .flatMap((t) => t.strips)
        .find((s) => s.id === selectedStrip);
    const animEndOf = (name: string) =>
        name === currentName ? liveEnd : (animations[name]?.end ?? 1);
    // imported characters play the animations of their own pack
    const castOf = (t?: NlaTrack) =>
        t?.cast ? seq?.cast?.find((c) => c.id === t.cast) : undefined;
    const namesFor = (t?: NlaTrack) => {
        const m = castOf(t);
        return m ? packAnimations(m).map((a) => a.name) : names;
    };
    const animEndFor = (t: NlaTrack | undefined, name: string) => {
        if (name === "") return 100000; // an empty strip can be any length
        const m = castOf(t);
        return m
            ? (packAnimations(m).find((a) => a.name === name)?.end ?? 1)
            : animEndOf(name);
    };
    const selCast =
        seq && selectedActor
            ? seq.cast?.find((c) => c.id === selectedActor)
            : undefined;
    /** the track a new strip goes on: the selected one, else the first of the selected character */
    const addTrackOf =
        seq?.tracks.find((t) => t.id === selectedTrack) ??
        seq?.tracks.find((t) => (t.cast ?? null) === selectedActor);
    /** the key rows above the tracks (the bone row appears while a bone of an imported character is picked) */
    const lanes: ("actor" | "bone" | "camera")[] =
        selCast && selectedBone
            ? ["actor", "bone", "camera"]
            : ["actor", "camera"];
    const stripTrack = strip
        ? seq?.tracks.find((t) => t.strips.some((s) => s.id === strip.id))
        : undefined;
    const stripNames = namesFor(stripTrack);
    const labelStep = ppf >= 14 ? 5 : ppf >= 7 ? 10 : ppf >= 3.5 ? 20 : 50;
    const labels: number[] = [];
    for (let f = 0; f <= Math.max(end + 30, 60); f += labelStep) labels.push(f);

    const patch = (p: Partial<Strip>) => {
        if (!strip) return;
        if (!st().updateStrip(strip.id, p)) {
            setNotice("That would overlap another strip on the track.");
            setTimeout(() => setNotice(""), 2200);
        }
    };

    return (
        <div
            className="absolute bottom-2 z-20"
            style={{ left: leftW, right: inspectorW + 8 }}
            onPointerDown={(e) => e.stopPropagation()}
        >
            <Resizer
                edge="top"
                onDrag={(_, dy) =>
                    layout.set({
                        timelineH: clamp(
                            timelineH - dy,
                            160,
                            window.innerHeight - 120,
                        ),
                    })
                }
            />
            <div
                className="bg-[#2e2c2c] rounded-lg border-2 border-[#ffd54f] flex flex-col overflow-hidden text-white"
                style={{ height: timelineH }}
            >
                {/* ---------- controls ---------- */}
                <div className="flex flex-wrap items-center gap-2 px-2 py-1.5 border-b border-[#5a5555] text-sm">
                    <span className="font-semibold">Movie</span>
                    <select
                        className="bg-[#1f1d1d] text-xs rounded px-1 py-1 border border-[#5a5555]"
                        value={selectedId ?? ""}
                        onChange={(e) => st().select(e.target.value)}
                    >
                        {sequences.map((q) => (
                            <option key={q.id} value={q.id}>
                                {q.name}
                            </option>
                        ))}
                    </select>
                    {seq && (
                        <input
                            className={inputCls + " !w-28"}
                            defaultValue={seq.name}
                            key={seq.id + seq.name}
                            onBlur={(e) =>
                                st().update(seq.id, { name: e.target.value })
                            }
                            onKeyDown={(e) => {
                                if (e.key === "Enter") e.currentTarget.blur();
                                e.stopPropagation();
                            }}
                        />
                    )}
                    <Btn
                        title="Undo (Ctrl+Z)"
                        disabled={!undoN}
                        onClick={() => st().undo()}
                    >
                        undo
                    </Btn>
                    <Btn
                        title="Redo (Ctrl+Shift+Z / Ctrl+Y)"
                        disabled={!redoN}
                        onClick={() => st().redo()}
                    >
                        redo
                    </Btn>
                    <Btn title="New sequence" onClick={() => st().add()}>
                        + new
                    </Btn>
                    <Btn
                        title="Copy this sequence"
                        disabled={!seq}
                        onClick={() => seq && st().duplicate(seq.id)}
                    >
                        duplicate
                    </Btn>
                    <Btn
                        title="Delete this sequence"
                        disabled={!seq}
                        onClick={() => {
                            if (
                                seq &&
                                window.confirm(`Delete sequence "${seq.name}"?`)
                            )
                                st().remove(seq.id);
                        }}
                    >
                        delete
                    </Btn>
                    <span className="w-px h-5 bg-[#5a5555]" />
                    <Btn
                        title="Play the sequence (Space)"
                        active={playing}
                        disabled={!seq}
                        onClick={() => (playing ? st().stop() : st().play())}
                    >
                        {playing ? "■ stop" : "▶ play"}
                    </Btn>
                    <span className="text-xs text-[#c9c3c3] w-20">
                        frame {Math.round(frame)} / {end}
                    </span>
                    {seq && (
                        <>
                            <label className="flex items-center gap-1 text-xs">
                                fps
                                <span className="w-14">
                                    <Num
                                        value={seq.fps}
                                        min={1}
                                        max={240}
                                        onChange={(v) =>
                                            st().update(seq.id, { fps: v })
                                        }
                                    />
                                </span>
                            </label>
                            <label className="flex items-center gap-1 text-xs cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={seq.loop}
                                    onChange={(e) =>
                                        st().update(seq.id, {
                                            loop: e.target.checked,
                                        })
                                    }
                                />
                                loop
                            </label>
                        </>
                    )}
                    <span className="w-px h-5 bg-[#5a5555]" />
                    <button
                        className="text-xs rounded px-2 py-1 bg-[#4c4747] hover:bg-[#5d5757] disabled:opacity-40"
                        disabled={!seq}
                        title="Copy every key (Ctrl+Shift+C)"
                        onClick={() => st().copyAllKeys()}
                    >
                        copy all keys
                    </button>
                    <button
                        className="text-xs rounded px-2 py-1 bg-[#4c4747] hover:bg-[#5d5757] disabled:opacity-40"
                        disabled={!seq || !keyClip}
                        title="Paste the copied keys at the playhead (Ctrl+V)"
                        onClick={() => st().pasteKey()}
                    >
                        paste keys
                    </button>
                    <select
                        className="bg-[#1f1d1d] text-xs rounded px-1 py-1 border border-[#5a5555]"
                        value=""
                        disabled={!seq}
                        title="Add a strip that plays this animation, at the playhead on the selected track"
                        onChange={(e) =>
                            e.target.value && st().addStrip(e.target.value)
                        }
                    >
                        <option value="">+ add strip…</option>
                        {namesFor(addTrackOf).map((n) => (
                            <option key={n} value={n}>
                                {n}
                            </option>
                        ))}
                    </select>
                    <button
                        className="text-xs rounded px-2 py-1 bg-[#4c4747] hover:bg-[#5d5757] disabled:opacity-40"
                        disabled={!seq}
                        title="Add an empty strip (plays no animation) at the playhead on the selected track. Drag its ends to resize it."
                        onClick={() => st().addStrip("")}
                    >
                        + empty strip
                    </button>
                    <Btn
                        title="Copy the selected strip right after itself (Shift+D)"
                        disabled={!strip}
                        onClick={() => strip && st().duplicateStrip(strip.id)}
                    >
                        duplicate strip
                    </Btn>
                    <Btn
                        title="Cut the selected strip in two at the playhead (S)"
                        disabled={!strip}
                        onClick={() => st().splitStrip()}
                    >
                        split
                    </Btn>
                    <Btn
                        title={`Add a track on top${selCast ? ` for ${selCast.name}` : ""}`}
                        disabled={!seq}
                        onClick={() => st().addTrack(selectedActor)}
                    >
                        + track
                    </Btn>
                    <Btn
                        title="Make a normal animation from this sequence (you can edit it, and it exports like any animation)"
                        disabled={!seq || !end}
                        onClick={() => {
                            const n = st().bake();
                            if (n) {
                                setNotice(`Baked to the animation "${n}".`);
                                setTimeout(() => setNotice(""), 3000);
                            }
                        }}
                    >
                        bake to animation
                    </Btn>
                    <label className="flex items-center gap-1 text-xs ml-auto">
                        zoom
                        <input
                            type="range"
                            min={2}
                            max={24}
                            value={ppf}
                            onChange={(e) => setPpf(parseInt(e.target.value))}
                        />
                    </label>
                    {notice && (
                        <span className="text-xs text-[#ffd54f]">{notice}</span>
                    )}
                    <Btn
                        title="Close (back to the timeline)"
                        onClick={() => st().setOpen(false)}
                    >
                        ✕
                    </Btn>
                </div>

                {/* ---------- tracks + inspector ---------- */}
                <div className="flex flex-1 min-h-0">
                    {seq && (
                        <div
                            className="flex flex-col shrink-0 border-r border-[#5a5555]"
                            style={{ width: HEAD_W }}
                        >
                            <div
                                style={{ height: RULER_H }}
                                className="border-b border-[#5a5555]"
                            />
                            {lanes.map((lane) => (
                                <div
                                    key={lane}
                                    className="flex items-center px-2 text-[11px] text-[#c9c3c3] border-b border-[#3a3535] bg-[#262424]"
                                    style={{ height: KEY_H }}
                                    title={
                                        lane === "actor"
                                            ? "Keys that move the whole character (drag it in the camera view)"
                                            : lane === "bone"
                                              ? "Keys that take this bone over from its animation (use the bone tool in the camera view)"
                                              : "Keys of the camera (move / zoom it in the camera view)"
                                    }
                                >
                                    <span className="flex-1 truncate">
                                        {lane === "actor"
                                            ? `🧍 ${selCast?.name ?? "Character"}`
                                            : lane === "bone"
                                              ? `🦴 ${selectedBone}`
                                              : "🎥 Camera"}
                                    </span>
                                    <button
                                        className="text-[11px] px-1.5 rounded bg-[#4a4545] hover:bg-[#5d5757] text-white cursor-pointer"
                                        title="Add a key on the playhead frame with the current values (no dragging needed)"
                                        onClick={() => {
                                            const f = Math.round(st().frame);
                                            if (lane === "actor")
                                                st().setActor(f, {});
                                            else if (
                                                lane === "bone" &&
                                                selectedBone
                                            )
                                                st().setBoneKey(
                                                    f,
                                                    selectedBone,
                                                    {},
                                                );
                                            else if (seq)
                                                st().setCamera(
                                                    f,
                                                    {},
                                                    cameraOf(
                                                        seq,
                                                        bakedOf(seq),
                                                        f,
                                                        seq.width,
                                                        seq.height,
                                                    ),
                                                );
                                        }}
                                    >
                                        + key
                                    </button>
                                </div>
                            ))}
                            <div className="flex-1 overflow-hidden">
                                {seq.tracks.map((t, i) => (
                                    <div
                                        key={t.id}
                                        onClick={() => st().selectTrack(t.id)}
                                        className={`flex items-center gap-1 px-1 border-b border-[#3a3535] cursor-pointer ${
                                            selectedTrack === t.id
                                                ? "bg-[#3a3535]"
                                                : ""
                                        }`}
                                        style={{
                                            height: ROW_H,
                                            borderLeft: t.cast
                                                ? `3px solid hsl(${hue(t.cast)} 55% 55%)`
                                                : undefined,
                                        }}
                                    >
                                        <input
                                            className="bg-transparent text-xs w-full min-w-0 outline-none"
                                            defaultValue={t.name}
                                            key={t.id + t.name}
                                            onBlur={(e) =>
                                                st().updateTrack(t.id, {
                                                    name:
                                                        e.target.value ||
                                                        t.name,
                                                })
                                            }
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter")
                                                    e.currentTarget.blur();
                                                e.stopPropagation();
                                            }}
                                        />
                                        <button
                                            title="Mute the track"
                                            className={`text-[10px] px-1 rounded ${t.mute ? "bg-[#ff5252]" : "bg-[#4a4545]"}`}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                st().updateTrack(t.id, {
                                                    mute: !t.mute,
                                                });
                                            }}
                                        >
                                            M
                                        </button>
                                        <button
                                            title="Move up (up wins over down)"
                                            className="text-[10px] px-1 rounded bg-[#4a4545] disabled:opacity-30"
                                            disabled={i === 0}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                st().moveTrack(t.id, -1);
                                            }}
                                        >
                                            ▲
                                        </button>
                                        <button
                                            title="Delete the track"
                                            className="text-[10px] px-1 rounded bg-[#4a4545] disabled:opacity-30"
                                            disabled={seq.tracks.length <= 1}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                st().removeTrack(t.id);
                                            }}
                                        >
                                            ✕
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    <div
                        ref={scrollRef}
                        className="flex-1 overflow-auto relative"
                    >
                        {seq && (
                            <div
                                style={{ width, minHeight: "100%" }}
                                className="relative"
                            >
                                {/* ruler */}
                                <div
                                    className="sticky top-0 z-10 bg-[#262424] border-b border-[#5a5555] cursor-pointer"
                                    style={{ height: RULER_H, width }}
                                    onPointerDown={(e) => {
                                        const r =
                                            e.currentTarget.getBoundingClientRect();
                                        st().stop();
                                        st().setFrame(
                                            Math.round(
                                                (e.clientX - r.left - PAD) /
                                                    ppf,
                                            ),
                                        );
                                        drag.current = { kind: "scrub" };
                                    }}
                                >
                                    {labels.map((f) => (
                                        <div
                                            key={f}
                                            className="absolute top-0 text-[10px] text-[#878080] border-l border-[#5a5555] pl-0.5 h-full pointer-events-none"
                                            style={{ left: PAD + f * ppf }}
                                        >
                                            {f}
                                        </div>
                                    ))}
                                </div>

                                {/* character + camera keys */}
                                {lanes.map((lane) => (
                                    <div
                                        key={lane}
                                        className="relative border-b border-[#3a3535] bg-[#262424]"
                                        style={{ height: KEY_H, width }}
                                        onPointerDown={() =>
                                            st().selectKey(null)
                                        }
                                    >
                                        <div
                                            className="absolute top-0 bottom-0 w-px bg-[#ff5252] pointer-events-none"
                                            style={{ left: PAD + frame * ppf }}
                                        />
                                        {(lane === "actor"
                                            ? selCast
                                                ? selCast.move
                                                : seq.actor
                                            : lane === "bone"
                                              ? (selCast?.bones?.[
                                                    selectedBone ?? ""
                                                ] ?? [])
                                              : seq.camera
                                        ).map((k) => {
                                            const sel =
                                                selectedKey?.id === k.id;
                                            return (
                                                <div
                                                    key={k.id}
                                                    title={`frame ${k.frame}`}
                                                    className={`absolute top-1/2 w-3 h-3 -translate-x-1/2 -translate-y-1/2 rotate-45 cursor-ew-resize ${
                                                        lane === "actor"
                                                            ? "bg-[#6fc3ff]"
                                                            : lane === "bone"
                                                              ? "bg-[#8be28b]"
                                                              : "bg-[#ff9f6f]"
                                                    } ${sel ? "ring-2 ring-white" : "border border-black"}`}
                                                    style={{
                                                        left:
                                                            PAD + k.frame * ppf,
                                                    }}
                                                    onPointerDown={(e) => {
                                                        e.stopPropagation();
                                                        e.preventDefault();
                                                        st().stop();
                                                        st().selectKey({
                                                            lane,
                                                            id: k.id,
                                                        });
                                                        st().selectStrip(null);
                                                        setTab("strip");
                                                        st().setFrame(k.frame);
                                                        drag.current = {
                                                            kind: "key",
                                                            lane,
                                                            id: k.id,
                                                            x0: e.clientX,
                                                            f0: k.frame,
                                                        };
                                                    }}
                                                />
                                            );
                                        })}
                                    </div>
                                ))}

                                {/* rows */}
                                <div
                                    ref={rowsRef}
                                    className="relative"
                                    style={{ width }}
                                >
                                    {seq.tracks.map((t) => (
                                        <div
                                            key={t.id}
                                            className={`relative border-b border-[#3a3535] ${t.mute ? "opacity-40" : ""}`}
                                            style={{ height: ROW_H }}
                                            onPointerDown={() => {
                                                st().selectTrack(t.id);
                                                st().selectStrip(null);
                                            }}
                                        >
                                            {t.strips.map((s) => {
                                                const known =
                                                    s.anim === ""
                                                        ? true
                                                        : t.cast
                                                          ? !!castOf(t) &&
                                                            packAnimations(
                                                                castOf(t)!,
                                                            ).some(
                                                                (a) =>
                                                                    a.name ===
                                                                    s.anim,
                                                            )
                                                          : !!animations[
                                                                s.anim
                                                            ] ||
                                                            s.anim ===
                                                                currentName;
                                                const x = PAD + s.start * ppf;
                                                const w = Math.max(
                                                    6,
                                                    stripLength(s) * ppf,
                                                );
                                                const h = hue(s.anim);
                                                const sel =
                                                    selectedStrip === s.id;
                                                return (
                                                    <div
                                                        key={s.id}
                                                        title={`${s.anim}  frames ${Math.round(s.inF)}-${Math.round(s.outF)}  ×${s.speed} speed, ${s.repeat} repeat`}
                                                        className={`absolute top-1 bottom-1 rounded overflow-hidden text-[10px] leading-none flex items-center select-none cursor-grab ${
                                                            sel
                                                                ? "ring-2 ring-[#ffd54f]"
                                                                : ""
                                                        } ${s.mute ? "opacity-40" : ""}`}
                                                        style={{
                                                            left: x,
                                                            width: w,
                                                            background: known
                                                                ? `hsl(${h} 45% 38%)`
                                                                : "repeating-linear-gradient(45deg,#7a2a2a,#7a2a2a 6px,#5a1f1f 6px,#5a1f1f 12px)",
                                                            border: `1px solid ${known ? `hsl(${h} 50% 60%)` : "#ff7070"}`,
                                                        }}
                                                        onPointerDown={(e) => {
                                                            e.stopPropagation();
                                                            e.preventDefault();
                                                            st().selectStrip(
                                                                s.id,
                                                            );
                                                            st().selectTrack(
                                                                t.id,
                                                            );
                                                            st().stop();
                                                            drag.current = {
                                                                kind: "move",
                                                                id: s.id,
                                                                x0: e.clientX,
                                                                start0: s.start,
                                                                moved: false,
                                                            };
                                                        }}
                                                    >
                                                        {s.fadeIn > 0 && (
                                                            <div
                                                                className="absolute left-0 top-0 bottom-0 pointer-events-none"
                                                                style={{
                                                                    width: Math.min(
                                                                        w,
                                                                        s.fadeIn *
                                                                            ppf,
                                                                    ),
                                                                    background:
                                                                        "linear-gradient(to top right, rgba(0,0,0,.55) 50%, transparent 50%)",
                                                                }}
                                                            />
                                                        )}
                                                        {s.fadeOut > 0 && (
                                                            <div
                                                                className="absolute right-0 top-0 bottom-0 pointer-events-none"
                                                                style={{
                                                                    width: Math.min(
                                                                        w,
                                                                        s.fadeOut *
                                                                            ppf,
                                                                    ),
                                                                    background:
                                                                        "linear-gradient(to top left, rgba(0,0,0,.55) 50%, transparent 50%)",
                                                                }}
                                                            />
                                                        )}
                                                        <span className="relative px-2 truncate pointer-events-none">
                                                            {s.anim || "empty"}
                                                            {s.repeat !== 1
                                                                ? ` ×${Math.round(s.repeat * 100) / 100}`
                                                                : ""}
                                                            {s.speed !== 1
                                                                ? ` ${s.speed}x`
                                                                : ""}
                                                            {s.blend === "add"
                                                                ? " +"
                                                                : ""}
                                                            {s.reverse
                                                                ? " ◂"
                                                                : ""}
                                                        </span>
                                                        {/* trim handles */}
                                                        <div
                                                            className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40"
                                                            onPointerDown={(
                                                                e,
                                                            ) => {
                                                                e.stopPropagation();
                                                                e.preventDefault();
                                                                st().selectStrip(
                                                                    s.id,
                                                                );
                                                                st().selectTrack(
                                                                    t.id,
                                                                );
                                                                drag.current = {
                                                                    kind: "left",
                                                                    id: s.id,
                                                                    x0: e.clientX,
                                                                    s0: {
                                                                        ...s,
                                                                    },
                                                                };
                                                            }}
                                                        />
                                                        <div
                                                            className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40"
                                                            onPointerDown={(
                                                                e,
                                                            ) => {
                                                                e.stopPropagation();
                                                                e.preventDefault();
                                                                st().selectStrip(
                                                                    s.id,
                                                                );
                                                                st().selectTrack(
                                                                    t.id,
                                                                );
                                                                drag.current = {
                                                                    kind: "right",
                                                                    id: s.id,
                                                                    x0: e.clientX,
                                                                    s0: {
                                                                        ...s,
                                                                    },
                                                                    animEnd:
                                                                        animEndFor(
                                                                            t,
                                                                            s.anim,
                                                                        ),
                                                                };
                                                            }}
                                                        />
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    ))}
                                    {/* playhead */}
                                    <div
                                        className="absolute top-0 bottom-0 w-px bg-[#ff5252] pointer-events-none"
                                        style={{ left: PAD + frame * ppf }}
                                    />
                                </div>
                            </div>
                        )}
                        {!seq && (
                            <div className="p-4 text-sm text-[#878080]">
                                Make a sequence with “+ new”.
                            </div>
                        )}
                    </div>

                    {/* ---------- strip inspector ---------- */}
                    <div className="shrink-0 w-60 border-l border-[#5a5555] p-2 overflow-auto flex flex-col gap-1.5">
                        <div className="flex gap-1 mb-1">
                            <Btn
                                active={tab === "strip"}
                                onClick={() => setTab("strip")}
                            >
                                strip
                            </Btn>
                            <Btn
                                active={tab === "cast"}
                                onClick={() => setTab("cast")}
                            >
                                characters
                            </Btn>
                            <Btn
                                active={tab === "bg"}
                                onClick={() => setTab("bg")}
                            >
                                background
                            </Btn>
                            <Btn
                                active={tab === "cam"}
                                onClick={() => setTab("cam")}
                            >
                                camera
                            </Btn>
                            <Btn
                                active={tab === "out"}
                                onClick={() => setTab("out")}
                            >
                                output
                            </Btn>
                        </div>
                        {tab === "cast" && seq ? (
                            <NlaCast seq={seq} />
                        ) : tab === "cam" && seq ? (
                            <NlaCamera seq={seq} />
                        ) : tab === "bg" && seq ? (
                            <NlaBackground seq={seq} />
                        ) : tab === "out" && seq ? (
                            <NlaOutput seq={seq} />
                        ) : selectedKey && seq ? (
                            <NlaKeyPanel seq={seq} />
                        ) : strip ? (
                            <>
                                <div className="text-xs font-semibold">
                                    Strip
                                </div>
                                <Field label="animation">
                                    <select
                                        className={inputCls}
                                        value={strip.anim}
                                        onChange={(e) =>
                                            patch({
                                                anim: e.target.value,
                                                inF: 0,
                                                outF: Math.max(
                                                    1,
                                                    animEndFor(
                                                        stripTrack,
                                                        e.target.value,
                                                    ),
                                                ),
                                            })
                                        }
                                    >
                                        {strip.anim === "" ? (
                                            <option value="">(empty)</option>
                                        ) : (
                                            !stripNames.includes(
                                                strip.anim,
                                            ) && (
                                                <option value={strip.anim}>
                                                    {strip.anim} (missing)
                                                </option>
                                            )
                                        )}
                                        {stripNames.map((n) => (
                                            <option key={n} value={n}>
                                                {n}
                                            </option>
                                        ))}
                                    </select>
                                </Field>
                                <Field label="start">
                                    <Num
                                        value={strip.start}
                                        min={0}
                                        onChange={(v) => patch({ start: v })}
                                    />
                                </Field>
                                <Field label="from frame">
                                    <Num
                                        value={strip.inF}
                                        min={0}
                                        onChange={(v) => patch({ inF: v })}
                                    />
                                </Field>
                                <Field label="to frame">
                                    <Num
                                        value={strip.outF}
                                        min={1}
                                        onChange={(v) => patch({ outF: v })}
                                    />
                                </Field>
                                <Field label="speed">
                                    <Num
                                        value={strip.speed}
                                        min={0.05}
                                        step={0.1}
                                        onChange={(v) => patch({ speed: v })}
                                    />
                                </Field>
                                <Field label="repeat">
                                    <Num
                                        value={strip.repeat}
                                        min={0.05}
                                        step={0.5}
                                        onChange={(v) => patch({ repeat: v })}
                                    />
                                </Field>
                                <Field label="blend">
                                    <select
                                        className={inputCls}
                                        value={strip.blend}
                                        title="Replace: blend toward this pose. Add: put this motion on top of what is below"
                                        onChange={(e) =>
                                            patch({
                                                blend: e.target
                                                    .value as Strip["blend"],
                                            })
                                        }
                                    >
                                        <option value="replace">Replace</option>
                                        <option value="add">
                                            Add (on top)
                                        </option>
                                    </select>
                                </Field>
                                <Field label="influence">
                                    <Num
                                        value={strip.influence}
                                        min={0}
                                        max={1}
                                        step={0.05}
                                        onChange={(v) =>
                                            patch({ influence: v })
                                        }
                                    />
                                </Field>
                                <Field label="fade in">
                                    <Num
                                        value={strip.fadeIn}
                                        min={0}
                                        onChange={(v) => patch({ fadeIn: v })}
                                    />
                                </Field>
                                <Field label="fade out">
                                    <Num
                                        value={strip.fadeOut}
                                        min={0}
                                        onChange={(v) => patch({ fadeOut: v })}
                                    />
                                </Field>
                                <div className="flex gap-3 text-xs">
                                    <label className="flex items-center gap-1 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={strip.reverse}
                                            onChange={(e) =>
                                                patch({
                                                    reverse: e.target.checked,
                                                })
                                            }
                                        />
                                        reverse
                                    </label>
                                    <label className="flex items-center gap-1 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={strip.mute}
                                            onChange={(e) =>
                                                patch({
                                                    mute: e.target.checked,
                                                })
                                            }
                                        />
                                        mute
                                    </label>
                                </div>
                                <div className="text-[11px] text-[#878080]">
                                    Lasts{" "}
                                    {Math.round(stripLength(strip) * 10) / 10}{" "}
                                    frames, ends at{" "}
                                    {Math.round(stripEnd(strip) * 10) / 10}.
                                </div>
                                <Btn
                                    title="Delete the strip (Delete)"
                                    onClick={() => st().removeStrip(strip.id)}
                                >
                                    delete strip
                                </Btn>
                            </>
                        ) : (
                            <div className="text-xs text-[#878080] leading-relaxed">
                                <p className="mb-2">
                                    Add strips with “+ add strip…”: each plays
                                    one animation. Drag a strip to move it (also
                                    to another track), drag its edges to trim or
                                    loop it.
                                </p>
                                <p className="mb-2">
                                    Tracks higher up win over lower ones.
                                    Overlap two strips on different tracks and
                                    use fade in / out to cross-fade.
                                </p>
                                <p className="mb-2">
                                    Space plays, S splits at the playhead,
                                    Shift+D duplicates, Delete removes the
                                    strip.
                                </p>
                                <p>
                                    The camera view above makes the shot: drag
                                    the character or the camera in it to key
                                    them (blue and orange diamonds). Add
                                    pictures under “background” and export under
                                    “output”.
                                </p>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
