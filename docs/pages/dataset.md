# Dataset

[Home](../index.md)

Reviews a LoRA training set prepared by an agent and then monitors the training run. It also holds **picture sets**: the photos or film frames a Gaussian splat is trained from in the 3D space. The panel reads and writes the dataset files directly, so agentY does not need to be running to open it.

## Opening

- **ComfyUI ▸ Dataset** in the lower bar: the open dataset, otherwise a list of datasets.
- Double-click a dataset's `manifest.json` in the file browser, or have agentY open it.

Each dataset has two pages, **Dataset** and **Training**.

## Review

- Edit the caption under each thumbnail; include, remove or restore images.
- **Find and replace** across all captions, and set the **trigger word**.
- Drag a **crop box** on a thumbnail; double-click removes it.
- Finish with **Approve & train**, **Ask the agent** (with a note) or **Cancel**. agentY receives the decision as your next message.

Any change that affects the training data withdraws an earlier approval.

## Picture sets (Gaussian splats)

A picture set is a dataset of photos of a place or an object, for **World ▸ Train Gaussian splat…** in the 3D space.

- **New picture set…** makes an empty one; give it a name.
- **Add pictures…** and **Add a folder…** add files the viewer can read; **From this computer…** in that dialog uploads them. History thumbnails, file browser rows and desktop files can be dropped onto the page.
- A film adds frames taken evenly from it (150 at most). A slow walk round the subject works well.
- Remove blurry pictures and ones where something moved. Pictures are used whole: there are no captions or crops, and no review.
- **Train Gaussian splat…** opens the 3D space's dialog with this set picked.

What makes a good set: 40-200 pictures that overlap (each shares most of what it sees with the next), taken all round, with texture in view. Glass, mirrors and plain white walls come out poorly.

## Training

The Training page shows progress, the loss curve, sample images and the event log. **Stop** ends the run. A notification appears when a run finishes or fails.

Files and routes: [dev/lora-dataset-design.md](dev/lora-dataset-design.md).
