"""Framing masks, in a real browser: the button right of Toggle Overlays and its menu put a mask of an
aspect ratio over the picture (bars where the picture is wider or taller than the ratio), its opacity
is the shade's, it follows zoom and pan, it goes with the overlays, and the 3D space draws it inside
the camera gate while looking through a camera.

Needs Playwright with a browser, node for the stub server and ffmpeg for the test still; skipped without them.
Run: python -m unittest tests.test_frame_masks_browser
FRAME_MASK_SHOTS=<folder> saves screenshots.
"""
import os
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.request

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    sync_playwright = None

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
FFMPEG = shutil.which("ffmpeg")
SHOTS = os.environ.get("FRAME_MASK_SHOTS") or None

SETUP = """async () => {
  const P = window.__panel;
  const { app } = await import('/scripts/app.js');
  app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
  try { localStorage.removeItem('imageviewer.viewer.frameMasks'); } catch (_) {}
  P._fmState = null;
  P.setViewerToggleState(true);
  P.updateData({ unique_id: '20', tabs: { tab1: [
    { path: 'D:/out/p1.png', filename: 'p1.png', type: 'output' }] } }, null);
}"""

# The picture's outline (#img-frame) and the mask's box and hole, in page pixels.
STATE = """() => { const P = window.__panel, vp = P.viewport;
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  const m = vp.querySelector('#frame-mask'), hole = m && m.querySelector('.frame-mask-hole');
  const shown = !!m && getComputedStyle(m).display !== 'none';
  return { shown, frame: box(P.imgFrame), mask: shown ? box(m) : null, hole: shown && hole ? box(hole) : null,
    shadow: hole ? hole.style.boxShadow : '', label: hole ? hole.textContent : '',
    btn: P.frameMaskBtn.classList.contains('active') }; }"""


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None or FFMPEG is None,
                 "needs playwright, node and ffmpeg")
class FrameMaskBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.media = tempfile.mkdtemp(prefix="imageviewer_masks_")
        # 4:3, so 16:9 leaves bars top and bottom and 9:16 left and right.
        subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=800x600:rate=1:duration=1",
                        "-frames:v", "1", os.path.join(cls.media, "p1.png")], check=True)
        # The Edit harness's films (D:/out/a.mp4, b.mp4), served for real so its tab shows a picture.
        for name, secs in (("a.mp4", 4), ("b.mp4", 5)):
            subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc=size=640x360:rate=24:duration={secs}",
                            "-pix_fmt", "yuv420p", os.path.join(cls.media, name)], check=True)
        cls.port = _free_port()
        env = dict(os.environ, PORT=str(cls.port), HARNESS_MEDIA_DIR=cls.media)
        env.pop("HARNESS_MEDIA", None)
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
        shutil.rmtree(cls.media, ignore_errors=True)

    def page(self):
        pg = self.browser.new_page(viewport={"width": 1400, "height": 900})
        self.addCleanup(pg.close)
        self.errors = []
        pg.on("pageerror", lambda e: self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("window.__ready===true", timeout=20000)
        pg.evaluate(SETUP)
        pg.wait_for_function("() => window.__panel.imgBase.naturalWidth > 0", timeout=15000)
        pg.wait_for_timeout(150)
        return pg

    def shot(self, pg, name):
        if SHOTS:
            os.makedirs(SHOTS, exist_ok=True)
            pg.screenshot(path=os.path.join(SHOTS, name))

    def _open_menu(self, pg):
        x, y = pg.evaluate("""() => { const r = window.__panel.frameMaskMoreBtn.getBoundingClientRect();
            return [r.x + r.width / 2, r.y + r.height / 2]; }""")
        pg.mouse.click(x, y)
        pg.wait_for_selector("#frame-mask-menu", timeout=3000)

    def assertNear(self, a, b, tol=1.5, msg=None):
        self.assertLess(abs(a - b), tol, msg or f"{a} != {b}")

    def test_the_menu_puts_a_ratio_over_the_picture(self):
        pg = self.page()
        st = pg.evaluate(STATE)
        self.assertFalse(st["shown"])
        self.assertFalse(st["btn"])
        # The button sits right of Toggle Overlays.
        order = pg.evaluate("""() => { const P = window.__panel, kids = [...P.overlaysBtn.parentNode.children];
            return [kids.indexOf(P.overlaysBtn), kids.indexOf(P.frameMaskBtn), kids.indexOf(P.frameMaskMoreBtn)]; }""")
        self.assertLess(order[0], order[1])
        self.assertEqual(order[1] + 1, order[2])

        self._open_menu(pg)
        labels = pg.evaluate("() => [...window.__panel.container.querySelectorAll('#frame-mask-menu .frame-mask-pick')].map(b => b.textContent)")
        for k in ("4:3", "16:9", "1.85:1", "21:9", "2.39:1", "9:16", "1:1", "4:5"):
            self.assertIn(k, labels)

        # 16:9 on a 4:3 picture: as wide as the picture, bars top and bottom.
        pg.click("#frame-mask-menu .frame-mask-pick[data-mask='1.78']")
        st = pg.evaluate(STATE)
        self.assertTrue(st["shown"] and st["btn"], st)
        f, m, h = st["frame"], st["mask"], st["hole"]
        self.assertNear(m["x"], f["x"]); self.assertNear(m["w"], f["w"]); self.assertNear(m["h"], f["h"])
        self.assertNear(h["w"], f["w"])
        self.assertNear(h["h"], f["w"] * 9 / 16)
        self.assertNear(h["y"] - f["y"], (f["h"] - h["h"]) / 2)
        self.assertEqual(st["label"], "16:9")
        self.assertIn("0.75", st["shadow"])      # the default opacity
        self.shot(pg, "1-16x9.png")

        # 9:16: as tall as the picture, bars left and right.
        pg.click("#frame-mask-menu .frame-mask-pick[data-mask='0.56']")
        st = pg.evaluate(STATE)
        h, f = st["hole"], st["frame"]
        self.assertNear(h["h"], f["h"])
        self.assertNear(h["w"], f["h"] * 9 / 16)
        self.assertNear(h["x"] - f["x"], (f["w"] - h["w"]) / 2)

        # Opacity: the slider is the shade's alpha, kept for the next page.
        pg.evaluate("""() => { const s = window.__panel.container.querySelector('#frame-mask-menu .frame-mask-slider');
            s.value = '30'; s.dispatchEvent(new Event('input')); }""")
        st = pg.evaluate(STATE)
        self.assertIn("0.3)", st["shadow"])
        self.assertEqual(pg.evaluate("() => window.__panel.container.querySelector('#frame-mask-menu .frame-mask-value').textContent"), "30%")
        kept = pg.evaluate("() => JSON.parse(localStorage.getItem('imageviewer.viewer.frameMasks'))")
        self.assertEqual(kept["key"], "0.56")
        self.assertAlmostEqual(kept["opacity"], 0.3)
        self.assertTrue(kept["on"])

        # A ratio of one's own.
        pg.fill("#frame-mask-menu .frame-mask-input", "3:2")
        st = pg.evaluate(STATE)
        self.assertEqual(st["label"], "3:2")
        self.assertNear(st["hole"]["h"], st["frame"]["w"] / 1.5)
        pg.fill("#frame-mask-menu .frame-mask-input", "nonsense")
        self.assertEqual(pg.evaluate(STATE)["label"], "3:2")     # stays on the last one that read
        self.shot(pg, "2-menu.png")

        # The button switches it off and on again; Escape closes the menu.
        pg.keyboard.press("Escape")
        self.assertFalse(pg.is_visible("#frame-mask-menu"))
        pg.evaluate("() => window.__panel.frameMaskBtn.click()")
        self.assertFalse(pg.evaluate(STATE)["shown"])
        pg.evaluate("() => window.__panel.frameMaskBtn.click()")
        self.assertTrue(pg.evaluate(STATE)["shown"])
        self.assertEqual(self.errors, [])

    def test_it_follows_zoom_and_pan_and_goes_with_the_overlays(self):
        pg = self.page()
        pg.evaluate("() => window.__panel.frameMaskSet({ on: true, key: '2.39' })")
        st = pg.evaluate(STATE)
        self.assertEqual(st["label"], "2.39:1")
        pg.evaluate("() => { const P = window.__panel; P.zoom = 2; P.panX = 60; P.panY = -40; P.updateTransform(); }")
        pg.wait_for_timeout(50)
        z = pg.evaluate(STATE)
        # The outline is the picture as drawn (transformed): the mask lies on it.
        self.assertNear(z["mask"]["w"], z["frame"]["w"], 2)
        self.assertNear(z["mask"]["x"], z["frame"]["x"], 2)
        self.assertNear(z["mask"]["y"], z["frame"]["y"], 2)
        self.assertNear(z["mask"]["w"], st["mask"]["w"] * 2, 2)
        self.assertNear(z["hole"]["h"], z["frame"]["w"] / 2.39, 2)

        # Toggle Overlays (S) takes it away with the rest, and brings it back.
        pg.evaluate("() => window.__panel.toggleOverlays(false)")
        self.assertFalse(pg.evaluate(STATE)["shown"])
        pg.evaluate("() => window.__panel.toggleOverlays(true)")
        self.assertTrue(pg.evaluate(STATE)["shown"])

        # Shift+G is its key.
        box = pg.evaluate("() => { const r = window.__panel.viewport.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }")
        pg.mouse.move(*box)
        pg.keyboard.press("Shift+G")
        self.assertFalse(pg.evaluate(STATE)["shown"])
        pg.keyboard.press("Shift+G")
        self.assertTrue(pg.evaluate(STATE)["shown"])
        self.assertEqual(self.errors, [])

    def test_the_3d_space_masks_the_camera_gate(self):
        pg = self.page()
        pg.evaluate("""async () => { const P = window.__panel;
            P.frameMaskSet({ on: true, key: '2.39', opacity: 0.6 });
            await P.spaceOpen('3d');
            await P.previzAddPrimitive('box');
            P._modelView().setPaneLayout('single'); }""")
        pg.wait_for_timeout(300)
        q3 = """() => { const v = window.__panel._modelView(), el = v._fmEl;
            const box = (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
            const gf = v.ui.gateFrame;
            return { shown: !!el && getComputedStyle(el).display !== 'none', mask: el ? box(el) : null,
                     hole: el && el.firstChild ? box(el.firstChild) : null, stage: box(v.stage),
                     gate: getComputedStyle(v.ui.gate).display !== 'none' ? box(gf) : null,
                     flat: !!window.__panel.viewport.querySelector('#frame-mask') &&
                           getComputedStyle(window.__panel.viewport.querySelector('#frame-mask')).display !== 'none' }; }"""
        st = pg.evaluate(q3)
        # No camera looked through: the whole view; the Viewer's own mask is not drawn on a 3D tab.
        self.assertTrue(st["shown"], st)
        self.assertFalse(st["flat"])
        self.assertNear(st["mask"]["w"], st["stage"]["w"])
        self.assertNear(st["hole"]["h"], st["stage"]["w"] / 2.39, 2)
        self.shot(pg, "3-3d-view.png")

        pg.evaluate("""async () => { const P = window.__panel; P.previzAddCamera();
            const cam = P.scene3d ? P.scene3d.activeCamera : null;
            P.previzLookThroughSelected(); }""")
        pg.wait_for_timeout(300)
        st = pg.evaluate(q3)
        self.assertIsNotNone(st["gate"], st)
        self.assertNear(st["mask"]["x"], st["gate"]["x"])
        self.assertNear(st["mask"]["w"], st["gate"]["w"])
        self.assertNear(st["mask"]["h"], st["gate"]["h"])
        self.assertNear(st["hole"]["h"], min(st["gate"]["h"], st["gate"]["w"] / 2.39), 2)
        self.shot(pg, "4-3d-gate.png")

        # A lens shift moves the picture without turning the camera: the projection carries it.
        sh = pg.evaluate("""() => { const P = window.__panel, v = P._modelView();
            const id = v._throughCam(); P.previzSelect(id); P.previzSetChannel('shift', 0, 0.25);
            v.applyFrame(0); const e = v._entries.get(id);
            return { shift: P.previzScene().items.find((i) => i.id === id).shift, e8: e.camera.projectionMatrix.elements[8] }; }""")
        self.assertEqual(sh["shift"], [0.25, 0], sh)
        self.assertGreater(sh["e8"], 0.1, sh)

        # Split panes: the pane looking through the camera has its gate, and the mask in it.
        pg.evaluate("() => window.__panel._modelView().setPaneLayout('quad')")
        pg.wait_for_timeout(300)
        shown = pg.evaluate("""() => { const v = window.__panel._modelView();
            return [...v.stage.querySelectorAll('.frame-mask-3d')].filter((e) => getComputedStyle(e).display !== 'none')
                .map((e) => ({ camera: e.dataset.camera, w: e.getBoundingClientRect().width })); }""")
        stage_w = pg.evaluate("() => window.__panel._modelView().stage.getBoundingClientRect().width")
        self.assertEqual(len(shown), 1, shown)
        self.assertTrue(shown[0]["camera"], shown)
        self.assertLess(shown[0]["w"], stage_w / 2 + 2, shown)
        gates = pg.evaluate("() => [...window.__panel._modelView().stage.querySelectorAll('.model-pane-gate')].filter((e) => e.style.display !== 'none').length")
        self.assertEqual(gates, 1)
        self.shot(pg, "5-3d-quad-gate.png")
        self.assertEqual(self.errors, [])

    def test_a_camera_has_its_own_mask_and_lens_in_the_channel_box(self):
        """Sebastian 2026-11-19: the mask as a camera parameter, and the camera's aperture, focal length, fields
        of view and clipping in its parameters."""
        pg = self.page()
        pg.evaluate("""async () => { const P = window.__panel;
            P.frameMaskSet({ on: false });
            await P.spaceOpen('3d');
            await P.previzAddPrimitive('box');
            P._modelView().setPaneLayout('single');
            P.previzAddCamera();
            P.previzLookThroughSelected(); }""")
        pg.wait_for_timeout(300)
        rows = pg.evaluate("() => [...window.__panel._cbUI.rows.keys()]")
        for r in ("focal", "fov", "hfov", "filmPreset", "fb.0", "fb.1", "filmFit", "clip.0", "clip.1", "frameMask"):
            self.assertIn(r, rows)

        # The camera's own mask: drawn in its gate though the viewer's is off.
        pg.select_option("[data-ch='frameMask'] select", "1.85")
        pg.wait_for_timeout(250)
        q = """() => { const P = window.__panel, v = P._modelView(), el = v._fmEl;
            const box = (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
            const cam = P.previzSelectedItem();
            return { shown: !!el && getComputedStyle(el).display !== 'none', source: el && el.dataset.source,
                     hole: el && el.firstChild ? box(el.firstChild) : null, gate: box(v.ui.gateFrame),
                     label: el && el.firstChild ? el.firstChild.textContent : '', mask: cam.frameMask,
                     rows: [...P._cbUI.rows.keys()] }; }"""
        st = pg.evaluate(q)
        self.assertTrue(st["shown"], st)
        self.assertEqual(st["source"], "camera")
        self.assertEqual(st["label"], "1.85:1")
        self.assertNear(st["hole"]["h"], min(st["gate"]["h"], st["gate"]["w"] / 1.85), 2)
        self.assertIn("maskOpacity", st["rows"])
        self.shot(pg, "5-camera-mask.png")
        # Its opacity is a row; "off" hides it even with the viewer's mask on; "As the viewer's" gives that back.
        pg.evaluate("() => window.__panel.previzSetChannel('maskOpacity', null, 0.3)")
        self.assertAlmostEqual(pg.evaluate("() => window.__panel.previzSelectedItem().frameMask.opacity"), 0.3)
        pg.evaluate("() => window.__panel.frameMaskSet({ on: true, key: '2.39' })")
        pg.select_option("[data-ch='frameMask'] select", "off")
        pg.wait_for_timeout(250)
        self.assertFalse(pg.evaluate(q)["shown"])
        pg.select_option("[data-ch='frameMask'] select", "viewer")
        pg.wait_for_timeout(250)
        st = pg.evaluate(q)
        self.assertTrue(st["shown"]); self.assertEqual(st["source"], "viewer"); self.assertIsNone(st["mask"])

        # The lens: a focal length typed is the keyed fov; a new film back keeps the focal length; clipping
        # reaches the three.js camera.
        inp = pg.locator("[data-ch='focal'] input")
        inp.fill("50"); inp.press("Enter")
        pg.wait_for_timeout(150)
        lens = pg.evaluate("""() => { const P = window.__panel, c = P.previzSelectedItem();
            return { fov: c.fov, res: c.resolution, focal: P._cbValue(c, 'focal', null), hfov: P._cbValue(c, 'hfov', null) }; }""")
        import math
        aspect = lens["res"][0] / lens["res"][1]
        self.assertAlmostEqual(lens["fov"], math.degrees(2 * math.atan((36 / aspect / 2) / 50)), 4)
        self.assertAlmostEqual(lens["focal"], 50, 4)
        pg.select_option("[data-ch='filmPreset'] select", "24.89x18.66")
        pg.wait_for_timeout(150)
        lens2 = pg.evaluate("""() => { const P = window.__panel, c = P.previzSelectedItem();
            return { fov: c.fov, fb: c.filmback, focal: P._cbValue(c, 'focal', null) }; }""")
        self.assertEqual(lens2["fb"], [24.89, 18.66])
        self.assertAlmostEqual(lens2["focal"], 50, 4)
        self.assertGreater(lens["fov"], lens2["fov"])            # a smaller film, the same lens: narrower
        pg.select_option("[data-ch='filmFit'] select", "vertical")
        pg.wait_for_timeout(150)
        self.assertAlmostEqual(pg.evaluate("() => window.__panel._cbValue(window.__panel.previzSelectedItem(), 'focal', null)"), 50, 4)
        pg.evaluate("() => { const P = window.__panel; P.previzSetChannel('clip', 0, 0.5); P.previzSetChannel('clip', 1, 250); }")
        pg.wait_for_timeout(200)
        cam = pg.evaluate("""() => { const P = window.__panel, c = P.previzSelectedItem(), e = P._modelView()._entries.get(c.id);
            return { near: e.camera.near, far: e.camera.far, clip: c.clip }; }""")
        self.assertEqual(cam["clip"], [0.5, 250])
        self.assertAlmostEqual(cam["near"], 0.5); self.assertAlmostEqual(cam["far"], 250)
        # Undo takes the clipping back.
        pg.evaluate("() => window.__panel.previzUndo()")
        pg.wait_for_timeout(150)
        self.assertNotEqual(pg.evaluate("() => window.__panel.previzSelectedItem().clip"), [0.5, 250])
        self.shot(pg, "6-camera-lens.png")
        self.assertEqual(self.errors, [])

    def test_a_camera_with_its_framing_mask_off_shows_no_gate(self):
        """Sebastian 2026-11-30: the main Perspective camera's gate mask (the dimmed surround) stayed though
        Framing Mask said off; a scene made with seven default cameras is brought to the four."""
        pg = self.page()
        pg.evaluate("""async () => { const P = window.__panel;
            await P.spaceOpen('3d'); await P.previzAddPrimitive('box');
            P._modelView().setPaneLayout('single'); }""")
        pg.wait_for_timeout(300)
        q = """() => { const v = window.__panel._modelView();
            return { gate: v.ui.gate.style.display, shades: v.ui.shades.map((n) => n.style.display) }; }"""
        pg.evaluate("() => { const P = window.__panel; P.previzAddCamera(); P.previzLookThroughSelected(); }")
        pg.wait_for_timeout(250)
        self.assertEqual(pg.evaluate(q)["shades"], [""] * 4)
        pg.select_option("[data-ch='frameMask'] select", "off")
        pg.wait_for_timeout(250)
        # Off: no gate at all - no surround, no frame, no name.
        self.assertEqual(pg.evaluate(q)["gate"], "none")
        # The select stays inside its 19 px row.
        h = pg.evaluate("() => window.__panel._cbUI.rows.get('frameMask').input.getBoundingClientRect().height")
        self.assertLessEqual(h, 19)
        pg.select_option("[data-ch='frameMask'] select", "1.85")
        pg.wait_for_timeout(250)
        st = pg.evaluate(q)
        self.assertEqual(st["gate"], "block")
        self.assertEqual(st["shades"], [""] * 4)
        # An old scene with seven default cameras shows four.
        n = pg.evaluate("""async () => { const P = window.__panel, S = await import('/extensions/viewer/imageViewer_scene3d.js');
            const items = [...S.DEFAULT_VIEW_CAMERAS, ...S.EXTRA_FLAT_VIEWS].map((s) => S.makeDefaultViewCamera(s));
            const sc = S.parseScene({ items }); return sc.items.filter((i) => i.view).length; }""")
        self.assertEqual(n, 4)

    def test_the_channel_box_sections_fold_and_are_named_by_what_the_item_is(self):
        """Sebastian 2026-11-20: Transform and the object's properties as sections that fold, named better than
        "shape" ("Camera Properties")."""
        pg = self.page()
        pg.evaluate("""async () => { const P = window.__panel;
            try { localStorage.removeItem('imageviewer.viewer.channelBoxFolds'); } catch (_) {}
            await P.spaceOpen('3d');
            await P.previzAddPrimitive('box');
            P.previzAddCamera(); }""")
        pg.wait_for_timeout(300)
        q = """() => [...window.__panel._cbUI.root.querySelectorAll('.cb-group')].map((g) => ({
            key: g.dataset.group, title: g.querySelector('.cb-group-title').textContent,
            folded: g.classList.contains('folded'), rows: g.querySelectorAll('.cb-group-body .cb-row').length,
            shown: g.querySelector('.cb-group-body').offsetHeight > 0 }))"""
        groups = pg.evaluate(q)
        self.assertEqual([g["key"] for g in groups][:2], ["transform", "object"], groups)
        self.assertEqual(groups[0]["title"], "Transform")
        self.assertEqual(groups[1]["title"], "Camera Properties")
        self.assertNotIn("Shape", pg.evaluate("() => window.__panel._cbUI.root.textContent.replace(/Blendshapes/g, '')"))
        self.assertTrue(all(g["shown"] and not g["folded"] for g in groups))
        # A click folds Transform; it stays folded for the next item and after a redraw.
        pg.locator(".cb-group[data-group='transform'] .cb-group-head").click()
        pg.wait_for_timeout(100)
        groups = pg.evaluate(q)
        self.assertTrue(groups[0]["folded"]); self.assertFalse(groups[0]["shown"]); self.assertTrue(groups[1]["shown"])
        self.shot(pg, "7-channel-box-sections.png")
        box = pg.evaluate("""() => { const P = window.__panel, b = P.previzScene().items.find((i) => i.kind === 'primitive');
            P.previzSelect(b.id); return b.id; }""")
        pg.wait_for_timeout(200)
        groups = pg.evaluate(q)
        self.assertEqual(groups[1]["title"], "Box Properties")
        self.assertTrue(groups[0]["folded"])
        pg.locator(".cb-group[data-group='transform'] .cb-group-head").click()
        pg.wait_for_timeout(100)
        self.assertFalse(pg.evaluate(q)[0]["folded"])
        self.assertEqual(self.errors, [])

    def test_a_cuts_tab_in_the_edit_space_is_masked_too(self):
        import sys
        sys.path.insert(0, os.path.dirname(__file__))
        from test_edit_timeline_browser import SETUP as EDIT_SETUP
        pg = self.browser.new_page(viewport={"width": 1600, "height": 950})
        self.addCleanup(pg.close)
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/edit.html")
        pg.wait_for_function("window.__ready===true", timeout=20000)
        pg.evaluate("()=>{const all=document.querySelectorAll('comfyui-image-viewer-panel'); if(all[1]) all[1].style.display='none'}")
        pg.evaluate(EDIT_SETUP, 0)
        pg.wait_for_function("() => __panel._emPending === 0 && __panel._emDrawn > 0", timeout=15000)
        pg.evaluate("() => { __panel.setFrame(24); __panel.frameMaskSet({ on: true, key: '2.39' }); }")
        pg.wait_for_function("""() => { const m = __panel.viewport.querySelector('#frame-mask');
            return !!m && getComputedStyle(m).display !== 'none'; }""", timeout=5000)
        st = pg.evaluate("""() => { const P = __panel, m = P.viewport.querySelector('#frame-mask'), el = P._activeBaseEl();
            const r = (e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
            return { mask: r(m), hole: r(m.firstChild), cut: !!P._editTlTab }; }""")
        self.assertTrue(st["cut"])
        self.assertNear(st["hole"]["w"], st["mask"]["w"])
        self.assertNear(st["hole"]["h"], st["mask"]["w"] / 2.39, 2)
        self.shot(pg, "5-edit.png")
        self.assertEqual(errors, [])


if __name__ == "__main__":
    unittest.main()
