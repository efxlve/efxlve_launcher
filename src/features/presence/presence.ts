/**
 * Discord Rich Presence bridge (optional).
 *
 * Builds already-localized activity text from the current view/game context and
 * forwards it to the Rust worker through the `epic_presence_*` commands. The
 * text is de-duplicated here so `syncPresence()` can be called from `render()`
 * without spamming the IPC channel.
 */

import { achSummaryOf } from "../../core/game-view";
import { appFor, appForView, appLabel, type AnyWebAppId } from "../../core/apps";
import { summaryOf, totalLibraryGamesCount } from "../../core/selectors";
import { S } from "../../core/state";
import { epicGetSettings, epicPresenceClear, epicPresenceConfigure, epicPresenceUpdate } from "../../epic";
import { t } from "../../i18n";

/** Public PNG of the launcher icon. Discord fetches this over HTTPS. A branch
 *  ref is used on purpose: a pinned commit breaks the moment history is
 *  rewritten. */
const LAUNCHER_ICON =
  "https://cdn.jsdelivr.net/gh/efxlve/efxlve_launcher@main/src-tauri/icons/icon.png";

/** Game start times so Discord's elapsed clock survives re-renders. */
const playStarted = new Map<string, number>();

/**
 * Public Efxlve Launcher Discord application id. Discord RPC client ids are not
 * secrets, so this ships as the default and the feature works with one click.
 */
export const DEFAULT_DISCORD_CLIENT_ID = "1551663205426794596";

let lastKey = "";

/** The media source's track, pushed in by the sidebar mini player. */
interface PresenceMedia {
  source?: "spotify" | "ytmusic" | "youtube" | AnyWebAppId;
  title: string;
  artist: string;
  album: string;
  artUrl: string;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  /** A live stream has no end to draw. */
  isLive?: boolean;
  /** Discord verb: music is "Listening", YouTube is "Watching". */
  kind?: "listening" | "watching";
}

function mediaSourceLabel(entry: PresenceMedia): string {
  if (entry.source === "ytmusic") return t("music.youtubeMusic");
  if (entry.source === "spotify") return t("overlay.tabSpotify");
  if (entry.source === "applemusic") return t("apps.appleMusic");
  if (entry.source === "twitch") return t("apps.twitch");
  if (entry.source === "kick") return t("apps.kick");
  if (entry.source) {
    const app = appFor(entry.source);
    if (app) return appLabel(app);
  }
  return t("music.youtube");
}

let media: PresenceMedia | null = null;

/** Keeps Discord in step with the receiver; the mini player calls it per poll. */
export function setPresenceMedia(next: PresenceMedia | null): void {
  media = next;
  syncPresence();
}

/** Always the built-in Efxlve Discord application id. */
export function effectivePresenceClientId(): string {
  return DEFAULT_DISCORD_CLIENT_ID;
}

/** Loads the persisted presence settings and configures the backend worker. */
export async function initPresence(): Promise<void> {
  try {
    const st = await epicGetSettings();
    // Opt-in: Discord Rich Presence stays off until the user enables it.
    S.presenceEnabled = st.presence_enabled ?? false;
  } catch {
    S.presenceEnabled = false;
  }
  applyPresenceSettings();
}

/** Re-applies the current settings to the backend worker. */
export function applyPresenceSettings(): void {
  lastKey = "";
  void epicPresenceConfigure(S.presenceEnabled, effectivePresenceClientId()).catch(() => {});
  syncPresence();
}

function httpsArt(url: string | null | undefined): string {
  return url && url.startsWith("https://") ? url : "";
}

function gameArt(appName: string): { image: string; title: string } {
  const sum = summaryOf(appName);
  const title = sum?.title || appName;
  const image = sum ? httpsArt(sum.cover) : "";
  return { image, title };
}

/** Builds the localized activity for the current context, or null when idle. */
function presenceContext(): {
  details: string;
  state: string;
  image: string;
  hover: string;
  small: string;
  start: number;
  /** Discord time bar needs both; only a playing track sets them. */
  end?: number;
  listening?: boolean;
  watching?: boolean;
} | null {
  for (const id of playStarted.keys()) {
    if (!S.runningGames.has(id)) playStarted.delete(id);
  }

  // A running game always wins over the browsing context. While the receiver
  // plays, the track rides along in its second line so music keeps showing.
  for (const id of S.runningGames) {
    const { image, title } = gameArt(id);
    if (!playStarted.has(id)) playStarted.set(id, Date.now());
    const track = media?.isPlaying ? media.title : "";
    const artist = media?.artist || media?.album || "";
    // The achievement sums the launcher already knows ride along on the second
    // line whenever a playing track is not using it.
    const ach = achSummaryOf(id);
    const trophies = ach && ach.total_achievements > 0
      ? t("presence.trophies", { unlocked: ach.user_unlocked, total: ach.total_achievements })
      : "";
    return {
      details: t("presence.playing", { title }),
      state: track
        ? artist
          ? t("presence.playingMusic", { title: track, artist })
          : track
        : trophies || t("presence.playingState"),
      image: image || LAUNCHER_ICON,
      hover: title,
      small: image ? LAUNCHER_ICON : "",
      start: playStarted.get(id) ?? 0,
    };
  }

  // Nothing else running: the media card is what friends should see, with
  // Discord's progress bar and the source's own verb.
  if (media?.title) {
    const now = Date.now();
    const position = Math.max(0, media.positionMs);
    const start = media.isPlaying ? now - position : 0;
    const end =
      media.isPlaying && !media.isLive && media.durationMs > position
        ? now - position + media.durationMs
        : 0;
    const watching = media.kind === "watching";
    const fallbackLabel = mediaSourceLabel(media);
    return {
      details: media.title,
      state: media.artist || media.album || fallbackLabel,
      image: httpsArt(media.artUrl) || LAUNCHER_ICON,
      hover: media.album || media.artist || fallbackLabel,
      small: httpsArt(media.artUrl) ? LAUNCHER_ICON : "",
      start,
      end,
      listening: !watching,
      watching,
    };
  }

  if (S.view === "store") {
    return { details: t("presence.store"), state: t("presence.storeState"), image: LAUNCHER_ICON, hover: "Efxlve Launcher", small: "", start: 0 };
  }
  if (S.isFullscreen) { return { details: t("presence.library"), state: t("fullscreen.mode"), image: LAUNCHER_ICON, hover: "Efxlve Launcher", small: "", start: 0 }; }
  if (S.view === "accounts") {
    return { details: t("presence.accounts"), state: t("presence.accountsState"), image: LAUNCHER_ICON, hover: "Efxlve Launcher", small: "", start: 0 };
  }
  if (S.view === "downloads") {
    const dl = S.activeDlMetrics && !S.activeDlMetrics.done ? S.activeDlMetrics : null;
    if (dl) {
      return {
        details: t("presence.downloading", { title: dl.title }),
        state: `${Math.round(dl.progress)}%`,
        image: gameArt(dl.id).image || LAUNCHER_ICON,
        hover: dl.title,
        small: gameArt(dl.id).image ? LAUNCHER_ICON : "",
        start: 0,
      };
    }
    return { details: t("presence.downloads"), state: t("presence.downloadsState"), image: LAUNCHER_ICON, hover: "Efxlve Launcher", small: "", start: 0 };
  }
  if (S.view === "settings") {
    return { details: t("presence.settings"), state: t("presence.settingsState"), image: LAUNCHER_ICON, hover: "Efxlve Launcher", small: "", start: 0 };
  }
  if (S.view === "profile") {
    return { details: t("presence.profile"), state: t("presence.profileState"), image: LAUNCHER_ICON, hover: "Efxlve Launcher", small: "", start: 0 };
  }
  if (S.view === "apps") {
    return { details: t("presence.apps"), state: t("presence.appsState"), image: LAUNCHER_ICON, hover: "Efxlve Launcher", small: "", start: 0 };
  }
  const activeApp = appForView(S.view);
  if (activeApp) {
    return {
      details: t("presence.usingApp", { app: appLabel(activeApp) }),
      state: t("presence.appsState"),
      image: LAUNCHER_ICON,
      hover: appLabel(activeApp),
      small: "",
      start: 0,
    };
  }

  if (S.currentModalAppName) {
    const { image, title } = gameArt(S.currentModalAppName);
    return {
      details: t("presence.viewing", { title }),
      state: t("presence.inLibrary"),
      image: image || LAUNCHER_ICON,
      hover: title,
      small: image ? LAUNCHER_ICON : "",
      start: 0,
    };
  }
  return {
    details: t("presence.library"),
    state: t("presence.libraryState", { count: totalLibraryGamesCount() }),
    image: LAUNCHER_ICON,
    hover: "Efxlve Launcher",
    small: "",
    start: 0,
  };
}

/** Pushes the current activity to Discord if it changed since the last call. */
export function syncPresence(): void {
  if (!S.presenceEnabled) {
    if (lastKey !== "") {
      lastKey = "";
      void epicPresenceClear().catch(() => {});
    }
    return;
  }

  const ctx = presenceContext();
  if (!ctx) {
    if (lastKey !== "") {
      lastKey = "";
      void epicPresenceClear().catch(() => {});
    }
    return;
  }

  const end = ctx.end ?? 0;
  const listening = ctx.listening === true;
  const watching = ctx.watching === true;
  // A playing track keeps its start/end fixed (both follow the wall clock), so
  // the key only moves on a seek — rounded to ten seconds.
  const key = listening || watching
    ? `${watching ? "watch" : "listen"}\u001f${ctx.details}\u001f${ctx.state}\u001f${ctx.image}\u001f${Math.floor(ctx.start / 10000)}\u001f${Math.floor(end / 10000)}`
    : `${ctx.details}\u001f${ctx.state}\u001f${ctx.image}\u001f${ctx.start}`;
  if (key === lastKey) return;
  lastKey = key;
  void epicPresenceUpdate(ctx.details, ctx.state, ctx.image, ctx.hover, ctx.small, ctx.start, end, listening, watching).catch(() => {});
}
