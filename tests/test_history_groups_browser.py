"""One history for all tabs, sorted by group, in a real browser: the REAL viewer js against stubbed ComfyUI scripts.

Every tab's snapshots are in one strip, drawn by group (the group used last first, newest first inside); a
group's heading folds it and takes dropped thumbnails; the right-click menu moves snapshots to another group, or
a new one. A click shows a snapshot in the tab it was made in; with that tab closed, in the History tab.

Needs Playwright with an installed Edge or Chrome and node; skipped without them.
Run: python -m unittest tests.test_history_groups_browser
"""
import json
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

# Two tabs; renders land oldest first: a1 (A, Characters), b1 (B, no group), a2 (A, Places), b2 (B, Characters).
# The stack is then b2 a2 b1 a1 (0..3), drawn Characters [0, 3], Places [1], No group [2].
SETUP = """async () => {
  const P = window.__panel;
  if (!P.isPanelDocked('history')) P.setPanelDocked('history', true);
  const fr = (n, g) => ({ path: `D:/out/${n}.png`, filename: `${n}.png`, type: 'output', ...(g ? { group: g } : {}) });
  const land = (tab, label, f) => {
    P.allTabs[tab] = [f];
    P.tabLabels[tab] = label;
    if (!P.tabOrder.includes(tab)) P.tabOrder.push(tab);
    P.pushHistorySnapshot(tab, [f]);
  };
  land('folder_a', 'Tab A', fr('a1', 'Characters'));
  land('folder_b', 'Tab B', fr('b1'));
  land('folder_a', 'Tab A', fr('a2', 'Places'));
  land('folder_b', 'Tab B', fr('b2', 'Characters'));
  P._rebuildTabBar(null);
  P.switchTab('folder_a');
  P._historyPanelSig = null;
  P.renderHistoryPanel();
}"""

STRIP = """() => { const P = window.__panel;
  return { rows: [...P.historyStrip.children].map((el) => el.classList.contains('history-group')
             ? `# ${el.querySelector('.history-group-name').textContent} (${el.querySelector('.history-group-count').textContent})`
             : el.dataset.idx !== undefined ? Number(el.dataset.idx) : el.textContent),
           open: [...P.historyStrip.querySelectorAll('.history-thumb.selected')].map((t) => Number(t.dataset.idx)),
           active: P.activeTab, viewing: P.isViewingHistory,
           groups: P.history.all.map((s) => s.map((f) => f.group || '').join('+')) }; }"""

TILE = "(i) => window.__panel.historyStrip.querySelector(`.history-thumb[data-idx=\"${i}\"]`)"


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class HistoryGroupsTests(unittest.TestCase):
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
        pg.on("pageerror", lambda e: self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("window.__ready===true", timeout=20000)
        pg.evaluate(SETUP)
        return pg

    def strip(self, pg):
        return pg.evaluate(STRIP)

    def click(self, pg, idx, **mods):
        pg.evaluate(f"([i, m]) => ({TILE})(i).dispatchEvent(new MouseEvent('click', {{ bubbles: true, ...m }}))",
                    [idx, mods])

    def menu(self, pg, idx):
        pg.evaluate(f"(i) => {{ const t = ({TILE})(i), r = t.getBoundingClientRect();"
                    " t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 5, clientY: r.y + 5 })); }",
                    idx)
        return "() => [...window.__panel.container.querySelectorAll('#thumb-ctx-menu .thumb-ctx-item')]"

    def test_arrows_follow_reflow_and_leave_frame_stepping_outside_history(self):
        pg = self.page()
        pg.evaluate("""() => {
            const p = window.__panel;
            p.historyStrip.style.gridTemplateColumns = "repeat(2, minmax(0, 1fr))";
            p.openHistorySnapshot("all", 0);
        }""")
        pg.locator(".history-strip .history-thumb").first.hover()
        pg.keyboard.press("ArrowRight")
        self.assertEqual(self.strip(pg)["open"], [3])
        pg.evaluate("__panel.historyStrip.style.gridTemplateColumns = '1fr'")
        pg.keyboard.press("ArrowUp")
        self.assertEqual(self.strip(pg)["open"], [0])
        x, y = pg.evaluate("""() => {
            const p = window.__panel, r = p.viewport.getBoundingClientRect();
            p.step = n => { window.stepped = n; };
            return [r.left + r.width / 2, r.top + r.height / 2];
        }""")
        pg.mouse.click(x, y)
        pg.keyboard.press("ArrowRight")
        self.assertEqual(pg.evaluate("window.stepped"), 1)
        self.assertEqual(self.errors, [])

    def test_marquee_and_spatial_arrows(self):
        pg = self.page()
        pg.evaluate("""() => {
            const p = window.__panel;
            p.historyStrip.style.gridTemplateColumns = "repeat(2, minmax(0, 1fr))";
            for (const tile of p.historyStrip.querySelectorAll('.history-thumb')) tile.style.height = '44px';
        }""")
        def rect(i):
            return pg.evaluate(f"(i) => ({TILE})(i).getBoundingClientRect().toJSON()", i)

        a, b = rect(0), rect(3)
        pg.mouse.move(a["left"] - 3, a["top"] + 4)
        pg.mouse.down()
        pg.mouse.move(b["right"] - 5, b["bottom"] - 4, steps=5)
        pg.mouse.up()
        self.assertEqual(pg.evaluate("__panel.historySelectionIndices()"), [0, 3])
        self.assertEqual(self.strip(pg)["open"], [1], "the box leaves the preview alone")
        for arrow, index in [("Left", 0), ("Right", 3), ("Right", 3), ("Down", 1), ("Down", 2), ("Up", 1)]:
            pg.keyboard.press("Arrow" + arrow)
            self.assertEqual(self.strip(pg)["open"], [index], arrow)
            self.assertEqual(pg.evaluate("__panel.historySelectionIndices()"), [index])
        # Add a tile without opening it, then cancel a replacement box.
        a = rect(0)
        pg.keyboard.down("Shift")
        pg.mouse.move(a["left"] - 3, a["top"] + 4)
        pg.mouse.down()
        pg.mouse.move(a["right"] - 5, a["bottom"] - 4, steps=4)
        pg.mouse.up()
        pg.keyboard.up("Shift")
        self.assertEqual(pg.evaluate("__panel.historySelectionIndices()"), [0, 1])
        pg.mouse.move(a["left"] - 3, a["top"] + 4)
        pg.mouse.down()
        pg.mouse.move(a["right"] - 5, a["bottom"] - 4, steps=4)
        pg.keyboard.press("Escape")
        pg.mouse.up()
        self.assertEqual(pg.evaluate("__panel.historySelectionIndices()"), [0, 1])
        self.assertEqual(self.strip(pg)["open"], [1])
        self.assertEqual(self.errors, [])

    def test_every_tab_is_in_one_strip_drawn_by_group(self):
        pg = self.page()
        s = self.strip(pg)
        self.assertEqual(s["rows"], ["# Characters (2)", 0, 3, "# Places (1)", 1, "# No group (1)", 2])
        self.assertEqual((s["active"], s["open"]), ("folder_a", [1]), "tab A's newest is the open tile")
        # The same strip on tab B, its newest open.
        pg.evaluate("() => window.__panel.switchTab('folder_b')")
        s = self.strip(pg)
        self.assertEqual(s["rows"][0:3], ["# Characters (2)", 0, 3])
        self.assertEqual(s["open"], [0])
        # The arrow keys go through the strip as it is drawn: 0, 3, 1, 2.
        pg.evaluate("() => window.__panel.navigateHistory(1)")
        s = self.strip(pg)
        self.assertEqual((s["active"], s["open"], s["viewing"]), ("folder_a", [3], True), "a1 shows in tab A")
        pg.evaluate("() => window.__panel.navigateHistory(1)")
        self.assertEqual(self.strip(pg)["open"], [1])
        self.assertEqual(self.errors, [])

    def test_a_click_shows_it_in_its_tab_and_a_closed_tab_leaves_it_in_the_history(self):
        pg = self.page()
        self.click(pg, 2)                    # b1, made in tab B
        st = pg.evaluate("() => ({ active: __panel.activeTab, shown: __panel.allTabs.folder_b[0].path, a: __panel.allTabs.folder_a[0].path })")
        self.assertEqual(st, {"active": "folder_b", "shown": "D:/out/b1.png", "a": "D:/out/a2.png"})
        self.assertEqual(self.strip(pg)["open"], [2])
        # Tab B closed: its snapshots stay, and one opens in the History tab.
        pg.evaluate("() => __panel.closeTab('folder_b')")
        self.assertEqual(len(pg.evaluate("() => __panel.history.all")), 4)
        self.click(pg, 0)                    # b2
        st = pg.evaluate("() => ({ active: __panel.activeTab, label: __panel.tabLabels[__panel.activeTab], shown: __panel.allTabs[__panel.activeTab][0].path })")
        self.assertEqual(st, {"active": "folder_history", "label": "🖼 Viewer", "shown": "D:/out/b2.png"})
        self.assertEqual(self.strip(pg)["open"], [0])
        self.assertEqual(self.errors, [])

    def test_a_heading_folds_its_group(self):
        pg = self.page()
        pg.evaluate("() => __panel.historyStrip.querySelector('.history-group[data-group=\"Characters\"]').click()")
        s = self.strip(pg)
        self.assertEqual(s["rows"], ["# Characters (2)", "# Places (1)", 1, "# No group (1)", 2])
        self.assertEqual(pg.evaluate("() => __panel.historyDisplayIndices()"), [1, 2])
        # It stays folded across a reload of the state.
        pg.evaluate("() => __panel.persistViewerState()")
        saved = json.loads(pg.evaluate("() => localStorage.getItem(__panel._getViewerStateStorageKey())"))
        self.assertEqual(saved["historyCollapsed"], ["Characters"])
        pg.evaluate("() => __panel.historyStrip.querySelector('.history-group[data-group=\"Characters\"]').click()")
        self.assertEqual(self.strip(pg)["rows"][0:3], ["# Characters (2)", 0, 3])
        self.assertEqual(self.errors, [])

    def test_the_menu_moves_it_to_another_group_or_a_new_one(self):
        pg = self.page()
        items = self.menu(pg, 2)             # b1, no group
        rows = pg.evaluate(items + ".map((e) => e.textContent)")
        self.assertIn("📁 Move to group ▸", rows)
        pg.evaluate(items + ".find((e) => e.textContent.startsWith('📁')).click()")
        rows = pg.evaluate(items + ".filter((e) => e.classList.contains('thumb-ctx-sub')).map((e) => e.textContent)")
        self.assertEqual(rows, ["Characters", "Places", "＋ New group…"], "no 'No group' for one that has none")
        pg.evaluate(items + ".find((e) => e.textContent === 'Places').click()")
        s = self.strip(pg)
        self.assertEqual(s["groups"], ["Characters", "Places", "Places", "Characters"])
        self.assertEqual(s["rows"], ["# Characters (2)", 0, 3, "# Places (2)", 1, 2])
        # The tab's own picture of it follows (b1 is no tab's picture here, a2 is tab A's).
        # Several at once, into a new group (the prompt).
        self.click(pg, 1, ctrlKey=True)
        self.click(pg, 3, ctrlKey=True)
        pg.once("dialog", lambda d: d.accept("Props"))
        items = self.menu(pg, 3)
        self.assertIn("📁 Move 2 to group ▸", pg.evaluate(items + ".map((e) => e.textContent)"))
        pg.evaluate(items + ".find((e) => e.textContent.startsWith('📁')).click()")
        pg.evaluate(items + ".find((e) => e.textContent.startsWith('＋')).click()")
        s = self.strip(pg)
        self.assertEqual(s["groups"], ["Characters", "Props", "Places", "Props"])
        self.assertEqual(s["rows"][0], "# Characters (1)")
        self.assertIn("# Props (2)", s["rows"])
        self.assertEqual(pg.evaluate("() => __panel.allTabs.folder_a[0].group"), "Props", "tab A's picture is a2: it follows")
        # ...and out of every group.
        items = self.menu(pg, 0)
        pg.evaluate(items + ".find((e) => e.textContent.startsWith('📁')).click()")
        pg.evaluate(items + ".find((e) => e.textContent === '✕ No group').click()")
        self.assertEqual(self.strip(pg)["groups"][0], "")
        # It is kept.
        pg.evaluate("() => __panel.persistViewerState()")
        saved = json.loads(pg.evaluate("() => localStorage.getItem(__panel._getViewerStateStorageKey())"))
        self.assertEqual([s[0].get("group", "") for s in saved["history"]["all"]], ["", "Props", "Places", "Props"])
        self.assertEqual([s[0]["fromTab"] for s in saved["history"]["all"]], ["folder_b", "folder_a", "folder_b", "folder_a"])
        self.assertEqual(self.errors, [])

    def test_a_thumbnail_dropped_on_a_heading_moves_there(self):
        pg = self.page()
        moved = pg.evaluate(f"""() => {{ const P = window.__panel, t = ({TILE})(2);
            const h = P.historyStrip.querySelector('.history-group[data-group="Characters"]');
            const dt = new DataTransfer();
            const ev = (type) => new DragEvent(type, {{ bubbles: true, composed: true, cancelable: true, dataTransfer: dt }});
            t.dispatchEvent(ev('dragstart'));
            const over = ev('dragover'); h.dispatchEvent(over);
            h.dispatchEvent(ev('drop'));
            t.dispatchEvent(ev('dragend'));
            return over.defaultPrevented; }}""")
        self.assertTrue(moved, "a heading takes the drop")
        s = self.strip(pg)
        self.assertEqual(s["groups"][2], "Characters")
        self.assertEqual(s["rows"], ["# Characters (3)", 0, 2, 3, "# Places (1)", 1])
        self.assertEqual(self.errors, [])

    def test_a_real_mouse_drag_onto_a_heading_moves_it(self):
        # A real drag, not synthetic events: the browser only fires drop when the
        # heading's dropEffect is one the thumbnail's effectAllowed permits.
        pg = self.page()
        pg.drag_and_drop('.history-thumb[data-idx="2"]', '.history-group[data-group="Characters"] .history-group-name')
        pg.wait_for_function("window.__panel.history.all[2][0].group === 'Characters'", timeout=3000)
        s = self.strip(pg)
        self.assertEqual(s["rows"], ["# Characters (3)", 0, 2, 3, "# Places (1)", 1])
        self.assertEqual(self.errors, [])

    def test_a_group_is_renamed_from_its_heading(self):
        pg = self.page()
        head = "() => __panel.historyStrip.querySelector('.history-group[data-group=\"Characters\"]')"
        self.assertFalse(pg.evaluate("() => !!__panel.historyStrip.querySelector('.history-group[data-group=\"\"] .history-group-rename')"),
                         "'No group' is no group to rename")
        pg.evaluate(f"() => ({head})().querySelector('.history-group-rename').click()")
        pg.evaluate("() => { const i = __panel.historyStrip.querySelector('.history-group-input'); i.value = 'Cast';"
                    " i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }")
        s = self.strip(pg)
        self.assertEqual(s["groups"], ["Cast", "Places", "", "Cast"])
        self.assertEqual(s["rows"][0:3], ["# Cast (2)", 0, 3])
        self.assertEqual(pg.evaluate("() => __panel.allTabs.folder_b[0].group"), "Cast", "tab B's picture follows")
        # Esc leaves it as it was; a right-click opens the field too.
        pg.evaluate("() => __panel.historyStrip.querySelector('.history-group[data-group=\"Places\"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))")
        pg.evaluate("() => { const i = __panel.historyStrip.querySelector('.history-group-input'); i.value = 'X';"
                    " i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }")
        self.assertEqual(self.strip(pg)["groups"], ["Cast", "Places", "", "Cast"])
        # A name that is there already: the two become one, and a folded group stays folded.
        pg.evaluate("() => __panel.toggleHistoryGroupCollapsed('Places')")
        self.assertTrue(pg.evaluate("() => __panel.renameHistoryGroup('Places', 'Cast')"))
        s = self.strip(pg)
        self.assertEqual(s["groups"], ["Cast", "Cast", "", "Cast"])
        self.assertEqual(s["rows"][0], "# Cast (3)")
        self.assertEqual(self.errors, [])

    def drag_heading(self, pg, page, group, onto, upper=True):
        # A real mouse drag of a heading onto the upper (before it) or lower half of another.
        src = page.locator(f'.history-group[data-group="{group}"] .history-group-name')
        dst = page.locator(f'.history-group[data-group="{onto}"]')
        box = dst.bounding_box()
        src.drag_to(dst, target_position={"x": box["width"] / 2, "y": 2 if upper else box["height"] - 2})

    def test_a_heading_dragged_up_puts_its_group_there_and_it_stays(self):
        pg = self.page()
        self.drag_heading(pg, pg, "Places", "Characters")
        pg.wait_for_function("window.__panel.historyGroupOrder.length > 0", timeout=3000)
        s = self.strip(pg)
        self.assertEqual(s["rows"], ["# Places (1)", 1, "# Characters (2)", 0, 3, "# No group (1)", 2])
        self.assertEqual(pg.evaluate("() => __panel.historyDisplayIndices()"), [1, 0, 3, 2], "the arrow keys follow it")
        # "No group" is dragged like any other: onto the lower half of Places = before Characters.
        self.drag_heading(pg, pg, "", "Places", upper=False)
        pg.wait_for_function("window.__panel.historyGroupOrder.join() === 'Places,,Characters'", timeout=3000)
        self.assertEqual(self.strip(pg)["rows"][0:5], ["# Places (1)", 1, "# No group (1)", 2, "# Characters (2)"])
        # A new render into Characters (the group used last) does not take it to the top.
        pg.evaluate("() => { const P = __panel; P.pushHistorySnapshot('folder_a', [{ path: 'D:/out/a3.png', filename: 'a3.png', type: 'output', group: 'Characters' }]);"
                    " P._historyPanelSig = null; P.renderHistoryPanel(); }")
        self.assertEqual(self.strip(pg)["rows"], ["# Places (1)", 2, "# No group (1)", 3, "# Characters (3)", 0, 1, 4])
        # A group that is new comes in on top; the others keep their order.
        pg.evaluate("() => { const P = __panel; P.pushHistorySnapshot('folder_b', [{ path: 'D:/out/b3.png', filename: 'b3.png', type: 'output', group: 'Props' }]);"
                    " P._historyPanelSig = null; P.renderHistoryPanel(); }")
        heads = [r for r in self.strip(pg)["rows"] if isinstance(r, str)]
        self.assertEqual(heads, ["# Props (1)", "# Places (1)", "# No group (1)", "# Characters (3)"])
        # Another new group comes in above it, and the two never trade places as renders land.
        pg.evaluate("() => { const P = __panel; P.pushHistorySnapshot('folder_b', [{ path: 'D:/out/b4.png', filename: 'b4.png', type: 'output', group: 'Lights' }]);"
                    " P.pushHistorySnapshot('folder_b', [{ path: 'D:/out/b5.png', filename: 'b5.png', type: 'output', group: 'Props' }]);"
                    " P._historyPanelSig = null; P.renderHistoryPanel(); }")
        heads = [r for r in self.strip(pg)["rows"] if isinstance(r, str)]
        self.assertEqual(heads, ["# Lights (1)", "# Props (2)", "# Places (1)", "# No group (1)", "# Characters (3)"])
        pg.evaluate("() => { const P = __panel; P.renameHistoryGroup('Lights', 'Props'); }")
        # The move-to-group menu lists them in that order.
        self.assertEqual(pg.evaluate("() => __panel.historyGroupNames()"), ["Props", "Places", "Characters"])
        # A rename keeps its place.
        self.assertTrue(pg.evaluate("() => __panel.renameHistoryGroup('Places', 'Sets')"))
        heads = [r for r in self.strip(pg)["rows"] if isinstance(r, str)]
        self.assertEqual(heads, ["# Props (3)", "# Sets (1)", "# No group (1)", "# Characters (3)"])
        # Kept across a reload of the state.
        pg.evaluate("() => __panel.persistViewerState()")
        saved = json.loads(pg.evaluate("() => localStorage.getItem(__panel._getViewerStateStorageKey())"))
        self.assertEqual(saved["historyGroupOrder"], ["Props", "Sets", "", "Characters"], "a new group is pinned where it came in")
        pg.evaluate("() => { const P = __panel; P.historyGroupOrder = []; P.restoreViewerState(); P._historyPanelSig = null; P.renderHistoryPanel(); }")
        heads = [r for r in self.strip(pg)["rows"] if isinstance(r, str)]
        self.assertEqual(heads, ["# Props (3)", "# Sets (1)", "# No group (1)", "# Characters (3)"])
        self.assertEqual(self.errors, [])

    def test_a_heading_dropped_at_the_end_and_thumbnails_still_move(self):
        pg = self.page()
        # Onto the lower half of the last heading = to the end.
        self.drag_heading(pg, pg, "Characters", "", upper=False)
        pg.wait_for_function("window.__panel.historyGroupOrder.length > 0", timeout=3000)
        self.assertEqual(self.strip(pg)["rows"], ["# Places (1)", 1, "# No group (1)", 2, "# Characters (2)", 0, 3])
        # Dropped where it already is: nothing changes.
        self.drag_heading(pg, pg, "Places", "Places")
        self.assertEqual(pg.evaluate("() => __panel.historyGroupOrder"), ["Places", "", "Characters"])
        # A thumbnail dragged onto a heading still moves into that group, and the order holds.
        pg.drag_and_drop('.history-thumb[data-idx="2"]', '.history-group[data-group="Characters"] .history-group-name')
        pg.wait_for_function("window.__panel.history.all[2][0].group === 'Characters'", timeout=3000)
        self.assertEqual(self.strip(pg)["rows"], ["# Places (1)", 1, "# Characters (3)", 0, 2, 3])
        self.assertEqual(self.errors, [])

    def test_headings_are_ordered_in_the_popped_out_viewer_too(self):
        pg = self.page()
        with pg.context.expect_page() as pop:
            pg.evaluate("() => window.__panel.toggleUndock()")
        win = pop.value
        win.wait_for_load_state()
        pg.wait_for_function("() => window.__panel.historyStrip.ownerDocument !== document", timeout=10000)
        win.wait_for_timeout(300)
        self.drag_heading(pg, win, "Places", "Characters")
        pg.wait_for_function("window.__panel.historyGroupOrder.length > 0", timeout=3000)
        self.assertEqual(self.strip(pg)["rows"][0:3], ["# Places (1)", 1, "# Characters (2)"])
        # Docked back, the order is the same.
        pg.evaluate("() => window.__panel.toggleUndock()")
        pg.wait_for_function("() => window.__panel.historyStrip.ownerDocument === document", timeout=10000)
        pg.evaluate("() => { __panel._historyPanelSig = null; __panel.renderHistoryPanel(); }")
        self.assertEqual(self.strip(pg)["rows"][0:3], ["# Places (1)", 1, "# Characters (2)"])
        self.assertEqual(self.errors, [])

    def test_clear_clears_the_one_history(self):
        pg = self.page()
        pg.once("dialog", lambda d: d.accept())
        pg.evaluate("() => __panel.historyClearBtn.click()")
        self.assertEqual(pg.evaluate("() => (__panel.history.all || []).length"), 0)
        self.assertEqual(pg.evaluate("() => Object.keys(__panel.allTabs).sort()"), ["folder_a", "folder_b"], "the tabs stay")
        self.assertEqual(self.errors, [])


    def test_send_to_viewer_on_a_selection_sends_every_selected_node(self):
        pg = self.page()
        out = pg.evaluate("""async () => {
          const P = window.__panel;
          const { app } = await import('/scripts/app.js');
          const { registerSendToViewerMenu } = await import('/extensions/viewer/imageViewer_sendFromNode.js');
          const old = window.__fetchApi;
          window.__fetchApi = async (p, o) => p === '/imageviewer/resolve_media'
            ? { ok: true, status: 200, json: async () => { const v = JSON.parse(o.body).value;
                return { tabs: [{ label: v, frames: [{ filename: v, type: 'input' }] }] }; } }
            : old(p, o);
          function N() {}
          registerSendToViewerMenu(N, { getPanel: () => P, showPanel: () => {} });
          const node = (id, x, file) => Object.assign(new N(), { id, pos: [x, 0], title: file, type: 'LoadImage',
            widgets: [{ name: 'image', value: file }] });
          const n1 = node(1, 300, 'mid.png'), n2 = node(2, 0, 'left.png'), n3 = node(3, 600, 'right.png'), n4 = node(4, 900, 'other.png');
          app.canvas.selected_nodes = { 1: n1, 2: n2, 3: n3 };
          const before = P.history.all.length;
          const menu = (n) => { const o = []; n.getExtraMenuOptions({}, o); return o.find((e) => /Image Viewer/.test(e.content)); };
          const e = menu(n1);
          await e.callback();
          const sent = P.history.all.slice(0, P.history.all.length - before).map((s) => s[0].filename);
          const single = menu(n4);
          return { content: e.content, sent, single: single.content, active: P.activeTab,
                   loaders: Object.keys(P.allTabs).filter((k) => k.startsWith('loader_')),
                   from: [...new Set(P.history.all.slice(0, 3).map((s) => s[0].fromTab))],
                   shown: P.allTabs.folder_history[0].filename };
        }""")
        self.assertEqual(out["content"], "Send 3 to Image Viewer")
        self.assertEqual(out["sent"], ["left.png", "mid.png", "right.png"], "all three, in the canvas's reading order")
        self.assertEqual(out["single"], "Send to Image Viewer", "a node outside the selection sends itself")
        self.assertEqual((out["active"], out["loaders"], out["from"]), ("folder_history", [], ["folder_history"]),
                         "no tab per node: all in the one Viewer tab")
        self.assertEqual(out["shown"], "left.png", "the last sent is shown")

    def test_opened_and_dropped_media_go_into_the_one_viewer_tab(self):
        pg = self.page()
        out = pg.evaluate("""() => {
          const P = window.__panel;
          const tabsBefore = P.tabOrder.length, n0 = P.history.all.length;
          const v = (n) => ({ filename: n + '.mp4', path: 'D:/in/' + n + '.mp4', type: 'input', kind: 'video', name: n });
          P.openExternalFramesInViewer([{ filename: 'p1.png', path: 'D:/in/p1.png', type: 'input' },
                                        { filename: 'p2.png', path: 'D:/in/p2.png', type: 'input' }, v('c1'), v('c2')], 'in');
          const after = { tabs: P.tabOrder.length - tabsBefore, added: P.history.all.length - n0,
                          first: P.history.all[0].map((f) => f.filename), active: P.activeTab };
          P._addDroppedFiles([new File(['x'], 'drop.png', { type: 'image/png' })]);
          after.dropTabs = P.tabOrder.length - tabsBefore;
          after.dropShown = P.allTabs.folder_history[0].name || P.allTabs.folder_history[0].filename;
          after.dropFrom = P.history.all[0][0].fromTab;
          return after;
        }""")
        self.assertEqual(out["tabs"], 1, "one Viewer tab, no tab per file")
        self.assertEqual(out["added"], 3, "the pictures as one sequence, each film one snapshot")
        self.assertEqual((out["first"], out["active"]), (["p1.png", "p2.png"], "folder_history"))
        self.assertEqual((out["dropTabs"], out["dropFrom"]), (1, "folder_history"))
        self.assertEqual(out["dropShown"], "drop.png")
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
