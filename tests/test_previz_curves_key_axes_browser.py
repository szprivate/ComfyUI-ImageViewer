"""The 3D Curve Editor's tangent buttons and keys edited one curve at a time, in a real browser.

Sebastian 2026-12-17 (viewer issue #371): "create buttons in the Curve Editor(s) for the Tangent
modes (Smooth / Auto / Linear / etc)" and "Curve Editor needs to be able to also change / delete /
edit only ONE component of a key (eg ONLY rotate.x on the second key)".
js/imageViewer_previzCurvesInstance.js, js/imageViewer_scene3d.js (dropKeyAxes, shiftKeyAxes,
setKeyAxesEase).

Needs Playwright with a Chromium and node; skipped without them.
Run: python -m unittest tests.test_previz_curves_key_axes_browser
"""
import unittest

from tests import test_previz_curves_multiselect_browser as base

STATE = base.STATE


class CurveKeyAxesTests(base.CurveMultiSelectTests):
    for _name in [n for n in dir(base.CurveMultiSelectTests) if n.startswith("test_")]:
        locals()[_name] = None
    del _name

    def test_tangent_buttons_and_one_curve_of_a_key(self):
        pg = self._page()
        try:
            names = pg.evaluate("""() => [...window.__panel.curvesPanel.querySelectorAll('.curves-tan')]
                .map((b) => b.dataset.tangent)""")
            st = pg.evaluate(STATE)
            # X of the middle key alone: Linear lights up and is that curve's only.
            a = self._dot(st, 0, 10)
            pg.mouse.click(a["x"], a["y"])
            pg.locator(".curves-tan[data-tangent='linear']").first.click()
            lit = pg.evaluate("""() => [...window.__panel.curvesPanel.querySelectorAll('.curves-tan.on')]
                .map((b) => b.dataset.tangent)""")
            st = pg.evaluate(STATE)
            mid = st["keys"][1]
            # Delete: only X of that key goes; Y and Z keep their key at 10.
            a = self._dot(st, 0, 10)
            pg.mouse.click(a["x"], a["y"])
            pg.keyboard.press("Delete")
            st2 = pg.evaluate(STATE)
            # A double-click on Y's dot at 20 takes Y of that key away.
            b = self._dot(st2, 1, 20)
            pg.mouse.dblclick(b["x"], b["y"])
            st3 = pg.evaluate(STATE)
            undo = pg.evaluate("""async () => { const P = window.__panel; P.previzUndo ? P.previzUndo() : P.undo();
                await new Promise((r) => setTimeout(r, 100));
                return JSON.parse(JSON.stringify(P.previzSelectedItem().tracks.position)); }""")
        finally:
            pg.close()
        self.assertEqual(self.errors, [])
        self.assertEqual(names, ["smooth", "auto", "linear", "hold", "flat"])
        self.assertEqual(lit, ["linear"])
        self.assertEqual(mid["axEase"], ["linear", None, None])
        self.assertEqual(mid["ease"], "smooth")
        self.assertEqual([k["f"] for k in st2["keys"]], [0, 10, 20])
        self.assertEqual(st2["keys"][1].get("skip"), [0])
        self.assertNotIn((0, 10), [(d["axis"], d["f"]) for d in st2["dots"]])
        self.assertEqual(len(st2["dots"]), 8)
        self.assertEqual(st3["keys"][2].get("skip"), [1])
        self.assertEqual(len(st3["dots"]), 7)
        self.assertEqual(undo[2].get("skip"), None, "one undo step brings Y back")

    def test_a_flat_handle_on_one_curve_then_another_type_keeps_the_view_going(self):
        """Sebastian 2026-12-17: switching tangent types blacked the viewer out and changed nothing
        (a flat handle on X alone left holes in the key's handles, and reading it recursed without end)."""
        pg = self._page()
        try:
            for m in ["flat", "auto", "linear", "smooth"]:
                st = pg.evaluate(STATE)
                a = self._dot(st, 0, 10)
                pg.mouse.click(a["x"], a["y"])
                pg.locator(f".curves-tan[data-tangent='{m}']").first.click()
                pg.wait_for_timeout(100)
            mid = pg.evaluate(STATE)["keys"][1]
            pos = pg.evaluate("() => { const P = window.__panel; P.setFrame(5); return P.previzSelectedItem() && 1; }")
        finally:
            pg.close()
        self.assertEqual(self.errors, [])
        self.assertIsNone(mid.get("axEase"), "Smooth on X matches the key's own ease again")
        self.assertEqual(pos, 1)

    def test_the_parameter_curves_panel_has_the_tangent_buttons_too(self):
        pg = self._page()
        try:
            got = pg.evaluate("""async () => { const P = window.__panel; P.setPanelDocked('paramCurves', true);
                await new Promise((r) => setTimeout(r, 200));
                const h = P.paramCurvesPanel;
                return h ? [...h.querySelectorAll('.curves-tan')].map((b) => [b.dataset.tangent, b.disabled]) : null; }""")
        finally:
            pg.close()
        self.assertEqual(self.errors, [])
        self.assertEqual(got, [["smooth", True], ["auto", True], ["linear", True], ["hold", True]])


if __name__ == "__main__":
    unittest.main()
