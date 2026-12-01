"""Pictures, films and sequences from the file browser into the History, in a real browser: the REAL viewer js
against stubbed ComfyUI scripts (tests/harness/tabs.html).

Two ways in (Sebastian 2026-12-01): a row's right-click "Add to History", and rows dragged onto the History
panel - anywhere for no group, on a group's heading for that group. Neither switches tabs or opens anything.
Models and sound are not offered.

Needs Playwright with Chrome / Edge (or Playwright's Chromium) and node; skipped without them.
Run: python -m unittest tests.test_history_add_from_files_browser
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
SHOTS = os.environ.get("HISTORY_ADD_SHOTS")

# A folder with two stills, a film, a three-frame sequence and a model; browse_frames answers like the server.
SETUP = """async () => {
  const P = window.__panel;
  const D = 'D:/shots';
  const f = (name, kind) => ({ name, path: `${D}/${name}`, kind, size: 1000, mtime: 1 });
  const files = [f('a.png', 'image'), f('b.png', 'image'), f('clip.mp4', 'video'), f('model.glb', 'model'),
                 f('seq.0001.png', 'image'), f('seq.0002.png', 'image'), f('seq.0003.png', 'image')];
  const inner = window.__fetchApi;
  window.__fetchApi = async (p, opts) => {
    const j = (o) => ({ ok: true, status: 200, json: async () => o });
    const path = p.split('?')[0];
    if (path === '/imageviewer/browse') return j({ path: D, parent: null, dirs: [], truncated: false, roots: [], files });
    if (path === '/imageviewer/browse_frames') {
      const paths = JSON.parse(opts.body).paths;
      return j({ frames: paths.map((p) => p.endsWith('.mp4')
        ? { kind: 'video', path: p, name: p.split('/').pop(), external: true, fps: 24 }
        : { path: p, name: p.split('/').pop(), external: true }), missing: [] });
    }
    return inner(p, opts);
  };
  if (!P.isPanelDocked('history')) P.setPanelDocked('history', true);
  P.toggleFileBrowser(true);
  P.toggleBrowserFold(true);
  await P.browseTo(D);
  for (let i = 0; i < 50 && !P.browserPanel.querySelector('.browser-row.is-file'); i++) await new Promise((r) => setTimeout(r, 50));
  // One render in a group already, so there is a heading to drop on.
  P.pushHistorySnapshot('folder_history', [{ path: 'D:/out/r1.png', filename: 'r1.png', type: 'output', group: 'Renders' }]);
  // Another tab is up: adding must leave it there.
  P.allTabs.folder_a = [{ path: 'D:/out/a0.png', filename: 'a0.png', type: 'output' }];
  P.tabLabels.folder_a = 'Tab A';
  if (!P.tabOrder.includes('folder_a')) P.tabOrder.push('folder_a');
  P._rebuildTabBar(null);
  P.switchTab('folder_a');
  P._historyPanelSig = null;
  P.renderHistoryPanel();
}"""

ROW = "(name) => [...window.__panel.browserPanel.querySelectorAll('.browser-row.is-file')].find((r) => r.querySelector('.b-name').textContent === name)"

HISTORY = """() => window.__panel.history.all.map((s) => s.map((f) => f.name || f.filename).join('+')
  + (s[0].group ? ' @' + s[0].group : '') + (s[0].kind === 'video' ? ' (film)' : ''))"""


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class HistoryAddFromFilesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.port = _free_port()
        env = dict(os.environ, PORT=str(cls.port), HARNESS_MEDIA="1")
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
        cls.server.terminate()
        cls.server.wait(5)

    def page(self):
        pg = self.browser.new_page(viewport={"width": 1500, "height": 950})
        self.addCleanup(pg.close)
        self.errors = []
        pg.on("pageerror", lambda e: self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("window.__ready===true", timeout=20000)
        pg.evaluate(SETUP)
        self.before = pg.evaluate("() => window.__panel.activeTab")
        self.assertEqual(self.before, "folder_a")
        return pg

    def history(self, pg):
        return pg.evaluate(HISTORY)

    def menu_items(self, pg, names):
        """Pick `names` (Ctrl+click) and right-click the first; -> the menu's rows."""
        pg.evaluate(f"""(names) => {{ const row = {ROW};
          names.forEach((n, i) => row(n).querySelector('.b-name').dispatchEvent(new MouseEvent('click', {{ bubbles: true, ctrlKey: i > 0 }})));
          const r = row(names[0]).getBoundingClientRect();
          row(names[0]).dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, cancelable: true, clientX: r.x + 5, clientY: r.y + 5 }})); }}""",
                    names)
        return pg.evaluate("() => [...window.__panel.container.querySelectorAll('#thumb-ctx-menu .thumb-ctx-item')].map((e) => e.textContent)")

    def drag(self, pg, names, target):
        """Drag rows `names` (picked first) onto `target` (a JS expression for an element); -> whether the target
        said it takes them (dragover's preventDefault)."""
        return pg.evaluate(f"""async (names) => {{ const row = {ROW};
          names.forEach((n, i) => row(n).querySelector('.b-name').dispatchEvent(new MouseEvent('click', {{ bubbles: true, ctrlKey: i > 0 }})));
          const dt = new DataTransfer();
          row(names[0]).dispatchEvent(new DragEvent('dragstart', {{ bubbles: true, cancelable: true, dataTransfer: dt }}));
          const el = {target};
          const r = el.getBoundingClientRect();
          const at = {{ bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: r.x + 10, clientY: r.y + 6 }};
          const over = new DragEvent('dragover', at);
          el.dispatchEvent(over);
          const lit = window.__panel.historyPanel.classList.contains('files-drop') || el.classList.contains('drop');
          el.dispatchEvent(new DragEvent('drop', at));
          row(names[0]).dispatchEvent(new DragEvent('dragend', {{ bubbles: true, dataTransfer: dt }}));
          for (let i = 0; i < 40 && !window.__panel.history.all.some((s) => s[0].name === names[0]); i++) await new Promise((r) => setTimeout(r, 25));
          return {{ taken: over.defaultPrevented, lit, after: window.__panel.historyPanel.classList.contains('files-drop') }}; }}""",
                           names)

    def shot(self, pg, name):
        if SHOTS:
            os.makedirs(SHOTS, exist_ok=True)
            pg.screenshot(path=os.path.join(SHOTS, name))

    def test_add_to_history_from_the_right_click_menu(self):
        pg = self.page()
        items = self.menu_items(pg, ["a.png", "clip.mp4", "model.glb"])
        self.assertIn("\u2795 Add 2 to History", items, "a model is not counted")
        self.shot(pg, "browser-add-to-history-menu.png")
        pg.evaluate("() => window.__panel.container.querySelector('#thumb-ctx-menu .browser-add-history').click()")
        pg.wait_for_function("() => window.__panel.history.all.length === 3")
        self.assertEqual(self.history(pg), ["a.png", "clip.mp4 (film)", "r1.png @Renders"],
                         "in the browser's order, reading down the strip; nothing is grouped")
        self.assertEqual(pg.evaluate("() => window.__panel.activeTab"), self.before, "nothing is switched to")
        # A model alone offers no row.
        self.assertFalse(any("History" in t for t in self.menu_items(pg, ["model.glb"])))
        self.assertEqual(self.errors, [])

    def test_a_folded_sequence_goes_in_as_one_snapshot(self):
        pg = self.page()
        seq = pg.evaluate("() => window.__panel.browserPanel.querySelector('.browser-row.is-seq .b-name').textContent")
        self.assertIn("\u2795 Add to History", self.menu_items(pg, [seq]))
        pg.evaluate("() => window.__panel.container.querySelector('#thumb-ctx-menu .browser-add-history').click()")
        pg.wait_for_function("() => window.__panel.history.all.length === 2")
        self.assertEqual(self.history(pg)[0], "seq.0001.png+seq.0002.png+seq.0003.png")
        self.assertEqual(self.errors, [])

    def test_rows_dropped_on_the_history_go_in_and_on_a_heading_into_its_group(self):
        pg = self.page()
        got = self.drag(pg, ["b.png", "clip.mp4"], "window.__panel.historyStrip")
        self.assertTrue(got["taken"] and got["lit"], got)
        self.assertFalse(got["after"], "the drop mark goes away")
        self.assertEqual(self.history(pg), ["b.png", "clip.mp4 (film)", "r1.png @Renders"])
        self.assertEqual(pg.evaluate("() => window.__panel.activeTab"), self.before)
        self.shot(pg, "history-after-drop.png")
        got = self.drag(pg, ["a.png"], "[...window.__panel.historyStrip.querySelectorAll('.history-group')].find((h) => h.dataset.group === 'Renders')")
        self.assertTrue(got["taken"], got)
        self.assertIn("a.png @Renders", self.history(pg), "a heading takes them into its group")
        self.assertEqual(self.errors, [])

    def test_a_history_thumbnail_dragged_in_the_strip_is_not_added_again(self):
        pg = self.page()
        taken = pg.evaluate("""() => { const P = window.__panel, t = P.historyStrip.querySelector('.history-thumb');
          const dt = new DataTransfer(); t.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
          const ev = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
          P.historyStrip.dispatchEvent(ev); t.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
          return ev.defaultPrevented; }""")
        self.assertFalse(taken)
        self.assertEqual(len(self.history(pg)), 1)


if __name__ == "__main__":
    unittest.main()
