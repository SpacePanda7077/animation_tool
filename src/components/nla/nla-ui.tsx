import { useEffect, useRef, useState } from "react";

export const inputCls =
    "bg-[#1f1d1d] text-white text-xs rounded px-1.5 py-1 border border-[#5a5555] w-full min-w-0";

/** a number box: type, Enter / click away applies. Keys stay out of the editor behind. */
export function Num({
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
    const shown = (v: number) => String(Math.round(v * 1000) / 1000);
    const [text, setText] = useState(shown(value));
    const editing = useRef(false);
    useEffect(() => {
        if (!editing.current) setText(shown(value));
    }, [value]);
    const clampv = (n: number) => Math.max(min ?? -Infinity, Math.min(max ?? Infinity, n));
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
                if (Number.isFinite(n)) onChange(clampv(n));
            }}
            onBlur={() => {
                editing.current = false;
                setText(shown(value));
            }}
            onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                e.stopPropagation();
            }}
        />
    );
}

export const Btn = ({
    children,
    onClick,
    title,
    active,
    disabled,
}: {
    children: React.ReactNode;
    onClick: () => void;
    title?: string;
    active?: boolean;
    disabled?: boolean;
}) => (
    <button
        title={title}
        disabled={disabled}
        onClick={onClick}
        className={`text-xs rounded px-2 py-1 cursor-pointer disabled:opacity-40 disabled:cursor-default ${
            active ? "bg-[#ffd54f] text-black" : "bg-[#3a3535] hover:bg-[#4a4545] text-white"
        }`}
    >
        {children}
    </button>
);

export const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <label className="flex items-center gap-2 text-xs text-[#c9c3c3]">
        <span className="w-20 shrink-0">{label}</span>
        {children}
    </label>
);

