# Comp

[Home](../index.md)

A node-based compositor for stills, films and image sequences. It works in linear, premultiplied float, and every parameter can be keyed. A comp is a file (`*.comp.json`); its nodes are independent of the ComfyUI graph.

![A comp with a lens flare node selected, its parameters on the right and the node graph below](../images/comp.jpg)

## Opening

- Click **Comp** in the lower bar for a new comp. With a shot context on the canvas, the new file goes in that shot’s `comps` folder.
- Double-click a `*.comp.json` in the file browser.
- The **File** menu holds New comp, Open, Open recent, Save, Save as…, rendering, farm submission, script export and Relink / Localise footage. The comp's name is the viewer tab's, with a `*` after it while there are changes not saved. On the right, together, is everything that only changes how the picture is *looked at* — proxy, GPU, the channel menu, exposure, the OCIO display, Views and the Viewer tools — and none of it is part of the comp or the render.
- Unsaved changes are kept aside every 30 seconds. If the viewer closes before you save (a crash, a closed tab), opening the comp again offers them back.

## The node graph

The graph flows from top to bottom: inputs on the top edge of a node, the output at the bottom.

| Action | Input |
|---|---|
| Add a node | <kbd>Tab</kbd>, **Add** or right-click, then type to search |
| Drop a common node | One key, see *Single-key node hotkeys* below |
| Connect / disconnect | Drag from an output to an input / drag an input away |
| Pan the graph | Drag on empty graph (the middle button or <kbd>Alt</kbd>+drag work too), in every Node Graph panel |
| Select with a box | <kbd>Shift</kbd>+drag on empty graph; hold <kbd>Ctrl</kbd> as well to add to the selection. A click on empty graph clears the selection |
| Insert into a connection | Drop a free node onto the wire |
| Cut connections | Hold <kbd>Y</kbd> and drag across wires |
| Arrange in a row or column | Hold <kbd>A</kbd> and drag (in every Node Graph panel) |
| Line up the selection | The align button in the graph's bar: left, right, top or bottom edges, a column or a row, spread out, onto the grid |
| Move a node with everything above it | <kbd>Ctrl</kbd>+drag it (<kbd>Cmd</kbd> on a Mac): every node feeding it comes along |
| Move a node with everything below it | <kbd>Shift</kbd>+drag it: every node it feeds comes along |
| Add to / take from the selection | <kbd>Shift</kbd> or <kbd>Ctrl</kbd>+click a node (without dragging) |
| View a node | <kbd>1</kbd>, or the eye on its right edge |
| Disable / delete / frame all | <kbd>D</kbd> / <kbd>Del</kbd> / <kbd>F</kbd> |
| Swap inputs 1 and 2 on selected nodes | <kbd>Shift</kbd>+<kbd>X</kbd> |
| Grid / snap | <kbd>Shift</kbd>+<kbd>G</kbd> / <kbd>S</kbd> |
| Duplicate the selection | <kbd>Ctrl</kbd>+<kbd>D</kbd>, or hold <kbd>Alt</kbd> and drag a node away |
| Copy / cut / paste | <kbd>Ctrl</kbd>+<kbd>C</kbd> / <kbd>Ctrl</kbd>+<kbd>X</kbd> / <kbd>Ctrl</kbd>+<kbd>V</kbd> (lands under the pointer); <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> also keeps the inputs from nodes that were not copied |
| Add footage | Drop History thumbnails, file browser rows or files from the desktop on the graph: a Read each |
| Group the selection / take a group apart | <kbd>Ctrl</kbd>+<kbd>G</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> |
| Go into a group / back up | Double-click it or <kbd>Ctrl</kbd>+<kbd>Enter</kbd> / <kbd>Ctrl</kbd>+<kbd>Backspace</kbd> or the path at the top |
| Backdrop round the selection / Dot | <kbd>Shift</kbd>+<kbd>B</kbd> / <kbd>.</kbd> |
| List every key | <kbd>?</kbd>, or the **?** button in the graph's bar |

### Single-key node hotkeys

With the focus in a Node Graph panel, one key drops a node. With a node selected the new one is wired in under it, taking over what read it, and becomes the selection, so keys chain (<kbd>G</kbd> then <kbd>C</kbd> then <kbd>M</kbd>). With nothing selected it lands under the pointer. Keys typed into a field are left alone.

| Key | Node | Key | Node |
|---|---|---|---|
| <kbd>R</kbd> | Read | <kbd>W</kbd> | Write |
| <kbd>M</kbd> | Merge | <kbd>K</kbd> | Copy |
| <kbd>H</kbd> | Shuffle | <kbd>T</kbd> | Transform |
| <kbd>Shift</kbd>+<kbd>R</kbd> | Reformat | <kbd>X</kbd> | Crop |
| <kbd>C</kbd> | ColorCorrect | <kbd>G</kbd> | Grade |
| <kbd>B</kbd> | Blur | <kbd>Z</kbd> | Defocus |
| <kbd>O</kbd> | Roto | <kbd>P</kbd> | Paint |
| <kbd>Shift</kbd>+<kbd>K</kbd> | Keyer | <kbd>Shift</kbd>+<kbd>T</kbd> | Tracker |
| <kbd>Shift</kbd>+<kbd>C</kbd> | CornerPin | <kbd>L</kbd> | LensDistortion |

The **Tab** list shows each node's key beside its name. <kbd>?</kbd> opens the list of keys over the graph; a click on a node there drops it too.

Copies keep the connections and expression links among themselves; groups and backdrops (with what lies on them) are copied whole, an Output never. What was copied can be pasted into another comp or into a group.

The selected nodes' parameters appear in the **Parameters** panel, one section per node, and their handles are drawn over the picture (transform jack, crop box, flare position). **Layers**, the **Curve Editor** and the **Dope Sheet** sit behind the graph as tabs. The Curve Editor and Dope Sheet are the same editors as in the 3D space, with the same clicks, keys and tools: Shift+click and box selection, dragging several keys at once, zoom and pan, Simplify, Retime, buffer curves, tangents (Smooth, Auto, Linear, Stepped, Flat), and Pre / Post infinity (constant, linear, cycle, cycle with offset, oscillate), which the render follows too. A Roto node's shapes are channels there too, one per shape: its keys climb one step each, the curve between them is how the shape travels from key to key, and a key's handles set its ease (how far out is how much ease, how high is speed; Stepped holds the shape until the next key). Moving, deleting or easing a shape's key in the Curve Editor or the Dope Sheet moves, deletes or eases the shape's key itself. While a node is selected, its keys are ticks on the timeline under the picture, a Roto node's shape keys among them: click a tick to go to its frame, drag it to move every key of the selected nodes on that frame, double-click it to delete them. The graph can also be shown in ComfyUI's bottom panel (**Comp** tab).

## Layers

The same graph as a stack of layers on a timeline: each Merge on the main pipe is a layer, its A input the layer's picture. A layer row has the visibility switch, the merge operation and the opacity on the left, and on the right a bar from the layer's first to its last frame. Outside its bar the Merge passes its B input unchanged. A Read's footage is drawn as a dashed band behind the bar.

A Read that is in the graph but not part of the picture yet is listed below the layers; **+ layer** puts it on top. While nothing is wired into the Output, the panel shows the layers that lead to the node you are viewing (or the largest unconnected tree), and **Wire into the Output** connects it.

| Action | Input |
|---|---|
| Slide a layer (footage and keys move with it) | Drag the middle of its bar |
| Trim the start / end | Drag an end of the bar (snaps to the playhead, <kbd>Shift</kbd> to place freely) |
| Trim the start / end to the playhead | <kbd>[</kbd> / <kbd>]</kbd> |
| Show the animated parameters | The arrow left of the layer: one row per keyed parameter of the Merge and its A branch |
| Select keys | Click; <kbd>Shift</kbd> toggles, <kbd>Ctrl</kbd> removes, <kbd>Ctrl</kbd>+<kbd>Shift</kbd> adds; drag a box on empty lanes; <kbd>Ctrl</kbd>+<kbd>A</kbd> |
| Move keys | Drag them, or <kbd>,</kbd> / <kbd>.</kbd> (<kbd>Shift</kbd>: 10 frames) |
| Delete keys / interpolation | <kbd>Del</kbd> / right-click a key |
| Move time | Click or drag in the ruler, or click an empty lane |
| Zoom | <kbd>Ctrl</kbd>+wheel, or − / + / Fit in the bar |

A layer's frames are the Merge's `in` and `out` in the file (`out` is the first frame without the layer); the script export turns them into an expression on the Merge's disable.

## Keeping a graph tidy

- **Groups** hold a graph of their own. Inside, each **Input** node is one of the group's inputs (in their order) and the **GroupOutput** is what it passes on. A disabled group passes its first input. Node names inside a group are its own; another group may use the same ones.
- **Tools**: a group's right-click menu (or its Parameters) has **Save as a tool…**. Tools are kept per user in `~/.comfyui_image_viewer/comp_tools/` (or the folder named by `IMAGE_VIEWER_COMP_TOOLS`) as `*.comp.json` files, so every comp on the machine can use them; they are listed under **Tools** in the <kbd>Tab</kbd> menu, where the × removes one.
- **Backdrops** are coloured, labelled areas. Dragging the label moves the nodes on it; the corner resizes it. **Sticky notes** hold text (double-click to write). Neither takes part in the picture.
- **Dots** bend a wire; they pass their input on.
- A node's **name and colour** are in the header of its panel in Parameters: click the name to change it (empty gives its id back), click the swatch to pick its colour in the graph, ↺ to get its own colour back. **Colour…** in the right-click menu does the same.

## Expressions and links

Any keyable number, position or colour can be worked out instead of set: click **=** at the end of its row in Parameters. A position or colour has a line per component; an empty line leaves that component alone. A node with expressions shows **=** in the graph, and a dotted line comes from each node it reads.

| | |
|---|---|
| Names | `frame`, `time` (seconds), `fps`, `width`, `height`, `value` (the number without the expression), `pi`, `e` |
| Operators | `+ - * / % ^`, `== != < <= > >=`, `&& \|\| !`, `a ? b : c` |
| Functions | `sin cos tan asin acos atan atan2 sqrt abs exp log log10 pow floor ceil round fract sign min max clamp lerp mix smoothstep step mod degrees radians if random noise` |
| Other nodes | `Blur1.size`, `Transform1.translate.x`, `Grade1.color.r`; `'Odd name'.mix` for an id with spaces. A node is looked up in the same graph first, then in the graphs around it. |

The **⇢** row links the number to another node's with a scale and an offset (it writes `Node.param * scale + offset`). **Bake to keys** turns the expression into a key on every frame; **Take off** removes it. Expressions are a small calculator: they cannot run code, read files or reach anything outside the comp. The script export writes an expression's values as keys.

## Nodes

| Category | Nodes |
|---|---|
| Input / output | Read, Constant, Roto (drawn with the viewer's Roto tool; its **premult** is off by default: the white shapes are drawn over the input into the channels its **output** picks - rgba, or just `a` for a matte in the alpha; with premult on the input is cut out by the shapes instead), Paint, Write, Metadata, Output |
| Merging | Merge (over, plus, multiply, screen, in, out, atop, mask, stencil …), Copy, ChannelMerge, ChannelMath |
| Geometry | Transform, Reformat, Crop |
| Warping | CornerPin, STMap, VectorWarp, GridWarp, LensDistortion |
| Tracking | Tracker (1–4 points), PlanarTracker |
| Colour | Grade, ColorCorrect (per-range HSL / RGB, hue wheels, two secondaries), CDL, LUT, HueCurves, Clamp, Log2Lin, ColorMatch, OCIOColorSpace, OCIODisplay |
| Keying | Keyer, LumaKeyer, ChromaKeyer, DifferenceKeyer, Despill, CoreEdge, EdgeExtend, LightWrap, Erode/Dilate, Premult, Unpremult |
| Filter and light | Blur, MotionBlur, DepthBlur, Defocus, ZDefocus (depth-channel defocus), Glow, LensFlare, PhysicalFlare (a flare worked out from a lens), Laplacian, Grain, Degrain, Regrain, Denoise, Sharpen, Median, EdgeDetect, EdgeBlur |
| Time | Retime (nearest, mix or vector blend), Vectors (optical flow), FrameHold, FrameRange, TimeOffset, AppendClip, TimeBlur, Cache |
| Channels | Shuffle, AddChannels, Remove |
| 3D | Camera, Card, Geometry (cube, sphere, cylinder), Scene, SceneFile, Light, Project, PointCloud, Render, Relight |
| Deep | DeepRead, DeepFromImage, DeepMerge, DeepHoldout, DeepCrop, DeepFlatten |
| Views | OneView, JoinViews, Anaglyph, SideBySide |
| AI | AI Matte, AI Depth, AI Normals, AI Inpaint, AI Upscale, AI Workflow |
| VFX | VFX Alpha Matte, VFX SDR to HDR, VFX Reframe, VFX Upscale |
| Graph | Group, Input, GroupOutput, Dot, Backdrop, StickyNote |

A Transform's translate and pivot are fractions of the comp's size (0.1 is a tenth of its width or height), so an element moves as far as the plate behind it, whatever its own size. A picture smaller than the comp is laid into the comp's size by the Transform, so moving it never cuts it off at its own edges.

The **pivot** is the point a Transform rotates, scales and skews about. Left empty it is the middle of the picture that comes in (the Parameters panel shows where that is, greyed). To move it, hold <kbd>Alt</kbd> and drag any part of the transform jack in the viewer (<kbd>Ctrl</kbd>+drag on the jack's middle does the same): the jack moves, the picture stays where it is, and the next rotate or scale turns about the new place. When translate is animated, for example after a tracker's match-move, every translate key is corrected so the picture stays put on each key's frame. An animated pivot is keyed on the current frame only. Files saved before keep their old pivot under the name `center`.

**Shuffle** routes channels between two inputs, B and A. In Parameters the layers read are on the left (B's on top, then A's, then black and white), the layers written on the right (out 1, out 2), each with a menu and a pin per channel; A and out 2 start as *none*. Drag from a channel on the left to one on the right to wire it (or click one, then the other). Click a wired output channel, or drag its wire off into empty space, to take the wire off; dragging a wire's output end onto another output channel moves it. A channel with no wire is not written, so B's own value passes through. Changing a layer keeps each wire in its place. **Straight** wires each output channel to the input channel in the same place, **Clear** takes every wire off. Shuffles saved before this change open with the same result.

**ZDefocus** blurs the image by its depth, like a lens's depth of field. The depth is a channel of the image itself (**depth channel**, `depth.z` by default; use **output** on another node, such as AI Depth or a LumaKeyer, to write one there). The depth must not be anti-aliased: an edge pixel would get a depth between its two sides.

- **math** says how the depth is written: `depth` is the distance from the camera (0 means nothing there, so as far away as possible), `far = 0` is 1 / distance (large near the camera, 0 at infinity), `far = 1` runs from 0 near to 1 far, and `direct` is the blur itself (blur = size × depth). The versions with a minus are the same with the values negated.
- **focus plane (C)** is the depth that is sharp, in the depth channel's own numbers. Drag the **focal point** (the cross on the image) onto what should be sharp, and the focus plane is set to the depth under it. **depth of field** is a slice around the focus plane that stays sharp; **blur inside** keeps a little blur inside it so the slice runs into the blur without a step.
- **size** is the blur's diameter far away, in pixels; things nearer than the focus can blur more. **maximum** caps every blur, and a smaller maximum renders faster.
- **output mode**: `result` is the defocused image. **focal plane setup** colours the depth of field over the image without blurring anything, so it updates at once while you set the focus: red is in front of the focus, green is in focus, blue is behind, and the brighter the colour, the larger the blur. **layer setup** shows the same after the depth is cut into layers. **filter shape setup** draws the aperture at the maximum size. Turn off **show image** to see the colours alone.
- The image is cut into layers of blur sizes on both sides of the focus and laid from the back to the front, so a blurred foreground spreads over what is behind it while a blurred background does not bleed over a sharp foreground. **automatic layer spacing** picks the layers from the maximum, packed closer near the focus; turn it off to set **depth layers** and **layer curve** yourself (0 spaces them evenly, above 0 packs them near the focus, below 0 near the maximum). **fill foreground** fills in what a blurred foreground uncovers from the background around it.
- **filter type** is the aperture: a **disc** (its **filter shape** goes from a soft Gaussian at 0 to a hard edge at 1) or **bladed** iris blades (**blades**, **roundness**, **rotation**, an **inner size** and **inner brightness**, and **catadioptric** for a mirror lens's ring-shaped bokeh). **aspect ratio** below 1 makes it narrower and above 1 flatter.
- **bloom** brightens highlights above the **bloom threshold** by the **bloom gain** before the blur, so the aperture's shape shows in them; **gamma correction** blurs with a 2.2 gamma applied and removes it afterwards, for brighter bokeh. **channels** limits the blur to rgb (the alpha is kept) or to the alpha.

ZDefocus nodes saved before this change open with settings that give the same blur sizes (`far = 1`, with the old falloff folded into size and maximum).

**PhysicalFlare** is a lens flare worked out from a lens instead of drawn by hand. Light from a bright point bounces between the lens's glass surfaces before it reaches the film; every pair of surfaces makes one ghost, an image of the aperture lying on the line from the light through the middle of the frame. The node traces those paths through a lens prescription for red, green and blue, so the ghosts get their size, place, colour fringes and coating tint from the glass, and a light near the edge of the frame gives the cut-off crescents the front element makes. The starburst round the light is the aperture's diffraction pattern.

- **lens** picks one of the built-in lenses: a 50 mm prime, a fast 35 mm, an 85 mm portrait lens, a 24 mm wide angle, a 14 mm ultra wide, a 135 mm tele, a four-element vintage 58 mm, a three-element 40 mm (few, clean ghosts), a soft 85 mm of the old portrait kind, a 24-70 mm zoom, a long cine zoom (a great many ghosts) and two anamorphic lenses, a 2x and a 1.33x squeeze. Their prescriptions are made up for this node, so they look like their kind of lens without being any particular one.
- **Anamorphic lenses** have cylindrical glass in front that squeezes the view across. The flare is traced in both directions on its own, so the ghosts come out as ovals, wider than tall, and the starburst is stretched with the picture. They also draw the horizontal streak through the light: **streak** is its brightness (0 turns it off), **streak length** how far it reaches as a share of the frame's width, **streak width** its thickness in pixels. The 2x lens's streak is blue, the 1.33x lens's amber; **tint** colours it like everything else. These three settings only show for an anamorphic lens.
- **light** says where the light is. `position` is a point in comp pixels: drag the cross on the image, key it, or link it to a Tracker (see *Expressions and links*). It can be outside the frame. `brightest` follows the middle of the brightest part of the image on every frame (**threshold** is how close to the brightest pixel a pixel must be to count). `3D light` takes the first Light wired into **light**, seen through the Camera wired into **camera**; a light behind the camera gives no flare.
- **f-stop**, **blades**, **roundness** and **rotation** are the aperture: a smaller opening gives smaller, sharper ghosts and a longer starburst, and the blades shape both. The f-stop never goes wider than the lens opens.
- **coating** `single layer` gives each surface a thin anti-reflection layer tuned to its own colour (dimmer, tinted ghosts); `uncoated` is bare glass (brighter, whiter ghosts). **chroma** scales the glass's dispersion: 0 lines the three colours up.
- **intensity** is the light's brightness and scales everything; **ghosts** and **starburst** scale each part, **starburst size** is a share of the frame's diagonal at f/8, and **softness** blurs the ghosts' edges (pixels).
- Without an input it renders the flare alone, with its brightness as alpha. With an input the flare is added on top and the alpha is kept. It renders on the graphics card while you work, except with a 3D light.

**Output.** Every node that makes an image from its input (colour, filters, keyers, transforms, merges, AI nodes …) has **output** at the top of its parameters: `rgba` (the default: the whole image, as before), one channel (`g`, `depth.z`), or a layer. The node's result goes only there; every other channel of the input passes unchanged. Writing into a layer puts the result's red, green, blue and alpha into the layer's channels in order; a channel called r, g, b or a (or red … alpha) takes that one, so `mask.a` gets the alpha and `depth.z` the red. On nodes that also choose what they show (premultiplied, matte …) that choice is called **result**. Below **output**, while it is not `rgba`, **from** picks which of the result's channels goes in: *auto* (each channel its own; an alpha takes the result's alpha, or its luminance when the result has no alpha of its own), red, green, blue, alpha, or luminance. So a workflow that saves its mask as an IMAGE (grey, no alpha) goes straight into `a` or `mask.a`: set **output** to that channel and leave **from** on *auto*.

**Layers and their channels.** A layer can have any one to four channels with any names: `depth` has just `z`, `motion` has `u` and `v`. **New layer…**, at the end of every layer menu, opens a dialog for the name and the channels (with buttons for rgba, rgb, xyz, uv, z and a). The comp keeps the layer, so every menu offers it from then on, and a node writing into it makes exactly those channels. Typing the name of a layer the comp already has shows its channels; changing them changes the layer. Known from the start: `depth` (z), `motion`, `forward` and `backward` (u, v). A layer nobody has defined is r g b a.

Most colour, filter, keying and channel nodes have a **mask** input (the last one) and a **mix**. Mix 0 passes the input through unchanged; with a mask connected, the node acts only where the chosen mask channel (alpha by default, or any extra channel such as `mask.a`) is above 0, and **invert mask** flips that. With nothing in the mask input, **mask channel** picks a channel of the node's own input instead: its alpha, or a matte kept in a layer such as `mask.a` (default none: the node acts everywhere). Invert appears once there is a mask. A mask of another size is aligned at the bottom-left corner, like any other image.

## Footage

- A Read takes stills, films, image sequences (`shot.####.exr`, `shot.%04d.exr`) and other comps (`*.comp.json`): a comp read this way is rendered as it stands, so a precomp updates whenever it is saved.
- A new Read starts empty. **Open** beside its File parameter brings up the system's file dialog when the browser runs on the ComfyUI machine; from another machine it opens the viewer's file browser, which is also what **…** does. Picking one frame of a sequence takes the whole sequence. Files dropped from the desktop are copied into ComfyUI's input folder first.
- A sequence with holes in it is fine. The Read's **Missing frames** setting picks what a hole shows: black, the nearest frame before it, or an error that stops the render.
- **Show metadata** on a Read, Write or Metadata node lists what the image carries at the current frame: the file's own header (EXR attributes, film tags), timecode, and anything set further up. A **Metadata** node sets keys (`key = value`, `[frame]` is the frame number) or removes them (`exr/*` patterns work).
- **Relink footage…** looks for missing files by name under a folder you pick (a sequence by its name around the frame number) and points the Reads at them, as one undo step.
- **Localise footage…** copies the footage of the Reads into a local cache and uses the copies from then on; the Read keeps its original path, and a copy is refreshed when the original changes.

Each image keeps its own resolution; images of different sizes are aligned at the bottom-left corner. A **Read** gives its file at the file's own size, whatever the comp's size; use a **Reformat** to change it. The comp's width and height are only the size of what has none of its own: a Constant, a Reformat's default, a render with nothing plugged in. A Read's **fit** only matters when its file on disk changes to another size than the Read last saw. A Read's **alpha** says how the file's colour relates to its alpha: **premultiply** (straight colour, as most PNG, JPEG and TIFF files hold it: multiplied by the alpha as it loads), **as stored** (the colour as the file holds it: an already premultiplied EXR render, or straight colour you want to keep and cut out with a **Premult** later), or **auto** (EXR and HDR as stored, everything else premultiplied). Premult and Unpremult only change something where the alpha is between 0 and 1 or where the colour is not yet multiplied by it. Extra channels (`depth.z`, `mask.a` …) travel down the graph with the image.

A few notes on the newer nodes:

- **DifferenceKeyer** keys against a clean plate on its second input. **Despill** pulls the screen colour back and can put a replacement colour in its place. **CoreEdge** splits a matte into a solid core and a soft edge; **EdgeExtend** pushes the colours inside a matte outwards so a soft edge has the right colour under it; **LightWrap** lets the background bleed over the foreground's edge.
- **Grain** is seeded per frame. With a plate on its second input it measures how strong that plate's grain is and scales its own to match; with a grain profile (below) it makes grain shaped like the plate's. **Denoise** is an edge-preserving guided filter; for footage grain, **Degrain** is the better tool.
- **TimeBlur** averages frames across a shutter; **AppendClip** plays one input after the other with an optional dissolve. Retime's **vectors** blend warps the two frames on either side along their optical flow.
- **CDL** applies slope, offset, power and saturation, forwards or inverse. Its Parameters section reads a `.cc`, `.cdl` or `.ccc` (the first correction) and writes one next to the comp. **LUT** reads a `.cube` file directly; with OpenColorIO on the server it also reads `.3dl`, `.spi3d`, `.csp`, `.clf` and the other formats OCIO knows. **Log2Lin** converts between scene-linear and Cineon, LogC3, S-Log3 or ACEScct.

### Degrain and regrain

The usual way to keep grain right in a comp: take the grain out of the plate, comp on the clean plate, then put the plate's own grain back over the result.

```
Plate ──► Degrain ──► (your comp work) ──► Regrain ──► Output
  │           │                               ▲  ▲
  │           └───────────── degrained ───────┘  │
  └──────────────────────── plate ───────────────┘
```

All three nodes work from a **grain profile**: how strong the grain is in each channel, per brightness (eight bins from the plate's darkest to brightest), and per size (1, 2, 4 and 8 pixel detail), plus how alike the three channels' grain is. Without a profile, a node measures one on every frame as it is drawn. That works, but the preview is drawn smaller than the plate, so **Analyse** in Parameters is better. It measures at full size on the server (on this frame, or on five frames spread over the comp with **5 frames**) and keeps the profile on the node. Parameters then shows the grain's strength against brightness as three curves.

- **Degrain** first averages each frame with the frames around it (**temporal**, 0–3 each side). A neighbour only counts where it differs by less than **motion** times the grain, so moving parts are left to the next step. Then it splits each channel into the four detail sizes and removes, in each, what is weaker than **strength** times the grain's spread there. **fine**, **medium** and **coarse** say how much of each size goes. Leaving some coarse grain usually looks more natural. **output: removed** shows what was taken out; it should look like grain and nothing else.
- **Regrain** takes the comp, the plate and the degrained plate. The plate less the degrained plate is the grain. It is divided by the grain's strength at the plate's brightness, then multiplied by the strength at the comp's brightness, so a part of the comp that is now darker gets weaker grain. Where the comp is new, the plate's grain would carry the old picture's detail. "New" means the **new** input's alpha, or (with **detect** on) wherever the comp differs from the degrained plate by more than **threshold**. In those areas the grain is made again: **scatter** takes the plate's own grain from random other places, in cells of **cell** pixels; **synth** makes it from the profile; **plate** leaves the plate's grain as it is. Use **output: new areas** to check what counts as new, and **difference** (the result less the plate) to check that nothing changed where the comp did not.
- **Grain** with a profile makes grain shaped like the plate's: the same size, colour and response to brightness. **Analyse** on it measures its plate input. Its first profile sets **amount** to 1, which is as strong as measured.

Over its own degrained plate with nothing changed, Regrain gives the plate back exactly. That is a quick way to check a setup.

### AI nodes

AI nodes send the image coming into them through a ComfyUI workflow and keep the answer. Each node has its own short list of workflows, picked because they do that node's job and behave the same on every frame, so they suit footage as well as stills:

- **AI Matte**: background removal (BiRefNet, RMBG, BEN2, InSPyReNet and two API removers). Its answer becomes the alpha. For **SAM3 Video Segmentation (from Text)**, enter a short subject such as “red car” in **text** below the workflow selector and run a range. Matching objects share one matte. Tracking restarts at each job, so keep **frames per job** at 0 for continuous tracking across the range.
- **AI Depth**: the depth models ComfyUI runs with its own nodes, no node pack needed:
  - *Depth Anything 3* Metric, Mono, Base and Small. Metric gives depth in the same scale from frame to frame, Mono the finest detail per frame, Base and Small are lighter and faster. These write raw depth as float EXR, and the whole job is mapped through one range (the 1st to the 99th percentile of every frame), so a depth keeps its grey across the frames.
  - *MoGe 3* Large and Giant, *MoGe 2* Large: sharp edges and fine structure.
  - *Lotus Depth*: a one-step diffusion model.
  - *Marigold V2*: the most detail, but slow and a 22 GB download.

  MoGe, Lotus and Marigold hand back a map that ComfyUI's node has already scaled to each frame, so on footage the grey of a depth can shift from frame to frame. Use Depth Anything 3 Metric when it has to hold still. The result is a 16-bit PNG, near is white.
- **AI Normals**: a normal map of the picture, for Relight. *MoGe 2* Large (the default) and *MoGe 3* Large and Giant work out the normals from the 3D points they see; *Marigold V2* (the normals version) is slower and makes a 22 GB download. The answer is a camera-space normal map: x to the right, y up, z towards the camera, written 0..1 (a flat wall facing the camera is lavender). It is stored as an 8-bit PNG, enough to light with but not for fine surface detail. Like AI Depth, a range of frames is one job.
- **AI Inpaint**: fills inside the alpha of its mask input. With a prompt it lists the fill models, without one the removal models.
- **AI Upscale**: upscalers that keep the picture rather than invent detail (an upscale model, SeedVR2, two API upscalers).

The first workflow of a list that this ComfyUI can run is the default. Workflows whose nodes this ComfyUI does not have are left out. "Downloads its model first" means the model files are not on this machine yet: Run then lists the files, their sizes and the model folders they go into, and asks before it fetches anything. The files come from Hugging Face, the download shows on the node's progress line and in the [install log](reference.md#install-log), and Stop ends it. Say "Not now" and nothing is fetched or run.

Each node can pick its own:

- **workflow**: one from its list. Changing it clears the node's model picks.
- **model files**: one row per model input of that workflow (diffusion model, checkpoint, text encoder, VAE, LoRA, upscale model, and loaders of node packs whose file sits in a ComfyUI model folder). Each row lists the files in that model folder; "workflow's own" keeps the file the workflow names. Only files ComfyUI lists can be picked.

A changed workflow or model marks the node's results as out of date.

#### Your own workflow

Every AI node can run a ComfyUI workflow of your own instead of its list, and the **AI Workflow** node runs nothing else. In the node's Parameters, **From canvas** takes the workflow open on the ComfyUI canvas (as ComfyUI would queue it), and **From file** lists the workflows saved in ComfyUI, with **Browse this computer…** for any `.json`. Both formats work: a workflow as the canvas saves it is turned into a prompt by ComfyUI itself, off your canvas. A copy is kept inside the comp, so the comp still renders when the canvas or the file changes; **Reload** takes it again from where it came, **Remove** takes it off. On the four built-in AI nodes it shows up in the workflow menu as "Own workflow", and switching back to a list entry keeps it for later.

How the workflow meets the comp:

- **Inputs.** Every Load Image becomes an input and gets the picture wired into it, frame by frame (straight sRGB with its alpha, as a ComfyUI image is). A Load Image (as Mask) gets the alpha of what is wired into it, white where the mask is. A Load Video gets the frames of the run as one film. Name a loader by titling it `comp:<name>` (`comp:plate`, `comp:ref`); otherwise its title or its kind names it. On the AI Workflow node each one is a pipe of the node. The built-in nodes hand their **src** to the first Load Image (or the one named src, image or plate) and an AI Inpaint's **mask** to a mask loader, or, without one, through the picture's alpha as Paint's Generate does.
- **Parameters.** Every plain value of a node titled `comp:<name>` (a sampler's steps and denoise, a primitive) and the workflow's prompt become parameters of the node. Numbers can be keyed. Every other seed gets one seed per run.
- **Outputs.** Every Save Image, Preview Image or video save is an output. The first one (or the one titled `comp:out`) is the node's picture; on an AI Workflow node every further one becomes a layer of that picture, named after the output (take it out with a Shuffle). The built-in nodes finish their picture as they always do (a matte becomes the alpha, depth is mapped to one range). An AI Workflow node takes its result's size; a float EXR save stays EXR.
- **Runs.** With picture inputs, every frame of the run is filled in and all of them go as one ComfyUI job, with the parts that are the same for every frame there once. With a film input the workflow runs once over the range. Without any input it runs once and its picture is held over the frames. The node's model file rows work for your workflow too. A changed workflow, input or parameter marks the results as out of date.

Nothing runs by itself. In the node's Parameters section, **This frame** runs it on the frame at the playhead and **All frames** on every frame of the comp; **Out of date** reruns only the frames whose results are stale. A frame range is queued as **one ComfyUI job**: every frame's input is rendered and written out, and one prompt holds each frame's part of the workflow while the parts that are the same for all frames (model loaders, text encoders) appear once, so the models load once. All frames of a run share one seed. While it runs, Parameters shows how many frames are done and a **Stop** button (frames that already came back are kept). The answers are saved next to the comp as a PNG sequence, `<comp>_ai/<node>/<run>/<node>_<kind>.####.png`, and stored in the node, so they travel with the comp (one undo step per job).

**frames per job** (0 = the whole range in one job) splits a long range into several jobs. ComfyUI keeps every frame's intermediate images in memory until a job ends, so a long range at a large size may need it. For Inpaint, a frame whose mask is empty is left out and named in a notice. A frame without its own result shows the nearest earlier one; before the first run the node passes its input through. When the input or the prompt changes afterwards, Parameters marks the results as out of date; they stay until they are run again. **Forget** removes them from the node and leaves the files.

### VFX nodes

The VFX nodes are the History's **Convert Footage** passes as nodes: **VFX Alpha Matte** (a matte of the main subject; output premultiplied or the matte as grey), **VFX SDR to HDR** (the scene-linear ACEScg EXR frames), **VFX Reframe** (outpaints into a new frame size, snapped to 64) and **VFX Upscale** (refine or restore, FullHD or 4K). They run the same LTX-2.5 workflows, which work on a whole clip at once and take minutes on the GPU, so a VFX node is never worked out live: it is rendered once and then read back like footage.

**Render** in the node's Parameters section runs it over the comp's frames. The workflows take 8n + 1 frames, so a few frames at the end can be left out; the alpha matte runs in parts of at most 121 frames, joined afterwards. The result lands next to the comp in `<comp>_vfx/<node>/` (a film, or for HDR the EXR sequence) and is stored in the node. Over the frames it covers the node shows the result; outside them, and before it has been rendered, it passes its input through. Reframe and Upscale take the size of their result. Stop cancels a run, Forget takes the result off the node and leaves the files. When the input or a setting changes afterwards, Parameters marks the result as out of date until it is rendered again.

**Prerender** decides what goes into the workflow:

- **on** (default): what comes into the node, everything in the comp up to there, is rendered to a film first, and that film goes through the workflow.
- **off**: the film of the Read coming in is used as it is. This is quicker and uses the plate's own pixels, but the input must be a Read of a film with nothing but Dots in between. The result follows the Read's offset.

## Working speed

Every node's result is kept in memory while you work (up to about 640 MB). Changing a node remakes only what lies downstream of it, and a frame you have already seen comes back at once. Each image also knows the box its visible pixels lie in, so a small element, roto shape or blurred patch over a large plate is only worked out inside that box (about eight times faster for a small blurred element over a 1080p plate). When nothing else is happening, the next frames of the picture on screen are rendered ahead. Frames that are ready are marked on the timeline, so playback over them runs at speed. The proxy menu in the bar sets the working resolution; the render is always full size.

### The Cache node

Heavy footage (4K films, deep EXR sequences) is slow to preview mostly because every frame has to be read and shrunk before anything else happens. A **Cache** node (Time category) passes its input on unchanged and keeps every frame that goes through it. A frame it keeps comes back without the footage above it being read or any node above it worked out. So put one under the Reads and the slow nodes you have settled, and keep working below it.

- **Cache all frames** in its Parameters makes the whole frame range through the node now (at the preview's size), with a running count and a Stop button. Otherwise it keeps frames as you look at them and as they are rendered ahead.
- What it keeps is tied to everything above it: the settings of the nodes upstream, the preview size, the view and the colour transforms. Change something above it and it starts a new set of frames. Changes below it leave the kept frames alone.
- **store**: *memory* keeps the frames while the page is open. *disk* also writes them to the ComfyUI machine (`~/.comfyui_image_viewer/comp_cache`, or the folder in `IMAGE_VIEWER_COMP_CACHE`, at most `IMAGE_VIEWER_COMP_CACHE_GB` gigabytes, 10 by default, the sets used longest ago going first), so they come back after a reload and the node can hold more than memory.
- **precision**: *half* stores half floats, half the memory, at most a 1/2048 step off. *float* keeps the numbers exactly.
- **Clear** forgets the node's frames, in memory and on disk. A file changed on disk under the same name is not noticed, so clear the node after replacing footage.
- The memory all Cache nodes share is set in **Settings › Comp › Cache node memory** (2 GB by default). The frames used longest ago go first.
- The timeline marks frames the Cache nodes above the picture keep in blue, under the green marks of frames that are fully ready. The bar along the bottom of the node shows its kept frames: light in memory, darker on disk.

The Cache node only speeds up the preview. A render reads its footage and works out every node itself.

The **GPU** button in the bar (on by default) works the per-pixel nodes on the graphics card: Constant, Merge, Grade, Premult, Unpremult, Transform, Reformat, Crop, Blur, and the mask and mix of any node. Other nodes and footage are still prepared on the CPU and passed in. When you zoom in so that only part of the picture is on screen, only that part is worked out (the region of interest), and panning beyond it works out the new part. A comp that carries extra channels, or has views, stays on the CPU. The info line under the picture shows which path made the frame.

## Paint

The Paint node lays strokes on the picture that comes into it. Select it and its section in **Parameters** holds the tools, the brush and the list of strokes; drag on the picture to paint.

| Tool | What a stroke does |
|---|---|
| Brush | Paints a colour |
| Clone | Copies the picture from another place: <kbd>Alt</kbd>+click sets where from, the offset is kept for the next strokes. *From frame* copies from another frame (-1: the one before) |
| Reveal | Paints the node's second input (**reveal**) through, with the same offset and frame settings |
| Eraser | Removes colour and alpha |
| Select | Click a stroke to edit it; <kbd>Del</kbd> deletes it |

Each stroke has its own size, hardness, opacity and spacing, and lives on **all frames**, **this frame**, **from here on**, **up to here** or a range of frames. A stroke can **follow** a Transform node: it moves with that node's animation, counted from the frame it was painted on. <kbd>[</kbd> and <kbd>]</kbd> change the brush size. Strokes are stored in the comp and rendered on the server like every other node.

## Viewer tools

The **Viewer** menu in the bar holds the tools for looking at the picture. None of them changes the comp or the render.

| Tool | Use |
|---|---|
| Compare | Select a node and press <kbd>2</kbd> to make it **B** (tagged in the graph). The picture shows A (the viewed node) against B as a **wipe** (drag the handle; <kbd>Shift</kbd>+drag turns the line, double-click centres it), their **difference** or a 50 % **mix**. <kbd>W</kbd> on the picture turns the wipe on and off |
| Pixel sampler | <kbd>I</kbd>. Shows the values under the pointer in the working space (premultiplied and straight) and as displayed; <kbd>Shift</kbd>+drag a box for its mean, minimum and maximum |
| Scopes | Histogram, waveform (click it to switch between luma and RGB) and vectorscope, read from the picture as displayed |
| Out-of-range colours | Stripes over values above 1 (red) and below 0 (blue), yellow for an alpha outside 0–1; the info line counts the pixels |
| Guides | The format's box (anything outside it is overscan), action safe (93 %) and title safe (90 %), and the centre |

The sampler and the scopes read the preview at its proxy size.

The **framing mask** button right of **Viewer** dims the picture outside an aspect ratio (2.39:1, 16:9, 9:16 or one of your own), over the format's box. It is the picture viewer's mask: the same ratio, opacity, edge line and label, set in the menu under its ▾ or a right-click. <kbd>Shift</kbd>+<kbd>G</kbd> on the picture switches it (on the graph that key is the grid).

Beside **Viewer** are the two controls that say what the picture is looked at in:

- The **channel menu**, named after what is on show (`rgba`, `depth`, `rgba.red`). It lists every layer of the node on show, and under each the channels that are in it. A layer shows as a colour, one channel of it as grey; a layer of one channel is grey either way. <kbd>R</kbd> <kbd>G</kbd> <kbd>B</kbd> <kbd>A</kbd> on the picture pick rgba's channels, and the same key again is back to the colour.
- **Exposure**, in stops, brighter or darker — also <kbd>E</kbd> + a drag sideways on the picture. A click on it is back to 0.

Both are the viewer's, not the comp's: they are shared with the picture viewer, and the render never sees them.

## Tracking and warps

- **Tracker**: **+ Point**, then click the picture. Each point has a pattern box (what is followed) and a search box (how far it may move in a frame), sized in its panel; dragging a point on the picture keys it there at the current frame. The arrows in its panel track one frame or to the end, either way; tracking runs on the server at full resolution and the keys appear as they come. A point whose match falls below a threshold stops there. The node itself can stabilise or match-move (translate, rotate, scale or perspective, from the points it has), or hand that over to a new node: **Make** builds a keyed Transform or CornerPin beside it. Wire the Transform into the element that should follow the plate; it moves as far as the plate moved, in the plate's pixels, whatever the element's own size.
- **PlanarTracker**: **Place surface**, drag its four corners onto a flat surface, then track. The corners follow the surface as a whole, so it keeps going when parts of it are covered. **Make** gives a keyed CornerPin.
- **CornerPin**: drag the squares (where the corners go) and the rings (the points they come from). Corners count 1 bottom left, 2 bottom right, 3 top right, 4 top left.
- **STMap / VectorWarp**: move the picture by a map from a second input: absolute UV coordinates (0–1, bottom left origin) or pixel offsets.
- **GridWarp**: a source and a destination grid; drag the destination points, Shift+drag the source points. The warp is smooth between them.
- **LensDistortion**: undistort or redistort with k1 / k2 about a centre, or output the matching ST map. **Draw lines** along things that are straight in the world (double-click ends a line), then **Solve** finds the coefficients.

## 3D

The 3D nodes are drawn by the 3D space's own renderer, so a comp can hold the same models, splats and lights as a 3D tab. Y is up, the camera looks down -Z, and rotations are in degrees, applied X, then Y, then Z, as in the 3D space.

- **Card** puts an image on a plane (its height follows the image's aspect); **Geometry** wraps an image, or plain white, round a cube, sphere or cylinder. Both have translate, rotate, scale and a uniform scale.
- **Project** paints an image onto whatever it is attached to, from a Camera; *front* keeps it off faces turned away from that camera.
- **PointCloud** turns an image and its depth channel (`depth.z` by default, read as distance or 1 / distance) into points seen from a Camera.
- **Scene** gathers up to four of these; **Render** draws a Scene (or one piece) through a Camera over an optional background, with 1 to 4 samples per pixel each way. It writes `depth.z` too. Fed into a Deep node, it gives one sample per object per pixel.
- **SceneFile** brings in a scene of the 3D space: a saved scene file (.usda, .usdc, .json) or, with the *3D tab* button, a scene open in a 3D tab. A 3D tab is followed live: what is changed there shows in the comp at once. *offset* slides the scene's time against the comp's.
- **Light** lights cards and shapes: point, spot, directional or ambient, with a colour and an intensity. Without any light, a card shows its picture as it is.
- **Render**'s *renderer* is *3D space* (the default), *path traced* or *built-in*, Comp's own small renderer, which draws cards, shapes and points only, unlit. *Path traced* traces the same scene with the 3D space's path tracer (*rays* a pixel, *bounces*): the raster picture shows while it traces, the info line counts the rays, and the traced picture replaces it when it is done. A Write waits for the trace of each frame. Cards light their surroundings when there is no Light (they glow with their picture), a projection is baked onto its surface first, and splats, point clouds and ambient lights are not traced. Renders and Write nodes make their 3D frames in the open comp tab while the job runs. A render the agent starts asks any open ComfyUI page with the viewer to draw them (the page opens the comp if it has to, and leaves it alone while it has changes not saved); with no page open, agentY starts a hidden browser on ComfyUI's page for the job. When nobody answers, the job falls back to the built-in renderer and says so.
- A Render put after a picture comes ready to look at: a Card of the picture and a Camera in front of it. A 3D node that would draw nothing as it is wired (a Render with nothing in its scene, a Camera nobody reads) gets an orange **!** in the graph, with the reason in its tooltip and in its parameters.
- **The 3D room**: the *3D* button in the picture's bar shows the scene of a Render as a room to look around in (the 3D space's navigation), with the render camera drawn as a frustum. Selecting a Card, Shape, Light or Camera puts a gizmo on it (W move, E turn, R scale); a drag changes its numbers live, as one undo step, and keys them when they are animated. Alt + left drag tumbles about whatever is under the pointer, as in the 3D space; F frames the selected object, or everything. The *◫* button beside *3D* puts the room beside the picture instead of over it, so the render and the room are seen side by side. Press *3D* again for the picture.
- **Relight** lights a picture again from its surfaces. The surfaces come from the **depth** (a channel of the picture, `depth.z` by default, with *depth is* and *multiply* to turn it into distances; *smooth* evens out a noisy or stepped depth), from a normal map in a layer of the picture, or from the **normals** input (what AI Normals makes; *space* camera or world, *encoding* 0..1 or -1..1, *green* up or down). Lights come from the **lights** input (a Light, or a Scene of Lights) seen through the **camera** input, both placed as in a Render; with no lights wired the node's own **key** light shines from *key direction* (in camera space: x right, y up, z towards the camera). Each light is Lambert shading, with *wrap* to let it reach round the edges and *specular* / *shininess* for a highlight. *Mode* **add light** adds the light to the picture as it is; **relight** shows the picture lit by the lights alone (the picture as its colour), so it goes dark where no light reaches. *Result* **light only** shows just the added light and **normals** the normals it used. The light falls off as the 3D space's does (not at all), and there are no shadows. It runs on every frame in Comp itself, without ComfyUI.
- **Camera** has a focal length and a film back, near and far planes, and an interaxial and convergence for stereo. With a SceneFile in its *scene* input, *scene camera* names one of the scene's cameras (the ▾ lists them), and the Camera follows it frame by frame. Its **import** row takes keys from a camera of a shot open in a 3D tab (place, turn and lens, one key a frame) or from a camera text file: `.chan`, one line a frame with `frame tx ty tz rx ry rz` and optionally the vertical field of view.

## Deep

A deep image holds any number of samples per pixel, each a premultiplied colour at a depth. **DeepRead** reads the first deep part of an OpenEXR file (R G B A Z ZBack; a missing A counts as 1). **DeepFromImage** makes one sample per pixel from a flat image and its depth channel, or at a set depth. **DeepMerge** combines up to four, **DeepHoldout** dims one by what another has in front of it, **DeepCrop** keeps the samples between two depths (or outside them), and **DeepFlatten**, or any flat node after a deep one, lays them front to back. A sample's back depth is kept but not used to split it.

## Views

The **Views** menu in the bar turns a comp into a stereo pair (left, right) or any list of views; the picture shows the view picked there. Then:

- `%V` in a Read's file name stands for the view's name and `%v` for its first letter, so one Read reads a file per view.
- **Split** in a node's parameters gives it different settings in the view on show; **Join** takes them away.
- A Camera's eyes sit interaxial apart, with zero parallax at the convergence distance.
- **OneView** picks a view, **JoinViews** takes a different input per view, **Anaglyph** and **SideBySide** show two views in one image.
- **Render…** writes every view, each as its own versioned output named `<name>_<view>`.

## Colour

The working space is the scene-linear role of the OCIO config. A Read has an **input colourspace** (what the file holds) and an **output colourspace** (what it hands on). The input on auto or sRGB brings an sRGB file into the working space, so in an ACES config its values are ACEScg; linear keeps the file's numbers; a colourspace of the config converts from it. The output is the working space unless you pick another colourspace, which the picture is then converted into. The Read's parameters say in one line how the file is read and what it hands on. The colour menu in the bar (right of the exposure) says what the image's values are: the working space (the default), or one of the config's colourspaces (the working space first, then ACEScg, ACES2065-1, ACEScct …). The output is always plain sRGB: the sRGB encoding only, with no tone mapping, so a picture taken from sRGB into ACEScg by an OCIOColorSpace node and looked at as ACEScg here looks as it started. The preview converts into linear Rec.709 (exact for a linear colourspace) and puts the sRGB curve on after. For a view with an output transform, use an OCIODisplay node.

The config is picked in **Settings → ComfyUI Image Viewer → Comp → OCIO config**: a `.ocio` file on the ComfyUI machine or one of OpenColorIO's built-in configs (the default CG config, the studio config). With nothing picked, `$OCIO` is used when it is set, else the built-in default. The choice is kept on the ComfyUI machine (`~/.comfyui_image_viewer/ocio_config.txt`), is checked before it is used, and applies at once to Comp and to the viewer's input colourspace menu.

## Output

- **Render…**: every still format of the Send To Image Viewer node (PNG, EXR, TIFF …) or an MP4 / MOV / WebM film, rendered at full resolution on the server. The result is versioned, added to the History and placed on the canvas as a loader node.
- **Write nodes** write files from anywhere in the graph, each with its own path, format and frame range. Choose **Save in → Shot context** to use the Write name and next available version under `output/<base>/<sequence>/<shot>/comps`. With no shot selected, files go under `output/imageviewer/comps`. The render dialog previews the destination. Saving the comp records the version for command-line and farm renders. Switch back to **File path** to reuse your manual path. A path may hold `####` (the frame number at the node's padding), `{comp}`, `{name}` and `{version}`; a relative path lies beside the comp, and an empty one gives `<comp>_<name>/<name>.####.exr` there. EXR is written as half or full float with ZIP, ZIPS or no compression; **Channels: all** puts every extra channel into the same file as its own layer. Handles add frames on each side of the range, and the file numbers follow the comp frames (comp frame 0 is the first number, 1001 by default). Timecode and the image's metadata go into the EXR header. **Render Write nodes…** renders the ticked ones in one pass.
- **Send to the farm…** sends the Write nodes to the render farm (Deadline) through agentY, as one job split into chunks of frames; the dialog warns about any comp, footage or output path that only this machine can see.
- **Script export** (File menu): writes an `.nk` script. Nodes with a direct equivalent are translated; the rest are rendered to EXR sequences next to the script and read back in. Cameras, 3D pieces and deep nodes only appear as part of the image rendered from them.

## Scripting

Comps can be built and rendered without the viewer:

- `python scripts/comp_render.py shot.comp.json` renders every Write node; `--writes`, `--first`, `--last`, `--handles`, `--frames 1001-1010 --frame-offset 1001` (one farm chunk) and `--output out/shot.####.exr` (the Output node) narrow it, and `--list` prints what would be written. Use ComfyUI's Python; nothing of ComfyUI itself is loaded.
- `src/comp_api.py` is the Python API behind it: `Comp.open` / `Comp.new`, `add`, `connect`, `set`, `key`, `remove`, `apply(ops)` (a list of edits, all or nothing), `save`, `render`, `render_output`.
- agentY has the same edits as tools (create, read, edit, render, send to the farm); an open comp tab takes the agent's changes in at once.

All nodes are written from published formulas and observed behaviour; no third-party code or assets are used.
