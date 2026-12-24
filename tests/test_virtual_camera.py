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
                    async with client.get(base+"/system_stats", ssl=pin) as page:
                        self.assertEqual(page.status, 404)
                    endpoint = base+"/control"
                    async with client.ws_connect(endpoint, ssl=pin) as wrong:
                        await wrong.send_str("wrong")
                        self.assertEqual((await wrong.receive()).type, WSMsgType.CLOSE)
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
