# Nodes

[Home](../index.md)

## Send To Image Viewer

Shows images, masks, videos, sounds and 3D models in the viewer. Its output, `image`, is the input passed through.

| Input | What it does |
|---|---|
| `group` | The History group its renders go into. Empty: named after the node feeding it |
| `label` | Shown on the thumbnail |
| `save_to_output` | Also write the result to ComfyUI's output folder |
| `file_format` | png, exr, tiff, jpg, dpx, tga, webp, psd, ora, mp4, mov, webm; for 3D: glb, gltf, obj, ply, stl, usd |
| `filename_prefix` | Where and under what name it saves, e.g. `shots/shotA` |
| `is_sequence` | Name still frames for a VFX pipeline: `shotA_v001.1001.png`. Each run is a new version, never overwritten |
| `first_frame_number`, `padding` | With `is_sequence`: the first frame's number (1001) and its digits (4) |
| `codec` | For films. MP4: H.264, H.265, AV1. MOV: ProRes 422 (Proxy, LT, 422, HQ), ProRes 4444 and 4444 XQ, H.264, H.265, DNxHR, PNG. WebM: VP9, AV1. `auto` is H.264 in an MP4, ProRes 422 in a MOV, VP9 in a WebM |
| `bit_depth` | Stills: 16-bit PNG and TIFF, 10/12/16-bit DPX, half or float EXR. Films: 10-bit H.264, H.265, AV1, VP9, DNxHR (HQX); ProRes is always 10-bit; 16-bit for PNG in a MOV |
| `alpha` | Save with an alpha channel. `auto` keeps the picture's own alpha, or takes the `mask` input when one is wired (white = opaque). The other choices read the mask either way round, or leave alpha out |
| `mask` | A matte for the alpha, e.g. a background remover's. Socket only |

Only the settings the chosen format has are shown (bit depth, compression, quality, codec, alpha), and for a film only the codecs this install can write, the bit depths the codec takes, and alpha only for ProRes 4444, PNG and VP9. A codec, bit depth or alpha a film cannot have falls back to what it can (the console says so). H.265 needs pictures at least 64 pixels a side, DNxHR at least 256 x 120; smaller ones get H.264 or ProRes. Films with these settings are written with PyAV, and a video input keeps its sound. EXR alpha is premultiplied.

**Layered files**: with psd or ora, the whole batch becomes one file, one layer per picture, the first at the bottom. That is the order a layer split answers in (Nano Banana 3's background plate comes first), so its batch, with its alpha as the mask, saves as a layered file you can open in Paint or any program that reads .psd / .ora. The History shows how it looks; Edit in Paint opens the layers. Saved PNGs carry the workflow, like Save Image; a video gets a PNG beside it that does. What the node writes is reported to ComfyUI like a save node's output, so it shows in the queue history and the Assets panel.

A 3D input opens as a [3D tab](3d.md). A video with an odd width or height is padded by one pixel so it can be encoded.

Workflows saved with the old `tab_name` field still load; its value is used as the group.

## Roto and SAM3 Collector

**Image Viewer Roto** takes an `image` and outputs `roto_mask` (the matte you draw) and the `image`. **Image Viewer SAM3 Collector** takes an `image` and outputs positive and negative points and boxes, shaped for ComfyUI-SAM3.

You draw with the viewer's Roto and SAM3 tools (Roto shapes are Bezier or B-spline, see [Drawing masks](viewer.md#drawing-masks)); the shapes are stored on the node and travel with the workflow. The tool works on the node selected on the graph. With none, pressing the tool's button adds one, wired to the selected node or to the picture on screen.

## Image Viewer 3D Scene (Previz)

Holds a [previz scene](3d.md) and hands its render to the workflow.

| | |
|---|---|
| Inputs | `render_name` (the render's folder under `output/previz`), `model` (optional, added to the scene) |
| Outputs | `images`, `frame_count`, `fps` |

**Open in Image Viewer** on the node opens its scene. Until you render (**Export ▸ Render…**), it outputs one black frame.
