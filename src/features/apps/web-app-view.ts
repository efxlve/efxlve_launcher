/**
 * Embedded web apps: Apple Music, Twitch and Kick.
 *
 * Each app is a normal page inside a native child webview. The site owns its
 * player and its own navigation; the launcher only places the page, parks it
 * off-screen when it leaves the view, and offers Picture in Picture / Open in
 * browser / Back / Reload / Close in the header. A page that is still making
 * sound stays awake, so music and streams keep playing while the launcher is
 * elsewhere.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isAnyWebAppId, isWebAppId, type AnyWebAppId, type WebAppId } from "../../core/apps";
import { isPipCapableApp } from "./app-actions";
import { childBounds } from "../../core/child-bounds";
import { isTauri } from "../../core/constants";
import { customWebAppById, isCustomWebAppId } from "../../core/custom-web-apps";
import { viewEl } from "../../core/dom";
import { icon } from "../../core/icons";
import { pushNavHistory } from "../../core/nav";
import { clearPinnedAppRuntime } from "./pinned-strip";
import { webAppPageVisible } from "../../core/page-visibility";
import { render } from "../../core/render";
import { S } from "../../core/state";
import { t } from "../../i18n";
import { esc } from "../../core/utils";
import { toast } from "../../core/toast";
import { rememberWebAppUrl, savedWebAppUrl } from "../../core/web-app-urls";
import { localizePipError, webAppBack, youtubePipCurrent, youtubePipOpenUrl } from "../music/media-client";
import { COVERING_ROOT_IDS, setView } from "../store/store-view";
import type { View } from "../../core/types";

interface WebAppDef {
  labelKey: string;
  url: string;
}

const WEB_APPS: Record<WebAppId, WebAppDef> = {
  applemusic: { labelKey: "apps.appleMusic", url: "https://music.apple.com/" },
  twitch: { labelKey: "apps.twitch", url: "https://www.twitch.tv/" },
  kick: { labelKey: "apps.kick", url: "https://kick.com/" },
  netflix: { labelKey: "apps.netflix", url: "https://www.netflix.com/" },
  primevideo: { labelKey: "apps.primeVideo", url: "https://www.primevideo.com/" },
  disneyplus: { labelKey: "apps.disneyPlus", url: "https://www.disneyplus.com/" },
  hbomax: { labelKey: "apps.hboMax", url: "https://www.hbomax.com/" },
  crunchyroll: { labelKey: "apps.crunchyroll", url: "https://www.crunchyroll.com/" },
  appletv: { labelKey: "apps.appleTv", url: "https://tv.apple.com/" },
  plex: { labelKey: "apps.plex", url: "https://app.plex.tv/" },
  soundcloud: { labelKey: "apps.soundcloud", url: "https://soundcloud.com/" },
  tidal: { labelKey: "apps.tidal", url: "https://listen.tidal.com/" },
  deezer: { labelKey: "apps.deezer", url: "https://www.deezer.com/" },
  whatsapp: { labelKey: "apps.whatsapp", url: "https://web.whatsapp.com/" },
  telegram: { labelKey: "apps.telegram", url: "https://web.telegram.org/" },
  x: { labelKey: "apps.x", url: "https://x.com/" },
  reddit: { labelKey: "apps.reddit", url: "https://www.reddit.com/" },
  geforcenow: { labelKey: "apps.geforceNow", url: "https://play.geforcenow.com/" },
  xboxcloud: { labelKey: "apps.xboxCloud", url: "https://www.xbox.com/play" },
  steamdb: { labelKey: "apps.steamDb", url: "https://steamdb.info/" },
  hltb: { labelKey: "apps.hltb", url: "https://howlongtobeat.com/" },
  pcgamingwiki: { labelKey: "apps.pcGamingWiki", url: "https://www.pcgamingwiki.com/" },
  nexusmods: { labelKey: "apps.nexusMods", url: "https://www.nexusmods.com/" },
};

function webAppMeta(app: AnyWebAppId): { label: string; url: string } | null {
  if (isWebAppId(app)) {
    return { label: t(WEB_APPS[app].labelKey), url: WEB_APPS[app].url };
  }
  const custom = customWebAppById(app);
  return custom ? { label: custom.name, url: custom.url } : null;
}

function webAppAvailable(app: AnyWebAppId): boolean {
  if (isWebAppId(app)) return webAppPageVisible(app);
  return Boolean(customWebAppById(app));
}

export function webAppForView(view: View): AnyWebAppId | null {
  if (isWebAppId(view)) return view;
  if (isCustomWebAppId(view) && customWebAppById(view)) return view;
  return null;
}

/** The app whose page and header actions are on screen right now. */
let activeApp: AnyWebAppId | null = null;
/** The child webview currently placed in the slot. */
let visibleApp: AnyWebAppId | null = null;
/**
 * The app whose own player is in full screen and therefore covers the window.
 * The native side owns the window; this only tracks the rectangle to place.
 */
let pageFullscreenApp: AnyWebAppId | null = null;
let lastBounds = "";
let pageSettled = false;
let pageSettleTimer: number | null = null;
let slotObserver: ResizeObserver | null = null;
let syncRaf: number | null = null;
let settleTimer: number | null = null;
let listenersReady = false;
let destroyedListening = false;
/** One-shot URL requested by a contextual deep link (Game Page -> Tools app). */
const pendingForcedUrl = new Map<AnyWebAppId, string>();

/**
 * Opens an embedded built-in web app directly at a specific validated URL.
 * Returns false when running outside Tauri or when that app is disabled in
 * Settings so the caller can fall back to the external browser.
 */
export function openWebAppAtUrl(app: WebAppId, url: string): boolean {
  if (!isTauri || !webAppAvailable(app)) return false;
  rememberWebAppUrl(app, url);
  pendingForcedUrl.set(app, url);
  if (S.view === app) {
    lastBounds = "";
    pageSettled = true;
    scheduleSync();
    return true;
  }
  setView(app);
  pushNavHistory({ view: app });
  render();
  return true;
}

function persistWebAppUrl(app: AnyWebAppId): void {
  if (!isTauri) return;
  void invoke<string | null>("web_app_current_url", { service: app })
    .then((url) => rememberWebAppUrl(app, url))
    .catch(() => undefined);
}

if (isTauri) {
  // The overlay's "Open Player" hands over a web app; the listener must exist
  // even when no web app page was opened in this session yet.
  void listen<string>("webapp-open", (event) => {
    const service = event.payload;
    if (!isAnyWebAppId(service) || !webAppAvailable(service)) return;
    if (S.view === service) {
      // A page left parked or suspended behind the overlay is forced back into
      // the slot instead of leaving a blank frame.
      visibleApp = null;
      lastBounds = "";
      pageSettled = true;
      scheduleSync();
      return;
    }
    setView(service);
    pushNavHistory({ view: service });
    render();
  });

  // Persist last same-site URL on hide, blur and pagehide so sudden window
  // exit never races and drops the active stream/album.
  window.addEventListener("pagehide", () => {
    const app = activeApp ?? visibleApp;
    if (app) persistWebAppUrl(app);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      const app = activeApp ?? visibleApp;
      if (app) persistWebAppUrl(app);
    }
  });
  window.setInterval(() => {
    if (!document.hidden && visibleApp) persistWebAppUrl(visibleApp);
  }, 15_000);
  void listen<{ service: string; url: string }>("app-url-remember", (event) => {
    const { service, url } = event.payload;
    if (isAnyWebAppId(service)) rememberWebAppUrl(service, url);
  }).catch(() => undefined);
  // The page's own player (Netflix, Prime Video, Disney+, YouTube…) entered or
  // left full screen. The native host takes the window full screen; the page
  // is then placed over the whole window instead of the slot.
  void listen<{ service: string; active: boolean }>("webapp-page-fullscreen", (event) => {
    const { service, active } = event.payload;
    if (!isAnyWebAppId(service)) return;
    pageFullscreenApp = active ? service : null;
    if (service !== activeApp) return;
    pageSettled = true;
    lastBounds = "";
    scheduleSync();
  }).catch(() => undefined);
  void listen<{ game: string; modId: number }>("nexus-nxm-link", (event) => {
    toast(t("apps.nxmHandedOff", { game: event.payload.game, modId: event.payload.modId }), "ok");
  }).catch(() => undefined);
  void listen("nexus-nxm-no-handler", () => {
    toast(t("apps.nxmNoHandler"), "err");
  }).catch(() => undefined);
}

function onWebAppView(): boolean {
  return webAppForView(S.view) !== null && Boolean(viewEl?.querySelector(".web-app"));
}

function coversOpen(): boolean {
  if (COVERING_ROOT_IDS.some((id) => document.getElementById(id)?.firstElementChild)) return true;
  return Boolean(
    document.querySelector(
      "#palette-root .palette, #couch-root .couch-layer, #couch-root .couch-keyboard-layer",
    ),
  );
}

function clearHeaderActions(): void {
  const host = document.getElementById("page-header-actions");
  if (!host) return;
  if (host.childElementCount > 0) host.innerHTML = "";
  host.classList.remove("has-actions");
}

function paintHeaderActions(): void {
  const host = document.getElementById("page-header-actions");
  if (!host || !activeApp) return;
  const pipBtn = isPipCapableApp(activeApp)
    ? `<button type="button" class="btn ghost small" data-webapp="pip" title="${esc(t("webapp.pip"))}">${icon("monitor", 14)} <span class="webapp-action-label">${esc(t("webapp.pip"))}</span></button>`
    : "";
  host.innerHTML = `
    ${pipBtn}
    <button type="button" class="btn ghost small" data-webapp="browser" title="${esc(t("webapp.openBrowser"))}">${icon("external", 14)} <span class="webapp-action-label">${esc(t("webapp.openBrowser"))}</span></button>
    <button type="button" class="btn ghost small icon-only" data-webapp="back" title="${esc(t("music.back"))}" aria-label="${esc(t("music.back"))}">${icon("arrow-left", 14)}</button>
    <button type="button" class="btn ghost small icon-only" data-webapp="reload" title="${esc(t("webapp.reload"))}" aria-label="${esc(t("webapp.reload"))}">${icon("refresh", 14)}</button>
    <button type="button" class="btn ghost small icon-only" data-webapp="unload" title="${esc(t("apps.unloadTab"))}" aria-label="${esc(t("apps.unloadTab"))}">${icon("x", 14)}</button>`;
  host.classList.add("has-actions");
  host.dataset.ready = "1";
}

/* ---------- Rendering ---------- */

export function renderWebApp(): string {
  const app = webAppForView(S.view);
  if (!app) return "";
  const meta = webAppMeta(app);
  if (!meta) return "";
  const { label, url } = meta;
  if (!isTauri) {
    return `<div class="page web-app-fallback">
      <div class="card web-app-connect">
        <h2>${esc(label)}</h2>
        <p class="music-note">${esc(t("webapp.desktopOnly"))}</p>
        <a class="btn ghost" href="${esc(url)}" target="_blank" rel="noopener">${icon("external", 14)} ${esc(t("webapp.openBrowser"))}</a>
      </div>
    </div>`;
  }
  return `
    <div class="web-app web-app-embedded" data-app="${esc(app)}">
      <div class="web-app-slot" id="web-app-slot">
        <div class="web-app-placeholder">
          <span class="spinner"></span>
          <span>${esc(label)}</span>
        </div>
      </div>
    </div>`;
}

/* ---------- Child placement ---------- */

function hideChild(app: AnyWebAppId): void {
  void invoke("web_app_hide", { service: app }).catch(() => undefined);
}

function settlePage(): void {
  if (pageSettleTimer !== null) {
    window.clearTimeout(pageSettleTimer);
    pageSettleTimer = null;
  }
  pageSettled = true;
  if (onWebAppView()) syncWebApp();
}

/** Wires the page once the slot is on screen. */
export function hydrateWebApp(): void {
  if (!isTauri) {
    // The browser preview has no native child; the fallback card owns its own
    // open link, so do not leave a previous media page's actions behind.
    clearHeaderActions();
    return;
  }
  activeApp = webAppForView(S.view);
  paintHeaderActions();
  ensureListeners();
  observeSlot();
  pageSettled = false;
  if (pageSettleTimer !== null) window.clearTimeout(pageSettleTimer);
  const host = viewEl?.querySelector(".web-app");
  if (host) host.addEventListener("animationend", settlePage, { once: true });
  pageSettleTimer = window.setTimeout(settlePage, 240);
}

/** Hides the child and restores the header when another page takes over. */
export function hideWebApps(): void {
  if (!activeApp) return;
  const app = visibleApp ?? activeApp;
  visibleApp = null;
  activeApp = null;
  pageFullscreenApp = null;
  lastBounds = "";
  pageSettled = false;
  slotObserver?.disconnect();
  slotObserver = null;
  if (pageSettleTimer !== null) {
    window.clearTimeout(pageSettleTimer);
    pageSettleTimer = null;
  }
  if (settleTimer !== null) {
    window.clearTimeout(settleTimer);
    settleTimer = null;
  }
  if (syncRaf !== null) {
    window.cancelAnimationFrame(syncRaf);
    syncRaf = null;
  }
  // Remember the last same-site page before the child is parked; a restart
  // destroys it, and the next visit should reopen the channel, album or stream.
  persistWebAppUrl(app);
  hideChild(app);
  clearHeaderActions();
}

function syncWebApp(): void {
  if (!pageSettled) return;
  const slot = document.getElementById("web-app-slot");
  const app = activeApp;
  if (!slot || !app || !onWebAppView() || coversOpen()) {
    if (visibleApp) {
      hideChild(visibleApp);
      visibleApp = null;
    }
    lastBounds = "";
    return;
  }
  const fullscreen = pageFullscreenApp === app;
  // A player in full screen owns the whole window; the slot no longer decides
  // its rectangle.
  const rect = fullscreen
    ? { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }
    : slot.getBoundingClientRect();
  if (rect.width < 50 || rect.height < 50) return;
  if (visibleApp && visibleApp !== app) {
    // Switching directly between two web apps (e.g. Twitch -> Kick) bypasses
    // `hideWebApps()`, so capture the outgoing app's URL here too.
    persistWebAppUrl(visibleApp);
    hideChild(visibleApp);
    visibleApp = null;
    lastBounds = "";
  }
  const bounds = childBounds(rect);
  const forcedUrl = pendingForcedUrl.get(app) ?? null;
  if (forcedUrl) pendingForcedUrl.delete(app);
  const key = `${app}|${bounds.x}|${bounds.y}|${bounds.width}|${bounds.height}`;
  if (visibleApp === app && key === lastBounds && !forcedUrl) return;
  visibleApp = app;
  lastBounds = key;
  void invoke("web_app_show", {
    service: app,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    url: forcedUrl ?? savedWebAppUrl(app),
    forceNavigate: Boolean(forcedUrl),
    fullscreen,
  })
    .then(() => {
      // The reader may have switched pages while the child was being created.
      if (!onWebAppView() || activeApp !== app) {
        if (visibleApp === app) visibleApp = null;
        hideChild(app);
        return;
      }
      const currentSlot = document.getElementById("web-app-slot");
      if (!currentSlot) return;
      const currentRect =
        pageFullscreenApp === app
          ? { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }
          : currentSlot.getBoundingClientRect();
      if (currentRect.width < 50 || currentRect.height < 50) return;
      const currentBounds = childBounds(currentRect);
      const currentKey = `${app}|${currentBounds.x}|${currentBounds.y}|${currentBounds.width}|${currentBounds.height}`;
      if (currentKey !== lastBounds) scheduleSync();
      window.dispatchEvent(new Event("efxlve-pointer-sync"));
    })
    .catch(() => {
      if (lastBounds === key) lastBounds = "";
    });
}

function scheduleSync(): void {
  if (syncRaf !== null) return;
  syncRaf = window.requestAnimationFrame(() => {
    syncRaf = null;
    syncWebApp();
  });
  if (settleTimer !== null) window.clearTimeout(settleTimer);
  settleTimer = window.setTimeout(() => {
    settleTimer = null;
    if (visibleApp) syncWebApp();
  }, 340);
}

function observeSlot(): void {
  const slot = document.getElementById("web-app-slot");
  if (!slot || typeof ResizeObserver === "undefined") return;
  slotObserver?.disconnect();
  slotObserver = new ResizeObserver(() => {
    if (onWebAppView()) scheduleSync();
  });
  slotObserver.observe(slot);
}

function ensureListeners(): void {
  if (!destroyedListening) {
    destroyedListening = true;
    // The task manager can close a page's child; an open page rebuilds it
    // instead of leaving the slot empty.
    void listen<{ service: string }>("webapp-destroyed", (event) => {
      const service = event.payload.service;
      if (!isAnyWebAppId(service)) return;
      clearPinnedAppRuntime(service);
      if (service !== activeApp || !webAppAvailable(service)) return;
      visibleApp = null;
      lastBounds = "";
      pageSettled = true;
      // Let the native close finish; showing the same label too early can find
      // the dying view and keep a blank slot.
      window.setTimeout(() => {
        if (onWebAppView()) scheduleSync();
      }, 300);
    }).catch(() => undefined);
  }
  if (listenersReady) return;
  listenersReady = true;
  window.addEventListener("resize", () => {
    if (visibleApp) syncWebApp();
  });
  const observer = new MutationObserver(() => {
    if (onWebAppView()) syncWebApp();
  });
  for (const id of COVERING_ROOT_IDS) {
    const el = document.getElementById(id);
    if (el) observer.observe(el, { childList: true });
  }
  for (const id of ["palette-root", "couch-root"]) {
    const el = document.getElementById(id);
    if (el) observer.observe(el, { childList: true, subtree: true });
  }
  document.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-webapp]");
    if (!button || !activeApp) return;
    const action = button.dataset.webapp;
    if (action === "back") {
      void webAppBack(activeApp).catch(() => undefined);
    } else if (action === "pip") {
      const app = activeApp;
      const meta = webAppMeta(app);
      void youtubePipCurrent(app).catch((error) => {
        // Apple Music can open its player directly from any page, whereas
        // Twitch/Kick homepages have no stream to isolate — tell the user
        // clearly instead of loading the browse directory into tiny PiP.
        if (
          (app === "applemusic" ||
            app === "soundcloud" ||
            app === "tidal" ||
            app === "deezer" ||
            isCustomWebAppId(app)) &&
          !String(error).includes("blockedAntiCheat")
        ) {
          const fallback = savedWebAppUrl(app) || meta?.url;
          if (fallback) {
            return youtubePipOpenUrl(app, fallback).catch((fallbackError) => {
              toast(localizePipError(fallbackError), "err");
            });
          }
        }
        toast(localizePipError(error), "err");
      });
    } else if (action === "reload") {
      void invoke("web_app_reload", { service: activeApp }).catch(() => undefined);
    } else if (action === "browser") {
      const app = activeApp;
      const fallbackUrl = webAppMeta(app)?.url ?? "";
      void invoke<string | null>("web_app_current_url", { service: app })
        .catch(() => null)
        .then((url) => {
          const target = url || fallbackUrl;
          if (target) return openUrl(target);
        })
        .catch(() => undefined);
    } else if (action === "unload") {
      const app = activeApp;
      const label = webAppMeta(app)?.label ?? app;
      persistWebAppUrl(app);
      visibleApp = null;
      activeApp = null;
      pageFullscreenApp = null;
      lastBounds = "";
      void invoke("web_app_destroy", { service: app }).catch(() => undefined);
      toast(t("apps.unloadedToast", { app: label }), "ok");
      setView("apps");
      pushNavHistory({ view: "apps" });
      render();
    }
  });
}
