"""The Dataset tab's picture sets in a browser (tests/harness_lora): New picture set…, Add pictures…, the scene
layout (no captions / review), Train Gaussian splat…. Run: python -m unittest tests.test_dataset_picture_set_browser"""
import os
import subprocess
import sys
import time
import unittest
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = 8791

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    sync_playwright = None


@unittest.skipIf(sync_playwright is None, "playwright not installed")
class PictureSetBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = subprocess.Popen([sys.executable, os.path.join(HERE, "harness_lora", "server.py"), str(PORT)],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(50):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{PORT}/page.html", timeout=1)
                break
            except OSError:
                time.sleep(0.1)
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch()

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.srv.kill()
        cls.srv.wait()

    def test_new_picture_set_add_pictures_and_train(self):
        page = self.browser.new_page(viewport={"width": 1100, "height": 720})
        page.goto(f"http://127.0.0.1:{PORT}/page.html")
        page.wait_for_function("window.__ready && window.ed.name === 'demo_cat'")
        self.assertFalse(page.is_visible("text=Train Gaussian splat…"))          # a LoRA dataset: no splat button
        page.click("text=New picture set…")
        page.fill(".lr-newrow input", "my hall")
        page.click(".lr-newrow >> text=Create")
        page.wait_for_function("window.ed.name === 'my_hall'")
        self.assertTrue(page.is_visible("text=No pictures yet"))
        self.assertFalse(page.is_visible("text=Approve & train"))
        self.assertFalse(page.is_visible("input[placeholder='trigger word']"))
        self.assertTrue(page.is_disabled("text=Train Gaussian splat…"))           # fewer than 8 pictures
        page.click("text=Add pictures…")
        page.wait_for_function("window.ed.manifest && window.ed.manifest.items.length === 10")
        self.assertEqual(page.locator(".lr-card").count(), 10)
        self.assertEqual(page.locator(".lr-card textarea:visible").count(), 0)     # no captions in a picture set
        self.assertIn("10 of 10 pictures included", page.inner_text(".lr-sum"))
        if os.environ.get("SHOT_DIR"):
            page.screenshot(path=os.path.join(os.environ["SHOT_DIR"], "dataset-picture-set.png"))
        page.click("text=Train Gaussian splat…")
        page.wait_for_function("window.__splat === 'my_hall'")
        page.close()


if __name__ == "__main__":
    unittest.main()
