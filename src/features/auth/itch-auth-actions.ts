/**
 * itch.io account and library lifecycle.
 *
 * butlerd keeps the login and the cave records; this module mirrors the owned
 * games into `S.itchSummaries` and drives install/update/launch through the
 * Rust commands. Install progress is pushed back as `itch-progress` events.
 */

import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauri } from "../../core/constants";
import { blockedOffline } from "../../core/offline";
import { askConfirm } from "../../core/confirm-dialog";
import { patchLibraryCardDom, refreshGameActionUi } from "../../core/game-view";
import { updateBadge } from "../../core/nav";
import { scheduleRender } from "../../core/render";
import { patchItchDownloadRow } from "../downloads/downloads-view";
import { noteDownloadActivity, noteDownloadFinished, noteDownloadInterrupted } from "../downloads/finish-action";
import { openStoreUrl } from "../store/store-view";
import {
  clearItchQueue,
  hasItchQueued,
  queueItchInstall,
  shiftItchQueued,
} from "../../core/itch-queue";
import { setItchSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import type { LibraryItem } from "../../core/types";
import { localizeMessage, t } from "../../i18n";
import {
  itchCancel,
  itchCheckUpdates,
  itchDefaultInstallDir,
  itchGetInstallDir,
  itchImportScan,
  itchInstall,
  itchKey,
  itchLaunch,
  itchLibrary,
  itchLoginApiKey,
  itchLogout,
  itchRemoveAccount,
  itchRepair,
  itchStatus,
  itchStop,
  itchSwitchAccount,
  itchUninstall,
  itchUpdate,
  type ItchGame,
  type ItchProgressEvent,
} from "../../itch";

const API_KEYS_URL = "https://itch.io/user/settings/api-keys";

/** One itch.io game as a unified library item. */
function itchToLibraryItem(game: ItchGame): LibraryItem {
  return {
    key: itchKey(game.id),
    source: "itch",
    id: String(game.id),
    title: game.title,
    developer: game.developer || "",
    version: game.version || "—",
    installedVersion: game.installed ? game.version || null : null,
    installed: game.installed,
    installPath: game.installFolder || null,
    installSize: game.installedSize || 0,
    coverUrl: game.coverUrl || game.stillCoverUrl || null,
    heroUrl: game.stillCoverUrl || game.coverUrl || null,
    storeUrl: game.url || null,
    description: game.shortText || "",
    updateAvailable: game.updateAvailable,
    cloudSavesSupported: false,
    dlcCount: 0,
    genres: [],
    releaseYear: null,
  };
}

function applyItchGames(games: ItchGame[]): void {
  S.itchGames = games;
  setItchSummaries(games.map(itchToLibraryItem));
  updateBadge();
}

/** True while an itch.io install or update is still streaming progress. */
export function itchDownloadActive(): boolean {
  for (const progress of S.itchProgress.values()) {
    if (!progress.done) return true;
  }
  return false;
}

export function itchGameById(id: number): ItchGame | undefined {
  return S.itchGames.find((game) => game.id === id);
}

export function openItchApiKeys(): void {
  void openUrl(API_KEYS_URL).catch(() => {
    window.open(API_KEYS_URL, "_blank");
  });
}

export function setItchSignInOpen(open: boolean): void {
  S.itchSignInOpen = open;
  scheduleRender();
}

let itchSyncInFlight = false;
let itchUpdateCheckAt = 0;

/**
 * Loads the account and library. Without `sync` the cached library paints
 * immediately and a background refresh follows; `sync` waits for itch.io.
 */
export async function loadItchSession(sync = false): Promise<void> {
  if (!isTauri) return;
  try {
    S.itchError = "";
    const status = await itchStatus();
    S.itchStatus = status;
    S.itchSavedAccounts = status.accounts ?? [];
    S.itchAccountId = status.profileId;
    S.itchAccount = status.user?.displayName || status.user?.username || "";
    if (!status.loggedIn) {
      S.itchSummaries = [];
      S.itchGames = [];
      setItchSummaries([]);
      scheduleRender();
      return;
    }
    const games = await itchLibrary(sync);
    applyItchGames(games);
    if (sync) {
      // A recovered butlerd profile can differ from the cached one (for
      // example after the launcher cache was lost); read it back.
      const refreshed = await itchStatus();
      S.itchStatus = refreshed;
      S.itchSavedAccounts = refreshed.accounts ?? [];
      S.itchAccountId = refreshed.profileId;
      S.itchAccount = refreshed.user?.displayName || refreshed.user?.username || "";
      void refreshItchUpdates();
    } else if (status.binary) {
      // The cached list keeps startup fast. The live sync is what brings in
      // games claimed since the last run; never download butler just to check.
      void backgroundSync();
    }
  } catch (error) {
    const text = String(error);
    if (text.includes("NOT_LOGGED_IN")) {
      S.itchStatus = null;
      S.itchAccount = "";
      S.itchAccountId = null;
      S.itchGames = [];
      setItchSummaries([]);
    } else {
      S.itchError = text;
    }
  }
  scheduleRender();
}

/** Manual refresh from the account card: one run at a time, with the busy chip. */
export async function refreshItchSession(): Promise<void> {
  if (S.itchBusy) return;
  S.itchBusy = true;
  scheduleRender();
  try {
    await loadItchSession(true);
  } finally {
    S.itchBusy = false;
    scheduleRender();
  }
}

async function backgroundSync(): Promise<void> {
  if (itchSyncInFlight) return;
  itchSyncInFlight = true;
  S.itchSyncing = true;
  try {
    applyItchGames(await itchLibrary(true));
    await refreshItchUpdates();
  } catch {
    // Keep the cached list; the account card can retry.
  } finally {
    itchSyncInFlight = false;
    S.itchSyncing = false;
    scheduleRender();
  }
}

/** Re-reads the cached install facts after an install or uninstall. */
export async function reloadItchLibrary(): Promise<void> {
  if (!isTauri) return;
  try {
    applyItchGames(await itchLibrary(false));
  } catch {
    // Keep the current list.
  }
  scheduleRender();
}

/** Reads the itch.io install folder and its default so the settings row agrees. */
export async function loadItchInstallDir(): Promise<void> {
  if (!isTauri) return;
  try {
    const [dir, fallback] = await Promise.all([
      itchGetInstallDir().catch(() => null),
      itchDefaultInstallDir().catch(() => ""),
    ]);
    S.itchInstallDir = dir || "";
    S.itchDefaultDir = fallback || "";
  } catch {
    // Keep the last values.
  }
}

async function refreshItchUpdates(): Promise<void> {
  if (!isTauri || Date.now() - itchUpdateCheckAt < 5 * 60 * 1000) return;
  itchUpdateCheckAt = Date.now();
  try {
    const updated = await itchCheckUpdates();
    if (updated.length > 0) {
      await reloadItchLibrary();
      toast(t("itch.updatesFound", { count: updated.length }), "");
    }
  } catch {
    // An update check is best-effort.
  }
}

export async function loginItchWithApiKey(apiKey: string): Promise<void> {
  if (S.itchBusy) return;
  const key = apiKey.trim();
  if (!key) {
    toast(t("itch.apiKeyRequired"), "err");
    return;
  }
  S.itchBusy = true;
  scheduleRender();
  try {
    await itchLoginApiKey(key);
    S.itchSignInOpen = false;
    S.itchAccountsAddMode = false;
    // The new profile must not inherit the previous account's summaries when
    // the first sync fails.
    S.itchGames = [];
    setItchSummaries([]);
    toast(t("itch.connectedToast"), "ok");
    await loadItchSession(true);
  } catch (error) {
    toast(localizeMessage(String(error)), "err");
  } finally {
    S.itchBusy = false;
    scheduleRender();
  }
}

/** Account changes wait for the active itch.io transfer, like Amazon. */
function accountChangeBlocked(): boolean {
  if (!itchDownloadActive()) return false;
  toast(t("itch.lockedWhileDownloading"), "err");
  return true;
}

export function promptAddItchAccount(): void {
  S.itchAccountsAddMode = true;
  scheduleRender();
}

export function cancelAddItchAccount(): void {
  S.itchAccountsAddMode = false;
  scheduleRender();
}

export async function switchItchAccount(profileId: number): Promise<void> {
  if (S.itchBusy || profileId === S.itchAccountId || accountChangeBlocked()) return;
  const account = S.itchSavedAccounts.find((entry) => entry.profileId === profileId);
  S.itchBusy = true;
  scheduleRender();
  try {
    await itchSwitchAccount(profileId);
    S.itchProgress.clear();
    clearItchQueue();
    updateBadge("full");
    S.itchAccountsAddMode = false;
    S.itchGames = [];
    setItchSummaries([]);
    await loadItchSession(true);
    const name = account?.user.displayName || account?.user.username || "";
    toast(t("settings.accountSwitched", { name }), "ok");
  } catch (error) {
    toast(localizeMessage(String(error)), "err");
  } finally {
    S.itchBusy = false;
    scheduleRender();
  }
}

export async function removeSavedItchAccount(profileId: number): Promise<void> {
  if (S.itchBusy || accountChangeBlocked()) return;
  const account = S.itchSavedAccounts.find((entry) => entry.profileId === profileId);
  const name = account?.user.displayName || account?.user.username || "";
  const confirmed = await askConfirm({
    title: t("settings.accountRemove"),
    name,
    body: t("itch.removeAccountBody"),
    confirm: t("settings.accountRemove"),
    cancel: t("common.cancel"),
  });
  if (!confirmed) return;
  S.itchBusy = true;
  scheduleRender();
  try {
    await itchRemoveAccount(profileId);
    S.itchProgress.clear();
    clearItchQueue();
    updateBadge("full");
    S.itchAccountsAddMode = false;
    await loadItchSession(false);
    toast(t("settings.accountRemoved"), "ok");
  } catch (error) {
    toast(localizeMessage(String(error)), "err");
  } finally {
    S.itchBusy = false;
    scheduleRender();
  }
}

export async function logoutItch(): Promise<void> {
  if (S.itchBusy || accountChangeBlocked()) return;
  S.itchBusy = true;
  scheduleRender();
  try {
    await itchLogout();
    S.itchAccountsAddMode = false;
    S.itchProgress.clear();
    clearItchQueue();
    updateBadge("full");
    // Logging out one account can activate another saved profile.
    await loadItchSession(false);
    toast(t("itch.loggedOut"), "ok");
  } catch (error) {
    toast(localizeMessage(String(error)), "err");
  } finally {
    S.itchBusy = false;
    scheduleRender();
  }
}

/* ---------- install queue ---------- */

let activeInstall: number | null = null;

function renderQueue(): void {
  scheduleRender();
}

async function runInstall(entry: { id: number; update: boolean; repair?: boolean }): Promise<void> {
  const key = itchKey(entry.id);
  S.itchProgress.set(key, {
    id: key,
    percent: 0,
    downloaded: 0,
    total: 0,
    speed: 0,
    eta: null,
    done: false,
  });
  updateBadge("full");
  scheduleRender();
  if (S.currentModalAppName === key) refreshGameActionUi(key);
  try {
    if (entry.repair) {
      await itchRepair(entry.id);
    } else if (entry.update) {
      await itchUpdate(entry.id);
    } else {
      await itchInstall(entry.id);
    }
    noteDownloadFinished();
    toast(t(entry.repair ? "itch.repairDone" : entry.update ? "itch.updateDone" : "itch.installDone"), "ok");
  } catch (error) {
    noteDownloadInterrupted();
    const text = String(error);
    if (text.toLowerCase().includes("cancel")) {
      toast(t("itch.cancelled"), "");
    } else {
      toast(localizeMessage(text), "err");
    }
  } finally {
    const progress = S.itchProgress.get(key);
    if (progress) S.itchProgress.set(key, { ...progress, done: true });
    updateBadge("full");
    await reloadItchLibrary();
    if (S.currentModalAppName === key) refreshGameActionUi(key);
    window.setTimeout(() => {
      if (S.itchProgress.get(key)?.done) {
        S.itchProgress.delete(key);
        updateBadge("full");
        scheduleRender();
      }
    }, 4000);
    activeInstall = null;
    void runNext();
  }
}

async function runNext(): Promise<void> {
  if (activeInstall !== null) return;
  const entry = shiftItchQueued();
  if (!entry) {
    renderQueue();
    return;
  }
  activeInstall = entry.id;
  await runInstall(entry);
}

/** Starts one install, or parks it behind the active itch.io transfer. */
export async function installItchGame(id: number, update = false): Promise<void> {
  if (!isTauri) return;
  if (blockedOffline(t("net.whatDownload"))) return;
  if (S.itchProgress.get(itchKey(id)) && !S.itchProgress.get(itchKey(id))!.done) {
    toast(t("itch.alreadyDownloading"), "");
    return;
  }
  if (hasItchQueued(id)) {
    toast(t("itch.alreadyQueued"), "");
    return;
  }
  if (!update) {
    const game = itchGameById(id);
    const confirmed = await askConfirm({
      title: t("common.install"),
      name: game?.title ?? "",
      body: t("itch.installBody"),
      confirm: t("common.install"),
      cancel: t("common.cancel"),
    });
    if (!confirmed) return;
  }
  if (activeInstall !== null) {
    queueItchInstall(id, update);
    updateBadge("full");
    toast(t("itch.queued"), "");
    renderQueue();
    return;
  }
  activeInstall = id;
  await runInstall({ id, update });
}

export async function cancelItchInstall(): Promise<void> {
  try {
    await itchCancel();
  } catch (error) {
    toast(localizeMessage(String(error)), "err");
  }
}

/** Re-attaches installs made by the official itch.io app. */
export async function importItchFolder(path: string): Promise<void> {
  if (S.itchBusy) return;
  S.itchBusy = true;
  scheduleRender();
  try {
    const count = await itchImportScan(path);
    await reloadItchLibrary();
    if (count > 0) toast(t("itch.importDone", { count }), "ok");
    else toast(t("itch.importNone"), "");
  } catch (error) {
    toast(localizeMessage(String(error)), "err");
  } finally {
    S.itchBusy = false;
    scheduleRender();
  }
}

export async function repairItchGame(id: number): Promise<void> {
  if (!isTauri) return;
  if (blockedOffline(t("net.whatDownload"))) return;
  const key = itchKey(id);
  const progress = S.itchProgress.get(key);
  if (progress && !progress.done) {
    toast(t("itch.alreadyDownloading"), "");
    return;
  }
  if (hasItchQueued(id)) {
    toast(t("itch.alreadyQueued"), "");
    return;
  }
  // A repair is a full download: it waits behind the active transfer instead of
  // starting a second butlerd job the progress rows cannot tell apart.
  if (activeInstall !== null) {
    queueItchInstall(id, false, true);
    updateBadge("full");
    toast(t("itch.queued"), "");
    renderQueue();
    return;
  }
  activeInstall = id;
  await runInstall({ id, update: false, repair: true });
}

export async function uninstallItchGame(id: number, confirm = true): Promise<void> {
  const game = itchGameById(id);
  if (confirm) {
    const confirmed = await askConfirm({
      title: t("itch.uninstallTitle"),
      name: game?.title ?? "",
      body: t("itch.uninstallBody"),
      confirm: t("common.uninstall"),
      cancel: t("common.cancel"),
    });
    if (!confirmed) return;
  }
  try {
    await itchUninstall(id, true);
    S.itchProgress.delete(itchKey(id));
    await reloadItchLibrary();
    toast(t("itch.uninstalled"), "ok");
  } catch (error) {
    toast(localizeMessage(String(error)), "err");
  }
}

export async function playItchGame(id: number): Promise<void> {
  try {
    void itchLaunch(id).catch((error) => {
      const text = String(error);
      if (text.includes("ITCH_BROWSER_ONLY")) {
        const url = itchGameById(id)?.url;
        if (url) {
          toast(t("itch.browserOnly"), "");
          void openStoreUrl(url, "store").catch(() => undefined);
          return;
        }
      }
      toast(localizeMessage(text), "err");
    });
  } catch (error) {
    toast(localizeMessage(String(error)), "err");
  }
}

export async function stopItchGame(id: number): Promise<void> {
  try {
    await itchStop(id);
  } catch (error) {
    toast(localizeMessage(String(error)), "err");
  }
}

/** Applies one `itch-progress` event and finishes the row when done. */
export function applyItchProgress(event: ItchProgressEvent): void {
  const wasActive = S.itchProgress.has(event.id);
  S.itchProgress.set(event.id, event);
  if (event.done) noteDownloadFinished();
  else noteDownloadActivity();
  // Progress arrives several times a second. Patch the existing card or game
  // page instead of rebuilding the view for every tick (trap 4).
  if (S.view === "library") patchLibraryCardDom(event.id);
  if (S.view === "downloads") patchItchDownloadRow(event);
  // A first progress line turns a row into the shared active card; the final
  // line removes it again.
  if (!wasActive || event.done) scheduleRender();
  if (S.currentModalAppName === event.id) {
    // The game page can be open on top of the library or downloads view, so the
    // modal is patched independently of the visible route.
    if (!wasActive && !event.done) {
      // The first line can beat the Install button's own repaint; rebuild the
      // action row so it gains data-dlbtn before later ticks patch its label.
      refreshGameActionUi(event.id);
    } else {
      document.querySelectorAll<HTMLElement>(`[data-dlbtn="${event.id}"]`).forEach((button) => {
        button.textContent = t("common.downloading", { p: Math.round(event.percent) });
      });
      // One repaint at the end swaps the cancel button for Play/Update.
      if (event.done) refreshGameActionUi(event.id);
    }
  }
  if (!wasActive || event.done) updateBadge("full");
  else updateBadge("progress");
  if (event.done) {
    const key = event.id;
    window.setTimeout(() => {
      // A new transfer for the same game may have started inside the window;
      // only the entry this timer belongs to may be cleared.
      if (!S.itchProgress.get(key)?.done) return;
      S.itchProgress.delete(key);
      updateBadge("full");
      scheduleRender();
    }, 4000);
  }
}
