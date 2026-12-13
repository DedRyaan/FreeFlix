<!--
  ____________________________________________________________________
 |  __   __  ___  ___  ___  _     ___  __  __                         |
 | | _| |  \| __|| __|| __|| |   |_ _| \ \/ /   PROJECTIONIST LOG     |
 | | _| | |/| _| | _| | _| | |__  | |   >  <    REEL: FF-010-Z        |
 | |_|  |_|\|___||___||_|  |____||___| /_/\_\   PORT: 127.0.0.1       |
 |____________________________________________________________________|

  You opened the raw README source!
  Easter Egg #0 unlocked: Try pressing Alt + Shift + Z on the Home screen
  even when no video player is open yet. Spoiler: it won't leave you empty-handed.
-->

<div align="center">

<a href="#-the-projection-booth-easter-eggs" title="Wait... why is this banner clickable?">
  <img src="docs/images/hero-banner.svg" alt="FreeFlix — High-Performance Rust & Tauri v2 Desktop Media Streaming App" width="100%" />
</a>

<br />

[![Release](https://img.shields.io/badge/Releases-Win_%7C_Linux_%7C_macOS_%7C_Android-E50914?style=for-the-badge&logo=github)](https://github.com/DedRyaan/FreeFlix/releases/latest)
[![Rust](https://img.shields.io/badge/Backend-Rust_1.x_+_Tauri_v2-F97316?style=for-the-badge&logo=rust&logoColor=white)](src-tauri/Cargo.toml)
[![React 19](https://img.shields.io/badge/Frontend-React_19_+_TypeScript-3B82F6?style=for-the-badge&logo=react&logoColor=white)](package.json)
[![Adblock](https://img.shields.io/badge/Shield-adblock_EasyList-22C55E?style=for-the-badge&logo=ublockorigin&logoColor=white)](src-tauri/src/adblock.rs)
[![DoH](https://img.shields.io/badge/DNS-1.1.1.1_DoH_+_Mirror_Failover-0EA5E9?style=for-the-badge)](#-what-makes-freeflix-fast--clean)
[![Reel 01](https://img.shields.io/badge/35mm-FF--010--Z-18181B?style=for-the-badge)](#-the-projection-booth-easter-eggs)

**A fast, reactive, ad-blocked cross-platform media streaming app built with Rust (`Tauri v2`, `axum`, `tokio`, `rusqlite`, `moka`) and `React 19 + TypeScript + Tailwind CSS`.**

[Download Latest Release](https://github.com/DedRyaan/FreeFlix/releases/latest) • [Architecture](#-architecture) • [Keyboard Shortcuts](#-keyboard-shortcuts) • [Build from Source](#-development--building) • [🎞️ Secret Reel](#-the-projection-booth-easter-eggs)

</div>

---

## ✨ What Makes FreeFlix Fast & Clean

- **Unified Netflix-Grade Player HUD:** Auto-fading overlay with Scrub Bar, `-10s` / `+10s` skip, Speed (`0.25x`–`2.0x`), Subtitles, Quality selector, in-player **Season & Episode drawer**, and live **Ranked Healthy Servers** latency pills.
- **Zero-Buffer Local Rust HLS Proxy (`axum`):** Rewrites `.m3u8` playlists through `http://127.0.0.1:<port>`, spoofs required upstream headers, strips CORS restrictions, and pre-fetches lookahead segments (`N+1` through `N+4`) into a configurable **64 MB RAM ring buffer**.
- **uBlock-Level Ad & Popup Shield (`adblock` + WebView2):** Embedded EasyList & EasyPrivacy filtering intercepts network requests inside both the Rust proxy and Windows WebView2 navigation hooks, while blocking `window.open` pop-unders and ad redirects.
- **Concurrent Stream Provider Racer:** Queries **PrimeWire**, **VidLink**, **VidSrc**, **VidCore**, and **VidFast** in parallel, scoring healthy responses by availability, HLS directness, and latency.
- **Dual Intro & Credits Auto-Skip:** Queries **TheIntroDB v3** and **IntroDB.app** concurrently for intro, recap, and end-credit windows, with automatic next-episode countdown and playback.
- **Zero-Crop Mini-PiP & System Tray Mode (`Alt+Shift+Z`):** Shrinks playback into an always-on-top frameless Mini-PiP window while hiding the main window to the system tray. Resizing locks directly to the video's native aspect ratio (`WindowEvent::Resized`) so there are **no black bars and no cropping**.
- **Built-in ISP / DNS Block Bypass (`DoH` + Mirror Failover + Local Tunnel):** Built-in **DNS-over-HTTPS** (`1.1.1.1` / `1.0.0.1` / `8.8.8.8`) inside Rust's `reqwest` client (`src-tauri/src/doh.rs`), automatic multi-mirror failover across upstream provider domains (`PrimeWire`, `VidSrc`, `VidLink`, `VidFast`, `VidCore`), and an instant **Bypass ISP / DoH Tunnel** mode (`http://127.0.0.1:<port>/tunnel`) for WebView iframes.
- **Zero-Setup Catalog (Pre-Installed TMDB + Keyless Fallback):** Official releases ship with TMDB baked in at compile time (`TMDB_API_KEY` secret), while local/source builds without a key automatically fall back to the keyless **Cinemeta** catalog + IMDB stream resolution (`src-tauri/src/tmdb.rs`). Users can still override with their own TMDB key anytime in **Settings**.
- **Instant Discovery & Local SQLite Persistence:** Full-bleed Hero Billboard, **Continue Watching** (with quick `i` details inspect & auto-save every 10s), **My Watchlist**, **PrimeWire DB** tab, debounced `250ms` search, `moka` TTL caching, and signed in-app auto-updates via GitHub Releases (`latest.json`).

---

## 🏗 Architecture

<div align="center">
  <img src="docs/images/architecture.svg" alt="FreeFlix Rust and React System Architecture" width="100%" />
</div>

### Core Modules

| Layer | File | Responsibility |
| :--- | :--- | :--- |
| **App Shell & PiP** | [`src-tauri/src/lib.rs`](src-tauri/src/lib.rs) | Tauri v2 setup, tray icon, single-instance focus/restore, `Alt+Shift+Z` global shortcut, aspect-locked `WindowEvent::Resized`, WebView2 ad-hook |
| **HLS Proxy** | [`src-tauri/src/proxy.rs`](src-tauri/src/proxy.rs) | `axum` local proxy, `.m3u8` rewriting, header injection, 64 MB `SegmentRingBuffer`, `N+1..N+4` lookahead pre-fetcher |
| **Adblock Engine** | [`src-tauri/src/adblock.rs`](src-tauri/src/adblock.rs) | Embedded `adblock` (`EasyList` + `EasyPrivacy`) request classifier & domain filter |
| **Stream Racer** | [`src-tauri/src/stream/mod.rs`](src-tauri/src/stream/mod.rs) | `StreamProvider` trait + `ProviderManager` racing PrimeWire, VidLink, VidSrc, VidCore & VidFast |
| **Intro / Credits** | [`src-tauri/src/intro.rs`](src-tauri/src/intro.rs) | Concurrent lookup against `api.theintrodb.org/v3/media` & `api.introdb.app/segments` |
| **Persistence** | [`src-tauri/src/db.rs`](src-tauri/src/db.rs) | SQLite migrations & queries (`watch_progress`, `watchlist`, `watch_history`, `app_settings`) |
| **Memory Cache** | [`src-tauri/src/cache.rs`](src-tauri/src/cache.rs) | `moka` async TTL caches for TMDB feeds, resolved streams, and segment windows |
| **Unified Player** | [`src/components/VideoPlayerModal.tsx`](src/components/VideoPlayerModal.tsx) | `hls.js` + cross-frame `<video>` bridge, Netflix HUD, episode drawer, auto-skip, Mini-PiP UI |

---

## 🎬 Player HUD & Aspect-Locked Mini-PiP

<div align="center">
  <img src="docs/images/player-pip-showcase.svg" alt="FreeFlix Unified Netflix HUD and Mini-PiP Mode" width="100%" />
</div>

---

## 🚀 Quick Start

### Install Pre-Built Releases (Windows, Linux, macOS, Android)

Download the build for your device from [**GitHub Releases (Latest)**](https://github.com/DedRyaan/FreeFlix/releases/latest):

| Platform | Package | Notes |
| :--- | :--- | :--- |
| **Windows (x64)** | `FreeFlix_*_x64-setup.exe` / `.msi` | Recommended `.exe` supports signed in-app auto-updates |
| **Linux (x64)** | `FreeFlix_*_amd64.AppImage` / `.deb` / `.rpm` | Built with WebKitGTK 4.1 + Ayatana tray support |
| **macOS (Universal)** | `FreeFlix_*_universal.dmg` / `.app.tar.gz` | Apple Silicon (`arm64`) + Intel (`x86_64`) universal binary |
| **Android (ARM64)** | `FreeFlix_android_arm64.apk` | Sideloadable APK with local Rust proxy cleartext permission |

Official release builds include TMDB pre-configured out of the box — just install, open, and stream. You can optionally add your own TMDB key or toggle ISP DoH Tunneling anytime in **Settings**.

---

## ⌨️ Keyboard Shortcuts

All player shortcuts work both in the main FreeFlix shell **and when focus is inside embedded stream frames** via the cross-frame keyboard bridge:

| Context | Shortcut | Action |
| :--- | :--- | :--- |
| **System-Wide** | `Alt + Shift + Z` | Toggle **Mini-PiP + Tray Mode** (works globally!) |
| **Navigation** | `Ctrl + K` or `/` | Open instant debounced Search |
| **Modals / PiP** | `Esc` | Close menus / exit Mini-PiP back to app / exit player |
| **Playback** | `Space` or `K` | Play / Pause |
| **Seeking** | `←` / `→` | Rewind / Fast-forward `10s` |
| **Volume** | `↑` / `↓` | Volume `+10%` / `-10%` *(HLS mode)* |
| **Audio / Subs** | `M` / `C` | Toggle Mute / Toggle Subtitles *(HLS mode)* |
| **Speed** | `>` (`.`) / `<` (`,`) | Step playback speed (`0.25x` – `2.0x`) |
| **Fullscreen** | `F` | Toggle Fullscreen |

---

## 🛠 Development & Building

### Prerequisites
- **Node.js** 20+ & `npm`
- **Rust** stable toolchain (`cargo`, `rustc`)
- **Windows WebView2** runtime & MSVC build tools (for Windows builds)

### Commands

```bash
# Install frontend dependencies
npm install

# Run full desktop app in dev mode (Vite + Tauri Rust backend)
npm run tauri dev

# Type-check & build frontend bundle
npm run build

# Run Rust unit tests (proxy, adblock, database, intro parser, stream scoring)
cd src-tauri && cargo test
```

### Signed Release Build (Maintainers)

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content "$env:USERPROFILE\.tauri\freeflix.key" -Raw).Trim()
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
npm run tauri build
```

---

## 🎞️ The Projection Booth (Easter Eggs)

> *You clicked the film reel — welcome behind the velvet curtain.*

<details>
<summary><b>🔓 Secret Reel #1 — Hidden Behavior Gems in the Code</b></summary>

1. **Instant Couch-PiP (`Alt+Shift+Z` anywhere):** You don't even have to open a show first. Pressing `Alt+Shift+Z` from the home screen (or another app!) automatically resumes your top **Continue Watching** entry—or launches the **Hero Billboard** title—straight into Mini-PiP mode (`src/App.tsx`).
2. **Un-quittable PiP Rescue:** Accidentally clicking `×` on the floating Mini-PiP window won't kill your session; `WindowEvent::CloseRequested` intercepts it and smoothly restores the main FreeFlix window back from the system tray (`src-tauri/src/lib.rs`).
3. **Cross-Frame Ghost Hotkeys:** Normally, clicking inside a third-party iframe steals keyboard focus. FreeFlix forwards `Space`, `K`, `←`, `→`, `F`, `M`, `<`, `>`, and `Alt+Shift+Z` across frames via `postMessage` (`FREEFLIX_KEY_EVENT` / `FREEFLIX_PIP_SHORTCUT`).

</details>

<details>
<summary><b>🧩 Secret Reel #2 — The Projectionist's Hex Cipher</b></summary>

Decode this hexadecimal transmission from the `127.0.0.1` `axum` ring buffer:

```text
50 6F 70 63 6F 72 6E 20 72 65 61 64 79 20 6F 6E 20 31 32 37 2E 30 2E 30 2E 31 20 2D 20 52 6F 6C 6C 20 52 65 65 6C 20 23 30 31 21
```

<details>
<summary>Reveal Decoded Reel</summary>

> **`Popcorn ready on 127.0.0.1 - Roll Reel #01!`**

</details>
</details>

<details>
<summary><b>🔍 Secret Reel #3 — Spot the SVG & Source Eggs</b></summary>

- View raw [`README.md`](README.md?plain=1) for an ASCII **Projectionist Log** clapperboard.
- Peek at the bottom-right corner of [`hero-banner.svg`](docs/images/hero-banner.svg?plain=1) — and read the XML `<!-- ... -->` comments inside both `hero-banner.svg` and `architecture.svg`.
- Look closely at the animated green status dot in the hero banner: it pulses in sync while your local Rust proxy stays alive.

</details>

---

<div align="center">
  <sub>Built with 🦀 Rust, ⚡ Tauri v2, and 🍿 — <a href="#-the-projection-booth-easter-eggs"><code>REEL #01 • FF-010-Z</code></a></sub>
</div>
