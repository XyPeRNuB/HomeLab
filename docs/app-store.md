# Adding an app to the App Store

Apps live in [`server/catalog.json`](../server/catalog.json). Each is one entry:

```json
{
  "id": "jellyfin",
  "name": "Jellyfin",
  "category": "Media",
  "description": "Free media server for your movies, shows and music.",
  "website": "https://jellyfin.org",
  "icon": "film",
  "image": "lscr.io/linuxserver/jellyfin:latest",
  "web": 8096,
  "ports": [{ "container": 8096, "host": 8096, "proto": "tcp" }],
  "volumes": ["/config"],
  "data": "/data",
  "lsio": true,
  "notes": "Add libraries from /data in the setup wizard."
}
```

| Field | Meaning |
|---|---|
| `id` | lowercase letters, digits and dashes; the container is `homelab-<id>` |
| `web` | container port of the web page (`null` for apps without one) |
| `scheme`, `path` | `https` if the app only serves HTTPS; the URL path to open (default `/`) |
| `ports` | ports to publish. `host` is the default; if it's taken, the next free one is used |
| `volumes` | container paths to keep. Each gets a folder under `/var/lib/homelab/apps/<id>/` |
| `data`, `dataReadOnly` | where the shared data folder is mounted in the container |
| `lsio` | adds `PUID`, `PGID` and `TZ` (images from linuxserver.io and others that read them) |
| `env` | more environment; `{puid}`, `{pgid}`, `{tz}` are filled in |
| `secrets` | generated at install and shown on the app's page: `{"ADMIN_PASSWORD": "password"}` (`password`, `hex64`, `base64`) |
| `inputs` | asked for at install: `[{"env": "TOKEN", "label": "Your token", "secret": true, "required": true}]`, or `"type": "accept"` for a checkbox |
| `user` | run as `PUID:PGID` |
| `owner` | `uid:gid` that must own the app's folders, for images that run as a fixed user |
| `network` | `"host"` for apps that need the server's own network (discovery, many ports) |
| `samePort` | for apps that break when the web port is remapped: keeps both sides equal and sets this env var to it |
| `dockerSocket` | mount the Docker socket read-only (monitoring tools); the store warns the user |
| `pid` | `"host"` to see the server's processes |
| `command` | override the container command |
| `notes` | first-login hints, shown after install and on the app's page |
| `login` | what to show as the login: `{"user": "admin", "password": "SECRET_NAME"}` (a generated secret) or `{"user": "admin", "default": "admin"}` (the app's own default, shown with a reminder to change it). Add `"custom": true` to let people type their own password at install (empty = generated), and `"userEnv": "ENV_NAME"` or `"userInFiles": true` (files use `{LOGIN_USER}`) when the username can be chosen too |
| `files` | starting settings written before the first start, only if the file doesn't exist yet: `[{"volume": "/config", "path": "app/app.conf", "lines": [...]}]`. Lines may use `{SECRET}` or `{SECRET\|qbt_pbkdf2}` (qBittorrent's password hash) |
| `logSecrets` | for apps that print their first password only in the log: `{"NAME": "regex with (one group)"}`; Home Lab reads it once after installing and keeps it |
| `hiddenSecrets` | generated values that aren't for people (encryption keys): kept, but not shown on the app's page |
| `logo` | the logo's name in [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) when it isn't the `id` (e.g. `mylar-3`, or `jackett-light` for a light version) |
| `logoBg` | `"light"` puts a dark logo that has no light version on a light tile |

Versions: the install window lists the image's releases, read from its registry, starting at the
one the catalog's tag (usually `latest`) points to. A numbered tag (`"1"`) keeps to that series and a
variant (`latest-full`) to that variant. The catalog's tag stays the recommended choice.

Rules of thumb:

- Prefer images that run as a normal user and read `PUID`/`PGID`, like [linuxserver.io](https://www.linuxserver.io)'s.
- Pick a default `host` port no other entry uses (the checker enforces it) and never 8443.
- Single-container apps only. Apps that need a separate database aren't a good fit yet.
- Show how to log in: generate the password with `secrets` and point `login` at it, or give the default in `login`.

Every app shows its own logo. Fetch it into `server/static/logos/` (bundled, so the page never
loads anything from the internet), then look at it on the dark background:

```sh
python3 scripts/fetch-logos.py   # downloads logos that are missing (Pillow shrinks big PNGs)
```

If it's hard to see, use the collection's `-light` version in `logo`, or set `logoBg`.

Check your entry:

```sh
python3 scripts/check-catalog.py            # structure
python3 scripts/check-catalog.py --images   # also: image exists for linux/amd64, ports match its EXPOSE
```

Then try it for real: `tests/install/store-e2e.sh` installs a few apps in Docker-in-Docker; add
yours to the list in `tests/install/store-checks.sh` to include it.

## Adding a media tool

Command-line tools live in [`server/tools.json`](../server/tools.json). They aren't Docker apps:
the root helper installs them with the distro's package manager, so each needs the package name
for every distro family that has it (leave a family out if it isn't packaged there):

```json
{
  "id": "mediainfo",
  "name": "MediaInfo",
  "description": "Shows what's inside a media file: codecs, resolution, bitrate, audio tracks and subtitles.",
  "website": "https://mediaarea.net/MediaInfo",
  "icon": "info",
  "bins": ["mediainfo"],
  "version": ["--Version"],
  "usage": "mediainfo movie.mkv",
  "packages": {"debian": ["mediainfo"], "arch": ["mediainfo"], "fedora": ["mediainfo"], "rhel": ["mediainfo"], "suse": ["mediainfo"]}
}
```

| Field | Meaning |
|---|---|
| `bins` | the command(s) it installs; how Home Lab tells whether it's there |
| `version` | arguments that print its version |
| `packages` | per family (`debian`, `arch`, `fedora`, `rhel`, `suse`): package names to try in order, the first one the repositories have wins. A distro's own ID (e.g. `opensuse-leap`) overrides its family |
| `binary` | instead of `packages`: an official release download (`url` with `{asset}`, `sums` with SHA-256 checksums, `assets` per processor, `dest` in `/usr/local/bin`) |
| `note`, `notes` | a hint for everyone, and per family (e.g. Fedora's FFmpeg lacks some codecs) |
| `logo`, `logoBg` | as for apps; tools only get a logo when `logo` names one |

`rhel` covers Rocky, Alma and RHEL; the helper adds EPEL there first. Then check it on every distro:

```sh
python3 scripts/check-catalog.py
TOOLS=all tests/install/test-distros.sh   # installs, runs and removes every tool on 10 distros
```

## Themes and plugins for an app (Jellyfin)

An app can offer extras with `"extras": "<name>"` in its catalog entry, which points to
`server/extras/<name>.json`. Only Jellyfin has one so far:

- `repositories`: plugin repositories (`id`, `name`, https `url`). `official` is always kept first in
  Jellyfin's list.
- `themes`: `id`, `name`, `author`, `website`, `description`, `preview` (https image) and `variants`
  (`id`, `name`, `css`). The CSS may only be `@import url(https://…);` lines; it goes between two marker
  lines in Jellyfin's Custom CSS, so CSS a person wrote there themselves is kept.
- `addons`: like a theme with one `css`, switched on next to any theme (icon packs).
- `plugins`: `id`, `name`, `group`, `repo`, `guid` (as in the repository's manifest), `description`,
  `website`, optional `requires` (other plugin ids, added automatically) and `hidden` for helpers that
  are only added as a requirement. `note` shows a hint when the plugin is on.
- `recommended`: what the *Recommended* button picks; new installs start with it.
- `readyLog`: a line the app logs once it's started. Jellyfin rewrites its repository list on its first
  start, so Home Lab waits for this line and adds the repositories again.

The root helper (`helper extras APP VERSION`) does the work while the app is stopped: for each plugin
it takes the newest build whose `targetAbi` isn't newer than the app's version, checks the zip against
the repository's MD5 checksum, unpacks it safely into `config/data/plugins/<Name>_<version>`, and writes
`meta.json`. It records what it added in `/var/lib/homelab/apps/<app>/extras.json` and only ever
removes those. `scripts/check-catalog.py` checks the file.
