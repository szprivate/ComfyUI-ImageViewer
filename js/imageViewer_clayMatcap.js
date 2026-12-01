// The Clay look: a grey override on every mesh, shaded by the scene's lights,
// plus a soft fill seen from the camera so the shapes still read where the
// lights do not reach (Sebastian 2026-12-01; before that it was this fill alone,
// and before that lights alone - an interior with its own lights came out one
// flat grey).
//
// The fill is a picture of a lit sphere ("matcap"): the material looks up each
// surface's direction AS SEEN FROM THE CAMERA in it, which needs no light, no
// shadow and no environment, and works the same in every pane and in a render.
// The picture is worked out here, not loaded: a soft sky / ground light, a key
// from the upper left in front, a weaker fill from the lower right, a little
// gloss on the key's side and a faint bright edge where a surface turns away.
// Pure (no three.js, no DOM), so the numbers can be checked under node.

/** The clay's own colour (sRGB hex) and how much of the camera fill it gives off. */
export const CLAY_GREY = 0x8a8a8a;
export const CLAY_FILL = 0.35;

const norm = (x, y, z) => {
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
};

// Lights in view space: x right, y up, z towards the viewer.
export const CLAY_LIGHTS = Object.freeze({
    albedo: 0.68,
    sky: 0.42, ground: 0.12,            // the soft light from above / below
    key: { dir: norm(-0.55, 0.62, 0.56), strength: 0.78 },
    fill: { dir: norm(0.7, -0.15, 0.45), strength: 0.22 },
    gloss: { strength: 0.10, power: 28 },
    edge: { strength: 0.06, power: 3 },
});

const toSrgb = (v) => {
    const c = Math.min(1, Math.max(0, v));
    return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
};

/** The linear grey of a surface whose direction seen from the camera is n (unit). */
export function clayShade(n, L = CLAY_LIGHTS) {
    const [x, y, z] = n;
    const dot = (d) => Math.max(0, d[0] * x + d[1] * y + d[2] * z);
    const hemi = L.ground + (L.sky - L.ground) * (0.5 + 0.5 * y);
    const diffuse = hemi + L.key.strength * dot(L.key.dir) + L.fill.strength * dot(L.fill.dir);
    const h = norm(L.key.dir[0], L.key.dir[1], L.key.dir[2] + 1);
    const gloss = L.gloss.strength * Math.pow(dot(h), L.gloss.power);
    const edge = L.edge.strength * Math.pow(1 - Math.max(0, z), L.edge.power);
    return L.albedo * diffuse + gloss + edge;
}

/**
 * The matcap picture, size x size RGBA bytes, sRGB encoded, row 0 at the
 * BOTTOM (a three.js DataTexture's first row is v = 0). Pixels outside the
 * sphere's disc repeat its edge, so filtering at the rim finds no black.
 */
export function clayMatcapPixels(size = 128, L = CLAY_LIGHTS) {
    const px = new Uint8Array(size * size * 4);
    for (let j = 0; j < size; j++) {
        const y = ((j + 0.5) / size) * 2 - 1;
        for (let i = 0; i < size; i++) {
            let x = ((i + 0.5) / size) * 2 - 1;
            let yy = y;
            let r2 = x * x + yy * yy;
            if (r2 > 1) { const r = Math.sqrt(r2); x /= r; yy /= r; r2 = 1; }
            const z = Math.sqrt(Math.max(0, 1 - r2));
            const g = Math.round(toSrgb(clayShade([x, yy, z], L)) * 255);
            const o = (j * size + i) * 4;
            px[o] = px[o + 1] = px[o + 2] = g;
            px[o + 3] = 255;
        }
    }
    return px;
}
