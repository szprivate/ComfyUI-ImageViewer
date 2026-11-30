"""Dropdowns as the viewer's own lists, in a real browser (Sebastian 2026-11-30: "Dropdown menus from the
Parameters panel are displayed on the wrong monitor").

A press on a <select> in the viewer opens a `.iv-select-menu` inside the viewer's container, under the select,
instead of the browser's own list; a pick sets the value and fires change as the browser would. Popped out into
its own window the list is in that window's document. The keys work too (arrows, Enter, Escape).

Needs Playwright with a browser and node; skipped without them.
Run: python -m unittest tests.test_select_menu_browser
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

OPEN_CAMERA = """async () => {
  const P = window.__panel;
  const { app } = await import('/scripts/app.js');
  app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
  P.setViewerToggleState(true);
  await P.spaceOpen('3d');
  await P.previzAddPrimitive('box');
  P._modelView().setPaneLayout('single');
  P.previzAddCamera();
  await new Promise((r) => setTimeout(r, 300));
  return !!P.paramsPanel.querySelector("[data-ch='filmFit'] select");
}"""

MENU = """() => { const P = window.__panel, m = P.container.querySelector('.iv-select-menu');
  if (!m) return null;
  const r = m.getBoundingClientRect(), s = P.paramsPanel.querySelector("[data-ch='filmFit'] select").getBoundingClientRect();
  return { rows: [...m.querySelectorAll('.previz-menu-item')].map((b) => b.textContent),
           cur: (m.querySelector('.cur') || {}).textContent || null, hi: (m.querySelector('.hi') || {}).textContent || null,
           inContainer: m.parentNode === P.container, doc: m.ownerDocument === P.container.ownerDocument,
           below: r.top >= s.bottom - 1, left: Math.round(r.left - s.left), wide: r.width >= s.width - 1 }; }"""


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class SelectMenuBrowserTests(unittest.TestCase):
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

    def page(self):
        pg = self.browser.new_page(viewport={"width": 1400, "height": 900})
        self.addCleanup(pg.close)
        self.errors = []
        pg.on("pageerror", lambda e: self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
        self.assertTrue(pg.evaluate(OPEN_CAMERA))
        return pg

    def press_select(self, frame):
        x, y = frame.evaluate("""() => { const s = window.__panel.paramsPanel.querySelector("[data-ch='filmFit'] select");
            s.scrollIntoView({ block: 'nearest' }); const r = s.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }""")
        return x, y

    def test_a_press_opens_the_viewers_own_list_and_a_pick_changes_the_value(self):
        pg = self.page()
        pg.evaluate("""() => { const s = window.__panel.paramsPanel.querySelector("[data-ch='filmFit'] select");
            window.__changes = 0; s.addEventListener('change', () => window.__changes++); }""")
        before = pg.evaluate("() => window.__panel.paramsPanel.querySelector(\"[data-ch='filmFit'] select\").value")
        x, y = self.press_select(pg)
        pg.mouse.click(x, y)
        m = pg.evaluate(MENU)
        self.assertIsNotNone(m, "the viewer's list opened")
        self.assertTrue(m["inContainer"] and m["doc"], m)
        self.assertTrue(m["below"] and m["wide"], m)
        self.assertLessEqual(abs(m["left"]), 8, m)   # under it (pulled in at the viewer's edge)
        self.assertGreaterEqual(len(m["rows"]), 3, m)
        self.assertIsNotNone(m["cur"], m)
        # Pick another row: the value changes, change fires once, the list goes, the camera follows.
        other = pg.evaluate("""() => [...window.__panel.container.querySelectorAll('.iv-select-menu .previz-menu-item')]
            .findIndex((b) => !b.classList.contains('cur'))""")
        pg.locator(".iv-select-menu .previz-menu-item").nth(other).click()
        after = pg.evaluate("""() => ({ v: window.__panel.paramsPanel.querySelector("[data-ch='filmFit'] select").value,
            changes: window.__changes, open: !!window.__panel.container.querySelector('.iv-select-menu'),
            fit: window.__panel.previzSelectedItem().filmFit || 'horizontal' })""")
        self.assertNotEqual(after["v"], before)
        self.assertEqual(after["changes"], 1)
        self.assertFalse(after["open"])
        self.assertEqual(after["fit"], after["v"])
        # A press elsewhere closes an open list without a change.
        pg.mouse.click(x, y)
        self.assertIsNotNone(pg.evaluate(MENU))
        pg.mouse.click(5, 5)
        self.assertIsNone(pg.evaluate(MENU))
        self.assertEqual(pg.evaluate("() => window.__changes"), 1)
        self.assertEqual(self.errors, [])

    def test_the_keys_open_move_and_pick(self):
        pg = self.page()
        pg.evaluate("() => window.__panel.paramsPanel.querySelector(\"[data-ch='filmFit'] select\").focus()")
        start = pg.evaluate("() => window.__panel.paramsPanel.querySelector(\"[data-ch='filmFit'] select\").selectedIndex")
        pg.keyboard.press("ArrowDown")
        m = pg.evaluate(MENU)
        self.assertIsNotNone(m)
        self.assertEqual(m["hi"], m["cur"])
        pg.keyboard.press("ArrowDown")
        pg.keyboard.press("Enter")
        self.assertIsNone(pg.evaluate(MENU))
        self.assertEqual(pg.evaluate("() => window.__panel.paramsPanel.querySelector(\"[data-ch='filmFit'] select\").selectedIndex"),
                         start + 1)
        pg.keyboard.press(" ")
        self.assertIsNotNone(pg.evaluate(MENU))
        pg.keyboard.press("Escape")
        self.assertIsNone(pg.evaluate(MENU))
        self.assertEqual(self.errors, [])

    def test_popped_out_the_list_opens_in_the_popout_window(self):
        pg = self.page()
        with pg.context.expect_page() as pop:
            pg.evaluate("() => window.__panel.toggleUndock()")
        win = pop.value
        pg.wait_for_function("() => __panel.popoutWindow && __panel.container.ownerDocument === __panel.popoutWindow.document",
                             timeout=10000)
        win.wait_for_load_state()
        win.set_viewport_size({"width": 1400, "height": 900})
        win.wait_for_timeout(400)
        # A press on the select there (the popout's own layout may put another panel over it at this size,
        # so the press is given to the select itself).
        win.evaluate("""() => { const s = document.querySelector('.panel-container [data-ch="filmFit"] select');
            s.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, composed: true, cancelable: true, view: window })); }""")
        inside = win.evaluate("""() => { const m = document.querySelector('.panel-container > .iv-select-menu');
            return m ? m.querySelectorAll('.previz-menu-item').length : 0; }""")
        self.assertGreaterEqual(inside, 3, "the list is drawn in the popped-out window")
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
