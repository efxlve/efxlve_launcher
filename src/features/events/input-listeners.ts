import { invoke } from "@tauri-apps/api/core";
import { wireHorizontalWheelStrip } from "../../core/horizontal-wheel";
import { setStoreIdleTimeout, setStoreWarmLimit } from "../store/store-view";
import { setAppIdleDiscardMins } from "../apps/app-actions";
import { summaryOf } from "../../core/selectors";
import { clearOverlayBlock, overlayBlockedGames, setOverlayAntiCheatOverride } from "../../core/page-visibility";
/**
 * Non-click global listeners: wheel zoom guard, resize, keyboard shortcuts,
 * form change/input delegation and the scroll-to-top button.
 */

import { applyWinbarAppIcon } from "../../core/app-icon";
import { APP_ICON_KEY, CUSTOM_APP_ICON_KEY, AUTO_UPDATE_TIME_KEY, CASE_STORE_COLORS_KEY, CLIP_HOTKEY_KEY, CLIP_HOTKEY_NAME_KEY, CLIP_MAX_MIN_KEY, LIB_PAGE_SIZE_KEY, STARTUP_TAB_KEY, SS_HOTKEY_KEY, SS_HOTKEY_NAME_KEY, SS_QUALITY_KEY, isTauri, normalizeDownloadFinishAction, normalizeLibraryPageSize, ACH_COLLAPSED_SETS_KEY, PROFILE_SORT_KEY, saveStrSet } from "../../core/constants";
import { setCoverSize, setListDensity } from "../library/library-options";
import { applyLibrarySearch, queueLibrarySearch } from "../library/library-view";
import { closeLibraryMenus } from "../library/library-toolbar";
import { syncCaseCustomStoreColors } from "../library/case-colors";
import { scheduleAutoUpdate } from "../downloads/auto-update";
import { cancelFinishCountdown, setDownloadFinishAction } from "../downloads/finish-action";
import { epicSetDownloadLimit } from "../../epic-commands";
import { collectionRoot, isGameOverlayOpen, isSplitGamePageOpen, manageRoot, modalRoot, playtimeRoot, viewEl } from "../../core/dom";
import { cancelChoice, cancelConfirm } from "../../core/confirm-dialog";
import { answerPassword, cancelPassword } from "../../core/password-dialog";
import { answerText, cancelText } from "../../core/text-dialog";
import { cancelRestorePreview } from "../cloud-backup/restore-preview-dialog";
import { closeGamePage, navGoBack, navGoForward } from "../../core/nav";
import { openEpicModal, render } from "../../core/render";
import { refreshSteamInstalled } from "../library/steam-library";
import { applyUiScale } from "../../core/game-status";
import type { StartupTab } from "../../core/types";
import { S, setTabSort } from "../../core/state";
import { toast } from "../../core/toast";
import { steamSetLaunchPref } from "../../steam";
import { cancelReleaseCalendar, cancelReleaseCalendarSearch, cancelReleaseStores, isReleaseCalendarOpen, isReleaseStoresOpen, stepReleaseCalendarMonth } from "../library/release-calendar";
import { esc } from "../../core/utils";
import { t as i18nT } from "../../i18n";
import {
  clipSetOptions,
  epicGetGameSettings,
  epicInstallGame,
  epicSaveGameSettings,
  epicSetScreenshotHotkey,
  epicSetSteamGridKey,
  epicUninstallGame,
} from "../../epic";
import { updateBackupsIncluded } from "../backups/backups-handlers";
import { applyBackupsDomFilter } from "../backups/backups-page";
import { pushClipSettings } from "../screenshots/ss-settings";
import {
  closeCollectionModal,
} from "../collections/collections-view";
import { clearCollectionRailSearch, closeCollectionRailDrawer, filterCollectionRailRows, toggleCollectionRail, toggleCollectionRailSearch } from "../collections/collections-rail";
import { selectSplitGame, queueSplitTreeFilter, syncSplitTreeFilter } from "../library/library-split-loader";
import { closeChangelogModal } from "../changelog/changelog-view";
import { closeHideGamesModal } from "../library/hide-games";
import { closeHideAchievementsModal } from "../profile/hide-achievements";
import { closeAvatarModal, closeChangeNameModal } from "../profile/profile-avatar";
import { closeProfileBannerModal } from "../profile/profile-banner";
import { closeUnlocksModal } from "../profile/profile-unlocks-modal";
import {
  closeCustomCoverModal,
  renderCustomCoverModalContent,
  searchAndLoadSteamGrid,
} from "../cover/cover-view";
import { readCoverFile } from "../cover/cover-file";
import { setLogoScale, stopLogoHeroAdjust } from "../cover/logo-layout";
import { closeSortNameModal } from "../library/sort-name";
import { closeRenameGameModal } from "../library/game-title";
import { closeLibFilterPanel } from "../library/library-filters";
import { couchBack } from "../gamepad/couch-shell";
import { setFullscreenMode } from "../gamepad/fullscreen-mode";
import {
  enrichAchievementsData,
  renderDrawerDlcs,
} from "../drawer/drawer-view";
import { getAchTier, renderAchievementSections } from "../drawer/drawer-widgets";
import { achievementProgress, isAchievementUnlocked } from "../../core/achievements";
import { queueAchievementNoteSave } from "../drawer/ach-notes";
import { handleCompatAction } from "../settings/compat-view";
import { handleGameCompatChange } from "../drawer/game-compat";
import { handleArchiveChange } from "../archive/archive-actions";
import { closeSelectiveModal, renderSelectiveModal } from "../dlc/selective-install";
import { renderInstallDialog, updateInstallFinalPath } from "../install/install-dialog";
import { gogInstallSize } from "../../gog";
import { closeMoveGameModal } from "../move-game/move-game-actions";
import { updateMoveSpaceBadgeInPlace } from "../move-game/move-game-view";
import { closeManagePopup, manageSearchOpen, setManageSearchOpen } from "../manage/manage-view";
import { closeEditPlaytimeModal } from "../playtime/playtime-view";
import { filteredProfileGames, profileListGames, renderProfileGrid, resetProfileCards } from "../profile/profile-view";
import { patchExophaseGamesGrid } from "../profile/exophase-view";
import {
  closeScreenshotDeleteConfirm,
  closeScreenshotLightbox,
  closeScreenshotMoveConfirm,
  closeShareModal,
  navigateScreenshotLightbox,
} from "../screenshots/screenshots-view";
import { epicDoLogin } from "../auth/auth-actions";
import { gogLoginWithCode } from "../auth/gog-auth-actions";
import { submitSteamCredentials, submitSteamGuardCode } from "../auth/steam-auth-actions";
import { closeNotifPanel } from "../notifications/notifications";
import { applyTaskFilter, closeTaskDetail } from "../settings/task-manager-bridge";
import { closePageLightbox, pageLightboxOpen, repaintScreenshotsPage, updateClipRangeNote, updateClipShareNote } from "../screenshots/screenshots-page";
import { closeScreenshotEditor, editorOpen } from "../screenshots/screenshot-editor";
import { closeStoreShot, storeShotViewerOpen } from "../screenshots/store-shot-viewer";
import { ssCleanupPolicy, ssSetCleanupPolicy } from "../screenshots/ss-settings";
document.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  const target = e.target as HTMLElement | null;
  if (!target?.closest(".settings-hidden-row")) return;
  if (target.closest(".settings-hidden-actions")) return;
  // A focused checkbox is scrolled back into view and fights the wheel.
  e.preventDefault();
});

/** True while any dialog, drawer modal or command palette paints above the page. */
function modalLayerOpen(): boolean {
  const roots = [
    "modal-root", "collection-root", "confirm-root", "palette-root",
    "lib-filter-root", "theme-modal-root", "options-root", "selective-root",
    "install-root", "manage-root", "playtime-root", "hide-games-root",
    "hide-achievements-root", "cover-modal-root", "match-modal-root",
    "share-modal-root", "move-modal-root", "storage-root", "changelog-root",
    "custom-game-root", "feedback-root", "sort-name-root", "rename-game-root",
  ];
  return roots.some((id) => Boolean(document.getElementById(id)?.firstElementChild));
}

document.addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;
  const row = target.closest<HTMLElement>(".settings-hidden-row");
  if (!row) return;
  // Details and Show are not the row. Keep their clicks off the checkbox.
  if (target.closest(".settings-hidden-actions")) {
    e.stopPropagation();
    return;
  }
  // The label already toggles the checkbox. Padding outside it does not.
  if (target.closest("input, label")) return;
  const box = row.querySelector<HTMLInputElement>(".selective-checkbox");
  if (!box) return;
  box.checked = !box.checked;
  box.dispatchEvent(new Event("change", { bubbles: true }));
});

// Strips are rebuilt with their page; wire one as soon as the pointer reaches
// it, so a freshly rendered strip still scrolls horizontally.
document.addEventListener("pointerover", (e) => {
  const target = e.target as HTMLElement | null;
  const bar = target?.closest<HTMLElement>(".gp-tabs");
  if (bar) wireHorizontalWheelStrip(bar);
}, { passive: true, capture: true });

// A Steam achievement set is a native <details>; remember which ones the
// player closed so opening an achievement does not unfold the whole list.
document.addEventListener(
  "toggle",
  (event) => {
    const el = event.target;
    if (!(el instanceof HTMLDetailsElement)) return;
    const key = el.dataset.achSet;
    if (!key) return;
    if (el.open) S.collapsedAchSets.delete(key);
    else S.collapsedAchSets.add(key);
    saveStrSet(ACH_COLLAPSED_SETS_KEY, S.collapsedAchSets);
  },
  true,
);

// A set-art URL that Steam withdraws falls back to the package glyph instead
// of leaving a torn image in the header.
document.addEventListener(
  "error",
  (event) => {
    const el = event.target;
    if (!(el instanceof HTMLImageElement)) return;
    const holder = el.closest<HTMLElement>(".ach-set-art");
    if (!holder) return;
    holder.classList.remove("has-art");
    el.remove();
    const dlcAppId = holder.dataset.dlcArt;
    if (dlcAppId) S.steamDlcArt.set(dlcAppId, "");
  },
  true,
);

document.addEventListener("keydown", (e) => {
  // Enter and Space activate the click targets that are not buttons: a library
  // card, a screenshot, a download row. The router only listens for clicks, and
  // a div never fires one from the keyboard.
  if (e.key === "Enter" || e.key === " ") {
    const active = document.activeElement as HTMLElement | null;
    const act = active?.dataset?.act;
    if (act && active && !active.closest("button, a, input, select, textarea")) {
      e.preventDefault();
      active.click();
      return;
    }
  }
  if (S.isRecordingScreenshotHotkey) {
    e.preventDefault();
    e.stopPropagation();
    const code = e.keyCode || e.which;
    if (code && code > 0) {
      const keyName = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      S.screenshotHotkey = code;
      S.screenshotHotkeyName = keyName;
      localStorage.setItem(SS_HOTKEY_KEY, String(code));
      localStorage.setItem(SS_HOTKEY_NAME_KEY, keyName);
      if (isTauri) void epicSetScreenshotHotkey(code);
      S.isRecordingScreenshotHotkey = false;
      toast(i18nT("ss.hotkeyAssigned", { key: keyName, code }), "ok");
      render();
    }
    return;
  }

  if (e.altKey && e.key === "ArrowLeft") {
    e.preventDefault();
    navGoBack();
    return;
  }
  if (e.altKey && e.key === "ArrowRight") {
    e.preventDefault();
    navGoForward();
    return;
  }

  if (S.activeShareScreenshot) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeShareModal();
      return;
    }
  }

  if (document.getElementById("ss-delete-root")) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeScreenshotDeleteConfirm();
      return;
    }
  }

  if (document.getElementById("ss-move-root")) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeScreenshotMoveConfirm();
      return;
    }
  }

  if (S.activeLightboxScreenshot) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeScreenshotLightbox();
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      navigateScreenshotLightbox("prev");
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      navigateScreenshotLightbox("next");
      return;
    }
  }

  // Plain arrows walk the release calendar while its search field is not focused.
  if (
    (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
    !e.altKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.shiftKey &&
    isReleaseCalendarOpen() &&
    !isReleaseStoresOpen()
  ) {
    const active = document.activeElement as HTMLElement | null;
    const typing = Boolean(
      active &&
        (active instanceof HTMLInputElement ||
          active instanceof HTMLTextAreaElement ||
          active instanceof HTMLSelectElement ||
          active.isContentEditable),
    );
    // An empty search box has no caret to move, so keep the month shortcut.
    const emptySearch =
      active instanceof HTMLInputElement &&
      active.classList.contains("calendar-search-input") &&
      active.value.length === 0;
    if (!typing || emptySearch) {
      e.preventDefault();
      stepReleaseCalendarMonth(e.key === "ArrowLeft" ? -1 : 1);
      if (emptySearch) {
        document.querySelector<HTMLInputElement>(".calendar-search-input")?.focus();
      }
      return;
    }
  }

  if (e.key === "Escape") {
    // The couch keyboard, controller map and menu sit above every page and own
    // Escape before the dialog stack.
    if (couchBack()) return;
    // The restore preview sits above every page and owns Escape first.
    if (cancelRestorePreview()) return;
    // The password prompt sits above every page and owns Escape while it is open.
    if (cancelPassword()) return;
    // A text prompt (save backup label) layers above it in the same slot.
    if (cancelText()) return;
    // The store picker sits above the calendar and owns Escape first.
    if (cancelReleaseStores()) return;
    // A running search clears before the calendar itself closes.
    if (cancelReleaseCalendarSearch()) return;
    // The release calendar is a page-level modal.
    if (cancelReleaseCalendar()) return;
    // The countdown sits above every page and owns Escape while it is open.
    if (cancelFinishCountdown()) return;
    // The shared choice/confirm dialogs own Escape while they are open.
    if (cancelChoice()) return;
    if (cancelConfirm()) return;
    // The task manager's detail card closes like any other modal.
    if (document.getElementById("tm-detail-root")) {
      closeTaskDetail();
      return;
    }
    // The screenshot editor owns Escape while it is open.
    if (editorOpen()) {
      closeScreenshotEditor();
      return;
    }
    // The store-shot stage sits above the page; Escape closes it first.
    if (storeShotViewerOpen()) {
      closeStoreShot();
      return;
    }
    // The Screenshots page's lightbox owns Escape while it is open.
    if (pageLightboxOpen()) {
      closePageLightbox();
      repaintScreenshotsPage();
      return;
    }
    if (S.notifOpen) {
      closeNotifPanel();
      return;
    }
    if (S.activeMoveModalAppName) {
      if (S.isMovingGame) {
        toast(i18nT("move.inProgress"), "");
      } else {
        closeMoveGameModal();
      }
      return;
    }
    const changelogRoot = document.getElementById("changelog-root");
    if (changelogRoot && changelogRoot.innerHTML.trim()) {
      closeChangelogModal();
      return;
    }
    if (S.renameModalAppName) {
      closeRenameGameModal();
      return;
    }
    if (S.sortNameModalAppName) {
      closeSortNameModal();
      return;
    }
    if (S.isAdjustingLogo) {
      stopLogoHeroAdjust();
      return;
    }
    const coverRoot = document.getElementById("cover-modal-root");
    if (coverRoot && coverRoot.innerHTML.trim()) {
      closeCustomCoverModal();
      return;
    }
    if (collectionRoot && collectionRoot.innerHTML.trim()) {
      closeCollectionModal();
      return;
    }
    const hideRoot = document.getElementById("hide-games-root");
    if (hideRoot && hideRoot.innerHTML.trim()) {
      closeHideGamesModal();
      return;
    }
    const hideAchRoot = document.getElementById("hide-achievements-root");
    if (hideAchRoot && hideAchRoot.innerHTML.trim()) {
      closeHideAchievementsModal();
      return;
    }
    if (document.getElementById("profile-banner-modal")) {
      closeProfileBannerModal();
      return;
    }
    if (document.getElementById("profile-unlocks-modal")) {
      closeUnlocksModal();
      return;
    }
    if (document.getElementById("avatar-manage-modal")) {
      closeAvatarModal();
      return;
    }
    if (document.getElementById("profile-name-modal")) {
      closeChangeNameModal();
      return;
    }
    if (playtimeRoot && playtimeRoot.innerHTML.trim()) {
      closeEditPlaytimeModal();
      return;
    }
    if (manageRoot && manageRoot.innerHTML.trim()) {
      // The header's search field closes first; the panel itself stays open.
      if (manageSearchOpen()) {
        setManageSearchOpen(false);
        return;
      }
      closeManagePopup();
      return;
    }
    if (S.selectiveInstallOptions) {
      closeSelectiveModal();
      return;
    }
    if (S.isColRailOpen) {
      // The collections drawer: Escape clears a typed search first,
      // then closes the drawer.
      const railSearch = document.activeElement instanceof HTMLInputElement && document.activeElement.id === "col-rail-search"
        ? document.activeElement
        : null;
      if (railSearch && railSearch.value.length > 0) clearCollectionRailSearch();
      else closeCollectionRailDrawer();
      return;
    }
    if (document.activeElement instanceof HTMLInputElement && document.activeElement.id === "col-rail-search") {
      if (document.activeElement.value.length > 0) {
        clearCollectionRailSearch();
      } else if (S.colRailSearchOpen) {
        toggleCollectionRailSearch(false);
      } else {
        document.activeElement.blur();
      }
      return;
    }
    if (document.activeElement instanceof HTMLInputElement && document.activeElement.id === "lib-split-search") {
      if (document.activeElement.value.length > 0) {
        syncSplitTreeFilter("");
      } else {
        document.activeElement.blur();
      }
      return;
    }
    if (S.libOpenMenu) {
      closeLibraryMenus();
      return;
    }
    const openRailDetail = document.querySelector<HTMLDetailsElement>(".col-rail-create[open]");
    if (openRailDetail) {
      openRailDetail.open = false;
      return;
    }
    if (document.activeElement instanceof HTMLInputElement && document.activeElement.id === "lib-search-input") {
      const searchEl = document.activeElement;
      if (searchEl.value.length > 0) {
        applyLibrarySearch("");
      } else {
        searchEl.blur();
      }
      return;
    }
    if (S.isFilterPanelOpen) {
      const activeFacet = document.activeElement instanceof HTMLInputElement && document.activeElement.dataset.facetSearch
        ? document.activeElement
        : null;
      if (activeFacet && activeFacet.value.length > 0) {
        activeFacet.value = "";
        activeFacet.closest(".lib-filter-section")?.querySelectorAll<HTMLElement>("[data-facet-name]").forEach((row) => {
          row.hidden = false;
        });
        return;
      }
      closeLibFilterPanel();
      return;
    }
    // An open dropdown in the game page closes first: Escape on the `...` menu
    // must not throw the whole page away.
    if (S.isGameMoreMenuOpen || S.isVersionDropdownOpen) {
      S.isGameMoreMenuOpen = false;
      S.isVersionDropdownOpen = false;
      document.getElementById("game-more-menu")?.classList.remove("show");
      document.getElementById("version-dropdown-menu")?.classList.remove("show");
      document.querySelector<HTMLElement>('[data-act="game-more-menu"]')?.setAttribute("aria-expanded", "false");
      document.querySelector<HTMLElement>(".gp-version-trigger")?.setAttribute("aria-expanded", "false");
      return;
    }
    if (document.activeElement instanceof HTMLInputElement && document.activeElement.id === "profile-search") {
      const searchEl = document.activeElement;
      if (searchEl.value.length > 0) {
        searchEl.value = "";
        S.profileSearchQuery = "";
        resetProfileCards();
        document.getElementById("profile-search-clear-btn")?.setAttribute("hidden", "");
        const kbd = document.querySelector<HTMLElement>(".profile-search-kbd");
        if (kbd) kbd.hidden = false;
        const gridEl = document.getElementById("profile-games-grid");
        if (gridEl) gridEl.innerHTML = renderProfileGrid(filteredProfileGames(profileListGames()));
      } else {
        searchEl.blur();
      }
      return;
    }
    if (document.activeElement instanceof HTMLInputElement && document.activeElement.id === "exophase-search") {
      const searchEl = document.activeElement;
      if (searchEl.value.length > 0) {
        searchEl.value = "";
        S.exophaseSearchQuery = "";
        S.exophaseGameCount = 60;
        document.getElementById("exophase-search-clear-btn")?.setAttribute("hidden", "");
        patchExophaseGamesGrid();
      } else {
        searchEl.blur();
      }
      return;
    }
    // The achievements detail no longer has its own dismissal level: Escape
    // closes the full-page game overlay. The Split pane's embedded game page is
    // part of the library view and stays mounted.
    const embeddedGame = isSplitGamePageOpen();
    const hadModal = Boolean(modalRoot.firstElementChild);
    if (!embeddedGame) closeGamePage();
    // Escape at the root of the classic couch shell is a second exit route for
    // keyboard users; an open page must consume the press first. The embedded
    // Split pane is part of the library workspace, not a modal, so it must not
    // trap Full Screen Mode.
    if (!hadModal && S.isFullscreen) void setFullscreenMode(false);
  }
  if (
    S.view === "library" &&
    !isGameOverlayOpen() &&
    !modalLayerOpen() &&
    e.key === "/" &&
    !e.shiftKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey
  ) {
    const active = document.activeElement as HTMLElement | null;
    const isTyping = Boolean(
      active &&
        (active instanceof HTMLInputElement ||
          active instanceof HTMLTextAreaElement ||
          active instanceof HTMLSelectElement ||
          active.isContentEditable),
    );
    if (!isTyping) {
      const input = document.getElementById("lib-search-input") as HTMLInputElement | null;
      if (input) {
        e.preventDefault();
        closeLibraryMenus();
        input.focus();
        input.select();
      }
    }
  }
  if (
    S.view === "profile" &&
    !modalRoot.firstElementChild &&
    !e.altKey &&
    !e.ctrlKey &&
    !e.metaKey
  ) {
    const active = document.activeElement as HTMLElement | null;
    const isTyping = Boolean(
      active &&
        (active instanceof HTMLInputElement ||
          active instanceof HTMLTextAreaElement ||
          active instanceof HTMLSelectElement ||
          active.isContentEditable),
    );
    if (e.key === "/" && !e.shiftKey && !isTyping) {
      const profileSearch = document.getElementById("profile-search") as HTMLInputElement | null;
      if (profileSearch) {
        e.preventDefault();
        profileSearch.focus();
        profileSearch.select();
        return;
      }
    }
    if (
      !isTyping &&
      !e.shiftKey &&
      (e.key === "Enter" || e.key === " ") &&
      active &&
      active.matches(".profile-ach-card, .profile-game-row")
    ) {
      e.preventDefault();
      active.click();
      return;
    }
    if (
      !isTyping &&
      !e.shiftKey &&
      (e.key === "ArrowRight" || e.key === "ArrowLeft" || e.key === "ArrowDown" || e.key === "ArrowUp") &&
      active
    ) {
      const cardSelector = ".profile-ach-card, .profile-game-row, .profile-unlock-card, .profile-recent-card, .profile-showcase-main, .play-top-row";
      const card = active.matches(cardSelector) ? active : active.closest<HTMLElement>(cardSelector);
      const container = card?.closest<HTMLElement>(
        ".profile-ach-list, .profile-unlock-row, .profile-recent-row, .profile-showcase-row, .play-top-list",
      );
      if (card && container) {
        const items = Array.from(container.querySelectorAll<HTMLElement>(cardSelector));
        const idx = items.indexOf(card);
        if (idx !== -1 && items.length > 1) {
          const firstTop = items[0].offsetTop;
          let cols = 1;
          for (let i = 1; i < items.length; i++) {
            if (Math.abs(items[i].offsetTop - firstTop) <= 4) cols++;
            else break;
          }
          let nextIdx = idx;
          if (e.key === "ArrowRight") nextIdx = Math.min(items.length - 1, idx + 1);
          else if (e.key === "ArrowLeft") nextIdx = Math.max(0, idx - 1);
          else if (e.key === "ArrowDown") nextIdx = Math.min(items.length - 1, idx + cols);
          else if (e.key === "ArrowUp") nextIdx = Math.max(0, idx - cols);
          if (nextIdx !== idx) {
            e.preventDefault();
            items[nextIdx].focus();
            return;
          }
        }
      }
    }
  }
  if (e.key === "Enter") {
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && activeEl.id === "password-dialog-input") {
      e.preventDefault();
      answerPassword();
      return;
    }
    if (activeEl && activeEl.id === "text-dialog-input") {
      e.preventDefault();
      answerText();
      return;
    }
    if (activeEl && activeEl.id === "sgdb-search-input" && S.activeCustomCoverAppName) {
      e.preventDefault();
      searchAndLoadSteamGrid(S.activeCustomCoverAppName);
      return;
    }
    if (activeEl && activeEl.id === "modal-sgdb-key-input" && S.activeCustomCoverAppName) {
      e.preventDefault();
      const key = (activeEl as HTMLInputElement).value.trim();
      if (!key) {
        toast(i18nT("cover.needKey"), "err");
        return;
      }
      epicSetSteamGridKey(key)
        .then(() => {
          S.steamGridApiKey = key;
          toast(i18nT("cover.keySaved"), "ok");
          renderCustomCoverModalContent(S.activeCustomCoverAppName);
          void searchAndLoadSteamGrid(S.activeCustomCoverAppName, S.sgdbSearchQuery);
        })
        .catch((err) => toast(String(err), "err"));
      return;
    }
    if (activeEl && activeEl.id === "custom-cover-url-input") {
      e.preventDefault();
      const val = (activeEl as HTMLInputElement).value.trim();
      if (val) {
        S.sgdbSelectedCoverUrl = val;
        const previewWrapper = document.querySelector(".cover-preview-card") as HTMLElement | null;
        if (previewWrapper) {
          previewWrapper.innerHTML = `
            <img id="cover-preview-img" src="${esc(val)}" alt="${i18nT("cover.previewAlt")}" />
            <div class="cover-preview-badge">${i18nT("cover.preview")}</div>
          `;
        }
      }
      return;
    }
  }
  if (
    S.view === "library" &&
    !isGameOverlayOpen() &&
    (e.key === "ArrowDown" || e.key === "ArrowUp") &&
    !e.altKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.shiftKey
  ) {
    const active = document.activeElement as HTMLElement | null;
    const splitTree = active?.closest<HTMLElement>("#lib-split-tree");
    if (splitTree) {
      const rows = Array.from(splitTree.querySelectorAll<HTMLButtonElement>(".lib-split-row")).filter((el) => el.offsetParent !== null);
      const idx = rows.indexOf(active as HTMLButtonElement);
      if (idx !== -1 && rows.length > 1) {
        const nextIdx = Math.max(0, Math.min(rows.length - 1, idx + (e.key === "ArrowDown" ? 1 : -1)));
        if (nextIdx !== idx) {
          e.preventDefault();
          const next = rows[nextIdx];
          next.focus();
          next.scrollIntoView({ block: "nearest" });
          if (next.dataset.id) selectSplitGame(next.dataset.id);
          return;
        }
      }
    }
    const colRail = active?.closest<HTMLElement>("#col-rail");
    if (colRail && !(active instanceof HTMLInputElement)) {
      const rows = Array.from(colRail.querySelectorAll<HTMLButtonElement>(".col-rail-row")).filter((el) => el.offsetParent !== null);
      const idx = rows.indexOf(active as HTMLButtonElement);
      if (idx !== -1 && rows.length > 1) {
        const nextIdx = Math.max(0, Math.min(rows.length - 1, idx + (e.key === "ArrowDown" ? 1 : -1)));
        if (nextIdx !== idx) {
          e.preventDefault();
          const next = rows[nextIdx];
          next.focus();
          next.scrollIntoView({ block: "nearest" });
          return;
        }
      }
    }
  }
  if (
    S.view === "library" &&
    !isGameOverlayOpen() &&
    !modalLayerOpen() &&
    (e.ctrlKey || e.metaKey) &&
    !e.altKey &&
    !e.shiftKey &&
    e.key.toLowerCase() === "b"
  ) {
    e.preventDefault();
    closeLibraryMenus();
    toggleCollectionRail();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
    const s = (
      (S.view === "profile" && S.profileTab === "exophase"
        ? document.getElementById("exophase-search")
        : null) ||
      (S.view === "library" && !isGameOverlayOpen()
        ? document.getElementById("lib-search-input")
        : null) ||
      document.getElementById("search") ||
      document.getElementById("profile-search")
    ) as HTMLInputElement | null;
    if (s) {
      e.preventDefault();
      closeLibraryMenus();
      s.focus();
      s.select?.();
    }
  }
});

/**
 * Reads a picked cover file into the modal preview and leaves the data URL in
 * `S.sgdbSelectedCoverUrl` for the Save action. Downscaling happens first: a
 * raw photo overruns the localStorage quota and the save would throw.
 */
function applyPickedCoverFile(file: File): void {
  void readCoverFile(file, S.activeCoverTarget)
    .then((result) => {
      S.sgdbSelectedCoverUrl = result;
      const urlInput = document.getElementById("custom-cover-url-input") as HTMLInputElement | null;
      const previewWrapper = document.querySelector(".cover-preview-card") as HTMLElement | null;
      if (urlInput) urlInput.value = result;
      if (previewWrapper) {
        previewWrapper.innerHTML = `
          <img id="cover-preview-img" src="${result}" alt="${i18nT("cover.previewAlt")}" />
          <div class="cover-preview-badge">${i18nT("cover.localFile")}</div>
        `;
      }
    })
    .catch(() => toast(i18nT("cover.fileUnreadable"), "err"));
}

document.addEventListener("change", (e) => {
  const target = e.target as HTMLInputElement;
  const caseColorInput = target?.closest?.<HTMLInputElement>('input[data-act="set-case-store-color"]');
  if (caseColorInput) {
    const store = caseColorInput.dataset.store;
    const hex = caseColorInput.value;
    if (store && /^#[0-9a-fA-F]{6}$/.test(hex)) {
      if (!S.caseStoreColors) S.caseStoreColors = {};
      S.caseStoreColors[store] = hex;
      try {
        localStorage.setItem(CASE_STORE_COLORS_KEY, JSON.stringify(S.caseStoreColors));
      } catch {
        /* ignore */
      }
      syncCaseCustomStoreColors();
      render();
    }
    return;
  }
  const achColorInput = target?.closest?.<HTMLInputElement>('input[data-act="set-ach-custom-accent"]');
  if (achColorInput) {
    const hex = achColorInput.value;
    if (/^#[0-9a-fA-F]{6}$/.test(hex)) {
      const next = { ...S.achievementNotificationOptions, customAccent: hex, cardTheme: "custom" };
      S.achievementNotificationOptions = next;
      void import("../../steam").then((mod) => mod.achievementSetNotificationOptions(next)).catch(() => {});
      render();
    }
    return;
  }
  if (target?.classList?.contains("selective-checkbox") && target.closest(".settings-hidden-list")) {
    const btn = document.getElementById("hidden-show-selected") as HTMLButtonElement | null;
    if (btn) btn.disabled = !document.querySelector(".settings-hidden-list .selective-checkbox:checked");
    return;
  }
  if (target && target.id === "app-icon-file-input" && target.files && target.files[0]) {
    const file = target.files[0];
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      if (result) {
        S.customAppIcon = result;
        S.appIcon = "custom";
        try {
          localStorage.setItem(CUSTOM_APP_ICON_KEY, result);
          localStorage.setItem(APP_ICON_KEY, "custom");
        } catch {
          /* ignore */
        }
        applyWinbarAppIcon();
        render();
      }
    };
    reader.readAsDataURL(file);
    return;
  }
  if (target && target.id === "custom-cover-file-input" && target.files && target.files[0]) {
    const file = target.files[0];
    // Clearing the field lets the same file be picked again after a retry.
    target.value = "";
    applyPickedCoverFile(file);
    return;
  }
  if (target && target.id === "studio-filter") {
    return;
  }




  if (target && target.id === "download-limit") {
    const raw = Number(target.value.replace(",", "."));
    // A positive cap below 0.1 Mbit/s would make a single relay chunk outlive
    // Legendary's read timeout, so the backend raises it to this same floor.
    const mbps = Number.isFinite(raw) ? (raw > 0 ? Math.min(10_000, Math.max(0.1, raw)) : 0) : 0;
    S.downloadLimitMbps = mbps;
    target.value = String(mbps);
    const hint = document.getElementById("download-limit-mb");
    if (hint) hint.textContent = mbps > 0 ? `≈ ${(mbps / 8).toFixed(2)} MB/s` : "";
    void epicSetDownloadLimit(mbps).catch(() => undefined);
    return;
  }
  if (target && target.id === "auto-update-time") {
    const v = target.value.trim();
    // Plain text field: accept "3:00" and "0300" too, but only real times.
    const match = v.match(/^(\d{1,2}):?(\d{2})$/);
    const hours = match ? Number(match[1]) : -1;
    const minutes = match ? Number(match[2]) : -1;
    if (match && hours <= 23 && minutes <= 59) {
      const norm = `${String(hours).padStart(2, "0")}:${match[2]}`;
      S.autoUpdateTime = norm;
      localStorage.setItem(AUTO_UPDATE_TIME_KEY, norm);
      target.value = norm;
      scheduleAutoUpdate();
    } else {
      target.value = S.autoUpdateTime;
    }
    return;
  }
  if (target && (target as HTMLElement).id === "ach-sort-select") {
    S.achSortOrder = (target as unknown as HTMLSelectElement).value as any;
    if (S.currentModalAppName) {
      openEpicModal(S.currentModalAppName, false, false);
    }
    return;
  }
  if (target && target.id === "ss-hotkey-select") {
    const code = parseInt(target.value, 10);
    if (code && code > 0) {
      S.screenshotHotkey = code;
      const found = S.PRESET_HOTKEYS.find((k) => k.code === code);
      const name = found ? found.name.split(" ")[0] : `Key_${code}`;
      S.screenshotHotkeyName = name;
      localStorage.setItem(SS_HOTKEY_KEY, String(code));
      localStorage.setItem(SS_HOTKEY_NAME_KEY, name);
      if (isTauri) void epicSetScreenshotHotkey(code);
      toast(i18nT("ss.hotkeyUpdated", { key: name }), "ok");
      render();
    }
    return;
  }
  if (target && target.id === "clip-hotkey-select") {
    const code = parseInt(target.value, 10);
    if (code && code > 0) {
      const found = S.PRESET_HOTKEYS.find((k) => k.code === code);
      const name = found ? found.name.split(" ")[0] : `Key_${code}`;
      localStorage.setItem(CLIP_HOTKEY_KEY, String(code));
      localStorage.setItem(CLIP_HOTKEY_NAME_KEY, name);
      // The switch decides whether the recorder is armed, not the picker: with
      // recording off the key is only stored, so a chosen hotkey can no longer
      // start a clip behind a disabled toggle.
      pushClipSettings();
      toast(i18nT("ss.hotkeyUpdated", { key: name }), "ok");
      render();
    }
    return;
  }
  if (target && target.id === "clip-max-min") {
    const minutes = Math.max(1, Math.min(60, Number((target as HTMLInputElement).value) || 5));
    localStorage.setItem(CLIP_MAX_MIN_KEY, String(minutes));
    if (isTauri) void clipSetOptions({ maxSecs: minutes * 60 });
    return;
  }
});

document.addEventListener("dragover", (e) => {
  const dropzone = (e.target as HTMLElement | null)?.closest<HTMLElement>(".cover-dropzone");
  if (dropzone) {
    e.preventDefault();
    dropzone.classList.add("is-dragover");
  }
});

document.addEventListener("dragleave", (e) => {
  const dropzone = (e.target as HTMLElement | null)?.closest<HTMLElement>(".cover-dropzone");
  if (dropzone) {
    dropzone.classList.remove("is-dragover");
  }
});

document.addEventListener("drop", (e) => {
  const dropzone = (e.target as HTMLElement | null)?.closest<HTMLElement>(".cover-dropzone");
  if (dropzone) {
    e.preventDefault();
    dropzone.classList.remove("is-dragover");
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type.startsWith("image/")) {
      applyPickedCoverFile(file);
    }
  }
});

/** Pending profile-search grid patch. Typing batches into one rebuild. */
let profileSearchTimer = 0;

/**
 * The achievement rail behaves like an accordion: opening "My notes & links"
 * folds away the guide and community block so the editor lands inside the rail
 * instead of below its scroll area. The opened section is scrolled into view so
 * the pane never looks cut off.
 */
document.addEventListener("click", (event) => {
  const summary = (event.target as HTMLElement | null)?.closest<HTMLElement>("summary");
  const section = summary?.closest<HTMLDetailsElement>("details[data-ach-section]");
  if (!section) return;
  requestAnimationFrame(() => {
    if (!section.open || !section.isConnected) return;
    document
      .querySelectorAll<HTMLDetailsElement>("details[data-ach-section][open]")
      .forEach((other) => {
        if (other !== section) other.open = false;
      });
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    section.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
  });
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  const target = event.target as HTMLElement | null;
  if (target?.id !== "ach-guide-url-input") return;
  event.preventDefault();
  document.querySelector<HTMLElement>('[data-act="ach-guide-add"]')?.click();
});

document.addEventListener("input", (e) => {
  const t = e.target as HTMLElement;
  if (t.id === "lib-search-input") {
    queueLibrarySearch((t as HTMLInputElement).value);
    return;
  }
  if (t.id === "col-rail-search") {
    S.colRailQuery = (t as HTMLInputElement).value;
    filterCollectionRailRows(S.colRailQuery);
    return;
  }
  if (t.id === "lib-split-search") {
    queueSplitTreeFilter((t as HTMLInputElement).value);
    return;
  }
  if (t.id === "backups-search") {
    S.backupsQuery = (t as HTMLInputElement).value;
    applyBackupsDomFilter();
    return;
  }
  if (t.id === "tm-search") {
    applyTaskFilter((t as HTMLInputElement).value);
    return;
  }
  if (t.id === "ach-note-input" && S.currentModalAppName) {
    const ach = t.dataset.ach;
    if (!ach) return;
    const appName = S.currentModalAppName;
    const value = (t as HTMLTextAreaElement).value;
    const max = (t as HTMLTextAreaElement).maxLength || 4000;
    const count = document.getElementById("ach-note-count");
    if (count) count.textContent = `${value.length} / ${max}`;
    const status = document.getElementById("ach-note-status");
    if (status) {
      status.textContent = i18nT("notes.saving");
      status.dataset.state = "saving";
    }
    queueAchievementNoteSave(appName, ach, value, (ok) => {
      if (S.currentModalAppName !== appName || S.achDetail !== ach) return;
      const state = document.getElementById("ach-note-status");
      if (!state) return;
      state.textContent = ok ? i18nT("notes.saved") : "";
      state.dataset.state = ok ? "saved" : "";
    });
    return;
  }
  const colorInput = t?.closest?.<HTMLInputElement>('input[data-act="set-case-store-color"]');
  if (colorInput) {
    const store = colorInput.dataset.store;
    const hex = colorInput.value;
    if (store && /^#[0-9a-fA-F]{6}$/.test(hex)) {
      if (!S.caseStoreColors) S.caseStoreColors = {};
      S.caseStoreColors[store] = hex;
      try {
        localStorage.setItem(CASE_STORE_COLORS_KEY, JSON.stringify(S.caseStoreColors));
      } catch {
        /* ignore */
      }
      syncCaseCustomStoreColors();
      const wrap = colorInput.closest(".case-store-ctrls");
      const swatch = colorInput.parentElement?.querySelector<HTMLElement>(".case-color-swatch");
      if (swatch) swatch.style.backgroundColor = hex;
      const hexSpan = wrap?.querySelector<HTMLElement>(".case-color-hex");
      if (hexSpan) hexSpan.textContent = hex.toUpperCase();
      const resetBtn = wrap?.querySelector<HTMLButtonElement>('[data-act="reset-case-store-color"]');
      if (resetBtn) resetBtn.disabled = false;
      const resetAllBtn = document.querySelector<HTMLButtonElement>('[data-act="reset-all-case-store-colors"]');
      if (resetAllBtn) resetAllBtn.disabled = false;
    }
    return;
  }
  // Facet search boxes only hide rows inside their own filter section; they
  // must not trigger a re-render or the input would lose focus.
  const facetInput = t?.closest?.("[data-facet-search]") as HTMLInputElement | null;
  if (facetInput) {
    const section = facetInput.closest(".lib-filter-section");
    const q = facetInput.value.trim().toLowerCase();
    section?.querySelectorAll<HTMLElement>("[data-facet-name]").forEach((row) => {
      row.hidden = q.length > 0 && !(row.dataset.facetName || "").includes(q);
    });
    return;
  }
  if (t && t.id === "install-dir-input") {
    S.installDialogDir = (t as HTMLInputElement).value;
    updateInstallFinalPath();
    return;
  }
  if (t && t.id === "ss-quality-slider") {
    const val = parseFloat((t as HTMLInputElement).value);
    S.screenshotCompressionQuality = val;
    localStorage.setItem(SS_QUALITY_KEY, String(val));
    const label = document.getElementById("ss-quality-val");
    if (label) label.textContent = `%${Math.round(val * 100)}`;
    return;
  }
  if (t.id === "ss-clip-start" || t.id === "ss-clip-end") {
    updateClipRangeNote();
    return;
  }
  if (t.id === "ss-clip-share-start" || t.id === "ss-clip-share-end") {
    updateClipShareNote();
    return;
  }
  if (t.id === "ach-search-input" && S.currentModalAppName) {
    S.achSearchQuery = (t as HTMLInputElement).value;
    const container = document.getElementById("ach-list-container");
    if (container) {
      const data = S.loadedAchievements.get(S.currentModalAppName);
      const s = summaryOf(S.currentModalAppName);
      if (data && s) {
        enrichAchievementsData(s.appName, data);
        const query = S.achSearchQuery.trim().toLowerCase();
        const filteredItems = data.achievements.filter((a) => {
          const isUnlocked = isAchievementUnlocked(a);
          if (S.activeAchFilter === "unlocked" && !isUnlocked) return false;
          if (S.activeAchFilter === "locked" && isUnlocked) return false;
          if (S.activeAchFilter === "hidden" && !a.hidden) return false;
          if (S.activeAchFilter === "edited" && !a.user_state) return false;
          if (
            S.activeAchFilter !== "hidden" &&
            a.hidden &&
            !isUnlocked &&
            !S.revealedAchievements.has(`${s.appName}:${a.name}`)
          ) return false;
          if (S.activeAchFilter === "near") {
            const progress = achievementProgress(a);
            if (isUnlocked || progress < 0.5 || progress >= 1) return false;
          }
          if (S.achTierFilter !== "all" && getAchTier(a) !== S.achTierFilter) return false;
          if (query) {
            const matchTitle = (a.display_name || a.name).toLowerCase().includes(query);
            const matchDesc = (a.description || "").toLowerCase().includes(query);
            if (!matchTitle && !matchDesc) return false;
          }
          return true;
        });
        const sortedItems = [...filteredItems].sort((a, b) => {
          if (S.achSortOrder === "rarity") {
            const ra = a.rarity?.percent ?? 100;
            const rb = b.rarity?.percent ?? 100;
            return ra - rb;
          }
          if (S.achSortOrder === "xp") return b.xp - a.xp;
          if (S.achSortOrder === "date") {
            const da = a.unlock_date ? new Date(a.unlock_date).getTime() : 0;
            const db = b.unlock_date ? new Date(b.unlock_date).getTime() : 0;
            return db - da;
          }
          return 0;
        });
        const hasDlc = data.achievements.some((a) => !a.is_base);
        container.innerHTML = renderAchievementSections(sortedItems, s, hasDlc, data.achievements);
      }
    }
    return;
  }
  if (t.id === "pt-hours-input" || t.id === "pt-minutes-input") {
    const h = parseInt((document.getElementById("pt-hours-input") as HTMLInputElement)?.value || "0", 10) || 0;
    const m = parseInt((document.getElementById("pt-minutes-input") as HTMLInputElement)?.value || "0", 10) || 0;
    const lpSelect = document.getElementById("pt-last-played-select") as HTMLSelectElement | null;
    if (lpSelect) {
      if (h > 0 || m > 0) {
        if (!lpSelect.value) {
          lpSelect.value = "Daha önce oynandı (Epic Games)";
        }
      } else {
        if (lpSelect.value === "Daha önce oynandı (Epic Games)") {
          lpSelect.value = "";
        }
      }
    }
    return;
  }
  if (t.id === "sgdb-search-input") {
    S.sgdbSearchQuery = (t as HTMLInputElement).value;
    return;
  }
  if (t.id === "dlc-drawer-search" && S.currentModalAppName) {
    S.dlcSearchQuery = (t as HTMLInputElement).value;
    const s = summaryOf(S.currentModalAppName);
    const contentEl = document.getElementById("drawer-tab-content");
    if (s && contentEl && S.activeDrawerTab === "dlcs") {
      contentEl.innerHTML = renderDrawerDlcs(s);
      const searchInput = document.getElementById("dlc-drawer-search") as HTMLInputElement | null;
      if (searchInput) {
        searchInput.focus();
        searchInput.setSelectionRange(searchInput.value.length, searchInput.value.length);
      }
    }
    return;
  }
  if (t.id === "profile-search") {
    S.profileSearchQuery = (t as HTMLInputElement).value;
    const clearBtn = document.getElementById("profile-search-clear-btn");
    const kbd = document.querySelector<HTMLElement>(".profile-search-kbd");
    if (clearBtn) clearBtn.hidden = !S.profileSearchQuery;
    if (kbd) kbd.hidden = Boolean(S.profileSearchQuery);
    // Rebuilding the card grid on every keystroke re-creates every cover and
    // reads as the list reloading while typing; batch the patch like the
    // hide-achievements search does.
    if (profileSearchTimer) window.clearTimeout(profileSearchTimer);
    profileSearchTimer = window.setTimeout(() => {
      profileSearchTimer = 0;
      const grid = document.getElementById("profile-games-grid");
      if (!grid) return;
      resetProfileCards();
      grid.innerHTML = renderProfileGrid(filteredProfileGames(profileListGames()));
    }, 140);
    return;
  }
  if (t.id === "exophase-search") {
    S.exophaseSearchQuery = (t as HTMLInputElement).value;
    const clearBtn = document.getElementById("exophase-search-clear-btn");
    if (clearBtn) clearBtn.hidden = !S.exophaseSearchQuery;
    if (profileSearchTimer) window.clearTimeout(profileSearchTimer);
    profileSearchTimer = window.setTimeout(() => {
      profileSearchTimer = 0;
      S.exophaseGameCount = 60;
      patchExophaseGamesGrid();
    }, 140);
    return;
  }
  if (t.id === "move-target-input") {
    const val = (t as HTMLInputElement).value;
    S.selectedMoveTargetPath = val;
    const trimmed = val.trim();
    if (trimmed.length >= 2 && trimmed[1] === ":") {
      const letter = trimmed[0].toUpperCase();
      if (letter !== S.selectedMoveDriveLetter.toUpperCase()) {
        S.selectedMoveDriveLetter = letter;
        const cards = document.querySelectorAll(".move-drive-card");
        cards.forEach((c) => {
          const el = c as HTMLElement;
          if (el.dataset.drive?.toUpperCase() === letter) {
            el.classList.add("selected");
          } else {
            el.classList.remove("selected");
          }
        });
      }
    }
    updateMoveSpaceBadgeInPlace();
    return;
  }
  if (t.dataset.act === "logo-scale-input") {
    const appName = t.dataset.id || S.activeCustomCoverAppName || S.currentModalAppName || "";
    const pct = Number((t as HTMLInputElement).value);
    if (appName && Number.isFinite(pct)) {
      const next = setLogoScale(appName, pct / 100);
      const modalPct = document.getElementById("cover-logo-scale-pct");
      if (modalPct) modalPct.textContent = `${Math.round(next.scale * 100)}%`;
    }
    return;
  }
});

document.addEventListener("change", (e) => {
  const t = e.target as HTMLElement;
  if (t.id === "profile-sort-select") {
    S.profileSort = (t as HTMLSelectElement).value as typeof S.profileSort;
    localStorage.setItem(PROFILE_SORT_KEY, S.profileSort);
    resetProfileCards();
    render();
    return;
  }
  if (t.id === "exophase-sort-select") {
    S.exophaseSort = (t as HTMLSelectElement).value as typeof S.exophaseSort;
    S.exophaseGameCount = 60;
    patchExophaseGamesGrid();
    return;
  }
  if (t.id === "ss-cleanup-size" || t.id === "ss-cleanup-days") {
    const policy = ssCleanupPolicy();
    const value = Number((t as HTMLInputElement).value);
    if (t.id === "ss-cleanup-size") {
      policy.sizeGb = Math.max(1, Math.min(2000, Math.round(value) || policy.sizeGb));
    } else {
      policy.days = Math.max(1, Math.min(3650, Math.round(value) || policy.days));
    }
    ssSetCleanupPolicy(policy);
    return;
  }
  if (t.id === "epic-sort") {
    setTabSort((t as HTMLSelectElement).value as typeof S.epicSort);
    render();
    return;
  }
  const act = t.dataset.act;
  if (act === "toggle-anti-cheat-override") {
    const appName = S.currentModalAppName;
    if (!appName) return;
    const enabled = (t as HTMLInputElement).checked;
    const sum = summaryOf(appName);
    setOverlayAntiCheatOverride(appName, enabled, sum?.title || "");
    // The opt-in has to mean something: a manual block left on the same game
    // would keep the overlay off while the switch says on.
    if (enabled) clearOverlayBlock(appName);
    // The card answers in place: a repaint would throw away the reader's scroll
    // position over one checkbox.
    const notice = t.closest<HTMLElement>("#gp-ac-notice");
    notice?.classList.toggle("is-on", enabled);
    t.closest<HTMLElement>(".gp-ac-notice-toggle")?.classList.toggle("is-on", enabled);
    const state = notice?.querySelector<HTMLElement>("[data-ac-state]");
    if (state) {
      state.textContent = enabled ? i18nT("drawer.acNoticeOn") : i18nT("drawer.acNoticeOff");
    }
    // A running title must learn the choice now, not at its next status tick.
    if (sum && S.runningGames.has(appName)) {
      const blocked = overlayBlockedGames().some((item) => item.key === appName);
      void invoke("overlay_set_active_game", {
        appName,
        title: sum.title,
        disabled: blocked,
        installPath: sum.installPath || "",
        allowAntiCheat: enabled,
      }).catch(() => {});
    }
    toast(
      enabled ? i18nT("drawer.acNoticeEnabled") : i18nT("drawer.acNoticeDisabled"),
      "ok",
    );
    return;
  }
  if (act === "set-download-finish-action") {
    setDownloadFinishAction(normalizeDownloadFinishAction((t as HTMLSelectElement).value));
    render();
    return;
  }
  if (act === "steam-launch-account" || act === "steam-launch-offline") {
    const appId = t.dataset.id || "";
    const current = S.steamLaunchPrefs[appId] ?? { accountId: "", offline: false };
    const accountId = act === "steam-launch-account"
      ? (t as HTMLSelectElement).value
      : current.accountId;
    const offline = act === "steam-launch-offline"
      ? (t as HTMLInputElement).checked
      : current.offline;
    void steamSetLaunchPref(appId, accountId, offline)
      .then(() => {
        if (!accountId && !offline) delete S.steamLaunchPrefs[appId];
        else S.steamLaunchPrefs[appId] = { accountId, offline };
        toast(i18nT("steam.launchModeSaved"), "ok");
      })
      .catch((error: unknown) => toast(String(error), "err"));
    return;
  }
  if (act === "set-ui-scale") {
    const scale = Number((t as HTMLSelectElement).value);
    if ([80, 90, 100, 110, 125, 150].includes(scale)) {
      S.uiScale = scale;
      localStorage.setItem("efxlve-ui-scale", String(scale));
      void applyUiScale(scale);
      render();
    }
    return;
  }
  if (handleArchiveChange(t)) return;
  if (handleGameCompatChange(t)) return;
  // Compatibility selects (target, runner, runner version, umu toggle) live in
  // the settings page but are answered by their own module.
  if (act?.startsWith("compat-") && handleCompatAction(act, t)) return;
  if (act === "change-store-warm-limit") {
    const limit = parseInt((t as HTMLSelectElement).value, 10);
    setStoreWarmLimit(limit);
    render();
    return;
  }
  if (act === "change-store-idle-timeout") {
    const timeout = parseInt((t as HTMLSelectElement).value, 10);
    setStoreIdleTimeout(timeout);
    render();
    return;
  }
  if (act === "change-app-idle-discard") {
    const mins = parseInt((t as HTMLSelectElement).value, 10);
    if (Number.isFinite(mins)) setAppIdleDiscardMins(mins);
    render();
    return;
  }
  if (act === "lib-page-size") {
    // Shared by the library pagination bar and the Settings > Appearance row.
    S.libPageSize = normalizeLibraryPageSize((t as HTMLSelectElement).value);
    localStorage.setItem(LIB_PAGE_SIZE_KEY, String(S.libPageSize));
    S.libPage = 1;
    render();
    return;
  }
  if (act === "set-cover-size") {
    // Shared by Settings > Appearance and the library View menu.
    setCoverSize((t as HTMLSelectElement).value);
    return;
  }
  if (act === "set-list-density") {
    // Shared by Settings > Appearance and the list View menu.
    setListDensity((t as HTMLSelectElement).value);
    return;
  }
  if (act === "startup-tab") {
    const val = (t as HTMLSelectElement).value as StartupTab;
    if (val) {
      S.startupTab = val;
      localStorage.setItem(STARTUP_TAB_KEY, val);
      if (val === "installed") {
        S.activeCollectionId = null;
        S.epicFilter = "installed";
        S.epicSort = S.tabSorts.installed ?? S.tabSorts.all;
      } else if (val === "fav") {
        S.activeCollectionId = "fav";
        S.epicFilter = "all";
        S.epicSort = S.tabSorts.fav ?? S.tabSorts.all;
      } else if (val === "recent") {
        S.activeCollectionId = null;
        S.epicFilter = "all";
        S.epicSort = "recent";
      } else if (val === "platinum") {
        S.activeCollectionId = null;
        S.epicFilter = "platinum";
        S.epicSort = S.tabSorts.platinum ?? S.tabSorts.all;
      } else if (val === "uncategorized") {
        S.activeCollectionId = "uncategorized";
        S.epicFilter = "all";
        S.epicSort = S.tabSorts.collections ?? S.tabSorts.all;
      } else if (val.startsWith("col:")) {
        S.activeCollectionId = val.slice(4);
        S.epicFilter = "all";
        S.epicSort = S.tabSorts.collections ?? S.tabSorts.all;
      } else {
        S.activeCollectionId = null;
        S.epicFilter = "all";
        S.epicSort = S.tabSorts.all;
      }
      render();
    }
    return;
  }
  if (act === "manage-toggle-autoupdate" && S.activeManageSettings) {
    S.activeManageSettings.autoUpdate = (t as HTMLInputElement).checked;
    epicSaveGameSettings(S.activeManageSettings)
      .then(() => toast(i18nT(S.activeManageSettings?.autoUpdate ? "manage.autoUpdateOn" : "manage.autoUpdateOff"), ""))
      .catch((err) => toast(String(err), "err"));
  } else if (act === "manage-toggle-priority" && S.activeManageSettings) {
    S.activeManageSettings.highPriority = (t as HTMLInputElement).checked;
    epicSaveGameSettings(S.activeManageSettings)
      .then(() => toast(i18nT(S.activeManageSettings?.highPriority ? "manage.priorityOn" : "manage.priorityOff"), ""))
      .catch((err) => toast(String(err), "err"));
  } else if (act === "manage-toggle-cloud" && S.activeManageSettings) {
    S.activeManageSettings.cloudSavesEnabled = (t as HTMLInputElement).checked;
    epicSaveGameSettings(S.activeManageSettings)
      .then(() => toast(i18nT(S.activeManageSettings?.cloudSavesEnabled ? "manage.cloudOn" : "manage.cloudOff"), ""))
      .catch((err) => toast(String(err), "err"));
  } else if (act === "manage-toggle-auto-backup" && S.activeManageSettings) {
    S.activeManageSettings.backupExcluded = !(t as HTMLInputElement).checked;
    epicSaveGameSettings(S.activeManageSettings)
      .then(() => toast(i18nT(!S.activeManageSettings?.backupExcluded ? "manage.autoBackupOn" : "manage.autoBackupOff"), ""))
      .catch((err) => toast(String(err), "err"));
  } else if (act === "backups-toggle-include") {
    const key = t.dataset.id;
    if (key) {
      const included = (t as HTMLInputElement).checked;
      void (async () => {
        try {
          const settings = await epicGetGameSettings(key);
          settings.backupExcluded = !included;
          await epicSaveGameSettings(settings);
          updateBackupsIncluded(key, included);
          toast(i18nT(included ? "manage.autoBackupOn" : "manage.autoBackupOff"), "");
        } catch (error) {
          toast(String(error), "err");
          render();
        }
      })();
    }
  } else if (act === "install-toggle-autoupdate") {
    S.installDialogAutoUpdate = (t as HTMLInputElement).checked;
  } else if (act === "install-toggle-shortcut") {
    S.installDialogShortcut = (t as HTMLInputElement).checked;
  } else if (act === "install-toggle-dlcs") {
    S.installDialogWithDlcs = (t as HTMLInputElement).checked;
  } else if (act === "install-select-language") {
    const language = (t as HTMLSelectElement).value;
    S.installDialogLanguage = language;
    const appName = S.installDialogAppName;
    if (appName) {
      S.installDialogLoading = true;
      renderInstallDialog();
      void gogInstallSize(appName, language)
        .then((size) => {
          if (S.installDialogAppName !== appName || S.installDialogLanguage !== language) return;
          if (size) {
            S.installDialogDownloadSize = size.downloadBytes;
            S.installDialogDiskSize = size.diskBytes;
            S.installDialogLanguages = size.languages ?? [];
          }
          S.installDialogLoading = false;
          renderInstallDialog();
        })
        .catch(() => {
          if (S.installDialogAppName !== appName) return;
          S.installDialogLoading = false;
          renderInstallDialog();
        });
    }
  } else if (act === "selective-toggle-tag") {
    const tag = t.dataset.tag;
    if (tag) {
      if ((t as HTMLInputElement).checked) {
        S.selectedInstallTags.add(tag);
      } else {
        S.selectedInstallTags.delete(tag);
      }
      if (S.installDialogAppName) renderInstallDialog();
      else renderSelectiveModal();
    }
  } else if (act === "selective-toggle-dlc") {
    const dlc = t.dataset.dlc;
    if (dlc) {
      if ((t as HTMLInputElement).checked) {
        S.selectedDlcAppIds.add(dlc);
      } else {
        S.selectedDlcAppIds.delete(dlc);
      }
      if (S.installDialogAppName) renderInstallDialog();
      else renderSelectiveModal();
    }
  } else if (act === "dlc-toggle-install") {
    const app = t.dataset.app;
    const dlcId = t.dataset.dlc;
    const isChecked = (t as HTMLInputElement).checked;
    if (app && dlcId) {
      if (isChecked) {
        toast(i18nT("dlc.installing"), "");
        epicInstallGame(dlcId)
          .then(() => {
            toast(i18nT("dl.dlcQueued"), "ok");
            // Queued is not installed. The old `installed = true` here made an
            // uninstalled DLC look finished until the next library sync; the
            // parent's cached rows are dropped when the transfer completes.
          })
          .catch((err) => {
            (t as HTMLInputElement).checked = false;
            toast(i18nT("dl.dlcInstallFailed", { msg: String(err) }), "err");
          });
      } else {
        toast(i18nT("dl.dlcRemoving"), "");
        epicUninstallGame(dlcId)
          .then(() => {
            toast(i18nT("dl.dlcRemoved"), "ok");
            const cached = S.dlcCache.get(app);
            if (cached) {
              const item = cached.dlcs.find((d) => d.appId === dlcId);
              if (item) item.installed = false;
            }
          })
          .catch((err) => {
            (t as HTMLInputElement).checked = true;
            toast(i18nT("dl.dlcRemoveFailed", { msg: String(err) }), "err");
          });
      }
    }
  }
});

let totopRaf = 0;
viewEl.addEventListener("scroll", () => {
  if (totopRaf) return;
  totopRaf = requestAnimationFrame(() => {
    totopRaf = 0;
    const totop = document.getElementById("totop");
    if (totop) totop.classList.toggle("show", viewEl.scrollTop > 600);
  });
}, { passive: true });

// Mouse navigation buttons (back: 3, forward: 4)
window.addEventListener("mouseup", (e) => {
  if (e.button === 3) {
    e.preventDefault();
    navGoBack();
  } else if (e.button === 4) {
    e.preventDefault();
    navGoForward();
  }
});

window.addEventListener("focus", () => {
  if (isTauri) void refreshSteamInstalled();
});

// Enter key shortcut on authentication code input
document.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const t = e.target as HTMLElement | null;
    if (t && t.id === "epic-code") {
      e.preventDefault();
      const input = t as HTMLInputElement;
      void epicDoLogin(input.value);
    } else if (t && t.id === "gog-code") {
      e.preventDefault();
      const input = t as HTMLInputElement;
      void gogLoginWithCode(input.value);
    } else if (t && (t.id === "steam-user" || t.id === "steam-pass")) {
      e.preventDefault();
      void submitSteamCredentials();
    } else if (t && t.id === "steam-guard") {
      e.preventDefault();
      void submitSteamGuardCode();
    } else if (t && t.id === "profile-exophase-quick-input") {
      e.preventDefault();
      document.querySelector<HTMLButtonElement>('[data-act="profile-exophase-connect"]')?.click();
    }
  }
});
