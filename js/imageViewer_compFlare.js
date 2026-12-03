// imageViewer_compFlare.js
// Comp's PhysicalFlare: lens flare from a light, worked out from a lens. Pure; imports nothing. The numpy twin is
// src/comp_flare.py: the same steps in the same order, in float64 - change one, change the other
// (tests/test_comp_parity.py). The GPU preview draws the same ghosts from `flareSetup` (imageViewer_compGpu.js).
//
// How it works (paraxial optics, after the published matrix method for lens flare ghosts):
// - A lens is a list of spherical surfaces (radius, gap to the next, glass after it, semi-aperture) with an
//   aperture stop among them. The prescriptions in FLARE_LENSES are made up for this node (no real lens's data);
//   each is scaled so that its focal length is what its name says, with the film at its back focus.
// - Light from a point at infinity enters the lens as a parallel bundle at angle theta. A GHOST is the part of it
//   that is reflected at one surface (a) back to an earlier one (b) and forward again to the film: every pair
//   a > b of surfaces (not the stop) makes one. Paraxially each path is a 2 x 2 ray matrix, so on the film a ghost
//   is the aperture's shape scaled and moved along the line from the frame's middle through the light, cut by
//   the front element's rim (the crescents of a light near the frame's edge).
// - Per colour (650 / 550 / 450 nm) the glass's index comes from its index and Abbe number, so the ghosts of the
//   three channels differ a little in size and place (the colour fringes). Each reflection takes the Fresnel
//   reflectance of the surface - bare glass, or with a single quarter-wave magnesium fluoride coating tuned to a
//   wavelength of its own, which tints the ghosts. A ghost's brightness is the bundle's power over its area.
// - The starburst is the aperture's diffraction pattern (the squared magnitude of its Fourier transform), drawn
//   round the light at three wavelengths per channel, each scaled with its wavelength.

export const FLARE_LIGHTS = ["position", "brightest", "3D light"];
export const FLARE_COATINGS = ["single layer", "uncoated"];

// The wavelengths of r g b (nm) for the ghosts, and the three for each channel of the starburst.
const WAVES = [650, 550, 450];
const SB_WAVES = [[610, 650, 690], [510, 550, 590], [430, 460, 490]];
const LD = 0.5876, LF = 0.4861, LC = 0.6563;   // micrometres: the d, F and C lines the Abbe number is measured on
const COAT_N = 1.38;                           // magnesium fluoride
const GHOST_GAIN = 40;                         // a ghost's brightness for a light of intensity 1 (its power over a bundle as wide as the front element)
const MIN_VALUE = 1e-4;                        // ghosts dimmer than this everywhere are left out
const SB_GAIN = 1000;                         // the starburst's middle for a light of intensity 1 (it is a very bright light)
export const SB_N = 256;                       // the starburst's table: SB_N x SB_N, the aperture SB_N / 8 across its radius

/**
 * Made-up lens prescriptions. `s`: one row per surface, [radius (mm, 0 flat), gap to the next (mm), index of
 * what follows (1 air), its Abbe number (0 air), semi-aperture (mm)]; the last gap is replaced by the back focus.
 * `stop`: the row that is the aperture. `fmin`: the widest f-number. `film`: the film's width (mm).
 */
export const FLARE_LENSES = {
    "prime 50mm f/1.8": { focal: 50, fmin: 1.8, film: 36, stop: 5, s: [
        [34.2, 4.4, 1.744, 44.8, 15], [112, 0.3, 1, 0, 15], [22.6, 6.2, 1.697, 55.5, 13], [61, 1.6, 1.689, 31.1, 12],
        [15.3, 6, 1, 0, 10], [0, 6, 1, 0, 9], [-17.9, 1.4, 1.717, 29.5, 9.5], [120, 5.6, 1.744, 44.8, 11],
        [-24, 0.3, 1, 0, 11.5], [89, 4, 1.697, 55.5, 12], [-71, 30, 1, 0, 12]] },
    "wide 24mm f/2.8": { focal: 24, fmin: 2.8, film: 36, stop: 7, s: [
        [48, 2, 1.62, 60.3, 22], [18, 9, 1, 0, 16], [60, 4.5, 1.785, 25.7, 14], [-160, 3, 1, 0, 13],
        [26, 5, 1.713, 53.9, 9], [-40, 1.2, 1.785, 25.7, 8.5], [55, 2.5, 1, 0, 8], [0, 3, 1, 0, 7],
        [-90, 1.2, 1.805, 25.4, 7.5], [22, 4.5, 1.62, 60.3, 8], [-22, 0.2, 1, 0, 8.5], [120, 3.5, 1.713, 53.9, 9.5],
        [-38, 30, 1, 0, 10]] },
    "tele 135mm f/2.8": { focal: 135, fmin: 2.8, film: 36, stop: 5, s: [
        [72.2, 6.5, 1.497, 81.6, 26], [-282.3, 0.3, 1, 0, 26], [36.8, 7, 1.497, 81.6, 24], [-205.8, 2.5, 1.72, 34.7, 23],
        [63.5, 14, 1, 0, 20], [0, 12, 1, 0, 16], [-153.5, 2, 1.62, 36.3, 14], [56.1, 6, 1, 0, 14],
        [92.5, 4, 1.744, 44.8, 14], [-106.6, 60, 1, 0, 14]] },
    "vintage 58mm f/2": { focal: 58, fmin: 2, film: 36, stop: 4, s: [
        [24.7, 3.5, 1.611, 58.8, 10], [-203.8, 2.5, 1, 0, 10], [-45.2, 1, 1.603, 38, 8.5], [23.4, 2, 1, 0, 8],
        [0, 2, 1, 0, 7], [-86, 1, 1.523, 51.5, 7.5], [21.2, 3.5, 1.611, 58.8, 8], [-33, 40, 1, 0, 8.5]] },
    "zoom 24-70mm at 50mm f/2.8": { focal: 50, fmin: 2.8, film: 36, stop: 9, s: [
        [110, 2, 1.847, 23.8, 26], [55, 8, 1.603, 60.6, 25], [-900, 0.2, 1, 0, 25], [48, 5.5, 1.729, 54.7, 22],
        [140, 6, 1, 0, 21], [90, 1.2, 1.883, 40.8, 13], [40, 5, 1, 0, 11], [-120, 1, 1.729, 54.7, 11],
        [80, 3.5, 1, 0, 11], [0, 4, 1, 0, 9], [-120, 3, 1.62, 60.3, 9.5], [36, 4, 1.497, 81.6, 10],
        [-30, 1.2, 1.834, 37.2, 10], [-90, 2, 1, 0, 10], [60, 3.5, 1.589, 61.1, 10.5], [-45, 0.2, 1, 0, 10.5],
        [26, 4.5, 1.497, 81.6, 10.5], [-26, 1.2, 1.806, 33.3, 10.5], [70, 30, 1, 0, 10.5]] },
};
export const FLARE_LENS_NAMES = Object.keys(FLARE_LENSES);

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** The glass's index at `um` micrometres from its d-line index and Abbe number (Cauchy's two terms), its dispersion times `chroma`. */
export function indexAt(n, V, um, chroma) {
    if (n === 1 || !(V > 0)) return n;
    const B = ((((n - 1) / V) / (1 / (LF * LF) - 1 / (LC * LC))) * chroma);
    return n - B / (LD * LD) + B / (um * um);
}

/** The reflectance of the surface between indices n1 and n2 at `nm` (straight on): bare, or a quarter-wave layer for `tuned` nm. */
export function reflectance(n1, n2, nm, tuned) {
    if (!(tuned > 0)) { const r = (n1 - n2) / (n1 + n2); return r * r; }
    const r1 = (n1 - COAT_N) / (n1 + COAT_N), r2 = (COAT_N - n2) / (COAT_N + n2);
    const d = (Math.PI * tuned) / nm;   // the layer's phase there and back: a quarter wave at `tuned`
    const c = Math.cos(d), s = Math.sin(d);
    // r = (r1 + r2 e^{-i d}) / (1 + r1 r2 e^{-i d})
    const nr = r1 + r2 * c, ni = -r2 * s, dr = 1 + r1 * r2 * c, di = -r1 * r2 * s;
    return (nr * nr + ni * ni) / (dr * dr + di * di);
}

/** The wavelength (nm) surface k's coating is tuned to: spread over the visible so that ghosts differ in tint. */
export const coatTuned = (k) => 440 + ((k * 67) % 220);

const built = new Map();
/** The lens scaled to its focal length: {R, z, h, n, V, stop, zs (film), Aa (direct, entrance to stop), Bd (direct, angle to film)}. */
export function buildLens(name) {
    if (built.has(name)) return built.get(name);
    const L = FLARE_LENSES[name] || FLARE_LENSES[FLARE_LENS_NAMES[0]];
    const S = L.s.length;
    const R = L.s.map((r) => r[0]), t = L.s.map((r) => r[1]), n = L.s.map((r) => r[2]), V = L.s.map((r) => r[3]), h = L.s.map((r) => r[4]);
    const z = [0];
    for (let k = 1; k < S; k++) z.push(z[k - 1] + t[k - 1]);
    const lens = { R, z, h, n, V, stop: L.stop, zs: z[S - 1], S };
    // The focal length and back focus at the d line: a ray in at height 1, parallel.
    const nd = n.slice();
    const r1 = trace(lens, nd, directPath(S), 1, 0, false);
    const efl = -1 / r1.u, bfd = -r1.y / r1.u;
    const k = L.focal / efl;
    // The front element at least a quarter wider than the entrance pupil at the widest f-number.
    const hs = h.map((v) => v * k);
    hs[0] = Math.max(hs[0], (1.25 * L.focal) / (2 * L.fmin));
    const out = { R: R.map((v) => v * k), z: z.map((v) => v * k), h: hs, n, V, stop: L.stop, S,
        zs: (z[S - 1] + bfd) * k, focal: L.focal, fmin: L.fmin, film: L.film, efl, bfd };
    const a = trace(out, nd, directPath(S), 1, 0, true), b = trace(out, nd, directPath(S), 0, 1, true);
    out.Aa = a.ya; out.Bd = b.y;
    built.set(name, out);
    return out;
}

const directPath = (S) => { const p = []; for (let k = 0; k < S; k++) p.push([k, 1]); return p; };
/** The path of the ghost reflected at a, then at b (a > b): [surface, how] with 1 forward, -1 backward, 0 a reflection. */
export function ghostPath(S, a, b) {
    const p = [];
    for (let k = 0; k < a; k++) p.push([k, 1]);
    p.push([a, 0]);
    for (let k = a - 1; k > b; k--) p.push([k, -1]);
    p.push([b, 0]);
    for (let k = b + 1; k < S; k++) p.push([k, 1]);
    return p;
}

/**
 * A paraxial ray (height y, slope u = dy/dz) from the first surface along `path` through indices `ns` (ns[k]: what
 * follows surface k): {ya: its height the first time it crosses the stop, y, u}; `toFilm`: carried on to the film.
 */
function trace(L, ns, path, y, u, toFilm) {
    let zc = L.z[0], ya = NaN;
    for (const [k, how] of path) {
        y = y + u * (L.z[k] - zc); zc = L.z[k];
        if (k === L.stop) { if (ya !== ya) ya = y; continue; }
        const c = L.R[k] ? 1 / L.R[k] : 0;
        if (how === 0) { u = -2 * c * y - u; continue; }
        const before = k > 0 ? ns[k - 1] : 1, after = ns[k];
        const n1 = how > 0 ? before : after, n2 = how > 0 ? after : before;
        u = (n1 * (u + c * y)) / n2 - c * y;
    }
    if (toFilm) { y = y + u * (L.zs - zc); }
    return { ya, y, u };
}

/** Where a regular polygon of n sides (a corner up, turned by rot) has its edge, as a share of its radius, at angle a. */
function polyEdge(n, rot, a) {
    const seg = (2 * Math.PI) / n;
    let x = (a - rot + Math.PI / 2) % seg;
    if (x < 0) x += seg;
    return Math.cos(Math.PI / n) / Math.cos(x - Math.PI / n);
}
/** The aperture's edge at angle a (a share of its radius): the polygon of `blades`, rounded towards a circle by `round`. */
function edgeAt(blades, rot, round, a) {
    if (blades < 3 || round >= 1) return 1;
    const pe = polyEdge(blades, rot, a);
    return pe + (1 - pe) * round;
}

/** The light as the middle of what is brightest in `img`: the luminance-weighted centre of the pixels within `threshold` of the brightest (pixels of img), or null. */
export function brightestPoint(img, threshold) {
    const s = img.data, w = img.w, h = img.h;
    let top = 0;
    for (let i = 0; i < w * h * 4; i += 4) { const L = 0.2126 * s[i] + 0.7152 * s[i + 1] + 0.0722 * s[i + 2]; if (L > top) top = L; }
    if (!(top > 0)) return null;
    const cut = top * clamp01(threshold);
    let sw = 0, sx = 0, sy = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4, L = 0.2126 * s[i] + 0.7152 * s[i + 1] + 0.0722 * s[i + 2];
            if (L >= cut) { sw += L; sx += L * (x + 0.5); sy += L * (y + 0.5); }
        }
    }
    return sw > 0 ? [sx / sw, sy / sw] : null;
}

// ── the starburst's table ────────────────────────────────────────────────────

function fft1(re, im, n, off, step) {
    // in place, radix 2, on re/im[off + k step]
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
            const a = off + i * step, b = off + j * step;
            let t = re[a]; re[a] = re[b]; re[b] = t; t = im[a]; im[a] = im[b]; im[b] = t;
        }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const ang = (-2 * Math.PI) / len;
        for (let i = 0; i < n; i += len) {
            for (let k = 0; k < len / 2; k++) {
                const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
                const a = off + (i + k) * step, b = off + (i + k + len / 2) * step;
                const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
                re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
            }
        }
    }
}

/** The aperture's coverage of each cell of an SB_N grid (4 x 4 samples a cell), its radius SB_N / 8 cells. */
export function apertureMask(blades, rot, round) {
    const N = SB_N, ra = N / 8, m = new Float64Array(N * N);
    for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
            let c = 0;
            for (let sy = 0; sy < 4; sy++) {
                for (let sx = 0; sx < 4; sx++) {
                    const x = j + (sx + 0.5) / 4 - N / 2, y = i + (sy + 0.5) / 4 - N / 2;
                    const r = Math.sqrt(x * x + y * y) / ra;
                    if (r <= 1 && r <= edgeAt(blades, rot, round, Math.atan2(y, x))) c++;
                }
            }
            m[i * N + j] = c / 16;
        }
    }
    return m;
}

const sbCache = new Map();
/** The aperture's diffraction pattern, its middle at (SB_N / 2, SB_N / 2), 1 there: Float64Array SB_N x SB_N. */
export function starburstTable(blades, rot, round) {
    const key = `${blades}|${rot}|${round}`;
    if (sbCache.has(key)) return sbCache.get(key);
    const N = SB_N, m = apertureMask(blades, rot, round);
    const re = Float64Array.from(m), im = new Float64Array(N * N);
    for (let i = 0; i < N; i++) fft1(re, im, N, i * N, 1);
    for (let j = 0; j < N; j++) fft1(re, im, N, j, N);
    let dc = 0;
    for (let k = 0; k < N * N; k++) dc += m[k];
    const out = new Float64Array(N * N), d2 = dc * dc;
    for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
            const a = ((i + N / 2) % N) * N + ((j + N / 2) % N);
            out[i * N + j] = d2 > 0 ? (re[a] * re[a] + im[a] * im[a]) / d2 : 0;
        }
    }
    if (sbCache.size > 8) sbCache.delete(sbCache.keys().next().value);
    sbCache.set(key, out);
    return out;
}
/** The table at (u, v) cells from its middle, bilinear, 0 outside. */
function sbSample(T, u, v) {
    const N = SB_N, x = u + N / 2, y = v + N / 2;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    if (x0 < -1 || y0 < -1 || x0 >= N || y0 >= N) return 0;
    const fx = x - x0, fy = y - y0;
    const at = (i, j) => (i < 0 || j < 0 || i >= N || j >= N ? 0 : T[j * N + i]);
    return at(x0, y0) * ((1 - fx) * (1 - fy)) + at(x0 + 1, y0) * (fx * (1 - fy)) + at(x0, y0 + 1) * ((1 - fx) * fy) + at(x0 + 1, y0 + 1) * (fx * fy);
}

// ── the flare ────────────────────────────────────────────────────────────────

/**
 * Everything a w x h picture's flare needs, from the node's settings `p` and the light at `light` (pixels of the
 * picture; the frame's middle is (w / 2, h / 2)): {cx, cy, soft, blades, rot, round, ghosts: [{box, ch: [3 x
 * {sA, oAx, oAy, sE, oEx, oEy, v, rA, rE}]}], sb: {x, y, f: [3 x 3 scales], v: [3], box, table} | null}.
 * A ghost channel's pixel (dx, dy) from the middle: the aperture's coordinates a = sA (dx, dy) + oA (inside when
 * |a| is under the edge), the front element's e = sE (dx, dy) + oE (inside when |e| < 1); rA / rE are their radii
 * in pixels (for the soft edges).
 */
export function flareSetup(p, w, h, scale, light) {
    const L = buildLens(p.lens);
    const fstop = Math.max(Number(p.fstop) || L.fmin, L.fmin);
    const pxmm = L.film / w, cx = w / 2, cy = h / 2;
    const tx = ((light[0] - cx) * pxmm) / L.Bd, ty = ((light[1] - cy) * pxmm) / L.Bd;   // the light's angle
    const hStop = Math.abs(L.Aa) * (L.focal / (2 * fstop)), h0 = L.h[0];
    const tint = p.tint || [1, 1, 1, 1], I = p.intensity;
    const blades = Math.round(p.blades), rot = (p.aperture_rotation * Math.PI) / 180, round = clamp01(p.roundness);
    const soft = Math.max(0.75, p.softness * scale);
    const chroma = p.chroma;
    const coated = p.coating !== "uncoated";
    const nsOf = WAVES.map((nm) => L.n.map((n, k) => indexAt(n, L.V[k], nm / 1000, chroma)));
    const ghosts = [];
    const gI = I * p.ghost_intensity * GHOST_GAIN;
    if (gI > 0) {
        for (let a = 1; a < L.S; a++) {
            if (a === L.stop) continue;
            for (let b = 0; b < a; b++) {
                if (b === L.stop) continue;
                const path = ghostPath(L.S, a, b), ch = [];
                let box = null, top = 0, ok = true;
                for (let k = 0; k < 3; k++) {
                    const ns = nsOf[k], nm = WAVES[k];
                    const r1 = trace(L, ns, path, 1, 0, true), r2 = trace(L, ns, path, 0, 1, true);
                    const Aa = r1.ya, As0 = r1.y, Ba = r2.ya, Bs = r2.y;
                    if (Aa !== Aa || Math.abs(Aa) < 1e-12) { ok = false; break; }
                    const As = Math.abs(As0) < 1e-9 ? (As0 < 0 ? -1e-9 : 1e-9) : As0;
                    const refl = (s) => reflectance(s > 0 ? ns[s - 1] : 1, ns[s], nm, coated ? coatTuned(s) : 0);
                    let v = (((gI * refl(a)) * refl(b)) / (As * As)) * tint[k];
                    let sA = ((Aa / As) * pxmm) / hStop;
                    const ob = (Ba - (Aa * Bs) / As) / hStop;
                    let oAx = ob * tx, oAy = ob * ty;
                    let rA = 1 / Math.abs(sA);
                    // A ghost in focus: drawn a pixel across, its power kept.
                    if (rA < 1) { sA = sA * rA; oAx = oAx * rA; oAy = oAy * rA; v = v * (rA * rA); rA = 1; }
                    const sE = pxmm / (As * h0), oEx = (-Bs * tx) / (As * h0), oEy = (-Bs * ty) / (As * h0), rE = 1 / Math.abs(sE);
                    ch.push({ sA, oAx, oAy, sE, oEx, oEy, v, rA, rE });
                    if (Math.abs(v) > top) top = Math.abs(v);
                    // Its box: the aperture's disc cut by the front element's, a soft edge more.
                    const ax = cx - oAx / sA, ay = cy - oAy / sA, ex = cx - oEx / sE, ey = cy - oEy / sE, g = soft + 1;
                    const bx = [Math.max(ax - rA, ex - rE) - g, Math.max(ay - rA, ey - rE) - g, Math.min(ax + rA, ex + rE) + g, Math.min(ay + rA, ey + rE) + g];
                    box = box ? [Math.min(box[0], bx[0]), Math.min(box[1], bx[1]), Math.max(box[2], bx[2]), Math.max(box[3], bx[3])] : bx;
                }
                if (!ok || top < MIN_VALUE) continue;
                const bb = [Math.max(0, Math.floor(box[0])), Math.max(0, Math.floor(box[1])), Math.min(w, Math.ceil(box[2])), Math.min(h, Math.ceil(box[3]))];
                if (bb[2] <= bb[0] || bb[3] <= bb[1]) continue;
                ghosts.push({ a, b, box: bb, ch });
            }
        }
    }
    let sb = null;
    const sv = I * p.starburst_intensity * SB_GAIN;
    if (sv > 0 && p.starburst_size > 0) {
        const S = ((p.starburst_size * Math.sqrt(w * w + h * h)) / 2) * (fstop / 8);
        const f = SB_WAVES.map((ws) => ws.map((nm) => ((SB_N / 2) / S) * (550 / nm)));
        const r = (S * 690) / 550 + 1;
        const box = [Math.max(0, Math.floor(light[0] - r)), Math.max(0, Math.floor(light[1] - r)), Math.min(w, Math.ceil(light[0] + r)), Math.min(h, Math.ceil(light[1] + r))];
        if (box[2] > box[0] && box[3] > box[1])
            sb = { x: light[0], y: light[1], f, v: [sv * tint[0], sv * tint[1], sv * tint[2]], box, table: starburstTable(blades, rot, round) };
    }
    return { cx, cy, soft, blades, rot, round, ghosts, sb };
}

/** The flare `setup` describes, added to `src` (its alpha kept); without one, the flare alone with its luminance as alpha. */
export function flareImage(src, setup, w, h) {
    const acc = new Float64Array(w * h * 3);
    const { cx, cy, soft, blades, rot, round } = setup;
    // Inside the aperture's inner circle its cover is 1, outside its outer one 0: only the ring between needs the
    // edge's angle (the numpy twin does the same); the front element's rim likewise.
    const eMin = blades < 3 || round >= 1 ? 1 : Math.cos(Math.PI / blades) + (1 - Math.cos(Math.PI / blades)) * round;
    for (const g of setup.ghosts) {
        const [x0, y0, x1, y1] = g.box;
        const lim = g.ch.map((c) => {
            const tIn = eMin * (1 - soft / (2 * c.rA)), tOut = 1 + soft / (2 * c.rA), eIn = 1 - soft / (2 * c.rE);
            return [tIn > 0 ? tIn * tIn : -1, tOut * tOut * (1 + 1e-9), eIn > 0 ? eIn * eIn : -1];
        });
        for (let y = y0; y < y1; y++) {
            const dy = y + 0.5 - cy;
            for (let x = x0; x < x1; x++) {
                const dx = x + 0.5 - cx, o = (y * w + x) * 3;
                for (let k = 0; k < 3; k++) {
                    const c = g.ch[k], [in2, out2, e2in] = lim[k];
                    const ax = c.sA * dx + c.oAx, ay = c.sA * dy + c.oAy, r2 = ax * ax + ay * ay;
                    let covA;
                    if (r2 <= in2) covA = 1;
                    else if (r2 < out2) covA = clamp01(0.5 - ((Math.sqrt(r2) / edgeAt(blades, rot, round, Math.atan2(ay, ax)) - 1) * c.rA) / soft);
                    else continue;
                    if (covA <= 0) continue;
                    const ex = c.sE * dx + c.oEx, ey = c.sE * dy + c.oEy, e2 = ex * ex + ey * ey;
                    const covE = e2 <= e2in ? 1 : clamp01(0.5 - ((Math.sqrt(e2) - 1) * c.rE) / soft);
                    acc[o + k] += c.v * covA * covE;
                }
            }
        }
    }
    const sb = setup.sb;
    if (sb) {
        const [x0, y0, x1, y1] = sb.box;
        for (let y = y0; y < y1; y++) {
            const dy = y + 0.5 - sb.y;
            for (let x = x0; x < x1; x++) {
                const dx = x + 0.5 - sb.x, o = (y * w + x) * 3;
                for (let k = 0; k < 3; k++) {
                    const f = sb.f[k];
                    const s = sbSample(sb.table, dx * f[0], dy * f[0]) + sbSample(sb.table, dx * f[1], dy * f[1]) + sbSample(sb.table, dx * f[2], dy * f[2]);
                    acc[o + k] += sb.v[k] * (s / 3);
                }
            }
        }
    }
    const out = { w, h, data: new Float32Array(w * h * 4) }, d = out.data;
    for (let i = 0, j = 0; i < w * h * 4; i += 4, j += 3) {
        const r = acc[j], g = acc[j + 1], b = acc[j + 2];
        if (src) { const s = src.data; d[i] = s[i] + r; d[i + 1] = s[i + 1] + g; d[i + 2] = s[i + 2] + b; d[i + 3] = s[i + 3]; }
        else { d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = clamp01(0.2126 * r + 0.7152 * g + 0.0722 * b); }
    }
    return out;
}
