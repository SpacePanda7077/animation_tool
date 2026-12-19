import { useIkPickStore, confirmIkPick } from "../store/ik-pick-store";

/** the panel that guides adding an IK: click a target bone, optionally a pole bone, then Create */
export default function IkPickPanel() {
    const s = useIkPickStore();
    if (!s.active) return null;
    if (!s.upper)
        return (
            <div className="fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[360px] rounded-md bg-[#1f1d1d] border border-[#5a5555] p-3 flex flex-col gap-2 text-white shadow-lg">
                <div className="text-sm font-semibold">Add IK</div>
                <div className="text-xs text-[#ff8a80]">{s.hint}</div>
                <button
                    className="self-end px-3 py-1 text-xs rounded bg-[#1f1d1d] border border-[#5a5555]"
                    onClick={() => s.cancel()}
                >
                    OK
                </button>
            </div>
        );
    const slotBtn = (slot: "target" | "pole", label: string, value: string | null, empty: string) => (
        <div
            className={[
                "flex items-center gap-2 px-2 py-1 rounded border",
                s.slot === slot ? "border-[#ffd54f] bg-[#2a2620]" : "border-[#5a5555]",
            ].join(" ")}
        >
            <button
                className="w-24 text-left text-xs font-semibold text-white"
                onClick={() => s.setSlot(slot)}
                title="Click a bone in the viewport to fill this"
            >
                {s.slot === slot ? "▶ " : ""}
                {label}
            </button>
            <span className="flex-1 text-xs text-[#c9c4c4]">{value ?? empty}</span>
            {value !== null && (
                <button className="text-xs opacity-70 hover:opacity-100" onClick={() => s.clear(slot)}>
                    ✕
                </button>
            )}
        </div>
    );
    return (
        <div
            className="fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[360px] rounded-md bg-[#1f1d1d] border border-[#5a5555] p-3 flex flex-col gap-2 text-white shadow-lg"
            onKeyDown={(e) => e.stopPropagation()}
        >
            <div className="text-sm font-semibold">Add IK</div>
            <div className="text-[11px] text-[#878080]">
                Chain: {s.upper?.name} → {s.lower?.name}. Click a bone in the viewport to fill the highlighted slot.
            </div>
            {slotBtn("target", "Target", s.target?.name ?? null, "click the bone the chain should reach (empty = a new one)")}
            {slotBtn("pole", "Pole (optional)", s.pole?.name ?? null, "click a bone the knee / elbow bends toward (empty = a new one)")}
            {s.hint && <div className="text-[11px] text-[#ff8a80]">{s.hint}</div>}
            <div className="flex gap-2 justify-end">
                <button
                    className="px-3 py-1 text-xs rounded bg-[#1f1d1d] border border-[#5a5555]"
                    onClick={() => s.cancel()}
                >
                    Cancel
                </button>
                <button
                    className="px-3 py-1 text-xs rounded bg-[#ffd54f] text-black font-semibold"
                    onClick={() => confirmIkPick()}
                >
                    Create IK
                </button>
            </div>
        </div>
    );
}
