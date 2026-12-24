"""Mobile browser controls, with only the controller's local assets."""
from pathlib import Path
import shutil
import unittest
from urllib.parse import urlsplit

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    sync_playwright = None

ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(sync_playwright, "needs Playwright")
class ControllerHUD(unittest.TestCase):
    def test_landscape_and_sticks(self):
        with sync_playwright() as pw:
            binary = shutil.which("chromium") or pw.chromium.executable_path
            if not Path(binary).exists():
                self.skipTest("needs Chromium")
            browser = pw.chromium.launch(executable_path=binary)
            page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            page.set_default_timeout(5000)

            def asset(route):
                name = urlsplit(route.request.url).path[1:] or "index.html"
                if name not in ("index.html", "controller.js", "three.module.js", "three.core.js"):
                    return route.abort()
                folder = "vendor/three" if name.startswith("three") else "vcam"
                route.fulfill(path=ROOT / folder / name)

            page.route("**/*", asset)
            page.add_init_script("window.WebSocket = class {}")
            page.goto("https://controller.test/#test")
            page.wait_for_selector("#rotate")
            for width, height in [(568, 320), (667, 300), (844, 390)]:
                page.set_viewport_size({"width": width, "height": height})
                page.click("#lens")
                self.assertTrue(page.evaluate("""() => {
                    const r = id => document.getElementById(id).getBoundingClientRect();
                    return Math.abs(r("screen").width/r("screen").height-16/9)<.001 &&
                        r("move").right<r("motion").left && r("look").left>r("still").right &&
                        r("sliders").bottom<r("motion").top;
                }"""))
                page.click("#lens")
            session = page.context.new_cdp_session(page)

            def touch(kind, points):
                session.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [
                    {"x": x, "y": y, "id": i} for i, (x, y) in enumerate(points)]})

            touch("touchStart", [(72, 318), (772, 318)])
            touch("touchMove", [(40, 290), (803, 300)])
            page.wait_for_function("document.querySelectorAll('.pad.active').length===2")
            self.assertEqual(page.evaluate("visualViewport.scale"), 1)
            touch("touchEnd", [])
            page.wait_for_function("!document.querySelector('.pad.active')")
            self.assertTrue(page.evaluate("[...document.querySelectorAll('.pad span')].every(s=>!s.style.transform)"))
            touch("touchStart", [(395, 160), (450, 160)])
            touch("touchMove", [(240, 160), (610, 160)])
            touch("touchEnd", [])
            self.assertEqual(page.evaluate("visualViewport.scale"), 1)
            page.click("#full")
            page.wait_for_function("!!document.fullscreenElement")
            page.click("#full")
            page.wait_for_function("!document.fullscreenElement")
            page.evaluate("document.documentElement.requestFullscreen = undefined")
            page.evaluate("document.documentElement.webkitRequestFullscreen = undefined")
            page.click("#full")
            page.wait_for_selector("#install[open]")
            page.click("#install button")
            self.assertFalse(page.is_visible("#install"))
            browser.close()
