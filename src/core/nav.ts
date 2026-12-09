/**
 * Sidebar shell helpers: active item, download counter, account chip, the
 * installed-games list and back/forward history.
 *
 * These are shared by several features (downloads, collections, library) and by
 * `main.ts`, so they live in `core`.
 */

import { CircleUserRound, createIcons } from "lucide";
import { invoke } from "@tauri-apps/api/core";
import { closeModal, dlBadge, syncSidebarGameActive } from "./dom";
import { closeAllModals, openEpicModal, registerNavHistoryPush, render } from "./render";
import { canonicalGameTitle, compareLibraryRecent, displayTitleOf, rawOf, totalLibraryGamesCount } from "./selectors";
import { downloadBadgeCounts } from "./download-badge";
import { hasConnection } from "./offline";
import { singleMediaSource, visibleMediaSources } from "./page-visibility";
import { HAS_NATIVE_CAPTURE } from "./platform";
import { cachedSteamCover } from "./steam-art-cache";
import { currentProfileName, globalAvatar, S } from "./state";
import type { View } from "./types";
import { closeNavDrawer, pushNavEntry, type NavHistoryItem } from "./nav-history";
import { esc } from "./utils";
import { icon } from "./icons";
import { t } from "../i18n";
import { epicGetQueue, epicPortrait } from "../epic";
import { openStoreUrl, setView, storeHasInstalledClient, syncStoreTabsPill, updateStoreTabsArrows } from "../features/store/store-view";
import { loadSettingsView } from "../features/settings/settings-view";
import { loadNotesView } from "../features/notes/notes-view";
import { loadScreenshotsPage } from "../features/screenshots/screenshots-page";

/** Highlight the sidebar entry that matches the current view (or open game). */
export function updateSidebarActive(): void {
  const sidebar = document.getElementById("sidebar");
  if (!sidebar) return;
  const gameOpen = Boolean(S.currentModalAppName);
  sidebar.querySelectorAll<HTMLElement>("[data-view], [data-act='open-store']").forEach((el) => {
    const section = S.view === "store" ? el.dataset.act === "open-store" : el.dataset.view === S.view;
    el.classList.toggle("active", section && !gameOpen);
  });
  syncSidebarGameActive();
}

/** Game count sits in the page header, and only on the library itself. */
function syncPageGameCount(): void {
  const el = document.getElementById("lib-heading-count");
  if (!el) return;
  const visible = S.view === "library" && S.libraryVisibleCount >= 0 ? S.libraryVisibleCount : totalLibraryGamesCount();
  const show = S.view === "library" && !S.currentModalAppName && visible > 0;
  const label = t("lib.gameCount", { count: visible });
  if (el.textContent !== label) el.textContent = label;
  el.hidden = !show;
}

/**
 * Refresh the download counter next to the Downloads sidebar entry.
 * `progress` skips the library scan: byte updates do not change which games
 * are installed or which updates are waiting.
 */
export function updateBadge(scope: "full" | "progress" = "full"): void {
  const counts = downloadBadgeCounts(scope);
  const label = counts.total > 0 ? String(counts.total) : "";
  if (dlBadge.textContent !== label) dlBadge.textContent = label;
  dlBadge.classList.toggle("hidden", counts.total === 0);
  if (counts.total > 0) {
    const parts: string[] = [];
    if (counts.downloads > 0) parts.push(t("downloads.activeDownloads", { count: counts.downloads }));
    if (counts.updates > 0) parts.push(t("downloads.updatesReady", { count: counts.updates }));
    dlBadge.title = parts.join(" · ");
  } else {
    dlBadge.removeAttribute("title");
  }
  if (scope === "full") updateSidebarGames();
  // The couch top bar mirrors the hidden badge and has no render of its own
  // while a download ticks.
  try {
    window.dispatchEvent(new CustomEvent("couch-refresh"));
  } catch {
    /* A non-window host (unit tests) has no event bus. */
  }
}

/* ---------- Discord sidebar badge ---------- */

/** Unread Discord messages and live calls, shown on the sidebar item. */
let discordUnread = 0;
let discordSdkCall = false;
let discordWebCall = false;
const discordInCall = (): boolean => discordSdkCall || discordWebCall;

/** One message arrived while the launcher was not showing the conversation. */
export function noteDiscordMessage(): void {
  // Looking at the page already counts as read; the badge is for the rest.
  if (S.view === "discord") return;
  discordUnread += 1;
  paintDiscordBadge();
}

/** The overlay's own DM call went active or idle. */
export function setDiscordSdkInCall(active: boolean): void {
  discordSdkCall = active;
  paintDiscordBadge();
}

/** The embedded client's guild/DM voice connection went active or idle. */
export function setDiscordWebInCall(active: boolean): void {
  discordWebCall = active;
  paintDiscordBadge();
}

/** Opening the Discord page clears the count, the way Discord itself does. */
export function clearDiscordUnread(): void {
  if (discordUnread === 0) return;
  discordUnread = 0;
  paintDiscordBadge();
}

/** The sidebar badge and the in-call dot, plus the taskbar overlay icon. */
function paintDiscordBadge(): void {
  const badge = document.getElementById("dc-badge");
  if (badge) {
    badge.textContent = discordUnread > 99 ? "99+" : String(discordUnread);
    badge.classList.toggle("hidden", discordUnread === 0);
    if (discordUnread > 0) badge.title = String(discordUnread);
    else badge.removeAttribute("title");
  }
  const call = document.getElementById("dc-call");
  if (call) {
    if (!call.firstElementChild) call.innerHTML = icon("headphones", 16);
    call.classList.toggle("hidden", !discordInCall());
    call.title = t("overlay.discordVoiceTitle");
  }
  void invoke("app_set_taskbar_badge", { count: discordUnread }).catch(() => undefined);
}

/** Page header: window version, back button state and a title for the current view or open game page. */
export function updatePageHeader(): void {
  const winbarVer = document.getElementById("winbar-version-num");
  if (winbarVer && S.appVersion && winbarVer.textContent !== `v${S.appVersion}`) {
    winbarVer.textContent = `v${S.appVersion}`;
  }
  const title = document.getElementById("page-title");
  if (title) {
    const game = S.currentModalAppName ? S.epicSummariesMap.get(S.currentModalAppName)?.title : null;
    const singleMedia = singleMediaSource();
    const musicTitle =
      singleMedia === "spotify" ? t("overlay.tabSpotify")
      : singleMedia === "ytmusic" ? t("music.youtubeMusic")
      : singleMedia === "youtube" ? t("music.youtube")
      : t("nav.media");
    const titles: Partial<Record<View, string>> = {
      library: t("nav.library"),
      store: t("nav.store"),
      downloads: t("nav.downloads"),
      settings: t("nav.settings"),
      profile: t("palette.cmdProfile"),
      accounts: t("accounts.title"),
      music: musicTitle,
      discord: t("discord.title"),
      notes: t("notes.title"),
      screenshots: t("ss.title"),
      tips: t("tips.title"),
    };
    const next = game ?? titles[S.view] ?? "";
    if (title.textContent !== next) title.textContent = next;
  }
  syncPageGameCount();
  const switcher = document.getElementById("store-switcher");
  if (switcher) {
    const bar = document.getElementById("store-tabs-bar");
    const showTabs = S.view === "store";
    const wasHidden = bar ? bar.hidden : true;
    if (bar) bar.hidden = !showTabs;
    const calBtn = document.getElementById("store-calendar-btn");
    if (calBtn) calBtn.hidden = !showTabs;
    const launcherBtn = document.getElementById("store-launcher-btn");
    if (launcherBtn) launcherBtn.hidden = !showTabs || !S.showStoreLauncher || !storeHasInstalledClient(S.activeStore);
    if (showTabs) {
      switcher.querySelectorAll<HTMLElement>("[data-store]").forEach((btn) => {
        const active = (btn.dataset.store || "epic") === (S.activeStore || "epic");
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-current", active ? "page" : "false");
      });
      // The strip is display:none until now, so a measure taken while it was
      // hidden saw a zero box and the pill either stayed invisible or glided
      // in from the corner. Measure after layout.
      if (wasHidden) requestAnimationFrame(() => {
        syncStoreTabsPill();
        updateStoreTabsArrows();
      });
    }
  }
  const profileTabs = document.getElementById("profile-tabs");
  if (profileTabs) {
    const onProfile = S.view === "profile";
    if (!S.exophaseEnabled && S.profileTab === "exophase") {
      S.profileTab = "launcher";
    }
    profileTabs.hidden = !onProfile || !S.exophaseEnabled;
    if (onProfile) {
      profileTabs.querySelectorAll<HTMLElement>("[data-act='profile-tab']").forEach((btn) => {
        const active = btn.dataset.val === S.profileTab;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-current", active ? "page" : "false");
      });
    }
  }
  const mediaTabs = document.getElementById("media-tabs");
  if (mediaTabs) {
    // The media tabs replace the page title area like the store switcher; the
    // active tab and per-service visibility are painted by the media view. A
    // single service needs no switcher, only the manage button.
    mediaTabs.hidden = S.view !== "music" || visibleMediaSources().length < 2;
    document
      .getElementById("page-header")
      ?.classList.toggle("has-media-tabs", !mediaTabs.hidden);
  }
  const mediaSettingsBtn = document.getElementById("media-settings-btn");
  if (mediaSettingsBtn) mediaSettingsBtn.hidden = S.view !== "music";
  const showLibFilters = S.view === "library" && !S.currentModalAppName;
  if (!showLibFilters && S.isFilterPanelOpen) {
    S.isFilterPanelOpen = false;
    const filterRoot = document.getElementById("lib-filter-root");
    if (filterRoot) filterRoot.innerHTML = "";
  }
  const libAddBtn = document.getElementById("lib-header-add-btn");
  if (libAddBtn) libAddBtn.hidden = !showLibFilters;
  const libImportBtn = document.getElementById("lib-header-import-btn");
  if (libImportBtn) libImportBtn.hidden = !showLibFilters;
  const libFilterBtn = document.getElementById("lib-header-filter-btn");
  if (libFilterBtn) {
    const f = S.libFilters;
    const filterCount =
      f.status.size +
      f.achievements.size +
      f.playtime.size +
      f.size.size +
      f.genres.size +
      f.years.size +
      f.ratings.size +
      f.developers.size;
    libFilterBtn.hidden = !showLibFilters;
    libFilterBtn.classList.toggle("active", filterCount > 0);
    libFilterBtn.classList.toggle("is-open", showLibFilters && S.isFilterPanelOpen);
    libFilterBtn.setAttribute("aria-expanded", String(showLibFilters && S.isFilterPanelOpen));
    const badge = document.getElementById("lib-header-filter-badge");
    if (badge) {
      badge.hidden = filterCount === 0;
      if (filterCount > 0) badge.textContent = String(filterCount);
    }
  }
  const profileShotBtn = document.getElementById("profile-screenshot-btn");
  if (profileShotBtn) {
    // The capture goes through WebView2's CDP interface; the other desktops
    // must not offer a button that can only fail.
    profileShotBtn.hidden = S.view !== "profile" || !HAS_NATIVE_CAPTURE;
  }
  const back = document.getElementById("nav-back-btn") as HTMLButtonElement | null;
  if (back) back.disabled = !S.currentModalAppName && !canNavBack();
}

/**
 * Kept so a window resize while the store is open does not throw. The header
 * switcher is a segmented control now, so there is no sliding underline to move.
 */
export function syncStoreTabsUnderline(): void {}

let sidebarGamesSig = "";
/** Installed ids + recent list + language + open game. Unchanged during download progress. */
let sidebarInputs = "";

interface SidebarGame {
  appName: string;
  title: string;
  cover: string;
}

/** Installed games from every store, hidden ones dropped, covers resolved. */
function sidebarGames(): SidebarGame[] {
  const out: SidebarGame[] = [];
  const primaryTitles = new Set<string>();
  const add = (
    appName: string,
    title: string,
    cover: string | null | undefined,
    primary = false,
  ): void => {
    if (S.hiddenGames.has(appName)) return;
    if (primary) {
      const canon = canonicalGameTitle(title);
      if (canon) primaryTitles.add(canon);
    }
    // A player-chosen rename is what the rest of the launcher shows; the raw
    // store title only fed the copy dedupe above.
    out.push({ appName, title: displayTitleOf(appName, title), cover: S.customCovers[appName] || cover || "" });
  };
  for (const s of S.epicSummaries) {
    if (!s.installed && !S.epicCopyOverrides.get(s.appName)?.installed) continue;
    const raw = rawOf(s.appName);
    add(s.appName, s.title, (raw ? epicPortrait(raw) : null) || s.cover, true);
  }
  for (const g of S.gogSummaries) if (g.installed) add(g.key, g.title, g.coverUrl, true);
  for (const g of S.amazonSummaries) if (g.installed) add(g.key, g.title, g.coverUrl, true);
  for (const g of S.steamSummaries) if (g.installed) add(g.key, g.title, cachedSteamCover(g.id) || g.coverUrl, true);
  for (const g of S.companionSummaries) {
    if (!g.installed) continue;
    if (g.source === "ea" && primaryTitles.has(canonicalGameTitle(g.title))) continue;
    add(g.key, g.title, g.coverUrl);
  }
  for (const g of S.customSummaries) {
    if (g.installed) add(g.key, g.title, g.coverUrl);
  }
  return out;
}

const SIDEBAR_RECENT_LIMIT = 5;
/** A small or short window keeps fewer rows: the sidebar is tighter. */
const SIDEBAR_RECENT_LIMIT_SMALL = 3;

function sidebarRecentLimit(): number {
  return window.innerWidth <= 1180 || window.innerHeight <= 700
    ? SIDEBAR_RECENT_LIMIT_SMALL
    : SIDEBAR_RECENT_LIMIT;
}

/**
 * Up to five installed games in the library's "Recently played" order. The
 * sidebar used to lead with a random installed batch, so its list named
 * different games than the library; both now share one comparator.
 */
export function updateSidebarGames(): void {
  const host = document.getElementById("sb-games");
  if (!host) return;
  const limit = sidebarRecentLimit();
  // Cheap guard first: building the installed-game array and its cover URLs
  // before checking a stamp ran on every repaint, including download patches.
  // Playtime now feeds the order, so a revision bump must invalidate it too.
  const membership = [
    ...S.epicSummaries
      .filter((s) => s.installed && !S.hiddenGames.has(s.appName))
      .map((s) => s.appName),
    ...S.gogSummaries
      .filter((g) => g.installed && !S.hiddenGames.has(g.key))
      .map((g) => g.key),
    ...S.amazonSummaries
      .filter((g) => g.installed && !S.hiddenGames.has(g.key))
      .map((g) => g.key),
    ...S.steamSummaries
      .filter((g) => g.installed && !S.hiddenGames.has(g.key))
      .map((g) => g.key),
    ...S.companionSummaries
      .filter((g) => g.installed && !S.hiddenGames.has(g.key))
      .map((g) => g.key),
    ...S.customSummaries
      .filter((g) => g.installed && !S.hiddenGames.has(g.key))
      .map((g) => g.key),
  ].join("\n");
  const cheapStamp = `${limit}\0${S.appLanguage}\0${S.currentModalAppName ?? ""}\0${S.libraryDataRev}\0${S.epicRecent.join("\n")}\0${membership}`;
  if (cheapStamp === sidebarInputs) return;
  sidebarInputs = cheapStamp;
  const entries = sidebarGames();

  const shown = [...entries].sort(compareLibraryRecent).slice(0, limit);

  // The cover is part of the signature: a custom cover changes it without
  // touching the ids, and the old signature kept the previous thumbnail.
  // The title is part of the signature: a rename changes no id and no cover,
  // and the old signature kept the previous name in the sidebar.
  const sig =
    shown.map((e) => `${e.appName}:${e.title}:${e.cover}`).join("|") +
    `|${S.appLanguage}|${S.currentModalAppName ?? ""}`;
  if (sig === sidebarGamesSig) return;
  sidebarGamesSig = sig;

  if (shown.length === 0) {
    host.innerHTML = "";
    return;
  }
  const rows = shown
    .map((g) => {
      const steamApp = g.appName.startsWith("steam::") ? ` data-steam-app="${esc(g.appName.slice(7))}"` : "";
      const thumb = g.cover
        ? `<img${steamApp} data-cover-art src="${esc(g.cover)}" alt="" loading="lazy" decoding="async" />`
        : `<span class="sb-game-ph">${esc((g.title[0] || "?").toUpperCase())}</span>`;
      return `<button class="sb-game ${g.appName === S.currentModalAppName ? "active" : ""}" data-act="epic-detail" data-id="${esc(g.appName)}" title="${esc(g.title)}">${thumb}<span class="sb-game-title">${esc(g.title)}</span></button>`;
    })
    .join("");
  host.innerHTML = `<div class="sb-games-label">${t("sidebar.recent")}</div>${rows}`;
}

/** Reflect the offline-mode state on the top-bar network chip. */
export function updateOfflineModeUi(): void {
  const btn = document.getElementById("btn-offline-mode");
  if (!btn) return;
  const offline = S.offlineMode;
  const connected = hasConnection();
  btn.classList.toggle("offline", offline || !connected);
  btn.classList.toggle("online", !offline && connected);
  const label = btn.querySelector<HTMLElement>(".net-label");
  if (label) {
    label.textContent = offline
      ? t("nav.offline")
      : connected
        ? t("nav.online")
        : t("nav.noConnection");
  }
  btn.title = offline
    ? t("nav.offlineTip")
    : connected
      ? t("nav.onlineTip")
      : t("nav.noConnectionTip");
}

/**
 * The library and profile refresh buttons carry `spinning` while their sync
 * runs. The library's in-place grid patch skips the header markup, so a flag
 * that flips false during a patch used to leave the icon rotating forever
 * (one stuck spinner pegs a CPU core and the GPU). Re-apply the class from
 * state on every render, patch or full.
 */
function syncRefreshSpinners(): void {
  document.querySelectorAll<HTMLElement>(".lib-refresh-btn").forEach((btn) => {
    const spinning =
      btn.dataset.act === "refresh-profile" ? S.profileLoading : S.epicSyncing || S.gogSyncing;
    btn.classList.toggle("spinning", spinning);
  });
}

/** Refresh the account chip, the active sidebar item and the installed-games list. */
export function updateChrome(): void {
  updateSidebarActive();
  updateSidebarGames();
  updatePageHeader();
  syncRefreshSpinners();
  const acc = document.getElementById("account");
  if (acc) {
    acc.dataset.view = "profile";
    acc.classList.toggle("active", S.view === "profile");
    const name = currentProfileName();
    // The chip carries the profile's photo and name
    const combinedAvatar = globalAvatar();
    const avatarToken = combinedAvatar ? `${combinedAvatar.length}:${combinedAvatar.slice(0, 32)}` : "none";
    const acctState = `${name}:${avatarToken}`;

    if (acc.dataset.acctState !== acctState) {
      acc.dataset.acctState = acctState;
      acc.innerHTML =
        (combinedAvatar
          ? `<span class="account-avatar custom"><img class="avatar-img" src="${esc(combinedAvatar)}" alt="" /></span>`
          : `<span class="account-avatar">${icon("gamepad-2", 15)}</span>`) +
        `<span class="account-name">${esc(name)}</span>`;
    }
    acc.classList.add("logged");
    acc.title = name;
  }
}

/* ------------------------------------------------------------------ */
/* Navigation History Stack (Back / Forward)                          */
/* ------------------------------------------------------------------ */

let navHistory: NavHistoryItem[] = [{ view: "library" }];
let navHistoryIdx = 0;
let isNavigatingHistory = false;

/** True if the user can navigate back in the launcher history. */
export function canNavBack(): boolean {
  return navHistoryIdx > 0;
}

/** True if the user can navigate forward in the launcher history. */
export function canNavForward(): boolean {
  return navHistoryIdx < navHistory.length - 1;
}

/** Push a new state into the navigation history. */
export function pushNavHistory(item: NavHistoryItem): void {
  if (isNavigatingHistory) return;
  const next = pushNavEntry({ entries: navHistory, index: navHistoryIdx }, item);
  if (!next) return;
  navHistory = next.entries;
  navHistoryIdx = next.index;
  updateNavHistoryUi();
}

registerNavHistoryPush(pushNavHistory);

/** Step back one entry in the navigation history. */
export function navGoBack(): void {
  if (!canNavBack()) return;
  navHistoryIdx--;
  applyNavHistory(navHistory[navHistoryIdx]);
}

/** Step forward one entry in the navigation history. */
export function navGoForward(): void {
  if (!canNavForward()) return;
  navHistoryIdx++;
  applyNavHistory(navHistory[navHistoryIdx]);
}

/**
 * Close the open game page and leave the cursor on the page it covered.
 *
 * Stepping back one entry left the cursor on a game page that is no longer on
 * screen, so the next Back did nothing and the next Forward reopened a page the
 * player had just closed. The stack decides where the cursor lands.
 */
export function closeGamePage(): void {
  // A history step owns the cursor: it has already moved to the entry it is
  // about to show, so collapsing the drawer here would strip the game page from
  // the entry the step just opened.
  if (isNavigatingHistory) {
    closeModal();
    return;
  }
  const stack = closeNavDrawer({ entries: navHistory, index: navHistoryIdx });
  navHistory = stack.entries;
  navHistoryIdx = stack.index;
  closeModal();
  updateNavHistoryUi();
}

function applyNavHistory(item: NavHistoryItem): void {
  isNavigatingHistory = true;
  try {
    if (item.appName) {
      // A game page is a drawer over a page. Paint that page first: closing the
      // drawer must reveal it instead of whichever view the back step came from.
      //
      // The storefront is a native child and cannot be shown under a cover: its
      // own page placeholder stands in here, and releasing the cover opens the
      // storefront again. Opening it now would be parked by the hold that is
      // about to land, which is what left the loading screen in place for good.
      if (item.view !== S.view) {
        setView(item.view);
      }
      render();
      openEpicModal(item.appName, false);
    } else {
      closeAllModals();
      if (item.view === "store") {
        void openStoreUrl(S.lastStoreUrl, S.storeMode);
      } else {
        if (item.collectionId !== undefined) {
          S.activeCollectionId = item.collectionId;
        }
        if (item.filter !== undefined) {
          S.epicFilter = item.filter;
        }
        if (item.view === "settings") {
          S.settingsSection = item.settingsSection || "account";
        } else if (item.settingsSection !== undefined && item.settingsSection !== null) {
          S.settingsSection = item.settingsSection;
        }
        setView(item.view);
        if (item.view === "notes") {
          // The notes loader paints the finished page; an immediate render
          // would only show its loading state for one frame.
          void loadNotesView();
        } else {
          render();
          if (item.view === "settings") {
            void loadSettingsView();
          } else if (item.view === "screenshots") {
            // The render above already painted this page; the loader only has
            // to start the scan when no cached listing was restored.
            loadScreenshotsPage(false, false);
          } else if (item.view === "downloads") {
            void epicGetQueue().then((q) => {
              S.dlQueueStatus = q;
              render();
            }).catch(() => {});
          }
        }
      }
    }
  } finally {
    isNavigatingHistory = false;
    updateNavHistoryUi();
  }
}

/** Refresh the disabled state of the header back button. */
export function updateNavHistoryUi(): void {
  const backBtn = document.getElementById("nav-back-btn") as HTMLButtonElement | null;
  if (backBtn) {
    // The back arrow also closes an open game page (Hydra behavior).
    const hasBack = Boolean(S.currentModalAppName) || canNavBack();
    backBtn.disabled = !hasBack;
    backBtn.setAttribute("aria-disabled", String(!hasBack));
  }
}

