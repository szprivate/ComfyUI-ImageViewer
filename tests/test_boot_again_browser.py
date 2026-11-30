"""The viewer loaded again when its first load failed (Sebastian 2026-11-30: in Safari the Image Viewer button
only came after a couple of reloads).

ComfyUI imports every script of the pack at once; Safari keeps a script whose load failed as failed until the
page is reloaded, so imageViewer.js never ran. js/imageViewer_boot.js imports nothing of the viewer's: in its
setup it sees the viewer did not register and imports it again from /imageviewer/js-<n>/ (a fresh address,
fresh modules), and the viewer registers late and starts itself. The harness server fails one of the viewer's
scripts once (HARNESS_FAIL_ONCE).

Needs Playwright with a browser and node; skipped without them.
Run: python -m unittest tests.test_boot_again_browser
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


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class BootAgainBrowserTests(unittest.TestCase):
    def serve(self, fail):
        port = _free_port()
        env = dict(os.environ, PORT=str(port))
        if fail:
            env["HARNESS_FAIL_ONCE"] = fail
        server = subprocess.Popen(["node", os.path.join(ROOT, "tests", "harness", "server.mjs"), ROOT], env=env,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(lambda: (server.kill(), server.wait()))
        for _ in range(50):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/boot.html", timeout=1).read()
                break
            except Exception:
                time.sleep(0.1)
        return port

    @classmethod
    def setUpClass(cls):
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
            cls.pw.stop()
            raise unittest.SkipTest("no browser for playwright")

    @classmethod
    def tearDownClass(cls):
        if getattr(cls, "browser", None):
            cls.browser.close()
        if getattr(cls, "pw", None):
            cls.pw.stop()

    def run_page(self, port):
        pg = self.browser.new_page(viewport={"width": 1400, "height": 900})
        self.addCleanup(pg.close)
        asked = []
        pg.on("request", lambda r: asked.append(r.url))
        pg.goto(f"http://127.0.0.1:{port}/boot.html")
        pg.wait_for_function("() => window.__boot", timeout=30000)
        return pg.evaluate("() => window.__boot"), asked

    def test_a_failed_script_brings_the_viewer_up_again_from_a_fresh_address(self):
        port = self.serve("imageViewer_frameMasks.js")
        boot, asked = self.run_page(port)
        self.assertTrue(boot["failed"], boot)                    # imageViewer.js did not come up at first
        self.assertFalse(boot["firstUp"], boot)
        self.assertTrue(boot["up"] and boot["late"], boot)       # ... and did through the boot check
        self.assertIn("ComfyUI.ImageViewer", boot["exts"])
        self.assertTrue(boot["panel"], "the late viewer ran its setup")
        again = [u for u in asked if "/imageviewer/js-" in u]
        self.assertTrue(any(u.endswith("/imageViewer.js") for u in again), again)
        # Its scripts came from the fresh address too, and ComfyUI's own scripts from where they always are.
        self.assertTrue(any(u.endswith("/imageViewer_frameMasks.js") for u in again), again)
        self.assertFalse([u for u in asked if "/imageviewer/scripts/" in u])

    def test_a_good_load_leaves_it_alone(self):
        port = self.serve(None)
        boot, asked = self.run_page(port)
        self.assertEqual(boot["failed"], [])
        self.assertTrue(boot["firstUp"] and boot["up"], boot)
        self.assertFalse(boot["late"], boot)
        self.assertFalse([u for u in asked if "/imageviewer/js-" in u])


if __name__ == "__main__":
    unittest.main()
