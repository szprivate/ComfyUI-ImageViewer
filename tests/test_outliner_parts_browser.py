"""The parts inside an imported character in the 3D Outliner, in a real browser (Sebastian 2026-12-08: "when I
imported an FBX, I cannot select the Skeleton or Contents underneath (eg in order to delete or change it)").

A skinned humanoid (tests/rig_fixture.py) comes in as a model; its row unfolds into "Skeleton (N bones)" and
"Contents (N prims)". A real click on either row selects THAT row (the model stays the selected item, so its
Channel Box and gizmo stay); Delete then takes the part out of the model, never the model:

- Contents: every prim inside is switched off (an override in the scene), drawn no more; undo brings it back;
- one prim row: only that prim; it stays listed, struck out, and its menu restores it;
- Skeleton: the bones go (and a rig built on them), the meshes stay as plain meshes in their bind pose;
  the model's menu has "Restore skeleton".

The REAL viewer js against stubbed ComfyUI (tests/harness/tabs.html).
Needs Playwright with a browser and node; skipped without them.
Set OUTLINER_SHOTS to a folder to also save screenshots there.
Run: python -m unittest tests.test_outliner_parts_browser
"""
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    sync_playwright = None

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "tests"))
import rig_fixture  # noqa: E402

SHOTS = os.environ.get("OUTLINER_SHOTS")

OPEN = """async () => {
  const P = window.__panel;
  const { app } = await import('/scripts/app.js');
  app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
  try { P._viewerWindow().localStorage.removeItem('imageviewer.viewer.outlinerFilter'); } catch (_) {}
  P._olFilter = null;
  P.setViewerToggleState(true);
  await P.spaceOpen('3d');
  const S = await import('/extensions/viewer/imageViewer_scene3d.js');
  const scene = P.previzScene();
  const hero = S.makeModelItem({ url: '/media/hero.glb', filename: 'hero.glb' }, 'Hero');
  scene.items.push(hero);
  P._previzSelection = hero.id;
  await P.previzChanged({ reload: true });
  await P._modelView().whenLoaded(20000);
  P.setPanelDocked('previz', true);
  P._previzSkelOpen.add(`${hero.id}:skeleton`);
  P._previzContentsOpen = P._previzContentsOpen || new Set();
  P._previzContentsOpen.add(`${hero.id}:contents`);
  P._previzRenderPanel();
  window.__hero = hero.id;
  return hero.id;
}"""

STATE = """() => {
  const P = window.__panel, id = window.__hero;
  const item = P.previzScene().items.find((i) => i.id === id);
  const e = P._modelView()._entries.get(id);
  let skinned = 0, meshes = 0, shown = 0;
  if (e && e.object) e.object.traverse((o) => {
    if (o.isSkinnedMesh) skinned++;
    if (o.isMesh) { meshes++; let v = true; for (let n = o; n && n !== e.object; n = n.parent) v = v && n.visible; if (v) shown++; }
  });
  const rows = [...P.previzPanel.querySelectorAll('.previz-list > .previz-item')].map((r) => ({
    name: r.querySelector('.previz-name').textContent, kind: r.dataset.kind,
    selected: r.classList.contains('selected'), deleted: r.classList.contains('ol-deleted') }));
  return { exists: !!item, selection: P._previzSelection, part: P._olPart, bones: P._previzBonesOf(id).length,
           noSkeleton: !!(item && item.noSkeleton), skinned, meshes, shown,
           off: item ? P._previzDeletedInside(item) : [], rows,
           controls: P.previzScene().items.filter((i) => i.kind === 'control').length };
}"""


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class OutlinerPartsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        with open(os.path.join(cls.tmp, "hero.glb"), "wb") as fh:
            fh.write(rig_fixture.build(prefix="mixamorig:"))
        cls.port = _free_port()
        env = dict(os.environ, PORT=str(cls.port), HARNESS_MEDIA_DIR=cls.tmp)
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
        shutil.rmtree(getattr(cls, "tmp", ""), ignore_errors=True)

    def _page(self):
        pg = self.browser.new_page(viewport={"width": 1600, "height": 1000}, device_scale_factor=2 if SHOTS else 1)
        self.errors = []
        pg.on("pageerror", lambda e: self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
        pg.evaluate(OPEN)
        pg.wait_for_timeout(300)
        return pg

    def _click_row(self, pg, starts, button="left"):
        xy = pg.evaluate("""(starts) => { const r = [...window.__panel.previzPanel.querySelectorAll('.previz-list > .previz-item')]
            .find((x) => x.querySelector('.previz-name').textContent.startsWith(starts));
            r.scrollIntoView({ block: 'center' });
            const b = r.querySelector('.previz-name').getBoundingClientRect();
            return [b.left + Math.min(20, b.width / 2), b.top + b.height / 2]; }""", starts)
        pg.mouse.click(xy[0], xy[1], button=button)
        pg.wait_for_timeout(150)

    def _delete_key(self, pg):
        # The viewer's own key handling, as the Delete key reaches it over the 3D space.
        pg.evaluate("() => window.__panel.previzDelete(window.__panel.previzSelectedIds())")
        pg.wait_for_timeout(600)

    def _shot(self, pg, name, menu=False):
        if not SHOTS:
            return
        os.makedirs(SHOTS, exist_ok=True)
        box = pg.evaluate("""(menu) => { const r = window.__panel.previzPanel.getBoundingClientRect();
            const m = menu && document.querySelector('.previz-menu, .iv-menu');
            const mb = m && m.getBoundingClientRect();
            const x1 = Math.max(r.right, mb ? mb.right + 8 : 0), y1 = Math.max(Math.min(r.bottom, r.top + 420), mb ? mb.bottom + 8 : 0);
            return { x: r.left, y: r.top, width: x1 - r.left, height: y1 - r.top }; }""", menu)
        pg.screenshot(path=os.path.join(SHOTS, name), clip=box)

    def test_contents_and_prims_select_and_delete(self):
        pg = self._page()
        try:
            before = pg.evaluate(STATE)
            self._click_row(pg, "Contents (")
            picked = pg.evaluate(STATE)
            self._shot(pg, "1-contents-selected.png")
            self._delete_key(pg)
            gone = pg.evaluate(STATE)
            self._shot(pg, "2-contents-deleted.png")
            pg.evaluate("() => window.__panel.previzUndo()")
            pg.wait_for_timeout(600)
            undone = pg.evaluate(STATE)
            # One prim row: select it, Delete; it stays listed, struck out; its menu restores it.
            first = [r for r in undone["rows"] if r["kind"] == "contents" and not r["name"].startswith("Contents")][0]["name"]
            self._click_row(pg, first)
            prim_picked = pg.evaluate(STATE)
            self._delete_key(pg)
            prim_gone = pg.evaluate(STATE)
            self._shot(pg, "3-prim-deleted.png")
            self._click_row(pg, first, button="right")
            self._shot(pg, "4-prim-restore-menu.png", menu=True)
            pg.evaluate("() => window.__panel.previzRestoreInside(window.__hero)")
            pg.wait_for_timeout(600)
            restored = pg.evaluate(STATE)
        finally:
            pg.close()
        self.assertGreater(before["meshes"], 0)
        self.assertEqual(before["shown"], before["meshes"])
        # The click picked the Contents row, not the model's row; the model is still the selected item.
        self.assertEqual(picked["part"]["kind"], "contents")
        self.assertEqual(picked["selection"], before["selection"])
        rows = {r["name"].split(" (")[0]: r for r in picked["rows"]}
        self.assertTrue(rows["Contents"]["selected"])
        self.assertFalse(rows["Hero"]["selected"])
        # Delete took the meshes out, not the model.
        self.assertTrue(gone["exists"])
        self.assertTrue(gone["off"])
        self.assertEqual(gone["shown"], 0)
        self.assertEqual(undone["shown"], undone["meshes"])
        self.assertEqual(undone["off"], [])
        self.assertEqual(prim_picked["part"]["kind"], "prim")
        self.assertTrue(prim_gone["exists"])
        self.assertEqual(len(prim_gone["off"]), 1)
        self.assertTrue([r for r in prim_gone["rows"] if r["name"] == first][0]["deleted"])
        self.assertEqual(restored["off"], [])
        self.assertEqual(self.errors, [])

    def test_skeleton_select_and_delete(self):
        pg = self._page()
        try:
            pg.evaluate("async () => { await window.__panel.previzRigCharacter(window.__hero); }")
            pg.wait_for_timeout(300)
            before = pg.evaluate(STATE)
            self._click_row(pg, "Skeleton (")
            picked = pg.evaluate(STATE)
            self._shot(pg, "5-skeleton-selected.png")
            self._delete_key(pg)
            gone = pg.evaluate(STATE)
            self._shot(pg, "6-skeleton-deleted.png")
            saved = pg.evaluate("""async () => { const S = await import('/extensions/viewer/imageViewer_scene3d.js');
                const P = window.__panel; return S.parseScene(S.serializeScene(P.previzScene())).items
                    .find((i) => i.id === window.__hero).noSkeleton === true; }""")
            pg.evaluate("() => window.__panel.previzRestoreInside(window.__hero, { rels: [], skeleton: true })")
            pg.wait_for_timeout(800)
            restored = pg.evaluate(STATE)
        finally:
            pg.close()
        self.assertGreater(before["bones"], 20)
        self.assertGreater(before["skinned"], 0)
        self.assertGreater(before["controls"], 0)
        self.assertEqual(picked["part"]["kind"], "skeleton")
        self.assertTrue([r for r in picked["rows"] if r["name"].startswith("Skeleton")][0]["selected"])
        self.assertTrue(gone["exists"])
        self.assertTrue(gone["noSkeleton"])
        self.assertEqual(gone["bones"], 0)
        self.assertEqual(gone["skinned"], 0)
        self.assertEqual(gone["meshes"], before["meshes"])
        self.assertEqual(gone["shown"], gone["meshes"])
        self.assertEqual(gone["controls"], 0, "the rig on the skeleton goes with it")
        self.assertFalse([r for r in gone["rows"] if r["name"].startswith("Skeleton")])
        self.assertTrue(saved, "kept in the saved scene")
        self.assertEqual(restored["bones"], before["bones"])
        self.assertFalse(restored["noSkeleton"])
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
