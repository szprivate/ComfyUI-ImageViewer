"""An Atlas world's views (its cameras) in the 3D Outliner, in a real browser (Sebastian 2026-12-17: "Atlas'
cameras are correctly displayed in the 3d viewer, but not in the outliner (they're displayed as view_XXX
seemingly, but I can't do anything with them)"). The view_XXX rows were the world mesh's pieces, one per view;
the views themselves had no rows. Now the world has an "Atlas views" row with a row per view: a click picks it
(its frustum white), Delete hides it, a double-click looks through it (its scene camera made once), a drag onto
a pane looks through it there, and the mesh piece's double-click leads to its view.

Needs Playwright and node; skipped without them.
Run: python -m unittest tests.test_atlas_views_outliner_browser
"""
import os
import shutil
import socket
import subprocess
import time
import unittest
import urllib.request

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    sync_playwright = None

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

RUN = """async () => {
  const P = window.__panel;
  const { app } = await import('/scripts/app.js');
  app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
  try { P._viewerWindow().localStorage.removeItem('imageviewer.viewer.outlinerFilter'); } catch (_) {}
  P._olFilter = null;
  P.setViewerToggleState(true);
  await P.spaceOpen('3d');
  const S = await import('/extensions/viewer/imageViewer_scene3d.js');
  // A world mesh of two pieces named as agentY-core names them, one per view.
  const obj = 'o view_000\\nv -1 -1 -5\\nv 1 -1 -5\\nv 1 1 -5\\nf 1 2 3\\no view_001\\nv -1 -1 -6\\nv 1 -1 -6\\nv 1 1 -6\\nf 4 5 6\\n';
  const url = URL.createObjectURL(new Blob([obj], { type: 'text/plain' }));
  const world = S.makeModelItem({ url, name: 'world.obj' }, 'Atlas: court');
  const scene = P.previzScene();
  scene.items.push(world);
  await P.previzChanged();
  const view = P._modelView();
  for (let i = 0; i < 100; i++) {
    const e = view._entries.get(world.id);
    if (e && e.object) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const views = [
    { id: 0, right: [1, 0, 0], up: [0, 1, 0], fwd: [0, 0, -1], pos: [0, 0, 0], image: 'D:/o/court/view_000.png', aspect: 16 / 9, fov: 50, source: 'made' },
    { id: 1, right: [0, 0, 1], up: [0, 1, 0], fwd: [1, 0, 0], pos: [-2, 0, -5], image: 'D:/o/court/view_001.png', aspect: 1, fov: 40, source: 'render' },
  ];
  P._atlasViewLists = new Map([[world.id, views]]);
  view.atlasSetViews(world.id, views);
  P.setPanelDocked('previz', true);
  P._previzContentsOpen = P._previzContentsOpen || new Set();
  P._previzContentsOpen.add(`${world.id}:contents`);
  P._previzRenderPanel();
  const list = () => P.previzPanel.querySelector('.previz-list');
  const rows = () => [...list().querySelectorAll('.previz-item')].map((r) => r.querySelector('.previz-name').textContent);
  const viewRow = (id) => list().querySelector(`.ol-atlas-view[data-atlas-view="${id}"]`);
  const tint = (id) => {
    const g = view._atlasViewsShown.get(world.id).group;
    const one = g && g.children.find((c) => String(c.userData.atlasViewId) === String(id));
    const line = one && one.children.find((o) => o.isLineSegments);
    return line ? line.material.color.getHex() : null;
  };
  const out = { rows: rows() };
  // A click picks the view: the world is selected, the view's frustum white.
  viewRow(1).click();
  out.part = P._olPart;
  out.picked = tint(1); out.other = tint(0);
  out.rowSelected = viewRow(1).classList.contains('selected');
  // Delete hides it (not the world).
  P.previzDelete();
  out.worldKept = !!P.previzScene().items.find((i) => i.id === world.id);
  out.hidden = (world.atlasHiddenViews || []).slice();
  view.applyFrame(view.sceneFrame);
  out.countHidden = view.atlasViewsInfo(world.id).count;
  // Its eye shows it again.
  viewRow(1).querySelector('.previz-eye').click();
  view.applyFrame(view.sceneFrame);
  out.countShown = view.atlasViewsInfo(world.id).count;
  // A double-click looks through it: its camera made where Atlas has it, once.
  viewRow(0).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  for (let i = 0; i < 40 && !P.previzScene().activeCamera; i++) await new Promise((r) => setTimeout(r, 50));
  const cams = () => P.previzScene().items.filter((i) => i.kind === 'camera' && i.atlasView);
  out.cam = cams().map((c) => ({ name: c.name, atlasView: c.atlasView, parent: c.parent, fov: c.fov }));
  out.active = P.previzScene().activeCamera === (cams()[0] || {}).id;
  P._previzRenderPanel();
  out.taken = viewRow(0).classList.contains('ol-taken');
  out.lookOn = viewRow(0).querySelector('.previz-look').classList.contains('active');
  await P.previzAtlasLookThroughView(world, '0');
  out.camsAfterAgain = cams().length;
  // Dragged onto a pane: that pane looks through it.
  P.previzLookThroughSet(null);
  P._previzDragItem = `atlasview:${world.id}:1`;
  out.dragged = view.hooks.draggedCamera();
  out.dropped = view.hooks.dropCamera(out.dragged, 0);
  P._previzDragItem = null;
  for (let i = 0; i < 40 && cams().length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 50));
  const cam1 = cams().find((c) => c.atlasView.id === '1');
  const through = Object.values(view._paneState().through || {});
  out.paneLooks = !!cam1 && (P.previzScene().activeCamera === cam1.id || through.includes(cam1.id));
  // The mesh piece view_001 leads to its view.
  P._previzRenderPanel();
  const piece = [...list().querySelectorAll('.previz-prim')].find((r) => r.querySelector('.previz-name').textContent === 'view_001');
  out.pieceTitle = piece ? piece.title : '';
  P.previzSelect(world.id);
  P._previzRenderPanel();
  const piece2 = [...list().querySelectorAll('.previz-prim')].find((r) => r.querySelector('.previz-name').textContent === 'view_001');
  if (piece2) piece2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  out.partFromPiece = P._olPart;
  // Kept through a save.
  const parsed = S.parseScene(S.serializeScene({ ...scene, items: [{ ...world, atlasHiddenViews: ['1'] }, ...cams()] }));
  out.parsed = { hidden: parsed.items[0].atlasHiddenViews, view: parsed.items[1] && parsed.items[1].atlasView };
  return out;
}"""


# The world as RUN sets it up, then window.__w = the world item and window.__views = its views.
SETUP = RUN.split("  const list = () =>")[0] + """
  window.__w = world; window.__views = views;
  return true;
}"""

# Sebastian 2026-12-17: "I cannot look through these cameras by clicking on the Look through this camera
# button in the outliner (works in the dropdown menu though)" - the button set the main view's camera while
# another pane (Perspective 2 here) was the one in use; the pane's own menu took it.
PANE = """async () => {
  const P = window.__panel, w = window.__w, view = P._modelView();
  await P.previzAtlasLookThroughView(w, '0');
  await P.previzAtlasLookThroughView(w, '1');
  P.previzLookThroughHere(null);
  view.setPaneView(view._paneState().active, 'persp2');
  P._previzRenderPanel();
  const cam = (n) => P.previzScene().items.find((i) => i.name === n);
  return { cam0: cam('Atlas view 0').id, cam1: cam('Atlas view 1').id, main: P.previzScene().activeCamera || null };
}"""

PANE_STATE = """() => {
  const P = window.__panel, view = P._modelView();
  const btn = [...P.previzPanel.querySelectorAll('.previz-item')]
    .find((r) => r.querySelector('.previz-name').textContent === 'Atlas view 0').querySelector('.previz-look');
  return { kind: view.paneActiveKind(), through: view.paneThroughId(), main: P.previzScene().activeCamera || null,
           on: btn.classList.contains('active') };
}"""

# A new world (agentY opens it looking through a loose "Atlas camera", id atlascam) looks through its first
# view's camera once its views are read; the loose camera goes.
FIRST = """async () => {
  const P = window.__panel, w = window.__w, S = await import('/extensions/viewer/imageViewer_scene3d.js');
  const scene = P.previzScene();
  const loose = S.makeCameraItem('Atlas camera', { position: [0, 0, 0], rotation: [0, 0, 0], fov: 50 });
  loose.id = 'atlascam';
  scene.items.push(loose);
  scene.activeCamera = 'atlascam';
  await P.previzChanged({ reload: true });
  const cam = await P._previzAtlasFirstCamera(w, window.__views);
  const again = await P._previzAtlasFirstCamera(w, window.__views);
  const cams = scene.items.filter((i) => i.kind === 'camera' && i.atlasView);
  return { made: cam && cam.name, again: again, active: P.previzScene().activeCamera, camId: cam && cam.id,
           view: cams.map((c) => c.atlasView.id), looseGone: !scene.items.some((i) => i.id === 'atlascam'),
           through: P._modelView().paneThroughId('persp') };
}"""


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class AtlasViewsOutlinerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.port = _free_port()
        env = dict(os.environ, PORT=str(cls.port))
        cls.server = subprocess.Popen(["node", os.path.join(ROOT, "tests", "harness", "server.mjs"), ROOT], env=env,
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(50):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{cls.port}/tabs.html", timeout=1).read()
                break
            except Exception:
                time.sleep(0.1)
        cls.pw = sync_playwright().start()
        cls.browser = None
        for channel in ("msedge", "chrome", None):
            try:
                cls.browser = (cls.pw.chromium.launch(channel=channel, headless=True) if channel
                               else cls.pw.chromium.launch(headless=True))
                break
            except Exception:
                continue
        if cls.browser is None:
            cls.tearDownClass()
            raise unittest.SkipTest("no browser for playwright")

    @classmethod
    def tearDownClass(cls):
        if getattr(cls, "browser", None):
            cls.browser.close()
        if getattr(cls, "pw", None):
            cls.pw.stop()
        if getattr(cls, "server", None):
            cls.server.kill()
            cls.server.wait()

    def test_the_worlds_views_are_rows_to_pick_hide_and_look_through(self):
        pg = self.browser.new_page(viewport={"width": 1600, "height": 1000})
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        try:
            pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
            pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
            st = pg.evaluate(RUN)
            if os.environ.get("ATLAS_VIEWS_SHOTS"):
                pg.screenshot(path=os.path.join(os.environ["ATLAS_VIEWS_SHOTS"], "atlas-views-outliner.png"))
        finally:
            pg.close()
        rows = st["rows"]
        self.assertIn("Atlas views (2)", rows)
        self.assertIn("View 0 · made", rows)
        self.assertIn("View 1 · render", rows)
        self.assertLess(rows.index("Atlas views (2)"), rows.index("Contents (2 prims)") if "Contents (2 prims)" in rows else 999)
        self.assertEqual(st["part"]["kind"], "atlasview")
        self.assertEqual(st["part"]["rel"], "1")
        self.assertEqual(st["picked"], 0xffffff)
        self.assertNotEqual(st["other"], 0xffffff)
        self.assertTrue(st["rowSelected"])
        self.assertTrue(st["worldKept"], "Delete on a view hides the view, not the world")
        self.assertEqual(st["hidden"], ["1"])
        self.assertEqual(st["countHidden"], 1)
        self.assertEqual(st["countShown"], 2)
        self.assertEqual(len(st["cam"]), 1)
        self.assertEqual(st["cam"][0]["atlasView"], {"world": st["part"]["model"], "id": "0"})
        self.assertEqual(st["cam"][0]["parent"], st["part"]["model"])
        self.assertAlmostEqual(st["cam"][0]["fov"], 50, places=2)
        self.assertTrue(st["active"], "a double-click looks through the view")
        self.assertTrue(st["taken"])
        self.assertTrue(st["lookOn"])
        self.assertEqual(st["camsAfterAgain"], 1, "looking through it again uses the same camera")
        self.assertTrue(str(st["dragged"]).startswith("atlasview:"))
        self.assertTrue(st["dropped"])
        self.assertTrue(st["paneLooks"], "a view dropped on a pane is looked through there")
        self.assertIn("Atlas view 1", st["pieceTitle"])
        self.assertEqual((st["partFromPiece"] or {}).get("kind"), "atlasview")
        self.assertEqual(st["parsed"]["hidden"], ["1"])
        self.assertEqual(st["parsed"]["view"], {"world": st["part"]["model"], "id": "0"})
        self.assertEqual(errors, [])


    def _setup(self):
        pg = self.browser.new_page(viewport={"width": 1600, "height": 1000})
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
        pg.evaluate(SETUP)
        return pg, errors

    def test_the_outliners_look_button_looks_through_in_the_pane_in_use(self):
        pg, errors = self._setup()
        try:
            ids = pg.evaluate(PANE)
            row = pg.locator(".previz-item", has=pg.locator(".previz-name", has_text="Atlas view 0")).first
            row.locator(".previz-look").click()
            after = pg.evaluate(PANE_STATE)
            row = pg.locator(".previz-item", has=pg.locator(".previz-name", has_text="Atlas view 0")).first
            row.locator(".previz-look").click()
            back = pg.evaluate(PANE_STATE)
        finally:
            pg.close()
        self.assertEqual(after["kind"], "persp2")
        self.assertEqual(after["through"], ids["cam0"], "the pane in use looks through the camera")
        self.assertTrue(after["on"])
        self.assertIsNone(after["main"], "the main view is left alone")
        self.assertIsNone(back["through"], "pressed again: back to the pane's free camera")
        self.assertFalse(back["on"])
        self.assertEqual(errors, [])

    def test_a_new_world_looks_through_its_first_views_camera(self):
        pg, errors = self._setup()
        try:
            st = pg.evaluate(FIRST)
        finally:
            pg.close()
        self.assertEqual(st["made"], "Atlas view 0")
        self.assertEqual(st["view"], ["0"])
        self.assertEqual(st["active"], st["camId"])
        self.assertEqual(st["through"], st["camId"])
        self.assertTrue(st["looseGone"])
        self.assertIsNone(st["again"], "done once")
        self.assertEqual(errors, [])


if __name__ == "__main__":
    unittest.main()
