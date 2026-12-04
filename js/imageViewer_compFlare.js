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
// - An anamorphic lens has a group of CYLINDRICAL elements in front (a row's sixth number 1): curved across, flat
//   up and down. Paraxial rays in the two planes do not mix, so every path is traced twice - with the across
//   curvatures and with the up-and-down ones - and a ghost gets its own size and place on each axis (the ovals).
//   The cylinders make an afocal group (its air gap is solved for that), which squeezes the view across by the
//   squeeze factor; the picture is the film stretched back out, so the ghosts and the starburst come out wider
//   than tall. The streak is the light the cylinders scatter along their curved axis: a line through the light
//   across the whole frame, in the colour of the lens's coatings.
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
const ST_GAIN = 1;                             // an anamorphic streak's core at the light, for a light of intensity 1
export const STREAK_GLOW = 5, STREAK_GLOW_GAIN = 0.2;  // the streak's glow: this many times as thick, this bright
export const SB_N = 256;                       // the starburst's table: SB_N x SB_N, the aperture SB_N / 8 across its radius

/**
 * Made-up lens prescriptions. `s`: one row per surface, [radius (mm, 0 flat), gap to the next (mm), index of
 * what follows (1 air), its Abbe number (0 air), semi-aperture (mm)]; the last gap is replaced by the back focus.
 * `stop`: the row that is the aperture. `fmin`: the widest f-number. `film`: the film's width (mm). Anamorphic: a
 * sixth number 1 makes a surface a cylinder (curved across only), `afocal` is the row whose gap is solved so that the
 * cylinders make an afocal group, `streak` the colour of the streak.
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
    "fast 35mm f/1.4": { focal: 35, fmin: 1.4, film: 36, stop: 7, s: [
        [60, 2.5, 1.517, 64.2, 22], [28, 8, 1, 0, 19], [45, 6, 1.835, 42.7, 18], [400, 0.3, 1, 0, 17],
        [24, 6.5, 1.773, 49.6, 15], [60, 1.5, 1.648, 33.8, 13], [16.5, 6.5, 1, 0, 11], [0, 6, 1, 0, 10.5],
        [-17, 1.5, 1.755, 27.5, 10.5], [-200, 6, 1.804, 46.6, 12], [-26, 0.3, 1, 0, 12.5], [100, 5, 1.773, 49.6, 13],
        [-55, 30, 1, 0, 13]] },
    "ultra wide 14mm f/2.8": { focal: 14, fmin: 2.8, film: 36, stop: 8, s: [
        [70, 3, 1.773, 49.6, 34], [32, 12, 1, 0, 27], [55, 2.5, 1.697, 55.5, 22], [20, 10, 1, 0, 17],
        [-80, 2, 1.62, 60.3, 15], [40, 1, 1, 0, 14], [45, 7, 1.785, 25.7, 14], [-70, 6, 1, 0, 13], [0, 3, 1, 0, 8],
        [40, 4, 1.62, 60.3, 9], [-20, 1.2, 1.805, 25.4, 9], [-60, 0.3, 1, 0, 9.5], [80, 4, 1.497, 81.6, 10],
        [-25, 30, 1, 0, 10.5]] },
    "portrait 85mm f/1.4": { focal: 85, fmin: 1.4, film: 36, stop: 5, s: [
        [60, 7, 1.773, 49.6, 28], [400, 0.3, 1, 0, 27], [38, 8, 1.773, 49.6, 25], [90, 2, 1.648, 33.8, 23],
        [26, 10, 1, 0, 18], [0, 8, 1, 0, 17], [-28, 2, 1.689, 31.1, 17], [-300, 9, 1.773, 49.6, 19],
        [-38, 0.3, 1, 0, 20], [150, 6, 1.697, 55.5, 21], [-110, 40, 1, 0, 21]] },
    "triplet 40mm f/3.5": { focal: 40, fmin: 3.5, film: 36, stop: 4, s: [
        [16, 4, 1.62, 60.3, 7], [-120, 3, 1, 0, 7], [-30, 1.2, 1.617, 36.6, 6], [15, 2, 1, 0, 5.5],
        [0, 2, 1, 0, 5], [60, 3.5, 1.62, 60.3, 6], [-24, 30, 1, 0, 6]] },
    "petzval 85mm f/2.2": { focal: 85, fmin: 2.2, film: 36, stop: 3, s: [
        [55, 7, 1.517, 64.2, 20], [-45, 2, 1.617, 36.6, 20], [-400, 25, 1, 0, 20], [0, 10, 1, 0, 16],
        [60, 2, 1.617, 36.6, 15], [28, 1.5, 1, 0, 14], [30, 6, 1.517, 64.2, 14], [-90, 40, 1, 0, 14]] },
    "cine zoom 25-250mm at 100mm f/3": { focal: 100, fmin: 3, film: 36, stop: 14, s: [
        [200, 2.5, 1.805, 25.4, 40], [90, 10, 1.497, 81.6, 38], [-500, 0.3, 1, 0, 38], [80, 7, 1.497, 81.6, 35],
        [250, 0.3, 1, 0, 34], [60, 6, 1.603, 60.6, 30], [130, 8, 1, 0, 29], [200, 1.5, 1.883, 40.8, 16],
        [28, 5, 1, 0, 14], [-60, 1.3, 1.729, 54.7, 13], [35, 4, 1.847, 23.8, 13], [300, 10, 1, 0, 13],
        [-40, 1.5, 1.729, 54.7, 12], [-200, 4, 1, 0, 12], [0, 4, 1, 0, 11], [90, 4, 1.603, 60.6, 12],
        [-60, 0.3, 1, 0, 12], [40, 6, 1.497, 81.6, 12], [-40, 1.5, 1.834, 37.2, 12], [120, 8, 1, 0, 12],
        [50, 5, 1.589, 61.1, 12], [-80, 0.3, 1, 0, 12], [30, 5, 1.497, 81.6, 11], [-30, 1.5, 1.806, 33.3, 11],
        [80, 40, 1, 0, 11]] },
    "anamorphic 50mm 2x f/2.8": { focal: 50, fmin: 2.8, film: 44, stop: 9, afocal: 1, streak: [0.3, 0.55, 1], s: [
        [200, 3, 1.62, 60.3, 30, 1], [45, 88, 1, 0, 28, 1], [164.5, 6, 1.62, 60.3, 30, 1], [-400, 5, 1, 0, 30, 1],
        [34.2, 4.4, 1.744, 44.8, 15], [112, 0.3, 1, 0, 15], [22.6, 6.2, 1.697, 55.5, 13], [61, 1.6, 1.689, 31.1, 12],
        [15.3, 6, 1, 0, 10], [0, 6, 1, 0, 9], [-17.9, 1.4, 1.717, 29.5, 9.5], [120, 5.6, 1.744, 44.8, 11],
        [-24, 0.3, 1, 0, 11.5], [89, 4, 1.697, 55.5, 12], [-71, 30, 1, 0, 12]] },
    "anamorphic 75mm 1.33x f/2.8": { focal: 75, fmin: 2.8, film: 34, stop: 9, afocal: 1, streak: [1, 0.62, 0.3], s: [
        [300, 3, 1.62, 60.3, 30, 1], [65, 36, 1, 0, 28, 1], [142, 6, 1.62, 60.3, 30, 1], [-500, 5, 1, 0, 30, 1],
        [72.2, 6.5, 1.497, 81.6, 26], [-282.3, 0.3, 1, 0, 26], [36.8, 7, 1.497, 81.6, 24], [-205.8, 2.5, 1.72, 34.7, 23],
        [63.5, 14, 1, 0, 20], [0, 12, 1, 0, 16], [-153.5, 2, 1.62, 36.3, 14], [56.1, 6, 1, 0, 14],
        [92.5, 4, 1.744, 44.8, 14], [-106.6, 60, 1, 0, 14]] },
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
/** Curvatures of `R` (0 flat): across (`x`) and up and down (`y`, where a cylinder is flat). */
const curvatures = (R, cyl) => ({ x: R.map((r) => (r ? 1 / r : 0)), y: R.map((r, k) => (r && !cyl[k] ? 1 / r : 0)) });

/**
 * The lens scaled to its focal length: {R, z, h, n, V, Cx, Cy, stop, zs (film), Aa (direct, entrance to stop), Bd
 * (direct, angle to film), Bdx (the same across), sq (the squeeze: 1 without cylinders), streak}.
 */
export function buildLens(name) {
    if (built.has(name)) return built.get(name);
    const L = FLARE_LENSES[name] || FLARE_LENSES[FLARE_LENS_NAMES[0]];
    const S = L.s.length;
    const R = L.s.map((r) => r[0]), t = L.s.map((r) => r[1]), n = L.s.map((r) => r[2]), V = L.s.map((r) => r[3]), h = L.s.map((r) => r[4]);
    const cyl = L.s.map((r) => r[5] === 1);
    const anamorphic = cyl.some(Boolean);
    const zOf = () => { const z = [0]; for (let k = 1; k < S; k++) z.push(z[k - 1] + t[k - 1]); return z; };
    const nd = n.slice();
    if (anamorphic) {
        // The cylinders' air gap that makes them afocal across: a parallel ray leaves them parallel. The slope it
        // leaves with is linear in the gap, so two traces find it.
        const last = cyl.lastIndexOf(true), g = L.afocal;
        const slope = (gap) => {
            t[g] = gap;
            const C = curvatures(R, cyl);
            return trace({ z: zOf(), stop: -1 }, nd, directPath(last + 1), 1, 0, false, C.x).u;
        };
        const u0 = slope(0), u1 = slope(1);
        t[g] = -u0 / (u1 - u0);
    }
    const z = zOf();
    const C0 = curvatures(R, cyl);
    const lens = { z, stop: L.stop, zs: z[S - 1] };
    // The focal length and back focus at the d line (up and down: the cylinders are flat there): a ray in at height 1, parallel.
    const r1 = trace(lens, nd, directPath(S), 1, 0, false, C0.y);
    const efl = -1 / r1.u, bfd = -r1.y / r1.u;
    const k = L.focal / efl;
    // The front element at least a quarter wider than the entrance pupil at the widest f-number.
    const hs = h.map((v) => v * k);
    hs[0] = Math.max(hs[0], (1.25 * L.focal) / (2 * L.fmin));
    const Rs = R.map((v) => v * k), C = curvatures(Rs, cyl);
    const out = { R: Rs, z: z.map((v) => v * k), h: hs, n, V, Cx: C.x, Cy: C.y, stop: L.stop, S,
        zs: (z[S - 1] + bfd) * k, focal: L.focal, fmin: L.fmin, film: L.film, efl, bfd, anamorphic, streak: L.streak || null };
    const a = trace(out, nd, directPath(S), 1, 0, true, C.y), b = trace(out, nd, directPath(S), 0, 1, true, C.y);
    out.Aa = a.ya; out.Bd = b.y;
    out.Bdx = anamorphic ? trace(out, nd, directPath(S), 0, 1, true, C.x).y : b.y;
    out.sq = anamorphic ? out.Bd / out.Bdx : 1;
    built.set(name, out);
    return out;
}
/** Whether the lens has an anamorphic streak. */
export const lensHasStreak = (name) => !!(FLARE_LENSES[name] || FLARE_LENSES[FLARE_LENS_NAMES[0]]).streak;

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
 * follows surface k) and the surfaces' curvatures `C` in the ray's plane: {ya: its height the first time it
 * crosses the stop, y, u}; `toFilm`: carried on to the film.
 */
function trace(L, ns, path, y, u, toFilm, C) {
    let zc = L.z[0], ya = NaN;
    for (const [k, how] of path) {
        y = y + u * (L.z[k] - zc); zc = L.z[k];
        if (k === L.stop) { if (ya !== ya) ya = y; continue; }
        const c = C[k];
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
 * {sAx, sAy, oAx, oAy, sEx, sEy, oEx, oEy, v, rA, rE, ...}]}], sb: {x, y, f: [3 x 3 scales], kx, v: [3], box, table}
 * | null, st: {x, y, len, t, v: [3], box} | null}.
 * A ghost channel's pixel (dx, dy) from the middle: the aperture's coordinates a = (sAx dx, sAy dy) + oA (inside
 * when |a| is under the edge), the front element's e = (sEx dx, sEy dy) + oE (inside when |e| < 1); rA / rE are
 * their radii in pixels (for the soft edges; an oval's the mean of its two).
 */
export function flareSetup(p, w, h, scale, light) {
    const L = buildLens(p.lens);
    const fstop = Math.max(Number(p.fstop) || L.fmin, L.fmin);
    const pxmm = L.film / w, cx = w / 2, cy = h / 2;
    // Across, an anamorphic picture is the film stretched by the squeeze: a pixel is less film.
    const pxx = L.anamorphic ? pxmm / L.sq : pxmm;
    const tx = ((light[0] - cx) * pxx) / L.Bdx, ty = ((light[1] - cy) * pxmm) / L.Bd;   // the light's angle
    const hStop = Math.abs(L.Aa) * (L.focal / (2 * fstop)), h0 = L.h[0];
    const tint = p.tint || [1, 1, 1, 1], I = p.intensity;
    const blades = Math.round(p.blades), rot = (p.aperture_rotation * Math.PI) / 180, round = clamp01(p.roundness);
    const soft = Math.max(0.75, p.softness * scale);
    const chroma = p.chroma;
    const coated = p.coating !== "uncoated";
    const nsOf = WAVES.map((nm) => L.n.map((n, k) => indexAt(n, L.V[k], nm / 1000, chroma)));
    const ghosts = [];
    const gI = I * p.ghost_intensity * GHOST_GAIN;
    // One axis of a ghost (its plane's curvatures C, px film mm a pixel): the scale on the aperture and on the
    // front element, the aperture's offset for a unit angle (ob), the radius in pixels, f the power kept in focus.
    const axis = (ns, path, C, px) => {
        const r1 = trace(L, ns, path, 1, 0, true, C), r2 = trace(L, ns, path, 0, 1, true, C);
        const Aa = r1.ya, As0 = r1.y, Ba = r2.ya, Bs = r2.y;
        if (Aa !== Aa || Math.abs(Aa) < 1e-12) return null;
        const As = Math.abs(As0) < 1e-9 ? (As0 < 0 ? -1e-9 : 1e-9) : As0;
        let sA = ((Aa / As) * px) / hStop;
        const ob = (Ba - (Aa * Bs) / As) / hStop;
        let rA = 1 / Math.abs(sA), f = 1;
        // A ghost in focus: drawn a pixel across, its power kept.
        if (rA < 1) { sA = sA * rA; f = rA; rA = 1; }
        const sE = px / (As * h0);
        return { As, Bs, sA, ob, rA, f, sE, rE: 1 / Math.abs(sE) };
    };
    if (gI > 0) {
        for (let a = 1; a < L.S; a++) {
            if (a === L.stop) continue;
            for (let b = 0; b < a; b++) {
                if (b === L.stop) continue;
                const path = ghostPath(L.S, a, b), ch = [];
                let box = null, top = 0, ok = true;
                for (let k = 0; k < 3; k++) {
                    const ns = nsOf[k], nm = WAVES[k];
                    const Y = axis(ns, path, L.Cy, pxmm), X = L.anamorphic ? axis(ns, path, L.Cx, pxx) : Y;
                    if (!Y || !X) { ok = false; break; }
                    const oAx = (X.ob * tx) * X.f, oAy = (Y.ob * ty) * Y.f;
                    const oEx = (-X.Bs * tx) / (X.As * h0), oEy = (-Y.Bs * ty) / (Y.As * h0);
                    const refl = (s) => reflectance(s > 0 ? ns[s - 1] : 1, ns[s], nm, coated ? coatTuned(s) : 0);
                    let v = (((gI * refl(a)) * refl(b)) / Math.abs(X.As * Y.As)) * tint[k];
                    if (L.anamorphic) v = v * (pxx / pxmm);
                    v = v * (X.f * Y.f);
                    const rA = Math.sqrt(X.rA * Y.rA), rE = Math.sqrt(X.rE * Y.rE);
                    const c = { sAx: X.sA, sAy: Y.sA, oAx, oAy, sEx: X.sE, sEy: Y.sE, oEx, oEy, v, rA, rE };
                    ch.push(c);
                    if (Math.abs(v) > top) top = Math.abs(v);
                    // Its box: the aperture's disc cut by the front element's, a soft edge more.
                    const ax = cx - oAx / X.sA, ay = cy - oAy / Y.sA, ex = cx - oEx / X.sE, ey = cy - oEy / Y.sE, g = soft + 1;
                    const bx = [Math.max(ax - X.rA, ex - X.rE) - g, Math.max(ay - Y.rA, ey - Y.rE) - g, Math.min(ax + X.rA, ex + X.rE) + g, Math.min(ay + Y.rA, ey + Y.rE) + g];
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
        // Stretched across with the picture.
        const kx = 1 / L.sq;
        const r = (S * 690) / 550 + 1, rx = r * L.sq;
        const box = [Math.max(0, Math.floor(light[0] - rx)), Math.max(0, Math.floor(light[1] - r)), Math.min(w, Math.ceil(light[0] + rx)), Math.min(h, Math.ceil(light[1] + r))];
        if (box[2] > box[0] && box[3] > box[1])
            sb = { x: light[0], y: light[1], f, kx, v: [sv * tint[0], sv * tint[1], sv * tint[2]], box, table: starburstTable(blades, rot, round) };
    }
    let st = null;
    const stv = L.streak ? I * (Number(p.streak) || 0) * ST_GAIN : 0;
    if (stv > 0) {
        // The streak: falls to 1/e at `streak_length` of the frame's width either side, `streak_width` pixels thick.
        const len = Math.max(1e-3, Number(p.streak_length) || 0) * w, t = Math.max(0.5, (Number(p.streak_width) || 0) * scale * 0.5);
        const ry = STREAK_GLOW * t * 4 + 1, rx = len * 12;
        const box = [Math.max(0, Math.floor(light[0] - rx)), Math.max(0, Math.floor(light[1] - ry)), Math.min(w, Math.ceil(light[0] + rx)), Math.min(h, Math.ceil(light[1] + ry))];
        if (box[2] > box[0] && box[3] > box[1])
            st = { x: light[0], y: light[1], len, t, v: [0, 1, 2].map((k) => stv * L.streak[k] * tint[k]), box };
    }
    return { cx, cy, soft, blades, rot, round, ghosts, sb, st };
}

/** The streak's brightness (times its colour) dx, dy pixels from the light: a sharp core and a wide faint glow. */
export function streakAt(st, dx, dy) {
    const q = dy / st.t, qg = q / STREAK_GLOW;
    return Math.exp(-Math.abs(dx) / st.len) * (Math.exp(-0.5 * q * q) + STREAK_GLOW_GAIN * Math.exp(-0.5 * qg * qg));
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
                    const ax = c.sAx * dx + c.oAx, ay = c.sAy * dy + c.oAy, r2 = ax * ax + ay * ay;
                    let covA;
                    if (r2 <= in2) covA = 1;
                    else if (r2 < out2) covA = clamp01(0.5 - ((Math.sqrt(r2) / edgeAt(blades, rot, round, Math.atan2(ay, ax)) - 1) * c.rA) / soft);
                    else continue;
                    if (covA <= 0) continue;
                    const ex = c.sEx * dx + c.oEx, ey = c.sEy * dy + c.oEy, e2 = ex * ex + ey * ey;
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
                    const s = sbSample(sb.table, dx * f[0] * sb.kx, dy * f[0]) + sbSample(sb.table, dx * f[1] * sb.kx, dy * f[1]) + sbSample(sb.table, dx * f[2] * sb.kx, dy * f[2]);
                    acc[o + k] += sb.v[k] * (s / 3);
                }
            }
        }
    }
    const st = setup.st;
    if (st) {
        const [x0, y0, x1, y1] = st.box;
        for (let y = y0; y < y1; y++) {
            const dy = y + 0.5 - st.y;
            for (let x = x0; x < x1; x++) {
                const s = streakAt(st, x + 0.5 - st.x, dy), o = (y * w + x) * 3;
                for (let k = 0; k < 3; k++) acc[o + k] += st.v[k] * s;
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
