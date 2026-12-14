/**
 * Typed bridge to the embedded YouTube and YouTube Music pages.
 *
 * Both pages are plain `youtube.com` / `music.youtube.com` webviews: the page
 * itself owns playback, while this client reads its published state and sends
 * transport commands back. No Google API key and no account are required.
 */

import { invoke } from "@tauri-apps/api/core";
import type { AnyWebAppId } from "../../core/apps";
import { localizeMessage, t } from "../../i18n";
import type { NowPlaying, SpotifyPageNow, SpotifyPlaybackStatus } from "./spotify-client";

export type MediaService = "ytmusic" | "youtube";
export type PipService = MediaService | AnyWebAppId;

/** State published by the generic Apple Music / Twitch / Kick page bridge. */
export interface WebAppMediaNow {
  title: string;
  artist: string;
  album: string;
  art: string;
  playing: boolean;
  audio?: boolean;
  positionMs: number;
  durationMs: number;
  isLive: boolean;
  volumePercent: number;
  muted: boolean;
  rate: number;
  url: string;
}

export type WebAppMediaAction =
  | "play"
  | "pause"
  | "playpause"
  | "next"
  | "previous"
  | "seek"
  | "seekby"
  | "skipintro"
  | "volume"
  | "mute"
  | "rate"
  | "queueindex";

export interface WebAppBrowseItem {
  kind: "channel" | "track";
  index?: number;
  title: string;
  subtitle?: string;
  viewers?: string;
  url?: string;
  art?: string;
  active?: boolean;
}

export const webAppBrowseItems = (service: AnyWebAppId) =>
  invoke<WebAppBrowseItem[]>("web_app_browse_items", { service });

export const webAppMediaSnapshot = () =>
  invoke<WebAppMediaState[]>("web_app_media_snapshot");

export interface WebAppMediaState {
  service: AnyWebAppId;
  now: WebAppMediaNow;
}

export const webAppMediaControl = (
  service: AnyWebAppId,
  action: WebAppMediaAction,
  value?: number | null,
) =>
  invoke<void>("web_app_media_control", {
    service,
    action,
    value: value ?? null,
  });

export const webAppBack = (service: AnyWebAppId) =>
  invoke<void>("web_app_back", { service });

export const webAppNavigate = (service: AnyWebAppId, url: string) =>
  invoke<void>("web_app_navigate", { service, url });

export interface MediaPageNow {
  title: string;
  artist: string;
  album: string;
  art: string;
  /** The page's own `<video>` is playing. */
  playing: boolean;
  /** The renderer is producing sound (WebView2 audio probe). */
  audio: boolean;
  positionMs: number;
  durationMs: number;
  videoId: string;
  volumePercent: number;
  muted: boolean;
  rate: number;
  isLive: boolean;
  isAd: boolean;
  canSkipAd: boolean;
  url: string;
}

export type MediaPageAction =
  | "playpause"
  | "play"
  | "pause"
  | "next"
  | "previous"
  | "skipad"
  | "seek"
  | "volume"
  | "mute"
  | "rate"
  | "like";

/** Creates the page on first use, then shows it at the slot rectangle. */
export const mediaPlayerShow = (
  service: MediaService,
  x: number,
  y: number,
  width: number,
  height: number,
  url?: string | null,
) =>
  invoke<void>("youtube_player_show", {
    service,
    x,
    y,
    width,
    height,
    url: url ?? null,
  });

/** Returns the current clean YouTube / YT Music page URL (for Open in Browser / restore). */
export const mediaCurrentUrl = (service: MediaService) =>
  invoke<string | null>("youtube_current_url", { service });

/** Returns the current clean Spotify web page URL (for Open in Browser). */
export const spotifyCurrentUrl = () => invoke<string | null>("spotify_current_url");

/** Parks a playing page off-screen or suspends an idle one. */
export const mediaPlayerHide = (service: MediaService) =>
  invoke<void>("youtube_player_hide", { service });

export const mediaPlayerReload = (service: MediaService) =>
  invoke<void>("youtube_player_reload", { service });

export const mediaPlayerBack = (service: MediaService) =>
  invoke<void>("youtube_player_back", { service });

/** Closes the page for good (the task manager does this). */
export const mediaPlayerDestroy = (service: MediaService) =>
  invoke<void>("youtube_player_destroy", { service });

/** The page's published state; null while it has not loaded yet. */
export const mediaPageNow = (service: MediaService) =>
  invoke<MediaPageNow | null>("youtube_page_now", { service });

export const mediaPageControl = (
  service: MediaService,
  action: MediaPageAction,
  value?: number | null,
) => invoke<void>("youtube_page_control", { service, action, value: value ?? null });

/** Seeks the page to a fraction of the current video (0–1). */
export const mediaPageSeek = (service: MediaService, ratio: number) =>
  invoke<void>("youtube_page_seek", {
    service,
    ratio: Math.max(0, Math.min(1, ratio)),
  });

/** One library/search row from the overlay's YouTube pane. */
export type YouTubeMediaKind = "video" | "playlist" | "album" | "artist" | "channel";

export interface YouTubeMediaItem {
  kind: YouTubeMediaKind;
  id: string;
  title: string;
  subtitle: string;
  artUrl: string;
  videoId?: string;
  playlistId?: string;
  browseId?: string;
  durationMs?: number;
}

export interface YouTubeMediaList {
  items: YouTubeMediaItem[];
  /** A message from the page, e.g. "Sign in to see your playlists". */
  notice?: string;
  /** `false` when the page's session is signed out. */
  signedIn?: boolean;
}

/** The user's playlists/liked videos, read from the page's own session. */
export const youtubeLibrary = (service: MediaService, section: string) =>
  invoke<YouTubeMediaList>("youtube_library", { service, section });

/** A full-catalog search from the embedded page. */
export const youtubeSearch = (service: MediaService, query: string) =>
  invoke<YouTubeMediaList>("youtube_search", { service, query });

/** The tracks of a playlist, album or channel browse id. */
export const youtubeLibraryItems = (
  service: MediaService,
  browseId: string,
  kind?: string,
) =>
  invoke<YouTubeMediaList>("youtube_library_items", {
    service,
    browseId,
    kind: kind ?? null,
  });

/** Plays a video in the embedded page without bringing the launcher forward. */
export const youtubePlayMedia = (
  service: MediaService,
  videoId: string,
  playlistId?: string | null,
) =>
  invoke<void>("youtube_play_media", {
    service,
    videoId,
    playlistId: playlistId ?? null,
  });

/** A media session owned by another app (Windows SMTC / Linux MPRIS). */
export interface SystemMediaNow {
  title: string;
  artist: string;
  album: string;
  artUrl: string;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  canSeek: boolean;
  canNext: boolean;
  canPrevious: boolean;
  app: string;
}

export const systemMediaNow = () => invoke<SystemMediaNow | null>("system_media_now");

export const systemMediaControl = (
  action: "toggle" | "play" | "pause" | "next" | "previous" | "seek",
  value?: number,
) => invoke<void>("system_media_control", { action, value: value ?? null });

export interface PipState {
  open: boolean;
  service: PipService | string;
  title: string;
  url: string;
  clickThrough: boolean;
  opacityPercent: number;
  autoFollow?: boolean;
  canClickThrough?: boolean;
}

/** Turns backend PiP error codes into localized, player-facing messages. */
export function localizePipError(error: unknown): string {
  const raw = String(error ?? "").replace(/^Error:\s*/i, "").trim();
  if (!raw) return t("music.pipNoVideo");
  if (raw.startsWith("@t:")) return localizeMessage(raw);
  if (raw === "no_media_video" || raw === "bad_video" || raw === "bad_url") {
    return t("music.pipNoVideo");
  }
  return localizeMessage(raw);
}

/** Opens the small always-on-top YouTube / YouTube Music player at a second. */
export const youtubePipOpen = (
  service: MediaService,
  videoId: string,
  positionMs: number,
) =>
  invoke<void>("youtube_pip_open", {
    service,
    videoId,
    positionMs: Math.max(0, Math.round(positionMs)),
  });

/** Opens any supported service URL (YouTube, YT Music, Twitch, Kick, Apple Music) in PiP. */
export const youtubePipOpenUrl = (
  service: PipService,
  url: string,
  positionMs = 0,
) =>
  invoke<void>("youtube_pip_open_url", {
    service,
    url,
    positionMs: Math.max(0, Math.round(positionMs)),
  });

/** Opens PiP for the active app's current video or stream. */
export const youtubePipCurrent = (service: PipService) =>
  invoke<void>("youtube_pip_current", { service });

export const youtubePipClose = () => invoke<void>("youtube_pip_close");

export const youtubePipCloseService = (service: string) =>
  invoke<void>("youtube_pip_close_service", { service });

export const youtubePipReturn = () => invoke<void>("youtube_pip_return");

export const youtubePipCycleCorner = () => invoke<boolean>("youtube_pip_cycle_corner");

export const youtubePipCycleOpacity = () => invoke<number>("youtube_pip_cycle_opacity");

export const youtubePipSetClickThrough = (enabled: boolean) =>
  invoke<boolean>("youtube_pip_set_click_through", { enabled });

export const youtubePipSetAutoFollow = (enabled: boolean) =>
  invoke<boolean>("youtube_pip_set_auto_follow", { enabled });

/** Sends localized PiP toolbar and floating Unlock pill labels to Rust. */
export const syncPipLabels = () =>
  invoke<void>("youtube_pip_set_labels", {
    labels: {
      unlock: t("pip.unlock"),
      opacity: t("pip.opacity"),
      clickThrough: t("overlay.browserPipClickThrough"),
      autoFollow: t("overlay.pipAutoFollow"),
      close: t("common.close"),
      browse: t("pip.browseAppleMusic"),
      previous: t("music.previous"),
      playPause: t("music.playPause"),
      next: t("music.next"),
    },
  }).catch(() => undefined);

export const youtubePipState = () => invoke<PipState>("youtube_pip_state");

/** Batched media snapshot returned by Rust in a single IPC round-trip. */
export interface MediaAllSnapshot {
  spotifyStatus: SpotifyPlaybackStatus;
  spotifyNow: NowPlaying | null;
  spotifyPage: SpotifyPageNow | null;
  ytmusic: MediaPageNow | null;
  youtube: MediaPageNow | null;
  webApps: WebAppMediaState[];
  pip: PipState;
  unread?: Record<string, number>;
}

export interface AppTrackSummary {
  title: string;
  artist: string;
  playing: boolean;
  isLive: boolean;
}

export interface AppsRuntimeStatus {
  alive: string[];
  playing: string[];
  pipService: string | null;
  tracks: Record<string, AppTrackSummary>;
  unread?: Record<string, number>;
}

export const mediaAllSnapshot = () =>
  invoke<MediaAllSnapshot | null>("media_all_snapshot");

export const appsRuntimeStatus = () =>
  invoke<AppsRuntimeStatus>("apps_runtime_status");

export const mediaPauseOthers = (winner: string, winnerEngine?: string | null) =>
  invoke<boolean>("media_pause_others", {
    winner,
    winnerEngine: winnerEngine ?? null,
  });

export const appsSetIdleDiscardMins = (mins: number) =>
  invoke<number>("apps_set_idle_discard_mins", { mins });

export const appsGetIdleDiscardMins = () =>
  invoke<number>("apps_get_idle_discard_mins");
