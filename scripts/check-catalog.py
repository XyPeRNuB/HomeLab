#!/usr/bin/env python3
"""Checks server/catalog.json.

  scripts/check-catalog.py            structure only (fast, no network)
  scripts/check-catalog.py --images   also asks the registries: does every image exist for
                                      linux/amd64, and are the ports we publish ones it exposes?
Needs `docker buildx` for --images. Exit code 1 on any error.
"""
import json
import re
import subprocess
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / "server" / "catalog.json"
ICONS = set(re.findall(r'<symbol id="i-([a-z0-9-]+)"', (ROOT / "server" / "static" / "index.html").read_text()))
RESERVED_PORTS = {8443}  # Home Lab itself
FIELDS = {"id", "name", "category", "description", "website", "icon", "image", "web", "ports", "volumes", "data",
          "dataReadOnly", "lsio", "env", "secrets", "inputs", "user", "owner", "network", "dockerSocket", "pid",
          "command", "notes", "scheme", "path", "samePort", "logo", "logoBg", "login", "files", "logSecrets", "hiddenSecrets", "extras", "gpu"}
FILE_FILTERS = {"qbt_pbkdf2"}
LOGOS = ROOT / "server" / "static" / "logos"


GUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
CSS_LINE = re.compile(r"""@import url\((["']?)https://[^"'()\s]+\1\);""")
# a theme's colour variant may set colours, and nothing else: :root { --name: #rrggbb; --name: r, g, b; }
COLOUR_LINE = re.compile(r":root \{( --[a-z0-9-]+: (#[0-9a-f]{3,8}|\d{1,3}, \d{1,3}, \d{1,3});)+ \}")


def check_extras(app):
    """server/extras/<name>.json: themes (CSS imports only), add-ons and plugins from known repositories."""
    where, errors = f"{app['id']} extras", []
    path = ROOT / "server" / "extras" / f"{app['extras']}.json"
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", app["extras"]) or not path.exists():
        return [f"{where}: no file {path.name}"]
    ext = json.loads(path.read_text())
    repos = {r["id"] for r in ext["repositories"]}
    errors += [f"{where}: repository {r['id']} isn't https" for r in ext["repositories"] if not r["url"].startswith("https://")]
    plugins = {p["id"]: p for p in ext["plugins"]}
    groups = {g["id"] for g in ext["groups"]}
    for kind, items in (("theme", ext["themes"]), ("add-on", ext.get("addons") or []), ("plugin", ext["plugins"])):
        ids = Counter(x["id"] for x in items)
        errors += [f"{where}: duplicate {kind} {i}" for i, n in ids.items() if n > 1]
        errors += [f"{where}: bad {kind} id {i}" for i in ids if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", i)]
    for p in ext["plugins"]:
        if p["repo"] not in repos:
            errors.append(f"{where}: {p['id']} uses unknown repository {p['repo']}")
        if not GUID.fullmatch(p["guid"]):
            errors.append(f"{where}: {p['id']} has a bad guid")
        if not p.get("hidden") and p.get("group") not in groups:
            errors.append(f"{where}: {p['id']} has unknown group {p.get('group')}")
        errors += [f"{where}: {p['id']} needs unknown {r}" for r in p.get("requires") or [] if r not in plugins]
    css = [(t["id"], v["css"]) for t in ext["themes"] for v in t["variants"]] + [(a["id"], a["css"]) for a in ext.get("addons") or []]
    for i, text in css:
        if any(line.strip() and not (CSS_LINE.fullmatch(line.strip()) or COLOUR_LINE.fullmatch(line.strip())) for line in text.splitlines()):
            errors.append(f"{where}: {i} CSS must be @import url(https://…) lines, plus colours on :root")
    for t in ext["themes"]:
        if not t["variants"] or not t["preview"].startswith("https://"):
            errors.append(f"{where}: theme {t['id']} needs variants and an https preview")
    rec = ext["recommended"]
    if rec["theme"] and rec["theme"] not in {t["id"] for t in ext["themes"]}:
        errors.append(f"{where}: recommended theme unknown")
    errors += [f"{where}: recommended plugin {x} unknown or hidden" for x in rec["plugins"] if x not in plugins or plugins[x].get("hidden")]
    return errors


def structure(apps):
    errors = []
    ids = Counter(a.get("id") for a in apps)
    errors += [f"duplicate id {i}" for i, n in ids.items() if n > 1]
    host_ports = Counter((p["host"], p["proto"]) for a in apps if a.get("network") != "host" for p in a.get("ports", []))
    errors += [f"host port {p}/{proto} used by two apps" for (p, proto), n in host_ports.items() if n > 1]
    for a in apps:
        where = a.get("id", "?")
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", where):
            errors.append(f"{where}: id must be lowercase letters, digits and dashes")
        unknown = set(a) - FIELDS
        if unknown:
            errors.append(f"{where}: unknown fields {sorted(unknown)}")
        if a.get("extras"):
            errors += check_extras(a)
        if not any((LOGOS / f"{where}.{ext}").exists() for ext in ("svg", "png")):
            errors.append(f"{where}: no logo in server/static/logos (run scripts/fetch-logos.py)")
        if a.get("logoBg") not in (None, "light"):
            errors.append(f"{where}: logoBg can only be \"light\" (for dark logos)")
        known = set(a.get("secrets") or {}) | set(a.get("logSecrets") or {})
        lg = a.get("login")
        if lg is not None:
            if not isinstance(lg, dict) or not (lg.get("password") or lg.get("default") is not None) or set(lg) - {"user", "password", "default", "custom", "userEnv", "userInFiles"}:
                errors.append(f"{where}: login needs a password (a secret's name) or a default, and maybe a user")
            elif lg.get("password") and lg["password"] not in known:
                errors.append(f"{where}: login password {lg['password']!r} isn't in secrets or logSecrets")
        if lg and lg.get("custom") and not lg.get("password"):
            errors.append(f"{where}: login custom needs a generated password to replace")
        if lg and lg.get("userInFiles") and not any("{LOGIN_USER}" in "\n".join(f.get("lines") or []) for f in a.get("files") or []):
            errors.append(f"{where}: login userInFiles, but no file uses {{LOGIN_USER}}")
        for k in a.get("hiddenSecrets") or []:
            if k not in known:
                errors.append(f"{where}: hiddenSecrets names {k!r}, which isn't a secret")
        for k, pattern in (a.get("logSecrets") or {}).items():
            try:
                if re.compile(pattern).groups != 1:
                    errors.append(f"{where}: logSecrets {k}: the pattern needs exactly one (group)")
            except re.error as e:
                errors.append(f"{where}: logSecrets {k}: {e}")
        for f in a.get("files") or []:
            if f.get("volume") not in a.get("volumes", []):
                errors.append(f"{where}: files: {f.get('volume')!r} isn't one of its volumes")
            if not re.fullmatch(r"[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*", f.get("path", "")) or ".." in f.get("path", "").split("/"):
                errors.append(f"{where}: files: bad path {f.get('path')!r}")
            for item in f.get("iniSet") or []:
                if not item.get("keys") or not all(isinstance(k, list) and len(k) == 2 for k in item["keys"]) or "value" not in item:
                    errors.append(f"{where}: files: iniSet needs keys [[section, key], ...] and a value")
            for ph in re.findall(r"\{([^}]*)\}", "\n".join((f.get("lines") or []) + [i.get("value", "") for i in f.get("iniSet") or []])):
                name, _, flt = ph.partition("|")
                if name == "LOGIN_USER" and not flt and (a.get("login") or {}).get("userInFiles"):
                    continue
                if name not in (a.get("secrets") or {}) or (flt and flt not in FILE_FILTERS):
                    errors.append(f"{where}: files: {{{ph}}} isn't a secret (with a known filter)")
        for k in ("name", "category", "description", "website", "image"):
            if not isinstance(a.get(k), str) or not a[k].strip():
                errors.append(f"{where}: {k} is required")
        if a.get("icon") not in ICONS:
            errors.append(f"{where}: icon {a.get('icon')!r} isn't one of the page's icons")
        if not re.fullmatch(r"[a-z0-9./_:@-]+", a.get("image", "")):
            errors.append(f"{where}: odd image name {a.get('image')!r}")
        for p in a.get("ports", []):
            if p.get("proto") not in ("tcp", "udp") or not all(isinstance(p.get(k), int) and 0 < p[k] < 65536 for k in ("container", "host")):
                errors.append(f"{where}: bad port {p}")
            if p.get("host") in RESERVED_PORTS:
                errors.append(f"{where}: host port {p['host']} is used by Home Lab itself")
        web = a.get("web")
        if web is not None and a.get("network") != "host" and web not in [p["container"] for p in a.get("ports", []) if p["proto"] == "tcp"]:
            errors.append(f"{where}: web port {web} isn't published")
        for v in a.get("volumes", []) + ([a["data"]] if a.get("data") else []):
            if not v.startswith("/") or v == "/":
                errors.append(f"{where}: volume {v!r} must be an absolute container path")
        names = [v.strip("/").replace("/", "-") for v in a.get("volumes", [])]
        if len(names) != len(set(names)):
            errors.append(f"{where}: two volumes would share a folder")
        for k, kind in (a.get("secrets") or {}).items():
            if kind not in ("password", "hex64", "base64"):
                errors.append(f"{where}: secret {k} has unknown kind {kind}")
        for i in a.get("inputs") or []:
            if not re.fullmatch(r"[A-Z0-9_]+", i.get("env", "")) or not i.get("label"):
                errors.append(f"{where}: input needs env (A-Z0-9_) and label")
        if a.get("owner") and not re.fullmatch(r"\d+:\d+", a["owner"]):
            errors.append(f"{where}: owner must look like 1000:1000")
        if a.get("network") not in (None, "host"):
            errors.append(f"{where}: network can only be \"host\"")
    return errors


# a registry saying "slow down" (Docker Hub limits anonymous requests, shared CI machines hit it) isn't a broken image
BUSY = ("toomanyrequests", "too many requests", "rate limit", "429", "timeout", "i/o timeout", "connection reset", "503", "502")


def inspect(a):
    """Image config for linux/amd64 straight from the registry (no pull). Retries when the registry is busy."""
    import time
    img = a["image"]
    fmt = '{{json .Image}}'
    for attempt in range(4):
        try:
            r = subprocess.run(["docker", "buildx", "imagetools", "inspect", "--format", fmt, img], capture_output=True, text=True, timeout=180)
        except subprocess.TimeoutExpired:
            r = subprocess.CompletedProcess([], 1, "", "timeout")
        if not r.returncode:
            break
        msg = (r.stderr.strip().splitlines() or ["inspect failed"])[-1]
        if not any(b in msg.lower() for b in BUSY):
            return a, None, msg
        time.sleep(15 * (attempt + 1))
    else:
        return a, None, f"BUSY {msg}"
    data = json.loads(r.stdout or "null")
    if isinstance(data, dict) and "linux/amd64" in data:
        data = data["linux/amd64"]
    elif isinstance(data, dict) and "config" not in data and "architecture" not in data:
        return a, None, "no linux/amd64 image"
    return a, data, None


def images(apps):
    errors, warnings = [], []
    with ThreadPoolExecutor(4) as pool:
        for a, cfg, err in pool.map(inspect, apps):
            if err and err.startswith("BUSY "):
                warnings.append(f"{a['id']}: the registry was busy, not checked this time ({err[5:]})")
                continue
            if err:
                errors.append(f"{a['id']}: {a['image']}: {err}")
                continue
            c = (cfg or {}).get("config") or {}
            exposed = {int(k.split("/")[0]) for k in (c.get("ExposedPorts") or {})}
            published = {p["container"] for p in a.get("ports", [])}
            if a.get("web") and exposed and a["web"] not in exposed:
                warnings.append(f"{a['id']}: web port {a['web']} not in the image's EXPOSE {sorted(exposed)}")
            for p in published - exposed:
                if exposed:
                    warnings.append(f"{a['id']}: publishes {p}, image exposes {sorted(exposed)}")
            declared = {v.rstrip("/") or "/" for v in (c.get("Volumes") or {})}
            ours = set(a.get("volumes", [])) | ({a["data"]} if a.get("data") else set())
            missing = declared - ours
            if missing:
                warnings.append(f"{a['id']}: image declares volumes we don't keep: {sorted(missing)}")
            print(f"  ok  {a['id']:<16} {a['image']}")
    return errors, warnings


TOOL_FIELDS = {"id", "name", "description", "website", "icon", "logo", "logoBg", "bins", "version", "usage",
               "packages", "binary", "note", "notes"}
FAMILIES = {"debian", "arch", "fedora", "rhel", "suse"}
# os-release IDs that may override their family's package names
DISTRO_IDS = {"debian", "ubuntu", "linuxmint", "pop", "arch", "manjaro", "endeavouros", "fedora", "rocky", "almalinux", "rhel",
              "centos", "opensuse-leap", "opensuse-tumbleweed", "sles"}


def check_tools(app_ids):
    """server/tools.json: command-line tools the helper installs with the distro's package manager."""
    errors = []
    tools = json.loads((ROOT / "server" / "tools.json").read_text())["tools"]
    ids = Counter(t.get("id") for t in tools)
    errors += [f"tool {i}: duplicate id" for i, n in ids.items() if n > 1]
    for t in tools:
        where = f"tool {t.get('id', '?')}"
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", t.get("id", "")):
            errors.append(f"{where}: id must be lowercase letters, digits and dashes")
        if t.get("id") in app_ids:
            errors.append(f"{where}: same id as an app in the catalog")
        if set(t) - TOOL_FIELDS:
            errors.append(f"{where}: unknown fields {sorted(set(t) - TOOL_FIELDS)}")
        for k in ("name", "description", "website"):
            if not isinstance(t.get(k), str) or not t[k].strip():
                errors.append(f"{where}: {k} is required")
        if not t.get("bins") or not all(re.fullmatch(r"[A-Za-z0-9._-]+", b) for b in t["bins"]):
            errors.append(f"{where}: bins must list the command(s) it installs")
        if t.get("icon") and t["icon"] not in ICONS:
            errors.append(f"{where}: icon {t['icon']!r} isn't in index.html")
        if t.get("logo") and not any((LOGOS / f"{t['id']}.{ext}").exists() for ext in ("svg", "png")):
            errors.append(f"{where}: logo set but not fetched (run scripts/fetch-logos.py)")
        if t.get("logoBg") not in (None, "light"):
            errors.append(f"{where}: logoBg can only be \"light\"")
        if bool(t.get("packages")) == bool(t.get("binary")):
            errors.append(f"{where}: needs either packages or binary")
        for fam, names in (t.get("packages") or {}).items():
            if fam not in FAMILIES | DISTRO_IDS:
                errors.append(f"{where}: unknown distro family or ID {fam!r}")
            if not names or not all(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.+_-]{0,80}", n) for n in names):
                errors.append(f"{where}: bad package names for {fam}")
        for fam in (t.get("notes") or {}):
            if fam not in FAMILIES:
                errors.append(f"{where}: notes for unknown family {fam!r}")
        b = t.get("binary")
        if b:
            if not re.fullmatch(r"/usr/local/bin/[a-z0-9][a-z0-9._-]{0,40}", b.get("dest", "")):
                errors.append(f"{where}: binary dest must be in /usr/local/bin")
            if not all(str(b.get(k, "")).startswith("https://") for k in ("url", "sums")) or "{asset}" not in b.get("url", ""):
                errors.append(f"{where}: binary needs https url (with {{asset}}) and sums")
            if not b.get("assets"):
                errors.append(f"{where}: binary needs assets per processor")
    return tools, errors


def main():
    apps = json.loads(CATALOG.read_text())["apps"]
    errors = structure(apps)
    tools, tool_errors = check_tools({a["id"] for a in apps})
    errors += tool_errors
    warnings = []
    if "--images" in sys.argv:
        e, warnings = images(apps)
        errors += e
    for w in warnings:
        print("warn ", w)
    for e in errors:
        print("ERROR", e)
    print(f"{len(apps)} apps, {len(tools)} tools, {len(errors)} errors, {len(warnings)} warnings")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
