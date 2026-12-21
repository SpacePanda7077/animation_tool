import { useEffect, useRef, useState } from "react";
import { EventBus } from "../../game/EventBus";
import { useObjectsStore } from "../../store/object-store";
import { useBendyStore } from "../../store/bendy-store";
import { history, useHistoryStore } from "../../game/game-components/history";
import {
    uiSaveProject,
    uiLoadProject,
} from "../../game/game-components/project";
import { useViewStore } from "../../store/view-store";
import { useEffectsStore } from "../../store/effects-store";
import { useNlaStore } from "../../store/nla-store";
import { useLayoutStore } from "../../store/layout-store";
import ExportDialog from "../timelines/ExportDialog";
import { Bone } from "../../game/game-components/objects/objetcs/Bone";

export default function Tab() {
    const mode = useObjectsStore((s) => s.mode);
    const setMode = useObjectsStore((s) => s.setMode);
    const resetPose = useObjectsStore((s) => s.resetPose);
    const setup = mode === "setup";
    const canUndo = useHistoryStore((s) => s.canUndo);
    const canRedo = useHistoryStore((s) => s.canRedo);
    const hasSelection = useObjectsStore((s) => s.selected) !== null;
    const [saveMsg, setSaveMsg] = useState("");
    const [ghost, setGhost] = useState(false);
    const split = useViewStore((s) => s.split);
    const [exporting, setExporting] = useState(false);
    const leftPanel = useRef<HTMLDivElement>(null);

    // the panels beside this one start where it ends (its width depends on its buttons)
    useEffect(() => {
        const el = leftPanel.current;
        if (!el) return;
        const measure = () => {
            const w = Math.ceil(el.getBoundingClientRect().right) + 8;
            if (w !== useLayoutStore.getState().leftW) useLayoutStore.getState().set({ leftW: w });
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    useEffect(() => {
        EventBus.on("ghost-changed", setGhost);
        return () => {
            EventBus.off("ghost-changed", setGhost);
        };
    }, []);

    const handle_add_rect = () => {
        EventBus.emit("add_rect");
    };
    const fileInput = useRef<HTMLInputElement>(null);
    const handle_add_sprite = () => fileInput.current?.click();
    const handle_sprite_files = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = ""; // so picking the same file again still fires
        files.forEach((f) => EventBus.emit("add_sprite", f));
    };
    const handle_add_bone = () => {
        EventBus.emit("add_bone");
    };
    const handle_duplicate = () => {
        EventBus.emit("duplicate");
    };
    const handle_save = async () => {
        const msg = await uiSaveProject();
        setSaveMsg(msg);
        setTimeout(() => setSaveMsg(""), 2000);
    };
    const handle_load = async () => {
        const result = await uiLoadProject();
        setSaveMsg(result.message);
        if (result.warnings.length) {
            console.warn("[project]", result.warnings);
        }
        setTimeout(() => setSaveMsg(""), 2000);
    };

    const modeButton = (m: "setup" | "pose", label: string) => (
        <button
            onClick={() => {
                // the split view's left side is setup; asking for full pose mode closes it
                if (m === "pose" && split) useViewStore.getState().toggleSplit();
                setMode(m);
            }}
            className={[
                "px-2 py-1 rounded text-sm cursor-pointer",
                mode === m
                    ? "bg-[#ffd54f] text-black"
                    : "bg-[#4c4747] text-white hover:bg-[#5d5757]",
            ].join(" ")}
        >
            {label}
        </button>
    );

    const small = (enabled: boolean) =>
        [
            "px-2 py-1 rounded text-sm bg-[#4c4747] text-white",
            enabled ? "cursor-pointer hover:bg-[#5d5757]" : "opacity-40",
        ].join(" ");

    const addClass = (enabled: boolean) =>
        enabled ? "cursor-pointer text-left" : "text-left opacity-40";

    return (
        <>
            <div
                ref={leftPanel}
                className="absolute top-0 left-0 h-full ml-2 flex justify-center items-center "
            >
                <div className="bg-[#2e2c2c] w-full p-3 h-[99%] rounded-lg flex flex-col border-2 border-[#878080] gap-3 overflow-y-auto">
                    <div className="flex flex-col gap-1">
                        {modeButton("setup", "Setup")}
                        {modeButton("pose", "Pose")}
                        <button
                            title="Split view: setup on the left, pose on the right"
                            onClick={() => useViewStore.getState().toggleSplit()}
                            className={[
                                "px-2 py-1 rounded text-sm cursor-pointer",
                                split
                                    ? "bg-[#ffd54f] text-black"
                                    : "bg-[#4c4747] text-white hover:bg-[#5d5757]",
                            ].join(" ")}
                        >
                            split view
                        </button>
                    </div>
                    <div className="flex flex-col gap-1">
                        <button
                            title="Ctrl+Z"
                            disabled={!canUndo}
                            onClick={() => history.undo()}
                            className={small(canUndo)}
                        >
                            undo
                        </button>
                        <button
                            title="Ctrl+Shift+Z / Ctrl+Y"
                            disabled={!canRedo}
                            onClick={() => history.redo()}
                            className={small(canRedo)}
                        >
                            redo
                        </button>
                    </div>
                    <div className="flex flex-col gap-1">
                        <button
                            title="Save project to a file (first time picks location, then overwrites)"
                            onClick={handle_save}
                            className={small(true)}
                        >
                            save
                        </button>
                        <button
                            title="Load a project JSON file"
                            onClick={handle_load}
                            className={small(true)}
                        >
                            load
                        </button>
                        {saveMsg && (
                            <span className="text-[11px] text-[#ffd54f]">
                                {saveMsg}
                            </span>
                        )}
                    </div>
                    <button
                        onClick={handle_add_rect}
                        disabled={!setup}
                        className={addClass(setup)}
                    >
                        square
                    </button>
                    <button
                        title="Add one or more images as sprites"
                        onClick={handle_add_sprite}
                        disabled={!setup}
                        className={addClass(setup)}
                    >
                        sprite
                    </button>
                    <input
                        ref={fileInput}
                        type="file"
                        accept="image/*"
                        multiple
                        hidden
                        onChange={handle_sprite_files}
                    />
                    <button
                        onClick={handle_add_bone}
                        disabled={!setup}
                        className={addClass(setup)}
                    >
                        bone
                    </button>
                    <button
                        title="Click two points, then choose how many bone segments go between them"
                        onClick={() => useBendyStore.getState().begin()}
                        disabled={!setup}
                        className={addClass(setup)}
                    >
                        bendy bone
                    </button>
                    <button
                        title="B: bones and IK handles go faint and stop catching clicks, so you can pick and move the images under them. Mouse wheel zooms; Alt+click picks the image underneath."
                        onClick={() => EventBus.emit("toggle-ghost")}
                        className={addClass(true)}
                    >
                        {ghost ? "show bones (B)" : "ghost bones (B)"}
                    </button>
                    <button
                        title="Shift+D: copies the selected rectangle or sprite, or the selected bones with their children and attached rectangles / sprites"
                        onClick={handle_duplicate}
                        disabled={!setup || !hasSelection}
                        className={addClass(setup && hasSelection)}
                    >
                        duplicate
                    </button>
                    <button
                        title="Mirror the selected bones (and their children) across a vertical line, like Blender's Symmetrize. Names flip (Arm L -> Arm R), attachment points and IKs between them are mirrored too. The line is the pivot of the skeleton's root bone unless you type an x."
                        onClick={() => EventBus.emit("symmetrize")}
                        disabled={!setup || !hasSelection}
                        className={addClass(setup && hasSelection)}
                    >
                        symmetrize
                    </button>
                    {setup && (
                        <input
                            type="number"
                            placeholder="axis x"
                            title="x of the symmetry line for Symmetrize (empty = the root bone's pivot)"
                            className="w-16 px-1 rounded bg-[#2e2c2c] border border-[#5a5555] text-xs"
                            onChange={(e) => {
                                const v = parseFloat(e.target.value);
                                Bone.symmetryAxis = Number.isFinite(v) ? v : null;
                            }}
                        />
                    )}
                    {/* in setup there is no timeline, so its two setup tools live here */}
                    {setup && (
                        <>
                            <button
                                title="Add 2-bone IK (select a parent bone and its child first)"
                                onClick={() => EventBus.emit("add-ik")}
                                className={addClass(hasSelection)}
                            >
                                add IK
                            </button>
                            <button
                                title="Export the skeleton and the animations as a JSON file for your game"
                                onClick={() => setExporting(true)}
                                className={addClass(true)}
                            >
                                export
                            </button>
                        </>
                    )}
                    <button
                        title="Design particle effects (explosions, sparks, smoke...)"
                        onClick={() => useEffectsStore.getState().setOpen(true)}
                        className={addClass(true)}
                    >
                        effects
                    </button>
                    <button
                        title="Movie: put several saved characters on one stage, combine their animations, add a camera and background, and render a video"
                        onClick={() => useNlaStore.getState().setOpen(true)}
                        className={addClass(true)}
                    >
                        movie
                    </button>
                    {(!setup || split) && (
                        <button
                            onClick={resetPose}
                            className="text-left cursor-pointer text-sm"
                        >
                            reset pose
                        </button>
                    )}
                </div>
            </div>
            {exporting && <ExportDialog onClose={() => setExporting(false)} />}
        </>
    );
}
