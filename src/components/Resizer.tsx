/**
 * A thin strip on a panel's edge. Drag it: onDrag gets how far the mouse moved since the last call.
 * `edge` says where the strip sits in its (positioned) parent.
 */
export default function Resizer({
    edge,
    onDrag,
}: {
    edge: "left" | "right" | "top" | "bottom";
    onDrag: (dx: number, dy: number) => void;
}) {
    const horizontal = edge === "left" || edge === "right";
    const place = {
        left: "left-0 top-0 h-full w-1.5 -translate-x-1/2",
        right: "right-0 top-0 h-full w-1.5 translate-x-1/2",
        top: "top-0 left-0 w-full h-1.5 -translate-y-1/2",
        bottom: "bottom-0 left-0 w-full h-1.5 translate-y-1/2",
    }[edge];
    return (
        <div
            className={`absolute z-20 ${place} hover:bg-[#ffd54f]/60 active:bg-[#ffd54f] ${
                horizontal ? "cursor-ew-resize" : "cursor-ns-resize"
            }`}
            onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId))
                    onDrag(e.movementX, e.movementY);
            }}
        />
    );
}
