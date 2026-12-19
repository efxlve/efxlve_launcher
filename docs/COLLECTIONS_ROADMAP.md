# Collections — Access, Smart Rules & Auto Series Roadmap

Collections today are hand-built lists plus six fixed smart filters, reached through
a full-screen gallery overlay. Three things are missing: the gallery is the only way
in, users cannot define their own rule-based collections, and the launcher does not
recognise a game series on its own (the "Yakuza Series" collection in the screenshot
holds one hand-added game). This document records the research, the chosen model
and the phased plan. It describes current behaviour only as the starting point.

---

## 1. Problem & goals

**Observed today (v1.0.12)**

1. **The popup is the only entrance.** The `Koleksiyonlar` tab opens a dimmed
   full-screen gallery over the library (`openCollectionGallery()`), picking a card
   closes it and applies the filter. Every look at a collection costs open → scan →
   pick → close, and the library is hidden while choosing. Only three collections can
   be pinned to the tab strip.
2. **Collections are static.** A collection is a frozen `app_names` list. Only six
   built-in smart predicates exist (`not-played`, `playing`, `almost`, `completed`,
   `on-hold`, `forgotten`); a player cannot say "Action games I never finished" or
   "Steam co-op titles under 10 hours", and the advanced library filters
   (`LibFilters`: status, playtime, size, genres, years, ratings, developers,
   achievements) cannot be saved as a collection.
3. **No series awareness.** The sort menu can order by "Series (franchise)", but no
   view groups the library into series. A Yakuza fan has to find and add each title by
   hand.

**Goals**

- Collections are visible next to the library at all times; picking one filters the
  grid in place, with no overlay in the daily path.
- Users can define **smart collections** from library metadata; membership updates
  itself. Every smart collection can be **snapshotted** into a manual list.
- The launcher derives **Series** (e.g. "Yakuza: Like a Dragon") from owned games and
  offers one-click "create / pin collection" for any series with two or more games.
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
| Identity | `src/core/game-collections.ts` (+ `game-collections.test.ts`) | Membership is per game, not per store copy: `gameStoreKeys`, `collectionGames`, `collectionMatch`, `matchCollectionGame`. Panel is a Set of every loaded key. |
| Built-in smart | `src/features/library/smart-collections.ts` | Six predicates over `EpicSummary`; a smart collection with zero matches is hidden in the gallery. |
| Pins | `src/core/collection-pins.ts` (+ `collection-pins.test.ts`) | `MAX_PINNED_COLLECTIONS = 3`, order in `localStorage` key `efxlve-pinned-collections`, dropped on delete/merge. |
| Gallery (popup) | `src/features/collections/collections-view.ts` `openCollectionGallery()` → `#collection-root` (`index.html` L258) | Smart cards + manual cards (3-cover fan, installed count, pin/random/edit). Opened by `data-act="open-col-gallery"` from the library tab (`library-view.ts` `libraryFilterTabsHtml`) and by `open-collections` from the Full Screen menu (`couch-shell.ts` L550), which first sets the view to library. Picking calls `select-col-filter` → closes gallery, sets `S.activeCollectionId`. |
| Manual editor | same file, `openCollectionModal()` / `openGameCollectionsModal()`; handlers in `src/features/events/handlers/collection-handlers.ts`; `click-router.ts` | 3D poster deck, marker palette, three cover picks, 120-row paged game list, save/delete via Epic IPC; per-game picker from drawer/context menu (`manage-game-collections`). File is ~909 lines / 40 KB. |
| Settings → Collections | `src/features/settings/settings-view.ts` `renderCollections()` | Import cards (EGL, Galaxy, Steam), summary, edit/merge/delete. |
| Library filtering | `src/features/library/library-view.ts` `libraryFilteredList()`, `renderCollectionBanner()`, `libraryBaseItems()` | Manual via `collectionMatch`/`matchCollectionGame`; smart via `smartCollection(id).test`; special ids `fav`, `uncategorized`. `visibleSignature()` includes `S.activeCollectionId`. Banner shows marker, counts, playtime, pin/edit/clear. |
| Advanced filters | `src/features/library/library-filters.ts`, `LibFilters` in `src/core/types.ts` | Facets: status, achievements, playtime, size, genres, years, ratings, developers; transient, not persisted. |
| IGDB data | `src-tauri/src/igdb.rs`, `src/igdb.ts`, `src/core/game-ratings.ts`, `src/core/state.ts` | `FULL_GAME_FIELDS` asks for `franchises.name, collection.name` (singular, deprecated upstream). `parse_game` concatenates both into `IgdbGame.franchises`. `IgdbCachedSummary.franchises` is cached on disk; `CACHE_SCHEMA = 6`, `SUMMARY_MIN_SCHEMA = 5`. Frontend keeps only the **first** name in `S.gameFranchises: Map<string, string>`. |
| Series heuristics | `src/features/library/library-sort.ts` `seriesSortKeys()` | Groups by custom sort name (`sort-name.ts`), else IGDB franchise, else title prefix or trailing "… of (the) X"; only used for the "Series (franchise)" sort. Background enrichment `syncUncachedLibraryIgdb()` (25 per external batch, 850 ms gap, max 30 batches/run; 20 title lookups/run for Epic/custom). |
| Per-game facts available for rules | `genresOf`, `studioOf`, `effectiveReleaseYear`, `gameRatingOf`, `libraryPlaytime`, `hltbStoryHoursOf`, `achSummaryOf` / `achievementBucketsOf`, `gameStatusOf`, `summaryOf` | All O(1) map lookups; usable by any rule predicate. |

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

Lessons: series collections should be derived on the fly, not materialised by a
background migration; "editable" is offered only after the user chooses to save one.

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
`franchise` (main) and `franchises` (others). Our query still reads the deprecated
singular field plus `franchises.name`, and the frontend throws away everything after
the first name.

For Yakuza, IGDB keeps the series as **"Yakuza: Like a Dragon"** (collection 380,
franchise 1467 in the mirrors checked while writing this) with roughly 30–32
entries: Yakuza 0, Kiwami, Kiwami 2, 3–6, Yakuza:
Like a Dragon, Like a Dragon: Infinite Wealth, Gaiden, Ishin!, Pirate Yakuza in
Hawaii, Judgment, Lost Judgment, remasters and portable spin-offs. Two consequences:

- A title-prefix heuristic splits the family into "yakuza …" and "like a dragon …"
  and misses Judgment / Lost Judgment completely. IGDB is the only reliable source
  here; the heuristic stays as fallback only.
- The IGDB list contains spin-offs and both original and remastered entries. The
  generated collection must only contain owned library games, and the user must be
  able to uncheck titles (or freeze the list) — that is what Snapshot is for.

---

## 4. Target design

### 4.1 One model, three kinds

| Kind | Stored | Membership | Created by |
|---|---|---|---|
| **Manual** (existing, default) | `app_names` in `collections.json` | the stored list | editor, per-game picker, imports, Snapshot, generated series |
| **Smart** (new) | `kind: "smart"` + `rules` in `collections.json` | evaluated on every render from live library metadata | rule builder, "Save filters as collection", a pinned/saved Series |
| **Series** (new, virtual by default) | not stored; derived from IGDB `collections`/`franchises` + custom sort name + title heuristic | resolver output per library | automatic |

The built-in smart predicates stay in code. They are listed beside user smart
collections in the same rail section (zero-count built-ins remain hidden as today).

All three kinds share the same row/card anatomy — marker, name, count, 3-cover fan
from current members, pin, random, edit (where allowed). Smart rows carry a small
rule glyph chip instead of the installed line; Series rows carry the game count and
a "Save" / "Pin" action.

### 4.2 Smart rules

Persisted shape (versioned so it can grow):

```jsonc
{
  "v": 1,
  "all": [
    { "field": "installed", "op": "is", "values": [true] },
    { "field": "genre", "op": "any", "values": ["action", "rpg"] },
    { "field": "playtime", "op": "any", "values": ["never"] },
    { "field": "rating", "op": "gte", "values": [80] }
  ]
}
```

- Conditions are ANDed; values inside one condition are ORed (same semantics as
  Playnite's default). Every field maps to an existing O(1) helper:

| Field | Values | Source |
|---|---|---|
| `installed`, `favorite`, `update` | bool | `EpicSummary`, `S.epicFav`, `updateAvailable` |
| `source` | store id (`epic`, `gog`, `steam`, `amazon`, `itch`, `companion`, `custom`) | `sourceOfKey` |
| `genre` | canonical genre ID | `genresOf` (`core/genres.ts`) |
| `status` | `playing`, `onhold`, `completed`, … | `gameStatusOf` |
| `playtime` | `never`, `under1`, `1to10`, `10to50`, `over50` | `libraryPlaytime` |
| `year` | range / bucket | `effectiveReleaseYear` |
| `rating` | `gte` / bucket / `unrated` | `gameRatingOf` |
| `developer` | studio name | `studioOf` |
| `achievements` | `has`, `inProgress`, `complete`, `none` | `achievementBucketsOf` |
| `size` | installed size buckets | effective install size |
| `series` | series name (see 4.3) | series resolver |
| `title` | `contains` / `startsWith` / `notContains` | `summaryOf(...).title` |

- Evaluation is a pure function `matchesRules(rules, summary)` in
  `src/core/collection-rules.ts`. A summary cache keyed by rule hash and
  `S.libraryDataRev` produces the member list and count once per revision; the rail,
  the banner and `libraryFilteredList()` reuse it.
- The collection banner lists the rule as chips ("Action, RPG · Never played ·
  Rating ≥ 80") with an Edit action opening the rule builder.
- **Save filters as collection**: the library filter panel and the active-filter
  chips row get a save action that serialises `S.libFilters` (and optionally the
  current query terms as title conditions) into a rule draft in the builder. No
  change to how `LibFilters` itself works.
- **Snapshot**: any smart collection can be frozen with "Snapshot to manual
  collection", which saves its current members through the existing
  `epicSaveCollection` call as a `kind: "manual"` collection.

### 4.3 Series auto-detection

**Data pipe**

1. `FULL_GAME_FIELDS` asks for `franchise.name, franchises.name, collections.name`
   (drop the deprecated singular). `IgdbGame` gains `collections: Vec<String>` next
   to `franchises`; `IgdbCachedSummary` carries both. Bump `CACHE_SCHEMA` to 7 and
   `SUMMARY_MIN_SCHEMA` to 7 so stale cache files are refetched instead of reused
   half-empty (existing precedent: the comment on `CACHE_SCHEMA`).
2. `recordLiveIgdbGame` / `applyIgdbSummaries` store every name per candidate key in
   `S.gameSeries: Map<string, string[]>` (primary collection first, then franchise
   names; deduplicated). `cachedFranchiseOf` keeps reading the first entry for the
   Series sort.
3. Frontend resolver `src/core/series.ts` (pure, unit tested) walks unique library
   games (one per canonical title, installed copy preferred) and assigns each to a
   series by priority:
   - user's custom sort name prefix (`sort-name.ts`) — explicit override;
   - IGDB primary collection name (fallback: primary franchise name);
   - title heuristic from `seriesSortKeys()` (prefix / trailing "of the X").
   Groups with ≥ 2 owned games become Series entries
   `{ name, source, games[] }`, sorted by game count then name.

**UX**

- The rail's **Series** section lists detected series (e.g. "Yakuza: Like a Dragon",
  "Tomb Raider"). Clicking one filters the library through a virtual id
  `series:<slug>` handled in `libraryFilteredList()`; the banner shows the series
  name, count and three actions: **Pin**, **Save**, **Snapshot**.
  - *Pin* / *Save* create a normal collection in `collections.json` from the current
    series members in Phase 2 (so a series without IGDB data still works and no
    storage change is needed). Once Phase 3 lands, new saves become smart
    `{ field: "series", values: [name] }` collections that keep updating themselves,
    and Phase 2 series collections get an "Auto-update" offer. Pin then pins it (if
    the 3-pin limit is full, show the existing limit toast and leave it saved but
    unpinned).
  - *Snapshot* is the manual path from the start; in Phase 2 Save and Snapshot are
    the same operation, and the rail only shows Pin / Save.
- **No duplicate collections**: if a manual collection with the same normalised name
  exists, or a manual collection already covers ≥ 80 % of the same games (the
  screenshot's "Yakuza Series" with one game falls into the second case), offer
  "Add N games to existing collection" instead of silently creating a second one.
- **Coverage**: the Series section footer shows "IGDB data: X / Y games" when
  incomplete. The existing background pass keeps filling it; an explicit
  "Update series data" action runs the enrichment with visible progress for users who
  do not want to wait for background runs. Expected cost for the screenshot's 1,433
  games: Steam/GOG/Amazon ids resolve 25 per batch (well under the 4 req/s IGDB
  limit), Epic/custom titles need one title lookup each, which is why full coverage
  is a resumable explicit job rather than one blocking pass.
- **Without IGDB** (no key/offline) the section still appears from the heuristic and
  notes that connecting IGDB groups renamed sequels ("Like a Dragon" under "Yakuza")
  and spin-offs correctly. The `title` rule with OR values ("yakuza", "like a
  dragon", "judgment") covers the gap until then.

### 4.4 Access: replace the popup with a Library rail

| Option | What it is | Verdict |
|---|---|---|
| **A. Library rail** | Collapsible left column inside the Library (≥ 1100 px): Smart, Series, Collections with counts; click filters the grid in place. Narrow widths fold it into a drawer opened from the existing Collections control. | **Recommended.** Collections stay a lens on the library; no overlay; matches Steam/Playnite/Lutris. `#collection-root` and the modal editor remain for focused tasks. |
| B. Top-level "Collections" page in the main sidebar | Full page gallery; each collection opens its own page. | Extra navigation between filter and grid; the main sidebar lists places only (`DESIGN_SYSTEM.md` §2). Keep as an optional overview, not the entrance. |
| C. Popover anchored to the tab | Non-dimmed dropdown listing collections. | Still a popup, small target, poor for gamepad; only a reskin. |

Layout (wide window):

```
+------------------+---------------------------------------------------------+
| COLLECTIONS   +  | Tümü  Yüklü  Favoriler  Koleksiyonlar  ★ Yakuza Series  |
| [search…]        | [banner: marker  Yakuza: Like a Dragon · 7 games  …]    |
| SMART            | [active filter chips]                                   |
|  Unplayed  1334  |  +------+  +------+  +------+  +------+                 |
|  Almost       4  |  |cover |  |cover |  |cover |  |cover |                 |
|  Completed   29  |  +------+  +------+  +------+  +------+                 |
| SERIES           |  …                                                      |
|  Yakuza…      7  |                                                         |
| COLLECTIONS      |                                                         |
|  Online       6  |                                                         |
|  Story       87  |                                                         |
|  ★ %100       12 |                                                         |
|  + New collection|                                                         |
+------------------+---------------------------------------------------------+
```

- Clicking a row calls the same `select-col-filter` / `quick-tab` state changes the
  gallery cards use today (`S.activeCollectionId`, `S.epicFilter = "all"`), patched
  in place through `updateLibraryFilterInPlace()`; no full re-render.
- The tab strip, pinned tabs, drag reorder of pins (`MAX_PINNED_COLLECTIONS = 3`
  unchanged for now) and `syncPinnedCollectionTabs()` stay as they are; the rail and
  strip share active state.
- The existing gallery markup becomes the "Manage collections" overview, opened from
  the rail header and Settings → Collections, not from the `Koleksiyonlar` tab.
- Full Screen / gamepad: the shell menu's Collections entry opens the Library with
  the rail focused (or the rail as a couch sheet on narrow widths); every entry uses
  `data-act` with the existing focus engine. Update `focus-engine.test.ts` fixtures
  that reference the gallery.
- Rail list: built-in smart (≤ 6), Series (usually < 20, scrolls inside the rail,
  search filters it), Collections (user count). Rail open state persists in
  `localStorage`; no layout shift on tab switches.

### 4.5 Editor and creation flows

- **New collection** keeps today's deck editor for manual lists.
- **New smart collection** opens the rule builder: name, marker, condition rows
  (field, operator, value multi-select sourced from live library facets), live
  "N games match" list preview, Save. Edit on a smart banner reopens it.
- **Save filters as collection** (from the filter panel / chips) opens the builder
  prefilled from `S.libFilters`.
- **Series actions** as in 4.3: Pin / Save / Snapshot.
- Manual game-picker modal, context menu "Add to collection" and imports are
  unchanged; smart collections have no manual membership rows, so the per-game picker
  lists manual collections only.

---

## 5. Data, IPC and state changes

**Rust — `legendary/collections.rs`**

```rust
pub struct GameCollection {
    pub id: String,
    pub name: String,
    #[serde(default)] pub app_names: Vec<String>,
    #[serde(default)] pub created_at: Option<String>,
    #[serde(default)] pub emoji: Option<String>,
    #[serde(default)] pub kind: CollectionKind,      // manual | smart, default manual
    #[serde(default)] pub rules: Option<serde_json::Value>, // opaque, validated frontend-side
    #[serde(default)] pub source: Option<String>,    // "manual", "import:steam", "series", ...
}
```

- Existing `collections.json` files parse unchanged (`kind` defaults to manual).
- Older builds reading a new file ignore unknown fields: a smart collection shows as
  an empty manual collection. Acceptable downgrade behaviour; no migration.
- `save_collection(id, name, app_names, emoji, kind, rules, source)`; `epic_save_collection`
  gains optional parameters and keeps its old argument names. `epic_set_game_collections`
  skips smart collections. Imports keep producing manual collections. Merge keeps
  the target's kind (manual target + manual source → manual union); deleting a smart
  collection is a plain delete.
- Regenerate `docs/IPC_INDEX.md`; add Rust tests for default-deserialisation,
  round-trip of smart fields, and that a smart collection survives unrelated saves.

**Frontend**

- `src/epic-model.ts`, `src/epic-commands.ts`: new fields and parameters.
- `src/core/state.ts`: `S.gameSeries: Map<string, string[]>`, rail open flag,
  rule-builder draft state, `S.collectionRev` (bumped on save/delete so memoised
  rule/series results refresh alongside `libraryDataRev`).
- New pure modules (unit tested with vitest): `src/core/series.ts`,
  `src/core/collection-rules.ts`.
- New feature modules split out of the 40 KB `collections-view.ts`:
  `collections-rail.ts`, `collection-rule-editor.ts`; gallery/editor stay in
  `collections-view.ts` (keep each file under ~1,000 lines, one-way imports).
- `library-view.ts`: rail mount, `series:` and smart collection ids in
  `libraryFilteredList()`, banner rule chips, rail active-state sync, signature keys.
- `couch-shell.ts` / `focus-engine` fixtures for the Collections entry.
- Locales: new keys in `src/locales/en.json` + 15 translations; `npm.cmd run locales`.
- Styles: rail and rule builder in `src/styles/library.css` / `modals.css` using the
  existing tokens and button/tab components (`DESIGN_SYSTEM.md` §4, §6).

**IGDB — `src-tauri/src/igdb.rs`, `src/igdb.ts`, `src/core/game-ratings.ts`**

- Field list, `IgdbGame.collections`, `IgdbCachedSummary.collections`, schema bump to
  7, `S.gameSeries` hydration. Update existing tests that assert `franchises`.

**Unchanged on purpose**: storage path, cloud-backup/profile file lists, import
merge-by-name, pin storage/limit, manual membership identity rules.

---

## 6. Performance & test plan

- Series groups and smart memberships are memoised per `(libraryDataRev, collectionRev,
  rule hash)`; computed in one pass over unique games, never inside card rendering.
- Hot lookups stay on `summaryOf` / maps; no linear `.find()` across the library.
- Picking a collection patches the filter strip, banner and results in place; it never
  rebuilds the whole view. Rail counts are static between data revisions.
- Series section list is virtualised by simple windowing only if a library yields
  more than ~60 series; rail scrolls inside itself.
- Tests:
  - vitest: `series.test.ts` (IGDB priority, custom sort name override, heuristic
    fallback, dedupe across stores, ≥ 2 gate), `collection-rules.test.ts` (every
    field, AND/OR semantics, memo invalidation), existing collection pin/membership
    tests, focus-engine fixture update.
  - cargo: collections serde defaults/round-trip; `igdb` cached summary carries
    collections; schema bump rejects schema 6.
  - `npm.cmd run build`, `npm.cmd run locales`, `cargo test --manifest-path
    src-tauri/Cargo.toml`.
  - Manual pass: rail click in place, pin/unpin, smart create from filters, snapshot,
    Yakuza series with IGDB on/off, narrow width drawer, Full Screen gamepad, 1,400+
    game library scroll.

---

## 7. Phased delivery

**Phase 1 — Library rail (access)**

Scope: collapsible rail inside Library for smart + manual collections (Series section
placeholder hidden until Phase 2), in-place filtering, narrow-width drawer, "Manage
collections" overview entry from the rail header, Full Screen menu opens rail.
No storage or IPC changes. One commit/shippable build.

Files: `library-view.ts`, new `collections-rail.ts`, `collections-view.ts` (entry
points), `collection-handlers.ts`, `library.css`, `couch-shell.ts`, locales.

**Phase 2 — Series auto-collections (Yakuza)**

Scope: IGDB plural fields + schema bump + `S.gameSeries`; `core/series.ts`; Series
section in rail with `series:` filtering; Pin/Save/Snapshot actions; duplicate-offer
against existing manual collections; coverage footer + explicit "Update series data"
job.

Files: `igdb.rs`, `igdb.ts`, `game-ratings.ts`, `state.ts`, `core/series.ts`,
`collections-rail.ts`, `library-view.ts`, `collection-handlers.ts`, locales, tests.

**Phase 3 — Smart rule collections**

Scope: `kind`/`rules`/`source` in Rust + IPC; `core/collection-rules.ts`; rule builder;
Save filters as collection; banner rule chips; Snapshot; Series Pin/Save now create
smart series collections with an "Auto-update" offer for series collections created in
Phase 2; per-game picker lists manual only.

Files: `legendary/collections.rs`, `ops.rs`, `main.rs`, `epic-commands.ts`,
`epic-model.ts`, `collection-rules.ts`, new `collection-rule-editor.ts`,
`collections-rail.ts`, `library-view.ts`, `library-filters.ts`, locales, tests,
`docs/IPC_INDEX.md`.

**Phase 4 — Polish**

Scope: gallery overview refreshed with Series and smart entries; Settings copy;
changelog entry (player-facing, 2–5 bullets); tips; full locale pass; final QA.

Phases 1 and 2 are independent of Phase 3 and can ship first.

---

## 8. Risks & open questions

1. **IGDB coverage cost.** 1,433 games with many Epic/custom titles need per-title
   lookups; background pass budget (20/run) is too slow for full coverage. The
   explicit "Update series data" job makes it user-triggered and resumable, with
   coverage shown. Decide before Phase 2 whether that job ships in the same phase
   (recommended) or after.
2. **Series labels are IGDB English names** ("Yakuza: Like a Dragon"). Displayed
   as-is; saved series collections can be renamed like any collection. Localised
   series names are out of scope.
3. **IGDB spin-offs and editions.** Series include Judgment, Ishin!, remasters and
   duplicates of owned editions; only owned games appear, and Snapshot/edit covers
   exclusions. Do not try to filter "mainline only".
4. **Series membership after IGDB refetch.** A saved smart series rule matches by
   series name; a game whose IGDB entry is still missing falls back to the heuristic
   name ("yakuza") and will not match until its IGDB data arrives. The coverage
   footer explains the gap; Snapshot freezes current members.
5. **Pin limit.** `MAX_PINNED_COLLECTIONS = 3` stays in Phases 1–3 (tests and UX
   copy depend on it). The rail removes the need for more pinned tabs; raising it is
   a separate decision.
6. **Full Screen layout.** Confirm the rail is usable on a controller in the couch
   shell; fallback is the existing gallery overlay opened from the couch menu,
   desktop rail stays the default.
7. **Downgrade behaviour.** Old builds show smart collections as empty manual lists.
   Accepted; the file stays backward-readable.

---

## 9. References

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
