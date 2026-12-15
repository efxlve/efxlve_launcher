/**
 * Steam direct-download session and update check actions.
 *
 * The direct path uses its own SteamClient-audience session (separate from the
 * WebBrowser session used for the owned library). QR is the primary sign-in;
 * importing the local Steam client token is a shortcut for this PC.
 */

import { render } from "../../core/render";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { localizeMessage, t } from "../../i18n";
import {
  steamDirectCheckUpdates,
  steamDirectLoginLocal,
  steamDirectLogout,
  steamDirectQrBegin,
  steamDirectQrCancel,
  steamDirectStatus,
  type SteamDirectStatus,
  type SteamDirectUpdate,
} from "../../steam";

let qrPollTimer: number | null = null;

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
    "pt-BR": "portuguese",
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
      if (previous !== status.auth.state) render();
    } catch {
      // Network hiccup while polling: keep trying until the deadline below.
    }
    if (S.steamDirectQrPolling) {
      qrPollTimer = window.setTimeout(() => void tick(), 2200);
    }
  };
  qrPollTimer = window.setTimeout(() => void tick(), 1800);
}

export async function beginSteamDirectQr(): Promise<void> {
  if (S.steamDirectBusy) return;
  S.steamDirectBusy = true;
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
  S.steamDirectUpdates = {};
  await hydrateSteamDirectStatus();
  render();
}

/** Stores live update rows and marks the matching Steam library items. */
export function applySteamDirectUpdates(updates: SteamDirectUpdate[]): void {
  const next: Record<string, SteamDirectUpdate> = {};
  for (const update of updates) {
    if (update.updateAvailable) next[update.appId] = update;
  }
  S.steamDirectUpdates = next;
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
    // The direct check is authoritative for launcher-managed installs.
    const acf = S.steamGames.find((game) => game.appId === appId);
    if (acf && (acf.stateFlags & 2) === 0) {
      item.updateAvailable = false;
      const unified = S.allGamesMap.get(key);
      if (unified && unified !== item) unified.updateAvailable = false;
      S.libraryDataRev++;
    }
  }
}
