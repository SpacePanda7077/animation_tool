# Animation export

**Timeline → ⭳ Export** opens a dialog: pick a name, optionally *Bake every frame*, then **Download** or **Copy JSON**.
The file always contains the **setup pose** + the keyframes, no matter which mode you are in or where the playhead is.

| file | what it is |
| --- | --- |
| `format.ts` | the file format, fully commented (copy into your game for the types) |
| `runtime.ts` | dependency-free player: `solve()`, `frameAtTime()`, `sampleKeys()` (copy into your game) |
| `export-animation.ts` | editor side: `buildExport()` reads the scene and writes the file |
| `phaser/skeletor-phaser.ts` + `phaser/README.md` | the Phaser 4 runtime and its guide |

## Quick facts
- Angles are **radians**, positions are pixels, key times are in **frames** (`time` = seconds is included too).
- Bones are listed **parents first**. Names are made unique on export (the dialog tells you if it renamed something).
- A key is a **pose offset** on top of the bone's setup transform, so you can re-tune the setup later without redoing the animation.
- `parts` are the rectangles / sprites / meshes in **draw order, back to front**. A part with a `bone` is placed relative to that bone.
- Interpolation per key: `linear`, `smooth` (smoothstep) or `step`. *Bake every frame* turns everything into `linear` keys on whole frames.
- **Meshes** (`type: "mesh"`) include `vertices` (local x/y, u/v, bone weights) and `indices`. `solve()` returns skinned world-space vertices for them. A mesh with `curve` (bone names) follows a smooth curve through those bones instead of its weights.

## Using it in Phaser (example)
```ts
import { solve, frameAtTime } from "./runtime";
import type { ExportData } from "./format";

const data: ExportData = await (await fetch("assets/hero.json")).json();
const anim = data.animations.walk;

// one rectangle per part (swap these for sprites later), depth = draw order
const shapes = new Map(
    data.parts.map((p, i) => [
        p.name,
        this.add.rectangle(0, 0, p.width, p.height, parseInt(p.color.slice(1), 16)).setDepth(i),
    ]),
);

// in update(time):
const pose = solve(data, "walk", frameAtTime(anim, time / 1000));
for (const p of pose.parts)
    shapes.get(p.name)!.setPosition(p.x, p.y).setRotation(p.rotation).setVisible(p.visible);
```
Use `solve(data, null, 0)` for the setup pose. `pose.bones[name]` gives every bone's world pivot / rotation / tip, handy for attaching things to a hand.

## Events and attachment points
- **Attachment points** (`data.points`) are named spots on a bone (a muzzle, a hand, a foot): `{ name, bone, x, y, rotation }` in the bone's own frame (x along the bone from its pivot). Point names are unique. Get one in the world with `solvePoint(data, pose, "muzzle")` → `{ x, y, rotation }`. Add them in the editor: select a bone → **Points** → *Add point*.
- **Events** (`animation.events`) are named moments your game reacts to: `{ frame, time, name, int?, float?, text?, point? }`. `int`, `float` and `text` are free parameters (left out when unused); `point` optionally names an attachment point it happens at (a muzzle flash at "muzzle"). Add them in the timeline's **Events** row.
- Call `eventsBetween(anim, lastFrame, nowFrame)` every update; it returns the events passed since last time and handles a loop wrapping round the end.
```ts
const now = frameAtTime(anim, t);
for (const e of eventsBetween(anim, last, now)) {
    if (e.name === "footstep") sound.play("step");
    if (e.name === "shoot" && e.point) spawnFlash(solvePoint(data, pose, e.point)!);
}
last = now;
```

## Particle effects
**Effects** (top bar) opens the effect designer: pick a starting point (explosion, sparks, smoke, muzzle flash, dust, fire), tweak the parameters and watch it run. Effects are saved with the project and exported as `data.effects` (a list of `ExportEffect`).

Your game recreates them with its own particle system, so the randomness differs, but each parameter means the same everywhere (angles in degrees, time in seconds, distances in pixels, see `format.ts`). `effects/effect.ts` is a dependency-free reference simulation (`EffectSim`) that shows exactly how every field is used. Copy it as a guide or use it as is.

### Effect clips
An animation can start effects (`animation.effects`): `{ effect, frame, time, kind, target?, x, y, scale, rotation, tint?, length? }`. Call `effectsBetween(anim, lastFrame, nowFrame)` every update (like `eventsBetween`) and, for each clip returned, start the particle effect called `clip.effect` at its target (`kind` "world": at x / y; "bone": at that bone's pivot; "tip": at the far end of that bone (pivot + its `length` along its rotation); "point": at that attachment point), then offset it by x / y in the target's rotated frame, rotate by `rotation` (radians), scale by `scale` and tint with `tint`. A burst fires once (with `length` it is cut off after that many frames); a stream emits for its own duration, or for `length` frames when given, or until the animation ends. Clips ignore the effect's `loop` setting. Add them in the timeline's **FX** row.

#### Keyed effect parameters
A clip can also carry `overrides` (fixed values that replace the effect's own for this clip) and `keys` (parameters animated over the clip's playing time): `keys.rate = [{ frame, time, value }, ...]`. Keys are counted from the start of the clip and blended linearly (colours per channel); before the first key and after the last the value holds. Names are `x`, `y`, `scale`, `rotation` (radians), `tint`, and any number or colour field of the effect (`rate`, `speedMax`, `colorStart`, ...). Treat them like changing a live particle system: look and spawn values (speed, lifetime, size, colours, opacity, angle, spread, rate, shape) apply to particles born after the key; gravity and drag act on every living particle. `effects/clip.ts` has the reference evaluation (`paramAt`, `defAt`, `transformAt`).

### Trails
An effect of `type: "trail"` is a ribbon: while its clip plays, record the emitter's position every frame (add a point once it moved `trailMinDist` px), draw a band through the points, and let each point fade over `trailLife` seconds: width goes from `trailWidth` to `trailWidth * trailWidthEnd`, colour from `colorStart` to `colorEnd`, opacity from `alphaStart` to `alphaEnd`. `trailStyle: "swipe"` draws an edge instead of a band: from each point, `trailWidth` px along the emitter's rotation (a blade sweeping through the air). A trail emits for the clip's duration (`length`, the effect's `duration`, or until the animation ends) and then fades out. `effects/effect.ts` has the reference (`TrailSim`, `eachQuad`).

## Binary file (.skel)

The export dialog can also write the data as a compact binary file. `decodeBinary(bytes)` (in `binary.ts`) gives back the
same object the JSON contains, so everything above works unchanged. Byte layout: `BINARY.md`.

## Phaser plugin

`phaser/skeletor-phaser.ts` plays either file in Phaser 4 (setup in its header comment, full guide in `phaser/README.md`). Import it once and you get
`this.load.skeleton(key, url)` and `this.add.skeleton(x, y, key, "idle")` (or use the scene plugin, `this.skeletor.add(...)`).
It draws sprites, rectangles and skinned meshes, emits `event` / `event:<n>` / `loop` / `complete`, runs the animation's effect clips
(particles and trails), and offers:

- playback: `play` (with `fade` crossfades), `blend`, `pause`, `setTimeScale`, `playLayer` (animations on some bones only, on top of the base)
- `faceLeft` / `faceRight` / `flip` / `faceTowards`, `aimBone`, `setBoneRotation` (procedural control on top of the animation)
- IK: `setIK`, poles, bend, weights, objects bound to targets, and `plantBone` (foot planting on uneven ground)
- `setSkin`, `setPartImage`, `setLit`, `attachToBone`, `attach(obj, point)`, `getPoint`, `getBone`, `getBoneLocal`, `playEffect`

It needs these files next to it: `format.ts`, `binary.ts`, `runtime.ts`, `effects/effect.ts`, `effects/clip.ts`.

`solve(data, animation, frame, ik?, control?)` in `runtime.ts` takes IK targets (`{ [constraintName]: { x, y, weight?, pole?, bend? } }`, skeleton space;
`pole` is a point the joint bends towards, `bend` forces a side). The optional `control` (`PoseControl`) replaces the single-animation sampling with your own
per-bone offsets (`delta`) and can change a bone's world rotation before IK (`rotate`); the Phaser plugin uses both for blending, layers and overrides.

### Embedded images
With **Embed images** ticked (default) the export file carries its pictures (`images`, PNG data URLs; in `.skel` raw PNG bytes
at the end of the body, before the string table). The Phaser plugin turns them into textures itself, so you load one file and
nothing else. A texture you already loaded under the same name is used instead. `Skeleton.ready` is true once they are decoded.

## Smear frames and hit effects (part look)
`animation.look` maps a part name to keys: `sx`, `sy` (stretch along the part's own x / y axes, around its centre),
`alpha`, `flash` + `tint` (the picture blended toward a colour, only where it is opaque) and `image` (draw another picture,
e.g. a hand-drawn smear, instead of the part's own). Numbers blend as `interp` says; `tint` and `image` hold until the next
key. `solve()` returns the blended values as `part.look`; the Phaser plugin applies them (flash is a full tint fill in
Phaser, so it switches on above a small amount instead of blending). In the editor: pose mode, select a part, "Look" panel
in the inspector; each change keys the current frame, and the part gets a ✨ row on the timeline.

## Size and mirroring of the whole character (sequences)
An animation made from an NLA sequence can carry `animation.body`: keys `{ frame, time, scale, flip, interp }`.
`scale` blends as `interp` says, `flip` (mirrored left-right) holds until the next key. `solve()` already applies it:
everything is scaled around the root bone's pivot and mirrored when `flip` is true (bones' `rotation` is the mirrored
direction, parts get a negative `width` and the negated `rotation`, mesh vertices are moved). `solvePoint()` follows it too.
`pose.body` tells you what was applied. In binary files this needs SKEL version 3 (written only when an animation has it,
so files without it stay readable by older readers).
