# SKEL binary format (version 1)

The same data as the JSON export (`format.ts`), packed. Read it with `decodeBinary(bytes)` from `binary.ts`
(returns the same `ExportData` object the JSON gives you, so `runtime.ts` and the Phaser plugin work on both).
Write it with `encodeBinary(data)`, or use **Download binary (.skel)** in the export dialog.

Typical size: 4-8x smaller than the JSON. Float values are float32 (about 7 digits).

## Conventions
- Little endian. `u8 / u16 / u32` unsigned ints, `f32` IEEE float.
- `uv` = unsigned LEB128 varint (7 bits per byte, low bits first, high bit = another byte follows).
- `str` = `uv` index into the string table (stored at the end of the file).
- `bone` = `u16` index into the bone list, `0xFFFF` = none. Parents are always listed before their children.
- `rgb` = 3 bytes R, G, B.
- `f32[n]` / `u32[n]` arrays are preceded by padding to a 4-byte boundary (measured from the start of the file),
  so you can view them in place (`new Float32Array(buffer, offset, n)`) instead of copying.
- Angles radians, positions pixels, time in frames, exactly as in the JSON.

## File
```
u32  magic = 0x4C454B53          bytes "S" "K" "E" "L"
u16  version = 1
u16  flags = 0 (reserved)
u32  stringTableOffset           from the start of the file
...  body
...  string table (at stringTableOffset)
```
String table: `uv count`, then per string `uv byteLength` + UTF-8 bytes.

## Body (in this order)

**Bones** `uv count`, per bone:
`str name, u16 parent, u8 connected, f32 length, f32 x, f32 y, f32 rotation`

**Parts** (draw order, back to front) `uv count`, per part:
```
str name
u8  type            0 rect, 1 sprite, 2 mesh
u8  flags           1 visible, 2 has image, 4 has bone, 8 has mesh data, 16 has curve, 32 wide indices
[str image]         if flag 2
[u16 bone]          if flag 4
rgb color
f32 x, y, rotation, width, height
if flag 8 (mesh):
    uv vertexCount
    f32[n] x   f32[n] y   f32[n] u   f32[n] v
    per vertex: u8 influenceCount, then that many { u16 bone, f32 weight }
    uv indexCount, (align 4), indices as u16 (u32 when flag 32)
if flag 16: uv count, u16 bone * count       (smooth-bend chain, root first)
```
Pixels are placed as in the JSON: size is the final size, the part is centred on x/y.

**IK** `uv count`, per constraint:
`str name, u16 boneA, u16 boneB, u8 flags (1 bend=-1, 2 has target, 4 has pole), [str target], [str pole]`

**Points** `uv count`, per point: `str name, u16 bone, f32 x, f32 y, f32 rotation`

**Effects** `uv count`, per effect: one value per field, in the order of `EFFECT_SCHEMA` in `binary.ts`
(`n` = f32, `s` = str, `b` = u8). The field meanings are in `format.ts` (`ExportEffect`).

**Animations** `uv count`, per animation:
```
str name, f32 fps, uv end, u8 flags (1 loop, 2 baked)
uv trackCount, per track:
    u16 bone, uv keyCount, (align 4)
    u32[n] frame   f32[n] rotation   f32[n] x   f32[n] y
    u8[n]  interp  bits 0-1: 0 linear, 1 smooth, 2 step; bit 2: "direct" rotation
uv eventCount, per event:
    uv frame, str name, u8 flags (1 int, 2 float, 4 text, 8 point),
    [f32 int] [f32 float] [str text] [str point]
uv clipCount, per effect clip:
    uv effectIndex, uv frame, u8 kind (0 world, 1 bone, 2 tip, 3 point)
    u8 flags (1 target, 2 tint, 4 length, 8 overrides, 16 keys)
    [str target] [str tint "#rrggbb"] [uv length]
    f32 x, y, scale, rotation
    if overrides: uv count, per entry: str name, u8 tag (0 number / 1 string), f32 | str
    if keys: uv paramCount, per param:
        str name, u8 tag (0 numbers / 1 strings), uv keyCount,
        uv[n] frame (from the clip start), then f32[n] (aligned) or str[n]
```
`time` fields of the JSON (`frame / fps`) are not stored; the reader recomputes them.

## Notes
- Names are kept (bones, points, effects) as strings, but every reference inside the file is an index.
- Unknown `version` => refuse to load. Minor additions will use the reserved `flags`.
- Baked animations (`flags & 2`) have a key on every frame, so you only need linear blending.
