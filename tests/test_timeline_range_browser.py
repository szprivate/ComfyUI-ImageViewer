"""The Timeline's in and out on a Mac, in a real browser (Sebastian 2026-12-18).

"In Safari, Ctrl-clicking on the Timeline is bringing up Safari's right click menu. This makes it hard to
set in- and outs for the playback range ... also add a right-click menu for the Timeline, that allows me to
set and remove in- and out point." js/imageViewer_timelineRange.js, setupTimelineEvents in
js/imageViewer_mixinPlayback.js.

The page is made to say it runs on a Mac. Chromium on Linux sends no `contextmenu` for a Ctrl-click, so the
test sends the one Safari sends right after the press.

Needs Playwright with an installed browser and node; skipped without them.
Run: python -m unittest tests.test_timeline_range_browser
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_view3d_duplicate_group_browser as base

MAC = "Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' });"

SETUP = """() => { const P = window.__panel;
  P.getTimelineBounds = () => ({ min: 0, max: 100 });
  P.applyTimelineBounds(); P.playbackRange = null; P.updateRangeOverlay();
  window.__pageMenus = 0;
  // What the page (Safari's menu) would get: a contextmenu nobody stopped.
  document.addEventListener('contextmenu', (e) => { if (!e.defaultPrevented) window.__pageMenus++; });
}"""

BOX = """() => { const r = window.__panel.shadowRoot.getElementById('timeline-container').getBoundingClientRect();
  return { x: r.left, y: r.top + r.height / 2, w: r.width }; }"""

# Safari's contextmenu right after a Ctrl press, on the range input under the pointer.
SAFARI_MENU = """([x, y]) => { const el = window.__panel.shadowRoot.getElementById('timeline');
  const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true,
      ctrlKey: true, button: 0, clientX: x, clientY: y });
  el.dispatchEvent(ev); return ev.defaultPrevented; }"""

RANGE = "() => window.__panel.playbackRange && [window.__panel.playbackRange.start, window.__panel.playbackRange.end]"
MENU = "() => [...window.__panel.container.querySelectorAll('.previz-menu .previz-menu-item')].map((b) => b.textContent)"


@unittest.skipIf(base.sync_playwright is None or base.shutil.which("node") is None, "needs playwright and node")
class TimelineRangeTests(unittest.TestCase):
    setUpClass = classmethod(base.DuplicateGroupTests.setUpClass.__func__)
    tearDownClass = classmethod(base.DuplicateGroupTests.tearDownClass.__func__)

    def _page(self):
        ctx = self.browser.new_context(viewport={"width": 1600, "height": 1000})
        ctx.add_init_script(MAC)
        pg = ctx.new_page()
        self.errors = []
        pg.on("pageerror", lambda e: self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
        pg.evaluate(SETUP)
        return pg

    def test_marks_use_playhead_only_over_timeline(self):
        pg = self._page()
        try:
            b = pg.evaluate(BOX)
            pg.mouse.move(b["x"] + b["w"] * .2, b["y"])
            pg.evaluate("() => window.__panel.currentFrame = 30")
            pg.keyboard.press("i")
            pg.mouse.move(b["x"] + b["w"] * .8, b["y"])
            pg.evaluate("() => window.__panel.currentFrame = 70")
            pg.keyboard.press("o")
            self.assertEqual(pg.evaluate(RANGE), [30, 70])
            pg.keyboard.press("Shift+i")
            pg.mouse.move(0, 0)
            pg.keyboard.press("i")
            self.assertEqual(pg.evaluate(RANGE), [30, 70])
            self.assertFalse(self.errors)
        finally:
            pg.context.close()

    def _pick(self, pg, x, y, label):
        pg.mouse.click(x, y, button="right")
        pg.wait_for_timeout(50)
        rows = pg.evaluate(MENU)
        row = next(r for r in rows if r.startswith(label))
        pg.evaluate("(t) => [...window.__panel.container.querySelectorAll('.previz-menu .previz-menu-item')].find((b) => b.textContent === t).click()", row)
        pg.wait_for_timeout(50)
        return rows

    def test_ctrl_drag_on_a_mac_gets_no_menu_and_the_right_click_menu_sets_and_clears(self):
        pg = self._page()
        try:
            b = pg.evaluate(BOX)
            at = lambda share: b["x"] + b["w"] * share
            # Ctrl-drag from 20 % to 60 %, with Safari's contextmenu after the press.
            pg.mouse.move(at(0.2), b["y"])
            pg.keyboard.down("Control")
            pg.mouse.down()
            stopped = pg.evaluate(SAFARI_MENU, [at(0.2), b["y"]])
            pg.mouse.move(at(0.4), b["y"])
            pg.mouse.move(at(0.6), b["y"])
            pg.mouse.up()
            pg.keyboard.up("Control")
            dragged = pg.evaluate(RANGE)
            menus_after_drag = pg.evaluate(MENU)
            page_menus = pg.evaluate("() => window.__pageMenus")
            # Right-click: the menu, then set the out at 80 %.
            rows = self._pick(pg, at(0.8), b["y"], "Set out here")
            out_set = pg.evaluate(RANGE)
            self._pick(pg, at(0.5), b["y"], "Clear in")
            in_cleared = pg.evaluate(RANGE)
            pg.evaluate("() => { window.__panel.currentFrame = 30; }")
            self._pick(pg, at(0.9), b["y"], "Set in at the playhead")
            at_head = pg.evaluate(RANGE)
            self._pick(pg, at(0.5), b["y"], "Clear in and out")
            cleared = pg.evaluate(RANGE)
            shown = pg.evaluate("() => getComputedStyle(window.__panel.shadowRoot.getElementById('timeline-range')).display")
            pg.mouse.click(at(0.5), b["y"], button="right")
            pg.wait_for_timeout(50)
            off = pg.evaluate("() => [...window.__panel.container.querySelectorAll('.previz-menu .previz-menu-item.off')].map((b) => b.textContent)")
        finally:
            pg.close()
        self.assertEqual(self.errors, [])
        self.assertTrue(stopped, "Safari's menu after a Ctrl press is stopped")
        self.assertEqual(page_menus, 0)
        self.assertEqual(menus_after_drag, [], "no menu of the viewer's after a Ctrl-drag either")
        self.assertEqual(dragged, [20, 60])
        self.assertEqual(rows[:2], ["Set in here (frame 80)", "Set out here (frame 80)"])
        self.assertEqual(out_set, [20, 80])
        self.assertEqual(in_cleared, [0, 80])
        self.assertEqual(at_head, [30, 80])
        self.assertIsNone(cleared)
        self.assertEqual(shown, "none")
        self.assertEqual(off, ["Clear in", "Clear out", "Clear in and out"])


if __name__ == "__main__":
    unittest.main()
