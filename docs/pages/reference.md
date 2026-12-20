# Reference

[Home](../index.md)

## Folders

The viewer opens files only from ComfyUI's input, output and temp folders and the folders you allow, and writes into ComfyUI's own folders, or into one of the allowed folders picked in a Save as or Export dialog. A workflow's loader nodes are not limited by this.

Allow more folders in **Settings ▸ ComfyUI Image Viewer ▸ Folders**, or:

- list them, one per line, in `~/.comfyui_image_viewer/roots.txt` on the ComfyUI machine, or
- set `IMAGE_VIEWER_ROOTS` (separated by `;` on Windows, `:` elsewhere).

Both are read on every request, so no restart is needed.

## Environment variables

| Variable | What it does |
|---|---|
| `IMAGE_VIEWER_ROOTS` | Extra folders the viewer may open |
| `IMAGE_VIEWER_ROOTS_FILE` | Another file instead of `roots.txt` |
| `IMAGE_VIEWER_ROOTS_LOCKED=1` | Folders can't be changed from the settings page |
| `IMAGE_VIEWER_ROOTS_REMOTE_EDIT=1` | Folders can be changed from another machine's browser |
| `IMAGE_VIEWER_SETTINGS` | Another file for the per-user settings (default `~/.comfyui_image_viewer/settings.json`) |
| `IMAGE_VIEWER_TEMP_BUDGET_MB` | Preview frames kept per node, in MB (default 4096) |
| `IMAGE_VIEWER_TEMP_MAX_RUNS` | Renders kept per node (default 20) |

## Temp files

What a Send node shows is written to ComfyUI's temp folder as `ImageViewer_*` files. Each node keeps its newest renders within the two limits above and deletes older ones. The trash button in the lower bar deletes them all and clears the History.

## Log Monitor

Anything the viewer installs or downloads opens the Log Monitor, a small window that shows the output as it happens: the rig tools' installer (pip, git and the model downloads it runs; **Rig ▸ Install AI rigging / motion models…**), the model files Paint and Comp AI nodes fetch, and SAM 3D Body's weights. One window serves all of them. It follows the newest line until you scroll up, can copy the log or the log file's path, and its Stop button ends the install. Closing the window leaves the install running; **Animate ▸ Log Monitor…** brings it back, with a list of the earlier ones since ComfyUI started.

Auto-rigging (UniRig or SkinTokens) and AI motion runs open it too, with everything the model prints, and the same lines go to ComfyUI's own log, starting with `[UniRig]`, `[SkinTokens]` or `[Kimodo]`. A failed run keeps its whole log in `rig_logs` in the viewer's user folder (`~/.comfyui_image_viewer/rig_logs`); the error names that file.

A model a node pack downloads by itself on its first run is not in it: that shows in ComfyUI's console.

For scripts: `GET /imageviewer/install_log` lists the logs, `GET /imageviewer/install_log?id=<job>&since=<n>` returns the lines from `n` on, and `POST /imageviewer/install_log {"id", "cancel": true}` stops one. The id is the job id the install or download route answered.

## Python packages

`requirements.txt` installs Pillow, numpy, usd-core and trimesh. Optional:

- `imageio-ffmpeg` for saving videos and previz renders (VideoHelperSuite installs it),
- OpenImageIO for EXR, TIFF and DPX settings,
- PyOpenColorIO for the input colourspace menu (without it: sRGB and Linear only).

## For scripts and agents

- `POST /imageviewer/push` shows files in the viewer: `{paths, group, label, focus, play, panel}`. A path can be a file, a folder, an image sequence (`f_%04d.png`) or an `.otio`. `panel: "edit"` opens the cut beside the first film, `panel: "paint"` opens the picture in Paint.
- `POST /imageviewer/deps` with `{"path": <file>}` (or `filename` / `subfolder` / `type`, and `scan`) returns the Dependencies graph, read in ComfyUI.
- `POST /imageviewer/previz_shot` opens and renders a previz shot; poll `GET /imageviewer/previz_shot?id=`.
- `GET /imageviewer/health` answers 200 when the viewer is running.
- In the page, `window.imageViewerApi.viewerState()` says what is on screen, and `.annotations()` the marks on it.

Every route that takes a path obeys the folder rules above. Routes that change something are POST only. No route starts a process.

## Design notes

- [Motion graphics: format and renderer](dev/motion-graphics-design.md)
- [Dataset: files and routes](dev/lora-dataset-design.md)

## Cars and motion paths in the 3D viewer

Select an imported Y-up car and open **Rig → Car auto-rig…**. Choose its forward axis first. The viewer suggests parts named wheel, tire or tyre by their position. Check all four assignments from the driver’s perspective, choosing the whole moving assembly for each wheel. A fused mesh needs to be split before import. Use the same dialog to remove the rig.

Select the car or another object and choose **Rig → Motion path…** on the base animation layer. Enter one XYZ point per line in the parent’s coordinates. Green marks the start in the XZ preview. Choose a frame range and optionally a forward axis for yaw. **Bake path** writes editable keys at each frame, replacing position and, if enabled, rotation in that range. Undo restores the previous keys.

Wheel roll follows signed travel between base position keys. Front steering estimates curvature from yaw keys. For best results use uniform scale and bake the path with the car’s forward axis. Motion inherited from a parent or constraint does not drive the wheels.

### Follow an animated locator

In **Rig → Car auto-rig…**, choose a **Follow target** under the same parent as the car, or create one from the car’s base position keys. **Apply rig** starts live follow. Use **Rig → Motion path…** on the locator or the live car to animate the target. The original car keys remain available by choosing **Car keys** again.

- **Follow stiffness** controls how quickly the car closes the gap. Increase **Drift** to carry more sideways momentum through turns.
- **Suspension stiffness** sets the overall response to height changes, cornering and acceleration. Expand **Steering and axle settings** to adjust steering response, front and rear stiffness and damping. Axle stiffness at 50% uses the overall setting.
- **Record take** captures the simulation for the entire scene. The rig holds one take. Re-recording replaces it. **Apply rig** discards the take and returns to the selected live input. Both changes support undo.

The solver uses the locator’s animated position in parent space. It derives heading from the path. With terrain contact off, locator Y supplies road height. The solver does not simulate collisions or follow post-animation constraints. Use uniform scale and leave room after the last target key for the car to settle.

### Terrain contact

Open **Rig → Car auto-rig… → Terrain contact**. Choose **Auto** for the highest visible walkable terrain beneath each wheel, or pick a specific Terrain item to use it even when hidden or marked non-walkable. New rigs default to Auto when the scene contains terrain. Existing rigs keep contact off until enabled.

Each wheel samples the rendered terrain triangles at its hub's XZ coordinates. The chassis follows the axle and side slopes, with suspension motion layered on top. Procedural terrain, imported heightmaps, sculpt strokes and erosion previews share the same grid. Contact updates during playback and while editing terrain. It applies to car keys, live follow and recorded takes. Changing the terrain changes the displayed ride even on a recorded take. Only the driving simulation is recorded.

At an edge, wheels beyond the terrain use the average vertical shift of the remaining wheels. Once all wheels leave the terrain, the car returns to its animated height. This is a vertical contact approximation for Y-up cars with uniform scale. It does not test the full tire, underbody, arbitrary meshes or obstacles for collisions.
