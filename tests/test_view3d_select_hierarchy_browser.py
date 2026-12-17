"""Select Hierarchy in the 3D space, in a real browser.

Sebastian 2026-12-17 (viewer issue #371): "add a 'select hierarchy' option (should work the same as in
Maya, choosing that option should select everything that is a child of the current object (including
the root object)". js/imageViewer_previzHotkeys.js previzSelectHierarchy; Edit menu, the view's and the
Outliner's right-click menus, the keymap action PrevizSelectHierarchy (no key of its own).

Needs Playwright with an installed browser and node; skipped without them.
Run: python -m unittest tests.test_view3d_select_hierarchy_browser
"""
import unittest

from tests import test_view3d_modeling_browser as base

BUILD = """async (ids) => {
  const P = window.__panel;
  const sc = P.previzScene();
  // box > sphere > a hidden cone; a loose torus beside them.
  const cone = await P.previzAddPrimitive('cone');
  const torus = await P.previzAddPrimitive('torus');
  sc.items.find((i) => i.id === ids.shape).parent = ids.box;
  const c = sc.items.find((i) => i.id === cone.id); c.parent = ids.shape; c.visible = false;
  await P.previzChanged({ reload: true });
  P.previzSelect(ids.box);
  return { cone: cone.id, torus: torus.id };
}"""


class SelectHierarchyTests(base.ModelingTests):
    for _name in [n for n in dir(base.ModelingTests) if n.startswith("test_")]:
        locals()[_name] = None
    del _name

    def test_select_hierarchy_takes_the_root_and_everything_under_it(self):
        pg, ids = self._page()
        try:
            more = pg.evaluate(BUILD, ids)
            # Through the menu bar's Edit menu.
            pg.evaluate("() => window.__panel.previzMenuBarOpen('edit')")
            pg.locator(".previz-menu-item", has_text="Select hierarchy").first.click()
            got = pg.evaluate("() => [window.__panel.previzSelectedIds(), window.__panel._previzSelection]")
            # From the sphere only: the sphere and the cone, not the box above it.
            pg.evaluate(f"() => {{ window.__panel.previzSelect('{ids['shape']}'); window.__panel.previzSelectHierarchy(); }}")
            mid = pg.evaluate("() => window.__panel.previzSelectedIds()")
            # The command is registered with the keymap's actions.
            listed = pg.evaluate("""async () => { const K = await import('/extensions/viewer/imageViewer_keymap.js');
                return K.VIEWER_ACTIONS.some((a) => a.key === 'PrevizSelectHierarchy' && !a.combo); }""")
        finally:
            pg.close()
        self.assertEqual(self.errors, [])
        self.assertEqual(sorted(got[0]), sorted([ids["box"], ids["shape"], more["cone"]]))
        self.assertEqual(got[1], ids["box"], "the root stays the primary")
        self.assertNotIn(more["torus"], got[0])
        self.assertEqual(sorted(mid), sorted([ids["shape"], more["cone"]]))
        self.assertTrue(listed)


if __name__ == "__main__":
    unittest.main()
