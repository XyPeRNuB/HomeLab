# Third-party material

Home Lab includes the following, under their own licenses:

| What | Where | License |
|---|---|---|
| [Geist and Geist Mono](https://github.com/vercel/geist-font) fonts | `server/static/Geist.woff2`, `GeistMono.woff2` | SIL Open Font License 1.1 (`server/static/fonts-LICENSE.txt`) |
| [Inter](https://rsms.me/inter/) font | `clients/` (connect screen of the apps) | SIL Open Font License 1.1 |
| Icons drawn after [Lucide](https://lucide.dev) | `server/static/index.html` (SVG symbols) | ISC License, © Lucide Contributors |
| [FastAPI](https://fastapi.tiangolo.com), [Uvicorn](https://www.uvicorn.org) | installed from PyPI at install time | MIT, BSD-3-Clause |
| App logos from [dashboard-icons](https://github.com/homarr-labs/dashboard-icons) | `server/static/logos/` | Apache License 2.0 (the collection); each logo is a trademark of its own project |
| FFmpeg logo from [Simple Icons](https://simpleicons.org) | `server/static/logos/ffmpeg.svg` | CC0 1.0 (the icon data); the logo is FFmpeg's trademark |

The icon of the Windows, Linux and Android apps (and `docs/classic/`) contains a version of the Debian swirl, the
[Debian Open Use Logo](https://www.debian.org/logos/), © Software in the Public Interest, Inc.
Home Lab is not affiliated with or endorsed by the Debian project.

Jellyfin themes and plugins offered in the App Store (`server/extras/jellyfin.json`) were picked with the help of
[awesome-jellyfin](https://github.com/awesome-jellyfin/awesome-jellyfin). None of them is included: a theme is an
`@import` of its author's CSS, previews load from the author's repository, and plugins download from their own
repositories when you choose them. Each keeps its own license and belongs to its authors.

Apps in the App Store are separate projects run from their own Docker images; Home Lab
doesn't ship or modify them. Each keeps its own license. Their logos are shown only to identify each app; Home Lab
isn't affiliated with or endorsed by any of them.

## Lucide (ISC License)

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT).
All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any purpose with or
without fee is hereby granted, provided that the above copyright notice and this permission
notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS
SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE
AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT,
NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.

The interface was designed with the help of [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky
([@heydamir](https://x.com/heydamir)), CC BY 4.0. Nothing from it is included here.
