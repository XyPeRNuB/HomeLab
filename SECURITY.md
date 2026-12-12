# Security

Home Lab can control services and containers on a server, so security reports matter a lot.

**Please don't open a public issue for a vulnerability.** Use GitHub's
[private vulnerability reporting](https://github.com/XyPeRNuB/HomeLab/security/advisories/new)
instead. You'll get an answer within a week.

What's in scope: the web app and its API, the root helper (`lib/helper`), the installer, and the
device apps. How it's designed to be safe is described in the README's Security section.

Keeping your install safe:

- use a strong password and keep Home Lab off the open internet (use your home network or Tailscale),
- keep it updated: `sudo homelab update`,
- only install App Store apps you trust: they run with access to their folders and your data folder.
