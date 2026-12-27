#!/usr/bin/env python3
"""Runs the installer on a real terminal in a throwaway systemd container and types the answers.

drive.py OUT COLS ROWS [scenario]  -> OUT.raw (everything the terminal got) and OUT-<n>.raw (up to a moment)
Scenarios: full (default), nodocker, update, taken (port in use), fail (no internet). Small windows: fewer COLS.
"""
import fcntl
import os
import pty
import re
import select
import struct
import subprocess
import sys
import termios
import time

out, cols, rows = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
scenario = sys.argv[4] if len(sys.argv) > 4 else "full"
SRC = os.path.realpath(os.path.join(os.path.dirname(__file__), "../../.."))
C, IMG = "hl-screen", os.environ.get("IMAGE", "homelab-systemd-test")


def sh(*cmd, check=True):
    return subprocess.run(cmd, check=check, capture_output=True, text=True).stdout


sh("docker", "rm", "-f", C, check=False)
sh("docker", "run", "-d", "--name", C, "--hostname", "atlas", "--privileged", "--cgroupns=private", "--tmpfs", "/run", "--tmpfs", "/run/lock",
   "-v", "/var/lib/docker", IMG)
time.sleep(4)
sh("docker", "exec", C, "mkdir", "-p", "/root/hl")
for f in ("server", "lib", "bin", "packaging", "install.sh"):
    sh("docker", "cp", "-q", f"{SRC}/{f}", f"{C}:/root/hl/")
# Docker's own bind mounts would show up as disks
sh("docker", "exec", C, "bash", "-c", "for f in hostname hosts resolv.conf; do cp /etc/$f /tmp/$f; umount /etc/$f; cp /tmp/$f /etc/$f; done")
if scenario == "taken":
    sh("docker", "exec", "-d", C, "bash", "-c", "command -v python3 >/dev/null || (apt-get update -q; apt-get install -yq python3); python3 -m http.server 8443")
    time.sleep(25)
if scenario == "update":
    sh("docker", "exec", "-e", "HOMELAB_USER=sam", "-e", "HOMELAB_PASSWORD=testpass123", C, "bash", "/root/hl/install.sh", "--yes", "--no-docker")
if scenario == "fail":
    sh("docker", "exec", C, "bash", "-c", "echo '0.0.0.0 pypi.org files.pythonhosted.org' >> /etc/hosts")

args = {"nodocker": ["--no-docker"], "update": ["--update"], "fail": ["--no-docker"], "taken": ["--no-docker"]}.get(scenario, [])
pid, fd = pty.fork()
if pid == 0:
    os.execvp("docker", ["docker", "exec", "-it", "-e", f"TERM={os.environ.get('AS_TERM', 'xterm-256color')}", "-e", "LANG=C.UTF-8", C, "bash", "/root/hl/install.sh", *args])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
answers = [(r"for the App Store\?.*› ", "y\r"), (r"Press Enter to start.*cancel", "\r")]
if scenario == "taken":
    answers += [(r"Port for Home Lab.*› ", "\r"), (r"Pick a different one.*Port for Home Lab.*› ", "8444\r")]
else:
    answers += [(r"Port for Home Lab.*› ", "\r")]
answers += [(r"username for Home Lab.*› ", "sam\r"), (r"Password for sam.*› ", "short\r"), (r"Too short.*Password for sam.*› ", "testpass123\r"),
            (r"Same password again.*› ", "testpass123\r"), (r"media and downloads.*› ", "\r")]
if "nodocker" == scenario or args:
    answers = answers[1:]
if scenario == "update":
    answers = []
if scenario == "fail":
    answers = answers[:1]
buf, seen, snaps, end = b"", 0, 0, time.time() + 420
clean = lambda b: re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", b.decode("utf-8", "replace"))
mid = {b"Setting up its own Python"}
while time.time() < end:
    r, _, _ = select.select([fd], [], [], 0.5)
    if r:
        try:
            d = os.read(fd, 65536)
        except OSError:
            break
        if not d:
            break
        buf += d
    for m in list(mid):
        i = buf.rfind(m)
        if i > 0 and len(buf) - i > 700:
            mid.discard(m)
            open(f"{out}-mid.raw", "wb").write(buf[:buf.rfind(b"\r\x1b[2K")])  # up to a whole frame
    if answers and re.search(answers[0][0], clean(buf[seen:]), re.S):
        time.sleep(0.4)
        if "Press Enter" in answers[0][0]:
            open(f"{out}-start.raw", "wb").write(buf)
        seen = len(buf)
        os.write(fd, answers.pop(0)[1].encode())
_, st = os.waitpid(pid, 0)
open(f"{out}.raw", "wb").write(buf)
code = os.waitstatus_to_exitcode(st)
print(f"{scenario}: exit {code}, unanswered {len(answers)}, dashboard",
      sh("docker", "exec", C, "bash", "-c", "for p in 8443 8444; do curl -sk -o /dev/null -w \"$p:%{http_code} \" https://127.0.0.1:$p/login; done", check=False))
if not os.environ.get("KEEP"):
    sh("docker", "rm", "-fv", C, check=False)
sys.exit(0 if (code == 0) != (scenario == "fail") and not answers else 1)
