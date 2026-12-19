/**
 * Loads EA, Ubisoft, Xbox and Battle.net games into the shared library.
 *
 * Installed games show immediately. Linking an account on the Accounts page
 * also brings in the owned games that client has cached. Covers fill in place.
 */

import { listen } from "@tauri-apps/api/event";
import { companionAchievementsSummary, companionLibrary, companionPlaytimes, companionResolveCovers, companionStoreStatus, companionSync, companionToItem, eaContentCheckUpdates, eaDirectStatus, rockstarDirectStatus, ubiDirectCheckUpdates, ubiDirectStatus, xboxGamePassCatalog, xboxServiceStatus, type CompanionGame, type CompanionStore, type UbiDirectUpdate } from "../../companion";
import { clearWideArtCache, rebuildAllGamesMap } from "../../core/selectors";
import { patchLibraryCardDom } from "../../core/game-view";
import { updateBadge } from "../../core/nav";
import { scheduleRender, render, openEpicModal } from "../../core/render";
import { setView, hideStore } from "../store/store-view";
import { loadEpicAchSummaries } from "../../core/achievement-summaries";
import { clearAchievementSummaryCache, rememberAchievementSummary } from "../../core/achievement-cache";
import { S } from "../../core/state";
import { progressToast, toast } from "../../core/toast";
import { currentLanguage, localizeMessage, t } from "../../i18n";
import { pushNotification } from "../notifications/notifications";
import { noteDownloadActivity, noteDownloadFinished, noteDownloadInterrupted } from "../downloads/finish-action";
import type { EpicAchievementSummary } from "../../epic";

const storeIds = new Map<string, string>();
let loginBound = false;

/** Live download/extract toasts for the experimental companion CDN jobs. */
const directProgressToasts = new Map<string, ReturnType<typeof progressToast>>();

function directProgressKey(store: string, id: string): string {
  return `${store}:${id.toLowerCase()}`;
}

function closeDirectProgress(store: string, id: string): void {
  const key = directProgressKey(store, id);
  directProgressToasts.get(key)?.close();
  directProgressToasts.delete(key);
}

/**
 * Marks a companion direct job on its library row. Returns the game-page key
 * and whether the flag actually changed, so callers repaint only on transitions.
 */
function setDirectDownloading(
  store: "rockstar" | "battlenet" | "xbox",
  id: string,
  downloading: boolean,
): { key: string; changed: boolean } {
  const key = `${store}::${id}`;
  const wasActive = S.companionDirectActive.has(key);
  if (downloading) S.companionDirectActive.add(key);
  else S.companionDirectActive.delete(key);
  if (wasActive !== downloading) updateBadge(downloading ? "progress" : "full");
  const row = S.companionSummaries.find((item) => item.key === key);
  let changed = false;
  if (row && row.downloading !== downloading) {
    row.downloading = downloading;
    const mapped = S.allGamesMap.get(key);
    if (mapped && mapped !== row) mapped.downloading = downloading;
    patchLibraryCardDom(key);
    scheduleRender();
    changed = true;
  }
  return { key, changed };
}

function updateDirectProgress(
  store: "rockstar" | "battlenet" | "xbox",
  payload: { id: string; name?: string; phase?: string; doneBytes: number; totalBytes: number },
): void {
  const key = directProgressKey(store, payload.id);
  if (payload.phase === "done") {
    closeDirectProgress(store, payload.id);
    return;
  }
  noteDownloadActivity();
  const { key: appKey, changed } = setDirectDownloading(store, payload.id, true);
  if (changed && S.currentModalAppName === appKey) openEpicModal(appKey, false, false);
  const name = payload.name || payload.id;
  const pct = payload.totalBytes > 0
    ? Math.min(100, Math.max(0, Math.round((payload.doneBytes / payload.totalBytes) * 100)))
    : 0;
  const detail = payload.phase === "extracting"
    ? `${t("compat.extracting")} ${pct}%`
    : payload.phase === "preparing"
      ? t("move.preparing")
      : t("common.downloading", { p: pct });
  const text = `${name} — ${detail}`;
  const existing = directProgressToasts.get(key);
  if (existing) existing.update(text);
  else directProgressToasts.set(key, progressToast(text));
}
let xboxCatalogRequested = false;
let xboxServiceNotified = false;

/**
 * One System-tab row when the Xbox achievement service is off. The bell keeps
 * it until the player reads or dismisses it; a session only adds it once so a
 * rescan cannot resurrect a dismissed warning.
 */
function notifyXboxService(status: import("../../companion").XboxServiceStatus): void {
  if (xboxServiceNotified || !status.supported || !status.needsAttention) return;
  xboxServiceNotified = true;
  pushNotification({
    kind: "info",
    title: t("xbox.serviceTitle"),
    body: t("xbox.serviceShort", { service: status.displayName }),
    action: "xbox-open-services",
    actionLabel: t("xbox.serviceOpen"),
  });
}

/**
 * Fetches the public Game Pass list once per session when an uninstalled Xbox
 * game needs it, then re-reads the access flags. The first fetch can take half
 * a minute; the library is already painted when it lands.
 */
function refreshXboxCatalog(games: CompanionGame[]): void {
  if (xboxCatalogRequested || S.offlineMode) return;
  if (!games.some((g) => g.store === "xbox" && !g.installed && !g.gamePassChecked)) return;
  xboxCatalogRequested = true;
  void xboxGamePassCatalog()
    .then((titles) => {
      if (titles.length) void loadCompanionLibrary();
    })
    .catch(() => {});
}

/** The store's own numeric id for a library row, when the store reports one. */
export function companionStoreId(appName: string): string {
  return storeIds.get(appName) || "";
}

function bindCompanionLogin(): void {
  if (loginBound) return;
  loginBound = true;
  void listen("companion-signed-in", () => {
    // The previous session's per-game counts belong to the old account.
    clearAchievementSummaryCache();
    S.companionAchSummaries = {};
    void loadCompanionLibrary().then(() => {
      setView("library");
      render();
    });
    // A fresh link also brings new achievement sets (Ubisoft reads its cache).
    void loadEpicAchSummaries(true);
  });
  void listen<string>("companion-signin-failed", (event) => {
    // The store child sits above the toast layer, so close it first.
    hideStore();
    render();
    toast(String(event.payload), "err");
  });
  void listen("companion-store-changed", () => {
    void loadCompanionLibrary();
  });
  void listen<{ id: string; name?: string; phase?: string; doneBytes: number; totalBytes: number }>("rockstar-direct-progress", (event) => {
    updateDirectProgress("rockstar", event.payload);
  });
  void listen<{ id: string; name?: string; installDir?: string; version?: string }>("rockstar-direct-done", (event) => {
    noteDownloadFinished();
    const appKey = setDirectDownloading("rockstar", event.payload.id, false).key;
    closeDirectProgress("rockstar", event.payload.id);
    toast(t("rockstar.installDone", { a1: event.payload.name || event.payload.id }), "ok");
    void loadCompanionLibrary().finally(() => {
      if (S.currentModalAppName === appKey) openEpicModal(appKey, false, false);
    });
  });
  void listen<{ id: string; error?: string }>("rockstar-direct-failed", (event) => {
    noteDownloadInterrupted();
    const appKey = setDirectDownloading("rockstar", event.payload.id, false).key;
    closeDirectProgress("rockstar", event.payload.id);
    const reason = event.payload.error || "";
    toast(
      reason === "cancelled"
        ? t("rockstar.installCancelled")
        : t("rockstar.installFailed", { a1: event.payload.id, a2: localizeMessage(reason) }),
      "err",
    );
    void loadCompanionLibrary().finally(() => {
      if (S.currentModalAppName === appKey) openEpicModal(appKey, false, false);
    });
  });
  void listen<{ id: string; name?: string; phase?: string; doneBytes: number; totalBytes: number }>("battlenet-direct-progress", (event) => {
    updateDirectProgress("battlenet", event.payload);
  });
  void listen<{ id: string; name?: string; installDir?: string; version?: string }>("battlenet-direct-done", (event) => {
    noteDownloadFinished();
    const appKey = setDirectDownloading("battlenet", event.payload.id, false).key;
    closeDirectProgress("battlenet", event.payload.id);
    toast(t("battlenet.installDone", { a1: event.payload.name || event.payload.id }), "ok");
    void loadCompanionLibrary().finally(() => {
      if (S.currentModalAppName === appKey) openEpicModal(appKey, false, false);
    });
  });
  void listen<{ id: string; error?: string }>("battlenet-direct-failed", (event) => {
    noteDownloadInterrupted();
    const appKey = setDirectDownloading("battlenet", event.payload.id, false).key;
    closeDirectProgress("battlenet", event.payload.id);
    const reason = event.payload.error || "";
    toast(
      reason === "cancelled"
        ? t("battlenet.installCancelled")
        : t("battlenet.installFailed", { a1: event.payload.id, a2: localizeMessage(reason) }),
      "err",
    );
    void loadCompanionLibrary().finally(() => {
      if (S.currentModalAppName === appKey) openEpicModal(appKey, false, false);
    });
  });
  void listen<{ id: string; name?: string; doneBytes: number; totalBytes: number }>("xbox-direct-progress", (event) => {
    updateDirectProgress("xbox", event.payload);
  });
  void listen<{ id: string; name?: string; filePath?: string; bytes?: number }>("xbox-direct-done", (event) => {
    noteDownloadFinished();
    const appKey = setDirectDownloading("xbox", event.payload.id, false).key;
    closeDirectProgress("xbox", event.payload.id);
    toast(t("xbox.packageDone", { a1: event.payload.name || event.payload.id }), "ok");
    if (S.currentModalAppName === appKey) openEpicModal(appKey, false, false);
  });
  void listen<{ id: string; error?: string }>("xbox-direct-failed", (event) => {
    noteDownloadInterrupted();
    const appKey = setDirectDownloading("xbox", event.payload.id, false).key;
    closeDirectProgress("xbox", event.payload.id);
    const reason = event.payload.error || "";
    toast(
      reason === "cancelled"
        ? t("xbox.packageCancelled")
        : t("xbox.packageFailed", { a1: event.payload.id, a2: localizeMessage(reason) }),
      "err",
    );
    if (S.currentModalAppName === appKey) openEpicModal(appKey, false, false);
  });
  // A boot pass that ran while Windows reported no connection leaves covers
  // unresolved. Misses are per pass, so a retry is all it takes once the
  // network is back.
  window.addEventListener("online", () => {
    void fillCompanionCovers();
  });
}

/**
 * Re-reads the Xbox titles and the Store's owned products, so a purchase made
 * in the Microsoft Store reaches the library without a restart.
 */
export async function syncXboxOwned(): Promise<void> {
  if (S.offlineMode) return;
  try {
    const report = await companionSync("xbox");
    if (report.updated) await loadCompanionLibrary();
  } catch {
    // Signed out or offline: the cached list stays.
  }
}

/**
 * One refresh of the Ubisoft owned catalog. Returns true when the list changed
 * or the session expired and the account row now needs Sign In. A dead ticket
 * with Ubisoft Connect installed is reported as `needsLogin` by the backend so
 * the Accounts card offers the store sign-in instead of failing silently.
 */
export async function syncUbisoftOwned(): Promise<boolean> {
  if (S.offlineMode || !S.ubiDirectEnabled) return false;
  try {
    const report = await companionSync("ubisoft");
    if (report.needsLogin) {
      // The sealed session is missing or expired: tell the user where to fix it.
      toast("@t:accounts.ubiSessionExpired", "err");
    }
    return report.updated || report.needsLogin;
  } catch {
    // Offline or signed out: the cards keep the cached list.
    return false;
  }
}

/**
 * One refresh of the Rockstar owned catalogue. Returns true when the list or
 * the sign-in flag changed so the caller can repaint the rows.
 */
export async function syncRockstarOwned(): Promise<boolean> {
  if (S.offlineMode) return false;
  try {
    const report = await companionSync("rockstar");
    if (report.needsLogin) toast(t("accounts.rockstarSessionExpired"), "err");
    return report.updated || report.needsLogin;
  } catch {
    // Offline or signed out: the cards keep the cached list.
    return false;
  }
}

/**
 * One background refresh of the accounts that support it. Ubisoft and EA keep
 * a sealed session, so buying a game elsewhere shows up without signing in
 * again.
 */
export async function syncCompanionAccounts(): Promise<void> {
  // Offline mode: the cards keep the cached list, the sessions stay untouched.
  if (S.offlineMode) return;
  let changed = await syncUbisoftOwned();
  try {
    const report = await companionSync("ea");
    if (report.needsLogin) toast("@t:accounts.eaSessionExpired", "err");
    if (report.updated || report.needsLogin) changed = true;
  } catch {
    // Not linked or offline: the cached list stays.
  }
  try {
    const report = await companionSync("xbox");
    if (report.needsLogin) toast("@t:accounts.xboxSessionExpired", "err");
    if (report.updated || report.needsLogin) changed = true;
  } catch {
    // Not linked or offline: the cached list stays.
  }
  if (await syncRockstarOwned()) changed = true;
  if (changed) await loadCompanionLibrary();
}

async function loadCompanionLibraryOnce(): Promise<void> {
  bindCompanionLogin();
  try {
    const [games, status, eaDirect, ubiDirectState, xboxService, rockstarDirect] = await Promise.all([
      companionLibrary(),
      companionStoreStatus().catch(() => []),
      // The install button decides between our dialog and the EA App; load the
      // opt-in at boot instead of waiting for the Settings page to be opened.
      eaDirectStatus().catch(() => null),
      // Keep the Ubisoft install mode in sync with the backend setting.
      ubiDirectStatus().catch(() => null),
      // One registry read; the Xbox card warns only when the service is off.
      xboxServiceStatus().catch(() => null),
      // Rockstar CDN downloads are opt-in/experimental and off by default.
      rockstarDirectStatus().catch(() => null),
    ]);
    if (rockstarDirect) S.rockstarDirectEnabled = rockstarDirect.enabled;
    if (eaDirect) {
      S.eaDirectEnabled = eaDirect.enabled;
      S.eaDirectLastError = eaDirect.lastError;
    }
    if (ubiDirectState) {
      S.ubiDirectEnabled = ubiDirectState.enabled;
    }
    if (xboxService) {
      // The service only matters to someone with Store titles or a linked
      // Xbox account; keep the notice away from everyone else.
      const hasXbox =
        games.some((game) => game.store === "xbox") ||
        status.some((row) => row.store === "xbox" && (row.linked || row.gameCount > 0));
      if (hasXbox) {
        S.xboxService = xboxService;
        notifyXboxService(xboxService);
      }
    }
    // Xbox reports per-game achievements and gamerscore with the title
    // history; keep that bulk progress in the shared achievement map so the
    // profile and library rows can read it without a network round trip.
    const summaries: Record<string, EpicAchievementSummary> = {};
    for (const g of games) {
      if (g.achievementsTotal > 0) {
        const key = `${g.store}::${g.id}`;
        const previous = S.companionAchSummaries[key];
        // The title history reports a zero unlocked count once a title has
        // progress. Keep the last service-backed row instead of persisting a
        // false zero; the paged pass below replaces it with the live answer.
        if (previous && previous.user_unlocked > 0 && g.achievementsUnlocked === 0) {
          summaries[key] = previous;
          continue;
        }
        summaries[key] = {
          app_name: key,
          user_unlocked: g.achievementsUnlocked,
          total_achievements: g.achievementsTotal,
          user_xp: g.achievementsXp,
          total_xp: g.achievementsTotalXp,
          is_platinum: g.store !== "xbox" && g.achievementsUnlocked >= g.achievementsTotal,
          is_mythic: g.isMythic,
          supported: true,
          // The title history zeroes the unlocked count once a title has
          // progress. A zero is not trustworthy until the paged pass answers.
          progress_known: g.achievementsUnlocked > 0,
        };
      }
    }
    // The title history zeroes its Xbox totals once a title has progress;
    // keep the last service-backed numbers until the fresh pass lands so the
    // cards never flash back to zero during a reload.
    for (const [key, summary] of Object.entries(S.companionAchSummaries)) {
      if (key.startsWith("xbox::") && !summaries[key]) summaries[key] = summary;
    }
    S.companionAchSummaries = summaries;
    // A background check may already know this install has a newer build; the
    // row is mapped with the flag so the library renders its Update state once.
    for (const g of games) {
      if (g.store === "ea") g.updateAvailable = Boolean(S.eaContentUpdates[g.id]);
      if (g.store === "ubisoft" && g.installed) {
        g.updateAvailable = Boolean(
          matchingUbiUpdate({ id: g.id, installPath: g.installPath, storeId: g.storeId }),
        );
      }
    }
    S.companionSummaries = games.map(companionToItem);
    S.companionStatus = status;
    storeIds.clear();
    for (const g of games) {
      if (g.storeId) storeIds.set(`${g.store}::${g.id}`, g.storeId);
    }
    refreshXboxCatalog(games);
  } catch {
    // A transient read/session error must not erase the cards the user already
    // has. An actual unlink answers with an empty list, which is handled above.
  }
  rebuildAllGamesMap();
  S.libraryDataRev++;
  updateBadge();
  scheduleRender();
  scheduleCompanionFills();
}

/** Matches a Ubisoft library row against a pending CDN update record. */
function matchingUbiUpdate(game: { id: string; installPath?: string | null; storeId?: string | null; key?: string }): UbiDirectUpdate | undefined {
  const storeId = game.storeId || (game.key ? companionStoreId(game.key) : "");
  const pathLow = (game.installPath || "").toLowerCase();
  for (const update of Object.values(S.ubiDirectUpdates)) {
    if (pathLow && update.installDir.toLowerCase() === pathLow) return update;
    if (storeId && String(update.productId) === storeId) return update;
    if (String(update.productId) === game.id || (update.uplayId > 0 && String(update.uplayId) === game.id)) {
      return update;
    }
  }
  return undefined;
}

/** Clears a pending Ubisoft update flag once a CDN install/update finishes. */
export function clearUbiDirectUpdate(productId: number): void {
  if (S.ubiDirectUpdates[productId]) {
    delete S.ubiDirectUpdates[productId];
  }
  let changed = false;
  for (const row of S.companionSummaries) {
    if (row.source !== "ubisoft" || !row.updateAvailable) continue;
    const storeId = companionStoreId(row.key);
    if (storeId === String(productId) || row.id === String(productId) || !matchingUbiUpdate(row)) {
      row.updateAvailable = false;
      const mapped = S.allGamesMap.get(row.key);
      if (mapped && mapped !== row) mapped.updateAvailable = false;
      changed = true;
    }
  }
  if (changed) {
    S.libraryDataRev++;
    updateBadge();
    scheduleRender();
  }
}

/**
 * One background pass over launcher-managed EA installs. It asks the content
 * service for each live build and marks the library rows that are behind; the
 * download itself still starts from the Update button. EA anti-cheat titles
 * are skipped by the backend because their updates stay on the EA App.
 */
let eaUpdatesChecked = false;
async function fillEaUpdates(): Promise<void> {
  if (eaUpdatesChecked || S.offlineMode || !S.eaDirectEnabled) return;
  if (!S.companionSummaries.some((game) => game.source === "ea" && game.installed)) return;
  eaUpdatesChecked = true;
  try {
    const updates = await eaContentCheckUpdates();
    if (updates.length === 0) return;
    S.eaContentUpdates = {};
    for (const update of updates) S.eaContentUpdates[update.id] = update;
    let changed = false;
    for (const row of S.companionSummaries) {
      if (row.source !== "ea") continue;
      const next = Boolean(S.eaContentUpdates[row.id]);
      if (row.updateAvailable === next) continue;
      row.updateAvailable = next;
      changed = true;
    }
    if (changed) {
      rebuildAllGamesMap();
      S.libraryDataRev++;
      updateBadge();
      scheduleRender();
    }
  } catch {
    // Signed out, offline or a transient service answer: keep the cards as is.
  }
}

/**
 * One background pass over launcher-managed Ubisoft installs. Skipped when
 * CDN downloads are off or Ubisoft Connect is running so Demux never kicks the
 * client out; marks outdated installs so Library, Game Page and Downloads show
 * an Update action.
 */
let ubiUpdatesChecked = false;
let ubiUpdatesRetry: number | null = null;
function retryUbiUpdatesLater(): void {
  if (ubiUpdatesRetry !== null) return;
  ubiUpdatesRetry = window.setTimeout(() => {
    ubiUpdatesRetry = null;
    void fillUbiUpdates();
  }, 5 * 60_000);
}
async function fillUbiUpdates(): Promise<void> {
  if (ubiUpdatesChecked || S.offlineMode || !S.ubiDirectEnabled) return;
  if (!S.companionSummaries.some((game) => game.source === "ubisoft" && game.installed)) return;
  try {
    const updates = await ubiDirectCheckUpdates();
    // null means the backend skipped the check (Connect running, CDN transfer
    // active or option off). Keep existing flags and try again later.
    if (updates === null) {
      retryUbiUpdatesLater();
      return;
    }
    ubiUpdatesChecked = true;
    S.ubiDirectUpdates = {};
    for (const update of updates) S.ubiDirectUpdates[update.productId] = update;
    let changed = false;
    for (const row of S.companionSummaries) {
      if (row.source !== "ubisoft" || !row.installed) continue;
      const next = Boolean(matchingUbiUpdate(row));
      if (row.updateAvailable === next) continue;
      row.updateAvailable = next;
      changed = true;
    }
    if (changed) {
      rebuildAllGamesMap();
      S.libraryDataRev++;
      updateBadge();
      scheduleRender();
    }
  } catch {
    // Signed out, transient service error or offline: keep the cards as is
    // and retry instead of latching the pass for the whole session.
    retryUbiUpdatesLater();
  }
}

/**
 * Cover resolution, store playtime and the paged Xbox achievement pass are all
 * network-heavy. The client catalog already paints the cards, so these run
 * after the window goes idle instead of competing with the first library pass.
 */
let companionFillsScheduled = false;

function scheduleCompanionFills(): void {
  if (companionFillsScheduled) return;
  companionFillsScheduled = true;
  const run = (): void => {
    companionFillsScheduled = false;
    void fillCompanionCovers();
    void fillCompanionPlaytime();
    void fillXboxAchievements();
    void fillEaUpdates();
    void fillUbiUpdates();
  };
  const idleHost = window as Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  };
  if (typeof idleHost.requestIdleCallback === "function") {
    idleHost.requestIdleCallback(run, { timeout: 5000 });
  } else {
    window.setTimeout(run, 2000);
  }
}

let companionLibraryInFlight: Promise<void> | null = null;

/**
 * The boot pass, a store change and a finished sign-in can overlap. The second
 * caller waits for the list already being read instead of starting the whole
 * scan (and its cover/playtime follow-ups) again.
 */
export function loadCompanionLibrary(): Promise<void> {
  if (companionLibraryInFlight) return companionLibraryInFlight;
  companionLibraryInFlight = loadCompanionLibraryOnce().finally(() => {
    companionLibraryInFlight = null;
  });
  return companionLibraryInFlight;
}

/**
 * Xbox answers achievements per title, so the whole-account summary is a
 * separate paged pass; merge it when it lands and repaint the open lists.
 */
let xboxAchBusy = false;
async function fillXboxAchievements(): Promise<void> {
  if (xboxAchBusy) return;
  xboxAchBusy = true;
  try {
    const summary = await companionAchievementsSummary("xbox", currentLanguage());
    let changed = false;
    for (const [key, row] of Object.entries(summary)) {
      if (!row.supported || row.total_achievements <= 0) continue;
      const current = S.companionAchSummaries[key];
      if (
        current &&
        current.user_unlocked === row.user_unlocked &&
        current.total_achievements === row.total_achievements &&
        current.user_xp === row.user_xp &&
        current.total_xp === row.total_xp &&
        current.is_mythic === row.is_mythic &&
        current.progress_known === row.progress_known
      ) {
        continue;
      }
      S.companionAchSummaries[key] = row;
      rememberAchievementSummary(key, row);
      changed = true;
    }
    if (changed) {
      S.libraryDataRev++;
      if (S.view === "library" || S.view === "profile") scheduleRender();
    }
  } catch {
    // Signed out or offline: the title-history numbers stay.
  } finally {
    xboxAchBusy = false;
  }
}

/** Playtime from the store service (Ubisoft) or the local session cache,
 * merged into the shared playtime map. */
let playtimeBusy = false;
async function fillCompanionPlaytime(): Promise<void> {
  if (playtimeBusy) return;
  const stores = new Set(S.companionSummaries.map((g) => g.source));
  if (stores.size === 0) return;
  playtimeBusy = true;
  try {
    let changed = false;
    let changedCurrent = false;
    for (const store of stores) {
      let rows;
      try {
        rows = await companionPlaytimes(store as CompanionStore);
      } catch {
        // Signed out or offline: that store's columns stay empty.
        continue;
      }
      for (const row of rows) {
        // Rows carry the client's own id; the library key is `<store>::<id>`.
        const key = `${store}::${row.id}`;
        const existing = S.playtimeMap.get(key);
        if (!existing || existing.total_seconds !== row.totalSeconds) {
          S.playtimeMap.set(key, {
            total_seconds: row.totalSeconds,
            session_count: existing?.session_count ?? 0,
            last_played_timestamp: existing?.last_played_timestamp,
            last_played: existing?.last_played,
            sessions: existing?.sessions,
          });
          changed = true;
          if (S.currentModalAppName === key) changedCurrent = true;
        }
      }
    }
    if (changed) {
      scheduleRender();
      // The game page paints TIME from the map; refresh the open one in place.
      if (changedCurrent && S.currentModalAppName) openEpicModal(S.currentModalAppName, false, false);
    }
  } finally {
    playtimeBusy = false;
  }
}

/**
 * One cover pass at a time: a store change and the online retry can fire
 * together, and two passes would resolve the same games twice.
 */
let coverFillBusy = false;

async function fillCompanionCovers(): Promise<void> {
  if (coverFillBusy || S.offlineMode) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  coverFillBusy = true;
  try {
    await resolveMissingCovers();
  } finally {
    coverFillBusy = false;
  }
}

async function resolveMissingCovers(): Promise<void> {
  // Resolve art and the studio when either is missing: a missing wide hero
  // would leave the game page stretching the portrait cover. The resolver
  // answers up to 48 queries per call, so drain the list in bounded rounds.
  // The misses stay local to this pass: a boot while the network is down must
  // not keep a game unresolved for the rest of the session.
  const coverMisses = new Set<string>();
  for (let round = 0; round < 6; round++) {
    const missing = S.companionSummaries.filter((g) => (!g.coverUrl || !g.heroUrl || !g.developer) && !coverMisses.has(g.key));
    if (missing.length === 0) return;
    const batch = missing.slice(0, 48);
    let hits;
    try {
      hits = await companionResolveCovers(batch.map((g) => ({
        store: g.source,
        id: g.id,
        name: g.title,
        storeId: storeIds.get(g.key) || "",
        cover: g.coverUrl || "",
      })));
    } catch {
      return;
    }
    const hitKeys = new Set(hits.filter((h) => h.coverUrl || h.heroUrl || h.developer).map((h) => `${h.store}::${h.id}`));
    for (const g of batch) {
      if (!hitKeys.has(g.key)) coverMisses.add(g.key);
    }
    let changed = false;
    let changedCurrent = false;
    let developerChanged = false;
    for (const hit of hits) {
      if (!hit.coverUrl && !hit.heroUrl && !hit.developer) continue;
      const key = `${hit.store}::${hit.id}`;
      const item = S.companionSummaries.find((g) => g.key === key);
      if (!item) continue;
      // Never downgrade art or a studio the client catalog already provided.
      let touched = false;
      if (!item.coverUrl && hit.coverUrl) {
        item.coverUrl = hit.coverUrl;
        touched = true;
      }
      if (!item.heroUrl && hit.heroUrl) {
        item.heroUrl = hit.heroUrl;
        touched = true;
      }
      if (!item.developer && hit.developer) {
        item.developer = hit.developer;
        touched = true;
        developerChanged = true;
      }
      if (!touched) continue;
      changed = true;
      if (hit.coverUrl) {
        clearWideArtCache(key);
        patchCompanionCover(key, hit.coverUrl);
      }
      if (S.currentModalAppName === key) changedCurrent = true;
    }
    if (!changed) return;
    rebuildAllGamesMap();
    if (developerChanged) {
      S.libraryDataRev++;
      scheduleRender();
    }
    if (changedCurrent && S.currentModalAppName) openEpicModal(S.currentModalAppName, false, false);
  }
}

function patchCompanionCover(key: string, url: string): void {
  const safe = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(key) : key.replace(/"/g, "");
  document.querySelectorAll<HTMLElement>(`[data-lib-item="${safe}"] [data-card-art]`).forEach((art) => {
    const img = art.querySelector("img");
    if (img) {
      img.src = url;
      return;
    }
    const ph = art.querySelector(".pcover");
    if (!ph) return;
    const next = document.createElement("img");
    next.alt = "";
    next.decoding = "async";
    next.src = url;
    ph.replaceWith(next);
  });
}
