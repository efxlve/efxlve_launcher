/**
 * Typed bridge to the Rust Spotify commands, shared by the launcher's Music
 * page and the in-game overlay music tab.
 *
 * Everything goes through the in-process librespot Connect receiver; there is
 * no Spotify Web API session.
 */

import { invoke } from "@tauri-apps/api/core";

export interface NowPlaying {
  title: string;
  artist: string;
  album: string;
  artUrl: string;
  url: string;
  uri: string;
  progressMs: number;
  durationMs: number;
  isPlaying: boolean;
  deviceName: string;
  deviceId: string;
  volumePercent: number | null;
  shuffle: boolean;
  /** "off" | "context" | "track" */
  repeat: string;
}

export interface SpotifyPlaybackStatus {
  /** The one-time browser approval is stored. */
  paired: boolean;
  /** The Connect receiver is running right now. */
  running: boolean;
  deviceName: string;
}

/** The page's own playback, published in its URL fragment. */
export interface SpotifyPageNow {
  title: string;
  artist: string;
  album: string;
  art: string;
  playing: boolean;
  /** The renderer itself is making sound (Media Session can report paused). */
  audio: boolean;
  /** The page's media element volume (0–100), when one is exposed. */
  volume: number | null;
  positionMs: number;
  durationMs: number;
  /** A button press from the page bar, waiting for the launcher. */
  command?: { name: string; id: number } | null;
}

export interface PlaylistSummary {
  uri: string;
  name: string;
  trackCount: number;
  artUrl: string;
}

export interface TrackSummary {
  uri: string;
  name: string;
  artist: string;
  album: string;
  durationMs: number;
  artUrl: string;
}

export const spotifyPlaybackStatus = () =>
  invoke<SpotifyPlaybackStatus>("spotify_playback_status");

/** The embedded Spotify page has a signed-in account. */
export const spotifySignedIn = () => invoke<boolean>("spotify_signed_in");

export const spotifyPlaybackStart = () =>
  invoke<SpotifyPlaybackStatus>("spotify_playback_start");

/** The track the receiver is on right now; null before the first track. */
export const spotifyPlaybackNow = () =>
  invoke<NowPlaying | null>("spotify_playback_now");

/** The page's own player, read from the fragment `spotify_extension.js` keeps. */
export const spotifyPageNow = () => invoke<SpotifyPageNow | null>("spotify_page_now");

/** Sets the embedded page's own volume (0–100). */
export const spotifyPageVolume = (value: number) =>
  invoke<void>("spotify_page_volume", { value: Math.round(value) });

/** Seeks the embedded page to a fraction of the track (0–1). */
export const spotifyPageSeek = (ratio: number) =>
  invoke<void>("spotify_page_seek", { ratio: Math.max(0, Math.min(1, ratio)) });

export const spotifyPlaybackControl = (
  action: "play" | "pause" | "next" | "previous" | "seek" | "volume" | "shuffle" | "repeat",
  value?: number | null,
) => invoke<void>("spotify_playback_control", { action, value: value ?? null });

/** The user's playlists for the overlay picker. */
export const spotifyPlaybackPlaylists = (force = false) =>
  invoke<PlaylistSummary[]>("spotify_playback_playlists", { force });

/** The tracks of one playlist for the overlay browser. */
export const spotifyPlaybackPlaylistTracks = (uri: string) =>
  invoke<TrackSummary[]>("spotify_playback_playlist_tracks", { uri });

/** Loads and starts a playlist context on the launcher's receiver. */
export const spotifyPlaybackPlay = (uri: string, trackUri?: string | null) =>
  invoke<void>("spotify_playback_play", { uri, trackUri: trackUri ?? null });

/** mm:ss for a millisecond timeline position. */
export function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
