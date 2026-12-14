/**
 * Fullscreen Mode & Controller Focus Management.
 *
 * Replaces the retired TV Mode. When activated, the launcher enters full screen,
 * scales smoothly for couch/monitor viewing, and highlights navigable elements
 * with a high-visibility glowing focus ring for game controllers.
 */

import { invoke } from "@tauri-apps/api/core";
import { FULLSCREEN_HINT_KEY, isTauri } from "../../core/constants";
import { S } from "../../core/state";
import { handleWindowResize } from "../../core/window";
import { t } from "../../i18n";
import { icon } from "../../core/icons";
import { toast } from "../../core/toast";
import { resetNavHistory } from "../../core/nav";
import { render } from "../../core/render";
import type { View } from "../../core/types";
import { setView } from "../store/store-view";
import { initGamepadFocus, updateGamepadHud } from "./gamepad";
import { setCouchUiActive } from "./couch-shell";
import { hideCouchPointer } from "./couch-pointer";

/** Desktop view Full Screen Mode left behind; Home returns to it on exit. */
let returnView: View | null = null;

function desktopReturnView(): View {
  if (!returnView || returnView === "home" || returnView === "store") return "library";
  return returnView;
}

export function isFullscreenMode(): boolean {
  return S.isFullscreen;
}

export async function setFullscreenMode(on: boolean): Promise<void> {
  // The master switch removes every entry point (controller, shortcut, button),
  // not only the controller auto-enter path.
  if (on && !S.fullscreenModeEnabled) return;
  if (S.isFullscreen === on) return;
  S.isFullscreen = on;

  if (isTauri) {
    try {
      await invoke("app_set_fullscreen", { enabled: on });
      handleWindowResize();
    } catch {
      /* Fallback to web fullscreen */
      try {
        if (on && !document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
        } else if (!on && document.fullscreenElement) {
          await document.exitFullscreen();
        }
      } catch {
        /* Ignored */
      }
    }
  } else {
    try {
      if (on && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else if (!on && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      /* Ignored */
    }
  }

  document.body.classList.toggle("fullscreen-mode", on);
  if (on) {
    if (S.view !== "home") returnView = S.view;
    setCouchUiActive(true);
    updateFullscreenUi();
    setView("home");
    resetNavHistory({ view: "home" });
    render();
    initGamepadFocus();
    // The top bar and hint strip teach the mode after this; one toast on the
    // first controller entry explains the Back button without repeating it.
    try {
      if (S.gamepadPolling && localStorage.getItem(FULLSCREEN_HINT_KEY) !== "1") {
        localStorage.setItem(FULLSCREEN_HINT_KEY, "1");
        toast(t("couch.entered"), "ok");
      }
    } catch {
      /* A private profile can reject storage; the hint is optional. */
    }
  } else {
    hideCouchPointer();
    if (S.view === "home") {
      const target = desktopReturnView();
      setView(target);
      resetNavHistory({ view: target });
    } else {
      // Keep the page the player finished on, but drop the console-only Home
      // entries from the desktop back stack.
      resetNavHistory({ view: S.view });
    }
    returnView = null;
    setCouchUiActive(false);
    updateFullscreenUi();
    render();
  }
  updateGamepadHud(S.gamepadPolling);
}

export async function toggleFullscreenMode(): Promise<void> {
  await setFullscreenMode(!S.isFullscreen);
}

export function updateFullscreenUi(): void {
  const btn = document.getElementById("btn-fullscreen-mode");
  if (!btn) return;

  // A switched-off mode has no title-bar entry point either.
  btn.hidden = !S.fullscreenModeEnabled;

  btn.classList.toggle("active", S.isFullscreen);
  const iconSpan = btn.querySelector(".fullscreen-icon-wrap");
  const labelSpan = btn.querySelector<HTMLElement>("[data-i18n]");

  if (S.isFullscreen) {
    btn.title = t("fullscreen.exit");
    if (iconSpan) iconSpan.innerHTML = icon("minimize-2", 14);
    if (labelSpan) labelSpan.textContent = t("fullscreen.exit");
  } else {
    btn.title = t("fullscreen.mode");
    if (iconSpan) iconSpan.innerHTML = icon("maximize-2", 14);
    if (labelSpan) labelSpan.textContent = t("fullscreen.mode");
  }
}

// Global F11 key shortcut for the Full Screen toggle.
window.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.key === "F11") {
    if (e.repeat) return;
    e.preventDefault();
    void toggleFullscreenMode();
  }
});
