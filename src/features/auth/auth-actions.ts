/**
 * Epic account lifecycle and library synchronization.
 *
 * Boots the Legendary binary, hydrates the library from the instant disk cache,
 * runs background sync, and handles progressive login, import, and logout.
 */

import { isTauri } from "../../core/constants";
import { loadEpicResumableDownloads, refreshUpdates, resumePendingEpicDownload } from "../../core/epic-actions";
import { loadEpicAchSummaries, clearEpicAchievementMemory } from "../../core/achievement-summaries";
import { clearEpicAchievementSummaryCache } from "../../core/achievement-cache";
import { clearAchievementAnswer } from "../../core/achievement-answer";
import { syncUncachedLibraryIgdb } from "../../core/game-ratings";
import { clearProfileSnapshot } from "../../core/profile-snapshot";
import {
  clearEpicPlaytimesInMemory,
  reloadEpicPlaytimes,
  syncEpicServerPlaytimes,
} from "../../core/epic-playtime";
import { pruneRecent } from "../../core/recent";
import { closeAllModals, render, scheduleRender } from "../../core/render";
import { setEpicGamesRaw, setEpicSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { localizeMessage, t } from "../../i18n";
import { primeVisibleCovers } from "../library/library-view";
import {
  epicCachedLibrary,
  epicEnsureBinary,
  epicGetSavedAccounts,
  epicGetSteamGridKey,
  epicImportEgl,
  epicImportEglCollections,
  epicListGames,
  epicListInstalled,
  epicListSkipped,
  epicLoginWithCode,
  epicLogout,
  epicSetScreenshotHotkey,
  epicSetupStatus,
  isNotAuth,
  summarize,
  type CachedLibrary,
} from "../../epic";
import { loadEpicCollections } from "../collections/collections-view";
import { updateAuthProgressUi } from "../accounts/accounts-view";
import { invalidatePlayerProfileLoad, loadPlayerProfile } from "../store/store-view";
import { loadSharedLibrary } from "../library/shared-library";
import { perfMark } from "../../core/perf";
import { blockedOffline, offlineReady } from "../../core/offline";

export async function bootEpic(): Promise<void> {
  if (!isTauri || S.epicBooted) return;
  S.epicBooted = true;
  void epicGetSteamGridKey().then((k) => { S.steamGridApiKey = k; }).catch(() => {});
  if (S.screenshotHotkey && S.screenshotHotkey > 0) {
    void epicSetScreenshotHotkey(S.screenshotHotkey).catch(() => {});
  }
  await refreshEpic();
}

export async function refreshEpic(forceSync = false): Promise<void> {
  if (!isTauri) {
    render();
    return;
  }
  // Account switch already painted a loading line. "checking" would hide it
  // behind a blank skeleton until the snapshot (or the full list) returns.
  if (!forceSync) {
    S.epicPhase = "checking";
    S.epicError = "";
    S.epicBusyMsg = "";
    S.epicSyncNote = "";
    render();
  } else {
    S.epicError = "";
    S.epicBusyMsg = "";
  }
  try {
    // Both are independent disk reads, so they travel together: fetching the setup
    // status first and the library after it added a full round trip to every launch.
    const [setup, cached] = await Promise.all([epicSetupStatus(), epicCachedLibrary()]);
    perfMark("library:epic-data");
    S.setupInfo = setup;
    if (setup.needsDownload) {
      S.epicPhase = "setup";
      render();
      return;
    }
    S.epicSkippedCount = cached.skipped.length;
    if (!cached.account) {
      S.epicAccount = "";
      clearEpicPlaytimesInMemory();
      S.epicPhase = "login";
      render();
      return;
    }
    S.epicAccount = cached.account;
    if (cached.accountId) S.epicAccountId = cached.accountId;
    if (cached.collections && Array.isArray(cached.collections)) {
      S.epicCollections = cached.collections;
      S.libraryDataRev++;
    }
    setEpicSummaries(summarize(cached.games, cached.installed, cached.skipped));
    pruneRecent();
    setEpicGamesRaw(cached.games);
    S.epicPhase = "library";
    void syncUncachedLibraryIgdb(1500);
    if (forceSync) S.epicSyncing = true;
    // Paint the first grid from the disk image cache; cache misses keep their
    // store URL and are fetched by the browser as before.
    await primeVisibleCovers();
    render();
    perfMark("library:epic-cached");
    // Achievement summaries wait until the list finishes. Starting them now
    // competes with that list on a large account.
    if (!forceSync) void loadEpicAchSummaries();
    void loadEpicCollections();
    void refreshUpdates();
    void reloadEpicPlaytimes();
    void syncEpicLibrary(false, forceSync);
    // The partial-file records are local, so they load even offline. Online
    // boot also restarts the pending transfer and adopts the restored queue.
    if (!S.offlineMode) void resumePendingEpicDownload();
    else void loadEpicResumableDownloads();
  } catch (e) {
    S.epicPhase = "error";
    S.epicError = localizeMessage(String(e));
    render();
  }
}

/** Bumps when a newer library sync should discard an in-flight one. */
let librarySyncGen = 0;

/** Background sync. `force` starts a new pass even if one is already running. */
export async function syncEpicLibrary(manual: boolean, force = false): Promise<void> {
  if (!isTauri) return;
  // The stored offline flag resolves during the first paint; waiting for it
  // here is what keeps an offline start from touching the Epic API at all.
  await offlineReady();
  // Offline mode means the disk cache is the library: no Epic API call at all.
  if (S.offlineMode) {
    if (manual) blockedOffline(t("net.whatSync"));
    S.epicSyncNote = t("lib.offlineMode");
    return;
  }
  if (S.epicSyncing && !force) {
    // The first read after connecting fetches the owned list and every game's
    // metadata. It can run for minutes, and this guard used to answer the
    // refresh button with silence, which reads as a dead button.
    if (manual) {
      toast(t("lib.syncRunning"), "ok");
      if (S.view === "library") render();
    }
    return;
  }
  const gen = ++librarySyncGen;
  S.epicSyncing = true;
  if (manual) {
    S.epicBusyMsg = t("lib.syncing");
    if (S.view === "library") render();
  }
  try {
    const [egames, einstalled, eskipped] = await Promise.all([
      epicListGames(),
      epicListInstalled(),
      epicListSkipped(),
    ]);
    if (gen !== librarySyncGen) return;
    setEpicSummaries(summarize(egames, einstalled, eskipped));
    pruneRecent();
    setEpicGamesRaw(egames);
    S.epicSkippedCount = eskipped.length;
    S.epicLibraryRead = true;
    // New games from the full list may still lack IGDB metadata; the automatic
    // pass waits for the sync flags to clear and fills the gaps in the background.
    void syncUncachedLibraryIgdb(1200);
    S.epicSyncNote = "";
    S.epicBusyMsg = "";
    void loadEpicAchSummaries(manual);
    void refreshUpdates();
    // The full list may include games missing from the instant snapshot, so
    // refresh the Epic playtime merge once it is in memory.
    void syncEpicServerPlaytimes();
    if (manual) {
      try {
        const imported = await epicImportEglCollections();
        // An import that found no launcher categories answers with an empty
        // list; replacing the state with it hid every collection until the
        // next read from disk. Keep the current list and re-read the file.
        if (imported && imported.length > 0) {
          S.epicCollections = imported;
          S.libraryDataRev++;
        } else {
          void loadEpicCollections();
        }
      } catch {
        void loadEpicCollections();
      }
      toast(t("lib.updated"), "ok");
    } else {
      void loadEpicCollections();
    }
  } catch (e) {
    if (gen !== librarySyncGen) return;
    if (isNotAuth(e)) {
      // The session is gone, so the library page switches to the sign-in state;
      // a stale "sync failed" note would only explain the wrong thing.
      S.epicPhase = "login";
      S.epicSyncNote = "";
    } else {
      S.epicSyncNote = t("lib.offlineCache");
    }
  } finally {
    if (gen === librarySyncGen) {
      S.epicSyncing = false;
      S.epicBusyMsg = "";
      perfMark("library:epic-sync");
      if (S.view === "library" || S.view === "profile" || S.view === "accounts" || S.view === "settings") {
        scheduleRender();
      }
    }
  }
}

export async function epicDownload(): Promise<void> {
  if (S.epicBusy) return;
  S.epicBusy = "download";
  S.setupProgress = 0;
  render();
  try {
    await epicEnsureBinary();
    toast(t("auth.legendaryReady"), "ok");
    await refreshEpic();
  } catch (e) {
    toast(t("auth.downloadFailed", { msg: localizeMessage(String(e)) }), "err");
  } finally {
    S.epicBusy = "";
    S.setupProgress = null;
    if (S.view === "library") render();
  }
}

/** Extract authorizationCode value from raw string, quotes, full JSON response, or redirect URL. */
export function extractAuthCode(raw: string): string {
  let trimmed = raw.trim();
  if (!trimmed) return "";

  // Strip leading/trailing wrapping quotes
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }

  // 1. If user pasted the whole JSON response from the browser
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed) {
      if (typeof parsed.authorizationCode === "string" && parsed.authorizationCode.trim()) {
        return parsed.authorizationCode.trim();
      }
      if (typeof parsed.redirectUrl === "string") {
        const urlMatch = parsed.redirectUrl.match(/[?&]code=([a-zA-Z0-9_-]+)/);
        if (urlMatch && urlMatch[1]) return urlMatch[1].trim();
      }
    }
  } catch {
    // Not valid JSON, continue to regex extractors
  }

  // 2. If user pasted the full redirectUrl or address bar with ?code= or &code=
  const urlParamMatch = trimmed.match(/[?&]code=([a-zA-Z0-9_-]+)/i);
  if (urlParamMatch && urlParamMatch[1]) {
    return urlParamMatch[1].trim();
  }

  // 3. Regex matching for "authorizationCode": "..." inside partial JSON copy-pastes
  const jsonCodeMatch = trimmed.match(/"?authorizationCode"?\s*[:=]\s*"?([a-zA-Z0-9_-]+)"?/i);
  if (jsonCodeMatch && jsonCodeMatch[1]) {
    return jsonCodeMatch[1].trim();
  }

  // 4. Return clean plain code without formatting quotes or commas
  return trimmed.replace(/[",;]/g, "").trim();
}

/**
 * True while an Epic transfer is running. A transfer uses the active account's
 * token, so changing or removing the session mid-queue would either fail every
 * job or install it under the wrong account.
 */
export function epicTransferActive(): boolean {
  return (
    Boolean(S.dlQueueStatus.active) ||
    S.dlQueueStatus.queue.length > 0 ||
    [...S.downloads.entries()].some(([id, dl]) => !dl.done && !id.includes("::")) ||
    [...S.verifyingMap.keys()].some((id) => !id.includes("::"))
  );
}

/**
 * Execute a cinematic, progressive login sequence.
 * Runs through 4 discrete stages: Auth -> Sync Catalog -> Trophies/Assets -> Console Ready.
 */
export async function runProgressiveAuth(
  actionName: "login" | "import",
  authCall: () => Promise<string>,
): Promise<void> {
  if (S.authLoading || S.epicBusy) return;
  if (epicTransferActive()) {
    toast(t("dl.anotherActive"), "err");
    return;
  }
  S.authLoading = true;
  S.epicBusy = actionName;
  S.authStage = "authenticating";
  S.authProgress = 15;
  S.authStageText = t("auth.stageAuth");
  render();

  let timer: number | null = null;
  try {
    // Stage 1: Auth call in flight — smooth progress up to 38%
    timer = window.setInterval(() => {
      if (S.authProgress < 38) {
        S.authProgress += 3;
        updateAuthProgressUi();
      }
    }, 120);

    const account = await authCall();
    if (timer) clearInterval(timer);
    S.epicAccount = account;
    // A new session has not read the library yet; the empty state must wait for
    // the first list before it calls the account empty.
    S.epicLibraryRead = false;
    S.playerProfileData = null;
    S.profileFetchedAt = 0;
    S.profileError = "";
    clearProfileSnapshot();
    invalidatePlayerProfileLoad();
    clearEpicAchievementMemory();
    clearEpicAchievementSummaryCache();
    clearAchievementAnswer();
    clearEpicPlaytimesInMemory();
    S.authProgress = 42;
    updateAuthProgressUi();

    // Stage 2: Syncing library & catalog
    S.authStage = "syncing";
    S.authStageText = t("auth.stageSync");
    S.authProgress = 52;
    updateAuthProgressUi();

    // Human perception delay
    await new Promise((r) => setTimeout(r, 450));

    const cached: CachedLibrary = await epicCachedLibrary();
    if (cached.accountId) S.epicAccountId = cached.accountId;
    // The switcher list was read at boot; the new account must show up in it.
    S.savedAccounts = await epicGetSavedAccounts().catch(() => S.savedAccounts);
    S.epicSkippedCount = cached.skipped.length;
    setEpicSummaries(summarize(cached.games, cached.installed, cached.skipped));
    pruneRecent();
    setEpicGamesRaw(cached.games);

    S.authProgress = 72;
    updateAuthProgressUi();
    await new Promise((r) => setTimeout(r, 400));

    // Stage 3: Achievements, trophies and collections
    S.authStage = "trophies";
    S.authStageText = t("auth.stageTrophies");
    S.authProgress = 88;
    updateAuthProgressUi();

    void loadEpicAchSummaries(true);
    void loadEpicCollections();
    void refreshUpdates();
    void reloadEpicPlaytimes(true);

    await new Promise((r) => setTimeout(r, 450));

    // Stage 4: Console launch ready
    S.authStage = "ready";
    S.authStageText = t("auth.stageReady");
    S.authProgress = 100;
    updateAuthProgressUi();

    await new Promise((r) => setTimeout(r, 500));

    // Complete & smooth reveal of the main library view
    S.authLoading = false;
    S.epicBusy = "";
    S.epicPhase = "library";
    S.accountsAddMode = false;
    S.view = "library";
    render();

    toast(t("auth.signedIn", { name: S.epicAccount ?? "" }), "ok");
    void syncEpicLibrary(false, true);
    void loadPlayerProfile(true);
    void loadSharedLibrary();
    void resumePendingEpicDownload();
  } catch (e) {
    if (timer) clearInterval(timer);
    S.authLoading = false;
    S.epicBusy = "";
    S.authProgress = 0;
    // A failed add/import leaves the previous session untouched. Only go back
    // to the sign-in screen when there is no session to return to.
    if (S.epicAccount) {
      S.epicPhase = "library";
      render();
      void refreshEpic();
    } else {
      S.epicPhase = "login";
      render();
    }
    toast(
      t(actionName === "login" ? "auth.signInFailed" : "auth.importFailed", {
        msg: cleanAuthError(e),
      }),
      "err",
    );
  }
}

/** Translate raw CLI/legendary auth errors into human-friendly messages. */
export function cleanAuthError(err: unknown): string {
  const msg = String(err);
  if (
    msg.includes("No EGS login session") ||
    msg.includes("AppData path does not exist") ||
    msg.includes("EGS AppData") ||
    msg.includes("ValueError")
  ) {
    return t("auth.egsNotFound");
  }
  if (
    msg.includes("Invalid authorization code") ||
    msg.includes("400 Bad Request") ||
    msg.includes("invalid_grant") ||
    msg.includes("errors.com.epicgames")
  ) {
    return t("auth.invalidCode");
  }
  return localizeMessage(msg);
}

export async function epicDoLogin(code: string): Promise<void> {
  const cleanCode = extractAuthCode(code);
  if (!cleanCode) {
    toast(t("auth.pasteFailed"), "err");
    return;
  }
  await runProgressiveAuth("login", () => epicLoginWithCode(cleanCode));
}

export async function epicDoImport(): Promise<void> {
  await runProgressiveAuth("import", () => epicImportEgl());
}

export async function epicDoLogout(): Promise<void> {
  // Signing out invalidates the token a running transfer is using.
  if (epicTransferActive()) {
    toast(t("dl.anotherActive"), "err");
    return;
  }
  try {
    const msg = await epicLogout();
    toast(msg, "ok");
  } catch (e) {
    toast(String(e), "err");
  }
  S.epicAccount = "";
  S.epicAccountId = null;
  S.profileAccount = null;
  invalidatePlayerProfileLoad();
  S.playerProfileData = null;
  S.profileFetchedAt = 0;
  S.profileError = "";
  clearProfileSnapshot();
  clearEpicAchievementMemory();
  clearAchievementAnswer();
  S.availableUpdates.clear();
  setEpicSummaries([]);
  setEpicGamesRaw([]);
  // The recent shelf is filtered by installed state, so it must be pruned
  // after the Epic summaries are gone, not before.
  pruneRecent();
  clearEpicPlaytimesInMemory();
  S.epicSkippedCount = 0;
  S.epicLibraryRead = false;
  S.epicResumable.clear();
  clearEpicAchievementSummaryCache();
  S.view = "library";
  S.epicPhase = "login";
  closeAllModals();
  void loadSharedLibrary();
  render();
}
