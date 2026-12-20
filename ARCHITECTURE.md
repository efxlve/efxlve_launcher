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
- **Full Screen Mode** (`src/features/gamepad/fullscreen-mode.ts`) is the console shell. Entering it opens the Full Screen-only Home view (`home`) and resets the console history; leaving Home returns to the desktop view it came from. The desktop winbar, sidebar and page title/search header stay hidden. A slim contextual sub-bar reuses `#page-header` only for page-specific tools (store tabs, profile tabs, library add/import/filter).
- `couch-shell.ts` owns the fixed top bar (Home, Stores, Library, Downloads, Apps; controller/battery, clock, profile, notifications, Menu) and the controller sheets/menu. The menu includes contextual App actions for the focused Apps card and mirrors the active embedded app's own actions (`data-webapp`, `data-music`, `data-discord-act`) before closing the sheet and letting the feature listener act. Menu/palette sheets park embedded children through the existing `coversOpen` rule.
- `couch-home.ts` renders the Full Screen Home from shared state: Continue hero + recent games (`allStoreSummaries` + `compareLibraryRecent`), pinned apps (`pinnedApps`), recent apps (`core/recent-apps.ts`) and download status (`downloadBadgeCounts`).
- The Apps Hub has a console renderer (`renderCouchAppsPage` in `apps-view.ts`) with Pinned/Recent/category tiles and no hover-only controls. X pins/unpins the focused app, Y opens the palette, Start/Menu opens contextual app and hub actions. Desktop keeps its dense card layout.
- Embedded children (Spotify, YouTube/YT Music, generic/custom web apps, Discord, Store) fill the content width above a reserved bottom prompt strip (`--couch-hint-h`). `storeRect()` subtracts that strip. Because native child webviews paint above the launcher DOM, a controller pointer mode handles controller input inside them: the gamepad loop (`couch-pointer.ts`) sends validated `show/hide/move/click/scroll` actions through `couch_pointer::couch_pointer_action` to `couch_pointer.js`, which is initialized in every embedded child host and only draws a cursor plus dispatches DOM mouse events. No launcher IPC reaches the remote page. GeForce NOW and Xbox Cloud keep native pass-through; Store adds LB/RB storefront switching. Focus candidates are empty while an embedded child owns the pointer, so no ring is drawn behind it.
- `on-screen-keyboard.ts` is the text surface for a pad. Any text input selected with A opens a 49-key controller keyboard (digits, QWERTY, locale letters, symbols, shift, caret moves, space, backspace, Done). The real input keeps DOM focus, the keyboard writes through `setSelectionRange` + an `input` event, and `focusin`/scope rules close it when the field or dialog goes away.
- The focus engine remembers the last control per `View` and per dialog (`focusMemory`). Pages mark their first content control with `data-gp-default`; the couch bar no longer claims default focus, so entering Apps starts on the first tile and Down/Up only climbs when intended. B follows the navigation history (`canNavBack`/`navGoBack`); an app page returns to Apps, while an empty stack lands on Home in Full Screen.
- `couch-hints.ts` computes the bottom hint strip per view/focus/embedded state; the gamepad loop rebuilds it when focus changes. LT/RT walk the couch ring (`home, store, library, downloads, apps, profile, settings`), LB/RB switch tabs (or storefronts in Store), Y/Select opens the palette, Guide is a second menu key, and A/B can be swapped. The hint bar hides while a menu, map or keyboard owns the pad.
- Controller vibration is a short `vibrationActuator` pulse on focus moves and presses; the same toggle is in Settings. Closing a sheet and leaving the store in the same click defers the store child restore until `S.view` settles; otherwise an empty native storefront could cover the next page and swallow every click.
- The focus engine lives in `focus-engine.ts`: it owns the ring, the scoped candidate lists, the remembered control per `View`/dialog and the geometry search. The spatial engine scales its direction threshold with the focused control so a transformed card in the same row cannot capture an up/down move.
- Polling runs at requestAnimationFrame cadence with deadzone handling (axes: ±0.55) and falls back to a 40 ms idle timer for a connected but untouched pad. Pointer mode uses the left stick/D-pad for cursor movement, the right stick for scrolling and sends no focus moves.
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

### 3.11 Apps (music, media, streaming, social, tools & system media)

- `src/features/apps/` owns the Live Apps Hub and `core/apps.ts` is the registry: every destination declares its view, icon, description, keywords and group across six categories (`Music`, `Media`, `Streaming`, `Social`, `Custom`, `Tools`). Up to 6 apps can be pinned in the sidebar's drag-reorderable icon strip (`efxlve-pinned-apps`), with live playing/PiP/running dots and unread count badges for Discord, WhatsApp and Telegram.
- `core/sidebar-games.ts` owns the game block under the app strip: installed games from every store, pinned games first in pin order, then recently played (deduplicated across stores by canonical title), with five shared rows. A pin is stored in `efxlve-pinned-games`; adding a pin prunes keys for games that are no longer installed, so a stale pin never blocks the visible slots.
- Spotify, YouTube Music and YouTube are separate pages (`spotify`, `ytmusic`, `youtube`), owned by `src/features/music/`. Spotify keeps the embedded `open.spotify.com` page plus the librespot Connect receiver (`spotify_host.rs`, `spotify/playback.rs`); YouTube Music and YouTube are the normal `music.youtube.com` / `www.youtube.com` pages, needing no extra player engine, API key or Premium account.
- `src-tauri/src/web_apps/` (`mod.rs`, `registry.rs`, `media.rs`, `fullscreen.rs`) hosts 23 built-in web apps - Apple Music, SoundCloud, TIDAL, Deezer, Netflix, Prime Video, Disney+, HBO Max, Crunchyroll, Apple TV+, Plex, Twitch, Kick, GeForce NOW, Xbox Cloud Gaming, WhatsApp, Telegram, X, Reddit, SteamDB, HowLongToBeat, PCGamingWiki and Nexus Mods - plus up to 16 user-defined HTTPS web apps (`custom:<slug>`). `web-app-view.ts` places the active child webview in the page slot and exposes Back, PiP (when supported), Open in browser, Reload and Unload header actions. A player that enters the Fullscreen API (a video's own fullscreen button, Escape to leave) takes the launcher window full screen and covers its client area with the page, then returns to the slot. OAuth/2FA popups matching the allowlist open real popup windows so `window.opener` completes sign-in; same-site popups navigate in place, and third-party external links open in the default browser. Nexus Mods intercepts validated `nxm://` download links and hands them off to the OS-registered mod manager (Vortex / MO2). Leaving a page parks an audible child off-screen and suspends a silent one; an LRU cap keeps at most 4 hidden silent webviews warm (remembering their URLs before closing older tabs), and the 60 s idle reaper unloads long-idle silent tabs.
- `core/game-tools.ts` provides contextual deep links for PCGamingWiki, SteamDB, HowLongToBeat and Nexus Mods from both the Game Page (opening directly inside the corresponding embedded web app when enabled) and the in-game Overlay Home browser chips. Uninstalled Xbox Game Pass titles also offer a one-click Play in Cloud action opening Xbox Cloud Gaming.
- `media_bus.rs` batches every media source, PiP state and WhatsApp/Telegram unread counts into one `media_all_snapshot` / `apps_runtime_status` round-trip, enforces a global 3.5 s cross-source auto-pause cooldown (`media_pause_others`), and runs configurable game-aware automations (`on_game_started` / `on_game_stopped`) to release idle silent webviews, optionally pause background video tabs outside PiP, and duck/restore music volume across gameplay.
- `src/features/gamepad/cloud-passthrough.ts` yields launcher gamepad polling whenever GeForce NOW or Xbox Cloud Gaming is active without an open modal, command palette or couch overlay so controllers drive cloud games directly.
- `youtube_host.rs` owns the two media child webviews (`ytmusic-player`, `youtube-player`). A page that is making sound is parked off-screen instead of suspended; a paused page is suspended and the task manager can destroy it. `media_extension.js` drops a parked YouTube video to 144p while keeping the separate DASH audio stream, syncs volume/mute with `#movie_player`, and answers only the dedicated "still watching?" prompt.
- The pages publish their state in the URL fragment (`#efxlve=<json>` / `#efxlve-webapp=<json>`, leaving foreign SPA routes and OAuth hashes untouched) and receive transport commands through an injected function. Remote pages never get the launcher's Tauri IPC.
- `mini-player.ts` (backed by `media-arbitration.ts`) follows whichever source is audible across Spotify, YouTube Music, YouTube and embedded web apps, pauses competing sources, provides previous / play-pause / next transport controls and clears Discord Rich Presence when playback ends.
- The in-game overlay's Player tab (`overlay-music.ts`, `overlay-music-spotify.ts`, `overlay-music-youtube.ts`, `overlay-music-webapps.ts`) follows the audible source, validates web-app artwork URLs to public HTTPS origins, offers transport, seek, volume, speed, SVOD quick actions (-15s / +15s / Skip Intro), like, skip-ad, PiP and "Open Player".
- `system_media.rs` adds one external session to both the idle Home media card and the overlay's media tab via Windows SMTC and Linux MPRIS.
- `youtube_pip/` owns the borderless, always-on-top media PiP window (`youtube-pip`) for YouTube, Twitch, Kick, Apple Music, supported video web apps and custom web apps, with click-through (`Ctrl+Shift+P` + floating Unlock pill), corner/opacity presets and auto-follow. `youtube_pip.js` pins the playing `<video>` of a streaming watch page (Disney+, Netflix, Prime Video…) to the frame, so a site that lays its player out for the tiny window still fills the picture, while the page's own controls stay on top.


### 3.12 Steam direct downloads (experimental)

- `src-tauri/src/steam/direct/` owns the direct path (`steam_direct_enabled`). On Windows an untouched setting is on once Steam is installed and an account is signed in in Accounts; an explicit toggle in Settings always wins. The existing `steam://` hand-off remains the fallback when the switch is off; direct changes require the Steam client to be closed, and launching stays on Steam (Steamworks DRM, overlay, achievements and cloud saves are untouched).
- Accounts is the single Steam sign-in: `steam_auth` requests the SteamClient platform type, so the DPAPI-sealed refresh token carries `aud: web, client` and serves both Web API calls and CM logon. `steam/direct/auth.rs` reuses the active account session (`steam_auth::active_account`), migrates an older `steam/direct_client.bin` token into the account vault once, and reports `reauth` for a saved web-only token until the user signs in again in Accounts. Only a permanent CM token rejection clears the active account vault; transient maintenance/network errors keep it. Every CM logon carries a fresh non-zero logon ID in `obfuscated_private_ip` and its legacy `uint32` twin, so a launcher session from the same public IP never replaces the user's Steam client session (steamroom's token logon leaves the field unset). `steamroom` / `steamroom-client` (MIT/Apache-2.0) provide the CM connection, PICS, depot keys, manifest request codes, CDN pool, chunk crypto/decompression and delta file assembly.
- `plan.rs` + `content.rs` resolve PICS product info and choose the installed branch (`public` or the ACF beta key), compatible host OS/architecture (32-bit depots are a fallback on 64-bit Windows/Linux; explicit 64-bit wins) and the selected language, with an English fallback when the requested language has no depot. DLC and optional depots are excluded, as are depots restricted to another Steam content realm (`realm`, for example Steam China's `steamchina`); a realm-restricted depot that an older launcher build recorded in the ACF is dropped with its files on the next update or repair, and any kept depot sharing those files is re-verified so the global copy is restored. Shared depots are recorded for the ACF, and the PICS plan already warns about skipped DLC, language fallback and shared depots. `steam_direct_plan` returns that plan to the dialog immediately; `transfer::inspect_plan_content` runs detached on the same CM session (bounded by a timeout and cancelled by a newer plan, update check or job) and emits `steam-direct-plan-warnings` with any `installscript*.vdf` warning and, for an installed update whose old manifests are locally cached, the delta download size of new chunks. Manifests are cached raw under the launcher's Steam direct data directory (app-data on Windows, so portable mode redirects it; legacy home data is copied once); Steam's own `<steam>/depotcache` is also read for Steam-owned installs; the sealed JSON record keeps depot keys and the last file list for offline verification and stale cleanup.
- `transfer.rs` runs one depot job at a time with verify-enabled delta reuse, per-host CDN auth tokens refreshed before expiry, live chunk progress inside large files (updates meter only new chunks, so a huge changed archive still reports its delta), and safe stale-file pruning once across all planned depots (case-aware, canonical-parent containment, union of new files). Chunk retries are cancellation-aware inside the fetcher (the job uses one attempt); update disk preflight reserves growth plus the largest changed manifest file instead of the whole download. It aborts when the Steam client opens or the ACF is about to be written while Steam is running, and preserves partial `.DepotDownloader` staging across pause/failure for Resume to reuse. Short CM sessions for plans, update checks and verify are serialized so a second logon cannot close a running job; only one direct job may run, and cancellation wakes every in-flight chunk fetch. `library.rs` only installs into a registered Steam library's `steamapps/common/<installdir>`, refuses to overwrite an unreadable `libraryfolders.vdf`, inserts a new library into `libraryfolders.vdf` (main and config copies, with verified backups), keeps records with a lock/backup and seals depot keys; `move_game.rs` moves a game folder and ACF to another registered library with disk preflight, rollback before source removal, and never deletes a verified destination when source cleanup fails. `verify.rs` checks file sizes and SHA-1 against the ACF manifests (directory placeholders are folders, never hashed as files; symlink targets are checked; Steam `userconfig`/`versionedconfig` files and locked/unreadable files are not reported as corrupt), streams throttled progress with cancellation during hashing, and repairs only the missing/corrupt files (planning and metering just those files, not the whole depot; existing `userconfig` files stay untouched and a `versionedconfig` is replaced only when its manifest entry changed); `manage.rs` refuses to delete anything outside `steamapps/common` or a folder shared with another app / running game, removes the ACF (and its backup/temp files) only after the folder is gone, and drops the record.
- The frontend wires Settings > Integrations (toggle, shared account status with link to Accounts), the install dialog (library picker with add-library folder, plan sizes/warnings, Steam client fallback), Manage (check update, verify/repair, move to another library, safe uninstall), Downloads rows (pause, resume, cancel) and the `steam-direct-*` events; active direct jobs including move/uninstall join the window close guard, while the Downloads badge follows active direct transfers. Paused rows are stored locally and survive an app restart. Pause cancels the backend job and Resume replays the install over the existing tree, keeping verified files and staged partials. Update checks compare ACF build/depot manifests with the installed branch for launcher-managed records. Open work is tracked in `TODO.md`.

### 3.13 Companion CDN downloads (experimental)

- `src-tauri/src/companion/battlenet_direct/` owns the opt-in Battle.net path (`battlenet_direct_enabled`, off by default). It resolves Ribbit v2 `versions`/`cdns` tables (with the old patch server as fallback), downloads build/CDN/product configs and keyrings, parses BLTE, encoding, install and download manifests, selects the machine's files through tag bitmaps, and writes a local CASC store: `Data/indices/*.index`, `Data/data/data.NNN` with 30-byte envelopes and v7 `.idx` journals, plus `Data/config`. It extracts the install manifest's files with MD5 checks, writes `.flavor.info`, `.build.info` and `.product.db` last, and registers the product in Agent's `product.db` when the client is closed. Launch stays on `battlenet://<family>`; uninstall removes a launcher-managed copy and its records. Direct runs can be resumed from the store, and the initial download runs through `companion_game_action` when the switch is on.
- `src-tauri/src/companion/covers.rs` keeps a static table of Blizzard's public CDN art for Battle.net titles whose product configs carry no images, and the Rust image cache fetches those HTTP-only URLs.
- `src-tauri/src/companion/xbox_direct.rs` owns the opt-in Xbox package download path (`xbox_direct_enabled`, off by default). An XSTS token for `http://update.xboxlive.com` authorises `packagespc.xboxlive.com/GetBasePackage/<ContentId>`; the full MSIXVC file is fetched from `assets*.xboxlive.com` with Range resume and optional SHA-256 verification. Installing and launching still go through the Microsoft Store because MSIXVC content keys come from the device licence service.
