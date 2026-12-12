/**
 * Launcher profile export/import and cloud sync. A profile archive carries the
 * custom games, collections, playtime, achievements, notes, themes and settings;
 * secrets and machine-specific install paths stay out of it.
 */

import { relaunch } from "@tauri-apps/plugin-process";
import { WEB_APP_URLS_KEY, CUSTOM_WEB_APPS_KEY } from "../../core/constants";
import { normalizeCustomWebAppUrl } from "../../core/custom-web-apps";
import { askConfirm } from "../../core/confirm-dialog";
import { askPassword } from "../../core/password-dialog";
import { scheduleRender } from "../../core/render";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { pickArchiveFile } from "../../core/file-picker";
import { t } from "../../i18n";
import {
  cloudBackupSaveSettings,
  epicOpenFolderPath,
  epicSelectFolderDialog,
  profileCloudList,
  profileCloudRestore,
  profileCloudUpload,
  profileArchiveEncrypted,
  profileExport,
  profileImport,
  type ProfileRestoreResult,
} from "../../epic";
import {
  notifyProfileRestoreDone,
  notifyProfileRestoreFailed,
  notifyProfileUploadDone,
  notifyProfileUploadFailed,
} from "./cloud-notify";

function fmtCloudDate(timestamp: number): string {
  if (!timestamp) return "-";
  const date = new Date(timestamp * 1000);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** localStorage keys that should never leave the machine. */
const PRIVATE_KEY = /(token|secret|password|webhook|api[_-]?key|steamart|steamhero|_cache)/i;
const PROFILE_KEY = /^(efxlve|efx\.)/i;
/** Last-page memory can hold a site's session query; it stays local. */
const LOCAL_ONLY_KEYS = new Set([WEB_APP_URLS_KEY]);

/** Keeps a synced custom-app list on clean HTTPS URLs without credentials. */
function sanitizeCustomApps(raw: string): string {
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return "[]";
    const clean = list.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const rec = item as Record<string, unknown>;
      if (typeof rec.url !== "string") return [];
      const url = normalizeCustomWebAppUrl(rec.url);
      return url ? [{ ...rec, url }] : [];
    });
    return JSON.stringify(clean);
  } catch {
    return "[]";
  }
}

export function collectProfileLocalStorage(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key || !PROFILE_KEY.test(key) || PRIVATE_KEY.test(key) || LOCAL_ONLY_KEYS.has(key)) continue;
    const value = localStorage.getItem(key);
    if (value !== null) {
      out[key] = key === CUSTOM_WEB_APPS_KEY ? sanitizeCustomApps(value) : value;
    }
  }
  return out;
}

function applyProfileLocalStorage(values: Record<string, string>): void {
  for (const [key, value] of Object.entries(values)) {
    if (
      typeof value === "string" &&
      PROFILE_KEY.test(key) &&
      !PRIVATE_KEY.test(key) &&
      !LOCAL_ONLY_KEYS.has(key)
    ) {
      localStorage.setItem(
        key,
        key === CUSTOM_WEB_APPS_KEY ? sanitizeCustomApps(value) : value,
      );
    }
  }
}

export async function finishProfileRestore(result: ProfileRestoreResult): Promise<void> {
  applyProfileLocalStorage(result.localStorage);
  toast(t("profile.done"), "ok");
  // The backend files are on disk; a relaunch reloads every store and theme.
  window.setTimeout(() => {
    void relaunch().catch(() => window.location.reload());
  }, 700);
}

export async function exportProfileAction(): Promise<void> {
  const folder = await epicSelectFolderDialog(null, t("profile.pickFolder")).catch(() => null);
  if (!folder) return;
  const password = await askPassword({
    title: t("profile.encryptTitle"),
    body: t("profile.encryptBody"),
    placeholder: t("profile.passwordPlaceholder"),
    confirm: t("profile.export"),
    cancel: t("common.cancel"),
    confirmPlaceholder: t("profile.passwordConfirmPlaceholder"),
    mismatch: t("profile.passwordMismatch"),
  });
  if (password === null) return;
  try {
    const path = await profileExport(
      folder,
      collectProfileLocalStorage(),
      password.trim() || undefined,
    );
    toast(t("profile.exported", { path }), "ok");
    await epicOpenFolderPath(folder).catch(() => undefined);
  } catch (error) {
    toast(String(error), "err");
  }
}

export async function importProfileAction(): Promise<void> {
  const path = await pickArchiveFile(t("profile.pickFile")).catch(() => null);
  if (!path) return;
  const encrypted = await profileArchiveEncrypted(path).catch(() => false);
  let password: string | undefined;
  if (encrypted) {
    const entered = await askPassword({
      title: t("profile.decryptTitle"),
      body: t("profile.decryptBody"),
      placeholder: t("profile.passwordPlaceholder"),
      confirm: t("profile.restore"),
      cancel: t("common.cancel"),
    });
    if (entered === null) return;
    if (!entered.trim()) {
      toast(t("profile.passwordRequired"), "err");
      return;
    }
    password = entered;
  }
  const proceed = await askConfirm({
    title: t("profile.import"),
    body: t("profile.importConfirm"),
    confirm: t("profile.restore"),
    cancel: t("common.cancel"),
  });
  if (!proceed) return;
  try {
    const result = await profileImport(path, password);
    await finishProfileRestore(result);
  } catch (error) {
    toast(String(error), "err");
  }
}

export async function loadProfileArchivesAction(force = false): Promise<void> {
  if (S.launcherProfileLoading) return;
  if (!force && S.launcherProfileArchives !== null) return;
  const settings = S.cloudBackupSettings;
  if (!settings || !settings.enabled || settings.provider === "none") {
    S.launcherProfileArchives = [];
    return;
  }
  S.launcherProfileLoading = true;
  try {
    S.launcherProfileArchives = await profileCloudList();
  } catch {
    S.launcherProfileArchives = [];
  } finally {
    S.launcherProfileLoading = false;
    scheduleRender();
  }
}

let profileUploadTimer: number | null = null;

/** Starts the daily profile upload loop. Safe to call more than once. */
export function scheduleProfileUploads(): void {
  if (profileUploadTimer !== null) return;
  const run = () => {
    void runScheduledProfileUpload();
  };
  window.setTimeout(run, 60_000);
  profileUploadTimer = window.setInterval(run, 6 * 60 * 60 * 1000);
}

export function runProfileUploadNow(): void {
  void runScheduledProfileUpload();
}

async function runScheduledProfileUpload(): Promise<void> {
  const settings = S.cloudBackupSettings;
  if (!settings?.profileDailyUpload || !settings.enabled || settings.provider === "none") return;
  const now = Math.floor(Date.now() / 1000);
  if (settings.lastProfileUpload && now - settings.lastProfileUpload < 24 * 60 * 60) return;
  try {
    const entry = await profileCloudUpload(collectProfileLocalStorage());
    S.launcherProfileArchives = [entry, ...(S.launcherProfileArchives ?? [])].slice(0, 5);
    const next = { ...settings, lastProfileUpload: now };
    await cloudBackupSaveSettings(next);
    S.cloudBackupSettings = next;
    scheduleRender();
    notifyProfileUploadDone(fmtCloudDate(entry.timestamp));
  } catch (error) {
    // A failed automatic upload must not interrupt the launcher; the next run retries.
    notifyProfileUploadFailed(String(error));
  }
}

export async function uploadProfileAction(): Promise<void> {
  const settings = S.cloudBackupSettings;
  if (!settings || !settings.enabled || settings.provider === "none") {
    toast(t("profile.noCloud"), "err");
    return;
  }
  try {
    const entry = await profileCloudUpload(collectProfileLocalStorage());
    S.launcherProfileArchives = [entry, ...(S.launcherProfileArchives ?? [])].slice(0, 5);
    if (S.cloudBackupSettings) {
      const next = { ...S.cloudBackupSettings, lastProfileUpload: Math.floor(Date.now() / 1000) };
      await cloudBackupSaveSettings(next);
      S.cloudBackupSettings = next;
    }
    toast(t("profile.uploaded", { date: fmtCloudDate(entry.timestamp) }), "ok");
    notifyProfileUploadDone(fmtCloudDate(entry.timestamp));
    scheduleRender();
  } catch (error) {
    toast(String(error), "err");
    notifyProfileUploadFailed(String(error));
  }
}

export async function restoreProfileFromCloudAction(): Promise<void> {
  const latest = S.launcherProfileArchives?.[0];
  if (!latest) {
    toast(t("profile.none"), "");
    return;
  }
  const proceed = await askConfirm({
    title: t("profile.restore"),
    body: t("profile.restoreConfirm", { date: fmtCloudDate(latest.timestamp) }),
    confirm: t("profile.restore"),
    cancel: t("common.cancel"),
  });
  if (!proceed) return;
  try {
    const result = await profileCloudRestore(latest.remoteId, latest.backupId);
    await finishProfileRestore(result);
    // After applyProfileLocalStorage: the restored profile may carry its own
    // notification history, and this row must survive that copy.
    notifyProfileRestoreDone();
  } catch (error) {
    toast(String(error), "err");
    notifyProfileRestoreFailed(String(error));
  }
}
