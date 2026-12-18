"""The "auto" tangent of a key, as the viewer draws it (js/imageViewer_autoTangent.js).

A slope worked out from the keys on either side, so the curve runs smoothly
through the key and follows when a neighbour moves. The first and last key are
flat, a peak or a dip is flat, a stepped segment beside it makes it flat;
otherwise the line from the key before to the key after, held to three times the
gentler side so the curve never overshoots. Used by comp_model (the comp's
render) and usd_io (baking a scene), which must agree with the page.
"""

AUTO = "auto"


def _minus(a, b):
    return b - a


def auto_key_slope(keys, i, value_of, diff=_minus):
    if i <= 0 or i >= len(keys) - 1:
        return 0.0
    p, k, n = keys[i - 1], keys[i], keys[i + 1]
    if p.get("ease") == "hold" or k.get("ease") == "hold":
        return 0.0
    h1, h2 = k["f"] - p["f"], n["f"] - k["f"]
    if h1 <= 0 or h2 <= 0:
        return 0.0
    try:
        v = float(value_of(k))
        d1 = float(diff(float(value_of(p)), v)) / h1
        d2 = float(diff(v, float(value_of(n)))) / h2
    except (TypeError, ValueError):
        return 0.0
    if d1 * d2 <= 0:
        return 0.0
    m = (h1 * d1 + h2 * d2) / (h1 + h2)
    cap = 3 * min(abs(d1), abs(d2))
    return min(abs(m), cap) * (1.0 if m > 0 else -1.0)


def segment_slopes(keys, i, value_of, fallback, diff=_minus):
    """The slopes segment i -> i + 1 starts and ends with where no handle is hand-set."""
    a, b = keys[i], keys[i + 1]
    plain = fallback(a.get("ease"))
    if a.get("ease") == "linear":
        return plain, plain
    m0 = auto_key_slope(keys, i, value_of, diff) if a.get("ease") == AUTO else plain
    m1 = auto_key_slope(keys, i + 1, value_of, diff) if b.get("ease") == AUTO else plain
    return m0, m1


MIN_LENGTH_SHARE = 0.01


def handle_length(w, axis):
    """One component of a key's handle length (`wi` / `wo`, frames), or None when it has none."""
    if w is None:
        return None
    x = w[axis] if isinstance(w, (list, tuple)) else w
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    return x if x == x and abs(x) != float("inf") else None


def weighted_segment(p0, p1, m0, m1, w0, w1, local, span):
    """One component of a segment whose handles have lengths of their own (the
    page's weightedSegment in js/imageViewer_scene3d.js): a cubic Bezier in time and
    value through (0, p0), (w0, p0 + m0 w0), (span - w1, p1 - m1 w1), (span, p1),
    read `local` frames into the segment. A third of the span on both sides is
    the plain cubic Hermite."""
    if not span > 0:
        return p0
    w0 = max(span * MIN_LENGTH_SHARE, min(span, abs(w0)))
    w1 = max(span * MIN_LENGTH_SHARE, min(span, abs(w1)))
    x1, x2 = w0, span - w1

    def x_at(u):
        v = 1 - u
        return 3 * v * v * u * x1 + 3 * v * u * u * x2 + u * u * u * span

    x = max(0.0, min(float(span), float(local)))
    lo, hi, u = 0.0, 1.0, x / span
    for _ in range(60):
        at = x_at(u)
        if abs(at - x) < 1e-9 * span:
            break
        if at < x:
            lo = u
        else:
            hi = u
        u = (lo + hi) / 2
    v = 1 - u
    y1, y2 = p0 + m0 * w0, p1 - m1 * w1
    return v * v * v * p0 + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u * p1
