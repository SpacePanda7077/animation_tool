import { useEffect, useRef, useState } from "react";
import {
    animation,
    useAnimationStore,
    type FxClip,
} from "../../game/game-components/animation";
import { useEffectsStore } from "../../store/effects-store";
import {
    FX_PARAMS,
    paramAt,
    type Key,
    type ParamInfo,
} from "../../effects/clip";

const inputCls =
    "bg-[#1f1d1d] text-white text-xs rounded px-1.5 py-1 border border-[#5a5555] w-full min-w-0";

function NumBox({
    value,
    info,
    onCommit,
}: {
    value: number;
    info: ParamInfo;
    onCommit: (v: number) => void;
}) {
    const shown = String(Math.round(value * 1000) / 1000);
    const [text, setText] = useState(shown);
    const editing = useRef(false);
    useEffect(() => {
        if (!editing.current) setText(shown);
    }, [shown]);
    const apply = (raw: string) => {
        const n = parseFloat(raw);
        if (!Number.isFinite(n) || raw === "") return false;
        onCommit(Math.max(info.min ?? -Infinity, Math.min(info.max ?? Infinity, n)));
        return true;
    };
    return (
        <input
            className={inputCls}
            type="number"
            step={info.step}
            value={text}
            onFocus={() => (editing.current = true)}
            onChange={(e) => {
                setText(e.target.value);
                apply(e.target.value);
            }}
            onBlur={() => {
                editing.current = false;
                if (!apply(text)) setText(shown);
            }}
            onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                e.stopPropagation();
            }}
        />
    );
}

/** every effect parameter of the selected clip, with a key button: key a value at the playhead and it animates */
export default function ClipParams({ onClose }: { onClose: () => void }) {
    const fx = useAnimationStore((s) => s.fx);
    const selectedFx = useAnimationStore((s) => s.selectedFx);
    const frame = useAnimationStore((s) => s.frame);
    const effects = useEffectsStore((s) => s.effects);
    const [onlyKeyed, setOnlyKeyed] = useState(false);
    const clip = fx.find((c) => c.id === selectedFx);
    const def = clip && effects.find((e) => e.id === clip.effect);
    if (!clip || !def) return null;

    const rel = frame - clip.frame;
    const t = Math.max(0, Math.round(rel));
    const before = rel < -0.5;
    const keysOf = (k: string): Key[] => clip.keys?.[k] ?? [];
    const setKeys = (k: string, list: Key[]) => {
        const keys = { ...(clip.keys ?? {}) };
        if (list.length) keys[k] = list.sort((a, b) => a.t - b.t);
        else delete keys[k];
        animation.updateFx(clip.id, { keys });
    };
    const upsert = (k: string, v: number | string) =>
        setKeys(k, [...keysOf(k).filter((q) => q.t !== t), { t, v }]);

    const setValue = (p: ParamInfo, v: number | string) => {
        if (keysOf(p.key).length) {
            if (!before) upsert(p.key, v);
            return;
        }
        if (p.scope === "clip") {
            animation.updateFx(clip.id, { [p.key]: v } as Partial<FxClip>);
        } else {
            animation.updateFx(clip.id, {
                overrides: { ...(clip.overrides ?? {}), [p.key]: v },
            });
        }
    };
    const toggleKey = (p: ParamInfo) => {
        if (before) return;
        const has = keysOf(p.key).some((q) => q.t === t);
        if (has) setKeys(p.key, keysOf(p.key).filter((q) => q.t !== t));
        else upsert(p.key, paramAt(clip, def, p.key, t));
    };
    const reset = (p: ParamInfo) => {
        const keys = { ...(clip.keys ?? {}) };
        delete keys[p.key];
        const overrides = { ...(clip.overrides ?? {}) };
        delete overrides[p.key];
        animation.updateFx(clip.id, { keys, overrides });
    };

    const groups: Record<string, ParamInfo[]> = {};
    const TRAIL_KEYS = new Set([
        "trailWidth",
        "trailWidthEnd",
        "trailLife",
        "colorStart",
        "colorEnd",
        "alphaStart",
        "alphaEnd",
    ]);
    for (const p of FX_PARAMS) {
        // a trail has its own few parameters; particles don't have the trail ones
        if (def.type === "trail") {
            if (p.scope === "effect" && !TRAIL_KEYS.has(p.key)) continue;
        } else if (p.group === "Trail") continue;
        const touched =
            keysOf(p.key).length > 0 || clip.overrides?.[p.key] !== undefined;
        if (onlyKeyed && !touched) continue;
        (groups[p.group] ??= []).push(p);
    }

    return (
        <div
            className="fixed right-3 top-16 z-[55] w-[360px] max-h-[78vh] overflow-auto rounded-lg border-2 border-[#878080] bg-[#2e2c2c] text-white shadow-xl"
            onPointerDown={(e) => e.stopPropagation()}
        >
            <div className="sticky top-0 z-10 bg-[#2e2c2c] border-b border-[#5a5555] px-3 py-2 flex flex-col gap-1">
                <div className="flex items-center gap-2">
                    <div className="font-semibold text-sm truncate">
                        ◆ Animate · {def.name}
                    </div>
                    <button
                        className="ml-auto text-xs rounded bg-[#3a3535] hover:bg-[#4a4545] px-2 py-0.5"
                        onClick={onClose}
                    >
                        ✕
                    </button>
                </div>
                <div className="text-[11px] text-[#b5b0b0]">
                    {before
                        ? "Move the playhead onto the clip to key values."
                        : `Playhead: ${t} frames into the clip. Press ◇ to key a value here, then move the playhead and change it.`}
                </div>
                <label className="flex items-center gap-1 text-[11px] text-[#b5b0b0]">
                    <input
                        type="checkbox"
                        checked={onlyKeyed}
                        onChange={(e) => setOnlyKeyed(e.target.checked)}
                    />
                    Only parameters I changed
                </label>
            </div>
            <div className="p-3 flex flex-col gap-3">
                {Object.entries(groups).map(([name, list]) => (
                    <div key={name} className="flex flex-col gap-1">
                        <div className="text-[11px] uppercase tracking-wide text-[#878080]">
                            {name}
                        </div>
                        {list.map((p) => {
                            const keys = keysOf(p.key);
                            const atKey = keys.some((q) => q.t === t);
                            const changed =
                                keys.length > 0 ||
                                clip.overrides?.[p.key] !== undefined;
                            const v = paramAt(clip, def, p.key, t);
                            return (
                                <div
                                    key={p.key}
                                    className="grid grid-cols-[104px_1fr_26px_20px] items-center gap-1.5 text-xs text-[#b5b0b0]"
                                    title={p.hint}
                                >
                                    <span
                                        className={changed ? "text-[#ffd54f]" : ""}
                                    >
                                        {p.label}
                                    </span>
                                    {p.kind === "color" ? (
                                        <input
                                            type="color"
                                            className="w-full h-6 bg-transparent p-0 border-0"
                                            value={
                                                String(v) ||
                                                "#ffffff"
                                            }
                                            onChange={(e) =>
                                                setValue(p, e.target.value)
                                            }
                                        />
                                    ) : (
                                        <NumBox
                                            value={Number(v)}
                                            info={p}
                                            onCommit={(n) => setValue(p, n)}
                                        />
                                    )}
                                    <button
                                        title={
                                            atKey
                                                ? "Remove the key at the playhead"
                                                : "Key this value at the playhead"
                                        }
                                        className={[
                                            "text-sm leading-none",
                                            atKey
                                                ? "text-[#ffd54f]"
                                                : keys.length
                                                  ? "text-[#ff9800]"
                                                  : "text-[#878080]",
                                        ].join(" ")}
                                        onClick={() => toggleKey(p)}
                                    >
                                        {atKey ? "◆" : keys.length ? "◈" : "◇"}
                                    </button>
                                    <button
                                        title="Reset to the effect's own value (removes keys)"
                                        className={`text-xs ${changed ? "text-[#b5b0b0]" : "opacity-0 pointer-events-none"}`}
                                        onClick={() => reset(p)}
                                    >
                                        ↺
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                ))}
            </div>
        </div>
    );
}
