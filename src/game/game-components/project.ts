import type { Scene } from "phaser";
import { Bone, type BoneState } from "./objects/objetcs/Bone";
import { Rect, type RectState } from "./objects/objetcs/Rect";
import { Sprite, type SpriteState } from "./objects/objetcs/Sprite";
import { Mesh, type MeshState } from "./objects/objetcs/Mesh";
import type { ObjectBuilder } from "./objects/object-builder";
import { useObjectsStore, type Obj } from "../../store/object-store";
import {
    animation,
    copyTracks,
    useAnimationStore,
    type AnimData,
    type AnimSnapshot,
    type Tracks,
} from "./animation";
import { IKConstraint, addIKFromSelection, type IKState } from "./ik";
import { useEffectsStore } from "../../store/effects-store";
import type { EffectDef } from "../../effects/effect";
import { buildExport } from "../../export/export-animation";
import type { ExportData } from "../../export/format";
import { useNlaStore } from "../../store/nla-store";
import type { Sequence } from "./nla";
import { history } from "./history";
import {
    isDesktop,
    desktopSaveText,
    desktopOpenText,
} from "../../platform/desktop";

/**
 * Full project document — bones, parts, animations, IK, embedded sprite images.
 * Written to disk via the File System Access API (Save / Load buttons).
 */
export type ProjectDocument = {
    format: "animation_tool_project";
    version: 1;
    savedAt: string;
    mode: "setup" | "pose";
    /** object ids in store order (layer order for rects) */
    order: string[];
    bones: BoneState[];
    /** rectangles and sprites (sprites include a texture field + optional dataURL) */
    parts: Array<
        | (RectState & { kind: "rect"; width: number; height: number })
        | (SpriteState & {
              kind: "sprite";
              width: number;
              height: number;
              dataURL?: string;
          })
        | (MeshState & {
              kind: "mesh";
              width: number;
              height: number;
              dataURL?: string;
          })
    >;
    anim: AnimSnapshot;
    ik: IKState[];
    /** particle effects (older projects: missing) */
    effects?: EffectDef[];
    /** NLA sequences (older projects: missing) */
    sequences?: Sequence[];
    /**
     * The character as a game export holds it (bones, parts, every animation), so a movie can import this file as a
     * character without opening it. The pictures are in `textures`. Older projects: missing (open and save them again).
     */
    pack?: ExportData;
    /** embedded textures: Phaser key -> data URL */
    textures: Record<string, string>;
};

let builderRef: ObjectBuilder | null = null;
let sceneRef: Scene | null = null;

/** Remembered file handle so Save overwrites the same file next time. */
let fileHandle: FileSystemFileHandle | null = null;
/** desktop app: path of the project file on disk, so Save overwrites it */
let filePath: string | null = null;

// ---------- build ----------

function textureDataURL(scene: Scene, key: string): string | undefined {
    try {
        if (!scene.textures.exists(key)) return undefined;
        const src = scene.textures.get(key).getSourceImage() as
            | HTMLImageElement
            | HTMLCanvasElement
            | undefined;
        if (!src) return undefined;
        if (src instanceof HTMLCanvasElement) {
            return src.toDataURL("image/png");
        }
        if (src instanceof HTMLImageElement) {
            const c = document.createElement("canvas");
            c.width = src.naturalWidth || src.width;
            c.height = src.naturalHeight || src.height;
            const ctx = c.getContext("2d");
            if (!ctx) return undefined;
            ctx.drawImage(src, 0, 0);
            return c.toDataURL("image/png");
        }
    } catch {
        /* ignore */
    }
    return undefined;
}

export function buildProject(
    scene: Scene,
    builder: ObjectBuilder,
): ProjectDocument {
    const s = useObjectsStore.getState();
    const textures: Record<string, string> = {};

    const parts: ProjectDocument["parts"] = [];
    for (const o of s.objects) {
        if (o instanceof Mesh) {
            const width = o.rect.width;
            const height = o.rect.height;
            const snap = o.snapshot();
            const dataURL = textureDataURL(scene, o.textureKey);
            if (dataURL) textures[o.textureKey] = dataURL;
            parts.push({ kind: "mesh", ...snap, width, height, dataURL });
        } else if (o instanceof Sprite) {
            const width = o.rect.width;
            const height = o.rect.height;
            const snap = o.snapshot();
            const dataURL = textureDataURL(scene, o.textureKey);
            if (dataURL) textures[o.textureKey] = dataURL;
            parts.push({ kind: "sprite", ...snap, width, height, dataURL });
        } else if (o instanceof Rect) {
            const width = o.rect.width;
            const height = o.rect.height;
            parts.push({ kind: "rect", ...o.snapshot(), width, height });
        }
    }

    let pack: ExportData | undefined;
    try {
        pack = JSON.parse(buildExport({ bake: false }).json) as ExportData;
        delete pack.images;
    } catch (e) {
        console.warn("[project] could not write the character pack", e);
    }

    return {
        format: "animation_tool_project",
        version: 1,
        savedAt: new Date().toISOString(),
        mode: s.mode,
        order: s.objects.map((o) => o.id),
        bones: s.objects
            .filter((o): o is Bone => o instanceof Bone)
            .map((b) => b.snapshot()),
        parts,
        anim: animation.snapshot(),
        ik: IKConstraint.all.map((c) => c.snapshot()),
        effects: useEffectsStore.getState().effects.map((e) => ({ ...e })),
        sequences: JSON.parse(JSON.stringify(useNlaStore.getState().sequences)),
        ...(pack ? { pack } : {}),
        textures,
    };
}

/** Read a saved project as a character for a movie: its pack with the pictures put back in. */
export async function readCharacterFile(
    file: File,
): Promise<{ ok: true; name: string; pack: ExportData } | { ok: false; message: string }> {
    try {
        const doc = JSON.parse(await file.text()) as ProjectDocument;
        if (doc.format !== "animation_tool_project")
            return { ok: false, message: "That is not a saved project file." };
        if (!doc.pack?.bones?.length)
            return {
                ok: false,
                message:
                    "This project was saved by an older version. Open it once, press Save, then import it again.",
            };
        const images: Record<string, string> = { ...(doc.textures ?? {}) };
        for (const p of doc.parts) if ("dataURL" in p && p.dataURL && "texture" in p) images[p.texture] = p.dataURL;
        const name = file.name.replace(/\.json$/i, "") || "character";
        return { ok: true, name, pack: { ...doc.pack, images } };
    } catch (e) {
        console.error(e);
        return { ok: false, message: "Could not read that file." };
    }
}

// ---------- apply / load ----------

/** Set a stable saved id on an object. Does not touch the registry. */
function setObjectId(obj: { id: string }, id: string) {
    try {
        Object.defineProperty(obj, "id", {
            value: id,
            writable: true,
            configurable: true,
            enumerable: true,
        });
    } catch {
        (obj as { id: string }).id = id;
    }
}

/**
 * Re-key many objects at once so auto-ids never clobber each other in the registry.
 * Example bug this avoids: objA forced to "rect-2", then objB is created with auto-id
 * "rect-2" and overwrites objA in the map.
 */
function rekeyAll(
    pairs: { obj: { id: string }; id: string }[],
    registry: Map<string, Obj>,
) {
    // 1. Drop every one of these objects from the registry (under any key)
    for (const { obj } of pairs) {
        for (const [k, v] of [...registry.entries()]) {
            if (v === obj) registry.delete(k);
        }
    }
    // 2. Assign saved ids and register cleanly
    for (const { obj, id } of pairs) {
        setObjectId(obj, id);
        registry.set(id, obj as Obj);
    }
}

async function ensureTexture(
    scene: Scene,
    key: string,
    dataURL: string | undefined,
    textures: Record<string, string>,
): Promise<boolean> {
    if (scene.textures.exists(key)) return true;
    const url = dataURL || textures[key];
    if (!url) return false;
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            try {
                if (!scene.textures.exists(key)) {
                    scene.textures.addImage(key, img);
                }
                resolve(true);
            } catch {
                resolve(false);
            }
        };
        img.onerror = () => resolve(false);
        img.src = url;
    });
}

/**
 * Wipe the current scene and rebuild it from a project document.
 */
export async function applyProject(
    scene: Scene,
    builder: ObjectBuilder,
    doc: ProjectDocument,
): Promise<{ ok: boolean; warnings: string[] }> {
    const warnings: string[] = [];
    if (doc.format !== "animation_tool_project") {
        return { ok: false, warnings: ["Not an animation_tool project file."] };
    }

    // a damaged save can list the same bone / part twice: that would build two live copies of it
    {
        const uniq = <T extends { id: string }>(list: T[], what: string) => {
            const seen = new Set<string>();
            const out = list.filter((x) => !seen.has(x.id) && !!seen.add(x.id));
            if (out.length !== list.length)
                warnings.push(
                    `${list.length - out.length} duplicate ${what} in the file were ignored.`,
                );
            return out;
        };
        doc.bones = uniq(doc.bones, "bone(s)");
        doc.parts = uniq(doc.parts, "part(s)");
        // the parent link is the truth: rebuild every children list from it
        const ids = new Set(doc.bones.map((b) => b.id));
        for (const b of doc.bones) b.children = [];
        for (const b of doc.bones) {
            if (b.parent && !ids.has(b.parent)) b.parent = null;
            if (b.parent) doc.bones.find((p) => p.id === b.parent)!.children.push(b.id);
        }
    }

    history.hold();
    try {
        IKConstraint.destroyAll();

        // Destroy everything from the previous scene and start with an empty registry
        for (const [, o] of builder.registry) {
            o.kill();
        }
        builder.registry.clear();
        Bone.selection.clear();
        Bone.active = null;
        // Bone.mode is a static the store doesn't own: if the editor was in pose
        // mode when loading, it stayed "pose" and every new bone/rect was laid
        // out from the wrong pose (the "scattered rig"). Reset it explicitly,
        // together with the store, so both agree before anything is created.
        Bone.mode = "setup";
        useObjectsStore.setState({
            objects: [],
            selected: null,
            mode: "setup",
        });

        for (const p of doc.parts) {
            if (p.kind === "sprite" || p.kind === "mesh") {
                const ok = await ensureTexture(
                    scene,
                    p.texture,
                    p.dataURL,
                    doc.textures || {},
                );
                if (!ok) {
                    warnings.push(
                        `Missing texture “${p.texture}” for sprite “${p.name}” — placed as a grey rectangle.`,
                    );
                }
            }
        }

        const reg = builder.registry;

        // Create bones with temporary auto-ids, then re-key all at once
        const bonePairs: { obj: Bone; id: string }[] = [];
        for (const bs of doc.bones) {
            const created = new Bone(
                scene,
                bs.baseX,
                bs.baseY,
                bs.length,
                null,
            );
            bonePairs.push({ obj: created, id: bs.id });
        }
        rekeyAll(bonePairs, reg);

        // Create parts with temporary auto-ids, then re-key all at once
        // (avoids auto-id "rect-2" overwriting a previous object forced to "rect-2")
        const partPairs: { obj: Rect; id: string }[] = [];
        for (const p of doc.parts) {
            const w = Math.max(10, p.width || 100);
            const h = Math.max(10, p.height || 100);
            let part: Rect;
            if (p.kind === "mesh" && scene.textures.exists(p.texture)) {
                part = builder.mesh({
                    x: p.x,
                    y: p.y,
                    width: w,
                    height: h,
                    texture: p.texture,
                    name: p.name,
                    cols: p.cols,
                    rows: p.rows,
                });
            } else if (
                p.kind === "sprite" &&
                scene.textures.exists(p.texture)
            ) {
                part = builder.sprite({
                    x: p.x,
                    y: p.y,
                    width: w,
                    height: h,
                    texture: p.texture,
                    name: p.name,
                });
            } else {
                part = builder.rect({
                    x: p.x,
                    y: p.y,
                    width: w,
                    height: h,
                    color: p.kind === "rect" ? p.color : 0x888888,
                });
                if (p.kind === "sprite" || p.kind === "mesh") {
                    warnings.push(
                        `${p.kind === "mesh" ? "Mesh" : "Sprite"} “${p.name}” image missing — grey rect used.`,
                    );
                }
            }
            partPairs.push({ obj: part, id: p.id });
        }
        rekeyAll(partPairs, reg);
        // new objects must not reuse an id of a loaded one
        Bone.reserveIds(doc.bones.map((b) => b.id));
        Rect.reserveIds(doc.parts.map((p) => p.id));

        const createdPartIds = partPairs.map((p) => p.obj.id);

        const bone = (id: string) => {
            const o = reg.get(id);
            return o instanceof Bone ? o : undefined;
        };
        const bones: Bone[] = [];
        for (const bs of doc.bones) {
            const b = bone(bs.id);
            if (!b) {
                warnings.push(`Bone “${bs.id}” missing after create.`);
                continue;
            }
            b.restore(bs, bone);
            b.attachments = [];
            bones.push(b);
        }

        for (const p of doc.parts) {
            const r = reg.get(p.id);
            if (!(r instanceof Rect)) {
                warnings.push(
                    `Part “${p.name}” (${p.id}) missing after create.`,
                );
                continue;
            }
            r.restore(p);
            const pb = p.parentBone ? bone(p.parentBone) : undefined;
            r.parentBone = pb ?? null;
            pb?.addAttachment(r);
        }

        // Kill anything that isn't in the project (stray auto-created objects)
        const want = new Set<string>([
            ...doc.bones.map((b) => b.id),
            ...doc.parts.map((p) => p.id),
        ]);
        for (const [id, o] of [...reg.entries()]) {
            if (!want.has(id)) {
                o.kill();
                reg.delete(id);
            }
        }

        bones.filter((b) => !b.parent).forEach((b) => b.layout());
        bones.forEach((b) => b.refresh());

        // Build the store list from the file order so the inspector shows every object
        const order: Obj[] = [];
        const seen = new Set<string>();
        for (const id of doc.order) {
            const o = reg.get(id);
            if (o && o.alive && !seen.has(id)) {
                order.push(o);
                seen.add(id);
            }
        }
        // Anything in the file but missing from order
        for (const id of want) {
            if (seen.has(id)) continue;
            const o = reg.get(id);
            if (o && o.alive) {
                order.push(o);
                seen.add(id);
            }
        }
        useObjectsStore.getState().setObjects(order);

        console.info(
            `[project] loaded ${doc.parts.length} part(s), ${doc.bones.length} bone(s); store has ${order.length} object(s)`,
            { partIds: createdPartIds, orderIds: order.map((o) => o.id) },
        );

        animation.load(doc.anim);

        if (doc.mode === "pose") {
            useObjectsStore.getState().setMode("pose");
        } else {
            useObjectsStore.getState().setMode("setup");
        }

        // projects from before the target / pole were bones: their markers are made now, and the old IK keys
        // (world positions) become ordinary bone keys on them
        const legacy: { c: IKConstraint; ik: IKState }[] = [];
        for (const ik of doc.ik || []) {
            const a = bone(ik.boneAId);
            const b = bone(ik.boneBId);
            if (!a || !b) {
                warnings.push(
                    `Could not restore IK “${ik.name}” (bones missing).`,
                );
                continue;
            }
            const t = ik.targetBoneId ? bone(ik.targetBoneId) : undefined;
            const p = ik.poleBoneId ? bone(ik.poleBoneId) : undefined;
            Bone.setSelection([a, b]);
            const c = addIKFromSelection(scene, t && p ? { target: t, pole: p } : undefined);
            if (!c) {
                warnings.push(`Could not restore IK “${ik.name}”.`);
                continue;
            }
            c.adoptId(ik.id);
            c.name = ik.name;
            c.enabled = ik.enabled;
            c.autoBase = ik.autoBase ?? true;
            if (!(t && p)) {
                legacy.push({ c, ik });
                c.targetBone.name = `${ik.name} target`;
                c.poleBone.name = `${ik.name} pole`;
                if (ik.targetHidden) c.targetBone.setVisible(false);
                if (ik.poleHidden) c.poleBone.setVisible(false);
                if (doc.mode === "pose") {
                    c.targetBone.poseX = ik.targetX - c.targetBone.baseX;
                    c.targetBone.poseY = ik.targetY - c.targetBone.baseY;
                    c.poleBone.poseX = ik.poleX - c.poleBone.baseX;
                    c.poleBone.poseY = ik.poleY - c.poleBone.baseY;
                    c.targetBone.layout();
                    c.poleBone.layout();
                }
            }
            if (doc.mode === "pose") c.solve();
            c.draw();
        }
        if (legacy.length) {
            const convert = (tracks: Tracks) => {
                for (const { c, ik } of legacy) {
                    const keys = tracks[ik.id];
                    if (!keys) continue;
                    const tb = c.targetBone;
                    const pb = c.poleBone;
                    tracks[tb.id] = keys.map((k) => ({
                        frame: k.frame,
                        rot: 0,
                        x: k.x - tb.baseX,
                        y: k.y - tb.baseY,
                        interp: k.interp,
                    }));
                    tracks[pb.id] = keys.map((k) => ({
                        frame: k.frame,
                        rot: 0,
                        x: (k.px ?? ik.poleX) - pb.baseX,
                        y: (k.py ?? ik.poleY) - pb.baseY,
                        interp: k.interp,
                    }));
                    delete tracks[ik.id];
                }
            };
            const st = useAnimationStore.getState();
            const tracks = copyTracks(st.tracks);
            convert(tracks);
            const animations: Record<string, AnimData> = {};
            for (const [name, d] of Object.entries(st.animations)) {
                const t = copyTracks(d.tracks);
                convert(t);
                animations[name] = { ...d, tracks: t };
            }
            useAnimationStore.setState({ tracks, animations });
            warnings.push(
                "This project is from before IK targets and poles were bones: they were converted (look for the green and purple markers in the bone list).",
            );
        }
        Bone.setSelection([]);
        useEffectsStore.getState().load(doc.effects);
        useNlaStore.getState().load(doc.sequences);

        useObjectsStore.getState().bump();
    } finally {
        history.release();
    }

    return { ok: true, warnings };
}

// ---------- scene refs + file save / load ----------

/** Call once from the Game scene so Save / Load know which scene to use. */
export function initProjectPersistence(scene: Scene, builder: ObjectBuilder) {
    sceneRef = scene;
    builderRef = builder;
    fileHandle = null;
    filePath = null;

    scene.events.once("shutdown", () => {
        sceneRef = null;
        builderRef = null;
        fileHandle = null;
        filePath = null;
    });
}

function supportsFilePicker(): boolean {
    return typeof window !== "undefined" && "showSaveFilePicker" in window;
}

/**
 * Save project to disk.
 * - First time: opens a "Save As" dialog so you pick the file in Explorer.
 * - Next times: overwrites that same file (no dialog).
 * Returns a short status message for the UI.
 */
export async function uiSaveProject(): Promise<string> {
    if (!sceneRef || !builderRef) return "Scene not ready";

    const doc = buildProject(sceneRef, builderRef);
    const json = JSON.stringify(doc, null, 2);

    if (isDesktop()) {
        try {
            const saved = await desktopSaveText(
                json,
                "project.json",
                filePath,
            );
            if (!saved) return "Cancelled";
            filePath = saved.path;
            return `Saved ${saved.name}`;
        } catch (e) {
            // the file may have been moved or deleted: ask again next time
            filePath = null;
            console.error("[project] save failed", e);
            return "Save failed";
        }
    }

    if (!supportsFilePicker()) {
        // Fallback for browsers without the File System Access API
        const url = URL.createObjectURL(
            new Blob([json], { type: "application/json" }),
        );
        const a = document.createElement("a");
        a.href = url;
        a.download = "project.json";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return "Downloaded (browser has no file picker)";
    }

    try {
        if (!fileHandle) {
            fileHandle = await window.showSaveFilePicker({
                suggestedName: "project.json",
                types: [
                    {
                        description: "Animation Tool project",
                        accept: { "application/json": [".json"] },
                    },
                ],
            });
        }

        const writable = await fileHandle.createWritable();
        await writable.write(json);
        await writable.close();
        return fileHandle.name ? `Saved ${fileHandle.name}` : "Saved";
    } catch (e) {
        const err = e as { name?: string; message?: string };
        if (err?.name === "AbortError") return "Cancelled";
        // Permission may have been lost — clear handle so next save asks again
        fileHandle = null;
        console.error("[project] save failed", e);
        return "Save failed";
    }
}

/** Force a new "Save As" dialog (forget the previous file). */
export async function uiSaveProjectAs(): Promise<string> {
    fileHandle = null;
    filePath = null;
    return uiSaveProject();
}

/**
 * Load a project from disk (open-file dialog).
 * Also remembers the file so the next Save overwrites it.
 */
export async function uiLoadProject(): Promise<{
    ok: boolean;
    message: string;
    warnings: string[];
}> {
    if (!sceneRef || !builderRef) {
        return { ok: false, message: "Scene not ready", warnings: [] };
    }

    try {
        let doc: ProjectDocument;

        if (isDesktop()) {
            const opened = await desktopOpenText();
            if (!opened) {
                return { ok: false, message: "Cancelled", warnings: [] };
            }
            doc = JSON.parse(opened.text) as ProjectDocument;
            // Remember so Save overwrites this file (only once we know it is a project)
            if (doc.format === "animation_tool_project") {
                filePath = opened.path;
            }
        } else if ("showOpenFilePicker" in window) {
            const [handle] = await window.showOpenFilePicker({
                types: [
                    {
                        description: "Animation Tool project",
                        accept: { "application/json": [".json"] },
                    },
                ],
                multiple: false,
            });
            const file = await handle.getFile();
            const text = await file.text();
            doc = JSON.parse(text) as ProjectDocument;
            // Remember so Save overwrites this file
            fileHandle = handle;
        } else {
            return {
                ok: false,
                message: "Open file picker not supported",
                warnings: [],
            };
        }

        if (doc.format !== "animation_tool_project") {
            return {
                ok: false,
                message: "Not a project file",
                warnings: [],
            };
        }

        const result = await applyProject(sceneRef, builderRef, doc);
        return {
            ok: result.ok,
            message: result.ok ? "Loaded" : "Load failed",
            warnings: result.warnings,
        };
    } catch (e) {
        const err = e as { name?: string };
        if (err?.name === "AbortError") {
            return { ok: false, message: "Cancelled", warnings: [] };
        }
        console.error("[project] load failed", e);
        return { ok: false, message: "Load failed", warnings: [] };
    }
}

/** Load from a File (e.g. hidden <input type="file"> fallback). */
export async function uiLoadProjectFile(file: File): Promise<{
    ok: boolean;
    message: string;
    warnings: string[];
}> {
    if (!sceneRef || !builderRef) {
        return { ok: false, message: "Scene not ready", warnings: [] };
    }
    try {
        const text = await file.text();
        const doc = JSON.parse(text) as ProjectDocument;
        if (doc.format !== "animation_tool_project") {
            return {
                ok: false,
                message: "Not a project file",
                warnings: [],
            };
        }
        // Can't get a FileSystemFileHandle from <input>, so next Save will ask again
        fileHandle = null;
        filePath = null;
        const result = await applyProject(sceneRef, builderRef, doc);
        return {
            ok: result.ok,
            message: result.ok ? "Loaded" : "Load failed",
            warnings: result.warnings,
        };
    } catch (e) {
        console.error(e);
        return { ok: false, message: "Load failed", warnings: [] };
    }
}
