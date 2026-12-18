"""The Curve Editor unlocks a key's tangent handles so a drag changes their length, in a real browser.

Sebastian 2026-12-18: "there's no way to unlock the tangents in the curve editor, to change their
lengths". js/imageViewer_previzCurvesInstance.js (the Free tangent length button, the handle drag),
js/imageViewer_scene3d.js (`wi` / `wo`, `free`). The Comp's Curve Editor is the same instance.

Needs Playwright with a Chromium and node; skipped without them.
Run: python -m unittest tests.test_previz_curves_tangent_length_browser
"""
import unittest

from tests import test_previz_curves_multiselect_browser as base

STATE = base.STATE

TANS = """() => [...window.__panel.curvesPanel.querySelectorAll('.kf-tan')].map((d) => {
  const r = d.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, free: d.classList.contains('free') };
})"""


class CurveTangentLengthTests(base.CurveMultiSelectTests):
    for _name in [n for n in dir(base.CurveMultiSelectTests) if n.startswith("test_")]:
        locals()[_name] = None
    del _name

    def test_a_free_key_handle_drag_changes_its_length(self):
        pg = self._page()
        try:
            st = pg.evaluate(STATE)
            a = self._dot(st, 1, 10)
            pg.mouse.click(a["x"], a["y"])
            locked = pg.evaluate(TANS)
            # A locked handle: a drag turns it, its length stays the usual.
            out = max(locked, key=lambda t: t["x"])
            pg.mouse.move(out["x"], out["y"])
            pg.mouse.down()
            pg.mouse.move(out["x"] + 60, out["y"] - 10, steps=4)
            pg.mouse.up()
            k_locked = pg.evaluate(STATE)["keys"][1]
            # Unlock: the button lights, the handles turn square.
            pg.locator(".curves-tan-free").first.click()
            lit = pg.evaluate("() => window.__panel.curvesPanel.querySelector('.curves-tan-free').classList.contains('on')")
            free = pg.evaluate(TANS)
            out = max(free, key=lambda t: t["x"])
            g = st["graph"]
            # Drag the outgoing handle most of the way to the next key (frame 20).
            pg.mouse.move(out["x"], out["y"])
            pg.mouse.down()
            target = g["l"] + (a["x"] - g["l"]) + (self._dot(st, 1, 20)["x"] - a["x"]) * 0.8
            pg.mouse.move(target, out["y"], steps=6)
            pg.mouse.up()
            k_free = pg.evaluate(STATE)["keys"][1]
            y15 = pg.evaluate("() => window.__panel.previzSelectedItem() && 1")
            after = pg.evaluate(TANS)
            # Lock again: the length stays; a double-click on a handle puts the ease back.
            pg.locator(".curves-tan-free").first.click()
            k_relocked = pg.evaluate(STATE)["keys"][1]
            h = max(pg.evaluate(TANS), key=lambda t: t["x"])
            pg.mouse.dblclick(h["x"], h["y"])
            k_reset = pg.evaluate(STATE)["keys"][1]
            undo = pg.evaluate("""async () => { const P = window.__panel; P.previzUndo ? P.previzUndo() : P.undo();
                await new Promise((r) => setTimeout(r, 100));
                return JSON.parse(JSON.stringify(P.previzSelectedItem().tracks.position[1])); }""")
        finally:
            pg.close()
        self.assertEqual(self.errors, [])
        self.assertEqual(y15, 1)
        self.assertIsNone(k_locked.get("wo"), "a locked handle keeps its length")
        self.assertIsNotNone(k_locked.get("to"))
        self.assertTrue(lit)
        self.assertTrue(all(t["free"] for t in free))
        self.assertTrue(k_free.get("free"))
        self.assertIsNotNone(k_free.get("wo"))
        self.assertGreater(k_free["wo"][1], 6.5, "about 8 frames long")
        self.assertLess(k_free["wo"][1], 9.5)
        self.assertIsNone(k_free["wo"][0], "only the dragged curve's handle")
        self.assertGreater(max(t["x"] for t in after), out["x"] + 20, "the handle is drawn as long as it is")
        self.assertIsNone(k_relocked.get("free"))
        self.assertEqual(k_relocked.get("wo"), k_free["wo"])
        self.assertIsNone(k_reset.get("wo"))
        self.assertIsNone(k_reset.get("to"))
        self.assertEqual(undo.get("wo"), k_free["wo"], "one undo step brings the length back")


if __name__ == "__main__":
    unittest.main()
