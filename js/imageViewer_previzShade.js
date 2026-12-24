// imageViewer_previzShade.js
// A simple shader on items of the 3D space, from the panel's side: the Channel Box's
// Shader section, the right-click menus' Shader submenu, and previzSetShade (one undo step).
// The data rules are imageViewer_shadeData.js; the view draws it (imageViewer_view3dShade.js);
// a saved USD stage binds it as a UsdPreviewSurface (usd_io._bind_shade).

import * as S from "./imageViewer_scene3d.js";
import { editShader } from "./imageViewer_shaderEditor.js";
import { SHADE_PRESETS, canShade, shadeOf, setShade } from "./imageViewer_shadeData.js";

const pct = (v) => String(Math.round(v * 100) / 100);

export const PrevizShadeMixin = {
    previzInitShaderPanel() {
        const panel = this.shader3dPanel;
        if (!panel || panel.querySelector(".shader-start")) return;
        const start = panel.ownerDocument.createElement("button");
        start.className = "previz-btn shader-start";
        start.textContent = "Edit selected object's shader";
        start.onclick = () => {
            const item = this.isPrevizTab() && this._previzMeshItem(this._previzSelection);
            if (item && canShade(item)) editShader(this, item);
            else start.textContent = "Select a shape, mesh or model in 3D, then click here";
        };
        panel.append(start);
    },


    /**
     * Put a shader on items (a patch of color / roughness / metalness, merged), or take it off (null).
     * One undo step, or part of a running drag's (previzBeginDrag). Answers the ids changed.
     */
    previzSetShade(ids, patch, { snapshot = true } = {}) {
        const scene = this.previzScene();
        if (!scene) return [];
        const items = (ids || []).map((id) => S.itemById(scene, id)).filter(canShade);
        if (!items.length) return [];
        if (snapshot && !this._previzDragging) this.previzSnapshot(patch === null ? "remove shader" : "shader");
        const changed = items.filter((it) => setShade(it, patch)).map((it) => it.id);
        if (changed.length) this.previzChanged({ reload: true });
        return changed;
    },

    /** The selected items that can take a shader (the Channel Box's targets). */
    _shadeTargets() {
        return (this._cbItems ? this._cbItems() : []).filter(canShade);
    },

    /** The Shader submenu for a right-click on these items, or nothing. */
    _previzShadeMenuEntries(ids) {
        const scene = this.previzScene();
        const items = (ids || []).map((id) => S.itemById(scene, id)).filter(canShade);
        if (!items.length) return [];
        const hit = items.map((it) => it.id);
        const sub = [
            { label: "Blender shader nodes", disabled: items.length !== 1, run: () => editShader(this, items[0]) },
            { label: items.some((it) => it.shade) ? "Simple shader (keep)" : "Simple shader",
              title: "A base colour, a roughness and a metalness in place of the item's own materials",
              run: () => this.previzSetShade(hit, {}) },
            "-",
            ...Object.entries(SHADE_PRESETS).map(([name, look]) => ({ label: name, run: () => this.previzSetShade(hit, { ...look }) })),
            "-",
            { label: "Own materials", disabled: !items.some((it) => it.shade), run: () => this.previzSetShade(hit, null) },
        ];
        return ["-", { label: "Shader", sub }];
    },

    /** The Channel Box's Shader section: on / off and the preset, then colour, roughness, metalness. */
    _cbShadeRows(ui, item, doc, root) {
        if (!canShade(item)) return;
        const t = this._cbGroup(root, "shader", "Shader");
        const row = (label) => {
            const r = Object.assign(doc.createElement("div"), { className: "cb-row" });
            r.append(Object.assign(doc.createElement("span"), { className: "cb-label", textContent: label }));
            t.append(r);
            return r;
        };
        const ids = () => this._shadeTargets().map((it) => it.id);

        const mode = doc.createElement("select");
        mode.className = "cb-val cb-sel cb-shade-mode";
        mode.append(Object.assign(doc.createElement("option"), { value: "own", textContent: "Own materials" }),
                    Object.assign(doc.createElement("option"), { value: "custom", textContent: "Simple shader" }));
        for (const name of Object.keys(SHADE_PRESETS)) mode.append(Object.assign(doc.createElement("option"), { value: name, textContent: name }));
        mode.onchange = () => {
            const v = mode.value;
            this.previzSetShade(ids(), v === "own" ? null : v === "custom" ? {} : { ...SHADE_PRESETS[v] });
        };
        row("Look").append(mode);
        const nodes = Object.assign(doc.createElement("button"), { type: "button", className: "previz-btn",
            textContent: item.blenderGraph ? "Edit nodes" : "Shader nodes" });
        nodes.onclick = () => editShader(this, item);
        row("Blender").append(nodes);
        ui.rows.set("shade:mode", { row: mode.parentElement, input: mode, kind: "shade", field: "mode" });
        if (!item.shade) return;

        const colour = Object.assign(doc.createElement("input"), { type: "color", className: "cb-color cb-shade-color" });
        colour.oninput = () => { this.previzBeginDrag("shader colour"); this.previzSetShade(ids(), { color: colour.value }); };
        colour.onchange = () => this.previzEndDrag();
        row("Base colour").append(colour);
        ui.rows.set("shade:color", { row: colour.parentElement, input: colour, kind: "shade", field: "color" });

        for (const [field, label, cls] of [["roughness", "Roughness", "cb-shade-rough"], ["metalness", "Metalness", "cb-shade-metal"],
            ["transmission", "Transmission", "cb-shade-transmission"], ["clearcoat", "Clearcoat", "cb-shade-coat"],
            ["sheen", "Sheen", "cb-shade-sheen"]]) {
            const r = row(label);
            const slider = Object.assign(doc.createElement("input"), { type: "range", min: "0", max: "1", step: "0.01", className: `cb-shade-slider ${cls}` });
            const num = Object.assign(doc.createElement("input"), { type: "number", min: "0", max: "1", step: "0.05", className: `cb-val ${cls}-num` });
            slider.style.flex = "1";
            slider.style.minWidth = "0";
            num.style.width = "52px";
            slider.oninput = () => { this.previzBeginDrag(`shader ${field}`); this.previzSetShade(ids(), { [field]: Number(slider.value) }); };
            slider.onchange = () => this.previzEndDrag();
            num.onchange = () => this.previzSetShade(ids(), { [field]: Number(num.value) });
            for (const el of [slider, num]) el.addEventListener("pointerdown", (e) => e.stopPropagation());
            r.append(slider, num);
            ui.rows.set(`shade:${field}`, { row: r, input: slider, num, kind: "shade", field });
        }
    },

    /** Fill one Shader row from the item (called by _cbFillValues). */
    _cbShadeFill(r, item, focused) {
        const sh = shadeOf(item);
        if (r.field === "mode") {
            if (focused === r.input) return;
            const match = sh && Object.entries(SHADE_PRESETS).find(([, p]) =>
                p.color === sh.color && Math.abs(p.roughness - sh.roughness) < 1e-3 && Math.abs(p.metalness - sh.metalness) < 1e-3);
            r.input.value = !sh ? "own" : match ? match[0] : "custom";
            return;
        }
        if (!sh) return;
        if (r.field === "color") { if (focused !== r.input) r.input.value = sh.color; return; }
        if (focused !== r.input) r.input.value = String(sh[r.field] || 0);
        if (r.num && focused !== r.num) r.num.value = pct(sh[r.field] || 0);
    },
};
