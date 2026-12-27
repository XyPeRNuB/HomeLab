<div align="center">

<img src="docs/logo.png" width="128" height="128" alt="Home Lab logo">

# Home Lab

**A dashboard and one-click app store for your Linux home server.**

Live stats, your services and containers, 70 apps to install in a click,
network traffic, logs and power, in one fast, good-looking page, in dark or light. For every distro.

[![CI](https://github.com/XyPeRNuB/HomeLab/actions/workflows/ci.yml/badge.svg)](https://github.com/XyPeRNuB/HomeLab/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-8b8aff.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/XyPeRNuB/HomeLab?color=00a888)](https://github.com/XyPeRNuB/HomeLab/releases)

[Install](#install) · [Features](#features) · [App Store](#app-store) · [Apps for your devices](#apps-for-your-devices) · [Configuration](docs/configuration.md) · [FAQ](#faq)

<img src="docs/screenshots/overview.png" alt="Home Lab overview page" width="900">

<sub>Dark and light themes: <a href="docs/screenshots/overview-light.png">see the light one</a></sub>

</div>

## Install

On the server, as a user with sudo:

```sh
curl -fsSL https://raw.githubusercontent.com/XyPeRNuB/HomeLab/main/install.sh | sudo bash
```

The installer:

1. installs what it needs with your distro's package manager (Python, OpenSSL, sudo, and Docker for the App Store),
2. sets Home Lab up in `/opt/homelab` with its own Python environment (your system Python stays untouched),
3. asks for a username, password, port and a folder for your media and downloads,
4. makes its own HTTPS certificate and starts the `homelab` service.

At the end it prints the addresses to open, like `https://192.168.1.20:8443`. Your browser warns
about the certificate once, because Home Lab made it itself; that's expected.

<p align="center"><img src="docs/screenshots/installer.png" alt="The Home Lab installer in a terminal" width="720"></p>

<details>
<summary>Other ways to install</summary>

```sh
# from a clone (e.g. to try a branch)
git clone https://github.com/XyPeRNuB/HomeLab && cd HomeLab && sudo ./install.sh

# without Docker (no App Store); add it later with: sudo homelab install-docker
curl -fsSL https://raw.githubusercontent.com/XyPeRNuB/HomeLab/main/install.sh | sudo bash -s -- --no-docker

# no questions (automation): set the first login with environment variables
curl -fsSL https://raw.githubusercontent.com/XyPeRNuB/HomeLab/main/install.sh \
  | sudo HOMELAB_USER=admin HOMELAB_PASSWORD='change-me-please' HOMELAB_DATA=/srv/media bash
```
</details>

### Supported systems

Anything with **systemd** and **Python 3.9+** (installed for you where the distro has it). Tested on every change:

| Family | Tested on |
|---|---|
| Debian | Debian 12, Debian 13 |
| Ubuntu | Ubuntu 22.04 LTS, Ubuntu 24.04 LTS (and Mint, Pop!_OS, Zorin…) |
| Arch | Arch Linux (and Manjaro, EndeavourOS, CachyOS, Garuda…) |
| Fedora | Fedora (latest) |
| RHEL | Rocky Linux 9, AlmaLinux 9 (RHEL 9 and CentOS Stream work the same way) |
| openSUSE | Tumbleweed, Leap 15.6 |

Tested on x86-64. Nothing in Home Lab itself is tied to x86, so ARM64 boards (Raspberry Pi 4/5) should work, but they aren't tested yet, and a few App Store images are x86-64 only.

## Features

**Overview** · a strip with your server, how many apps are running, disk space and uptime; tiles for
CPU, memory, temperature and network, each with its details and a sparkline; 24-hour history charts with
hover read-outs; per-core load; memory, swap and disks. A status pill at the top says *System operational*,
or turns red when an app has failed or the server can't be reached.

**Apps** · every service and container you care about with status, uptime and memory. Click
one for its own page: live CPU and RAM charts, disk activity, processes, details, memory
breakdown, live logs, and Open, Restart, Stop or Start. **Uninstall** works for every app, also ones that
were on the server before Home Lab (a distro package behind a service, or a Docker container): *Uninstall
the app* removes the program and keeps its settings for next time; *Clean uninstall* also removes its
settings, data, cache, logs, volumes, image and service user. The window lists exactly what goes first,
asks you to type the app's name for a clean uninstall, and never touches media or shared folders. Home Lab
won't remove core system packages or anything the server needs to run (SSH, Docker, Home Lab itself).

**App Store** · its own place in the menu (and a Store button at the top on phones). 70 self-hosted apps
in 13 categories, searchable, each with its own logo. One click installs the app in
Docker with its folders, owner, time zone, generated passwords and a free port, and tells you
how to log in. Pick an older version if the newest has a problem, or switch versions later.
Update and remove are one click too; settings survive a reinstall. Plus 12
**media tools** (FFmpeg, yt-dlp, MediaInfo…) installed on the server itself, no Docker needed.

**Actions** · all systemd services on the server, searchable: start, stop, restart, start at
boot, show in Apps, jump to their logs. Your own task buttons (a backup, a sync). Restart or shut
down the server, with a typed confirmation.

**Network** · like Swizzin's network widget, and then some: live download and upload speed (in Mbps,
like hosting providers quote it),
traffic today, this month, last month and since install, a 30-day chart, a monthly table and
every interface with its addresses.

**Logs** · the system journal with filters by service, level and text, live.

**Settings** · server name, logins, the shared data folder, user/group IDs and time zone for
apps, power options, the HTTPS certificate fingerprint, Docker status.

**Look** · dark (graphite) and light (aluminium) themes: *System* follows your device, or pick Light or Dark in the menu
or in Settings; charts follow the theme. On phones: a tab bar (Overview, Apps, Network, Actions, More)
and a Store button at the top.

Also: <kbd>Ctrl</kbd>+<kbd>K</kbd> search for any page, app or action · keyboard shortcuts
<kbd>1</kbd>–<kbd>6</kbd> and <kbd>/</kbd> for the store · a collapsible sidebar · installable as a web app.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/store.png" alt="App Store"><br><b>App Store</b> · 70 apps, each with its own logo, with featured apps, shelves by category and search</td>
<td width="50%"><img src="docs/screenshots/jellyfin-extras.png" alt="Jellyfin themes and plugins"><br><b>Jellyfin</b> · themes and plugins as switches, installed with it</td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/app.png" alt="An app's page"><br><b>App page</b> · live CPU, RAM and disk, its login with Copy buttons, Open, Restart, Stop, Update, Uninstall</td>
<td width="50%"><img src="docs/screenshots/uninstall.png" alt="Uninstall"><br><b>Uninstall</b> · keep the settings, or a clean uninstall that lists everything it removes</td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/overview-light.png" alt="Light theme"><br><b>Light theme</b> · or follow your device</td>
<td width="50%"><img src="docs/screenshots/store-tools.png" alt="Media tools"><br><b>Media tools</b> · FFmpeg, yt-dlp, MediaInfo and more, installed with your package manager</td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/network.png" alt="Network"><br><b>Network</b> · live speed, today, this month and since install, 30-day chart</td>
<td width="50%"><img src="docs/screenshots/actions.png" alt="Actions"><br><b>Actions</b> · every service: start, stop, restart, start at boot; tasks and power</td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/search.png" alt="Search"><br><b>Ctrl+K</b> · jump to any page, app or action</td>
<td width="50%"><img src="docs/screenshots/installer.png" alt="Installer"><br><b>Installer</b> · its own screen: steps, questions, a summary card</td>
</tr>
</table>

<p align="center"><img src="docs/screenshots/phone.png" alt="Home Lab on a phone" width="760"><br><sub>On a phone: the overview, your apps (light theme), and an installed app</sub></p>

## App Store

| Category | Apps |
|---|---|
| Media | Jellyfin, Plex, Emby, Navidrome, Audiobookshelf, Tautulli, PhotoPrism, Jellyseerr, Ombi |
| Downloads | qBittorrent, Transmission, Deluge, SABnzbd, NZBGet, JDownloader 2, autobrr, FlareSolverr |
| Media management | Sonarr, Radarr, Lidarr, Prowlarr, Bazarr, Jackett, Mylar3, LazyLibrarian |
| Books | Kavita, Komga, Calibre-Web |
| Files & sync | Nextcloud, Syncthing, File Browser, Duplicati, Resilio Sync, PairDrop |
| Productivity | Mealie, grocy, FreshRSS, Memos, linkding, Vikunja, Stirling PDF, Trilium Notes, DokuWiki |
| Utilities | IT Tools, Excalidraw, SearXNG, changedetection.io, PrivateBin, LibreSpeed, Firefox, HandBrake, MKVToolNix |
| Dashboards | Homarr, Heimdall, Dashy, Flame |
| Monitoring | Uptime Kuma, Glances, Dozzle, Portainer, ntfy, Gotify |
| Development | code-server, Gitea, n8n, Node-RED |
| Home automation | Home Assistant, ESPHome |
| Network | DuckDNS |
| Games | Minecraft server |
| Media tools | FFmpeg, MediaInfo, MKVToolNix (CLI), yt-dlp, HandBrake CLI, SoX, FLAC, LAME, Opus tools, ImageMagick, ExifTool, AtomicParsley |

Media tools are command-line programs, installed with your distro's own package manager (apt,
pacman, dnf or zypper; EPEL is added on Rocky/Alma). yt-dlp comes from its official releases with
the checksum checked, because distro versions are too old to work. Home Lab only removes tools it
installed, and never when that would take other packages with it. A few aren't packaged for every
distro (HandBrake CLI is Debian/Ubuntu/Arch only); the store says so.

**Jellyfin themes & plugins.** Jellyfin's store window has a *Themes & plugins* panel: our own
[JellyLab](https://github.com/XyPeRNuB/JellyLab) theme (Tonight, Spoiler Shield, recaps, live watch stats, 3D spotlight, five colours) plus 13 more
with previews (Nebula, ElegantFin, Abyss, Scyfin, Ultrachromic, Catppuccin, Netflin, …), two icon packs
and 26 plugins as on/off switches (Jellyfin Enhanced, Intro Skipper, Featured carousel, Home Screen
Sections, AniList, Ani-Sync, SmartLists, Playback Reporting, …), picked from
[awesome-jellyfin](https://github.com/awesome-jellyfin/awesome-jellyfin) and checked on Jellyfin 12.
*Recommended* turns on a good set in one click. Home Lab downloads each plugin from its own repository
in the build that matches your Jellyfin version, checks it against the repository's checksum, brings
along the plugins it needs (such as File Transformation) and adds the repositories to Jellyfin so they
keep updating. Change your mind later from the same window: Jellyfin restarts once, and only plugins
Home Lab added are ever removed. Theme previews load from the theme authors' GitHub pages when you open
Jellyfin's window (the rest of the dashboard loads nothing from the internet). The list lives in [`server/extras/jellyfin.json`](server/extras/jellyfin.json).

**GPU video conversion.** When the server has a GPU (`/dev/dri`: Intel, AMD), Jellyfin, Plex, Emby, PhotoPrism and
HandBrake get it. For Jellyfin, Home Lab asks the GPU which formats it can decode and encode and switches on VAAPI
transcoding for exactly those, so playing a file your phone can't play directly uses the GPU instead of every CPU core
(measured on an i3-1005G1: 64 s of CPU → 1.9 s for 30 s of 10-bit HEVC). Apps installed earlier get it with Update.

Apps run in Docker, so they work the same on every distro. Each gets its own settings folder
in `/var/lib/homelab/apps/<app>`; media, download and file apps also see your **shared data
folder** (chosen at setup, e.g. `/srv/media`) at `/data`, so Sonarr, qBittorrent and Jellyfin
all see the same files.

Want another app? It's one entry in [`server/catalog.json`](server/catalog.json): see
[Adding an app](docs/app-store.md). CI checks every image against its registry.

## Apps for your devices

Home Lab works in any browser. There are also apps that remember your server, sign you in, and
switch between your home address and [Tailscale](https://tailscale.com) by themselves:

| Platform | Download |
|---|---|
| Linux | `.AppImage` (any distro), `.pacman` (Arch), `.deb` (Debian/Ubuntu) |
| Windows | installer or portable `.exe` |
| Android | `.apk` |

Get them from [Releases](https://github.com/XyPeRNuB/HomeLab/releases). The first time,
the app shows your server's certificate fingerprint: compare it with `homelab info` and trust it.
From then on it only accepts that certificate.

## Use it away from home

Install [Tailscale](https://tailscale.com/download) on the server and your devices (same account).
Home Lab is then reachable at the server's Tailscale address, e.g. `https://100.101.102.103:8443`,
from anywhere. Don't forward the port on your router.

## Commands

```text
sudo homelab setup             first-time setup (or run it again to change things)
sudo homelab passwd [NAME]     add a login or change a password
sudo homelab remove-user NAME  remove a login
sudo homelab edit              edit the settings file, then check it and restart
sudo homelab install-docker    add Docker for the App Store
sudo homelab update            update to the latest version (keeps everything)
sudo homelab uninstall         remove it (--purge also removes settings and app data)
     homelab info              addresses, logins and certificate fingerprint
     homelab status            is it running?
```

## Security

- Home Lab runs as its own unprivileged `homelab` user and serves **HTTPS** with its own login
  (scrypt password hashes; 10 wrong tries in 10 minutes locks that address out for 10 minutes).
  Browsers sign in on a sign-in page and get an HttpOnly, Secure session cookie: 12 hours, or 30 days
  with "stay signed in". Only a hash of each session is stored, and changing a password ends that
  login's other sessions. The apps and scripts use HTTP Basic.
- Anything that needs root goes through one small helper (`/opt/homelab/helper`), the only thing
  the sudo rule allows. It checks every request: valid service names only, never the system's own
  units (dbus, journald, logind…), whitelisted settings only, no system folders as data folders,
  and only the media tools listed in its own `tools.json`.
- Changes need a custom header the browser only sends from Home Lab's own page (CSRF protection).
- With Docker installed the `homelab` user is in the `docker` group, which can control
  containers; that's root-level power. Use a strong password, and reach Home Lab only from your
  home network or Tailscale.

Found a problem? See [SECURITY.md](SECURITY.md).

## FAQ

<details><summary><b>How is this different from Swizzin, CasaOS or Cockpit?</b></summary>

Swizzin installs apps natively and only on Debian/Ubuntu; Home Lab runs on most distros and puts
apps in Docker so they behave the same everywhere. CasaOS is an app store first; Cockpit is a
system admin console. Home Lab sits in between: live stats, service control, network traffic and
logs, plus a curated app store with sensible defaults, in one light Python service.
</details>

<details><summary><b>Can I use my existing services and containers?</b></summary>

Yes. Setup finds common services (Jellyfin, Samba, SSH, Tailscale, nginx…) and your existing Docker
containers and shows them in Apps. Pin any other service with the star on the Actions page.
</details>

<details><summary><b>Which port does it use? Can I change it?</b></summary>

8443 by default. Run `sudo homelab setup` again to change it. If a firewall (ufw/firewalld) is on,
the installer prints the command to open the port.
</details>

<details><summary><b>Where are my files?</b></summary>

Settings: `/etc/homelab/config.json` · state and app settings: `/var/lib/homelab` · program:
`/opt/homelab` · your shared data folder: whatever you chose (default `/srv/homelab`).
</details>

<details><summary><b>Something isn't working</b></summary>

`homelab status`, then `journalctl -u homelab -n 100`. App problems: open the app's page in
Home Lab and read its logs. Still stuck? [Open an issue](https://github.com/XyPeRNuB/HomeLab/issues).
</details>

## Development

```sh
git clone https://github.com/XyPeRNuB/HomeLab && cd HomeLab
python3 -m venv .venv && .venv/bin/pip install fastapi uvicorn
python3 scripts/check-catalog.py            # catalog structure (add --images to ask the registries)
tests/install/test-distros.sh debian:13     # install + API checks in a fresh container (needs Docker)
tests/install/store-e2e.sh                  # App Store end to end in Docker-in-Docker
tests/ui/run.sh                             # every page and control at desktop and phone size (Playwright)
tests/install/gpu-e2e.sh                    # GPU passthrough + Jellyfin VAAPI, on a machine with /dev/dri
python3 tests/unit/test_gpu.py              # reading GPU capabilities from vainfo
```

No build step: the page is plain HTML, CSS and JavaScript in `server/static`. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Fonts, icons and the logo's Debian swirl are credited in [THIRD_PARTY.md](THIRD_PARTY.md).
Home Lab isn't affiliated with any of the apps in its store; each is its own project.
