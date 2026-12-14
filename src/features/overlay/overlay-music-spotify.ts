/**
 * Overlay Spotify Connect library pane: rootlist playlists, track browser,
 * live playing-row highlight and client-side search filter.
 *
 * One-way dependency: configured by `overlay-music.ts` through
 * `configureSpotifyLibrary`; never imports `overlay-music.ts`.
 */

import { invoke } from "@tauri-apps/api/core";
import { icon } from "../../core/icons";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import {
  formatTime as formatSpotifyTime,
  spotifyPlaybackPlay,
  spotifyPlaybackPlaylistTracks,
  spotifyPlaybackPlaylists,
  type PlaylistSummary,
  type TrackSummary,
} from "../music/spotify-client";
import { skeletonHtml } from "./overlay-music-helpers";
import { emptyBlockHtml } from "./overlay-view-helpers";

export interface SpotifyLibraryDeps {
  refreshMedia: () => Promise<void>;
  setMiniPlayerView: () => void;
  isSpotifyPagePlaying: () => boolean;
  currentTrackUri: () => string;
}

let deps: SpotifyLibraryDeps | null = null;

export function configureSpotifyLibrary(next: SpotifyLibraryDeps): void {
  deps = next;
}

let playlists: PlaylistSummary[] | null = null;
let playlistsState: "idle" | "loading" | "ready" | "error" = "idle";
let playlistsError = "";
let selectedPlaylist: string | null = null;
let playlistTracks: TrackSummary[] | null = null;
let tracksState: "idle" | "loading" | "ready" | "error" = "idle";
let tracksError = "";
let tracksFor: string | null = null;

let musicViewMode: "playlists" | "tracks" = "playlists";
let spotifySearchQuery = "";
let spotifySearchOpen = false;

/** Normalizes the tab mode when no playlist is selected yet. */
export function ensureSpotifyLibraryMode(): void {
  if (!selectedPlaylist && musicViewMode === "tracks") {
    musicViewMode = "playlists";
  }
}

export function libraryTabsHtml(): string {
  const plCount = playlists?.length ?? 0;
  const trCount = playlistTracks?.length ?? 0;
  return `
    <div class="ov-sp-tabs-bar">
      <div class="ov-sp-tabs">
        <button class="ov-sp-tab-btn ${musicViewMode === "playlists" ? "active" : ""}" data-ov="sp-tab-playlists" type="button">
          ${icon("list", 13)}
          <span>${esc(t("overlay.library"))}</span>
          ${plCount > 0 ? `<span class="ov-sp-count-pill">${plCount}</span>` : ""}
        </button>
        <button class="ov-sp-tab-btn ${musicViewMode === "tracks" ? "active" : ""}" data-ov="sp-tab-tracks" type="button">
          ${icon("music", 13)}
          <span>${esc(t("overlay.tracks"))}</span>
          ${trCount > 0 ? `<span class="ov-sp-count-pill">${trCount}</span>` : ""}
        </button>
      </div>
      <div class="ov-sp-tab-actions">
        <button class="icon-btn small ov-sp-action-btn${spotifySearchOpen ? " active" : ""}" data-ov="sp-toggle-search" title="${esc(t("common.search"))}">
          ${icon("search", 13)}
        </button>
        <button class="icon-btn small ov-sp-action-btn" data-ov="sp-refresh-library" title="${esc(t("overlay.refresh"))}">
          ${icon("refresh", 13)}
        </button>
      </div>
    </div>
    ${spotifySearchOpen ? `
      <div class="ov-sp-search-box">
        ${icon("search", 12)}
        <input type="text" id="ov-sp-search-input" placeholder="${esc(t("lib.searchPlaceholder"))}" value="${esc(spotifySearchQuery)}" />
        ${spotifySearchQuery ? `<button class="ov-sp-search-clear" data-ov="sp-clear-search" title="${esc(t("common.clear"))}">${icon("x", 12)}</button>` : ""}
      </div>` : ""}`;
}

export function libraryHtml(): string {
  return `
    <div class="ov-sp-library">
      <div class="ov-sp-library-header" id="ov-sp-library-header">
        ${libraryTabsHtml()}
      </div>
      <div class="ov-sp-panes">
        <div class="ov-sp-pane" id="ov-sp-playlist-list"${musicViewMode === "playlists" ? "" : ' style="display:none"'}></div>
        <div class="ov-sp-pane" id="ov-sp-track-list"${musicViewMode === "tracks" ? "" : ' style="display:none"'}></div>
      </div>
    </div>`;
}

export function setMusicViewMode(mode: "playlists" | "tracks"): void {
  musicViewMode = mode;
  const header = document.getElementById("ov-sp-library-header");
  if (header) header.innerHTML = libraryTabsHtml();
  const plList = document.getElementById("ov-sp-playlist-list");
  const trList = document.getElementById("ov-sp-track-list");
  if (plList) plList.style.display = mode === "playlists" ? "flex" : "none";
  if (trList) trList.style.display = mode === "tracks" ? "flex" : "none";
  if (mode === "playlists") renderPlaylistList();
  else renderTrackList();
}

export function retryButtonHtml(): string {
  return `<button class="btn ghost small" data-ov="sp-refresh-library">${icon("refresh", 13)} ${esc(t("overlay.retry"))}</button>`;
}

/** Backend codes become a sentence the player can act on. */
function spotifyErrorText(raw: string): string {
  if (raw === "not_running") return t("overlay.spotifyNotRunning");
  return raw.slice(0, 140);
}

/** The Connect receiver being off is fixed on the Player page, not by retrying. */
function spotifyErrorAction(raw: string): string {
  if (raw === "not_running") {
    return `<button class="btn ghost small" data-ov="sp-open">${icon("external", 13)} ${esc(t("overlay.openPlayer"))}</button>`;
  }
  return retryButtonHtml();
}

export function renderPlaylistList(): void {
  const host = document.getElementById("ov-sp-playlist-list");
  if (!host) return;
  if (playlistsState === "idle" || playlistsState === "loading") {
    host.innerHTML = skeletonHtml();
    return;
  }
  if (playlistsState === "error") {
    host.innerHTML = emptyBlockHtml(
      "alert-triangle",
      t("overlay.playlistsError"),
      spotifyErrorText(playlistsError),
      spotifyErrorAction(playlistsError),
    );
    return;
  }
  let lists = playlists ?? [];
  if (spotifySearchQuery.trim()) {
    const q = spotifySearchQuery.trim().toLowerCase();
    lists = lists.filter((list) => list.name.toLowerCase().includes(q));
  }
  if (lists.length === 0) {
    if (spotifySearchQuery.trim()) {
      host.innerHTML = emptyBlockHtml("search", t("common.noResults"), t("lib.noResultsHint"));
    } else {
      host.innerHTML = emptyBlockHtml("list", t("overlay.noPlaylists"), "", retryButtonHtml());
    }
    return;
  }
  host.innerHTML = lists
    .map(
      (list) => `
      <button class="ov-sp-row ov-sp-pl-row${list.uri === selectedPlaylist ? " selected" : ""}" data-ov="sp-select-playlist" data-uri="${esc(list.uri)}">
        ${list.artUrl
          ? `<img class="ov-sp-row-art" src="${esc(list.artUrl)}" alt="" loading="lazy" />`
          : `<span class="ov-sp-row-art ov-sp-row-art-empty">${icon("music", 15)}</span>`}
        <span class="ov-sp-row-meta">
          <span class="ov-sp-row-name">${esc(list.name)}</span>
          <span class="ov-sp-row-sub">${list.trackCount} ${esc(t("overlay.tracks"))}</span>
        </span>
        <span class="ov-sp-row-arrow">${icon("chevron-right", 14)}</span>
      </button>`,
    )
    .join("");
}

export function renderTrackList(): void {
  const host = document.getElementById("ov-sp-track-list");
  if (!host) return;
  if (!selectedPlaylist) {
    host.innerHTML = `
      <div class="ov-empty-block">
        <div class="ov-empty-icon">${icon("list", 28)}</div>
        <div class="ov-empty-title">${esc(t("overlay.libraryEmptyTitle"))}</div>
        <div class="ov-empty-desc">${esc(t("overlay.libraryEmptyDesc"))}</div>
        <button class="btn primary small" data-ov="sp-tab-playlists" style="margin-top:10px">
          ${icon("list", 13)} <span>${esc(t("overlay.library"))}</span>
        </button>
      </div>`;
    return;
  }
  if (tracksState === "idle" || tracksState === "loading") {
    host.innerHTML = skeletonHtml();
    return;
  }
  if (tracksState === "error") {
    host.innerHTML = emptyBlockHtml(
      "alert-triangle",
      t("overlay.playlistsError"),
      spotifyErrorText(tracksError),
      spotifyErrorAction(tracksError),
    );
    return;
  }
  let tracks = playlistTracks ?? [];
  if (spotifySearchQuery.trim()) {
    const q = spotifySearchQuery.trim().toLowerCase();
    tracks = tracks.filter(
      (track) =>
        track.name.toLowerCase().includes(q) || track.artist.toLowerCase().includes(q),
    );
  }
  const selObj = playlists?.find((playlist) => playlist.uri === selectedPlaylist);
  const trackHeaderHtml = `
    <div class="ov-sp-tracklist-bar">
      <div class="ov-sp-tl-left">
        <button class="btn ghost small ov-sp-back-inline" data-ov="sp-tab-playlists" title="${esc(t("music.back"))}">
          ${icon("arrow-left", 12)} <span>${esc(t("music.back"))}</span>
        </button>
        <span class="ov-sp-tl-title" title="${esc(selObj?.name || "")}">${esc(selObj?.name || t("overlay.tracks"))}</span>
      </div>
      <span class="ov-sp-tl-count">${playlistTracks?.length ?? 0} ${esc(t("overlay.tracks"))}</span>
    </div>`;

  if (tracks.length === 0) {
    if (spotifySearchQuery.trim()) {
      host.innerHTML =
        trackHeaderHtml + emptyBlockHtml("search", t("common.noResults"), t("lib.noResultsHint"));
    } else {
      host.innerHTML =
        trackHeaderHtml + emptyBlockHtml("list", t("overlay.noTracks"), "", retryButtonHtml());
    }
    return;
  }
  host.innerHTML =
    trackHeaderHtml +
    tracks
      .map(
        (track, index) => `
      <button class="ov-sp-row ov-sp-track" data-ov="sp-play-track" data-uri="${esc(track.uri)}" data-index="${index + 1}">
        <span class="ov-sp-track-index">${index + 1}</span>
        ${track.artUrl ? `<img class="ov-sp-row-art" src="${esc(track.artUrl)}" alt="" loading="lazy" />` : ""}
        <span class="ov-sp-row-meta">
          <span class="ov-sp-row-name">${esc(track.name)}</span>
          <span class="ov-sp-row-sub">${esc(track.artist)}</span>
        </span>
        <span class="ov-sp-track-time">${formatSpotifyTime(track.durationMs)}</span>
      </button>`,
      )
      .join("");
  paintTrackHighlight();
}

/** Marks the row of the track the engine is playing right now. */
export function paintTrackHighlight(): void {
  const current = deps?.currentTrackUri() ?? "";
  document.querySelectorAll<HTMLElement>(".ov-sp-track").forEach((row) => {
    const playing = Boolean(current) && row.dataset.uri === current;
    row.classList.toggle("playing", playing);
    const index = row.querySelector<HTMLElement>(".ov-sp-track-index");
    if (index) index.innerHTML = playing ? icon("volume-2", 12) : row.dataset.index ?? "";
  });
}

/** Loads the rootlist once per overlay session (the Rust side caches it too). */
export async function ensurePlaylists(force = false): Promise<void> {
  if (!force && (playlistsState === "loading" || playlistsState === "ready")) return;
  playlistsState = "loading";
  playlistsError = "";
  renderPlaylistList();
  try {
    playlists = await spotifyPlaybackPlaylists(force);
    playlistsState = "ready";
  } catch (error) {
    playlistsError = String(error).replace(/^Error: /, "");
    playlistsState = "error";
  }
  renderPlaylistList();
  const header = document.getElementById("ov-sp-library-header");
  if (header) header.innerHTML = libraryTabsHtml();
}

/** Opens a playlist: highlight it and load its tracks. */
export async function selectPlaylist(uri: string): Promise<void> {
  selectedPlaylist = uri;
  setMusicViewMode("tracks");
  renderPlaylistList();
  if (playlistTracks && tracksState === "ready" && tracksFor === uri) {
    renderTrackList();
    const header = document.getElementById("ov-sp-library-header");
    if (header) header.innerHTML = libraryTabsHtml();
    return;
  }
  tracksFor = uri;
  playlistTracks = null;
  tracksState = "loading";
  tracksError = "";
  renderTrackList();
  try {
    const tracks = await spotifyPlaybackPlaylistTracks(uri);
    // A slower earlier request must not replace the playlist the user is on.
    if (tracksFor !== uri) return;
    playlistTracks = tracks;
    tracksState = "ready";
  } catch (error) {
    if (tracksFor !== uri) return;
    tracksError = String(error).replace(/^Error: /, "");
    tracksState = "error";
  }
  renderTrackList();
  const header = document.getElementById("ov-sp-library-header");
  if (header) header.innerHTML = libraryTabsHtml();
}

/** Starts the open playlist at the clicked track. */
export async function playTrack(trackUri: string): Promise<void> {
  if (!selectedPlaylist) return;
  deps?.setMiniPlayerView();
  // Starting a receiver playlist must not double up with the embedded page.
  if (deps?.isSpotifyPagePlaying()) {
    void invoke("spotify_page_control", { action: "pause" }).catch(() => undefined);
  }
  try {
    await spotifyPlaybackPlay(selectedPlaylist, trackUri);
  } catch {
    // The next poll shows whatever the engine did.
  }
  window.setTimeout(() => void deps?.refreshMedia(), 600);
}

/** Forces a library refresh (the Rust caches are bypassed). */
export async function refreshLibrary(): Promise<void> {
  if (musicViewMode === "tracks" && selectedPlaylist) {
    const requested = selectedPlaylist;
    tracksFor = requested;
    tracksState = "loading";
    tracksError = "";
    renderTrackList();
    try {
      const tracks = await spotifyPlaybackPlaylistTracks(requested);
      if (selectedPlaylist !== requested || tracksFor !== requested) return;
      playlistTracks = tracks;
      tracksState = "ready";
    } catch (error) {
      if (selectedPlaylist !== requested || tracksFor !== requested) return;
      tracksError = String(error).replace(/^Error: /, "");
      tracksState = "error";
    }
    renderTrackList();
  } else {
    await ensurePlaylists(true);
  }
}

export function toggleSpotifySearch(): void {
  spotifySearchOpen = !spotifySearchOpen;
  if (!spotifySearchOpen) spotifySearchQuery = "";
  const header = document.getElementById("ov-sp-library-header");
  if (header) header.innerHTML = libraryTabsHtml();
  if (musicViewMode === "playlists") renderPlaylistList();
  else renderTrackList();
  if (spotifySearchOpen) {
    window.setTimeout(() => document.getElementById("ov-sp-search-input")?.focus(), 50);
  }
}

export function clearSpotifySearch(): void {
  spotifySearchQuery = "";
  const header = document.getElementById("ov-sp-library-header");
  if (header) header.innerHTML = libraryTabsHtml();
  if (musicViewMode === "playlists") renderPlaylistList();
  else renderTrackList();
}

export function setSpotifySearchQuery(value: string): void {
  spotifySearchQuery = value;
  if (musicViewMode === "playlists") renderPlaylistList();
  else renderTrackList();
}

export function resetSpotifyLibraryOnSession(): void {
  // The Spotify library tab, mini-view and search survive close/reopen; only
  // revert an empty tracks view back to the playlist list.
  if (!selectedPlaylist) musicViewMode = "playlists";
}
