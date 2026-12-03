"""Comp's PhysicalFlare: lens flare from a light, worked out from a lens.

The numpy twin of js/imageViewer_compFlare.js (read that file's head for how it works): the same steps in the same
order, in float64, the picture stored float32. tests/test_comp_parity.py renders the same comps with both.
Imports only numpy, so comp_model can load it with or without the package (``_sibling``).
"""
from __future__ import annotations

import math

import numpy as np

FLARE_LIGHTS = ["position", "brightest", "3D light"]
FLARE_COATINGS = ["single layer", "uncoated"]

WAVES = [650, 550, 450]
SB_WAVES = [[610, 650, 690], [510, 550, 590], [430, 460, 490]]
LD, LF, LC = 0.5876, 0.4861, 0.6563
COAT_N = 1.38
GHOST_GAIN = 40
MIN_VALUE = 1e-4
SB_GAIN = 1000
SB_N = 256

# Made-up lens prescriptions (the page's FLARE_LENSES, row for row): [radius, gap, index after, Abbe number, semi-aperture].
FLARE_LENSES = {
    "prime 50mm f/1.8": {"focal": 50, "fmin": 1.8, "film": 36, "stop": 5, "s": [
        [34.2, 4.4, 1.744, 44.8, 15], [112, 0.3, 1, 0, 15], [22.6, 6.2, 1.697, 55.5, 13], [61, 1.6, 1.689, 31.1, 12],
        [15.3, 6, 1, 0, 10], [0, 6, 1, 0, 9], [-17.9, 1.4, 1.717, 29.5, 9.5], [120, 5.6, 1.744, 44.8, 11],
        [-24, 0.3, 1, 0, 11.5], [89, 4, 1.697, 55.5, 12], [-71, 30, 1, 0, 12]]},
    "wide 24mm f/2.8": {"focal": 24, "fmin": 2.8, "film": 36, "stop": 7, "s": [
        [48, 2, 1.62, 60.3, 22], [18, 9, 1, 0, 16], [60, 4.5, 1.785, 25.7, 14], [-160, 3, 1, 0, 13],
        [26, 5, 1.713, 53.9, 9], [-40, 1.2, 1.785, 25.7, 8.5], [55, 2.5, 1, 0, 8], [0, 3, 1, 0, 7],
        [-90, 1.2, 1.805, 25.4, 7.5], [22, 4.5, 1.62, 60.3, 8], [-22, 0.2, 1, 0, 8.5], [120, 3.5, 1.713, 53.9, 9.5],
        [-38, 30, 1, 0, 10]]},
    "tele 135mm f/2.8": {"focal": 135, "fmin": 2.8, "film": 36, "stop": 5, "s": [
        [72.2, 6.5, 1.497, 81.6, 26], [-282.3, 0.3, 1, 0, 26], [36.8, 7, 1.497, 81.6, 24], [-205.8, 2.5, 1.72, 34.7, 23],
        [63.5, 14, 1, 0, 20], [0, 12, 1, 0, 16], [-153.5, 2, 1.62, 36.3, 14], [56.1, 6, 1, 0, 14],
        [92.5, 4, 1.744, 44.8, 14], [-106.6, 60, 1, 0, 14]]},
    "vintage 58mm f/2": {"focal": 58, "fmin": 2, "film": 36, "stop": 4, "s": [
        [24.7, 3.5, 1.611, 58.8, 10], [-203.8, 2.5, 1, 0, 10], [-45.2, 1, 1.603, 38, 8.5], [23.4, 2, 1, 0, 8],
        [0, 2, 1, 0, 7], [-86, 1, 1.523, 51.5, 7.5], [21.2, 3.5, 1.611, 58.8, 8], [-33, 40, 1, 0, 8.5]]},
    "zoom 24-70mm at 50mm f/2.8": {"focal": 50, "fmin": 2.8, "film": 36, "stop": 9, "s": [
        [110, 2, 1.847, 23.8, 26], [55, 8, 1.603, 60.6, 25], [-900, 0.2, 1, 0, 25], [48, 5.5, 1.729, 54.7, 22],
        [140, 6, 1, 0, 21], [90, 1.2, 1.883, 40.8, 13], [40, 5, 1, 0, 11], [-120, 1, 1.729, 54.7, 11],
        [80, 3.5, 1, 0, 11], [0, 4, 1, 0, 9], [-120, 3, 1.62, 60.3, 9.5], [36, 4, 1.497, 81.6, 10],
        [-30, 1.2, 1.834, 37.2, 10], [-90, 2, 1, 0, 10], [60, 3.5, 1.589, 61.1, 10.5], [-45, 0.2, 1, 0, 10.5],
        [26, 4.5, 1.497, 81.6, 10.5], [-26, 1.2, 1.806, 33.3, 10.5], [70, 30, 1, 0, 10.5]]},
}
FLARE_LENS_NAMES = list(FLARE_LENSES)


def _clamp01(v):
    return 0.0 if v < 0 else 1.0 if v > 1 else v


def _round_js(x):
    return int(math.floor(x + 0.5))


def index_at(n, V, um, chroma):
    if n == 1 or not (V > 0):
        return n
    B = (((n - 1) / V) / (1 / (LF * LF) - 1 / (LC * LC))) * chroma
    return n - B / (LD * LD) + B / (um * um)


def reflectance(n1, n2, nm, tuned):
    if not (tuned > 0):
        r = (n1 - n2) / (n1 + n2)
        return r * r
    r1 = (n1 - COAT_N) / (n1 + COAT_N)
    r2 = (COAT_N - n2) / (COAT_N + n2)
    d = (math.pi * tuned) / nm
    c, s = math.cos(d), math.sin(d)
    nr, ni, dr, di = r1 + r2 * c, -r2 * s, 1 + r1 * r2 * c, -r1 * r2 * s
    return (nr * nr + ni * ni) / (dr * dr + di * di)


def coat_tuned(k):
    return 440 + ((k * 67) % 220)


def _direct_path(S):
    return [(k, 1) for k in range(S)]


def ghost_path(S, a, b):
    p = [(k, 1) for k in range(a)]
    p.append((a, 0))
    p += [(k, -1) for k in range(a - 1, b, -1)]
    p.append((b, 0))
    p += [(k, 1) for k in range(b + 1, S)]
    return p


def _trace(L, ns, path, y, u, to_film):
    zc, ya = L["z"][0], math.nan
    for k, how in path:
        y = y + u * (L["z"][k] - zc)
        zc = L["z"][k]
        if k == L["stop"]:
            if ya != ya:
                ya = y
            continue
        c = 1 / L["R"][k] if L["R"][k] else 0
        if how == 0:
            u = -2 * c * y - u
            continue
        before = ns[k - 1] if k > 0 else 1
        after = ns[k]
        n1, n2 = (before, after) if how > 0 else (after, before)
        u = (n1 * (u + c * y)) / n2 - c * y
    if to_film:
        y = y + u * (L["zs"] - zc)
    return ya, y, u


_BUILT = {}


def build_lens(name):
    if name in _BUILT:
        return _BUILT[name]
    L = FLARE_LENSES.get(name) or FLARE_LENSES[FLARE_LENS_NAMES[0]]
    S = len(L["s"])
    R = [r[0] for r in L["s"]]
    t = [r[1] for r in L["s"]]
    n = [r[2] for r in L["s"]]
    V = [r[3] for r in L["s"]]
    h = [r[4] for r in L["s"]]
    z = [0]
    for k in range(1, S):
        z.append(z[k - 1] + t[k - 1])
    lens = {"R": R, "z": z, "h": h, "n": n, "V": V, "stop": L["stop"], "zs": z[S - 1], "S": S}
    _, y1, u1 = _trace(lens, list(n), _direct_path(S), 1, 0, False)
    efl, bfd = -1 / u1, -y1 / u1
    k = L["focal"] / efl
    hs = [v * k for v in h]
    hs[0] = max(hs[0], (1.25 * L["focal"]) / (2 * L["fmin"]))
    out = {"R": [v * k for v in R], "z": [v * k for v in z], "h": hs, "n": n, "V": V, "stop": L["stop"], "S": S,
           "zs": (z[S - 1] + bfd) * k, "focal": L["focal"], "fmin": L["fmin"], "film": L["film"], "efl": efl, "bfd": bfd}
    ya, _, _ = _trace(out, list(n), _direct_path(S), 1, 0, True)
    _, yb, _ = _trace(out, list(n), _direct_path(S), 0, 1, True)
    out["Aa"], out["Bd"] = ya, yb
    _BUILT[name] = out
    return out


def _poly_edge(n, rot, a):
    seg = (2 * math.pi) / n
    x = math.fmod(a - rot + math.pi / 2, seg)
    if x < 0:
        x += seg
    return math.cos(math.pi / n) / math.cos(x - math.pi / n)


def _edge_at(blades, rot, rnd, a):
    if blades < 3 or rnd >= 1:
        return 1.0
    pe = _poly_edge(blades, rot, a)
    return pe + (1 - pe) * rnd


def _edge_arr(blades, rot, rnd, a):
    """_edge_at over an array of angles (JS's % keeps the dividend's sign, as np.fmod)."""
    if blades < 3 or rnd >= 1:
        return np.ones_like(a)
    seg = (2 * math.pi) / blades
    x = np.fmod(a - rot + math.pi / 2, seg)
    x = np.where(x < 0, x + seg, x)
    pe = math.cos(math.pi / blades) / np.cos(x - math.pi / blades)
    return pe + (1 - pe) * rnd


def brightest_point(img, threshold):
    s = np.asarray(img, np.float64)
    h, w = s.shape[:2]
    L = 0.2126 * s[..., 0] + 0.7152 * s[..., 1] + 0.0722 * s[..., 2]
    top = float(L.max()) if L.size else 0.0
    if not (top > 0):
        return None
    cut = top * _clamp01(threshold)
    m = L >= cut
    Lw = np.where(m, L, 0.0)
    sw = float(Lw.sum())
    if not (sw > 0):
        return None
    X = np.arange(w, dtype=np.float64)[None, :] + 0.5
    Y = np.arange(h, dtype=np.float64)[:, None] + 0.5
    return [float((Lw * X).sum()) / sw, float((Lw * Y).sum()) / sw]


def aperture_mask(blades, rot, rnd):
    N, ra = SB_N, SB_N / 8
    j = np.arange(N, dtype=np.float64)
    c = np.zeros((N, N), np.int32)
    for sy in range(4):
        for sx in range(4):
            x = (j + (sx + 0.5) / 4 - N / 2)[None, :]
            y = (j + (sy + 0.5) / 4 - N / 2)[:, None]
            x, y = np.broadcast_to(x, (N, N)), np.broadcast_to(y, (N, N))
            r = np.sqrt(x * x + y * y) / ra
            c += ((r <= 1) & (r <= _edge_arr(blades, rot, rnd, np.arctan2(y, x)))).astype(np.int32)
    return c / 16


_SB = {}


def starburst_table(blades, rot, rnd):
    key = (blades, rot, rnd)
    if key in _SB:
        return _SB[key]
    N = SB_N
    m = aperture_mask(blades, rot, rnd)
    F = np.fft.fft2(m)
    dc = float(m.sum())
    d2 = dc * dc
    P = (F.real * F.real + F.imag * F.imag) / d2 if d2 > 0 else np.zeros((N, N))
    out = np.roll(P, (N // 2, N // 2), axis=(0, 1))
    if len(_SB) > 8:
        _SB.pop(next(iter(_SB)))
    _SB[key] = out
    return out


def _sb_sample(T, u, v):
    """The table at (u, v) cells from its middle (arrays), bilinear, 0 outside."""
    N = SB_N
    x, y = u + N / 2, v + N / 2
    x0, y0 = np.floor(x), np.floor(y)
    fx, fy = x - x0, y - y0
    xi, yi = x0.astype(np.int64), y0.astype(np.int64)
    pad = np.zeros((N + 2, N + 2))
    pad[1:-1, 1:-1] = T

    def at(i, j):
        ok = (i >= -1) & (j >= -1) & (i <= N) & (j <= N)
        ii, jj = np.clip(i + 1, 0, N + 1), np.clip(j + 1, 0, N + 1)
        return np.where(ok, pad[jj, ii], 0.0)
    return at(xi, yi) * ((1 - fx) * (1 - fy)) + at(xi + 1, yi) * (fx * (1 - fy)) + at(xi, yi + 1) * ((1 - fx) * fy) + at(xi + 1, yi + 1) * (fx * fy)


def flare_setup(p, w, h, scale, light):
    L = build_lens(p.get("lens"))
    try:
        fs = float(p.get("fstop"))
    except (TypeError, ValueError):
        fs = 0
    fstop = max(fs or L["fmin"], L["fmin"])
    pxmm, cx, cy = L["film"] / w, w / 2, h / 2
    tx = ((light[0] - cx) * pxmm) / L["Bd"]
    ty = ((light[1] - cy) * pxmm) / L["Bd"]
    h_stop = abs(L["Aa"]) * (L["focal"] / (2 * fstop))
    h0 = L["h"][0]
    tint = p.get("tint") or [1, 1, 1, 1]
    I = p["intensity"]
    blades = _round_js(p["blades"])
    rot = (p["aperture_rotation"] * math.pi) / 180
    rnd = _clamp01(p["roundness"])
    soft = max(0.75, p["softness"] * scale)
    chroma = p["chroma"]
    coated = p.get("coating") != "uncoated"
    ns_of = [[index_at(n, L["V"][k], nm / 1000, chroma) for k, n in enumerate(L["n"])] for nm in WAVES]
    ghosts = []
    gI = I * p["ghost_intensity"] * GHOST_GAIN
    if gI > 0:
        for a in range(1, L["S"]):
            if a == L["stop"]:
                continue
            for b in range(a):
                if b == L["stop"]:
                    continue
                path = ghost_path(L["S"], a, b)
                ch, box, top, ok = [], None, 0.0, True
                for k in range(3):
                    ns, nm = ns_of[k], WAVES[k]
                    Aa, As0, _ = _trace(L, ns, path, 1, 0, True)
                    Ba, Bs, _ = _trace(L, ns, path, 0, 1, True)
                    if Aa != Aa or abs(Aa) < 1e-12:
                        ok = False
                        break
                    As = (-1e-9 if As0 < 0 else 1e-9) if abs(As0) < 1e-9 else As0

                    def refl(s):
                        return reflectance(ns[s - 1] if s > 0 else 1, ns[s], nm, coat_tuned(s) if coated else 0)
                    v = (((gI * refl(a)) * refl(b)) / (As * As)) * tint[k]
                    sA = ((Aa / As) * pxmm) / h_stop
                    ob = (Ba - (Aa * Bs) / As) / h_stop
                    oAx, oAy = ob * tx, ob * ty
                    rA = 1 / abs(sA)
                    if rA < 1:
                        sA, oAx, oAy, v, rA = sA * rA, oAx * rA, oAy * rA, v * (rA * rA), 1
                    sE = pxmm / (As * h0)
                    oEx, oEy = (-Bs * tx) / (As * h0), (-Bs * ty) / (As * h0)
                    rE = 1 / abs(sE)
                    ch.append({"sA": sA, "oAx": oAx, "oAy": oAy, "sE": sE, "oEx": oEx, "oEy": oEy, "v": v, "rA": rA, "rE": rE})
                    top = max(top, abs(v))
                    ax, ay, ex, ey, g = cx - oAx / sA, cy - oAy / sA, cx - oEx / sE, cy - oEy / sE, soft + 1
                    bx = [max(ax - rA, ex - rE) - g, max(ay - rA, ey - rE) - g, min(ax + rA, ex + rE) + g, min(ay + rA, ey + rE) + g]
                    box = bx if box is None else [min(box[0], bx[0]), min(box[1], bx[1]), max(box[2], bx[2]), max(box[3], bx[3])]
                if not ok or top < MIN_VALUE:
                    continue
                bb = [max(0, math.floor(box[0])), max(0, math.floor(box[1])), min(w, math.ceil(box[2])), min(h, math.ceil(box[3]))]
                if bb[2] <= bb[0] or bb[3] <= bb[1]:
                    continue
                ghosts.append({"a": a, "b": b, "box": bb, "ch": ch})
    sb = None
    sv = I * p["starburst_intensity"] * SB_GAIN
    if sv > 0 and p["starburst_size"] > 0:
        S = ((p["starburst_size"] * math.sqrt(w * w + h * h)) / 2) * (fstop / 8)
        f = [[((SB_N / 2) / S) * (550 / nm) for nm in ws] for ws in SB_WAVES]
        r = (S * 690) / 550 + 1
        box = [max(0, math.floor(light[0] - r)), max(0, math.floor(light[1] - r)), min(w, math.ceil(light[0] + r)), min(h, math.ceil(light[1] + r))]
        if box[2] > box[0] and box[3] > box[1]:
            sb = {"x": light[0], "y": light[1], "f": f, "v": [sv * tint[0], sv * tint[1], sv * tint[2]], "box": box,
                  "table": starburst_table(blades, rot, rnd)}
    return {"cx": cx, "cy": cy, "soft": soft, "blades": blades, "rot": rot, "round": rnd, "ghosts": ghosts, "sb": sb}


def _ghost_channel(acc, setup, k, e_min):
    """Channel k of every ghost added into acc (h x w): the page's loop, worked on whole boxes. Inside the aperture's
    inner circle its cover is 1 and outside its outer one 0, so only the ring between needs the edge's angle (the
    same numbers, far fewer of them); the front element's rim likewise."""
    cx, cy, soft = setup["cx"], setup["cy"], setup["soft"]
    blades, rot, rnd = setup["blades"], setup["rot"], setup["round"]
    for g in setup["ghosts"]:
        x0, y0, x1, y1 = g["box"]
        c = g["ch"][k]
        dx = np.arange(x0, x1, dtype=np.float64)[None, :] + 0.5 - cx
        dy = np.arange(y0, y1, dtype=np.float64)[:, None] + 0.5 - cy
        ax, ay = c["sA"] * dx + c["oAx"], c["sA"] * dy + c["oAy"]
        r2 = ax * ax + ay * ay
        rA, rE = c["rA"], c["rE"]
        t_in = e_min * (1 - soft / (2 * rA))
        t_out = 1 + soft / (2 * rA)
        cov = (r2 <= (t_in * t_in if t_in > 0 else -1.0)).astype(np.float64)
        ring = (r2 < t_out * t_out * (1 + 1e-9)) & (cov == 0)
        if ring.any():
            yy, xx = np.nonzero(ring)
            a1, a2 = ax[0, xx], ay[yy, 0]
            rr = np.sqrt(r2[yy, xx])
            cov[yy, xx] = np.clip(0.5 - ((rr / _edge_arr(blades, rot, rnd, np.arctan2(a2, a1)) - 1) * rA) / soft, 0, 1)
        if not cov.any():
            continue
        ex, ey = c["sE"] * dx + c["oEx"], c["sE"] * dy + c["oEy"]
        e2 = ex * ex + ey * ey
        e_in = 1 - soft / (2 * rE)
        covE = (e2 <= (e_in * e_in if e_in > 0 else -1.0)).astype(np.float64)
        edge = (covE == 0) & (cov > 0)
        if edge.any():
            yy, xx = np.nonzero(edge)
            covE[yy, xx] = np.clip(0.5 - ((np.sqrt(e2[yy, xx]) - 1) * rE) / soft, 0, 1)
        acc[y0:y1, x0:x1] += (c["v"] * cov) * covE


def flare_image(src, setup, w, h):
    blades, rnd = setup["blades"], setup["round"]
    e_min = 1.0 if blades < 3 or rnd >= 1 else math.cos(math.pi / blades) + (1 - math.cos(math.pi / blades)) * rnd
    planes = [np.zeros((h, w), np.float64) for _ in range(3)]
    if setup["ghosts"]:
        # The three channels side by side (numpy lets go of the interpreter while it works).
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(3) as ex:
            list(ex.map(lambda k: _ghost_channel(planes[k], setup, k, e_min), range(3)))
    acc = np.stack(planes, axis=-1)
    sb = setup["sb"]
    if sb:
        x0, y0, x1, y1 = sb["box"]
        dx = np.broadcast_to(np.arange(x0, x1, dtype=np.float64)[None, :] + 0.5 - sb["x"], (y1 - y0, x1 - x0))
        dy = np.broadcast_to(np.arange(y0, y1, dtype=np.float64)[:, None] + 0.5 - sb["y"], (y1 - y0, x1 - x0))
        T = sb["table"]
        for k in range(3):
            f = sb["f"][k]
            s = _sb_sample(T, dx * f[0], dy * f[0]) + _sb_sample(T, dx * f[1], dy * f[1]) + _sb_sample(T, dx * f[2], dy * f[2])
            acc[y0:y1, x0:x1, k] += sb["v"][k] * (s / 3)
    out = np.empty((h, w, 4), np.float32)
    if src is not None:
        s = np.asarray(src, np.float32)
        out[..., :3] = s[..., :3] + acc
        out[..., 3] = s[..., 3]
    else:
        out[..., :3] = acc
        lum = 0.2126 * acc[..., 0] + 0.7152 * acc[..., 1] + 0.0722 * acc[..., 2]
        out[..., 3] = np.clip(lum, 0, 1)
    return out
