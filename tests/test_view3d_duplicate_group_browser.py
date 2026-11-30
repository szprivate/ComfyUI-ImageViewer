"""Duplicate (Ctrl+D, Alt+drag on the gizmo) and group (Ctrl+G) in the 3D space, in a real browser.

The REAL viewer js against stubbed ComfyUI (tests/harness/tabs.html), driven with Playwright's real mouse and
keyboard:
  - Ctrl+D over the view copies the selection (a group with what it holds), selects the copies, the browser's
    own Ctrl+D is held back, and one undo takes the copies away;
  - Ctrl+G puts the selection under a new group without moving anything, one undo step;
  - Alt+drag on a Move handle leaves the original where it was and moves a copy; Alt+left elsewhere still tumbles.

Needs Playwright with a browser and node; skipped without them.
Run: python -m unittest tests.test_view3d_duplicate_group_browser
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

# Two boxes apart on X, a group holding the second, a camera; the free view looking at all of it.
SETUP = """async () => {
  const P = window.__panel;
  const { app } = await import('/scripts/app.js');
  app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
  P.setViewerToggleState(true);
  P.setPanelDocked('previz', true);
  P.setPanelDocked('channels', true);
  await P.spaceOpen('3d');
  await P.previzAddPrimitive('box');
  const a = P.previzSelectedItem(); a.name = 'A'; a.position = [-3, 0, 0];   // stands on the grid: its middle is 0.5 up
  await P.previzAddPrimitive('box');
  const b = P.previzSelectedItem(); b.name = 'B'; b.position = [3, 0.5, 0];
  P.previzAddGroup();
  const g = P.previzSelectedItem(); g.name = 'G';
  P.previzReparent(b.id, g.id);
  await P.previzChanged({ reload: true });
  const view = P._modelView();
  await view.whenLoaded(20000);
  P.previzSelect(null);
  view.resetView();
  await new Promise((r) => setTimeout(r, 200));
  window.__ids = { a: a.id, b: b.id, g: g.id };
  return window.__ids;
}"""

# Screen centre of an item, in page pixels.
WHERE = """(id) => {
  const view = window.__panel._modelView();
  const e = view._entries.get(id);
  const THREE = view.libs.THREE;
  const c = new THREE.Box3().setFromObject(e.root).getCenter(new THREE.Vector3()).project(view.activeCameraObject());
  const r = view.canvas.getBoundingClientRect();
  return { x: r.left + (c.x + 1) / 2 * r.width, y: r.top + (1 - c.y) / 2 * r.height };
}"""

CANVAS = """() => { const r = window.__panel._modelView().canvas.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height }; }"""

SEL = """() => { const P = window.__panel; return { ids: P.previzSelectedIds().slice().sort(), primary: P._previzSelection }; }"""



WORLD = """(ids) => { const v = window.__panel._modelView(); const THREE = v.libs.THREE;
  v.scene.updateMatrixWorld(true);
  return ids.map((id) => v._entries.get(id).root.getWorldPosition(new THREE.Vector3()).toArray()); }"""

# Screen point of the gizmo's X handle near an item, and the screen direction of +X there.
HANDLE = """(id) => {
  const v = window.__panel._modelView(); const THREE = v.libs.THREE; const cam = v.activeCameraObject();
  const r = v.canvas.getBoundingClientRect();
  const proj = (p) => { const c = p.clone().project(cam); return { x: r.left + (c.x + 1) / 2 * r.width, y: r.top + (1 - c.y) / 2 * r.height }; };
  const o = v._entries.get(id).root.getWorldPosition(new THREE.Vector3());
  const a = proj(o), b = proj(o.clone().add(new THREE.Vector3(1, 0, 0)));
  let dx = b.x - a.x, dy = b.y - a.y; const len = Math.hypot(dx, dy); dx /= len; dy /= len;
  for (let s = 6; s < 300; s += 3) {
    const x = a.x + dx * s, y = a.y + dy * s;
    v.canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true, pointerType: 'mouse', isPrimary: true }));
    if (v.gizmo.axis === 'X') return { x, y, dx, dy };
  }
  return null;
}"""


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class DuplicateGroupTests(unittest.TestCase):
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
        pg = self.browser.new_page(viewport={"width": 1600, "height": 1000})
        self.errors = []
        pg.on("pageerror", lambda e: self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
        pg.evaluate("() => { try { localStorage.removeItem('imageviewer.viewer.display3d'); } catch (_) {} }")
        self.ids = pg.evaluate(SETUP)
        return pg

    def _hover_canvas(self, pg, fx=0.5, fy=0.5):
        c = pg.evaluate(CANVAS)
        pg.mouse.move(c["x"] + c["w"] * fx, c["y"] + c["h"] * fy)
        return c


    def _sel(self, pg):
        return pg.evaluate(SEL)

    def test_ctrl_d_copies_the_selection_and_selects_the_copies(self):
        pg = self._page()
        try:
            pg.evaluate("""() => { window.__prevented = [];
                window.addEventListener('keydown', (e) => window.__prevented.push([e.key, e.defaultPrevented]), false); }""")
            pg.evaluate("(ids) => window.__panel.previzSelectMany([ids.a, ids.g], 'replace')", self.ids)
            n0 = pg.evaluate("() => window.__panel.previzScene().items.length")
            self._hover_canvas(pg, 0.5, 0.9)
            pg.keyboard.press("Control+d")
            pg.wait_for_timeout(300)
            st = pg.evaluate("""async (ids) => { const P = window.__panel;
                const S = await import('/extensions/viewer/imageViewer_scene3d.js');
                const sc = P.previzScene(); const sel = P.previzSelectedIds();
                const items = sel.map((id) => S.itemById(sc, id));
                return { n: sc.items.length, names: items.map((i) => i.name).sort(),
                         kids: items.map((i) => S.descendantsOf(sc, i.id).map((k) => k.name)),
                         pos: items.map((i) => i.position), prevented: window.__prevented,
                         originals: [S.itemById(sc, ids.a).name, S.itemById(sc, ids.g).name] }; }""", self.ids)
            pg.evaluate("() => window.__panel.previzUndo()")
            n_back = pg.evaluate("() => window.__panel.previzScene().items.length")
            # The same key as the browser sends it: taken, and its default (bookmark) held back.
            synth = pg.evaluate("""() => { const ev = new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, cancelable: true, bubbles: true });
                document.body.dispatchEvent(ev); return ev.defaultPrevented; }""")
        finally:
            pg.close()
        self.assertEqual(st["n"], n0 + 3, "A, G and the B inside G")
        self.assertEqual(st["names"], ["A 2", "G 2"])
        self.assertIn(["B 2"], st["kids"], "the group's copy holds a copy of B")
        self.assertIn([-3, 0, 0], st["pos"])
        self.assertEqual(st["originals"], ["A", "G"])
        self.assertNotIn("d", [k for k, _ in st["prevented"]], "the key stops at the viewer")
        self.assertTrue(synth, "the browser's bookmark key is held back")
        self.assertEqual(n_back, n0, "one undo takes all the copies away")
        self.assertEqual(self.errors, [])

    def test_ctrl_g_groups_the_selection_in_place(self):
        pg = self._page()
        try:
            pg.evaluate("(ids) => window.__panel.previzSelectMany([ids.a, ids.b], 'replace')", self.ids)
            w0 = pg.evaluate(WORLD, [self.ids["a"], self.ids["b"]])
            self._hover_canvas(pg, 0.5, 0.9)
            pg.keyboard.press("Control+g")
            pg.wait_for_timeout(300)
            st = pg.evaluate("""async (ids) => { const P = window.__panel;
                const S = await import('/extensions/viewer/imageViewer_scene3d.js');
                const sc = P.previzScene(); const grp = P.previzSelectedItem();
                const row = P.previzPanel.querySelector(`[data-item-id="${grp.id}"]`);
                return { kind: grp.kind, name: grp.name, a: S.itemById(sc, ids.a).parent, b: S.itemById(sc, ids.b).parent,
                         id: grp.id, row: !!row }; }""", self.ids)
            pg.wait_for_timeout(300)
            w1 = pg.evaluate(WORLD, [self.ids["a"], self.ids["b"]])
            pg.evaluate("() => window.__panel.previzUndo()")
            back = pg.evaluate("(ids) => window.__panel.previzScene().items.find((i) => i.id === ids.b).parent", self.ids)
        finally:
            pg.close()
        self.assertEqual(st["kind"], "group")
        self.assertEqual(st["a"], st["id"])
        self.assertEqual(st["b"], st["id"], "B left G for the new group")
        self.assertTrue(st["row"], "the group is in the Outliner")
        for p, q in zip(w0, w1):
            for x, y in zip(p, q):
                self.assertAlmostEqual(x, y, places=4, msg="nothing moved")
        self.assertEqual(back, self.ids["g"], "one undo puts B back in G")
        self.assertEqual(self.errors, [])

    def test_alt_drag_on_the_gizmo_moves_a_copy(self):
        pg = self._page()
        try:
            pg.evaluate("(ids) => { const P = window.__panel; P.previzSetGizmoMode('translate'); P.previzSelect(ids.a); }", self.ids)
            pg.wait_for_timeout(300)
            n0 = pg.evaluate("() => window.__panel.previzScene().items.length")
            # Walk out from A along the screen direction of +X until the gizmo says the X handle is under the mouse.
            hit = pg.evaluate(HANDLE, self.ids["a"])
            self.assertIsNotNone(hit, "found the X handle")
            pg.mouse.move(hit["x"], hit["y"])
            pg.keyboard.down("Alt")
            pg.mouse.move(hit["x"] + 1, hit["y"])
            pg.mouse.down()
            for i in range(1, 11):
                pg.mouse.move(hit["x"] + hit["dx"] * 12 * i, hit["y"] + hit["dy"] * 12 * i)
            mid = pg.evaluate("() => ({ on: window.__panel._modelView().altDupActive(), ghosts: (window.__panel._modelView()._altDupGhosts || []).length })")
            pg.mouse.up()
            pg.keyboard.up("Alt")
            pg.wait_for_timeout(500)
            st = pg.evaluate("""async (ids) => { const P = window.__panel;
                const S = await import('/extensions/viewer/imageViewer_scene3d.js');
                const sc = P.previzScene(); const sel = P.previzSelectedItem();
                const v = P._modelView();
                return { n: sc.items.length, a: S.itemById(sc, ids.a).position, sel: sel.id, name: sel.name, pos: sel.position,
                         built: !!v._entries.get(sel.id), ghosts: v.scene.getObjectsByProperty('name', 'altdupghost').length }; }""", self.ids)
            pg.evaluate("() => window.__panel.previzUndo()")
            back = pg.evaluate("() => window.__panel.previzScene().items.length")
            # Alt+left away from the gizmo still tumbles (no copy).
            c = self._hover_canvas(pg, 0.15, 0.2)
            cam0 = pg.evaluate("() => window.__panel._modelView().activeCameraObject().position.toArray()")
            pg.keyboard.down("Alt")
            pg.mouse.down()
            pg.mouse.move(c["x"] + c["w"] * 0.3, c["y"] + c["h"] * 0.25, steps=5)
            pg.mouse.up()
            pg.keyboard.up("Alt")
            cam1 = pg.evaluate("() => window.__panel._modelView().activeCameraObject().position.toArray()")
            n_tumble = pg.evaluate("() => window.__panel.previzScene().items.length")
        finally:
            pg.close()
        self.assertTrue(mid["on"])
        self.assertEqual(mid["ghosts"], 1, "a ghost stands where the original was")
        self.assertEqual(st["n"], n0 + 1)
        self.assertEqual(st["a"], [-3, 0, 0], "the original stayed")
        self.assertNotEqual(st["sel"], self.ids["a"], "the copy is selected")
        self.assertEqual(st["name"], "A 2")
        self.assertGreater(st["pos"][0], -2.5, "the copy went along +X")
        self.assertTrue(st["built"])
        self.assertEqual(st["ghosts"], 0)
        self.assertEqual(back, n0, "one undo takes the copy away")
        self.assertNotEqual(cam0, cam1, "Alt+left elsewhere tumbles")
        self.assertEqual(n_tumble, n0)
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
