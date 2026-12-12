# Contributing

Thanks for helping! Small, focused pull requests are easiest to review.

- **Apps**: see [docs/app-store.md](docs/app-store.md). Run `python3 scripts/check-catalog.py --images` before opening the PR.
- **Distros**: if the installer fails somewhere, open an issue with `cat /etc/os-release` and the installer output.
  To add a distro, extend the `case` blocks in `install.sh` and add its image to `tests/install/test-distros.sh`.
- **The page**: plain HTML/CSS/JS in `server/static`, no build step. Keep it fast, keyboard-friendly and readable on a phone.
- **The server**: `server/main.py` (FastAPI). Anything that needs root goes in `lib/helper`, which must validate every argument.

Before pushing:

```sh
python3 -m py_compile server/main.py server/serve.py lib/helper bin/homelab
python3 scripts/check-catalog.py
shellcheck -S warning install.sh tests/install/*.sh
tests/install/test-distros.sh debian:13    # needs Docker
```

CI runs these plus the install test on every supported distro and the App Store end-to-end test.

By contributing you agree your work is released under the [MIT license](LICENSE).
