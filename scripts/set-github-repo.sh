#!/bin/sh
# Puts your GitHub name into the README, installer, page and CI badges:
#   scripts/set-github-repo.sh yourname            -> yourname/homelab
#   scripts/set-github-repo.sh yourname/other-name
set -eu
[ $# -eq 1 ] || { echo "usage: $0 GITHUB_USER[/REPO]"; exit 1; }
case "$1" in */*) NEW="$1" ;; *) NEW="$1/homelab" ;; esac
echo "$NEW" | grep -Eq '^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$' || { echo "That doesn't look like a GitHub user/repo."; exit 1; }
cd "$(dirname "$0")/.."
grep -rl --exclude-dir=.git --exclude-dir=node_modules --exclude="$(basename "$0")" 'YOUR_GITHUB_USER/homelab' . | while read -r f; do
  sed -i.bak "s#YOUR_GITHUB_USER/homelab#$NEW#g" "$f" && rm -f "$f.bak"
  echo "updated $f"
done
grep -rl --exclude-dir=.git --exclude="$(basename "$0")" 'YOUR_GITHUB_USER' . && echo "(the lines above still mention YOUR_GITHUB_USER)" || true
echo "Done: the project now points at https://github.com/$NEW"
