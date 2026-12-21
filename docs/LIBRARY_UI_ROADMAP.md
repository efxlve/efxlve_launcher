# Library UI — Layout & Simplification

The Library page is built around one navigation column, one sticky toolbar and a
slim context strip. The same active view is stated once in the rail and once in
the context strip; covers start directly below the toolbar. This document
records the shipped layout, the decisions behind it and open work.

---

## 1. Principles & scope

**Principles**

- One navigation model inside the Library: the Collections rail is the single
  place for views, collections, progress filters and series; the toolbar holds
  search, store, sort, group, filters and display options.
- The active selection is shown in one primary place (rail) plus one slim context
  strip, not in a tab strip, rail row, banner and header count at the same time.
- Covers come first: persistent chrome above the grid is the toolbar (44 px) plus
  the context strip only while a lens or advanced filter is active.
- Every capability stays one or two clicks away: quick views, pinned collections,
  built-in progress filters, series, smart rules, snapshots, auto-update,
  advanced filters, save filters, grouping, sorting, grid/list/density, random
  game, hidden games, refresh, overview gallery and Full Screen/gamepad.
- Same visual language as the rest of the app: existing tokens, hairlines, 2 px
  accent active rule, no gradients or glows, tabular-nums counts, `icon()` SVGs.

**Scope boundaries**

- No backend, IPC or collection storage changes; collections, rules, pins and
  IGDB sync keep their formats. Local UI preferences persist in browser storage
  (rail pin and collapsed sections).
- No redesign of the game page, drawer, stores or visual theme/token system.
- No new discovery features. Power features (group-by, pagination option, list
  view, alphabet rail, hidden games, cover art options) are kept.

---

## 2. Current layout

### 2.1 Structure (wide window, rail expanded)

```
+-------+--------------------------------------------------------------------------------------+
| app   | <-  Library   12 / 248 games    [Stores ▾][Sort & Group ▾][Filters 2] ... [Search]  |  page header 56 px (library tools + search mounted inside)
| side  |--------------------------------------------------------------------------------------|
| bar   | All | Installed | Favorites             [pinned chips...]          [Collections]   |  nav strip 36 px (below header, hidden in Split)
|       |--------------------------------------------------------------------------------------|
|       | [marker] The Walking Dead…  6 / 6 installed · 42h   [Pin][Edit][×]                  |  context strip (only when active)
|       | +--------+  +--------+  +--------+  +--------+  +--------+  +--------+                |
|       | | cover  |  | cover  |  | cover  |  | cover  |  | cover  |  | cover  |                |  grid
|       | +--------+  +--------+  +--------+  +--------+  +--------+  +--------+                |
+-------+--------------------------------------------------------------------------------------+
```

The Collections panel is a 288 px slide-over drawer that opens from the right
edge below `#page-header`, where the Collections button sits; on windows wider
than 1100 px it can be pinned as a 248 px sticky column inside `.lib-body`
beside the grid, docking in the same inline-end column (right in LTR, left in
RTL). While it is docked, the A–Z alphabet rail moves to the opposite gutter.
Header row carries the `Collections` title plus
collapsible search, Manage collections, Pin/Unpin and Close actions; sections
`COLLECTIONS`, `PROGRESS` and `SERIES` share one scroll list:

```
+---------------------------------+
| Collections          [Q] [▦] [📌] [×] |
| [Search collections…]           |
| COLLECTIONS                    + |
|   📌 The Walking Dead…        6 |
|   📌 Mafia                    5 |
|      Life is Strange          7 |
| PROGRESS                        |
|   Not played              1,227 |
|   Almost finished            3  |
|   Completed                 22  |
| SERIES (23)                     |
|   Zup!                      15  |
|   Grand Theft Auto          11  |
|   Resident Evil             11  |
|   Show all 23 series            |
+---------------------------------+
```

The `All` / `Installed` / `Favorites` quick views, pinned chips and the
`Collections` drawer trigger live in the nav strip below the header.

### 2.2 Collections rail (`src/features/collections/collections-rail.ts`)

- **Width & behaviour:** Full-width Library workspace (`.page.lib-page { max-width: none }`) by default: the Collections panel opens as a 288 px slide-over drawer from the right edge (`open-col-rail` or `Ctrl+B`) without shrinking the cover grid, and closes via backdrop, Escape, the close button or picking a row. On windows wider than 1100 px, the header Pin button (`toggle-col-rail-pin`, persisted in `efxlve-col-rail-pinned`) docks it as a full-height 248 px sticky column in the inline-end column of `.lib-body` (after `.lib-content`, so right in LTR and left in RTL) with no top-offset jump on scroll; the alphabet rail switches to the opposite gutter while it is docked. The docked column paints a `--surface-1` panel (and the same frosted dark/light sheet as the drawer under the game-art backdrop or an OLED HyperGlass wallpaper) so bright art behind the library cannot wash out its row text. In Split view (`S.epicViewMode === "split"`), the rail always stays in drawer mode so two side panels never stack. The rail is wrapped in `.col-rail-host { display: contents; }` so `refreshCollectionRailInPlace()` can rebuild it without touching the grid.
- **Header row & single scroll list:** No Collections/Series tab buttons — the header shows a plain `Collections` title and the right-hand icon cluster: collapsible Search toggle (`toggle-col-rail-search`), **Manage collections** (`open-col-gallery`), **Pin/Unpin sidebar** (`toggle-col-rail-pin`), and **Close** (`close-col-rail`). All sections (`COLLECTIONS`, `PROGRESS`, and `SERIES` last) live in the same scroll list; the `All` / `Installed` / `Favorites` quick views live only in the nav strip. The filter box (`#col-rail-search`) stays tucked away until toggled; typing filters across all sections in place via `filterCollectionRailRows()`.
- **`COLLECTIONS` section** (collapsible, default open): user collections only,
  manual and user smart together. Pinned collections come first (max 6, in pin
  order), then the remaining stored order. Rows show marker/icon, name, count and
  reveal pin + edit actions on hover/focus/active; saved smart collections carry
  rule text in the tooltip and a `sparkles` marker when no custom icon is set.
  The header carries a native `<details>` `+` menu with **New collection** and
  **New smart collection**. An empty collections list shows one muted "New collection" row.
- **`PROGRESS` section** (collapsible, default open): built-in
  smart filters; zero-count rows stay hidden. Rows are styled quieter than user
  collections because they are computed views.
- **`SERIES` section** (collapsible, always last at the bottom of the rail):
  every detected series renders in the shared scroll list (top-five preview
  plus `Show all N series`). Rows keep Save (`series-save`) and Pin
  (`series-pin`) actions. IGDB enrichment runs automatically in the background;
  there is no coverage footer or manual refresh button.
- **Pinning:** Pin toggles move the row to the top of `COLLECTIONS`, keep
  storage in `efxlve-pinned-collections` (max 6), and surface up to six compact
  one-click chips in the toolbar while the rail is unpinned.
- **Keyboard:** `Ctrl+B` toggles the rail/drawer; `ArrowUp`/`ArrowDown` moves
  focus between visible rows; `Ctrl+K` Command Palette searches both user
  collections and detected series directly.
- **Collapsed sections:** `S.colRailCollapsedSections` persists under
  `efxlve-col-rail-sections`; toggling is handled in place by
  `toggleRailSection(key)`.
- **Data:** `collectionRailData()` is memoised per library revision, language,
  collections signature, pins, separate-copies mode and shared-library flag,
  and returns `collections`, `progress`, `series` and `totalGames`.
  `collectionRailSignature()` returns a cached fingerprint of those rendered
  values (not the library revision), so unrelated data arrivals still patch the
  grid in place. When the displayed rail values change,
  `patchLibraryGridInPlace()` refreshes the rail host and toolbar in place and
  updates the context strip; pin toggles and reorders use the same
  `refreshCollectionRailInPlace()` path.

### 2.3 Header utility bar & Navigation strip (`src/features/library/library-toolbar.ts`)

- **Header utility bar (`#lib-header-toolbar` + `#lib-header-search`, inside `#page-header`):**
  Mounted directly into the right span of `#page-header` while viewing the
  Library (hidden on other pages, game pages, and setup/error states), keeping
  tools and search permanently reachable while scrolling and letting covers
  start higher.
  - **Order & Filters:** Quiet resting controls (`All Stores`, one unified
    2-column `Sort by` + `Group by` popover including `Letter (A–Z)`, and
    `Filters` with active-count badge). Labels collapse to icon + tooltip under
    1240 px.
  - **Actions:** Separated by a 1 px vertical hairline: quiet icon buttons for
    `View` (`Grid` / `List` / `Split` + density), `+` (Add custom game / Import
    folder), and `⋯` overflow.
  - **Far right (`#lib-header-search`):** `"Search games"` (`#lib-search-input`,
    120 ms debounce; `/` and `Ctrl+F` focus, `Esc` clears then blurs), matching
    the global search position on every other page.
- **Navigation strip (`.lib-nav-strip`, 36 px, scrolls with page):**
  Shown directly under `#page-header` while the Collections rail is unpinned
  (default); hides automatically when the rail is pinned and in Split view
  (the Split tree carries its own search, Installed toggle and collections). Left
  side carries borderless text tabs (`All`, `Installed` and `Favorites` — no
  count badges; one step larger than the rest, at 16 px text, 44 px row and a
  3 px active rule — a thin hairline divider, and up to six
  user-pinned collections) with a 2 px bottom accent underline on the active
  tab. Pinned chips are hold-and-dragged to reorder them: they swap live under
  the pointer with a 150 ms horizontal slide, and the new pin order persists
  and updates the rail too. Right-click also offers Move left / Move right.
  Right side holds the quiet `Collections` drawer trigger (`open-col-rail`,
  `Ctrl+B`; no count badge).
  - The **View** popover holds the **`Grid` / `List` / `Split`** segmented
    control and the density list for Grid (`Auto` at 6 columns on 1080p/1440p
    and 7 above 1760 px, `Micro` at 108 px minimum tiles, `Compact`, `Standard`,
    `Large`, `XL`) or List (`Compact`, `Standard`, `Large`). Switching view mode
    or density updates the mounted view in place and keeps the popover open.
  - **`Split` view** (`src/features/library/library-split.ts`) is a full-bleed
    workspace: `#view:has(> .page.lib-page.is-split)` drops page padding and the
    scroll gutter and becomes a flex column, so the 276 px collapsible
    collections-and-games tree (own scroll, in-place search, Installed-only
    toggle, Favorites, user collections, Uncategorized/All with progressive
    chunks, hover quick-Play, arrow-key navigation) and the right column
    (`.lib-split-pane`: optional context strip above the real Game Page) fill the
    area under the header with no outer gaps (0 gap; hairline divider). Entering
    Split opens it on the whole library: `resetLibraryForSplit()` drops any
    carried-over collection lens, quick view, library search or facet filter,
    resets the tree's own search / Installed-only toggle, and applies the All
    tab's sort (also when Split is the saved startup view). When a lens is
    picked while already in Split (gallery or palette), the tree flattens to
    that lens's games with no group header. The pane
    reuses the existing Game Page in
    `#lib-split-detail`: `openEpicModal` renders the same `.game-hub`
    markup into the Split pane (no `#modal-root` overlay, no history entry), so
    hero art, actions, tabs and live patches are shared. Selecting a tree row
    calls `openSplitGamePage(appName)`; `hydrateSplitGamePage()` remounts after a
    results rebuild; leaving Split or closing the page goes through `closeModal()`.
  - The **`⋯`** menu holds Random game, Hide games and Refresh Library; the
    refresh item shows a spinner while a sync runs.
- **One open menu:** `S.libOpenMenu` (`"store" | "sort" | "group" | "view" | "more" | "add" | null`)
  replaces the old per-control booleans. `setLibraryMenu` / `toggleLibraryMenu` /
  `closeLibraryMenus` toggle the menu DOM and `aria-expanded`; clicking outside a
  `[data-lib-menu-root]` or choosing most actions closes the open menu. Store
  selection and View adjustments are the exceptions that keep their popover open.
- **Responsive:** at 1280 px and below, button labels collapse to icons while
  tooltips and `aria-label`s stay; at 1100 px and below the rail is a drawer and
  the toolbar always shows `Collections` and the quick views.
- **Skeleton:** `renderSkeletonLibrary()` renders the same toolbar and a
  placeholder grid inside `#lib-results` during the initial account check.

### 2.4 Context strip (`src/features/library/library-context.ts`)

A flat line inside `#lib-results` above the grid — or at the top of the detail
column inside `.lib-split-pane` in Split view — (bottom hairline, no card,
shadow or animation), rendered by `renderLibraryContext()`; empty and omitted
when nothing is narrowed.

- **Active lens:** no kind tag (`Collection`/`Smart`/`Series`/`Progress`); meta
  (`M / N Installed` plus earned / total achievements when the member games
  carry achievement sets, and playtime when known — the header already owns the
  `X of Y games` count) and only
  informative rule chips for saved smart collections (a rule that only
  restates the collection title, e.g. `Series: Marvel's Spider-Man` on
  `Marvel's Spider-Man`, is dropped). The icon + title are omitted when the lens
  is already highlighted in the pinned rail or the active nav-strip chip; Split
  keeps them because its nav strip is hidden (entering Split clears carried-over
  lenses anyway; this is for a lens picked while already in Split). All actions
  are direct buttons (no overflow `…` menu):
  - Manual / user smart collection: Pin to top toggle (`toggle-pinned-collection`),
    Edit (`edit-collection`), and Snapshot for smart collections or Auto-update
    for a manual collection mirroring a detected series.
  - Virtual series: Save as collection (`series-save`), Create & pin (`series-pin`)
    and Snapshot (`series-snapshot`).
  - Built-in progress: Snapshot (`snapshot-smart-collection`).
  - `×` clears the active collection/series/progress lens (`select-col-filter` to All).
- **Active advanced filters:** removable chips (`renderActiveFilterChips()`),
  inline **Clear filters** and **Save filters** actions. When a lens is also
  active, a vertical divider separates the two groups and the row wraps if needed.
- **Live updates:** `renderEpicItems()` returns the strip before the grid (or
  hands it to `renderSplitLibrary()` for the top of the detail column), so
  in-place result rebuilds refresh it automatically; on data-arrival card patches
  `syncLibraryContextInPlace()` replaces or removes `#lib-context` without
  rebuilding the covers (inserting into `#lib-split-pane` when Split is mounted).

### 2.5 Page header (`index.html`, `src/core/nav.ts`)

- `Library` title unchanged. Count comes from `libraryHeadingLabel()` in
  `src/core/selectors.ts`: `N games` when nothing narrows the grid, `X of Y games`
  while a collection/progress/series lens, quick view, query or advanced filter is
  active. `Y` (`totalLibraryGamesCount()`) and Discord presence count the same
  unfiltered `libraryBaseSummaries()` list the grid renders, so the All header,
  narrowed counts and Discord state never disagree with the cards on screen.
- **Add** and **Import folder** collapse into one `+` button (`#lib-header-add-btn`,
  `data-act="toggle-lib-menu" data-menu="add"`) rendered inside the library
  toolbar (`renderLibraryUtilityBar`) between `View` and `⋯`, with a menu
  (`#lib-add-menu`) holding **Add custom game** and **Import a folder of games**.
- The old header **Filters** button is gone; the toolbar Filters button owns the
  panel and its badge. The header global search pill (`.page-search`) is hidden in
  Library; the toolbar search replaces it, while `Ctrl+K` keeps opening the palette
  everywhere.

### 2.6 Grouping and per-view order (`src/features/library/library-groups.ts`, `src/core/library-prefs.ts`)

- Every library tab and every collection remembers its own sort order and
  grouping mode in `efxlve-lib-view-prefs` (keyed `tab:*` / `col:*`). Switching
  tabs or collections applies that view's stored pair; changing Sort by or
  Group by only updates the open view.
- Built-in defaults for views with no stored choice: **All** uses Title (A-Z)
  with **Letter (A–Z)** grouping; **Installed** uses Recently played with no
  grouping; a collection named **Plan to Play** (including localized names such
  as Russian «В планах играть» or Turkish "Oynamayı planladıklarım") uses
  **Shortest story** (HowLongToBeat main-story hours) with no grouping; every
  other view uses Recently played with no grouping. Explicit legacy per-tab sort
  entries and the retired global grouping key still seed their matching views
  on upgrade. EA App copies of a title are ordinary selectable store copies: in
  the combined library an installed EA copy represents the title (and launches
  through the EA App), while the version selector can switch between Steam/Epic
  and EA App at any time.
- `Group by: Genre` still auto-shelves with the Genre sort when grouping is off.
- `libraryGroupsFor(visible)` wraps `buildLibraryGroups` and returns `[]` for zero
  or one resulting group. A single group renders as the plain grid with no shelf
  header; two or more groups render `.lib-groups` shelves. Rendering, patching,
  scroll appends and store-filter refreshes all use the same decision. Each
  shelf carries its own `.pgrid` / `.lib-list`, so density changes apply to
  every shelf, not only the first.
- Multi-group shelves use a lighter 30 px header (chevron, label, tabular count,
  rule); collapse state still persists in `efxlve-lib-collapsed-groups`. Each
  section carries `data-lib-first` so the alphabet rail can track the active
  letter from shelf headers instead of measuring every mounted card.

### 2.7 Empty states, narrow windows, Full Screen

- Empty states keep their copy and primary actions inside the content column
  below the context strip (when a lens/filter is active).
- Narrow (< 1100 px): rail becomes the drawer; toolbar shows `Collections` and
  quick views; menus anchor right; context strip wraps; toolbar labels are
  icon-only under 1280 px.
- Full Screen / gamepad: the library tools live in `#page-header` and the quick
  views in `.lib-nav-strip`; LB/RB cycles the visible quick views, pinned chips,
  the `Collections` trigger and rail rows; the couch sub-bar shows the header
  `+` button in Library. The rule builder, editor modal and overview gallery
  stay in `#collection-root`.

### 2.8 What stays unchanged

- State and semantics of `S.epicFilter`, `S.activeCollectionId`, `S.query`,
  `S.libFilters`, `S.libGroupBy`, `S.epicViewMode`, `S.coverSize`.
- Collections storage, smart rules, snapshots, series rules, auto-update and
  automatic IGDB background enrichment.
- Filters slide-over facets, Save filters, rule builder.
- Overview gallery (`open-col-gallery`) from the rail header and Settings.
- Grid/list rendering, progressive chunks, cover warming, `patchLibraryGridInPlace`,
  alphabet rail, pagination option, hidden games, context menu, drawer.
- Visual tokens and the theme system; the header toolbar renders `.lib-head.lib-toolbar`
  inside `#page-header` and the gamepad focus engine treats its popover menus as
  the toolbar tier.

---

## 3. Implementation map

| Area | Files | Notes |
|---|---|---|
| Rail structure, counts, preview & collapsible sections | `src/features/collections/collections-rail.ts`, `src/styles/library.css`, `src/core/constants.ts`, `src/core/state.ts` | `COLLECTIONS` + `PROGRESS` split, pinned-first ordering, `+` details menu, collapsible `COLLECTIONS`/`PROGRESS`/`SERIES`, series preview + show all, `refreshCollectionRailInPlace()`. |
| Toolbar, search, menus, view popover | `src/features/library/library-toolbar.ts`, `src/features/library/library-options.ts`, `src/features/library/store-filter.ts`, `src/features/events/click-router.ts`, `src/features/events/input-listeners.ts` | Single `S.libOpenMenu` state, debounced library search (`/` focus, Esc clear), View popover with mode + density, overflow `⋯` menu, store menu integration. |
| Context strip | `src/features/library/library-context.ts`, `src/features/library/library-filters.ts`, `src/features/library/library-view.ts` | Holds the active lens and filter chips; keeps pin/edit/snapshot/auto-update/series actions and Save filters; `syncLibraryContextInPlace()` for data patches. |
| Header | `index.html`, `src/core/nav.ts`, `src/core/selectors.ts` | Context-aware count (`X of Y games`), header mounts `#lib-header-toolbar` / `#lib-header-search`, header Filters/global search hidden in Library. |
| Grouping | `src/features/library/library-groups.ts`, `src/features/library/library-view.ts` | `libraryGroupsFor()` single-group suppression; lighter shelf headers; shared decision across render/patch/append/store-filter paths. |
| Toolbar styles | `src/styles/library.css` | `.lib-head.lib-toolbar` sits statically inside `#lib-header-toolbar`; no scroll auto-hide. |
| Full Screen / gamepad | `src/features/gamepad/couch-shell.ts`, `src/features/gamepad/gamepad.ts`, `src/features/gamepad/focus-engine.test.ts` | Sub-bar tools, bumper cycling over quick views + rail rows, updated focus fixtures. |
| Docs & locales | `docs/DESIGN_SYSTEM.md`, `docs/COLLECTIONS_ROADMAP.md`, `docs/LIBRARY_UI_ROADMAP.md`, `src/locales/*.json` | 16 locale files carry the new labels/menu/section keys. |

No Rust, IPC, backend or collection-storage changes.

---

## 4. Open work

- Manual visual pass at 1920 / 1440 / 1280 / 1100 / 900 px with the main sidebar
  expanded and collapsed (especially toolbar wrapping near 1100 px and the rail
  `+` menu near the bottom of the scroll area).
- Optional: auto-collapse the rail below 1280 px on first run if feedback shows
  the grid gets too tight at 1366 px.
- Release step: add a player-facing changelog entry when cutting the next version.

---

## 5. References

- Steam Library update (collections, dynamic collections, shelves):
  <https://store.steampowered.com/libraryupdate>
- Steam interface critique (multiple simultaneous taxonomies, gulf of execution):
  <https://ixd.prattsi.org/2026/09/design-critique-steam-game-shop-interface>
- GOG Galaxy 2.0 bookmarks and sidebar filters:
  <https://www.gog.com/en/news/6_cool_things_you_can_do_in_gog_galaxy_20_that_you_might_have_missed>
- Xbox PC app aggregated library (All games / Installed / available):
  <https://news.xbox.com/en-us/2025/09/15/access-gaming-library-xbox-on-windows-pc-and-handheld/>
- Playnite desktop layout (sidebar, top panel, explorer and filter panels):
  <https://api.playnite.link/docs/manual/gettingStarted/playniteDesktopMode.html>
- Heroic library redesign PR (labelled search/filters/sort in the library bar):
  <https://github.com/Heroic-Games-Launcher/HeroicGamesLauncher/pull/5489>
- OpenBox 3.0 library workspace (single sticky header, collapsed secondary
  sections, games above the fold): <https://openboxgl.github.io/guides/library/>
- Progressive disclosure — GitLab Pajamas:
  <https://design.gitlab.com/patterns/progressive-disclosure>
