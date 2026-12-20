"""App windows relay: an HTTPS port in front of an app's plain-HTTP web page.

Browsers won't show a plain-HTTP page inside Home Lab's HTTPS page, and some apps forbid being shown inside
another page at all. For each app with an http:// address, Home Lab listens on one port (8444-8499) with its own
certificate, lets only signed-in Home Lab users through, and passes the traffic to the app (WebSockets too).
On the way it removes the app's "don't show me in a frame" headers, Home Lab's session cookie (the app never sees
it), and any attempt by the app to set a cookie with Home Lab's name.
"""
import asyncio
import contextlib
import html
import re
import ssl

import h11

PING = "/__homelab_relay"
HOP = {b"connection", b"keep-alive", b"proxy-connection", b"te", b"trailer", b"upgrade", b"proxy-authorization"}
IDLE = 300          # seconds a kept-alive browser connection may sit idle
CONNECT = 10        # seconds to reach the app
CHUNK = 65536


class Closed(Exception):
    pass


async def _next(conn, reader, timeout=None):
    """The next h11 event, reading from the stream as needed."""
    while True:
        ev = conn.next_event()
        if ev is not h11.NEED_DATA:
            return ev
        try:
            data = await (asyncio.wait_for(reader.read(CHUNK), timeout) if timeout else reader.read(CHUNK))
        except (asyncio.TimeoutError, ConnectionError, ssl.SSLError, OSError):
            raise Closed()
        conn.receive_data(data)


def _send(conn, writer, ev):
    data = conn.send(ev)
    if data:
        writer.write(data)


def _strip_frame_ancestors(csp):
    parts = [p for p in csp.split(b";") if not p.strip().lower().startswith(b"frame-ancestors")]
    return b";".join(parts).strip()


def response_headers(headers, cookie_name, back_origin=b"", front_origin=b""):
    """The app's response headers as the browser should get them (redirects to the app's own address point back
    at the window's address)."""
    cookie_name = cookie_name.encode() if isinstance(cookie_name, str) else cookie_name
    out = []
    for k, v in headers:
        k = k.lower()
        if k in HOP or k == b"transfer-encoding" or k == b"x-frame-options":
            continue
        if k == b"content-security-policy":
            v = _strip_frame_ancestors(v)
            if not v:
                continue
        if k == b"set-cookie" and v.split(b"=", 1)[0].strip().lower() == cookie_name.lower():
            continue  # an app may not set (or clear) Home Lab's own login cookie
        if k in (b"location", b"content-location") and back_origin and v.startswith(back_origin):
            v = front_origin + v[len(back_origin):]
        out.append((k, v))
    return out


def request_headers(headers, cookie_name, client_ip, upgrade, back_origin=b"", front_origin=b""):
    """The browser's request headers as the app should get them: addressed to the app itself (some apps, such as
    qBittorrent, refuse requests for another address), no Home Lab login, forwarded-for added."""
    cookie_name = cookie_name.encode() if isinstance(cookie_name, str) else cookie_name
    out = []
    front_host = front_origin.split(b"://", 1)[-1]
    for k, v in headers:
        k = k.lower()
        if k == b"cookie":
            kept = [c for c in v.split(b";") if c.strip() and c.strip().split(b"=", 1)[0].strip().lower() != cookie_name.lower()]
            if kept:
                out.append((k, b";".join(kept).strip()))
            continue
        if k == b"authorization" and v[:6].lower() == b"basic ":
            continue  # Home Lab's own login (the apps use Basic): not the app's business
        if k in HOP and not (upgrade and k in (b"connection", b"upgrade")):
            continue
        if k in (b"x-forwarded-for", b"x-forwarded-proto", b"x-real-ip", b"x-forwarded-host", b"expect"):
            continue
        if back_origin and k == b"host":
            v = back_origin.split(b"://", 1)[1]
        elif back_origin and k == b"origin" and v == front_origin:
            v = back_origin
        elif back_origin and k == b"referer" and (v == front_origin or v.startswith(front_origin + b"/")):
            v = back_origin + v[len(front_origin):]
        out.append((k, v))
    out += [(b"x-forwarded-proto", b"https"), (b"x-forwarded-for", client_ip.encode()), (b"x-real-ip", client_ip.encode())]
    if front_host:
        out.append((b"x-forwarded-host", front_host))
    return out


def _simple(conn, writer, status, body, headers=()):
    body = body.encode() if isinstance(body, str) else body
    hs = [(b"content-type", b"text/html; charset=utf-8"), (b"content-length", str(len(body)).encode()), (b"cache-control", b"no-store"), *headers]
    _send(conn, writer, h11.Response(status_code=status, headers=hs))
    _send(conn, writer, h11.Data(data=body))
    _send(conn, writer, h11.EndOfMessage())


def page(title, text):
    return ("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
            "<title>Home Lab</title><body style='margin:0;display:grid;place-items:center;min-height:100vh;background:#09090b;"
            "color:#ededf0;font:15px/1.5 system-ui,sans-serif;text-align:center'><div style='max-width:420px;padding:24px'>"
            f"<h2 style='margin:0 0 8px;font-weight:600'>{html.escape(title)}</h2><p style='color:#a1a1aa;margin:0'>{text}</p></div>")


async def _pipe(reader, writer):
    try:
        while True:
            data = await reader.read(CHUNK)
            if not data:
                break
            writer.write(data)
            await writer.drain()
    except (ConnectionError, ssl.SSLError, OSError, asyncio.CancelledError):
        pass
    finally:
        with contextlib.suppress(Exception):
            writer.close()


class Relay:
    """Listeners on relay ports. `auth(cookie_header, authorization_header, ip, agent)` returns
    "ok", "bad" (a wrong password, counts towards the lockout) or "none" (not signed in)."""

    def __init__(self, auth, cookie_name, login_url):
        self.auth = auth
        self.cookie_name = cookie_name.encode()
        self.login_url = login_url  # function(host) -> the dashboard's sign-in address
        self.servers = {}  # port -> (asyncio server, (host, port) of the app)
        self.routes = {}
        self.ssl = None
        self.listen = "0.0.0.0"

    def configure(self, certfile, keyfile, listen="0.0.0.0"):
        ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
        ctx.load_cert_chain(certfile, keyfile)
        ctx.set_alpn_protocols(["http/1.1"])
        self.ssl, self.listen = ctx, listen

    async def sync(self, routes):
        """routes: {relay port: (app host, app port)}. Starts, moves and stops listeners to match."""
        self.routes = dict(routes)
        for port in [p for p in self.servers if p not in routes]:
            srv, _ = self.servers.pop(port)
            srv.close()
        errors = {}
        for port, target in routes.items():
            if port in self.servers:
                continue
            try:
                srv = await asyncio.start_server(lambda r, w, p=port: self.handle(r, w, p), self.listen, port, ssl=self.ssl,
                                                 ssl_handshake_timeout=15, reuse_address=True)
                self.servers[port] = (srv, target)
            except OSError as e:
                errors[port] = str(e)
        return errors

    async def close(self):
        for srv, _ in self.servers.values():
            srv.close()
        self.servers.clear()

    async def handle(self, reader, writer, port):
        peer = writer.get_extra_info("peername") or ("?",)
        ip = str(peer[0])
        conn = h11.Connection(h11.SERVER, max_incomplete_event_size=64 * 1024)
        back = None  # (reader, writer, h11 client) kept alive between requests
        try:
            while True:
                try:
                    ev = await _next(conn, reader, IDLE)
                except h11.RemoteProtocolError:
                    break
                if not isinstance(ev, h11.Request):
                    break
                target = self.routes.get(port)
                upgrade = any(k.lower() == b"upgrade" for k, _ in ev.headers)
                hdr = {k.lower(): v for k, v in ev.headers}
                path = ev.target.split(b"?", 1)[0].decode("latin-1")
                verdict = await asyncio.to_thread(self.auth, hdr.get(b"cookie", b"").decode("latin-1"),
                                                  hdr.get(b"authorization", b"").decode("latin-1"), ip,
                                                  hdr.get(b"user-agent", b"").decode("latin-1"))
                if path == PING:  # the window's "can this browser reach the port?" check: no login needed, nothing told
                    await self._drain(conn, reader)
                    _simple(conn, writer, 200, page("All set", "Home Lab's app windows work in this browser. You can close this tab."),
                            [(b"access-control-allow-origin", b"*")])
                elif verdict != "ok":
                    await self._drain(conn, reader)
                    agent = hdr.get(b"user-agent", b"")
                    if re.search(rb"HomeLab(Android|Desktop)", agent):
                        _simple(conn, writer, 401, "Login required", [(b"www-authenticate", b'Basic realm="Home Lab", charset="UTF-8"')])
                    else:
                        host = hdr.get(b"host", b"").decode("latin-1").rsplit(":", 1)[0]
                        link = self.login_url(host) if self.login_url else None
                        _simple(conn, writer, 401, page("Sign in to Home Lab first",
                                (f"This window needs your Home Lab login. <a style='color:#8584ff' href='{html.escape(link)}' target='_top'>Sign in</a>, "
                                 "then open the app again.") if link else "This window needs your Home Lab login. Sign in to Home Lab in this browser, then open the app again."))
                elif not target:
                    await self._drain(conn, reader)
                    _simple(conn, writer, 404, page("Not here any more", "This app isn't installed now."))
                else:
                    back = await self._forward(conn, reader, writer, ev, target, ip, upgrade, back)
                    if back == "switched":
                        return
                await writer.drain()
                if conn.our_state is h11.MUST_CLOSE or conn.their_state is h11.MUST_CLOSE:
                    break
                try:
                    conn.start_next_cycle()
                except h11.LocalProtocolError:
                    break
        except Closed:
            pass
        except (ConnectionError, ssl.SSLError, OSError, h11.ProtocolError):
            pass
        finally:
            if back and back != "switched":
                with contextlib.suppress(Exception):
                    back[1].close()
            with contextlib.suppress(Exception):
                writer.close()

    async def _drain(self, conn, reader):
        while True:
            ev = await _next(conn, reader, 60)
            if isinstance(ev, (h11.EndOfMessage, h11.ConnectionClosed)) or ev is h11.PAUSED:
                return

    async def _forward(self, conn, reader, writer, req, target, ip, upgrade, back):
        if back:
            br, bw, bc = back
            if bc.our_state is h11.DONE and bc.their_state is h11.DONE:
                bc.start_next_cycle()
            else:
                bw.close()
                back = None
        if not back:
            try:
                br, bw = await asyncio.wait_for(asyncio.open_connection(*target), CONNECT)
            except (OSError, asyncio.TimeoutError):
                await self._drain(conn, reader)
                _simple(conn, writer, 502, page("The app isn't answering", "It may be starting or stopped. Start it from Home Lab and try again."))
                return None
            bc = h11.Connection(h11.CLIENT)
        back_origin = f"http://{target[0]}:{target[1]}".encode()
        front_host = next((v for k, v in req.headers if k.lower() == b"host"), b"")
        front_origin = b"https://" + front_host if front_host else b""
        headers = request_headers(req.headers, self.cookie_name.decode(), ip, upgrade, back_origin, front_origin)
        if not any(k == b"host" for k, _ in headers):
            headers.append((b"host", back_origin.split(b"://", 1)[1]))
        try:
            _send(bc, bw, h11.Request(method=req.method, target=req.target, headers=headers, http_version="1.1"))
            # the request body, as it comes ("Expect: 100-continue" is answered here, not by the app)
            if conn.they_are_waiting_for_100_continue:
                _send(conn, writer, h11.InformationalResponse(status_code=100, headers=[]))
                await writer.drain()
            while True:
                ev = await _next(conn, reader, 120)
                if isinstance(ev, h11.Data):
                    _send(bc, bw, h11.Data(data=ev.data))
                    await bw.drain()
                elif isinstance(ev, h11.EndOfMessage):
                    _send(bc, bw, h11.EndOfMessage())
                    break
                else:
                    raise Closed()
            await bw.drain()
            # the response
            while True:
                ev = await _next(bc, br, 600)
                if isinstance(ev, h11.InformationalResponse):
                    if ev.status_code == 101 and upgrade:
                        _send(conn, writer, h11.InformationalResponse(status_code=101, headers=[(k, v) for k, v in ev.headers], reason=ev.reason))
                        await writer.drain()
                        client_extra, _ = conn.trailing_data
                        back_extra, _ = bc.trailing_data
                        if client_extra:
                            bw.write(client_extra)
                        if back_extra:
                            writer.write(back_extra)
                        await asyncio.gather(_pipe(reader, bw), _pipe(br, writer))
                        return "switched"
                    continue  # 100 Continue and friends: h11 deals with them on our side
                if isinstance(ev, h11.Response):
                    break
                raise Closed()
            hs = response_headers(ev.headers, self.cookie_name.decode(), back_origin, front_origin)
            _send(conn, writer, h11.Response(status_code=ev.status_code, headers=hs, reason=ev.reason))
            while True:
                bev = await _next(bc, br, 600)
                if isinstance(bev, h11.Data):
                    _send(conn, writer, h11.Data(data=bev.data))
                    await writer.drain()
                elif isinstance(bev, h11.EndOfMessage):
                    _send(conn, writer, h11.EndOfMessage())
                    break
                else:
                    raise Closed()
            return (br, bw, bc)
        except (Closed, h11.ProtocolError, ConnectionError, OSError):
            with contextlib.suppress(Exception):
                bw.close()
            if conn.our_state is h11.SEND_RESPONSE:
                with contextlib.suppress(Exception):
                    _simple(conn, writer, 502, page("The app stopped answering", "Try again in a moment."))
                    return None
            raise Closed()
