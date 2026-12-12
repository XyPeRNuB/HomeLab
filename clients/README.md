# Home Lab apps for your devices

The dashboard works in any browser. These apps add: remembering your server, signing in for you,
switching between your home address and Tailscale as you move, and **certificate pinning**: the
first time, the app shows your server's certificate fingerprint (compare it with `homelab info`);
after you trust it, the app accepts only that certificate.

| Folder | What | Build |
|---|---|---|
| `desktop/` | Electron app for Windows (installer, portable) and Linux (AppImage, pacman, deb) | `npm install && npx electron-builder --win --linux --x64` (Windows targets need Wine, e.g. the `electronuserland/builder:wine` image) |
| `android/` | Kotlin WebView app, Android 8+ | `./gradlew assembleDebug` (JDK 17, Android SDK); release signing via `HOMELAB_KEYSTORE*` env vars |

Both share the connect screen (`setup.html`; keep `android/app/src/main/assets/setup.html` identical to `desktop/setup.html`).

How they connect: both addresses are tried at once and the home one wins if it answers within
2.5 s; otherwise Tailscale. The password is sent only after the TLS handshake has matched the
pinned certificate. Saved passwords: encrypted with Windows DPAPI on Windows and the Android Keystore (AES-GCM) on
Android. On Linux, Electron's `safeStorage` uses your desktop's keyring (GNOME Keyring, KWallet)
when one is running; without a keyring the password is only obscured (base64) in
`~/.config/Home Lab/config.json`, readable by your user account.
