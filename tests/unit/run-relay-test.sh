#!/usr/bin/env bash
# The relay test in a clean Python with the same h11 Home Lab installs.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj /CN=test \
  -keyout "$tmp/key.pem" -out "$tmp/cert.pem" 2>/dev/null
chmod 644 "$tmp"/*.pem
docker run --rm -v "$PWD":/src:ro -v "$tmp":/certs:ro -e CERT=/certs/cert.pem -e KEY=/certs/key.pem python:3.13-slim \
  bash -c 'pip install -q h11==0.16.0 2>/dev/null && python -u /src/tests/unit/test_relay.py'
