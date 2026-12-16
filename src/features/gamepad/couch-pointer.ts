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
let showAttempt = 0;

function pointerStore(view: string, store = S.activeStore): string {
  return view === "store" ? store : "";
}

function send(view: string, action: string, dx = 0, dy = 0, store = pointerStore(view)): void {
  if (!isTauri) return;
  void invoke("couch_pointer_action", {
    view,
    action,
    dx,
    dy,
    store: view === "store" && store ? store : null,
  }).catch(() => undefined);
}

function currentPointerTarget(): { view: string; store: string } | null {
  if (!S.gamepadPolling) return null;
  const view = couchPointerView();
  if (!view) return null;
  return { view, store: pointerStore(view) };
}

/** Keep the child cursor in step with the active view and controller state. */
export function syncCouchPointer(): void {
  const view = S.gamepadPolling ? couchPointerView() : null;
  const store = view === "store" ? S.activeStore : "";
  if (view === shownView && store === shownStore) return;
  const previousView = shownView;
  const previousStore = shownStore;
  shownView = view;
  shownStore = store;
  if (previousView) send(previousView, "hide", 0, 0, previousStore);
  if (!view || !isTauri) return;
  const attempt = ++showAttempt;
  // The store tab can render before Rust creates its child webview. Clear the
  // shown state on that failure so the store-ready/child-shown sync retries.
  void invoke("couch_pointer_action", {
    view,
    action: "show",
    dx: 0,
    dy: 0,
    store: store || null,
  }).catch(() => {
    if (attempt !== showAttempt || shownView !== view || shownStore !== store) return;
    shownView = null;
    shownStore = "";
  });
}

/** Hides the cursor immediately when leaving Full Screen Mode. */
export function hideCouchPointer(): void {
  const previousView = shownView;
  const previousStore = shownStore;
  shownView = null;
  shownStore = "";
  showAttempt += 1;
  if (previousView) send(previousView, "hide", 0, 0, previousStore);
}

export function moveCouchPointer(dx: number, dy: number): void {
  const target = currentPointerTarget();
  if (!target) return;
  send(
    target.view,
    "move",
    Math.max(-80, Math.min(80, dx)),
    Math.max(-80, Math.min(80, dy)),
    target.store,
  );
}

export function clickCouchPointer(): void {
  const target = currentPointerTarget();
  if (!target) return;
  send(target.view, "click", 0, 0, target.store);
}

export function scrollCouchPointer(dx: number, dy: number): void {
  const target = currentPointerTarget();
  if (!target) return;
  send(
    target.view,
    "scroll",
    Math.max(-70, Math.min(70, dx)),
    Math.max(-90, Math.min(90, dy)),
    target.store,
  );
}

// Embedded hosts dispatch this once their child webview exists (or after a
// storefront becomes ready) so a first `show` that raced child creation retries.
if (typeof window !== "undefined") {
  window.addEventListener("efxlve-pointer-sync", () => {
    if (S.isFullscreen) syncCouchPointer();
  });
}
