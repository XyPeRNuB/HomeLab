#!/usr/bin/env bash
# Home Lab installer: a dashboard and app store for your Linux home server.
#
#   curl -fsSL https://raw.githubusercontent.com/XyPeRNuB/HomeLab/main/install.sh | sudo bash
#
# Works on Debian 12/13, Ubuntu 22.04+, Arch, Manjaro, EndeavourOS, Fedora, Rocky/Alma/RHEL 9+,
# openSUSE and their derivatives (anything with systemd and Python 3.9+).
#
# Options (after `bash -s --` when piping):
#   --no-docker        don't install Docker (the App Store needs it; add it later: sudo homelab install-docker)
#   --docker-only      only install Docker
#   --update           update the installed version, keep all settings
#   --uninstall        remove Home Lab (keeps settings and app data unless --purge)
#   --purge            with --uninstall: also delete settings, app data and the apps' containers
#   --ref REF          branch or tag to install (default: main)
#   --yes              don't ask questions
#   --no-start         install without starting anything (containers without systemd, CI)
# For a setup without questions set HOMELAB_USER and HOMELAB_PASSWORD (and optionally HOMELAB_PORT, HOMELAB_DATA).
set -euo pipefail

REPO="${HOMELAB_REPO:-XyPeRNuB/HomeLab}"
REF="${HOMELAB_REF:-main}"
PREFIX=/opt/homelab
MODE=install
DOCKER=yes
ASSUME_YES=no
NO_START=no
PURGE=no
PY=python3

c_bold=$'\e[1m'; c_dim=$'\e[2m'; c_red=$'\e[31m'; c_green=$'\e[32m'; c_off=$'\e[0m'
[ -t 1 ] || { c_bold=; c_dim=; c_red=; c_green=; c_off=; }
say()  { printf '%s\n' "${c_bold}==>${c_off} $*"; }
ok()   { printf '%s\n' "${c_green}✓${c_off} $*"; }
warn() { printf '%s\n' "${c_red}!${c_off} $*" >&2; }
die()  { DIE_MSG="$*"; warn "$*"; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --no-docker) DOCKER=no ;;
    --docker-only) MODE=docker ;;
    --update) MODE=update ;;
    --uninstall) MODE=uninstall ;;
    --purge) PURGE=yes ;;
    --ref) shift; REF="${1:?--ref needs a value}" ;;
    --yes|-y) ASSUME_YES=yes ;;
    --no-start) NO_START=yes ;;
    -h|--help) sed -n '2,20p' "$0" 2>/dev/null || true; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
  shift
done

[ "$(id -u)" -eq 0 ] || die "Run it as root: curl -fsSL … | sudo bash"

# ----------------------------------------------------------------- ui ----
# On a real terminal the installer gets its own screen: a banner, a step list with spinners (the details
# go to a log file), the setup questions and a summary card. Piped, --yes, CI and scripts get plain lines.
UI=plain
LOG=/var/log/homelab-install.log
DIE_MSG="" CUR_STEP="" SPIN_PID="" TMP="" FW_HINT="" STEP_N=0 STEP_TOTAL=0 T_START=$SECONDS
if [ -t 1 ] && [ -r /dev/tty ] && [ "$ASSUME_YES" = no ] && [ "$NO_START" = no ] && [ -z "${HOMELAB_USER:-}" ] &&
   [ "${TERM:-dumb}" != dumb ] && { [ "$MODE" = install ] || [ "$MODE" = update ]; }; then
  UI=fancy
fi
k_acc='' k_dim='' k_low='' k_b='' k_red='' k_yel='' k_off=''
if [ "$UI" = fancy ]; then
  exec 3>&1
  : >"$LOG" && chmod 600 "$LOG"
  c_bold='' c_dim='' c_red='' c_green='' c_off=''   # say/ok/warn only reach the log now: no colour codes in it
  COLS="$(tput cols 2>/dev/null || echo 80)"; [ "$COLS" -ge 30 ] 2>/dev/null || COLS=80
  W=$((COLS - 4)); [ "$W" -gt 64 ] && W=64
  # the dashboard's colours: neutral greys, teal for what's on, amber to notice, red when it failed
  k_acc=$'\e[38;5;43m'; k_dim=$'\e[38;5;245m'; k_low=$'\e[38;5;238m'
  k_b=$'\e[1m'; k_red=$'\e[38;5;203m'; k_yel=$'\e[38;5;179m'; k_off=$'\e[0m'
fi
ui()  { printf '%s\n' "$@" >&3; }               # a line on the screen (fancy mode only)
wrap() { # wrap INDENT FIRST_PREFIX TEXT: text folded to the screen, later lines indented to match
  local pad="" i=0; while [ "$i" -lt "$1" ]; do pad+=" "; i=$((i + 1)); done
  printf '%s\n' "$3" | fold -s -w $((W + 2 - $1)) | sed -e 's/ *$//' -e "1s/^/$2/" -e "2,\$s/^/$pad/" >&3
}
bullet() { wrap 5 "   ${k_dim}·${k_off} " "$1"; }
rule() { local n=$W i=0 l=""; while [ "$i" -lt "$n" ]; do l+="─"; i=$((i + 1)); done; printf '%s' "$l"; }  # counts, not bytes

stop_spin() {
  if [ -n "$SPIN_PID" ]; then
    kill "$SPIN_PID" 2>/dev/null || true
    wait "$SPIN_PID" 2>/dev/null || true
    SPIN_PID=""
  fi
}

spin() { # spin TITLE T0: runs in the background while a step works
  # A level meter, three segments per step: lit for steps done, a light running through the current one.
  local i=0 k line color on total=$((STEP_TOTAL * 3)) before=$(((STEP_N - 1) * 3)) title=$1 note
  while :; do
    line="" note="$STEP_N of $STEP_TOTAL · $((SECONDS - $2))s"
    # one line only: a wrapped one can't be redrawn in place
    if [ "$COLS" -lt 56 ]; then title=${1:0:$((COLS - 12))} note="$((SECONDS - $2))s"; fi
    if [ "$COLS" -ge 72 ]; then
      for ((k = 0; k < total; k++)); do
        on=$((k < before || k == before + i / 2 % 3))
        color=$k_low; [ "$on" = 1 ] && color=$k_acc
        line+="${color}■"
      done
      line+="$k_off "
    else
      color=$k_low; [ $((i / 4 % 2)) = 0 ] && color=$k_acc
      line="${color}■${k_off} "
    fi
    printf '\r\e[2K  %s%s %s%s%s' "$line" "$title" "$k_dim" "$note" "$k_off" >&3
    i=$((i + 1))
    sleep 0.12
  done
}

step() { # step TITLE command...: plain mode just runs it; fancy mode shows a spinner and logs its output
  local title=$1; shift
  if [ "$UI" != fancy ]; then "$@"; return; fi
  STEP_N=$((STEP_N + 1)); CUR_STEP=$title
  printf '\n── %s\n' "$title" >>"$LOG"
  local t0=$SECONDS
  spin "$title" "$t0" & SPIN_PID=$!
  "$@" >>"$LOG" 2>&1
  stop_spin
  printf '\r\e[2K  %s✓%s %-*s %s%5s%s\n' "$k_acc" "$k_off" "$((W - 8))" "${title:0:$((W - 8))}" "$k_dim" "$((SECONDS - t0))s" "$k_off" >&3
}

on_exit() {
  local rc=$?
  stop_spin
  [ -n "$TMP" ] && rm -rf "$TMP"
  [ "$UI" = fancy ] || return 0
  printf '\e[?25h' >&3
  [ "$rc" -eq 0 ] && return 0
  printf '\r\e[2K' >&3   # the spinner's line becomes the result
  if [ "$rc" -eq 130 ]; then
    wrap 4 "  ${k_yel}■${k_off} " "Stopped. Run the installer again to finish; it picks up where it left off."
  else
    ui "  ${k_red}✗ ${CUR_STEP:-Installing} didn't work${k_off}" ""
    if [ -n "$DIE_MSG" ]; then wrap 4 "    ${k_b}" "${DIE_MSG}${k_off}"; ui ""; fi
    ui "  ${k_dim}Last lines of the log:${k_off}"
    tail -n 12 "$LOG" 2>/dev/null | cut -c "1-$((W - 4))" | sed "s/^/    ${k_dim}│${k_off} /" >&3 || true
    ui "" "  Full log: ${k_b}$LOG${k_off}"
    wrap 2 "  " "Fix what it says and run the installer again; nothing is lost."
  fi
  ui ""
}
trap on_exit EXIT
trap 'exit 130' INT TERM

banner() { # the logo: an H of two server towers with a display between them
  printf '\e[2J\e[H\e[?25l' >&3
  local b="▇▇▇▇" g=(252 249 246 243 240) i mid t=("" "" "" "" "") c
  [ "$TERM" = linux ] && b="████"   # the plain console font has no seven-eighths block
  if [ "$COLS" -ge 58 ]; then
    t[1]="${k_b}Home Lab${k_off}"
    t[2]="${k_dim}Your home server, one dashboard${k_off}"
    t[4]="$1 ${k_dim}· ${DISTRO:0:$((COLS - 40))}${k_off}"
  fi
  ui ""
  for i in 0 1 2 3 4; do
    c=$'\e[38;5;'"${g[i]}m"
    mid="     "
    if [ "$i" = 2 ]; then
      mid=$'\e[48;5;234m'"${k_acc}▂▅▃▇▄"
      [ "$TERM" = linux ] && mid="${k_acc}▄▄█▄█"
      mid+="$k_off"
    fi
    ui "   ${c}${b}${k_off}${mid}${c}${b}${k_off}   ${t[i]}"
  done
  ui ""
  if [ "$COLS" -lt 58 ]; then ui "  ${k_b}Home Lab${k_off}" "  $1" "  ${k_dim}${DISTRO}${k_off}" ""; fi
}

ask_yn() { # ask_yn "question" yes|no -> 0 for yes (fancy mode)
  local a hint="Y/n"; [ "$2" = no ] && hint="y/N"
  printf '\e[?25h  %s%s%s %s%s%s %s›%s ' "$k_b" "$1" "$k_off" "$k_dim" "$hint" "$k_off" "$k_acc" "$k_off" >&3
  read -r a </dev/tty || a=""
  printf '\e[?25l' >&3
  case "$a" in [yY]*) return 0 ;; [nN]*) return 1 ;; *) [ "$2" = yes ] ;; esac
}

welcome() {
  ui "  ${k_b}What gets installed${k_off}"
  bullet "Python, OpenSSL and sudo, if they are missing"
  bullet "Home Lab in /opt/homelab, running as its own user"
  bullet "an HTTPS certificate made on this server"
  if [ "$DOCKER" = yes ] && ! command -v docker >/dev/null 2>&1; then
    bullet "Docker, if you want the App Store"
  fi
  ui ""
  wrap 2 "  " "Then it asks for a port, your login and a folder for media."
  if [ "$DOCKER" = yes ] && ! command -v docker >/dev/null 2>&1; then
    ui ""
    ask_yn "Install Docker for the App Store?" yes || DOCKER=no
    if [ "$DOCKER" = no ]; then wrap 2 "  ${k_dim}" "Add it later with  sudo homelab install-docker${k_off}"; fi
  fi
  printf '\e[?25h\n  %sPress Enter to start%s %sor Ctrl+C to cancel%s ' "$k_b" "$k_off" "$k_dim" "$k_off" >&3
  read -r _ </dev/tty || true
  printf '\e[?25l\e[1A\e[2K\r' >&3
  ui "  ${k_low}$(rule)${k_off}" ""
}

summary() { # the "ready" card, from `homelab info --json`, wrapped to the screen
  local j
  j="$(/usr/local/bin/homelab info --json 2>/dev/null)" || return 0
  /opt/homelab/venv/bin/python - "$j" "$W" "$FW_HINT" "$((SECONDS - T_START))" "$LOG" <<'PY' >&3
import json, sys, textwrap
d, w, fw, took, log = json.loads(sys.argv[1]), int(sys.argv[2]), sys.argv[3], int(sys.argv[4]), sys.argv[5]
T, D, L, B, Y, O = "\033[38;5;43m", "\033[38;5;245m", "\033[38;5;238m", "\033[1m", "\033[38;5;179m", "\033[0m"
inner = max(20, w - 5)


def line(text="", style="", indent=0):
    """One paragraph inside the card, wrapped."""
    for row in textwrap.wrap(text, inner - indent, break_on_hyphens=False) or [""]:
        print(f"  {L}│{O}  {' ' * indent}{style}{row}{O}".rstrip())


def head(text, style=B):
    line()
    line(text, style)


print(f"\n  {L}╭{'─' * (w - 1)}{O}")
line("● Home Lab is ready", B + T)
head("Open it in your browser")
urls = [(u["url"], u["tailscale"]) for u in d["urls"]] or [(f"https://<this server's IP>:{d['port']}", False)]
for url, away in urls:
    line(url, T)
    if away:
        line("Tailscale: works away from home too", D, 2)
head("Sign in as")
line(", ".join(d["users"]) or "nobody yet: run  sudo homelab passwd")
if fw:
    head("Open the firewall first", B + Y)
    line(fw)
if d.get("fingerprint"):
    head("Your browser will warn you once")
    line("The certificate was made on this server, so browsers don't know it. Before you accept it, check it shows this fingerprint:", D)
    pairs = d["fingerprint"].split(":")
    per = 16 if inner >= 48 else max(4, inner // 3)  # two even rows when they fit
    for i in range(0, len(pairs), per):
        line(":".join(pairs[i:i + per]), D)
head("Good to know")
for cmd, what in (("homelab info", "shows this again"), ("homelab status", "is it running?"), ("sudo homelab update", "gets the newest version")):
    line(f"{cmd:<21}{what}" if inner >= 46 else cmd)
line("Phone and desktop apps are on the project's Releases page.", D)
print(f"  {L}╰{'─' * (w - 1)}{O}")
print(f"  {D}Took {f'{took // 60} min ' if took >= 60 else ''}{took % 60} s · log: {log}{O}\n")
PY
}

confirm() { # confirm "question" -> 0 for yes
  [ "$ASSUME_YES" = yes ] && return 0
  [ -r /dev/tty ] || return 0
  local a; read -r -p "$1 [y/N] " a </dev/tty || return 1
  case "$a" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}

# ------------------------------------------------------------- distro ----
[ -r /etc/os-release ] || die "Can't tell which Linux this is (/etc/os-release is missing)."
. /etc/os-release
ID_ALL=" ${ID:-} ${ID_LIKE:-} "
case "$ID_ALL" in
  *" arch "*|*" manjaro "*|*" endeavouros "*|*" garuda "*|*" cachyos "*) FAMILY=arch ;;
  *" debian "*|*" ubuntu "*|*" raspbian "*|*" linuxmint "*|*" pop "*|*" elementary "*|*" zorin "*|*" kali "*) FAMILY=debian ;;
  *" fedora "*) case "${ID:-}" in fedora|nobara|ultramarine) FAMILY=fedora ;; *) FAMILY=rhel ;; esac ;;
  *" rhel "*|*" centos "*|*" rocky "*|*" almalinux "*|*" ol "*) FAMILY=rhel ;;
  *" suse "*|*" opensuse "*|*" sles "*|*" opensuse-tumbleweed "*|*" opensuse-leap "*) FAMILY=suse ;;
  *) FAMILY=unknown ;;
esac
DISTRO="${PRETTY_NAME:-$ID}"

pkg_install() { # pkg_install name...   (only errors are shown; a flaky mirror gets two more tries)
  local try
  for try in 1 2 3; do
    pkg_install_once "$@" && return 0
    [ "$try" -lt 3 ] && { warn "Package install didn't work (try $try of 3); trying again…"; sleep 5; }
  done
  return 1
}

pkg_install_once() {
  case "$FAMILY" in
    arch)   pacman -Sy --needed --noconfirm "$@" >/dev/null ;;
    debian) DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" >/dev/null ;;
    fedora|rhel) dnf install -y -q "$@" >/dev/null ;;
    suse)   zypper --non-interactive --quiet install --no-recommends "$@" >/dev/null ;;
    *) die "Don't know how to install packages on $DISTRO. Install these yourself and run again: $*" ;;
  esac
}

install_deps() {
  say "Installing what Home Lab needs (Python, OpenSSL, sudo) on $DISTRO"
  case "$FAMILY" in
    arch)   pkg_install python openssl sudo iproute2 curl ca-certificates tar shadow findutils ;;
    debian) apt-get update -q >/dev/null; pkg_install python3 python3-venv openssl sudo iproute2 curl ca-certificates tar passwd findutils ;;
    # RHEL-family images ship curl-minimal, which conflicts with the full curl package
    fedora|rhel) pkg_install python3 openssl sudo iproute ca-certificates tar shadow-utils findutils
                 command -v curl >/dev/null || pkg_install curl ;;
    suse)   pkg_install python3 openssl sudo iproute2 curl ca-certificates tar shadow findutils ;;
    *) for c in python3 openssl sudo ip curl tar; do command -v "$c" >/dev/null || die "Please install '$c' (and Python's venv module), then run this again."; done ;;
  esac
  find_python || {
    # older releases (openSUSE Leap 15, RHEL 8) ship Python 3.6 as python3 but offer a newer one beside it
    case "$FAMILY" in
      suse) pkg_install python311 || true ;;
      rhel) pkg_install python3.11 || pkg_install python39 || true ;;
    esac
    find_python || die "Home Lab needs Python 3.9 or newer (this system has $(python3 -V 2>&1 || echo none))."
  }
  "$PY" -c 'import venv, ensurepip' 2>/dev/null || {
    case "$FAMILY" in suse) pkg_install "$(basename "$PY" | tr -d .)-pip" 2>/dev/null || pkg_install python3-pip || true ;; esac
    "$PY" -c 'import venv, ensurepip' 2>/dev/null || die "Python's venv module is missing; install it (e.g. python3-venv) and run again."
  }
  ok "Python $("$PY" -c 'import platform; print(platform.python_version())') ($PY)"
}

find_python() { # newest python3.x >= 3.9 on the PATH
  local c
  for c in python3 python3.14 python3.13 python3.12 python3.11 python3.10 python3.9; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(sys.version_info < (3, 9))' 2>/dev/null; then
      PY="$(command -v "$c")"; return 0
    fi
  done
  return 1
}

install_docker() {
  if command -v docker >/dev/null 2>&1; then
    ok "Docker is already installed"
  else
    say "Installing Docker (the App Store runs apps in it)"
    case "$FAMILY" in
      arch)   pkg_install docker ;;
      debian) pkg_install docker.io ;;
      fedora) pkg_install moby-engine || pkg_install docker ;;
      rhel)
        pkg_install dnf-plugins-core
        dnf config-manager --add-repo https://download.docker.com/linux/rhel/docker-ce.repo
        pkg_install docker-ce docker-ce-cli containerd.io ;;
      suse)   pkg_install docker ;;
      *) warn "Install Docker yourself on $DISTRO (https://docs.docker.com/engine/install/), then run: sudo homelab install-docker"; return 0 ;;
    esac
  fi
  if [ "$NO_START" = no ]; then
    systemctl enable --now docker.service >/dev/null 2>&1 || systemctl enable --now docker >/dev/null 2>&1 || warn "Docker is installed but didn't start: systemctl status docker"
  fi
  if getent group docker >/dev/null && id homelab >/dev/null 2>&1; then
    usermod -aG docker homelab
    ok "Home Lab may manage Docker apps"
  fi
}

# ------------------------------------------------------------- source ----
fetch_source() {
  SRC=""
  local here=""
  # only a copy of the installer next to its own source installs from there; piped in (curl | bash, homelab update)
  # it always downloads the asked-for version, whatever folder it happens to run in
  if [ -f "${BASH_SOURCE[0]:-}" ]; then
    here="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || true)"
  fi
  if [ -n "$here" ] && [ -f "$here/server/main.py" ] && [ -f "$here/lib/helper" ]; then
    SRC="$here"
    say "Installing from $SRC"
    return
  fi
  TMP="$(mktemp -d)"   # removed by on_exit
  say "Downloading Home Lab ($REPO, $REF)"
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" | tar -xz -C "$TMP" --strip-components=1 \
    || die "Couldn't download https://github.com/$REPO ($REF). Check the internet connection and the repository name."
  SRC="$TMP"
}

install_files() {
  say "Installing to $PREFIX"
  install -d -m 755 "$PREFIX" "$PREFIX/bin"
  rm -rf "${PREFIX:?}/server.new"
  cp -R "$SRC/server" "$PREFIX/server.new"
  find "$PREFIX/server.new" -name '__pycache__' -prune -exec rm -rf {} +
  rm -rf "${PREFIX:?}/server"
  mv "$PREFIX/server.new" "$PREFIX/server"
  install -m 755 "$SRC/bin/homelab" "$PREFIX/bin/homelab"
  install -m 755 "$SRC/install.sh" "$PREFIX/install.sh"
  install -o root -g root -m 755 "$SRC/lib/helper" "$PREFIX/helper"
  # run both with the Python found above (on Leap or RHEL 8, /usr/bin/python3 is too old)
  sed -i "1s|.*|#!$PY -I|" "$PREFIX/helper"
  sed -i "1s|.*|#!$PY|" "$PREFIX/bin/homelab"
  install -D -m 644 "$SRC/packaging/homelab.service" /etc/systemd/system/homelab.service
  sed "s#XyPeRNuB/HomeLab#$REPO#g" -i /etc/systemd/system/homelab.service
  printf '%s\n' "$REPO" > "$PREFIX/REPO"
  sed -n 's/^VERSION = "\(.*\)"/\1/p' "$PREFIX/server/main.py" > "$PREFIX/VERSION"
  ln -sf "$PREFIX/bin/homelab" /usr/local/bin/homelab
  chown -R root:root "$PREFIX/server" "$PREFIX/bin"
  ok "Home Lab $(cat "$PREFIX/VERSION")"
}

install_python() {
  say "Setting up Home Lab's own Python environment"
  local want; want="$("$PY" -c 'import sys; print("%d.%d" % sys.version_info[:2])')"
  if [ -x "$PREFIX/venv/bin/python" ] && [ "$("$PREFIX/venv/bin/python" -c 'import sys; print("%d.%d" % sys.version_info[:2])' 2>/dev/null)" != "$want" ]; then
    rm -rf "${PREFIX:?}/venv"   # the system Python was upgraded: rebuild
  fi
  [ -x "$PREFIX/venv/bin/python" ] || "$PY" -m venv "$PREFIX/venv"
  "$PREFIX/venv/bin/python" -m pip install --disable-pip-version-check --no-input -q --upgrade "fastapi>=0.110,<1" "uvicorn>=0.27,<1" \
    || die "Couldn't install FastAPI/uvicorn from PyPI (needs the internet)."
  "$PREFIX/venv/bin/python" -c 'import fastapi, uvicorn' || die "The Python environment is broken; remove $PREFIX/venv and run again."
  ok "FastAPI $("$PREFIX/venv/bin/python" -c 'import fastapi; print(fastapi.__version__)')"
}

setup_system() {
  local nologin; nologin="$(command -v nologin || echo /bin/false)"
  if ! id homelab >/dev/null 2>&1; then
    useradd --system --home-dir /var/lib/homelab --no-create-home --shell "$nologin" --comment "Home Lab" homelab
    ok "Created the 'homelab' system user"
  fi
  getent group systemd-journal >/dev/null && usermod -aG systemd-journal homelab
  install -d -o homelab -g homelab -m 750 /var/lib/homelab /var/lib/homelab/store
  install -d -o root -g homelab -m 750 /etc/homelab
  # the dashboard may run exactly one thing as root: the helper, which checks every request
  local tmp; tmp="$(mktemp)"
  printf '%s\n' "# Home Lab: the dashboard may run its root helper (and nothing else)." \
    "Defaults:homelab !requiretty" "homelab ALL=(root) NOPASSWD: $PREFIX/helper" > "$tmp"
  visudo -cf "$tmp" >/dev/null || { rm -f "$tmp"; die "The sudo rule didn't check out; nothing was changed."; }
  install -d -m 750 /etc/sudoers.d
  install -o root -g root -m 440 "$tmp" /etc/sudoers.d/homelab
  rm -f "$tmp"
  # make sure sudo reads /etc/sudoers.d (openSUSE Tumbleweed keeps its main file in /usr/etc)
  local inc='^[[:space:]]*[@#]includedir[[:space:]]+/etc/sudoers\.d'
  if [ -f /etc/sudoers ]; then
    if ! grep -Eq "$inc" /etc/sudoers; then
      printf '\n@includedir /etc/sudoers.d\n' >> /etc/sudoers
      visudo -c >/dev/null || die "/etc/sudoers didn't check out after adding @includedir; please fix it with visudo."
    fi
  elif ! { [ -f /usr/etc/sudoers ] && grep -Eq "$inc" /usr/etc/sudoers; }; then
    die "sudo doesn't read /etc/sudoers.d on this system; add '@includedir /etc/sudoers.d' to its sudoers file with visudo, then run the installer again."
  fi
  [ "$NO_START" = yes ] || systemctl daemon-reload
  ok "Service, user and sudo rule are in place"
}

firewall_hint() {
  local port; port="$(python3 -c 'import json;print(json.load(open("/etc/homelab/config.json")).get("port",8443))' 2>/dev/null || echo 8443)"
  if command -v ufw >/dev/null && [[ "$(ufw status 2>/dev/null)" == *"Status: active"* ]]; then
    FW_HINT="ufw is on: allow Home Lab with  sudo ufw allow $port/tcp"
  elif command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
    FW_HINT="firewalld is on: allow Home Lab with  sudo firewall-cmd --permanent --add-port=$port/tcp && sudo firewall-cmd --reload"
  fi
  if [ -n "$FW_HINT" ] && [ "$UI" != fancy ]; then warn "$FW_HINT"; fi
}

restart_homelab() { # and wait until it really answers
  local port _
  systemctl restart homelab.service || die "Home Lab didn't start. See why:  journalctl -u homelab -n 50"
  port="$("$PY" -c 'import json;print(json.load(open("/etc/homelab/config.json")).get("port",8443))' 2>/dev/null || echo 8443)"
  for _ in $(seq 1 50); do
    if curl -sko /dev/null --max-time 3 "https://127.0.0.1:$port/login"; then return 0; fi
    systemctl is-active --quiet homelab.service || [ "$(systemctl is-active homelab.service)" = activating ] || break
    sleep 0.5
  done
  # listening on one address only (config: listen) can't be checked from here
  systemctl is-active --quiet homelab.service || die "Home Lab stopped right after starting. See why:  journalctl -u homelab -n 50"
  warn "Home Lab started but doesn't answer on port $port yet"
}

run_setup() {
  if [ -f /etc/homelab/config.json ]; then
    if [ "$UI" = fancy ]; then
      step "Restarting Home Lab" restart_homelab
      return
    fi
    if [ "$NO_START" = no ]; then restart_homelab; ok "Home Lab restarted"; fi
    /usr/local/bin/homelab info || true
    return
  fi
  if [ -n "${HOMELAB_USER:-}" ] && [ -n "${HOMELAB_PASSWORD:-}" ]; then
    printf '%s\n' "$HOMELAB_PASSWORD" | /usr/local/bin/homelab setup --yes --user "$HOMELAB_USER" --password-stdin \
      --port "${HOMELAB_PORT:-8443}" --data-dir "${HOMELAB_DATA:-/srv/homelab}"
  elif [ "$UI" = fancy ]; then
    printf '\e[?25h' >&3
    CUR_STEP="Setup"
    HOMELAB_TUI=1 /usr/local/bin/homelab setup </dev/tty
  elif [ -r /dev/tty ] && [ "$ASSUME_YES" = no ]; then
    echo; /usr/local/bin/homelab setup </dev/tty
  else
    echo; say "Installed. Finish with:  sudo homelab setup"
  fi
}

# ---------------------------------------------------------- uninstall ----
uninstall() {
  say "Removing Home Lab"
  if [ "$PURGE" = yes ]; then
    confirm "Also delete its settings, logins and every App Store app with its data?" || PURGE=no
  fi
  if [ -d /run/systemd/system ]; then
    systemctl disable --now homelab.service >/dev/null 2>&1 || true
  fi
  rm -f /etc/systemd/system/homelab.service /etc/sudoers.d/homelab /usr/local/bin/homelab
  rm -rf "${PREFIX:?}"
  if [ "$PURGE" = yes ]; then
    if command -v docker >/dev/null; then
      docker ps -aq --filter label=homelab.managed=true | xargs -r docker rm -f >/dev/null || true
    fi
    rm -rf /etc/homelab /var/lib/homelab
    userdel homelab >/dev/null 2>&1 || true
    ok "Removed everything (your shared data folder was left alone)"
  else
    ok "Removed. Settings stay in /etc/homelab and app data in /var/lib/homelab; App Store apps keep running in Docker."
  fi
  [ -d /run/systemd/system ] && systemctl daemon-reload || true
}

# --------------------------------------------------------------- main ----
if [ "$MODE" = uninstall ]; then uninstall; exit 0; fi
if [ "$NO_START" = no ] && [ ! -d /run/systemd/system ]; then
  die "Home Lab needs a system running systemd (most distributions do; WSL and some containers don't)."
fi
case "$FAMILY" in unknown) warn "$DISTRO isn't one I know; trying anyway." ;; esac

if [ "$MODE" = docker ]; then
  install_docker
  [ "$NO_START" = yes ] || systemctl restart homelab.service 2>/dev/null || true
  exit 0
fi

get_files() { fetch_source; install_files; }
docker_group() { command -v docker >/dev/null && getent group docker >/dev/null && usermod -aG docker homelab || true; }

if [ "$UI" = fancy ]; then
  if [ "$MODE" = install ] && [ ! -f /etc/homelab/config.json ]; then
    banner "Installer"
    welcome
  else
    banner "Update"
  fi
  STEP_TOTAL=4
  if [ "$MODE" = install ] && [ "$DOCKER" = yes ]; then STEP_TOTAL=5; fi
  if [ -f /etc/homelab/config.json ]; then STEP_TOTAL=$((STEP_TOTAL + 1)); fi
else
  echo "${c_bold}Home Lab${c_off} ${c_dim}· $DISTRO${c_off}"
fi
step "Installing what Home Lab needs" install_deps
step "Copying Home Lab to $PREFIX" get_files
step "Setting up its own Python" install_python
step "Creating its service and user" setup_system
if [ "$MODE" = install ] && [ "$DOCKER" = yes ]; then step "Installing Docker for the App Store" install_docker; fi
if [ "$MODE" = update ]; then docker_group; fi
if [ "$UI" = fancy ] && [ ! -f /etc/homelab/config.json ]; then
  ui "" "  ${k_b}A few questions${k_off}"
  wrap 2 "  ${k_dim}" "Press Enter to take the suggested answer.${k_off}"
fi
run_setup
firewall_hint
if [ "$UI" = fancy ]; then
  summary
else
  echo
  ok "All done. Open Home Lab in your browser at the address above (accept the certificate warning once)."
fi
