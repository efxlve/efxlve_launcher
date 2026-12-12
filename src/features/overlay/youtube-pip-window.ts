/**
 * Native chrome of the floating YouTube / YouTube Music PiP window (`youtube-pip`).
 *
 * The host window renders only the 28 px drag/control strip (`pip.html`); the
 * actual YouTube watch page lives in a native child webview placed into
 * `#pip-frame`. That gives real window dragging, 4-corner snapping, click-through
 * toggle (`Ctrl+Shift+P`), and localized tooltips without injecting chrome into
 * YouTube's DOM.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { icon } from "../../core/icons";
import { esc } from "../../core/utils";
import { initialLanguage, setLanguage, t } from "../../i18n";
import "../../styles/tokens.css";
import "../../styles/components.css";
import "./overlay.css";

interface PipMeta {
  service?: string;
  title?: string;
  clickThrough?: boolean;
}

let currentService = "youtube";
let currentTitle = "";
let syncFrame: number | null = null;

function frameRect(): { x: number; y: number; width: number; height: number } {
  const frame = document.getElementById("pip-frame");
  if (!frame) return { x: 0, y: 28, width: 480, height: 270 };
  const rect = frame.getBoundingClientRect();
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.max(100, Math.round(rect.width)),
    height: Math.max(100, Math.round(rect.height)),
  };
}

function syncBounds(): void {
  const rect = frameRect();
  if (rect.width < 40 || rect.height < 40) return;
  void invoke("youtube_pip_place", rect).catch(() => undefined);
}

function scheduleSyncBounds(): void {
  if (syncFrame !== null) cancelAnimationFrame(syncFrame);
  syncFrame = requestAnimationFrame(() => {
    syncFrame = null;
    syncBounds();
  });
}

function paintMeta(): void {
  const el = document.getElementById("pip-title");
  if (!el) return;
  const isMusic = currentService === "ytmusic";
  const iconName = isMusic ? "youtube-music" : "youtube";
  const fallback = isMusic ? t("music.youtubeMusic") : t("music.youtube");
  const label = currentTitle.trim() || fallback;
  el.innerHTML = `${icon(iconName, 12)}<span>${esc(label)}</span>`;
}

function applyTooltips(): void {
  const setTip = (act: string, label: string) => {
    const btn = document.querySelector<HTMLElement>(`[data-pip="${act}"]`);
    if (!btn) return;
    btn.title = label;
    btn.setAttribute("aria-label", label);
  };
  setTip("corner", t("overlay.browserPipCorner"));
  setTip("return", t("music.pipReturn"));
  setTip("close", t("common.close"));
}

/** Click-through leaves the bar painted but unable to receive clicks. */
function applyClickThrough(on: boolean): void {
  const hint = document.getElementById("pip-hint");
  if (!hint) return;
  hint.hidden = !on;
  hint.textContent = on ? t("overlay.browserPipClickThrough") : "";
}

function wire(): void {
  applyTooltips();
  paintMeta();

  document.addEventListener("click", (event) => {
    const el = event.target as HTMLElement | null;
    const act = el?.closest<HTMLElement>("[data-pip]")?.dataset.pip;
    if (!act) return;
    if (act === "corner") {
      void invoke("youtube_pip_cycle_corner").catch(() => undefined);
    } else if (act === "return") {
      void invoke("youtube_pip_return").catch(() => undefined);
    } else if (act === "close") {
      void invoke("youtube_pip_close").catch(() => undefined);
    }
  });

  // Native drag first, plus explicit SetWindowPos fallback for environments
  // where a borderless WebView2 topbar drops the native drag gesture.
  let isDragging = false;
  let startMouseX = 0;
  let startMouseY = 0;
  let startWinX = 0;
  let startWinY = 0;

  document.addEventListener("mousedown", async (event) => {
    if (event.button !== 0) return;
    const el = event.target as HTMLElement | null;
    if (!el || el.closest("button")) return;
    if (!el.closest("#pip-bar")) return;

    void invoke("youtube_pip_start_drag").catch(() =>
      getCurrentWindow().startDragging().catch(() => undefined),
    );

    try {
      const pos = await getCurrentWindow().outerPosition();
      startWinX = pos.x;
      startWinY = pos.y;
      startMouseX = event.screenX;
      startMouseY = event.screenY;
      isDragging = true;
    } catch {
      /* outerPosition may be unavailable in tests */
    }
  });

  window.addEventListener("mousemove", (event) => {
    if (!isDragging) return;
    if ((event.buttons & 1) === 0) {
      isDragging = false;
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const newX = Math.round(startWinX + (event.screenX - startMouseX) * dpr);
    const newY = Math.round(startWinY + (event.screenY - startMouseY) * dpr);
    void invoke("youtube_pip_set_position", { x: newX, y: newY }).catch(() => undefined);
  });

  window.addEventListener("mouseup", () => {
    isDragging = false;
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      void invoke("youtube_pip_close").catch(() => undefined);
    }
  });

  const frameEl = document.getElementById("pip-frame");
  if (frameEl && typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => scheduleSyncBounds());
    ro.observe(frameEl);
  }
  window.addEventListener("resize", scheduleSyncBounds);

  void listen<PipMeta>("youtube-pip-meta", (event) => {
    if (event.payload?.service) currentService = event.payload.service;
    if (typeof event.payload?.title === "string") currentTitle = event.payload.title;
    paintMeta();
  }).catch(() => undefined);

  void listen<{ enabled: boolean }>("youtube-pip-click-through", (event) => {
    applyClickThrough(event.payload?.enabled === true);
  }).catch(() => undefined);
}

async function boot(): Promise<void> {
  document.documentElement.dataset.surface = "soft";
  await setLanguage(initialLanguage());
  wire();
  const state = await invoke<PipMeta>("youtube_pip_state").catch(() => null);
  if (state?.service) currentService = state.service;
  if (typeof state?.title === "string") currentTitle = state.title;
  applyClickThrough(state?.clickThrough === true);
  paintMeta();
  syncBounds();
}

if (document.getElementById("pip-frame")) void boot();
