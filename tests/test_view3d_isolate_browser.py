"""Solo selection (Ctrl+1) in the 3D space, in a real browser.

The REAL viewer js against stubbed ComfyUI (tests/harness/tabs.html), driven with Playwright's keyboard and mouse:
  - Ctrl+1 over the view with A selected leaves only A drawn: B's meshes go onto the solo layer, which the view's
    camera does not look at, and a click where B is picks nothing; the badge says so;
  - a soloed group shows what is under it;
  - Ctrl+1 again, or a click on the badge, shows everything again; the scene itself never changes.

Uses the scene of tests/test_view3d_duplicate_group_browser.py (A, and B inside group G).
Run: python -m unittest tests.test_view3d_isolate_browser
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_view3d_duplicate_group_browser as base

# Per item: is any of its meshes seen by the view's camera?
SEEN = """(ids) => { const v = window.__panel._modelView();
  const cam = v.activeCameraObject(); const out = {};
  for (const [k, id] of Object.entries(ids)) {
    let seen = false; v._entries.get(id).root.traverse((o) => { if (o.isMesh && o.layers.test(cam.layers)) seen = true; });
    out[k] = seen;
  }
  const b = v.stage.querySelector('.model-iso-badge');
  out.badge = b && b.style.display !== 'none' ? b.textContent : null;
  out.isolated = v.isolatedIds();
  return out; }"""

FRAME = "() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))"


@unittest.skipIf(base.sync_playwright is None or base.shutil.which("node") is None, "needs playwright and node")
class IsolateTests(unittest.TestCase):
    setUpClass = classmethod(base.DuplicateGroupTests.setUpClass.__func__)
    tearDownClass = classmethod(base.DuplicateGroupTests.tearDownClass.__func__)
    _page = base.DuplicateGroupTests._page
    _hover_canvas = base.DuplicateGroupTests._hover_canvas

    def _seen(self, pg):
        pg.evaluate(FRAME)
        return pg.evaluate(SEEN, {"a": self.ids["a"], "b": self.ids["b"]})

    def test_ctrl_1_solos_the_selection_and_again_shows_everything(self):
        pg = self._page()
        try:
            before = self._seen(pg)
            json0 = pg.evaluate("() => JSON.stringify(window.__panel.previzScene().items)")
            pg.evaluate("(ids) => window.__panel.previzSelectMany([ids.a], 'replace')", self.ids)
            self._hover_canvas(pg, 0.5, 0.9)
            pg.keyboard.press("Control+1")
            solo = self._seen(pg)
            # A click on B picks nothing while it is hidden.
            b = pg.evaluate(base.WHERE, self.ids["b"])
            pg.mouse.click(b["x"], b["y"])
            pg.wait_for_timeout(200)
            picked = pg.evaluate("() => window.__panel.previzSelectedIds()")
            json1 = pg.evaluate("() => JSON.stringify(window.__panel.previzScene().items)")
            self._hover_canvas(pg, 0.5, 0.9)
            pg.keyboard.press("Control+1")
            back = self._seen(pg)
            # A group soloed shows what it holds; the badge shows everything again.
            pg.evaluate("(ids) => window.__panel.previzSelectMany([ids.g], 'replace')", self.ids)
            pg.evaluate("() => window.__panel.previzIsolateToggle()")
            group = self._seen(pg)
            pg.click(".model-iso-badge")
            badge_off = self._seen(pg)
        finally:
            pg.close()
        self.assertEqual((before["a"], before["b"], before["badge"]), (True, True, None))
        self.assertEqual((solo["a"], solo["b"]), (True, False))
        self.assertEqual(solo["isolated"], [self.ids["a"]])
        self.assertIn("Solo: 1 selected item", solo["badge"])
        self.assertNotIn(self.ids["b"], picked, "a hidden item cannot be picked")
        self.assertEqual(json0, json1, "the scene is not changed")
        self.assertEqual((back["a"], back["b"], back["isolated"], back["badge"]), (True, True, None, None))
        self.assertEqual((group["a"], group["b"]), (False, True))
        self.assertEqual((badge_off["a"], badge_off["b"], badge_off["isolated"]), (True, True, None))
        self.assertEqual(self.errors, [])


    def test_alt_b_goes_through_the_backgrounds(self):
        pg = self._page()
        try:
            got = []
            for _ in range(3):
                self._hover_canvas(pg, 0.5, 0.9)
                pg.keyboard.press("Alt+b")
                pg.wait_for_timeout(100)
                got.append(pg.evaluate("() => window.__panel._modelView().backdrop()"))
            # A Mac's Option+B arrives as "∫"; the letter key counts.
            self._hover_canvas(pg, 0.5, 0.9)
            pg.evaluate("""() => window.dispatchEvent(new KeyboardEvent('keydown',
                {key: '\u222b', code: 'KeyB', altKey: true, bubbles: true}))""")
            pg.wait_for_timeout(100)
            got.append(pg.evaluate("() => window.__panel._modelView().backdrop()"))
        finally:
            pg.close()
        self.assertEqual(got, ["black", "gradient", "grey", "black"])


if __name__ == "__main__":
    unittest.main()
