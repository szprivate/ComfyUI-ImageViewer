// imageViewer_compAnim.js
// The Comp's Curve Editor and Dope Sheet ARE the 3D space's (Sebastian 2026-12-03: "Curve editor should work
// exactly the same as the curve editor and dope sheet of the 3d Space"): the same instances
// (imageViewer_previzCurvesInstance.js, imageViewer_previzDopeSheetInstance.js) and the same Dope Sheet
// commands (imageViewer_previzDopeSheet.js), made over the comp's nodes instead of the scene's items. This file
// is only the host they ask: which objects are shown (the selected nodes), their channels (each keyable
// parameter, one per axis of a position or a colour), the keys' numbers (the comp's own paramAt, so the curve
// is drawn as the picture is made), time (the comp's frame and length) and the undo steps (the editor's).
//
// The keys are the comp's ({f, v, ease, ti?, to?} in node.tracks, Motion's format, the 3D space's too), so
// the 3D space's key functions (imageViewer_scene3d.js) work on a node as they are; what differs is put in
// `keys` below. Pre / Post infinity is node.infinity (imageViewer_keyInfinity.js, rendered by comp_model too).
//
//   api.nodes()              the selected nodes, the shown one first
//   api.allNodes()           every node of the graph on show (the Dope Sheet's All)
//   api.select(ids, add)     select nodes (a name clicked in the Dope Sheet)
//   api.paramsOf(node)       its keyable parameters, [[p, spec]] in the Parameters panel's order
//   api.valueAt(node, p, f)  a parameter's value at frame f (what the picture uses)
//   api.range()              {min, max} frames of the comp
//   api.frame() / seek(f)    the frame on screen / go to one
//   api.begin()              a change starts (the undo step is taken here)
//   api.live()               keys changed while a drag goes on (the picture follows)
//   api.end(changed)         the change is done; changed false = nothing changed, the step goes again
//   api.win()                the window the editor is in
import * as S3 from "./imageViewer_scene3d.js";
import { infinityOf, setInfinity } from "./imageViewer_keyInfinity.js";
import { createCurvesInstance } from "./imageViewer_previzCurvesInstance.js";
import { createDopeSheetInstance } from "./imageViewer_previzDopeSheetInstance.js";
import { PrevizDopeSheetMixin } from "./imageViewer_previzDopeSheet.js";

const AXES = { vec2: ["x", "y"], vec3: ["x", "y", "z"], color: ["r", "g", "b", "a"] };
const AXIS_COLOR = { x: "#ff6b6b", y: "#8ce26b", z: "#6bb6ff", r: "#ff6b6b", g: "#8ce26b", b: "#6bb6ff", a: "#d8d8dc" };
const PALETTE = ["#ffd24d", "#ff9d4d", "#c8e24d", "#4dc8ff", "#ff6bd5", "#6be2c8", "#9d8cff", "#ff6b6b", "#8ce26b", "#6bb6ff"];

// The Dope Sheet's commands, run on this host as they run on the viewer.
const DOPE_COMMANDS = ["_dsItems", "_dsRows", "_dsSelSet", "previzDopeSelection", "_dsSetSelection", "_dsTargets",
    "_dsApply", "previzDopeMove", "previzDopeStagger", "previzDopeScale", "previzDopeEase", "previzDopeDelete",
    "previzDopeCopy", "previzDopePaste", "previzDopeSelectAll", "previzDopeKeyDown", "_dsAskNumber", "_dsAskFields"];

const label = (n) => (n && (n.name || n.id)) || "";

/** A node's channels for the Curve Editor: each keyable parameter, one per axis of a position or a colour. */
export function compChannels(node, params) {
    const out = [];
    params.forEach(([p, d], i) => {
        const name = (d && d.label) || p;
        const v = node[p] !== undefined ? node[p] : d ? d.def : undefined;
        const axes = AXES[d && d.kind] || (Array.isArray(v) && v.length <= 4 && v.every((x) => typeof x === "number")
            ? v.map((_, a) => String(a)) : null);
        if (!axes) { out.push({ key: p, prop: p, axis: 0, label: name, color: PALETTE[i % PALETTE.length] }); return; }
        axes.forEach((ax, a) => out.push({ key: `${p}.${a}`, prop: p, axis: a, label: `${name}.${ax}`,
            color: AXIS_COLOR[ax] || PALETTE[(i + a) % PALETTE.length] }));
    });
    return out;
}

/**
 * The host for one comp tab's Curve Editor and Dope Sheet. `viewer` lends its menus; `api` is the editor's
 * (above). Returns { curves(el), dope(el), draw(), keyDown(e) }.
 */
export function createCompAnim(viewer, api) {
    let curvesInst = null, dopeInst = null;
    let open = false, before = "", held = new Map(), dragging = false;

    const nodes = () => api.allNodes().filter((n) => n && n.id);
    const animatable = (n) => api.paramsOf(n).length > 0;
    const shownProps = (n) => api.paramsOf(n).filter(([p]) => S3.isAnimated(n, p));

    // What an undo step compares: every node's keys and infinity.
    const keyState = () => JSON.stringify(nodes().map((n) => [n.id, n.tracks || null, n.infinity || null]));

    function begin() {
        if (open) return;
        api.begin();
        open = true;
        before = keyState();
        // The value every animated parameter shows now: a track that loses its last key keeps it.
        held = new Map();
        const f = api.frame();
        for (const n of nodes()) for (const [p] of shownProps(n)) held.set(`${n.id}\u0001${p}`, [n, p, api.valueAt(n, p, f)]);
    }

    function settle() {
        for (const [n, p, v] of held.values()) {
            if (!S3.isAnimated(n, p) && v !== undefined) n[p] = JSON.parse(JSON.stringify(v));
            if (n.tracks && !Object.keys(n.tracks).length) delete n.tracks;
            if (n.infinity && !S3.isAnimated(n, p)) setInfinity(n, p, { pre: "constant", post: "constant" });
        }
    }

    function draw() {
        if (curvesInst && curvesInst.el.isConnected) curvesInst.refresh();
        if (dopeInst && dopeInst.el.isConnected) dopeInst.refresh();
    }

    // The key functions: the 3D space's, with the comp's own numbers and infinity.
    const keys = {
        ...S3,
        editValueAt: (n, p, f) => api.valueAt(n, p, f),
        valueAt: (n, p, f) => api.valueAt(n, p, f),
        editLayer: () => null,
        infinityOf, setInfinity,
        keyframeFrames(n) {
            const out = new Set();
            for (const list of Object.values((n && n.tracks) || {})) for (const k of list || []) out.add(k.f);
            return [...out].sort((a, b) => a - b);
        },
    };

    const h = {
        // ── objects and selection ──
        previzScene: () => ({ items: nodes() }),
        previzIsSelected: (id) => api.nodes().some((n) => n.id === id),
        previzSelectedIds: () => api.nodes().map((n) => n.id),
        previzSelect: (id, { add = false } = {}) => api.select([id], add),
        _previzCurveItems: () => {
            const sel = new Set(api.nodes().map((n) => n.id));
            return nodes().filter((n) => sel.has(n.id) && animatable(n));
        },
        _previzChannelsFor: (n) => compChannels(n, api.paramsOf(n)),
        _dsPropsOf: (n) => api.paramsOf(n).map(([p, d]) => [p, (d && d.label) || p]),
        _dsNameOf: label,
        _dsEmpty: "Select nodes in the Node Graph (or press All) to see their keys.",
        _dsEmptyAll: "Nothing in the comp is animated yet.",
        _dsPasteOpts: { canKey: (n, p) => api.paramsOf(n).some(([q]) => q === p) },
        // ── time ──
        get currentFrame() { return api.frame(); },
        getTimelineBounds: () => api.range(),
        setFrame: (f) => api.seek(f),
        _viewerWindow: () => api.win(),
        // ── menus: the viewer's ──
        _previzOpenMenu: (...a) => (viewer && viewer._previzOpenMenu ? viewer._previzOpenMenu(...a) : null),
        // ── undo steps: the editor's ──
        previzSnapshot: () => begin(),
        previzBeginDrag: () => { begin(); dragging = true; },
        previzEndDrag: () => { dragging = false; },
        previzChanged(o = {}) {
            settle();
            if (o.light || dragging) { api.live(); draw(); return; }
            if (open) {
                open = false;
                api.end(keyState() !== before);
            } else api.live();
            draw();
        },
        previzRefreshDopeSheet: () => { if (dopeInst) dopeInst.refresh(); },
    };
    for (const name of DOPE_COMMANDS) h[name] = PrevizDopeSheetMixin[name];

    return {
        host: h,
        keys,
        /** The Curve Editor in `el` (made once). */
        curves(el) {
            if (!curvesInst) {
                curvesInst = createCurvesInstance(h, el, {}, null, {
                    keys, euler: false, nameOf: label,
                    empty: "Select nodes in the Node Graph to see their keys (the stopwatch beside a parameter animates it).",
                });
            }
            return curvesInst;
        },
        /** The Dope Sheet in `el` (made once); its state is the host's, as the 3D space's first sheet keeps the viewer's. */
        dope(el) {
            if (!dopeInst) dopeInst = createDopeSheetInstance(h, el, h, null);
            return dopeInst;
        },
        draw,
        /** Del, Ctrl+A / C / V, Esc, F, `,` / `.` while one of them has the focus; true when taken. */
        keyDown(e) {
            if (curvesInst && curvesInst.el.isConnected && curvesInst.keyDown(e)) return true;
            if (dopeInst && dopeInst.el.isConnected && h.previzDopeKeyDown(e)) return true;
            return false;
        },
        curvesInst: () => curvesInst,
        dopeInst: () => dopeInst,
    };
}
