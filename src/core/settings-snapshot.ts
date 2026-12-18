/**
 * Last local settings answer, kept so Settings can paint from disk before the
 * IPC batch that reads install folders, keys and cache sizes.
 *
 * These values are local and change rarely. The snapshot is trusted for a day;
 * a settings entry writes it back, and `pagehide` flushes late changes.
 */

import { SETTINGS_SNAPSHOT_KEY } from "./constants";
import { S } from "./state";

/** A snapshot older than this is ignored; the full read takes over. */
export const SETTINGS_SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface SettingsSnapshot {
  savedAt: number;
  epicSettingsCache: typeof S.epicSettingsCache;
  epicDefaultDir: string;
  steamGridApiKey: string | null;
  screenshotDir: string;
  steamApiKey: string | null;
  gogInstallDir: string;
  gogDefaultDir: string;
  startWithWindows: boolean;
  gogCometEnabled: boolean;
  amazonInstallDir: string;
  amazonDefaultDir: string;
  eaInstallDir: string;
  eaDefaultDir: string;
  ubiInstallDir: string;
  ubiDefaultDir: string;
  rockstarInstallDir: string;
  rockstarDefaultDir: string;
  battlenetInstallDir: string;
  battlenetDefaultDir: string;
  xboxInstallDir: string;
  xboxDefaultDir: string;
  screenshotScanRoots: string[];
  screenshotScanAll: boolean;
  screenshotScanSubfolders: boolean;
  pictureCacheBytes: number | null;
  achievementNotificationOptions: typeof S.achievementNotificationOptions;
  igdbConfigured: boolean;
  igdbClientId: string;
  igdbMode: typeof S.igdbMode;
  igdbProxyUrl: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function bool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function clearSettingsSnapshot(): void {
  try {
    localStorage.removeItem(SETTINGS_SNAPSHOT_KEY);
  } catch {
    // Storage is optional.
  }
}

/**
 * Restores the last settings values into `S` and returns their timestamp.
 * Returns 0 when the snapshot is missing, stale or malformed.
 */
export function loadSettingsSnapshot(now = Date.now()): number {
  try {
    const raw = localStorage.getItem(SETTINGS_SNAPSHOT_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as Partial<SettingsSnapshot>;
    if (
      typeof parsed.savedAt !== "number" ||
      now - parsed.savedAt > SETTINGS_SNAPSHOT_MAX_AGE_MS
    ) {
      clearSettingsSnapshot();
      return 0;
    }

    if (isRecord(parsed.epicSettingsCache)) {
      S.epicSettingsCache = parsed.epicSettingsCache as typeof S.epicSettingsCache;
    }
    const epicDefaultDir = text(parsed.epicDefaultDir);
    if (epicDefaultDir !== null) S.epicDefaultDir = epicDefaultDir;
    if (parsed.steamGridApiKey === null || typeof parsed.steamGridApiKey === "string") {
      S.steamGridApiKey = parsed.steamGridApiKey;
    }
    const screenshotDir = text(parsed.screenshotDir);
    if (screenshotDir !== null) S.screenshotDir = screenshotDir;
    if (parsed.steamApiKey === null || typeof parsed.steamApiKey === "string") {
      S.steamApiKey = parsed.steamApiKey;
    }
    const gogInstallDir = text(parsed.gogInstallDir);
    if (gogInstallDir !== null) S.gogInstallDir = gogInstallDir;
    const gogDefaultDir = text(parsed.gogDefaultDir);
    if (gogDefaultDir !== null) S.gogDefaultDir = gogDefaultDir;
    const startWithWindows = bool(parsed.startWithWindows);
    if (startWithWindows !== null) S.startWithWindows = startWithWindows;
    const gogCometEnabled = bool(parsed.gogCometEnabled);
    if (gogCometEnabled !== null) S.gogCometEnabled = gogCometEnabled;
    const amazonInstallDir = text(parsed.amazonInstallDir);
    if (amazonInstallDir !== null) S.amazonInstallDir = amazonInstallDir;
    const amazonDefaultDir = text(parsed.amazonDefaultDir);
    if (amazonDefaultDir !== null) S.amazonDefaultDir = amazonDefaultDir;
    const eaInstallDir = text(parsed.eaInstallDir);
    if (eaInstallDir !== null) S.eaInstallDir = eaInstallDir;
    const eaDefaultDir = text(parsed.eaDefaultDir);
    if (eaDefaultDir !== null) S.eaDefaultDir = eaDefaultDir;
    const ubiInstallDir = text(parsed.ubiInstallDir);
    if (ubiInstallDir !== null) S.ubiInstallDir = ubiInstallDir;
    const ubiDefaultDir = text(parsed.ubiDefaultDir);
    if (ubiDefaultDir !== null) S.ubiDefaultDir = ubiDefaultDir;
    const rockstarInstallDir = text(parsed.rockstarInstallDir);
    if (rockstarInstallDir !== null) S.rockstarInstallDir = rockstarInstallDir;
    const rockstarDefaultDir = text(parsed.rockstarDefaultDir);
    if (rockstarDefaultDir !== null) S.rockstarDefaultDir = rockstarDefaultDir;
    const battlenetInstallDir = text(parsed.battlenetInstallDir);
    if (battlenetInstallDir !== null) S.battlenetInstallDir = battlenetInstallDir;
    const battlenetDefaultDir = text(parsed.battlenetDefaultDir);
    if (battlenetDefaultDir !== null) S.battlenetDefaultDir = battlenetDefaultDir;
    const xboxInstallDir = text(parsed.xboxInstallDir);
    if (xboxInstallDir !== null) S.xboxInstallDir = xboxInstallDir;
    const xboxDefaultDir = text(parsed.xboxDefaultDir);
    if (xboxDefaultDir !== null) S.xboxDefaultDir = xboxDefaultDir;
    if (Array.isArray(parsed.screenshotScanRoots)) {
      S.screenshotScanRoots = parsed.screenshotScanRoots.filter(
        (root): root is string => typeof root === "string",
      );
    }
    const screenshotScanAll = bool(parsed.screenshotScanAll);
    if (screenshotScanAll !== null) S.screenshotScanAll = screenshotScanAll;
    const screenshotScanSubfolders = bool(parsed.screenshotScanSubfolders);
    if (screenshotScanSubfolders !== null) S.screenshotScanSubfolders = screenshotScanSubfolders;
    if (parsed.pictureCacheBytes === null || typeof parsed.pictureCacheBytes === "number") {
      S.pictureCacheBytes = parsed.pictureCacheBytes;
    }
    if (isRecord(parsed.achievementNotificationOptions)) {
      S.achievementNotificationOptions =
        parsed.achievementNotificationOptions as typeof S.achievementNotificationOptions;
    }
    const igdbConfigured = bool(parsed.igdbConfigured);
    if (igdbConfigured !== null) S.igdbConfigured = igdbConfigured;
    const igdbClientId = text(parsed.igdbClientId);
    if (igdbClientId !== null) S.igdbClientId = igdbClientId;
    if (parsed.igdbMode === "direct" || parsed.igdbMode === "proxy" || parsed.igdbMode === "off") {
      S.igdbMode = parsed.igdbMode;
    }
    const igdbProxyUrl = text(parsed.igdbProxyUrl);
    if (igdbProxyUrl !== null) S.igdbProxyUrl = igdbProxyUrl;
    return parsed.savedAt;
  } catch {
    clearSettingsSnapshot();
    return 0;
  }
}

/** Persists the current settings values for the next launch. */
export function saveSettingsSnapshot(now = Date.now()): void {
  try {
    const snapshot: SettingsSnapshot = {
      savedAt: now,
      epicSettingsCache: S.epicSettingsCache,
      epicDefaultDir: S.epicDefaultDir,
      steamGridApiKey: S.steamGridApiKey,
      screenshotDir: S.screenshotDir,
      steamApiKey: S.steamApiKey,
      gogInstallDir: S.gogInstallDir,
      gogDefaultDir: S.gogDefaultDir,
      startWithWindows: S.startWithWindows,
      gogCometEnabled: S.gogCometEnabled,
      amazonInstallDir: S.amazonInstallDir,
      amazonDefaultDir: S.amazonDefaultDir,
      eaInstallDir: S.eaInstallDir,
      eaDefaultDir: S.eaDefaultDir,
      ubiInstallDir: S.ubiInstallDir,
      ubiDefaultDir: S.ubiDefaultDir,
      rockstarInstallDir: S.rockstarInstallDir,
      rockstarDefaultDir: S.rockstarDefaultDir,
      battlenetInstallDir: S.battlenetInstallDir,
      battlenetDefaultDir: S.battlenetDefaultDir,
      xboxInstallDir: S.xboxInstallDir,
      xboxDefaultDir: S.xboxDefaultDir,
      screenshotScanRoots: S.screenshotScanRoots,
      screenshotScanAll: S.screenshotScanAll,
      screenshotScanSubfolders: S.screenshotScanSubfolders,
      pictureCacheBytes: S.pictureCacheBytes,
      achievementNotificationOptions: S.achievementNotificationOptions,
      igdbConfigured: S.igdbConfigured,
      igdbClientId: S.igdbClientId,
      igdbMode: S.igdbMode,
      igdbProxyUrl: S.igdbProxyUrl,
    };
    localStorage.setItem(SETTINGS_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    // Quota or private storage: the full read still fills the page.
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => saveSettingsSnapshot());
}
