#!/usr/bin/env bash
# UI checks in a throwaway Home Lab (Debian container + its own Docker engine), driven by Playwright.
# Nothing touches the host's Docker containers. Screenshots go to $SHOTS if set (a host folder).
set -euo pipefail
cd "$(dirname "$0")/../.."
NET=homelab-ui
PW_IMAGE=${PW_IMAGE:-mcr.microsoft.com/playwright:v1.49.1-jammy}
cleanup() {
  docker rm -f hl-ui-dind hl-ui >/dev/null 2>&1 || true
  docker volume rm -f hl-ui-state hl-ui-data >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
}
cleanup; trap cleanup EXIT
docker network create $NET >/dev/null
docker run -d --name hl-ui-dind --network $NET --privileged -e DOCKER_TLS_CERTDIR= \
  -v hl-ui-state:/var/lib/homelab -v hl-ui-data:/srv/homelab docker:dind >/dev/null
docker run -d --name hl-ui --hostname uitest --network $NET -e DOCKER_HOST=tcp://hl-ui-dind:2375 \
  -v "$PWD":/src:ro -v hl-ui-state:/var/lib/homelab -v hl-ui-data:/srv/homelab debian:13 sleep infinity >/dev/null
docker exec hl-ui bash -c 'HOMELAB_USER=t HOMELAB_PASSWORD=testpass123 bash /src/install.sh --no-start --yes >/tmp/i.log 2>&1 || { tail -30 /tmp/i.log; exit 1; }'
docker exec -d hl-ui bash -c 'sudo -u homelab --preserve-env=DOCKER_HOST /opt/homelab/venv/bin/python /opt/homelab/server/serve.py >/tmp/s.log 2>&1'
api() { docker exec hl-ui curl -sk -u t:testpass123 -H 'x-homelab: 1' -H 'content-type: application/json' "$@"; }
for _ in $(seq 1 60); do api -o /dev/null https://127.0.0.1:8443/ && break; sleep 0.5; done
# two installed apps so app pages and the uninstall window have something to show
for app in it-tools qbittorrent; do api -d '{}' "https://127.0.0.1:8443/api/store/$app/install" >/dev/null; done
for _ in $(seq 1 150); do
  n=$(api https://127.0.0.1:8443/api/jobs | python3 -c 'import json,sys; print(sum(j["state"]=="running" for j in json.load(sys.stdin)))')
  [ "$n" = 0 ] && break; sleep 2
done
mkdir -p "${SHOTS:-/tmp/hl-ui-shots}"
docker run --rm --network $NET -e HL_URL=https://hl-ui:8443 -e SHOTS=/shots -v "$PWD/tests/ui":/t:ro -v "${SHOTS:-/tmp/hl-ui-shots}":/shots \
  -w /tmp "$PW_IMAGE" bash -c 'npm i -s playwright@1.49.1 >/dev/null 2>&1 && cp /t/ui-checks.js . && node ui-checks.js'
