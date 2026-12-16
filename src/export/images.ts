import { Sprite } from "../game/game-components/objects/objetcs/Sprite";
import { Mesh } from "../game/game-components/objects/objetcs/Mesh";
import { useObjectsStore } from "../store/object-store";

/** Every image the sprites and meshes use, as PNG data URLs keyed by the part's image name (what `part.image` says). */
export function collectImages(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const o of useObjectsStore.getState().objects) {
        if (!(o instanceof Sprite || o instanceof Mesh)) continue;
        const key = o.textureKey;
        if (out[key]) continue;
        try {
            const src = o.scene.textures.get(key).getSourceImage() as
                | HTMLImageElement
                | HTMLCanvasElement;
            const w = (src as HTMLImageElement).naturalWidth || src.width;
            const h = (src as HTMLImageElement).naturalHeight || src.height;
            const c = document.createElement("canvas");
            c.width = w;
            c.height = h;
            c.getContext("2d")!.drawImage(src, 0, 0);
            out[key] = c.toDataURL("image/png");
        } catch (e) {
            console.warn(`[export] could not read image "${key}"`, e);
        }
    }
    return out;
}
