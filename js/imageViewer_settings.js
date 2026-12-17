// imageViewer_settings.js    Settings → ComfyUI Image Viewer
//
// The viewer's defaults as ComfyUI settings, so they live with the user's other
// settings (on the server, per user) rather than in one browser's storage.
// Hotkeys are not here: they are ComfyUI commands, rebound in Settings →
// Keybinding (imageViewer_keymap.js).
//
// Three kinds of entry:
//   - a default the panel starts from (frame rate, loop mode, compare mode, …),
//     applied to the live panel too when it changes — `panelApply`;
//   - one that IS the panel's state and is written back when the panel changes
//     it (history limit, sequence folding, the browser's kind filter) — so the
//     two can never disagree;
//   - the folders the viewer may open, which belong to the SERVER
//     (~/.comfyui_image_viewer/roots.txt, see path_access.py), not to a setting: that entry
//     is a custom editor that talks to /imageviewer/roots and stores nothing itself;
//   - the workflows Paint's Generate runs, which are files on the server too
//     (~/.comfyui_image_viewer/paint_workflows/, paint_generate.py): a custom
//     editor that talks to /imageviewer/paint/workflows.
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import * as S from "./imageViewer_scene3d.js";
import { renderSettingsPage } from "./imageViewer_settingsPage.js";
import { SHADING_MODES } from "./imageViewer_shadingModes.js";
import { setHoldBudgetMB } from "./imageViewer_compCache.js";
import { THEME, THEME_SCOPE_ID, THEME_PRESET_ID, PRESETS, COMFY, COMFY_NAME, matchPreset, makeThemeMixin,
         readComfyColours } from "./imageViewer_theme.js";

const P = "ImageViewer.";
const CAT = "ComfyUI Image Viewer";

export const PREF = {
    page:           P + "Settings.Page",
    folders:        P + "Folders.Allowed",
    paintWorkflows: P + "Paint.Workflows",
    ocioConfig:     P + "Comp.OcioConfig",
    compCacheMB:    P + "Comp.CacheMemory",
    browserStart:   P + "Browser.StartFolder",
    browserFold:    P + "Browser.FoldSequences",
    browserKinds:   P + "Browser.Kinds",
    fps:            P + "Playback.FPS",
    loop:           P + "Playback.Loop",
    compareMode:    P + "View.CompareMode",
    showInfo:       P + "View.ShowInfo",
    hiddenOverlays: P + "View.HiddenOverlays",
    historyLimit:   P + "History.Limit",
    dockSide:       P + "Dock.Side",
    dockLastSide:   P + "Dock.LastSide",
    dockWidth:      P + "Dock.Width",
    dockHeight:     P + "Dock.Height",
    undockAs:       P + "Undock.OpenAs",
    annotColor:     P + "Annotate.Color",
    annotSize:      P + "Annotate.BrushSize",
    annotTextSize:  P + "Annotate.TextSize",
    grid3d:         P + "3D.Grid",
    material3d:     P + "3D.Material",
    background3d:   P + "3D.Background",
    sceneFps:       P + "Previz.FPS",
    sceneLength:    P + "Previz.Length",
    cameraRes:      P + "Previz.CameraResolution",
    renderFormat:   P + "Previz.RenderFormat",
    renderQuality:  P + "Previz.RenderQuality",
    renderScale:    P + "Previz.RenderScale",
    renderAA:       P + "Previz.RenderAA",
    renderBg:       P + "Previz.RenderBackground",
    renderColor:    P + "Previz.RenderColor",
    atlasMove:      P + "Experimental.AtlasCameraMove",
    colourScope:    THEME_SCOPE_ID,
    colourPreset:   THEME_PRESET_ID,
    colourReset:    P + "Colours.Reset",
    colourFollowed: P + "Colours.FollowSet",
};
const THEME_IDS = new Set(THEME.map((t) => t.id));

/**
 * The overlays the Toggle Overlays button's right-click menu (_overlaysMenu in
 * imageViewer_mixinUI.js) has a switch for.
 * `key` names the `.overlay-hide-<key>` class on the viewport (imageViewer.css)
 * and is what the hidden list in the settings holds.
 */
export const OVERLAYS = [
    { key: "shape",    label: "Size read-out",     tip: "The picture's size and the pixel under the pointer" },
    { key: "info3d",   label: "3D info",           tip: "On a 3D tab: the scene's numbers and the frame rate playback really reaches" },
    { key: "exposure", label: "Exposure bar",      tip: "Exposure, gamma and the channel picker" },
    { key: "path",     label: "Path bar",          tip: "The file's path and name" },
    { key: "toolbar",  label: "Tool bar",          tip: "The tools down the side, and the active tool's hint" },
    { key: "frame",    label: "Picture frame",     tip: "The outline around the picture" },
    { key: "compare",  label: "Compare wipe",      tip: "The wipe line and the compare mode button, when comparing" },
    { key: "contact",  label: "Side by side hint", tip: "The hint over the side by side view" },
    { key: "model",    label: "3D view buttons",   tip: "The look and tool buttons over a 3D model" },
];

/** The hidden list as the setting keeps it ("shape,path"), as a set of known keys. */
export function parseHiddenOverlays(v) {
    const known = new Set(OVERLAYS.map(o => o.key));
    return new Set(String(v || "").split(",").map(k => k.trim()).filter(k => known.has(k)));
}

const DEFAULTS = {};          // id → defaultValue, filled from the table below

/** A setting's value, or its default when ComfyUI's settings aren't up yet. */
export function pref(id) {
    try {
        const v = app.extensionManager.setting.get(id);
        if (v !== undefined && v !== null) return v;
    } catch (e) { /* settings store not ready */ }
    return DEFAULTS[id];
}

/** Write a setting back (the panel changed the state it mirrors). */
export function setPref(id, value) {
    try {
        if (pref(id) === value) return;
        const r = app.extensionManager.setting.set(id, value);
        if (r && r.catch) r.catch((e) => console.warn(`[ImageViewer] could not save ${id}`, e));
    } catch (e) { /* settings store not ready */ }
}

/** The browser's kind filter as the route takes it ("" for everything).
 *  The setting says "all": ComfyUI's dropdown can't show an empty value. */
export function prefKinds() {
    const v = String(pref(PREF.browserKinds) || "");
    // "Media only" took in sound later: a setting saved before that means the same choice.
    if (v === "image,video,model") return "image,video,audio,model";
    return v === "all" ? "" : v;
}

/** "#rrggbb" from a colour setting, which ComfyUI stores without the "#". */
export function prefColor(id) {
    const v = String(pref(id) || "").trim().replace(/^#/, "");
    return /^[0-9a-f]{6}$/i.test(v) ? `#${v.toLowerCase()}` : `#${DEFAULTS[id]}`;
}

// ── Previz: the data model is pure (no app import), so it is told ────────────

const RESOLUTIONS = [
    ["1920x1080", "HD 1080 (1920×1080)"], ["1280x720", "HD 720 (1280×720)"],
    ["3840x2160", "UHD 4K (3840×2160)"], ["2048x1080", "DCI 2K (2048×1080)"],
    ["4096x2160", "DCI 4K (4096×2160)"], ["1080x1080", "Square (1080×1080)"],
    ["1080x1920", "Vertical (1080×1920)"], ["2048x858", "Scope 2.39 (2048×858)"],
];

function applySceneDefaults() {
    const [w, h] = String(pref(PREF.cameraRes)).split("x").map(Number);
    S.setNewSceneDefaults({
        fps: Number(pref(PREF.sceneFps)),
        length: Number(pref(PREF.sceneLength)),
        resolution: w > 0 && h > 0 ? [w, h] : null,
    });
    S.setRenderDefaults({
        format: pref(PREF.renderFormat),
        quality: pref(PREF.renderQuality),
        scale: Number(pref(PREF.renderScale)),
        aa: Number(pref(PREF.renderAA)),
        background: pref(PREF.renderBg),
        color: prefColor(PREF.renderColor),
    });
}

// ── The table ────────────────────────────────────────────────────────────────

let _getPanel = () => null;

/** Hand a changed setting to the live panel, if there is one yet. */
function panelApply(id) {
    return (value) => {
        const panel = _getPanel();
        if (panel && panel.applyViewerPref) {
            try { panel.applyViewerPref(id, value); }
            catch (e) { console.warn(`[ImageViewer] applying ${id} failed`, e); }
        }
    };
}

const opts = (pairs) => pairs.map(([value, text]) => ({ value, text }));

// Higher sortOrder sorts first, and a section sorts by its highest entry.
function defs() {
    const sec = (section, name) => [CAT, section, name];
    return [
        // ── Folders ──
        {
            id: PREF.folders, category: sec("Folders", "Allowed"),
            name: "Folders the viewer may open",
            tooltip: "The file browser and every viewer route are confined to these folders, " +
                     "each with everything inside it, subfolders included. " +
                     "Kept on the ComfyUI machine in ~/.comfyui_image_viewer/roots.txt, not in your settings.",
            type: (name, setter, value) => renderFolderEditor(),
            defaultValue: "", sortOrder: 1000,
        },
        // ── Paint ──
        {
            id: PREF.paintWorkflows, category: sec("Paint", "Workflows"),
            name: "Generate workflows",
            wideHelp: "The ComfyUI workflow each of Paint's Generate actions runs: one that comes with the viewer, " +
                      "one of your own (from the canvas or an API-format file), or agentY building one.",
            tooltip: "The ComfyUI workflow each of Paint's Generate actions runs: one that comes with the viewer, " +
                     "one of your own (from the canvas or an API-format file), or agentY building one. " +
                     "Kept on the ComfyUI machine in ~/.comfyui_image_viewer/paint_workflows/, not in your settings.",
            type: () => renderPaintWorkflowEditor(),
            defaultValue: "", sortOrder: 900,
        },
        // ── Comp ──
        {
            id: PREF.ocioConfig, category: sec("Comp", "OcioConfig"),
            name: "OCIO config",
            wideHelp: "The OpenColorIO config Comp and the viewer's colour menus use: a .ocio file on the ComfyUI " +
                      "machine, or one of OpenColorIO's built-in configs. Empty: $OCIO when it is set, else the built-in default.",
            tooltip: "The OpenColorIO config Comp and the viewer's colour menus use: a .ocio file on the ComfyUI machine, " +
                     "or one of OpenColorIO's built-in configs. Kept on the ComfyUI machine in ~/.comfyui_image_viewer/ocio_config.txt.",
            type: () => renderOcioConfigEditor(),
            defaultValue: "", sortOrder: 850,
        },
        {
            id: PREF.compCacheMB, category: sec("Comp", "CacheMemory"),
            name: "Cache node memory (MB)",
            tooltip: "How much memory the Cache nodes of every comp tab may keep frames in, together. " +
                     "When it is full the frames used longest ago go first. A Cache node set to disk keeps its frames on the ComfyUI machine as well.",
            type: "number", defaultValue: 2048, attrs: { min: 256, max: 65536, step: 256 }, sortOrder: 849,
            onChange: (v) => setHoldBudgetMB(v),
        },
        // ── File browser ──
        {
            id: PREF.browserStart, category: sec("File Browser", "StartFolder"),
            name: "Start folder",
            tooltip: "Where the file browser opens when the page loads. Empty: the folder it was " +
                     "last left in (ComfyUI's input folder the first time). Must be an allowed folder.",
            type: "text", defaultValue: "", sortOrder: 900,
        },
        {
            id: PREF.browserFold, category: sec("File Browser", "FoldSequences"),
            name: "Fold image sequences",
            tooltip: "Show a numbered run of images (shot.1001.exr, shot.1002.exr, …) as one entry. " +
                     "Also switched from the browser's kind menu.",
            type: "boolean", defaultValue: false, sortOrder: 890,
            onChange: panelApply(PREF.browserFold),
        },
        {
            id: PREF.browserKinds, category: sec("File Browser", "Kinds"),
            name: "Show",
            tooltip: "Which files the browser lists. Also changed from the browser's kind menu.",
            type: "combo", defaultValue: "all",
            options: opts([["all", "All files"], ["image,video,audio,model", "Media only"], ["image", "Images"],
                           ["video", "Video"], ["audio", "Audio"], ["model", "3D models"], ["other", "Everything else"]]),
            sortOrder: 880, onChange: panelApply(PREF.browserKinds),
        },
        // ── Playback ──
        {
            id: PREF.fps, category: sec("Playback", "FPS"),
            name: "Frame rate for image sequences",
            tooltip: "What a sequence of images plays at. A video plays at its own rate, a previz " +
                     "shot at the shot's.",
            type: "number", defaultValue: 25, attrs: { min: 1, max: 240, step: 1 }, sortOrder: 800,
            onChange: panelApply(PREF.fps),
        },
        {
            id: PREF.loop, category: sec("Playback", "Loop"),
            name: "Loop mode", type: "combo", defaultValue: "loop",
            options: opts([["loop", "Loop"], ["ping-pong", "Ping-Pong"], ["once", "Once"]]),
            sortOrder: 790, onChange: panelApply(PREF.loop),
        },
        // ── View ──
        {
            id: PREF.compareMode, category: sec("View", "CompareMode"),
            name: "Compare opens as",
            tooltip: "How two images are shown when compare is switched on. The rotate button " +
                     "still cycles through all three.",
            type: "combo", defaultValue: "vertical",
            options: opts([["vertical", "Wipe, left / right"], ["horizontal", "Wipe, top / bottom"],
                           ["contact", "Side by side"]]),
            sortOrder: 700,
        },
        {
            id: PREF.showInfo, category: sec("View", "ShowInfo"),
            name: "Show the overlays on the canvas",
            tooltip: "Everything drawn over the picture: the size read-out, the exposure bar, " +
                     "the path bar, the tool bar and the rest. The Toggle Overlays button (S) " +
                     "still toggles them for the session; right-click it to choose which ones show.",
            type: "boolean", defaultValue: true, sortOrder: 690,
            onChange: panelApply(PREF.showInfo),
        },
        {
            // The overlays switched off in the Toggle Overlays button's right-click menu
            // (OVERLAYS above), comma-separated. State, not a choice here.
            id: PREF.hiddenOverlays, category: sec("View", "HiddenOverlays"),
            name: "Overlays switched off", type: "hidden", defaultValue: "",
        },
        {
            id: PREF.historyLimit, category: sec("View", "HistoryLimit"),
            name: "History snapshots kept (one history for all tabs)",
            tooltip: "Older snapshots are dropped. Also set from the history panel's footer.",
            type: "number", defaultValue: 100, attrs: { min: 1, max: 500, step: 1 }, sortOrder: 680,
            onChange: panelApply(PREF.historyLimit),
        },
        // ── Docking (the viewer as a panel of the page; imageViewer_mixinPageDock.js) ──
        {
            id: PREF.dockSide, category: sec("Docking", "Side"),
            name: "Viewer placement",
            tooltip: "Floating: the viewer sits over the canvas. Docked: it is a panel of its own " +
                     "beside the canvas, which gets the rest of the window, so ComfyUI's side panels " +
                     "still open next to it. Also switched from the viewer's header button and its " +
                     "layout menu.",
            type: "combo", defaultValue: "",
            options: opts([["", "Floating"], ["right", "Docked right"], ["left", "Docked left"],
                           ["bottom", "Docked bottom"]]),
            sortOrder: 670, onChange: panelApply(PREF.dockSide),
        },
        {
            id: PREF.dockWidth, category: sec("Docking", "Width"),
            name: "Docked width (left / right)",
            tooltip: "In pixels. Also set by dragging the docked viewer's inner edge.",
            type: "number", defaultValue: 520, attrs: { min: 240, max: 4000, step: 10 }, sortOrder: 660,
            onChange: panelApply(PREF.dockWidth),
        },
        {
            id: PREF.dockHeight, category: sec("Docking", "Height"),
            name: "Docked height (bottom)",
            tooltip: "In pixels. Also set by dragging the docked viewer's top edge.",
            type: "number", defaultValue: 360, attrs: { min: 240, max: 4000, step: 10 }, sortOrder: 650,
            onChange: panelApply(PREF.dockHeight),
        },
        {
            // Read at each undock (imageViewer_mixinUI.js toggleUndock, _popoutFeatures).
            id: PREF.undockAs, category: sec("Docking", "UndockOpenAs"),
            name: "Undock opens the viewer in",
            tooltip: "Window: a window of its own, without a tab strip, so the browser will not let " +
                     "it be dragged into another window. Tab: a browser tab next to ComfyUI, which " +
                     "can be dragged out into a window of its own or into any other window of this " +
                     "browser, like any tab. While the viewer's tab is in front of ComfyUI's in the " +
                     "same window, ComfyUI's tab is in the background and the browser runs it slower.",
            type: "combo", defaultValue: "window",
            options: opts([["window", "A window of its own"], ["tab", "A browser tab"]]),
            sortOrder: 645,
        },
        {
            // Which side the header button docks to: the last one used. State, not a choice.
            id: PREF.dockLastSide, category: sec("Docking", "LastSide"),
            name: "Last docked side", type: "hidden", defaultValue: "right",
        },
        // ── Colours (imageViewer_theme.js) ──
        {
            id: PREF.colourPreset, category: sec("Colours", "Preset"),
            name: "Colour preset",
            tooltip: "Sets every colour below at once, for the whole viewer (panels, bars, the Edit page, Paint, " +
                     "Dependencies). Follow ComfyUI takes them from ComfyUI's own colour palette (Appearance) " +
                     "and changes with it. The colours stay editable; changed by hand, this reads Custom.",
            type: "combo", defaultValue: COMFY,
            options: opts([[COMFY, COMFY_NAME], ...Object.entries(PRESETS).map(([k, p]) => [k, p.name]), ["custom", "Custom"]]),
            sortOrder: 646, onChange: (value, old) => { applyPreset(value, old); panelApply(PREF.colourPreset)(value); },
        },
        {
            // Once "Follow ComfyUI" became the default: whether a preset kept from
            // before (Paint, the old default) was moved to it. State, not a choice.
            id: PREF.colourFollowed, category: sec("Colours", "FollowSet"),
            name: "Colour preset moved to Follow ComfyUI", type: "hidden", defaultValue: false,
        },
        {
            id: PREF.colourScope, category: sec("Colours", "Scope"),
            name: "Use the colours",
            tooltip: "The Edit page's own colours (timeline, tracks, clips) are always used. The rest " +
                     "(panels, title bars, bars, buttons, Paint, Dependencies) everywhere in the viewer, or " +
                     "on the Edit page only - while a cut's tab is up.",
            type: "combo", defaultValue: "all",
            options: opts([["edit", "On the Edit page"], ["all", "Everywhere in the viewer"]]),
            sortOrder: 645, onChange: panelApply(PREF.colourScope),
        },
        ...THEME.map((t, i) => ({
            id: t.id, category: sec("Colours", t.id.slice(P.length + "Colours.".length)),
            name: t.name, type: "color", defaultValue: t.def, noReset: true,
            ...(t.tip ? { tooltip: t.tip } : {}),
            sortOrder: 644 - i, onChange: (value, old) => { panelApply(t.id)(value); colourChanged(old); },
        })),
        {
            id: PREF.colourReset, category: sec("Colours", "Reset"),
            name: "Back to the preset's colours", inline: true,
            tooltip: "Every colour back to the preset's: ComfyUI's while following it, Paint's when the preset is Custom.",
            type: () => renderColourReset(),
            defaultValue: "", sortOrder: 620,
        },
        // ── Annotate ──
        {
            id: PREF.annotColor, category: sec("Annotate", "Color"),
            name: "Pen colour", type: "color", defaultValue: "ff3b30", sortOrder: 600,
            onChange: panelApply(PREF.annotColor),
        },
        {
            id: PREF.annotSize, category: sec("Annotate", "BrushSize"),
            name: "Pen size (px)", type: "number", defaultValue: 0,
            tooltip: "0: sized to the picture, so a stroke reads the same on a 512 px image and a 4K one.",
            attrs: { min: 0, max: 200, step: 1 }, sortOrder: 590,
            onChange: panelApply(PREF.annotSize),
        },
        {
            id: PREF.annotTextSize, category: sec("Annotate", "TextSize"),
            name: "Text size (px)", type: "number", defaultValue: 0,
            tooltip: "0: sized to the picture.",
            attrs: { min: 0, max: 400, step: 1 }, sortOrder: 580,
            onChange: panelApply(PREF.annotTextSize),
        },
        // ── 3D ──
        {
            id: PREF.grid3d, category: sec("3D", "Grid"),
            name: "Grid", type: "combo", defaultValue: "comfy",
            options: opts([["comfy", "Follow ComfyUI"], ["on", "On"], ["off", "Off"]]),
            tooltip: "Whether a 3D tab opens with its ground grid shown. Follow ComfyUI: as Settings → 3D → Initial Grid Visibility.",
            sortOrder: 500,
        },
        {
            id: PREF.material3d, category: sec("3D", "Material"),
            name: "Shading", type: "combo", defaultValue: "original",
            options: opts(SHADING_MODES.filter(([v]) => v !== "pathtraced")),
            tooltip: "How a 3D tab opens. The 3D toolbar still switches it.",
            sortOrder: 490,
        },
        {
            id: PREF.background3d, category: sec("3D", "Background"),
            name: "Background", type: "combo", defaultValue: "grey",
            options: opts([["grey", "Grey"], ["black", "Black"], ["gradient", "Gradient"]]),
            tooltip: "What the 3D view is drawn over. Grey is ComfyUI's own 3D background colour. A world's sky still shows over it. Also in the 3D View menu.",
            sortOrder: 485, onChange: panelApply(PREF.background3d),
        },
        // ── Previz ──
        {
            id: PREF.sceneFps, category: sec("Previz", "FPS"),
            name: "New shot: frame rate", type: "number", defaultValue: S.DEFAULT_FPS,
            attrs: { min: 1, max: 240, step: 1 }, sortOrder: 400, onChange: applySceneDefaults,
        },
        {
            id: PREF.sceneLength, category: sec("Previz", "Length"),
            name: "New shot: length (frames)", type: "number", defaultValue: S.DEFAULT_LENGTH,
            attrs: { min: 1, max: 100000, step: 1 }, sortOrder: 390, onChange: applySceneDefaults,
        },
        {
            id: PREF.cameraRes, category: sec("Previz", "CameraResolution"),
            name: "New camera: resolution", type: "combo",
            defaultValue: S.DEFAULT_RESOLUTION.join("x"), options: opts(RESOLUTIONS),
            sortOrder: 380, onChange: applySceneDefaults,
        },
        {
            id: PREF.renderFormat, category: sec("Previz", "RenderFormat"),
            name: "Format", type: "combo", defaultValue: S.RENDER_DEFAULTS.format,
            options: opts([["mp4", "MP4"], ["mov", "MOV"], ["webm", "WebM"], ["png", "PNG sequence"]]),
            sortOrder: 370, onChange: applySceneDefaults,
        },
        {
            id: PREF.renderQuality, category: sec("Previz", "RenderQuality"),
            name: "Quality", type: "combo", defaultValue: S.RENDER_DEFAULTS.quality,
            options: opts([["high", "High"], ["medium", "Medium"], ["low", "Low"]]),
            sortOrder: 360, onChange: applySceneDefaults,
        },
        {
            id: PREF.renderScale, category: sec("Previz", "RenderScale"),
            name: "Scale", type: "combo", defaultValue: String(S.RENDER_DEFAULTS.scale),
            options: opts([25, 50, 75, 100, 150, 200].map((v) => [String(v), `${v}%`])),
            sortOrder: 350, onChange: applySceneDefaults,
        },
        {
            id: PREF.renderAA, category: sec("Previz", "RenderAA"),
            name: "Anti-aliasing", type: "combo", defaultValue: String(S.RENDER_DEFAULTS.aa),
            options: opts([["1", "Off"], ["2", "2×"], ["4", "4×"]]),
            sortOrder: 340, onChange: applySceneDefaults,
        },
        {
            id: PREF.renderBg, category: sec("Previz", "RenderBackground"),
            name: "Background", type: "combo", defaultValue: S.RENDER_DEFAULTS.background,
            options: opts([["viewer", "As the viewport"], ["color", "Colour"], ["transparent", "Transparent"]]),
            sortOrder: 330, onChange: applySceneDefaults,
        },
        {
            id: PREF.renderColor, category: sec("Previz", "RenderColor"),
            name: "Background colour", type: "color",
            defaultValue: S.RENDER_DEFAULTS.color.replace(/^#/, ""),
            sortOrder: 320, onChange: applySceneDefaults,
        },
        // ── Experimental ──
        {
            id: PREF.atlasMove, category: sec("Experimental", "AtlasCameraMove"),
            name: "Atlas camera move (paid, untested)",
            tooltip: "Shows the \"Atlas move\" button in the Previz panel: World Labs paints views along a keyframed " +
                     "camera. It costs World Labs credits and has not had a real run yet, so it is off. agentY " +
                     "must have it on too ([atlas] camera_move_enabled).",
            type: "boolean", defaultValue: false, sortOrder: 10,
        },
    ];
}

/** The rows that draw themselves on the page (they keep nothing in the setting). */
const CUSTOM_ROWS = () => ({
    [PREF.folders]: renderFolderEditor,
    [PREF.paintWorkflows]: renderPaintWorkflowEditor,
    [PREF.ocioConfig]: renderOcioConfigEditor,
    [PREF.colourReset]: renderColourReset,
});

/** The whole page (imageViewer_settingsPage.js), drawn for ComfyUI's dialog. */
export function renderViewerSettingsPage(store) {
    const s = store || {
        get: (id) => pref(id),
        set: (id, v) => app.extensionManager.setting.set(id, v),
    };
    return renderSettingsPage({
        defs: defs().filter((d) => d.type !== "hidden"),
        idOf: (k) => PREF[k],
        themeIds: THEME.map((t) => t.id),
        store: s,
        custom: CUSTOM_ROWS(),
    });
}

/** The `settings` array for registerExtension: ONE entry ComfyUI shows (the page),
 *  every setting it draws registered as hidden, so they keep their ids, defaults,
 *  onChange and the per-user file exactly as before. */
export function viewerSettings(getPanel) {
    if (getPanel) _getPanel = getPanel;
    const list = defs().map((d) => ({ ...d, type: "hidden" }));
    list.unshift({
        // ComfyUI's own search goes by name: every row's name is in it, so a search there
        // still finds the viewer (the page then narrows to it). The label itself is not shown.
        id: PREF.page, category: [CAT, "Viewer", "Page"],
        name: "Image Viewer: " + defs().filter((d) => d.type !== "hidden").map((d) => d.name).join(" · "),
        type: () => renderViewerSettingsPage(), defaultValue: "", sortOrder: 2000,
    });
    for (const d of list) {
        DEFAULTS[d.id] = d.defaultValue;
        if (d.id === PREF.page || d.id === PREF.folders || d.id === PREF.colourReset ||
            d.id === PREF.paintWorkflows || d.id === PREF.ocioConfig) continue;   // not settings: the page, a list on the server, a button
        // Every change is also written to the per-user file (see below).
        const own = d.onChange;
        d.onChange = (value, old) => {
            if (own) own(value, old);
            keepForUser(d.id, value);
        };
    }
    return list;
}
// Defaults are known before registration too (pref() falls back to them).
for (const d of defs()) DEFAULTS[d.id] = d.defaultValue;

// ── Kept per user, not per ComfyUI user directory ────────────────────────────
//
// ComfyUI stores settings in its user directory, and a launcher can give every
// project its own (AYON does), so a setting changed in one project would be at
// its default in the next. The server keeps the viewer's settings in one file
// per OS user (viewer_settings.py): loaded here at startup and laid over
// ComfyUI's values, and written back on every change. ComfyUI's dialog stays
// the place they are edited.

let _userSync = false;        // true once the startup load is done: changes are written from then
const _pending = {};
let _pendingTimer = null;

function keepForUser(id, value) {
    if (!_userSync || value === undefined) return;
    _pending[id] = value;
    if (_pendingTimer) return;
    _pendingTimer = setTimeout(flushUserSettings, 300);
}

async function flushUserSettings() {
    _pendingTimer = null;
    const values = { ..._pending };
    for (const k of Object.keys(_pending)) delete _pending[k];
    if (!Object.keys(values).length) return;
    try {
        const res = await api.fetchApi("/imageviewer/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ values }),
        });
        // 404: a ComfyUI still running the viewer's previous version. The
        // settings then live in ComfyUI's own store only, as before.
        if (!res.ok && res.status !== 404) console.warn("[ImageViewer] settings not saved for the user:", res.status);
    } catch (e) {
        console.warn("[ImageViewer] settings not saved for the user", e);
    }
}

async function loadUserSettings() {
    let stored = null;
    try {
        const res = await api.fetchApi("/imageviewer/settings", { cache: "no-store" });
        if (res.ok) stored = (await res.json()).values;
    } catch (e) { /* server without the route, or unreachable */ }
    if (!stored || typeof stored !== "object") return;

    const seed = {};
    for (const id of Object.keys(DEFAULTS)) {
        if (id === PREF.page || id === PREF.folders || id === PREF.paintWorkflows || id === PREF.colourReset ||
            id === PREF.ocioConfig) continue;
        const here = pref(id);
        if (id in stored) {
            // The user's file wins over what this ComfyUI user directory holds.
            if (stored[id] !== here) {
                try { await app.extensionManager.setting.set(id, stored[id]); }
                catch (e) { console.warn(`[ImageViewer] could not apply ${id}`, e); }
            }
        } else if (here !== DEFAULTS[id]) {
            // Changed here before the file existed (or before it knew this
            // setting): take it over rather than lose it.
            seed[id] = here;
        }
    }
    if (Object.keys(seed).length) {
        Object.assign(_pending, seed);
        await flushUserSettings();
    }
}

/** Called once ComfyUI's settings have loaded, before the panel is built. */
export async function applyStartupPrefs() {
    await loadUserSettings();
    _userSync = true;
    await followComfyOnce();
    applySceneDefaults();
}

/** "Follow ComfyUI" is the default since 2026-11-10 (Sebastian: "make Follow ComfyUI
 *  the default"). Paint was the default before it, and a viewer that kept "Paint"
 *  (Reset colours writes the preset) would never see the new default: once, a
 *  kept Paint whose colours are Paint's own is moved to it. Picked again, Paint stays. */
async function followComfyOnce() {
    if (pref(PREF.colourFollowed)) return;
    try {
        const values = {};
        for (const t of THEME) values[t.id] = pref(t.id);
        if (pref(PREF.colourPreset) === "paint" && matchPreset(values) === "paint") {
            await app.extensionManager.setting.set(PREF.colourPreset, COMFY);
        }
        await app.extensionManager.setting.set(PREF.colourFollowed, true);
    } catch (e) { console.warn("[ImageViewer] colour preset not moved to Follow ComfyUI", e); }
}

// ── The panel side ───────────────────────────────────────────────────────────
// A mixin like the others: one flat object of methods on the panel.

export const PrefsMixin = {
    ...makeThemeMixin(pref, comfyColours, followComfy),

    /** The defaults the panel starts from, before any saved state is restored. */
    _applyStartupViewerPrefs() {
        this._setFpsUi(Math.max(1, Number(pref(PREF.fps)) || 25));
        this._setLoopUi(pref(PREF.loop));
        this.showOverlays = !!pref(PREF.showInfo);
        this._hiddenOverlays = parseHiddenOverlays(pref(PREF.hiddenOverlays));
        this.historyLimit = Number(pref(PREF.historyLimit)) || this.historyLimit;
        this._themeApply();
    },

    _setLoopUi(mode) {
        this.loopMode = ["loop", "ping-pong", "once"].includes(mode) ? mode : "loop";
        const sel = this.shadowRoot && this.shadowRoot.getElementById("loop-sel");
        if (sel) sel.value = this.loopMode;
    },

    /** A setting changed in Settings → ComfyUI Image Viewer while the panel is up. */
    applyViewerPref(id, value) {
        if (!this.container) return;              // still starting; it reads them itself
        if (THEME_IDS.has(id)) {
            // Following ComfyUI, the rows only show its colours (followComfy wrote them).
            return pref(PREF.colourPreset) === COMFY ? undefined : this._themeApply();
        }
        switch (id) {
            case PREF.colourPreset:
                return this._themeApply();
            case PREF.colourScope:
                return this._themeSync();
            case PREF.background3d: {
                // The 3D view, if one is up (a new one reads the setting itself).
                const v = this._model3d;
                if (v && v.setBackdrop) v.setBackdrop(value);
                return;
            }
            case PREF.fps:
                // A video or a previz shot has its own rate; it is the image
                // sequences' default that changed.
                if (this._videoMode || (this.isPrevizTab && this.isPrevizTab())) {
                    if (this._savedFps != null) this._savedFps = Number(value) || 25;
                    return;
                }
                this._setFpsUi(Math.max(1, Number(value) || 25));
                if (this.isPlaying) { this.stop(); this.play(); }
                return;
            case PREF.loop:
                return this._setLoopUi(value);
            case PREF.showInfo:
                if (!!value !== !!this.showOverlays) this.toggleOverlays(!!value);
                return;
            case PREF.historyLimit:
                if (Number(value) !== this.historyLimit) this.setHistoryLimit(value);
                return;
            case PREF.browserFold:
                if (!!value !== !!this._browserFold && this.toggleBrowserFold) this.toggleBrowserFold(!!value);
                return;
            case PREF.browserKinds:
                if (this.browserKindSel && prefKinds() !== (this._browserKinds || "")) {
                    this.browserKindSel.value = prefKinds();
                    this._browserFilterChanged({ now: true });
                }
                return;
            case PREF.dockSide:
                if (this.setPageDock && String(value || "") !== this.pageDockSide()) {
                    this.setPageDock(String(value || ""), { save: false });
                }
                return;
            case PREF.dockWidth:
            case PREF.dockHeight:
                if (this._pageDockSync && this.pageDockSide()) {
                    this._pageDockSync();
                    this._pageDockLaidOut();
                }
                return;
            case PREF.annotColor:
                if (this._annot) this._annot.color = prefColor(PREF.annotColor);
                if (this._annotSetColor && this._annotSwatches) this._annotSetColor(this._annot.color);
                return;
            case PREF.annotSize:
            case PREF.annotTextSize:
                if (this._annot) {
                    this._annotApplySizePrefs();
                    if (this._annotPanel && this._annotBuildPanel && this._annotPanel.isConnected) this._annotBuildPanel();
                }
                return;
        }
    },

    _annotApplySizePrefs() {
        const size = Number(pref(PREF.annotSize)) || 0;
        const text = Number(pref(PREF.annotTextSize)) || 0;
        if (size > 0) this._annot.size = size;
        if (text > 0) this._annot.textSize = text;
        // Either one set by hand stops the picture-relative sizing.
        this._annot.userSized = size > 0 || text > 0;
    },

    /** The compare layout a fresh compare opens in. */
    _prefCompareMode() {
        const m = pref(PREF.compareMode);
        return ["vertical", "horizontal", "contact"].includes(m) ? m : "vertical";
    },
};

// ── Colours: presets, and one button that puts every colour back ─────────────

let _presetWriting = false;    // the preset's own writes are not changes "by hand"

/** Every colour setting to preset k's. */
async function writePreset(k) {
    const p = PRESETS[k];
    if (!p) return;
    _presetWriting = true;
    try {
        for (const t of THEME) {
            if (String(pref(t.id)).replace(/^#/, "").toLowerCase() !== p.values[t.key]) {
                await app.extensionManager.setting.set(t.id, p.values[t.key]);
            }
        }
    } finally { _presetWriting = false; }
}

/** ComfyUI's palette as the viewer's colours, read off the main window's page. */
function comfyColours() {
    let canvas = null;
    try { canvas = app.canvas && app.canvas.clear_background_color; } catch (e) { /* no canvas yet */ }
    try { return readComfyColours(document, canvas); } catch (e) { return null; }
}

/** Following ComfyUI: its colours into the colour rows, so that Settings shows
 *  them and a change by hand starts from them (and makes the preset Custom). */
let _following = Promise.resolve();
let _followSig = "";
function followComfy(values) {
    if (!_userSync) return;
    const sig = JSON.stringify(values);
    if (sig === _followSig) return;
    _followSig = sig;
    _following = _following.then(async () => {
        if (pref(PREF.colourPreset) !== COMFY) return;
        _presetWriting = true;
        try {
            for (const t of THEME) {
                if (String(pref(t.id)).replace(/^#/, "").toLowerCase() !== values[t.key]) {
                    await app.extensionManager.setting.set(t.id, values[t.key]);
                }
            }
        } finally { _presetWriting = false; }
    }).catch((e) => console.warn("[ImageViewer] ComfyUI's colours not written", e));
}

/** The preset picked: write its colours. ComfyUI also calls this at load (old
 *  undefined), and the user's file sets it at startup: neither writes. */
function applyPreset(value, old) {
    if (old === undefined || value === old || !PRESETS[value] || _presetWriting || !_userSync) return;
    writePreset(value).catch((e) => console.warn("[ImageViewer] colour preset not applied", e));
}

/** A colour changed by hand: the preset says which one these are now, or Custom. */
function colourChanged(old) {
    if (old === undefined || _presetWriting || !_userSync) return;
    const values = {};
    for (const t of THEME) values[t.id] = pref(t.id);
    const k = matchPreset(values);
    if (pref(PREF.colourPreset) === k) return;
    _presetWriting = true;
    Promise.resolve(app.extensionManager.setting.set(PREF.colourPreset, k))
        .catch(() => {}).finally(() => { _presetWriting = false; });
}

function renderColourReset() {
    const note = h("span", { className: "imageviewer-roots-note" });
    const btn = h("button", {
        title: "Every colour above back to the preset's (ComfyUI's when following it, Paint's when the preset is Custom).",
        onclick: async () => {
            btn.disabled = true;
            try {
                const now = pref(PREF.colourPreset);
                if (now === COMFY) {
                    _followSig = "";
                    const c = comfyColours();
                    if (c) { followComfy(c); await _following; }
                } else {
                    const k = PRESETS[now] ? now : "paint";
                    await writePreset(k);
                    await app.extensionManager.setting.set(PREF.colourPreset, k);
                }
                note.textContent = "Done.";
            } catch (e) {
                note.textContent = `Not all were reset: ${e && e.message ? e.message : e}`;
            }
            btn.disabled = false;
        },
    }, "Reset colours");
    return h("div", { className: "imageviewer-roots", style: "flex-direction:row; align-items:center; min-width:0" },
             h("style", { textContent: CSS }), btn, note);
}

// ── The folder editor ────────────────────────────────────────────────────────
//
// Rendered by ComfyUI's settings dialog through the setting's `type` function.
// The dialog throws the element away whenever it re-renders, so everything it
// shows comes from the server each time.

const CSS = `
.imageviewer-roots { display:flex; flex-direction:column; gap:8px; width:100%; min-width:320px;
    font-size:13px; color:#e6e8ec; }
.imageviewer-roots-h { font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:#9aa0aa; margin-top:6px; }
.imageviewer-roots-list { display:flex; flex-direction:column; gap:3px; }
.imageviewer-roots-row { display:flex; align-items:center; gap:8px; padding:4px 8px; border-radius:4px;
    background:#161a20; border:1px solid #2c313b; border-radius:7px; }
.imageviewer-roots-row.imageviewer-roots-fixed { opacity:.7; }
.imageviewer-roots-path { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
    font-family:ui-monospace, Consolas, monospace; font-size:12px; direction:rtl; text-align:left; }
.imageviewer-roots-label { opacity:.6; font-size:11px; white-space:nowrap; }
.imageviewer-roots-bad { color:#e5c07b; font-size:11px; white-space:nowrap; }
.imageviewer-roots button { background:#1e2128; color:#e6e8ec; cursor:pointer;
    border:1px solid #2c313b; border-radius:7px; padding:5px 12px; font-size:12px; }
.imageviewer-roots button:hover:not(:disabled) { border-color:#6f97ff; }
.imageviewer-roots button:disabled { opacity:.4; cursor:default; }
.imageviewer-roots button.imageviewer-roots-x { padding:1px 7px; }
.imageviewer-roots-add { display:flex; gap:6px; }
.imageviewer-roots-add select { flex:1; min-width:0; background:#161a20; color:inherit; outline:none;
    border:1px solid #2c313b; border-radius:7px; padding:6px 9px; font-size:12px; }
.imageviewer-roots-add input { flex:1; min-width:0; background:#161a20; color:inherit; outline:none;
    border:1px solid #2c313b; border-radius:7px; padding:6px 9px;
    font-family:ui-monospace, Consolas, monospace; font-size:12px; }
.imageviewer-roots-note { font-size:11.5px; color:#9aa0aa; line-height:1.45; }
.imageviewer-roots-err { font-size:12px; color:#e5736f; white-space:pre-wrap; }
.imageviewer-roots-pick { border:1px solid #2c313b; border-radius:7px; background:#161a20; padding:6px;
    display:flex; flex-direction:column; gap:6px; }
.imageviewer-roots-pick-bar { display:flex; gap:6px; align-items:center; }
.imageviewer-roots-pick-list { max-height:220px; overflow:auto; display:flex; flex-direction:column; }
.imageviewer-roots-pick-item { padding:3px 6px; cursor:pointer; border-radius:3px; white-space:nowrap;
    overflow:hidden; text-overflow:ellipsis; }
.imageviewer-roots-pick-item:hover { background:#262b34; color:#6f97ff; }
.imageviewer-pwf-row { display:flex; flex-direction:column; gap:6px; padding:8px 10px; border-radius:7px;
    background:#161a20; border:1px solid #2c313b; }
.imageviewer-pwf-line { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
.imageviewer-pwf-name { min-width:150px; font-weight:600; font-size:12.5px; }
.imageviewer-pwf-line select { flex:1; min-width:180px; background:#1e2128; color:inherit; outline:none;
    border:1px solid #2c313b; border-radius:7px; padding:5px 8px; font-size:12px; }
.imageviewer-pwf-status { font-size:11px; opacity:.75; line-height:1.4; }
.imageviewer-pwf-status.imageviewer-pwf-warn { color:#e5c07b; opacity:1; }
`;

function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
        if (k === "style") el.style.cssText = v;
        else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
        else if (k in el) el[k] = v;
        else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
}

async function rootsCall(path, body) {
    const res = await api.fetchApi(path, body === undefined ? {} : {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* not JSON */ }
    if (res.status === 404 && !data) {
        throw new Error("This ComfyUI is still running the viewer's previous version. Restart ComfyUI once to change this here.");
    }
    if (!res.ok) throw new Error((data && data.error) || `${res.status} ${res.statusText}`);
    return data;
}

function badge(status) {
    if (status === "ok") return null;
    return h("span", { className: "imageviewer-roots-bad",
                       title: "Not reachable right now: a drive not mounted, or a typo." },
             status === "missing" ? "not found" : "invalid");
}

function renderFolderEditor() {
    const root = h("div", { className: "imageviewer-roots" }, h("style", { textContent: CSS }));
    const body = h("div", { className: "imageviewer-roots-note" }, "Reading the folder list…");
    root.append(body);

    let state = null;          // the server's last answer
    let picker = null;         // the open folder picker, if any

    const err = h("div", { className: "imageviewer-roots-err" });
    const showError = (e) => { err.textContent = e ? (e.message || String(e)) : ""; };

    const save = async (entries) => {
        showError(null);
        try {
            state = await rootsCall("/imageviewer/roots", { entries });
            draw();
            refreshPanelBrowser();
        } catch (e) { showError(e); }
    };

    const row = (path, { label, status, fixed, onRemove }) => h("div",
        { className: `imageviewer-roots-row${fixed ? " imageviewer-roots-fixed" : ""}`, title: path },
        h("span", { className: "imageviewer-roots-path" }, h("bdi", {}, path)),
        badge(status),
        label ? h("span", { className: "imageviewer-roots-label" }, label) : null,
        onRemove ? h("button", { className: "imageviewer-roots-x", title: "Remove this folder", disabled: !state.editable,
                                 onclick: onRemove }, "✕") : null);

    function draw() {
        body.replaceChildren();
        body.className = "";
        const entries = state.file_entries.map((e) => e.entry);
        const input = h("input", { type: "text", placeholder: "Folder path, e.g. W:\\projects or \\\\server\\share",
                                   disabled: !state.editable, spellcheck: false });
        const add = () => {
            const v = input.value.trim();
            if (v) save([...entries, v]);
        };
        input.addEventListener("keydown", (e) => {
            e.stopPropagation();                 // keep ComfyUI's hotkeys out of the field
            if (e.key === "Enter") { e.preventDefault(); add(); }
        });
        const pickSlot = h("div");
        const browseBtn = h("button", { disabled: !state.editable, title: "Pick a folder on the ComfyUI machine",
                                        onclick: () => {
                                            if (picker) { picker.remove(); picker = null; return; }
                                            picker = folderPicker(input.value.trim(), (p) => {
                                                picker.remove(); picker = null;
                                                save([...entries, p]);
                                            });
                                            pickSlot.append(picker);
                                        } }, "Browse…");
        body.append(
            h("div", { className: "imageviewer-roots-h" }, "Added folders — each with all its subfolders"),
            state.file_entries.length
                ? h("div", { className: "imageviewer-roots-list" }, state.file_entries.map((e, i) => row(e.path, {
                    status: e.status, label: e.entry !== e.path ? e.entry : "",
                    onRemove: () => save(entries.filter((_, j) => j !== i)),
                })))
                : h("div", { className: "imageviewer-roots-note" }, "None yet."),
            h("div", { className: "imageviewer-roots-add" }, input, browseBtn,
              h("button", { disabled: !state.editable, onclick: add }, "Add")),
            pickSlot,
            err,
        );
        if (state.env.length) {
            body.append(
                h("div", { className: "imageviewer-roots-h" }, `From ${state.env_var}`),
                h("div", { className: "imageviewer-roots-list" }, state.env.map((e) =>
                    row(e.path, { status: e.status, fixed: true, label: "environment" }))),
            );
        }
        body.append(
            h("div", { className: "imageviewer-roots-h" }, "Always"),
            h("div", { className: "imageviewer-roots-list" }, state.comfy.map((e) =>
                row(e.path, { status: e.status, fixed: true, label: e.label }))),
            h("div", { className: "imageviewer-roots-note" },
              state.editable
                  ? `A folder allows everything inside it, at any depth. Saved on the ComfyUI machine in ` +
                    `${state.file}. Takes effect at once; no restart.`
                  : state.reason),
        );
    }

    rootsCall("/imageviewer/roots")
        .then((data) => { state = data; draw(); })
        .catch((e) => { body.className = "imageviewer-roots-err"; body.textContent = `Could not read the folder list. ${e.message || e}`; });
    return root;
}

/** A folder tree of the ComfyUI machine (folders only), for picking one. */
function folderPicker(start, onPick) {
    const box = h("div", { className: "imageviewer-roots-pick" });
    const where = h("span", { className: "imageviewer-roots-path", style: "direction:ltr" });
    const up = h("button", { title: "Up one folder" }, "↑");
    const use = h("button", {}, "Use this folder");
    const list = h("div", { className: "imageviewer-roots-pick-list" });
    const err = h("div", { className: "imageviewer-roots-err" });
    box.append(h("div", { className: "imageviewer-roots-pick-bar" }, up, where, use), list, err);

    let current = null;
    const go = async (path) => {
        err.textContent = "";
        let data;
        try { data = await rootsCall("/imageviewer/roots/folders", { path }); }
        catch (e) {
            // A typed path that isn't a folder: start from the top instead.
            if (path) return go("");
            err.textContent = e.message || String(e);
            return;
        }
        current = data;
        where.textContent = data.path || "This computer";
        use.disabled = !data.path;
        up.disabled = data.parent === null || data.parent === undefined;
        list.replaceChildren(...(data.dirs.length
            ? data.dirs.map((d) => h("div", { className: "imageviewer-roots-pick-item", title: d.path,
                                               onclick: () => go(d.path) }, `📁 ${d.name}`))
            : [h("div", { className: "imageviewer-roots-note" }, "No folders inside.")]));
    };
    up.onclick = () => { if (current && current.parent != null) go(current.parent); };
    use.onclick = () => { if (current && current.path) onPick(current.path); };
    go(start || "");
    return box;
}

// ── The OCIO config ──────────────────────────────────────────────────────────
//
// Like the folder editor: the choice belongs to the ComfyUI machine (color_io.py keeps it in
// ~/.comfyui_image_viewer/ocio_config.txt), read with GET /imageviewer/ocio_config and changed with a POST
// there, which checks the config can be read before it is used. A change reaches Comp and the viewer's
// colour menu at once (`ocioConfigChanged` on the panel).
function renderOcioConfigEditor() {
    const root = h("div", { className: "imageviewer-roots" }, h("style", { textContent: CSS }));
    const body = h("div", { className: "imageviewer-roots-note" }, "Reading the OCIO config…");
    const err = h("div", { className: "imageviewer-roots-err" });
    root.append(body, err);
    let state = null;
    const save = async (config) => {
        err.textContent = "";
        try {
            state = await rootsCall("/imageviewer/ocio_config", { config });
            draw();
            const panel = _getPanel();
            if (panel && panel.ocioConfigChanged) panel.ocioConfigChanged();
        } catch (e) { err.textContent = e.message || String(e); }
    };
    function draw() {
        body.replaceChildren();
        body.className = "";
        const builtin = state.builtin || [];
        const isBuiltin = builtin.some((b) => b.value === state.chosen);
        const pick = h("select", { disabled: !state.editable || !state.ocio, title: "OpenColorIO's own configs" },
            h("option", { value: "" }, state.env ? "$OCIO (" + state.env + ")" : "Built-in default (nothing chosen)"),
            builtin.map((b) => h("option", { value: b.value }, b.label)),
            h("option", { value: "\u0001" }, "A .ocio file…"));
        pick.value = isBuiltin ? state.chosen : state.chosen ? "\u0001" : "";
        const input = h("input", { type: "text", placeholder: "Path of a .ocio file on the ComfyUI machine, e.g. W:\\pipeline\\ocio\\config.ocio",
                                   value: isBuiltin ? "" : state.chosen || "", disabled: !state.editable || !state.ocio, spellcheck: false });
        const fileRow = h("div", { className: "imageviewer-roots-add" }, input,
            h("button", { disabled: !state.editable || !state.ocio, onclick: () => { const v = input.value.trim(); if (v) save(v); } }, "Use"));
        const showFile = () => { fileRow.style.display = pick.value === "\u0001" ? "" : "none"; };
        pick.addEventListener("change", () => { showFile(); if (pick.value !== "\u0001") save(pick.value); else input.focus(); });
        input.addEventListener("keydown", (e) => {
            e.stopPropagation();                 // keep ComfyUI's hotkeys out of the field
            if (e.key === "Enter") { e.preventDefault(); const v = input.value.trim(); if (v) save(v); }
        });
        showFile();
        const inUse = state.available
            ? `In use: ${state.source === "settings" ? "the config chosen here" : state.source === "$OCIO" ? "$OCIO" : "the built-in default"}` +
              ` (${state.path}), ${state.colorspaces} colourspaces.`
            : "OpenColorIO is not installed on the ComfyUI machine: only sRGB and Linear are offered.";
        body.append(
            h("div", { className: "imageviewer-roots-add" }, pick),
            fileRow,
            h("div", { className: "imageviewer-roots-note" }, inUse),
            state.error ? h("div", { className: "imageviewer-roots-err" }, state.error) : null,
            h("div", { className: "imageviewer-roots-note" }, state.editable
                ? `Kept on the ComfyUI machine in ${state.file}. Takes effect at once; no restart.`
                : state.reason),
        );
    }
    rootsCall("/imageviewer/ocio_config").then((s) => { state = s; draw(); })
        .catch((e) => { body.textContent = ""; err.textContent = e.message || String(e); });
    return root;
}

function refreshPanelBrowser() {
    const panel = _getPanel();
    if (panel && panel._browserLoaded && panel.browseTo) {
        try { panel.browseTo(panel._browserDir, { force: true }); } catch (e) { /* not open */ }
    }
}

// ── The workflows of Paint's Generate ────────────────────────────────────────
//
// Like the folder editor: rendered by the settings dialog, everything read from the
// server each time (GET /imageviewer/paint/workflows), every change a POST there.

/** "3 (LoadImage)" for a slot of a graph, from /imageviewer/paint/workflows' `slots`. */
function slotText(slots) {
    if (!slots) return "";
    const p = [`picture in: node ${slots.image || "none"}`];
    if (slots.mask) p.push(`mask: node ${slots.mask}`);
    p.push(slots.prompt ? `prompt: node ${slots.prompt[0]}.${slots.prompt[1]}` : "no prompt");
    p.push(`result: node ${slots.output || "none"}`);
    if (slots.seeds && slots.seeds.length) p.push(`${slots.seeds.length} seed${slots.seeds.length > 1 ? "s" : ""} new each run`);
    return p.join(" · ");
}

function missingText(miss) {
    return (miss || []).map((m) => (m.kind === "model" ? `${m.what} (${m.folder})` : `node ${m.what}`)).join(", ");
}

/** The workflow name ComfyUI's tab bar shows for the canvas, else "canvas". */
function canvasWorkflowName() {
    try {
        const w = app.extensionManager && app.extensionManager.workflow && app.extensionManager.workflow.activeWorkflow;
        const n = w && (w.filename || w.path || w.key);
        if (n) return String(n).replace(/^.*[\\/]/, "").replace(/\.json$/i, "");
    } catch (_) { /* older frontend */ }
    return "canvas";
}

export function renderPaintWorkflowEditor() {
    const root = h("div", { className: "imageviewer-roots" }, h("style", { textContent: CSS }));
    const body = h("div", { className: "imageviewer-roots-note" }, "Reading the workflows…");
    const err = h("div", { className: "imageviewer-roots-err" });
    root.append(body);
    let state = null;
    const said = {};                      // action -> what the last change said (the slots found)

    const call = async (bodyJson) => {
        err.textContent = "";
        try {
            const data = await rootsCall("/imageviewer/paint/workflows", bodyJson);
            state = data;
            if (bodyJson.action && data.slots) said[bodyJson.action] = slotText(data.slots);
            const panel = _getPanel();
            if (panel) panel._paintWf = null;          // the Generate buttons ask again
            draw();
        } catch (e) { err.textContent = e.message || String(e); }
    };

    const fromCanvas = async (action) => {
        let p;
        try { p = await app.graphToPrompt(); }
        catch (e) { err.textContent = `The canvas could not be read: ${e.message || e}`; return; }
        await call({ action, graph: p && p.output ? p.output : p, name: canvasWorkflowName(), source: "canvas" });
    };

    const fromFile = (action) => {
        const inp = h("input", { type: "file", accept: ".json,application/json", style: "display:none" });
        inp.addEventListener("change", async () => {
            const f = inp.files && inp.files[0];
            inp.remove();
            if (!f) return;
            let graph;
            try { graph = JSON.parse(await f.text()); }
            catch (e) { err.textContent = `${f.name} is not JSON: ${e.message || e}`; return; }
            await call({ action, graph, name: f.name.replace(/\.json$/i, ""), source: "file" });
        });
        root.append(inp);
        inp.click();
    };

    function draw() {
        body.className = "";
        body.replaceChildren(h("div", { className: "imageviewer-roots-h" }, "What each Generate action runs"));
        for (const [a, info] of Object.entries(state.actions)) {
            const sel = h("select", { title: "The workflow this action runs" });
            for (const w of info.workflows) {
                sel.append(h("option", { value: w.id, textContent: w.label + (w.id === info.default ? " - default" : "")
                                                                  + (w.missing.length ? " - missing models" : "") }));
            }
            if (info.custom) sel.append(h("option", { value: "custom", textContent: `My workflow: ${info.custom.name || "custom"}` }));
            sel.append(h("option", { value: "agent", textContent: "agentY builds one (asks the agent)" }));
            sel.value = info.choice;
            sel.addEventListener("change", () => call({ action: a, choice: sel.value }));
            const chosen = info.choice === "custom" ? info.custom : info.workflows.find((w) => w.id === info.choice);
            const miss = chosen && chosen.missing && chosen.missing.length ? missingText(chosen.missing) : "";
            const lines = [];
            if (miss) {
                const offered = chosen.missing.every((m) => m.url);       // a built-in's model files: offered when it first runs
                lines.push(h("div", { className: "imageviewer-pwf-status imageviewer-pwf-warn" },
                             offered ? `Not on this machine: ${miss} - Paint offers to download them when it first runs` : `Not on this machine: ${miss}`));
            }
            if (info.custom) {
                const t = said[a] || slotText(info.custom.slots);
                lines.push(h("div", { className: "imageviewer-pwf-status" },
                             `Yours (${info.custom.source === "canvas" ? "from the canvas" : "from a file"}${info.custom.saved ? ", " + String(info.custom.saved).slice(0, 16).replace("T", " ") : ""}): ${t}`));
            }
            body.append(h("div", { className: "imageviewer-pwf-row" },
                h("div", { className: "imageviewer-pwf-line" },
                  h("span", { className: "imageviewer-pwf-name" }, info.label), sel),
                h("div", { className: "imageviewer-pwf-line" },
                  h("button", { title: "The workflow on the canvas now (as ComfyUI would queue it) becomes yours for this action",
                                onclick: () => fromCanvas(a) }, "Use the canvas"),
                  h("button", { title: "A workflow saved with Export (API)", onclick: () => fromFile(a) }, "Load API file…"),
                  info.custom ? h("button", { title: "Forget your own; the default is used again", onclick: () => call({ action: a, graph: null }) }, "Remove mine") : null),
                lines));
        }
        body.append(err, h("div", { className: "imageviewer-roots-note" },
            "Your own workflow needs a picture input and a result: name the nodes paint:image (Load Image), paint:mask (Load Image (as Mask), " +
            "optional - else the selection is the picture's alpha), paint:prompt (where the words go) and paint:output (Save / Preview Image); " +
            "without those names the first Load Image, the positive prompt and the last Save Image are taken. Seeds are new on every run. " +
            `Kept on the ComfyUI machine in ${state.folder}.`));
    }

    rootsCall("/imageviewer/paint/workflows")
        .then((data) => { state = data; draw(); })
        .catch((e) => { body.className = "imageviewer-roots-err"; body.textContent = `Could not read the workflows. ${e.message || e}`; });
    return root;
}
