"""Home Lab: a dashboard and app store for your Linux home server.

Runs as the unprivileged `homelab` user and serves HTTPS itself behind its own
login. Anything that needs root (services, power, settings, app folders) goes
through /opt/homelab/helper, which checks every request. Store apps run in
Docker; the homelab user is in the docker group to manage them.
"""
import asyncio
import base64
import collections
import contextlib
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles

import relay as relay_mod

VERSION = "1.0.0"
HERE = Path(__file__).resolve().parent
CONFIG_FILE = Path(os.environ.get("HOMELAB_CONFIG", "/etc/homelab/config.json"))
STATE = Path(os.environ.get("HOMELAB_STATE", "/var/lib/homelab"))
HELPER = os.environ.get("HOMELAB_HELPER", "/opt/homelab/helper")
CATALOG = {a["id"]: a for a in json.loads((HERE / "catalog.json").read_text())["apps"]}
_tools = json.loads((HERE / "tools.json").read_text())
TOOLS = {t["id"]: t for t in _tools["tools"]}  # command-line tools, installed by the helper with the distro's packages
TOOLS_CATEGORY = _tools["category"]
# themes and plugins offered with a store app (server/extras/<name>.json), e.g. Jellyfin's
EXTRAS = {c["extras"]: json.loads((HERE / "extras" / f"{c['extras']}.json").read_text()) for c in CATALOG.values() if c.get("extras")}
UNIT_RE = re.compile(r"^[A-Za-z0-9@._:-]+$")
APP_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")


# --------------------------------------------------------------- config ----
class Config:
    """/etc/homelab/config.json, re-read when it changes (the helper edits it)."""

    def __init__(self):
        self.mtime = None
        self.data = {}
        self.reload()

    def reload(self):
        try:
            m = CONFIG_FILE.stat().st_mtime
        except OSError:
            return
        if m != self.mtime:
            self.data = json.loads(CONFIG_FILE.read_text())
            self.mtime = m

    def __getitem__(self, k):
        return self.data.get(k)

    def get(self, k, default=None):
        return self.data.get(k, default)

    @property
    def name(self):
        return self.data.get("name") or "Home Lab"

    @property
    def store(self):
        s = self.data.get("store") or {}
        return {"dataDir": s.get("dataDir") or "/srv/homelab", "puid": int(s.get("puid", 1000)),
                "pgid": int(s.get("pgid", 1000)), "tz": s.get("tz") or "UTC"}

    @property
    def power(self):
        p = self.data.get("power") or {}
        return {"reboot": bool(p.get("reboot", True)), "shutdown": bool(p.get("shutdown", True))}


CFG = Config()


@contextlib.asynccontextmanager
async def lifespan(_app):
    await start_background()
    yield
    stop_background()


app = FastAPI(title="Home Lab", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


def run(cmd, timeout=20, input=None):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, input=input)
        return p.returncode, p.stdout, p.stderr
    except FileNotFoundError:
        return 127, "", f"{cmd[0]} not found"
    except subprocess.TimeoutExpired:
        return 124, "", "timed out"


def helper(*args, input=None, timeout=60):
    """Run the root helper (sudo rule written by the installer). Raises an HTTP error with its message."""
    # HOMELAB_DEV_NO_SUDO: development only (a local copy of the helper that never touches the system)
    code, out, err = run([*([] if os.environ.get("HOMELAB_DEV_NO_SUDO") else ["sudo", "-n"]), HELPER, *args], timeout=timeout, input=input)
    if code:
        raise HTTPException(400 if code == 2 else 500, (err or out).strip()[-400:] or "failed")
    return out


# ---------------------------------------------------------------- login ----
# HTTP Basic over HTTPS; scrypt hashes; a good login is cached 10 minutes; 10 wrong in 10 minutes locks that address.
_good = {}
_fails = collections.defaultdict(list)


def verify_password(stored, password):
    try:
        algo, n, r, p, salt, digest = stored.split("$")
        if algo != "scrypt":
            return False
        want = base64.b64decode(digest)
        got = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p),
                             maxmem=128 * 1024 * 1024, dklen=len(want))
        return hmac.compare_digest(got, want)
    except Exception:
        return False


def hash_password(pw):
    salt = secrets.token_bytes(16)
    d = hashlib.scrypt(pw.encode(), salt=salt, n=2 ** 15, r=8, p=1, maxmem=128 * 1024 * 1024, dklen=32)
    return f"scrypt$32768$8$1${base64.b64encode(salt).decode()}${base64.b64encode(d).decode()}"


def login_user(header):
    """Name of the logged-in user, False for a wrong login, None for no login sent."""
    if not header.lower().startswith("basic "):
        return None
    try:
        user, _, password = base64.b64decode(header[6:]).decode("utf-8").partition(":")
    except Exception:
        return False
    users = CFG.get("users") or {}
    key = hashlib.sha256(f"{user}\0{password}\0{users.get(user, '')}".encode()).hexdigest()
    if _good.get(key, 0) > time.time():
        return user
    if user in users and verify_password(users[user], password):
        _good[key] = time.time() + 600
        return user
    return False


def client_ip(request: Request):
    """Who is asking. Behind a proxy on this machine (nginx), everyone arrives from 127.0.0.1: use the
    address the proxy saw (X-Real-IP, or the last X-Forwarded-For entry, which the proxy itself added),
    so one person's wrong logins don't lock everybody out."""
    peer = request.client.host if request.client else "?"
    if peer in ("127.0.0.1", "::1"):
        real = request.headers.get("x-real-ip", "").strip() or request.headers.get("x-forwarded-for", "").split(",")[-1].strip()
        if real and len(real) <= 45:
            return real
    return peer


# Browsers sign in on /login and get a session cookie: 12 hours, or 30 days with "stay signed in" (renewed
# while it's used). The Home Lab apps and scripts keep using HTTP Basic. A session ends when its user's
# password changes or the user is removed. Only a hash of each session token is stored.
SESSION_COOKIE = "__Host-homelab"
SESSION_SHORT = 12 * 3600
SESSION_LONG = 30 * 86400
_sessions = {}
_sessions_lock = threading.Lock()
PUBLIC_PATHS = {"/login", "/api/login", "/static/login.js", "/static/Inter.woff2", "/static/icons/icon-32.png", "/static/icons/icon-180.png"}
APP_AGENT = re.compile(r"HomeLab(Android|Desktop)/")


def _sessions_file():
    return STATE / "sessions.json"


def load_sessions():
    try:
        data = json.loads(_sessions_file().read_text())
        now = time.time()
        _sessions.update({k: v for k, v in data.items() if v.get("exp", 0) > now})
    except (OSError, ValueError, AttributeError):
        pass


def save_sessions():
    try:
        tmp = STATE / "sessions.json.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(_sessions, f)
        tmp.replace(_sessions_file())
    except OSError:
        pass


def login_fp(user, stored=None):
    """Changes when the user's password changes, so old sessions stop working."""
    stored = stored if stored is not None else (CFG.get("users") or {}).get(user)
    return hashlib.sha256(stored.encode()).hexdigest()[:24] if stored else None


def new_session(user, remember, stored=None):
    token = secrets.token_urlsafe(32)
    now = time.time()
    with _sessions_lock:
        for k in [k for k, v in _sessions.items() if v["exp"] <= now]:
            del _sessions[k]
        _sessions[hashlib.sha256(token.encode()).hexdigest()] = {
            "u": user, "fp": login_fp(user, stored), "long": bool(remember),
            "exp": now + (SESSION_LONG if remember else SESSION_SHORT), "made": int(now)}
        save_sessions()
    return token


def session_of(request):
    """(key, record) for a valid session cookie, else (None, None)."""
    token = request.cookies.get(SESSION_COOKIE, "")
    if not token or len(token) > 100:
        return None, None
    key = hashlib.sha256(token.encode()).hexdigest()
    rec = _sessions.get(key)
    if not rec or rec["exp"] <= time.time() or not rec.get("fp") or rec["fp"] != login_fp(rec["u"]):
        return None, None
    return key, rec


def set_session_cookie(response, token, remember):
    response.set_cookie(SESSION_COOKIE, token, max_age=SESSION_LONG if remember else None, path="/",
                        secure=True, httponly=True, samesite="lax")


def end_sessions(user=None, key=None):
    with _sessions_lock:
        for k in [k for k, v in _sessions.items() if k == key or (user and v["u"] == user)]:
            del _sessions[k]
        save_sessions()


def safe_next(nxt):
    nxt = str(nxt or "/")
    return nxt if nxt.startswith("/") and not nxt.startswith(("//", "/\\")) and len(nxt) < 300 else "/"


def harden(request, r):
    r.headers.setdefault("X-Content-Type-Options", "nosniff")
    r.headers.setdefault("X-Frame-Options", "DENY")
    r.headers.setdefault("Referrer-Policy", "same-origin")
    if request.url.path.startswith("/api/"):
        r.headers.setdefault("Cache-Control", "no-store")
    return r


@app.middleware("http")
async def require_login(request: Request, call_next):
    CFG.reload()
    ip = client_ip(request)
    now = time.time()
    _fails[ip] = [t for t in _fails[ip] if now - t < 600]
    path = request.url.path
    if len(_fails[ip]) >= 10:
        if path == "/api/login":
            return JSONResponse({"detail": "Too many wrong logins. Try again in 10 minutes."}, status_code=429)
        return PlainTextResponse("Too many wrong logins. Try again in 10 minutes.", status_code=429)
    if path in PUBLIC_PATHS:
        return harden(request, await call_next(request))
    key, rec = session_of(request)
    user = rec["u"] if rec else await asyncio.to_thread(login_user, request.headers.get("authorization", ""))
    if user:
        request.state.user = user
        request.state.session = key
        r = await call_next(request)
        if rec and rec["long"] and rec["exp"] - now < SESSION_LONG - 86400:
            # "stay signed in" keeps going while it's used: renewed at most once a day
            with _sessions_lock:
                rec["exp"] = now + SESSION_LONG
                save_sessions()
            set_session_cookie(r, request.cookies[SESSION_COOKIE], True)
        return harden(request, r)
    if user is False:
        _fails[ip].append(now)
    agent = request.headers.get("user-agent", "")
    if user is None and not APP_AGENT.search(agent):
        # a browser without a login: pages go to the sign-in page, the page's own requests get a plain 401
        if request.method == "GET" and not path.startswith(("/api/", "/static/")):
            q = f"?next={urllib.parse.quote(safe_next(path))}" if path != "/" else ""
            return RedirectResponse(f"/login{q}", status_code=303, headers={"Cache-Control": "no-store"})
        return JSONResponse({"detail": "Signed out", "login": True}, status_code=401, headers={"Cache-Control": "no-store"})
    return Response("Login required", status_code=401,
                    headers={"WWW-Authenticate": 'Basic realm="Home Lab", charset="UTF-8"', "Cache-Control": "no-store"})


@app.get("/login")
def login_page(request: Request):
    if session_of(request)[1]:
        return RedirectResponse(safe_next(request.query_params.get("next")), status_code=303)
    return FileResponse(HERE / "static" / "login.html", headers={"Cache-Control": "no-cache"})


@app.post("/api/login")
async def api_login(request: Request):
    need_header(request)
    try:
        body = await request.json()
    except ValueError:
        raise HTTPException(400, "Bad request")
    user = str(body.get("user") or "").strip()[:64]
    password = str(body.get("password") or "")[:1024]
    remember = bool(body.get("remember"))
    users = CFG.get("users") or {}
    ok = user in users and await asyncio.to_thread(verify_password, users[user], password)
    if not ok:
        _fails[client_ip(request)].append(time.time())
        left = 10 - len(_fails[client_ip(request)])
        raise HTTPException(401, "Wrong username or password." + (f" {left} tries left." if 0 < left <= 3 else ""))
    r = JSONResponse({"ok": True, "user": user})
    set_session_cookie(r, new_session(user, remember, users[user]), remember)
    return r


@app.post("/api/logout")
async def api_logout(request: Request):
    need_header(request)
    body = await request.json() if request.headers.get("content-type", "").startswith("application/json") else {}
    if body.get("everywhere"):
        end_sessions(user=request.state.user)
    elif getattr(request.state, "session", None):
        end_sessions(key=request.state.session)
    r = JSONResponse({"ok": True})
    r.delete_cookie(SESSION_COOKIE, path="/", secure=True, httponly=True, samesite="lax")
    return r


def need_header(request: Request):
    # changes must come from the page itself (a custom header can't be sent cross-site without CORS)
    if request.headers.get("x-homelab") != "1":
        raise HTTPException(403, "missing header")


# ---------------------------------------------------------------- stats ----
SKIP_IFACES = ("lo", "docker", "br-", "veth", "virbr", "vnet", "cni", "flannel", "kube", "podman", "lxc", "vmnet", "tap")


def counted_iface(name):
    """Interfaces whose traffic counts as the server's: not loopback/containers, not VPN overlays (counted twice)."""
    excl = tuple((CFG.get("network") or {}).get("exclude", []))
    return not name.startswith(SKIP_IFACES + ("tailscale", "wg", "tun", "zt") + excl)


class Sampler:
    def __init__(self):
        self.cpu = None
        self.cores = None
        self.net = None
        self.cpu_pct = 0.0
        self.core_pct = []
        self.net_rate = {}
        self.net_raw = {}

    @staticmethod
    def read_cpu():
        out = []
        for line in open("/proc/stat"):
            if line.startswith("cpu"):
                vals = list(map(int, line.split()[1:]))
                out.append((sum(vals), vals[3] + vals[4]))
        return out[0], out[1:]

    @staticmethod
    def read_net():
        out = {}
        for line in open("/proc/net/dev").readlines()[2:]:
            name, data = line.split(":", 1)
            name = name.strip()
            if not name.startswith(SKIP_IFACES):
                f = data.split()
                out[name] = (int(f[0]), int(f[8]))
        return out

    def sample(self):
        now = time.time()
        cpu, cores = self.read_cpu()
        if self.cpu:
            dt, di = cpu[0] - self.cpu[0], cpu[1] - self.cpu[1]
            self.cpu_pct = round(100 * (1 - di / dt), 1) if dt else 0.0
        if self.cores and len(self.cores) == len(cores):
            self.core_pct = [round(100 * (1 - (c[1] - p[1]) / (c[0] - p[0])), 1) if c[0] - p[0] else 0.0
                             for c, p in zip(cores, self.cores)]
        self.cpu, self.cores = cpu, cores
        net = self.read_net()
        if self.net:
            t0, prev = self.net
            span = max(now - t0, 0.001)
            self.net_rate = {k: {"rx": max(0, v[0] - prev[k][0]) / span, "tx": max(0, v[1] - prev[k][1]) / span}
                             for k, v in net.items() if k in prev}
        self.net = (now, net)
        self.net_raw = net


sampler = Sampler()


class Traffic:
    """Like vnStat: bytes in/out per day and month and since install, kept across reboots."""

    FILE = STATE / "traffic.json"

    def __init__(self):
        self.d = {"since": int(time.time()), "total": [0, 0], "days": {}, "months": {}, "last": {}}
        try:
            self.d.update(json.loads(self.FILE.read_text()))
        except (OSError, ValueError):
            pass
        self.lock = threading.Lock()

    def add(self, counters):
        """counters: iface -> (rx bytes, tx bytes) as the kernel reports them since boot."""
        day = datetime.now().strftime("%Y-%m-%d")
        month = day[:7]
        rx = tx = 0
        with self.lock:
            last = self.d["last"]
            for k, (r, t) in counters.items():
                if k in last and counted_iface(k):
                    pr, pt = last[k]
                    # counters restart from 0 after a reboot or a driver reload
                    rx += r - pr if r >= pr else r
                    tx += t - pt if t >= pt else t
                last[k] = [r, t]
            for k in list(last):
                if k not in counters:
                    del last[k]
            if rx or tx:
                for bucket in (self.d["total"], self.d["days"].setdefault(day, [0, 0]), self.d["months"].setdefault(month, [0, 0])):
                    bucket[0] += rx
                    bucket[1] += tx
            for k in sorted(self.d["days"])[:-62]:
                del self.d["days"][k]
            for k in sorted(self.d["months"])[:-24]:
                del self.d["months"][k]

    def save(self):
        with self.lock:
            data = json.dumps(self.d)
        try:
            tmp = self.FILE.with_suffix(".tmp")
            tmp.write_text(data)
            tmp.replace(self.FILE)
        except OSError:
            pass

    def summary(self):
        now = datetime.now()
        day, month = now.strftime("%Y-%m-%d"), now.strftime("%Y-%m")
        prev_month = (now.replace(day=1) - timedelta(days=1)).strftime("%Y-%m")
        with self.lock:
            d = json.loads(json.dumps(self.d))
        days = []
        for i in range(29, -1, -1):
            k = (now - timedelta(days=i)).strftime("%Y-%m-%d")
            days.append({"date": k, "rx": d["days"].get(k, [0, 0])[0], "tx": d["days"].get(k, [0, 0])[1]})
        return {
            "since": d["since"], "today": d["days"].get(day, [0, 0]), "month": d["months"].get(month, [0, 0]),
            "lastMonth": d["months"].get(prev_month, [0, 0]), "total": d["total"], "days": days,
            "months": [{"month": k, "rx": v[0], "tx": v[1]} for k, v in sorted(d["months"].items())[-12:]],
        }


traffic = Traffic()


def meminfo():
    m = {}
    for line in open("/proc/meminfo"):
        k, v = line.split(":")
        m[k] = int(v.split()[0]) * 1024
    return {"total": m["MemTotal"], "available": m["MemAvailable"], "used": m["MemTotal"] - m["MemAvailable"],
            "swapTotal": m.get("SwapTotal", 0), "swapUsed": m.get("SwapTotal", 0) - m.get("SwapFree", 0)}


def temperature():
    for zone in Path("/sys/class/thermal").glob("thermal_zone*"):
        try:
            if (zone / "type").read_text().strip() == "x86_pkg_temp":
                return round(int((zone / "temp").read_text()) / 1000, 1)
        except (OSError, ValueError):
            pass
    for wanted in ("coretemp", "k10temp", "zenpower", "cpu_thermal", "soc_thermal", "acpitz"):
        for hw in Path("/sys/class/hwmon").glob("hwmon*"):
            try:
                if (hw / "name").read_text().strip() == wanted:
                    return round(int((hw / "temp1_input").read_text()) / 1000, 1)
            except (OSError, ValueError):
                pass
    return None


def cpu_model():
    try:
        for line in open("/proc/cpuinfo"):
            if line.startswith(("model name", "Model", "Hardware")):
                return re.sub(r"\s+", " ", line.split(":", 1)[1]).strip()
    except OSError:
        pass
    return None


def os_name():
    try:
        m = re.search(r'^PRETTY_NAME="?([^"\n]+)"?', Path("/etc/os-release").read_text(), re.M)
        return m.group(1) if m else "Linux"
    except OSError:
        return "Linux"


CPU_MODEL = cpu_model()


def disks():
    out = []
    for d in CFG.get("disks") or [{"label": "System", "path": "/"}]:
        try:
            s = os.statvfs(d["path"])
            total = s.f_blocks * s.f_frsize
            out.append({"label": d.get("label") or d["path"], "path": d["path"], "total": total, "used": total - s.f_bavail * s.f_frsize})
        except (OSError, KeyError):
            pass
    return out


@app.get("/api/system")
def api_system():
    return {
        "cpu": sampler.cpu_pct, "cores": os.cpu_count(), "cpus": sampler.core_pct, "cpuModel": CPU_MODEL,
        "load": list(map(float, open("/proc/loadavg").read().split()[:3])), "memory": meminfo(), "disks": disks(),
        "net": sampler.net_rate, "temp": temperature(), "uptime": float(open("/proc/uptime").read().split()[0]),
        "os": os_name(), "kernel": os.uname().release, "host": os.uname().nodename,
    }


@app.get("/api/network")
def api_network():
    rates = sampler.net_rate
    counted = {k: v for k, v in rates.items() if counted_iface(k)}
    ifaces = []
    for k, v in sorted(rates.items()):
        addrs = []
        try:
            for line in run(["ip", "-o", "addr", "show", "dev", k], timeout=5)[1].splitlines():
                parts = line.split()
                if parts[2] in ("inet", "inet6") and "scope global" in line:
                    addrs.append(parts[3].split("/")[0])
        except Exception:
            pass
        raw = sampler.net_raw.get(k, (0, 0))
        ifaces.append({"name": k, "rx": v["rx"], "tx": v["tx"], "rxTotal": raw[0], "txTotal": raw[1],
                       "counted": counted_iface(k), "addresses": addrs, "vpn": k.startswith(("tailscale", "wg", "tun", "zt"))})
    return {"now": {"rx": sum(v["rx"] for v in counted.values()), "tx": sum(v["tx"] for v in counted.values())},
            "interfaces": ifaces, **traffic.summary()}


# ----------------------------------------------------------------- apps ----
def since_ts(v):
    try:
        if v.startswith("@"):
            return int(v[1:]) or None
        if v and not v.startswith("0001"):
            return int(datetime.fromisoformat(re.sub(r"\.\d+", "", v).replace("Z", "+00:00")).timestamp())
    except ValueError:
        pass
    return None


HAS_DOCKER = shutil.which("docker") is not None


def docker_ok():
    if not HAS_DOCKER:
        return False
    return run(["docker", "info", "--format", "{{.ServerVersion}}"], timeout=8)[0] == 0


def systemd_status(unit):
    code, out, _ = run(["systemctl", "show", unit, "--no-pager", "--timestamp=unix",
                        "-p", "LoadState,ActiveState,SubState,MemoryCurrent,ActiveEnterTimestamp,UnitFileState"])
    p = dict(line.split("=", 1) for line in out.splitlines() if "=" in line)
    if p.get("LoadState") in ("not-found", None, ""):
        return {"state": "missing"}
    mem = p.get("MemoryCurrent", "")
    return {"state": p.get("ActiveState", "unknown"), "detail": p.get("SubState", ""),
            "sinceTs": since_ts(p.get("ActiveEnterTimestamp", "")), "enabled": p.get("UnitFileState", ""),
            "memory": int(mem) if mem.isdigit() else None}


docker_mem = {}


def refresh_docker_mem():
    if not HAS_DOCKER:
        return
    code, out, _ = run(["docker", "stats", "--no-stream", "--format", "{{json .}}"], timeout=25)
    units = {"B": 1, "KiB": 1024, "MiB": 1024 ** 2, "GiB": 1024 ** 3, "kB": 1e3, "MB": 1e6, "GB": 1e9}
    for line in out.splitlines():
        try:
            d = json.loads(line)
            m = re.match(r"([\d.]+)\s*([A-Za-z]+)", d["MemUsage"])
            docker_mem[d["Name"]] = int(float(m.group(1)) * units.get(m.group(2), 1))
        except Exception:
            pass


def docker_status(name):
    if not HAS_DOCKER:
        return {"state": "missing"}
    code, out, _ = run(["docker", "inspect", "-f", "{{.State.Status}}|{{.State.StartedAt}}|{{.HostConfig.RestartPolicy.Name}}", name])
    if code:
        return {"state": "missing"}
    status, started, policy = out.strip().split("|")
    state = {"running": "active", "exited": "inactive", "created": "inactive", "restarting": "activating",
             "paused": "inactive", "dead": "failed", "removing": "deactivating"}.get(status, status)
    return {"state": state, "detail": status, "sinceTs": since_ts(started) if state == "active" else None,
            "enabled": "enabled" if policy in ("always", "unless-stopped") else "disabled", "memory": docker_mem.get(name)}


def store_record(app_id):
    try:
        return json.loads((STATE / "store" / f"{app_id}.json").read_text())
    except (OSError, ValueError):
        return None


def store_url(rec):
    c = CATALOG.get(rec["id"], {})
    port = rec.get("webHost")
    if not port:
        return None
    return f"{c.get('scheme', 'http')}://{{host}}:{port}{c.get('path', '/')}"


# app logos bundled in static/logos (scripts/fetch-logos.py), by app id
LOGOS = {f.stem: f"/static/logos/{f.name}" for f in sorted((HERE / "static" / "logos").glob("*")) if f.suffix in (".svg", ".png")}


def all_apps():
    """Services/containers from the config, plus apps installed from the store."""
    out = []
    for a in CFG.get("apps") or []:
        if APP_ID_RE.match(str(a.get("id", ""))) and a.get("kind") in ("systemd", "docker") and UNIT_RE.match(str(a.get("target", ""))):
            out.append(dict(a))
    seen = {a["id"] for a in out}
    store_dir = STATE / "store"
    for f in sorted(store_dir.glob("*.json")) if store_dir.exists() else []:
        rec = store_record(f.stem)
        if not rec or rec["id"] in seen:
            continue
        c = CATALOG.get(rec["id"], {})
        out.append({"id": rec["id"], "name": c.get("name", rec["id"]), "kind": "docker", "target": f"homelab-{rec['id']}",
                    "about": c.get("description", ""), "icon": c.get("icon", "package"), "url": store_url(rec), "store": True})
    for a in out:
        a["logo"] = LOGOS.get(a["id"])
        a["logoLight"] = CATALOG.get(a["id"], {}).get("logoBg") == "light"
    return out


def app_by_id(app_id):
    return next((a for a in all_apps() if a["id"] == app_id), None)


def app_status(a):
    st = docker_status(a["target"]) if a["kind"] == "docker" else systemd_status(a["target"])
    return {**{k: v for k, v in a.items() if k != "target"}, **st, "frame": app_frame(a)}


@app.get("/api/apps")
def api_apps():
    return [app_status(a) for a in all_apps()]


# ------------------------------------------------------------ uninstall ----
# Every app can be uninstalled from its page: "keep" removes the program and leaves its settings for next
# time; "clean" removes everything it kept on the server. Shared/media folders are never touched.
MEDIA_DESTS = re.compile(r"^/(data|media|downloads?|music|movies|tv|shows|books|photos|pictures|videos?|mnt|srv|storage|share)(/|$)", re.I)


def docker_plan(a):
    name = a["target"]
    code, out, err = run(["docker", "inspect", name], timeout=30)
    if code:
        return {"kind": "docker", "container": name, "missing": True, "binds": [], "volumes": []}
    info = json.loads(out)[0]
    labels = (info.get("Config") or {}).get("Labels") or {}
    data_dir = CFG.store["dataDir"]
    binds, volumes = [], []
    for m in info.get("Mounts") or []:
        if m.get("Type") == "volume" and m.get("Name"):
            volumes.append(m["Name"])
        elif m.get("Type") == "bind":
            src, dest = m.get("Source", ""), m.get("Destination", "")
            parts = [x.lower() for x in src.split("/")]
            own = (name.lower() in parts or a["id"] in parts) and not MEDIA_DESTS.match(dest) and not (
                src == data_dir or src.startswith(data_dir.rstrip("/") + "/") or data_dir.startswith(src.rstrip("/") + "/"))
            binds.append({"path": src, "dest": dest, "own": own})
    return {"kind": "docker", "container": name, "image": (info.get("Config") or {}).get("Image"), "binds": binds, "volumes": volumes,
            "compose": labels.get("com.docker.compose.project.working_dir") or labels.get("com.docker.compose.project")}


def uninstall_plan(a):
    if a.get("store"):
        return {"kind": "store", "paths": [{"path": str(STATE / "apps" / a["id"]), "size": None}]}
    if a.get("noStop") or a["target"] in ("homelab", "docker"):
        return {"kind": a["kind"], "refuse": f"{a['name']} keeps the server running, so Home Lab won't uninstall it"}
    if a["kind"] == "docker":
        return docker_plan(a)
    try:
        return json.loads(helper("appremove", "plan", a["id"], timeout=120))
    except HTTPException as e:
        return {"kind": "systemd", "refuse": e.detail}


@app.get("/api/apps/{app_id}/uninstall")
def api_uninstall_plan(app_id: str):
    a = app_by_id(app_id)
    if not a:
        raise HTTPException(404, "unknown app")
    return {"app": {"id": a["id"], "name": a["name"]}, **uninstall_plan(a)}


def uninstall_job(job, a, clean):
    if a.get("store"):
        return remove_job(job, CATALOG[a["id"]], clean)
    if a["kind"] == "systemd":
        cmd = [*([] if os.environ.get("HOMELAB_DEV_NO_SUDO") else ["sudo", "-n"]), HELPER, "appremove", "run", a["id"], "clean" if clean else "keep"]
        if not _pkg_lock.acquire(blocking=False):
            job_log(job, "Waiting for another install to finish…")
            _pkg_lock.acquire()
        try:
            code = run_streaming(job, cmd, timeout=3600)
        finally:
            _pkg_lock.release()
        CFG.reload()
        if code:
            raise RuntimeError("see the messages above" if code != 124 else "it took too long")
        return
    plan = docker_plan(a)
    name = a["target"]
    if not plan.get("missing"):
        job_log(job, f"Removing the container {name}…")
        code, out, err = run(["docker", "rm", "-f", *(["-v"] if clean else []), name], timeout=120)
        if code:
            raise RuntimeError((err or out).strip()[-400:])
        if plan.get("compose"):
            job_log(job, f"It was started by Docker Compose ({plan['compose']}); that file is left as it is, so don't run it again unless you want the app back.")
    if clean:
        for v in plan.get("volumes") or []:
            c2, o2, e2 = run(["docker", "volume", "rm", v], timeout=120)
            job_log(job, f"Deleted the volume {v}" if not c2 else f"Kept the volume {v} (another container uses it)")
        if plan.get("image"):
            c2, _, _ = run(["docker", "image", "rm", plan["image"]], timeout=120)
            job_log(job, f"Deleted the image {plan['image']}" if not c2 else f"Kept the image {plan['image']} (another container uses it)")
        own = [b["path"] for b in plan.get("binds") or [] if b["own"]]
        if own:
            out = helper("appremove", "paths", a["id"], input=json.dumps(own), timeout=600)
            for line in out.splitlines():
                kind, _, rest = line.partition("\t")
                job_log(job, ("Deleted " if kind == "#deleted" else "Kept ") + rest.replace("\t", " – "))
        for b in plan.get("binds") or []:
            if not b["own"]:
                job_log(job, f"Left {b['path']} alone (shared or media folder)")
    else:
        job_log(job, "Its settings, volumes and image are kept.")
    helper("appremove", "forget", a["id"])
    CFG.reload()
    job_log(job, "Uninstalled.")


@app.post("/api/apps/{app_id}/uninstall")
async def api_uninstall(app_id: str, request: Request):
    need_header(request)
    a = app_by_id(app_id)
    if not a:
        raise HTTPException(404, "unknown app")
    body = {}
    try:
        body = await request.json()
    except Exception:
        pass
    mode = body.get("mode")
    if mode not in ("keep", "clean"):
        raise HTTPException(400, "choose keep or clean")
    plan = uninstall_plan(a)
    if plan.get("refuse"):
        raise HTTPException(400, plan["refuse"])
    if a.get("store") and not docker_ok():
        raise HTTPException(400, "Docker isn't running")
    return {"job": start_job(app_id, "uninstall", uninstall_job, a, mode == "clean")["id"]}


@app.post("/api/apps/{app_id}/{action}")
def api_app_action(app_id: str, action: str, request: Request):
    need_header(request)
    a = app_by_id(app_id)
    if not a or action not in ("start", "stop", "restart"):
        raise HTTPException(404, "unknown app or action")
    if action == "stop" and a.get("noStop"):
        raise HTTPException(400, f"{a['name']} can't be stopped from here (you could lock yourself out)")
    if a["kind"] == "docker":
        code, out, err = run(["docker", action, a["target"]], timeout=120)
        if code:
            raise HTTPException(500, (err or out).strip()[-400:] or "failed")
    else:
        helper("service", action, a["target"], timeout=120)
    return app_status(a)


REDACT = re.compile(r"(?i)((?:token|password|passwd|secret|apikey|api_key)[=:\s\"']+)[^\s\"'&]+")


def logs_for(kind, target, lines):
    if kind == "docker":
        code, out, err = run(["docker", "logs", "--tail", str(lines), "--timestamps", target], timeout=30)
        text = out + err
    else:
        code, text, err = run(["journalctl", "-u", target, "-n", str(lines), "--no-pager", "-o", "short-iso"], timeout=30)
        text = text or err
    return REDACT.sub(r"\1••••", text).splitlines()[-lines:]


@app.get("/api/apps/{app_id}/logs")
def api_app_logs(app_id: str, lines: int = 200):
    a = app_by_id(app_id)
    if not a:
        raise HTTPException(404, "unknown app")
    return {"lines": logs_for(a["kind"], a["target"], max(10, min(lines, 2000)))}


# ------------------------------------------------------- app detail ----
CGROUP_ROOT = Path("/sys/fs/cgroup")
_cg_prev = {}


def _read(path):
    try:
        return path.read_text()
    except OSError:
        return ""


def cgroup_sample(cg):
    stat = dict(l.split() for l in _read(cg / "cpu.stat").splitlines() if len(l.split()) == 2)
    rd = wr = 0
    for line in _read(cg / "io.stat").splitlines():
        for kv in line.split()[1:]:
            k, _, v = kv.partition("=")
            if k == "rbytes":
                rd += int(v)
            elif k == "wbytes":
                wr += int(v)

    def num(name):
        v = _read(cg / name).strip()
        return int(v) if v.isdigit() else None

    mstat = dict(l.split() for l in _read(cg / "memory.stat").splitlines() if len(l.split()) == 2)
    cur = num("memory.current")
    inactive = int(mstat.get("inactive_file", 0))
    return {"t": time.time(), "usec": int(stat.get("usage_usec", 0)), "rd": rd, "wr": wr,
            "mem": max(0, cur - inactive) if cur is not None else None, "peak": num("memory.peak"), "pids": num("pids.current"),
            "anon": int(mstat["anon"]) if "anon" in mstat else None, "file": int(mstat["file"]) if "file" in mstat else None}


def cgroup_rates(cg):
    key = str(cg)
    prev = _cg_prev.get(key)
    now = cgroup_sample(cg)
    if not prev or now["t"] - prev["t"] > 30 or now["t"] - prev["t"] < 0.5:
        prev = now
        time.sleep(1)
        now = cgroup_sample(cg)
    _cg_prev[key] = now
    dt = max(1e-3, now["t"] - prev["t"])
    cores = max(0.0, (now["usec"] - prev["usec"]) / 1e6 / dt)
    return {**{k: now[k] for k in ("mem", "peak", "pids", "anon", "file", "rd", "wr")},
            "cpuCores": round(cores, 3), "cpu": round(cores / (os.cpu_count() or 1) * 100, 2),
            "readRate": max(0, (now["rd"] - prev["rd"]) / dt), "writeRate": max(0, (now["wr"] - prev["wr"]) / dt)}


UNITS = {"b": 1, "kb": 1e3, "mb": 1e6, "gb": 1e9, "tb": 1e12, "kib": 1024, "mib": 1024 ** 2, "gib": 1024 ** 3, "tib": 1024 ** 4}


def to_bytes(text):
    m = re.match(r"\s*([\d.]+)\s*([A-Za-z]*)", text or "")
    return int(float(m.group(1)) * UNITS.get(m.group(2).lower(), 1)) if m else None


def docker_stats_usage(name):
    """Fallback when the container's cgroup isn't readable (cgroup v1, rootless or remote Docker)."""
    code, out, _ = run(["docker", "stats", "--no-stream", "--format", "{{json .}}", name], timeout=20)
    try:
        d = json.loads(out.strip().splitlines()[0])
    except (ValueError, IndexError):
        return None
    cores = float(d.get("CPUPerc", "0").rstrip("%") or 0) / 100
    rd, _, wr = d.get("BlockIO", "").partition("/")
    return {"mem": to_bytes(d.get("MemUsage", "").split("/")[0]), "peak": None, "pids": int(d["PIDs"]) if str(d.get("PIDs", "")).isdigit() else None,
            "anon": None, "file": None, "rd": to_bytes(rd) or 0, "wr": to_bytes(wr) or 0, "cpuCores": round(cores, 3),
            "cpu": round(cores / (os.cpu_count() or 1) * 100, 2), "readRate": None, "writeRate": None}


def docker_cgroup(cid):
    # systemd cgroup driver (most distros) or cgroupfs driver
    for p in (CGROUP_ROOT / "system.slice" / f"docker-{cid}.scope", CGROUP_ROOT / "docker" / cid):
        if p.exists():
            return p
    return None


@app.get("/api/apps/{app_id}/detail")
def api_app_detail(app_id: str):
    a = app_by_id(app_id)
    if not a:
        raise HTTPException(404, "unknown app")
    st = app_status(a)
    info = {"target": a["target"]}
    cg = None
    if a["kind"] == "docker":
        code, out, _ = run(["docker", "inspect", "-f", "{{.Id}}|{{.Config.Image}}|{{.RestartCount}}|{{.HostConfig.NetworkMode}}|"
                            "{{with index .State \"Health\"}}{{.Status}}{{end}}|{{.Created}}|{{len .Mounts}}", a["target"]])
        if not code:
            cid, image, restarts, net, health, created, mounts = out.strip().split("|")
            info.update(image=image, restarts=int(restarts), network=net, health=health or None, createdTs=since_ts(created), mounts=int(mounts))
            cg = docker_cgroup(cid)
        rec = store_record(a["id"]) if a.get("store") else None
        if rec:
            c = CATALOG.get(a["id"], {})
            hide = {(c.get("login") or {}).get("password")}
            info.update(secrets={k: v for k, v in (rec.get("secrets") or {}).items() if k not in hide and k not in (c.get("hiddenSecrets") or [])},
                        login=login_of(c, rec), version=split_image(rec["image"])[2], notes=c.get("notes"),
                        folders=rec.get("folders") or [], dataMount=rec.get("dataMount"), ports=rec.get("ports") or [])
    else:
        code, out, _ = run(["systemctl", "show", a["target"], "--no-pager", "-p", "ControlGroup,MainPID,NRestarts,Description,FragmentPath,User,Type"])
        p = dict(line.split("=", 1) for line in out.splitlines() if "=" in line)
        pid = p.get("MainPID", "")
        info.update(description=p.get("Description") or None, mainPid=int(pid) if pid.isdigit() and pid != "0" else None,
                    restarts=int(p["NRestarts"]) if p.get("NRestarts", "").isdigit() else None,
                    unitFile=p.get("FragmentPath") or None, user=p.get("User") or "root", serviceType=p.get("Type") or None)
        if p.get("ControlGroup"):
            path = CGROUP_ROOT / p["ControlGroup"].lstrip("/")
            cg = path if path.exists() else None
    usage = None
    if st["state"] == "active":
        usage = cgroup_rates(cg) if cg else docker_stats_usage(a["target"]) if a["kind"] == "docker" else None
    return {**st, "info": info, "usage": usage, "totalMem": meminfo()["total"], "cores": os.cpu_count()}


# ------------------------------------------------------------ app store ----
JOBS = {}  # job id -> {"app", "action", "state", "log", "started", "finished"}
_job_lock = threading.Lock()


def listening_ports():
    """Ports something already listens on (tcp) or is bound to (udp)."""
    used = set()
    for name, listen_state in (("tcp", "0A"), ("tcp6", "0A"), ("udp", None), ("udp6", None)):
        try:
            for line in Path(f"/proc/net/{name}").read_text().splitlines()[1:]:
                f = line.split()
                if listen_state is None or f[3] == listen_state:
                    used.add((int(f[1].rsplit(":", 1)[1], 16), name.rstrip("6")))
        except OSError:
            pass
    return used


def reserved_ports():
    """Host ports already promised to other installed store apps (even stopped ones)."""
    out = set()
    store_dir = STATE / "store"
    for f in store_dir.glob("*.json") if store_dir.exists() else []:
        rec = store_record(f.stem) or {}
        out |= {(p["host"], p["proto"]) for p in rec.get("ports", [])}
    out.add((int(CFG.get("port") or 8443), "tcp"))
    return out


def pick_ports(c):
    """Default host ports, moved up when something else already uses them."""
    taken = listening_ports() | reserved_ports()
    chosen = []
    for p in c.get("ports", []):
        host = p["host"]
        while (host, p["proto"]) in taken or any(host == q["host"] and p["proto"] == q["proto"] for q in chosen):
            host += 1
            if host > 65535:
                raise ValueError("no free port")
        # a tcp+udp pair on the same number stays together
        prev = next((q for q in chosen if q["container"] == p["container"] and q["proto"] != p["proto"]), None)
        if prev and (prev["host"], p["proto"]) not in taken:
            host = prev["host"]
        container = host if c.get("samePort") and p["container"] == c.get("web") else p["container"]
        chosen.append({"container": container, "host": host, "proto": p["proto"]})
        taken.add((host, p["proto"]))
    return chosen


def gen_secret(kind):
    if kind == "hex64":
        return secrets.token_hex(32)
    if kind == "base64":
        return base64.b64encode(secrets.token_bytes(32)).decode()
    alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return "".join(secrets.choice(alphabet) for _ in range(20))


def fill(value, s):
    return str(value).replace("{puid}", str(s["puid"])).replace("{pgid}", str(s["pgid"])).replace("{tz}", s["tz"])


def vol_dir(path):
    return path.strip("/").replace("/", "-") or "root"


def build_run_args(c, ports, env, s, folders, image):
    name = f"homelab-{c['id']}"
    args = ["run", "-d", "--name", name, "--restart", "unless-stopped",
            "--label", f"homelab.app={c['id']}", "--label", "homelab.managed=true"]
    if c.get("network") == "host":
        args += ["--network", "host"]
    else:
        for p in ports:
            args += ["-p", f"{p['host']}:{p['container']}/{p['proto']}"]
    for k, v in env.items():
        args += ["-e", f"{k}={v}"]
    for host_dir, container in folders:
        args += ["-v", f"{host_dir}:{container}"]
    if c.get("data"):
        args += ["-v", f"{s['dataDir']}:{c['data']}{':ro' if c.get('dataReadOnly') else ''}"]
    if c.get("gpu") and gpu_present():
        args += ["--device", f"{DRI}:{DRI}"]
    if c.get("dockerSocket"):
        args += ["-v", "/var/run/docker.sock:/var/run/docker.sock:ro"]
    if c.get("pid") == "host":
        args += ["--pid", "host"]
    if c.get("user"):
        args += ["--user", f"{s['puid']}:{s['pgid']}"]
    args.append(image)
    args += [str(x) for x in c.get("command") or []]
    return args


def job_log(job, line):
    with _job_lock:
        job["log"].append(REDACT.sub(r"\1••••", line.rstrip()))
        del job["log"][:-400]


def run_streaming(job, cmd, timeout=1800):
    """Run a command, copying its output into the job log as it comes."""
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    start = time.time()
    last = ""
    for line in p.stdout:
        line = line.strip()
        # docker pull prints a line per layer and progress; keep the log readable
        if line and line != last and not re.match(r"^[0-9a-f]{12}: (Waiting|Downloading|Extracting|Verifying)", line):
            job_log(job, line)
        last = line
        if time.time() - start > timeout:
            p.kill()
            job_log(job, "Took too long, stopped.")
            return 124
    return p.wait()


# ------------------------------------------------------------- versions ----
TAG_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$")
# tags that aren't releases: per-processor builds, digests, test builds, lsio's "version-" aliases
SKIP_TAG = re.compile(r"(^|[-_.])(amd64|arm64|arm64v8|arm32v7|armhf|armv7|i386|ppc64le|s390x|sha256|nightly|dev|develop|beta|alpha|rc\d*|"
                      r"unstable|test|testing|edge|preview|snapshot|pr)([-_.]|\d|$)|^version-", re.I)
VER_TAG = re.compile(r"^v?(\d+(?:\.\d+){1,2})(?:[-+._][\w.+-]*)?$")
_versions = {}


def split_image(image):
    """'lscr.io/linuxserver/qbittorrent:latest' -> registry, repository, tag, name without the tag."""
    name, tag = image.rsplit(":", 1) if ":" in image.rsplit("/", 1)[-1] else (image, "latest")
    first = name.split("/", 1)[0]
    if "/" in name and ("." in first or ":" in first or first == "localhost"):
        registry, repo = name.split("/", 1)
    else:
        registry, repo = "docker.io", name
    if registry == "docker.io" and "/" not in repo:
        repo = f"library/{repo}"
    return registry, repo, tag, name


def _registry_token(header):
    params = dict(re.findall(r'(\w+)="([^"]*)"', header))
    realm = params.get("realm", "")
    if not realm.startswith("https://"):
        raise RuntimeError("the registry wants a login")
    q = urllib.parse.urlencode({k: v for k, v in params.items() if k in ("service", "scope")})
    with urllib.request.urlopen(urllib.request.Request(f"{realm}?{q}", headers={"User-Agent": "homelab"}), timeout=20) as r:
        d = json.loads(r.read(1 << 20))
    return d.get("token") or d.get("access_token")


MANIFEST_TYPES = ", ".join(["application/vnd.oci.image.index.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json",
                            "application/vnd.docker.distribution.manifest.v2+json", "application/vnd.oci.image.manifest.v1+json"])


class Registry:
    """Anonymous access to an image's registry, like docker pull (one token per repository)."""

    def __init__(self, registry, repo):
        self.host = {"docker.io": "registry-1.docker.io", "lscr.io": "ghcr.io"}.get(registry, registry)
        self.repo, self.token = repo, None

    def request(self, path, method="GET", accept=None):
        url = path if path.startswith("https://") else f"https://{self.host}/v2/{self.repo}/{path}"
        for _ in range(2):
            headers = {"User-Agent": "homelab", **({"Authorization": f"Bearer {self.token}"} if self.token else {}),
                       **({"Accept": accept} if accept else {})}
            try:
                r = urllib.request.urlopen(urllib.request.Request(url, headers=headers, method=method), timeout=20)
                return r
            except urllib.error.HTTPError as e:
                if e.code == 401 and not self.token:
                    self.token = _registry_token(e.headers.get("WWW-Authenticate", ""))
                    continue
                raise
        raise RuntimeError("registry login failed")

    def tags(self):
        url, tags = "tags/list?n=1000", []
        for _ in range(40):
            with self.request(url) as r:
                data, link = json.loads(r.read(20 << 20)), r.headers.get("Link", "")
            tags += [t for t in data.get("tags") or [] if isinstance(t, str)]
            m = re.search(r'<([^>]+)>;\s*rel="next"', link)
            if not m:
                break
            url = urllib.parse.urljoin(f"https://{self.host}", m.group(1))
        return tags

    def digest(self, tag):
        """What a tag points to (HEAD only: doesn't count as a pull)."""
        try:
            with self.request(f"manifests/{tag}", method="HEAD", accept=MANIFEST_TYPES) as r:
                return r.headers.get("Docker-Content-Digest")
        except Exception:
            return None


def _nat(t):
    return [(0, int(x), "") if x.isdigit() else (1, 0, x) for x in re.split(r"(\d+)", t) if x]


def release_tags(tags, limit=None):
    """One tag per release (newest build of it), highest version first: [{"tag", "label"}]."""
    groups = {}
    for t in tags:
        m = VER_TAG.match(t)
        if not m or not TAG_RE.match(t) or SKIP_TAG.search(t):
            continue
        groups.setdefault(m.group(1), []).append(t)
    out = []
    for base in sorted(groups, key=_nat, reverse=True)[:limit]:
        plain = [t for t in groups[base] if t in (base, f"v{base}")]
        out.append({"tag": plain[0] if plain else max(groups[base], key=_nat), "label": base})
    return out


def current_releases(reg, default, show=25, probe=80):
    """Releases from the one the default tag (e.g. latest) points to, going back.

    Tag numbers alone mislead: images keep years-old tags with bigger numbers (qBittorrent's "14.3.9",
    Jellyfin's dated builds). So: find which release tag is the same image as the default one, and
    list from there down. If none matches, the list is just sorted by number."""
    tags = reg.tags()
    # a variant default ("latest-full"): only that variant's releases ("5.0.0-full", not "5.0.0")
    variant = re.fullmatch(r"latest[-_]([A-Za-z0-9]+)", default)
    if variant:
        tags = [t[: -len(variant.group(1)) - 1] for t in tags if re.search(rf"\d[-_]{re.escape(variant.group(1))}$", t)]
    cands = release_tags(tags)
    if variant:
        cands = [{"tag": f"{x['tag']}-{variant.group(1)}", "label": x["label"]} for x in cands]
    # a numbered default tag ("1", "v2", "1.23") stays in its own series (Uptime Kuma's "1" isn't 2.x)
    series = re.fullmatch(r"v?(\d+(?:\.\d+)?)", default)
    if series:
        cands = [x for x in cands if x["label"] == series.group(1) or x["label"].startswith(series.group(1) + ".")] or cands
    # "2.16" next to "2.16.0", "2.16.1": the short one is just an alias
    labels = {x["label"] for x in cands}
    cands = [x for x in cands if x["label"].count(".") != 1 or not any(o.startswith(x["label"] + ".") for o in labels)]
    # dated tags (Jellyfin's old 2021.12.16 builds, or Minecraft's real 2026.12.0 releases) and plain version
    # numbers are tried apart: whichever holds what the default tag points to is the list
    dated = [x for x in cands if int(x["label"].split(".")[0]) >= 1900]
    plain = [x for x in cands if x not in dated]
    groups = [plain, dated] if dated and plain else [cands]
    want = reg.digest(default)
    if want:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(8) as pool:
            for group in groups:
                digests = list(pool.map(lambda x: reg.digest(x["tag"]), group[:probe]))
                for i, d in enumerate(digests):
                    if d == want:
                        return group[i:i + show]
    # no tag matched: recent dated releases win over old plain numbers (and the other way round)
    if dated and plain and int(dated[0]["label"].split(".")[0]) >= datetime.now().year - 1:
        return dated[:show]
    if not plain and dated and int(dated[0]["label"].split(".")[0]) < datetime.now().year - 1:
        return []  # only years-old leftover tags: offer just the default
    return groups[0][:show]


def image_for(c, version):
    """The catalog image, or the same image at another tag."""
    registry, repo, default, name = split_image(c["image"])
    if not version or version == default:
        return c["image"]
    if not TAG_RE.match(str(version)):
        raise HTTPException(400, "that isn't a valid version")
    return f"{name}:{version}"


@app.get("/api/store/{app_id}/versions")
def api_store_versions(app_id: str):
    c = CATALOG.get(app_id)
    if not c:
        raise HTTPException(404, "unknown app")
    registry, repo, default, _ = split_image(c["image"])
    rec = store_record(app_id)
    current = split_image(rec["image"])[2] if rec else None
    hit = _versions.get((registry, repo))
    if not hit or time.time() - hit[0] > 1800:
        try:
            hit = (time.time(), current_releases(Registry(registry, repo), default))
        except Exception:
            return {"default": default, "current": current, "versions": [],
                    "error": "Couldn't get the list of versions from the image registry right now."}
        _versions[(registry, repo)] = hit
    return {"default": default, "current": current, "versions": hit[1]}


# ----------------------------------------------------------------- login ----
def qbt_pbkdf2(password):
    """qBittorrent's WebUI password format: PBKDF2-HMAC-SHA512, 100000 rounds, base64 salt:key."""
    salt = secrets.token_bytes(16)
    key = hashlib.pbkdf2_hmac("sha512", password.encode(), salt, 100000, 64)
    return f"{base64.b64encode(salt).decode()}:{base64.b64encode(key).decode()}"


FILE_FILTERS = {"qbt_pbkdf2": qbt_pbkdf2}


LOGIN_USER_RE = re.compile(r"^[A-Za-z0-9._@-]{1,64}$")


def login_of(c, rec):
    """What to show as the app's login: {"user", "password", "default"} or {"kept": True}."""
    lg = c.get("login")
    if not lg:
        return None
    user = (rec or {}).get("loginUser") or lg.get("user")
    if rec and rec.get("loginKept"):
        return {"user": user, "kept": True}
    if lg.get("default") is not None:
        return {"user": user, "password": lg["default"], "default": True}
    pw = (rec.get("secrets") or {}).get(lg.get("password")) if rec else None
    return {"user": user, "password": pw} if pw else {"user": user}


def chosen_login(c, body):
    """A username/password the person typed at install (both optional): validated, or None."""
    lg, want = c.get("login") or {}, body.get("login") or {}
    if not isinstance(want, dict) or not lg.get("custom"):
        return None
    user, pw = str(want.get("user") or "").strip(), str(want.get("password") or "")
    if user and not (lg.get("userEnv") or lg.get("userInFiles")):
        user = ""  # this app's username is fixed
    if user and not LOGIN_USER_RE.match(user):
        raise HTTPException(400, "Username: use letters, digits and . _ @ - only")
    if pw and not (8 <= len(pw) <= 128) or re.search(r"[\x00-\x1f\x7f]", pw):
        raise HTTPException(400, "Password: 8 to 128 characters")
    return {"user": user, "password": pw} if user or pw else None


# --------------------------------------------------------------- extras ----
def extras_of(c):
    return EXTRAS.get(c.get("extras") or "")


def chosen_extras(c, raw):
    """A theme/add-ons/plugins choice from the store window, checked against the app's extras list (or None)."""
    ext = extras_of(c)
    if not ext or not isinstance(raw, dict):
        return None
    theme, variant = str(raw.get("theme") or ""), str(raw.get("variant") or "")
    if theme:
        t = next((t for t in ext["themes"] if t["id"] == theme), None)
        if not t:
            raise HTTPException(400, "unknown theme")
        if not any(v["id"] == variant for v in t["variants"]):
            variant = t["variants"][0]["id"]
    else:
        variant = ""
    addons = [str(a) for a in raw.get("addons") or []]
    plugins = [str(p) for p in raw.get("plugins") or []]
    known_a, known_p = {a["id"] for a in ext.get("addons") or []}, {p["id"] for p in ext["plugins"] if not p.get("hidden")}
    if not set(addons) <= known_a or not set(plugins) <= known_p:
        raise HTTPException(400, "unknown add-on or plugin")
    return {"theme": theme, "variant": variant, "addons": sorted(set(addons)), "plugins": sorted(set(plugins))}


def app_abi(image):
    """The app's own version from its image (linuxserver labels it, e.g. 12.4ubu2604-ls64 -> 12.4.0)."""
    code, out, _ = run(["docker", "image", "inspect", "-f",
                        '{{index .Config.Labels "org.opencontainers.image.version"}} {{index .Config.Labels "build_version"}}', image], timeout=30)
    m = re.search(r"(?<![\d.])(\d{1,3})\.(\d{1,3})(?:\.(\d{1,4}))?", out if code == 0 else "")
    return f"{m.group(1)}.{m.group(2)}.{m.group(3) or 0}" if m else None


def apply_extras(job, c, sel, image, quiet=False):
    """Theme and plugins into the app's settings, while it's stopped. Problems with single plugins are reported, not fatal."""
    abi = app_abi(image)
    if not abi:
        job_log(job, "Couldn't tell which version this is, so no themes or plugins were added.")
        return False
    names = {p["id"]: p["name"] for p in extras_of(c)["plugins"]}
    if sel["plugins"] and not quiet:
        job_log(job, f"Adding {len(sel['plugins'])} plugin(s) for version {abi}: {', '.join(names[p] for p in sel['plugins'])}…")
    out = helper("extras", c["id"], abi, input=json.dumps(sel), timeout=1200)
    if quiet:
        return "#fresh" in out.splitlines()
    labels = {"#installed": "Added", "#kept": "Already there", "#removed": "Removed", "#skipped": "Skipped", "#failed": "Couldn't add"}
    ok = True
    job["extrasFresh"] = "#fresh" in out.splitlines()
    for line in out.splitlines():
        kind, _, rest = line.partition("\t")
        if kind in labels:
            job_log(job, f"{labels[kind]}: {rest.replace(chr(9), ' – ')}")
            ok = ok and kind != "#failed"
        elif kind == "#theme":
            t = next((t for t in extras_of(c)["themes"] if t["id"] == rest), None)
            addons = {a["id"]: a["name"] for a in extras_of(c).get("addons") or []}
            job_log(job, f"Theme: {t['name'] if t else 'Jellyfin default'}" + (f" + {', '.join(addons.get(x, x) for x in sel['addons'])}" if sel["addons"] else ""))
    return ok


# ------------------------------------------------------------------ GPU ----
# Media apps get the server's GPU (/dev/dri) when it has one. For Jellyfin, Home Lab also asks the GPU what it can
# decode and encode (vainfo, shipped in the image) and switches on hardware transcoding for exactly that.
DRI = "/dev/dri"
VAAPI_DECODE = [("h264", r"VAProfileH264(Main|High)"), ("hevc", r"VAProfileHEVCMain"), ("mpeg2video", r"VAProfileMPEG2"),
                ("vc1", r"VAProfileVC1"), ("vp8", r"VAProfileVP8"), ("vp9", r"VAProfileVP9Profile0"), ("av1", r"VAProfileAV1Profile0")]


def gpu_present():
    return os.path.isdir(DRI) and any(n.startswith("renderD") for n in os.listdir(DRI))


def hw_from_vainfo(text):
    """vainfo's profile list -> what Jellyfin may use: {"codecs", "hevc10", "vp910", "encode"} or None."""
    pairs = re.findall(r"^\s*(VAProfile\w+)\s*:\s*(VAEntrypoint\w+)", text or "", re.M)
    dec = {p for p, e in pairs if e == "VAEntrypointVLD"}
    enc = {p for p, e in pairs if e in ("VAEntrypointEncSlice", "VAEntrypointEncSliceLP")}
    codecs = [name for name, pat in VAAPI_DECODE if any(re.match(pat + r"(\b|$|[^0-9])", p) for p in dec)]
    h264_enc = any(re.match(r"VAProfileH264(Main|High)$", p) for p in enc)
    if not codecs and not h264_enc:
        return None
    return {"codecs": codecs, "hevc10": "VAProfileHEVCMain10" in dec, "vp910": "VAProfileVP9Profile2" in dec, "encode": h264_enc}


def gpu_transcoding(job, c):
    """Jellyfin is running with the GPU: read its capabilities, then write them into its settings (stop, write, start)."""
    name = f"homelab-{c['id']}"
    render = sorted(n for n in os.listdir(DRI) if n.startswith("renderD"))[0]
    code, out, err = run(["docker", "exec", name, "/usr/lib/jellyfin-ffmpeg/vainfo", "--display", "drm", "--device", f"/dev/dri/{render}"], timeout=60)
    hw = hw_from_vainfo(out + err) if code == 0 else None
    if not hw:
        job_log(job, "The GPU didn't report any video formats Jellyfin can use, so it keeps transcoding on the processor.")
        return
    hw["device"] = f"/dev/dri/{render}"
    run(["docker", "stop", "-t", "30", name], timeout=90)
    try:
        helper("hwaccel", c["id"], input=json.dumps(hw), timeout=60)
        extra = [x for x, on in (("10-bit HEVC", hw["hevc10"]), ("10-bit VP9", hw["vp910"])) if on]
        job_log(job, f"Hardware transcoding on (GPU): decodes {', '.join(hw['codecs'] + extra)}"
                     f"{'; encodes H.264' if hw['encode'] else ''}.")
    except HTTPException as e:
        job_log(job, f"Couldn't switch on hardware transcoding ({e.detail}).")
    finally:
        run(["docker", "start", name], timeout=120)


def wait_ready(job, c, what):
    ready = (extras_of(c) or {}).get("readyLog") or "Startup complete"
    job_log(job, f"Waiting for {c['name']} to start ({what})…")
    for _ in range(90):
        time.sleep(2)
        code, out, err = run(["docker", "logs", f"homelab-{c['id']}"], timeout=20)
        if ready in out + err:
            return True
    return False


def finish_first_start(job, c, sel, image, fresh_extras, gpu):
    """After Jellyfin's very first start: put back the plugin repositories it resets, and set up GPU transcoding."""
    if not wait_ready(job, c, "first start"):
        job_log(job, "It's taking long to start; its plugins and GPU still work, but set hardware transcoding in its Dashboard if you want it.")
        return
    name = f"homelab-{c['id']}"
    if fresh_extras:
        run(["docker", "stop", "-t", "30", name], timeout=90)
        try:
            apply_extras(job, c, sel, image, quiet=True)
            job_log(job, "Plugin repositories added, so the plugins keep updating.")
        except HTTPException as e:
            job_log(job, f"Couldn't add the plugin repositories ({e.detail}).")
        finally:
            run(["docker", "start", name], timeout=120)
        if gpu and not wait_ready(job, c, "restart"):
            return
    if gpu:
        gpu_transcoding(job, c)


def extras_job(job, c, sel):
    rec = store_record(c["id"])
    if not rec:
        raise RuntimeError("not installed")
    name = f"homelab-{c['id']}"
    job_log(job, f"Stopping {c['name']} for a moment…")
    run(["docker", "stop", "-t", "30", name], timeout=90)
    try:
        ok = apply_extras(job, c, sel, rec["image"])
    finally:
        job_log(job, f"Starting {c['name']}…")
        code, out, err = run(["docker", "start", name], timeout=120)
        if code:
            raise RuntimeError((err or out).strip()[-400:] or "docker start failed")
    rec["extras"] = sel
    rec_file = STATE / "store" / f"{c['id']}.json"
    tmp = rec_file.with_suffix(".tmp")
    tmp.write_text(json.dumps(rec, indent=1))
    os.chmod(tmp, 0o600)
    tmp.replace(rec_file)
    job_log(job, "Done. Reload its page (Ctrl+F5) to see the new look." if ok else "Done, but some extras couldn't be added (see above).")


@app.get("/api/store/{app_id}/extras")
def api_store_extras(app_id: str):
    c = CATALOG.get(app_id)
    ext = extras_of(c) if c else None
    if not ext:
        raise HTTPException(404, "this app has no extras")
    rec = store_record(app_id)
    hidden = {p["id"]: p["name"] for p in ext["plugins"] if p.get("hidden")}
    plugins = [{k: p.get(k) for k in ("id", "name", "group", "description", "website", "note")}
               | {"needs": [hidden[r] for r in p.get("requires") or [] if r in hidden]} for p in ext["plugins"] if not p.get("hidden")]
    themes = [{k: t[k] for k in ("id", "name", "author", "website", "description", "preview")}
              | {"variants": [{"id": v["id"], "name": v["name"]} for v in t["variants"]]} for t in ext["themes"]]
    return {"about": ext["about"], "groups": ext["groups"], "recommended": ext["recommended"], "themes": themes,
            "addons": [{k: a[k] for k in ("id", "name", "author", "website", "description")} for a in ext.get("addons") or []],
            "plugins": plugins, "current": (rec or {}).get("extras")}


def install_job(job, c, inputs, image, login=None, extras=None):
    s = CFG.store
    app_id = c["id"]
    rec_file = STATE / "store" / f"{app_id}.json"
    job_log(job, f"Installing {c['name']} ({image})")
    ports = pick_ports(c) if c.get("network") != "host" else []
    for p, d in zip(ports, c.get("ports", [])):
        if p["host"] != d["host"]:
            job_log(job, f"Port {d['host']}/{d['proto']} is taken, using {p['host']} instead.")
    env = {}
    if c.get("lsio"):
        env.update({"PUID": str(s["puid"]), "PGID": str(s["pgid"]), "TZ": s["tz"]})
    env.update({k: fill(v, s) for k, v in (c.get("env") or {}).items()})
    web_host = None
    if c.get("web"):
        if c.get("network") == "host":
            web_host = c["web"]
        else:  # the first tcp port is the web one when samePort moved it
            web_idx = next(i for i, d in enumerate(c["ports"]) if d["container"] == c["web"] and d["proto"] == "tcp")
            web_host = ports[web_idx]["host"]
            if c.get("samePort"):
                env[c["samePort"]] = str(web_host)
    for k, v in env.items():  # apps that must know their own address
        if "localhost:" in v and web_host:
            env[k] = v.replace(f"localhost:{c['web']}", f"localhost:{web_host}")
    gen = {k: gen_secret(kind) for k, kind in (c.get("secrets") or {}).items()}
    lg = c.get("login") or {}
    login_user = (login or {}).get("user") or lg.get("user")
    if (login or {}).get("password"):
        gen[lg["password"]] = login["password"]
        job_log(job, "Using the password you chose.")
    if lg.get("userEnv") and login_user:
        env[lg["userEnv"]] = login_user
    env.update(gen)
    shown_inputs = {}
    for i in c.get("inputs") or []:
        v = inputs.get(i["env"])
        if i.get("type") == "accept":
            v = i.get("value", "TRUE") if v else None
        if v:
            env[i["env"]] = str(v)
            if not i.get("secret"):
                shown_inputs[i["env"]] = str(v)
    job_log(job, "Preparing folders…")
    # values for the app's starting settings files (e.g. qBittorrent's login), filled in by the helper
    # only the values its files use (a password typed by a person goes in hashed, never as is)
    file_text = "\n".join([line for f in c.get("files") or [] for line in f["lines"]] +
                          [i["value"] for f in c.get("files") or [] for i in f.get("iniSet") or []])
    values = {}
    for k, v in gen.items():
        if f"{{{k}}}" in file_text:
            values[k] = v
        for fname, fn in FILE_FILTERS.items():
            if f"{{{k}|{fname}}}" in file_text:
                values[f"{k}|{fname}"] = fn(v)
    if "{LOGIN_USER}" in file_text:
        values["LOGIN_USER"] = login_user
    out = helper("appdirs", app_id, *(["--login"] if login else []), input=json.dumps(values), timeout=120)
    folders = [(line.split("\t")[0], line.split("\t")[1]) for line in out.splitlines() if "\t" in line and not line.startswith("#")]
    kept = [line.split("\t", 1)[1] for line in out.splitlines() if line.startswith("#kept\t")]
    for f in kept:
        job_log(job, f"Kept your earlier settings ({f}), so the login is the one you used before.")
    for line in out.splitlines():
        if line.startswith("#updated\t"):
            job_log(job, f"Kept your earlier settings and set the login in them ({line.split(chr(9), 1)[1]}).")
    job_log(job, "Downloading the app (this can take a few minutes the first time)…")
    if run_streaming(job, ["docker", "pull", image]) != 0:
        raise RuntimeError("couldn't download the image")
    run(["docker", "rm", "-f", f"homelab-{app_id}"], timeout=60)
    if extras and (extras["theme"] or extras["addons"] or extras["plugins"]):
        job_log(job, "Adding the theme and plugins you picked…")
        try:
            apply_extras(job, c, extras, image)
        except HTTPException as e:
            job_log(job, f"Couldn't add the extras ({e.detail}); {c['name']} is installed without them. Try again from its store window.")
            extras = None
    args = build_run_args(c, ports, env, s, folders, image)
    job_log(job, "Starting…")
    code, out, err = run(["docker", *args], timeout=180)
    if code:
        raise RuntimeError((err or out).strip()[-500:] or "docker run failed")
    fresh_extras = bool(extras and job.pop("extrasFresh", False))
    gpu = c.get("gpu") == "jellyfin" and "--device" in args
    if fresh_extras or gpu:
        finish_first_start(job, c, extras, image, fresh_extras, gpu)
    # apps that print their first password in the log (and nowhere else): read it once and keep it
    login_kept = bool(kept)
    for name, pattern in (c.get("logSecrets") or {}).items():
        job_log(job, "Waiting for its first password…")
        found = None
        for _ in range(45):
            time.sleep(2)
            lc, lo, le = run(["docker", "logs", f"homelab-{app_id}"], timeout=20)
            m = re.search(pattern, lo + le)
            if m:
                found = m.group(1)
                break
        if found:
            gen[name] = found
        else:
            login_kept = True
            job_log(job, "It didn't print a new password (its earlier settings were kept?): log in as before.")
    rec_file.parent.mkdir(parents=True, exist_ok=True)
    rec = {"id": app_id, "image": image, "args": args, "ports": ports, "webHost": web_host,
           "secrets": {k: v for k, v in gen.items()}, "inputs": shown_inputs, "installed": int(time.time()),
           "folders": [h for h, _ in folders], "dataMount": f"{s['dataDir']} → {c['data']}" if c.get("data") else None,
           "loginKept": login_kept, "loginUser": login_user, "extras": extras}
    tmp = rec_file.with_suffix(".tmp")
    tmp.write_text(json.dumps(rec, indent=1))
    os.chmod(tmp, 0o600)
    tmp.replace(rec_file)
    if web_host:
        job_log(job, f"Done. Open it at port {web_host}.")
    else:
        job_log(job, "Done.")


def update_job(job, c, image=None):
    rec = store_record(c["id"])
    if not rec:
        raise RuntimeError("not installed")
    old_image = rec["image"]
    image = image or old_image
    if image != old_image:
        job_log(job, f"Switching {c['name']} from {split_image(old_image)[2]} to {split_image(image)[2]}…")
    else:
        job_log(job, f"Checking for a newer {c['name']} ({split_image(image)[2]})…")
    before = run(["docker", "inspect", "-f", "{{.Image}}", f"homelab-{c['id']}"])[1].strip()
    if run_streaming(job, ["docker", "pull", image]) != 0:
        raise RuntimeError("couldn't download the image")
    after = run(["docker", "image", "inspect", "-f", "{{.Id}}", image])[1].strip()
    args = [image if a == old_image else a for a in rec["args"]]
    gpu_added = bool(c.get("gpu") and gpu_present() and "--device" not in args)
    if before and before == after and not gpu_added:
        job_log(job, "Already up to date.")
        return
    if gpu_added:
        args = args[:-1 - len(c.get("command") or [])] + ["--device", f"{DRI}:{DRI}"] + args[-1 - len(c.get("command") or []):]
        job_log(job, "This server has a GPU: giving it to the app for hardware video conversion.")
    job_log(job, "Downloaded, restarting with it…")
    run(["docker", "rm", "-f", f"homelab-{c['id']}"], timeout=120)
    code, out, err = run(["docker", *args], timeout=180)
    if code:
        job_log(job, "That version didn't start; going back to the one you had.")
        run(["docker", "rm", "-f", f"homelab-{c['id']}"], timeout=120)
        run(["docker", *rec["args"]], timeout=180)
        raise RuntimeError((err or out).strip()[-500:] or "docker run failed")
    if image != old_image or gpu_added:
        rec.update(image=image, args=args)
        rec_file = STATE / "store" / f"{c['id']}.json"
        tmp = rec_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(rec, indent=1))
        os.chmod(tmp, 0o600)
        tmp.replace(rec_file)
    if before and before != after:
        run(["docker", "image", "rm", before], timeout=120)  # fails harmlessly if something else uses it
    if gpu_added and c.get("gpu") == "jellyfin" and wait_ready(job, c, "restart"):
        gpu_transcoding(job, c)
    job_log(job, "Updated.")


def remove_job(job, c, delete_data):
    job_log(job, f"Removing {c['name']}…")
    image = (store_record(c["id"]) or {}).get("image") or c["image"]
    code, out, err = run(["docker", "rm", "-f", f"homelab-{c['id']}"], timeout=120)
    if code and "No such container" not in err:
        raise RuntimeError((err or out).strip()[-400:])
    (STATE / "store" / f"{c['id']}.json").unlink(missing_ok=True)
    if delete_data:
        helper("rmappdata", c["id"], timeout=300)
        job_log(job, "Deleted its settings and files (the shared data folder is untouched).")
    else:
        job_log(job, "Removed. Its settings are kept: installing it again picks up where you left off.")
    run(["docker", "image", "rm", image], timeout=120)


def start_job(app_id, action, fn, *args):
    with _job_lock:
        for j in JOBS.values():
            if j["app"] == app_id and j["state"] == "running":
                raise HTTPException(409, "something is already running for this app")
        jid = secrets.token_hex(6)
        job = {"id": jid, "app": app_id, "action": action, "state": "running", "log": [], "started": time.time(), "finished": None}
        JOBS[jid] = job
        for k in sorted(JOBS, key=lambda k: JOBS[k]["started"])[:-30]:
            if JOBS[k]["state"] != "running":
                del JOBS[k]

    def work():
        try:
            fn(job, *args)
            job["state"] = "done"
        except Exception as e:
            job_log(job, f"Failed: {e.detail if isinstance(e, HTTPException) else e}")
            job["state"] = "failed"
        job["finished"] = time.time()

    threading.Thread(target=work, daemon=True).start()
    return job


@app.get("/api/store")
def api_store():
    installed = {}
    store_dir = STATE / "store"
    for f in store_dir.glob("*.json") if store_dir.exists() else []:
        rec = store_record(f.stem)
        if rec:
            installed[rec["id"]] = rec
    try:
        with_data = {d.name for d in (STATE / "apps").iterdir() if d.is_dir()}
    except OSError:
        with_data = set()
    out = []
    for c in CATALOG.values():
        rec = installed.get(c["id"])
        out.append({k: c.get(k) for k in ("id", "name", "category", "description", "website", "icon", "web", "notes", "network", "dockerSocket", "inputs", "image", "data")}
                   | {"installed": bool(rec), "url": store_url(rec) if rec else None, "ports": rec["ports"] if rec else c.get("ports", []),
                      "hasData": c["id"] in with_data, "logo": LOGOS.get(c["id"]),
                      "logoLight": c.get("logoBg") == "light", "kind": "app", "extras": bool(extras_of(c)),
                      "version": split_image(rec["image"])[2] if rec else None, "defaultVersion": split_image(c["image"])[2],
                      "login": login_of(c, rec) if rec or (c.get("login") or {}).get("default") is not None
                      else ({"user": c["login"].get("user"), "later": True, "custom": bool(c["login"].get("custom")),
                             "userEditable": bool(c["login"].get("userEnv") or c["login"].get("userInFiles"))} if c.get("login") else None)})
    return {"apps": out + store_tools(), "docker": docker_ok(), "dataDir": CFG.store["dataDir"]}


# ---------------------------------------------------------------- tools ----
# Arch keeps Perl tools such as exiftool in vendor_perl (its login shells add it to PATH)
TOOL_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/bin/vendor_perl:/usr/bin/site_perl"
PKG_MANAGER = {"debian": "apt", "arch": "pacman", "fedora": "dnf", "rhel": "dnf", "suse": "zypper"}
_tool_versions = {}


def os_release():
    try:
        info = dict(line.split("=", 1) for line in Path("/etc/os-release").read_text().splitlines() if "=" in line)
    except OSError:
        return {}
    return {k.strip(): v.strip().strip("\"'") for k, v in info.items()}


def os_family():
    """Same rules as install.sh and the helper."""
    info = os_release()
    ids = f" {info.get('ID', '')} {info.get('ID_LIKE', '')} "

    def has(*names):
        return any(f" {n} " in ids for n in names)
    if has("arch", "manjaro", "endeavouros", "garuda", "cachyos"):
        return "arch"
    if has("debian", "ubuntu", "raspbian", "linuxmint", "pop", "elementary", "zorin", "kali"):
        return "debian"
    if has("fedora"):
        return "fedora" if info.get("ID") in ("fedora", "nobara", "ultramarine") else "rhel"
    if has("rhel", "centos", "rocky", "almalinux", "ol"):
        return "rhel"
    if has("suse", "opensuse", "sles", "opensuse-tumbleweed", "opensuse-leap"):
        return "suse"
    return "unknown"


FAMILY = os_family()
OS_ID = os_release().get("ID", "")


def tool_version(path, args):
    """First line of `tool --version`, cached until the file changes."""
    try:
        key = (path, os.stat(path).st_mtime)
    except OSError:
        return None
    if key not in _tool_versions:
        code, out, err = run([path, *args], timeout=15)
        # the first line with a number in it, without URLs, copyright notes or extra spaces
        line = next((ln for ln in (out or err).splitlines() if re.search(r"\d", ln)), "")
        line = re.sub(r"\(?https?://\S+\)?|\s+Copyright.*$|\(c\).*$", "", line)
        line = re.sub(r"^\s*[\w-]+:\s+", "", line) if re.match(r"^\s*(version|sox)\s*:", line, re.I) else line
        line = re.sub(r"\s+", " ", line).strip(" ,;")
        if re.fullmatch(r"v?[\d.]+[\w.+-]*", line):
            line = f"Version {line.lstrip('v')}"
        _tool_versions[key] = line[:90] or None
    return _tool_versions[key]


def store_tools():
    try:
        mine = json.loads((CONFIG_FILE.parent / "tools.json").read_text())
    except (OSError, ValueError):
        mine = {}
    out = []
    for t in TOOLS.values():
        found = next((shutil.which(b, path=TOOL_PATH) for b in t["bins"] if shutil.which(b, path=TOOL_PATH)), None)
        if t.get("binary"):
            arch = os.uname().machine
            available = arch in t["binary"]["assets"]
            via = f"Official release, saved as {t['binary']['dest']}" if available else f"No build for {arch}"
        else:
            pk = (t.get("packages") or {}).get(OS_ID) or (t.get("packages") or {}).get(FAMILY) or []
            available = bool(pk) and FAMILY in PKG_MANAGER
            via = f"{PKG_MANAGER[FAMILY]} package {' or '.join(pk)}" if available else "Not packaged for this Linux"
        notes = " ".join(x for x in (t.get("note"), (t.get("notes") or {}).get(FAMILY)) if x)
        out.append({"id": t["id"], "name": t["name"], "category": TOOLS_CATEGORY, "description": t["description"],
                    "website": t["website"], "icon": t.get("icon", "terminal"), "kind": "tool", "installed": bool(found),
                    "managed": t["id"] in mine, "available": available, "via": via, "usage": t.get("usage"),
                    "notes": notes or None, "path": found, "version": tool_version(found, t.get("version") or ["--version"]) if found else None,
                    "logo": LOGOS.get(t["id"]), "logoLight": t.get("logoBg") == "light", "ports": [], "web": None, "hasData": False})
    return out


_pkg_lock = threading.Lock()  # one package manager run at a time (apt, pacman… lock themselves)


def tool_job(job, t, action):
    job_log(job, {"install": "Installing", "update": "Updating", "remove": "Removing"}[action] + f" {t['name']}")
    cmd = [*([] if os.environ.get("HOMELAB_DEV_NO_SUDO") else ["sudo", "-n"]), HELPER, "tool", action, t["id"]]
    if not _pkg_lock.acquire(blocking=False):
        job_log(job, "Waiting for another install to finish…")
        _pkg_lock.acquire()
    try:
        code = run_streaming(job, cmd, timeout=3600)
    finally:
        _pkg_lock.release()
    _tool_versions.clear()
    if code:
        raise RuntimeError("see the messages above" if code != 124 else "it took too long")


@app.post("/api/store/{app_id}/{action}")
async def api_store_action(app_id: str, action: str, request: Request):
    need_header(request)
    if app_id in TOOLS:
        if action not in ("install", "update", "remove"):
            raise HTTPException(404, "unknown action")
        return {"job": start_job(app_id, action, tool_job, TOOLS[app_id], action)["id"]}
    c = CATALOG.get(app_id)
    if not c or action not in ("install", "update", "remove", "extras") or (action == "extras" and not extras_of(c)):
        raise HTTPException(404, "unknown app or action")
    if not docker_ok():
        raise HTTPException(400, "Docker isn't running. Install it with: sudo homelab install-docker")
    body = {}
    try:
        body = await request.json()
    except Exception:
        pass
    installed = (STATE / "store" / f"{app_id}.json").exists()
    if action == "install":
        if installed:
            raise HTTPException(400, "already installed")
        inputs = {k: str(v) for k, v in (body.get("inputs") or {}).items() if isinstance(k, str)}
        for i in c.get("inputs") or []:
            if i.get("required") and not inputs.get(i["env"]):
                raise HTTPException(400, f"{i['label']}: required")
        job = start_job(app_id, "install", install_job, c, inputs, image_for(c, body.get("version")), chosen_login(c, body),
                        chosen_extras(c, body.get("extras")))
    elif action == "extras":
        if not installed:
            raise HTTPException(400, "not installed")
        sel = chosen_extras(c, body.get("extras") or {})
        job = start_job(app_id, "extras", extras_job, c, sel)
    elif action == "update":
        if not installed:
            raise HTTPException(400, "not installed")
        job = start_job(app_id, "update", update_job, c, image_for(c, body.get("version")) if body.get("version") else None)
    else:
        job = start_job(app_id, "remove", remove_job, c, bool(body.get("deleteData")))
    return {"job": job["id"]}


@app.get("/api/jobs")
def api_jobs():
    with _job_lock:
        return sorted(({**j, "log": j["log"][-60:]} for j in JOBS.values()), key=lambda j: -j["started"])


# ------------------------------------------------------------- services ----
PROTECTED = re.compile(r"^(systemd-|dbus|getty@|serial-getty@|user@|user-runtime-dir@|emergency|rescue|polkit|init\.scope)")


@app.get("/api/services")
def api_services():
    code, out, _ = run(["systemctl", "list-units", "--type=service", "--all", "--no-legend", "--no-pager", "--plain"], timeout=20)
    units = {}
    for line in out.splitlines():
        f = line.split(None, 4)
        if len(f) >= 4 and f[0].endswith(".service"):
            units[f[0]] = {"unit": f[0][:-8], "load": f[1], "active": f[2], "sub": f[3], "description": f[4] if len(f) > 4 else ""}
    code, out, _ = run(["systemctl", "list-unit-files", "--type=service", "--no-legend", "--no-pager"], timeout=20)
    for line in out.splitlines():
        f = line.split()
        if len(f) >= 2 and f[0].endswith(".service") and "@." not in f[0]:
            u = units.setdefault(f[0], {"unit": f[0][:-8], "load": "loaded", "active": "inactive", "sub": "dead", "description": ""})
            u["enabled"] = f[1]
    pinned = {a["target"] for a in CFG.get("apps") or [] if a.get("kind") == "systemd"}
    res = []
    for u in units.values():
        if u["load"] == "not-found" or u.get("enabled") in ("alias",):
            continue
        u.setdefault("enabled", "")
        u["protected"] = bool(PROTECTED.match(u["unit"]))
        u["pinned"] = u["unit"] in pinned
        u["self"] = u["unit"] == "homelab"
        res.append(u)
    return sorted(res, key=lambda u: (u["active"] != "active", u["unit"]))


@app.post("/api/services/{unit}/{action}")
def api_service_action(unit: str, action: str, request: Request):
    need_header(request)
    if not UNIT_RE.match(unit) or action not in ("start", "stop", "restart", "enable", "disable"):
        raise HTTPException(400, "bad request")
    helper("service", action, unit, timeout=120)
    return systemd_status(unit)


@app.post("/api/power/{action}")
async def api_power(action: str, request: Request):
    need_header(request)
    body = await request.json()
    if action not in ("reboot", "poweroff") or body.get("confirm") != action:
        raise HTTPException(400, f"type {action} to confirm")
    if not CFG.power["reboot" if action == "reboot" else "shutdown"]:
        raise HTTPException(403, "turned off in Settings")
    helper("power", action, timeout=30)
    return {"message": "Rebooting now. Home Lab will be back in a minute or two." if action == "reboot" else "Shutting down now."}


TASKS_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")


def tasks():
    return {t["id"]: t for t in CFG.get("tasks") or [] if TASKS_RE.match(str(t.get("id", ""))) and UNIT_RE.match(str(t.get("unit", "")))}


@app.get("/api/tasks")
def api_tasks():
    return [{"id": t["id"], "name": t.get("name") or t["id"], "about": t.get("about", ""), "icon": t.get("icon", "zap"),
             "state": systemd_status(t["unit"])["state"]} for t in tasks().values()]


@app.post("/api/tasks/{task_id}")
def api_task_run(task_id: str, request: Request):
    need_header(request)
    t = tasks().get(task_id)
    if not t:
        raise HTTPException(404, "unknown task")
    helper("task", t["unit"])
    return {"message": f"{t.get('name') or t['id']} started"}


# ----------------------------------------------------------------- logs ----
@app.get("/api/journal")
def api_journal(unit: str = "", priority: int = 6, lines: int = 300, grep: str = ""):
    cmd = ["journalctl", "--no-pager", "-o", "short-iso", "-n", str(max(10, min(lines, 3000))), "-p", str(max(0, min(priority, 7)))]
    if unit:
        if not UNIT_RE.match(unit):
            raise HTTPException(400, "bad unit")
        cmd += ["-u", unit]
    if grep:
        cmd += ["-g", re.escape(grep[:100]), "--case-sensitive=false"]
    code, out, err = run(cmd, timeout=30)
    return {"lines": REDACT.sub(r"\1••••", out or err).splitlines()}


# ------------------------------------------------------------- settings ----
def cert_fingerprint():
    try:
        pem = Path((CFG.get("tls") or {}).get("cert", "")).read_text()
        der = base64.b64decode("".join(l for l in pem.splitlines() if l and not l.startswith("-----")))
        h = hashlib.sha256(der).hexdigest().upper()
        return ":".join(h[i:i + 2] for i in range(0, len(h), 2))
    except Exception:
        return None


@app.get("/api/settings")
def api_settings(request: Request):
    dv = run(["docker", "version", "--format", "{{.Server.Version}}"], timeout=8)
    return {
        "name": CFG.name, "version": VERSION, "user": getattr(request.state, "user", None),
        "session": bool(getattr(request.state, "session", None)),
        "users": sorted((CFG.get("users") or {}).keys()), "fingerprint": cert_fingerprint(), "port": CFG.get("port") or 8443,
        "store": CFG.store, "power": CFG.power, "os": os_name(), "kernel": os.uname().release, "host": os.uname().nodename,
        "python": ".".join(map(str, __import__("sys").version_info[:3])),
        "docker": {"installed": HAS_DOCKER, "running": dv[0] == 0, "version": dv[1].strip() if dv[0] == 0 else None},
        "tasks": list(tasks().values()), "apps": CFG.get("apps") or [],
    }


@app.post("/api/settings/password")
async def api_set_password(request: Request):
    need_header(request)
    body = await request.json()
    user = str(body.get("user") or "").strip()
    pw = str(body.get("password") or "")
    if not re.fullmatch(r"[A-Za-z0-9._@-]{1,32}", user):
        raise HTTPException(400, "Usernames: 1–32 letters, digits, . _ @ or -")
    if len(pw) < 8:
        raise HTTPException(400, "Use at least 8 characters.")
    stored = hash_password(pw)
    helper("user", "set", user, input=stored + "\n")
    _good.clear()
    end_sessions(user=user)
    r = JSONResponse({"ok": True})
    if user == getattr(request.state, "user", None) and getattr(request.state, "session", None):
        set_session_cookie(r, new_session(user, True, stored), True)
    return r


@app.post("/api/settings/remove-user")
async def api_remove_user(request: Request):
    need_header(request)
    body = await request.json()
    user = str(body.get("user") or "")
    if user == getattr(request.state, "user", None):
        raise HTTPException(400, "You can't remove the login you're using.")
    helper("user", "remove", user)
    _good.clear()
    end_sessions(user=user)
    return {"ok": True}


SETTINGS = {"name", "store.dataDir", "store.tz", "store.puid", "store.pgid", "power.reboot", "power.shutdown"}


@app.post("/api/settings/set")
async def api_settings_set(request: Request):
    need_header(request)
    body = await request.json()
    key, value = body.get("key"), body.get("value")
    if key not in SETTINGS:
        raise HTTPException(400, "unknown setting")
    helper("setting", key, json.dumps(value))
    return {"ok": True}


@app.post("/api/settings/pin")
async def api_settings_pin(request: Request):
    """Show (or stop showing) a system service in Apps."""
    need_header(request)
    body = await request.json()
    unit = str(body.get("unit") or "")
    if not UNIT_RE.match(unit):
        raise HTTPException(400, "bad unit")
    helper("pin", "on" if body.get("pinned") else "off", unit)
    return {"ok": True}


# ------------------------------------------------------------- features ----
@app.get("/api/features")
def api_features():
    return {"name": CFG.name, "version": VERSION, "docker": docker_ok(), "dockerInstalled": shutil.which("docker") is not None, "power": CFG.power,
            "tasks": [{"id": t["id"], "name": t.get("name") or t["id"]} for t in tasks().values()]}


# -------------------------------------------------------------- history ----
HISTORY = collections.deque(maxlen=1440)
_bucket = []


def load_history():
    try:
        HISTORY.extend(json.loads((STATE / "history.json").read_text()))
    except (OSError, ValueError):
        pass


def save_history():
    try:
        tmp = STATE / "history.json.tmp"
        tmp.write_text(json.dumps(list(HISTORY)))
        tmp.replace(STATE / "history.json")
    except OSError:
        pass


def record_sample():
    m = meminfo()
    net = {k: v for k, v in sampler.net_rate.items() if counted_iface(k)}
    _bucket.append({"cpu": sampler.cpu_pct, "mem": 100 * m["used"] / m["total"], "temp": temperature(),
                    "rx": sum(v["rx"] for v in net.values()), "tx": sum(v["tx"] for v in net.values())})


def close_minute():
    if not _bucket:
        return

    def avg(k):
        xs = [b[k] for b in _bucket if b[k] is not None]
        return round(sum(xs) / len(xs), 1) if xs else None

    HISTORY.append({"t": int(time.time()), **{k: avg(k) for k in ("cpu", "mem", "temp", "rx", "tx")}})
    _bucket.clear()


@app.get("/api/history")
def api_history(hours: float = 24):
    since = time.time() - max(0.25, min(hours, 24)) * 3600
    return [p for p in HISTORY if p["t"] >= since]


_bg = None


# --------------------------------------------------------- app windows ----
# Apps open in a window inside Home Lab. A page on another https address (or a path on this one) loads directly;
# an app with a plain http:// address goes through the relay: an https port 8444-8499 in front of it (relay.py).
RELAY_PORTS = range(8444, 8500)
RELAY_FILE = STATE / "relay.json"


def relay_auth(cookie, authorization, ip, agent):
    now = time.time()
    _fails[ip] = [t for t in _fails[ip] if now - t < 600]
    if len(_fails[ip]) >= 10:
        return "bad"
    token = ""
    for part in cookie.split(";"):
        k, _, v = part.strip().partition("=")
        if k == SESSION_COOKIE:
            token = v
    if token and len(token) <= 100:
        rec = _sessions.get(hashlib.sha256(token.encode()).hexdigest())
        if rec and rec["exp"] > now and rec.get("fp") and rec["fp"] == login_fp(rec["u"]):
            return "ok"
    user = login_user(authorization or "")
    if user:
        return "ok"
    if user is False:
        _fails[ip].append(now)
        return "bad"
    return "none"


RELAY = relay_mod.Relay(relay_auth, SESSION_COOKIE, None)
# store apps listen on the Docker host: this machine, unless DOCKER_HOST points at another one
_dh = re.match(r"^tcp://\[?([^\]/]+?)\]?:\d+", os.environ.get("DOCKER_HOST", ""))
APPS_HOST = _dh.group(1) if _dh else "127.0.0.1"


def relay_target(a):
    """(host, port, path) of an app's plain-http web page, or None if it doesn't need the relay."""
    if a.get("store"):
        rec = store_record(a["id"]) or {}
        c = CATALOG.get(a["id"], {})
        if not rec.get("webHost") or c.get("scheme", "http") != "http":
            return None
        return APPS_HOST, int(rec["webHost"]), c.get("path", "/")
    url = a.get("url") or ""
    m = re.match(r"^http://(\{host\}|localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?(/.*)?$", url)
    if not m:
        return None
    return "127.0.0.1", int(m.group(2) or 80), m.group(3) or "/"


def relay_plan():
    """{app id: (relay port, host, port, path)}; a port once given to an app stays its own."""
    try:
        saved = json.loads(RELAY_FILE.read_text())
    except (OSError, ValueError):
        saved = {}
    want = {}
    for a in all_apps():
        t = relay_target(a)
        if t:
            want[a["id"]] = t
    own = int(CFG.get("port", 8443))
    ports, used = {}, set()
    for app_id in want:  # first, apps keep the port they had
        p = saved.get(app_id)
        if p in RELAY_PORTS and p != own and p not in used and p not in _relay_busy:
            ports[app_id] = p
            used.add(p)
    for app_id in want:  # then new apps get the lowest free one
        if app_id not in ports:
            p = next((x for x in RELAY_PORTS if x != own and x not in used and x not in _relay_busy), None)
            if p is not None:
                ports[app_id] = p
                used.add(p)
    plan = {i: (ports[i], *want[i]) for i in want if i in ports}
    new = {i: v[0] for i, v in plan.items()}
    if new != {i: saved.get(i) for i in new} or set(saved) - set(new):
        tmp = RELAY_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(new))
        tmp.replace(RELAY_FILE)
    return plan


_relay_plan = {}
_relay_errors = {}
_relay_busy = set()  # ports something else on the server already uses: skipped from then on


async def relay_sync():
    global _relay_plan, _relay_errors
    tls = CFG.get("tls") or {}
    if not RELAY.ssl:
        # app windows show the browser the certificate of the address it uses for Home Lab
        # (a reverse proxy's, set with `homelab windows-cert`), else Home Lab's own
        cert, key = tls.get("windowsCert") or tls.get("cert"), tls.get("windowsKey") or tls.get("key")
        if not cert or not key:
            return
        RELAY.configure(cert, key, CFG.get("listen", "0.0.0.0"))
    plan = await asyncio.to_thread(relay_plan)
    _relay_errors = await RELAY.sync({p: (h, port) for p, h, port, _ in plan.values()})
    _relay_busy.update(_relay_errors)
    _relay_plan = plan


def app_frame(a):
    """Where the window loads the app: {"url", "relay"}; {host} is filled in by the page."""
    p = _relay_plan.get(a["id"])
    if p and p[0] not in _relay_errors:
        return {"url": f"https://{{host}}:{p[0]}{p[3]}", "relay": True, "check": f"https://{{host}}:{p[0]}{relay_mod.PING}"}
    url = a.get("url") or ""
    if url.startswith("/") or url.startswith("https://"):
        return {"url": url, "relay": False}
    return None


async def start_background():
    global _bg
    STATE.mkdir(parents=True, exist_ok=True)
    load_history()
    load_sessions()
    sampler.sample()
    traffic.add(sampler.net_raw)

    async def loop():
        n = 0
        while True:
            await asyncio.sleep(2)
            if n % 3 == 0:
                try:
                    await relay_sync()
                except Exception as e:  # windows fall back to new tabs; the dashboard keeps going
                    print("relay:", e)
            try:
                sampler.sample()
                traffic.add(sampler.net_raw)
                record_sample()
                if n % 5 == 0:
                    await asyncio.to_thread(refresh_docker_mem)
                if n % 30 == 29:
                    close_minute()
                    await asyncio.to_thread(traffic.save)
                if n % 150 == 149:
                    await asyncio.to_thread(save_history)
            except Exception as e:  # keep sampling whatever happens
                print("sampler:", e)
            n += 1

    _bg = asyncio.create_task(loop())


def stop_background():
    if _bg:
        _bg.cancel()
    close_minute()
    save_history()
    traffic.save()


app.mount("/static", StaticFiles(directory=HERE / "static"), name="static")


@app.get("/")
def index():
    return FileResponse(HERE / "static" / "index.html", headers={"Cache-Control": "no-cache"})
