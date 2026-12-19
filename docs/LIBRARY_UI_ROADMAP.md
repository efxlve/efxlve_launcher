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
  IGDB sync keep their formats. Local UI preferences add two browser storage
  keys (rail collapsed sections, plus the existing rail collapsed flag).
- No redesign of the game page, drawer, stores or visual theme/token system.
- No new discovery features. Power features (group-by, pagination option, list
  view, alphabet rail, hidden games, cover art options) are kept.

---

## 2. Current layout

### 2.1 Structure (wide window, rail expanded)

```
+-------+--------------------------------------------------------------------------------------+
| app   | <-  Library   6 of 1,334 games                                    [+ ▾]              |  page header 56 px
| side  |--------------------------------------------------------------------------------------|
| bar   | [Search library…            /]     [All Stores ▾][Sort ▾][Group ▾][Filters 2][View ▾][⋯] |  toolbar 44 px (sticky)
|       |--------------------------------------------------------------------------------------|
|       | [▣] The Walking Dead…  Smart · 6 games · 0 installed  [rule]  [Pin][Edit][⋯][×]     |  context strip (only when active)
|       | +--------+  +--------+  +--------+  +--------+  +--------+  +--------+                |
|       | | cover  |  | cover  |  | cover  |  | cover  |  | cover  |  | cover  |                |  grid
|       | +--------+  +--------+  +--------+  +--------+  +--------+  +--------+                |
+-------+--------------------------------------------------------------------------------------+

Collections rail (inside .lib-body, 232 px sticky column)
+---------------------------------+
| [Q Search collections…]     ▦ ⏴ |
| LIBRARY                         |
|   All games              1,334  |
|   Installed                 42  |
|   Favorites                 17  |
| COLLECTIONS                  +  |
|   📌 The Walking Dead…       6  |
|   📌 Mafia                   5  |
|      Life is Strange        7  |
| PROGRESS                        |
|   Not played             1,227  |
|   Almost finished           3   |
|   Completed                22   |
|   Forgotten                40   |
| SERIES (23)                     |
|   Zup!                     15   |
|   Grand Theft Auto         11   |
|   Resident Evil            11   |
|   Call of Duty              9   |
|   Assassin's Creed          8   |
|   Show all 23 series            |
|   IGDB data: … / … games        |
+---------------------------------+
```

When the rail is hidden (collapsed on wide, narrow drawer, or no rail) the
toolbar shows the `Collections` toggle and the segmented quick views
`All | Installed | Favorites` on its left, before the library search.

### 2.2 Collections rail (`src/features/collections/collections-rail.ts`)

- **Width & behaviour:** 232 px sticky column inside `.lib-body` on windows wider
  than 1100 px; collapse state persists in `efxlve-col-rail-collapsed`. Below
  1100 px the same markup is the off-canvas drawer opened from the toolbar
  `Collections` control (`open-col-rail`) and closed by backdrop, Escape, the
  header collapse button or picking a row. The rail is wrapped in
  `.col-rail-host { display: contents; }` so `refreshCollectionRailInPlace()` can
  rebuild it without touching the grid.
- **Header row:** search field (`#col-rail-search`), **Manage collections**
  (`open-col-gallery`, opens the overview gallery) and **Collapse** (`close-col-rail`).
  Typing filters rows in place via `filterCollectionRailRows()`; the query
  survives repaints in `S.colRailQuery`. While searching, collapsed sections
  reveal matching rows and sections without matches hide their rows.
- **`LIBRARY` section** (collapsible, default open): `All games`, `Installed`,
  `Favorites` with live counts from `collectionRailData().library`. Rows are radio
  controls: `All`/`Installed` use `lib-quick-view`; `Favorites` too; re-picking the
  active view only dismisses an open drawer. `Active` state is mirrored in place by
  `syncCollectionRailActive()`.
- **`COLLECTIONS` section** (collapsible, default open): user collections only,
  manual and user smart together. Pinned collections come first (max 3, in pin
  order), then the remaining stored order. Rows show marker/icon, name, count and
  reveal pin + edit actions on hover/focus/active; saved smart collections carry
  rule text in the tooltip and a `sparkles` marker when no custom icon is set.
  The header carries a native `<details>` `+` menu with **New collection** and
  **New smart collection**; the old footer buttons are gone. An empty collections
  list shows one muted "New collection" row.
- **`PROGRESS` section** (collapsible, default open): built-in smart filters;
  zero-count rows stay hidden. Rows are styled quieter than user collections
  (smaller glyphs, muted text) because they are computed views.
- **`SERIES` section** (collapsible, default preview): header shows the total
  series count. The preview lists the top five series by size plus **Show all N
  series**; expanding swaps it for **Show fewer series** inline (`S.colRailSeriesExpanded`,
  session-scoped). If the active lens is a series outside the top five, it is moved
  into the preview so it stays visible. The IGDB coverage/sync footer stays at the
  bottom of the section (IGDB hint, offline note, coverage + Update series data, or
  progress + Stop). Rows keep Save (`series-save`) and Pin (`series-pin`) actions.
- **Pinning:** pinned collections no longer create horizontal tabs. Pin toggles
  move the row to the top of `COLLECTIONS`, keep storage in
  `efxlve-pinned-collections` (max 3) and use the "Pin to top" wording. Series
  Save/Pin still creates/pins a smart series collection.
- **Collapsed sections:** `S.colRailCollapsedSections` persists under
  `efxlve-col-rail-sections`; toggling is handled in place by
  `toggleRailSection(key)`.
- **Data:** `collectionRailData()` is memoised per library revision, collections
  signature, pins and hidden count, and returns `library`, `collections`,
  `progress`, `series`, `totalGames` and `coverage`.
  `collectionRailSignature()` fingerprints the displayed rail; a changed
  fingerprint makes `patchLibraryGridInPlace()` fall back to a full page rebuild.
  Pin toggles and reorders refresh only the rail host via
  `refreshCollectionRailInPlace()`.

### 2.3 Toolbar (`src/features/library/library-toolbar.ts`)

A single sticky row (`.lib-head.lib-toolbar`) inside `.lib-content`, 44 px tall,
auto-hiding on downward scroll through `library-head.ts` (state classes live on
`#view`).

- **Left:** `Collections` toggle and the `All | Installed | Favorites` segmented
  control, shown only while the rail is not visible; then the library search
  (`#lib-search-input`) with search icon, clear button and `/` hint, bound to
  `S.query` with a 120 ms debounce (`queueLibrarySearch`). `/` focuses the field
  when not typing; `Esc` clears it, then blurs; `Ctrl+K` still opens the global
  palette. Placeholder follows `lib.searchLibraryCount` ("Search N games").
- **Right:** `All Stores` trigger (existing multi-select store menu, stays open
  across toggles), `Sort` trigger, separate `Group` trigger (so sort labels are
  never concatenated with the grouping mode), `Filters` button with active-count
  badge (opens the existing slide-over panel), `View` popover and `⋯` overflow.
  - The **View** popover holds the Grid/List segmented control and the density
    list for the active layout (cover-size presets with live per-row counts, or
    list density). Switching view mode or density updates the mounted grid in
    place and keeps the popover open.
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

A flat line inside `#lib-results` above the grid (bottom hairline, no card,
shadow or animation), rendered by `renderLibraryContext()`; empty and omitted
when nothing is narrowed.

- **Active lens:** icon, title (ellipsis), kind chip (`Collection`, `Smart`,
  `Series`, `Progress`), meta (`N games · M installed · playtime`) and rule chips
  for saved smart collections. Built-in progress lenses read `Progress`; stored
  smart collections read `Smart`.
  - Manual / user smart collection: Pin to top toggle (`toggle-pinned-collection`),
    Edit (`edit-collection`), and an overflow `<details>` holding Snapshot for smart
    collections and Auto-update for a manual collection mirroring a detected series.
  - Virtual series: Save as collection (`series-save`), Create & pin (`series-pin`)
    and Snapshot (`series-snapshot`) in the overflow.
  - Built-in progress: Snapshot (`snapshot-smart-collection`) in the overflow.
  - `×` clears the active collection/series/progress lens (`select-col-filter` to All).
- **Active advanced filters:** removable chips (`renderActiveFilterChips()`),
  inline **Clear filters** and **Save filters** actions. When a lens is also
  active, a vertical divider separates the two groups and the row wraps if needed.
- **Live updates:** `renderEpicItems()` returns the strip before the grid, so
  in-place result rebuilds refresh it automatically; on data-arrival card patches
  `syncLibraryContextInPlace()` replaces or removes `#lib-context` without
  rebuilding the covers.

### 2.5 Page header (`index.html`, `src/core/nav.ts`)

- `Library` title unchanged. Count comes from `libraryHeadingLabel()` in
  `src/core/selectors.ts`: `N games` when nothing narrows the grid, `X of Y games`
  while a collection/progress/series lens, quick view, query or advanced filter is
  active.
- **Add** and **Import folder** collapse into one `+` button (`#lib-header-add-btn`,
  `data-act="toggle-lib-menu" data-menu="add"`) with a menu (`#lib-add-menu`)
  holding **Add custom game** and **Import a folder of games**.
- The old header **Filters** button is gone; the toolbar Filters button owns the
  panel and its badge. The header global search pill (`.page-search`) is hidden in
  Library; the toolbar search replaces it, while `Ctrl+K` keeps opening the palette
  everywhere.

### 2.6 Grouping (`src/features/library/library-groups.ts`)

- Default is still `No grouping`; `Group by: Genre` still auto-shelves with the
  Genre sort.
- `libraryGroupsFor(visible)` wraps `buildLibraryGroups` and returns `[]` for zero
  or one resulting group. A single group renders as the plain grid with no shelf
  header; two or more groups render `.lib-groups` shelves. Rendering, patching,
  scroll appends and store-filter refreshes all use the same decision.
- Multi-group shelves use a lighter 30 px header (chevron, label, tabular count,
  rule); collapse state still persists in `efxlve-lib-collapsed-groups`.

### 2.7 Empty states, narrow windows, Full Screen

- Empty states keep their copy and primary actions inside the content column
  below the context strip (when a lens/filter is active).
- Narrow (< 1100 px): rail becomes the drawer; toolbar shows `Collections` and
  quick views; menus anchor right; context strip wraps; toolbar labels are
  icon-only under 1280 px.
- Full Screen / gamepad: the library toolbar keeps `.lib-head` so the focus engine
  treats it as the `toolbar` region; LB/RB cycles the visible quick views and rail
  rows; the couch sub-bar shows the header `+` button in Library. The rule builder,
  editor modal and overview gallery stay in `#collection-root`.

### 2.8 What stays unchanged

- State and semantics of `S.epicFilter`, `S.activeCollectionId`, `S.query`,
  `S.libFilters`, `S.libGroupBy`, `S.epicViewMode`, `S.coverSize`.
- Collections storage, smart rules, snapshots, series rules, auto-update, IGDB
  sync job and coverage footer.
- Filters slide-over facets, Save filters, rule builder.
- Overview gallery (`open-col-gallery`) from the rail header and Settings.
- Grid/list rendering, progressive chunks, cover warming, `patchLibraryGridInPlace`,
  alphabet rail, pagination option, hidden games, context menu, drawer.
- Visual tokens and the theme system; pinned-header theme selectors still target
  `#view.lib-head-pinned .lib-head`.

---

## 3. Implementation map

| Area | Files | Notes |
|---|---|---|
| Rail structure, counts, preview & collapsible sections | `src/features/collections/collections-rail.ts`, `src/styles/library.css`, `src/core/constants.ts`, `src/core/state.ts` | `COLLECTIONS` + `PROGRESS` split, pinned-first ordering, `+` details menu, collapsible `LIBRARY`/`COLLECTIONS`/`PROGRESS`/`SERIES`, series preview + show all, `refreshCollectionRailInPlace()`. |
| Toolbar, search, menus, view popover | `src/features/library/library-toolbar.ts`, `src/features/library/library-options.ts`, `src/features/library/store-filter.ts`, `src/features/events/click-router.ts`, `src/features/events/input-listeners.ts` | Single `S.libOpenMenu` state, debounced library search (`/` focus, Esc clear), View popover with mode + density, overflow `⋯` menu, store menu integration. |
| Context strip | `src/features/library/library-context.ts`, `src/features/library/library-filters.ts`, `src/features/library/library-view.ts` | Holds the active lens and filter chips; keeps pin/edit/snapshot/auto-update/series actions and Save filters; `syncLibraryContextInPlace()` for data patches. |
| Header | `index.html`, `src/core/nav.ts`, `src/core/selectors.ts` | Context-aware count (`X of Y games`), single `+` menu, header Filters/global search hidden in Library. |
| Grouping | `src/features/library/library-groups.ts`, `src/features/library/library-view.ts` | `libraryGroupsFor()` single-group suppression; lighter shelf headers; shared decision across render/patch/append/store-filter paths. |
| Sticky behaviour | `src/features/library/library-head.ts`, `src/styles/library.css` | `.lib-head.lib-toolbar` sticky under the page header, hides on downward scroll, returns on upward scroll. |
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
