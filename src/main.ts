/**
 * Application entry point.
 *
 * This file intentionally stays tiny: it owns only the render orchestrator and
 * the "close every modal" helper. All state lives in `src/core/state.ts`, all
 * features in `src/features/*`, and the IPC/bootstrap wiring in
 * `src/features/events/ipc-listeners.ts`.
 */

import "./styles/index.css";
import { invoke } from "@tauri-apps/api/core";
import { initSidebarLayout } from "./core/sidebar-layout";
import { initWinbarDrag } from "./core/winbar-drag";
import { discordPageVisible, mediaSourceOfView, overlayEnabled } from "./core/page-visibility";
import { paintPinnedApps } from "./core/apps";
import { migratePromotedCustomApps, syncCustomWebAppsToBackend } from "./core/custom-web-apps";
import { IS_LINUX } from "./core/platform";
import { perfMark } from "./core/perf";
import { applyCustomCss } from "./core/custom-css";
import { applySurface, hydrateThemeScenes } from "./core/themes";
import { syncAchievementCardTheme } from "./core/achievement-card-theme";
import { achievementGetNotificationOptions } from "./steam";
import { registerAchTitleLookup } from "./core/ach-game-prefs";
import { applyReduceEffects } from "./core/effects";
import { S } from "./core/state";
import { closeModal, isGameOverlayOpen, playtimeRoot, selectiveRoot, viewEl } from "./core/dom";
import { closeGamePage, updateChrome, updateNavHistoryUi, updateOfflineModeUi } from "./core/nav";
import { offlineReady, watchConnection } from "./core/offline";
import { handleImageConnectivityChange } from "./core/picture-cache";
import type { View } from "./core/types";
import { closeCollectionModal } from "./features/collections/collections-view";
import { closeChangelogModal } from "./features/changelog/changelog-view";
import { closeFeedback } from "./features/feedback/feedback-view";
import { closeCustomCoverModal } from "./features/cover/cover-view";
import { closeMatchModal } from "./features/drawer/match-view";
import { compactCustomArtStorage } from "./features/cover/cover-storage";
import { destroyDiscordPage, hydrateDiscordPage, keepDiscordOpen, renderDiscordPage } from "./features/discord/discord-view";
import { closeInstallDialog } from "./features/install/install-dialog";
import { closeAddCustomGameModal } from "./features/custom-games/add-game-dialog";
import { drawSpeedCanvas, renderDownloads, startSpeedChartTimer } from "./features/downloads/downloads-view";
import "./features/events/click-router";
import "./features/events/input-listeners";
import { wireHorizontalWheelStrips } from "./core/horizontal-wheel";
import { initApp } from "./features/events/ipc-listeners";
import { refreshGamepadFocus, updateGamepadHud } from "./features/gamepad/gamepad";
import { updateFullscreenUi } from "./features/gamepad/fullscreen-mode";
import { closeCouchControls, closeCouchMenu, refreshCouchBar } from "./features/gamepad/couch-shell";
import { renderCouchHome } from "./features/gamepad/couch-home";
import { closeControllerKeyboard } from "./features/gamepad/on-screen-keyboard";
import { closeHideGamesModal } from "./features/library/hide-games";
import { closeReleaseCalendar } from "./features/library/release-calendar";
import { hideLibraryAlphaRail } from "./features/library/library-alpha";
import { closeSortNameModal } from "./features/library/sort-name";
import { closeRenameGameModal } from "./features/library/game-title";
import { closeLibFilterPanel } from "./features/library/library-filters";
import { closeHideAchievementsModal } from "./features/profile/hide-achievements";
import { patchLibraryGridInPlace, renderEpic, setupLibScrollObserver } from "./features/library/library-view";
import { hydrateSplitGamePage } from "./features/library/library-split-loader";
import { closeCollectionRailDrawer } from "./features/collections/collections-rail";
import { renderAccounts } from "./features/accounts/accounts-view";
import { hideMediaPlayers, hydrateMusic, renderMusic } from "./features/music/music-view";
import { initMiniPlayer } from "./features/music/mini-player";
import { syncPipLabels } from "./features/music/media-client";
import { closeNotifPanel, renderNotificationPanel } from "./features/notifications/notifications";
import { presenceSync, rememberViewHtml, rememberedViewHtml, type CloseAllModalsOptions } from "./core/render";
import { renderProfile } from "./features/profile/profile-view";
import { closeAvatarModal, closeChangeNameModal } from "./features/profile/profile-avatar";
import { closeProfileBannerModal } from "./features/profile/profile-banner";
import { closeUnlocksModal } from "./features/profile/profile-unlocks-modal";
import { closeScreenshotLightbox, closeScreenshotMoveConfirm, closeShareModal } from "./features/screenshots/screenshots-view";
import { renderSettings } from "./features/settings/settings-view";
import { renderTipsPage } from "./features/tips/tips-view";
import { renderNotesPage } from "./features/notes/notes-view";
import { renderScreenshotsPage } from "./features/screenshots/screenshots-page";
import { hydrateAppsPage, leaveAppsPage, renderAppsPage } from "./features/apps/apps-view";
import { closeCustomWebAppModal } from "./features/apps/custom-web-app-modal";
import { initPinnedStripDrag } from "./features/apps/pinned-strip";
import { syncAppIdleDiscardOnBoot } from "./features/apps/app-actions";
import { syncGameAutomationToBackend } from "./core/game-automation";
import {
  hideWebApps,
  hydrateWebApp,
  renderWebApp,
  webAppForView,
} from "./features/apps/web-app-view";
import { closeManagePopup } from "./features/manage/manage-view";
import { closeStorageManager } from "./features/storage/storage-view";
import { embeddedStoreHeld, hideStore, paintStoreLoadingScreen } from "./features/store/store-view";
import { applyWinbarAppIcon } from "./core/app-icon";
import { applyUiScale } from "./core/game-status";
import { applyCrosshairConfig, loadCrosshair, setCrosshairVisible } from "./core/crosshair";
import { applyGameScene, initGameSceneHover } from "./core/game-scene";
import { initChristmasTheme, syncChristmasTheme } from "./features/christmas/christmas-scene";
import { LIBRARY_RESULTS_EVENT, isSteamDeckDevice } from "./core/constants";
import { battlenetDirectStatus, eaDirectStatus, rockstarDirectStatus, ubiDirectStatus, xboxDirectStatus } from "./companion";
import { hydrateSteamDirectStatus, refreshSteamDirectUpdates, restoreSteamDirectPaused } from "./features/steam-direct/steam-direct-actions";
import { hydrateSteamAuth } from "./features/auth/steam-auth-actions";

applySurface(S.surface, false);
restoreSteamDirectPaused();
registerAchTitleLookup((appName) => S.allGamesMap.get(appName)?.title);
// Wallpapers live in IndexedDB. Repaint once they are in the synchronous cache,
// and let an open Settings page show the recovered scene.
void hydrateThemeScenes().then((ready) => {
  if (!ready) return;
  applySurface(S.surface, false);
  scheduleRender();
});
applyGameScene();
initGameSceneHover();
// The native achievement card follows the saved theme mode. The palette needs
// the hydrated options, so it is pushed again as soon as the backend answers.
void achievementGetNotificationOptions()
  .then((options) => {
    S.achievementNotificationOptions = options;
    syncAchievementCardTheme();
  })
  .catch(() => undefined);
// The install button chooses between the launcher's CDN download and the store
// client, so this flag must be known before the first click instead of only
// after Settings > Integrations has been opened.
void ubiDirectStatus()
  .then((status) => {
    S.ubiDirectEnabled = status.enabled;
  })
  .catch(() => undefined);
void eaDirectStatus()
  .then((status) => {
    S.eaDirectEnabled = status.enabled;
    S.eaDirectLastError = status.lastError;
  })
  .catch(() => undefined);
void rockstarDirectStatus()
  .then((status) => {
    S.rockstarDirectEnabled = status.enabled;
    scheduleRender();
  })
  .catch(() => undefined);
void battlenetDirectStatus()
  .then((status) => {
    S.battlenetDirectEnabled = status.enabled;
    scheduleRender();
  })
  .catch(() => undefined);
void xboxDirectStatus()
  .then((status) => {
    S.xboxDirectEnabled = status.enabled;
    scheduleRender();
  })
  .catch(() => undefined);
void hydrateSteamDirectStatus()
  .then(async () => {
    // A migrated legacy direct session may have signed Accounts in after the
    // boot auth read finished; keep both views on the same account.
    if (S.steamDirectStatus?.auth.state === "signed_in" && S.steamAuth?.state !== "signed_in") {
      await hydrateSteamAuth();
    }
    await offlineReady();
    if (!S.offlineMode && S.steamDirectEnabled) void refreshSteamDirectUpdates();
  })
  .catch(() => undefined);
applyReduceEffects(S.reduceEffects);
initChristmasTheme();
if (S.uiScale !== 100) void applyUiScale(S.uiScale);
applyCustomCss(S.customCss);
// The master switch hides the title-bar Full Screen button before first paint.
updateFullscreenUi();
document.documentElement.classList.add("ready");
applyWinbarAppIcon();
perfMark("main:module");
// A main-webview reload (a dev HMR pass, or a renderer that was recreated)
// leaves the native store child alive while the fresh frontend is on the
// library. Park it before the first paint; the store view will show it again
// when the user opens that page.
void invoke("hide_store_view").catch(() => undefined);
// A main-webview reload loses the frontend state; close any embedded web app
// or park media/Discord children left behind so nothing leaks over the shell.
void invoke("web_app_destroy_all").catch(() => undefined);
void invoke("spotify_player_hide").catch(() => undefined);
void invoke("youtube_player_hide", { service: "youtube" }).catch(() => undefined);
void invoke("youtube_player_hide", { service: "ytmusic" }).catch(() => undefined);
void invoke("discord_view_hide").catch(() => undefined);
initSidebarLayout();
initWinbarDrag();
initMiniPlayer();
migratePromotedCustomApps();
paintPinnedApps();
initPinnedStripDrag();
void syncCustomWebAppsToBackend();
syncAppIdleDiscardOnBoot();
syncGameAutomationToBackend();
void syncPipLabels();
window.addEventListener("efxlve-lang-changed", () => {
  void syncPipLabels();
});
// Windows reports a lost/restored connection; the chip follows it so the
// launcher never claims "Online" while the cable is out.
watchConnection(() => {
  updateOfflineModeUi();
  handleImageConnectivityChange();
});

// Older builds stored full-size custom art; shrink those records once the
// shell has settled so a later save cannot hit a full storage quota.
window.setTimeout(() => {
  void compactCustomArtStorage().catch(() => undefined);
}, 3000);

// Prewarm the Discord page after the shell settles, so the first visit is
// instant instead of paying the web-client boot in front of the person. On
// Linux WebKitGTK cannot suspend an idle renderer, so skip automatic prewarm
// unless the user explicitly opted into "Keep Discord open".
if (discordPageVisible() && (!IS_LINUX || keepDiscordOpen())) {
  window.setTimeout(() => {
    if (!discordPageVisible() || (IS_LINUX && !keepDiscordOpen())) return;
    void invoke("discord_view_prewarm", { keepOpen: keepDiscordOpen() }).catch(() => undefined);
  }, 2500);
}

let lastRenderedView: View | null = null;
/** perf.log records the first real library grid paint once per launch. */
let libraryFirstPaintMarked = false;
viewEl.addEventListener("animationend", (e) => {
  if (e.target instanceof HTMLElement && e.target.parentElement === viewEl) viewEl.classList.remove("view-enter");
});

/** Batch the next render onto the animation frame. */
function scheduleRender(): void {
  if (S.renderScheduled) return;
  S.renderScheduled = true;
  requestAnimationFrame(() => {
    S.renderScheduled = false;
    render();
  });
}

/** Render the active view and refresh the surrounding chrome. */
function render(): void {
  // A full-page screenshot reads the page geometry and its images across
  // several frames. Replacing the page mid-capture leaves detached nodes and a
  // zero width, so park the repaint and flush it when the capture unlocks.
  if (S.profileScreenshotActive) {
    S.profileScreenshotDeferred = true;
    return;
  }

  // TV Mode is a full-screen shell state; a single place toggles its body class.
  // A media app is an embedded web player: it owns the whole content area.
  const mediaView = mediaSourceOfView(S.view) !== null;
  const webAppView = webAppForView(S.view) !== null;
  document.body.classList.toggle("media-page", mediaView);
  document.body.classList.toggle("web-app-page", webAppView);
  // Full Screen layout hooks: store/embedded views reserve the bottom prompt
  // strip while Home owns its own console page.
  document.body.classList.toggle("store-page", S.view === "store");
  document.body.classList.toggle("home-page", S.view === "home");
  // The Discord page is an embedded web client: it owns the whole content area.
  document.body.classList.toggle("discord-page", S.view === "discord");
  syncChristmasTheme();

  // When leaving the store, hard-hide the native webview to avoid overlap.
    if (S.view !== "store" && S.storeShown && !embeddedStoreHeld()) hideStore();

  // Same for the embedded media players, and this must run before the early
  // returns below: the store and patched-library branches would otherwise skip
  // it and leave the web player painted over the next page.
  if (!mediaView) hideMediaPlayers(webAppView);
  if (!webAppView) hideWebApps();

  // The Discord child is a full client renderer: it is destroyed on leave, not
  // kept warm. This must also run before the early returns below.
  if (S.view !== "discord") destroyDiscordPage();
  if (S.view !== "apps") leaveAppsPage();
  if (S.view !== "library") {
    hideLibraryAlphaRail();
    if (S.isFilterPanelOpen) closeLibFilterPanel();
    if (S.isColRailOpen) closeCollectionRailDrawer();
  }

  // Page-enter animation only on a real view change. The class is dropped
  // first: a re-render landing while the previous animation still runs would
  // otherwise replay it on the new children (a detached node's cancel event
  // never reaches #view).
  viewEl.classList.remove("view-enter");
  if (S.view !== lastRenderedView) {
    lastRenderedView = S.view;
    // A page that is not on screen has no DOM to reuse on return.
    rememberViewHtml(null);
    viewEl.classList.add("view-enter");
    viewEl.scrollTop = 0;
    // A game page belongs to the page it was opened from, so a page change
    // closes it and lands the history cursor on that page. A repaint of the same
    // page must not: the settings, profile and download loaders repaint on every
    // data arrival, which used to close an open game page underneath the reader.
    // Split's embedded page never pushed a history entry, so clearing it must
    // not pop one; only a full-page overlay goes through closeGamePage.
    if (S.splitGameAppName) closeModal();
    else if (isGameOverlayOpen()) closeGamePage();
    // Cards and dropdowns do not survive a page change: on the storefront and
    // Spotify pages their child host would paint over them.
    closeNotifPanel();
    closeChangelogModal();
    closeReleaseCalendar();
    closeFeedback();
  }

  if (S.view === "store") {
    // Paint (or retitle) the placeholder until the native store webview is on
    // screen. It must run for a warm storefront too: a parked or still-loading
    // child would otherwise leave the previous storefront's placeholder, or the
    // previous page's DOM, under the store tabs.
    if (!S.storeShown) paintStoreLoadingScreen(viewEl);
    updateChrome();
    updateGamepadHud(S.gamepadPolling);
    refreshCouchBar();
    refreshGamepadFocus();
    renderNotificationPanel();
    presenceSync();
    return;
  }
  // Data arrivals on the library patch the rendered cards in place; a full
  // innerHTML rebuild would re-decode every cover. Falls back when the result
  // set itself changed (a new game, another filter, a different sort).
  if (S.view === "library" && patchLibraryGridInPlace()) {
    updateChrome();
    updateNavHistoryUi();
    updateGamepadHud(S.gamepadPolling);
    refreshCouchBar();
    renderNotificationPanel();
    presenceSync();
    return;
  }
  const pageHtml =
    S.view === "home" ? renderCouchHome()
    : S.view === "library" ? renderEpic()
    : S.view === "downloads" ? renderDownloads()
    : S.view === "profile" ? renderProfile()
    : S.view === "accounts" ? renderAccounts()
    : S.view === "apps" ? renderAppsPage()
    : webAppView ? renderWebApp()
    : mediaView ? renderMusic()
    : S.view === "discord" ? renderDiscordPage()
    : S.view === "notes" ? renderNotesPage()
    : S.view === "screenshots" ? renderScreenshotsPage()
    : S.view === "tips" ? renderTipsPage()
    : renderSettings();
  // Data arrivals repaint from state. When the generated page is byte-identical,
  // keeping the current DOM avoids re-decoding every cover, dropping the
  // reader's scroll position and rebuilding page-local listeners for no visible
  // change. The profile used to rebuild itself several times per visit this way.
  const pageReplaced = pageHtml !== rememberedViewHtml();
  if (pageReplaced) {
    viewEl.innerHTML = pageHtml;
    rememberViewHtml(pageHtml);
    wireHorizontalWheelStrips(document);
  }
  if (S.view === "library") {
    hydrateSplitGamePage();
    setupLibScrollObserver();
    window.dispatchEvent(new CustomEvent(LIBRARY_RESULTS_EVENT));
    if (!libraryFirstPaintMarked && viewEl.querySelector("#lib-results [data-lib-item]")) {
      libraryFirstPaintMarked = true;
      // Two frames after the real grid is in the DOM: perf.log then shows when
      // the first library screen reached the display on this launch.
      requestAnimationFrame(() => requestAnimationFrame(() => perfMark("library:first-paint")));
    }
  }
  if (mediaView && pageReplaced) {
    hydrateMusic();
  }
  if (webAppView && pageReplaced) {
    hydrateWebApp();
  }
  if (S.view === "discord" && pageReplaced) {
    hydrateDiscordPage();
  }
  if (S.view === "apps") {
    hydrateAppsPage();
  }
  if (S.view === "downloads") {
    startSpeedChartTimer();
    drawSpeedCanvas();
  }
  updateChrome();
  updateNavHistoryUi();
  updateGamepadHud(S.gamepadPolling);
  refreshCouchBar();
  refreshGamepadFocus();
  renderNotificationPanel();
  presenceSync();
}

/** Close every modal/drawer root. */
function closeAllModals(options?: CloseAllModalsOptions): void {
  closeControllerKeyboard();
  closeCouchMenu();
  closeCouchControls();
  closeModal(options?.keepSplitGame === true);
  closeScreenshotLightbox();
  closeScreenshotMoveConfirm();
  closeShareModal();
  closeCustomCoverModal();
  closeMatchModal();
  closeCollectionModal();
  closeHideGamesModal();
  closeHideAchievementsModal();
  closeStorageManager();
  closeNotifPanel();
  closeAvatarModal();
  closeChangeNameModal();
  closeProfileBannerModal();
  closeUnlocksModal();
  closeInstallDialog();
  closeAddCustomGameModal();
  closeCustomWebAppModal();
  closeManagePopup();
  closeSortNameModal();
  closeRenameGameModal();
  closeLibFilterPanel();
  closeChangelogModal();
  closeReleaseCalendar();
  closeFeedback();
  if (selectiveRoot) selectiveRoot.innerHTML = "";
  if (playtimeRoot) playtimeRoot.innerHTML = "";
}

// The handheld shell is a boot-time fact, not a controller event: a Deck can
// start with its pad asleep and still needs the larger targets. The gamepad
// layer adds `is-steam-deck` too, so both paths land on the same class.
const handheld =
  isSteamDeckDevice() ||
  (navigator.maxTouchPoints > 0 && window.matchMedia("(pointer: coarse)").matches);
document.documentElement.classList.toggle("is-handheld", handheld);
if (isSteamDeckDevice()) document.documentElement.classList.add("is-steam-deck");

void initApp({ render, scheduleRender, closeAllModals });


// The crosshair lives in a native window and outlives the overlay page: push
// the saved settings once at launcher boot so the hotkey works before the panel
// is ever opened.
const crosshair = loadCrosshair();
applyCrosshairConfig(crosshair);
// The crosshair is an overlay surface: with the service switched off it must
// not appear at boot (the hotkey listener is parked too).
if (crosshair.enabled && overlayEnabled()) setCrosshairVisible(true);
