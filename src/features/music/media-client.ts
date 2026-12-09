/**
 * Typed bridge to the embedded YouTube and YouTube Music pages.
 *
 * Both pages are plain `youtube.com` / `music.youtube.com` webviews: the page
 * itself owns playback, while this client reads its published state and sends
 * transport commands back. No Google API key and no account are required.
 */

import { invoke } from "@tauri-apps/api/core";

export type MediaService = "ytmusic" | "youtube";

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
