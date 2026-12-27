// imageViewer_previzRender.js
// Rendering the shot: a dialog with every setting a render has, and the loop
// that plays the shot through a camera and hands each frame to the server.
//
// The settings are kept on the scene (scene3d's `render`), so the next render
// of the same shot — on this machine or on the next one the workflow lands
// on — starts from the same choices.
//
// Frames go up one at a time, because a canvas hands over one picture at a
// time. They land beside the export. Video encoding removes its own frames
// after success. PNG keeps the stills,
// numbered by their frame in the shot. The Image Viewer 3D Scene node reads back
// whichever is there.
import { blenderEngine, blenderFrame, checkBlender } from "./imageViewer_blender.js";
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import * as S from "./imageViewer_scene3d.js";
import { RENDER_SHADING, cleanShading } from "./imageViewer_shadingModes.js";
import { exportContext, exportTarget, notice, saveInRow } from "./imageViewer_exportUI.js";

// What a container holds is one rule for the whole viewer (export_rules.py): MOV
// is ProRes unless H.264 is picked, so the label no longer names a codec for it.
const FORMATS = [
    ["mp4", "MP4 (H.264)"], ["mov", "MOV"], ["webm", "WebM (VP9)"], ["png", "PNG sequence"],
];
const MOV_CODECS = [["prores", "ProRes 422"], ["h264", "H.264"]];
const RES_PRESETS = [
    ["HD 1080", 1920, 1080], ["HD 720", 1280, 720], ["UHD 4K", 3840, 2160],
    ["DCI 2K", 2048, 1080], ["DCI 4K", 4096, 2160], ["Square 1080", 1080, 1080],
    ["Vertical 1080", 1080, 1920], ["Scope 2.39", 2048, 858],
];
const SCALES = [25, 50, 75, 100, 150, 200];

const even = (v) => Math.max(2, Math.round(v / 2) * 2);

export const PrevizRenderMixin = {

    // ── Settings ─────────────────────────────────────────────────────────────

    /** The camera a render goes through: an item id, or "" for the free view.
     *  With nothing chosen: the scene's camera, else the view's own default
     *  camera - what the screen shows - else the first camera there is. */
    _renderCameraId(st, scene) {
        const cams = S.cameras(scene);
        if (st.camera === "") return "";
        if (st.camera && cams.some((c) => c.id === st.camera)) return st.camera;
        if (scene.activeCamera && cams.some((c) => c.id === scene.activeCamera)) return scene.activeCamera;
        const def = S.defaultViewCamera(scene, "persp");
        if (def) return def.id;
        return cams.length ? cams[0].id : "";
    },

    /** The picture size a render will have, after the camera and the scale. */
    _renderSize(st, scene) {
        const camId = this._renderCameraId(st, scene);
        const cam = camId ? S.itemById(scene, camId) : null;
        const [bw, bh] = (cam && st.useCameraRes) ? S.cameraResolution(cam) : [st.width, st.height];
        const k = (st.scale || 100) / 100;
        // Video encoders want even sizes; a still would not mind, but one rule
        // is easier to predict than two.
        return { w: even(bw * k), h: even(bh * k) };
    },

    _renderRange(st, scene) {
        const last = Math.max(0, (scene.length || 1) - 1);
        const start = Math.min(last, Math.max(0, st.start || 0));
        const end = Math.min(last, Math.max(start, st.end === null ? last : st.end));
        return { start, end, count: end - start + 1 };
    },

    /** Keep the settings on the scene (and so on the node), without an undo step. */
    _renderKeep(st) {
        const scene = this.previzScene();
        if (!scene) return;
        scene.render = S.renderSettings({ render: st });
        this._modelView?.()?.requestRender?.();
        this.previzPersist();
        this.queuePersistViewerState && this.queuePersistViewerState();
    },

    /** The render name, and the node's render_name widget kept in step with it. */
    _renderSetName(name) {
        const key = this.activeTab;
        if (!this._previzRenderNames) this._previzRenderNames = {};
        this._previzRenderNames[key] = name;
        const nodeId = this.tabSourceNodeIds && this.tabSourceNodeIds[key];
        if (nodeId == null) return;
        try {
            const node = app.graph.getNodeById(nodeId);
            const w = node && (node.widgets || []).find((x) => x && x.name === "render_name");
            // The node reads the shot back by this name: they must agree.
            if (w && w.value !== name) { w.value = name; app.graph.setDirtyCanvas(true, false); }
        } catch (e) { /* no graph: the viewer alone still renders */ }
    },

    // ── The dialog ───────────────────────────────────────────────────────────

    /**
     * Render… opens the Render panel (Sebastian 2026-11-24: the dialog was merged into it,
     * imageViewer_previzRenderPanel.js) with its settings unfolded.
     */
    previzRenderDialog() {
        if (!this.isPrevizTab()) return;
        if (this.previzRenderPanelOpen) this.previzRenderPanelOpen({ settings: true });
    },

    /**
     * The render settings and the shot's Render button, built into `host` (the Render panel's
     * settings fold). The settings are the scene's (scene3d's `render`): every Render panel shows
     * the same ones. `onChange(settings)` is told after each change; `still` is what the panel's own
     * Render button reads. Answers { root, read, sync, refresh }.
     */
    _renderFormBuild(host, { onChange = null } = {}) {
        const doc = host.ownerDocument;
        const scene = this.previzScene();
        const st = S.renderSettings(scene);
        st.camera = this._renderCameraId(st, scene);
        st.name = this.previzRenderName();

        const el = (tag, cls, text) => {
            const n = doc.createElement(tag);
            if (cls) n.className = cls;
            if (text !== undefined) n.textContent = text;
            return n;
        };
        const select = (options, value) => {
            const s = el("select", "rd-in");
            for (const [v, label] of options) s.append(Object.assign(el("option"), { value: String(v), textContent: label }));
            s.value = String(value);
            return s;
        };
        const number = (value, min, max, step = 1) => {
            const n = el("input", "rd-in rd-num");
            n.type = "number"; n.min = String(min); n.max = String(max); n.step = String(step);
            n.value = String(value);
            return n;
        };
        const check = (label, on) => {
            const wrap = el("label", "rd-check");
            const box = el("input");
            box.type = "checkbox"; box.checked = !!on;
            wrap.append(box, doc.createTextNode(" " + label));
            return { wrap, box };
        };
        const row = (label, ...kids) => {
            const r = el("div", "rd-row");
            r.append(el("span", "rd-label", label), ...kids);
            return r;
        };


        const box = el("div", "rd-form");

        // Output
        const name = el("input", "rd-in rd-text");
        name.value = st.name; name.spellcheck = false;
        const where = el("span", "rd-hint");
        const format = select(FORMATS, st.format);
        const quality = select([["high", "High"], ["medium", "Medium"], ["low", "Low"]], st.quality);
        const qualityWrap = el("span", "rd-inline");
        qualityWrap.append(el("span", "rd-sub", "Quality"), quality);
        // Only a MOV has a choice of codec; ProRes unless the scene remembers otherwise.
        const codec = select(MOV_CODECS, st.codec === "h264" ? "h264" : "prores");
        const codecWrap = el("span", "rd-inline");
        codecWrap.append(el("span", "rd-sub", "Codec"), codec);

        // Camera and size
        const cams = S.cameras(scene);
        const camera = select([...cams.map((c) => [c.id, c.name]), ["", "Free view (perspective)"]], st.camera);
        const useCam = check("Use the camera's resolution", st.useCameraRes);
        const width = number(st.width, 16, 8192);
        const height = number(st.height, 16, 8192);
        const preset = select([["", "Preset…"], ...RES_PRESETS.map(([l, w, h]) => [`${w}x${h}`, `${l}  ${w}×${h}`])], "");
        const sizeWrap = el("span", "rd-inline");
        sizeWrap.append(width, el("span", "rd-sub", "×"), height, preset);
        const scale = select(SCALES.map((v) => [v, `${v}%`]), SCALES.includes(st.scale) ? st.scale : 100);
        const outSize = el("span", "rd-hint");

        // Frames
        const last = Math.max(0, (scene.length || 1) - 1);
        const start = number(st.start, 0, last);
        const end = number(st.end === null ? last : st.end, 0, last);
        const whole = el("button", "rd-btn", "Whole shot");
        const here = el("button", "rd-btn", "This frame");
        const rangeWrap = el("span", "rd-inline");
        rangeWrap.append(start, el("span", "rd-sub", "to"), end, whole, here);
        const fps = number(st.fps || scene.fps || 24, 1, 240, 0.01);

        // Look
        const shading = select(RENDER_SHADING, cleanShading(st.shading));
        const background = select([["viewer", "Viewer colour"], ["color", "Colour"], ["transparent", "Transparent"]], st.background);
        const color = el("input", "rd-color");
        color.type = "color"; color.value = st.color;
        const bgWrap = el("span", "rd-inline");
        bgWrap.append(background, color);
        const aa = select([[1, "Off"], [2, "2× supersampling"], [4, "4× supersampling"]], st.aa);
        // The second renderer: the scene's own materials and lights, path traced
        // in this browser (imageViewer_view3dPathTrace.js).
        const renderer = select([["raster", "Raster (as the viewport draws it)"], ["clay", "Clay"], ["pathtraced", "Pathtracer"],
            ["cycles", "Blender Cycles"], ["eevee", "Blender EEVEE"]], st.renderer);
        checkBlender(renderer);
        const samples = number(st.samples, 1, 16384);
        const eeveeSamples = number(st.eeveeSamples, 1, 1024);
        const previewSamples = number(st.previewSamples, 1, 1024);
        const eeveeRow = row("AA samples", eeveeSamples);
        const previewRow = row("Preview samples", previewSamples);
        previewSamples.title = "Sample limit for interactive render previews and Blender canvas previews";
        const adaptive = check("Adaptive sampling", st.adaptive);
        const noise = number(st.noiseThreshold, 0, 1, 0.001);
        noise.title = "Lower noise thresholds take more samples. Zero lets Cycles choose.";
        const adaptiveRow = row("", adaptive.wrap, el("span", "rd-sub", "Noise threshold"), noise);
        const bounces = number(st.bounces, 1, 32);

        const device = select([["cpu", "CPU"], ["auto", "GPU if available"]], st.device);
        const denoise = check("Denoise", st.denoise);
        const cyclesWrap = el("span", "rd-inline");
        cyclesWrap.append(device, denoise.wrap);
        const cyclesRow = row("Cycles", cyclesWrap);
        const grid = check("Grid", st.grid);
        const helpers = check("Camera frustums & helpers", st.helpers);
        const includeWrap = el("span", "rd-inline");
        includeWrap.append(grid.wrap, helpers.wrap);

        // After
        const addNode = check("Put a loader node on the graph", st.addNode);

        const summary = el("div", "rd-summary");
        const message = el("div", "rd-message");
        // The settings are kept on the scene as they are typed; the button says so once more,
        // and names the shot's node after the render name (Sebastian 2026-11-25: in place of
        // the old "Render shot", which the panel's Render and the farm's shot render cover).
        const go = el("button", "rd-btn rd-go", "Save settings");
        go.title = "Write these settings to the scene: the panel's Render, the next panel and the next session start from them";
        const foot = el("div", "rd-foot");
        foot.append(go);

        const fpsRow = row("Frame rate", fps, el("span", "rd-sub", "fps"));
        const ptRow = row("Samples", samples);
        const shadingRow = row("Shading", shading);
        const includeRow = row("Include", includeWrap);
        const aaRow = row("Anti-aliasing", aa);
        const useCamRow = row("Resolution", useCam.wrap);
        const qualityRow = row("", codecWrap, qualityWrap);
        const groups = new Map();
        const section = (title, open, ...rows) => {
            const group = el("details", "rd-group");
            group.open = open;
            group.append(el("summary", "rd-section", title), ...rows);
            groups.set(title, group);
            return group;
        };
        box.append(
            row("Renderer", renderer),
            section("Camera", true, row("Camera", camera), useCamRow, row("", sizeWrap), row("Scale", scale, outSize)),
            section("Sampling", true, ptRow, eeveeRow, previewRow, cyclesRow, adaptiveRow, aaRow),
            section("Depth of Field", false),
            section("Motion Blur", false),
            section("Light Paths", false, row("Total bounces", bounces)),
            section("Clamping", false),
            section("Caustics", false),
            section("Shadows", false),
            section("Ray Tracing", false),
            section("Volumes", false),
            section("Film", true, shadingRow, row("Background", bgWrap), includeRow),
            section("Color Management", false),
            section("Shot", true, row("Name", name, where),
                saveInRow(this.container, { group: "previz", kind: "video" }),
                row("Format", format), qualityRow, row("Range", rangeWrap), fpsRow, row("", addNode.wrap)),
            summary, message, foot,
        );
        const pickFocus = el("button", "rd-btn", "Pick focus");
        pickFocus.title = "Click a point in the 3D view. Esc cancels.";
        const controls = S.ENGINE_CONTROLS.map(([engine, group, key, label, fallback, min, max, step]) => {
            const toggle = typeof fallback === "boolean" ? check(label, st.engineSettings[key]) : null;
            const input = key === "shutterPosition"
                ? select([[0, "Start on frame"], [0.5, "Center on frame"], [1, "End on frame"]], st.engineSettings[key])
                : toggle ? toggle.box : number(st.engineSettings[key], min, max, step);
            if (key === "apertureBlades") input.title = "Zero for a circle, or 3–16 blades";
            if (key === "temporalSamples") input.title = "Each time sample renders a full image.";
            input.setAttribute("aria-label", label);
            if (key === "transmissiveBounces") input.title = "Extra passes through transparent or transmissive surfaces";
            if (key === "adaptive_min_samples") input.title = "Zero lets Cycles choose the minimum sample count.";
            if (key.startsWith("sample_clamp_")) input.title = "Zero disables clamping.";
            if (key.startsWith("film_transparent_")) input.title = "Choose PNG and a transparent background to use transparent glass.";
            const line = toggle ? row("", toggle.wrap) : row(label, input);
            if (key === "focusDistance") line.append(pickFocus);
            groups.get(group).append(line);
            return { engine, group, key, input, line };
        });
        const fields = Object.fromEntries(controls.map(c => [c.key, c.input]));
        const cost = el("div", "rd-hint");
        groups.get("Motion Blur").append(cost);
        let inheritLens = st.engineSettings.depthOfField === null;
        const loadLens = () => {
            if (!inheritLens) return;
            const lens = S.itemById(scene, camera.value);
            fields.depthOfField.checked = !!lens?.fStop;
            fields.fStop.value = lens?.fStop || 2.8;
            fields.focusDistance.value = lens?.focusDistance || 5;
        };
        loadLens();
        camera.addEventListener("change", loadLens);
        for (const { group, input } of controls) {
            if (group === "Depth of Field") input.addEventListener("input", () => { inheritLens = false; });
        }
        const readEngine = () => {
            const values = Object.fromEntries(controls.map(({ key, input }) =>
                [key, input.type === "checkbox" ? input.checked : input.tagName === "SELECT" ? Number(input.value) : input.valueAsNumber]));
            if (inheritLens) values.depthOfField = null;
            return S.engineSettings(values);
        };
        host.append(box);

        let whereAsked = 0;
        const read = () => ({
            engineSettings: readEngine(),
            name: (name.value || "").trim() || "shot",
            format: format.value, quality: quality.value,
            codec: format.value === "mov" ? codec.value : "",
            camera: camera.value, useCameraRes: useCam.box.checked,
            width: Number(width.value) || 1920, height: Number(height.value) || 1080,
            scale: Number(scale.value) || 100,
            start: Number(start.value) || 0, end: Number(end.value),
            fps: Number(fps.value) || scene.fps || 24,
            shading: shading.value, background: background.value, color: color.value,
            aa: Number(aa.value) || 1, grid: grid.box.checked, helpers: helpers.box.checked,
            addNode: addNode.box.checked,
            device: device.value, denoise: denoise.box.checked,
            eeveeSamples: Math.min(1024, Math.max(1, Math.round(Number(eeveeSamples.value)))),
            previewSamples: Math.min(1024, Math.max(1, Math.round(Number(previewSamples.value)))),
            adaptive: adaptive.box.checked, noiseThreshold: Math.min(1, Math.max(0, Number(noise.value))),
            renderer: renderer.value, samples: Math.min(renderer.value === "cycles" ? 1024 : 16384, Math.max(1, Math.round(Number(samples.value) || 256))), bounces: Number(bounces.value) || 6,
        });

        // Everything that depends on something else, in one place.
        const sync = () => {
            const s = read();
            const isVideo = s.format !== "png";
            const cam = s.camera ? S.itemById(scene, s.camera) : null;
            // The free view has no resolution of its own to offer.
            useCamRow.style.display = cam ? "" : "none";
            const fromCam = !!cam && s.useCameraRes;
            if (fromCam) {
                const [w, h] = S.cameraResolution(cam);
                width.value = String(w); height.value = String(h);
            }
            width.disabled = height.disabled = fromCam;
            qualityRow.style.display = isVideo ? "" : "none";
            // A traced frame has its own look and needs no supersampling (each sample is jittered).
            const traced = s.renderer === "pathtraced" || blenderEngine(s.renderer);
            cyclesRow.style.display = s.renderer === "cycles" ? "" : "none";
            adaptiveRow.style.display = cyclesRow.style.display;
            noise.disabled = !adaptive.box.checked;
            samples.max = s.renderer === "cycles" ? "1024" : "16384";
            eeveeRow.style.display = s.renderer === "eevee" ? "" : "none";
            previewRow.style.display = traced ? "" : "none";
            ptRow.style.display = traced && s.renderer !== "eevee" ? "" : "none";
            includeRow.style.display = blenderEngine(s.renderer) ? "none" : "";
            const visible = new Set(["Camera", "Film", "Sampling", "Shot"]);
            for (const { engine, group, key, input, line } of controls) {
                const active = engine === "optics" ? traced : engine === "blender" ? blenderEngine(s.renderer) : engine === s.renderer;
                line.style.display = active ? "" : "none";
                input.disabled = !active || (key === "adaptive_min_samples" && !s.adaptive)
                    || (group === "Depth of Field" && key !== "depthOfField" && !fields.depthOfField.checked)
                    || (group === "Motion Blur" && key !== "motionBlur" && !fields.motionBlur.checked)
                    || (key.startsWith("shadow_") && !s.engineSettings.use_shadows)
                    || (key.startsWith("film_transparent_") && (isVideo || s.background !== "transparent"))
                    || (key === "film_transparent_roughness" && !s.engineSettings.film_transparent_glass);
                if (active) visible.add(group);
            }
            pickFocus.disabled = fields.focusDistance.disabled;
            cost.textContent = fields.motionBlur.checked
                ? `${s.engineSettings.shutterAngle ? s.engineSettings.temporalSamples : 1} renders per frame · Beauty pass only`
                : "Samples camera and scene motion during the exposure.";
            for (const [title, group] of groups) group.hidden = !visible.has(title);
            // Clay draws in the Clay look, so the Shading row has nothing to pick then.
            shadingRow.style.display = traced || s.renderer === "clay" ? "none" : "";
            aaRow.style.display = traced ? "none" : "";
            codecWrap.style.display = s.format === "mov" ? "" : "none";
            fpsRow.style.display = isVideo ? "" : "none";
            // A video has no alpha to put a transparent background in.
            const tOpt = [...background.options].find((o) => o.value === "transparent");
            if (tOpt) tOpt.disabled = isVideo;
            if (isVideo && background.value === "transparent") background.value = "viewer";
            color.style.display = background.value === "color" ? "" : "none";
            // Where it will land is the server's to say (the rule every export
            // follows), asked a moment after the typing stops.
            const asked = ++whereAsked;
            (doc.defaultView || window).setTimeout(async () => {
                if (asked !== whereAsked) return;
                const t = await exportTarget(isVideo ? "video" : "frame", s.name, isVideo ? s.format : "png",
                                             exportContext("previz"), null, !isVideo);
                if (asked === whereAsked && box.isConnected) {
                    where.textContent = t ? (t.layout === "folder" ? `→ ${t.path}` : `→ output/${t.relative}`) : "";
                    where.title = "The next version: an earlier render is never written over.";
                }
            }, 180);
            const size = this._renderSize({ ...s, camera: s.camera }, scene);
            outSize.textContent = `→ ${size.w} × ${size.h} px`;
            const range = this._renderRange({ ...s, end: Number.isFinite(s.end) ? s.end : null }, scene);
            const secs = range.count / (s.fps || 24);
            summary.textContent = `${range.count} frame${range.count === 1 ? "" : "s"} · ${size.w}×${size.h}`
                + ` · ${FORMATS.find(([v]) => v === s.format)[1]}`
                + (s.format === "mov" ? ` (${MOV_CODECS.find(([v]) => v === s.codec)[1]})` : "")
                + (isVideo ? ` · ${secs.toFixed(secs < 10 ? 2 : 1)} s at ${s.fps} fps` : "")
                + (blenderEngine(s.renderer) ? ` · Blender ${s.renderer === "eevee" ? "EEVEE" : "Cycles"}, ${s.renderer === "eevee" ? s.eeveeSamples : s.samples} samples` : s.renderer === "pathtraced" ? ` · path traced, ${s.samples} samples`
                   : (s.renderer === "clay" ? " · clay" : "") + (s.aa > 1 ? ` · ${s.aa}× AA` : ""));
        };
        // Every change is kept on the scene at once (no undo step), so the panel's Render, the next
        // panel and the next session start from it.
        const keep = () => {
            const s = read();
            this._renderKeep({ ...s, end: s.end >= last ? null : s.end,
                               fps: Math.abs(s.fps - (scene.fps || 24)) < 1e-6 ? null : s.fps });
            if (onChange) { try { onChange(s); } catch (e) { console.warn("[ImageViewer] render settings", e); } }
        };
        for (const n of [name, format, quality, codec, camera, width, height, scale, start, end, fps,
                         shading, background, color, aa, useCam.box, grid.box, helpers.box, addNode.box,
                         renderer, samples, eeveeSamples, previewSamples, adaptive.box, noise, bounces, device, denoise.box,
                         ...controls.map(c => c.input)]) {
            n.addEventListener("input", sync);
            n.addEventListener("change", () => { sync(); keep(); });
        }
        pickFocus.onclick = () => {
            const view = this._modelView();
            const cam = camera.value ? view?._entries.get(camera.value)?.camera : view?.camera;
            if (!cam || !view.pickPointBegin) return notice("warn", "Camera unavailable", "Open the 3D view first.");
            const shade = box.closest(".rd-shade");
            if (shade) shade.style.display = "none";
            this.dockViewFront?.();
            notice("info", "Pick focus", "Click the subject in the 3D view. Esc cancels.");
            view.pickPointBegin({
                onEnd: () => { if (shade) shade.style.display = ""; },
                onPick: ({ p }) => {
                    cam.updateWorldMatrix(true, false);
                    const point = new view.libs.THREE.Vector3(...p);
                    // The WebGL tracer measures along each ray. Blender uses axial depth.
                    const distance = renderer.value === "pathtraced"
                        ? point.distanceTo(cam.getWorldPosition(new view.libs.THREE.Vector3()))
                        : -cam.worldToLocal(point).z;
                    if (!(distance > 0)) return notice("warn", "Focus unchanged", "Pick a point in front of the render camera.");
                    inheritLens = false;
                    fields.focusDistance.value = Math.max(0.001, distance).toFixed(3);
                    sync(); keep();
                },
            });
        };
        // A preset is a picture size of its own: it takes the size over from the camera.
        preset.onchange = () => {
            const [w, h] = preset.value.split("x").map(Number);
            if (w && h) { width.value = String(w); height.value = String(h); useCam.box.checked = false; }
            preset.value = "";
            sync(); keep();
        };
        whole.onclick = () => { start.value = "0"; end.value = String(last); sync(); keep(); };
        here.onclick = () => {
            const f = Math.min(last, Math.max(0, Math.round(this.currentFrame || 0)));
            start.value = end.value = String(f);
            sync(); keep();
        };
        // Nothing typed here is a hotkey — neither the viewer's nor ComfyUI's.
        box.addEventListener("keydown", (e) => { e.stopPropagation(); });
        go.onclick = () => {
            keep();
            this._renderSetName(read().name);
            message.textContent = "The settings are on the scene.";
            message.classList.remove("error");
        };

        sync();
        // The camera list again (a camera added or renamed since), keeping what is chosen.
        const refresh = () => {
            const now = S.cameras(scene);
            const want = [...now.map((c) => [c.id, c.name]), ["", "Free view (perspective)"]];
            const have = [...camera.options].map((o) => [o.value, o.textContent]);
            if (JSON.stringify(want) === JSON.stringify(have)) return;
            const v = camera.value;
            camera.textContent = "";
            for (const [cv, label] of want) camera.append(Object.assign(el("option"), { value: String(cv), textContent: label }));
            camera.value = want.some(([cv]) => cv === v) ? v : this._renderCameraId(S.renderSettings(scene), scene);
            sync();
        };
        return { root: box, read, sync, refresh, scene };
    },

    // ── The render ───────────────────────────────────────────────────────────

    /**
     * Render the shot with `settings` (the dialog's; anything left out comes
     * from the scene's saved ones). Returns { ok, frames, stopped, error,
     * message }. `onProgress(done, total)` is told as each frame goes up.
     */
    async previzRender(settings = {}, { workerCount = 0, onProgress = null, frameFilter = null, label = "Shot rendered" } = {}) {
        const scene = this.previzScene();
        if (!scene || this._previzRendering) return null;
        const st = { ...S.renderSettings(scene), ...settings };
        st.engineSettings = S.engineSettings(st.engineSettings);
        const view = this._modelView();
        const name = (st.name || this.previzRenderName() || "shot").trim() || "shot";
        const cameraId = this._renderCameraId(st, scene);
        const { w, h } = this._renderSize(st, scene);
        const { start, end, count } = this._renderRange({ ...st, end: Number.isFinite(st.end) ? st.end : null }, scene);
        const isVideo = st.format !== "png";
        const fps = Number(st.fps) || scene.fps || 24;
        const context = exportContext("previz");
        let take;
        const wasFrame = Math.round(this.currentFrame || 0);
        this._previzRendering = true;
        this._previzRenderStop = false;
        let done = 0, firstPath = null, framesDir = null, moviePath = null;
        const result = { ok: false, frames: 0, stopped: false, error: false, message: "" };
        try {
            const { traced, shading } = S.renderLook(st);
            if (!view.beginRender({
                camera: cameraId, shading,
                background: isVideo && st.background === "transparent" ? "viewer" : st.background,
                color: st.color, grid: st.grid, helpers: st.helpers, aa: traced ? 1 : st.aa,
            })) throw new Error("the 3D view is not ready");
            let batch = [];
            for (let f = start; f <= end; f++) {
                if (this._previzRenderStop) { result.stopped = true; break; }
                if (onProgress) onProgress(done, count);
                // Films on image planes seeked to this frame first.
                if (workerCount && !batch.length) {
                    const pending = [];
                    for (let k = 0; k < workerCount && f+k <= end; k++) {
                        if (this._previzRenderStop) break;
                        if (view.prepareVideoPlanes) { view.applyFrame(f+k); await view.prepareVideoPlanes(f+k); }
                        // blenderFrame captures the scene synchronously before its first await.
                        pending.push(blenderFrame(view, f+k, w, h, { ...st, shouldStop: () => this._previzRenderStop }, k)
                            .catch(error => ({ error })));
                    }
                    batch = await Promise.all(pending);
                    const failure = batch.find(frame => frame?.error);
                    if (failure) throw failure.error;
                    if (this._previzRenderStop) { result.stopped = true; break; }
                }
                if (!workerCount && view.prepareVideoPlanes) { view.applyFrame(f); await view.prepareVideoPlanes(f); }
                const drawn = workerCount ? batch.shift() : blenderEngine(st.renderer) ? await blenderFrame(view, f, w, h, { ...st, shouldStop: () => this._previzRenderStop }) : traced
                    ? await view.renderFramePathTraced(f, w, h, {
                        engineSettings: st.engineSettings, samples: st.samples, bounces: st.bounces,
                        shouldStop: () => this._previzRenderStop,
                        onSample: (n, want) => { if (onProgress) onProgress(done, count, n, want); },
                    })
                    : view.renderFrame(f, w, h);
                if (this._previzRenderStop && (traced || blenderEngine(st.renderer))) { result.stopped = true; break; }
                if (!drawn) throw new Error(traced ? "the path tracer produced no image" : "the renderer produced no image");
                // A playblast writes its heads-up display over each frame (imageViewer_previzPlayblast.js).
                const dataurl = frameFilter ? await frameFilter(drawn, f, { w, h, start, end, fps, cameraId }) : drawn;
                const res = await fetch(api.apiURL("/imageviewer/previz_frame"), {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ name, index: f, dataurl, first: f === start, take, context, format: st.format, rule: true }),
                });
                const info = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(info.error || `the server answered ${res.status}`);
                if (f === start) { take = info.take; firstPath = info.path || null; framesDir = info.dir || null; }
                done++;
                view._setStatus(`Rendering ${name}: frame ${done} of ${count}…`);
            }
            view.endRender();
            result.frames = done;
            if (result.stopped) {
                result.message = `Stopped after ${done} of ${count} frames.`
                    + (framesDir ? ` Frames kept in ${framesDir}.` : "");
                view._setStatus(result.message);
            } else if (!isVideo) {
                let kept = framesDir || firstPath;
                try {
                    const pub = await fetch(api.apiURL("/imageviewer/previz_publish"), {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ name, context, take }),
                    });
                    const info = await pub.json().catch(() => ({}));
                    if (!pub.ok && take) throw new Error(info.error || "Could not publish frames");
                    if (pub.ok && info.dir) {
                        firstPath = info.path || firstPath;
                        framesDir = info.dir;
                        result.landed = info.paths || [firstPath];
                        kept = /^([a-z]:)?\//i.test(info.relative || "") ? info.relative : "output/" + info.relative;
                    }
                } catch (e) { if (take) throw e; }
                result.message = `Wrote ${done} PNG${done === 1 ? "" : "s"}: ${kept}`;
                result.where = kept;
                view._setStatus(result.message);
            } else {
                if (onProgress) onProgress(count, count);
                view._setStatus(`Encoding ${done} frames…`);
                const enc = await fetch(api.apiURL("/imageviewer/previz_encode"), {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ name, fps, format: st.format, quality: st.quality,
                                           codec: st.format === "mov" ? (st.codec || "prores") : "",
                                           rule: true, context, take }),
                });
                const encData = await enc.json().catch(() => ({}));
                if (!enc.ok) throw new Error(encData.error || `the server answered ${enc.status}`);
                moviePath = encData.path || null;
                result.where = /^([a-z]:)?\//i.test(encData.relative || "") ? encData.relative
                    : "output/" + (encData.relative || `previz/${name}.${st.format}`);
                result.landed = moviePath ? [moviePath] : null;
                result.message = `Wrote ${result.where}, ${done} frames long.`;
                view._setStatus(result.message);
            }
            result.ok = done > 0;
            // Like every export: said once with its path, and put in History.
            if (result.ok && !result.stopped && result.where) {
                notice("success", label, result.where);
                if (result.landed && this.exportLanded) this.exportLanded(result.landed);
            }
            // The shot goes back to the graph it was built for, as dragging a
            // history frame onto the canvas would put it there.
            if (result.ok && st.addNode && !(result.stopped && isVideo)) {
                const made = await this.previzNodeForRender(
                    isVideo && !result.stopped
                        ? { kind: "video", path: moviePath }
                        : { kind: "image", isSequence: done > 1, seqDir: framesDir, path: firstPath });
                if (made) view._setStatus(`${result.message} Dropped a ${made} node on the graph.`);
            }
        } catch (e) {
            console.warn("[ImageViewer] previz render failed", e);
            if (view._rendering) view.endRender();
            result.error = true;
            result.message = `Render stopped after ${done} frames: ${(e && e.message) || e}`;
            view._setStatus(result.message, true);
        } finally {
            this._previzRendering = false;
            this._previzRenderStop = false;
            if (view._rendering) view.endRender();
            this.setFrame(wasFrame);
            const win = this._viewerWindow();
            win.setTimeout(() => { if (!this._previzRendering) view._setStatus(""); }, 5000);
        }
        return result;
    },
};
