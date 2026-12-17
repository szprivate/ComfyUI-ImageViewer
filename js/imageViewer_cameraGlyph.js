// imageViewer_cameraGlyph.js
// How a scene camera is drawn in the 3D view (Sebastian 2026-12-17: "change the camera icon in the
// viewport to a symbol that resembles a camera", "let me change the size of that icon", "the size and
// visibility of the camera frustum"). Pure: no DOM, no three.js; tested under node
// (tests/test_camera_glyph.mjs). Clean-room: a box, two film reels and a lens hood, drawn as lines.
//
// The camera looks down its own -Z with +Y up (three.js's camera space). The fields a camera item keeps
// (absent = the default, so older scenes are unchanged):
//   iconSize     the icon's size, a multiple of its standard size (absent = 1; 0.05 .. 100)
//   frustum      false hides the frustum lines (absent = shown)
//   frustumSize  how far the frustum is drawn, a multiple of its standard length (absent = 1; 0.05 .. 1000)
// Both standards follow the scene's scale (the grid's "scale with the model"), so a scene in centimetres
// does not get a camera the size of a grain.

export const ICON_DEFAULT = 1;
export const FRUSTUM_SIZE_DEFAULT = 1;
/** The icon's body length at size 1, in scene units (before the scene's scale). */
export const ICON_UNIT = 0.35;
/** How far the frustum reaches at size 1, in scene units (before the scene's scale). */
export const FRUSTUM_UNIT = 2;
const ICON_RANGE = [0.05, 100];
const FRUSTUM_RANGE = [0.05, 1000];

const num = (v, d) => (v !== null && v !== "" && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** The camera's display settings: {icon, frustum, frustumSize}. */
export function cameraDisplayOf(item) {
    return {
        icon: clamp(num(item && item.iconSize, ICON_DEFAULT), ...ICON_RANGE),
        frustum: !(item && item.frustum === false),
        frustumSize: clamp(num(item && item.frustumSize, FRUSTUM_SIZE_DEFAULT), ...FRUSTUM_RANGE),
    };
}

/** The display fields as a scene keeps them: only what differs from the defaults. */
export function readCameraDisplay(raw) {
    const out = {};
    if (!raw) return out;
    const d = cameraDisplayOf(raw);
    if (raw.iconSize !== undefined && d.icon !== ICON_DEFAULT) out.iconSize = d.icon;
    if (raw.frustum === false) out.frustum = false;
    if (raw.frustumSize !== undefined && d.frustumSize !== FRUSTUM_SIZE_DEFAULT) out.frustumSize = d.frustumSize;
    return out;
}

/** Write one display field onto `item` (keeping only what differs from the default). */
export function setCameraDisplay(item, field, value) {
    if (!item) return;
    if (field === "frustum") {
        if (value === false || value === "off") item.frustum = false; else delete item.frustum;
        return;
    }
    if (field === "iconSize") {
        const v = clamp(num(value, ICON_DEFAULT), ...ICON_RANGE);
        if (v === ICON_DEFAULT) delete item.iconSize; else item.iconSize = v;
        return;
    }
    if (field === "frustumSize") {
        const v = clamp(num(value, FRUSTUM_SIZE_DEFAULT), ...FRUSTUM_RANGE);
        if (v === FRUSTUM_SIZE_DEFAULT) delete item.frustumSize; else item.frustumSize = v;
    }
}

function circle(out, cy, cz, r, n = 16) {
    // A reel stands in the camera's Y-Z plane (seen from the side), centred at (0, cy, cz).
    for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2, b = ((i + 1) / n) * Math.PI * 2;
        out.push([0, cy + Math.sin(a) * r, cz + Math.cos(a) * r], [0, cy + Math.sin(b) * r, cz + Math.cos(b) * r]);
    }
}

function box(out, x0, x1, y0, y1, z0, z1) {
    const c = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    for (let i = 0; i < 4; i++) {
        const [ax, ay] = c[i], [bx, by] = c[(i + 1) % 4];
        out.push([ax, ay, z0], [bx, by, z0]);
        out.push([ax, ay, z1], [bx, by, z1]);
        out.push([ax, ay, z0], [ax, ay, z1]);
    }
}

/**
 * The icon at size 1 as line segments, a flat [x, y, z, x, y, z, ...] list (two points a segment): a box
 * body behind the lens (z 0 .. +L), two reels standing on it (they say which side is up) and a lens hood
 * opening towards -Z, its front at the camera's origin side. The origin (the camera's eye) is the hood's
 * back, where the body begins.
 */
export function cameraIconSegments() {
    const L = ICON_UNIT;
    const w = L * 0.36, h = L * 0.52;
    const pts = [];
    box(pts, -w / 2, w / 2, -h / 2, h / 2, 0, L);
    // Two reels on top, the front one smaller.
    const r1 = L * 0.24, r2 = L * 0.2;
    circle(pts, h / 2 + r1, L * 0.72, r1);
    circle(pts, h / 2 + r2, L * 0.24, r2);
    // The lens hood: a small square at the body widening forward.
    const s0 = Math.min(w, h) * 0.3, s1 = Math.min(w, h) * 0.55, d = L * 0.32;
    const back = [[-s0, -s0], [s0, -s0], [s0, s0], [-s0, s0]];
    const front = [[-s1, -s1], [s1, -s1], [s1, s1], [-s1, s1]];
    for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        pts.push([back[i][0], back[i][1], 0], [back[j][0], back[j][1], 0]);
        pts.push([front[i][0], front[i][1], -d], [front[j][0], front[j][1], -d]);
        pts.push([back[i][0], back[i][1], 0], [front[i][0], front[i][1], -d]);
    }
    return pts.flat();
}

/**
 * The frustum as line segments (flat list), reaching `length` along -Z: for a perspective camera four
 * lines from the eye to the picture's corners at that distance, the picture's frame there and a small
 * triangle over its top edge (which way is up); for an orthographic one a box `ortho` wide.
 * `fov` is the vertical field of view in degrees, `aspect` width / height, `shift` [x, y] the lens shift
 * (shares of the picture, y up; imageViewer_cameraLens.js).
 */
export function frustumSegments({ fov = 35, aspect = 16 / 9, shift = [0, 0], length = FRUSTUM_UNIT, ortho = null } = {}) {
    const a = aspect > 0 ? aspect : 16 / 9;
    const D = Math.max(1e-6, length);
    const [sx, sy] = Array.isArray(shift) ? shift : [0, 0];
    let hh, hw, cx, cy, start;
    if (Number(ortho) > 0) {
        hw = Number(ortho) / 2; hh = hw / a;
        cx = sx * 2 * hw; cy = sy * 2 * hh;
        start = 0;
    } else {
        const f = clamp(num(fov, 35), 0.01, 179.9);
        hh = Math.tan((f * Math.PI / 180) / 2) * D; hw = hh * a;
        cx = sx * 2 * hw; cy = sy * 2 * hh;
        start = null;
    }
    const far = [[cx - hw, cy - hh, -D], [cx + hw, cy - hh, -D], [cx + hw, cy + hh, -D], [cx - hw, cy + hh, -D]];
    const pts = [];
    for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        pts.push(far[i], far[j]);
        if (start === null) pts.push([0, 0, 0], far[i]);
        else {
            const near = [far[i][0], far[i][1], 0], nearJ = [far[j][0], far[j][1], 0];
            pts.push(near, nearJ, near, far[i]);
        }
    }
    // Up: a triangle standing on the top edge.
    const t = hw * 0.35, th = hh * 0.3;
    const top = cy + hh;
    pts.push([cx - t, top, -D], [cx, top + th, -D], [cx, top + th, -D], [cx + t, top, -D]);
    return pts.flat();
}
