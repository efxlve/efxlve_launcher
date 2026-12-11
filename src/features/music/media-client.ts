/**
 * Typed bridge to the embedded YouTube and YouTube Music pages.
 *
 * Both pages are plain `youtube.com` / `music.youtube.com` webviews: the page
 * itself owns playback, while this client reads its published state and sends
 * transport commands back. No Google API key and no account are required.
 */

import { invoke } from "@tauri-apps/api/core";
import type { WebAppId } from "../../core/apps";

export type MediaService = "ytmusic" | "youtube";

/** State published by the generic Apple Music / Twitch / Kick page bridge. */
export interface WebAppMediaNow {
  title: string;
  artist: string;
  album: string;
  art: string;
  playing: boolean;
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
  | "volume"
  | "mute"
  | "rate";

export const webAppMediaSnapshot = () =>
  invoke<WebAppMediaState[]>("web_app_media_snapshot");

export interface WebAppMediaState {
  service: WebAppId;
  now: WebAppMediaNow;
}

export const webAppMediaControl = (
  service: WebAppId,
  action: WebAppMediaAction,
  value?: number | null,
) =>
  invoke<void>("web_app_media_control", {
    service,
    action,
    value: value ?? null,
  });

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
) =>
  invoke<void>("youtube_player_show", {
    service,
    x,
    y,
    width,
    height,
  });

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

/** Opens the small always-on-top YouTube player at the current second. */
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

/** Opens PiP for the child page's current video. */
export const youtubePipCurrent = (service: MediaService) =>
  invoke<void>("youtube_pip_current", { service });
