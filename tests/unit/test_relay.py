#!/usr/bin/env python3
"""The app-window relay against a fake app. Needs h11 (as Home Lab's own environment has) and a test certificate:
   tests/unit/run-relay-test.sh   (runs this in a python container)"""
import asyncio
import hashlib
import json
import os
import ssl
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))
import relay  # noqa: E402

CERT, KEY = os.environ["CERT"], os.environ["KEY"]
COOKIE = "__Host-homelab"
GOOD = "goodtoken"
fails, checks = [], 0


def check(name, ok, detail=""):
    global checks
    checks += 1
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f"  ({detail})"))
    if not ok:
        fails.append(name)


def auth(cookie, authorization, ip, agent):
    if f"{COOKIE}={GOOD}" in cookie or authorization == "Basic dDp0ZXN0cGFzczEyMw==":
        return "ok"
    return "bad" if authorization else "none"


# ---------------------------------------------------------------- fake app ----
async def app(reader, writer):
    try:
        while True:
            head = await reader.readuntil(b"\r\n\r\n")
            lines = head.decode().split("\r\n")
            method, target, _ = lines[0].split(" ", 2)
            hdr = {}
            for ln in lines[1:]:
                if ":" in ln:
                    k, v = ln.split(":", 1)
                    hdr.setdefault(k.strip().lower(), []).append(v.strip())
            body = b""
            if "content-length" in hdr:
                body = await reader.readexactly(int(hdr["content-length"][0]))
            elif "chunked" in ",".join(hdr.get("transfer-encoding", [])):
                while True:
                    size = int((await reader.readuntil(b"\r\n")).strip(), 16)
                    chunk = await reader.readexactly(size + 2)
                    if size == 0:
                        break
                    body += chunk[:-2]
            if target == "/hello":
                out = json.dumps(hdr).encode()
                writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\nX-Frame-Options: DENY\r\n"
                             b"Content-Security-Policy: default-src 'self'; frame-ancestors 'none'\r\n"
                             b"Set-Cookie: __Host-homelab=evil; Path=/\r\nSet-Cookie: app=1; Path=/\r\n\r\n" % len(out) + out)
            elif target == "/echo":
                digest = hashlib.sha256(body).hexdigest().encode()
                writer.write(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n%x\r\n%s\r\n0\r\n\r\n" % (len(digest), digest))
            elif target == "/big":
                data = b"x" * (5 * 1024 * 1024)
                writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n" % len(data) + data)
            elif target == "/redir":
                writer.write(b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:18080/login?x=1\r\nContent-Length: 0\r\n\r\n")
            elif target == "/head":
                writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 1234\r\n\r\n" + (b"" if method == "HEAD" else b"y" * 1234))
            elif target == "/close":
                writer.write(b"HTTP/1.0 200 OK\r\n\r\nbye till close")
                await writer.drain()
                writer.close()
                return
            elif target == "/ws":
                writer.write(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhi-")
                await writer.drain()
                while True:
                    data = await reader.read(100)
                    if not data:
                        return
                    writer.write(data[::-1])
                    await writer.drain()
            await writer.drain()
    except (asyncio.IncompleteReadError, ConnectionError):
        pass
    finally:
        writer.close()


# --------------------------------------------------------------- client ----
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE


async def open_(port):
    return await asyncio.open_connection("127.0.0.1", port, ssl=CTX)


async def read_response(r, method="GET"):
    head = (await r.readuntil(b"\r\n\r\n")).decode()
    status = int(head.split(" ", 2)[1])
    hdrs = []
    for ln in head.split("\r\n")[1:]:
        if ":" in ln:
            k, v = ln.split(":", 1)
            hdrs.append((k.strip().lower(), v.strip()))
    d = dict(hdrs)
    body = b""
    if method == "HEAD" or status in (101, 204, 304) or 100 <= status < 200:
        return status, hdrs, body
    if "content-length" in d:
        body = await r.readexactly(int(d["content-length"]))
    elif d.get("transfer-encoding") == "chunked":
        while True:
            size = int((await r.readuntil(b"\r\n")).strip(), 16)
            chunk = await r.readexactly(size + 2)
            if not size:
                break
            body += chunk[:-2]
    else:
        body = await r.read()
    return status, hdrs, body


def req(method, path, headers=(), body=b""):
    h = "".join(f"{k}: {v}\r\n" for k, v in headers)
    return f"{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:18444\r\n{h}\r\n".encode() + body


async def main():
    backend = await asyncio.start_server(app, "127.0.0.1", 18080)
    r = relay.Relay(auth, COOKIE, None)
    r.configure(CERT, KEY, "127.0.0.1")
    errs = await r.sync({18444: ("127.0.0.1", 18080), 18445: ("127.0.0.1", 18999)})  # 18999: nothing listens
    check("listeners start", not errs, errs)
    signed = (("Cookie", f"theme=dark; {COOKIE}={GOOD}; other=2"),)

    rd, wr = await open_(18444)
    wr.write(req("GET", "/hello")); await wr.drain()
    st, h, b = await read_response(rd)
    check("not signed in: 401 page", st == 401 and b"Sign in" in b, st)
    wr.close()

    rd, wr = await open_(18444)
    wr.write(req("GET", "/hello", (("User-Agent", "HomeLabAndroid/1"),))); await wr.drain()
    st, h, b = await read_response(rd)
    check("app without login: Basic challenge", st == 401 and dict(h).get("www-authenticate", "").startswith("Basic"), h)
    wr.close()

    rd, wr = await open_(18444)
    wr.write(req("GET", "/hello", (("Authorization", "Basic dDp0ZXN0cGFzczEyMw=="),))); await wr.drain()
    st, h, b = await read_response(rd)
    seen = json.loads(b) if st == 200 else {}
    check("Basic login works (apps)", st == 200, st)
    check("Basic login isn't passed to the app", "authorization" not in seen, seen.get("authorization"))
    wr.close()

    rd, wr = await open_(18444)
    for i in range(3):  # keep-alive: three requests on one connection
        wr.write(req("GET", "/hello", signed)); await wr.drain()
        st, h, b = await read_response(rd)
        check(f"keep-alive request {i + 1}", st == 200, st)
    names = [k for k, _ in h]
    d = {k: v for k, v in h if k != "set-cookie"}
    cookies = [v for k, v in h if k == "set-cookie"]
    seen = json.loads(b)
    check("X-Frame-Options removed", "x-frame-options" not in names, names)
    check("CSP keeps the rest, loses frame-ancestors", d.get("content-security-policy") == "default-src 'self'", d.get("content-security-policy"))
    check("app can't set Home Lab's cookie", not any(c.startswith(COOKIE) for c in cookies), cookies)
    check("app's own cookie kept", any(c.startswith("app=1") for c in cookies), cookies)
    check("Home Lab cookie not passed to the app", COOKIE not in seen.get("cookie", [""])[0] and "theme=dark" in seen.get("cookie", [""])[0], seen.get("cookie"))
    check("forwarded headers", seen.get("x-forwarded-proto") == ["https"] and seen.get("x-forwarded-for") == ["127.0.0.1"], seen)
    check("addressed to the app itself", seen.get("host") == ["127.0.0.1:18080"], seen.get("host"))
    check("original address in X-Forwarded-Host", seen.get("x-forwarded-host") == ["127.0.0.1:18444"], seen.get("x-forwarded-host"))

    wr.write(req("GET", "/hello", signed + (("Origin", "https://127.0.0.1:18444"), ("Referer", "https://127.0.0.1:18444/a/b?c")))); await wr.drain()
    st, h, b = await read_response(rd)
    seen = json.loads(b)
    check("Origin rewritten to the app's", seen.get("origin") == ["http://127.0.0.1:18080"], seen.get("origin"))
    check("Referer rewritten to the app's", seen.get("referer") == ["http://127.0.0.1:18080/a/b?c"], seen.get("referer"))
    wr.write(req("GET", "/hello", signed + (("Origin", "https://evil.example"),))); await wr.drain()
    st, h, b = await read_response(rd)
    check("a foreign Origin is passed as is (the app can refuse it)", json.loads(b).get("origin") == ["https://evil.example"], b[:80])

    wr.write(req("GET", "/redir", signed)); await wr.drain()
    st, h, b = await read_response(rd)
    check("redirects come back to the window's address", dict(h).get("location") == "https://127.0.0.1:18444/login?x=1", dict(h).get("location"))

    data = os.urandom(3 * 1024 * 1024)
    wr.write(req("POST", "/echo", signed + (("Content-Length", str(len(data))),), data)); await wr.drain()
    st, h, b = await read_response(rd)
    check("3 MB upload arrives intact", b.decode() == hashlib.sha256(data).hexdigest(), b[:40])

    chunks = b"".join(b"%x\r\n%s\r\n" % (len(c), c) for c in (b"abc", b"defg", b""))
    wr.write(req("POST", "/echo", signed + (("Transfer-Encoding", "chunked"),), chunks)); await wr.drain()
    st, h, b = await read_response(rd)
    check("chunked upload", b.decode() == hashlib.sha256(b"abcdefg").hexdigest(), b[:40])

    wr.write(req("POST", "/echo", signed + (("Content-Length", "5"), ("Expect", "100-continue")))); await wr.drain()
    st, h, b = await read_response(rd)
    check("100 Continue first", st == 100, st)
    wr.write(b"hello"); await wr.drain()
    st, h, b = await read_response(rd)
    check("then the answer", st == 200 and b.decode() == hashlib.sha256(b"hello").hexdigest(), (st, b[:40]))

    wr.write(req("HEAD", "/head", signed)); await wr.drain()
    st, h, b = await read_response(rd, "HEAD")
    check("HEAD", st == 200 and dict(h).get("content-length") == "1234", h)

    wr.write(req("GET", "/big", signed)); await wr.drain()
    st, h, b = await read_response(rd)
    check("5 MB download", st == 200 and len(b) == 5 * 1024 * 1024, len(b))

    wr.write(req("GET", "/close", signed)); await wr.drain()
    st, h, b = await read_response(rd)
    check("answer that ends by closing", st == 200 and b == b"bye till close", (st, b))
    wr.close()

    rd, wr = await open_(18444)
    wr.write(req("GET", "/ws", signed + (("Connection", "Upgrade"), ("Upgrade", "websocket"), ("Sec-WebSocket-Version", "13"),
                                          ("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")))); await wr.drain()
    st, h, b = await read_response(rd)
    check("WebSocket upgrade passes", st == 101, st)
    first = await asyncio.wait_for(rd.read(3), 5)
    wr.write(b"ping"); await wr.drain()
    echo = await asyncio.wait_for(rd.read(4), 5)
    check("WebSocket data both ways", first == b"hi-" and echo == b"gnip", (first, echo))
    wr.close()

    rd, wr = await open_(18444)
    wr.write(req("GET", relay.PING)); await wr.drain()
    st, h, b = await read_response(rd)
    check("window check answers without a login", st == 200 and dict(h).get("access-control-allow-origin") == "*", st)
    wr.close()

    rd, wr = await open_(18445)
    wr.write(req("GET", "/", signed)); await wr.drain()
    st, h, b = await read_response(rd)
    check("app down: 502 page", st == 502 and b"answering" in b, st)
    wr.close()

    await r.sync({18444: ("127.0.0.1", 18080)})
    try:
        await open_(18445)
        check("removed app's port closes", False, "still open")
    except OSError:
        check("removed app's port closes", True)
    await r.close()
    backend.close()
    print(f"{checks} checks, {len(fails)} failures")
    print("PASS relay" if not fails else "FAIL relay")
    return 1 if fails else 0


sys.exit(asyncio.run(main()))
