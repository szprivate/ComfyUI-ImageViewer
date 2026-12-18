"""Tangent handles with lengths of their own in the Python twins: the comp's render (comp_model)
and the USD bake (usd_io) read `wi` / `wo` as the page does (js/imageViewer_scene3d.js
weightedSegment; tests/test_tangent_length.mjs has the same numbers). Sebastian 2026-12-18."""
import importlib
import os
import sys
import types
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class TangentLengthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pkg = "imageviewer_tangent_length_under_test"
        pkg = types.ModuleType(cls.pkg)
        pkg.__path__ = [os.path.join(ROOT, "src")]
        sys.modules[cls.pkg] = pkg
        cls.at = importlib.import_module(cls.pkg + ".auto_tangent")
        cls.uio = importlib.import_module(cls.pkg + ".usd_io")
        cls.cm = importlib.import_module(cls.pkg + ".comp_model")

    @classmethod
    def tearDownClass(cls):
        for k in [k for k in sys.modules if k == cls.pkg or k.startswith(cls.pkg + ".")]:
            del sys.modules[k]

    def test_the_same_numbers_as_the_page(self):
        self.assertAlmostEqual(self.at.weighted_segment(0, 10, 0, 0, 9, 10 / 3, 3, 10), 0.4728475012, places=8)
        self.assertAlmostEqual(self.at.weighted_segment(0, 10, 1.5, -0.5, 1, 8, 6.5, 10), 10.7455994347, places=8)

    def test_a_third_of_the_segment_is_the_plain_curve_and_a_long_handle_is_not(self):
        plain = [{"f": 0, "v": 0, "ease": "smooth", "to": 2}, {"f": 12, "v": 10, "ease": "smooth", "ti": -1}]
        third = [dict(plain[0], wo=4), dict(plain[1], wi=4)]
        long = [{"f": 0, "v": 0, "ease": "smooth", "wo": 9}, {"f": 10, "v": 10, "ease": "smooth"}]
        for f in (1, 3, 6, 9.5):
            self.assertAlmostEqual(self.cm.value_at(third, 0, f), self.cm.value_at(plain, 0, f), places=6)
            self.assertAlmostEqual(self.uio._inside({}, "fov", third, f), self.cm.value_at(plain, 0, f), places=6)
        self.assertAlmostEqual(self.cm.value_at(long, 0, 3), 0.4728475012, places=8)
        self.assertAlmostEqual(self.uio._inside({}, "fov", long, 3), 0.4728475012, places=8)

    def test_one_axis_with_a_length(self):
        keys = [{"f": 0, "v": [0, 0], "ease": "smooth", "wo": [None, 9]}, {"f": 10, "v": [10, 10], "ease": "smooth"}]
        out = self.cm.value_at(keys, [0, 0], 3)
        self.assertAlmostEqual(out[1], 0.4728475012, places=8)
        self.assertAlmostEqual(out[0], 10 * (3 * 0.09 - 2 * 0.027), places=8)


if __name__ == "__main__":
    unittest.main()
