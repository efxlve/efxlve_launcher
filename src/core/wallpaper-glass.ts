/**
 * Desktop-wallpaper glass for OLED HyperGlass.
 *
 * A live DWM blur behind a transparent WebView2 recomposites the whole window
 * on every scroll frame. Instead the Rust side blurs the desktop wallpaper
 * once (`app_blurred_wallpaper`) and this module pins that image to a fixed
 * layer behind the shell. The layer is sized to the monitor and shifted by
 * the window's offset, so the glass lines up with the real desktop while the
 * webview stays opaque. It only repaints when the window moves.
 */

import { invoke } from "@tauri-apps/api/core";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "./constants";

const CACHE_KEY = "efxlve-wallpaper-glass";
const LAYER_ID = "wallpaper-glass";
const DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

interface BlurredWallpaper {
  key: string;
  dataUrl: string | null;
}

interface CachedWallpaper {
  key: string;
  dataUrl: string;
}

let enabled = false;
let seq = 0;
let current: CachedWallpaper | null = null;
let cacheRead = false;
let unlisteners: Array<() => void> = [];
let placeFrame = 0;
let placing = false;
let placeAgain = false;

function readCache(): CachedWallpaper | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null") as Partial<CachedWallpaper> | null;
    if (parsed && typeof parsed.key === "string" && typeof parsed.dataUrl === "string" && DATA_URL.test(parsed.dataUrl)) {
      return { key: parsed.key, dataUrl: parsed.dataUrl };
    }
  } catch {
    /* corrupt entry: fetch a fresh one */
  }
  return null;
}

function writeCache(value: CachedWallpaper | null): void {
  try {
    if (value) localStorage.setItem(CACHE_KEY, JSON.stringify(value));
    else localStorage.removeItem(CACHE_KEY);
  } catch {
    /* quota or private mode: the next start fetches it again */
  }
}

function layer(create: boolean): HTMLElement | null {
  let el = document.getElementById(LAYER_ID);
  if (!el && create && document.body) {
    el = document.createElement("div");
    el.id = LAYER_ID;
    el.setAttribute("aria-hidden", "true");
    document.body.prepend(el);
  }
  return el;
}

function show(dataUrl: string): void {
  const el = layer(true);
  if (!el) return;
  const value = `url("${dataUrl}")`;
  if (el.style.getPropertyValue("--wallpaper-glass") !== value) el.style.setProperty("--wallpaper-glass", value);
  document.documentElement.dataset.windowBackdrop = "wallpaper";
  schedulePlace();
}

function hide(): void {
  delete document.documentElement.dataset.windowBackdrop;
  layer(false)?.remove();
}

/** Sizes the layer to the monitor and offsets it by the window position. */
async function place(): Promise<void> {
  if (placing) {
    placeAgain = true;
    return;
  }
  placing = true;
  try {
    const [pos, monitor] = await Promise.all([getCurrentWindow().innerPosition(), currentMonitor()]);
    const el = layer(false);
    if (!enabled || !el || !monitor) return;
    // Physical pixels to CSS pixels, including any webview zoom.
    const dpr = window.devicePixelRatio || monitor.scaleFactor || 1;
    const dx = (pos.x - monitor.position.x) / dpr;
    const dy = (pos.y - monitor.position.y) / dpr;
    el.style.width = `${monitor.size.width / dpr}px`;
    el.style.height = `${monitor.size.height / dpr}px`;
    el.style.transform = `translate3d(${-dx}px, ${-dy}px, 0)`;
  } catch {
    /* window API unavailable: the layer keeps its viewport-sized default */
  } finally {
    placing = false;
    if (placeAgain) {
      placeAgain = false;
      schedulePlace();
    }
  }
}

function schedulePlace(): void {
  if (placeFrame || !enabled) return;
  placeFrame = window.requestAnimationFrame(() => {
    placeFrame = 0;
    void place();
  });
}

async function refresh(): Promise<void> {
  const mySeq = seq;
  try {
    const result = await invoke<BlurredWallpaper | null>("app_blurred_wallpaper", { known: current?.key ?? null });
    if (mySeq !== seq || !enabled) return;
    if (!result) {
      current = null;
      writeCache(null);
      hide();
      return;
    }
    if (result.dataUrl && DATA_URL.test(result.dataUrl)) {
      current = { key: result.key, dataUrl: result.dataUrl };
      writeCache(current);
    }
    if (current) show(current.dataUrl);
  } catch {
    if (mySeq === seq && !current) hide();
  }
}

function startTracking(): void {
  if (unlisteners.length) return;
  const win = getCurrentWindow();
  const keep = (promise: Promise<() => void>): void => {
    const mySeq = seq;
    void promise
      .then((off) => {
        if (enabled && mySeq === seq) unlisteners.push(off);
        else off();
      })
      .catch(() => undefined);
  };
  keep(win.onMoved(() => schedulePlace()));
  keep(win.onResized(() => schedulePlace()));
  keep(win.onScaleChanged(() => schedulePlace()));
  // The wallpaper may change while the launcher is in the background.
  keep(win.onFocusChanged(({ payload: focused }) => {
    if (focused) void refresh();
  }));
}

function stopTracking(): void {
  for (const off of unlisteners) off();
  unlisteners = [];
  if (placeFrame) window.cancelAnimationFrame(placeFrame);
  placeFrame = 0;
}

/** Turns the wallpaper glass layer on or off. Outside Tauri it stays off. */
export function setWallpaperGlass(on: boolean): void {
  if (typeof document === "undefined") return;
  const want = on && isTauri;
  if (want === enabled) {
    if (want) void refresh();
    return;
  }
  enabled = want;
  seq += 1;
  if (!want) {
    stopTracking();
    hide();
    return;
  }
  if (!cacheRead) {
    cacheRead = true;
    current = readCache();
  }
  if (current) show(current.dataUrl);
  startTracking();
  void refresh();
}
