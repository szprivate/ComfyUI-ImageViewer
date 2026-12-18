"""Switching cameras from the Outliner, and splats after an edit, in a real browser.

Sebastian 2026-12-18:
- "switching to a camera via the outliner actually changes the position and orientation of the cam currently
  active in the viewport ... whenever a camera is switched, that should also change which camera name is
  displayed as active in the camera selection menu on the top right of the viewport". The switch itself was
  right; two things made it look wrong: the pane's label kept the old camera's name (only a layout change
  wrote it), and the History tile taken 0.4 s after any edit drew the hidden free camera's view into the
  visible canvas and left it there - the view jumped elsewhere as if the camera had moved.
- "whenever smth changes about, the splat that is displayed in the viewport changes to black, until the frame
  changes in the timeline": Spark builds and sorts the splats after the frame that asked for it and asks for
  another frame through onDirty, which the view did not listen to.

Needs Playwright with an installed browser and node; skipped without them.
Run: python -m unittest tests.test_view3d_camera_switch_browser
"""
import hashlib
import unittest

from tests import test_view3d_modeling_browser as base

CAMERAS = """async () => {
  const P = window.__panel, S = await import('/extensions/viewer/imageViewer_scene3d.js');
  const scene = P.previzScene();
  const a = S.makeCameraItem('Cam A', { position: [5, 1, 5], rotation: [0, 45, 0], fov: 40 });
  const b = S.makeCameraItem('Cam B', { position: [-5, 2, 3], rotation: [-10, -60, 0], fov: 30 });
  scene.items.push(a, b);
  await P.previzChanged({ reload: true });
  P.setPanelDocked('previz', true);
  P._previzRenderPanel();
  return { a: a.id, b: b.id };
}"""

STATE = """(ids) => {
  const P = window.__panel, v = P._modelView(), S = P.previzScene();
  const pose = (id) => { const i = S.items.find((x) => x.id === id); return [i.position, i.rotation]; };
  return { active: S.activeCamera || null, through: v.paneThroughId(),
           labels: [...v.root.querySelectorAll('.model-pane-label')].map((l) => l.textContent),
           a: pose(ids.a), b: pose(ids.b) };
}"""

SPLATS = """async () => {
  const P = window.__panel, v = P._modelView();
  const lib = await import('/imageviewer/lib/three/spark.module.js');
  v._sparkLib = lib; v._ensureSpark();
  const T = v.libs.THREE;
  const mesh = new lib.SplatMesh({ constructSplats: (splats) => {
    for (let i = 0; i < 200; i++) {
      const a = i * 0.7, r = 0.3 + (i % 10) * 0.05;
      splats.pushSplat(new T.Vector3(Math.cos(a) * r, (i % 20) * 0.05, Math.sin(a) * r),
        new T.Vector3(0.05, 0.05, 0.05), new T.Quaternion(), 0.9, new T.Color((i % 3) / 2, 0.5, 1 - (i % 3) / 2));
    }
  } });
  await mesh.initialized;
  mesh.userData.imageViewerSplat = true;
  v.scene.add(mesh);
  window.__splat = mesh;
  v.requestRender();
  await new Promise((r) => setTimeout(r, 600));
  // A slow sort, as a big splat's is: it ends well after the frame that asked for it.
  v._spark.sortDelay = 300;
  return true;
}"""


class CameraSwitchTests(base.ModelingTests):
    for _name in [n for n in dir(base.ModelingTests) if n.startswith("test_")]:
        locals()[_name] = None
    del _name

    def _look(self, pg, name):
        row = pg.locator(".previz-item", has=pg.locator(".previz-name", has_text=name)).first
        row.locator(".previz-look").click()
        pg.wait_for_timeout(300)

    def test_the_outliner_switches_the_camera_and_the_label_follows(self):
        pg, _ = self._page()
        try:
            ids = pg.evaluate(CAMERAS)
            pg.wait_for_timeout(300)
            start = pg.evaluate(STATE, ids)
            self._look(pg, "Cam A")
            on_a = pg.evaluate(STATE, ids)
            self._look(pg, "Cam B")
            on_b = pg.evaluate(STATE, ids)
            # The same in a split layout, in the pane in use.
            pg.evaluate("() => { const v = window.__panel._modelView(); v.setPaneLayout('quad'); }")
            pg.wait_for_timeout(200)
            self._look(pg, "Cam A")
            quad = pg.evaluate(STATE, ids)
        finally:
            pg.close()
        self.assertEqual(self.errors, [])
        self.assertEqual(on_a["active"], ids["a"])
        self.assertEqual(on_a["labels"][0], "Cam A ▾")
        self.assertEqual(on_b["active"], ids["b"])
        self.assertEqual(on_b["labels"][0], "Cam B ▾", "the label names the camera looked through now")
        self.assertIn("Cam A ▾", quad["labels"])
        for st in (on_a, on_b, quad):
            self.assertEqual(st["a"], start["a"], "switching moves no camera")
            self.assertEqual(st["b"], start["b"], "switching moves no camera")

    def test_the_history_tile_leaves_the_view_as_it_was(self):
        pg, _ = self._page()
        try:
            ids = pg.evaluate(CAMERAS)
            self._look(pg, "Cam A")
            pg.wait_for_timeout(300)
            canvas = pg.locator(".model-stage canvas").first
            before = hashlib.md5(canvas.screenshot()).hexdigest()
            url = pg.evaluate("() => window.__panel._modelView().captureThumbnail(256)")
            pg.wait_for_timeout(300)
            after = hashlib.md5(canvas.screenshot()).hexdigest()
            st = pg.evaluate(STATE, ids)
        finally:
            pg.close()
        self.assertEqual(self.errors, [])
        self.assertTrue(str(url).startswith("data:image/png"))
        self.assertEqual(before, after, "the tile is not left on screen in place of the view")
        self.assertEqual(st["active"], ids["a"])

    def test_splats_are_drawn_again_once_spark_has_sorted_them(self):
        pg, _ = self._page()
        try:
            pg.evaluate(SPLATS)
            # An edit: the splat moves; one frame is asked for, Spark sorts after it.
            pg.evaluate("() => { const v = window.__panel._modelView(); window.__splat.position.x += 0.3;"
                        " window.__splat.updateMatrixWorld(); v.requestRender(); }")
            pg.wait_for_timeout(1500)
            st = pg.evaluate("""() => { const v = window.__panel._modelView();
                return { dirty: v._spark.dirty, sorting: v._spark.sorting, active: v._spark.activeSplats }; }""")
            # Nothing new for Spark: no frames are drawn for nothing.
            idle = pg.evaluate("""async () => { const v = window.__panel._modelView(); let n = 0;
                const t = v._tick.bind(v); v._tick = () => { n++; t(); };
                await new Promise((r) => setTimeout(r, 800)); v._tick = t; return n; }""")
        finally:
            pg.close()
        self.assertEqual(self.errors, [])
        self.assertFalse(st["sorting"])
        self.assertFalse(st["dirty"], "the view drew the splats again once Spark was done with them")
        self.assertEqual(st["active"], 200)
        self.assertLessEqual(idle, 1)


if __name__ == "__main__":
    unittest.main()
