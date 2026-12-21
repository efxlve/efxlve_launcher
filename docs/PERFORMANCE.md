# PERFORMANCE.md — low-end tuning without removing features

The launcher must stay feature-complete on a high-end PC and remain usable on a
4 GB / integrated-GPU laptop. Optimisation therefore targets **work the engine
does**, never the feature set or the visual layout.

## Rules

1. No feature or page is removed or hidden to make a benchmark look better.
2. Prefer doing less work over doing the same work faster: page large lists,
   debounce input, pause hidden work and bound caches.
3. Animation and glass are optional effects, not functionality. The
   **Settings → Appearance → Reduce motion and effects** switch removes motion,
   `backdrop-filter` and hover lifts while every control stays in place.
4. A change is kept only when it is measurable: fewer DOM nodes, fewer decoded
   images, fewer polling calls, or less main-thread work.

## What WebView2 makes expensive

Microsoft's WebView2 performance guide describes the constraints this app has to
live with ([source](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/performance)):

- Each WebView2 control brings a browser, renderer and GPU process. Many
  controllers cost memory even before the page renders anything.
- Heavy JavaScript, frequent host/web messages and long lists raise CPU and
  memory. Debounce/throttle and batch communication are the recommended fixes.
- `MemoryUsageTargetLevel = Low` and `TrySuspendAsync()` can lower an inactive
  webview's memory, and must be paired with a restore path.
- Large image payloads should be lazy-loaded; the initial view should stay light.

The launcher already uses one main webview, lazy covers and disk-backed image
caches. The remaining wins are in list size, decoded data URLs and work done while
the window is hidden.

## Implemented in this pass

| Area | Change | Why it helps |
|---|---|---|
| Collections picker | First page is 120 rows; **Show more** adds another 120 | A 1,000-game library no longer creates ~1,000 rows and images before the modal opens |
| Collections gallery | Plain scrim, static cover tint behind the poster fan, no per-card entrance or hover fan | The full-screen backdrop blur plus a 28 px blur behind every card and a scale-in animated the whole panel each frame; opening now paints once |
| Collections picker | `content-visibility: auto` on rows with a fixed 64 px intrinsic size | Off-screen rows skip layout/paint while keeping every row accessible |
| Collection search | 120 ms debounce, then one rebuild | Typing no longer walks every store on each keypress |
| Collection checkbox | Updates the existing `.col-custom-cb` node instead of rebuilding the list | A click is now O(1) DOM work and the tick is correct immediately |
| Collection dropdown | 2×2 cover mosaic per collection, four covers, lazy images | Collections are recognisable at a glance without opening each one |
| Picture memory cache | 96-entry LRU instead of an unbounded `Map` | The library's first screen fits beside the game-page pictures, while a long session still cannot retain every decoded `data:` URL |
| Library prefetch | 24 covers normally, 8 in reduced-effects mode; visible and next-chunk covers are warmed in 16-URL batches through the disk cache, and scroll-appended chunks are warmed as they mount | Fewer network/decode jobs on slow disks and integrated GPUs, while every cover the player scrolls past is stored for offline use |
| Library cover cache | The boot screen is read from the on-disk image cache before its first paint; misses are downloaded once at idle and retried after a connection change, and the offline switch paints only local copies | Covers the player has already seen open without a network fetch, even on a slow or offline connection |
| Steam running poll | Skips ticks while `document.visibilityState !== "visible"` | The hidden launcher stops repainting badges every 15 s; the next visible tick catches up |
| Steam running watcher | Reads `HKCU\Software\Valve\Steam\Apps` directly and waits on `RegNotifyChangeKeyValue`; the 3 s poll is only the fallback | No recurring helper process, no registry-output parsing, and no periodic wake while Steam's app flags are unchanged |
| Game process watch | One name-only snapshot serves every installed game; the full path walk remains for a name hit and the kill/hotkey paths | An idle machine no longer opens hundreds of process handles every 4 s, and the folder tick no longer scans the process table once per game |
| Game process watch (matched game) | Once a game is matched, its live PIDs are rechecked with `WaitForSingleObject`; a full walk runs only when all of them exit | A running game no longer pays for a full toolhelp path scan every second |
| Overlay panel | Built on the first Shift+Tab/header open and destroyed two minutes after it closes; the page replays the open payload when it becomes ready | No hidden WebView2 renderer, process tree or overlay app is kept alive from boot for an overlay nobody opened |
| Overlay frame-time lows | The ETW callback fills a 2048-frame ring per pid; the 1 Hz worker copies the ring under the lock and sorts outside it | The 1% / 0.1% lows cost one small copy and sort per second, and the per-present callback never waits for a percentile pass |
| Frametime graph | The ETW ring emits its last 1024 frame times once per second; the canvas redraws on the metrics event, not at 60 Hz | A smooth graph without a 60 Hz render loop; the payload is ~10 KB/s of floats |
| Clip recorder capture | Above 30 fps, DXGI Desktop Duplication feeds Media Foundation H.264 + AAC into MP4; 15/30 fps keep the MJPEG AVI writer | The per-frame `BitBlt` and JPEG encode leave the high-rate path, and the OS picks the hardware encoder when one is registered |
| Overlay audio mixer | Polls the default endpoint every 2 s only while the Audio tab is open; COM objects are created per command on a blocking worker, and a slider holds the poll for 1.5 s | The mixer costs nothing with the tab closed and does not keep a long-lived COM worker or audio device handle |
| Audio session icons | `ExtractIconExW` + a 32 px DIB once per executable, cached as a PNG data URL | The two-second poll reuses the icon instead of touching the shell or GDI again |
| Overlay crosshair | A small software-rendered BGRA DIB is updated only on show/config and a 2 s recentre; the layered window is hidden when off | The crosshair costs nothing while off and one tiny render per update, with no extra process or WebView renderer |
| Overlay HUD appearance | The strip is one GDI window moved and painted on the 1 Hz metrics tick; mode, corner and color changes only repaint it | Layout and color changes add no window, renderer or timer |
| Overlay thermal sensors | PDH thermal-zone and Power Meter counters plus NVML loaded from the driver DLL; one read per metrics tick, skipped when a source is absent | Temperatures and CPU/GPU power cost no SDK, no elevation and no extra thread |
| Note images | Pasted screenshots are resized to ≤960 px and JPEG-compressed before Rust writes them under `<app data>/note-images`; the note keeps paths, not data URLs | A pasted map no longer inflates `notes.json`, and older data URLs migrate once on read |
| Browser PiP | The existing browser window is resized and its chrome hidden; the page child webview is re-placed, no second renderer | A guide video costs the tab it already had, not a second WebView2 process |
| Overlay browser tabs | Inactive tabs are suspended and the active tab resumes before navigation; tab state is dropped when the tab closes | A hidden YouTube/guide tab kept its renderer timers alive for the two-minute overlay idle window |
| Download chart | Stops sampling and drawing while the window is hidden | A minimized launcher does not run a per-second canvas/DOM pass for a Steam or Epic transfer |
| Mini player | Polls and paints only while the launcher is visible; the 8 s fallback pauses while the 1 s/4 s source timer runs | A playing source no longer runs three overlapping pollers |
| Web app media poll | One label-indexed `window.webviews()` snapshot serves the whole snapshot pass | Seven per-app scans (O(n²) with every open tab) became one; the 1 s poll stays flat as the shelf grows |
| Stream recents | The same head channel is not rewritten to localStorage | Twitch/Kick playback no longer fires a synchronous write and storage event every second |
| Last-page memory | Writes only when the remembered URL changed | The 15 s restore poll no longer rewrites unchanged JSON |
| External media card | SMTC/MPRIS queries and controls time out after 2 s | A player that stops answering its media session cannot freeze the overlay card |
| Effects | Global reduced-effects class: no animation, no transition, no backdrop blur; focus ring preserved; spinner exempt | Removes continuous compositing on weak GPUs without moving or hiding controls |
| Neon Grid game page | The scrolling sheet is transparent over the body scene, and the near-opaque panels drop their backdrop blur | The fixed background and every card blur were redone on each scroll frame; both now paint once, and a fixed scene plane no longer covers the scrollbar |
| Theme gallery | Starts with 48 cards; a sentinel appends the next batch 600 px before it, and search re-batches its matches | Opening Appearance parsed and laid out all 250 preview mockups before the first paint |
| Image cache clear | Also clears the in-memory map and request set | The Settings button actually releases RAM, not only disk |
| Media Studio scan | The newest 300 captures are chosen before any thumbnail is built, and the thumbnails are spread over four workers with a progress event | The first scan decoded a preview for every file on disk in one blocking response, so the tab stayed empty with no sign of work |
| Media Studio walk | The folder walk reports the entries it has seen twice a second, stops after 200 000 entries, and the page ends the scanning strip after 45 s of silence | A chosen folder that was a whole pictures library walked for minutes behind an indeterminate bar, which read as an endless refresh and left the refresh button disabled |
| Clips list | `avi_seconds` reads the 52-byte `avih` header instead of the whole file | Opening the clips page read every recording end to end — hundreds of megabytes per clip — just to fill a length column |
| Steam install path | The registry answer is trusted for 60 s instead of being re-read per call | The achievement watcher asked every 1.5 s, and each answer spawned two `reg.exe` processes |
| Overlay hotkey | Game identity is cloned on the hotkey edge, not every tick; the pad probe runs every fourth tick | Two strings were allocated 50 times a second for a value only an edge reads, and XInput was polled 200 times a second |
| Overlay hotkey idle | The listener sleeps on a 250 ms cadence when the panel is closed, no game is active, and the launcher is hidden or minimized; the launcher/game path keeps the 20 ms poll | A tray/minimized launcher kept waking 50 times a second for a shortcut with no target |
| Gamepad loop | A connected but idle pad polls on a 40 ms timer and returns to rAF on the first press | A pad nobody touched kept the renderer drawing a frame every refresh for the whole session |
| Installed-game watch | The signature is skipped while the window is hidden and rebuilt on the first visible frame | A hidden launcher rebuilt a string over the whole installed library every 20 s |
| Library card tilt | The pointer handler returns immediately outside the library view | Every pointer move in settings, the store or the drawer walked ancestors for a card that cannot exist there |
| Achievement watcher | The unlock parse runs only when the Steam stats file or the emulator achievement file changed (size + mtime), with a 10 s safety rebuild | The 800 ms loop used to re-read and parse the Steam schema and rescan every emulator folder 4,500 times an hour for a fact that had not changed |
| Achievement store poll | Store-backed reads run on a 60 s cadence (30 s for Ubisoft's local cache); local/definition answers and titles with no achievement set stop the timer's work | The 3-4 s loop hit GOG/EA/Xbox APIs and spawned `legendary` every 16 s, while the native watcher already owns live local unlocks |
| GOG achievements | A 60 s in-memory cache serves repeated opens; a forced refresh bypasses it and the running-session poll refreshes it | Opening the drawer twice or switching tabs re-requested the same Gameplay API answer |
| Ubisoft achievements | The parsed schema and base64 icons are cached by file identity; a 30 s session tick only reads the small spool and rebuilds the rows | Every tick decompressed the achievement zip and re-encoded every icon |
| Companion achievements | EA and Xbox answers are cached for 60 s per store/game/language; the session poll forces a fresh answer and link/unlink clears the cache | Opening the drawer twice or switching tabs repeated the EA GraphQL/Xbox REST request |
| Settings panels | Task Manager, Achievements and Theme are separate chunks loaded when their section opens; the boot bundle no longer parses them | Three self-contained panels sat in the page chunk even when the user never opened them |
| Picture renditions | The cache resizes wide pictures to the width the page paints (hero 1600, screenshot 640, cover 480, thumbnail 240) and stores that JPEG variant | Full-size covers and screenshots were decoded and carried over IPC even when painted at a fraction of their size |
| Main webview | The shell renderer stays awake; its memory target drops while hidden or minimized, and the child store, Spotify, Discord and overlay pages suspend individually (a Spotify page that is producing sound is parked off-screen instead, so its audio keeps playing) | Suspending the main controller with child webviews made WebView2 recover the renderer, which reloaded the page and reset the view |
| Store webviews | Parked storefronts are suspended with the hidden or minimized window and resumed when the store returns; prewarmed pages that never painted are left alone | The three warm storefronts kept their timers and renderers alive behind the library, and the active store stayed visible to WebView2 when the window was minimized |
| Overlay bundle | Decoupled `toast.ts` from `dom.ts` and `ach-game-prefs.ts` from `state.ts` via a registered title lookup | Cut the overlay's static module graph from 249 to 53 modules and shrank the shared `crosshair` chunk from ~1.36 MB (355 kB gzip) to ~88 kB (28 kB gzip) |
| Embedded web apps memory | Cap hidden silent background webviews at 4 (LRU eviction remembering URLs) and optionally release all idle silent tabs when a game starts | Browsing across 20+ built-in apps cannot accumulate unbounded WebView2 renderer processes, and launching a game immediately reclaims RAM |
| Library cover warming | Covers past the mounted frontier are warmed by one idle pump (16 URLs per batch, one batch in flight), never while the library is scrolling; scroll-appended chunks queue their own covers for after the scroll settles | First-run scrolling no longer competes with cover downloads, base64 IPC payloads and image swaps in the same frames as the scroll |
| Library chunk frontier | First chunk is 72 cards (96 for Micro), each scroll append adds 48 cards with a 600 px root margin | A normal or fast scroll no longer reaches empty space at the bottom of the grid while the next chunk waits for a frame |
| Library scroll sentinel | Grouped shelves place `#lib-scroll-sentinel` right after the last shelf with mounted cards (moved by `appendGroupedLibraryCards`) instead of after the empty shelf headers | The observer now fires before empty D–Z headers fill the viewport; scrolling no longer stalls there or jumps when cards mount above |
| Game Scene hover | Hero-art backdrop swaps wait while `#view` carries `lib-card-scrolling`; the unused root `--game-scene-image` write and the forced `offsetWidth` reflow were removed | Cards sliding under the pointer during a scroll no longer trigger decode/crossfade work or layout flushes on the blurred full-screen backdrop |
| Online cover decode | A cover already loaded and decoded from its network URL stays on that URL; the local copy still fills the memory cache for later mounts and the offline switch | No second decode from replacing an on-screen `<img>` with a base64 copy; `primeCachedImages` now obeys the scroll swap hold too |
| Letter rail anchors | Flat-grid active letter picks the last letter anchor whose top has crossed the probe line, and the letter jump no longer scrolls to an empty header before mounting | Long letters keep their own tab highlighted, and far jumps scroll once after their cards exist; skipped off-screen cards no longer fill the cover queue |
| Alphabet rail tracking | Grouped shelves report the active letter from their headers (`data-lib-first`, at most a few dozen rects); the flat grid keeps one cached anchor card per letter, rebuilt only when the card set changes | The per-scroll-frame `querySelectorAll` plus `getBoundingClientRect` over every mounted card is gone, including the default letter-grouped library |
| Letter jump mounting | Jumping across shelves mounts cards in 96-card animation-frame batches and resets the pending jump on rapid scrub; covers are warmed after the scroll settles | Jumping from A to S no longer inserts hundreds of cards and queues hundreds of cover downloads in one blocking turn |
| Library perf marks | `perf.log` records `library:first-paint` once per launch and the measured duration of every scroll chunk (`library:chunk-append`) and letter-jump batch (`library:jump-step`) | A feedback report now carries real per-step library costs instead of boot timestamps only, so a slow scroll can be told apart from slow store sync |
| Apple Music shadow query | Walk known MusicKit shadow host tags instead of `querySelectorAll("*")` inside `web_app_media.js` | Avoids scanning thousands of DOM nodes on every 1 s media poll |
| PiP click-through watch | Removed global `GetAsyncKeyState` mouse-button polling and slowed idle cursor checks to 180 ms | Eliminates unnecessary 15 Hz wakeups while a locked PiP window sits in the corner |

## Remaining opportunities

- **WebView2 suspend on Unix.** The main renderer suspends on Windows through
  `webview_power`; the Unix stubs are no-ops, so a native equivalent is still
  open there.
- **Store webview idle timeout.** The three most recently used storefronts stay
  warm; a time-based close could drop the rest when the launcher has been idle,
  but reopening must stay instant enough to keep the current UX.
- **Settings action surface.** The Task Manager, Achievements and Theme panels
  are separate chunks loaded when their section opens. The outer Settings page
  still ships in the main chunk because its action handlers import the library
  graph; splitting that surface is the next step.

- **Custom cover renditions.** The game page and its panels ask the picture cache
  for sized renditions, but the library grid still paints the source URL
  directly. Very large user-chosen covers would benefit from the same cache.
- **WebView2 environment sharing.** Child store webviews should share one
  environment; this must be verified in the Windows host rather than assumed.
