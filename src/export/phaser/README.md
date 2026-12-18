# Skeletor for Phaser

A runtime for playing skeletal animations exported from the Skeletor editor inside a Phaser 4 game. It loads the exported file (`.skel` binary or JSON), builds the character from its sprite, rectangle and mesh parts, and gives you animation playback, crossfading and blending, layered animations, procedural bone control, two-bone IK, foot planting, attachments, skins and lighting. It also plays what the file itself carries: animation events, particle and trail effects, attachment points, look keys (smears, flashes) and body scale / mirroring.

- One runtime file (`phaser/skeletor-phaser.ts`) on top of the editor's own solver (`runtime.ts`), so what you see in the editor is what you get in game
- Adds `this.load.skeleton()` and `this.add.skeleton()` to Phaser (and a scene plugin, `this.skeletor.add()`, if you prefer)
- Every feature in this guide works with meshes, effects and events too

---

## Contents

1. [Installation](#1-installation)
2. [Quick start](#2-quick-start)
3. [Core concepts](#3-core-concepts)
4. [Loading and creating](#4-loading-and-creating)
5. [Animation playback](#5-animation-playback)
6. [Animation layers](#6-animation-layers)
7. [Facing](#7-facing)
8. [Bone overrides](#8-bone-overrides)
9. [Inverse kinematics](#9-inverse-kinematics)
10. [Foot planting](#10-foot-planting)
11. [Parts, skins and lighting](#11-parts-skins-and-lighting)
12. [Attachments](#12-attachments)
13. [Reading bones](#13-reading-bones)
14. [Events](#14-events)
15. [Update order and timing](#15-update-order-and-timing)
16. [Recipes](#16-recipes)
17. [Troubleshooting](#17-troubleshooting)
18. [Export format reference](#18-export-format-reference)
19. [Limitations](#19-limitations)
20. [Effects, points, meshes and files](#20-effects-points-meshes-and-files)

---

## 1. Installation

Copy these files into your project, **keeping the relative layout** (the runtime imports its neighbours by relative path):

```
export/format.ts            the file format types
export/binary.ts            reads .skel files
export/runtime.ts           the pose solver (no Phaser in it)
export/phaser/skeletor-phaser.ts
effects/effect.ts           particle and trail simulation
effects/clip.ts             keyed effect parameters
```

Then import the plugin once, anywhere before you create a skeleton:

```ts
import "./export/phaser/skeletor-phaser";
```

Importing the file registers `this.add.skeleton()` and `this.load.skeleton()`.

### Registering through the game config (optional)

If you prefer `this.skeletor.add(x, y, "hero")`, install the scene plugin (it also registers the two methods above):

```ts
import { SkeletorPlugin } from "./export/phaser/skeletor-phaser";

new Phaser.Game({
    plugins: {
        scene: [{ key: "SkeletorPlugin", plugin: SkeletorPlugin, mapping: "skeletor" }],
    },
});
```

### Requirements

- Phaser 4 (meshes are drawn with `add.mesh2d`)
- TypeScript is recommended. The file augments `Phaser.GameObjects.GameObjectFactory`, `Phaser.Loader.LoaderPlugin` and `Phaser.Scene`, so `add.skeleton`, `load.skeleton` and `this.skeletor` are typed.

---

## 2. Quick start

```ts
import "./export/phaser/skeletor-phaser";

class GameScene extends Phaser.Scene {
    hero!: Skeleton;

    preload() {
        // loads the .skel (or .json) and every image it references (looked up next to it, unless embedded in the file)
        this.load.skeleton("hero", "assets/hero/hero.skel");
    }

    create() {
        // (400, 500) is where the rig's origin, its feet, ends up
        this.hero = this.add.skeleton(400, 500, "hero", "idle");
    }

    update() {
        const pointer = this.input.activePointer;
        const moving = /* your input */ false;

        this.hero.faceTowards(pointer.worldX, 0.12);                  // flip left / right
        this.hero.play(moving ? "run" : "idle", { fade: 0.15 });      // safe to call every frame
        this.hero.aimBone("arm_R", pointer.worldX, pointer.worldY);   // procedural aim on top of the animation
        this.hero.setIK("IK 1", groundX, groundY);                    // a leg reaches a world point
    }
}
```

`Skeleton` is exported from `skeletor-phaser.ts`:

```ts
import { Skeleton } from "./export/phaser/skeletor-phaser";
```

---

## 3. Core concepts

### Rig

A rig is everything in one exported file that can be shared by every skeleton made from it: bones, parts, animations and IK constraints. The runtime builds it once per file (cached by the data object) and every `Skeleton` created from the same data reuses it.

### Origin

The rig is authored around `(0, 0)` in the editor. `add.skeleton(x, y, ...)` puts that origin at `(x, y)`. Build your character with its feet, or whatever it should stand on, at the origin.

### Bones and pose

Each bone has a setup pose (position, rotation, length). Animations store **offsets** from the setup pose: a rotation offset and an x/y position offset per bone per keyframe. The runtime samples the playing animations, adds the offsets to the setup pose and solves the hierarchy from parents to children.

Bones must be listed **parents first** in the file. The editor exports them that way.

### Parts

A part is a drawable (a sprite image, a coloured rectangle, or a skinned mesh) attached to a bone with its own offset and rotation. Parts are drawn in the order they appear in the file, back to front.

### Coordinate spaces

This is the most common source of confusion. There are three spaces:

| Space | What it is | Where you meet it |
|---|---|---|
| **World** | Scene coordinates, after the skeleton's position, flip, scale and rotation | `setIK`, `setIKPole`, `aimBone`, `aimAttached`, `getBone`, `getPoint`, targets from `getIKTarget` |
| **Skeleton space** | Coordinates inside the skeleton, before its position and flip | `getBoneLocal`, children added with `attachToBone`, anything you `add()` to the skeleton |
| **Bone space** | Relative to one bone: x along the bone, y across it | `attachToBone` offsets (`x`, `y`) |

Everything that takes a position **from the game** takes **world** coordinates, and the runtime converts into skeleton space itself with the inverse of the object's world matrix. That is why flipping the character never needs mirror maths in your code.

### Angles and units

All angles are radians. Positions are pixels. Animation time is in frames in the file and seconds in the API (`duration = end / fps`).

---

## 4. Loading and creating

### `this.load.skeleton(key, url, imageFolder?)`

Loads the file under `key` (a `.skel` or `.bin` URL is read as the binary format, anything else as JSON), then queues every image that sprite and mesh parts (and look keys) reference.

- Nothing else to load when the file was exported with **Embed images**: the pictures are inside it.
- Images are looked up next to the file unless you pass `imageFolder`.
- Images are registered under their exact file name from the export (for example `body.png`).
- Images already in the texture manager are not loaded twice.

```ts
this.load.skeleton("hero", "assets/hero/hero.skel");
this.load.skeleton("hero", "assets/hero/hero.json", "assets/shared-parts/");
```

### `this.add.skeleton(x, y, source, options?)`

Creates a `Skeleton` and adds it to the scene.

| Parameter | Type | Description |
|---|---|---|
| `x`, `y` | `number` | World position of the rig origin |
| `source` | `string \| ExportData` | A cache key from `load.skeleton` / `load.binary` / `load.json`, or the parsed data itself (`parseSkeleton(...)`) |
| `options` | `string \| SkeletonOptions` | An animation name, or an options object |

```ts
this.add.skeleton(400, 500, "hero", "idle");
this.add.skeleton(400, 500, "hero", { animation: "idle", facing: "left", speed: 1, lit: true });
```

### `SkeletonOptions`

| Option | Type | Default | Description |
|---|---|---|---|
| `animation` | `string` | none | Animation to start with. Without one, the skeleton shows its setup pose |
| `speed` | `number` | `1` | Playback speed for everything on this skeleton |
| `facing` | `"left" \| "right"` | as authored | Initial facing |
| `authoredFacing` | `"left" \| "right"` | `"right"` | Which way the art faces in the editor. `setFacing` flips relative to this |
| `lit` | `boolean` | `false` | Start with picture parts affected by the scene's lights |
| `texture` | `(image) => string` | file name, else the name without `.png` | Which texture key draws a part's image file name |

`Skeleton` extends `Phaser.GameObjects.Container`, so position, scale, rotation, depth, alpha, tweens and parenting all work as usual. It updates itself every frame; you do not need to call anything to advance it.

If a picture is not loaded, the runtime logs one warning listing the missing textures and what to load. With embedded images the parts appear a moment after creation (`skeleton.ready` is `true` once they exist).

`this.add.skeleton` and `this.skeletor.add` do the same thing; `this.skeletor.data(key)` returns the parsed data.

`skeleton.rigData` is the parsed file the skeleton was made from. (It is not called `data`, because Phaser game objects already have a `data` property for `setData` / `getData`.)

---

## 5. Animation playback

### `play(name, options?)`

Plays an animation. Calling it every frame with the same name is safe: it keeps playing. A non-looping animation plays once and holds its last frame. Events on frame 0 fire right away.

```ts
hero.play("run");
hero.play("run", { fade: 0.2 });                  // crossfade from whatever is playing
hero.play("dive", { loop: false, restart: false });
hero.play("throw", { restart: true });            // retrigger from the start
```

| Option | Type | Default | Description |
|---|---|---|---|
| `fade` | `number` | `0` | Seconds to crossfade from the current animation. The old one keeps moving while it fades out |
| `loop` | `boolean` | animation's own flag | Override looping |
| `speed` | `number` | `1` | Speed of this animation |
| `startTime` | `number` | `0` | Start this many seconds in (`from` is the same thing) |
| `restart` | `boolean` | `false` | Play from the start even if it is already the current animation |

Without `restart`, calling `play` with the name of an animation that is **still playing** does nothing (apart from updating `speed` / `loop` if you pass them). A non-looping animation that has **finished** starts over when you call `play` with its name again, so `play("attack")` on a click works. Use `restart: true` to also retrigger one that is still running.

An unknown name throws an error listing the available animations. (`blend`, `playLayer` and the other methods only warn.)

### `blend(weights, options?)`

Mixes several animations at once, for example from movement speed.

```ts
hero.blend({ walk: 0.3, run: 0.7 });
hero.blend({ walk: 1 - t, run: t }, { fade: 0.2 });
```

- Weights are relative.
- Blended animations share one phase, so footsteps stay in sync even when the clips have different lengths.
- Call it every frame with new weights, or once with `fade` to ease into a mix.
- Anything not mentioned fades out.
- While blending, `animation` returns `null`.

| Option | Description |
|---|---|
| `speed` | Playback speed of the shared phase |
| `fade` | Seconds to ease the weights |

### Transport

| Method | Description |
|---|---|
| `stop()` | Stops everything (base animations and layers) and returns to the setup pose |
| `pause()` / `resume()` | Pause and resume. While paused, time does not advance and no events fire |
| `setTimeScale(s)` | Speed of everything on this skeleton. `1` normal, `0.5` slow motion |
| `setTime(seconds)` | Jump the current animation to a time. Useful to sync two characters |

### Queries

| Member | Description |
|---|---|
| `animationName` | Name of the current animation (the newest while crossfading). `null` when stopped or blending |
| `animation` | The current animation's data from the file (`fps`, `end`, `events`, ...), or `null` |
| `time`, `speed`, `loop` | Seconds into the current animation, its speed and loop flag (read and write) |
| `frame()` | The current frame (fractional) |
| `animations()` / `getAnimationNames()` | Every animation name in the file |
| `isPlaying(name?)` | Whether the current animation is playing (and matches `name` if given). `false` while paused |
| `has(name)` | Whether the file contains an animation with this name |
| `getAnimationNames()` | All animation names |

### Interpolation

Keys interpolate by the `interp` value on the earlier key:

- `linear`: straight line between keys
- `smooth`: smoothstep easing
- `step`: holds the earlier key until the next one

Rotations interpolate the short way round, never more than half a turn. Before the first key and after the last key, the first and last values are held.

---

## 6. Animation layers

Layers play an animation on top of the base one, on some bones only. Use them for upper-body actions while the legs keep running: throw, reload, heal, flinch.

```ts
hero.play("run");                                                    // the base
hero.playLayer("upper", "throw", { bones: ["spine"], loop: false }); // the spine and everything above it throws
```

### `playLayer(slot, name, options?)`

A **slot** is a name for the layer (`"upper"`, `"face"`). Each slot plays one animation. A new animation in the same slot crossfades from the old one. Different slots play at the same time. Calling with the same animation every frame is fine.

| Option | Type | Default | Description |
|---|---|---|---|
| `bones` | `string[]` | all bones | Only these bones (and, by default, everything below them) play the animation |
| `children` | `boolean` | `true` | Include the bones below the listed ones |
| `except` | `string[]` | none | Leave these bones (and the ones below them, if `children`) out |
| `mode` | `"replace" \| "add"` | `"replace"` | `replace`: the layer takes over the masked bones it has keys for. `add`: its movement is added on top (breathing, hit reactions) |
| `priority` | `number` | `0` | Higher is applied last, so it wins where layers overlap. Equal priority: the later one wins |
| `weight` | `number` | `1` | 0 to 1: how strongly it applies. Calling again with another weight changes it |
| `fade` | `number` | `0.1` | Seconds to fade in |
| `fadeOut` | `number` | `fade` | Seconds to fade out at the end of a non-looping animation, or on `stopLayer` |
| `loop` | `boolean` | animation's flag | Override looping |
| `speed` | `number` | `1` | Playback speed |
| `startTime` | `number` | `0` | Start this many seconds in |
| `restart` | `boolean` | `false` | Start over even if it is already playing in this slot |
| `keyedOnly` | `boolean` | `true` | `true`: only bones the animation has keys for are touched, so the rest keeps playing the base. `false`: every masked bone is forced to this animation, a bone with no keys goes to its setup pose |

The layer animation only needs keys for the bones that should move.

A non-looping layer fades out by itself at its end, starting early enough to be gone when the animation finishes.

### `stopLayer(slot?, fadeSeconds = 0.1)`

Fades a layer out and removes it. Without `slot`, every layer is stopped. With `fadeSeconds = 0` it is removed immediately.

### `isLayerPlaying(slot, name?)`

Whether something is playing in that slot (and matches `name` if given).

An invalid bone name in `bones` or `except` logs a warning and the layer is not started.

---

## 7. Facing

The whole character, sprites included, is mirrored by negating `scaleX`.

| Member | Description |
|---|---|
| `facing` | `"left"` or `"right"` |
| `setFacing(dir, turnSeconds = 0)` | Set the facing. With `turnSeconds > 0` it squashes through the middle over that time instead of snapping |
| `faceLeft(turnSeconds?)` / `faceRight(turnSeconds?)` | Set a specific facing, no-op if already facing that way |
| `flip(turnSeconds?)` | Toggle |
| `faceTowards(worldX, turnSeconds = 0, deadZone = 1)` | Face a world x position. Ignored while within `deadZone` pixels of the skeleton's x, so it does not jitter |

`authoredFacing` (see [options](#skeletonoptions)) tells the runtime which way the art faces in the editor, so `"left"` and `"right"` always mean what you expect.

Because the flip is a scale, anything that is a child of the skeleton is mirrored too, including its rotation. See [Attachments](#12-attachments) for how to aim a child object correctly.

`faceTowards` compares `worldX` with the skeleton's position **in the world**, so it also works when the skeleton sits inside another container (a player body, for instance).

---

## 8. Bone overrides

Overrides steer a bone from code on top of the animation (procedural animation). They are applied after the animations are blended and before IK.

> **Overrides are persistent.** They stay active until you call `clearBoneOverride`. If you set one only while a condition holds (for example while aiming), clear it when the condition ends.

### `aimBone(bone, worldX, worldY, options?)`

Points a bone at a world position. Call it every frame with the target's position. Flipping, moving and scaling are handled for you.

```ts
hero.aimBone("head", pointer.worldX, pointer.worldY, {
    offset: -Math.PI / 2,   // the art does not point along the bone
    limit: 0.6,             // stay within 0.6 rad of the setup rotation
    weight: 0.8,
});
```

| Option | Description |
|---|---|
| `offset` | Radians added to the angle, for art or bones that do not point along their own axis |
| `limit` | Keep the bone within this many radians of its setup rotation (for example a head that cannot turn around) |
| `weight` | 0 to 1, how much the override wins over the animation (default 1) |

### `setBoneRotation(bone, radians, mode = "add", options?)`

| Mode | Meaning |
|---|---|
| `"add"` | Turn the bone by `radians` more than the animation does (breathing, recoil) |
| `"local"` | Set its rotation relative to its parent |
| `"world"` | Set its rotation in the skeleton's space |

### `clearBoneOverride(bone?)`

Removes the override on one bone, or on all bones when called without arguments.

Easing an override out is done by animating `weight` yourself and clearing the override once it reaches zero.

---

## 9. Inverse kinematics

The runtime solves **two-bone** IK chains (a leg: thigh and shin; an arm: upper arm and forearm) defined in the editor. A chain makes its lower bone's tip reach a point. The animation still drives everything else.

### IK in the file

```json
{
  "name": "IK 3",
  "boneA": "arm_R",
  "boneB": "hand_R",
  "bend": 1,
  "target": "r-hand-target",
  "pole": "IK 3 pole"
}
```

- `boneB` must be a child of `boneA`. Otherwise the constraint is skipped with a warning.
- `bend` (`1` or `-1`) is which side of the root-to-target line the middle joint (knee or elbow) bends to.
- `target` and `pole` are the editor names of the target and pole objects. If missing, they default to `"<name> target"` and `"<name> pole"`.

### Names

Each IK has up to three names, and different methods accept different ones:

| Name | Example | Accepted by |
|---|---|---|
| The IK's own name | `"IK 3"` | every IK method |
| Its target object's name | `"r-hand-target"` | `setIK`, `setIKPole`, `clearIKPole`, `setIKBend`, `setIKWeight`, `clearIK`, `isIKActive`, `getIKTarget`, `bindIKTarget`, `plantBone`, `unplantBone`, `getPlantInfo` |
| Its pole object's name | `"IK 3 pole"` | `setIK`, `setIKPole`, `clearIKPole`, `setIKBend`, `setIKWeight`, `clearIK`, `isIKActive`, `getIKPole`, `bindIKPole` |

A name that matches nothing logs a warning that lists the valid IK, target and pole names, which makes typos easy to find. Names are case-sensitive and must match exactly, including hyphens versus underscores.

Use `getIKNames()`, `getIKTargetNames()` and `getIKPoleNames()` to see them at runtime.

### Driving a chain with numbers

```ts
hero.setIK("IK 1", groundX, groundY);        // world coordinates; switches the IK on
hero.setIK("IK 1", groundX, groundY, 0.5);   // with an explicit weight
```

`setIK(name, worldX, worldY, weight?)` stores a world-space target and switches the IK on (weight 1) unless you pass a weight or already set one. Call it every frame with the position you want. Out of reach, the chain stretches straight at the target.

### Driving a chain with an object

```ts
const foot = hero.getIKTarget("IK 1 target");
foot.setPosition(groundX, groundY);               // world coordinates
```

`getIKTarget(name)` returns an object whose `x`/`y` are **world coordinates**. The first call creates an invisible Zone at the tip of the chain (so nothing jumps), switches the IK on and returns it. You can move it, tween it, or attach it to something. `getIKTarget` returns the object you bound if you used `bindIKTarget`. For an unknown name it logs a warning and returns a detached Zone, so `getIKTarget("typo").setPosition(...)` does not crash but also does nothing.

```ts
hero.bindIKTarget("IK 1", mySprite);   // the chain follows mySprite every frame
hero.bindIKTarget("IK 1", null);       // let go
```

The target object is read when the skeleton updates (before your `update()`). Call `hero.step(0)` after moving it if you need the result in the same frame.

> Pick one way per chain. Plain numbers (`setIK`) take over from an object, and calling `getIKTarget` for a chain you drive with numbers switches the IK on as a side effect.

### Pole (elbow and knee direction)

```ts
hero.setIKPole("IK 3", poleX, poleY);   // the joint bends toward this world position
hero.clearIKPole("IK 3");               // back to the exported bend direction
hero.setIKBend("IK 3", -1);             // force the other way round
```

Without a pole, the joint bends the way it did in the editor **relative to the character**, so it keeps bending forward when the character flips. With a pole, the bend side is the side of the root-to-target line that the pole is on. The pole only has a visible effect when the chain is bent. A fully stretched chain has no bend. A pole that sits exactly on the root-to-target line gives no clear side, so offset it a little to keep the joint from flickering.

`getIKPole(name)` returns a controllable object for the pole, created in front of the joint on the side the editor had it. `bindIKPole(name, obj)` binds your own object.

### Weight

```ts
hero.setIKWeight("IK 3", 1);          // full IK
hero.setIKWeight("IK 3", 0, 0.2);     // let go smoothly over 0.2 s
hero.clearIK("IK 3");                 // off immediately, target and pole released
hero.clearIK();                       // all of them
hero.isIKActive("IK 3");              // has a target and a weight above 0
```

Weight blends between the animation (0) and the solved pose (1). Weights fade over time when you pass `fadeSeconds`; otherwise they snap.

### Behaviour notes

- Bones of an active IK take their **setup position**, not the animation's position offsets (like in the editor). Their **rotation** is replaced by the solved rotation, blended by weight.
- A bone is "active" when the chain has a target and a weight above 0.
- The solver stretches the chain straight at the target when it is out of reach, and keeps it from fully folding when the target is too close.
- Destroyed target or pole objects are released automatically.

---

## 10. Foot planting

Keeps legs on the ground over slopes and steps without breaking the animation. You provide a ground check (typically a raycast), and the runtime plants the foot while the animation says it is on the floor and lets the animation lift it while it swings.

```ts
hero.plantBone("IK 1", {
    ground: (x, y) => this.groundYAt(x, y),   // world y of the ground, or null
    bone: "foot_L",
});
hero.plantBone("IK 2", {
    ground: (x, y) => this.groundYAt(x, y),
    bone: "foot_R",
});
```

Call it **once** per leg; after that it runs every frame by itself. It takes over that IK, so do not also call `setIK` or `getIKTarget` on it. `unplantBone(name, fadeSeconds = 0.1)` gives it back.

### How it works

Each frame, for every planted leg:

1. It poses the skeleton with the animation alone (IK off) and reads where the animated foot is.
2. It calls your `ground(worldX, worldY)` with the foot tip.
3. It measures how high the animated foot is above the flat ground the animation was made for. Close to the ground means planted, high means swinging.
4. It shifts the chain tip by the difference between the real ground and the flat ground, and sets the IK weight from how planted the foot is, eased by `smooth`.

### `PlantOptions`

| Option | Type | Default | Description |
|---|---|---|---|
| `ground` | `(worldX, worldY) => number \| null` | required | Returns the world y of the ground under the point, or `null` if none (then the animation plays untouched) |
| `bone` | `string` | the IK's lower bone | The bone whose tip is checked against the ground. Use a foot bone below the IK chain if you have one |
| `groundLevel` | `number \| () => number` | the skeleton's own y | World y of the flat ground the animation was made for |
| `plantHeight` | `number` | `48` | How close to the flat ground (px) the animated foot must be to count as planted. Higher: the foot sticks longer in each step |
| `offset` | `number` | `0` | Keep the foot this many pixels above the ground |
| `maxShift` | `number` | `100` | Never move the foot more than this far up or down from the animation |
| `smooth` | `number` | `0.05` | Seconds to ease the plant on and off so the foot does not pop (`0` = none) |

### Debugging

```ts
hero.setPlantDebug(true);                          // draws the planting in world space
const info = hero.getPlantInfo("IK 1");            // live PlantInfo, updated every frame
console.log(info?.hit, info?.groundY, info?.planted);
```

Debug drawing: white dot is the foot tip your ground check was asked about, a yellow line is the ray down to the ground, a green dot means hit and planted, orange means hit but in the air, a red ring means no ground found, and a cyan dot with a line shows where the leg is sent from the chain tip.

`getPlantInfo` returns `null` if that leg is not planted. See `PlantInfo` in the source for every field (`hit`, `groundY`, `footX/Y`, `chainX/Y`, `targetX/Y`, `level`, `lift`, `shift`, `clamped`, `planted`, `weight`).

---

## 11. Parts, skins and lighting

| Method | Description |
|---|---|
| `getPartNames()` | Names of all parts, in draw order (back to front) |
| `getPart(name)` | The Phaser object drawing the part (`Image` or `Rectangle`), or `null` with a warning |
| `setPartImage(part, textureKey)` | Show a different image on a sprite part. The image must be loaded and is drawn at the part's size from the editor, so give it the same proportions |
| `setSkin(images)` | Swap several parts at once: `setSkin({ body: "body_red.png", arm: "arm_red.png" })`. Parts you do not list go back to the editor images. `setSkin(null)` restores all |

Part names are the names from the editor. If two parts share a name, the first one wins for lookups.

### Lighting

```ts
this.lights.enable().setAmbientColor(0x303030);
this.lights.addLight(400, 300, 300);
hero.setLit(true);        // or the `lit: true` option
hero.isLit;               // current state
```

Uses `setLighting` on each picture part. Plain rectangles are not lit. Objects you attach with `attachToBone` are yours: light them yourself.

---

## 12. Attachments

`attachToBone(obj, bone, options?)` glues any game object (a gun, a hat, another `Skeleton`) to a bone. The object becomes a child of the skeleton, so it flips, scales and moves with the character, and it follows the bone every frame.

```ts
hero.attachToBone(gun, "hand_R", { at: "tip" });                   // glued to the end of the bone
hero.attachToBone(gun, "hand_R", { below: "r-hand" });             // over the body, under the right hand
hero.attachToBone(cap, "head", { above: "head", rotation: 0.2 });
```

| Option | Type | Default | Description |
|---|---|---|---|
| `below` | `string` | none | Draw just below this part (by editor name) |
| `above` | `string` | none | Draw just above this part |
| `at` | `"pivot" \| "tip" \| number` | `"pivot"` | Where on the bone: the start, the end, or a fraction (0 = pivot, 0.5 = middle, 1 = tip) |
| `x`, `y` | `number` | `0` | Offset from that point in bone space (x along the bone, y across it) |
| `rotation` | `number` | `0` | Extra rotation in radians |
| `followRotation` | `boolean` | `true` | `false`: only follow the bone's position and keep the object's own rotation |

With neither `below` nor `above`, the object is drawn on top of everything. Attaching again moves it. `detach(obj, remove = true)` lets go (and removes it from the skeleton unless `remove` is `false`). Destroyed objects are released automatically.

### Aiming an attached object

```ts
hero.attachToBone(gun, "hand_R", { at: "tip", followRotation: false });

// every frame
hero.aimAttached(gun, pointer.worldX, pointer.worldY);
```

`aimAttached(obj, worldX, worldY, offset = 0)` rotates the object to point at a world position, correctly whether the character faces left or right. Use `offset` (radians) for art that does not point right at rotation 0.

**Do not** call `gun.setRotation(angleInTheWorld)` for a child of a flipped skeleton: the rotation is applied in skeleton space, so a world angle ends up mirrored. And you must attach with `followRotation: false`, otherwise the runtime overwrites the rotation with the bone's rotation on every pose update, and your aiming appears to do nothing.

---

## 13. Reading bones

| Method | Space | Description |
|---|---|---|
| `hasBone(name)` | | Whether the bone exists |
| `getBone(name, out?)` | **world** | Bone transform including the skeleton's position, flip, scale and rotation (animation, IK and overrides applied). Handy for muzzles, hands and effects |
| `getBoneWorld(name, out?)` | world | Same as `getBone` (the name the first version of this guide used) |
| `getBoneLocal(name, out?)` | skeleton | Bone transform before the skeleton's own position / flip / scale |
| `getAnimatedBoneWorld(name, out?)` | world | Where the **animation alone** puts the bone (no IK). It poses the skeleton twice, so use it for a few bones per frame, not all of them |
| `getPoint(name)` | world | An attachment point from the editor (`{ x, y, rotation }`), see [section 20](#20-effects-points-meshes-and-files) |
| `solved()` | skeleton | The whole solved pose (`bones`, `parts`), the same object `solve()` returns |

> `getBone` is the **world** one. If you used an older runtime where `getBone` meant skeleton space, switch those calls to `getBoneLocal`.

The bone methods return a `BonePose`, or `null` if the bone does not exist:

```ts
type BonePose = {
    x: number;        // pivot (start of the bone)
    y: number;
    rotation: number; // radians
    tipX: number;     // end of the bone
    tipY: number;
};
```

Pass your own `out` object to avoid allocating; the methods write into it and return it. Reuse one object per call site:

```ts
private readonly pose: BonePose = { x: 0, y: 0, rotation: 0, tipX: 0, tipY: 0 };

const hand = hero.getBone("hand_R", this.pose)!;
```

Note that these reflect the pose as of the **last update**, so a bone read in your `update()` before you change an animation or an IK target is one frame behind. See [Update order](#15-update-order-and-timing).

---

## 14. Events

`Skeleton` is a Phaser event emitter. Event names are in `SkeletonEvents`:

| Constant | Value | Arguments | When |
|---|---|---|---|
| `SkeletonEvents.START` | `"animationstart"` | `(name, slot?)` | A `play()` or `playLayer()` started |
| `SkeletonEvents.COMPLETE` | `"animationcomplete"` | `(name, slot?)` | A non-looping animation reached its end |
| `SkeletonEvents.LOOP` | `"animationloop"` | `(name, slot?)` | A looping animation wrapped around |

`slot` is only set for layer animations. The same three are also emitted on `hero.signals` as `"start"`, `"loop"` and `"complete"` (with the same arguments).

```ts
import { SkeletonEvents } from "./export/phaser/skeletor-phaser";

hero.on(SkeletonEvents.COMPLETE, (name: string) => {
    if (name === "dive") this.onDiveFinished();
});
```

Completion and loop events are queued during the update and emitted **last**, so a handler can safely call `play()`.

### Events from the animation file

Events you key on the editor's timeline (a footstep, a hit frame, a muzzle flash) fire while the animation plays, whether it is the base animation, a crossfade partner or a layer. Each one is emitted on the skeleton and on `hero.signals`:

```ts
hero.on("event", (e: ExportEvent, point: { x: number; y: number; rotation: number } | null) => {
    if (e.name === "footstep") sound.play("step");
});
hero.on("event:shoot", (e, point) => spawnFlash(point!.x, point!.y));   // one name only
```

`point` is the event's attachment point in **world** coordinates, or `null` when it has none. Events on frame 0 fire when the animation starts; a loop wrapping round fires the events after the end and before the new position. Blended animations (`blend`) do not fire events.

---

## 15. Update order and timing

The skeleton updates itself on the scene's `postupdate` event (`step(dt)`): after your scene's `update()` has run and just before the frame is drawn. So everything you do in `update()` (move or rotate the player, call `aimBone`, set IK targets, change animations) is already in this frame's pose, even when the skeleton sits inside a container that you rotate or tilt. Each update:

1. Advances IK weights, blended-animation phase, base animations and layers by `dt`, and fires animation events and effect clips.
2. Updates foot planting.
3. Poses every bone (animation, layers, overrides, IK) and puts every part and attachment in place.
4. Moves the effects and emits queued events.

Calling `play`, `playLayer`, `blend`, `setTime`, `stop` or an IK or override method also re-poses immediately (cheaply), except IK targets and overrides, which are applied at the next pose.

### One-frame lag and `step(0)`

What you **set** in `update()` is drawn the same frame. What you **read back** in `update()` (`getBone`, `getBoneWorld`, or a child object's transform) is still the previous frame's pose, because the skeleton solves afterwards. If you compute something from it and feed it back (aim the gun from where the hand is, then place the other hand from where the gun is), the values are one step behind, which shows up as flicker when the animation changes.

`step(0)` re-poses the skeleton without advancing any time. Call it after you set IK targets or overrides, and before you read the result:

```ts
this.hero.setIK("IK 3", x, y, 1);
this.hero.step(0);                       // apply it now
const gun = this.gun.getWorldTransformMatrix(matrix);
```

Order of operations that avoids lag for a character that aims:

1. Decide the facing.
2. Choose and play the animation (this changes the pose).
3. Set IK targets and overrides from the new pose, and call `step(0)`.
4. Read results (gun position, muzzle) and continue.

`step(0)` costs a full pose solve, so use it sparingly on crowds.

You can also drive time yourself by calling `step(dt)` with your own delta (seconds). `dt` is multiplied by the skeleton's time scale and ignored while paused (effects keep running).

---

## 16. Recipes

### Aim a gun with arm IK, flip-safe

```ts
const ARM_BONE = "arm_R";           // upper bone of the arm chain
const ARM_IK = "IK 3";
const REACH = 45;                   // a little less than the arm length, so the elbow bends

private readonly armPose: BonePose = { x: 0, y: 0, rotation: 0, tipX: 0, tipY: 0 };

createGun() {
    this.gun = this.scene.add.rectangle(0, 0, 150, 30, 0xfff000).setOrigin(0.1, 0.5);
    this.sprite.attachToBone(this.gun, "hand_R", { at: "tip", followRotation: false });
}

aim(targetX: number, targetY: number, aiming: boolean) {
    this.sprite.faceTowards(targetX, 0, 4);

    const s = this.sprite.getBone(ARM_BONE, this.armPose)!;
    const angle = Math.atan2(targetY - s.y, targetX - s.x);
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);

    this.sprite.setIK(ARM_IK, s.x + ux * REACH, s.y + uy * REACH, aiming ? 1 : 0);

    // elbow pole: behind the shoulder, nudged toward the ground
    let px = -uy, py = ux;
    if (py < 0) { px = -px; py = -py; }
    this.sprite.setIKPole(ARM_IK, s.x - ux * 60 + px * 20, s.y - uy * 60 + py * 20);

    this.sprite.step(0);
    if (aiming) this.sprite.aimAttached(this.gun, targetX, targetY);
}
```

World coordinates throughout; no mirror maths.

### Run backward while aiming forward

Facing comes from the aim, so moving against the facing means running backward:

```ts
const facingDir = hero.facing === "right" ? 1 : -1;
const movingBack = velocityX * facingDir < -5;       // small threshold avoids flicker
hero.play(movingBack ? "run-back" : "run", { fade: 0.2 });
```

Decide the facing before choosing the animation, and do not also set the facing from velocity in your animation code.

### Face the movement direction while diving

```ts
if (isDodging) {
    if (vx !== 0) hero.faceTowards(hero.x + vx, 0, 0);
} else if (isShooting) {
    hero.faceTowards(targetX, 0, 4);
} else if (vx !== 0) {
    hero.faceTowards(hero.x + vx, 0, 0);
}
```

Fade aim IK out during the dive (`setIKWeight(name, 0, 0.1)`) so the dive animation controls the arms.

### Ease an override out

```ts
this.headWeight += ((aiming ? 0.8 : 0) - this.headWeight) * Math.min(1, dt * 12);
if (this.headWeight > 0.01) {
    hero.aimBone("head", tx, ty, { offset: -Math.PI / 2, limit: 0.6, weight: this.headWeight });
} else {
    this.headWeight = 0;
    hero.clearBoneOverride("head");
}
```

### Upper-body action over locomotion

```ts
hero.play(moving ? "run" : "idle", { fade: 0.15 });
if (reloadPressed) hero.playLayer("upper", "reload", { bones: ["spine"], loop: false, restart: true });
```

### Blend walk and run from speed

```ts
const t = Phaser.Math.Clamp((speed - walkSpeed) / (runSpeed - walkSpeed), 0, 1);
hero.blend({ walk: 1 - t, run: t });
```

### Hit reaction added on top

```ts
hero.playLayer("hit", "flinch", { mode: "add", loop: false, priority: 5, fade: 0.05 });
```

---

## 17. Troubleshooting

All runtime warnings are prefixed `[skeletor]`. They list the valid names, so read them first.

| Symptom | Likely cause | Fix |
|---|---|---|
| `nothing called "x"` warning from an IK method | The name does not match an IK, target or pole name exactly (check hyphens versus underscores, case) | Use a name from the warning's list, or print `getIKNames()` / `getIKTargetNames()` |
| `getIKTarget(...).setPosition(...)` does nothing | Wrong name, so a detached throwaway Zone was returned | Fix the name; check the console for the warning |
| IK target is in the wrong place, or wrong when flipped | Passing skeleton-local coordinates (for example a child's `x`/`y`) | IK targets, poles and `aimBone` targets are **world** coordinates |
| Arm points at the target but the elbow never bends | The target is beyond the arm's reach, so the chain is stretched straight | Place the target within reach (a little under the total bone length). The pole only matters when the chain is bent |
| Elbow flickers between two sides | The pole is exactly on the line from shoulder to target | Offset the pole sideways |
| Elbow bends the wrong way | Bend side is wrong for your art | `setIKBend(name, -1)`, or use a pole |
| Gun rotation does nothing, or is mirrored when flipped | Attached with `followRotation: true`, or `setRotation` used with a world angle | Attach with `followRotation: false` and use `aimAttached` |
| Gun or hand flickers when the animation changes | Reading the pose before it has been updated (one-frame lag) | Decide facing, play the animation, set IK, `step(0)`, then read the result ([Update order](#15-update-order-and-timing)) |
| A bone keeps pointing at the target after you stop aiming | `aimBone` is persistent | Call `clearBoneOverride(bone)` when done |
| An animation does not restart | `play` was called with the name of an animation that is still running | Pass `restart: true` to retrigger it |
| `no animation "x"` (thrown by `play`) or `no animation called "x"` (warned) | Name mismatch | The message lists the available names |
| `missing textures: ...` warning, or a green "missing texture" box | The image is not loaded under its export name (or the name without `.png`) | Use `load.skeleton`, export with **Embed images**, or load the image under that name |
| Character flips every frame, or flips the wrong way | Two pieces of code set the facing, or the art's facing differs from the editor | Let one place decide the facing; set `authoredFacing` |
| IK constraint is skipped | `boneB` is not a child of `boneA` | Fix the chain in the editor |
| Plant does not plant | `ground` returned `null`, or the foot is far above the flat ground | Turn on `setPlantDebug(true)` and read `getPlantInfo` |
| `Skeletor: "key" is not loaded` (thrown) | The file was not loaded under that key | Call `this.load.skeleton(key, url)` in `preload` |
| `getBone` returns skeleton-space numbers in old code | Older runtimes had `getBone` = skeleton space | `getBone` is world now; use `getBoneLocal` for skeleton space |

---

## 18. Export format reference

The exported file (JSON, or the same data in `.skel` binary) has this shape. You normally do not edit it by hand. `format.ts` documents every field, and the export README (`export/README.md`) covers the rest.

```jsonc
{
  "format": "animation_tool",
  "version": 1,
  "units": { "angle": "radians", "position": "pixels", "time": "frames" },
  "bones": [ /* parents first */ ],
  "parts": [ /* back to front */ ],
  "animations": { /* by name */ },
  "ik": [ /* optional */ ],
  "effects": [ /* optional: particle and trail effects */ ],
  "points": [ /* optional: attachment points */ ],
  "images": { /* optional: embedded pictures */ }
}
```

### Bones

```jsonc
{
  "name": "arm_R",
  "parent": "spine",      // null for a root
  "length": 28.23,
  "x": 45.9, "y": -10.3,  // setup position relative to the parent's pivot
  "rotation": 3.1356,     // setup rotation relative to the parent
  "connected": false
}
```

### Parts

```jsonc
{
  "name": "r-arm",
  "type": "sprite",       // or "rect" with a "color", or "mesh" with vertices and indices
  "bone": "arm_R",        // null = free (not attached to a bone)
  "x": -18.47, "y": -27.66, "rotation": -1.5588,   // offset relative to the bone
  "width": 300, "height": 300,
  "color": "#ffffff",
  "visible": true,
  "image": "r-arm.png"
}
```

### Animations

```jsonc
"run": {
  "fps": 24,
  "end": 18,              // last frame
  "duration": 0.75,       // seconds (end / fps)
  "loop": true,
  "baked": false,
  "bones": {
    "arm_R": [
      { "frame": 0, "time": 0, "rotation": -0.37, "x": 0, "y": 0, "interp": "linear" },
      { "frame": 9, "time": 0.375, "rotation": -0.37, "x": 0, "y": 0, "interp": "linear" }
    ]
  }
}
```

Key values are **offsets** from the setup pose. A bone without keys in an animation is untouched by it. `interp` is `"linear"`, `"smooth"` or `"step"`.

### IK

See [Inverse kinematics](#9-inverse-kinematics).

---

## 19. Limitations

- IK solves **two-bone** chains only.
- Facing is a mirror of the whole object (negative `scaleX`); art with baked-in lighting direction will mirror too. Check that meshes look right when mirrored in your Phaser version.
- A bone belongs to at most one IK chain as an upper bone and one as a lower bone.
- Overrides are persistent until cleared and apply to one bone each.
- While an animation mirrors or scales the whole character with its own **body keys** (sequences), `aimBone` and `setBoneRotation` work in the un-mirrored pose and are mirrored along with it, so aim with the skeleton's own facing instead of body flip keys.
- Animation events and effect clips come from the base animation, crossfade partners and layers, not from `blend()`.
- Each frame solves the pose with `runtime.ts` and allocates small temporary objects; with foot planting a second solve per frame is made.

---

## 20. Effects, points, meshes and files

These come from the file and need no code beyond loading it.

- **Effects.** Particle and trail effects started by an animation's FX row play on their own, drawn by two Graphics objects (normal and additive) that sit just above the skeleton's depth. They simulate in game-world space, so smoke stays behind a walking character. `hero.playEffect(name, { bone, tip, point, x, y, rotation, scale, tint, length })` starts one by hand and `hero.clearEffects()` stops them all.
- **Attachment points.** Named spots on a bone (a muzzle, a hand). `hero.getPoint("muzzle")` gives `{ x, y, rotation }` in world coordinates. `hero.attach(obj, "muzzle", rotate = true)` keeps a game object on a point every frame (the object is not a child of the skeleton). For bones use `attachToBone` ([section 12](#12-attachments)).
- **Meshes.** Skinned and smooth-bend meshes are drawn with the animation, IK and overrides applied.
- **Look keys** (smear stretch, opacity, flash, picture swap) are applied automatically. A picture swapped by a look key wins over a skin.
- **Body keys** (scale and mirror of a sequence) are applied by the solver.
- **Binary files.** `load.skeleton` reads `.skel` files. `parseSkeleton(bytesOrJsonOrObject)` turns any form into `ExportData`.

---

## API summary

```ts
// loading / creating
this.load.skeleton(key, url, imageFolder?)
this.add.skeleton(x, y, source, options?)      // or this.skeletor.add(x, y, key, options?)
parseSkeleton(input) · resolveSkeleton(scene, keyOrData)
rigData

// animation
play(name, opts?) · blend(weights, opts?) · stop() · pause() · resume()
setTimeScale(s) · setTime(seconds) · isPlaying(name?) · has(name) · frame()
animations() · getAnimationNames() · animationName · animation · time · speed · loop · paused

// layers
playLayer(slot, name, opts?) · stopLayer(slot?, fade?) · isLayerPlaying(slot, name?)

// facing
facing · setFacing(dir, turn?) · faceLeft() · faceRight() · flip() · faceTowards(x, turn?, dead?)

// bone overrides
aimBone(bone, x, y, opts?) · setBoneRotation(bone, rad, mode?, opts?) · clearBoneOverride(bone?)

// IK
getIKNames() · getIKTargetNames() · getIKPoleNames()
setIK(name, x, y, weight?) · setIKPole(name, x, y) · clearIKPole(name)
setIKBend(name, 1 | -1) · setIKWeight(name, w, fade?) · clearIK(name?) · isIKActive(name)
getIKTarget(name) · getIKPole(name) · bindIKTarget(name, obj | null) · bindIKPole(name, obj | null)

// planting
plantBone(name, opts) · unplantBone(name, fade?) · getPlantInfo(name) · setPlantDebug(on?)

// parts
getPartNames() · getPart(name) · setPartImage(part, key) · setSkin(images | null) · setLit(on?) · isLit

// attachments
attachToBone(obj, bone, opts?) · aimAttached(obj, x, y, offset?) · attach(obj, point, rotate?) · detach(obj, remove?)

// reading
hasBone(name) · getBone(name, out?) · getBoneWorld(name, out?) · getBoneLocal(name, out?)
getAnimatedBoneWorld(name, out?) · getPoint(name) · solved()

// effects
playEffect(name, at?) · clearEffects() · ready

// time
step(dt)          // the scene's postupdate calls this; step(0) re-poses without advancing time

// events (on the skeleton, and on skeleton.signals)
SkeletonEvents.START · COMPLETE · LOOP      "event" · "event:<name>"
```
