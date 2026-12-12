#!/usr/bin/env bash
# App Store end to end: Home Lab in a Debian container, talking to its own Docker engine (docker:dind),
# installs real apps, opens them, updates and removes them. Nothing touches the host's Docker.
set -euo pipefail
cd "$(dirname "$0")/../.."
NET=homelab-e2e
cleanup() {
  docker rm -f hl-e2e-dind hl-e2e >/dev/null 2>&1 || true
  docker volume rm -f hl-e2e-state hl-e2e-data >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
}
cleanup; trap cleanup EXIT
docker network create $NET >/dev/null
# both containers see the same /var/lib/homelab and /srv/homelab, so app folders line up
docker run -d --name hl-e2e-dind --network $NET --privileged -e DOCKER_TLS_CERTDIR= \
  -v hl-e2e-state:/var/lib/homelab -v hl-e2e-data:/srv/homelab docker:dind >/dev/null
docker run -d --name hl-e2e --network $NET -e DOCKER_HOST=tcp://hl-e2e-dind:2375 \
  -v "$PWD":/src:ro -v hl-e2e-state:/var/lib/homelab -v hl-e2e-data:/srv/homelab debian:13 sleep infinity >/dev/null
docker exec hl-e2e bash -c 'HOMELAB_USER=t HOMELAB_PASSWORD=testpass123 bash /src/install.sh --no-start --yes >/tmp/i.log 2>&1 || { tail -30 /tmp/i.log; exit 1; }'
docker exec -d hl-e2e bash -c 'sudo -u homelab --preserve-env=DOCKER_HOST /opt/homelab/venv/bin/python /opt/homelab/server/serve.py >/tmp/s.log 2>&1'
docker exec hl-e2e bash /src/tests/install/store-checks.sh
