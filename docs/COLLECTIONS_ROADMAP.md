# Collections — Library Rail, Series Detection & Smart Rules

Collections are part of the library: a collapsible rail lists built-in smart
filters, detected game series and the player's own collections beside the grid,
so picking one filters the library in place. Players can define **smart
collections** from library metadata, save the active advanced filters as one,
freeze any smart or series view with **Snapshot**, and save a series (for example
"Yakuza: Like a Dragon") as a collection that keeps itself up to date.

---

## 1. Goals & non-goals

**Goals**

- Collections are visible next to the library at all times; picking one filters the
  grid in place, with no overlay in the daily path.
- Game series are derived from owned games and can be browsed, snapshotted or
  saved as smart collections in one click.
- Users define **smart collections** from library metadata; membership updates
  itself; every smart collection can be snapshotted into a manual list.
- Nothing existing breaks: manual collections, Epic/GOG/Steam imports, pinned
  collections at the top of the rail, per-game picker, marker icons,
  cloud-backup/profile sync, gamepad/Full Screen routes and the large-library
  performance contract.

**Non-goals**

- Nested collections / collections containing collections (Playnite #2592).
- Shared or server-side collections; storage stays in the local `collections.json`.
- Rewriting the manual collection editor's 3D deck or the per-game picker.
- Fetching metadata for streaming-only storefronts (they stay out of the library).

---

## 2. Code map

| Area | Where | Notes |
|---|---|---|
| Storage | `src-tauri/src/legendary/collections.rs` | `%USERPROFILE%\.config\legendary\collections.json`. `GameCollection { id, name, app_names, created_at?, emoji?, kind, rules?, source? }`; `kind` is `manual` (default when absent) or `smart`; `rules` is an opaque rule document stored only for smart collections; `source` is informational (`series`, `smart`, `snapshot`, …). `save_collection` validates that a smart collection carries a non-empty `rules.all` and keeps member lists empty for smart. Imports produce manual collections. File is in the profile export, cloud profile sync and portable allowlist. |
| IPC | `src-tauri/src/legendary/commands/ops.rs`, `src/epic-commands.ts`, `src/epic-model.ts` | `epic_get_collections`, `epic_save_collection` (accepts optional `kind`, `rules`, `source`), `epic_reorder_collections`, `epic_delete_collection`, `epic_set_game_collections` (skips smart collections), `epic_import_egl_collections`. `node scripts/ipc-index.mjs` regenerates `docs/IPC_INDEX.md`. |
| Identity | `src/core/game-collections.ts`, `libraryBaseSummaries()` / `uniqueStoreSummaries()` in `src/core/selectors.ts` | Membership is per game, not per store copy. `uniqueStoreSummaries()` derives one summary per title from `libraryBaseSummaries({ splitCopies: false })` (installed copy preferred, hidden games out, EA/Rockstar companion copies and copy overrides applied), memoised by library revision and shared-library flag. |
| Rule model | `src/core/collection-rules.ts` (+ test) | Pure condition language: `CollectionRules { v: 1, all: RuleCondition[] }`, `RuleCondition { field, op, values }`, AND across conditions, OR inside one condition (`none` excludes). Fields: `installed`, `favorite`, `update`, `source`, `genre`, `status`, `playtime`, `year`, `rating`, `developer`, `achievements`, `size`, `series`, `title`. Ops per field: `is`, `any`, `none`, `between`, `gte`, `lt`, `contains`, `startsWith`, `notContains`. Exports `matchesRuleCondition`, `matchesCollectionRules`, `normalizeCollectionRules` (drops malformed/incomplete conditions, preserves open-ended year ranges), `isRuleConditionComplete`, `defaultOpForField`, `defaultValuesFor`, `collectionRulesKey`. |
| Rule facts & membership | `src/features/collections/collection-rule-facts.ts` (+ test) | `ruleFactsOf(summary)` builds `RuleFacts` from live library helpers (genres, status, playtime bucket, release year + bucket, rating + bucket, developer, achievements, size bucket, IGDB/detected series names, title) cached per revision. `smartCollectionMembership(rules)` evaluates the rule over `uniqueStoreSummaries()` and memoises keys/titles/members by rule key; `summaryMatchesSmartMembership` filters the grid. `collectionMemberGames` / `collectionMemberCount` return members for manual lists and smart rules alike. `rulesFromLibFilters(filters)` converts active advanced filters into rule conditions. `seriesUpgradeTarget(collection)` finds the detected series a manual list mirrors. `uniqueCollectionName` names snapshots. |
| Rule text & options | `src/features/collections/collection-rule-text.ts` | Localised field/op/value labels, builder option lists sourced from the library (counts for genres, stores, developers, series; fixed bucket lists for status/playtime/size/achievements/rating/year) and `describeCollectionRules(rules)` one-line condition chips. |
| Rule builder | `src/features/collections/collection-rule-editor.ts` (+ test), `src/styles/modals.css` | Two-column dialog in `#collection-root` (draft state in `S.ruleEditor*`, cleared by `closeCollectionModal()`). Left column: heading-style name row (marker picker + 20 px title input with underline focus) and numbered condition cards (field/operator selects, remove button, value controls: boolean select, year range, rating number, title text). Right sidebar (`#rule-preview`) shows the live preview: match count, rule summary and up to 12 matched games as quiet rows. Value chips list selected values first, preview 8 unselected options and reveal the rest behind `Show all +N` / `Show less` (`RULE_CHIP_PREVIEW`). Saving validates completeness and calls `epicSaveCollection(name, [], id?, emoji?, "smart", rules, source)` where `source` preserves `"series"` when editing an auto-detected series collection and otherwise stays `"smart"`. Editing an existing smart collection also offers Snapshot. |
| Smart actions | `src/features/collections/smart-actions.ts` | `snapshotSmartCollection(id)` works for built-in smart filters and saved smart collections: copies current members into a new manual collection named from `col.snapshotName` (unique name), selects it. |
| Rail | `src/features/collections/collections-rail.ts` (+ test), `src/styles/library.css` | Inside `.lib-body` after `.lib-content` (wrapped in `.col-rail-host`, `display: contents`), so the docked column sits on the inline-end side (right in LTR, left in RTL). Wide windows (> 1100 px): sticky 248 px column, pinnable/unpinnable (persisted in `localStorage` key `efxlve-col-rail-pinned`). Narrow windows: off-canvas drawer (`.col-rail-open`) opened from the nav strip Collections trigger, closed by backdrop, Escape or picking a row. Header: collapsible search (`#col-rail-search`), Manage collections (`open-col-gallery`), Pin/Unpin and Close; search filters rows in place (`filterCollectionRailRows`) and reveals matches inside collapsed sections. Collapsible sections persisted in `efxlve-col-rail-sections` (all open by default): **Collections** (pinned first, max 6, then manual and user smart rows with pin/edit actions and rule text in the tooltip; header `+` `<details>` menu holds New collection / New smart collection), **Progress** (built-in smart rows with zero matches hidden, styled quieter), **Series** (header count, top-five preview that keeps an active out-of-preview series visible, Show all N series / Show fewer, Save/Pin row actions). The `All` / `Installed` / `Favorites` quick views live in the library nav strip, not in the rail. IGDB enrichment runs automatically in the background, so the rail has no coverage footer or refresh button. `refreshCollectionRailInPlace()` rebuilds the rail host after pin/reorder actions without touching the grid. `collectionRailData()` is memoised by library revision, language, collections signature (including kind/rules/source), pins, separate-copies mode and shared-library flag; `collectionRailSignature()` returns a cached fingerprint of the displayed totals, progress, collections and series values. |
| Series (pure) | `src/core/series.ts` (+ test) | `titleSortKey`, series word/prefix/trailing heuristics, `seriesTitleCase`, `seriesSlug`, virtual id helpers (`series:<slug>`) and `groupLibrarySeries(entries, minGames = 2)`. Priority per game: custom sort title → IGDB collection (or franchise fallback) → title heuristic. Heuristic/custom prefixes join an IGDB group when their tokens appear in the IGDB name or match a colon-titled series' brand word ("Yakuza: Like a Dragon" + "Yakuza Kiwami 2"). |
| Series (state) | `src/features/library/library-series.ts` | Memoised per `libraryDataRev`: `librarySeriesGroups()`, `seriesGroupByKey()`, `seriesMembership()` (all store keys + canonical titles), `seriesHasSummary()`, `seriesNamesForSummary()` (detected group names + cached IGDB names, used by `series` rules). |
| Series actions | `src/features/collections/series-actions.ts` | `createCollectionFromSeries(key, pin)` saves a smart collection with rule `{ field: "series", op: "any", values: [name] }` (`source: "series"`), offers auto-update conversion / manual merge / new collection when a matching collection exists, pins on request. `snapshotSeriesToManual(key)` creates a manual copy via `col.snapshotName`. `upgradeManualCollectionToSeries(colId)` converts a hand list in place (same id, name, marker and pin). |
| IGDB data | `src-tauri/src/igdb.rs`, `src/igdb.ts`, `src/core/game-ratings.ts`, `src/core/state.ts` | `FULL_GAME_FIELDS` asks for `franchise.name, franchises.name, collections.name`. `IgdbGame`/`IgdbCachedSummary` carry `collections` and `franchises` (deduplicated). `CACHE_SCHEMA = 7`, `SUMMARY_MIN_SCHEMA = 5`. Frontend stores all names in `S.gameSeries` (collections first, then franchises) and answered keys in `S.igdbEnrichedKeys`; `cachedSeriesOf()`, `hasIgdbData()`, `cachedFranchiseOf()`. |
| IGDB sync | `src/core/game-ratings.ts` | `withIgdbSyncLock` serialises passes. Automatic background `syncUncachedLibraryIgdb()` enriches the whole uncached library at a polite pace (850 ms between external batches, 1.1 s between title lookups), pauses while a full-page game overlay is open, retries transient failures, and is re-kicked on boot, after library load/refresh and when IGDB is configured; skips games where `hasIgdbData()` is true. Answers are cached in Rust so an interrupted pass resumes with only the missing games. |
| Library view | `src/features/library/library-view.ts`, `library-cases.ts`, `library-card-tilt.ts`, `library-gallery-drag.ts`, `library-context.ts` | Main view stays split along one-way dependencies: physical case templates and storefront labels live in `library-cases.ts`, 3D card tilt/scroll settle in `library-card-tilt.ts`, and overview gallery drag/reorder in `library-gallery-drag.ts`. Split view and the rule editor load through their lazy wrappers (`library-split-loader.ts`, `collection-rule-editor-loader.ts`) on demand. `libraryFilteredList()` handles manual (`collectionMatch`), built-in smart (`smartCollection(id).test`), saved smart (`smartCollectionMembership`), virtual series (`series:<slug>` → `seriesHasSummary`) and favorites/uncategorized (uncategorized excludes manual and smart stored collections). The slim context strip above the grid (or at the top of the Split detail pane; `renderLibraryContext()`) shows the lens landmark, installed/achievement/playtime counts, rule chips (smart), and actions: Pin to top/Edit (stored collections), Snapshot (smart + series), Save as collection / Create & pin (series), Auto-update offer (manual collection mirroring a series), Clear; the title stays in the DOM and CSS hides the repeated marker/title while the pinned rail row (on wide layouts) or a collapsed-rail pinned chip already owns it, so resizing across 1100 px needs no re-render and Split always keeps it. `collectionsSignature()` includes kind/rules/source; `patchLibraryGridInPlace()` compares the displayed `collectionRailSignature()` and refreshes the rail, toolbar and context strip in place (`refreshCollectionRailInPlace()`, `syncLibraryContextInPlace()`). |
| Filters integration | `src/features/library/library-filters.ts`, `src/features/library/library-context.ts` | The context strip carries removable active-filter chips plus **Clear filters** and **Save filters**; the filter panel footer repeats Save filters (`save-filters-as-collection`) which opens the rule builder prefilled from `S.libFilters`. |
| Gallery overview | `src/features/collections/collections-view.ts` | "Manage collections" dialog opened from the rail header and Settings → Collections: fixed header (title, `N collections · M games`, Clear filter when a lens is active, close) over one scrolling body. Sections in order: **saved collections** (poster-fan cards with pin/random/edit revealed on hover or focus, active accent border; add cards for **New collection** and **New smart collection**, or an empty state with both actions when none exist), **Smart collections** grid, and **Series** as quiet rows (click filters, pin creates; top-12 preview with a native `Show all N series` / `Show fewer series` disclosure). Picking a card from Settings switches to the library. |
| Manual editor & picker | `collections-view.ts` | Unchanged deck editor for manual lists; the per-game picker lists manual collections only. |
| Settings → Collections | `src/features/settings/settings-view.ts`, `src/styles/settings.css` | Import cards (EGL, Galaxy, Steam), summary, cards with kind chip + rule summary for smart, counts via member helpers, edit (routes smart to the rule builder), merge (manual only), delete, plus Overview / New smart collection / New collection actions. |
| Events | `src/features/events/handlers/collection-handlers.ts`, `click-router.ts`, `input-listeners.ts` | `open-col-rail`, `close-col-rail`, `col-rail-search-clear`, `toggle-rail-section`, `col-rail-series-more`, `col-rail-series-less`, `edit-collection` (smart → rule builder), `toggle-pinned-collection` (refreshes the rail host; copy says "Pin to top"), `move-pinned-collection`, `open-new-collection-modal`, `open-new-smart-collection`, `rule-save-btn`, `snapshot-smart-collection`, `series-save`, `series-pin`, `series-snapshot`, `series-upgrade`, `save-filters-as-collection`. `col-play-random` uses `collectionMemberGames`. Escape closes the rule builder through the shared modal close; rail search clears first, then the drawer closes. |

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
with AND across fields and a switch for AND/OR inside id lists. Dynamic categories
(#3983) and nested collections (#2592) remain open upstream requests.

Lessons: the saved-filter vocabulary matches our `LibFilters` facets almost one to
one ("Save filters" turns them into a smart collection); a series rule needs only a
series field.

### 3.3 ROMm — autogenerated virtual collections from IGDB (PR #1562)

ROMm generates a virtual collection table from IGDB metadata fields — collections,
franchises, genres, companies, modes — and lists it on the home screen and collections
sidebar. These are computed, not stored and not editable, so they cannot go stale.

Lessons: series are derived on the fly, not materialised by a background migration;
"editable" is offered only after the player saves or snapshots one.

### 3.4 Community tools — SteamLibraryOrganizer, heroic-autotag

SteamLibraryOrganizer scans a Steam library and builds collections from genres and
tags, detects franchises from titles, folds thin categories, merges into existing
collections instead of replacing them and never touches dynamic collections.
`heroic-autotag` evaluates rule combinations (AND / NOT) and highlights per-game
metadata costs, title-matching errors and the need for caching.

Lessons: offer merging/conversion instead of overwriting, cache metadata hard, prefer
store/IGDB ids over title matching.

### 3.5 IGDB fields and the Yakuza case

IGDB separates **Collection** ("Series", the direct series members) from **Franchise**
(the broader umbrella). The current game schema marks singular `collection`
deprecated in favour of `collections` (a list), and has both `franchise` (main) and
`franchises` (others).

For Yakuza, IGDB keeps the series as **"Yakuza: Like a Dragon"** (collection 380,
franchise 1467 in the mirrors checked while writing this) with roughly 30–32 entries:
Yakuza 0, Kiwami, Kiwami 2, 3–6, Yakuza: Like a Dragon, Like a Dragon: Infinite
Wealth, Gaiden, Ishin!, Pirate Yakuza in Hawaii, Judgment, Lost Judgment, remasters
and portable spin-offs. A title-prefix heuristic splits the family into "yakuza …"
and "like a dragon …" and misses Judgment; IGDB is the primary source and the
heuristic is fallback.

---

## 4. Shipped behaviour

### 4.1 Library rail

- The Collections control in the library toolbar (`data-act="open-col-rail"`,
  shown while the rail is hidden) expands a collapsed rail on wide windows, opens
  the drawer on narrow windows and focuses the active or first row. The Full
  Screen menu's Collections entry (`open-collections`) opens the library and the
  rail.
- Picking a row uses `select-col-filter`; the grid, context strip, toolbar and
  rail active state update in place. Re-picking the active view is a no-op; the
  drawer closes after a pick on narrow windows.
- Collapse/close: rail header chevron or backdrop (`close-col-rail`); the drawer
  and pinned column state persists in `efxlve-col-rail-pinned`. Leaving the library closes an open drawer.
- Header row: search, **Manage collections** (`open-col-gallery`) and **Collapse**.
  Search (`#col-rail-search`) filters rows in place; the query survives full library
  repaints in `S.colRailQuery`. Escape clears the query, then closes the drawer.
  Matches inside collapsed sections are revealed while searching.
- Sections (each collapsible, all open by default; `S.colRailCollapsedSections`
  persists under `efxlve-col-rail-sections`):
  - **Collections**: pinned collections first (pin order, max 6; drag the chips
    in the nav strip or use Move left / Move right in the context menu to
    reorder them), then manual and saved smart rows. Rows keep marker/sparkles
    icon, name, count, and reveal pin + edit actions on hover/focus/active;
    smart rows keep rule text in the tooltip.
    The section header carries a `+` `<details>` menu with **New collection** and
    **New smart collection**; an empty list shows one muted New collection row.
  - **Progress**: built-in smart rows (count, percent), zero-count rows hidden,
    rendered with smaller glyphs and muted text.
  - **Series** (always the last section at the bottom of the rail's scroll list,
    no separate tab): count in the header, top-five preview with **Show all N
    series** / **Show fewer series**, active out-of-preview series kept visible,
    Save/Pin row actions. IGDB enrichment runs automatically in the background;
    the rail has no coverage footer or refresh button.
- Pinning toggles pin state (`efxlve-pinned-collections`, max 6), reorders the
  pinned rows to the top of **Collections** and refreshes the rail host with
  `refreshCollectionRailInPlace()`; copy uses "Pin to top" / "Unpin from top".
- The header grid button opens the overview gallery; `patchLibraryGridInPlace()`
  falls back to a full page rebuild whenever a displayed rail value changed.

### 4.2 Series detection and actions

- Grouping priority per game: custom sort title prefix → IGDB collection (franchise
  fallback) → title heuristic. Heuristic/custom members join IGDB groups via token
  containment or colon-title brand matching ("Yakuza Kiwami 2" → "Yakuza: Like a
  Dragon"); unrelated comma-less franchises are not merged by a shared first word.
- Groups need at least two owned games; games order by release year then title.
- Rail Series section: top-five preview with rows showing `clapperboard` icon,
  count, **Save** (creates a smart series collection) and **Pin** (creates + pins);
  **Show all N series** expands every series inline. IGDB enrichment fills in
  automatically in the background.
- Selecting a series sets `activeCollectionId = "series:<slug>"`; the grid filters
  through `seriesMembership()` (all store copies + canonical titles). The context
  strip shows the Series tag, counts, playtime, **Save as collection**, **Create &
  pin**, Snapshot as a direct button, and Clear.
- **Save / Pin**: saves a smart collection with rule
  `{ field: "series", op: "any", values: [name] }` and `source: "series"`, so new
  series games join automatically. When an existing collection already represents
  the series:
  - nothing missing → select (and pin on request) the existing collection;
  - existing manual list with missing games → choice dialog: **Auto-update from the
    series** (converts the existing collection in place to a smart series
    collection, keeping id/name/marker/pin), **Add N games to "name"** (manual
    merge), or **Create a separate collection** (new smart series collection);
  - existing smart collection with only partial overlap is ignored as a target.
- **Snapshot** on the series context strip creates a manual collection named from
  `col.snapshotName` (unique name) with the current members, for hand editing.
- **Auto-update offer**: a manual collection whose members all belong to a detected
  series and whose name equals or shares a meaningful word with the series
  ("Yakuza Series" vs "Yakuza: Like a Dragon") shows an **Auto-update** button in
  the context strip (`series-upgrade`), converting it in place to a smart
  series collection.
- **Automatic IGDB enrichment**: `syncUncachedLibraryIgdb()` runs the full
  uncached IGDB pass automatically on boot, after library load/refresh and when
  IGDB is configured, at a polite pace (850 ms per external batch, 1.1 s per
  title). It pauses while a full-page game overlay is open, stays idle while
  offline or unconfigured, retries transient failures with a pause, renders
  the library when the pass completes (sooner while a genre, rating, year or
  series view is open), and resumes from the disk cache on the next run with
  only the missing games. No manual refresh button or coverage footer is shown
  in the rail.

### 4.3 Smart collections

- **Rule builder**: create from the rail Collections `+` menu, the overview add
  card, Settings, or **Save filters**; edit any saved smart collection from the
  rail, context strip, gallery or Settings. The builder edits a draft in
  `S.ruleEditor*` in a two-column sheet: the left column carries the name row
  and numbered condition cards (selected value chips stay first, long option
  lists preview 8 entries behind a `Show all +N` toggle), and the right
  sidebar updates live with the matching count, rule summary and up to 12
  matched games. Every condition must be complete to save ("Fill in..." until
  then).
- **Condition vocabulary** (all conditions AND-ed, values OR-ed, `none` excludes):
  - `installed`, `favorite`, `update` — boolean (`is true/false`);
  - `source` — store id (`epic`, `gog`, `steam`, `amazon`, `itch`, `custom`, `ea`,
    `ubisoft`, `xbox`, `battlenet`, `riot`, `rockstar`);
  - `genre` — canonical genre ids; `status` — playing/completed/onhold/dropped;
  - `playtime` — never/under1/1to10/10to50/over50; `size` — under1/1to10/10to50/over50;
  - `achievements` — has/inProgress/complete/none;
  - `year` — release-year buckets (current year down to `2020`, `2010s`, `2000s`,
    `1990s`, `pre1990`) or `between [lo, hi]` with optional open bounds;
  - `rating` — buckets (`90`, `80`, …, `under50`, `unrated`), `gte`/`lt` numeric, or
    `none` for unrated games;
  - `developer` — studio name; `series` — IGDB/detected series names; `title` —
    `contains` / `startsWith` / `notContains` with semicolon-separated alternatives
    (so commas inside titles like "Papers, Please" stay in one phrase).
- **Save filters**: the context strip filter group and the filter panel footer have
  **Save filters** (`save-filters-as-collection`) which converts `S.libFilters`
  into conditions (installed/not-installed combine into one boolean condition, both
  selected = no constraint; update flag; achievements, playtime, size, genres, year
  buckets, rating buckets, developers) and opens the builder prefilled.
- **Membership**: evaluated over `uniqueStoreSummaries()`; grid filtering reuses
  memoised keys/titles. Single-game series and IGDB names are matched through
  `seriesNamesForSummary()`, so a series rule catches heuristic-merged entries and
  series without a detected group.
- **Snapshot**: any saved smart collection (context strip button or builder
  footer) or built-in smart/progress lens (context strip button) can be frozen
  into a manual collection named from `col.snapshotName`; the new manual collection
  is selected.
- **Per-game picker** lists manual collections only; Rust `set_game_collections`
  skips smart collections; merging is limited to manual collections (UI hides it
  for smart targets).
- **Downgrade**: older builds ignore unknown `kind`/`rules`/`source` fields and see
  a smart collection as an empty manual list (accepted).

### 4.4 Overview, settings, full screen

- Rail header grid button and Settings → Collections open the overview gallery:
  saved collections lead (poster-fan cards with pin/random/edit actions and
  add cards), followed by the built-in smart grid and a Series list of quiet
  rows (click filters, pin creates; top-12 preview plus `Show all N series` /
  `Show fewer series` disclosure). Smart collections show a **Smart** tag,
  counts and covers from computed members. Picking a card while the gallery was
  opened from Settings switches to the library.
- Settings → Collections cards show a kind chip (Manual/Smart), member count, rule
  summary for smart collections, edit (routes to the rule builder), merge (manual
  only) and delete; header actions: Open overview, New smart collection, New
  collection. Account cache fallback counts use member counts.
- Full Screen: the rail and rule builder use the same `data-act` routes and the
  focus engine's `#collection-root > *` scope; the couch menu's Collections entry
  opens the rail.

---

## 5. Open work

- Release choreography only: when cutting the next version, add a player-facing
  changelog entry (2–5 bullets) to `src/features/changelog/changelog-view.ts`,
  update the localized changelog keys, and refresh the collections tip copy if
  desired. No feature work is pending in this area.
- Ideas not scheduled: nested collections, importing a smart collection as rules
  from another profile (rules already travel with `collections.json` in profile
  export / cloud sync).

---

## 6. Performance & correctness notes

- Rail data, series groups, series membership/name indexes, rule facts and smart
  membership are memoised per `libraryDataRev` (plus collection signature / rule
  key where relevant); hot library lookups stay on `summaryOf` and maps.
- `patchLibraryGridInPlace()` compares `collectionsSignature()` (including
  kind/rules/source) and the displayed-value `collectionRailSignature()`: a rail
  count or rule chip change refreshes the rail host in place, while unrelated
  card updates (playtime ticks, enrichment batches) still patch in place.
- Year `between` rules keep open-ended bounds through normalisation and saving.
- Tests: `core/collection-rules.test.ts`, `core/series.test.ts`,
  `core/game-ratings.test.ts`, `collections/collection-rule-facts.test.ts`,
  `collections/collections-rail.test.ts`, `collections/collection-rule-editor.test.ts`,
  plus the existing collection pin/membership and focus-engine suites; Rust
  `legendary::collections` tests cover legacy files, smart validation and serde.

---

## 7. Risks & constraints

1. **IGDB coverage cost.** 1,400+ games with many Epic/custom titles need per-title
   lookups; background pass stays capped and the manual job is the uncapped,
   stoppable path with visible progress. Cached answers make reruns cheap.
2. **Series labels are IGDB English names**; saved collections can be renamed like
   any collection. Renaming a smart collection does not change its rules.
3. **Spin-offs and editions.** IGDB series include Judgment, Ishin!, remasters and
   duplicates of owned editions; only owned titles appear and Snapshot/manual edit
   covers exclusions.
4. **Heuristic gap without IGDB.** Series rules rely on detected groups and cached
   IGDB names; without IGDB, title rules (`contains` / `startsWith` with
   semicolon-separated alternatives) can bridge "yakuza" / "like a dragon".
5. **Smart collections on older builds** appear as empty manual lists (accepted).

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
