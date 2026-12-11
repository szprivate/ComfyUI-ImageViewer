// imageViewer_nodeTools.js
// Node-side glue for every node type that owns a viewer tab, and for the two
// that also carry an in-viewer tool.
//
//     ImageViewerSend              – plain passthrough preview
//     ImageViewerRoto           – + roto_mask, then the input passed through
//     ImageViewerSAM3Collector  – + SAM3 point / box prompts
//
// The two tool nodes carry hidden STRING widgets that the viewer's tools write:
//     roto_data          – serialized roto layers                  (JSON)
//     sam3_positive      – normalized points [{x,y},...]           (JSON)
//     sam3_negative      – normalized points [{x,y},...]           (JSON)
//     sam3_box_positive  – normalized boxes [{x1,y1,x2,y2},...]    (JSON)
//     sam3_box_negative  – normalized boxes [{x1,y1,x2,y2},...]    (JSON)
//
// Their outputs are fixed and present from the moment the node is created.
// These used to be optional slots on ImageViewerSend that appeared once a
// tool had been used; a node that *is* the matte has nothing to reveal on
// demand, and having the slot there up front means you can wire the graph
// before drawing a single point.

import { app } from "../../scripts/app.js";
import { stateContextFromNodes, canvasStateNodes } from "./imageViewer_stateContext.js";
import { displayOrder, toDisplayValues, toDefinitionValues, shotOf, contextPrefix } from "./imageViewer_sendGroups.js";

export const IMAGE_VIEWER_SEND_NODE = "ImageViewerSend";
export const IMAGE_VIEWER_ROTO_NODE = "ImageViewerRoto";
export const IMAGE_VIEWER_SAM3_NODE = "ImageViewerSAM3Collector";
export const IMAGE_VIEWER_SCENE_NODE = "ImageViewerScene3D";

// Tool kind → node type. The SAM3 points and boxes tools share one collector.
export const TOOL_NODE_TYPES = { roto: IMAGE_VIEWER_ROTO_NODE, sam3: IMAGE_VIEWER_SAM3_NODE };
const TOOL_NODE_KINDS = { [IMAGE_VIEWER_ROTO_NODE]: "roto", [IMAGE_VIEWER_SAM3_NODE]: "sam3" };

// Every node type that pushes its input into a viewer tab.
const SOURCE_NODES = [IMAGE_VIEWER_SEND_NODE, IMAGE_VIEWER_ROTO_NODE, IMAGE_VIEWER_SAM3_NODE, IMAGE_VIEWER_SCENE_NODE];

export const ROTO_WIDGET = "roto_data";
export const SAM3_POS_WIDGET = "sam3_positive";
export const SAM3_NEG_WIDGET = "sam3_negative";
export const SAM3_BOX_POS_WIDGET = "sam3_box_positive";
export const SAM3_BOX_NEG_WIDGET = "sam3_box_negative";

export const SCENE_WIDGET = "scene_data";

const TOOL_WIDGETS = {
    scene: [SCENE_WIDGET],
    roto: [ROTO_WIDGET],
    sam3: [SAM3_POS_WIDGET, SAM3_NEG_WIDGET, SAM3_BOX_POS_WIDGET, SAM3_BOX_NEG_WIDGET],
};

// "save to ./output" toggle and the config widgets it shows/hides.
export const OUTPUT_TOGGLE = "save_to_output";
export const FORMAT_WIDGET = "file_format";
export const FPS_WIDGET    = "fps";
export const SEQUENCE_TOGGLE = "is_sequence";
export const SEQUENCE_WIDGETS = ["first_frame_number", "padding"];
// Per-format settings: each is shown only for the formats its definition lists
// (`imageviewer_formats`), and a menu is narrowed to that format's entries.
export const FORMAT_OPTION_WIDGETS = ["bit_depth", "compression", "quality", "compress_level", "codec", "alpha"];
const CODEC_WIDGET = "codec";
// Destutter's switch and the sensitivity it shows while on (any input, saving or not).
export const DESTUTTER_TOGGLE = "destutter";
export const DESTUTTER_WIDGETS = ["destutter_sensitivity"];
// Saving into the shot an AYON / agentY context node names (2026-12-11): shown only while the
// workflow has such a node and saving is on; then they stand in for filename_prefix.
export const CONTEXT_TOGGLE = "save_in_context";
export const CONTEXT_WIDGETS = ["path_key", "version", "suffix"];
const PREFIX_WIDGET = "filename_prefix";
export const OUTPUT_CFG_WIDGETS = [FORMAT_WIDGET, FPS_WIDGET, PREFIX_WIDGET,
                                   SEQUENCE_TOGGLE, ...SEQUENCE_WIDGETS,
                                   ...FORMAT_OPTION_WIDGETS, CONTEXT_TOGGLE, ...CONTEXT_WIDGETS];

export function isViewerSourceNode(node) {
    return !!node && SOURCE_NODES.includes(node.type);
}

/** "roto" | "sam3" for a tool node, else null. */
export function nodeToolKind(node) {
    return (node && TOOL_NODE_KINDS[node.type]) || null;
}

// Which file_format values are encoded as video. The real list is
// file_writer.VIDEO_EXTS, carried on the fps input spec in INPUT_TYPES, so
// adding a container backend-side needs no change here; this literal only covers
// a frontend talking to a server too old to send it.
const VIDEO_FORMATS_FALLBACK = ["mp4", "mov", "webm"];

// Read it off the node DEFINITION rather than the built widget: /object_info
// ships INPUT_TYPES verbatim, whereas the frontend rebuilds widget.options from
// a fixed set of keys (min/max/step/precision) and drops anything else.
function videoFormatsFromDef(nodeData) {
    const req  = nodeData && nodeData.input && nodeData.input.required;
    const spec = req && req.fps;
    const list = Array.isArray(spec) && spec[1] ? spec[1].imageviewer_video_formats : null;
    return (Array.isArray(list) && list.length) ? list : VIDEO_FORMATS_FALLBACK;
}

const normExt = (v) => String(v || "").toLowerCase().replace(/^\./, "");

/** The 3D formats (glb, obj, usd …) — from the fps spec, like the video list. */
function modelFormatsFromDef(nodeData) {
    const spec = nodeData && nodeData.input && nodeData.input.required && nodeData.input.required.fps;
    const list = Array.isArray(spec) && spec[1] ? spec[1].imageviewer_model_formats : null;
    return Array.isArray(list) ? list : [];
}

/** { widget: imageviewer_formats } for the per-format settings. A menu's is
 *  { format: [entries] }, a number's is [formats]. Read off the definition, for
 *  the reason given above videoFormatsFromDef. */
function formatOptionsFromDef(nodeData) {
    const opt = (nodeData && nodeData.input && nodeData.input.optional) || {};
    const out = {};
    for (const name of FORMAT_OPTION_WIDGETS) {
        const spec = opt[name];
        const formats = Array.isArray(spec) && spec[1] ? spec[1].imageviewer_formats : null;
        if (formats && typeof formats === "object") out[name] = formats;
    }
    return out;
}

/** What the codec's definition says of the codecs: which this install writes,
 *  each one's bit depths, and which keep alpha. Empty on an older server. */
function codecFactsFromDef(nodeData) {
    const opt = (nodeData && nodeData.input && nodeData.input.optional) || {};
    const spec = Array.isArray(opt.codec) && opt.codec[1] ? opt.codec[1] : {};
    return {
        available: spec.imageviewer_available && typeof spec.imageviewer_available === "object" ? spec.imageviewer_available : null,
        depths: spec.imageviewer_codec_depths && typeof spec.imageviewer_codec_depths === "object" ? spec.imageviewer_codec_depths : null,
        alpha: Array.isArray(spec.imageviewer_codec_alpha) ? spec.imageviewer_codec_alpha : null,
    };
}

/**
 * The per-format offer narrowed by the codec, for a film: the codec menu to
 * what this install writes, the bit depths to the codec's, and alpha only for
 * a codec that keeps it. *offer* is formatOptionFor's answer. Pure.
 */
export function narrowForCodec(name, offer, codecOffer, codecValue, facts) {
    if (!offer || !facts) return offer;
    const codecs = Array.isArray(codecOffer) ? codecOffer : [];
    if (name === CODEC_WIDGET) {
        if (!facts.available || !Array.isArray(offer)) return offer;
        const here = offer.filter((c) => facts.available[c] !== false);
        return here.length ? here : offer;
    }
    if (!codecs.length) return offer;                       // a still format
    const codec = codecs.includes(codecValue) ? codecValue : codecs[0];
    if (name === "bit_depth" && facts.depths && Array.isArray(offer)) {
        const d = facts.depths[codec];
        if (Array.isArray(d)) {
            const both = offer.filter((v) => d.includes(v));
            return both.length ? both : null;
        }
    }
    if (name === "alpha" && facts.alpha && !facts.alpha.includes(codec)) return null;
    return offer;
}

/** What a per-format setting offers for `format`: a menu's entries, `true` for
 *  a number that applies, `null` when the format has no use for it. */
function formatOptionFor(node, name, format) {
    const formats = (node && node._imageViewerFormatOptions || {})[name];
    const ext = normExt(format);
    if (!formats || !ext) return null;
    if (Array.isArray(formats)) return formats.some(v => normExt(v) === ext) ? true : null;
    const key = Object.keys(formats).find(k => normExt(k) === ext);
    return key ? formats[key] : null;
}

export function isModelFormat(node, format) {
    const list = (node && Array.isArray(node._imageViewerModelFormats)) ? node._imageViewerModelFormats : [];
    const ext = normExt(format);
    return ext !== "" && list.some(v => normExt(v) === ext);
}

export function isVideoFormat(node, format) {
    const list = (node && Array.isArray(node._imageViewerVideoFormats))
        ? node._imageViewerVideoFormats
        : VIDEO_FORMATS_FALLBACK;
    const ext = normExt(format);
    return ext !== "" && list.some(v => normExt(v) === ext);
}

// The two node renderers each ask in their own place whether a widget is
// hidden: the classic canvas reads `widget.hidden`, Nodes 2.0 reads
// `options.hidden` - and reads it from the widget store's state, which is what
// it watches, so the flag is written there when the widget has one. The
// widget's type is left alone: Nodes 2.0 picks a widget's component from the
// type it had when the node was built, and a placeholder type there would
// outlive the hiding.
function flagHidden(widget, hidden) {
    widget.hidden = hidden;
    const watched = widget._state && widget._state.options;
    if (watched) watched.hidden = hidden;
    if (widget.options && widget.options !== watched) widget.options.hidden = hidden;
}

// Fully hide a widget while keeping it serializable (values still reach backend).
function hideWidget(node, widget) {
    if (!widget) return;
    if (widget._imageViewerHidden) return;
    widget._imageViewerHidden = true;
    widget.origComputeSize = widget.computeSize;
    widget.computeSize = () => [0, -4]; // -4 cancels litegraph's per-widget gap
    flagHidden(widget, true);
    if (widget.element) {
        widget.element.style.display = "none";
        widget.element.style.visibility = "hidden";
    }
    if (Array.isArray(widget.linkedWidgets)) {
        for (const w of widget.linkedWidgets) hideWidget(node, w);
    }
}

/** True when a VIDEO is wired into the node: it keeps its own frame rate and sound, so fps is not asked for. */
export function hasVideoInput(node) {
    const links = node && node.graph && node.graph.links;
    for (const inp of (node && node.inputs) || []) {
        if (inp == null || inp.link == null) continue;
        const l = links && (typeof links.get === "function" ? links.get(inp.link) : links[inp.link]);
        if (String((l && l.type) || "").toUpperCase() === "VIDEO") return true;
    }
    return false;
}

export function getToolWidget(node, name) {
    if (!node || !node.widgets) return null;
    return node.widgets.find((w) => w.name === name) || null;
}

// Reversibly collapse/restore a widget (unlike hideWidget, which is permanent).
// Collapsed widgets keep their value and serialize normally; they just take no
// space and don't draw.
function setWidgetVisible(node, widget, visible) {
    if (!widget) return;
    if (visible) {
        if (!widget._imageViewerCollapsed) return;
        widget._imageViewerCollapsed = false;
        widget.computeSize = widget._imageViewerOrigComputeSize;
        flagHidden(widget, false);
        if (widget.element) { widget.element.style.display = ""; widget.element.style.visibility = ""; }
    } else {
        if (widget._imageViewerCollapsed) return;
        widget._imageViewerCollapsed        = true;
        widget._imageViewerOrigComputeSize  = widget.computeSize;
        widget.computeSize = () => [0, -4];   // -4 cancels litegraph's per-widget gap
        flagHidden(widget, true);             // litegraph's draw loop skips hidden widgets
        if (widget.element) { widget.element.style.display = "none"; widget.element.style.visibility = "hidden"; }
    }
}

export function readToolStore(node, name, fallback) {
    const w = getToolWidget(node, name);
    if (!w) return fallback;
    const v = w.value;
    if (v === undefined || v === null || v === "") return fallback;
    return v;
}

// Write a JSON-able value into a hidden widget.
export function writeToolStore(node, name, value) {
    const w = getToolWidget(node, name);
    if (!w) return;
    w.value = typeof value === "string" ? value : JSON.stringify(value);
    node.setDirtyCanvas?.(true, true);
}

// ── viewer tab keys ──────────────────────────────────────────────────────────

/** The viewer tab a source node writes into: { key, label }, or null.
 *
 * One scheme for all three source types. An explicit tab_name groups every node
 * sharing that name into one tab; an empty one gives the node a tab of its own,
 * labelled after whatever feeds it. This is the single definition — the viewer's
 * ingest, its stale-tab sweep and its tab tinting all read it from here, so a
 * new source node type only has to be listed in SOURCE_NODES. */
export function senderTabInfo(node) {
    if (!isViewerSourceNode(node)) return null;

    // The group names it (tab_name, its old name, for a node not yet adopted).
    let explicit = "";
    try {
        for (const name of ["group", "tab_name"]) {
            const w = (node.widgets || []).find((w) => w.name === name);
            explicit = w ? String(w.value || "").trim() : "";
            if (explicit) break;
        }
    } catch (e) {}

    if (explicit) {
        const safe = explicit.replace(/\s+/g, "_").replace(/[^a-zA-Z0-9_\-]/g, "").trim();
        return { key: `send_label_${safe || ("node_" + node.id)}`, label: explicit };
    }

    let derived = "";
    try {
        const linked = (node.inputs || []).find((inp) => inp.link);
        const link = linked ? app.graph.links[linked.link] : null;
        if (link) {
            const origin = app.graph.getNodeById(link.origin_id);
            derived = origin ? (origin.title || origin.type || link.origin_id) : link.origin_id;
        }
    } catch (e) {}

    return { key: `send_${node.id}`, label: derived || `Send ${node.id}` };
}

// ── node registration ────────────────────────────────────────────────────────

// Re-run the widget-visibility sync after a widget's own callback. Wrapped once
// per node — litegraph replaces the callback wholesale, so chaining to whatever
// was there keeps the frontend's own handling intact.
function resyncOnChange(node, widgetName) {
    const w = getToolWidget(node, widgetName);
    if (!w || w._imageViewerResyncBound) return;
    w._imageViewerResyncBound = true;
    const origCb = w.callback;
    w.callback = function () {
        const cr = origCb ? origCb.apply(this, arguments) : undefined;
        node.imageViewerSyncOutputWidgets();
        return cr;
    };
}

/**
 * `tab_name` is the old name of `group` (renders are groups of the viewer's
 * one Viewer tab, no tab per node). The widget stays where it is - a saved
 * workflow holds widget values by position - but out of sight, and a value it
 * holds moves into `group` when that is empty.
 */
export function adoptOldTabName(node) {
    const old = getToolWidget(node, "tab_name");
    if (!old) return;
    const group = getToolWidget(node, "group");
    const v = String(old.value || "").trim();
    if (v && group) {
        if (!String(group.value || "").trim()) group.value = v;
        old.value = "";
    }
    hideWidget(node, old);
}

/**
 * Show the node's widgets in group order (imageViewer_sendGroups.js). The order they had when the
 * node was built - the server's - is kept as `_ivDefNames`: a workflow goes on holding the values in
 * that order (see the configure / serialize wrappers in registerSendNode). Once per node.
 */
export function groupSendWidgets(node) {
    if (!node || !Array.isArray(node.widgets) || node._ivDefNames) return;
    const names = node.widgets.map((w) => w.name);
    if (new Set(names).size !== names.length) return;
    node._ivDefNames = names;
    const byName = new Map(node.widgets.map((w) => [w.name, w]));
    const sorted = displayOrder(names).map((n) => byName.get(n));
    node.widgets.splice(0, node.widgets.length, ...sorted);
}

/** The shot the workflow names ({sequence, shot}) through an AYON / agentY context node, or null. */
function graphShot() {
    try { return shotOf(stateContextFromNodes(canvasStateNodes(app.graph))); }
    catch (e) { return null; }
}
const shotKey = (shot) => (shot ? `${shot.sequence}/${shot.shot}` : "");

// One watch for every Send node: a context node added, removed, muted or changed shows or hides the
// save-in-context choices. Once a second, as the viewer's saved state follows the context.
let contextWatch = null;
function watchContexts() {
    if (contextWatch) return;
    contextWatch = setInterval(() => {
        const nodes = ((app.graph && app.graph._nodes) || []).filter((n) => n.type === IMAGE_VIEWER_SEND_NODE);
        if (!nodes.length) return;
        const shot = graphShot();
        const key = shotKey(shot);
        for (const n of nodes) {
            if (n._imageViewerShotKey === key) continue;
            n._imageViewerShot = shot;
            n._imageViewerShotKey = key;
            n.imageViewerSyncOutputWidgets?.();
        }
    }, 1000);
}

/** Register ImageViewerSend. Call from beforeRegisterNodeDef. */
export function registerSendNode(nodeType, nodeData) {
    const videoFormats = videoFormatsFromDef(nodeData);
    const modelFormats = modelFormatsFromDef(nodeData);
    const formatOptions = formatOptionsFromDef(nodeData);
    const codecFacts = codecFactsFromDef(nodeData);
    const outCount = ((nodeData && nodeData.output) || []).length;

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const r = onNodeCreated?.apply(this, arguments);
        this._imageViewerVideoFormats = videoFormats;
        this._imageViewerModelFormats = modelFormats;
        this._imageViewerFormatOptions = formatOptions;
        this._imageViewerCodecFacts = codecFacts;
        // The node reports its files to ComfyUI (that is how they reach history
        // and the asset list), and that report is also what the frontend draws
        // an inline preview from. The picture belongs in the viewer, so the
        // preview is turned off: hideOutputImages for the Vue node renderer,
        // and an empty background for the classic canvas, whose preview is
        // drawn from onDrawBackground and ignores that flag.
        this.hideOutputImages = true;
        this.onDrawBackground = function () {};
        // Re-sync the save-to-output config widgets whenever the toggle flips —
        // and whenever the format changes, since that decides whether fps means
        // anything.
        resyncOnChange(this, OUTPUT_TOGGLE);
        resyncOnChange(this, FORMAT_WIDGET);
        resyncOnChange(this, SEQUENCE_TOGGLE);
        resyncOnChange(this, CODEC_WIDGET);
        resyncOnChange(this, DESTUTTER_TOGGLE);
        resyncOnChange(this, CONTEXT_TOGGLE);
        groupSendWidgets(this);
        this._imageViewerShot = graphShot();
        this._imageViewerShotKey = shotKey(this._imageViewerShot);
        watchContexts();
        adoptOldTabName(this);
        this.imageViewerSyncOutputWidgets();
        return r;
    };

    // Values are kept in the server's order (`_ivDefNames`) and shown in group order: a workflow's
    // values are turned into the shown order before they are put on the widgets, and back when saved.
    // A value an older workflow does not hold keeps the widget's default.
    const configure = nodeType.prototype.configure;
    if (typeof configure === "function") {
        nodeType.prototype.configure = function (info) {
            groupSendWidgets(this);
            if (info && Array.isArray(info.widgets_values) && this._ivDefNames) {
                const shown = this.widgets.map((w) => w.name);
                const vals = toDisplayValues(info.widgets_values, this._ivDefNames, shown);
                const full = Array.from({ length: Math.max(vals.length, shown.length) }, (_, i) =>
                    (vals[i] === undefined && this.widgets[i] ? this.widgets[i].value : vals[i]));
                info = { ...info, widgets_values: full };
            }
            return configure.call(this, info);
        };
    }
    const serialize = nodeType.prototype.serialize;
    if (typeof serialize === "function") {
        nodeType.prototype.serialize = function () {
            const o = serialize.apply(this, arguments);
            if (o && Array.isArray(o.widgets_values) && this._ivDefNames && Array.isArray(this.widgets)) {
                o.widgets_values = toDefinitionValues(o.widgets_values, this.widgets.map((w) => w.name), this._ivDefNames);
            }
            return o;
        };
    }

    /** Where the node will save when it saves into the workflow's shot ("" when it will not). */
    nodeType.prototype.imageViewerSavePreview = function () {
        const shot = this._imageViewerShot;
        const saving = !!(getToolWidget(this, OUTPUT_TOGGLE) || {}).value;
        const ctxW = getToolWidget(this, CONTEXT_TOGGLE);
        if (!shot || !saving || !ctxW || !ctxW.value) return "";
        const fmt = (getToolWidget(this, FORMAT_WIDGET) || {}).value;
        const film = isVideoFormat(this, fmt);
        const seq = !film && !isModelFormat(this, fmt) && !!(getToolWidget(this, SEQUENCE_TOGGLE) || {}).value;
        const val = (n, d) => { const w = getToolWidget(this, n); return w ? w.value : d; };
        return contextPrefix(shot, { key: val("path_key", "auto"), version: val("version", 1),
                                     suffix: val("suffix", ""), film, sequence: seq });
    };

    // The per-format settings (bit depth, compression, quality …) follow the
    // format too: see FORMAT_OPTION_WIDGETS.
    // Show file_format / fps / filename_prefix only while save_to_output is on,
    // then reflow the node to the new widget layout. Two of them are narrower
    // still, and they are opposites: fps sets the encoder's frame rate, so a
    // still-image format has nothing for it to do, while is_sequence renames
    // still images and means nothing for a video. The sequence numbering fields
    // follow is_sequence itself.
    nodeType.prototype.imageViewerSyncOutputWidgets = function () {
        const toggle = getToolWidget(this, OUTPUT_TOGGLE);
        const saving = !!(toggle && toggle.value);
        const fmt    = getToolWidget(this, FORMAT_WIDGET);
        const isVideo = isVideoFormat(this, fmt && fmt.value);
        // A 3D format writes a model: no frame rate, no frame numbering.
        const isModel = isModelFormat(this, fmt && fmt.value);
        const seqOn  = !!(getToolWidget(this, SEQUENCE_TOGGLE) || {}).value;
        // The codec first: the bit depths and alpha of a film follow it.
        const codecW = getToolWidget(this, CODEC_WIDGET);
        const codecOffer = narrowForCodec(CODEC_WIDGET, formatOptionFor(this, CODEC_WIDGET, fmt && fmt.value),
                                          null, null, this._imageViewerCodecFacts);
        if (codecW && Array.isArray(codecOffer) && !["auto", ...codecOffer].includes(codecW.value)) codecW.value = "auto";
        // A context node in the workflow: the shot's path stands in for filename_prefix.
        const inShot = !!this._imageViewerShot && !!getToolWidget(this, CONTEXT_TOGGLE);
        const shotOn = inShot && !!getToolWidget(this, CONTEXT_TOGGLE).value;
        for (const name of OUTPUT_CFG_WIDGETS) {
            let show = saving;
            if (name === CONTEXT_TOGGLE) show = saving && inShot;
            else if (CONTEXT_WIDGETS.includes(name)) show = saving && shotOn;
            else if (name === PREFIX_WIDGET) show = saving && !shotOn;
            else if (name === FPS_WIDGET) show = saving && isVideo && !hasVideoInput(this);
            else if (name === SEQUENCE_TOGGLE) show = saving && !isVideo && !isModel;
            else if (SEQUENCE_WIDGETS.includes(name)) show = saving && !isVideo && !isModel && seqOn;
            else if (FORMAT_OPTION_WIDGETS.includes(name)) {
                const w = getToolWidget(this, name);
                const offer = narrowForCodec(name, formatOptionFor(this, name, fmt && fmt.value), codecOffer,
                                             codecW && codecW.value, this._imageViewerCodecFacts);
                show = saving && !isModel && !!offer;
                // A menu holds every format's entries; while it is up it lists
                // this format's only, and a value left over from another format
                // goes back to "auto". Hidden, it is left alone — the backend
                // ignores a value the format has no use for.
                if (show && w && Array.isArray(offer) && w.options) {
                    // alpha's menu has "auto" in its own table's place.
                    w.options.values = offer.includes("auto") ? offer : ["auto", ...offer];
                    if (!w.options.values.includes(w.value)) w.value = "auto";
                }
            }
            setWidgetVisible(this, getToolWidget(this, name), show);
        }
        const destutterOn = !!(getToolWidget(this, DESTUTTER_TOGGLE) || {}).value;
        for (const name of DESTUTTER_WIDGETS) setWidgetVisible(this, getToolWidget(this, name), destutterOn);
        // The Parameters panel builds its rows again when this changes.
        this._imageViewerWidgetsRev = (this._imageViewerWidgetsRev || 0) + 1;
        const sz = this.computeSize();
        this.setSize([Math.max(this.size[0], sz[0]), sz[1]]);
        this.setDirtyCanvas?.(true, true);
    };

    // A VIDEO wired in or out of the input changes whether fps is asked for.
    const onConnectionsChange = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function () {
        const r = onConnectionsChange?.apply(this, arguments);
        const was = this._imageViewerHasVideo;
        this._imageViewerHasVideo = hasVideoInput(this);
        if (was !== this._imageViewerHasVideo) this.imageViewerSyncOutputWidgets?.();
        return r;
    };

    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
        const r = onConfigure?.apply(this, arguments);
        this._imageViewerVideoFormats = videoFormats;
        this._imageViewerModelFormats = modelFormats;
        this._imageViewerFormatOptions = formatOptions;
        this._imageViewerCodecFacts = codecFacts;
        // Workflows saved before the tools moved out carry roto_mask / SAM3
        // slots this node no longer has. Litegraph restores whatever was
        // serialized, so drop the extras rather than leave slots that can never
        // be filled — their links are dead either way, and a stale slot would
        // misalign the backend's output indices.
        if (Array.isArray(this.outputs) && this.outputs.length > outCount) {
            console.warn(
                `[ImageViewer] "${this.title || IMAGE_VIEWER_SEND_NODE}" was saved with ` +
                `roto/SAM3 outputs; those moved to the Image Viewer Roto and ` +
                `SAM3 Collector nodes, so they have been removed.`);
            for (let i = this.outputs.length - 1; i >= outCount; i--) this.removeOutput(i);
        }
        if (!Array.isArray(this.outputs) || this.outputs.length === 0) {
            const types = (nodeData && nodeData.output) || [];
            const names = (nodeData && nodeData.output_name) || [];
            if (types.length) this.addOutput(names[0] || types[0], types[0]);
        }
        // Idempotent — a node restored from a workflow may or may not have gone
        // through onNodeCreated first, depending on the frontend version.
        resyncOnChange(this, OUTPUT_TOGGLE);
        resyncOnChange(this, FORMAT_WIDGET);
        resyncOnChange(this, SEQUENCE_TOGGLE);
        resyncOnChange(this, CODEC_WIDGET);
        resyncOnChange(this, DESTUTTER_TOGGLE);
        resyncOnChange(this, CONTEXT_TOGGLE);
        adoptOldTabName(this);
        this.imageViewerSyncOutputWidgets?.();
        return r;
    };
}

/** Register a tool node (kind "roto" | "sam3"). Call from beforeRegisterNodeDef.
 *
 * All these need is their stores kept out of sight: the outputs come straight
 * from the definition and never change. */
export function registerToolNode(nodeType, nodeData, kind) {
    const names = TOOL_WIDGETS[kind] || [];
    const hideStores = function () {
        for (const n of names) hideWidget(this, getToolWidget(this, n));
        adoptOldTabName(this);
        const sz = this.computeSize();
        this.setSize([Math.max(this.size[0], sz[0]), sz[1]]);
    };

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const r = onNodeCreated?.apply(this, arguments);
        hideStores.call(this);
        return r;
    };

    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
        const r = onConfigure?.apply(this, arguments);
        hideStores.call(this);
        return r;
    };
}

// ── resolving / creating the node behind a tab ───────────────────────────────

/** The graph node backing a viewer tab, whatever its type (null if the tab is a
 * folder / dropped-file tab, or its node is gone). */
export function resolveTabNode(panel, tabKey) {
    if (!panel || !tabKey) return null;
    const id = panel.tabSourceNodeIds ? panel.tabSourceNodeIds[tabKey] : null;
    if (id == null) return null;
    return app.graph.getNodeById(id) || null;
}

// The output slot carrying a picture. ImageViewerSend's passthrough is typed
// ANY, so name and wildcard both count before falling back to the first slot.
//
// `strict` drops that last fallback, and the canvas selection always asks for
// it: a tab's node is something the viewer already drew a picture from, but a
// selection is whatever the user happened to click, and slot 0 of a checkpoint
// loader is a MODEL. Wiring that into an IMAGE input fails and leaves an
// orphaned tool node sitting in the graph.
function imageOutputSlot(node, { strict = false } = {}) {
    const outs = (node && node.outputs) || [];
    let i = outs.findIndex((o) => String(o.type).toUpperCase() === "IMAGE");
    if (i < 0) i = outs.findIndex((o) => /^image$/i.test(o.name || ""));
    if (i < 0) i = outs.findIndex((o) => o.type === "*");
    if (i < 0 && !strict && outs.length) i = 0;
    return i;
}

/** The { node, slot } a tool node hung off `node` should be fed from.
 *
 * Normally that is whatever the node itself hands on. A tool node is the
 * exception: it emits a matte or a prompt, never a picture, so hanging a second
 * tool off a Roto node wires the new one to the same upstream image the Roto
 * node is looking at rather than to the Roto node's own output. */
export function imageSourceForNode(node, opts) {
    if (!node) return null;

    if (nodeToolKind(node)) {
        try {
            const linked = (node.inputs || []).find((inp) => inp.link != null);
            const link = linked ? app.graph.links[linked.link] : null;
            const origin = link ? app.graph.getNodeById(link.origin_id) : null;
            if (origin) return { node: origin, slot: link.origin_slot };
        } catch (e) {}
        return null;
    }

    const slot = imageOutputSlot(node, opts);
    return slot < 0 ? null : { node, slot };
}

/** The { node, slot } a new tool node for this tab should be fed from. */
export function imageSourceForTab(panel, tabKey) {
    return imageSourceForNode(resolveTabNode(panel, tabKey));
}

// ── what the canvas has selected ─────────────────────────────────────────────

/** The selected graph nodes, the one the user touched last leading.
 *
 * `selected_nodes` is keyed by node id and those keys are numeric strings, so
 * Object.values hands them back in id order rather than the order they were
 * picked. `current_node` is the one clicked most recently, which is the one
 * "selected" means when several are. It only ever reorders a selection that
 * already exists — on its own it can be a leftover from a node the pointer
 * merely passed over, and that must not bind a tool to anything. */
function selectedGraphNodes() {
    const canvas = app.canvas;
    const nodes = Object.values((canvas && canvas.selected_nodes) || {}).filter(Boolean);
    const cur = canvas && canvas.current_node;
    if (cur && nodes.includes(cur)) return [cur, ...nodes.filter((n) => n !== cur)];
    return nodes;
}

/** The node "selected" means: the one touched last, or null. */
export function leadSelectedNode() {
    return selectedGraphNodes()[0] || null;
}

/** A tool node of this kind picked on the canvas, if the user has one selected. */
export function selectedToolNode(kind) {
    const type = TOOL_NODE_TYPES[kind];
    if (!type) return null;
    return selectedGraphNodes().find((n) => n.type === type) || null;
}

/** Where a tool node created right now should hang from: the selection. */
export function selectedImageSource() {
    for (const n of selectedGraphNodes()) {
        const src = imageSourceForNode(n, { strict: true });
        if (src) return src;
    }
    return null;
}

/** A value that changes whenever the set of selected nodes does. */
export function graphSelectionSignature() {
    try {
        return Object.keys((app.canvas && app.canvas.selected_nodes) || {}).sort().join(",");
    } catch (e) { return ""; }
}

/** Whether this exact node is still in the graph (not deleted or replaced). */
export function nodeInGraph(node) {
    if (!node) return false;
    try { return app.graph.getNodeById(node.id) === node; } catch (e) { return false; }
}

/** Whether `node`'s first input is wired to the node with this id. */
function isFedBy(node, srcNodeId) {
    const inp = ((node && node.inputs) || [])[0];
    if (!inp || inp.link == null) return false;
    const link = app.graph.links[inp.link];
    return !!link && String(link.origin_id) === String(srcNodeId);
}

// An existing tool node of this kind already fed by `srcNodeId`, if any. Keeps
// turning a tool on and off from reseeding the graph with duplicates.
function findToolNodeFedBy(kind, srcNodeId) {
    const type = TOOL_NODE_TYPES[kind];
    const nodes = (app.graph && (app.graph._nodes || app.graph.nodes)) || [];
    for (const n of nodes) {
        if (n && n.type === type && isFedBy(n, srcNodeId)) return n;
    }
    return null;
}

// Park the node to the right of its source, stepping down past anything already
// sitting there so a Roto and a SAM3 node added from the same image don't land
// on top of each other.
function placeBeside(node, src) {
    const [sx, sy] = src.pos || [0, 0];
    const x = sx + (src.size?.[0] || 200) + 60;
    let y = sy;
    const nodes = (app.graph && (app.graph._nodes || app.graph.nodes)) || [];
    for (let guard = 0; guard < 40; guard++) {
        const clash = nodes.some((n) => n !== node && n.pos
            && Math.abs(n.pos[0] - x) < 120 && Math.abs(n.pos[1] - y) < 90);
        if (!clash) break;
        y += (src.size?.[1] || 90) + 40;
    }
    node.pos = [x, y];
}

/** The tool node of `kind` the selection names, directly or through the node it
 * feeds — with no fallback to the tab and nothing created.
 *
 * This is the question the selection watcher asks. ensureToolNode below answers
 * a wider one, and the difference matters: clicking a KSampler has nothing to do
 * with roto, so it must leave the tool where it is rather than send it back to
 * whatever the tab holds, halfway through a shape. */
export function toolNodeFromSelection(kind) {
    const picked = selectedToolNode(kind);
    if (picked) return picked;
    const src = selectedImageSource();
    return src ? findToolNodeFedBy(kind, src.node.id) : null;
}

/** The tool node of `kind` that the viewer's tool reads and writes.
 *
 * The canvas selection leads. Select a Roto node and the tool edits that node's
 * shapes; select the node whose picture you want to matte and pressing the tool
 * button hangs a fresh Roto node off it. Only with nothing useful selected does
 * the tab decide — which is the case when you never touched the graph, or when
 * the viewer is undocked and the graph is behind another window. The SAM3
 * collector follows the same rule; the tools differ in what they store, not in
 * which node they store it in.
 *
 * In order:
 *   1. a tool node of this kind is selected              -> edit it
 *   2. one is already fed by the selected node           -> edit that
 *   3. `create` and a node is selected                   -> add one, hung off it
 *   4. the tab came from a tool node of this kind        -> edit it
 *   5. one is already fed by the tab's image             -> edit that
 *   6. `create`                                          -> add one, hung off
 *      the tab's image
 *
 * Steps 2 and 5 are what stop turning a tool on and off from reseeding the graph
 * with duplicates. Creation stays tied to the button press: binding also runs on
 * every tab switch and on every change of selection, and a viewer that quietly
 * grew a node each time you clicked around the graph would be a nasty surprise.
 *
 * Step 3 sits above the tab on purpose, and only when creating. Pressing the
 * button is a deliberate "put a tool on THAT node", so it acts on the selection
 * and nothing else — where a passive rebind that found nothing would rather show
 * the tab's own tool than an empty panel. */
export function ensureToolNode(panel, tabKey, kind, { create = false } = {}) {
    const type = TOOL_NODE_TYPES[kind];
    if (!type) return null;

    const picked = selectedToolNode(kind);
    if (picked) return picked;

    const tabNode = resolveTabNode(panel, tabKey);
    const tabIsTool = !!(tabNode && tabNode.type === type);

    const selSrc = selectedImageSource();
    if (selSrc) {
        // The tab's own node goes first among the nodes fed by the selection:
        // with two Roto nodes hanging off one image, selecting that image must
        // not swap you off the one you are looking at.
        if (tabIsTool && isFedBy(tabNode, selSrc.node.id)) return tabNode;
        const fed = findToolNodeFedBy(kind, selSrc.node.id);
        if (fed) return fed;
        if (create) return addToolNode(type, selSrc);
    }

    if (tabIsTool) return tabNode;

    const tabSrc = imageSourceForTab(panel, tabKey);
    if (tabSrc) {
        const fed = findToolNodeFedBy(kind, tabSrc.node.id);
        if (fed) return fed;
        if (create) return addToolNode(type, tabSrc);
    }

    return null;
}

/** What the viewer toolbar's Roto / SAM3 buttons do: add a new tool node of
 * `kind`, hung off the selected node's image (or, with nothing usable
 * selected, the tab's), and leave it selected — the selection is what then
 * brings its tool up (ToolsMixin._toolFollowSelection). Null when there is no
 * image to hang it off. */
export function createToolNode(panel, tabKey, kind) {
    const type = TOOL_NODE_TYPES[kind];
    const src = type && (selectedImageSource() || imageSourceForTab(panel, tabKey));
    return src ? addToolNode(type, src) : null;
}

/** Add a tool node to the graph, wired to `src` and left selected. */
function addToolNode(type, src) {
    const LG = window.LiteGraph;
    if (!LG || !LG.createNode) { console.warn("[ImageViewer] LiteGraph unavailable"); return null; }
    const node = LG.createNode(type);
    if (!node) { console.warn("[ImageViewer] could not create node", type); return null; }

    app.graph.add(node);
    placeBeside(node, src.node);
    try {
        src.node.connect(src.slot, node, 0);
    } catch (e) {
        console.warn("[ImageViewer] could not connect the new tool node", e);
    }
    // Leave the new node selected. The rule is "the tool edits the node you have
    // selected", so the one just created has to become that node — otherwise the
    // next look at the selection would bind straight back to whatever was
    // selected before, and the drawing would go somewhere the user cannot see.
    try { app.canvas?.selectNode?.(node); } catch (e) {}
    app.graph.setDirtyCanvas?.(true, true);
    return node;
}
