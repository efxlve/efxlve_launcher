/**
 * Overlay unified Media view: Home media card, full player controls, source
 * switcher, SMTC/MPRIS fallback and PiP launch.
 *
 * The Spotify Connect library lives in `overlay-music-spotify.ts` and the
 * YouTube / YouTube Music library & search pane lives in
 * `overlay-music-youtube.ts`; both are re-exported here so callers keep one
 * entry point without circular imports.
 */

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  isAnyWebAppId,
  isAppPinned,
  isPipCapableApp,
  isWebAppId,
  OVERLAY_MEDIA_WEB_APPS,
  type AnyWebAppId,
} from "../../core/apps";
import { customWebAppById, isCustomWebAppId, loadCustomWebApps } from "../../core/custom-web-apps";
import { icon, type IconName } from "../../core/icons";
import {
  mediaPageVisible,
  visibleMediaSources,
  webAppPageVisible,
  type MediaSource,
} from "../../core/page-visibility";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import {
  mediaAllSnapshot,
  mediaPageControl,
  mediaPageNow,
  mediaPageSeek,
  mediaPauseOthers,
  systemMediaControl,
  systemMediaNow,
  webAppMediaControl,
  webAppMediaSnapshot,
  youtubePipClose,
  youtubePipCurrent,
  youtubePipCycleCorner,
  youtubePipCycleOpacity,
  youtubePipOpen,
  youtubePipOpenUrl,
  youtubePipReturn,
  youtubePipSetAutoFollow,
  youtubePipSetClickThrough,
  youtubePipState,
  type MediaPageNow,
  type MediaService,
  type PipService,
  type PipState,
  type SystemMediaNow,
  type WebAppMediaNow,
  type WebAppMediaState,
} from "../music/media-client";
import {
  formatTime as formatSpotifyTime,
  spotifyPageNow,
  spotifyPageSeek,
  spotifyPlaybackControl,
  spotifyPlaybackNow,
  spotifyPlaybackStart,
  spotifyPlaybackStatus,
  type NowPlaying,
  type SpotifyPageNow,
} from "../music/spotify-client";
import { sourceIcon, sourceLabel, type OverlaySource } from "./overlay-music-helpers";
import {
  clearSpotifySearch,
  configureSpotifyLibrary,
  ensurePlaylists,
  ensureSpotifyLibraryMode,
  libraryHtml,
  libraryTabsHtml,
  paintTrackHighlight,
  playTrack,
  refreshLibrary,
  renderPlaylistList,
  renderTrackList,
  resetSpotifyLibraryOnSession,
  retryButtonHtml,
  selectPlaylist,
  setMusicViewMode,
  setSpotifySearchQuery,
  toggleSpotifySearch,
} from "./overlay-music-spotify";
import {
  clearYtSearch,
  configureYtLibrary,
  goBackYtBrowse,
  isYtSearchFocused,
  isYtSearchOpen,
  loadYtSection,
  openYtBrowse,
  openYtRowPip,
  playYtMedia,
  refreshYtLibrary,
  resetYtLibrary,
  selectYtSection,
  setYtSearchFilter,
  setYtSearchQuery,
  shouldLoadYtSection,
  submitYtSearch,
  syncYtService,
  toggleYtSearch,
  ytLibraryHtml,
} from "./overlay-music-youtube";
import {
  configureWebAppPane,
  ensureWebAppBrowse,
  isWebAppInputFocused,
  launchWebAppTarget,
  playAppleMusicQueueIndex,
  refreshWebAppBrowse,
  rememberStreamRecent,
  removeStreamRecent,
  resetWebAppPaneState,
  safeOverlayArtUrl,
  setWebAppChannelDraft,
  submitWebAppChannel,
  webAppPaneHtml,
} from "./overlay-music-webapps";
import { setText } from "./overlay-view-helpers";

export {
  clearSpotifySearch,
  clearYtSearch,
  ensurePlaylists,
  goBackYtBrowse,
  launchWebAppTarget,
  libraryHtml,
  libraryTabsHtml,
  openYtBrowse,
  openYtRowPip,
  playAppleMusicQueueIndex,
  playTrack,
  playYtMedia,
  refreshLibrary,
  refreshWebAppBrowse,
  refreshYtLibrary,
  removeStreamRecent,
  renderPlaylistList,
  renderTrackList,
  retryButtonHtml,
  selectPlaylist,
  selectYtSection,
  setMusicViewMode,
  setSpotifySearchQuery,
  setWebAppChannelDraft,
  setYtSearchFilter,
  setYtSearchQuery,
  submitWebAppChannel,
  submitYtSearch,
  toggleSpotifySearch,
  toggleYtSearch,
};

interface MusicDeps {
  isWidgetOpen: (tab: "music") => boolean;
  viewEl: (tab: "music") => HTMLElement | null;
  renderHome: () => void;
  syncWidgetSizeClasses: (tab: string, w: number, h: number) => void;
  onMediaUpdate?: () => void;
}

const PLAYBACK_RATES = [1, 1.25, 1.5, 2] as const;

let deps: MusicDeps | null = null;

export function configureMusic(next: MusicDeps): void {
  deps = next;
  configureSpotifyLibrary({
    refreshMedia,
    setMiniPlayerView: () => {
      spotifyMiniView = "player";
      updateMusicMiniViewState();
    },
    isSpotifyPagePlaying: () => Boolean(spotifyPage?.audio || spotifyPage?.playing),
    currentTrackUri: () => spotifyNow?.uri ?? "",
  });
  configureYtLibrary({
    renderMusicTab,
    refreshMedia,
    invalidateMediaKey: () => {
      lastMediaKey = "";
    },
  });
  configureWebAppPane({
    renderMusicTab,
    refreshMedia,
  });
}

function musicOpen(): boolean {
  return deps?.isWidgetOpen("music") ?? false;
}

function musicView(): HTMLElement | null {
  return deps?.viewEl("music") ?? null;
}

/** The launcher's Connect receiver and embedded page states. */
let spotifyEngineOn = false;
let spotifyPaired = false;
let spotifyNow: NowPlaying | null = null;
let spotifyPage: SpotifyPageNow | null = null;
let systemNow: SystemMediaNow | null = null;
let systemFetchedAt = 0;
let yt: Record<MediaService, MediaPageNow | null> = { ytmusic: null, youtube: null };
/** Embedded web apps publish their own state through `web_app_media_snapshot`. */
let web: Record<string, WebAppMediaNow | null> = {};
/** The source the overlay is showing right now. */
let overlayNow: OverlayMediaModel | null = null;
let pipState: PipState | null = null;
/** Auto follows the audible source; a value pins the overlay to one service. */
let overlaySourceChoice: "auto" | OverlaySource = "auto";
/** Interpolation reference for the overlay progress bar. */
let mediaBaseMs = 0;
let mediaBaseAt = 0;
let lastMediaKey = "";
/** Avoids a pause loop while two pollers settle. */
let autoPauseAt = 0;
/** Which source/engine was audible on the previous poll. */
let liveBefore = new Set<string>();
let spotifyMiniView: "player" | "library" = "player";
let sourcePickerOpen = false;

export function toggleOverlaySourcePicker(): void {
  sourcePickerOpen = !sourcePickerOpen;
  if (musicOpen()) renderMusicTab();
}

export function closeOverlaySourcePicker(): void {
  if (!sourcePickerOpen) return;
  sourcePickerOpen = false;
  if (musicOpen()) renderMusicTab();
}
let lastSpotifyStartAttempt = 0;
let lastSpotifyVolume = 80;

/* ---------- Playback model & source arbitration ---------- */

interface OverlayMediaModel {
  active: boolean;
  source: OverlaySource;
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
  muted: boolean;
  deviceName: string;
  url: string;
  isAd: boolean;
  canSkipAd: boolean;
  isLive: boolean;
  rate: number;
  videoId?: string;
}

/** Public HTTPS artwork, or a raster data URL from the OS media session. */
function safeOverlayPlayerArt(raw: string | null | undefined): string {
  if (!raw) return "";
  if (/^data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=\s]+$/i.test(raw)) return raw;
  return safeOverlayArtUrl(raw);
}

/** CSS-safe `url('...')` for the player card hero backdrop. */
export function overlayHeroArtCss(raw: string): string {
  const safe = safeOverlayPlayerArt(raw);
  if (!safe) return "";
  const escaped = safe.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/[\r\n]/g, "");
  return `url('${escaped}')`;
}

function formatRate(rate: number): string {
  const clean = Number.isFinite(rate) && rate > 0 ? rate : 1;
  return `${Number(clean.toFixed(2))}×`;
}

/** True while this service is the one actually making sound. */
function sourcePlaying(source: OverlaySource): boolean {
  if (isAnyWebAppId(source)) return Boolean(web[source]?.audio || web[source]?.playing);
  if (source === "spotify") {
    return Boolean(
      spotifyPage?.audio ||
        spotifyPage?.playing ||
        (spotifyEngineOn && spotifyNow?.isPlaying),
    );
  }
  const now = yt[source];
  return Boolean(now && (now.audio || now.playing));
}

/** The page switch that hides a source, shared by pills and idle cards. */
function sourceAvailable(source: OverlaySource): boolean {
  if (isCustomWebAppId(source)) return Boolean(customWebAppById(source));
  return isWebAppId(source) ? webAppPageVisible(source) : mediaPageVisible(source);
}

/** All enabled media & streaming services, plus active social/custom web apps, in pill order. */
function overlaySources(): OverlaySource[] {
  const apps: OverlaySource[] = OVERLAY_MEDIA_WEB_APPS.filter((app) => webAppPageVisible(app));
  for (const extra of Object.keys(web)) {
    if (isWebAppId(extra) && !apps.includes(extra) && webAppPageVisible(extra) && web[extra]) {
      apps.push(extra);
    }
  }
  // A custom app joins the pill row when it is playing or pinned; listing all
  // 16 possible apps would bury the built-in sources.
  const custom = loadCustomWebApps()
    .filter((item) => Boolean(web[item.id]) || isAppPinned(item.id))
    .map((item) => item.id);
  return [...visibleMediaSources(), ...apps, ...custom];
}

/** "MSEdge!App" / "chrome.exe" / "chromium.instance123" -> a short label. */
function systemAppLabel(app: string): string {
  return (app.split("!").pop() || app)
    .replace(/\.exe$/i, "")
    .replace(/\.instance.*$/i, "");
}

/** The external session wins while it is audible and the launcher is not. */
function externalMedia(m: OverlayMediaModel): SystemMediaNow | null {
  if (!systemNow) return null;
  const chosen = !m.active ? systemNow : !m.isPlaying && systemNow.isPlaying ? systemNow : null;
  if (!chosen) return null;
  const artUrl = safeOverlayPlayerArt(chosen.artUrl);
  return artUrl === chosen.artUrl ? chosen : { ...chosen, artUrl };
}

function idleSource(): OverlaySource {
  if (overlaySourceChoice !== "auto") return overlaySourceChoice;
  return overlaySources()[0] ?? "spotify";
}

function idleOverlayModel(source: OverlaySource): OverlayMediaModel {
  return {
    active: false,
    source,
    isSpotify: source === "spotify",
    sourceLabel:
      overlaySourceChoice !== "auto" || overlaySources().length === 1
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
    muted: false,
    deviceName: "",
    url: source === "spotify" ? "spotify:" : "",
    isAd: false,
    canSkipAd: false,
    isLive: false,
    rate: 1,
  };
}

export function getOverlayMedia(): OverlayMediaModel {
  if (overlayNow?.active) return overlayNow;
  return idleOverlayModel(idleSource());
}

/** 0–1 playback position, or -1 when the length is unknown (live, buffering). */
function progressRatio(positionMs: number, durationMs: number): number {
  if (!Number.isFinite(positionMs) || !Number.isFinite(durationMs) || durationMs <= 0) return -1;
  return Math.min(1, Math.max(0, positionMs / durationMs));
}

/** Compact summary for the topbar live mini-media pill (launcher + SMTC). */
export function getTopbarMediaSummary(): {
  active: boolean;
  playing: boolean;
  title: string;
  artist: string;
  art: string;
  progress: number;
  canNext: boolean;
  isSystem: boolean;
} {
  const m = getOverlayMedia();
  const external = externalMedia(m);
  if (external) {
    return {
      active: true,
      playing: external.isPlaying,
      title: external.title || systemAppLabel(external.app),
      artist: external.artist,
      art: external.artUrl,
      progress: progressRatio(external.positionMs, external.durationMs),
      canNext: external.canNext,
      isSystem: true,
    };
  }
  if (m.active) {
    return {
      active: true,
      playing: m.isPlaying,
      title: m.title || m.sourceLabel,
      artist: m.artist,
      art: m.artUrl,
      progress: progressRatio(m.positionMs, m.durationMs),
      canNext: canSkipTracks(m.source) || Boolean(m.isAd && m.canSkipAd),
      isSystem: false,
    };
  }
  return {
    active: false,
    playing: false,
    title: "",
    artist: "",
    art: "",
    progress: -1,
    canNext: false,
    isSystem: false,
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
    artUrl: safeOverlayPlayerArt(now.art),
    isPlaying: Boolean(now.audio || now.playing),
    positionMs: now.positionMs,
    durationMs: now.durationMs,
    canSeek: !now.isLive && now.durationMs > 0,
    canShuffleRepeat: false,
    shuffle: false,
    repeat: "off",
    volumePercent: now.volumePercent,
    muted: Boolean(now.muted),
    deviceName: "",
    url: now.url,
    videoId: now.videoId,
    isAd: now.isAd,
    canSkipAd: now.canSkipAd,
    isLive: now.isLive,
    rate: Number.isFinite(now.rate) && now.rate > 0 ? now.rate : 1,
  };
}

function webAppModel(app: AnyWebAppId): OverlayMediaModel | null {
  const now = web[app];
  if (!now || (!now.title && !now.audio) || !sourceAvailable(app)) return null;
  return {
    active: true,
    source: app,
    isSpotify: false,
    sourceLabel: sourceLabel(app),
    title: now.title || sourceLabel(app),
    artist: now.artist || (now.isLive ? t("music.live") : ""),
    album: now.album,
    artUrl: safeOverlayPlayerArt(now.art),
    isPlaying: Boolean(now.audio || now.playing),
    positionMs: now.positionMs,
    durationMs: now.durationMs,
    canSeek: !now.isLive && now.durationMs > 0,
    canShuffleRepeat: false,
    shuffle: false,
    repeat: "off",
    volumePercent: now.volumePercent,
    muted: Boolean(now.muted),
    deviceName: "",
    url: now.url,
    isAd: false,
    canSkipAd: false,
    isLive: now.isLive,
    rate: Number.isFinite(now.rate) && now.rate > 0 ? now.rate : 1,
  };
}

/** A live stream or video site has no track to skip; music apps keep next/previous. */
function canSkipTracks(source: OverlaySource): boolean {
  return (
    !isAnyWebAppId(source) ||
    source === "applemusic" ||
    source === "soundcloud" ||
    source === "tidal" ||
    source === "deezer"
  );
}

function isYtSource(source: OverlaySource): source is MediaService {
  return source === "ytmusic" || source === "youtube";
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
    artUrl: safeOverlayPlayerArt(spotifyPage.art),
    isPlaying: Boolean(spotifyPage.audio || spotifyPage.playing),
    positionMs: spotifyPage.positionMs,
    durationMs: spotifyPage.durationMs,
    canSeek: spotifyPage.durationMs > 0,
    canShuffleRepeat: false,
    shuffle: false,
    repeat: "off",
    volumePercent: null,
    muted: false,
    deviceName: "",
    url: "spotify:",
    isAd: false,
    canSkipAd: false,
    isLive: false,
    rate: 1,
  };
}

function spotifyReceiverModel(): OverlayMediaModel | null {
  if (!mediaPageVisible("spotify") || !spotifyEngineOn || !spotifyNow) return null;
  return {
    active: true,
    source: "spotify",
    engine: "receiver",
    isSpotify: true,
    sourceLabel: spotifyNow.deviceName
      ? `Spotify · ${spotifyNow.deviceName}`
      : t("overlay.tabSpotify"),
    title: spotifyNow.title || t("overlay.noMedia"),
    artist: spotifyNow.artist,
    album: spotifyNow.album,
    artUrl: safeOverlayPlayerArt(spotifyNow.artUrl),
    isPlaying: spotifyNow.isPlaying,
    positionMs: spotifyNow.progressMs,
    durationMs: spotifyNow.durationMs,
    canSeek: true,
    canShuffleRepeat: true,
    shuffle: spotifyNow.shuffle,
    repeat: spotifyNow.repeat,
    volumePercent: spotifyNow.volumePercent,
    muted: spotifyNow.volumePercent === 0,
    deviceName: spotifyNow.deviceName,
    url: spotifyNow.url,
    isAd: false,
    canSkipAd: false,
    isLive: false,
    rate: 1,
  };
}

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
  // A pinned source with nothing loaded yet still owns the panel: the library
  // pane must follow the pill, not whatever happens to be audible elsewhere.
  if (overlaySourceChoice !== "auto" && next?.source !== overlaySourceChoice) {
    next = idleOverlayModel(overlaySourceChoice);
  }
  liveBefore = liveKeys;
  return next;
}

/** Pins the overlay player to one service, or returns it to Auto. */
export function setOverlaySourceChoice(choice: "auto" | OverlaySource): void {
  if (choice !== "auto" && !sourceAvailable(choice)) return;
  overlaySourceChoice = choice;
  sourcePickerOpen = false;
  if (choice !== "auto" && overlayNow && overlayNow.source !== choice) {
    overlayNow = null;
  }
  lastMediaKey = "";
  if (musicOpen()) renderMusicTab();
  else deps?.renderHome();
  void refreshMedia();
}

/** Pauses every audible launcher source except the one the overlay shows. */
async function pauseOtherOverlaySources(winner: OverlayMediaModel): Promise<void> {
  if (Date.now() - autoPauseAt < 4000) return;
  const handled = await mediaPauseOthers(winner.source, winner.engine ?? null).catch(() => null);
  if (handled !== null) {
    if (handled) {
      autoPauseAt = Date.now();
      window.setTimeout(() => void refreshMedia(), 600);
    }
    return;
  }
  const tasks: Promise<unknown>[] = [];
  const pageLive = Boolean(spotifyPage?.audio || spotifyPage?.playing);
  const receiverLive = Boolean(spotifyEngineOn && spotifyNow?.isPlaying);
  if (winner.source === "spotify") {
    if (pageLive && winner.engine !== "page") {
      tasks.push(invoke("spotify_page_control", { action: "pause" }));
    }
    if (receiverLive && winner.engine !== "receiver") {
      tasks.push(spotifyPlaybackControl("pause"));
    }
  } else {
    if (pageLive) tasks.push(invoke("spotify_page_control", { action: "pause" }));
    if (receiverLive) tasks.push(spotifyPlaybackControl("pause"));
  }
  for (const service of ["ytmusic", "youtube"] as MediaService[]) {
    if (winner.source === service) continue;
    const now = yt[service];
    if (now && (now.audio || now.playing)) tasks.push(mediaPageControl(service, "pause"));
  }
  const winnerApp = isAnyWebAppId(winner.source) ? winner.source : null;
  for (const app of Object.keys(web)) {
    if (!isAnyWebAppId(app) || app === winnerApp) continue;
    if (web[app] && (web[app]!.audio || web[app]!.playing)) {
      tasks.push(webAppMediaControl(app, "pause"));
    }
  }
  if (!tasks.length) return;
  autoPauseAt = Date.now();
  await Promise.allSettled(tasks);
  window.setTimeout(() => void refreshMedia(), 600);
}

export function spotifyLogoSvg(size = 48): string {
  return `<svg class="ov-sp-logo-svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor"><path d="M12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10S17.523 2 12 2zm4.586 14.424c-.18.295-.563.387-.857.208-2.35-1.435-5.308-1.76-8.793-.963-.335.077-.67-.133-.746-.468-.077-.334.132-.67.467-.746 3.808-.87 7.076-.505 9.72 1.11.295.18.388.563.209.858zm1.224-2.72c-.226.368-.71.482-1.077.256-2.69-1.653-6.79-2.132-9.97-1.167-.412.124-.852-.11-.977-.522-.124-.412.11-.852.522-.977 3.633-1.102 8.147-.568 11.246 1.332.367.227.48.71.256 1.078zm.105-2.835C14.692 8.92 9.375 8.745 6.297 9.68c-.495.15-1.02-.132-1.17-.626-.15-.494.133-1.02.627-1.17 3.535-1.073 9.404-.866 13.14 1.352.444.264.59.84.327 1.284-.264.444-.84.59-1.284.327z"/></svg>`;
}

/** Ensures the Spotify playback engine is running in the background silently. */
export function ensureSpotifyEngine(force = false): void {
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

/** The audible source in the overlay, or the idle / external SMTC state. */
export async function refreshMedia(): Promise<void> {
  if (overlaySourceChoice !== "auto" && !sourceAvailable(overlaySourceChoice)) {
    overlaySourceChoice = "auto";
  }
  const batched = await mediaAllSnapshot().catch(() => null);
  let receiver: NowPlaying | null = null;
  let page: SpotifyPageNow | null = null;
  let ytmusic: MediaPageNow | null = null;
  let youtube: MediaPageNow | null = null;
  let webState: WebAppMediaState[] = [];
  let pip: PipState | null = null;

  if (batched) {
    spotifyEngineOn = batched.spotifyStatus?.running === true;
    spotifyPaired = batched.spotifyStatus?.paired === true;
    if (!spotifyEngineOn && spotifyPaired && musicOpen() && mediaPageVisible("spotify")) {
      ensureSpotifyEngine();
    }
    receiver = batched.spotifyNow;
    page = batched.spotifyPage;
    ytmusic = batched.ytmusic;
    youtube = batched.youtube;
    webState = batched.webApps ?? [];
    pip = batched.pip;
  } else {
    const status = await spotifyPlaybackStatus().catch(() => null);
    spotifyEngineOn = status?.running === true;
    spotifyPaired = status?.paired === true;
    if (!spotifyEngineOn && spotifyPaired && musicOpen() && mediaPageVisible("spotify")) {
      ensureSpotifyEngine();
    }
    [receiver, page, ytmusic, youtube, webState, pip] = await Promise.all([
      spotifyEngineOn ? spotifyPlaybackNow().catch(() => null) : Promise.resolve(null),
      spotifyPageNow().catch(() => null),
      mediaPageNow("ytmusic").catch(() => null),
      mediaPageNow("youtube").catch(() => null),
      webAppMediaSnapshot().catch(() => []),
      youtubePipState().catch(() => null),
    ]);
  }
  spotifyNow = receiver;
  spotifyPage = page;
  yt = { ytmusic, youtube };
  pipState = pip;
  web = {};
  for (const entry of webState) {
    if (isAnyWebAppId(entry.service)) {
      web[entry.service] = entry.now;
      if ((entry.service === "twitch" || entry.service === "kick") && entry.now.url) {
        rememberStreamRecent(entry.service, entry.now.url, entry.now.artist || undefined);
      }
    }
  }

  const activeWebIds = Object.keys(web).filter((id): id is AnyWebAppId => isAnyWebAppId(id));
  const all = [
    ytModel("ytmusic"),
    ytModel("youtube"),
    spotifyPageModel(),
    spotifyReceiverModel(),
    ...activeWebIds.map((id) => webAppModel(id)),
  ].filter((entry): entry is OverlayMediaModel => Boolean(entry));
  const next = pickOverlayMedia(all);
  const liveCount = all.filter((entry) => entry.isPlaying).length;
  if (next?.isPlaying && liveCount > 1) {
    void pauseOtherOverlaySources(next);
  }

  // Only poll Windows SMTC / Linux playerctl when no launcher source is
  // actively playing — launcher playback always owns the card while playing.
  if (liveCount === 0) {
    systemNow = await systemMediaNow().catch(() => null);
    systemFetchedAt = Date.now();
  } else {
    systemNow = null;
    systemFetchedAt = 0;
  }

  const external = externalMedia(next ?? idleOverlayModel(idleSource()));
  const externalKey = external ? `${external.app}|${external.title}` : "nosys";
  const pipKey = pipState?.open
    ? `pip:${pipState.service}:${pipState.clickThrough}:${pipState.opacityPercent}:${pipState.autoFollow !== false}`
    : "nopip";
  const key = next
    ? `${next.source}|${next.engine ?? ""}|${next.active}|${pipKey}|${externalKey}`
    : `idle|${pipKey}|${externalKey}`;

  overlayNow = next;
  if (next) {
    mediaBaseMs = next.positionMs;
    mediaBaseAt = Date.now();
  }

  // Keep search and channel inputs intact while the user is typing: wiping
  // innerHTML on track/state changes steals input focus.
  const preserveSearch =
    musicOpen() && (isYtSearchOpen() || isYtSearchFocused() || isWebAppInputFocused());
  if (key !== lastMediaKey && !preserveSearch) {
    lastMediaKey = key;
    if (musicOpen()) renderMusicTab();
    else deps?.renderHome();
    deps?.onMediaUpdate?.();
    return;
  }
  patchSourcePills();
  patchMediaSurfaces();
  deps?.onMediaUpdate?.();
}

function patchSourcePills(): void {
  document.querySelectorAll<HTMLElement>('.ov-sp-source-bar [data-ov="ov-source"]').forEach((btn) => {
    const value = btn.dataset.source as "auto" | OverlaySource | undefined;
    if (!value || value === "auto") return;
    btn.classList.toggle("playing", sourcePlaying(value));
  });
}

/* ---------- Home media card ---------- */

/** Home media card header: the active launcher source, external app, or Player. */
export function mediaCardTitleHtml(): string {
  const m = getOverlayMedia();
  const external = externalMedia(m);
  if (external) {
    return `${icon("monitor", 14)} <span class="title-text">${esc(systemAppLabel(external.app))}</span>`;
  }
  if (!m.active) {
    return `${icon("music", 14)} <span class="title-text">${esc(t("nav.media"))}</span>`;
  }
  return `${icon(sourceIcon(m.source), 14)} <span class="title-text">${esc(m.sourceLabel)}</span>`;
}

/** Home dashboard media card content (launcher source, external SMTC, or idle). */
export function mediaCardInnerHtml(): string {
  const m = getOverlayMedia();
  const external = externalMedia(m);
  if (external) {
    const app = systemAppLabel(external.app);
    return `
      <div class="ov-media-top">
        ${external.artUrl
          ? `<img class="ov-media-art" id="ov-media-art" src="${esc(external.artUrl)}" alt="" />`
          : `<div class="ov-media-icon" id="ov-media-art">${icon("monitor", 20)}</div>`}
        <div class="ov-media-details">
          <div class="ov-media-title" id="ov-media-title">${esc(external.title)}</div>
          <div class="ov-media-artist" id="ov-media-artist">${esc(external.artist)}</div>
          <div class="ov-media-source" id="ov-media-source">${esc(app)}</div>
        </div>
      </div>
      <div class="ov-media-btns">
        <button class="icon-btn" data-ov="sys-prev" title="${esc(t("music.previous"))}"${external.canPrevious ? "" : " disabled"}>${icon("skip-back", 18)}</button>
        <button class="btn" data-ov="sys-toggle" style="width:48px;justify-content:center" id="ov-media-toggle" title="${esc(t("music.playPause"))}">${icon(external.isPlaying ? "pause" : "play", 18)}</button>
        <button class="icon-btn" data-ov="sys-next" title="${esc(t("music.next"))}"${external.canNext ? "" : " disabled"}>${icon("skip-forward", 18)}</button>
      </div>`;
  }
  if (m.active) {
    const state = m.isAd ? t("music.ad") : m.isLive ? t("music.live") : "";
    const skipping = m.source !== "spotify" && m.isAd && m.canSkipAd;
    const canSkip = canSkipTracks(m.source);
    const canPip = isPipCapableApp(m.source);
    const pipActive = Boolean(canPip && pipState?.open && pipState.service === m.source);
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
        <button class="icon-btn" data-ov="media-prev" title="${esc(t("music.previous"))}"${canSkip ? "" : " disabled"}>${icon("skip-back", 18)}</button>
        <button class="btn" data-ov="media-toggle" style="width:48px;justify-content:center" id="ov-media-toggle" title="${esc(t("music.playPause"))}">${icon(m.isPlaying ? "pause" : "play", 18)}</button>
        <button class="icon-btn" data-ov="media-next" title="${esc(skipping ? t("music.skipAd") : t("music.next"))}"${canSkip || skipping ? "" : " disabled"}>${icon(skipping ? "x" : "skip-forward", 18)}</button>
        ${canPip ? `<button class="icon-btn${pipActive ? " active" : ""}" data-ov="media-pip" title="${esc(pipActive ? t("music.pipReturn") : t("music.pip"))}">${icon("monitor", 16)}</button>` : ""}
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

/* ---------- Full Music Widget ---------- */

export function updateMusicMiniViewState(): void {
  const widget = document.getElementById("ov-widget-music");
  if (!widget) return;
  widget.dataset.miniView = spotifyMiniView;
  const btn = document.getElementById("ov-sp-mini-toggle-btn");
  if (btn) {
    btn.innerHTML = spotifyMiniView === "player" ? icon("list", 12) : icon("music", 12);
    btn.title = spotifyMiniView === "player" ? t("overlay.library") : t("nav.media");
  }
}

export function renderMusicTab(): void {
  const el = musicView();
  if (!el) return;
  const media = getOverlayMedia();
  const sourceBar = sourceTabsHtml();
  const external = externalMedia(media);
  const idle = !media.active && !external;
  const card = external ? systemPlayerHtml(external) : unifiedPlayerHtml(media);
  const syncWidget = () => {
    const widget = document.getElementById("ov-widget-music");
    if (widget) {
      widget.classList.toggle(
        "ov-yt-searching",
        Boolean(isYtSearchOpen() && isYtSource(media.source)),
      );
      deps?.syncWidgetSizeClasses("music", widget.offsetWidth, widget.offsetHeight);
      updateMusicMiniViewState();
    }
    wireSourceBarScroll();
  };

  // Auto + nothing from the launcher: show one purposeful Quick Launch grid
  // instead of stacking an empty player card above an empty library card.
  if (idle && overlaySourceChoice === "auto") {
    el.innerHTML = `
      ${sourceBar}
      ${quickLaunchMediaHtml()}
      ${pipControlStripHtml()}`;
    syncWidget();
    return;
  }

  // A card owned by another app (Chrome, a game overlay…) has no launcher
  // library under it. Asking the Spotify engine for playlists there only
  // produced a "not running" error under a card the user never asked to browse.
  if (external && !media.active && overlaySourceChoice === "auto") {
    el.innerHTML = `
      ${sourceBar}
      ${card}
      ${quickLaunchMediaHtml(false)}
      ${pipControlStripHtml()}`;
    syncWidget();
    return;
  }

  const spotifyPageNoLibrary =
    media.source === "spotify" && media.engine === "page" && !spotifyPaired;
  if (spotifyPageNoLibrary) {
    el.innerHTML = `
      ${sourceBar}
      ${idle ? pipControlStripHtml() : card}
      ${overlayLibraryHintHtml(media)}`;
    syncWidget();
    return;
  }
  if (isAnyWebAppId(media.source)) {
    // When an embedded web app is idle, render ONLY its dedicated launch/channel
    // surface instead of duplicating "Nothing playing" right above it.
    el.innerHTML = `
      ${sourceBar}
      ${idle ? pipControlStripHtml() : card}
      ${webAppPaneHtml(media.source, media.url)}`;
    syncWidget();
    void ensureWebAppBrowse(media.source);
    return;
  }
  if (isYtSource(media.source)) {
    syncYtService(media.source);
    el.innerHTML = `
      ${sourceBar}
      ${card}
      ${ytLibraryHtml()}`;
    syncWidget();
    if (shouldLoadYtSection()) void loadYtSection();
    return;
  }

  ensureSpotifyLibraryMode();
  el.innerHTML = `
    ${sourceBar}
    ${card}
    ${libraryHtml()}`;
  renderPlaylistList();
  renderTrackList();
  void ensurePlaylists();
  syncWidget();
}

function sourceGroupOf(source: OverlaySource): "music" | "media" | "streaming" | "custom" {
  if (
    source === "spotify" ||
    source === "ytmusic" ||
    source === "applemusic" ||
    source === "soundcloud" ||
    source === "tidal" ||
    source === "deezer"
  ) {
    return "music";
  }
  if (source === "twitch" || source === "kick") return "streaming";
  if (isCustomWebAppId(source)) return "custom";
  return "media";
}

function quickLaunchMediaHtml(showHead = true): string {
  const sources = overlaySources();
  const tiles = sources
    .map((src) => {
      const label = sourceLabel(src);
      const ic = sourceIcon(src);
      return `<button type="button" class="ov-media-quick-tile" data-ov="ov-source" data-source="${esc(src)}" title="${esc(label)}">
        <span class="ov-media-quick-ic">${icon(ic, 18)}</span>
        <span class="ov-media-quick-name">${esc(label)}</span>
      </button>`;
    })
    .join("");
  return `<div class="ov-media-quick-wrap">
    ${showHead
      ? `<div class="ov-media-quick-head">
      <div class="ov-media-quick-title">${esc(t("overlay.noMedia"))}</div>
      <div class="ov-media-quick-sub">${esc(t("overlay.quickMediaHint"))}</div>
    </div>`
      : ""}
    <div class="ov-media-quick-grid">${tiles}</div>
  </div>`;
}

function overlayLibraryHintHtml(media: OverlayMediaModel): string {
  return `<div class="ov-sp-library">
    <div class="ov-empty-block">
      <div class="ov-empty-icon">${icon(sourceIcon(media.source), 28)}</div>
      <div class="ov-empty-title">${esc(media.sourceLabel)}</div>
      <div class="ov-empty-desc">${esc(t("overlay.ytLibraryHint"))}</div>
      <button class="btn primary small" data-ov="sp-open" style="margin-top:10px">
        ${icon("external", 13)} <span>${esc(t("overlay.openPlayer"))}</span>
      </button>
    </div>
  </div>`;
}

function pipControlStripHtml(): string {
  if (!pipState?.open) return "";
  const ct = Boolean(pipState.clickThrough);
  const canCt = pipState.canClickThrough !== false;
  const follow = pipState.autoFollow !== false;
  const op = pipState.opacityPercent || 100;
  return `<div class="ov-pip-strip" id="ov-pip-strip">
    <span class="ov-pip-strip-label">${icon("monitor", 12)} <span>${esc(t("music.pip"))}</span></span>
    <div class="ov-pip-strip-actions">
      <button type="button" class="btn ghost small${op < 100 ? " active" : ""}" data-ov="pip-opacity" title="${esc(t("overlay.pipOpacity"))}">${op}%</button>
      ${canCt ? `<button type="button" class="btn ghost small${ct ? " active" : ""}" data-ov="pip-click-through" title="${esc(t("overlay.browserPipClickThrough"))}">${icon(ct ? "lock" : "unlock", 12)}</button>` : ""}
      <button type="button" class="btn ghost small${follow ? " active" : ""}" data-ov="pip-auto-follow" title="${esc(t("overlay.pipAutoFollow"))}">${icon("link", 12)}</button>
      <button type="button" class="btn ghost small" data-ov="pip-close" title="${esc(t("overlay.browserPipExit"))}">${icon("x", 12)}</button>
    </div>
  </div>`;
}

function sourceTabsHtml(): string {
  const sources = overlaySources();
  if (sources.length < 2) return "";
  const active = overlaySourceChoice;

  // Keep the top strip concise and scannable: always show Auto, every playing
  // source, the selected source, and fill remaining quick slots from pinned/top
  // sources. Every enabled source is one click away in the grouped picker.
  const quick: OverlaySource[] = [];
  const addQuick = (s: OverlaySource) => {
    if (!quick.includes(s) && sources.includes(s)) quick.push(s);
  };
  for (const s of sources) {
    if (sourcePlaying(s)) addQuick(s);
  }
  if (active !== "auto") addQuick(active);
  for (const s of sources) {
    if (quick.length >= 4) break;
    if (isAppPinned(s as never)) addQuick(s);
  }
  for (const s of sources) {
    if (quick.length >= 4) break;
    addQuick(s);
  }

  const pill = (
    value: "auto" | OverlaySource,
    label: string,
    iconName: IconName,
  ) => {
    const playing = value !== "auto" && sourcePlaying(value);
    return `<button class="ov-sp-tab-btn${active === value ? " active" : ""}${playing ? " playing" : ""}" data-ov="ov-source" data-source="${esc(value)}" type="button">${icon(iconName, 12)} <span>${esc(label)}</span></button>`;
  };

  const showPickerBtn = sources.length > quick.length;
  let pickerHtml = "";
  if (sourcePickerOpen && showPickerBtn) {
    const groups: { key: "music" | "media" | "streaming" | "custom"; label: string }[] = [
      { key: "music", label: t("apps.groupMusic") },
      { key: "media", label: t("apps.groupMedia") },
      { key: "streaming", label: t("apps.groupStreaming") },
      { key: "custom", label: t("apps.groupCustom") },
    ];
    const sections = groups
      .map((g) => {
        const items = sources.filter((s) => sourceGroupOf(s) === g.key);
        if (!items.length) return "";
        return `<div class="ov-source-picker-group">
          <div class="ov-source-picker-label">${esc(g.label)}</div>
          <div class="ov-source-picker-grid">
            ${items
              .map((s) => {
                const playing = sourcePlaying(s);
                return `<button type="button" class="ov-source-picker-item${active === s ? " active" : ""}${playing ? " playing" : ""}" data-ov="ov-source" data-source="${esc(s)}">
                  ${icon(sourceIcon(s), 13)}
                  <span>${esc(sourceLabel(s))}</span>
                </button>`;
              })
              .join("")}
          </div>
        </div>`;
      })
      .join("");
    pickerHtml = `<div class="ov-source-picker" id="ov-source-picker">${sections}</div>`;
  }

  return `
    <div class="ov-sp-source-wrap">
      <div class="ov-sp-tabs-bar ov-sp-source-bar">
        <div class="ov-sp-tabs" id="ov-source-tabs">
          ${pill("auto", t("overlay.sourceAuto"), "refresh")}
          ${quick.map((source) => pill(source, sourceLabel(source), sourceIcon(source))).join("")}
        </div>
        ${showPickerBtn ? `<button type="button" class="ov-sp-picker-btn${sourcePickerOpen ? " active" : ""}" data-ov="ov-source-picker-toggle" title="${esc(t("overlay.allSources"))}" aria-expanded="${sourcePickerOpen ? "true" : "false"}">${icon("chevron-down", 12)} <span>+${sources.length - quick.length}</span></button>` : ""}
      </div>
      ${pickerHtml}
    </div>`;
}

function updateSourceScrollArrows(tabs: HTMLElement): void {
  const bar = tabs.closest(".ov-sp-source-bar");
  if (!bar) return;
  const leftBtn = bar.querySelector<HTMLButtonElement>('[data-ov="ov-source-scroll-left"]');
  const rightBtn = bar.querySelector<HTMLButtonElement>('[data-ov="ov-source-scroll-right"]');
  const overflow = tabs.scrollWidth - tabs.clientWidth > 6;
  const canLeft = overflow && tabs.scrollLeft > 2;
  const canRight = overflow && tabs.scrollLeft + tabs.clientWidth < tabs.scrollWidth - 2;
  tabs.classList.toggle("can-scroll-left", canLeft);
  tabs.classList.toggle("can-scroll-right", canRight);
  if (leftBtn) {
    leftBtn.hidden = !overflow;
    leftBtn.disabled = !canLeft;
  }
  if (rightBtn) {
    rightBtn.hidden = !overflow;
    rightBtn.disabled = !canRight;
  }
}

function wireSourceBarScroll(): void {
  const tabs = document.getElementById("ov-source-tabs");
  if (!tabs) return;
  if (tabs.dataset.scrollWired !== "1") {
    tabs.dataset.scrollWired = "1";
    tabs.addEventListener("scroll", () => updateSourceScrollArrows(tabs), { passive: true });
    tabs.addEventListener(
      "wheel",
      (event) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && tabs.scrollWidth > tabs.clientWidth) {
          event.preventDefault();
          tabs.scrollLeft += event.deltaY;
        }
      },
      { passive: false },
    );
  }
  requestAnimationFrame(() => updateSourceScrollArrows(tabs));
}

export function scrollOverlaySourceBar(dir: -1 | 1): void {
  const tabs = document.getElementById("ov-source-tabs");
  if (!tabs) return;
  tabs.scrollBy({ left: dir * 140, behavior: "smooth" });
}

function systemPlayerHtml(s: SystemMediaNow): string {
  const app = systemAppLabel(s.app);
  const artUrl = safeOverlayPlayerArt(s.artUrl);
  const art = artUrl
    ? `<img class="ov-sp-art" id="ov-sp-art" src="${esc(artUrl)}" alt="" />`
    : `<div class="ov-sp-art ov-sp-art-system" id="ov-sp-art">${icon("monitor", 30)}</div>`;
  return `
    <div class="ov-card ov-sp-player ov-sp-system">
      <div class="ov-sp-player-main">
        ${art}
        <div class="ov-sp-info">
          <div class="ov-sp-meta-top">
            <div class="ov-sp-title" id="ov-sp-title" title="${esc(s.title)}">${esc(s.title)}</div>
            <div class="ov-media-source" id="ov-sp-source-badge">${esc(app)}</div>
          </div>
          <div class="ov-sp-artist" id="ov-sp-artist" title="${esc(s.artist)}">${esc(s.artist)}</div>
          <div class="ov-sp-album" id="ov-sp-album"${s.album ? "" : ' style="display:none"'}>${esc(s.album)}</div>
        </div>
      </div>

      <div class="ov-sp-timeline">
        <div class="ov-sp-progress" id="ov-sp-progress"${s.canSeek ? ` data-ov="sys-seek" title="${esc(t("music.seek"))}"` : ""}>
          <div class="ov-sp-progress-fill" id="ov-sp-progress-fill"></div>
        </div>
        <div class="ov-sp-times">
          <span id="ov-sp-elapsed">0:00</span>
          <span id="ov-sp-duration">${s.durationMs ? formatSpotifyTime(s.durationMs) : "0:00"}</span>
        </div>
      </div>

      <div class="ov-sp-controls">
        <button class="icon-btn ov-sp-ctrl-btn" data-ov="sys-prev" title="${esc(t("music.previous"))}"${s.canPrevious ? "" : " disabled"}>${icon("skip-back", 16)}</button>
        <button class="btn primary ov-sp-play-btn" data-ov="sys-toggle" id="ov-sp-toggle" title="${esc(t("music.playPause"))}">
          ${icon(s.isPlaying ? "pause" : "play", 18)}
        </button>
        <button class="icon-btn ov-sp-ctrl-btn" data-ov="sys-next" title="${esc(t("music.next"))}"${s.canNext ? "" : " disabled"}>${icon("skip-forward", 16)}</button>
      </div>
    </div>`;
}

export function unifiedPlayerHtml(m: OverlayMediaModel): string {
  if (!m.active) {
    return `
      <div class="ov-card ov-sp-player ov-sp-idle">
        <div class="ov-sp-player-main">
          <div class="ov-sp-art" id="ov-sp-art">
            ${icon(sourceIcon(m.source), 32)}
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
        ${pipControlStripHtml()}
      </div>`;
  }

  const state = m.isAd ? t("music.ad") : m.isLive ? t("music.live") : "";
  const openLabel = m.source === "spotify" ? t("overlay.openSpotify") : t("overlay.openPlayer");
  const skipping = m.source !== "spotify" && m.isAd && m.canSkipAd;
  const canSkip = canSkipTracks(m.source);
  const embedded = isAnyWebAppId(m.source);
  const canPip = isPipCapableApp(m.source);
  const pipActive = Boolean(canPip && pipState?.open && pipState.service === m.source);
  const isSvod =
    !m.isLive &&
    (m.source === "netflix" ||
      m.source === "primevideo" ||
      m.source === "disneyplus" ||
      m.source === "hbomax" ||
      m.source === "crunchyroll" ||
      m.source === "appletv" ||
      m.source === "plex");
  const canRate =
    !m.isLive &&
    (m.source === "youtube" ||
      m.source === "twitch" ||
      m.source === "kick" ||
      isSvod ||
      m.source === "x" ||
      m.source === "reddit" ||
      isCustomWebAppId(m.source));
  const placeholder = m.isSpotify
    ? `<div class="ov-sp-art ov-sp-art-spotify" id="ov-sp-art">${spotifyLogoSvg(32)}</div>`
    : `<div class="ov-sp-art" id="ov-sp-art">${icon(sourceIcon(m.source), 30)}</div>`;
  const artUrl = safeOverlayPlayerArt(m.artUrl);
  const heroArt = overlayHeroArtCss(artUrl);

  return `
    <div class="ov-card ov-sp-player"${heroArt ? ` style="--ov-hero-art:${esc(heroArt)}"` : ""}>
      <div class="ov-sp-player-main">
        ${artUrl
          ? `<img class="ov-sp-art" id="ov-sp-art" src="${esc(artUrl)}" alt="" />`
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
        <div class="ov-sp-progress" id="ov-sp-progress" data-ov="sp-seek" title="${m.canSeek ? esc(t("music.seek")) : ""}">
          <div class="ov-sp-progress-fill" id="ov-sp-progress-fill"></div>
        </div>
        <div class="ov-sp-times">
          <span id="ov-sp-elapsed">0:00</span>
          <span id="ov-sp-duration">${m.isLive ? esc(t("music.live")) : m.durationMs ? formatSpotifyTime(m.durationMs) : "0:00"}</span>
        </div>
      </div>

      <div class="ov-sp-controls">
        ${m.canShuffleRepeat ? `<button class="icon-btn ov-sp-ctrl-btn${m.shuffle ? " active" : ""}" id="ov-sp-shuffle" data-ov="sp-shuffle" title="${esc(t("music.shuffle"))}">${icon("shuffle", 14)}</button>` : ""}
        <button class="icon-btn ov-sp-ctrl-btn" data-ov="media-prev" title="${esc(t("music.previous"))}"${canSkip ? "" : " disabled"}>${icon("skip-back", 16)}</button>
        <button class="btn primary ov-sp-play-btn" data-ov="media-toggle" id="ov-sp-toggle" title="${esc(t("music.playPause"))}">
          ${icon(m.isPlaying ? "pause" : "play", 18)}
        </button>
        <button class="icon-btn ov-sp-ctrl-btn" data-ov="media-next" title="${esc(skipping ? t("music.skipAd") : t("music.next"))}"${canSkip || skipping ? "" : " disabled"}>${icon(skipping ? "x" : "skip-forward", 16)}</button>
        ${m.canShuffleRepeat ? `<button class="icon-btn ov-sp-ctrl-btn${m.repeat !== "off" ? " active" : ""}" id="ov-sp-repeat" data-ov="sp-repeat" title="${esc(t("music.repeat"))}">${icon("repeat", 14)}</button>` : ""}
      </div>

      <div class="ov-sp-extras">
        ${m.volumePercent != null ? `
          <div class="ov-sp-volume" title="${esc(t("mini.volume"))}">
            <button type="button" class="ov-sp-mute-btn" id="ov-sp-mute" data-ov="media-mute" title="${esc(t("mini.volume"))}">${icon(m.muted || m.volumePercent === 0 ? "volume-x" : "volume-2", 13)}</button>
            <input type="range" id="ov-sp-volume" min="0" max="100" value="${m.volumePercent}" />
          </div>` : `<span></span>`}
        <div class="ov-sp-extras-actions">
          ${isSvod ? `<button class="btn ghost small tabular-nums" data-ov="media-seek-back" title="${esc(t("music.seekBack15"))}">-15s</button><button class="btn ghost small tabular-nums" data-ov="media-seek-fwd" title="${esc(t("music.seekFwd15"))}">+15s</button><button class="btn ghost small" data-ov="media-skip-intro" title="${esc(t("music.skipIntro"))}">${esc(t("music.skipIntro"))}</button>` : ""}
          ${canRate ? `<button class="btn ghost small ov-sp-rate-btn" id="ov-sp-rate" data-ov="media-rate" title="${esc(t("music.speed"))}">${esc(formatRate(m.rate))}</button>` : ""}
          ${!embedded && m.source !== "spotify" ? `<button class="icon-btn small ov-sp-extra-icon" data-ov="media-like" title="${esc(t("music.like"))}">${icon("heart", 12)}</button>` : ""}
          ${canPip ? `<button class="btn ghost small${pipActive ? " active" : ""}" data-ov="media-pip" title="${esc(pipActive ? t("music.pipReturn") : t("music.pip"))}">${icon("monitor", 12)} <span>${esc(t("music.pip"))}</span></button>` : ""}
          <button class="btn ghost small ov-sp-open-btn" data-ov="sp-open" title="${esc(openLabel)}">
            ${icon("external", 12)} <span>${esc(openLabel)}</span>
          </button>
        </div>
      </div>
      ${pipControlStripHtml()}
    </div>`;
}

/* ---------- Live patching ---------- */

function patchArt(
  id: string,
  rawArtUrl: string,
  placeholderSvg: string,
  placeholderClass: string,
): void {
  const el = document.getElementById(id);
  if (!el) return;
  const artUrl = safeOverlayPlayerArt(rawArtUrl);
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
  const external = externalMedia(m);
  const state = m.isAd ? t("music.ad") : m.isLive ? t("music.live") : "";
  const skipping = m.source !== "spotify" && m.isAd && m.canSkipAd;
  const canSkip = canSkipTracks(m.source);

  // Keep Skip Ad / Next synced across BOTH the Home card and the Music widget.
  document.querySelectorAll<HTMLButtonElement>('[data-ov="media-prev"]').forEach((button) => {
    button.disabled = !canSkip;
  });
  document.querySelectorAll<HTMLButtonElement>('[data-ov="media-next"]').forEach((button) => {
    const size = button.classList.contains("ov-sp-ctrl-btn") ? 16 : 18;
    button.innerHTML = icon(skipping ? "x" : "skip-forward", size);
    button.title = skipping ? t("music.skipAd") : t("music.next");
    button.setAttribute("aria-label", button.title);
    button.disabled = !canSkip && !skipping;
  });

  if (external) {
    document.querySelectorAll<HTMLButtonElement>('[data-ov="sys-prev"]').forEach((button) => {
      button.disabled = !external.canPrevious;
    });
    document.querySelectorAll<HTMLButtonElement>('[data-ov="sys-next"]').forEach((button) => {
      button.disabled = !external.canNext;
    });
  }

  const homeTitle = document.getElementById("ov-media-title");
  if (homeTitle) {
    if (external) {
      homeTitle.textContent = external.title;
      setText("ov-media-artist", external.artist);
      setText("ov-media-source", systemAppLabel(external.app));
      const cardTitle = document.getElementById("ov-media-card-title");
      if (cardTitle) {
        const kind = `sys:${external.app}`;
        if (cardTitle.dataset.kind !== kind) {
          cardTitle.dataset.kind = kind;
          cardTitle.innerHTML = mediaCardTitleHtml();
        }
      }
      const toggle = document.getElementById("ov-media-toggle");
      if (toggle) toggle.innerHTML = icon(external.isPlaying ? "pause" : "play", 18);
      patchArt("ov-media-art", external.artUrl, icon("monitor", 20), "ov-media-icon");
    } else {
      homeTitle.textContent = m.active ? m.title : t("overlay.noMedia");
      setText("ov-media-artist", m.active ? m.artist : t("overlay.openPlayer"));
      setText(
        "ov-media-source",
        m.active ? (state ? `${m.sourceLabel} · ${state}` : m.sourceLabel) : "",
      );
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
      patchArt(
        "ov-media-art",
        m.artUrl,
        icon(m.active ? sourceIcon(m.source) : "music", 20),
        "ov-media-icon",
      );
    }
  }

  const spTitle = document.getElementById("ov-sp-title");
  if (spTitle) {
    if (external) {
      spTitle.textContent = external.title;
      setText("ov-sp-artist", external.artist);
      const albumEl = document.getElementById("ov-sp-album");
      if (albumEl) {
        albumEl.textContent = external.album;
        albumEl.style.display = external.album ? "" : "none";
      }
      const badge = document.getElementById("ov-sp-source-badge");
      if (badge) badge.textContent = systemAppLabel(external.app);
      const toggle = document.getElementById("ov-sp-toggle");
      if (toggle) toggle.innerHTML = icon(external.isPlaying ? "pause" : "play", 18);
      patchArt("ov-sp-art", external.artUrl, icon("monitor", 26), "ov-sp-art ov-sp-art-system");
      paintMediaProgress();
      return;
    }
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

    const rateBtn = document.getElementById("ov-sp-rate");
    if (rateBtn) rateBtn.textContent = formatRate(m.rate);

    const shuffleBtn = document.getElementById("ov-sp-shuffle");
    if (shuffleBtn) shuffleBtn.classList.toggle("active", Boolean(m.shuffle));

    const repeatBtn = document.getElementById("ov-sp-repeat");
    if (repeatBtn) {
      repeatBtn.classList.toggle("active", m.repeat !== "off");
      repeatBtn.classList.toggle("repeat-track", m.repeat === "track");
    }

    const muteBtn = document.getElementById("ov-sp-mute");
    if (muteBtn) {
      muteBtn.innerHTML = icon(m.muted || m.volumePercent === 0 ? "volume-x" : "volume-2", 13);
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
  const external = externalMedia(m);
  if (external) {
    const duration = external.durationMs || 0;
    let elapsed = external.positionMs;
    if (external.isPlaying) elapsed += Date.now() - systemFetchedAt;
    elapsed = Math.max(0, Math.min(elapsed, duration || elapsed));
    fill.style.width = duration > 0 ? `${Math.min(100, (elapsed / duration) * 100)}%` : "0%";
    setText("ov-sp-elapsed", formatSpotifyTime(elapsed));
    setText("ov-sp-duration", duration ? formatSpotifyTime(duration) : "0:00");
    return;
  }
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

/* ---------- Transport & PiP ---------- */

function pageAction(action: "play" | "pause" | "next" | "previous"): string {
  return action;
}

/** Optimistic transport call from the overlay, routed to the active source. */
export async function overlayMediaControl(
  action:
    | "play"
    | "pause"
    | "next"
    | "previous"
    | "seek"
    | "volume"
    | "shuffle"
    | "repeat"
    | "skipad",
  value?: number | null,
): Promise<void> {
  const m = getOverlayMedia();
  if (!m.active) return;
  if (action === "play" || action === "pause") {
    overlayNow = overlayNow ? { ...overlayNow, isPlaying: action === "play" } : null;
    patchMediaSurfaces();
  }
  if (action === "skipad") {
    if (m.source !== "spotify" && !isAnyWebAppId(m.source)) {
      await mediaPageControl(m.source as MediaService, "skipad").catch(() => undefined);
    }
    window.setTimeout(() => void refreshMedia(), 500);
    return;
  }
  if (isAnyWebAppId(m.source)) {
    if ((action === "next" || action === "previous") && !canSkipTracks(m.source)) return;
    try {
      if (action === "seek") {
        const ratio = m.durationMs > 0 ? (value ?? 0) / m.durationMs : 0;
        await webAppMediaControl(m.source, "seek", ratio);
      } else if (action === "volume") {
        // The page element takes 0–1; the overlay slider is 0–100.
        await webAppMediaControl(m.source, "volume", (value ?? 0) / 100);
      } else if (
        action === "play" ||
        action === "pause" ||
        action === "next" ||
        action === "previous"
      ) {
        await webAppMediaControl(m.source, action);
      }
    } catch {
      // Poll below re-syncs from the page.
    }
    window.setTimeout(() => void refreshMedia(), 400);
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
        await mediaPageControl(service, action);
      }
    }
  } catch {
    // Poll below re-syncs from the source.
  }
  window.setTimeout(() => void refreshMedia(), 400);
}

/** Cycles playback speed (`1× -> 1.25× -> 1.5× -> 2× -> 1×`) on non-live video sources. */
export async function cycleOverlayMediaRate(): Promise<void> {
  const m = getOverlayMedia();
  if (!m.active || m.isLive) return;
  if (
    m.source !== "youtube" &&
    m.source !== "twitch" &&
    m.source !== "kick" &&
    m.source !== "netflix" &&
    m.source !== "primevideo" &&
    m.source !== "disneyplus" &&
    m.source !== "hbomax" &&
    m.source !== "crunchyroll" &&
    m.source !== "appletv" &&
    m.source !== "plex" &&
    m.source !== "x" &&
    m.source !== "reddit" &&
    !isCustomWebAppId(m.source)
  ) return;
  const idx = PLAYBACK_RATES.findIndex((candidate) => Math.abs(candidate - m.rate) < 0.05);
  const next = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length];
  overlayNow = overlayNow ? { ...overlayNow, rate: next } : null;
  patchMediaSurfaces();
  if (isAnyWebAppId(m.source)) {
    await webAppMediaControl(m.source, "rate", next).catch(() => undefined);
  } else {
    await mediaPageControl(m.source, "rate", next).catch(() => undefined);
  }
  window.setTimeout(() => void refreshMedia(), 400);
}

/** Mutes or unmutes the active overlay media source. */
export async function toggleOverlayMediaMute(): Promise<void> {
  const m = getOverlayMedia();
  if (!m.active) return;
  const nextMuted = !m.muted;
  if (m.source === "spotify" && m.engine === "receiver" && m.volumePercent && m.volumePercent > 0) {
    lastSpotifyVolume = m.volumePercent;
  }
  overlayNow = overlayNow ? { ...overlayNow, muted: nextMuted } : null;
  patchMediaSurfaces();
  if (isAnyWebAppId(m.source)) {
    await webAppMediaControl(m.source, "mute").catch(() => undefined);
  } else if (m.source === "spotify") {
    if (m.engine === "receiver") {
      await spotifyPlaybackControl("volume", nextMuted ? 0 : Math.max(10, lastSpotifyVolume)).catch(
        () => undefined,
      );
    }
  } else {
    await mediaPageControl(m.source, "mute").catch(() => undefined);
  }
  window.setTimeout(() => void refreshMedia(), 400);
}

/** Clicks the Like button inside the embedded YouTube / YouTube Music page. */
export async function likeOverlayMedia(): Promise<void> {
  const m = getOverlayMedia();
  if (!m.active || m.source === "spotify" || isAnyWebAppId(m.source)) return;
  await mediaPageControl(m.source as MediaService, "like").catch(() => undefined);
}

/** Jumps backward/forward by `deltaSeconds` on an SVOD embedded video player. */
export async function overlayMediaSeekBy(deltaSeconds: number): Promise<void> {
  const m = getOverlayMedia();
  if (!m.active || m.isLive || !isAnyWebAppId(m.source)) return;
  await webAppMediaControl(m.source, "seekby", deltaSeconds).catch(() => undefined);
  window.setTimeout(() => void refreshMedia(), 400);
}

/** Triggers the Skip Intro / Skip Recap button inside an SVOD video player. */
export async function overlayMediaSkipIntro(): Promise<void> {
  const m = getOverlayMedia();
  if (!m.active || m.isLive || !isAnyWebAppId(m.source)) return;
  await webAppMediaControl(m.source, "skipintro").catch(() => undefined);
  window.setTimeout(() => void refreshMedia(), 600);
}

/** Opens (or returns from) the floating PiP window for PiP-capable video services. */
export async function openMediaPip(): Promise<void> {
  const media = getOverlayMedia();
  if (!media.active || !isPipCapableApp(media.source)) return;
  const service = media.source as PipService;
  if (pipState?.open && pipState.service === service) {
    await youtubePipReturn().catch(() => undefined);
    window.setTimeout(() => void refreshMedia(), 400);
    return;
  }
  if (isAnyWebAppId(service)) {
    if (media.url) {
      await youtubePipOpenUrl(service, media.url, media.positionMs).catch(() => undefined);
    } else {
      await youtubePipCurrent(service).catch(() => undefined);
    }
    window.setTimeout(() => void refreshMedia(), 600);
    return;
  }
  let videoId = media.videoId || "";
  if (!videoId && media.url) {
    try {
      const url = new URL(media.url);
      videoId =
        url.searchParams.get("v") ||
        url.pathname.match(/^\/(?:shorts|live)\/([^/?#]+)/)?.[1] ||
        "";
    } catch {
      /* fall through to youtubePipCurrent */
    }
  }
  if (videoId) {
    await youtubePipOpen(service, videoId, media.positionMs).catch(() => undefined);
  } else {
    await youtubePipCurrent(service).catch(() => undefined);
  }
  window.setTimeout(() => void refreshMedia(), 600);
}

export async function controlOverlayPip(
  action: "corner" | "opacity" | "click-through" | "auto-follow" | "return" | "close",
): Promise<void> {
  if (action === "corner") await youtubePipCycleCorner().catch(() => undefined);
  else if (action === "opacity") await youtubePipCycleOpacity().catch(() => undefined);
  else if (action === "click-through") {
    await youtubePipSetClickThrough(!pipState?.clickThrough).catch(() => undefined);
  } else if (action === "auto-follow") {
    await youtubePipSetAutoFollow(pipState?.autoFollow === false).catch(() => undefined);
  } else if (action === "return") await youtubePipReturn().catch(() => undefined);
  else if (action === "close") await youtubePipClose().catch(() => undefined);
  window.setTimeout(() => void refreshMedia(), 250);
}

/** Brings the launcher forward on the active source's tab. */
export async function openOverlayMediaPage(): Promise<void> {
  const m = getOverlayMedia();
  if (isAnyWebAppId(m.source)) {
    try {
      await invoke("web_app_open_in_launcher", { service: m.source });
    } catch {
      // The launcher stays closed; the overlay player still works.
    }
    return;
  }
  if (m.source !== "spotify") {
    try {
      await invoke("media_open_in_launcher", { service: m.source });
    } catch {
      // The launcher stays closed; the overlay player still works.
    }
    return;
  }
  const url =
    spotifyNow?.url && spotifyNow.url !== "spotify:"
      ? spotifyNow.url
      : "https://open.spotify.com/";
  try {
    const opened = await invoke<boolean>("spotify_open_in_launcher", { url });
    if (opened) return;
  } catch {
    // Fall through to the browser.
  }
  void openUrl(url).catch(() => undefined);
}

/** A new panel session starts from a clean player/library state. */
export function resetMusicSession(): void {
  spotifyEngineOn = false;
  spotifyNow = null;
  spotifyPage = null;
  systemNow = null;
  systemFetchedAt = 0;
  yt = { ytmusic: null, youtube: null };
  web = { applemusic: null, twitch: null, kick: null };
  overlayNow = null;
  pipState = null;
  overlaySourceChoice = "auto";
  sourcePickerOpen = false;
  liveBefore = new Set();
  mediaBaseMs = 0;
  mediaBaseAt = 0;
  lastMediaKey = "";
  resetYtLibrary();
  resetWebAppPaneState();
  resetSpotifyLibraryOnSession();
}

export function toggleSpotifyMiniView(): void {
  spotifyMiniView = spotifyMiniView === "player" ? "library" : "player";
  updateMusicMiniViewState();
}

export function toggleOverlayMedia(): void {
  const m = getOverlayMedia();
  if (m.active) void overlayMediaControl(m.isPlaying ? "pause" : "play");
}

export function skipOverlayMedia(direction: -1 | 1): void {
  const m = getOverlayMedia();
  if (!m.active) return;
  if (!canSkipTracks(m.source)) return;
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

export async function toggleSystemMedia(): Promise<void> {
  await systemMediaControl("toggle").catch(() => undefined);
  window.setTimeout(() => void refreshMedia(), 500);
}

export async function skipSystemMedia(direction: -1 | 1): Promise<void> {
  await systemMediaControl(direction < 0 ? "previous" : "next").catch(() => undefined);
  window.setTimeout(() => void refreshMedia(), 500);
}

export async function seekSystemFromPointer(clientX: number): Promise<void> {
  const bar = document.getElementById("ov-sp-progress");
  if (!bar || !systemNow?.canSeek) return;
  const rect = bar.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  await systemMediaControl("seek", ratio).catch(() => undefined);
  window.setTimeout(() => void refreshMedia(), 500);
}
