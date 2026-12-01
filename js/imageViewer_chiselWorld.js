// imageViewer_chiselWorld.js
// "New world from the scene's geometry" - the arithmetic (pure, tested under node: tests/test_chisel_world.mjs).
//
// Block a place out in the 3D space (boxes, rough models, a mesh), say what it is, and Atlas Chisel paints it
// from several cameras in one task; the views become an Atlas world standing where the blockout is. This module
// places the cameras (a ring around what the camera looks at, a turn on the spot, or the scene's own cameras),
// works out the 16:9 field of view Atlas paints, and builds the request. Matrices are three.js `elements`
// (column-major, 16 numbers): a camera looks down its -Z with +Y up, which is Atlas's "RUB" as it is.
import { floatsToBase64 } from "./imageViewer_atlasRender.js";

export const WORLD_ASPECT = 16 / 9;                  // Atlas paints 1280 x 720
export const DEPTH_W = 640, DEPTH_H = 360;           // the depth sent per camera (the server scales it to 1280 x 720)
export const MIN_VIEWS = 2, MAX_VIEWS = 16;
export const VIEW_COUNTS = [4, 6, 8, 12, 16];
export const RING_LAYOUTS = [
    ["orbit", "Around what you look at"],
    ["turn", "Turning on the spot"],
    ["cameras", "The scene's cameras"],
];
export const RING_ARCS = [[360, "All round"], [180, "Half round"], [90, "A quarter"]];
export const MIN_COVERAGE = 0.02;                    // a camera seeing less geometry than this is left out

/** The vertical fov of the 16:9 picture for a view of `fov` (vertical) and `aspect`: the picture holds what is
 *  on screen (wider when the screen is wider than 16:9). `gated`: a scene camera whose own picture is 16:9. */
export function pictureFov(fov, aspect, gated = false) {
    let f = Number(fov) || 50;
    const a = Number(aspect);
    if (!gated && a > 0) {
        const halfW = Math.tan((f * Math.PI) / 360) * a;
        f = Math.max(f, (360 / Math.PI) * Math.atan(halfW / WORLD_ASPECT));
    }
    return Math.max(10, Math.min(120, f));
}

/** The camera's position and forward (-Z) from its matrix. */
export function cameraPose(m) {
    const f = [-m[8], -m[9], -m[10]];
    const n = Math.hypot(...f) || 1;
    return { pos: [m[12], m[13], m[14]], fwd: f.map((v) => v / n) };
}

/** `m` turned `deg` degrees about the vertical (+Y) axis through `pivot` (counter-clockwise seen from above). */
export function turnAboutY(m, deg, pivot) {
    const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    const rot = (x, z) => [c * x + s * z, -s * x + c * z];
    const out = m.slice();
    for (const col of [0, 4, 8]) {                    // axes
        const [x, z] = rot(m[col], m[col + 2]);
        out[col] = x; out[col + 2] = z;
    }
    const [x, z] = rot(m[12] - pivot[0], m[14] - pivot[2]);
    out[12] = x + pivot[0]; out[14] = z + pivot[2];
    return out;
}

/**
 * A camera matrix as a scene item's transform: `position` and `rotation` in degrees, XYZ order (R = Rx·Ry·Rz,
 * the 3D space's own convention), the matrix's scale left out.
 */
export function cameraItemPose(m) {
    const col = (i) => { const v = [m[i], m[i + 1], m[i + 2]]; const n = Math.hypot(...v) || 1; return v.map((x) => x / n); };
    const [x, y, z] = [col(0), col(4), col(8)];
    // Row r, column c of the rotation: column c is x / y / z.
    const r = (row, c) => [x, y, z][c][row];
    const deg = 180 / Math.PI;
    const s13 = Math.max(-1, Math.min(1, r(0, 2)));
    const ry = Math.asin(s13);
    let rx, rz;
    if (Math.abs(s13) < 0.9999999) { rx = Math.atan2(-r(1, 2), r(2, 2)); rz = Math.atan2(-r(0, 1), r(0, 0)); }
    else { rx = Math.atan2(r(2, 1), r(1, 1)); rz = 0; }
    const tidy = (v) => Math.round(v * 1e6) / 1e6;
    return { position: [m[12], m[13], m[14]].map(tidy), rotation: [rx, ry, rz].map((a) => tidy(a * deg)) };
}

/** The angles of `count` views over `arc` degrees, the first 0 (the camera you look through). */
export function ringAngles(count, arc = 360) {
    const n = Math.max(1, Math.round(count));
    if (n === 1) return [0];
    if (arc >= 360) return Array.from({ length: n }, (_, k) => (k * 360) / n);
    const all = Array.from({ length: n }, (_, k) => -arc / 2 + (k * arc) / (n - 1));
    let near = 0;
    all.forEach((v, i) => { if (Math.abs(v) < Math.abs(all[near])) near = i; });
    all.splice(near, 1);
    return [0, ...all];
}

/** The median of the positive values of a depth map (sampled), or 0. */
export function medianDepth(depth, samples = 4096) {
    if (!depth || !depth.data) return 0;
    const d = depth.data, step = Math.max(1, Math.floor(d.length / samples)), got = [];
    for (let i = 0; i < d.length; i += step) if (d[i] > 0 && Number.isFinite(d[i])) got.push(d[i]);
    if (!got.length) return 0;
    got.sort((a, b) => a - b);
    return got[got.length >> 1];
}

/** How much of the picture a depth map covers (0 - 1). */
export function coverage(depth) {
    if (!depth || !depth.data || !depth.data.length) return 0;
    let hit = 0;
    for (const z of depth.data) if (z > 0 && Number.isFinite(z)) hit++;
    return hit / depth.data.length;
}

/**
 * The cameras of the world: [{camera_world, fov, label}], the start camera first.
 * `layout` orbit: the start camera carried round the point it looks at, `distance` away (the median depth seen);
 * turn: turned on the spot; cameras: `cameras` as given ([{camera_world, fov, label}]).
 */
export function worldRing({ start, fov, layout = "orbit", count = 8, arc = 360, distance = 0, cameras = [] }) {
    if (layout === "cameras") return (cameras || []).slice(0, MAX_VIEWS).map((c) => ({ ...c }));
    if (!Array.isArray(start) || start.length !== 16) return [];
    const { pos, fwd } = cameraPose(start);
    const pivot = layout === "turn" ? pos : pos.map((p, i) => p + fwd[i] * (distance > 0 ? distance : 5));
    const n = Math.max(MIN_VIEWS, Math.min(MAX_VIEWS, Math.round(count)));
    return ringAngles(n, arc).map((deg, k) => ({
        camera_world: k === 0 ? start.slice() : turnAboutY(start, deg, pivot),
        fov, label: k === 0 ? "This view" : `${Math.round(deg)}°`,
    }));
}

/** The POST body for /imageviewer/atlas_chisel_world, or { error }. `views`: [{camera_world, fov, depth}]. */
export function buildChiselWorldRequest({ name, prompt, views, voxel = 0, seed = "", enhance = true, detail = 4,
                                          style = null }) {
    const p = String(prompt || "").trim();
    const n = String(name || "").trim();
    if (!p) return { error: "Say what the place is: the geometry gives the layout, the words give the look." };
    if (!n) return { error: "Give the world a name." };
    const used = (views || []).filter((v) => v && v.depth && coverage(v.depth) >= MIN_COVERAGE);
    if (used.length < MIN_VIEWS) {
        return { error: "At least two cameras must see the geometry. Turn the view toward the blockout, or use "
            + "fewer cameras closer together." };
    }
    if (used.length > MAX_VIEWS) return { error: `At most ${MAX_VIEWS} cameras.` };
    const s = String(seed ?? "").trim();
    if (s && !/^\d+$/.test(s)) return { error: "The seed is a whole number (or empty for a random one)." };
    const body = {
        name: n, prompt: p, enhance_prompt: enhance !== false, seed: s ? Number(s) : -1,
        voxel_size: Math.min(0.4, Math.max(0, Number(voxel) || 0)),
        mesh_detail: [2, 4, 8].includes(Number(detail)) ? Number(detail) : 4,
        views: used.map((v) => ({ camera_world: v.camera_world.map(Number), fov: Number(v.fov),
                                  depth: { w: v.depth.w, h: v.depth.h, data: floatsToBase64(v.depth.data) } })),
    };
    if (style) body.style = style;
    return body;
}
