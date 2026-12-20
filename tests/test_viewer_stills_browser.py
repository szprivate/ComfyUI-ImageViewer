"""Step a real dropped MP4 and send its current frame to the graph."""
import os
import shutil
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_view3d_duplicate_group_browser as base

FFMPEG = os.environ.get("FFMPEG") or shutil.which("ffmpeg")


@unittest.skipUnless(base.sync_playwright and shutil.which("node") and FFMPEG, "needs Playwright, node and ffmpeg")
class ViewerStillTests(unittest.TestCase):
    setUpClass = classmethod(base.DuplicateGroupTests.setUpClass.__func__)
    tearDownClass = classmethod(base.DuplicateGroupTests.tearDownClass.__func__)

    def test_chromium(self):
        self.check_clip(self.browser)

    def test_webkit(self):
        if not os.path.exists(self.pw.webkit.executable_path):
            self.skipTest("WebKit not installed")
        browser = self.pw.webkit.launch()
        try:
            self.check_clip(browser)
        finally:
            browser.close()

    def check_clip(self, browser):
        # Twelve distinct grey levels at half the viewer's default rate.
        subprocess.run([FFMPEG, "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
                        "-s", "32x32", "-r", "12", "-i", "-", "-pix_fmt", "yuv420p", "-c:v", "libx264",
                        os.path.join(self.tmp, "steps.mp4")],
                       input=b"".join(bytes([20 * i]) * (32 * 32 * 3) for i in range(12)), check=True)
        pg = browser.new_page(viewport={"width": 1600, "height": 1000})
        pg.set_default_timeout(6000)
        try:
            pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
            pg.wait_for_function("() => window.__panel?.container")
            pg.evaluate("""async () => {
                const p = window.__panel;
                p.setViewerToggleState(true);
                const blob = await (await fetch('/media/steps.mp4')).blob();
                await p._addDroppedFiles([new File([blob], 'steps.mp4', {type:'video/mp4'})]);
                p.setFrame(1);
                p.step(1);
            }""")
            # WebKit applies a different display gamma. Check both the expected
            # brightness and a change from the previous decoded picture.
            for frame in [2, 3, 4, 8, 7]:
                pg.wait_for_function("""f => {
                    const p = window.__panel, v = p.videoBase;
                    if (v.readyState < 2 || v.seeking || p.currentFrame !== f) return false;
                    const ctx = document.createElement('canvas').getContext('2d');
                    ctx.drawImage(v, 0, 0);
                    const grey = ctx.getImageData(5, 5, 1, 1).data[0];
                    if (Math.abs(grey - 20*f) >= 17 || grey === window.lastGrey) return false;
                    window.lastGrey = grey;
                    return true;
                }""", arg=frame)
                pg.evaluate("""f => {
                    const p = window.__panel;
                    if (f === 4) for (let i=0; i<4; i++) p.step(1);
                    else if (f !== 7) p.step(f === 8 ? -1 : 1);
                }""", frame)
            # The menu/drag payload must keep its own frame even if the player
            # has advanced by the time the graph asks for the PNG.
            grey = pg.evaluate("""async () => {
                const p = window.__panel, item = p._currentFrameDragItem();
                const img = new Image();
                img.src = await p._localFramePng(item, 2);
                await img.decode();
                const ctx = document.createElement('canvas').getContext('2d');
                ctx.drawImage(img, 0, 0);
                return ctx.getImageData(5, 5, 1, 1).data[0];
            }""")
            self.assertAlmostEqual(grey, 40, delta=17)
            x, y = pg.evaluate("""() => {
                const p = window.__panel;
                const c = document.body.appendChild(document.createElement('canvas'));
                c.style.cssText = 'position:fixed;left:0;top:0;width:100px;height:100px;z-index:2147483647';
                p._graphCanvasEl = () => c;
                window.sent = [];
                const original = window.__fetchApi;
                window.__fetchApi = (path, opts) => {
                    if (path !== '/imageviewer/extract_frame') return original(path, opts);
                    const body = JSON.parse(opts.body);
                    if (!body.dataurl.startsWith('data:image/png')) throw Error('missing PNG');
                    return {json: async () => ({path:'/frame.png',filename:String(body.frame)})};
                };
                p._createLoaderForPayload = (item, e) => sent.push([Number(item.filename), e?.clientX ?? null]);
                const r = p.shadowRoot.getElementById('timeline-container').getBoundingClientRect();
                return [r.left+r.width/2, r.top+r.height/2];
            }""")
            pg.mouse.click(x, y, button="right")
            pg.locator(".previz-menu-item").filter(has_text="Add current frame").click()
            pg.wait_for_function("() => sent.length === 1")
            self.assertEqual(pg.evaluate("sent"), [[7, None]])
            pg.mouse.move(x, y)
            pg.keyboard.down("Shift")
            pg.mouse.down()
            pg.mouse.move(50, 50, steps=12)
            pg.mouse.move(45, 50)
            pg.mouse.up()
            pg.keyboard.up("Shift")
            pg.wait_for_function("() => sent.length === 2")
            self.assertEqual(pg.evaluate("sent"), [[7, None], [7, 45]])
        finally:
            pg.close()
