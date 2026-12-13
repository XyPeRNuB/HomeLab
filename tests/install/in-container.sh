#!/usr/bin/env bash
# Runs inside a fresh distro container (no systemd): install, start, poke the API, uninstall.
set -euo pipefail
fail() { echo "FAIL: $*"; tail -30 /tmp/server.log 2>/dev/null || true; exit 1; }
U=tester P=testpass123
HOMELAB_USER=$U HOMELAB_PASSWORD=$P bash /src/install.sh --no-start --yes > /tmp/install.log 2>&1 || { tail -40 /tmp/install.log; fail "installer"; }
grep -E "✓|==>" /tmp/install.log | sed 's/^/  /' | head -20
[ -x /opt/homelab/venv/bin/python ] || fail "no venv"
# shellcheck disable=SC2024  # the log is root's on purpose
sudo -u homelab -- /opt/homelab/venv/bin/python /opt/homelab/server/serve.py > /tmp/server.log 2>&1 &
SRV=$!
for _ in $(seq 1 60); do curl -sk -o /dev/null https://127.0.0.1:8443/ && break; sleep 0.5; done
api() { curl -sk -u "$U:$P" "https://127.0.0.1:8443$1"; }
setx() { curl -sk -u "$U:$P" -H 'x-homelab: 1' -H 'content-type: application/json' -d "$2" "https://127.0.0.1:8443$1"; }
[ "$(curl -sk -o /dev/null -w '%{http_code}' https://127.0.0.1:8443/api/system)" = 401 ] || fail "no login asked"
# browsers: sign-in page, session cookie, sign out
[ "$(curl -sk -o /dev/null -w '%{http_code}' https://127.0.0.1:8443/)" = 303 ] || fail "no sign-in redirect"
[ "$(curl -sk -o /dev/null -w '%{http_code}' https://127.0.0.1:8443/login)" = 200 ] || fail "sign-in page"
[ "$(curl -sk -o /dev/null -w '%{http_code}' -X POST -H 'x-homelab: 1' -H 'content-type: application/json' -d "{\"user\":\"$U\",\"password\":\"wrong-pass\"}" https://127.0.0.1:8443/api/login)" = 401 ] || fail "wrong sign-in accepted"
curl -sk -c /tmp/hl-jar -o /dev/null -X POST -H 'x-homelab: 1' -H 'content-type: application/json' -d "{\"user\":\"$U\",\"password\":\"$P\",\"remember\":true}" https://127.0.0.1:8443/api/login
[ "$(curl -sk -b /tmp/hl-jar -o /dev/null -w '%{http_code}' https://127.0.0.1:8443/api/system)" = 200 ] || fail "session cookie"
curl -sk -b /tmp/hl-jar -o /dev/null -X POST -H 'x-homelab: 1' https://127.0.0.1:8443/api/logout
[ "$(curl -sk -b /tmp/hl-jar -o /dev/null -w '%{http_code}' https://127.0.0.1:8443/api/system)" = 401 ] || fail "sign out"
api /api/system | python3 -c 'import json,sys; d=json.load(sys.stdin); assert "cpu" in d and d["memory"]["total"] > 0' || fail "/api/system"
api /api/network | python3 -c 'import json,sys; d=json.load(sys.stdin); assert "month" in d and len(d["days"]) == 30' || fail "/api/network"
api /api/store | python3 -c 'import json,sys; d=json.load(sys.stdin); assert len(d["apps"]) >= 60, len(d["apps"])' || fail "/api/store"
page="$(api /)"; [[ "$page" == *"<title>Home Lab</title>"* ]] || fail "page"
js="$(api /static/app.js)"; [[ "$js" == *"const REPO"* ]] || fail "script"
grep -q '"ok":true' <<<"$(setx /api/settings/set '{"key":"name","value":"CI Lab"}')" || fail "helper: set name"
grep -q '"CI Lab"' /etc/homelab/config.json || fail "config not changed by the helper"
grep -q "can't be the data folder" <<<"$(setx /api/settings/set '{"key":"store.dataDir","value":"/etc"}')" || fail "helper accepted /etc"
grep -q '"ok":true' <<<"$(setx /api/settings/password '{"user":"second","password":"anotherpass1"}')" || fail "add login"
grep -q 200 <<<"$(curl -sk -u second:anotherpass1 -o /dev/null -w '%{http_code}' https://127.0.0.1:8443/api/features)" || fail "new login"
grep -q "part of the system" <<<"$(setx /api/services/systemd-journald/stop '{}')" || fail "helper let a system unit be stopped"
grep -q '"name":"CI Lab"' <<<"$(api /api/features)" || fail "config reload"
grep -q "Certificate fingerprint" <<<"$(/usr/local/bin/homelab info)" || fail "homelab info"
python3 -c "import json; c=json.load(open('/etc/homelab/config.json')); assert c['users']['tester'].startswith('scrypt')" || fail "config"
[ "$(stat -c %a /etc/homelab/config.json)" = 640 ] || fail "config permissions"
# media tools: through the API (server -> sudo -> helper -> package manager), then the helper's refusals
api /api/store | python3 -c 'import json,sys; d=json.load(sys.stdin); assert sum(a.get("kind") == "tool" for a in d["apps"]) >= 10' || fail "tools not listed"
job_wait() { # job_wait ID -> prints the final state
  local st
  for _ in $(seq 1 600); do
    st="$(api /api/jobs | python3 -c 'import json,sys; j=[x for x in json.load(sys.stdin) if x["id"]==sys.argv[1]][0]; print(j["state"]); print("\n".join(j["log"][-15:]), file=sys.stderr)' "$1" 2>/tmp/joblog)"
    [ "$st" != running ] && { echo "$st"; return; }
    sleep 1
  done
  echo timeout
}
tool_api() { # tool_api ACTION ID
  local id
  id="$(setx "/api/store/$2/$1" '{}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["job"])')" || fail "tool $1 $2: no job"
  [ "$(job_wait "$id")" = "done" ] || { cat /tmp/joblog; fail "tool $1 $2"; }
}
tool_api install flac
command -v flac >/dev/null || fail "flac not installed"
grep -q '"flac"' /etc/homelab/tools.json || fail "flac not recorded"
api /api/store | python3 -c 'import json,sys; t=[a for a in json.load(sys.stdin)["apps"] if a["id"]=="flac"][0]; assert t["installed"] and t["managed"] and t["version"], t' || fail "flac state"
tool_api remove flac
! command -v flac >/dev/null || fail "flac not removed"
if [ "$(uname -m)" = x86_64 ] || [ "$(uname -m)" = aarch64 ]; then
  tool_api install yt-dlp
  /usr/local/bin/yt-dlp --version >/dev/null || fail "yt-dlp doesn't run"
  tool_api remove yt-dlp
  [ ! -e /usr/local/bin/yt-dlp ] || fail "yt-dlp not removed"
fi
H() { sudo -u homelab sudo -n /opt/homelab/helper "$@"; }
code=0; H tool remove lame >/dev/null 2>&1 || code=$?; [ "$code" = 2 ] || fail "helper removed a tool it didn't install ($code)"
code=0; H tool install ../etc >/dev/null 2>&1 || code=$?; [ "$code" = 2 ] || fail "helper took a bad tool name ($code)"
if [ "${TOOLS:-}" = all ]; then # every tool this distro has: install, run, remove
  fam_tools="$(python3 -c 'import json; print(" ".join(t["id"] for t in json.load(open("/opt/homelab/server/tools.json"))["tools"]))')"
  done_ok=() skipped=() present=()
  for t in $fam_tools; do
    out="$(H tool check "$t" 2>&1)" || { skipped+=("$t"); continue; }
    [[ "$out" == *" -" ]] && { skipped+=("$t"); continue; }
    H tool install "$t" > "/tmp/tool-$t.log" 2>&1 || { tail -20 "/tmp/tool-$t.log"; fail "tool install $t ($out)"; }
    python3 -c 'import json,sys,shutil; t=[x for x in json.load(open("/opt/homelab/server/tools.json"))["tools"] if x["id"]==sys.argv[1]][0]; P="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/usr/bin/vendor_perl:/usr/bin/site_perl"; print(next(b for b in t["bins"] if shutil.which(b, path=P)))' "$t" >/dev/null || fail "tool $t: command missing"
    # a tool that came in as another tool's dependency is "already installed": not Home Lab's to remove
    if python3 -c 'import json,sys; sys.exit(sys.argv[1] not in json.load(open("/etc/homelab/tools.json")))' "$t"; then
      done_ok+=("$t:${out#* }")
    else
      present+=("$t")
    fi
  done
  # newest first: a later tool may need an earlier one (on Arch, SoX needs FFmpeg), and the helper refuses that
  for ((i=${#done_ok[@]}-1; i>=0; i--)); do t="${done_ok[$i]}"; H tool remove "${t%%:*}" > "/tmp/tool-rm.log" 2>&1 || { tail -20 /tmp/tool-rm.log; fail "tool remove ${t%%:*}"; }; done
  python3 -c 'import json; s=json.load(open("/etc/homelab/tools.json")); assert not s, s' || fail "tools left in the record"
  echo "  tools ok: ${done_ok[*]}"
  echo "  not available here: ${skipped[*]:-none}"
  echo "  already there (pulled in by another tool, left alone): ${present[*]:-none}"
fi
kill "$SRV" 2>/dev/null || true
bash /opt/homelab/install.sh --uninstall --purge --yes > /tmp/uninstall.log 2>&1 || { cat /tmp/uninstall.log; fail "uninstall"; }
[ ! -e /opt/homelab ] && [ ! -e /etc/homelab ] && [ ! -e /etc/sudoers.d/homelab ] && ! id homelab 2>/dev/null || fail "uninstall left things behind"
echo "PASS $(. /etc/os-release; echo "$PRETTY_NAME") · Python $(python3 -V 2>&1 | cut -d' ' -f2)"
