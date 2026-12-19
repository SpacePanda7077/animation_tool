/**
 * The exported file ("animation_tool" JSON, version 1).
 *
 *  - Angles are RADIANS, positions are world units (pixels), time is in FRAMES (see `fps` for seconds).
 *  - Bones are listed parents first, so one pass in order is enough to compute every world transform.
 *  - Everything refers to bones by NAME (names are made unique on export).
 *  - A bone's setup transform is relative to its parent (world for a root bone).
 *  - Animation keys are POSE OFFSETS added on top of the bone's setup transform:
 *        local.x        = bone.x + key.x
 *        local.y        = bone.y + key.y
 *        local.rotation = bone.rotation + key.rotation
 *    A bone without keys keeps its setup transform.
 *  - Parts (rectangles and sprites) are listed in draw order, BACK to FRONT.
 *    A part with a bone is placed relative to that bone (x/y in the bone's rotated frame), a free part is in world space.
 *    The size is the final size (scale already applied); the part is centred on its x/y.
 *    A sprite is its image stretched to that size, so draw it with that display size, not its natural size.
 */
export type ExportInterp = "linear" | "smooth" | "step";

export type ExportBone = {
    name: string;
    /** name of the parent bone, null for a root bone */
    parent: string | null;
    length: number;
    /** setup position: relative to the parent's pivot, in the parent's rotated frame (world for a root).
     *  A connected bone sits on its parent's tip: x = parent.length, y = 0. */
    x: number;
    y: number;
    /** setup rotation relative to the parent (world for a root) */
    rotation: number;
    /** true = the bone starts at its parent's tip (informational, x / y already say it) */
    connected: boolean;
};

/** one bone influence on a mesh vertex (weights should sum to ~1) */
export type ExportVertexWeight = {
    /** bone name (same names as in `bones`) */
    bone: string;
    weight: number;
};

/** one vertex of a skinned mesh, in pixels relative to the mesh center at the setup pose */
export type ExportMeshVertex = {
    x: number;
    y: number;
    u: number;
    v: number;
    weights: ExportVertexWeight[];
};

export type ExportPart = {
    name: string;
    /** "rect" = coloured rectangle, "sprite" = picture, "mesh" = skinned mesh */
    type: "rect" | "sprite" | "mesh";
    /** sprites and meshes: the image file name as it was imported */
    image?: string;
    /** name of the controlling bone (hierarchy parent), null = free (world space).
     *  For meshes this is only the overall transform parent; deformation uses `vertices[].weights`. */
    bone: string | null;
    x: number;
    y: number;
    rotation: number;
    width: number;
    height: number;
    /** "#rrggbb" (sprites/meshes have no fill, they always say "#ffffff") */
    color: string;
    visible: boolean;
    /** meshes only: vertices in pixels, relative to the part's center (x right, y down), at the setup pose */
    vertices?: ExportMeshVertex[];
    /** meshes only: triangle indices (flat list, 3 per triangle) */
    indices?: number[];
    /** meshes with "smooth bend": bone names, root first; the mesh follows one curve through them */
    curve?: string[];
};

/**
 * A 2-bone IK constraint (a leg, an arm). Animations do NOT key it: they play as ordinary bone keys.
 * In the game you drive it from code (target position, optional pole, weight), and it overrides the two bones.
 */
export type ExportIK = {
    name: string;
    /** the upper bone (thigh / upper arm) */
    boneA: string;
    /** the lower bone (shin / forearm); its parent is boneA. For a long chain: the tip bone */
    boneB: string;
    /** a chain of more than two bones (tail, cape): every bone from boneA down to boneB, root first. Missing = two bones */
    chain?: string[];
    /** which way the middle joint (knee / elbow) bends: the side of the root -> target line the pole was on, 1 or -1 */
    bend: 1 | -1;
    /** name of the target object in the editor ("Left leg target"); older files don't have it, then it is "<name> target" */
    target?: string;
    /** name of the pole object in the editor ("Left leg pole") */
    pole?: string;
};

/** a named attachment point on a bone: put effects, weapons, etc. there */
export type ExportPoint = {
    /** unique among all points */
    name: string;
    /** the bone it is attached to */
    bone: string;
    /** in the bone's frame: x along the bone from its pivot, y across it (pixels) */
    x: number;
    y: number;
    /** relative to the bone's rotation (radians) */
    rotation: number;
};

/** something your game should react to at a moment of an animation */
export type ExportEvent = {
    frame: number;
    /** frame / fps */
    time: number;
    name: string;
    /** the three free parameters, left out when unused (0 / "") */
    int?: number;
    float?: number;
    text?: string;
    /** name of an attachment point (see `points`) the event happens at */
    point?: string;
};

/**
 * A particle effect your game recreates with its own particle system. Particles are random, so runs never look
 * identical, but every field means the same everywhere: angles in DEGREES (0 = right, 90 = down), time in SECONDS,
 * distances in pixels. See effects/effect.ts for the reference simulation and exactly how each field is used.
 */
export type ExportEffect = {
    name: string;
    /**
     * "particles": use the particle fields. "trail": a ribbon following the emitter's path, fading out behind it.
     * A trail uses `duration`, `blend`, `colorStart` / `colorEnd`, `alphaStart` / `alphaEnd` and the `trail*` fields only.
     */
    type: "particles" | "trail";
    /** trail: seconds a point lives (the length of the tail) */
    trailLife: number;
    /** trail: width in px at the newest end ("swipe": the length of the edge) */
    trailWidth: number;
    /** trail: width at the oldest end as a fraction of `trailWidth` (0 = tapers to a point) */
    trailWidthEnd: number;
    /** trail: "ribbon" = a band centred on the path; "swipe" = an edge from the emitter, `trailWidth` px along the emitter's rotation */
    trailStyle: "ribbon" | "swipe";
    /** trail: add a point once the emitter moved this far (px) */
    trailMinDist: number;
    /** "burst": `count` particles at once. "stream": `rate` per second. */
    mode: "burst" | "stream";
    count: number;
    rate: number;
    /** stream: emits this long (0 = endless). burst: loop cycle length (0 = longest lifetime) */
    duration: number;
    loop: boolean;
    maxParticles: number;
    /** emitter shape: circle radius = shapeW, rect = shapeW x shapeH, line length = shapeW (across the emit direction) */
    shape: "point" | "circle" | "rect" | "line";
    shapeW: number;
    shapeH: number;
    /** centre of the emit cone and its total width */
    angle: number;
    spread: number;
    /** start speed (px/s) and lifetime (s), random between min and max */
    speedMin: number;
    speedMax: number;
    lifeMin: number;
    lifeMax: number;
    /** acceleration px/s^2 (+y = down) and drag: speed *= (1 - drag * dt) */
    gravityX: number;
    gravityY: number;
    drag: number;
    /** "world": particles stay where they were born. "local": they move with the emitter. */
    space: "world" | "local";
    particle: "circle" | "square" | "streak";
    /** start size (px, streak = length), random between min and max; sizeEnd = fraction of it at the end of life */
    sizeMin: number;
    sizeMax: number;
    sizeEnd: number;
    /** "#rrggbb" at birth and at death, opacity at birth and at death (blended linearly over the life) */
    colorStart: string;
    colorEnd: string;
    alphaStart: number;
    alphaEnd: number;
    blend: "normal" | "add";
    /** start rotation (degrees) and spin (degrees/s), random between min and max */
    rotMin: number;
    rotMax: number;
    spinMin: number;
    spinMax: number;
    faceVelocity: boolean;
};

/** an effect started by an animation */
export type ExportFxClip = {
    /** name of an entry of `effects` */
    effect: string;
    frame: number;
    /** frame / fps */
    time: number;
    /** "world": fixed place (x / y are world pixels). "bone": a bone's pivot. "tip": the far end of a bone (pivot + `length` along its rotation). "point": an attachment point. */
    kind: "world" | "bone" | "tip" | "point";
    /** bone name or point name, missing for "world" */
    target?: string;
    /** offset from the target in the target's rotated frame (world axes for "world"), pixels */
    x: number;
    y: number;
    scale: number;
    /** radians, added to the target's rotation */
    rotation: number;
    /** "#rrggbb" to multiply onto the effect's colours, missing = none */
    tint?: string;
    /**
     * Values that replace the effect's own for this clip only (effect field name -> value).
     * Missing when there are none.
     */
    overrides?: Record<string, number | string>;
    /**
     * Keyed parameters, blended LINEARLY between keys (colours per channel, holding the first / last value outside
     * them). Parameter name -> keys sorted by time. Names: `x`, `y`, `scale`, `rotation` (radians), `tint`, and any
     * numeric or colour field of the effect (`rate`, `speedMax`, `colorStart`, ...). `frame` / `time` are counted from
     * the START OF THE CLIP. Treat it like changing a live particle system: look and spawn values (speed, lifetime,
     * size, colours, opacity, angle, spread, rate, shape) apply to particles born after the key; gravity and drag
     * act on every living particle. Missing when nothing is keyed.
     */
    keys?: Record<string, { frame: number; time: number; value: number | string }[]>;
    /** how long it plays, in frames. Stream: emits for this long. Burst: shown for this long, then cut. Missing = automatic (a stream uses its own duration, or runs until the animation ends; a burst lives out its particles). */
    length?: number;
};

export type ExportKey = {
    frame: number;
    /** frame / fps */
    time: number;
    /** pose offsets on top of the bone's setup transform */
    rotation: number;
    x: number;
    y: number;
    /** how the value moves from this key to the next one */
    interp: ExportInterp;
    /** true = the rotation goes straight from this key's value to the next key's value (no shortest-path wrap).
     *  Missing = the short way round (the exporter already made the values continuous, so linear blending works). */
    direct?: boolean;
};

/**
 * A key of a part's "look" (smear frames, hit flashes). Between two keys the numbers blend as `interp` says;
 * `tint` and `image` hold until the next key. Stretch is along the part's own x / y axes, around its centre.
 */
export type ExportLookKey = {
    frame: number;
    time: number;
    /** stretch along the part's x axis (1 = none) */
    sx: number;
    sy: number;
    /** 0..1 */
    alpha: number;
    /** 0..1: how far the picture is tinted to `tint` */
    flash: number;
    /** "#rrggbb", the flash colour */
    tint?: string;
    /** draw this picture (a part's `image` name) instead of the part's own */
    image?: string;
    interp: ExportInterp;
};

/**
 * A key of the whole character's size / mirroring (made by sequences in the editor). The pose from `solve` already has it
 * applied: everything is scaled around the root bone, and flipped left-right when `flip` is true.
 * `scale` blends as `interp` says; `flip` holds until the next key.
 */
export type ExportBodyKey = {
    frame: number;
    time: number;
    scale: number;
    flip: boolean;
    interp: ExportInterp;
};

export type ExportAnimation = {
    fps: number;
    /** last frame (frames run 0..end) */
    end: number;
    /** end / fps */
    duration: number;
    loop: boolean;
    /** true = a key on every frame, so only linear blending is needed to play it back */
    baked: boolean;
    /** keys per bone name, sorted by frame */
    bones: Record<string, ExportKey[]>;
    /** events, sorted by frame (missing when there are none) */
    events?: ExportEvent[];
    /** effects this animation starts, sorted by frame (missing when there are none) */
    effects?: ExportFxClip[];
    /** look keys per part name, sorted by frame (missing when there are none) */
    look?: Record<string, ExportLookKey[]>;
    /** size / mirroring of the whole character, sorted by frame (missing when it never changes) */
    body?: ExportBodyKey[];
};

export type ExportData = {
    /** optional: the pictures the parts use, as PNG data URLs keyed by the part's `image` name ("Embed images" in the export dialog) */
    images?: Record<string, string>;
    format: "animation_tool";
    version: 1;
    units: { angle: "radians"; position: "pixels"; time: "frames" };
    bones: ExportBone[];
    /** draw order, back to front */
    parts: ExportPart[];
    animations: Record<string, ExportAnimation>;
    /** particle effects (missing when there are none) */
    effects?: ExportEffect[];
    /** attachment points (missing when there are none) */
    points?: ExportPoint[];
    /** IK constraints (missing when the scene has none) */
    ik?: ExportIK[];
};
