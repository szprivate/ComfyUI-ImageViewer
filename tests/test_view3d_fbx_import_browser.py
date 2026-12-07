"""An FBX character into the 3D space, in a real browser (Sebastian 2026-12-06: "the fbx importer imports
an empty scene on Mac - tried with a character export from Mixamo").

Two causes, both shown by real Mixamo exports and stood in for here by a small ASCII FBX written in the test
(a box 180 units tall in a file whose unit is centimetres, as Mixamo's are, with an embedded picture):

- every scene holds its four default view cameras since 2026-11-22, so `items.length === 0` never held and
  the first model was not framed any more; and a model DROPPED into the space (File Browser, History) was not
  scaled from centimetres to metres, as File > Import Model's is. The character came in 100x too big with the
  camera standing inside its feet: an empty view.
- an FBX's embedded textures are decoded after the model is in the scene, and the view draws only when asked:
  the character stayed black until the view was moved.

The REAL viewer js against stubbed ComfyUI (tests/harness/tabs.html).
Needs Playwright with a browser and node; skipped without them.
Run: python -m unittest tests.test_view3d_fbx_import_browser
"""
import base64
import os
import shutil
import socket
import struct
import subprocess
import tempfile
import time
import unittest
import urllib.request
import zlib

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    sync_playwright = None

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def _png(w, h, rgb):
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def ascii_fbx(unit=1.0, height=180.0, width=50.0):
    """A box `height` tall standing on y = 0, its picture embedded, in an ASCII FBX whose unit is `unit` cm."""
    w, h = width / 2, height
    v = [(-w, 0, -w), (w, 0, -w), (w, h, -w), (-w, h, -w), (-w, 0, w), (w, 0, w), (w, h, w), (-w, h, w)]
    idx = []
    for q in [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (3, 7, 6, 2), (0, 4, 7, 3), (1, 2, 6, 5)]:
        idx += [q[0], q[1], q[2], -q[3] - 1]
    verts = ",".join(f"{c:g}" for p in v for c in p)
    picture = base64.b64encode(_png(64, 64, (40, 200, 60))).decode()
    return f'''; FBX 7.4.0 project file
FBXHeaderExtension:  {{
\tFBXHeaderVersion: 1003
\tFBXVersion: 7400
}}
GlobalSettings:  {{
\tVersion: 1000
\tProperties70:  {{
\t\tP: "UpAxis", "int", "Integer", "",1
\t\tP: "UpAxisSign", "int", "Integer", "",1
\t\tP: "FrontAxis", "int", "Integer", "",2
\t\tP: "FrontAxisSign", "int", "Integer", "",1
\t\tP: "CoordAxis", "int", "Integer", "",0
\t\tP: "CoordAxisSign", "int", "Integer", "",1
\t\tP: "UnitScaleFactor", "double", "Number", "",{unit:g}
\t}}
}}
Objects:  {{
\tGeometry: 1001, "Geometry::Box", "Mesh" {{
\t\tVertices: *{len(v) * 3} {{
\t\t\ta: {verts}
\t\t}}
\t\tPolygonVertexIndex: *{len(idx)} {{
\t\t\ta: {",".join(map(str, idx))}
\t\t}}
\t\tGeometryVersion: 124
\t}}
\tModel: 1002, "Model::Box", "Mesh" {{
\t\tVersion: 232
\t\tProperties70:  {{
\t\t}}
\t}}
\tMaterial: 1003, "Material::Skin", "" {{
\t\tVersion: 102
\t\tShadingModel: "phong"
\t\tProperties70:  {{
\t\t}}
\t}}
\tVideo: 1004, "Video::skin", "Clip" {{
\t\tType: "Clip"
\t\tRelativeFilename: "skin.png"
\t\tContent: "{picture}"
\t}}
\tTexture: 1005, "Texture::skin", "" {{
\t\tType: "TextureVideoClip"
\t\tFileName: "skin.png"
\t\tRelativeFilename: "skin.png"
\t}}
}}
Connections:  {{
\tC: "OO",1002,0
\tC: "OO",1001,1002
\tC: "OO",1003,1002
\tC: "OO",1004,1005
\tC: "OP",1005,1003, "DiffuseColor"
}}
'''


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


ADD = """async ([how, name]) => {
  const P = window.__panel;
  const { app } = await import('/scripts/app.js');
  app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
  P.setViewerToggleState(true);
  await P.spaceOpen('3d');
  const item = { path: '/x/' + name, url: '/media/' + name, filename: name, name, kind: 'model' };
  if (how === 'drop') await P.previzAddDropped([{ url: item.url, filename: name, name, kind: 'model' }]);
  else await P.previzAddModels([item]);
  const view = P._modelView();
  await view.whenLoaded(20000);
  return P.previzScene().items.filter((it) => it.kind === 'model').map((it) => it.id).pop();
}"""

# Where the model stands against the camera looking at it: its box's middle in the view, the camera outside it.
SEEN = """(id) => {
  const P = window.__panel, view = P._modelView(), { THREE } = view.libs;
  const entry = view._entries.get(id), item = entry.item;
  const box = new THREE.Box3().setFromObject(entry.object);
  const cam = view.activeCameraObject();
  cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const mid = box.getCenter(new THREE.Vector3()).project(cam);
  return { scale: item.scale, height: box.max.y - box.min.y, inView: Math.abs(mid.x) < 1 && Math.abs(mid.y) < 1 && mid.z < 1,
           cameraInside: box.containsPoint(cam.position) };
}"""

# Whether the picture the material holds was ever handed to WebGL - it is only once a frame is drawn with it.
DRAWN = """async (id) => {
  const view = window.__panel._modelView();
  let map = null;
  view._entries.get(id).object.traverse((c) => { if (c.isMesh && c.material && c.material.map) map = c.material.map; });
  const t0 = Date.now();
  while (!(map && map.version > 0) && Date.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 500));
  return { loaded: !!(map && map.version > 0), drawn: !!map && view.renderer.properties.get(map).__version === map.version };
}"""


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class FbxImportBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        with open(os.path.join(cls.tmp, "character.fbx"), "w") as fh:
            fh.write(ascii_fbx())
        cls.port = _free_port()
        env = dict(os.environ, PORT=str(cls.port), HARNESS_MEDIA_DIR=cls.tmp)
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
        if getattr(cls, "server", None):
            cls.server.kill()
            cls.server.wait()
        shutil.rmtree(getattr(cls, "tmp", ""), ignore_errors=True)

    def page(self):
        pg = self.browser.new_page(viewport={"width": 1400, "height": 900})
        self.errors = []
        pg.on("pageerror", lambda e: self.errors.append(str(e)))
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
        return pg

    def test_a_character_in_centimetres_comes_in_in_metres_and_in_view(self):
        for how in ("import", "drop"):
            with self.subTest(how=how):
                pg = self.page()
                try:
                    item_id = pg.evaluate(ADD, [how, "character.fbx"])
                    pg.wait_for_timeout(300)
                    seen = pg.evaluate(SEEN, item_id)
                finally:
                    pg.close()
                self.assertEqual(seen["scale"], [0.01, 0.01, 0.01], seen)
                self.assertAlmostEqual(seen["height"], 1.8, places=3)
                self.assertTrue(seen["inView"], seen)
                self.assertFalse(seen["cameraInside"], seen)
                self.assertEqual(self.errors, [])

    def test_the_view_draws_again_when_the_embedded_textures_arrive(self):
        pg = self.page()
        try:
            item_id = pg.evaluate(ADD, ["import", "character.fbx"])
            drawn = pg.evaluate(DRAWN, item_id)
        finally:
            pg.close()
        self.assertTrue(drawn["loaded"], drawn)
        self.assertTrue(drawn["drawn"], drawn)

    def test_file_import_model_asks_for_the_picked_file_where_any_allowed_folder_is_served(self):
        # Sebastian 2026-12-07: File > Import Model of a Mixamo FBX on the Mac drew
        # nothing and the Outliner showed "!", while a File Browser drop worked. The
        # picked path went to raw_view (temp and output only) and answered 403.
        pg = self.page()
        try:
            asked = pg.evaluate("""async () => {
              const P = window.__panel;
              const { app } = await import('/scripts/app.js');
              app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
              P.setViewerToggleState(true);
              await P.spaceOpen('3d');
              P._selectedBrowserFiles = () => [{ path: '/Users/me/Downloads/char.fbx', name: 'char.fbx', kind: 'model' }];
              const urls = [];
              const view = P._modelView(), was = view.hooks.srcUrl;
              view.hooks.srcUrl = (src) => { const u = was(src); urls.push(u); return u; };
              await P.previzImportModel();
              const item = P.previzScene().items.filter((it) => it.kind === 'model').pop();
              return { external: item.src.external, urls };
            }""")
        finally:
            pg.close()
        self.assertTrue(asked["external"], asked)
        self.assertTrue(any("/imageviewer/view_file?" in u for u in asked["urls"]), asked)
        self.assertFalse(any("/imageviewer/raw_view?" in u for u in asked["urls"]), asked)


if __name__ == "__main__":
    unittest.main()
