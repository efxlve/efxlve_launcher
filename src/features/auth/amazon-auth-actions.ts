/**
 * Amazon Games (Nile) authentication and library lifecycle.
 *
 * Sign-in follows Nile's non-interactive flow: the CLI prints the PKCE material
 * and the Amazon URL, the user signs in there, and the redirect URL they paste
 * back carries the authorization code. `register` finishes the device
 * registration and performs the first library sync.
 */

import { openUrl } from "@tauri-apps/plugin-opener";
import { clientName, delegateClientAction, delegateEnabled, installHandoffAction } from "../../core/client-delegation";
import { isTauri } from "../../core/constants";
import { updateBadge } from "../../core/nav";
import { blockedOffline, hasConnection, offlineReady } from "../../core/offline";
import { pushRecentInstall } from "../../core/recent";
import { refreshGameActionUi } from "../../core/game-view";
import { scheduleRender } from "../../core/render";
import { setAmazonSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import type { LibraryItem } from "../../core/types";
import { localizeMessage, t } from "../../i18n";
import { noteDownloadFinished, noteDownloadInterrupted } from "../downloads/finish-action";
import { clearAchievementAnswer } from "../../core/achievement-answer";
import { clearStoreAchievementMemory } from "../../core/achievement-summaries";
import { clearAchievementSummaryCacheFor } from "../../core/achievement-cache";
import { amazonQueuedInstalls, clearAmazonQueue, hasAmazonQueued, removeAmazonQueuedId, shiftAmazonQueued, startAmazonOrQueue } from "../../core/amazon-queue";
import { beginDlTransfer, dlMetricsOf, endDlTransfer } from "../../core/download-metrics";
import { pushNotification } from "../notifications/notifications";
import {
  amazonDefaultInstallDir,
  amazonGetInstallDir,
  amazonKey,
  amazonRemoveSavedAccount,
  amazonSavedAccounts,
  amazonSwitchAccount,
  nileAuthStatus,
  nileCancelDownload,
  nileCheckUpdates,
  nileLaunch,
  nileLibrary,
  nileLoginBegin,
  nileLoginFinish,
  nileLogout,
  nileResumableDownload,
  nileStop,
  nileUninstall,
  nileImport,
  type NileGame,
  type SavedAmazonAccount,
} from "../../nile";

/** One Amazon game as a library item (`amazon::<product id>`). */
function amazonToLibraryItem(game: NileGame): LibraryItem {
  return {
    key: amazonKey(game.id),
    source: "amazon",
    id: game.id,
    title: game.title,
    developer: game.developer || "",
    version: game.version || "—",
    installedVersion: null,
    installed: game.installed,
    installPath: game.install_path,
    installSize: game.size || 0,
    coverUrl: game.art,
    heroUrl: game.hero,
    description: game.description || "",
    updateAvailable: false,
    cloudSavesSupported: false,
    dlcCount: 0,
    genres: game.genres,
    releaseYear: game.release_year,
  };
}

function openExternal(url: string): void {
  void openUrl(url).catch(() => {
    window.open(url, "_blank");
  });
}

/** True while an Amazon install or update is still streaming progress. */
export function amazonDownloadActive(): boolean {
  for (const [key, entry] of S.downloads) {
    if (key.startsWith("amazon::") && !entry.done) return true;
  }
  return false;
}

/** Account changes rewrite Nile's session files under a running install, so
 *  they wait until the download or verify finishes. */
function accountChangeBlocked(): boolean {
  const verifying = [...S.verifyingMap.keys()].some((key) => key.startsWith("amazon::"));
  if (!amazonDownloadActive() && !verifying) return false;
  toast(t("amazon.lockedWhileDownloading"), "err");
  return true;
}

/** Starts sign-in: asks Nile for the PKCE material and opens Amazon. */
export async function beginAmazonLogin(): Promise<void> {
  if (S.amazonBusy || accountChangeBlocked()) return;
  S.amazonBusy = true;
  scheduleRender();
  try {
    const data = await nileLoginBegin();
    S.amazonLogin = data;
    S.amazonBusy = false;
    scheduleRender();
    openExternal(data.url);
  } catch (err) {
    S.amazonBusy = false;
    toast(String(err), "err");
    scheduleRender();
  }
}

/** Re-opens the sign-in URL of an already started flow. */
export function reopenAmazonLogin(): void {
  if (!S.amazonLogin) {
    toast(t("amazon.openFirst"), "err");
    return;
  }
  openExternal(S.amazonLogin.url);
}

/** Finishes sign-in with the redirect URL (or bare code) the user pasted. */
export async function finishAmazonLogin(raw: string): Promise<void> {
  if (S.amazonBusy || accountChangeBlocked()) return;
  const data = S.amazonLogin;
  if (!data) {
    toast(t("amazon.openFirst"), "err");
    return;
  }
  const text = raw.trim();
  if (!text) {
    toast(t("amazon.pastePlaceholder"), "err");
    return;
  }
  S.amazonBusy = true;
  scheduleRender();
  try {
    await nileLoginFinish(text, data.client_id, data.code_verifier, data.serial);
    S.amazonLogin = null;
    S.amazonBusy = false;
    S.amazonAccountsAddMode = false;
    toast(t("accounts.connected"), "ok");
    invalidateAmazonUpdateCheck();
    await loadAmazonSession(true);
  } catch (err) {
    S.amazonBusy = false;
    toast(String(err), "err");
    await recoverFailedAmazonLogin(text);
  }
}

/**
 * True when the pasted text is a URL that just lacks the authorization code,
 * so the same sign-in window is still usable. Any other failure reached Amazon
 * and consumed the one-shot code.
 */
function isRetryableAmazonLogin(text: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text) && !text.includes("openid.oa2.authorization_code");
}

/** Restores the archived account after a failed registration so the card is
 *  never left signed out with the previous session only in the archive. */
async function recoverFailedAmazonLogin(pasted: string): Promise<void> {
  if (isRetryableAmazonLogin(pasted)) {
    scheduleRender();
    return;
  }
  const saved = S.amazonSavedAccounts.length > 0
    ? S.amazonSavedAccounts
    : await amazonSavedAccounts().catch(() => []);
  if (saved.length === 0) {
    scheduleRender();
    return;
  }
  S.amazonLogin = null;
  S.amazonAccountsAddMode = false;
  invalidateAmazonUpdateCheck();
  await loadAmazonSession(false);
  toast(t("amazon.previousRestored"), "ok");
}

/**
 * Loads the account state and library. `sync` refreshes the library from
 * Amazon first; without it the cached Nile library is instant.
 */
export async function loadAmazonSession(sync = false): Promise<void> {
  if (!isTauri) return;
  try {
    let status = await nileAuthStatus();
    if (!status.logged_in) {
      const saved = await amazonSavedAccounts().catch(() => []);
      S.amazonSavedAccounts = saved;
      // An interrupted add/switch leaves archives but no live session; the
      // newest saved session takes over again.
      if (saved.length > 0 && !S.amazonAccountsAddMode) {
        try {
          await amazonSwitchAccount(saved[0].user_id);
          status = await nileAuthStatus();
        } catch {
          // Stay signed out.
        }
      }
    }
    S.amazonStatus = status;
    S.amazonAccountId = status.logged_in ? status.user_id : null;
    if (status.logged_in) {
      try {
        S.amazonGames = (await nileLibrary(sync)) ?? [];
      } catch {
        // Keep the previous list when the refresh fails.
      }
      await loadSavedAmazonAccounts();
    } else {
      S.amazonGames = [];
      S.amazonAccountId = null;
    }
    setAmazonSummaries(S.amazonGames.map(amazonToLibraryItem));
    updateBadge();
    // A queue persisted across a restart belongs to this signed-in account;
    // start it once the session is known only when no resumable transfer is
    // waiting, so the next game cannot overwrite its saved resume record.
    const amazonBusy =
      amazonDownloadActive() ||
      S.amazonProgress.size > 0 ||
      [...S.verifyingMap.keys()].some((key) => key.startsWith("amazon::"));
    if (status.logged_in && !amazonBusy && amazonQueuedInstalls().length > 0) {
      void offlineReady().then(async () => {
        if (S.offlineMode) return;
        const resumable = await nileResumableDownload().catch(() => null);
        if (!resumable) void drainAmazonQueue();
      });
    }
    if (status.logged_in) {
      if (sync) {
        lastAmazonLibrarySync = Date.now();
        void refreshAmazonUpdates();
      } else {
        // The cached list keeps startup fast; the live sync in the background
        // is what brings in games claimed on Amazon since the last run. Both
        // commands read Nile's config, so the sync waits for the version check.
        void refreshAmazonUpdates().finally(() => void syncAmazonLibraryInBackground());
      }
    }
  } catch {
    // Keep the last state.
  }
  scheduleRender();
}

/** Every saved Amazon account, active first. */
export async function loadSavedAmazonAccounts(): Promise<SavedAmazonAccount[]> {
  try {
    const list = await amazonSavedAccounts();
    S.amazonSavedAccounts = list;
    return list;
  } catch {
    return S.amazonSavedAccounts;
  }
}

/** Shows the sign-in block on the Amazon card to add another account. */
export function promptAddAmazonAccount(): void {
  S.amazonAccountsAddMode = true;
  scheduleRender();
}

export function cancelAddAmazonAccount(): void {
  S.amazonAccountsAddMode = false;
  // An interrupted add flow left the previous session archived; restore it.
  void loadAmazonSession(false);
}

let amazonSwitching = false;

/** Restores one saved Amazon account and reloads its library. */
export async function switchAmazonAccount(userId: string): Promise<void> {
  if (amazonSwitching || !userId || userId === S.amazonAccountId) return;
  if (accountChangeBlocked()) return;
  amazonSwitching = true;
  S.amazonBusy = true;
  scheduleRender();
  try {
    const result = await amazonSwitchAccount(userId);
    S.amazonAccountId = result.user_id;
    S.amazonAccountsAddMode = false;
    S.amazonProgress.clear();
    // Queued installs belong to the account that queued them.
    clearAmazonQueue();
    updateBadge("full");
    // The shared achievement answer may belong to the previous account.
    clearAchievementAnswer();
    clearStoreAchievementMemory("amazon::");
    clearAchievementSummaryCacheFor("amazon::");
    // The next load must sync the newly active account's library.
    lastAmazonLibrarySync = 0;
    setAmazonSummaries([]);
    invalidateAmazonUpdateCheck();
    await loadAmazonSession(false);
    toast(t("settings.accountSwitched", { name: result.username }), "ok");
  } catch (err) {
    toast(String(err), "err");
  } finally {
    amazonSwitching = false;
    S.amazonBusy = false;
    scheduleRender();
  }
}

/**
 * Removes one saved account. Removing the active one signs it out and Rust
 * restores the most recently used remaining account, if any.
 */
export async function removeSavedAmazonAccount(userId: string): Promise<void> {
  if (accountChangeBlocked()) return;
  const activeId =
    S.amazonSavedAccounts.find((account) => account.is_active)?.user_id ??
    S.amazonAccountId;
  try {
    await amazonRemoveSavedAccount(userId);
    if (userId === activeId) {
      // The queue belonged to the account that just left.
      clearAmazonQueue();
      updateBadge("full");
      lastAmazonLibrarySync = 0;
    }
    await loadAmazonSession(false);
    toast(t("settings.accountRemoved"), "ok");
  } catch (err) {
    toast(String(err), "err");
  }
}

/** Reads the Amazon install folder and its default so installs and settings agree. */
export async function loadAmazonInstallDir(): Promise<void> {
  if (!isTauri) return;
  try {
    const [dir, fallback] = await Promise.all([
      amazonGetInstallDir().catch(() => null),
      amazonDefaultInstallDir().catch(() => ""),
    ]);
    S.amazonInstallDir = dir || "";
    S.amazonDefaultDir = fallback || "";
  } catch {
    // Keep the last values.
  }
}

/**
 * Mirrors Nile's live-version check onto the library items so the update badge
 * and the card's Update button agree. Offline or rate-limited calls keep the
 * previous state.
 */
/** Nile's live-version check is a network round trip; keep it to one run per
 *  interval, and never two at once, so session loads stay cheap. */
const AMAZON_UPDATE_INTERVAL_MS = 10 * 60 * 1000;
let lastAmazonUpdateCheck = 0;
let amazonUpdateCheck: Promise<void> | null = null;

/** Lets the next session load refresh live versions, e.g. after an install. */
export function invalidateAmazonUpdateCheck(): void {
  lastAmazonUpdateCheck = 0;
}

/**
 * Nile's library sync is a network round trip; keep it to one run per interval.
 * The cached `library.json` is shown immediately, and a claim made on Amazon
 * after that run only appears through this sync.
 */
const AMAZON_LIBRARY_SYNC_MS = 10 * 60 * 1000;
let lastAmazonLibrarySync = 0;
let amazonLibrarySync: Promise<void> | null = null;

function syncAmazonLibraryInBackground(): Promise<void> {
  if (amazonLibrarySync) return amazonLibrarySync;
  if (S.offlineMode || !hasConnection()) return Promise.resolve();
  if (Date.now() - lastAmazonLibrarySync < AMAZON_LIBRARY_SYNC_MS) return Promise.resolve();
  lastAmazonLibrarySync = Date.now();
  amazonLibrarySync = (async () => {
    try {
      const games = await nileLibrary(true);
      if (!games) return;
      S.amazonGames = games;
      setAmazonSummaries(games.map(amazonToLibraryItem));
      updateBadge();
      scheduleRender();
      void refreshAmazonUpdates();
    } catch {
      // Keep the cached library and retry on a later session load.
      lastAmazonLibrarySync = 0;
    }
  })().finally(() => {
    amazonLibrarySync = null;
  });
  return amazonLibrarySync;
}

async function refreshAmazonUpdates(): Promise<void> {
  // Offline mode is a promise: no store traffic, including the version list.
  if (S.offlineMode || !S.amazonAccountId) return;
  if (amazonUpdateCheck) return amazonUpdateCheck;
  if (Date.now() - lastAmazonUpdateCheck < AMAZON_UPDATE_INTERVAL_MS) return;
  lastAmazonUpdateCheck = Date.now();
  amazonUpdateCheck = (async () => {
    try {
      const updates = new Set(await nileCheckUpdates());
      let changed = false;
      for (const item of S.amazonSummaries) {
        const next = updates.has(item.key);
        if (item.updateAvailable !== next) {
          item.updateAvailable = next;
          changed = true;
        }
      }
      if (changed) {
        S.libraryDataRev++;
        updateBadge();
        scheduleRender();
      }
    } catch {
      // Keep the previous state.
    }
  })().finally(() => {
    amazonUpdateCheck = null;
  });
  return amazonUpdateCheck;
}

/** Signs out the active account; a newer saved account takes over if present. */
export async function amazonLogoutAction(): Promise<void> {
  if (accountChangeBlocked()) return;
  const activeId =
    S.amazonSavedAccounts.find((a) => a.is_active)?.user_id ?? S.amazonAccountId;
  try {
    await nileLogout();
  } catch {
    // Ignore: the local state is cleared either way.
  }
  if (activeId) {
    // The logout revoked this account's tokens, so its archive goes too. Rust
    // restores the most recently used remaining account, if any.
    try {
      await amazonRemoveSavedAccount(activeId);
    } catch {
      // The fallback still happens on the next session load.
    }
  }
  S.amazonLogin = null;
  S.amazonAccountsAddMode = false;
  S.amazonProgress.clear();
  clearAmazonQueue();
  updateBadge("full");
  clearAchievementAnswer();
  clearStoreAchievementMemory("amazon::");
  clearAchievementSummaryCacheFor("amazon::");
  lastAmazonLibrarySync = 0;
  await loadAmazonSession(false);
}

/**
 * Clears the live download state of one Amazon install. Its metrics entry is
 * dropped as well; when it owned the featured Downloads card another running
 * store transfer takes over instead of leaving the card on a finished game.
 */
function clearAmazonDownload(key: string): void {
  S.amazonProgress.delete(key);
  S.downloads.delete(key);
  endDlTransfer(key);
  updateBadge();
}

/** Installs or updates one Amazon game; progress streams in as events.
 *  `basePath` is the install dialog's choice; omitted means the saved default. */
export async function installAmazonGame(id: string, basePathOverride?: string): Promise<void> {
  // Downloads need the network; offline mode says no before any UI spins up.
  if (blockedOffline(t("net.whatDownload"))) return;
  const key = amazonKey(id);
  // A second click while this game is downloading would clear the live row,
  // and the late progress lines are ignored once the row is gone.
  if (S.amazonProgress.has(key)) {
    toast(t("dl.alreadyQueued"), "");
    return;
  }
  if (delegateEnabled("amazon")) {
    const installed = Boolean(S.amazonGames.find((g) => g.id === id)?.installed);
    const handoff = installHandoffAction(true, installed);
    try {
      if (handoff === "install" && await delegateClientAction("amazon", id, "install")) {
        toast(t("launchers.delegateInstallOpened", { a1: clientName("amazon") }), "ok");
        return;
      }
      if (handoff === "check" && await delegateClientAction("amazon", id, "check")) {
        await delegateClientAction("amazon", id, "open");
        toast(t("launchers.delegateOpened", { a1: clientName("amazon") }), "ok");
        return;
      }
    } catch (err) {
      toast(localizeMessage(String(err)), "err");
      return;
    }
  }
  const title = S.amazonGames.find((g) => g.id === id)?.title || id;
  S.amazonProgress.set(key, { percent: 0, speed: 0 });
  // The Downloads page picks the first unfinished entry as the active card.
  S.downloads.set(key, { progress: 0, done: false, title });
  // Show the card while Nile prepares the install instead of waiting for the
  // first progress line, and give the cancel button a target immediately. A
  // transfer that is already live from another store stays in the featured
  // card; this one renders as its own row until it finishes.
  beginDlTransfer({
    id: key,
    title,
    progress: 0,
    done: false,
    speed: t("dl.starting"),
    speedBytes: 0,
    diskSpeed: "—",
    diskBytes: 0,
    eta: t("dl.calculating"),
    downloadedBytes: 0,
    totalBytes: 0,
    phase: "starting",
  });
  updateBadge();
  scheduleRender();
  if (S.currentModalAppName === key) refreshGameActionUi(key);
  // Nile takes the worker count directly; keep the shared Download speed
  // profile meaningful for Amazon too.
  const workers = S.networkProfile === "max" ? 32 : S.networkProfile === "low" ? 2 : 8;
  const basePath = basePathOverride ?? (S.amazonInstallDir || S.amazonDefaultDir || null);
  let waitingInQueue = false;
  try {
    const outcome = await startAmazonOrQueue(id, basePath, workers);
    if (outcome === "queued") {
      waitingInQueue = true;
      // Nothing is downloading for this game: the queue owns it now.
      clearAmazonDownload(key);
      toast(t("dl.queuedActive"), "");
      scheduleRender();
      if (S.currentModalAppName === key) refreshGameActionUi(key);
      return;
    }
    const finished = dlMetricsOf(key) ?? null;
    // The await above is the transfer's natural end: arm the finish watcher
    // before the row drops and a queued game takes over in `finally`.
    noteDownloadFinished();
    // Nile streams progress on its own event; without this record a finished
    // Amazon install vanished instead of moving into the Completed list.
    pushRecentInstall(
      key,
      finished ? (finished.downloadedBytes > 0 ? finished.downloadedBytes : finished.totalBytes) : 0,
    );
    clearAmazonDownload(key);
    toast(t("amazon.installed"), "ok");
    invalidateAmazonUpdateCheck();
    await loadAmazonSession(false);
    if (S.currentModalAppName === key) refreshGameActionUi(key);
  } catch (err) {
    // The cancel command already reported the stop and cleared the row; an
    // error toast on top of that would call a requested cancel a failure.
    const cancelled = String(err).includes("@t:dl.cancelled");
    // A failed or cancelled install must not stay in the queue and retry
    // forever; only the "still busy" path keeps a waiting row.
    removeAmazonQueuedId(id);
    clearAmazonDownload(key);
    if (!cancelled) {
      // A failed transfer is not the end of a queue; it must not trigger the
      // sleep/shutdown choice armed by an earlier download.
      noteDownloadInterrupted();
      toast(String(err), "err");
      // An install started from the background must leave a trace after the
      // toast is gone, like the Epic and GOG failure events do.
      pushNotification({
        kind: "error",
        title: t("notif.downloadFailed", { title }),
        body: localizeMessage(String(err)),
        appName: key,
      });
    }
    scheduleRender();
    if (S.currentModalAppName === key) refreshGameActionUi(key);
  } finally {
    // A finished (or failed) Amazon transfer frees Nile's slot for the next
    // queued game. A run that only queued itself must not re-enter the queue.
    if (!waitingInQueue) void drainAmazonQueue();
  }
}

/* ---------- Amazon install queue ---------- */

let amazonQueueDraining = false;

/** Starts the next waiting install once Nile's slot is free. */
export async function drainAmazonQueue(): Promise<void> {
  if (amazonQueueDraining || S.offlineMode) return;
  amazonQueueDraining = true;
  try {
    for (;;) {
      const next = shiftAmazonQueued();
      if (!next) return;
      // The queue count just dropped before the next install claims the row.
      updateBadge("full");
      // installAmazonGame owns the UI and the completion refs. If the slot is
      // still busy, it parks the row again and the next finish event retries.
      await installAmazonGame(next.id, next.basePath ?? undefined);
      if (hasAmazonQueued(next.id)) return;
    }
  } finally {
    amazonQueueDraining = false;
  }
}

/** Stops the running Amazon install and its download workers. */
export async function cancelAmazonDownload(id: string): Promise<void> {
  try {
    await nileCancelDownload(id);
  } catch (err) {
    toast(String(err), "err");
  }
}

/** Imports an Amazon game installed outside Nile (an older client's folder). */
export async function importAmazonGame(id: string, installPath: string): Promise<void> {
  try {
    await nileImport(id, installPath);
    // The folder is already there; a waiting install would download it again.
    removeAmazonQueuedId(id);
    updateBadge("full");
    toast(t("amazon.imported"), "ok");
    invalidateAmazonUpdateCheck();
    await loadAmazonSession(false);
  } catch (err) {
    toast(String(err), "err");
  }
}

/** Launches one installed game and starts the playtime session. */
export async function playAmazonGame(id: string): Promise<void> {
  try {
    await nileLaunch(id);
  } catch (err) {
    toast(String(err), "err");
  }
}

export async function stopAmazonGame(id: string): Promise<void> {
  try {
    const msg = await nileStop(id);
    toast(msg, "ok");
  } catch (err) {
    toast(String(err), "err");
  }
}

/** Removes one installed game and refreshes the installed state. */
export async function uninstallAmazonGame(id: string): Promise<void> {
  if (delegateEnabled("amazon")) {
    try {
      if (await delegateClientAction("amazon", id, "check")) {
        await delegateClientAction("amazon", id, "open");
        toast(t("launchers.delegateOpened", { a1: clientName("amazon") }), "ok");
        return;
      }
    } catch (err) {
      toast(localizeMessage(String(err)), "err");
      return;
    }
  }
  try {
    // Nile cannot replace files a running game still has open.
    if (S.runningGames.has(amazonKey(id))) {
      await nileStop(id).catch(() => undefined);
    }
    await nileUninstall(id);
    // A waiting install for the game the user just removed must not resurrect it.
    removeAmazonQueuedId(id);
    updateBadge("full");
    toast(t("amazon.uninstalled"), "ok");
    invalidateAmazonUpdateCheck();
    await loadAmazonSession(false);
  } catch (err) {
    toast(String(err), "err");
  }
}
