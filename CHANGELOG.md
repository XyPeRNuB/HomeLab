# Changelog

## Unreleased

- Jellyfin themes & plugins in the App Store: 13 themes with previews, 2 icon packs and 26 plugins from
  awesome-jellyfin as on/off switches, plus a one-click Recommended set. Plugins come from their own
  repositories in the build for your Jellyfin version (checksum checked), with what they need; change
  them later from the same window

- Sign-in page for browsers with "Stay signed in for 30 days" (renewed while you use it), Sign out and
  Sign out everywhere; changing a password signs that login out of other browsers. The apps and scripts
  keep using HTTP Basic
- Round gauges on the overview (CPU, memory, temperature), Memory & storage and app pages; glowing graph
  lines that end in a dot at the latest value
- Network page: speedometers for live download and upload, and download/upload split rings on the totals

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
