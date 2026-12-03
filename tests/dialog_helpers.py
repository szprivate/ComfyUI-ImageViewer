"""Driving the shared file dialogs (js/imageViewer_fileBrowse.js, js/imageViewer_exportUI.js) from a
Playwright test: every Open, Save as and Export dialog has the same folder browser, so one way to
reach a folder in it serves all the tests."""
import os

# The last dialog of a kind over the viewer: "saveas-dlg", "pick-dlg", "export-dlg".
DLG = "[...__panel.container.querySelectorAll(':scope > .rd-shade.{cls}')].pop()"


def dialog(cls):
    return DLG.format(cls=cls)


def browse_to(pg, cls, folder, timeout=8000):
    """Show `folder` in the dialog's browser, making it (with the dialog's New folder) when it is not there."""
    d = dialog(cls)
    pg.wait_for_function(f"() => {{ const d = {d}; return d && d.querySelector('.pick-path').value; }}", timeout=timeout)
    if not os.path.isdir(folder):
        parent, name = os.path.split(folder.rstrip("/\\"))
        browse_to(pg, cls, parent, timeout)
        pg.evaluate(f"() => {d}.querySelector('.pick-newdir').click()")
        pg.evaluate(f"""(n) => {{ const i = {d}.querySelector('.pick-newdir-name'); i.value = n;
            i.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Enter', bubbles: true }})); }}""", name)
    else:
        pg.evaluate(f"""(f) => {{ const p = {d}.querySelector('.pick-path'); p.value = f;
            p.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Enter', bubbles: true }})); }}""", folder)
    want = os.path.abspath(folder)
    try:
        pg.wait_for_function(f"(f) => {d}.querySelector('.pick-path').value === f", arg=want, timeout=timeout)
    except Exception:
        said = pg.evaluate(f"() => {{ const d = {d}; return d && [d.querySelector('.pick-path').value, d.querySelector('.rd-message').textContent]; }}")
        raise AssertionError(f"the dialog did not show {want}: {said}")


def save_as(pg, folder, name, cls="saveas-dlg"):
    """In the open Save as dialog: go to `folder`, type `name`, press Save."""
    browse_to(pg, cls, folder)
    d = dialog(cls)
    pg.evaluate(f"(n) => {{ const d = {d}; d.querySelector('.saveas-name').value = n; d.querySelector('.saveas-go').click(); }}", name)
