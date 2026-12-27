#!/usr/bin/env bash
# Runs inside the e2e container (see store-e2e.sh).
# shellcheck disable=SC2010,SC2337  # the listed folders are plugin names from our own catalog, and short enough for a pipe
set -euo pipefail
B=https://127.0.0.1:8443
fail() {
  echo "FAIL: $*"
  # the last job's messages say what went wrong
  curl -sk -u t:testpass123 "$B/api/jobs" | python3 -c 'import json,sys; j=json.load(sys.stdin); print("\n".join(["--- last job: %s %s" % (j[0]["app"], j[0]["action"])] + j[0]["log"][-25:]) if j else "")' 2>/dev/null || true
  tail -20 /tmp/s.log; exit 1
}
api() { curl -sk -u t:testpass123 "$B$1"; }
post() { curl -sk -u t:testpass123 -H 'x-homelab: 1' -H 'content-type: application/json' -d "${2:-{\}}" "$B$1"; }
for _ in $(seq 1 60); do curl -sk -o /dev/null $B/ && break; sleep 0.5; done
for _ in $(seq 1 60); do docker info >/dev/null 2>&1 && break; sleep 1; done
api /api/store | python3 -c 'import json,sys; assert json.load(sys.stdin)["docker"] is True' || fail "store says Docker isn't running"
wait_job() { # wait_job APP -> prints final state
  for _ in $(seq 1 300); do
    st=$(api /api/jobs | python3 -c "import json,sys; j=[x for x in json.load(sys.stdin) if x['app']=='$1']; print(j[0]['state'] if j else 'none')")
    [ "$st" = running ] || { echo "$st"; return; }
    sleep 2
  done; echo timeout
}
for app in it-tools librespeed privatebin; do
  echo "--- $app: install"
  grep -q '"job"' <<<"$(post /api/store/$app/install)" || fail "$app install refused"
  st=$(wait_job $app); [ "$st" = "done" ] || { api /api/jobs | python3 -c "import json,sys; [print('\n'.join(j['log'])) for j in json.load(sys.stdin) if j['app']=='$app']"; fail "$app install: $st"; }
  port=$(python3 -c "import json; r=json.load(open('/var/lib/homelab/store/$app.json')); print(r['webHost'])")
  code=000
  for _ in $(seq 1 60); do code=$(curl -s -o /dev/null -w '%{http_code}' "http://hl-e2e-dind:$port/" || true); [ "$code" = 200 ] && break; sleep 2; done
  [ "$code" = 200 ] || fail "$app web page on port $port answered $code"
  echo "    web page on port $port: 200"
  api /api/apps | python3 -c "import json,sys; a=[x for x in json.load(sys.stdin) if x['id']=='$app']; assert a and a[0]['state']=='active' and a[0]['store'], a" || fail "$app not running in Apps"
  api /api/apps/$app/detail | python3 -c "import json,sys; d=json.load(sys.stdin); assert d['info']['image']" || fail "$app detail"
done
echo "--- folders and owners"
stat -c '%U:%G %n' /var/lib/homelab/apps/librespeed/config /var/lib/homelab/apps/privatebin/srv-data
[ "$(stat -c %u:%g /var/lib/homelab/apps/privatebin/srv-data)" = 65534:82 ] || fail "privatebin folder owner"
echo "--- port taken: a second app wanting the same port moves up"
python3 - <<'PY'
import socket, json
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("0.0.0.0", 8089)); s.listen()
open("/tmp/hold", "w").write("x")
import subprocess, time
subprocess.run(["curl", "-sk", "-u", "t:testpass123", "-H", "x-homelab: 1", "-H", "content-type: application/json", "-d", "{}", "https://127.0.0.1:8443/api/store/excalidraw/install"], check=True, capture_output=True)
for _ in range(200):
    try:
        r = json.load(open("/var/lib/homelab/store/excalidraw.json")); break
    except Exception: time.sleep(2)
print("    excalidraw wanted 8089 (held), got", r["webHost"])
assert r["webHost"] != 8089
PY
echo "--- update"
grep -q '"job"' <<<"$(post /api/store/it-tools/update)" || fail "update refused"
st=$(wait_job it-tools); [ "$st" = "done" ] || fail "update: $st"
echo "--- stop / start from Apps"
state_of() { api /api/apps | python3 -c "import json,sys; print([a['state'] for a in json.load(sys.stdin) if a['id']=='$1'][0])"; }
post /api/apps/librespeed/stop >/dev/null; [ "$(state_of librespeed)" = inactive ] || fail "stop"
post /api/apps/librespeed/start >/dev/null; [ "$(state_of librespeed)" = active ] || fail "start"
echo "--- remove (keep settings), then remove with data"
grep -q '"job"' <<<"$(post /api/store/librespeed/remove '{}')"; st=$(wait_job librespeed); [ "$st" = "done" ] || fail "remove: $st"
[ -d /var/lib/homelab/apps/librespeed ] || fail "settings should be kept"
grep -q '"job"' <<<"$(post /api/store/privatebin/remove '{"deleteData":true}')"; st=$(wait_job privatebin); [ "$st" = "done" ] || fail "remove+data: $st"
[ ! -e /var/lib/homelab/apps/privatebin ] || fail "data should be gone"
grep -q homelab-privatebin <<<"$(docker ps -a --format '{{.Names}}')" && fail "container left behind"
echo "--- required inputs are enforced"
grep -q "required" <<<"$(post /api/store/duckdns/install '{"inputs":{}}')" || fail "duckdns without token"
echo "--- versions: one entry per release, from the image's registry"
for app in qbittorrent jellyfin filebrowser memos; do
  api "/api/store/$app/versions" | python3 -c 'import json,sys; d=json.load(sys.stdin); v=d["versions"]; assert len(v) >= 3 and not d.get("error"), d; print("    %s: %s" % (sys.argv[1], ", ".join(x["label"] for x in v[:5])))' "$app" || fail "$app versions"
done
grep -q "valid version" <<<"$(post /api/store/qbittorrent/install '{"version":"x;rm -rf /"}')" || fail "a bad version was accepted"
qb() { python3 -c 'import json,sys; a=[x for x in json.load(sys.stdin)["apps"] if x["id"]=="qbittorrent"][0]; print(eval(sys.argv[1]))' "$1" <<<"$(api /api/store)"; }
qlogin() { # qlogin PORT PASSWORD [USER] -> "Ok." when the login works (qBittorrent 4: 200 "Ok.", 5: 204 + session cookie)
  local r=""
  for _ in $(seq 1 60); do
    r=$(curl -s -c /tmp/qc -w ' %{http_code}' --data-urlencode "username=${3:-admin}" --data-urlencode "password=$2" "http://hl-e2e-dind:$1/api/v2/auth/login" || true)
    if [ "$r" = "Ok. 200" ] || { [ "$r" = " 204" ] && grep -q QBT_SID /tmp/qc; }; then echo "Ok."; return; fi
    case "$r" in *" 000") sleep 2 ;; *) break ;; esac  # 000 = not up yet; anything else is the answer
  done
  echo "no:$r"
}
echo "--- qBittorrent: an older version, the login shown in Home Lab works, downloads in the data folder"
old=$(api /api/store/qbittorrent/versions | python3 -c 'import json,sys; print(json.load(sys.stdin)["versions"][1]["tag"])')
grep -q '"job"' <<<"$(post /api/store/qbittorrent/install "{\"version\":\"$old\"}")" || fail "qbittorrent install"
st=$(wait_job qbittorrent); [ "$st" = "done" ] || fail "qbittorrent install: $st"
[ "$(qb 'a["version"]')" = "$old" ] || fail "qbittorrent isn't on $old"
pw=$(qb 'a["login"]["password"]'); port=$(python3 -c "import json; print(json.load(open('/var/lib/homelab/store/qbittorrent.json'))['webHost'])")
[ "$(qb 'a["login"]["user"]')" = admin ] && [ ${#pw} -ge 16 ] || fail "qbittorrent login not shown"
[ "$(qlogin "$port" "$pw")" = "Ok." ] || fail "qbittorrent login with the shown password"
echo "    logged in as admin on $(curl -s -b /tmp/qc "http://hl-e2e-dind:$port/api/v2/app/version") ($old)"
[[ "$(curl -s -b /tmp/qc "http://hl-e2e-dind:$port/api/v2/app/defaultSavePath")" == /data/downloads* ]] || fail "qbittorrent save path"
[ "$(qlogin "$port" wrong-password)" != "Ok." ] || fail "qbittorrent took a wrong password"
api /api/apps/qbittorrent/detail | python3 -c 'import json,sys; i=json.load(sys.stdin)["info"]; assert i["login"]["password"] and "QBT_WEBUI_PASSWORD" not in i["secrets"], i' || fail "app page login"
echo "--- switch qBittorrent to the newest version: settings and login stay"
grep -q '"job"' <<<"$(post /api/store/qbittorrent/update '{"version":"latest"}')" || fail "switch version"
st=$(wait_job qbittorrent); [ "$st" = "done" ] || fail "switch version: $st"
[ "$(qb 'a["version"]')" = latest ] || fail "qbittorrent didn't switch"
[ "$(qlogin "$port" "$pw")" = "Ok." ] || fail "login after switching"
echo "    now $(curl -s -b /tmp/qc "http://hl-e2e-dind:$port/api/v2/app/version")"
echo "--- remove (keep settings) and install again: Home Lab says the old login still applies"
grep -q '"job"' <<<"$(post /api/store/qbittorrent/remove '{}')"; st=$(wait_job qbittorrent); [ "$st" = "done" ] || fail "remove qbittorrent"
grep -q '"job"' <<<"$(post /api/store/qbittorrent/install '{}')"; st=$(wait_job qbittorrent); [ "$st" = "done" ] || fail "reinstall qbittorrent"
[ "$(qb 'a["login"].get("kept")')" = True ] || fail "kept login not flagged"
[ "$(qlogin "$port" "$pw")" = "Ok." ] || fail "old login after reinstall"
echo "--- File Browser: the password it prints once is read from its log and works"
grep -q '"job"' <<<"$(post /api/store/filebrowser/install '{}')"; st=$(wait_job filebrowser); [ "$st" = "done" ] || fail "filebrowser install: $st"
fpw=$(python3 -c 'import json,sys; a=[x for x in json.load(sys.stdin)["apps"] if x["id"]=="filebrowser"][0]; print(a["login"]["password"])' <<<"$(api /api/store)") || fail "filebrowser password not read"
fport=$(python3 -c "import json; print(json.load(open('/var/lib/homelab/store/filebrowser.json'))['webHost'])")
tok=$(curl -s -X POST -H 'content-type: application/json' -d "{\"username\":\"admin\",\"password\":\"$fpw\"}" "http://hl-e2e-dind:$fport/api/login")
[[ "$tok" == ey* ]] || fail "filebrowser login with the shown password: $tok"
echo "    logged in to File Browser as admin"
echo "--- kept settings with no password (made by qBittorrent itself): reinstalling sets a working login"
CONF=/var/lib/homelab/apps/qbittorrent/config/qBittorrent/qBittorrent.conf
grep -q '"job"' <<<"$(post /api/store/qbittorrent/remove '{}')"; st=$(wait_job qbittorrent); [ "$st" = "done" ] || fail "remove qbittorrent"
sed -i '/Password_PBKDF2/d; /Username=/d' "$CONF"
grep -q '"job"' <<<"$(post /api/store/qbittorrent/install '{}')"; st=$(wait_job qbittorrent); [ "$st" = "done" ] || fail "reinstall over a passwordless config"
[ "$(qb 'a["login"].get("kept")')" != True ] || fail "login wrongly shown as kept"
pw=$(qb 'a["login"]["password"]'); port=$(python3 -c "import json; print(json.load(open('/var/lib/homelab/store/qbittorrent.json'))['webHost'])")
[ "$(qlogin "$port" "$pw")" = "Ok." ] || fail "login written into the kept config doesn't work"
grep -q "temporary password" <<<"$(docker logs homelab-qbittorrent 2>&1)" && fail "qBittorrent still made a temporary password"
echo "    the generated login works; no temporary password"
echo "--- kept settings with a password, and a login chosen at install: the chosen one wins"
grep -q '"job"' <<<"$(post /api/store/qbittorrent/remove '{}')"; st=$(wait_job qbittorrent); [ "$st" = "done" ] || fail "remove qbittorrent"
grep -q '"job"' <<<"$(post /api/store/qbittorrent/install '{"login":{"user":"boss2","password":"Another pass 456"}}')"; st=$(wait_job qbittorrent); [ "$st" = "done" ] || fail "reinstall with a chosen login"
[ "$(qlogin "$port" "Another pass 456" boss2)" = "Ok." ] || fail "chosen login over kept settings"
[ "$(qlogin "$port" "$pw" admin)" != "Ok." ] || fail "the old login still works"
grep -q "Kept your earlier settings and set the login" <<<"$(api /api/jobs)" || fail "job log doesn't say the login was set"
echo "    logged in as boss2; the old login is gone; settings kept"
echo "--- your own login: a chosen username and a password with spaces and symbols"
grep -q '"job"' <<<"$(post /api/store/qbittorrent/remove '{"deleteData":true}')"; st=$(wait_job qbittorrent); [ "$st" = "done" ] || fail "remove qbittorrent with data"
grep -q "8 to 128" <<<"$(post /api/store/qbittorrent/install '{"login":{"password":"short"}}')" || fail "a short password was accepted"
grep -q "Username" <<<"$(post /api/store/qbittorrent/install '{"login":{"user":"bad user"}}')" || fail "a bad username was accepted"
grep -q '"job"' <<<"$(post /api/store/qbittorrent/install '{"login":{"user":"boss","password":"My own pass 123!"}}')" || fail "install with own login"
st=$(wait_job qbittorrent); [ "$st" = "done" ] || fail "install with own login: $st"
[ "$(qb 'a["login"]["user"]')" = boss ] && [ "$(qb 'a["login"]["password"]')" = "My own pass 123!" ] || fail "own login not shown"
port=$(python3 -c "import json; print(json.load(open('/var/lib/homelab/store/qbittorrent.json'))['webHost'])")
[ "$(qlogin "$port" "My own pass 123!" boss)" = "Ok." ] || fail "qbittorrent login with the chosen username and password"
[ "$(qlogin "$port" "My own pass 123!" admin)" != "Ok." ] || fail "the default username still worked"
echo "    logged in to qBittorrent as boss with the chosen password"
grep -q '"job"' <<<"$(post /api/store/linkding/install '{"login":{"user":"boss"}}')" || fail "linkding install"
st=$(wait_job linkding); [ "$st" = "done" ] || fail "linkding install: $st"
python3 -c 'import json; r=json.load(open("/var/lib/homelab/store/linkding.json")); assert "LD_SUPERUSER_NAME=boss" in r["args"] and len(r["secrets"]["LD_SUPERUSER_PASSWORD"]) >= 16, r["args"]' || fail "linkding username not passed"
echo "    linkding got the chosen username and a generated password"
echo "== Uninstall from Apps"
grep -q "keep or clean" <<<"$(post /api/apps/linkding/uninstall '{"mode":"x"}')" || fail "a bad uninstall mode was accepted"
grep -q "won't uninstall" <<<"$(post /api/apps/docker/uninstall '{"mode":"clean"}')" || fail "Docker itself could be uninstalled"
api /api/apps/linkding/uninstall | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["kind"] == "store" and d["paths"], d' || fail "uninstall plan"
grep -q '"job"' <<<"$(post /api/apps/linkding/uninstall '{"mode":"keep"}')"; st=$(wait_job linkding); [ "$st" = "done" ] || fail "uninstall keep: $st"
[ -d /var/lib/homelab/apps/linkding ] || fail "keep uninstall deleted the settings"
grep -q '"job"' <<<"$(post /api/store/linkding/install '{}')"; st=$(wait_job linkding); [ "$st" = "done" ] || fail "reinstall linkding"
grep -q '"job"' <<<"$(post /api/apps/linkding/uninstall '{"mode":"clean"}')"; st=$(wait_job linkding); [ "$st" = "done" ] || fail "uninstall clean: $st"
[ ! -e /var/lib/homelab/apps/linkding ] || fail "clean uninstall left the settings"
echo "    uninstall keeps settings, clean uninstall removes them; Docker itself is refused"
echo "== Jellyfin with themes and plugins"
api /api/store/jellyfin/extras | python3 -c 'import json,sys; d=json.load(sys.stdin); assert len(d["themes"]) >= 10 and len(d["plugins"]) >= 20 and d["recommended"]["theme"], d.keys()' || fail "jellyfin extras list"
grep -q "unknown" <<<"$(post /api/store/jellyfin/install '{"extras":{"plugins":["file-transformation"]}}')" || fail "a hidden helper plugin was accepted on its own"
grep -q "unknown" <<<"$(post /api/store/jellyfin/install '{"extras":{"theme":"../../x"}}')" || fail "a bad theme was accepted"
grep -q '"job"' <<<"$(post /api/store/jellyfin/install '{"extras":{"theme":"abyss","variant":"lite","addons":["lucide"],"plugins":["intro-skipper","jellyfin-enhanced"]}}')" || fail "jellyfin install"
st=$(wait_job jellyfin); [ "$st" = "done" ] || fail "jellyfin install: $st"
J=/var/lib/homelab/apps/jellyfin/config
ls "$J/data/plugins" | grep -q '^Intro Skipper_' && ls "$J/data/plugins" | grep -q '^Jellyfin Enhanced_' && ls "$J/data/plugins" | grep -q '^File Transformation_' || fail "plugins not in place: $(ls "$J/data/plugins")"
grep -q 'abyss-lite.css' "$J/branding.xml" && grep -q 'Jellyfin-Lucide' "$J/branding.xml" || fail "theme not set"
grep -q 'intro-skipper.org' "$J/system.xml" && grep -q 'repo.jellyfin.org' "$J/system.xml" || fail "plugin repositories lost after the first start"
python3 -c 'import json,glob; [json.load(open(f))["timestamp"].index("T") for f in glob.glob("/var/lib/homelab/apps/jellyfin/config/data/plugins/*/meta.json")]' || fail "meta.json timestamps"
wait_running() { for _ in $(seq 1 30); do [ "$(state_of "$1")" = active ] && return 0; sleep 2; done; return 1; }
wait_running jellyfin || fail "jellyfin not running after install: $(state_of jellyfin)"
echo "    installed with Abyss Lite, Lucide icons, Intro Skipper and Jellyfin Enhanced (+ File Transformation)"
grep -q '"job"' <<<"$(post /api/store/jellyfin/extras '{"extras":{"theme":"","plugins":["intro-skipper"]}}')" || fail "apply extras refused"
st=$(wait_job jellyfin); [ "$st" = "done" ] || fail "apply extras: $st"
ls "$J/data/plugins" | grep -q '^Jellyfin Enhanced_\|^File Transformation_' && fail "deselected plugins not removed: $(ls "$J/data/plugins")"
ls "$J/data/plugins" | grep -q '^Intro Skipper_' || fail "kept plugin removed"
grep -q 'Home Lab theme' "$J/branding.xml" && fail "theme not removed"
grep -q 'intro-skipper.org' "$J/system.xml" || fail "repositories lost"
wait_running jellyfin || fail "jellyfin not running after applying extras: $(state_of jellyfin)"
echo "    switched to the default look with only Intro Skipper; the others were removed"
grep -q '"job"' <<<"$(post /api/store/jellyfin/extras '{"extras":{"theme":"jellylab","variant":"ocean","plugins":["intro-skipper"]}}')" || fail "jellylab refused"
st=$(wait_job jellyfin); [ "$st" = "done" ] || fail "apply jellylab: $st"
INJ="$J/data/plugins/configurations/Jellyfin.Plugin.JavaScriptInjector.xml"
ls "$J/data/plugins" | grep -q '^JavaScript Injector_' || fail "JellyLab's helper plugin not added: $(ls "$J/data/plugins")"
grep -q 'JellyLab@v[0-9.]*/theme/jellylab.css' "$J/branding.xml" && grep -q -- '--hlc-rgb: 56, 132, 255' "$J/branding.xml" || fail "JellyLab css/variant not set"
grep -q '<Name>Home Lab theme</Name>' "$INJ" && grep -q 'jellylab.js' "$INJ" || fail "JellyLab script not set"
wait_running jellyfin || fail "jellyfin not running with JellyLab: $(state_of jellyfin)"
ok=; for _ in $(seq 1 45); do curl -fs "http://hl-e2e-dind:8096/JavaScriptInjector/public.js" 2>/dev/null | grep -q 'jellylab.js' && { ok=1; break; }; sleep 2; done
[ -n "$ok" ] || fail "the injector doesn't serve JellyLab's loader"
grep -q '"job"' <<<"$(post /api/store/jellyfin/extras '{"extras":{"theme":"","plugins":["intro-skipper"]}}')"; st=$(wait_job jellyfin); [ "$st" = "done" ] || fail "back to default: $st"
grep -q 'Home Lab theme' "$INJ" && fail "JellyLab script left behind"
ls "$J/data/plugins" | grep -q '^JavaScript Injector_' && fail "JavaScript Injector left behind"
echo "    JellyLab (Ocean) set up through JavaScript Injector, and removed again"
grep -q '"job"' <<<"$(post /api/store/jellyfin/remove '{"deleteData":true}')"; st=$(wait_job jellyfin); [ "$st" = "done" ] || fail "remove jellyfin"
echo "PASS store e2e"
