/**
 * Overlay YouTube & YouTube Music library, playlist/channel browser, and
 * full-catalog search pane.
 *
 * One-way dependency: configured by `overlay-music.ts` through
 * `configureYtLibrary`; never imports `overlay-music.ts`.
 */

import { isPipCapableApp } from "../../core/apps";
import { icon } from "../../core/icons";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import {
  youtubeLibrary,
  youtubeLibraryItems,
  youtubePipOpen,
  youtubePipOpenUrl,
  youtubePlayMedia,
  youtubeSearch,
  type MediaService,
  type YouTubeMediaItem,
} from "../music/media-client";
import { formatTime as formatSpotifyTime } from "../music/spotify-client";
import { skeletonHtml, sourceIcon } from "./overlay-music-helpers";
import { emptyBlockHtml } from "./overlay-view-helpers";

export interface YtLibraryDeps {
  renderMusicTab: () => void;
  refreshMedia: () => Promise<void>;
  invalidateMediaKey: () => void;
}

let deps: YtLibraryDeps | null = null;

export function configureYtLibrary(next: YtLibraryDeps): void {
  deps = next;
}

let ytService: MediaService | null = null;
let ytSection = "playlists";
let ytItems: YouTubeMediaItem[] | null = null;
let ytState: "idle" | "loading" | "ready" | "error" = "idle";
let ytError = "";
let ytNotice = "";
let ytSignedIn = true;
let ytBrowse: {
  browseId: string;
  title: string;
  kind: string;
  items: YouTubeMediaItem[] | null;
  notice: string;
  signedIn: boolean;
  state: "loading" | "ready" | "error";
  error: string;
} | null = null;
let ytBrowseFromSearch = false;
let ytSearchOpen = false;
let ytSearchQuery = "";
let ytSearchResults: YouTubeMediaItem[] | null = null;
let ytSearchState: "idle" | "loading" | "ready" | "error" = "idle";
let ytSearchError = "";
let ytSearchFilter: "all" | "video" | "list" = "all";
let ytSearchTimer = 0;

export function isYtSearchOpen(): boolean {
  return ytSearchOpen;
}

export function isYtSearchFocused(): boolean {
  return document.activeElement?.id === "ov-yt-search-input";
}

export function shouldLoadYtSection(): boolean {
  return ytState === "idle" && !ytBrowse && !ytSearchOpen;
}

export function syncYtService(service: MediaService): void {
  if (ytService === service) return;
  ytService = service;
  ytSection = "playlists";
  ytItems = null;
  ytState = "idle";
  ytError = "";
  ytNotice = "";
  ytSignedIn = true;
  ytBrowse = null;
  ytBrowseFromSearch = false;
  ytSearchOpen = false;
  ytSearchQuery = "";
  ytSearchResults = null;
  ytSearchState = "idle";
  ytSearchError = "";
  ytSearchFilter = "all";
  if (ytSearchTimer) {
    window.clearTimeout(ytSearchTimer);
    ytSearchTimer = 0;
  }
}

export function resetYtLibrary(): void {
  ytService = null;
  ytSection = "playlists";
  ytItems = null;
  ytState = "idle";
  ytError = "";
  ytNotice = "";
  ytSignedIn = true;
  ytBrowse = null;
  ytBrowseFromSearch = false;
  ytSearchOpen = false;
  ytSearchQuery = "";
  ytSearchResults = null;
  ytSearchState = "idle";
  ytSearchError = "";
  ytSearchFilter = "all";
  if (ytSearchTimer) {
    window.clearTimeout(ytSearchTimer);
    ytSearchTimer = 0;
  }
}

function ytSections(service: MediaService): [string, string][] {
  if (service === "ytmusic") {
    return [
      ["playlists", t("overlay.sectionPlaylists")],
      ["liked", t("overlay.sectionLiked")],
      ["history", t("overlay.sectionHistory")],
    ];
  }
  return [
    ["playlists", t("overlay.sectionPlaylists")],
    ["watch-later", t("overlay.sectionWatchLater")],
    ["liked", t("overlay.sectionLiked")],
    ["subscriptions", t("overlay.sectionSubscriptions")],
  ];
}

function ytSectionIcon(section: string): "list" | "heart" | "clock" | "users" {
  if (section === "liked") return "heart";
  if (section === "watch-later" || section === "history") return "clock";
  if (section === "subscriptions") return "users";
  return "list";
}

export function ytLibraryHtml(): string {
  const service = ytService;
  if (!service) return "";
  return `<div class="ov-sp-library ov-yt-library">
    <div class="ov-sp-library-header" id="ov-yt-header">
      <div class="ov-sp-tabs">
        ${ytSections(service)
          .map(
            ([id, label]) =>
              `<button class="ov-sp-tab-btn${!ytSearchOpen && !ytBrowse && ytSection === id ? " active" : ""}" data-ov="yt-section" data-section="${id}" type="button">${icon(ytSectionIcon(id), 13)} <span>${esc(label)}</span></button>`,
          )
          .join("")}
      </div>
      <div class="ov-sp-tab-actions">
        <button class="icon-btn small ov-sp-action-btn${ytSearchOpen ? " active" : ""}" data-ov="yt-toggle-search" title="${esc(t("common.search"))}">
          ${icon("search", 13)}
        </button>
        <button class="icon-btn small ov-sp-action-btn" data-ov="yt-refresh" title="${esc(t("overlay.refresh"))}">
          ${icon("refresh", 13)}
        </button>
      </div>
    </div>
    ${ytSearchOpen ? `<div class="ov-sp-search-box">
      ${icon("search", 12)}
      <input type="text" id="ov-yt-search-input" autocomplete="off" spellcheck="false" placeholder="${esc(t("overlay.searchPlaceholder"))}" value="${esc(ytSearchQuery)}" />
      <button class="ov-sp-search-clear" data-ov="yt-clear-search" title="${esc(t("common.clear"))}">${icon("x", 12)}</button>
    </div>` : ""}
    <div class="ov-sp-panes">
      <div class="ov-sp-pane" id="ov-yt-pane">${ytPaneHtml()}</div>
    </div>
  </div>`;
}

function renderYtPane(): void {
  const pane = document.getElementById("ov-yt-pane");
  if (pane) pane.innerHTML = ytPaneHtml();
}

function ytFilterChips(): string {
  if (!ytSearchResults || ytSearchState !== "ready") return "";
  const filters: ["all" | "video" | "list", string][] = [
    ["all", t("overlay.filterAll")],
    ["video", ytService === "ytmusic" ? t("overlay.filterSongs") : t("overlay.filterVideos")],
    [
      "list",
      ytService === "ytmusic" ? t("overlay.filterLists") : t("overlay.filterPlaylists"),
    ],
  ];
  return `<div class="ov-yt-filters">${filters
    .map(
      ([id, label]) =>
        `<button class="ov-sp-tab-btn${ytSearchFilter === id ? " active" : ""}" data-ov="yt-filter" data-filter="${id}" type="button">${esc(label)}</button>`,
    )
    .join("")}</div>`;
}

function filteredYtSearch(items: YouTubeMediaItem[]): YouTubeMediaItem[] {
  if (ytSearchFilter === "video") return items.filter((item) => item.kind === "video");
  if (ytSearchFilter === "list") {
    if (ytService === "ytmusic") {
      return items.filter((item) => item.kind === "playlist" || item.kind === "album");
    }
    return items.filter((item) => item.kind !== "video");
  }
  return items;
}

/** Signed-out library sections cannot show anything until the page signs in. */
function ytSignInHtml(): string {
  const action = `<button class="btn primary small" data-ov="sp-open" style="margin-top:10px">${icon("external", 13)} <span>${esc(t("overlay.openPlayer"))}</span></button>`;
  return emptyBlockHtml(
    "user",
    t("overlay.librarySignIn"),
    t("overlay.librarySignInDesc"),
    action,
  );
}

function ytLibraryErrorHtml(raw: string, retry: string): string {
  if (/sign in|unauthenticated|answered 401/i.test(raw)) return ytSignInHtml();
  return emptyBlockHtml("alert-triangle", t("overlay.libraryError"), raw.slice(0, 140), retry);
}

function ytPaneHtml(): string {
  const retry = `<button class="btn ghost small" data-ov="yt-refresh">${icon("refresh", 13)} ${esc(t("overlay.retry"))}</button>`;
  if (ytSearchOpen) {
    if (ytSearchState === "loading") return skeletonHtml();
    if (ytSearchState === "error") {
      return emptyBlockHtml("alert-triangle", t("overlay.searchError"), ytSearchError.slice(0, 140), retry);
    }
    const results = ytSearchResults ? filteredYtSearch(ytSearchResults) : [];
    if (ytSearchState === "idle") {
      return emptyBlockHtml("search", t("overlay.searchPlaceholder"), t("overlay.searchHint"));
    }
    if (!results.length) return emptyBlockHtml("search", t("common.noResults"), t("lib.noResultsHint"));
    return `${ytFilterChips()}${results.map(ytRowHtml).join("")}`;
  }
  if (ytBrowse) {
    const header = `<div class="ov-sp-tracklist-bar">
      <div class="ov-sp-tl-left">
        <button class="btn ghost small ov-sp-back-inline" data-ov="yt-back" title="${esc(t("music.back"))}">
          ${icon("arrow-left", 12)} <span>${esc(t("music.back"))}</span>
        </button>
        <span class="ov-sp-tl-title" title="${esc(ytBrowse.title)}">${esc(ytBrowse.title)}</span>
      </div>
      ${ytBrowse.state === "ready" ? `<span class="ov-sp-tl-count">${ytBrowse.items?.length ?? 0} ${esc(t("overlay.tracks"))}</span>` : ""}
    </div>`;
    if (ytBrowse.state === "loading") return header + skeletonHtml();
    if (ytBrowse.state === "error") {
      return header + ytLibraryErrorHtml(ytBrowse.error, retry);
    }
    const items = ytBrowse.items ?? [];
    if (!items.length) {
      if (!ytBrowse.signedIn || /sign in/i.test(ytBrowse.notice)) return header + ytSignInHtml();
      return (
        header +
        emptyBlockHtml("list", t("overlay.noTracks"), ytBrowse.notice.slice(0, 140), retry)
      );
    }
    return header + items.map(ytRowHtml).join("");
  }
  if (ytState === "loading" || ytState === "idle") return skeletonHtml();
  if (ytState === "error") {
    return ytLibraryErrorHtml(ytError, retry);
  }
  const items = ytItems ?? [];
  if (!items.length) {
    if (!ytSignedIn || /sign in/i.test(ytNotice)) return ytSignInHtml();
    return emptyBlockHtml("list", t("overlay.noLibrary"), ytNotice.slice(0, 140), retry);
  }
  return items.map(ytRowHtml).join("");
}

function ytSectionListId(item: YouTubeMediaItem): string {
  if (ytBrowse || ytSearchOpen || item.kind !== "video") return "";
  if (ytService === "ytmusic") return ytSection === "liked" ? "LM" : "";
  if (ytSection === "watch-later") return "WL";
  if (ytSection === "liked") return "LL";
  return "";
}

function ytRowHtml(item: YouTubeMediaItem): string {
  const playable = item.kind === "video" && Boolean(item.videoId);
  const duration = item.durationMs ? formatSpotifyTime(item.durationMs) : "";
  const subtitle = [item.subtitle, duration].filter(Boolean).join(" · ");
  // A track opened from a playlist keeps the page's queue, so the next button
  // and autoplay continue in that playlist instead of one lone video.
  const listId =
    item.playlistId ||
    ytSectionListId(item) ||
    (ytBrowse && ytBrowse.kind === "playlist" && ytBrowse.browseId.startsWith("VL")
      ? ytBrowse.browseId.slice(2)
      : "");
  const art = item.artUrl
    ? `<img class="ov-sp-row-art" src="${esc(item.artUrl)}" alt="" loading="lazy" />`
    : `<span class="ov-sp-row-art ov-sp-row-art-empty">${icon(
        ytService ? sourceIcon(ytService) : "music",
        15,
      )}</span>`;
  if (playable) {
    const canPip = isPipCapableApp(ytService);
    return `<div class="ov-sp-row ov-yt-playable-row">
      <button type="button" class="ov-yt-row-main" data-ov="yt-play" data-video="${esc(
        item.videoId || "",
      )}" data-list="${esc(listId)}" data-title="${esc(item.title)}" data-kind="${item.kind}" title="${esc(item.title)}">
        ${art}
        <span class="ov-sp-row-meta">
          <span class="ov-sp-row-name">${esc(item.title)}</span>
          <span class="ov-sp-row-sub">${esc(subtitle)}</span>
        </span>
      </button>
      ${canPip ? `<button type="button" class="icon-btn small ov-sp-row-pip" data-ov="yt-pip" data-video="${esc(
        item.videoId || "",
      )}" data-list="${esc(listId)}" title="${esc(t("overlay.watchInPip"))}">${icon("monitor", 12)}</button>` : ""}
      <button type="button" class="icon-btn small ov-sp-row-arrow" data-ov="yt-play" data-video="${esc(
        item.videoId || "",
      )}" data-list="${esc(listId)}" title="${esc(t("music.playPause"))}">${icon("play", 13)}</button>
    </div>`;
  }
  return `<button class="ov-sp-row" data-ov="yt-open" data-video="${esc(
    item.videoId || "",
  )}" data-list="${esc(listId)}" data-browse="${esc(item.browseId || "")}" data-title="${esc(
    item.title,
  )}" data-kind="${item.kind}" title="${esc(item.title)}">
    ${art}
    <span class="ov-sp-row-meta">
      <span class="ov-sp-row-name">${esc(item.title)}</span>
      <span class="ov-sp-row-sub">${esc(subtitle)}</span>
    </span>
    <span class="ov-sp-row-arrow">${icon("chevron-right", 14)}</span>
  </button>`;
}

/** Known backend codes become a sentence the player can act on. */
function ytErrorMessage(raw: unknown): string {
  const value = String(raw).replace(/^Error: /, "");
  if (
    value === "media_library_timeout" ||
    value === "media_page_busy" ||
    value === "no_media_page" ||
    /still loading/i.test(value)
  ) {
    return t("overlay.libraryNotReady");
  }
  return value;
}

export async function loadYtSection(section = ytSection): Promise<void> {
  const service = ytService;
  if (!service) return;
  ytSection = section;
  ytState = "loading";
  ytError = "";
  renderYtPane();
  const isCurrent = () =>
    ytService === service && ytSection === section && !ytSearchOpen && !ytBrowse;
  try {
    const result = await youtubeLibrary(service, section);
    if (ytService !== service || ytSection !== section) return;
    ytItems = result.items;
    ytNotice = result.notice ?? "";
    ytSignedIn = result.signedIn !== false;
    ytState = "ready";
  } catch (error) {
    if (ytService !== service || ytSection !== section) return;
    ytError = ytErrorMessage(error);
    ytState = "error";
  }
  if (isCurrent()) renderYtPane();
}

/** Switches the library section; the first fetch starts when the pane paints. */
export function selectYtSection(section: string): void {
  if (!ytService) return;
  ytSection = section;
  ytBrowse = null;
  ytBrowseFromSearch = false;
  ytSearchOpen = false;
  ytItems = null;
  ytState = "idle";
  ytError = "";
  ytNotice = "";
  ytSignedIn = true;
  deps?.invalidateMediaKey();
  deps?.renderMusicTab();
}

/** Opens a playlist, album, artist or channel from a row. */
export async function openYtBrowse(
  browseId: string,
  title: string,
  kind = "",
): Promise<void> {
  const service = ytService;
  if (!service || !browseId) return;
  ytBrowseFromSearch = ytSearchOpen;
  ytSearchOpen = false;
  ytBrowse = {
    browseId,
    title,
    kind,
    items: null,
    notice: "",
    signedIn: true,
    state: "loading",
    error: "",
  };
  deps?.renderMusicTab();
  try {
    const result = await youtubeLibraryItems(service, browseId, kind || undefined);
    if (ytService !== service || ytBrowse?.browseId !== browseId) return;
    ytBrowse.items = result.items;
    ytBrowse.notice = result.notice ?? "";
    ytBrowse.signedIn = result.signedIn !== false;
    ytBrowse.state = "ready";
  } catch (error) {
    if (ytService !== service || ytBrowse?.browseId !== browseId) return;
    ytBrowse.error = ytErrorMessage(error);
    ytBrowse.state = "error";
  }
  if (!ytSearchOpen && ytBrowse?.browseId === browseId) renderYtPane();
}

export function goBackYtBrowse(): void {
  ytBrowse = null;
  ytSearchOpen = ytBrowseFromSearch;
  ytBrowseFromSearch = false;
  deps?.invalidateMediaKey();
  deps?.renderMusicTab();
}

/** Plays a row in the embedded page (or open PiP); the overlay keeps browsing. */
export async function playYtMedia(videoId: string, playlistId: string | null): Promise<void> {
  const service = ytService;
  if (!service || !videoId) return;
  await youtubePlayMedia(service, videoId, playlistId).catch(() => undefined);
  window.setTimeout(() => void deps?.refreshMedia(), 1000);
}

/** Opens a YouTube search or library video directly in PiP. */
export async function openYtRowPip(videoId: string, playlistId: string | null): Promise<void> {
  const service = ytService;
  if (!service || !videoId || !isPipCapableApp(service)) return;
  if (playlistId) {
    const base =
      service === "ytmusic"
        ? "https://music.youtube.com/watch"
        : "https://www.youtube.com/watch";
    const url = `${base}?v=${encodeURIComponent(videoId)}&list=${encodeURIComponent(playlistId)}`;
    await youtubePipOpenUrl(service, url, 0).catch(() => undefined);
  } else {
    await youtubePipOpen(service, videoId, 0).catch(() => undefined);
  }
  window.setTimeout(() => void deps?.refreshMedia(), 1000);
}

async function runYtSearch(): Promise<void> {
  const service = ytService;
  const query = ytSearchQuery.trim();
  if (!service) return;
  if (!query) {
    ytSearchResults = null;
    ytSearchState = "idle";
    ytSearchError = "";
    if (ytSearchOpen) renderYtPane();
    return;
  }
  ytSearchState = "loading";
  ytSearchError = "";
  renderYtPane();
  try {
    const result = await youtubeSearch(service, query);
    if (ytService !== service || !ytSearchOpen || ytSearchQuery.trim() !== query) return;
    ytSearchResults = result.items;
    ytSearchState = "ready";
  } catch (error) {
    if (ytService !== service || !ytSearchOpen || ytSearchQuery.trim() !== query) return;
    ytSearchError = ytErrorMessage(error);
    ytSearchState = "error";
  }
  if (ytSearchOpen && ytSearchQuery.trim() === query) renderYtPane();
}

export function setYtSearchQuery(value: string): void {
  ytSearchQuery = value;
  if (ytSearchTimer) window.clearTimeout(ytSearchTimer);
  ytSearchTimer = window.setTimeout(() => {
    ytSearchTimer = 0;
    void runYtSearch();
  }, 380);
}

/** Enter in the search box skips the debounce. */
export function submitYtSearch(): void {
  if (ytSearchTimer) {
    window.clearTimeout(ytSearchTimer);
    ytSearchTimer = 0;
  }
  void runYtSearch();
}

export function toggleYtSearch(): void {
  ytSearchOpen = !ytSearchOpen;
  ytBrowse = null;
  ytBrowseFromSearch = false;
  if (!ytSearchOpen) {
    ytSearchQuery = "";
    ytSearchResults = null;
    ytSearchState = "idle";
    ytSearchError = "";
    if (ytSearchTimer) {
      window.clearTimeout(ytSearchTimer);
      ytSearchTimer = 0;
    }
    deps?.invalidateMediaKey();
  }
  deps?.renderMusicTab();
  if (ytSearchOpen) {
    window.setTimeout(() => document.getElementById("ov-yt-search-input")?.focus(), 50);
  }
}

export function clearYtSearch(): void {
  ytSearchQuery = "";
  ytSearchResults = null;
  ytSearchState = "idle";
  ytSearchError = "";
  if (ytSearchTimer) {
    window.clearTimeout(ytSearchTimer);
    ytSearchTimer = 0;
  }
  const input = document.getElementById("ov-yt-search-input") as HTMLInputElement | null;
  if (input) input.value = "";
  renderYtPane();
  input?.focus();
}

export function setYtSearchFilter(filter: "all" | "video" | "list"): void {
  ytSearchFilter = filter;
  renderYtPane();
}

export async function refreshYtLibrary(): Promise<void> {
  if (ytSearchOpen) {
    await runYtSearch();
    return;
  }
  if (ytBrowse) {
    await openYtBrowse(ytBrowse.browseId, ytBrowse.title, ytBrowse.kind);
    return;
  }
  await loadYtSection(ytSection);
}
