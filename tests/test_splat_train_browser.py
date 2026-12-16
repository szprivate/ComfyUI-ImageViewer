"""Train Gaussian splat in a real browser: the 3D World menu opens the dialog, the Dataset picture sets are offered,
Train posts to /imageviewer/splat_train, the progress follows the cameras then the steps, Stop works, and the
finished splat joins the History. The REAL viewer js against stubbed ComfyUI scripts (tests/harness/tabs.html).
Needs Playwright and node; skipped without them. Run: python -m unittest tests.test_splat_train_browser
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
SHOTS = os.environ.get("SPLAT_SHOTS", "")

STUB = """() => {
  const real = window.__fetchApi;
  window.__calls = [];
  window.__pushed = [];
  let polls = 0;
  const ok = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
  window.__fetchApi = async (p, o) => {
    if (p === '/imageviewer/lora/datasets') return ok({ datasets: [
      { name: 'cat', kind: 'character', included: 20, updated: 9 },
      { name: 'few', kind: 'scene', included: 3, updated: 1 },
      { name: 'hall', kind: 'scene', included: 64, updated: 5 } ] });
    if (p === '/imageviewer/splat_train') {
      const b = JSON.parse(o.body);
      window.__calls.push(b);
      if (b.action === 'stop') return ok({ ok: true, id: b.id, state: 'stopped' });
      return ok({ ok: true, id: 't1', state: 'running', stage: 'starting', phase: 'Starting' });
    }
    if (p.startsWith('/imageviewer/splat_train?')) {
      polls += 1;
      if (window.__hold) return ok({ id: 't1', state: 'running', stage: 'posing', phase: 'Matching the pictures (every pair)', elapsed: 40 });
      if (polls === 1) return ok({ id: 't1', state: 'running', stage: 'posing', phase: 'Matching the pictures (every pair)', elapsed: 40 });
      if (polls === 2) return ok({ id: 't1', state: 'running', stage: 'training', step: 3500, steps: 7000, eta_s: 90, elapsed: 200 });
      return ok({ id: 't1', state: 'done', stage: 'training', splat: '/o/splats/hall/hall.ply', splat_lite: '/o/splats/hall/hall_lite.ply',
                  preview: '/o/splats/hall/hall_preview.png', splats: 1234567 });
    }
    if (p === '/imageviewer/push') { window.__pushed.push(JSON.parse(o.body)); return ok({ ok: true }); }
    return real(p, o);
  };
}"""


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class SplatTrainTests(unittest.TestCase):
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
        # The harness serves no three.js: a 3D tab's viewport cannot load here, which is not what is tested.
        pg.on("pageerror", lambda e: None if "/imageviewer/lib/three/" in str(e) else self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("window.__ready===true", timeout=20000)
        pg.evaluate("() => localStorage.clear()")
        return pg

    def test_the_world_menu_trains_a_picture_set_and_the_splat_joins_the_history(self):
        pg = self.page()
        pg.evaluate(STUB)
        out = pg.evaluate("""async () => {
          const P = window.__panel;
          P.setViewerToggleState(true);
          P._splatPollMs = 30;
          P.previzNewTab('hall');
          const entry = P._previzWorldBarEntries().find((e) => e && e.label === 'Train Gaussian splat…');
          entry.run();
          const root = P.shadowRoot;
          const dlg = () => root.querySelector('.splat-train');
          for (let i = 0; i < 60 && !(dlg() && dlg().querySelector('.splat-dataset option[value=hall]')); i++) await new Promise((r) => setTimeout(r, 50));
          const options = [...dlg().querySelectorAll('.splat-dataset option')].map((o) => o.textContent);
          const picked = dlg().querySelector('.splat-dataset').value;
          // too few pictures: Train is off and says why
          const sel = dlg().querySelector('.splat-dataset');
          sel.value = 'few'; sel.dispatchEvent(new Event('change'));
          const few = { off: dlg().querySelector('.splat-go').disabled, msg: dlg().querySelector('.rd-message').textContent };
          sel.value = 'hall'; sel.dispatchEvent(new Event('change'));
          dlg().querySelector('.splat-quality').value = 'quick';
          dlg().querySelector('.splat-go').click();
          const seen = [];
          for (let i = 0; i < 200 && P._splatRun && P._splatRun.state === 'running'; i++) {
            const m = dlg() && dlg().querySelector('.rd-message').textContent;
            if (m && !seen.includes(m)) seen.push(m);
            await new Promise((r) => setTimeout(r, 10));
          }
          for (let i = 0; i < 50 && !window.__pushed.length; i++) await new Promise((r) => setTimeout(r, 20));
          return { options, picked, few, seen, calls: window.__calls, pushed: window.__pushed, state: P._splatRun.state,
                   name: dlg().querySelector('.splat-name').value };
        }""")
        self.assertEqual(out["options"][0], "hall — 64 pictures")
        self.assertIn("cat — 20 pictures (character dataset)", out["options"])
        self.assertEqual(out["picked"], "hall")
        self.assertTrue(out["few"]["off"])
        self.assertIn("at least 8", out["few"]["msg"])
        self.assertEqual(out["calls"], [{"dataset": "hall", "name": "hall", "quality": "quick", "max_splats": 3000000,
                                         "sh_degree": 3}])
        self.assertTrue(any("Matching the pictures" in s for s in out["seen"]), out["seen"])
        self.assertTrue(any("step 3,500 of 7,000" in s for s in out["seen"]), out["seen"])
        self.assertEqual(out["state"], "done")
        self.assertEqual(out["pushed"][0]["paths"], ["/o/splats/hall/hall.ply", "/o/splats/hall/hall_preview.png"])
        self.assertEqual(out["pushed"][0]["group"], "Gaussian splats")
        self.assertEqual(self.errors, [])

    def test_stop(self):
        pg = self.page()
        pg.evaluate(STUB)
        out = pg.evaluate("""async () => {
          const P = window.__panel;
          P.setViewerToggleState(true);
          P._splatPollMs = 30;
          window.__hold = true;
          P.previzNewTab('hall');
          await P.splatTrainDialog('hall');
          const dlg = () => P.shadowRoot.querySelector('.splat-train');
          dlg().querySelector('.splat-go').click();
          for (let i = 0; i < 60 && !(P._splatRun && P._splatRun.id); i++) await new Promise((r) => setTimeout(r, 20));
          await new Promise((r) => setTimeout(r, 100));
          const during = { stopShown: dlg().querySelector('.splat-stop').style.display !== 'none',
                           locked: dlg().querySelector('.splat-dataset').disabled,
                           bar: dlg().querySelector('.rd-bar').style.width };
          dlg().querySelector('.splat-stop').click();
          for (let i = 0; i < 60 && P._splatRun.state === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
          await new Promise((r) => setTimeout(r, 100));
          return { during, state: P._splatRun.state, calls: window.__calls, msg: dlg().querySelector('.rd-message').textContent };
        }""")
        if SHOTS:
            pass
        self.assertTrue(out["during"]["stopShown"] and out["during"]["locked"])
        self.assertEqual(out["during"]["bar"], "5%")
        self.assertEqual(out["state"], "stopped")
        self.assertEqual(out["calls"][-1], {"action": "stop", "id": "t1"})
        self.assertEqual(out["msg"], "Stopped.")
        self.assertEqual(self.errors, [])

    def test_train_on_the_farm(self):
        pg = self.page()
        pg.evaluate(STUB)
        out = pg.evaluate("""async () => {
          const P = window.__panel;
          P.setViewerToggleState(true);
          P._splatPollMs = 30;
          window.__hold = true;
          P.previzNewTab('hall');
          await P.splatTrainDialog('hall');
          const dlg = () => P.shadowRoot.querySelector('.splat-train');
          const where = dlg().querySelector('.splat-where');
          const before = dlg().querySelector('.rd-hint').textContent;
          where.value = 'farm'; where.dispatchEvent(new Event('change'));
          const after = dlg().querySelector('.rd-hint').textContent;
          dlg().querySelector('.splat-go').click();
          for (let i = 0; i < 60 && !(P._splatRun && P._splatRun.id); i++) await new Promise((r) => setTimeout(r, 20));
          const locked = where.disabled;
          dlg().querySelector('.splat-stop').click();
          for (let i = 0; i < 60 && P._splatRun.state === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
          P._splatTrainDlg.remove();
          await P.splatTrainDialog('hall');
          return { before, after, locked, call: window.__calls[0],
                   kept: P.shadowRoot.querySelector('.splat-train .splat-where').value,
                   options: [...where.options].map((o) => o.textContent) };
        }""")
        self.assertEqual(out["options"], ["This computer", "Farm (a rented GPU, ready in the Farm space)"])
        self.assertIn("this computer's GPU", out["before"])
        self.assertIn("ready machine of the Farm space", out["after"])
        self.assertEqual(out["call"]["where"], "farm")
        self.assertTrue(out["locked"])
        self.assertEqual(out["kept"], "farm")
        self.assertEqual(self.errors, [])

    def test_shot(self):
        if not SHOTS:
            self.skipTest("SPLAT_SHOTS not set")
        pg = self.page()
        pg.evaluate(STUB)
        pg.evaluate("""async () => {
          const P = window.__panel;
          P.setViewerToggleState(true);
          P._splatPollMs = 30;
          window.__hold = true;
          P.previzNewTab('hall');
          await P.splatTrainDialog('hall');
          const w = P.shadowRoot.querySelector('.splat-train .splat-where');
          w.value = 'farm'; w.dispatchEvent(new Event('change'));
          P.shadowRoot.querySelector('.splat-train .splat-go').click();
          await new Promise((r) => setTimeout(r, 300));
        }""")
        pg.screenshot(path=os.path.join(SHOTS, "splat-train-dialog.png"))


if __name__ == "__main__":
    unittest.main()
