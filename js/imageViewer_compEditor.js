// imageViewer_compEditor.js
// The Comp editor: a node graph (Nuke's way, top to bottom), the same graph as a stack of layers (After
// Effects' way), the selected node's properties, and the picture, for one *.comp.json.
//
// A plain function over a host element, like Motion's editor (imageViewer_mgEditor.js), whose look and key
// controls it shares: the Properties rows are Motion's (.mg-prop, the stopwatch, the key diamond, the same
// mgModel functions on a node's params), the composition settings are Motion's, and so are the context menus
// and the undo History. `host` holds the toolbar and the picture; `parts` = {graph, props, layers} are handed
// back for the viewer to seat in dock panels of their own (imageViewer_compPanel.js).
//
// opts:
//   transport: {toggle, step(n), first, last}  time is the host's (the viewer's own bar), as in Motion
//   onFrame(f)                 the user moved the time here (a key's frame); host moves it with setFrame(f, {fromHost})
//   onComp()                   length / frame rate / size changed
//   loadSource(node, frame, {scale, format}) -> Promise<picture | null>: a Read's pixels ({w, h, data, ow?, oh?}: shrunk, ow x oh is the file's size)
//   sourceInfo(node)           -> Promise<{kind, first, last, ...}>: what a Read's file is (for its row)
//   pickFile(cb)               the viewer's file picker; cb(path)
//   pathsOf(items)             what a History / file-browser drop names, as Read files (sequences as patterns); may return a promise
//   save(path, comp)           -> Promise
//   newComp(), open(), saveAs(comp)   the bar's file buttons (as Paint's: New, Open, Save with its menu)
//   render(path)               -> Promise<{message}>
//   renderWrites(ids)          the Write nodes rendered (ids, or null for all): the panel's dialog
//   metadata(nodeId, frame)    -> Promise<{key: value}>: what a node's picture carries (the Read's header, Metadata nodes)
//   relink(), localise(), farm()   the Save menu's pipeline dialogs (the panel's)
//   notify(text, severity)
import * as C from "./imageViewer_compModel.js";
import * as CI from "./imageViewer_compCamImport.js";
import * as O from "./imageViewer_compOps.js";
import * as CK from "./imageViewer_compColor.js";
import * as Mo from "./imageViewer_mgModel.js";
import { MG_CSS } from "./imageViewer_mgEditor.js";
import { createCompAnim } from "./imageViewer_compAnim.js";
import * as RK from "./imageViewer_compRotoKeys.js";
import * as J from "./imageViewer_compJack.js";
import { createCompGpu } from "./imageViewer_compGpu.js";
import * as KL from "./imageViewer_keyLanes.js";
import { createPaintTool, PAINT_TOOL_CSS } from "./imageViewer_compPaintTool.js";
import { createViewTools, VIEW_TOOLS_CSS } from "./imageViewer_compViewTools.js";
import * as WUI from "./imageViewer_compWarpUI.js";
import { holdStore, packEntry, unpackEntry } from "./imageViewer_compCache.js";
import * as HK from "./imageViewer_compHotkeys.js";
import { frameMaskSvg, maskOf } from "./imageViewer_frameMasks.js";
const G = C.G, E = C.E;
// What Ctrl+C took: one for the page, so nodes go from one comp (or group) into another. `n` counts the pastes.
const clipboard = { frag: null, n: 0 };
const parseLink = E.parseLink;
// The viewer bar's own icons (Lucide shapes, ISC), as SVG text.
const BAR_ICONS = {
    cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/>',
    box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    columns: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 3v18"/>',
    scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M12 7v10"/>',
    // Fit the picture: a picture between corner marks (the panel's own maximise sits above it, so not its arrows).
    fit: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><rect x="7" y="8" width="10" height="8" rx="1"/><path d="m7 14 3-3 2.5 2.5 1.5-1.5 3 3"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"/>',
    region: '<path d="M5 3a2 2 0 0 0-2 2"/><path d="M19 3a2 2 0 0 1 2 2"/><path d="M21 19a2 2 0 0 1-2 2"/><path d="M5 21a2 2 0 0 1-2-2"/><path d="M9 3h1"/><path d="M9 21h1"/><path d="M14 3h1"/><path d="M14 21h1"/><path d="M3 9v1"/><path d="M21 9v1"/><path d="M3 14v1"/><path d="M21 14v1"/><rect x="8" y="8" width="8" height="8" rx="1"/>',
    // The framing mask: a frame with letterbox bars (as the viewer's own button).
    frameMask: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 8.5h20"/><path d="M2 15.5h20"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
};
const svgIcon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${BAR_ICONS[name] || ""}</svg>`;

const CSS = `
.cp-root{display:flex;flex-direction:column;position:absolute;inset:0;background:#0f0f12;color:#d8d8dc;font:12px/1.35 system-ui,Segoe UI,sans-serif;outline:none}
.cp-root *{box-sizing:border-box}
.cp-twin{flex:1;display:flex;min-height:0;position:relative}
.cp-stage{flex:1;min-width:0;position:relative;overflow:hidden;cursor:default}
.cp-roomside{flex:1;min-width:0;position:relative;overflow:hidden;display:none;border-left:1px solid #2a2a30}
.cp-twin.split .cp-roomside{display:block}
.cp-canvas{position:absolute;left:0;top:0;transform-origin:0 0;image-rendering:auto;box-shadow:0 0 0 1px #444}
.cp-meta{max-height:220px;overflow:auto;margin:0 6px 6px;font-size:11px}
.cp-meta-row{display:flex;gap:8px;padding:1px 0;border-bottom:1px solid #ffffff10}
.cp-meta-k{flex:0 0 45%;color:#9a9aa2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cp-meta-v{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:text}
.cp-info{position:absolute;left:8px;bottom:6px;opacity:.7;pointer-events:none;white-space:nowrap}
.cp-graph,.cp-layers{position:absolute;inset:0;background:#202024;color:#d8d8dc;font:12px/1.35 system-ui,Segoe UI,sans-serif;outline:none;overflow:hidden;user-select:none}
.cp-graph *,.cp-layers *{box-sizing:border-box}
.cp-world{position:absolute;left:0;top:0;transform-origin:0 0}
.cp-wires{position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none}
.cp-node{position:absolute;width:${C.NODE_W}px;height:${C.NODE_H}px;border:1px solid #0008;border-radius:3px;display:flex;align-items:center;justify-content:center;
  font-weight:600;color:#111;cursor:grab;box-shadow:0 1px 3px #0008;white-space:nowrap;overflow:visible}
.cp-node .cp-nm{overflow:hidden;text-overflow:ellipsis;max-width:${C.NODE_W - 12}px;pointer-events:none}
.cp-node.sel{outline:2px solid #ffcf3a;outline-offset:1px}
.cp-node.cp-drop{outline:2px solid #ff6a1a;outline-offset:1px}
.cp-node.viewed{box-shadow:0 0 0 2px #ff3b3b,0 1px 3px #0008}
.cp-node.viewed:after{content:"";position:absolute;left:-7px;top:9px;width:0;height:0;border:6px solid transparent;border-left:7px solid #ff3b3b}
.cp-vtag{position:absolute;right:100%;margin-right:9px;top:7px;font-size:10px;font-weight:700;color:#fff;background:#ff3b3b;border-radius:2px;padding:0 4px;pointer-events:none;letter-spacing:.03em}
.cp-eye{position:absolute;right:2px;top:50%;transform:translateY(-50%);width:16px;height:16px;border-radius:50%;display:flex;align-items:center;justify-content:center;
  font-size:11px;line-height:1;background:#0003;color:#111;cursor:pointer;opacity:0;z-index:3}
.cp-node:hover .cp-eye{opacity:.8}.cp-eye:hover{opacity:1!important;background:#ff3b3b;color:#fff}
.cp-node.viewed .cp-eye{opacity:1;background:#ff3b3b;color:#fff}
.cp-node.off{opacity:.45}.cp-node.off .cp-nm{text-decoration:line-through}
.cp-node .cp-sub{position:absolute;top:100%;left:0;right:0;text-align:center;font-weight:400;font-size:10px;color:#9a9aa2;margin-top:2px;pointer-events:none;overflow:hidden;text-overflow:ellipsis}
.cp-port{position:absolute;width:11px;height:11px;margin-left:-5.5px;border-radius:50%;background:#e8e8ea;border:1px solid #000;cursor:crosshair;z-index:2}
.cp-port.in{top:-6px}.cp-port.out{bottom:-6px;left:50%}
.cp-port:hover{background:#ffcf3a}
.cp-plabel{position:absolute;top:-19px;font-size:10px;color:#bbb;pointer-events:none;transform:translateX(-50%)}
.cp-wires path.cp-wire-hot{stroke:#ff6a1a!important;stroke-width:3!important}
.cp-wires path.cp-wire-cut{stroke:#ff3b30!important;stroke-width:3!important;stroke-dasharray:4 3!important}
.cp-wires polyline.cp-cutline{stroke:#ff3b30;stroke-width:2;vector-effect:non-scaling-stroke;stroke-linecap:round;stroke-linejoin:round}
.cp-marquee{position:absolute;border:1px dashed #ffcf3a;background:#ffcf3a14;pointer-events:none}
.cp-hint{position:absolute;right:8px;bottom:6px;opacity:.45;pointer-events:none}
.cp-gbar{position:absolute;left:6px;top:6px;display:flex;gap:4px;z-index:3}
.cp-gbar .mg-btn{display:inline-flex;align-items:center;gap:4px}
.cp-gbar svg{width:14px;height:14px}
.cp-gbar .cp-ib{padding:2px 5px}
.cp-display{max-width:13em;text-overflow:ellipsis}
.cp-chan{max-width:15em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* The comp's viewer bar: flat and dense - one strip of small dropdowns, icon toggles and a thin exposure scale,
   groups parted by hairlines. Greys are white over the panel's ground, so the colour presets carry it. */
.cp-root{container-type:inline-size}
.cp-bar>*{flex:none}.cp-bar>.mg-spacer{flex:1 1 8px}
.cp-root>.mg-bar.cp-bar{flex-wrap:nowrap;gap:2px;padding:3px 6px;min-height:30px;background:#ffffff08;border-bottom:1px solid #00000066;box-shadow:inset 0 -1px 0 #ffffff0a;row-gap:3px}
.cp-bar .mg-btn,.cp-bar select.mg-btn{height:22px;padding:0 6px;border:1px solid transparent;border-radius:2px;background:transparent;color:#c8c8cc;
  font:12px/20px system-ui,Segoe UI,sans-serif;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;box-shadow:none;min-height:0;transition:none}
.cp-bar .mg-btn:hover{background:#ffffff14;border-color:transparent;color:#ececef}
.cp-bar .mg-btn:focus-visible{outline:1px solid #ff6600;outline-offset:-1px}
.cp-bar .mg-btn.on{background:#ff660024;border-color:transparent;color:#ff6600}
.cp-bar .mg-btn.on:hover{background:#ff660036}
.cp-bar .cp-tbtn{padding:0;width:24px;justify-content:center}
.cp-bar .cp-tbtn svg{width:15px;height:15px;flex:none}
.cp-bar .cp-tbtn.cp-wide{width:auto;padding:0 6px 0 5px}
/* dropdowns: a flat well with a small caret, as wide as their words */
.cp-bar select.mg-btn,.cp-bar .cp-dd{background:#00000040 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='5' viewBox='0 0 8 5'%3E%3Cpath d='M0 0h8L4 5z' fill='%239a9aa2'/%3E%3C/svg%3E") no-repeat right 6px center;border:1px solid #ffffff12;padding:0 18px 0 6px;-webkit-appearance:none;appearance:none;field-sizing:content}
.cp-bar select.mg-btn:hover,.cp-bar .cp-dd:hover{background-color:#ffffff10;border-color:#ffffff22}
.cp-bar select.mg-btn option{background:#202024;color:#d8d8dc}
.cp-bar .cp-dd.on{color:#ff6600;background-color:#ff660018}
.cp-bar .cp-proxy{min-width:0}
.cp-bar .cp-chan{max-width:16em}
.cp-bar .cp-display{max-width:16em}
.cp-bar .cp-views{max-width:9.5em;text-overflow:ellipsis}
.cp-bar .cp-mini-caret{font-size:9px;color:#8a8a92;margin-left:-1px}
.cp-bar .mg-sep{width:1px;height:18px;background:#ffffff1a;margin:0 3px}
.cp-bar>.mg-title{font-weight:500;color:#c8c8cc;margin:0 2px 0 4px;font-size:12px;flex:0 1 auto;min-width:3em}
@container (max-width:900px){.cp-root>.mg-bar.cp-bar{flex-wrap:wrap}.cp-bar>.mg-spacer{flex:1 0 100%;height:0;margin:-2px 0;order:2}
  .cp-bar>.mg-spacer~*{order:3}}
/* exposure: arrows step a stop, the readout (a click: back to 0), a thin track over a scale of stops */
.cp-exp{display:inline-flex;align-items:center;gap:1px;height:24px;padding:0 6px 0 2px;cursor:default;user-select:none}
.cp-exp-step{width:14px;height:20px;min-height:0;padding:0;border:0;background:transparent;color:#8a8a92;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.cp-exp-step:hover{color:#ececef;background:transparent;border:0}
.cp-exp-step svg{width:11px;height:11px}
.cp-exp-v{font:11px/20px ui-monospace,Menlo,Consolas,monospace;color:#e0e0e4;min-width:5.2em;text-align:right;padding:0 5px;height:20px;
  background:#00000040;border:1px solid #ffffff12;border-radius:2px;cursor:pointer;white-space:nowrap}
.cp-exp-v.moved{color:#ff6600}
.cp-exp-t{position:relative;width:120px;height:24px;margin-left:6px;flex:none}
.cp-exp-s{position:absolute;left:0;right:0;top:2px;width:100%;height:12px;margin:0;background:transparent;-webkit-appearance:none;appearance:none;cursor:ew-resize;z-index:1}
.cp-exp-s::-webkit-slider-runnable-track{height:1px;background:#ffffff40}
.cp-exp-s::-moz-range-track{height:1px;background:#ffffff40}
.cp-exp-s::-webkit-slider-thumb{-webkit-appearance:none;width:6px;height:11px;margin-top:-5px;border-radius:1px;background:#1c1c20;border:1px solid #ff6600}
.cp-exp-s::-moz-range-thumb{width:4px;height:10px;border-radius:1px;background:#1c1c20;border:1px solid #ff6600}
.cp-exp-sc{position:absolute;left:3px;right:3px;top:10px;height:15px;pointer-events:none}
.cp-exp-tk{position:absolute;top:0;width:1px;height:3px;background:#ffffff38}
.cp-exp-tk.major{height:5px;background:#ffffff66}
.cp-exp-n{position:absolute;top:6px;transform:translateX(-50%);font:9px/9px ui-monospace,Menlo,Consolas,monospace;color:#7a7a82}
.cp-over .cp-rg-line{fill:none;stroke:#ff6600;stroke-width:1px;stroke-dasharray:5 3;vector-effect:non-scaling-stroke}
.cp-over .cp-rg-line.solid{stroke-dasharray:none}
.cp-over .cp-rg-sq{fill:#0009;stroke:#ff6600;stroke-width:1.5px;vector-effect:non-scaling-stroke;pointer-events:all}
.cp-over .cp-rg-sq:hover{stroke:#fff}
.cp-over .cp-rg-sq[data-crop=tl],.cp-over .cp-rg-sq[data-crop=br]{cursor:nwse-resize}
.cp-over .cp-rg-sq[data-crop=tr],.cp-over .cp-rg-sq[data-crop=bl]{cursor:nesw-resize}
.cp-over .cp-rg-move{fill:transparent;pointer-events:all;cursor:move}
.cp-pop{position:absolute;z-index:60}
.cp-pop div.off{opacity:.4;cursor:default}.cp-pop div.off:hover{background:none}
.cp-pop div .cp-k{float:right;margin-left:18px;color:#8a8a92}
.cp-dlg-shade{position:absolute;inset:0;z-index:70;background:#0008;display:flex;align-items:center;justify-content:center}
.cp-dlg{background:#26262c;border:1px solid #44444c;border-radius:4px;padding:12px 14px;min-width:380px;max-width:92%;box-shadow:0 8px 28px #000a;color:#d8d8dc;font:12px/1.35 system-ui,Segoe UI,sans-serif}
.cp-dlg h3{margin:0 0 10px;font-size:13px}
.mg-prop input.cp-vec3{width:52px;min-width:0}
.cp-dlg .cp-field{display:flex;align-items:center;gap:6px;margin:6px 0}
.cp-dlg .cp-field label{width:56px;color:#9a9aa2}
.cp-dlg input{flex:1;background:#141418;border:1px solid #44444c;color:#fff;font:inherit;padding:3px 5px}
.cp-dlg .cp-note{color:#9a9aa2;margin:8px 0}.cp-dlg .cp-note.error{color:#ff8a7a}
.cp-dlg .cp-go{display:flex;justify-content:flex-end;gap:6px;margin-top:10px}
.comp-params .mg-prop label,.mg-side .mg-prop label{width:96px}
.cp-tabmenu{position:absolute;z-index:30;background:#26262c;border:1px solid #44444c;border-radius:3px;padding:3px;box-shadow:0 4px 14px #0008;width:210px;display:flex;flex-direction:column}
.cp-tabmenu input{width:100%;background:#141418;border:1px solid #ff6a1a;color:#fff;font:inherit;padding:3px 5px;flex:0 0 auto}
.cp-tmlist{overflow-y:auto;overscroll-behavior:contain;margin-top:3px}
.cp-tmrow{padding:2px 8px;cursor:pointer;display:flex;justify-content:space-between;gap:8px;white-space:nowrap}
.cp-tmrow.on{background:#3a2a1c}.cp-tmrow.act{color:#e8e8ea}
.cp-tmsub{color:#8a8a92;font-size:10px}
.cp-tmkey{color:#ff9a5a;font-size:10px;margin-left:auto;padding-left:6px}
.cp-keys{position:absolute;z-index:30;right:8px;top:34px;background:#26262c;border:1px solid #44444c;border-radius:3px;padding:6px 8px 8px;box-shadow:0 4px 14px #0008;display:flex;gap:16px;max-height:calc(100% - 44px);overflow:auto;font-size:11px}
.cp-keys h4{margin:0 0 4px;color:#8a8a92;font-size:10px;font-weight:normal;text-transform:uppercase;letter-spacing:.04em}
.cp-keys .cp-kx{position:absolute;right:4px;top:2px;cursor:pointer;color:#8a8a92;padding:0 4px}
.cp-keys .cp-krow{display:flex;gap:8px;padding:1px 4px;white-space:nowrap}
.cp-keys .cp-krow.node{cursor:pointer}.cp-keys .cp-krow.node:hover{background:#3a2a1c}
.cp-keys kbd{font:inherit;color:#ff9a5a;min-width:44px;display:inline-block}
.cp-tmhead{padding:5px 6px 1px;color:#8a8a92;font-size:10px;text-transform:uppercase;letter-spacing:.04em;cursor:default}
.cp-tmnone{padding:4px 8px;color:#8a8a92;cursor:default}
.cp-lbar{display:flex;gap:4px;align-items:center;padding:4px 6px;border-bottom:1px solid #2c2c32;flex-wrap:nowrap;overflow:hidden;height:31px}
.cp-lbar .cp-lzoom{margin-left:auto;display:flex;gap:2px;align-items:center;opacity:.85}
.cp-lrows{position:absolute;top:31px;left:0;right:0;bottom:0;overflow:auto;outline:none}
.cp-lt-in{position:relative;min-height:100%}
.cp-lrow,.cp-lsub,.cp-lruler{display:flex;height:26px;border-bottom:1px solid #2a2a30}
.cp-lsub{height:22px;border-bottom-color:#26262b}
.cp-lruler{position:sticky;top:0;z-index:5;height:22px;background:#26262c}
.cp-ltl{position:sticky;left:0;z-index:3;flex:none;display:flex;align-items:center;gap:6px;padding:0 6px;background:#202024;border-right:1px solid #2c2c32;overflow:hidden;white-space:nowrap;cursor:pointer}
.cp-lruler .cp-ltl{background:#26262c;cursor:default;color:#8a8a92;font-size:10px}
.cp-lsub .cp-ltl{padding-left:34px;color:#b0b0b8;font-size:11px;cursor:default}
.cp-lrow.sel .cp-ltl{background:#2b2218}.cp-lrow:hover:not(.sel) .cp-ltl{background:#25252b}
.cp-ltrack{position:relative;flex:none}
.cp-lruler .cp-ltrack{cursor:ew-resize;overflow:hidden}
.cp-ltick{position:absolute;top:0;bottom:0;border-left:1px solid #3a3a42;font-size:9px;padding:2px 0 0 2px;color:#8a8a92;pointer-events:none}
.cp-lend{position:absolute;top:0;bottom:0;border-left:1px dashed #5a5a62;pointer-events:none}
.cp-lt-ph{position:absolute;top:0;bottom:0;width:0;border-left:1px solid #ff6a1a;z-index:2;pointer-events:none}
.cp-lt-grip{position:absolute;top:0;width:0;height:0;margin-left:-6px;border:6px solid transparent;border-top:9px solid #ff6a1a;pointer-events:none}
.cp-ltw{width:12px;flex:none;text-align:center;opacity:.7;font-size:10px;cursor:pointer}
.cp-lrow .cp-lname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cp-lrow.off .cp-lname{opacity:.4;text-decoration:line-through}
.cp-lrow select,.cp-lrow input{background:#141418;border:1px solid #34343c;color:#e6e6ea;border-radius:2px;font:inherit;padding:0 2px;height:20px}
.cp-lrow input{width:52px}
.cp-lrow .cp-lkind{font-size:11px;opacity:.6;width:14px;flex:none;text-align:center}
.cp-lbg{position:absolute;top:6px;bottom:6px;border-radius:3px;background:#2e2e36;border:1px solid #3c3c46;box-sizing:border-box;pointer-events:none}
.cp-swatch{width:14px;height:14px;border-radius:2px;flex:none;border:1px solid #0008}
.cp-note{opacity:.6;padding:6px 2px}.cp-note.cp-loose{opacity:.85}.cp-note.cp-loose .mg-btn{margin-left:6px}
.cp-lloose .cp-lname{font-style:italic;opacity:.7}.cp-lloose .mg-btn{margin-left:auto;padding:0 6px}
.mg-prop .mg-btn.cp-open{flex:none}
.cp-over{position:absolute;left:0;top:0;transform-origin:0 0;overflow:visible;pointer-events:none}
.cp-over .cp-handle{fill:#0009;stroke:#3ad1ff;stroke-width:1.5px;vector-effect:non-scaling-stroke;pointer-events:all;cursor:move}
.cp-over .cp-handle.small{stroke:#ffcf3a}
.cp-over .cp-hline{fill:none;stroke:#3ad1ff;stroke-width:1px;stroke-dasharray:4 3;vector-effect:non-scaling-stroke}
.cp-over .cp-hline.solid{stroke-dasharray:none}
.cp-over .cp-jfill{fill:transparent;stroke:none;pointer-events:all;cursor:move}
.cp-over .cp-jring{fill:none;stroke:#3ad1ff;stroke-width:1.5px;vector-effect:non-scaling-stroke;pointer-events:stroke;cursor:nwse-resize}
.cp-over .cp-jring:hover,.cp-over .cp-jsq:hover,.cp-over .cp-jbar:hover,.cp-over .cp-jctr:hover,.cp-over .cp-cedge:hover{stroke:#fff}
.cp-over .cp-jaxis{stroke:#3ad1ff;stroke-width:1px;vector-effect:non-scaling-stroke}
.cp-over .cp-jsq{fill:#0009;stroke:#3ad1ff;stroke-width:1.5px;vector-effect:non-scaling-stroke;pointer-events:all;cursor:ew-resize}
.cp-over .cp-jsq[data-jack=n],.cp-over .cp-jsq[data-jack=s]{cursor:ns-resize}
.cp-over .cp-jsq[data-crop=tl],.cp-over .cp-jsq[data-crop=br]{cursor:nwse-resize}
.cp-over .cp-jsq[data-crop=tr],.cp-over .cp-jsq[data-crop=bl]{cursor:nesw-resize}
.cp-over .cp-jbar{fill:#0009;stroke:#ffcf3a;stroke-width:1.5px;vector-effect:non-scaling-stroke;pointer-events:all;cursor:grab}
.cp-over .cp-jbar.skew{stroke:#c98aff;cursor:col-resize}
.cp-over .cp-jctr{fill:#0006;stroke:#3ad1ff;stroke-width:1.5px;vector-effect:non-scaling-stroke;pointer-events:all;cursor:move}
.cp-over .cp-cinside{fill:transparent;pointer-events:all;cursor:move}
.cp-over .cp-cedge{stroke:transparent;pointer-events:stroke;vector-effect:non-scaling-stroke}
.cp-over .cp-cedge[data-crop=t],.cp-over .cp-cedge[data-crop=b]{cursor:ns-resize}
.cp-over .cp-cedge[data-crop=l],.cp-over .cp-cedge[data-crop=r]{cursor:ew-resize}
.mg-prop label.cp-scrub{cursor:ew-resize;user-select:none}
.mg-prop label.cp-scrub:hover{opacity:1;color:#3ad1ff}
.cp-pane{border:1px solid #ffffff14;border-radius:4px;margin:0 0 8px;background:#ffffff05}
.cp-pane.first{border-color:#ffcf3a55}
.cp-panehead{display:flex;align-items:center;gap:6px;padding:4px 6px;background:#ffffff0d;cursor:pointer;user-select:none;font-weight:600}
.cp-panehead .cp-panename{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:none;border:1px solid transparent;border-radius:3px;color:inherit;font:inherit;padding:1px 4px;cursor:text}
.cp-panehead .cp-panename::placeholder{color:inherit;opacity:1}
.cp-panehead .cp-panename:hover{border-color:#ffffff33}
.cp-panehead .cp-panename:focus{border-color:#ffffff66;background:#00000055;outline:none}
.cp-panehead .cp-panename:focus::placeholder{opacity:.4}
.cp-panehead .cp-panetile{flex:none;width:18px;height:14px;padding:0;border:1px solid #ffffff44;border-radius:3px;background:none;cursor:pointer}
.cp-panehead .cp-panetile::-webkit-color-swatch-wrapper{padding:0}
.cp-panehead .cp-panetile::-webkit-color-swatch{border:none;border-radius:2px}
.cp-panehead .cp-panetile::-moz-color-swatch{border:none;border-radius:2px}
.cp-panehead .cp-panetype{color:#9aa;font-weight:400;font-size:11px}
.cp-panehead button{padding:0 6px;min-width:0}
.cp-pane > .mg-prop,.cp-pane > .mg-empty,.cp-pane > div{margin-left:4px;margin-right:4px}
input.cp-newch{flex:1;min-width:0}
.cp-shuf2{display:grid;grid-template-columns:minmax(0,1fr) minmax(36px,.7fr) minmax(0,1fr);padding:6px 6px 2px;font-size:11px;user-select:none}
.cp-shuf2-col{display:flex;flex-direction:column;min-width:0}
.cp-shuf2-head{height:28px;display:flex;align-items:center;gap:5px;min-width:0}.cp-shuf2-col.out .cp-shuf2-head{justify-content:flex-start}
.cp-shuf2-head select.cp-shuf-layer{flex:1;min-width:0;width:0;font-size:11px;height:22px;padding:0 2px}.cp-shuf2-head.off .cp-shuf-layer{opacity:.55}
.cp-shuf2-tag{flex:0 0 auto;font-size:10px;font-weight:600;padding:1px 5px;border-radius:3px;background:#34343c;color:#c8c8d0}
.cp-shuf2-tag.t-B{background:#3d3524;color:#f0c674}.cp-shuf2-tag.t-A{background:#24353d;color:#7cc7e8}.cp-shuf2-tag.t-k,.cp-shuf2-tag.t-out{background:none;color:#8a8a92;font-weight:normal;padding:1px 2px}
.cp-shuf2-row{height:19px;display:flex;align-items:center;gap:6px}.cp-shuf2-col.in .cp-shuf2-row{justify-content:flex-end}
.cp-shuf2-row.off{opacity:.45}.cp-shuf2-row.unwired .cp-shuf2-lab{opacity:.45}
.cp-shuf2-lab{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.cp-shuf2-row.t-r .cp-shuf2-lab{color:#ff7070}.cp-shuf2-row.t-g .cp-shuf2-lab{color:#62d47e}.cp-shuf2-row.t-b .cp-shuf2-lab{color:#6eaaff}.cp-shuf2-row.t-a .cp-shuf2-lab{color:#e0e0e0}.cp-shuf2-row.t-x .cp-shuf2-lab{color:#c9a3ff}.cp-shuf2-row.t-k0 .cp-shuf2-lab,.cp-shuf2-row.t-k1 .cp-shuf2-lab{color:#9a9aa2}
span.cp-shuf-pin{box-sizing:border-box;flex:0 0 auto;width:11px;height:11px;border-radius:50%;border:2px solid #6a6a72;background:#18181c;cursor:crosshair}
span.cp-shuf-pin:hover{border-color:#fff}span.cp-shuf-pin.picked{box-shadow:0 0 0 2px #fff8}
span.cp-shuf-pin.t-r{border-color:#e05252}span.cp-shuf-pin.t-g{border-color:#46b864}span.cp-shuf-pin.t-b{border-color:#4a8ef0}span.cp-shuf-pin.t-a{border-color:#d0d0d0}span.cp-shuf-pin.t-x{border-color:#a47be6}span.cp-shuf-pin.t-k0{border-color:#555;background:#000}span.cp-shuf-pin.t-k1{border-color:#999;background:#fff}
.cp-shuf2-col.in span.cp-shuf-pin:not(.t-k0):not(.t-k1){background:currentColor}.cp-shuf2-col.in .t-r span.cp-shuf-pin{color:#e05252}.cp-shuf2-col.in .t-g span.cp-shuf-pin{color:#46b864}.cp-shuf2-col.in .t-b span.cp-shuf-pin{color:#4a8ef0}.cp-shuf2-col.in .t-a span.cp-shuf-pin{color:#d0d0d0}.cp-shuf2-col.in .t-x span.cp-shuf-pin{color:#a47be6}
.cp-shuf2-col.out span.cp-shuf-pin.on.t-r{background:#e05252}.cp-shuf2-col.out span.cp-shuf-pin.on.t-g{background:#46b864}.cp-shuf2-col.out span.cp-shuf-pin.on.t-b{background:#4a8ef0}.cp-shuf2-col.out span.cp-shuf-pin.on.t-a{background:#d0d0d0}.cp-shuf2-col.out span.cp-shuf-pin.on.t-x{background:#a47be6}
.cp-shuf2-mid{position:relative;min-width:0}.cp-shuf2-wires{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
line.cp-shuf2-wire{stroke-width:2;stroke:#9a9aa2;stroke-linecap:round}line.cp-shuf2-wire.t-r{stroke:#e05252}line.cp-shuf2-wire.t-g{stroke:#46b864}line.cp-shuf2-wire.t-b{stroke:#4a8ef0}line.cp-shuf2-wire.t-a{stroke:#d0d0d0}line.cp-shuf2-wire.t-x{stroke:#a47be6}line.cp-shuf2-wire.t-k0{stroke:#5a5a5a}line.cp-shuf2-wire.t-k1{stroke:#f4f4f4}
line.cp-shuf2-wire.temp{stroke-dasharray:4 3}
.cp-shuf-extra{padding:4px 6px!important}.cp-shuf-btns{display:flex;gap:4px;align-items:center;justify-content:flex-end;margin:6px 6px 2px}.cp-shuf-hint{flex:1;font-size:10px;color:#8a8a92;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cp-layerdlg .cp-field label{width:64px}.cp-layerdlg input.cp-layer-ch{flex:0 0 auto;width:48px}.cp-layerdlg .cp-layer-presets{flex-wrap:wrap;gap:4px}.cp-layerdlg .cp-layer-preset{padding:1px 7px}
.mg-prop textarea.cp-text{flex:1;min-width:0;resize:vertical;font:inherit;background:#1b1b1b;color:inherit;border:1px solid #3a3a3a;border-radius:3px;padding:3px 5px}.mg-empty.cp-warn{color:#e0a64a;opacity:.9}.cp-wbadge{position:absolute;left:-7px;top:-7px;width:14px;height:14px;border-radius:7px;background:#e0a64a;color:#111;font:700 10px/14px sans-serif;text-align:center;cursor:help}.cp-pane > .mg-empty.cp-ai{padding:6px 4px}.mg-prop.cp-btnrow{flex-wrap:wrap;gap:4px}.cp-cachebar{position:absolute;left:3px;right:3px;bottom:1px;height:3px;border-radius:2px;background-color:rgba(0,0,0,.28);pointer-events:none}.cp-pane > .mg-empty.cp-cacheinfo{padding:4px 4px 2px}
.mg-prop input.cp-mixed::placeholder{color:#c9a24a;opacity:1}.mg-prop.cp-mixedrow label{color:#c9a24a}.cp-multi{color:#9aa}
.cp-stage.drawing,.cp-stage.picking{cursor:crosshair}
.cp-cctabs,.cp-ccrange{display:flex;flex-wrap:wrap;gap:3px;margin:6px 0 4px}
.cp-cctabs .mg-btn,.cp-ccrange .mg-btn{flex:1 1 auto;padding:2px 6px}
.cp-ccwheels{display:grid;grid-template-columns:repeat(2,1fr);gap:6px;margin:4px 0}
.cp-ccwheel{display:flex;flex-direction:column;align-items:center;gap:2px}
.cp-ccwheel canvas{width:104px;height:104px;cursor:crosshair;touch-action:none}
.cp-ccval{font-size:11px;opacity:.75;text-align:center}
.cp-ccluma{width:100%;height:70px;background:rgba(0,0,0,.25);border-radius:3px}
.cp-node.cp-group{border:1px solid #000a;border-radius:6px;box-shadow:0 0 0 3px #0005,0 1px 3px #0008}
.cp-node .cp-gbadge{position:absolute;left:5px;top:50%;transform:translateY(-50%);font-size:12px;opacity:.65;pointer-events:none}
.cp-node.cp-gio{border-radius:14px}
.cp-node.cp-dot{width:${C.DOT}px;height:${C.DOT}px;border-radius:50%;padding:0}
.cp-node.cp-dot .cp-port{width:9px;height:9px;margin-left:-4.5px;opacity:0}
.cp-node.cp-dot:hover .cp-port,.cp-node.cp-dot.sel .cp-port{opacity:1}
.cp-node.cp-dot .cp-port.in{left:50%;top:-5px}.cp-node.cp-dot .cp-port.out{bottom:-5px}
.cp-backdrop{position:absolute;border-radius:4px;border:1px solid #0006;pointer-events:none}
.cp-backdrop.sel{outline:2px solid #ffcf3a;outline-offset:1px}
.cp-bdhead{position:absolute;left:0;right:0;top:0;height:26px;padding:4px 8px;font-weight:700;font-size:13px;color:#fff;text-shadow:0 1px 2px #000;pointer-events:auto;cursor:grab;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;border-radius:4px 4px 0 0}
.cp-bdsize{position:absolute;right:0;bottom:0;width:14px;height:14px;cursor:nwse-resize;pointer-events:auto;background:linear-gradient(135deg,transparent 50%,#ffffff66 50%);border-radius:0 0 4px 0}
.cp-sticky{position:absolute;border-radius:3px;box-shadow:0 2px 6px #0009;color:#111;padding:6px 8px;font-size:12px;white-space:pre-wrap;overflow:hidden;cursor:grab;word-break:break-word}
.cp-sticky.empty{color:#1118}
.cp-sticky.sel{outline:2px solid #ffcf3a;outline-offset:1px}
.cp-sticky textarea{position:absolute;inset:0;width:100%;height:100%;resize:none;background:#fff6;border:0;font:inherit;color:#111;padding:6px 8px;outline:none}
.cp-xbadge{position:absolute;right:-6px;top:-9px;font-size:10px;font-weight:700;background:#2ec27e;color:#111;border-radius:7px;padding:0 4px;pointer-events:none}
.cp-wires path.cp-link{stroke:#2ec27e;stroke-width:1.2;stroke-dasharray:2 4;fill:none}
.cp-crumbs{display:flex;align-items:center;gap:2px;margin-left:6px;background:#26262c;border:1px solid #44444c;border-radius:3px;padding:0 4px;color:#8a8a92}
.cp-crumbs button{background:none;border:0;color:#d8d8dc;font:inherit;padding:2px 4px;cursor:pointer}.cp-crumbs button:hover{color:#ffcf3a}
.cp-crumbs button.cp-here{color:#ffcf3a;font-weight:600;cursor:default}
.cp-graph.in-group{box-shadow:inset 0 0 0 2px #6f9fe066}
.mg-prop.cp-exprrow > label{color:#2ec27e}
.mg-key.cp-eqbtn{cursor:pointer;color:#7a7a84;font-weight:700}.mg-key.cp-eqbtn:hover,.mg-key.cp-eqbtn.on{color:#2ec27e}
.cp-exprline{display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin:0 4px 5px 26px}
.cp-exprline .cp-xin{display:flex;align-items:center;gap:3px;flex:1 1 100%;min-width:0}
.cp-exprline .cp-xin span{font:11px ui-monospace,Consolas,monospace;color:#2ec27e;min-width:1.4em}
.cp-exprline input,.cp-exprline select{flex:1;min-width:0;background:#10161a;border:1px solid #2ec27e66;color:#bff0d4;font:11px/1.3 ui-monospace,Consolas,monospace;padding:2px 4px}
.cp-exprline input.bad{border-color:#ff6a5a;color:#ffb0a8}
.cp-exprline input.cp-xnum{flex:0 0 4.5em}
.cp-exprline .mg-btn{padding:1px 6px}
.cp-tmrow .cp-tmdel{color:#8a8a92;margin-left:6px}.cp-tmrow .cp-tmdel:hover,.cp-tmrow .cp-tmdel.armed{color:#ff6a5a}
.cp-swatches{display:flex;flex-wrap:wrap;gap:4px;padding:4px 8px;max-width:170px}
.cp-swatches span{width:18px;height:18px;border-radius:3px;border:1px solid #0008;cursor:pointer}
.cp-swatches span:hover{outline:2px solid #fff}
`;
export const CAT_COLOR = { Image: "#9aa6b8", Merge: "#6f9fe0", Transform: "#b39ddb", Color: "#86c98a", Filter: "#e0a060", Other: "#c8c8c8",
    Channel: "#9b8a6a", Time: "#d98fb0", Keyer: "#5fc4b8", Draw: "#d6c86a",
    "3D": "#7fb3d5", Deep: "#8c7fd5", Views: "#d5a07f", VFX: "#e07fa8" };
const KIND_ICON = { layer: "▣", background: "▤", group: "⧉" };
/** The channel menu's names for rgba's channels ("r" -> "red"), from the labels the viewer already uses. */
const CHAN_LABEL = Object.fromEntries(C.VIEW_CHANNELS.filter(([c]) => c !== "rgb").map(([c, l]) => [c, l.toLowerCase()]));

const el = (doc, tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
};
const NS = "http://www.w3.org/2000/svg";
const svgEl = (doc, tag, attrs = {}) => { const n = doc.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
const r3 = (x) => Math.round(x * 1000) / 1000;
const hex2 = (v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
const toHex = (c) => "#" + [0, 1, 2].map((i) => hex2(C.linearToSrgb(Math.max(0, Math.min(1, c[i]))))).join("");
const fromHex = (h, a) => [1, 3, 5].map((i) => C.srgbToLinear(parseInt(h.slice(i, i + 2), 16) / 255)).concat([a]);

/** The editor's look (and Motion's, which it shares) in a document or shadow root, once. The node graph may be
 *  shown outside the viewer (ComfyUI's bottom panel, imageViewer_compComfyTab.js), so this is not only the viewer's. */
const GRID_KEY = "imageviewer.comp.grid";
/** The node graph's grid: shown, and whether nodes snap to it (per viewer, in localStorage). */
function loadGrid() {
    try { const v = JSON.parse(localStorage.getItem(GRID_KEY) || "null"); if (v && typeof v === "object") return { show: v.show !== false, snap: v.snap !== false }; }
    catch (_) { /* none kept */ }
    return { show: true, snap: true };
}
function keepGrid(g) { try { localStorage.setItem(GRID_KEY, JSON.stringify(g)); } catch (_) { /* not kept */ } }

export function installCompStyles(rootNode) {
    const doc = rootNode.ownerDocument || rootNode;
    for (const [attr, text] of [["data-mg", MG_CSS], ["data-comp", CSS + PAINT_TOOL_CSS + VIEW_TOOLS_CSS + WUI.CSS], ["data-kl", KL.KL_CSS]]) {
        if (!rootNode.querySelector || !rootNode.querySelector(`style[${attr}]`)) {
            const style = el(doc, "style"); style.setAttribute(attr, "1"); style.textContent = text;
            (rootNode.head || rootNode).appendChild(style);
        }
    }
}

export function createCompEditor(host, opts = {}) {
    const o = opts;
    const doc = host.ownerDocument;
    const rootNode = host.getRootNode ? host.getRootNode() : doc;
    const st = {
        comp: null, path: "", dirty: false, hist: new Mo.History(), sel: [], view: null, frame: 0,
        proxy: "auto", channel: "rgb", ev: 0, layer: "rgba", zoom: { s: 1, x: 0, y: 0, fit: true }, graph: { s: 1, x: 40, y: 40, fitted: false },
        layerSel: null, draw: null, pick: null, ocio: null, display: "",
        grid: loadGrid(),
        held: null,                 // "a" (lay out) / "y" (cut wires) while that key is held over the graph
        heldCode: "",               // the physical key it went down on (e.code), matched at the keyup
        batch: new Map(), batchN: 0, // when each selected node joined the selection (one box = one batch)
        eye: null,                  // the view the picture is made in (a comp with views)
        lt: { zoom: 1, open: new Set() }, // the Layers timeline: its zoom, the layers unfolded (by Merge id, or "bg")
        lkeys: [],                  // the keys picked in the Layers timeline: [{id, prop, f}]
        scope: [],                  // the groups the graph is inside (their ids from the top); [] = the comp itself
        tools: null,                // the tool library's list, once asked
        exprOpen: null,             // "<node>:<param>" whose expression line is open without an expression yet
    };
    // OCIO transforms baked for the preview, by ocioKey: {lut, at, why} once answered, the promise while asked.
    // Every draw waits for the SAME request (a second draw during a slow first bake once found nothing, drew
    // the plain picture, and the first draw - stale by then - was thrown away: the display menu did nothing);
    // a refusal is asked again after LUT_RETRY_MS, and said in the info line.
    const luts = new Map(), lutAsk = new Map();
    const LUT_RETRY_MS = 15000;
    const lutOf = (spec) => { const e = luts.get(C.OC.ocioKey(spec)); return (e && e.lut) || null; };
    // st.display: "" the working space (plain sRGB without OCIO), or "\u0003<colourspace>": the picture's values read as that colourspace
    // and shown on the plain sRGB encoding (st.ocio.srgb = comp_ocio.srgb_out: never a view that tone-maps, so
    // sRGB -> ACEScg in a node and ACEScg here gives the picture back). Anything else (an older save naming a
    // display / view), or a server that does not say what its sRGB is, is the plain curve.
    const displaySpec = () => {
        const info = st.ocio && !st.ocio.then ? st.ocio : null;
        // "": the working space shown on sRGB. A Read of an sRGB file brings it INTO the working space (comp_io
        // srgb_into_working), so in an ACES config that is ACEScg -> linear Rec.709 (a matrix), then the curve.
        if (!st.display || st.display[0] !== "\u0003") {
            if (!info || !info.srgb_linear || !info.working || info.working === info.srgb_linear) return null;
            return { src: info.working, dst: info.srgb_linear };
        }
        if (!info || !info.srgb) return null;
        // Into linear Rec.709 when the config has it (an exact matrix for a linear input), the curve put on
        // by viewEncode (displayCurve); else straight into the encoded values.
        if (info.srgb_linear) return { src: st.display.slice(1), dst: info.srgb_linear };
        return Object.assign({ src: st.display.slice(1) }, info.srgb);
    };
    const displayCurve = (ds) => !!(ds && st.ocio && !st.ocio.then && st.ocio.srgb_linear && ds.dst === st.ocio.srgb_linear);
    async function needLuts(specs) {
        if (!o.ocioLut) return;
        await Promise.all(specs.map((spec) => {
            const k = C.OC.ocioKey(spec);
            const had = luts.get(k);
            if (had && (had.lut || performance.now() - had.at < LUT_RETRY_MS)) return null;
            if (!lutAsk.has(k)) {
                lutAsk.set(k, (async () => {
                    let lut = null, why = "";
                    try { lut = await o.ocioLut(spec); if (!lut) why = "the server could not bake it"; } catch (e) { why = String((e && e.message) || e); }
                    luts.set(k, { lut, at: performance.now(), why });
                    lutAsk.delete(k);
                })());
            }
            return lutAsk.get(k);
        }));
    }
    if (o.ocioInfo) o.ocioInfo().then((info) => { st.ocio = info; if (st.comp) { renderBar(); renderProps(); } }).catch(() => {});
    // Every node's results, kept between renders within CACHE_BYTES (renderNode's ctx.cache, cacheAll): a change
    // makes again only what is downstream of it, and a frame seen before (or rendered ahead) comes back at once.
    const heavy = new Map();
    const CACHE_BYTES = 640 * 1024 * 1024;
    // The frames of the picture on screen whose result is kept: f -> {key, hash, id, scale} (cachedFrames()).
    const frameKeys = new Map();
    let ahead = null;           // the frames being rendered ahead while nothing else happens
    const AHEAD = 48;
    // ── the Cache node (imageViewer_compCache.js): the page's one store is `ctx.hold` of the renders here; a
    // frame it keeps needs nothing above the node, so its footage is not even read. A node set to disk also
    // writes its frames to the ComfyUI machine (o.cacheDisk: list / get / put / clear) and reads them back. ──
    const frameStore = o.hold === false ? null : holdStore;
    const holdCtx = (scale, view) => ({ hold: frameStore, scale, view: view === undefined ? eyeNow() : view, ocio: lutOf });
    /** What a draw of `id` at f reads: its footage, less what a Cache node above it keeps ({held: true} entries). */
    const needsOf = (id, f, scale, view) => {
        const v = view === undefined ? eyeNow() : view;
        return C.sourceNeeds(st.comp, id, f, v, frameStore ? C.heldBy(st.comp, holdCtx(scale, v)) : null);
    };
    const diskKnown = new Map();   // base -> Set of the frames the disk has (asked once per base)
    const diskAsk = new Map();
    function diskList(base) {
        if (diskKnown.has(base)) return Promise.resolve(diskKnown.get(base));
        if (!diskAsk.has(base)) {
            diskAsk.set(base, (async () => {
                let fr = [];
                try { fr = (await o.cacheDisk.list(base)) || []; } catch (_) { /* none */ }
                diskKnown.set(base, new Set(fr));
                diskAsk.delete(base);
                return diskKnown.get(base);
            })());
        }
        return diskAsk.get(base);
    }
    /** Frames of disk Cache nodes that `id` at f would read, brought from the disk into the store first. */
    async function fromDisk(id, f, scale, view) {
        if (!frameStore || !o.cacheDisk || !st.comp) return 0;
        const hc = holdCtx(scale, view);
        let got = 0;
        for (let pass = 0; pass < 2; pass++) {
            const want = [], unknown = new Set();
            C.sourceNeeds(st.comp, id, f, hc.view, (n, g, v) => {
                const k = C.holdKey(st.comp, n.id, g, hc, v);
                if (!k) return false;
                if (frameStore.has(k.key)) return true;
                if ((n.store || "memory") !== "disk") return false;
                const fr = diskKnown.get(k.base);
                if (!fr) { unknown.add(k.base); return false; }
                if (fr.has(k.f)) { want.push(k); return true; }
                return false;
            });
            for (const k of want) {
                const buf = await o.cacheDisk.get(k.base, k.f).catch(() => null);
                const e = buf && unpackEntry(buf, k.base, k.f);
                if (e && st.comp) { frameStore.adopt(k.key, e); got++; } else { const fr = diskKnown.get(k.base); if (fr) fr.delete(k.f); }
            }
            if (!unknown.size) break;
            await Promise.all([...unknown].map(diskList));
        }
        return got;
    }
    // Frames written to the disk one after the other (at most DISK_QUEUE waiting; more are left out).
    let diskChain = Promise.resolve(), diskWaiting = 0;
    const DISK_QUEUE = 32;
    /** renderNode's `onHold`: a frame a Cache node just kept (to the disk too when it is set to disk). */
    function onHold(nid, hk, n) {
        cacheChanged();
        if (!o.cacheDisk || (n.store || "memory") !== "disk" || diskWaiting >= DISK_QUEUE) return;
        const e = frameStore.raw(hk.key);
        if (!e) return;
        const bytes = packEntry(e);
        diskWaiting++;
        diskChain = diskChain.then(() => o.cacheDisk.put(hk.base, hk.f, bytes)).then(() => {
            let fr = diskKnown.get(hk.base);
            if (!fr) diskKnown.set(hk.base, (fr = new Set()));
            fr.add(hk.f);
        }).catch(() => {}).finally(() => { diskWaiting--; cacheChanged(); });
    }
    /** Cache node `cid` as it is now: {base, frames (memory), disk (Set or null while asked), bytes, of}. */
    function cacheState(cid) {
        const n = st.comp && G.flatNode(st.comp, cid);
        if (!n || !frameStore) return null;
        const k = C.holdKey(st.comp, cid, st.frame, holdCtx(scaleNow()));
        if (!k) return null;
        const disk = (n.store || "memory") === "disk" && o.cacheDisk ? diskKnown.get(k.base) || null : null;
        if ((n.store || "memory") === "disk" && o.cacheDisk && !disk) diskList(k.base).then(cacheChanged);
        return { base: k.base, frames: frameStore.frames(k.base), disk, bytes: frameStore.bytesOf(k.base), of: st.comp.format.frames, store: n.store || "memory" };
    }
    const fills = new Map();   // Cache node id -> {stop, done, of}: "Cache all frames" running
    /** Every frame of Cache node `cid` made and kept, one after the other (Stop ends it). */
    async function cacheFill(cid) {
        if (!frameStore || !st.comp || fills.has(cid)) return 0;
        const F = st.comp.format.frames, scale = scaleNow(), view = eyeNow();
        const job = { stop: false, done: 0, of: F };
        fills.set(cid, job);
        aheadStop();
        renderProps();
        let made = 0;
        try {
            for (let f = 0; f < F && !job.stop && st.comp; f++) {
                const k = C.holdKey(st.comp, cid, f, holdCtx(scale, view), view);
                if (k && !frameStore.has(k.key)) await fromDisk(cid, f, scale, view);
                if (k && !frameStore.has(k.key)) {
                    const pics = new Map();
                    try {
                        await needLuts(C.ocioNeeds(st.comp, f).map((x) => x.spec));
                        await loadNeeds(needsOf(cid, f, scale, view), pics, scale);
                    } catch (_) { /* made without */ }
                    if (job.stop || !st.comp) break;
                    C.renderNode(st.comp, cid, f, { ...sourcesCtx(pics), view, scale, matte, ocio: lutOf, hold: frameStore, onHold, traces: [] });
                    made++;
                }
                job.done = f + 1;
                cacheChanged();
                // A breath between frames, so the page stays live (and Stop can be pressed).
                await new Promise((r) => win().setTimeout(r, 0));
            }
        } finally {
            fills.delete(cid);
            renderProps();
            cacheChanged();
        }
        return made;
    }
    function cacheClear(cid) {
        const cs = cacheState(cid);
        if (!cs) return;
        frameStore.clear(cs.base);
        if (cs.store === "disk" && o.cacheDisk) {
            diskKnown.set(cs.base, new Set());
            o.cacheDisk.clear(cs.base).catch(() => {}).finally(cacheChanged);
        }
        cacheChanged();
        queueRender();
    }
    /** The runs of frames of `has` as a CSS gradient over `of` frames (the Cache node's bar in the graph). */
    function runsGradient(of, has, colour) {
        if (!(of > 0)) return "none";
        const stops = [];
        for (let f = 0; f < of; f++) {
            if (!has(f)) continue;
            let e = f;
            while (e + 1 < of && has(e + 1)) e++;
            const a = (f / of * 100).toFixed(3), b = ((e + 1) / of * 100).toFixed(3);
            stops.push(`transparent ${a}%`, `${colour} ${a}%`, `${colour} ${b}%`, `transparent ${b}%`);
            f = e;
        }
        return stops.length ? `linear-gradient(90deg, ${stops.join(", ")})` : "none";
    }
    /** The Cache nodes' info lines and bars, again (at most once a frame). */
    let cachePaintQueued = false;
    function cacheChanged() {
        if (o.onCache) o.onCache();
        if (cachePaintQueued) return;
        cachePaintQueued = true;
        win().requestAnimationFrame(() => { cachePaintQueued = false; paintCaches(); });
    }
    function paintCaches() {
        if (!st.comp) return;
        // The graph is in the editor's root; Parameters may be a panel of its own (props, or a pinned one).
        const hosts = [...new Set([root, graph, props, propsHost])];
        const all = (sel) => hosts.flatMap((h) => [...h.querySelectorAll(sel)]);
        for (const bar of all("[data-cache-bar]")) {
            const cs = cacheState(bar.dataset.cacheBar);
            bar.style.backgroundImage = cs ? runsGradient(cs.of, (f) => cs.frames.has(f) || (cs.disk && cs.disk.has(f)), "#4aa3ff") : "none";
            const memOnly = cs ? runsGradient(cs.of, (f) => cs.frames.has(f), "#7fd3ff") : "none";
            bar.style.backgroundImage = memOnly !== "none" && bar.style.backgroundImage !== "none" ? `${memOnly}, ${bar.style.backgroundImage}` : bar.style.backgroundImage;
        }
        for (const line of all("[data-cache-info]")) {
            const cid = line.dataset.cacheInfo, cs = cacheState(cid), job = fills.get(cid);
            if (!cs) { line.textContent = ""; continue; }
            const mb = (b) => (b >= 1024 * 1024 * 1024 ? `${(b / 1024 / 1024 / 1024).toFixed(1)} GB` : b >= 1024 * 1024 ? `${Math.round(b / 1024 / 1024)} MB` : `${Math.ceil(b / 1024)} KB`);
            const disk = cs.store !== "disk" ? "" : !o.cacheDisk ? " Disk: not here." : cs.disk ? ` On disk: ${cs.disk.size}.` : " On disk: asking…";
            line.textContent = (job ? `Caching… frame ${job.done} of ${job.of}. ` : "")
                + `Kept: ${cs.frames.size} of ${cs.of} frames (${mb(cs.bytes)}) in memory.${disk}`
                + ` All Cache nodes: ${mb(frameStore.bytes)} of ${mb(frameStore.budget)}.`;
        }
    }
    const holdOff = frameStore ? frameStore.onChange(() => cacheChanged()) : null;
    /** The frames of the picture on screen that need no footage: every Cache node above it keeps them. */
    function heldFrames() {
        const out = new Set();
        if (!st.comp || !frameStore) return out;
        const id = viewedId(), view = eyeNow(), hc = holdCtx(scaleNow(), view);
        const needs = C.sourceNeeds(st.comp, id, st.frame, view, () => true);
        const cs = needs.filter((x) => x.held);
        if (!cs.length || cs.length !== needs.filter((x) => !x.engine).length) return out;
        let common = null;
        for (const { node: n, frame: g, view: v } of cs) {
            const k = C.holdKey(st.comp, n.id, g, hc, v);
            const fr = k ? frameStore.frames(k.base) : new Set();
            common = common ? new Set([...common].filter((f) => fr.has(f))) : fr;
        }
        return common || out;
    }
    // The GPU preview (imageViewer_compGpu.js): on by default where WebGL2 with float targets is there (localStorage
    // imageviewer.comp.gpu "off" turns it off); a failure turns it off for the session and says so in the info line.
    let gpu = null, gpuTried = false, gpuWhy = "", lastRoi = null;
    const gpuWanted = () => { try { return localStorage.getItem("imageviewer.comp.gpu") !== "off"; } catch (_) { return true; } };
    function gpuNow() {
        if (!gpuWanted() || gpuWhy) return null;
        if (!gpuTried) { gpuTried = true; try { gpu = createCompGpu(doc); if (!gpu) gpuWhy = "no WebGL2 float targets"; } catch (e) { gpuWhy = String((e && e.message) || e); } }
        return gpu;
    }
    /** The part of the picture on screen (pixels of the picture at `scale`), or null when most of it shows. */
    // ── the render region (the bar's region button, Alt+W): only a box of the picture is worked ──
    // Kept per viewer as shares of the picture on show (left, top, right, bottom; y down), so it fits any size.
    const REGION_KEY = "imageviewer.comp.region";
    st.region = (() => {
        try {
            const r = JSON.parse(localStorage.getItem(REGION_KEY) || "null");
            if (r && Array.isArray(r.box) && r.box.length === 4 && r.box.every(Number.isFinite)) return { on: !!r.on, box: r.box };
        } catch (_) { /* not kept */ }
        return { on: false, box: [0.25, 0.25, 0.75, 0.75] };
    })();
    const keepRegion = () => { try { localStorage.setItem(REGION_KEY, JSON.stringify(st.region)); } catch (_) { /* not kept */ } };
    function setRegion(on, box) {
        if (box) st.region.box = cleanRegion(box);
        st.region.on = !!on;
        keepRegion(); renderBar(); renderOverlay(); queueRender();
    }
    /** A box of shares held inside the picture, at least 2 % each way, its corners in order. */
    function cleanRegion(b) {
        const cl = (v) => Math.max(0, Math.min(1, Number(v) || 0));
        let [x0, y0, x1, y1] = b.map(cl);
        if (x1 < x0) [x0, x1] = [x1, x0];
        if (y1 < y0) [y0, y1] = [y1, y0];
        if (x1 - x0 < 0.02) { x1 = Math.min(1, x0 + 0.02); x0 = x1 - 0.02; }
        if (y1 - y0 < 0.02) { y1 = Math.min(1, y0 + 0.02); y0 = y1 - 0.02; }
        return [x0, y0, x1, y1];
    }
    /** The region in pixels of a picture at `scale` ([x0, y0, x1, y1], y down), or null while it is off. */
    function regionPx(scale) {
        if (!st.region.on) return null;
        const vf = viewFmt(), b = st.region.box;
        return [Math.floor(b[0] * vf.width * scale), Math.floor(b[1] * vf.height * scale), Math.ceil(b[2] * vf.width * scale), Math.ceil(b[3] * vf.height * scale)];
    }
    /** What is worked of the picture: the part on screen, and of it only the region when that is on. */
    function workRegion(scale) {
        const vis = visibleRegion(scale), rg = regionPx(scale);
        if (!rg) return vis;
        if (!vis) return rg;
        const r = [Math.max(vis[0], rg[0]), Math.max(vis[1], rg[1]), Math.min(vis[2], rg[2]), Math.min(vis[3], rg[3])];
        return r[2] > r[0] && r[3] > r[1] ? r : [0, 0, 0, 0];
    }
    function visibleRegion(scale) {
        if (st.zoom.fit) return null;
        const vf = viewFmt(), Wd = stage.clientWidth || 1, Hd = stage.clientHeight || 1;
        const x0 = Math.max(0, -st.zoom.x / st.zoom.s), y0 = Math.max(0, -st.zoom.y / st.zoom.s);
        const x1 = Math.min(vf.width, (Wd - st.zoom.x) / st.zoom.s), y1 = Math.min(vf.height, (Hd - st.zoom.y) / st.zoom.s);
        if (x1 <= x0 || y1 <= y0) return [0, 0, 0, 0];
        if ((x1 - x0) * (y1 - y0) > 0.7 * vf.width * vf.height) return null;
        return [Math.floor(x0 * scale) - 2, Math.floor(y0 * scale) - 2, Math.ceil(x1 * scale) + 2, Math.ceil(y1 * scale) + 2];
    }
    /**
     * Node id's picture at f: from the cache, else the GPU (a region only when `roi`: not kept then), else renderNode.
     * `aheadOnly`: keep only this picture (rendering ahead).
     */
    function picture(id, f, scale, pics, roi, aheadOnly, noTrace) {
        const ctx = { ...sourcesCtx(pics), scale, cache: heavy, matte, ocio: lutOf, noTrace: !!(aheadOnly || noTrace),
            cacheBytes: CACHE_BYTES, keysUsed: new Map(), ...(aheadOnly ? { cacheIds: new Set([id]) } : { cacheAll: true }),
            // A Cache node keeps what it passes, only at the picture's own size (not the smaller one while moving).
            hold: frameStore, onHold, holdPut: !!aheadOnly || !noTrace, holdHits: [] };
        const key = C.resultKey(st.comp, id, f, ctx);
        if (heavy.has(key)) { const kept = heavy.get(key); heavy.delete(key); heavy.set(key, kept); const im = kept.img; im.ch = kept.ex; ctx.keysUsed.set(`${id}@${f}`, key); return { img: im, ctx, how: "kept" }; }
        // The GPU does not make views (a view's own settings, its Reads): a comp with views is drawn on the CPU.
        const g = C.viewsOf(st.comp).length ? null : gpuNow();
        if (g) {
            try {
                const im = g.render(st.comp, id, f, ctx, roi);
                if (im) {
                    if (!im.roi) { C.cacheKeep(heavy, key, { img: im, ex: {} }, CACHE_BYTES); ctx.keysUsed.set(`${id}@${f}`, key); }
                    return { img: im, ctx, how: im.roi ? "gpu, region" : "gpu" };
                }
            } catch (e) { gpuWhy = String((e && e.message) || e); gpu = null; }
        }
        return { img: C.renderNode(st.comp, id, f, ctx), ctx, how: "cpu" };
    }
    let lastPics = null;
    let lastPhases = null, drawCount = 0;
    // While something changes quickly (a value dragged, the timeline scrubbed) a picture that costs more than
    // PROXY_BUDGET_MS is made smaller - a half or a quarter of the preview's size each way, from the same
    // footage - and the picture at its own size follows PROXY_SETTLE_MS after the last change. Only the picture
    // while moving is smaller: what stays on screen is the ordinary preview.
    const PROXY_AFTER_MS = 300, PROXY_SETTLE_MS = 320;
    let PROXY_BUDGET_MS = 60;
    let fullCost = 0, lastDrawEnd = -1e9, settleTimer = 0, lastProxy = 1;
    let renderGen = 0, renderQueued = false, lastMs = 0, lastScale = 1, lastShown = 0, drawnGen = 0, lastHow = "cpu";
    const SHOW_EVERY_MS = 120;
    const infos = new Map();

    installCompStyles(rootNode);

    // ── skeleton ─────────────────────────────────────────────────────────────
    host.replaceChildren();
    const root = el(doc, "div", "cp-root"); root.tabIndex = 0;
    const bar = el(doc, "div", "mg-bar cp-bar");
    const stage = el(doc, "div", "cp-stage");
    const canvas = el(doc, "canvas", "cp-canvas");
    const info = el(doc, "div", "cp-info");
    const over = svgEl(doc, "svg", { class: "cp-over" });
    stage.append(canvas, over, info);
    // The 3D room beside the picture (side by side), or over it: roomSide is only shown while it holds the room.
    const views = el(doc, "div", "cp-twin");
    const roomSide = el(doc, "div", "cp-roomside");
    views.append(stage, roomSide);
    root.append(bar, views);
    // A press in the room (which keeps its presses to itself) still puts the keys on the comp.
    roomSide.addEventListener("pointerdown", () => root.focus({ preventScroll: true }), true);
    stage.addEventListener("pointerdown", () => { if (st.room) root.focus({ preventScroll: true }); }, true);
    host.append(root);
    const graph = el(doc, "div", "cp-graph"); graph.tabIndex = 0;
    // Further views of the same graph (dock instances of the Node Graph panel, imageViewer_compGraphView.js):
    // each draws itself after every graph render, with a viewport of its own.
    const graphViews = new Set();
    const world = el(doc, "div", "cp-world");
    const wires = svgEl(doc, "svg", { class: "cp-wires" });
    world.append(wires);
    graph.append(world, el(doc, "div", "cp-hint", "Tab or right-click: add a node · drag: pan · Shift+drag: select · 1 or 👁: show it in the picture · D: disable · Del: delete · F: frame all · Ctrl+G: group · M, C, G, B, T…: drop a node · ?: all keys"));
    // In and out of a panel are buttons at its top left (Add here): the list Tab opens.
    const gbar = el(doc, "div", "cp-gbar");
    const addBtn = el(doc, "button", "mg-btn cp-add");
    addBtn.title = "Add a node (Tab) - with a node selected, it goes in under it; else at the pointer";
    addBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 12h8"/><path d="M12 8v8"/></svg><span>Add</span>';
    addBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    addBtn.addEventListener("click", (e) => { e.stopPropagation(); tabMenu({ left: 6, top: 34 }); });
    const ICON = {
        grid: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>',
        snap: '<path d="m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15"/><path d="m5 8 4 4"/><path d="m12 15 4 4"/>',
        align: '<rect width="6" height="16" x="4" y="6" rx="2"/><rect width="6" height="9" x="14" y="6" rx="2"/><path d="M22 2H2"/>',
    };
    const gbtn = (icon, title, fn) => {
        const b = el(doc, "button", "mg-btn cp-ib");
        b.title = title;
        b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON[icon]}</svg>`;
        b.addEventListener("pointerdown", (e) => e.stopPropagation());
        b.addEventListener("click", (e) => { e.stopPropagation(); fn(b); });
        return b;
    };
    const gridBtn = gbtn("grid", "Show the grid (Shift+G)", () => setGrid({ show: !st.grid.show }));
    const snapBtn = gbtn("snap", "Snap nodes to the grid (S; hold Shift while dragging to place freely)", () => setGrid({ snap: !st.grid.snap }));
    const alignBtn = gbtn("align", "Align the selected nodes", (b) => popMenu(b, alignItems()));
    const keysBtn = el(doc, "button", "mg-btn cp-ib cp-keys-btn", "?");
    keysBtn.title = "Keys: the single-key node hotkeys and the graph's other keys (?)";
    keysBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    keysBtn.addEventListener("click", (e) => { e.stopPropagation(); keysOverlay(graph); });
    gridBtn.classList.add("cp-grid-btn"); snapBtn.classList.add("cp-snap-btn"); alignBtn.classList.add("cp-align-btn");
    const crumbs = el(doc, "div", "cp-crumbs");
    gbar.append(addBtn, gridBtn, snapBtn, alignBtn, keysBtn, crumbs);
    graph.append(gbar);
    const props = el(doc, "div", "mg-side mg-part"); props.tabIndex = 0;
    // Further views of the props bin (dock instances of the Parameters panel, imageViewer_paramsInstance.js):
    // each draws itself after every props render, into a host of its own and with a node set of its own.
    const propsViews = new Set();
    const layers = el(doc, "div", "cp-layers"); layers.tabIndex = 0;
    // The Layers panel is a timeline: a bar of actions over a scroller that is never replaced (drags hold its pointer).
    const lbarEl = el(doc, "div", "cp-lbar"), lscroll = el(doc, "div", "cp-lrows");
    layers.append(lbarEl, lscroll);
    // The Curve Editor and the Dope Sheet are the 3D space's own (imageViewer_compAnim.js, Sebastian 2026-12-03):
    // the same editors over the comp's nodes; every change is one undo step here.
    const curvesEl = el(doc, "div", "cp-anim-part cp-curves-part");
    const dopeEl = el(doc, "div", "cp-anim-part cp-dope-part");
    const parts = { graph, props, layers, curves: curvesEl, dope: dopeEl };
    const NUMERIC = (v) => typeof v === "number" || (Array.isArray(v) && v.length > 0 && v.length <= 4 && v.every((x) => typeof x === "number"));
    let animUI = null, animPushed = false;
    function anim() {
        if (animUI) return animUI;
        animUI = createCompAnim(o.viewer || null, {
            nodes: () => (st.comp ? [primary(), ...st.sel.map(node)].filter((n, i, a) => n && a.indexOf(n) === i) : []),
            allNodes: () => (st.comp ? gc().nodes || [] : []),
            select: (ids, add) => select(ids, { add }),
            paramsOf: (n) => {
                const t = n && C.NODE_TYPES[n.type];
                if (!t) return [];
                const out = Object.entries(t.params).filter(([p, d]) => d && d.key && NUMERIC(n[p] !== undefined ? n[p] : d.def));
                for (const [p, d] of C.EX.wfParams(n)) if (d && d.key && NUMERIC(n[p] !== undefined ? n[p] : d.def)) out.push([p, d]);
                return out;
            },
            valueAt: (n, p, f) => C.paramAt(n, p, f),
            range: () => ({ min: 0, max: Math.max(1, (st.comp ? st.comp.format.frames : 2) - 1) }),
            frame: () => st.frame,
            seek: (f) => setFrame(f),
            begin: () => { if (liveBak.size) liveRestore(); st.hist.push(st.comp); animPushed = true; },
            live: () => { queueRender(); renderOverlay(); },
            end: (changed) => {
                if (!animPushed) return;
                animPushed = false;
                if (!changed) { st.hist.past.pop(); return; }
                st.dirty = true;
                refresh(["bar", "props", "stage", "graph", "layers"]);
            },
            win: () => win(),
        });
        animUI.curves(curvesEl);
        animUI.dope(dopeEl);
        return animUI;
    }
    const animShown = () => curvesEl.isConnected || dopeEl.isConnected;
    const animDraw = () => { if (animShown()) anim().draw(); };

    const btn = (label, title, fn, cls = "") => { const b = el(doc, "button", "mg-btn " + cls, label); b.title = title; b.onclick = fn; return b; };
    /** A button of the viewer bar: an icon, and words after it when given. */
    const tb = (icon, label, title, fn, cls = "") => {
        const b = el(doc, "button", "mg-btn cp-tbtn " + cls);
        b.title = title; b.onclick = fn; b.innerHTML = svgIcon(icon);
        if (label) b.append(el(doc, "span", "", label));
        return b;
    };
    const toast = (m, sev) => { try { o.notify(m, sev); } catch (_) { /* no toasts */ } };
    const comp = () => st.comp;
    const fmt = () => st.comp.format;
    // The Paint node's tool (imageViewer_compPaintTool.js): strokes on the picture while a Paint node is on top.
    const paintTool = createPaintTool({
        doc, el, svgEl, stage, btn, toHex, fromHex,
        numInput: (v, step, fn, d) => numInput(v, step, fn, d),
        primary: () => primary(), node: (id) => node(id), comp: () => gc(), frame: () => st.frame,
        compXY: (e) => compXY(e), inFmt: (n) => inFmt(n), downBy: (f) => downBy(f), zoom: () => st.zoom.s || 1, layer: () => layer,
        push: () => { if (liveBak.size) liveRestore(); st.hist.push(st.comp); },
        live: () => { st.dirty = true; queueRender(); renderOverlay(); },
        changed: () => { st.dirty = true; refresh(["bar", "props", "stage", "graph"]); },
        overlay: () => renderOverlay(), props: () => renderProps(), redraw: () => { renderOverlay(); renderProps(); },
        toast: (m, sev) => toast(m, sev),
    });
    // The viewer tools (imageViewer_compViewTools.js): A / B compare, the sampler, scopes, out-of-range, guides.
    let vtBtn = null;
    const viewTools = createViewTools({
        doc, el, svgEl, stage,
        rerender: () => queueRender(), overlay: () => renderOverlay(), graph: () => renderGraph(), bar: () => renderBar(),
        // Ids here are flat (a node inside a group is "<group>/<id>"), as the picture's are.
        node: (id) => G.flatNode(st.comp, id), viewed: () => viewedId(),
        nodes: () => gc().nodes.filter((n) => !G.GRAPH_ONLY.has(n.type) && n.type !== "dot" && n.type !== "group_input").map((n) => ({ id: fid(n.id), name: n.name })),
        label: (id) => { const n = G.flatNode(st.comp, id); return n ? n.name || n.id : String(id); },
        viewFmt: () => viewFmt(), fmt: () => fmt(), zoom: () => st.zoom.s || 1, compXY: (e) => compXY(e),
        toast: (m, sev) => toast(m, sev), pop: (a, items) => popMenu(a, items), barAnchor: () => vtBtn,
    });
    // The graph on show: the comp's own, or the one inside the groups of st.scope (compGraph.levelView). Graph
    // edits work on it; the picture works on the whole comp, where a node inside a group is "<group>/<id>" (fid).
    const gc = () => G.levelView(() => st.comp, st.scope);
    const node = (id) => C.nodeById(gc(), id);
    const fid = (id) => (id ? G.flatId(st.scope, id) : id);
    const curGroup = () => (st.scope.length ? G.groupAt(st.comp, st.scope) || null : null);
    // ── views: a node's settings split off for one view ──
    // A split ({view: {its params, tracks}}) is a whole copy of the node's settings; while the picture is made in
    // that view the Parameters rows read and write it (its node's id, type and inputs hidden on it, unsaved).
    const splitIds = new Map();
    const tnode = (id) => splitIds.get(id) || node(id);
    function splitTarget(n) {
        const v = eyeNow(), sp = v && n && n.split && n.split[v];
        if (!sp || typeof sp !== "object") return null;
        for (const k of ["id", "type", "inputs"]) Object.defineProperty(sp, k, { value: n[k], enumerable: false, configurable: true, writable: true });
        return sp;
    }
    function splitOff(n) {
        const v = eyeNow();
        if (!v) return;
        mutate(() => {
            const own = {};
            for (const p of Object.keys(C.NODE_TYPES[n.type].params)) if (n[p] !== undefined) own[p] = JSON.parse(JSON.stringify(n[p]));
            if (n.tracks) own.tracks = JSON.parse(JSON.stringify(n.tracks));
            n.split = Object.assign({}, n.split || {}, { [v]: own });
        });
    }
    function unsplit(n) {
        const v = eyeNow();
        mutate(() => { if (n.split) { delete n.split[v]; if (!Object.keys(n.split).length) delete n.split; } });
    }
    const primary = () => (st.sel.length ? node(st.sel[st.sel.length - 1]) : null);
    const keyHost = () => ({ comp: { width: fmt().width, height: fmt().height } });
    /** The nodes a Parameters change reaches: every selected node of the shown node's type, the shown one first
     *  (as ComfyUI's Parameters panel does for several selected nodes). */
    // Every selected node has a panel of its own (Nuke's Properties bin): a change goes to that node only.
    const targetsOf = (n) => [n];
    let pane = null;   // the panel being filled
    // Where the bin is drawn, and the nodes it shows: this panel and the selection, or another view's host and
    // its pinned ids (renderPropsInto). Only the render reads them; a row keeps the node it was built for.
    let propsHost = props, propsSel = null;
    const sameVal = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    /** Write ``p`` on every target: ``fn(its value now)`` -> its new value (keyed when the param is keyed). */
    function writeAll(n, p, d, fn) {
        for (const t of targetsOf(n)) {
            const v = fn(C.paramAt(t, p, st.frame), t);
            if (v === undefined) continue;
            if (d.key) Mo.setProp(keyHost(), t, p, v, st.frame); else t[p] = v;
        }
    }

    // ── live edits: a value typed or picked shows at once, and becomes one undo step when it is committed ──
    const liveBak = new Map();   // "<node id>\0<param>" -> the value and keys before the live edit began
    const cloneV = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
    function liveWrite(n, p, d, fn) {
        for (const t of targetsOf(n)) {
            const k = t.id + "\0" + p;
            if (!liveBak.has(k)) liveBak.set(k, { v: cloneV(t[p]), had: !!(t.tracks && p in t.tracks), tr: cloneV(t.tracks && t.tracks[p]) });
        }
        writeAll(n, p, d, fn);
        queueRender(); renderOverlay();
    }
    /** Puts back what the live edits changed (before the committed change, or when they are dropped). */
    function liveRestore() {
        for (const [k, b] of liveBak) {
            const [id, p] = k.split("\0");
            const t = tnode(id);
            if (!t) continue;
            if (b.v === undefined) delete t[p]; else t[p] = b.v;
            if (b.had) { t.tracks = t.tracks || {}; t.tracks[p] = b.tr; } else if (t.tracks) delete t.tracks[p];
        }
        liveBak.clear();
    }
    function mutate(fn, { structure = true } = {}) {
        if (liveBak.size) liveRestore();
        st.hist.push(st.comp);
        // Inside a group its ports follow its Input nodes (one added, one deleted): what was wired stays wired.
        const g = curGroup(), before = g ? G.groupInputs(g).map((x) => x.id) : null, was = g ? (g.inputs || []).slice() : null;
        fn();
        if (g) {
            const now = G.groupInputs(g);
            g.inputs = now.map((x) => { const k = before.indexOf(x.id); return k >= 0 ? (was[k] ?? null) : null; });
            now.forEach((x, k) => { x.index = k; });
        }
        st.dirty = true;
        refresh(structure ? ["bar", "graph", "props", "layers", "stage"] : ["bar", "props", "stage", "graph"]);
    }
    function fixSel() {
        if (st.scope.length && !G.groupAt(st.comp, st.scope)) { st.scope = []; st.graph.fitted = false; }
        st.sel = st.sel.filter((id) => node(id));
        if (st.view && !G.flatNode(st.comp, st.view)) st.view = null;
    }
    function undo() { if (liveBak.size) liveRestore(); const s = st.hist.undo(st.comp); if (s) { st.comp = s; st.dirty = true; fixSel(); refresh(); o.onComp && o.onComp(); } }
    function redo() { if (liveBak.size) liveRestore(); const s = st.hist.redo(st.comp); if (s) { st.comp = s; st.dirty = true; fixSel(); refresh(); o.onComp && o.onComp(); } }
    function refresh(which = ["bar", "graph", "props", "layers", "stage"]) {
        if (!st.comp) return;
        G.bindScopes(st.comp);   // expressions on the stored nodes (what the panel shows) look their names up there
        if (which.includes("bar")) renderBar();
        if (which.includes("graph")) renderGraph();
        if (which.includes("props")) {
            renderProps();
            if (st.refocus) {
                const f = [...props.querySelectorAll("[data-fk]")].find((x) => x.dataset.fk === st.refocus);
                st.refocus = null;
                if (f) { f.focus({ preventScroll: true }); f.select && f.select(); }
            }
        }
        if (which.includes("layers")) renderLayers();
        if (which.includes("stage")) { queueRender(); renderOverlay(); }
        if (which.includes("curves") || which.includes("props")) animDraw();
        if (o.onKeys) o.onKeys();
    }

    // ── toolbar ──────────────────────────────────────────────────────────────
    // The layer, and in it the channel, that the picture is looked at in are ONE choice (Nuke's): the channel
    // menu. It and the exposure are the VIEWER's, not the comp's - the render never sees them - so both are
    // shared with it: `setViewing` is how its own (E + drag, the R G B A keys) arrive here, `o.setExposure`
    // and `o.setChannel` how these go back. Without a viewer the comp keeps them itself.
    function setChannel(c) {
        c = C.VIEW_CHANNELS.some((x) => x[0] === c) ? c : "rgb";
        if (o.setChannel) o.setChannel(c);
        else { st.channel = c; paintLook(); queueRender(); }
    }
    function setEv(ev) {
        ev = Math.max(-4, Math.min(4, Number(ev) || 0));
        if (o.setExposure) o.setExposure(ev);
        else { st.ev = ev; paintLook(); queueRender(); }
    }
    /** The channel menu's choice: a layer, and one of its channels (or "rgb" for the layer as a colour). */
    function setLook(layer, c) {
        const moved = st.layer !== layer;
        st.layer = layer;
        setChannel(c);
        paintLook();
        if (moved) queueRender();
    }

    // What the picture on show carries, noted at each draw: the layers in it, and the channels of each.
    let chanBtn = null, expSlider = null, expValue = null, lastChans = [];
    const chanLayers = () => ["rgba", ...C.CH.layersOf(lastChans)];
    /** A channel's own name in the channel menu: rgba's by colour, a layer's without the layer in front of it. */
    function chanLabel(name, layer) {
        if (layer === "rgba") return CHAN_LABEL[name] || name;
        const i = String(name).indexOf(".");
        return i > 0 ? String(name).slice(i + 1) : String(name);
    }
    /** What the picture is looked at in, as one name: "rgba", "depth", "rgba.red", "depth.z". */
    function lookLabel() {
        const chans = C.CH.viewChannels(lastChans, st.layer);
        const name = st.channel === "rgb" ? null : chans[C.CH.RGBA.indexOf(st.channel)] || CHAN_LABEL[st.channel];
        const here = st.layer === "rgba" || C.CH.layersOf(lastChans).includes(st.layer);
        return here ? st.layer + (name ? `.${chanLabel(name, st.layer)}` : "") : `${st.layer} (not here)`;
    }
    /** What the picture is looked at in now: the channel button's label and the exposure readout. */
    function paintLook() {
        if (expSlider && Number(expSlider.value) !== st.ev) expSlider.value = String(st.ev);
        if (expValue) { expValue.textContent = `${st.ev.toFixed(1)} EV`; expValue.classList.toggle("moved", st.ev !== 0); }
        if (chanBtn) chanBtn.textContent = lookLabel();   // the caret is drawn (.cp-dd)
    }
    const tick = (on, s) => (on ? "✓" : "\u00a0") + "\u00a0" + s;
    /** The channel menu: every layer of the picture on show, and under it the channels of it that are there. */
    function chanItems() {
        const items = [];
        for (const layer of chanLayers()) {
            if (items.length) items.push(null);
            items.push([tick(st.layer === layer && st.channel === "rgb", layer), () => setLook(layer, "rgb")]);
            const seen = new Set();
            C.CH.viewChannels(lastChans, layer).forEach((name, k) => {
                if (!name || seen.has(name)) return;
                seen.add(name);
                const c = C.CH.RGBA[k];
                items.push(["\u00a0\u00a0" + tick(st.layer === layer && st.channel === c, chanLabel(name, layer)),
                    () => setLook(layer, c), true, layer === "rgba" ? c.toUpperCase() : undefined]);
            });
        }
        return items;
    }
    /** What the picture on show has, for the channel menu (each draw). */
    function fillLook(chans) { lastChans = chans; paintLook(); }
    /** The colour menu: what the picture's values are - the plain sRGB curve, or one of the config's colourspaces
     *  (the working space first, then the ACES ones) - always shown on sRGB. */
    /** How a Read's numbers are taken in and handed on, in words (its Parameters pane). */
    function readColourLine(n) {
        const info = st.ocio && st.ocio.available ? st.ocio : null, work = info ? info.working : "linear";
        const cs = n.colorspace || "auto", ext = String(n.file || "").toLowerCase().split(".").pop();
        const asIn = cs === "auto" ? (["exr", "hdr"].includes(ext) ? "linear" : "sRGB") : cs === "srgb" ? "sRGB" : cs;
        const out = n.out_colorspace || "";
        const takenAs = asIn === "linear" ? "its numbers taken as they are" : `read as ${asIn}`;
        return `Colour: ${takenAs}, handed on ${out ? `in ${out}` : `in the working space (${work})`}.`;
    }
    function fillDisplay(sel) {
        const info = st.ocio;
        const plain = !info.working || !info.srgb_linear || info.working === info.srgb_linear;
        sel.append(new Option(plain ? "sRGB curve (plain)" : `Working space (${info.working})`, ""));
        const names = (info.colorspaces || []).map((c) => c.name);
        if (names.length) {
            const g = el(doc, "optgroup");
            g.label = "Input colourspace → sRGB";
            const first = names.includes(info.working) ? [info.working] : [];
            const aces = names.filter((n) => /aces/i.test(n) && !first.includes(n));
            const rest = names.filter((n) => !first.includes(n) && !aces.includes(n));
            for (const n of first.concat(aces, rest)) g.append(new Option(n === info.working ? `${n} (working)` : n, `\u0003${n}`));
            sel.append(g);
        }
        const known = [...sel.options].some((x) => x.value === st.display);
        sel.value = known ? st.display : "";
        const shown = sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : "";
        const out = info.srgb ? (info.srgb.display ? `${info.srgb.display} · ${info.srgb.view}` : info.srgb.dst) : "sRGB";
        sel.title = `What the picture's values are${shown ? ` (now: ${shown})` : ""}: the working space, or a colourspace of the OCIO config, `
            + `shown on ${out}. Config: ${info.source}${info.path ? ` (${info.path})` : ""}; working space ${info.working}`;
    }
    let lastDirty = null;
    let fmBtn = null;
    /** The framing mask's button: lit while a mask is on, its ratio in the tip. */
    function drawFmBtn() {
        if (!fmBtn) return;
        const m = maskOf(o.frameMask && o.frameMask());
        fmBtn.classList.toggle("on", !!m);
        fmBtn.setAttribute("aria-pressed", m ? "true" : "false");
        fmBtn.title = m ? `Framing mask ${m.label} is on: click to switch it off (Shift+G). Right-click or ▾: ratio and opacity`
            : "Framing mask: dim the picture outside an aspect ratio - 16:9, 2.39:1, 9:16 ... (Shift+G). Right-click or ▾ to choose";
    }
    function renderBar() {
        bar.replaceChildren();
        // The comp's name is the viewer tab's; changes not saved are a * there (o.onDirty).
        if (o.onDirty && lastDirty !== !!st.dirty) { lastDirty = !!st.dirty; o.onDirty(lastDirty); }
        const proxy = el(doc, "select", "mg-btn cp-proxy");
        for (const [v, label] of [["auto", "Proxy auto"], ["1", "Full res"], ["0.5", "Proxy 1/2"], ["0.25", "Proxy 1/4"]]) proxy.append(new Option(label, v));
        proxy.value = st.proxy;
        proxy.title = "The picture's resolution while you work (the render is always full size)";
        proxy.onchange = () => { st.proxy = proxy.value; queueRender(); };
        const gpuBtn = btn("GPU", "Work the picture on the graphics card (the render is always made on the server)", () => {
            const on = !gpuWanted();
            try { localStorage.setItem("imageviewer.comp.gpu", on ? "on" : "off"); } catch (_) { /* not kept */ }
            gpuWhy = ""; gpuTried = false; gpuBtn.classList.toggle("on", on); queueRender();
        }, gpuWanted() ? "on cp-gpu" : "cp-gpu");
        const regionBtn = tb("region", "", st.region.on
            ? "Region render on: only the box is worked (Alt+W). Drag its edges, corners or the centre mark; a click here: the whole picture again"
            : "Region render: work only a box of the picture, for a quicker look at a part of it (Alt+W)", () => setRegion(!st.region.on), "cp-region" + (st.region.on ? " on" : ""));
        let disp = null;
        if (st.ocio && st.ocio.available && (st.ocio.displays.length || st.ocio.colorspaces.length)) {
            disp = el(doc, "select", "mg-btn cp-display");
            fillDisplay(disp);
            disp.onchange = () => { st.display = disp.value; if (o.onDisplay) o.onDisplay(st.display); queueRender(); renderBar(); };
        }
        // What the picture is looked at in: one menu, the layers and the channels in them.
        chanBtn = btn("", "What the picture is looked at in: rgba, or a layer of extra channels, and one channel of "
            + "it as grey (the R G B A keys on the picture pick rgba's)", () => popMenu(chanBtn, chanItems()), "cp-chan cp-dd");
        // Exposure, the comp's own: the viewer's element stays where it is (and is hidden over a comp).
        const exp = el(doc, "div", "cp-exp");
        exp.title = "Exposure (EV), also E + a drag on the picture. A click on the number is back to 0.";
        const step = (dir) => {
            const b = el(doc, "button", "cp-exp-step");
            b.innerHTML = svgIcon(dir < 0 ? "left" : "right");
            b.title = (dir < 0 ? "A stop darker" : "A stop brighter") + " (Shift: a tenth)";
            b.addEventListener("click", (e) => { e.stopPropagation(); setEv(Math.round((st.ev + dir * (e.shiftKey ? 0.1 : 1)) * 10) / 10); });
            return b;
        };
        expValue = el(doc, "span", "cp-exp-v");
        const track = el(doc, "div", "cp-exp-t");
        expSlider = el(doc, "input", "cp-exp-s");
        expSlider.type = "range"; expSlider.min = "-4"; expSlider.max = "4"; expSlider.step = "0.1";
        expSlider.title = "Exposure (EV) - the picture is shown brighter or darker; the render never is";
        expSlider.oninput = () => setEv(parseFloat(expSlider.value));
        // The scale under the track: a tick every half stop, longer and numbered every two.
        const scale = el(doc, "div", "cp-exp-sc");
        for (let k = 0; k <= 16; k++) {
            const at = `${(k / 16) * 100}%`, v = k / 2 - 4, major = v % 2 === 0;
            const tk = el(doc, "span", "cp-exp-tk" + (major ? " major" : "")); tk.style.left = at; scale.append(tk);
            if (major) { const n = el(doc, "span", "cp-exp-n", v > 0 ? `+${v}` : String(v)); n.style.left = at; scale.append(n); }
        }
        track.append(expSlider, scale);
        exp.append(step(-1), expValue, step(1), track);
        exp.onclick = (e) => { if (e.target === expValue) setEv(0); };
        exp.oncontextmenu = (e) => { e.preventDefault(); setEv(0); };
        exp.addEventListener("wheel", (e) => { e.preventDefault(); setEv(Math.round((st.ev - Math.sign(e.deltaY) * (e.shiftKey ? 0.1 : 0.5)) * 10) / 10); }, { passive: false });
        for (const t of ["pointerdown", "wheel", "dblclick"]) exp.addEventListener(t, (e) => e.stopPropagation());
        paintLook();
        // Views: the view the picture is made in, and the comp's views set or taken off.
        const eyes = el(doc, "select", "mg-btn cp-views");
        const vs = C.viewsOf(st.comp);
        if (vs.length) for (const v of vs) eyes.append(new Option(`View: ${v}`, v));
        else eyes.append(new Option("No views", ""));
        eyes.append(new Option(vs.length ? "No views (take them off)" : "Stereo: left, right", "\u0001"));
        if (vs.length) eyes.append(new Option("Views…", "\u0002"));
        eyes.value = vs.length ? eyeNow() : "";
        eyes.title = vs.length ? "The view the picture is made in (the render makes every view)" : "A comp without views; Stereo makes it a left / right pair";
        eyes.onchange = () => {
            if (eyes.value === "\u0001") { mutate(() => { if (vs.length) delete st.comp.format.views; else st.comp.format.views = C.STEREO_VIEWS.slice(); }); st.eye = null; }
            else if (eyes.value === "\u0002") {
                const got = win().prompt("The comp's views, in order (the first is the left eye of a pair):", vs.join(" "));
                const nv = C.cleanViews(String(got || "").split(/[\s,]+/));
                if (got !== null && nv.length) mutate(() => { st.comp.format.views = nv; });
                else if (got !== null) toast("Two or more names: letters, digits, _ and -", "warn");
                renderBar();
            } else { st.eye = eyes.value; queueRender(); renderProps(); }
        };
        const vtOn = viewTools.summary();
        vtBtn = tb("scan", "", "The viewer's tools: compare with a second node (A / B wipe, difference), the pixel sampler, scopes, out-of-range colours, guides"
            + (vtOn.length ? ` - on: ${vtOn.join(", ")}` : ""), () => popMenu(vtBtn, viewTools.menuItems()), "cp-vtools cp-wide" + (vtOn.length ? " on" : ""));
        vtBtn.append(el(doc, "span", "cp-mini-caret", "▾"));
        // The framing mask, the viewer's own (same ratio, opacity and Shift+G): a click switches it, the caret
        // or a right-click opens its menu.
        fmBtn = o.frameMask ? tb("frameMask", "", "", () => o.frameMaskToggle(), "cp-fmask-btn cp-wide") : null;
        if (fmBtn) {
            const caret = el(doc, "span", "cp-mini-caret cp-fmask-more", "▾");
            caret.title = "Framing mask: the ratio and its opacity";
            caret.addEventListener("click", (e) => { e.stopPropagation(); o.frameMaskMenu(e, fmBtn); });
            fmBtn.oncontextmenu = (e) => o.frameMaskMenu(e, fmBtn);
            fmBtn.append(caret);
            drawFmBtn();
        }
        bar.append(
            tb("undo", "", "Undo (Ctrl+Z)", undo, "cp-undo"), tb("redo", "", "Redo (Ctrl+Shift+Z)", redo, "cp-redo"),
            // Everything that only changes how the picture is LOOKED AT, together on the right by Fit.
            el(doc, "span", "mg-spacer"),
            proxy, gpuBtn, regionBtn, el(doc, "span", "mg-sep"), chanBtn, el(doc, "span", "mg-sep"), exp, ...(disp ? [disp] : []), el(doc, "span", "mg-sep"), eyes,
            vtBtn, ...(fmBtn ? [fmBtn] : []),
            ...(has3d() && o.room3d ? [tb("box", "3D", st.room ? "Back to the picture (the 2D view)" : "The 3D room: look around the scene a Render3D draws, and move the selected Card, Shape, Light or Camera with the gizmo (W move, E turn, R scale; Alt + drag tumbles, F frames)", () => setRoom(!st.room), "cp-3d cp-wide" + (st.room ? " on" : "")),
                tb("columns", "", st.roomSplit ? "The 3D room over the picture" : "The 3D room beside the picture (side by side)", () => setRoomSplit(!st.roomSplit), "cp-3dsplit" + (st.roomSplit ? " on" : ""))] : []),
            el(doc, "span", "mg-sep"),
            tb("fit", "", "Fit the picture (F on the picture)", () => { st.zoom.fit = true; layoutCanvas(); }, "cp-fit"));
    }
    function fileItems() {
        return [["Open…", () => o.open && o.open(), !!o.open, "Ctrl+O"],
            o.recent(), null,
            ["Save", save, !!st.path, "Ctrl+S"], ["Save as…", saveAs, !!o.saveAs, "Ctrl+Shift+S"], null,
            ["Export to Nuke…", doNuke, !!o.exportNuke],
            ["Render…", doRender, !!o.render], ["Render Write nodes…", () => doWrites(null), !!o.renderWrites && C.writeNodes(st.comp).length > 0],
            ["Send to the farm…", () => doPipe("farm"), !!o.farm && C.writeNodes(st.comp).length > 0], null,
            ["Relink footage…", () => doPipe("relink"), !!o.relink], ["Localise footage…", () => doPipe("localise"), !!o.localise], null,
            ["New comp", () => o.newComp && o.newComp(), !!o.newComp]];
    }
    async function saveAs() { if (st.comp && o.saveAs) await o.saveAs(st.comp); }
    async function save() {
        if (!st.path || !o.save) return;
        try { await o.save(st.path, st.comp); st.dirty = false; renderBar(); toast("Saved", "success"); }
        catch (e) { toast("Not saved: " + (e.message || e), "error"); }
    }
    async function doRender() {
        if (st.dirty) await save();
        if (st.dirty || !o.render) return;
        try { const r = await o.render(st.path); if (r && r.message) toast(r.message, "info"); }
        catch (e) { toast("Render failed: " + (e.message || e), "error"); }
    }

    async function doWrites(ids) {
        if (st.dirty) await save();
        if (st.dirty || !o.renderWrites) return;
        try { await o.renderWrites(ids); }
        catch (e) { toast("Render failed: " + (e.message || e), "error"); }
    }
    async function doPipe(what) {
        if (!o[what]) return;
        if (what === "farm" && st.dirty) { await save(); if (st.dirty) return; }
        try { await o[what](); }
        catch (e) { toast(String(e.message || e), "error"); }
    }

    async function doNuke() {
        if (st.dirty) await save();
        if (st.dirty || !o.exportNuke) return;
        try { await o.exportNuke(st.path); }
        catch (e) { toast("Export failed: " + (e.message || e), "error"); }
    }

    // ── the picture ──────────────────────────────────────────────────────────
    /** The node on show in the picture, as the whole comp names it ("<group>/<id>" inside a group). */
    function viewedId() { return st.view && G.flatNode(st.comp, st.view) ? st.view : st.comp.output; }
    /** The size of the picture on screen, in pixels of the comp (a Reformat upstream changes it). */
    const viewFmt = () => C.formatAt(st.comp, viewedId());
    /** The size that comes into node n (the pixels its numbers are in); without an input, the comp's. */
    const inFmt = (n) => (n && n.inputs && n.inputs[0] ? C.formatAt(st.comp, fid(n.inputs[0])) : fmt());
    /** A centre / position left empty, as its numbers stand: a Transform's are fractions of the comp on its canvas
     *  (C.transformMid), the others pixels of their input. */
    const midOf = (n) => (n && n.type === "transform" ? C.transformMid(inFmt(n), fmt()) : [inFmt(n).width / 2, inFmt(n).height / 2]);
    /** Where a point left empty is drawn: a PhysicalFlare's light a third in from the top left (as renderNode), the rest the middle. */
    const pointDefault = (n, p) => (n && n.type === "physflare" && p === "position" ? [inFmt(n).width / 3, inFmt(n).height / 3] : midOf(n));
    /** How far down the picture on screen a picture of size f lies (both laid with their bottom lefts together). */
    const downBy = (f) => viewFmt().height - f.height;
    function scaleNow() {
        if (st.proxy !== "auto") return Number(st.proxy) || 1;
        const px = fmt().width * fmt().height;
        return px > 4.2e6 ? 0.25 : px > 1.1e6 ? 0.5 : 1;
    }
    const win = () => (root.ownerDocument && root.ownerDocument.defaultView) || window;
    let moveGen = 0;
    // ── the 3D room (imageViewer_comp3dRoom.js): the picture's place given to the 3D space's viewport ──
    const has3d = () => !!(st.comp && G.flattenComp(st.comp).nodes.some((n) => n.type === "render3d" || C.GEO3D.has(n.type)));
    /** The Render3D the room shows: the one looked at, else the one the picture reads, else the comp's first. */
    function roomTarget() {
        const flat = G.flattenComp(st.comp), by = new Map(flat.nodes.map((n) => [n.id, n]));
        const seen = new Set(), walk = (id) => { const n = by.get(id); if (!n || seen.has(id)) return null; seen.add(id); if (n.type === "render3d") return n.id; for (const s of n.inputs || []) { const r = s && walk(s); if (r) return r; } return null; };
        const v = viewedId();
        return walk(v) || (flat.nodes.find((n) => n.type === "render3d" && !n.disable) || {}).id || null;
    }
    const roomApi = {
        selected: () => { const p = primary(); return p ? fid(p.id) : null; },
        paramsOf: (id) => {
            const n = G.flatNode(st.comp, id);
            if (!n) return null;
            const P = (k) => { const v = C.paramAt(n, k, st.frame); return Array.isArray(v) ? v.slice() : v; };
            return { type: n.type, translate: P("translate"), rotate: P("rotate"), scale: n.type === "card3d" || n.type === "geo3d" ? P("scale") : null, from_scene: n.from_scene || "" };
        },
        gizmo: (id, patch, phase) => {
            const n = G.flatNode(st.comp, id);
            if (!n) return;
            if (phase === "start") { st.hist.push(st.comp); return; }
            const specs = C.NODE_TYPES[n.type].params;
            for (const [p, v] of Object.entries(patch)) {
                if (!specs[p]) continue;
                if (specs[p].key && Mo.isAnimated(n, p)) Mo.setProp(keyHost(), n, p, v, st.frame); else n[p] = v;
            }
            if (phase === "end") { st.dirty = true; refresh(["bar", "props"]); }
            queueRender();
            roomAfterDraw();
        },
    };
    async function render3dFrame(id, f, view, w, h, { raster = false } = {}) {
        const c = JSON.parse(JSON.stringify(st.comp));
        const n = (c.nodes || []).find((x) => x.id === id);
        if (!n || n.type !== "render3d") return null;
        if (raster && n.renderer === "path traced") n.renderer = "3D space";
        n.inputs = [n.inputs[0], n.inputs[1], null];
        n.depth = "depth.z";
        const scale = w / Math.max(1, c.format.width);
        const pics = new Map();
        await loadNeeds(C.sourceNeeds(c, id, f, view || eyeNow()), pics, scale);
        const ctx = Object.assign(sourcesCtx(pics), { scale, view: view || eyeNow(), traces: [] });
        let img = C.renderNode(c, id, f, ctx);
        // A path traced Render3D: wait for its trace, then make the frame again with it.
        if (ctx.traces.length) {
            await Promise.all(ctx.traces).catch(() => null);
            img = C.renderNode(c, id, f, Object.assign(sourcesCtx(pics), { scale, view: view || eyeNow() }));
        }
        if (!img || img.w !== w || img.h !== h) return null;
        return { w, h, data: img.data, depth: img.ch && img.ch["depth.z"] ? img.ch["depth.z"] : null };
    }
    let roomLastKey = "";
    // Side by side: the room beside the picture rather than over it (per viewer, in localStorage).
    st.roomSplit = (() => { try { return localStorage.getItem("imageviewer.comp.roomSplit") === "on"; } catch (_) { return false; } })();
    const roomHost = () => (st.roomSplit ? roomSide : stage);
    const roomHovered = () => !!st.room && roomHost().matches(":hover");
    async function setRoomSplit(on) {
        st.roomSplit = !!on;
        try { localStorage.setItem("imageviewer.comp.roomSplit", on ? "on" : "off"); } catch (_) { /* not kept */ }
        if (st.room) { st.room = false; if (o.room3dClose) o.room3dClose(); await setRoom(true); }
        else renderBar();
    }
    async function setRoom(on) {
        if (on && !st.room) {
            st.room = true; renderBar();
            views.classList.toggle("split", st.roomSplit);
            const ok = await o.room3d(roomHost(), roomApi).catch((e) => { console.warn("[ImageViewer] the 3D room could not open", e); return false; });
            if (!ok) {
                st.room = false; views.classList.remove("split"); renderBar();
                const why = (o.engine3dWhy && o.engine3dWhy()) || "WebGL 2 with float pictures is needed";
                console.warn("[ImageViewer] the 3D room could not open:", why);
                toast(`The 3D room could not open: ${why}.`, "warn");
                return;
            }
            roomLastKey = "";
            queueRender();
            roomAfterDraw();
        } else if (!on && st.room) { st.room = false; if (o.room3dClose) o.room3dClose(); views.classList.remove("split"); renderBar(); queueRender(); }
    }
    /** After a draw (and each gizmo step): the room's scene again when the Render3D, the frame or anything upstream
     *  changed - only the scene is worked out (renderNode's `sceneOnly`), nothing drawn, whichever renderer it uses. */
    let roomGen = 0;
    async function roomAfterDraw() {
        if (!st.room) return;
        const t = roomTarget();
        const key = t ? `${t}@${st.frame}@${eyeNow()}@${C.upstreamHash(st.comp, t)}` : "";
        if (t && key !== roomLastKey) {
            roomLastKey = key;
            const gen = ++roomGen;
            try {
                const scene = await roomScene(t, st.frame, eyeNow());
                // A newer edit asked again meanwhile: its answer is the one shown.
                if (gen === roomGen && st.room && scene) { const e = o.engine3d && o.engine3d(); if (e && e.roomShow) e.roomShow(scene); }
            } catch (_) { roomLastKey = ""; /* the room keeps what it had; asked again next time */ }
        }
        if (o.room3dSync) o.room3dSync();
    }
    /** What Render3D `id` sees at frame f: {objs, cam} (its scene and camera, the comp's own numbers), or null. */
    async function roomScene(id, f, view) {
        const n = G.flatNode(st.comp, id);
        if (!n || n.type !== "render3d") return null;
        const pics = new Map(), F = C.formatAt(st.comp, id), scale = Math.min(1, 256 / Math.max(F.width, F.height));
        const c = JSON.parse(JSON.stringify(st.comp));
        await loadNeeds(C.sourceNeeds(c, id, f, view), pics, scale);
        const only = { id, got: null };
        C.renderNode(c, id, f, Object.assign(sourcesCtx(pics), { scale, view, sceneOnly: only, noTrace: true }));
        return only.got;
    }
    function queueRender() {
        if (renderQueued) return;
        renderQueued = true;
        // The window the picture is in NOW: popped out, the viewer moves into another window, and the one it was
        // made in stops its frames once it is behind (the picture then stayed empty).
        const g = moveGen;
        win().requestAnimationFrame(() => { if (g !== moveGen) return; renderQueued = false; draw(); });
    }
    /** The view the picture is made in (a comp with views; null without). */
    /** A path traced Render3D being traced: how far it is (the raster picture is up meanwhile). */
    const traceNote = () => {
        const e = o.engine3d ? o.engine3d() : null, p = e && e.traceProgress;
        return p ? ` · path tracing ${p.done}/${p.of}` : e && e.traceWhy ? ` · not path traced: ${e.traceWhy}` : "";
    };
    const eyeNow = () => { const vs = C.viewsOf(st.comp); return vs.includes(st.eye) ? st.eye : vs[0] || null; };
    /** renderNode's sources from the pixels loaded for a draw (Reads per view, DeepReads' deep pictures). */
    const sourcesCtx = (pics) => ({ view: eyeNow(), source: (n, nf) => pics.get(C.srcKey(n, nf)) || null,
        deepSource: (n, nf) => pics.get("deep:" + C.srcKey(n, nf)) || null,
        sceneSource: (n) => pics.get("scene:" + n.id) || null,
        // The 3D space's renderer (imageViewer_comp3dEngine.js), when the page has one: Render3D draws with it.
        engine3d: o.engine3d ? o.engine3d() : null });
    /** The pixels `needs` names (C.sourceNeeds) into `pics`: Reads by srcKey, DeepReads' deep pictures by "deep:" + it,
     *  SceneFiles' scenes by "scene:" + id (their models loaded into the 3D renderer); `engine` waits for that renderer. */
    const loadNeeds = (needs, pics, scale) => Promise.all(needs.map(async ({ node: n, frame: nf, deep, scene, engine, held }) => {
        if (held) return;   // a Cache node keeps this frame: nothing above it is read
        if (engine) { if (o.engine3dReady) await o.engine3dReady().catch(() => null); return; }
        if (scene) {
            if (pics.has("scene:" + n.id)) return;
            pics.set("scene:" + n.id, null);
            const got = o.loadScene ? await o.loadScene(n).catch(() => null) : null;
            pics.set("scene:" + n.id, got);
            return;
        }
        const load = deep ? o.loadDeep : o.loadSource;
        const stored = !deep && n.type === "read" ? G.flatNode(st.comp, n.id) : null;
        const pic = load ? await load(n, nf, { scale, format: stored ? C.formatAt(st.comp, n.id) : fmt() }).catch(() => null) : null;
        pics.set((deep ? "deep:" : "") + C.srcKey(n, nf), pic);
        if (stored && pic) learnReadSize(stored, pic.ow || pic.w, pic.oh || pic.h);
    }));
    /**
     * A Read is its file's own size: when its pixels say another size than the node knows (a new file, the
     * first look), the node keeps the new one (`size`, not an undo step - it is what the file is) and the
     * picture is made again at it.
     */
    function learnReadSize(n, w, h) {
        if (!(w >= 1 && h >= 1)) return;
        const z = C.readSize(n);
        if (z && z[0] === w && z[1] === h) return;
        n.size = [w, h];
        st.dirty = true;
        refresh(["bar", "props", "stage", "graph"]);
    }
    async function draw() {
        if (!st.comp) return;
        const gen = ++renderGen;
        const id = viewedId();
        const f = st.frame;
        const base = scaleNow();
        const pics = new Map();
        const tAsk = performance.now();
        let needs = [];
        try {
            // The LUTs first: a Cache node's key says which had arrived. Then its frames from the disk, then
            // only the footage no Cache node keeps.
            const ds = displaySpec();
            await needLuts(C.ocioNeeds(st.comp, f).map((x) => x.spec).concat(ds ? [ds] : []));
            const bId0 = viewTools.bNeeded(id);
            await fromDisk(id, f, base);
            if (bId0) await fromDisk(bId0, f, base);
            needs = needsOf(id, f, base).concat(bId0 ? needsOf(bId0, f, base) : []);
            await loadNeeds(needs, pics, base);
        } catch (_) { /* drawn without */ }
        if (!st.comp) return;
        // A newer picture was asked for while this one loaded (the timeline dragged, a value typed): it is drawn
        // anyway when nothing was drawn for a while, so a scrub shows frames as it goes instead of only at its end.
        if (gen < drawnGen || (gen !== renderGen && performance.now() - lastShown < SHOW_EVERY_MS)) return;
        lastShown = performance.now(); drawnGen = gen;
        // Moving: the last picture was drawn a moment ago, and a picture at its own size costs too much.
        // A frame Cache nodes keep whole (no footage to read) is cheap at its own size: never made smaller.
        const fullyHeld = needs.length > 0 && needs.every((x) => x.held || x.engine);
        const moving = !fullyHeld && lastShown - lastDrawEnd < PROXY_AFTER_MS && fullCost >= PROXY_BUDGET_MS;
        const shrinkBy = !moving ? 1 : fullCost > 4 * PROXY_BUDGET_MS ? 4 : 2;
        const scale = shrinkBy > 1 && Math.min(viewFmt().width, viewFmt().height) * base / shrinkBy >= 96 ? base / shrinkBy : base;
        lastProxy = base / scale;
        lastPics = { pics, scale, frame: f };
        const t0 = performance.now();
        const tLoad = t0 - tAsk;
        const roi = workRegion(scale);
        const { img, ctx: rctx, how } = picture(id, f, scale, pics, roi, false, scale !== base);
        lastRoi = img.roi || null;
        lastHow = how;
        lastMs = Math.round(performance.now() - t0);
        if (scale === base) {
            if (how !== "kept") fullCost = lastMs;
            noteFrame(id, f, scale, rctx.keysUsed);
            aheadSoon();
            win().clearTimeout(settleTimer); settleTimer = 0;
        } else {
            // Smaller while moving: no rendering ahead now, and the picture at its own size once it stops.
            aheadStop();
            win().clearTimeout(settleTimer);
            settleTimer = win().setTimeout(() => { settleTimer = 0; queueRender(); }, PROXY_SETTLE_MS);
        }
        lastScale = scale;
        if (canvas.width !== img.w || canvas.height !== img.h) { canvas.width = img.w; canvas.height = img.h; }
        const ctx = canvas.getContext("2d");
        const data = ctx.createImageData(img.w, img.h);
        const ds = displaySpec(), dl = ds && lutOf(ds);
        // Exposure and the channel are the viewer's, not the comp's: the render never sees them.
        const chNames = Object.keys(img.ch || {});
        const layers = C.CH.layersOf(chNames);
        fillLook(chNames);
        const layerOf = (p) => (layers.includes(st.layer) && C.CH.layersOf(Object.keys(p.ch || {})).includes(st.layer) ? C.CH.layerPicture(p, p.ch, st.layer) : p);
        // Compared with B (the viewer tools): B drawn with the same sources, then laid beside / over / against A.
        const bId = viewTools.bNeeded(id);
        const imgB = bId ? C.renderNode(st.comp, bId, f, { ...sourcesCtx(pics), scale, cache: heavy, matte, ocio: lutOf, cacheAll: true, cacheBytes: CACHE_BYTES,
            hold: frameStore, onHold, holdPut: scale === base }) : null;
        const shownImg = viewTools.compose(layerOf(img), imgB ? layerOf(imgB) : null);
        C.viewEncode(shownImg, data.data, { gain: Math.pow(2, st.ev), channel: st.channel,
            color: dl ? (r, g, b) => C.OC.lutColor(dl, r, g, b) : null, curve: displayCurve(ds) });
        const rgn = regionPx(scale);
        if (rgn) blankOutside(data.data, img.w, img.h, rgn);
        const marked = viewTools.afterEncode(shownImg, data.data, scale);
        ctx.putImageData(data, 0, 0);
        layoutCanvas();
        lastPhases = { load: Math.round(tLoad), render: lastMs, show: Math.round(performance.now() - t0) - lastMs, frame: f, how, proxy: lastProxy };
        drawCount++;
        lastDrawEnd = performance.now();
        const v = G.flatNode(st.comp, id), vf = viewFmt();
        const size = vf.width !== fmt().width || vf.height !== fmt().height ? ` · ${vf.width}×${vf.height}` : "";
        const look = lookLabel();
        const chan = look === "rgba" ? "" : ` · ${look}`;
        const ev = st.ev && st.channel !== "a" ? ` · ${st.ev > 0 ? "+" : ""}${st.ev.toFixed(1)} EV` : "";
        const lutFail = ds && !dl && luts.get(C.OC.ocioKey(ds));
        const shown = ds ? (dl ? ` · ${ds.dst ? ds.dst : `${ds.display} / ${ds.view}`}` : lutFail ? ` · OCIO display failed (${lutFail.why}): plain sRGB` : " · OCIO display loading…") : "";
        const cmp = imgB ? ` · ${viewTools.state.compare} with ${(node(bId) && (node(bId).name || bId)) || bId}` : "";
        const rng = viewTools.state.range ? ` · ${marked ? `${marked} px out of 0–1` : "nothing out of 0–1"}` : "";
        info.textContent = `Viewing ${v ? v.name || v.id : "nothing"}${size}${cmp}${chan}${ev}${shown}${rng} · ${scale === 1 ? "full" : "1/" + Math.round(1 / scale)}${lastProxy > 1 ? " while moving" : ""} · ${lastMs} ms${lastHow === "cpu" ? (gpuWhy && gpuWanted() ? ` · CPU (GPU off: ${gpuWhy})` : "") : ` · ${lastHow}`}${st.region.on ? (lastHow === "cpu" ? " · region (the CPU works the whole picture)" : " · region") : ""}${traceNote()}`;
        roomAfterDraw();
    }
    /** The region render: the pixels outside the box shown black (the GPU leaves them unworked; the CPU works them all). */
    function blankOutside(px, w, h, r) {
        const x0 = Math.max(0, Math.min(w, r[0])), x1 = Math.max(x0, Math.min(w, r[2])), y0 = Math.max(0, Math.min(h, r[1])), y1 = Math.max(y0, Math.min(h, r[3]));
        for (let y = 0; y < h; y++) {
            const row = y * w * 4, inside = y >= y0 && y < y1;
            for (let x = 0; x < w; x++) {
                if (inside && x >= x0 && x < x1) { x = x1 - 1; continue; }
                const i = row + x * 4; px[i] = px[i + 1] = px[i + 2] = 0; px[i + 3] = 255;
            }
        }
    }
    /** Frame f of node id is in the cache under the key renderNode used: remembered for the timeline's marks. */
    function noteFrame(id, f, scale, keysUsed) {
        const key = keysUsed.get(`${id}@${f}`);
        if (!key) return;
        frameKeys.set(f, { key, id, scale, hash: C.upstreamHash(st.comp, id) });
        if (o.onCache) o.onCache();
    }
    /** The frames of the picture on screen as it is now set up that are kept and come back without work. */
    function cachedFrames() {
        const out = new Set();
        if (!st.comp) return out;
        const id = viewedId(), scale = scaleNow(), hash = C.upstreamHash(st.comp, id);
        for (const [f, e] of frameKeys) if (e.id === id && e.scale === scale && e.hash === hash && heavy.has(e.key)) out.add(f);
        return out;
    }
    // ── rendering ahead: while nothing else happens, the next frames of the picture on screen are made and kept
    // (only the picture itself, so the cache holds frames rather than every node of a few), at most AHEAD and
    // at most half the cache; it stops at the first change, a newer draw or playback, and starts again later.
    // It waits AHEAD_IDLE_MS after the last draw and stops at any press, key or wheel in the window: a frame
    // made ahead holds the page while it is made, so it must not be in the way of the next thing done.
    const AHEAD_IDLE_MS = 1000;
    function aheadStop() { if (ahead) { win().clearTimeout(ahead.t); ahead.stop = true; ahead = null; } }
    let aheadWin = null;
    function aheadWatch() {
        const w = win();
        if (aheadWin === w) return;
        aheadWin = w;
        for (const t of ["pointerdown", "keydown", "wheel"]) w.addEventListener(t, () => aheadStop(), { capture: true, passive: true });
    }
    function aheadSoon() {
        aheadStop();
        if (!st.comp || (o.playing && o.playing())) return;
        aheadWatch();
        const job = { stop: false, gen: renderGen, t: 0 };
        job.t = win().setTimeout(() => aheadRun(job), AHEAD_IDLE_MS);
        ahead = job;
    }
    async function aheadRun(job) {
        const id = viewedId(), scale = scaleNow(), F = st.comp.format.frames, start = st.frame;
        const fb = Math.max(1, Math.round(viewFmt().width * scale) * Math.round(viewFmt().height * scale) * 16);
        const n = Math.min(AHEAD, F - 1, Math.floor(CACHE_BYTES / 2 / fb));
        let made = 0;
        for (let k = 1; k <= n; k++) {
            if (job.stop || job.gen !== renderGen || !st.comp || (o.playing && o.playing())) return;
            const f = (start + k) % F;
            if (cachedFrames().has(f)) continue;
            const pics = new Map();
            try {
                await needLuts(C.ocioNeeds(st.comp, f).map((x) => x.spec));
                await fromDisk(id, f, scale);
                await loadNeeds(needsOf(id, f, scale), pics, scale);
            } catch (_) { /* made without */ }
            if (job.stop || job.gen !== renderGen || !st.comp) return;
            const { ctx: actx } = picture(id, f, scale, pics, null, true);
            noteFrame(id, f, scale, actx.keysUsed);
            made++;
            // A breath between frames, so the page stays live.
            await new Promise((r) => win().setTimeout(r, 0));
        }
        if (job === ahead) ahead = null;
        return made;
    }
    function layoutCanvas() {
        if (!st.comp) return;
        const W = stage.clientWidth || 1, H = stage.clientHeight || 1;
        const vf = viewFmt(), cw = vf.width, ch = vf.height;
        if (st.zoom.fit) {
            const s = Math.min((W - 24) / cw, (H - 24) / ch);
            st.zoom.s = s > 0 ? s : 1;
            st.zoom.x = (W - cw * st.zoom.s) / 2; st.zoom.y = (H - ch * st.zoom.s) / 2;
        }
        canvas.style.width = cw + "px"; canvas.style.height = ch + "px";
        canvas.style.transform = `translate(${st.zoom.x}px, ${st.zoom.y}px) scale(${st.zoom.s})`;
        over.setAttribute("width", cw); over.setAttribute("height", ch);
        over.style.transform = canvas.style.transform;
        // A picture worked only over the part on screen: panned or zoomed past it, it is made again.
        if (lastRoi) {
            const want = workRegion(lastScale);
            if (!want || want[0] < lastRoi[0] || want[1] < lastRoi[1] || want[2] > lastRoi[2] || want[3] > lastRoi[3]) queueRender();
        }
        if (o.onView) o.onView();
    }
    stage.addEventListener("wheel", (e) => {
        e.preventDefault();
        const r = stage.getBoundingClientRect();
        const px = e.clientX - r.left, py = e.clientY - r.top;
        const k = Math.exp(-e.deltaY * 0.0015);
        st.zoom.fit = false;
        st.zoom.x = px - (px - st.zoom.x) * k; st.zoom.y = py - (py - st.zoom.y) * k; st.zoom.s *= k;
        layoutCanvas();
    }, { passive: false });
    stage.addEventListener("pointerdown", (e) => {
        root.focus({ preventScroll: true });
        // E held: a drag sideways changes the exposure, as in the viewer.
        if (e.button === 0 && o.exposureHeld && o.exposureHeld()) {
            e.preventDefault(); stage.setPointerCapture(e.pointerId);
            let lx = e.clientX;
            stage.onpointermove = (ev) => { o.nudgeExposure((ev.clientX - lx) * 0.02); lx = ev.clientX; };
            stage.onpointerup = () => { stage.onpointermove = null; stage.onpointerup = null; };
            return;
        }
        if (e.button === 0 && st.pick) { e.preventDefault(); pickAt(compXY(e)); return; }
        if (e.button === 0 && viewTools.down(e, compXY(e))) return;
        if (e.button === 0 && !st.toolOn && paintTool.down(e)) return;
        // Otherwise the left or the middle button pans the picture - the left one not while the Roto tool owns it.
        if (e.button !== 0 && e.button !== 1) return;
        if (e.button === 0 && st.toolOn) return;
        e.preventDefault(); stage.setPointerCapture(e.pointerId);
        const sx = e.clientX, sy = e.clientY, ox = st.zoom.x, oy = st.zoom.y;
        stage.onpointermove = (ev) => { st.zoom.fit = false; st.zoom.x = ox + ev.clientX - sx; st.zoom.y = oy + ev.clientY - sy; layoutCanvas(); };
        stage.onpointerup = () => { stage.onpointermove = null; stage.onpointerup = null; };
    });
    stage.addEventListener("pointermove", (e) => { if (!stage.onpointermove && st.comp) { paintTool.move(e); viewTools.move(compXY(e)); } });
    stage.addEventListener("pointerleave", () => { paintTool.leave(); viewTools.leave(); });
    stage.addEventListener("dblclick", () => { if (st.toolOn) return; st.zoom.fit = true; layoutCanvas(); });

    // ── on the picture: Roto shapes and the colour picker ────────────────────
    function compXY(e) {
        const r = stage.getBoundingClientRect();
        return [(e.clientX - r.left - st.zoom.x) / st.zoom.s, (e.clientY - r.top - st.zoom.y) / st.zoom.s];
    }
    /** A Roto node's matte for the preview: the page's (the viewer's Roto code), at W x H of the comp's frame. */
    function matte(n, f, W, H) {
        return o.rotoMatte ? o.rotoMatte(n.roto, f, fmt().width, fmt().height, W, H, doc) : null;
    }
    /** The Roto tool wrote a node's shapes: changes that come close together are one undo step. */
    let rotoBurst = 0;
    function setRoto(id, value) {
        const n = node(id);
        if (!n) return;
        if (liveBak.size) liveRestore();
        if (!rotoBurst) st.hist.push(st.comp);
        win().clearTimeout(rotoBurst);
        rotoBurst = win().setTimeout(() => { rotoBurst = 0; }, 600);
        if (value) n.roto = value; else delete n.roto;
        st.dirty = true;
        // The Curve Editor and Dope Sheet show the shapes' keys too (imageViewer_compRotoKeys.js).
        refresh(["bar", "stage", "graph", "curves"]);
    }
    /** Every key of the selected nodes on frame `from` (parameters and roto shapes) to frame `to`: one undo step. */
    function moveKeysAt(from, to) {
        from = Math.round(from); to = Math.max(0, Math.round(to));
        if (from === to || !st.comp) return false;
        const sel = st.sel.map(node).filter(Boolean);
        if (!sel.some((n) => keyFramesOf(n).includes(from))) return false;
        mutate(() => {
            for (const n of sel) {
                for (const [p, list] of Object.entries(n.tracks || {})) {
                    if (!Array.isArray(list) || !list.some((k) => k.f === from)) continue;
                    n.tracks[p] = list.filter((k) => k.f !== to).map((k) => (k.f === from ? { ...k, f: to } : k)).sort((a, b) => a.f - b.f);
                }
                for (const l of RK.rotoLayers(n)) {
                    if (!l.keyframes || !(String(from) in l.keyframes)) continue;
                    l.keyframes[to] = l.keyframes[from];
                    delete l.keyframes[from];
                    if (l.tangents) {
                        if (String(from) in l.tangents) l.tangents[to] = l.tangents[from];
                        else delete l.tangents[to];
                        delete l.tangents[from];
                    }
                }
            }
        }, { structure: false });
        return true;
    }
    /** Every key of the selected nodes on frame `f` goes (parameters and roto shapes): one undo step. */
    function deleteKeysAt(f) {
        f = Math.round(f);
        const sel = st.sel.map(node).filter(Boolean);
        if (!st.comp || !sel.some((n) => keyFramesOf(n).includes(f))) return false;
        mutate(() => {
            for (const n of sel) {
                for (const [p, list] of Object.entries(n.tracks || {})) {
                    if (!Array.isArray(list) || !list.some((k) => k.f === f)) continue;
                    const left = list.filter((k) => k.f !== f);
                    if (left.length) { n.tracks[p] = left; continue; }
                    n[p] = C.paramAt(n, p, f);      // the last key gone: the parameter keeps its value there
                    delete n.tracks[p];
                }
                if (n.tracks && !Object.keys(n.tracks).length) delete n.tracks;
                for (const l of RK.rotoLayers(n)) {
                    if (!l.keyframes || !(String(f) in l.keyframes)) continue;
                    const last = Object.keys(l.keyframes).length === 1;
                    if (last) l.points = l.keyframes[f];
                    delete l.keyframes[f];
                    if (l.tangents) delete l.tangents[f];
                    if (last) { delete l.keyframes; delete l.tangents; }
                }
            }
        }, { structure: false });
        return true;
    }
    /** The frames node `n` has a key on: its parameters' and its roto shapes'. */
    function keyFramesOf(n) {
        const out = new Set(RK.rotoKeyFrames(n));
        for (const keys of Object.values((n && n.tracks) || {})) for (const k of keys || []) if (Number.isFinite(k.f)) out.add(k.f);
        return [...out];
    }
    function renderOverlay() {
        over.replaceChildren();
        stage.classList.toggle("picking", !!st.pick);
        stage.classList.toggle("painting", paintTool.active());
        if (st.comp) drawFrameMask();
        if (st.comp) viewTools.overlay(over);
        drawHandles();
        drawRegion();
        if (o.onView) o.onView();
    }
    /** The viewer's framing mask over the comp's format box (under the guides and the handles). */
    function drawFrameMask() {
        if (st.room || !o.frameMask) return;
        const fm = o.frameMask();
        if (!maskOf(fm)) return;
        const vf = viewFmt(), F = fmt();
        const g = frameMaskSvg(doc, fm, 0, vf.height - F.height, F.width, F.height, st.zoom.s || 1);
        if (g) over.append(g);
    }
    /** The render region's box on the picture: its edges and corners resize it, the mark in its middle moves it. */
    function drawRegion() {
        if (!st.region.on || !st.comp || st.room) return;
        const vf = viewFmt(), W = vf.width, H = vf.height, z = st.zoom.s || 1;
        const [x0, y0, x1, y1] = [st.region.box[0] * W, st.region.box[1] * H, st.region.box[2] * W, st.region.box[3] * H];
        const g = svgEl(doc, "g", { class: "cp-region" });
        g.append(svgEl(doc, "rect", { class: "cp-rg-line", x: x0, y: y0, width: x1 - x0, height: y1 - y0 }));
        const part = (elm, name, tip) => {
            elm.dataset.crop = name;
            tipped(elm, tip);
            elm.addEventListener("pointerdown", (e) => {
                if (e.button !== 0) return;
                e.preventDefault(); e.stopPropagation();
                stage.setPointerCapture(e.pointerId);
                const p0 = compXY(e), a = [x0, y0], b = [x1, y1];
                stage.onpointermove = (ev) => {
                    const p = compXY(ev), r = J.cropDrag(name, a, b, [p[0] - p0[0], p[1] - p0[1]]);
                    let box = [r.topleft[0] / W, r.topleft[1] / H, r.bottomright[0] / W, r.bottomright[1] / H];
                    if (name === "inside") {   // moved whole: kept its size, held inside the picture
                        const bw = box[2] - box[0], bh = box[3] - box[1];
                        const nx = Math.max(0, Math.min(1 - bw, box[0])), ny = Math.max(0, Math.min(1 - bh, box[1]));
                        box = [nx, ny, nx + bw, ny + bh];
                    }
                    st.region.box = cleanRegion(box);
                    renderOverlay(); queueRender();
                };
                stage.onpointerup = () => { stage.onpointermove = null; stage.onpointerup = null; keepRegion(); };
            });
            g.append(elm);
        };
        const w = 9;
        part(svgEl(doc, "line", { class: "cp-cedge", x1: x0, y1: y0, x2: x1, y2: y0, "stroke-width": w }), "t", "Drag: the region's top edge");
        part(svgEl(doc, "line", { class: "cp-cedge", x1: x0, y1: y1, x2: x1, y2: y1, "stroke-width": w }), "b", "Drag: the region's bottom edge");
        part(svgEl(doc, "line", { class: "cp-cedge", x1: x0, y1: y0, x2: x0, y2: y1, "stroke-width": w }), "l", "Drag: the region's left edge");
        part(svgEl(doc, "line", { class: "cp-cedge", x1: x1, y1: y0, x2: x1, y2: y1, "stroke-width": w }), "r", "Drag: the region's right edge");
        const h = 4 / z;
        for (const [name, x, y] of [["tl", x0, y0], ["tr", x1, y0], ["bl", x0, y1], ["br", x1, y1]])
            part(svgEl(doc, "rect", { class: "cp-rg-sq", x: x - h, y: y - h, width: 2 * h, height: 2 * h }), name, "Drag: this corner of the region");
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, k = 7 / z;
        g.append(svgEl(doc, "path", { class: "cp-rg-line solid", d: `M${cx - k} ${cy}H${cx + k}M${cx} ${cy - k}V${cy + k}` }));
        part(svgEl(doc, "circle", { class: "cp-rg-move", cx, cy, r: 9 / z }), "inside", "Drag: move the region");
        over.append(g);
    }
    /** The points of the selected node that are dragged on the picture: [{param, at: [x, y], set(xy) -> value, small?}]. */
    function handlesOf(n) {
        const F = inFmt(n), mid = [F.width / 2, F.height / 2];
        const at = (p, def) => C.paramAt(n, p, st.frame) || def;
        const r1 = (v) => Math.round(v * 10) / 10;
        if (n.type === "lensflare") return [
            { param: "position", at: at("position", mid), set: (xy) => [r1(xy[0]), r1(xy[1])], title: "The light" },
            // The second control (#291): where the ghosts run to, the axis the light's own handle starts.
            { param: "ghost_dir", at: at("ghost_dir", mid), set: (xy) => [r1(xy[0]), r1(xy[1])], small: true,
              title: "Where the ghosts run to (the frame's middle when it sits there)" },
        ];
        // PhysicalFlare: the light, while it is a point on the picture (empty: a third in from the top left, as renderNode).
        if (n.type === "physflare") return (C.paramAt(n, "light", st.frame) || "position") === "position"
            ? [{ param: "position", at: at("position", [F.width / 3, F.height / 3]), set: (xy) => [r1(xy[0]), r1(xy[1])], title: "The light" }] : [];
        if (n.type === "zdefocus") return [{ param: "focal_point", at: at("focal_point", mid), set: (xy) => [r1(xy[0]), r1(xy[1])],
            title: "The focal point: drag it onto what should be sharp (the focus plane follows the depth under it)",
            patch: (xy) => { const pt = [r1(xy[0]), r1(xy[1])], z = depthUnder(n, pt); return z === null ? { focal_point: pt } : { focal_point: pt, focus: z }; } }];
        return [];
    }
    /** ZDefocus: the depth channel's value under xy (pixels of the node's input), or null (no picture / channel yet). */
    function depthUnder(n, xy) {
        if (!lastPics || !n.inputs || !n.inputs[0]) return null;
        const srcId = fid(n.inputs[0]);
        const { pics, scale, frame } = lastPics;
        const ctx = Object.assign(sourcesCtx(pics), { scale, cache: heavy, matte, ocio: lutOf, cacheAll: true, cacheBytes: CACHE_BYTES });
        const img = C.renderNode(st.comp, srcId, frame, ctx);
        const ex = (ctx.xmemo && ctx.xmemo.get(`${srcId}@${frame}`)) || {};
        const z = C.CH.channelOf(img, ex, C.paramAt(n, "channel", st.frame) || "depth.z");
        if (!z) return null;
        const x = Math.max(0, Math.min(img.w - 1, Math.floor(xy[0] * scale))), y = Math.max(0, Math.min(img.h - 1, Math.floor(xy[1] * scale)));
        const v = z[y * img.w + x];
        return Number.isFinite(v) ? Math.round(v * 1e5) / 1e5 : null;
    }
    let layer = over;   // where the handles go: a group in the pixels of the selected node's input
    function drawHandles() {
        const n = primary();
        if (!n || n.disable) return;
        // A Transform's handles are on its canvas (a smaller picture laid into the comp's size), the rest on their input.
        st.hoff = downBy(n.type === "transform" ? C.transformCanvas(inFmt(n), fmt()) : inFmt(n));
        layer = svgEl(doc, "g", { transform: `translate(0 ${st.hoff})` });
        over.append(layer);
        if (n.type === "transform") { drawJack(n); return; }
        if (WUI.draws(n.type)) { WUI.drawHandles(wctx(), n); return; }
        if (n.type === "crop") { drawCropBox(n); return; }
        if (n.type === "paint") { paintTool.overlay(layer); return; }
        const hs = handlesOf(n);
        if (!hs.length) return;
        const z = st.zoom.s || 1;
        hs.forEach((h) => {
            const g = svgEl(doc, "circle", { class: "cp-handle" + (h.small ? " small" : ""), cx: h.at[0], cy: h.at[1], r: (h.small ? 4 : 7) / z });
            g.dataset.param = h.param;
            const tip = svgEl(doc, "title", {}); tip.textContent = `${h.title} (${h.param}): drag`; g.append(tip);
            g.addEventListener("pointerdown", (e) => dragPatch(e, n.id, (xy0, xy) => {
                const pt = [h.at[0] + xy[0] - xy0[0], h.at[1] + xy[1] - xy0[1]];
                return h.patch ? h.patch(pt) : { [h.param]: h.set(pt) };
            }));
            layer.append(g);
            if (!h.small) {
                const k = 11 / z;
                layer.append(svgEl(doc, "line", { class: "cp-hline", x1: h.at[0] - k, y1: h.at[1], x2: h.at[0] + k, y2: h.at[1] }));
                layer.append(svgEl(doc, "line", { class: "cp-hline", x1: h.at[0], y1: h.at[1] - k, x2: h.at[0], y2: h.at[1] + k }));
            }
        });
    }
    const tipped = (elm, text) => { const t = svgEl(doc, "title", {}); t.textContent = text; elm.append(t); return elm; };
    const ROUND = { translate: 1e5, center: 1e5, rotate: 100, scale: 1000, skew: 1000, topleft: 10, bottomright: 10, focal_point: 10, focus: 1e5 };
    const rounded = (p, v) => { const k = ROUND[p] || 1000, r = (x) => Math.round(x * k) / k; return Array.isArray(v) ? v.map(r) : r(v); };
    /** The Transform's jack: move (the middle), the pivot (Alt on any part, Ctrl on the middle), the ring and its squares (scale), the bars (turn, skew). */
    function drawJack(n) {
        const z = st.zoom.s || 1;
        const F = fmt(), mid = C.transformMid(inFmt(n), F);   // fractions of the comp, on the Transform's canvas
        const v = J.transformValues((p) => C.paramAt(n, p, st.frame), F, mid);
        const g = J.jackGeom(v, z);
        const part = (elm, name, tip) => {
            elm.dataset.jack = name;
            tipped(elm, tip);
            elm.addEventListener("pointerdown", (e) => {
                // Alt on any part (or Ctrl on the middle) moves the pivot alone.
                const which = e.altKey || (name === "move" && (e.ctrlKey || e.metaKey)) ? "centre" : name;
                const n0 = node(n.id);
                const v0 = J.transformValues((p) => C.paramAt(n0, p, st.frame), F, mid);
                // A still pivot under an animated translate (a tracker's match-move): every translate key is put
                // where the picture stays at ITS frame, not just this one. A keyed pivot keys this frame only.
                const tKeys = which === "centre" && Mo.isAnimated(n0, "translate") && !Mo.isAnimated(n0, "center") && !(n0.expr && n0.expr.translate)
                    ? n0.tracks.translate.map((k) => ({ ...k, v: k.v.slice() })) : null;
                dragPatch(e, n.id, (xy0, xy, ev) => {
                    const d = J.jackDrag(which, v0, xy0, xy, z, { shift: ev.shiftKey });
                    if (tKeys && d.center) {
                        const q = [d.center[0] - v0.c[0], d.center[1] - v0.c[1]], nn = node(n.id);
                        nn.tracks.translate = tKeys.map((k) => {
                            const at = (p, def) => C.paramAt(nn, p, k.f) ?? def;
                            const t = J.pivotTranslate([k.v[0] * F.width, k.v[1] * F.height], q, +at("rotate", 0) || 0, at("scale", [1, 1]), at("skew", [0, 0]));
                            return { ...k, v: rounded("translate", J.toStored(t, F)) };
                        });
                        delete d.translate;
                    }
                    if (d.translate) d.translate = J.toStored(d.translate, F);   // the jack works in pixels
                    if (d.center) d.center = J.toStored(d.center, F);
                    return d;
                });
            });
            layer.append(elm);
            return elm;
        };
        const pts = (a) => a.map((p) => p.join(",")).join(" ");
        // The inside of the ring moves it too (as the middle does); drawn first so the rest lies over it.
        part(svgEl(doc, "polygon", { class: "cp-jfill", points: pts(g.ring) }), "move", "Drag: move · Shift: along one axis · Alt (or Ctrl): move the pivot only");
        part(svgEl(doc, "polygon", { class: "cp-jring", points: pts(g.ring) }), "ring", "Drag the ring: scale evenly");
        layer.append(svgEl(doc, "line", { class: "cp-jaxis", x1: g.O[0], y1: g.O[1], x2: g.rot[0], y2: g.rot[1] }));
        layer.append(svgEl(doc, "line", { class: "cp-jaxis", x1: g.O[0], y1: g.O[1], x2: g.skew[0], y2: g.skew[1] }));
        part(svgEl(doc, "circle", { class: "cp-jbar rot", cx: g.rot[0], cy: g.rot[1], r: 5 / z }), "rot", "Drag: turn (rotate) · Shift: in 15° steps");
        part(svgEl(doc, "circle", { class: "cp-jbar skew", cx: g.skew[0], cy: g.skew[1], r: 4 / z }), "skew", "Drag sideways: skew");
        for (const [k, tip] of [["e", "Drag: scale across · Shift: evenly"], ["w", "Drag: scale across · Shift: evenly"], ["n", "Drag: scale up and down · Shift: evenly"], ["s", "Drag: scale up and down · Shift: evenly"]]) {
            const q = g[k], h = 4 / z;
            part(svgEl(doc, "rect", { class: "cp-jsq", x: q[0] - h, y: q[1] - h, width: 2 * h, height: 2 * h }), k, tip);
        }
        const c = 9 / z;
        part(svgEl(doc, "circle", { class: "cp-jctr", cx: g.O[0], cy: g.O[1], r: c }), "move", "Drag: move · Shift: along one axis · Alt (or Ctrl): move the pivot only");
        layer.append(svgEl(doc, "line", { class: "cp-hline", x1: g.O[0] - c * 1.6, y1: g.O[1], x2: g.O[0] + c * 1.6, y2: g.O[1] }));
        layer.append(svgEl(doc, "line", { class: "cp-hline", x1: g.O[0], y1: g.O[1] - c * 1.6, x2: g.O[0], y2: g.O[1] + c * 1.6 }));
    }
    /** The Crop's box: an edge or a corner moves those sides, inside moves the box. */
    function drawCropBox(n) {
        const z = st.zoom.s || 1, F = inFmt(n);
        const tl = C.paramAt(n, "topleft", st.frame) || [0, 0], br = C.paramAt(n, "bottomright", st.frame) || [F.width, F.height];
        const x0 = Math.min(tl[0], br[0]), x1 = Math.max(tl[0], br[0]), y0 = Math.min(tl[1], br[1]), y1 = Math.max(tl[1], br[1]);
        const part = (elm, name, tip) => {
            elm.dataset.crop = name;
            tipped(elm, tip);
            elm.addEventListener("pointerdown", (e) => {
                const a = (C.paramAt(node(n.id), "topleft", st.frame) || [0, 0]).slice(), b = (C.paramAt(node(n.id), "bottomright", st.frame) || [F.width, F.height]).slice();
                dragPatch(e, n.id, (xy0, xy) => J.cropDrag(name, a, b, [xy[0] - xy0[0], xy[1] - xy0[1]]));
            });
            layer.append(elm);
        };
        part(svgEl(doc, "rect", { class: "cp-cinside", x: x0, y: y0, width: x1 - x0, height: y1 - y0 }), "inside", "Drag: move the box");
        const w = 9;   // screen pixels (the stroke does not scale)
        part(svgEl(doc, "line", { class: "cp-cedge", x1: x0, y1: y0, x2: x1, y2: y0, "stroke-width": w }), "t", "Drag: the top edge");
        part(svgEl(doc, "line", { class: "cp-cedge", x1: x0, y1: y1, x2: x1, y2: y1, "stroke-width": w }), "b", "Drag: the bottom edge");
        part(svgEl(doc, "line", { class: "cp-cedge", x1: x0, y1: y0, x2: x0, y2: y1, "stroke-width": w }), "l", "Drag: the left edge");
        part(svgEl(doc, "line", { class: "cp-cedge", x1: x1, y1: y0, x2: x1, y2: y1, "stroke-width": w }), "r", "Drag: the right edge");
        layer.append(svgEl(doc, "rect", { class: "cp-hline solid", x: x0, y: y0, width: x1 - x0, height: y1 - y0 }));
        const h = 4 / z;
        for (const [name, x, y] of [["tl", x0, y0], ["tr", x1, y0], ["bl", x0, y1], ["br", x1, y1]])
            part(svgEl(doc, "rect", { class: "cp-jsq", x: x - h, y: y - h, width: 2 * h, height: 2 * h }), name, "Drag: this corner");
    }
    /** What imageViewer_compWarpUI.js works with: the editor's helpers and state, for the node on show. */
    function wctx() {
        return {
            doc, st, o, stage, layer, pane, z: st.zoom.s || 1, frame: st.frame,
            el: (tag, cls, text) => el(doc, tag, cls, text), svg: (tag, attrs) => svgEl(doc, tag, attrs), tip: tipped, btn, toast,
            node, comp: () => gc(), root: () => st.comp, fid, inFmt, mutate, renderOverlay,
            refresh: (which) => refresh(which),
            xy: (e) => { const p = compXY(e); return [p[0], p[1] - (st.hoff || 0)]; },
            set: (n, p, v) => { const d = C.NODE_TYPES[n.type].params[p]; if (d && d.key) Mo.setProp(keyHost(), n, p, v, st.frame); else n[p] = v; },
            begin: () => { if (liveBak.size) liveRestore(); st.hist.push(st.comp); },
            live: () => { renderOverlay(); queueRender(); },
            end: () => { st.dirty = true; refresh(["bar", "props", "stage", "graph", "curves"]); },
        };
    }
    /** A handle dragged: compute(xy0, xy, ev) gives the values; at the playhead (a key there when animated); one undo step. */
    function dragPatch(e, id, compute) {
        if (e.button !== 0 || st.pick) return;
        e.preventDefault(); e.stopPropagation();
        stage.setPointerCapture(e.pointerId);
        const specs = C.NODE_TYPES[node(id).type].params;
        // In the pixels of the node's input (the handles' group is shifted by st.hoff).
        const at = (ev) => { const p = compXY(ev); return [p[0], p[1] - (st.hoff || 0)]; };
        const xy0 = at(e);
        let pushed = false;
        stage.onpointermove = (ev) => {
            const xy = at(ev);
            if (!pushed) { if (Math.hypot(xy[0] - xy0[0], xy[1] - xy0[1]) * (st.zoom.s || 1) < 2) return; st.hist.push(st.comp); pushed = true; }
            const patch = compute(xy0, xy, ev), n = node(id);
            for (const [p, raw] of Object.entries(patch)) {
                const v = rounded(p, raw);
                if (specs[p] && specs[p].key) Mo.setProp(keyHost(), n, p, v, st.frame); else n[p] = v;
            }
            renderOverlay(); queueRender();
        };
        stage.onpointerup = () => {
            stage.onpointermove = null; stage.onpointerup = null;
            if (pushed) { st.dirty = true; refresh(["bar", "props", "stage", "graph"]); }
        };
    }
    function startPick(nodeId, param) {
        st.pick = { node: nodeId, param };
        renderOverlay();
        toast("Click the picture to take its colour", "info");
    }
    function pickAt(xy) {
        const pk = st.pick;
        st.pick = null;
        renderOverlay();
        const n = node(pk.node);
        if (!n || !lastPics) return;
        // The colour that goes INTO the node (what a keyer sees), else what is on screen.
        const srcId = n.inputs && n.inputs[0] ? fid(n.inputs[0]) : viewedId();
        const { pics, scale, frame } = lastPics;
        const img = C.renderNode(st.comp, srcId, frame, Object.assign(sourcesCtx(pics), { scale, cache: heavy, matte,
            ocio: lutOf, cacheAll: true, cacheBytes: CACHE_BYTES }));
        const dy = downBy(C.formatAt(st.comp, srcId));   // the picture clicked on and the one read may differ in size
        const x = Math.max(0, Math.min(img.w - 1, Math.floor(xy[0] * scale))), y = Math.max(0, Math.min(img.h - 1, Math.floor((xy[1] - dy) * scale)));
        const i = (y * img.w + x) * 4, a = img.data[i + 3];
        const old = C.paramAt(n, pk.param, st.frame) || [0, 0, 0, 1];
        const c = a > 0 ? [img.data[i] / a, img.data[i + 1] / a, img.data[i + 2] / a, old[3]] : [img.data[i], img.data[i + 1], img.data[i + 2], old[3]];
        mutate(() => Mo.setProp(keyHost(), n, pk.param, c.map((v) => r3(v)), st.frame), { structure: false });
    }

    // ── the node graph ───────────────────────────────────────────────────────
    function gxy(e) {
        const r = graph.getBoundingClientRect();
        return [(e.clientX - r.left - st.graph.x) / st.graph.s, (e.clientY - r.top - st.graph.y) / st.graph.s];
    }
    function placeWorld() {
        world.style.transform = `translate(${st.graph.x}px, ${st.graph.y}px) scale(${st.graph.s})`;
        // The grid: a line every cell, a stronger one every fourth; the cells are left out when they get too small to see.
        const g = C.GRID * st.graph.s, G = g * 4;
        if (!st.grid.show) { graph.style.backgroundImage = ""; graph.dataset.grid = "off"; }
        else {
            const line = (c) => [`linear-gradient(${c} 1px, transparent 1px)`, `linear-gradient(90deg, ${c} 1px, transparent 1px)`];
            const minor = g >= 6;
            graph.style.backgroundImage = [...line("#ffffff1c"), ...(minor ? line("#ffffff0b") : [])].join(",");
            graph.style.backgroundSize = [`${G}px ${G}px`, `${G}px ${G}px`, ...(minor ? [`${g}px ${g}px`, `${g}px ${g}px`] : [])].join(",");
            const at = `${st.graph.x}px ${st.graph.y}px`;
            graph.style.backgroundPosition = [at, at, ...(minor ? [at, at] : [])].join(",");
            graph.dataset.grid = minor ? "cells" : "major";
        }
        gridBtn.classList.toggle("on", st.grid.show);
        snapBtn.classList.toggle("on", st.grid.snap);
    }
    function setGrid(patch) {
        // This editor's own graph only: every Node Graph view keeps its own grid (#291).
        Object.assign(st.grid, patch);
        keepGrid(st.grid);
        placeWorld();
    }
    /** The Align menu: the selected nodes lined up (one undo step); "Snap to grid" takes every node when none is. */
    function alignItems() {
        const ids = st.sel.filter((id) => node(id));
        const n = ids.length;
        const run = (how) => () => {
            const which = how === "grid" && !n ? gc().nodes.map((x) => x.id) : ids;
            mutate(() => { C.alignNodes(gc(), which, how, { snap: st.grid.snap }); }, { structure: false });
        };
        return [
            [n ? `Snap ${n === 1 ? "the node" : `the ${n} nodes`} to the grid` : "Snap every node to the grid", run("grid")],
            null,
            ["Align left edges", run("left"), n >= 2], ["Align in a column", run("centre"), n >= 2], ["Align right edges", run("right"), n >= 2],
            null,
            ["Align top edges", run("top"), n >= 2], ["Align in a row", run("middle"), n >= 2], ["Align bottom edges", run("bottom"), n >= 2],
            null,
            ["Spread out across", run("hspace"), n >= 3], ["Spread out down", run("vspace"), n >= 3],
        ];
    }
    function frameAll() {
        const ns = gc().nodes;
        if (!ns.length) return;
        const xs = ns.map((n) => n.x), ys = ns.map((n) => n.y);
        const x0 = Math.min(...xs) - 30, x1 = Math.max(...ns.map((n) => n.x + C.nodeSize(n)[0])) + 30, y0 = Math.min(...ys) - 40, y1 = Math.max(...ns.map((n) => n.y + C.nodeSize(n)[1])) + 40;
        const W = graph.clientWidth || 400, H = graph.clientHeight || 300;
        const s = Math.max(0.2, Math.min(1.5, Math.min(W / (x1 - x0), H / (y1 - y0))));
        st.graph = { s, x: (W - (x1 - x0) * s) / 2 - x0 * s, y: (H - (y1 - y0) * s) / 2 - y0 * s, fitted: true };
        placeWorld();
    }
    const portX = (n, i) => C.portX(n, i);
    function wirePath(x1, y1, x2, y2) {
        const c = C.wireCurve(x1, y1, x2, y2);
        return `M${c[0][0]},${c[0][1]} C${c[1][0]},${c[1][1]} ${c[2][0]},${c[2][1]} ${c[3][0]},${c[3][1]}`;
    }
    const BD_TILE = "#5a6b80", NOTE_TILE = "#f2dc7a";
    /** Node colours offered (the graph's own palette). */
    const TILES = ["#c45a5a", "#d9894a", "#d6c86a", "#7fbf6a", "#4fb3a4", "#5a9bd5", "#7d6fd1", "#b46fc2", "#8a8a92", "#e8e8ea", "#3a3a40"];
    function renderGraph() {
        for (const n of [...world.querySelectorAll(".cp-node, .cp-backdrop, .cp-sticky")]) n.remove();
        wires.replaceChildren();
        graph.classList.toggle("in-group", st.scope.length > 0);
        renderCrumbs();
        const viewed = viewedId();
        const lv = gc();
        const warn3d = C.warnings3d(lv);
        const area = (n) => C.nodeSize(n)[0] * C.nodeSize(n)[1];
        // Backdrops under everything (the bigger ones lower), so a smaller one inside a bigger one can be picked.
        for (const n of lv.nodes.filter((x) => x.type === "backdrop").sort((a, b) => area(b) - area(a))) {
            const [w, h] = C.nodeSize(n), tile = n.tile || BD_TILE;
            const b = el(doc, "div", "cp-backdrop" + (st.sel.includes(n.id) ? " sel" : ""));
            b.dataset.id = n.id;
            Object.assign(b.style, { left: n.x + "px", top: n.y + "px", width: w + "px", height: h + "px", background: tile + "40", borderColor: tile });
            const head = el(doc, "div", "cp-bdhead", n.name || "Backdrop");
            head.dataset.bd = n.id; head.style.background = tile + "b0";
            head.title = "Drag: the backdrop and the nodes on it · double-click: its label";
            const size = el(doc, "div", "cp-bdsize"); size.dataset.size = n.id; size.title = "Drag to resize";
            b.append(head, size);
            world.insertBefore(b, wires);
        }
        for (const n of lv.nodes) {
            if (n.type === "backdrop") continue;
            if (n.type === "sticky") {
                const [w, h] = C.nodeSize(n);
                const s = el(doc, "div", "cp-sticky" + (st.sel.includes(n.id) ? " sel" : "") + (n.text ? "" : " empty"), n.text || "Double-click to write a note");
                s.dataset.id = n.id;
                Object.assign(s.style, { left: n.x + "px", top: n.y + "px", width: w + "px", height: h + "px", background: n.tile || NOTE_TILE });
                const size = el(doc, "div", "cp-bdsize"); size.dataset.size = n.id;
                s.append(size);
                world.append(s);
                continue;
            }
            const t = C.NODE_TYPES[n.type];
            const isDot = n.type === "dot";
            const box = el(doc, "div", "cp-node" + (st.sel.includes(n.id) ? " sel" : "") + (fid(n.id) === viewed ? " viewed" : "") + (n.disable ? " off" : "")
                + (isDot ? " cp-dot" : "") + (n.type === "group" ? " cp-group" : "") + (n.type === "group_input" || n.type === "group_output" ? " cp-gio" : ""));
            box.dataset.id = n.id;
            box.style.left = n.x + "px"; box.style.top = n.y + "px";
            box.style.background = n.tile || CAT_COLOR[t.cat] || "#ccc";
            if (isDot) box.title = n.name || "Dot";
            else box.append(el(doc, "span", "cp-nm", n.name || n.id));
            if (n.type === "group") { const gb = el(doc, "span", "cp-gbadge", "⧉"); box.append(gb); box.title = "A group: double-click (or Ctrl+Enter) to go inside"; }
            const sub = n.type === "read" ? C.sourceName(n) : n.type === "merge" ? (n.operation || "over") : n.type === "roto" ? `${((n.roto && n.roto.layers) || []).length} shape(s)`
                : n.type === "group" ? `${(n.nodes || []).filter((x) => !G.PASSING.has(x.type) && !G.GRAPH_ONLY.has(x.type)).length} node(s)`
                    : n.type === "group_input" ? `input ${(n.index ?? 0) + 1}` : n.type === "group_output" ? "the group's picture"
                        : n.type === "cache" ? `${n.store || "memory"}${(n.precision || "half") === "float" ? " · float" : ""}` : "";
            if (sub && sub !== (n.name || n.id)) box.append(el(doc, "span", "cp-sub", sub));
            const ins = C.inputsOf(n);
            ins.forEach((label, i) => {
                const p = el(doc, "div", "cp-port in"); p.dataset.port = String(i); p.dataset.id = n.id;
                if (!isDot) p.style.left = portX(n, i) + "px";
                p.title = `${label} input`;
                box.append(p);
                if (ins.length > 1) { const l = el(doc, "span", "cp-plabel", label); l.style.left = portX(n, i) + "px"; box.append(l); }
            });
            if (n.type !== "output" && n.type !== "group_output") { const p = el(doc, "div", "cp-port out"); p.dataset.out = n.id; p.title = "Drag onto a node (or an input) to connect"; box.append(p); }
            if (!isDot && n.type !== "group_input") {
                const isViewed = fid(n.id) === viewed, isOut = fid(n.id) === st.comp.output;
                const eye = el(doc, "span", "cp-eye", "👁");
                eye.dataset.eye = n.id;
                eye.title = isViewed ? (isOut ? "The picture shows the comp's Output" : "Shown in the picture: click to show the Output again")
                    : "Show this node in the picture (1)";
                box.append(eye);
                if (isViewed) box.append(el(doc, "span", "cp-vtag", isOut ? "OUTPUT" : "VIEWER"));
            }
            if (fid(n.id) === viewTools.b()) { const bt = el(doc, "span", "cp-btag", "B"); bt.title = "Compared with the picture on show (the Viewer menu; 2 on a selected node)"; box.append(bt); }
            if (n.expr && Object.keys(n.expr).length) { const x = el(doc, "span", "cp-xbadge", "="); box.append(x); }
            if (warn3d[n.id]) { const w = el(doc, "span", "cp-wbadge", "!"); w.title = warn3d[n.id]; box.append(w); }
            if (n.type === "cache") {
                const bar = el(doc, "div", "cp-cachebar"); bar.dataset.cacheBar = fid(n.id);
                bar.title = "The frames this Cache node keeps (light: in memory; darker: on disk)";
                box.append(bar);
            }
            world.append(box);
            n.inputs.forEach((src, i) => {
                const s = src && node(src);
                if (!s) return;
                const path = svgEl(doc, "path", { d: wirePath(...C.outXY(s), ...C.inXY(n, i)),
                    fill: "none", stroke: i === 2 ? "#bbb" : i === 1 && (n.type === "merge" || n.type === "copy") ? "#ffcf3a" : i === 1 ? "#8fd0ff" : "#e8e8ea", "stroke-width": 1.6,
                    "stroke-dasharray": i === 2 ? "4 3" : "" });
                path.dataset.wire = `${src}>${n.id}:${i}`;
                if (st.wireHot === path.dataset.wire) path.classList.add("cp-wire-hot");
                wires.append(path);
            });
            // A number that follows another node's: a dotted line from that node.
            for (const r of C.exprRefsOf(n)) {
                const m = node(r);
                if (!m || m === n) continue;
                const [mw, mh] = C.nodeSize(m), [, nh] = C.nodeSize(n);
                const l = svgEl(doc, "path", { class: "cp-link", d: `M${m.x + mw},${m.y + mh / 2} L${n.x},${n.y + nh / 2}` });
                wires.append(l);
            }
        }
        placeWorld();
        if (!st.graph.fitted && graph.clientWidth) frameAll();
        for (const fn of graphViews) fn();
    }
    // ── groups: going in and out, making and taking apart, the tool library ──
    function renderCrumbs() {
        crumbs.replaceChildren();
        crumbs.style.display = st.scope.length ? "" : "none";
        const parts = [["Comp", []], ...st.scope.map((id, i) => { const g = G.groupAt(st.comp, st.scope.slice(0, i + 1)); return [(g && (g.name || g.id)) || id, st.scope.slice(0, i + 1)]; })];
        parts.forEach(([label, path], i) => {
            if (i) crumbs.append(el(doc, "span", "", "›"));
            const last = i === parts.length - 1;
            const b = el(doc, "button", last ? "cp-here" : "", label);
            b.title = last ? "The graph inside this group" : "Back to this graph (Ctrl+Backspace: one up)";
            b.addEventListener("pointerdown", (e) => e.stopPropagation());
            b.addEventListener("click", (e) => { e.stopPropagation(); if (!last) enterPath(path); });
            crumbs.append(b);
        });
    }
    function enterPath(path, { pick = null } = {}) {
        closeMenus();
        st.scope = path.slice();
        st.sel = pick ? [pick] : []; st.batch.clear(); syncBatches();
        st.graph.fitted = false;
        refresh(["graph", "props", "layers", "stage"]);
        if (o.onSelect) o.onSelect(primary());
    }
    function openGroup(id) { const n = node(id); if (n && n.type === "group") enterPath([...st.scope, id]); }
    function upLevel() { if (st.scope.length) enterPath(st.scope.slice(0, -1), { pick: st.scope[st.scope.length - 1] }); }
    function groupSel() {
        const ids = st.sel.filter((id) => { const n = node(id); return n && !["output", "group_input", "group_output"].includes(n.type); });
        if (!ids.length) { toast("Select the nodes to put into a group", "warn"); return; }
        let r = null;
        mutate(() => { r = C.groupNodes(gc(), ids); if (r) st.sel = [r.group.id]; });
        if (r && r.lost) toast(`${r.lost} wire(s) from outside to other nodes inside were taken off: a group has one output`, "warn");
    }
    function ungroupSel() {
        const g = primary();
        if (!g || g.type !== "group") { toast("Select a group to take apart", "warn"); return; }
        mutate(() => { const ids = C.ungroup(gc(), g.id); if (ids) st.sel = ids; });
    }
    async function loadTools() {
        if (!o.tools) return [];
        try { const r = await o.tools("list"); st.tools = (r && r.tools) || []; } catch (_) { st.tools = st.tools || []; }
        return st.tools;
    }
    function saveTool(g) {
        if (!o.tools) { toast("There is no tool library here", "warn"); return; }
        askText(`Save "${g.name || g.id}" in the tool library as`, g.name || g.id, async (name) => {
            try { await o.tools("save", { tool: C.toolFragment(g, fmt(), name) }); toast(`"${name}" is in the tool library (Tab, Tools)`, "success"); loadTools(); }
            catch (e) { toast("Not saved: " + (e.message || e), "error"); }
        });
    }
    async function insertToolNamed(name, place) {
        if (!place && !primary() && st.gmouse) place = st.gmouse;
        let tool;
        try { tool = (await o.tools("get", { name })).tool; } catch (e) { toast("The tool could not be read: " + (e.message || e), "error"); return; }
        mutate(() => {
            const after = place ? null : primary();
            const at = place ? { x: Math.round(place[0] - C.NODE_W / 2), y: Math.round(place[1] - C.NODE_H / 2) } : after ? { x: after.x, y: after.y + 70 } : null;
            const g = C.insertTool(gc(), tool, at);
            if (!g) return;
            if (after && !["output", "group_output"].includes(after.type) && g.inputs.length && !G.GRAPH_ONLY.has(after.type)) {
                for (const { node: c, port } of C.consumers(gc(), after.id)) if (c.id !== g.id) c.inputs[port] = g.id;
                g.inputs[0] = after.id;
            }
            if (st.grid.snap) { g.x = C.snapTo(g.x); g.y = C.snapTo(g.y); }
            st.sel = [g.id];
        });
    }
    /** A one-line question in the graph (the tool's name): Enter answers, Esc leaves it. */
    function askText(title, value, done) {
        closeMenus();
        const m = el(doc, "div", "cp-tabmenu cp-ask");
        const i = el(doc, "input"); i.value = value || ""; i.spellcheck = false;
        m.append(el(doc, "div", "cp-tmhead", title), i);
        for (const t of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu"]) m.addEventListener(t, (ev) => ev.stopPropagation());
        m.style.left = Math.max(4, (menuGraph.clientWidth || 300) / 2 - 105) + "px"; m.style.top = "40px";
        menuGraph.append(m); menuEl = m;
        i.focus(); i.select();
        i.onkeydown = (e) => {
            e.stopPropagation();
            if (e.key === "Enter") { const v = i.value.trim(); closeMenus(); menuGraph.focus({ preventScroll: true }); if (v) done(v); }
            else if (e.key === "Escape") { closeMenus(); menuGraph.focus({ preventScroll: true }); }
        };
    }
    /** The colour menu: the selected nodes' colour in the graph (backdrops and notes too). */
    function tileMenu(where) {
        closeMenus();
        const ids = st.sel.filter((id) => node(id));
        if (!ids.length) return;
        const m = el(doc, "div", "mg-ctx cp-pop");
        const sw = el(doc, "div", "cp-swatches");
        const put = (c) => { closeMenus(); mutate(() => { for (const id of ids) { const n = node(id); if (c) n.tile = c; else delete n.tile; } }, { structure: false }); };
        for (const c of TILES) { const x = el(doc, "span"); x.style.background = c; x.title = c; x.onclick = (ev) => { ev.stopPropagation(); put(c); }; sw.append(x); }
        const other = el(doc, "input"); other.type = "color"; other.title = "Any colour"; other.value = (node(ids[ids.length - 1]).tile || "#808080").slice(0, 7);
        other.onchange = () => put(other.value);
        const def = el(doc, "div", "", "Its own colour");
        def.onclick = (ev) => { ev.stopPropagation(); put(null); };
        m.append(sw, other, el(doc, "hr"), def);
        for (const t of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu"]) m.addEventListener(t, (ev) => ev.stopPropagation());
        m.style.left = where.left + "px"; m.style.top = where.top + "px";
        menuGraph.append(m); menuEl = m;
    }
    /** A backdrop's or a note's corner dragged: its size (one undo step). */
    function resizeBox(e, id) {
        e.preventDefault(); e.stopPropagation(); graph.setPointerCapture(e.pointerId);
        const n = node(id);
        if (!n) return;
        const [w0, h0] = C.nodeSize(n), [sx, sy] = gxy(e);
        let pushed = false;
        graph.onpointermove = (ev) => {
            const [x, y] = gxy(ev);
            if (!pushed) { st.hist.push(st.comp); pushed = true; }
            let w = w0 + x - sx, h = h0 + y - sy;
            if (st.grid.snap && !ev.shiftKey) { w = C.snapTo(n.x + w) - n.x; h = C.snapTo(n.y + h) - n.y; }
            n.w = Math.max(60, Math.round(w)); n.h = Math.max(40, Math.round(h));
            renderGraph();
        };
        graph.onpointerup = () => { graph.onpointermove = null; graph.onpointerup = null; if (pushed) { st.dirty = true; renderBar(); renderGraph(); } };
    }
    /** A sticky note's words, written on it. */
    function editNote(id) {
        const n = node(id);
        const box = world.querySelector(`.cp-sticky[data-id="${cssId(id)}"]`);
        if (!n || !box) return;
        const ta = el(doc, "textarea"); ta.value = n.text || "";
        box.append(ta); ta.focus();
        let done = false;
        const fin = () => { if (done) return; done = true; const v = ta.value; if (v !== (n.text || "")) mutate(() => { n.text = v; }); else renderGraph(); };
        ta.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Escape") { done = true; renderGraph(); } if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) fin(); };
        ta.onblur = fin;
        for (const t of ["pointerdown", "mousedown", "dblclick", "wheel"]) ta.addEventListener(t, (ev) => ev.stopPropagation());
    }
    const cssId = (id) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : String(id).replace(/"/g, '\\"'));
    /** Each selected node's batch: the nodes that joined the selection together share one (the layout gesture's order). */
    function syncBatches() {
        const live = new Set(st.sel);
        for (const id of [...st.batch.keys()]) if (!live.has(id)) st.batch.delete(id);
        let fresh = false;
        for (const id of st.sel) if (!st.batch.has(id)) { if (!fresh) { st.batchN++; fresh = true; } st.batch.set(id, st.batchN); }
    }
    function select(ids, { add = false } = {}) {
        st.sel = add ? [...new Set([...st.sel, ...ids])] : ids.slice();
        if (!add) st.batch.clear();
        syncBatches();
        refresh(["graph", "props", "layers"]);
        renderOverlay();
        if (o.onSelect) o.onSelect(primary());
    }
    graph.addEventListener("wheel", (e) => {
        if (e.target.closest && e.target.closest(".cp-tabmenu, .mg-ctx")) return;   // a menu scrolls
        e.preventDefault();
        const r = graph.getBoundingClientRect();
        const px = e.clientX - r.left, py = e.clientY - r.top;
        const k = Math.exp(-e.deltaY * 0.0015);
        const s = Math.max(0.15, Math.min(3, st.graph.s * k));
        const kk = s / st.graph.s;
        st.graph.x = px - (px - st.graph.x) * kk; st.graph.y = py - (py - st.graph.y) * kk; st.graph.s = s;
        placeWorld();
    }, { passive: false });
    graph.addEventListener("pointerdown", (e) => {
        graph.focus({ preventScroll: true });
        closeMenus();
        const target = e.target;
        // Alt + drag on a node drags a copy of it (of the selection) away; on empty graph it pans, as the middle button.
        const altBox = e.button === 0 && e.altKey && target.closest ? target.closest(".cp-node, .cp-sticky, .cp-backdrop") : null;
        if (altBox && node(altBox.dataset.id) && !(target.closest("textarea"))) return dragNodes(e, altBox.dataset.id, { dup: true });
        if (e.button === 1 || (e.button === 0 && e.altKey)) return panGraph(e);
        if (e.button !== 0) return;
        if (st.held === "y") return cutDrag(e);
        if (st.held === "a" && st.sel.filter((id) => node(id)).length >= 2) return layoutDrag(e);
        if (target.dataset && target.dataset.eye) {
            e.preventDefault(); e.stopPropagation();
            const id = fid(target.dataset.eye);
            return setViewFlat(id === viewedId() ? null : id);
        }
        if (target.dataset && target.dataset.size) return resizeBox(e, target.dataset.size);
        if (target.dataset && target.dataset.bd) return dragNodes(e, target.dataset.bd);
        const note = target.closest ? target.closest(".cp-sticky") : null;
        if (note && !target.closest("textarea")) return dragNodes(e, note.dataset.id);
        if (target.dataset && target.dataset.out) return dragWire(e, target.dataset.out, null);
        if (target.classList && target.classList.contains("in")) {
            const dst = node(target.dataset.id), port = Number(target.dataset.port);
            const src = dst && dst.inputs[port];
            return dragWire(e, src, { dst: dst.id, port });
        }
        const box = target.closest ? target.closest(".cp-node") : null;
        if (box) return dragNodes(e, box.dataset.id);
        // Empty graph (Sebastian 2026-11-30, every Node Graph panel alike): a drag pans, Shift + drag draws a box.
        if (e.shiftKey) return marquee(e);
        return panGraph(e, { click: true });
    });
    graph.addEventListener("dblclick", (e) => {
        if (!e.target.closest) return;
        const note = e.target.closest(".cp-sticky");
        if (note) { select([note.dataset.id]); editNote(note.dataset.id); return; }
        const head = e.target.closest(".cp-bdhead");
        if (head) { select([head.dataset.bd]); renameNode(head.dataset.bd); return; }
        const box = e.target.closest(".cp-node");
        if (!box) return;
        const n = node(box.dataset.id);
        if (n && n.type === "group") { openGroup(n.id); return; }
        select([box.dataset.id]); if (o.showProps) o.showProps();
    });
    /** ``click``: a press on empty graph let go without a move empties the selection. */
    function panGraph(e, { click = false } = {}) {
        e.preventDefault(); graph.setPointerCapture(e.pointerId);
        const sx = e.clientX, sy = e.clientY, ox = st.graph.x, oy = st.graph.y;
        let moved = false;
        graph.onpointermove = (ev) => {
            if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) <= 3) return;
            moved = true;
            st.graph.x = ox + ev.clientX - sx; st.graph.y = oy + ev.clientY - sy; placeWorld();
        };
        graph.onpointerup = () => {
            graph.onpointermove = null; graph.onpointerup = null;
            if (click && !moved) select([]);
        };
    }
    function dragNodes(e, id, { dup = false } = {}) {
        e.preventDefault(); graph.setPointerCapture(e.pointerId);
        // (A gesture before this one left its handlers: a marquee's let-go once emptied the selection here.)
        graph.onpointermove = null; graph.onpointerup = null;
        // Ctrl (Cmd) + drag carries every node upstream of the pressed one along, Shift + drag every node downstream
        // (chainOf). A click with Shift or Ctrl and no drag still adds the node to the selection or takes it out.
        const chain = dup ? null : (e.ctrlKey || e.metaKey) ? "up" : e.shiftKey ? "down" : null;
        const toggles = !dup && (e.shiftKey || e.ctrlKey);
        if (!chain) {
            if (!st.sel.includes(id)) select([id]);
            else { st.sel = [...st.sel.filter((x) => x !== id), id]; refresh(["props", "layers"]); }
        }
        const [sx, sy] = gxy(e);
        // What moves: the selection (with a chain drag the pressed node, and the selection when it is in it).
        // A backdrop carries what lies on it (and a backdrop on it what lies on that).
        const base = !chain ? st.sel : st.sel.includes(id) ? st.sel : [id];
        const moving = new Set(base.filter((sid) => node(sid)));
        if (chain) for (const x of C.chainOf(gc(), [...moving].filter((sid) => !G.GRAPH_ONLY.has(node(sid).type)), chain)) moving.add(x);
        for (const sid of [...moving]) if (node(sid).type === "backdrop") for (const x of C.backdropHolds(gc(), sid)) moving.add(x);
        let start = new Map([...moving].map((sid) => [sid, [node(sid).x, node(sid).y]]));
        let moved = false;
        let [px0, py0] = start.get(id);
        graph.onpointermove = (ev) => {
            const [x, y] = gxy(ev);
            if (!moved && Math.hypot(x - sx, y - sy) < 3) return;
            if (!moved) {
                st.hist.push(st.comp); moved = true;
                // Alt + drag: the copies are made at the first move and are what is dragged; the originals stay.
                const frag = dup ? C.copyNodes(gc(), [...moving]) : null;
                const k = frag ? frag.nodes.findIndex((n) => n.id === id) : -1;
                if (k >= 0) {
                    const made = C.pasteNodes(gc(), frag);
                    id = made[k].id;
                    st.sel = made.map((n) => n.id); st.batch.clear(); syncBatches();
                    start = new Map(made.map((n) => [n.id, [n.x, n.y]]));
                    [px0, py0] = start.get(id);
                    dupMade = true;
                }
            }
            // Snapping: the pressed node lands on the grid and the others keep their places to it. Shift: freely
            // (pressed after the drag began: a Shift held at the press is the downstream drag, which snaps).
            let dx = x - sx, dy = y - sy;
            if (st.grid.snap && !(ev.shiftKey && chain !== "down")) { dx = C.snapTo(px0 + dx) - px0; dy = C.snapTo(py0 + dy) - py0; }
            for (const [sid, [x0, y0]] of start) { const n = node(sid); if (n) { n.x = Math.round(x0 + dx); n.y = Math.round(y0 + dy); } }
            // One free node over a wire: the wire lights up, and letting go puts the node into it (Nuke's way).
            const me = start.size === 1 ? node(id) : null;
            const sz = me ? C.nodeSize(me) : null;
            hotWire = me && !G.GRAPH_ONLY.has(me.type) ? C.wireUnder(gc(), id, me.x + sz[0] / 2, me.y + sz[1] / 2, Math.max(8, 12 / st.graph.s)) : null;
            st.wireHot = hotWire ? `${hotWire.src}>${hotWire.dst}:${hotWire.port}` : null;
            renderGraph();
        };
        let hotWire = null, dupMade = false;
        graph.onpointerup = () => {
            graph.onpointermove = null; graph.onpointerup = null;
            st.wireHot = null;
            if (!moved && chain) {
                if (toggles) { st.sel = st.sel.includes(id) ? st.sel.filter((x) => x !== id) : [...st.sel, id]; syncBatches(); refresh(["graph", "props", "layers"]); }
                else select([id]);   // Cmd + click: a plain click
                return;
            }
            if (moved && hotWire && C.spliceNode(gc(), id, hotWire)) { st.dirty = true; refresh(); return; }
            if (dupMade) { st.dirty = true; refresh(); if (o.onSelect) o.onSelect(primary()); return; }
            if (moved) { st.dirty = true; renderBar(); renderGraph(); }
        };
    }
    /** A node's first free input, the mask aside (-1: none). Where a wire dropped on the node's body goes. */
    function freePort(n) {
        const ins = C.inputsOf(n);
        for (let i = 0; i < ins.length; i++) if (ins[i] !== "mask" && !n.inputs[i]) return i;
        return -1;
    }
    function dragWire(e, srcId, from) {
        e.preventDefault(); graph.setPointerCapture(e.pointerId);
        const src = srcId ? node(srcId) : null;
        const ghost = svgEl(doc, "path", { fill: "none", stroke: "#ffcf3a", "stroke-width": 1.6, "stroke-dasharray": "5 3" });
        wires.append(ghost);
        const fixed = from ? C.inXY(node(from.dst), from.port) : null;
        const draw_ = (x, y) => {
            if (from && !src) ghost.setAttribute("d", wirePath(x, y, fixed[0], fixed[1]));
            else ghost.setAttribute("d", wirePath(...C.outXY(src), x, y));
        };
        const hitAt = (ev) => (graph.getRootNode().elementFromPoint ? graph.getRootNode() : doc).elementFromPoint(ev.clientX, ev.clientY);
        // The node a wire would land on when not on a port: lit up while the drag is over it.
        const bodyAt = (ev) => {
            const hit = hitAt(ev);
            const box = hit && hit.closest ? hit.closest(".cp-node") : null;
            const n = box ? node(box.dataset.id) : null;
            if (!n || (src && n.id === src.id)) return null;
            if (from && !src) return n.id === from.dst || n.type === "output" || n.type === "group_output" ? null : n;
            return freePort(n) >= 0 ? n : null;
        };
        let dropBox = null;
        const mark = (ev) => {
            const n = bodyAt(ev);
            const box = n ? world.querySelector(`.cp-node[data-id="${cssId(n.id)}"]`) : null;
            if (box !== dropBox) {
                if (dropBox) dropBox.classList.remove("cp-drop");
                dropBox = box;
                if (box) box.classList.add("cp-drop");
            }
        };
        draw_(...gxy(e));
        graph.onpointermove = (ev) => { draw_(...gxy(ev)); mark(ev); };
        graph.onpointerup = (ev) => {
            graph.onpointermove = null; graph.onpointerup = null;
            ghost.remove();
            if (dropBox) { dropBox.classList.remove("cp-drop"); dropBox = null; }
            const hit = hitAt(ev);
            const port = hit && hit.classList && hit.classList.contains("in") ? hit : null;
            const outHit = hit && hit.dataset && hit.dataset.out ? hit.dataset.out : null;
            const body = bodyAt(ev);
            if (from && !src) {
                // A drag off an input: a source's output port or its body alike.
                const s = outHit || (body ? body.id : null);
                if (s) { mutate(() => { if (!C.connect(gc(), from.dst, from.port, s)) toast("That would make a loop", "warn"); }); return; }
                renderGraph();
                return;
            }
            if (port && src) {
                const dst = port.dataset.id, p = Number(port.dataset.port);
                mutate(() => {
                    if (from) C.disconnect(gc(), from.dst, from.port);
                    if (!C.connect(gc(), dst, p, src.id)) toast("That would make a loop", "warn");
                });
            } else if (body && src) {
                const p = freePort(body);
                mutate(() => {
                    if (from) C.disconnect(gc(), from.dst, from.port);
                    if (!C.connect(gc(), body.id, p, src.id)) toast("That would make a loop", "warn");
                });
            } else if (from && src) mutate(() => C.disconnect(gc(), from.dst, from.port));
            else renderGraph();
        };
    }
    /** A held + drag: the selected nodes in one row (a drag across) or one column (a drag down), in the order they
     *  were picked, gliding there; the axis follows the drag and can change while it lasts. One undo step. */
    const LAYOUT_MS = 180;
    function layoutDrag(e, host = graph, gx = gxy) {
        e.preventDefault(); e.stopPropagation(); host.setPointerCapture(e.pointerId);
        syncBatches();
        const [sx, sy] = gx(e);
        const items = st.sel.map(node).filter(Boolean).map((n) => ({ id: n.id, x: n.x, y: n.y, batch: st.batch.get(n.id) }));
        const before = cloneV(st.comp);
        let axis = null, tween = null, moved = false;
        const step = () => {
            if (!tween) return;
            const t = Math.min(1, (performance.now() - tween.t0) / LAYOUT_MS), k = 1 - Math.pow(1 - t, 3);
            for (const it of tween.items) { const n = node(it.id); if (n) { n.x = Math.round(it.fx + (it.tx - it.fx) * k); n.y = Math.round(it.fy + (it.ty - it.fy) * k); } }
            renderGraph();
            if (t < 1) win().requestAnimationFrame(step); else tween = null;
        };
        host.onpointermove = (ev) => {
            const [x, y] = gx(ev);
            const a = C.layoutAxis(x - sx, y - sy);
            if (!a || a === axis) return;
            axis = a; moved = true;
            const to = new Map(C.layoutTargets(items, axis, { snap: st.grid.snap }).map((p) => [p.id, p]));
            const going = !tween;
            tween = { t0: performance.now(), items: items.map((it) => { const n = node(it.id); return { id: it.id, fx: n.x, fy: n.y, tx: to.get(it.id).x, ty: to.get(it.id).y }; }) };
            if (going) win().requestAnimationFrame(step);
        };
        host.onpointerup = () => {
            host.onpointermove = null; host.onpointerup = null;
            if (!moved) return;
            if (tween) { tween.t0 = -1e9; step(); }
            st.hist.push(before);
            st.dirty = true; renderBar(); renderGraph();
        };
    }
    /** Y held + drag: a red stroke; every wire it crosses is cut when let go. One undo step. */
    function cutDrag(e, host = graph, gx = gxy, wiresEl = wires) {
        e.preventDefault(); e.stopPropagation(); host.setPointerCapture(e.pointerId);
        let prev = gx(e);
        const pts = [prev], cut = new Map();
        const line = svgEl(doc, "polyline", { class: "cp-cutline", fill: "none" });
        wiresEl.append(line);
        const draw_ = () => {
            line.setAttribute("points", pts.map((p) => p.join(",")).join(" "));
            for (const p of wiresEl.querySelectorAll("path[data-wire]")) p.classList.toggle("cp-wire-cut", cut.has(p.dataset.wire));
        };
        host.onpointermove = (ev) => {
            const q = gx(ev);
            for (const w of C.wiresCrossed(gc(), prev, q)) cut.set(`${w.src}>${w.dst}:${w.port}`, w);
            pts.push(q); prev = q;
            draw_();
        };
        host.onpointerup = () => {
            host.onpointermove = null; host.onpointerup = null;
            line.remove();
            if (cut.size) mutate(() => { C.cutWires(gc(), [...cut.values()]); });
            else renderGraph();
        };
    }
    /** Shift + drag on empty graph: a box; what it touches is selected (Ctrl / Cmd as well: added to the selection).
     *  ``host`` / ``gx``: another view's element and its graph coordinates (imageViewer_compGraphView.js). */
    function marquee(e, host = graph, gx = gxy) {
        e.preventDefault(); e.stopPropagation(); host.setPointerCapture(e.pointerId);
        const r = host.getBoundingClientRect();
        const box = el(host.ownerDocument || doc, "div", "cp-marquee");
        const sx = e.clientX - r.left, sy = e.clientY - r.top;
        const [wx, wy] = gx(e);
        let moved = false;
        host.onpointermove = (ev) => {
            const x = ev.clientX - r.left, y = ev.clientY - r.top;
            if (!moved && Math.hypot(x - sx, y - sy) < 4) return;
            if (!moved) { host.append(box); moved = true; }
            Object.assign(box.style, { left: Math.min(x, sx) + "px", top: Math.min(y, sy) + "px", width: Math.abs(x - sx) + "px", height: Math.abs(y - sy) + "px" });
        };
        host.onpointerup = (ev) => {
            host.onpointermove = null; host.onpointerup = null;
            const add = ev.ctrlKey || ev.metaKey;
            if (!moved) { if (!add) select([]); return; }
            box.remove();
            const [ex, ey] = gx(ev);
            const ax = Math.min(wx, ex), ay = Math.min(wy, ey), bx = Math.max(wx, ex), by = Math.max(wy, ey);
            // A node touched by the box is in; a backdrop or a note only when the box holds all of it.
            const ids = gc().nodes.filter((n) => {
                const [w, h] = C.nodeSize(n);
                return G.GRAPH_ONLY.has(n.type) ? n.x >= ax && n.y >= ay && n.x + w <= bx && n.y + h <= by
                    : n.x + w > ax && n.x < bx && n.y + h > ay && n.y < by;
            }).map((n) => n.id);
            select(ids, { add });
        };
    }

    // ── menus (Motion's look) ────────────────────────────────────────────────
    let menuEl = null;
    // The graph a menu opens in: this one, or another view of the same network (graphMenus below).
    let menuGraph = graph;
    function closeMenus() { if (menuEl) { menuEl.remove(); menuEl = null; } }
    /** A menu dropped from a button: ``items`` = [[label, fn, enabled?, keys?] | null (a line)]. */
    function popMenu(anchor, items) {
        if (menuEl && menuEl._from === anchor) { closeMenus(); return null; }
        closeMenus();
        // The menu lies in the box its anchor is drawn in: the graph, the editor, or - for the
        // Parameters panel, which is outside the editor's root - the panel's .comp-slot.
        const box = anchor.closest(".cp-graph") || (root.contains(anchor) ? root : anchor.closest(".comp-slot") || anchor.parentElement) || root;
        if (!root.contains(box) && !box._cpPopClose) {
            box._cpPopClose = true;
            box.addEventListener("pointerdown", (e) => { if (menuEl && !e.composedPath().includes(menuEl)) closeMenus(); }, true);
        }
        const m = el(doc, "div", "mg-ctx cp-pop");
        m._from = anchor;
        for (const it of items) {
            if (!it) { m.append(el(doc, "hr")); continue; }
            const [label, fn, on = true, keys] = it;
            const d = el(doc, "div", on ? "" : "off", label);
            if (keys) d.append(el(doc, "span", "cp-k", keys));
            if (on) d.onclick = (ev) => { ev.stopPropagation(); closeMenus(); fn(); };
            m.append(d);
        }
        for (const t of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu"]) m.addEventListener(t, (ev) => ev.stopPropagation());
        const a = anchor.getBoundingClientRect(), r = box.getBoundingClientRect();
        m.style.left = Math.max(0, a.left - r.left) + "px"; m.style.top = (a.bottom - r.top + 2) + "px";
        box.append(m);
        menuEl = m;
        const mr = m.getBoundingClientRect();
        if (mr.right > r.right) m.style.left = Math.max(0, r.width - mr.width - 4) + "px";
        if (mr.bottom > r.bottom) { m.style.maxHeight = Math.max(80, r.bottom - mr.top - 4) + "px"; m.style.overflowY = "auto"; }
        return m;
    }
    root.addEventListener("pointerdown", (e) => { if (menuEl && !e.composedPath().includes(menuEl)) closeMenus(); }, true);
    function addNodeAt(type, at) {
        // Nothing selected: the new node goes where the pointer is on the graph, else a free spot.
        if (!at && !primary() && st.gmouse) at = st.gmouse;
        if ((type === "group_input" || type === "group_output") && !st.scope.length) { toast("Inputs and outputs belong inside a group", "warn"); return; }
        if (type === "group_output" && gc().nodes.some((x) => x.type === "group_output")) { toast("A group has one output", "warn"); return; }
        if (type === "backdrop" && !at && st.sel.some((id) => node(id))) {
            mutate(() => { const b = C.addNode(gc(), C.backdropAround(gc(), st.sel.filter((id) => node(id)))); st.sel = [b.id]; });
            return;
        }
        mutate(() => {
            const after = G.GRAPH_ONLY.has(type) ? null : primary();
            const extra = at ? { x: Math.round(at[0] - C.NODE_W / 2), y: Math.round(at[1] - C.NODE_H / 2) } : {};
            if (type === "group_input") extra.index = 1e6;   // the last port (the ports are renumbered after)
            const afterId = at || (after && G.GRAPH_ONLY.has(after.type)) ? null : after && after.id;
            const starter = type === "render3d" && afterId ? C.insertRender3dStarter(gc(), afterId) : null;
            const n = starter ? starter.render : C.insertNode(gc(), type, afterId, extra);
            if (st.grid.snap) for (const m of starter ? [starter.card, starter.camera, starter.render] : [n]) { m.x = C.snapTo(m.x); m.y = C.snapTo(m.y); }
            st.sel = [n.id];
        });
    }
    // A Mac turns Ctrl + click into a right-click: Ctrl + left drag on a node is the upstream drag there, no menu.
    graph.addEventListener("contextmenu", (e) => { if (e.button === 0 && e.ctrlKey) { e.preventDefault(); return; } graphContextMenu(e, gxy, graph); });
    /** The graph's right-click menu, for this graph or another view of it (its own gxy and element). */
    function graphContextMenu(e, gx, host) {
        e.preventDefault();
        const box = e.target.closest ? e.target.closest(".cp-node") : null;
        const at = gx(e);
        const r = host.getBoundingClientRect();
        const where = { left: e.clientX - r.left, top: e.clientY - r.top };
        const other = e.target.closest ? e.target.closest(".cp-sticky, .cp-backdrop") : null;
        const id = box ? box.dataset.id : other ? other.dataset.id : null;
        if (id && node(id)) {
            if (!st.sel.includes(id)) select([id]);
            const n = node(id), several = st.sel.filter((x) => node(x)).length > 1;
            const acts = [];
            if (!G.GRAPH_ONLY.has(n.type) && n.type !== "dot" && n.type !== "group_input") acts.push(["View this node (1)", () => setView(id)]);
            if (n.type === "group") acts.push(["Open the group (Ctrl+Enter)", () => openGroup(id)], ["Take the group apart (Ctrl+Shift+G)", ungroupSel], ["Save as a tool…", () => saveTool(node(id))]);
            if (several || !G.GRAPH_ONLY.has(n.type)) acts.push(["Group the selection (Ctrl+G)", groupSel], ["Backdrop round the selection (Shift+B)", () => addNodeAt("backdrop")]);
            acts.push(["Colour…", () => tileMenu(where)]);
            if (!G.GRAPH_ONLY.has(n.type) && !["dot", "group_input", "group_output", "output"].includes(n.type)) acts.push([n.disable ? "Enable (D)" : "Disable (D)", () => toggleDisable()]);
            if (n.type === "sticky") acts.push(["Write…", () => editNote(id)]);
            else acts.push(["Rename…", () => renameNode(id)]);
            if (!["output", "group_input", "group_output"].includes(n.type) || several) acts.push(["Duplicate (Ctrl+D)", duplicateSel], ["Copy (Ctrl+C)", copySel], ["Cut (Ctrl+X)", cutSel]);
            acts.push(["Delete (Del)", () => removeSel()]);
            tabMenu(where, { actions: acts });
        } else {
            const acts = [["Frame all (F)", frameAll]];
            if (clipboard.frag) acts.push(["Paste here (Ctrl+V)", () => pasteClip({ at })], ["Paste with its inputs (Ctrl+Shift+V)", () => pasteClip({ at, outer: true })]);
            if (st.scope.length) acts.unshift(["Up one level (Ctrl+Backspace)", upLevel]);
            tabMenu(where, { place: at, actions: acts });
        }
    }
    /** Shows node ``id`` of the graph on screen in the picture. */
    function setView(id) { setViewFlat(fid(id)); }
    /** Shows the node of that flat id (null: the Output). */
    function setViewFlat(id) { st.view = !id || id === st.comp.output ? null : id; refresh(["graph", "stage"]); }
    function swapInputs() {
        const nodes = st.sel.map(node).filter((n) => n?.inputs?.length >= 2 && n.inputs[0] !== n.inputs[1]);
        if (!nodes.length) return;
        mutate(() => {
            for (const { inputs } of nodes) [inputs[0], inputs[1]] = [inputs[1], inputs[0]];
        });
    }
    function toggleDisable() { const ids = st.sel.filter((id) => node(id) && !["output", "dot", "backdrop", "sticky", "group_input", "group_output"].includes(node(id).type)); if (ids.length) mutate(() => { const off = !ids.every((id) => node(id).disable); for (const id of ids) { if (off) node(id).disable = true; else delete node(id).disable; } }); }
    // ── copies: Ctrl+D, Ctrl+C / Ctrl+X / Ctrl+V, Alt + drag ──
    /** The selection to copy: a backdrop takes what lies on it along. */
    function copyIds() {
        const ids = new Set(st.sel.filter((id) => node(id)));
        for (const id of [...ids]) if (node(id).type === "backdrop") for (const x of C.backdropHolds(gc(), id)) ids.add(x);
        return [...ids];
    }
    function putCopies(frag, opts) {
        let made = [];
        mutate(() => { made = C.pasteNodes(gc(), frag, opts); st.sel = made.map((n) => n.id); st.batch.clear(); syncBatches(); });
        if (made.length && o.onSelect) o.onSelect(primary());
        return made;
    }
    function duplicateSel() {
        const frag = C.copyNodes(gc(), copyIds());
        if (!frag) { toast("Select the nodes to duplicate (an Output is not copied)", "warn"); return; }
        putCopies(frag, { dx: C.GRID * 2, dy: C.GRID * 2 });
    }
    function copySel() {
        const frag = C.copyNodes(gc(), copyIds());
        if (!frag) { toast("Select the nodes to copy (an Output is not copied)", "warn"); return false; }
        clipboard.frag = frag; clipboard.n = 0;
        toast(`${frag.nodes.length} node${frag.nodes.length === 1 ? "" : "s"} copied`);
        return true;
    }
    function cutSel() { if (copySel()) removeSel(); }
    /** Paste: under the pointer while it is over the graph (`at`), else a step off where they were copied. */
    function pasteClip({ outer = false, at = null } = {}) {
        if (!clipboard.frag) { toast("Nothing copied yet", "warn"); return; }
        const where = at || (st.gmouse ? st.gmouse : null);
        clipboard.n++;
        const step = C.GRID * 2 * clipboard.n;
        putCopies(clipboard.frag, where ? { at: where, outer } : { dx: step, dy: step, outer });
    }
    graph.addEventListener("pointermove", (e) => { st.gmouse = gxy(e); });
    graph.addEventListener("pointerleave", () => { st.gmouse = null; });
    function removeSel() { const ids = st.sel.filter((id) => node(id)); if (ids.length) mutate(() => { C.removeNodes(gc(), ids); st.sel = []; fixSel(); }); }
    function renameNode(id) {
        const bd = world.querySelector(`.cp-backdrop[data-id="${cssId(id)}"]`);
        const box = bd ? bd.querySelector(".cp-bdhead") : world.querySelector(`.cp-node[data-id="${cssId(id)}"]`);
        if (!box) return;
        const i = el(doc, "input", "mg-rename"); i.value = node(id).name || node(id).id;
        Object.assign(i.style, { position: "absolute", inset: "2px", width: "auto", zIndex: 5, background: "#0f0f12", color: "#fff", border: "1px solid #ff6a1a" });
        box.append(i); i.focus(); i.select();
        let done = false;
        const fin = (keep) => { if (done) return; done = true; const v = i.value.trim(); if (keep && v && v !== (node(id).name || node(id).id)) mutate(() => { node(id).name = v; }); else renderGraph(); };
        i.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") fin(true); if (e.key === "Escape") fin(false); };
        i.onblur = () => fin(true);
        i.onpointerdown = (e) => e.stopPropagation();
    }
    /** The node menu (Tab, the Add button, a right-click on the graph): a field to type into on top - a node's
     *  name, its category or its id finds it - and below it the actions given, then every node by category. The
     *  list scrolls (the graph's wheel zooms everywhere else) and is as tall as the room below it in the graph.
     *  ``at``: where it opens in the graph ({left, top}); ``place``: where a new node goes in the graph's own
     *  coordinates (null: under the selected node, or at the pointer with none selected); ``actions``: [[label, fn]] shown first. */
    /** The keys overlay (? or the bar's ? button): the node hotkeys - a click drops that node - and the graph's keys. */
    function keysOverlay(hostEl = menuGraph) {
        if (menuEl && menuEl.classList.contains("cp-keys") && menuEl.parentNode === hostEl) { closeMenus(); return null; }
        closeMenus();
        const m = el(doc, "div", "cp-keys");
        for (const t of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu"]) m.addEventListener(t, (ev) => ev.stopPropagation());
        m.addEventListener("wheel", (ev) => ev.stopPropagation(), { passive: true });
        const x = el(doc, "span", "cp-kx", "×"); x.title = "Close (Esc or ?)";
        x.onclick = () => { closeMenus(); hostEl.focus({ preventScroll: true }); };
        const nodes = el(doc, "div"), other = el(doc, "div");
        nodes.append(el(doc, "h4", "", "Drop a node"));
        for (const r of HK.NODE_KEYS) {
            if (!C.NODE_TYPES[r.type]) continue;
            const row = el(doc, "div", "cp-krow node");
            row.dataset.type = r.type;
            row.title = "Wired in under the selected node, or at the pointer when nothing is selected";
            row.append(el(doc, "kbd", "", HK.keyLabel(r)), el(doc, "span", "", C.NODE_TYPES[r.type].label));
            row.onclick = () => { closeMenus(); hostEl.focus({ preventScroll: true }); addNodeAt(r.type); };
            nodes.append(row);
        }
        other.append(el(doc, "h4", "", "Graph"));
        for (const [k, what] of HK.GRAPH_KEYS) {
            const row = el(doc, "div", "cp-krow");
            row.append(el(doc, "kbd", "", k), el(doc, "span", "", what));
            other.append(row);
        }
        m.append(x, nodes, other);
        hostEl.append(m); menuEl = m;
        return m;
    }
    function tabMenu(at, { place = null, actions = [] } = {}) {
        closeMenus();
        const host = menuGraph;
        const m = el(doc, "div", "cp-tabmenu");
        const inp = el(doc, "input"); inp.placeholder = "Type to find a node…"; inp.spellcheck = false;
        const list = el(doc, "div", "cp-tmlist");
        m.append(inp, list);
        for (const t of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu"]) m.addEventListener(t, (ev) => ev.stopPropagation());
        m.addEventListener("wheel", (ev) => ev.stopPropagation(), { passive: true });
        let on = 0;
        const words = (t) => [C.NODE_TYPES[t].label, C.NODE_TYPES[t].cat || "", t].join(" ").toLowerCase();
        const rows = () => {
            const q = inp.value.trim().toLowerCase();
            const out = [];
            const acts = actions.filter((a) => a && (!q || a[0].toLowerCase().includes(q)));
            for (const a of acts) out.push({ label: a[0], run: a[1], act: true });
            const types = C.TYPE_ORDER.filter((t) => (st.scope.length || (t !== "group_input" && t !== "group_output")) && (!q || q.split(/\s+/).every((w) => words(t).includes(w))));
            const tools = (st.tools || []).filter((x) => !q || (x.name + " tool " + (x.note || "")).toLowerCase().includes(q));
            if (q) {
                // Names that begin with what is typed first.
                const starts = (t) => (C.NODE_TYPES[t].label.toLowerCase().startsWith(q) ? 0 : 1);
                types.sort((a, b) => starts(a) - starts(b));
                for (const t of types) out.push({ label: C.NODE_TYPES[t].label, sub: C.NODE_TYPES[t].cat, type: t });
                for (const x of tools) out.push({ label: x.name, sub: "Tool", tool: x.name });
            } else {
                const cats = [];
                for (const t of types) { const c = C.NODE_TYPES[t].cat || "Other"; if (!cats.includes(c)) cats.push(c); }
                for (const c of cats) {
                    out.push({ head: c });
                    for (const t of types) if ((C.NODE_TYPES[t].cat || "Other") === c) out.push({ label: C.NODE_TYPES[t].label, type: t });
                }
                if (tools.length) { out.push({ head: "Tools" }); for (const x of tools) out.push({ label: x.name, sub: x.note || "", tool: x.name }); }
            }
            return out;
        };
        const pickable = (r) => r && !r.head;
        const choose = (r) => {
            closeMenus(); host.focus({ preventScroll: true });
            if (!r) return;
            if (r.run) r.run(); else if (r.tool) insertToolNamed(r.tool, place); else addNodeAt(r.type, place);
        };
        const draw_ = () => {
            const rs = rows();
            const ids = rs.map((r, i) => (pickable(r) ? i : -1)).filter((i) => i >= 0);
            if (!ids.includes(on)) on = ids.length ? ids[0] : -1;
            list.replaceChildren();
            rs.forEach((r, i) => {
                if (r.head) { list.append(el(doc, "div", "cp-tmhead", r.head)); return; }
                const d = el(doc, "div", "cp-tmrow" + (i === on ? " on" : "") + (r.act ? " act" : ""), r.label);
                if (r.sub) d.append(el(doc, "span", "cp-tmsub", r.sub));
                if (r.type && HK.keyForType(r.type)) d.append(el(doc, "span", "cp-tmkey", HK.keyForType(r.type)));
                d.dataset.i = i;
                if (r.type) d.dataset.type = r.type;
                if (r.tool) {
                    d.dataset.tool = r.tool;
                    // × takes the tool out of the library: the first click arms it, the second deletes.
                    const x = el(doc, "span", "cp-tmdel", "×"); x.title = "Delete this tool from the library";
                    x.onclick = async (ev) => {
                        ev.stopPropagation();
                        if (!x.classList.contains("armed")) { x.classList.add("armed"); x.textContent = "delete?"; return; }
                        try { await o.tools("delete", { name: r.tool }); } catch (err) { toast("Not deleted: " + (err.message || err), "error"); }
                        await loadTools(); draw_();
                    };
                    d.append(x);
                }
                d.onclick = () => choose(r);
                d.onpointermove = () => { if (on !== i) { on = i; for (const x of list.querySelectorAll(".on")) x.classList.remove("on"); d.classList.add("on"); } };
                list.append(d);
            });
            if (!ids.length) list.append(el(doc, "div", "cp-tmnone", "No node by that name"));
            m._rows = rs;
        };
        const step = (dir) => {
            const rs = m._rows || [];
            let i = on;
            do { i += dir; } while (i >= 0 && i < rs.length && !pickable(rs[i]));
            if (i >= 0 && i < rs.length) on = i;
            draw_();
            const d = list.querySelector(".on");
            if (d) d.scrollIntoView({ block: "nearest" });
        };
        inp.oninput = () => { on = -1; draw_(); list.scrollTop = 0; };
        inp.onkeydown = (e) => {
            e.stopPropagation();
            if (e.key === "ArrowDown") { step(1); e.preventDefault(); }
            else if (e.key === "ArrowUp") { step(-1); e.preventDefault(); }
            else if (e.key === "PageDown" || e.key === "PageUp") { for (let k = 0; k < 8; k++) step(e.key === "PageDown" ? 1 : -1); e.preventDefault(); }
            else if (e.key === "Enter") { e.preventDefault(); choose((m._rows || [])[on]); }
            else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); closeMenus(); host.focus({ preventScroll: true }); }
        };
        const W = host.clientWidth, H = host.clientHeight;
        let left = at ? at.left : Math.max(4, W / 2 - 100), top = at ? at.top : 30;
        left = Math.max(4, Math.min(left, W - 214));
        // Room below; when there is little of it, the menu opens higher up.
        const want = 360;
        if (H - top - 8 < Math.min(want, H * 0.6)) top = Math.max(4, H - 8 - Math.min(want, H - 12));
        m.style.left = left + "px"; m.style.top = top + "px";
        list.style.maxHeight = Math.max(80, H - top - 8 - 30) + "px";
        host.append(m); menuEl = m;
        draw_(); inp.focus({ preventScroll: true });
        if (o.tools) loadTools().then(() => { if (menuEl === m) draw_(); });
        return m;
    }

    // ── keys (graph, layers, properties and the picture) ─────────────────────
    function keyDown(e, part = e.currentTarget) {
        if (e._cpDone) return true;
        const t = e.target;
        if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return false;
        const k = e.key, ctrl = e.ctrlKey || e.metaKey;
        let used = true;
        if (st.pick && k === "Escape") { st.pick = null; renderOverlay(); renderProps(); }
        else if (k === "Escape" && menuEl && menuEl.classList.contains("cp-keys")) closeMenus();
        else if (k === "Escape" && WUI.escape(wctx())) { /* stopped placing a point / drawing lines */ }
        else if (!ctrl && (part === root || part === props) && paintTool.key(e)) { /* the Paint tool's */ }
        else if (part === root && viewTools.key(e)) { /* the viewer tools' */ }
        else if (part === root && e.altKey && !ctrl && e.code === "KeyW") setRegion(!st.region.on);
        // Shift+G over the picture: the viewer's framing mask (over the graph it is the grid's).
        else if (part === root && e.shiftKey && !ctrl && !e.altKey && k.toLowerCase() === "g" && o.frameMaskToggle) o.frameMaskToggle();
        else if (k === "2" && primary()) viewTools.setB(fid(primary().id));
        else if (ctrl && k.toLowerCase() === "z") { if (e.shiftKey) redo(); else undo(); }
        else if (ctrl && k.toLowerCase() === "y") redo();
        else if (ctrl && e.shiftKey && k.toLowerCase() === "s") saveAs();
        else if (ctrl && k.toLowerCase() === "s") save();
        else if (ctrl && k.toLowerCase() === "o" && o.open) o.open();
        else if (!ctrl && !e.altKey && (k.toLowerCase() === "a" || k.toLowerCase() === "y") && part === graph) hold(k.toLowerCase(), e.code);
        else if (ctrl && !e.altKey && k.toLowerCase() === "d" && part === graph) duplicateSel();
        else if (ctrl && !e.altKey && !e.shiftKey && k.toLowerCase() === "c" && part === graph) copySel();
        else if (ctrl && !e.altKey && !e.shiftKey && k.toLowerCase() === "x" && part === graph) cutSel();
        else if (ctrl && !e.altKey && k.toLowerCase() === "v" && part === graph) pasteClip({ outer: e.shiftKey });
        else if (ctrl && k.toLowerCase() === "g" && part === graph) { if (e.shiftKey) ungroupSel(); else groupSel(); }
        else if (ctrl && k === "Enter" && part === graph && primary() && primary().type === "group") openGroup(primary().id);
        else if (ctrl && k === "Backspace" && part === graph && st.scope.length) upLevel();
        else if (!ctrl && !e.altKey && k === "." && part === graph) addNodeAt("dot");
        else if (!ctrl && !e.altKey && e.shiftKey && k.toLowerCase() === "x" && part === graph) { if (!e.repeat) swapInputs(); }
        else if (!ctrl && !e.altKey && e.shiftKey && k.toLowerCase() === "b" && part === graph) addNodeAt("backdrop");
        else if (!ctrl && !e.altKey && e.shiftKey && k.toLowerCase() === "g" && part === graph) setGrid({ show: !st.grid.show });
        else if (!ctrl && k === "?" && part === graph) keysOverlay(graph);
        else if (!ctrl && k.toLowerCase() === "s" && part === graph) setGrid({ snap: !st.grid.snap });
        else if (k === "Tab" && part === graph) tabMenu();
        else if (part === layers && ltKey(e)) { /* the Layers timeline's own keys */ }
        else if ((k === "Delete" || k === "Backspace") && part !== root) removeSel();
        else if (k.toLowerCase() === "d" && !ctrl && part === graph) toggleDisable();
        else if (k === "1" && primary()) setView(primary().id);
        // W / E / R / F over the 3D room are its own (imageViewer_comp3dRoom.js): the gizmo's tools and framing, not the red channel or Fit.
        else if (!ctrl && !e.altKey && k.length === 1 && "werf".includes(k.toLowerCase()) && roomHovered() && o.room3dKey && o.room3dKey(k.toLowerCase())) { /* the room's */ }
        else if (part === graph && HK.nodeTypeForKey(e, C.NODE_TYPES)) addNodeAt(HK.nodeTypeForKey(e, C.NODE_TYPES));
        else if (k.toLowerCase() === "f" && part === graph) frameAll();
        else if (k.toLowerCase() === "f" && part === root) { st.zoom.fit = true; layoutCanvas(); }
        else if (!ctrl && !e.altKey && part === root && "rgba".includes(k.toLowerCase()) && k.length === 1) setChannel(st.channel === k.toLowerCase() ? "rgb" : k.toLowerCase());
        else if (k === " " && o.transport) o.transport.toggle();
        else if (k === "ArrowLeft" && o.transport) o.transport.step(-1);
        else if (k === "ArrowRight" && o.transport) o.transport.step(1);
        else used = false;
        if (used) { e.preventDefault(); e.stopPropagation(); e._cpDone = true; }
        return used;
    }
    for (const part of [graph, layers, props, root]) part.addEventListener("keydown", keyDown);
    // A and Y are momentary: on while the key is down, off at its keyup. The keyup is listened for on the WINDOW the
    // graph is in now (popped out it is another one), in the capture phase, so it is seen wherever the focus went
    // meanwhile and before anything else can stop it. The key is matched by its letter AND by the physical key it
    // went down on (`code`: a QWERTZ keyboard's Y is KeyZ), so a Shift or a layout switch while held cannot strand
    // it. Losing the window (Alt+Tab, a dialog) or the page being hidden lets go too: no keyup comes then.
    let heldWin = null;
    function letGo(e) {
        if (!st.held) return unhook();
        if (e && e.type === "keyup") {
            const key = (e.key || "").toLowerCase();
            if (key !== st.held && !(st.heldCode && e.code === st.heldCode)) return;
        }
        st.held = null; st.heldCode = "";
        unhook();
    }
    const onHidden = () => { const d = heldWin && heldWin.document; if (d && d.visibilityState === "hidden") letGo(); };
    function unhook() {
        if (!heldWin) return;
        heldWin.removeEventListener("keyup", letGo, true);
        heldWin.removeEventListener("blur", letGo);
        heldWin.document.removeEventListener("visibilitychange", onHidden);
        heldWin = null;
    }
    function hold(key, code) {
        st.held = key; st.heldCode = code || "";
        const w = win();
        if (heldWin === w) return;
        unhook();
        heldWin = w;
        w.addEventListener("keyup", letGo, true);
        w.addEventListener("blur", letGo);
        w.document.addEventListener("visibilitychange", onHidden);
    }
    // The root's own keyup as well: it comes first when the focus is in it (and a window listener is a step behind
    // when the graph has just been moved into another window).
    root.addEventListener("keyup", letGo, true);
    graph.addEventListener("blur", () => { if (!graph.onpointermove) letGo(); });

    // ── drops: History thumbnails / file-browser rows become Reads ───────────
    const DROP = "application/x-imageviewer-history";
    function wireDrop(target, place) {
        target.addEventListener("dragover", (e) => { if (Array.from(e.dataTransfer?.types || []).includes(DROP)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
        target.addEventListener("drop", (e) => {
            if (!Array.from(e.dataTransfer?.types || []).includes(DROP)) return;
            e.preventDefault(); e.stopPropagation();
            let payload = null;
            try { payload = JSON.parse(e.dataTransfer.getData(DROP)); } catch (_) { /* not ours */ }
            const items = payload && Array.isArray(payload.items) ? payload.items : [];
            // pathsOf may have to ask the server (an item with no path): a promise then.
            Promise.resolve(o.pathsOf ? o.pathsOf(items) : items.map((it) => it && it.path).filter(Boolean))
                .then((files) => { if (files && files.length) place(files, e); });
        });
    }
    /** Files dragged in from the desktop: copied in by the panel (`uploadFiles`), then placed like the rest. */
    function wireFileDrop(target, place) {
        const has = (e) => Array.from(e.dataTransfer?.types || []).includes("Files") && !Array.from(e.dataTransfer?.types || []).includes(DROP);
        target.addEventListener("dragover", (e) => { if (o.uploadFiles && has(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
        target.addEventListener("drop", (e) => {
            if (!o.uploadFiles || !has(e)) return;
            e.preventDefault(); e.stopPropagation();
            const list = Array.from(e.dataTransfer.files || []);
            if (!list.length) return;
            Promise.resolve(o.uploadFiles(list)).then((files) => { if (files && files.length) place(files, e); }).catch((err) => toast(String((err && err.message) || err), "warn"));
        });
    }
    const dropReads = (files, e) => mutate(() => {
        const [x, y] = gxy(e);
        const made = files.map((f, i) => C.addNode(gc(), C.makeNode(gc(), "read", { file: f, x: Math.round(x - C.NODE_W / 2 + i * 140), y: Math.round(y) })));
        st.sel = made.map((n) => n.id);
        // The first footage of a comp whose Output reads nothing is wired into it: there is a picture at once.
        const out = !st.scope.length && C.nodeById(st.comp, st.comp.output);
        if (out && !out.inputs[0] && !st.comp.nodes.some((n) => n.inputs && n.inputs.some(Boolean))) out.inputs[0] = made[0].id;
    });
    const dropLayers = (files) => mutate(() => { adoptLoose(); for (const f of files) st.sel = [C.addLayer(st.comp, C.makeNode(st.comp, "read", { file: f })).source.id]; });
    wireDrop(graph, dropReads); wireFileDrop(graph, dropReads);
    wireDrop(layers, dropLayers); wireFileDrop(layers, dropLayers);
    wireDrop(stage, dropLayers); wireFileDrop(stage, dropLayers);

    // ── properties (Motion's rows) ───────────────────────────────────────────
    const field = (label, input) => { const r = el(doc, "div", "mg-prop"); r.append(el(doc, "label", "", label), input); return r; };
    function numInput(value, step, onCommit, d = {}) {
        const i = el(doc, "input"); i.type = "number"; i.step = step || 0.01; i.value = value === null || value === undefined ? "" : r3(value);
        if (d.min !== undefined) i.min = d.min; if (d.max !== undefined) i.max = d.max;
        // A field taken out by the redraw its own change caused can report the change again on blur: once only.
        i.onchange = () => { if (i._sent === i.value) return; i._sent = i.value; const v = parseFloat(i.value); onCommit(Number.isFinite(v) ? v : null); };
        // Typed: shown at once (d.onLive), committed as one undo step at Enter / leaving the field.
        if (d.onLive) i.oninput = () => {
            const v = parseFloat(i.value);
            if (!Number.isFinite(v)) return;
            const lo = d.min !== undefined ? d.min : -Infinity, hi = d.max !== undefined ? d.max : Infinity;
            d.onLive(Math.min(hi, Math.max(lo, v)));
        };
        // Up / Down: a step (Shift x10, Ctrl / Alt x0.1), and the field keeps the focus after the redraw.
        i.addEventListener("keydown", (e) => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault(); e.stopPropagation();
            const k = e.shiftKey ? 10 : (e.ctrlKey || e.metaKey || e.altKey) ? 0.1 : 1;
            const v = (parseFloat(i.value) || 0) + (e.key === "ArrowUp" ? 1 : -1) * (parseFloat(step) || 0.01) * k;
            const lo = d.min !== undefined ? d.min : -Infinity, hi = d.max !== undefined ? d.max : Infinity;
            if (i.dataset.fk) st.refocus = i.dataset.fk;
            if (d.onStep) { d.onStep((e.key === "ArrowUp" ? 1 : -1) * (parseFloat(step) || 0.01) * k, lo, hi); return; }
            onCommit(Math.round(Math.min(hi, Math.max(lo, v)) * 1e6) / 1e6);
        });
        return i;
    }
    const withFk = (i, o2) => { i.title = o2.title; i.dataset.fk = o2.fk; return i; };
    /** A number's label dragged left / right changes it live (Shift x10, Ctrl / Alt x0.1); one undo step. */
    function scrubLabel(lab, inp, id, p, d) {
        lab.classList.add("cp-scrub");
        lab.title = `${lab.title} - drag left or right to change it (Shift faster, Ctrl finer)`;
        lab.onpointerdown = (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            const step = d.kind === "int" ? 0.25 : (d.step || 0.01);
            const n0 = tnode(id);
            const starts = targetsOf(n0).map((t) => [t.id, Number(C.paramAt(t, p, st.frame)) || 0]);
            let last = e.clientX, acc = 0, pushed = false;
            lab.setPointerCapture(e.pointerId);
            lab.onpointermove = (ev) => {
                const dx = ev.clientX - last;
                if (!pushed && Math.abs(ev.clientX - e.clientX) < 3) return;
                if (!pushed) { st.hist.push(st.comp); pushed = true; }
                last = ev.clientX;
                acc += dx * step * (ev.shiftKey ? 10 : (ev.ctrlKey || ev.metaKey || ev.altKey) ? 0.1 : 1);
                for (const [tid, v0] of starts) {
                    let v = v0 + acc;
                    if (d.min !== undefined) v = Math.max(d.min, v);
                    if (d.max !== undefined) v = Math.min(d.max, v);
                    v = d.kind === "int" ? Math.round(v) : Math.round(v * 1e4) / 1e4;
                    const t = tnode(tid);
                    if (!t) continue;
                    if (d.key) Mo.setProp(keyHost(), t, p, v, st.frame); else t[p] = v;
                    if (tid === id && !inp.classList.contains("cp-mixed")) inp.value = r3(v);
                }
                queueRender(); renderOverlay();
            };
            lab.onpointerup = () => {
                lab.onpointermove = null; lab.onpointerup = null;
                if (pushed) { st.dirty = true; refresh(["bar", "props", "stage", "graph"]); }
            };
        };
    }
    function paramRow(n, p, d) {
        const row = el(doc, "div", "mg-prop");
        const animated = d.key && Mo.isAnimated(n, p);
        const tg = targetsOf(n);
        const cur = C.paramAt(n, p, st.frame);
        const mixed = tg.some((t) => !sameVal(C.paramAt(t, p, st.frame), cur));
        if (mixed) { row.classList.add("cp-mixedrow"); row.title = `Differs across the ${tg.length} selected nodes: a change sets it on all of them`; }
        if (d.key) {
            const sw = el(doc, "span", "mg-sw" + (animated ? " on" : ""), "⏱");
            sw.title = animated ? "Animated: click to stop animating (keeps the value at the playhead)" : "Click to animate (a key at the playhead)";
            sw.onclick = () => mutate(() => {
                for (const t of tg) {
                    if (!!Mo.isAnimated(t, p) !== !!animated) continue;
                    if (!animated && (t[p] === undefined || t[p] === null)) t[p] = C.paramAt(t, p, st.frame) ?? (p === "center" || p === "position" || p === "focal_point" ? pointDefault(t, p) : d.def);
                    Mo.toggleAnimated(keyHost(), t, p, st.frame);
                }
            }, { structure: false });
            row.append(sw);
        } else row.append(el(doc, "span", "mg-sw", ""));
        const lab = el(doc, "label", "", d.label || p); lab.title = d.help ? `${p}: ${d.help}` : p;
        row.append(lab);
        const write = (v) => mutate(() => writeAll(n, p, d, () => v), { structure: false });
        const mix = (i) => { if (mixed) { i.value = ""; i.placeholder = "—"; i.classList.add("cp-mixed"); } return i; };
        if (d.kind === "num" || d.kind === "int") {
            const onStep = tg.length > 1 ? (dl, lo, hi) => mutate(() => writeAll(n, p, d, (old) => {
                const v = Math.round(Math.min(hi, Math.max(lo, (Number(old) || 0) + dl)) * 1e6) / 1e6;
                return d.kind === "int" ? Math.round(v) : v;
            }), { structure: false }) : undefined;
            const onLive = (v) => liveWrite(n, p, d, () => (d.kind === "int" ? Math.round(v) : v));
            const inp = mix(numInput(cur, d.kind === "int" ? 1 : d.step, (v) => { if (v !== null) write(d.kind === "int" ? Math.round(v) : v); }, Object.assign({}, d, { onStep, onLive })));
            inp.dataset.fk = `${n.id}:${p}`;
            scrubLabel(lab, inp, n.id, p, d);
            row.append(inp);
        }
        else if (d.kind === "vec2") {
            const mid = p === "center" || p === "position" || p === "focal_point";
            const base = cur || (mid ? midOf(n) : [0, 0]);
            const axisMixed = (a) => tg.some((t) => { const tv = C.paramAt(t, p, st.frame); return (tv ? tv[a] : null) !== (cur ? cur[a] : null); });
            for (let a = 0; a < 2; a++) {
                const i = withFk(numInput(cur ? cur[a] : null, d.step || 1, (v) => {
                    if (v === null && mid && !animated) { mutate(() => { for (const t of tg) if (!Mo.isAnimated(t, p)) delete t[p]; }, { structure: false }); return; }
                    if (v === null) return;
                    mutate(() => writeAll(n, p, d, (old) => { const nv = (old || base).slice(); nv[a] = v; return nv; }), { structure: false });
                }, { onLive: (v) => liveWrite(n, p, d, (old) => { const nv = (old || base).slice(); nv[a] = v; return nv; }) }), { title: n.type === "transform" ? (a ? "y (share of the comp's height, down)" : "x (share of the comp's width)") : a ? "y (pixels, down)" : "x (pixels)", fk: `${n.id}:${p}:${a}` });
                if (axisMixed(a)) { i.value = ""; i.placeholder = "—"; i.classList.add("cp-mixed"); }
                else if (!cur && mid && base) i.placeholder = String(Math.round(base[a] * 1e4) / 1e4);   // where an empty pivot / centre lies
                row.append(i);
            }
        } else if (d.kind === "vec3") {
            const base = cur || d.def || [0, 0, 0];
            const axisMixed = (a) => tg.some((t) => { const tv = C.paramAt(t, p, st.frame); return (tv ? tv[a] : null) !== (cur ? cur[a] : null); });
            for (let a = 0; a < 3; a++) {
                const i = withFk(numInput(cur ? cur[a] : null, d.step || 0.01, (v) => {
                    if (v === null) return;
                    mutate(() => writeAll(n, p, d, (old) => { const nv = (old || base).slice(); nv[a] = v; return nv; }), { structure: false });
                }, { onLive: (v) => liveWrite(n, p, d, (old) => { const nv = (old || base).slice(); nv[a] = v; return nv; }) }), { title: "xyz"[a], fk: `${n.id}:${p}:${a}` });
                if (axisMixed(a)) { i.value = ""; i.placeholder = "—"; i.classList.add("cp-mixed"); }
                i.classList.add("cp-vec3");
                row.append(i);
            }
        } else if (d.kind === "view") {
            const sel = el(doc, "select");
            const vs = C.viewsOf(st.comp);
            sel.append(new Option(`(the first${vs.length ? ": " + vs[0] : ""})`, ""));
            for (const v of vs) sel.append(new Option(v, v));
            const value = String(cur ?? "");
            if (value && !vs.includes(value)) sel.append(new Option(`${value} (not a view of this comp)`, value));
            sel.value = value;
            if (!vs.length) sel.title = "The comp has no views: set them in the bar's view menu";
            sel.onchange = () => write(sel.value);
            row.append(sel);
        } else if (d.kind === "color") {
            const c = cur || [0, 0, 0, 1];
            const pick = el(doc, "input"); pick.type = "color"; pick.value = toHex(c);
            pick.oninput = () => { const rgb = fromHex(pick.value, 1); liveWrite(n, p, d, (old) => [rgb[0], rgb[1], rgb[2], (old || c)[3]]); };
            pick.onchange = () => { const rgb = fromHex(pick.value, 1); mutate(() => writeAll(n, p, d, (old) => [rgb[0], rgb[1], rgb[2], (old || c)[3]]), { structure: false }); };
            const alpha = numInput(c[3], 0.01, (v) => { if (v !== null) mutate(() => writeAll(n, p, d, (old) => { const o2 = old || c; return [o2[0], o2[1], o2[2], Math.max(0, Math.min(1, v))]; }), { structure: false }); },
                { min: 0, max: 1, onLive: (v) => liveWrite(n, p, d, (old) => { const o2 = old || c; return [o2[0], o2[1], o2[2], v]; }) });
            if (tg.some((t) => (C.paramAt(t, p, st.frame) || c)[3] !== c[3])) { alpha.value = ""; alpha.placeholder = "—"; alpha.classList.add("cp-mixed"); }
            row.append(pick, alpha,
                btn("⌖", "Take the colour from the picture (what goes into this node)", () => startPick(n.id, p), st.pick && st.pick.node === n.id ? "on" : ""));
            pick.title = "Colour (shown in sRGB, kept linear)";
        } else if (d.kind === "ocio_cs" || d.kind === "ocio_display" || d.kind === "ocio_view") {
            const sel = el(doc, "select");
            const info = st.ocio && st.ocio.available ? st.ocio : null;
            const value = String(cur ?? d.def ?? "");
            const opt = (v, label) => sel.append(new Option(label, v));
            if (d.kind === "ocio_cs") {
                if (d.choices) for (const ch of d.choices) opt(ch, ch);
                else opt("", `(working${info ? ": " + info.working : ""})`);
                if (info) for (const c of info.colorspaces) opt(c.name, c.family ? `${c.family} / ${c.name}` : c.name);
            } else if (d.kind === "ocio_display") {
                opt("", `(default${info && info.default_display ? ": " + info.default_display : ""})`);
                if (info) for (const x of info.displays) opt(x.name, x.name);
            } else {
                const dn = C.paramAt(n, "display", st.frame) || (info && info.default_display) || "";
                const dd = info && info.displays.find((x) => x.name === dn);
                opt("", `(default${dd ? ": " + dd.default : ""})`);
                if (dd) for (const v of dd.views) opt(v, v);
            }
            if (![...sel.options].some((x) => x.value === value)) opt(value, `${value} (not in this config)`);
            sel.value = value;
            if (!info && d.kind !== "ocio_cs") sel.title = "No OpenColorIO on the server: the node passes its picture through";
            sel.onchange = () => write(sel.value);
            row.append(sel);
        } else if (d.kind === "enum") {
            const s = el(doc, "select");
            for (const ch of d.choices) s.append(new Option(String(ch), String(ch)));
            s.value = String(cur ?? d.def);
            if (mixed) { const o2 = new Option("— (differs)", "\u0000"); o2.disabled = true; s.prepend(o2); s.value = "\u0000"; }
            s.onchange = () => write(typeof d.def === "number" ? Number(s.value) : s.value);
            row.append(s);
        } else if (d.kind === "chan" || d.kind === "target" || d.kind === "layer") {
            row.append(channelSelect(n, p, d, String(cur ?? d.def), write));
        } else if (d.kind === "chanlist") {
            const i = el(doc, "input"); i.type = "text"; i.value = cur ?? d.def ?? ""; i.placeholder = "mask.a, depth.z";
            const fromIdx = d.from === "mask" ? C.maskIndex(n.type) : 0;
            const have = C.channelsAt(st.comp, fid(n.inputs[fromIdx]));
            i.title = `${d.help || ""}${have.length ? `\nComing in: ${have.join(", ")}` : "\nNothing but r g b a comes in"}`;
            i.onchange = () => write(i.value.trim());
            row.append(i);
        } else if (d.kind === "prompt") {
            const i = el(doc, "textarea", "cp-text"); i.rows = 2; i.value = mixed ? "" : (cur || ""); i.placeholder = mixed ? "— (differs)" : (d.help || "");
            i.onchange = () => write(i.value.trim());
            i.addEventListener("keydown", (e) => e.stopPropagation());
            row.append(i);
        } else if (d.kind === "lutfile") {
            const i = el(doc, "input"); i.type = "text"; i.value = mixed ? "" : (cur || ""); i.placeholder = mixed ? "— (differs)" : "a .cube, .3dl, .spi3d, .csp, .clf ...";
            i.onchange = () => write(i.value.trim());
            const b = btn("…", "Choose a LUT file", () => o.pickLut && o.pickLut((path) => write(path)));
            row.append(i, b);
        } else if (d.kind === "outfile" || d.kind === "text") {
            const i = el(doc, "input"); i.type = "text"; i.value = mixed ? "" : (cur || ""); i.spellcheck = false;
            i.placeholder = mixed ? "— (differs)" : d.kind === "outfile" ? "empty: beside the comp, or shot.####.exr" : (p === "timecode" ? "HH:MM:SS:FF" : "");
            i.onchange = () => write(i.value.trim());
            row.append(i);
            // Where a Write writes: the shared Save as dialog (folder + name), as every export.
            if (d.kind === "outfile" && o.pickOutFile) {
                const b = btn("…", "Choose the folder and name in the viewer's save dialog",
                    () => o.pickOutFile(mixed ? "" : (cur || ""), C.paramAt(n, "file_type", st.frame), (path) => write(path)));
                b.classList.add("cp-outfile");
                row.append(b);
            }
            // A Camera following a camera of the SceneFile wired into it: its cameras to pick from.
            if (p === "from_scene" && n.type === "camera3d" && o.loadScene) {
                const b = btn("▾", "A camera of the SceneFile wired into scene", () => {
                    const sf = n.inputs && n.inputs[0] ? node(fid(n.inputs[0])) || G.flatNode(st.comp, n.inputs[0]) : null;
                    if (!sf || sf.type !== "scenefile3d") { toast("Wire a SceneFile into this Camera's scene input first.", "warn"); return; }
                    o.loadScene(sf).then((got) => {
                        const cams = ((got && got.scene && got.scene.items) || []).filter((x) => x.kind === "camera");
                        if (!cams.length) { toast("That scene has no camera.", "warn"); return; }
                        popMenu(b, [["(none: the numbers here)", () => write("")], null].concat(cams.map((c) => [c.name || c.id, () => write(c.name || c.id)])));
                    }).catch((e) => toast("Cannot read the scene: " + (e.message || e), "warn"));
                });
                b.classList.add("cp-scenecam");
                row.append(b);
            }
        } else if (d.kind === "file") {
            const i = el(doc, "input"); i.type = "text"; i.value = mixed ? "" : (cur || ""); i.placeholder = mixed ? "— (differs)" : "a picture, a film, or shot.####.exr";
            i.onchange = () => write(i.value.trim());
            const open = btn("Open", "Open a file with the system's file dialog (on the ComfyUI machine); elsewhere the viewer's file browser", () => (o.openFile || o.pickFile) && (o.openFile || o.pickFile)((path) => write(path), mixed ? "" : (cur || "")));
            open.classList.add("cp-open");
            const b = btn("…", "Choose a file in the viewer's file browser", () => o.pickFile && o.pickFile((path) => write(path)));
            row.append(i, open, b);
            // A SceneFile can follow a scene open in a 3D tab, live.
            if (n.type === "scenefile3d" && o.sceneTabs) {
                const t = btn("3D tab", "Follow a scene open in a 3D tab (changes there show here at once)", () => {
                    const tabs = o.sceneTabs();
                    if (!tabs.length) { toast("No 3D tab is open.", "warn"); return; }
                    popMenu(t, tabs.map((x) => [x.label, () => write("tab:" + x.label)]));
                });
                t.classList.add("cp-scenetab");
                row.append(t);
            }
        }
        if (d.key) {
            const key = el(doc, "span", "mg-key", animated ? (Mo.keyAt(n, p, st.frame) ? "◆" : "◇") : "");
            key.title = "Key at the playhead (click to add or remove)";
            key.onclick = () => {
                if (!animated) return;
                const had = Mo.keyAt(n, p, st.frame);
                mutate(() => { for (const t of tg) { if (!Mo.isAnimated(t, p)) continue; if (had) { if (Mo.keyAt(t, p, st.frame)) Mo.removeKey(t, p, st.frame); } else Mo.setProp(keyHost(), t, p, C.paramAt(t, p, st.frame), st.frame); } }, { structure: false });
            };
            row.append(key);
        }
        if (C.exprable(n.type, p)) return exprWrap(n, p, d, row);
        return row;
    }
    // ── expressions and links: a number worked out from the frame, maths and other nodes' numbers ──
    const LETTERS = { vec2: ["x", "y"], color: ["r", "g", "b", "a"] };
    /** The row of a number that can take an expression, with its "=" and (open) the expression line under it. */
    function exprWrap(n, p, d, row) {
        const ex = n.expr ? n.expr[p] : undefined;
        const has = ex !== undefined && ex !== null && (Array.isArray(ex) ? ex.some((x) => typeof x === "string" && x.trim()) : String(ex).trim() !== "");
        const k = `${n.id}:${p}`;
        const eq = el(doc, "span", "mg-key cp-eqbtn" + (has || st.exprOpen === k ? " on" : ""), "=");
        eq.title = has ? "Worked out by an expression (the line below): click to fold it" : "Work this number out by an expression, or link it to another node's";
        eq.dataset.expr = k;
        eq.onclick = () => { st.exprOpen = st.exprOpen === k ? null : k; if (has) { st.exprFold = st.exprFold || new Set(); if (st.exprFold.has(k)) st.exprFold.delete(k); else st.exprFold.add(k); } renderProps(); };
        row.append(eq);
        if (has) { row.classList.add("cp-exprrow"); row.title = (row.title ? row.title + "\n" : "") + "Worked out by an expression: the number shown is its value at the playhead"; }
        const folded = has && st.exprFold && st.exprFold.has(k);
        if ((!has && st.exprOpen !== k) || folded) return row;
        const frag = doc.createDocumentFragment();
        frag.append(row, exprLine(n, p, d, ex));
        return frag;
    }
    function exprLine(n, p, d, ex) {
        const line = el(doc, "div", "cp-exprline");
        line.dataset.expr = `${n.id}:${p}`;
        const letters = LETTERS[d.kind] || [null];
        const parts = letters.map((_, i) => (letters.length === 1 ? (typeof ex === "string" ? ex : "") : Array.isArray(ex) && typeof ex[i] === "string" ? ex[i] : ""));
        /** The expression of component ``i`` (null: the whole number) set; "" takes it off. One undo step. */
        const put = (i, text) => mutate(() => {
            for (const t of targetsOf(n)) {
                const e2 = Object.assign({}, t.expr || {});
                if (letters.length === 1) { if (text) e2[p] = text; else delete e2[p]; }
                else {
                    const list = letters.map((_, j) => (Array.isArray(e2[p]) && typeof e2[p][j] === "string" ? e2[p][j] : null));
                    list[i] = text || null;
                    if (list.some(Boolean)) e2[p] = list; else delete e2[p];
                    // A vector worked out needs a value of its own to start from (a centre left to its default has none).
                    if (list.some(Boolean) && (t[p] === undefined || t[p] === null) && !Mo.isAnimated(t, p)) t[p] = C.paramAt(t, p, st.frame) ?? (p === "center" || p === "position" ? midOf(t) : d.def);
                }
                if (Object.keys(e2).length) t.expr = e2; else delete t.expr;
            }
        }, { structure: false });
        letters.forEach((letter, i) => {
            const box = el(doc, "div", "cp-xin");
            box.append(el(doc, "span", "", letter ? letter : "="));
            const inp = el(doc, "input"); inp.type = "text"; inp.spellcheck = false; inp.value = parts[i];
            inp.placeholder = i === 0 ? "e.g. frame * 2, sin(time) * 50, Blur1.size + 1" : "";
            inp.dataset.fk = `${n.id}:${p}:x${i}`;
            const check = () => { const err = inp.value.trim() ? E.checkExpr(inp.value) : null; inp.classList.toggle("bad", !!err); inp.title = err || "frame, time, fps, width, height, value (the number without it); + - * / % ^, comparisons, a ? b : c; sin cos … clamp lerp smoothstep random noise; another node's number: Node.param (.x .y / .r .g .b .a)"; return err; };
            check();
            inp.oninput = check;
            inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") inp.blur(); if (e.key === "Escape") { inp.value = parts[i]; inp.blur(); } };
            inp.onchange = () => { const v = inp.value.trim(); if (check()) { toast("The expression has a mistake: " + check(), "warn"); return; } if (v !== parts[i]) { st.refocus = null; put(i, v); } };
            box.append(inp);
            line.append(box);
        });
        // A link: another node's number, times a scale, plus an offset.
        const lk = el(doc, "div", "cp-xin cp-xlink");
        lk.append(el(doc, "span", "", "⇢"));
        const nodeSel = el(doc, "select"), parSel = el(doc, "select"), compSel = el(doc, "select");
        const scale = el(doc, "input"), off = el(doc, "input");
        scale.className = off.className = "cp-xnum"; scale.type = off.type = "number"; scale.step = off.step = "any";
        scale.value = "1"; off.value = "0"; scale.title = "× scale"; off.title = "+ offset";
        const known = parseLink(parts.find(Boolean) || "");
        nodeSel.append(new Option("Link to…", ""));
        // Any node with a keyable number, and Trackers / PlanarTrackers for their tracked points (C.linkOutputs).
        const others = gc().nodes.filter((m) => m !== n && C.NODE_TYPES[m.type] && Object.keys(C.linkables(m)).length);
        for (const m of others) nodeSel.append(new Option(m.name ? `${m.name} (${m.id})` : m.id, m.id));
        const fill = () => {
            parSel.replaceChildren(); compSel.replaceChildren();
            const m = node(nodeSel.value);
            parSel.style.display = compSel.style.display = scale.style.display = off.style.display = m ? "" : "none";
            go.style.display = m ? "" : "none";
            if (!m) return;
            for (const [q, dd] of Object.entries(C.linkables(m))) parSel.append(new Option(dd.label || q, q));
            if (!parSel.value) return;
            fillComp();
        };
        const fillComp = () => {
            compSel.replaceChildren();
            const m = node(nodeSel.value);
            const dd = m && C.linkables(m)[parSel.value];
            const src = dd ? LETTERS[dd.kind] : null;
            if (!src) { compSel.style.display = "none"; return; }
            compSel.style.display = "";
            if (letters.length > 1) compSel.append(new Option("the same", ""));
            src.forEach((l, i) => compSel.append(new Option(l, String(i))));
        };
        // Fractions of the comp and pixels are converted, and a move linked to a place (or back) keeps the number
        // where it is now (C.linkTerms). An offset read back from an existing link is already the whole offset.
        let keptOffset = false;
        const go = btn("Link", "This number follows that one (× scale + offset). Points convert between pixels and fractions of the comp", () => {
            const m = node(nodeSel.value);
            if (!m || !parSel.value) return;
            const sc = parseFloat(scale.value), of = parseFloat(off.value);
            const S = Number.isFinite(sc) ? sc : 1, O = Number.isFinite(of) ? of : 0;
            const pick = compSel.style.display === "none" ? null : compSel.value === "" ? "same" : Number(compSel.value);
            const q = parSel.value, srcNow = C.linkValueAt(m, q, st.frame);
            const one = (t, j, sk) => {
                const own = C.paramAt(t, p, st.frame) ?? (p === "center" || p === "position" || p === "focal_point" ? pointDefault(t, p) : d.def);
                const dNow = Array.isArray(own) ? own[j ?? 0] : own, sNow = Array.isArray(srcNow) ? srcNow[sk ?? 0] : srcNow;
                const lt = C.linkTerms(m, q, sk, t, p, j, sNow, dNow, fmt(), S);
                const r = (v) => Math.round(v * 1e6) / 1e6;
                return E.linkExpr(m.id, q, sk, S, r(keptOffset ? O : lt.offset + O), lt.unit);
            };
            if (letters.length === 1) put(0, one(n, null, pick === "same" ? 0 : pick));
            else mutate(() => {
                for (const t of targetsOf(n)) {
                    if ((t[p] === undefined || t[p] === null) && !Mo.isAnimated(t, p)) t[p] = C.paramAt(t, p, st.frame) ?? (p === "center" || p === "position" || p === "focal_point" ? pointDefault(t, p) : d.def);
                    t.expr = Object.assign({}, t.expr || {}, { [p]: letters.map((_, j) => one(t, j, pick === null ? null : pick === "same" ? j : pick)) });
                }
            }, { structure: false });
        });
        nodeSel.onchange = () => { keptOffset = false; fill(); };
        parSel.onchange = () => { keptOffset = false; fillComp(); };
        compSel.onchange = () => { keptOffset = false; };
        lk.append(nodeSel, parSel, compSel, scale, off, go);
        if (known && node(known.node)) {
            nodeSel.value = known.node; fill();
            if ([...parSel.options].some((x) => x.value === known.param)) { parSel.value = known.param; fillComp(); }
            if (known.comp !== null && [...compSel.options].some((x) => x.value === String(known.comp))) compSel.value = String(known.comp);
            scale.value = String(known.scale); off.value = String(known.offset);
            keptOffset = true;
        } else fill();
        line.append(lk);
        const has = parts.some(Boolean);
        if (has) line.append(
            btn("Bake to keys", "A key on every frame with the value worked out, and the expression taken off", () => bakeExpr(n, p)),
            btn("Take off", "The number goes back to its own value (or its keys)", () => mutate(() => { for (const t of targetsOf(n)) { if (!t.expr) continue; delete t.expr[p]; if (!Object.keys(t.expr).length) delete t.expr; } }, { structure: false })));
        return line;
    }
    /** An expression's values on every frame of the comp as keys; the expression is taken off. One undo step. */
    function bakeExpr(n, p) {
        const frames = Math.max(1, fmt().frames || 1);
        mutate(() => {
            for (const t of targetsOf(n)) {
                if (!t.expr || !(p in t.expr)) continue;
                const vals = [];
                for (let f = 0; f < frames; f++) vals.push(C.paramAt(t, p, f));
                delete t.expr[p]; if (!Object.keys(t.expr).length) delete t.expr;
                if (!Mo.isAnimated(t, p)) { t[p] = vals[0]; Mo.toggleAnimated(keyHost(), t, p, 0); }
                for (let f = 0; f < frames; f++) Mo.setProp(keyHost(), t, p, vals[f], f);
            }
        }, { structure: false });
    }
    /**
     * A channel menu. "chan": a channel of what comes in (or 0 / 1, and - for Shuffle's "not written");
     * "target": where a node writes - rgba, one channel, a layer, or a new one typed in; "layer": a layer only.
     */
    function channelSelect(n, p, d, value, write) {
        // A map's channels are the map's (STMap, VectorWarp: input 1), everyone else's what comes in.
        // The mask channel's are the mask input's.
        const at = d.from === "mask" ? n.inputs[C.maskIndex(n.type)] : n.type === "stmap" || n.type === "vectorwarp" || d.from === "A" ? n.inputs[1] : n.inputs[0];
        const have = C.channelsAt(st.comp, fid(at));
        const s = el(doc, "select");
        const add = (v, label, parent = s) => parent.append(new Option(label || v, v));
        const group = (label) => { const g = doc.createElement("optgroup"); g.label = label; s.append(g); return g; };
        if (d.kind === "chan") {
            if (p === "mask_in") add("none", "none (everywhere)");
            for (const c of C.CH.RGBA) add(c);
            if (have.length) { const g = group("extra"); for (const c of have) add(c, c, g); }
            if (d.from !== "mask" && p !== "mask_in") {
                const g = group("constant");
                add("0", "0 (black)", g); add("1", "1 (white)", g);
                if (n.type === "shuffle") add("-", "- (not written)", g);
            }
        } else {
            if (d.none) add(C.CH.SHUFFLE_NONE, "none");
            add("rgba", "rgba (the whole picture)");
            // The layers coming in, then the ones the comp knows (its own and depth / motion ...), each once.
            const defs = C.CH.layerDefs(st.comp), layers = C.CH.layersOf(have);
            for (const l of Object.keys(defs)) if (!layers.includes(l)) layers.push(l);
            if (layers.length) {
                const g = group("layer");
                for (const l of layers) {
                    const there = have.filter((c) => C.CH.layerOf(c) === l);
                    const chans = (there.length ? there : C.CH.layerChannels(l, defs)).map((c) => c.slice(l.length + 1));
                    add(l, `${l}  (${chans.join(" ")})`, g);
                }
            }
            if (d.kind === "target") {
                const g = group("one channel");
                for (const c of C.CH.RGBA) add(c, c, g);
                const seen = new Set();
                for (const l of layers) {
                    const there = have.filter((c) => C.CH.layerOf(c) === l);
                    for (const c of there.length ? there : C.CH.layerChannels(l, defs)) if (!seen.has(c)) { seen.add(c); add(c, c, g); }
                }
                for (const c of have) if (!seen.has(c)) add(c, c, g);
            }
            add("\u0001", "New layer…");
        }
        if (![...s.options].some((x) => x.value === value)) add(value, `${value} (not there)`);
        s.value = value;
        s.onchange = () => {
            if (s.value !== "\u0001") { write(s.value); return; }
            s.value = value;
            layerDialog("", (name) => write(name));
        };
        return s;
    }
    /**
     * The New layer dialog: a layer's name and its channels (one to four, any names - depth with just z, motion
     * with u and v), kept in the comp (`comp.layers`) so every channel menu offers it and a node writing into it
     * makes those channels. A name the comp knows already opens with its channels (changing them is allowed).
     */
    const LAYER_PRESETS = [["rgba", ["r", "g", "b", "a"]], ["rgb", ["r", "g", "b"]], ["xyz", ["x", "y", "z"]], ["uv", ["u", "v"]], ["z", ["z"]], ["a", ["a"]]];
    function layerDialog(name, done) {
        const shade = el(doc, "div", "cp-dlg-shade cp-layerdlg-shade");
        const box = el(doc, "div", "cp-dlg cp-layerdlg");
        box.append(el(doc, "h3", "", "New layer"));
        const nameRow = el(doc, "div", "cp-field");
        const nameIn = el(doc, "input", "cp-layer-name"); nameIn.type = "text"; nameIn.value = name || ""; nameIn.placeholder = "depth"; nameIn.spellcheck = false;
        nameRow.append(el(doc, "label", "", "Name"), nameIn);
        const chRow = el(doc, "div", "cp-field cp-layer-chans");
        chRow.append(el(doc, "label", "", "Channels"));
        const chans = [0, 1, 2, 3].map((k) => {
            const i = el(doc, "input", "cp-layer-ch"); i.type = "text"; i.spellcheck = false; i.dataset.k = String(k);
            chRow.append(i); return i;
        });
        const presets = el(doc, "div", "cp-field cp-layer-presets");
        presets.append(el(doc, "label", "", ""));
        const setChans = (list) => { chans.forEach((i, k) => { i.value = list[k] || ""; }); check(); };
        for (const [label, list] of LAYER_PRESETS) {
            const b = el(doc, "button", "mg-btn cp-layer-preset", label); b.type = "button"; b.dataset.preset = label;
            b.title = `Channels ${list.join(", ")}`;
            b.onclick = () => setChans(list);
            presets.append(b);
        }
        const note = el(doc, "div", "cp-note");
        const go = el(doc, "div", "cp-go");
        const cancel = el(doc, "button", "mg-btn", "Cancel"), ok = el(doc, "button", "mg-btn on cp-layer-ok", "Make layer");
        go.append(cancel, ok);
        box.append(nameRow, chRow, presets, note, go);
        shade.append(box);
        const read = () => ({ nm: nameIn.value.trim(), list: chans.map((i) => i.value.trim()).filter(Boolean) });
        const known = () => C.CH.layerDefs(st.comp);
        let lastName = null;
        function check() {
            const { nm, list } = read();
            const own = C.CH.cleanLayers(st.comp.layers);
            ok.textContent = own[nm] ? "Change layer" : "Make layer";
            let msg = "", bad = false;
            if (!nm) { msg = "Give the layer a name: letters, digits and _."; bad = true; }
            else if (nm === "rgba" || nm === C.CH.SHUFFLE_NONE || !C.CH.isLayer(nm)) { msg = `"${nm}" cannot be a layer's name: letters, digits and _, not r g b a, rgb or rgba.`; bad = true; }
            else if (!list.length) { msg = "A layer needs at least one channel."; bad = true; }
            else if (!C.CH.cleanLayerChannels(list) || C.CH.cleanLayerChannels(list).length !== list.length) { msg = "Each channel once, letters, digits and _."; bad = true; }
            else msg = `Its channels: ${list.map((c) => `${nm}.${c}`).join(", ")}.`;
            note.textContent = msg; note.classList.toggle("error", bad && !!nm);
            ok.disabled = bad;
        }
        const fill = () => {
            const { nm } = read();
            if (nm === lastName) return;
            lastName = nm;
            const k = known();
            if (k[nm]) setChans(k[nm]);
        };
        nameIn.oninput = () => { fill(); check(); };
        for (const i of chans) i.oninput = check;
        const shut = () => { shade.remove(); try { root.focus(); } catch (_) { /* gone */ } };
        const submit = () => {
            check();
            if (ok.disabled) return;
            const { nm, list } = read();
            const cur = C.CH.cleanLayers(st.comp.layers);
            if (JSON.stringify(cur[nm]) !== JSON.stringify(list)) mutate(() => { st.comp.layers = Object.assign(cur, { [nm]: list }); });
            shut();
            done && done(nm, list);
        };
        cancel.onclick = shut;
        ok.onclick = submit;
        shade.onpointerdown = (e) => { if (e.target === shade) shut(); };
        box.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") submit(); if (e.key === "Escape") shut(); };
        box.onkeyup = (e) => e.stopPropagation();
        setChans(known()[name] || ["r", "g", "b", "a"]);
        lastName = name || "";
        root.append(shade);
        nameIn.focus(); nameIn.select();
        return shade;
    }
    /**
     * Shuffle's channel board: the layers read on the left (B's in 1, A's in 2, then black and white), the layers
     * written on the right (out 1, out 2), a pin per channel and a wire for each output channel that takes one.
     * Drag from a pin to a pin of the other side to wire them (or click one, then the other); drag a wire's output
     * end off, or click an output pin with nothing picked, to take it off: that channel is not written, B's passes.
     */
    const SHUFFLE_OWN = new Set(["in1", "in2", "out1", "out2", "route"]);
    const SHUF_HEAD = 28, SHUF_ROW = 19;
    function shuffleSection(n) {
        const P = C.NODE_TYPES.shuffle.params, CHN = C.CH;
        const defs = CHN.layerDefs(st.comp);
        const val = (p) => (typeof n[p] === "string" ? n[p] : P[p].def);
        const haveB = C.channelsAt(st.comp, fid(n.inputs[0])), haveA = C.channelsAt(st.comp, fid(n.inputs[1]));
        const haveOf = (p) => (p === "in2" ? haveA : haveB);
        const route = CHN.shuffleRoute(n);
        const chans = (p) => CHN.shuffleLayerChannels(val(p), haveOf(p), defs);
        const ins = [["in1", "B"], ["in2", "A"]].map(([p, side]) => ({ p, side, ch: chans(p) }));
        const outs = ["out1", "out2"].map((p) => ({ p, ch: chans(p) }));
        const clean = () => { for (const k of ["out", "r", "g", "b", "a"]) delete n[k]; };
        const setLayer = (p, side, v) => mutate(() => {
            const from = chans(p), to = CHN.shuffleLayerChannels(v, haveOf(p), CHN.layerDefs(st.comp));
            n.route = CHN.shuffleRemap(CHN.shuffleRoute(n), side, from, to);
            n[p] = v; clean();
        }, { structure: false });
        const setWire = (out, src) => mutate(() => {
            const r = CHN.shuffleRoute(n);
            if (src === null) delete r[out]; else r[out] = src;
            n.route = r; clean();
        }, { structure: false });
        const short = (c) => (c.includes(".") ? c.slice(c.indexOf(".") + 1) : c);
        const tint = (c) => { const k = short(c); return k === "r" || k === "red" ? "r" : k === "g" || k === "green" ? "g" : k === "b" || k === "blue" ? "b" : k === "a" || k === "alpha" ? "a" : "x"; };
        const tintOf = (src) => (src === "0" || src === "1" ? "k" + src : tint(src.slice(2)));
        const says = (src) => (src === "0" ? "black" : src === "1" ? "white" : `${src[0]}'s ${src.slice(2)}`);
        /** A layer menu: none (in 2 / out 2), rgba, the layers there and the ones the comp knows, New layer…. */
        const layerSel = (p, side) => {
            const s = el(doc, "select", "cp-shuf-layer");
            const v = val(p), layers = CHN.layersOf(haveOf(p));
            if (p.startsWith("out")) for (const l of Object.keys(defs)) if (!layers.includes(l)) layers.push(l);
            if (P[p].none) s.append(new Option("none", CHN.SHUFFLE_NONE));
            s.append(new Option("rgba", "rgba"));
            for (const l of layers) s.append(new Option(l, l));
            if (![...s.options].some((x) => x.value === v)) s.append(new Option(v + (p.startsWith("in") ? " (not there)" : " (new)"), v));
            s.append(new Option("New layer…", "\u0001"));
            s.value = v; s.title = P[p].help; s.dataset.param = p;
            s.onchange = () => {
                if (s.value !== "\u0001") { setLayer(p, side, s.value); return; }
                s.value = v;
                layerDialog("", (name) => setLayer(p, side, name));
            };
            return s;
        };
        const box = el(doc, "div", "cp-shuf2");
        const left = el(doc, "div", "cp-shuf2-col in"), mid = el(doc, "div", "cp-shuf2-mid"), right = el(doc, "div", "cp-shuf2-col out");
        const ys = { src: new Map(), out: new Map() };
        let yl = 0, yr = 0;
        const pick = st.shufPick && st.shufPick.id === n.id ? st.shufPick.src : null;
        const pin = (kind, key, c, tcls) => {
            const d = el(doc, "span", `cp-shuf-pin t-${tcls}`);
            d.setAttribute("role", "button");
            if (kind === "src") d.dataset.src = key; else d.dataset.out = key;
            if (kind === "src" && pick === key) d.classList.add("picked");
            if (kind === "out" && route[key]) d.classList.add("on");
            return d;
        };
        // The left: a block per input layer, then the constants.
        for (const g of ins) {
            const off = g.p === "in2" && !n.inputs[1];
            const head = el(doc, "div", "cp-shuf2-head" + (off ? " off" : ""));
            const tag = el(doc, "span", `cp-shuf2-tag t-${g.side}`, g.side);
            tag.title = g.side === "B" ? "Input B (the picture that passes where nothing is wired)" : off ? "Nothing is plugged into input A: its channels read black" : "Input A";
            head.append(tag, layerSel(g.p, g.side));
            left.append(head); yl += SHUF_HEAD;
            for (const c of g.ch) {
                const key = `${g.side}:${c}`;
                const row = el(doc, "div", `cp-shuf2-row t-${tint(c)}` + (off ? " off" : ""));
                const lab = el(doc, "span", "cp-shuf2-lab", short(c)); lab.title = `${g.side}'s ${c}`;
                row.append(lab, pin("src", key, c, tint(c)));
                left.append(row);
                ys.src.set(key, yl + SHUF_ROW / 2); yl += SHUF_ROW;
            }
        }
        const kh = el(doc, "div", "cp-shuf2-head k"); kh.append(el(doc, "span", "cp-shuf2-tag t-k", "constants"));
        left.append(kh); yl += SHUF_HEAD;
        for (const k of ["0", "1"]) {
            const row = el(doc, "div", "cp-shuf2-row t-k" + k);
            const lab = el(doc, "span", "cp-shuf2-lab", k === "0" ? "black" : "white");
            row.append(lab, pin("src", k, k, "k" + k));
            left.append(row);
            ys.src.set(k, yl + SHUF_ROW / 2); yl += SHUF_ROW;
        }
        // The right: a block per output layer.
        for (const o of outs) {
            const head = el(doc, "div", "cp-shuf2-head");
            head.append(layerSel(o.p, "out"), el(doc, "span", "cp-shuf2-tag t-out", o.p === "out1" ? "out 1" : "out 2"));
            right.append(head); yr += SHUF_HEAD;
            for (const oc of o.ch) {
                const row = el(doc, "div", `cp-shuf2-row t-${tint(oc)}` + (route[oc] ? "" : " unwired"));
                const lab = el(doc, "span", "cp-shuf2-lab", short(oc));
                lab.title = route[oc] ? `${oc} takes ${says(route[oc])}` : `${oc} has no wire: not written (B's passes)`;
                row.append(pin("out", oc, oc, tint(oc)), lab);
                right.append(row);
                ys.out.set(oc, yr + SHUF_ROW / 2); yr += SHUF_ROW;
            }
        }
        const H = Math.max(yl, yr);
        const svg = svgEl(doc, "svg", { class: "cp-shuf2-wires", width: "100%", height: String(H) });
        for (const [oc, src] of Object.entries(route)) {
            if (!ys.out.has(oc) || !ys.src.has(src)) continue;
            const y1 = ys.src.get(src), y2 = ys.out.get(oc);
            const ln = svgEl(doc, "line", { x1: "0", y1: String(y1), x2: "100%", y2: String(y2), class: `cp-shuf2-wire t-${tintOf(src)}` });
            ln.dataset.out = oc; ln.dataset.src = src;
            const t = svgEl(doc, "title"); t.textContent = `${says(src)} into ${oc}`; ln.append(t);
            svg.append(ln);
        }
        const temp = svgEl(doc, "line", { class: "cp-shuf2-wire temp", x1: "0", y1: "0", x2: "0", y2: "0" });
        temp.style.display = "none";
        svg.append(temp);
        mid.style.height = H + "px";
        mid.append(svg);
        box.append(left, mid, right);
        // Wiring: drag from a pin to the other side, or click one then the other.
        const pinOf = (e) => (e.composedPath ? e.composedPath() : [e.target]).find((x) => x && x.classList && x.classList.contains("cp-shuf-pin"));
        const connect = (a, b) => {
            const src = a.dataset.src ?? b.dataset.src, out = a.dataset.out ?? b.dataset.out;
            if (src !== undefined && out !== undefined) { st.shufPick = null; setWire(out, src); return true; }
            return false;
        };
        box.addEventListener("pointerdown", (e) => {
            const p0 = pinOf(e);
            if (!p0 || e.button !== 0) return;
            e.preventDefault(); e.stopPropagation();
            const w = win(), r0 = mid.getBoundingClientRect(), pr = p0.getBoundingClientRect();
            const fromLeft = p0.dataset.src !== undefined;
            const sx = fromLeft ? 0 : r0.width, sy = pr.top + pr.height / 2 - r0.top;
            // Dragging an output's wired end picks up its source: let go elsewhere and the wire is off.
            const carried = !fromLeft && route[p0.dataset.out] ? route[p0.dataset.out] : null;
            let moved = false;
            const move = (ev) => {
                if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
                moved = true;
                temp.style.display = "";
                if (carried) {
                    temp.setAttribute("x1", "0"); temp.setAttribute("y1", String(ys.src.get(carried) ?? sy));
                    for (const ln of svg.querySelectorAll("line.cp-shuf2-wire")) if (ln.dataset.out === p0.dataset.out) ln.style.opacity = "0.15";
                } else { temp.setAttribute("x1", String(sx)); temp.setAttribute("y1", String(sy)); }
                temp.setAttribute("x2", String(ev.clientX - r0.left)); temp.setAttribute("y2", String(ev.clientY - r0.top));
                temp.setAttribute("class", "cp-shuf2-wire temp t-" + (carried ? tintOf(carried) : fromLeft ? tintOf(p0.dataset.src) : "x"));
            };
            const up = (ev) => {
                w.removeEventListener("pointermove", move, true); w.removeEventListener("pointerup", up, true);
                temp.style.display = "none";
                const p1 = pinOf(ev);
                if (!moved) {
                    // A click: pick a source, or wire the picked one into an output, or take an output's wire off.
                    if (fromLeft) { st.shufPick = pick === p0.dataset.src ? null : { id: n.id, src: p0.dataset.src }; renderProps(); }
                    else if (pick !== null) { st.shufPick = null; setWire(p0.dataset.out, pick); }
                    else if (route[p0.dataset.out]) setWire(p0.dataset.out, null);
                    return;
                }
                if (carried) {
                    if (p1 && p1.dataset.out !== undefined) {
                        if (p1.dataset.out === p0.dataset.out) { renderProps(); return; }
                        mutate(() => { const r = CHN.shuffleRoute(n); delete r[p0.dataset.out]; r[p1.dataset.out] = carried; n.route = r; clean(); }, { structure: false });
                    } else if (p1 && p1.dataset.src !== undefined) setWire(p0.dataset.out, p1.dataset.src);
                    else setWire(p0.dataset.out, null);
                    return;
                }
                if (p1 && p1 !== p0 && connect(p0, p1)) return;
            };
            w.addEventListener("pointermove", move, true); w.addEventListener("pointerup", up, true);
        });
        box.addEventListener("contextmenu", (e) => {
            const p0 = pinOf(e);
            if (p0 && p0.dataset.out !== undefined && route[p0.dataset.out]) { e.preventDefault(); setWire(p0.dataset.out, null); }
        });
        pane.append(box);
        // Wires the board does not show (set by hand or by the agent, or left by a layer changed elsewhere) still work: listed.
        const extra = Object.entries(route).filter(([k, v]) => !ys.out.has(k) || !ys.src.has(v));
        if (extra.length) {
            const note = el(doc, "div", "mg-empty cp-shuf-extra");
            note.append(`Also routed: ${extra.map(([k, v]) => `${k} ← ${v}`).join(", ")} `);
            note.append(btn("Clear these", "Take these wires off", () => mutate(() => {
                const r = CHN.shuffleRoute(n); for (const [k] of extra) delete r[k]; n.route = r; clean();
            }, { structure: false })));
            pane.append(note);
        }
        const row = el(doc, "div", "cp-shuf-btns");
        row.append(el(doc, "span", "cp-shuf-hint", pick !== null ? `${says(pick)} picked: click an output channel` : "Drag a channel onto an output channel"));
        row.append(btn("Straight", "Each output channel from the input channel in the same place (in 1 into out 1, in 2 into out 2)", () => mutate(() => {
            const r = {};
            [[outs[0].ch, ins[0]], [outs[1].ch, ins[1]]].forEach(([och, g]) => och.forEach((c, i) => { if (i < g.ch.length) r[c] = `${g.side}:${g.ch[i]}`; }));
            n.route = r; clean();
        }, { structure: false })), btn("Clear", "Take every wire off (nothing written: B passes as it is)", () => mutate(() => { n.route = {}; clean(); }, { structure: false })));
        pane.append(row);
    }
    /** The Roto node's shapes are the viewer's Roto tool's: its options go into this slot, its outlines over the picture. */
    function rotoSection(n) {
        const slot = el(doc, "div", "cp-roto-slot");
        pane.append(slot);
        if (o.roto && o.roto.mount) o.roto.mount(n, slot);
        else slot.append(el(doc, "div", "mg-empty", "The shapes are drawn with the viewer's Roto tool."));
    }
    // ColorCorrect, laid out as Color Finesse is: a tab per kind of correction, a bar of luma ranges.
    const CC_TABS = [["hsl", "HSL"], ["rgb", "RGB"], ["offsets", "Hue offsets"], ["luma", "Luma ranges"], ["secondary", "Secondaries"]];
    const CC_RANGE_BAR = [["master", "Master"], ["highlights", "Highlights"], ["midtones", "Midtones"], ["shadows", "Shadows"]];
    function ccSection(n, params) {
        const cc = st.cc || (st.cc = { tab: "hsl", range: "master", sec: "secA" });
        const rows = (pred) => { for (const [p, d] of Object.entries(params)) if (pred(d, p)) pane.append(paramRow(n, p, d)); };
        rows((d) => d.tab === "general");
        const tabs = el(doc, "div", "cp-cctabs");
        for (const [id, label] of CC_TABS) tabs.append(btn(label, "", () => { cc.tab = id; renderProps(); }, cc.tab === id ? "on" : ""));
        pane.append(tabs);
        const bar = (items, cur, set) => { const b = el(doc, "div", "cp-ccrange"); for (const [id, label] of items) b.append(btn(label, "", () => { set(id); renderProps(); }, cur === id ? "on" : "")); pane.append(b); };
        if (cc.tab === "hsl" || cc.tab === "rgb") {
            bar(CC_RANGE_BAR, cc.range, (id) => { cc.range = id; });
            rows((d) => d.tab === cc.tab && d.range === cc.range);
        } else if (cc.tab === "offsets") {
            const grid = el(doc, "div", "cp-ccwheels");
            for (const [R, label] of CC_RANGE_BAR) grid.append(ccWheel(n, R, label));
            pane.append(grid);
            pane.append(el(doc, "div", "mg-empty", "Drag in a wheel to push that range towards a colour; double-click puts it back. Shadows lift, the others balance."));
            rows((d) => d.tab === "offsets");
        } else if (cc.tab === "luma") {
            pane.append(ccLumaGraph(n));
            rows((d) => d.tab === "luma");
            pane.append(el(doc, "div", "mg-empty", "View (above) shows a range's weight as grey on the picture."));
        } else {
            bar([["secA", "Secondary A"], ["secB", "Secondary B"]], cc.sec, (id) => { cc.sec = id; });
            rows((d) => d.tab === "secondary" && d.range === cc.sec);
            pane.append(el(doc, "div", "mg-empty", "Turn it on, take the colour with ⌖, and set View to its secondary to see what it holds."));
        }
    }
    function ccWheel(n, R, label) {
        const box = el(doc, "div", "cp-ccwheel");
        const S = 104, rad = S / 2 - 4;
        const cv = el(doc, "canvas"); cv.width = S; cv.height = S;
        const val = el(doc, "div", "cp-ccval");
        const draw = () => {
            const hue = C.paramAt(n, `${R}_tint_hue`, st.frame), amt = C.paramAt(n, `${R}_tint`, st.frame);
            const g = cv.getContext("2d"), im = g.createImageData(S, S);
            for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
                const dx = x + 0.5 - S / 2, dy = S / 2 - (y + 0.5), d = Math.hypot(dx, dy) / rad, j = (y * S + x) * 4;
                if (d > 1) continue;
                const a = Math.atan2(dy, dx);
                for (let k = 0; k < 3; k++) im.data[j + k] = Math.round(255 * (0.5 + 0.45 * d * Math.cos(a - (k * 2 * Math.PI) / 3)));
                im.data[j + 3] = 255;
            }
            g.putImageData(im, 0, 0);
            const a = (hue * Math.PI) / 180, r = (amt / 100) * rad;
            g.strokeStyle = "rgba(0,0,0,.5)"; g.beginPath(); g.moveTo(S / 2 - 5, S / 2); g.lineTo(S / 2 + 5, S / 2); g.moveTo(S / 2, S / 2 - 5); g.lineTo(S / 2, S / 2 + 5); g.stroke();
            g.lineWidth = 2; g.strokeStyle = "#fff"; g.beginPath(); g.arc(S / 2 + r * Math.cos(a), S / 2 - r * Math.sin(a), 5, 0, 2 * Math.PI); g.stroke();
            val.textContent = `${label} ${Math.round(((hue % 360) + 360) % 360)}° ${Math.round(amt)}`;
        };
        const set = (ev) => {
            const b = cv.getBoundingClientRect(), dx = ev.clientX - b.left - (b.width / 2), dy = b.top + b.height / 2 - ev.clientY;
            let hue = (Math.atan2(dy, dx) * 180) / Math.PI; if (hue < 0) hue += 360;
            const amt = Math.min(100, (Math.hypot(dx, dy) / ((rad * b.width) / S)) * 100);
            const nn = node(n.id);
            for (const t of targetsOf(nn)) {
                Mo.setProp(keyHost(), t, `${R}_tint_hue`, Math.round(hue * 10) / 10, st.frame);
                Mo.setProp(keyHost(), t, `${R}_tint`, Math.round(amt * 10) / 10, st.frame);
            }
            n = nn; draw(); queueRender();
        };
        cv.onpointerdown = (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            st.hist.push(st.comp);
            cv.setPointerCapture(e.pointerId);
            set(e);
            cv.onpointermove = set;
            cv.onpointerup = () => { cv.onpointermove = null; cv.onpointerup = null; st.dirty = true; refresh(["bar", "props", "stage", "graph"]); };
        };
        cv.ondblclick = () => mutate(() => { for (const t of targetsOf(node(n.id))) { Mo.setProp(keyHost(), t, `${R}_tint`, 0, st.frame); Mo.setProp(keyHost(), t, `${R}_tint_hue`, 0, st.frame); } }, { structure: false });
        cv.title = `${label}: drag to push towards a colour, double-click to reset`;
        draw();
        box.append(cv, val);
        return box;
    }
    function ccLumaGraph(n) {
        const W = 220, H = 70, NS = "http://www.w3.org/2000/svg";
        const svg = doc.createElementNS(NS, "svg");
        svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("class", "cp-ccluma");
        const se = C.paramAt(n, "shadow_end", st.frame), hs = C.paramAt(n, "highlight_start", st.frame);
        const pts = [[], [], []];
        for (let i = 0; i <= 64; i++) { const Y = i / 64, w = CK.rangeWeights(Y, se, hs); for (let k = 0; k < 3; k++) pts[k].push(`${(Y * W).toFixed(1)},${(H - 4 - w[k] * (H - 8)).toFixed(1)}`); }
        ["#6a8cff", "#9fd18a", "#ffd27a"].forEach((col, k) => {
            const pl = doc.createElementNS(NS, "polyline");
            pl.setAttribute("points", pts[k].join(" ")); pl.setAttribute("fill", "none"); pl.setAttribute("stroke", col); pl.setAttribute("stroke-width", "2");
            svg.append(pl);
        });
        const wrap = el(doc, "div", "cp-cclumawrap");
        wrap.append(svg, el(doc, "div", "cp-ccval", "Shadows (blue), midtones (green), highlights (yellow) over luma as shown"));
        return wrap;
    }
    function renderProps() {
        // The 3D room's gizmo follows the selection (a node picked in the graph, the Layers or a marquee).
        if (st.room && o.room3dSync) o.room3dSync();
        renderPropsInto(props, null);
        for (const fn of propsViews) fn();
    }
    /** The props bin in another element (a second Parameters panel): ``ids`` the nodes it shows, the last on top
     *  (null: the selection, as this panel). The selection is not touched; the rows built here edit these nodes.
     *  The picture's tools (Roto, Paint) stay in the first panel, which is the one they draw on. */
    function renderPropsInto(hostEl, ids) {
        if (!hostEl) return;
        const keepHost = propsHost, keepSel = propsSel, keepPane = pane;
        propsHost = hostEl; propsSel = ids ? ids.slice() : null;
        try {
            renderPropsBin();
            // A field stepped with the arrow keys is found again in the host it was drawn in (refresh looks in this one).
            if (st.refocus) {
                const f = [...propsHost.querySelectorAll("[data-fk]")].find((x) => x.dataset.fk === st.refocus);
                if (f) { st.refocus = null; f.focus({ preventScroll: true }); f.select && f.select(); }
            }
        } finally { propsHost = keepHost; propsSel = keepSel; pane = keepPane; }
    }
    function renderPropsBin() {
        propsHost.replaceChildren();
        if (!st.comp) return;
        const sel = propsSel || st.sel;
        const n = sel.length ? node(sel[sel.length - 1]) : null;
        if (!n) {
            const f = fmt();
            propsHost.append(el(doc, "h4", "", "Composition"));
            for (const [k, lo, step] of [["width", 4, 1], ["height", 4, 1], ["fps", 1, 1], ["frames", 1, 1]]) {
                propsHost.append(field(k, numInput(f[k], step, (v) => { if (v !== null && v >= lo) mutate(() => { f[k] = k === "fps" ? v : Math.round(v); }); if (o.onComp) o.onComp(); }, { min: lo })));
            }
            propsHost.append(el(doc, "div", "mg-empty", "Select a node to edit it. Tab in the Node graph adds one; a History thumbnail dropped on the graph, the layers or the picture becomes a Read."));
            return;
        }
        // One panel per node shown, the one picked last on top (Nuke's Properties bin), at most MAX_PANES.
        const shown = [n, ...sel.slice(0, -1).reverse().map(node).filter((x) => x && x !== n)].slice(0, MAX_PANES);
        shown.forEach((m, i) => nodePane(m, i === 0));
        if (sel.length > MAX_PANES) propsHost.append(el(doc, "div", "mg-empty cp-multi", `${sel.length - MAX_PANES} more selected: their panels are not shown.`));
    }
    const MAX_PANES = 10;
    function nodePane(n, first) {
        const t = C.NODE_TYPES[n.type];
        const box = el(doc, "div", "cp-pane" + (first ? " first" : ""));
        box.dataset.pane = n.id;
        propsHost.append(box);
        const folded = st.folded && st.folded.has(n.id);
        const head = el(doc, "div", "cp-panehead" + (folded ? " folded" : ""));
        const fold = el(doc, "span", "cp-panefold", folded ? "▸" : "▾");
        // The node's name and its colour in the graph are set here, in the header.
        const name = el(doc, "input", "cp-panename"); name.type = "text"; name.value = n.name || ""; name.placeholder = n.id;
        name.title = "The node's name: click to change it (empty: its id again)";
        name.size = 1; name.spellcheck = false;
        name.onchange = () => mutate(() => { if (name.value.trim()) n.name = name.value.trim(); else delete n.name; });
        name.onkeydown = (e) => { if (e.key === "Enter") name.blur(); else if (e.key === "Escape") { name.value = n.name || ""; name.blur(); } e.stopPropagation(); };
        const tile = el(doc, "input", "cp-panetile"); tile.type = "color"; tile.value = (n.tile || (n.type === "backdrop" ? BD_TILE : n.type === "sticky" ? NOTE_TILE : CAT_COLOR[t.cat] || "#808080")).slice(0, 7);
        tile.title = "Its colour in the graph";
        tile.onchange = () => mutate(() => { n.tile = tile.value; }, { structure: false });
        head.append(fold, name, tile);
        if (n.tile) { const r = btn("↺", "Its own colour again", () => mutate(() => { delete n.tile; }, { structure: false })); r.classList.add("cp-panetilereset"); head.append(r); }
        head.append(el(doc, "span", "cp-panetype", t.label));
        // A pinned view's nodes are not the selection's: there is nothing to take out of it, so no × there.
        if (!propsSel) {
            const x = btn("×", "Close this panel (the node leaves the selection)", () => select(st.sel.filter((id) => id !== n.id)));
            head.append(x);
        }
        head.onclick = (e) => {
            if (e.target.closest("button, input")) return;
            st.folded = st.folded || new Set();
            if (st.folded.has(n.id)) st.folded.delete(n.id); else st.folded.add(n.id);
            renderProps();
        };
        head.title = "Click to fold / unfold";
        box.append(head);
        if (folded) return;
        pane = box;
        try { paneBody(n, t, first); } finally { pane = null; }
    }
    // Nodes whose settings are drawn by a tool of their own: no per-view settings for them.
    const NO_SPLIT = new Set(["roto", "output", "paint", "tracker", "planartracker", "gridwarp"]);
    /** A CDL node's file buttons: read a .cc / .cdl / .ccc into it, write it as one. */
    function cdlSection(n, params) {
        const row = el(doc, "div", "mg-prop cp-btnrow");
        row.append(el(doc, "span", "mg-sw", ""), el(doc, "label", "", "file"));
        const apply = (v) => mutate(() => {
            const set = (p, x) => { if (Number.isFinite(Number(x))) writeAll(n, p, params[p], () => Number(x)); };
            ["r", "g", "b"].forEach((c, k) => { set("slope_" + c, v.slope[k]); set("offset_" + c, v.offset[k]); set("power_" + c, v.power[k]); });
            set("saturation", v.saturation);
            if (v.id && !n.name) n.name = String(v.id).slice(0, 60);
        }, { structure: false });
        const values = () => {
            const at = (p) => C.paramAt(n, p, st.frame) ?? params[p].def;
            return { slope: ["r", "g", "b"].map((c) => at("slope_" + c)), offset: ["r", "g", "b"].map((c) => at("offset_" + c)),
                power: ["r", "g", "b"].map((c) => at("power_" + c)), saturation: at("saturation") };
        };
        row.append(btn("Import…", "Read a .cc, .cdl or .ccc into this node (at the playhead when it is animated)", () => o.cdlImport && o.cdlImport(apply)),
            btn("Export…", "Write this node's numbers (at the playhead) as a .cc, .cdl or .ccc", () => o.cdlExport && o.cdlExport(n, values())));
        pane.append(row);
    }
    /** Grain, Degrain, Regrain: the grain profile (measured by Analyse at full size on the server), its curves. */
    function grainSection(n) {
        const GR = C.EX.GR, pr = GR.isProfile(n.profile) ? n.profile : null, id = fid(n.id);
        const line = el(doc, "div", "mg-empty cp-grain");
        const what = n.type === "regrain" ? "the plate less the degrained plate" : n.type === "grain" ? (n.inputs[1] ? "the plate" : "what comes in") : "what comes in";
        if (!pr) {
            line.textContent = n.type === "grain"
                ? "No profile: the grain is made from the numbers above. Analyse measures a plate's grain (wire it into 'plate'): its strength per brightness and channel, its size and colour - then the numbers above step aside and amount 1 is as measured."
                : `No profile: the grain is measured on every frame as it is drawn, at the preview's size. Analyse measures ${what} at full size on a few frames and keeps it on the node (steadier, and right at full size).`;
        } else {
            const q = GR.profileAt(pr, 1), mid = Math.floor(pr.bins / 2);
            const sd = (c) => (q.total[c][mid] * 1000).toFixed(1);
            line.textContent = `Profile from ${what}, ${pr.frames || 1} frame(s)${pr.width ? ` at ${pr.width} x ${pr.height}` : ""}: grain at mid brightness r ${sd(0)} g ${sd(1)} b ${sd(2)} (thousandths), `
                + `finest band ${Math.round(100 * q.bands[0][1][mid] / Math.max(1e-12, q.total[1][mid]))} % of it, channels alike ${Math.round(100 * (pr.corr[0][1] + pr.corr[1][2] + pr.corr[0][2]) / 3)} %.`;
        }
        pane.append(line);
        if (pr) {
            // Strength against brightness, per channel (the measured bins' centres).
            const cv = el(doc, "canvas", "cp-grain-curve"), W = 240, H = 64;
            cv.width = W; cv.height = H;
            cv.style.cssText = "display:block;width:240px;height:64px;margin:2px 0 6px 8px;background:#18181b;border-radius:3px";
            cv.title = "The grain's strength (up) against brightness (across), red, green and blue";
            const g = cv.getContext && cv.getContext("2d");
            if (g) {
                const q = GR.profileAt(pr, 1);
                let top = 0;
                for (const row of q.total) for (const v of row) top = Math.max(top, v);
                top = top > 0 ? top * 1.15 : 1;
                ["#e5484d", "#46a758", "#3e63dd"].forEach((col, c) => {
                    g.strokeStyle = col; g.lineWidth = 1.5; g.beginPath();
                    q.total[c].forEach((v, k) => { const x = 6 + (W - 12) * (k + 0.5) / pr.bins, y = H - 4 - (H - 8) * v / top; if (k) g.lineTo(x, y); else g.moveTo(x, y); });
                    g.stroke();
                });
            }
            pane.append(cv);
        }
        const row = el(doc, "div", "mg-prop cp-btnrow");
        row.append(el(doc, "span", "mg-sw", ""), el(doc, "label", "", "profile"));
        const busy = st.grainBusy && st.grainBusy.has(id);
        const spread = () => {
            const F = st.comp.format.frames, k = Math.min(5, F);
            return Array.from({ length: k }, (_, i) => (k === 1 ? 0 : Math.round(i * (F - 1) / (k - 1))));
        };
        const go = (frames) => {
            if (!o.grainAnalyse || busy) return;
            (st.grainBusy || (st.grainBusy = new Set())).add(id);
            refresh(["props"]);
            Promise.resolve(o.grainAnalyse(id, frames)).finally(() => { st.grainBusy.delete(id); refresh(["props"]); });
        };
        if (busy) row.append(el(doc, "span", "cp-ai-prog", "Measuring…"));
        else {
            row.append(btn("Analyse", "Measure the grain on this frame, at full size", () => go([st.frame])),
                btn("5 frames", "Measure it on five frames spread over the comp (steadier)", () => go(spread())));
            if (pr) row.append(btn("Forget", "Take the profile off the node", () => mutate(() => { delete n.profile; }, { structure: false })));
        }
        pane.append(row);
    }
    /** An AI node: what it shows, and Run (this frame, every frame), Forget. */
    // An AI node's key is worked out on the flat comp (its inputs may be inside a group).
    function aiKeyOf(n) {
        const fl = G.flattenComp(st.comp), f = C.nodeById(fl, fid(n.id)) || C.nodeById(fl, n.id);
        return C.aiKey(fl, f || n);
    }
    function cacheSection(n) {
        const id = fid(n.id), job = fills.get(id);
        const help = el(doc, "div", "mg-empty", "Passes its input on and keeps each frame it passes, so those frames come back without the footage above it being read or anything above it worked. A change above it starts a new set of frames; one below it keeps them.");
        const line = el(doc, "div", "mg-empty cp-cacheinfo"); line.dataset.cacheInfo = id;
        const row = el(doc, "div", "mg-prop cp-btnrow");
        row.append(el(doc, "span", "mg-sw", ""), el(doc, "label", "", "frames"));
        if (job) row.append(btn("Stop", "Stop caching (the frames made so far stay)", () => { job.stop = true; }));
        else row.append(btn("Cache all frames", "Make every frame of the comp through this node now and keep it (at the preview's size)", () => cacheFill(id)));
        row.append(btn("Clear", "Forget the frames this node keeps (in memory, and on disk when it keeps them there)", () => cacheClear(id)));
        pane.append(help, line, row);
        cacheChanged();
    }
    function aiSection(n) {
        const r = n.results || {}, fr = r.frames || {}, made = Object.keys(fr).filter((k) => fr[k]).map(Number).sort((a, b) => a - b);
        const key = aiKeyOf(n), here = C.EX.aiResultFrame(n, st.frame);
        const stale = made.filter((f) => (r.keys || {})[f] !== key);
        const line = el(doc, "div", "mg-empty cp-ai");
        line.textContent = n.type === "ai_workflow" && !C.EX.customOf(n) ? "No workflow yet: take one From canvas, or From file (a workflow saved in ComfyUI, or a .json). Its Load Image nodes become this node's inputs, its first save its picture, further saves layers of it; values of nodes titled comp:<name> become parameters here."
            : !made.length ? "Not run yet: it passes its input through. Run sends the picture coming in through a ComfyUI workflow; a frame range goes as one job and comes back as a PNG sequence."
            : `Results for ${made.length === 1 ? `frame ${made[0]}` : `${made.length} frames (${made[0]}–${made[made.length - 1]})`}; `
              + (here === st.frame ? "this frame has its own." : `this frame shows frame ${here}'s.`)
              + (stale.length ? ` ${stale.length === made.length ? "All are" : `${stale.length} are`} out of date: what comes in, the words or the model changed since.` : "");
        if (stale.length) line.classList.add("cp-warn");
        pane.append(line);
        aiModelRows(n);
        workflowRows(n);
        // Frames per job: 0 = the whole range in one job (the models load once); a number splits a long range.
        const pj = el(doc, "input"); pj.type = "number"; pj.min = "0"; pj.step = "1"; pj.value = String(Math.max(0, Math.round(n.per_job || 0)));
        pj.title = "0: every frame in one ComfyUI job. A number: jobs of that many frames (a long range, or little memory)";
        pj.onchange = () => { const v = Math.max(0, Math.round(Number(pj.value) || 0)); mutate(() => { if (v) n.per_job = v; else delete n.per_job; }, { structure: false }); };
        pj.addEventListener("keydown", (e) => e.stopPropagation());
        pane.append(field("frames per job", pj));
        const row = el(doc, "div", "mg-prop cp-btnrow");
        const id = fid(n.id), busy = st.aiBusy && st.aiBusy.has(id), prog = st.aiProgress && st.aiProgress[id];
        const all = () => Array.from({ length: st.comp.format.frames }, (_, i) => i);
        row.append(el(doc, "span", "mg-sw", ""), el(doc, "label", "", "run"));
        if (busy) {
            row.append(el(doc, "span", "cp-ai-prog", prog ? `Running… ${prog}` : "Running…"),
                btn("Stop", "Stop the job (out of the queue, or interrupted if it runs)", () => o.aiStop && o.aiStop(id)));
        } else {
            row.append(btn("This frame", "Run the workflow on the picture coming in at the playhead", () => o.aiRun && o.aiRun(id, [st.frame])),
                btn("All frames", "Run it on every frame of the comp as one ComfyUI job: a PNG sequence comes back", () => o.aiRun && o.aiRun(id, all())));
            if (stale.length && stale.length < made.length) row.append(btn("Out of date", "Run it again on the frames whose results are out of date", () => o.aiRun && o.aiRun(id, stale)));
        }
        row.append(btn("Forget", "Take the results off the node (the files stay)", () => { if (made.length) mutate(() => { delete n.results; }, { structure: false }); }));
        pane.append(row);
    }
    /** The node's workflow and model files: the node's own short list of workflows, and the model folders' files
     * each of that workflow's model inputs can take (asked once per workflow, through the panel). */
    /** A workflow of the node's own (imageViewer_compAiWorkflow.js): take it from the canvas or a file, reload it,
     *  forget it; what it takes and gives; its parameters (wf_<name>, numbers keyable). */
    function takeCustom(n, c) {
        mutate(() => {
            const had = C.EX.customOf(n);
            const oldPorts = n.type === "ai_workflow" ? C.inputsOf(n) : null, oldIns = (n.inputs || []).slice();
            n.custom = c;
            if (n.type !== "ai_workflow") n.workflow = "custom";
            if (!had || had.sig !== c.sig) delete n.models;
            const ids = new Set((c.params || []).map((q) => q.id));
            for (const k of Object.keys(n)) if (k.startsWith("wf_") && !ids.has(k)) delete n[k];
            if (n.tracks) {
                for (const k of Object.keys(n.tracks)) if (k.startsWith("wf_") && !ids.has(k)) delete n.tracks[k];
                if (!Object.keys(n.tracks).length) delete n.tracks;
            }
            if (n.type === "ai_workflow") {
                // Wires stay on the inputs of the same name (the first workflow keeps what was wired into src).
                n.inputs = C.inputsOf(n).map((name, i) => {
                    const j = oldPorts.indexOf(name);
                    return j >= 0 ? (oldIns[j] || null) : (!had ? (oldIns[i] || null) : null);
                });
            }
        });
    }
    function forgetCustom(n) {
        mutate(() => {
            delete n.custom; delete n.models;
            if (n.workflow === "custom") delete n.workflow;
            for (const k of Object.keys(n)) if (k.startsWith("wf_")) delete n[k];
            if (n.tracks) { for (const k of Object.keys(n.tracks)) if (k.startsWith("wf_")) delete n.tracks[k]; if (!Object.keys(n.tracks).length) delete n.tracks; }
        });
    }
    function workflowRows(n) {
        const c = C.EX.customOf(n), using = C.EX.usesCustom(n);
        const row = el(doc, "div", "mg-prop cp-btnrow cp-ai-take");
        row.title = n.type === "ai_workflow" ? "The workflow this node runs" : "A workflow of your own in place of the node's list";
        const btns = row;
        // What a take said last, kept per node so a redraw of the pane still shows it (a ComfyUI toast can lie
        // under the viewer, so the pane is where it is seen).
        const said = (st.aiTakeSaid || (st.aiTakeSaid = new Map()));
        const note = el(doc, "div", "mg-empty cp-ai-takemsg");
        const showSaid = () => {
            const m = said.get(n.id);
            note.textContent = m ? m.text : "";
            note.classList.toggle("cp-ai-err", !!(m && m.error));
            note.style.display = m ? "" : "none";
            if (m && m.error) note.style.color = "#ff8a80";
            else note.style.color = "";
        };
        const take = (how, button, busyText, again) => {
            if (!o.aiTakeWorkflow) return;
            const was = button ? button.textContent : "";
            if (button) { button.disabled = true; button.textContent = busyText || "Reading…"; }
            said.set(n.id, { text: busyText || "Reading the workflow…" }); showSaid();
            return Promise.resolve(again ? o.aiReloadWorkflow(again) : o.aiTakeWorkflow(how)).then((got) => {
                if (!got) { said.delete(n.id); return; }
                if (got.error) { said.set(n.id, { text: `The workflow was not taken: ${got.error}`, error: true }); return; }
                takeCustom(n, got);
                const text = `Workflow ${got.name}: ${(got.inputs || []).length} input(s), ${(got.outputs || []).length} output(s), ${(got.params || []).length} parameter(s)`;
                said.set(n.id, { text });
                toast(text, "success");
            }).catch((e) => {
                console.error("[ImageViewer] Comp: taking the workflow failed", e);
                said.set(n.id, { text: `The workflow was not taken: ${(e && e.message) || e}`, error: true });
            }).finally(() => {
                if (button && button.isConnected) { button.disabled = false; button.textContent = was; }
                showSaid();
                if (!note.isConnected) renderProps();
            });
        };
        const fc = btn("From canvas", "The workflow on the ComfyUI canvas now, as ComfyUI would queue it (a copy is kept in the comp)", () => take({ how: "canvas" }, fc, "Reading the canvas…"));
        fc.classList.add("cp-ai-fromcanvas");
        btns.append(fc);
        const fb = btn("From file ▾", "A workflow saved in ComfyUI, or a .json file on this computer (either format; a copy is kept in the comp)", () => {
            Promise.resolve(o.aiSavedWorkflows ? o.aiSavedWorkflows() : []).then((list) => {
                const items = (list || []).slice(0, 40).map((p) => [p.replace(/\.json$/i, ""), () => take({ how: "saved", path: p })]);
                popMenu(fb, items.concat(items.length ? [null] : [], [["Browse this computer…", () => take({ how: "file" })]]));
            });
        });
        fb.classList.add("cp-ai-fromfile");
        btns.append(fb);
        if (c && o.aiReloadWorkflow) {
            const rb = btn("Reload", c.source === "canvas" ? "Take the canvas's workflow again" : c.source === "saved" ? `Read ${c.path} again` : "Choose the file again", () => take(null, rb, "Reading…", c));
            btns.append(rb);
        }
        if (c) btns.append(btn("Remove", n.type === "ai_workflow" ? "Take the workflow off the node" : "Take the workflow off the node: its own list runs again", () => forgetCustom(n)));
        pane.append(row);
        pane.append(note);
        showSaid();
        if (!c) return;
        const from = c.source === "canvas" ? "from the canvas" : c.source === "saved" ? `ComfyUI's ${c.path}` : `the file ${c.path || ""}`;
        const ins = (c.inputs || []).map((x) => `${x.name}${x.kind === "picture" ? "" : ` (${x.kind})`}`).join(", ") || "none (it runs once and is held)";
        const outs = (c.outputs || []).map((x, i) => (i ? `${x.name} (a layer)` : x.name)).join(", ");
        const info = el(doc, "div", "mg-empty cp-ai-own");
        info.textContent = `${c.source === "canvas" && c.name === "canvas" ? "The canvas's workflow" : c.name}, ${c.source === "canvas" && c.name === "canvas" ? "taken" : from}${c.saved ? `, ${String(c.saved).slice(0, 16)}` : ""}${n.type !== "ai_workflow" && !using ? " (not used: pick it under workflow)" : ""}. `
            + (n.type === "ai_workflow" ? `Inputs: ${ins}. Outputs: ${outs}.`
               : `src goes into ${((c.inputs || []).find((x) => x.kind !== "mask") || {}).name || "(no picture input!)"}${n.type === "ai_inpaint" ? `, mask into ${((c.inputs || []).find((x) => x.kind === "mask") || {}).name || "its alpha"}` : ""}; its first output is the result.`);
        pane.append(info);
        if (using) for (const [p, d] of C.EX.wfParams(n)) pane.append(paramRow(n, p, d));
    }
    function aiModelRows(n) {
        if (!o.aiModels) return;
        if (n.type === "ai_workflow" && !C.EX.customOf(n)) return;
        const own = C.EX.customOf(n);
        const want = `${n.type}|${n.workflow || ""}|${n.type === "ai_inpaint" && (n.prompt || "").trim() ? "fill" : ""}|${own && C.EX.usesCustom(n) ? own.sig : ""}`;
        const cache = st.aiModels || (st.aiModels = new Map());
        const got = cache.get(want);
        if (!got) {
            cache.set(want, { pending: true });
            Promise.resolve(o.aiModels(fid(n.id))).then((v) => { cache.set(want, v || { error: "no answer" }); refresh(["props"]); },
                (e) => { cache.set(want, { error: String((e && e.message) || e) }); refresh(["props"]); });
        }
        if (!got || got.pending) { pane.append(el(doc, "div", "mg-empty", "Looking up the workflows and models…")); return; }
        if (got.error) {
            const row = el(doc, "div", "mg-prop");
            row.append(el(doc, "div", "mg-empty cp-warn", `Models not known: ${got.error}`), btn("Again", "Ask again", () => { cache.delete(want); refresh(["props"]); }));
            pane.append(row);
            return;
        }
        const opt = (v, t) => { const x = el(doc, "option", "", t); x.value = v; return x; };
        if (n.type !== "ai_workflow") {
            const wf = el(doc, "select", "mg-btn cp-ai-wf");
            const list = got.workflows || [];
            if (!list.length && !own) { pane.append(el(doc, "div", "mg-empty cp-warn", "This ComfyUI has none of the node packs this node's workflows need: take a workflow of your own.")); return; }
            // The first one is the default: a node that never picked runs it (and keeps no `workflow`).
            for (const w of list) wf.append(opt(w.id === got.choice ? "" : w.id, `${w.label}${w.api ? " · API" : ""}${w.missing && w.missing.length ? " · downloads its model first" : ""}`));
            if (own) wf.append(opt("custom", `Own workflow: ${own.name}`));
            const cur = C.EX.usesCustom(n) ? "custom" : n.workflow && n.workflow !== got.choice && list.some((w) => w.id === n.workflow) ? n.workflow : "";
            wf.value = cur;
            wf.title = "The workflow (the model) this node runs";
            wf.onchange = () => mutate(() => {
                if (wf.value) n.workflow = wf.value;
                else if (n.workflowSettings?.[got.choice]) n.workflow = got.choice;
                else delete n.workflow;
                delete n.models;
            }, { structure: false });
            pane.append(field("workflow", wf));
            const item = list.find((w) => w.id === got.using);
            if (item?.text) {
                const text = el(doc, "textarea", "cp-text");
                text.rows = 2;
                text.required = true;
                text.placeholder = item.text;
                text.value = n.text ?? n.prompt ?? "";
                text.onchange = () => mutate(() => { n.text = text.value.trim(); }, { structure: false });
                pane.append(field("text", text));
            }
            for (const group of got.settings || []) {
                for (const spec of group.settings) {
                    const key = got.using;
                    const value = n.workflowSettings?.[key]?.[group.ref]?.[spec.name] ?? spec.value;
                    const set = (v) => mutate(() => {
                        n.workflow = key; // Keep these controls tied to this workflow even if the default changes.
                        const settings = (n.workflowSettings ??= {})[key] ??= {};
                        (settings[group.ref] ??= {})[spec.name] = v;
                    }, { structure: false });
                    let input;
                    if (spec.kind === "combo") {
                        input = el(doc, "select", "mg-btn");
                        for (const choice of spec.options) input.append(opt(choice, choice));
                        input.value = value;
                        input.onchange = () => set(input.value);
                    } else if (spec.kind === "bool") {
                        input = el(doc, "input");
                        input.type = "checkbox";
                        input.checked = value;
                        input.onchange = () => set(input.checked);
                    } else if (spec.kind === "text") {
                        input = el(doc, "input");
                        input.value = value;
                        input.onchange = () => set(input.value);
                    } else {
                        input = numInput(value, spec.step || (spec.kind === "int" ? 1 : 0.01), (v) => {
                            if (v !== null) set(Math.max(spec.min ?? -Infinity, Math.min(spec.max ?? Infinity,
                                spec.kind === "int" ? Math.round(v) : v)));
                        }, spec);
                    }
                    input.title = group.title;
                    pane.append(field(spec.name, input));
                }
            }
        }
        const ins = got.inputs || [];
        if (!ins.length) {
            pane.append(el(doc, "div", "mg-empty", "This workflow has no model files to pick (an API model, or one the node pack chooses)."));
            return;
        }
        for (const m of ins) {
            const sel = el(doc, "select", "mg-btn cp-ai-model");
            sel.dataset.key = m.key;
            sel.append(opt("", `workflow's own (${m.value}${m.found ? "" : ", not here"})`));
            for (const f of m.options || []) sel.append(opt(f, f));
            const cur = (n.models || {})[m.key] || "";
            sel.value = cur;
            if (sel.value !== cur) { sel.append(opt(cur, `${cur} (not here)`)); sel.value = cur; }
            sel.title = `${m.title}: a file of the ${m.folder} models`;
            sel.onchange = () => mutate(() => {
                const ms = n.models && typeof n.models === "object" ? n.models : (n.models = {});
                if (sel.value) ms[m.key] = sel.value; else delete ms[m.key];
                if (!Object.keys(ms).length) delete n.models;
            }, { structure: false });
            pane.append(field(`${m.title}`.slice(0, 28), sel));
        }
    }
    /** A VFX node: what it shows, Render (the workflow over the comp's range, once), Stop, Forget. */
    function vfxKeyOfNode(n) {
        const fl = G.flattenComp(st.comp), f = C.nodeById(fl, fid(n.id)) || C.nodeById(fl, n.id);
        return C.vfxKey(fl, f || n);
    }
    function vfxSection(n) {
        const r = n.results && n.results.file ? n.results : null;
        const busy = st.aiBusy && st.aiBusy.has(fid(n.id));
        const note = (st.vfxNotes && st.vfxNotes.get(fid(n.id))) || "";
        const line = el(doc, "div", "mg-empty cp-ai cp-vfx");
        const pre = n.prerender === "off" ? "the Read's film as it is" : "what comes in, prerendered to a film first";
        if (!r) line.textContent = `Not rendered yet: it passes its input through. Render runs the LTX-2.5 workflow once over the comp's frames (on ${pre}) and keeps the result beside the comp; the node then reads that back. Slow: minutes, on the GPU.`;
        else {
            const stale = r.key && r.key !== vfxKeyOfNode(n);
            line.textContent = `Rendered: frames ${r.first}–${r.last} read ${String(r.file).split("/").pop()}`
                + (r.width ? ` (${r.width} x ${r.height})` : "") + "; outside them the input passes."
                + (stale ? " Out of date: what comes in, or the settings, changed since. Render again to update it." : "");
            if (stale) line.classList.add("cp-warn");
        }
        pane.append(line);
        if (note) pane.append(el(doc, "div", "mg-empty cp-vfx-note", note));
        const row = el(doc, "div", "mg-prop cp-btnrow");
        row.append(el(doc, "span", "mg-sw", ""), el(doc, "label", "", "render"),
            btn(busy ? "Rendering…" : (r ? "Render again" : "Render"), "Run the workflow over the comp's frames and keep the result beside the comp", () => { if (!busy && o.vfxRun) o.vfxRun(fid(n.id)); }),
            btn("Stop", "Stop the run (what ComfyUI has queued for it is cancelled)", () => { if (busy && o.vfxStop) o.vfxStop(fid(n.id)); }),
            btn("Forget", "Take the result off the node (the files stay)", () => { if (r) mutate(() => { delete n.results; }, { structure: false }); }));
        pane.append(row);
    }
    function paneBody(n, t, first) {
        const w3 = C.warnings3d(gc())[n.id];
        if (w3) pane.append(el(doc, "div", "mg-empty cp-warn cp-warn3d", w3));
        if (n.type === "sticky") {
            const ta = el(doc, "textarea"); ta.value = n.text || ""; ta.rows = 4; ta.style.width = "100%";
            ta.onchange = () => mutate(() => { n.text = ta.value; }, { structure: false });
            pane.append(field("note", ta));
        }
        if (n.type === "group") {
            const inside = (n.nodes || []).filter((x) => !G.PASSING.has(x.type) && !G.GRAPH_ONLY.has(x.type)).length;
            const row = el(doc, "div", "mg-prop");
            row.append(el(doc, "label", "", "group"),
                btn("Open", "The graph inside it (Ctrl+Enter, or double-click the node)", () => openGroup(n.id)),
                btn("Save as tool…", "Keep it in the tool library (Tab menu, Tools) for every comp on this machine", () => saveTool(n)),
                btn("Take apart", "Its nodes back into this graph (Ctrl+Shift+G)", () => { select([n.id]); ungroupSel(); }));
            pane.append(row, el(doc, "div", "mg-empty", `${inside} node(s) inside, ${C.inputsOf(n).length} input(s). Disabled, it passes its first input.`));
        }
        if (n.type === "dot") pane.append(el(doc, "div", "mg-empty", "A Dot passes its picture on: a bend in a wire."));
        if (n.type === "backdrop") pane.append(el(doc, "div", "mg-empty", "Dragging its label moves it and the nodes on it; its corner sizes it."));
        if (n.type === "group_input") pane.append(el(doc, "div", "mg-empty", `What comes into the group's input ${(n.index ?? 0) + 1}. Its name is the port's name.`));
        if (!["output", "dot", "backdrop", "sticky", "group_input", "group_output"].includes(n.type)) {
            const dis = el(doc, "input"); dis.type = "checkbox"; dis.checked = !!n.disable;
            dis.onchange = () => mutate(() => { if (dis.checked) n.disable = true; else delete n.disable; });
            pane.append(field("disable", dis));
        }
        const ps = Object.entries(t.params);
        // In a comp with views: this view's own settings, if split off (rows then read and write those).
        const vs = C.viewsOf(st.comp), eye = eyeNow();
        const sp = vs.length && ps.length && !NO_SPLIT.has(n.type) ? splitTarget(n) : null;
        if (sp) splitIds.set(n.id, sp); else splitIds.delete(n.id);
        if (vs.length && ps.length && !NO_SPLIT.has(n.type)) {
            const row = el(doc, "div", "mg-prop cp-split" + (sp ? " on" : ""));
            row.append(el(doc, "span", "mg-sw", ""), el(doc, "label", "", "view"));
            row.append(el(doc, "span", "cp-splitnote", sp ? `own settings in ${eye}` : `the same in every view`));
            row.append(sp ? btn("Join", `Take ${eye}'s own settings away: every view the same again`, () => unsplit(n))
                : btn("Split", `Give ${eye} settings of its own (a copy of these, changed only in ${eye})`, () => splitOff(n)));
            pane.append(row);
        }
        const pn = sp || n;
        // The mask's channel and invert only matter with something in the mask input.
        // With a mask wired in: its channel. Without: a channel of what comes in (mask_in), "none" by default.
        const mi = C.maskIndex(n.type), masked = mi >= 0 && !!n.inputs[mi];
        const ownMask = mi >= 0 && !masked && n.mask_in && n.mask_in !== "none";
        const maskShown = (p) => (p === "mask_channel" ? masked : p === "mask_in" ? mi >= 0 && !masked : p === "mask_invert" ? masked || ownMask : true);
        if (n.type === "colorcorrect") {
            ccSection(pn, t.params);
            for (const [p, d] of ps) if ((p === "mask_channel" || p === "mask_in" || p === "mask_invert") && maskShown(p)) pane.append(paramRow(pn, p, d));
        } else if (n.type === "shuffle") {
            shuffleSection(pn);
            for (const [p, d] of ps) if (!SHUFFLE_OWN.has(p) && maskShown(p)) pane.append(paramRow(pn, p, d));
        } else for (const [p, d] of ps) if (!d.workflowOnly && d.kind !== "roto" && d.kind !== "ai" && d.kind !== "grainprofile" && d.kind !== "strokes" && !WUI.OWN_KINDS.has(d.kind) && maskShown(p) && (!d.only || d.only(pn))) pane.append(paramRow(pn, p, d));
        // A pinned view (propsSel) does not mount the picture's tools: they draw on the first panel's top node,
        // and mounting them here would take them off it (and Paint's stroke list with it).
        if (n.type === "paint") {
            if (propsSel) pane.append(el(doc, "div", "mg-empty", "Strokes are painted in the first Parameters panel."));
            else paintTool.section(n, pane, first);
        }
        if (WUI.draws(n.type)) WUI.section(wctx(), n);
        if (n.type === "cdl") cdlSection(n, t.params);
        if (n.type === "grain" || n.type === "degrain" || n.type === "regrain") grainSection(n);
        if (n.type === "cache") cacheSection(n);
        if (C.EX.AI_KINDS[n.type]) aiSection(n);
        if (C.EX.VFX_KINDS[n.type]) vfxSection(n);
        if (n.type === "camera3d" && o.importCamera) {
            const row = el(doc, "div", "mg-prop cp-camimport");
            row.append(el(doc, "span", "mg-sw", ""), el(doc, "label", "", "import"));
            const take = (kind) => o.importCamera(kind, pn).then((got) => {
                if (!got || !got.tracks) return;
                mutate(() => CI.applyCameraKeys(pn, got.tracks), { structure: false });
                toast(`Camera keys from ${got.from || "the file"}: ${got.frames} frames`, "success");
            }).catch((e) => toast("No camera taken: " + (e.message || e), "warn"));
            row.append(btn("3D shot…", "Keys from a camera of a shot open in a 3D tab: where it stands, its turn and its lens, frame by frame", () => take("scene")),
                btn("File…", "Keys from a camera text file (.chan): frame, translate x y z, rotate x y z, vertical field of view", () => take("file")));
            pane.append(row);
        }
        if (n.type === "roto") {
            if (first && !propsSel) rotoSection(n);
            else pane.append(el(doc, "div", "mg-empty", propsSel ? "The shapes are drawn in the first Parameters panel."
                : "The shapes are drawn in the panel on top: click this node in the graph to bring it there."));
        }
        if (first && !propsSel && n.type !== "roto" && o.roto && o.roto.unmount) o.roto.unmount();
        if (n.type === "read" || n.type === "deepread") {
            const line = el(doc, "div", "mg-empty", "…");
            pane.append(line);
            if (o.sourceInfo) o.sourceInfo(C.viewNode(n, eyeNow())).then((inf) => {
                line.textContent = !inf || inf.kind === "missing" ? "No such file (yet)." : inf.kind === "refused" ? "Not in the folders the viewer may read."
                    : (inf.kind === "still" ? "A still picture." : `${inf.kind === "video" ? "A film" : inf.kind === "comp" ? "A comp (its Output, rendered)" : "A sequence"}: frames ${inf.first}–${inf.last}${inf.fps ? ` at ${r3(inf.fps)} fps` : ""}.`)
                    + (inf.gaps ? ` ${inf.gaps} frame${inf.gaps > 1 ? "s" : ""} missing in it.` : "")
                    + (inf.timecode ? ` Timecode ${inf.timecode}.` : "") + (n.local ? " Reads its local copy." : "")
                    + (n.type === "read" ? (C.readSize(n) ? ` ${C.readSize(n)[0]} × ${C.readSize(n)[1]} (its own size).` : "") : "")
                    + (n.type === "read" ? ` ${readColourLine(n)}` : "");
                // The size the file says: the node keeps it (a Read is its file's own size).
                if (n.type === "read" && inf && inf.width >= 1 && inf.height >= 1) learnReadSize(n, inf.width, inf.height);
            }).catch(() => { line.textContent = ""; });
        }
        if (n.type === "write") {
            if (n.save_in === "Shot context") {
                const ctx = o.writeContext?.();
                const folder = ctx?.shot ? [ctx.base, ctx.sequence, ctx.shot].filter(Boolean).join("/") : "imageviewer";
                pane.append(el(doc, "div", "mg-empty", `${ctx?.shot ? "" : "No shot selected. "}output/${folder}/comps · next version of ${n.name || n.id}`));
            }
            const f0 = Number.isFinite(n.first) ? n.first : 0, f1 = Number.isFinite(n.last) ? n.last : fmt().frames - 1, h = n.handles || 0;
            const base = Number.isFinite(n.first_number) ? n.first_number : 1001;
            pane.append(el(doc, "div", "mg-empty", `Writes comp frames ${f0 - h}–${f1 + h} as files ${base + f0 - h}–${base + f1 + h}`
                + `${h ? ` (${h} handle${h > 1 ? "s" : ""} each side)` : ""}. Render Write nodes… (the File menu) writes them all.`));
            if (o.renderWrites) pane.append(field("", btn("Render this Write…", "Render only this Write node", () => doWrites([n.id]))));
        }
        if (o.metadata && (n.type === "read" || n.type === "write" || n.type === "metadata")) {
            const box = el(doc, "div", "cp-meta");
            const show = btn("Show metadata", "What this node's picture carries at the playhead: the footage's header, and what Metadata nodes set", async () => {
                show.disabled = true;
                try {
                    const md = await o.metadata(n.id, st.frame);
                    const keys = Object.keys(md || {}).sort();
                    box.replaceChildren(...(keys.length ? keys.map((k) => { const r = el(doc, "div", "cp-meta-row"); r.append(el(doc, "span", "cp-meta-k", k), el(doc, "span", "cp-meta-v", String(Array.isArray(md[k]) ? md[k].join(", ") : md[k]))); return r; })
                        : [el(doc, "div", "mg-empty", "No metadata.")]));
                } catch (e) { box.replaceChildren(el(doc, "div", "mg-empty", "Not read: " + (e.message || e))); }
                show.disabled = false;
            });
            pane.append(field("metadata", show), box);
        }
        if (n.type === "output") pane.append(el(doc, "div", "mg-empty", "What the comp renders: Render… writes it by the export rule, into the History and onto the ComfyUI canvas."));
        // (No "keys" row here any more: the curve editor and the timeline show and edit a node's
        // keys, so a second list of them in the Properties was only a place to be out of date.)
    }

    // ── layers (the same graph as a stack, on a timeline) ────────────────────
    // Layers reads the comp's own graph, whatever group the Node Graph is in; a press in it goes back to the top.
    const topNode = (id) => C.nodeById(st.comp, id);
    layers.addEventListener("pointerdown", () => {
        if (!st.scope.length) return;
        st.scope = []; st.sel = []; st.graph.fitted = false;
        refresh(["graph", "props"]);
    }, true);
    // A row per layer: its switches and Merge on the left, on the right its bar - from its in to its out, the
    // Merge's `in` / `out` - over the footage a Read has, and its keys. A layer unfolds into a row per animated
    // param of its nodes (the Merge and its A branch), each key a diamond. Bars: drag the middle to slide the
    // layer (its keys and footage along), an end to trim it. Diamonds: click / Shift / Ctrl as the 3D view,
    // a box on empty lanes, drag to move, Del, `,` / `.`, right-click for the ease. The keys move through
    // Motion's moveKeys (mgModel.moveKeysMany), the bar's arithmetic is keyLanes'.
    const LT_LABEL = 320;
    const ltK = () => {
        const avail = Math.max(160, (lscroll.clientWidth || 600) - LT_LABEL - 24);
        return (avail / Math.max(1, fmt().frames)) * st.lt.zoom;
    };
    const ltFrameAt = (ev) => {
        const r = lscroll.getBoundingClientRect();
        return (ev.clientX - r.left - lscroll.clientLeft + lscroll.scrollLeft - LT_LABEL) / ltK();
    };
    let ltPh = null, ltDragging = false, ltMenuEl = null;
    const footInfo = new Map();   // a Read's file -> what it is ({kind, first, last}), asked once
    function footOf(n) {
        if (!n || n.type !== "read" || !n.file || !o.sourceInfo) return null;
        if (!footInfo.has(n.file)) {
            footInfo.set(n.file, null);
            o.sourceInfo(n).then((inf) => { footInfo.set(n.file, inf || null); if (inf && inf.kind !== "still") renderLayers(); }).catch(() => {});
        }
        const inf = footInfo.get(n.file);
        if (!inf || (inf.kind !== "video" && inf.kind !== "sequence")) return null;
        const a = n.offset || 0;
        return { in: a, out: a + Math.max(1, (inf.last ?? 0) - (inf.first ?? 0) + 1) };
    }
    function ltPlayhead() {
        if (!ltPh || !st.comp) return;
        const x = st.frame * ltK();
        ltPh.style.left = LT_LABEL + x + "px";
        if (ltPh._grip) ltPh._grip.style.left = x + "px";
        if (ltPh._label) ltPh._label.textContent = "frame " + st.frame;
    }
    /** The params of a node with keys, in its table's order. */
    const animated = (n) => Object.keys(n.tracks || {}).filter((p) => (n.tracks[p] || []).length)
        .sort((a, b) => Object.keys(C.NODE_TYPES[n.type].params).indexOf(a) - Object.keys(C.NODE_TYPES[n.type].params).indexOf(b));
    const keyOf = (s) => { const n = topNode(s.id); return n && (n.tracks?.[s.prop] || []).find((k) => k.f === s.f); };
    function ltCloseMenu() { if (ltMenuEl) { ltMenuEl.remove(); ltMenuEl = null; } }

    /** Where the Layers start (model.layerRoot): what the Output reads, else what is looked at / the largest loose tree. */
    const ltRoot = () => C.layerRoot(st.comp, st.view && C.nodeById(st.comp, st.view) ? st.view : null);
    const ltStack = () => { const r = ltRoot(); return r.loose ? C.layerStack(st.comp, r.id) : C.layerStack(st.comp); };
    /** Before a layer edit: layers shown from a node the Output does not read yet are wired into the Output. */
    function adoptLoose() {
        const r = ltRoot();
        if (!r.loose || !r.id) return false;
        const out = C.nodeById(st.comp, st.comp.output) || C.addNode(st.comp, C.makeNode(st.comp, "output", { x: C.nodeById(st.comp, r.id).x, y: C.nodeById(st.comp, r.id).y + 140 }));
        if (!st.comp.output) st.comp.output = out.id;
        out.inputs[0] = r.id;
        return true;
    }
    function renderLayers() {
        if (!st.comp || ltDragging) return;
        ltCloseMenu();
        const root = ltRoot();
        const L = ltStack();
        const selIdx = L.findIndex((l) => l.merge && (st.sel.includes(l.merge) || l.chain.some((id) => st.sel.includes(id))));
        const ex = (st.lt.zoom).toFixed(st.lt.zoom < 10 ? 1 : 0);
        lbarEl.replaceChildren(
            btn("+ Footage…", "A new layer on top: a picture, a film or a sequence", () => o.pickFile && o.pickFile((path) => mutate(() => { adoptLoose(); st.sel = [C.addLayer(st.comp, C.makeNode(st.comp, "read", { file: path })).source.id]; }))),
            btn("+ Solid", "A new layer on top: a colour", () => mutate(() => { adoptLoose(); st.sel = [C.addLayer(st.comp, C.makeNode(st.comp, "constant", { color: [1, 1, 1, 1], name: "Solid" })).source.id]; })),
            btn("▲", "Move the selected layer up", () => { if (selIdx > 0) mutate(() => { adoptLoose(); C.moveLayer(st.comp, selIdx, -1); }); }),
            btn("▼", "Move the selected layer down", () => { if (selIdx >= 0) mutate(() => { adoptLoose(); C.moveLayer(st.comp, selIdx, 1); }); }),
            btn("🗑", "Delete the selected layer", () => { if (selIdx >= 0) mutate(() => { adoptLoose(); C.removeLayer(st.comp, selIdx); st.sel = []; }); }));
        const zoom = el(doc, "span", "cp-lzoom");
        zoom.append(btn("−", "Zoom out (Ctrl + wheel)", () => ltZoom(st.lt.zoom / 1.5)), el(doc, "span", "cp-lzx", `${ex}×`),
            btn("+", "Zoom in (Ctrl + wheel)", () => ltZoom(st.lt.zoom * 1.5)), btn("Fit", "The whole comp in the panel", () => ltZoom(1)));
        lbarEl.append(zoom);

        const keepL = lscroll.scrollLeft, keepT = lscroll.scrollTop;
        const k = ltK(), F = fmt().frames, W = F * k + 14;
        const inner = el(doc, "div", "cp-lt-in");
        inner.style.width = LT_LABEL + W + "px";
        const row = (cls) => {
            const r = el(doc, "div", cls), lab = el(doc, "div", "cp-ltl"), tr = el(doc, "div", "cp-ltrack");
            lab.style.width = LT_LABEL + "px"; tr.style.width = W + "px";
            r.append(lab, tr); inner.append(r);
            return { r, lab, tr };
        };
        const at = (f) => f * k + "px";
        // the ruler: frames, the comp's end, the playhead's grip; press or drag in it to move time
        const ru = row("cp-lruler");
        ru.lab.textContent = "frame " + st.frame;
        const rulerLab = ru.lab;
        ru.tr.dataset.lt = "ruler";
        for (let f = 0, step = KL.rulerStep(k); f <= F; f += step) { const t = el(doc, "div", "cp-ltick", String(f)); t.style.left = at(f); ru.tr.append(t); }
        const dia = (track, f, keys, agg) => {
            const one = keys.length === 1 ? keyOf(keys[0]) : null;
            const ease = one ? one.ease : null;
            const d = el(doc, "div", "kl-dia" + (agg ? " agg" : "") + (KL.allPicked(st.lkeys, keys) ? " sel" : "") + (ease === "linear" ? " lin" : ease === "hold" ? " hold" : ""));
            d.style.left = at(f);
            d._keys = keys;
            d.title = agg ? `frame ${f}: ${keys.length} key(s)` : `${keys[0].prop} @ ${f}${one ? ` · ${ease || "smooth"}` : ""}`;
            track.append(d);
            return d;
        };
        if (!L.length) inner.append(el(doc, "div", "cp-note", "The comp has no picture yet. Add footage here, or drop it onto the Node graph."));
        else if (root.loose) {
            const rn = topNode(root.id);
            const note = el(doc, "div", "cp-note cp-loose", `Nothing is wired into the Output yet: these are the layers that lead to ${rn.name || C.sourceName(rn) || rn.id}. `);
            note.append(btn("Wire into the Output", "The Output reads this node from now on (one undo step)", () => mutate(() => { adoptLoose(); })));
            inner.append(note);
        }
        L.forEach((l, i) => {
            const m = l.merge ? topNode(l.merge) : null;
            const src = l.source ? topNode(l.source) : null;
            const openKey = l.merge || "bg";
            const keys = C.layerKeys(st.comp, l);
            const isSel = i === selIdx || (!m && l.chain.some((id) => st.sel.includes(id)));
            const r = row("cp-lrow" + (isSel ? " sel" : "") + (m && m.disable ? " off" : ""));
            r.r.dataset.layer = openKey;
            const tw = el(doc, "span", "cp-ltw", keys.length ? (st.lt.open.has(openKey) ? "▾" : "▸") : "");
            tw.title = keys.length ? "Show / hide the layer's animated params" : "";
            tw.onclick = (e) => { e.stopPropagation(); if (!keys.length) return; if (st.lt.open.has(openKey)) st.lt.open.delete(openKey); else st.lt.open.add(openKey); renderLayers(); };
            const eye = el(doc, "span", "mg-ic" + (m && m.disable ? "" : " on"), "👁");
            eye.title = m ? "Show / hide the layer (its Merge's disable)" : "The background is always there";
            eye.onclick = (e) => { e.stopPropagation(); if (m) mutate(() => { if (m.disable) delete m.disable; else m.disable = true; }); };
            const sw = el(doc, "span", "cp-swatch");
            sw.style.background = src ? CAT_COLOR[C.NODE_TYPES[src.type].cat] : "#666";
            const kind = el(doc, "span", "cp-lkind", KIND_ICON[l.kind]); kind.title = l.kind;
            r.lab.append(tw, eye, sw, kind, el(doc, "span", "cp-lname", l.name));
            if (l.chain.length > 1) r.lab.lastChild.title = l.chain.map((id) => topNode(id).name || id).join(" ← ");
            if (m) {
                const op = el(doc, "select");
                for (const x of C.MERGE_OPS) op.append(new Option(x, x));
                op.value = m.operation || "over";
                op.onclick = (e) => e.stopPropagation();
                op.onchange = () => mutate(() => { m.operation = op.value; });
                const mix = el(doc, "input"); mix.type = "number"; mix.min = 0; mix.max = 1; mix.step = 0.05; mix.value = r3(C.paramAt(m, "mix", st.frame));
                mix.title = "Opacity (the Merge's mix)";
                mix.onclick = (e) => e.stopPropagation();
                mix.onchange = () => { const v = parseFloat(mix.value); if (Number.isFinite(v)) mutate(() => Mo.setProp(keyHost(), m, "mix", Math.max(0, Math.min(1, v)), st.frame), { structure: false }); };
                r.lab.append(op, mix);
            }
            r.lab.onclick = () => select(l.source ? [l.source] : l.chain.slice(0, 1));
            // the lane: the footage there is, the bar, the keys
            r.tr.dataset.lt = "lane";
            const foot = footOf(src);
            if (foot) { const fb = el(doc, "div", "kl-foot"); fb.style.left = at(foot.in); fb.style.width = (foot.out - foot.in) * k + "px"; fb.title = "The footage"; r.tr.append(fb); }
            if (m) {
                const rg = C.layerRange(st.comp, l.merge);
                const b = el(doc, "div", "kl-bar" + (isSel ? " sel" : "") + (m.disable ? " off" : ""));
                b.style.left = at(rg.in); b.style.width = Math.max(3, (rg.out - rg.in) * k) + "px";
                b.title = `${l.name}: frames ${rg.in}–${rg.out - 1} · drag to slide, an end to trim; [ and ] trim to the playhead`;
                b._layer = l;
                r.tr.append(b);
            } else {
                const bg = el(doc, "div", "cp-lbg"); bg.style.left = "0px"; bg.style.width = F * k + "px"; r.tr.append(bg);
            }
            const byF = new Map();
            for (const kk of keys) { if (!byF.has(kk.f)) byF.set(kk.f, []); byF.get(kk.f).push(kk); }
            for (const [f, ks] of byF) dia(r.tr, f, ks, true);
            if (!st.lt.open.has(openKey)) return;
            for (const id of C.layerNodes(st.comp, l)) {
                const n = topNode(id);
                for (const p of animated(n)) {
                    const sr = row("cp-lsub");
                    sr.lab.textContent = `${n.name || n.id} · ${p}`;
                    sr.lab.title = `${C.NODE_TYPES[n.type].label} ${n.name || n.id}: ${p}`;
                    sr.tr.dataset.lt = "lane";
                    for (const kk of n.tracks[p]) dia(sr.tr, kk.f, [{ id, prop: p, f: kk.f }], false);
                }
            }
        });
        // Reads that are in the graph but in no layer yet: a row each, with the footage they have and a way in.
        for (const id of C.looseSources(st.comp, L)) {
            const n = topNode(id);
            const r = row("cp-lrow cp-lloose" + (st.sel.includes(id) ? " sel" : ""));
            r.r.dataset.loose = id;
            const add = btn("+ layer", "Not in the picture yet: put it on top as a layer (a Merge over what the Output reads)", (e) => { if (e && e.stopPropagation) e.stopPropagation(); mutate(() => { adoptLoose(); C.layerFrom(st.comp, id); st.sel = [id]; }); });
            const sw = el(doc, "span", "cp-swatch"); sw.style.background = CAT_COLOR[C.NODE_TYPES[n.type].cat];
            const nm = el(doc, "span", "cp-lname", n.name || C.sourceName(n)); nm.title = "In the Node graph, not wired into the comp yet";
            r.lab.append(el(doc, "span", "cp-ltw", ""), sw, nm, add);
            r.lab.onclick = () => select([id]);
            r.tr.dataset.lt = "lane";
            const foot = footOf(n);
            if (foot) { const fb = el(doc, "div", "kl-foot"); fb.style.left = at(foot.in); fb.style.width = (foot.out - foot.in) * k + "px"; fb.title = "The footage"; r.tr.append(fb); }
        }
        // the comp's end down every lane
        const end = el(doc, "div", "cp-lend"); end.style.left = LT_LABEL + F * k + "px"; inner.append(end);
        ltPh = el(doc, "div", "cp-lt-ph"); inner.append(ltPh);
        ltPh._grip = el(doc, "div", "cp-lt-grip"); ru.tr.append(ltPh._grip); ltPh._label = rulerLab;
        lscroll.replaceChildren(inner);
        ltPlayhead();
        lscroll.scrollLeft = keepL; lscroll.scrollTop = keepT;
    }

    function ltZoom(z, aboutX = null) {
        const before = ltK();
        const x = aboutX ?? lscroll.clientWidth / 2;
        const f = (x - LT_LABEL + lscroll.scrollLeft) / before;
        st.lt.zoom = Math.max(1, Math.min(64, z));
        renderLayers();
        lscroll.scrollLeft = Math.max(0, f * ltK() + LT_LABEL - x);
    }
    lscroll.addEventListener("wheel", (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const r = lscroll.getBoundingClientRect();
        ltZoom(st.lt.zoom * (e.deltaY < 0 ? 1.25 : 1 / 1.25), e.clientX - r.left);
    }, { passive: false });

    /** A drag held by the scroller (never replaced): `move(ev)` on every move, `up(ev, moved)` at the end. */
    function ltHold(e, move, up) {
        const id = e.pointerId;
        try { lscroll.setPointerCapture(id); } catch (_) { /* gone already */ }
        let moved = false;
        const x0 = e.clientX, y0 = e.clientY;
        const onMove = (ev) => {
            if (ev.pointerId !== id) return;
            if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 3) return;
            moved = true;
            move(ev);
        };
        const onUp = (ev) => {
            if (ev.pointerId !== id) return;
            for (const [t, f] of [["pointermove", onMove], ["pointerup", onUp], ["pointercancel", onUp]]) lscroll.removeEventListener(t, f);
            try { lscroll.releasePointerCapture(id); } catch (_) { /* released */ }
            up(ev, moved);
        };
        lscroll.addEventListener("pointermove", onMove);
        lscroll.addEventListener("pointerup", onUp);
        lscroll.addEventListener("pointercancel", onUp);
    }
    /** An edit that follows the pointer: rebuilt from the comp at the press each move, one undo step. */
    function ltLive() {
        const base = JSON.stringify(st.comp);
        let pushed = false;
        return {
            apply(fn) {
                if (!pushed) { st.hist.push(st.comp); pushed = true; }
                st.comp = JSON.parse(base);
                fn();
                st.dirty = true;
                ltDragging = false; renderLayers(); ltDragging = true;
                queueRender(); renderOverlay();
            },
            get pushed() { return pushed; },
        };
    }
    function ltEnd(pushed) {
        ltDragging = false;
        if (pushed) { refresh(); if (o.onComp) o.onComp(); } else renderLayers();
    }

    lscroll.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || !st.comp) return;
        const t = e.target;
        if (ltMenuEl && e.composedPath().includes(ltMenuEl)) return;
        ltCloseMenu();
        if (t.closest(".cp-ltl")) return;                  // the label's own clicks
        const d = t.closest(".kl-dia"), b = t.closest(".kl-bar"), lane = t.closest(".cp-ltrack");
        if (!lane) return;
        e.preventDefault();
        layers.focus({ preventScroll: true });
        const k = ltK();
        if (d) {
            // a diamond: pick (a plain press on a picked one keeps the selection, to drag it), then drag in time
            const mode = KL.pickMode(e);
            if (!(mode === "replace" && KL.allPicked(st.lkeys, d._keys))) st.lkeys = KL.pickKeys(st.lkeys, d._keys, mode);
            const f0 = Math.round(parseFloat(d.style.left) / k);
            renderLayers();
            const sel0 = st.lkeys.map((x) => ({ ...x }));
            const live = ltLive();
            let last = 0;
            ltDragging = true;
            ltHold(e, (ev) => {
                const df = Math.round((ev.clientX - e.clientX) / k);
                if (df === last) return;
                last = df;
                live.apply(() => { st.lkeys = Mo.moveKeysMany((id) => topNode(id), sel0, df); });
            }, (ev, moved) => {
                if (!moved && mode === "replace") setFrame(f0);
                ltEnd(live.pushed);
            });
            return;
        }
        if (b) {
            // a layer bar: select the layer, then slide it or trim an end
            const l = b._layer;
            const r = b.getBoundingClientRect();
            const part = KL.barPart(e.clientX - r.left, r.width);
            const r0 = C.layerRange(st.comp, l.merge), F = fmt().frames;
            const want = l.source ? [l.source] : l.chain.slice(0, 1);
            if (want.length && !(st.sel.length === 1 && st.sel[0] === want[0])) select(want);
            const live = ltLive();
            let last = 0;
            ltDragging = true;
            const snapPx = 6;
            ltHold(e, (ev) => {
                let df = Math.round((ev.clientX - e.clientX) / k);
                // an end (or the start of a slide) lands on the playhead within a few pixels
                const edge = part === "out" ? r0.out : r0.in;
                if (!ev.shiftKey && Math.abs((edge + df - st.frame) * k) < snapPx) df = st.frame - edge;
                if (df === last) return;
                last = df;
                live.apply(() => {
                    if (part === "move") C.slideLayer(st.comp, l, df);
                    else { const nr = KL.barEdit(r0, part, df, { lo: Math.min(0, r0.in), hi: Math.max(F, r0.out) }); C.setLayerRange(st.comp, l.merge, nr.in, nr.out); }
                });
            }, () => ltEnd(live.pushed));
            return;
        }
        if (lane.dataset.lt === "ruler") {
            // time: press or drag along the ruler
            ltDragging = true;
            setFrame(ltFrameAt(e));
            ltHold(e, (ev) => setFrame(ltFrameAt(ev)), () => { ltDragging = false; renderLayers(); });
            return;
        }
        // empty lane: a box picks the diamonds it touches; a click without a move puts time there
        const mode = KL.pickMode(e);
        const before = st.lkeys.slice();
        const inner = lscroll.firstChild;
        const ir = () => inner.getBoundingClientRect();
        const box = el(doc, "div", "kl-box");
        const x0 = e.clientX, y0 = e.clientY;
        ltDragging = true;
        ltHold(e, (ev) => {
            if (!box.isConnected) inner.append(box);
            const R = ir();
            box.style.left = Math.min(x0, ev.clientX) - R.left + "px"; box.style.top = Math.min(y0, ev.clientY) - R.top + "px";
            box.style.width = Math.abs(ev.clientX - x0) + "px"; box.style.height = Math.abs(ev.clientY - y0) + "px";
            const hit = { left: Math.min(x0, ev.clientX), right: Math.max(x0, ev.clientX), top: Math.min(y0, ev.clientY), bottom: Math.max(y0, ev.clientY) };
            const keys = [];
            for (const dd of inner.querySelectorAll(".kl-dia")) {
                const on = KL.boxesMeet(hit, dd.getBoundingClientRect());
                if (on) keys.push(...dd._keys);
            }
            st.lkeys = mode === "replace" ? KL.pickKeys([], keys, "replace") : KL.pickKeys(before, keys, mode === "toggle" ? "add" : mode);
            for (const dd of inner.querySelectorAll(".kl-dia")) dd.classList.toggle("sel", KL.allPicked(st.lkeys, dd._keys));
        }, (ev, moved) => {
            box.remove();
            ltDragging = false;
            if (!moved) { if (mode === "replace") st.lkeys = []; setFrame(ltFrameAt(ev)); }
            renderLayers();
        });
    });
    lscroll.addEventListener("contextmenu", (e) => {
        const d = e.target.closest && e.target.closest(".kl-dia");
        if (!d) return;
        e.preventDefault(); e.stopPropagation();
        if (!KL.allPicked(st.lkeys, d._keys)) { st.lkeys = KL.pickKeys(st.lkeys, d._keys, "replace"); renderLayers(); }
        ltCloseMenu();
        const m = el(doc, "div", "mg-ctx cp-pop");
        const item = (label, fn) => { const it = el(doc, "div", "", label); it.onclick = (ev) => { ev.stopPropagation(); ltCloseMenu(); fn(); }; m.append(it); };
        for (const [ease, label] of [["smooth", "Smooth"], ["auto", "Auto"], ["linear", "Linear"], ["hold", "Hold (stepped)"]]) {
            item(label, () => mutate(() => { for (const s of st.lkeys) { const n = topNode(s.id); if (n) Mo.setEase(n, s.prop, s.f, ease); } }, { structure: false }));
        }
        m.append(el(doc, "hr"));
        item("Delete keys", () => ltDeleteKeys());
        for (const t of ["pointerdown", "mousedown", "click", "dblclick"]) m.addEventListener(t, (ev) => ev.stopPropagation());
        const r = layers.getBoundingClientRect();
        m.style.left = e.clientX - r.left + "px"; m.style.top = e.clientY - r.top + "px";
        layers.append(m);
        ltMenuEl = m;
    });
    function ltDeleteKeys() {
        if (!st.lkeys.length) return;
        mutate(() => { Mo.removeKeysMany((id) => topNode(id), st.lkeys); st.lkeys = []; });
        if (o.onComp) o.onComp();
    }
    /** The timeline's keys, while the Layers panel has the focus. True when the key was its. */
    function ltKey(e) {
        const k = e.key, ctrl = e.ctrlKey || e.metaKey;
        const L = ltStack();
        const cur = L.find((l) => l.merge && (st.sel.includes(l.merge) || l.chain.some((id) => st.sel.includes(id))));
        if ((k === "Delete" || k === "Backspace") && st.lkeys.length) { ltDeleteKeys(); return true; }
        if ((k === "," || k === ".") && st.lkeys.length && !ctrl) {
            const df = (k === "," ? -1 : 1) * (e.shiftKey ? 10 : 1);
            mutate(() => { st.lkeys = Mo.moveKeysMany((id) => topNode(id), st.lkeys, df); }, { structure: false });
            renderLayers();
            return true;
        }
        if (ctrl && k.toLowerCase() === "a") { st.lkeys = L.flatMap((l) => C.layerKeys(st.comp, l)); renderLayers(); return true; }
        if (k === "Escape" && st.lkeys.length) { st.lkeys = []; renderLayers(); return true; }
        if ((k === "[" || k === "]") && cur) {
            // trim to the playhead: the in onto it, or the out just after it (the playhead's frame the last).
            // By the key's character, so a layout that types [ with AltGr works too.
            const r = C.layerRange(st.comp, cur.merge);
            mutate(() => {
                if (k === "[") C.setLayerRange(st.comp, cur.merge, Math.min(st.frame, r.out - 1), r.out);
                else C.setLayerRange(st.comp, cur.merge, r.in, Math.max(st.frame + 1, r.in + 1));
            });
            return true;
        }
        return false;
    }

    // ── time ─────────────────────────────────────────────────────────────────
    function setFrame(f, { fromHost = false } = {}) {
        st.frame = Math.max(0, Math.round(f));
        if (!fromHost && o.onFrame) o.onFrame(st.frame);
        queueRender();
        renderOverlay();
        // A view of its own may show keyed nodes the selection has not: the playhead moves their numbers too.
        if (propsViews.size || (primary() && (Object.keys(primary().tracks || {}).length || primary().type === "roto" || primary().type === "paint"))) renderProps();
        animDraw();
        ltPlayhead();
    }

    // Made in the window the editor is in, and made again when it moves (an observer of another window's
    // elements is not told of their sizes).
    let ro = null;
    function observe() {
        if (ro) ro.disconnect();
        const RO = win().ResizeObserver || (typeof ResizeObserver !== "undefined" ? ResizeObserver : null);
        let ltW = 0;
        ro = RO ? new RO(() => {
            layoutCanvas(); if (!st.graph.fitted) renderGraph();
            // the Layers timeline is laid out to its width: again when that changes (it was hidden at first)
            if (st.comp && lscroll.clientWidth && lscroll.clientWidth !== ltW && !ltDragging) { ltW = lscroll.clientWidth; renderLayers(); }
        }) : null;
        if (ro) { ro.observe(stage); ro.observe(graph); ro.observe(lscroll); }
    }
    observe();
    /** The editor's elements moved into another window (the viewer popped out or back in). */
    function moved() {
        moveGen++;                 // a frame asked of the window left behind may never come
        renderQueued = false;
        observe();
        layoutCanvas();
        queueRender();
    }

    return {
        parts,
        state: st,
        /** The frames of the picture on screen kept in the cache (the timeline's marks). */
        cachedFrames,
        /** How the last picture was made: "cpu", "gpu", "gpu, region" or "kept"; and why the GPU is off, if it is. */
        renderInfo: () => ({ how: lastHow, gpuOff: gpuWhy, region: lastRoi, renderRegion: st.region.on ? st.region.box.slice() : null }),
        setRenderRegion: (on, box) => setRegion(on, box),
        /** Switch the GPU preview on / off (kept in localStorage). */
        setGpu: (on) => { try { localStorage.setItem("imageviewer.comp.gpu", on ? "on" : "off"); } catch (_) { /* not kept */ } gpuWhy = ""; gpuTried = false; queueRender(); },
        /** The 3D renderer up (true) or not to be had (false). */
        engineReady: async () => !!(o.engine3dReady && await o.engine3dReady()),
        /**
         * One Render3D frame as the 3D space draws it, w x h, WITHOUT its bg (the Write job lays that itself):
         * {w, h, data: Float32Array rgba rows top-down, depth: Float32Array} or null. For a Write job (comp_write).
         */
        render3dFrame: (id, f, view, w, h) => render3dFrame(id, f, view, w, h),
        /** Draw the picture again (what a node reads changed elsewhere: a 3D tab's scene, the 3D renderer ready). */
        rerender: () => queueRender(),
        /** The 3D room up (true) or the picture (false); resolves when it is there. */
        setRoom: (on) => setRoom(!!on),
        roomOn: () => !!st.room,
        roomSplit: () => !!st.roomSplit,
        setRoomSplit,
        /** The frames that carry a key on the selected node(s), sorted: the main timeline's key ticks (none selected, none). */
        keyFrames: () => {
            const out = new Set();
            for (const id of st.sel) for (const f of keyFramesOf(node(id))) out.add(f);
            return [...out].sort((a, b) => a - b);
        },
        /** The main timeline's key ticks dragged / double-clicked: the selected nodes' keys on that frame. */
        moveKeysAt,
        deleteKeysAt,
        /** Forget every kept result (a source changed on disk), the Cache nodes' frames in memory too. */
        clearCache: () => { heavy.clear(); heavy.__bytes = 0; frameKeys.clear(); if (frameStore) frameStore.clear(); if (o.onCache) o.onCache(); },
        /** The frames of the picture on screen that Cache nodes above it keep whole (the timeline's other marks). */
        heldFrames,
        /** Cache node `id`: every frame made and kept now (resolves with the frames made); its frames forgotten; its state. */
        cacheFill: (id) => cacheFill(id),
        cacheStop: (id) => { const j = fills.get(id); if (j) j.stop = true; },
        cacheClear: (id) => cacheClear(id),
        cacheState: (id) => cacheState(id),
        /** Render ahead now (the tests; normally after a pause). Resolves with the frames made. */
        renderAhead: () => { if (ahead) { clearTimeout(ahead.t); ahead.stop = true; } const job = { stop: false, gen: renderGen, t: 0 }; ahead = job; return aheadRun(job); },
        setDisplay: (v) => { st.display = v || ""; renderBar(); queueRender(); },
        /** The OCIO transform the picture is shown through (null: the plain sRGB curve). */
        displaySpec: () => displaySpec(),
        /** The OCIO config changed (Settings): its lists asked again, every baked transform forgotten. */
        reloadOcio: () => {
            luts.clear(); lutAsk.clear();
            if (o.ocioInfo) o.ocioInfo().then((info) => { st.ocio = info; if (st.comp) { renderBar(); renderProps(); queueRender(); } }).catch(() => {});
        },
        /** How the picture is looked at: {ev, channel} (either may be left out) - only what is shown. */
        setViewing: (v) => { if (!v) return; let changed = false;
            if (v.ev !== undefined) { const ev = Math.max(-6, Math.min(6, Number(v.ev) || 0)); changed = changed || ev !== st.ev; st.ev = ev; }
            if (v.channel !== undefined) { const c = C.VIEW_CHANNELS.some((x) => x[0] === v.channel) ? v.channel : "rgb"; changed = changed || c !== st.channel; st.channel = c; }
            if (changed) { paintLook(); queueRender(); } },
        load(raw, path) {
            const { comp: c, errors } = C.normalizeComp(raw);
            st.comp = c; st.path = path || ""; st.dirty = false; st.hist = new Mo.History(); st.sel = []; st.view = null;
            st.pick = null; heavy.clear(); heavy.__bytes = 0; frameKeys.clear(); lastPics = null;
            if (o.onCache) o.onCache();
            st.zoom.fit = true; st.graph.fitted = false;
            refresh();
            return { ok: !errors.length, errors };
        },
        comp: () => st.comp,
        isDirty: () => st.dirty,
        /** Saved elsewhere (Save as): nothing left unsaved here. */
        markSaved() { st.dirty = false; renderBar(); },
        setFrame,
        setFormat(patch) { mutate(() => Object.assign(st.comp.format, patch)); if (o.onComp) o.onComp(); },
        refresh: () => refresh(),
        /** The viewer's framing mask changed: draw it again, and light the bar's button. */
        frameMaskChanged: () => { drawFmBtn(); renderOverlay(); },
        relayout() { layoutCanvas(); if (!st.graph.fitted) frameAll(); animDraw(); },
        /** The Curve Editor / Dope Sheet host (imageViewer_compAnim.js). */
        anim: () => anim(),
        moved,
        setRoto,
        node: (id) => node(id) || G.flatNode(st.comp, id),
        stage,
        /** The picture's box in the stage's pixels (x, y, w, h) and the comp's size (cw, ch). */
        // The comp's format on screen (where the Roto tool draws): at the bottom left of the picture shown.
        canvasBox: () => ({ x: st.zoom.x, y: st.zoom.y + (st.comp ? downBy(fmt()) : 0) * st.zoom.s, w: fmt().width * st.zoom.s, h: fmt().height * st.zoom.s, cw: fmt().width, ch: fmt().height }),
        /** The Roto tool is on the picture: the left button is its, not the pan's. */
        setToolOn(on) { st.toolOn = !!on; },
        /** A key the viewer's window saw first (its hotkeys run in the capture phase): handled here when it is the
         *  comp's own - with the focus in the graph, Layers, Properties or the picture. True when it was. */
        handleKey(e) {
            const path = e.composedPath ? e.composedPath() : [];
            if ((path.includes(curvesEl) || path.includes(dopeEl)) && anim().keyDown(e)) return true;
            const part = [graph, layers, props, root].find((p) => path.includes(p));
            if (!part) return false;
            return keyDown(e, part);
        },
        rerender: () => queueRender(),
        /** An AI node's run has a result for frame f (a file relative to the comp): one undo step each. */
        aiResult(id, f, file) { return this.aiResults(id, { [String(f)]: file }); },
        /** The workflows and model files on this machine changed (a download): ask again when Parameters is drawn. */
        forgetAiModels() { if (st.aiModels) st.aiModels.clear(); refresh(["props"]); },
        /** A run's results ({frame: file relative to the comp}, a PNG sequence): ONE undo step for them all. */
        aiResults(id, frames, key0, extra = null) {
            const flat = G.flatNode(st.comp, id), n = flat || node(id);
            if (!n || !frames || !Object.keys(frames).length) return false;
            const fl = G.flattenComp(st.comp), key = key0 || C.aiKey(fl, C.nodeById(fl, id) || n);
            mutate(() => {
                const r = n.results && typeof n.results === "object" ? n.results : (n.results = {});
                for (const [f, file] of Object.entries(frames)) {
                    (r.frames || (r.frames = {}))[String(f)] = file;
                    (r.keys || (r.keys = {}))[String(f)] = key;
                }
                // An AI Workflow node: its further outputs as layers, and the size its picture has.
                if (extra && n.type === "ai_workflow") {
                    for (const [name, fr] of Object.entries(extra.layers || {})) {
                        const L = (r.layers || (r.layers = {}))[name] || (r.layers[name] = {});
                        Object.assign(L, fr);
                    }
                    if (extra.width > 0 && extra.height > 0) { r.width = extra.width; r.height = extra.height; }
                }
            }, { structure: false });
            return true;
        },
        /** A grain profile measured for node `id` (Analyse): kept on it, one undo step. A Grain node getting its
         *  first profile goes to amount 1 (with a profile, amount is a share of the measured grain), unless keyed. */
        grainProfile(id, prof) {
            const flat = G.flatNode(st.comp, id), n = flat || node(id);
            if (!n || !C.EX.GR.isProfile(prof)) return false;
            mutate(() => {
                const first = !C.EX.GR.isProfile(n.profile);
                n.profile = prof;
                if (n.type === "grain" && first && !(n.tracks && n.tracks.amount)) n.amount = 1;
            }, { structure: false });
            return true;
        },
        /** The key an AI node's results are made for now (taken when a run starts: what it was made from). */
        aiKeyNow(id) {
            const flat = G.flatNode(st.comp, id), n = flat || node(id);
            if (!n) return null;
            const fl = G.flattenComp(st.comp);
            return C.aiKey(fl, C.nodeById(fl, id) || n);
        },
        /** Which AI nodes are running (Parameters says so), and how far ({id: "12 / 48"}). */
        setAiBusy(ids, progress) { st.aiBusy = new Set(ids || []); st.aiProgress = progress || {}; refresh(["props"]); },
        /** Forget the workflows and models asked for (the tables changed). */
        aiModelsChanged() { if (st.aiModels) st.aiModels.clear(); refresh(["props"]); },
        /** A VFX node's render is in: its results (one undo step). */
        vfxResult(id, res) {
            const flat = G.flatNode(st.comp, id), n = flat || node(id);
            if (!n) return false;
            const keep = ["file", "offset", "first", "last", "width", "height", "colorspace", "frames", "kind", "prerender", "key"];
            mutate(() => { n.results = Object.fromEntries(keep.filter((k) => res[k] !== undefined).map((k) => [k, res[k]])); }, { structure: false });
            return true;
        },
        /** The key a VFX node's result would be made for now. */
        vfxKeyOf(id) {
            const fl = G.flattenComp(st.comp), n = C.nodeById(fl, id) || node(id);
            return n ? C.vfxKey(fl, n) : "";
        },
        /** How far a VFX node's run is (a line in Parameters; "" clears it). */
        setVfxNote(id, text) {
            const m = st.vfxNotes || (st.vfxNotes = new Map());
            if (text) m.set(id, text); else m.delete(id);
            refresh(["props"]);
        },
        frameAll,
        /** Another view of this graph (a dock instance): fn() is called after every graph render. */
        addGraphView(fn) { graphViews.add(fn); },
        removeGraphView(fn) { graphViews.delete(fn); },
        /** The graph's menus and bar actions, opened in another view's element (imageViewer_compGraphView.js). */
        graphMenus: {
            context(e, gx, hostEl) { menuGraph = hostEl; try { graphContextMenu(e, gx, hostEl); } finally { menuGraph = graph; } },
            add(hostEl, at) { menuGraph = hostEl; try { tabMenu(at || { left: 6, top: 34 }); } finally { menuGraph = graph; } },
            close() { closeMenus(); },
            grid(patch) { setGrid(patch); },
            gridState: () => st.grid,
            align(anchorEl) { return popMenu(anchorEl, alignItems()); },
            /** A or Y held over another view; the gestures they start there (its element, its gxy, its wires). */
            hold(key, code) { hold(key, code); },
            held: () => st.held,
            layoutDrag(e, hostEl, gx) { if (st.sel.filter((id) => node(id)).length >= 2) { layoutDrag(e, hostEl, gx); return true; } return false; },
            cutDrag(e, hostEl, gx, wiresEl) { cutDrag(e, hostEl, gx, wiresEl); return true; },
            marquee(e, hostEl, gx) { marquee(e, hostEl, gx); return true; },
            remove() { removeSel(); },
            disable() { toggleDisable(); },
            /** A single-key node hotkey pressed in another view: true when it dropped a node. */
            nodeKey(e) { const t = HK.nodeTypeForKey(e, C.NODE_TYPES); if (!t) return false; addNodeAt(t); return true; },
            keys(hostEl) { menuGraph = hostEl; try { keysOverlay(hostEl); } finally { menuGraph = graph; } },
        },
        /** Another view of the props bin (a dock instance of Parameters): fn() is called after every props render. */
        addPropsView(fn) { propsViews.add(fn); },
        removePropsView(fn) { propsViews.delete(fn); },
        /** The props bin drawn into another element: ``ids`` the nodes it shows, the last on top (null: the selection). */
        renderPropsInto: (hostEl, ids) => renderPropsInto(hostEl, ids),
        select: (ids) => select(ids),
        selection: () => st.sel.slice(),
        addNodeAt: (type, at) => addNodeAt(type, at),
        duplicate: () => duplicateSel(), copy: () => copySel(), paste: (opts) => pasteClip(opts || {}),
        selected: () => primary(),
        view: (id) => setView(id),
        /** Several nodes' fields changed as ONE undo step: {id: {field: value | undefined}} (undefined deletes it). */
        setNodes(patches) {
            mutate(() => {
                for (const [id, patch] of Object.entries(patches || {})) {
                    const n = node(id);
                    if (!n) continue;
                    for (const [k, v] of Object.entries(patch)) { if (v === undefined || v === null) delete n[k]; else n[k] = v; }
                }
            });
        },
        addNode: (type, extra) => { let n; mutate(() => { const after = primary() && primary().id; const sr = type === "render3d" && after ? C.insertRender3dStarter(gc(), after, extra || {}) : null; n = sr ? sr.render : C.insertNode(gc(), type, after, extra || {}); st.sel = [n.id]; }); return n; },
        undo, redo, save,
        fileMenu: () => fileItems().map(item => item?.sub ? item : item ? {
            label: item[0], run: item[1], disabled: !item[2], keys: item[3],
        } : "-"),
        /** What a picture may cost before it is drawn smaller while moving (ms; tests set it low). */
        setProxyBudget: (ms) => { PROXY_BUDGET_MS = Number(ms) || 0; },
        lastRender: () => ({ ms: lastMs, scale: lastScale, width: canvas.width, height: canvas.height, phases: lastPhases, draws: drawCount }),
        canvas,
        dispose() { if (holdOff) holdOff(); for (const j of fills.values()) j.stop = true; if (st.room && o.room3dClose) o.room3dClose(); st.room = false; if (ro) ro.disconnect(); closeMenus(); infos.clear(); letGo(); },
    };
}
