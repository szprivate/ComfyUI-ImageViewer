"""The "auto" tangent in the Python twins: the comp's render (comp_model) and the USD bake (usd_io)
draw an auto key as the page does (js/imageViewer_autoTangent.js; tests/test_auto_tangent.mjs has
the same numbers)."""
import importlib
import os
import sys
import types
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _keys(vs, ease="auto", step=10):
    return [{"f": i * step, "v": v, "ease": ease} for i, v in enumerate(vs)]


class AutoTangentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pkg = "imageviewer_auto_tangent_under_test"
        pkg = types.ModuleType(cls.pkg)
        pkg.__path__ = [os.path.join(ROOT, "src")]
        sys.modules[cls.pkg] = pkg
        cls.at = importlib.import_module(cls.pkg + ".auto_tangent")
        cls.uio = importlib.import_module(cls.pkg + ".usd_io")
        cls.cm = importlib.import_module(cls.pkg + ".comp_model")

    @classmethod
    def tearDownClass(cls):
        for k in [k for k in sys.modules if k == cls.pkg or k.startswith(cls.pkg + ".")]:
            sys.modules.pop(k, None)

    def test_the_slope_comes_from_the_neighbours(self):
        s = self.at.auto_key_slope
        self.assertAlmostEqual(s(_keys([0, 10, 30]), 1, lambda k: k["v"]), 1.5)
        self.assertAlmostEqual(s(_keys([0, 10, 30]), 0, lambda k: k["v"]), 0)
        self.assertAlmostEqual(s(_keys([0, 10, 0]), 1, lambda k: k["v"]), 0)
        self.assertAlmostEqual(s(_keys([0, 0.1, 100]), 1, lambda k: k["v"]), 0.03)

    def test_the_comp_and_the_usd_bake_draw_it_as_the_page_does(self):
        keys = _keys([0, 10, 30])
        self.assertAlmostEqual(self.cm.value_at(keys, 0, 15), 21.875)
        self.assertAlmostEqual(self.uio.value_at({"tracks": {"fov": keys}}, "fov", 15), 21.875)
        # Smooth keys are unchanged: flat at both ends.
        smooth = _keys([0, 10, 30], "smooth")
        self.assertAlmostEqual(self.cm.value_at(smooth, 0, 15), 20)
        self.assertAlmostEqual(self.uio.value_at({"tracks": {"fov": smooth}}, "fov", 15), 20)
        # A hand-set handle still wins.
        hand = _keys([0, 10, 30])
        hand[1]["to"] = 0
        self.assertAlmostEqual(self.cm.value_at(hand, 0, 15), 20)

    def test_rotations_take_the_short_way_round(self):
        rot = [{"f": 0, "v": [0, 350, 0], "ease": "auto"}, {"f": 10, "v": [0, 10, 0], "ease": "auto"},
               {"f": 20, "v": [0, 30, 0], "ease": "auto"}]
        # slope 2 at the middle key, flat at the last: 10 + .125*10*2 + .5*20 = 22.5 at frame 15
        self.assertAlmostEqual(self.uio.value_at({"tracks": {"rotation": rot}}, "rotation", 15)[1], 22.5)


if __name__ == "__main__":
    unittest.main()
