# In-Game Overlay — Product & Technical Roadmap

The overlay ships: the Shift+Tab panel with deep obsidian surfaces and
WCAG-verified launcher accent sync (togglable in Overlay Settings), a compact
icon-first floating command bar (with contextual PCGamingWiki / HowLongToBeat /
SteamDB / Nexus Mods links, live mini-media capsule, layout presets and a
`Ctrl+K` Quick Command Palette), a native performance HUD plus a toggleable
compact telemetry strip with 1% / 0.1% frame-time lows and a 60 Hz frametime
graph, screenshots, notes with pasted images, achievements, a single-surface
media Player with grouped source picker (Spotify, YouTube, web apps and SMTC),
a per-app audio mixer, an external crosshair, a pinned-achievement HUD, a
picture-in-picture guide player and Discord status. Controller-first navigation
is in. ETW FPS is API-agnostic but needs the Windows "Performance Log Users"
permission, so the overlay offers a one-time enable action and explains the
sign-out. Discord voice read/write waits on the Discord app review noted below.

Pinned widgets survive the close: Shift+Tab drops the panel into ghost mode,
where only the pinned cards stay on screen as a click-through HUD and the game
keeps every click and key. Shift+Tab again restores the interactive panel.
Widgets support 12px magnetic edge/sibling snapping, double-click header
shading and a quick pinned-HUD opacity cycle button right in the header.

The panel does not import `browser-window.ts`; a fully hidden window stops the
clock, media, clip and gamepad work, while a ghost HUD keeps the clock/media/clip
work its pinned cards need and stops only the pad poll. Widget placement is
clamped below the floating command bar with a default tiling, and Settings →
Appearance has a widget-layout reset. The Discord tab opens with one centered
connect card, and its message/send accents follow the launcher tokens.

Target platform: Windows first (Linux/macOS later).

A Steam-like overlay hosted by Efxlve Launcher: one hotkey opens a panel over any
running game with screenshots, notes, achievements, performance stats, music and
Discord — **without DLL injection**. This document captures the research, the chosen
architecture, the feature scope and the phased plan.

---

## 1. Goal & non-goals

**Goal:** a functional in-game interface (default `Shift+Tab`) that shows, over the game:

- performance HUD: FPS, frame-time graph, 1% / 0.1% frame-time lows, CPU, GPU, RAM/VRAM (toggles)
- screenshots: capture, gallery, open folder
- notes: per-game notes with checklists and pasted images, autosaved
- achievements: the game's pinned goals, with up to six in the pinned section and HUD
- music: Spotify/any player via Windows media controls
- audio: per-app volume and mute on the default output device
- crosshair: a safe external reticle at the centre of the game monitor
- browser: tabs and a picture-in-picture guide player
- Discord: presence + voice channel widget
- quick actions: store page, manage, session playtime, exit overlay

**Non-goals (v1):** DLL injection / API hooking, drawing inside the game's swapchain,
voice chat of our own, streaming/recording, Linux/macOS (design keeps them possible).

---

## 2. Research findings

### 2.1 How Steam's overlay works

Steam injects `GameOverlayRenderer64.dll` into the game process and hooks the present
path (`IDXGISwapChain::Present`, D3D 8–12, OpenGL, Vulkan), then draws into the swap
chain and captures input with its own hooks. It is deeply integrated (and
anti-cheat-whitelisted) but it is exactly the class of technique that costs a small
project stability, anti-cheat risk, and per-API maintenance. It is also not silent:
users complain about the injected DLL even when the overlay is disabled.

**Conclusion:** do not inject. A third-party launcher cannot be Steam.

### 2.2 External overlay — the model that fits us

An external overlay is a layered, topmost, transparent window placed over the game
window by the compositor (DWM). Windows flags: `WS_EX_LAYERED` (+ `WS_EX_TRANSPARENT`
for click-through, `WS_EX_NOACTIVATE`, `WS_EX_TOOLWINDOW`). This is the Crosshair X /
Xbox Game Bar / Overwolf model: no injection, no memory access, the game and the
anti-cheat simply see another window.

- Anti-cheat: BattlEye's FAQ says non-cheat overlays are "generally supported unless
  desired otherwise by the game developers"; tools that avoid injection/hooking state
  they run across EAC/BattlEye/VAC without ban reports. No guarantee exists — ship a
  per-game opt-out and a small curated blocklist for games that reject overlays. The
  launcher now enforces this for every store: a title whose name or install folder
  names BattlEye, EAC, Vanguard, XignCode, GameGuard, ACE or a similar service is
  forced off, and every overlay surface (panel, toast, HUD, crosshair, metrics, PiP)
  is torn down. The launcher itself stays a normal, visible window; a normal window
  is not what anti-cheat targets, and hiding it would only make the app harder to
  use. Nothing is injected or hooked. The game page shows an Anti-cheat protection
  notice above About the Game: it names the service and offers a per-game opt-in.
  The choice is stored per title, so a game listed by two stores (Rainbow Six on
  Ubisoft and Epic) shares one answer; the overlay stays off until the reader
  turns it on and the backend remembers the same decision for the session.
  Achievement cards follow the same rule: anti-cheat titles start muted, the
  notice carries a second switch for them, and the Rust unlock path re-checks
  the active game so a stale watcher cannot put a card (or an unlock souvenir)
  over a protected title.
- **Windows ↔ WebView2 constraint (critical):** per-pixel transparent WebView2 and
  click-through do not reliably combine — click-through via `WS_EX_TRANSPARENT` is not
  enough (WebView2 child windows take the clicks), and toggling layered attributes
  breaks per-pixel transparency (white sheet). Tauri has no native per-pixel
  click-through (`setIgnoreCursorEvents` ignores the whole window; feature request
  #13070 closed as duplicate).
  **Design consequence:** two separate surfaces (see §3).
- Exclusive fullscreen: a topmost window generally does not composite over true
  exclusive fullscreen. Borderless/windowed works. Document this and let the overlay
  tell the user when it cannot show.

### 2.3 Performance metrics without hooking

- **FPS / frame time:** read the OS present events over ETW (the PresentMon approach:
  `Microsoft-Windows-DxgKrnl`). Intel's PresentMon v2.6 (service + SDK) proves the
  method and adds GPU Busy. In Rust, `ferrisetw` gives a safe ETW consumer API.
  Fallback: bundle/consume the PresentMon service if our minimal consumer proves
  fragile.
  - **Which event:** `Microsoft-Windows-DxgKrnl` task 107 "Present", event **184**
    (version 1, Performance channel). It is the *kernel* present that ends every
    present path, so one counter covers **Direct3D 9/11/12, Vulkan and OpenGL**
    titles; PresentMon itself needs extra providers (DXGI, D3D9) only for richer
    per-frame analysis. Present counts are summed over all of the game's processes
    because some titles present from a child process.
  - **Windows permission:** only administrators, LocalSystem services and members of
    the "Performance Log Users" group (SID `S-1-5-32-559`) may control ETW sessions
    (`StartTraceW` → ERROR_ACCESS_DENIED otherwise); `EnableTraceEx2` documents the
    same rule. A *private logger* session does **not** work for kernel providers (it
    is file-based and meant for in-process providers), so there is no unprivileged
    ETW path. The overlay therefore shows a one-time **Enable** action that adds the
    current user to the group through a UAC prompt; Windows applies it on the next
    sign-in, and until then FPS reads "—" while every other metric works.
  - **Multi-API notes:** the panel and HUD are ordinary topmost windows, so they
    composite over borderless/windowed games on any API; exclusive fullscreen
    (DXGI `SetFullscreenState`, Vulkan `VK_EXT_full_screen_exclusive`) is the only
    mode they cannot paint over. Present counting is unaffected by the swap effect
    (flip model/blit) because event 184 fires at the kernel present.
- **CPU / RAM:** `sysinfo` (system + per-process).
- **GPU utilization / VRAM:** Windows GPU performance counters via PDH —
  `\GPU Engine(*)\Utilization Percentage` and `\GPU Process Memory(*)\Local Usage`,
  filtered by the game's PID (vendor-agnostic, no driver dependency). API-agnostic
  too: the counters live in the kernel mode driver, so Vulkan/OpenGL titles report
  like DirectX titles. On hybrid systems the same pid has one VRAM instance per
  adapter; the largest is the render adapter.
- **Temps / power (optional):** NVML for NVIDIA (`nvml-wrapper`); AMD/Intel via PDH
  and vendor SDKs later. Never required for the HUD to work.

### 2.4 Music — librespot Connect receiver, SMTC as fallback

The launcher runs its own Spotify Connect receiver through **librespot** (the
same model spotifast, spotifyd and spotify-player use). Pairing is a single
browser approval against Spotify's own desktop client (`streaming` scope only,
no developer app, no Client ID), and the device then shows up as "Efxlve
Launcher" in every Spotify client. Spotify requires **Premium** for this kind of
playback. The receiver starts by itself the first time the Spotify page opens;
the approval page opens automatically, so the header only carries Back and
Reload. A background task keeps the OAuth token fresh and feeds the session's
auth data, because librespot renews its HTTP token through login5 — without it,
metadata (track changes, playlists) dies about an hour after start.

**Browsing:** the launcher's Spotify page embeds the normal `open.spotify.com`
interface as a native child WebView2 (search, library, playlists, queue — the
real Spotify UI) filling the whole content area. WebView2 ships no Widevine CDM,
so the embedded page cannot decrypt Spotify audio itself; the user picks
"Efxlve Launcher" as the playback device inside the page.

**Overlay:** the in-game Spotify tab reads the receiver's live state (title,
artists, cover, position, volume, shuffle, repeat) from librespot's player event
stream and sends transport commands straight to the in-process handle — no
Spotify Web API session anywhere in the app. A library browser below the player
loads the user's rootlist and each playlist's tracks (both cached), so any
playlist or single track can be started without leaving the game. "Open in
Spotify" brings the launcher forward with the link in the embedded page whenever
that page has a session (`sp_dc` cookie) and falls back to the browser
otherwise.

**Fallback: Windows SMTC** (`GlobalSystemMediaTransportControlsSessionManager`)
covers every other player (desktop Spotify, browsers, local files) whenever the
receiver is not running; the overlay music tab shows Spotify when the receiver
runs and SMTC otherwise.

### 2.5 Discord — presence + voice read

- Rich Presence is already implemented in the launcher (`presence.rs`,
  `discord-rich-presence` crate). The overlay can show and toggle it.
- Voice: the Discord desktop client exposes a local RPC (IPC pipe). With the `rpc`
  OAuth scope, `GET_SELECTED_VOICE_CHANNEL` returns the current channel/participants
  and voice events report who is speaking — this is the model the open-source
  "Overlayed" app uses. Write operations (mute/deafen) need `rpc.voice.write`, which is
  **partner-only**; treat those buttons as "if approved".
- The new Discord Social SDK is for games embedding Discord voice into their own
  players — not for a launcher controlling the Discord client. RPC is the right path.

### 2.6 What already exists in this codebase

| Piece | Where | Reuse for the overlay |
|---|---|---|
| Global hotkey polling (`GetAsyncKeyState`) | `src-tauri/src/legendary/screenshots.rs` | Same pattern for `Shift+Tab`; configurable VK, per-game gating |
| Running game + foreground window detection | `legendary::transfers::launch`, `companion` | Overlay gating, per-game context, window rect for positioning |
| Screenshot capture pipeline + F12 | `screenshots.rs`, `src/features/screenshots/` | Gallery and capture button |
| Achievement summaries/data | `epic-commands`, achievement views | Achievements tab |
| Playtime and session tracking | playtime modules | Home tab session stats |
| Discord Rich Presence worker | `src-tauri/src/presence.rs` | Presence row; extend with an RPC reader thread |
| Design tokens + icon set | `docs/DESIGN_SYSTEM.md`, Lucide | Overlay visual language |
| Toast/notification bus | `src/core/toast`, notifications | In-overlay notices |

---

## 3. Chosen architecture

**Two surfaces, one data pipeline; no injection.**

1. **Overlay panel (interactive)** — a second Tauri WebView2 window (`label:
   "overlay"`): transparent, undecorated, always-on-top, skip-taskbar, hidden by
   default, sized to the monitor that hosts the game window (positioned over the game
   rect). `Shift+Tab` shows and focuses it; `Esc`/`Shift+Tab` closes it and returns
   focus to the game. With a pinned widget open, the close is a transition into
   **ghost mode** instead of a hide: the window stays visible, becomes click-through
   (`WS_EX_LAYERED | WS_EX_TRANSPARENT`, `WM_NCHITTEST -> HTTRANSPARENT`, the same
   flag on every WebView2 child) and the page drops the scrim, the bar and every
   unpinned card. Shift+Tab returns to the interactive panel. Without pins the
   window hides and its WebView2 renderer memory is released after the idle window.
   The achievement toast proved this click-through recipe first; the panel reuses it.
2. **Always-on mini HUD (optional, later)** — FPS/CPU/GPU corner readout.
   If a transparent WebView proves unreliable in the click-through case, draw this
   one **natively in Rust** (a small layered GDI/Direct2D window: `WS_EX_LAYERED |
   WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE`). Text + a frame-time graph
   is cheap to draw and this window never needs input.
3. **Metrics worker (Rust)** — one thread samples at 1 Hz while (a game is running)
   AND (overlay enabled): FPS/frame time (ETW), CPU/RAM (`sysinfo`), GPU/VRAM (PDH
   for the game PID). Emits `overlay-metrics` events; sampling stops completely when
   idle (the launcher stays zero-cost when nothing is on screen).
4. **Input & hotkeys** — continue the polling pattern (no low-level hooks); hotkey and
   HUD toggles stay configurable and skip themselves while the overlay is open.
5. **Frontend** — new Vite entry `overlay.html` + `src/features/overlay/` so the main
   launcher bundle does not grow. Reuse tokens, icons, i18n and the existing event
   bus. New IPC commands live in `src-tauri/src/overlay/` (metrics, window control,
   media) and follow `docs/IPC_INDEX.md` naming; store-specific data keeps
   coming from the existing commands.
6. **Per-game behavior** — overlay enabled by default for library games; a per-game
   "disable overlay" switch, plus a small blocklist for titles that reject external
   overlays (anti-cheat policies, known conflicts).

### Overlay panel layout (v1 sketch)

Left rail with Steam-like sections; content on the right; footer with hotkey hints.

- **Home** — cover, session time, quick actions (store page, manage, favorite),
  performance summary (toggle-able).
- **Performance** — FPS + 1% lows, frame-time graph, CPU, GPU, RAM, VRAM; HUD on/off.
- **Screenshots** — latest captures, capture button, open folder, share.
- **Notes** — per-game notes, autosave, markdown-lite.
- **Achievements** - pinned goals, unlock progress, recent unlocks.
- **Music** — Spotify: the launcher's Connect receiver (artwork, title/artist,
  transport, volume, shuffle/repeat) with the SMTC session as fallback.
- **Discord** — presence status/toggle; voice channel + participants + speaking
  indicator; "open in Discord".
- **Settings** — hotkeys, HUD widgets, opacity/scale, per-game opt-out.

---

## 4. Milestones

### M0 — Feasibility spike (2–3 days)

- Transparent Tauri overlay window over a running game: show/hide, focus behavior,
  DPI/multi-monitor, Windows 10 and 11, and the exclusive-fullscreen result recorded.
- Minimal ETW consumer (`ferrisetw`) for present events of one PID: FPS + frame time.
- **Gate:** if our ETW consumer is unreliable, fall back to shipping the PresentMon
  service binaries and reading their stream.
- **Gate:** if the transparent WebView misbehaves over games, keep the WebView panel
  and plan the native HUD for M2.

### M1 — Overlay shell

- `overlay` window (config + capabilities), hotkey service (configurable, default
  `Shift+Tab`), show/hide/focus-return, `Esc` close, game gating via the existing
  running-game detection, per-game disable, blocklist file.
- Acceptance: `Shift+Tab` paints the panel over a borderless game in ≤150 ms; `Esc`
  returns focus; no overlay for disabled titles; no measurable idle cost.

### M2 — Performance HUD

- Metrics worker + `Performance` tab (FPS, frame-time graph, CPU, RAM, GPU, VRAM).
- Optional always-on mini HUD (native window if the WebView path fails validation).
- Frame-time lows (built): the ETW callback keeps a 2048-frame ring per pid and the
  worker reports the average of the slowest 1% and 0.1% frame times (PresentMon's
  definition) in `overlay-metrics`, the native HUD and the Performance tab. The 1%
  low appears after ~2 s at 60 FPS; the 0.1% low needs ~1000 frames (~17 s) so its
  tail is not a single frame.
- Frametime graph (built): the ETW ring exposes its last 1024 frame times in
  `overlay-metrics`; the Performance tab plots them as a frametime line with an ms axis,
  min/avg/peak in ms and an "N frames" window label. The other metrics keep the 60 s
  history.
- HUD appearance (built): the native strip has minimal (FPS), compact (FPS, frame time,
  1% low, CPU, GPU) and full (all telemetry) modes, four monitor corners and a text
  color; the metrics worker builds the line for the mode and the window thread moves and
  repaints the plate. Settings stores the choice and applies it immediately.
- Temperatures and power (built): the CPU temperature comes from the PDH thermal-zone
  counter, CPU package power from the Windows Power Meter counter when the firmware
  exposes a processor/package instance, and NVML (loaded from the driver's `nvml.dll`)
  supplies the GPU die temperature and board power. All are read once per metrics tick
  and disappear when unavailable.
- Open: validate the counters on real Intel and AMD hardware; the native strip stays the
  zero-cost fallback and the richer always-on HUD is a pinned Performance widget in
  ghost mode (M8). Unify the Settings HUD toggle with that path once the field pass
  confirms ghost mode over a real game.
- Acceptance: <0.5% CPU while active; numbers stay within ~2% of PresentMon for the
  same run; sampling fully stops when the game exits.

### M3 — Screenshots & Notes

- Screenshot gallery (reuse capture pipeline), capture button with the F12 hint, open
  folder, share; per-game notes with autosave in app data, editable in the overlay.
- Acceptance: a capture taken with F12 appears in the open overlay instantly; notes
  survive restarts and are per game.

### M4 — Achievements & game context

- Achievements tab from existing summaries (per store), progress and recent unlocks;
  Home tab session/playtime; quick actions routed through existing commands.
- Acceptance: the overlay shows the same numbers as the game page for a running title.

### M5 — Music & Discord

- Music tab: the launcher's librespot receiver when it runs, SMTC (artwork,
  transport, source picker) for every other player, and the embedded Apple Music,
  Twitch and Kick pages through their own published state (the site keeps
  playback; the overlay mirrors transport, seek and volume).
- Discord tab: presence toggle + RPC voice read (`rpc` scope); mute/deafen only if
  Discord grants `rpc.voice.write`.
- Acceptance: Spotify playing on the desktop shows the correct track and responds to
  play/pause/next; the voice widget matches the Discord client's channel state.

### M6 — Polish

- Per-game overlay profiles, opacity/scale, gamepad navigation (reuse the launcher's
  focus patterns), 16-locale strings, docs, blocklist curation, HDR/color notes.

### M7 — In-game browser (built, hidden)

- The window, its tab strip and the `overlay_browser_*` commands are done
  (`src-tauri/src/overlay/browser.rs`, `browser.html`,
  `src/features/overlay/browser-window.ts`); the dock tab stays out of 0.1.28 while the
  panel/browser pairing settles.
- Bring it back with `BROWSER_TAB_ENABLED` in `src/features/overlay/overlay.ts`.
- Before it ships again, prove the pairing in the field: the panel keeps its place, one
  surface is up at a time, closing the browser leaves the panel where it was. The first
  attempt let the panel's open path re-enter the browser-open action and the two topmost
  windows went into a show/hide loop, so opening must stay a real user gesture.

### M8 — Ghost mode (built)

- A pinned, open widget turns the close into a click-through HUD: the panel keeps its
  WebView2 renderer, drops the scrim/bar/unpinned cards, and the game keeps focus.
  `overlay_set_pinned` tells Rust whether any pinned card is on screen; the hotkey and
  the close button both use it. A dead game window or a service stop tears the ghost
  down for real. The generic ghost rule drops every control; the pinned music card
  keeps only its cover, title and timeline, with the source picker, library and
  volume/open row hidden.
- Open work: a field pass on a borderless game and exclusive fullscreen, plus
  multi-monitor setups.

### M9 — Per-app audio mixer (built)

- The Audio tab lists the master bus and every session on the default render
  endpoint through `IAudioSessionManager2` / `ISimpleAudioVolume` / `IAudioEndpointVolume`
  (`src-tauri/src/overlay/audio.rs`). Each session gets its own volume and mute; no
  driver, hook or helper process. Commands run on a blocking worker with a COM
  apartment, and the tab polls every two seconds while it is open.
- A slider holds the poll for 1.5 s so a refresh cannot overwrite the value under the
  thumb. System sounds sort last; named apps sort case-insensitively.
- The mix presets row saves the master and every named session (up to 12) and reapplies
  them to the sessions that are still present.
- The output-device picker lists every active render endpoint and switches the
  default through the audio policy client (with the Vista client as fallback).
- Session rows show the owning process icon, extracted once per executable and cached
  as a small PNG data URL.
- Controller navigation reaches the device and preset selects, cycles them with
  left/right (or A), and adjusts the volume sliders with left/right.
- Open: an output-device picker field pass on a real device switch.

### M10 — Tactical crosshair (built)

- A small layered, click-through window at the centre of the game monitor
  (`src-tauri/src/overlay/crosshair.rs`). Shapes: dot, cross, circle and T; colour,
  size, centre gap, thickness and opacity. The Settings tab offers six presets in a
  datalist and accepts any validated Ctrl/Alt/Shift + key combination (bare
  F1–F24 also works), and the listener reads the saved choice on every tick. No
  injection and no game files are touched.
- The shape is software-rendered into a premultiplied BGRA DIB and pushed with
  `UpdateLayeredWindow`; the dark outline keeps the reticle readable on bright scenes.
  The window hides on game exit and service stop, and follows the game monitor every
  couple of seconds.
- A per-game profile stores separate settings for the running title.
- Open: a field pass on exclusive fullscreen (external overlays cannot paint there).

### M11 — Achievement pins (built)

- The Achievements widget owns the pinned section. Any achievement can be pinned from
  its detail or list row; up to six appear above the filters with their icon,
  description and progress bar. The game page shows the same per-game set above its
  achievement sets, so a pin taken in one window appears in the other. Pinning the
  Achievements widget keeps that section as the ghost HUD.
- Hidden achievements stay inline in the normal list as masked rows, matching the game
  detail tab; there is no separate “hidden achievements” group. Filters cover all,
  unlocked, locked, near and hidden, each with an icon and count.
- The set is keyed by the active game and stored in `efxlve-ach-game-pins`; an earned
  achievement keeps its pin and shows a check with a full bar. An empty pinned set
  renders no box. The achievements data is the same store-agnostic payload the
  Achievements tab already loads.
- While the pinned section is open or the widget is pinned, the store payload refreshes
  every 30 s so a progress bar or a new unlock appears without reopening the panel.

### M12 — Rich notes: pasted images (built)

- `Ctrl+V` in the overlay note body compresses the clipboard image (max 960 px, JPEG)
  and Rust writes it under `<app data>/note-images`; the body keeps a short
  `![alt](note-image:N)` marker and the note keeps the file path. The markdown preview
  renders it in the overlay, the launcher Notes page and the game drawer. Checklists
  already come from the markdown subset and are clickable in the preview.
- Up to three images per note. The note keeps paths, not data URLs; an older notes file
  with data URLs migrates once on read. The markdown export strips the markers.
- The launcher Notes editor and the overlay widget both list the pasted images with
  replace and remove actions; removing one renumbers the markers that follow it.
  `removeNoteImageAt` in `note-image.ts` is the one implementation of that edit.

### M13 — Picture-in-picture guide player (built)

- The browser's PiP button shrinks the window to a 16:9 corner player on the game
  monitor, hides the tab strip, address bar and bookmarks, and keeps a 28 px bar with
  the page title, restore and close. The same window and tab renderer are reused; no
  second WebView2 process.
- The player survives the panel close (ghost mode included) and exits PiP when the
  browser is reopened from the panel. Closing it returns focus to the game. It is
  interactive, not click-through: a video needs play/pause.
- Ctrl+Shift+P makes the PiP page ignore mouse input; the bar keeps a visible
  "Click-through (Ctrl+Shift+P to turn off)" hint, and the same shortcut (or
  leaving PiP) restores the mouse, so the window can never trap the pointer.
- A background tab's hover button sends that tab straight to the corner player
  (`overlay_browser_pip_tab`); the active tab uses the chrome's PiP toggle, which is
  why its per-tab button is hidden.
- Open: a field pass on multi-monitor and DPI setups.

---

## 5. Risks & mitigations

| Risk | Likelihood | Mitigation |
|---|---|---|
| Anti-cheat reactions to an external overlay | Low (no injection) | Per-game opt-out + blocklist; never inject/hook; document the model |
| Transparent WebView2 + click-through limitation | Solved for the panel | `WS_EX_LAYERED` + `WS_EX_TRANSPARENT` + the `WM_NCHITTEST` subclass + child-window flags, proven by the toast and reused by ghost mode (`overlay/ghost.rs`). The layered bit is set before the first show; toggling it on a visible window can drop per-pixel alpha. |
| Ghost HUD leaves inert controls visible | Medium | Pinned cards keep their body markup, so the generic ghost rule hides every button, input and link; the pinned music card additionally drops its source picker, library and volume/open row and keeps the cover, title and timeline. Per-widget ghost opacity is the follow-up. |
| Crosshair hotkey collides with a game binding | Medium | Six presets plus a free-form validated combination and a per-game crosshair profile cover the common conflicts; pick a chord the game does not use. |
| Exclusive fullscreen renders no overlay | Medium | Detect and inform; recommend borderless; not a v1 blocker |
| Focus stealing pauses some games | Medium | v1 takes focus (Game Bar model); per-game note; later explore `WS_EX_NOACTIVATE` + keyboard hook |
| ETW consumer complexity (FPS) | Medium | M0 spike; PresentMon service fallback |
| ETW session control needs admin/Performance Log Users | High (Windows rule) | One-time in-overlay "Enable" action (UAC) that adds the user to the group; clear sign-out hint; other metrics unaffected |
| GPU counters missing on some systems (old drivers, hybrid GPUs) | Medium | PDH per-PID with LUID matching; hide fields that have no data |
| Discord partner scopes for voice write | Medium | Read-only voice widget first; mute/deafen marked "if approved" |
| Spotify API restrictions | Solved | In-launcher librespot receiver; SMTC for every other player; no Web API session |
| HDR overlay looks washed out | Low/Medium | Document; SDR overlay over HDR is a later refinement |
| Overlay overhead on low-end PCs | Low | 1 Hz sampling, stop when idle, HUD off by default |

---

## 6. Open questions

1. Default hotkey: `Shift+Tab` matches Steam but collides when Steam's overlay is also
   enabled. Ship `Shift+Tab` with a conflict hint, or pick `Ctrl+Shift+Tab`?
2. Should the overlay work for games that are not in the library (unknown process), or
   only for tracked titles?
3. Always-on mini HUD default: off (on-demand) vs on for every game?
4. Blocklist model: ship a curated list, let testers contribute, or user-only opt-out?
5. Do we surface overlay metrics history (session graph) or live-only in v1?

---

## 7. References

- Steam overlay: partner docs (hooks D3D 7–12, OpenGL, Metal, Vulkan) —
  <https://partner.steamgames.com/doc/features/overlay>
- Steam overlay rendering internals — <https://aixxe.net/2017/09/steam-overlay-rendering>
- How in-game overlays work (present hooks, injection) —
  <https://fredemmott.com/blog/2022/05/31/in-game-overlays.html>
- Layered + click-through overlay window —
  <https://stackoverflow.com/questions/79748514/overlay-window-with-transparent-click-through-background>
- WebView2 transparency + click-through conflict (Wails #6088) —
  <https://github.com/wailsapp/wails/issues/6088>
- Tauri per-pixel click-through request (closed as duplicate) —
  <https://github.com/tauri-apps/tauri/issues/13070>
- BattlEye FAQ (non-cheat overlays generally supported) —
  <https://www.battleye.com/support/faq>
- External overlay without injection (Crosshair X anti-cheat notes) —
  <https://centerpointgaming.com/is-crosshair-x-safe.html>
- Intel PresentMon (ETW frame metrics, GPU Busy) —
  <https://github.com/GameTechDev/PresentMon>
- FerrisETW (Rust ETW consumer) — <https://github.com/n4r1b/ferrisetw>
- Windows GPU performance counters (PDH GPU Engine / GPU Process Memory) —
  <https://learn.microsoft.com/en-us/windows/win32/perfctrs/using-the-gpu-performance-counters>
- ETW session control permissions (StartTraceW → ERROR_ACCESS_DENIED) —
  <https://learn.microsoft.com/en-us/windows/win32/api/evntrace/nf-evntrace-starttracew>
- EnableTraceEx2 (keyword semantics, provider-enable permissions) —
  <https://learn.microsoft.com/en-us/windows/win32/api/evntrace/nf-evntrace-enabletraceex2>
- Private logger sessions (in-process/file-based; not for kernel providers) —
  <https://learn.microsoft.com/en-us/windows/win32/etw/configuring-and-starting-a-private-logger-session>
- librespot (Spotify Connect receiver + OAuth approval helper) —
  <https://github.com/librespot-org/librespot>
- Windows media controls for Rust (`windows::Media::Control`, SMTC) —
  <https://microsoft.github.io/windows-docs-rs/doc/windows/Media/Control/index.html>
- Discord RPC commands/scopes (`GET_SELECTED_VOICE_CHANNEL`, `rpc`, `rpc.voice.*`) —
  <https://docs.discord.food/topics/rpc>,
  <https://docs.discord.com/developers/topics/oauth2>
- Discord Social SDK overview — <https://discord.com/developers/social-sdk>
