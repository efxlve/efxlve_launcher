/**
 * Overlay Music/Spotify view: the media card, the full player, the playlists
 * browser and the Spotify Connect engine bridge.
 *
 * One-way dependency: the page configures widget queries through
 * configureMusic; this module never imports overlay.ts.
 */

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { icon } from "../../core/icons";
import { anyMediaPageVisible, mediaPageVisible, visibleMediaSources, type MediaSource } from "../../core/page-visibility";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { mediaPageControl, mediaPageNow, mediaPageSeek, type MediaPageNow, type MediaService } from "../music/media-client";
import {
  formatTime as formatSpotifyTime,
  spotifyPageNow,
  spotifyPageSeek,
  spotifyPlaybackControl,
  spotifyPlaybackNow,
  spotifyPlaybackPlay,
  spotifyPlaybackPlaylistTracks,
  spotifyPlaybackPlaylists,
  spotifyPlaybackStart,
  spotifyPlaybackStatus,
  type NowPlaying,
  type PlaylistSummary,
  type SpotifyPageNow,
  type TrackSummary,
} from "../music/spotify-client";
import { emptyBlockHtml, setText } from "./overlay-view-helpers";

interface MusicDeps {
  isWidgetOpen: (tab: "music") => boolean;
  viewEl: (tab: "music") => HTMLElement | null;
  renderHome: () => void;
  syncWidgetSizeClasses: (tab: string, w: number, h: number) => void;
}

let deps: MusicDeps | null = null;

export function configureMusic(next: MusicDeps): void {
  deps = next;
}

function musicOpen(): boolean {
  return deps?.isWidgetOpen("music") ?? false;
}

function musicView(): HTMLElement | null {
  return deps?.viewEl("music") ?? null;
}

/** The launcher's Connect receiver and the embedded page states. */
let spotifyEngineOn = false;
let spotifyPaired = false;
let spotifyNow: NowPlaying | null = null;
let spotifyPage: SpotifyPageNow | null = null;
let yt: Record<MediaService, MediaPageNow | null> = { ytmusic: null, youtube: null };
/** The source the overlay is showing right now. */
let overlayNow: OverlayMediaModel | null = null;
/** Auto follows the audible source; a value pins the overlay to one service. */
let overlaySourceChoice: "auto" | MediaSource = "auto";
/** Interpolation reference for the overlay progress bar. */
let mediaBaseMs = 0;
let mediaBaseAt = 0;
let lastMediaKey = "";
/** Avoids a pause loop while two pollers settle. */
let autoPauseAt = 0;
/** Which source/engine was audible on the previous poll. */
let liveBefore = new Set<string>();
/** Library browser state (playlists + the open playlist's tracks). */
let playlists: PlaylistSummary[] | null = null;
let playlistsState: "idle" | "loading" | "ready" | "error" = "idle";
let playlistsError = "";
let selectedPlaylist: string | null = null;
let playlistTracks: TrackSummary[] | null = null;
let tracksState: "idle" | "loading" | "ready" | "error" = "idle";
let tracksError = "";
let tracksFor: string | null = null;

/* 6. Full Music View */

interface OverlayMediaModel {
  active: boolean;
  source: MediaSource;
  engine?: "page" | "receiver";
  isSpotify: boolean;
  sourceLabel: string;
  title: string;
  artist: string;
  album: string;
  artUrl: string;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  canSeek: boolean;
  canShuffleRepeat: boolean;
  shuffle: boolean;
  repeat: string;
  volumePercent: number | null;
  deviceName: string;
  url: string;
  isAd: boolean;
  canSkipAd: boolean;
  isLive: boolean;
}

function sourceLabel(source: MediaSource): string {
  if (source === "spotify") return t("overlay.tabSpotify");
  if (source === "ytmusic") return t("music.youtubeMusic");
  return t("music.youtube");
}

function sourceIcon(source: MediaSource): "spotify" | "youtube-music" | "youtube" {
  if (source === "spotify") return "spotify";
  if (source === "ytmusic") return "youtube-music";
  return "youtube";
}

function idleSource(): MediaSource {
  if (overlaySourceChoice !== "auto") return overlaySourceChoice;
  if (mediaPageVisible("spotify")) return "spotify";
  return visibleMediaSources()[0] ?? "spotify";
}

export function getOverlayMedia(): OverlayMediaModel {
  if (overlayNow?.active) return overlayNow;
  const source = idleSource();
  return {
    active: false,
    source,
    isSpotify: source === "spotify",
    sourceLabel:
      overlaySourceChoice !== "auto"
        ? sourceLabel(source)
        : visibleMediaSources().length === 1
          ? sourceLabel(source)
          : t("nav.media"),
    title: t("overlay.noMedia"),
    artist: t("overlay.idleHint"),
    album: "",
    artUrl: "",
    isPlaying: false,
    positionMs: 0,
    durationMs: 0,
    canSeek: false,
    canShuffleRepeat: false,
    shuffle: false,
    repeat: "off",
    volumePercent: null,
    deviceName: "",
    url: "spotify:",
    isAd: false,
    canSkipAd: false,
    isLive: false,
  };
}

function ytModel(service: MediaService): OverlayMediaModel | null {
  const now = yt[service];
  if (!now || !mediaPageVisible(service) || (!now.title && !now.audio)) return null;
  return {
    active: true,
    source: service,
    isSpotify: false,
    sourceLabel: sourceLabel(service),
    title: now.title || t("overlay.noMedia"),
    artist: now.artist || (now.isLive ? t("music.live") : ""),
    album: now.album,
    artUrl: now.art,
    isPlaying: Boolean(now.audio || now.playing),
    positionMs: now.positionMs,
    durationMs: now.durationMs,
    canSeek: !now.isLive && now.durationMs > 0,
    canShuffleRepeat: false,
    shuffle: false,
    repeat: "off",
    volumePercent: now.volumePercent,
    deviceName: "",
    url: now.url,
    isAd: now.isAd,
    canSkipAd: now.canSkipAd,
    isLive: now.isLive,
  };
}

function spotifyPageModel(): OverlayMediaModel | null {
  if (!mediaPageVisible("spotify") || !spotifyPage || (!spotifyPage.title && !spotifyPage.audio)) {
    return null;
  }
  return {
    active: true,
    source: "spotify",
    engine: "page",
    isSpotify: true,
    sourceLabel: t("overlay.tabSpotify"),
    title: spotifyPage.title || t("overlay.noMedia"),
    artist: spotifyPage.artist,
    album: spotifyPage.album,
    artUrl: spotifyPage.art,
    isPlaying: Boolean(spotifyPage.audio || spotifyPage.playing),
    positionMs: spotifyPage.positionMs,
    durationMs: spotifyPage.durationMs,
    canSeek: spotifyPage.durationMs > 0,
    canShuffleRepeat: false,
    shuffle: false,
    repeat: "off",
    volumePercent: null,
    deviceName: "",
    url: "spotify:",
    isAd: false,
    canSkipAd: false,
    isLive: false,
  };
}

function spotifyReceiverModel(): OverlayMediaModel | null {
  if (!mediaPageVisible("spotify") || !spotifyEngineOn || !spotifyNow) return null;
  return {
    active: true,
    source: "spotify",
    engine: "receiver",
    isSpotify: true,
    sourceLabel: spotifyNow.deviceName ? `Spotify · ${spotifyNow.deviceName}` : t("overlay.tabSpotify"),
    title: spotifyNow.title || t("overlay.noMedia"),
    artist: spotifyNow.artist,
    album: spotifyNow.album,
    artUrl: spotifyNow.artUrl,
    isPlaying: spotifyNow.isPlaying,
    positionMs: spotifyNow.progressMs,
    durationMs: spotifyNow.durationMs,
    canSeek: true,
    canShuffleRepeat: true,
    shuffle: spotifyNow.shuffle,
    repeat: spotifyNow.repeat,
    volumePercent: spotifyNow.volumePercent,
    deviceName: spotifyNow.deviceName,
    url: spotifyNow.url,
    isAd: false,
    canSkipAd: false,
    isLive: false,
  };
}

/** Keeps the current source while it plays; a source that just started wins. */
function mediaKey(entry: OverlayMediaModel): string {
  return `${entry.source}|${entry.engine ?? ""}`;
}

function pickOverlayMedia(all: OverlayMediaModel[]): OverlayMediaModel | null {
  const live = all.filter((entry) => entry.isPlaying);
  const liveKeys = new Set(live.map(mediaKey));
  const newly = live.filter((entry) => !liveBefore.has(mediaKey(entry)));
  let next: OverlayMediaModel | null = null;

  if (overlaySourceChoice !== "auto") {
    const chosen = all.filter((entry) => entry.source === overlaySourceChoice);
    next =
      chosen.find((entry) => entry.isPlaying) ??
      chosen.find((entry) => overlayNow && mediaKey(entry) === mediaKey(overlayNow)) ??
      chosen[0] ??
      null;
  } else if (newly.length) {
    next = newly.find((entry) => overlayNow && entry.source === overlayNow.source) ?? newly[0];
  } else if (overlayNow) {
    const same = all.find((entry) => mediaKey(entry) === mediaKey(overlayNow!));
    if (same?.isPlaying) next = same;
  }
  if (!next && live.length) next = live[0];
  if (!next && overlayNow) {
    next = all.find((entry) => mediaKey(entry) === mediaKey(overlayNow!) && entry.title) ?? null;
  }
  if (!next) next = all.find((entry) => entry.title) ?? null;
  liveBefore = liveKeys;
  return next;
}

/** Pins the overlay player to one service, or returns it to Auto. */
export function setOverlaySourceChoice(choice: "auto" | MediaSource): void {
  if (choice !== "auto" && !mediaPageVisible(choice)) return;
  overlaySourceChoice = choice;
  if (musicOpen()) renderMusicTab();
  else deps?.renderHome();
  void refreshMedia();
}

/** Pauses every audible launcher source except the one the overlay shows. */
async function pauseOtherOverlaySources(winner: OverlayMediaModel): Promise<void> {
  if (Date.now() - autoPauseAt < 4000) return;
  const tasks: Promise<unknown>[] = [];
  const pageLive = Boolean(spotifyPage?.audio || spotifyPage?.playing);
  const receiverLive = Boolean(spotifyEngineOn && spotifyNow?.isPlaying);
  if (winner.source === "spotify") {
    if (pageLive && winner.engine !== "page") {
      tasks.push(invoke("spotify_page_control", { action: "playpause" }));
    }
    if (receiverLive && winner.engine !== "receiver") {
      tasks.push(spotifyPlaybackControl("pause"));
    }
  } else {
    if (pageLive) tasks.push(invoke("spotify_page_control", { action: "playpause" }));
    if (receiverLive) tasks.push(spotifyPlaybackControl("pause"));
  }
  for (const service of ["ytmusic", "youtube"] as MediaService[]) {
    if (winner.source === service) continue;
    const now = yt[service];
    if (now && (now.audio || now.playing)) tasks.push(mediaPageControl(service, "pause"));
  }
  if (!tasks.length) return;
  autoPauseAt = Date.now();
  await Promise.allSettled(tasks);
  window.setTimeout(() => void refreshMedia(), 600);
}

export function spotifyLogoSvg(size = 48): string {
  return `<svg class="ov-sp-logo-svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor"><path d="M12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10S17.523 2 12 2zm4.586 14.424c-.18.295-.563.387-.857.208-2.35-1.435-5.308-1.76-8.793-.963-.335.077-.67-.133-.746-.468-.077-.334.132-.67.467-.746 3.808-.87 7.076-.505 9.72 1.11.295.18.388.563.209.858zm1.224-2.72c-.226.368-.71.482-1.077.256-2.69-1.653-6.79-2.132-9.97-1.167-.412.124-.852-.11-.977-.522-.124-.412.11-.852.522-.977 3.633-1.102 8.147-.568 11.246 1.332.367.227.48.71.256 1.078zm.105-2.835C14.692 8.92 9.375 8.745 6.297 9.68c-.495.15-1.02-.132-1.17-.626-.15-.494.133-1.02.627-1.17 3.535-1.073 9.404-.866 13.14 1.352.444.264.59.84.327 1.284-.264.444-.84.59-1.284.327z"/></svg>`;
}

let lastSpotifyStartAttempt = 0;

/** Ensures the Spotify playback engine is running in the background silently. */
export function ensureSpotifyEngine(force = false): void {
  // An unpaired receiver would open Spotify's approval page in the browser, so
  // only an explicit user action may start it before pairing. A paired receiver
  // comes up quietly in the background.
  if (!force && !spotifyPaired) return;
  const now = Date.now();
  if (spotifyEngineOn || now - lastSpotifyStartAttempt < 10000) return;
  lastSpotifyStartAttempt = now;
  void spotifyPlaybackStart()
    .then(() => {
      spotifyEngineOn = true;
    })
    .catch(() => undefined);
}

/** The audible source in the overlay, or the idle state. */
export async function refreshMedia(): Promise<void> {
  if (overlaySourceChoice !== "auto" && !mediaPageVisible(overlaySourceChoice)) {
    overlaySourceChoice = "auto";
  }
  const status = await spotifyPlaybackStatus().catch(() => null);
  spotifyEngineOn = status?.running === true;
  spotifyPaired = status?.paired === true;
  // Opening the music widget is a user request to use the player: a paired
  // receiver may start on its own then. Opening the panel for performance or
  // captures never starts it.
  if (!spotifyEngineOn && spotifyPaired && musicOpen() && mediaPageVisible("spotify")) {
    ensureSpotifyEngine();
  }

  const [receiver, page, ytmusic, youtube] = await Promise.all([
    spotifyEngineOn ? spotifyPlaybackNow().catch(() => null) : Promise.resolve(null),
    spotifyPageNow().catch(() => null),
    mediaPageNow("ytmusic").catch(() => null),
    mediaPageNow("youtube").catch(() => null),
  ]);
  spotifyNow = receiver;
  spotifyPage = page;
  yt = { ytmusic, youtube };

  const all = [
    ytModel("ytmusic"),
    ytModel("youtube"),
    spotifyPageModel(),
    spotifyReceiverModel(),
  ].filter((entry): entry is OverlayMediaModel => Boolean(entry));
  const next = pickOverlayMedia(all);
  const liveCount = all.filter((entry) => entry.isPlaying).length;
  if (next?.isPlaying && liveCount > 1) {
    void pauseOtherOverlaySources(next);
  }
  const key = next ? `${next.source}|${next.engine ?? ""}|${next.active}` : "idle";
  if (key !== lastMediaKey) {
    lastMediaKey = key;
    overlayNow = next;
    if (next) {
      mediaBaseMs = next.positionMs;
      mediaBaseAt = Date.now();
    }
    if (musicOpen()) renderMusicTab();
    else deps?.renderHome();
    return;
  }
  overlayNow = next;
  if (next) {
    mediaBaseMs = next.positionMs;
    mediaBaseAt = Date.now();
  }
  patchMediaSurfaces();
}

/** Home media card header: the source that is playing, or the Player. */
export function mediaCardTitleHtml(): string {
  const m = getOverlayMedia();
  if (!m.active) {
    return `${icon("music", 14)} <span class="title-text">${esc(t("nav.media"))}</span>`;
  }
  return `${icon(sourceIcon(m.source), 14)} <span class="title-text">${esc(m.sourceLabel)}</span>`;
}

/** Home dashboard media card content. */
export function mediaCardInnerHtml(): string {
  const m = getOverlayMedia();
  if (m.active) {
    const state = m.isAd ? t("music.ad") : m.isLive ? t("music.live") : "";
    return `
      <div class="ov-media-top">
        ${m.artUrl
          ? `<img class="ov-media-art" id="ov-media-art" src="${esc(m.artUrl)}" alt="" />`
          : `<div class="ov-media-icon" id="ov-media-art">${icon(sourceIcon(m.source), 20)}</div>`}
        <div class="ov-media-details">
          <div class="ov-media-title" id="ov-media-title">${esc(m.title)}</div>
          <div class="ov-media-artist" id="ov-media-artist">${esc(m.artist)}</div>
          <div class="ov-media-source" id="ov-media-source">${esc(state ? `${m.sourceLabel} · ${state}` : m.sourceLabel)}</div>
        </div>
      </div>
      <div class="ov-media-btns">
        <button class="icon-btn" data-ov="media-prev">${icon("skip-back", 18)}</button>
        <button class="btn" data-ov="media-toggle" style="width:48px;justify-content:center" id="ov-media-toggle">${icon(m.isPlaying ? "pause" : "play", 18)}</button>
        <button class="icon-btn" data-ov="media-next">${icon("skip-forward", 18)}</button>
      </div>`;
  }
  return `
    <div class="ov-media-top" style="margin-bottom:8px">
      <div class="ov-media-icon">${icon("music", 20)}</div>
      <div class="ov-media-details">
        <div class="ov-media-title" id="ov-media-title">${esc(t("overlay.noMedia"))}</div>
        <div class="ov-media-artist" id="ov-media-artist">${esc(t("overlay.openPlayer"))}</div>
      </div>
    </div>
    <div class="ov-media-btns">
      <button class="btn ghost small" data-ov="sp-open" style="width:100%;justify-content:center">${icon("external", 14)} <span>${esc(t("overlay.openPlayer"))}</span></button>
    </div>`;
}

/* 6. Spotify Overlay Widget View */
let musicViewMode: "playlists" | "tracks" = "playlists";
let spotifySearchQuery = "";
let spotifySearchOpen = false;
let spotifyMiniView: "player" | "library" = "player";

export function updateMusicMiniViewState(): void {
  const widget = document.getElementById("ov-widget-music");
  if (!widget) return;
  widget.dataset.miniView = spotifyMiniView;
  const btn = document.getElementById("ov-sp-mini-toggle-btn");
  if (btn) {
    btn.innerHTML = spotifyMiniView === "player" ? icon("list", 12) : icon("music", 12);
    btn.title = spotifyMiniView === "player" ? t("overlay.library") : "Player";
  }
}

export function renderMusicTab(): void {
  const el = musicView();
  if (!el) return;
  const media = getOverlayMedia();
  const sourceBar = sourceTabsHtml();
  // The playlist browser is the launcher's Spotify receiver. YouTube sources
  // and a signed-out Spotify page keep the player card and point at the Player
  // page for library work.
  const noReceiverLibrary = media.source === "spotify" && media.engine === "page" && !spotifyPaired;
  if (media.source !== "spotify" || noReceiverLibrary) {
    el.innerHTML = `
      ${sourceBar}
      ${unifiedPlayerHtml(media)}
      <div class="ov-sp-library">
        <div class="ov-empty-block">
          <div class="ov-empty-icon">${icon(sourceIcon(media.source), 28)}</div>
          <div class="ov-empty-title">${esc(media.sourceLabel)}</div>
          <div class="ov-empty-desc">${esc(t("overlay.ytLibraryHint"))}</div>
          <button class="btn primary small" data-ov="sp-open" style="margin-top:10px">
            ${icon("external", 13)} <span>${esc(t("overlay.openPlayer"))}</span>
          </button>
        </div>
      </div>`;
    const widget = document.getElementById("ov-widget-music");
    if (widget) {
      deps?.syncWidgetSizeClasses("music", widget.offsetWidth, widget.offsetHeight);
      updateMusicMiniViewState();
    }
    return;
  }
  if (!selectedPlaylist && musicViewMode === "tracks") {
    musicViewMode = "playlists";
  }
  el.innerHTML = `
    ${sourceBar}
    ${unifiedPlayerHtml(media)}
    ${libraryHtml()}`;
  renderPlaylistList();
  renderTrackList();
  void ensurePlaylists();
  const widget = document.getElementById("ov-widget-music");
  if (widget) {
    deps?.syncWidgetSizeClasses("music", widget.offsetWidth, widget.offsetHeight);
    updateMusicMiniViewState();
  }
}

/** Source pills: Auto follows the audible source; a pill pins the overlay. */
function sourceTabsHtml(): string {
  const sources = visibleMediaSources();
  if (sources.length < 2) return "";
  const active = overlaySourceChoice;
  const pill = (
    value: "auto" | MediaSource,
    label: string,
    iconName: "refresh" | "spotify" | "youtube-music" | "youtube",
  ) =>
    `<button class="ov-sp-tab-btn${active === value ? " active" : ""}" data-ov="ov-source" data-source="${value}" type="button">${icon(iconName, 12)} <span>${esc(label)}</span></button>`;
  return `
    <div class="ov-sp-tabs-bar ov-sp-source-bar">
      <div class="ov-sp-tabs">
        ${pill("auto", t("overlay.sourceAuto"), "refresh")}
        ${sources.map((source) => pill(source, sourceLabel(source), sourceIcon(source))).join("")}
      </div>
    </div>`;
}

export function unifiedPlayerHtml(m: OverlayMediaModel): string {
  if (!m.active) {
    return `
      <div class="ov-card ov-sp-player ov-sp-idle">
        <div class="ov-sp-player-main">
          <div class="ov-sp-art" id="ov-sp-art">
            ${icon("music", 32)}
          </div>
          <div class="ov-sp-info">
            <div class="ov-sp-title" id="ov-sp-title">${esc(t("overlay.noMedia"))}</div>
            <div class="ov-sp-artist" id="ov-sp-artist">${esc(t("overlay.idleHint"))}</div>
          </div>
        </div>
        <div class="ov-sp-idle-actions">
          <button class="btn ghost small ov-sp-open-btn" data-ov="sp-open">
            ${icon("external", 13)} <span>${esc(t("overlay.openPlayer"))}</span>
          </button>
        </div>
      </div>`;
  }

  const state = m.isAd ? t("music.ad") : m.isLive ? t("music.live") : "";
  const openLabel = m.source === "spotify" ? t("overlay.openSpotify") : t("overlay.openPlayer");
  const placeholder = m.isSpotify
    ? `<div class="ov-sp-art ov-sp-art-spotify" id="ov-sp-art">${spotifyLogoSvg(32)}</div>`
    : `<div class="ov-sp-art" id="ov-sp-art">${icon(sourceIcon(m.source), 30)}</div>`;

  return `
    <div class="ov-card ov-sp-player"${m.artUrl ? ` style="--ov-hero-art:url('${esc(m.artUrl)}')"` : ""}>
      <div class="ov-sp-player-main">
        ${m.artUrl
          ? `<img class="ov-sp-art" id="ov-sp-art" src="${esc(m.artUrl)}" alt="" />`
          : placeholder}
        <div class="ov-sp-info">
          <div class="ov-sp-meta-top">
            <div class="ov-sp-title" id="ov-sp-title" title="${esc(m.title)}">${esc(m.title)}</div>
            <div class="ov-media-source" id="ov-sp-source-badge">${esc(state ? `${m.sourceLabel} · ${state}` : m.sourceLabel)}</div>
          </div>
          <div class="ov-sp-artist" id="ov-sp-artist" title="${esc(m.artist)}">${esc(m.artist)}</div>
          <div class="ov-sp-album" id="ov-sp-album"${m.album ? "" : ' style="display:none"'}>${esc(m.album)}</div>
        </div>
      </div>

      <div class="ov-sp-timeline">
        <div class="ov-sp-progress" id="ov-sp-progress" data-ov="sp-seek" title="${m.canSeek ? "Seek" : ""}">
          <div class="ov-sp-progress-fill" id="ov-sp-progress-fill"></div>
        </div>
        <div class="ov-sp-times">
          <span id="ov-sp-elapsed">0:00</span>
          <span id="ov-sp-duration">${m.isLive ? esc(t("music.live")) : m.durationMs ? formatSpotifyTime(m.durationMs) : "0:00"}</span>
        </div>
      </div>

      <div class="ov-sp-controls">
        ${m.canShuffleRepeat ? `<button class="icon-btn ov-sp-ctrl-btn${m.shuffle ? " active" : ""}" id="ov-sp-shuffle" data-ov="sp-shuffle" title="${esc(t("music.shuffle"))}">${icon("shuffle", 14)}</button>` : ""}
        <button class="icon-btn ov-sp-ctrl-btn" data-ov="media-prev" title="${esc(t("music.previous"))}">${icon("skip-back", 16)}</button>
        <button class="btn primary ov-sp-play-btn" data-ov="media-toggle" id="ov-sp-toggle" title="${esc(t("music.playPause"))}">
          ${icon(m.isPlaying ? "pause" : "play", 18)}
        </button>
        <button class="icon-btn ov-sp-ctrl-btn" data-ov="media-next" title="${esc(m.isAd && m.canSkipAd ? t("music.skipAd") : t("music.next"))}">${icon(m.isAd && m.canSkipAd ? "x" : "skip-forward", 16)}</button>
        ${m.canShuffleRepeat ? `<button class="icon-btn ov-sp-ctrl-btn${m.repeat !== "off" ? " active" : ""}" id="ov-sp-repeat" data-ov="sp-repeat" title="${esc(t("music.repeat"))}">${icon("repeat", 14)}</button>` : ""}
      </div>

      <div class="ov-sp-extras">
        ${m.volumePercent != null ? `
          <div class="ov-sp-volume" title="${esc(t("mini.volume"))}">
            ${icon("volume-2", 13)}
            <input type="range" id="ov-sp-volume" min="0" max="100" value="${m.volumePercent}" />
          </div>` : `<span></span>`}
        <button class="btn ghost small ov-sp-open-btn" data-ov="sp-open" title="${esc(openLabel)}">
          ${icon("external", 12)} <span>${esc(openLabel)}</span>
        </button>
      </div>
    </div>`;
}

/* ---------- Library browser (dual-tab: playlists <-> tracks) ---------- */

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

/** Shimmering rows while a library pane loads. */
function skeletonHtml(): string {
  return `<div class="ov-sp-skeleton">${Array.from(
    { length: 5 },
    (_, index) => `
    <div class="ov-sp-skel-row">
      <span class="ov-sp-skel-art"></span>
      <span class="ov-sp-skel-lines">
        <span class="ov-sp-skel-line" style="width:${72 - index * 9}%"></span>
        <span class="ov-sp-skel-line short" style="width:${38 - index * 4}%"></span>
      </span>
    </div>`,
  ).join("")}</div>`;
}

export function retryButtonHtml(): string {
  return `<button class="btn ghost small" data-ov="sp-refresh-library">${icon("refresh", 13)} ${esc(t("overlay.retry"))}</button>`;
}

export function renderPlaylistList(): void {
  const host = document.getElementById("ov-sp-playlist-list");
  if (!host) return;
  if (playlistsState === "idle" || playlistsState === "loading") {
    host.innerHTML = skeletonHtml();
    return;
  }
  if (playlistsState === "error") {
    host.innerHTML = emptyBlockHtml("alert-triangle", t("overlay.playlistsError"), playlistsError.slice(0, 140), retryButtonHtml());
    return;
  }
  let lists = playlists ?? [];
  if (spotifySearchQuery.trim()) {
    const q = spotifySearchQuery.trim().toLowerCase();
    lists = lists.filter((l) => l.name.toLowerCase().includes(q));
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
    host.innerHTML = emptyBlockHtml("alert-triangle", t("overlay.playlistsError"), tracksError.slice(0, 140), retryButtonHtml());
    return;
  }
  let tracks = playlistTracks ?? [];
  if (spotifySearchQuery.trim()) {
    const q = spotifySearchQuery.trim().toLowerCase();
    tracks = tracks.filter((t) => t.name.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q));
  }
  const selObj = playlists?.find((p) => p.uri === selectedPlaylist);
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
      host.innerHTML = trackHeaderHtml + emptyBlockHtml("search", t("common.noResults"), t("lib.noResultsHint"));
    } else {
      host.innerHTML = trackHeaderHtml + emptyBlockHtml("list", t("overlay.noTracks"), "", retryButtonHtml());
    }
    return;
  }
  host.innerHTML = trackHeaderHtml + tracks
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
function paintTrackHighlight(): void {
  const current = spotifyNow?.uri ?? "";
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
  spotifyMiniView = "player";
  updateMusicMiniViewState();
  // Starting a receiver playlist must not double up with the embedded page.
  if (spotifyPage?.audio || spotifyPage?.playing) {
    void invoke("spotify_page_control", { action: "playpause" }).catch(() => undefined);
  }
  try {
    await spotifyPlaybackPlay(selectedPlaylist, trackUri);
  } catch {
    // The next poll shows whatever the engine did.
  }
  window.setTimeout(() => void refreshMedia(), 600);
}

/**
 * "Open in Player": brings the launcher forward on the source's tab. Spotify
 * still prefers the embedded page (and the browser when it has no session);
 * YouTube hands the window to the Player page.
 */
export async function openOverlayMediaPage(): Promise<void> {
  const m = getOverlayMedia();
  if (m.source !== "spotify") {
    try {
      await invoke("media_open_in_launcher", { service: m.source });
    } catch {
      // The launcher stays closed; the overlay player still works.
    }
    return;
  }
  const url = spotifyNow?.url && spotifyNow.url !== "spotify:" ? spotifyNow.url : "https://open.spotify.com/";
  try {
    const opened = await invoke<boolean>("spotify_open_in_launcher", { url });
    if (opened) return;
  } catch {
    // Fall through to the browser.
  }
  void openUrl(url).catch(() => undefined);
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

/** Swaps an artwork slot between the image and its placeholder. */
function patchArt(id: string, artUrl: string, placeholderSvg: string, placeholderClass: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  if (artUrl) {
    if (el.tagName !== "IMG") {
      el.outerHTML = `<img class="${placeholderClass}" id="${id}" src="${esc(artUrl)}" alt="" />`;
    } else if (el.getAttribute("src") !== artUrl) {
      el.setAttribute("src", artUrl);
    }
  } else if (el.tagName === "IMG") {
    el.outerHTML = `<div class="${placeholderClass}" id="${id}">${placeholderSvg}</div>`;
  }
}

/** In-place updates for whichever media surfaces exist right now. */
export function patchMediaSurfaces(): void {
  const m = getOverlayMedia();
  const state = m.isAd ? t("music.ad") : m.isLive ? t("music.live") : "";
  const homeTitle = document.getElementById("ov-media-title");
  if (homeTitle) {
    homeTitle.textContent = m.active ? m.title : t("overlay.noMedia");
    setText("ov-media-artist", m.active ? m.artist : t("overlay.openPlayer"));
    setText("ov-media-source", m.active ? (state ? `${m.sourceLabel} · ${state}` : m.sourceLabel) : "");
    const cardTitle = document.getElementById("ov-media-card-title");
    if (cardTitle) {
      const kind = m.active ? m.source : "none";
      if (cardTitle.dataset.kind !== kind) {
        cardTitle.dataset.kind = kind;
        cardTitle.innerHTML = mediaCardTitleHtml();
      }
    }
    const toggle = document.getElementById("ov-media-toggle");
    if (toggle) toggle.innerHTML = icon(m.isPlaying ? "pause" : "play", 18);
    document.querySelectorAll<HTMLElement>('[data-ov="media-next"]').forEach((button) => {
      const skipping = m.source !== "spotify" && m.isAd && m.canSkipAd;
      button.innerHTML = icon(skipping ? "x" : "skip-forward", 18);
      button.title = skipping ? t("music.skipAd") : t("music.next");
      button.setAttribute("aria-label", button.title);
    });
    patchArt(
      "ov-media-art",
      m.artUrl,
      icon(m.active ? sourceIcon(m.source) : "music", 20),
      "ov-media-icon",
    );
  }

  const spTitle = document.getElementById("ov-sp-title");
  if (spTitle) {
    spTitle.textContent = m.title;
    setText("ov-sp-artist", m.artist);
    const albumEl = document.getElementById("ov-sp-album");
    if (albumEl) {
      albumEl.textContent = m.album;
      albumEl.style.display = m.album ? "" : "none";
    }
    const badge = document.getElementById("ov-sp-source-badge");
    if (badge) badge.textContent = state ? `${m.sourceLabel} · ${state}` : m.sourceLabel;
    const toggle = document.getElementById("ov-sp-toggle");
    if (toggle) toggle.innerHTML = icon(m.isPlaying ? "pause" : "play", 18);

    const shuffleBtn = document.getElementById("ov-sp-shuffle");
    if (shuffleBtn) shuffleBtn.classList.toggle("active", Boolean(m.shuffle));

    const repeatBtn = document.getElementById("ov-sp-repeat");
    if (repeatBtn) {
      repeatBtn.classList.toggle("active", m.repeat !== "off");
      repeatBtn.classList.toggle("repeat-track", m.repeat === "track");
    }

    const volume = document.getElementById("ov-sp-volume") as HTMLInputElement | null;
    if (volume && document.activeElement !== volume && m.volumePercent != null) {
      volume.value = String(m.volumePercent);
    }

    patchArt(
      "ov-sp-art",
      m.artUrl,
      m.isSpotify ? spotifyLogoSvg(30) : icon(sourceIcon(m.source), 26),
      m.isSpotify && !m.artUrl ? "ov-sp-art ov-sp-art-spotify" : "ov-sp-art",
    );

    paintMediaProgress();
    if (m.source === "spotify") paintTrackHighlight();
  }
}

/** Moves the music-tab progress bar between API polls. */
export function paintMediaProgress(): void {
  const fill = document.getElementById("ov-sp-progress-fill");
  if (!fill) return;
  const m = getOverlayMedia();
  const duration = m.durationMs || 0;
  let elapsed = mediaBaseMs;
  if (m.isPlaying) elapsed += Date.now() - mediaBaseAt;
  elapsed = Math.max(0, Math.min(elapsed, duration || elapsed));
  if (m.isLive) {
    fill.style.width = "0%";
    setText("ov-sp-elapsed", formatSpotifyTime(elapsed));
    setText("ov-sp-duration", t("music.live"));
    return;
  }
  fill.style.width = duration > 0 ? `${Math.min(100, (elapsed / duration) * 100)}%` : "0%";
  setText("ov-sp-elapsed", formatSpotifyTime(elapsed));
  setText("ov-sp-duration", duration > 0 ? formatSpotifyTime(duration) : "0:00");
}

function pageAction(action: "play" | "pause" | "next" | "previous"): string {
  if (action === "next") return "next";
  if (action === "previous") return "previous";
  return "playpause";
}

/** Optimistic transport call from the overlay, routed to the active source. */
export async function overlayMediaControl(
  action: "play" | "pause" | "next" | "previous" | "seek" | "volume" | "shuffle" | "repeat" | "skipad",
  value?: number | null,
): Promise<void> {
  const m = getOverlayMedia();
  if (!m.active) return;
  if (action === "play" || action === "pause") {
    overlayNow = overlayNow ? { ...overlayNow, isPlaying: action === "play" } : null;
    patchMediaSurfaces();
  }
  if (action === "skipad") {
    if (m.source !== "spotify") {
      await mediaPageControl(m.source as MediaService, "skipad").catch(() => undefined);
    }
    window.setTimeout(() => void refreshMedia(), 500);
    return;
  }
  try {
    if (m.source === "spotify") {
      if (m.engine === "page") {
        if (action === "seek") {
          await spotifyPageSeek(m.durationMs > 0 ? (value ?? 0) / m.durationMs : 0);
        } else if (
          action === "play" ||
          action === "pause" ||
          action === "next" ||
          action === "previous"
        ) {
          await invoke("spotify_page_control", { action: pageAction(action) });
        }
      } else {
        await spotifyPlaybackControl(action, value ?? null);
      }
    } else {
      const service = m.source as MediaService;
      if (action === "seek") {
        await mediaPageSeek(service, m.durationMs > 0 ? (value ?? 0) / m.durationMs : 0);
      } else if (action === "volume") {
        await mediaPageControl(service, "volume", value ?? null);
      } else if (action === "shuffle" || action === "repeat") {
        // YouTube Music and YouTube own these; the overlay does not expose them.
      } else {
        await mediaPageControl(
          service,
          action === "play" || action === "pause" ? "playpause" : action,
        );
      }
    }
  } catch {
    // Poll below re-syncs from the source.
  }
  window.setTimeout(() => void refreshMedia(), 400);
}

/** A new panel session starts from a clean player/library state. */
export function resetMusicSession(): void {
  spotifyEngineOn = false;
  spotifyNow = null;
  spotifyPage = null;
  yt = { ytmusic: null, youtube: null };
  overlayNow = null;
  overlaySourceChoice = "auto";
  liveBefore = new Set();
  mediaBaseMs = 0;
  mediaBaseAt = 0;
  lastMediaKey = "";
  // The open library tab, mini-view and search are panel UI, not the Connect
  // session: they survive a close/reopen by design. Only the engine resets.
  if (!selectedPlaylist) musicViewMode = "playlists";
}

export function toggleSpotifyMiniView(): void {
  spotifyMiniView = spotifyMiniView === "player" ? "library" : "player";
  updateMusicMiniViewState();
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

export function toggleOverlayMedia(): void {
  const m = getOverlayMedia();
  if (m.active) void overlayMediaControl(m.isPlaying ? "pause" : "play");
}

export function skipOverlayMedia(direction: -1 | 1): void {
  const m = getOverlayMedia();
  if (!m.active) return;
  if (direction > 0 && m.source !== "spotify" && m.isAd && m.canSkipAd) {
    void overlayMediaControl("skipad");
    return;
  }
  void overlayMediaControl(direction < 0 ? "previous" : "next");
}

export function cycleOverlayShuffle(): void {
  const m = getOverlayMedia();
  if (m.active && m.canShuffleRepeat) void overlayMediaControl("shuffle", m.shuffle ? 0 : 1);
}

export function cycleOverlayRepeat(): void {
  const m = getOverlayMedia();
  if (!m.active || !m.canShuffleRepeat) return;
  const next = m.repeat === "off" ? 1 : m.repeat === "context" ? 2 : 0;
  void overlayMediaControl("repeat", next);
}

export function seekMediaFromPointer(clientX: number): void {
  const bar = document.getElementById("ov-sp-progress");
  const media = getOverlayMedia();
  if (bar && media.durationMs && media.canSeek) {
    const rect = bar.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    void overlayMediaControl("seek", Math.round(ratio * media.durationMs));
  }
}
