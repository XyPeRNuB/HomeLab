#!/usr/bin/env bash
# install.sh decides where Home Lab comes from: a real installer file next to its source installs that source;
# piped in (curl | bash, `homelab update --ref X`) it must download, even when run inside a folder that has a source
# tree (that once made `homelab update --ref` install whatever folder it was started in). Downloads are stubbed.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/server" "$tmp/lib"
touch "$tmp/server/main.py" "$tmp/lib/helper"
{
  echo 'say() { echo "SAY $*"; }; REPO=x/y; REF=r; TMP=$(mktemp -d)'
  echo 'curl() { return 1; }; die() { exit 0; }'
  sed -n '/^fetch_source() {/,/^}/p' install.sh
  echo 'fetch_source'
} > "$tmp/inst.sh"
piped=$(cd "$tmp" && bash -s < "$tmp/inst.sh" 2>&1 | grep '^SAY' | head -1)
file=$(cd / && bash "$tmp/inst.sh" 2>&1 | grep '^SAY' | head -1)
[[ "$piped" == "SAY Downloading"* ]] || { echo "FAIL: piped installer used the folder it ran in: $piped"; exit 1; }
[[ "$file" == "SAY Installing from $tmp" ]] || { echo "FAIL: installer file didn't use its own source: $file"; exit 1; }
echo "PASS fetch-source"
