<div align="center">

<img src="./src-tauri/icons/128x128.png" width="88" alt="Efxlve Launcher" />

# Efxlve Launcher

**All your games. One launcher.**

Epic Games, GOG, Amazon Games, itch.io, Steam, Xbox, EA, Ubisoft, Battle.net and Riot - in one fast, quiet library.

[![Windows, Linux and macOS](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-222)](#download)
[![Latest release](https://img.shields.io/github/v/release/efxlve/efxlve_launcher?label=version&color=222)](https://github.com/efxlve/efxlve_launcher/releases/latest)
[![GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-222)](./LICENSE)
[![Discord](https://img.shields.io/badge/community-Discord-222)](https://discord.gg/3TY8hNTx5M)

</div>

<p align="center">
  <img src="./docs/screenshots/web/library-couch.jpg" alt="Efxlve Launcher library in full screen mode" />
</p>

Efxlve Launcher is a desktop home for the games you already own. It reads your local libraries, opens in a blink, and puts the whole collection behind one cover grid — with game pages, achievements, downloads, cloud saves and a couch-friendly mode that actually feels like a console.

No account is required to open it. No store is forced on you. The launcher is free, open source, and made for players who are tired of keeping five launchers open just to see their library.

---

## Download

**Download the latest release:**

[**Download Efxlve Launcher →**](https://github.com/efxlve/efxlve_launcher/releases/latest)

| Your system | Get this file | Notes |
|---|---|---|
| **Windows 10/11 (64-bit)** | Windows installer (`.exe`) | Recommended. Normal installer with Start-menu and uninstall entries. The release page uses the current version in the file name. |
| Windows, no installer | `efxlve-launcher-portable.zip` | Extract anywhere and run `efxlve-launcher.exe`. Launcher data stays beside it. |
| **Linux (x86_64)** | AppImage (`..._amd64.AppImage`) | Portable single file: `chmod +x` and run. This is also the file for immutable desktops (Bazzite, Silverblue, Kinoite, SteamOS): no `rpm-ostree` layering and no FUSE package needed. `.deb` and `.rpm` are for regular distros. |
| **macOS (Apple Silicon)** | `.dmg` for Apple Silicon | Open the DMG and drag the app to Applications. The preview is unsigned and not notarized; see **First launch** below. |

The `.sig` files and `latest.json` are **updater metadata**, not installers. The app downloads them itself; you never need to open them.

**First launch on Windows.** The current build is not Authenticode-signed. If SmartScreen says "Windows protected your PC", choose **More info → Run anyway**. On Windows 11 with Smart App Control turned on, unsigned apps are blocked with no per-app override: turn it off in **Windows Security → App & browser control → Smart App Control settings**, or wait for a signed build. Turning it off lowers Windows protection, so turn it back on after installing a signed build. A third-party walkthrough (not by Efxlve) shows the setting: [How to fix Smart App Control Blocked on Windows 11?](https://youtube.com/shorts/tbVRf_ObqtA) by Rafee's Tech.

**First launch on macOS.** The preview is not signed or notarized. If Gatekeeper says the app cannot be checked for malware, click **Done**, then open **System Settings → Privacy & Security** and click **Open Anyway**. Only do this for a download from this repository's release page. macOS Sequoia and later removed the old right-click → Open shortcut. A third-party walkthrough (not by Efxlve) shows the same steps: [Fix "Apple could not verify app is free of malware" on macOS Sequoia](https://www.youtube.com/watch?v=nEN4saVFXbo) by Musab's Creative Toolkit. If macOS says the app is damaged, remove the quarantine flag once:

```bash
xattr -dr com.apple.quarantine "/Applications/Efxlve Launcher.app"
```

**Requirements:** Windows needs Microsoft Edge WebView2 (pre-installed on Windows 11). Linux needs a desktop with GTK3 and WebKitGTK 4.1. The macOS build is an Apple Silicon preview and is not signed or notarized yet.

Windows is the primary target. Linux and macOS builds ship with every release; native Windows extras such as screen capture and clips are disabled there instead of failing silently.

---

## Verify your download

Every release includes `SHA256SUMS.txt`. Compare the SHA-256 hash of the file you downloaded with its line in that file. On Windows:

```powershell
Get-FileHash .\Efxlve.Launcher_1.0.14_x64-setup.exe -Algorithm SHA256
```

On Linux or macOS:

```bash
sha256sum -c SHA256SUMS.txt
```

If the hashes differ, delete the file and download it again.

---

## One library. Every store.

<p align="center">
  <img src="./docs/screenshots/web/library.jpg" alt="Efxlve Launcher unified library" />
</p>

Your Epic, GOG, Amazon, itch.io, Steam, Xbox, EA, Ubisoft, Battle.net and Riot games share one responsive cover grid. Sort by title, franchise, release year, playtime, review score or completion time. Filter by status, genre, size, rating or studio. Jump to a letter with the alphabet rail. Rename a game, hide it, favourite it, or sort it into a collection without touching a single store file.

The library paints from local disk first, so it is there before the network wakes up. Store sync happens quietly in the background.

| The library | A game page |
|:--:|:--:|
| ![Library grid](./docs/screenshots/web/library.jpg) | ![Persona 5 Royal game page](./docs/screenshots/web/game-persona-5-royal.jpg) |

A game page is the place you actually live. Cover art, description, screenshots, genres, review scores, completion estimates, news, system requirements, notes, mod links, DLC and your own achievements sit on one page — with a Play, Install or Manage button that knows which store owns the game.

---

## Achievements worth hunting

<p align="center">
  <img src="./docs/screenshots/web/achievements.jpg" alt="Portal 2 achievements in Efxlve Launcher" />
</p>

Every connected store keeps its own achievement set. Rarity tiers, unlock dates, guides, private notes and a platinum state are all in one list. Unlocks from every store land in one local history: recent unlocks, a monthly count, a streak and your rarest find.

Pin three achievements to your profile. Let a burst of unlocks share one notification instead of burying the screen. When a store misses an unlock, the launcher's own editor can mark it earned or clear it for one game — labelled clearly, without touching your store account.

A user-added game can even pull its set and progress from RetroAchievements.

---

## Your profile, your saves, your accounts

<p align="center">
  <img src="./docs/screenshots/web/profile.jpg" alt="Player profile with play activity and recent achievements" />
</p>

The profile shows what you actually played: a 14-day activity graph, a weekly recap, your most-played games, trophy progress and recent unlocks. Custom games, collections, playtime, achievements, notes, themes and settings can be exported to a `.efxprofile` file or synced through the same cloud provider as your saves.

**Cloud saves, without a subscription.** Back up locally, to a folder that OneDrive/Dropbox/NAS already syncs, to Google Drive, to WebDAV, or through rclone (S3, Backblaze B2, Mega, pCloud and many more). A bundled Ludusavi index finds save folders for more than 11,000 titles. Restores show what is inside the archive first, refuse while the game is running or the local saves changed, and keep a snapshot so a wrong restore can be undone.

**Your accounts stay yours.** Connect several Epic, GOG, Steam, Amazon and itch.io accounts and switch in one click. Passwords are never stored; session keys are sealed with Windows DPAPI for the current Windows user. On Linux and macOS the session files stay in the launcher's user-only data folder. The launcher never sees your store password.

| Accounts | Cloud saves |
|:--:|:--:|
| ![Accounts page](./docs/screenshots/web/accounts.jpg) | ![Cloud saves settings](./docs/screenshots/web/cloud-saves.jpg) |

---

## Downloads, without the guesswork

Real-time speed and disk-write numbers, one bandwidth cap shared by every launcher-managed game download, and a reorderable queue with pause and resume. When the queue ends, the launcher can notify you, put the PC to sleep or shut it down — with a cancellable 60-second countdown that a new download, pause or failure cancels.

The Games Archive turns an installed game into zstd volumes sized for CD-R, DVD-5/9, Blu-ray or a FAT32 USB drive, with Reed-Solomon parity and a restore tool that works on a PC without the launcher. An optional `xtool` mode opens the game's own compressed streams first for a repack-style gain.

---

## Play from the couch

<p align="center">
  <img src="./docs/screenshots/web/library-couch.jpg" alt="Efxlve Launcher full screen mode" />
</p>

Full Screen Mode turns the normal pages into a console surface. A controller top bar replaces the window chrome and sidebar, Start opens a page-and-action menu, any text field gets an on-screen keyboard, LT/RT walk the pages, LB/RB switch tabs, focus returns where it was after every dialog, and A/B swap, vibration and a button map are one toggle away. A dedicated 1280 × 800 pass keeps the shell readable on Steam Deck and other handhelds.

The in-game overlay opens from the launcher header or the tray on every platform, and with Shift+Tab over a game on Windows. It brings performance telemetry with 1% / 0.1% frame-time lows, a frametime graph, temperatures, power, a per-app audio mixer, captures, notes, achievements, the Player (Spotify, YouTube Music and YouTube), Discord and a picture-in-picture guide player. Pinned widgets stay over the game as a click-through HUD when the panel closes.

The Apps shelf gathers Spotify, YouTube Music, YouTube, Discord and 23 built-in web apps across music, streaming, cloud gaming, social and reference tools (including Apple Music, Twitch, Kick, Netflix, Disney+, HBO Max and Crunchyroll), with user-added web apps, Notes and the screenshot gallery alongside them. Pin an app and it stays in the sidebar's icon strip, one click away. Games can be pinned too: pinned games and recently played games share five sidebar slots, so five pins turn the recent list off. YouTube Music and YouTube run the normal web pages inside the launcher, so they play signed out and keep playing in the background while the launcher stays minimized. Apple Music, Twitch and Kick use the same embedded-page model, keep their own Reload and Open in browser controls, and reopen the channel, album or stream you left the next time you visit; the sidebar mini player follows whichever embedded source is playing. On Windows, Settings → Social offers a **Discord access** switch for networks that block Discord: it downloads a pinned, SHA-256-verified ByeDPI relay with encrypted DNS and sends only the launcher's embedded Discord page through it, while other pages stay direct.

Native Windows surfaces — screen capture, clips, the FPS/HUD layer, the controller bridge and taskbar badges — are Windows-only. The gallery still reads existing screenshots on Linux and macOS.

---

## Release calendar, collections and the little things

| Release calendar | Collections |
|:--:|:--:|
| ![Release calendar](./docs/screenshots/web/release-calendar.jpg) | ![Collections](./docs/screenshots/web/collections.jpg) |

The release calendar lists upcoming PC games by month from IGDB, Steam and GOG, starts at the current month, and lets you follow a release into a local shortlist with a countdown and store links. It never invents a day for a quarter or a year.

Collections are manual when you want them and smart when you do not: Not played, Almost finished, Completed and Forgotten update themselves. A random-game button picks from the current filters.

Small things that add up: a Ctrl+K palette for games and pages, a release follow list, game notes with pasted maps and checklists, a storage manager that moves several games at once, a screenshot gallery, Nexus Mods / PCGamingWiki / SteamDB links on every game page, and a Discord status button that hides what you are playing.

---

## Make it yours

<p align="center">
  <img src="./docs/screenshots/web/themes.jpg" alt="Theme catalog" />
</p>

Choose the console-dark surface, Carbon Dark, Pure White, the glossy sky-and-water Gloss, or any theme from the catalog. Build your own from a background and an accent. Interface scale runs from 80% to 150%, a reduced-motion mode turns off effects, focus rings stay visible, and every page remains available at every scale.

The launcher speaks 16 languages with automatic system-language detection. Every locale carries the same keys.

---

## First five minutes

1. **Install** the Windows setup, the AppImage, or the macOS DMG from the [latest release](https://github.com/efxlve/efxlve_launcher/releases/latest).
2. Open **Accounts** and connect the stores you use. The launcher opens even with none connected.
3. Your library appears. Use search, filters or the alphabet rail; open any game for its page, achievements and system tab.
4. If you want saves off this PC, open **Settings → Cloud Saves & Backup** and pick a folder, Google Drive, WebDAV or rclone.
5. Press **Shift+Tab** in a game on Windows, or open the overlay from the header, to try the panel.

---

## Store support at a glance

| Store | Library | Install / update / uninstall | Launch | Store page | Achievements | Playtime | Cloud saves |
|---|---|---|---|---|---|---|---|
| Epic Games | Yes | Yes | Yes | Yes | Yes | Yes | Yes (launcher) |
| GOG | Yes | Yes | Yes | Yes | Yes | Yes | Yes (launcher) |
| Amazon Games | Yes | Yes | Yes | Yes | No feed | Local | No store cloud |
| itch.io | Yes | Yes | Yes | Yes | No feed | Local | No store cloud |
| Steam | Yes | Through Steam or launcher (opt-in direct) | Through Steam | Yes | Yes | Yes | Through Steam |
| Xbox | Yes | Through Xbox | Through Xbox | Yes | Yes | Yes | Through Xbox |
| EA | Yes | Launcher (default) or EA App | Launcher (default) or EA App | Yes | Yes | Yes | Through EA App |
| Ubisoft | Yes | Launcher (default) or Ubisoft Connect | Through Ubisoft Connect | Yes | Yes | Yes | Through Ubisoft |
| Battle.net | Yes | Through Battle.net | Through Battle.net | Yes | No feed | Local | Through Battle.net |
| Riot | Yes | Through Riot Client | Through Riot Client | No | No feed | Local | Through Riot |

Store features change. The Accounts page shows the exact support matrix for your installed clients, and it links back to each store's own client when the store keeps a feature there.

`Store page` is the storefront tab inside the launcher. `Local` playtime is recorded by the launcher when the store exposes no playtime API. `No feed` means the store exposes no achievement API.

Epic and GOG cloud saves are managed directly in the launcher; no store client is required. `Through …` means the store's own client/service owns the cloud copy. Amazon has no store cloud; Efxlve's Folder, Google Drive, WebDAV and rclone backups work for every store from **Cloud Saves & Backup**.

`Launch` says `Through …` when the launcher hands the game to that store's client; `Yes` means the launcher starts the game itself.

For Steam, installing, updating, verifying and removing games can run in the launcher when **Install Steam games directly** is enabled in **Settings → Integrations**; launching, Steam Cloud and screenshots stay with the Steam client.

Ubisoft CDN installs are on by default: the launcher downloads and verifies game files from Ubisoft's CDN, then hands launch to Ubisoft Connect (which answers the Uplay loader, checks the licence, and owns online play and cloud saves) and minimizes Connect once the game process appears. A title without a Uplay loader starts directly. Because Ubisoft's Demux service only accepts the Connect client's app id and Ubisoft enforces one Connect session at a time, the launcher never renews that session on its own while Connect is installed — only an explicit sign-in from Accounts does, after which Connect may ask to sign in once. Turning **Install Ubisoft games from the CDN** off in **Settings → Integrations** (or clicking **Install with Ubisoft Connect** in the install dialog) hands downloads back to Ubisoft Connect and turns off all Demux and Ubisoft session calls.

---

<details>
<summary><strong>Build from source, technical docs and verification</strong></summary>

Efxlve Launcher is a Tauri 2 app: a Rust backend and a frameworkless Vanilla TypeScript frontend built with Vite 6. There is no web framework and no virtual DOM.

```powershell
git clone https://github.com/efxlve/efxlve_launcher.git
cd efxlve_launcher
npm.cmd install
npm.cmd run tauri dev
```

On Windows PowerShell use `npm.cmd`, not `npm`. Linux needs the Tauri GTK/WebKitGTK prerequisites; macOS needs Xcode Command Line Tools. The full list is in the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). Building the Rust backend needs **Rust 1.85 or newer** and **CMake** (the Steam protocol crates pull in `aws-lc-rs`, which needs a C toolchain).

```powershell
npm.cmd run build
npm.cmd run locales
cargo test --manifest-path src-tauri/Cargo.toml
```

Technical documents:

- [ARCHITECTURE.md](./ARCHITECTURE.md) — subsystem boundaries, cache-first hydration and data pipelines.
- [CONTRIBUTING.md](./CONTRIBUTING.md) — UI contract, engineering standards and verification.
- [docs/DESIGN_SYSTEM.md](./docs/DESIGN_SYSTEM.md) — design tokens and layout contracts.
- [docs/CLOUD_SAVES.md](./docs/CLOUD_SAVES.md) — cloud save architecture and open work.
- [docs/OVERLAY_ROADMAP.md](./docs/OVERLAY_ROADMAP.md) — overlay research and milestones.
- [docs/CROSS_PLATFORM.md](./docs/CROSS_PLATFORM.md) — the Linux/macOS compatibility layer.
- [docs/IPC_INDEX.md](./docs/IPC_INDEX.md) — generated Tauri command index.
- [TODO.md](./TODO.md) — open work.

</details>

---

<details>
<summary><strong>Full credits and licenses</strong></summary>

Efxlve Launcher exists because a lot of open-source people shared their work. The in-app legal notice (Settings → About) carries the trademark and data-source details.

**Store backends:** [legendary](https://github.com/legendary-gl/legendary) (Epic), [gogdl](https://github.com/Heroic-Games-Launcher/heroic-gogdl) (GOG), [Nile](https://github.com/imLinguin/nile) (Amazon), [butler](https://github.com/itchio/butler) (itch.io), [Comet](https://github.com/imLinguin/comet) (GOG Galaxy achievements), [Maxima](https://github.com/ArmchairDevelopers/Maxima) (EA App content, LSX and licence protocol), [xtool](https://github.com/Razor12911/xtool) (optional archive precompressor), [SteamGridDB](https://www.steamgriddb.com/) (cover art).

**Inspiration and interface:** [Hydra Launcher](https://github.com/hydralauncher/hydra), [Heroic Games Launcher](https://github.com/Heroic-Games-Launcher/HeroicGamesLauncher), [Playnite](https://github.com/JosefNemec/Playnite), [steam-case-covers](https://github.com/diegobergonsi/steam-case-covers).

**Storefront tooling:** [SteamDB Browser Extension](https://github.com/SteamDatabase/BrowserExtension) (BSD-3-Clause), [Augmented Steam](https://github.com/IsThereAnyDeal/AugmentedSteam) (GPL-3.0).

**Compatibility runtimes:** [GE-Proton](https://github.com/GloriousEggroll/proton-ge-custom), [Proton-CachyOS](https://github.com/CachyOS/proton-cachyos), [umu-launcher](https://github.com/Open-Wine-Components/umu-launcher), [DXVK](https://github.com/doitsujin/dxvk), [VKD3D-Proton](https://github.com/HansKristian-Work/vkd3d-proton), [Game Porting Toolkit](https://github.com/Gcenx/game-porting-toolkit), [macOS Wine builds](https://github.com/Gcenx/macOS_Wine_builds), [DXVK-macOS](https://github.com/Gcenx/DXVK-macOS), [DXMT](https://github.com/3Shain/dxmt), [heroic-epic-integration](https://github.com/Etaash-mathamsetty/heroic-epic-integration).

**Frontend and backend:** [Tauri 2](https://github.com/tauri-apps/tauri), [Lucide](https://lucide.dev/), [TypeScript](https://www.typescriptlang.org/), [Vite](https://vite.dev/), and the Rust crates listed in `src-tauri/Cargo.toml` (serde, tokio, reqwest, rusqlite, notify, discord-rich-presence, flate2, tar, xz2, zstd, sha2, ctrlc, rsa, zeroize, rand, base64, url, qrcode, thiserror, hidapi, vigem-client, crc32fast).

**Optional Discord access relay (Windows):** [ByeDPI](https://github.com/hufrea/byedpi) by hufrea (MIT License). The Windows build does not embed the executable; enabling the Settings → Social switch downloads the pinned release archive, verifies both its SHA-256 and the extracted `ciadpi.exe` SHA-256, and stores the binary under the app data folder.

Game covers and artwork belong to their stores and publishers. Store and service marks are shown only to identify those stores and services.

</details>

---

## License

GNU General Public License v3.0 (GPL-3.0). See [LICENSE](./LICENSE).

Uninstalling never touches your games: install folders, saves, the Steam library and `Pictures\Efxlve Screenshots` stay where they are. A portable install is removed by deleting its folder; its data lives in `portable-data` beside the executable.
