"""Auto tangents on Roto keys, in a real browser (Sebastian 2026-12-04: "add an auto tangent option to
the curve editors"). A Roto key's handles live in each segment's 0..1 square; an auto key's are worked
out from the keys on either side (imageViewer_autoTangent.js), follow a key that moves, and are written
as numbers on save so roto_raster.py renders the same timing.

Needs Playwright with a Chromium and node; skipped without them.
Run: python -m unittest tests.test_roto_auto_tangent_browser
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
SHOTS = os.environ.get("IMAGEVIEWER_TEST_SHOTS")   # a folder for screenshots, when set


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class RotoAutoTangentTests(unittest.TestCase):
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
        return pg

    def test_an_auto_roto_key_takes_its_handles_from_its_neighbours(self):
        pg = self._page()
        try:
            got = pg.evaluate("""() => {
                const P = window.__panel;
                const layer = { keyframes: { 0: [], 10: [], 30: [] }, tangents: {} };
                layer.tangents[10] = Object.assign(P._rotoKeyTangent(layer, 10), P._rotoEasePreset('auto'));
                const live = P._rotoKeyTangent(layer, 10);
                layer.keyframes[20] = layer.keyframes[30]; delete layer.keyframes[30];   // the last key retimed
                const moved = P._rotoKeyTangent(layer, 10);
                P._rotoBakeAuto(layer);
                const baked = { ...layer.tangents[10] };
                P._rotoSetKeyTangent(layer, 10, { oy: 0.1 });                            // by hand: not auto now
                return { live, moved, baked, hand: P._rotoKeyTangent(layer, 10) }; }""")
            # Progress 0, 1, 2 at frames 0, 10, 30: slope 1/15 through frame 10 -> out 0.444, in 0.778.
            self.assertTrue(got["live"]["auto"])
            self.assertAlmostEqual(got["live"]["oy"], 4 / 9)
            self.assertAlmostEqual(got["live"]["iy"], 1 - 2 / 9)
            # Even spacing now: straight on through the key (the handles on the line).
            self.assertAlmostEqual(got["moved"]["oy"], 1 / 3)
            self.assertAlmostEqual(got["moved"]["iy"], 2 / 3)
            self.assertAlmostEqual(got["baked"]["oy"], 1 / 3)
            self.assertTrue(got["baked"]["auto"])
            self.assertFalse(got["hand"]["auto"])
            self.assertAlmostEqual(got["hand"]["oy"], 0.1)
            self.assertEqual(self.errors, [])
        finally:
            pg.close()


if __name__ == "__main__":
    unittest.main()
