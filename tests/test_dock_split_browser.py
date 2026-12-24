"""The panel layout as a tree of splits (Sebastian 2026-11-19: "more panels side by side, or split panels horizontally
and vertically"): a panel dragged onto any edge of another panel, of the picture or of the whole area splits that
place; the splitters between them; the layout saved and read back; a layout of the old three rails read into it.

Needs Playwright and node; skipped without them. Run: python -m unittest tests.test_dock_split_browser
Serves tests/harness/dock.html (the REAL viewer js, ComfyUI stubbed) on a free port.
Screenshots with DOCK_SPLIT_SHOTS=<folder>.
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
SHOTS = os.environ.get("DOCK_SPLIT_SHOTS")

# The layout as a short string: V the picture, a panel by its id (hidden ones left out), a split as row(...) / col(...).
SHAPE = """()=>{const sh=(n)=>n.view?'V':n.id?(n.hidden?'':n.id):n.split+'('+n.children.map(sh).filter(Boolean).join(',')+')';
    const prune=(s)=>{let t=s;for(let i=0;i<9;i++)t=t.replace(/(row|col)\\(\\)/g,'').replace(/,,+/g,',').replace(/\\(,/g,'(').replace(/,\\)/g,')');return t};
    return prune(sh(__panel.dockLayout.root))}"""


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class DockSplitTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.port = _free_port()
        env = dict(os.environ, PORT=str(cls.port))
        cls.server = subprocess.Popen(["node", os.path.join(ROOT, "tests", "harness", "server.mjs"), ROOT], env=env,
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(50):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{cls.port}/dock.html", timeout=1).read()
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
        # A context of its own: the layout is kept in localStorage, which pages of one context share.
        ctx = self.browser.new_context(viewport={"width": 1500, "height": 950})
        self.addCleanup(ctx.close)
        pg = ctx.new_page()
        self.errors = []
        pg.on("pageerror", lambda e: self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/dock.html")
        pg.wait_for_function("window.__ready===true", timeout=20000)
        pg.evaluate("()=>{const all=document.querySelectorAll('comfyui-image-viewer-panel'); if(all[1]) all[1].style.display='none'}")
        pg.evaluate("()=>{const P=__panel;P.setPanelDocked('browser',true);P.setPanelDocked('history',true);}")
        pg.wait_for_timeout(200)
        return pg

    def shot(self, pg, name):
        if SHOTS:
            os.makedirs(SHOTS, exist_ok=True)
            pg.screenshot(path=os.path.join(SHOTS, name + ".png"))

    @staticmethod
    def rect(pg, sel):
        return pg.evaluate("""(s)=>{const e=s==='view'?__panel.dockViewEl:__panel.shadowRoot.querySelector(s);
            const r=e.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}}""", sel)

    def header(self, pg, sel):
        r = self.rect(pg, sel + " > .panel-titlebar")
        # (clear of the switch at its left and the buttons at its right, also on the narrow History strip)
        return (r["l"] + min(60, r["w"] / 2), r["t"] + r["h"] / 2)

    @staticmethod
    def drag(pg, src, to, steps=12):
        pg.mouse.move(*src)
        pg.mouse.down()
        for i in range(1, steps + 1):
            pg.mouse.move(src[0] + (to[0] - src[0]) * i / steps, src[1] + (to[1] - src[1]) * i / steps)
        pg.wait_for_timeout(50)
        pg.mouse.up()
        pg.wait_for_timeout(200)

    def test_the_default_layout_is_the_rails_around_the_picture(self):
        pg = self.page()
        self.assertEqual(pg.evaluate(SHAPE), "col(row(col(history),V,col(params,browser)))")
        self.assertEqual(pg.evaluate("()=>[__panel._dockSideOf('history'), __panel._dockSideOf('params')]"), ["left", "right"])
        # the picture's place holds the viewport
        self.assertTrue(pg.evaluate("()=>__panel.dockViewEl.contains(__panel.viewport)"))
        self.assertEqual(self.errors, [])

    def test_a_panel_dropped_on_the_top_of_the_picture_goes_over_it(self):
        pg = self.page()
        v = self.rect(pg, "view")
        self.drag(pg, self.header(pg, "#browser-panel"), (v["l"] + v["w"] / 2, v["t"] + 20))
        self.assertEqual(pg.evaluate(SHAPE), "col(row(col(history),col(browser,V),col(params)))")
        b, v2 = self.rect(pg, "#browser-panel"), self.rect(pg, "view")
        self.assertLess(b["b"], v2["t"] + 1, "above the picture")
        self.assertAlmostEqual(b["w"], v2["w"], delta=8, msg="as wide as the picture")
        self.shot(pg, "1-files-over-the-picture")
        self.assertEqual(self.errors, [])

    def test_a_panel_dropped_on_the_side_of_another_puts_them_side_by_side(self):
        pg = self.page()
        p = self.rect(pg, "#params-panel")
        self.drag(pg, self.header(pg, "#browser-panel"), (p["l"] + 10, p["t"] + p["h"] / 2))
        self.assertEqual(pg.evaluate(SHAPE), "col(row(col(history),V,col(row(browser,params))))")
        b, p2 = self.rect(pg, "#browser-panel"), self.rect(pg, "#params-panel")
        self.assertLess(b["r"], p2["l"] + 1, "left of the parameters")
        self.assertAlmostEqual(b["t"], p2["t"], delta=2, msg="beside it, at one height")
        self.shot(pg, "2-side-by-side")
        # the splitter between them trades their width (the rail made wide enough for both to have room to give)
        pg.evaluate("()=>__panel.dockSetRailSize('right', 640)")
        b = self.rect(pg, "#browser-panel")
        sp = pg.evaluate("""()=>{const s=__panel.shadowRoot.querySelector('.stack-splitter.horizontal[data-after="browser"][data-before="params"]');
            const r=s.getBoundingClientRect();return [r.left+r.width/2, r.top+r.height/2]}""")
        before = b["w"]
        self.drag(pg, tuple(sp), (sp[0] - 60, sp[1]), steps=6)
        self.assertAlmostEqual(self.rect(pg, "#browser-panel")["w"], before - 60, delta=3)
        self.assertEqual(self.errors, [])

    def test_a_panel_dropped_on_the_edge_of_the_whole_area_spans_it(self):
        pg = self.page()
        m = self.rect(pg, "#dock-root")
        self.drag(pg, self.header(pg, "#history-panel"), (m["l"] + m["w"] / 2, m["b"] - 4))
        self.assertEqual(pg.evaluate(SHAPE), "col(row(V,col(params,browser)),history)")
        h = self.rect(pg, "#history-panel")
        self.assertAlmostEqual(h["w"], m["w"], delta=8, msg="as wide as everything")
        self.assertEqual(self.errors, [])

    def test_the_middle_of_a_panel_still_makes_a_tab(self):
        pg = self.page()
        p = self.rect(pg, "#params-panel")
        self.drag(pg, self.header(pg, "#history-panel"), (p["l"] + p["w"] / 2, p["t"] + p["h"] / 2))
        self.assertEqual(pg.evaluate("()=>[__panel.isPanelFront('history'), __panel.isPanelFront('params'), __panel.isPanelDocked('params')]"),
                         [True, False, True])
        self.assertEqual(self.errors, [])

    def test_the_layout_is_saved_and_read_back_and_an_old_one_is_read_into_it(self):
        pg = self.page()
        v = self.rect(pg, "view")
        self.drag(pg, self.header(pg, "#browser-panel"), (v["l"] + v["w"] / 2, v["b"] - 40))
        shape = pg.evaluate(SHAPE)
        self.assertEqual(shape, "col(row(col(history),col(V,browser),col(params)))")
        saved = pg.evaluate("()=>__panel.serializeDock()")
        self.assertEqual(saved["v"], 2)
        pg.evaluate("()=>__panel.applyDockData(__panel._defaultDockLayout())")
        self.assertNotEqual(pg.evaluate(SHAPE), shape)
        self.assertTrue(pg.evaluate("(d)=>__panel.applyDockData(d)", saved))
        self.assertEqual(pg.evaluate(SHAPE), shape)
        # A layout of the three rails, as 1.35 and before saved it.
        old = {"left": {"width": 200, "panels": [{"id": "params", "size": 1, "hidden": False}]},
               "right": {"width": 260, "panels": [{"id": "browser", "size": 1, "hidden": False}]},
               "bottom": {"height": 180, "panels": [{"id": "history", "size": 1, "hidden": False}]}}
        self.assertTrue(pg.evaluate("(d)=>__panel.applyDockData(d)", old))
        self.assertEqual(pg.evaluate(SHAPE), "col(row(col(params),V,col(browser)),row(history))")
        self.assertAlmostEqual(self.rect(pg, "#params-panel")["w"], 200, delta=2)  # the rail at its least: 200 + the card
        self.assertEqual(self.errors, [])

    def test_a_panel_put_back_where_it_shipped_finds_its_rail(self):
        pg = self.page()
        # every panel beside the picture in a split of their own: the rail is gone, and comes back for a panel
        v = self.rect(pg, "view")
        self.drag(pg, self.header(pg, "#history-panel"), (v["l"] + v["w"] / 2, v["t"] + 20))
        pg.evaluate("()=>__panel.dockPanelTo('history', 'left')")
        self.assertEqual(pg.evaluate("()=>__panel._dockSideOf('history')"), "left")
        self.assertEqual(self.errors, [])

    # ── spaces: a layout each ──

    TABS = """()=>{const P=__panel; for (const [k,v] of [['other',[{path:'D:/a.png',name:'a.png',external:true}]],['farm:',[]]]) {
        P.allTabs[k]=v; P.tabLabels[k]=k; P.tabOrder.push(k);} P._rebuildTabBar(null); P.switchTab('other');}"""

    def test_each_space_keeps_its_own_layout(self):
        pg = self.page()
        pg.evaluate(self.TABS)
        viewer = pg.evaluate(SHAPE)
        self.assertEqual(pg.evaluate("()=>__panel.dockSpace()"), "viewer")
        # The Farm seen for the first time starts from the layout as it is; a change there stays there.
        pg.evaluate("()=>__panel.switchTab('farm:')")
        self.assertEqual(pg.evaluate("()=>__panel.dockSpace()"), "farm")
        self.assertEqual(pg.evaluate(SHAPE), viewer)
        v = self.rect(pg, "view")
        self.drag(pg, self.header(pg, "#browser-panel"), (v["l"] + v["w"] / 2, v["t"] + 20))
        farm = pg.evaluate(SHAPE)
        self.assertNotEqual(farm, viewer)
        pg.evaluate("()=>__panel.switchTab('other')")
        self.assertEqual(pg.evaluate(SHAPE), viewer, "the Viewer's layout comes back with its tab")
        pg.evaluate("()=>__panel.switchTab('farm:')")
        self.assertEqual(pg.evaluate(SHAPE), farm)
        # Saved with both, read back with both - whichever space is up.
        saved = pg.evaluate("()=>__panel.serializeDock()")
        self.assertEqual((saved["space"], sorted(saved["spaces"])), ("farm", ["viewer"]))
        pg.evaluate("()=>__panel.switchTab('other')")
        pg.evaluate("(d)=>{__panel._dockSpaces={}; __panel.applyDockData(d)}", saved)
        self.assertEqual(pg.evaluate(SHAPE), viewer)
        pg.evaluate("()=>__panel.switchTab('farm:')")
        self.assertEqual(pg.evaluate(SHAPE), farm)
        # Reset: this space's panels back to how they shipped; the other space's stay.
        pg.evaluate("()=>__panel.dockSpaceReset()")
        self.assertEqual(pg.evaluate(SHAPE), "col(row(V,col(params)))")
        pg.evaluate("()=>__panel.switchTab('other')")
        self.assertEqual(pg.evaluate(SHAPE), viewer)
        self.assertEqual(self.errors, [])

    WIDTH = """(id)=>Math.round(__panel.shadowRoot.querySelector('#'+id+'-panel').getBoundingClientRect().width)"""

    def test_a_pane_whose_panels_are_all_folded_keeps_its_width(self):
        # Sebastian 2026-11-20: folding every panel of the right pane squeezed it to a few pixels.
        pg = self.page()
        self.assertEqual(pg.evaluate(SHAPE), "col(row(col(history),V,col(params,browser)))")
        before = [pg.evaluate(self.WIDTH, i) for i in ("params", "browser", "history")]
        for pid in ("params", "browser", "history"):
            pg.evaluate("(id)=>__panel.dockToggleCollapsed(id,true)", pid)
        pg.wait_for_timeout(200)
        after = [pg.evaluate(self.WIDTH, i) for i in ("params", "browser", "history")]
        self.assertEqual(after, before)
        # and the pane can still be resized: a splitter stands between it and the picture
        self.assertTrue(pg.evaluate("()=>!!__panel.shadowRoot.querySelector('.stack-splitter.horizontal[data-before=\"params\"], .stack-splitter.horizontal')"))
        self.shot(pg, "8-folded-pane-keeps-its-width")
        self.assertEqual(self.errors, [])

    def test_the_plus_in_a_title_bar_adds_a_panel_underneath(self):
        pg = self.page()
        pg.evaluate("()=>__panel.setPanelDocked('browser',false)")
        pg.wait_for_timeout(100)
        self.assertEqual(pg.evaluate(SHAPE), "col(row(col(history),V,col(params)))")
        btn = self.rect(pg, "#params-add-btn")
        pg.mouse.click(btn["l"] + btn["w"] / 2, btn["t"] + btn["h"] / 2)
        pg.wait_for_timeout(150)
        labels = pg.evaluate("""()=>[...__panel.shadowRoot.querySelectorAll('.pt-add-menu *')]
            .filter(e=>e.children.length===0).map(e=>e.textContent)""")
        self.assertIn("Files", labels)
        self.assertIn("Parameters", labels, "a kind that can multiply offers another of itself")
        self.shot(pg, "9-plus-menu")
        at = pg.evaluate("""()=>{const it=[...__panel.shadowRoot.querySelectorAll('.pt-add-menu *')]
            .find(e=>e.children.length===0&&e.textContent==='Files');const r=it.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]}""")
        pg.mouse.click(*at)
        pg.wait_for_timeout(250)
        self.assertEqual(pg.evaluate(SHAPE), "col(row(col(history),V,col(params,browser)))")
        p, b = self.rect(pg, "#params-panel"), self.rect(pg, "#browser-panel")
        self.assertLess(p["b"], b["t"] + 1, "under it")
        self.assertAlmostEqual(p["w"], b["w"], delta=2)
        # The main view has one too; a kind that can multiply and is already open comes up as one MORE of it.
        self.assertTrue(pg.evaluate("()=>!!__panel.shadowRoot.querySelector('#view-add-btn')"))
        pg.evaluate("()=>__panel.dockPanelUnder('history','__view__')")
        self.assertEqual(pg.evaluate(SHAPE), "col(row(col(history),col(V,history@2),col(params,browser)))")
        self.assertTrue(pg.evaluate("()=>__panel.isPanelDocked('history')"), "the first one keeps its place")
        pg.evaluate("()=>__panel.dockCloseInstance('history@2')")
        self.assertEqual(pg.evaluate(SHAPE), "col(row(col(history),V,col(params,browser)))")
        self.shot(pg, "10-added-under")
        self.assertEqual(self.errors, [])

    def test_a_panel_instance_is_saved_with_the_layout_and_closed_for_good(self):
        pg = self.page()
        made = pg.evaluate("""()=>{const P=__panel;
            P.dockPanelUnder('browser','browser');
            const el=P._dockPanelEl('browser@2');
            return { id: P.dockPanelEntries().some(e=>e.id==='browser@2'),
                     title: el && el.querySelector('.pt-name').textContent,
                     cls: el && el.className.includes('dock-instance') };}""")
        self.assertTrue(made["id"])
        self.assertEqual(made["title"], "Files 2")
        self.assertTrue(made["cls"])
        # The layout carries it, and reading it back makes its element again.
        pg.evaluate("()=>{const P=__panel;window.__ser=JSON.parse(JSON.stringify(P.serializeDock()));P.dockCloseInstance('browser@2');}")
        self.assertFalse(pg.evaluate("()=>__panel.dockPanelEntries().some(e=>e.id==='browser@2')"))
        pg.evaluate("()=>__panel.applyDockData(window.__ser)")
        pg.wait_for_timeout(150)
        self.assertTrue(pg.evaluate("()=>__panel.dockPanelEntries().some(e=>e.id==='browser@2'&&!e.hidden)"))
        self.assertTrue(pg.evaluate("()=>!!__panel._dockPanelEl('browser@2')"))
        # Its close takes it for good; the first browser stays.
        pg.evaluate("()=>__panel.dockCloseInstance('browser@2')")
        self.assertFalse(pg.evaluate("()=>!!__panel._dockPanelEl('browser@2')"))
        self.assertTrue(pg.evaluate("()=>__panel.isPanelDocked('browser')"))
        self.assertEqual(self.errors, [])

    def test_a_second_node_graph_views_the_same_network(self):
        pg = self.page()
        out = pg.evaluate("""async () => {
            const P = window.__panel;
            const sleep = (ms) => new Promise(r => setTimeout(r, ms));
            const comp = { format: { width: 640, height: 480, frames: 10, fps: 24 },
                nodes: [ { id: "1", type: "constant", name: "Plate", x: 40, y: 40, inputs: [] },
                         { id: "2", type: "output", name: "Output", x: 40, y: 200, inputs: ["1"] } ],
                output: "2" };
            const f = window.__fetchApi;
            window.__fetchApi = async (p, o) => {
                if (p.startsWith("/imageviewer/comp?")) return { ok: true, json: async () => ({ path: "/tmp/x.comp.json", comp }) };
                if (p.startsWith("/imageviewer/comp")) return { ok: true, json: async () => ({}) };
                return f ? f(p, o) : { ok: false, status: 404, json: async () => ({}) };
            };
            await P.compOpenFile("/tmp/x.comp.json");
            await sleep(600);
            const ed = P._cpActive() && P._cpActive().editor;
            if (!ed) return { err: "no editor" };
            P.dockPanelUnder("compGraph", "compGraph");
            await sleep(250);
            const el = P._dockPanelEl("compGraph@2");
            if (!el) return { err: "no instance" };
            const count = el.querySelectorAll(".cp-node").length;
            // Its own zoom: the world transform differs from the first graph's.
            const g = el.querySelector(".cp-graph");
            const r0 = g.getBoundingClientRect();
            g.dispatchEvent(new WheelEvent("wheel", { clientX: r0.left + 100, clientY: r0.top + 80, deltaY: -300, bubbles: true, cancelable: true }));
            await sleep(100);
            const differ = el.querySelector(".cp-world").style.transform !== P.compGraphPanel.querySelector(".cp-world").style.transform;
            // One model: a move through the editor redraws both; a click selects in both.
            const id = el.querySelector(".cp-node").dataset.id;
            ed.setNodes({ [id]: { x: 300 } });
            await sleep(150);
            const moved = el.querySelector('.cp-node[data-id="' + id + '"]').style.left === "300px"
                && P.compGraphPanel.querySelector('.cp-node[data-id="' + id + '"]').style.left === "300px";
            const saved = P.serializeDock().inst && P.serializeDock().inst["compGraph@2"];
            P.dockCloseInstance("compGraph@2");
            return { count, differ, moved, saved: !!(saved && saved.view),
                     primary: P.compGraphPanel.querySelectorAll(".cp-node").length };
        }""")
        self.assertNotIn("err", out)
        self.assertGreaterEqual(out["count"], 2)
        self.assertTrue(out["differ"], "a viewport of its own")
        self.assertTrue(out["moved"], "the same network, redrawn in both")
        self.assertTrue(out["saved"], "its viewport saved with the layout")
        self.assertGreaterEqual(out["primary"], 2)
        self.assertEqual(self.errors, [])

    def test_virtual_camera_in_3d_add_menu(self):
        pg = self.page()
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("window.__ready===true", timeout=20000)
        pg.evaluate("async () => { await __panel.spaceOpen('3d'); await __panel.previzAddMesh('box'); }")
        pg.locator("#params-add-btn:visible").first.click(timeout=5000)
        menu = pg.locator(".pt-add-menu")
        labels = menu.inner_text().splitlines()
        self.assertLess(labels.index("3D"), labels.index("Virtual Camera"))
        self.assertLess(labels.index("Virtual Camera"), labels.index("MATCHMOVE"))
        menu.get_by_text("Virtual Camera", exact=True).click(timeout=5000)
        pg.locator("#vcam-panel .vc-body:visible").wait_for(timeout=5000)
        self.assertIn("params,vcam", pg.evaluate(SHAPE))
        pg.locator("#vcam-add-btn:visible").click(timeout=5000)
        self.assertIn("✓  Virtual Camera", menu.text_content())
        self.assertEqual(self.errors, [])

    def test_shader_panel_navigation_and_docking(self):
        pg = self.page()
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("window.__ready===true", timeout=20000)
        # A minimal catalog keeps the graph gestures independent of a Blender install.
        def node(name, inputs, outputs):
            def sockets(names):
                return [dict(id=k, name=k, type="SHADER") for k in names]
            return dict(label=name, group="Shader", inputs=sockets(inputs), outputs=sockets(outputs), settings={})
        catalog = dict(BsdfPrincipled=node("Principled", [], ["BSDF"]),
                       OutputMaterial=node("Output", ["Surface"], []), TexNoise=node("Noise", [], ["Fac"]))
        pg.route("**/imageviewer/blender", lambda route: route.fulfill(json=catalog))
        pg.evaluate("""async () => {
            const p = __panel;
            await p.spaceOpen("3d");
            await p.previzAddMesh("box");
            p.setPanelDocked("shader3d", true);
        }""")
        pg.locator("#shader3d-panel .shader-start:visible").click(timeout=5000)
        canvas = pg.locator(".shader-dock .canvas")
        canvas.wait_for(timeout=5000)
        pg.wait_for_timeout(150)

        def transform():
            return canvas.evaluate("""el => {
                const m = new DOMMatrix(getComputedStyle(el.querySelector(".board")).transform);
                return [m.a, m.e, m.f];
            }""")

        box = canvas.bounding_box()
        x, y = box["x"]+50, box["y"]+40
        scale, left, top = transform()
        pg.mouse.move(x, y)
        pg.mouse.wheel(0, -180)
        pg.wait_for_timeout(200)
        zoom, dx, dy = transform()
        self.assertGreater(zoom, scale)
        self.assertAlmostEqual((50-dx)/zoom, (50-left)/scale, delta=.1)
        self.assertAlmostEqual((40-dy)/zoom, (40-top)/scale, delta=.1)
        self.drag(pg, (x, y), (x+45, y+20))
        self.assertAlmostEqual(transform()[1], dx+45, delta=1)
        self.assertAlmostEqual(transform()[2], dy+20, delta=1)
        pg.keyboard.press("f")
        self.assertEqual(transform(), [scale, left, top])

        pg.locator(".shader-dock").get_by_text("+ Add", exact=True).click()
        view = self.rect(pg, "view")
        self.drag(pg, self.header(pg, "#shader3d-panel"), (view["l"]+35, view["t"]+view["h"]/2))
        self.assertLessEqual(self.rect(pg, "#shader3d-panel")["r"], self.rect(pg, "view")["l"])
        saved = pg.evaluate("() => __panel.serializeDock()")
        pg.evaluate("() => __panel.dockPanelTo('shader3d', 'bottom')")
        self.assertTrue(pg.evaluate("layout => __panel.applyDockData(layout)", saved))
        self.assertLessEqual(self.rect(pg, "#shader3d-panel")["r"], self.rect(pg, "view")["l"])
        pg.locator("#shader3d-hide-btn:visible").click()
        pg.evaluate('() => __panel.setPanelDocked("shader3d", true)')
        self.assertEqual(canvas.locator("article").count(), 3)
        self.assertEqual(self.errors, [])

    def test_a_second_parameters_panel_is_a_channel_box_with_its_own_pin(self):
        # tabs.html: the bare viewer; a 3D space makes the Parameters panel the Channel Box.
        pg = self.page()
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("window.__ready===true", timeout=20000)
        out = pg.evaluate("""async () => {
            const P = window.__panel;
            const sleep = (ms) => new Promise(r => setTimeout(r, ms));
            P.spaceOpen("3d");
            await sleep(400);
            await P.previzAddPrimitive("box");
            await sleep(200);
            const boxId = P.previzSelectedIds()[0];
            P.setPanelDocked("params", true);
            await sleep(200);
            P.dockPanelUnder("params", "params");
            await sleep(250);
            const el = P._dockPanelEl("params@2");
            if (!el) return { err: "no instance" };
            const title = el.querySelector(".params-title").textContent;
            const rows = el.querySelectorAll(".cb-row").length;
            await P.previzAddPrimitive("sphere");
            await sleep(250);
            const sphId = P.previzSelectedIds()[0];
            const nameOf = (root) => { const n = root.querySelector(".cb-name"); return n ? n.value : null; };
            const follows = nameOf(el);
            el.querySelector(".params-lock-btn").click();
            await sleep(150);
            P.previzSelect(boxId);
            await sleep(250);
            const primaryAfter = nameOf(P.paramsPanel), pinned = nameOf(el);
            const scene = P.previzScene();
            const item = (id) => scene.items.find(i => i.id === id);
            const inp = el.querySelector('.cb-row[data-ch="position.0"] .cb-val');
            inp.value = "5";
            inp.dispatchEvent(new Event("change", { bubbles: true }));
            await sleep(250);
            const boxX = item(boxId).position[0], sphX = item(sphId).position[0];
            const saved = P.serializeDock().inst && P.serializeDock().inst["params@2"];
            return { title, rows, follows, primaryAfter, pinned, boxX, sphX,
                     saved: !!(saved && saved.locked && saved.pin && saved.pin.itemId === sphId) };
        }""")
        self.assertNotIn("err", out)
        self.assertEqual(out["title"], "Parameters")
        self.assertGreater(out["rows"], 5)
        self.assertEqual(out["follows"], "Sphere", "unlocked, it follows the selection")
        self.assertEqual(out["primaryAfter"], "Box")
        self.assertEqual(out["pinned"], "Sphere", "locked, it keeps its item")
        self.assertEqual(out["boxX"], 0, "the edit went to the pinned item, not the selection")
        self.assertEqual(out["sphX"], 5)
        self.assertTrue(out["saved"], "the pin saved with the layout")
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
