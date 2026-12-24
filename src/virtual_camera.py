"""One local viewer owns a short-lived LAN listener. No ComfyUI routes on that listener."""
import asyncio
import base64
import datetime
import ipaddress
import json
import os
import re
from pathlib import Path
import secrets
import socket
import shutil
import subprocess
import errno
import ssl
import tempfile
from urllib.parse import urlsplit

from aiohttp import web, WSMsgType

ROOT = Path(__file__).resolve().parents[1]
ASSETS = {"": ROOT / "vcam/index.html", "controller.js": ROOT / "vcam/controller.js",
          **{n: ROOT / "vendor/three" / n for n in ("three.module.js", "three.core.js")}}
NETWORKS = [ipaddress.ip_network(n) for n in ("192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12")]


def addresses():
    candidates = []
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        try:
            # Route lookup only. No packet is sent.
            sock.connect(("192.0.2.1", 9))
            candidates.append(sock.getsockname()[0])
        except OSError:
            pass
    try:
        candidates.extend(socket.gethostbyname_ex(socket.gethostname())[2])
    except OSError:
        pass
    return list(dict.fromkeys(a for a in candidates if any(ipaddress.ip_address(a) in n for n in NETWORKS)))


def tls(address):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    cert_path = os.getenv("IMAGEVIEWER_VCAM_CERT")
    if cert_path:
        ctx.load_cert_chain(cert_path, os.environ["IMAGEVIEWER_VCAM_KEY"])
        cert = x509.load_pem_x509_certificate(Path(cert_path).read_bytes())
    else:
        key = ec.generate_private_key(ec.SECP256R1())
        name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, address)])
        now = datetime.datetime.now(datetime.timezone.utc)
        cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
                .serial_number(x509.random_serial_number()).not_valid_before(now-datetime.timedelta(minutes=5))
                .not_valid_after(now+datetime.timedelta(days=1))
                .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address(address))]), False)
                .add_extension(x509.ExtendedKeyUsage([x509.ExtendedKeyUsageOID.SERVER_AUTH]), False)
                .sign(key, hashes.SHA256()))
        with tempfile.TemporaryDirectory() as tmp:
            pem = Path(tmp)/"session.pem"
            pem.write_bytes(cert.public_bytes(serialization.Encoding.PEM) + key.private_bytes(
                serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
            ctx.load_cert_chain(pem)
    return ctx, cert.fingerprint(hashes.SHA256()).hex()


def qr(url):
    import cv2
    code = cv2.QRCodeEncoder_create().encode(url)
    image = cv2.copyMakeBorder(code, 4, 4, 4, 4, cv2.BORDER_CONSTANT, value=255)
    return "data:image/png;base64," + base64.b64encode(cv2.imencode(".png", image)[1]).decode()


async def asset(request):
    file = ASSETS.get(request.match_info.get("file", ""))
    if not file:
        raise web.HTTPNotFound()
    return web.FileResponse(file, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'self'; connect-src 'self' wss: ws://localhost:9443; img-src 'self' blob: data:; style-src 'unsafe-inline'"})


def adb(*args):
    binary = shutil.which("adb")
    if not binary:
        for directory in ("/opt/homebrew/bin", "/usr/local/bin", Path.home() / "Library/Android/sdk/platform-tools"):
            path = Path(directory) / "adb"
            if path.is_file():
                binary = str(path)
                break
    if not binary:
        raise ValueError("Install Android platform tools on your Mac (brew install --cask android-platform-tools).")
    try:
        result = subprocess.run([binary, "-d", *args], capture_output=True, text=True, timeout=10)
    except subprocess.TimeoutExpired:
        raise ValueError("USB timed out. Accept USB debugging in the Quest and retry.")
    if result.returncode:
        raise ValueError("Check the USB cable, authorize debugging and connect only one headset. " + result.stderr.strip()[:160])
    return result.stdout


async def bridge(request):
    origin = request.headers.get("Origin", "")
    if (request.remote not in ("127.0.0.1", "::1") or urlsplit(origin).netloc != request.host
            or urlsplit(origin).hostname not in ("localhost", "127.0.0.1", "::1")):
        raise web.HTTPForbidden()
    owner = web.WebSocketResponse(heartbeat=20, max_msg_size=12*1024*1024)
    await owner.prepare(request)
    peer = None
    token = secrets.token_urlsafe(18)
    pin = f"{secrets.randbelow(1000000):06d}"
    attempts = 5
    expires = 0
    usb = forwarded = False
    claimed = False
    runner = None

    async def join(req):
        nonlocal peer, claimed, attempts
        expected = "http://localhost:9443" if usb else "https://" + req.host
        if claimed or req.headers.get("Origin", expected) != expected:
            raise web.HTTPForbidden()
        ws = web.WebSocketResponse(heartbeat=15, max_msg_size=2048)
        await ws.prepare(req)
        try:
            auth = await ws.receive(timeout=8)
        except asyncio.TimeoutError:
            await ws.close(code=1008)
            return ws
        if claimed or auth.type != WSMsgType.TEXT or asyncio.get_running_loop().time() >= expires:
            await ws.close(code=1008)
            return ws
        if not secrets.compare_digest(auth.data.encode(), token.encode()):
            if not attempts or not secrets.compare_digest(auth.data.encode(), pin.encode()):
                attempts = max(0, attempts - 1)
                await ws.close(code=1008, message=b"wrong" if attempts else b"locked")
                return ws
        claimed = True
        peer = ws
        try:
            await owner.send_json({"event": "paired"})
            async for msg in ws:
                if msg.type == WSMsgType.TEXT:
                    try:
                        packet = json.loads(msg.data)
                        if isinstance(packet, dict):
                            # Never let device-supplied fields act as bridge events.
                            await owner.send_str(json.dumps({"event": "input", "data": packet}, allow_nan=False))
                    except (ValueError, RecursionError):
                        continue
        finally:
            await owner.close()
        return ws

    try:
        options = await asyncio.to_thread(addresses)
        await owner.send_json({"event": "addresses", "options": options})
        choice = await owner.receive(timeout=120)
        if choice.type != WSMsgType.TEXT:
            return owner
        address = choice.data
        usb = address == "quest-usb"
        if usb:
            address = "127.0.0.1"
        elif address not in options:
            raise ValueError("Choose a private LAN address.")
        ctx, fingerprint = (None, None) if usb else await asyncio.to_thread(tls, address)
        app = web.Application()
        app.router.add_get("/control", join)
        app.router.add_get("/", asset)
        app.router.add_get("/{file}", asset)
        runner = web.AppRunner(app, shutdown_timeout=1)
        await runner.setup()
        port = 0 if usb else int(os.getenv("IMAGEVIEWER_VCAM_PORT", "9443"))
        try:
            await web.TCPSite(runner, address, port, ssl_context=ctx).start()
        except OSError as exc:
            if usb or exc.errno != errno.EADDRINUSE or "IMAGEVIEWER_VCAM_PORT" in os.environ:
                raise
            await web.TCPSite(runner, address, 0, ssl_context=ctx).start()
        bound = runner.addresses[0][1]
        image = None
        if usb:
            url = "http://localhost:9443/"
            await asyncio.to_thread(adb, "reverse", "--no-rebind", "tcp:9443", f"tcp:{bound}")
            forwarded = True
            try:
                await asyncio.to_thread(adb, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", url)
            except (OSError, ValueError):
                pass  # The headset can still open the displayed address manually.
        else:
            name = os.getenv("IMAGEVIEWER_VCAM_HOST") or address
            if not re.fullmatch(r"[a-zA-Z0-9.-]+", name):
                raise ValueError("IMAGEVIEWER_VCAM_HOST must be a hostname without a port.")
            url = f"https://{name}:{bound}/#{token}.{fingerprint}"
            try:
                image = await asyncio.to_thread(qr, url)
            except (ImportError, AttributeError):
                pass
        expires = asyncio.get_running_loop().time() + 180
        await owner.send_json({"event": "pair", "url": url, "qr": image, "pin": pin})
        while not owner.closed:
            msg = await owner.receive(timeout=60 if claimed else 180)
            if msg.type not in (WSMsgType.BINARY, WSMsgType.TEXT):
                break
            if peer and not peer.closed:
                if msg.type == WSMsgType.BINARY:
                    await peer.send_bytes(msg.data)
                else:
                    await peer.send_str(msg.data)
    except (asyncio.TimeoutError, ConnectionError):
        pass
    except (OSError, KeyError, ValueError, ImportError, AttributeError) as exc:
        await owner.send_json({"event": "error", "message": str(exc)})
    finally:
        if forwarded:
            try:
                await asyncio.to_thread(adb, "reverse", "--remove", "tcp:9443")
            except (OSError, ValueError):
                pass
        if peer is not None:
            await peer.close()
        if runner:
            await runner.cleanup()
        await owner.close()
    return owner
