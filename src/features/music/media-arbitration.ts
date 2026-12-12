/**
 * Pure media-source arbitration helpers shared by the sidebar mini player and
 * unit tests.
 *
 * Keeps source selection and cross-source auto-pause deterministic across
 * Spotify (embedded page + Connect receiver), YouTube Music, YouTube and the
 * embedded web apps (Apple Music, Twitch, Kick).
 */

import type { AnyWebAppId, WebAppId } from "../../core/apps";
import type { MediaSource } from "../../core/page-visibility";
import type { MediaService } from "./media-client";

/** Every source the sidebar card can show. */
export type MiniSource = MediaSource | AnyWebAppId;

const SOURCES: readonly (MediaSource | "applemusic" | "twitch" | "kick")[] = [
  "spotify",
  "ytmusic",
  "youtube",
  "applemusic",
  "twitch",
  "kick",
];
const CORE_WEB_APPS: readonly ("applemusic" | "twitch" | "kick")[] = ["applemusic", "twitch", "kick"];
const YT_SERVICES: readonly MediaService[] = ["ytmusic", "youtube"];

export interface MediaCandidate {
  source: MiniSource;
  live: boolean;
  title: string;
}

export interface LiveSourceSnapshot {
  spotifyPageLive: boolean;
  spotifyReceiverLive: boolean;
  ytmusicLive: boolean;
  youtubeLive: boolean;
  applemusicLive: boolean;
  twitchLive: boolean;
  kickLive: boolean;
  extraWebLive?: readonly AnyWebAppId[];
}

export interface AutoPauseTargets {
  pauseSpotifyPage: boolean;
  pauseSpotifyReceiver: boolean;
  pauseServices: MediaService[];
  pauseWebApps: AnyWebAppId[];
}

/**
 * Picks which card owns the mini player. A source that just transitioned from
 * silent to audible wins over the current card; otherwise a still-playing
 * current card keeps ownership.
 */
export function selectActiveCandidate<T extends MediaCandidate>(
  all: readonly T[],
  currentSource: MiniSource | null,
  liveBefore: Partial<Record<MiniSource, boolean>>,
): { next: T | null; nextLiveBefore: Partial<Record<MiniSource, boolean>> } {
  const live = all.filter((entry) => entry.live);
  const newly = live.filter((entry) => !liveBefore[entry.source]);
  const nextLiveBefore: Partial<Record<MiniSource, boolean>> = {
    spotify: false,
    ytmusic: false,
    youtube: false,
    applemusic: false,
    twitch: false,
    kick: false,
  };
  for (const source of SOURCES) {
    nextLiveBefore[source] = live.some((entry) => entry.source === source);
  }
  for (const entry of live) {
    if (!(entry.source in nextLiveBefore)) {
      nextLiveBefore[entry.source] = true;
    }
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
  winner: MiniSource,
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

  const pauseWebApps: AnyWebAppId[] = [];
  for (const app of CORE_WEB_APPS) {
    if (app === winner) continue;
    const live =
      app === "applemusic"
        ? state.applemusicLive
        : app === "twitch"
          ? state.twitchLive
          : state.kickLive;
    if (live) pauseWebApps.push(app);
  }
  for (const extraId of state.extraWebLive ?? []) {
    if (extraId !== winner && !pauseWebApps.includes(extraId)) pauseWebApps.push(extraId);
  }

  return { pauseSpotifyPage, pauseSpotifyReceiver, pauseServices, pauseWebApps };
}
