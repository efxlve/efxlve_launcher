# TODO

Open work only. Delete the item when it lands.

## itch.io

- OAuth sign-in waits for a registered itch.io OAuth application; the API-key
  login is the current path.
- The butlerd flow needs a real-account pass for a large library, an update and
  a launch on Windows.
- HTML5, shell and URL uploads open the itch.io page in the store view; there is
  no in-app HTML5 runtime.
- Importing an existing itch.io app install is wired through
  `Install.Locations.Scan`; it still needs a pass with a real receipt folder.
- Prerequisite-heavy titles use the direct executable path. butlerd's `Launch`
  (prerequisites and manifest actions) is not wired.
- Linux/macOS: a target that reports a `wine` runner is still started directly;
  route it through `src-tauri/src/compat/` before the port is called ready.
- Non-game itch.io products (assets, soundtracks, tools) are filtered out of the
  library. Add a category view if players want them.
- butler is pinned to 15.32.0 and has no user-visible update action yet. Add a
  Settings action that stops the daemon, clears the version marker and
  re-downloads the pinned release when it is bumped.

## GOG downloads field pass

- The pinned gogdl helper is v1.4.1 and `ensure_binary` replaces an older or
  damaged `bin/gogdl` after SHA-256 verification. Live pass still needed on a
  signed-in account: confirm an existing v1.3.1 binary is replaced on the next
  launch, then install a game, pause/resume it, cancel and resume another, kill
  the launcher mid-download, and confirm every interrupted GOG transfer keeps
  its own row and saved percentage across restarts without restarting from
  zero. Also confirm an interrupted update and an add-on install keep the base
  and installed DLC files, and that a completed install left unrecorded by an
  exit is registered without downloading the files again.

## EA direct launch and content

- Mirror's Edge Catalyst launches through the in-process LSX server
  (`src-tauri/src/companion/ea_lsx.rs`): challenge, config, profile, game info,
  entitlements and presence are answered, and the activation `.dlf` is written
  under `ProgramData`. Use it as the reference title for the remaining handlers.
- EA anti-cheat titles (Battlefield, FC) stay on the EA App. Javelin rejects a
  stopped background service with `EC:10701`; do not attempt to bypass it.
  Direct install, update and repair also refuse those titles. The hand-off now
  drops the EA App window to the tray once the game process appears. Whether
  `EABackgroundService` alone, without `EADesktop.exe`, satisfies Javelin is
  still untested on a real title.
- Non-EAAC installs, updates and repairs run through the content service:
  `ea_content.rs` resolves the live build, reads the ZIP central directory,
  streams entries with CRC checks, resumes from verified files and reports
  progress; `ea_install.rs` selects the install, update or repair touchup
  parameters. The install dialog, Downloads row and Manage check/verify/repair
  actions are wired. Pre-DiP packages with the `<executable>` touchup block
  (Mirror's Edge, Dead Space 2) use the same installer; disc-only packages
  (`__Installer/DISK1` or no manifest) go to the EA App.
- A direct launch failure for a launcher-owned install now reports the error
  instead of silently opening the EA App, which could download a second copy.
  EAAC and EA App-installed legacy titles still use the EA App fallback.
- DiP titles that still carry `Core/activation.exe` are OOA titles: their
  activation UI hands the launch to the EA App. The game page and the install
  dialog both show the EA App requirement; they are not direct-launch targets.
- Pre-DiP launch uses the `executePathOverride` from EA's `legacyOffers`.
  Dead Space 2 resolves and starts, but on this machine the game stops at
  "Could not initialize display hardware" (a graphics issue, not a license
  rejection). Its 16.9 GB content package also carries the `<executable>`
  touchup, but a live pre-DiP install is still pending. Mirror's Edge (6.1 GB,
  4008 files) now installs from the content service into `<home>/Games/EA` and
  its process starts through the legacy path; the SecuROM-era build has not
  been played past the process start.
- Direct installs default to `<home>/Games/EA`, matching Epic, GOG and Amazon;
  the old `.config/efxlve/ea-games` folder stays visible. Existing EA App
  installs under Program Files update through a one-shot elevated copy of the
  launcher (`--ea-content-worker`); Windows shows a UAC prompt. Over-the-shoulder
  elevation with a separate administrator account is not supported because that
  copy would not see the user's EA session.
- Approving a real UAC prompt for a Program Files update is still a manual pass.
  The shell launch, process wait and exit-code path are covered without
  elevation.
- `touchup.exe` registers a direct install with the EA App. The elevated worker
  runs it with the same rights as the EA App installer; without elevation the
  files stay playable through the launcher's own scan, but the EA App may not
  list the copy.
- `downloadUrl.syncUrl` updates are validated: corrupting one 254-byte file made
  the sync pass restore it (`files=1, bytes=254, skipped=311`), and a clean run
  skipped 312 files / 22.29 GB in one scan. The sync ZIP carries 312 full files
  plus 365 `.eaPatchDiff`/metadata entries; its `eaPatchInfo`/`eaPatchImpl` are
  unfilled EA templates (`Your Patch 1 Id...`, `http://YourPatchServer/...`).
  The binary delta format is undocumented, so the launcher uses the full-file
  entries and the full package as fallback.
- The older 1.0.62.0 build is offered by `availableBuilds` (20.76 GB) with its
  own sync ZIP, but its `eaPatchInfo`/`eaPatchImpl` are the same unfilled
  templates and its `ICU.tps.eaPatchDiff` is byte-identical to the live one.
  Installing that 20.76 GB build was deliberately skipped: it would only repeat
  the full-file sync path, not exercise a usable binary delta.
- Remaining EA blockers are user/environment facts: UAC approval for an elevated
  touchup, Dead Space 2's display-hardware error, and EAAC's mandatory EA App.
- Direct uninstall reads `<uninstall><path>` from the local installer manifest,
  resolves the registry `UninstallString` (including the 32-bit view) and runs
  the game's `Cleanup.exe`. A launcher-owned folder without a registry record is
  removed directly. Program Files uninstallers may still need an elevated
  launcher.
- EA cloud saves work in both directions. `ea_cloud_status` takes the account
  lock, lists the remote saves, compares each one with the copy on disk by size
  and MD5 and hands the lock back; `ea_cloud_restore` authorizes the differing
  hrefs, snapshots each file and writes the download; `ea_cloud_upload` takes
  the write lock, sends the local files the cloud lacks and rewrites the
  manifest after they land. The protocol is in `docs/CLOUD_SAVES.md`. Still
  open: a pass against a live account.
- Add-ons are listed per game (`ea_dlc_list`), linked to their base through the
  master title id and installed into the base game's folder. "Installed" comes
  from this launcher's install record or from the content id the base game's own
  `__Installer\installerdata.xml` lists, so an add-on the EA App installed into
  the same folder reads as installed too. A live catalog with add-ons and a real
  add-on package are still unverified.
- `GetAllGameInfo` reports the launch's own name, version and language. No local
  source carries a release date, so the response sends the protocol's zero
  sentinel instead of another title's date; wire a real date when the owned
  catalog exposes one.

## Media archive (disc / USB)

- Windows IMAPI2, Linux `xorriso` and macOS `drutil` burn/erase paths are
  implemented and covered by mocked-tool tests. They still need a pass on real
  CD-R, DVD-R, BD-R and BD-RE media on each platform.
- Reed-Solomon parity is wired into pack and restore. Format version 3 writes
  four `.efxpar.NNN` files per volume and places them on the next disc/folder,
  stores a SHA-256 for every data shard and every parity file, and restores up
  to four damaged shards per volume. A missing volume can be rebuilt when its
  data-shard count fits the parity shards; the opt-in **Full volume recovery**
  mode raises parity to the volume's data-shard count (about 2x archive size)
  so any one whole disc can be rebuilt. Real-media validation is still open.
  Older launchers reject v3 instead of misreading the extra files.
- The standalone `efxlve-restore.exe` (`src/restore_main.rs`) ships with the
  portable zip and as a release asset. It still needs a pass on a clean Windows
  machine without the launcher. Scope it as file recovery, not a store
  replacement: GOG and custom archives restore directly; Steam, Epic and Amazon
  still need their client and an account that owns the game, so the tool only
  puts files in place and hands off to the client's install/verify step. It
  never bypasses DRM and does not write local store records.

## Linux/macOS: packaging and validation

- Tagged releases still publish Windows only. The manual **Package** workflow
  builds unsigned Linux (.deb/.rpm/AppImage) and macOS (.app/.dmg) artifacts, and
  now also builds an unsigned Flatpak bundle; Flatpak signing/publishing and macOS
  signing/notarization are still open.
- Real-hardware pass for game launch, Proton prefix preparation, Steam library
  detection, store webviews and path case sensitivity.
- A Unix global overlay hotkey; today the overlay opens from the launcher header
  and tray. Wayland compositors may also ignore the panel's position and
  always-on-top request, which needs a layer-shell path.
- Screen capture, clips, HUD/FPS and taskbar badges remain Windows-only and are
  hidden on Unix.

## Screenshot hotkey field pass

The hotkey follows the game in front from any store, including a Steam launch,
and a black desktop grab is retried through Desktop Duplication. Still open:

- An administrator game blocks `GetAsyncKeyState` from the normal launcher
  process (UIPI); only a signed `uiAccess` build or an elevated helper sees the
  key.
- A launcher's client is followed through the process tree even when it is
  installed outside the registered folder, which covers the Epic wrapper that
  boots a publisher launcher (Silver Palace). The chain needs a live ancestor:
  a client the launcher detaches (it exits first, or starts it through an
  elevated broker) is still not matched by PID.
- A game on a non-primary monitor is still captured from the primary display.
- With the default F12, Steam's own screenshot key captures the same frame;
  Steam titles need a different launcher key.

## GPU recorder field pass

Rates above 30 fps now record through DXGI Desktop Duplication and Media
Foundation H.264 + AAC into an MP4 (`clip_dxgi.rs`, `clip_mf.rs`); 15/30 fps keep
the MJPEG AVI writer as the fallback. Validate on a real game at 60 and 120:
the file opens with picture and sound in sync, the measured rate in the log is
close to the requested rate, and the game keeps its frame rate. MP4 clips get a
Media Foundation thumbnail, frame grab and duration; trim and join re-encode
through Media Foundation (AVI trimming still copies chunks).

Files: `src-tauri/src/legendary/clip_recorder.rs`,
`src-tauri/src/legendary/clip_audio.rs`,
`src/features/screenshots/ss-settings.ts`.

## Ghost mode field pass

Pinned widgets now stay over the game as a click-through HUD when the panel
closes (`src-tauri/src/overlay/ghost.rs`). Validate on a borderless game and a
multi-monitor setup: the pinned card keeps its place, clicks reach the game,
Shift+Tab restores the panel, a pinned music card keeps updating, and the ghost
tears down when the game exits.

## HUD 2.0 field pass

The native HUD and the Performance tab now show 1% / 0.1% frame-time lows from
the ETW ring (`src-tauri/src/overlay/metrics/etw.rs`). Validate against
PresentMon on a 60 Hz and a high-refresh title: the 1% low should appear after
~2 s, the 0.1% after ~17 s, and both should track PresentMon within ~2%. The
Performance tab also plots the last 1024 frame times as a frametime graph.
Validate the HUD appearance modes on a real game: minimal/compact/full, all four
corners on a multi-monitor and scaled display, and the text color over a bright
scene. Then validate CPU/GPU temperatures and CPU/GPU power on NVIDIA and AMD
machines (CPU temperature is vendor-neutral, CPU power uses the Windows Power
Meter counter when the firmware exposes a processor/package instance, and NVML
only loads on NVIDIA). Validate the graph against PresentMon's frametime trace.

## Audio mixer field pass

The Audio tab now lists the master bus and every session on the default output
endpoint (`src-tauri/src/overlay/audio.rs`). Validate on a real game and a
browser: per-app volume and mute, system sounds, a device switch, and a session
that starts or stops while the tab is open.

## Crosshair field pass

The Settings tab now draws a native, click-through crosshair over the game
(`src-tauri/src/overlay/crosshair.rs`). Validate on a borderless game: the
reticle sits at the monitor centre, the configured hotkey (including a custom
combination) toggles it, the outline stays readable on bright scenes, and it
disappears when the game exits. Then do the field pass on exclusive fullscreen
and validate the per-game profile.

## Achievement pins field pass

The game page and the Achievements widget now share one pinned set of up to six
achievements per game; reopening a title or the overlay restores its order, and
pinning the widget keeps the section as a compact ghost HUD. Validate on a real
game: pin from the achievement detail and from a row, reorder the pinned section,
look at the screen, restart both windows and confirm the same order, unlock a
pinned achievement and confirm it stays with a check, then switch to a second
game and confirm its pinned list is its own. The list filters by all, unlocked,
locked, near and hidden, with hidden rows inline.

## Notes image field pass

The overlay note editor now accepts a pasted image: it is resized and
JPEG-compressed, stored in the note's `images` array, and rendered by the
preview in the overlay, the launcher Notes page and the game drawer
(`src/features/notes/`). Validate with a real screenshot and a map. Pasted images
are now written under `<app data>/note-images` and the note stores their paths;
data URLs in an older notes file migrate on the next read.

## Browser PiP field pass

The browser's PiP button shrinks the window to a 16:9 corner player and keeps it
when the panel closes (`src-tauri/src/overlay/browser.rs`,
`src/features/overlay/browser-window.ts`). Each background tab also has its own
PiP button that switches to that tab and enters the corner player in one action,
so a guide can be sent over the game without activating it first. Validate on a
borderless game and a multi-monitor/DPI setup: the player lands in the selected
corner (top-right by default), the corner button moves it, the page fills the
frame, the PiP bar restores and closes, the game keeps focus after close, and the
browser reopens at full size. Then test the per-tab button on a second tab.

## YouTube PiP field pass

The Player header's PiP button opens the floating YouTube / YouTube Music window
(`src-tauri/src/youtube_pip/`, `src-tauri/src/youtube_pip.js`). Validate: the
video (or album art) fills the frame instead of staying black, the injected bar
drags and snaps corners, Return restores the video at the same second, and
Close/Escape tear the window down. Press Ctrl+Shift+P to make the page
click-through; the bar must show the Ctrl+Shift+P hint, and the same shortcut
must restore the mouse so Close works again.

## Ubisoft direct install

`src-tauri/src/companion/ubi_direct/` owns the Demux ownership/manifest query,
the CDN download with resume/reconnect, per-slice verify/repair, the install
record, adopt/move/release and the launch. The launcher installs every owned
Ubisoft title (including anti-cheat titles) from Ubisoft's CDN and never
supplies a loader. A title that imports a Uplay loader (`uplay_r1_loader*`,
`upc_r2_loader*`, `ubiorbitapi_r2_loader*`) or runs an anti-cheat service is
started by Ubisoft Connect, which answers that loader and owns the licence
check. A title without a loader starts directly, so the client stays closed
for it.

- The install dialog follows one **Settings > Integrations** switch, on by
  default (launcher downloads from Ubisoft's CDN; Ubisoft Connect starts the
  game). Turning it off delegates installs to Ubisoft Connect and disables all
  Demux and Ubisoft session calls (`ubi_direct_probe`, remote achievements,
  achievement metadata refresh, background sync, update checks and API
  playtimes). Because Ubisoft enforces one live Demux socket per account,
  `connect()` refuses while `upc.exe` is running and the install dialog offers
  **Close Ubisoft Connect & continue** (refusing if a Ubisoft game is running).
  The launcher never re-mints or rewrites `ubi_session.bin` on startup while
  Connect is installed; a fresh session is created only on explicit sign-in
  from Accounts. Ubisoft CDN downloads are serialized through a lock so two
  installs never open competing Demux sockets, and active transfers participate
  in the window close guard and sidebar Downloads badge.
- An existing Connect install can be adopted from Manage without moving or
  re-downloading it, moved to a library folder (the record and both registry
  families are updated), and released back to Connect. Adoption falls back to
  the local `uplay_install.manifest`/`state` when the session is offline. A
  successful online install or adopt writes `efxlve_install.json`,
  `uplay_install.manifest` and `uplay_install.state`, and seeds registry keys
  for both `product_id` and `uplay_id`.
- Launch seeds the registry keys first (even when `client_launch` is set) and
  hands loader/anti-cheat titles to `uplay://launch/<uplay|product id>/0`. Once
  the game process appears, `client_diet` minimizes visible Connect (`upc.exe` /
  `UbisoftConnect.exe`) windows asynchronously without activating them — only
  when our launch opened or surfaced Connect, never touching login or update
  prompts.
- A CDN edge that drops a slice body no longer aborts a multi-gigabyte install:
  the installer re-signs the remaining slice window and continues, and a run
  aborts only after repeated failures at the same point.
- Update checking runs automatically in the background when CDN installs are on
  and Connect is closed (`ubi_direct_check_updates`), flagging outdated titles
  across Library, Game Page, context menu and Downloads > Updates while
  reconciling `uplay_install.state` if Connect already updated the folder.
  Applying an update or repair stages modified files as `<name>.efxlve-old`
  (preserving the original extension so `.dat`/`.fat` siblings never collide),
  copies intact slices locally, downloads only changed/missing slices, removes
  obsolete manifest files, and emits completion/failure events.
- Achievement schemas come from the product configuration's `achievements:` spec
  and `https://static3.cdn.ubi.com/orbit/uplay_launcher_3_0/assets/<spec>`;
  earned progress reads the local spool first and, when the game was played on
  another PC, the account's own progress over Demux. A store claim the client
  cannot install is not imported as an owned game.
- Ubisoft saves are local folders; the resolver's order is in
  `docs/CLOUD_SAVES.md`. Manage offers **Import Connect saves** for a launcher
  install, and **Ubisoft Connect Cloud** writes a signed slot into the client's
  `<account>/<uplay id>` folder without overwriting a local one.
- Open: a live cloud-save download round trip on a signed-in account, and a
  live desktop pass verifying Connect window minimization with `upc.exe` and an
  installed Ubisoft game (the Win32 minimizer and launch-state logic are
  implemented and unit-tested, but need a real installed game pass).

## Web apps field pass

- Full Screen pointer mode: a physical controller pass with Xbox, DualSense and
  Switch remains for Home, Apps, Spotify/web apps, Discord and Store LB/RB on
  the Windows Tauri window, plus the pointer script on Linux/macOS WebKitGTK.
  Automated coverage exists for the pointer script DOM actions, controller
  hints/focus restore and Rust bridge; the Tauri window layout and child
  placement are verified on Windows.
- Apple Music: sign in and confirm playback in the embedded page on Windows
  (WebView2) and Linux (WebKitGTK). DRM support varies by platform; the header's
  Open in browser is the fallback.
- Twitch and Kick: sign in, open a channel, let chat and the player run, then
  leave the page and return. Confirm the page is parked while audio continues
  and that the session survives. Kick may ask for its bot challenge once.
- Promoted apps: open Netflix, Prime Video, Disney+, SoundCloud, WhatsApp, X,
  Reddit and GeForce NOW, sign in where required, and confirm the page paints,
  the header controls work and the app survives a leave/return cycle.
- Mini player and Settings: start a track or stream in each app and confirm the
  sidebar card shows its title/art, its transport works, the other source pauses
  and Discord presence follows (the URL-fragment bridge). Switching an app off
  in Settings closes its page and removes its tile and pin.
- Overlay Player tab: with a web app playing, open Shift+Tab and confirm the
  card shows its title/art, play/pause, seek and volume reach the page, the
  Twitch/Kick skip buttons stay disabled, and Open Player raises the app page.
- PiP across services: open YouTube, YouTube Music, Twitch, Kick, Apple Music
  and a Netflix/Prime/Disney watch page in PiP; confirm a browse page is refused
  with the clear "no video" message, Return lands on the same page/second, and
  click-through/unlock works on a second monitor and at 125/150% DPI.
- Last-page restore: leave a Twitch channel and an Apple Music album, restart
  the launcher, and confirm each app reopens the same page. A sign-in or
  external URL in storage must fall back to the app's home page. Stop the page
  from the Task Manager and reopen it; it should return to the same page.

## New surfaces field pass

- Download finish actions: run a real queue with **Sleep** and **Shut down**,
  confirm the countdown restores a tray-hidden window, cancels on a new
  download, pause, failure or cancel, and runs only after 60 seconds.
- Steam launch modes: with the client closed, bind a game to a second account
  and offline mode, confirm `loginusers.vdf` is backed up and verified, the game
  starts, and a running client is refused with the clear message. Restore the
  backup and confirm the next default launch clears the offline flag.
- Encrypted profile: export with a password, import it on a fresh profile, and
  confirm a wrong password is rejected while an older plain `.efxprofile` still
  imports. Then restore from the cloud to confirm the unencrypted cloud path is
  unchanged.
- Batch move: move two Epic games across drives, kill the launcher mid-copy,
  and confirm the next start removes the staging folder and repairs
  `installed.json`. Confirm a drive root, a home folder, a symlink and a target
  inside the game folder are all refused.
- Multi-note tabs: open three notes for one game, switch between them while the
  700 ms save is pending, and confirm no note is duplicated or overwritten.

## Companion CDN downloads

- Battle.net direct installs (`src-tauri/src/companion/battlenet_direct/`) need a full live pass on a real title: plan, download, extract, Battle.net Locate/Play adoption, launch and uninstall. Tag selection is covered for WoW/Diablo III/StarCraft II/Heroes of the Storm/Diablo IV/Overwatch 2 and picks Windows/desktop defaults for Hearthstone; storefront and texture variants of other titles may need product-specific tags. BLTE encrypted chunks are stored raw for the game client but are not decrypted during install-file extraction; if an install manifest file is encrypted the run stops with a clear key name.
- Xbox direct package downloads (`src-tauri/src/companion/xbox_direct.rs`) need a live signed-in pass for Display Catalog lookup, `GetBasePackage` and a real `.msixvc` download. Turning the downloaded package into an installed game still needs the device licence/content-key flow (`licensing.mp.microsoft.com` SPLicense/CIK), MSIXVC decryption and Windows package registration; upstream open-source MSIXVC2 support is still incomplete, so the Store hand-off stays the install path.

## Steam direct downloads

`src-tauri/src/steam/direct/` (experimental; on by default on Windows once Steam is installed and an account is signed in) downloads, updates, verifies, repairs, moves and safely uninstalls Steam games from Steam's CDN; see `ARCHITECTURE.md` §3.12. Live Spacewar (480/481) install, clean verify, corrupt-file repair, resume over partial files, delta update check, cancellation and uninstall pass on Windows with Steam closed; the real Steam client loads the written ACF and marks app 480 installed. The install dialog adds library folders, Manage moves an install to another registered library, and Downloads pauses/resumes a transfer; all 16 locales carry the Steam direct strings. Steam Direct reuses the launcher's single Accounts sign-in (a SteamClient-audience token); legacy direct-only sessions migrate once, and old web-only saved tokens prompt one re-sign-in in Accounts.

- DLC depots and `installscript.vdf` redistribution steps are not downloaded or executed by the direct path; plans warn about DLC depots and detected install scripts and shared depots, and the install dialog keeps the "Install with Steam client" hand-off for titles that need them. Shared depots are recorded in the ACF and Steam installs them on first launch. Depots restricted to another Steam content realm (`realm`, for example Steam China's `steamchina`) are excluded from global plans; a realm depot an older launcher build recorded in the ACF is removed with its files on the next update or repair, and kept depots that shared those files are re-verified.
- Old manifests can be blocked by Steam; direct-managed installs keep the previous manifest's file list in their record, and Steam's own `depotcache` is read for Steam-owned installs, so both paths remove stale files when the CDN will not serve the old manifest. Only an install whose old manifest is in neither place falls back to a full update without stale-file removal. A real owned commercial title (not only Spacewar) still needs a live field pass, plus live sign-in checks for the password/email-code path and QR phone approval on a second account.
- A multi-depot update writes each finished depot into the game folder before the ACF is replaced; if a later depot or the ACF write fails, Steam sees the old ACF with some updated files until Resume or Repair finishes. Partial `.DepotDownloader` staging is preserved, so Resume reuses it and converges the tree. Verify and repair stream progress and can be cancelled during hashing; repair now re-downloads only bad depots.
- Linux/macOS keep the `steam://` hand-off; direct file transfer and Steam runtime/Proton integration are Windows-first.

## Mod support

Model, phases and acceptance criteria live in `docs/MOD_SUPPORT.md`.

- Phase 1 is half done: `src/core/mod-sources.ts` resolves a game to its mod
  pages and `src/core/mod-sources.test.ts` covers the fallbacks. The link card
  now calls it, so the Nexus row opens the game's own page instead of the empty
  search page the old URL returned.
- The source table has eleven rows. Steam Workshop is the only source that
  resolves exactly without one, because the app id is already in the summary.
- mod.io and GameBanana stay out of the card: neither site's search URL could be
  verified, so each needs a checked fallback before it ships.
- The card is on the single game drawer, so every store and a custom entry reach
  it; there is no separate Steam surface to build.
- Nobody has opened the card in a running app yet. It is verified by the build,
  the resolver tests and the bundle, not by eye.
