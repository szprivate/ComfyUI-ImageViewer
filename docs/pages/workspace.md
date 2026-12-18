# Panels & workspace

[Home](../index.md)

## The viewer window

- **Image Viewer** in ComfyUI's top bar shows or hides the viewer.
- **Floating**: drag the tab bar to move it, the edges to resize.
- **Docked** (<kbd>Shift</kbd>+<kbd>D</kbd>): attached to the left, right or bottom of the ComfyUI page; the canvas shrinks to make room.
- **Undocked**: opens in a separate browser window or tab, e.g. for a second monitor. All hotkeys work there.

## Panels

Panels and the picture share the viewer's area, split side by side and one above the other as you like.

- Drag a panel by its title bar onto any edge of another panel, of the picture or of the whole area: that place splits in two, the panel on the side you dropped it. Drop it onto the middle of a panel to stack both as tabs.
- Drag the gap between two places to share the room differently.
- The button left of the panel name switches what that slot shows.
- The buttons next to **✕** collapse the panel to its title bar or maximise it over the viewer. A collapsed panel keeps its width, also when every panel of a pane is collapsed.
- **+** in a title bar adds a panel underneath: pick one from the menu and that place splits in two. Most panels can be open more than once (see below); picking one of those that is already open opens **another one of it**, with content of its own. The others move there. The main view has a **+** too.
- **Panels come in instances.** History, Files, Parameters, the 3D panels and the comp Node Graph can be open as many times as you like: each instance keeps its own state — a folder of its own in Files, a pan and zoom of its own in an editor. A Parameters instance shows what the space shows (the selected item's channels in 3D, the comp's node properties in Comp, ComfyUI's node parameters in the Viewer), and its padlock pins it to the selection it had when locked. The Node Graph's instances are views of the **same** network: a move or a selection made in one shows in all, and each has the graph's own menus and button bar. The Edit, Paint and Motion panels, the comp's Layers and Curve Editor, and the agentY chat stay single. An instance's **✕** closes it for good; the first panel of a kind keeps its place, put away. Instances are saved with the layout, each space's, and come back with it.
- Every space (Viewer, 3D, Comp, Edit, Paint, Motion, Farm) keeps a layout of its own: arrange the panels for 3D work once and they come back with every 3D tab. **Reset this space's panels** in the **layout** menu puts the space that is up back to how it shipped. The **Open …** item at the top of each space's menu brings up its own arrangement.
- **The main view is a panel too.** Its title bar names the tab it shows; the switch button at its left picks another open tab, or trades places with a panel. Drag the bar to put the picture beside a panel, above or below it, or along an edge of the whole area; drop it on the middle of a panel to swap the two. The button at its right fills the viewer with it. Each space keeps where its main view is.
- The **layout** menu saves the current arrangement, every space's, under a name and can set it as default.

The lower bar holds the transport and one menu per area: **ComfyUI** (Open Viewer…, History, Parameters, Agent code, Dataset, agentY), **3D**, **Motion**, **Paint**, **Comp** and **Timeline**.

## File browser

<img src="../images/file-browser.png" alt="The file browser on a project folder with a preview" width="300" align="right">

Opened with the folder button in the lower bar.

- **Filter** accepts wildcards (`*.exr`, `hero_??.png`) and persists while you change folders; **Kind** limits the list to images, video, audio, 3D and so on.
- Double-click opens a file. Rows can be dragged onto the picture, the canvas (creates a loader node), a cut or the agentY chat.
- Numbered images are folded into one sequence.

Accessible folders are ComfyUI's input, output and temp folders plus those added under **Settings ▸ ComfyUI Image Viewer ▸ Folders** (see [Reference](reference.md#folders)).

## Open, Save as and Export dialogs

Every dialog that opens, saves or exports a file has the same folder browser at the top: **Go to…** (where files of that kind are kept, and every folder the viewer may open), the folder above, the path (type or paste one and press Enter) and, when saving, **New folder**.

- **Save as…** (a comp, a picture in layers, a cut) saves into the folder shown. Files already there are listed dimmed; a click takes the name. A name that is taken asks before it overwrites.
- In 3D renders and playblasts, **Save in** offers **Shot context** and **Select folder**. **Shot context** uses the AYON or agentY shot folder, falling back to the viewer’s folder when no shot is set. In export dialogs, opening another folder clears **Shot context**. The viewer remembers your choice for that export type and saves the next version in either location.
- **Open** and **Add** dialogs that take pictures, films or sound also have **From this computer…**: the system's own file dialog. The files are copied into ComfyUI's input folder (`input/edits`) and used from there.

Folders can only be picked inside ComfyUI's input, output and temp folders and the folders added under **Settings ▸ ComfyUI Image Viewer ▸ Folders**.

## Parameters

Shows the widgets of the node selected on the canvas; the padlock pins it to one node. While a drawing tool is active it shows the tool's options instead, on a 3D tab the selected item's channels, and on a Comp tab the selected comp nodes. Each parameter row has a small padlock of its own (shown on hover): a locked parameter keeps its value. Its field and its widget on the canvas are greyed out, edits made with several nodes selected pass it by, and it cannot be keyed. The lock is saved with the workflow.

## Settings

**Settings ▸ ComfyUI Image Viewer** is one page of foldable sections: the allowed folders and the defaults for playback, compare, History, annotation, 3D and docking, each with its explanation under it. A field at the top finds a setting by name; **Show advanced settings** adds the rarely needed ones (every single colour, the docked sizes, experimental switches). A dot and ↺ beside a value mark a change from the default and put it back. Settings are stored per OS user (`~/.comfyui_image_viewer/settings.json`), so they carry over between ComfyUI installs. **Colours** offers presets (by default the viewer follows ComfyUI's palette); the individual colours are among the advanced settings. Hotkeys are under **Settings ▸ Keybinding** ([Hotkeys](hotkeys.md)).
