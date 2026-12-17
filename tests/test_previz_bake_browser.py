"""Bake animation in the 3D space, in a real browser (Sebastian 2026-12-17: "add the option to bake animation").

Animate > Bake animation… and the Curve Editor's Bake… on the REAL viewer js against stubbed
ComfyUI scripts (tests/harness/tabs.html), three.js served from vendor/three.

Needs Playwright with a Chromium and node; skipped without them.
Run: python -m unittest tests.test_previz_bake_browser
"""
import os
import shutil
import socket
import subprocess
import time
import unittest
import urllib.request
import json

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    sync_playwright = None

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SHOTS = os.environ.get("IMAGEVIEWER_TEST_SHOTS")   # a folder for screenshots, when set

# A box keyed at frames 0, 10 and 20 on translate; the Curve Editor docked and drawn.
SETUP = """async () => {
  const P = window.__panel;
  const { app } = await import('/scripts/app.js');
  app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
  P.setViewerToggleState(true);
  await P.spaceOpen('3d');
  await P.previzAddPrimitive('box');
  const it = P.previzSelectedItem();
  for (const f of [0, 10, 20]) { P.setFrame(f); P.previzKeyAll('position'); }
  // The values straight onto the keys: three curves apart from each other.
  const vals = { 0: [0, 0, 0], 10: [1, 2, -1], 20: [3, 1, 0] };
  for (const k of it.tracks.position) k.v = vals[k.f].slice();
  P.setFrame(5);
  P.setPanelDocked('curves', true);
  P.previzRefreshCurves();
  await new Promise((r) => setTimeout(r, 300));
  P.previzRefreshCurves();
  return it.id;
}"""

STATE = """() => {
  const P = window.__panel, h = P.curvesPanel;
  const it = P.previzSelectedItem();
  const dots = [...h.querySelectorAll('.kf-dot')].map((d) => {
    const r = d.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, axis: +d.dataset.axis, f: +d.dataset.f,
             chosen: d.classList.contains('chosen') };
  });
  const g = h.querySelector('.kf-graph').getBoundingClientRect();
  return { dots, graph: { l: g.left, t: g.top, r: g.right, b: g.bottom },
           keys: JSON.parse(JSON.stringify(it.tracks.position || [])),
           tans: h.querySelectorAll('.kf-tan').length,
           sel: (P._previzCurveSel || []).length };
}"""


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class BakeTests(unittest.TestCase):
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
        return pg

    def test_the_animate_menu_bakes_the_selection_as_one_undo_step(self):
        pg = self._page()
        try:
            before = pg.evaluate("() => window.__panel.previzSelectedItem().tracks.position.length")
            self.assertEqual(before, 3)
            # The menu entry is there and opens the form.
            pg.evaluate("() => window.__panel.previzMenuBarOpen('animate')")
            labels = pg.evaluate("() => [...window.__panel.container.querySelectorAll('.previz-menu-item')].map((e) => e.textContent)")
            self.assertTrue(any(l.startswith("Bake animation") for l in labels), labels)
            pg.keyboard.press("Escape")
            pg.evaluate("() => window.__panel.previzBakeDialog()")
            pop = pg.locator(".bake-pop")
            self.assertEqual(pop.count(), 1)
            pop.locator("input[name=to]").fill("20")
            pop.locator("input[name=from]").fill("0")
            pop.locator("button").click()
            res = pg.evaluate("""() => { const P = window.__panel, it = P.previzSelectedItem();
              return { n: it.tracks.position.length, fs: it.tracks.position.map((k) => k.f),
                       undo: P.previzCanUndo(), pop: P.container.querySelectorAll('.bake-pop, .bake-anchor').length }; }""")
            self.assertEqual(res["n"], 21)
            self.assertEqual(res["fs"], list(range(21)))
            self.assertEqual(res["pop"], 0)
            pg.evaluate("() => window.__panel.previzUndo()")
            self.assertEqual(pg.evaluate("() => window.__panel.previzSelectedItem().tracks.position.length"), 3)
            self.assertEqual(self.errors, [])
        finally:
            pg.close()

    def test_the_curve_editors_bake_takes_the_curves_on_screen_every_nth_frame(self):
        pg = self._page()
        try:
            btn = pg.locator(".curves-tool", has_text="Bake")
            self.assertEqual(btn.count(), 1)
            btn.click()
            pop = pg.locator(".bake-pop")
            pop.locator("input[name=from]").fill("0")
            pop.locator("input[name=to]").fill("20")
            pop.locator("input[name=step]").fill("4")
            pop.locator("button").click()
            fs = pg.evaluate("() => window.__panel.previzSelectedItem().tracks.position.map((k) => k.f)")
            self.assertEqual(fs, [0, 4, 8, 12, 16, 20])
            self.assertEqual(self.errors, [])
        finally:
            pg.close()


if __name__ == "__main__":
    unittest.main()
