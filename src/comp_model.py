"""Comp: the compositing document (``*.comp.json``) and its pixel arithmetic, in numpy.

The same arithmetic as ``js/imageViewer_compModel.js`` (the Comp space's preview): the render, the
``Image Viewer Comp`` node and the routes run this one. ``tests/test_comp_parity.py`` renders the same
comps with both and compares them, and checks that the node table here is the page's.

Pictures are ``float32 [H, W, 4]``: linear light, premultiplied RGBA, top row first. Keys use Motion's
model and interpolation (``imageViewer_mgScene.js`` ``valueAt``), ported in :func:`value_at`.

No ComfyUI, aiohttp or torch in here, so it can be tested on its own.
"""
from __future__ import annotations

import copy
import math
import re

import numpy as np


def _sibling(name):
    """A module beside this one, whether this one was imported as part of the package or loaded from its file."""
    try:
        import importlib
        return importlib.import_module(f"{__package__}.{name}") if __package__ else importlib.import_module(name)
    except ImportError:
        import importlib.util
        import os
        import sys
        key = f"_comp_sibling_{name}"
        if key in sys.modules:
            return sys.modules[key]
        spec = importlib.util.spec_from_file_location(key, os.path.join(os.path.dirname(os.path.abspath(__file__)), f"{name}.py"))
        mod = importlib.util.module_from_spec(spec)
        sys.modules[key] = mod
        spec.loader.exec_module(mod)
        return mod


G3 = _sibling("comp_3d")
AT = _sibling("auto_tangent")
RL = _sibling("comp_relight")
FL = _sibling("comp_flare")
DP = _sibling("comp_deep")
try:
    from . import comp_paint as PT
except ImportError:   # loaded on its own (the tests): the twin beside it
    import importlib.util as _ilu
    import os as _os
    _spec = _ilu.spec_from_file_location("comp_paint", _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), "comp_paint.py"))
    PT = _ilu.module_from_spec(_spec)
    _spec.loader.exec_module(PT)


def _load_sibling(name):
    """A module beside this one: imported relatively in the package, by its path when this file is loaded alone."""
    try:
        import importlib
        return importlib.import_module(f"{__package__}.{name}") if __package__ else None
    except ImportError:
        return None


def _warp_module():
    mod = _load_sibling("comp_warp")
    if mod is not None:
        return mod
    import importlib.util
    import os
    import sys
    mod = sys.modules.get("comp_warp")
    if mod is None:
        spec = importlib.util.spec_from_file_location("comp_warp", os.path.join(os.path.dirname(os.path.abspath(__file__)), "comp_warp.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        sys.modules["comp_warp"] = mod
    return mod


WP = _warp_module()
LENS_MODES, LENS_OUTPUTS = WP.LENS_MODES, WP.LENS_OUTPUTS
TRACK_MOTIONS, TRACK_TRANSFORMS = WP.TRACK_MOTIONS, WP.TRACK_TRANSFORMS


try:   # the finishing nodes (keying, time, colour, filters, AI): comp_extra.py, bound to this module below
    from . import comp_extra as _X
except ImportError:   # loaded on its own (the tests): the file beside this one
    import importlib.util as _ilu
    import os as _os
    _spec = _ilu.spec_from_file_location("comp_extra", _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), "comp_extra.py"))
    _X = _ilu.module_from_spec(_spec)
    _spec.loader.exec_module(_X)


def _sibling(name):
    """A module beside this one, also when this file is loaded on its own (the tests load it by its path)."""
    import importlib
    if __package__:
        try:
            return importlib.import_module(f"{__package__}.{name}")
        except ImportError:
            pass
    import importlib.util
    import os
    import sys
    key = f"_comp_{name}"
    if key not in sys.modules:
        spec = importlib.util.spec_from_file_location(key, os.path.join(os.path.dirname(os.path.abspath(__file__)), f"{name}.py"))
        mod = importlib.util.module_from_spec(spec)
        sys.modules[key] = mod
        spec.loader.exec_module(mod)
    return sys.modules[key]


G = _sibling("comp_graph")
E = _sibling("comp_expr")

COMP_VERSION = 1
SUFFIX = ".comp.json"
MERGE_OPS = ["over", "under", "plus", "minus", "multiply", "screen", "max", "min", "difference",
             "in", "out", "atop", "mask", "stencil"]
FITS = ["fit", "fill", "none", "stretch"]
COLORSPACES = ["auto", "srgb", "linear"]
SHUFFLE_CHOICES = ["r", "g", "b", "a", "0", "1"]
COPY_CHOICES = ["B", "A.r", "A.g", "A.b", "A.a", "0", "1"]
KEYER_MODES = ["chroma", "luma"]
SHUTTER_OFFSETS = ["centred", "start", "end"]
DEPTH_CHANNELS = ["r", "g", "b", "a", "luminance"]
FLOW_DETAIL = {"full": 0, "half": 1, "quarter": 2}
LUM = (0.2126, 0.7152, 0.0722)
DEFOCUS_SHAPES = ["disc", "polygon"]
ZD_MATHS = ["direct", "depth", "far = 0", "far = 1", "-direct", "-depth", "far = -0", "far = -1"]
ZD_OUTPUTS = ["result", "focal plane setup", "layer setup", "filter shape setup"]
ZD_FILTERS = ["disc", "bladed"]
ZD_CHANNELS = ["rgba", "rgb", "alpha"]
LUMA_SOURCES = ["luminance", "max", "red", "green", "blue"]
KEY_OUTPUTS = ["premultiplied", "matte", "despilled"]
DESPILL_LIMITS = ["max", "average"]
ERODE_SHAPES = ["box", "disc"]
ERODE_CHANNELS = ["rgba", "alpha"]
LAPLACIAN_MODES = ["laplacian", "highpass"]
CM_CHANNELS = ["r", "g", "b", "a", "luminance"]
CM_OUTPUTS = ["a", "r", "g", "b", "rgb", "rgba"]
CM_OPS = ["union", "plus", "minus", "from", "multiply", "divide", "in", "out", "stencil", "max", "min", "absminus", "xor"]
GLOW_SOURCES = ["luminance", "max"]
REFORMAT_TYPES = ["to format", "scale"]
REFORMAT_RESIZE = ["none", "fit", "fill", "width", "height", "distort"]
VIEW_ANAGLYPH = ["colour", "grey"]
VIEW_LAYOUTS = ["side by side", "over under"]
GHOST_SHAPES = ["disc", "polygon"]
# A Read's alpha: auto (EXR / HDR as stored, the rest premultiplied as they load), premultiply, as stored.
READ_ALPHA = ["auto", "premultiply", "as stored"]
MISSING_FRAMES = ["black", "hold", "error"]
WRITE_FORMATS = ["exr", "png", "tiff", "jpg", "mov", "mp4", "webm"]
WRITE_CHANNELS = ["rgba", "rgb", "all"]
WRITE_DEPTHS = ["half", "float", "8", "16"]
EXR_COMPRESSIONS = ["zip", "zips", "none"]
MATH_OPS = ["add", "multiply", "power", "invert", "clamp", "min", "max", "abs", "threshold", "set"]
_CH = {"r": 0, "g": 1, "b": 2, "a": 3}

# The node types: the page's NODE_TYPES (kind, default, range, animatable). The parity test compares them.
CC_RANGES = ["master", "shadows", "midtones", "highlights"]
CC_SECONDARIES = ["secA", "secB"]
CC_VIEWS = ["result", "shadows", "midtones", "highlights", "secondary A", "secondary B"]
_CC_CH = ["", "_r", "_g", "_b"]


def cc_params():
    """ColorCorrect's parameters (js/imageViewer_compColor.js ``ccParams``; the panel's own fields left out)."""
    P = {}
    for R in CC_RANGES:
        def add(name, spec):
            P[f"{R}_{name}"] = dict(spec, key=True)
        add("hue", {"kind": "num", "def": 0})
        add("saturation", {"kind": "num", "def": 100, "min": 0})
        add("brightness", {"kind": "num", "def": 0})
        add("contrast", {"kind": "num", "def": 100, "min": 0})
        for name, d, mn in (("gain", 1, None), ("gamma", 1, 0.01), ("pedestal", 0, None)):
            for c in _CC_CH:
                add(name + c, {"kind": "num", "def": d, **({"min": mn} if mn is not None else {})})
        add("tint_hue", {"kind": "num", "def": 0})
        add("tint", {"kind": "num", "def": 0, "min": 0, "max": 100})
    P["contrast_centre"] = {"kind": "num", "def": 0.18, "min": 0.001, "key": True}
    P["shadow_end"] = {"kind": "num", "def": 0.5, "min": 0.01, "max": 1, "key": True}
    P["highlight_start"] = {"kind": "num", "def": 0.5, "min": 0, "max": 0.99, "key": True}
    for S in CC_SECONDARIES:
        P[f"{S}_on"] = {"kind": "enum", "def": "off", "choices": ["off", "on"]}
        P[f"{S}_color"] = {"kind": "color", "def": [0.6, 0.12, 0.05, 1] if S == "secA" else [0.05, 0.25, 0.6, 1]}
        P[f"{S}_hue_tol"] = {"kind": "num", "def": 15, "min": 0, "max": 180, "key": True}
        P[f"{S}_hue_soft"] = {"kind": "num", "def": 20, "min": 0, "max": 180, "key": True}
        P[f"{S}_sat_tol"] = {"kind": "num", "def": 0.3, "min": 0, "max": 1, "key": True}
        P[f"{S}_lum_tol"] = {"kind": "num", "def": 0.4, "min": 0, "max": 1, "key": True}
        P[f"{S}_soft"] = {"kind": "num", "def": 0.15, "min": 0, "max": 1, "key": True}
        P[f"{S}_hue"] = {"kind": "num", "def": 0, "key": True}
        P[f"{S}_saturation"] = {"kind": "num", "def": 100, "min": 0, "key": True}
        P[f"{S}_brightness"] = {"kind": "num", "def": 0, "key": True}
    P["mix"] = {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True}
    P["view"] = {"kind": "enum", "def": "result", "choices": CC_VIEWS}
    return P


NODE_TYPES = {
    "read": {"inputs": [], "params": {
        "file": {"kind": "file", "def": ""},
        "offset": {"kind": "int", "def": 0},
        "colorspace": {"kind": "ocio_cs", "def": "auto", "choices": COLORSPACES},
        "out_colorspace": {"kind": "ocio_cs", "def": ""},
        "fit": {"kind": "enum", "def": "fit", "choices": FITS},
        "missing": {"kind": "enum", "def": "black", "choices": MISSING_FRAMES},
        "alpha": {"kind": "enum", "def": "auto", "choices": READ_ALPHA},
    }},
    "constant": {"inputs": [], "params": {
        "color": {"kind": "color", "def": [0, 0, 0, 1], "key": True},
        "resolution": {"kind": "vec2", "def": None},
        "write": {"kind": "target", "def": "rgba"},
    }},
    "merge": {"inputs": ["B", "A", "mask"], "params": {
        "operation": {"kind": "enum", "def": "over", "choices": MERGE_OPS},
        "mix": {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True},
    }},
    "transform": {"inputs": ["src"], "params": {
        "translate": {"kind": "vec2", "def": [0, 0], "key": True},
        "rotate": {"kind": "num", "def": 0, "key": True},
        "scale": {"kind": "vec2", "def": [1, 1], "key": True},
        "skew": {"kind": "vec2", "def": [0, 0], "key": True},
        "center": {"kind": "vec2", "def": None, "key": True},
    }},
    "colorcorrect": {"inputs": ["src"], "params": cc_params()},
    "ocio_colorspace": {"inputs": ["src"], "params": {
        "in_space": {"kind": "ocio_cs", "def": ""},
        "out_space": {"kind": "ocio_cs", "def": ""},
        "unpremult": {"kind": "enum", "def": "on", "choices": ["on", "off"]},
    }},
    "ocio_display": {"inputs": ["src"], "params": {
        "in_space": {"kind": "ocio_cs", "def": ""},
        "display": {"kind": "ocio_display", "def": ""},
        "view": {"kind": "ocio_view", "def": ""},
        "unpremult": {"kind": "enum", "def": "on", "choices": ["on", "off"]},
    }},
    "lumakeyer": {"inputs": ["src"], "params": {
        "source": {"kind": "enum", "def": "luminance", "choices": LUMA_SOURCES},
        "low": {"kind": "num", "def": 0.2, "key": True},
        "low_soft": {"kind": "num", "def": 0.1, "min": 0, "key": True},
        "high": {"kind": "num", "def": 10, "key": True},
        "high_soft": {"kind": "num", "def": 0, "min": 0, "key": True},
        "clip_black": {"kind": "num", "def": 0, "min": 0, "max": 1, "key": True},
        "clip_white": {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True},
        "invert": {"kind": "enum", "def": "off", "choices": ["off", "on"]},
        "output": {"kind": "enum", "def": "premultiplied", "choices": ["premultiplied", "matte"]},
        "write": {"kind": "target", "def": "rgba"},
    }},
    "chromakeyer": {"inputs": ["src"], "params": {
        "screen": {"kind": "color", "def": [0.1, 0.55, 0.1, 1]},
        "screen_gain": {"kind": "num", "def": 1, "min": 0, "key": True},
        "clip_black": {"kind": "num", "def": 0, "min": 0, "max": 1, "key": True},
        "clip_white": {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True},
        "despill": {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True},
        "despill_limit": {"kind": "enum", "def": "max", "choices": DESPILL_LIMITS},
        "invert": {"kind": "enum", "def": "off", "choices": ["off", "on"]},
        "output": {"kind": "enum", "def": "premultiplied", "choices": KEY_OUTPUTS},
        "write": {"kind": "target", "def": "rgba"},
    }},
    "erode": {"inputs": ["src"], "params": {
        "size": {"kind": "num", "def": -1, "min": -100, "max": 100, "key": True},
        "shape": {"kind": "enum", "def": "box", "choices": ERODE_SHAPES},
        "channels": {"kind": "enum", "def": "rgba", "choices": ERODE_CHANNELS},
    }},
    "laplacian": {"inputs": ["src"], "params": {
        "mode": {"kind": "enum", "def": "laplacian", "choices": LAPLACIAN_MODES},
        "size": {"kind": "num", "def": 0, "min": 0, "max": 200, "key": True},
        "gain": {"kind": "num", "def": 1, "key": True},
        "offset": {"kind": "num", "def": 0, "key": True},
    }},
    "channelmerge": {"inputs": ["B", "A"], "params": {
        "a_channel": {"kind": "enum", "def": "a", "choices": CM_CHANNELS},
        "b_channel": {"kind": "enum", "def": "a", "choices": CM_CHANNELS},
        "operation": {"kind": "enum", "def": "union", "choices": CM_OPS},
        "output": {"kind": "enum", "def": "a", "choices": CM_OUTPUTS},
        "mix": {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True},
    }},
    "channelmath": {"inputs": ["src"], "params": {
        "operation": {"kind": "enum", "def": "multiply", "choices": MATH_OPS},
        "value": {"kind": "num", "def": 1, "key": True},
        "channels": {"kind": "enum", "def": "rgb", "choices": CM_OUTPUTS},
        "mix": {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True},
    }},
    "grade": {"inputs": ["src"], "params": {
        "blackpoint": {"kind": "num", "def": 0, "key": True},
        "whitepoint": {"kind": "num", "def": 1, "key": True},
        "lift": {"kind": "num", "def": 0, "key": True},
        "gain": {"kind": "num", "def": 1, "key": True},
        "multiply": {"kind": "num", "def": 1, "key": True},
        "offset": {"kind": "num", "def": 0, "key": True},
        "gamma": {"kind": "num", "def": 1, "min": 0.01, "key": True},
        "saturation": {"kind": "num", "def": 1, "min": 0, "key": True},
        "mix": {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True},
    }},
    "blur": {"inputs": ["src"], "params": {
        "size": {"kind": "num", "def": 10, "min": 0, "max": 500, "key": True},
    }},
    "reformat": {"inputs": ["src"], "params": {
        "mode": {"kind": "enum", "def": "to format", "choices": REFORMAT_TYPES},
        "width": {"kind": "int", "def": None, "min": 1},
        "height": {"kind": "int", "def": None, "min": 1},
        "scale": {"kind": "num", "def": 1, "min": 0.01, "key": True},
        "resize": {"kind": "enum", "def": "fit", "choices": REFORMAT_RESIZE},
        "center": {"kind": "enum", "def": "on", "choices": ["on", "off"]},
        "flip": {"kind": "enum", "def": "off", "choices": ["off", "on"]},
        "flop": {"kind": "enum", "def": "off", "choices": ["off", "on"]},
        "turn": {"kind": "enum", "def": "off", "choices": ["off", "on"]},
    }},
    "crop": {"inputs": ["src"], "params": {
        "topleft": {"kind": "vec2", "def": [0, 0], "key": True},
        "bottomright": {"kind": "vec2", "def": None, "key": True},
        "softness": {"kind": "num", "def": 0, "min": 0, "key": True},
    }},
    "shuffle": {"inputs": ["B", "A"], "params": {
        "in1": {"kind": "layer", "def": "rgba"},
        "in2": {"kind": "layer", "def": "none"},
        "out1": {"kind": "layer", "def": "rgba"},
        "out2": {"kind": "layer", "def": "none"},
        "route": {"kind": "route", "def": {"r": "B:r", "g": "B:g", "b": "B:b", "a": "B:a"}},
    }},
    "addchannels": {"inputs": ["src"], "params": {
        "channels": {"kind": "chanlist", "def": "mask.a"},
        "value": {"kind": "num", "def": 0},
    }},
    "removechannels": {"inputs": ["src"], "params": {
        "operation": {"kind": "enum", "def": "remove", "choices": ["remove", "keep"]},
        "channels": {"kind": "chanlist", "def": ""},
    }},
    "copy": {"inputs": ["B", "A"], "params": {
        "r": {"kind": "enum", "def": "B", "choices": COPY_CHOICES}, "g": {"kind": "enum", "def": "B", "choices": COPY_CHOICES},
        "b": {"kind": "enum", "def": "B", "choices": COPY_CHOICES}, "a": {"kind": "enum", "def": "A.a", "choices": COPY_CHOICES},
    }},
    "premult": {"inputs": ["src"], "params": {"by": {"kind": "chan", "def": "a"}}},
    "unpremult": {"inputs": ["src"], "params": {"by": {"kind": "chan", "def": "a"}}},
    "retime": {"inputs": ["src"], "params": {
        "speed": {"kind": "num", "def": 1},
        "start": {"kind": "int", "def": 0},
        "offset": {"kind": "num", "def": 0},
        "blend": {"kind": "enum", "def": "nearest", "choices": ["nearest", "mix", "vectors"]},
    }},
    "keyer": {"inputs": ["src"], "params": {
        "mode": {"kind": "enum", "def": "chroma", "choices": KEYER_MODES},
        "screen": {"kind": "color", "def": [0.1, 0.55, 0.1, 1], "key": True},
        "tolerance": {"kind": "num", "def": 0.3, "min": 0, "key": True},
        "softness": {"kind": "num", "def": 0.3, "min": 0, "key": True},
        "despill": {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True},
        "write": {"kind": "target", "def": "rgba"},
    }},
    "roto": {"inputs": ["src"], "params": {
        "roto": {"kind": "roto", "def": None},
        "write": {"kind": "target", "def": "rgba"},
        "premult": {"kind": "enum", "def": "off", "choices": ["on", "off"]},
    }},
    "paint": {"inputs": ["src", "reveal"], "params": {
        "strokes": {"kind": "strokes", "def": []},
    }},
    "vectors": {"inputs": ["src"], "params": {
        "smoothness": {"kind": "num", "def": 0.04, "min": 0.001, "max": 1},
        "iterations": {"kind": "int", "def": 30, "min": 1, "max": 200},
        "levels": {"kind": "int", "def": 4, "min": 1, "max": 8},
        "detail": {"kind": "enum", "def": "half", "choices": list(FLOW_DETAIL)},
        "write": {"kind": "target", "def": "rgba"},
    }},
    "motionblur": {"inputs": ["src", "vectors"], "params": {
        "shutter": {"kind": "num", "def": 0.5, "min": 0, "max": 2, "key": True},
        "samples": {"kind": "int", "def": 10, "min": 1, "max": 64},
        "offset": {"kind": "enum", "def": "centred", "choices": SHUTTER_OFFSETS},
    }},
    "depthblur": {"inputs": ["src", "depth"], "params": {
        "channel": {"kind": "enum", "def": "r", "choices": DEPTH_CHANNELS},
        "focus": {"kind": "num", "def": 0.5, "key": True},
        "dof": {"kind": "num", "def": 0.05, "min": 0, "key": True},
        "falloff": {"kind": "num", "def": 0.3, "min": 0.001, "key": True},
        "size": {"kind": "num", "def": 20, "min": 0, "max": 200, "key": True},
        "layers": {"kind": "int", "def": 6, "min": 2, "max": 16},
        "filter": {"kind": "enum", "def": "gaussian", "choices": ["gaussian", "lens"]},
    }},
    "defocus": {"inputs": ["src"], "params": {
        "size": {"kind": "num", "def": 20, "min": 0, "max": 400, "key": True},
        "shape": {"kind": "enum", "def": "disc", "choices": DEFOCUS_SHAPES},
        "blades": {"kind": "int", "def": 6, "min": 3, "max": 16},
        "rotation": {"kind": "num", "def": 0, "key": True},
        "aspect": {"kind": "num", "def": 1, "min": 0.1, "max": 10, "key": True},
        "threshold": {"kind": "num", "def": 1, "min": 0, "key": True},
        "bloom": {"kind": "num", "def": 0, "min": 0, "key": True},
    }},
    "zdefocus": {"inputs": ["src"], "params": {
        "channels": {"kind": "enum", "def": "rgba", "choices": ZD_CHANNELS},
        "channel": {"kind": "chan", "def": "depth.z"},
        "math": {"kind": "enum", "def": "depth", "choices": ZD_MATHS},
        "output": {"kind": "enum", "def": "result", "choices": ZD_OUTPUTS},
        "show_image": {"kind": "enum", "def": "on", "choices": ["on", "off"]},
        "focus": {"kind": "num", "def": 1, "key": True},
        "focal_point": {"kind": "vec2", "def": None, "key": True},
        "dof": {"kind": "num", "def": 0, "min": 0, "key": True},
        "blur_inside": {"kind": "enum", "def": "on", "choices": ["on", "off"]},
        "size": {"kind": "num", "def": 10, "min": 0, "key": True},
        "maximum": {"kind": "num", "def": 30, "min": 0, "max": 400, "key": True},
        "fill_foreground": {"kind": "enum", "def": "on", "choices": ["on", "off"]},
        "auto_layers": {"kind": "enum", "def": "on", "choices": ["on", "off"]},
        "layers": {"kind": "int", "def": 8, "min": 1, "max": 32},
        "layer_curve": {"kind": "num", "def": 1, "min": -5, "max": 5},
        "filter": {"kind": "enum", "def": "disc", "choices": ZD_FILTERS},
        "filter_shape": {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True},
        "aspect": {"kind": "num", "def": 1, "min": 0.1, "max": 10, "key": True},
        "blades": {"kind": "int", "def": 5, "min": 3, "max": 16},
        "roundness": {"kind": "num", "def": 0.2, "min": -1, "max": 1, "key": True},
        "rotation": {"kind": "num", "def": 0, "key": True},
        "inner_size": {"kind": "num", "def": 0.8, "min": 0, "max": 1, "key": True},
        "inner_brightness": {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True},
        "catadioptric": {"kind": "enum", "def": "off", "choices": ["off", "on"]},
        "catadioptric_size": {"kind": "num", "def": 0.3, "min": 0, "max": 1, "key": True},
        "gamma": {"kind": "enum", "def": "off", "choices": ["off", "on"]},
        "bloom": {"kind": "enum", "def": "off", "choices": ["off", "on"]},
        "bloom_threshold": {"kind": "num", "def": 0.8, "min": 0, "key": True},
        "bloom_gain": {"kind": "num", "def": 2, "min": 0, "key": True},
    }},
    "glow": {"inputs": ["src"], "params": {
        "threshold": {"kind": "num", "def": 0.8, "key": True},
        "softness": {"kind": "num", "def": 0.2, "min": 0, "key": True},
        "size": {"kind": "num", "def": 30, "min": 0, "max": 500, "key": True},
        "steps": {"kind": "int", "def": 4, "min": 1, "max": 8},
        "intensity": {"kind": "num", "def": 1, "min": 0, "key": True},
        "tint": {"kind": "color", "def": [1, 1, 1, 1]},
        "source": {"kind": "enum", "def": "luminance", "choices": GLOW_SOURCES},
        "effect_only": {"kind": "enum", "def": "off", "choices": ["off", "on"]},
    }},
    "lensflare": {"inputs": ["src", "dirt"], "params": {
        "position": {"kind": "vec2", "def": None, "key": True},
        "resolution": {"kind": "vec2", "def": None},
        "color": {"kind": "color", "def": [1, 0.85, 0.7, 1]},
        "intensity": {"kind": "num", "def": 1, "min": 0, "key": True},
        "size": {"kind": "num", "def": 1, "min": 0.01, "key": True},
        "glow_amount": {"kind": "num", "def": 1, "min": 0, "key": True},
        "glow_size": {"kind": "num", "def": 0.05, "min": 0, "key": True},
        "streak_count": {"kind": "int", "def": 6, "min": 0, "max": 32},
        "streak_amount": {"kind": "num", "def": 0.3, "min": 0, "key": True},
        "streak_length": {"kind": "num", "def": 0.4, "min": 0, "key": True},
        "streak_width": {"kind": "num", "def": 2, "min": 0.1, "key": True},
        "streak_angle": {"kind": "num", "def": 15, "key": True},
        "halo_amount": {"kind": "num", "def": 0.1, "min": 0, "key": True},
        "halo_radius": {"kind": "num", "def": 0.25, "min": 0, "key": True},
        "halo_width": {"kind": "num", "def": 0.015, "min": 0.001, "key": True},
        "ghost_count": {"kind": "int", "def": 6, "min": 0, "max": 16},
        "ghost_amount": {"kind": "num", "def": 0.15, "min": 0, "key": True},
        "ghost_size": {"kind": "num", "def": 0.04, "min": 0, "key": True},
        "ghost_spread": {"kind": "num", "def": 1, "key": True},
        "ghost_dir": {"kind": "vec2", "def": None, "key": True},
        "ghost_shape": {"kind": "enum", "def": "polygon", "choices": GHOST_SHAPES},
        "blades": {"kind": "int", "def": 6, "min": 3, "max": 16},
        "ghost_rotation": {"kind": "num", "def": 0, "key": True},
        "ghost_softness": {"kind": "num", "def": 0.3, "min": 0, "max": 1, "key": True},
        "dirt_amount": {"kind": "num", "def": 0, "min": 0, "key": True},
        "dirt_spots": {"kind": "int", "def": 120, "min": 0, "max": 1000},
        "dirt_reach": {"kind": "num", "def": 0.3, "min": 0.01, "key": True},
        "seed": {"kind": "int", "def": 1},
        "write": {"kind": "target", "def": "rgba"},
    }},
    "physflare": {"inputs": ["src", "light", "camera"], "params": {
        "lens": {"kind": "enum", "def": FL.FLARE_LENS_NAMES[0], "choices": FL.FLARE_LENS_NAMES},
        "light": {"kind": "enum", "def": "position", "choices": FL.FLARE_LIGHTS},
        "position": {"kind": "vec2", "def": None, "key": True},
        "threshold": {"kind": "num", "def": 0.9, "min": 0, "max": 1, "key": True},
        "intensity": {"kind": "num", "def": 1, "min": 0, "key": True},
        "tint": {"kind": "color", "def": [1, 1, 1, 1], "key": True},
        "fstop": {"kind": "num", "def": 4, "min": 1, "max": 32, "key": True},
        "blades": {"kind": "int", "def": 6, "min": 0, "max": 16},
        "roundness": {"kind": "num", "def": 0.2, "min": 0, "max": 1, "key": True},
        "aperture_rotation": {"kind": "num", "def": 0, "key": True},
        "coating": {"kind": "enum", "def": "single layer", "choices": FL.FLARE_COATINGS},
        "chroma": {"kind": "num", "def": 1, "min": 0, "max": 10, "key": True},
        "ghost_intensity": {"kind": "num", "def": 1, "min": 0, "key": True},
        "softness": {"kind": "num", "def": 1.5, "min": 0, "max": 50, "key": True},
        "starburst_intensity": {"kind": "num", "def": 1, "min": 0, "key": True},
        "starburst_size": {"kind": "num", "def": 0.25, "min": 0, "max": 4, "key": True},
        "streak": {"kind": "num", "def": 1, "min": 0, "key": True},
        "streak_length": {"kind": "num", "def": 0.3, "min": 0.01, "max": 4, "key": True},
        "streak_width": {"kind": "num", "def": 2, "min": 0.25, "max": 50, "key": True},
    }},
    "camera3d": {"inputs": ["scene"], "params": {
        "from_scene": {"kind": "text", "def": ""},
        "translate": {"kind": "vec3", "def": [0, 0, 2], "key": True},
        "rotate": {"kind": "vec3", "def": [0, 0, 0], "key": True},
        "focal": {"kind": "num", "def": 35, "min": 1, "max": 2000, "key": True},
        "haperture": {"kind": "num", "def": 36, "min": 0.1, "max": 200, "key": True},
        "near": {"kind": "num", "def": 0.01, "min": 0.0001},
        "far": {"kind": "num", "def": 100000, "min": 0.001},
        "interaxial": {"kind": "num", "def": 0.065, "min": 0, "key": True},
        "convergence": {"kind": "num", "def": 3, "min": 0.001, "key": True},
    }},
    "card3d": {"inputs": ["img"], "params": {
        "translate": {"kind": "vec3", "def": [0, 0, 0], "key": True},
        "rotate": {"kind": "vec3", "def": [0, 0, 0], "key": True},
        "scale": {"kind": "vec3", "def": [1, 1, 1], "key": True},
        "uniform": {"kind": "num", "def": 1, "min": 0, "key": True},
    }},
    "geo3d": {"inputs": ["img"], "params": {
        "shape": {"kind": "enum", "def": "cube", "choices": G3.SHAPES},
        "divisions": {"kind": "int", "def": 24, "min": 3, "max": 128},
        "translate": {"kind": "vec3", "def": [0, 0, 0], "key": True},
        "rotate": {"kind": "vec3", "def": [0, 0, 0], "key": True},
        "scale": {"kind": "vec3", "def": [1, 1, 1], "key": True},
        "uniform": {"kind": "num", "def": 1, "min": 0, "key": True},
    }},
    "project3d": {"inputs": ["img", "camera"], "params": {
        "faces": {"kind": "enum", "def": "both", "choices": G3.PROJECT_FACES},
    }},
    "scene3d": {"inputs": ["1", "2", "3", "4"], "params": {}},
    "scenefile3d": {"inputs": ["img"], "params": {
        "file": {"kind": "file", "def": ""},
        "offset": {"kind": "int", "def": 0},
        "objects": {"kind": "text", "def": ""},
    }},
    "light3d": {"inputs": [], "params": {
        "light": {"kind": "enum", "def": "point", "choices": G3.LIGHT_TYPES},
        "color": {"kind": "color", "def": [1, 1, 1, 1], "key": True},
        "intensity": {"kind": "num", "def": 1, "min": 0, "key": True},
        "translate": {"kind": "vec3", "def": [0, 2, 2], "key": True},
        "rotate": {"kind": "vec3", "def": [-45, 0, 0], "key": True},
        "cone": {"kind": "num", "def": 30, "min": 1, "max": 89, "key": True},
    }},
    "pointcloud": {"inputs": ["img", "camera"], "params": {
        "channel": {"kind": "chan", "def": "depth.z"},
        "mode": {"kind": "enum", "def": "distance", "choices": G3.DEPTH_MODES},
        "multiply": {"kind": "num", "def": 1, "min": 0, "key": True},
        "step": {"kind": "int", "def": 2, "min": 1, "max": 64},
        "size": {"kind": "num", "def": 2, "min": 0.1, "max": 64, "key": True},
    }},
    "render3d": {"inputs": ["scene", "camera", "bg"], "params": {
        "renderer": {"kind": "enum", "def": "3D space", "choices": G3.RENDERERS},
        "samples": {"kind": "int", "def": 2, "min": 1, "max": 4},
        "rays": {"kind": "int", "def": 64, "min": 1, "max": 4096},
        "bounces": {"kind": "int", "def": 5, "min": 1, "max": 32},
        "depth": {"kind": "enum", "def": "depth.z", "choices": G3.DEPTH_OUT},
    }},
    "relight": {"inputs": ["src", "lights", "camera", "normals"], "params": {
        "mode": {"kind": "enum", "def": "add light", "choices": RL.RELIGHT_MODES},
        "output": {"kind": "enum", "def": "result", "choices": RL.RELIGHT_OUTPUTS},
        "gain": {"kind": "num", "def": 1, "min": 0, "key": True},
        "normals": {"kind": "enum", "def": "from depth", "choices": RL.RELIGHT_NORMALS},
        "layer": {"kind": "layer", "def": "rgba"},
        "space": {"kind": "enum", "def": "camera", "choices": RL.RELIGHT_SPACES},
        "encoding": {"kind": "enum", "def": "0..1", "choices": RL.RELIGHT_ENCODINGS},
        "green": {"kind": "enum", "def": "up", "choices": RL.RELIGHT_GREEN},
        "depth_channel": {"kind": "chan", "def": "depth.z"},
        "depth_mode": {"kind": "enum", "def": "distance", "choices": G3.DEPTH_MODES},
        "multiply": {"kind": "num", "def": 1, "min": 0.0001, "key": True},
        "smooth": {"kind": "num", "def": 2, "min": 0, "max": 50, "key": True},
        "wrap": {"kind": "num", "def": 0, "min": 0, "max": 1, "key": True},
        "specular": {"kind": "num", "def": 0, "min": 0, "key": True},
        "shininess": {"kind": "num", "def": 32, "min": 1, "max": 2000, "key": True},
        "key_direction": {"kind": "vec3", "def": [-0.5, 0.6, 0.6], "key": True},
        "key_color": {"kind": "color", "def": [1, 1, 1, 1], "key": True},
        "key_intensity": {"kind": "num", "def": 0.5, "min": 0, "key": True},
    }},
    "deepread": {"inputs": [], "params": {
        "file": {"kind": "file", "def": ""},
        "offset": {"kind": "int", "def": 0},
    }},
    "deepfromimage": {"inputs": ["img"], "params": {
        "channel": {"kind": "chan", "def": "depth.z"},
        "z": {"kind": "num", "def": 1, "min": 0, "key": True},
    }},
    "deepmerge": {"inputs": ["1", "2", "3", "4"], "params": {}},
    "deepholdout": {"inputs": ["src", "holdout"], "params": {}},
    "deepcrop": {"inputs": ["deep"], "params": {
        "znear": {"kind": "num", "def": 0, "min": 0, "key": True},
        "zfar": {"kind": "num", "def": 0, "min": 0, "key": True},
        "outside": {"kind": "enum", "def": "off", "choices": ["off", "on"]},
    }},
    "deepflatten": {"inputs": ["deep"], "params": {}},
    "oneview": {"inputs": ["src"], "params": {
        "view": {"kind": "view", "def": ""},
    }},
    "joinviews": {"inputs": ["v1", "v2", "v3", "v4"], "params": {}},
    "anaglyph": {"inputs": ["src"], "params": {
        "mode": {"kind": "enum", "def": "colour", "choices": VIEW_ANAGLYPH},
    }},
    "sidebyside": {"inputs": ["src"], "params": {
        "layout": {"kind": "enum", "def": "side by side", "choices": VIEW_LAYOUTS},
    }},
    "write": {"inputs": ["src"], "params": {
        "save_in": {"kind": "enum", "def": "File path", "choices": ["File path", "Shot context"]},
        "file": {"kind": "outfile", "def": ""},
        "file_type": {"kind": "enum", "def": "exr", "choices": WRITE_FORMATS},
        "channels": {"kind": "enum", "def": "rgba", "choices": WRITE_CHANNELS},
        "depth": {"kind": "enum", "def": "half", "choices": WRITE_DEPTHS},
        "compression": {"kind": "enum", "def": "zip", "choices": EXR_COMPRESSIONS},
        "colorspace": {"kind": "ocio_cs", "def": ""},
        "display": {"kind": "ocio_display", "def": ""},
        "view": {"kind": "ocio_view", "def": ""},
        "first": {"kind": "int", "def": None},
        "last": {"kind": "int", "def": None},
        "handles": {"kind": "int", "def": 0, "min": 0, "max": 1000},
        "first_number": {"kind": "int", "def": 1001, "min": 0},
        "padding": {"kind": "int", "def": 4, "min": 1, "max": 9},
        "timecode": {"kind": "text", "def": ""},
        "metadata": {"kind": "enum", "def": "on", "choices": ["on", "off"]},
    }},
    "metadata": {"inputs": ["src"], "params": {
        "set": {"kind": "text", "def": ""},
        "remove": {"kind": "text", "def": ""},
    }},
    "cornerpin": {"inputs": ["src"], "params": dict(
        {f"to{k}": {"kind": "vec2", "def": None, "key": True} for k in range(1, 5)},
        **{f"from{k}": {"kind": "vec2", "def": None, "key": True} for k in range(1, 5)},
        invert={"kind": "enum", "def": "off", "choices": ["off", "on"]})},
    "stmap": {"inputs": ["src", "stmap"], "params": {
        "u": {"kind": "chan", "def": "r"},
        "v": {"kind": "chan", "def": "g"},
    }},
    "vectorwarp": {"inputs": ["src", "vectors"], "params": {
        "u": {"kind": "chan", "def": "r"},
        "v": {"kind": "chan", "def": "g"},
        "amount": {"kind": "num", "def": 1, "key": True},
    }},
    "lensdistortion": {"inputs": ["src"], "params": {
        "mode": {"kind": "enum", "def": "undistort", "choices": LENS_MODES},
        "k1": {"kind": "num", "def": 0, "key": True},
        "k2": {"kind": "num", "def": 0, "key": True},
        "center": {"kind": "vec2", "def": None, "key": True},
        "zoom": {"kind": "num", "def": 1, "min": 0.1, "max": 10, "key": True},
        "output": {"kind": "enum", "def": "image", "choices": LENS_OUTPUTS},
        "lines": {"kind": "lines", "def": None},
    }},
    "gridwarp": {"inputs": ["src"], "params": {
        "cols": {"kind": "int", "def": 5, "min": 2, "max": 16},
        "rows": {"kind": "int", "def": 5, "min": 2, "max": 16},
        "src_points": {"kind": "points", "def": None},
        "dst_points": {"kind": "points", "def": None, "key": True},
        "distortion": {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True},
    }},
    "tracker": {"inputs": ["src"], "params": {
        "points": {"kind": "trackpoints", "def": None},
        "motion": {"kind": "enum", "def": "translate", "choices": TRACK_MOTIONS},
        "transform": {"kind": "enum", "def": "none", "choices": TRACK_TRANSFORMS},
        "reference": {"kind": "int", "def": 0},
    }},
    "planartracker": {"inputs": ["src"], "params": {
        "plane": {"kind": "plane", "def": None},
        "transform": {"kind": "enum", "def": "none", "choices": TRACK_TRANSFORMS},
        "reference": {"kind": "int", "def": 0},
    }},
    "output": {"inputs": ["src"], "params": {}},
    # The graph's own (comp_graph.py): no pixels of their own. A group's ports are its Input nodes.
    "dot": {"inputs": ["src"], "params": {}},
    "group": {"inputs": [], "params": {}},
    "group_input": {"inputs": [], "params": {}},
    "group_output": {"inputs": ["src"], "params": {}},
    "backdrop": {"inputs": [], "params": {}},
    "sticky": {"inputs": [], "params": {}},
}
NODE_TYPES.update(_X.EXTRA_TYPES)


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def is_comp_path(path) -> bool:
    return isinstance(path, str) and path.lower().endswith(SUFFIX)


def node_by_id(comp, nid):
    for n in comp.get("nodes") or []:
        if n.get("id") == nid:
            return n
    return None


def new_comp(width=1920, height=1080, fps=24, frames=48):
    """The page's ``newComp``: a black Constant "Background" into Output1."""
    return {"comp": COMP_VERSION, "format": {"width": int(width), "height": int(height), "fps": fps, "frames": int(frames)},
            "nodes": [{"id": "Constant1", "type": "constant", "name": "Background", "x": 0, "y": 0,
                       "color": [0, 0, 0, 1], "inputs": []},
                      {"id": "Output1", "type": "output", "x": 0, "y": 200, "inputs": ["Constant1"]}],
            "output": "Output1", "tx": "frac"}


def normalize(raw):
    """``(comp, errors)``: the page's ``normalizeComp`` - defaults filled in, unknown nodes and loops dropped."""
    errors = []
    if not isinstance(raw, dict) or raw.get("comp") != COMP_VERSION:
        raise ValueError('not a comp (it needs "comp": 1)')
    f = raw.get("format") if isinstance(raw.get("format"), dict) else {}

    def _int(v, d, lo, hi):
        return max(lo, min(hi, int(round(v)))) if _is_num(v) else d

    comp = {"comp": COMP_VERSION,
            "format": {"width": _int(f.get("width"), 1920, 4, 16384), "height": _int(f.get("height"), 1080, 4, 16384),
                       "fps": f.get("fps") if _is_num(f.get("fps")) and f.get("fps") > 0 else 24,
                       "frames": _int(f.get("frames"), 48, 1, 100000)},
            "nodes": [], "output": raw.get("output") if isinstance(raw.get("output"), str) else None}
    comp["nodes"] = _normalize_level(raw.get("nodes"), errors, "", 0)
    out = node_by_id(comp, comp["output"]) if comp["output"] else None
    if not out or out.get("type") != "output":
        first = next((n for n in comp["nodes"] if n["type"] == "output"), None)
        comp["output"] = first["id"] if first else None
    # Transforms are fractions of the picture now (#291): a comp saved before that held their
    # translate/center in pixels - divide them by the format once, on load, and mark the comp.
    if raw.get("tx") != "frac":
        FW, FH = comp["format"]["width"], comp["format"]["height"]

        def _div(v):
            return [v[0] / FW, v[1] / FH] if isinstance(v, list) and len(v) == 2 else v

        def _walk(nodes):
            for n in nodes:
                if not isinstance(n, dict):
                    continue
                if n.get("type") == "transform":
                    if isinstance(n.get("translate"), list):
                        n["translate"] = _div(n["translate"])
                    if isinstance(n.get("center"), list):
                        n["center"] = _div(n["center"])
                    tr = n.get("tracks") or {}
                    for p in ("translate", "center"):
                        for k in (tr.get(p) or []):
                            if isinstance(k.get("v"), list):
                                k["v"] = _div(k["v"])
                if isinstance(n.get("nodes"), list):
                    _walk(n["nodes"])
        _walk(comp["nodes"])
    comp["tx"] = "frac"
    views = clean_views(f.get("views"))
    if views:
        comp["format"]["views"] = views
    layers = clean_layers(raw.get("layers"))
    if layers:
        comp["layers"] = layers
    return comp, errors


_MAX_GROUP_DEPTH = 16


def inputs_of(n):
    """A node's ports' names: its type's, or a group's Input nodes'."""
    if not n:
        return []
    if n.get("type") == "group":
        return [x.get("name") or x.get("id") for x in G.group_inputs(n)]
    if n.get("type") == "ai_workflow":
        ports = _X.workflow_ports(n)
        if ports is not None:
            return ports
    return NODE_TYPES.get(n.get("type"), {"inputs": []})["inputs"]


def _normalize_level(raw, errors, where, depth):
    """One graph's nodes (the comp's or a group's): known types, ids of their own, inputs that exist, no loops."""
    seen, nodes = set(), []
    for n in raw if isinstance(raw, list) else []:
        if not isinstance(n, dict) or n.get("type") not in NODE_TYPES:
            errors.append(f"{where}a node of unknown type was left out")
            continue
        if not isinstance(n.get("id"), str) or not n["id"] or n["id"] in seen:
            errors.append(f"{where}a {n.get('type')} node without its own id was left out")
            continue
        if n["type"] == "group" and depth >= _MAX_GROUP_DEPTH:
            errors.append(f"{where}{n['id']}: groups go {_MAX_GROUP_DEPTH} deep at most")
            continue
        seen.add(n["id"])
        node = copy.deepcopy({k: v for k, v in n.items() if k != "__scope"})
        if n["type"] == "group":
            node["nodes"] = _normalize_level(n.get("nodes"), errors, f"{where}{n['id']}/", depth + 1)
            for k, x in enumerate(G.group_inputs(node)):
                x["index"] = k
        else:
            node.pop("nodes", None)
        ins = n.get("inputs") if isinstance(n.get("inputs"), list) else []
        if n["type"] == "shuffle" and not isinstance(n.get("route"), dict):
            # An older Shuffle: its routing, and its mask moved past input A.
            node.update(shuffle_upgrade(n))
            for k in ("out", "r", "g", "b", "a"):
                node.pop(k, None)
            ins = [ins[0] if ins else None, None, ins[1] if len(ins) > 1 else None]
        if n["type"] == "zdefocus" and "math" not in n and "falloff" in n:
            # An older ZDefocus (focus / dof / falloff on a 0..1 depth): today's settings with the same blur.
            up_set, up_drop = z_defocus_upgrade(n)
            for k in up_drop:
                node.pop(k, None)
            node.update(up_set)
        if n["type"] == "roto" and "premult" not in n:
            # A Roto saved before premult went "off" by default (2026-12-04) and without the switch kept: it cut out.
            node["premult"] = "on"
        node["inputs"] = [ins[i] if i < len(ins) and isinstance(ins[i], str) else None for i in range(len(inputs_of(node)))]
        if "expr" in node and not isinstance(node["expr"], dict):
            del node["expr"]
        # A layer's length: whole frames, out after in (a Merge's only).
        for k in ("in", "out"):
            if node["type"] != "merge" or not _is_num(node.get(k)):
                node.pop(k, None)
            else:
                node[k] = int(round(node[k]))
        if "in" in node and "out" in node and node["out"] <= node["in"]:
            errors.append(f"{where}{node['id']}: its out was not after its in and was taken off")
            node.pop("out")
        nodes.append(node)
    level = {"nodes": nodes}
    for n in nodes:
        n["inputs"] = [i if i in seen and i != n["id"] and node_by_id(level, i)["type"] not in G.GRAPH_ONLY else None
                       for i in n["inputs"]]
    for n in nodes:
        for i, src in enumerate(list(n["inputs"])):
            if not src:
                continue
            n["inputs"][i] = None
            if _reaches(level, src, n["id"]):
                errors.append(f"{where}{n['id']}: an input that made a loop was taken off")
            else:
                n["inputs"][i] = src
    return nodes


# ── views (stereo, multi-view): the page's cleanViews / viewFile / viewNode / eyeOffset ─────────────────────

_VIEW_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,31}$")


def clean_views(v):
    if not isinstance(v, list):
        return []
    out = []
    for x in v:
        if isinstance(x, str) and _VIEW_NAME.match(x) and x not in out and len(out) < 16:
            out.append(x)
    return out if len(out) >= 2 else []


def views_of(comp):
    v = (comp or {}).get("format", {}).get("views")
    return v if isinstance(v, list) else []


def first_view(comp):
    v = views_of(comp)
    return v[0] if v else None


def view_file(file, view):
    if not isinstance(file, str) or not view:
        return file
    return file.replace("%V", view).replace("%v", view[0])


def view_node(n, view):
    """A node as it is in ``view``: its ``split`` settings over it and a Read's %V named (the node itself otherwise)."""
    if not n or not view:
        return n
    sp = n.get("split", {}).get(view) if isinstance(n.get("split"), dict) else None
    sp = sp if isinstance(sp, dict) else None
    f = n.get("file")
    file = view_file(f, view) if isinstance(f, str) and re.search(r"%[Vv]", f) else None
    if not sp and file is None:
        return n
    out = dict(n)
    for k, v in (sp or {}).items():
        if k not in ("id", "type", "inputs"):
            out[k] = v
    if file is not None:
        out["file"] = file
        out["__view"] = view
    return out


def eye_offset(comp, view, interaxial):
    vs = views_of(comp)
    i = vs.index(view) if view in vs else -1
    if len(vs) < 2 or i < 0:
        return 0
    return (i - (len(vs) - 1) / 2) * interaxial


def _reaches(comp, start, target):
    seen, stack = set(), [start]
    while stack:
        nid = stack.pop()
        if nid == target:
            return True
        if not nid or nid in seen:
            continue
        seen.add(nid)
        n = node_by_id(comp, nid)
        if n:
            stack.extend(n.get("inputs") or [])
    return False


# ── keys: Motion's interpolation (imageViewer_mgScene.js) ────────────────────

_BEZIERS = {"easeIn": [0.42, 0, 1, 1], "easeOut": [0, 0, 0.58, 1], "easeInOut": [0.42, 0, 0.58, 1],
            "backOut": [0.34, 1.56, 0.64, 1], "expoOut": [0.16, 1, 0.3, 1]}


def _cubic_bezier_y(x1, y1, x2, y2, x):
    if x <= 0:
        return 0.0
    if x >= 1:
        return 1.0

    def bx(t): return 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t
    def by(t): return 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t
    def dbx(t): return 3 * (1 - t) * (1 - t) * x1 + 6 * (1 - t) * t * (x2 - x1) + 3 * t * t * (1 - x2)
    t = x
    for _ in range(8):
        e = bx(t) - x
        if abs(e) < 1e-7:
            return by(t)
        d = dbx(t)
        if abs(d) < 1e-6:
            break
        t -= e / d
    lo, hi, t = 0.0, 1.0, x
    for _ in range(40):
        e = bx(t) - x
        if abs(e) < 1e-7:
            break
        if e > 0:
            hi = t
        else:
            lo = t
        t = (lo + hi) / 2
    return by(t)


def _bezier_progress(ease, t):
    b = ease if isinstance(ease, list) else _BEZIERS.get(ease)
    if not b or len(b) != 4:
        return None
    return _cubic_bezier_y(b[0], b[1], b[2], b[3], t)


def _hermite(p0, p1, m0, m1, t, span):
    t2, t3 = t * t, t * t * t
    return ((2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * span * m0
            + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * span * m1)


def _auto_slope(ease, a, b, span):
    return (b - a) / span if ease == "linear" and span > 0 else 0


def _comp(v, axis):
    return v[axis] if isinstance(v, list) else v


def _interpolate(a, b, frame, keys=None, ki=0):
    span = b["f"] - a["f"]
    if a.get("ease") == "hold" or span <= 0:
        return copy.deepcopy(a["v"])
    t = (frame - a["f"]) / span
    va, vb = a["v"], b["v"]
    has_tan = "to" in a or "ti" in b or "wo" in a or "wi" in b
    bez = None if has_tan else _bezier_progress(a.get("ease"), t)
    if isinstance(va, list) and va and isinstance(va[0], list):
        # A cloud of points (a grid warp's destinations): every point travels from its a to
        # its b on the key's own curve (#291: the grid warp animates).
        k = bez if bez is not None else t
        out = []
        for i, pt in enumerate(va):
            q = vb[i] if i < len(vb) else pt
            out.append([c + ((q[j] if j < len(q) else c) - c) * k for j, c in enumerate(pt)])
        return out

    def each(axis):
        p0, p1 = _comp(va, axis), _comp(vb, axis)
        if has_tan or a.get("ease") in ("smooth", "auto", None):
            if keys is not None and a.get("ease") in ("smooth", "auto", None):
                # "auto" keys take their slope from the keys on either side (auto_tangent.py).
                m0, m1 = AT.segment_slopes(keys, ki, lambda k: _comp(k["v"], axis),
                                           lambda e: _auto_slope(e, p0, p1, span))
            else:
                m0 = m1 = _auto_slope(a.get("ease"), p0, p1, span)
            if "to" in a:
                m0 = _comp(a["to"], axis)
            if "ti" in b:
                m1 = _comp(b["ti"], axis)
            w0, w1 = AT.handle_length(a.get("wo"), axis), AT.handle_length(b.get("wi"), axis)
            if w0 is None and w1 is None:
                return _hermite(p0, p1, m0, m1, t, span)
            # Handles with lengths of their own (Sebastian 2026-12-18; scene3d.js weightedSegment).
            return AT.weighted_segment(p0, p1, m0, m1, span / 3 if w0 is None else w0,
                                       span / 3 if w1 is None else w1, frame - a["f"], span)
        if bez is not None:
            return p0 + (p1 - p0) * bez
        return p0 + (p1 - p0) * t
    return [each(i) for i in range(len(va))] if isinstance(va, list) else each(0)


def value_at(keys, own, frame):
    if not keys:
        return copy.deepcopy(own)
    if frame <= keys[0]["f"]:
        return copy.deepcopy(keys[0]["v"])
    if frame >= keys[-1]["f"]:
        return copy.deepcopy(keys[-1]["v"])
    i = 0
    while i < len(keys) - 1 and keys[i + 1]["f"] <= frame:
        i += 1
    return _interpolate(keys[i], keys[i + 1], frame, keys, i)


INFINITY_MODES = ("constant", "linear", "cycle", "offset", "oscillate")


def _flat(v):
    return _is_num(v) or (isinstance(v, list) and len(v) > 0 and all(_is_num(x) for x in v))


def _end_slope(keys, i, side, axis):
    key = keys[i]
    own = key.get("ti" if side == "in" else "to")
    if own is not None:
        x = _comp(own, axis)
        return float(x) if _is_num(x) else 0.0
    j = i - 1 if side == "in" else i + 1
    if j < 0 or j >= len(keys):
        return 0.0
    a, b = (keys[j], key) if side == "in" else (key, keys[j])
    span = b["f"] - a["f"]
    if a.get("ease") == "linear" and span > 0:
        return (float(_comp(b["v"], axis)) - float(_comp(a["v"], axis))) / span
    return 0.0


def _beyond(keys, inf, frame, own):
    """A keyed value before its first key or after its last, read through its infinity ({pre, post}): the twin of
    keysBeyond in imageViewer_keyInfinity.js. None when the keys say it."""
    first, last = keys[0], keys[-1]
    before = frame < first["f"]
    if not before and frame <= last["f"]:
        return None
    mode = inf.get("pre" if before else "post")
    mode = mode if mode in INFINITY_MODES else "constant"
    span = last["f"] - first["f"]
    if mode == "constant" or span <= 0:
        return None
    if mode == "linear":
        end = first if before else last
        if not _flat(end["v"]):
            return None
        i, side = (0, "out") if before else (len(keys) - 1, "in")
        d = frame - end["f"]
        if isinstance(end["v"], list):
            return [x + _end_slope(keys, i, side, a) * d for a, x in enumerate(end["v"])]
        return end["v"] + _end_slope(keys, i, side, 0) * d
    rel = frame - first["f"]
    turns = math.floor(rel / span)
    local = rel - turns * span
    if mode == "oscillate" and turns % 2 == 1:
        local = span - local
    v = value_at(keys, own, first["f"] + local)
    if mode != "offset" or not (_flat(v) and _flat(first["v"]) and _flat(last["v"])):
        return v
    if isinstance(v, list):
        return [x + (_comp(last["v"], a) - _comp(first["v"], a)) * turns for a, x in enumerate(v)]
    return v + (last["v"] - first["v"]) * turns


def merge_live(n, f):
    """Is a Merge's A laid over at frame ``f``: ``in`` is its first frame, ``out`` the first it is no longer."""
    if _is_num(n.get("in")) and f < n["in"]:
        return False
    if _is_num(n.get("out")) and f >= n["out"]:
        return False
    return True


def param_at(node, p, frame, scope=None):
    d = NODE_TYPES.get(node.get("type"), {}).get("params", {}).get(p) or _X.wf_param_def(node, p)
    own = node[p] if p in node else (d["def"] if d else None)
    if not d or not d.get("key"):
        return copy.deepcopy(own)
    tracks = node.get("tracks") if isinstance(node.get("tracks"), dict) else {}
    keys = tracks.get(p) if isinstance(tracks.get(p), list) else []
    v = value_at(keys, own, frame)
    inf = node.get("infinity")
    if isinstance(inf, dict) and isinstance(inf.get(p), dict) and len(keys) > 1:
        out = _beyond(keys, inf[p], frame, own)
        if out is not None:
            v = out
    ex = (node.get("expr") or {}).get(p) if isinstance(node.get("expr"), dict) else None
    sc = scope or node.get("__scope")
    if ex and sc is not None:
        v = _with_expr(node, p, d, v, frame, sc)
    if d["kind"] == "num" and _is_num(v):
        if "min" in d and v < d["min"]:
            v = d["min"]
        if "max" in d and v > d["max"]:
            v = d["max"]
    return v


# ── expressions (comp_expr.py; the page's withExpr) ─────────────────────────

_EXPR_BUSY = []


def exprable(t, p):
    """Can ``p`` of a node of type ``t`` take an expression (a keyable number, vector or colour)?"""
    d = NODE_TYPES.get(t, {}).get("params", {}).get(p)
    return bool(d and d.get("key") and d["kind"] in ("num", "int", "vec2", "color"))


def link_output_at(n, name, f):
    """The page's ``linkOutputAt``: a Tracker's tracked point (``point1`` ...) or their middle (``track``), a
    PlanarTracker's corner (``corner1`` ... ``corner4``) or their middle, pixels at frame f - or None."""
    def mid(pts):
        return [sum(q[0] for q in pts) / len(pts), sum(q[1] for q in pts) / len(pts)] if pts else None
    if not isinstance(n, dict):
        return None
    if n.get("type") == "tracker":
        data = n.get("points") if isinstance(n.get("points"), dict) else {}
        pts = data.get("points") if isinstance(data.get("points"), list) else []

        def at(pt):
            keys = pt.get("keys") if isinstance(pt, dict) else None
            return WP.track_at(keys, f) if isinstance(keys, list) and WP.track_has(keys, f) else None
        if name == "track":
            return mid([q for q in (at(pt) for pt in pts if isinstance(pt, dict) and pt.get("on") is not False) if q])
        m = re.match(r"^point(\d+)$", str(name))
        if m and 0 < int(m.group(1)) <= len(pts):
            return at(pts[int(m.group(1)) - 1])
        return None
    if n.get("type") == "planartracker":
        keys = (n.get("plane") or {}).get("keys") if isinstance(n.get("plane"), dict) else None
        if not WP.track_has(keys, f):
            return None
        Q = WP.quad_at(keys, f)
        if name == "track":
            return mid(Q)
        m = re.match(r"^corner([1-4])$", str(name))
        return list(Q[int(m.group(1)) - 1]) if m else None
    return None


def _with_expr(node, p, d, v, frame, sc):
    if len(_EXPR_BUSY) > 32 or any(b[0] is node and b[1] == p for b in _EXPR_BUSY):
        return v
    ex = node["expr"][p]
    f = sc.format or {}
    fps = f.get("fps") or 24

    def vars_(value):
        return {"frame": frame, "time": frame / fps, "fps": fps, "width": f.get("width"), "height": f.get("height"), "value": value}

    def ref(k):
        def get(nid, param, comp):
            m = sc.find(nid)
            if not m or m.get("type") not in NODE_TYPES:
                return float("nan")
            # A keyable number, or a Tracker's / PlanarTracker's tracked point (link_output_at).
            r = param_at(m, param, frame) if param in NODE_TYPES[m["type"]].get("params", {}) else link_output_at(m, param, frame)
            if r is None:
                return float("nan")
            if isinstance(r, (list, tuple)):
                i = comp if comp is not None else (k if k is not None else 0)
                return r[i] if i < len(r) and _is_num(r[i]) else float("nan")
            return r if _is_num(r) else float("nan")
        return get
    _EXPR_BUSY.append((node, p))
    try:
        if isinstance(v, (list, tuple)):
            if not isinstance(ex, list):
                return v
            out = list(v)
            for k in range(len(out)):
                if k >= len(ex) or not isinstance(ex[k], str) or not ex[k].strip() or not _is_num(out[k]):
                    continue
                r = E.eval_expr(ex[k], vars_(out[k]), ref(k))
                if math.isfinite(r):
                    out[k] = r
            return out
        if not isinstance(ex, str) or not ex.strip() or not _is_num(v):
            return v
        r = E.eval_expr(ex, vars_(v), ref(None))
        if not math.isfinite(r):
            return v
        return float(math.floor(r + 0.5)) if d["kind"] == "int" else r
    finally:
        _EXPR_BUSY.pop()


def expr_refs_of(node):
    out = []
    for ex in ((node or {}).get("expr") or {}).values():
        for s in ex if isinstance(ex, list) else [ex]:
            if isinstance(s, str):
                for r in E.expr_refs(s):
                    if r not in out:
                        out.append(r)
    return out


# ── pixels ───────────────────────────────────────────────────────────────────

def blank(w, h):
    return np.zeros((h, w, 4), np.float32)


def srgb_to_linear(c):
    c = np.asarray(c, np.float64)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c):
    c = np.asarray(c, np.float64)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(np.maximum(c, 0), 1 / 2.4) - 0.055)


def decode8(u8, linear=False):
    """uint8 straight RGBA [H, W, 4] (sRGB, or linear) -> a picture (the page's decode8)."""
    lut = (np.arange(256) / 255.0) if linear else srgb_to_linear(np.arange(256) / 255.0)
    lut = lut.astype(np.float32)
    a = (u8[..., 3].astype(np.float32) / np.float32(255))
    out = np.empty(u8.shape[:2] + (4,), np.float32)
    for k in range(3):
        out[..., k] = lut[u8[..., k]] * a
    out[..., 3] = a
    return out


def from_float(rgb, alpha=None, linear=True):
    """Float straight RGB [H, W, 3] (+ alpha [H, W]) -> a picture; sRGB decoded unless ``linear``."""
    rgb = np.asarray(rgb, np.float32)
    if not linear:
        rgb = srgb_to_linear(np.clip(rgb, 0, None)).astype(np.float32)
    out = np.empty(rgb.shape[:2] + (4,), np.float32)
    if alpha is None:
        out[..., :3] = rgb
        out[..., 3] = 1.0
    else:
        a = np.asarray(alpha, np.float32)
        np.multiply(rgb, a[..., None], out=out[..., :3])
        out[..., 3] = a
    return out


def to_straight(img, srgb=True):
    """A picture -> (rgb straight [H, W, 3], alpha [H, W]): what ComfyUI's IMAGE and MASK are."""
    a = img[..., 3]
    rgb = np.where(a[..., None] > 1e-8, img[..., :3] / np.maximum(a[..., None], 1e-8), img[..., :3])
    if srgb:
        rgb = linear_to_srgb(np.clip(rgb, 0, None))
    return rgb.astype(np.float32), a.astype(np.float32)


def _mul(m, n):
    return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
            m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]


def _inv(m):
    det = m[0] * m[3] - m[1] * m[2] or 1e-12
    return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det,
            (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det]


def _t(x, y): return [1, 0, 0, 1, x, y]
def _s(x, y): return [x, 0, 0, y, 0, 0]
def _k(kx, ky): return [1, ky, kx, kx * ky + 1, 0, 0]   # skew: x by kx * y, then y by ky * x


def _r(deg):
    a = deg * math.pi / 180
    c, s = math.cos(a), math.sin(a)
    return [c, s, -s, c, 0, 0]


def resample(src, m, w, h):
    """``src`` drawn through ``m`` (source -> output pixels) into w x h, bilinear, transparent outside."""
    sh, sw = src.shape[:2]
    if list(m) == [1, 0, 0, 1, 0, 0] and (sw, sh) == (w, h):
        return src.astype(np.float32, copy=True)
    iv = _inv(m)
    px = np.arange(w, dtype=np.float64) + 0.5
    py = np.arange(h, dtype=np.float64)[:, None] + 0.5
    u = iv[0] * px + iv[2] * py + iv[4] - 0.5
    v = iv[1] * px + iv[3] * py + iv[5] - 0.5
    x0 = np.floor(u).astype(np.int64)
    y0 = np.floor(v).astype(np.int64)
    fx = (u - x0)[..., None]
    fy = (v - y0)[..., None]
    out = np.zeros((h, w, 4), np.float64)
    srcd = src.astype(np.float64)
    for dy in (0, 1):
        for dx in (0, 1):
            xx, yy = x0 + dx, y0 + dy
            ok = (xx >= 0) & (yy >= 0) & (xx < sw) & (yy < sh)
            wgt = (fx if dx else 1 - fx) * (fy if dy else 1 - fy)
            vals = srcd[np.clip(yy, 0, sh - 1), np.clip(xx, 0, sw - 1)]
            out += np.where(ok[..., None], vals * wgt, 0)
    return out.astype(np.float32)


def fit_matrix(sw, sh, w, h, fit, k=1.0):
    kx = ky = float(k)
    if fit == "fit":
        kx = ky = min(w / sw, h / sh)
    elif fit == "fill":
        kx = ky = max(w / sw, h / sh)
    elif fit == "stretch":
        kx, ky = w / sw, h / sh
    return _mul(_t(w / 2, h / 2), _mul(_s(kx, ky), _t(-sw / 2, -sh / 2)))


def transform_canvas(inp, fmt):
    """Where a Transform lays its picture (the page's ``transformCanvas``): a picture smaller than the comp is laid
    into the comp's size (bottom left on bottom left), so moving it does not cut it at its own edges; a bigger one
    keeps its size. (width, height, dy), dy = how far down the canvas the picture's top lies."""
    w, h = max(inp["width"], fmt["width"]), max(inp["height"], fmt["height"])
    return w, h, h - inp["height"]


def transform_mid(inp, fmt):
    """A Transform's centre when it has none: the middle of the picture that comes in, as fractions of the comp,
    on its canvas (the page's ``transformMid``)."""
    _w, _h, dy = transform_canvas(inp, fmt)
    return [inp["width"] / 2 / fmt["width"], (dy + inp["height"] / 2) / fmt["height"]]


def _round(v):
    return int(math.floor(v + 0.5))


def transform_matrix(node, frame, fmt, scale=1.0, inp=None):
    # translate and center are fractions of the COMP (fmt), the centre on the Transform's canvas; the matrix goes
    # from the pixels of the picture that comes in (inp) to the canvas's; scale is the proxy scale.
    inp = inp or fmt
    _cw, ch, _dy = transform_canvas(inp, fmt)
    t = param_at(node, "translate", frame) or [0, 0]
    r = param_at(node, "rotate", frame) or 0
    sc = param_at(node, "scale", frame) or [1, 1]
    k = param_at(node, "skew", frame) or [0, 0]
    c = param_at(node, "center", frame) or transform_mid(inp, fmt)
    cx, cy = c[0] * fmt["width"] * scale, c[1] * fmt["height"] * scale
    tx, ty = t[0] * fmt["width"] * scale, t[1] * fmt["height"] * scale
    dy = _round(ch * scale) - _round(inp["height"] * scale)
    return _mul(_t(tx + cx, ty + cy), _mul(_r(r), _mul(_s(sc[0], sc[1]), _mul(_k(k[0], k[1]), _mul(_t(-cx, -cy), _t(0, dy))))))


def transform_layout(comp, n, frame, scale=1.0):
    """A Transform's matrix and its canvas size at ``scale`` (the page's ``transformLayout``): (m, w, h)."""
    F = {"width": comp["format"]["width"], "height": comp["format"]["height"]}
    I = format_at(comp, (n.get("inputs") or [None])[0])
    cw, ch, _dy = transform_canvas(I, F)
    return transform_matrix(n, frame, F, scale, I), max(1, _round(cw * scale)), max(1, _round(ch * scale))


def link_matrix(comp, s, f):
    """A Paint stroke's link at frame f (the page's ``linkMatrix``): the linked Transform's matrix at f taken back
    through its matrix at the stroke's frame, in full-size pixels; None without one."""
    if not s or not s.get("link"):
        return None
    n = node_by_id(comp, s["link"])
    if not n or n.get("disable") or n.get("type") != "transform":
        return None
    F = {"width": comp["format"]["width"], "height": comp["format"]["height"]}
    I = format_at(comp, (n.get("inputs") or [None])[0])
    return _mul(transform_matrix(n, f, F, 1, I), _inv(transform_matrix(n, s["f"], F, 1, I)))


def reformat_size(node, frame, in_fmt):
    """The size a Reformat makes, in pixels of the comp, from the size that comes in (the page's ``reformatSize``)."""
    if (param_at(node, "mode", frame) or "to format") == "scale":
        k = param_at(node, "scale", frame) or 1
        return max(1, _round_js(in_fmt["width"] * k)), max(1, _round_js(in_fmt["height"] * k))
    return (max(1, _round_js(param_at(node, "width", frame) or in_fmt["width"])),
            max(1, _round_js(param_at(node, "height", frame) or in_fmt["height"])))


def reformat_layout(node, frame, in_fmt, scale=1.0):
    """A Reformat: the picture that comes in (``in_fmt`` big) laid into a NEW picture of reformat_size; the matrix
    (input pixels -> output pixels) and the output's size in pixels (the page's ``reformatLayout``)."""
    FW, FH = in_fmt["width"], in_fmt["height"]
    bw, bh = reformat_size(node, frame, in_fmt)
    turn = param_at(node, "turn", frame) == "on"
    iw, ih = (FH, FW) if turn else (FW, FH)
    sx = sy = 1
    how = param_at(node, "resize", frame) or "fit"
    if how == "fit":
        sx = sy = min(bw / iw, bh / ih)
    elif how == "fill":
        sx = sy = max(bw / iw, bh / ih)
    elif how == "width":
        sx = sy = bw / iw
    elif how == "height":
        sx = sy = bh / ih
    elif how == "distort":
        sx, sy = bw / iw, bh / ih
    lw, lh = iw * sx, ih * sy
    if param_at(node, "flop", frame) == "on":
        sx = -sx
    if param_at(node, "flip", frame) == "on":
        sy = -sy
    centre = param_at(node, "center", frame) != "off"
    cx, cy = (bw / 2, bh / 2) if centre else (lw / 2, bh - lh / 2)
    m = _mul(_s(sx, sy), _t(-FW / 2, -FH / 2))
    if turn:
        m = _mul(_s(sx, sy), _mul([0, -1, 1, 0, 0, 0], _t(-FW / 2, -FH / 2)))
    m = _mul(_t(cx, cy), m)
    m = _mul(_s(scale, scale), _mul(m, _s(1 / scale, 1 / scale)))
    return m, max(1, _round_js(bw * scale)), max(1, _round_js(bh * scale))


GEO3D = {"camera3d", "card3d", "geo3d", "project3d", "scene3d", "pointcloud", "scenefile3d", "light3d"}
DEEP = {"deepread", "deepfromimage", "deepmerge", "deepholdout", "deepcrop", "deepflatten", "render3d"}
_PLAIN_SIZE = (GEO3D | DEEP) - {"project3d"}


def read_size(n):
    """A Read's own size [w, h] (``n["size"]``, the page's ``readSize``), or None."""
    z = (n or {}).get("size")
    if isinstance(z, (list, tuple)) and len(z) == 2 and all(isinstance(v, int) and not isinstance(v, bool) and 1 <= v <= 65536 for v in z):
        return [z[0], z[1]]
    return None


def with_read_sizes(comp, source):
    """``comp`` with every Read that has no ``size`` given its file's own size, when ``source`` can say it
    (comp_io.Sources.size_of); the comp itself when nothing changes."""
    size_of = getattr(source, "size_of", None)
    if not size_of or not comp:
        return comp
    nodes, changed = [], False
    for n in comp.get("nodes") or []:
        if isinstance(n, dict) and n.get("type") == "read" and not read_size(n) and n.get("file"):
            z = size_of(n)
            if z:
                n = dict(n, size=[int(z[0]), int(z[1])])
                changed = True
        nodes.append(n)
    return dict(comp, nodes=nodes) if changed else comp


def own_size(n, frame=0):
    """A Constant's or LensFlare's own Resolution in whole pixels, else None (it renders at the comp's / input's size)."""
    r = param_at(n, "resolution", frame)
    if isinstance(r, (list, tuple)) and len(r) == 2 and all(isinstance(v, (int, float)) and v == v and v >= 1 for v in r):
        return [max(1, int(round(r[0]))), max(1, int(round(r[1])))]
    return None


def format_at(comp, nid, depth=0):
    """The size of the picture node ``nid`` makes, in pixels of the comp (the page's ``formatAt``)."""
    if not depth:
        comp = G.flatten(comp)
        nid = G.resolve(comp, nid)
    F = {"width": comp["format"]["width"], "height": comp["format"]["height"]}
    n = node_by_id(comp, nid) if nid and depth < 256 else None
    if not n or n.get("type") not in NODE_TYPES:
        return F
    ins = n.get("inputs") or []

    def up():
        return format_at(comp, ins[0], depth + 1) if NODE_TYPES[n["type"]]["inputs"] and ins and ins[0] else F
    if not n.get("disable") and n["type"] == "sidebyside":
        u = up()
        return {"width": u["width"], "height": u["height"] * 2} if n.get("layout") == "over under" else {"width": u["width"] * 2, "height": u["height"]}
    if not n.get("disable") and n["type"] == "stmap" and len(ins) > 1 and ins[1]:
        return format_at(comp, ins[1], depth + 1)
    if n["type"] in _X.VFX_KINDS:
        z = _X.vfx_size(n)
        if z:
            return z
    if n["type"] == "ai_workflow":
        z = _X.workflow_size(n)
        if z:
            return z
    if not n.get("disable") and n["type"] == "ai_upscale":
        u, k = up(), _X.upscale_factor(n)
        return {"width": max(1, int(math.floor(u["width"] * k + 0.5))), "height": max(1, int(math.floor(u["height"] * k + 0.5)))}
    if not n.get("disable") and n["type"] in ("constant", "lensflare"):
        z = own_size(n)
        if z:
            return {"width": z[0], "height": z[1]}
    if not n.get("disable") and n["type"] == "transform":
        # A Transform lays a smaller picture into the comp's size, so moving it does not cut it (transform_canvas).
        w, h, _dy = transform_canvas(up(), F)
        return {"width": w, "height": h}
    if n.get("disable") or n["type"] != "reformat":
        if n["type"] == "read":
            z = read_size(n)
            return {"width": z[0], "height": z[1]} if z else F
        return F if n["type"] == "constant" or n["type"] in _PLAIN_SIZE else up()
    w, h = reformat_size(n, 0, up())
    return {"width": w, "height": h}


def conform(img, w, h):
    """``img`` laid into an h x w picture, bottom left on bottom left (the page's ``conform``); a 2-D plane too."""
    if img is None or (img.shape[0] == h and img.shape[1] == w):
        return img
    out = np.zeros((h, w) + img.shape[2:], img.dtype)
    dy = h - img.shape[0]
    cw = min(w, img.shape[1])
    y0, y1 = max(0, dy), min(h, img.shape[0] + dy)
    if y1 > y0 and cw > 0:
        out[y0:y1, :cw] = img[y0 - dy:y1 - dy, :cw]
    return out


def _conform_extras(ex, w, h):
    return {k: conform(v, w, h) for k, v in (ex or {}).items()}


def boxes_for_gauss(sigma, n=3):
    """Paint's (paint_math.boxes_for_gauss), with the page's rounding (half up)."""
    if sigma <= 0:
        return [1] * n
    w_ideal = math.sqrt((12 * sigma * sigma / n) + 1)
    wl = int(math.floor(w_ideal))
    if wl % 2 == 0:
        wl -= 1
    wu = wl + 2
    m_ideal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4)
    m = int(math.floor(m_ideal + 0.5))
    return [wl if i < m else wu for i in range(n)]


def _box_rows(a, r):
    """Mean over 2r+1 along axis 1 of a C-ordered [H, W, C] array, the edge repeated."""
    n = a.shape[1]
    p = np.concatenate([np.repeat(a[:, :1], r + 1, axis=1), a, np.repeat(a[:, -1:], r, axis=1)], axis=1)
    c = np.cumsum(p, axis=1, dtype=np.float64)
    out = c[:, 2 * r + 1:2 * r + 1 + n]
    out -= c[:, 0:n]
    out /= (2 * r + 1)
    return out


def _box_axis(a, r, axis):
    """Mean over 2r+1 along ``axis``, the edge repeated (the page's boxAxis: the same running sums). Down the
    columns it works on the transposed picture: numpy sums along the last axes much faster."""
    if r <= 0:
        return a
    if axis == 1:
        return _box_rows(a, r)
    t = np.ascontiguousarray(np.swapaxes(a, 0, 1))
    return np.ascontiguousarray(np.swapaxes(_box_rows(t, r), 0, 1))


def blur_image(img, size):
    sigma = max(0.0, float(size)) / 2
    if sigma <= 0:
        return img
    out = img.astype(np.float64)
    for s in boxes_for_gauss(sigma):
        r = (s - 1) // 2
        out = _box_axis(out, r, 1)
        out = _box_axis(out, r, 0)
    return out.astype(np.float32)


def grade_image(img, p):
    a = img[..., 3:4].astype(np.float64)
    A = p["multiply"] * (p["gain"] - p["lift"]) / ((p["whitepoint"] - p["blackpoint"]) or 1e-6)
    B = p["offset"] + p["lift"] - A * p["blackpoint"]
    g = 1 / (p["gamma"] or 1e-6)
    c = np.where(a > 0, img[..., :3] / np.where(a > 0, a, 1), 0.0)
    r = A * c + B
    if g != 1:
        r = np.where(r > 0, np.power(np.maximum(r, 0), g), r)
    if p["saturation"] != 1:
        lum = (0.2126 * r[..., 0] + 0.7152 * r[..., 1] + 0.0722 * r[..., 2])[..., None]
        r = lum + (r - lum) * p["saturation"]
    res = (c + (r - c) * p["mix"]) * a
    out = np.where(a > 0, res, img[..., :3])
    return np.concatenate([out, a], axis=2).astype(np.float32)


def merge_images(Bimg, Aimg, Mimg, op, mix):
    B = Bimg.astype(np.float64)
    A = Aimg.astype(np.float64)
    a, b = A[..., 3:4], B[..., 3:4]
    r = {
        "over": lambda: A + B * (1 - a), "under": lambda: A * (1 - b) + B, "plus": lambda: A + B,
        "minus": lambda: A - B, "multiply": lambda: A * B, "screen": lambda: A + B - A * B,
        "max": lambda: np.maximum(A, B), "min": lambda: np.minimum(A, B), "difference": lambda: np.abs(A - B),
        "in": lambda: A * b, "out": lambda: A * (1 - b), "atop": lambda: A * b + B * (1 - a),
        "mask": lambda: B * a, "stencil": lambda: B * (1 - a),
    }.get(op, lambda: A + B * (1 - a))()
    t = mix * Mimg[..., 3:4].astype(np.float64) if Mimg is not None else mix
    return (B + (r - B) * t).astype(np.float32)


# ── the heavier nodes (js/imageViewer_compOps.js) ────────────────────────────

def _clamp01(v):
    return np.clip(v, 0.0, 1.0)


def _axis_cover(n, lo, hi, soft):
    i = np.arange(n, dtype=np.float64)
    if soft > 0:
        c = i + 0.5
        return _clamp01((c - lo) / soft) * _clamp01((hi - c) / soft)
    return _clamp01(np.minimum(i + 1, hi) - np.maximum(i, lo))


def crop_image(img, l, t, r, b, soft):
    h, w = img.shape[:2]
    m = _axis_cover(h, t, b, soft)[:, None] * _axis_cover(w, l, r, soft)[None, :]
    return (img.astype(np.float64) * m[..., None]).astype(np.float32)


def shuffle_image(img, pick):
    out = np.empty_like(img)
    for k, c in enumerate(pick):
        out[..., k] = 0 if c == "0" else 1 if c == "1" else img[..., _CH[c]]
    return out


def copy_image(B, A, pick):
    out = np.empty_like(B)
    for k, c in enumerate(pick):
        out[..., k] = 0 if c == "0" else 1 if c == "1" else B[..., k] if c == "B" else A[..., _CH[c[2:]]]
    return out


def premult_image(img, plane=None):
    d = img.astype(np.float64)
    a = d[..., 3:4]
    k = a if plane is None else plane.astype(np.float64)[..., None]
    return np.concatenate([d[..., :3] * k, a], axis=2).astype(np.float32)


def unpremult_image(img, plane=None):
    d = img.astype(np.float64)
    a = d[..., 3:4]
    k = a if plane is None else plane.astype(np.float64)[..., None]
    rgb = np.where(k > 0, d[..., :3] / np.where(k > 0, k, 1), d[..., :3])
    return np.concatenate([rgb, a], axis=2).astype(np.float32)


def key_image(img, p):
    d = img.astype(np.float64)
    a = d[..., 3]
    sc = p.get("screen") or [0, 1, 0, 1]
    ssum = sc[0] + sc[1] + sc[2]
    qs = [sc[0] / ssum, sc[1] / ssum, sc[2] / ssum] if ssum > 1e-6 else [1 / 3, 1 / 3, 1 / 3]
    e0, e1, e2 = qs[0] - 1 / 3, qs[1] - 1 / 3, qs[2] - 1 / 3
    spread = math.sqrt(e0 * e0 + e1 * e1 + e2 * e2)
    k = 0
    if sc[1] >= sc[0] and sc[1] >= sc[2]:
        k = 1
    elif sc[2] >= sc[0] and sc[2] >= sc[1]:
        k = 2
    o1, o2 = (k + 1) % 3, (k + 2) % 3
    soft, tol, despill = max(p["softness"], 1e-6), p["tolerance"], p["despill"]
    safe = np.where(a > 0, a, 1)
    c = [np.where(a > 0, d[..., i] / safe, d[..., i]) for i in range(3)]
    if p.get("mode") == "luma":
        key = _clamp01((LUM[0] * c[0] + LUM[1] * c[1] + LUM[2] * c[2] - tol) / soft)
    else:
        total = c[0] + c[1] + c[2]
        st = np.where(total > 1e-6, total, 1)
        q0, q1, q2 = c[0] / st - qs[0], c[1] / st - qs[1], c[2] / st - qs[2]
        dist = np.sqrt(q0 * q0 + q1 * q1 + q2 * q2) / (spread if spread > 1e-6 else 1)
        key = _clamp01((dist - tol) / soft)
        key = np.where((total <= 1e-6) | (spread <= 1e-6), 1.0, key)
        if despill > 0:
            lim = np.maximum(c[o1], c[o2])
            c[k] = np.where(c[k] > lim, c[k] - despill * (c[k] - lim), c[k])
    na = a * key
    return np.stack([c[0] * na, c[1] * na, c[2] * na, na], axis=2).astype(np.float32)


def roto_matte(data, frame, w, h):
    """A Roto node's matte at ``frame`` in a w x h picture: the viewer's roto data (coordinates a share of the
    frame, sizes in comp pixels) through roto_raster, the code the ImageViewerRoto node renders with."""
    if not isinstance(data, dict) or not data.get("layers"):
        return np.zeros((h, w), np.float64)
    return _roto_raster().rasterize(data, w, h, frames=[int(frame)])[0].astype(np.float64)


def _roto_raster():
    try:
        from . import roto_raster
        return roto_raster
    except ImportError:  # loaded on its own, by its path (the tests): roto_raster.py beside it
        import importlib.util
        import os
        import sys
        mod = sys.modules.get("roto_raster")
        if mod is None:
            spec = importlib.util.spec_from_file_location("roto_raster", os.path.join(os.path.dirname(os.path.abspath(__file__)), "roto_raster.py"))
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            sys.modules["roto_raster"] = mod
        return mod


def roto_image(matte, src):
    if src is not None:
        return (src.astype(np.float64) * matte[..., None]).astype(np.float32)
    return np.repeat(matte[..., None], 4, axis=2).astype(np.float32)


_FLOW_WARPS = 2
_FLOW_MIN_SIDE = 8


def grey_of(img):
    d = img.astype(np.float64)
    lum = LUM[0] * d[..., 0] + LUM[1] * d[..., 1] + LUM[2] * d[..., 2]
    return np.where(lum > 0, np.power(np.maximum(lum, 0), 1 / 2.2), 0.0)


def _sample_clamped(a, x, y):
    """Bilinear at index coordinates, the edge repeated; ``a`` [H, W] or [H, W, C]."""
    h, w = a.shape[:2]
    x0 = np.floor(x)
    y0 = np.floor(y)
    fx, fy = x - x0, y - y0
    x0 = x0.astype(np.int64)
    y0 = y0.astype(np.int64)
    x1, y1 = np.clip(x0 + 1, 0, w - 1), np.clip(y0 + 1, 0, h - 1)
    x0, y0 = np.clip(x0, 0, w - 1), np.clip(y0, 0, h - 1)
    if a.ndim == 3:
        fx, fy = fx[..., None], fy[..., None]
    A, B, C, D = a[y0, x0], a[y0, x1], a[y1, x0], a[y1, x1]
    top = A + (B - A) * fx
    bot = C + (D - C) * fx
    return top + (bot - top) * fy


def _halve(a):
    h2, w2 = a.shape[0] // 2, a.shape[1] // 2
    return (a[0:2 * h2:2, 0:2 * w2:2] + a[0:2 * h2:2, 1:2 * w2:2] + a[1:2 * h2:2, 0:2 * w2:2] + a[1:2 * h2:2, 1:2 * w2:2]) / 4


def _nb(a):
    """(left, right, up, down) neighbours, the edge repeated."""
    return (np.concatenate([a[:, :1], a[:, :-1]], axis=1), np.concatenate([a[:, 1:], a[:, -1:]], axis=1),
            np.concatenate([a[:1], a[:-1]], axis=0), np.concatenate([a[1:], a[-1:]], axis=0))


def optical_flow(g0, g1, smoothness=0.04, iterations=30, levels=4, detail="full"):
    """The page's opticalFlow: Horn-Schunck on a pyramid with warping; returns (u, v) [H, W]."""
    skip = FLOW_DETAIL.get(detail, 0)
    pyr = [(g0, g1)]
    while len(pyr) < levels + skip:
        a, b = pyr[-1]
        if min(a.shape[0] // 2, a.shape[1] // 2) < _FLOW_MIN_SIDE:
            break
        pyr.append((_halve(a), _halve(b)))
    a2 = smoothness * smoothness
    u = v = None
    fine = min(skip, len(pyr) - 1)
    for I0, I1 in reversed(pyr[fine:]):
        H, W = I0.shape
        if u is None:
            u, v = np.zeros((H, W)), np.zeros((H, W))
        else:
            ph, pw = u.shape
            yi = np.minimum(np.arange(H) >> 1, ph - 1)[:, None]
            xi = np.minimum(np.arange(W) >> 1, pw - 1)[None, :]
            u, v = 2 * u[yi, xi], 2 * v[yi, xi]
        xs = np.arange(W, dtype=np.float64)[None, :]
        ys = np.arange(H, dtype=np.float64)[:, None]
        for _ in range(_FLOW_WARPS):
            Iw = _sample_clamped(I1, xs + u, ys + v)
            l0, r0, t0, b0 = _nb(I0)
            l1, r1, t1, b1 = _nb(Iw)
            Ix = ((r0 - l0) / 2 + (r1 - l1) / 2) / 2
            Iy = ((b0 - t0) / 2 + (b1 - t1) / 2) / 2
            It = Iw - I0
            den = a2 + Ix * Ix + Iy * Iy
            du, dv = np.zeros((H, W)), np.zeros((H, W))
            for _ in range(iterations):
                ul, ur, ut, ud = _nb(du)
                vl, vr, vt, vd = _nb(dv)
                ub = (ul + ur + ut + ud) / 4
                vb = (vl + vr + vt + vd) / 4
                t = (Ix * ub + Iy * vb + It) / den
                du, dv = ub - Ix * t, vb - Iy * t
            u = u + du
            v = v + dv
    if fine > 0:
        k = 2 ** fine
        h, w = g0.shape
        sx = (np.arange(w, dtype=np.float64)[None, :] + 0.5) / k - 0.5
        sy = (np.arange(h, dtype=np.float64)[:, None] + 0.5) / k - 0.5
        sx, sy = np.broadcast_to(sx, (h, w)), np.broadcast_to(sy, (h, w))
        return _sample_clamped(u, sx, sy) * k, _sample_clamped(v, sx, sy) * k
    return u, v


def vectors_image(prev, cur, nxt, opts, scale=1.0):
    g = grey_of(cur)
    fu, fv = optical_flow(g, grey_of(nxt), **opts)
    bu, bv = optical_flow(g, grey_of(prev), **opts)
    return np.stack([fu / scale, fv / scale, bu / scale, bv / scale], axis=2).astype(np.float32)


def motion_blur_image(img, vec, shutter, samples, offset, scale=1.0):
    if not shutter > 0 or vec is None:
        return img
    h, w = img.shape[:2]
    d = img.astype(np.float64)
    V = vec.astype(np.float64)
    lo = 0 if offset == "start" else -shutter if offset == "end" else -shutter / 2
    hi = lo + shutter
    N = max(1, int(math.floor(samples + 0.5)))
    xs = np.arange(w, dtype=np.float64)[None, :]
    ys = np.arange(h, dtype=np.float64)[:, None]
    acc = np.zeros((h, w, 4))
    for k in range(N):
        t = lo + ((k + 0.5) * (hi - lo)) / N
        if t >= 0:
            dx, dy = t * V[..., 0] * scale, t * V[..., 1] * scale
        else:
            dx, dy = -t * V[..., 2] * scale, -t * V[..., 3] * scale
        acc = acc + _sample_clamped(d, xs + dx, ys + dy)
    return (acc / N).astype(np.float32)


def depth_blur_image(img, depth, p):
    d = img.astype(np.float64)
    D = depth.astype(np.float64)
    L = max(2, int(math.floor(p["layers"] + 0.5)))
    ch = p["channel"]
    z = LUM[0] * D[..., 0] + LUM[1] * D[..., 1] + LUM[2] * D[..., 2] if ch == "luminance" else D[..., _CH[ch]]
    fall = max(p["falloff"], 1e-6)
    pos = _clamp01((np.abs(z - p["focus"]) - p["dof"] / 2) / fall) * (L - 1)
    num = np.zeros(d.shape)
    den = np.zeros(d.shape[:2])
    for layer in range(L):
        k = 1 - np.abs(pos - layer)
        if not (k > 0).any():
            continue
        k = np.where(k > 0, k, 0.0)
        col = (d * k[..., None]).astype(np.float32)
        wt = k.astype(np.float32)[..., None]   # one channel: the page blurs four alike, each the same numbers
        size = (p["size"] * layer) / (L - 1)
        if p.get("filter") == "lens":
            lp = {"size": size, "shape": "disc", "blades": 6, "rotation": 0, "aspect": 1, "bloom": 0, "threshold": 1}
            num = num + defocus_image(col, lp)
            den = den + defocus_image(wt, lp)[..., 0]
        else:
            num = num + blur_image(col, size)
            den = den + blur_image(wt, size)[..., 0]
    ok = (den > 1e-6)[..., None]
    return np.where(ok, num / np.where(ok, den[..., None], 1), d).astype(np.float32)


def aperture_rows(size, shape, blades, rotation, aspect):
    """The page's ``apertureRows``: [(dy, l, r)], the aperture's span on each row of pixels."""
    r = size / 2
    rows = []
    if not r > 0:
        return rows
    R = int(math.ceil(r))
    verts = None
    if shape == "polygon":
        n = max(3, int(math.floor(blades + 0.5)))
        rot = (rotation * math.pi) / 180
        verts = []
        for k in range(n):
            a = rot + (2 * math.pi * k) / n - math.pi / 2
            verts.append((r * aspect * math.cos(a), r * math.sin(a)))
    for dy in range(-R, R + 1):
        if verts is None:
            if abs(dy) > r:
                continue
            hw = aspect * math.sqrt(r * r - dy * dy)
            rows.append((dy, -hw, hw))
            continue
        lo, hi = math.inf, -math.inf
        for k in range(len(verts)):
            p, q = verts[k], verts[(k + 1) % len(verts)]
            if (p[1] <= dy) != (q[1] <= dy):
                x = p[0] + ((dy - p[1]) * (q[0] - p[0])) / (q[1] - p[1])
                lo = min(lo, x)
                hi = max(hi, x)
        if hi > lo:
            rows.append((dy, lo, hi))
    return rows


def _row_span(l, r):
    a, b = int(math.floor(l + 0.5)), int(math.floor(r + 0.5))
    if a == b:
        return a, b, r - l, 0.0
    return a, b, a + 0.5 - l, r - (b - 0.5)


def defocus_image(img, p):
    """The page's ``defocusImage``: the mean through the aperture, highlights bloomed first."""
    rows = [(dy,) + _row_span(l, r) for dy, l, r in aperture_rows(p["size"], p["shape"], p["blades"], p["rotation"], p["aspect"])]
    if len(rows) <= 1 and (not rows or rows[0][1] == rows[0][2]):
        return img
    h, w, C = img.shape
    s = img.astype(np.float64)
    reach = 1
    for _, a, b, _, _ in rows:
        reach = max(reach, abs(a) + 1, abs(b) + 1)
    total = 0.0
    for _, a, b, wa, wb in rows:
        if a == b:
            total += wa
            continue
        if b - 1 >= a + 1:
            total += b - 1 - (a + 1) + 1
        total += wa
        total += wb
    Q = np.concatenate([np.repeat(s[:, :1], reach, axis=1), s, np.repeat(s[:, -1:], reach, axis=1)], axis=1)
    bloom, thr = p.get("bloom") or 0, p["threshold"]
    if bloom > 0 and C >= 3:
        L = LUM[0] * Q[..., 0] + LUM[1] * Q[..., 1] + LUM[2] * Q[..., 2]
        m = np.where(L > thr, 1 + bloom * (L - thr), 1.0)
        Q = Q.copy()
        for c in range(3):
            Q[..., c] = Q[..., c] * m
    P = np.concatenate([np.zeros((h, 1, C)), np.cumsum(Q, axis=1)], axis=1)
    # Rows repeated at the top and bottom too, so each kernel row is a slice (a view), not a copy.
    ry = max(abs(k[0]) for k in rows)
    yy = np.clip(np.arange(-ry, h + ry), 0, h - 1)
    Q, P = Q[yy], P[yy]
    acc = np.zeros((h, w, C))
    for dy, a, b, wa, wb in rows:
        Qr, Pr = Q[ry + dy:ry + dy + h], P[ry + dy:ry + dy + h]
        o = reach
        if a == b:
            acc += wa * Qr[:, o + a:o + a + w]
            continue
        if b - 1 >= a + 1:
            acc += Pr[:, o + b:o + b + w] - Pr[:, o + a + 1:o + a + 1 + w]
        acc += wa * Qr[:, o + a:o + a + w]
        acc += wb * Qr[:, o + b:o + b + w]
    return (acc / total).astype(np.float32)


_ZD_INSIDE = 0.25


def _zd_coc_of(base, v, e, size):
    """The page's ``zdCocOf`` on arrays: one pixel's signed blur from its depth and an edge e of the focus slice."""
    if base == "depth":
        return np.where(v > 0, size * (1 - e / np.where(v > 0, v, 1.0)), size)
    if base == "far = 0":
        if e > 1e-12:
            return size * (1 - v / e)
        return np.where(v > 1e-12, -np.inf, 0.0)
    return size * (v - e)


def z_defocus_coc(z, p):
    """The page's ``zDefocusCoc``: signed circles of confusion (+ behind, - in front, clamped) and the sharp slice."""
    m = p["math"] if p["math"] in ZD_MATHS else "depth"
    neg = "-" in m
    base = m.replace("-", "", 1)
    size, mx = p["size"], max(0.0, p["maximum"])
    v = -z.astype(np.float64) if neg else z.astype(np.float64)
    C = -p["focus"] if neg else p["focus"]
    half = max(0.0, p["dof"]) / 2
    lo, hi = C - half, C + half
    with np.errstate(divide="ignore", invalid="ignore", over="ignore"):
        if base == "direct":
            c = v * size
            sharp = np.abs(c) < 0.5
        else:
            sharp = (v >= lo) & (v <= hi)
            e = np.where(v < lo, lo, hi)
            if base == "far = 0":
                c_lo, c_hi = _zd_coc_of(base, v, lo, size), _zd_coc_of(base, v, hi, size)
                c = np.where(v < lo, c_lo, c_hi)
            else:
                c = _zd_coc_of(base, v, e, size)
            c = np.where(sharp, 0.0, c)
            if p["blur_inside"] == "on":
                pl = _ZD_INSIDE * _zd_coc_of(base, v, C, size)
                c = np.where(np.abs(pl) > np.abs(c), pl, c)
        c = np.where(c == c, c, 0.0)
    return np.clip(c, -mx, mx), sharp


def z_layer_sizes(p):
    """The page's ``zLayerSizes``: blur sizes 0 .. maximum on each side of the focus plane."""
    mx = max(0.0, p["maximum"])
    auto = p["auto_layers"] != "off"
    if auto:
        L = max(2, min(12, int(math.ceil(mx / 4))))
    else:
        L = max(1, min(32, int(math.floor(p["layers"] + 0.5))))
    curve = 1 if auto else p["layer_curve"]
    e = 1 + curve if curve >= 0 else 1 / (1 - curve)
    return [mx * math.pow(k / L, e) for k in range(L + 1)]


def z_aperture_rows(D, p):
    """The page's ``zApertureRows``: [(dy, l, r)] for a blur of diameter D, rows running down."""
    a = p["aspect"] if p["aspect"] > 0 else 1
    ax = a if a < 1 else 1.0
    ay = 1 / a if a > 1 else 1.0
    r = D / 2
    rows = []
    if not r > 0:
        return rows
    if p["filter"] != "bladed":
        rx, ry = r * ax, r * ay
        R = int(math.ceil(ry))
        for dy in range(-R, R + 1):
            if abs(dy) > ry:
                continue
            q = dy / ry
            hw = rx * math.sqrt(max(0.0, 1 - q * q))
            rows.append((dy, -hw, hw))
        return rows
    n = max(3, int(math.floor(p["blades"] + 0.5)))
    rot = (p["rotation"] * math.pi) / 180
    rd, M = p["roundness"], 6
    cx = [r * math.cos(rot + (2 * math.pi * k) / n + math.pi / 2) for k in range(n)]
    cy = [r * math.sin(rot + (2 * math.pi * k) / n + math.pi / 2) for k in range(n)]
    pts, ymax = [], 0.0
    for k in range(n):
        k1 = (k + 1) % n
        for j in range(M):
            t = j / M
            x = cx[k] + (cx[k1] - cx[k]) * t
            y = cy[k] + (cy[k1] - cy[k]) * t
            rp = math.sqrt(x * x + y * y)
            s = (rp + rd * (r - rp)) / rp if rp > 1e-12 else 1
            px, py = x * s * ax, -(y * s * ay)
            pts.append((px, py))
            ymax = max(ymax, abs(py))
    R = int(math.ceil(ymax))
    for dy in range(-R, R + 1):
        lo, hi = math.inf, -math.inf
        for k in range(len(pts)):
            P, Q = pts[k], pts[(k + 1) % len(pts)]
            if (P[1] <= dy) != (Q[1] <= dy):
                x = P[0] + ((dy - P[1]) * (Q[0] - P[0])) / (Q[1] - P[1])
                lo = min(lo, x)
                hi = max(hi, x)
        if hi > lo:
            rows.append((dy, lo, hi))
    return rows


def _zd_sum(s, rows):
    """The page's ``zdSum``: the sum over the aperture's rows around each pixel (edge repeated) and their area."""
    spans = [(dy,) + _row_span(l, r) for dy, l, r in rows]
    if not spans:
        return s.copy(), 1.0
    h, w, C = s.shape
    reach = 1
    for _, a, b, _, _ in spans:
        reach = max(reach, abs(a) + 1, abs(b) + 1)
    total = 0.0
    for _, a, b, wa, wb in spans:
        if a == b:
            total += wa
            continue
        if b - 1 >= a + 1:
            total += b - 1 - (a + 1) + 1
        total += wa
        total += wb
    Q = np.concatenate([np.repeat(s[:, :1], reach, axis=1), s, np.repeat(s[:, -1:], reach, axis=1)], axis=1)
    P = np.concatenate([np.zeros((h, 1, C)), np.cumsum(Q, axis=1)], axis=1)
    ry = max(abs(k[0]) for k in spans)
    yy = np.clip(np.arange(-ry, h + ry), 0, h - 1)
    Q, P = Q[yy], P[yy]
    acc = np.zeros((h, w, C))
    o = reach
    for dy, a, b, wa, wb in spans:
        Qr, Pr = Q[ry + dy:ry + dy + h], P[ry + dy:ry + dy + h]
        if a == b:
            acc += wa * Qr[:, o + a:o + a + w]
            continue
        if b - 1 >= a + 1:
            acc += Pr[:, o + b:o + b + w] - Pr[:, o + a + 1:o + a + 1 + w]
        acc += wa * Qr[:, o + a:o + a + w]
        acc += wb * Qr[:, o + b:o + b + w]
    return acc, total


def _zd_gauss(s, sigma):
    out = s.astype(np.float64)
    if not sigma > 0:
        return out.copy()
    for b in boxes_for_gauss(sigma):
        r = (b - 1) // 2
        out = _box_axis(out, r, 1)
        out = _box_axis(out, r, 0)
    return out


def _zd_conv(s, D, p):
    """The page's ``zdConv``: the stack's mean through the aperture of a blur of diameter D."""
    if p["filter"] == "bladed":
        So, To = _zd_sum(s, z_aperture_rows(D, p))
        b = float(np.clip(p["inner_brightness"], 0, 1))
        num, den = So, To
        if b < 1:
            Si, Ti = _zd_sum(s, z_aperture_rows(D * float(np.clip(p["inner_size"], 0, 1)), p))
            num = num - (1 - b) * Si
            den = den - (1 - b) * Ti
        if p["catadioptric"] == "on":
            sh = float(np.clip(p["catadioptric_size"], 0, 1))
            if b < 1:
                sh = min(sh, float(np.clip(p["inner_size"], 0, 1)))
            Sh, Th = _zd_sum(s, z_aperture_rows(D * sh, p))
            num = num - b * Sh
            den = den - b * Th
        if den > 1e-9 * To:
            return num / den
        return So / To
    fs = float(np.clip(p["filter_shape"], 0, 1))
    if fs <= 0:
        return _zd_gauss(s, (D / 2) / 2)
    So, To = _zd_sum(s, z_aperture_rows(D, p))
    if fs >= 1:
        return So / To
    return (So / To) * fs + _zd_gauss(s, (D / 2) / 2) * (1 - fs)


def _zd_setup(img, sharp, front, lev, p):
    d = img.astype(np.float64)
    h, w = d.shape[:2]
    v = 0.25 + 0.75 * lev
    r = np.where(sharp, 0.0, np.where(front, v, 0.0))
    g = np.where(sharp, 1.0, 0.0)
    b = np.where(sharp, 0.0, np.where(front, 0.0, v))
    if p["show_image"] != "off":
        base = LUM[0] * d[..., 0] + LUM[1] * d[..., 1] + LUM[2] * d[..., 2]
        r, g, b = 0.35 * base + 0.65 * r, 0.35 * base + 0.65 * g, 0.35 * base + 0.65 * b
    return np.stack([r, g, b, np.ones((h, w))], axis=-1).astype(np.float32)


def z_defocus_image(img, z, p):
    """The page's ``zDefocusImage``: layers of blur sizes from the back to the front, or a setup picture."""
    d = img.astype(np.float64)
    h, w = d.shape[:2]
    out0 = p.get("output") or "result"
    if out0 == "filter shape setup":
        s = np.zeros((h, w, 1))
        s[h // 2, w // 2, 0] = 1
        k = _zd_conv(s, max(0.0, p["maximum"]), p)[..., 0]
        mx = max(0.0, float(k.max()))
        v = k / mx if mx > 0 else np.zeros_like(k)
        return np.stack([v, v, v, np.ones((h, w))], axis=-1).astype(np.float32)
    coc, sharp = z_defocus_coc(z.reshape(h, w), p)
    mx = max(0.0, p["maximum"])
    sizes = z_layer_sizes(p)
    L = len(sizes) - 1
    S = np.array(sizes, dtype=np.float64)
    ac = np.abs(coc)
    K = np.zeros((h, w), dtype=np.int64)
    for j in range(1, L):
        K = np.where(S[j] <= ac, j, K)
    span = S[K + 1] - S[K]
    T = np.clip(np.where(span > 0, (ac - S[K]) / np.where(span > 0, span, 1.0), 0.0), 0, 1)
    if out0 == "focal plane setup":
        lev = np.minimum(1.0, ac / mx) if mx > 0 else np.ones((h, w))
        return _zd_setup(img, sharp, coc < 0, lev, p)
    if out0 == "layer setup":
        q = K + (T >= 0.5)
        lev = S[q] / mx if mx > 0 else np.ones((h, w))
        return _zd_setup(img, q == 0, coc < 0, lev, p)
    if not mx > 0:
        return img
    col = d.copy()
    gam = p["gamma"] == "on"
    if p["bloom"] == "on":
        thr, gain = p["bloom_threshold"], p["bloom_gain"]
        Lm = LUM[0] * col[..., 0] + LUM[1] * col[..., 1] + LUM[2] * col[..., 2]
        m = np.where((Lm > thr) & (Lm > 0), (thr + (Lm - thr) * gain) / np.where(Lm > 0, Lm, 1.0), 1.0)
        for c in range(3):
            col[..., c] = col[..., c] * m
    if gam:
        for c in range(3):
            x = col[..., c]
            col[..., c] = np.where(x > 0, np.power(np.where(x > 0, x, 1.0), 2.2), x)
    order = [(1, k) for k in range(L, 0, -1)] + [(0, 0)] + [(-1, k) for k in range(1, L + 1)]
    acc = np.zeros((h, w, 4))
    A = np.zeros((h, w))
    fill = p["fill_foreground"] != "off"
    filled = False
    for side, k in order:
        wt = np.where(K == k, 1 - T, np.where(K + 1 == k, T, 0.0))
        if k > 0:
            wt = np.where((coc > 0) if side > 0 else (coc < 0), wt, 0.0)
        if not (wt > 0).any():
            continue
        wt = np.where(wt > 0, wt, 0.0)
        st = np.concatenate([col * wt[..., None], wt[..., None]], axis=-1)
        if side < 0 and fill and not filled:
            filled = True
            g = _zd_gauss(np.concatenate([acc, A[..., None]], axis=-1), max(1.0, mx / 2))
            den = g[..., 4]
            ok = den > 1e-6
            F = g[..., :4] / np.where(ok, den, 1.0)[..., None]
            acc = np.where(ok[..., None], acc + F * (1 - A)[..., None], acc)
            A = np.where(ok, 1.0, A)
        bl = _zd_conv(st, sizes[k], p) if k > 0 else st
        W = bl[..., 4]
        acc = bl[..., :4] + acc * (1 - W)[..., None]
        A = W + A * (1 - W)
    ok = A > 1e-6
    res = acc / np.where(ok, A, 1.0)[..., None]
    if gam:
        for c in range(3):
            x = res[..., c]
            res[..., c] = np.where(x > 0, np.power(np.where(x > 0, x, 1.0), 1 / 2.2), x)
    ch = p.get("channels") or "rgba"
    if ch == "alpha":
        res[..., :3] = d[..., :3]
    elif ch == "rgb":
        res[..., 3] = d[..., 3]
    return np.where(ok[..., None], res, d).astype(np.float32)


def z_defocus_upgrade(n):
    """The page's ``zDefocusUpgrade``: an older ZDefocus's settings as today's (fields to set, fields to drop)."""
    def num(v, d):
        return v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else d
    size = num(n.get("size"), 20)
    fall = max(num(n.get("falloff"), 0.3), 1e-6)
    bl = num(n.get("bloom"), 0)
    up = {
        "math": "far = 1", "size": _round_half_up((size / fall) * 1e4) / 1e4, "maximum": size,
        "auto_layers": "off", "layers": max(1, int(math.floor(num(n.get("layers"), 6) + 0.5)) - 1), "layer_curve": 0,
        "filter": "bladed" if n.get("shape") == "polygon" else "disc", "filter_shape": 1, "roundness": 0, "inner_brightness": 1,
        "blur_inside": "off", "bloom": "on" if bl > 0 else "off", "bloom_threshold": num(n.get("threshold"), 1), "bloom_gain": 1 + bl,
    }
    if isinstance(n.get("tracks"), dict):
        tr = dict(n["tracks"])
        if tr.get("size"):
            tr["maximum"] = tr.pop("size")
        if tr.get("threshold"):
            tr["bloom_threshold"] = tr.pop("threshold")
        tr.pop("bloom", None)
        tr.pop("falloff", None)
        up["tracks"] = tr
    return up, ["falloff", "shape", "threshold"]


def _round_half_up(v):
    return math.floor(v + 0.5)


def _smooth(e0, e1, x):
    if not e1 > e0:
        return np.where(x < e0, 0.0, 1.0)
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def _cc_luma(r, g, b):
    l = LUM[0] * r + LUM[1] * g + LUM[2] * b
    return np.where(l > 0, np.power(np.where(l > 0, l, 1.0), 1 / 2.2), 0.0)


def _hue_sat(r, g, b):
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    c = mx - mn
    sc = np.where(c > 0, c, 1.0)
    h = np.where(mx == r, 60 * ((g - b) / sc), np.where(mx == g, 60 * ((b - r) / sc + 2), 60 * ((r - g) / sc + 4)))
    h = np.where(h < 0, h + 360, h)
    h = np.where(c > 0, h, 0.0)
    return h, np.where(mx > 0, c / np.where(mx > 0, mx, 1.0), 0.0)


def _hue_turn(deg):
    th = (deg * math.pi) / 180
    co, si = np.cos(th), np.sin(th)
    return co + (1 - co) / 3, (1 - co) / 3 - si / math.sqrt(3), (1 - co) / 3 + si / math.sqrt(3)


def _tint_of(deg, amount):
    a = (deg * math.pi) / 180
    v = [math.cos(a), math.cos(a - (2 * math.pi) / 3), math.cos(a + (2 * math.pi) / 3)]
    l = LUM[0] * v[0] + LUM[1] * v[1] + LUM[2] * v[2]
    return [(amount / 100) * (x - l) for x in v]


def range_weights(Y, se, hs):
    ws = 1 - _smooth(0, se, Y)
    wh = _smooth(hs, 1, Y)
    wm = np.maximum(1 - ws - wh, 0)
    total = ws + wm + wh
    return ws / total, wm / total, wh / total


def color_correct_image(img, p):
    """The page's ``colorCorrectImage``: Color Finesse's primaries per luma range, two secondaries, a mix."""
    d = img.astype(np.float64)
    A = d[..., 3]
    ok = A > 0
    sa_ = np.where(ok, A, 1.0)
    r0, g0, b0 = d[..., 0] / sa_, d[..., 1] / sa_, d[..., 2] / sa_
    v = lambda R, n: p[f"{R}_{n}"]
    hue = [v(R, "hue") for R in CC_RANGES]
    sat = [v(R, "saturation") / 100 for R in CC_RANGES]
    bri = [v(R, "brightness") for R in CC_RANGES]
    con = [v(R, "contrast") / 100 for R in CC_RANGES]
    gain = [[v(R, "gain") * v(R, "gain" + _CC_CH[k]) for R in CC_RANGES] for k in (1, 2, 3)]
    gam = [[v(R, "gamma") * v(R, "gamma" + _CC_CH[k]) for R in CC_RANGES] for k in (1, 2, 3)]
    ped = [[v(R, "pedestal") + v(R, "pedestal" + _CC_CH[k]) for R in CC_RANGES] for k in (1, 2, 3)]
    tint = [_tint_of(v(R, "tint_hue"), v(R, "tint")) for R in CC_RANGES]
    cc, mix, view = p["contrast_centre"], p["mix"], p.get("view") or "result"
    ws, wm, wh = range_weights(_cc_luma(r0, g0, b0), p["shadow_end"], p["highlight_start"])
    r, g, b = r0, g0, b0
    t0, t1, t2 = _hue_turn(hue[0] + (ws * hue[1] + wm * hue[2] + wh * hue[3]))
    r, g, b = t0 * r + t1 * g + t2 * b, t2 * r + t0 * g + t1 * b, t1 * r + t2 * g + t0 * b
    s_ = sat[0] * (ws * sat[1] + wm * sat[2] + wh * sat[3])
    l = LUM[0] * r + LUM[1] * g + LUM[2] * b
    r, g, b = l + (r - l) * s_, l + (g - l) * s_, l + (b - l) * s_
    br = bri[0] + (ws * bri[1] + wm * bri[2] + wh * bri[3])
    r, g, b = r + br, g + br, b + br
    ct = con[0] * (ws * con[1] + wm * con[2] + wh * con[3])

    def pivot(x):
        return np.where(x > 0, cc * np.power(np.where(x > 0, x, cc) / cc, ct), x)
    c = [pivot(r), pivot(g), pivot(b)]
    for k in range(3):
        mul = 1 + (tint[0][k] + (wm * tint[2][k] + wh * tint[3][k]))
        c[k] = c[k] * mul + ws * tint[1][k] * 0.1
    for k in range(3):
        G, Ga, Pe = gain[k], gam[k], ped[k]
        gk = G[0] * (ws * G[1] + wm * G[2] + wh * G[3])
        ak = Ga[0] * (ws * Ga[1] + wm * Ga[2] + wh * Ga[3])
        pk = Pe[0] + (ws * Pe[1] + wm * Pe[2] + wh * Pe[3])
        x = c[k] * gk + pk
        c[k] = np.where(x > 0, np.power(np.where(x > 0, x, 1.0), 1 / ak), x)
    q = {"secA": np.zeros_like(r0), "secB": np.zeros_like(r0)}
    for X in CC_SECONDARIES:
        if p.get(f"{X}_on") != "on":
            continue
        key = p.get(f"{X}_color") or [0, 0, 0, 1]
        kh, ks = (float(t) for t in _hue_sat(np.float64(key[0]), np.float64(key[1]), np.float64(key[2])))
        kY = float(_cc_luma(np.float64(key[0]), np.float64(key[1]), np.float64(key[2])))
        ht, hsft, st, lt, soft = (p[f"{X}_{n}"] for n in ("hue_tol", "hue_soft", "sat_tol", "lum_tol", "soft"))
        ph, ps = _hue_sat(c[0], c[1], c[2])
        dh = np.abs(ph - kh)
        dh = np.where(dh > 180, 360 - dh, dh)
        m = (1 - _smooth(ht, ht + hsft, dh)) * (1 - _smooth(st, st + soft, np.abs(ps - ks))) \
            * (1 - _smooth(lt, lt + soft, np.abs(_cc_luma(c[0], c[1], c[2]) - kY)))
        q[X] = m
        u0, u1, u2 = (float(t) for t in _hue_turn(np.float64(p[f"{X}_hue"])))
        xr, xg, xb = u0 * c[0] + u1 * c[1] + u2 * c[2], u2 * c[0] + u0 * c[1] + u1 * c[2], u1 * c[0] + u2 * c[1] + u0 * c[2]
        ll = LUM[0] * xr + LUM[1] * xg + LUM[2] * xb
        xs, xb_ = p[f"{X}_saturation"] / 100, p[f"{X}_brightness"]
        xr, xg, xb = ll + (xr - ll) * xs + xb_, ll + (xg - ll) * xs + xb_, ll + (xb - ll) * xs + xb_
        on = m > 0
        c = [np.where(on, c[0] + (xr - c[0]) * m, c[0]), np.where(on, c[1] + (xg - c[1]) * m, c[1]), np.where(on, c[2] + (xb - c[2]) * m, c[2])]
    if view != "result":
        m = {"shadows": ws, "midtones": wm, "highlights": wh, "secondary A": q["secA"]}.get(view, q["secB"])
        out = np.stack([m, m, m, np.ones_like(m)], axis=-1)
    else:
        out = np.stack([(r0 + (c[0] - r0) * mix) * A, (g0 + (c[1] - g0) * mix) * A, (b0 + (c[2] - b0) * mix) * A, A], axis=-1)
    return np.where(ok[..., None], out, d).astype(np.float32)


def _clip_matte(m, black, white):
    if not white > black:
        return np.where(m < black, 0.0, 1.0)
    return np.clip((m - black) / (white - black), 0, 1)


def _ramp_up(x, lo, soft):
    if soft > 0:
        return np.clip((x - lo) / soft, 0, 1)
    return np.where(x >= lo, 1.0, 0.0)


def _key_out(d, m, output, c=None):
    if output == "matte":
        return np.stack([m, m, m, np.ones_like(m)], axis=-1).astype(np.float32)
    a = d[..., 3]
    if c is not None:
        k = a if output == "despilled" else a * m
        return np.stack([c[0] * k, c[1] * k, c[2] * k, k], axis=-1).astype(np.float32)
    return np.stack([d[..., 0] * m, d[..., 1] * m, d[..., 2] * m, a * m], axis=-1).astype(np.float32)


def _straight(d):
    u = np.where(d[..., 3] > 0, d[..., 3], 1.0)
    return d[..., 0] / u, d[..., 1] / u, d[..., 2] / u


def luma_key_image(img, p):
    d = img.astype(np.float64)
    r, g, b = _straight(d)
    src = p["source"]
    Y = (np.maximum(np.maximum(r, g), b) if src == "max" else r if src == "red" else g if src == "green" else b if src == "blue"
         else LUM[0] * r + LUM[1] * g + LUM[2] * b)
    m = _ramp_up(Y, p["low"], p["low_soft"]) * (1 - _ramp_up(Y, p["high"], p["high_soft"]))
    m = _clip_matte(m, p["clip_black"], p["clip_white"])
    if p.get("invert") == "on":
        m = 1 - m
    return _key_out(d, m, p["output"])


def chroma_key_image(img, p):
    d = img.astype(np.float64)
    sc = p.get("screen") or [0, 1, 0, 1]
    k = 1 if sc[1] >= sc[0] and sc[1] >= sc[2] else 2 if sc[2] >= sc[0] else 0
    k1, k2 = (k + 1) % 3, (k + 2) % 3
    S = sc[k] - max(sc[k1], sc[k2])
    c = list(_straight(d))
    lim = (c[k1] + c[k2]) / 2 if p["despill_limit"] == "average" else np.maximum(c[k1], c[k2])
    diff = c[k] - np.maximum(c[k1], c[k2])
    t = np.clip((diff / S) * p["screen_gain"], 0, 1) if S > 0 else np.zeros_like(diff)
    m = _clip_matte(1 - t, p["clip_black"], p["clip_white"])
    sp = c[k] - lim
    c[k] = np.where(sp > 0, c[k] - sp * p["despill"], c[k])
    return _key_out(d, 1 - m if p.get("invert") == "on" else m, p["output"], c)


def _morph_rows(img, radii, shape, grow, chans):
    """Erode / dilate at each whole radius in ``radii`` (the extremes along the rows shared between them):
    the edge repeated, as the page's ``morph``."""
    h, w = img.shape[:2]
    pick = np.maximum if grow else np.minimum
    R = max(radii)
    s = img[..., chans]
    sp = np.concatenate([np.repeat(s[:, :1], R, axis=1), s, np.repeat(s[:, -1:], R, axis=1)], axis=1)
    H = [s]
    for k in range(1, R + 1):
        H.append(pick(H[k - 1], pick(sp[:, R - k:R - k + w], sp[:, R + k:R + k + w])))
    outs = []
    for r in radii:
        if r <= 0:
            outs.append(img)
            continue
        v = None
        for dy in range(-r, r + 1):
            hw = int(math.floor(math.sqrt(r * r - dy * dy) + 1e-9)) if shape == "disc" else r
            Hp = H[hw]
            if dy == 0:
                row = Hp
            elif dy < 0:
                row = np.concatenate([np.repeat(Hp[:1], -dy, axis=0), Hp[:h + dy]], axis=0) if -dy < h else np.repeat(Hp[:1], h, axis=0)
            else:
                row = np.concatenate([Hp[dy:], np.repeat(Hp[-1:], dy, axis=0)], axis=0) if dy < h else np.repeat(Hp[-1:], h, axis=0)
            v = row if v is None else pick(v, row, out=v if v is not row and v is not Hp else None)
        out = img.copy()
        out[..., chans] = v
        outs.append(out)
    return outs


def erode_image(img, p):
    size = p["size"]
    r = abs(size)
    lo = int(math.floor(r))
    fr = r - lo
    if r <= 0:
        return img
    chans = [3] if p["channels"] == "alpha" else [0, 1, 2, 3]
    grow = size > 0
    if fr <= 1e-9:
        return _morph_rows(img, [lo], p["shape"], grow, chans)[0]
    A, B = _morph_rows(img, [lo, lo + 1], p["shape"], grow, chans)
    a = A.astype(np.float64)
    return (a + (B.astype(np.float64) - a) * fr).astype(np.float32)


def laplacian_image(img, p):
    s = img.astype(np.float64)
    B = (blur_image(img, p["size"]) if p["size"] > 0 else img).astype(np.float64)
    h, w = img.shape[:2]
    if p["mode"] == "highpass":
        v = s[..., :3] - B[..., :3]
    else:
        xl, xr = np.clip(np.arange(w) - 1, 0, w - 1), np.clip(np.arange(w) + 1, 0, w - 1)
        yu, yd = np.clip(np.arange(h) - 1, 0, h - 1), np.clip(np.arange(h) + 1, 0, h - 1)
        b = B[..., :3]
        v = 4 * b - (b[:, xl] + b[:, xr] + b[yu] + b[yd])
    out = np.empty(s.shape)
    out[..., :3] = v * p["gain"] + p["offset"]
    out[..., 3] = s[..., 3]
    return out.astype(np.float32)


def _ch_of(d, ch):
    if ch == "luminance":
        return LUM[0] * d[..., 0] + LUM[1] * d[..., 1] + LUM[2] * d[..., 2]
    return d[..., _CH[ch]]


def _out_chans(out):
    return [0, 1, 2, 3] if out == "rgba" else [0, 1, 2] if out == "rgb" else [_CH[out]]


def _cm_op(op, A, B):
    if op == "union":
        return A + B - A * B
    if op == "plus":
        return A + B
    if op == "minus":
        return A - B
    if op == "from":
        return B - A
    if op in ("multiply", "in"):
        return A * B
    if op == "divide":
        return np.where(B != 0, A / np.where(B != 0, B, 1.0), 0.0)
    if op == "out":
        return A * (1 - B)
    if op == "stencil":
        return B * (1 - A)
    if op == "max":
        return np.maximum(A, B)
    if op == "min":
        return np.minimum(A, B)
    if op == "absminus":
        return np.abs(A - B)
    if op == "xor":
        return A + B - 2 * A * B
    return A


def channel_merge_image(b, a, p):
    bd = b.astype(np.float64)
    A = _ch_of(a.astype(np.float64), p["a_channel"]) if a is not None else np.zeros(bd.shape[:2])
    v = _cm_op(p["operation"], A, _ch_of(bd, p["b_channel"]))
    out = bd.copy()
    for c in _out_chans(p["output"]):
        out[..., c] = bd[..., c] + (v - bd[..., c]) * p["mix"]
    return out.astype(np.float32)


def channel_math_image(img, p):
    d = img.astype(np.float64)
    out = d.copy()
    v, op = p["value"], p["operation"]
    for c in _out_chans(p["channels"]):
        x = d[..., c]
        if op == "add":
            y = x + v
        elif op == "multiply":
            y = x * v
        elif op == "power":
            y = np.where(x > 0, np.power(np.where(x > 0, x, 1.0), v), x)
        elif op == "invert":
            y = v - x
        elif op == "clamp":
            y = np.where(x < 0, 0.0, np.where(x > v, v, x))
        elif op == "min":
            y = np.minimum(x, v)
        elif op == "max":
            y = np.maximum(x, v)
        elif op == "abs":
            y = np.abs(x)
        elif op == "threshold":
            y = np.where(x >= v, 1.0, 0.0)
        else:
            y = np.full_like(x, v)
        out[..., c] = x + (y - x) * p["mix"]
    return out.astype(np.float32)


def parse_shaper(s):
    parts = str(s or "lin:0:1").split(":")
    kind = "log2" if parts[0] == "log2" else "lin"
    try:
        lo, hi = float(parts[1]), float(parts[2])
    except (IndexError, ValueError):
        lo, hi = 0.0, 1.0
    return kind, lo, hi


def shaper_forward(shaper, x):
    kind, lo, hi = parse_shaper(shaper)
    x = np.asarray(x, dtype=np.float64)
    if kind == "log2":
        u = np.where(x > 0, (np.log2(np.where(x > 0, x, 1.0)) - lo) / (hi - lo), 0.0)
    else:
        u = (x - lo) / (hi - lo)
    return np.clip(u, 0, 1)


def shaper_inverse(shaper, u):
    kind, lo, hi = parse_shaper(shaper)
    u = np.asarray(u, dtype=np.float64)
    return np.power(2.0, lo + u * (hi - lo)) if kind == "log2" else lo + u * (hi - lo)


def apply_lut(rgb, lut):
    """The page's ``lutColor`` over [..., 3] straight colours: trilinear on the shaper's grid.
    ``lut`` = (size, shaper, float32 [size^3 * 3], blue fastest)."""
    N, shaper, L = lut
    if shaper == "matrix":   # a plain 3 x 3 and offset: exact
        m = [float(x) for x in np.asarray(L, dtype=np.float32)]
        r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
        return np.stack([m[0] * r + m[1] * g + m[2] * b + m[9], m[3] * r + m[4] * g + m[5] * b + m[10],
                         m[6] * r + m[7] * g + m[8] * b + m[11]], axis=-1)
    L = np.asarray(L, dtype=np.float64).reshape(N, N, N, 3)
    idx = []
    for c in range(3):
        u = shaper_forward(shaper, rgb[..., c]) * (N - 1)
        i = np.clip(np.floor(u), 0, N - 2).astype(np.int64)
        idx.append((i, u - i))
    (ri, rf), (gi, gf), (bi, bf) = idx
    out = np.empty(rgb.shape[:-1] + (3,))
    for c in range(3):
        def v(i, j, k):
            return L[i, j, k, c]
        b00 = v(ri, gi, bi) + (v(ri, gi, bi + 1) - v(ri, gi, bi)) * bf
        b01 = v(ri, gi + 1, bi) + (v(ri, gi + 1, bi + 1) - v(ri, gi + 1, bi)) * bf
        b10 = v(ri + 1, gi, bi) + (v(ri + 1, gi, bi + 1) - v(ri + 1, gi, bi)) * bf
        b11 = v(ri + 1, gi + 1, bi) + (v(ri + 1, gi + 1, bi + 1) - v(ri + 1, gi + 1, bi)) * bf
        g0 = b00 + (b01 - b00) * gf
        g1 = b10 + (b11 - b10) * gf
        out[..., c] = g0 + (g1 - g0) * rf
    return out


def ocio_image(img, fn, unpremult=True):
    """The page's ``ocioImage``: ``fn`` over the straight colours (``unpremult``) or the numbers as they are."""
    d = img.astype(np.float64)
    a = d[..., 3]
    out = d.copy()
    if unpremult:
        ok = a > 0
        u = np.where(ok, a, 1.0)[..., None]
        c = np.asarray(fn(d[..., :3] / u), dtype=np.float64)
        out[..., :3] = np.where(ok[..., None], c * u, d[..., :3])
    else:
        out[..., :3] = np.asarray(fn(d[..., :3]), dtype=np.float64)
    return out.astype(np.float32)


def ocio_spec(t, p):
    if t == "ocio_display":
        return {"src": p.get("in_space") or "", "display": p.get("display") or "*", "view": p.get("view") or "*"}
    return {"src": p.get("in_space") or "", "dst": p.get("out_space") or ""}


# ── light: Glow and LensFlare (js/imageViewer_compLight.js) ─────────────────────

_M32 = 0xFFFFFFFF


def _round_js(x):
    return int(math.floor(float(x) + 0.5))


def mulberry32(seed):
    """A seeded generator of numbers in [0, 1): the page's ``mulberry32``, number for number."""
    state = [int(seed) & _M32]

    def imul(x, y):
        return (x * y) & _M32

    def nxt():
        a = (state[0] + 0x6D2B79F5) & _M32
        state[0] = a
        t = imul(a ^ (a >> 15), 1 | a)
        t = ((t + imul(t ^ (t >> 7), 61 | t)) & _M32) ^ t
        return ((t ^ (t >> 14)) & _M32) / 4294967296
    return nxt


def glow_image(img, p):
    s = img.astype(np.float64)
    tint = p.get("tint") or [1, 1, 1, 1]
    if p.get("source") == "max":
        L = np.maximum(np.maximum(s[..., 0], s[..., 1]), s[..., 2])
    else:
        L = LUM[0] * s[..., 0] + LUM[1] * s[..., 1] + LUM[2] * s[..., 2]
    soft, th = float(p["softness"]), float(p["threshold"])
    k = np.clip((L - th) / soft, 0, 1) if soft > 0 else np.where(L > th, 1.0, 0.0)
    hi = np.zeros(img.shape[:2] + (3,), np.float32)   # the page's alpha is 0 here: only rgb is blurred
    for c in range(3):
        hi[..., c] = s[..., c] * k * tint[c]
    steps = max(1, _round_js(p["steps"]))
    acc = np.zeros(hi.shape, np.float64)
    size = float(p["size"])
    for _ in range(steps):
        acc += blur_image(hi, size)
        size = size / 2
    g = float(p["intensity"]) / steps
    rgb = acc * g
    out = np.empty(img.shape, np.float32)
    if p.get("effect_only") == "on":
        out[..., :3] = rgb
        out[..., 3] = np.clip(LUM[0] * rgb[..., 0] + LUM[1] * rgb[..., 1] + LUM[2] * rgb[..., 2], 0, 1)
    else:
        out[..., :3] = s[..., :3] + rgb
        out[..., 3] = img[..., 3]
    return out


def flare_ghosts(p):
    rnd = mulberry32(_round_js(p["seed"]) * 7919 + 17)
    tint = p.get("color") or [1, 1, 1, 1]
    out = []
    for _ in range(_round_js(p["ghost_count"])):
        t = (rnd() * 1.6 - 0.3) * p["ghost_spread"]
        r = 0.3 + rnd() * 1.4
        c = [tint[0] * (0.5 + 0.5 * rnd()), tint[1] * (0.5 + 0.5 * rnd()), tint[2] * (0.5 + 0.5 * rnd())]
        k = 0.3 + 0.7 * rnd()
        out.append({"t": t, "r": r, "c": c, "k": k})
    return out


def dirt_spots(p):
    rnd = mulberry32(_round_js(p["seed"]) * 104729 + 3)
    out = []
    for _ in range(_round_js(p["dirt_spots"])):
        x = rnd()
        y = rnd()
        r = 0.002 + rnd() * 0.018
        k = 0.2 + 0.8 * rnd()
        out.append({"x": x, "y": y, "r": r, "k": k})
    return out


def _poly_edge(n, rot, a):
    seg = (2 * math.pi) / n
    x = np.fmod(a - rot + math.pi / 2, seg)
    x = np.where(x < 0, x + seg, x)
    return math.cos(math.pi / n) / np.cos(x - math.pi / n)


def flare_light_at(p, src, w, h, scale, light3d):
    """PhysicalFlare's light in pixels of its picture, or None (the page's flareLightAt)."""
    if p.get("light") == "brightest":
        return FL.brightest_point(src, p["threshold"]) if src is not None else None
    if p.get("light") == "3D light":
        L = light3d() if light3d else None
        if not L:
            return None
        x, y, d = G3.project(L["cam"], L["world"][3], L["world"][7], L["world"][11])
        return [x, y] if d > 0 else None
    pos = p.get("position") or [w / scale / 3, h / scale / 3]
    return [pos[0] * scale, pos[1] * scale]


def flare_image(src, dirt, p, W, H, scale):
    D = math.hypot(W, H) * p["size"]
    pos = p.get("position") or [W / scale / 2, H / scale / 2]
    lx, ly = pos[0] * scale, pos[1] * scale
    gd = p.get("ghost_dir")
    cx, cy = (gd[0] * scale, gd[1] * scale) if gd else (W / 2, H / 2)
    tint = p.get("color") or [1, 1, 1, 1]
    I = p["intensity"]
    X = np.arange(W, dtype=np.float64)[None, :] + 0.5
    Y = np.arange(H, dtype=np.float64)[:, None] + 0.5
    dx = np.broadcast_to(X - lx, (H, W))
    dy = np.broadcast_to(Y - ly, (H, W))
    r2 = dx * dx + dy * dy
    r = np.sqrt(r2)
    core = np.zeros((H, W), np.float64)
    if p["glow_amount"] > 0:
        Rg = p["glow_size"] * D
        Rg2 = Rg * Rg
        g = Rg2 / (Rg2 + r2)
        core = core + p["glow_amount"] * g * g
    if p["streak_amount"] > 0:
        nS = _round_js(p["streak_count"])
        Ls = p["streak_length"] * D
        Ws = max(1e-3, p["streak_width"] * scale)
        for i in range(nS):
            a = ((p["streak_angle"] + (360 * i) / max(1, nS)) * math.pi) / 180
            ux, uy = math.cos(a), math.sin(a)
            along = dx * ux + dy * uy
            perp = (-dx * uy + dy * ux) / Ws
            fo = 1 - along / Ls if Ls != 0 else np.zeros_like(along)
            add = p["streak_amount"] * np.exp(-(perp * perp)) * fo * fo
            core = core + np.where((along > 0) & (along < Ls), add, 0.0)
    c = [core * tint[0], core * tint[1], core * tint[2]]
    if p["halo_amount"] > 0:
        Rh = p["halo_radius"] * D
        Wh = max(1e-3, p["halo_width"] * D)
        for k in range(3):
            e = (r - Rh * (1 + (k - 1) * 0.03)) / Wh
            c[k] = c[k] + p["halo_amount"] * tint[k] * np.exp(-(e * e))
    if p["ghost_amount"] > 0:
        poly = p.get("ghost_shape") == "polygon"
        nB = max(3, _round_js(p["blades"]))
        rot = (p["ghost_rotation"] * math.pi) / 180
        soft = min(1.0, max(0.0, float(p["ghost_softness"])))
        for g in flare_ghosts(p):
            gx = lx + g["t"] * 2 * (cx - lx)
            gy = ly + g["t"] * 2 * (cy - ly)
            R = max(1e-3, g["r"] * p["ghost_size"] * D)
            x0, x1 = max(0, int(math.floor(gx - 1.5 * R)) - 1), min(W, int(math.ceil(gx + 1.5 * R)) + 1)
            y0, y1 = max(0, int(math.floor(gy - 1.5 * R)) - 1), min(H, int(math.ceil(gy + 1.5 * R)) + 1)
            if x0 >= x1 or y0 >= y1:
                continue
            qx = np.broadcast_to(X[:, x0:x1] - gx, (y1 - y0, x1 - x0))
            qy = np.broadcast_to(Y[y0:y1, :] - gy, (y1 - y0, x1 - x0))
            rho = np.sqrt(qx * qx + qy * qy) / R
            inside = rho < 1.5
            if poly:
                rho = np.where(inside, rho / _poly_edge(nB, rot, np.arctan2(qy, qx)), rho)
            cover = (1 - _smooth(1 - soft, 1, rho)) * (0.7 + 0.3 * np.where(rho < 1, rho, 1.0))
            w = np.where(inside & (cover > 0), p["ghost_amount"] * g["k"] * cover, 0.0)
            for k in range(3):
                c[k][y0:y1, x0:x1] = c[k][y0:y1, x0:x1] + w * g["c"][k]
    if p["dirt_amount"] > 0:
        if dirt is not None:
            d = dirt.astype(np.float64)
            dm = LUM[0] * d[..., 0] + LUM[1] * d[..., 1] + LUM[2] * d[..., 2]
        else:
            dm = np.zeros((H, W), np.float64)
            diag = math.hypot(W, H)
            for sp in dirt_spots(p):
                sx, sy, rr = sp["x"] * W, sp["y"] * H, sp["r"] * diag
                x0, x1 = max(0, int(math.floor(sx - rr))), min(W - 1, int(math.ceil(sx + rr)))
                y0, y1 = max(0, int(math.floor(sy - rr))), min(H - 1, int(math.ceil(sy + rr)))
                if x0 > x1 or y0 > y1:
                    continue
                e = np.hypot(X[:, x0:x1 + 1] - sx, Y[y0:y1 + 1, :] - sy) / rr
                dm[y0:y1 + 1, x0:x1 + 1] += sp["k"] * (1 - _smooth(0.3, 1, e))
        Rd = p["dirt_reach"] * D
        Rd2 = Rd * Rd
        lit = p["dirt_amount"] * dm * (Rd2 / (Rd2 + r2))
        for k in range(3):
            c[k] = c[k] + lit * tint[k]
    out = np.empty((H, W, 4), np.float32)
    f = [c[0] * I, c[1] * I, c[2] * I]
    if src is not None:
        s = src.astype(np.float64)
        for k in range(3):
            out[..., k] = s[..., k] + f[k]
        out[..., 3] = src[..., 3]
    else:
        for k in range(3):
            out[..., k] = f[k]
        out[..., 3] = np.clip(LUM[0] * f[0] + LUM[1] * f[1] + LUM[2] * f[2], 0, 1)
    return out


def mix_images(a, b, t):
    x = a.astype(np.float64)
    return (x + (b.astype(np.float64) - x) * t).astype(np.float32)


def retime_frame(node, f):
    start = node.get("start") or 0
    speed = node.get("speed")
    speed = 1 if speed is None else speed
    return start + (f - start) * speed + (node.get("offset") or 0)


# ── channels (js/imageViewer_compChannels.js) ──────────────────────────────
# Beside its rgba a picture carries named extra channels ("mask.a", "depth.z": "<layer>.<channel>"), each an
# [H, W] float32; render_node keeps them per node and frame. The page's rules, name for name.

RGBA = ["r", "g", "b", "a"]
_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def is_channel(s):
    if s in _CH:
        return True
    if not isinstance(s, str) or "." not in s:
        return False
    i = s.index(".")
    return i > 0 and bool(_NAME.match(s[:i])) and bool(_NAME.match(s[i + 1:])) and s[:i] != "rgba"


def is_layer(s):
    return s == "rgba" or (isinstance(s, str) and bool(_NAME.match(s)) and s not in _CH and s != "rgb")


def layer_of(name):
    return "rgba" if name in _CH else name[:name.index(".")]


# Layers known before anything is written into them (the page's LAYER_DEFAULTS); a comp's own ``layers`` first.
LAYER_DEFAULTS = {"depth": ["z"], "motion": ["u", "v"], "forward": ["u", "v"], "backward": ["u", "v"]}
MAX_LAYER_CHANNELS = 4


def clean_layer_channels(lst):
    if not isinstance(lst, list):
        return None
    out = []
    for c in lst:
        if isinstance(c, str) and _NAME.match(c) and c not in out:
            out.append(c)
    return out if 0 < len(out) <= MAX_LAYER_CHANNELS else None


def clean_layers(raw):
    out = {}
    if not isinstance(raw, dict):
        return out
    for k, v in raw.items():
        ch = clean_layer_channels(v)
        if k not in ("rgba", "none") and is_layer(k) and ch:
            out[k] = ch
    return out


def layer_defs(comp):
    d = dict(LAYER_DEFAULTS)
    d.update(clean_layers((comp or {}).get("layers")))
    return d


def layer_channels(layer, defs=None):
    if layer == "rgba":
        return list(RGBA)
    own = (defs or {}).get(layer)
    return [f"{layer}.{c}" for c in (own if isinstance(own, list) and own else RGBA)]


_LETTER = {"red": 0, "green": 1, "blue": 2, "alpha": 3}


def source_slot(channel, k):
    s = channel[channel.index(".") + 1:] if "." in channel else channel
    if s in _CH:
        return _CH[s]
    if s in _LETTER:
        return _LETTER[s]
    return min(k, 3)


def is_target(t):
    return is_channel(t) or is_layer(t)


def parse_channels(text):
    out = []
    for t in re.split(r"[\s,;]+", str(text or "")):
        if t and (is_channel(t) or is_layer(t) or t == "rgb") and t not in out:
            out.append(t)
    return out


def expand_channels(tokens, have, create=False, defs=None):
    out = []

    def put(c):
        if c not in out:
            out.append(c)
    for t in tokens:
        if t == "rgba":
            for c in RGBA:
                put(c)
        elif t == "rgb":
            for c in "rgb":
                put(c)
        elif is_channel(t):
            put(t)
        elif is_layer(t):
            mine = [n for n in have if layer_of(n) == t]
            for c in (mine if mine or not create else layer_channels(t, defs)):
                put(c)
    return out


def channel_of(img, ex, name):
    if name in _CH:
        return img[..., _CH[name]].copy()
    return (ex or {}).get(name)


class _State:
    def __init__(self, img, ex):
        self.img, self.own, self.ex = img, False, dict(ex or {})

    def put(self, name, v):
        h, w = self.img.shape[:2]
        if name in _CH:
            if not self.own:
                self.img = self.img.copy()
                self.own = True
            self.img[..., _CH[name]] = v
        else:
            a = np.empty((h, w), np.float32)
            a[...] = v
            self.ex[name] = a


def add_channels(img, ex, tokens, value, defs=None):
    s = _State(img, ex)
    for c in expand_channels(tokens, list(s.ex), True, defs):
        if c not in _CH and c not in s.ex:
            s.put(c, value)
    return s.img, s.ex


def remove_channels(img, ex, tokens, keep):
    s = _State(img, ex)
    named = expand_channels(tokens, list(s.ex), False)
    gone = [c for c in RGBA + list(s.ex) if c not in named] if keep else named
    for c in gone:
        if c in _CH:
            s.put(c, 0)
        else:
            s.ex.pop(c, None)
    return s.img, s.ex


SHUFFLE_NONE = "none"


def shuffle_route(n):
    """Shuffle's routing {output channel: "B:<ch>" | "A:<ch>" | "0" | "1"} (the page's ``shuffleRoute``); an
    older node's ``out`` and r g b a picks read as the same routing."""
    r = (n or {}).get("route")
    if isinstance(r, dict):
        return {k: v for k, v in r.items() if is_channel(k) and is_source(v)}
    lay = n.get("out") if n and is_layer(n.get("out")) else "rgba"
    out = {}
    for k, dst in zip(RGBA, layer_channels(lay)):
        p = (n or {}).get(k) or k
        if p == "-":
            continue
        out[dst] = p if p in ("0", "1") else "B:" + p
    return out


def is_source(v):
    return v in ("0", "1") or (isinstance(v, str) and v[:2] in ("B:", "A:") and is_channel(v[2:]))


def shuffle_upgrade(n):
    """An older Shuffle's settings as the new ones (the page's ``shuffleUpgrade``)."""
    route = shuffle_route(n)
    extra = next((v[2:] for v in route.values() if len(v) > 2 and v[2:] not in _CH), None)
    return {"in1": layer_of(extra) if extra else "rgba", "in2": SHUFFLE_NONE,
            "out1": n.get("out") if is_layer(n.get("out")) else "rgba", "out2": SHUFFLE_NONE, "route": route}


def shuffle_routed(img, ex, A, aex, route):
    """Every output channel of ``route`` from its source (the page's ``shuffleRouted``); the rest is B's."""
    s = _State(img, ex)
    read = []
    for dst, v in route.items():
        if v in ("0", "1"):
            read.append((dst, float(v)))
            continue
        ch = v[2:]
        got = (channel_of(A, aex, ch) if A is not None else None) if v[0] == "A" else channel_of(img, ex, ch)
        read.append((dst, 0.0 if got is None else got))
    for dst, v in read:
        s.put(dst, v)
    return s.img, s.ex


def shuffle_channels(img, ex, out, picks):
    s = _State(img, ex)
    read = []
    for p in picks:
        if p == "-":
            read.append(None)
        elif p in ("0", "1"):
            read.append(float(p))
        else:
            v = channel_of(img, ex, p)
            read.append(0.0 if v is None else v)
    for k, c in enumerate(layer_channels(out if is_layer(out) else "rgba")):
        if read[k] is not None:
            s.put(c, read[k])
    return s.img, s.ex


WRITE_FROM = ["auto", "red", "green", "blue", "alpha", "luminance"]
_FROM_CH = {"red": 0, "green": 1, "blue": 2, "alpha": 3}


def luminance_of(P):
    """P's luminance (Rec. 709), the colour as it stands - the page's luminanceOf, in its order."""
    p = P.astype(np.float64)
    return (p[..., 0] * 0.2126 + p[..., 1] * 0.7152 + p[..., 2] * 0.0722).astype(np.float32)


def write_target(base, bex, P, target, defs=None, frm="auto"):
    """The node's picture P put into ``target`` of what came in; ``frm`` as the page's writeTarget ``from``."""
    if not is_target(target) or target == "rgba":
        return P, dict(bex or {})
    s = _State(base, bex)
    cache = {}

    def luma():
        if "l" not in cache:
            cache["l"] = luminance_of(P)
        return cache["l"]

    def take(slot):
        if frm == "luminance":
            return luma()
        if frm in _FROM_CH:
            return P[..., _FROM_CH[frm]]
        if slot == 3:
            if "o" not in cache:
                cache["o"] = bool(np.all(P[..., 3] == 1))
            if cache["o"]:
                return luma()
        return P[..., slot]

    if is_layer(target):
        mine = [c for c in (bex or {}) if layer_of(c) == target]
        for k, c in enumerate(mine or layer_channels(target, defs)):
            s.put(c, take(source_slot(c, k)))
    else:
        letter = target if target in _CH else target[target.index(".") + 1:]
        known = -1
        if letter not in _CH and defs:
            lc = layer_channels(layer_of(target), defs)
            known = lc.index(target) if target in lc else -1
        s.put(target, take(_CH[letter] if letter in _CH else source_slot(target, known) if known >= 0 else 3))
    return s.img, s.ex


def map_extras(ex, fn):
    names = list(ex or {})
    out = {}
    for g in range(0, len(names), 4):
        grp = names[g:g + 4]
        h, w = ex[grp[0]].shape
        pic = np.zeros((h, w, 4), np.float32)
        for k, nm in enumerate(grp):
            pic[..., k] = ex[nm]
        r = fn(pic)
        for k, nm in enumerate(grp):
            out[nm] = np.ascontiguousarray(r[..., k], np.float32)
    return out


def union_extras(bex, aex):
    out = dict(bex or {})
    for k, v in (aex or {}).items():
        if k not in out:
            out[k] = v
    return out


def mix_extras(ax, bx, t, shape):
    out = {}
    zero = np.zeros(shape, np.float32)
    names = list(ax or {}) + [k for k in (bx or {}) if k not in (ax or {})]
    for k in names:
        x = (ax or {}).get(k, zero).astype(np.float64)
        y = (bx or {}).get(k, zero).astype(np.float64)
        out[k] = (x + (y - x) * t).astype(np.float32)
    return out


def roto_write(m, src, sex, target, premult, defs=None):
    h, w = m.shape
    P = np.repeat(m[..., None], 4, axis=2).astype(np.float32)
    ex = dict(sex or {})
    if not is_target(target) or target == "rgba":
        if src is None:
            return P, ex
        if premult:
            return (src.astype(np.float64) * m[..., None]).astype(np.float32), ex
        k = 1.0 - m.astype(np.float64)
        out = m[..., None].astype(np.float64) + src.astype(np.float64) * k[..., None]
        return out.astype(np.float32), ex
    base = src if src is not None else blank(w, h)
    if src is not None and premult:
        base = src.copy()
        base[..., :3] = (src[..., :3].astype(np.float64) * m[..., None]).astype(np.float32)
    return write_target(base, ex, P, target, defs)


# Every node that makes a picture from what comes in has an "output" (the page's NO_WRITE / WRITE_PARAM).
NO_WRITE = {"shuffle", "addchannels", "removechannels", "copy", "channelmerge", "output", "write", "metadata", "cache",
            "dot", "group", "group_input", "group_output", "backdrop", "sticky", "oneview", "joinviews", "anaglyph",
            "sidebyside", "tracker", "planartracker"} | GEO3D | DEEP
WRITE_PARAM = {"kind": "target", "def": "rgba"}
WRITE_FROM_PARAM = {"kind": "enum", "def": "auto", "choices": WRITE_FROM}
for _wt, _wd in NODE_TYPES.items():
    if _wt in NO_WRITE or ("write" not in _wd["params"] and not _wd["inputs"]):
        continue
    _rest = {k: v for k, v in _wd["params"].items() if k not in ("write", "write_from")}
    _wd["params"] = {"write": dict(WRITE_PARAM), **({} if _wt == "roto" else {"write_from": dict(WRITE_FROM_PARAM)}), **_rest}
WRITES = {t for t, d in NODE_TYPES.items() if "write" in d["params"]}
# Nodes that hand their input on unchanged: what they do is outside the pixels (a file written, metadata).
PASS_THROUGH = {"output", "write", "metadata"}
_TWO_IN = {"merge", "copy", "channelmerge"}

# Nodes with a mask input (the last) and a mix on top of what they do (the page's MASKABLE / maskMix).
MASKABLE = ["grade", "colorcorrect", "ocio_colorspace", "ocio_display", "glow", "lensflare", "blur",
            "shuffle", "copy", "erode", "laplacian", "channelmerge", "channelmath", "premult", "unpremult", "lumakeyer",
            "chromakeyer", "keyer", "motionblur", "depthblur", "defocus", "zdefocus", "relight", "physflare"] + list(_X.EXTRA_MASKABLE)
OWN_MIX = {t for t in MASKABLE if "mix" in NODE_TYPES[t]["params"]}
for _mt in MASKABLE:
    _md = NODE_TYPES[_mt]
    _md["inputs"] = list(_md["inputs"]) + ["mask"]
    if "mix" not in _md["params"]:
        _md["params"]["mix"] = {"kind": "num", "def": 1, "min": 0, "max": 1, "key": True}
    _md["params"]["mask_channel"] = {"kind": "chan", "def": "a"}
    _md["params"]["mask_invert"] = {"kind": "enum", "def": "off", "choices": ["off", "on"]}
    _md["params"]["mask_in"] = {"kind": "chan", "def": "none"}   # a channel of what comes in, with no mask input
MASKABLE = set(MASKABLE)


def mask_index(t):
    return len(NODE_TYPES[t]["inputs"]) - 1 if t in MASKABLE else -1


def mask_mix(src, sex, img, ex, m, mix, invert):
    """src + (img - src) x mix x m for the picture and every extra channel (the page's ``maskMix``)."""
    h, w = img.shape[:2]
    if m is None:
        t = np.full((h, w), float(mix), np.float64)
    else:
        mm = m.astype(np.float64)
        t = mix * ((1 - mm) if invert else mm)
    S = src.astype(np.float64)
    out = (S + (img.astype(np.float64) - S) * t[..., None]).astype(np.float32)
    oex = {}
    names = list(dict.fromkeys(list((sex or {}).keys()) + list((ex or {}).keys())))
    for k in names:
        a = (sex or {}).get(k)
        b = (ex or {}).get(k)
        a = a.astype(np.float64) if a is not None else np.zeros((h, w), np.float64)
        b = b.astype(np.float64) if b is not None else np.zeros((h, w), np.float64)
        oex[k] = (a + (b - a) * t).astype(np.float32)
    return out, oex


def render_node(comp, nid, frame, source=None, scale=1.0, memo=None, ocio=None, channels=False, view=None,
                deep_source=None):
    """The picture node ``nid`` makes at ``frame``; ``source(node, frame)`` gives a Read's pixels (a picture at
    their own size) or None, ``deep_source(node, frame)`` a DeepRead's deep picture (comp_deep) or None. The page's
    ``renderNode``: nodes that look at other times render their input at those frames; ``view`` is the view made
    (None: the comp's first, if it has views). Groups, Dots, backdrops and notes: the flat comp (comp_graph.py)."""
    comp = with_read_sizes(G.flatten(comp), source)
    nid = G.resolve(comp, nid)
    fmt = comp["format"]
    W = max(1, int(math.floor(fmt["width"] * scale + 0.5)))
    H = max(1, int(math.floor(fmt["height"] * scale + 0.5)))
    memo = {} if memo is None else memo
    view = view or first_view(comp)
    defs = layer_defs(comp)  # the layers the comp knows (what a new one is made of)

    def ex_of(i, f):
        return memo.get(("x", i, f)) or {} if i else {}

    def run(i, f, depth):
        if not i or depth > 256:
            return blank(W, H)
        if (i, f) in memo:
            return memo[(i, f)]
        n = view_node(node_by_id(comp, i), view)
        img = make(n, f, depth + 1)
        if isinstance(img, tuple):
            img, ex = img
        elif not n or n.get("type") not in NODE_TYPES or not NODE_TYPES[n["type"]]["inputs"] or not (n.get("inputs") or [None])[0]:
            ex = {}
        else:
            ex = ex_of(n["inputs"][0], f)
            if not n.get("disable") and n["type"] in _TWO_IN and len(n["inputs"]) > 1 and n["inputs"][1]:
                ex = union_extras(ex, _conform_extras(ex_of(n["inputs"][1], f), img.shape[1], img.shape[0]))
        if n and not n.get("disable") and n.get("type") in WRITES and n["type"] != "roto":
            w = n.get("write") or "rgba"
            if w != "rgba":
                i0 = (n.get("inputs") or [None])[0]
                base = run(i0, f, depth + 1) if i0 else blank(W, H)
                img, ex = write_target(base, ex_of(i0, f), conform(img, base.shape[1], base.shape[0]), w, defs,
                                       n.get("write_from") or "auto")
        if n and not n.get("disable") and n.get("type") in MASKABLE:
            img, ex = mask_stage(n, f, depth, img, ex)
        memo[(i, f)] = img
        memo[("x", i, f)] = ex
        return img

    def mask_stage(n, f, depth, img, ex):
        mix = 1 if n["type"] in OWN_MIX else param_at(n, "mix", f)
        ins = n.get("inputs") or []
        k = mask_index(n["type"])
        mi = ins[k] if len(ins) > k else None
        own = n.get("mask_in") if not mi and n.get("mask_in") not in (None, "", "none") else None
        if not mi and not own and mix == 1:
            return img, ex
        h, w = img.shape[:2]
        i0 = ins[0] if ins else None
        s0 = run(i0, f, depth + 1) if i0 else blank(w, h)
        src = conform(s0, w, h)
        sex = _conform_extras(ex_of(i0, f), w, h) if i0 else {}
        m = None
        if mi:
            mp = run(mi, f, depth + 1)
            plane = channel_of(mp, ex_of(mi, f), n.get("mask_channel") or "a")
            m = conform(plane, w, h) if plane is not None else np.zeros((h, w), np.float32)
        elif own:
            # A channel of the node's own input (its alpha, or a layer's): the mask rides in the stream.
            plane = channel_of(src, sex, own)
            m = plane if plane is not None else np.zeros((h, w), np.float32)
        return mask_mix(src, sex, img, ex, m, mix, (n.get("mask_invert") or "off") == "on")

    def spatial(i0, f, d1, fn):
        src = run(i0, f, d1)
        return fn(src), map_extras(ex_of(i0, f), fn)

    def P(n, f, names):
        return {k: param_at(n, k, f) for k in names}

    def vectors_of(src, f, d1, n):
        return vectors_image(run(src, f - 1, d1), run(src, f, d1), run(src, f + 1, d1),
                             {"smoothness": param_at(n, "smoothness", f), "iterations": int(param_at(n, "iterations", f)),
                              "levels": int(param_at(n, "levels", f)), "detail": param_at(n, "detail", f)}, scale)

    def in_fmt(n, k=0):
        ins = n.get("inputs") or []
        return format_at(comp, ins[k] if len(ins) > k else None)

    # ── views ──
    def in_view(i, f, v):
        if (v or None) == (view or None):
            return run(i, f, 0), ex_of(i, f)
        vm = memo.setdefault(("views",), {})
        sub = vm.setdefault(v, {})
        return render_node(comp, i, f, source, scale, sub, ocio, True, v, deep_source)

    def views2():
        vs = views_of(comp)
        return (vs[0], vs[1]) if vs else (None, None)

    # ── 3D ──
    def P3(n, f):
        return {k: param_at(n, k, f) for k in NODE_TYPES[n["type"]]["params"]}

    def cam_node(cid):
        c = view_node(node_by_id(comp, cid), view) if cid else None
        return c if c and not c.get("disable") and c.get("type") == "camera3d" else None

    def camera_of(cid, f, w, h, stereo):
        c = cam_node(cid)
        p = P3(c, f) if c else {k: copy.deepcopy(d["def"]) for k, d in NODE_TYPES["camera3d"]["params"].items()}
        return G3.camera_at(p, eye_offset(comp, view, p["interaxial"]) if stereo else 0, w, h)

    def placed(n, f):
        p = P3(n, f)
        u = p["uniform"]
        return G3.trs(p["translate"], p["rotate"], [p["scale"][0] * u, p["scale"][1] * u, p["scale"][2] * u])

    def scene_of(i, f, depth):
        n = view_node(node_by_id(comp, i), view) if i and depth < 256 else None
        if not n or n.get("disable"):
            return []
        t = n["type"]
        ins = n.get("inputs") or []
        if t == "scene3d":
            return [o for s_ in ins for o in scene_of(s_, f, depth + 1)]
        if t in ("card3d", "geo3d"):
            if t == "card3d":
                F = in_fmt(n)
                mesh = G3.card_mesh(F["height"] / F["width"])
            else:
                mesh = G3.shape_mesh(param_at(n, "shape", f), param_at(n, "divisions", f))
            ob = dict(G3.place_mesh(mesh, placed(n, f)), kind="mesh", tex=None, proj=None, faces="both")
            src = view_node(node_by_id(comp, ins[0]), view) if ins and ins[0] else None
            if src and not src.get("disable") and src.get("type") == "project3d":
                si = src.get("inputs") or [None, None]
                img = run(si[0], f, depth + 1)
                ob["proj"] = {"img": img, "cam": camera_of(si[1], f, img.shape[1], img.shape[0], False)}
                ob["faces"] = param_at(src, "faces", f)
            elif ins and ins[0]:
                ob["tex"] = run(ins[0], f, depth + 1)
            return [ob]
        if t == "pointcloud":
            if not ins[0]:
                return []
            img = run(ins[0], f, depth + 1)
            dch = channel_of(img, ex_of(ins[0], f), param_at(n, "channel", f) or "depth.z")
            pos, col = G3.points_from_depth(img, dch, camera_of(ins[1], f, img.shape[1], img.shape[0], False),
                                            param_at(n, "mode", f), param_at(n, "multiply", f),
                                            max(1, _round_js(param_at(n, "step", f) * scale)))
            return [{"kind": "points", "pos": pos.reshape(-1), "col": col.reshape(-1), "size": param_at(n, "size", f) * scale}]
        return []

    def lights_of(i, f, depth):
        n = view_node(node_by_id(comp, i), view) if i and depth < 256 else None
        if not n or n.get("disable"):
            return []
        if n["type"] == "scene3d":
            return [o for s_ in (n.get("inputs") or []) for o in lights_of(s_, f, depth + 1)]
        if n["type"] != "light3d":
            return []
        p = P3(n, f)
        return [{"kind": "light", "id": n["id"], "type": p["light"], "color": p["color"], "intensity": p["intensity"],
                 "cone": p["cone"], "world": G3.trs(p["translate"], p["rotate"], [1, 1, 1])}]

    def render3d(n, f, d1):
        ins = n["inputs"]
        # The 3D space's renderer lives in the page: a Write job the page serves hands its frames over
        # (``source.render3d(node, frame, view, W, H)`` -> (img, depth) or None; comp_routes' render_writes).
        # Without one, Comp's own renderer: cards, shapes and points, unlit.
        hook = getattr(source, "render3d", None)
        got = hook(n, f, view, W, H) if hook and param_at(n, "renderer", f) != "built-in" else None
        if got is not None:
            img, dep = got
            deep = DP.deep_from_image(img, dep, 1)
        else:
            img, dep, deep = G3.render_scene(scene_of(ins[0], f, d1), camera_of(ins[1], f, W, H, True), W, H, param_at(n, "samples", f))
        memo[("d", n["id"], f)] = deep
        ex = {}
        if ins[2]:
            raw = run(ins[2], f, d1)
            img = merge_images(conform(raw, W, H), img, None, "over", 1)
            ex = dict(_conform_extras(ex_of(ins[2], f), W, H))
        if (n.get("depth") or "depth.z") != "none":
            ex["depth.z"] = dep
        return img, ex

    # ── deep ──
    def deep_of(i, f, d1):
        n = view_node(node_by_id(comp, i), view) if i else None
        if not n:
            return DP.empty(W, H)
        if n.get("disable") and n["type"] in DEEP:
            ins = n.get("inputs") or []
            return deep_of(ins[0], f, d1 + 1) if ins and ins[0] else DP.empty(W, H)
        img = run(i, f, d1)
        own = memo.get(("d", i, f)) if not n.get("disable") and n["type"] in DEEP and n["type"] != "deepflatten" else None
        if own is not None:
            return own
        c = conform(img, W, H)
        return DP.deep_from_image(c, channel_of(img, ex_of(i, f), "depth.z") if c is img else None, 1)

    def deep_out(n, f, d):
        memo[("d", n["id"], f)] = d
        img, dep = DP.deep_flatten(d)
        return img, {"depth.z": dep}

    def make(n, f, d1):
        if not n:
            return blank(W, H)
        t = n.get("type")
        ins = n.get("inputs") or []
        if n.get("disable"):
            return run(ins[0], f, d1) if NODE_TYPES[t]["inputs"] else blank(W, H)
        if t == "read":
            src = source(n, f) if source else None
            F = format_at(comp, n["id"])
            rw = max(1, int(math.floor(F["width"] * scale + 0.5)))
            rh = max(1, int(math.floor(F["height"] * scale + 0.5)))
            if src is None:
                return blank(rw, rh)
            img = resample(src, fit_matrix(src.shape[1], src.shape[0], rw, rh, n.get("fit") or "fit", scale), rw, rh)
            # Its output colourspace: from the working space into it (an OCIOColorSpace inside the Read).
            fn = ocio({"src": "", "dst": n["out_colorspace"]}) if ocio and n.get("out_colorspace") else None
            return ocio_image(img, fn, True) if fn else img
        if t == "constant":
            c = param_at(n, "color", f) or [0, 0, 0, 1]
            img = np.empty((H, W, 4), np.float32)
            img[...] = np.array([c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]], np.float32)
            return img
        if t == "merge":
            if not merge_live(n, f):
                return run(ins[0], f, d1)
            Bi = run(ins[0], f, d1)
            Ai = conform(run(ins[1], f, d1), Bi.shape[1], Bi.shape[0])
            Mi = conform(run(ins[2], f, d1), Bi.shape[1], Bi.shape[0]) if ins[2] else None
            return merge_images(Bi, Ai, Mi, n.get("operation") or "over", param_at(n, "mix", f))
        if t == "transform":
            m, tw, th = transform_layout(comp, n, f, scale)
            return spatial(ins[0], f, d1, lambda p: resample(p, m, tw, th))
        if t in ("lumakeyer", "chromakeyer", "erode", "laplacian", "channelmath"):
            p = P(n, f, NODE_TYPES[t]["params"])
            src = run(ins[0], f, d1)
            if t == "lumakeyer":
                return luma_key_image(src, p)
            if t == "chromakeyer":
                return chroma_key_image(src, p)
            if t == "erode":
                p["size"] = p["size"] * scale
                return erode_image(src, p)
            if t == "laplacian":
                p["size"] = p["size"] * scale
                return laplacian_image(src, p)
            return channel_math_image(src, p)
        if t == "channelmerge":
            Bi = run(ins[0], f, d1)
            return channel_merge_image(Bi, conform(run(ins[1], f, d1), Bi.shape[1], Bi.shape[0]) if ins[1] else None,
                                       P(n, f, NODE_TYPES["channelmerge"]["params"]))
        if t in ("ocio_colorspace", "ocio_display"):
            p = P(n, f, NODE_TYPES[t]["params"])
            src = run(ins[0], f, d1)
            fn = ocio(ocio_spec(t, p)) if ocio else None
            return ocio_image(src, fn, p.get("unpremult") != "off") if fn else src
        if t == "glow":
            p = P(n, f, NODE_TYPES["glow"]["params"])
            p["size"] = p["size"] * scale
            return glow_image(run(ins[0], f, d1), p)
        if t == "lensflare":
            p = P(n, f, NODE_TYPES["lensflare"]["params"])
            src = run(ins[0], f, d1) if ins and ins[0] else None
            own = own_size(n, f)
            w, h = (own if own else (src.shape[1], src.shape[0]) if src is not None else (W, H))
            dirt = conform(run(ins[1], f, d1), w, h) if len(ins) > 1 and ins[1] else None
            return flare_image(src, dirt, p, w, h, scale)
        if t == "physflare":
            p = P(n, f, NODE_TYPES["physflare"]["params"])
            src = run(ins[0], f, d1) if ins and ins[0] else None
            w, h = (src.shape[1], src.shape[0]) if src is not None else (W, H)

            def light3d():
                ls = lights_of(ins[1] if len(ins) > 1 else None, f, d1)
                return {"world": ls[0]["world"], "cam": camera_of(ins[2] if len(ins) > 2 else None, f, w, h, False)} if ls else None
            at = flare_light_at(p, src, w, h, scale, light3d)
            if at is None:
                return src if src is not None else blank(w, h)
            return FL.flare_image(src, FL.flare_setup(p, w, h, scale, at), w, h)
        if t == "colorcorrect":
            return color_correct_image(run(ins[0], f, d1), P(n, f, NODE_TYPES["colorcorrect"]["params"]))
        if t == "grade":
            return grade_image(run(ins[0], f, d1), P(n, f, NODE_TYPES["grade"]["params"]))
        if t == "blur":
            sz = param_at(n, "size", f) * scale
            return spatial(ins[0], f, d1, lambda p: blur_image(p, sz))
        if t == "reformat":
            m, rw, rh = reformat_layout(n, f, in_fmt(n), scale)
            return spatial(ins[0], f, d1, lambda p: resample(p, m, rw, rh))
        if t == "crop":
            tl = param_at(n, "topleft", f) or [0, 0]
            F = in_fmt(n)
            br = param_at(n, "bottomright", f) or [F["width"], F["height"]]
            soft = param_at(n, "softness", f) * scale
            return spatial(ins[0], f, d1, lambda p: crop_image(p, tl[0] * scale, tl[1] * scale, br[0] * scale, br[1] * scale, soft))
        if t == "shuffle":
            src = run(ins[0], f, d1)
            route = shuffle_route(n)
            A = aex = None
            if len(ins) > 1 and ins[1] and any(v[0] == "A" for v in route.values()):
                a = run(ins[1], f, d1)
                A = conform(a, src.shape[1], src.shape[0])
                aex = _conform_extras(ex_of(ins[1], f), src.shape[1], src.shape[0])
            return shuffle_routed(src, ex_of(ins[0], f), A, aex, route)
        if t == "addchannels":
            src = run(ins[0], f, d1)
            text = n.get("channels") if n.get("channels") is not None else NODE_TYPES["addchannels"]["params"]["channels"]["def"]
            return add_channels(src, ex_of(ins[0], f), parse_channels(text), param_at(n, "value", f) or 0, defs)
        if t == "removechannels":
            src = run(ins[0], f, d1)
            return remove_channels(src, ex_of(ins[0], f), parse_channels(n.get("channels")), n.get("operation") == "keep")
        if t == "copy":
            pick = [n.get(k) or NODE_TYPES["copy"]["params"][k]["def"] for k in "rgba"]
            Bi = run(ins[0], f, d1)
            return copy_image(Bi, conform(run(ins[1], f, d1), Bi.shape[1], Bi.shape[0]), pick)
        if t in ("premult", "unpremult"):
            s = run(ins[0], f, d1)
            by = n.get("by") or "a"
            plane = None
            if by != "a":
                plane = channel_of(s, ex_of(ins[0], f), by)
                if plane is None:
                    plane = np.zeros(s.shape[:2], np.float32)
            return premult_image(s, plane) if t == "premult" else unpremult_image(s, plane)
        if t == "retime":
            tf = retime_frame(n, f)
            s0 = ins[0]

            def at(g):
                return run(s0, g, d1), ex_of(s0, g)
            if n.get("blend") not in ("mix", "vectors"):
                return at(int(math.floor(tf + 0.5)))
            f0 = int(math.floor(tf))
            fr = tf - f0
            if fr < 1e-9:
                return at(f0)
            a, b = run(s0, f0, d1), run(s0, f0 + 1, d1)
            pic = _X.vector_blend(a, conform(b, a.shape[1], a.shape[0]), fr) if n.get("blend") == "vectors" else mix_images(a, b, fr)
            return pic, mix_extras(ex_of(s0, f0), ex_of(s0, f0 + 1), fr, a.shape[:2])
        if t == "keyer":
            return key_image(run(ins[0], f, d1), P(n, f, NODE_TYPES["keyer"]["params"]))
        if t == "roto":
            src = run(ins[0], f, d1) if ins[0] else None
            m = roto_matte(n.get("roto"), f, W, H)
            if src is not None:
                m = conform(m, src.shape[1], src.shape[0])
            return roto_write(m, src, ex_of(ins[0], f), n.get("write") or "rgba", n.get("premult") != "off", defs)
        if t == "paint":
            src = run(ins[0], f, d1) if ins[0] else blank(W, H)
            strokes = PT.live_strokes(n.get("strokes"), f)
            if not strokes:
                return src
            shifted = {}

            def moved(img, s):
                ox, oy = -s["offset"][0] * scale, -s["offset"][1] * scale
                return resample(img, _t(ox, oy), img.shape[1], img.shape[0]) if (ox or oy) else img

            def source_of(s, now):
                if s["tool"] == "reveal" and not (len(ins) > 1 and ins[1]):
                    return None
                if s["tool"] == "clone" and not s["dt"]:
                    return moved(now, s)
                key = (s["tool"], s["dt"], s["offset"][0], s["offset"][1])
                if key not in shifted:
                    pic = conform(run(ins[1], f + s["dt"], d1), src.shape[1], src.shape[0]) if s["tool"] == "reveal" \
                        else run(ins[0], f + s["dt"], d1)
                    shifted[key] = moved(pic, s)
                return shifted[key]
            return PT.paint_image(src, strokes, scale, source_of, lambda s: link_matrix(comp, s, f))
        if t == "vectors":
            return vectors_of(ins[0], f, d1, n)
        if t == "motionblur":
            src = run(ins[0], f, d1)
            vec = run(ins[1], f, d1) if ins[1] else vectors_of(ins[0], f, d1, {"type": "vectors"})
            return motion_blur_image(src, conform(vec, src.shape[1], src.shape[0]), param_at(n, "shutter", f), param_at(n, "samples", f), n.get("offset") or "centred", scale)
        if t == "defocus":
            p = P(n, f, NODE_TYPES["defocus"]["params"])
            p["size"] = p["size"] * scale
            return defocus_image(run(ins[0], f, d1), p)
        if t == "depthblur":
            src = run(ins[0], f, d1)
            if not ins[1]:
                return src
            p = P(n, f, NODE_TYPES["depthblur"]["params"])
            p["size"] = p["size"] * scale
            return depth_blur_image(src, conform(run(ins[1], f, d1), src.shape[1], src.shape[0]), p)
        if t == "zdefocus":
            src = run(ins[0], f, d1)
            p = P(n, f, NODE_TYPES["zdefocus"]["params"])
            z = channel_of(src, ex_of(ins[0], f), p["channel"] or "depth.z")
            if z is None:
                return src
            p["size"] = p["size"] * scale
            p["maximum"] = p["maximum"] * scale
            return z_defocus_image(src, z, p)
        if t == "relight":
            src = run(ins[0], f, d1)
            sex = ex_of(ins[0], f)
            p = P(n, f, NODE_TYPES["relight"]["params"])
            depth = channel_of(src, sex, p["depth_channel"] or "depth.z")
            nrm = None
            if p["normals"] == "normals input" and len(ins) > 3 and ins[3]:
                nrm = conform(run(ins[3], f, d1), src.shape[1], src.shape[0])
            cam = camera_of(ins[2] if len(ins) > 2 else None, f, src.shape[1], src.shape[0], False)
            return RL.relight_image(src, sex, {"cam": cam, "lights": lights_of(ins[1] if len(ins) > 1 else None, f, d1),
                                               "depth": depth, "normals": nrm, "scale": scale}, p)
        if t in ("camera3d", "card3d", "geo3d", "scene3d", "pointcloud", "scenefile3d", "light3d"):
            if t in ("camera3d", "scenefile3d", "light3d"):
                return blank(W, H), {}
            cam = next((c for c in comp["nodes"] if c["type"] == "camera3d" and not c.get("disable")), None)
            img, _, _ = G3.render_scene(scene_of(n["id"], f, d1), camera_of(cam["id"] if cam else None, f, W, H, True), W, H, 1)
            return img, {}
        if t == "project3d":
            return run(ins[0], f, d1), ex_of(ins[0], f)
        if t == "render3d":
            return render3d(n, f, d1)
        if t == "deepread":
            src = deep_source(n, f) if deep_source else None
            return deep_out(n, f, DP.deep_place(src, fmt["width"], fmt["height"], scale) if src is not None else DP.empty(W, H))
        if t == "deepfromimage":
            if ins[0]:
                raw = run(ins[0], f, d1)
                img = conform(raw, W, H)
                dch = channel_of(raw, ex_of(ins[0], f), param_at(n, "channel", f) or "depth.z") if img is raw else None
            else:
                img, dch = blank(W, H), None
            return deep_out(n, f, DP.deep_from_image(img, dch, param_at(n, "z", f)))
        if t == "deepmerge":
            got = [s_ for s_ in ins if s_]
            return deep_out(n, f, DP.deep_merge([deep_of(s_, f, d1) for s_ in got]) if got else DP.empty(W, H))
        if t == "deepholdout":
            src = deep_of(ins[0], f, d1)
            return deep_out(n, f, DP.deep_holdout(src, deep_of(ins[1], f, d1)) if ins[1] else src)
        if t == "deepcrop":
            return deep_out(n, f, DP.deep_crop(deep_of(ins[0], f, d1), param_at(n, "znear", f), param_at(n, "zfar", f), n.get("outside") == "on"))
        if t == "deepflatten":
            img, dep = DP.deep_flatten(deep_of(ins[0], f, d1))
            return img, {"depth.z": dep}
        if t == "oneview":
            v = param_at(n, "view", f) or first_view(comp)
            return in_view(ins[0], f, v) if v in views_of(comp) else (run(ins[0], f, d1), ex_of(ins[0], f))
        if t == "joinviews":
            vs = views_of(comp)
            k = max(0, vs.index(view) if view in vs else -1)
            s0 = ins[min(k, 3)] or ins[0]
            return run(s0, f, d1), ex_of(s0, f)
        if t in ("anaglyph", "sidebyside"):
            vl, vr = views2()
            L = in_view(ins[0], f, vl)[0]
            R = conform(in_view(ins[0], f, vr)[0], L.shape[1], L.shape[0])
            if t == "anaglyph":
                return anaglyph_image(L, R, n.get("mode") or "colour"), {}
            return side_by_side(L, R, n.get("layout") == "over under"), {}
        if t == "cornerpin":
            frm, to = WP.pin_corners(lambda p: param_at(n, p, f), in_fmt(n))
            inv = WP.homography(frm, to) if n.get("invert") == "on" else WP.homography(to, frm)
            return spatial(ins[0], f, d1, lambda p: WP.homography_image(p, inv, scale))
        if t in ("stmap", "vectorwarp"):
            src = run(ins[0], f, d1)
            i1 = ins[1] if len(ins) > 1 else None
            if not i1:
                return src, ex_of(ins[0], f)
            sh_, sw_ = src.shape[:2]
            Mi = run(i1, f, d1)
            if t == "stmap":
                mex = ex_of(i1, f)
                mh, mw = Mi.shape[:2]
            else:
                mex = _conform_extras(ex_of(i1, f), sw_, sh_)
                Mi = conform(Mi, sw_, sh_)
                mh, mw = sh_, sw_
            us = channel_of(Mi, mex, n.get("u") or "r")
            vs = channel_of(Mi, mex, n.get("v") or "g")
            us = np.zeros((mh, mw), np.float32) if us is None else us
            vs = np.zeros((mh, mw), np.float32) if vs is None else vs
            if t == "stmap":
                U, V = WP.st_map(us, vs, sw_, sh_)
            else:
                U, V = WP.vector_map(us, vs, mw, mh, param_at(n, "amount", f), scale)
            return spatial(ins[0], f, d1, lambda p: WP.sample_map(p, U, V, mw, mh))
        if t == "lensdistortion":
            src = run(ins[0], f, d1)
            sh_, sw_ = src.shape[:2]
            p = {"mode": n.get("mode") or "undistort", "k1": param_at(n, "k1", f), "k2": param_at(n, "k2", f),
                 "center": param_at(n, "center", f), "zoom": param_at(n, "zoom", f)}
            U, V = WP.lens_map(sw_, sh_, p, scale)
            if n.get("output") == "stmap":
                return WP.map_as_st(U, V, sw_, sh_, sw_, sh_), {}
            return spatial(ins[0], f, d1, lambda q: WP.sample_map(q, U, V, sw_, sh_))
        if t == "gridwarp":
            src = run(ins[0], f, d1)
            sh_, sw_ = src.shape[:2]
            sp, dp = grid_points(n, f, in_fmt(n))
            U, V = WP.grid_map(sp, dp, sw_, sh_, scale)
            return spatial(ins[0], f, d1, lambda q: WP.sample_map(q, U, V, sw_, sh_))
        if t in ("tracker", "planartracker"):
            how = n.get("transform") or "none"
            mo = None if how == "none" else track_motion(n, f)
            if not mo:
                return run(ins[0], f, d1), ex_of(ins[0], f)
            if mo["kind"] == "perspective":
                inv = WP.homography(mo["Q"], mo["P"]) if how == "match-move" else WP.homography(mo["P"], mo["Q"])
                return spatial(ins[0], f, d1, lambda p: WP.homography_image(p, inv, scale))
            m0 = mo["m"] if how == "match-move" else WP.invert_affine(mo["m"])
            m = _mul(_s(scale, scale), _mul(m0, _s(1 / scale, 1 / scale)))
            return spatial(ins[0], f, d1, lambda p: resample(p, m, p.shape[1], p.shape[0]))
        if t in PASS_THROUGH:
            return run(ins[0], f, d1)
        api = _Api(run=lambda i, g: run(i, g, d1), ex_of=ex_of, scale=scale, source=source, ocio=ocio,
                   P=lambda nn, g: P(nn, g, NODE_TYPES[nn["type"]]["params"]),
                   size=lambda nn, k: (lambda F: (max(1, int(math.floor(F["width"] * scale + 0.5))),
                                                  max(1, int(math.floor(F["height"] * scale + 0.5)))))(in_fmt(nn, k)))
        r = _X.make(n, f, api)
        return blank(W, H) if r is None else r
    img = run(nid, frame, 0)
    return (img, ex_of(nid, frame)) if channels else img


def anaglyph_image(L, R, mode):
    a, b = L.astype(np.float64), R.astype(np.float64)
    out = np.empty_like(a)
    if mode == "grey":
        yl = 0.2126 * a[..., 0] + 0.7152 * a[..., 1] + 0.0722 * a[..., 2]
        yr = 0.2126 * b[..., 0] + 0.7152 * b[..., 1] + 0.0722 * b[..., 2]
        out[..., 0], out[..., 1], out[..., 2] = yl, yr, yr
    else:
        out[..., 0], out[..., 1], out[..., 2] = a[..., 0], b[..., 1], b[..., 2]
    out[..., 3] = np.maximum(a[..., 3], b[..., 3])
    return out.astype(np.float32)


def side_by_side(L, R, over):
    return np.concatenate([L, R], axis=0 if over else 1).astype(np.float32)
def grid_points(n, f, fmt):
    """The page's ``gridPoints``: the source grid and the destination as far as ``distortion`` takes it."""
    cols = max(2, min(16, int(math.floor((n.get("cols") or 5) + 0.5))))
    rows = max(2, min(16, int(math.floor((n.get("rows") or 5) + 0.5))))
    ln = 2 * cols * rows

    def ok(a):
        return isinstance(a, list) and len(a) == ln and all(_is_num(v) for v in a)
    sp = n["src_points"] if ok(n.get("src_points")) else WP.lattice(cols, rows, fmt["width"], fmt["height"])
    raw = param_at(n, "dst_points", f)
    dr = raw if ok(raw) else sp
    k = param_at(n, "distortion", f)
    return sp, [v + (dr[i] - v) * k for i, v in enumerate(sp)]


def track_motion(n, f):
    """The page's ``trackMotion``: the motion from the reference frame to ``f``, or None."""
    ref = int(math.floor((n.get("reference") or 0) + 0.5))
    if n.get("type") == "planartracker":
        keys = (n.get("plane") or {}).get("keys") if isinstance(n.get("plane"), dict) else None
        if not WP.track_has(keys, ref) or not WP.track_has(keys, f):
            return None
        return {"kind": "perspective", "P": WP.quad_at(keys, ref), "Q": WP.quad_at(keys, f)}
    P, Q = WP.track_pairs(n.get("points"), ref, f)
    mo = WP.solve_motion(P, Q, n.get("motion") or "translate")
    if mo and mo["kind"] == "perspective":
        mo["P"], mo["Q"] = P[:4], Q[:4]
    return mo


class _Api:
    """What comp_extra.make is handed: run, P, ex_of, scale, size, source, ocio."""

    def __init__(self, **kw):
        self.__dict__.update(kw)


def sources_of(comp, nid):
    """The Reads node ``nid`` depends on."""
    comp = G.flatten(comp)
    nid = G.resolve(comp, nid)
    out, seen = [], set()

    def walk(i):
        if not i or i in seen:
            return
        seen.add(i)
        n = node_by_id(comp, i)
        if not n:
            return
        if n["type"] == "read":
            out.append(n)
        for k, s in enumerate(n.get("inputs") or []):
            if not n.get("disable") or k == 0:
                walk(s)
    walk(nid)
    return out


def source_frame(node, info, f):
    """Which file frame a Read shows at comp frame ``f`` (the page's ``sourceFrame``)."""
    if not info or info.get("kind") == "still":
        return None
    first = info.get("first") if _is_num(info.get("first")) else 0
    last = info.get("last") if _is_num(info.get("last")) else first
    n = first + f - int(node.get("offset") or 0)
    return max(first, min(last, n))


_X.bind(__import__("types").SimpleNamespace(**globals()))   # this module's helpers (it may not be in sys.modules)
