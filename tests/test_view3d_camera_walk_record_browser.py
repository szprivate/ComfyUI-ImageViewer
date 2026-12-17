"""A camera's icon and frustum, and a camera animated with the walk tool, in a real browser.

The REAL viewer js against stubbed ComfyUI (tests/harness/tabs.html), driven with Playwright's keyboard
(Sebastian 2026-12-17):
  - a scene camera is drawn as a camera icon with its frustum; Icon Size, Frustum on / off and Frustum Size
    in Camera Properties change them;
  - walking (flying in a scene with no world), R records: the timeline runs and the selected camera is keyed
    every frame where the walk's eye was; R stops; one undo takes the take back; with nothing selected a new
    "Walk camera" gets the take.

Uses the scene of tests/test_view3d_duplicate_group_browser.py.
Run: python -m unittest tests.test_view3d_camera_walk_record_browser
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_view3d_duplicate_group_browser as base

GLYPH = """(id) => { const v = window.__panel._modelView(); const e = v._entries.get(id); const h = e.helper;
  const icon = h.children.find((c) => c.name === 'cameraicon'), fr = h.children.find((c) => c.name === 'camerafrustum');
  fr.geometry.computeBoundingBox();
  return { icon: icon.scale.x, frustum: fr.visible, depth: -fr.geometry.boundingBox.min.z,
           rows: [...window.__panel.container.querySelectorAll('.cb-row .cb-label')].map((l) => l.textContent) }; }"""

KEYS = """(id) => { const it = window.__panel.previzScene().items.find((i) => i.id === id);
  const k = (it && it.tracks && it.tracks.position) || [];
  return { n: k.length, eases: [...new Set(k.map((x) => x.ease))], first: k[0] || null, last: k[k.length - 1] || null,
           rot: ((it && it.tracks && it.tracks.rotation) || []).length }; }"""


@unittest.skipIf(base.sync_playwright is None or base.shutil.which("node") is None, "needs playwright and node")
class CameraWalkRecordTests(unittest.TestCase):
    setUpClass = classmethod(base.DuplicateGroupTests.setUpClass.__func__)
    tearDownClass = classmethod(base.DuplicateGroupTests.tearDownClass.__func__)
    _page = base.DuplicateGroupTests._page
    _hover_canvas = base.DuplicateGroupTests._hover_canvas

    def test_the_camera_is_an_icon_whose_sizes_and_frustum_are_its_own(self):
        pg = self._page()
        try:
            cid = pg.evaluate("""async () => { const P = window.__panel; const c = P.previzAddCamera();
                await P._modelView().whenLoaded(20000); P.previzSelect(c.id); return c.id; }""")
            before = pg.evaluate(GLYPH, cid)
            pg.evaluate("""() => { const P = window.__panel; P.previzSetChannel('iconSize', null, 3);
                P.previzSetChannel('frustumSize', null, 2); }""")
            bigger = pg.evaluate(GLYPH, cid)
            pg.evaluate("() => window.__panel.previzSetCameraDisplay('frustum', false)")
            hidden = pg.evaluate(GLYPH, cid)
            kept = pg.evaluate("""(id) => { const S = window.__panel.previzScene(); const it = S.items.find((i) => i.id === id);
                return { iconSize: it.iconSize, frustum: it.frustum, frustumSize: it.frustumSize }; }""", cid)
        finally:
            pg.close()
        self.assertTrue(before["frustum"])
        for label in ("Icon Size", "Frustum", "Frustum Size"):
            self.assertIn(label, before["rows"])
        self.assertAlmostEqual(bigger["icon"], before["icon"] * 3, places=5)
        self.assertAlmostEqual(bigger["depth"], before["depth"] * 2, places=4)
        self.assertFalse(hidden["frustum"])
        self.assertEqual(kept, {"iconSize": 3, "frustum": False, "frustumSize": 2})
        self.assertEqual(self.errors, [])

    def test_the_camera_icon_goes_with_cameras_not_curves(self):
        """Issue #379: switching Curves off in the Display menu leaves the camera icons; Cameras hides them."""
        pg = self._page()
        try:
            cid = pg.evaluate("""async () => { const P = window.__panel; const c = P.previzAddCamera();
                await P._modelView().whenLoaded(20000); return c.id; }""")
            seen = """(id) => { const v = window.__panel._modelView(); v._dispApply(v.activeCameraObject());
              const h = v._entries.get(id).helper, mask = v._dispMask();
              return h.children.filter((c) => c.name === 'cameraicon' || c.name === 'camerafrustum')
                .map((c) => !!(c.layers.mask & mask)); }"""
            on = pg.evaluate(seen, cid)
            pg.evaluate("() => window.__panel._modelView().setDisplayed('curves', false)")
            no_curves = pg.evaluate(seen, cid)
            pg.evaluate("() => { const v = window.__panel._modelView(); v.setDisplayed('curves', true); v.setDisplayed('cameras', false); }")
            no_cameras = pg.evaluate(seen, cid)
            pg.evaluate("() => window.__panel._modelView().setDisplayed('cameras', true)")
        finally:
            pg.close()
        self.assertEqual(on, [True, True])
        self.assertEqual(no_curves, [True, True], "the icon and frustum stay with Curves off")
        self.assertEqual(no_cameras, [False, False], "Cameras off hides them")
        self.assertEqual(self.errors, [])

    def test_r_while_walking_keys_the_camera_every_frame_and_undo_takes_it_back(self):
        pg = self._page()
        try:
            cid = pg.evaluate("""async () => { const P = window.__panel; const c = P.previzAddCamera(); c.name = 'Shot';
                await P._modelView().whenLoaded(20000); P.previzSelect(c.id); P.setFrame(0); return c.id; }""")
            self._hover_canvas(pg, 0.5, 0.5)
            self.assertTrue(pg.evaluate("() => window.__panel.previzWalkToggle()"))
            pg.keyboard.press("r")
            pg.wait_for_timeout(100)
            rec = pg.evaluate("""() => ({ on: window.__panel.previzWalkRecording(),
                text: window.__panel._modelView().ui.status.textContent })""")
            pg.keyboard.down("w")
            pg.wait_for_timeout(700)
            pg.keyboard.up("w")
            pg.keyboard.press("r")
            pg.wait_for_timeout(150)
            keys = pg.evaluate(KEYS, cid)
            still = pg.evaluate("() => ({ walking: window.__panel._modelView().walking, rec: window.__panel.previzWalkRecording() })")
            pg.evaluate("() => window.__panel.previzUndo()")
            undone = pg.evaluate(KEYS, cid)
            pg.keyboard.press("Escape")
            pg.wait_for_timeout(100)
            # Nothing selected: a new Walk camera takes the take, started straight from the menu's way in.
            pg.evaluate("() => { window.__panel.previzSelect(null); window.__panel.setFrame(0); }")
            self.assertTrue(pg.evaluate("() => window.__panel.previzWalkRecordToggle()"))
            pg.wait_for_timeout(300)
            pg.keyboard.press("Escape")
            pg.wait_for_timeout(150)
            made = pg.evaluate("""() => { const S = window.__panel.previzScene();
                const c = S.items.find((i) => i.name === 'Walk camera'); return c ? c.id : null; }""")
            made_keys = pg.evaluate(KEYS, made) if made else None
            rec_after = pg.evaluate("() => window.__panel.previzWalkRecording()")
        finally:
            pg.close()
        self.assertTrue(rec["on"], rec)
        self.assertIn("REC", rec["text"])
        self.assertGreaterEqual(keys["n"], 6, keys)
        self.assertEqual(keys["rot"], keys["n"])
        self.assertEqual(keys["eases"], ["linear"])
        self.assertEqual(keys["first"]["f"], 0)
        moved = sum((a - b) ** 2 for a, b in zip(keys["first"]["v"], keys["last"]["v"])) ** 0.5
        self.assertGreater(moved, 0.05, "the walk moved the camera")
        self.assertTrue(still["walking"] and not still["rec"], still)
        self.assertEqual(undone["n"], 0, "one undo takes the whole take back")
        self.assertIsNotNone(made)
        self.assertGreaterEqual(made_keys["n"], 2)
        self.assertFalse(rec_after)
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
