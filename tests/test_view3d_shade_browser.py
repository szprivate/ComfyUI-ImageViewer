"""A simple shader on items of the 3D space, in a real browser with real three.js.

The REAL viewer js against stubbed ComfyUI scripts (tests/harness/tabs.html): the Channel Box's
Shader section puts a base colour / roughness / metalness on a shape in place of its own material,
a slider drag is one undo step, the right-click menu has the presets, the agent's shade_set does
the same, and "Own materials" gives the shape its own material back.

Needs Playwright with an installed browser and node; skipped without them.
Run: python -m unittest tests.test_view3d_shade_browser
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
SHOTS = os.environ.get("SHADE_SHOTS") or None

SETUP = """async () => {
  const P = window.__panel;
  const { app } = await import('/scripts/app.js');
  app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
  P.setViewerToggleState(true);
  await P.spaceOpen('3d');
  await P.previzAddPrimitive('box');
  P._modelView().setPaneLayout('single');
  return true;
}"""


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class ShadeTests(unittest.TestCase):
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

    def _page(self):
        pg = self.browser.new_page(viewport={"width": 1600, "height": 1000}, device_scale_factor=2 if SHOTS else 1)
        self.errors = []
        pg.on("pageerror", lambda e: self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
        pg.evaluate(SETUP)
        pg.wait_for_timeout(200)
        return pg

    def test_a_shape_takes_a_simple_shader_and_gives_it_back(self):
        pg = self._page()
        P = "window.__panel"
        BOX = f"{P}.previzScene().items.find((i) => i.kind === 'primitive')"
        INFO = f"() => {P}._modelView().shadeInfo({BOX}.id)"
        try:
            pg.evaluate(f"() => {P}.setPanelDocked('params', true)")
            pg.evaluate(f"() => {{ {P}.previzSelect({BOX}.id); {P}._previzRenderChannels(); }}")
            own = pg.evaluate(INFO)
            self.assertTrue(own and all(x is None for x in own), own)
            undo0 = pg.evaluate(f"() => {P}._undoState().past.length")
            # The Look select: a preset.
            pg.locator(".cb-shade-mode").first.select_option("Gold")
            pg.wait_for_timeout(200)
            gold = pg.evaluate(INFO)
            self.assertEqual(gold[0]["color"], "#e6b84d")
            self.assertAlmostEqual(gold[0]["metalness"], 1, places=3)
            self.assertEqual(pg.evaluate(f"() => {BOX}.color"), "#e6b84d", "a shape's colour follows its shader")
            pg.evaluate(f"() => {P}._previzRenderChannels()")
            self.assertEqual(pg.locator(".cb-shade-mode").first.input_value(), "Gold")
            # A roughness drag: many inputs, one undo step.
            undo1 = pg.evaluate(f"() => {P}._undoState().past.length")
            self.assertEqual(undo1, undo0 + 1)
            pg.evaluate("""() => { const s = window.__panel.channelsPanel.querySelector('.cb-shade-rough');
                for (const v of [0.3, 0.5, 0.7]) { s.value = String(v); s.dispatchEvent(new Event('input')); }
                s.dispatchEvent(new Event('change')); }""")
            pg.wait_for_timeout(200)
            self.assertAlmostEqual(pg.evaluate(INFO)[0]["roughness"], 0.7, places=3)
            self.assertEqual(pg.evaluate(f"() => {P}._undoState().past.length"), undo1 + 1)
            # The right-click menu's Shader submenu.
            sub = pg.evaluate(f"() => {P}._previzShadeMenuEntries([{BOX}.id]).find((e) => e && e.label === 'Shader').sub.map((e) => e.label || e)")
            self.assertIn("Chrome", sub)
            self.assertIn("Own materials", sub)
            if SHOTS:
                os.makedirs(SHOTS, exist_ok=True)
                pg.screenshot(path=os.path.join(SHOTS, "shader-channel-box.png"))
            # The agent's action.
            got = pg.evaluate(f"() => {P}.previzSceneAgent('shade_set', {{ items: [{BOX}.name], color: '#00ff00', roughness: 0.25 }})")
            self.assertEqual(got["items"][0]["shade"]["color"], "#00ff00")
            pg.wait_for_timeout(200)
            self.assertEqual(pg.evaluate(INFO)[0]["color"], "#00ff00")
            # Off: the shape's own material again.
            pg.evaluate(f"() => {P}.previzSceneAgent('shade_set', {{ item: {BOX}.name, off: true }})")
            pg.wait_for_timeout(200)
            self.assertTrue(all(x is None for x in pg.evaluate(INFO)))
            self.assertIsNone(pg.evaluate(f"() => {BOX}.shade || null"))
            self.assertEqual(self.errors, [])
        finally:
            pg.close()


if __name__ == "__main__":
    unittest.main()
