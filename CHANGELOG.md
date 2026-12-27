# Changelog

## 1.1.1

Update a server with `sudo homelab update`. The Android download is a debug build signed with a new key each time:
uninstall the old Home Lab app first, then install this one and connect again.

- Windows and Linux apps: a download started from an app's own window (File Browser) no longer leaves a blank window
- The installer has the new look: the logo, a level meter for the steps, a line on what each question is for, and a
  clearer card at the end. It works in narrow windows and on a plain console
- The installer and `homelab update` say "ready" only once the dashboard really answers, and setup notices when the
  port is already taken

## 1.1.0

Update a server with `sudo homelab update`. The Android download is a debug build signed with a new key each time:
uninstall the old Home Lab app first, then install this one and connect again.

- New design in graphite and aluminium. The overview opens with a drawing of your server that shows live
  data: a display with the last hour of CPU, a bay per disk and a key per app that opens it
- One large chart on the overview; CPU, Memory, Temperature and Network beside it choose what it shows. Temperature has
  a full history chart for the first time
- The App Store has a front page: featured apps, then a shelf per category
- New sign-in page (it follows light and dark mode now) and a new Home Lab logo: an H built from two server towers.
  The Windows, Linux and Android apps get it too, with a connect screen to match
- App pages chart disk activity next to CPU and RAM
- Windows and Linux apps: a Downloads window (Ctrl+J) with progress, speed and time left, also on the taskbar button.
  Files go to your Downloads folder
- Fixed: charts show their values under the pointer again; byte scales no longer repeat a rounded number; a nearly
  full swap is pointed out; a new install says it has no history yet instead of drawing a dot

- JellyLab, Home Lab's own Jellyfin theme, is first in the App Store's theme list and the new Recommended look.
  It adds what the big streaming apps lack: Tonight (pick 30 min / 1 hour / 2 hours and see what fits and when
  you'll be done), done-by times and show progress on cards, Spoiler Shield for episodes you haven't reached,
  "Previously…" recaps, Ctrl+K quick jump, a live Lab Report of your watching, ambient light from the artwork and
  a per-person accent colour; plus a 3D spotlight and a Top 10 row. Five colours (Crimson, Ocean, Emerald,
  Violet, Amber). Themes can now bring a script: Home Lab adds the JavaScript Injector
  plugin for it and removes both again when you pick another theme (github.com/XyPeRNuB/JellyLab)
- Store apps can open at a path instead of their port (`"appUrls": {"jellyfin": "/jellyfin/"}` in config.json),
  so they open inside the desktop app's window when they sit behind the web server

- Light and dark mode: System (follows the device), Light or Dark, in the sidebar and in Settings
- The App Store has its own place: in the sidebar under Logs, and a Store button in the phone's top bar
  (the phone's tab bar now has Actions instead)

- Fixed: `homelab update --ref X` (and the piped installer) could install the folder it was started in instead of
  downloading the asked-for version

- GPU video conversion: media apps get the server's GPU; Jellyfin's hardware transcoding (VAAPI) is switched on for
  exactly the formats the GPU reports. Existing installs get it with Update
- The store window says where your data folder is inside the app (e.g. `/data` in Jellyfin)
- Fixed: the store window could jump to a blank area when a switch was tapped (phones especially)
- UI checks (`tests/ui/run.sh`): every page and control at desktop and phone sizes

- Uninstall any app from its page, including apps that were on the server before Home Lab (distro packages
  behind a service, Docker containers): "Uninstall the app" keeps its settings, "Clean uninstall" removes
  every trace (settings, data, cache, logs, volumes, image, service user) after you type its name. Media
  and shared folders are never touched; core system packages and SSH/Docker/Home Lab are refused. The App
  Store's Remove uses the same window
- Network speeds are shown in bits per second (Kbps, Mbps, Gbps); data amounts stay in bytes (MB, GB)

- Jellyfin themes & plugins in the App Store: 13 themes with previews, 2 icon packs and 26 plugins from
  awesome-jellyfin as on/off switches, plus a one-click Recommended set. Plugins come from their own
  repositories in the build for your Jellyfin version (checksum checked), with what they need; change
  them later from the same window

- Sign-in page for browsers with "Stay signed in for 30 days" (renewed while you use it), Sign out and
  Sign out everywhere; changing a password signs that login out of other browsers. The apps and scripts
  keep using HTTP Basic
- Graph lines end in a dot at the latest value; Network page shows live download and upload with their
  1-minute peak and average, and how each total splits into download and upload

## 1.0.0

First release.

- Overview with live tiles, 24-hour charts, processor, memory and disks
- Apps with per-app pages: live CPU/RAM, disk activity, processes, details and logs
- App Store with 70 apps in Docker, each with its own logo: install, update, remove, generated passwords, free ports
- Choose the version of an app when installing it, or switch later; every app's login shown in one place
- Pick your own username and password when installing apps that support it (or let Home Lab make a strong one)
- 12 media tools (FFmpeg, yt-dlp, MediaInfo, MKVToolNix, HandBrake CLI…) installed with the distro's package manager
- Actions: all systemd services, start at boot, tasks, restart and shut down
- Network: live speed, traffic today / this month / last month / since install, 30 days, per interface
- Logs: the system journal with filters
- Settings: name, logins, app folders and IDs, power, certificate, Docker
- One-line installer for Debian, Ubuntu, Arch, Fedora, Rocky/Alma and openSUSE families, with its own
  screen on a terminal: steps with progress, the setup questions and a summary card
- Apps for Linux, Windows and Android with home/Tailscale switching and certificate pinning
