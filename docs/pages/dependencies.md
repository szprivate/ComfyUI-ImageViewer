# Dependencies

[Home](../index.md)

Shows a file's provenance as a graph: inputs above, files derived from it below. Open it with right-click on a History thumbnail ▸ **Show dependencies**.

![The Dependencies tab of a lookdev frame, with prompts and the renders made from it](../images/dependencies-tab.jpg)

The Send To Image Viewer node and agentY record the inputs of every file they write. Paint and Comp do too: a Paint save or export (.ora, .psd, flattened pictures) lists the opened picture, every placed picture and generated layer, and the .ora it came from; a Comp Write, a Comp render and a saved comp list the Reads, SceneFiles and DeepReads up their wires, plus the comp file. A rendered sequence records every frame, but only its first frame shows up under each input, so a long render does not crowd out an input's list. For files from other save nodes that embed the workflow (Save Image, Save Video, VHS Video Combine), the graph is reconstructed the first time the file is opened. Everything runs inside ComfyUI; agentY is not required.

- Each node is a file. Stills have a green frame, videos a blue one; the caption names the model used (hover for the full list). Files without an embedded graph show what their C2PA manifest or download metadata reports.
- Prompts are shown above the files they produced, with a **Copy** button. A file built from an older version of its input is flagged **out of date**.

| Action | Input |
|---|---|
| Open / centre a file | Click / double-click |
| Create a loader node on the canvas | Right-click ▸ **Drop into canvas** |
| Load the workflow that produced it | Right-click ▸ **Open its workflow** |
| Select several | Drag a box; <kbd>Ctrl</kbd>+click toggles |
| Pan / fit | Middle drag or <kbd>Space</kbd>+drag / <kbd>F</kbd> |
| Pick up files written before recording started | **Look in folder** |

The records are small JSON files in an `agent_metadata` folder next to the media; agentY reads the same files.
