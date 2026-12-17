"""The 3D info overlay, in a real browser (Sebastian 2026-12-17, issue #379).

On a 3D tab the old size read-out is "3D info", its own switch in the overlays menu: the scene's numbers
and, like Maya's HUD, the frame rate playback really reaches beside the one set.

Uses the scene of tests/test_view3d_duplicate_group_browser.py.
Run: python -m unittest tests.test_view3d_info_overlay_browser
"""
import os
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_view3d_duplicate_group_browser as base

INFO = """() => { const o = window.__panel.shapeOverlay;
  return { shown: getComputedStyle(o).display !== 'none', text: o.innerText }; }"""


@unittest.skipIf(base.sync_playwright is None or base.shutil.which("node") is None, "needs playwright and node")
class InfoOverlayTests(unittest.TestCase):
    setUpClass = classmethod(base.DuplicateGroupTests.setUpClass.__func__)
    tearDownClass = classmethod(base.DuplicateGroupTests.tearDownClass.__func__)
    _page = base.DuplicateGroupTests._page

    def test_3d_info_has_its_own_switch_and_shows_the_frame_rate_played(self):
        pg = self._page()
        try:
            pg.evaluate("""async () => { const P = window.__panel; P.previzAddPrimitive('box');
                await P._modelView().whenLoaded(20000); P.updateShapeInfo(); }""")
            still = pg.evaluate(INFO)
            pg.evaluate("() => window.__panel.setOverlayShown('shape', false)")
            no_size = pg.evaluate(INFO)
            pg.evaluate("() => window.__panel.setOverlayShown('info3d', false)")
            no_info = pg.evaluate(INFO)
            pg.evaluate("() => window.__panel.setOverlayShown('info3d', true)")
            labels = pg.evaluate("""() => { const P = window.__panel; P._overlaysMenu();
                const m = P.container.querySelector('#overlays-menu');
                const out = [...m.querySelectorAll('.overlays-menu-row span')].map((s) => s.textContent); m.remove(); return out; }""")
            fps = pg.evaluate("() => window.__panel.fps")
            pg.evaluate("() => window.__panel.togglePlay ? window.__panel.togglePlay() : window.__panel.play()")
            time.sleep(1.6)
            playing = pg.evaluate(INFO)
            rate = pg.evaluate("() => window.__panel.effectiveFps()")
            pg.evaluate("() => window.__panel.stop()")
            stopped = pg.evaluate(INFO)
        finally:
            pg.close()
        self.assertTrue(still["shown"])
        self.assertIn("Frame rate: - fps", still["text"])
        self.assertTrue(no_size["shown"], "the 2D size switch leaves the 3D info alone")
        self.assertFalse(no_info["shown"])
        self.assertIn("3D info", labels)
        self.assertIsNotNone(rate)
        self.assertGreater(rate, fps * 0.5)
        self.assertLess(rate, fps * 1.2)
        self.assertRegex(playing["text"], r"Frame rate: \d+\.\d fps")
        self.assertIn("Frame rate: - fps", stopped["text"])
        self.assertEqual(self.errors, [])
