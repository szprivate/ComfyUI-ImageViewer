// imageViewer_mixinDnD.js
// Two drag-and-drop bridges:
//   1. Explorer → viewer:  drop OS files (images/videos) onto the viewport to
//      open them in a new tab. Files are shown straight from blob: URLs (no
//      upload, no on-disk path needed), so these tabs are ephemeral — they are
//      excluded from persisted state and their object URLs are revoked on close.
//      The viewport also takes the viewer's own drag payload, so a row of the
//      file browser (or a history thumbnail) dropped on the picture opens there
//      — those name real files on disk and make ordinary, persisted tabs.
//   2. History → ComfyUI graph:  drag a history thumbnail onto the node graph to
//      create a path-based loader that references the ORIGINAL file on disk (no
//      upload / no duplicate copy):
//        • image           → VHS "Load Image (Path)"  (VHS_LoadImagePath),  `image`
//        • image sequence  → VHS "Load Images (Path)" (VHS_LoadImagesPath), `directory`
//        • video           → VHS "Load Video (Path)"  (VHS_LoadVideoPath),  `video`
//      Items with no on-disk path (dropped-from-Explorer blobs, or filename-only
//      frames), or when VHS isn't installed, fall back to a native upload loader:
//      image → LoadImage, video → LoadVideo (both copy the file into /input).
//      Dropping ONTO an existing loader node (VHS or native Load Image/Video)
//      replaces that node's media in place instead of adding a new node — the
//      node's wiring and position are kept, only the referenced file changes.
//      Dragging a thumbnail that is part of a history multi-selection carries the
//      whole selection, one loader per snapshot, cascaded from the drop point. A
//      batch never replaces a node in place: a loader holds one file, so there is
//      nothing to say which of them should win.
//   3. Timeline → ComfyUI graph:  shift-drag off the timeline to take just the
//      frame on screen. A frame of an image sequence is already a file and is
//      referenced as it lies; a frame inside an mp4/mov is extracted to a PNG
//      (server-side, /imageviewer/extract_frame) — beside the clip when that is in
//      ComfyUI's input/output/temp, in output/extracted_frames otherwise — and
//      that file is what the loader points at. Either way the drop lands as a single-image loader
//      through the same route as 2, replacement onto an existing node included.
import { api } from "../../scripts/api.js";
import { app } from "../../scripts/app.js";
import { canvasContext, notice } from "./imageViewer_exportUI.js";
import { droppedVideoTiming } from "./imageViewer_videoTiming.js";
import { AUDIO_RE, isAudioFrame } from "./imageViewer_audio.js";

// What went wrong, as a toast: a failed drop must not stop the page for it.
const say = (text) => notice("error", "ComfyUI Image Viewer", String(text).replace(/^ComfyUI Image Viewer \u2013 /, ""));

const _IMG_RE = /\.(png|jpe?g|webp|gif|bmp|avif|tiff?|svg|ico)$/i;
const _VID_RE = /\.(mp4|m4v|mov|webm|mkv|ogv|avi)$/i;
const _MODEL_RE = /\.(glb|gltf|fbx|obj|stl|ply|usda|usdc|usdz|usd|abc|spz|splat|ksplat|sog)$/i;

// How far each node of a multi-item drop is stepped from the last, so a
// batch lands as a readable cascade instead of one unreachable pile.
const DROP_CASCADE = 28;

// Viewer panels that drop onto the graph, oldest first, and whether the
// page-wide listeners are in (see setupGraphDropTarget).
const graphDropPanels = [];
let graphDropListening = false;

export const DnDMixin = {

    // ── 1. Explorer → viewer ─────────────────────────────────────────────────

    setupExplorerDrop() {
        const vp = this.viewport;
        if (!vp || this._explorerDropBound) return;
        this._explorerDropBound = true;
        this._dropSeq = 0;

        const hasFiles = (e) => {
            try { return Array.from(e.dataTransfer?.types || []).includes("Files"); }
            catch (_) { return false; }
        };
        const wanted = (e) => hasFiles(e) || this._dragHasHistoryPayload(e);
        const hint = (on) => { try { vp.classList.toggle("imageviewer-drop-hover", on); } catch (_) {} };

        vp.addEventListener("dragenter", (e) => {
            if (!wanted(e)) return;
            e.preventDefault(); e.stopPropagation(); hint(true);
        });
        vp.addEventListener("dragover", (e) => {
            if (!wanted(e)) return;
            e.preventDefault(); e.stopPropagation();
            try { e.dataTransfer.dropEffect = "copy"; } catch (_) {}
            hint(true);
        });
        vp.addEventListener("dragleave", (e) => {
            // Only clear when the pointer actually leaves the viewport, not when
            // it crosses onto a child element inside it.
            if (!e.relatedTarget || !vp.contains(e.relatedTarget)) hint(false);
        });
        vp.addEventListener("drop", (e) => {
            if (!wanted(e)) return;
            e.preventDefault(); e.stopPropagation(); hint(false);

            if (hasFiles(e)) {
                const files = Array.from(e.dataTransfer.files || []);
                // A cut (.otio) is opened as a cut, never filed as a picture.
                if (this.editTlDropHasCut && this.editTlDropHasCut(files)) {
                    this.editTlOpenDropped(files);
                    const rest = files.filter((f) => !/\.otio$/i.test(f.name || ""));
                    if (rest.length) this._addDroppedFiles(rest);
                    return;
                }
                // Dropped onto a cut that is playing, they are clips for it (copied into input/edits).
                if (files.length && this.isEditTab && this.isEditTab() && this._editTlAdd) {
                    this._editTlAdd(this._editTlOsItems(files), null);
                    return;
                }
                if (files.length) this._addDroppedFiles(files);
                return;
            }
            let payload = null;
            try { payload = JSON.parse(e.dataTransfer.getData("application/x-imageviewer-history")); } catch (_) {}
            if (!payload) return;
            const items = Array.isArray(payload.items) ? payload.items : [payload];
            // Dropped onto a cut that is playing, they are clips for it.
            if (this.isEditTab && this.isEditTab() && this._editTlAdd) { this._editTlAdd(items, null); return; }
            // Dropped onto the 3D space, it goes INTO the scene instead of
            // replacing what the tab shows: models, splats and 3D files are
            // imported, pictures and films become image planes.
            if (this.isPrevizTab && this.isPrevizTab() && this.previzAddDropped) {
                this.previzAddDropped(items);
                return;
            }
            this._openDragItemsInViewer(items);
        });
    },

    /** Open a dropped viewer payload (file-browser rows, history thumbnails).
     *
     * Anything naming a file on disk is re-read through /imageviewer/browse_frames so
     * a clip arrives with its fps, frame count and poster rather than the
     * viewer inferring them from the extension. Blob-backed items came from an
     * Explorer drop and already carry everything they will ever have.
     */
    async _openDragItemsInViewer(items) {
        if (!Array.isArray(items) || items.length === 0) return;

        const frames = [];
        const paths  = [];
        const slots  = [];

        for (const it of items) {
            if (!it) continue;
            if (it.path) { slots.push(frames.length); frames.push(null); paths.push(it.path); continue; }
            if (it.url) {
                const f = { url: it.url, name: it.filename || "file",
                            filename: it.filename || null, external: true, dropped: true };
                if (it.kind === "video") { f.kind = "video"; f.fps = it.fps || this.fps || 24; f.frames = it.frames; }
                if (it.kind === "audio") { f.kind = "audio"; f.fps = this.fps || 24; }
                if (it.kind === "model") { f.kind = "model"; f.format = it.format || null; }
                frames.push(f);
                continue;
            }
            if (it.filename) {
                frames.push({ filename: it.filename, name: it.filename,
                              subfolder: it.subfolder || "", type: it.type || "output" });
            }
        }

        if (paths.length > 0) {
            const resolved = await this._browserFramesFor(paths);
            slots.forEach((slot, i) => {
                frames[slot] = resolved[i] || {
                    path: paths[i], external: true,
                    name: String(paths[i]).split(/[\\/]/).pop() || "file",
                };
            });
        }

        const usable = frames.filter(Boolean);
        if (usable.length === 0) return;

        const first = paths[0] || "";
        const label = first
            ? (this._dirname(first).split(/[\\/]/).pop() || "files")
            : (usable.length === 1 ? (usable[0].name || "file") : "files");
        this.openExternalFramesInViewer(usable, label);
    },

    _frameForDroppedFile(file, isVideo, isAudio) {
        const url = URL.createObjectURL(file);
        (this._droppedObjectUrls || (this._droppedObjectUrls = [])).push(url);
        // A unique, stable filename keys the frame (used as the video-mode key so
        // scrubbing doesn't reload, and so two same-named clips don't collide).
        const frame = {
            url,
            name: file.name,
            filename: `drop${++this._dropSeq}_${file.name}`,
            external: true,
            dropped: true,
        };
        if (isAudio) {
            frame.kind = "audio"; frame.fps = this.fps || 24;
        } else if (isVideo) {
            frame.kind = "video"; frame.fps = this.fps || 24;
        } else {
            // Images show their name in the path bar; videos key off `filename`
            // instead (see _enterVideoMode) so leave `path` unset for them.
            frame.path = file.name;
        }
        return frame;
    },

    async _addDroppedFiles(files) {
        const images = [], videos = [], models = [], sounds = [];
        for (const f of files) {
            const isModel = _MODEL_RE.test(f.name);
            // By name first: an .ogg or .webm says audio/ or video/ by its type
            // whichever it holds, and the name is what the user chose to call it.
            const isSound = !isModel && (AUDIO_RE.test(f.name)
                || (f.type && f.type.startsWith("audio/") && !_VID_RE.test(f.name)));
            const isVid = !isModel && !isSound && ((f.type && f.type.startsWith("video/")) || _VID_RE.test(f.name));
            const isImg = !isModel && ((f.type && f.type.startsWith("image/")) || _IMG_RE.test(f.name));
            if (isModel) models.push(f);
            else if (isSound) sounds.push(f);
            else if (isVid) videos.push(f);
            else if (isImg) images.push(f);
        }
        if (!images.length && !videos.length && !models.length && !sounds.length) return;

        // Into the one Viewer tab: each dropped image a snapshot of the
        // History (the first on top and shown), each video and model one too.
        const snaps = images.map((f) => [this._frameForDroppedFile(f, false)]);
        const timings = videos.length ? await Promise.all(videos.map(droppedVideoTiming)) : [];
        for (const [index, f] of videos.entries()) {
            const frame = this._frameForDroppedFile(f, true);
            Object.assign(frame, timings[index]);
            snaps.push([frame]);
            // <img> can't render a video file — extract a poster frame for the strip.
            this._generateDroppedVideoPoster(frame);
        }
        // A sound plays like a clip, its waveform where the picture would be.
        for (const f of sounds) snaps.push([this._frameForDroppedFile(f, false, true)]);
        // Files a .gltf or .obj refers to can't be reached from a dropped
        // file, so those show without them.
        for (const f of models) {
            const frame = this._frameForDroppedFile(f, false);
            delete frame.path;
            frame.kind = "model";
            frame.format = _MODEL_RE.exec(f.name)[1].toLowerCase();
            snaps.push([frame]);
        }
        this.showInViewerTab(snaps, { dedupe: false });
    },

    // Grab a poster frame from a dropped video (blob: URL, same-origin so the
    // canvas isn't tainted) and stash it on the frame as an inline data: URL so
    // the history strip's <img> has something to show.
    _generateDroppedVideoPoster(frame) {
        if (!frame || !frame.url) return;
        let done = false;
        const v = document.createElement("video");
        v.muted = true; v.preload = "auto"; v.crossOrigin = "anonymous";
        const cleanup = () => { try { v.removeAttribute("src"); v.load(); } catch (_) {} };
        const draw = () => {
            if (done) return; done = true;
            try {
                const w = v.videoWidth || 160, h = v.videoHeight || 90;
                const c = document.createElement("canvas");
                c.width = w; c.height = h;
                c.getContext("2d").drawImage(v, 0, 0, w, h);
                frame.thumb = c.toDataURL("image/jpeg", 0.6);
                this._historyPanelSig = null;
                if (this.renderHistoryPanel) this.renderHistoryPanel();
            } catch (_) {}
            cleanup();
        };
        v.addEventListener("loadedmetadata", () => {
            try { v.currentTime = Math.min(0.1, (v.duration || 1) / 2); } catch (_) { draw(); }
        }, { once: true });
        v.addEventListener("seeked", draw, { once: true });
        v.addEventListener("error", () => { done = true; cleanup(); }, { once: true });
        try { v.src = frame.url; } catch (_) {}
    },

    // Revoke a dropped tab's object URLs when it is closed (called from closeTab).
    _revokeDroppedTab(key) {
        try {
            const seen = new Set();
            const scan = (arr) => (arr || []).forEach((fr) => {
                if (fr && fr.dropped && fr.url && !seen.has(fr.url)) { seen.add(fr.url); URL.revokeObjectURL(fr.url); }
            });
            scan(this.allTabs[key]);
            // The history keeps no dropped file once its tab is gone: its URLs die here.
            const stack = this.historyStack ? this.historyStack() : [];
            const mine = [];
            stack.forEach((s, i) => {
                if ((s || [])[0] && s[0].fromTab === key && s.some((fr) => fr && fr.dropped)) mine.push(i);
            });
            mine.forEach((i) => scan(stack[i]));
            if (mine.length && this.removeHistoryItems) this.removeHistoryItems(this.historyKey(), mine);
        } catch (_) {}
    },

    // ── 2. History → ComfyUI graph ───────────────────────────────────────────

    // Make a history-strip thumbnail a drag source for the node graph. `snapshot`
    // is the full frame array behind the thumbnail — a length>1 image snapshot is
    // an image sequence and maps to a directory-based sequence loader.
    _makeHistoryThumbDraggable(thumb, imgObj, snapshot, key, idx) {
        if (!thumb || !imgObj) return;
        thumb.draggable = true;
        const img = thumb.querySelector("img");
        if (img) img.draggable = false;   // let the container own the drag, not the <img>
        thumb.addEventListener("dragstart", (e) => {
            // Dragging a thumb that is part of a multi-selection takes the whole
            // selection in one go; dragging any other thumb takes just that one
            // and leaves the selection where it was.
            // `idx` may be a function: a kept strip tile reads its place when dragged.
            const picked = this.isHistoryItemSelected?.(key, typeof idx === "function" ? idx() : idx)
                ? this.selectedHistorySnapshots(key)
                : [{ imgObj, snapshot }];
            const items = picked
                .map((p) => this._historyDragItem(p.imgObj, p.snapshot))
                .filter(Boolean);
            if (items.length === 0) return;
            try {
                e.dataTransfer.setData("application/x-imageviewer-history", JSON.stringify({ items }));
                // Copy onto the graph, timeline and panels; move onto a History
                // group's heading. With "copy" alone the browser refused the
                // heading's "move" and never fired its drop.
                e.dataTransfer.effectAllowed = "copyMove";
                if (img && e.dataTransfer.setDragImage) e.dataTransfer.setDragImage(img, 20, 20);
            } catch (_) {}
        });
    },

    /** One history frame, flattened into what the graph-drop side needs. */
    _historyDragItem(imgObj, snapshot) {
        if (!imgObj) return null;
        const seq = this._sequenceDirForSnapshot(snapshot, imgObj);
        return {
            path:      imgObj.path || null,
            url:       imgObj.url || null,
            filename:  imgObj.filename || imgObj.name || null,
            subfolder: imgObj.subfolder || "",
            type:      imgObj.type || null,
            external:  !!imgObj.external,
            dropped:   !!imgObj.dropped,
            kind:      this._frameIsModel(imgObj) ? "model"
                     : isAudioFrame(imgObj) ? "audio"
                     : imgObj.kind || (this._frameIsVideo(imgObj) ? "video" : "image"),
            fps:       imgObj.fps,
            frames:    imgObj.frames,
            format:    imgObj.format || null,
            thumb:     imgObj.thumb || null,
            isSequence: !!(seq && seq.dir),
            seqDir:     seq ? seq.dir : null,
            seqCount:   seq ? seq.count : 0,
        };
    },

    // A history snapshot with >1 image frame is an image sequence. If every frame
    // is a real on-disk image living in ONE directory, return {dir, count} so the
    // drop can create a directory-based sequence loader. Videos, single images,
    // dropped blobs, or frames spanning multiple folders → null (not a sequence).
    _sequenceDirForSnapshot(snapshot, imgObj) {
        if (!Array.isArray(snapshot) || snapshot.length < 2) return null;
        if (imgObj && (imgObj.kind === "video" || this._frameIsVideo(imgObj))) return null;
        let dir = null;
        for (const fr of snapshot) {
            if (!fr || fr.dropped || fr.kind === "video" || this._frameIsVideo(fr)) return null;
            const p = fr.path || "";
            if (!/^([a-zA-Z]:[\\/]|[\\/]{2}|[\\/])/.test(p)) return null;   // need a real abs path
            const d = this._dirname(p);
            if (dir === null) dir = d;
            else if (d !== dir) return null;   // frames span folders — not one sequence dir
        }
        return dir ? { dir, count: snapshot.length } : null;
    },

    // Directory portion of a path, preserving the original separator style.
    _dirname(p) {
        const s = String(p || "");
        const i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
        return i >= 0 ? s.slice(0, i) : s;
    },

    _dragHasHistoryPayload(e) {
        try { return Array.from(e.dataTransfer?.types || []).includes("application/x-imageviewer-history"); }
        catch (_) { return false; }
    },

    // ── 3. Timeline → ComfyUI graph (the frame on screen) ────────────────────

    /** Make the timeline a drag source for the frame currently displayed.
     *
     * Armed only while Shift is held over it. A draggable element swallows the
     * press that would otherwise start a drag on its children, so arming it
     * unconditionally would cost the scrub — and Ctrl-drag range select with it.
     */
    setupTimelineFrameDrag() {
        const box = this.shadowRoot.getElementById("timeline-container");
        if (!box || this._timelineDragBound) return;
        this._timelineDragBound = true;

        const arm = (on) => {
            // Cheap on purpose — this runs on every mousemove over the timeline.
            // Whether the frame can actually be carried is settled at dragstart.
            on = !!(on && (this._baseFrames() || []).length);
            if (!!this._timelineDragArmed === on) return;
            this._timelineDragArmed = on;
            box.draggable = on;
            box.classList.toggle("imageviewer-frame-drag", on);
            // The range input handles its own pointer events, so it has to stand
            // aside for the container to receive the press that begins the drag.
            if (this.timeline) this.timeline.style.pointerEvents = on ? "none" : "";
        };

        box.addEventListener("mousemove",  (e) => { this._overTimeline = true;  arm(e.shiftKey); });
        box.addEventListener("mouseenter", (e) => { this._overTimeline = true;  arm(e.shiftKey); });
        box.addEventListener("mouseleave", ()  => { this._overTimeline = false; arm(false); });

        // Shift pressed or let go with the cursor already parked on the timeline,
        // which no mouse event would report.
        const win = this.container.ownerDocument.defaultView || window;
        win.addEventListener("keydown", (e) => { if (e.key === "Shift" && this._overTimeline) arm(true); });
        win.addEventListener("keyup",   (e) => { if (e.key === "Shift") arm(false); });

        // WebKit can lose a native range-input drag before dragstart. In the
        // graph window use pointer coordinates directly. Detached windows still
        // need native drag-and-drop to cross the window boundary.
        box.addEventListener("pointerdown", (e) => {
            if (box.ownerDocument.defaultView !== window || !e.shiftKey || e.button !== 0 ||
                e.ctrlKey || e.metaKey || this.dockSpace() !== "viewer" || this._gridOn) return;
            const item = this._currentFrameDragItem();
            if (!item || item.kind === "model" || item.kind === "audio") return;
            e.preventDefault();
            e.stopPropagation();
            box.draggable = false;
            const badge = win.document.createElement("div");
            badge.textContent = "Frame " + (item.extractFrame ?? this.currentFrame);
            badge.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;background:#222;color:white;padding:4px 8px;border-radius:4px";
            const move = (ev) => {
                badge.style.left = (ev.clientX + 12) + "px";
                badge.style.top = (ev.clientY + 12) + "px";
            };
            move(e);
            win.document.body.append(badge);
            win.addEventListener("pointermove", move, true);
            const escape = (ev) => { if (ev.key === "Escape") cancel(); };
            const cancel = () => {
                win.removeEventListener("keydown", escape, true);
                badge.remove();
                win.removeEventListener("pointermove", move, true);
                win.removeEventListener("pointerup", up, true);
                win.removeEventListener("pointercancel", cancel, true);
                win.removeEventListener("blur", cancel);
                arm(false);
            };
            const up = (ev) => {
                if (ev.pointerId !== e.pointerId) return;
                cancel();
                const target = win.document.elementFromPoint(ev.clientX, ev.clientY);
                if (this._isGraphDropTarget(target)) {
                    this._dropHistoryOntoGraph([item], { target, clientX: ev.clientX, clientY: ev.clientY });
                }
            };
            win.addEventListener("keydown", escape, true);
            win.addEventListener("pointerup", up, true);
            win.addEventListener("pointercancel", cancel, true);
            win.addEventListener("blur", cancel);
        }, true);

        box.addEventListener("dragstart", (e) => {
            const item = this._currentFrameDragItem();
            if (!item) { e.preventDefault(); return; }
            try {
                e.dataTransfer.setData("application/x-imageviewer-history", JSON.stringify({ items: [item] }));
                e.dataTransfer.effectAllowed = "copy";
                const el = this._videoMode ? this.videoBase : this.imgBase;
                if (el && e.dataTransfer.setDragImage) e.dataTransfer.setDragImage(el, 20, 20);
            } catch (_) {}
        });
        // The drag ends wherever it ends; Shift may well be up by then.
        box.addEventListener("dragend", () => arm(false));
    },

    /** The frame on screen, as a graph-drop payload, or null when there is none.
     *
     * A frame of an image sequence is a file already, so it is referenced where
     * it lies. A frame inside a video container is not, and is marked with
     * `extractFrame` for the drop to turn into a real PNG — deferred to the drop
     * because the user may yet let go somewhere that isn't the graph.
     */
    _currentFrameDragItem() {
        const imgs = this._baseFrames();
        if (!imgs || imgs.length === 0) return null;

        if (this._frameIsVideo(imgs[0])) {
            const item = this._historyDragItem(imgs[0], [imgs[0]]);
            if (!item) return null;
            // A sound has no frame to take: the drag is the file itself.
            if (item.kind === "audio") return item;
            return { ...item, extractFrame: Math.max(0, Math.floor(this.currentFrame || 0)) };
        }

        const i = imgs[this.displayFrameToImageIndex(this.currentFrame, imgs.length)];
        // A one-frame snapshot: never a sequence, whatever the tab holds.
        return i ? this._historyDragItem(i, [i]) : null;
    },

    /** Turn a "frame N of this clip" payload into a plain image payload, or null.
     *
     * The server writes the PNG — beside the clip for a video it can read, and
     * under ./output/extracted_frames for one that only exists in the browser,
     * whose pixels are grabbed off the <video> and sent along.
     */
    async _extractedFramePayload(p) {
        const frame = Math.max(0, Math.floor(p.extractFrame || 0));
        // Written where the rule every export follows puts frames.
        const body  = { frame, rule: true, context: canvasContext() };

        if (p.dropped || (!p.path && !p.filename)) {
            const dataurl = await this._localFramePng(p, frame);
            if (!dataurl) {
                say("ComfyUI Image Viewer – could not read this clip's frame out of the player.");
                return null;
            }
            body.dataurl = dataurl;
            body.name    = p.filename || "clip";      // names the written PNG
        } else {
            body.path      = p.path || "";
            body.filename  = p.filename || "";
            body.subfolder = p.subfolder || "";
            body.type      = p.type || "";
        }

        let data = null;
        try {
            const resp = await api.fetchApi("/imageviewer/extract_frame", {
                method:  "POST",
                headers: { "Content-Type": "application/json" },
                body:    JSON.stringify(body),
            });
            data = await resp.json();
        } catch (err) {
            console.error("[ImageViewer] extract_frame failed", err);
            say(`ComfyUI Image Viewer – could not reach the server.\n${err.message || err}`);
            return null;
        }
        if (!data || data.error || !data.path) {
            const msg = (data && data.error) || "nothing came back";
            console.warn("[ImageViewer] extract frame:", msg);
            say(`ComfyUI Image Viewer – could not extract frame ${frame}:\n${msg}`);
            return null;
        }

        // An absolute path outside ./output|temp is exactly what `external` is
        // for — it is how the frame is fetched back for a preview or an upload.
        return {
            path: data.path, filename: data.filename || null,
            subfolder: "", type: null, url: null,
            external: true, dropped: false, kind: "image",
            isSequence: false, seqDir: null, seqCount: 0, thumb: null,
        };
    },

    // A drop can finish during a seek, after playback has advanced, or
    // even on another tab. Decode the requested blob frame independently then.
    async _localFramePng(p, frame) {
        // WebKit can fire seeked one paint before drawImage sees the new frame.
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const base = this.videoBase;
        if (!p.url || (base && base.src === p.url && base.readyState >= 2 && !base.seeking &&
            this._videoFrameAtTime(base.currentTime) === frame)) return this._grabVideoFrameDataUrl(base);
        const v = document.createElement("video");
        v.muted = true;
        v.preload = "metadata";
        try {
            return await new Promise((resolve) => {
                const timer = setTimeout(() => resolve(null), 10000);
                const finish = (result) => { clearTimeout(timer); resolve(result); };
                v.onerror = () => finish(null);
                v.onloadedmetadata = () => { v.currentTime = (frame + 0.5) / (p.fps || 24); };
                v.onseeked = () => requestAnimationFrame(() => finish(this._grabVideoFrameDataUrl(v)));
                v.src = p.url;
            });
        } finally {
            v.onloadedmetadata = v.onseeked = v.onerror = null;
            v.removeAttribute("src");
            v.load();
        }
    },

    // The frame the <video> is showing, as a PNG data URL. Blob and same-origin
    // sources only — which is everything the viewer plays — since a tainted
    // canvas can't be read back.
    _grabVideoFrameDataUrl(v) {
        if (!v || !v.videoWidth) return null;
        try {
            const c = document.createElement("canvas");
            c.width  = v.videoWidth;
            c.height = v.videoHeight;
            c.getContext("2d").drawImage(v, 0, 0);
            return c.toDataURL("image/png");
        } catch (err) {
            console.warn("[ImageViewer] could not read the video frame", err);
            return null;
        }
    },

    // Drops onto the graph. Listened for on the window in the capture phase,
    // not on the canvas: with Nodes 2.0 (Vue nodes) every node is a DOM element
    // laid over the canvas, so a drop on a node never reaches the <canvas>, and
    // the image widget's own drop zone stops it from bubbling up to the
    // document. Capturing sees it first, wherever it lands on the graph, and
    // works the same with Nodes 2.0 off. Drops anywhere else (the viewer's own
    // panels, sidebars) are left alone.
    //
    // One pair of listeners for the page, however many viewer panels there are
    // (each would otherwise handle the same drop again); the newest live panel
    // does the work.
    setupGraphDropTarget() {
        if (this._graphDropBound) return;
        this._graphDropBound = true;
        graphDropPanels.push(this);
        if (graphDropListening) return;
        graphDropListening = true;
        const owner = () => {
            for (let i = graphDropPanels.length - 1; i >= 0; i--) {
                if (graphDropPanels[i].isConnected !== false) return graphDropPanels[i];
            }
            return graphDropPanels[graphDropPanels.length - 1] || null;
        };
        window.addEventListener("dragover", (e) => {
            const v = owner();
            if (!v || !v._dragHasHistoryPayload(e) || !v._isGraphDropTarget(e.target)) return;
            e.preventDefault(); e.stopPropagation();
            try { e.dataTransfer.dropEffect = "copy"; } catch (_) {}
        }, true);
        window.addEventListener("drop", (e) => {
            const v = owner();
            if (!v || !v._dragHasHistoryPayload(e) || !v._isGraphDropTarget(e.target)) return;
            e.preventDefault(); e.stopPropagation();
            let payload = null;
            try { payload = JSON.parse(e.dataTransfer.getData("application/x-imageviewer-history")); } catch (_) {}
            if (!payload) return;
            // {items:[…]} is what a drag sends; a bare item is tolerated so a
            // drag that began before a reload cannot land as nothing.
            v._dropHistoryOntoGraph(
                Array.isArray(payload.items) ? payload.items : [payload], e);
        }, true);
    },

    // The graph's <canvas>, looked up each time: switching Nodes 2.0 on or off
    // can rebuild what sits around it.
    _graphCanvasEl() {
        return (app.canvas && app.canvas.canvas) ||
               app.canvasEl ||
               document.getElementById("graph-canvas") ||
               document.querySelector("canvas.litegraph");
    },

    // Whether a drag over `el` is over the graph: the canvas itself, a Nodes 2.0
    // node element on it, or a DOM widget (textarea, preview) drawn over it.
    _isGraphDropTarget(el) {
        if (!(el instanceof Element)) return false;
        const cv = this._graphCanvasEl();
        if (!cv) return false;
        if (el === cv) return true;
        const nodeEl = el.closest("[data-node-id]");
        // A node card elsewhere (the node library's preview) has the attribute
        // too; only the ones beside the canvas are on the graph.
        if (nodeEl && cv.parentElement && cv.parentElement.contains(nodeEl)) return true;
        return !!el.closest(".dom-widget");
    },

    // Build a fetchable URL for a history payload (mirrors buildImgUrl, no cache-bust).
    _frameFetchUrl(p) {
        if (p.url) return p.url;
        if (p.path) {
            const endpoint = p.external ? "/imageviewer/view_file" : "/imageviewer/raw_view";
            return api.apiURL(`${endpoint}?path=${encodeURIComponent(p.path)}`);
        }
        if (p.filename) {
            let q = `?filename=${encodeURIComponent(p.filename)}`;
            if (p.type)      q += `&type=${p.type}`;
            if (p.subfolder) q += `&subfolder=${encodeURIComponent(p.subfolder)}`;
            return api.apiURL(`/view${q}`);
        }
        return "";
    },

    _basename(p) {
        return String(p || "").replace(/\\/g, "/").split("/").pop() || "image.png";
    },

    async _dropHistoryOntoGraph(items, e) {
        const list = (Array.isArray(items) ? items : [items]).filter(Boolean);
        if (list.length === 0) return;
        try {
            // A frame dragged off the timeline arrives as "frame N of this clip".
            // Make it a real file before anything else looks at it, so both
            // routes below — replacing a loader's media and creating a node —
            // see a plain image and need to know nothing about extraction.
            for (let i = 0; i < list.length; i++) {
                if (list[i].extractFrame == null) continue;
                const img = await this._extractedFramePayload(list[i]);
                if (!img) return;              // already reported to the user
                list[i] = img;
            }

            // Dropped onto an existing loader node whose widget matches the dragged
            // media type → swap that node's file in place (keeps its wiring/position)
            // rather than spawning a new node. Falls through to node-creation when
            // the drop misses, hits an unrelated node, or the media types differ.
            // Only for a single item: a node has one file, so a batch has nothing
            // to say about which of them should replace it.
            // Models go to core's Load 3D node instead of an image loader.
            if (list.some((p) => p.kind === "model")) {
                const target = list.length === 1 ? this._nodeUnderEvent(e) : null;
                let offset = [0, 0];
                for (const payload of list) {
                    if (payload.kind !== "model") continue;
                    await this._dropModelOntoGraph(payload, e, offset, target);
                    offset = [offset[0] + DROP_CASCADE, offset[1] + DROP_CASCADE];
                }
                return;
            }

            // Sounds go to core's Load Audio node, through an upload to /input
            // (its widget is a list of what is there), or onto an audio loader.
            if (list.some((p) => p.kind === "audio")) {
                const target = list.length === 1 ? this._nodeUnderEvent(e) : null;
                let offset = [0, 0];
                for (const payload of list) {
                    if (payload.kind !== "audio") continue;
                    await this._dropAudioOntoGraph(payload, e, offset, target);
                    offset = [offset[0] + DROP_CASCADE, offset[1] + DROP_CASCADE];
                }
                return;
            }

            if (list.length === 1) {
                const payload = list[0];
                const target = e && this._nodeUnderEvent(e);
                if (target) {
                    const isVideo = payload.kind === "video";
                    const widget = this._loaderWidgetFor(target, isVideo ? "video" : "image", payload);
                    if (widget && await this._replaceLoaderMedia(target, widget, payload, isVideo)) return;
                }
            }

            // Cascade, so a batch does not land as one pile with only the last
            // node reachable.
            let offset = [0, 0];
            for (const payload of list) {
                await this._createLoaderForPayload(payload, e, offset);
                offset = [offset[0] + DROP_CASCADE, offset[1] + DROP_CASCADE];
            }
        } catch (err) {
            console.error("[ImageViewer] drop-to-graph failed", err);
        }
    },

    /** One sound onto the graph: into the audio loader under it, or a new Load Audio node. */
    async _dropAudioOntoGraph(payload, e, offset, target) {
        const ws = (target && target.widgets) || [];
        const widget = ws.find((w) => w && (w.name === "audio" || w.name === "audio_file" || w.name === "audio_path"));
        if (widget) {
            const absPath = this._absPathForPayload(payload);
            const isCombo = widget.type === "combo" || !!(widget.options && Array.isArray(widget.options.values));
            if (!isCombo && absPath) {
                this._setWidget(widget, absPath);
                this._afterNodeMediaChange(target);
                return;
            }
            const up = await this._uploadPayloadToInput(payload, false, true);
            if (up) {
                if (widget.options && Array.isArray(widget.options.values) && !widget.options.values.includes(up.path)) {
                    widget.options.values.push(up.path);
                }
                this._setWidget(widget, up.path);
                this._afterNodeMediaChange(target);
                return;
            }
        }
        if (!this._nodeTypeAvailable("LoadAudio")) { say("This ComfyUI has no Load Audio node."); return; }
        const uploaded = await this._uploadPayloadToInput(payload, false, true);
        if (!uploaded) { say("Could not copy the sound into ComfyUI's input folder."); return; }
        this._createNativeLoaderNode("LoadAudio", "audio", uploaded, e, offset);
    },

    /** The right loader node for one dragged item, placed at the drop point. */
    async _createLoaderForPayload(payload, e, offset) {
        const isVideo = payload.kind === "video";

        // Image sequence → a directory-based loader that reads the whole
        // sequence. VHS "Load Images (Path)" takes an arbitrary directory.
        if (payload.isSequence && payload.seqDir) {
            if (this._nodeTypeAvailable("VHS_LoadImagesPath")) {
                this._createPathLoaderNode("VHS_LoadImagesPath", "directory", payload.seqDir, e, offset);
                return;
            }
            // ComfyUI core has no arbitrary-path folder loader (the native
            // LoadImageDataSetFromFolder only accepts input-dir subfolders),
            // so without VHS fall through to a single-image loader below.
        }

        const absPath = this._absPathForPayload(payload);

        // Preferred path: a VHS "(Path)" loader that references the ORIGINAL
        // file on disk — no upload, no duplicate copy in /input.
        if (absPath) {
            const type   = isVideo ? "VHS_LoadVideoPath" : "VHS_LoadImagePath";
            const widget = isVideo ? "video" : "image";
            if (this._nodeTypeAvailable(type)) {
                this._createPathLoaderNode(type, widget, absPath, e, offset);
                return;
            }
            // VHS not installed → fall through to the native upload loader.
        }

        // Fallback: upload a copy to /input and use a native loader that reads
        // from there — image → LoadImage, video → LoadVideo (both accept
        // uploads). Also covers dropped-from-Explorer blobs that have no path.
        await this._dropViaUpload(payload, e, isVideo, offset);
    },

    // Where a node dropped by this event goes, in graph space. `offset` steps a
    // batch apart; null when the canvas can't map the event.
    //
    // With no event at all — a render handing its result to the graph rather
    // than a pointer dropping something — it lands in the middle of whatever
    // the canvas is showing, which is where you are looking.
    _dropPosition(e, offset) {
        const step = [(offset && offset[0]) || 0, (offset && offset[1]) || 0];
        try {
            if (e) {
                const pos = app.canvas && app.canvas.convertEventToCanvasOffset(e);
                if (pos) return [pos[0] + step[0], pos[1] + step[1]];
            } else {
                const c = app.canvas;
                const ds = c && c.ds;
                const el = c && c.canvas;
                if (ds && el && ds.scale) {
                    return [(-ds.offset[0] + (el.width / ds.scale) / 2) + step[0],
                            (-ds.offset[1] + (el.height / ds.scale) / 2) + step[1]];
                }
            }
        } catch (_) {}
        return null;
    },

    // Absolute on-disk path for a history payload, or null when there isn't one
    // (dropped blob items, or filename/type-only frames without a real path).
    _absPathForPayload(p) {
        if (!p || p.dropped) return null;
        const path = p.path || "";
        return /^([a-zA-Z]:[\\/]|[\\/]{2}|[\\/])/.test(path) ? path : null;
    },

    _nodeTypeAvailable(type) {
        const LG = window.LiteGraph;
        return !!(LG && LG.registered_node_types && LG.registered_node_types[type]);
    },

    _createPathLoaderNode(type, widgetName, absPath, e, offset) {
        const LG = window.LiteGraph;
        if (!LG || !LG.createNode) { console.warn("[ImageViewer] LiteGraph unavailable"); return; }
        const node = LG.createNode(type);
        if (!node) { console.warn("[ImageViewer] could not create node", type); return; }
        app.graph.add(node);

        const pos = this._dropPosition(e, offset);
        if (pos) node.pos = [pos[0] - (node.size?.[0] || 0) / 2, pos[1] - 20];

        const w = node.widgets && (
            node.widgets.find((x) => x.name === widgetName) ||
            node.widgets.find((x) => x.name === "video" || x.name === "image" || x.name === "directory")
        );
        if (w) this._setWidget(w, absPath);                          // OS abs path (VHS validates it server-side)
        this._afterNodeMediaChange(node);
    },

    // Fallback for items without an absolute path (dropped blobs, filename-only
    // frames) or when VHS isn't installed: upload a copy to /input and drop a
    // native loader that reads from there.
    //   image → LoadImage (widget "image"),  video → LoadVideo (widget "file").
    async _dropViaUpload(payload, e, isVideo, offset) {
        const uploaded = await this._uploadPayloadToInput(payload, isVideo);
        if (!uploaded) throw new Error("upload failed");

        if (isVideo) this._createNativeLoaderNode("LoadVideo", "file",  uploaded, e, offset);
        else         this._createNativeLoaderNode("LoadImage", "image", uploaded, e, offset);
    },

    // Fetch a history payload's bytes and upload a copy to /input, returning the
    // { path, name, subfolder, type } descriptor (or null). Shared by the native
    // upload loader and in-place replacement of a combo/upload loader node.
    async _uploadPayloadToInput(payload, isVideo, isAudio) {
        const fetchUrl = this._frameFetchUrl(payload);
        if (!fetchUrl) return null;
        let fname = this._basename(payload.filename || payload.path
            || (isAudio ? "sound.wav" : isVideo ? "video.mp4" : "image.png"));
        const resp = await fetch(fetchUrl);
        if (!resp.ok) throw new Error(`fetch ${resp.status}`);
        const blob = await resp.blob();
        if (isAudio) {
            if (!AUDIO_RE.test(fname)) fname += ".wav";
            return await this._uploadFileToInput(new File([blob], fname, { type: blob.type || "audio/wav" }));
        }
        if (isVideo) {
            if (!/\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i.test(fname)) fname += ".mp4";
        } else {
            if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(fname)) fname += ".png";
        }
        const file = new File([blob], fname, { type: blob.type || (isVideo ? "video/mp4" : "image/png") });
        return await this._uploadFileToInput(file);
    },

    // ComfyUI's /upload/image saves any uploaded file (image OR video) to /input.
    async _uploadFileToInput(file) {
        const body = new FormData();
        body.append("image", file, file.name);
        body.append("overwrite", "true");
        const resp = await api.fetchApi("/upload/image", { method: "POST", body });
        if (resp.status !== 200) return null;
        const data = await resp.json();
        let path = data.name;
        if (data.subfolder) path = `${data.subfolder}/${path}`;
        return { path, name: data.name, subfolder: data.subfolder || "", type: data.type || "input" };
    },

    _createNativeLoaderNode(type, widgetName, uploaded, e, offset) {
        const LG = window.LiteGraph;
        if (!LG || !LG.createNode) { console.warn("[ImageViewer] LiteGraph unavailable"); return; }
        const node = LG.createNode(type);
        if (!node) { console.warn("[ImageViewer] could not create node", type, "(is it installed?)"); return; }
        app.graph.add(node);

        const pos = this._dropPosition(e, offset);
        if (pos) node.pos = [pos[0] - (node.size?.[0] || 0) / 2, pos[1] - 20];

        const w = node.widgets && (
            node.widgets.find((x) => x.name === widgetName) ||
            node.widgets.find((x) => x.type === "combo")
        );
        if (w) {
            if (w.options && Array.isArray(w.options.values) && !w.options.values.includes(uploaded.path)) {
                w.options.values.push(uploaded.path);
            }
            this._setWidget(w, uploaded.path);
        }
        this._afterNodeMediaChange(node);
    },

    // ── In-place replacement (drop onto an existing loader node) ──────────────

    // The node under the drop point, or null. With Nodes 2.0 the drop lands on
    // the node's own element, which names it; otherwise litegraph hit-testing
    // in graph space (convertEventToCanvasOffset already maps the event there).
    // The graph is the one on screen, so a drop inside a subgraph finds its nodes.
    _nodeUnderEvent(e) {
        const g = (app.canvas && app.canvas.graph) || app.graph;
        if (!g) return null;
        try {
            const nodeEl = e && e.target instanceof Element ? e.target.closest("[data-node-id]") : null;
            const id = nodeEl && nodeEl.dataset.nodeId;
            if (id != null && id !== "" && typeof g.getNodeById === "function") {
                const n = g.getNodeById(id) ?? (isNaN(Number(id)) ? null : g.getNodeById(Number(id)));
                if (n) return n;
            }
        } catch (_) {}
        try {
            const pos = app.canvas && app.canvas.convertEventToCanvasOffset(e);
            if (!pos) return null;
            if (typeof g.getNodeOnPos === "function") return g.getNodeOnPos(pos[0], pos[1], g._nodes, 2) || null;
            const nodes = g._nodes || [];
            for (let i = nodes.length - 1; i >= 0; i--) {
                const n = nodes[i];
                if (n && typeof n.isPointInside === "function" && n.isPointInside(pos[0], pos[1])) return n;
            }
        } catch (_) {}
        return null;
    },

    // The widget on `node` that should receive dragged media of the given kind, or
    // null when the node has no matching input (so a mismatched drop — e.g. a video
    // onto a Load Image node — falls through to creating a fresh node instead).
    //   image → "image" / "directory"   video → "video" / "file"
    // Covers native (LoadImage `image`, LoadVideo `file`) and VHS (`image`,
    // `video`, `directory`) loaders alike, since both name their widgets this way.
    _loaderWidgetFor(node, kind, payload) {
        const ws = (node && node.widgets) || [];
        const byName = (n) => ws.find((w) => w && w.name === n);
        if (kind === "video") return byName("video") || byName("file") || null;
        if (payload && payload.isSequence && payload.seqDir) {
            const d = byName("directory");
            if (d) return d;
        }
        return byName("image") || byName("directory") || null;
    },

    // Point an existing loader node's widget at the dragged media. Path-style
    // widgets (VHS "(Path)" loaders, `directory`) take the OS path directly;
    // combo/upload widgets (native LoadImage/LoadVideo, VHS upload loaders) need
    // the file copied into /input first. Returns true when the swap was applied.
    async _replaceLoaderMedia(node, widget, payload, isVideo) {
        const isCombo = widget.type === "combo" ||
                        !!(widget.options && Array.isArray(widget.options.values));

        // Sequence directory target: set the folder path straight through.
        if (widget.name === "directory" && payload.isSequence && payload.seqDir) {
            this._setWidget(widget, payload.seqDir);
            this._afterNodeMediaChange(node);
            return true;
        }

        // Path-style loader with a real on-disk path → reference the original file.
        const absPath = this._absPathForPayload(payload);
        if (!isCombo && absPath) {
            this._setWidget(widget, absPath);
            this._afterNodeMediaChange(node);
            return true;
        }

        // Combo/upload loader, or a path loader fed a blob with no on-disk path →
        // upload a copy to /input and point the widget at it.
        const uploaded = await this._uploadPayloadToInput(payload, isVideo);
        if (!uploaded) return false;
        if (widget.options && Array.isArray(widget.options.values) &&
            !widget.options.values.includes(uploaded.path)) {
            widget.options.values.push(uploaded.path);
        }
        this._setWidget(widget, uploaded.path);
        this._afterNodeMediaChange(node);
        return true;
    },

    // Assign a widget value and fire its callback (loads previews / revalidates).
    _setWidget(w, value) {
        try {
            w.value = value;
            if (typeof w.callback === "function") w.callback(value);
        } catch (_) {}
    },

    // Redraw + reselect after a loader node's media changed.
    _afterNodeMediaChange(node) {
        try { node.onResize?.(node.size); } catch (_) {}
        try { app.graph.setDirtyCanvas(true, true); } catch (_) {}
        try { if (app.canvas && app.canvas.selectNode) app.canvas.selectNode(node); } catch (_) {}
    },
};
