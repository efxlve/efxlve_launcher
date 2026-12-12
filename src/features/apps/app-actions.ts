/**
 * Shared actions for embedded apps, used by both the Live Apps Hub cards and
 * the Pinned Apps right-click context menu.
 */

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  appFor,
  appLabel,
  isAnyWebAppId,
  type AppId,
} from "../../core/apps";
import { APP_IDLE_DISCARD_KEY, isTauri } from "../../core/constants";
import { customWebAppById, isCustomWebAppId } from "../../core/custom-web-apps";
import { replaceNavHistory } from "../../core/nav";
import { render } from "../../core/render";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { rememberWebAppUrl, savedWebAppUrl, type RestorableAppId } from "../../core/web-app-urls";
import { t } from "../../i18n";
import {
  appsSetIdleDiscardMins,
  localizePipError,
  mediaCurrentUrl,
  mediaPlayerDestroy,
  spotifyCurrentUrl,
  youtubePipCloseService,
  youtubePipCurrent,
  youtubePipOpenUrl,
  youtubePipReturn,
  youtubePipState,
  type PipService,
} from "../music/media-client";
import { setView } from "../store/store-view";

const BUILTIN_HOME_URLS: Partial<Record<AppId, string>> = {
  spotify: "https://open.spotify.com/",
  applemusic: "https://music.apple.com/",
  ytmusic: "https://music.youtube.com/",
  youtube: "https://www.youtube.com/",
  twitch: "https://www.twitch.tv/",
  kick: "https://kick.com/",
  netflix: "https://www.netflix.com/",
  primevideo: "https://www.primevideo.com/",
  disneyplus: "https://www.disneyplus.com/",
  soundcloud: "https://soundcloud.com/",
  whatsapp: "https://web.whatsapp.com/",
  x: "https://x.com/",
  reddit: "https://www.reddit.com/",
  geforcenow: "https://play.geforcenow.com/",
  discord: "https://discord.com/app",
};

/** Allowed auto-unload durations (minutes); 0 disables automatic unloading. */
export const APP_IDLE_DISCARD_OPTIONS = [0, 10, 20, 45, 60] as const;

export function savedAppIdleDiscardMins(): number {
  try {
    const raw = localStorage.getItem(APP_IDLE_DISCARD_KEY);
    if (raw === null) return 20;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 180) {
      return Math.round(parsed);
    }
  } catch {
    // Fall back to default.
  }
  return 20;
}

export function setAppIdleDiscardMins(mins: number): void {
  const clamped = Math.max(0, Math.min(180, Math.round(mins)));
  try {
    localStorage.setItem(APP_IDLE_DISCARD_KEY, String(clamped));
  } catch {
    // Storage is best-effort.
  }
  if (isTauri) {
    void appsSetIdleDiscardMins(clamped).catch(() => undefined);
  }
}

export function syncAppIdleDiscardOnBoot(): void {
  if (!isTauri) return;
  void appsSetIdleDiscardMins(savedAppIdleDiscardMins()).catch(() => undefined);
}

/** True when the app supports the floating always-on-top Picture-in-Picture window. */
export function isPipCapableApp(id: AppId): id is PipService {
  if (id === "whatsapp" || id === "geforcenow") return false;
  return id === "youtube" || id === "ytmusic" || isAnyWebAppId(id);
}

/** True when the app owns an embedded child webview that can be unloaded to free RAM. */
export function isUnloadableApp(id: AppId): boolean {
  return (
    id === "spotify" ||
    id === "youtube" ||
    id === "ytmusic" ||
    id === "discord" ||
    isAnyWebAppId(id)
  );
}

/** Resolves the live URL of an embedded app, falling back to its home URL. */
export async function appBrowserUrl(id: AppId): Promise<string | null> {
  const fallback = isCustomWebAppId(id)
    ? (customWebAppById(id)?.url ?? null)
    : (BUILTIN_HOME_URLS[id] ?? null);
  if (!isTauri) return fallback;
  try {
    if (id === "spotify") return (await spotifyCurrentUrl()) || fallback;
    if (id === "youtube" || id === "ytmusic") return (await mediaCurrentUrl(id)) || fallback;
    if (isAnyWebAppId(id)) {
      const current = await invoke<string | null>("web_app_current_url", { service: id });
      return current || savedWebAppUrl(id) || fallback;
    }
  } catch {
    // Fall through to home URL.
  }
  return fallback;
}

export async function openAppInBrowser(id: AppId): Promise<void> {
  const url = await appBrowserUrl(id);
  if (!url) return;
  await openUrl(url).catch(() => undefined);
}

/** Launches or returns PiP for a PiP-capable app directly from a card or menu. */
export async function openAppInPip(id: AppId): Promise<void> {
  if (!isTauri || !isPipCapableApp(id)) return;
  const pip = await youtubePipState().catch(() => null);
  if (pip?.open && pip.service === id) {
    await youtubePipReturn().catch(() => undefined);
    return;
  }
  try {
    await youtubePipCurrent(id);
  } catch (error) {
    const msg = String(error);
    if (
      (id === "applemusic" || id === "soundcloud" || isCustomWebAppId(id)) &&
      !msg.includes("blockedAntiCheat")
    ) {
      const fallback = (isAnyWebAppId(id) ? savedWebAppUrl(id) : null) || (await appBrowserUrl(id));
      if (fallback) {
        try {
          await youtubePipOpenUrl(id, fallback);
          return;
        } catch (fallbackErr) {
          toast(localizePipError(fallbackErr), "err");
          return;
        }
      }
    }
    toast(localizePipError(error), "err");
  }
}

/** Remembers last URL, tears down the embedded child webview and notifies the user. */
export async function unloadAppTab(id: AppId): Promise<void> {
  if (!isTauri || !isUnloadableApp(id)) return;
  const def = appFor(id);
  const label = def ? appLabel(def) : id;

  if (id === "youtube" || id === "ytmusic") {
    const url = await mediaCurrentUrl(id).catch(() => null);
    rememberWebAppUrl(id as RestorableAppId, url);
    await mediaPlayerDestroy(id).catch(() => undefined);
    await youtubePipCloseService(id).catch(() => undefined);
  } else if (id === "spotify") {
    await invoke("spotify_player_destroy").catch(() => undefined);
  } else if (id === "discord") {
    await invoke("discord_view_destroy", { keepAlive: false, destroy: true }).catch(() => undefined);
  } else if (isAnyWebAppId(id)) {
    const url = await invoke<string | null>("web_app_current_url", { service: id }).catch(() => null);
    rememberWebAppUrl(id, url);
    await invoke("web_app_destroy", { service: id }).catch(() => undefined);
    await youtubePipCloseService(id).catch(() => undefined);
  }

  toast(t("apps.unloadedToast", { app: label }), "ok");
  if (S.view === id) {
    setView("apps");
    replaceNavHistory({ view: "apps" });
    render();
  }
}
