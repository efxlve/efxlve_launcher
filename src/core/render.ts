/**
 * Render bus.
 *
 * `main.ts` owns the single `render()` / `scheduleRender()` implementation and
 * registers it here at startup. Feature modules import these functions to
 * request a re-render without importing `main.ts` (which would create a cycle).
 */

import { S } from "./state";
import type { DrawerTab, NotifKind } from "./types";
import type { NavHistoryItem } from "./nav-history";

let renderImpl: () => void = () => {};
let scheduleImpl: () => void = () => {};
let gamepadHudImpl: (active?: boolean) => void = () => {};

/** Called once by main.ts to wire the real render functions. */
export function registerRender(render: () => void, scheduleRender: () => void): void {
  renderImpl = render;
  scheduleImpl = scheduleRender;
}

/** Called once by main.ts to wire the gamepad HUD updater. */
export function registerGamepadHud(fn: (active?: boolean) => void): void {
  gamepadHudImpl = fn;
}

/** Refresh the gamepad HUD bar (no-op until registered). */
export function updateGamepadHud(active?: boolean): void {
  gamepadHudImpl(active);
}

let openEpicModalImpl: (
  appName: string,
  isInitialOpen?: boolean,
  animateTabContent?: boolean,
  initialTab?: DrawerTab,
) => void = () => {};

/** Called once by main.ts to wire the game detail drawer opener. */
export function registerOpenEpicModal(
  fn: (appName: string, isInitialOpen?: boolean, animateTabContent?: boolean, initialTab?: DrawerTab) => void,
): void {
  openEpicModalImpl = fn;
}

let navHistoryPushImpl: ((item: NavHistoryItem) => void) | null = null;

/** Wire the navigation history tracker into the render bus. */
export function registerNavHistoryPush(fn: (item: NavHistoryItem) => void): void {
  navHistoryPushImpl = fn;
}

/** Open (or refresh) the game detail drawer. No-op until registered. */
export function openEpicModal(
  appName: string,
  isInitialOpen = true,
  animateTabContent = true,
  initialTab?: DrawerTab,
): void {
  // Split view embeds the game page in its right pane, so selecting a game
  // there is not a history entry over the library.
  const splitHosted = S.view === "library" && S.epicViewMode === "split";
  if (isInitialOpen && !splitHosted) {
    // The drawer floats over the page it was opened from. The history entry
    // keeps that page so navigating back can restore it under the drawer. The
    // settings section travels with it: the page pushed one, and closing the
    // game page has to collapse onto that same entry instead of adding a second
    // Settings the next Back steps through.
    navHistoryPushImpl?.({
      view: S.view,
      appName,
      settingsSection: S.view === "settings" ? S.settingsSection : null,
    });
  }
  openEpicModalImpl(appName, isInitialOpen, animateTabContent, initialTab);
}

let openSplitGamePageImpl: (appName: string, isInitialOpen: boolean) => void = () => {};

/** Called once at startup to wire the Split pane's embedded game page opener. */
export function registerOpenSplitGamePage(fn: (appName: string, isInitialOpen: boolean) => void): void {
  openSplitGamePageImpl = fn;
}

/**
 * Mounts the real game page inside the Split library's right pane. A remount
 * after a results rebuild passes `false` to keep the active tab and scroll.
 */
export function openSplitGamePage(appName: string, isInitialOpen = true): void {
  openSplitGamePageImpl(appName, isInitialOpen);
}

let presenceSyncImpl: () => void = () => {};

/** Called once by main.ts to wire the Discord presence sync. */
export function registerPresenceSync(fn: () => void): void {
  presenceSyncImpl = fn;
}

/** Refresh the Discord presence from the current view/game. No-op until registered. */
export function presenceSync(): void {
  presenceSyncImpl();
}

let notifyImpl: (input: { kind: NotifKind; title: string; body?: string; appName?: string }) => void =
  () => {};

/** Called once by main.ts to wire the notification center (feature module). */
export function registerNotify(
  fn: (input: { kind: NotifKind; title: string; body?: string; appName?: string }) => void,
): void {
  notifyImpl = fn;
}

/** Push an in-app notification. No-op until registered. */
export function notify(input: { kind: NotifKind; title: string; body?: string; appName?: string }): void {
  notifyImpl(input);
}

export interface CloseAllModalsOptions {
  /** Leave the Split library's embedded game page mounted instead of closing it. */
  keepSplitGame?: boolean;
}

let closeAllModalsImpl: (options?: CloseAllModalsOptions) => void = () => {};

/** Called once by main.ts to wire the "close every modal" routine. */
export function registerCloseAllModals(fn: (options?: CloseAllModalsOptions) => void): void {
  closeAllModalsImpl = fn;
}

/** Close every open modal/drawer. No-op until registered. */
export function closeAllModals(options?: CloseAllModalsOptions): void {
  closeAllModalsImpl(options);
}

let repaintGameHeroImpl: (appName: string) => void = () => {};

/** Called once by main.ts to wire in-place hero/logo repaints on open game pages. */
export function registerRepaintGameHero(fn: (appName: string) => void): void {
  repaintGameHeroImpl = fn;
}

/** Repaint `.gp-hero` artwork, transparent logo and scene backdrop for `appName` if open. */
export function repaintGameHero(appName: string): void {
  repaintGameHeroImpl(appName);
}

/** Request a synchronous full re-render of the active view. */
export function render(): void {
  renderImpl();
}

/** Request a batched re-render on the next animation frame. */
export function scheduleRender(): void {
  scheduleImpl();
}

let lastViewHtml: string | null = null;

/** The markup the active `#view` was last built from. */
export function rememberedViewHtml(): string | null {
  return lastViewHtml;
}

/**
 * Records page markup written outside the main render loop (the Media Studio
 * repaints its multi-megabyte gallery in place). Without this, the next main
 * render cannot tell that the page already matches the current state.
 */
export function rememberViewHtml(html: string | null): void {
  lastViewHtml = html;
}
