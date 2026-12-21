# DESIGN_SYSTEM.md — Efxlve Desktop Design System

> **Primary audience:** UI engineers and contributors.
> **One rule above all:** the launcher has exactly one visual language. Do not borrow screens from Apple, PlayStation, Xbox or the macOS App Store. If a new screen needs a pattern that is not described here, extend this document first, then build it.

---

## 1. Why this document was rewritten

The closed beta verdict was unanimous: "it smells like AI". The cause was not any single color — it was the absence of a decision. Each screen imitated a different product (console profile, Apple frosted top bar, App Store downloads, Xbox achievements), buttons changed color five times, and 30 stylesheets redefined the same components. The fix is consistency, not more decoration.

Direction: **Hydra / Heroic desktop layout** - fixed left sidebar, quiet cover grid, a strong game page, one accent color. The gamepad / couch experience is **Full Screen Mode** (section 8), the classic desktop pages presented for a controller, so the desktop UI can stay dense and pointer-first.

---

## 2. Layout

```
+------------+---------------------------------------------+
| sidebar    | window bar (drag region, 36px)          _ □ x|
| 252px      +---------------------------------------------+
| account    |                                             |
| Stores     |   #view (page content, max 1600px)          |
| Library    |                                             |
| Downloads  |                                             |
| Apps       |                                             |
| Settings   |                                             |
|  --------  |                                             |
| PINNED     |                                             |
| [S] [YT]   |                                             |
|  --------  |                                             |
| transport  |                                             |
| Collapse   |                                             |
+------------+---------------------------------------------+
```

- `--sidebar-w: 252px`, `--winbar-h: 34px`. The sidebar lists places only (Stores, Library, Downloads, Apps, Settings). Apps the player pins appear as a compact icon strip under `PINNED APPS`; pinned games and the recent games follow, sharing five slots. The transport card and the collapse control sit at the bottom. The place that owns the open app stays active unless that app is pinned, in which case its own tile carries the marker. Account management stays on the account chip / Accounts page. The embedded store webview is positioned from the live content box, not a hardcoded inset. The active sidebar row is a 2px left rule, not a filled pill; a pinned tile uses a 2px bottom rule because it is a square.
- The page header adds only the controls the open page needs: the storefront tabs on the store view, the player's own Start/PiP/Reload actions on a media page, or Reload/Open in browser on a web app page, next to the back button, title and search field. In Library it carries the context-aware count (`N games` or `X of Y games`) and the back button; the library toolbar takes over the right side with Stores, Sort & Group, Filters, View, `+` (Add custom game / Import folder) and `⋯`, so every narrowing control sits together, and the global search pill is hidden there while `Ctrl+K` still opens the palette. Segmented pills, sliding gliders and drop shadows are not used there (see §4).
- Library layout: full-width workspace (`.page.lib-page { max-width: none }`). On Library, the utility controls (Stores, unified Sort & Group popover, Filters, View, `+` add menu, `⋯` overflow) mount directly into the right side of `#page-header` (`#lib-header-toolbar`), with `"Search games"` in `#lib-header-search` at the far right, freeing the content area so only the borderless 36 px navigation strip (`.lib-nav-strip`: `All`, `Installed`, `Favorites`, up to six pinned collections, and `Collections` drawer trigger; hidden when the rail is pinned or Split view is active) and optional context strip sit above the covers. Three view modes: **Grid** (`Auto` at 6 columns on 1080p/1440p and 7 above 1760 px, plus `Micro`, `Compact`, `Standard`, `Large`, `XL`), **List**, and **Split** (`src/features/library/library-split.ts`). The Collections rail opens as a full-height slide-over drawer from the right edge below `#page-header` (`Ctrl+B` or `Collections`) and can be pinned beside the grid on windows wider than 1100 px, docking in the same inline-end column as the drawer (right in LTR, left in RTL).
- Pages use `.page` (padding 24px 32px) with an optional `.page-head` (title + actions on one line).
- The game page replaces the view area (it is not a side drawer).

## 3. Tokens (`src/styles/tokens.css`)

| Token | Value | Use |
|---|---|---|
| `--bg` | `#000000` | window background (true black, Hydra) |
| `--surface-1` | `#0a0a0a` | sidebar, cards |
| `--surface-2` | `#141414` | inputs, hovered rows |
| `--surface-3` | `#1e1e1e` | pressed / selected |
| `--line` | `rgba(255,255,255,0.06)` | dividers, borders |
| `--text` | `#ffffff` | primary text |
| `--text-2` | `#9a9a9a` | secondary text |
| `--text-3` | `#5c5c5c` | hints, meta |
| `--accent` | `#ffffff` | the single interactive accent (selection, focus, links, progress) |
| `--ok` | `#2fb36d` | Play, online, success |
| `--warn` | `#e0a32e` | update available, offline, paused |
| `--err` | `#e5484d` | errors, destructive |

- Themes come from the registry in `src/core/themes.ts`; boot-critical themes
  live in `src/core/theme/core.ts`, the extended catalog in
  `src/core/theme/catalog.ts` (loaded when the Themes page opens), designer
  presets in `src/core/theme/presets.ts` and shared shapes in
  `src/core/theme/types.ts`. A colour-only theme is one entry with `tokens`
  (written to `:root[data-surface="<id>"]` at runtime) and needs no CSS;
  `midnight` is the reference. A theme that changes shapes, backgrounds or glass
  adds a `[data-surface="<id>"]` block in `themes.css`; `white`, `blades` and
  `gloss` do. The Settings picker, the stored choice, the boot snapshot written
  by `applySurface` and the child-webview palette all follow the registry, so a
  new theme leaves no switch half-wired. Components read tokens, never literal
  colours: a literal is what makes one theme look broken in another. Theme
  component recipes must include the header-mounted library toolbar controls
  (`.lib-sort-btn`, `.lib-filter-btn`, `.lib-view-btn`, `.lib-more-btn`,
  `.lib-add-btn`, `.lib-search-wrap`) and the floating library overlays
  (`.col-gallery`, the `.col-rail` drawer with its backdrop and creation menu);
  the inner `.lib-search-input` and the editor's `#rule-name-input` stay
  borderless because their wrapper/row owns the frame.
- `data-surface="soft"` lives in `tokens.css`; `white`, `gloss` and `blades`
  keep their token tables in `core.ts` and add only component touches in
  `themes.css`. Rules that apply to every light palette use
  `:root[data-scheme="light"]`; theme-specific exceptions stay on
  `[data-surface="<id>"]`.
- Custom CSS (Settings > Themes) is the user's own stylesheet: stored as
  `efxlve-custom-css`, injected as `#efxlve-custom-css` before the first paint,
  capped at 20000 characters. It layers over any built-in theme, so the curated
  palettes stay untouched.
- Radius: `--r-xs: 3px` (badges, keycaps), `--r-sm: 6px` (buttons, inputs, chips), `--r-md: 10px` (cards, modals, covers), `--r-lg: 14px` (large dialogs) and `--r-pill: 999px` (pills). A theme may sharpen or round this scale; avatars and status dots stay at `50%`.
- Spacing: multiples of 4px.
- Type: system UI font (`Segoe UI Variable`, `Segoe UI`, system-ui). Sizes: 12 / 13 / 14 / 18 / 26. Weights: 400, 500, 600 (700 only for the game title).
- Numbers that change (speed, percent, playtime, counters) always use `font-variant-numeric: tabular-nums`.

## 4. Components (`src/styles/components.css`)

Defined once, reused everywhere:

- **Button** `.btn` — 32px, `--r-sm`. Variants: default (surface-2), `.primary` (accent), `.play` (ok), `.update` (warn text on warn tint), `.danger`, `.ghost`. `.lg` = 44px for the one primary action on a page. `.small` = 28px.
- **Icon button** `.icon-btn` — 32x32, transparent until hover.
- **Input / select / search** `.input` — 32px, surface-2, accent border on focus.
- **Toggle** `.switch` — 34x20 track.
- **Brand marks are content, not decoration (decision, 29.09.2026):** each store card on the Accounts page leads with that store's own logo (`src/assets/stores/`, 24px inside a 34px slot, bundled by Vite so nothing is fetched at runtime). This is the single documented exception to "colour only communicates state": a brand mark identifies its owner, and a recoloured or invented mark would be worse than a coloured one. The exception is bounded — logos identify a store on store cards and on game or store rows that name one (downloads, library list, storage, profile and backup rows). They never enter the chrome: the header storefront tabs stay text-only, a chip or subtitle may not take a brand colour (a neutral chip may hold the mark itself), and a logo is never used as a background, watermark or empty-state illustration. Faces of people, product art and game covers are content in the same sense; everything else in the interface still obeys the accent-only rule. Provenance and trademark handling: `src/assets/stores/README.md`; the legal notice in Settings → About names every owner.
- **Tabs** `.tabs > .tab` — text tabs with a 2px accent underline on the active tab. Used for game page sections and settings sub-sections; the Library uses the Collections rail and, when the rail is hidden, the toolbar quick views instead. The storefront switcher in the page header (`#store-switcher.store-tabs`) is the same `.tab` item stretched to the full header height, with a **single sliding underline** (`.store-tabs-underline`, 140ms transform/width, disabled under `prefers-reduced-motion`) positioned by `nav.ts` on view and resize — never an observer or a loop. It lists all nine embedded storefronts (Epic Games / GOG / Steam / Xbox / Battle.net / Ubisoft / EA / Riot Games / Amazon Games) as brand names in Latin script in every locale; the row scrolls horizontally rather than wrapping when the window is narrow. While a storefront is still loading, the active tab carries the launcher's spinner (`.is-loading`); that is the only motion allowed in the header. The header carries no other control, and the storefront row is the only switcher — never add a second segmented control next to it.
- **Library navigation & header toolbar** `.lib-nav-strip` + `#lib-header-toolbar` + `#lib-header-search` — inside `#page-header`, right-aligned quiet controls group cleanly as: Stores, unified 2-column Sort & Group popover, Filters, a hairline divider, quiet icon actions (View popover for `Grid`/`List`/`Split` + density, `+` add menu, `⋯` overflow), and `"Search games"` (`#lib-search-input`, `/` or `Ctrl+F` focuses, Esc clears then blurs) anchored at the far right. Below `#page-header`, `.lib-nav-strip` (shown while the rail is unpinned unless Split view is active) provides borderless text tabs (`All`, `Installed`, `Favorites`, hairline separator, up to six pinned collections) with a 2 px bottom accent line and a right-aligned `Collections` drawer trigger (no count badge); the quick-view tabs (`All` / `Installed` / `Favorites`) carry no count badges (the header already states the visible count) and render one step larger (16 px text, 44 px row, 3 px active rule) than the pinned collection chips beside them (pinned chips hold-and-drag reorder in place, swapping live under the pointer and persisting as the rail's pin order). Only one controlled menu is open at a time (`S.libOpenMenu`); text labels collapse to icon + tooltip under 1240 px.
- **Library context strip** `.lib-context` — flat line with a bottom hairline (no card or shadow) above the grid — or, in Split view, heading the detail pane inside `.lib-split-pane` at the same height as the tree's header row — shown only while a collection/series/progress lens or advanced filter is active. It avoids repeating what is already on screen and carries no kind tag (`Collection`/`Smart`/`Series`/`Progress`): the header owns the visible count (`X of Y games`), so the strip adds an installed readout (`M / N Installed`), achievement progress (earned / total when the member games carry sets), playtime and informative rule chips (a rule that only restates the collection title, e.g. `Series: Spider-Man` on `Spider-Man`, is dropped). The marker + title are omitted while the active row is already highlighted in the pinned rail or the active nav-strip chip (Split keeps the title since its nav strip is hidden; entering Split clears carried-over lenses anyway, so this applies to a lens picked while already in Split). It lists removable active-filter chips with Clear filters / Save filters, and keeps contextual actions on the right (Pin to top, Edit, Snapshot or Auto-update where available, clear `×` — direct buttons, no overflow menu).
- **Collections rail** `.col-rail` - full-height slide-over drawer opening from the right edge (where the `Collections` trigger sits) right below `#page-header` (`top: calc(var(--winbar-h) + var(--header-h))`, `Ctrl+B` or `Collections`) and pinnable into a 248 px sticky column on the inline-end side of `.lib-body` (right in LTR, left in RTL) on windows wider than 1100 px (`efxlve-col-rail-pinned`). Both forms paint their own panel behind the rows (`--surface-1`, or the same frosted dark/light sheet as the drawer over game art or an OLED HyperGlass wallpaper) so bright art behind the library never washes out the text. Top bar carries the `Collections` title plus collapsible search, Manage gallery, Pin/Unpin, and Close actions; one scroll list below holds `COLLECTIONS`, `PROGRESS` and `SERIES` at the bottom (top-five preview) — all open by default, with no Collections/Series tab buttons, and the `All` / `Installed` / `Favorites` quick views stay only in `.lib-nav-strip`. IGDB enrichment runs automatically in the background, so the rail carries no coverage footer or refresh button. Active rows use the 2 px accent rule; row actions replace the count on hover, keyboard focus or when active (opening the drawer focuses the first row for arrow-key navigation without making it look selected); `ArrowUp`/`ArrowDown` moves focus between visible rows. Section collapse persists.
- **Collections dialog** `.col-gallery` — "Manage collections" overlay in `#collection-root`: flex column with a fixed header (36 px icon tile, title, `N collections · M games` subtitle, optional Clear filter, quiet close button) and one scrolling body. Body order: saved collections grid (188 px poster-fan cards; pin/random/edit actions appear on hover or keyboard focus; add cards for New collection / New smart collection, or an empty state with both actions), Smart collections grid (48 px rows), and Series as quiet 34 px rows (click filters, pin replaces the count on hover/focus; top-12 preview plus native `<details>` Show all N series / Show fewer series).
- **Split view** `.lib-split` (`src/styles/library-split.css`) — optional third view mode and full-bleed workspace: `#view` drops its page padding and scroll gutter while Split is mounted, so a 276 px collapsible tree (in-place search, Installed-only toggle, Favorites, user collections pinned-first, Uncategorized/All with progressive chunks; own scroll, hairline divider) and the real Game Page in `#lib-split-detail` fill the whole area below the header with no outer gaps. Entering Split opens on the whole library: any carried-over collection/series/progress lens, quick view, library search or facet filter is cleared (`resetLibraryForSplit()`), the tree's own search / Installed-only toggle resets, and the All tab's sort applies. When a lens is picked while already in Split (gallery or palette), the tree renders that lens as one flat list without a group header. The detail column (`.lib-split-pane`) holds the real Game Page and, when a lens or advanced filter is active, the context strip at its top (matching the tree's header-row height) instead of spanning above both panes. The detail pane embeds the same `.game-hub` markup, hero, action bar, tabs and live patches as the full `#modal-root` overlay (`openEpicModal` renders into the Split pane while Split is active, hiding only the back button) and scrolls independently. The detail pane is part of the workspace, not a dismissible overlay: the header Back button / `Alt+Left` follow navigation history instead of closing and remounting the embedded page. The top `.lib-nav-strip` hides in Split since the tree already carries the views, the Library header/toolbar stays visible, and leaving Split closes the embedded page.
- **Group shelves** `.lib-groups > .lib-group` — collapsible 30 px headers (chevron, label, count, hairline rule above `.pgrid`/`.lib-list`). A grouping mode that yields only one group is suppressed and rendered as the plain grid without a shelf header. `Group by: Letter (A–Z)` pairs with `#lib-alpha` so clicking or scrubbing a letter jumps straight to its shelf.
- **Storefront order is fixed and deliberate (decision, 29.09.2026):** Epic Games → GOG → Steam → Xbox → Battle.net → Ubisoft → EA → Riot Games → Amazon Games. The criterion is two-stage and checkable: first the storefronts the launcher itself manages (install, update, launch, library and playtime data) in integration order — Epic, then GOG, then Steam — and then the browse-only storefronts (embedded shop pages, where nothing installs from here) by how often a PC player actually shops there: Xbox (Game Pass catalogue), Battle.net (Blizzard titles), then Ubisoft and EA, whose PC catalogue is mostly bought on Steam or Epic, and Riot Games, whose titles are free to play and live in its own client. Amazon Games closes the row as a cloud-service claims page (Luna) with nothing to install locally. Two alternatives were considered and rejected: **alphabetical** (it would lead with a store the launcher cannot transact with, and alphabetical order is a tool for long, homogeneous, scannable lists — settings or language pickers — not for branded tabs) and **usage-sorted** (dynamic reordering under the user's cursor destroys spatial memory for a gain of zero: every tab is visible at once, so there is nothing to hunt for). Reordering is a one-time, data-backed release decision — never per-user, never automatic. Keyboard and controller focus follow the same DOM order, which is the second reason the order must not move.
- **Chip / badge** `.chip` — 20px, `--r-sm`, tinted by state only.
- **Info box** `.info-box` - surface-1, `--line` border, `--r-sm`, one info icon and one sentence. Used where an explanation is needed but must not live inside a card body (the Accounts page: accounts are optional, client stores keep their own games; the Downloads page: which downloads the settings apply to; the Cloud Saves page: where backups go).
- **Support matrix** `.acc-details` - a native `<details>` inside a store card: nine feature rows (library, install, launch, achievements, playtime, cloud, store, screenshots) with a state word and a one-line note. Collapsed by default so the Accounts page stays a short list of cards; the Accounts page groups the cards under three captions (launcher-managed stores, client stores, coming soon).
- **Settings details** `.settings-details` - a native `<details>` styled as a settings row: the summary shows the row title and a status chip, the body holds the fields. Used for keys that are set once (Integrations: Steam Web API key, SteamGridDB).
- **Card** `.card` — surface-1, `--line` border, `--r-md`, 16px padding.
- **Apps shelf** `.card.app-card` — one destination per tile using the shared `.card` surface and `.section-title` group headers so every theme styles the shelf natively: a 46px brand tile marked with the app's own filled glyph, the name and a two-line description, and a sibling pin control in the top-right corner (never a nested button). Clicking anywhere on the tile opens the app; a pinned tile takes a 2px top accent bar, an accent-tinted brand tile and its pin reads “Unpin”. Groups are Music, Media, Streaming, Social, Custom and Tools; the page has its own instant search field (the global palette also finds apps). The sidebar strip is the same icon (`core/apps.ts` is the only frontend list), up to 19px on a tile that shrinks with the rail (44px maximum); it carries a 2px bottom rule when active and a small Discord unread or call badge in its corners. A capped strip of 6 pins fills one responsive row that spreads on a wide sidebar, and wraps into centered compact tiles in the collapsed rail, so the games block and mini player keep their place. A generic web app (Apple Music, Twitch, Kick, the promoted streaming/social apps and user-added web apps) keeps Reload and Open in browser in the page header; the site itself fills the content area.
- **Sidebar games** `.sb-games` — pinned games first, then recently played, sharing five rows. A pinned row always shows its pin action; a recent row reveals it on hover or keyboard focus. The pin is a sibling button, never nested inside the game row button. The block is the sidebar's flexible part: it scrolls on a short window instead of pushing the transport or the collapse control out. The five-slot rule lives in `core/sidebar-games.ts`, not in CSS.
- **List row** `.row` — 48–56px, hover surface-2; the only list pattern (downloads, queue, updates, settings rows).
- **Alphabet rail** `.lib-alpha` — a fixed 9px A–Z column on title sorts, parked in the inline-end gutter (right in LTR, left in RTL) unless the Collections rail is pinned in that column, in which case it moves to the opposite inline-start gutter and the view reserves its padding there. Present buckets are buttons, empty ones stay disabled; it is not shown for year, rating or playtime sorts.
- **Game-art backdrop** `#game-scene` — opt-in fixed layer holding the selected game's blurred wide art. With it on, the title bar and sidebar become 58% translucent with a 22px blur, and the game page loses its opaque layer; the Collections rail (drawer, docked column or Split) keeps a frosted dark sheet (white in light and gloss schemes) so its text stays readable, and a theme's own scene yields to it. Off by default.
- **Modal** `.modal-backdrop > .modal` — surface-1, `--r-md`, 1 shadow level.
- **Empty state** `.empty` — 36px muted icon, one title, one sentence, one button. Inside a panel or tab card the same content uses `.empty-panel`: the icon sits in a 44px `--surface-2` tile so the block reads as a state, not as a dashed placeholder, in every theme.
- **In-game notification** (`src/features/achievement-card/ach-card.ts`) — one card component, rendered by both the Settings stage and the in-game toast webview (`src-tauri/src/overlay/toast.rs`). 440px wide (normal; 380 small, 520 large), 14px corners, the selected theme or rarity palette on a neutral dark plate, a neutral hairline, a 42px art tile with the achievement picture or a trophy, the tier word in the accent colour with a muted rarity/count line, one 14.5px semibold title and one 12px muted line (both single-line with ellipsis), and an optional 2px progress rule. No glow, ray, particle or border sweep. One animation setting drives the whole card — `minimal` (rise and settle), `slide` (from the screen edge), `soft` (fade) or `pop` (slight scale) — with the matching closing motion derived from the same choice; there is no separate exit setting. The Settings preview shows the newest unlock's own art so the picture path is visible, and falls back to the trophy when the launcher has none. It takes one of six screen anchors, never takes focus or input, and the Settings preview runs the same markup and keyframes.

## 5. Motion

- Transitions: `opacity`, `color`, `background-color`, `border-color` at 140ms ease-out.
- One documented exception (29.09.2026): the Manage panel's search field opens from its header icon with a `width` + `opacity` transition at 140ms ease-out. The motion explains where the field came from; it never loops and never plays on a hover.
- Allowed one-shot keyframes (must stop): `page-in` (view change), `fade-in` (game hero, store loading, overlay). Never loop except the loading spinner.
- **Platinum celebration (game page, decision 25.10.2026):** a completed achievement set gets one short celebration when the cup is painted: an accent glow bloom, an expanding ring, sparkles, a monochrome particle burst and a single shine sweep, plus a small rise-in for the card and a pop for the filled trophy in the achievements tab. The glow follows `--accent`, so it stays legible in White, Gloss and Blades. It runs once and stops; `prefers-reduced-motion` removes it. This is the only particle burst in the launcher; do not reuse it for downloads, updates, notification cards or other counters.
- No transform zoom/lift on hover, no Ken-Burns, no pulses. The library cover grid is the one exception: a card lifts as one unit (cover and caption together), the cover takes a calm 3D tilt, and a cursor-following light crosses it. Layout never moves; the cover scales from its bottom edge so the caption gap stays constant. `prefers-reduced-motion` disables the tilt, lift and light.
- `:active` press feedback: `transform: scale(0.98)` on buttons only.

## 6. Forbidden (zero tolerance)

- Gradients on buttons or surfaces, neon/glow `box-shadow`, `background-clip: text`. The single exception is the image scrim under the game page / TV hero title (`.gp-hero-scrim`), which exists only for text legibility over key art.
- `backdrop-filter` outside the opt-in glass theme scene and the game-art backdrop; both are user-selected, never a default surface.
- Emojis in UI text (use `icon()` SVGs or ISO language codes).
- Per-screen button styles. If a screen needs a new button look, it does not.
- Borrowed brand vocabulary in class names (`ps5-`, `apple-`, `xbox-`, `aero-`) for new code.

## 7. Performance contract

Reference hardware: 8 GB RAM, 5th-gen i5, integrated GPU, HDD, slow network.

- Library: progressive chunks (48 + 36), `loading="lazy"` covers, in-place card patching (`patchLibraryCardDom`); never a full `innerHTML` rebuild on progress events.
- Repeated tiles and rows carry `contain: layout paint` + `content-visibility: auto` with an intrinsic size close to the real one. Removing the containment was measured to raise >20ms frames from 2 to ~50 while scrolling 500 games; do not drop it.
- Idle = zero work: no rAF loops, no polling, no running CSS animations.
- Shadows: one level (`--shadow-pop`) and only on floating layers (menus, modals, toasts).

## 8. Full Screen Mode

Full Screen Mode is a console shell over the same tokens, actions and data as the desktop UI. It never duplicates the desktop chrome: the winbar, sidebar and page title/search header are hidden.

- **Shell.** `couch-shell.ts` owns the fixed top bar (Home, Store, Library, Downloads, Apps; profile, notifications, controller/battery, clock and Menu on the right) and the controller sheets. The desktop `#page-header` only appears as a slim contextual sub-bar when the page owns tools the top bar does not (store tabs, profile tabs, the library `+` menu). Every control still uses the normal `data-view` / `data-act` router. In Library the utility controls stay mounted in `#page-header` and the quick views in the nav strip; LB/RB cycles the visible quick views, pinned chips, `Collections` trigger and rail rows.
- **Home.** `couch-home.ts` paints the Full Screen landing page: a Continue hero from the recent library games, a recent-games shelf, pinned and recent apps, and download/app status tiles. Entering Full Screen opens Home; leaving it returns to the desktop page the player came from.
- **Apps.** The Apps Hub renders console tiles grouped as Pinned, Recent and categories. Hover-only quick actions are removed in Full Screen; A opens, X pins/unpins, Y opens search and Start/Menu opens an action sheet (browser, PiP, unload, edit/remove custom app, manage/add apps). Pinned apps remain reachable without the hidden sidebar.
- **Embedded pages.** Spotify, media apps, generic/custom web apps, Discord and the Store child fill the whole content width above a reserved bottom prompt strip. Native child webviews always paint above HTML, so menus, palettes and the controller keyboard park the child instead of trying to layer over it. In Full Screen the controller drives these pages through the pointer bridge (`couch-pointer.ts` + `src-tauri/src/couch_pointer.js`): left stick/D-pad moves the cursor, A clicks, right stick scrolls, B returns to the previous shell page, Start opens the menu; LB/RB switch storefront tabs and cloud gaming keeps its native pass-through.
- **Focus and input.** The shared focus engine owns the ring; pages open with focus in their content. B follows the navigation history (an app returns to Apps, not Library). Hints are contextual (`couch-hints.ts`): only actions that exist on the current screen are shown. A/B can be swapped, haptics are optional, and Y/Select opens the palette.
- **Text entry.** Selecting a text field with the pad opens the on-screen keyboard, which writes through the real input rather than a shadow value.
