# Configuration

Home Lab keeps its settings in **`/etc/homelab/config.json`**. Most of it can be changed on the
Settings page; for the rest run `sudo homelab edit`, which opens the file and checks and applies
it when you close the editor. After editing by hand, run `sudo homelab apply`.

```json
{
  "name": "Home Lab",
  "listen": "0.0.0.0",
  "port": 8443,
  "users": { "alex": "scrypt$32768$8$1$…" },
  "tls": { "cert": "/etc/homelab/tls/cert.pem", "key": "/etc/homelab/tls/key.pem" },
  "disks": [ { "label": "System", "path": "/" }, { "label": "Media", "path": "/srv/media" } ],
  "apps": [
    { "id": "jellyfin", "name": "Jellyfin", "kind": "systemd", "target": "jellyfin", "about": "Movies and shows", "icon": "film", "url": "http://{host}:8096/" },
    { "id": "ssh", "name": "SSH", "kind": "systemd", "target": "sshd", "about": "Remote login", "icon": "shield", "noStop": true },
    { "id": "pihole", "name": "Pi-hole", "kind": "docker", "target": "pihole", "about": "Ad blocking", "icon": "shield" }
  ],
  "tasks": [
    { "id": "backup", "name": "Back up now", "about": "Copies my files to the USB disk", "unit": "my-backup.service", "icon": "archive" }
  ],
  "power": { "reboot": true, "shutdown": true },
  "store": { "dataDir": "/srv/media", "puid": 1000, "pgid": 1000, "tz": "Europe/London" },
  "network": { "exclude": [] }
}
```

| Key | What it does |
|---|---|
| `name` | Shown in the sidebar and the browser tab. |
| `listen`, `port` | Where Home Lab listens. `0.0.0.0` = every network; `8443` by default. |
| `users` | Logins. Never edit the hashes by hand: use `sudo homelab passwd NAME` or Settings › Logins. |
| `tls` | The HTTPS certificate. `sudo homelab setup` makes one; you can point these at your own (e.g. from Let's Encrypt or `tailscale cert`). |
| `disks` | Which mounts appear under Memory & storage. |
| `apps` | Services and containers you've added yourself (App Store apps are listed automatically). `kind` is `systemd` (`target` = service name) or `docker` (`target` = container name). `noStop: true` hides Stop for things you must never stop remotely. `url` adds an Open button; `{host}` becomes the address you opened Home Lab with, so it works at home and over Tailscale. |
| `tasks` | Buttons on the Actions page. Each starts a systemd unit (without waiting for it), so a task can be anything a service can run. |
| `power` | Whether the dashboard may restart or shut down the server. |
| `store.dataDir` | The shared data folder: media, download and file apps see it at `/data` (or the path the app needs). Not a system folder. |
| `store.puid`, `store.pgid` | The user and group the apps write files as. Setup uses yours. |
| `store.tz` | Time zone for the apps, e.g. `America/New_York`. |
| `network.exclude` | Interface name prefixes not to count in the traffic totals. VPNs (`tailscale`, `wg`, `tun`, `zt`) are never counted, because their traffic already goes over a real interface. |

Icons you can use: `film music tv down drive folder globe shield cloud network search captions
gamepad book image home code bell archive activity chart dashboard logs zap pen cpu package`.

## A task example

`/etc/systemd/system/my-backup.service`:

```ini
[Unit]
Description=Copy my files to the USB disk

[Service]
Type=oneshot
ExecStart=/usr/bin/rsync -a --delete /srv/media/photos/ /mnt/usb/photos/
```

then add `{"id": "backup", "name": "Back up photos", "unit": "my-backup.service", "icon": "archive"}`
to `tasks` and run `sudo homelab apply`. The Run button shows "Running…" while it works; its
output is in Logs (pick the service).

## Files

| Path | What |
|---|---|
| `/opt/homelab` | The program, its Python environment and the root helper |
| `/etc/homelab` | Settings and the HTTPS certificate (readable by root and the `homelab` user only) |
| `/var/lib/homelab` | History, traffic counters, App Store records |
| `/var/lib/homelab/apps/<app>` | Each App Store app's settings |
| `/etc/sudoers.d/homelab` | The one sudo rule: the `homelab` user may run `/opt/homelab/helper` |
| `/etc/systemd/system/homelab.service` | The service |
