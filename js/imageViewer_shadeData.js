// imageViewer_shadeData.js
// A simple shader on an item of the 3D space (pure, no imports): a base colour,
// a roughness and a metalness that replace the item's own materials - a model's
// (everything inside its file), a shape's, an editable mesh's.
//
//   item.shade = { color: "#rrggbb", roughness: 0..1, metalness: 0..1 }
//
// Absent = the item's own materials. The view draws it (imageViewer_view3dShade.js),
// the Channel Box edits it (imageViewer_previzShade.js), and a saved USD stage binds it
// as a UsdPreviewSurface to the item's prim (usd_io.clean_shade / _bind_shade, the same rules).

export const SHADED_KINDS = ["model", "primitive", "mesh"];
export const SHADE_DEFAULT = Object.freeze({ color: "#b4b4b4", roughness: 0.5, metalness: 0 });

/** Ready-made looks for the menu: name -> shade. */
export const SHADE_PRESETS = Object.freeze({
    "Plastic": { color: "#c8c8c8", roughness: 0.4, metalness: 0 },
    "Rubber": { color: "#2a2a2a", roughness: 0.9, metalness: 0 },
    "Clay": { color: "#b07a5a", roughness: 0.95, metalness: 0 },
    "Gloss": { color: "#e0e0e0", roughness: 0.1, metalness: 0 },
    "Steel": { color: "#9ea3a8", roughness: 0.35, metalness: 1 },
    "Chrome": { color: "#f0f0f0", roughness: 0.05, metalness: 1 },
    "Gold": { color: "#e6b84d", roughness: 0.25, metalness: 1 },
    "Copper": { color: "#c9785a", roughness: 0.3, metalness: 1 },
});

const unit = (v, d) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : d;
};

/** `item.shade` as it is kept, or null for none. */
export function cleanShade(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const c = String(raw.color || "").trim().toLowerCase();
    return {
        color: /^#[0-9a-f]{6}$/.test(c) ? c : SHADE_DEFAULT.color,
        roughness: unit(raw.roughness, SHADE_DEFAULT.roughness),
        metalness: unit(raw.metalness, SHADE_DEFAULT.metalness),
        ...Object.fromEntries(["transmission", "clearcoat", "sheen"].filter(k => unit(raw[k], 0) > 0)
            .map(k => [k, unit(raw[k], 0)])),
    };
}

/** Can this item take a shader? */
export function canShade(item) {
    return !!item && SHADED_KINDS.includes(item.kind);
}

/** The item's shade, or null. */
export function shadeOf(item) {
    return canShade(item) ? cleanShade(item.shade) : null;
}

/** What a new shader starts from: a shape's or mesh's own colour, else the default. */
export function startShade(item) {
    const base = { ...SHADE_DEFAULT };
    if (item && typeof item.color === "string" && /^#[0-9a-f]{6}$/i.test(item.color)) base.color = item.color.toLowerCase();
    return base;
}

/**
 * Put a shader on (a patch of its fields, merged with what it has) or take it off (null).
 * Returns whether the item changed. A shape's / mesh's own colour follows the shader's.
 */
export function setShade(item, patch) {
    if (!canShade(item)) return false;
    const before = JSON.stringify(item.shade || null);
    if (patch === null) {
        delete item.shade;
    } else {
        item.shade = cleanShade({ ...(cleanShade(item.shade) || startShade(item)), ...(patch || {}) });
        if (item.kind !== "model") item.color = item.shade.color;
    }
    return JSON.stringify(item.shade || null) !== before;
}

/** A key for a shade (what the view shares one material by). */
export function shadeKey(shade) {
    const s = cleanShade(shade);
    if (!s) return "";
    const key = `${s.color}|${s.roughness.toFixed(3)}|${s.metalness.toFixed(3)}`;
    return s.transmission || s.clearcoat || s.sheen
        ? `${key}|${s.transmission || 0}|${s.clearcoat || 0}|${s.sheen || 0}` : key;
}
