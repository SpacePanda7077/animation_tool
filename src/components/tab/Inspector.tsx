import { useEffect, useRef, useState } from "react";
import { isRoot, Obj, useObjectsStore } from "../../store/object-store";
import { Rect } from "../../game/game-components/objects/objetcs/Rect";
import { Sprite } from "../../game/game-components/objects/objetcs/Sprite";
import { Mesh } from "../../game/game-components/objects/objetcs/Mesh";
import { deleteObject } from "../../game/game-components/objects/delete";
import { Bone } from "../../game/game-components/objects/objetcs/Bone";
import {
    isPicked,
    pickFromList,
} from "../../game/game-components/objects/list-select";
import { IKConstraint } from "../../game/game-components/ik";
import { EventBus } from "../../game/EventBus";
import {
    animation,
    useAnimationStore,
} from "../../game/game-components/animation";
import { useMeshEditStore, type MeshTool } from "../../store/mesh-edit-store";
import {
    boneColor,
    cssColor,
} from "../../game/game-components/objects/objetcs/mesh-tools";
import { useViewStore } from "../../store/view-store";
import { clamp, useLayoutStore } from "../../store/layout-store";
import Resizer from "../Resizer";
import { useBendyStore, MAX_SEGMENTS } from "../../store/bendy-store";
import { canResegment, resegmentChain } from "../../game/game-components/bendy";

const fmt = (v: number) => String(Math.round(v * 100) / 100);
/** wrap degrees into -180..180 for display */
const wrapDeg = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const toDeg = (rad: number) => (rad * 180) / Math.PI;

export default function Inspector() {
    const tab = useViewStore((s) => s.tab);
    const setTab = useViewStore((s) => s.setTab);
    const editing = useMeshEditStore((s) => s.target);
    const placing = useBendyStore((s) => s.phase) !== "off";
    const layout = useLayoutStore();
    const { inspectorW, inspectorSplit } = layout;
    const box = useRef<HTMLDivElement>(null);

    // starting to edit a mesh opens the Mesh tab; the bendy bone tool lives on the other one
    useEffect(() => {
        if (editing) setTab("mesh");
    }, [editing, setTab]);
    useEffect(() => {
        if (placing) setTab("inspector");
    }, [placing, setTab]);

    const tabButton = (id: "inspector" | "mesh", label: string) => (
        <button
            onClick={() => setTab(id)}
            className={[
                "flex-1 py-1.5 text-sm cursor-pointer",
                tab === id
                    ? "bg-[#ffd54f] text-black"
                    : "bg-[#3a3737] text-white hover:bg-[#4c4747]",
            ].join(" ")}
        >
            {label}
        </button>
    );

    return (
        <div
            className="absolute top-0 left-full -translate-x-full h-full flex justify-center items-center"
            style={{ width: inspectorW }}
        >
            <Resizer
                edge="left"
                onDrag={(dx) =>
                    layout.set({
                        inspectorW: clamp(
                            inspectorW - dx,
                            200,
                            window.innerWidth - 300,
                        ),
                    })
                }
            />
            <div
                ref={box}
                className="bg-[#2e2c2c] w-full h-[99%] rounded-lg flex flex-col border-2 border-[#878080] overflow-hidden"
            >
                <div className="flex border-b-2 border-[#878080]">
                    {tabButton("inspector", "Inspector")}
                    {tabButton("mesh", "Mesh")}
                </div>
                {tab === "inspector" ? (
                    <>
                        <div
                            className="min-h-0 overflow-y-auto p-3"
                            style={{ flex: `${inspectorSplit} 1 0` }}
                        >
                            <Layers />
                        </div>
                        <div
                            title="Drag to resize"
                            className="h-1.5 shrink-0 bg-[#878080] cursor-ns-resize hover:bg-[#ffd54f]"
                            onPointerDown={(e) => {
                                e.preventDefault();
                                e.currentTarget.setPointerCapture(e.pointerId);
                            }}
                            onPointerMove={(e) => {
                                if (
                                    !e.currentTarget.hasPointerCapture(
                                        e.pointerId,
                                    )
                                )
                                    return;
                                const h = box.current?.clientHeight || 1;
                                layout.set({
                                    inspectorSplit: clamp(
                                        inspectorSplit + e.movementY / h,
                                        0.1,
                                        0.9,
                                    ),
                                });
                            }}
                        />
                        <div
                            style={{ flex: `${1 - inspectorSplit} 1 0` }}
                            className="min-h-0 overflow-y-auto p-3 flex flex-col gap-3"
                        >
                            <BendyPanel />
                            <Properties />
                        </div>
                    </>
                ) : (
                    <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-3">
                        <MeshTab />
                    </div>
                )}
            </div>
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* The Mesh tab: the editor, or the options of the selected mesh        */
/* ------------------------------------------------------------------ */

function MeshTab() {
    const editing = useMeshEditStore((s) => s.target);
    const selected = useObjectsStore((s) => s.selected);
    const objects = useObjectsStore((s) => s.objects);
    useObjectsStore((s) => s.version);

    if (editing) return <MeshEditPanel />;
    if (selected instanceof Mesh) return <MeshOptions mesh={selected} />;

    const meshes = objects.filter(
        (o): o is Mesh => o instanceof Mesh && o.alive,
    );
    return (
        <div className="flex flex-col gap-2">
            <div className="text-xs text-[#b5b0b0]">
                {meshes.length
                    ? "Pick a mesh:"
                    : "No meshes yet. Select a sprite and press M."}
            </div>
            {meshes.map((m) => (
                <button
                    key={m.id}
                    className={`${MESH_BUTTON} text-left`}
                    onClick={() => m.select()}
                >
                    🕸️ {m.name}
                </button>
            ))}
        </div>
    );
}

function MeshOptions({ mesh }: { mesh: Mesh }) {
    return (
        <Group label={`Mesh: ${mesh.name}`}>
            <Info label="Texture" value={mesh.textureKey} />
            <Info label="Vertices" value={String(mesh.vertices.length)} />
            <Info
                label="Bound to"
                value={
                    mesh.boundBoneCount > 0
                        ? `${mesh.boundBoneCount} bone(s)`
                        : "nothing (rigid)"
                }
            />
            {mesh.outline.length === 0 && (
                <label className="col-span-2 flex items-center gap-2 text-xs text-[#b5b0b0]">
                    <input
                        type="checkbox"
                        checked={mesh.trim}
                        onChange={(e) =>
                            mesh.inSetup(() => mesh.setTrim(e.target.checked))
                        }
                    />
                    Trim transparent areas
                </label>
            )}
            <button
                className="col-span-2 text-xs rounded bg-[#ffd54f] text-black px-2 py-1"
                onClick={() => useMeshEditStore.getState().begin(mesh)}
            >
                Edit mesh
            </button>
            <div className="col-span-2 text-[11px] text-[#878080]">
                Bones of this mesh (coloured on the canvas)
            </div>
            <BoneList mesh={mesh} />
            <BindToChain mesh={mesh} />
            <label className="col-span-2 flex items-center gap-2 text-xs text-[#b5b0b0]">
                <input
                    type="checkbox"
                    checked={mesh.smooth}
                    onChange={(e) =>
                        mesh.inSetup(() => mesh.setSmooth(e.target.checked))
                    }
                />
                Smooth bend (2 or more bones)
            </label>
            <details className="col-span-2 text-[11px] text-[#878080]">
                <summary className="cursor-pointer hover:text-[#b5b0b0]">
                    Optional: uniform grid
                </summary>
                <div className="mt-1 flex flex-col gap-1">
                    <div className="grid grid-cols-2 gap-2">
                        <NumberField
                            label="Columns"
                            value={mesh.cols}
                            onCommit={(v) =>
                                mesh.inSetup(() => mesh.setGrid(v, mesh.rows))
                            }
                        />
                        <NumberField
                            label="Rows"
                            value={mesh.rows}
                            onCommit={(v) =>
                                mesh.inSetup(() => mesh.setGrid(mesh.cols, v))
                            }
                        />
                    </div>
                    <div>
                        Use <b>Edit mesh</b> to draw or trace an outline. A
                        uniform grid replaces it and unbinds the mesh.
                    </div>
                </div>
            </details>
        </Group>
    );
}

/* ------------------------------------------------------------------ */
/* Bendy bone tool (two points + number of segments)                    */
/* ------------------------------------------------------------------ */

function BendyPanel() {
    const phase = useBendyStore((s) => s.phase);
    const segments = useBendyStore((s) => s.segments);
    const { end, setSegments } = useBendyStore.getState();
    if (phase === "off") return null;

    const hint =
        phase === "first"
            ? "Click the first point."
            : phase === "second"
              ? "Click the second point. The dots show where the segments will meet."
              : "Change the number of segments until it feels right, then press Done.";

    return (
        <div className="flex flex-col gap-2 rounded border border-[#ffd54f] p-2">
            <div className="flex items-center justify-between">
                <div className="text-xs text-white">Bendy bone</div>
                <button
                    className="text-xs rounded bg-[#4c4747] hover:bg-[#5d5757] text-white px-2 py-1"
                    onClick={end}
                    title="Enter / Esc"
                >
                    {phase === "adjust" ? "Done" : "Cancel"}
                </button>
            </div>
            <div className="text-xs text-[#b5b0b0]">{hint}</div>
            <NumberField
                label={`Segments (1–${MAX_SEGMENTS})`}
                value={segments}
                onCommit={(v) => setSegments(v)}
            />
            <div className="text-[11px] text-[#878080]">
                Hold Ctrl to snap points to the grid. Every segment is a normal
                bone: rotate them in pose mode and the chain bends.
            </div>
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* Mesh editing (vertices)                                             */
/* ------------------------------------------------------------------ */

const MESH_BUTTON =
    "text-xs rounded bg-[#4c4747] hover:bg-[#5d5757] text-white px-2 py-1 disabled:opacity-40";
const MESH_BUTTON_ON = "text-xs rounded bg-[#ffd54f] text-black px-2 py-1";

const TOOL_HELP: Record<MeshTool, string> = {
    modify: "Drag a vertex to move it. Double click deletes it. Right click switches tool.",
    create: "Click to add a vertex. Drag to draw an edge, from and to any vertex, the outline or an empty spot. Shift: no snapping on press, straight line while dragging. Double click deletes a vertex.",
    delete: "Click a vertex or an orange edge to remove it.",
    new: "Click around the picture. Click the first point or press Enter: the mesh is generated. Backspace removes the last point.",
    bind: "Click a bone on the canvas to bind or unbind it. Pies show how much each bone pulls a vertex.",
    paint: "Pick a bone below, then drag over vertices to give it more weight. Hold Shift for less.",
    pose: "The mouse moves bones again: bend them to test the mesh, then pick another tool.",
};

/** the bones of a mesh with their colours; click one to paint it */
function BoneList({ mesh }: { mesh: Mesh }) {
    const brushBone = useMeshEditStore((s) => s.brushBone);
    const editing = useMeshEditStore((s) => s.target) === mesh;
    const bones = mesh.boundBones();
    if (!bones.length)
        return (
            <div className="col-span-2 text-[11px] text-[#878080]">
                No bones bound.
            </div>
        );
    return (
        <div className="col-span-2 flex flex-col gap-1">
            {bones.map((b, i) => (
                <div
                    key={b.id}
                    onClick={() =>
                        editing
                            ? useMeshEditStore.getState().set({ brushBone: b })
                            : b.select()
                    }
                    className={[
                        "flex items-center gap-2 rounded px-2 py-1 text-xs text-white cursor-pointer",
                        editing && brushBone === b
                            ? "bg-[#4c4747] border border-[#ffd54f]"
                            : "bg-[#3a3737] border border-transparent",
                    ].join(" ")}
                >
                    <span
                        className="inline-block w-3 h-3 rounded-full"
                        style={{ background: cssColor(boneColor(i)) }}
                    />
                    <span className="flex-1 truncate">{b.name}</span>
                    {editing && (
                        <button
                            title="Unbind"
                            onClick={(e) => {
                                e.stopPropagation();
                                useMeshEditStore.getState().toggleBone(b);
                            }}
                            className="opacity-60 hover:opacity-100"
                        >
                            ✕
                        </button>
                    )}
                </div>
            ))}
        </div>
    );
}

function MeshEditPanel() {
    const {
        target,
        tool,
        draft,
        detail,
        perBone,
        showTriangles,
        dotSize,
        brushSize,
        brushStrength,
        notice,
        end,
        setTool,
        set,
        finishOutline,
        generate,
        trace,
        reset,
        cut,
    } = useMeshEditStore();
    useObjectsStore((s) => s.version); // vertices change -> refresh
    const posing = useObjectsStore((s) => s.mode) === "pose";
    if (!target) return null;

    const tab = (id: MeshTool, label: string) => (
        <button
            className={tool === id ? MESH_BUTTON_ON : MESH_BUTTON}
            onClick={() => setTool(id)}
        >
            {label}
        </button>
    );
    const bones = target.boundBones().length;
    const weightTools = tool === "bind" || tool === "paint";

    return (
        <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
                <div className="text-xs text-white truncate">
                    Editing mesh: {target.name}
                </div>
                <button className={MESH_BUTTON} onClick={end} title="Esc">
                    Done
                </button>
            </div>

            <div className="text-[11px] text-[#878080]">Mesh</div>
            <div className="flex flex-wrap gap-1">
                {tab("modify", "Modify")}
                {tab("create", "Create")}
                {tab("delete", "Delete")}
                {!posing && tab("new", "New outline")}
                {posing && tab("pose", "Move bones")}
            </div>
            {posing && (
                <div className="text-[11px] text-[#ffd54f]">
                    Pose mode: click on the bent picture, the change goes into
                    the mesh itself (it is not an animation key). Draw new
                    outlines in setup mode.
                </div>
            )}
            <div className="flex flex-wrap gap-1">
                <button
                    className={MESH_BUTTON}
                    onClick={trace}
                    title="Draw the outline for me, around the visible part of the picture"
                >
                    Trace
                </button>
                <button
                    className={MESH_BUTTON}
                    onClick={generate}
                    title="Keep the outline and fill it again"
                >
                    Generate
                </button>
                <button
                    className={MESH_BUTTON}
                    onClick={reset}
                    title="Back to four corners"
                >
                    Reset
                </button>
            </div>

            <div className="text-[11px] text-[#878080]">Bones and weights</div>
            <div className="flex flex-wrap gap-1">
                {tab("bind", "Bind bones")}
                {tab("paint", "Paint")}
                <button
                    className={MESH_BUTTON}
                    disabled={!bones}
                    onClick={() => target.inSetup(() => target.autoWeights())}
                    title="Work the weights out from where the bones are"
                >
                    Auto
                </button>
                <button
                    className={MESH_BUTTON}
                    onClick={() =>
                        target.inSetup(() => {
                            // the selected bones, or the whole skeleton when none is selected
                            const picked = [...Bone.selection];
                            target.autoWeightsFromBones(
                                picked.length ? picked : [...Bone.all],
                            );
                        })
                    }
                    title="Auto weights from the skeleton: binds the selected bones (all bones when none is selected) and weights every vertex to the closest ones, then smooths. Tweak with Paint / Smooth."
                >
                    Auto (skeleton)
                </button>
                <button
                    className={MESH_BUTTON}
                    disabled={!bones}
                    onClick={() =>
                        target.inSetup(() => target.smoothAllWeights())
                    }
                >
                    Smooth
                </button>
            </div>

            <div className="text-[11px] text-white">{TOOL_HELP[tool]}</div>

            {tool === "new" && (
                <button
                    className={MESH_BUTTON}
                    disabled={draft.length < 3}
                    onClick={finishOutline}
                >
                    Close outline ({draft.length} points)
                </button>
            )}

            {!weightTools && (
                <NumberField
                    label="Detail (0-10)"
                    value={detail}
                    onCommit={(v) =>
                        set({
                            detail: Math.max(0, Math.min(10, Math.round(v))),
                        })
                    }
                />
            )}

            {weightTools && (
                <>
                    <BoneList mesh={target} />
                    {tool === "paint" && (
                        <div className="grid grid-cols-2 gap-2">
                            <NumberField
                                label="Brush size"
                                value={brushSize}
                                onCommit={(v) =>
                                    set({ brushSize: Math.max(5, v) })
                                }
                            />
                            <NumberField
                                label="Strength %"
                                value={brushStrength * 100}
                                onCommit={(v) =>
                                    set({
                                        brushStrength:
                                            Math.max(1, Math.min(100, v)) / 100,
                                    })
                                }
                            />
                        </div>
                    )}
                    <label className="flex items-center gap-2 text-xs text-[#b5b0b0]">
                        <input
                            type="checkbox"
                            checked={target.smooth}
                            disabled={bones < 2}
                            onChange={(e) =>
                                target.inSetup(() =>
                                    target.setSmooth(e.target.checked),
                                )
                            }
                        />
                        Smooth bend (ignores painted weights)
                    </label>
                    <NumberField
                        label="Segments per bone"
                        value={perBone}
                        onCommit={(v) =>
                            set({
                                perBone: Math.max(
                                    1,
                                    Math.min(12, Math.round(v)),
                                ),
                            })
                        }
                    />
                    <button
                        className={MESH_BUTTON}
                        disabled={!bones}
                        onClick={cut}
                        title="Re-cut the inside of the outline into slices across the bones (replaces the inner vertices)"
                    >
                        Cut segments along bones
                    </button>
                </>
            )}

            <label className="flex items-center gap-2 text-xs text-[#b5b0b0]">
                <input
                    type="checkbox"
                    checked={showTriangles}
                    onChange={(e) => set({ showTriangles: e.target.checked })}
                />
                Show triangles
            </label>
            <label className="flex items-center gap-2 text-xs text-[#b5b0b0]">
                Point size
                <input
                    type="range"
                    min={0.4}
                    max={2}
                    step={0.1}
                    value={dotSize}
                    onChange={(e) => set({ dotSize: Number(e.target.value) })}
                    onKeyDown={(e) => e.stopPropagation()}
                    className="flex-1 min-w-0"
                />
            </label>
            <div className="text-[11px] text-[#878080]">
                {target.vertices.length} vertices ({target.outline.length} on
                the outline), {target.indices.length / 3} triangles
            </div>
            {notice && <div className="text-[11px] text-white">{notice}</div>}
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* Top: hierarchy + layers                                              */
/* ------------------------------------------------------------------ */

type Zone = "before" | "after" | "inside";

function Layers() {
    const objects = useObjectsStore((s) => s.objects);
    const selected = useObjectsStore((s) => s.selected);
    const selectedIK = useObjectsStore((s) => s.selectedIK);
    const reorderRect = useObjectsStore((s) => s.reorderRect);
    const attachRect = useObjectsStore((s) => s.attachRect);
    const reparentBone = useObjectsStore((s) => s.reparentBone);
    const unparent = useObjectsStore((s) => s.unparent);
    const setup = useObjectsStore((s) => s.mode) === "setup"; // hierarchy edits are setup-only
    useObjectsStore((s) => s.version); // hierarchy / visibility changes bump the version

    const dragRef = useRef<Obj | null>(null);
    const [dragging, setDragging] = useState<Obj | null>(null);
    const [drop, setDrop] = useState<{ target: Obj; zone: Zone } | null>(null);

    const reset = () => {
        dragRef.current = null;
        setDragging(null);
        setDrop(null);
    };

    // bones first (they are always in front), then free rects in layer order
    const rootBones = objects.filter((o) => o instanceof Bone && isRoot(o));
    const rootRects = objects.filter((o) => o instanceof Rect && isRoot(o));

    /** things shown under a bone: child bones, then the rects it controls (front rect first) */
    const childrenOf = (o: Obj): Obj[] => {
        if (!(o instanceof Bone)) return [];
        const rects = o.attachments
            .filter((a): a is Rect => a instanceof Rect)
            .sort((a, b) => objects.indexOf(a) - objects.indexOf(b));
        // a stale link (a bone that was moved or deleted) must not show the same bone twice
        const kids = o.children.filter((c) => c.alive && c.parent === o);
        return [...kids, ...rects];
    };

    const onDragOver = (e: React.DragEvent<HTMLDivElement>, target: Obj) => {
        const d = dragRef.current;
        let zone: Zone | null = null;

        if (d && d !== target) {
            if (target instanceof Bone) {
                // drop a rect or a bone ON a bone to put it under that bone
                if (setup) {
                    if (d instanceof Rect && d.parentBone !== target)
                        zone = "inside";
                    else if (
                        d instanceof Bone &&
                        d.parent !== target &&
                        !target.isDescendantOf(d)
                    )
                        zone = "inside";
                }
            } else if (d instanceof Rect) {
                // drop a rect above / below another rect: layer order, and (setup) its bone group
                const box = e.currentTarget.getBoundingClientRect();
                zone =
                    (e.clientY - box.top) / box.height < 0.5
                        ? "before"
                        : "after";
            }
        }

        if (!zone) {
            setDrop(null);
            return;
        }
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (drop?.target !== target || drop.zone !== zone)
            setDrop({ target, zone });
    };

    const onDrop = (e: React.DragEvent<HTMLDivElement>, target: Obj) => {
        e.preventDefault();
        e.stopPropagation();
        const d = dragRef.current;
        if (d && drop && drop.target === target) {
            if (drop.zone === "inside" && target instanceof Bone) {
                if (d instanceof Rect) attachRect(d, target);
                else if (d instanceof Bone) reparentBone(d, target);
            } else if (
                drop.zone !== "inside" &&
                d instanceof Rect &&
                target instanceof Rect
            )
                reorderRect(d, target, drop.zone);
        }
        reset();
    };

    const renderNode = (o: Obj, depth: number): React.ReactNode => {
        const isDrop = drop?.target === o && dragging !== o;
        return (
            <div key={o.id}>
                <div
                    draggable
                    onClick={(e) =>
                        pickFromList(o, e.ctrlKey || e.metaKey || e.shiftKey)
                    }
                    onDragStart={(e) => {
                        e.stopPropagation();
                        dragRef.current = o;
                        setDragging(o);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", o.id); // needed by Firefox
                    }}
                    onDragOver={(e) => onDragOver(e, o)}
                    onDrop={(e) => onDrop(e, o)}
                    onDragEnd={reset}
                    style={{ marginLeft: depth * 16 }}
                    className={[
                        "px-3 py-1.5 rounded-md text-white cursor-grab select-none border-2 text-sm flex items-center gap-2",
                        selected === o || isPicked(o)
                            ? "bg-[#4c4747]"
                            : "bg-[#3a3737]",
                        dragging === o ? "opacity-40" : "",
                        o.visible ? "" : "text-[#878080]",
                        isDrop && drop?.zone === "inside"
                            ? "border-[#ffd54f]"
                            : "border-transparent",
                        isDrop && drop?.zone === "before"
                            ? "!border-t-[#ffd54f]"
                            : "",
                        isDrop && drop?.zone === "after"
                            ? "!border-b-[#ffd54f]"
                            : "",
                    ].join(" ")}
                >
                    <span className="text-[#878080]">
                        {o instanceof Bone
                            ? "🦴"
                            : o instanceof Mesh
                              ? "🕸️"
                              : o instanceof Sprite
                                ? "🖼"
                                : "▭"}
                    </span>
                    <span className="flex-1 truncate">{o.name}</span>
                    {selected instanceof Mesh &&
                        o instanceof Bone &&
                        selected.boundBones().includes(o) && (
                            <span
                                title={`Bound to ${selected.name}`}
                                className="inline-block w-3 h-3 rounded-full"
                                style={{
                                    background: cssColor(
                                        boneColor(
                                            selected.boundBones().indexOf(o),
                                        ),
                                    ),
                                }}
                            />
                        )}
                    {selected instanceof Bone &&
                        o instanceof Mesh &&
                        o.boundBones().includes(selected) && (
                            <span
                                title={`Follows ${selected.name}`}
                                className="text-[10px] text-[#ffd54f]"
                            >
                                ● bound
                            </span>
                        )}
                    <button
                        title={o.visible ? "Hide" : "Show"}
                        draggable={false}
                        onClick={(e) => {
                            e.stopPropagation();
                            o.setVisible(!o.visible);
                        }}
                        className={o.visible ? "opacity-90" : "opacity-30"}
                    >
                        👁
                    </button>
                    {o instanceof Rect && (
                        <button
                            title={
                                o.noPick
                                    ? "Locked: canvas clicks go through it. Click to unlock"
                                    : "Lock: stop canvas clicks from picking it"
                            }
                            draggable={false}
                            onClick={(e) => {
                                e.stopPropagation();
                                o.setNoPick(!o.noPick);
                            }}
                            className={o.noPick ? "opacity-90" : "opacity-30"}
                        >
                            {o.noPick ? "🔒" : "🔓"}
                        </button>
                    )}
                    <button
                        title={
                            o instanceof Bone
                                ? "Delete this bone and the bones below it (Ctrl+Z to undo)"
                                : "Delete (Ctrl+Z to undo)"
                        }
                        draggable={false}
                        disabled={!setup}
                        onClick={(e) => {
                            e.stopPropagation();
                            deleteObject(o);
                        }}
                        className="opacity-60 hover:opacity-100 disabled:opacity-20"
                    >
                        ✕
                    </button>
                </div>
                <div className="flex flex-col gap-1 mt-1">
                    {childrenOf(o).map((c) => renderNode(c, depth + 1))}
                </div>
            </div>
        );
    };

    /** an IK, then its target and pole (named objects: find them in the game by these names) */
    const ikRow = (
        key: string,
        icon: string,
        label: string,
        depth: number,
        active: boolean,
        onClick: () => void,
        onDelete?: () => void,
        eye?: { hidden: boolean; toggle: () => void },
    ) => (
        <div
            key={key}
            onClick={onClick}
            style={{ marginLeft: depth * 16 }}
            className={[
                "px-3 py-1.5 rounded-md text-white cursor-pointer select-none border-2 border-transparent text-sm flex items-center gap-2",
                active ? "bg-[#4c4747]" : "bg-[#3a3737]",
            ].join(" ")}
        >
            <span className="text-[#878080]">{icon}</span>
            <span className="flex-1 truncate">{label}</span>
            {eye && (
                <button
                    title={
                        eye.hidden ? "Show in the editor" : "Hide in the editor"
                    }
                    onClick={(e) => {
                        e.stopPropagation();
                        eye.toggle();
                    }}
                    className={
                        eye.hidden
                            ? "opacity-40 hover:opacity-100"
                            : "opacity-80 hover:opacity-100"
                    }
                >
                    {eye.hidden ? "🚫" : "👁"}
                </button>
            )}
            {onDelete && (
                <button
                    title="Delete this IK"
                    onClick={(e) => {
                        e.stopPropagation();
                        onDelete();
                    }}
                    className="opacity-60 hover:opacity-100"
                >
                    ✕
                </button>
            )}
        </div>
    );
    const iks = IKConstraint.all;

    const dragNested = setup && dragging !== null && !isRoot(dragging);

    // dragging an image onto a bone that is far up or down the list: the list scrolls when the pointer is near its
    // top / bottom edge (dragover keeps firing, so it keeps going) and the mouse wheel scrolls it too
    const rootEl = useRef<HTMLDivElement>(null);
    const scroller = () =>
        rootEl.current?.closest<HTMLElement>(".overflow-y-auto") ?? null;
    const autoScroll = (e: React.DragEvent) => {
        const sc = scroller();
        if (!sc || !dragRef.current) return;
        const box = sc.getBoundingClientRect();
        const edge = Math.min(64, box.height / 3);
        const top = e.clientY - box.top;
        const bottom = box.bottom - e.clientY;
        if (top < edge) sc.scrollTop -= Math.ceil(((edge - top) / edge) * 18);
        else if (bottom < edge)
            sc.scrollTop += Math.ceil(((edge - bottom) / edge) * 18);
    };
    useEffect(() => {
        if (!dragging) return;
        const onWheel = (e: WheelEvent) => {
            const sc = scroller();
            if (sc) sc.scrollTop += e.deltaY;
        };
        window.addEventListener("wheel", onWheel, { passive: true });
        return () => window.removeEventListener("wheel", onWheel);
    }, [dragging]);

    return (
        <div
            ref={rootEl}
            onDragOver={autoScroll}
            className="flex flex-col gap-1 min-h-full"
        >
            <div className="text-xs text-[#878080] mb-1">
                Bones are always in front. Rectangles and sprites: top = front,
                drag to reorder. In setup mode, drop a bone, rectangle or sprite
                onto a bone to put it under that bone; dropping one above or
                below another puts it in that one's group.
            </div>
            {rootBones.map((o) => renderNode(o, 0))}
            {iks.map((c) => (
                <div key={c.id} className="flex flex-col gap-1">
                    {ikRow(
                        c.id,
                        "🦾",
                        c.name,
                        0,
                        selectedIK?.ik === c && selectedIK.part === "ik",
                        () => c.select("ik"),
                        () => EventBus.emit("delete-ik", c.id),
                    )}
                </div>
            ))}
            {rootRects.map((o) => renderNode(o, 0))}

            {/* empty space at the bottom: drop here to take an item out of its hierarchy */}
            <div
                className={[
                    "flex-1 min-h-10 rounded-md text-xs flex items-center justify-center text-[#878080]",
                    dragNested ? "border-2 border-dashed border-[#878080]" : "",
                ].join(" ")}
                onDragOver={(e) => {
                    if (setup && dragRef.current && !isRoot(dragRef.current)) {
                        e.preventDefault();
                        setDrop(null);
                    }
                }}
                onDrop={(e) => {
                    e.preventDefault();
                    const d = dragRef.current;
                    if (setup && d && !isRoot(d)) unparent(d);
                    reset();
                }}
            >
                {dragNested ? "Drop here to unparent" : ""}
            </div>
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* Bottom: properties of the selected object                            */
/* ------------------------------------------------------------------ */

function Properties() {
    const selected = useObjectsStore((s) => s.selected);
    const selectedIK = useObjectsStore((s) => s.selectedIK);
    const unparent = useObjectsStore((s) => s.unparent);
    const posing = useObjectsStore((s) => s.mode) === "pose";
    useObjectsStore((s) => s.version); // re-render whenever the game object changes

    if (selectedIK) {
        const { ik, part } = selectedIK;
        if (part === "ik") {
            return (
                <div className="flex flex-col gap-3">
                    <NameField
                        key={ik.id}
                        value={ik.name}
                        onCommit={(v) => ik.setName(v)}
                    />
                    <Group label="Chain">
                        <Info label="Upper bone" value={ik.boneA.name} />
                        <Info label="Lower bone" value={ik.boneB.name} />
                        {ik.mid.length > 0 && (
                            <Info
                                label="Chain"
                                value={`${ik.chain.length} bones (tail / cape style, the pole is not used)`}
                            />
                        )}
                    </Group>
                    <label className="flex items-center gap-2 text-xs text-white select-none">
                        <input
                            type="checkbox"
                            checked={ik.targetHidden && ik.poleHidden}
                            onChange={(e) => {
                                ik.setTargetHidden(e.target.checked);
                                ik.setPoleHidden(e.target.checked);
                            }}
                        />
                        Hide target and pole in the editor
                    </label>
                    <Group label="Objects (names used in your game)">
                        <Info label="Target" value={ik.targetName} />
                        <Info label="Pole" value={ik.poleName} />
                    </Group>
                    <div className="text-[11px] text-[#878080]">
                        In Phaser: hero.getIKTarget("{ik.targetName}") and
                        hero.getIKPole("{ik.poleName}") give you objects the
                        chain follows.
                    </div>
                </div>
            );
        }
        return null; // a target / pole is a bone now: select it in the bone list
    }

    if (!selected) {
        return <div className="text-xs text-[#878080]">Nothing selected.</div>;
    }

    if (selected instanceof Bone) {
        const b = selected;
        return (
            <div className="flex flex-col gap-3">
                <NameField
                    key={b.id}
                    value={b.name}
                    onCommit={(v) => b.setName(v)}
                />

                <Group label="Colour">
                    <div className="flex items-center gap-2 text-xs text-[#c9c4c4]">
                        <input
                            type="color"
                            key={b.id + String(b.color)}
                            defaultValue={
                                "#" +
                                b.displayColor.toString(16).padStart(6, "0")
                            }
                            onChange={(e) =>
                                b.setColor(
                                    parseInt(e.target.value.slice(1), 16),
                                )
                            }
                            className="w-8 h-6 bg-transparent border border-[#5a5555] rounded"
                        />
                        <button
                            className="px-2 py-0.5 rounded bg-[#1f1d1d] border border-[#5a5555] disabled:opacity-40"
                            disabled={b.color === null}
                            onClick={() => b.setColor(null)}
                            title="Back to the automatic colour (L blue, R red, centre green)"
                        >
                            Auto
                        </button>
                        <span>
                            {b.color === null
                                ? b.side
                                    ? `auto (${b.side})`
                                    : "auto (centre)"
                                : "custom"}
                        </span>
                    </div>
                </Group>

                <Group label="Pivot (world)">
                    <NumberField
                        label="X"
                        value={b.pivot.x}
                        disabled={!b.canMovePivot}
                        onCommit={(v) => b.setPivot(v, b.pivot.y)}
                    />
                    <NumberField
                        label="Y"
                        value={b.pivot.y}
                        disabled={!b.canMovePivot}
                        onCommit={(v) => b.setPivot(b.pivot.x, v)}
                    />
                </Group>

                <Group label="Bone">
                    <NumberField
                        label="Length"
                        value={b.length}
                        disabled={posing} // length is locked in pose mode
                        onCommit={(v) => b.setLength(v)}
                    />
                    <NumberField
                        label="Angle °"
                        value={wrapDeg(b.angleDeg)}
                        onCommit={(v) => b.setAngleDeg(v)}
                    />
                </Group>

                {(() => {
                    const chain = Bone.chainOf(b);
                    if (chain.length < 2) return null;
                    const ok = !posing && canResegment(chain);
                    return (
                        <Group label="Bendy chain">
                            <NumberField
                                label="Segments"
                                value={chain.length}
                                disabled={!ok}
                                onCommit={(v) =>
                                    resegmentChain(
                                        b.scene,
                                        chain,
                                        Math.min(MAX_SEGMENTS, Math.max(1, v)),
                                    )
                                }
                            />
                            <div className="col-span-2 text-[11px] text-[#878080]">
                                {ok
                                    ? "Rebuilds the chain straight between its two ends. Bound meshes follow."
                                    : "Can't change the segments here (pose mode, or bones / images / IK hang off this chain)."}
                            </div>
                        </Group>
                    );
                })()}

                {b.parent && (
                    <Group label="Relative to parent">
                        <NumberField
                            label="Angle °"
                            value={wrapDeg(toDeg(b.relEff))}
                            onCommit={(v) => b.setRelativeAngleDeg(v)}
                        />
                    </Group>
                )}

                <Group label="Hierarchy">
                    <Info
                        label="Parent"
                        value={b.parent ? b.parent.name : "None"}
                    />
                    <Info
                        label="Connected"
                        value={
                            b.parent
                                ? b.connected
                                    ? "Yes"
                                    : "No (offset)"
                                : "-"
                        }
                    />
                    {b.parent && (
                        <div className="col-span-2 flex gap-2">
                            <button
                                disabled={Bone.keepOffsetTargets(b).length === 0}
                                className="flex-1 text-xs rounded bg-[#4c4747] hover:bg-[#5d5757] text-white px-2 py-1 disabled:opacity-40"
                                title={
                                    !b.connected
                                        ? "Already an offset bone (not glued to the parent's tip)"
                                        : Bone.keepOffsetTargets(b).length
                                          ? "Unglue from the parent's tip but keep the parent. The bone stays where it is and can be moved freely (Ctrl+Z to undo)"
                                          : "Not available here (pose mode, or this is the lower bone of an IK chain)"
                                }
                                onClick={() => {
                                    if (Bone.keepOffsetSelected(b) > 0)
                                        useObjectsStore.getState().bump();
                                }}
                            >
                                Keep offset{Bone.keepOffsetTargets(b).length > 1 ? ` (${Bone.keepOffsetTargets(b).length})` : ""}
                            </button>
                            <button
                                disabled={posing}
                                className="flex-1 text-xs rounded bg-[#4c4747] hover:bg-[#5d5757] text-white px-2 py-1 disabled:opacity-40"
                                title="Cut this bone (and its children) away from its parent. It stays where it is and becomes a root bone (Ctrl+D, Ctrl+Z to undo)"
                                onClick={() => unparent(b)}
                            >
                                Disconnect
                            </button>
                        </div>
                    )}
                    <Info
                        label="Child bones"
                        value={String(b.children.length)}
                    />
                    <Info
                        label="Controls"
                        value={`${b.attachments.length} item(s)`}
                    />
                </Group>

                <PointsGroup bone={b} />

                <div className="text-[11px] text-[#878080]">
                    {posing
                        ? "Pose: rotate and move only, length is locked"
                        : "E extrude · Shift+click multi-select · Ctrl+K parent · Ctrl+D detach"}
                </div>
            </div>
        );
    }

    const r = selected;
    const sprite = r instanceof Sprite ? r : null;
    const mesh = r instanceof Mesh ? r : null;
    const hex = r.rect.fillColor.toString(16).padStart(6, "0");
    return (
        <div className="flex flex-col gap-3">
            <NameField
                key={r.id}
                value={r.name}
                onCommit={(v) => r.setName(v)}
            />

            {sprite && !mesh && (
                <Group label="Image">
                    <Info label="File" value={sprite.textureKey} />
                    <div className="text-[11px] text-[#878080]">
                        Press <kbd className="text-white">M</kbd> to convert to
                        a skinned mesh
                    </div>
                </Group>
            )}

            {mesh && (
                <button
                    className="text-xs rounded bg-[#ffd54f] text-black px-2 py-1"
                    onClick={() => useViewStore.getState().setTab("mesh")}
                >
                    Mesh options →
                </button>
            )}

            {r.parentBone && (
                <Group label="Controlled by">
                    <Info label="Bone" value={r.parentBone.name} />
                    <button
                        disabled={posing}
                        className="self-end text-xs rounded bg-[#4c4747] hover:bg-[#5d5757] text-white px-2 py-1 disabled:opacity-40"
                        onClick={() => unparent(r)}
                    >
                        Detach
                    </button>
                </Group>
            )}

            {posing && <LookGroup r={r} />}

            <Group label="Position (center)">
                <NumberField
                    label="X"
                    value={r.rect.x}
                    disabled={posing}
                    onCommit={(v) => r.setPosition(v, r.rect.y)}
                />
                <NumberField
                    label="Y"
                    value={r.rect.y}
                    disabled={posing}
                    onCommit={(v) => r.setPosition(r.rect.x, v)}
                />
            </Group>

            <Group label="Size">
                <NumberField
                    label="Width"
                    value={r.rect.displayWidth}
                    disabled={posing}
                    onCommit={(v) => r.setSize(v, r.rect.displayHeight)}
                />
                <NumberField
                    label="Height"
                    value={r.rect.displayHeight}
                    disabled={posing}
                    onCommit={(v) => r.setSize(r.rect.displayWidth, v)}
                />
            </Group>

            <Group label="Rotation">
                <NumberField
                    label="Angle °"
                    value={wrapDeg(toDeg(r.rect.rotation))}
                    disabled={posing}
                    onCommit={(v) => r.setRotationDeg(v)}
                />
            </Group>

            <Group label="Pivot (world)">
                <NumberField
                    label="X"
                    value={r.pivot.x}
                    disabled={posing}
                    onCommit={(v) => r.setPivotWorld(v, r.pivot.y)}
                />
                <NumberField
                    label="Y"
                    value={r.pivot.y}
                    disabled={posing}
                    onCommit={(v) => r.setPivotWorld(r.pivot.x, v)}
                />
            </Group>

            {!sprite && !mesh && (
                <Group label="Color">
                    <label className="flex items-center gap-2 text-xs text-[#b5b0b0]">
                        <input
                            type="color"
                            value={`#${hex}`}
                            onChange={(e) =>
                                r.setColor(
                                    parseInt(e.target.value.slice(1), 16),
                                )
                            }
                            className="w-8 h-6 bg-transparent border-0 p-0"
                        />
                        #{hex}
                    </label>
                </Group>
            )}
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* Small building blocks                                                */
/* ------------------------------------------------------------------ */

/** Name input: Enter / click away to apply, Esc to cancel. */
function NameField({
    value,
    onCommit,
}: {
    value: string;
    onCommit: (v: string) => void;
}) {
    const [text, setText] = useState(value);
    const editing = useRef(false);
    const cancelled = useRef(false);

    // while you are not typing, always show the live name
    useEffect(() => {
        if (!editing.current) setText(value);
    });

    const commit = () => {
        editing.current = false;
        if (cancelled.current) {
            cancelled.current = false;
            setText(value);
            return;
        }
        if (text.trim()) onCommit(text);
        else setText(value); // empty name: keep the old one
    };

    return (
        <input
            value={text}
            spellCheck={false}
            onChange={(e) => setText(e.target.value)}
            onFocus={(e) => {
                editing.current = true;
                e.currentTarget.select();
            }}
            onBlur={commit}
            onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") {
                    cancelled.current = true;
                    e.currentTarget.blur();
                }
                e.stopPropagation(); // don't let Phaser see typed keys (e.g. E extrudes a bone)
            }}
            className="bg-[#1f1d1d] text-white font-semibold rounded px-2 py-1 border border-[#5a5555] focus:border-[#ffd54f] outline-none"
        />
    );
}

/** pick a bendy chain from the list and skin the mesh along it (no weight painting) */
function BindToChain({ mesh }: { mesh: Mesh }) {
    useObjectsStore((s) => s.version); // bones come and go
    const [pick, setPick] = useState("");

    // every chain = a bone that is not glued to a parent's tip, plus the connected bones after it
    const chains = [...Bone.all]
        .filter((b) => b.alive && !(b.parent && b.connected))
        .map((root) => Bone.chainOf(root));
    const fallback =
        Bone.active && Bone.active.alive
            ? Bone.chainOf(Bone.active)[0].id
            : (chains[0]?.[0].id ?? "");
    const chosen =
        chains.find((c) => c[0].id === pick) ??
        chains.find((c) => c[0].id === fallback);

    return (
        <>
            <div className="col-span-2 flex flex-col gap-1 text-xs text-[#b5b0b0]">
                Bendy chain
                <select
                    disabled={chains.length === 0}
                    value={chosen?.[0].id ?? ""}
                    onChange={(e) => setPick(e.target.value)}
                    className="rounded bg-[#4c4747] text-white px-1 py-1"
                >
                    {chains.length === 0 && (
                        <option value="">no bones yet</option>
                    )}
                    {chains.map((c) => (
                        <option key={c[0].id} value={c[0].id}>
                            {c[0].name} ({c.length} segment
                            {c.length === 1 ? "" : "s"})
                        </option>
                    ))}
                </select>
            </div>
            <div className="col-span-2 flex gap-2 justify-end">
                <button
                    disabled={!mesh.hasWeights}
                    className="text-xs rounded bg-[#4c4747] hover:bg-[#5d5757] text-white px-2 py-1 disabled:opacity-40"
                    onClick={() => mesh.inSetup(() => mesh.clearWeights())}
                >
                    Unbind
                </button>
                <button
                    disabled={!chosen}
                    className="text-xs rounded bg-[#ffd54f] text-black px-2 py-1 disabled:opacity-40"
                    onClick={() =>
                        chosen && mesh.inSetup(() => mesh.bindToChain(chosen))
                    }
                >
                    Bind to bendy bone
                </button>
            </div>
            <div className="col-span-2 text-[11px] text-[#878080]">
                The picture is skinned along the whole chain and bends smoothly
                where the segments meet. No painting needed.
            </div>
        </>
    );
}

function Group({
    label,
    children,
}: {
    label: string;
    children: React.ReactNode;
}) {
    return (
        <div className="flex flex-col gap-1">
            <div className="text-[11px] uppercase tracking-wide text-[#878080]">
                {label}
            </div>
            <div className="grid grid-cols-2 gap-2">{children}</div>
        </div>
    );
}

/**
 * Smear frames and hit effects (pose mode): stretch, opacity, colour flash and picture swap, keyed on the timeline.
 * Every change makes a key on the current frame; the part gets its own "look" row under the bones.
 */
function LookGroup({ r }: { r: Rect }) {
    useAnimationStore((s) => s.tracks);
    useAnimationStore((s) => s.frame);
    const objects = useObjectsStore((s) => s.objects);
    const look = animation.lookOf(r.id);
    const keyed = (useAnimationStore.getState().tracks[r.id] ?? []).length;
    const pictures = [
        ...new Set(
            objects
                .filter(
                    (o): o is Sprite | Mesh =>
                        o instanceof Sprite || o instanceof Mesh,
                )
                .map((o) => o.textureKey),
        ),
    ];
    const set = (patch: Parameters<typeof animation.setLook>[1]) =>
        animation.setLook(r.id, patch);
    return (
        <div className="flex flex-col gap-1 border border-[#5a5555] rounded p-2">
            <div className="text-[11px] uppercase tracking-wide text-[#ff9800] flex items-center justify-between">
                <span>
                    Look (smear / flash) {keyed ? `· ${keyed} keys` : ""}
                </span>
                {keyed > 0 && (
                    <button
                        className="normal-case text-[11px] rounded bg-[#4c4747] hover:bg-[#5d5757] text-white px-1.5"
                        onClick={() => animation.clearLook(r.id)}
                    >
                        remove
                    </button>
                )}
            </div>
            <div className="grid grid-cols-2 gap-2">
                <NumberField
                    label="Stretch X"
                    value={look.sx}
                    onCommit={(v) => set({ sx: Math.max(0.01, v) })}
                />
                <NumberField
                    label="Stretch Y"
                    value={look.sy}
                    onCommit={(v) => set({ sy: Math.max(0.01, v) })}
                />
                <NumberField
                    label="Opacity 0-1"
                    value={look.alpha}
                    onCommit={(v) =>
                        set({ alpha: Math.min(1, Math.max(0, v)) })
                    }
                />
                <NumberField
                    label="Flash 0-1"
                    value={look.flash}
                    onCommit={(v) =>
                        set({ flash: Math.min(1, Math.max(0, v)) })
                    }
                />
            </div>
            <label className="flex items-center gap-2 text-xs text-[#b5b0b0]">
                Flash colour
                <input
                    type="color"
                    value={look.tint}
                    onChange={(e) => set({ tint: e.target.value })}
                    className="w-8 h-6 bg-transparent border-0 p-0"
                />
            </label>
            {(r instanceof Sprite || r instanceof Mesh) && (
                <label className="flex flex-col gap-0.5 text-xs text-[#b5b0b0]">
                    Picture (smear image)
                    <select
                        value={look.img}
                        onChange={(e) => set({ img: e.target.value })}
                        className="bg-[#2e2c2c] border border-[#5a5555] rounded px-1 py-0.5 text-white"
                    >
                        <option value="">its own picture</option>
                        {pictures.map((p) => (
                            <option key={p} value={p}>
                                {p}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            <div className="text-[10px] text-[#878080]">
                Stretch is along the part's own axes, around its centre. Each
                change keys the current frame; the Preview panel and the exports
                show it (the editor view shows opacity, flash and stretch of
                sprites).
            </div>
        </div>
    );
}

/** attachment points of a bone: named spots a game can attach effects / weapons to */
function PointsGroup({ bone }: { bone: Bone }) {
    return (
        <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
                <div className="text-[11px] uppercase tracking-wide text-[#878080]">
                    Points
                </div>
                <button
                    className="text-[11px] rounded bg-[#3a3535] px-1.5 py-0.5 text-white"
                    onClick={() => bone.addPoint()}
                >
                    + Add point
                </button>
            </div>
            {bone.points.length === 0 && (
                <div className="text-[11px] text-[#878080]">
                    A point is a named spot on this bone (a muzzle, a hand) that
                    your game can attach effects or items to.
                </div>
            )}
            {bone.points.map((p, i) => (
                <div
                    key={i}
                    className="flex flex-col gap-1 rounded border border-[#3a3535] p-1.5"
                >
                    <div className="flex gap-1">
                        <div className="flex-1">
                            <NameField
                                value={p.name}
                                onCommit={(v) => bone.setPoint(i, { name: v })}
                            />
                        </div>
                        <button
                            className="text-xs px-1.5 text-[#e57373]"
                            title="Remove point"
                            onClick={() => bone.removePoint(i)}
                        >
                            ✕
                        </button>
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                        <NumberField
                            label="X"
                            value={p.x}
                            onCommit={(v) => bone.setPoint(i, { x: v })}
                        />
                        <NumberField
                            label="Y"
                            value={p.y}
                            onCommit={(v) => bone.setPoint(i, { y: v })}
                        />
                        <NumberField
                            label="Angle °"
                            value={Math.round((p.rot * 180) / Math.PI)}
                            onCommit={(v) =>
                                bone.setPoint(i, { rot: (v * Math.PI) / 180 })
                            }
                        />
                    </div>
                </div>
            ))}
        </div>
    );
}

function Info({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex flex-col text-xs">
            <span className="text-[#b5b0b0]">{label}</span>
            <span className="text-white">{value}</span>
        </div>
    );
}

/** Number input: type a value, Enter / click away to apply, Esc to cancel. */
function NumberField({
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
    const [text, setText] = useState(fmt(value));
    const editing = useRef(false);
    const cancelled = useRef(false);

    // while you are not typing, always show the live value from the game
    useEffect(() => {
        if (!editing.current) setText(fmt(value));
    });

    const commit = () => {
        editing.current = false;
        if (cancelled.current) {
            cancelled.current = false;
            setText(fmt(value));
            return;
        }
        const n = parseFloat(text);
        if (Number.isFinite(n)) onCommit(n);
        else setText(fmt(value));
    };

    return (
        <label className="flex flex-col gap-0.5 text-xs text-[#b5b0b0]">
            {label}
            <input
                value={text}
                disabled={disabled}
                inputMode="decimal"
                onChange={(e) => setText(e.target.value)}
                onFocus={() => (editing.current = true)}
                onBlur={commit}
                onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    if (e.key === "Escape") {
                        cancelled.current = true;
                        e.currentTarget.blur();
                    }
                    e.stopPropagation(); // don't let Phaser see typed keys (e.g. E extrudes a bone)
                }}
                className="bg-[#1f1d1d] text-white rounded px-2 py-1 border border-[#5a5555] focus:border-[#ffd54f] outline-none disabled:opacity-40"
            />
        </label>
    );
}
