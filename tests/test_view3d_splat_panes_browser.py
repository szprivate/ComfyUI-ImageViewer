"""Gaussian splats in several 3D panes, in a real browser.

Sebastian 2026-12-17 (viewer issue #371): "when two or more 3d panes are displaying a gaussian splat,
that splat flickers a lot (which doesn't happen with just one 3d panel)". Spark sorted the splats for
whichever pane drew first in a frame and every pane drew with that order; now each pane has its own
SparkRenderer (js/imageViewer_view3dPanes.js _paneSparkOn), visible only while its pane draws, so each
is sorted for its own camera.

Needs Playwright with an installed browser and node; skipped without them.
Run: python -m unittest tests.test_view3d_splat_panes_browser
"""
import unittest

from tests import test_view3d_modeling_browser as base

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
  return true;
}"""

STATE = """() => {
  const v = window.__panel._modelView(), T = v.libs.THREE;
  const sparks = []; v.scene.traverse((o) => { if (o.isMesh && o.constructor && o.constructor.name === 'SparkRenderer' || (o.name || '').startsWith('imageviewer-spark')) sparks.push(o); });
  const rects = v._paneRects().filter((p) => p.w >= 2 && p.h >= 2);
  const first = v._paneSparkFirst();
  const rows = rects.map((p) => {
    const s = p.slot === first ? v._spark : v._paneSparks.get(p.slot);
    const cam = v._paneCamera(p.kind); const at = cam.getWorldPosition(new T.Vector3());
    return { slot: p.slot, has: !!s, sorted: s ? s.sortedCenter.distanceTo(at) : null, visible: s ? s.visible : null };
  });
  return { n: new Set(sparks).size, rows, mainVisible: v._spark.visible };
}"""


class SplatPaneTests(base.ModelingTests):
    for _name in [n for n in dir(base.ModelingTests) if n.startswith("test_")]:
        locals()[_name] = None
    del _name

    def test_each_pane_sorts_the_splats_for_its_own_camera(self):
        pg, ids = self._page()
        try:
            pg.evaluate(SPLATS)
            pg.evaluate("() => window.__panel._modelView().setPaneLayout('quad')")
            for _ in range(20):
                pg.evaluate("() => { const v = window.__panel._modelView(); v.requestRender(); }")
                pg.wait_for_timeout(100)
            quad = pg.evaluate(STATE)
            pg.evaluate("() => window.__panel._modelView().setPaneLayout('single')")
            pg.wait_for_timeout(300)
            single = pg.evaluate("""() => { const v = window.__panel._modelView();
                let n = 0; v.scene.traverse((o) => { if ((o.name || '').startsWith('imageviewer-spark')) n++; });
                return { n, visible: v._spark.visible }; }""")
        finally:
            pg.close()
        self.assertEqual(self.errors, [])
        self.assertEqual(quad["n"], 4, quad)
        self.assertTrue(quad["mainVisible"], "the view's own Spark is shown again after the panes drew")
        for row in quad["rows"]:
            self.assertTrue(row["has"], row)
            self.assertLess(row["sorted"], 1e-3, f"pane {row['slot']} sorted for its own camera: {row}")
        self.assertEqual(single, {"n": 1, "visible": True})


if __name__ == "__main__":
    unittest.main()
