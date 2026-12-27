"""The 3D space's shading menu, Blender previews, wire overlays and older saved modes.

Needs Playwright with an installed browser and node; skipped without them.
Run: python -m unittest tests.test_view3d_shading_browser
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
# A folder to write screenshots into (SHADING_SHOTS).
SHOTS = os.environ.get("SHADING_SHOTS") or None
V = "window.__panel._modelView()"

SETUP = """async () => {
  const P = window.__panel;
  const { app } = await import('/scripts/app.js');
  app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
  P.setViewerToggleState(true);
  await P.spaceOpen('3d');
  await P.previzAddPrimitive('box');
  const v = P._modelView();
  v.setPaneLayout('single');
  return true;
}"""

# How many pixels of a render of the box are dark (edges) and how bright it is, through the free view.
LOOK = """async (shading) => {
  const v = window.__panel._modelView();
  v.camera.position.set(3, 2.4, 3); v.camera.lookAt(0, 0.5, 0); v.controls.target.set(0, 0.5, 0); v.controls.update();
  v.beginRender({ camera: '', background: 'color', color: '#ffffff', shading, grid: false });
  const url = v.renderFrame(null, 320, 180);
  v.endRender();
  const img = new Image(); img.src = url; await img.decode();
  const c = document.createElement('canvas'); c.width = 320; c.height = 180;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, 320, 180).data;
  let dark = 0, box = 0;
  for (let i = 0; i < d.length; i += 4) {
    const l = (d[i] + d[i + 1] + d[i + 2]) / 3;
    if (l < 250) box++;
    if (l < 90) dark++;
  }
  return { dark, box, url };
}"""

def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class ShadingTests(unittest.TestCase):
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
                               else cls.pw.chromium.launch(headless=True, executable_path=shutil.which("chromium")))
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

    def _page(self, setup=None):
        pg = self.browser.new_page(viewport={"width": 1600, "height": 1000}, device_scale_factor=2 if SHOTS else 1)
        self.errors = []
        pg.on("pageerror", lambda e: self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
        pg.evaluate(setup or SETUP)
        pg.wait_for_timeout(200)
        return pg

    def test_the_menu_is_the_eight_modes(self):
        pg = self._page()
        try:
            opts = pg.evaluate(f"() => [...{V}.ui.modeSel.options].map((o) => [o.value, o.textContent])")
            pg.evaluate("() => window.__panel.previzMenuBarOpen('view')")
            pg.wait_for_timeout(50)
            pg.evaluate("""() => { const P = window.__panel;
                const row = [...P.container.querySelectorAll('.previz-menu-item')].find((r) => r.textContent.startsWith('Shading'));
                row.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true })); row.click(); }""")
            pg.wait_for_timeout(100)
            sub = pg.evaluate("""() => [...window.__panel.container.querySelectorAll('.previz-submenu .previz-menu-item')]
                .map((r) => r.textContent.replace(/^✓ /, ''))""")
            # The Wireframe action is plain wireframe again; the cycle goes on from it to Standard.
            pg.evaluate("""async () => { const { VIEWER_ACTIONS } = await import('/extensions/viewer/imageViewer_keymap.js');
                VIEWER_ACTIONS.find((a) => a.key === 'View3DWireframe').run(window.__panel); }""")
            after_key = pg.evaluate(f"() => {V}.materialMode")
            pg.evaluate(f"() => window.__panel.previzCycleMaterialMode()")
            after_cycle = pg.evaluate(f"() => {V}.materialMode")
        finally:
            pg.close()
        self.assertEqual(opts, [["original", "Standard"], ["original_wire", "Standard + Wireframe"], ["clay", "Clay"],
                                ["clay_wire", "Clay + Wireframe"], ["wireframe", "Wireframe"], ["pathtraced", "Pathtracer"],
                                ["cycles", "Blender Cycles"], ["eevee", "Blender EEVEE"]])
        # The View menu's submenus are all made with it; Shading's is the first.
        self.assertEqual(sub[:8], ["Standard", "Standard + Wireframe", "Clay", "Clay + Wireframe", "Wireframe", "Pathtracer", "Blender Cycles", "Blender EEVEE"])
        self.assertEqual(after_key, "wireframe")
        self.assertEqual(after_cycle, "original")
        self.assertEqual(self.errors, [])

    def test_blender_shutter_and_focus(self):
        pg = self._page()
        try:
            jobs = []
            png = pg.screenshot(clip={"x": 0, "y": 0, "width": 64, "height": 64})
            def respond(route):
                if route.request.method == "GET":
                    return route.fulfill(json={"available": True})
                jobs.append(route.request.post_data_buffer)
                route.fulfill(content_type="image/png", body=png)
            pg.route("**/imageviewer/blender", respond)
            pg.evaluate("""() => {
                const P = window.__panel, v = P._modelView();
                v.camera.position.set(3, 2.4, 3);
                v.controls.target.set(0, 0.5, 0);
                v.controls.update();
                P.previzRenderDialog();
            }""")
            pg.wait_for_function("() => !!window.__panel.container.querySelector('.r3-setwin .rd-form')")
            pg.evaluate("""() => {
                const form = window.__panel.container.querySelector('.r3-setwin .rd-form');
                const engine = form.querySelector('option[value="cycles"]').parentElement;
                engine.value = 'cycles';
                engine.dispatchEvent(new Event('change'));
                for (const label of ['Enable depth of field', 'Enable motion blur'])
                    form.querySelector('[aria-label="' + label + '"]').click();
                const samples = form.querySelector('[aria-label="Temporal samples"]');
                samples.value = '2';
                samples.dispatchEvent(new Event('change'));
                [...form.querySelectorAll('button')].find(b => b.textContent === 'Pick focus').click();
            }""")
            pg.wait_for_timeout(300)
            x, y = pg.evaluate("""() => {
                const r = window.__panel._modelView().canvas.getBoundingClientRect();
                return [r.left + r.width / 2, r.top + r.height / 2];
            }""")
            pg.mouse.click(x, y)
            distance = pg.evaluate("() => window.__panel.previzScene().render.engineSettings.focusDistance")
            self.assertGreater(distance, 0)
            self.assertNotEqual(distance, 5)
            for mode in ("cycles", "eevee"):
                jobs.clear()
                frame = pg.evaluate("""async renderer => {
                    const { blenderFrame } = await import('/extensions/viewer/imageViewer_blender.js');
                    const P = window.__panel, v = P._modelView();
                    v.beginRender({ camera: '', shading: 'original', background: 'viewer', aa: 1 });
                    try {
                        await blenderFrame(v, 1, 64, 64, { ...P.previzScene().render, renderer });
                        return v.sceneFrame;
                    } finally { v.endRender(); }
                }""", mode)
                self.assertEqual(frame, 1)
                self.assertEqual(len(jobs), 2)
                for job in jobs:
                    self.assertIn(f'"op":"{mode}"'.encode(), job)
                    self.assertIn(f'"focusDistance":{distance}'.encode(), job.split(b'"camera":')[-1])
                    self.assertIn(b'"fStop":2.8', job.split(b'"camera":')[-1])
            self.assertEqual(self.errors, [])
        finally:
            pg.close()

    def test_blender_canvas_previews(self):
        pg = self._page()
        try:
            png = pg.screenshot()
            jobs = []
            def respond(route):
                if route.request.method == "GET":
                    return route.fulfill(json={"available": True})
                jobs.append(route.request.post_data_buffer)
                route.fulfill(content_type="image/png", body=png)
            pg.route("**/imageviewer/blender", respond)
            pg.evaluate("""() => {
                const p = window.__panel, host = document.createElement('div');
                document.body.append(host);
                p._renderFormBuild(host);
                const engine = host.querySelector('option[value="eevee"]').parentElement;
                engine.value = 'eevee';
                engine.dispatchEvent(new Event('change'));
                for (const [label, value] of [['AA samples', 7], ['Preview samples', 9]]) {
                    const row = [...host.querySelectorAll('.rd-row')].find(r => r.firstChild.textContent === label);
                    if (row.style.display === 'none') throw Error(label);
                    const input = row.querySelector('input');
                    input.value = value;
                    input.dispatchEvent(new Event('change'));
                }
                host.remove();
            }""")
            for mode, samples in [('cycles', 9), ('eevee', 7)]:
                pg.evaluate("mode => window.__panel._modelView().setMaterialMode(mode)", mode)
                pg.wait_for_function("() => window.__panel._modelView().stage.querySelector('img.blender-preview')?.isConnected", timeout=8000)
                self.assertIn(f'"op":"{mode}"'.encode(), jobs[-1])
                self.assertIn(f'"samples":{samples},'.encode(), jobs[-1])
                pg.evaluate("() => window.__panel._modelView().setMaterialMode('original')")
                pg.wait_for_function("() => !window.__panel._modelView().stage.querySelector('img.blender-preview')")
            self.assertEqual(self.errors, [])
        finally:
            pg.close()

    def test_wireframe_modes_draw_the_edges_over_the_look(self):
        pg = self._page()
        try:
            looks = {m: pg.evaluate(LOOK, m) for m in ("original", "original_wire", "clay", "clay_wire")}
            mode_after = pg.evaluate(f"() => {V}.materialMode")
            if SHOTS:
                import base64
                for m, r in looks.items():
                    with open(os.path.join(SHOTS, f"shading-{m}.png"), "wb") as f:
                        f.write(base64.b64decode(r["url"].split(",", 1)[1]))
                pg.evaluate(f"() => {V}.setMaterialMode('clay_wire')")
                pg.wait_for_timeout(300)
                pg.screenshot(path=os.path.join(SHOTS, "viewport-clay-wire.png"))
        finally:
            pg.close()
        for m in ("clay", "original"):
            # The edges darken pixels on the box that the plain look leaves light; its outline is the same.
            self.assertGreater(looks[m + "_wire"]["dark"], looks[m]["dark"] + 30, m)
            self.assertLess(abs(looks[m + "_wire"]["box"] - looks[m]["box"]), looks[m]["box"] * 0.1, m)
        self.assertEqual(mode_after, "original")
        self.assertEqual(self.errors, [])

    def test_each_pane_draws_its_own_wire(self):
        pg = self._page()
        try:
            res = pg.evaluate(f"""() => {{ const v = {V}; v.setPaneLayout('quad'); v._paneActivate(1); v.setMaterialMode('clay');
                v.setPaneShading(0, 'clay_wire'); v.setPaneShading(2, 'original_wire'); v.setPaneShading(3, 'original');
                const r = v.renderer, render = r.render.bind(r); const passes = [];
                r.render = (sc, cam) => {{ passes.push((v._wireBusy ? 'wire:' : '') + v._lookApplied); return render(sc, cam); }};
                v._tick(); r.render = render;
                return {{ passes, layers: [...v._originals.keys()].map((m) => m.layers.mask) }}; }}""")
        finally:
            pg.close()
        self.assertEqual(res["passes"], ["clay_wire", "wire:clay_wire", "clay", "original_wire", "wire:original_wire", "original"])
        # The pass puts every mesh back on its own layers.
        self.assertTrue(all(m < (1 << 30) for m in res["layers"]))
        self.assertEqual(self.errors, [])

    def test_panes_kept_in_normals_come_back_as_standard(self):
        setup = """async () => {
          localStorage.setItem('imageviewer.viewer.view3dPanes', JSON.stringify({ layout: 'quad', focus: 1,
            views: ['top', 'persp', 'front', 'right'], shading: ['wireframe', 'normal', 'clay_wire', 'pathtraced'] }));
          const P = window.__panel;
          const { app } = await import('/scripts/app.js');
          app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
          P.setViewerToggleState(true);
          await P.spaceOpen('3d');
          await P.previzAddPrimitive('box');
          return true;
        }"""
        pg = self._page(setup)
        try:
            res = pg.evaluate(f"() => {{ const v = {V}; return {{ shading: v._paneState().shading, mode: v.materialMode, sel: v.ui.modeSel.value }}; }}")
        finally:
            pg.close()
        self.assertEqual(res["shading"], ["wireframe", "original", "clay_wire", "pathtraced"])
        self.assertEqual(res["mode"], "original")
        self.assertEqual(res["sel"], "original")
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
