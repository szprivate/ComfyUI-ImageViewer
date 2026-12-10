# History

[Home](../index.md)

<img src="../images/history.png" alt="The History panel with three groups" width="220" align="right">

The History panel (**ComfyUI ▸ History** in the lower bar) collects every render from every tab: 100 items by default, up to 500 (set at the bottom of the panel). It is kept across page reloads and ComfyUI restarts. Clicking a thumbnail shows it in the tab it was created in.

### Where the History is saved

The History, its groups and their order (with the open tabs and the panel layout) are saved in two places: in the browser, and as a file in ComfyUI's user folder, `user/<user>/imageviewer/viewer_state.json` (`default` unless ComfyUI runs with several users). At start the viewer takes whichever copy is newer. The file is what brings the History back when ComfyUI comes up on another address or port, or in another browser; a launcher that gives each project its own user folder (`--user-directory`) gets a History per project. The file is written about once a second while you work, atomically, and the copy before it is kept as `viewer_state.prev.json`. A History saved only in the browser by an older version is copied into the file the first time the viewer starts.

## Groups

Thumbnails are sorted into groups. The group comes from the `group` input of the Send node that produced the render, or from the agentY stage that saved it. The most recently used group is on top; inside a group the newest item comes first.

| Action | Input |
|---|---|
| Collapse a group | Click its heading |
| Reorder groups | Drag a heading up or down |
| Move thumbnails to a group | Drag them onto the heading, or right-click ▸ **Move to group** |
| Rename a group | ✎ on the heading, or right-click it; an existing name merges both groups |

## Navigation

| Action | Input |
|---|---|
| Newer / older | <kbd>↑</kbd> / <kbd>↓</kbd> |
| Multi-select | <kbd>Ctrl</kbd>+click, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+click for a range |
| Compare | <kbd>Shift</kbd>+click two items, or select several and press <kbd>C</kbd> ([Comparing](viewer.md#comparing)) |
| Remove from History | <kbd>Shift</kbd>+<kbd>Delete</kbd> or right-click ▸ **Remove**; the file on disk is kept |
| Clear | Trash button in the lower bar |

## Thumbnail actions

- **Drag onto the canvas** to create a loader node (one per selected item), or onto an existing loader to replace its file.
- **Drag into a cut, a Paint canvas, a 3D scene** or the agentY chat.
- **Right-click**: copy path, remove, move to group, **Convert Footage** for films (alpha matte, SDR to HDR, reframe, upscale), **Destutter…** for films (finds stalled or repeated frames and rebuilds only those; Find lists them (a click on one moves the playhead there), Rebuild puts the mended film beside the original - same frame count and sound, written to `output/destutter/`; see [Destutter](nodes.md#destutter)), **Show dependencies** ([Dependencies](dependencies.md)), **Load workflow**, **Edit in Paint** / **Edit in Motion**, and with agentY the tags and approvals ([Working with agentY](agentY.md)).

Items whose file has been deleted are removed once the server has confirmed it twice. Duplicate renders are kept once.
