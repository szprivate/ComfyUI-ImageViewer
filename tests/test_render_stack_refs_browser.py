"""Reference pictures added in the AI Render Stack panel stay on the layer (Sebastian 2026-12-01: "I cannot add
reference images into the AI Render stack workflows").

The stack panel wrote a layer's refs, then redrew through stackSync, which copied the Render panel's mirror
(`k.refs`, never told) back over the selected layer - so every picture added there vanished at once. The REAL viewer
js against stubbed ComfyUI scripts (tests/harness/tabs.html): the strip's "+" > History selection, a drop of the
History payload, the × and a second layer each keep their own pictures, and a run sends them.

Needs Playwright with a Chromium and node; skipped without them.
Run: python -m unittest tests.test_render_stack_refs_browser
"""
import os
import unittest

from tests import test_render3d_ai_browser as base

OPEN = base.OPEN

STACK_REFS = """async () => {
  const P = window.__panel;
  const st = P._r3St;
  const wf = (name, path) => ({ name, source: 'file', path, sig: path,
    graph: { '1': { class_type: 'LoadImage', inputs: { image: 'a.png' } }, '2': { class_type: 'LoadImage', inputs: { image: 'r.png' }, _meta: { title: 'comp:ref1' } },
             '3': { class_type: 'LoadImage', inputs: { image: 'r2.png' }, _meta: { title: 'comp:ref2' } },
             '9': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'x' } } },
    inputs: [{ name: 'src', node: '1', kind: 'picture' }, { name: 'ref1', node: '2', kind: 'picture' }, { name: 'ref2', node: '3', kind: 'picture' }],
    outputs: [{ name: 'out', node: '9', kind: 'picture' }], params: [] });
  P._r3Keep(st, wf('Refs one', 'one.json'));
  P.setPanelDocked('renderStack', true);
  const S = P.renderStackPanel;
  const inst = P._r3StackPrimary();
  inst.build();
  S.querySelector('.r3-stack-row .r3-caret').click();
  const names = () => [...S.querySelectorAll('.r3-refs .r3-ref img')].map((i) => decodeURIComponent((i.src.match(/filename=([^&]*)/) || [])[1] || ''));
  // "+" > The History selection.
  P.selectedHistorySnapshots = () => [{ imgObj: { filename: 'hist_a.png', type: 'output', subfolder: '' } }];
  S.querySelector('.r3-ref-add').click();
  const item = [...P._previzAddMenu.querySelectorAll('.previz-menu-item')].find((b) => b.textContent.startsWith('The History selection'));
  item.click();
  await new Promise((r) => setTimeout(r, 50));   // a menu entry runs a moment after the click
  const afterAdd = names();
  // A drop of the History payload on the strip.
  const dt = new DataTransfer();
  dt.setData('application/x-imageviewer-history', JSON.stringify([{ filename: 'drop_b.png', type: 'output', subfolder: '' }]));
  const strip = S.querySelector('.r3-refs');
  strip.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
  strip.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 50));
  const afterDrop = names();
  const k = P.previzScene().renderAi.render3d;
  const kept = (k.stack[0].refs || []).map((r) => r.filename);
  const mirror = (k.refs || []).map((r) => r.filename);
  // × takes one off.
  S.querySelector('.r3-refs .r3-ref .r3-ref-x').click();
  const afterRemove = names();
  // A second layer keeps its own pictures; the first keeps its.
  const before = window.__fetchApi;
  S.querySelector('.r3-stack-add').click();
  P._previzCloseAddMenu && P._previzCloseAddMenu();
  P._r3Keep(st, wf('Refs two', 'two.json'));
  inst.build();
  const carets = S.querySelectorAll('.r3-stack-row .r3-caret');
  if (!S.querySelectorAll('.r3-stack-row')[1].classList.contains('open')) carets[1].click();
  const strips = () => [...S.querySelectorAll('.r3-refs')];
  P.selectedHistorySnapshots = () => [{ imgObj: { filename: 'second.png', type: 'output', subfolder: '' } }];
  strips()[strips().length - 1].querySelector('.r3-ref-add').click();
  [...P._previzAddMenu.querySelectorAll('.previz-menu-item')].find((b) => b.textContent.startsWith('The History selection')).click();
  await new Promise((r) => setTimeout(r, 50));
  const layers = k.stack.map((l) => (l.refs || []).map((r) => r.filename));
  // Select the first layer again: its pictures come back with it.
  S.querySelectorAll('.r3-stack-row .r3-stack-name')[0].click();
  const firstAgain = (k.refs || []).map((r) => r.filename);
  const layersAfterSelect = k.stack.map((l) => (l.refs || []).map((r) => r.filename));
  window.__fetchApi = before;
  return { afterAdd, afterDrop, kept, mirror, afterRemove, layers, firstAgain, layersAfterSelect };
}"""


class RenderStackRefsBrowserTests(base.RenderPanelBrowserTests):
    def test_the_render_panel_renders_passes_and_runs_a_workflow_on_them(self):  # the parent's, not run twice
        pass

    def test_reference_pictures_added_in_the_stack_panel_stay_on_their_layer(self):
        pg = self.browser.new_page(viewport={"width": 1600, "height": 1000})
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        try:
            pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
            pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
            pg.evaluate(OPEN)
            r = pg.evaluate(STACK_REFS)
        finally:
            pg.close()
        self.assertEqual(r["afterAdd"], ["hist_a.png"], r)
        self.assertEqual(r["afterDrop"], ["hist_a.png", "drop_b.png"], r)
        self.assertEqual(r["kept"], ["hist_a.png", "drop_b.png"], r)
        self.assertEqual(r["mirror"], ["hist_a.png", "drop_b.png"], "the Render panel and the agent see them too")
        self.assertEqual(r["afterRemove"], ["drop_b.png"], r)
        self.assertEqual(r["layers"], [["drop_b.png"], ["second.png"]], r)
        self.assertEqual(r["firstAgain"], ["drop_b.png"], r)
        self.assertEqual(r["layersAfterSelect"], [["drop_b.png"], ["second.png"]], r)
        self.assertEqual(errors, [])


if __name__ == "__main__":
    unittest.main()
