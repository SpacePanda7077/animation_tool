/**
 * A part's "look" at one moment: how it is drawn on top of the bone pose. Keyed on the timeline like a bone.
 * Smear frames: stretch (sx, sy, along the part's own x / y axes, around its centre) and swap the picture (img).
 * Hit effects: opacity (alpha) and a colour flash (tint blended in by `flash`, 0..1).
 * Dependency free: the preview, the exporters and the game runtime all read it.
 */
export type Look = {
    sx: number;
    sy: number;
    alpha: number;
    flash: number;
    /** "#rrggbb" flash colour */
    tint: string;
    /** texture / image name to draw instead of the part's own, "" = its own */
    img: string;
};

export const DEFAULT_LOOK: Look = { sx: 1, sy: 1, alpha: 1, flash: 0, tint: "#ffffff", img: "" };

export const isDefaultLook = (l: Look | null | undefined) =>
    !l ||
    (l.sx === 1 && l.sy === 1 && l.alpha === 1 && l.flash <= 0 && !l.img);

/** `#rrggbb` -> 0xrrggbb */
export const lookColor = (t: string) => parseInt(t.replace("#", ""), 16) || 0;
