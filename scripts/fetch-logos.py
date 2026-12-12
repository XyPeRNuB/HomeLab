#!/usr/bin/env python3
"""Download app logos into server/static/logos/ from the dashboard-icons collection.

    python3 scripts/fetch-logos.py           # fetch logos that are missing
    python3 scripts/fetch-logos.py --all     # fetch them all again

Logos are bundled (not hot-linked) so the page never calls out to the internet and works on a
LAN-only server. The name in dashboard-icons is the app's id, or the catalog's "logo" field when
it differs. SVGs are checked so they can't carry scripts; PNG is used only when there's no SVG.
Media tools (server/tools.json) get a logo only when they name one in "logo". A name like
"simple-icons:ffmpeg:007808" takes it from simple-icons (CC0) in that colour instead.
Sources: https://github.com/homarr-labs/dashboard-icons (Apache-2.0), https://simpleicons.org (CC0);
each logo belongs to its project.
"""
import json
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "server" / "static" / "logos"
SOURCES = ("https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons@main",
           "https://raw.githubusercontent.com/homarr-labs/dashboard-icons/main")
# services `homelab setup` can detect that aren't in the store: id -> dashboard-icons name
EXTRA = {"samba": "samba-server", "nginx": "nginx", "caddy": "caddy", "apache": "apache", "cups": "cups-light",
         "fail2ban": "fail2ban", "cloudflared": "cloudflared", "tailscale": "tailscale-light", "docker": "docker-light"}
SIMPLE_ICONS = "https://cdn.jsdelivr.net/npm/simple-icons@16.40.0/icons"
BAD_SVG = re.compile(r"<script|<foreignObject|\bon[a-z]+\s*=|javascript:|<iframe|<embed|<object|xlink:href\s*=\s*[\"'](?!#)|\bhref\s*=\s*[\"'](?!#)", re.I)
MAX_BYTES = 200_000   # a bundled logo never exceeds this
PNG_SIZE = 128        # px; shown at up to 64 px, so sharp on 2x screens


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "homelab-fetch-logos"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.read()
    except Exception:
        return None


def get_any(path):
    for base in SOURCES:
        data = get(f"{base}/{path}")
        if data:
            return data
    return None


def shrink_png(data):
    """Scale a PNG down to PNG_SIZE (needs Pillow; without it the PNG is kept as is if small enough)."""
    try:
        import io
        from PIL import Image
    except ImportError:
        return data
    im = Image.open(io.BytesIO(data))
    if max(im.size) <= PNG_SIZE:
        return data
    im = im.convert("RGBA")
    im.thumbnail((PNG_SIZE, PNG_SIZE), Image.LANCZOS)
    out = io.BytesIO()
    im.save(out, "PNG", optimize=True)
    return out.getvalue()


def fetch(app_id, name, force):
    if not force and any((OUT / f"{app_id}.{e}").exists() for e in ("svg", "png")):
        return "kept"
    if name.startswith("simple-icons:"):
        _, slug, color = name.split(":")
        if not re.fullmatch(r"[a-z0-9-]+", slug) or not re.fullmatch(r"[0-9A-Fa-f]{6}", color):
            raise SystemExit(f"{app_id}: bad simple-icons spec {name!r}")
        svg = get(f"{SIMPLE_ICONS}/{slug}.svg")
        if svg:
            svg = svg.replace(b"<svg ", f'<svg fill="#{color}" '.encode(), 1)
    else:
        svg = get_any(f"svg/{name}.svg")
    if svg and len(svg) <= MAX_BYTES and b"<svg" in svg[:2000] and not BAD_SVG.search(svg.decode("utf-8", "replace")):
        (OUT / f"{app_id}.png").unlink(missing_ok=True)
        (OUT / f"{app_id}.svg").write_bytes(svg)
        return "svg"
    png = None if name.startswith("simple-icons:") else get_any(f"png/{name}.png")
    if png and png[:8] == b"\x89PNG\r\n\x1a\n":
        png = shrink_png(png)
    if png and len(png) <= MAX_BYTES and png[:8] == b"\x89PNG\r\n\x1a\n":
        (OUT / f"{app_id}.svg").unlink(missing_ok=True)
        (OUT / f"{app_id}.png").write_bytes(png)
        return "png"
    return None


def main():
    force = "--all" in sys.argv
    OUT.mkdir(parents=True, exist_ok=True)
    catalog = json.loads((ROOT / "server" / "catalog.json").read_text())
    wanted = {a["id"]: a.get("logo") or a["id"] for a in catalog["apps"]}
    wanted.update({k: v for k, v in EXTRA.items() if k not in wanted})
    tools = json.loads((ROOT / "server" / "tools.json").read_text())["tools"]
    wanted.update({t["id"]: t["logo"] for t in tools if t.get("logo")})
    missing = []
    for app_id, name in sorted(wanted.items()):
        got = fetch(app_id, name, force)
        print(f"{app_id:20} {name:20} {got or 'NOT FOUND'}")
        if not got:
            missing.append(app_id)
    if missing:
        print("no logo for:", ", ".join(missing), "(they keep the plain icon)")


if __name__ == "__main__":
    main()
