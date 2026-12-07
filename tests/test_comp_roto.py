"""Comp's Roto node renders the viewer's roto data through roto_raster, as the ImageViewerRoto node does."""
import importlib.util
import os
import unittest

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(ROOT, "src", name + ".py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


M = _load("comp_model")
R = _load("roto_raster")

SQUARE = [{"x": 0.25, "y": 0.25}, {"x": 0.75, "y": 0.25}, {"x": 0.75, "y": 0.75}, {"x": 0.25, "y": 0.75}]
MOVED = [{"x": p["x"] - 0.2, "y": p["y"]} for p in SQUARE]
ROTO = {"version": 1, "global": {"invert": False, "blur": 0, "dilate": 0, "feather": 0},
        "layers": [{"id": "a", "name": "Shape", "visible": True, "mode": "union", "points": SQUARE,
                    "keyframes": {"0": SQUARE, "10": MOVED}}]}


def comp(roto, src=None):
    nodes = [{"id": "Roto1", "type": "roto", "x": 0, "y": 0, "inputs": [src], "roto": roto},
             {"id": "Output1", "type": "output", "x": 0, "y": 0, "inputs": ["Roto1"]}]
    if src:
        nodes.append({"id": src, "type": "constant", "x": 0, "y": 0, "inputs": [], "color": [1, 0, 0, 1]})
    return {"comp": 1, "format": {"width": 40, "height": 20, "fps": 24, "frames": 20}, "nodes": nodes, "output": "Output1"}


class CompRoto(unittest.TestCase):
    def test_the_matte_is_roto_rasters_at_that_frame(self):
        for f in (0, 4, 10, 15):
            img = M.render_node(comp(ROTO), "Roto1", f)
            want = R.rasterize(ROTO, 40, 20, 20)[f]
            np.testing.assert_allclose(img[..., 3], want, atol=1e-6)
            np.testing.assert_allclose(img[..., 0], want, atol=1e-6)

    def test_the_shape_moves_with_its_keys_and_cuts_its_input(self):
        a = M.render_node(comp(ROTO, "Constant1"), "Roto1", 0)
        b = M.render_node(comp(ROTO, "Constant1"), "Roto1", 10)
        self.assertGreater(a[10, 25, 0], 0.99)          # inside the square at 0
        self.assertLess(b[10, 25, 0], 0.01)             # moved off it at 10
        self.assertGreater(b[10, 8, 0], 0.99)
        self.assertEqual(float(a[10, 25, 1]), 0.0)      # the input's colour, cut by the matte

    def test_premult_is_off_for_a_new_roto_and_on_for_an_older_one(self):
        self.assertEqual(M.NODE_TYPES["roto"]["params"]["premult"]["def"], "off")
        older, _ = M.normalize(comp(ROTO, "Constant1"))
        self.assertEqual(M.node_by_id(older, "Roto1")["premult"], "on")      # saved without it: it cut out
        c = comp(ROTO, "Constant1")
        c["nodes"][0]["premult"] = "off"
        kept, _ = M.normalize(c)
        self.assertEqual(M.node_by_id(kept, "Roto1")["premult"], "off")
        img = M.render_node(kept, "Roto1", 0)
        self.assertGreater(float(img[2, 2, 0]), 0.99)    # outside the shape the input stays as it is
        self.assertEqual(float(img[2, 2, 1]), 0.0)
        # Sebastian 2026-12-07: premult off, yet the shape is drawn into the channels picked (rgba: white over it).
        np.testing.assert_allclose(img[10, 20], [1, 1, 1, 1], atol=1e-6)
        c["nodes"][0]["write"] = "a"
        img = M.render_node(M.normalize(c)[0], "Roto1", 0)
        np.testing.assert_allclose(img[10, 20], [1, 0, 0, 1], atol=1e-6)     # into the alpha only
        c2 = comp(ROTO)
        c2["nodes"][0]["premult"] = "off"
        img = M.render_node(c2, "Roto1", 0)                                   # nothing in: the white shape
        np.testing.assert_allclose(img[10, 20], [1, 1, 1, 1], atol=1e-6)
        self.assertEqual(float(img[2, 2, 3]), 0.0)

    def test_no_shapes_is_an_empty_matte(self):
        for roto in (None, {"layers": []}):
            self.assertEqual(float(M.render_node(comp(roto), "Roto1", 0).sum()), 0.0)


if __name__ == "__main__":
    unittest.main()
