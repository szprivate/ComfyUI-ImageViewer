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
        "Content-Security-Policy": "default-src 'self'; connect-src 'self' wss:; img-src 'self' blob: data:; style-src 'unsafe-inline'"})


async def bridge(request):
    origin = request.headers.get("Origin", "")
    if (request.remote not in ("127.0.0.1", "::1") or urlsplit(origin).netloc != request.host
            or urlsplit(origin).hostname not in ("localhost", "127.0.0.1", "::1")):
        raise web.HTTPForbidden()
    owner = web.WebSocketResponse(heartbeat=20, max_msg_size=12*1024*1024)
    await owner.prepare(request)
    peer = None
    token = secrets.token_urlsafe(18)
    claimed = False
    runner = None

    async def join(req):
        nonlocal peer, claimed
        if claimed or req.headers.get("Origin", "https://" + req.host) != "https://" + req.host:
            raise web.HTTPForbidden()
        ws = web.WebSocketResponse(heartbeat=15, max_msg_size=2048)
        await ws.prepare(req)
        try:
            auth = await ws.receive(timeout=8)
        except asyncio.TimeoutError:
            await ws.close(code=1008)
            return ws
        if (claimed or auth.type != WSMsgType.TEXT or not secrets.compare_digest(auth.data.encode(), token.encode())):
            await ws.close(code=1008)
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
        if address not in options:
            raise ValueError("Choose a private LAN address.")
        ctx, fingerprint = await asyncio.to_thread(tls, address)
        app = web.Application()
        app.router.add_get("/control", join)
        app.router.add_get("/", asset)
        app.router.add_get("/{file}", asset)
        runner = web.AppRunner(app, shutdown_timeout=1)
        await runner.setup()
        site = web.TCPSite(runner, address, int(os.getenv("IMAGEVIEWER_VCAM_PORT", "0")), ssl_context=ctx)
        await site.start()
        name = os.getenv("IMAGEVIEWER_VCAM_HOST") or address
        if not re.fullmatch(r"[a-zA-Z0-9.-]+", name):
            raise ValueError("IMAGEVIEWER_VCAM_HOST must be a hostname without a port.")
        url = f"https://{name}:{runner.addresses[0][1]}/#{token}.{fingerprint}"
        try:
            image = await asyncio.to_thread(qr, url)
        except (ImportError, AttributeError):
            image = None
        await owner.send_json({"event": "pair", "url": url, "qr": image})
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
        if peer is not None:
            await peer.close()
        if runner:
            await runner.cleanup()
        await owner.close()
    return owner
