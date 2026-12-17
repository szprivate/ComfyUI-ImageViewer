"""Playback speed, in a real browser (Sebastian 2026-12-17, issue #379; Maya's Playback speed).

On a 3D tab's timeline: real-time x 1 (the default) keeps to the frame rate by the clock, x 0.5 plays at
half of it, and "every frame" shows each frame in turn (no frame skipped) even when drawing is slowed.

Uses the scene of tests/test_view3d_duplicate_group_browser.py.
Run: python -m unittest tests.test_playback_speed_browser
"""
import os
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_view3d_duplicate_group_browser as base

# Plays for `ms` and answers how far the playhead got and every frame it showed.
RUN = """async ([speed, ms, slow]) => { const P = window.__panel;
  P.setPlaybackSpeed(speed); P.stop(); P.setFrame(0);
  const seen = [];
  const orig = P.setFrame.bind(P);
  P.setFrame = (f) => { seen.push(f); orig(f);
    if (slow) { const t = performance.now(); while (performance.now() - t < slow) {} } };
  P.play();
  await new Promise((r) => setTimeout(r, ms));
  P.stop(); P.setFrame = orig;
  return { seen, fps: P.fps }; }"""


@unittest.skipIf(base.sync_playwright is None or base.shutil.which("node") is None, "needs playwright and node")
class PlaybackSpeedTests(unittest.TestCase):
    setUpClass = classmethod(base.DuplicateGroupTests.setUpClass.__func__)
    tearDownClass = classmethod(base.DuplicateGroupTests.tearDownClass.__func__)
    _page = base.DuplicateGroupTests._page

    def test_real_time_half_speed_and_every_frame(self):
        pg = self._page()
        try:
            pg.evaluate("""async () => { const P = window.__panel; P.previzAddPrimitive('box');
                await P._modelView().whenLoaded(20000);
                P.getTimelineBounds = () => ({ min: 0, max: 1000 }); P.fps = 24; }""")
            default = pg.evaluate("() => window.__panel.playbackSpeed()")
            options = pg.evaluate("() => [...window.__panel.shadowRoot.getElementById('speed-sel').options].map((o) => o.value)")
            rt = pg.evaluate(RUN, ["1", 1500, 0])
            half = pg.evaluate(RUN, ["0.5", 1500, 0])
            # Drawing slowed to ~80 ms a frame: real-time drops frames, every frame shows each one.
            rt_slow = pg.evaluate(RUN, ["1", 1500, 80])
            every_slow = pg.evaluate(RUN, ["every", 1500, 80])
            kept = pg.evaluate("() => localStorage.getItem('imageviewer.viewer.playbackSpeed')")
        finally:
            pg.close()
        self.assertEqual(default, "1")
        self.assertEqual(options, ["every", "1", "0.5"])
        last = lambda r: r["seen"][-1]
        self.assertAlmostEqual(last(rt), 36, delta=6, msg="1.5 s at 24 fps")
        self.assertAlmostEqual(last(half), 18, delta=4, msg="half speed")
        self.assertAlmostEqual(last(rt_slow), 36, delta=8, msg="real-time keeps to the clock")
        gaps = [b - a for a, b in zip(rt_slow["seen"][1:], rt_slow["seen"][2:])]
        self.assertTrue(any(g > 1 for g in gaps), "real-time drops frames when slow")
        steps = [b - a for a, b in zip(every_slow["seen"][1:], every_slow["seen"][2:])]
        self.assertTrue(all(g == 1 for g in steps), f"every frame in turn: {every_slow['seen']}")
        self.assertLess(last(every_slow), 25, "every frame falls behind the clock")
        self.assertEqual(kept, "every")
        self.assertEqual(self.errors, [])
