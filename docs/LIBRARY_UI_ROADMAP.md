# Library UI — Simplification & Layout Roadmap

The Library page works, but it asks the player to read four navigation layers
before reaching the games: the page header, a horizontal tab strip with pinned
collections, a collections rail with three sections, and a large active-collection
banner. The same selection is repeated in several of them. This document records
the audit, the research, the chosen target layout and a phased plan. Nothing here
is implemented yet.

---

## 1. Goals & non-goals

**Goals**

- One navigation model inside the Library: a single rail for views, collections,
  progress filters and series; one sticky toolbar for search, store, sort, group,
  filters and view options.
- The same selection is shown in one place plus one slim context strip, not in a
  tab, a rail row, a banner and the header count at the same time.
- Game covers become the first thing on screen: persistent chrome above the grid
  drops from up to four rows (~230–260 px) to two slim rows (toolbar 44–48 px +
  optional context strip 40–64 px).
- Every existing capability stays one or two clicks away: quick views, pinned
  collections, built-in smart filters, series, smart rules, snapshots, auto-update,
  advanced filters, save filters, grouping, sorting, grid/list/density, random game,
  hidden games, refresh, overview gallery, Full Screen / gamepad.

**Non-goals**

- No backend, storage or IPC changes; collections, rules, pins and IGDB sync keep
  their current formats.
- No redesign of the game page, drawer, stores or the visual theme/token system.
- No new discovery features (Home shelves, recommendations, moods). This is a
  simplification of the existing page, not a new product surface.
- No removal of power features (group-by, pagination option, list view, alphabet
  rail, hidden games, cover art options).

---

## 2. Audit of the current Library page

### 2.1 What the screenshots show

Both screenshots are the same Library state (a smart series collection "The Walking
Dead - A Telltale Games Series" is active, 6 games, grouped by install status):

1. **Page header:** back arrow, `Library`, `6 Games`, then Add, Import folder,
   `Filters`, `Search Ctrl K`.
2. **Sticky filter strip:** `All · Installed · Favorites · Collections ⛁ ·
   Mafia · Life is Strange · The Walking Dea…` on the left; `All Stores ▾`,
   `Title (A-Z) · Install status ▾`, grid/list/density seg, shuffle, hide,
   refresh on the right.
3. **Collections rail:** header `COLLECTIONS` with overview + collapse icons,
   search box, then
   - `SMART COLLECTIONS`: Not played 1227, Almost finished 3, Completed 22,
     Forgotten 40, **Mafia 5, Life is Strange 7, The Walking Dea… 1** (user-created
     smart series collections mixed with built-ins),
   - `SERIES`: 20+ rows (Zup! 15, GTA 11, Resident Evil 11, Call of Duty 9, …) with
     an internal scrollbar,
   - `COLLECTIONS` below the fold,
   - footer: `+ New collection`, `✦ New smart collection`.
4. **Active banner:** large card with icon, `The Walking Dead - A Telltale Games
   Series`, `Smart · 6 games · 0 Installed`, rule chip, and four buttons:
   `Unpin from library tabs`, `Edit`, `Snapshot`, `Clear`.
5. **Group shelf:** `Not installed 6` header even though all six games are in it.
6. **Grid:** 5 covers (main sidebar expanded) or 6 (sidebar collapsed); one cover
   wraps to a second row in the expanded-sidebar screenshot.

The same active selection is visible in four places: the pinned tab (underlined
`The Walking Dea…`), the rail row (`The Walking Dea…` with pin/edit icons), the
banner title, and indirectly the header count `6 Games`.

### 2.2 Problems

| # | Problem | Evidence |
|---|---|---|
| P1 | **Selection repeated four times.** Pinned tab, rail row, banner and header count all describe the same active lens. | Screenshot: The Walking Dead in tab + rail + banner + `6 Games`. |
| P2 | **Two collection navigations.** Pinned collections live in the tab strip *and* in the rail; `Collections` tab semantics overlap with the rail; user smart collections (Mafia, Life is Strange, The Walking Dead) appear under `SMART COLLECTIONS` and again as pinned tabs. | Tab strip + rail `SMART COLLECTIONS` section. |
| P3 | **Four taxonomies with no hierarchy.** Quick tabs (All/Installed/Favorites), built-in smart filters, auto-detected series and user collections all compete; the rail scrolls on a typical library. | Rail: 7 smart + 20+ series + collections, internal scrollbar. |
| P4 | **Toolbar noise and hidden modes.** Seven controls share the strip row; shuffle/hide/refresh are icon-only; Sort concatenates two dimensions (`Title (A-Z) · Install status`) because Group-by is inside the Sort menu. The user sees a `Not installed` shelf without a visible hint that grouping is on. | Filter strip right side; `library-view.ts` tools markup. |
| P5 | **Heavy banner.** An ~84 px card for one lens, repeating title/meta from the rail, with `Unpin from library tabs` as a prominent action and `Clear` duplicating `All`. | `.lib-collection-banner` markup + CSS. |
| P6 | **Redundant group header.** A group shelf renders even when only one group exists. | `Not installed 6` with 6 not-installed games. |
| P7 | **Split filtering and search.** `Filters` sits in the page header, `All Stores` in the strip, facets in a slide-over, text/field query (`S.query`) has no visible input (the header `Search Ctrl K` opens the global palette). | `#page-header`, `library-filters.ts`, `parseQuery`. |
| P8 | **Rail chrome.** `COLLECTIONS` title above sections that include non-collection built-ins; two full-width creation buttons at the bottom; series list unbounded; Manage and Collapse icons easy to miss. | Screenshot rail. |
| P9 | **Ambiguous header count and actions.** `6 Games` is the filtered count, indistinguishable from the library total; Add and Import folder are two separate icon buttons; back arrow is always present. | `syncPageGameCount()`, header buttons. |
| P10 | **Narrow / collapsed layouts shift controls.** Pinned tabs fold under 1100 px (CSS `display:none`), the rail turns into a drawer opened from a `Collections` tab that no longer looks like a filter, and quick views are split between the strip and rail. | `library.css` `@media (max-width: 1100px)`, `open-col-rail`. |

### 2.3 Chrome budget (wide window, filtered state)

| Zone | Height / width | Where |
|---|---|---|
| Page header | 56 px | `index.html#page-header` |
| Sticky filter strip | 48 px + 18 px margin | `.lib-head`, `.lib-filters`, `.lib-tools` |
| Collections rail | 232 px wide, internally scrolling | `.col-rail` in `collections-rail.ts` |
| Active banner | ~84 px + 20 px margin | `.lib-collection-banner` |
| Active filter chips | ~36 px + 14 px margin when facets active | `.lib-active-filters` |
| Group shelf | ~40 px + gap | `.lib-group-head` |

Before the first cover: **~230–260 px** when a collection is active. Two rows of
covers fit in the remaining viewport of the screenshots.

### 2.4 Code map

| Area | Where | Notes |
|---|---|---|
| Page header | `index.html` (`#page-header`, `#lib-header-*`, `.page-search`), `src/core/nav.ts` (`syncPageGameCount`, header button sync), `src/features/gamepad/couch-shell.ts` | Title, filtered count, Add, Import, Filters, global Search. |
| Strip & tools | `src/features/library/library-view.ts` (`libraryHeader`, `libraryFilterTabsHtml`, `pinnedCollectionTab`, `collectionsTabLabel`, `syncPinnedCollectionTabs`, `updateLibraryFilterInPlace`, `renderEpic`, `initCollectionTabs` drag reorder) | Tabs, pinned collections, Store/Sort/View tools, shuffle/hide/refresh. |
| Sticky behaviour | `src/features/library/library-head.ts` | `.lib-head` auto-hide/pin state on `#view`. |
| Rail | `src/features/collections/collections-rail.ts`, `src/styles/library.css` | `library` counts not present; sections Smart (built-ins + stored smart), Series, Collections; footer CTAs; collapse persisted. |
| Banner & context | `renderCollectionBanner()` in `library-view.ts`; `renderActiveFilterChips()` in `library-filters.ts` | Rule chips, pin/edit/snapshot/clear, series Save/Pin/Snapshot, auto-update offer. |
| Filtering state | `S.epicFilter`, `S.activeCollectionId`, `S.query`, `S.libFilters`, `S.libGroupBy`, `S.pinnedCollections`, `S.isFilterPanelOpen`, `S.isSortDropdownOpen` / `isStoreDropdownOpen` / `isCoverSizeOpen` / `isColDropdownOpen` | One open-menu flag per control. |
| Filters panel | `src/features/library/library-filters.ts` | Slide-over facets, active chips, Save filters; `syncLibFilterHeaderBtn` targets the header Filters button. |
| Grouping | `src/features/library/library-groups.ts` | `buildLibraryGroups`, `effectiveLibGroupBy`; builds a section even for one group. |
| View options | `src/features/library/library-options.ts` | Cover size and list density menus. |
| Rail data | `collectionRailData()` in `collections-rail.ts` | Memoised per revision; series preview and rail section collapse flags are not modelled yet. |
| Tests | `library-head.test.ts`, `store-filter.test.ts`, `library-filters.test.ts`, `collections-rail.test.ts`, `focus-engine.test.ts`, `couch-home/pages`, `gamepad` fixtures | Several fixtures build `.lib-filters`, `.lib-col-tab`, `.lib-collection-banner`, `lib-header-filter-btn`. |

---

## 3. Research findings

### 3.1 Steam — collections live in the library sidebar

Steam's 2019 library update puts manual collections, dynamic collections and custom
shelves next to the grid. A 2026 critique of Steam's store pages names the problem
we have in miniature: several classification systems (categories, genres, themes,
tags) visible at once force the user to learn the difference before clicking
anything; the fix is to make the primary layer dominant and fold the rest behind
one "more" entry. Redesign studies of the Steam library report the same: users
rarely organize games until collections are reduced to their core job and the
sidebar navigation is separated from the content area.

**Takeaway:** one left navigation for views/collections, a flat toolbar for
filtering and display; do not introduce another taxonomy row.

### 3.2 GOG Galaxy 2.0 — few predefined filters + bookmarks

GOG Galaxy's sidebar starts with a few predefined game filters (Recent, All games,
Installed…), offers one Filter button above the grid, and lets any filtered view be
bookmarked as a sidebar entry (reorderable, auto-updating).

**Takeaway:** predefined quick views at the top of the sidebar; saved/rule views as
sidebar entries; one filter entry point.

### 3.3 Xbox PC app (2025) — clear buckets, fewer clicks

The aggregated library is split into three obvious buckets (All games, Installed,
available to install), with cleaner filters and fewer clicks to start a game.

**Takeaway:** quick state buckets (All / Installed / Favorites) should be the first
thing in the navigation, with counts.

### 3.4 Playnite — power with progressive disclosure

Playnite's desktop mode has a sidebar, a top panel (filter presets, sorting,
grouping), an Explorer panel and a Filter panel — every panel can be hidden with a
shortcut and filter presets are saved named views. It is the reference for depth,
and also a warning: showing every facet by default is what makes a library feel
like a control panel.

**Takeaway:** keep the advanced filter slide-over and grouping, but hide them behind
clearly labelled controls; never show all facets in the resting layout.

### 3.5 Heroic Launcher — labelled controls in the library bar

Heroic's Library header combines a search field with fuzzy suggestions, a Categories
dropdown and a Filters dropdown with active-count badges, and a compact action
segmented control; a first-run tour points at each. Its redesign case notes also
describe moving the sort toggle out of settings into the library sidebar because
testers could not find it.

**Takeaway:** sort, store, group and filter controls belong visibly in the library
bar, each with a label and an active count where relevant.

### 3.6 OpenBox 3.0 — games above the fold

Its 3.0 library header is a single ~94 px row; Artwork/Layout live in a Display
popover; the Tools menu holds the long tail; "More filters" is collapsed; the
sidebar is ordered Search → View → … with empty/secondary sections collapsed; the
right details pane auto-collapses until needed.

**Takeaway:** label the one toolbar, put display options in a popover, collapse
secondary sidebar groups by default, keep the first cover near the top.

### 3.7 Progressive disclosure (GitLab Pajamas, Microsoft Win32 UX, Invoca)

- Primary, frequent controls stay directly on the page; secondary or minority-use
  controls move behind a labelled trigger, an accordion, or another surface.
- Do not hide controls that most users need in most sessions — that converts a
  discoverability problem into a "feature is missing" impression.
- Persist expand/collapse state; keep the trigger in a stable location; prefer
  labelled triggers over bare chevrons.

**Takeaway:** keep Store/Sort/Group/Filters/Search visible (frequent); move random,
hidden games, refresh and density into `⋯`/View popovers (occasional); persist rail
section state.

---

## 4. Target design — "Calm Library"

### 4.1 Principles

1. **One place per concept.** Views and collections live in the rail; filtering and
   display live in the toolbar; the active lens is stated once in a slim context
   strip.
2. **Covers first.** No large banner, no horizontal tab strip, no duplicate
   selection. The grid starts 44–48 px (+ optional 40–64 px context) below the page
   header.
3. **Label the controls.** Store, Sort, Group, Filters and View carry text labels on
   wide windows; occasional actions live in `⋯` with text menu items.
4. **Fold, do not delete.** Built-in progress lenses and 20+ series stay available:
   sections collapse, series shows a top-five preview with `Show all`, the overview
   gallery lists everything, search covers everything.
5. **Same visual language.** Existing tokens, hairlines, 2 px accent active rule,
   no gradient/glow, tabular-nums counts, `icon()` SVGs.

### 4.2 Layout (wide window, rail expanded)

```
+-------+--------------------------------------------------------------------------------------+
| app   | <-  Library   6 of 1,334 games                                    [+ ▾]              |  page header 56 px
| side  |--------------------------------------------------------------------------------------|
| bar   | [Search library…            /]     [All Stores ▾][Sort ▾][Group ▾][Filters 2][View ▾][⋯] |  toolbar 44 px (sticky)
|       |--------------------------------------------------------------------------------------|
|       | [▣] The Walking Dead…  Smart · 6 games · 0 installed  [Series: …]  [Pin][Edit][⋯][×] |  context strip (only when active)
|       | +--------+  +--------+  +--------+  +--------+  +--------+  +--------+                |
|       | | cover  |  | cover  |  | cover  |  | cover  |  | cover  |  | cover  |                |  grid
|       | +--------+  +--------+  +--------+  +--------+  +--------+  +--------+                |
+-------+--------------------------------------------------------------------------------------+

Library rail (inside #view, left of the content column, 232 px)
+---------------------------------+
| [Q Search collections…]     ▦ ⏴ |  (no title heading)
| LIBRARY                         |
|   All games              1,334  |
|   Installed                 42  |
|   Favorites                 17  |
| COLLECTIONS                  +  |
|   📌 The Walking Dead…       6  |
|   📌 Mafia                   5  |
|      Life is Strange        7  |
|      Story                 87  |
| PROGRESS                    ⌄   |
|   Not played             1,227  |
|   Almost finished           3   |
|   Completed                22   |
|   Forgotten                40   |
| SERIES (23)                 ⌄   |
|   Zup!                     15   |
|   Grand Theft Auto         11   |
|   Resident Evil            11   |
|   Call of Duty              9   |
|   Assassin's Creed          8   |
|   Show all 23 series            |
+---------------------------------+
```

Collapsed rail on a wide window (or narrow drawer):

```
+-------+--------------------------------------------------------------------------------------+
|       | [▤ Collections] [All|Installed|Favorites] [Search library… /]  [Stores▾][Sort▾][Group▾][Filters][View▾][⋯] |
```

### 4.3 Collections rail

- **Width & behaviour:** 232 px sticky column inside the library on windows ≥ 1110 px;
  collapse button in the rail header; collapsed state persists
  (`efxlve-col-rail-collapsed`). Below 1110 px the same markup is the off-canvas
  drawer opened from the toolbar `Collections` button.
- **Header row:** search field (icon, placeholder "Search collections…", clear on
  Esc/value; filtering auto-expands every section and shows matches) plus two icon
  buttons: **Manage collections** (existing overview gallery) and **Collapse** (or
  close drawer). No uppercase `COLLECTIONS` title above the sections.
- **Section 1 — `LIBRARY`** (always first, collapsible, default open):
  - `All games` (total unique count; clears collection + advanced filters? All means
    no collection, keeps filters? Existing `quick-tab all` clears collection and sets
    `epicFilter = "all"`; advanced filters remain removable chips — keep that
    semantics).
  - `Installed` (installed unique count).
  - `Favorites` (favorites count).
  - These rows reuse `select-col-filter` / `quick-tab` semantics but behave as radio
    rows (clicking the already active quick view is a no-op, not a toggle-off).
  - On wide screens this list replaces the `All / Installed / Favorites` tabs. When
    the rail is hidden (collapsed or narrow), the toolbar shows the compact
    segmented control `All | Installed | Favorites` so quick filters stay one click
    away.
- **Section 2 — `COLLECTIONS`** (user collections only; collapsible, default open;
  header carries a `+` button opening a two-item menu: **New collection**,
  **New smart collection**):
  - Pinned collections first (max 3, pin glyph shown), then remaining user
    collections in stored order. Both manual and user smart collections live here;
    smart ones fall back to a `sparkles` marker when no custom icon is set (rule text
    in tooltip, `Smart` label in banner/overview).
  - Row anatomy unchanged: marker/icon, name (ellipsis), count, hover/focus actions
    pin + edit. Active row keeps the 2 px accent rule.
  - Empty state: a single muted row linking to "New collection".
- **Section 3 — `PROGRESS`** (built-in smart filters; collapsible, default open;
  zero-count rows hidden as today): Not played, Almost finished, Completed,
  Forgotten (+ Playing / On hold when non-zero). Visually quieter than user
  collections (smaller glyphs, muted icons) because they are computed views.
- **Section 4 — `SERIES`** (collapsible, default **preview**):
  - Header shows the series count.
  - Preview shows the top five series by game count plus a `Show all N series` row;
    expanding shows every series inline (state kept for the session or persisted in
    `efxlve-col-rail-sections`). If the active lens is a series outside the top five,
    it is always rendered in the preview (first or last, clearly active).
  - The existing IGDB coverage/sync footer stays at the bottom of this section (hint
    / offline note / coverage + Update / progress + Stop).
  - Row actions stay: Save (+), Pin.
- **Pinning:** the horizontal pinned tabs are removed. Pinning keeps its storage
  (`efxlve-pinned-collections`, max 3), moves the row to the top of `COLLECTIONS`,
  and toggles the pin glyph; copy changes from "Pin to library tabs" to
  "Pin to top" (TR "Üste sabitle"). Series Save/Pin still pins the saved smart
  collection.
- **Footer:** removed; the `+` in the `COLLECTIONS` header replaces both bottom
  buttons.
- **Collapsed sections state:** `S.colRailSections: Set<string>` persisted under a
  new `localStorage` key; defaults: `library`, `collections`, `progress` open,
  `series` in preview mode.

### 4.4 Toolbar (replaces the filter strip)

A single sticky 44 px row inside the content column (auto-hide on scroll down,
existing `library-head.ts` logic re-pointed from `.lib-head` to the new toolbar).
Left group:

- **`Collections` toggle** (icon + label) — visible only when the rail is not
  visible (collapsed on wide, or narrow drawer mode).
- **Quick views segmented** `All | Installed | Favorites` — visible only when the
  rail is not visible (same condition).
- **Library search** (`#lib-search-input`): icon, input, clear `×`, `/` key hint.
  Bound to `S.query` with a 120 ms debounce; drives the existing `parseQuery`
  (`dev:`, `genre:`/`tag:`, `is:installed|notinstalled|fav|update|<store>`, plain
  terms). `/` focuses, `Esc` clears then blurs, `Ctrl+K` still opens the global
  palette. Placeholder reflects the scope: "Search 1,334 games".

Right group (all labelled dropdown buttons on wide screens; icon-only with tooltips
under 1280 px):

- `All Stores ▾` (existing store menu, single-select behaviour unchanged).
- `Sort: Title (A-Z) ▾` (existing sort options).
- `Group: None ▾` (existing group options) — **separate** from Sort, so the trigger
  label is never a concatenation like `Title (A-Z) · Install status`.
- `Filters` with active-count badge (existing slide-over panel; moved from the page
  header into the toolbar so every narrowing control sits together).
- `View ▾` popover: Grid | List segmented + cover-size presets (or list density)
  with live application to the mounted grid, replacing the seg + chevron button.
- `⋯` overflow menu: Random game, Hidden games, Refresh library (shows spinner and
  sync note when a refresh is running).

Only one toolbar menu is open at a time: replace the four booleans
(`isSortDropdownOpen`, `isStoreDropdownOpen`, `isCoverSizeOpen`, `isColDropdownOpen`)
with one `S.libOpenMenu: "store" | "sort" | "group" | "view" | "more" | "rail-new" | null`
state.

Removed from the toolbar: the tab strip (`All/Installed/Favorites/Collections` +
pinned collections), the Sort label concatenation, and the three bare icon buttons
(shuffle, hide, refresh) which move into `⋯`.

### 4.5 Context strip (replaces banner + chips)

A flat strip (no card, no shadow, bottom hairline) between the toolbar and the grid.
Hidden when nothing is active. Two content modes can combine:

- **Active lens** (collection, user smart, virtual series, or built-in progress
  filter): marker + title (ellipsis) + kind chip (`Smart`, `Series`, `Progress`,
  `Collection`) + meta (`6 games · 0 installed`) + rule chips for saved smart
  collections (single line, ellipsis). Right side:
  - manual/user-smart collection: `Pin` toggle (icon + label if space), `Edit`,
    `⋯` (Snapshot for smart, Auto-update when the collection mirrors a detected
    series, Unpin), `×` clear view.
  - virtual series: `Save`, `Pin`, `⋯` (Snapshot), `×`.
  - built-in progress: `⋯` (Snapshot), `×`.
- **Active advanced filters** (and/or search? search stays visible in the input, no
  chip): the existing removable chips inline, followed by `Clear filters` and
  `Save filters`. When both a lens and filters are active, chips follow a vertical
  divider in the same strip (wrap to a second line if needed, max two lines).

`×` clears the active collection/series/progress lens (same as the old `Clear`);
filter chips clear individual facets; `Clear filters` clears all facets. The
`Save as collection` actions in the filter panel stay.

### 4.6 Page header

- `Library` title unchanged. Count becomes context-aware:
  - unfiltered: `1,334 games`
  - any lens/query/filters active: `6 of 1,334 games` (visible of total).
- **Add** and **Import folder** collapse into one `+` button with a small menu
  ("Add custom game", "Import a folder of games"); keyboard and gamepad users get
  the same two items.
- **Filters** moves from the header to the toolbar (header button hidden; existing
  `lib-header-filter-btn` hooks and couch/gamepad selectors updated).
- **Header Search pill is hidden in Library**; the toolbar search replaces it.
  Other pages keep the global palette pill; `Ctrl+K` keeps opening the palette
  everywhere.
- Back arrow keeps existing behaviour.

### 4.7 Grouping

- Default remains `No grouping`. Grouping stays explicit in the toolbar with its own
  label; the active grouping shows in the trigger (`Group: Install status`).
- **Single-group suppression:** when grouping is active and yields exactly one
  non-empty group, render the plain grid without a shelf header (fixes the
  `Not installed 6` header over six not-installed games).
- Multi-group shelves use a lighter 30–32 px header (chevron + label + count,
  tabular-nums) than today; collapse state is unchanged.
- Existing `Group by: Genre` auto-shelf behaviour stays.

### 4.8 Empty states, narrow windows, Full Screen

- Empty states keep their current copy; primary action buttons sit in the same
  column as the grid (banner is gone, so no orphaned banner above an empty state).
- Narrow (< 1110 px): rail becomes the drawer; the toolbar shows `Collections` +
  quick views; context strip wraps; toolbar controls reduce to icon + tooltip under
  1280 px; menus anchor right.
- Full Screen / gamepad: the couch-shell Collections entry keeps opening the library
  with the rail focused; quick views and collection rows use the existing focus
  engine (`data-act` routes); `focus-engine.test.ts` fixtures and couch header
  selectors are updated for the new toolbar markup. The rule builder, editor modal
  and overview gallery stay in `#collection-root`.

### 4.9 What stays exactly as it is

- State and semantics of `S.epicFilter`, `S.activeCollectionId`, `S.query`,
  `S.libFilters`, `S.libGroupBy`, `S.epicViewMode`, `S.coverSize`.
- Collections storage, smart rules, snapshots, series rules, auto-update, IGDB sync
  job and footer.
- Filters slide-over facets, Save filters, rule builder.
- Overview gallery (`open-col-gallery`) from the rail header and Settings.
- Grid/list rendering, progressive chunks, cover warming, `patchLibraryGridInPlace`,
  alphabet rail, pagination option, hidden games, context menu, drawer.
- Visual tokens and theme system.

---

## 5. Implementation map

| Step | Files | Notes |
|---|---|---|
| Rail structure, counts, preview & collapsible sections | `src/features/collections/collections-rail.ts`, `src/styles/library.css`, `src/core/constants.ts`, `src/core/state.ts` | Add library counts to `collectionRailData()`; replace `smart` / `smartStored` / `manual` split with `library` + `collections` (pinned first) + `progress` + `series` (preview flag); section toggle handler; `+` menu. |
| Remove tab strip & pinned tabs | `src/features/library/library-view.ts`, `src/features/events/handlers/collection-handlers.ts`, `src/features/collections/series-actions.ts`, `smart-actions.ts`, `src/features/library/library-head.ts`, `src/main.ts` | Delete `libraryFilterTabsHtml`, `pinnedCollectionTab`, `collectionsTabLabel`, `syncPinnedCollectionTabs` strip logic and `initCollectionTabs` pinned/dropdown branches; `pinCollection`/pin handlers refresh the rail instead of tabs; copy keys for pin wording. |
| Toolbar, search, menus, view popover | new `src/features/library/library-toolbar.ts` (split out of the ~2,200-line `library-view.ts`), `library-options.ts`, `library-view.ts`, `src/core/state.ts` | `S.libOpenMenu` replaces four booleans; search input binding; `View` popover; `⋯` menu. |
| Context strip | new `src/features/library/library-context.ts` (banner markup + action menu), `library-filters.ts` chips helper, `library-view.ts` | Replaces `renderCollectionBanner` and the separate `lib-active-filters` block; keeps all actions (`toggle-pinned-collection`, `edit-collection`, `series-save/pin/snapshot`, `series-upgrade`, `snapshot-smart-collection`, `save-filters-as-collection`). |
| Header | `index.html` (`#page-header` Add menu, Filters/search visibility), `src/core/nav.ts`, `library-filters.ts`, `couch-shell.ts` | Count `X of Y games`; `+` menu; move Filters badge sync to toolbar button. |
| Filtering & grouping | `library-filters.ts`, `library-groups.ts`, `click-router.ts`, `input-listeners.ts` | Radio semantics for quick views; single-group suppression; `/` focus, Esc; wheel-strip selectors updated (`.lib-filters` → `.lib-toolbar-scroll` if any). |
| Gamepad / Full Screen | `couch-shell.ts`, `gamepad.ts` (`.lib-filters .lib-filter` selectors), `focus-engine.test.ts`, `couch-*.test.ts` | Update selectors and fixtures; verify Collections menu route. |
| Docs & locales | `docs/DESIGN_SYSTEM.md` (§2 layout, §4 components), `docs/LIBRARY_UI_ROADMAP.md`, `src/locales/*.json` (16 files), `scripts/check-locales.mjs` | New keys for labels, menus, section names, hints; extend the design system contract before shipping the new toolbar/context patterns. |
| Tests | new `library-toolbar.test.ts`, `library-context.test.ts`, extended `collections-rail.test.ts`, `library-head.test.ts`, `library-filters.test.ts`, `store-filter.test.ts`, `focus-engine.test.ts` | Render tests for rail preview/collapse/counts, toolbar menu state, context strip actions, query binding, group suppression. |

No Rust, IPC, storage or `docs/IPC_INDEX.md` changes.

---

## 6. Phased plan

Each phase is a shippable commit with `npm.cmd run build`, `npm.cmd test` and
`npm.cmd run locales` green.

### Phase 1 — Navigation consolidation

Scope: restructure the rail (Library / Collections / Progress / Series preview,
collapsible sections, search header, `+` menu, remove footer CTAs), remove the
horizontal tab strip and pinned tabs, add the conditional quick-view segmented
control + `Collections` toggle, pin-in-rail behaviour and copy, update couch/gamepad
and tests. Toolbar/banner remain in their old form until Phase 2 (the strip row is
temporarily reduced to the tools row).

Done when: the same collection has one primary entry (rail), pinned collections sit
at the top of `COLLECTIONS`, rail sections collapse and persist, a typical library
rail fits without scrolling (preview + open Progress), no `.lib-filters` tab strip
remains, and full tests/build pass.

### Phase 2 — Toolbar, search & context strip

Scope: new sticky toolbar (Collections toggle + quick views when rail hidden,
library search, Store/Sort/Group/Filters/View/`⋯`), single `S.libOpenMenu`, header
`X of Y games` + `+` menu, hide header search/filters in Library, replace banner +
chips with the context strip, single-group suppression and lighter shelf headers,
responsive icon-only labels, `View` popover. Delete old banner/chips markup.

Done when: chrome above the grid is at most toolbar 44 px + context strip (only when
active); covers start ~120–130 px below the page header workspace; `/` focuses and
Esc clears search; every previous control is reachable from toolbar, context strip,
`⋯`, or View; `library-head` auto-hide works on the new toolbar.

### Phase 3 — Polish & verification

Scope: empty states, narrow drawer flow end to end (`Collections` → drawer →
select closes), Full Screen/gamepad focus order, accessible labels/roles for
sections/menus/toggles, copy pass (pin wording, section names, search placeholder),
`docs/DESIGN_SYSTEM.md` update, `docs/LIBRARY_UI_ROADMAP.md` refreshed to shipped
behaviour, locale parity across 16 files, manual visual pass at 1920 / 1440 / 1280 /
1100 / 900 px with main sidebar expanded and collapsed. Changelog entry stays for the
release step.

---

## 7. Risks & open questions

1. **Muscle memory.** Removing the tab strip and pinned tabs changes where players
   click. Mitigation: Library views are the first rail rows with counts; quick views
   appear in the toolbar whenever the rail is hidden; pinning shortens to one click
   in the rail; no feature is removed. This is the main direction decision.
2. **Rail width on smaller windows.** 1366 px with the expanded main sidebar leaves
   ~826 px for the grid with the rail open (4 columns) vs 6 columns collapsed. The
   toolbar toggle and persisted collapse address it; optionally auto-collapse the
   rail below 1280 px on first run. Decision: default open unless feedback says
   otherwise.
3. **Series completeness.** Preview shows top five; `Show all`, rail search and the
   overview gallery keep every series reachable. Active out-of-preview series stays
   visible.
4. **Progress vs Smart naming.** Built-in automatic lenses are proposed as
   `PROGRESS` (TR "İlerleme") so "Smart" only describes user rule collections.
   Alternative: keep `SMART` for built-ins and label user ones "My smart lists".
5. **Search replacement.** The header `Search Ctrl K` pill disappears in Library in
   favour of the scoped library search; `Ctrl+K` still opens the global palette from
   anywhere. Confirm keyboard users keep both (`/` scoped, `Ctrl+K` global).
6. **Large refactor surface.** `library-view.ts` is ~2,200 lines and touches the
   hot grid path; the plan splits toolbar and context into new modules and keeps
   `libraryDataRev` / `patchLibraryGridInPlace` / `collectionRailSignature`
   contracts. All state/action names stay compatible where possible.
7. **Tests & fixtures.** Several tests build `.lib-filters`, `.lib-col-tab`,
   `lib-header-filter-btn` or the banner markup; each phase updates the affected
   fixtures and adds render tests for the new pieces.

---

## 8. References

- Steam Library update (collections, dynamic collections, shelves):
  <https://store.steampowered.com/libraryupdate>
- Steam interface critique (multiple simultaneous taxonomies, gulf of execution):
  <https://ixd.prattsi.org/2026/09/design-critique-steam-game-shop-interface>
- Steam Library redesign case study (left nav vs central nav, simplified collections):
  <https://contra.com/p/BeMkAQ37-steam-library-redesign>
- GOG Galaxy 2.0 bookmarks and sidebar filters:
  <https://www.gog.com/en/news/6_cool_things_you_can_do_in_gog_galaxy_20_that_you_might_have_missed>
- Xbox PC app aggregated library (All games / Installed / available):
  <https://news.xbox.com/en-us/2025/09/15/access-gaming-library-xbox-on-windows-pc-and-handheld/>
- Playnite desktop layout (sidebar, top panel, explorer and filter panels):
  <https://api.playnite.link/docs/manual/gettingStarted/playniteDesktopMode.html>
- Heroic library redesign PR (labelled search/filters/sort in the library bar):
  <https://github.com/Heroic-Games-Launcher/HeroicGamesLauncher/pull/5489>
- Hero Launcher case study (sort control moved to the library sidebar):
  <https://www.kebinrobin.com/herolauncher>
- OpenBox 3.0 library workspace (single sticky header, collapsed secondary sections,
  games above the fold): <https://openboxgl.github.io/guides/library/>
- Progressive disclosure — GitLab Pajamas:
  <https://design.gitlab.com/patterns/progressive-disclosure>
- Progressive disclosure controls — Microsoft Win32 UX guide:
  <https://learn.microsoft.com/en-us/windows/win32/uxguide/ctrl-progressive-disclosure-controls>
