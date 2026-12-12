import { useEffect, useRef, useState } from "react";
import { useEffectsStore } from "../../store/effects-store";
import {
    EFFECT_PRESETS,
    createSim,
    drawEffect,
    type Sim,
    type EffectDef,
} from "../../effects/effect";

type Patch = Partial<Omit<EffectDef, "id">>;

const inputCls =
    "bg-[#1f1d1d] text-white text-xs rounded px-1.5 py-1 border border-[#5a5555] w-full min-w-0";

/** a number box: type, Enter / click away applies. Keys stay out of the editor behind. */
function Num({
    value,
    onChange,
    step = 1,
    min,
    max,
}: {
    value: number;
    onChange: (v: number) => void;
    step?: number;
    min?: number;
    max?: number;
}) {
    const [text, setText] = useState(String(value));
    const editing = useRef(false);
    useEffect(() => {
        if (!editing.current) setText(String(value));
    }, [value]);
    const commit = () => {
        editing.current = false;
        const n = parseFloat(text);
        if (!Number.isFinite(n)) return setText(String(value));
        const c = Math.max(min ?? -Infinity, Math.min(max ?? Infinity, n));
        onChange(c);
        setText(String(c));
    };
    return (
        <input
            className={inputCls}
            type="number"
            step={step}
            value={text}
            onFocus={() => (editing.current = true)}
            onChange={(e) => {
                setText(e.target.value);
                const n = parseFloat(e.target.value);
                if (Number.isFinite(n) && e.target.value !== "")
                    onChange(Math.max(min ?? -Infinity, Math.min(max ?? Infinity, n)));
            }}
            onBlur={commit}
            onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                e.stopPropagation();
            }}
        />
    );
}

function Row({
    label,
    hint,
    children,
}: {
    label: string;
    hint?: string;
    children: React.ReactNode;
}) {
    return (
        <label
            className="grid grid-cols-[96px_1fr] items-center gap-2 text-xs text-[#b5b0b0]"
            title={hint}
        >
            <span>{label}</span>
            <div className="flex gap-1">{children}</div>
        </label>
    );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <div className="flex flex-col gap-1.5">
            <div className="text-[11px] uppercase tracking-wide text-[#878080] mt-1">
                {title}
            </div>
            {children}
        </div>
    );
}

function Params({ e, set }: { e: EffectDef; set: (p: Patch) => void }) {
    const num = (key: keyof EffectDef, step = 1, min?: number, max?: number) => (
        <Num
            value={e[key] as number}
            step={step}
            min={min}
            max={max}
            onChange={(v) => set({ [key]: v } as Patch)}
        />
    );
    const sel = (key: keyof EffectDef, options: [string, string][]) => (
        <select
            className={inputCls}
            value={e[key] as string}
            onChange={(ev) => set({ [key]: ev.target.value } as Patch)}
            onKeyDown={(ev) => ev.stopPropagation()}
        >
            {options.map(([v, l]) => (
                <option key={v} value={v}>
                    {l}
                </option>
            ))}
        </select>
    );
    const color = (key: "colorStart" | "colorEnd") => (
        <input
            type="color"
            className="w-full h-6 bg-transparent p-0 border-0"
            value={e[key]}
            onChange={(ev) => set({ [key]: ev.target.value } as Patch)}
        />
    );
    const check = (key: "loop" | "faceVelocity") => (
        <input
            type="checkbox"
            checked={e[key]}
            onChange={(ev) => set({ [key]: ev.target.checked } as Patch)}
        />
    );
    return (
        <div className="flex flex-col gap-1.5">
            <Row label="Type" hint="Particles: bursts and streams of particles. Trail: a ribbon that follows the emitter's path.">
                {sel("type", [
                    ["particles", "Particles"],
                    ["trail", "Trail"],
                ])}
            </Row>
            {e.type === "trail" ? (
                <>
                    <Section title="Trail">
                        <Row label="Style" hint="Ribbon: a band along the path. Swipe: an edge sweeping through the air (a blade).">
                            {sel("trailStyle", [
                                ["ribbon", "Ribbon"],
                                ["swipe", "Swipe"],
                            ])}
                        </Row>
                        <Row label="Life s" hint="How long a point of the trail lasts: the length of the tail">
                            {num("trailLife", 0.05, 0.01)}
                        </Row>
                        <Row label="Width px" hint="At the newest end. Swipe: the length of the edge, along the emitter's rotation (negative flips it)">
                            {num("trailWidth", 1)}
                        </Row>
                        <Row label="Width at end" hint="Fraction of the width at the oldest end (0 = tapers to a point)">
                            {num("trailWidthEnd", 0.1, 0)}
                        </Row>
                        <Row label="Point spacing" hint="A new point is added once the emitter moved this far. Smaller = smoother, more points.">
                            {num("trailMinDist", 0.5, 0.1)}
                        </Row>
                        <Row label="Duration s" hint="How long it records the path (0 = as long as its clip plays)">
                            {num("duration", 0.1, 0)}
                        </Row>
                    </Section>
                    <Section title="Look">
                        <Row label="Colour">
                            {color("colorStart")}
                            {color("colorEnd")}
                        </Row>
                        <Row label="Alpha" hint="Opacity at the newest and the oldest end">
                            {num("alphaStart", 0.1, 0, 1)}
                            {num("alphaEnd", 0.1, 0, 1)}
                        </Row>
                        <Row label="Blend" hint="Add makes overlapping parts glow">
                            {sel("blend", [
                                ["normal", "Normal"],
                                ["add", "Add (glow)"],
                            ])}
                        </Row>
                    </Section>
                </>
            ) : (
                <>
            <Section title="Emission">
                <Row label="Mode" hint="Burst: all at once. Stream: continuously.">
                    {sel("mode", [
                        ["burst", "Burst"],
                        ["stream", "Stream"],
                    ])}
                </Row>
                {e.mode === "burst" ? (
                    <Row label="Count" hint="Particles in the burst">
                        {num("count", 1, 0, 2000)}
                    </Row>
                ) : (
                    <Row label="Rate /s" hint="Particles per second">
                        {num("rate", 1, 0, 2000)}
                    </Row>
                )}
                <Row
                    label="Duration s"
                    hint="Stream: how long it emits (0 = never stops). Burst: length of a loop cycle (0 = the longest lifetime)."
                >
                    {num("duration", 0.1, 0)}
                </Row>
                <Row label="Loop" hint="Start over when the cycle ends">
                    {check("loop")}
                </Row>
                <Row label="Max alive" hint="Never more than this many at once">
                    {num("maxParticles", 10, 1, 5000)}
                </Row>
            </Section>

            <Section title="Emitter shape">
                <Row label="Shape">
                    {sel("shape", [
                        ["point", "Point"],
                        ["circle", "Circle"],
                        ["rect", "Rectangle"],
                        ["line", "Line"],
                    ])}
                </Row>
                {e.shape !== "point" && (
                    <Row
                        label={
                            e.shape === "circle"
                                ? "Radius"
                                : e.shape === "line"
                                  ? "Length"
                                  : "Width / height"
                        }
                    >
                        {num("shapeW", 1, 0)}
                        {e.shape === "rect" && num("shapeH", 1, 0)}
                    </Row>
                )}
            </Section>

            <Section title="Motion">
                <Row label="Angle °" hint="Centre of the cone. 0 = right, -90 = up, 90 = down">
                    {num("angle", 1)}
                </Row>
                <Row label="Spread °" hint="Total width of the cone. 360 = every direction">
                    {num("spread", 1, 0, 360)}
                </Row>
                <Row label="Speed px/s" hint="Start speed, random between min and max">
                    {num("speedMin", 5, 0)}
                    {num("speedMax", 5, 0)}
                </Row>
                <Row label="Life s" hint="Lifetime, random between min and max">
                    {num("lifeMin", 0.05, 0.01)}
                    {num("lifeMax", 0.05, 0.01)}
                </Row>
                <Row label="Gravity x/y" hint="Acceleration in px/s². Positive y = down">
                    {num("gravityX", 10)}
                    {num("gravityY", 10)}
                </Row>
                <Row label="Drag" hint="Slows particles down (0 = none)">
                    {num("drag", 0.1, 0)}
                </Row>
                <Row
                    label="Space"
                    hint="World: particles stay where they were born when the emitter moves. Local: they move with it."
                >
                    {sel("space", [
                        ["world", "World"],
                        ["local", "Local"],
                    ])}
                </Row>
            </Section>

            <Section title="Look">
                <Row label="Particle">
                    {sel("particle", [
                        ["circle", "Circle"],
                        ["square", "Square"],
                        ["streak", "Streak"],
                    ])}
                </Row>
                <Row label="Size px" hint="Start size, random between min and max (streak: length)">
                    {num("sizeMin", 1, 0)}
                    {num("sizeMax", 1, 0)}
                </Row>
                <Row label="Size at end" hint="Fraction of the start size at the end of life (0 = shrinks away, 2 = doubles)">
                    {num("sizeEnd", 0.1, 0)}
                </Row>
                <Row label="Colour">
                    {color("colorStart")}
                    {color("colorEnd")}
                </Row>
                <Row label="Alpha" hint="Opacity at birth and at death">
                    {num("alphaStart", 0.1, 0, 1)}
                    {num("alphaEnd", 0.1, 0, 1)}
                </Row>
                <Row label="Blend" hint="Add makes overlapping particles glow">
                    {sel("blend", [
                        ["normal", "Normal"],
                        ["add", "Add (glow)"],
                    ])}
                </Row>
                <Row label="Rotation °" hint="Start rotation, random between min and max">
                    {num("rotMin", 5)}
                    {num("rotMax", 5)}
                </Row>
                <Row label="Spin °/s" hint="Rotation speed, random between min and max">
                    {num("spinMin", 10)}
                    {num("spinMax", 10)}
                </Row>
                <Row label="Face motion" hint="Turn each particle to face the way it moves">
                    {check("faceVelocity")}
                </Row>
            </Section>
                </>
            )}
        </div>
    );
}

/** live preview: the effect runs in a canvas; click to place + replay, or let the emitter follow the mouse */
function Preview({ def }: { def: EffectDef }) {
    const ref = useRef<HTMLCanvasElement>(null);
    const wrap = useRef<HTMLDivElement>(null);
    const defRef = useRef(def);
    defRef.current = def;
    const simRef = useRef<Sim | null>(null);
    const origin = useRef<{ x: number; y: number } | null>(null);
    const [paused, setPaused] = useState(false);
    const [follow, setFollow] = useState(false);
    const [speed, setSpeed] = useState(1);
    const [bg, setBg] = useState("#1b1919");
    const [alive, setAlive] = useState(0);
    // trails need movement to show anything: the emitter moves on its own unless you take over
    const [auto, setAuto] = useState(def.type === "trail");
    useEffect(() => setAuto(def.type === "trail"), [def.id, def.type]);
    const flags = useRef({ paused, follow, speed, bg, auto });
    flags.current = { paused, follow, speed, bg, auto };
    const clock = useRef(0);
    const prevO = useRef<{ x: number; y: number; rot: number } | null>(null);

    // a new effect (or a changed emission mode) starts clean; other edits apply live
    useEffect(() => {
        simRef.current = createSim(def, 7);
    }, [def.id, def.mode, def.type]);

    useEffect(() => {
        const canvas = ref.current!;
        const box = wrap.current!;
        let raf = 0;
        let last = performance.now();
        let lastCount = -1;
        const fit = () => {
            const dpr = window.devicePixelRatio || 1;
            canvas.width = Math.max(1, Math.floor(box.clientWidth * dpr));
            canvas.height = Math.max(1, Math.floor(box.clientHeight * dpr));
        };
        fit();
        const ro = new ResizeObserver(fit);
        ro.observe(box);
        const frame = (now: number) => {
            raf = requestAnimationFrame(frame);
            const dt = Math.min(0.05, (now - last) / 1000);
            last = now;
            const ctx = canvas.getContext("2d")!;
            const dpr = window.devicePixelRatio || 1;
            const w = canvas.width / dpr;
            const h = canvas.height / dpr;
            const base = origin.current ?? { x: w / 2, y: h / 2 };
            let o: { x: number; y: number; rot?: number } = base;
            if (flags.current.auto && !flags.current.follow) {
                if (!flags.current.paused) clock.current += dt * flags.current.speed;
                const c = clock.current;
                const rx = Math.min(w, h) * 0.28;
                o = {
                    x: base.x + Math.cos(c * 2.2) * rx * 1.3,
                    y: base.y + Math.sin(c * 3.3) * rx * 0.55,
                };
            }
            // face the way the emitter is moving (swipes follow it)
            const pv = prevO.current;
            const rot =
                pv && Math.hypot(o.x - pv.x, o.y - pv.y) > 0.5
                    ? Math.atan2(o.y - pv.y, o.x - pv.x)
                    : (pv?.rot ?? 0);
            prevO.current = { x: o.x, y: o.y, rot };
            o = { ...o, rot };
            const sim = simRef.current;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.globalAlpha = 1;
            ctx.globalCompositeOperation = "source-over";
            ctx.fillStyle = flags.current.bg;
            ctx.fillRect(0, 0, w, h);
            // crosshair at the emitter
            ctx.strokeStyle = "rgba(255,255,255,0.18)";
            ctx.beginPath();
            ctx.moveTo(o.x - 10, o.y);
            ctx.lineTo(o.x + 10, o.y);
            ctx.moveTo(o.x, o.y - 10);
            ctx.lineTo(o.x, o.y + 10);
            ctx.stroke();
            if (!sim) return;
            sim.def = defRef.current;
            if (!flags.current.paused) sim.step(dt * flags.current.speed, o);
            drawEffect(ctx, sim, o);
            if (sim.particles.length !== lastCount) {
                lastCount = sim.particles.length;
                setAlive(lastCount);
            }
        };
        raf = requestAnimationFrame(frame);
        return () => {
            cancelAnimationFrame(raf);
            ro.disconnect();
        };
    }, []);

    const pos = (e: React.PointerEvent) => {
        const r = ref.current!.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const replay = () => {
        simRef.current?.reset();
        setPaused(false);
    };
    const btn =
        "text-xs rounded bg-[#3a3535] hover:bg-[#4a4545] text-white px-2 py-1";
    return (
        <div className="flex flex-col flex-1 min-w-0 min-h-0">
            <div className="flex items-center gap-2 px-2 py-1.5 border-b border-[#5a5555] text-xs text-[#b5b0b0] flex-wrap">
                <button className={btn} onClick={replay}>
                    ↻ Replay
                </button>
                <button className={btn} onClick={() => setPaused((p) => !p)}>
                    {paused ? "▶ Play" : "⏸ Pause"}
                </button>
                <label className="flex items-center gap-1">
                    Speed
                    <select
                        className="bg-[#1f1d1d] text-white rounded px-1 py-0.5 border border-[#5a5555]"
                        value={speed}
                        onChange={(e) => setSpeed(parseFloat(e.target.value))}
                    >
                        <option value={1}>1×</option>
                        <option value={0.5}>½×</option>
                        <option value={0.25}>¼×</option>
                    </select>
                </label>
                <label className="flex items-center gap-1" title="Move the emitter with the mouse to see how World / Local space behave">
                    <input
                        type="checkbox"
                        checked={follow}
                        onChange={(e) => setFollow(e.target.checked)}
                    />
                    Follow mouse
                </label>
                <label className="flex items-center gap-1" title="The emitter moves along a path by itself (needed to see a trail)">
                    <input
                        type="checkbox"
                        checked={auto}
                        onChange={(e) => setAuto(e.target.checked)}
                    />
                    Auto move
                </label>
                <label className="flex items-center gap-1">
                    Background
                    <input
                        type="color"
                        value={bg}
                        onChange={(e) => setBg(e.target.value)}
                        className="w-6 h-5 bg-transparent p-0 border-0"
                    />
                </label>
                <span className="ml-auto">{alive} alive</span>
            </div>
            <div ref={wrap} className="relative flex-1 min-h-0">
                <canvas
                    ref={ref}
                    className="absolute inset-0 w-full h-full cursor-crosshair"
                    onPointerDown={(e) => {
                        origin.current = pos(e);
                        if (!flags.current.follow) replay();
                    }}
                    onPointerMove={(e) => {
                        if (flags.current.follow) origin.current = pos(e);
                    }}
                />
                <div className="absolute left-2 bottom-1 text-[11px] text-[#878080] pointer-events-none">
                    Click to place the emitter and replay
                </div>
            </div>
        </div>
    );
}

export default function EffectDesigner() {
    const open = useEffectsStore((s) => s.open);
    const effects = useEffectsStore((s) => s.effects);
    const selectedId = useEffectsStore((s) => s.selectedId);
    const st = useEffectsStore.getState;
    const [preset, setPreset] = useState("blank");

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") st().setOpen(false);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open]);

    if (!open) return null;
    const sel = effects.find((e) => e.id === selectedId) ?? null;

    return (
        <div
            className="fixed inset-0 z-[60] bg-[#262424] text-white flex flex-col"
            onPointerDown={(e) => e.stopPropagation()}
        >
            <div className="flex items-center gap-3 px-3 py-2 border-b border-[#5a5555]">
                <div className="font-semibold">✨ Effect designer</div>
                <div className="text-xs text-[#878080]">
                    Effects are saved with the project and exported as data your game recreates.
                </div>
                <button
                    className="ml-auto text-sm rounded bg-[#3a3535] hover:bg-[#4a4545] px-3 py-1"
                    onClick={() => st().setOpen(false)}
                >
                    ✕ Close
                </button>
            </div>
            <div className="flex flex-1 min-h-0">
                {/* list */}
                <div className="w-52 shrink-0 border-r border-[#5a5555] flex flex-col min-h-0">
                    <div className="p-2 flex gap-1 border-b border-[#5a5555]">
                        <select
                            className={inputCls}
                            value={preset}
                            onChange={(e) => setPreset(e.target.value)}
                        >
                            {Object.entries(EFFECT_PRESETS).map(([k, p]) => (
                                <option key={k} value={k}>
                                    {p.label}
                                </option>
                            ))}
                        </select>
                        <button
                            className="text-xs rounded bg-[#ffd54f] text-black px-2 whitespace-nowrap"
                            onClick={() => st().add(preset)}
                        >
                            + New
                        </button>
                    </div>
                    <div className="flex-1 overflow-auto">
                        {effects.length === 0 && (
                            <div className="p-3 text-xs text-[#878080]">
                                No effects yet. Pick a starting point above and press + New.
                            </div>
                        )}
                        {effects.map((e) => (
                            <div
                                key={e.id}
                                onClick={() => st().select(e.id)}
                                className={[
                                    "px-3 py-1.5 text-sm cursor-pointer flex items-center gap-1",
                                    e.id === selectedId
                                        ? "bg-[#4c4747]"
                                        : "hover:bg-[#333030]",
                                ].join(" ")}
                            >
                                <span className="truncate flex-1">{e.name}</span>
                                <button
                                    title="Duplicate"
                                    className="text-xs text-[#b5b0b0]"
                                    onClick={(ev) => {
                                        ev.stopPropagation();
                                        st().duplicate(e.id);
                                    }}
                                >
                                    ⧉
                                </button>
                                <button
                                    title="Delete"
                                    className="text-xs text-[#e57373]"
                                    onClick={(ev) => {
                                        ev.stopPropagation();
                                        st().remove(e.id);
                                    }}
                                >
                                    ✕
                                </button>
                            </div>
                        ))}
                    </div>
                </div>

                {sel ? (
                    <>
                        <Preview def={sel} />
                        <div className="w-80 shrink-0 border-l border-[#5a5555] overflow-auto p-3 flex flex-col gap-2">
                            <Row label="Name" hint="What your game asks for. Unique.">
                                <NameBox
                                    key={sel.id}
                                    value={sel.name}
                                    onCommit={(v) => st().update(sel.id, { name: v })}
                                />
                            </Row>
                            <Params e={sel} set={(p) => st().update(sel.id, p)} />
                        </div>
                    </>
                ) : (
                    <div className="flex-1 flex items-center justify-center text-sm text-[#878080]">
                        Create or pick an effect on the left.
                    </div>
                )}
            </div>
        </div>
    );
}

function NameBox({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
    const [text, setText] = useState(value);
    const editing = useRef(false);
    useEffect(() => {
        if (!editing.current) setText(value);
    }, [value]);
    return (
        <input
            className={inputCls}
            value={text}
            spellCheck={false}
            onFocus={() => (editing.current = true)}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
                editing.current = false;
                if (text.trim()) onCommit(text);
                else setText(value);
            }}
            onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                e.stopPropagation();
            }}
        />
    );
}
