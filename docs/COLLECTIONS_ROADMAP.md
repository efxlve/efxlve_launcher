# Collections — Library Rail, Series Detection & Smart Rules

Collections show beside the library in a collapsible rail, and game series
("Yakuza: Like a Dragon", "Tomb Raider", …) are detected from IGDB metadata with
a title heuristic fallback. Still open: user-defined rule collections (Phase 3)
and the overview/editor polish (Phase 4). This document records the research,
the shipped behaviour and the remaining phases.

---

## 1. Goals & non-goals

**Goals**

- Collections are visible next to the library at all times; picking one filters the
  grid in place, with no overlay in the daily path.
- The launcher derives **Series** from owned games and offers one-click
  save/pin for any series with two or more games.
- Users can define **smart collections** from library metadata; membership updates
  itself. Every smart collection can be **snapshotted** into a manual list.
- Nothing existing breaks: manual collections, Epic/GOG/Steam imports, pinned tabs,
  per-game picker, marker icons, cloud-backup/profile sync, gamepad/Full Screen
  routes and the large-library performance contract.

**Non-goals (v1)**

- Nested collections / collections containing collections (Playnite #2592).
- Shared or server-side collections; storage stays in the local `collections.json`.
- Rewriting the manual collection editor's 3D deck or the per-game picker.
- Fetching metadata for streaming-only storefronts (they stay out of the library).

---

## 2. Current state (code map)

| Area | Where | Notes |
|---|---|---|
| Storage | `src-tauri/src/legendary/collections.rs` | `%USERPROFILE%\.config\legendary\collections.json`; `GameCollection { id, name, app_names, created_at?, emoji? }`; id `slug_<ts%10000>`; imports from EGL, GOG Galaxy tags and Steam collections merge by name. File is in the profile export, cloud profile sync and portable allowlist. |
| IPC | `src-tauri/src/legendary/commands/ops.rs`, `main.rs`, `src/epic-commands.ts`, `src/epic-model.ts` | `epic_get_collections`, `epic_save_collection`, `epic_reorder_collections`, `epic_delete_collection`, `epic_set_game_collections`, `epic_import_egl_collections`. Regenerate `docs/IPC_INDEX.md` with `node scripts/ipc-index.mjs` after signature changes. |
| Identity | `src/core/game-collections.ts` (+ test), `uniqueStoreSummaries()` in `src/core/selectors.ts` | Membership is per game, not per store copy. `uniqueStoreSummaries()` returns one summary per title across stores (installed copy preferred, hidden games out) and is memoised by `libraryDataRev`. |
| Built-in smart | `src/features/library/smart-collections.ts` | Six predicates over `EpicSummary`; zero-match built-ins stay hidden. |
| Pins | `src/core/collection-pins.ts` (+ test) | `MAX_PINNED_COLLECTIONS = 3`, order in `localStorage` key `efxlve-pinned-collections`, dropped on delete/merge. |
| Rail | `src/features/collections/collections-rail.ts` (+ test), `src/styles/library.css` | Lives inside `.lib-body` next to `#lib-results`. Wide windows (≥ 1100 px): sticky, collapsible, persisted in `localStorage` key `efxlve-col-rail-collapsed`. Narrow windows: the same markup is an off-canvas drawer (`.col-rail-open`) opened from the Collections control; backdrop, Escape or picking a row closes it. Rail holds the search box, Smart / Series / Collections sections and the New collection footer. |
| Rail data | `collections-rail.ts` `collectionRailData()` | Memoised by library revision, collections signature, pins and hidden count: built-in smart counts (over `uniqueStoreSummaries()`), series rows from `librarySeriesGroups()`, manual rows with installed counts and pin state, IGDB coverage. `collectionRailSignature()` lets `patchLibraryGridInPlace()` fall back to a full page rebuild only when a displayed rail value changed. |
| Gallery (overview) | `src/features/collections/collections-view.ts` `openCollectionGallery()` → `#collection-root` | Kept as the "Manage collections" overview, opened from the rail header button (`data-act="open-col-gallery"`), not from the library tab. Manual cards keep their cover fan, pin/random/edit actions. |
| Manual editor | `collections-view.ts` `openCollectionModal()` / `openGameCollectionsModal()`; handlers in `src/features/events/handlers/collection-handlers.ts`; `click-router.ts` | 3D poster deck, marker palette, three cover picks, 120-row paged game list, save/delete via Epic IPC; per-game picker from drawer/context menu (`manage-game-collections`). |
| Settings → Collections | `src/features/settings/settings-view.ts` `renderCollections()` | Import cards (EGL, Galaxy, Steam), summary, edit/merge/delete. |
| Library filtering | `src/features/library/library-view.ts` | `libraryFilteredList()` handles manual via `collectionMatch`, built-in smart via `smartCollection(id).test`, virtual series via `series:<slug>` and `seriesHasSummary()`. Banner (`renderCollectionBanner`) shows marker, playtime, kind tag and pin/edit (manual), Save/Pin (series), clear. `select-col-filter` / `quick-tab` update in place and `syncCollectionRailActive()` mirrors the active row. |
| Series (pure) | `src/core/series.ts` (+ test) | Pure helpers: `titleSortKey`, `seriesWordTokens`, `seriesPrefixOfTitle`, `trailingOfSeriesName`, `seriesTitleCase`, `seriesSlug`, virtual id helpers and `groupLibrarySeries(entries, minGames = 2)`. |
| Series (state) | `src/features/library/library-series.ts` | Memoised per `libraryDataRev`: `librarySeriesGroups()`, `seriesGroupByKey()`, `seriesMembership()` (all store keys + canonical titles), `seriesHasSummary()`, `librarySeriesCoverage()` (games IGDB has answered for). |
| Series actions | `src/features/collections/series-actions.ts` | `createCollectionFromSeries()` saves a manual collection from the current members (with duplicate-offer), optional pin; `startSeriesSync()` / `cancelSeriesSync()` drive the manual IGDB job and patch the rail footer. |
| IGDB data | `src-tauri/src/igdb.rs`, `src/igdb.ts`, `src/core/game-ratings.ts`, `src/core/state.ts` | `FULL_GAME_FIELDS` asks for `franchise.name, franchises.name, collections.name`. `IgdbGame`/`IgdbCachedSummary` carry `collections` (direct series) and `franchises` (main + others), deduplicated in Rust. `CACHE_SCHEMA = 7`, `SUMMARY_MIN_SCHEMA = 7`. Frontend stores all names in `S.gameSeries` (collections first, then franchises) and answered keys in `S.igdbEnrichedKeys`; `cachedSeriesOf()`, `hasIgdbData()`, `cachedFranchiseOf()`. |
| IGDB sync | `src/core/game-ratings.ts` | `withIgdbSyncLock` serialises passes. Background `syncUncachedLibraryIgdb()` is capped at 30 external batches (25 ids each) and 20 title lookups per run. Manual `syncLibrarySeriesData(onProgress, isCancelled)` lifts both caps and reports `{phase, done, total}`. Both skip games where `hasIgdbData()` is true and pause while a game page is open. |
| Library sort | `src/features/library/library-sort.ts` | Imports the title/series helpers from `core/series.ts`; `seriesSortKeys()` (Series sort option) is unchanged in behaviour. |

---

## 3. Research findings

### 3.1 Steam — dynamic collections, snapshot, shelves

Steam's library update (2019) ships manual collections and **dynamic collections**:
a collection is created from filters — play state, genre, store tags, features,
players, hardware support — and Steam fills it automatically as the library or
metadata changes. A dynamic collection can be **snapshotted** into a normal manual
collection (all current members stay, nothing is added later). Collections live in
the library alongside the grid, and custom shelves feature a collection on the Home
view.

Lessons: the manual + rule-based pair is the proven model; "Snapshot" is the escape
hatch for hand curation; collections belong beside the grid, not behind a modal.

### 3.2 Playnite — filter presets and series metadata

Playnite keeps **Series** as first-class metadata, separate from Genre, and has
**Filter Presets**: named saved filter configurations that appear in Fullscreen quick
selection. `FilterPresetSettings` supports genre, series, developer, publisher, tags,
completion status, playtime, scores, release year, source, features and platform,
with AND across fields and a switch for AND/OR inside id lists
(`UseAndFilteringStyle`). Dynamic categories (#3983) and nested collections (#2592)
are still open requests.

Lessons: copy the saved-filter vocabulary (it matches our `LibFilters` facets almost
one to one); a series rule needs only a series field.

### 3.3 ROMm — autogenerated virtual collections from IGDB (PR #1562)

ROMm generates a virtual collection table from IGDB metadata fields — collections,
franchises, genres, companies, modes — and lists it on the home screen and collections
sidebar. These are computed, not stored and not editable, so they cannot go stale.

Lessons: series are derived on the fly, not materialised by a background migration;
"editable" is offered only after the user chooses to save one.

### 3.4 Community tools — SteamLibraryOrganizer, heroic-autotag

SteamLibraryOrganizer scans a Steam library and builds collections from genres and
tags, **detects franchises from titles** ("one Resident Evil collection instead of
eighteen games diluting four genres"), folds thin categories, merges into existing
collections instead of replacing them, previews the plan (dry run) and backs up before
writing; it never touches dynamic collections. `heroic-autotag` is an external
prototype that evaluates rule combinations (AND / NOT) and writes Heroic custom
categories; its notes call out the real costs: per-game metadata requests, wrong
title matches, and the need for an on-disk cache.

Lessons: preview before creating, never overwrite a player's list, cache metadata
hard, and prefer store/IGDB ids over title matching wherever possible.

### 3.5 IGDB fields and the Yakuza case

IGDB separates **Collection** ("Series", the direct series members) from **Franchise**
(the broader umbrella, including crossovers). The current game schema marks the
singular `collection` deprecated in favour of `collections` (a list), and has both
`franchise` (main) and `franchises` (others).

For Yakuza, IGDB keeps the series as **"Yakuza: Like a Dragon"** (collection 380,
franchise 1467 in the mirrors checked while writing this) with roughly 30–32
entries: Yakuza 0, Kiwami, Kiwami 2, 3–6, Yakuza: Like a Dragon, Like a Dragon:
Infinite Wealth, Gaiden, Ishin!, Pirate Yakuza in Hawaii, Judgment, Lost Judgment,
remasters and portable spin-offs. Two consequences:

- A title-prefix heuristic splits the family into "yakuza …" and "like a dragon …"
  and misses Judgment / Lost Judgment completely. IGDB is the only reliable source
  here; the heuristic stays as fallback only.
- The IGDB list contains spin-offs and both original and remastered entries. The
  generated collection only contains owned library games; the user can edit or
  snapshot the saved collection to curate it.

---

## 4. Shipped behaviour

### 4.1 Library rail (access)

Wide window:

```
+------------------+---------------------------------------------------------+
| COLLECTIONS  ⚙ ⏴ | Tümü  Yüklü  Favoriler  Koleksiyonlar  ★ Yakuza Series  |
| [search…]        | [banner: series / manual / smart + actions]             |
| SMART            | [active filter chips]                                   |
|  Unplayed  1334  |  +------+  +------+  +------+  +------+                 |
|  Almost       4  |  |cover |  |cover |  |cover |  |cover |                 |
| SERIES           |  +------+  +------+  +------+  +------+                 |
|  Yakuza…      7  |  …                                                      |
|  IGDB data 9/10  |                                                         |
| COLLECTIONS      |                                                         |
|  Online       6  |                                                         |
|  Story       87  |                                                         |
|  + New collection|                                                         |
+------------------+---------------------------------------------------------+
```

- **Opening the rail**: the `Koleksiyonlar` control in the library filter strip
  (`data-act="open-col-rail"`) expands a collapsed rail on wide windows, opens the
  drawer on narrow ones and focuses the active or first row. The Full Screen menu's
  Collections entry (`open-collections`) opens the library and the rail.
- **Picking a row** uses the existing `select-col-filter` path; the grid, banner,
  filter strip and rail active state update in place (`updateLibraryFilterInPlace`).
  On narrow windows the drawer closes after the pick.
- **Collapse / close**: the rail header chevron or the drawer backdrop
  (`data-act="close-col-rail"`); wide state persists in `efxlve-col-rail-collapsed`.
  Leaving the library closes an open drawer.
- **Search**: shown when the rail has more than six rows or a query is active; rows
  filter in place (`filterCollectionRailRows`), the query survives re-renders in
  `S.colRailQuery`. Escape clears the query, then closes the drawer.
- **Manual rows** carry hover/focus actions: pin (existing `toggle-pinned-collection`
  handler, limit 3, updates rail/gallery/banner in place) and edit
  (`edit-collection` → existing modal editor).
- **Manage collections**: the rail header grid button opens the existing gallery
  overlay (`open-col-gallery`) as the overview where collections can be dragged,
  random-picked, edited and created.
- **Grid patch contract**: `patchLibraryGridInPlace()` compares
  `collectionRailSignature()`; when a rail count, series row or coverage moved, the
  page rebuilds instead of patching cards. Filter, store and sort changes do not
  affect the signature.

### 4.2 Series detection (Yakuza and others)

- **Data**: IGDB `collections` (primary series), then `franchise`/`franchises`
  (fallback), stored per candidate key in `S.gameSeries`; answered keys recorded in
  `S.igdbEnrichedKeys` so games IGDB knows without a series are not asked for again.
  Schema 7 rejects old cache entries, and old summaries are ignored on boot so the
  background pass refetches them.
- **Grouping**: `groupLibrarySeries()` walks unique library games and assigns each to
  a series by priority:
  1. the player's custom sort title prefix (`sort-name.ts`), which overrides IGDB;
  2. the first IGDB collection name (or franchise when no collection exists);
  3. the title heuristic (shared prefix / trailing "… of (the) X").
  - IGDB series are registered first. Custom/heuristic members join an IGDB group
    when their prefix tokens appear in the IGDB name ("yakuza" inside "Yakuza: Like a
    Dragon", "the witcher" → "witcher" inside "The Witcher") or when the IGDB name
    is colon/dash-titled and its first brand word matches ("Yakuza: Like a Dragon" +
    "Yakuza Kiwami 2"). An unrelated franchise ("Dragon Quest") does not absorb
    "Dragon Ball" titles.
  - Groups need at least two owned games; games are ordered by release year then
    title; groups are ordered by game count then name.
- **Rail Series section**: one row per detected series with a `clapperboard` icon,
  count, and two actions: **Save** (`series-save`, plus icon) and **Pin**
  (`series-pin`, pin icon). The footer shows progress/coverage:
  - IGDB off → hint to connect IGDB in Settings;
  - offline → offline note;
  - `known < total` → "IGDB data: {done} / {total} games" + "Update series data";
  - running → spinner, "Reading series data... {done} / {total}" (or "Preparing
    series data...") and a Stop button (`series-sync-cancel`).
- **Selecting a series** sets `S.activeCollectionId = "series:<slug>"`. The grid
  filters through `seriesMembership()` (all store copies + canonical titles, one
  card per game); the banner shows the series tag, count, installed count, playtime,
  **Save as collection**, **Create & pin** and Clear. The Collections tab label
  reflects the active series name.
- **Save / Pin**: `createCollectionFromSeries()` saves the current members as a
  normal manual collection named after the series (marker `layers`). Before saving
  it looks for an existing manual collection that already represents the series:
  same normalised name, a shared meaningful name word ("Yakuza Series" vs "Yakuza:
  Like a Dragon"), a list made only of series games (≥ 2), or ≥ 80 % series coverage.
  - Nothing missing → the existing collection is selected (pinned if requested) and
    an info toast says it already holds these games.
  - Missing games → a choice dialog offers "Add N games to <existing>" (primary; the
    union is saved, keeping the existing name/emoji) or "Create a separate
    collection".
  - Pin toggles the collection pin (limit toast if three are already pinned; the
    collection still exists), activates the saved collection, reloads collections,
    syncs the tab strip and re-renders. Toasts report saved/pinned/merged counts.
- **Manual update job**: `startSeriesSync()` runs `syncLibrarySeriesData()` with
  uncapped external batches (25 ids per IGDB request) and title lookups, progress
  in `S.seriesSyncDone/Total`, `updateSeriesSyncUi()` patching the rail footer, and
  a Stop flag checked between requests. It shares the IGDB lock with the background
  pass, respects offline/IGDB-off state, pauses while a game page is open, and
  finishes with a toast (done count, up to date, stopped, failed) and a library
  re-render. Fetched answers are cached in Rust, so a stop or restart resumes with
  only the missing games.
- **Known limits**: without IGDB the heuristic cannot join "Yakuza …" with "Like a
  Dragon …" or find Judgment; the hint explains the gap and the coverage job fills
  it when IGDB is configured. IGDB includes spin-offs and both original/remastered
  entries; the saved collection holds owned titles only and can be edited freely.

### 4.3 Editor and management flows

- **New collection** (rail footer or overview) opens the existing deck editor for
  manual lists.
- **Manage collections** overview (rail header) keeps the existing gallery overlay:
  cover fans, smart grid, random pick, pin, edit, and create card.
- Manual game-picker modal, context menu "Add to collection" and imports are
  unchanged.

---

## 5. Open work — Phase 3: smart rule collections

**Storage and IPC**

- Extend `GameCollection` with `#[serde(default)] kind: CollectionKind` (manual |
  smart, default manual), `rules: Option<serde_json::Value>`, `source: Option<String>`.
  Existing files parse unchanged; older builds ignore unknown fields and show a
  smart collection as an empty manual one (accepted downgrade).
- `save_collection` / `epic_save_collection` gain optional parameters; imports stay
  manual; `epic_set_game_collections` skips smart collections. Regenerate
  `docs/IPC_INDEX.md`; Rust tests for default deserialisation and round-trip.

**Rule model** (`src/core/collection-rules.ts`, pure + tested)

```jsonc
{ "v": 1, "all": [ { "field": "genre", "op": "any", "values": ["action", "rpg"] }, { "field": "playtime", "op": "any", "values": ["never"] } ] }
```

- Conditions ANDed, values inside one condition ORed. Fields map to existing O(1)
  helpers: `installed`, `favorite`, `update`, `source`, `genre` (`genresOf`),
  `status` (`gameStatusOf`), `playtime` (`libraryPlaytime` buckets), `year`, `rating`
  (`gameRatingOf`), `developer` (`studioOf`), `achievements`
  (`achievementBucketsOf`), `size`, `series` (series resolver), `title`
  (contains / startsWith / notContains).
- Membership and count are memoised per `(libraryDataRev, collectionRev, rule hash)`
  and reused by the rail, banner and `libraryFilteredList()`.
- `libraryFilteredList()` accepts `kind: "smart"` ids including series rules
  (`{ field: "series", values: ["Yakuza: Like a Dragon"] }`).

**UI**

- Rail footer gets "New smart collection". The rule builder modal: name, marker,
  condition rows (field, operator, value multi-select sourced from live facets),
  live "N games match" preview.
- Banner for smart collections shows rule chips and an Edit action.
- Library filter panel and active-filter chips get **Save as collection** which
  serialises `S.libFilters` (and optionally query terms as title conditions) into
  the builder draft.
- **Snapshot** freezes any smart/series collection into a manual list via
  `epicSaveCollection`.
- Series Save/Pin: Phase 2 creates manual collections; once smart rules land, new
  series saves become smart `{ field: "series", values: [name] }` collections with an
  "Auto-update" offer for series collections created in Phase 2.
- Per-game picker lists manual collections only.

**Files**: `src-tauri/src/legendary/collections.rs`, `commands/ops.rs`, `main.rs`,
`src/epic-commands.ts`, `src/epic-model.ts`, new `src/core/collection-rules.ts`,
new `src/features/collections/collection-rule-editor.ts`, `collections-rail.ts`,
`series-actions.ts`, `library-view.ts`, `library-filters.ts`, locales, docs.

---

## 6. Open work — Phase 4: polish

- Overview gallery: add a Series section and a "New smart collection" entry so the
  overview matches the rail.
- Settings → Collections: show kind/source labels, rule summary and an "Open
  overview" action; adjust copy.
- Changelog entry (2–5 player-facing bullets) and tips update when the Phase 3
  feature ships.
- Full Screen: verify the rail's focus order and drawer behaviour on a controller
  pass; keep the gallery overlay reachable from the couch menu if needed.
- Optional: remember the rail search per session; icon picker entry for
  `clapperboard` if series-looking markers are wanted in the marker palette.

---

## 7. Risks & constraints

1. **IGDB coverage cost.** 1,400+ games with many Epic/custom titles need per-title
   lookups; background pass stays capped (30 batches / 20 title lookups per run) and
   the manual job is the uncapped, stoppable path with visible progress. Cached
   answers make reruns cheap.
2. **Series labels are IGDB English names** ("Yakuza: Like a Dragon"); saved
   collections can be renamed like any collection.
3. **Spin-offs and editions.** IGDB series include Judgment, Ishin!, remasters and
   duplicates of owned editions; only owned titles appear and manual editing covers
   exclusions.
4. **Heuristic gap without IGDB.** Custom title rules (`{ field: "title" }` in Phase 3)
   can bridge "yakuza" / "like a dragon" until IGDB data arrives.
5. **Pin limit.** `MAX_PINNED_COLLECTIONS = 3` stays; the rail removes the need for
   more pinned tabs. Raising it is a separate decision.
6. **Smart collections on older builds** appear as empty manual lists (accepted).
7. **Performance.** Rail data and series groups are memoised per `libraryDataRev`;
   `collectionRailSignature()` forces a full page rebuild only when a visible rail
   value changed.

---

## 8. References

- Steam Library update (dynamic collections, custom shelves):
  <https://store.steampowered.com/libraryupdate>
- Playnite filter presets (`FilterPresetSettings`):
  <https://api.playnite.link/docs/api/Playnite.SDK.Models.FilterPresetSettings.html>
- Playnite dynamic categories request: <https://github.com/JosefNemec/Playnite/issues/3983>
  and nested collections: <https://github.com/JosefNemec/Playnite/issues/2592>
- ROMm autogenerated collections from IGDB metadata:
  <https://github.com/rommapp/romm/pull/1562>
- SteamLibraryOrganizer: <https://github.com/okabeeer/SteamLibraryOrganizer>
- heroic-autotag prototype: <https://github.com/Heroic-Games-Launcher/HeroicGamesLauncher/discussions/6068>
- IGDB game fields (`collections`, `franchise`, `franchises`): <https://api-docs.igdb.com/#game>
- IGDB deprecated singular collection field migration:
  <https://github.com/JosefNemec/PlayniteExtensions/issues/389>
- IGDB "Yakuza: Like a Dragon" collection: <https://www.igdb.com/collections/yakuza-like-a-dragon>
