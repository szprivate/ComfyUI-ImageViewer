"""Send to Image Viewer's widgets in groups and its save-in-the-shot choices, in a real browser.

The REAL nodeTools / Parameters panel js against stubbed ComfyUI scripts (tests/harness/tabs.html), with a
stand-in node class whose configure / serialize put values on the widgets by position as LiteGraph does:

- the widgets are shown group by group, while a workflow keeps holding the values in the server's order
  (a saved workflow loads into the right widgets, and is saved again exactly as it was);
- the shot choices (save_in_context, path_key, version, suffix) show only with saving on and an AYON /
  agentY context node in the graph, and then filename_prefix steps aside;
- the Parameters panel draws the rows under headings that fold, the Save heading naming the path.

Needs Playwright with an installed Edge or Chrome and node; skipped without them.
Run: python -m unittest tests.test_send_node_groups_browser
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

# The node as the server defines it (the widget order of src/nodes.py; tests/test_send_groups.mjs DEF).
SETUP = r"""async () => {
  const { app } = await import('/scripts/app.js');
  const T = await import('/extensions/viewer/imageViewer_nodeTools.js');
  const DEF = [["tab_name", ""], ["save_to_output", false], ["file_format", "png"], ["fps", 24],
    ["filename_prefix", "ImageViewer"], ["is_sequence", false], ["first_frame_number", 1001], ["padding", 4],
    ["bit_depth", "auto"], ["compression", "auto"], ["quality", 90], ["compress_level", 4], ["codec", "auto"],
    ["group", ""], ["label", ""], ["alpha", "auto"], ["destutter", false], ["destutter_sensitivity", 0.5],
    ["save_in_context", true], ["path_key", "auto"], ["version", 1], ["suffix", ""]];
  function Node() {
    this.id = 7; this.type = 'ImageViewerSend'; this.title = 'Send'; this.size = [300, 200];
    this.inputs = []; this.outputs = [{ name: 'image' }];
    this.widgets = DEF.map(([name, value]) => ({ name, value, type: typeof value === 'boolean' ? 'toggle' : 'text',
                                                  options: {}, computeSize: () => [200, 20] }));
    this.onNodeCreated && this.onNodeCreated();
  }
  // LiteGraph's own: values by position onto the widgets, and back.
  Node.prototype.configure = function (info) {
    (info.widgets_values || []).forEach((v, i) => { if (this.widgets[i]) this.widgets[i].value = v; });
    this.onConfigure && this.onConfigure(info);
  };
  Node.prototype.serialize = function () { return { id: this.id, widgets_values: this.widgets.map((w) => w.value) }; };
  Node.prototype.computeSize = function () { return [300, 200]; };
  Node.prototype.setSize = function (s) { this.size = s; };
  Node.prototype.removeOutput = function () {};
  Node.prototype.addOutput = function () {};
  T.registerSendNode(Node, { name: 'ImageViewerSend', output: ['*'], input: { required: { fps: ['FLOAT', {
      imageviewer_video_formats: ['mp4'] }] }, optional: {} } });
  window.__DEF = DEF.map(([n]) => n);
  window.__Node = Node;
  window.__app = app;
  app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
  app.graph.getNodeById = (id) => (app.graph._nodes || []).find((n) => String(n.id) === String(id)) || null;
  window.__shown = (n) => n.widgets.filter((w) => !w.hidden).map((w) => w.name);
}"""

AYON = ('{"context": {}, "instances": [{"folderPath": "/03_sequences/spec/spec_0210", '
        '"task": "comp", "active": true}]}')


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class SendNodeGroupsTests(unittest.TestCase):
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
        cls.server.terminate()
        cls.server.wait(5)

    def page(self):
        pg = self.browser.new_page(viewport={"width": 1500, "height": 950})
        self.addCleanup(pg.close)
        self.errors = []
        pg.on("pageerror", lambda e: None if "/imageviewer/lib/three/" in str(e) else self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("window.__ready===true", timeout=20000)
        pg.evaluate("() => localStorage.clear()")
        pg.evaluate(SETUP)
        return pg

    def test_widgets_are_shown_in_groups_and_saved_in_the_servers_order(self):
        pg = self.page()
        st = pg.evaluate("""() => {
          const n = new __Node();
          const order = n.widgets.map((w) => w.name);
          // A workflow saved before the shot choices: 18 values in the server's order.
          const old = __DEF.slice(0, 18).map((name, i) => name === 'filename_prefix' ? 'shots/hero'
                        : name === 'group' ? 'Characters' : name === 'save_to_output' ? true
                        : name === 'destutter_sensitivity' ? 0.8 : n.widgets.find((w) => w.name === name).value);
          n.configure({ widgets_values: old });
          const v = (name) => n.widgets.find((w) => w.name === name).value;
          return { order, prefix: v('filename_prefix'), group: v('group'), saving: v('save_to_output'),
                   sens: v('destutter_sensitivity'), key: v('path_key'), version: v('version'),
                   saved: n.serialize().widgets_values, def: __DEF };
        }""")
        self.assertEqual(st["order"][:3], ["group", "label", "tab_name"])
        self.assertEqual(st["order"][3:6], ["save_to_output", "file_format", "save_in_context"])
        self.assertEqual(st["order"][-2:], ["destutter", "destutter_sensitivity"])
        self.assertEqual((st["prefix"], st["group"], st["saving"], st["sens"]), ("shots/hero", "Characters", True, 0.8))
        self.assertEqual((st["key"], st["version"]), ("auto", 1), "what the old workflow did not hold keeps its default")
        saved = dict(zip(st["def"], st["saved"]))
        self.assertEqual(len(st["saved"]), len(st["def"]))
        self.assertEqual((saved["filename_prefix"], saved["group"], saved["tab_name"]), ("shots/hero", "Characters", ""))
        self.assertEqual(st["saved"][st["def"].index("filename_prefix")], "shots/hero", "saved in the server's order")
        self.assertEqual(self.errors, [])

    def test_the_shot_choices_show_with_a_context_node_and_replace_the_prefix(self):
        pg = self.page()
        pg.evaluate("""() => { const n = new __Node(); __app.graph._nodes = [n]; window.__n = n;
                               n.widgets.find((w) => w.name === 'save_to_output').value = true;
                               n.imageViewerSyncOutputWidgets(); }""")
        shown = pg.evaluate("() => __shown(__n)")
        self.assertIn("filename_prefix", shown)
        self.assertNotIn("path_key", shown)
        pg.evaluate("""(info) => { __app.graph._nodes.push({ id: 1, type: 'AYON Context', mode: 0,
                                   widgets: [{ name: 'ayon_context_info', value: info }] }); }""", AYON)
        pg.wait_for_function("() => __shown(__n).includes('path_key')", timeout=4000)
        shown = pg.evaluate("() => __shown(__n)")
        for name in ("save_in_context", "path_key", "version", "suffix"):
            self.assertIn(name, shown)
        self.assertNotIn("filename_prefix", shown)
        pre = pg.evaluate("() => __n.imageViewerSavePreview()")
        self.assertEqual(pre, "spec/spec_0210/images/v001/spec_0210_v001_")
        # Switched off: the prefix is back; saving off: none of them.
        pg.evaluate("""() => { const w = __n.widgets.find((w) => w.name === 'save_in_context');
                               w.value = false; w.callback && w.callback(false); }""")
        shown = pg.evaluate("() => __shown(__n)")
        self.assertIn("filename_prefix", shown)
        self.assertIn("save_in_context", shown)
        self.assertNotIn("path_key", shown)
        pg.evaluate("""() => { const w = __n.widgets.find((w) => w.name === 'save_to_output');
                               w.value = false; w.callback && w.callback(false); }""")
        self.assertNotIn("save_in_context", pg.evaluate("() => __shown(__n)"))
        # The context node gone: the choices go with it.
        pg.evaluate("""() => { const w = __n.widgets.find((w) => w.name === 'save_to_output'); w.value = true;
                               w.callback && w.callback(true); __app.graph._nodes = [__n]; }""")
        pg.wait_for_function("() => !__shown(__n).includes('save_in_context')", timeout=4000)
        self.assertEqual(self.errors, [])

    def test_the_parameters_panel_draws_the_groups_and_the_save_path(self):
        pg = self.page()
        st = pg.evaluate("""async (info) => {
          const P = window.__panel;
          const n = new __Node(); n.widgets.find((w) => w.name === 'save_to_output').value = true;
          __app.graph._nodes = [n, { id: 1, type: 'AYON Context', mode: 0, widgets: [{ name: 'ayon_context_info', value: info }] }];
          n._imageViewerShot = null; n._imageViewerShotKey = '';
          await new Promise((r) => setTimeout(r, 1300));                   // the context watch
          P.currentParamNodeId = 7; P.updateParamsPanel(true); P._paramsNotesSync(7);
          const root = P.paramsContent;
          const heads = [...root.querySelectorAll('.param-group')].map((g) => g.dataset.group);
          const saveRows = [...root.querySelectorAll('.param-group[data-group="save"] .param-row')].map((r) => r.dataset.paramName);
          const note = root.querySelector('.param-group[data-group="save"] .param-group-note').textContent;
          root.querySelector('.param-group[data-group="sequence"] .param-group-head').click();
          return { heads, saveRows, note, folded: root.querySelector('.param-group[data-group="sequence"]').classList.contains('folded'),
                   kept: JSON.parse(localStorage.getItem('imageviewer.viewer.paramGroupFolds') || '{}') };
        }""", AYON)
        self.assertEqual(st["heads"], ["viewer", "save", "sequence", "destutter"])
        self.assertEqual(st["saveRows"], ["save_to_output", "file_format", "save_in_context", "path_key", "version", "suffix"])
        self.assertEqual(st["note"], "→ spec/spec_0210/images/v001/spec_0210_v001_")
        self.assertTrue(st["folded"])
        self.assertEqual(st["kept"], {"sequence": True})
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
