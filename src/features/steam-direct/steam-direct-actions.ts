/**
 * Steam direct-download session and update check actions.
 *
 * The direct path uses its own SteamClient-audience session (separate from the
 * WebBrowser session used for the owned library). QR is the primary sign-in;
 * passwords with an email/authenticator Steam Guard code are supported for
 * accounts without a phone, and importing the local Steam client token is a
 * shortcut for this PC.
 */

import { offlineReady } from "../../core/offline";
import { render } from "../../core/render";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { localizeMessage, t } from "../../i18n";
import {
  steamDirectCheckUpdates,
  steamDirectLoginCancel,
  steamDirectLoginCode,
  steamDirectLoginCredentials,
  steamDirectLoginLocal,
  steamDirectLogout,
  steamDirectQrBegin,
  steamDirectQrCancel,
  steamDirectStatus,
  type SteamDirectAuthStatus,
  type SteamDirectStatus,
  type SteamDirectUpdate,
} from "../../steam";

const STEAM_DIRECT_PAUSED_KEY = "efxlve.steamDirectPaused.v1";

/** Keeps explicitly paused jobs across app restarts; the partial files stay. */
export function persistSteamDirectPaused(): void {
  try {
    localStorage.setItem(
      STEAM_DIRECT_PAUSED_KEY,
      JSON.stringify({ version: 1, entries: Object.values(S.steamDirectPaused) }),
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

let qrPollTimer: number | null = null;
let qrPollDeadline = 0;
let steamAuthFlow = 0;
const QR_POLL_TIMEOUT_MS = 2 * 60 * 1000;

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

export function stopSteamDirectQrPoll(): void {
  if (qrPollTimer !== null) {
    window.clearTimeout(qrPollTimer);
    qrPollTimer = null;
  }
  qrPollDeadline = 0;
  S.steamDirectQrPolling = false;
}

function applyStatus(status: SteamDirectStatus): void {
  S.steamDirectStatus = status;
  S.steamDirectEnabled = status.enabled;
  if (status.auth.state === "signed_in") {
    S.steamDirectQrSvg = "";
    S.steamDirectQrUrl = "";
  }
}

/** Loads status and keeps a QR approval poll alive only while pending. */
export async function hydrateSteamDirectStatus(): Promise<void> {
  try {
    const status = await steamDirectStatus();
    applyStatus(status);
    if (status.auth.state === "pending" && status.enabled) {
      startSteamDirectQrPoll();
    } else if (status.auth.state !== "pending") {
      stopSteamDirectQrPoll();
    }
  } catch {
    // Keep the last known status; the settings row simply stays unavailable.
  }
}

function startSteamDirectQrPoll(): void {
  stopSteamDirectQrPoll();
  S.steamDirectQrPolling = true;
  qrPollDeadline = Date.now() + QR_POLL_TIMEOUT_MS;
  const tick = async (): Promise<void> => {
    qrPollTimer = null;
    try {
      const status = await steamDirectStatus();
      const previous = S.steamDirectStatus?.auth.state;
      applyStatus(status);
      if (status.auth.state === "signed_in") {
        stopSteamDirectQrPoll();
        toast(t("accounts.connected"), "ok");
        void refreshSteamDirectUpdates();
        render();
        return;
      }
      if (status.auth.state === "failed") {
        stopSteamDirectQrPoll();
        toast(localizeMessage(status.auth.error || "@t:steamDirect.loginFailed"), "err");
        render();
        return;
      }
      if (status.auth.state !== "pending") {
        stopSteamDirectQrPoll();
        render();
        return;
      }
      if (previous !== status.auth.state) render();
    } catch {
      // Network hiccup while polling: keep trying until the deadline.
    }
    if (!S.steamDirectQrPolling) return;
    if (Date.now() >= qrPollDeadline) {
      stopSteamDirectQrPoll();
      toast(localizeMessage("@t:steamDirect.qrFailed"), "err");
      render();
      return;
    }
    qrPollTimer = window.setTimeout(() => void tick(), 2200);
  };
  qrPollTimer = window.setTimeout(() => void tick(), 1800);
}

export async function beginSteamDirectQr(): Promise<void> {
  if (S.steamDirectBusy) return;
  S.steamDirectBusy = true;
  S.steamDirectAuthStep = "idle";
  S.steamDirectAuthError = "";
  S.steamDirectAuthKinds = [];
  S.steamDirectQrSvg = "";
  S.steamDirectQrUrl = "";
  render();
  try {
    const qr = await steamDirectQrBegin();
    S.steamDirectQrSvg = qr.svg;
    S.steamDirectQrUrl = qr.challengeUrl;
    S.steamDirectBusy = false;
    S.steamDirectStatus = {
      ...(S.steamDirectStatus ?? {
        enabled: S.steamDirectEnabled,
        installed: true,
        clientRunning: false,
        active: [],
        lastError: "",
      }),
      auth: { state: "pending", accountName: "", steamId: "", error: "" },
    };
    startSteamDirectQrPoll();
    render();
  } catch (error) {
    S.steamDirectBusy = false;
    stopSteamDirectQrPoll();
    toast(localizeMessage(String(error)), "err");
    render();
  }
}

export async function cancelSteamDirectQr(): Promise<void> {
  stopSteamDirectQrPoll();
  try {
    await steamDirectQrCancel();
  } catch {
    // A already-cancelled attempt is fine.
  }
  S.steamDirectQrSvg = "";
  S.steamDirectQrUrl = "";
  await hydrateSteamDirectStatus();
  render();
}

export async function loginSteamDirectLocal(): Promise<void> {
  if (S.steamDirectBusy) return;
  S.steamDirectBusy = true;
  S.steamDirectAuthStep = "idle";
  S.steamDirectAuthError = "";
  S.steamDirectAuthKinds = [];
  render();
  try {
    const auth = await steamDirectLoginLocal();
    S.steamDirectStatus = {
      ...(S.steamDirectStatus ?? {
        enabled: S.steamDirectEnabled,
        installed: true,
        clientRunning: false,
        active: [],
        lastError: "",
      }),
      auth,
    };
    stopSteamDirectQrPoll();
    S.steamDirectQrSvg = "";
    S.steamDirectQrUrl = "";
    toast(t("accounts.connected"), "ok");
    void refreshSteamDirectUpdates();
  } catch (error) {
    toast(localizeMessage(String(error)), "err");
  } finally {
    S.steamDirectBusy = false;
    render();
  }
}

export async function logoutSteamDirect(): Promise<void> {
  stopSteamDirectQrPoll();
  try {
    await steamDirectLogout();
  } catch {
    // Clearing local state still makes the UI honest.
  }
  S.steamDirectQrSvg = "";
  S.steamDirectQrUrl = "";
  S.steamDirectAuthStep = "idle";
  S.steamDirectAuthError = "";
  S.steamDirectAuthKinds = [];
  S.steamDirectUpdates = {};
  S.steamDirectPaused = {};
  persistSteamDirectPaused();
  await hydrateSteamDirectStatus();
  render();
}

/** Opens the account-name/password step for accounts without a phone. */
export function beginSteamDirectPassword(): void {
  if (S.steamDirectBusy || S.steamDirectStatus?.auth.state === "signed_in") return;
  stopSteamDirectQrPoll();
  steamAuthFlow++;
  S.steamDirectAuthStep = "credentials";
  S.steamDirectAuthUser = "";
  S.steamDirectAuthError = "";
  S.steamDirectAuthKinds = [];
  render();
}

function applyDirectSignedIn(accountName: string, steamId = ""): void {
  const base: SteamDirectStatus = S.steamDirectStatus ?? {
    enabled: S.steamDirectEnabled,
    installed: true,
    clientRunning: false,
    auth: { state: "idle", accountName: "", steamId: "", error: "" },
    active: [],
    lastError: "",
  };
  const auth: SteamDirectAuthStatus = {
    state: "signed_in",
    accountName,
    steamId,
    error: "",
  };
  S.steamDirectStatus = { ...base, auth };
  stopSteamDirectQrPoll();
  S.steamDirectQrSvg = "";
  S.steamDirectQrUrl = "";
  S.steamDirectAuthStep = "idle";
  S.steamDirectAuthError = "";
  S.steamDirectAuthKinds = [];
  S.steamDirectBusy = false;
  toast(t("accounts.connected"), "ok");
  void refreshSteamDirectUpdates();
  if (!steamId) {
    void hydrateSteamDirectStatus().then(() => render());
  }
  render();
}

/** Step 1: account name + password. The field is wiped after the request. */
export async function submitSteamDirectPassword(): Promise<void> {
  if (S.steamDirectBusy) return;
  const userInput = document.getElementById("steam-direct-user") as HTMLInputElement | null;
  const passInput = document.getElementById("steam-direct-pass") as HTMLInputElement | null;
  const user = userInput?.value.trim() ?? "";
  const pass = passInput?.value ?? "";
  if (!user || !pass) {
    toast(t("steam.err.empty"), "err");
    return;
  }
  S.steamDirectAuthUser = user;
  S.steamDirectBusy = true;
  S.steamDirectAuthError = "";
  const flow = ++steamAuthFlow;
  render();
  try {
    const step = await steamDirectLoginCredentials(user, pass);
    if (flow !== steamAuthFlow) return;
    if (step.state === "code") {
      S.steamDirectAuthStep = "code";
      S.steamDirectAuthKinds = step.guardKinds ?? [];
      S.steamDirectBusy = false;
      render();
      return;
    }
    applyDirectSignedIn(user);
  } catch (error) {
    if (flow !== steamAuthFlow) return;
    S.steamDirectAuthError = localizeMessage(String(error));
    S.steamDirectBusy = false;
    toast(S.steamDirectAuthError, "err");
    render();
  } finally {
    // The password is needed once; wipe it before anything else can read it.
    const input = document.getElementById("steam-direct-pass") as HTMLInputElement | null;
    if (input) input.value = "";
  }
}

/** Step 2: the Steam Guard code from email or the mobile authenticator. */
export async function submitSteamDirectCode(): Promise<void> {
  if (S.steamDirectBusy) return;
  const codeInput = document.getElementById("steam-direct-code") as HTMLInputElement | null;
  const code = codeInput?.value.trim() ?? "";
  if (!code) {
    toast(t("steam.err.code"), "err");
    return;
  }
  S.steamDirectBusy = true;
  S.steamDirectAuthError = "";
  const flow = ++steamAuthFlow;
  render();
  try {
    const deviceOnly =
      S.steamDirectAuthKinds.includes("device") && !S.steamDirectAuthKinds.includes("email");
    const auth = await steamDirectLoginCode(code, deviceOnly ? "device" : "email");
    if (flow !== steamAuthFlow) return;
    if (auth.state === "signed_in") {
      applyDirectSignedIn(auth.accountName || S.steamDirectAuthUser, auth.steamId || "");
      return;
    }
    S.steamDirectBusy = false;
    render();
  } catch (error) {
    if (flow !== steamAuthFlow) return;
    const raw = String(error);
    S.steamDirectAuthError = localizeMessage(raw);
    if (!raw.includes("steam.err.guardInvalid")) {
      // Invalid codes keep the live challenge for a retry; every other failure
      // has either dropped it or ended the step, so go back to credentials.
      S.steamDirectAuthStep = "credentials";
      S.steamDirectAuthKinds = [];
    }
    S.steamDirectBusy = false;
    toast(S.steamDirectAuthError, "err");
    render();
  }
}

/** Leaves the password/Steam Guard flow and abandons its CM challenge. */
export async function cancelSteamDirectPassword(): Promise<void> {
  steamAuthFlow++;
  S.steamDirectAuthStep = "idle";
  S.steamDirectAuthUser = "";
  S.steamDirectAuthError = "";
  S.steamDirectAuthKinds = [];
  S.steamDirectBusy = false;
  try {
    await steamDirectLoginCancel();
  } catch {
    // An already-cancelled challenge is fine.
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
  try {
    const updates = await steamDirectCheckUpdates();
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
