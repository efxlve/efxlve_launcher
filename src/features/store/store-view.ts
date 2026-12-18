/**
 * Embedded Epic Games Store view and top-level view state machine.
 *
 * The store is a native child webview; this module manages its bounds, the
 * loading screen, and the single setView entry point that keeps the store
 * visibility atomic. State lives in S.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { childBounds } from "../../core/child-bounds";
import { isTauri, CUSTOM_STORES_KEY, HIDDEN_STORES_KEY, STORE_IDLE_TIMEOUT_KEY, STORE_ORDER_KEY, STORE_PREWARM_KEY, STORE_WARM_LIMIT_KEY, STORE_EPIC_ASSISTANT_KEY, STORE_STEAM_CURRENCY_KEY, STEAM_TRY_RATE_KEY, STEAM_TRY_RATE_TIME_KEY } from "../../core/constants";
import { esc } from "../../core/utils";
import { loadEpicAchSummaries } from "../../core/achievement-summaries";
import { saveProfileSnapshot } from "../../core/profile-snapshot";
import { storeLogo } from "./store-logos";
import { closeAllModals, render, scheduleRender } from "../../core/render";
import { S } from "../../core/state";
import { isOffline } from "../../core/offline";
import { isWebAppView, mediaSourceOfView } from "../../core/page-visibility";
import { toast } from "../../core/toast";
import { EPIC_STORE_URL, epicGetPlayerProfile, launchersStatus } from "../../epic";
import { companionBnetNeedsImport } from "../../companion";
import { t } from "../../i18n";
import type { View } from "../../core/types";
export interface StoreRect {
  [key: string]: unknown;
  x: number;
  y: number;
  width: number;
  height: number;
  bottom: number;
}

/** Bounds of the store child while TV Mode is showing a storefront in place. */
let embeddedStoreRect: (() => StoreRect) | null = null;

/** True while TV Mode owns the store child and a normal view change must not park it. */
export function embeddedStoreHeld(): boolean {
  return embeddedStoreRect !== null;
}

/**
 * True while an embedded page child (a storefront, the Spotify page or the
 * Discord page) fills the content area. Main-webview surfaces need the child
 * overlay (or a park) then.
 */
export function embeddedContentShown(): boolean {
  return (
    isTauri &&
    ((S.view === "store" && S.storeShown) ||
      embeddedStoreHeld() ||
      mediaSourceOfView(S.view) !== null ||
      isWebAppView(S.view) ||
      S.view === "discord")
  );
}

/** TV Mode registers the frame the child webview should cover. Null releases it. */
export function setEmbeddedStoreRect(reader: (() => StoreRect) | null): void {
  embeddedStoreRect = reader;
}

/** Bottom prompt strip reserved under an embedded child in Full Screen Mode. */
function couchHintBand(): number {
  if (!S.isFullscreen) return 0;
  const raw = getComputedStyle(document.body).getPropertyValue("--couch-hint-band");
  const px = Number.parseFloat(raw);
  return Number.isFinite(px) ? px : 0;
}

/** Store webview bounds: the #content area, in the logical pixels the native child expects. */
export function storeRect(): StoreRect {
  const r = document.getElementById("content")?.getBoundingClientRect();
  const x = r ? r.left : 0;
  const y = r ? r.top : 0;
  const band = couchHintBand();
  const height = Math.max(100, (r ? r.height : window.innerHeight) - band);
  return childBounds({
    x,
    y,
    width: Math.max(100, window.innerWidth - x),
    height,
    bottom: Math.max(0, window.innerHeight - y - height),
  });
}

/**
 * Launcher surfaces drawn in the main webview. The embedded children (the store
 * child and the Spotify player) sit above them, so any of these being open
 * parks the children.
 */
export const COVERING_ROOT_IDS = [
  "modal-root",
  "confirm-root",
  "storage-root",
  "manage-root",
  "install-root",
  "selective-root",
  "playtime-root",
  "collection-root",
  "cover-modal-root",
  "move-modal-root",
  "options-root",
  "hide-games-root",
  "hide-achievements-root",
  "share-modal-root",
  "changelog-root",
  "feedback-root",
] as const;

/**
 * Surfaces that park the store child. A native webview ignores z-index, so
 * the command palette would otherwise open underneath it.
 */
const storeHoldReasons = new Set<string>();
/** True after a close has already asked Rust to show the child once. */
let storeRestoreInFlight = false;
/** Watches covering roots only while a hold is waiting for them to close. */
let coverWatch: MutationObserver | null = null;

function coveringStore(): boolean {
  for (const id of COVERING_ROOT_IDS) {
    if (document.getElementById(id)?.firstElementChild) return true;
  }
  return false;
}

function paletteDomOpen(): boolean {
  return Boolean(document.getElementById("palette-root")?.firstElementChild);
}

function stopCoverWatch(): void {
  coverWatch?.disconnect();
  coverWatch = null;
}

function watchCoversThenRelease(): void {
  if (coverWatch) return;
  coverWatch = new MutationObserver(() => {
    if (paletteDomOpen() || coveringStore() || !storeHoldReasons.has("cover")) return;
    releaseStoreOverlay("cover");
  });
  for (const id of COVERING_ROOT_IDS) {
    const el = document.getElementById(id);
    if (el) coverWatch.observe(el, { childList: true });
  }
}

export function syncStoreViewSize(): void {
  // A resize while the palette is open, or the echo of the single restore,
  // must not move or hide the child again.
  const embedded = embeddedStoreRect !== null;
  if ((!embedded && S.view !== "store") || !S.storeShown || !isTauri || storeHoldReasons.size > 0 || storeRestoreInFlight) return;
  const rect = embedded ? childBounds(embeddedStoreRect!()) : storeRect();
  invoke<void>("resize_store_view", rect).catch(() => undefined);
}

/**
 * Parks the store child webview so a main-webview surface can paint above it.
 * The store page itself stays current. A second reason does not hide again.
 */
export function holdStoreOverlay(reason: string): Promise<void> {
  if (storeHoldReasons.has(reason)) return Promise.resolve();
  const alreadyParked = storeHoldReasons.size > 0;
  storeHoldReasons.add(reason);
  if (alreadyParked || S.view !== "store" || !isTauri) return Promise.resolve();
  return invoke("set_store_palette_hold", {
    hold: true,
    restore: false,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    bottom: 0,
  }).then(
    () => undefined,
    () => {
      storeHoldReasons.delete(reason);
    },
  );
}

export function holdStoreForPalette(): Promise<void> {
  return holdStoreOverlay("palette");
}

/**
 * Parks the storefront while a main-webview cover (the game page) is open over
 * it. A native child webview ignores z-index, so the store would otherwise
 * render on top of the page. The cover watcher puts it back once every
 * covering root is empty again.
 */
export function holdStoreForCover(): void {
  if (S.view !== "store") return;
  void holdStoreOverlay("cover");
  watchCoversThenRelease();
}

/** Puts the store child back once the last covering surface has closed. */
export function releaseStoreOverlay(reason: string): void {
  if (reason === "palette" && paletteDomOpen()) return;
  if (!storeHoldReasons.delete(reason) || storeHoldReasons.size > 0 || storeRestoreInFlight) return;
  stopCoverWatch();
  if (!isTauri) return;
  // A click can close a covering sheet and change the page in the same event
  // (couch menu -> Library). Restoring the child before that page change lands
  // would leave an empty native storefront over the new page, which swallows
  // every mouse click. Decide on the next task, once S.view is settled.
  storeRestoreInFlight = true;
  window.setTimeout(() => {
    if (storeHoldReasons.size > 0) {
      storeRestoreInFlight = false;
      return;
    }
    if (S.view === "store" && S.storeShown && coveringStore()) {
      storeHoldReasons.add("cover");
      storeRestoreInFlight = false;
      watchCoversThenRelease();
      return;
    }
    const restore = S.view === "store" && S.storeShown;
    // A storefront opened while a cover was up is parked by Rust and reports
    // "pending", so nothing is on screen when that cover closes. Reopening it is
    // the only way back: the child would stay parked behind the loading screen.
    const reopen = S.view === "store" && !S.storeShown;
    const rect = restore ? storeRect() : { x: 0, y: 0, width: 100, height: 100, bottom: 0 };
    void invoke("set_store_palette_hold", { hold: false, restore, ...rect })
      .catch(() => undefined)
      .finally(() => {
        storeRestoreInFlight = false;
        // The player can leave the store, or open another cover, while the hold
        // is being released. Reopening then would pull them back to the store or
        // close the dialog they just opened (openStoreUrl clears every modal).
        if (!reopen || S.view !== "store" || S.storeShown) return;
        if (coveringStore() || paletteDomOpen()) return;
        void openStoreUrl(S.lastStoreUrl, S.storeMode);
      });
  }, 0);
}

export function releaseStoreForPalette(): void {
  releaseStoreOverlay("palette");
}

/**
 * The storefront the loading screen names: the tab the header marks active.
 * Reading the shared state keeps the placeholder and the highlighted tab in
 * step on every path that opens a store (tab click, history, prewarm, a child
 * Rust reports as pending).
 */
function storeLoadingTitle(): string {
  const name = storeLabel(S.activeStore) || STORE_LABELS.epic;
  return `${name} · ${t("store.starting")}`;
}

/** Placeholder markup shown until the native store child paints. */
function renderStoreLoadingScreen(): string {
  return `<div class="store-loading-screen"><span class="spinner"></span><span class="store-loading-title">${storeLoadingTitle()}</span></div>`;
}

/**
 * Paints the placeholder shown until the native store child is on screen, or
 * retitles the one already there. The store render path calls it for every
 * storefront, warm ones included: a parked child or a pending load must never
 * leave the previous storefront's name (or the previous page's DOM) under the
 * store tabs.
 */
export function paintStoreLoadingScreen(host: HTMLElement): void {
  const title = host.querySelector<HTMLElement>(".store-loading-screen .store-loading-title");
  if (title) {
    const next = storeLoadingTitle();
    if (title.textContent !== next) title.textContent = next;
    return;
  }
  host.innerHTML = renderStoreLoadingScreen();
}

/** Storefronts that can live in the embedded store webview, in menu order. */
export type StoreId = "epic" | "gog" | "steam" | "itch" | "battlenet" | "ubisoft" | "ea" | "xbox" | "luna" | "rockstar";

/** A storefront the user added; its URL lives in localStorage, not in the bundle. */
export interface CustomStore {
  id: string;
  name: string;
  url: string;
  /** `lucide:<name>`, an uploaded `data:image` URL, a site icon URL, or "" for the letter. */
  icon: string;
}

/** Monochrome line marks the icon picker offers for user-added storefronts. */
export const STORE_ICON_GLYPHS = ["store", "package", "globe", "gamepad-2", "star", "rocket"] as const;

/** A 64px WebP icon stays far below this; a hand-edited record must not fill localStorage. */
export const MAX_STORE_ICON_CHARS = 120_000;

function normalizeStoreIcon(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "";
  if (raw.startsWith("lucide:")) {
    const name = raw.slice("lucide:".length);
    return (STORE_ICON_GLYPHS as readonly string[]).includes(name) ? raw : "";
  }
  if (/^data:image\/(png|webp|jpeg);base64,/i.test(raw)) {
    return raw.length <= MAX_STORE_ICON_CHARS ? raw : "";
  }
  if (/^https?:\/\//i.test(raw)) {
    return raw.length <= 2048 ? raw : "";
  }
  return "";
}

/** Keeps the custom-store list bounded; the bar itself scrolls when tabs overflow. */
export const MAX_CUSTOM_STORES = 24;

/** Brand names are not translated: they read the same in every locale. */
export const STORE_LABELS: Record<StoreId, string> = {
  epic: "Epic Games",
  gog: "GOG",
  steam: "Steam",
  itch: "itch.io",
  battlenet: "Battle.net",
  ubisoft: "Ubisoft Connect",
  ea: "EA App",
  xbox: "Xbox",
  luna: "Amazon Games",
  rockstar: "Rockstar Games",
};

/** Storefronts shown in the Stores header. */
export const DEFAULT_HEADER_STORES: StoreId[] = ["epic", "gog", "steam", "itch", "xbox", "battlenet", "ubisoft", "ea", "luna", "rockstar"];

/**
 * User-added storefronts, oldest first. A record that no longer matches the
 * shape an embedded tab needs is dropped instead of breaking the Stores bar.
 */
export function customStores(): CustomStore[] {
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_STORES_KEY) || "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((entry): CustomStore[] => {
      if (!entry || typeof entry !== "object") return [];
      const { id, name, url, icon } = entry as Record<string, unknown>;
      if (typeof id !== "string" || !/^custom-[a-z0-9-]{1,32}$/.test(id)) return [];
      if (typeof name !== "string" || !name.trim()) return [];
      if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return [];
      return [{ id, name: name.trim().slice(0, 48), url, icon: normalizeStoreIcon(icon) }];
    });
  } catch {
    return [];
  }
}

function saveCustomStores(list: CustomStore[]): void {
  localStorage.setItem(CUSTOM_STORES_KEY, JSON.stringify(list));
}

export function customStore(id: string): CustomStore | undefined {
  return customStores().find((store) => store.id === id);
}

/** Mark for a store row/tab: bundled logo, the user's icon, or the name's letter. */
export function storeMark(id: string, size = 18, className = "settings-store-logo"): string {
  const custom = customStore(id);
  return storeLogo(id, size, className, custom?.name ?? "", custom?.icon ?? "");
}

/** Replaces one user-added storefront's icon and repaints its tab. */
export function setCustomStoreIcon(id: string, icon: string): boolean {
  const list = customStores();
  const index = list.findIndex((store) => store.id === id);
  if (index < 0) return false;
  list[index] = { ...list[index], icon: normalizeStoreIcon(icon) };
  saveCustomStores(list);
  const btn = document.getElementById("store-switcher")?.querySelector<HTMLElement>(`[data-store="${id}"]`);
  if (btn) delete btn.dataset.rendered;
  applyStoreTabs();
  // The settings page stays open under the picker; update its row without a
  // full repaint so a half-typed store name keeps its focus.
  const rowMark = document.querySelector<HTMLElement>(`[data-store-row-mark="${id}"]`);
  if (rowMark) rowMark.innerHTML = storeMark(id, 18, "settings-store-logo");
  return true;
}

/** Display name of a built-in or user-added storefront. */
export function storeLabel(id: string): string {
  if (Object.prototype.hasOwnProperty.call(STORE_LABELS, id)) {
    return (STORE_LABELS as Record<string, string>)[id];
  }
  return customStore(id)?.name ?? id;
}

function knownStoreIds(): string[] {
  return [...DEFAULT_HEADER_STORES, ...customStores().map((store) => store.id)];
}

function saveHiddenStores(): void {
  try {
    localStorage.setItem(HIDDEN_STORES_KEY, JSON.stringify([...S.hiddenStores]));
  } catch {
    // Storage is best-effort; the session value still applies.
  }
}

export function storeOrder(): string[] {
  const known = knownStoreIds();
  try {
    const raw = localStorage.getItem(STORE_ORDER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const valid = parsed.filter((id): id is string => typeof id === "string" && known.includes(id));
        const missing = known.filter((id) => !valid.includes(id));
        return [...valid, ...missing];
      }
    }
  } catch {}
  return [...known];
}

export function setStoreOrder(order: string[]): void {
  const known = knownStoreIds();
  const valid = order.filter((id) => known.includes(id));
  const missing = known.filter((id) => !valid.includes(id));
  const combined = [...valid, ...missing];
  localStorage.setItem(STORE_ORDER_KEY, JSON.stringify(combined));
  applyStoreTabs();
}

export function moveStoreOrder(id: string, direction: -1 | 1): void {
  const current = storeOrder();
  const idx = current.indexOf(id);
  if (idx < 0) return;
  const targetIdx = idx + direction;
  if (targetIdx < 0 || targetIdx >= current.length) return;
  const next = [...current];
  const [removed] = next.splice(idx, 1);
  next.splice(targetIdx, 0, removed);
  setStoreOrder(next);
}

export function resetStoreOrder(): void {
  localStorage.removeItem(STORE_ORDER_KEY);
  applyStoreTabs();
}

/** Header stores the user kept visible, sorted in custom user order. */
export function visibleHeaderStores(): string[] {
  return storeOrder().filter((id) => !S.hiddenStores.has(id));
}

export function isHeaderStore(id: string): boolean {
  return (DEFAULT_HEADER_STORES as string[]).includes(id) || customStores().some((store) => store.id === id);
}

/** Hosts owned by the built-in storefronts; a custom tab may not shadow one. */
const BUILTIN_STORE_HOSTS = [
  "epicgames.com",
  "gog.com",
  "steampowered.com",
  "battle.net",
  "ubisoft.com",
  "ubi.com",
  "ea.com",
  "xbox.com",
  "microsoft.com",
  "luna.amazon.com",
  "rockstargames.com",
];

function isBuiltinStoreHost(host: string): boolean {
  return BUILTIN_STORE_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** Accepts a bare host too, so "store.example.com" becomes an https URL. */
function normalizeStoreUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!url.hostname.includes(".")) return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function newCustomStoreId(name: string, list: CustomStore[]): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/g, "");
  const base = `custom-${slug || "store"}`;
  const taken = new Set(list.map((store) => store.id));
  let id = base;
  let suffix = 2;
  while (taken.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }
  return id;
}

export type AddCustomStoreStatus = "added" | "invalid" | "duplicate" | "limit";
export interface AddCustomStoreResult {
  status: AddCustomStoreStatus;
  /** Id of the store that was created; present for `added`. */
  id?: string;
}

/**
 * Adds a third-party storefront. It joins the Stores bar visible right away;
 * the bar scrolls horizontally when there is no room left.
 */
export function addCustomStore(name: string, url: string): AddCustomStoreResult {
  const cleanName = name.trim().replace(/\s+/g, " ").slice(0, 48);
  if (!cleanName) return { status: "invalid" };
  const list = customStores();
  if (list.length >= MAX_CUSTOM_STORES) return { status: "limit" };
  const normalized = normalizeStoreUrl(url);
  if (!normalized) return { status: "invalid" };
  const parsed = new URL(normalized);
  const host = parsed.hostname.toLowerCase();
  if (host === "efxlve.local" || isBuiltinStoreHost(host)) return { status: "duplicate" };
  const knownHost = (raw: string): string | null => {
    try {
      return new URL(raw).host.toLowerCase();
    } catch {
      return null;
    }
  };
  if (list.some((store) => knownHost(store.url) === parsed.host.toLowerCase())) return { status: "duplicate" };

  const id = newCustomStoreId(cleanName, list);
  saveCustomStores([...list, { id, name: cleanName, url: normalized, icon: "" }]);
  S.hiddenStores.delete(id);
  saveHiddenStores();
  applyStoreTabs();
  return { status: "added", id };
}

/** Drops a user-added storefront and every trace of it outside localStorage. */
export function removeCustomStore(id: string): boolean {
  if (!customStore(id)) return false;
  // If the deleted tab owns the URL the store view last showed, point history
  // at a store that still exists before the record disappears.
  const needsFallback = S.activeStore === id || storeIdForUrl(S.lastStoreUrl) === id;
  saveCustomStores(customStores().filter((store) => store.id !== id));
  if (S.hiddenStores.delete(id)) saveHiddenStores();
  try {
    const next = storeOrder().filter((entry) => entry !== id);
    localStorage.setItem(STORE_ORDER_KEY, JSON.stringify(next));
  } catch {}
  warmStores.delete(id);
  if (needsFallback) {
    S.activeStore = visibleHeaderStores()[0] ?? "epic";
    S.lastStoreUrl = storeUrlFor(S.activeStore);
    S.storeMode = "store";
  }
  applyStoreTabs();
  return true;
}

export const GOG_STORE_URL = "https://www.gog.com/";
export const STEAM_STORE_URL = "https://store.steampowered.com/";
export const ITCH_STORE_URL = "https://itch.io/";

export const BATTLENET_ACCOUNT_URL = "https://account.battle.net/";
export const BATTLENET_STORE_URL = "https://shop.battle.net/";
export const EA_STORE_URL = "https://www.ea.com/games";
/**
 * Amazon Games (Luna) monthly games claim page. It is a cloud-service claims
 * page: read-only in the store webview, nothing installs from here.
 */
export const LUNA_STORE_URL = "https://luna.amazon.com/claims/home";
/**
 * Xbox PC games list. No locale segment: Xbox redirects to the visitor's own
 * region, so every user sees their own language and currency.
 */
export const XBOX_STORE_URL = "https://www.xbox.com/games/all-games/pc?PlayWith=PC";
export const UBISOFT_STORE_URL = "https://store.ubi.com/";
export const ROCKSTAR_STORE_URL = "https://store.rockstargames.com/";

const STORE_URLS: Record<StoreId, string> = {
  epic: EPIC_STORE_URL,
  gog: GOG_STORE_URL,
  steam: STEAM_STORE_URL,
  itch: ITCH_STORE_URL,
  battlenet: BATTLENET_STORE_URL,
  ubisoft: UBISOFT_STORE_URL,
  ea: EA_STORE_URL,
  xbox: XBOX_STORE_URL,
  luna: LUNA_STORE_URL,
  rockstar: ROCKSTAR_STORE_URL,
};

/** Storefront a URL belongs to (drives the header tabs and the warm cache). */
export function storeIdForUrl(url: string): string {
  const lower = url.toLowerCase();
  const custom = customStores().find((store) => lower.startsWith(store.url.toLowerCase()));
  if (custom) return custom.id;
  if (lower.includes("gog.com")) return "gog";
  if (lower.includes("steampowered.com")) return "steam";
  if (lower.includes("itch.io")) return "itch";
  if (lower.includes("battle.net")) return "battlenet";
  if (lower.includes("ubisoft.com") || lower.includes("ubi.com")) return "ubisoft";
  if (lower.includes("ea.com")) return "ea";
  if (lower.includes("xbox.com") || lower.includes("microsoft.com")) return "xbox";
  if (lower.includes("luna.amazon.com")) return "luna";
  if (lower.includes("rockstargames.com")) return "rockstar";
  return "epic";
}

/** Home URL of a storefront. */
export function storeUrlFor(store: string): string {
  return STORE_URLS[store as StoreId] ?? customStore(store)?.url ?? EPIC_STORE_URL;
}

/**
 * Storefronts whose child webview is already alive. Returning to one of them is
 * a show, not a load, so the loading screen and the progress sweep stay out of
 * the way; Rust reports the ones it closes to stay inside its memory budget.
 */
const warmStores = new Set<string>();

/**
 * Rust keeps only a few storefronts alive (each one is a renderer process) and
 * reports the rest, plus tells us when a cold storefront has painted.
 */
if (isTauri) {
  void listen<{ store: string }>("efxlve-store-closed", (event) => {
    warmStores.delete(event.payload.store);
  });
  void listen<{ store: string }>("efxlve-store-ready", (event) => {
    // The storefront painted and is now on screen.
    warmStores.add(event.payload.store);
    if (S.activeStore === event.payload.store && (S.view === "store" || embeddedStoreRect !== null)) {
      S.storeShown = true;
      S.storeLoading = false;
      setStoreProgress(false);
      const pending = document.getElementById("tv-store-pending");
      if (pending) pending.hidden = true;
      if (S.view === "store") scheduleRender();
      else syncStoreViewSize();
      window.dispatchEvent(new Event("efxlve-pointer-sync"));
    }
  });
}

/**
 * Spinner guard: a storefront that never reports a finished load (a captive
 * portal, a page that keeps streaming) must not leave the tab spinning forever.
 */
let storeLoadingTimer: number | null = null;

function armStoreLoadingGuard(store: string): void {
  if (storeLoadingTimer !== null) window.clearTimeout(storeLoadingTimer);
  if (!S.storeLoading) {
    storeLoadingTimer = null;
    return;
  }
  storeLoadingTimer = window.setTimeout(() => {
    storeLoadingTimer = null;
    if (S.activeStore === store) {
      S.storeLoading = false;
      scheduleRender();
    }
  }, 25 * 1000);
}

export async function openStore(store: string = "epic"): Promise<void> {
  S.activeStore = store;
  // Battle.net owns its list on the account page, and that page is the only
  // place it can be read from. A stale import opens it once; the page hands
  // the list back and the tab returns to the shop.
  const importBattleNet =
    store === "battlenet" && !S.offlineMode && (await companionBnetNeedsImport().catch(() => false));
  await openStoreUrl(importBattleNet ? BATTLENET_ACCOUNT_URL : storeUrlFor(store), "store", store);
}

/**
 * Launcher row behind a storefront tab. Every built-in tab has an official
 * client; Luna is the Amazon Games store, so its client row is `amazon`.
 * Custom tabs point at an arbitrary site and have no client.
 */
function storeLauncherId(id: string): string | null {
  if (!(DEFAULT_HEADER_STORES as string[]).includes(id)) return null;
  return id === "luna" ? "amazon" : id;
}

/**
 * True when the tab's official client is installed. The Stores header only
 * offers "Open launcher" for a detected client; a missing one stays in
 * Settings > Launchers, where the download link lives.
 */
export function storeHasInstalledClient(id: string): boolean {
  const launcher = storeLauncherId(id);
  return launcher !== null && S.launchers.some((row) => row.id === launcher && row.installed);
}

/**
 * Reads the client detection once for the header button. Settings > Launchers
 * shares `S.launchers`, so a scan it already ran is reused instead of probing
 * the disk again.
 */
let storeLauncherScan: Promise<void> | null = null;
export function loadStoreClientStatus(): Promise<void> {
  if (!isTauri || S.launchers.length > 0) return Promise.resolve();
  if (storeLauncherScan) return storeLauncherScan;
  storeLauncherScan = launchersStatus()
    .then((rows) => {
      S.launchers = rows ?? [];
      scheduleRender();
    })
    .catch(() => undefined)
    .finally(() => {
      storeLauncherScan = null;
    });
  return storeLauncherScan;
}

/** Starts the official client behind one storefront tab. */
export function openStoreClient(store: string): Promise<void> {
  return invoke<void>("launcher_client_open", { store });
}

/**
 * After this long away from the store, its webviews are destroyed to free RAM.
 * Long enough that coming back from a game session or the library usually finds
 * the storefront still warm; the disk cache covers the rest.
 */
/** Idle time before the embedded store webview is destroyed to free memory.
 *  Fifteen minutes kept a renderer alive long after the user left the store;
 *  five still covers normal browsing between the library and the stores. */
const STORE_IDLE_DESTROY_MS = 5 * 60 * 1000;
/** Invalidates an in-flight show once the user has left the store. */
let storeOpenEpoch = 0;

/** Cancels a pending idle destroy (the store is being used again). */

export function storePrewarmEnabled(): boolean {
  return localStorage.getItem(STORE_PREWARM_KEY) === "true";
}

export function setStorePrewarm(enabled: boolean): void {
  localStorage.setItem(STORE_PREWARM_KEY, String(enabled));
}

export function storeEpicAssistantEnabled(): boolean {
  return localStorage.getItem(STORE_EPIC_ASSISTANT_KEY) !== "false";
}

export function setStoreEpicAssistant(enabled: boolean): void {
  localStorage.setItem(STORE_EPIC_ASSISTANT_KEY, String(enabled));
}

export function storeSteamCurrencyEnabled(): boolean {
  return localStorage.getItem(STORE_STEAM_CURRENCY_KEY) === "true";
}

export function setStoreSteamCurrency(enabled: boolean): void {
  localStorage.setItem(STORE_STEAM_CURRENCY_KEY, String(enabled));
}

export function getSteamTryRate(): number {
  const stored = localStorage.getItem(STEAM_TRY_RATE_KEY);
  if (stored) {
    const val = parseFloat(stored);
    if (!isNaN(val) && val > 0) return val;
  }
  return 34.5;
}

export async function refreshSteamTryRate(): Promise<number> {
  const lastTime = parseInt(localStorage.getItem(STEAM_TRY_RATE_TIME_KEY) ?? "0", 10);
  const now = Date.now();
  if (now - lastTime < 6 * 60 * 60 * 1000) {
    return getSteamTryRate();
  }
  try {
    const res = await fetch("https://open.er-api.com/v6/latest/USD");
    if (res.ok) {
      const data = await res.json();
      if (data?.rates?.TRY && typeof data.rates.TRY === "number") {
        const rate = Math.round(data.rates.TRY * 100) / 100;
        localStorage.setItem(STEAM_TRY_RATE_KEY, String(rate));
        localStorage.setItem(STEAM_TRY_RATE_TIME_KEY, String(now));
        return rate;
      }
    }
  } catch {
    // network failure, preserve cached rate
  }
  return getSteamTryRate();
}

void refreshSteamTryRate();

export function storeWarmLimit(): number {
  const val = parseInt(localStorage.getItem(STORE_WARM_LIMIT_KEY) || "3", 10);
  return [1, 2, 3, 5].includes(val) ? val : 3;
}

export function setStoreWarmLimit(limit: number): void {
  const norm = [1, 2, 3, 5].includes(limit) ? limit : 3;
  localStorage.setItem(STORE_WARM_LIMIT_KEY, String(norm));
  if (isTauri) {
    invoke("set_store_warm_limit", { limit: norm }).catch(() => {});
  }
}

export function storeIdleTimeout(): number {
  const raw = localStorage.getItem(STORE_IDLE_TIMEOUT_KEY);
  if (raw === null) return 5;
  const val = parseInt(raw, 10);
  return [0, 2, 5, 15].includes(val) ? val : 5;
}

export function setStoreIdleTimeout(minutes: number): void {
  const norm = [0, 2, 5, 15].includes(minutes) ? minutes : 5;
  localStorage.setItem(STORE_IDLE_TIMEOUT_KEY, String(norm));
}

export function triggerStorePrewarmIfEnabled(): void {
  if (!isTauri || !storePrewarmEnabled()) return;
  window.setTimeout(() => {
    if (S.view !== "store") {
      const topStore = visibleHeaderStores()[0] ?? "epic";
      invoke("prewarm_store_view", { url: storeUrlFor(topStore), storeId: topStore, ownedLabel: t("store.inLibrary"), epicAssistant: storeEpicAssistantEnabled(), steamCurrency: storeSteamCurrencyEnabled(), steamRate: getSteamTryRate() }).catch(() => {});
    }
  }, 4000);
}

export async function purgeStoreViews(): Promise<void> {
  if (!isTauri) return;
  cancelStoreDestroy();
  warmStores.clear();
  S.storeShown = false;
  await invoke("destroy_store_view").catch(() => {});
  toast(t("settings.storePurgedToast"), "ok");
  if (S.view === "store") {
    S.view = "library";
  }
  render();
}

function cancelStoreDestroy(): void {
  if (S.storeDestroyTimer !== null) {
    window.clearTimeout(S.storeDestroyTimer);
    S.storeDestroyTimer = null;
  }
}

/** Schedules destroying the store webview after a period of inactivity. */
function scheduleStoreDestroy(): void {
  cancelStoreDestroy();
  const minutes = storeIdleTimeout();
  if (minutes <= 0) return;
  S.storeDestroyTimer = window.setTimeout(() => {
    S.storeDestroyTimer = null;
    if (!S.storeShown && isTauri) {
      warmStores.clear();
      invoke<string>("destroy_store_view").catch(() => {});
    }
  }, minutes * 60 * 1000);
}

function setStoreProgress(visible: boolean): void {
  const p = document.getElementById("store-progress-line");
  if (p) p.classList.toggle("hidden", !visible);
}

export async function openStoreUrl(url: string, mode: "store" | "profile", storeHint?: string): Promise<void> {
  closeAllModals();
  cancelStoreDestroy();
  const store = storeHint && isHeaderStore(storeHint) ? storeHint : storeIdForUrl(url);
  S.activeStore = store;
  if (S.view === "store" && S.storeShown && S.lastStoreUrl === url && S.storeMode === mode) return;
  const epoch = ++storeOpenEpoch;
  // A warm storefront is on screen within a frame; only a cold one needs the
  // loading screen and the progress sweep.
  const warm = warmStores.has(store);
  // A cold storefront parks the previous child on the Rust side right away
  // while its own page boots. The store stops counting as shown until that call
  // answers, so the render below paints the loading screen for the store that
  // is coming under the tab the user just picked.
  if (!warm) S.storeShown = false;
  S.lastStoreUrl = url;
  S.storeMode = mode;
  S.view = "store";
  setStoreProgress(!warm);
  render();
  try {
    const result = await invoke<string>("show_store_view", { ...storeRect(), url, storeId: store, recreate: false, ownedLabel: t("store.inLibrary"), epicAssistant: storeEpicAssistantEnabled(), steamCurrency: storeSteamCurrencyEnabled(), steamRate: getSteamTryRate() });
    if (epoch !== storeOpenEpoch || S.view !== "store") {
      setStoreProgress(false);
      // Only the player leaving the store takes it down. A newer openStoreUrl owns
      // the view otherwise: hiding here would park the storefront that call just
      // showed, leaving the header pointing at a store that is no longer on screen
      // (the "all storefronts stopped opening" case after clicking two tabs fast).
      if (S.view !== "store") {
        S.storeShown = false;
        if (isTauri) invoke<string>("hide_store_view").catch(() => {});
      }
      return;
    }
    // `@t:store.pending` means Rust parked the webview (palette open, or the player
    // already left); anything else means a storefront is on screen.
    const shown = result !== "@t:store.pending";
    S.storeShown = shown;
    // Only a storefront that was already painted is instant. Every fresh load keeps
    // the launcher's spinner on the active tab until the page reports it loaded.
    S.storeLoading = result !== "@t:win.focused";
    armStoreLoadingGuard(store);
    if (shown) {
      warmStores.add(store);
    } else {
      render();
    }
    if (warm && shown) {
      setStoreProgress(false);
    } else {
      window.setTimeout(() => {
        if (epoch === storeOpenEpoch) setStoreProgress(false);
      }, 250);
    }
    window.dispatchEvent(new Event("efxlve-pointer-sync"));
    window.setTimeout(syncStoreViewSize, 50);
    window.setTimeout(syncStoreViewSize, 200);
  } catch (e) {
    if (epoch !== storeOpenEpoch) return;
    setStoreProgress(false);
    S.storeShown = false;
    S.storeLoading = false;
    S.view = S.lastNonStoreView;
    render();
    toast(String(e), "err");
  }
}

let profileLoadGen = 0;
/** A profile entry older than this is refreshed on the next visit. */
const PROFILE_FRESH_MS = 5 * 60_000;

/**
 * True when the profile has no Epic payload yet or the last one aged out. The
 * profile page reads Epic rows, XP and trophy totals from this snapshot, so a
 * one-shot latch left them frozen for the rest of the session.
 */
export function playerProfileStale(maxAgeMs = PROFILE_FRESH_MS): boolean {
  return !S.playerProfileData || Date.now() - S.profileFetchedAt > maxAgeMs;
}

/**
 * Drops an in-flight profile read, e.g. when the signed-in account is replaced
 * or signed out before the GraphQL answer lands.
 */
export function invalidatePlayerProfileLoad(): void {
  profileLoadGen += 1;
  S.profileLoading = false;
}

export async function loadPlayerProfile(
  forceRefresh = false,
  replace = false,
  paintLoading = !S.playerProfileData,
): Promise<void> {
  if (!isTauri) {
    // The browser preview has no IPC answer to await, but the click still asked
    // for the profile page: paint it instead of leaving the previous view up.
    scheduleRender();
    return;
  }
  // `replace` drops an in-flight fetch from the previous account and reads cache.
  if (S.profileLoading && !forceRefresh && !replace) return;
  const gen = ++profileLoadGen;
  S.profileLoading = true;
  S.profileError = "";
  // A visit with an older snapshot already has a full page on screen; painting
  // the skeleton first was one of the profile's several rebuilds. Only the
  // first load, an account switch or an explicit refresh needs it.
  if (paintLoading) scheduleRender();
  try {
    const data = await epicGetPlayerProfile(forceRefresh && !isOffline());
    if (gen !== profileLoadGen) return;
    S.playerProfileData = data;
    S.profileFetchedAt = Date.now();
    saveProfileSnapshot(data);
  } catch (e) {
    if (gen !== profileLoadGen) return;
    // "Not signed in" is a normal state for the combined profile, not an error
    // page; the account pill and the stores carry the real content.
    const message = String(e);
    if (!message.includes("profile.notLoggedIn")) S.profileError = message;
  }
  if (gen !== profileLoadGen) return;
  // Epic's profile payload does not include GOG, Steam or Ubisoft. The shared
  // bulk pass owns the in-flight dedupe and TTL, so a profile opened right
  // after boot reuses that pass instead of starting four more disk scans.
  await loadEpicAchSummaries(forceRefresh, false);
  if (gen !== profileLoadGen) return;
  // One frame-coalesced paint: achievement summaries and this answer can land
  // together, and a second immediate render rebuilt the same page.
  S.profileLoading = false;
  scheduleRender();
}

/**
 * Shows a storefront in a caller-supplied rectangle without leaving the current
 * view. TV Mode uses this so Epic, GOG and Steam stay inside the console shell.
 */
export async function showEmbeddedStore(url: string, rect: StoreRect): Promise<void> {
  cancelStoreDestroy();
  const store = storeIdForUrl(url);
  S.activeStore = store;
  const epoch = ++storeOpenEpoch;
  const warm = warmStores.has(store);
  S.lastStoreUrl = url;
  S.storeMode = "store";
  S.storeLoading = !warm;
  try {
    const result = await invoke<string>("show_store_view", {
      ...childBounds(rect),
      url,
      storeId: store,
      recreate: false,
      ownedLabel: t("store.inLibrary"),
      epicAssistant: storeEpicAssistantEnabled(),
      steamCurrency: storeSteamCurrencyEnabled(),
      steamRate: getSteamTryRate(),
    });
    if (epoch !== storeOpenEpoch || embeddedStoreRect === null) {
      if (embeddedStoreRect === null && S.view !== "store") {
        S.storeShown = false;
        S.storeLoading = false;
        if (isTauri) invoke<string>("hide_store_view").catch(() => {});
      }
      return;
    }
    const shown = result !== "@t:store.pending";
    S.storeShown = shown;
    S.storeLoading = result !== "@t:win.focused";
    armStoreLoadingGuard(store);
    if (shown) warmStores.add(store);
    if (!S.storeLoading) {
      document.getElementById("tv-store-pending")?.setAttribute("hidden", "");
    }
    window.dispatchEvent(new Event("efxlve-pointer-sync"));
    window.setTimeout(syncStoreViewSize, 50);
    window.setTimeout(syncStoreViewSize, 200);
  } catch (e) {
    if (epoch !== storeOpenEpoch) return;
    S.storeShown = false;
    S.storeLoading = false;
    toast(String(e), "err");
  }
}

/** Parks the child webview TV Mode was showing and forgets the embed frame. */
export function releaseEmbeddedStore(): void {
  embeddedStoreRect = null;
  storeOpenEpoch += 1;
  const wasShown = S.storeShown;
  S.storeShown = false;
  S.storeLoading = false;
  if (isTauri && wasShown) {
    invoke<string>("hide_store_view").catch(() => {});
    scheduleStoreDestroy();
  }
}

/** Atomically hides the embedded store webview; falls back to the last non-store view. */
export function hideStore(): void {
  embeddedStoreRect = null;
  storeOpenEpoch += 1;
  const wasShown = S.storeShown;
  S.storeShown = false;
  setStoreProgress(false);
  if (isTauri && (wasShown || S.view === "store")) {
    invoke<string>("hide_store_view").catch((e: unknown) => toast(String(e), "err"));
  }
  if (wasShown) scheduleStoreDestroy();
  if (S.view === "store") S.view = S.lastNonStoreView;
}

/** Single entry point for view changes: store visibility is always updated atomically. */
export function setView(next: View): void {
  if (next !== "store") {
    hideStore();
    // The Full Screen-only Home is not a desktop fallback for leaving the store.
    if (next !== "home") S.lastNonStoreView = next;
  }
  S.view = next;
}

/**
 * Puts a storefront's mark and name inside its tab. Built-in tabs are static in
 * `index.html`; missing built-ins and user-added tabs are created by
 * `syncStoreTabs` so every known storefront always has a button.
 */
function renderStoreTab(btn: HTMLButtonElement, id: string): void {
  if (btn.dataset.rendered === "1") return;
  const label = storeLabel(id);
  btn.innerHTML = `${storeMark(id, 16, "store-tab-logo")}<span class="store-tab-label">${esc(label)}</span>`;
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.dataset.rendered = "1";
}

/** Creates missing built-in tabs and the user-added storefront tabs; drops deleted custom ones. */
function syncStoreTabs(switcher: HTMLElement): void {
  const custom = customStores();
  const wantedCustom = new Set(custom.map((store) => store.id));
  switcher.querySelectorAll<HTMLElement>('[data-store][data-custom="1"]').forEach((btn) => {
    if (!wantedCustom.has(btn.dataset.store ?? "")) btn.remove();
  });
  const present = new Set<string>();
  switcher.querySelectorAll<HTMLElement>("[data-store]").forEach((btn) => {
    if (btn.dataset.store) present.add(btn.dataset.store);
  });
  const createTab = (id: string, isCustom: boolean): void => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tab";
    btn.dataset.act = "open-store";
    btn.dataset.store = id;
    if (isCustom) btn.dataset.custom = "1";
    btn.setAttribute("aria-current", "false");
    switcher.append(btn);
  };
  for (const id of DEFAULT_HEADER_STORES) {
    if (!present.has(id)) createTab(id, false);
  }
  for (const store of custom) {
    if (!present.has(store.id)) createTab(store.id, true);
  }
}

/**
 * Applies the store-bar settings: hidden stores leave the strip, tabs stay
 * logo-only with a full name on the open store, and the scroll arrows follow
 * the new width. The active store falls back to the first visible one.
 */
export function applyStoreTabs(): void {
  const switcher = document.getElementById("store-switcher");
  if (!switcher) return;
  syncStoreTabs(switcher);
  // The saved order is applied by moving the buttons. Hiding alone left the
  // Stores bar in its built-in order.
  const byStore = new Map<string, HTMLButtonElement>();
  switcher.querySelectorAll<HTMLButtonElement>("[data-store]").forEach((btn) => {
    const id = btn.dataset.store;
    if (!id) return;
    byStore.set(id, btn);
    renderStoreTab(btn, id);
  });
  for (const id of storeOrder()) {
    const btn = byStore.get(id);
    if (btn) switcher.append(btn);
  }
  let activeVisible = false;
  byStore.forEach((btn, id) => {
    const hidden = S.hiddenStores.has(id);
    btn.hidden = hidden;
    if (!hidden && id === S.activeStore) activeVisible = true;
  });
  switcher.classList.add("logos-only");
  if (!activeVisible) {
    const first = switcher.querySelector<HTMLElement>("[data-store]:not([hidden])");
    const id = first?.dataset.store;
    if (id) S.activeStore = id;
  }
  updateStoreTabsArrows();
}

export type StoreVisibilityResult = "ok" | "last";

/** Persists a store's visibility. Hiding the last visible store is refused. */
export function setStoreHidden(id: string, hidden: boolean): StoreVisibilityResult {
  if (!isHeaderStore(id)) return "last";
  if (hidden) {
    const remaining = knownStoreIds().filter((store) => store !== id && !S.hiddenStores.has(store));
    if (remaining.length === 0) return "last";
    S.hiddenStores.add(id);
  } else {
    S.hiddenStores.delete(id);
  }
  saveHiddenStores();
  applyStoreTabs();
  return "ok";
}

/**
 * Keeps the open storefront smoothly scrolled into view inside the tab strip
 * if it ever expands past the visible edge.
 */
export function syncStoreTabsPill(): void {
  const switcher = document.getElementById("store-switcher");
  if (!switcher) return;
  const active = switcher.querySelector<HTMLElement>(".tab.active:not([hidden])");
  if (!active || active.offsetWidth === 0) return;
  const left = active.offsetLeft;
  const right = left + active.offsetWidth;
  if (left < switcher.scrollLeft) {
    switcher.scrollTo({ left, behavior: "smooth" });
  } else if (right > switcher.scrollLeft + switcher.clientWidth) {
    switcher.scrollTo({ left: right - switcher.clientWidth, behavior: "smooth" });
  }
}

/**
 * One-time migration for the removed 12-tab cap: custom stores added while the
 * bar was "full" were persisted hidden. Unhide them once so they appear now.
 */
function migrateHiddenCustomStores(): void {
  const key = "efxlve-store-tab-cap-migrated";
  try {
    if (localStorage.getItem(key) === "1") return;
    const customIds = new Set(customStores().map((store) => store.id));
    let changed = false;
    for (const id of [...S.hiddenStores]) {
      if (customIds.has(id)) {
        S.hiddenStores.delete(id);
        changed = true;
      }
    }
    if (changed) saveHiddenStores();
    localStorage.setItem(key, "1");
  } catch {
    // Storage is best-effort; the bar still renders with whatever loaded.
  }
}

// The strip is built from static markup plus the user's own tabs: apply the
// stored choices once at boot and keep the active tab and scroll arrows in step
// with every later switch or new tab.
migrateHiddenCustomStores();
applyStoreTabs();
syncStoreTabsPill();
if (typeof MutationObserver !== "undefined") {
  const switcher = document.getElementById("store-switcher");
  if (switcher) {
    let arrowTimer: ReturnType<typeof setTimeout> | undefined;
    const watch = new MutationObserver(() => {
      syncStoreTabsPill();
      if (arrowTimer) clearTimeout(arrowTimer);
      arrowTimer = setTimeout(updateStoreTabsArrows, 260);
    });
    watch.observe(switcher, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "hidden"],
    });
  }
}

/**
 * Shows the tab scroll arrows only while the tab strip overflows, and dims the
 * arrow on the side that has nothing more to scroll.
 */
export function updateStoreTabsArrows(): void {
  const bar = document.getElementById("store-tabs-bar");
  const scroller = document.getElementById("store-switcher");
  if (!bar || !scroller) return;
  const overflow = scroller.scrollWidth > scroller.clientWidth + 1;
  bar.classList.toggle("has-overflow", overflow);
  const prev = bar.querySelector<HTMLButtonElement>('[data-dir="-1"]');
  const next = bar.querySelector<HTMLButtonElement>('[data-dir="1"]');
  const atStart = scroller.scrollLeft <= 1;
  const atEnd = scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 1;
  if (prev) prev.disabled = !overflow || atStart;
  if (next) next.disabled = !overflow || atEnd;
  syncStoreTabsPill();
}

function initStoreTabsBar(): void {
  const scroller = document.getElementById("store-switcher");
  if (!scroller) return;
  scroller.addEventListener("scroll", updateStoreTabsArrows, { passive: true });
  // A vertical wheel over an overflowing strip scrolls it sideways; the page
  // behind it stays put while the pointer is over the tabs.
  scroller.addEventListener("wheel", (event) => {
    if (scroller.scrollWidth <= scroller.clientWidth + 1) return;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || event.deltaY === 0) return;
    scroller.scrollLeft += event.deltaY;
    event.preventDefault();
  }, { passive: false });
  // ResizeObserver on this strip feeds itself: showing the arrows changes the
  // scroller's size, which fires the observer again and never returns to paint.
  // Watch the header instead: sidebar resizes and window resizes change its
  // width without the arrows affecting it.
  window.addEventListener("resize", updateStoreTabsArrows);
  if (typeof ResizeObserver !== "undefined") {
    const header = document.getElementById("page-header");
    if (header) new ResizeObserver(() => updateStoreTabsArrows()).observe(header);
  }
  updateStoreTabsArrows();
}
initStoreTabsBar();

/**
 * Scrolls the tab strip by one comfortable page. The animation is done here
 * instead of with `scrollBy({ behavior: "smooth" })`, which some WebView2
 * builds skip when the window is not focused. A timer lands the final position
 * even if animation frames are throttled (occluded window).
 */
export function scrollStoreTabs(direction: number): void {
  const scroller = document.getElementById("store-switcher");
  if (!scroller) return;
  const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  const start = scroller.scrollLeft;
  const delta = direction * Math.max(140, Math.round(scroller.clientWidth * 0.6));
  const target = Math.max(0, Math.min(start + delta, max));
  if (target === start) return;
  let landed = false;
  const land = (): void => {
    if (landed) return;
    landed = true;
    scroller.scrollLeft = target;
    // Some environments throttle the scroll event; keep the arrows in step.
    updateStoreTabsArrows();
  };
  window.setTimeout(land, 300);
  const t0 = performance.now();
  const duration = 220;
  const step = (now: number): void => {
    if (landed) return;
    const progress = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    scroller.scrollLeft = start + (target - start) * eased;
    if (progress < 1) {
      requestAnimationFrame(step);
    } else {
      landed = true;
      updateStoreTabsArrows();
    }
  };
  requestAnimationFrame(step);
}

if (isTauri) {
  invoke("set_store_warm_limit", { limit: storeWarmLimit() }).catch(() => {});
  triggerStorePrewarmIfEnabled();
}
