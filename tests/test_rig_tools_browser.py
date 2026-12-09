"""The Rig menu's tools in a real browser: FBX / Alembic export, auto-rig, AI motion, feet.

The REAL viewer js against stubbed ComfyUI (tests/harness/tabs.html). The server's rig routes are answered
in the test itself, with the real writers: an export posts what the page collected to src/rig_export.py
(the Alembic is read back with src/abc_io.py, the FBX is loaded with three.js's FBXLoader), auto-rigging
hands back the skinned fixture as UniRig would, and a motion comes back as the motion model would send it
(scripts/rig/kimodo_run.py's answer), so the retargeting and the bake onto the controls run for real.

Needs Playwright with a browser and node; skipped without them.
Run: python -m unittest tests.test_rig_tools_browser
"""
import email.parser
import email.policy
import json
import math
import re
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    sync_playwright = None

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "tests"))
sys.path.insert(0, os.path.join(ROOT, "src"))
import rig_fixture  # noqa: E402

OPEN = """async ([name, title]) => {
  const P = window.__panel;
  const { app } = await import('/scripts/app.js');
  app.graph.nodes = app.graph.nodes || []; app.graph.links = app.graph.links || {};
  P.setViewerToggleState(true);
  await P.spaceOpen('3d');
  const S = await import('/extensions/viewer/imageViewer_scene3d.js');
  const scene = P.previzScene();
  scene.items = scene.items.filter((it) => it.kind !== 'model' && it.kind !== 'control' && !(it.rig));
  const item = S.makeModelItem({ url: '/media/' + name, filename: name }, title);
  scene.items.push(item);
  scene.fps = 24; scene.length = 49; scene.lengthSet = true;
  P._previzSelection = item.id;
  await P.previzChanged({ reload: true });
  await P._modelView().whenLoaded(20000);
  window.__hero = item.id;
  return item.id;
}"""

HELP = """() => {
  window.__boneAt = (name, f) => {
    const view = window.__panel._modelView();
    const [p] = view.rigPosesAt(window.__hero, [f]);
    const m = p.pose.get('mixamorig' + name);
    return [m[12], m[13], m[14]].map((v) => Math.round(v * 1000) / 1000);
  };
}"""

# The motion model's 77 joints, as kimodo_run.py names them (SOMA).
SOMA = ["Hips", "Spine1", "Spine2", "Chest", "Neck1", "Neck2", "Head", "HeadEnd", "Jaw", "LeftEye", "RightEye",
        "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand"] + \
       [f"LeftHand{f}{i}" for f in ("Thumb",) for i in ("1", "2", "3", "End")] + \
       [f"LeftHand{f}{i}" for f in ("Index", "Middle", "Ring", "Pinky") for i in ("1", "2", "3", "4", "End")] + \
       ["RightShoulder", "RightArm", "RightForeArm", "RightHand"] + \
       [f"RightHand{f}{i}" for f in ("Thumb",) for i in ("1", "2", "3", "End")] + \
       [f"RightHand{f}{i}" for f in ("Index", "Middle", "Ring", "Pinky") for i in ("1", "2", "3", "4", "End")] + \
       ["LeftLeg", "LeftShin", "LeftFoot", "LeftToeBase", "LeftToeEnd",
        "RightLeg", "RightShin", "RightFoot", "RightToeBase", "RightToeEnd"]


def _qz(deg):
    a = math.radians(deg) / 2
    return [0.0, 0.0, math.sin(a), math.cos(a)]


def fake_motion(frames):
    """What the model would answer: the hips walking 1 m forward (+Z), the left arm rising to 60° over the motion."""
    rot, root, contacts = [], [], []
    for t in range(frames):
        u = t / max(1, frames - 1)
        q = [[0.0, 0.0, 0.0, 1.0] for _ in SOMA]
        for n in ("LeftArm", "LeftForeArm", "LeftHand"):
            q[SOMA.index(n)] = _qz(60 * u)
        rot.append(q)
        root.append([0.0, 1.0052, 1.0 * u])
        contacts.append([0, 0, 0, 0])
    return {"fps": 30.0, "joints": SOMA, "parents": [], "rest": [], "samples": [{"rot": rot, "root": root, "contacts": contacts}]}


# MediaPipe's landmarks of a person in the model's T-pose (y down, z away), walking across the picture.
_TPOSE = {11: (0.165, 0.429, -0.013), 12: (-0.164, 0.429, -0.012), 13: (0.453, 0.429, -0.013), 14: (-0.452, 0.429, -0.012),
          15: (0.724, 0.429, -0.013), 16: (-0.723, 0.429, -0.012), 17: (0.82, 0.429, -0.02), 18: (-0.82, 0.429, -0.02),
          19: (0.82, 0.429, 0.0), 20: (-0.82, 0.429, 0.0), 23: (0.1, -0.084, 0.026), 24: (-0.1, -0.083, 0.026),
          25: (0.1, -0.517, 0.018), 26: (-0.1, -0.517, 0.018), 27: (0.1, -0.938, -0.017), 28: (-0.1, -0.938, -0.017),
          29: (0.1, -0.98, -0.07), 30: (-0.1, -0.98, -0.07), 31: (0.1, -0.989, 0.115), 32: (-0.1, -0.989, 0.116),
          7: (0.07, 0.63, 0.01), 8: (-0.07, 0.63, 0.01), 0: (0.0, 0.6, 0.11)}


def fake_track(frames=25):
    out = []
    for i in range(frames):
        world, image = [], []
        for j in range(33):
            x, y, z = _TPOSE.get(j, (0.0, 0.0, 0.0))
            v = 0.95 if j in _TPOSE else 0.0
            world.append([x, -y, -z, v])
            image.append([0.5 + 0.1 * x + 0.01 * i, 0.5 - 0.1 * y, 0.0, v])
        out.append({"i": i, "t": i / 25, "world": world, "image": image})
    return {"fps": 25.0, "width": 1280, "height": 720, "frames": out}


def fake_sitter():
    """One picture: a person sitting on a chair (thighs forward, shins down), the arms hanging, facing the camera."""
    pts = {k: list(v) for k, v in _TPOSE.items()}             # canonical: y up, +z towards the camera
    for sh, el, wr, ix, pk in ((11, 13, 15, 19, 17), (12, 14, 16, 20, 18)):
        x, y, z = pts[sh]
        pts[el], pts[wr] = [x, y - 0.29, z], [x, y - 0.56, z]
        pts[ix], pts[pk] = [x, y - 0.66, z + 0.02], [x, y - 0.66, z - 0.02]
    for hp, kn, an, he, to in ((23, 25, 27, 29, 31), (24, 26, 28, 30, 32)):
        x, y, z = pts[hp]
        pts[kn] = [x, y, z + 0.43]
        pts[an] = [x, y - 0.42, z + 0.43]
        pts[he] = [x, y - 0.47, z + 0.38]
        pts[to] = [x, y - 0.47, z + 0.55]
    world = [[pts[j][0], -pts[j][1], -pts[j][2], 0.95] if j in pts else [0.0, 0.0, 0.0, 0.0] for j in range(33)]
    return {"fps": 0, "width": 640, "height": 480, "picture": True,
            "frames": [{"i": 0, "t": 0, "world": world, "image": None}]}


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _multipart(request):
    head = f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode()
    msg = email.parser.BytesParser(policy=email.policy.HTTP).parsebytes(head + request.post_data_buffer)
    meta, blobs = None, {}
    for part in msg.iter_parts():
        name = part.get_param("name", header="content-disposition")
        data = part.get_payload(decode=True)
        if name == "meta":
            meta = json.loads(data.decode())
        else:
            blobs[name] = data
    return meta, blobs


@unittest.skipIf(sync_playwright is None or shutil.which("node") is None, "needs playwright and node")
class RigToolsBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        with open(os.path.join(cls.tmp, "hero.glb"), "wb") as fh:
            fh.write(rig_fixture.build(prefix="mixamorig:"))
        with open(os.path.join(cls.tmp, "statue.glb"), "wb") as fh:
            fh.write(rig_fixture.build(prefix="mixamorig:", skinned=False))
        shutil.copyfile(os.path.join(cls.tmp, "hero.glb"), os.path.join(cls.tmp, "statue_rig.glb"))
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
        pg = self.browser.new_page(viewport={"width": 1600, "height": 1000})
        self.errors = []
        pg.on("pageerror", lambda e: self.errors.append(str(e)))
        self.requests = []
        tmp = self.tmp

        def export(route, request):
            import rig_export
            meta, blobs = _multipart(request)
            data = rig_export.parse_payload(meta, blobs)
            out = os.path.join(tmp, f"out.{meta['format']}")
            (rig_export.write_fbx if meta["format"] == "fbx" else rig_export.write_abc)(out, data)
            if os.environ.get("RIG_DEBUG"):
                import pickle
                with open(os.environ["RIG_DEBUG"] + "." + meta["format"], "wb") as fh:
                    pickle.dump(data, fh)
            self.requests.append(("export", meta))
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"ok": True, "path": out, "relative": "characters/" + os.path.basename(out)}))

        state = {}

        def tools(route, request):
            ready = getattr(self, "installed", True)
            route.fulfill(status=200, content_type="application/json", body=json.dumps({
                "unirig": {"ready": ready, "why": "" if ready else "UniRig is not set up"},
                "skintokens": ({"ready": False, "unsupported": True, "why": "SkinTokens needs an NVIDIA GPU, which a Mac does not have: use UniRig"}
                               if getattr(self, "skin_mac", False) else
                               {"ready": ready and getattr(self, "skin_ready", False), "why": "SkinTokens is not set up"}),
                "kimodo": {"ready": ready, "why": "" if ready else "Kimodo is not set up", "model": "Kimodo-SOMA-RP-v1.2"},
                "posetrack": {"ready": ready, "why": "" if ready else "Motion from video is not set up"},
                "install": {"root": "D:/AI/rigtools", "hf_token": False, "running": None,
                            "python": "C:/Comfy/python.exe", "script": "C:/Comfy/custom_nodes/viewer/scripts/rig/install_rig_tools.py",
                            "windows": True}}))

        def install(route, request):
            self.requests.append(("install", json.loads(request.post_data or "{}")))
            self.installed = True                     # the job below says done; the tools are ready then
            state["result"] = {}
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"job": "inst1", "state": "running", "log": [], "log_id": "inst1",
                                           "command": "python -u install_rig_tools.py --root D:/AI/rigtools"}))

        def install_log(route, request):
            route.fulfill(status=200, content_type="application/json", body=json.dumps(
                {"id": "inst1", "title": "Installing the rig tools", "kind": "install", "state": "done",
                 "lines": ["$ pip install torch", "-- done --"], "next": 2, "dropped": 0, "can_stop": False}))

        def start(kind):
            def handler(route, request):
                body = json.loads(request.post_data or "{}")
                self.requests.append((kind, body))
                if kind == "motion":
                    state["result"] = fake_motion(int(body["frames"]))
                elif kind == "video_pose":
                    src = body.get("src") or {}
                    state["result"] = fake_sitter() if str(src.get("path", "")).endswith(".png") else fake_track()
                else:
                    state["result"] = {"path": "D:/out/characters/statue_rig.glb", "relative": "characters/statue_rig.glb",
                                       "name": "statue_rig.glb", "engine": body.get("engine") or "unirig"}
                route.fulfill(status=200, content_type="application/json",
                              body=json.dumps({"job": kind, "state": "running", "log": []}))
            return handler

        def job(route, request):
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"job": "x", "state": "done", "log": ["done"], "result": state["result"]}))

        def agent_done(route, request):
            self.requests.append(("agent_done", json.loads(request.post_data or "{}")))
            route.fulfill(status=200, content_type="application/json", body='{"ok": true}')

        pg.route("**/imageviewer/rig/agent_done", agent_done)
        pg.route("**/imageviewer/rig/export", export)
        pg.route("**/imageviewer/rig/tools", tools)
        pg.route("**/imageviewer/rig/install", install)
        pg.route("**/imageviewer/install_log*", install_log)
        pg.route("**/imageviewer/rig/autorig", start("autorig"))
        pg.route("**/imageviewer/rig/motion", start("motion"))
        pg.route("**/imageviewer/rig/job*", job)
        pg.route("**/imageviewer/rig/video_pose", start("video_pose"))

        def lipsync(route, request):
            body = json.loads(request.post_data or "{}")
            self.requests.append(("lipsync", body))
            n = 10
            route.fulfill(status=200, content_type="application/json", body=json.dumps({
                "frames": n, "fps": body["fps"], "open": [0, 0.2, 0.9, 1, 0.5, 0, 0.8, 0.8, 0.2, 0],
                "round": [0] * 6 + [1, 1, 0, 0], "wide": [0] * n, "closed": [0, 0, 0, 0, 0, 1, 0, 0, 0, 0], "hiss": [0] * n}))
        pg.route("**/imageviewer/rig/lipsync", lipsync)
        pg.goto(f"http://127.0.0.1:{self.port}/tabs.html")
        pg.wait_for_function("() => window.__panel && window.__panel.container", timeout=20000)
        # The pose library's store (src/rig_poses.py, tested in test_rig_poses.py), stood in for by the page.
        pg.evaluate("""() => { const before = window.__fetchApi, store = [];
            window.__fetchApi = async (p, opts) => {
                if (p !== '/imageviewer/rig/poses') return before(p, opts);
                const b = JSON.parse(opts.body), j = (o) => ({ ok: true, status: 200, json: async () => o });
                if (b.op === 'save') { store.unshift(b.pose); return j({ ok: true, pose: b.pose }); }
                if (b.op === 'delete') return j({ ok: true });
                return j({ poses: store.slice() });
            }; }""")
        return pg

    def test_export_fbx_and_alembic(self):
        import abc_io
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["hero.glb", "Hero"])
            pg.evaluate("async () => { await window.__panel.previzRigCharacter(window.__hero); }")
            pg.evaluate(HELP)
            # Key the left arm down over the shot: frame 0 at rest, frame 24 swung -90° about Z.
            hand24 = pg.evaluate("""async () => {
              const P = window.__panel;
              const c = P.previzScene().items.find((it) => it.name === 'mixamorigLeftArm_fk');
              P.previzScene().items.find((it) => it.name === 'arm_L_ik').ikfk = 0;
              P.setFrame(0); P.previzSelect(c.id); P.previzSetChannel('rotation', 2, 0); P.previzRigKeyAll(window.__hero);
              P.setFrame(24); P.previzSetChannel('rotation', 2, -90); P.previzRigKeyAll(window.__hero);
              return window.__boneAt('LeftHand', 24);
            }""")
            fbx = pg.evaluate("async () => window.__panel.previzRigExport(window.__hero, 'fbx', { first: 0, last: 24 })")
            abc = pg.evaluate("async () => window.__panel.previzRigExport(window.__hero, 'abc', { first: 0, last: 24 })")
            # The FBX back in three.js: a skinned mesh, its bones, a clip that turns the arm down.
            shutil.copyfile(fbx["path"], os.path.join(self.tmp, "back.fbx"))
            back = pg.evaluate("""async () => {
              const { THREE, FBXLoader } = window.__panel._modelView().libs;
              const obj = await new FBXLoader().loadAsync('/media/back.fbx');
              let skinned = 0, bones = 0;
              obj.traverse((o) => { if (o.isSkinnedMesh) skinned++; if (o.isBone) bones++; });
              const mixer = new THREE.AnimationMixer(obj);
              const clip = obj.animations[0];
              const action = mixer.clipAction(clip);
              action.setLoop(THREE.LoopOnce); action.clampWhenFinished = true; action.play();
              mixer.setTime(1.0);
              obj.updateMatrixWorld(true);
              let hand = null;
              obj.traverse((o) => { if (o.isBone && o.name.endsWith('LeftHand')) hand = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).toArray(); });
              return { skinned, bones, duration: clip && clip.duration, tracks: clip ? clip.tracks.length : 0, hand,
                       scale: obj.scale.toArray() };
            }""")
            pg.screenshot(path=os.environ.get("RIG_TOOLS_SHOT") or os.path.join(self.tmp, "tools.png"))
        finally:
            pg.close()
        self.assertTrue(fbx.get("ok", True) and fbx["path"].endswith(".fbx"), fbx)
        self.assertEqual(back["skinned"], 1)
        self.assertEqual(back["bones"], len(rig_fixture.BONES))
        self.assertAlmostEqual(back["duration"], 1.0, places=2)
        # One second in, the clip has the hand where the rig had it on frame 24 (metres, as written).
        for a, b in zip(back["hand"], hand24):
            self.assertAlmostEqual(a, b, delta=0.02)
        # The Alembic: one mesh, 25 samples, the arm's vertices moving down by frame 24.
        info = abc_io.info(abc["path"])
        self.assertEqual(info["samples"], 25)
        self.assertEqual(len(info["meshes"]), 1)
        v0, _ = abc_io.to_mesh(abc["path"], sample=0)
        v24, _ = abc_io.to_mesh(abc["path"], sample=24)
        far0 = max(v0, key=lambda p: p[0])
        self.assertAlmostEqual(far0[0], 0.9 + 0.035, delta=0.01)                 # the fingertip box, out at the side
        self.assertLess(max(p[0] for p in v24), 0.4)                               # the arm hangs: nothing out there
        self.assertEqual(self.errors, [])

    def test_auto_rig_then_motion_then_feet(self):
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            before = pg.evaluate("() => window.__panel.previzHasSkeleton(window.__hero)")
            rigged = pg.evaluate("async () => window.__panel.previzAutoRig(window.__hero, { seed: 7 })")
            kinds = pg.evaluate("""() => { const k = {}; for (const it of window.__panel.previzScene().items)
                                     if (it.kind === 'control') k[it.control.type] = (k[it.control.type] || 0) + 1; return k; }""")
            pg.evaluate(HELP)
            motion = pg.evaluate("""async () => window.__panel.previzRigGenerateMotion(window.__hero,
                                      { mode: 'text', prompt: 'A person walks forward and raises the left arm.', from: 0, to: 48 })""")
            hips0, hips48 = pg.evaluate("() => [window.__boneAt('Hips', 0), window.__boneAt('Hips', 48)]")
            hand48, arm48 = pg.evaluate("() => [window.__boneAt('LeftHand', 48), window.__boneAt('LeftArm', 48)]")
            # An in-between between frame 0 and 48 (both keyed now): the keys are the constraints.
            # The animator keeps two of the poses (frames 0 and 48) and asks for what is between them.
            pg.evaluate("""() => { for (const it of window.__panel.previzScene().items) if (it.kind === 'control')
                           for (const p of Object.keys(it.tracks || {})) it.tracks[p] = it.tracks[p].filter((k) => k.f === 0 || k.f === 48); }""")
            inb = pg.evaluate("""async () => window.__panel.previzRigGenerateMotion(window.__hero,
                                   { mode: 'inbetween', from: 0, to: 48 })""")
            feet = pg.evaluate("() => window.__panel.previzRigCleanFeet(window.__hero)")
            # The agent's road: a request as rig_routes sends it, answered to /rig/agent_done.
            pg.evaluate("""async () => window.__panel.previzRigAgentRun({ id: 'a1', action: 'export',
                             args: { model: 'statue', format: 'abc', to: 4 } })""")
            pg.evaluate("""async () => window.__panel.previzRigAgentRun({ id: 'a2', action: 'motion', args: { model: 'nobody' } })""")
        finally:
            pg.close()
        self.assertFalse(before)
        self.assertTrue(rigged["ok"], rigged)
        self.assertTrue(rigged["humanoid"])
        autorig = [b for k, b in self.requests if k == "autorig"][0]
        self.assertEqual(autorig["seed"], 7)
        self.assertEqual(autorig["src"]["filename"], "statue.glb")
        self.assertEqual(kinds, {"root": 1, "cog": 1, "fk": 26, "ik": 4, "pole": 4})
        text = [b for k, b in self.requests if k == "motion"][0]
        self.assertEqual(text["frames"], 61)                                  # 2 s at 30 fps
        self.assertEqual(len(text["keys"]), 1)                                # it starts from the pose it was in
        self.assertTrue(motion["ok"], motion)
        self.assertGreater(motion["keys"], 0)
        # The hips walked 1 m forward (the character is 0.98 the model's size), the arm is up 60°.
        self.assertAlmostEqual(hips48[2] - hips0[2], 1.0 * (1 - 0.02) / 1.0052, delta=0.02)
        d = [hand48[i] - arm48[i] for i in range(3)]
        self.assertAlmostEqual(math.degrees(math.atan2(d[1], d[0])), 60, delta=3)
        inbetween = [b for k, b in self.requests if k == "motion"][1]
        self.assertEqual([k["frame"] for k in inbetween["keys"]], [0, 60])
        self.assertAlmostEqual(inbetween["keys"][1]["root"][2], 1.0, delta=0.02)
        self.assertTrue(inb["ok"], inb)
        self.assertTrue(feet["ok"], feet)
        done = [b for k, b in self.requests if k == "agent_done"]
        a1 = [b for b in done if b["id"] == "a1"]
        self.assertEqual([b["state"] for b in a1], ["running", "done"])
        self.assertTrue(a1[-1]["result"]["path"].endswith(".abc"))
        self.assertEqual(a1[-1]["result"]["model"], "Statue")
        a2 = [b for b in done if b["id"] == "a2"]
        self.assertEqual(a2[-1]["state"], "error")
        self.assertIn("nobody", a2[-1]["error"])
        self.assertEqual(self.errors, [])

    def test_ai_takes_land_as_clips_in_the_clip_sequencer(self):
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            pg.evaluate("async () => window.__panel.previzAutoRig(window.__hero, { seed: 7 })")
            pg.evaluate(HELP)
            keyed = pg.evaluate("""async () => { const r = await window.__panel.previzRigGenerateMotion(window.__hero,
                                     { mode: 'text', prompt: 'A person walks forward.', from: 0, to: 48 });
                                   return [r, window.__boneAt('Hips', 0), window.__boneAt('Hips', 48)]; }""")
            pg.evaluate("() => window.__panel.previzUndo()")
            take = pg.evaluate("""async () => { const P = window.__panel;
                const keysBefore = P.previzScene().items.filter((it) => it.kind === 'control').reduce((n, it) => n + Object.keys(it.tracks || {}).length, 0);
                const r = await P.previzRigGenerateMotion(window.__hero,
                    { mode: 'text', prompt: 'A person walks forward.', from: 0, to: 48, asClip: true });
                const keysAfter = P.previzScene().items.filter((it) => it.kind === 'control').reduce((n, it) => n + Object.keys(it.tracks || {}).length, 0);
                const q = P.previzScene().sequencer;
                return { r, keysBefore, keysAfter, tracks: q.tracks.map((t) => [t.name, t.clips.map((c) => [c.start, c.length])]),
                         made: q.sources.map((s) => s.made), hips0: window.__boneAt('Hips', 0), hips48: window.__boneAt('Hips', 48),
                         blocks: P.clipsPanel.querySelectorAll('.cs-clip').length }; }""")
            second = pg.evaluate("""async () => { const P = window.__panel;
                await P.previzRigGenerateMotion(window.__hero, { mode: 'text', prompt: 'A person walks forward.', from: 0, to: 48, asClip: true });
                return P.previzScene().sequencer.tracks.map((t) => t.name); }""")
        finally:
            pg.close()
        r, hips0, hips48 = keyed
        self.assertTrue(take["r"]["ok"], take["r"])
        self.assertEqual(take["r"]["clip"], "AI takes")
        self.assertEqual(take["keysAfter"], take["keysBefore"], "the character's own keys are as they were")
        self.assertEqual(take["tracks"], [["AI takes", [[0, 48]]]])
        self.assertEqual(take["made"], ["ai"])
        self.assertEqual(take["blocks"], 1)
        # The clip plays what the keys played.
        for a, b in ((take["hips0"], hips0), (take["hips48"], hips48)):
            for x, y in zip(a, b):
                self.assertAlmostEqual(x, y, delta=1e-3)
        self.assertEqual(second, ["AI takes", "AI takes 2"], "a second take stacks above the first")
        self.assertEqual(self.errors, [])

    def test_motion_dialog_greys_the_options_that_cannot_apply(self):
        """Sebastian 2026-12-07: the Kimodo options were never switched off. Ticking Take (land as a clip)
        greys the Layer box, which a clip does not use; unticking it gives the box back. The take goes
        on the Clip Sequencer, not onto a new layer."""
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            pg.evaluate("async () => window.__panel.previzAutoRig(window.__hero, { seed: 7 })")
            pg.evaluate("() => window.__panel.setFrame(0)")
            self._menu(pg, "Generate motion from text")
            box = pg.locator('.rd-box[aria-label="Motion from text (Kimodo)"]')
            box.wait_for(state="visible", timeout=10000)
            state = """(b) => {
                const rows = [...b.querySelectorAll('.rd-row')], of = (n) => rows.find((r) => r.querySelector('.rd-label')?.textContent === n);
                const box = (n) => of(n) && of(n).querySelector('input[type=checkbox]');
                return { layer: box('Layer') && [box('Layer').disabled, box('Layer').parentNode.classList.contains('rd-off')],
                         take: box('Take') && [box('Take').checked, box('Take').disabled] }; }"""
            first = box.evaluate(state)
            take = box.locator('.rd-row:has(.rd-label:text-is("Take")) input[type=checkbox]')
            take.check()
            on = box.evaluate(state)
            take.uncheck()
            off = box.evaluate(state)
            take.check()
            # Start unticked: no pose of the character goes to Kimodo (only where it stands and faces).
            box.locator('.rd-row:has(.rd-label:text-is("Start")) input[type=checkbox]').uncheck()
            box.locator("textarea").first.fill("A person walks forward.")
            box.locator("button.rd-go").click()
            box.wait_for(state="detached", timeout=30000)
            landed = pg.evaluate("""() => { const sc = window.__panel.previzScene();
                return { layers: (sc.animLayers || []).length, tracks: ((sc.sequencer || {}).tracks || []).map((t) => t.name) }; }""")
        finally:
            pg.close()
        self.assertEqual(first["take"], [False, False])
        self.assertEqual(first["layer"], [False, False])
        self.assertEqual(on["layer"], [True, True], "Take ticked: the Layer box is greyed")
        self.assertEqual(off["layer"], [False, False], "Take unticked: the Layer box is back")
        self.assertEqual(landed["tracks"], ["AI takes"])
        self.assertEqual(landed["layers"], 0, "a take landed as a clip makes no layer")
        sent = [b for k, b in self.requests if k == "motion"][-1]
        self.assertEqual(sent["keys"], [], "Start unticked: the first frame's pose is not a constraint")
        self.assertEqual(self.errors, [])

    def test_the_motion_dialog_picks_which_character_gets_the_motion(self):
        """Sebastian 2026-12-08: a list in the Kimodo dialog of the scene's rigs. With nothing selected it
        starts on the first; picking the second keys the motion on the second only. One rig: no list."""
        pg = self.page()
        try:
            hero = pg.evaluate(OPEN, ["statue.glb", "Statue"])
            pg.evaluate("async () => window.__panel.previzAutoRig(window.__hero, { seed: 7 })")
            pg.evaluate("() => window.__panel.setFrame(0)")
            self._menu(pg, "Generate motion from text")
            box = pg.locator('.rd-box[aria-label="Motion from text (Kimodo)"]')
            box.wait_for(state="visible", timeout=10000)
            single = box.locator("select.rd-character").count()
            box.locator("button.rd-btn", has_text="Cancel").first.click()
            box.wait_for(state="detached", timeout=10000)
            two = pg.evaluate("""async () => {
              const P = window.__panel, S = await import('/extensions/viewer/imageViewer_scene3d.js');
              const item = S.makeModelItem({ url: '/media/statue.glb', filename: 'statue.glb' }, 'Second');
              item.position = [2, 0, 0];
              P.previzScene().items.push(item);
              await P.previzChanged({ reload: true });
              await P._modelView().whenLoaded(20000);
              await P.previzAutoRig(item.id, { seed: 7 });
              P._previzSelection = null;
              window.__second = item.id;
              return item.id; }""")
            self._menu(pg, "Generate motion from text")
            box.wait_for(state="visible", timeout=10000)
            who = box.locator("select.rd-character")
            listed = who.evaluate("(s) => ({ value: s.value, names: [...s.options].map((o) => o.textContent) })")
            who.select_option(two)
            box.locator("textarea").first.fill("A person waves.")
            box.locator("button.rd-go").click()
            box.wait_for(state="detached", timeout=30000)
            keyed = pg.evaluate("""() => { const P = window.__panel;
              return [P.previzRigKeyedFrames(window.__hero).length, P.previzRigKeyedFrames(window.__second).length]; }""")
        finally:
            pg.close()
        self.assertEqual(single, 0, "one rig: no Character list")
        self.assertEqual(listed["names"], ["Statue", "Second"])
        self.assertEqual(listed["value"], hero, "nothing selected: the first rig")
        self.assertEqual(keyed[0], 0, "the first character is left alone")
        self.assertGreater(keyed[1], 0, "the motion is keyed on the picked character")
        self.assertEqual(self.errors, [])

    def _menu(self, pg, label):
        """Click an entry of the Rig menu, the Animation menu or File's Export character."""
        for btn in ("button.previz-rig", "button.previz-anim", "button.previz-mb-file"):
            pg.locator(btn).first.click()
            item = pg.locator("button.previz-menu-item", has_text=label)
            if item.count():
                sub = pg.locator("button.previz-menu-item.has-sub", has_text="Export character")
                if btn.endswith("file") and sub.count():
                    sub.first.click()
                item.first.click()
                return
            pg.evaluate("() => window.__panel._previzCloseAddMenu()")
        raise AssertionError(f"no menu entry {label!r}")

    def _go(self, pg, title, fill=None):
        box = pg.locator(f'.rd-box[aria-label="{title}"]')
        box.wait_for(state="visible", timeout=10000)
        for sel, value in (fill or {}).items():
            box.locator(sel).first.fill(str(value))
        box.locator("button.rd-go").click()
        box.wait_for(state="detached", timeout=30000)

    def test_the_kimodo_dialog_is_tidy_and_its_run_shows_a_card_and_the_log(self):
        """Sebastian 2026-12-07: the Kimodo window less cluttered; its output in a log window; the progress bar
        like the agent panel's. No Name / Format rows, the rarer options folded; while it runs a card with the
        status line, the time and a bar (tqdm's step count as its share), and the viewer's log window open."""
        pg = self.page()
        polls = {"n": 0}

        def motion(route, request):
            body = json.loads(request.post_data or "{}")
            self.requests.append(("motion", body))
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"job": "k1", "state": "running", "log": [], "log_id": "k1", "seconds": 0}))

        def job(route, request):
            polls["n"] += 1
            if polls["n"] < 6:
                route.fulfill(status=200, content_type="application/json", body=json.dumps(
                    {"job": "k1", "state": "running", "log_id": "k1", "seconds": 3 + polls["n"],
                     "log": ["Sampling:  45%|####5     | 45/100 [00:10<00:12,  4.50it/s]"]}))
                return
            route.fulfill(status=200, content_type="application/json", body=json.dumps(
                {"job": "k1", "state": "done", "log": ["done"], "log_id": "k1",
                 "result": fake_motion(int(self.requests[-1][1]["frames"]))}))

        def ilog(route, request):
            route.fulfill(status=200, content_type="application/json", body=json.dumps(
                {"id": "k1", "title": "Kimodo motion from text: A person waves.", "kind": "kimodo", "state": "running",
                 "lines": ["Kimodo motion from text, 61 frames at 30 fps: A person waves.", "Kimodo ready",
                           "Sampling:  45%|####5     | 45/100"], "next": 3, "dropped": 0, "can_stop": True}))
        shots = os.environ.get("KIMODO_SHOTS")
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            pg.evaluate("async () => window.__panel.previzAutoRig(window.__hero, { seed: 7 })")
            pg.route("**/imageviewer/rig/motion", motion)
            pg.route("**/imageviewer/rig/job*", job)
            pg.route("**/imageviewer/install_log*", ilog)
            pg.evaluate("() => window.__panel.setFrame(0)")
            self._menu(pg, "Generate motion from text")
            box = pg.locator('.rd-box[aria-label="Motion from text (Kimodo)"]')
            box.wait_for(state="visible", timeout=10000)
            labels = box.evaluate("(b) => [...b.querySelectorAll(':scope > .rd-row > .rd-label')].map((n) => n.textContent)")
            folded = box.evaluate("(b) => [...b.querySelectorAll('details.rd-more .rd-label')].map((n) => n.textContent)")
            model = box.locator(".rd-model").text_content()
            if shots:
                box.screenshot(path=os.path.join(shots, "kimodo-dialog.png"))
            box.locator("textarea").first.fill("A person waves.")
            box.locator("button.rd-go").click()
            pg.wait_for_function("""() => { const t = document.querySelector('.rd-run-text')
                || window.__panel.container.querySelector('.rd-run-text'); return t && /step 45 of 100/.test(t.textContent); }""",
                                 timeout=10000)
            card = box.evaluate("""(b) => { const r = b.querySelector('.rd-run'), bar = r.querySelector('.rd-bar');
                return { shown: getComputedStyle(r).display !== 'none', live: r.classList.contains('live'),
                         sweep: r.classList.contains('sweep'), width: bar.style.width,
                         time: r.querySelector('.rd-run-time').textContent,
                         log: getComputedStyle(r.querySelector('.rd-run-log')).display !== 'none',
                         logEnabled: !r.querySelector('.rd-run-log').disabled }; }""")
            pg.wait_for_function("() => !!document.querySelector('.ivlog-title')", timeout=10000)
            title = pg.evaluate("() => document.querySelector('.ivlog-title').textContent")
            if shots:
                pg.screenshot(path=os.path.join(shots, "kimodo-running.png"))
                box.screenshot(path=os.path.join(shots, "kimodo-run-card.png"))
            box.wait_for(state="detached", timeout=30000)
        finally:
            pg.close()
        self.assertNotIn("Name", labels)
        self.assertNotIn("Format", labels)
        self.assertEqual(labels, ["Frames", "Start", "Take"])
        self.assertEqual(folded, ["Seed", "Feet", "Layer"])
        self.assertEqual(model, "Kimodo-SOMA-RP-v1.2")
        self.assertTrue(card["shown"] and card["live"], card)
        self.assertFalse(card["sweep"], "a known step count fills the bar instead of sweeping")
        self.assertEqual(card["width"], "45%")
        self.assertRegex(card["time"], r"^\d+s$")
        self.assertTrue(card["log"] and card["logEnabled"], card)
        self.assertIn("Kimodo", title)
        self.assertEqual(self.errors, [])

    def test_motion_from_text_on_an_imported_skeleton_adds_the_controls_first(self):
        """Sebastian 2026-12-07: an imported FBX with bones, no controls - the AI motion entries were off and only
        said "Not for what is selected". Now they add the controls and go on; a model without bones says why."""
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["hero.glb", "Hero"])
            before = pg.evaluate("() => window.__panel.previzScene().items.some((it) => it.kind === 'control')")
            pg.evaluate("() => window.__panel.setFrame(0)")
            self._menu(pg, "Generate motion from text")
            self._go(pg, "Motion from text (Kimodo)", {"textarea": "A person waves."})
            after = pg.evaluate("() => window.__panel.previzScene().items.filter((it) => it.kind === 'control').length")
            entries = pg.evaluate("""() => { const P = window.__panel, e = P._previzRigMenuEntries();
                return Object.fromEntries(e.filter((x) => x && x.label).map((x) => [x.label, [!!x.disabled, x.title || '']])); }""")
        finally:
            pg.close()
        self.assertFalse(before)
        self.assertGreater(after, 10)
        self.assertEqual([b["prompt"] for k, b in self.requests if k == "motion"], ["A person waves."])
        self.assertFalse(entries["Generate motion from text…"][0])
        self.assertFalse(entries["Motion from video…"][0])
        self.assertEqual(self.errors, [])

    def test_install_from_the_auto_rig_dialog(self):
        """Not set up: Auto-rig… offers Install, which the server runs (the install log opens); once it is done
        Auto-rig opens. The command line for a terminal is folded away under "Run it by hand"."""
        self.installed = False
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            self._menu(pg, "Auto-rig")
            box = pg.locator('.rd-box[aria-label="Install AI rigging / motion models"]')
            box.wait_for(state="visible", timeout=10000)
            text = box.inner_text()
            go = box.locator("button.rd-go").inner_text()
            command = box.locator(".rig-install-cmd").first.input_value()
            folded = box.locator(".rig-install-cmd").first.is_visible()
            box.locator('input[type="password"]').fill("hf_" + "b" * 30)
            box.locator("button.rd-go").click()
            rig = pg.locator('.rd-box[aria-label="Auto-rig"]')
            rig.wait_for(state="visible", timeout=20000)
            log_shown = pg.evaluate("() => !!document.querySelector('[class*=ivlog]')")
            gone = box.count()
        finally:
            pg.close()
            self.installed = True
        self.assertIn("not set up on this machine", text)
        self.assertEqual(go.strip(), "Install")
        self.assertIn("install_rig_tools.py", command)
        self.assertIn("--root D:/AI/rigtools", command)
        self.assertFalse(folded)
        body = [b for k, b in self.requests if k == "install"][0]
        self.assertEqual(body["root"], "D:/AI/rigtools")                # the server's suggestion
        self.assertEqual(body["hf_token"], "hf_" + "b" * 30)
        self.assertIsNone(body["only"])                       # "also AI motion" was ticked
        self.assertTrue(log_shown)
        self.assertEqual(gone, 0)
        self.assertEqual(self.errors, [])

    def test_auto_rig_offers_skintokens_and_keeping_the_skeleton(self):
        """SkinTokens set up: the dialog offers it first; on a model with a skeleton it can keep it (skin weights
        only), UniRig cannot; the engine chosen is remembered; one not set up opens the install for it."""
        self.skin_ready = True
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            pg.evaluate("() => { try { localStorage.removeItem('imageviewer.viewer.autorigEngine'); } catch (_) {} }")
            self._menu(pg, "Auto-rig")
            box = pg.locator('.rd-box[aria-label="Auto-rig"]')
            box.wait_for(state="visible", timeout=10000)
            first = box.locator("select.rig-engine").input_value()
            no_keep = box.get_by_text("Keep its skeleton").count()       # the statue has no skeleton yet
            box.locator("select.rig-engine").select_option("unirig")
            box.locator("select.rig-engine").select_option("skintokens")
            box.locator("button.rd-go").click()
            box.wait_for(state="detached", timeout=30000)
            pg.wait_for_function("() => window.__panel.previzScene().items.some((it) => it.kind === 'control')", timeout=30000)
            remembered = pg.evaluate("() => localStorage.getItem('imageviewer.viewer.autorigEngine')")
            # Rigged now: it has a skeleton, which SkinTokens can keep.
            self._menu(pg, "Auto-rig")
            box.wait_for(state="visible", timeout=10000)
            keep = box.locator("label", has_text="Keep its skeleton")
            shown_skin = keep.is_visible()
            box.locator("select.rig-engine").select_option("unirig")
            shown_unirig = keep.is_visible()
            box.locator("select.rig-engine").select_option("skintokens")
            keep.locator("input").check()
            hint = box.locator(".rd-hint").first.inner_text()
            box.locator("button.rd-go").click()
            box.wait_for(state="detached", timeout=30000)
            # The agent's road names the engine too.
            pg.evaluate("""async () => window.__panel.previzRigAgentRun({ id: 'r1', action: 'autorig',
                             args: { model: 'statue', engine: 'unirig', keep_skeleton: true } })""")
        finally:
            pg.close()
            self.skin_ready = False
        self.assertEqual(first, "skintokens")
        self.assertEqual(no_keep, 0)
        self.assertEqual(remembered, "skintokens")
        self.assertTrue(shown_skin)
        self.assertFalse(shown_unirig)
        self.assertIn("stays", hint)
        bodies = [b for k, b in self.requests if k == "autorig"]
        self.assertEqual([(b["engine"], b["keep_skeleton"]) for b in bodies], [("skintokens", False), ("skintokens", True)])
        done = [b for k, b in self.requests if k == "agent_done" and b.get("id") == "r1"][-1]
        self.assertEqual(done["state"], "error")
        self.assertIn("only SkinTokens", done["error"])
        self.assertEqual(self.errors, [])

    def test_skintokens_is_greyed_out_without_an_nvidia_gpu(self):
        """On a Mac SkinTokens cannot run (it needs CUDA): its entry is there but off, saying why (Sebastian
        2026-12-09); UniRig is offered, and the agent's road refuses SkinTokens with the same reason."""
        self.skin_mac = True
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            pg.evaluate("() => { try { localStorage.setItem('imageviewer.viewer.autorigEngine', 'skintokens'); } catch (_) {} }")
            self._menu(pg, "Auto-rig")
            box = pg.locator('.rd-box[aria-label="Auto-rig"]')
            box.wait_for(state="visible", timeout=10000)
            first = box.locator("select.rig-engine").input_value()
            opt = pg.evaluate("""() => { const o = [...document.querySelector('comfyui-image-viewer-panel').shadowRoot
                                   .querySelectorAll('select.rig-engine option')].find((o) => o.value === 'skintokens');
                                   return { disabled: o.disabled, text: o.textContent, title: o.title }; }""")
            box.locator("select.rig-engine").click()
            row = pg.locator(".iv-select-menu .previz-menu-item", has_text="SkinTokens")
            row.wait_for(state="visible", timeout=5000)
            row_off = "off" in (row.get_attribute("class") or "")
            row_title = row.get_attribute("title")
            row.click(force=True)
            still = box.locator("select.rig-engine").input_value()
            pg.keyboard.press("Escape")
            out = pg.evaluate("() => window.__panel.previzAutoRig(window.__panel.previzScene().items.find((it) => it.name === 'Statue').id, { engine: 'skintokens' })")
        finally:
            pg.close()
            self.skin_mac = False
        self.assertEqual(first, "unirig")
        self.assertTrue(opt["disabled"])
        self.assertIn("needs an NVIDIA GPU", opt["text"])
        self.assertIn("Mac", opt["title"])
        self.assertTrue(row_off)
        self.assertIn("Mac", row_title or "")
        self.assertEqual(still, "unirig")
        self.assertFalse(out["ok"])
        self.assertIn("NVIDIA", out["message"])
        self.assertEqual([b for k, b in self.requests if k == "autorig" and b.get("engine") == "skintokens"], [])

    def test_drive_everything_from_the_rig_menu(self):
        """The same road as the agent's, by hand: Rig menu, dialogs, their buttons."""
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            self._menu(pg, "Auto-rig")
            self._go(pg, "Auto-rig", {"input.rd-num": 9})
            pg.wait_for_function("() => window.__panel.previzScene().items.some((it) => it.kind === 'control')", timeout=30000)
            pg.evaluate("() => window.__panel.setFrame(0)")
            self._menu(pg, "Generate motion from text")
            self._go(pg, "Motion from text (Kimodo)", {"textarea": "A person walks forward."})
            keyed = pg.evaluate("() => window.__panel.previzRigKeyedFrames(window.__hero)")
            pg.evaluate("() => window.__panel.setFrame(20)")
            for t in ("Clean up feet",):
                self._menu(pg, t)
            # Keep frames 0 and 48 only, then ask for what is between them.
            # (The text motion went onto an animation layer of its own: its keys are filtered too.)
            pg.evaluate("""() => { for (const it of window.__panel.previzScene().items) if (it.kind === 'control')
                           for (const set of [it.tracks || {}, ...Object.values(it.layerTracks || {})])
                           for (const p of Object.keys(set)) set[p] = set[p].filter((k) => k.f === 0 || k.f === 48); }""")
            self._menu(pg, "AI in-between")
            self._go(pg, "AI in-between (Kimodo)")
            self.layers = pg.evaluate("() => window.__panel.previzScene().animLayers || []")
            self._menu(pg, "Export FBX")
            self._go(pg, "Export FBX")
            self._menu(pg, "Export Alembic")
            self._go(pg, "Export Alembic")
        finally:
            pg.close()
        kinds = [k for k, _ in self.requests]
        self.assertEqual([b["seed"] for k, b in self.requests if k == "autorig"], [9])
        motions = [b for k, b in self.requests if k == "motion"]
        self.assertEqual(len(motions), 2)
        self.assertEqual(motions[0]["prompt"], "A person walks forward.")
        self.assertEqual(motions[0]["mode"], "text")
        # Each AI take landed on an override layer of its own.
        self.assertEqual([(l["name"].split(" ")[0:2], l["mode"]) for l in self.layers],
                         [(["AI", "motion"], "override"), (["AI", "in-between"], "override")])
        self.assertEqual(motions[1]["mode"], "inbetween")
        self.assertEqual((keyed[0], keyed[-1]), (0, 48))           # keyed over the shot (reduced where it is straight)
        self.assertGreater(len(keyed), 20)
        self.assertEqual([m["format"] for k, m in self.requests if k == "export"], ["fbx", "abc"])
        self.assertIn("export", kinds)
        self.assertEqual(self.errors, [])

    def test_restyle_video_motion_lip_sync_and_layers(self):
        """Restyle, motion from a film and lip sync, each taken onto a layer; the agent's scene-wide ops."""
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            pg.evaluate("async () => window.__panel.previzAutoRig(window.__hero, { seed: 7 })")
            pg.evaluate(HELP)
            pg.evaluate("""async () => window.__panel.previzRigGenerateMotion(window.__hero,
                             { mode: 'text', prompt: 'A person walks forward.', from: 0, to: 48 })""")
            # Agent: layers asked for before the layers feature is in the viewer say so.
            had_layers = pg.evaluate("() => typeof window.__panel.previzLayerAdd === 'function'")
            had_poses = pg.evaluate("() => typeof window.__panel.previzPoseList === 'function'")
            pg.evaluate("async () => window.__panel.previzRigAgentRun({ id: 'l0', action: 'layer_add', args: { name: 'x' } })")
            # A stand-in for the layers mixin: records which layer each bake went to.
            pg.evaluate("""() => { const p = window.__panel; window.__layers = [];
                p.previzLayerAdd = (o) => { window.__layers.push({ add: o.name, mode: o.mode }); return 'L' + window.__layers.length; };
                p.previzWithLayer = (id, fn) => { window.__layers.push({ into: id }); return fn(); }; }""")
            entries = pg.evaluate("""() => window.__panel.previzRigAIEntries(window.__hero, { rigged: true }).map((e) => e.label)""")
            restyle = pg.evaluate("""async () => window.__panel.previzRigRestyle(window.__hero,
                                       { prompt: 'A tired old man walks.', strength: 'medium', layer: 'new' })""")
            film = pg.evaluate("""async () => window.__panel.previzRigVideoMotion(window.__hero,
                                    { src: { filename: 'walk.mp4', type: 'input' }, at: 60, smooth: 0, layer: 'new' })""")
            hips60, hips84 = pg.evaluate("() => [window.__boneAt('Hips', 60), window.__boneAt('Hips', 84)]")
            arm = pg.evaluate("() => [window.__boneAt('LeftArm', 70), window.__boneAt('LeftHand', 70)]")
            layers = pg.evaluate("() => window.__layers")
            # Lip sync: a character with ARKit mouth shapes, keyed through "bs:" tracks (the rig extras' scene model).
            pg.evaluate("""() => { const p = window.__panel;
                p._previzMorphNames = () => ['jawOpen', 'mouthFunnel', 'mouthClose', 'eyeBlinkLeft'];
                p._previzCanKeyMorphs = () => true;
                window.__keys = {};
                const it = p.previzScene().items.find((i) => i.id === window.__hero);
                it.tracks = it.tracks || {};
                window.__hero_item = it; }""")
            # (until the scene model knows "bs:" tracks, keys are written straight into the item for the test)
            pg.evaluate("""() => { const p = window.__panel; const orig = p.previzRigLipSync.bind(p);
                window.__lip = async (o) => orig(o); }""")
            lips = pg.evaluate("""async () => window.__panel.previzRigLipSync(window.__hero,
                                    { src: { filename: 'line.wav', type: 'input' }, at: 5, lead: 0 })""")
            # The agent's road for the new actions.
            pg.evaluate("""async () => window.__panel.previzRigAgentRun({ id: 'a3', action: 'restyle',
                             args: { model: 'Statue', prompt: 'A soldier marches.', strength: 'close' } })""")
            pg.evaluate("async () => window.__panel.previzRigAgentRun({ id: 'a4', action: 'layer_add', args: { name: 'Fix', mode: 'additive' } })")
            pg.evaluate("async () => window.__panel.previzRigAgentRun({ id: 'a5', action: 'pose_list', args: {} })")
            pg.evaluate("async () => window.__panel.previzRigAgentRun({ id: 'a6', action: 'list_constraints', args: {} })")
        finally:
            pg.close()
        self.assertEqual(entries, ["Pose…", "Restyle motion…", "Motion from video…", "Lip sync from audio…"])
        motions = [b for k, b in self.requests if k == "motion"]
        r = motions[1]
        self.assertEqual(r["mode"], "restyle")
        self.assertEqual(r["prompt"], "A tired old man walks.")
        self.assertEqual(r["path"]["frames"][0], 0)
        self.assertEqual(r["path"]["frames"][-1], r["frames"] - 1)
        self.assertTrue(all(k.get("effectors") for k in r["keys"][1:]))
        self.assertTrue(restyle["ok"], restyle)
        self.assertEqual(restyle["layer"], "L1")
        vp = [b for k, b in self.requests if k == "video_pose"][0]
        self.assertEqual(vp["src"], {"filename": "walk.mp4", "type": "input"})
        self.assertTrue(film["ok"], film)
        self.assertEqual(film["layer"], "L3")
        self.assertEqual(layers[0], {"add": "AI restyle · Statue", "mode": "override"})
        self.assertEqual(layers[1], {"into": "L1"})
        self.assertEqual(layers[2]["add"], "Video motion · Statue")
        # 25 film frames at 25 fps = 1 s = 24 scene frames; the person moved across the picture (+X here)
        self.assertGreater(hips84[0] - hips60[0], 0.05)
        # T-posed arm in the film: the character's left arm points out sideways (+X)
        d = [arm[1][i] - arm[0][i] for i in range(3)]
        self.assertGreater(d[0], 0.8 * math.hypot(*d))
        self.assertTrue(lips["ok"], lips)
        self.assertEqual(lips["set"], "arkit")
        self.assertEqual(lips["shapes"], 3)
        lip = [b for k, b in self.requests if k == "lipsync"][0]
        self.assertEqual(lip["src"], {"filename": "line.wav", "type": "input"})
        done = {b["id"]: b for k, b in self.requests if k == "agent_done" and b["state"] in ("done", "error")}
        if not had_layers:
            self.assertEqual(done["l0"]["state"], "error")
            self.assertIn("Animation layers", done["l0"]["error"])
        self.assertEqual(done["a3"]["state"], "done", done["a3"])
        self.assertEqual(done["a4"]["state"], "done", done["a4"])
        self.assertEqual(done["a4"]["result"]["layer"], "L5")
        if had_poses:
            self.assertEqual(done["a5"]["state"], "done", done["a5"])
        else:
            self.assertEqual(done["a5"]["state"], "error")
            self.assertIn("pose library", done["a5"]["error"])
        self.assertEqual(done["a6"]["state"], "done", done["a6"])        # constraints are in the viewer (#110)
        self.assertEqual(done["a6"]["result"]["constraints"], [])
        self.assertEqual(self.errors, [])

    def test_the_pose_and_video_dialogs_ask_for_no_film_format(self):
        """Pose… and Motion from video… write no file: no Name, Format, Codec or Quality rows."""
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            pg.evaluate("async () => window.__panel.previzAutoRig(window.__hero, { seed: 7 })")
            for opener, title in (("previzPoseDialog", "Pose the character"), ("previzVideoMotionDialog", "Motion from video")):
                pg.evaluate(f"() => {{ window.__panel.{opener}(window.__hero); }}")
                box = pg.locator(f'.rd-box[aria-label="{title}"]')
                box.wait_for(state="visible", timeout=10000)
                labels = box.locator(".rd-label").all_inner_texts()
                for word in ("Name", "Format", "Goes to"):
                    self.assertNotIn(word, labels, f"{title} shows {word}")
                for word in ("Codec", "Quality", "MP4"):
                    self.assertNotIn(word, box.inner_text(), f"{title} shows {word}")
                box.locator(".rd-x").click()
                box.wait_for(state="detached", timeout=5000)
        finally:
            pg.close()

    def test_the_agent_poses_the_character_on_one_frame(self):
        """A pose from named poses and joints in words, keyed on one frame, through the agent's road."""
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            pg.evaluate("async () => window.__panel.previzAutoRig(window.__hero, { seed: 7 })")
            pg.evaluate(HELP)
            rest = pg.evaluate("() => ['Hips', 'LeftHand', 'RightHand', 'LeftFoot', 'LeftUpLeg'].map((b) => window.__boneAt(b, 10))")
            pg.evaluate("""async () => window.__panel.previzRigAgentRun({ id: 'p1', action: 'pose',
                             args: { model: 'Statue', preset: ['sit', 'arms_crossed'], frame: 10,
                                     joints: { head: { turn: 25 }, tail: { wag: 1 } } } })""")
            posed = pg.evaluate("() => ['Hips', 'LeftHand', 'RightHand', 'LeftFoot', 'LeftUpLeg'].map((b) => window.__boneAt(b, 10))")
            keyed = pg.evaluate("() => window.__panel.previzRigKeyedFrames(window.__hero)")
            pg.evaluate("async () => window.__panel.previzRigAgentRun({ id: 'p2', action: 'pose', args: { model: 'Statue', preset: 'fly' } })")
            pg.evaluate("async () => window.__panel.previzRigAgentRun({ id: 'p3', action: 'pose_presets', args: {} })")
            # A side plank on the right hand, the hand straight under its shoulder; asked for twice, it stays the same.
            plank = """async () => window.__panel.previzRigAgentRun({ id: 'p4', action: 'pose', args: { model: 'Statue', frame: 30,
                         joints: { hips: { side: -70, turn: 30 }, 'upperArm.L': { down: -80 } },
                         contacts: [{ part: 'right hand', under: true }, 'left foot'] } })"""
            pg.evaluate(plank)
            once = pg.evaluate("() => ['Hips', 'RightHand', 'RightArm', 'LeftFoot'].map((b) => window.__boneAt(b, 30))")
            pg.evaluate(plank)
            twice = pg.evaluate("() => ['Hips', 'RightHand', 'RightArm', 'LeftFoot'].map((b) => window.__boneAt(b, 30))")
            # A pose from a picture of somebody sitting, arms hanging.
            pg.evaluate("""async () => window.__panel.previzRigAgentRun({ id: 'p5', action: 'pose',
                             args: { model: 'Statue', frame: 50, image: 'D:/refs/sitter.png' } })""")
            pic = pg.evaluate("() => ['Hips', 'LeftHand', 'LeftArm', 'LeftFoot', 'LeftLeg'].map((b) => window.__boneAt(b, 50))")
            # The same picture read by ComfyUI's SAM 3D Body nodes: the graph the server hands over is queued,
            # and its ImageViewerBodyPose answer read (ComfyUI's queue stood in for here).
            body_asks = []

            def body_pose(route, request):
                ask = json.loads(request.post_data or "{}")
                body_asks.append(ask)
                if str(ask["src"].get("path", "")).endswith(".mp4"):           # a film: two parts of 15 and 10 frames
                    answer = {"film": True, "fps": 25.0, "width": 1280, "height": 720, "frames": list(range(25)),
                              "parts": [{"graph": {"4": {"class_type": "ImageViewerBodyPose", "inputs": {}}, "part": [a, n]},
                                         "output": "4", "first": a, "count": n} for a, n in ((0, 15), (15, 10))]}
                else:
                    answer = {"graph": {"4": {"class_type": "ImageViewerBodyPose", "inputs": {}}}, "output": "4", "image": "rig_pose/x.png"}
                route.fulfill(status=200, content_type="application/json", body=json.dumps(answer))
            pg.route("**/imageviewer/rig/body_pose", body_pose)
            pg.evaluate("""([world, film]) => {
                const p = window.__panel, tools = p._previzRigTools.bind(p);
                p._previzRigTools = async () => Object.assign(await tools(), { sam3dbody: { ready: true, missing: [] } });
                window.__parts = [];
                p._paintQueue = async (g) => { window.__queued = g; if (g.part) window.__parts.push(g.part); return 'pid'; };
                p._paintWait = async (id, out, tell) => {
                    const g = window.__queued;
                    if (!g.part) return tell.pick({ imageviewer_body: [{ people: [{ landmarks: world }] }] });
                    const frames = film.frames.slice(g.part[0], g.part[0] + g.part[1]).map((f) => ({ world: f.world, image: f.image }));
                    return tell.pick({ imageviewer_body: [{ people: [], frames, width: 960, height: 540 }] });
                };
            }""", [fake_sitter()["frames"][0]["world"], fake_track()])
            pg.evaluate("""async () => window.__panel.previzRigAgentRun({ id: 'p6', action: 'pose',
                             args: { model: 'Statue', frame: 70, image: 'D:/refs/sitter.png', fov: 40 } })""")
            sam = pg.evaluate("() => ['Hips', 'LeftHand', 'LeftArm', 'LeftFoot', 'LeftLeg'].map((b) => window.__boneAt(b, 70))")
            queued = pg.evaluate("() => window.__queued")
            # A film read by SAM 3D Body: a graph per part, every frame's person put together and solved.
            pg.evaluate("""async () => window.__panel.previzRigAgentRun({ id: 'v1', action: 'video_motion',
                             args: { model: 'Statue', from: 100, path: 'D:/refs/walk.mp4', via: 'sam3d', film_to: 24,
                                     step: 1, smooth: 0, fov: 45 } })""")
            film_hips = pg.evaluate("() => [window.__boneAt('Hips', 100), window.__boneAt('Hips', 124)]")
            parts = pg.evaluate("() => window.__parts")
        finally:
            pg.close()
        done = {b["id"]: b for k, b in self.requests if k == "agent_done" and b["state"] in ("done", "error")}
        self.assertEqual(done["p1"]["state"], "done", done["p1"])
        self.assertEqual(done["p1"]["result"]["frame"], 10)
        self.assertEqual(done["p1"]["result"]["not_understood"], ["tail"])
        self.assertEqual(keyed, [10])
        (h0, l0, r0, f0, _), (h1, l1, r1, f1, _) = rest, posed
        stand = h0[1] - f0[1]
        # Sitting: the hips come down to about knee height, the feet stay on the floor.
        self.assertLess(h1[1] - f1[1], 0.75 * stand)
        self.assertLess(abs(f1[1] - f0[1]), 0.15 * stand)
        # Arms crossed: each hand has gone over to the other side of the body.
        across = [r0[i] - l0[i] for i in range(3)]               # from the left hand to the right one at rest
        dot = lambda a, b: sum(x * y for x, y in zip(a, b))
        side = [x / math.sqrt(dot(across, across)) for x in across]
        mid = [(l0[i] + r0[i]) / 2 for i in range(3)]
        self.assertGreater(dot([l1[i] - mid[i] for i in range(3)], side), -0.02 * stand)
        self.assertLess(dot([r1[i] - mid[i] for i in range(3)], side), 0.02 * stand)
        self.assertEqual(done["p2"]["state"], "error")
        self.assertIn("sit", done["p2"]["error"])
        names = [p["name"] for p in done["p3"]["result"]["presets"]]
        self.assertIn("arms_crossed", names)
        self.assertIn("upperArm", done["p3"]["result"]["parts"])
        self.assertIn("hand.R", done["p3"]["result"]["contacts"])
        self.assertEqual(done["p4"]["state"], "done", done["p4"])
        self.assertEqual(done["p4"]["result"]["contacts"], ["hand.R", "foot.L"])
        hips, hand, shoulder, foot = once
        floor = f0[1]                                            # the ankle at rest
        self.assertLess(abs(hand[1] - floor), 0.08 * stand, (hand, floor))
        self.assertLess(math.hypot(hand[0] - shoulder[0], hand[2] - shoulder[2]), 0.12 * stand, (hand, shoulder))
        self.assertLess(abs(foot[1] - floor), 0.08 * stand, (foot, floor))
        for a, b in zip(once, twice):
            self.assertLess(math.dist(a, b), 1e-3 * stand, "the same pose asked for again turns nothing further")
        self.assertEqual(done["p5"]["state"], "done", done["p5"])
        self.assertEqual([b["src"] for k, b in self.requests if k == "video_pose"][-1], {"path": "D:/refs/sitter.png"})
        hips, hand, shoulder, foot, thigh = pic
        self.assertLess(hips[1] - foot[1], 0.75 * stand)         # sitting down
        self.assertLess(abs(foot[1] - floor), 0.08 * stand, (foot, floor))
        self.assertLess(hand[1], shoulder[1] - 0.35 * stand)     # the arms hang
        self.assertLess(math.hypot(hand[0] - shoulder[0], hand[2] - shoulder[2]), 0.15 * stand)
        self.assertEqual(done["p5"]["result"].get("read_with"), "mediapipe")
        self.assertEqual(done["p6"]["state"], "done", done["p6"])
        self.assertEqual(done["p6"]["result"]["read_with"], "sam3d")
        self.assertEqual(body_asks[0], {"src": {"path": "D:/refs/sitter.png"}, "fov": 40})
        self.assertEqual(queued["4"]["class_type"], "ImageViewerBodyPose")
        for a, b in zip(pic, sam):                                # the same landmarks: the same pose
            self.assertLess(math.dist(a, b), 1e-3 * stand)
        self.assertEqual(done["v1"]["state"], "done", done["v1"])
        self.assertEqual(done["v1"]["result"]["read_with"], "sam3d")
        self.assertEqual(body_asks[-1], {"src": {"path": "D:/refs/walk.mp4"}, "start": 0, "end": 24, "step": 1, "fov": 45})
        self.assertEqual(parts, [[0, 15], [15, 10]])
        self.assertGreater(film_hips[1][0] - film_hips[0][0], 0.05)   # the person moved across the picture
        self.assertEqual(self.errors, [])

    def _ask(self, pg, aid, action, args=None):
        """The agent's road: a request as rig_routes sends it; the page's answer to /rig/agent_done."""
        pg.evaluate("async ([id, action, args]) => window.__panel.previzRigAgentRun({ id, action, args })", [aid, action, args or {}])
        done = [b for k, b in self.requests if k == "agent_done" and b.get("id") == aid and b["state"] in ("done", "error")]
        self.assertTrue(done, f"no answer to {aid}")
        return done[-1]

    def test_an_agent_request_brings_the_3d_space_up_from_another_tab(self):
        """animate_scene's request reached no page while the viewer was on another tab (show_in_viewer had switched
        it), and the agent could not switch back. The page in front brings the open 3D tab up, else a new scene."""
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            first = pg.evaluate("() => window.__panel.activeTab")
            pg.evaluate("""() => { const P = window.__panel; const k = 'folder_history';
                if (!P.allTabs[k]) { P.allTabs[k] = []; P.tabOrder.push(k); P.tabLabels[k] = 'Viewer'; }
                P.switchTab(k); }""")
            self.assertFalse(pg.evaluate("() => window.__panel.isPrevizTab()"))
            back = self._ask(pg, "b1", "scene_info", {})
            tab = pg.evaluate("() => window.__panel.activeTab")
        finally:
            pg.close()
        self.assertEqual(back["state"], "done", back)
        self.assertEqual(tab, first, "the open 3D tab came back, no new one")
        self.assertEqual(self.errors, [])

    def test_a_turntable_follows_a_driving_car_unasked_and_scene_set_makes_a_sky(self):
        """A turntable round a subject that moves follows it even when follow is not given (a turn about the middle of
        a drive once left the car out of frame most of the time); follow false still turns about one place.
        scene_set environment makes the world's sky (a big sphere as a dome does not show from inside)."""
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            self._ask(pg, "s1", "add_shape", {"type": "box", "name": "Car", "scale": [1.8, 1.4, 4.6]})
            self._ask(pg, "k1", "key_set", {"item": "Car", "prop": "position", "keys": [
                {"frame": 0, "value": [0, 0, -12], "ease": "linear"}, {"frame": 48, "value": [0, 0, 12], "ease": "linear"}]})
            auto = self._ask(pg, "t1", "turntable", {"target": "Car", "from": 0, "to": 48, "distance": 5, "height": 1.5, "name": "Orbit"})
            still = self._ask(pg, "t2", "turntable", {"target": "Car", "from": 0, "to": 48, "follow": False, "name": "Fixed"})
            env = self._ask(pg, "e1", "scene_set", {"environment": {"sky": {"top": "#3a6fb0", "horizon": "#f0c89a"},
                                                                    "sun": {"elevation": 50}}})
            env2 = self._ask(pg, "e2", "scene_set", {"environment": {"fog": {"density": 0.001}}})
            got = pg.evaluate("""() => { const scene = window.__panel.previzScene();
                const keys = (n) => (scene.items.find((i) => i.name === n).tracks.position || []).length;
                const envs = scene.items.filter((i) => i.kind === 'environment');
                return { orbit: keys('Orbit'), fixed: keys('Fixed'), envs: envs.length,
                         top: envs[0] && envs[0].sky.top, sun: envs[0] && envs[0].sun.elevation, fog: envs[0] && envs[0].fog.density }; }""")
        finally:
            pg.close()
        self.assertEqual(auto["state"], "done", auto)
        self.assertTrue(auto["result"]["ranges"][0]["follow"], auto)
        self.assertGreater(got["orbit"], 5, "the pivot is keyed along the drive")
        self.assertFalse(still["result"]["ranges"][0]["follow"])
        self.assertEqual(got["fixed"], 1)
        self.assertEqual(env["state"], "done", env)
        self.assertEqual(got["envs"], 1, "a second scene_set changes the one environment")
        self.assertEqual(got["top"], "#3a6fb0")
        self.assertEqual(got["sun"], 50)
        self.assertEqual(got["fog"], 0.001)
        self.assertEqual(env2["result"]["environment"]["sky"]["top"], "#3a6fb0", "merged, not replaced")
        self.assertEqual(self.errors, [])

    def test_the_agent_builds_a_stand_in_car_and_turns_round_it_while_it_drives(self):
        """add_shape: a group with boxes and wheels under it; turntable follow: the camera keeps turning about the
        car while the car drives, at one car's distance."""
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            car = self._ask(pg, "s1", "add_shape", {"type": "group", "name": "Car"})
            body = self._ask(pg, "s2", "add_shape", {"type": "box", "name": "Body", "parent": "Car", "position": [0, 0.3, 0],
                                                    "scale": [1.8, 0.7, 4.6], "color": "#cc1111"})
            wheel = self._ask(pg, "s3", "add_shape", {"type": "cylinder", "name": "Wheel FL", "parent": "Car",
                                                     "position": [0.9, 0, 1.4], "rotation": [0, 0, 90], "scale": [0.66, 0.25, 0.66]})
            bad = self._ask(pg, "s4", "add_shape", {"type": "teapot"})
            self._ask(pg, "k1", "key_set", {"item": "Car", "prop": "position", "keys": [
                {"frame": 0, "value": [0, 0, 40], "ease": "linear"}, {"frame": 48, "value": [0, 0, -8], "ease": "linear"}]})
            tt = self._ask(pg, "t1", "turntable", {"target": "Car", "from": 0, "to": 48, "follow": True, "name": "Orbit"})
            got = pg.evaluate("""() => { const P = window.__panel, view = P._modelView(), scene = P.previzScene(), T = view.libs.THREE;
                const cam = scene.items.find((i) => i.name === 'Orbit cam'), car = scene.items.find((i) => i.name === 'Car');
                const body = scene.items.find((i) => i.name === 'Body');
                const out = { color: body.color, parent: scene.items.find((i) => i.id === body.parent).name, frames: [] };
                for (const f of [0, 12, 24, 36, 48]) { view.applyFrame(f);
                    const e = view._entries.get(cam.id), c = view._entries.get(car.id);
                    e.root.updateMatrixWorld(true); c.root.updateMatrixWorld(true);
                    out.frames.push([f, e.camera.getWorldPosition(new T.Vector3()).toArray(), c.root.getWorldPosition(new T.Vector3()).toArray(),
                        new T.Vector3(0, 0, -1).applyQuaternion(e.camera.getWorldQuaternion(new T.Quaternion())).toArray()]); }
                view.applyFrame(0); return out; }""")
        finally:
            pg.close()
        self.assertEqual(car["state"], "done", car)
        self.assertEqual(body["result"]["parent"], "Car")
        self.assertEqual(wheel["state"], "done", wheel)
        self.assertEqual(bad["state"], "error")
        self.assertIn("type is one of", bad["error"])
        self.assertEqual(got["color"], "#cc1111")
        self.assertEqual(got["parent"], "Car")
        self.assertEqual(tt["state"], "done", tt)
        self.assertTrue(tt["result"]["ranges"][0]["follow"])
        dist = tt["result"]["ranges"][0]["distance"]
        self.assertLess(dist, 20, "one car's distance, not the whole road's")
        angles = []
        for f, cam, car_at, look in got["frames"]:
            flat = math.hypot(cam[0] - car_at[0], cam[2] - car_at[2])
            self.assertAlmostEqual(flat, dist, delta=0.6, msg=f"frame {f}: the camera stays round the car")
            to = [car_at[0] - cam[0], 0, car_at[2] - cam[2]]
            n = math.hypot(*to)
            self.assertGreater((look[0] * to[0] + look[2] * to[2]) / n, 0.95, f"frame {f} looks at the car")
            angles.append(math.degrees(math.atan2(cam[0] - car_at[0], cam[2] - car_at[2])))
        turned = sum(((b - a + 180) % 360) - 180 for a, b in zip(angles, angles[1:]))
        self.assertAlmostEqual(abs(turned), 360 * 48 / 49, delta=8, msg="a full turn over the range")
        self.assertEqual(self.errors, [])

    def test_the_agent_removes_hides_and_rekeys_without_a_stale_key_left(self):
        """remove_item takes a group with what it holds; item_set hides an item; key_set replace clears the
        channel's old keys between its first and last frame (a stray key once pulled a 360 orbit away)."""
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            self._ask(pg, "a1", "add_shape", {"type": "group", "name": "Proxy"})
            self._ask(pg, "a2", "add_shape", {"type": "box", "name": "Proxy body", "parent": "Proxy"})
            self._ask(pg, "a3", "add_shape", {"type": "box", "name": "Sign"})
            gone = self._ask(pg, "r1", "remove_item", {"item": "Proxy"})
            hid = self._ask(pg, "h1", "item_set", {"item": "Sign", "visible": False})
            self._ask(pg, "c1", "add_camera", {"name": "Cam", "position": [0, 2, 10]})
            self._ask(pg, "k1", "key_set", {"item": "Cam", "prop": "position", "keys": [
                {"frame": 0, "value": [0, 2, 10]}, {"frame": 119, "value": [0, 6, -30]}]})
            re = self._ask(pg, "k2", "key_set", {"item": "Cam", "prop": "position", "replace": True, "keys": [
                {"frame": 0, "value": [0, 2, 10]}, {"frame": 60, "value": [10, 2, 0]}, {"frame": 120, "value": [0, 2, 10]}]})
            got = pg.evaluate("""() => { const scene = window.__panel.previzScene();
                const cam = scene.items.find((i) => i.name === 'Cam'), sign = scene.items.find((i) => i.name === 'Sign');
                return { names: scene.items.map((i) => i.name), sign: sign.visible,
                         frames: cam.tracks.position.map((k) => k.f) }; }""")
        finally:
            pg.close()
        self.assertEqual(gone["state"], "done", gone)
        self.assertEqual(sorted(gone["result"]["removed"]), ["Proxy", "Proxy body"])
        self.assertNotIn("Proxy", got["names"])
        self.assertNotIn("Proxy body", got["names"])
        self.assertEqual(hid["result"]["visible"], False)
        self.assertIs(got["sign"], False)
        self.assertEqual(re["result"]["cleared"], 2)
        self.assertEqual(got["frames"], [0, 60, 120])
        self.assertEqual(self.errors, [])

    def test_add_model_sizes_it_and_a_turntable_waits_for_it_to_load(self):
        """add_model size = its longest side in metres (an agent once read "4.7 m" as a scale and made a 9 m car);
        a turntable right after add_model waits for the model instead of "nothing to measure"."""
        pg = self.page()
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            # A slow load: the model's item lands at once, its file a moment later (as a 15 MB GLB does).
            pg.evaluate("""async () => { const P = window.__panel;
                const S = await import('/extensions/viewer/imageViewer_scene3d.js');
                P.previzAddModels = async (items) => { const scene = P.previzScene();
                    const it = S.makeModelItem({ url: '/media/statue.glb', filename: 'statue.glb' }, 'Car');
                    scene.items.push(it);
                    setTimeout(() => P.previzChanged({ reload: true }), 1500);
                    return 1; }; }""")
            # ComfyUI's /view: statue.glb is in the output folder, nothing else is.
            pg.evaluate("""() => { const was = window.__fetchApi;
                window.__fetchApi = async (p, o) => { if (!p.startsWith('/view?')) return was(p, o);
                    const q = new URLSearchParams(p.split('?')[1]);
                    const there = q.get('filename') === 'statue.glb' && q.get('type') === 'output';
                    return { ok: there, status: there ? 200 : 404, json: async () => ({}) }; }; }""")
            gone = self._ask(pg, "m0", "add_model", {"path": "output/agent/models/nope.glb", "name": "Nope"})
            added = self._ask(pg, "m1", "add_model", {"path": "statue.glb", "name": "Car", "size": 4.7})
            self._ask(pg, "k1", "key_set", {"item": "Car", "prop": "position", "keys": [
                {"frame": 0, "value": [0, 0, -10], "ease": "linear"}, {"frame": 48, "value": [0, 0, 10], "ease": "linear"}]})
            tt = self._ask(pg, "t1", "turntable", {"target": "Car", "from": 0, "to": 48, "follow": True, "distance": 5})
            long = pg.evaluate("""() => { const P = window.__panel, view = P._modelView(), T = view.libs.THREE;
                const it = P.previzScene().items.find((i) => i.name === 'Car'); view.applyFrame(0);
                const e = view._entries.get(it.id); e.root.updateMatrixWorld(true);
                const s = new T.Box3().setFromObject(e.root).getSize(new T.Vector3()); return Math.max(s.x, s.y, s.z); }""")
        finally:
            pg.close()
        self.assertEqual(gone["state"], "error", gone)
        self.assertIn("no such file", gone["error"])
        self.assertIn("output folder", gone["error"])
        self.assertEqual(added["state"], "done", added)
        self.assertEqual(added["result"]["size"], 4.7)
        self.assertAlmostEqual(long, 4.7, delta=0.05)
        self.assertEqual(tt["state"], "done", tt)
        self.assertTrue(tt["result"]["ranges"][0]["follow"])
        self.assertEqual(self.errors, [])

    def test_set_camera_moves_and_aims_the_camera(self):
        """set_camera takes position / look_at / rotation as add_camera does (it once answered ok and moved nothing);
        a camera whose position animates gets a key at the frame instead."""
        pg = self.page()
        look = """([name, f]) => { const P = window.__panel, view = P._modelView(), scene = P.previzScene();
            const c = scene.items.find((i) => i.name === name); const e = view._entries.get(c.id); view.applyFrame(f);
            e.root.updateMatrixWorld(true); const T = view.libs.THREE;
            const p = e.camera.getWorldPosition(new T.Vector3()).toArray();
            const d = new T.Vector3(0, 0, -1).applyQuaternion(e.camera.getWorldQuaternion(new T.Quaternion())).toArray();
            view.applyFrame(0); return [p, d]; }"""
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            add = self._ask(pg, "a1", "add_camera", {"name": "Road", "position": [0, -50, 0], "look_at": [0, 0, 10]})
            moved = self._ask(pg, "a2", "set_camera", {"camera": "Road", "position": [0, 5.8, -50], "look_at": [-30, 4, 100], "fov": 40})
            p, d = pg.evaluate(look, ["Road", 0])
            key0 = self._ask(pg, "a3", "key_set", {"item": "Road", "prop": "position", "frame": 0, "value": [0, 5.8, -50]})
            keyed = self._ask(pg, "a4", "set_camera", {"camera": "Road", "position": [0, 5.8, -30], "frame": 20, "zoom": 2})
            p20, _ = pg.evaluate(look, ["Road", 20])
            p0, _ = pg.evaluate(look, ["Road", 0])
            bad = self._ask(pg, "a5", "set_camera", {"camera": "Road", "position": [1, 2]})
            # An orbit keyed with set_camera alone: every call keys the place AND the aim.
            self._ask(pg, "o0", "add_camera", {"name": "Orbit", "position": [8, 1.6, 0], "look_at": [0, 1, 0]})
            for i, (fr, pos) in enumerate([(0, [8, 1.6, 0]), (10, [0, 1.6, 8]), (20, [-8, 1.6, 0])]):
                self._ask(pg, f"o{i + 1}", "set_camera", {"camera": "Orbit", "frame": fr, "position": pos, "look_at": [0, 1, 0]})
            orbit = [pg.evaluate(look, ["Orbit", fr]) for fr in (0, 10, 20)]
        finally:
            pg.close()
        self.assertEqual(add["state"], "done", add)
        self.assertEqual(moved["state"], "done", moved)
        self.assertEqual(moved["result"]["changed"], ["position", "rotation", "fov"])
        for got, want in zip(p, [0, 5.8, -50]):
            self.assertAlmostEqual(got, want, delta=1e-4)
        to = [-30, 4 - 5.8, 150]
        n = math.hypot(*to)
        self.assertGreater(sum(d[i] * to[i] / n for i in range(3)), 0.9999, (d, "it looks at look_at"))
        self.assertEqual(key0["state"], "done", key0)
        self.assertEqual(keyed["state"], "done", keyed)
        self.assertEqual(keyed["result"]["ignored"], ["zoom"])
        self.assertAlmostEqual(p20[2], -30, delta=1e-4)
        self.assertAlmostEqual(p0[2], -50, delta=1e-4, msg="the key at frame 0 stays")
        self.assertEqual(bad["state"], "error")
        self.assertIn("[x, y, z]", bad["error"])
        for p_, d_ in orbit:
            to = [0 - p_[0], 1 - p_[1], 0 - p_[2]]
            n = math.hypot(*to)
            self.assertGreater(sum(d_[i] * to[i] / n for i in range(3)), 0.999, (p_, d_, "each key looks at the centre"))
        self.assertEqual(self.errors, [])

    def test_the_agent_makes_clips_and_renders_a_turntable_of_each(self):
        """animate_scene's road: AI takes as clips, a clip placed, one turntable rig keyed per clip, a render per clip,
        keys, layers, display layers, set-driven keys, IK/FK, USD and the scene in viewerState."""
        pg = self.page()
        frames, encodes, usd = [], [], []

        def frame(route, request):
            b = json.loads(request.post_data or "{}")
            frames.append((b["name"], b["index"]))
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"path": f"D:/out/previz/{b['name']}/{b['index']:04d}.png", "dir": f"D:/out/previz/{b['name']}"}))

        def encode(route, request):
            b = json.loads(request.post_data or "{}")
            encodes.append(b)
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"path": f"D:/out/previz/{b['name']}.mp4", "relative": f"previz/{b['name']}.mp4"}))

        def usd_export(route, request):
            b = json.loads(request.post_data or "{}")
            usd.append(b)
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"path": "D:/out/stages/shot_v001.usda", "relative": "stages/shot_v001.usda"}))
        pg.route("**/imageviewer/previz_frame", frame)
        pg.route("**/imageviewer/previz_encode", encode)
        pg.route("**/imageviewer/usd_export", usd_export)
        try:
            pg.evaluate(OPEN, ["statue.glb", "Statue"])
            pg.evaluate("async () => window.__panel.previzAutoRig(window.__hero, { seed: 7 })")
            take = self._ask(pg, "m1", "motion", {"model": "Statue", "prompt": "A person walks forward.", "from": 0, "to": 23, "as_clip": True})
            info = self._ask(pg, "s1", "scene_info")
            src = info["result"]["scene"]["clips"]["sources"][0]["name"]
            placed = self._ask(pg, "c1", "clip_place", {"source": src, "at": 30})
            sped = self._ask(pg, "c2", "clip_set", {"clip": placed["result"]["clip"], "name": "Fast walk", "speed": 2})
            listed = self._ask(pg, "c3", "clip_list")
            tt = self._ask(pg, "t1", "turntable", {"clips": "all", "degrees": 360, "follow": False})
            orbit = pg.evaluate("""() => { const P = window.__panel, view = P._modelView(), scene = P.previzScene();
                const cam = scene.items.find((i) => i.kind === 'camera' && i.name === 'Turntable cam');
                const e = view._entries.get(cam.id); const out = [];
                for (const f of [0, 6, 12, 18, 30, 33, 36]) { view.applyFrame(f); e.root.updateMatrixWorld(true);
                    const p = e.camera.getWorldPosition(new view.libs.THREE.Vector3());
                    const d = new view.libs.THREE.Vector3(0, 0, -1).applyQuaternion(e.camera.getWorldQuaternion(new view.libs.THREE.Quaternion()));
                    out.push([f, p.toArray(), d.toArray()]); }
                view.applyFrame(0); return out; }""")
            renders = []
            for i, rg in enumerate(tt["result"]["ranges"]):
                renders.append(self._ask(pg, f"r{i}", "render", {"clip": rg["clip"], "camera": "Turntable cam",
                                                                  "name": f"turn_{i}", "add_node": False, "width": 64, "height": 36}))
            blast = self._ask(pg, "pb", "playblast", {"from": 0, "to": 3, "camera": "Turntable cam", "hud": False, "scale": 25})
            ik = pg.evaluate("() => window.__panel.previzScene().items.find((i) => i.kind === 'control' && i.control.type === 'ik').name")
            fk = pg.evaluate("() => window.__panel.previzScene().items.find((i) => i.kind === 'control' && i.control.type === 'fk').name")
            sw = self._ask(pg, "ik1", "ikfk_switch", {"control": ik, "to": "fk", "frame": 5})
            key = self._ask(pg, "k1", "key_set", {"item": fk, "prop": "rotation", "keys": [{"frame": 2, "value": [10, 0, 0]}, {"frame": 8, "axis": "y", "value": 25}]})
            keys = self._ask(pg, "k2", "key_list", {"item": fk, "frame": 8})
            kdel = self._ask(pg, "k3", "key_delete", {"item": fk, "prop": "rotation", "frame": 2})
            lay = self._ask(pg, "l1", "layer_add", {"name": "Fix", "mode": "additive"})
            lset = self._ask(pg, "l2", "layer_set", {"layer": "Fix", "weight": 0.5, "mute": True})
            dl = self._ask(pg, "d1", "display_layer_add", {"name": "set", "items": ["Statue"]})
            dset = self._ask(pg, "d2", "display_layer_set", {"layer": "set", "visible": False, "mode": "template"})
            attr = self._ask(pg, "x1", "attr_add", {"item": fk, "name": "fist", "min": 0, "max": 1})
            sdk = self._ask(pg, "x2", "sdk_key", {"driver": {"item": fk, "prop": "attr:fist"}, "driver_value": 1,
                                                  "driven": [{"item": ik, "prop": "position", "axis": "y", "value": 0.3}], "frame": 0})
            cam = self._ask(pg, "cam", "add_camera", {"name": "Wide", "position": [4, 2, 4], "look_at": [0, 1, 0], "fov": 30, "active": False})
            look = pg.evaluate("""() => { const P = window.__panel, view = P._modelView(), scene = P.previzScene();
                const c = scene.items.find((i) => i.name === 'Wide'); const e = view._entries.get(c.id); view.applyFrame(0);
                e.root.updateMatrixWorld(true);
                return new view.libs.THREE.Vector3(0, 0, -1).applyQuaternion(e.camera.getWorldQuaternion(new view.libs.THREE.Quaternion())).toArray(); }""")
            split = self._ask(pg, "c4", "clip_split", {"clip": "Fast walk", "at": 33})
            bad = self._ask(pg, "e1", "clip_set", {"clip": "nobody"})
            stage = self._ask(pg, "u1", "export_usd", {"name": "shot"})
            state = pg.evaluate("() => window.__panel.agentViewerState().scene3d")
            undo = pg.evaluate("() => window.__panel._undoState().past.map((s) => s.label).slice(-4)")
        finally:
            pg.close()
        self.assertEqual(take["state"], "done", take)
        self.assertEqual(take["result"]["clip"], "AI takes")
        self.assertEqual(placed["state"], "done", placed)
        self.assertEqual([placed["result"]["from"], placed["result"]["to"]], [30, 53])
        self.assertEqual(sped["state"], "done", sped)
        self.assertEqual([sped["result"]["from"], sped["result"]["to"], sped["result"]["speed"]], [30, 41, 2], "a speed keeps the source: half as long")
        ranges = [[c["name"], c["from"], c["to"]] for c in listed["result"]["turntable_ranges"]]
        self.assertEqual(ranges[1], ["Fast walk", 30, 41])
        self.assertEqual(ranges[0][1:], [0, 23])
        self.assertEqual(tt["state"], "done", tt)
        self.assertEqual([[r["from"], r["to"]] for r in tt["result"]["ranges"]], [[0, 23], [30, 41]])
        # The camera goes round the subject: the same distance from its centre, looking at it, a quarter turn every 6 frames.
        c0 = tt["result"]["ranges"][0]["center"]
        dist = tt["result"]["ranges"][0]["distance"]
        for f, p, d in orbit[:4]:
            flat = math.hypot(p[0] - c0[0], p[2] - c0[2])
            self.assertAlmostEqual(flat, dist, delta=1e-3 * max(1, dist))
            to = [c0[i] - p[i] for i in range(3)]
            n = math.hypot(*to)
            self.assertGreater(sum(d[i] * to[i] / n for i in range(3)), 0.999, f"frame {f} looks at the subject")
        a0 = math.atan2(orbit[0][1][0] - c0[0], orbit[0][1][2] - c0[2])
        a6 = math.atan2(orbit[1][1][0] - c0[0], orbit[1][1][2] - c0[2])
        self.assertAlmostEqual(abs(math.degrees(a6 - a0)) % 360, 90, delta=0.5)
        self.assertGreater(orbit[0][1][2], c0[2], "it starts in front of the character (+Z)")
        # Each clip's render: its own frames, through the turntable camera.
        for i, (r, (a, b)) in enumerate(zip(renders, [(0, 23), (30, 41)])):
            self.assertEqual(r["state"], "done", r)
            self.assertEqual(r["result"]["path"], f"D:/out/previz/turn_{i}.mp4")
            self.assertEqual(sorted(x for n, x in frames if n == f"turn_{i}"), list(range(a, b + 1)))
        self.assertEqual(blast["state"], "done", blast)
        self.assertEqual(sorted(x for n, x in frames if n.endswith("_playblast")), [0, 1, 2, 3])
        self.assertEqual(sw["state"], "done", sw)
        self.assertEqual(sw["result"]["ikfk"], 0)
        self.assertEqual(key["state"], "done", key)
        self.assertEqual(key["result"]["keys"], 2)
        rot = {k["frame"]: k["value"] for k in keys["result"]["tracks"]["rotation"]}
        self.assertAlmostEqual(rot[8][1], 25, delta=1e-6)
        self.assertEqual(kdel["result"]["frames_cleared"], 1)
        self.assertEqual(lay["state"], "done", lay)
        self.assertEqual(lset["state"], "done", lset)
        self.assertEqual([lset["result"]["weight"], lset["result"]["mute"]], [0.5, True])
        self.assertEqual(dl["result"]["members"], 1)
        self.assertEqual([dset["result"]["visible"], dset["result"]["mode"]], [False, "template"])
        self.assertEqual(attr["result"]["prop"], "attr:fist")
        self.assertEqual(sdk["state"], "done", sdk)
        self.assertEqual(sdk["result"]["keyed"], 1)
        to = [-4, -1, -4]
        n = math.hypot(*to)
        self.assertGreater(sum(look[i] * to[i] / n for i in range(3)), 0.999, (look, "add_camera looks at its look_at"))
        self.assertEqual(split["state"], "done", split)
        self.assertEqual(bad["state"], "error")
        self.assertIn("no clip named nobody", bad["error"])
        self.assertEqual(stage["result"]["path"], "D:/out/stages/shot_v001.usda")
        self.assertEqual(usd[0]["format"], "usda")
        self.assertIn("Turntable cam", state["cameras"])
        self.assertEqual(state["active_camera"], "Turntable cam")
        self.assertTrue(any(c["name"] == "Fast walk" for c in state["clips"]), state)
        self.assertEqual(state["anim_layers"][0]["name"], "Fix")
        self.assertEqual(state["display_layers"][0]["visible"], False)
        self.assertIn("split clip", undo, "each change is an undo step")
        self.assertEqual(self.errors, [])


if __name__ == "__main__":
    unittest.main()
