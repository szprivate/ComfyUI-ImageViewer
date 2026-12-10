"""Multiline fields of the Parameters panel fit their text (Sebastian 2026-12-10), in a real browser.

The REAL viewer js against stubbed ComfyUI scripts (tests/harness/tabs.html): a node with a long prompt shows
a field tall enough for it; typing more makes it taller; a narrower panel makes it taller still; a very long
prompt stops at the cap and scrolls; a height given by hand is kept, also when the node is shown again, until
the grip is double-clicked.

Needs Playwright with an installed browser and node; skipped without them.
Run: python -m unittest tests.test_param_autosize_browser
"""
import unittest

from tests import test_param_locks_browser as locks

SETUP = """async () => {
  const P = window.__panel;
  const { app } = await import('/scripts/app.js');
  const long = Array.from({ length: 7 }, (_, i) => 'a cinematic photo of a blue car in a slot canyon, line ' + i).join(' ');
  const nodes = [{ id: 1, type: 'CLIPTextEncode', title: 'Prompt', properties: {}, inputs: [],
                   widgets: [{ name: 'text', type: 'customtext', value: long, options: { multiline: true } }] },
                 { id: 2, type: 'CLIPTextEncode', title: 'Short', properties: {}, inputs: [],
                   widgets: [{ name: 'text', type: 'customtext', value: 'hi', options: { multiline: true } }] }];
  window.__nodes = nodes; window.__long = long;
  app.graph.setDirtyCanvas = () => {};
  app.graph.getNodeById = (id) => nodes.find((n) => String(n.id) === String(id)) || null;
  P.setViewerToggleState(true);
  if (!P.isPanelDocked('params')) P.togglePanelDocked('params');
  app.canvas.selected_nodes = { 1: nodes[0] };
  for (let k = 0; k < 100 && !P.paramsContent.querySelector('textarea'); k++) await new Promise((r) => setTimeout(r, 30));
  await new Promise((r) => setTimeout(r, 100));
}"""

FRAMES = "() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))"
TA = "window.__panel.paramsContent.querySelector('textarea')"


class ParamAutoSizeTests(locks.ParamLockTests):
    # Only this file's test (the browser set-up is the lock tests'; they run from their own file).
    test_a_parameter_is_locked_in_the_panel_and_keeps_its_value = None
    test_a_channel_is_locked_in_the_channel_box = None

    def test_a_multiline_field_fits_its_text(self):
        pg = self.browser.new_page(viewport={"width": 1500, "height": 900})
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        try:
            pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
            pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
            pg.evaluate(SETUP)
            h = lambda: pg.evaluate(f"() => {TA}.offsetHeight")
            fits = lambda: pg.evaluate(f"() => {TA}.scrollHeight <= {TA}.clientHeight + 1")
            shown, shown_fits = h(), fits()
            # Typed: more lines, taller.
            pg.evaluate(f"() => {{ const t = {TA}; t.value += '\\n\\n\\nmore\\nand more'; t.dispatchEvent(new Event('input')); }}")
            typed, typed_fits = h(), fits()
            # A value written by code (a key at a frame) fits too.
            pg.evaluate(f"() => {{ {TA}.value = 'short'; }}")
            pg.evaluate(FRAMES)
            coded = h()
            pg.evaluate(f"() => {{ const t = {TA}; t.value = window.__long; t.dispatchEvent(new Event('input')); }}")
            wide = h()
            # A narrower field wraps into more lines.
            pg.evaluate(f"() => {{ const row = {TA}.parentElement; row.style.width = Math.round(row.clientWidth * 0.75) + 'px'; }}")
            pg.evaluate(FRAMES); pg.evaluate(FRAMES)
            narrow, narrow_fits = h(), fits()
            pg.evaluate(f"() => {{ {TA}.parentElement.style.width = ''; }}")
            pg.evaluate(FRAMES); pg.evaluate(FRAMES)
            # Very long: capped, scrolls.
            pg.evaluate(f"() => {{ const t = {TA}; t.value = 'x\\n'.repeat(400); t.dispatchEvent(new Event('input')); }}")
            capped, capped_scrolls = h(), not fits()
            pg.evaluate(f"() => {{ const t = {TA}; t.value = window.__long; t.dispatchEvent(new Event('input')); }}")
            # A resize by hand (the grip dragged: a press, a new height, a release) wins.
            box = pg.evaluate(f"() => {{ const r = {TA}.getBoundingClientRect(); return [r.right - 4, r.bottom - 4]; }}")
            pg.mouse.move(*box); pg.mouse.down(); pg.mouse.move(box[0], box[1] + 90, steps=5); pg.mouse.up()
            pg.evaluate(FRAMES)
            by_hand = h()
            if abs(by_hand - wide) < 30:   # a browser whose grip Playwright cannot drag: do what the drag does
                pg.evaluate(f"""() => {{ const t = {TA}; t.dispatchEvent(new PointerEvent('pointerdown'));
                    t.style.height = (t.offsetHeight + 90) + 'px'; window.dispatchEvent(new PointerEvent('pointerup')); }}""")
                by_hand = h()
            pg.evaluate(f"() => {{ const t = {TA}; t.value += ' more'; t.dispatchEvent(new Event('input')); }}")
            kept = h()
            # Another node, then this one again: the hand-made height is still there; the short one is small.
            pg.evaluate("async () => { const { app } = await import('/scripts/app.js'); app.canvas.selected_nodes = { 2: window.__nodes[1] }; }")
            pg.wait_for_function("() => window.__panel.currentParamNodeId === '2'")
            pg.evaluate(FRAMES)
            short = h()
            pg.evaluate("async () => { const { app } = await import('/scripts/app.js'); app.canvas.selected_nodes = { 1: window.__nodes[0] }; }")
            pg.wait_for_function("() => window.__panel.currentParamNodeId === '1'")
            pg.evaluate(FRAMES)
            again = h()
            # A double-click on the grip fits it again.
            box = pg.evaluate(f"() => {{ const r = {TA}.getBoundingClientRect(); return [r.right - 4, r.bottom - 4]; }}")
            pg.evaluate(f"([x, y]) => {TA}.dispatchEvent(new MouseEvent('dblclick', {{ clientX: x, clientY: y, bubbles: true }}))", box)
            refit = h()
        finally:
            pg.close()
        self.assertTrue(shown > 60 and shown_fits, shown)
        self.assertTrue(typed > shown and typed_fits, (shown, typed))
        self.assertEqual(coded, 60)
        self.assertTrue(narrow > wide and narrow_fits, (wide, narrow))
        self.assertTrue(capped <= 480 and capped_scrolls, capped)
        self.assertGreater(by_hand, wide + 30)
        self.assertEqual(kept, by_hand)
        self.assertEqual(short, 60)
        self.assertEqual(again, by_hand)
        self.assertLess(abs(refit - wide), 3, (refit, wide))
        self.assertEqual(errors, [])


if __name__ == "__main__":
    unittest.main()
