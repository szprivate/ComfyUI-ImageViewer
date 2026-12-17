"""The timeline's keys: every selected item's ticks, and next / previous key by button and , / . keys.

Sebastian 2026-12-17 (viewer issue #371): "add 'Jump to next key' / 'Jump to last key' button to the
Timeline (Hotkeys: ',' / '.')" and "when multiple objects with keys are selected, the key ticks of ALL
the keys on ALL the selected objects should be displayed in the Timeline".
js/imageViewer_keyJump.js, js/imageViewer_mixinPreviz.js _previzRenderTicks.

Needs Playwright with an installed browser and node; skipped without them.
Run: python -m unittest tests.test_timeline_keys_browser
"""
import unittest

from tests import test_view3d_modeling_browser as base

KEYS = """async (ids) => {
  const P = window.__panel;
  const S = await import('/extensions/viewer/imageViewer_scene3d.js');
  const sc = P.previzScene();
  const a = sc.items.find((i) => i.id === ids.box), b = sc.items.find((i) => i.id === ids.shape);
  S.setKeyframe(a, 'position', 5, [0, 0, 0]); S.setKeyframe(a, 'position', 30, [1, 0, 0]);
  S.setKeyframe(b, 'position', 12, [-3, 0, 0]); S.setKeyframe(b, 'position', 40, [-3, 1, 0]);
  await P.previzChanged({ reload: true });
  P.setFrame(0);
}"""

TICKS = """() => [...window.__panel.container.querySelectorAll('#kf-ticks .kf-tick')].map((t) => Number(t.dataset.frame))"""
FRAME = "() => Math.round(window.__panel.currentFrame)"


class TimelineKeysTests(base.ModelingTests):
    for _name in [n for n in dir(base.ModelingTests) if n.startswith("test_")]:
        locals()[_name] = None
    del _name

    def test_ticks_of_every_selected_item_and_jumping_between_them(self):
        pg, ids = self._page()
        try:
            pg.evaluate(KEYS, ids)
            pg.evaluate(f"() => window.__panel.previzSelect('{ids['box']}')")
            one = pg.evaluate(TICKS)
            pg.evaluate(f"() => window.__panel.previzSelect('{ids['shape']}', {{ add: true }})")
            both = pg.evaluate(TICKS)
            # The buttons beside the frame steps.
            pg.click("#k-next")
            f1 = pg.evaluate(FRAME)
            pg.click("#k-next")
            f2 = pg.evaluate(FRAME)
            # . and , over the viewer.
            self._hover_view(pg)
            pg.keyboard.press(".")
            f3 = pg.evaluate(FRAME)
            pg.keyboard.press(".")
            f4 = pg.evaluate(FRAME)
            pg.keyboard.press(".")          # no key after the last: stays
            f5 = pg.evaluate(FRAME)
            pg.keyboard.press(",")
            f6 = pg.evaluate(FRAME)
            pg.click("#k-prev")
            f7 = pg.evaluate(FRAME)
            # A double-click on a tick deletes that frame's keys on every selected item.
            pg.evaluate("() => window.__panel.setFrame(30)")
            pg.dblclick("#kf-ticks .kf-tick[data-frame='30']")
            pg.wait_for_timeout(100)
            after = pg.evaluate(TICKS)
        finally:
            pg.close()
        self.assertEqual(self.errors, [])
        self.assertEqual(sorted(one), [5, 30])
        self.assertEqual(sorted(both), [5, 12, 30, 40])
        self.assertEqual([f1, f2, f3, f4, f5, f6, f7], [5, 12, 30, 40, 40, 30, 12])
        self.assertEqual(sorted(after), [5, 12, 40])


if __name__ == "__main__":
    unittest.main()
