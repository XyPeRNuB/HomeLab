#!/usr/bin/env bash
# GPU end to end (needs a machine with /dev/dri): Home Lab in Docker-in-Docker with the GPU passed through installs
# Jellyfin, which must get the GPU and VAAPI transcoding for what the GPU reports; then a real VAAPI transcode runs
# inside that Jellyfin container. Nothing touches the host's own containers.
# shellcheck disable=SC2337  # short output, the pipe never closes early
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -e /dev/dri ] || { echo "SKIP gpu e2e: no /dev/dri here"; exit 0; }
NET=homelab-gpu
cleanup() {
  docker rm -f hl-gpu-dind hl-gpu >/dev/null 2>&1 || true
  docker volume rm -f hl-gpu-state hl-gpu-data >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
}
cleanup; trap cleanup EXIT
fail() { echo "FAIL: $*"; docker exec hl-gpu curl -sk -u t:testpass123 https://127.0.0.1:8443/api/jobs | python3 -c 'import json,sys; j=json.load(sys.stdin); print("\n".join(j[0]["log"][-20:]) if j else "")' || true; exit 1; }
docker network create $NET >/dev/null
docker run -d --name hl-gpu-dind --network $NET --privileged -e DOCKER_TLS_CERTDIR= --device /dev/dri:/dev/dri \
  -v hl-gpu-state:/var/lib/homelab -v hl-gpu-data:/srv/homelab docker:dind >/dev/null
docker run -d --name hl-gpu --network $NET -e DOCKER_HOST=tcp://hl-gpu-dind:2375 --device /dev/dri:/dev/dri \
  -v "$PWD":/src:ro -v hl-gpu-state:/var/lib/homelab -v hl-gpu-data:/srv/homelab debian:13 sleep infinity >/dev/null
docker exec hl-gpu bash -c 'HOMELAB_USER=t HOMELAB_PASSWORD=testpass123 bash /src/install.sh --no-start --yes >/tmp/i.log 2>&1 || { tail -30 /tmp/i.log; exit 1; }'
docker exec -d hl-gpu bash -c 'sudo -u homelab --preserve-env=DOCKER_HOST /opt/homelab/venv/bin/python /opt/homelab/server/serve.py >/tmp/s.log 2>&1'
api() { docker exec hl-gpu curl -sk -u t:testpass123 -H 'x-homelab: 1' -H 'content-type: application/json' "$@"; }
for _ in $(seq 1 60); do api -o /dev/null https://127.0.0.1:8443/ && break; sleep 0.5; done
grep -q '"job"' <<<"$(api -d '{"extras":{"theme":"nebula","plugins":["intro-skipper"]}}' https://127.0.0.1:8443/api/store/jellyfin/install)" || fail "install refused"
for _ in $(seq 1 300); do
  st=$(api https://127.0.0.1:8443/api/jobs | python3 -c 'import json,sys; j=[x for x in json.load(sys.stdin) if x["app"]=="jellyfin"]; print(j[0]["state"] if j else "none")')
  [ "$st" = running ] || break; sleep 2
done
[ "$st" = "done" ] || fail "install: $st"
api https://127.0.0.1:8443/api/jobs | python3 -c 'import json,sys; j=json.load(sys.stdin)[0]; print("\n".join("    " + l for l in j["log"] if "GPU" in l or "Hardware" in l or "repositories" in l))'
docker exec hl-gpu-dind docker inspect homelab-jellyfin -f '{{json .HostConfig.Devices}}' | grep -q '/dev/dri' || fail "container has no GPU"
X=/var/lib/homelab/apps/jellyfin/config/encoding.xml
docker exec hl-gpu grep -q '<HardwareAccelerationType>vaapi</HardwareAccelerationType>' $X || fail "VAAPI not switched on"
docker exec hl-gpu grep -q '<string>hevc</string>' $X || fail "HEVC decode not switched on"
docker exec hl-gpu grep -q 'intro-skipper.org' /var/lib/homelab/apps/jellyfin/config/system.xml || fail "plugin repositories lost"
# a real hardware transcode inside the installed Jellyfin (generated HEVC 10-bit clip, decoded and encoded on the GPU)
docker exec hl-gpu-dind docker exec homelab-jellyfin sh -c '
  F=/usr/lib/jellyfin-ffmpeg/ffmpeg; D=/dev/dri/$(ls /dev/dri | grep renderD | head -1)
  $F -v error -f lavfi -i testsrc2=size=1920x1080:rate=24 -t 4 -vf format=p010le -init_hw_device vaapi=va:$D -filter_hw_device va -vf "format=p010le,hwupload" -c:v hevc_vaapi -profile:v main10 -y /tmp/t.mkv &&
  $F -v error -hwaccel vaapi -hwaccel_device $D -hwaccel_output_format vaapi -i /tmp/t.mkv -vf scale_vaapi=w=1280:h=720:format=nv12 -c:v h264_vaapi -f null - && echo "    VAAPI transcode inside Jellyfin: ok"' || fail "hardware transcode failed inside Jellyfin"
# an install from before GPU support (no device, transcoding off) gets both from Update
docker exec hl-gpu python3 -c '
import json; p="/var/lib/homelab/store/jellyfin.json"; r=json.load(open(p))
i=r["args"].index("--device"); del r["args"][i:i+2]; json.dump(r, open(p, "w"))'
docker exec hl-gpu sed -i "s#<HardwareAccelerationType>vaapi</HardwareAccelerationType>#<HardwareAccelerationType>none</HardwareAccelerationType>#" $X
docker exec hl-gpu-dind sh -c 'docker rm -f homelab-jellyfin >/dev/null' && docker exec hl-gpu bash -c 'cd / && python3 -c "
import json,subprocess; r=json.load(open(\"/var/lib/homelab/store/jellyfin.json\")); subprocess.run([\"docker\"]+r[\"args\"], check=True, capture_output=True)"'
docker exec hl-gpu-dind docker inspect homelab-jellyfin -f '{{json .HostConfig.Devices}}' | grep -q '/dev/dri' && fail "simulated old install still has the GPU"
grep -q '"job"' <<<"$(api -d '{}' https://127.0.0.1:8443/api/store/jellyfin/update)" || fail "update refused"
for _ in $(seq 1 300); do
  st=$(api https://127.0.0.1:8443/api/jobs | python3 -c 'import json,sys; j=[x for x in json.load(sys.stdin) if x["app"]=="jellyfin"]; print(j[0]["state"] if j else "none")')
  [ "$st" = running ] || break; sleep 2
done
[ "$st" = "done" ] || fail "update: $st"
docker exec hl-gpu-dind docker inspect homelab-jellyfin -f '{{json .HostConfig.Devices}}' | grep -q '/dev/dri' || fail "update didn't give the GPU"
docker exec hl-gpu grep -q '<HardwareAccelerationType>vaapi</HardwareAccelerationType>' $X || fail "update didn't switch on VAAPI"
docker exec hl-gpu grep -q '"--device"' /var/lib/homelab/store/jellyfin.json || fail "the GPU isn't saved for later updates"
echo "    an older install got the GPU and VAAPI from Update"
echo "PASS gpu e2e"
