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

## EA direct launch and content

- Mirror's Edge Catalyst launches through the in-process LSX server
  (`src-tauri/src/companion/ea_lsx.rs`): challenge, config, profile, game info,
  entitlements and presence are answered, and the activation `.dlf` is written
  under `ProgramData`. Use it as the reference title for the remaining handlers.
- EA anti-cheat titles (Battlefield, FC) stay on the EA App. Javelin rejects a
  stopped background service with `EC:10701`; do not attempt to bypass it.
  Direct install, update and repair also refuse those titles. The only supported
  improvement is an EA App runtime the launcher starts and closes itself.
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
- A Steam title whose main executable lives outside its install folder (a game
  owned and started by another client) is not matched by PID.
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
(`src-tauri/src/youtube_pip.rs`, `pip.html`,
`src/features/overlay/youtube-pip-window.ts`). Validate: the video (or album art)
fills the frame instead of staying black, the bar drags and snaps corners, Return
restores the video at the same second, and Close/Escape tear the window down.
Press Ctrl+Shift+P to make the page click-through; the bar must show the
"Ctrl+Shift+P to turn off" hint, and the same shortcut must restore the mouse so
Close works again.

## Ubisoft direct install

`src-tauri/src/companion/ubi_direct/` now owns the Demux ownership/manifest
query, the CDN download with resume/reconnect, per-slice verify/repair, the MIT
Uplay R1/R2 shim and the direct launch. Rayman Origins (R1 x86) and
Anno 1404 History Edition (R1 x64, adopted from a client install) both launch
without the Connect process; Rayman's verify pass reports 201/201 files clean.
The install dialog follows the **Settings > Integrations** switch. The library
is built from the PC entitlement list; a store claim the client cannot install
is not imported as an owned game. Assassin's Creed Chronicles China
installs (3.6 GB) but crashes at startup with both tested R1 shims
(0xc0000005); PCGamingWiki lists it as requiring Ubisoft Connect DRM, so it
stays on the client. Open work:

- R2 (`upc_r2_loader`) is implemented and unit-tested. A live loader check on
  the installed Rainbow Six Siege found `upc_r2_loader64.dll`, so R2 detection
  is validated on a real target. Siege is an online/BattlEye title, so direct
  launch stays refused and the client is required. A live manifest inventory
  found `uplay_r1_loader*` in the installed single-player candidates (Far Cry
  3/4, Watch Dogs 1/2, AC Unity, AC China/India/Russia, Splinter Cell, The Crew
  2, Rayman). Ghost Recon Future Soldier also imports
  `ubiorbitapi_r2_loader.dll`; For Honor and Rainbow Six Siege are the online R2
  titles. The online ones are not used for shim launch validation.
- The install button follows one **Settings > Integrations** switch instead of a
  per-game direct/client chooser. The direct dialog shows the compressed
  download and disk sizes, the default base is `<home>/Games/Ubisoft`, and
  Settings > Downloads can change that base. Anti-cheat titles are handed to
  Ubisoft Connect before a useless download.
- An existing Connect install can be adopted from Manage without moving or
  re-downloading it, moved to a library folder (the record and both registry
  families are updated), and released back with its official loaders restored.
  Adoption falls back to the local `uplay_install.manifest`/`state` when the
  session is offline, so a signed-out user can still leave the client. A
  successful online install or adopt also writes `efxlve_install.json` beside
  the game; re-adopt and verify can then run entirely offline. Anno
  1404 History Edition was adopted, moved to `C:\Users\Efe\Games\Ubisoft`, and
  launched directly with no Connect process. Online titles (R6, For Honor)
  still need the client if they are played again.
- A CDN edge that drops a slice body no longer aborts a multi-gigabyte install:
  the installer re-signs the remaining slice window and continues, and a run
  aborts only after repeated failures at the same point.
- Update checking compares the recorded CDN manifest id with the manifest
  ownership reports now, and Manage offers Check for updates. Applying an
  update or repair stages modified files as `.efxlve-old`, copies intact 1 MiB
  slices locally, and downloads only changed or missing slices from the CDN. A
  launch also checks in the background once the game is already starting and
  raises a toast when a newer manifest exists.
- The R1 shim records unlocks in `upc.json` and preserves earned IDs across
  launches. When no achievement schema is cached locally in Ubisoft Connect or
  `<app_data>/ubi-achievements`, a signed-in ownership response supplies the
  product configuration's `achievements:` spec and `ubi_achievements` downloads
  the archive from `https://static3.cdn.ubi.com/orbit/uplay_launcher_3_0/assets/<spec>`
  into `<app_data>/ubi-achievements`. This also runs before a game is installed:
  Watch Dogs 2 resolves its owned base product and shows 56 locked achievements
  from the downloaded archive. A title the account only has as a store claim is
  not imported into the library at all. If an older cache still carries one,
  the drawer keeps an explicit "open it once in Ubisoft Connect" state instead
  of claiming the game has no achievements. Earned timestamps come from the
  local spool first; when it has no record,
  `ach_frontend` answers the account's own progress over Demux, so a game
  played on another PC still shows its unlocked achievements. Without a
  session, `upc.json` still seeds
  fallback slots (`1..=64`) and only surfaces unlocked fallback entries until a
  named schema archive is available.
- Ubisoft saves are local folders. `companion/ubi_direct/saves.rs` resolves the
  shim, Connect and user profile layouts (`Documents`, `Saved Games`,
  `%APPDATA%\Ubisoft`, `%LOCALAPPDATA%\Ubisoft`, `%PUBLIC%\Documents`, including
  edition-suffixed store titles) for the existing cloud providers; the
  scan folds punctuation and accepts the short store spelling
  (`Watch_Dogs 2`, `Rainbow Six - Siege`). The first direct launch imports
  classic Connect slots (`548` header) into `Saves/<uplay|product id>`, never
  overwriting a direct save; newer Connect slots (`36` header) use a different
  payload and stay with the client. Manage also offers **Import Connect saves**
  for a direct install, so the copy can run before the first launch, and
  **Ubisoft Connect Cloud** reads the slot filenames from
  `/v1/profiles/<id>/entities?name=upcCloudSaveUplayId_<uplay id>` and asks
  `cloudsave_service` for each filename (`1`, `3`, ...), writing the signed S3
  object into the client's `<account>/<uplay id>` folder without overwriting a
  local slot; classic slots are then copied into a direct install. A live
  Rainbow Six Siege download returned `1.save` (86,051 bytes), `3.save`
  (29,492) and `4.save` (73,868), all with the 36-byte header the client uses.
  The bundled Ludusavi index now resolves save folders for titles outside those
  layouts; an explicit custom path still wins.
- Online/anti-cheat titles (R6/BattlEye) and Connect-only DRM titles stay on the
  client. This is closed by design: BattlEye, Denuvo and their licenses are not
  bypassed. Direct adopt and launch both check the title and install folder
  before the shim is deployed and refuse the title with a clear message.
- Orbit R2 (`ubiorbitapi_r2_loader`) titles need the Connect client. This is
  also closed by design: no compatible open-source R2 loader exists, so the
  launcher will not substitute one. The remaining Ubisoft verification is a
  live cloud-save download, which needs a signed-in account.

## Web apps field pass

- Apple Music: sign in and confirm playback in the embedded page on Windows
  (WebView2) and Linux (WebKitGTK). DRM support varies by platform; the header's
  Open in browser is the fallback.
- Twitch and Kick: sign in, open a channel, let chat and the player run, then
  leave the page and return. Confirm the page is parked while audio continues
  and that the session survives. Kick may ask for its bot challenge once.
- Mini player and Settings: start a track or stream in each of the three pages
  and confirm the sidebar card shows its title/art, its transport works, the
  other source pauses and Discord presence follows (the URL-fragment bridge).
  Switching an app off in Settings closes its page and removes its tile and pin.
- Overlay Player tab: with a web app playing, open Shift+Tab and confirm the
  card shows its title/art, play/pause, seek and volume reach the page, the
  Twitch/Kick skip buttons stay disabled, and Open Player raises the app page.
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
