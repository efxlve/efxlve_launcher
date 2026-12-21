/**
 * Global click delegation router.
 *
 * A single document-level click listener dispatches every data-act /
 * data-view interaction to the corresponding feature handler. Keeping it
 * clean and modular avoids per-element listeners while strictly adhering
 * to the <1500 line rule.
 */

import { invoke } from "@tauri-apps/api/core";
import { rememberWebAppUrl } from "../../core/web-app-urls";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AUTO_BACKUP_KEY,
  AUTO_SHORTCUT_KEY,
  AUTO_UPDATE_KEY,
  COVER_STATS_KEY,
  HIGHLIGHT_INSTALLED_KEY,
  DIM_UNINSTALLED_KEY,
  CONTRAST_TITLES_KEY,
  INSTALLED_ICON_KEY,
  LANG_KEY,
  MINIMIZE_TRAY_KEY,
  REDUCE_EFFECTS_KEY,
  PAUSE_ON_PLAY_KEY,
  STEAM_EXIT_AFTER_PLAY_KEY,
  DELEGATE_EPIC_KEY,
  DELEGATE_GOG_KEY,
  DELEGATE_AMAZON_KEY,
  PROFILE_VIEW_MODE_KEY,
  PROFILE_ACTIVITY_RANGE_KEY,
  SPEED_BITS_KEY,
  SS_COMPRESS_KEY,
  SS_FORMAT_KEY,
  OVERLAY_DISABLED_KEY,
  SHOW_SHARED_LIBRARY_KEY,
  SHOW_MINI_PLAYER_KEY,
  SHOW_SPOTIFY_KEY,
  SHOW_YOUTUBE_KEY,
  SHOW_YTMUSIC_KEY,
  SHOW_APPLE_MUSIC_KEY,
  SHOW_TWITCH_KEY,
  SHOW_KICK_KEY,
  SHOW_DISCORD_KEY,
  SHOW_NOTES_SIDEBAR_KEY,
  SHOW_SCREENSHOTS_SIDEBAR_KEY,
  STORE_BADGE_KEY,
  SHOW_STORE_LAUNCHER_KEY,
  STORE_ICONS_KEY,
  CASE_COVERS_KEY,
  CASE_COVER_STYLE_KEY,
  normalizeCaseCoverStyle,
  SEPARATE_COPIES_KEY,
  CUSTOM_CSS_LIMIT,
  APP_ICON_KEY,
  FULLSCREEN_AUTO_KEY,
  FULLSCREEN_DISABLED_KEY,
  FULLSCREEN_SWAP_AB_KEY,
  FULLSCREEN_HAPTICS_KEY,
  FULLSCREEN_KEYBOARD_KEY,
  FULLSCREEN_HINTS_KEY,
  CONTROLLER_BRIDGE_KEY,
  MINIMIZE_ON_GAME_KEY,
  RESTORE_ON_GAME_EXIT_KEY,
  AUTOSTART_INIT_KEY,
  isTauri,
} from "../../core/constants";
import { isOffline } from "../../core/offline";
import { handleImageConnectivityChange } from "../../core/picture-cache";
import { scheduleAutoUpdate } from "../downloads/auto-update";
import { applyWinbarAppIcon } from "../../core/app-icon";
import { closeModal, isGameOverlayOpen, isSplitGamePageOpen, viewEl } from "../../core/dom";
import { answerChoice, answerConfirm, askConfirm } from "../../core/confirm-dialog";
import { answerPassword, cancelPassword } from "../../core/password-dialog";
import { answerText, cancelText } from "../../core/text-dialog";
import { answerRestorePreview, cancelRestorePreview } from "../cloud-backup/restore-preview-dialog";
import { handleFinishAction, noteDownloadInterrupted } from "../downloads/finish-action";
import { esc } from "../../core/utils";
import { icon } from "../../core/icons";
import { discordPageVisible, mediaPageVisible, mediaSourceOfView, miniPlayerVisible, notesSidebarVisible, screenshotsSidebarVisible, spotifyPageVisible, webAppPageVisible, webAppVisibilityKey, youtubeMusicPageVisible, youtubePageVisible } from "../../core/page-visibility";
import { appForView, isWebAppId, MAX_PINNED_APPS, paintPinnedApps, toggleAppPin, type AppId, type WebAppId } from "../../core/apps";
import { rememberRecentApp } from "../../core/recent-apps";
import { loadGameAutomation, updateGameAutomation } from "../../core/game-automation";
import { customWebAppById, isCustomWebAppId, removeCustomWebApp } from "../../core/custom-web-apps";
import {
  addPresetWebApp,
  closeCustomWebAppModal,
  openCustomWebAppModal,
  openEditCustomWebApp,
  selectCustomWebAppIcon,
  submitCustomWebAppForm,
} from "../apps/custom-web-app-modal";
import { openAppInBrowser, openAppInPip, unloadAppTab } from "../apps/app-actions";
import { openWebAppAtUrl } from "../apps/web-app-view";
import {
  clearAppsSearch,
  refreshAppsRuntime,
  toggleAppsManageDrawer,
} from "../apps/apps-view";
import { epicPlay, epicStop, refreshEpicInstalled } from "../../core/epic-actions";
import { toggleFav } from "../../core/game-view";
import { SIDEBAR_GAME_SLOTS, toggleGamePin, updateSidebarGames } from "../../core/sidebar-games";
import { repaintGameActions } from "../drawer/drawer-view";
import {
  canNavBack,
  clearDiscordUnread,
  closeGamePage,
  navGoBack,
  pushNavHistory,
  replaceNavHistory,
  updateOfflineModeUi,
  updatePageHeader,
} from "../../core/nav";
import { refreshSidebarToggle, toggleSidebarDrawer } from "../../core/sidebar-layout";
import { closeAllModals, openEpicModal, render, scheduleRender } from "../../core/render";
import { S, applyTabSort, setTabSort } from "../../core/state";
import { toast } from "../../core/toast";
import { copyPcCheck, runPcCheck } from "../settings/pc-check";
import { handleAchievementGameAction } from "./handlers/ach-game-handlers";
import { saveCustomCss } from "../../core/custom-css";
import { applySurface } from "../../core/themes";
import { applyReduceEffects } from "../../core/effects";
import { setGameSceneEnabled } from "../../core/game-scene";
import type { EpicSort, EpicViewMode, View } from "../../core/types";
import {
  applyEosUpdate,
  checkEosUpdate,
  declineEosOverlay,
  refreshEosStatus,
  startEosInstall,
} from "../eos/eos-install";
import { openEpicLauncherDownload } from "../epic-launcher/epic-launcher-notice";
import { handleWindowResize, updateMaxIcon, appSetAutostart, appRestart } from "../../core/window";
import { localizeMessage, setLanguage, t as i18nT } from "../../i18n";
import {
  epicDetectEglGames,
  epicGetQueue,
  epicOpenFolderPath,
  epicSelectFolderDialog,
  epicSetAutoDesktopShortcut,
  epicSetGogComet,
  epicSetNetworkProfile,
  epicSetOfflineMode,
  epicSyncEglInstalled,
  controllerBridgeStart,
  controllerBridgeStop,
} from "../../epic";
import { bootEpic } from "../auth/auth-actions";
import { closeCollectionGallery, toggleCollectionGame, toggleCoverGame, updateColGamesListInPlace } from "../collections/collections-view";
import { gameStatusOf, setGameStatus, type GameStatus } from "../library/game-status";
import { hideGameIds, openHideGamesModal, unhideGameIds } from "../library/hide-games";
import { stopMediaService } from "../music/music-view";
import { youtubePipCloseService } from "../music/media-client";
import { consumeCollectionDragClick } from "../library/library-gallery-drag";
import { openHideAchievementsModal, unhideAchievement } from "../profile/hide-achievements";
import { clearAchievementHistory } from "../../core/achievement-history";
import { clearAchievementSummaryCache } from "../../core/achievement-cache";
import { moveAchievementShowcasePin, removeAchievementShowcasePin } from "../../core/achievement-showcase";
import {
  applyLibrarySearch,
  libraryFilteredList,
  libraryFiltersFavorites,
  jumpToLibraryLetter,
  refreshLibraryForStoreFilter,
  refreshLibraryResultsInPlace,
  repaintLibFilterPanel,
  resetCardChunk,
  resetLibraryForSplit,
  syncLibFilterUi,
  toggleLibFilterPanel,
  updateLibraryFilterInPlace,
} from "../library/library-view";
import { hydrateSplitGamePage, preloadSplitView } from "../library/library-split-loader";
import { closeLibraryMenus, consumePinnedChipDragClick, syncLibraryToolbar, toggleLibraryMenu, type LibraryMenu } from "../library/library-toolbar";
import { syncCollectionRailActive } from "../collections/collections-rail";
import { clearLibFilters, closeLibFilterPanel, toggleLibFilter } from "../library/library-filters";
import { clearReleaseCalendarSearch, closeReleaseCalendar, closeReleaseStores, isReleaseStoresOpen, openReleaseCalendar, openReleaseCalendarSearch, openReleaseCalendarWatchlist, openReleaseStores, refreshReleaseCalendar, setReleaseCalendarDay, setReleaseCalendarMonth, stepReleaseCalendarMonth, toggleReleaseFollow, toggleReleaseWatchlist } from "../library/release-calendar";
import { handleLibraryOptionAction, syncDensityControl, syncDensityMenu } from "../library/library-options";
import { loadSharedLibrary } from "../library/shared-library";
import { loadCompanionLibrary, syncRockstarOwned, syncUbisoftOwned, syncXboxOwned } from "../library/companion-library";
import { syncHltbLengths } from "../library/hltb-lengths";
import { battlenetDirectSetEnabled, companionBrand, companionGameAction, companionLink, companionOpenClient, companionSetCloseAfterPlay, companionUnlink, eaContentCancel, eaContentPlan, eaContentUninstall, eaContentVerify, eaDirectSetEnabled, eaLoginOpen, isTransientUbisoftError, rockstarDirectSetEnabled, rockstarLoginOpen, ubiDirectAdopt, ubiDirectCancel, ubiDirectCloudSaves, ubiDirectMove, ubiDirectRelease, ubiDirectSetEnabled, ubiDirectUpdateCheck, ubiDirectVerify, ubiOpenSaves, ubiSavePath, ubiStoreSignin, xboxDirectDownload, xboxDirectSetEnabled, xboxInstall, xboxInstallCancel, xboxLoginOpen, xboxOpenGamePass, xboxOpenServices, xboxOpenStore, xboxUninstall, type CloseAfterPlayStore, type CompanionStore } from "../../companion";
import { applyStoreFilter } from "../library/store-filter";
import { collectionMemberGames } from "../collections/collection-rule-facts";
import { allStoreSummaries, rebuildAllGamesMap, summaryOf } from "../../core/selectors";
import { isSmartCollection, smartCollection } from "../library/smart-collections";
import { switchAccount } from "../auth/account-switcher";
import { switchGogAccount } from "../auth/gog-account-switcher";
import { openPalette } from "../palette/palette";
import { setFullscreenMode, toggleFullscreenMode, updateFullscreenUi } from "../gamepad/fullscreen-mode";
import { closeCouchControls, closeCouchMenu, openCouchControls, openCouchMenu } from "../gamepad/couch-shell";
import { closeControllerKeyboard, controllerKeyboardPress } from "../gamepad/on-screen-keyboard";
import { prefetchProfileAchievements } from "../drawer/game-prefetch";
import { applyPresenceSettings } from "../presence/presence";
import { applyDiscordAccessStatus, discordAccessSet } from "../discord/discord-access";
import { appUpdateBlockedBy, appUpdateInstallBlocked, checkForAppUpdate, downloadAppUpdate, installAppUpdate, setAppAutoUpdate } from "../updates/update-manager";
import { closeStorageMenus } from "../storage/storage-view";
import { BATTLENET_ACCOUNT_URL, MAX_CUSTOM_STORES, addCustomStore, loadPlayerProfile, moveStoreOrder, openStore, openStoreClient, openStoreUrl, playerProfileStale, purgeStoreViews, removeCustomStore, resetStoreOrder, scrollStoreTabs, setStoreHidden, setStorePrewarm, setView, storePrewarmEnabled, storeEpicAssistantEnabled, setStoreEpicAssistant, storeSteamCurrencyEnabled, setStoreSteamCurrency, storeUrlFor, visibleHeaderStores } from "../store/store-view";
import { applyStoreIcon, closeStoreIconPicker, openStoreIconPicker, pickStoreIconFile, useStoreSiteIcon } from "../store/store-icon";
import {
  clearNotifications,
  closeNotifPanel,
  dismissNotification,
  markAllRead,
  openNotifPanel,
  renderNotificationPanel,
  selectNotifTab,
} from "../notifications/notifications";
import { loadIntegrationsView, loadControllerView, loadLaunchersView, loadSettingsView, refreshIgdbProxyProbe, handleSettingsAction, resetSettingsSearch, scheduleControllerBridgeRefresh, openSettingsDetail } from "../settings/settings-view";
import { loadCompatView } from "../settings/compat-view";
import { probeUbisoftClientDownloads } from "../downloads/downloads-view";
import { openInstallDialog, useUbiDirectInstall } from "../install/install-dialog";
import { closeManagePopup } from "../manage/manage-view";
import { loadNotesView, handleNotesAction } from "../notes/notes-view";
import { handleDrawerNotesAction } from "../notes/drawer-notes";
import { handleIgdbAction } from "./handlers/igdb-handlers";
import { ALL_PROFILE_STORES, enterProfile, profileGridCapacity, resetProfileCards, type StoreKind } from "../profile/profile-view";
import { takeProfileScreenshot } from "../profile/profile-screenshot";
import { loadExophase, saveExophaseEnabled, saveExophaseUsername } from "../profile/exophase-actions";
import { patchExophaseGamesGrid } from "../profile/exophase-view";
import { closeProfileBannerModal, openProfileBannerModal, resetProfileBanner, saveProfileBanner } from "../profile/profile-banner";
import { closeUnlocksModal, openUnlocksModal } from "../profile/profile-unlocks-modal";
import { closeChangelogModal, openChangelogModal } from "../changelog/changelog-view";
import { skipStartPanel } from "../onboarding/start-panel";
import { markTipSeen } from "../tips/contextual-hints";
import { closeFeedback, createFeedbackReport, openFeedback, openFeedbackFolder, openFeedbackIssue } from "../feedback/feedback-view";
import { closeAvatarModal, closeChangeNameModal, openAvatarFilePicker, openChangeNameModal, promptAvatarAction, removeCustomAvatar, saveProfileName } from "../profile/profile-avatar";

// Feature action handlers
import { handleAuthAction } from "./handlers/auth-handlers";
import { handleCloudBackupAction } from "./handlers/cloud-backup-handlers";
import { handleBackupsAction } from "../backups/backups-handlers";
import { handleArchiveAction, openArchiveForGame } from "../archive/archive-actions";
import { handleCollectionAction } from "./handlers/collection-handlers";
import { handleCoverAction } from "./handlers/cover-handlers";
import { handleMatchAction } from "./handlers/match-handlers";
import { handleEglRemovalAction } from "./handlers/egl-removal-handlers";
import { handleDownloadsAction } from "./handlers/downloads-handlers";
import { handleDrawerAction } from "./handlers/drawer-handlers";
import { handleGameCompatClick } from "../drawer/game-compat";
import { handleManageAction } from "./handlers/manage-handlers";
import { handleScreenshotAction } from "./handlers/screenshot-handlers";
import { handleScreenshotsPageAction } from "./handlers/screenshots-page-handlers";
import { handleScreenshotEditorAction } from "../screenshots/screenshot-editor";
import { handleSteamAction } from "./handlers/steam-handlers";
import { handleCustomGamesAction } from "./handlers/custom-games-handlers";
import { handleLibraryFeatureAction } from "./handlers/library-handlers";

type StoreExtensionState = Record<string, { id: string; name: string; version: string; installed: boolean; enabled: boolean; sizeBytes: number }>;

/** Enables or disables a real extension; the next store view loads the change. */
function toggleStoreExtension(id: "steamdb" | "augmented_steam"): void {
  if (!isTauri) return;
  const ext = id === "steamdb" ? S.storeExtensionsState?.steamdb : S.storeExtensionsState?.augmentedSteam;
  if (!ext?.installed) return;
  invoke<StoreExtensionState>("set_store_extension_enabled", { id, enabled: !ext.enabled })
    .then((state) => {
      S.storeExtensionsState = state;
      render();
    })
    .catch((e: unknown) => toast(String(e), "err"));
}

/**
 * Battle.net owns its list on the account page, and that page is the only
 * place it can be read from. Opening it imports the list; when the app has no
 * web session left, the page asks for a sign-in first.
 */
function openBattleNetAccountPage(): void {
  void invoke("companion_hide_login").catch(() => {});
  S.activeStore = "battlenet";
  pushNavHistory({ view: "store" });
  void invoke("destroy_store_view")
    .catch(() => {})
    .then(() => openStoreUrl(BATTLENET_ACCOUNT_URL, "store"));
}

/**
 * A page switched off in Settings must not stay on screen. Media pages fall
 * back to the app shelf; the other app pages do the same.
 */
function leaveDisabledPage(): void {
  const media = mediaSourceOfView(S.view);
  if (media && !mediaPageVisible(media)) {
    setView("apps");
    replaceNavHistory({ view: "apps" });
    return;
  }
  const webApp = isWebAppId(S.view) ? S.view : null;
  if (webApp && !webAppPageVisible(webApp)) {
    setView("apps");
    replaceNavHistory({ view: "apps" });
    return;
  }
  if (S.view === "discord" && !discordPageVisible()) {
    setView("apps");
    replaceNavHistory({ view: "apps" });
  } else if (S.view === "notes" && !notesSidebarVisible()) {
    setView("apps");
    replaceNavHistory({ view: "apps" });
  } else if (S.view === "screenshots" && !screenshotsSidebarVisible()) {
    setView("apps");
    replaceNavHistory({ view: "apps" });
  }
}

/** Keeps the last page, then closes the child when its Settings switch goes off. */
function destroyWebApp(service: WebAppId): void {
  void invoke<string | null>("web_app_current_url", { service })
    .then((url) => rememberWebAppUrl(service, url))
    .catch(() => undefined)
    .finally(() => {
      // A quick off/on toggle must not close the page the reader just re-enabled.
      if (!webAppPageVisible(service)) {
        void invoke("web_app_destroy", { service }).catch(() => undefined);
      }
    });
}

document.addEventListener("click", (e) => {
  const targetEl = e.target as HTMLElement;

  // Close the one open library toolbar/header menu when clicking outside its owner.
  if (S.libOpenMenu && !targetEl.closest("[data-lib-menu-root]")) closeLibraryMenus();
  // Native details popovers (rail creation menu) close on outside clicks.
  document.querySelectorAll<HTMLDetailsElement>(".col-rail-create[open]").forEach((el) => {
    if (!targetEl.closest(".col-rail-create")) el.open = false;
  });

  // Close the game page store dropdown when clicking outside it.
  if (S.isGameMoreMenuOpen && !targetEl.closest(".gp-more-wrap")) {
    S.isGameMoreMenuOpen = false;
    document.getElementById("game-more-menu")?.classList.remove("show");
  }
  if (S.isVersionDropdownOpen && !targetEl.closest(".gp-version-dropdown")) {
    S.isVersionDropdownOpen = false;
    document.getElementById("version-dropdown-menu")?.classList.remove("show");
    document.querySelector<HTMLElement>(".gp-version-trigger")?.setAttribute("aria-expanded", "false");
  }

  // Close the storage manager comboboxes when clicking outside them.
  closeStorageMenus(targetEl);

  // Marker palette closes when clicking outside it.
  if (S.isMarkerPaletteOpen && !targetEl.closest(".col-marker-picker-container")) {
    S.isMarkerPaletteOpen = false;
    const pal = document.getElementById("col-marker-palette");
    if (pal) pal.classList.remove("open");
  }

  // Cover pin button check before gameItem check
  const coverPin = targetEl.closest<HTMLElement>(".col-cover-pin-btn");
  if (coverPin) {
    const app = coverPin.dataset.app;
    if (app) toggleCoverGame(app);
    return;
  }

  // In-modal game/collection selection.
  const gameItem = targetEl.closest<HTMLElement>(".col-game-item");
  if (gameItem) {
    const appName = gameItem.dataset.app;
    const colId = gameItem.dataset.colId;

    if (appName) {
      toggleCollectionGame(appName, gameItem);
      return;
    } else if (colId) {
      const nowChecked = !S.gameColModalSelectedCols.has(colId);
      if (nowChecked) S.gameColModalSelectedCols.add(colId);
      else S.gameColModalSelectedCols.delete(colId);

      gameItem.classList.toggle("selected", nowChecked);
      const customCb = gameItem.querySelector(".col-custom-cb");
      if (customCb) customCb.classList.toggle("checked", nowChecked);
      return;
    }
  }

  // Capture the target before any re-render detaches it from the DOM.
  const t = targetEl.closest<HTMLElement>("[data-act], [data-view]");

  // Couch surfaces close before the action they carry runs. The map transition
  // is the exception: it replaces the menu and keeps the store parking hold.
  if (targetEl.closest("#couch-root .couch-menu-layer, #couch-root .couch-controls-layer")) {
    const couchAct = t?.dataset.act;
    if (couchAct === "open-couch-controls") {
      // openCouchControls replaces the menu and keeps the store hold.
    } else if (couchAct === "close-couch-controls") {
      closeCouchControls();
    } else if (couchAct === "close-couch-menu") {
      closeCouchMenu();
    } else if (t?.dataset.view || couchAct) {
      closeCouchMenu();
      closeCouchControls();
    }
  }

  // Close the notification dropdown when clicking anywhere outside it.
  if (S.notifOpen && !targetEl.closest("#notif-root") && !targetEl.closest('[data-act="toggle-notifications"]')) {
    closeNotifPanel();
  }

  if (!t) return;

  if (t.dataset.view) {
    closeLibraryMenus();
    const targetView = t.dataset.view as View;
    // Re-clicking Library while it is already on screen must not rebuild it: a
    // full render re-requests every cover and drops the scroll position. The
    // Split pane's embedded game page is part of the workspace, so leave it
    // mounted instead of closing and remounting it (which resets tab and scroll).
    if (targetView === "library" && S.view === "library") {
      if (isGameOverlayOpen()) {
        closeGamePage();
        closeAllModals();
      } else {
        // In Split the embedded game page is part of the workspace; dismiss
        // any open dialog without tearing that pane down and remounting it.
        closeAllModals({ keepSplitGame: true });
      }
      hydrateSplitGamePage();
      return;
    }
    // A game page belongs to the page it was opened from: close it through the
    // back stack so the history cursor lands there, not on a page that is gone.
    if (isGameOverlayOpen()) closeGamePage();
    closeAllModals();
    if (targetView === "discord") clearDiscordUnread();
    const settingsSection = targetView === "settings"
      ? ((t.dataset.settingsSection as import("../../core/types").SettingsSection | undefined) || "account")
      : undefined;
    if (settingsSection) {
      S.settingsSection = settingsSection;
      // A deep link into a section leaves the search, otherwise the panel keeps
      // showing the last query's results.
      resetSettingsSearch();
    }
    if (targetView === "settings" && t.dataset.settingsDetail) {
      openSettingsDetail(t.dataset.settingsDetail);
    }
    setView(targetView);
    pushNavHistory({ view: targetView, settingsSection });
    const openedApp = appForView(targetView);
    if (openedApp) rememberRecentApp(openedApp.id);
    if (S.view === "library") void bootEpic();
    if (S.view === "profile") {
      // A fresh entry always lands on the combined profile, unfiltered.
      enterProfile();
      // Steam rows that never reached this PC (uninstalled games, private
      // stats) have no bulk summary; warm them in the background.
      prefetchProfileAchievements();
      // `loadPlayerProfile` paints the loading state itself, so the router must
      // not paint a second copy of the same page. A click during the boot check
      // can still be signed in; the backend owns the real session check and a
      // signed-out answer is not a page error. An aged snapshot is refreshed
      // (bypassing the backend's disk cache) so Epic rows, trophies and XP do
      // not stay frozen for the whole session.
      if ((S.epicAccount || S.epicPhase === "checking") && playerProfileStale() && !S.profileLoading) {
        // Offline mode may still read the backend's disk cache, but it must not
        // ask for a forced network refresh of an old snapshot.
        void loadPlayerProfile(Boolean(S.playerProfileData) && !isOffline());
      } else {
        render();
      }
      return;
    }
    if (S.view === "downloads") {
      render();
      probeUbisoftClientDownloads();
      void epicGetQueue().then((q) => {
        S.dlQueueStatus = q;
        render();
      }).catch(() => {});
      return;
    }
    if (S.view === "settings") {
      render();
      void loadSettingsView();
      return;
    }
    if (S.view === "notes") {
      // `loadNotesView` paints after the list lands. Painting the spinner here
      // first added a full-page render that the real content replaced moments
      // later.
      void loadNotesView();
      return;
    }
    render();
    return;
  }

  const act = t.dataset.act;
  const id = t.dataset.id;

  // Any action click dismisses the one open library menu, except the controls
  // inside a popover that stays open while adjusting its values.
  const keepMenuActs = new Set(["toggle-lib-menu", "source-filter", "lib-view-mode", "cover-size-set", "list-density-set"]);
  if (S.libOpenMenu && act && !keepMenuActs.has(act)) closeLibraryMenus();
  if (act) {
    document.querySelectorAll<HTMLDetailsElement>(".col-rail-create[open]").forEach((el) => {
      el.open = false;
    });
  }

  // Dialog containers carry this marker so a click on their body never closes
  // the modal they live in. Handle it before any domain handler.
  if (act === "prevent-modal-close") return;
  // The couch app action sheet closes the sheet first; the feature listener
  // (data-webapp / data-music / data-discord-act) owns the real action.
  if (act === "couch-app-action") return;

  if (act === "archive-open-for-game" && id) {
    openArchiveForGame(id);
    closeAllModals();
    S.settingsSection = "archive";
    if (S.view !== "settings") setView("settings");
    pushNavHistory({ view: "settings", settingsSection: "archive" });
    render();
    return;
  }

  // The shared confirm dialog answers here, before any domain handler.
  if (act === "confirm-yes") {
    answerConfirm(true);
    return;
  }
  if (act === "confirm-cancel") {
    answerConfirm(false);
    return;
  }
  if (act === "choice-pick") {
    answerChoice(t.dataset.value || "");
    return;
  }
  if (act === "choice-cancel") {
    answerChoice(null);
    return;
  }
  if (act === "password-confirm") {
    answerPassword();
    return;
  }
  if (act === "password-cancel") {
    cancelPassword();
    return;
  }
  if (act === "text-confirm") {
    answerText();
    return;
  }
  if (act === "text-cancel") {
    cancelText();
    return;
  }
  if (act === "restore-preview-confirm") {
    answerRestorePreview(true);
    return;
  }
  if (act === "restore-preview-cancel") {
    answerRestorePreview(false);
    return;
  }
  if (handleFinishAction(act ?? "")) return;

  // Delegate to domain action handlers
  if (handleLibraryOptionAction(act, t)) return;
  if (handleLibraryFeatureAction(act, t, id, targetEl)) return;
  if (handleSettingsAction(act, t, targetEl)) return;
  if (handleNotesAction(act, t)) return;
  if (handleDrawerNotesAction(act, t)) return;
  if (handleIgdbAction(act, t)) return;
  if (handleAuthAction(act, t, id)) return;
  if (handleCloudBackupAction(act, t, id, targetEl)) return;
  if (handleBackupsAction(act, t, id)) return;
  if (handleArchiveAction(act, id, t)) return;
  if (handleCoverAction(act, t, id, targetEl)) return;
  if (handleMatchAction(act, t, id, targetEl)) return;
  if (handleEglRemovalAction(act, t, id, targetEl)) return;
  if (handleCollectionAction(act, t, id, targetEl)) return;
  if (handleDownloadsAction(act, t, id, targetEl)) return;
  if (handleManageAction(act, t, id, targetEl)) return;
  if (handleGameCompatClick(act, t)) return;
  if (handleDrawerAction(act, t, id, targetEl)) return;
  if (handleScreenshotAction(act, t, id, targetEl)) return;
  if (handleScreenshotsPageAction(act, t, targetEl)) return;
  if (handleScreenshotEditorAction(act, t, targetEl)) return;
  if (handleSteamAction(act, t, id)) return;
  if (handleAchievementGameAction(act, t)) return;
  if (handleCustomGamesAction(act, id)) return;

  // Global Navigation & Modal Controls
  if (act === "close") {
    if (targetEl === t || t.matches(".hub-back-btn, .drawer-close, .mclose") || targetEl.closest(".hub-back-btn, .drawer-close, .mclose")) {
      closeGamePage();
    }
  } else if (act === "couch-app-back") {
    if (canNavBack()) {
      navGoBack();
    } else {
      setView("apps");
      pushNavHistory({ view: "apps" });
      render();
    }
  } else if (act === "page-back") {
    // The Split library's embedded game page is part of the workspace, not a
    // dismissible overlay: Back follows navigation history there instead of
    // closing a page the Split pane immediately mounts again.
    if (isGameOverlayOpen()) closeGamePage();
    else navGoBack();
  } else if (act === "goto-library") {
    pushNavHistory({ view: "library" });
    closeAllModals();
    setView("library");
    render();
  } else if (act === "toggle-sidebar") {
    toggleSidebarDrawer();
  } else if (act === "to-top") {
    viewEl.scrollTo({ top: 0, behavior: "smooth" });
  } else if (act === "open-store") {
    let store = t.dataset.store || S.activeStore;
    const firstVisible = visibleHeaderStores()[0] ?? "epic";
    if (!store || S.hiddenStores.has(store)) {
      store = firstVisible;
    }
    if (S.activeStore !== store) {
      S.activeStore = store;
      updatePageHeader();
    }
    pushNavHistory({ view: "store" });
    void openStore(store);
  } else if (act === "open-store-client") {
    void openStoreClient(S.activeStore).catch((e: unknown) => toast(localizeMessage(String(e)), "err"));
  } else if (act === "store-tabs-scroll") {
    const dir = Number(t.dataset.dir) || 1;
    scrollStoreTabs(dir);
  } else if (act === "open-changelog") {
    openChangelogModal();
  } else if (act === "open-feedback") {
    openFeedback();
  } else if (act === "feedback-close") {
    closeFeedback();
  } else if (act === "feedback-create") {
    void createFeedbackReport();
  } else if (act === "feedback-open-github") {
    openFeedbackIssue();
  } else if (act === "feedback-open-folder") {
    void openFeedbackFolder();
  } else if (act === "close-changelog-modal") {
    closeChangelogModal();
  } else if (act === "start-skip") {
    skipStartPanel();
    render();
  } else if (act === "tips-clear-search") {
    const input = document.getElementById("tips-search") as HTMLInputElement | null;
    if (input) {
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
    }
  } else if (act === "tip-hint-dismiss") {
    markTipSeen(t.dataset.tip || "");
    t.closest(".tip-hint")?.remove();
  } else if (act === "tip-hint-open") {
    markTipSeen(t.dataset.tip || "");
    t.closest(".tip-hint")?.remove();
    setView("tips");
    pushNavHistory({ view: "tips" });
    render();
  } else if (act === "changelog-backdrop") {
    if (targetEl === t) closeChangelogModal();
  } else if (act === "toggle-notifications") {
    if (S.notifOpen) closeNotifPanel();
    else openNotifPanel();
  } else if (act === "notif-clear") {
    if (S.notifications.some((n) => n.action === "install-eos")) declineEosOverlay();
    clearNotifications();
    renderNotificationPanel();
  } else if (act === "notif-tab" && id) {
    selectNotifTab(id);
  } else if (act === "notif-read-all") {
    markAllRead();
    renderNotificationPanel();
  } else if (act === "notif-dismiss" && id) {
    const note = S.notifications.find((n) => n.id === id);
    if (note?.action === "install-eos") declineEosOverlay();
    dismissNotification(id);
    renderNotificationPanel();
  } else if (act === "notif-open" && id) {
    closeNotifPanel();
    openEpicModal(id);
  } else if (act === "profile-change-avatar") {
    // The header avatar edits the selected profile's own photo (combined = global).
    promptAvatarAction(t.dataset.key || undefined, t.dataset.name || undefined);
  } else if (act === "profile-change-name") {
    openChangeNameModal();
  } else if (act === "profile-name-modal-close") {
    closeChangeNameModal();
  } else if (act === "profile-name-modal-save") {
    const input = document.getElementById("profile-name-input") as HTMLInputElement | null;
    saveProfileName(input ? input.value : "");
  } else if (act === "avatar-modal-close") {
    closeAvatarModal();
  } else if (act === "avatar-modal-remove" && id) {
    removeCustomAvatar(id);
  } else if (act === "avatar-modal-upload" && id) {
    openAvatarFilePicker(id);
  } else if (act === "refresh-profile") {
    // The person asked for the refresh: show the button and skeleton state.
    void loadPlayerProfile(true, false, true);
  } else if (act === "open-hide-achievements") {
    openHideAchievementsModal();
  } else if (act === "profile-toggle-hidden") {
    S.profileShowHidden = !S.profileShowHidden;
    resetProfileCards();
    render();
  } else if (act === "unhide-achievement" && id) {
    unhideAchievement(id);
  } else if (act === "clear-ach-history") {
    void askConfirm({
      title: i18nT("profile.unlocksClearTitle"),
      body: i18nT("profile.unlocksClearBody"),
      confirm: i18nT("common.delete"),
      cancel: i18nT("common.cancel"),
    }).then((ok) => {
      if (!ok) return;
      clearAchievementHistory();
      closeUnlocksModal();
      render();
    });
  } else if (act === "open-unlocks-modal" || act === "profile-unlocks-more") {
    // The strip knows its scope (a store chip or one account); the modal must
    // open on the same unlocks instead of falling back to the last store chip.
    const scope = t.dataset.scope;
    openUnlocksModal(
      scope === "all" || (scope && ALL_PROFILE_STORES.includes(scope as StoreKind))
        ? (scope as "all" | StoreKind)
        : undefined,
    );
  } else if (act === "profile-unlocks-close") {
    closeUnlocksModal();
  } else if (act === "unpin-ach" && t.dataset.key) {
    removeAchievementShowcasePin(t.dataset.key);
    render();
  } else if (act === "move-pin-ach" && t.dataset.key) {
    const dir = Number(t.dataset.dir) < 0 ? -1 : 1;
    if (moveAchievementShowcasePin(t.dataset.key, dir)) render();
  } else if (act === "open-pinned-achievement" && id) {
    closeUnlocksModal();
    const achievement = t.dataset.ach || "";
    openEpicModal(id, true);
    if (achievement) {
      S.achDetail = achievement;
      // The tab click owns the active tab strip and the content repaint; the
      // detail was set first so the achievements tab opens on that card.
      document.querySelector<HTMLElement>('.drawer-tab[data-tab="achievements"]')?.click();
    }
  } else if (act === "profile-activity-range" && (t.dataset.val === "7d" || t.dataset.val === "30d")) {
    S.profileActivityRange = t.dataset.val;
    localStorage.setItem(PROFILE_ACTIVITY_RANGE_KEY, S.profileActivityRange);
    render();
  } else if (act === "profile-account" && t.dataset.key) {
    // Profile header account selector: switch which account's stats are shown.
    S.profileAccount = t.dataset.key === "overview" ? null : t.dataset.key;
    S.profileFilter = "all";
    S.profileShowHidden = false;
    resetProfileCards();
    render();
  } else if (act === "profile-tab") {
    const tab = t.dataset.val;
    if (
      (tab === "launcher" || (tab === "exophase" && S.exophaseEnabled)) &&
      tab !== S.profileTab
    ) {
      S.profileTab = tab;
      render();
      if (tab === "exophase") void loadExophase();
    }
  } else if (act === "exophase-enabled") {
    void saveExophaseEnabled((t as HTMLInputElement).checked).catch((error) =>
      toast(String(error), "err"),
    );
  } else if (act === "exophase-refresh") {
    void loadExophase(true);
  } else if (act === "copy-exophase-url" && t.dataset.url) {
    const url = t.dataset.url;
    const write = navigator.clipboard?.writeText
      ? navigator.clipboard.writeText(url)
      : new Promise<void>((resolve, reject) => {
          const el = document.createElement("textarea");
          try {
            el.value = url;
            el.style.position = "fixed";
            el.style.opacity = "0";
            document.body.appendChild(el);
            el.select();
            const ok = document.execCommand("copy");
            if (ok) resolve();
            else reject(new Error("Copy command failed"));
          } catch (e) {
            reject(e);
          } finally {
            el.remove();
          }
        });
    void write
      .then(() => toast(i18nT("profile.exophaseCopied"), "ok"))
      .catch(() => toast(i18nT("ss.copyFailed"), "err"));
  } else if (act === "profile-exophase-connect") {
    const input = document.getElementById("profile-exophase-quick-input") as HTMLInputElement | null;
    const username = input?.value.trim() ?? "";
    if (!username) {
      toast(i18nT("profile.exophaseErrNotFound"), "err");
      input?.focus();
      return;
    }
    void saveExophaseUsername(username)
      .then((status) => {
        S.exophaseConfigured = status.configured;
        S.exophaseUsername = status.username;
        toast(i18nT(status.configured ? "settings.exophaseSaved" : "settings.exophaseCleared"), "ok");
        if (status.configured) {
          void loadExophase(true);
        } else {
          render();
        }
      })
      .catch((error) => toast(String(error), "err"));
  } else if (act === "exophase-service" && t.dataset.val) {
    S.exophaseService = t.dataset.val;
    S.exophaseGameCount = 60;
    render();
  } else if (act === "exophase-show-more") {
    S.exophaseGameCount = (S.exophaseGameCount || 60) + 60;
    patchExophaseGamesGrid();
  } else if (act === "exophase-search-clear") {
    S.exophaseSearchQuery = "";
    S.exophaseGameCount = 60;
    const input = document.getElementById("exophase-search") as HTMLInputElement | null;
    if (input) {
      input.value = "";
      input.focus();
    }
    const clearBtn = document.getElementById("exophase-search-clear-btn");
    if (clearBtn) clearBtn.hidden = true;
    patchExophaseGamesGrid();
  } else if (act === "profile-filter" && t.dataset.val) {
    S.profileFilter = t.dataset.val as typeof S.profileFilter;
    S.profileShowHidden = false;
    resetProfileCards();
    render();
  } else if (act === "profile-store" && t.dataset.val) {
    const store = t.dataset.val;
    if (store === "all" || ALL_PROFILE_STORES.includes(store as StoreKind)) {
      S.profileStore = store as typeof S.profileStore;
      S.profileAccount = "overview";
      S.profileFilter = "all";
      S.profileShowHidden = false;
      resetProfileCards();
      render();
    }
  } else if (act === "profile-reset-filters") {
    S.profileFilter = "all";
    S.profileShowHidden = false;
    S.profileSearchQuery = "";
    resetProfileCards();
    render();
  } else if (act === "profile-show-more") {
    S.profileCardCount = (S.profileCardCount || profileGridCapacity(5)) + profileGridCapacity(5);
    render();
  } else if (act === "take-profile-screenshot") {
    void takeProfileScreenshot();
  } else if (act === "profile-search-clear") {
    S.profileSearchQuery = "";
    resetProfileCards();
    render();
    const searchInput = document.getElementById("profile-search") as HTMLInputElement | null;
    if (searchInput) searchInput.focus();
  } else if (act === "profile-view-mode" && t.dataset.val) {
    const mode = t.dataset.val as "grid" | "list";
    if ((mode === "grid" || mode === "list") && mode !== S.profileViewMode) {
      S.profileViewMode = mode;
      localStorage.setItem(PROFILE_VIEW_MODE_KEY, mode);
      render();
    }
  } else if (act === "open-game-from-profile") {
    const appId = t.dataset.id || (t.closest("[data-id]") as HTMLElement)?.dataset.id;
    const openTab = t.dataset.tab || (t.closest("[data-tab]") as HTMLElement)?.dataset.tab;
    if (appId) {
      openEpicModal(appId, true);
      if (openTab === "achievements") {
        document.querySelector<HTMLElement>('.drawer-tab[data-tab="achievements"]')?.click();
      }
    }
  } else if (act === "profile-change-banner") {
    const scope = t.dataset.scope || (t.closest("[data-scope]") as HTMLElement)?.dataset.scope || "all";
    const label = t.dataset.label || (t.closest("[data-label]") as HTMLElement)?.dataset.label || "";
    openProfileBannerModal(scope, label);
  } else if (act === "profile-banner-close") {
    closeProfileBannerModal();
  } else if (act === "profile-banner-select") {
    const scope = t.dataset.scope || (t.closest("[data-scope]") as HTMLElement)?.dataset.scope || "all";
    const app = t.dataset.app || (t.closest("[data-app]") as HTMLElement)?.dataset.app || "";
    if (app) saveProfileBanner(scope, app);
  } else if (act === "profile-banner-reset") {
    const scope = t.dataset.scope || (t.closest("[data-scope]") as HTMLElement)?.dataset.scope || "all";
    resetProfileBanner(scope);
  } else if (act === "toggle-lib-menu" && t.dataset.menu) {
    const menu = t.dataset.menu as LibraryMenu;
    toggleLibraryMenu(menu);
    if (S.libOpenMenu === "view") {
      // Warm the Split chunk as the View menu opens so the first switch is instant.
      void preloadSplitView();
      syncDensityMenu();
    }
    if (S.libOpenMenu && !document.querySelector(".sort-dropdown-menu.show, #lib-add-menu.show")) render();
  } else if (act === "source-filter" && t.dataset.val) {
    if (applyStoreFilter(t.dataset.val) && !refreshLibraryForStoreFilter()) render();
  } else if (act === "open-release-calendar") {
    openReleaseCalendar();
  } else if (act === "open-release-calendar-search" && (t.dataset.query || t.dataset.id)) {
    closeNotifPanel();
    openReleaseCalendarSearch(t.dataset.query || t.dataset.id || "");
  } else if (act === "open-release-watchlist") {
    openReleaseCalendarWatchlist();
  } else if (act === "release-calendar-close") {
    if (isReleaseStoresOpen() && !t.classList.contains("manage-head-close")) closeReleaseStores();
    else closeReleaseCalendar();
  } else if (act === "release-calendar-month" && t.dataset.year && t.dataset.month) {
    setReleaseCalendarMonth(Number(t.dataset.year), Number(t.dataset.month));
  } else if (act === "release-calendar-day" && t.dataset.day !== undefined) {
    setReleaseCalendarDay(Number(t.dataset.day));
  } else if (act === "release-calendar-prev") {
    stepReleaseCalendarMonth(-1);
  } else if (act === "release-calendar-next") {
    stepReleaseCalendarMonth(1);
  } else if (act === "release-stores" && id) {
    openReleaseStores(Number(id), t);
  } else if (act === "release-stores-close") {
    closeReleaseStores();
  } else if (act === "release-calendar-refresh") {
    refreshReleaseCalendar();
  } else if (act === "release-calendar-search-clear") {
    clearReleaseCalendarSearch();
  } else if (act === "release-calendar-watch") {
    toggleReleaseWatchlist();
  } else if (act === "release-follow" && id) {
    toggleReleaseFollow(Number(id));
  } else if (act === "lib-alpha-jump") {
    jumpToLibraryLetter(Number(t.dataset.index), false, t.dataset.letter);
  } else if (act === "toggle-lib-filters") {
    toggleLibFilterPanel();
  } else if (act === "lib-filter-close") {
    closeLibFilterPanel();
  } else if (act === "lib-filter-clear") {
    clearLibFilters();
    if (!refreshLibraryForStoreFilter() && !refreshLibraryResultsInPlace()) render();
    repaintLibFilterPanel();
  } else if (act === "lib-filter-toggle") {
    const group = t.dataset.group as keyof typeof S.libFilters | undefined;
    const value = t.dataset.value;
    if (group && value && toggleLibFilter(group, value)) {
      if (!refreshLibraryForStoreFilter() && !refreshLibraryResultsInPlace()) render();
      repaintLibFilterPanel();
    }
  } else if (act === "select-col-filter") {
    if (consumePinnedChipDragClick() || consumeCollectionDragClick()) return;
    const colId = t.dataset.colId;
    closeCollectionGallery();
    const hadOverlay = isGameOverlayOpen();
    if (hadOverlay) closeGamePage();
    const nextCol = (!colId || colId === "none" || colId === "all") ? null : colId;
    if (S.view === "library" && !hadOverlay && S.activeCollectionId === nextCol && S.epicFilter === "all") {
      // Radio semantics: re-picking the active row only dismisses an open drawer.
      syncCollectionRailActive();
      return;
    }
    S.activeCollectionId = nextCol;
    S.epicFilter = "all";
    applyTabSort();
    syncHltbLengths();
    // The overview and Ctrl+K palette also open from other pages; picking a collection lands in the library.
    if (S.view !== "library") {
      setView("library");
      resetCardChunk();
      render();
    } else if (!updateLibraryFilterInPlace()) {
      resetCardChunk();
      render();
    }
  } else if (act === "lib-quick-view" && (t.dataset.quickView === "all" || t.dataset.quickView === "installed" || t.dataset.quickView === "fav")) {
    const view = t.dataset.quickView;
    const prevCol = S.activeCollectionId;
    let nextCol: string | null = prevCol;
    let nextFilter = S.epicFilter;
    if (view === "all") {
      nextCol = null;
      nextFilter = "all";
    } else if (view === "installed") {
      nextCol = null;
      nextFilter = "installed";
    } else {
      nextCol = "fav";
      nextFilter = "all";
    }
    // Radio semantics: clicking the already active quick view is a no-op.
    if (nextCol === prevCol && nextFilter === S.epicFilter) {
      syncCollectionRailActive();
      return;
    }
    const hadCustomCol = prevCol !== null && prevCol !== "all" && prevCol !== "fav";
    S.activeCollectionId = nextCol;
    S.epicFilter = nextFilter;
    applyTabSort();
    syncHltbLengths();
    const hasCustomCol = S.activeCollectionId !== null && S.activeCollectionId !== "all" && S.activeCollectionId !== "fav";
    if (hadCustomCol !== hasCustomCol || !updateLibraryFilterInPlace()) {
      resetCardChunk();
      render();
    }
  } else if (act === "quick-tab" && t.dataset.tab) {
    const tab = t.dataset.tab;
    const hadCustomCol = S.activeCollectionId !== null && S.activeCollectionId !== "all" && S.activeCollectionId !== "fav";
    if (tab === "all") {
      S.activeCollectionId = null;
      S.epicFilter = "all";
    } else if (tab === "installed") {
      S.activeCollectionId = null;
      S.epicFilter = S.epicFilter === "installed" ? "all" : "installed";
    } else if (tab === "fav") {
      S.activeCollectionId = "fav";
      S.epicFilter = "all";
    } else if (tab === "platinum") {
      S.activeCollectionId = null;
      S.epicFilter = S.epicFilter === "platinum" ? "all" : "platinum";
    } else if (tab === "collection") {
      if (consumeCollectionDragClick()) return;
      const colId = t.dataset.colId;
      if (!colId) return;
      S.activeCollectionId = colId;
      S.epicFilter = "all";
    }
    // Each tab keeps its own order: the one it remembers applies on arrival.
    applyTabSort();
    syncHltbLengths();
    const hasCustomCol = S.activeCollectionId !== null && S.activeCollectionId !== "all" && S.activeCollectionId !== "fav";
    if (hadCustomCol !== hasCustomCol || !updateLibraryFilterInPlace()) {
      resetCardChunk();
      render();
    }
  } else if (act === "select-sort") {
    const sortVal = t.dataset.sort as EpicSort;
    if (sortVal && sortVal !== S.epicSort) {
      setTabSort(sortVal);
      resetCardChunk();
      render();
    }
    // A story-length sort fills the rest of the shelf in the background.
    syncHltbLengths();
  } else if (act === "open-palette") {
    openPalette();
  } else if (act === "toggle-fullscreen-mode") {
    void toggleFullscreenMode();
  } else if (act === "open-couch-menu") {
    openCouchMenu();
  } else if (act === "close-couch-menu") {
    closeCouchMenu();
  } else if (act === "open-couch-controls") {
    openCouchControls(t.dataset.returnMenu === "1");
  } else if (act === "close-couch-controls") {
    closeCouchControls();
  } else if (act === "close-controller-keyboard") {
    closeControllerKeyboard();
  } else if (act === "couch-key" && t.dataset.key) {
    controllerKeyboardPress(t.dataset.key);
  } else if (act === "toggle-fullscreen-swap-ab") {
    S.fullscreenSwapAB = !S.fullscreenSwapAB;
    localStorage.setItem(FULLSCREEN_SWAP_AB_KEY, String(S.fullscreenSwapAB));
    render();
  } else if (act === "toggle-fullscreen-haptics") {
    S.fullscreenHaptics = !S.fullscreenHaptics;
    localStorage.setItem(FULLSCREEN_HAPTICS_KEY, String(S.fullscreenHaptics));
    render();
  } else if (act === "toggle-fullscreen-keyboard") {
    S.fullscreenKeyboard = !S.fullscreenKeyboard;
    localStorage.setItem(FULLSCREEN_KEYBOARD_KEY, String(S.fullscreenKeyboard));
    if (!S.fullscreenKeyboard) closeControllerKeyboard();
    render();
  } else if (act === "toggle-fullscreen-hints") {
    S.fullscreenHints = !S.fullscreenHints;
    localStorage.setItem(FULLSCREEN_HINTS_KEY, String(S.fullscreenHints));
    render();
  } else if (act === "open-overlay") {
    void invoke("overlay_show");
  } else if (act === "lib-clear-search") {
    applyLibrarySearch("");
    document.getElementById("lib-search-input")?.focus();
  } else if (act === "lib-random-game") {
    const list = libraryFilteredList();
    if (list.length > 0) {
      const pick = list[Math.floor(Math.random() * list.length)];
      openEpicModal(pick.appName);
    }
  } else if (act === "col-play-random") {
    const colId = t.dataset.colId || S.activeCollectionId;
    let list: ReturnType<typeof summaryOf>[] = [];
    if (colId && isSmartCollection(colId)) {
      const smart = smartCollection(colId);
      list = allStoreSummaries().filter((s) => smart?.test(s));
    } else if (colId && colId !== "all" && colId !== "fav") {
      const col = S.epicCollections.find((c) => c.id === colId);
      if (col) {
        list = collectionMemberGames(col)
          .map((name) => summaryOf(name))
          .filter((s): s is NonNullable<ReturnType<typeof summaryOf>> => Boolean(s));
      }
    } else {
      list = libraryFilteredList();
    }
    if (list.length > 0) {
      closeCollectionGallery();
      const pick = list[Math.floor(Math.random() * list.length)];
      if (pick) openEpicModal(pick.appName);
    }
  } else if (act === "lib-view-mode") {
    const mode = t.dataset.val as EpicViewMode;
    if ((mode === "grid" || mode === "list" || mode === "split") && mode !== S.epicViewMode) {
      const embeddedOpen = S.epicViewMode === "split" && S.currentModalAppName !== null && isSplitGamePageOpen();
      // Split's tree is the navigation: open it on the whole library, never on
      // a collection lens or filter carried over from Grid/List.
      if (mode === "split") resetLibraryForSplit();
      S.epicViewMode = mode;
      localStorage.setItem("efxlve-view-mode", mode);
      document.querySelector(".lib-page")?.classList.toggle("is-split", mode === "split");
      // Leaving Split drops the embedded game page; grid/list must not inherit
      // an open game page state over a host that no longer exists.
      if (embeddedOpen && mode !== "split") closeModal();
      document.querySelectorAll<HTMLElement>("[data-act='lib-view-mode']").forEach((b) => {
        b.classList.toggle("active", b.dataset.val === mode);
      });
      // Only the results are rebuilt here; the View popover's density list and
      // trigger icon must switch from covers to rows (or hide in Split) in place.
      if (!refreshLibraryResultsInPlace()) render();
      else {
        syncDensityControl();
        syncLibraryToolbar();
        syncLibFilterUi();
      }
      syncCollectionRailActive();
    }
  } else if (act === "open-hide-games") {
    openHideGamesModal();
  } else if ((act === "open-external-url" || act === "open-critic-url") && t.dataset.url) {
    void openUrl(t.dataset.url);
  } else if (act === "open-game-tool-app" && isWebAppId(t.dataset.app) && t.dataset.url) {
    const app = t.dataset.app;
    const url = t.dataset.url;
    if (isTauri && webAppPageVisible(app)) {
      closeGamePage();
      if (!openWebAppAtUrl(app, url)) void openUrl(url);
    } else {
      void openUrl(url);
    }
  } else if (act === "hide-game" && id) {
    hideGameIds([id]);
  } else if (act === "unhide-game" && id) {
    unhideGameIds([id]);
  } else if (act === "unhide-selected") {
    const ids: string[] = [];
    document.querySelectorAll<HTMLInputElement>(".settings-hidden-list .selective-checkbox:checked").forEach((box) => {
      const rowId = box.closest<HTMLElement>("[data-hidden-row]")?.dataset.id;
      if (rowId) ids.push(rowId);
    });
    unhideGameIds(ids);
  } else if (act === "epic-fav" && id) {
    toggleFav(id);
    // A game removed from a favorites-only view must leave the grid now; on any
    // other tab the heart changes state without moving its card.
    if (libraryFiltersFavorites()) refreshLibraryResultsInPlace();
  } else if (act === "toggle-pinned-game" && id) {
    const result = toggleGamePin(id);
    if (result === "limit") {
      toast(i18nT("sidebar.pinLimit", { count: SIDEBAR_GAME_SLOTS }), "err");
    }
    updateSidebarGames();
    // The game page's More menu keeps the old Pin/Unpin label until its action
    // row is rebuilt; close it so the new sidebar row is not covered.
    S.isGameMoreMenuOpen = false;
    document.getElementById("game-more-menu")?.classList.remove("show");
    repaintGameActions(id);
  } else if (act === "epic-detail" && id) {
    openEpicModal(id);
  } else if (act === "companion-open" && id) {
    const store = id as CompanionStore;
    void companionOpenClient(store).catch((e: unknown) => toast(localizeMessage(String(e)), "err"));
  } else if (act === "companion-signin" || (act === "companion-link" && id === "battlenet")) {
    if (id === "ea" || id === "xbox" || id === "rockstar") {
      // These stores sign in through their own page/window; it closes itself
      // once the redirect comes back.
      const open = id === "ea" ? eaLoginOpen : id === "xbox" ? xboxLoginOpen : rockstarLoginOpen;
      const failure = id === "ea" ? "@t:accounts.eaLoginFailed" : id === "xbox" ? "@t:accounts.xboxLoginFailed" : "@t:accounts.rockstarLoginFailed";
      void open().catch((e: unknown) => {
        const raw = String(e);
        toast(raw.startsWith("@t:") ? i18nT(raw.slice(3)) : raw || i18nT(failure.slice(3)), "err");
      });
    } else if (id === "ubisoft") {
      // The store's own login call is what saves its cookie; the standalone
      // overlay page only imported the library and left the tab signed out.
      S.activeStore = "ubisoft";
      pushNavHistory({ view: "store" });
      void openStoreUrl(storeUrlFor("ubisoft"), "store")
        .then(() => ubiStoreSignin())
        .catch((e: unknown) => {
          const raw = String(e);
          toast(raw.startsWith("@t:") ? i18nT(raw.slice(3)) : raw, "err");
        });
    } else {
      // The login page is used once; the tab itself stays a store page.
      openBattleNetAccountPage();
    }
  } else if (act === "companion-link" && id) {
    const store = id as CompanionStore;
    if (S.companionBusy) return;
    S.companionBusy = store;
    render();
    void companionLink(store)
      .then(() => loadCompanionLibrary())
      .catch((e: unknown) => {
        const raw = String(e);
        toast(raw.startsWith("@t:") ? i18nT(raw.slice(3)) : raw, "err");
      })
      .finally(() => {
        S.companionBusy = "";
        render();
      });
  } else if (act === "companion-unlink" && id) {
    const store = id as CompanionStore;
    clearAchievementSummaryCache();
    void companionUnlink(store)
      .then(() => loadCompanionLibrary())
      .then(() => render())
      .catch((e: unknown) => toast(localizeMessage(String(e)), "err"));
  } else if (act === "companion-rescan") {
    // Re-reads the client's own files (installed set) and the imported catalog.
    void loadCompanionLibrary().then(() => {
      if (S.view === "settings" || S.view === "accounts") render();
    });
    if (t.dataset.id === "battlenet") {
      // A local scan cannot read Battle.net ownership: its account page is the
      // only source, and it imports itself once that page is open.
      openBattleNetAccountPage();
    }
    if (t.dataset.id === "xbox") {
      // The Store's owned list is read with a catalog call, not the disk scan.
      void syncXboxOwned();
    }
    if (t.dataset.id === "ubisoft") {
      // Rescan also asks Ubisoft for the owned catalog; a dead sealed ticket
      // flips the card to Sign In instead of keeping the stale list.
      void syncUbisoftOwned().then((changed) => {
        if (changed) void loadCompanionLibrary().then(() => {
          if (S.view === "settings" || S.view === "accounts") render();
        });
      });
    }
    if (t.dataset.id === "rockstar") {
      void syncRockstarOwned().then((changed) => {
        if (changed) void loadCompanionLibrary().then(() => {
          if (S.view === "settings" || S.view === "accounts") render();
        });
      });
    }
  } else if (act === "xbox-open-services") {
    // The player makes the change; the launcher never edits a privacy service.
    if (t.dataset.nid) dismissNotification(t.dataset.nid);
    closeNotifPanel();
    void xboxOpenServices().catch((e: unknown) => toast(String(e), "err"));
  } else if (act === "companion-install" && id) {
    const store = (t.dataset.store as CompanionStore) || "ubisoft";
    // Cards carry the composite key; the backend keys on the bare game id.
    const gameId = id.startsWith(`${store}::`) ? id.slice(store.length + 2) : id;
    // Xbox installs go through the Store hand-off, which reports when the
    // package lands. EA in direct mode downloads through the content service;
    // the dialog resolves the live package first and falls back to the EA App.
    const call = store === "xbox"
      ? S.xboxDirectEnabled
        ? xboxDirectDownload(gameId)
        : xboxInstall(gameId)
      : (store === "ea" && S.eaDirectEnabled) || (store === "ubisoft" && useUbiDirectInstall())
        ? openInstallDialog(id)
        : companionGameAction(store, gameId, "install");
    void call.catch((e: unknown) => toast(localizeMessage(String(e)), "err"));
  } else if (act === "xbox-install-cancel" && id) {
    void xboxInstallCancel(id).catch(() => {});
  } else if (act === "xbox-buy" && id) {
    // The Store page owns the purchase flow and the licence check.
    void xboxOpenStore(id).catch((e: unknown) => toast(String(e), "err"));
  } else if (act === "xbox-subscribe") {
    void xboxOpenGamePass().catch((e: unknown) => toast(String(e), "err"));
  } else if (act === "companion-uninstall" && id) {
    const store = (t.dataset.store as CompanionStore) || "ubisoft";
    const gameId = id.startsWith(`${store}::`) ? id.slice(store.length + 2) : id;
    const title = summaryOf(id)?.title || id;
    // Ask first: the client's own uninstaller then runs without this app in
    // the loop, so a stray click would be final.
    void askConfirm({
      title: i18nT("manage.uninstallTitle"),
      name: title,
      body: i18nT("confirm.uninstallBody"),
      confirm: i18nT("common.uninstall"),
      cancel: i18nT("common.cancel"),
    }).then((ok) => {
      if (!ok) return;
      if (store === "xbox") {
        void xboxUninstall(gameId)
          .then(() => {
            toast(i18nT("dl.uninstalled", { a1: title }), "ok");
            return loadCompanionLibrary();
          })
          .catch((e: unknown) => toast(localizeMessage(String(e)), "err"));
        return;
      }
      if (store === "ea") {
        void eaContentUninstall(gameId)
          .then(() => {
            toast(i18nT("ea.uninstalled"), "ok");
            return loadCompanionLibrary();
          })
          .catch((e: unknown) => toast(localizeMessage(String(e)), "err"));
        return;
      }
      void companionGameAction(store, gameId, "uninstall")
        .then((removed) => {
          toast(
            removed
              ? i18nT("dl.uninstalled", { a1: title })
              : i18nT("launchers.delegateOpened", { a1: companionBrand(store) }),
            "ok",
          );
          return loadCompanionLibrary();
        })
        .catch((e: unknown) => toast(localizeMessage(String(e)), "err"));
    });
  } else if (act === "ubi-direct-cancel" && id) {
    noteDownloadInterrupted();
    const productId = Number(id);
    if (productId) {
      void ubiDirectCancel(productId).catch((e: unknown) =>
        toast(localizeMessage(String(e)), "err"),
      );
    }
  } else if (act === "ea-content-cancel" && id) {
    noteDownloadInterrupted();
    void eaContentCancel(id).catch((e: unknown) =>
      toast(localizeMessage(String(e)), "err"),
    );
  } else if (act === "ea-content-check" && id) {
    const gameId = id.startsWith("ea::") ? id.slice(4) : id;
    const row = t.closest(".row");
    const status = row?.querySelector<HTMLElement>("[data-ea-content-status]");
    if (status) status.textContent = i18nT("manage.ubiUpdateChecking");
    void eaContentPlan(gameId)
      .then((plan) => {
        if (plan.eaac) {
          if (status) status.textContent = i18nT("ea.needClient");
          return;
        }
        if (plan.legacy && !plan.legacyInstallable) {
          if (status) status.textContent = i18nT("ea.legacyPackage");
          return;
        }
        if (plan.updateAvailable) {
          if (status) status.textContent = i18nT("manage.ubiUpdateAvailable");
          const actions = row?.querySelector(".row-actions");
          if (actions && !actions.querySelector("[data-act='ea-content-update']")) {
            actions.insertAdjacentHTML(
              "beforeend",
              `<button class="btn primary small" data-act="ea-content-update" data-id="${esc(gameId)}">${icon("download", 13)} ${i18nT("manage.ubiUpdateApply")}</button>`,
            );
          }
          return;
        }
        if (status) status.textContent = i18nT("manage.ubiUpToDate");
      })
      .catch((e: unknown) => {
        if (status) status.textContent = localizeMessage(String(e));
      });
  } else if (act === "ea-content-update" && id) {
    void openInstallDialog(`ea::${id}`);
  } else if (act === "ea-content-verify" && id) {
    const gameId = id.startsWith("ea::") ? id.slice(4) : id;
    const status = t
      .closest(".row")
      ?.querySelector<HTMLElement>("[data-ea-content-status]");
    if (status) status.textContent = i18nT("manage.verifying");
    toast(i18nT("manage.verifying"), "");
    void eaContentVerify(gameId, t.dataset.path || null)
      .then((report) => {
        const failed = report.missing + report.mismatched > 0;
        const text = failed ? i18nT("verify.problem") : i18nT("verify.successDetail");
        if (status) status.textContent = text;
        toast(text, failed ? "err" : "ok");
        if (failed) {
          if (report.eaac) {
            if (status) status.textContent = `${text} ${i18nT("ea.needClient")}`;
            return;
          }
          const actions = t.closest(".row")?.querySelector(".row-actions");
          if (actions && !actions.querySelector("[data-act='ea-content-update']")) {
            actions.insertAdjacentHTML(
              "beforeend",
              `<button class="btn primary small" data-act="ea-content-update" data-id="${esc(gameId)}">${icon("download", 13)} ${i18nT("manage.eaContentRepair")}</button>`,
            );
          }
        }
      })
      .catch((e: unknown) => {
        const text = localizeMessage(String(e));
        if (status) status.textContent = text;
        toast(text, "err");
      });
  } else if (act === "ubi-direct-verify") {
    const path = t.dataset.path || "";
    if (!path) return;
    toast(i18nT("manage.verifying"), "");
    void ubiDirectVerify(path, true)
      .then((report) => {
        const failed = report.missing + report.corrupt > 0 && report.repaired === 0;
        toast(
          failed ? i18nT("verify.problem") : i18nT("verify.successDetail"),
          failed ? "err" : "ok",
        );
        if (report.repaired > 0) void loadCompanionLibrary();
      })
      .catch((e: unknown) => toast(localizeMessage(String(e)), "err"));
  } else if (act === "ubi-open-saves") {
    const productId = Number((t.dataset.id || "").replace("ubisoft::", ""));
    if (productId > 0) {
      void ubiOpenSaves(productId, t.dataset.path || undefined, t.dataset.title || undefined).catch((e: unknown) =>
        toast(localizeMessage(String(e)), "err"),
      );
    }
  } else if (act === "ubi-direct-cloud-saves") {
    const path = t.dataset.path || "";
    if (!path) return;
    const button = t instanceof HTMLButtonElement ? t : null;
    if (button) button.disabled = true;
    toast(i18nT("manage.ubiImportSavesWorking"), "");
    void ubiDirectCloudSaves(path)
      .then((count) => {
        toast(
          count > 0
            ? i18nT("manage.ubiImportSavesDone", { count })
            : i18nT("manage.ubiUpToDate"),
          count > 0 ? "ok" : "",
        );
      })
      .catch((e: unknown) => {
        const message = String(e);
        if (!isTransientUbisoftError(message)) {
          toast(localizeMessage(message), "err");
        }
      })
      .finally(() => {
        if (button?.isConnected) button.disabled = false;
      });
  } else if (act === "ubi-direct-adopt") {
    const productId = Number((t.dataset.id || "").replace("ubisoft::", ""));
    const path = t.dataset.path || "";
    if (!productId || !path) return;
    const button = t instanceof HTMLButtonElement ? t : null;
    if (button) button.disabled = true;
    toast(i18nT("manage.ubiAdoptWorking"), "");
    void ubiDirectAdopt(productId, path, t.dataset.title || undefined)
      .then(() => {
        document.querySelector<HTMLElement>("[data-ubi-adopt-row]")?.setAttribute("hidden", "");
        document
          .querySelector<HTMLElement>("[data-ubi-release-row]")
          ?.removeAttribute("hidden");
        document
          .querySelector<HTMLElement>("[data-ubi-verify-row]")
          ?.removeAttribute("hidden");
        document
          .querySelector<HTMLElement>("[data-ubi-move-row]")
          ?.removeAttribute("hidden");
        document
          .querySelector<HTMLElement>("[data-ubi-update-row]")
          ?.removeAttribute("hidden");
        toast(i18nT("manage.ubiAdoptDone"), "ok");
        void loadCompanionLibrary();
      })
      .catch((e: unknown) => toast(localizeMessage(String(e)), "err"))
      .finally(() => {
        if (button?.isConnected) button.disabled = false;
      });
  } else if (act === "ubi-direct-release") {
    const productId = Number((t.dataset.id || "").replace("ubisoft::", ""));
    if (!productId) return;
    void askConfirm({
      title: i18nT("manage.ubiRelease"),
      name: summaryOf(t.dataset.id || "")?.title || t.dataset.id || "",
      body: i18nT("manage.ubiReleaseConfirm"),
      confirm: i18nT("manage.ubiRelease"),
      cancel: i18nT("common.cancel"),
    }).then((ok) => {
      if (!ok) return;
      void ubiDirectRelease(productId)
        .then(() => {
          document
            .querySelector<HTMLElement>("[data-ubi-release-row]")
            ?.setAttribute("hidden", "");
          document
            .querySelector<HTMLElement>("[data-ubi-verify-row]")
            ?.setAttribute("hidden", "");
          document
            .querySelector<HTMLElement>("[data-ubi-move-row]")
            ?.setAttribute("hidden", "");
          document
            .querySelector<HTMLElement>("[data-ubi-update-row]")
            ?.setAttribute("hidden", "");
          document
            .querySelector<HTMLElement>("[data-ubi-adopt-row]")
            ?.removeAttribute("hidden");
          toast(i18nT("manage.ubiReleaseDone"), "ok");
          void loadCompanionLibrary();
        })
        .catch((e: unknown) => toast(localizeMessage(String(e)), "err"));
    });
  } else if (act === "ubi-direct-move") {
    const path = t.dataset.path || "";
    const appName = t.dataset.id || "";
    if (!path) return;
    const productId = Number(appName.replace("ubisoft::", ""));
    const title = summaryOf(appName)?.title || appName;
    void (async () => {
      const parent = path.replace(/[\\/][^\\/]+$/, "");
      const chosen = await epicSelectFolderDialog(parent, i18nT("manage.ubiMovePicker")).catch(
        () => null,
      );
      if (!chosen) return;
      if (chosen.replace(/[\\/]+$/, "").toLowerCase() === parent.toLowerCase()) return;
      const folder = path.split(/[\\/]/).filter(Boolean).pop() || "";
      const destination = `${chosen.replace(/[\\/]+$/, "")}\\${folder}`;
      const ok = await askConfirm({
        title: i18nT("manage.ubiMoveTitle"),
        name: title,
        body: i18nT("manage.ubiMoveConfirm", { path: destination }),
        confirm: i18nT("manage.ubiMove"),
        cancel: i18nT("common.cancel"),
      });
      if (!ok) return;
      toast(i18nT("manage.ubiMoveWorking"), "");
      try {
        const moved = await ubiDirectMove(path, chosen);
        if (S.activeManageSettings?.installPath === path) {
          S.activeManageSettings.installPath = moved.installDir;
        }
        const label = document.getElementById("manage-install-path");
        if (label) label.textContent = moved.installDir;
        document.querySelectorAll<HTMLElement>("[data-act^='ubi-direct-']").forEach((el) => {
          if (el.dataset.path === path) el.dataset.path = moved.installDir;
        });
        if (productId > 0) {
          void ubiSavePath(productId, moved.installDir, title)
            .then((savePath) => {
              const saveLabel = document.querySelector<HTMLElement>("[data-ubi-save-path]");
              if (saveLabel) {
                saveLabel.textContent = savePath || i18nT("manage.noSaveDirDetected");
              }
            })
            .catch(() => {});
        }
        toast(i18nT("manage.ubiMoveDone", { path: moved.installDir }), "ok");
        void loadCompanionLibrary();
      } catch (e) {
        toast(localizeMessage(String(e)), "err");
      }
    })();
  } else if (act === "ubi-direct-check-update") {
    const path = t.dataset.path || "";
    const appName = t.dataset.id || "";
    if (!path) return;
    const box = t.closest("[data-ubi-update-row]");
    const status = box?.querySelector<HTMLElement>("[data-ubi-update-status]");
    const actions = box?.querySelector<HTMLElement>(".row-actions");
    const showStatus = (text: string, ok: boolean) => {
      if (!status) return;
      status.hidden = false;
      status.textContent = text;
      status.classList.toggle("is-ok", ok);
    };
    const button = t instanceof HTMLButtonElement ? t : null;
    if (button) button.disabled = true;
    showStatus(i18nT("manage.ubiUpdateChecking"), false);
    void ubiDirectUpdateCheck(path)
      .then((check) => {
        if (check.unknown) {
          showStatus(i18nT("manage.ubiUpdateUnknown"), false);
          return;
        }
        if (!check.update) {
          showStatus(i18nT("manage.ubiUpToDate"), true);
          return;
        }
        showStatus(i18nT("manage.ubiUpdateAvailable"), false);
        if (actions) {
          actions.innerHTML = `<button class="btn primary small" data-act="ubi-direct-update" data-id="${esc(appName)}" data-path="${esc(path)}">${i18nT("manage.ubiUpdateApply")}</button>`;
        }
      })
      .catch((e: unknown) => showStatus(localizeMessage(String(e)), false))
      .finally(() => {
        if (button?.isConnected) button.disabled = false;
      });
  } else if (act === "ubi-direct-update") {
    const path = t.dataset.path || "";
    const appName = t.dataset.id || "";
    if (appName) {
      closeManagePopup();
      void openInstallDialog(appName);
      return;
    }
    if (!path) return;
    const box = t.closest("[data-ubi-update-row]");
    const status = box?.querySelector<HTMLElement>("[data-ubi-update-status]");
    const showStatus = (text: string, ok: boolean) => {
      if (!status) return;
      status.hidden = false;
      status.textContent = text;
      status.classList.toggle("is-ok", ok);
    };
    const button = t instanceof HTMLButtonElement ? t : null;
    if (button) button.disabled = true;
    showStatus(i18nT("manage.ubiUpdating"), false);
    void ubiDirectVerify(path, true)
      .then((report) => {
        showStatus(i18nT("manage.ubiUpToDate"), true);
        toast(
          report.repaired > 0 ? i18nT("verify.successDetail") : i18nT("manage.ubiUpToDate"),
          "ok",
        );
        void loadCompanionLibrary();
      })
      .catch((e: unknown) => {
        showStatus(localizeMessage(String(e)), false);
        toast(localizeMessage(String(e)), "err");
      })
      .finally(() => {
        if (button?.isConnected) button.disabled = false;
      });
  } else if (act === "ubi-direct-open") {
    // The game page's Downloading button opens the Downloads queue.
    closeAllModals();
    setView("downloads");
    pushNavHistory({ view: "downloads" });
    render();
  } else if (act === "epic-play" && id) {    void epicPlay(id);
  } else if (act === "epic-stop" && id) {
    void epicStop(id);
  } else if (act === "epic-sync-egl") {
    if (S.eglSyncing) return;
    S.eglSyncing = true;
    render();
    epicSyncEglInstalled()
      .then(async (synced) => {
        await refreshEpicInstalled();
        S.eglDetectedList = await epicDetectEglGames().catch(() => []);
        const done = synced > 0 ? i18nT("dl.syncedCount", { count: synced }) : i18nT("dl.allSynced");
        toast(S.epicAccount ? done : `${done} ${i18nT("settings.eglNeedsEpic")}`, "ok");
      })
      .catch((e: unknown) => toast(i18nT("dl.syncFailed", { msg: String(e) }), "err"))
      .finally(() => {
        S.eglSyncing = false;
        render();
      });
  } else if (act === "epic-refresh-egl") {
    void loadIntegrationsView(true);
  } else if (act === "toggle-auto-desktop-shortcut") {
    S.autoDesktopShortcut = !S.autoDesktopShortcut;
    localStorage.setItem(AUTO_SHORTCUT_KEY, String(S.autoDesktopShortcut));
    void epicSetAutoDesktopShortcut(S.autoDesktopShortcut);
    render();
  } else if (act === "toggle-offline-mode") {
    S.offlineMode = !S.offlineMode;
    updateOfflineModeUi();
    void epicSetOfflineMode(S.offlineMode);
    // Turning the gate off makes the proxy row probe again; turning it on
    // clears the stale "unreachable" answer without touching the network.
    refreshIgdbProxyProbe();
    // Existing cards and hero art follow the switch immediately: remote-only
    // pictures go blank offline and restart their cache pass online.
    handleImageConnectivityChange();
    toast(i18nT(S.offlineMode ? "net.offlineOn" : "net.offlineOff"), "ok");
    render();
  } else if (act === "coming-soon") {
    // Playful teaser for the sidebar integrations that are not wired up yet.
    toast(i18nT(t.dataset.app === "discord" ? "coming.discord" : "coming.spotify"), "ok");
  } else if (act === "set-net-profile") {
    const prof = t.dataset.profile;
    if (prof) {
      S.networkProfile = prof;
      void epicSetNetworkProfile(prof);
      const label = prof === "max" ? i18nT("settings.netMax") : prof === "low" ? i18nT("settings.netLow") : i18nT("settings.netBalanced");
      toast(i18nT("net.profileToast", { label }), "ok");
      render();
    }
  } else if (act === "set-app-language") {
    const lang = t.dataset.lang;
    if (lang && lang !== S.appLanguage) {
      S.appLanguage = lang;
      S.trCollator = new Intl.Collator(lang, { sensitivity: "base", numeric: true });
      localStorage.setItem(LANG_KEY, lang);
      void setLanguage(lang).then(() => {
        updateOfflineModeUi();
        // The drawer label is not a data-i18n node; without this it keeps the
        // previous language until the next resize or drawer toggle.
        refreshSidebarToggle();
        if (isTauri) {
          void invoke("app_set_tray_labels", { show: i18nT("tray.show"), overlay: i18nT("overlay.overlayLabel"), quit: i18nT("tray.quit") }).catch(() => {});
        }
        toast(i18nT("settings.langSet"), "ok");
        render();
        if (S.currentModalAppName) openEpicModal(S.currentModalAppName, false);
      });
    }
  } else if (act === "toggle-discord-always") {
    // Default is off: only an explicit "true" keeps the page parked. Reading
    // `=== "false"` made the very first click write "false" again, so the
    // setting never turned on until the second click.
    const next = localStorage.getItem("efxlve-discord-always") !== "true";
    localStorage.setItem("efxlve-discord-always", String(next));
    if (next) {
      void invoke("discord_view_prewarm").catch(() => undefined);
    } else {
      // Off means closed, not parked: the host holds the keep-alive flag.
      void invoke("discord_view_destroy", { keepAlive: false }).catch(() => undefined);
    }
    render();
  } else if (act === "toggle-discord-access") {
    // WebView2 reads the relay's PAC switch at startup, so the toggle saves the
    // preference and the row keeps a restart note until the next launch.
    if (S.discordAccessBusy) return;
    const next = !S.discordAccessEnabled;
    S.discordAccessBusy = true;
    S.discordAccessEnabled = next;
    render();
    void discordAccessSet(next)
      .then((status) => {
        applyDiscordAccessStatus(status);
        if (next && status.probeOk === false) {
          toast(i18nT("settings.discordAccessProbeFail"), "");
        }
      })
      .catch((e: unknown) => {
        S.discordAccessEnabled = !next;
        toast(localizeMessage(String(e)), "err");
      })
      .finally(() => {
        S.discordAccessBusy = false;
        render();
      });
  } else if (act === "repair-discord-access") {
    // One-click re-download/verification of the pinned ByeDPI helper when the
    // saved setting is on but the binary is missing, damaged or failed to start.
    if (S.discordAccessBusy) return;
    S.discordAccessBusy = true;
    S.discordAccessError = "";
    render();
    void discordAccessSet(true, true)
      .then((status) => {
        applyDiscordAccessStatus(status);
      })
      .catch((e: unknown) => {
        S.discordAccessError = String(e);
        toast(localizeMessage(String(e)), "err");
      })
      .finally(() => {
        S.discordAccessBusy = false;
        render();
      });
  } else if (act === "reprobe-discord-access") {
    // Re-tests the curated ByeDPI strategy profiles against Discord and
    // hot-swaps an already-active relay onto the first working profile.
    if (S.discordAccessBusy) return;
    S.discordAccessBusy = true;
    render();
    void discordAccessSet(true, true)
      .then((status) => {
        applyDiscordAccessStatus(status);
        toast(
          status.probeOk ? i18nT("settings.discordAccessProbeOk") : i18nT("settings.discordAccessProbeFail"),
          status.probeOk ? "ok" : "",
        );
      })
      .catch((e: unknown) => {
        toast(localizeMessage(String(e)), "err");
      })
      .finally(() => {
        S.discordAccessBusy = false;
        render();
      });
  } else if (act === "restart-launcher") {
    if (S.discordAccessBusy || !isTauri) return;
    if (appUpdateInstallBlocked()) {
      const blocker = appUpdateBlockedBy();
      toast(
        blocker
          ? `${i18nT("settings.discordAccessRestartBlocked")} (${blocker})`
          : i18nT("settings.discordAccessRestartBlocked"),
        "",
      );
      return;
    }
    void appRestart().catch((e: unknown) => toast(localizeMessage(String(e)), "err"));
  } else if (act === "toggle-presence") {
    S.presenceEnabled = !S.presenceEnabled;
    applyPresenceSettings();
    render();
  } else if (act === "toggle-gog-comet") {
    S.gogCometEnabled = !S.gogCometEnabled;
    void epicSetGogComet(S.gogCometEnabled).catch(() => {});
    render();
  } else if (act === "refresh-eos") {
    void refreshEosStatus();
  } else if (act === "check-eos-update") {
    void checkEosUpdate();
  } else if (act === "apply-eos-update") {
    void applyEosUpdate();
  } else if (act === "eos-update-apply") {
    closeNotifPanel();
    void applyEosUpdate();
  } else if (act === "install-eos") {
    void startEosInstall();
  } else if (act === "install-epic-launcher") {
    openEpicLauncherDownload();
  } else if (act === "open-eos-folder") {
    if (S.eosOverlay?.installed && S.eosOverlay.path) {
      void epicOpenFolderPath(S.eosOverlay.path).catch((e: unknown) => toast(String(e), "err"));
    }
  } else if (act === "toggle-speed-bits") {
    S.speedInBits = !S.speedInBits;
    localStorage.setItem(SPEED_BITS_KEY, String(S.speedInBits));
    render();
  } else if (act === "settings-section" && t.dataset.section) {
    // A palette or notification shortcut can reach a section from any page.
    if (S.view !== "settings") {
      closeAllModals();
      setView("settings");
    }
    S.settingsSection = t.dataset.section as typeof S.settingsSection;
    // Picking a section leaves the search: the section is what was asked for.
    resetSettingsSearch();
    pushNavHistory({ view: "settings", settingsSection: S.settingsSection });
    render();
    viewEl.scrollTop = 0;
    if (S.settingsSection === "integrations") void loadIntegrationsView();
    if (S.settingsSection === "controller") void loadControllerView(true);
    // A client may have been installed since the last visit; always re-scan.
    if (S.settingsSection === "launchers") void loadLaunchersView(true);
    if (S.settingsSection === "compat") void loadCompatView();
  } else if (act === "refresh-launchers") {
    void loadLaunchersView(true);
  } else if (act === "controller-refresh") {
    void loadControllerView(true);
  } else if (act === "toggle-controller-bridge") {
    const enabled = !(S.controllerBridge?.bridgeRunning ?? false);
    localStorage.setItem(CONTROLLER_BRIDGE_KEY, String(enabled));
    void (enabled ? controllerBridgeStart() : controllerBridgeStop())
      .then((bridge) => {
        if (S.controllerBridge) {
          S.controllerBridge.bridgeRunning = bridge.running;
          S.controllerBridge.bridgeDevice = bridge.device;
        }
        render();
        // The worker opens the pad just after start returns; name it then, and
        // force the HID list so a removed virtual pad leaves it on stop.
        scheduleControllerBridgeRefresh(1200, true);
      })
      .catch((e: unknown) => {
        localStorage.setItem(CONTROLLER_BRIDGE_KEY, "false");
        toast(String(e), "err");
        void loadControllerView(true);
      });
  } else if (act === "controller-open-settings") {
    closeAllModals();
    S.settingsSection = "controller";
    setView("settings");
    pushNavHistory({ view: "settings", settingsSection: "controller" });
    render();
    void loadSettingsView();
  } else if (act === "set-surface") {
    S.surface = applySurface(t.dataset.surface ?? "black");
  } else if (act === "custom-css-save") {
    const input = document.getElementById("custom-css-input") as HTMLTextAreaElement | null;
    if (!saveCustomCss(input?.value ?? "")) {
      toast(i18nT("settings.customCssTooBig", { limit: String(CUSTOM_CSS_LIMIT) }), "err");
      return;
    }
    S.customCss = input?.value.trim() ?? "";
    toast(i18nT("settings.customCssSaved"), "ok");
  } else if (act === "custom-css-clear") {
    saveCustomCss("");
    S.customCss = "";
    const input = document.getElementById("custom-css-input") as HTMLTextAreaElement | null;
    if (input) input.value = "";
    toast(i18nT("settings.customCssCleared"), "ok");
  } else if (act === "set-app-icon") {
    const wanted = t.dataset.icon;
    if (wanted === "custom" && !S.customAppIcon) {
      const input = document.getElementById("app-icon-file-input") as HTMLInputElement | null;
      if (input) input.click();
      return;
    }
    const iconType = wanted === "custom" ? "custom" : "classic";
    S.appIcon = iconType;
    try {
      localStorage.setItem(APP_ICON_KEY, iconType);
    } catch {
      /* ignore */
    }
    applyWinbarAppIcon();
    render();
  } else if (act === "upload-app-icon") {
    const input = document.getElementById("app-icon-file-input") as HTMLInputElement | null;
    if (input) input.click();
    return;
  } else if (act === "toggle-cover-stats") {
    S.showCoverStats = !S.showCoverStats;
    localStorage.setItem(COVER_STATS_KEY, String(S.showCoverStats));
    render();
  } else if (act === "toggle-reduce-effects") {
    S.reduceEffects = !S.reduceEffects;
    localStorage.setItem(REDUCE_EFFECTS_KEY, String(S.reduceEffects));
    applyReduceEffects(S.reduceEffects);
    render();
  } else if (act === "toggle-game-scene") {
    setGameSceneEnabled(!S.gameScene);
  } else if (act === "overlay-restore-disabled") {
    // The overlay can block itself away from a context; this is the way back.
    localStorage.removeItem(OVERLAY_DISABLED_KEY);
    render();
  } else if (act === "music-back") {
    void invoke("spotify_player_back").catch(() => undefined);
  } else if (act === "music-reload") {
    void invoke("spotify_player_reload").catch(() => undefined);
  } else if (act === "toggle-mini-player") {
    localStorage.setItem(SHOW_MINI_PLAYER_KEY, String(!miniPlayerVisible()));
    render();
  } else if (act === "toggle-app-pin" && t.dataset.app) {
    const result = toggleAppPin(t.dataset.app as AppId);
    if (result === "limit") {
      toast(i18nT("apps.pinLimit", { count: MAX_PINNED_APPS }), "err");
    }
    paintPinnedApps();
    render();
  } else if (act === "toggle-apps-manage") {
    toggleAppsManageDrawer();
    render();
  } else if (act === "clear-apps-search") {
    clearAppsSearch();
  } else if (act === "app-card-pip" && t.dataset.app) {
    void openAppInPip(t.dataset.app as AppId).then(() => {
      if (S.view === "apps") void refreshAppsRuntime();
    });
  } else if (act === "app-card-unload" && t.dataset.app) {
    void unloadAppTab(t.dataset.app as AppId).then(() => {
      if (S.view === "apps") void refreshAppsRuntime();
    });
  } else if (act === "app-open-browser" && t.dataset.app) {
    void openAppInBrowser(t.dataset.app as AppId);
  } else if (act === "open-add-webapp") {
    openCustomWebAppModal();
  } else if (act === "close-custom-webapp-modal") {
    closeCustomWebAppModal();
  } else if (act === "close-custom-webapp-backdrop") {
    if (e.target === t) closeCustomWebAppModal();
  } else if (act === "pick-custom-webapp-icon" && t.dataset.webappIcon) {
    selectCustomWebAppIcon(t.dataset.webappIcon);
  } else if (act === "add-preset-webapp" && t.dataset.slug) {
    addPresetWebApp(t.dataset.slug);
  } else if (act === "submit-custom-webapp") {
    submitCustomWebAppForm();
  } else if (act === "edit-custom-webapp" && t.dataset.app && isCustomWebAppId(t.dataset.app)) {
    openEditCustomWebApp(t.dataset.app);
  } else if (act === "remove-custom-webapp" && t.dataset.app && isCustomWebAppId(t.dataset.app)) {
    const id = t.dataset.app;
    const found = customWebAppById(id);
    if (!found) return;
    void askConfirm({
      title: i18nT("apps.removeWebApp"),
      name: found.name,
      body: i18nT("apps.removeWebAppConfirm"),
      confirm: i18nT("apps.removeWebApp"),
      cancel: i18nT("common.cancel"),
    }).then((ok) => {
      if (!ok || !removeCustomWebApp(id)) return;
      if (S.view === id) {
        setView("apps");
        replaceNavHistory({ view: "apps" });
      }
      paintPinnedApps();
      render();
      toast(i18nT("apps.customRemoved", { name: found.name }), "ok");
    });
  } else if (act === "toggle-spotify-page") {
    localStorage.setItem(SHOW_SPOTIFY_KEY, String(!spotifyPageVisible()));
    if (!spotifyPageVisible()) stopMediaService("spotify");
    leaveDisabledPage();
    paintPinnedApps();
    render();
  } else if (act === "toggle-ytmusic-page") {
    localStorage.setItem(SHOW_YTMUSIC_KEY, String(!youtubeMusicPageVisible()));
    if (!youtubeMusicPageVisible()) {
      stopMediaService("ytmusic");
      void youtubePipCloseService("ytmusic").catch(() => undefined);
    }
    leaveDisabledPage();
    paintPinnedApps();
    render();
  } else if (act === "toggle-youtube-page") {
    localStorage.setItem(SHOW_YOUTUBE_KEY, String(!youtubePageVisible()));
    if (!youtubePageVisible()) {
      stopMediaService("youtube");
      void youtubePipCloseService("youtube").catch(() => undefined);
    }
    leaveDisabledPage();
    paintPinnedApps();
    render();
  } else if (act === "toggle-webapp-page" && isWebAppId(t.dataset.app)) {
    const app = t.dataset.app;
    localStorage.setItem(webAppVisibilityKey(app), String(!webAppPageVisible(app)));
    if (!webAppPageVisible(app)) {
      destroyWebApp(app);
      void youtubePipCloseService(app).catch(() => undefined);
    }
    leaveDisabledPage();
    paintPinnedApps();
    render();
  } else if (act === "toggle-applemusic-page") {
    localStorage.setItem(SHOW_APPLE_MUSIC_KEY, String(!webAppPageVisible("applemusic")));
    if (!webAppPageVisible("applemusic")) {
      destroyWebApp("applemusic");
      void youtubePipCloseService("applemusic").catch(() => undefined);
    }
    leaveDisabledPage();
    paintPinnedApps();
    render();
  } else if (act === "toggle-twitch-page") {
    localStorage.setItem(SHOW_TWITCH_KEY, String(!webAppPageVisible("twitch")));
    if (!webAppPageVisible("twitch")) {
      destroyWebApp("twitch");
      void youtubePipCloseService("twitch").catch(() => undefined);
    }
    leaveDisabledPage();
    paintPinnedApps();
    render();
  } else if (act === "toggle-kick-page") {
    localStorage.setItem(SHOW_KICK_KEY, String(!webAppPageVisible("kick")));
    if (!webAppPageVisible("kick")) {
      destroyWebApp("kick");
      void youtubePipCloseService("kick").catch(() => undefined);
    }
    leaveDisabledPage();
    paintPinnedApps();
    render();
  } else if (act === "toggle-game-unload-idle") {
    updateGameAutomation({ unloadIdleOnGame: !loadGameAutomation().unloadIdleOnGame });
    render();
  } else if (act === "toggle-game-pause-video") {
    updateGameAutomation({ pauseVideoOnGame: !loadGameAutomation().pauseVideoOnGame });
    render();
  } else if (act === "toggle-game-duck-music") {
    updateGameAutomation({ duckMusicOnGame: !loadGameAutomation().duckMusicOnGame });
    render();
  } else if (act === "toggle-discord-page") {
    localStorage.setItem(SHOW_DISCORD_KEY, String(!discordPageVisible()));
    if (!discordPageVisible()) {
      void invoke("discord_view_destroy", { keepAlive: false, destroy: true }).catch(() => undefined);
    }
    leaveDisabledPage();
    paintPinnedApps();
    render();
  } else if (act === "toggle-notes-sidebar") {
    localStorage.setItem(SHOW_NOTES_SIDEBAR_KEY, String(!notesSidebarVisible()));
    leaveDisabledPage();
    paintPinnedApps();
    render();
  } else if (act === "toggle-screenshots-sidebar") {
    localStorage.setItem(SHOW_SCREENSHOTS_SIDEBAR_KEY, String(!screenshotsSidebarVisible()));
    leaveDisabledPage();
    paintPinnedApps();
    render();
  } else if (act === "toggle-store-visible") {
    const id = t.dataset.store;
    if (id) {
      setStoreHidden(id, !S.hiddenStores.has(id));
      scheduleRender();
    }
  } else if (act === "add-custom-store") {
    const name = document.getElementById("custom-store-name") as HTMLInputElement | null;
    const url = document.getElementById("custom-store-url") as HTMLInputElement | null;
    const added = addCustomStore(name?.value ?? "", url?.value ?? "");
    if (added.status === "invalid") {
      toast(i18nT("settings.storeInvalidUrl"), "err");
    } else if (added.status === "duplicate") {
      toast(i18nT("settings.storeExists"), "err");
    } else if (added.status === "limit") {
      toast(i18nT("settings.storeCustomLimit", { max: MAX_CUSTOM_STORES }), "err");
    } else {
      toast(i18nT("settings.storeAdded"), "ok");
      render();
    }
  } else if (act === "remove-custom-store") {
    const id = t.dataset.store;
    if (id && removeCustomStore(id)) {
      toast(i18nT("settings.storeRemoved"), "ok");
      render();
    }
  } else if (act === "store-change-icon") {
    const id = t.dataset.store;
    if (id) openStoreIconPicker(id);
  } else if (act === "store-icon-close") {
    closeStoreIconPicker();
  } else if (act === "store-icon-backdrop") {
    if (targetEl === t) closeStoreIconPicker();
  } else if (act === "store-icon-letter") {
    applyStoreIcon("");
  } else if (act === "store-icon-glyph") {
    applyStoreIcon(t.dataset.icon ?? "");
  } else if (act === "store-icon-site") {
    void useStoreSiteIcon();
  } else if (act === "store-icon-upload") {
    pickStoreIconFile();
  } else if (act === "store-order-up") {
    const store = t.dataset.store;
    if (store) {
      moveStoreOrder(store, -1);
      scheduleRender();
    }
  } else if (act === "store-order-down") {
    const store = t.dataset.store;
    if (store) {
      moveStoreOrder(store, 1);
      scheduleRender();
    }
  } else if (act === "store-order-reset") {
    resetStoreOrder();
    scheduleRender();
  } else if (act === "toggle-store-epic-assistant") {
    setStoreEpicAssistant(!storeEpicAssistantEnabled());
    if (isTauri) invoke("destroy_store_view").catch(() => {});
    render();
  } else if (act === "toggle-store-steam-currency") {
    setStoreSteamCurrency(!storeSteamCurrencyEnabled());
    if (isTauri) invoke("destroy_store_view").catch(() => {});
    render();
  } else if (act === "toggle-store-steamdb") {
    toggleStoreExtension("steamdb");
  } else if (act === "download-store-extension") {
    const id = t.dataset.id;
    if (id && isTauri) {
      S.storeExtensionDownloading = id;
      render();
      invoke<StoreExtensionState>("download_store_extension", { id })
        .then((state) => {
          S.storeExtensionsState = state;
          toast(i18nT("settings.storeExtensionDownloadedToast"), "ok");
        })
        .catch((e: unknown) => {
          toast(String(e), "err");
        })
        .finally(() => {
          S.storeExtensionDownloading = null;
          render();
        });
    }
  } else if (act === "uninstall-store-extension") {
    const id = t.dataset.id;
    if (id && isTauri) {
      invoke<StoreExtensionState>("uninstall_store_extension", { id })
        .then((state) => {
          S.storeExtensionsState = state;
          toast(i18nT("settings.storeExtensionUninstalledToast"), "ok");
          render();
        })
        .catch((e: unknown) => {
          toast(String(e), "err");
        });
    }
  } else if (act === "toggle-store-augmented-steam") {
    toggleStoreExtension("augmented_steam");
  } else if (act === "toggle-store-prewarm") {
    setStorePrewarm(!storePrewarmEnabled());
    render();
  } else if (act === "purge-store-views") {
    void purgeStoreViews();
  } else if (act === "toggle-store-badge") {
    S.showStoreBadge = !S.showStoreBadge;
    localStorage.setItem(STORE_BADGE_KEY, String(S.showStoreBadge));
    // Card markup changes need the full grid rebuild, not the in-place patch.
    if (!refreshLibraryResultsInPlace()) scheduleRender();
  } else if (act === "toggle-store-launcher") {
    S.showStoreLauncher = !S.showStoreLauncher;
    localStorage.setItem(SHOW_STORE_LAUNCHER_KEY, String(S.showStoreLauncher));
    updatePageHeader();
    render();
  } else if (act === "toggle-store-icons") {
    S.showStoreIcons = !S.showStoreIcons;
    localStorage.setItem(STORE_ICONS_KEY, String(S.showStoreIcons));
    if (!refreshLibraryResultsInPlace()) scheduleRender();
  } else if (act === "toggle-separate-copies") {
    S.separateCopies = !S.separateCopies;
    localStorage.setItem(SEPARATE_COPIES_KEY, String(S.separateCopies));
    // The result set itself changes (one card per title vs one per copy).
    S.libraryDataRev++;
    if (!refreshLibraryResultsInPlace()) scheduleRender();
  } else if (act === "toggle-fullscreen-auto") {
    S.fullscreenAutoEnter = !S.fullscreenAutoEnter;
    localStorage.setItem(FULLSCREEN_AUTO_KEY, String(S.fullscreenAutoEnter));
    render();
  } else if (act === "toggle-fullscreen-enabled") {
    S.fullscreenModeEnabled = !S.fullscreenModeEnabled;
    localStorage.setItem(FULLSCREEN_DISABLED_KEY, String(!S.fullscreenModeEnabled));
    // Switching the mode off must also leave it if it is currently on.
    if (!S.fullscreenModeEnabled) void setFullscreenMode(false);
    updateFullscreenUi();
    render();
  } else if (act === "toggle-shared-library") {
    S.showSharedLibrary = !S.showSharedLibrary;
    localStorage.setItem(SHOW_SHARED_LIBRARY_KEY, String(S.showSharedLibrary));
    if (S.showSharedLibrary) void loadSharedLibrary();
    // The unified lookup map follows the setting so no shared entry lingers.
    rebuildAllGamesMap();
    S.libraryDataRev++;
    scheduleRender();
  } else if (act === "shared-switch" && id) {
    // `epic:<accountId>` / `gog:<userId>` — the switch functions reload the
    // shared index themselves so the entry stops being "someone else's".
    const [store, ownerId] = id.split(":");
    if (ownerId) {
      if (store === "epic") void switchAccount(ownerId);
      else if (store === "gog") void switchGogAccount(ownerId);
    }
  } else if (act === "toggle-installed-icon") {
    S.showInstalledIcon = !S.showInstalledIcon;
    localStorage.setItem(INSTALLED_ICON_KEY, String(S.showInstalledIcon));
    scheduleRender();
  } else if (act === "toggle-highlight-installed" || act === "toggle-dim-uninstalled" || act === "toggle-contrast-titles") {
    S.highlightInstalled = !S.highlightInstalled;
    S.dimUninstalled = S.highlightInstalled;
    S.contrastTitles = S.highlightInstalled;
    localStorage.setItem(HIGHLIGHT_INSTALLED_KEY, String(S.highlightInstalled));
    localStorage.setItem(DIM_UNINSTALLED_KEY, String(S.highlightInstalled));
    localStorage.setItem(CONTRAST_TITLES_KEY, String(S.highlightInstalled));
    scheduleRender();
  } else if (act === "toggle-minimize-tray") {
    S.minimizeToTray = !S.minimizeToTray;
    localStorage.setItem(MINIMIZE_TRAY_KEY, String(S.minimizeToTray));
    if (isTauri) {
      void invoke("app_set_minimize_to_tray", { enabled: S.minimizeToTray }).catch(() => {});
    }
    render();
  } else if (act === "toggle-autostart") {
    const enabled = !S.startWithWindows;
    S.startWithWindows = enabled;
    void appSetAutostart(enabled)
      .then(() => {
        localStorage.setItem(AUTOSTART_INIT_KEY, "true");
        render();
      })
      .catch((e: unknown) => {
        S.startWithWindows = !enabled;
        toast(String(e), "err");
        render();
      });
  } else if (act === "toggle-minimize-on-game") {
    S.minimizeOnGame = !S.minimizeOnGame;
    localStorage.setItem(MINIMIZE_ON_GAME_KEY, String(S.minimizeOnGame));
    render();
  } else if (act === "toggle-restore-on-game-exit") {
    S.restoreOnGameExit = !S.restoreOnGameExit;
    localStorage.setItem(RESTORE_ON_GAME_EXIT_KEY, String(S.restoreOnGameExit));
    render();
  } else if (act === "toggle-auto-backup") {
    S.autoBackupOnExit = !S.autoBackupOnExit;
    localStorage.setItem(AUTO_BACKUP_KEY, String(S.autoBackupOnExit));
    render();
  } else if (act === "toggle-auto-update") {
    S.autoUpdateEnabled = !S.autoUpdateEnabled;
    localStorage.setItem(AUTO_UPDATE_KEY, String(S.autoUpdateEnabled));
    scheduleAutoUpdate();
    render();
  } else if (act === "ctx-game-status") {
    const app = t.dataset.id;
    const status = t.dataset.status;
    if (app) {
      const current = gameStatusOf(app);
      const next = current === status ? null : (status ? (status as GameStatus) : null);
      setGameStatus(app, next);
      S.isGameMoreMenuOpen = false;
      // The game page lives in the modal root, which `render()` does not touch:
      // without this repaint the menu kept its old selection and stayed open.
      if (S.currentModalAppName === app) {
        openEpicModal(app, false);
        // Split keeps the tree/context/rail on the library page; refresh them
        // too so progress and status-based smart collections follow the change.
        if (S.view === "library" && S.epicViewMode === "split") render();
      } else {
        render();
      }
    }
  } else if (act === "run-pc-check") {
    const result = document.getElementById("pc-check-result");
    const button = t as HTMLButtonElement;
    if (result) result.textContent = i18nT("common.calculating");
    if (button.tagName === "BUTTON") button.disabled = true;
    void runPcCheck()
      .then((html) => {
        if (result) result.innerHTML = html;
      })
      .catch(() => toast(i18nT("common.error"), "err"))
      .finally(() => {
        if (button.tagName === "BUTTON") button.disabled = false;
      });
  } else if (act === "copy-pc-check") {
    void copyPcCheck()
      .then(() => toast(i18nT("settings.pcCheckCopied"), "ok"))
      .catch(() => toast(i18nT("common.error"), "err"));
  } else if (act === "app-update-check") {
    void checkForAppUpdate(true);
  } else if (act === "app-update-download") {
    void downloadAppUpdate();
  } else if (act === "app-update-install") {
    void installAppUpdate();
  } else if (act === "toggle-app-auto-update") {
    setAppAutoUpdate(!S.appAutoUpdate);
    render();
  } else if (act === "toggle-pause-on-play") {
    S.pauseOnPlay = !S.pauseOnPlay;
    localStorage.setItem(PAUSE_ON_PLAY_KEY, String(S.pauseOnPlay));
    render();
  } else if (act === "toggle-steam-exit-after-play") {
    S.steamExitAfterPlay = !S.steamExitAfterPlay;
    localStorage.setItem(STEAM_EXIT_AFTER_PLAY_KEY, String(S.steamExitAfterPlay));
    render();
  } else if (act === "toggle-delegate-store") {
    // Settings > Launchers: hand the official client's installs back to it.
    const store = t.dataset.store;
    const enabled = (t as HTMLInputElement).checked;
    if (store === "epic") {
      S.delegateEpic = enabled;
      localStorage.setItem(DELEGATE_EPIC_KEY, String(enabled));
    } else if (store === "gog") {
      S.delegateGog = enabled;
      localStorage.setItem(DELEGATE_GOG_KEY, String(enabled));
    } else if (store === "amazon") {
      S.delegateAmazon = enabled;
      localStorage.setItem(DELEGATE_AMAZON_KEY, String(enabled));
    }
    render();
  } else if (act === "toggle-client-exit") {
    // Companion clients and the managed store clients: the Rust watcher reads
    // this from its settings file.
    const store = t.dataset.store as CloseAfterPlayStore | undefined;
    const enabled = (t as HTMLInputElement).checked;
    if (store) {
      S.companionCloseAfterPlay = { ...S.companionCloseAfterPlay, [store]: enabled };
      void companionSetCloseAfterPlay(store, enabled).catch((e: unknown) => toast(String(e), "err"));
    }
    render();
  } else if (act === "toggle-ea-direct") {
    // EA direct launch: Rust stops the background service for the session,
    // serves LSX itself and restores the service when the game exits.
    const enabled = (t as HTMLInputElement).checked;
    S.eaDirectEnabled = enabled;
    void eaDirectSetEnabled(enabled).catch((e: unknown) => toast(String(e), "err"));
    render();
  } else if (act === "toggle-ubi-direct") {
    // Direct Ubisoft CDN installs are on by default (A2); turning this off
    // switches to Connect-owned mode (A1) and stops Demux probes.
    const enabled = (t as HTMLInputElement).checked;
    S.ubiDirectEnabled = enabled;
    if (!enabled) {
      S.ubiDirect = null;
    }
    void ubiDirectSetEnabled(enabled).catch((e: unknown) => toast(String(e), "err"));
    render();
  } else if (act === "toggle-rockstar-direct") {
    // Experimental CDN downloads are opt-in and off by default.
    const enabled = (t as HTMLInputElement).checked;
    S.rockstarDirectEnabled = enabled;
    void rockstarDirectSetEnabled(enabled).catch((e: unknown) => {
      S.rockstarDirectEnabled = !enabled;
      toast(localizeMessage(String(e)), "err");
      render();
    });
    render();
  } else if (act === "toggle-battlenet-direct") {
    const enabled = (t as HTMLInputElement).checked;
    S.battlenetDirectEnabled = enabled;
    void battlenetDirectSetEnabled(enabled).catch((e: unknown) => {
      S.battlenetDirectEnabled = !enabled;
      toast(localizeMessage(String(e)), "err");
      render();
    });
    render();
  } else if (act === "toggle-xbox-direct") {
    const enabled = (t as HTMLInputElement).checked;
    S.xboxDirectEnabled = enabled;
    void xboxDirectSetEnabled(enabled).catch((e: unknown) => {
      S.xboxDirectEnabled = !enabled;
      toast(localizeMessage(String(e)), "err");
      render();
    });
    render();
  } else if (act === "toggle-screenshot-compression") {
    S.screenshotCompressionEnabled = !S.screenshotCompressionEnabled;
    localStorage.setItem(SS_COMPRESS_KEY, String(S.screenshotCompressionEnabled));
    toast(i18nT(S.screenshotCompressionEnabled ? "ss.compressionOn" : "ss.compressionOff"), "ok");
    render();
  } else if (act === "set-ss-format" && t.dataset.format) {
    const fmt = t.dataset.format as "avif" | "webp" | "jpg";
    S.screenshotCompressionFormat = fmt;
    localStorage.setItem(SS_FORMAT_KEY, fmt);
    toast(i18nT("ss.formatSet", { format: fmt.toUpperCase() }), "ok");
    render();
  } else if (act === "record-screenshot-hotkey") {
    S.isRecordingScreenshotHotkey = !S.isRecordingScreenshotHotkey;
    if (S.isRecordingScreenshotHotkey) {
      toast(i18nT("settings.pressKeyToast"), "");
    }
    render();
  } else if (act === "win-minimize") {
    if (isTauri) void invoke("app_minimize");
  } else if (act === "win-maximize") {
    if (isTauri) {
      void invoke<boolean>("app_toggle_maximize").then((isMax) => {
        updateMaxIcon(isMax);
        handleWindowResize();
        window.setTimeout(handleWindowResize, 100);
        window.setTimeout(handleWindowResize, 250);
        window.setTimeout(handleWindowResize, 500);
      });
    }
  } else if (act === "win-close") {
    if (isTauri) void invoke("app_close");
  }
});
