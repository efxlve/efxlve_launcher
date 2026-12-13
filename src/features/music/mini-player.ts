/**
 * Sidebar mini player and the playing equalizer next to the media row.
 *
 * The card follows whichever media source is actually making sound: the
 * Spotify Connect receiver, Spotify's embedded page, YouTube Music, YouTube or
 * an embedded web app (Apple Music, Twitch, Kick). YouTube works signed out, so
 * the card is not gated by a Spotify session.
 *
 * A source that starts playing takes the card and (unless another source is
 * already the fresh winner) pauses the others; the card's transport controls
 * always address the source on screen.
 */

import { invoke } from "@tauri-apps/api/core";
import { appFor, appLabel, isAnyWebAppId, isWebAppId, type AnyWebAppId } from "../../core/apps";
import { customWebAppById, isCustomWebAppId } from "../../core/custom-web-apps";
import { isPipCapableApp } from "../apps/app-actions";
import { isTauri } from "../../core/constants";
import { mediaPageVisible, miniPlayerVisible, webAppPageVisible } from "../../core/page-visibility";
import { icon, type IconName } from "../../core/icons";
import { pushNavHistory } from "../../core/nav";
import { render } from "../../core/render";
import { S } from "../../core/state";
import { esc } from "../../core/utils";
import { toast } from "../../core/toast";
import { t } from "../../i18n";
import { formatSleepBadge, nextSleepTimerMinutes } from "./sleep-timer";
import { setView } from "../store/store-view";
import { closeChangelogModal } from "../changelog/changelog-view";
import { closeNotifPanel } from "../notifications/notifications";
import { setPresenceMedia } from "../presence/presence";
import {
  computeAutoPauseTargets,
  selectActiveCandidate,
  type MiniSource,
} from "./media-arbitration";
import {
  mediaAllSnapshot,
  mediaPageControl,
  mediaPageNow,
  mediaPageSeek,
  mediaPauseAll,
  mediaPauseOthers,
  webAppMediaControl,
  webAppMediaSnapshot,
  youtubePipCurrent,
  youtubePipOpenUrl,
  youtubePipReturn,
  youtubePipState,
  type MediaPageAction,
  type MediaPageNow,
  type MediaService,
  type PipService,
  type PipState,
  type WebAppMediaNow,
} from "./media-client";
import { rememberStreamRecent } from "../overlay/overlay-music-webapps";
import { paintPinnedAppDots } from "../apps/pinned-strip";
import {
  formatTime,
  spotifyPageNow,
  spotifyPageSeek,
  spotifyPlaybackControl,
  spotifyPlaybackNow,
  spotifyPlaybackStart,
  spotifyPlaybackStatus,
  type NowPlaying,
  type SpotifyPageNow,
} from "./spotify-client";

/** What the sidebar card shows, normalized across every engine. */
interface MediaCard {
  source: MiniSource;
  /** Spotify only: which engine the card came from. */
  engine?: "page" | "receiver";
  title: string;
  artist: string;
  album: string;
  art: string;
  live: boolean;
  positionMs: number;
  durationMs: number;
  isAd: boolean;
  canSkipAd: boolean;
  isLive: boolean;
  seekable: boolean;
  url: string;
}

let card: MediaCard | null = null;
let pipState: PipState | null = null;
let unreadCounts: Record<string, number> = {};
let sleepEndsAt = 0;
let sleepStepMins = 0;
let sleepTicker: number | null = null;
/** Interpolation reference for the card's progress bar. */
let baseMs = 0;
let baseAt = 0;
/** Keep an in-flight seek from being overwritten by the next poll. */
let seekHoldUntil = 0;

/** Raw source state from the last poll. */
let spotifyRunning = false;
let spotifyReceiver: NowPlaying | null = null;
let spotifyPage: SpotifyPageNow | null = null;
let yt: Record<MediaService, MediaPageNow | null> = { ytmusic: null, youtube: null };
let web: Record<string, WebAppMediaNow | null> = {
  applemusic: null,
  twitch: null,
  kick: null,
};

/** Per-source audio state from the previous poll (a press is a transition). */
let liveBefore: Partial<Record<MiniSource, boolean>> = {
  spotify: false,
  ytmusic: false,
  youtube: false,
  applemusic: false,
  twitch: false,
  kick: false,
};
let autoPauseAt = 0;

/* ---------- Building cards ---------- */

function ytCard(service: MediaService): MediaCard | null {
  const now = yt[service];
  if (!now || !mediaPageVisible(service) || (!now.title && !now.audio)) return null;
  return {
    source: service,
    title: now.title || t("mini.nothing"),
    artist: now.artist || (now.isLive ? t("music.live") : ""),
    album: now.album,
    art: now.art,
    live: Boolean(now.audio || now.playing),
    positionMs: now.positionMs,
    durationMs: now.durationMs,
    isAd: now.isAd,
    canSkipAd: now.canSkipAd,
    isLive: now.isLive,
    seekable: !now.isLive && now.durationMs > 0,
    url: now.url,
  };
}

/** A web app card; the site itself publishes title and transport state. */
function webCard(app: AnyWebAppId): MediaCard | null {
  const now = web[app];
  if (!now) return null;
  if (isWebAppId(app)) {
    if (!webAppPageVisible(app)) return null;
  } else if (!customWebAppById(app)) {
    return null;
  }
  if (!now.title && !now.audio) return null;
  return {
    source: app,
    title: now.title || sourceLabel(app),
    artist: now.artist || (now.isLive ? t("music.live") : ""),
    album: now.album,
    art: now.art,
    live: Boolean(now.audio || now.playing),
    positionMs: now.positionMs,
    durationMs: now.durationMs,
    isAd: false,
    canSkipAd: false,
    isLive: now.isLive,
    seekable: !now.isLive && now.durationMs > 0,
    url: now.url,
  };
}

function spotifyPageLive(): boolean {
  return Boolean(spotifyPage?.audio || spotifyPage?.playing);
}

function spotifyPageCard(): MediaCard | null {
  if (!mediaPageVisible("spotify") || !spotifyPage || (!spotifyPage.title && !spotifyPage.audio)) {
    return null;
  }
  return {
    source: "spotify",
    engine: "page",
    title: spotifyPage.title || t("mini.nothing"),
    artist: spotifyPage.artist,
    album: spotifyPage.album,
    art: spotifyPage.art,
    live: spotifyPageLive(),
    positionMs: spotifyPage.positionMs,
    durationMs: spotifyPage.durationMs,
    isAd: false,
    canSkipAd: false,
    isLive: false,
    seekable: spotifyPage.durationMs > 0,
    url: "spotify:",
  };
}

function spotifyReceiverCard(): MediaCard | null {
  if (!mediaPageVisible("spotify") || !spotifyRunning || !spotifyReceiver?.title) return null;
  return {
    source: "spotify",
    engine: "receiver",
    title: spotifyReceiver.title,
    artist: spotifyReceiver.artist,
    album: spotifyReceiver.album,
    art: spotifyReceiver.artUrl,
    live: spotifyReceiver.isPlaying,
    positionMs: spotifyReceiver.progressMs,
    durationMs: spotifyReceiver.durationMs,
    isAd: false,
    canSkipAd: false,
    isLive: false,
    seekable: spotifyReceiver.durationMs > 0,
    url: spotifyReceiver.url,
  };
}

/* ---------- Source selection ---------- */

/**
 * Picks the card. A source that just became audible wins, so starting a video
 * takes over from the track that was playing; otherwise the current card keeps
 * its place while it still plays.
 */
function pickCard(all: MediaCard[]): MediaCard | null {
  const { next, nextLiveBefore } = selectActiveCandidate(all, card?.source ?? null, liveBefore);
  liveBefore = nextLiveBefore;
  return next;
}

/** Pauses every other source that is still audible after a switch. */
async function pauseOtherSources(winner: MiniSource, engine?: "page" | "receiver"): Promise<void> {
  if (Date.now() - autoPauseAt < 4000) return;
  const handled = await mediaPauseOthers(winner, engine ?? null).catch(() => null);
  if (handled !== null) {
    if (handled) {
      autoPauseAt = Date.now();
      window.setTimeout(() => void quickRefresh(), 600);
    }
    return;
  }
  const webLive = (app: string): boolean =>
    Boolean(web[app] && (web[app]!.audio || web[app]!.playing));
  const extraWebLive = Object.keys(web).filter(
    (id): id is AnyWebAppId =>
      isAnyWebAppId(id) &&
      id !== "applemusic" &&
      id !== "twitch" &&
      id !== "kick" &&
      webLive(id),
  );
  const targets = computeAutoPauseTargets(winner, {
    spotifyPageLive: spotifyPageLive(),
    spotifyReceiverLive: Boolean(spotifyReceiver?.isPlaying),
    ytmusicLive: Boolean(yt.ytmusic && (yt.ytmusic.audio || yt.ytmusic.playing)),
    youtubeLive: Boolean(yt.youtube && (yt.youtube.audio || yt.youtube.playing)),
    applemusicLive: webLive("applemusic"),
    twitchLive: webLive("twitch"),
    kickLive: webLive("kick"),
    extraWebLive,
  });
  const tasks: Promise<unknown>[] = [];
  for (const service of targets.pauseServices) {
    tasks.push(mediaPageControl(service, "pause"));
  }
  for (const app of targets.pauseWebApps) {
    tasks.push(webAppMediaControl(app, "pause"));
  }
  if (targets.pauseSpotifyPage) {
    tasks.push(invoke("spotify_page_control", { action: "pause" }));
  }
  if (targets.pauseSpotifyReceiver) {
    tasks.push(spotifyPlaybackControl("pause"));
  }
  if (!tasks.length) return;
  autoPauseAt = Date.now();
  await Promise.allSettled(tasks);
  window.setTimeout(() => void quickRefresh(), 600);
}

/* ---------- Boot & polling ---------- */

/** Wires the sidebar player once; safe to call on every boot. */
export function initMiniPlayer(): void {
  if (!isTauri) return;
  const mini = document.getElementById("sb-mini");
  if (!mini || mini.dataset.ready === "1") return;
  mini.dataset.ready = "1";
  // Stays hidden until a media source reports a track (paint decides).

  const prev = mini.querySelector<HTMLElement>('[data-mini="prev"]');
  const toggle = mini.querySelector<HTMLElement>('[data-mini="toggle"]');
  const next = mini.querySelector<HTMLElement>('[data-mini="next"]');
  const pip = mini.querySelector<HTMLElement>('[data-mini="pip"]');
  const sleep = mini.querySelector<HTMLElement>('[data-mini="sleep"]');
  // The tooltips and labels live as `data-i18n-*` attributes on the static
  // markup, so a language change refreshes them; nothing here sets them once.
  if (prev) prev.innerHTML = icon("skip-back", 16);
  if (toggle) toggle.innerHTML = icon("play", 16);
  if (next) next.innerHTML = icon("skip-forward", 16);
  if (pip) pip.innerHTML = icon("monitor", 13);
  if (sleep) sleep.innerHTML = icon("timer", 13);

  document.addEventListener("click", (event) => {
    const action = (event.target as HTMLElement).closest<HTMLElement>("[data-mini]")?.dataset.mini;
    if (!action) return;
    if (action === "toggle") {
      if (card) void control(card.live ? "pause" : "play");
      else openCurrent();
    } else if (action === "prev") {
      if (card) void control("previous");
    } else if (action === "next") {
      if (card?.isAd && card.canSkipAd) void skipAd();
      else if (card) void control("next");
    } else if (action === "pip") {
      void toggleCardPip();
    } else if (action === "sleep") {
      cycleSleepTimer();
    } else if (action === "open") {
      openCurrent();
    }
  });

  // Scrub the timeline: click or drag, then one seek on release.
  const progress = mini.querySelector<HTMLElement>(".sb-mini-progress");
  progress?.addEventListener("pointerdown", (event) => {
    const shown = card;
    if (!shown || !shown.seekable || shown.durationMs <= 0) return;
    const rect = progress.getBoundingClientRect();
    // The collapsed rail hides the bar; nothing to scrub then.
    if (rect.width < 8) return;
    event.preventDefault();
    const seek = (clientX: number): number => {
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      baseMs = ratio * shown.durationMs;
      baseAt = Date.now();
      paintProgress();
      return ratio;
    };
    seek(event.clientX);
    const move = (ev: PointerEvent) => seek(ev.clientX);
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const ratio = seek(ev.clientX);
      seekHoldUntil = Date.now() + 1200;
      void seekCard(shown, ratio).catch(() => undefined);
      window.setTimeout(() => void quickRefresh(), 700);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });

  window.setInterval(() => {
    if (document.hidden) return;
    // The live/idle timers already cover a page that exists; this slow pass
    // only needs to notice a source that starts while nothing is open.
    if (fastTimer || idleTimer) return;
    void refresh();
  }, 8000);
  void refresh();
  // Catch up at once when the launcher comes back instead of waiting for the
  // next slow tick.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refresh();
  });
}

/* The fast loop only runs while a source is making sound. */
let fastTimer = 0;
let idleTimer = 0;

function setPolling(live: boolean): void {
  if (live && !fastTimer) {
    window.clearInterval(idleTimer);
    idleTimer = 0;
    fastTimer = window.setInterval(() => {
      if (document.hidden) return;
      void quickRefresh();
      paintProgress();
    }, 1000);
    return;
  }
  if (!live && fastTimer) {
    window.clearInterval(fastTimer);
    fastTimer = 0;
  }
  const pageExists =
    spotifyRunning ||
    Boolean(spotifyPage) ||
    Boolean(yt.ytmusic) ||
    Boolean(yt.youtube) ||
    Object.values(web).some(Boolean) ||
    Boolean(pipState?.open);
  if (!live && pageExists && !idleTimer) {
    idleTimer = window.setInterval(() => {
      if (!document.hidden) void quickRefresh();
    }, 4000);
  }
  if (!live && !pageExists && idleTimer) {
    window.clearInterval(idleTimer);
    idleTimer = 0;
  }
}

/** The sidebar card is a shortcut to the source's own app page. */
function openCurrent(): void {
  if (!card || S.view === card.source) return;
  setView(card.source);
  pushNavHistory({ view: card.source });
  render();
}

/** Nothing loaded: make sure the receiver runs, then start its last context. */
async function startAndPlay(): Promise<void> {
  const status = await spotifyPlaybackStatus().catch(() => null);
  if (!status?.running) {
    await spotifyPlaybackStart().catch(() => undefined);
  }
  await spotifyPlaybackControl("play").catch(() => undefined);
  window.setTimeout(() => void quickRefresh(), 900);
}

/* ---------- Presence ---------- */

/** Key of what the card shows; the Discord presence only fires on change. */
let lastShownKey = "";

function shownKey(): string {
  if (!card) return "";
  return `${card.source}|${card.title}|${card.artist}|${card.live}|${card.isLive}`;
}

/** Discord follows whichever source is actually playing; ads are skipped. */
function syncPresence(): void {
  if (!card) {
    if (lastShownKey !== "") {
      lastShownKey = "";
      setPresenceMedia(null);
    }
    return;
  }
  if (card.isAd) return;
  const key = shownKey();
  if (key === lastShownKey) return;
  lastShownKey = key;
  setPresenceMedia({
    source: card.source,
    title: card.title,
    artist: card.artist,
    album: card.album,
    artUrl: card.art,
    isPlaying: card.live,
    positionMs: card.positionMs,
    durationMs: card.durationMs,
    isLive: card.isLive,
    kind:
      card.source === "spotify" ||
      card.source === "ytmusic" ||
      card.source === "applemusic" ||
      card.source === "soundcloud" ||
      card.source === "tidal" ||
      card.source === "deezer"
        ? "listening"
        : "watching",
  });
}

/* ---------- Polling ---------- */

/**
 * Cheap pass: reads every source's published state, picks the card and feeds
 * the sidebar and Discord. Runs once a second only while something plays.
 */
async function quickRefresh(): Promise<void> {
  const batched = await mediaAllSnapshot().catch(() => null);
  let receiver: NowPlaying | null = null;
  let page: SpotifyPageNow | null = null;
  let ytmusic: MediaPageNow | null = null;
  let youtube: MediaPageNow | null = null;
  let webState: { service: AnyWebAppId; now: WebAppMediaNow }[] = [];
  let pip: PipState | null = null;
  if (batched) {
    spotifyRunning = batched.spotifyStatus?.running === true;
    receiver = batched.spotifyNow;
    page = batched.spotifyPage;
    ytmusic = batched.ytmusic;
    youtube = batched.youtube;
    webState = batched.webApps ?? [];
    pip = batched.pip;
    unreadCounts = batched.unread ?? {};
  } else {
    const status = await spotifyPlaybackStatus().catch(() => null);
    spotifyRunning = status?.running === true;
    [receiver, page, ytmusic, youtube, webState, pip] = await Promise.all([
      spotifyRunning ? spotifyPlaybackNow().catch(() => null) : Promise.resolve(null),
      spotifyPageNow().catch(() => null),
      mediaPageNow("ytmusic").catch(() => null),
      mediaPageNow("youtube").catch(() => null),
      webAppMediaSnapshot().catch(() => []),
      youtubePipState().catch(() => null),
    ]);
  }
  spotifyReceiver = receiver;
  spotifyPage = page;
  yt = { ytmusic, youtube };
  pipState = pip;
  web = { applemusic: null, twitch: null, kick: null };
  for (const entry of webState) {
    web[entry.service] = entry.now;
    // Also record streams watched inside the main launcher so the Shift+Tab
    // overlay's "Recent channels" list is populated before entering a game.
    if ((entry.service === "twitch" || entry.service === "kick") && entry.now.url) {
      rememberStreamRecent(entry.service, entry.now.url, entry.now.artist || undefined);
    }
  }

  // A page command from Spotify's own bar runs once; the id dedupes it.
  runPageCommand(page?.command);

  const activeWebIds = Object.keys(web).filter((id): id is AnyWebAppId => isAnyWebAppId(id));
  const all = [
    ytCard("ytmusic"),
    ytCard("youtube"),
    spotifyPageCard(),
    spotifyReceiverCard(),
    ...activeWebIds.map((id) => webCard(id)),
  ].filter((entry): entry is MediaCard => Boolean(entry));
  const liveCount = all.filter((entry) => entry.live).length;
  const next = pickCard(all);
  const changed =
    next?.source !== card?.source || next?.engine !== card?.engine || next?.title !== card?.title;
  card = next;
  if (card && (changed || Date.now() > seekHoldUntil)) {
    baseMs = card.positionMs;
    baseAt = Date.now();
  }

  if (liveCount > 1 || (spotifyPageLive() && spotifyReceiver?.isPlaying)) {
    if (card) void pauseOtherSources(card.source, card.engine);
  }

  paint();
  syncPresence();
}

/** Slow pass: catches a source starting while nothing was audible. */
async function refresh(): Promise<void> {
  await quickRefresh();
}

/* ---------- Transport ---------- */

function pageAction(action: "play" | "pause" | "next" | "previous"): string {
  return action;
}

async function control(action: "play" | "pause" | "next" | "previous"): Promise<void> {
  const shown = card;
  if (!shown) {
    openCurrent();
    return;
  }
  if (shown.source === "spotify") {
    // While the page plays through its own engine, the transport belongs to it.
    if (shown.engine === "page") {
      await invoke("spotify_page_control", { action: pageAction(action) }).catch(() => undefined);
    } else if (spotifyReceiver) {
      if ((action === "play" || action === "pause") && card) {
        card = { ...card, live: action === "play" };
        paint();
      }
      await spotifyPlaybackControl(action).catch(() => undefined);
    } else {
      await startAndPlay();
    }
    window.setTimeout(() => void quickRefresh(), 400);
    return;
  }
  const message: MediaPageAction = action;
  if ((action === "play" || action === "pause") && card) {
    card = { ...card, live: action === "play" };
    paint();
  }
  if (isAnyWebAppId(shown.source)) {
    await webAppMediaControl(shown.source, message).catch(() => undefined);
  } else {
    await mediaPageControl(shown.source as MediaService, message).catch(() => undefined);
  }
  window.setTimeout(() => void quickRefresh(), 400);
}

/** Opens or returns PiP for the active sidebar card (all 5 non-Spotify sources). */
async function toggleCardPip(): Promise<void> {
  const shown = card;
  if (!shown || !isPipCapableApp(shown.source)) return;
  const service = shown.source as PipService;
  if (pipState?.open && pipState.service === service) {
    await youtubePipReturn().catch(() => undefined);
    window.setTimeout(() => void quickRefresh(), 500);
    return;
  }
  await youtubePipCurrent(service)
    .catch(() => (shown.url ? youtubePipOpenUrl(service, shown.url, shown.positionMs) : undefined))
    .catch(() => undefined);
  window.setTimeout(() => void quickRefresh(), 600);
}

/** Presses the page's own "skip ad" while a skippable ad is running. */
async function skipAd(): Promise<void> {
  if (!card || card.source === "spotify" || isAnyWebAppId(card.source)) return;
  await mediaPageControl(card.source as MediaService, "skipad").catch(() => undefined);
  window.setTimeout(() => void quickRefresh(), 500);
}

async function seekCard(shown: MediaCard, ratio: number): Promise<void> {
  if (shown.source === "spotify") {
    if (shown.engine === "page") {
      await spotifyPageSeek(ratio).catch(() => undefined);
    } else {
      await spotifyPlaybackControl("seek", Math.round(ratio * shown.durationMs)).catch(() => undefined);
    }
    return;
  }
  if (isAnyWebAppId(shown.source)) {
    await webAppMediaControl(shown.source, "seek", ratio).catch(() => undefined);
    return;
  }
  await mediaPageSeek(shown.source as MediaService, ratio).catch(() => undefined);
}

/* ---------- Painting ---------- */

function sourceLabel(source: MiniSource): string {
  if (source === "spotify") return t("overlay.tabSpotify");
  if (source === "ytmusic") return t("music.youtubeMusic");
  if (source === "youtube") return t("music.youtube");
  const def = appFor(source);
  return def ? appLabel(def) : source;
}

function sourceIcon(source: MiniSource): IconName {
  if (source === "spotify") return "spotify";
  if (source === "ytmusic") return "youtube-music";
  if (source === "youtube") return "youtube";
  return appFor(source)?.icon ?? "globe";
}

/** A live stream or video platform has no track to skip; music apps do. */
function skippable(source: MiniSource): boolean {
  return (
    source === "spotify" ||
    source === "ytmusic" ||
    source === "youtube" ||
    source === "applemusic" ||
    source === "soundcloud" ||
    source === "tidal" ||
    source === "deezer"
  );
}

function paint(): void {
  const live = Boolean(card?.live);
  const mini = document.getElementById("sb-mini");
  // Hidden until something actually plays. Settings can turn the card off.
  if (mini) mini.hidden = !card || !miniPlayerVisible();
  setPolling(live);

  // Keep pinned sidebar app dots in sync on every screen.
  const playingIds = new Set<string>();
  if (spotifyPageLive() || spotifyReceiver?.isPlaying) playingIds.add("spotify");
  if (yt.ytmusic && (yt.ytmusic.audio || yt.ytmusic.playing)) playingIds.add("ytmusic");
  if (yt.youtube && (yt.youtube.audio || yt.youtube.playing)) playingIds.add("youtube");
  for (const [id, now] of Object.entries(web)) {
    if (now && (now.audio || now.playing)) playingIds.add(id);
  }
  paintPinnedAppDots({
    playing: playingIds,
    pipService: pipState?.open ? String(pipState.service || "") || null : null,
    unread: unreadCounts,
  });

  const title = document.getElementById("sb-mini-title");
  const artist = document.getElementById("sb-mini-artist");
  const art = document.getElementById("sb-mini-art");
  const badge = document.getElementById("sb-mini-source");
  const prev = document.querySelector<HTMLElement>('[data-mini="prev"]');
  const toggle = document.querySelector<HTMLElement>('[data-mini="toggle"]');
  const next = document.querySelector<HTMLElement>('[data-mini="next"]');
  const pip = document.querySelector<HTMLElement>('[data-mini="pip"]');
  if (!title || !artist || !art || !toggle) return;
  const canSkip = card ? skippable(card.source) : true;
  const canPip = Boolean(card && isPipCapableApp(card.source));
  const pipActive = Boolean(canPip && pipState?.open && pipState.service === card?.source);
  if (prev) prev.hidden = !canSkip;
  if (pip) {
    pip.hidden = !canPip;
    pip.classList.toggle("active", pipActive);
    const pipTitle = pipActive ? t("music.pipReturn") : t("music.pip");
    pip.title = pipTitle;
    pip.setAttribute("aria-label", pipTitle);
  }

  if (!card) {
    title.textContent = t("mini.nothing");
    artist.textContent = "";
    art.innerHTML = icon("music", 18);
    if (badge) badge.hidden = true;
    toggle.innerHTML = icon("play", 16);
    if (next) {
      next.hidden = false;
      next.innerHTML = icon("skip-forward", 16);
      next.title = t("music.next");
      next.setAttribute("aria-label", t("music.next"));
      next.classList.remove("sb-mini-skip-ad");
    }
  } else {
    title.textContent = card.title;
    artist.textContent = card.artist;
    art.innerHTML = card.art ? `<img src="${esc(card.art)}" alt="" />` : icon(sourceIcon(card.source), 18);
    if (badge) {
      badge.hidden = false;
      const state = card.isAd ? t("music.ad") : card.isLive ? t("music.live") : "";
      badge.innerHTML = `${icon(sourceIcon(card.source), 10)}<span>${esc(
        state ? `${sourceLabel(card.source)} · ${state}` : sourceLabel(card.source),
      )}</span>`;
    }
    toggle.innerHTML = icon(card.live ? "pause" : "play", 16);
    if (next) {
      // While a skippable ad runs, the next slot belongs to the skip action;
      // YouTube's own player does the same.
      const skipping = card.isAd && card.canSkipAd;
      next.hidden = !canSkip;
      next.innerHTML = icon(skipping ? "x" : "skip-forward", 16);
      next.title = skipping ? t("music.skipAd") : t("music.next");
      next.setAttribute("aria-label", next.title);
      next.classList.toggle("sb-mini-skip-ad", skipping);
    }
  }

  paintProgress();
  paintSleepTimer();
}

function stopSleepTicker(): void {
  if (sleepTicker !== null) {
    window.clearInterval(sleepTicker);
    sleepTicker = null;
  }
}

function paintSleepTimer(): void {
  const btn = document.querySelector<HTMLElement>('[data-mini="sleep"]');
  if (!btn) return;
  const remaining = sleepEndsAt > 0 ? sleepEndsAt - Date.now() : 0;
  if (remaining <= 0) {
    btn.classList.remove("active");
    btn.innerHTML = icon("timer", 13);
    const label = t("mini.sleepTimer");
    btn.title = label;
    btn.setAttribute("aria-label", label);
    return;
  }
  const badge = formatSleepBadge(remaining);
  btn.classList.add("active");
  btn.innerHTML = `${icon("timer", 12)}<span>${esc(badge)}</span>`;
  const title = t("mini.sleepRemaining", { time: badge });
  btn.title = title;
  btn.setAttribute("aria-label", title);
}

function cycleSleepTimer(): void {
  const active = sleepEndsAt > Date.now();
  const baseMins = active
    ? Math.max(sleepStepMins, (sleepEndsAt - Date.now()) / 60_000)
    : 0;
  const nextMins = nextSleepTimerMinutes(baseMins);
  stopSleepTicker();
  if (nextMins <= 0) {
    sleepEndsAt = 0;
    sleepStepMins = 0;
    paintSleepTimer();
    toast(t("mini.sleepOff"));
    return;
  }
  sleepStepMins = nextMins;
  sleepEndsAt = Date.now() + nextMins * 60_000;
  paintSleepTimer();
  toast(t("mini.sleepSet", { mins: nextMins }), "ok");
  sleepTicker = window.setInterval(() => {
    if (sleepEndsAt <= 0) {
      sleepStepMins = 0;
      stopSleepTicker();
      return;
    }
    if (Date.now() >= sleepEndsAt) {
      sleepEndsAt = 0;
      sleepStepMins = 0;
      stopSleepTicker();
      paintSleepTimer();
      void mediaPauseAll()
        .catch(() => false)
        .finally(() => {
          toast(t("mini.sleepTriggered"), "ok");
          window.setTimeout(() => void quickRefresh(), 500);
        });
      return;
    }
    paintSleepTimer();
  }, 1000);
}

/** Elapsed / total under the bar; `--:--` until a duration is known. */
function paintTimes(elapsedMs: number, totalMs: number): void {
  const elapsed = document.getElementById("sb-mini-elapsed");
  const total = document.getElementById("sb-mini-total");
  if (elapsed) elapsed.textContent = formatTime(Math.max(0, elapsedMs));
  if (total) total.textContent = totalMs > 0 ? formatTime(totalMs) : "--:--";
}

function paintProgress(): void {
  const fill = document.getElementById("sb-mini-fill");
  if (!fill) return;
  if (!card) {
    fill.style.width = "0%";
    paintTimes(0, 0);
    return;
  }
  if (card.isLive) {
    let elapsed = baseMs;
    if (card.live) elapsed += Date.now() - baseAt;
    fill.style.width = "0%";
    paintTimes(elapsed, 0);
    const total = document.getElementById("sb-mini-total");
    if (total) total.textContent = t("music.live");
    return;
  }
  const duration = card.durationMs;
  let elapsed = baseMs;
  if (card.live) elapsed += Date.now() - baseAt;
  elapsed = Math.max(0, Math.min(elapsed, duration || elapsed));
  fill.style.width = duration > 0 ? `${Math.min(100, (elapsed / duration) * 100)}%` : "0%";
  paintTimes(elapsed, duration);
}

/** Runs a press from Spotify's page bar once; the id makes repeats idempotent. */
let lastCommandId = 0;

function runPageCommand(command: { name: string; id: number } | null | undefined): void {
  if (!command || !command.id || command.id === lastCommandId) return;
  lastCommandId = command.id;
  if (command.name === "music-back") void invoke("spotify_player_back").catch(() => undefined);
  else if (command.name === "music-reload") void invoke("spotify_player_reload").catch(() => undefined);
  else if (command.name === "notif-close") {
    closeNotifPanel();
    closeChangelogModal();
  }
}
