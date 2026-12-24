"""Loopback-only test of the actual TLS listener, QR and ownership boundary."""
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

from aiohttp import web, ClientSession, WSServerHandshakeError, Fingerprint, WSMsgType
from aiohttp.test_utils import TestServer
from src import virtual_camera as vc


class VirtualCameraTests(unittest.IsolatedAsyncioTestCase):
    async def test_pair(self):
        app = web.Application()
        app.router.add_get("/vcam", vc.bridge)
        async with TestServer(app) as server, ClientSession() as client:
            url = server.make_url("/vcam")
            with self.assertRaises(WSServerHandshakeError):
                await client.ws_connect(url, origin="https://other.invalid")
            with patch.object(vc, "addresses", return_value=["127.0.0.1"]):
                async with client.ws_connect(url, origin=str(url.origin())) as owner:
                    self.assertEqual((await owner.receive_json())["options"], ["127.0.0.1"])
                    await owner.send_str("127.0.0.1")
                    msg = await owner.receive_json()
                    self.assertTrue(msg["qr"].startswith("data:image/png;base64,"))
                    link = urlsplit(msg["url"])
                    token, digest = link.fragment.split(".")
                    pin = Fingerprint(bytes.fromhex(digest))
                    base = f"https://{link.netloc}"
                    async with client.get(base, ssl=pin) as page:
                        self.assertIn("Virtual Camera", await page.text())
                    async with client.get(base+"/manifest.webmanifest", ssl=pin) as page:
                        manifest = await page.json()
                        self.assertEqual(manifest["display"], "standalone")
                        self.assertEqual(manifest["start_url"], "/")
                        self.assertNotIn(token, str(manifest))
                    async with client.get(base+"/system_stats", ssl=pin) as page:
                        self.assertEqual(page.status, 404)
                    endpoint = base+"/control"
                    async with client.ws_connect(endpoint, ssl=pin) as wrong:
                        await wrong.send_str("wrong")
                        self.assertEqual((await wrong.receive()).extra, "wrong")
                    for i in range(5):
                        async with client.ws_connect(endpoint, ssl=pin) as retry:
                            await retry.send_str(msg["pin"] if i == 4 else "wrong")
                            self.assertEqual((await retry.receive()).extra, "locked" if i >= 3 else "wrong")
                    async with client.ws_connect(endpoint, ssl=pin) as device:
                        await device.send_str(token)
                        self.assertEqual((await owner.receive_json())["event"], "paired")
                        with self.assertRaises(WSServerHandshakeError):
                            await client.ws_connect(endpoint, ssl=pin)
                        await device.send_json({"p":[1,2,3],"q":[0,0,0,1]})
                        self.assertEqual((await owner.receive_json())["data"]["p"], [1,2,3])
                        await owner.send_bytes(b"jpeg")
                        self.assertEqual(await device.receive_bytes(), b"jpeg")
                    self.assertEqual((await owner.receive(timeout=4)).type, WSMsgType.CLOSE)

    async def test_usb_pair(self):
        app = web.Application()
        app.router.add_get("/vcam", vc.bridge)
        with patch.object(vc, "addresses", return_value=[]), patch.object(vc, "adb") as adb:
            async with TestServer(app) as server, ClientSession() as client:
                url = server.make_url("/vcam")
                async with client.ws_connect(url, origin=str(url.origin())) as owner:
                    await owner.receive_json()
                    await owner.send_str("quest-usb")
                    msg = await owner.receive_json()
                    self.assertEqual(msg["url"], "http://localhost:9443/")
                    self.assertRegex(msg["pin"], r"^[0-9]{6}$")
                    reverse = adb.call_args_list[0].args
                    self.assertEqual(reverse[:3], ("reverse", "--no-rebind", "tcp:9443"))
                    endpoint = "http://127.0.0.1:" + reverse[-1].split(":")[1] + "/control"
                    with self.assertRaises(WSServerHandshakeError):
                        await client.ws_connect(endpoint, origin="http://other.invalid")
                    async with client.ws_connect(endpoint, origin=msg["url"][:-1]) as device:
                        await device.send_str(msg["pin"])
                        self.assertEqual((await owner.receive_json())["event"], "paired")
                await server.close()
            adb.assert_called_with("reverse", "--remove", "tcp:9443")
