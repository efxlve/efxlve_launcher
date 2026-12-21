/**
 * Idle warm-up for the game page's metadata cache.
 *
 * The page's sources each have a disk cache in Rust, but a source is only
 * fetched when a page asks for it. On a fresh launch that means the first visit
 * to a game still waits for HLTB, the critic service, the store and IGDB — the
 * same answers that were already fetched on the previous run when the cache was
 * still cold. This pass walks the recently played games once, after the window
 * has gone idle, and fills those caches so the first open is local.
 *
 * Deliberate limits: only the recent list (max eight, limited below), one game
 * at a time, a pause between games, nothing while offline, and a timestamp so a
 * restart does not repeat the whole pass. Opening a page pauses the walk; the
 * player always wins over the prefetch.
 */

import { LIBRARY_RESULTS_EVENT, isTauri } from "../../core/constants";
import { perfMark } from "../../core/perf";
import { S } from "../../core/state";
import { canonicalGameTitle, summaryOf } from "../../core/selectors";
import { achSummaryOf } from "../../core/game-view";
import { scheduleRender } from "../../core/render";
import { applyAchievementEdits } from "../../core/achievement-edits";
import { currentLanguage } from "../../i18n";
import { steamGetAchievements } from "../../steam";
import { fetchAndRenderAchievements, hasLocalAchievementSource, prefetchGamePage, refreshAchievementSummary } from "./drawer-view";

/** Games per pass. Enough to cover the shelf, small enough to stay quiet. */
const PREFETCH_GAMES = 6;
/** Pause between two games so the walk never looks like a burst. */
const PREFETCH_GAP_MS = 900;
/** The pass is repeated after half a day, not on every launch. */
const PREFETCH_TTL_MS = 12 * 60 * 60 * 1000;
const PREFETCH_STAMP_KEY = "efxlve-game-prefetch-at";

let running = false;
let hoverBound = false;
let hoverTimer = 0;
let hoverId = "";
const hoverRequested = new Set<string>();

function idleRun(callback: () => void): void {
  const host = window as Window & { requestIdleCallback?: (cb: () => void) => number };
  if (typeof host.requestIdleCallback === "function") host.requestIdleCallback(callback);
  else window.setTimeout(callback, 6000);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** A game page being open means the user is reading: leave the disk alone. */
function userIsReading(): boolean {
  return Boolean(S.currentModalAppName);
}

async function run(): Promise<void> {
  if (running) return;
  running = true;
  let completed = 0;
  try {
    if (S.offlineMode) return;
    // The first library sync owns the network/disk for its first seconds. A
    // cache warm-up that starts on top of it makes the launcher feel slower,
    // not faster; wait for the pass to settle (up to half a minute).
    for (let i = 0; i < 30; i++) {
      if (!S.epicSyncing && !S.gogSyncing && !S.steamLibrarySyncing) break;
      await sleep(1000);
      if (S.offlineMode || userIsReading()) return;
    }
    const ids = S.epicRecent
      .filter((id) => Boolean(summaryOf(id)?.installed))
      .slice(0, PREFETCH_GAMES);
    // A small library may have an empty recent list: warm the first installed
    // games so the first ever page open is still covered.
    if (ids.length < PREFETCH_GAMES) {
      const installed: Array<{ id: string; installed: boolean }> = [
        ...S.epicSummaries.map((entry) => ({ id: entry.appName, installed: entry.installed })),
        ...S.steamSummaries.map((entry) => ({ id: entry.key, installed: entry.installed })),
        ...S.gogSummaries.map((entry) => ({ id: entry.key, installed: entry.installed })),
        ...S.amazonSummaries.map((entry) => ({ id: entry.key, installed: entry.installed })),
        ...S.itchSummaries.map((entry) => ({ id: entry.key, installed: entry.installed })),
      ];
      for (const entry of installed) {
        if (ids.length >= PREFETCH_GAMES) break;
        if (!entry.installed || S.hiddenGames.has(entry.id)) continue;
        if (!ids.includes(entry.id)) ids.push(entry.id);
      }
    }
    for (const id of ids) {
      if (S.offlineMode || userIsReading()) return;
      await prefetchGamePage(id);
      completed += 1;
      if (S.offlineMode || userIsReading()) return;
      await sleep(PREFETCH_GAP_MS);
    }
    if (completed > 0) {
      localStorage.setItem(PREFETCH_STAMP_KEY, String(Date.now()));
      perfMark(`prefetch:games:${completed}`);
    }
  } finally {
    running = false;
  }
}

/**
 * Warms a card's page after the pointer rests on it. This is the one piece the
 * recent-game pass cannot cover: a library of hundreds of titles, where the
 * player is about to open something that is not in the recent shelf.
 *
 * 700 ms is the line between "reading the grid" and "opening a page"; moving
 * across cards keeps resetting it, so a sweep does not start a request per
 * card. Nothing runs while a page is already open or offline, and one game is
 * warmed at most once per session.
 */
export function initHoverPrefetch(): void {
  if (!isTauri || hoverBound) return;
  hoverBound = true;
  document.addEventListener(
    "pointerover",
    (event) => {
      const card = (event.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-lib-item]");
      const id = card?.dataset.libItem ?? "";
      if (!card || !id || hoverRequested.has(id) || S.offlineMode) return;
      if (hoverId === id) return;
      hoverId = id;
      if (hoverTimer) window.clearTimeout(hoverTimer);
      hoverTimer = window.setTimeout(() => {
        hoverTimer = 0;
        if (hoverId !== id || S.offlineMode || S.currentModalAppName) return;
        hoverRequested.add(id);
        void prefetchGamePage(id);
      }, 700);
    },
    { passive: true },
  );
  document.addEventListener(
    "pointerout",
    (event) => {
      const card = (event.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-lib-item]");
      const id = card?.dataset.libItem ?? "";
      if (!card || id !== hoverId) return;
      const next = event.relatedTarget as Node | null;
      if (next && card.contains(next)) return;
      hoverId = "";
      if (hoverTimer) {
        window.clearTimeout(hoverTimer);
        hoverTimer = 0;
      }
    },
    { passive: true },
  );
}

/**
 * Schedules one idle pass. Safe to call more than once; the timestamp and the
 * `running` flag keep it to one walk per half day.
 */
export function prefetchGamePagesWhenIdle(): void {
  if (!isTauri) return;
  let last = 0;
  try {
    last = Number(localStorage.getItem(PREFETCH_STAMP_KEY) ?? 0) || 0;
  } catch {
    last = 0;
  }
  if (Date.now() - last < PREFETCH_TTL_MS) return;
  // Let the boot library finish and the user's first clicks land first.
  idleRun(() => {
    window.setTimeout(() => void run(), 3000);
  });
}

/** Games whose achievements the idle pass already asked for this session. */
const achRequested = new Set<string>();
/** Cards per pass: one page fills in without a burst of CLI processes. */
const ACH_PREFETCH_GAMES = 12;
const ACH_PREFETCH_GAP_MS = 900;

let achPassRunning = false;
let achPassQueued = false;
let achPassTimer = 0;
let achRetryLeft = 1;
let libraryResultsListening = false;

/**
 * True when a card's achievements are read from the EA App: the card is the EA
 * copy itself, the launcher linked the EA install to a primary copy, or a
 * linked EA row carries the same title. EA reports achievements per game, so
 * these cards never get a row in the bulk summary and have to be asked by name.
 */
function eaBackedAchievements(appName: string, eaTitles: ReadonlySet<string>): boolean {
  if (appName.startsWith("ea::") || S.epicEaSource.has(appName)) return true;
  const title = summaryOf(appName)?.title;
  return Boolean(title && eaTitles.has(canonicalGameTitle(title)));
}

async function runAchievementPass(): Promise<void> {
  if (achPassRunning) {
    // A filter or sort changed the grid while the last card was still being
    // fetched: run once more when this pass finishes instead of dropping it.
    achPassQueued = true;
    return;
  }
  achPassRunning = true;
  try {
    if (S.offlineMode) return;
    // Never walk the grid and fire store lookups while the player is scrolling.
    if (S.view === "library" && document.getElementById("view")?.classList.contains("lib-card-scrolling")) {
      achPassQueued = true;
      return;
    }
    const cards = [...document.querySelectorAll<HTMLElement>("#view [data-lib-item]")];
    const eaTitles = new Set(
      S.companionSummaries
        .filter((game) => game.source === "ea")
        .map((game) => canonicalGameTitle(game.title)),
    );
    const queue: string[] = [];
    for (const card of cards) {
      const id = card.dataset.libItem ?? "";
      if (!id || achRequested.has(id)) continue;
      const ach = achSummaryOf(id);
      const knownSet = Boolean(ach?.supported && ach.total_achievements > 0);
      // The last session's answer paints the card immediately; ask once more
      // in the background so a stale count cannot survive the whole session.
      const needsCacheRefresh = Boolean(ach && S.cachedAchSummaries[id] === ach);
      // Metadata alone gave us the set size, not the player's progress. Those
      // are exactly the covers that used to show a false "0 / N" until the
      // game page was opened. A card with no summary at all still has a store
      // worth asking when that store is the EA App or the installed copy keeps
      // its set locally (EOS log or a Steam API emulator).
      const needsProgress = knownSet && ach?.progress_known === false;
      const needsEaAnswer = !knownSet && eaBackedAchievements(id, eaTitles);
      const needsLocalAnswer =
        !knownSet &&
        !needsEaAnswer &&
        !needsCacheRefresh &&
        (await hasLocalAchievementSource(id));
      if (!needsProgress && !needsEaAnswer && !needsLocalAnswer && !needsCacheRefresh) continue;
      queue.push(id);
      if (queue.length >= ACH_PREFETCH_GAMES) break;
    }
    if (queue.length === 0) {
      // The bulk summary may still be on its way at the first idle slot.
      if (achRetryLeft > 0) {
        achRetryLeft -= 1;
        window.setTimeout(() => void runAchievementPass(), 6000);
      }
      return;
    }
    for (const id of queue) {
      if (S.offlineMode || S.currentModalAppName) return;
      achRequested.add(id);
      await fetchAndRenderAchievements(id).catch(() => undefined);
      await sleep(ACH_PREFETCH_GAP_MS);
    }
    perfMark(`prefetch:achievements:${queue.length}`);
  } finally {
    achPassRunning = false;
    if (achPassQueued) {
      achPassQueued = false;
      window.setTimeout(() => void runAchievementPass(), 800);
    }
  }
}

/**
 * Fills in the achievement chips of the cards the player is actually looking
 * at. The bulk summary only knows progress for games fetched on an earlier
 * visit; this pass asks the stores for the rest, one at a time, after the
 * window is idle. Every launch starts from the first card, so already-known
 * games are skipped and the next page is reached on the next run.
 */
export function prefetchVisibleAchievements(delayMs = 4000): void {
  if (!isTauri) return;
  if (!libraryResultsListening) {
    libraryResultsListening = true;
    // A tab, filter or sort rebuilds the grid; the old cards are gone and the
    // new ones need the same first pass without waiting for a restart.
    window.addEventListener(LIBRARY_RESULTS_EVENT, () => prefetchVisibleAchievements(1200));
  }
  if (achPassTimer) return;
  achPassTimer = window.setTimeout(() => {
    achPassTimer = 0;
    idleRun(() => void runAchievementPass());
  }, delayMs);
}

/* ---------- Profile page ---------- */

/** Games per profile pass. Enough to fill the first shelf, not a Steam burst. */
const PROFILE_ACH_GAMES = 8;
const PROFILE_ACH_GAP_MS = 700;
const PROFILE_ACH_RETRY_MS = 4000;

/** Games this session already asked for from the profile. */
const profileAchRequested = new Set<string>();
let profileAchRunning = false;
let profileAchRetries = 0;

/** A different Steam account must be asked again; the set is per session. */
export function resetProfileAchievementPrefetch(): void {
  profileAchRequested.clear();
  profileAchRetries = 0;
}

/**
 * Warms the Steam rows of the profile. The bulk summary only reads answers that
 * were fetched before, so an uninstalled game whose stats never reached this PC
 * has no row at all. Asking per game paints those rows without opening every
 * page. Bounded like the library pass: a few games, one at a time, nothing
 * while a drawer is open.
 */
export function prefetchProfileAchievements(delayMs = 2500): void {
  if (!isTauri) return;
  window.setTimeout(() => {
    if (S.view === "profile") void runProfileAchievementPass();
  }, delayMs);
}

async function runProfileAchievementPass(): Promise<void> {
  if (profileAchRunning) return;
  profileAchRunning = true;
  try {
    if (S.view !== "profile" || S.offlineMode || S.currentModalAppName) return;
    const queue: string[] = [];
    for (const entry of S.steamSummaries) {
      const key = entry.key;
      if (!key.startsWith("steam::") || S.hiddenGames.has(key) || profileAchRequested.has(key)) continue;
      const ach = achSummaryOf(key);
      // Known progress already paints the card; only a missing or
      // definitions-only answer needs the network.
      if (ach?.supported && ach.progress_known !== false) continue;
      queue.push(key);
      if (queue.length >= PROFILE_ACH_GAMES) break;
    }
    if (queue.length === 0) {
      // The first profile visit can race the owned-games sync.
      if ((S.steamLibrarySyncing || S.steamSummaries.length === 0) && profileAchRetries < 3) {
        profileAchRetries += 1;
        window.setTimeout(() => void runProfileAchievementPass(), PROFILE_ACH_RETRY_MS);
      }
      return;
    }
    profileAchRetries = 0;
    let changed = false;
    for (const key of queue) {
      if (S.view !== "profile" || S.offlineMode || S.currentModalAppName) return;
      profileAchRequested.add(key);
      try {
        const data = await steamGetAchievements(key.slice(7), false, currentLanguage());
        if ((data.total_achievements ?? 0) > 0) {
          applyAchievementEdits(key, data);
          S.loadedAchievements.set(key, data);
          refreshAchievementSummary(key);
          changed = true;
        }
      } catch {
        // Private profile or a transient failure: the card stays as it was.
      }
      await sleep(PROFILE_ACH_GAP_MS);
    }
    // One repaint for the whole pass: a render per game rebuilt every profile
    // card and re-decoded its cover art while the reader was looking at it.
    if (changed && S.view === "profile") scheduleRender();
  } finally {
    profileAchRunning = false;
  }
}
