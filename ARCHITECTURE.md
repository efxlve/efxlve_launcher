# Architecture & Technical Design — Efxlve Launcher

This document describes the high-level architecture, subsystem boundaries, data flow pipelines, and design decisions of **Efxlve Launcher** as a Universal Gaming Hub.

---

## 1. High-Level System Architecture

Efxlve Launcher is built on **Tauri v2**, combining a lightweight native **Rust** backend with a frameworkless **Vanilla TypeScript (Vite 6)** frontend.

```mermaid
graph TD
    subgraph Frontend ["Frontend (Vite 6 + Vanilla TypeScript)"]
        UI["Hydra Console Dark UI (#000000)"]
        Router["View Router (Library / Stores / Downloads / Profile / Settings)"]
        PChunk["Progressive Chunk Renderer & Virtual Sentinel"]
        GamepadMgr["Full Screen Mode (DualSense / Xbox)"]
        State["O(1) In-Memory Reactive State (rawOf, summaryOf)"]
    end

    subgraph IPC ["Tauri v2 IPC Layer"]
        Invoker["tauri::invoke (camelCase JS args)"]
        Events["tauri::emit & listen (rAF-batched progress)"]
    end

    subgraph Backend ["Rust Backend (src-tauri)"]
        EpicCmds["Epic Module (legendary CLI wrapper)"]
        GogCmds["GOG Module (gogdl CLI & Galaxy REST API)"]
        SteamCmds["Steam Module (VDF Parser, QR Auth & Web API)"]
        Transfers["Download Queue & Transfer Manager"]
        Screenshots["In-Game F12 Hook & WebP/AVIF Compressor"]
        CacheMgr["Local Cache, DPAPI Vault & Manifest Readers"]
    end

    subgraph External ["External Services & Native Views"]
        LegendaryCLI["legendary CLI (Python/GPL-3.0)"]
        GogdlCLI["gogdl CLI (GPL-3.0)"]
        SteamLocal["Local Steam Client Manifests & VDFs"]
        SteamGrid["SteamGridDB REST API"]
        StoreWVs["Native Child Webviews (Epic, GOG, Steam, Xbox, Battle.net, Ubisoft, EA)"]
    end

    UI --> Router
    Router --> PChunk
    Router --> GamepadMgr
    UI --> State
    State <--> Invoker
    Events --> State

    Invoker --> EpicCmds
    Invoker --> GogCmds
    Invoker --> SteamCmds
    Invoker --> Transfers
    Invoker --> CacheMgr
    Invoker --> Screenshots

    EpicCmds --> LegendaryCLI
    EpicCmds --> StoreWVs
    GogCmds --> GogdlCLI
    GogCmds --> StoreWVs
    SteamCmds --> SteamLocal
    SteamCmds --> StoreWVs
    Transfers --> Events
```

---

## 2. Core Data Flow: "Cache-First, Async Network Sync" (Heroic Model)

To guarantee instantaneous startup (<100ms) with zero network blocking:
1. **Stage 1 (Immediate Disk Hydration):** On launch, `epic_cached_library`, `gog_cached_library`, and local Steam manifests are read directly from local disk caches (`%USERPROFILE%\.config\legendary\`, `gogdl\`, and Steam `appcache/` / `steamapps/`). The entire unified library renders immediately without waiting for any network response.
2. **Stage 2 (Silent Background Sync):** Asynchronous background tasks query `legendary list`, GOG Galaxy endpoints, and Steam ownership APIs, updating caches and applying deltas without interrupting the user.
3. **Stage 3 (Progressive Reactive Updates):** As achievements, playtime, and game updates resolve in the background, targeted DOM updates are applied to the active cards/buttons without full-page re-renders.

```mermaid
sequenceDiagram
    participant UI as Webview Frontend
    participant Rust as Tauri Rust Backend
    participant Disk as Local Manifests & VDFs
    participant Remote as Store APIs (Epic / GOG / Steam)

    UI->>Rust: Cached Library Requests (Parallel)
    Rust->>Disk: Read local caches & manifests
    Disk-->>Rust: Cached library data
    Rust-->>UI: Unified items (instant)
    UI->>UI: Render First 48 Cards (<5ms)

    par Silent Background Sync
        UI->>Rust: syncEpicLibrary / syncGogLibrary / syncSteam
        Rust->>Remote: Check catalog & ownership
        Remote-->>Rust: Fresh metadata
        Rust->>Disk: Write updated caches
        Rust-->>UI: Updated item states
        UI->>UI: In-place DOM patching (no full redraw)
    end
```

**Game page lookups follow the same rule.** Every store, score, news, spec and
compatibility answer is written to disk, including "nothing found"
(`src-tauri/src/lookup_cache.rs` owns the envelope). A missing entry is the only
one that waits for the network; an aged entry is served as it is and refreshed
behind the page. A stored miss is retried after a month, so a game that reaches
a store later is picked up without pinning the page to an old answer. The
library's rating sort and rating facet read the critic files already on disk
(`epic_cached_critic_scores`, `src/core/game-ratings.ts`) instead of opening a
page per game. The story-length sort works the same way from the HowLongToBeat
answers (`epic_cached_hltb_times`, `src/core/hltb-times.ts`), then fills the
games that have no stored answer in a quiet background pass
(`src/features/library/hltb-lengths.ts`).

---

## 3. Key Subsystems & Design Invariants

### 3.1 Progressive Chunk Rendering (Virtual Sentinel)
- Managing 500+ games in a flat DOM would create **7,000+ DOM nodes**, consuming significant RAM and causing frame drops during filtering and sorting.
- Instead, the library employs **Progressive Chunking**:
  - The initial viewport renders **48 cards**.
  - A 24px invisible `#lib-scroll-sentinel` is placed at the grid bottom.
  - A native `IntersectionObserver` detects when the user scrolls near the end and seamlessly appends chunks of **36 cards** via `sentinel.insertAdjacentHTML("beforebegin", ...)`.
  - Search keystrokes are protected by a **120ms debounce**, guaranteeing snappy input feedback.

### 3.2 Full Screen Mode & Gamepad Navigation
- **Full Screen Mode** (`src/features/gamepad/fullscreen-mode.ts`) presents the classic desktop pages as a couch surface.
- Full Screen Mode adds a couch shell on top of the desktop pages: `couch-shell.ts` owns the fixed top bar (pages, controller/battery, notifications, downloads, clock, exit), the Start menu, and the controller map. The desktop winbar and sidebar are hidden while the mode is on; every button keeps using the normal `data-view` / `data-act` router.
- `on-screen-keyboard.ts` is the text surface for a pad. Any text input selected with A opens a 49-key controller keyboard (digits, QWERTY, locale letters, symbols, shift, caret moves, space, backspace, Done). The real input keeps DOM focus, the keyboard writes through `setSelectionRange` + an `input` event, and `focusin`/scope rules close it when the field or dialog goes away.
- The focus engine remembers the last control per `View` and per dialog (`focusMemory`), so closing a confirm returns to the button that opened it and revisiting a page resumes where the player left it. The couch bar is its own focus region: Down enters the page, Up climbs back to the bar.
- LT/RT walk the five couch pages (`couch-pages.ts`), LB/RB switch the visible tab strip, Start opens the controller menu, Y/Select opens the palette, X favorites, Guide is a second menu key, and A/B can be swapped for a Nintendo-style controller. The hint bar hides while a menu, map or keyboard owns the pad and mirrors the active controller's glyphs.
- Controller vibration is a short `vibrationActuator` pulse on focus moves and presses; the same toggle is in Settings. The couch menu parks the native store child while it is open, so the sheet is never painted underneath a store front. Closing a sheet and leaving the store in the same click defers the child restore until `S.view` settles; otherwise an empty native storefront could cover the next page and swallow every click.
- The focus engine lives in `focus-engine.ts`: it owns the ring, the scoped candidate lists, the remembered control per `View`/dialog and the geometry search. The spatial engine scales its direction threshold with the focused control so a transformed card in the same row cannot capture an up/down move.
- Polling runs at requestAnimationFrame cadence with deadzone handling (axes: ±0.55) and falls back to a 40 ms idle timer for a connected but untouched pad.
- Supports Xbox, DualSense, Switch and generic DirectInput controllers through the standard Web Gamepad API; the glyphs follow the detected family, and haptics use `vibrationActuator` when the browser exposes it.

### 3.3 Embedded Child Webviews (Multi-Storefront)
- 9 embedded store views: Epic Games, GOG.COM, Steam, itch.io, Xbox (PC-filtered), Battle.net, Ubisoft, EA, and Amazon Games (Luna claims).
- Built via Tauri's native `WebviewBuilder::new(...)` using the `unstable` feature flag and `window.add_child`.
- OS resize synchronization is managed through the native Windows `tauri::WindowEvent::Resized` event hook to eliminate black borders during window snapping or maximizing.
- **Rule:** Never pass `additional_browser_args` to `WebviewBuilder`, as it silently breaks child webview rendering in WebView2.

### 3.4 Hardware-Accelerated Screenshot Hook
- In-game screenshot capture runs through a dedicated low-priority background thread in `src-tauri/src/legendary/screenshots.rs`.
- The hotkey follows the game that owns the foreground window from any store: `steam_running.rs` registers a Steam launch from the client's `Running` flag, and `game_running.rs` registers a game another store client started. Closing the window hides for any running game so the hotkey survives; a game the launcher itself started is an owned session and also holds an explicit tray quit, while an observed game does not.
- The Steam game page merges the client's own captures with the launcher's per-game folder, so a hotkey capture appears where the player looks for it. A black desktop grab (an overlay-plane fullscreen title) is retried through Desktop Duplication before the file is written.
- When no game is running, thread wakeups sleep for 250ms (reducing idle CPU consumption by 92%).
- Screenshots can be converted to compressed WebP/AVIF asynchronously off the UI thread.
- Native capture, clips and the Windows HUD are Windows-only. Linux/macOS use a stub that reports the feature as unsupported; the gallery still reads screenshots from disk and the overlay hides the capture tabs.

### 3.5 Save Backup Pipeline
- `legendary/backup.rs` owns local backups and restore snapshots: a raw save-folder copy plus `backup_info.json` under `<config>/backups/<safe-key>/<timestamp>/`.
- `cloud_backup/` adds the transport layer: `archive.rs` packs/unpacks `.tar.gz`, `folder.rs` writes into a user-synced directory, `webdav.rs` talks to Nextcloud-style servers, and `gdrive.rs` uses the hidden `appDataFolder` scope.
- Every restore snapshots the current saves first. If the snapshot fails, the restore is refused. Details and open work are in [CLOUD_SAVES.md](./CLOUD_SAVES.md).

### 3.6 Upscaler DLL Manager (Windows)
- `src-tauri/src/upscalers/` owns the per-game scan (`scan.rs`), the launcher cache (`store.rs`), the public catalog (`catalog.rs`), the verified download (`download.rs`) and the swap/restore (`swap.rs`).
- The scan matches only the nine known file names (`nvngx_dlss.dll`, `nvngx_dlssg.dll`, `nvngx_dlssd.dll`, the FSR 3.1 pair and the XeSS family), reads their PE file version and MD5, and shows them on the Manage panel's **Upscalers** tab. Backup folders such as another tool's `_DLSS_Backup` tree are skipped.
- A swap keeps the original beside the game file as `<name>.dlsss`, so **Restore original** never needs a network service.
- Catalog downloads come from the public DLSS Swapper manifest. The archive MD5, extracted DLL MD5 and Authenticode signature are verified before the file enters the launcher cache; no upscaler binary is bundled with the launcher.
- The feature is Windows-only and hidden on Linux/macOS. A target must be an existing known DLL inside the game folder the caller named.

### 3.7 Media Archive (Disc / USB)
- `src-tauri/src/media_archive/` owns the archive format (`format.rs`), media presets (`profile.rs`), packing (`pack.rs`), restore (`restore.rs`), already-compressed bypass (`bypass.rs`), size estimation (`estimate.rs`), optional xtool precompression (`xtool.rs`), store registration (`store.rs`) and Windows optical writing (`disc.rs`). The frontend screen is `src/features/archive/`.
- One backup is a folder with `manifest.efxmeta.json` and `*.efxpak.NNN` volumes. Format version 2 adds stored blocks for already-compressed files and an optional xtool-wrapped stream; version 1 backups still restore. Format version 3 adds four `.efxpar.NNN` parity files per volume, with a SHA-256 for every shard and parity file, and places each volume's parity on the next disc/folder so a lost disc leaves its parity elsewhere; restore repairs up to four damaged shards per volume and can rebuild a missing volume when its data-shard count fits those four parity shards. The opt-in full-volume mode raises parity to the data-shard count, roughly doubling the archive, so any one whole disc can be rebuilt. `profile.rs` sizes a volume for CD-R, DVD-5/9, Blu-ray 25/50/100 or FAT32 (under 4 GiB). Optical profiles put one volume and a manifest copy in a self-contained `disc-N` folder, so each folder can be burned as one disc; USB profiles stay flat.
- The tar stream is compressed as independent zstd frames (64 MiB maximum). A damaged frame (or a stored block) fails its own SHA-256 check with the volume and block number; the rest of the backup is not poisoned.
- `estimate.rs` samples the largest files with zstd, or through xtool when one is configured, and reports the expected size and volume count before a backup. The parity reserve is `total / 12` normally and `total` in full-volume recovery mode, so the free-space check and plan roughly double there too. The estimate can be cancelled from the same panel at the next sample boundary. The free-space check uses that estimate once it exists; otherwise it uses the uncompressed size.
- The backup screen defaults to the last folder a backup finished in, then a connected removable drive (skipping the game's own drive), then a writable user folder; restore still defaults to the archive's original install parent. The target row lists other writable removable drives, the plan warns when the backup shares the game's drive, and `archive_plan` disables Start when the target cannot be written without elevation.
- xtool is optional and stays outside the installer. The launcher downloads the pinned 0.7.9 zip from GitHub, checks its SHA-256, unpacks it into its data folder and reports progress. A backup made with xtool needs the same tool to restore; the restore screen can install or point at it.
- Restore reads volumes from the manifest folder, automatically discovered sibling `disc-N` folders and any extra folders the user adds, verifies each block, unpacks into a staging folder and only then replaces the game folder. For v3 it first verifies the parity and data-shard hashes and rebuilds damaged shards into a temporary volume. The restore screen can verify every block, and a finished backup can verify itself immediately. Verification reads every block and checks its SHA-256 without writing anything or needing xtool. Steam, GOG and custom records are rewritten against the new path; Epic and Amazon go through their existing import commands. Store registration writes local records only: it never grants ownership or bypasses DRM, so Steam, Epic and Amazon games still need their client and an owning account.
- `disc.rs` drives Windows IMAPI2 through PowerShell: it lists recorders with the inserted media, blank/free-space state and write-once/rewritable/read-only flags; it requires a blank disc and builds the image with ISO 9660 + Joliet for CD or UDF for DVD/Blu-ray, then checks the exact image size against the free sectors and writes it. Rewritable media can be quick-erased or fully erased from the same panel. Linux uses `xorriso` (mkisofs then cdrecord) and macOS `drutil` for the same folder burn and quick/full erase flow; those paths are exercised by mocked-tool tests. Burning/erase and long archive jobs hold a keep-awake guard. Burning is marked experimental until it passes on real CD/DVD/BD media on each platform. `src/restore_main.rs` builds `efxlve-restore.exe`, a CLI that reuses the same restore engine for a machine without the launcher; it restores files or verifies every block (`--verify`) and leaves store registration to the client's install/verify step. Reed-Solomon parity and a clean-machine pass for the standalone restorer remain open work; see `TODO.md`.

### 3.8 Exophase Mirror
- `src-tauri/src/exophase.rs` owns the read-only profile mirror; `src/features/profile/exophase-view.ts` renders the Exophase tab and `exophase-actions.ts` owns the load/save state. The tab is separate from the launcher profile: local Steam/Epic data stays authoritative and the two totals are never merged.
- Exophase has no documented public API. The site page and its public `api.exophase.com/public/player/...` endpoints are read inside a hidden WebView2 child webview, because a plain HTTP client is challenged by Cloudflare. The fetch runs from the `www.exophase.com` origin, which the API allows; the child webview is closed after the read and no token or key is stored. The settings field accepts a username, a profile URL or the numeric player id.
- The answer is cached in `exophase/cache.json` through `lookup_cache` (schema 3, 6 hours). A stale copy is served when the site is temporarily blocked, and the tab shows both Exophase's own `lastsync` and when the launcher last read it. Exophase only refreshes when the user runs its profile sync, so the tab says so instead of implying live data. The API's `meta.images` only carries the 127x70 `m` tile, so the client swaps the CDN path's size segment: cards use `l` (288x158) and the hero uses `o` (the original art).
- The tab is optional. `EpicSettings.exophase_enabled` controls whether Profile > Exophase is offered; an absent value keeps it visible for older settings. The connect screen and the Settings row carry the switch, and turning it off only hides the tab: the username and the disk cache stay for when it is turned back on.
- The feature is read-only and unaffiliated with Exophase; the tab carries the third-party note. It never writes to Exophase, and the site's own gamercards are not embedded.

### 3.9 itch.io (butlerd)

- `src-tauri/src/itch/` owns the official `butler` binary. It is downloaded on demand from `broth.itch.zone` into `<app_data>/bin/butler` and started as `butler daemon --json --transport stdio --dbpath <app_data>/itch/butler.db`. The stdio transport carries newline-delimited JSON-RPC 2.0 and needs no TCP port or `Meta.Authenticate`.
- butlerd keeps the login and the install ("cave") records in its SQLite database. The launcher stores only the itch.io profile id and a public user snapshot in `<app_data>/itch/account.json`.
- `Fetch.ProfileOwnedKeys` is the player library; `Fetch.Caves` merges the installed path, size, upload channel and cave id into the cached `itch::<game id>` records. `Install.Queue` + `Install.Perform` run an install or update and emit `Progress` notifications, mapped to the `itch-progress` event. `Launch.GetTargets` resolves the native executable and the launcher starts it as a child, so the existing running overlay and playtime store work.
- The Accounts page carries the API-key login and profile card, the Stores bar carries the itch.io page, and the library filter, storage manager and profile store scope treat `itch` as a first-class source.

### 3.10 EA companion: account, content and direct launch
- `src-tauri/src/companion/ea*.rs` owns the EA App path. Linking opens `accounts.ea.com/connect/auth` in a child webview with the EA client's PKCE flow (`JUNO_PC_CLIENT`, hardware `pc_sign`), catches the `qrc:///html/login_successful.html` redirect, exchanges the code at `accounts.ea.com/connect/token` and seals the tokens with DPAPI in `ea_session.bin`. The owned catalog comes from the `service-aggregation-layer.juno.ea.com/graphql` queries (`ownedGameProducts`, `legacyOffers`, playtime, achievements).
- The EA App is not needed to download a supported title. `ea_content.rs` asks the same content service for `availableBuilds` and `downloadUrl`, reads the remote ZIP central directory with range requests and streams only the missing entries. Entries are CRC-checked, interrupted transfers resume from verified files, and the optional `syncUrl` ZIP updates a matching install without the whole package. `ea_install.rs` selects the install, update or repair touchup from `__Installer/installerdata.xml` and registers the copy; a pre-DiP package with an `<executable>` block uses the same path.
- A direct launch starts the game with the EA App's environment and an in-process LSX server on port 3216 that answers the challenge, config, profile, game-info, entitlement and presence calls. `ea_machine.rs` derives the license machine hash from the board, BIOS, volume, GPU and CPU; `ea_lsx.rs` serves the session; modern titles get their signed `.dlf` from EA's license service. `ea_direct.rs` hands the launch back to the EA App when the title needs EAAC or OOA activation.
- The EA App's own installs are read, never modified: `ea.rs` scans `%ProgramData%\EA Desktop\InstallData` and `%LOCALAPPDATA%\Electronic Arts\EA Desktop\user_*.ini`, the registry uninstall rows and `__Installer/installerdata.xml`, then hands play and install back through `origin2://game/launch?offerIds=<contentId>` (with `autoDownload=1` for installs) and leaves removal to the client. `ea_login.rs` merges those rows with the account catalog so one library row covers both.
- The direct path is opt-in (`ea_direct_launch`), because EA anti-cheat titles still require the EA App. `ea_content_check_updates` checks each launcher-managed install against the live build after the library paints, and the Downloads page, game page and library filter surface the pending update; apply runs through the same install dialog. EA App copies and EAAC titles are never checked here.

### 3.11 Apps (media, streaming, system media)

- `src/features/apps/` owns the shelf and `core/apps.ts` is the registry: every destination (Spotify, Apple Music, YouTube Music, YouTube, Twitch, Kick, Discord, Notes, Screenshots) declares its view, mark, description and palette keywords. Apps are grouped as Media / Streaming / Social / Tools, and a pin keeps one in the sidebar's icon strip. Pins are per app, stored in `efxlve-pinned-apps`; a switched-off app keeps its pin but leaves the strip.
- `core/sidebar-games.ts` owns the game block under the app strip: installed games from every store, pinned games first in pin order, then recently played, with five shared rows. A pin is stored in `efxlve-pinned-games`; adding a pin prunes keys for games that are no longer installed, so a stale pin never blocks the visible slots. The block is the sidebar's flexible region and scrolls on short windows. The library card context menu and the game page's More menu expose the same pin action.
- Spotify, YouTube Music and YouTube are separate pages (`spotify`, `ytmusic`, `youtube`), not tabs in a shared Player page. `src/features/music/` owns all three pages. Spotify keeps the embedded `open.spotify.com` page plus the librespot Connect receiver (`spotify_host.rs`, `spotify/playback.rs`); YouTube Music and YouTube are the normal `music.youtube.com` / `www.youtube.com` pages, so they need no extra player engine, API key or Premium account. Which media apps are enabled is managed on Settings > Appearance > Pages.
- Apple Music, Twitch, Kick, Netflix, Prime Video, Disney+, SoundCloud, WhatsApp, X, Reddit and GeForce NOW are generic web apps, and users can add their own HTTPS web apps: `web_apps.rs` owns one child webview per service and `web-app-view.ts` places it in the page slot. The site owns playback and navigation; the header keeps Reload and Open in browser. Auth and channel popups navigate in the same child because a child webview cannot host a second window. Leaving the page parks an audible child off-screen and suspends an idle one; the minimized-window pass follows the same rule. Each app carries the same Settings > Appearance > Pages switch as a media page; switching it off destroys the child and hides its shelf tile and sidebar pin. The last same-site page is stored when the page is left or its child is stopped, without its fragment or auth query values, and restored on the next visit; the Rust host re-validates the host before creating the child. The injected `web_app_media.js` publishes the page's title, artwork and transport through the URL fragment, and `web_app_media_snapshot` exposes it, so the sidebar mini player and Discord presence follow the site's own player without a second engine. Apple Music playback is the site's web player, so DRM support depends on the platform webview and Open in browser is the fallback.
- `youtube_host.rs` owns the two media child webviews (`ytmusic-player`, `youtube-player`). A page that is making sound is parked off-screen instead of suspended, because WebView2 suspension stops its audio; a paused page is suspended and the task manager can destroy it. Idle-suspension hooks from the main window follow the same rule (`set_idle_suspended`), and Google auth popups navigate in place instead of being dropped. `media_extension.js` drops a parked YouTube video to 144p while keeping the separate DASH audio stream, syncs volume/mute with `#movie_player`, and answers only the dedicated "still watching?" prompt.
- The pages publish their state in the URL fragment (`#efxlve=<json>`) and receive transport commands through an injected function. Remote pages never get the launcher's Tauri IPC.
- The overlay's YouTube library and search read through the same page: `media_library.js` calls the page's own InnerTube browse/search endpoints with its session, flattens videos, playlists, albums and artists, and answers through a serialized `efxlve.local/media-result` navigation queue that `youtube_host.rs` intercepts and hands to the waiting command. A page that did not exist yet is created off-screen at full size so its timers keep running; a suspended page is resumed first. The bridge skips the page's `beforeunload` guard for that internal navigation, because YouTube raises the browser's leave-site dialog while media is loaded. Search is a focused mode: the player card, source pills and section tabs hide so the results keep the widget's height; background polls patch in place without stealing search input focus, audio continues, and closing search restores the view. A green dot on a source pill marks the service that is actually audible.
- `mini-player.ts` (backed by pure helpers in `media-arbitration.ts`) follows whichever source is audible (Spotify page or receiver, YouTube Music, YouTube, and the embedded web apps) and pauses every other audible source - including YouTube vs. YouTube Music - when a new one starts. It shows ads and live streams, hides the track-skip buttons for Twitch and Kick, offers a one-press "skip ad" while YouTube reports a skippable ad, and clears Discord Rich Presence when playback ends. `presence.ts` reports Spotify, YouTube Music and Apple Music as Listening and YouTube, Twitch and Kick as Watching.
- The in-game overlay's Player tab (`overlay-music.ts`, split with `overlay-music-spotify.ts`, `overlay-music-youtube.ts`, and `overlay-music-helpers.ts`) follows the audible source, offers source pills (Auto, a media page, or an embedded web app once it has a track), transport, seek, volume, speed, like, skip-ad, PiP and "Open Player". Its library pane is source-aware: the launcher's Spotify receiver browser for Spotify, and the page-backed playlists / liked / history (YouTube Music) or playlists / watch-later / liked / subscriptions (YouTube) library with search. A page that the overlay created for its library is parked off-screen; opening the app's own page re-shows it at the slot instead of leaving a black child. The embedded web apps join the same model through `web_app_media_snapshot`; their card keeps play/pause, seek and volume, disables next/previous for Twitch and Kick, shows a site-owned-player hint instead of a library, and "Open Player" raises the app page in the launcher (`web_app_open_in_launcher`).
- `system_media.rs` adds one external session to both the idle Home media card and the overlay's media tab: Windows reads System Media Transport Controls on a dedicated MTA worker thread through the `windows` crate (advancing playback position from `LastUpdatedTime` and caching artwork per track), and Linux reads MPRIS through `playerctl` (`\x1f`-delimited fields and cached `file://` artwork). Both query and control share the same session ranking, launcher-owned WebView2 sessions are filtered out, and polling is skipped while a launcher source plays. The launcher never controls another app's window, only what that app publishes to the system media session.
- `youtube_pip/` owns the borderless, always-on-top media PiP window (`youtube-pip`) for YouTube, YouTube Music, Twitch, Kick, Apple Music and the watch pages of the video web apps. The window's main webview is the watch page itself; `youtube_pip.js` injects the 28 px control bar and strips the site chrome, so there is no host/child z-order pair that can hide the video. Bar actions travel through cancelled `efxlve.local` navigations (close, return, corner, drag), click-through is the global `Ctrl+Shift+P` with a visible hint, and opening PiP pauses the source page so audio never doubles. It places itself on the active game monitor, exposes itself in Task Manager, and tears down cleanly on game exit, anti-cheat teardown, or app exit. `youtube_pip.js` publishes the live video id and playback second in `#efxlve=...` so Return to Player resumes the parked page cleanly.
