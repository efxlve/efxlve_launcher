/**
 * Pure media-source arbitration helpers shared by the sidebar mini player and
 * unit tests.
 *
 * Keeps source selection and cross-source auto-pause deterministic across
 * Spotify (embedded page + Connect receiver), YouTube Music, and YouTube.
 */

import type { MediaSource } from "../../core/page-visibility";
import type { MediaService } from "./media-client";

const SOURCES: readonly MediaSource[] = ["spotify", "ytmusic", "youtube"];
const YT_SERVICES: readonly MediaService[] = ["ytmusic", "youtube"];

export interface MediaCandidate {
  source: MediaSource;
  live: boolean;
  title: string;
}

export interface LiveSourceSnapshot {
  spotifyPageLive: boolean;
  spotifyReceiverLive: boolean;
  ytmusicLive: boolean;
  youtubeLive: boolean;
}

export interface AutoPauseTargets {
  pauseSpotifyPage: boolean;
  pauseSpotifyReceiver: boolean;
  pauseServices: MediaService[];
}

/**
 * Picks which card owns the mini player. A source that just transitioned from
 * silent to audible wins over the current card; otherwise a still-playing
 * current card keeps ownership.
 */
export function selectActiveCandidate<T extends MediaCandidate>(
  all: readonly T[],
  currentSource: MediaSource | null,
  liveBefore: Record<MediaSource, boolean>,
): { next: T | null; nextLiveBefore: Record<MediaSource, boolean> } {
  const live = all.filter((entry) => entry.live);
  const newly = live.filter((entry) => !liveBefore[entry.source]);
  const nextLiveBefore: Record<MediaSource, boolean> = {
    spotify: false,
    ytmusic: false,
    youtube: false,
  };
  for (const source of SOURCES) {
    nextLiveBefore[source] = live.some((entry) => entry.source === source);
  }

  let next: T | null = null;
  if (newly.length) {
    next = (currentSource && newly.find((entry) => entry.source === currentSource)) || newly[0];
  } else if (live.length) {
    next = (currentSource && live.find((entry) => entry.source === currentSource)) || live[0];
  } else if (currentSource) {
    next = all.find((entry) => entry.source === currentSource && Boolean(entry.title)) ?? null;
  }
  if (!next) {
    next = all.find((entry) => Boolean(entry.title)) ?? null;
  }
  return { next, nextLiveBefore };
}

/**
 * Computes which other audible sources should be paused once `winner` owns
 * playback. Handles all pairs symmetrically, including YouTube <-> YouTube Music
 * and embedded Spotify page <-> librespot receiver.
 */
export function computeAutoPauseTargets(
  winner: MediaSource,
  state: LiveSourceSnapshot,
): AutoPauseTargets {
  const pauseServices: MediaService[] = [];
  for (const service of YT_SERVICES) {
    if (service === winner) continue;
    const isLive = service === "ytmusic" ? state.ytmusicLive : state.youtubeLive;
    if (isLive) pauseServices.push(service);
  }

  let pauseSpotifyPage = false;
  let pauseSpotifyReceiver = false;
  if (winner !== "spotify") {
    pauseSpotifyPage = state.spotifyPageLive;
    pauseSpotifyReceiver = state.spotifyReceiverLive;
  } else if (state.spotifyPageLive && state.spotifyReceiverLive) {
    // Both Spotify engines playing at once would double the audio inside one source.
    pauseSpotifyReceiver = true;
  }

  return { pauseSpotifyPage, pauseSpotifyReceiver, pauseServices };
}
