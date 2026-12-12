#!/usr/bin/env bash
# Installs Home Lab in a fresh container of each distro and checks it works (needs Docker).
#   tests/install/test-distros.sh [image ...]
#   TOOLS=all tests/install/test-distros.sh   also installs and removes every media tool (slow)
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1
IMAGES=("$@")
[ ${#IMAGES[@]} -gt 0 ] || IMAGES=(debian:12 debian:13 ubuntu:22.04 ubuntu:24.04 archlinux:latest fedora:latest
  rockylinux/rockylinux:9 almalinux:9 opensuse/tumbleweed opensuse/leap:15.6)
pass=0; failed=()
for img in "${IMAGES[@]}"; do
  echo "=== $img"
  if docker run --rm -e TOOLS="${TOOLS:-}" -v "$PWD":/src:ro "$img" bash /src/tests/install/in-container.sh; then
    pass=$((pass + 1))
  else
    failed+=("$img")
  fi
done
echo
echo "$pass passed, ${#failed[@]} failed ${failed[*]:-}"
[ ${#failed[@]} -eq 0 ]
