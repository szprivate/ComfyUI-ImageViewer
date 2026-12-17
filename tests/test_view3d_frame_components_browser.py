"""F frames the selected mesh components while a mesh is edited, in a real browser.

Sebastian 2026-12-17 (viewer issue #371): "Pressing F when mesh components (eg a face, or
vertices) are selected should focus the current camera on these components (if no components
are selected, this should focus on the object that is currently edited)".
js/imageViewer_view3dTools.js frameMeshSelection / frameBox, js/imageViewer_previzHotkeys.js previzFKey.

Needs Playwright with an installed browser and node; skipped without them.
Run: python -m unittest tests.test_view3d_frame_components_browser
"""
import unittest

from tests import test_view3d_modeling_browser as base

CENTRE = """() => { const v = window.__panel._modelView(); const t = v.controls.target;
  const c = v.activeCameraObject().position; return { t: [t.x, t.y, t.z], d: c.distanceTo(t) }; }"""


class FrameComponentsTests(base.ModelingTests):
    for _name in [n for n in dir(base.ModelingTests) if n.startswith("test_")]:
        locals()[_name] = None
    del _name

    def test_f_frames_the_selected_components_else_the_edited_mesh(self):
        pg, ids = self._page()
        box = ids["box"]
        try:
            # Move the box away from the origin so its centre is not the view's.
            pg.evaluate(f"""async () => {{ const P = window.__panel;
                P.previzScene().items.find((i) => i.id === '{box}').position = [2, 0, 0];
                await P.previzChanged({{ reload: true }}); P.previzSelect('{box}');
                P._modelView().meshEditBegin('{box}', 'vertex'); }}""")
            pg.wait_for_timeout(150)
            # Nothing selected: F frames the mesh being edited.
            self._hover_view(pg)
            pg.keyboard.press("f")
            pg.wait_for_timeout(100)
            whole = pg.evaluate(CENTRE)
            # One vertex selected (the highest +X +Y +Z corner): F frames it, much closer.
            vid = pg.evaluate(f"""() => {{ const it = window.__panel.previzScene().items.find((i) => i.id === '{box}');
                let best = 0, bs = -1e9; for (let i = 0; i < it.mesh.v.length / 3; i++) {{
                  const s = it.mesh.v[i*3] + it.mesh.v[i*3+1] + it.mesh.v[i*3+2]; if (s > bs) {{ bs = s; best = i; }} }}
                window.__panel._modelView().meshEditSetSelection([best], 'replace'); return best; }}""")
            pg.keyboard.press("f")
            pg.wait_for_timeout(100)
            vert = pg.evaluate(CENTRE)
            # A face: the top one (every corner at the top), picked as the face mode's selection.
            pg.evaluate(f"""() => {{ const v = window.__panel._modelView();
                const it = window.__panel.previzScene().items.find((i) => i.id === '{box}');
                const f = it.mesh.f; let fi = 0, top = -1;
                for (let i = 0; i < f.length; fi++) {{ const n = f[i]; const vs = f.slice(i + 1, i + 1 + n);
                  if (vs.every((k) => Math.abs(it.mesh.v[k*3+1] - 0.5) < 1e-6)) top = fi; i += n + 1; }}
                v.meshEditSetSelection([top], 'replace', 'face'); }}""")
            self._hover_view(pg)
            pg.keyboard.press("f")
            pg.wait_for_timeout(100)
            face = pg.evaluate(CENTRE)
            editing = pg.evaluate("() => window.__panel._modelView().meshEditing()")
        finally:
            pg.close()
        self.assertEqual(self.errors, [])
        self.assertIsNotNone(vid)
        for a, b in zip(whole["t"], [2, 0.5, 0]):
            self.assertAlmostEqual(a, b, places=2)
        for a, b in zip(vert["t"], [2.5, 1, 0.5]):
            self.assertAlmostEqual(a, b, places=2)
        self.assertLess(vert["d"], whole["d"])
        for a, b in zip(face["t"], [2, 1, 0]):
            self.assertAlmostEqual(a, b, places=2)
        self.assertLess(face["d"], whole["d"])
        self.assertEqual(editing, box)       # F does not end editing


if __name__ == "__main__":
    unittest.main()
