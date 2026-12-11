// imageViewer_paramGroups.js
// Headings that fold in the Parameters panel for a node whose widgets come in groups (Send to Image
// Viewer, imageViewer_sendGroups.js; Sebastian 2026-12-11). The rows themselves are the panel's own
// (.param-row), only put under a heading; what is folded is kept per group in localStorage
// `imageviewer.viewer.paramGroupFolds`. The Save heading carries where the node will save when the
// workflow names a shot (`node.imageViewerSavePreview`), kept current by syncParamGroupNotes.

import { groupRows } from "./imageViewer_sendGroups.js";

const FOLDS_KEY = "imageviewer.viewer.paramGroupFolds";

function readFolds() {
    try { return JSON.parse(localStorage.getItem(FOLDS_KEY) || "{}") || {}; } catch (e) { return {}; }
}
function writeFold(key, folded) {
    try {
        const f = readFolds();
        if (folded) f[key] = true; else delete f[key];
        localStorage.setItem(FOLDS_KEY, JSON.stringify(f));
    } catch (e) { /* private mode */ }
}

/** Whether the node's rows are drawn in groups. */
export function nodeHasParamGroups(node) {
    return !!(node && node._ivDefNames && typeof node.imageViewerSyncOutputWidgets === "function");
}

/**
 * `rows` = [[name, rowElement]] in the node's widget order. Answers a fragment holding them, under
 * folding headings for a grouped node, else as they are.
 */
export function groupParamRows(node, rows, doc) {
    const frag = doc.createDocumentFragment();
    if (!nodeHasParamGroups(node)) {
        for (const [, el] of rows) frag.appendChild(el);
        return frag;
    }
    const byName = new Map(rows);
    const folds = readFolds();
    for (const g of groupRows(rows.map(([n]) => n))) {
        const box = doc.createElement("div");
        box.className = "param-group" + (folds[g.key] ? " folded" : "");
        box.dataset.group = g.key;
        const head = doc.createElement("div");
        head.className = "param-group-head";
        const note = Object.assign(doc.createElement("span"), { className: "param-group-note" });
        head.append(Object.assign(doc.createElement("span"), { className: "cb-chev" }),
                    Object.assign(doc.createElement("span"), { className: "param-group-title", textContent: g.title }),
                    note);
        head.addEventListener("click", () => {
            box.classList.toggle("folded");
            writeFold(g.key, box.classList.contains("folded"));
        });
        const body = doc.createElement("div");
        body.className = "param-group-body";
        for (const n of g.names) body.appendChild(byName.get(n));
        box.append(head, body);
        frag.appendChild(box);
    }
    syncParamGroupNotes(frag, node);
    return frag;
}

/** The Save heading's note: where the node saves in the workflow's shot. Cheap; run it every tick. */
export function syncParamGroupNotes(root, node) {
    if (!root || !nodeHasParamGroups(node)) return;
    const note = root.querySelector('.param-group[data-group="save"] .param-group-note');
    if (!note) return;
    let text = "";
    try { text = node.imageViewerSavePreview ? node.imageViewerSavePreview() : ""; } catch (e) { text = ""; }
    const want = text ? `→ ${text}` : "";
    if (note.textContent !== want) {
        note.textContent = want;
        note.title = text ? `Saves into the workflow's shot: ${text}…` : "";
    }
}
