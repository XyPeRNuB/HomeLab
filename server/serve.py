"""Starts Home Lab with the address, port and HTTPS files from /etc/homelab/config.json."""
import json
import os
import sys
from pathlib import Path

import uvicorn

HERE = Path(__file__).resolve().parent
cfg = json.loads(Path(os.environ.get("HOMELAB_CONFIG", "/etc/homelab/config.json")).read_text())
tls = cfg.get("tls") or {}
if not tls.get("cert") or not tls.get("key"):
    sys.exit("No HTTPS certificate configured: run `sudo homelab setup`")
uvicorn.run("main:app", app_dir=str(HERE), host=cfg.get("listen", "0.0.0.0"), port=int(cfg.get("port", 8443)),
            ssl_certfile=tls["cert"], ssl_keyfile=tls["key"], access_log=False, proxy_headers=False,
            server_header=False, log_level="info")
