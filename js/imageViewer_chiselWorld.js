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

// ── The cameras' point cloud (Sebastian 2026-12-17) ─────────────────────────────────────────────────────────────
// Each camera's depth taken back out into the scene: what the cameras see of the blockout, merged into one cloud
// and coloured by how many of them see each spot (one: red, two: yellow, three or more: green - overlap is what
// meshes well). Drawn by the dialog instead of the blockout (Show: Point cloud) and redrawn with the depth.

export const CLOUD_STEP = 4;                         // every 4th pixel of the 640 x 360 depth: 160 x 90 per camera
export const CLOUD_COLORS = [[0.91, 0.33, 0.23], [0.91, 0.76, 0.23], [0.31, 0.76, 0.42]];

/**
 * A depth map ({w, h, data}, planar depth, row 0 at the top) seen from `cameraWorld` (16 numbers, column-major) with
 * vertical `fov` degrees, as points in the scene: a Float32Array of x y z, one per covered pixel of every `step`th.
 * The picture's aspect is the depth's own (w / h); the matrix's scale is left out (the depth pass leaves it out too).
 */
export function depthPoints(depth, cameraWorld, fov, step = CLOUD_STEP) {
    if (!depth || !depth.data || !Array.isArray(cameraWorld) || cameraWorld.length !== 16) return new Float32Array(0);
    const { w, h, data } = depth;
    const m = cameraWorld;
    const axis = (i) => { const v = [m[i], m[i + 1], m[i + 2]]; const n = Math.hypot(...v) || 1; return v.map((x) => x / n); };
    const X = axis(0), Y = axis(4), Z = axis(8), P = [m[12], m[13], m[14]];
    const ty = Math.tan(((Number(fov) || 50) * Math.PI) / 360), tx = ty * (w / h);
    const s = Math.max(1, Math.round(step));
    const out = [];
    for (let py = Math.floor(s / 2); py < h; py += s) {
        const ny = (1 - ((py + 0.5) / h) * 2) * ty;
        for (let px = Math.floor(s / 2); px < w; px += s) {
            const z = data[py * w + px];
            if (!(z > 0) || !Number.isFinite(z)) continue;
            const cx = ((((px + 0.5) / w) * 2) - 1) * tx * z, cy = ny * z, cz = -z;
            out.push(P[0] + X[0] * cx + Y[0] * cy + Z[0] * cz,
                     P[1] + X[1] * cx + Y[1] * cy + Z[1] * cz,
                     P[2] + X[2] * cx + Y[2] * cy + Z[2] * cz);
        }
    }
    return Float32Array.from(out);
}

/** The cell the cloud is merged on: about one sample's footprint at the cameras' median distance. */
export function cloudCell(views, step = CLOUD_STEP) {
    const zs = [];
    for (const v of views || []) {
        if (!v || !v.depth) continue;
        const z = medianDepth(v.depth, 1024);
        if (z > 0) zs.push((2 * z * Math.tan(((Number(v.fov) || 50) * Math.PI) / 360) / v.depth.h) * step);
    }
    if (!zs.length) return 0;
    zs.sort((a, b) => a - b);
    return zs[zs.length >> 1];
}

/** A camera matrix taken apart for projecting: unit axes, position, the tangents of half its fields of view. */
function cameraFrame(v) {
    const m = v.camera_world;
    const axis = (i) => { const a = [m[i], m[i + 1], m[i + 2]]; const n = Math.hypot(...a) || 1; return a.map((x) => x / n); };
    const ty = Math.tan(((Number(v.fov) || 50) * Math.PI) / 360);
    return { X: axis(0), Y: axis(4), Z: axis(8), P: [m[12], m[13], m[14]], ty, tx: ty * (v.depth.w / v.depth.h), depth: v.depth };
}

/** Does the camera see the point (x, y, z): in its picture, and its depth there within `tol` (a share) of the point's? */
function cameraSees(c, x, y, z, tol) {
    const dx = x - c.P[0], dy = y - c.P[1], dz = z - c.P[2];
    const d = -(dx * c.Z[0] + dy * c.Z[1] + dz * c.Z[2]);
    if (!(d > 0)) return false;
    const u = (dx * c.X[0] + dy * c.X[1] + dz * c.X[2]) / (d * c.tx), w = (dx * c.Y[0] + dy * c.Y[1] + dz * c.Y[2]) / (d * c.ty);
    if (u < -1 || u > 1 || w < -1 || w > 1) return false;
    const { w: W, h: H, data } = c.depth;
    const px = Math.min(W - 1, Math.floor(((u + 1) / 2) * W)), py = Math.min(H - 1, Math.floor(((1 - w) / 2) * H));
    const z0 = data[py * W + px];
    return z0 > 0 && Math.abs(z0 - d) <= tol * d;
}

/**
 * Every view's depth as one cloud: `{positions, counts, colors, cell, cameras}` - one point per occupied cell (the
 * mean of the samples in it), `counts[i]` how many cameras see it (in their picture and not hidden behind something
 * nearer: their own depth there agrees within `tol`), `colors` by CLOUD_COLORS. Views seeing less than MIN_COVERAGE
 * are left out (as the request leaves them out).
 */
export function mergeCloud(views, { step = CLOUD_STEP, cell = 0, tol = 0.03 } = {}) {
    const used = (views || []).filter((v) => v && v.depth && Array.isArray(v.camera_world)
                                             && coverage(v.depth) >= MIN_COVERAGE).slice(0, MAX_VIEWS);
    const size = cell > 0 ? cell : cloudCell(used, step);
    const empty = { positions: new Float32Array(0), counts: new Uint8Array(0), colors: new Float32Array(0), cell: size, cameras: used.length };
    if (!used.length || !(size > 0)) return empty;
    const OFF = 65536, SPAN = 131072;
    const cells = new Map();                          // key -> [sx, sy, sz, n]
    for (const v of used) {
        const pts = depthPoints(v.depth, v.camera_world, v.fov, step);
        for (let i = 0; i < pts.length; i += 3) {
            const ix = Math.floor(pts[i] / size) + OFF, iy = Math.floor(pts[i + 1] / size) + OFF, iz = Math.floor(pts[i + 2] / size) + OFF;
            if (ix < 0 || iy < 0 || iz < 0 || ix >= SPAN || iy >= SPAN || iz >= SPAN) continue;
            const key = (ix * SPAN + iy) * SPAN + iz;
            let c = cells.get(key);
            if (!c) { c = [0, 0, 0, 0]; cells.set(key, c); }
            c[0] += pts[i]; c[1] += pts[i + 1]; c[2] += pts[i + 2]; c[3]++;
        }
    }
    const frames = used.map(cameraFrame);
    const n = cells.size;
    const positions = new Float32Array(n * 3), counts = new Uint8Array(n), colors = new Float32Array(n * 3);
    let i = 0;
    for (const c of cells.values()) {
        const x = c[0] / c[3], y = c[1] / c[3], z = c[2] / c[3];
        positions[i * 3] = x; positions[i * 3 + 1] = y; positions[i * 3 + 2] = z;
        let seen = 0;
        for (const f of frames) if (cameraSees(f, x, y, z, tol)) seen++;
        seen = Math.max(1, seen);                     // it came from one of them
        counts[i] = seen;
        const col = CLOUD_COLORS[Math.min(CLOUD_COLORS.length, seen) - 1];
        colors[i * 3] = col[0]; colors[i * 3 + 1] = col[1]; colors[i * 3 + 2] = col[2];
        i++;
    }
    return { positions, counts, colors, cell: size, cameras: used.length };
}

/** How the cloud's points split by cameras seeing them: {one, two, more} as shares 0 - 1. */
export function cloudOverlap(cloud) {
    const c = cloud && cloud.counts;
    if (!c || !c.length) return { one: 0, two: 0, more: 0 };
    let one = 0, two = 0, more = 0;
    for (const n of c) { if (n <= 1) one++; else if (n === 2) two++; else more++; }
    return { one: one / c.length, two: two / c.length, more: more / c.length };
}
