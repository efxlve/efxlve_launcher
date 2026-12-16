/**
 * Controller pointer for embedded child pages in Full Screen Mode.
 *
 * The native child webview paints above the launcher DOM, so the launcher
 * cannot focus its controls. Instead the gamepad loop forwards small, fixed
 * pointer commands to a tiny overlay script injected into the child
 * (`src-tauri/src/couch_pointer.js`): left stick moves the cursor, A clicks
 * the element under it and the right stick scrolls the page.
 */

import { invoke } from "@tauri-apps/api/core";
import { isWebAppView, mediaSourceOfView } from "../../core/page-visibility";
import { isTauri } from "../../core/constants";
import { S } from "../../core/state";
import type { View } from "../../core/types";
import { isCloudGamingView } from "./cloud-passthrough";

/** The embedded view that currently owns the controller pointer, if any. */
export function couchPointerView(
  view: View = S.view,
  fullscreen: boolean = S.isFullscreen,
): View | null {
  if (!fullscreen) return null;
  if (isCloudGamingView(view)) return null;
  if (view === "store" || view === "discord") return view;
  if (mediaSourceOfView(view) !== null) return view;
  if (isWebAppView(view)) return view;
  return null;
}

let shownView: string | null = null;
let shownStore = "";

function send(view: string, action: string, dx = 0, dy = 0): void {
  if (!isTauri) return;
  void invoke("couch_pointer_action", { view, action, dx, dy }).catch(() => undefined);
}

/** Keep the child cursor in step with the active view and controller state. */
export function syncCouchPointer(): void {
  const view = S.gamepadPolling ? couchPointerView() : null;
  // Store tabs all report `store`; hide the old tab's cursor and show the new
  // tab's when the active store changes.
  const store = view === "store" ? S.activeStore : "";
  if (view === shownView && store === shownStore) return;
  if (shownView) send(shownView, "hide");
  shownView = view;
  shownStore = store;
  if (view) send(view, "show");
}

/** Hides the cursor immediately when leaving Full Screen Mode. */
export function hideCouchPointer(): void {
  if (shownView) send(shownView, "hide");
  shownView = null;
  shownStore = "";
}

export function moveCouchPointer(dx: number, dy: number): void {
  if (!shownView) return;
  send(shownView, "move", Math.max(-80, Math.min(80, dx)), Math.max(-80, Math.min(80, dy)));
}

export function clickCouchPointer(): void {
  if (shownView) send(shownView, "click");
}

export function scrollCouchPointer(dx: number, dy: number): void {
  if (!shownView) return;
  send(shownView, "scroll", Math.max(-70, Math.min(70, dx)), Math.max(-90, Math.min(90, dy)));
}
