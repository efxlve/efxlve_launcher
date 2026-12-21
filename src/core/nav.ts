/**
 * Sidebar shell helpers: active item, download counter, account chip, page
 * header and back/forward history.
 *
 * These are shared by several features (downloads, collections, library) and by
 * `main.ts`, so they live in `core`.
 */

import { CircleUserRound, createIcons } from "lucide";
import { invoke } from "@tauri-apps/api/core";
import { closeModal, dlBadge, isGameOverlayOpen } from "./dom";
import { appAvailable, appForView, appLabel } from "./apps";
import { isCustomWebAppId } from "./custom-web-apps";
import { updateSidebarGames } from "./sidebar-games";
import { closeAllModals, openEpicModal, registerNavHistoryPush, render } from "./render";
import { libraryHeadingLabel, totalLibraryGamesCount } from "./selectors";
import { downloadBadgeCounts } from "./download-badge";
import { hasConnection } from "./offline";
import { HAS_NATIVE_CAPTURE } from "./platform";
import { applyTabSort, currentProfileName, globalAvatar, S } from "./state";
import type { View } from "./types";
import { closeNavDrawer, pushNavEntry, replaceNavEntry, type NavHistoryItem } from "./nav-history";
import { esc } from "./utils";
import { icon } from "./icons";
import { t } from "../i18n";
import { epicGetQueue } from "../epic";
import { openStoreUrl, setView, storeHasInstalledClient, syncStoreTabsPill, updateStoreTabsArrows } from "../features/store/store-view";
import { loadSettingsView } from "../features/settings/settings-view";
import { loadNotesView } from "../features/notes/notes-view";
import { loadScreenshotsPage } from "../features/screenshots/screenshots-page";

/** Highlight the sidebar entry that matches the current view (or open game). */
export function updateSidebarActive(): void {
  const sidebar = document.getElementById("sidebar");
  if (!sidebar) return;
  const gameOpen = isGameOverlayOpen();
  // An app opened from the shelf belongs to Apps until it is pinned: then its
  // own tile carries the marker instead of the place it came from.
  const appView = appForView(S.view) !== undefined;
  const pinned = appView && Boolean(sidebar.querySelector(`#sb-pinned .sb-app[data-view="${S.view}"]`));
  const appsActive = S.view === "apps" || (appView && !pinned);
  sidebar.querySelectorAll<HTMLElement>("[data-view], [data-act='open-store']").forEach((el) => {
    const section =
      S.view === "store"
        ? el.dataset.act === "open-store"
        : el.dataset.view === "apps"
          ? appsActive
          : el.dataset.view === S.view;
    el.classList.toggle("active", section && !gameOpen);
  });
}

/** Game count sits in the page header, and only on the library itself. */
function syncPageGameCount(): void {
  const el = document.getElementById("lib-heading-count");
  if (!el) return;
  const total = totalLibraryGamesCount();
  // Keep the count visible for a narrowed-down zero result ("0 of 200 games");
  // only a genuinely empty library hides it.
  const show = S.view === "library" && !isGameOverlayOpen() && total > 0;
  const label = libraryHeadingLabel();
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
  const appsBadge = document.getElementById("apps-nav-badge");
  const unreadText = discordUnread > 99 ? "99+" : String(discordUnread);
  if (badge) {
    badge.textContent = unreadText;
    badge.classList.toggle("hidden", discordUnread === 0);
    if (discordUnread > 0) badge.title = String(discordUnread);
    else badge.removeAttribute("title");
  }
  if (appsBadge) {
    // Only show Discord unread count on the Apps nav item when Discord isn't
    // already pinned on the sidebar strip.
    const showOnApps = !badge && discordUnread > 0;
    appsBadge.textContent = unreadText;
    appsBadge.classList.toggle("hidden", !showOnApps);
    if (showOnApps) appsBadge.title = String(discordUnread);
    else appsBadge.removeAttribute("title");
  }
  const call = document.getElementById("dc-call");
  const appsCall = document.getElementById("apps-nav-call");
  if (call) {
    if (!call.firstElementChild) call.innerHTML = icon("headphones", 16);
    call.classList.toggle("hidden", !discordInCall());
    call.title = t("overlay.discordVoiceTitle");
  }
  if (appsCall) {
    const showCallOnApps = !call && discordInCall();
    if (!appsCall.firstElementChild) appsCall.innerHTML = icon("headphones", 15);
    appsCall.classList.toggle("hidden", !showCallOnApps);
    appsCall.title = t("overlay.discordVoiceTitle");
  }
  document.querySelectorAll<HTMLElement>(".apps-page .apps-card-dc-badge").forEach((cardBadge) => {
    cardBadge.textContent = unreadText;
    cardBadge.hidden = discordUnread === 0;
  });
  void invoke("app_set_taskbar_badge", { count: discordUnread }).catch(() => undefined);
}

/** Exposes current Discord unread/call flags for live Apps Hub cards. */
export function getDiscordBadgeState(): { unread: number; inCall: boolean } {
  return { unread: discordUnread, inCall: discordInCall() };
}

// The pinned strip is rebuilt when a pin or an app's visibility changes; the
// fresh Discord tile needs the state the old one held.
window.addEventListener("discord-badge-refresh", paintDiscordBadge);

/** Page header: window version, back button state and a title for the current view or open game page. */
export function updatePageHeader(): void {
  const winbarVer = document.getElementById("winbar-version-num");
  if (winbarVer && S.appVersion && winbarVer.textContent !== `v${S.appVersion}`) {
    winbarVer.textContent = `v${S.appVersion}`;
  }
  const title = document.getElementById("page-title");
  if (title) {
    const overlayApp = isGameOverlayOpen() ? S.currentModalAppName : null;
    const game = overlayApp ? S.epicSummariesMap.get(overlayApp)?.title : null;
    const titles: Partial<Record<View, string>> = {
      home: t("nav.home"),
      library: t("nav.library"),
      store: t("nav.store"),
      downloads: t("nav.downloads"),
      apps: t("nav.apps"),
      settings: t("nav.settings"),
      profile: t("palette.cmdProfile"),
      accounts: t("accounts.title"),
      spotify: t("overlay.tabSpotify"),
      applemusic: t("apps.appleMusic"),
      ytmusic: t("music.youtubeMusic"),
      youtube: t("music.youtube"),
      twitch: t("apps.twitch"),
      kick: t("apps.kick"),
      discord: t("discord.title"),
      notes: t("notes.title"),
      screenshots: t("ss.title"),
      tips: t("tips.title"),
    };
    const viewApp = appForView(S.view);
    const next = game ?? titles[S.view] ?? (viewApp ? appLabel(viewApp) : "");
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
  const showLibFilters = S.view === "library" && !isGameOverlayOpen();
  if (!showLibFilters && S.isFilterPanelOpen) {
    S.isFilterPanelOpen = false;
    const filterRoot = document.getElementById("lib-filter-root");
    if (filterRoot) filterRoot.innerHTML = "";
  }
  // The `+` add menu lives in the library toolbar; leaving the library drops its open state.
  if (!showLibFilters) {
    document.getElementById("lib-add-menu")?.classList.remove("show");
    if (S.libOpenMenu) S.libOpenMenu = null;
  }
  // Library utility controls and far-right search live in the page header while viewing the library.
  const libHeaderToolbar = document.getElementById("lib-header-toolbar");
  if (libHeaderToolbar) {
    libHeaderToolbar.hidden = !showLibFilters || !libHeaderToolbar.firstElementChild;
  }
  const libHeaderSearch = document.getElementById("lib-header-search");
  if (libHeaderSearch) {
    libHeaderSearch.hidden = !showLibFilters || !libHeaderSearch.firstElementChild;
  }
  // The library toolbar search replaces the global palette pill on this page.
  const headerSearch = document.querySelector<HTMLElement>("#page-header .page-search");
  if (headerSearch) headerSearch.hidden = S.view === "library";
  const profileShotBtn = document.getElementById("profile-screenshot-btn");
  if (profileShotBtn) {
    // The capture goes through WebView2's CDP interface; the other desktops
    // must not offer a button that can only fail.
    profileShotBtn.hidden = S.view !== "profile" || !HAS_NATIVE_CAPTURE;
  }
  const back = document.getElementById("nav-back-btn") as HTMLButtonElement | null;
  if (back) back.disabled = !isGameOverlayOpen() && !canNavBack();
}

/**
 * Kept so a window resize while the store is open does not throw. The header
 * switcher is a segmented control now, so there is no sliding underline to move.
 */
export function syncStoreTabsUnderline(): void {}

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
  document.querySelectorAll<HTMLElement>(".lib-refresh-btn, .lib-refresh-item").forEach((btn) => {
    const spinning =
      btn.dataset.act === "refresh-profile" ? S.profileLoading : S.epicSyncing || S.gogSyncing;
    if (btn.classList.contains("lib-refresh-item")) btn.classList.toggle("is-syncing", spinning);
    else btn.classList.toggle("spinning", spinning);
  });
}

/** Refresh the account chip, the active sidebar item and the page header. */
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

/** Replaces the screen under the cursor, e.g. an app page switched off. */
export function replaceNavHistory(item: NavHistoryItem): void {
  if (isNavigatingHistory) return;
  const next = replaceNavEntry({ entries: navHistory, index: navHistoryIdx }, item);
  navHistory = next.entries;
  navHistoryIdx = next.index;
  updateNavHistoryUi();
}

/** Starts a fresh back stack, used when Full Screen Mode enters or leaves its Home. */
export function resetNavHistory(item: NavHistoryItem): void {
  navHistory = [{ view: item.view, appName: null, collectionId: null, settingsSection: item.settingsSection ?? null }];
  navHistoryIdx = 0;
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
      // Never reopen an app disabled in Settings through Back/Forward history.
      // Notes and Screenshots stay reachable from Settings even when their
      // sidebar tile is off, and a removed custom app falls back to the shelf.
      const targetApp = appForView(item.view);
      const removedCustom = isCustomWebAppId(item.view) && !targetApp;
      const switchedOff =
        Boolean(targetApp) &&
        !appAvailable(targetApp!) &&
        targetApp!.id !== "notes" &&
        targetApp!.id !== "screenshots";
      const targetView = removedCustom || switchedOff ? "apps" : item.view;
      if (targetView === "store") {
        void openStoreUrl(S.lastStoreUrl, S.storeMode);
      } else {
        if (item.collectionId !== undefined) {
          S.activeCollectionId = item.collectionId;
        }
        if (item.filter !== undefined) {
          S.epicFilter = item.filter;
        }
        if (targetView === "settings") {
          S.settingsSection = item.settingsSection || "account";
        } else if (item.settingsSection !== undefined && item.settingsSection !== null) {
          S.settingsSection = item.settingsSection;
        }
        setView(targetView);
        // Back/Forward can land on another library tab or collection; that
        // view's remembered sort and grouping must apply just like a click.
        if (targetView === "library") applyTabSort();
        if (targetView === "notes") {
          // The notes loader paints the finished page; an immediate render
          // would only show its loading state for one frame.
          void loadNotesView();
        } else {
          render();
          if (targetView === "settings") {
            void loadSettingsView();
          } else if (targetView === "screenshots") {
            // The render above already painted this page; the loader only has
            // to start the scan when no cached listing was restored.
            loadScreenshotsPage(false, false);
          } else if (targetView === "downloads") {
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
    // The back arrow also closes an open full-page game overlay (Hydra behavior).
    const hasBack = isGameOverlayOpen() || canNavBack();
    backBtn.disabled = !hasBack;
    backBtn.setAttribute("aria-disabled", String(!hasBack));
  }
}

