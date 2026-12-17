"""The 3D Curve Editor selects several keys and edits them together, in a real browser.

Sebastian 2026-11-12: marquee select and Shift+click on the keys, and moving a key or turning a
tangent applies to every selected key. Driven with the real mouse (Playwright's), on the REAL viewer
js against stubbed ComfyUI scripts (tests/harness/tabs.html), three.js served from vendor/three.

Needs Playwright with a Chromium and node; skipped without them.
Run: python -m unittest tests.test_previz_curves_multiselect_browser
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
class CurveMultiSelectTests(unittest.TestCase):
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

    def _shot(self, pg, name):
        if not SHOTS:
            return
        os.makedirs(SHOTS, exist_ok=True)
        r = pg.evaluate("() => { const r = window.__panel.curvesPanel.getBoundingClientRect();"
                        " return { x: r.left, y: r.top, width: r.width, height: r.height }; }")
        pg.screenshot(path=os.path.join(SHOTS, name), clip=r)

    @staticmethod
    def _dot(st, axis, f):
        return next(d for d in st["dots"] if d["axis"] == axis and d["f"] == f)

    def test_shift_click_adds_and_a_drag_moves_every_selected_key(self):
        pg = self._page()
        try:
            st = pg.evaluate(STATE)
            self.assertEqual(len(st["dots"]), 9, "three keys on three channels")
            a, b = self._dot(st, 0, 10), self._dot(st, 1, 10)
            pg.mouse.click(a["x"], a["y"])
            pg.keyboard.down("Shift")
            pg.mouse.click(b["x"], b["y"])
            pg.keyboard.up("Shift")
            st = pg.evaluate(STATE)
            self.assertEqual(sorted((d["axis"], d["f"]) for d in st["dots"] if d["chosen"]), [(0, 10), (1, 10)])
            self.assertEqual(st["tans"], 4, "both selected keys show their two handles")
            self._shot(pg, "1-shift-click.png")

            # Shift+click again takes one away.
            pg.keyboard.down("Shift")
            pg.mouse.click(b["x"], b["y"])
            pg.keyboard.up("Shift")
            self.assertEqual(pg.evaluate(STATE)["sel"], 1)
            pg.keyboard.down("Shift")
            pg.mouse.click(b["x"], b["y"])
            pg.keyboard.up("Shift")

            # Drag one of them up and to the right: both move by the same value, and only the
            # selected curves retime (issue #371): x and y become a key of their own, z stays at 10.
            st = pg.evaluate(STATE)
            a = self._dot(st, 0, 10)
            pg.mouse.move(a["x"], a["y"])
            pg.mouse.down()
            for i in range(1, 9):
                pg.mouse.move(a["x"] + i * 5, a["y"] - i * 3)
            pg.mouse.up()
            st = pg.evaluate(STATE)
            frames = [k["f"] for k in st["keys"]]
            self.assertEqual(len(frames), 4)
            self.assertEqual(frames[:2], [0, 10])
            self.assertEqual(frames[3], 20)
            self.assertGreater(frames[2], 10, "x and y moved later")
            self.assertEqual(st["keys"][1].get("skip"), [0, 1], "z alone stays at frame 10")
            self.assertEqual(st["keys"][1]["v"][2], -1, "z was not selected and kept its value")
            self.assertEqual(st["keys"][2].get("skip"), [2], "the moved key holds x and y")
            mid = st["keys"][2]["v"]
            dx, dy = mid[0] - 1, mid[1] - 2
            self.assertGreater(dx, 0)
            self.assertAlmostEqual(dx, dy, places=6, msg="x and y went up by the same amount")
            self.assertEqual(st["sel"], 2, "the selection followed the keys")
            self.assertEqual(self.errors, [])
        finally:
            pg.close()

    def test_a_marquee_selects_keys_and_a_tangent_turns_them_all(self):
        pg = self._page()
        try:
            st = pg.evaluate(STATE)
            g = st["graph"]
            first = [d for d in st["dots"] if d["f"] == 0]
            # A box around the frame-0 keys only, started on the empty graph left of them.
            x0, x1 = g["l"] + 2, first[0]["x"] + 12
            y0, y1 = g["t"] + 2, g["b"] - 2
            pg.mouse.move(x0, y0)
            pg.mouse.down()
            for i in range(1, 6):
                pg.mouse.move(x0 + (x1 - x0) * i / 5, y0 + (y1 - y0) * i / 5)
            self.assertEqual(pg.evaluate("() => !!window.__panel.curvesPanel.querySelector('.curves-marquee')"), True)
            self._shot(pg, "2-marquee.png")
            pg.mouse.up()
            st = pg.evaluate(STATE)
            self.assertEqual(sorted((d["axis"], d["f"]) for d in st["dots"] if d["chosen"]), [(0, 0), (1, 0), (2, 0)])
            self.assertFalse(pg.evaluate("() => !!window.__panel.curvesPanel.querySelector('.curves-marquee')"))

            # Ctrl+Shift+box adds the frame-20 keys too.
            last = [d for d in st["dots"] if d["f"] == 20]
            x0, x1 = last[0]["x"] - 12, g["r"] - 2
            pg.keyboard.down("Control"); pg.keyboard.down("Shift")
            pg.mouse.move(x0, y0); pg.mouse.down()
            for i in range(1, 6):
                pg.mouse.move(x0 + (x1 - x0) * i / 5, y0 + (y1 - y0) * i / 5)
            pg.mouse.up()
            pg.keyboard.up("Shift"); pg.keyboard.up("Control")
            st = pg.evaluate(STATE)
            self.assertEqual(st["sel"], 6)
            self.assertEqual(st["tans"], 6, "first keys have an out handle, last keys an in handle")
            self._shot(pg, "3-two-boxes.png")

            # Turn the out handle of the frame-0 x key: every frame-0 key's out tangent changes.
            h = pg.evaluate("""() => { const P = window.__panel, h = P.curvesPanel;
                const t = [...h.querySelectorAll('.kf-tan')].map((n) => n.getBoundingClientRect());
                t.sort((a, b) => a.left - b.left);
                return { x: t[0].left + t[0].width / 2, y: t[0].top + t[0].height / 2 }; }""")
            pg.mouse.move(h["x"], h["y"])
            pg.mouse.down()
            for i in range(1, 6):
                pg.mouse.move(h["x"] + i, h["y"] - i * 8)
            pg.mouse.up()
            st = pg.evaluate(STATE)
            out0 = st["keys"][0].get("to")
            self.assertIsNotNone(out0, "the first key has hand-set handles now")
            self.assertTrue(all(abs(v) > 1e-6 for v in out0[:3]) or sum(1 for v in out0 if abs(v) > 1e-6) >= 2,
                            f"several axes turned: {out0}")
            self.assertIsNotNone(st["keys"][2].get("ti"), "the last keys' handles turned with them")
            self._shot(pg, "4-tangents-together.png")

            # Del removes every selected key (frames 0 and 20).
            pg.keyboard.press("Delete")
            st = pg.evaluate(STATE)
            self.assertEqual([k["f"] for k in st["keys"]], [10])
            self.assertEqual(self.errors, [])
        finally:
            pg.close()

    def test_auto_tangents_run_through_the_neighbours_and_follow_a_moved_key(self):
        """The Auto tangent (Sebastian 2026-12-04): a key's slope from the keys on either side."""
        pg = self._page()
        try:
            pg.evaluate("() => window.__panel.previzCurveSelectAll()")
            # The Auto button of the tangent row (issue #371; a menu before).
            pg.locator(".curves-tan[data-tangent='auto']").first.click()
            got = pg.evaluate("""async () => {
                const S = await import('/extensions/viewer/imageViewer_scene3d.js');
                const P = window.__panel, it = P.previzSelectedItem();
                const read = () => [0, 1, 2].map((a) => S.tangentAt(it, 'position', 10, a, 'out'));
                const before = read();
                it.tracks.position[2].v = [9, 1, 0];      // the next key moves: the slope follows
                const after = read();
                return { eases: it.tracks.position.map((k) => k.ease), before, after,
                         mid: S.keysValueAt(it.tracks.position, 'position', 15, [0, 0, 0]) }; }""")
            self.assertEqual(got["eases"], ["auto", "auto", "auto"])
            # x: 0 -> 1 -> 3 over 10 frames each: the slope through frame 10 is 0.15; y peaks at 10: flat.
            self.assertAlmostEqual(got["before"][0], 0.15)
            self.assertAlmostEqual(got["before"][1], 0)
            self.assertAlmostEqual(got["after"][0], 0.3, msg="capped at three times the gentler side")
            self.assertEqual(self.errors, [])
        finally:
            pg.close()

    def test_the_wheel_zooms_the_middle_button_pans_and_f_fits(self):
        pg = self._page()
        try:
            st = pg.evaluate(STATE)
            g = st["graph"]
            cx, cy = (g["l"] + g["r"]) / 2, (g["t"] + g["b"]) / 2
            view = "() => window.__panel._previzCurveView"
            mid = lambda s: self._dot(s, 0, 10)
            before = mid(st)
            self.assertIsNone(pg.evaluate(view))
            fit = pg.evaluate("() => window.__panel._previzCurveViewNow()")
            # Wheel up over the middle key zooms in about the pointer: the keys spread out.
            cx = before["x"]
            pg.mouse.move(cx, cy)
            for _ in range(4):
                pg.mouse.wheel(0, -200)
            v = pg.evaluate(view)
            self.assertIsNotNone(v)
            self.assertLess(v["f1"] - v["f0"], (fit["f1"] - fit["f0"]) * 0.7, "fewer frames across")
            spread0 = self._dot(st, 0, 20)["x"] - self._dot(st, 0, 0)["x"]
            st = pg.evaluate(STATE)
            spread1 = self._dot(st, 0, 20)["x"] - self._dot(st, 0, 0)["x"]
            self.assertGreater(spread1, spread0 * 1.5, "the keys spread out")
            self.assertTrue(pg.evaluate("() => window.__panel.curvesPanel.querySelectorAll('.curves-tick.frame').length > 0"))
            self.assertTrue(pg.evaluate("() => window.__panel.curvesPanel.querySelectorAll('.curves-tick.value').length > 0"))
            self._shot(pg, "5-zoomed.png")

            # Ctrl+wheel zooms the values only.
            f0, f1 = v["f0"], v["f1"]
            pg.keyboard.down("Control")
            pg.mouse.wheel(0, -200)
            pg.keyboard.up("Control")
            v2 = pg.evaluate(view)
            self.assertAlmostEqual(v2["f0"], f0, places=6)
            self.assertAlmostEqual(v2["f1"], f1, places=6)
            self.assertLess(v2["v1"] - v2["v0"], v["v1"] - v["v0"])

            # A middle-button drag to the right pans: the view moves to earlier frames, the key follows the pointer.
            st = pg.evaluate(STATE)
            m0 = mid(st)
            pg.mouse.move(cx, cy)
            pg.mouse.down(button="middle")
            for i in range(1, 6):
                pg.mouse.move(cx + i * 12, cy + i * 4)
            pg.mouse.up(button="middle")
            v3 = pg.evaluate(view)
            self.assertLess(v3["f0"], v2["f0"])
            m1 = mid(pg.evaluate(STATE))
            self.assertAlmostEqual(m1["x"] - m0["x"], 60, delta=2)
            self.assertAlmostEqual(m1["y"] - m0["y"], 20, delta=2)
            self.assertEqual([k["f"] for k in pg.evaluate(STATE)["keys"]], [0, 10, 20], "a pan moves no key")
            self._shot(pg, "6-panned.png")

            # F (with the panel focused) goes back to the fit.
            pg.mouse.click(g["l"] + 3, g["t"] + 3)
            pg.keyboard.press("f")
            self.assertIsNone(pg.evaluate(view))
            back = mid(pg.evaluate(STATE))
            self.assertAlmostEqual(back["x"], before["x"], delta=1)
            self.assertAlmostEqual(back["y"], before["y"], delta=1)
            self.assertEqual(self.errors, [])
        finally:
            pg.close()

    def test_simplify_acts_on_the_selected_section_and_the_channel_on_screen(self):
        """Issue #379: with keys selected, Simplify thins only between them; with one channel
        on screen, only that channel's keys go."""
        pg = self._page()
        try:
            got = pg.evaluate("""async () => {
              const P = window.__panel, it = P.previzSelectedItem();
              const S = await import('/extensions/viewer/imageViewer_scene3d.js');
              it.tracks.position = [];
              for (let f = 0; f <= 40; f++) S.setKeyframe(it, 'position', f, [f * 0.25, Math.sin(f / 5), 0], 'linear');
              P.previzChanged(); P.previzRefreshCurves();
              // Keys 10..30 of x selected: only that stretch of x thins.
              P._previzCurveSel = [10, 20, 30].map((f) => ({ id: it.id, prop: 'position', axis: 0, f }));
              P.previzCurveSimplify(0.001);
              const keys = it.tracks.position;
              const xs = S.axisKeys(keys, 0).map((k) => k.f), ys = S.axisKeys(keys, 1).map((k) => k.f);
              // Then only y on screen, nothing selected: y thins, x stays as it is now.
              P._previzCurveShown = new Set([`${it.id}|position.1`]);
              P._previzCurveSel = [];
              P.previzRefreshCurves();
              const xBefore = S.axisKeys(it.tracks.position, 0).length;
              P.previzCurveSimplify(0.05);
              const after = it.tracks.position;
              return { xs, ys, xBefore, xAfter: S.axisKeys(after, 0).length, yAfter: S.axisKeys(after, 1).length };
            }""")
            xs = got["xs"]
            for f in list(range(0, 11)) + list(range(30, 41)):
                self.assertIn(f, xs, f"x key {f} outside the selection stays")
            self.assertEqual([f for f in xs if 10 < f < 30], [], "a straight stretch of x is its two end keys")
            self.assertEqual(len(got["ys"]), 41, "y untouched by an x selection")
            self.assertEqual(got["xAfter"], got["xBefore"], "x untouched while only y is on screen")
            self.assertLess(got["yAfter"], 41)
            self.assertEqual(self.errors, [])
        finally:
            pg.close()

    def test_fit_frames_the_selected_keys_else_the_curves_and_a_new_selection_is_fitted(self):
        """Issue #379: Fit / F frames the selected keys, else the curves on screen (not the
        timeline), and another object's curves come up fitted, not in the last zoom."""
        pg = self._page()
        try:
            now = "() => window.__panel._previzCurveViewNow()"
            pg.evaluate("() => { window.__panel.getTimelineBounds = () => ({ min: 0, max: 200 }); }")
            pg.evaluate("() => window.__panel.previzRefreshCurves()")
            v = pg.evaluate(now)
            self.assertLess(v["f0"], 0.5)
            self.assertGreater(v["f1"], 19.5)
            self.assertLess(v["f1"], 30, "the keys 0..20 fill the graph, not the timeline")
            # Select the key at frame 10 of the x curve, then Fit: frames round 10 only.
            pg.evaluate("""() => { const P = window.__panel, it = P.previzSelectedItem();
              P._previzCurveSel = [{ id: it.id, prop: 'position', axis: 0, f: 10 }]; P.previzCurveFit(); }""")
            v = pg.evaluate(now)
            self.assertLess(v["f0"], 10)
            self.assertGreater(v["f1"], 10)
            self.assertLess(v["f1"] - v["f0"], 15, "only the selected key's frames")
            self.assertLess(v["v0"], 1)
            self.assertGreater(v["v1"], 1)
            self.assertLess(v["v1"] - v["v0"], 2.5)
            # Another object: its curves are fitted at once.
            pg.evaluate("""async () => { const P = window.__panel;
              P._previzCurveSel = [];
              await P.previzAddPrimitive('sphere');
              const it = P.previzSelectedItem();
              for (const f of [100, 140]) { P.setFrame(f); P.previzKeyAll('position'); }
              P.previzRefreshCurves(); }""")
            self.assertIsNone(pg.evaluate("() => window.__panel._previzCurveView"))
            v = pg.evaluate(now)
            self.assertLess(v["f0"], 100)
            self.assertGreater(v["f0"], 90)
            self.assertGreater(v["f1"], 140)
            self.assertLess(v["f1"], 150)
            self.assertEqual(self.errors, [])
        finally:
            pg.close()

    def test_show_infinity_draws_every_curve_past_its_keys(self):
        """Issue #379: the infinity button draws every curve before its first key and after its
        last, constant ones too, and the view widens to show a turn each side."""
        pg = self._page()
        try:
            n = "() => window.__panel.curvesPanel.querySelectorAll('path.curves-infinity').length"
            pg.evaluate("() => window.__panel.previzCurveShowInfinity(false)")
            self.assertEqual(pg.evaluate(n), 0, "constant ends are not drawn by default")
            narrow = pg.evaluate("() => window.__panel._previzCurveViewNow()")
            pg.click(".curves-show-inf")
            self.assertTrue(pg.evaluate("() => window.__panel.previzCurveShowInfinity()"))
            self.assertEqual(pg.evaluate(n), 6, "pre and post of x, y and z")
            wide = pg.evaluate("() => window.__panel._previzCurveViewNow()")
            self.assertLess(wide["f0"], narrow["f0"] - 15)
            self.assertGreater(wide["f1"], narrow["f1"] + 15)
            self.assertTrue(pg.evaluate("() => localStorage.getItem('imageviewer.viewer.curveInfinity') === '1'"))
            pg.click(".curves-show-inf")
            self.assertEqual(pg.evaluate(n), 0)
            self.assertEqual(self.errors, [])
        finally:
            pg.close()

    def test_ctrl_click_in_the_list_toggles_shift_click_takes_a_range_and_channels_sit_in(self):
        pg = self._page()
        try:
            pg.evaluate("""async () => { const P = window.__panel;
                const a = P.previzSelectedItem().id;
                await P.previzAddPrimitive('sphere');
                const b = P.previzSelectedItem().id;
                P.previzSelectMany([a, b], 'replace');
                P.previzRefreshCurves(); }""")
            rows = """() => [...window.__panel.curvesPanel.querySelectorAll('.curves-ch')].map((r) => {
                const b = r.getBoundingClientRect(), t = r.ownerDocument.createRange();
                t.selectNodeContents(r); const tb = t.getBoundingClientRect();
                return { ch: r.dataset.ch, on: r.classList.contains('on'), nested: r.classList.contains('nested'),
                         x: b.left + b.width / 2, y: b.top + b.height / 2, text: tb.left }; })"""
            heads = """() => [...window.__panel.curvesPanel.querySelectorAll('.curves-obj')].map((r) => {
                const t = r.ownerDocument.createRange(); t.selectNodeContents(r); return t.getBoundingClientRect().left; })"""
            rs = pg.evaluate(rows)
            hs = pg.evaluate(heads)
            self.assertEqual(len(hs), 2, "two objects, two names")
            self.assertTrue(all(r["nested"] for r in rs))
            self.assertGreater(rs[0]["text"] - hs[0], 8, "a channel's name sits clearly further in than its object's")
            self._shot(pg, "7-list-indent.png")

            # A plain click shows one channel; Ctrl+click adds a second, Ctrl+click again takes it away.
            pg.mouse.click(rs[0]["x"], rs[0]["y"])
            on = lambda: [r["ch"] for r in pg.evaluate(rows) if r["on"]]
            self.assertEqual(on(), [rs[0]["ch"]])
            pg.keyboard.down("Control")
            pg.mouse.click(rs[2]["x"], rs[2]["y"])
            pg.keyboard.up("Control")
            self.assertEqual(on(), [rs[0]["ch"], rs[2]["ch"]])
            pg.keyboard.down("Control")
            pg.mouse.click(rs[2]["x"], rs[2]["y"])
            pg.keyboard.up("Control")
            self.assertEqual(on(), [rs[0]["ch"]])

            # Shift+click takes the range from the row clicked last.
            pg.mouse.click(rs[1]["x"], rs[1]["y"])
            pg.keyboard.down("Shift")
            pg.mouse.click(rs[3]["x"], rs[3]["y"])
            pg.keyboard.up("Shift")
            self.assertEqual(on(), [rs[1]["ch"], rs[2]["ch"], rs[3]["ch"]])
            self._shot(pg, "8-list-range.png")
            self.assertEqual(self.errors, [])
        finally:
            pg.close()

    def test_select_all_on_a_whole_rig_stays_quick(self):
        """Sebastian 2026-12-07: Ctrl+A on every key of a character rig froze the Curve Editor.
        Each tangent arm measured the graph after the last one was appended (a fresh layout per
        key, minutes for a rig) and each dot scanned the whole selection."""
        pg = self._page()
        try:
            n = pg.evaluate("""async () => {
              const P = window.__panel;
              const ids = [P.previzSelectedItem().id];
              for (let c = 0; c < 7; c++) {
                await P.previzAddPrimitive('box');
                const it = P.previzSelectedItem(); ids.push(it.id);
                for (let f = 0; f < 40; f++) { P.setFrame(f); P.previzKeyAll('position'); P.previzKeyAll('rotation'); }
                for (const p of ['position', 'rotation']) for (const k of it.tracks[p]) k.v = [Math.sin(k.f / 5 + c), k.f / 9, c];
              }
              ids.forEach((id, i) => P.previzSelect(id, { add: i > 0 }));
              P.previzRefreshCurves();
              return P.curvesPanel.querySelectorAll('.kf-dot').length;
            }""")
            self.assertGreater(n, 1500)
            t = time.time()
            got = pg.evaluate("() => window.__panel.previzCurveSelectAll()")
            took = time.time() - t
            self.assertEqual(got, n)
            self.assertLess(took, 5.0)
            st = pg.evaluate(STATE)
            self.assertEqual(st["sel"], n)
            self.assertEqual(self.errors, [])
        finally:
            pg.close()


if __name__ == "__main__":
    unittest.main()
