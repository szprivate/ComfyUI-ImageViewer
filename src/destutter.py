"""Destutter: find the frames of a film whose motion stalls, and rebuild only those.

Generated films (video models especially) often stutter: a frame repeats, or
barely moves, and the next one jumps to catch up. This module

1. measures the motion of every frame against the one before it, on a small
   grey copy: the mean absolute difference and, where a flow can be had, the
   mean optical-flow length (`motion_profile`);
2. flags a frame whose motion is near zero, or far below the motion around it
   (`find_stutter`; the level around a frame is a high percentile of its
   neighbours, so a film that repeats every other frame is still caught), and
   groups the flagged frames into runs, each held by the good frame before and
   the good frame after it;
3. rebuilds each run between those two good frames (`destutter`): a run of N
   bad frames gets N new frames in the same places, so the frame count - and a
   film's sound - stays as it was. Their timing follows the speed of the film
   on both sides (the frame before the run against its own previous one, the
   frame after against its own next one): a cubic ease from the speed going in
   to the speed coming out, so the motion neither brakes nor jumps through the
   gap. Good frames are never touched.

Rebuilding uses a frame interpolation model when one is installed as ComfyUI
nodes ("RIFE VFI" / "FILM VFI" of the Frame Interpolation pack), else an
optical-flow warp of both good frames towards the moment, blended by how well
each side's flow agrees with the other's (OpenCV's DIS flow when cv2 is there,
else a pyramidal Lucas-Kanade flow in numpy), else a cross-fade.

A run is only reported, not rebuilt, when it is longer than `max_run`, touches
the last frame, or has a cut inside its gap.

Pure numpy; cv2 and torch are optional and imported when used. Frames are
H x W x C float32 in 0..1, handed in by a `get(i)` callable so a long film is
never copied whole."""
from __future__ import annotations

import numpy as np

METHODS = ("auto", "rife", "film", "flow", "blend")
MAX_RUN = 8
SENSITIVITY = 0.5

SMALL = 192          # width of the grey copy the motion is measured on
DUPLICATE = 1e-3     # mean abs difference under this is a repeated frame
NOISE_DIFF = 0.003   # below this level of motion around a frame, nothing is flagged
NOISE_FLOW = 0.15    # px on the small copy, the same for the flow
CUT_RATIO = 6.0      # motion this many times the level around it (and big) is a cut
CUT_DIFF = 0.12
CATCH_UP = 0.6     # share of the expected motion through a run's gap that makes it a stall
CUT_RESIDUAL = 0.04  # what the flow cannot explain, over which (and 4x the level) a step is a cut
LEVEL_WINDOW = 6     # frames each side the level around a frame is read from
LEVEL_PCT = 70
FLOW_SIDE = 1024     # longest side the rebuild's flow is computed at (cv2)
FLOW_SIDE_NP = 512   # ... with the numpy flow


# ── small helpers ────────────────────────────────────────────────────────────

def _grey(frame):
    f = np.asarray(frame, dtype=np.float32)
    if f.ndim == 2:
        return f
    c = f.shape[2]
    if c >= 3:
        return f[..., 0] * 0.299 + f[..., 1] * 0.587 + f[..., 2] * 0.114
    return f[..., 0]


def _shrink(img, width):
    """Box-average `img` (H x W [x C]) down to about `width` pixels across."""
    h, w = img.shape[:2]
    k = max(1, int(w // max(1, width)))
    if k == 1:
        return np.asarray(img, dtype=np.float32)
    h2, w2 = (h // k) * k, (w // k) * k
    a = np.asarray(img[:h2, :w2], dtype=np.float32)
    shape = (h2 // k, k, w2 // k, k) + a.shape[2:]
    return a.reshape(shape).mean(axis=(1, 3))


def small_grey(frame, width=SMALL):
    return _shrink(_grey(frame), width)


def _cv2():
    try:
        import cv2  # noqa: WPS433
        return cv2
    except Exception:
        return None


def _box(a, r):
    """Mean over a (2r+1)^2 window, edges clamped, via an integral image."""
    if r <= 0:
        return a
    p = np.pad(a, r + 1, mode="edge")
    s = p.cumsum(0).cumsum(1)
    n = 2 * r + 1
    h, w = a.shape
    out = (s[n:n + h, n:n + w] - s[:h, n:n + w] - s[n:n + h, :w] + s[:h, :w])
    return out / float(n * n)


def _resize(img, h, w):
    """Bilinear resize of H x W [x C] to h x w (numpy, or cv2 when there)."""
    cv2 = _cv2()
    img = np.asarray(img, dtype=np.float32)
    if img.shape[0] == h and img.shape[1] == w:
        return img
    if cv2 is not None:
        return cv2.resize(img, (w, h), interpolation=cv2.INTER_LINEAR if w > img.shape[1] else cv2.INTER_AREA)
    ys = (np.arange(h) + 0.5) * img.shape[0] / h - 0.5
    xs = (np.arange(w) + 0.5) * img.shape[1] / w - 0.5
    gx, gy = np.meshgrid(xs, ys)
    return _sample(img, gx, gy)


def _sample(img, x, y):
    """Bilinear sample of img at float coordinates (edges clamped)."""
    h, w = img.shape[:2]
    x = np.clip(x, 0, w - 1)
    y = np.clip(y, 0, h - 1)
    x0 = np.floor(x).astype(np.int32)
    y0 = np.floor(y).astype(np.int32)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)
    fx = (x - x0).astype(np.float32)
    fy = (y - y0).astype(np.float32)
    if img.ndim == 3:
        fx = fx[..., None]
        fy = fy[..., None]
    top = img[y0, x0] * (1 - fx) + img[y0, x1] * fx
    bot = img[y1, x0] * (1 - fx) + img[y1, x1] * fx
    return top * (1 - fy) + bot * fy


def warp(img, flow):
    """img sampled at x + flow(x): the picture pulled along `flow` (H x W x 2)."""
    h, w = flow.shape[:2]
    gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
    mx = gx + flow[..., 0]
    my = gy + flow[..., 1]
    cv2 = _cv2()
    img = np.asarray(img, dtype=np.float32)
    if cv2 is not None and (img.ndim == 2 or img.shape[2] <= 4):
        out = cv2.remap(img, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        return out.reshape(img.shape[:2] + img.shape[2:])
    return _sample(np.asarray(img, dtype=np.float32), mx, my)


# ── optical flow ─────────────────────────────────────────────────────────────

def _lk_flow(a, b, levels=4, iters=4, radius=4):
    """Dense flow from a to b (a(x) ~ b(x + flow)) - pyramidal Lucas-Kanade."""
    pa, pb = [a.astype(np.float32)], [b.astype(np.float32)]
    for _ in range(levels - 1):
        if min(pa[-1].shape) < 16:
            break
        pa.append(_shrink(pa[-1], pa[-1].shape[1] // 2))
        pb.append(_shrink(pb[-1], pb[-1].shape[1] // 2))
    flow = np.zeros(pa[-1].shape + (2,), np.float32)
    for lvl in range(len(pa) - 1, -1, -1):
        A, B = pa[lvl], pb[lvl]
        if flow.shape[:2] != A.shape:
            sy = A.shape[0] / flow.shape[0]
            sx = A.shape[1] / flow.shape[1]
            flow = _resize(flow, A.shape[0], A.shape[1])
            flow[..., 0] *= sx
            flow[..., 1] *= sy
        gy, gx = np.gradient(A)
        sxx = _box(gx * gx, radius)
        sxy = _box(gx * gy, radius)
        syy = _box(gy * gy, radius)
        det = sxx * syy - sxy * sxy
        reg = 1e-4 + 0.01 * (sxx + syy)
        for _ in range(iters):
            bw = warp(B, flow)
            it = bw - A
            sxt = _box(gx * it, radius)
            syt = _box(gy * it, radius)
            d = det + reg * (sxx + syy) + reg * reg
            du = -((syy + reg) * sxt - sxy * syt) / d
            dv = -((sxx + reg) * syt - sxy * sxt) / d
            flow[..., 0] += np.clip(du, -2, 2)
            flow[..., 1] += np.clip(dv, -2, 2)
        flow[..., 0] = _box(flow[..., 0], 1)
        flow[..., 1] = _box(flow[..., 1], 1)
    return flow


_DIS = {}


def flow(a, b):
    """Dense flow from grey `a` to grey `b` (0..1 floats): a(x) ~ b(x + flow)."""
    cv2 = _cv2()
    if cv2 is not None:
        try:
            dis = _DIS.get("medium")
            if dis is None:
                dis = _DIS["medium"] = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
            ua = np.clip(a * 255 + 0.5, 0, 255).astype(np.uint8)
            ub = np.clip(b * 255 + 0.5, 0, 255).astype(np.uint8)
            return dis.calc(ua, ub, None)
        except Exception:
            pass
    return _lk_flow(a, b)


def has_cv2():
    return _cv2() is not None


# ── finding the stutter ──────────────────────────────────────────────────────

def motion_profile(get, n, use_flow=True, width=SMALL, residual=None):
    """Per frame i >= 1: (diff[i], flow[i]) against frame i - 1. Index 0 is nan.

    flow is None when not measured. *residual*, a list, is filled with what is
    left of each difference once the flow has moved the frame back (a cut
    leaves much, motion little)."""
    diff = np.full(n, np.nan, np.float32)
    fl = np.full(n, np.nan, np.float32) if use_flow else None
    res = np.full(n, np.nan, np.float32)
    prev = None
    for i in range(n):
        cur = small_grey(get(i), width)
        if prev is not None:
            diff[i] = float(np.mean(np.abs(cur - prev)))
            if fl is not None:
                if diff[i] < DUPLICATE * 0.1:
                    fl[i] = 0.0
                    res[i] = diff[i]
                else:
                    f = flow(prev, cur)
                    fl[i] = float(np.mean(np.hypot(f[..., 0], f[..., 1])))
                    m = 4   # leave the edges out: what moved in there has no match
                    back = warp(cur, f)[m:-m, m:-m]
                    res[i] = float(np.mean(np.abs(back - prev[m:-m, m:-m])))
        prev = cur
    if residual is not None:
        residual[:] = res.tolist()
    return diff, fl


def _levels(x, cuts, window=LEVEL_WINDOW, pct=LEVEL_PCT, side=0):
    """The motion around each frame: a high percentile of its neighbours (not
    itself, no cuts). *side* -1 reads only the frames before, +1 only after."""
    n = len(x)
    out = np.full(n, np.nan, np.float32)
    for i in range(1, n):
        lo = max(1, i - window) if side <= 0 else i + 1
        hi = min(n, i + window + 1) if side >= 0 else i
        vals = [x[j] for j in range(lo, hi) if j != i and not cuts[j] and np.isfinite(x[j])]
        if vals:
            out[i] = float(np.percentile(vals, pct))
    return out


def threshold(sensitivity):
    """Share of the motion around it under which a frame counts as a stall."""
    s = min(1.0, max(0.0, float(sensitivity)))
    return 0.12 + 0.48 * s


def find_stutter(diff, fl=None, sensitivity=SENSITIVITY, max_run=MAX_RUN, residual=None):
    """Flag stalled frames and group them into runs. Returns a dict:

    flagged [i], cuts [i] (a cut lies between i - 1 and i), runs
    [{start, end, before, after, rebuild, why}], ratio [per frame].

    A frame is a stall when its motion is far below the motion on BOTH sides
    of it (so a film easing in from rest or out to a stop is left alone), or
    when it repeats the frame before. A run of three or more after which the
    motion does not catch up is a hold, not a stutter: only reported."""
    n = len(diff)
    d = np.asarray(diff, np.float32)
    cuts = np.zeros(n, bool)
    res = np.asarray(residual, np.float32) if residual is not None and len(residual) == n else None
    if res is not None and np.isfinite(res[1:]).any():
        lvl_r = _levels(res, cuts)
        for i in range(1, n):
            if np.isfinite(res[i]) and np.isfinite(lvl_r[i]) and res[i] > max(CUT_RESIDUAL, 4 * lvl_r[i]):
                cuts[i] = True
    else:
        lvl0 = _levels(d, cuts)
        for i in range(1, n):
            if np.isfinite(lvl0[i]) and d[i] > max(CUT_DIFF, CUT_RATIO * lvl0[i]):
                cuts[i] = True
    lvl_d = _levels(d, cuts)
    side_d = (_levels(d, cuts, side=-1), _levels(d, cuts, side=1))
    f = np.asarray(fl, np.float32) if fl is not None else None
    lvl_f = _levels(f, cuts) if f is not None else None
    side_f = (_levels(f, cuts, side=-1), _levels(f, cuts, side=1)) if f is not None else None
    ratio = np.full(n, np.nan, np.float32)
    thr = threshold(sensitivity)

    def against(x, sides, i):
        a, b = sides[0][i], sides[1][i]
        if not (np.isfinite(a) and np.isfinite(b)):
            return np.nan
        return x[i] / max(min(a, b), 1e-6)

    flagged = []
    for i in range(1, n):
        if cuts[i] or not np.isfinite(lvl_d[i]):
            continue
        moving = lvl_d[i] > NOISE_DIFF
        r = against(d, side_d, i)
        if f is not None and np.isfinite(f[i]) and np.isfinite(lvl_f[i]):
            moving = moving and lvl_f[i] > NOISE_FLOW
            rf = against(f, side_f, i)
            r = 0.5 * (r + rf) if np.isfinite(r) and np.isfinite(rf) else np.nan
        ratio[i] = r
        if not moving:
            continue
        if d[i] < DUPLICATE or (np.isfinite(r) and r < thr):
            flagged.append(i)
    dups = {i for i in flagged if d[i] < DUPLICATE}
    runs = []
    for i in flagged:
        if runs and runs[-1]["end"] == i - 1:
            runs[-1]["end"] = i
        else:
            runs.append({"start": i, "end": i})
    measure = f if f is not None else d
    lvl_m = lvl_f if f is not None else lvl_d
    kept = []
    for r in runs:
        r["before"], r["after"] = r["start"] - 1, r["end"] + 1
        length = r["end"] - r["start"] + 1
        span = r["after"] - r["before"]
        # Does the motion catch up after the run (a stall, then a jump)? A film
        # slowing to turn round, or holding still, does not.
        catch = None
        if r["after"] < n:
            level = np.nanmax([lvl_m[r["before"]] if r["before"] >= 1 else np.nan, lvl_m[r["after"]]])
            if np.isfinite(level) and level > 0:
                catch = float(np.nansum(measure[r["start"]:r["after"] + 1])) / (span * level)
        r["catch_up"] = None if catch is None else round(catch, 3)
        repeated = all(j in dups for j in range(r["start"], r["end"] + 1))
        if catch is not None and catch < CATCH_UP and not repeated:
            continue            # slowing down by itself: not a stutter
        why = ""
        if r["after"] >= n:
            why = "runs to the last frame"
        elif length > max_run:
            why = f"{length} frames, longer than {max_run}"
        elif any(cuts[j] for j in range(r["start"], r["after"] + 1)):
            why = "a cut lies inside it"
        elif length >= 3 and catch is not None and catch < CATCH_UP:
            why = "a hold: the motion does not catch up after it"
        r["rebuild"] = not why
        r["why"] = why
        kept.append(r)
    runs = kept
    flagged = [i for r in runs for i in range(r["start"], r["end"] + 1)]
    return {"flagged": flagged, "cuts": [int(i) for i in np.nonzero(cuts)[0]],
            "runs": runs, "ratio": ratio, "threshold": thr}


# ── timing through a run ─────────────────────────────────────────────────────

def run_times(span, speed_in=None, speed_out=None, mean=None):
    """Where, between the good frame before (0) and after (1), each of the
    span - 1 frames in between belongs.

    Evenly spaced when the speeds on either side are unknown; else a cubic
    ease whose slope at each end is that side's speed against the mean speed
    through the gap, held to a gentle range so a bad measure cannot fold time
    back."""
    taus = np.arange(1, span, dtype=np.float64) / span
    if not mean or mean <= 0:
        return taus.tolist()

    def slope(v):
        if v is None or not np.isfinite(v) or v <= 0:
            return 1.0
        return float(min(1.6, max(0.5, v / mean)))
    m0, m1 = slope(speed_in), slope(speed_out)
    t = taus
    s = (-2 * t ** 3 + 3 * t ** 2) + (t ** 3 - 2 * t ** 2 + t) * m0 + (t ** 3 - t ** 2) * m1
    s = np.clip(np.maximum.accumulate(s), 0.0, 1.0)
    return s.tolist()


# ── rebuilding ───────────────────────────────────────────────────────────────

def _flow_side(h, w, side):
    k = max(1.0, max(h, w) / float(side))
    return max(8, int(round(h / k))), max(8, int(round(w / k)))


def flow_pair(a, b):
    """Full-size flows a->b and b->a for two frames (computed smaller, scaled up)."""
    h, w = a.shape[:2]
    side = FLOW_SIDE if has_cv2() else FLOW_SIDE_NP
    fh, fw = _flow_side(h, w, side)
    ga = _resize(_grey(a), fh, fw)
    gb = _resize(_grey(b), fh, fw)
    out = []
    for f in (flow(ga, gb), flow(gb, ga)):
        if (fh, fw) != (h, w):
            f = _resize(f, h, w)
            f[..., 0] *= w / fw
            f[..., 1] *= h / fh
        out.append(f.astype(np.float32))
    return out


def flow_inbetween(a, b, flows, t):
    """The picture at t (0 = a, 1 = b) from both sides' flows.

    The flow from the moment t back to each frame is approximated from the two
    flows between the frames (constant motion); each side's warp is weighted by
    its nearness in time and by how well the two flows agree there, so a part
    hidden on one side is taken from the other."""
    f_ab, f_ba = flows
    f_t0 = -(1 - t) * t * f_ab + t * t * f_ba
    f_t1 = (1 - t) * (1 - t) * f_ab - t * (1 - t) * f_ba
    wa = warp(a, f_t0)
    wb = warp(b, f_t1)
    # agreement: going a->b then back b->a should come home
    back = warp(f_ba, f_ab)
    err_a = np.hypot(*(f_ab + back).transpose(2, 0, 1))
    fwd = warp(f_ab, f_ba)
    err_b = np.hypot(*(f_ba + fwd).transpose(2, 0, 1))
    ca = np.exp(-(warp(err_a, f_t0) ** 2) / 8.0)
    cb = np.exp(-(warp(err_b, f_t1) ** 2) / 8.0)
    w0 = (1 - t) * ca + 1e-4
    w1 = t * cb + 1e-4
    out = (w0[..., None] * wa + w1[..., None] * wb) / (w0 + w1)[..., None]
    return np.clip(out, 0.0, 1.0).astype(np.float32)


def blend_inbetween(a, b, t):
    return ((1 - t) * np.asarray(a, np.float32) + t * np.asarray(b, np.float32)).astype(np.float32)


# Frame interpolation models, when the Frame Interpolation node pack is installed.
VFI_NODES = {"rife": "RIFE VFI", "film": "FILM VFI"}


def _vfi_class(kind):
    try:
        import nodes as comfy_nodes  # ComfyUI's own module
    except Exception:
        return None
    return getattr(comfy_nodes, "NODE_CLASS_MAPPINGS", {}).get(VFI_NODES.get(kind, ""))


def models_installed():
    return {k: _vfi_class(k) is not None for k in VFI_NODES}


def _vfi_ckpt(cls):
    try:
        spec = cls.INPUT_TYPES()["required"]["ckpt_name"]
        choices = spec[0]
        default = spec[1].get("default") if len(spec) > 1 and isinstance(spec[1], dict) else None
        return default if default in choices else choices[0]
    except Exception:
        return None


def vfi_inbetweens(kind, a, b, times):
    """The pictures at `times` between a and b from the installed model, or None.

    The nodes space their frames evenly: times that are not even are read off a
    finer run (4x) at the nearest step."""
    cls = _vfi_class(kind)
    if cls is None:
        return None
    import torch  # noqa: WPS433 - ComfyUI's
    span = len(times) + 1
    even = all(abs(t - (k + 1) / span) < 0.02 for k, t in enumerate(times))
    mult = span if even else min(64, 4 * span)
    node = cls()
    kwargs = {"frames": torch.from_numpy(np.stack([a, b]).astype(np.float32)),
              "multiplier": int(mult), "clear_cache_after_n_frames": 10}
    ck = _vfi_ckpt(cls)
    if ck is not None:
        kwargs["ckpt_name"] = ck
    out = getattr(node, cls.FUNCTION)(**kwargs)
    seq = out[0] if isinstance(out, (tuple, list)) else out
    if isinstance(seq, dict):
        seq = seq.get("result", [None])[0]
    seq = seq.detach().cpu().float().numpy()
    if len(seq) < mult + 1:
        return None
    return [np.clip(seq[int(round(t * mult))], 0, 1).astype(np.float32) for t in times]


def pick_method(method):
    """What `method` comes to on this install."""
    method = method if method in METHODS else "auto"
    if method == "auto":
        for k in ("rife", "film"):
            if _vfi_class(k) is not None:
                return k
        return "flow"
    if method in VFI_NODES and _vfi_class(method) is None:
        return "flow"
    return method


def rebuild_run(get, run, times, method):
    """New frames for one run (list in order), and the method that made them."""
    a = np.asarray(get(run["before"]), np.float32)
    b = np.asarray(get(run["after"]), np.float32)
    if method in VFI_NODES:
        try:
            got = vfi_inbetweens(method, a[..., :3], b[..., :3], times)
            if got is not None:
                if a.shape[2] > 3:  # keep an alpha channel blended
                    got = [np.concatenate([g, blend_inbetween(a[..., 3:], b[..., 3:], t)], 2)
                           for g, t in zip(got, times)]
                return got, method
        except Exception as e:  # noqa: BLE001
            print(f"[Destutter] {VFI_NODES[method]} failed ({e}); using optical flow")
        method = "flow"
    if method == "blend":
        return [blend_inbetween(a, b, t) for t in times], "blend"
    flows = flow_pair(a, b)
    return [flow_inbetween(a, b, flows, t) for t in times], "flow"


def destutter(get, n, sensitivity=SENSITIVITY, max_run=MAX_RUN, method="auto",
              rebuild=True, use_flow=True):
    """Find and rebuild the stutter of a film of `n` frames read through `get(i)`.

    Returns (replacements {index: frame}, report dict)."""
    residual = [np.nan] * n
    diff, fl = motion_profile(get, n, use_flow=use_flow, residual=residual)
    found = find_stutter(diff, fl, sensitivity=sensitivity, max_run=max_run, residual=residual)
    measure = fl if fl is not None else diff
    chosen = pick_method(method) if rebuild else None
    out = {}
    used = set()
    for r in found["runs"]:
        if not (rebuild and r["rebuild"]):
            continue
        span = r["after"] - r["before"]
        # The speed going in, coming out, and the mean through the gap.
        sin = measure[r["before"]] if r["before"] >= 1 and r["before"] not in found["flagged"] \
            and r["before"] not in found["cuts"] else None
        nxt = r["after"] + 1
        sout = measure[nxt] if nxt < n and nxt not in found["flagged"] and nxt not in found["cuts"] else None
        total = float(np.nansum(measure[r["start"]:r["after"] + 1]))
        times = run_times(span, sin, sout, total / span if total > 0 else None)
        frames, how = rebuild_run(get, r, times, chosen)
        r["method"] = how
        r["times"] = [round(t, 3) for t in times]
        used.add(how)
        for i, f in zip(range(r["start"], r["end"] + 1), frames):
            out[i] = f
    report = {
        "frames": int(n),
        "flagged": [int(i) for i in found["flagged"]],
        "rebuilt": sorted(int(i) for i in out),
        "cuts": found["cuts"],
        "runs": found["runs"],
        "method": chosen,
        "methods_used": sorted(used),
        "threshold": round(found["threshold"], 3),
        "flow_measured": fl is not None,
        "motion": [None if not np.isfinite(v) else round(float(v), 5) for v in measure],
    }
    return out, report


def report_text(rep):
    """A short human summary of `destutter`'s report."""
    runs = rep.get("runs") or []
    if not rep.get("flagged"):
        return f"Destutter: no stutter found in {rep.get('frames', 0)} frames."
    lines = [f"Destutter: {len(rep['flagged'])} of {rep['frames']} frames stutter, in {len(runs)} "
             f"run{'s' if len(runs) != 1 else ''}; {len(rep.get('rebuilt') or [])} rebuilt"
             + (f" ({', '.join(rep['methods_used'])})." if rep.get("methods_used") else ".")]
    for r in runs:
        span = f"{r['start']}" if r["start"] == r["end"] else f"{r['start']}-{r['end']}"
        if r.get("rebuild") and r.get("method"):
            lines.append(f"  frames {span}: rebuilt between {r['before']} and {r['after']} ({r['method']})")
        elif r.get("rebuild"):
            lines.append(f"  frames {span}: found")
        else:
            lines.append(f"  frames {span}: left as they are - {r['why']}")
    return "\n".join(lines)

