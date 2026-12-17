"""Leaving the walk keeps the view where the walk ended, in a real browser.

The REAL viewer js against stubbed ComfyUI (tests/harness/tabs.html), driven with Playwright's keyboard
(Sebastian 2026-12-17):
  - walk forward with W, Esc: the perspective view still stands where the walk ended (it used to go back to
    the default Perspective camera's old place), and the default camera item in the scene says so;
  - while walking, the keys line sits at the top of the view, not over the middle of it.

Uses the scene of tests/test_view3d_duplicate_group_browser.py.
Run: python -m unittest tests.test_view3d_walk_keep_browser
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_view3d_duplicate_group_browser as base

POSE = """() => { const p = window.__panel, v = p._modelView();
  const c = v.activeCameraObject(); c.updateMatrixWorld(true);
  const e = c.matrixWorld.elements;
  const def = p.previzScene().items.find((i) => i.kind === 'camera' && i.view === 'persp');
  return { pos: [e[12], e[13], e[14]], fwd: [-e[8], -e[9], -e[10]], free: c === v.camera,
           item: def ? def.position.slice() : null, active: p.previzScene().activeCamera || null }; }"""

STATUS = """() => { const v = window.__panel._modelView();
  const s = v.ui.status.getBoundingClientRect(), st = v.stage.getBoundingClientRect();
  return { shown: getComputedStyle(v.ui.status).display !== 'none', text: v.ui.status.textContent,
           top: s.top - st.top, mid: st.height / 2, height: s.height }; }"""


@unittest.skipIf(base.sync_playwright is None or base.shutil.which("node") is None, "needs playwright and node")
class WalkKeepTests(unittest.TestCase):
    setUpClass = classmethod(base.DuplicateGroupTests.setUpClass.__func__)
    tearDownClass = classmethod(base.DuplicateGroupTests.tearDownClass.__func__)
    _page = base.DuplicateGroupTests._page
    _hover_canvas = base.DuplicateGroupTests._hover_canvas

    def test_leaving_the_walk_keeps_where_it_ended_and_the_keys_sit_at_the_top(self):
        pg = self._page()
        try:
            before = pg.evaluate(POSE)
            self._hover_canvas(pg, 0.5, 0.5)
            self.assertTrue(pg.evaluate("() => window.__panel._modelView().walkEnter()"))
            status = pg.evaluate(STATUS)
            pg.keyboard.down("w")
            pg.wait_for_timeout(700)
            pg.keyboard.up("w")
            pg.wait_for_timeout(100)
            walked = pg.evaluate("""() => { const c = window.__panel._modelView().camera; c.updateMatrixWorld(true);
                const e = c.matrixWorld.elements; return [e[12], e[13], e[14]]; }""")
            pg.keyboard.press("Escape")
            pg.wait_for_timeout(200)
            after = pg.evaluate(POSE)
            walking = pg.evaluate("() => window.__panel._modelView().walking")
        finally:
            pg.close()
        self.assertFalse(walking)
        self.assertTrue(status["shown"] and status["text"].startswith("Walking"), status)
        self.assertLess(status["top"] + status["height"], status["mid"], "the keys line is in the upper half")
        moved = sum((a - b) ** 2 for a, b in zip(walked, before["pos"])) ** 0.5
        self.assertGreater(moved, 0.05, "the walk moved")
        # Seen from where the walk ended, through the default Perspective camera, which the scene keeps.
        for a, b in zip(after["pos"], walked):
            self.assertAlmostEqual(a, b, places=3)
        self.assertFalse(after["free"])
        for a, b in zip(after["item"], walked):
            self.assertAlmostEqual(a, b, places=3)
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
