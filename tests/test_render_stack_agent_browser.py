"""The agent changes the AI Render Stack's layers (Sebastian 2026-12-01: "the agent cannot change the values in the
parameters of the AI render workflow stack - I tried with the prompt").

render_panel_set wrote the prompt and settings into the Render panel's mirror only (`k.prompt` / `k.values`); the
stack's layer kept its own, the stack panel showed the old prompt and its next redraw / edit put it back. Now the
call picks a layer (`layer`: from 1, or the workflow's name; the selected one by default) and writes into it, and
render_panel_info lists the stack. The REAL viewer js against stubbed ComfyUI (tests/harness/tabs.html).

Needs Playwright with a Chromium and node; skipped without them.
Run: python -m unittest tests.test_render_stack_agent_browser
"""
import unittest

from tests import test_render3d_ai_browser as base

OPEN = base.OPEN

AGENT_STACK = """async () => {
  const P = window.__panel;
  const st = P._r3St;
  const wf = (name, path) => ({ name, source: 'file', path, sig: path,
    graph: { '1': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
             '4': { class_type: 'CLIPTextEncode', inputs: { text: 'default words' }, _meta: { title: 'comp:prompt' } },
             '5': { class_type: 'KSampler', inputs: { steps: 8 }, _meta: { title: 'comp:sampler' } },
             '9': { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'x' } } },
    inputs: [{ name: 'src', node: '1', kind: 'picture' }], outputs: [{ name: 'out', node: '9', kind: 'picture' }],
    params: [{ id: 'wf_prompt', name: 'prompt', node: '4', input: 'text', kind: 'prompt', def: 'default words' },
             { id: 'wf_steps', name: 'steps', node: '5', input: 'steps', kind: 'int', def: 8 }] });
  P._r3Keep(st, wf('First', 'one.json'));
  P.setPanelDocked('renderStack', true);
  const S = P.renderStackPanel;
  const inst = P._r3StackPrimary();
  inst.build();
  const k = P.previzScene().renderAi.render3d;
  // A second layer, then back on the first in the stack panel.
  S.querySelector('.r3-stack-add').click();
  P._previzCloseAddMenu && P._previzCloseAddMenu();
  P._r3Keep(st, wf('Second', 'two.json'));
  inst.build();
  S.querySelectorAll('.r3-stack-row .r3-stack-name')[0].click();
  // The agent: the selected layer's prompt and a setting.
  await P.previzSceneAgent('render_panel_set', { prompt: 'a red car at dusk', values: { steps: 20 } });
  P._r3Refresh();
  const open0 = S.querySelectorAll('.r3-stack-row')[0];
  if (!open0.classList.contains('open')) open0.querySelector('.r3-caret').click();
  const shown = (S.querySelector('.r3-prompt-in') || {}).value;
  const first = { prompt: k.stack[0].prompt, steps: k.stack[0].values.wf_steps };
  // A layer by number, and by the workflow's name.
  await P.previzSceneAgent('render_panel_set', { layer: 2, prompt: 'second words' });
  await P.previzSceneAgent('render_panel_set', { layer: 'First', values: { wf_steps: 30 } });
  const info = await P.previzSceneAgent('render_panel_info', {});
  let bad = '';
  try { await P.previzSceneAgent('render_panel_set', { layer: 5, prompt: 'x' }); } catch (e) { bad = String(e.message || e); }
  // A run sends what the layers hold.
  const sent = k.stack.map((l) => ({ prompt: l.prompt, steps: (l.values || {}).wf_steps }));
  return { shown, first, sent, info: info.stack, selected: info.selected_layer, bad };
}"""


class RenderStackAgentBrowserTests(base.RenderPanelBrowserTests):
    def test_the_render_panel_renders_passes_and_runs_a_workflow_on_them(self):  # the parent's, not run twice
        pass

    def test_the_agent_sets_a_stack_layers_prompt_and_settings(self):
        pg = self.browser.new_page(viewport={"width": 1600, "height": 1000})
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        try:
            pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
            pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
            pg.evaluate(OPEN)
            r = pg.evaluate(AGENT_STACK)
        finally:
            pg.close()
        self.assertEqual(r["first"], {"prompt": "a red car at dusk", "steps": 20}, r)
        self.assertEqual(r["shown"], "a red car at dusk", "the stack panel shows the agent's prompt")
        self.assertEqual(r["sent"], [{"prompt": "a red car at dusk", "steps": 30}, {"prompt": "second words", "steps": None}], r)
        self.assertEqual([(l["layer"], l["workflow"], l["prompt"]) for l in r["info"]],
                         [(1, "First", "a red car at dusk"), (2, "Second", "second words")], r)
        self.assertEqual(r["selected"], 1, r)
        self.assertIn("no layer 5", r["bad"])
        self.assertEqual(errors, [])


if __name__ == "__main__":
    unittest.main()
