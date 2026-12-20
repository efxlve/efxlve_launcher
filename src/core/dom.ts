/**
 * Cached references to the root DOM containers and shared modal helpers.
 *
 * These elements exist in `index.html` before the module loads, so they are
 * resolved once at import time instead of being queried on every render. This
 * keeps hot paths free of repeated `getElementById` calls.
 */

import { syncGameSceneRest } from "./game-scene";
import { updatePageHeader, updateSidebarActive } from "./nav";
import { syncSidebarGameActive } from "./sidebar-games";
import { releaseLogoImages } from "./picture-cache";
import { presenceSync, updateGamepadHud } from "./render";
import { S } from "./state";

/** Main view container that renders the active page. */
export const viewEl = document.getElementById("view") as HTMLElement;
/** Game detail drawer (modal) root. */
export const modalRoot = document.getElementById("modal-root") as HTMLElement;
/** Selective install modal root. */
export const selectiveRoot = document.getElementById("selective-root") as HTMLElement;
/** Install location dialog root. */
export const installRoot = document.getElementById("install-root") as HTMLElement;
/** Game manage popup root. Sits under playtime, cover and move dialogs. */
export const manageRoot = document.getElementById("manage-root") as HTMLElement;
/** Playtime editor modal root. */
export const playtimeRoot = document.getElementById("playtime-root") as HTMLElement;
/** Cross-drive move modal root. */
export const moveModalRoot = document.getElementById("move-modal-root") as HTMLElement;
/** Toast notification container. */
export const toastsEl = document.getElementById("toasts") as HTMLElement;
/** Download counter badge in the top navigation. */
export const dlBadge = document.getElementById("dl-badge") as HTMLElement;
/** Context menu root (may be absent in minimal layouts). */
export const ctxRoot = document.getElementById("ctx-root") as HTMLElement | null;
/** Collections modal root. */
export const collectionRoot = document.getElementById("collection-root");
/** Storage manager modal root. */
export const storageRoot = document.getElementById("storage-root");
/** Changelog modal root. */
export const changelogRoot = document.getElementById("changelog-root");
/** Custom games modal root. */
export const customGameRoot = document.getElementById("custom-game-root") as HTMLElement;
/** Feedback report dialog root. */
export const feedbackRoot = document.getElementById("feedback-root") as HTMLElement;
/** Confirmation dialog root. Owns its own high layer so an ask always paints
 * above whichever modal opened it (the manage popup included). */
export const confirmRoot = document.getElementById("confirm-root") as HTMLElement;
/** Theme designer & importer modal root. */
export const themeModalRoot = document.getElementById("theme-modal-root") as HTMLElement;

/** Split library's right-hand pane while Split view is mounted, otherwise null. */
export function splitGameHost(): HTMLElement | null {
  if (S.view !== "library" || S.epicViewMode !== "split") return null;
  return document.getElementById("lib-split-detail");
}

/** Root hosting the open game page: the #modal-root overlay or the Split pane. */
export function gamePageRoot(): HTMLElement {
  if (modalRoot?.firstElementChild) return modalRoot;
  return splitGameHost() ?? modalRoot;
}

/** True while the open game page is embedded in the Split library pane. */
export function isSplitGamePageOpen(): boolean {
  return Boolean(S.splitGameAppName) && splitGameHost() !== null;
}

/** True while the game page covers the content area from #modal-root. */
export function isGameOverlayOpen(): boolean {
  return Boolean(S.currentModalAppName) && !isSplitGamePageOpen();
}

/**
 * Close the game page and refresh the gamepad HUD. With `keepSplitGame`, only
 * the overlay host is cleared while a mounted Split embedded game page stays.
 */
export function closeModal(keepSplitGame = false): void {
  const splitDetail = document.getElementById("lib-split-detail");
  const hadSplitGame = Boolean(splitDetail?.querySelector(".game-hub"));
  if (keepSplitGame && hadSplitGame) {
    // Dismissing a dialog over the Split workspace must not tear down its
    // embedded game page (which would reset its tab, scroll and screenshots).
    modalRoot.innerHTML = "";
    return;
  }
  // The original-size logo data URLs only exist for the page being closed.
  releaseLogoImages();
  modalRoot.innerHTML = "";
  if (hadSplitGame && splitDetail) splitDetail.innerHTML = "";
  S.currentModalAppName = null;
  S.splitGameAppName = null;
  S.isAdjustingLogo = false;
  document.body.classList.remove("game-hub-open");
  // Screenshot data URLs are tens of megabytes for a full gallery; they are
  // only meaningful while the drawer is open, so free them with it. Grid
  // previews stay: the Media Studio restores them from its own cache.
  S.loadedScreenshots.clear();
  S.screenshotFullSrc.clear();
  updateSidebarActive();
  syncSidebarGameActive();
  updatePageHeader();
  // Drop per-game manage state along with the drawer that owns the manage tab.
  S.activeManageSettings = null;
  syncGameSceneRest();
  updateGamepadHud(S.gamepadPolling);
  presenceSync();
  if (hadSplitGame) {
    try {
      // Split's right pane stays on screen: let the closing action settle, then
      // remount the selected game (an uninstall, for example, keeps the page
      // open on its new Install state).
      window.dispatchEvent(new CustomEvent("efxlve-split-game-closed"));
    } catch {
      // Non-window host (unit tests without events).
    }
  }
}
