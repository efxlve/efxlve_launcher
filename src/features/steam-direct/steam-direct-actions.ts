/**
 * Steam direct-download status and update check actions.
 *
 * Steam Direct reuses the launcher's single Steam account session from
 * Accounts instead of keeping a second sign-in. An older saved account token
 * that cannot log on to Steam's CM network reports `reauth` until the user
 * signs in again in Accounts.
 */

import { offlineReady } from "../../core/offline";
import { render } from "../../core/render";
import { S } from "../../core/state";
import {
  steamDirectCheckUpdates,
  steamDirectStatus,
  type SteamDirectStatus,
  type SteamDirectUpdate,
} from "../../steam";

const STEAM_DIRECT_PAUSED_KEY = "efxlve.steamDirectPaused.v1";
let directUpdatesGeneration = 0;

/** Steam account id that owns the current direct-download UI state. */
function currentSteamAccountId(): string {
  return S.steamAuth?.steamId || S.steamDirectStatus?.auth.steamId || "";
}

/** Keeps explicitly paused jobs across app restarts; the partial files stay. */
export function persistSteamDirectPaused(): void {
  try {
    const accountId = currentSteamAccountId();
    const entries = Object.values(S.steamDirectPaused).map((entry) => ({
      ...entry,
      steamId: entry.steamId || accountId,
    }));
    localStorage.setItem(
      STEAM_DIRECT_PAUSED_KEY,
      JSON.stringify({ version: 1, entries }),
    );
  } catch {
    // Storage can be disabled; the in-memory pause rows still work.
  }
}

function normalizePausedEntry(
  raw: unknown,
): (typeof S.steamDirectPaused)[string] | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  if (
    typeof entry.appId !== "string" ||
    !entry.appId ||
    typeof entry.appName !== "string" ||
    !entry.appName ||
    typeof entry.title !== "string" ||
    !entry.title
  ) {
    return null;
  }
  const amount = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
  const plan =
    entry.plan && typeof entry.plan === "object"
      ? (entry.plan as import("../../steam").SteamDirectPlan)
      : null;
  return {
    appId: entry.appId,
    appName: entry.appName,
    title: entry.title,
    steamId: typeof entry.steamId === "string" ? entry.steamId : "",
    library: typeof entry.library === "string" ? entry.library : null,
    language: typeof entry.language === "string" ? entry.language : null,
    plan,
    doneBytes: amount(entry.doneBytes),
    totalBytes: amount(entry.totalBytes),
  };
}

/** Restores pause rows before the first Downloads render. */
export function restoreSteamDirectPaused(): void {
  try {
    const raw = localStorage.getItem(STEAM_DIRECT_PAUSED_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { version?: number; entries?: unknown };
    if (parsed.version !== 1 || !Array.isArray(parsed.entries)) return;
    const entries = parsed.entries
      .map(normalizePausedEntry)
      .filter((entry): entry is (typeof S.steamDirectPaused)[string] => entry !== null);
    S.steamDirectPaused = Object.fromEntries(entries.map((entry) => [entry.appId, entry]));
  } catch {
    // A stale or malformed entry must never break startup.
  }
}

/**
 * Drops account-scoped Steam Direct UI state on logout, account switch or
 * removal. Paused rows belong to the signed-in account; keeping them would let
 * another account resume the old account's game or leave dead rows behind.
 */
export function resetSteamDirectSessionState(): void {
  directUpdatesGeneration += 1;
  S.steamDirectPaused = {};
  S.steamDirectPauseRequested.clear();
  S.steamDirectCleanupRequested.clear();
  S.steamDirectNeedsRepair.clear();
  S.steamDirectInstalling.clear();
  S.steamDirectVerifying.clear();
  S.steamDirectMoving.clear();
  S.steamDirectProgress = {};
  S.steamDirectApps = {};
  S.steamDirectJobMeta = {};
  S.steamDirectBusy = false;
  S.steamDirectPlan = null;
  persistSteamDirectPaused();
}

/**
 * Drops paused rows that belong to another Steam account (or to no signed-in
 * account). Runs after the shared account status hydrates so a session
 * invalidated in the background cannot leave the previous account's transfers
 * ready to resume under the next sign-in.
 */
export function pruneSteamDirectPausedForAccount(): void {
  const status = S.steamDirectStatus;
  if (!status) return;
  const accountId = status.auth.steamId || S.steamAuth?.steamId || "";
  const signedOut = status.auth.state === "idle";
  let changed = false;
  for (const entry of Object.values(S.steamDirectPaused)) {
    if (signedOut || !accountId || entry.steamId !== accountId) {
      delete S.steamDirectPaused[entry.appId];
      changed = true;
    }
  }
  if (changed) persistSteamDirectPaused();
}

/** Maps the launcher locale to a Steam depot language name. */
export function steamDepotLanguage(language: string): string {
  const map: Record<string, string> = {
    ar: "arabic",
    de: "german",
    en: "english",
    es: "spanish",
    fr: "french",
    hi: "english",
    it: "italian",
    ja: "japanese",
    ko: "korean",
    pl: "polish",
    "pt-BR": "brazilian",
    ru: "russian",
    th: "thai",
    tr: "turkish",
    "zh-Hans": "schinese",
    "zh-Hant": "tchinese",
  };
  return map[language] || map[language.split("-")[0]] || "english";
}

function applyStatus(status: SteamDirectStatus): void {
  S.steamDirectStatus = status;
  S.steamDirectEnabled = status.enabled;
}

/** Loads the shared account status used by Steam Direct. */
export async function hydrateSteamDirectStatus(): Promise<void> {
  try {
    applyStatus(await steamDirectStatus());
    pruneSteamDirectPausedForAccount();
  } catch {
    // Keep the last known status; the settings row simply stays unavailable.
  }
}

/** Refreshes direct status and update markers after the shared account changes. */
export async function refreshSteamDirectAfterAccountChange(): Promise<void> {
  directUpdatesGeneration += 1;
  applySteamDirectUpdates([]);
  await hydrateSteamDirectStatus();
  if (S.steamDirectEnabled && S.steamDirectStatus?.auth.state === "signed_in") {
    void refreshSteamDirectUpdates();
  }
  render();
}

/** Stores live update rows and marks the matching Steam library items. */
export function applySteamDirectUpdates(updates: SteamDirectUpdate[]): void {
  const previous = S.steamDirectUpdates;
  const next: Record<string, SteamDirectUpdate> = {};
  for (const update of updates) {
    if (update.updateAvailable) next[update.appId] = update;
  }
  S.steamDirectUpdates = next;
  // A refresh is authoritative: clear badges that are no longer reported,
  // otherwise a game updated by Steam would keep the launcher's old marker.
  for (const appId of Object.keys(previous)) {
    if (!next[appId]) clearSteamDirectUpdate(appId);
  }
  for (const update of Object.values(next)) {
    const key = `steam::${update.appId}`;
    const item = S.steamSummariesMap.get(key) ?? S.steamSummaries.find((row) => row.key === key);
    if (item && !item.updateAvailable) {
      item.updateAvailable = true;
      const unified = S.allGamesMap.get(key);
      if (unified && unified !== item) unified.updateAvailable = true;
    }
  }
  S.libraryDataRev++;
}

/** Checks every launcher-managed direct install against the live build. */
export async function refreshSteamDirectUpdates(): Promise<void> {
  await offlineReady();
  if (S.offlineMode) return;
  if (!S.steamDirectEnabled) return;
  const auth = S.steamDirectStatus?.auth.state;
  if (auth !== "signed_in") return;
  const generation = ++directUpdatesGeneration;
  try {
    const updates = await steamDirectCheckUpdates();
    // An account change/disable during the request invalidates this answer.
    if (
      generation !== directUpdatesGeneration ||
      !S.steamDirectEnabled ||
      S.steamDirectStatus?.auth.state !== "signed_in"
    ) {
      return;
    }
    applySteamDirectUpdates(updates ?? []);
  } catch {
    // An offline or closed session keeps the previous list.
  }
}

export function setSteamDirectUpdate(update: SteamDirectUpdate): void {
  S.steamDirectUpdates[update.appId] = update;
  if (!update.updateAvailable) {
    clearSteamDirectUpdate(update.appId);
    return;
  }
  const key = `steam::${update.appId}`;
  const item = S.steamSummariesMap.get(key) ?? S.steamSummaries.find((row) => row.key === key);
  if (item && !item.updateAvailable) {
    item.updateAvailable = true;
    const unified = S.allGamesMap.get(key);
    if (unified && unified !== item) unified.updateAvailable = true;
    S.libraryDataRev++;
  }
}

export function clearSteamDirectUpdate(appId: string): void {
  if (S.steamDirectUpdates[appId]) {
    delete S.steamDirectUpdates[appId];
  }
  const key = `steam::${appId}`;
  const item = S.steamSummariesMap.get(key) ?? S.steamSummaries.find((row) => row.key === key);
  if (item?.updateAvailable && !S.steamGames.find((game) => game.appId === appId)?.downloading) {
    // The direct check is authoritative for launcher-managed installs. Clear
    // the marker even when the ACF row is gone (uninstalled game).
    const acf = S.steamGames.find((game) => game.appId === appId);
    if (!acf || (acf.stateFlags & 2) === 0) {
      item.updateAvailable = false;
      const unified = S.allGamesMap.get(key);
      if (unified && unified !== item) unified.updateAvailable = false;
      S.libraryDataRev++;
    }
  }
}
