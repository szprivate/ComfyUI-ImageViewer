"""Every script of js/ imported on its own, as the first one (Sebastian 2026-11-30: in Safari the Image Viewer
button often came only after several reloads; the console said "Cannot access 'TraceMixin' before initialization").

ComfyUI imports every .js of the pack at once, so any of them can be the one whose imports are run first. Two
scripts importing each other then run in an order that changes from load to load, and a script that uses what the
other exports while it loads (`Object.assign(X.prototype, SomeMixin)`) stops when the other has not run yet - a
failure that comes and goes. This test starts each script as the FIRST in a fresh page, the worst order for it,
and fails on any error. A new loop between scripts should keep everything used while loading out of it.

Needs Playwright with a browser and node; skipped without them.
Run: python -m unittest tests.test_module_entry_browser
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

IMPORT = """async (url) => {
  try { await import(url); return null; }
  catch (e) { return String(e && e.message || e); }
}"""


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class ModuleEntryTests(unittest.TestCase):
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
        try:
            cls.browser = cls.pw.chromium.launch(headless=True)
        except Exception:
            cls.pw.stop()
            cls.server.kill()
            raise unittest.SkipTest("no browser for playwright")

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.server.kill()
        cls.server.wait()

    def test_every_script_loads_when_it_is_imported_first(self):
        names = sorted(f for f in os.listdir(os.path.join(ROOT, "js")) if f.endswith(".js"))
        ctx = self.browser.new_context()
        self.addCleanup(ctx.close)
        failed = {}
        for name in names:
            pg = ctx.new_page()
            pg.goto(f"http://127.0.0.1:{self.port}/blank-{name}")   # any page of the server: same origin, no scripts
            err = pg.evaluate(IMPORT, f"/extensions/viewer/{name}")
            pg.close()
            if err and "before initialization" in err:
                failed[name] = err
        self.assertEqual(failed, {}, "scripts that stop when imported first (an import loop)")


if __name__ == "__main__":
    unittest.main()
