/**
 * Steam library hydration.
 *
 * Two sources feed the same list:
 *   * games installed by the Steam client on this PC (local manifests), and
 *   * every owned game read through the signed-in Steam account
 *     (`IPlayerService/GetOwnedGames`), not-installed ones included.
 *
 * Steam owns the games: the launcher only reads metadata for the library grid
 * and hands every action back through the `steam://` protocol.
 */

import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../core/constants";
import { pushRecent, pushRecentInstall } from "../../core/recent";
import { setSteamSummaries, summaryOf } from "../../core/selectors";
import { notify, openEpicModal, scheduleRender } from "../../core/render";
import { updateBadge } from "../../core/nav";
import { patchLibraryCardDom } from "../../core/game-view";
import { syncUncachedLibraryIgdb } from "../../core/game-ratings";
import { S } from "../../core/state";
import { watchSteamAchievements } from "../../core/steam-watch";
import type { LibraryItem } from "../../core/types";
import { localizeMessage, t } from "../../i18n";
import { fmtBytes } from "../../core/utils";
import {
  steamAppMetadata,
  steamDownloadLive,
  steamFamilySharedApps,
  steamListInstalled,
  steamLoginStatus,
  steamOwnedGames,
  steamStatus,
  steamSyncPlaytime,
  steamWatchRunning,
  type SteamAppMetadata,
  type SteamDirectProgress,
  type SteamGame,
  type SteamOwnedGame,
  type SteamPlaytime,
} from "../../steam";

const STEAM_CAT_CLOUD = 23;

function steamCloudFlag(appId: string): boolean {
  return Boolean(S.steamDetails.get(`steam::${appId}`)?.categories.includes(STEAM_CAT_CLOUD));
}

const STEAM_CDN = "https://cdn.cloudflare.steamstatic.com/steam/apps";

/** App id → client-cached metadata, hydrated from `appinfo.vdf`. */
const steamMeta = new Map<string, SteamAppMetadata>();

/**
 * App id → the store's own title, from the owned and family-shared lists.
 *
 * A local manifest can only carry `appid_637650` while Steam cannot resolve a
 * name (an update in flight, a depot tool, an app the client does not know), so
 * the store answer is the better title even for an installed game.
 */
const ownedNames = new Map<string, string>();

function rememberOwnedName(appId: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed || isSteamPlaceholderName(trimmed)) return;
  ownedNames.set(appId, trimmed);
}

/** Replaces the cached client metadata with a fresh appinfo read. */
function setSteamMetadata(map: Record<string, SteamAppMetadata>): void {
  steamMeta.clear();
  for (const [appId, meta] of Object.entries(map)) {
    if (
      meta &&
      (meta.name ||
        meta.developer ||
        (meta.genres && meta.genres.length) ||
        meta.releaseYear ||
        meta.oslist ||
        meta.metacriticScore)
    ) {
      steamMeta.set(appId, meta);
      if (typeof meta.metacriticScore === "number" && meta.metacriticScore > 0) {
        const key = `steam::${appId}`;
        const prev = S.gameRatings.get(key) ?? 0;
        if (meta.metacriticScore > prev) {
          S.gameRatings.set(key, Math.round(meta.metacriticScore));
        }
      }
    }
  }
}

/** Client-cached OS list (`windows,macos,linux`) for a Steam app id. */
export function steamAppOsList(appId: string): string {
  return steamMeta.get(appId)?.oslist ?? "";
}

function steamDeveloper(appId: string): string {
  return steamMeta.get(appId)?.developer?.trim() ?? "";
}

function steamGenres(appId: string): string[] {
  return steamMeta.get(appId)?.genres ?? [];
}

function steamReleaseYear(appId: string): number | null {
  return steamMeta.get(appId)?.releaseYear ?? null;
}

/** Steamworks SDK / runtimes that are not playable titles. */
const STEAM_TOOL_IDS = new Set(["228980"]);

const STEAM_STATE_UPDATE_REQUIRED = 2;

/**
 * True when Steam has a downloadable update and is not already transferring it.
 * A preload sets the same flag, but `preloaded` means the release build is not
 * out yet, so there is nothing to update.
 */
export function steamUpdatePending(stateFlags: number, downloading = false, preloaded = false): boolean {
  if (downloading || preloaded) return false;
  return (stateFlags & STEAM_STATE_UPDATE_REQUIRED) !== 0;
}

export function isSteamLibraryNoise(appId: string, name = ""): boolean {
  if (STEAM_TOOL_IDS.has(appId)) return true;
  const n = name.toLowerCase();
  return n.includes("steamworks common redistributables")
    || n.includes("steamworks redistributable")
    || n.startsWith("steam linux runtime")
    || n.startsWith("proton ")
    || n === "proton experimental"
    || n.includes("steamworks sdk")
    || n === "source sdk"
    || n.startsWith("source sdk ");
}

/** One visible report per run when the owned list cannot be fetched. */
let ownedErrorNotified = false;

/**
 * True when a manifest name is only the app id. Steam writes `appid <id>` (or
 * the bare id) when it could not resolve the name: a manifest written by a
 * depot tool, an app the client no longer knows, or a game Steam is updating
 * (`appid_730`). The id may be joined by a space, underscore, dash or colon.
 */
export function isSteamPlaceholderName(name: string): boolean {
  return /^(?:app[\s_-]*id[\s_:.-]*)?\d+$/i.test(name.trim());
}

/** Installed-game title: the manifest name unless it is only an app id. */
function steamGameTitle(g: SteamGame): string {
  const manifestName = g.name.trim();
  if (manifestName && !isSteamPlaceholderName(manifestName)) return manifestName;
  const cachedName = steamMeta.get(g.appId)?.name?.trim() ?? "";
  if (cachedName && !isSteamPlaceholderName(cachedName)) return cachedName;
  const ownedName = ownedNames.get(g.appId) ?? "";
  if (ownedName && !isSteamPlaceholderName(ownedName)) return ownedName;
  const folder = g.installDir
    .split(/[\\/]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .pop() ?? "";
  // A folder can be named after the app id too (a depot tool or a repack).
  // That is not a title, so the app id itself is the honest fallback.
  if (folder && !isSteamPlaceholderName(folder)) return folder;
  return manifestName || g.appId;
}

/** Live launcher-managed direct transfer for this app, if any. */
function directProgressOf(appId: string): SteamDirectProgress | undefined {
  if (!S.steamDirectInstalling.has(appId)) return undefined;
  return S.steamDirectProgress[appId];
}

/** Maps one manifest entry to a library item (a manifest means installed). */
export function steamGameToItem(g: SteamGame): LibraryItem {
  const direct = directProgressOf(g.appId);
  const downloading = direct ? true : g.downloading;
  return {
    key: `steam::${g.appId}`,
    source: "steam",
    id: g.appId,
    title: steamGameTitle(g),
    developer: steamDeveloper(g.appId),
    version: "—",
    installedVersion: null,
    installed: true,
    installPath: g.installDir ? `${g.library}\\common\\${g.installDir}` : g.library,
    installSize: g.sizeBytes,
    coverUrl: `${STEAM_CDN}/${g.appId}/library_600x900.jpg`,
    heroUrl: `${STEAM_CDN}/${g.appId}/library_hero.jpg`,
    description: "",
    updateAvailable:
      steamUpdatePending(g.stateFlags, downloading, g.preloaded) ||
      Boolean(S.steamDirectUpdates[g.appId]?.updateAvailable),
    downloading,
    bytesDownloaded: direct ? direct.doneBytes : g.bytesDownloaded,
    bytesToDownload: direct ? direct.totalBytes : g.bytesToDownload,
    genres: steamGenres(g.appId),
    releaseYear: steamReleaseYear(g.appId),
    cloudSavesSupported: steamCloudFlag(g.appId),
    dlcCount: S.steamDetails.get(`steam::${g.appId}`)?.dlc.length ?? 0,
  };
}

/** Maps one owned-but-not-installed game: the "Install" action opens Steam. */
export function steamOwnedGameToItem(g: SteamOwnedGame): LibraryItem {
  return {
    key: `steam::${g.appId}`,
    source: "steam",
    id: g.appId,
    title: g.name || g.appId,
    developer: steamDeveloper(g.appId),
    version: "—",
    installedVersion: null,
    installed: false,
    installPath: null,
    installSize: 0,
    coverUrl: `${STEAM_CDN}/${g.appId}/library_600x900.jpg`,
    heroUrl: `${STEAM_CDN}/${g.appId}/library_hero.jpg`,
    description: "",
    updateAvailable: false,
    genres: steamGenres(g.appId),
    releaseYear: steamReleaseYear(g.appId),
    cloudSavesSupported: steamCloudFlag(g.appId),
    dlcCount: S.steamDetails.get(`steam::${g.appId}`)?.dlc.length ?? 0,
  };
}

/** Merges Steam's own playtime (seconds) without lowering local values. */
function mergeSteamPlaytimes(records: Record<string, SteamPlaytime>): void {
  for (const [appId, record] of Object.entries(records)) {
    if (!Number.isFinite(record.seconds) || record.seconds <= 0) continue;
    const key = `steam::${appId}`;
    const existing = S.playtimeMap.get(key);
    if (existing && (existing.total_seconds || 0) >= record.seconds) continue;
    S.playtimeMap.set(key, {
      total_seconds: record.seconds,
      session_count: existing?.session_count ?? 0,
      last_played_timestamp: record.lastPlayed ?? existing?.last_played_timestamp,
      sessions: existing?.sessions,
    });
  }
}

/** Server playtime (minutes) never lowers a locally measured value. */
function mergeOwnedPlaytimes(owned: SteamOwnedGame[]): void {
  for (const g of owned) {
    if (g.playtimeForever <= 0) continue;
    const key = `steam::${g.appId}`;
    const existing = S.playtimeMap.get(key);
    const seconds = g.playtimeForever * 60;
    if (existing && (existing.total_seconds || 0) >= seconds) continue;
    S.playtimeMap.set(key, {
      total_seconds: seconds,
      session_count: existing?.session_count ?? 0,
      last_played_timestamp: existing?.last_played_timestamp,
      sessions: existing?.sessions,
    });
  }
}

/** Refreshes the detected client status (Accounts card and Settings). */
export async function refreshSteamStatus(): Promise<void> {
  try {
    S.steamStatus = await steamStatus();
  } catch {
    // Keep the last known status.
  }
}

/**
 * A compact signature of the fields the open game page paints from the library
 * summary. Comparing it before and after a load avoids rebuilding the page
 * (and losing tab-local DOM state) when a resync changed nothing for it.
 */
function steamModalSnapshot(): { appName: string; state: string } | null {
  const appName = S.currentModalAppName;
  if (!appName?.startsWith("steam::")) return null;
  const s = summaryOf(appName);
  if (!s) return null;
  return {
    appName,
    state: JSON.stringify([
      s.installed,
      s.installed ? s.updateAvailable : false,
      s.installPath,
      s.installedVersion,
      s.version,
      s.installSize,
    ]),
  };
}

/** Keeps an open Steam game page in step with a fresh library snapshot. */
function refreshOpenSteamModal(before: { appName: string; state: string } | null): void {
  const after = steamModalSnapshot();
  if (!after) return;
  if (before && before.appName === after.appName && before.state === after.state) return;
  openEpicModal(after.appName, false, false);
}

/**
 * Reads installed games, the owned library (when signed in) and playtime, then
 * repaints. Installed manifests paint first; the owned library (network) merges
 * in behind them, so a slow or offline connection never hides local games.
 *
 * Returns the owned-library error message (or `null`), so the caller can react
 * to an expired session.
 */
async function loadSteamLibraryOnce(force = false): Promise<string | null> {
  S.steamLibrarySyncing = true;
  const modalBefore = steamModalSnapshot();
  // The boot hydration may not have finished yet; one cheap status check keeps
  // the owned fetch from being skipped (no network while no login is pending).
  if (S.steamAuth === null) {
    try {
      S.steamAuth = await steamLoginStatus();
    } catch {
      // Stay signed out.
    }
  }
  let installed: SteamGame[];
  try {
    const [games, playtimes, status, metadata] = await Promise.all([
      steamListInstalled(),
      steamSyncPlaytime(),
      // The client status also feeds the Accounts page.
      steamStatus().catch(() => null),
      // The client's own app cache carries the studio name and genres offline.
      steamAppMetadata().catch((): Record<string, SteamAppMetadata> => ({})),
    ]);
    installed = games.filter((g) => !isSteamLibraryNoise(g.appId, g.name));
    S.steamGames = installed;
    S.steamStatus = status;
    setSteamMetadata(metadata);
    mergeSteamPlaytimes(playtimes);
    setSteamSummaries(games.filter((g) => !isSteamLibraryNoise(g.appId, g.name)).map(steamGameToItem));
  } catch {
    S.steamLibrarySyncing = false;
    // A locked/missing manifest is not "Steam has no games": keep the last
    // snapshot and let the next client watcher pass replace it.
    scheduleRender();
    return null;
  }
  scheduleRender();

  if (S.steamAuth?.state !== "signed_in" || S.offlineMode) {
    // Offline: the installed list above is the library, nothing else to fetch.
    S.steamOwnedCount = 0;
    S.steamSharedIds = new Set();
    S.steamLibrarySyncing = false;
    refreshOpenSteamModal(modalBefore);
    return null;
  }

  let error: string | null = null;
  try {
    const result = await steamOwnedGames(force);
    S.steamOwnedCount = result.gameCount;
    mergeOwnedPlaytimes(result.games);
    // The store's titles arrive here, and an installed game needs them too: its
    // manifest can carry `appid_637650` while Steam updates or verifies it.
    for (const g of result.games) rememberOwnedName(g.appId, g.name);
    // Steam Families: games other members share with this account never appear
    // in the owned list, so they are merged here as "install through Steam".
    const shared = await steamFamilySharedApps(force).catch(() => []);
    for (const g of shared) rememberOwnedName(g.appId, g.name);

    const installedIds = new Set(installed.map((g) => g.appId));
    const items = installed.filter((g) => !isSteamLibraryNoise(g.appId, g.name)).map(steamGameToItem);
    for (const g of result.games) {
      if (installedIds.has(g.appId) || isSteamLibraryNoise(g.appId, g.name)) continue;
      items.push(steamOwnedGameToItem(g));
    }
    S.steamSharedIds = new Set();
    const ownedIds = new Set(result.games.map((g) => g.appId));
    for (const g of shared) {
      if (installedIds.has(g.appId) || ownedIds.has(g.appId)) continue;
      if (isSteamLibraryNoise(g.appId, g.name)) continue;
      S.steamSharedIds.add(`steam::${g.appId}`);
      items.push(
        steamOwnedGameToItem({
          appId: g.appId,
          name: g.name,
          playtimeForever: 0,
          playtimeTwoWeeks: 0,
          iconUrl: "",
        }),
      );
    }
    for (const item of items) {
      if (S.steamDirectUpdates[item.id]?.updateAvailable) item.updateAvailable = true;
    }
    setSteamSummaries(items);
  } catch (e) {
    // Offline or an expired session: installed games stay on screen, but a
    // failure must not make a signed-in Steam library look empty.
    error = String(e);
    if (!ownedErrorNotified && error !== "@t:steam.err.notSignedIn") {
      ownedErrorNotified = true;
      notify({ kind: "error", title: t("steam.libraryErrorTitle"), body: localizeMessage(error) });
    }
  } finally {
    S.steamLibrarySyncing = false;
    refreshOpenSteamModal(modalBefore);
  }
  scheduleRender();
  void syncUncachedLibraryIgdb(1200);
  checkAndPollSteamDownloads();
  return error;
}

let steamLibraryInFlight: { promise: Promise<string | null>; force: boolean } | null = null;

/**
 * Boot, the account card, a post-action resync and the manual refresh can all
 * ask for the Steam library at once. They share the pass that is already
 * reading the manifests instead of running four identical reads (installed
 * list, playtime, client metadata, owned games and family sharing) in
 * parallel. A forced refresh never joins a non-forced pass, though: that pass
 * may answer the owned list from cache, so the forced one runs right after it.
 */
export function loadSteamLibrary(force = false): Promise<string | null> {
  const running = steamLibraryInFlight;
  if (running && (running.force || !force)) return running.promise;
  const promise = (running ? running.promise.catch(() => null) : Promise.resolve(null))
    .then(() => loadSteamLibraryOnce(force))
    .finally(() => {
      if (steamLibraryInFlight?.promise === promise) steamLibraryInFlight = null;
    });
  steamLibraryInFlight = { promise, force };
  return promise;
}

/**
 * One-shot resync after an action was handed to the Steam client. Steam creates
 * the download folder or drops the manifest a few seconds after the hand-off,
 * so the grid is re-read once; a single timer keeps the idle launcher free of
 * polling (the client stays the source of truth for progress).
 */
let steamResyncTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleSteamLibraryResync(delayMs = 6000): void {
  if (steamResyncTimer !== null) clearTimeout(steamResyncTimer);
  steamResyncTimer = setTimeout(() => {
    steamResyncTimer = null;
    void loadSteamLibrary();
  }, delayMs);
}

/** Latest bytes/s for a live Steam transfer. The manifest itself does not move every second. */
const steamLiveSpeed = new Map<string, number>();
/** App whose Steam chart is being sampled; a change resets the history. */
let steamChartAppId = "";
/** Byte total at the moment a transfer started, so a stale number is not shown as live. */
const steamAwaitFloor = new Map<string, number>();
const steamAwaitSince = new Map<string, number>();
/** Keeps the row on screen while Steam is between "stopped" and the next sample. */
const steamKeepUntil = new Map<string, number>();
const STEAM_AWAIT_MS = 8000;
/**
 * How long a transferring row survives a manifest gap (a phase change, a
 * paused-then-resumed job). Too short and the row vanished mid-update while
 * Steam was still staging; a truly paused job still drops after this window.
 */
const STEAM_KEEP_MS = 30000;

function beginSteamAwait(appId: string, bytes: number): void {
  // Only the first call opens the window. The keep branch runs on every
  // snapshot while Steam is between samples, and extending the deadline there
  // kept the row (and its spinner) alive forever after a transfer finished.
  if (steamAwaitSince.has(appId)) return;
  steamAwaitSince.set(appId, Date.now());
  steamAwaitFloor.set(appId, bytes);
  steamKeepUntil.set(appId, Date.now() + STEAM_KEEP_MS);
}

function clearSteamAwait(appId: string): void {
  steamAwaitSince.delete(appId);
  steamAwaitFloor.delete(appId);
}

/** True while the row should show a spinner instead of a stale or empty counter. */
export function steamDownloadWaiting(appId: string): boolean {
  const since = steamAwaitSince.get(appId);
  if (since == null) return false;
  if (Date.now() - since > STEAM_AWAIT_MS) {
    clearSteamAwait(appId);
    return false;
  }
  return true;
}

/** Steam's "Ağ" figure is decimal MB/s (1.8 MB/s), not a 1024-based KB/s value. */
function steamNetSpeed(bytesPerSec: number): string {
  const mb = bytesPerSec / 1_000_000;
  if (mb >= 0.1) return `${mb.toFixed(1)} MB/s`;
  return `${(bytesPerSec / 1_000).toFixed(1)} KB/s`;
}

/** Percent, byte pair, and speed for one Steam transfer. `pct` is null when Steam has no total yet. */
export function steamDownloadLabel(g: Pick<SteamGame, "bytesDownloaded" | "bytesToDownload">, perSec = 0): { pct: number | null; text: string } {
  const total = g.bytesToDownload > 0 ? g.bytesToDownload : 0;
  const got = Math.max(0, g.bytesDownloaded > 0 ? g.bytesDownloaded : 0);
  const pct = total > 0 ? Math.min(100, Math.round((Math.min(got, total) / total) * 100)) : null;
  const bytes = total > 0 ? `${fmtBytes(Math.min(got, total))} / ${fmtBytes(total)}` : "";
  const speed = perSec > 0 ? steamNetSpeed(perSec) : "";
  const text = [pct !== null ? `%${pct}` : "", bytes, speed].filter(Boolean).join(" · ") || t("steam.downloadingHint");
  return { pct, text };
}

/** Writes the live percent into download rows. A full re-render can leave the old 0% behind. */
function paintSteamDownloadRows(games: SteamGame[]): void {
  let paintedSpeed = false;
  for (const g of games) {
    if (!g.downloading) continue;
    const waiting = steamDownloadWaiting(g.appId);
    const { pct, text } = steamDownloadLabel(g, steamLiveSpeed.get(g.appId) ?? 0);
    const shown = waiting ? t("common.calculating") : text;
    const id = `steam::${g.appId}`;
    const label = pct !== null ? t("common.downloading", { p: pct }) : t("steam.downloading");
    document.querySelectorAll(`[data-dlbtn="${id}"]`).forEach((el) => {
      const span = el.querySelector("span");
      if (span) {
        span.textContent = label;
      } else {
        const svg = el.querySelector("svg");
        if (svg) el.innerHTML = `${svg.outerHTML} ${label}`;
        else el.textContent = label;
      }
    });
    document.querySelectorAll<HTMLElement>(`[data-tv-dlbar="${id}"]`).forEach((bar) => {
      if (pct !== null) bar.style.width = `${pct}%`;
    });
    document.querySelectorAll(`[data-steam-dl="${g.appId}"]`).forEach((meta) => {
      meta.classList.toggle("is-wait", waiting);
      meta.textContent = shown;
    });
    document.querySelectorAll<HTMLElement>(`[data-steam-dlbar="${g.appId}"]`).forEach((bar) => {
      if (pct !== null) bar.style.width = `${pct}%`;
    });
    if (!paintedSpeed) {
      const chip = document.querySelector(".tv-status-chip.is-dl .tv-dl-speed");
      if (chip && !(S.activeDlMetrics && !S.activeDlMetrics.done && S.activeDlMetrics.speedBytes > 0)) {
        chip.textContent = pct !== null ? `%${pct}` : t("steam.downloading");
        paintedSpeed = true;
      }
    }
  }
}

/** Applies a fresh installed/downloading snapshot without hitting the owned-games API. */
export function applySteamInstalledSnapshot(games: SteamGame[]): boolean {
  const previous = S.steamGames.filter((g) => g.downloading).map((g) => ({ ...g }));
  // The manifest is only rewritten at phase changes, so a watcher flush in the
  // middle of a transfer often carries a lower or zero counter. The pulse's
  // log projection is ahead of it; never blink a moving row back to zero.
  const previousById = new Map(previous.map((g) => [g.appId, g]));
  S.steamGames = games
    .filter((g) => !isSteamLibraryNoise(g.appId, g.name))
    .map((g) => {
      const prev = previousById.get(g.appId);
      if (!prev) return g;
      const bytesDownloaded = Math.max(g.bytesDownloaded, prev.bytesDownloaded);
      const bytesToDownload = Math.max(g.bytesToDownload, prev.bytesToDownload);
      return bytesDownloaded === g.bytesDownloaded && bytesToDownload === g.bytesToDownload
        ? g
        : { ...g, bytesDownloaded, bytesToDownload };
    });
  const now = Date.now();
  const liveIds = new Set(S.steamGames.filter((g) => g.downloading).map((g) => g.appId));
  for (const prev of previous) {
    if (liveIds.has(prev.appId)) {
      steamKeepUntil.set(prev.appId, now + STEAM_KEEP_MS);
      continue;
    }
    const fresh = games.find((g) => g.appId === prev.appId);
    // Every byte already on disk means the transfer finished: finalize at once
    // instead of holding the row with a spinner. Steam also clears the byte
    // counters when it commits the new build, so a fully-installed manifest
    // with UpdateRequired cleared proves completion even with zero counters.
    // A paused or queued job keeps UpdateRequired set and rides the keep window.
    const applied = fresh != null
      && (fresh.stateFlags & 4) !== 0
      && (fresh.stateFlags & 2) === 0
      && !fresh.preloaded;
    const finished = fresh != null
      && (applied || (fresh.bytesToDownload > 0 && fresh.bytesDownloaded >= fresh.bytesToDownload));
    const until = steamKeepUntil.get(prev.appId) ?? 0;
    if (finished || until <= now) {
      clearSteamAwait(prev.appId);
      steamKeepUntil.delete(prev.appId);
      // Only a finished transfer joins the Downloads tab's completed list, with
      // the size of that transfer (an update moves a fraction of the install).
      if (finished) pushRecentInstall(`steam::${prev.appId}`, fresh?.bytesToDownload || prev.bytesToDownload);
      continue;
    }
    // Steam drops the row for a moment when an update starts. Keep it, and
    // show the spinner until a newer byte sample arrives.
    const existing = S.steamGames.find((g) => g.appId === prev.appId);
    if (existing) existing.downloading = true;
    else S.steamGames.push({ ...prev, downloading: true });
    beginSteamAwait(prev.appId, prev.bytesDownloaded);
  }
  for (const g of S.steamGames) {
    if (!g.downloading) continue;
    const was = previous.find((p) => p.appId === g.appId && p.downloading);
    if (!was) beginSteamAwait(g.appId, 0);
  }
  const byId = new Map(S.steamGames.map((g) => [g.appId, g]));
  let changed = false;
  let structural = false;
  const next: LibraryItem[] = [];
  const seen = new Set<string>();

  for (const item of S.steamSummaries) {
    if (isSteamLibraryNoise(item.id, item.title)) {
      changed = true;
      structural = true;
      continue;
    }
    seen.add(item.id);
    const g = byId.get(item.id);
    if (!g) {
      if (item.installed || item.downloading) {
        changed = true;
        structural = true;
        next.push({ ...item, installed: false, downloading: false, updateAvailable: false, bytesDownloaded: 0, bytesToDownload: 0 });
      } else {
        next.push(item);
      }
      continue;
    }
    const direct = directProgressOf(g.appId);
    const downloading = direct ? true : g.downloading;
    // A running direct job masks the manifest's UpdateRequired flag because the
    // transfer is launcher-owned. Keep the pending-update marker alive while
    // it runs, so cancelling or failing the job can offer the update again
    // instead of leaving the card without any update or download action.
    const pendingAcfUpdate = steamUpdatePending(g.stateFlags, direct ? false : downloading, g.preloaded);
    const updateAvailable =
      pendingAcfUpdate ||
      Boolean(S.steamDirectUpdates[g.appId]?.updateAvailable) ||
      (Boolean(direct) && item.updateAvailable);
    const installed = g.installDir.length > 0 || (g.stateFlags & 4) !== 0;
    const title = steamGameTitle(g);
    // A placeholder name ("appid 739") must not overwrite a real title.
    const titleChanged = !isSteamPlaceholderName(title) && item.title !== title;
    // Size and byte counters move on every Steam write during an update.
    // They must not rebuild the 800+ game library or wipe the grid.
    const sizeChanged = g.sizeBytes > 0 && item.installSize !== g.sizeBytes;
    // A transferring row's counter comes from the pulse, not this flush: the
    // manifest lags behind the log and dips whenever a phase ends. A direct
    // update reads its counters from the transfer instead so a library
    // snapshot cannot reset its row or bring back the update button.
    const bytesDownloaded = direct
      ? direct.doneBytes
      : downloading ? Math.max(item.bytesDownloaded ?? 0, g.bytesDownloaded) : g.bytesDownloaded;
    const bytesToDownload = direct
      ? direct.totalBytes
      : downloading ? Math.max(item.bytesToDownload ?? 0, g.bytesToDownload) : g.bytesToDownload;
    const stateChanged = item.installed !== installed
      || item.downloading !== downloading
      || item.updateAvailable !== updateAvailable
      || titleChanged;
    const progressChanged = sizeChanged
      || item.bytesDownloaded !== bytesDownloaded
      || item.bytesToDownload !== bytesToDownload;
    if (stateChanged || progressChanged) {
      if (!item.updateAvailable && updateAvailable) {
        notify({ kind: "update", title: t("notif.updateAvailable", { title: item.title }), appName: item.key });
      }
      changed = true;
      if (stateChanged) structural = true;
      item.installed = installed;
      item.downloading = downloading;
      item.bytesDownloaded = bytesDownloaded;
      item.bytesToDownload = bytesToDownload;
      item.updateAvailable = updateAvailable;
      if (g.sizeBytes > 0) item.installSize = g.sizeBytes;
      if (!isSteamPlaceholderName(title)) item.title = title;
      next.push(item);
    } else {
      next.push(item);
    }
  }

  for (const g of S.steamGames) {
    if (seen.has(g.appId)) continue;
    // A downloading row without a resolvable title stays off the library; the
    // manifest name is a placeholder until Steam finishes the update.
    if (g.downloading && isSteamPlaceholderName(steamGameTitle(g))) continue;
    next.push(steamGameToItem(g));
    changed = true;
    structural = true;
  }

  // The downloads row can still say 0% after a later render used a stale
  // snapshot. Paint from the merged list so a manifest flush cannot blink a
  // moving row back to zero.
  paintSteamDownloadRows(S.steamGames);
  if (!changed) {
    checkAndPollSteamDownloads();
    return false;
  }
  // Progress-only writes keep the existing objects (already mutated above).
  // Replacing the list rebuilds every store map and throws away the library
  // sort cache, which hitch the UI on every manifest write.
  if (structural) setSteamSummaries(next);
  updateBadge();
  if (structural) {
    scheduleRender();
    if (S.currentModalAppName?.startsWith("steam::")) {
      openEpicModal(S.currentModalAppName, false, false);
    }
  } else {
    for (const g of S.steamGames) {
      if (!g.downloading) continue;
      patchLibraryCardDom(`steam::${g.appId}`);
    }
  }
  checkAndPollSteamDownloads();
  return true;
}

/**
 * Lightweight active-download poller.
 * Runs ONLY while at least one Steam game is actively downloading, stopping
 * immediately when downloads finish so the idle launcher uses 0 CPU.
 */
let steamActiveDlPollTimer: ReturnType<typeof setTimeout> | null = null;

export function checkAndPollSteamDownloads(): void {
  const hasDownloading = S.steamGames.some((g) => g.downloading);
  if (!hasDownloading) {
    if (steamActiveDlPollTimer !== null) {
      clearTimeout(steamActiveDlPollTimer);
      steamActiveDlPollTimer = null;
    }
    return;
  }
  if (steamActiveDlPollTimer !== null) return;

  const poll = async () => {
    steamActiveDlPollTimer = null;
    if (!S.steamGames.some((g) => g.downloading)) return;

    await pulseSteamDownloads();
    // A full library scan on this timer used to pile up. The pulse only arms
    // the next tick when it did not already do that itself.
    if (steamActiveDlPollTimer === null) checkAndPollSteamDownloads();
  };

  steamActiveDlPollTimer = setTimeout(poll, 1000);
}

/** Moves the on-screen counter every second. The manifest is not rewritten that often. */
async function pulseSteamDownloads(): Promise<void> {
  let rows: Awaited<ReturnType<typeof steamDownloadLive>>;
  try {
    rows = await steamDownloadLive();
  } catch {
    return;
  }
  if (rows.length === 0) {
    steamLiveSpeed.clear();
    S.steamSpeedBytes = 0;
    steamChartAppId = "";
    await refreshSteamInstalled();
    return;
  }
  const seen = new Set<string>();
  for (const row of rows) {
    seen.add(row.appId);
    if (row.bytesPerSec > 0) steamLiveSpeed.set(row.appId, row.bytesPerSec);
    else steamLiveSpeed.delete(row.appId);
    const floor = steamAwaitFloor.get(row.appId) ?? 0;
    if (row.bytesPerSec > 0 || row.bytesDownloaded > floor) clearSteamAwait(row.appId);
    const game = S.steamGames.find((g) => g.appId === row.appId);
    if (!game) continue;
    game.downloading = true;
    game.bytesDownloaded = row.bytesDownloaded;
    game.bytesToDownload = row.bytesToDownload;
    const item = S.steamSummaries.find((entry) => entry.id === row.appId);
    if (item) {
      item.downloading = true;
      item.bytesDownloaded = row.bytesDownloaded;
      item.bytesToDownload = row.bytesToDownload;
    }
  }
  for (const id of [...steamLiveSpeed.keys()]) {
    if (!seen.has(id)) steamLiveSpeed.delete(id);
  }
  // The Downloads page's Steam card samples S.steamSpeedBytes once a second
  // through the shared chart timer; a new job starts its chart from zero.
  const lead = S.steamGames.find((g) => g.downloading);
  S.steamSpeedBytes = lead ? (steamLiveSpeed.get(lead.appId) ?? 0) : 0;
  if (lead && lead.appId !== steamChartAppId) {
    steamChartAppId = lead.appId;
    S.steamPeakSpeedBytes = 0;
    S.steamSpeedHistory.fill(0);
  }
  paintSteamDownloadRows(S.steamGames);
}

/** One scan at a time. The file watcher and the download poller both call this. */
let steamScanInFlight: Promise<void> | null = null;

/** Re-reads local Steam manifests after the client writes an update or download. */
export function refreshSteamInstalled(): Promise<void> {
  if (steamScanInFlight) return steamScanInFlight;
  steamScanInFlight = (async () => {
    try {
      applySteamInstalledSnapshot(await steamListInstalled());
    } catch {
      // Keep the last snapshot.
    } finally {
      steamScanInFlight = null;
    }
  })();
  return steamScanInFlight;
}

let steamRunningPoll: number | null = null;

/** Reconciles Steam's own Running flag every few seconds. The backend watcher
 * emits changes, but a missed event used to leave an open game looking closed
 * in the drawer; this poll only adds state and never clears it. */
async function syncSteamRunningState(): Promise<void> {
  const ids = await steamWatchRunning();
  let changed = false;
  for (const id of ids) {
    const key = `steam::${id}`;
    // A game the poll found (started from Steam, or already open at boot) still
    // needs its unlock watcher; the helper ignores a session already armed.
    watchSteamAchievements(key);
    if (S.runningGames.has(key)) continue;
    S.runningGames.add(key);
    pushRecent(key);
    changed = true;
  }
  if (changed) scheduleRender();
}

export function startSteamLibraryWatch(): void {
  if (!isTauri) return;
  void invoke("steam_watch_library").catch(() => {});
  // Steam's own Running flag also covers games the launcher did not start:
  // a game already open at boot lands in the running and recent lists.
  void syncSteamRunningState().catch(() => {});
  if (steamRunningPoll === null) {
    steamRunningPoll = window.setInterval(() => {
      // A hidden launcher does not need to repaint Steam badges every 15s;
      // the next visible tick catches up in one call.
      if (document.visibilityState === "visible") {
        void syncSteamRunningState().catch(() => {});
      }
    }, 15_000);
  }
}
