/**
 * Interactive enhancements for the sidebar Pinned Apps strip and app tiles:
 * - Drag-and-drop reordering of pinned icons (persisted to `PINNED_APPS_KEY`)
 * - In-place live status micro-dots (playing / PiP / running idle)
 * - Right-click context menu (`#ctx-root .ctx-menu`) for quick actions
 */

import {
  appFor,
  appLabel,
  isAppPinned,
  paintPinnedApps,
  reorderPinnedApps,
  type AppId,
} from "../../core/apps";
import { ctxRoot } from "../../core/dom";
import { icon } from "../../core/icons";
import { updateSidebarActive } from "../../core/nav";
import { S } from "../../core/state";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { isPipCapableApp, isUnloadableApp } from "./app-actions";

let dragWired = false;
let draggedAppId: AppId | null = null;
let lastDotState: {
  playing: Set<string>;
  alive: Set<string>;
  pipService: string | null;
  unread: Record<string, number>;
} = { playing: new Set(), alive: new Set(), pipService: null, unread: {} };

function clearDropHighlights(host: HTMLElement): void {
  host.querySelectorAll<HTMLElement>(".sb-app.is-drop-target, .sb-app.is-dragging").forEach((el) => {
    el.classList.remove("is-drop-target", "is-dragging");
  });
}

/** Wires HTML5 drag-and-drop reorder once on `#sb-pinned`. */
export function initPinnedStripDrag(): void {
  if (dragWired) return;
  const host = document.getElementById("sb-pinned");
  if (!host) return;
  dragWired = true;

  host.addEventListener("dragstart", (event) => {
    const btn = (event.target as HTMLElement).closest<HTMLElement>(".sb-app[data-app]");
    if (!btn?.dataset.app) return;
    draggedAppId = btn.dataset.app as AppId;
    btn.classList.add("is-dragging");
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", draggedAppId);
    }
  });

  host.addEventListener("dragover", (event) => {
    if (!draggedAppId) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>(".sb-app[data-app]");
    if (!target || target.dataset.app === draggedAppId) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    host.querySelectorAll<HTMLElement>(".sb-app.is-drop-target").forEach((el) => {
      if (el !== target) el.classList.remove("is-drop-target");
    });
    target.classList.add("is-drop-target");
  });

  host.addEventListener("dragleave", (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>(".sb-app[data-app]");
    if (target) target.classList.remove("is-drop-target");
  });

  host.addEventListener("drop", (event) => {
    if (!draggedAppId) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>(".sb-app[data-app]");
    const from = draggedAppId;
    draggedAppId = null;
    clearDropHighlights(host);
    if (!target?.dataset.app) return;
    event.preventDefault();
    const to = target.dataset.app as AppId;
    if (reorderPinnedApps(from, to)) {
      paintPinnedApps();
      updateSidebarActive();
      reapplyPinnedAppDots();
    }
  });

  host.addEventListener("dragend", () => {
    draggedAppId = null;
    clearDropHighlights(host);
  });

  // Repaint micro-dots whenever the pinned strip is rebuilt (e.g. pin toggle).
  window.addEventListener("discord-badge-refresh", reapplyPinnedAppDots);
}

/** Patches the live status micro-dot on every pinned sidebar app icon in place. */
/** Forgets a destroyed app's stale dot until the next runtime snapshot. */
export function clearPinnedAppRuntime(id: string): void {
  lastDotState.playing.delete(id);
  lastDotState.alive.delete(id);
  delete lastDotState.unread[id];
  if (lastDotState.pipService === id) lastDotState.pipService = null;
  reapplyPinnedAppDots();
}

export function paintPinnedAppDots(state: {
  playing: ReadonlySet<string>;
  alive?: ReadonlySet<string>;
  pipService: string | null;
  unread?: Record<string, number>;
}): void {
  lastDotState = {
    playing: new Set(state.playing),
    alive: state.alive ? new Set(state.alive) : new Set(lastDotState.alive),
    pipService: state.pipService,
    unread: state.unread ? { ...state.unread } : lastDotState.unread,
  };
  reapplyPinnedAppDots();
}

function reapplyPinnedAppDots(): void {
  const host = document.getElementById("sb-pinned");
  if (!host) return;
  host.querySelectorAll<HTMLElement>(".sb-app[data-app]").forEach((btn) => {
    const id = btn.dataset.app;
    if (!id) return;
    const dot = btn.querySelector<HTMLElement>(".sb-app-dot");
    if (dot) {
      const isPlaying = lastDotState.playing.has(id);
      const isPip = lastDotState.pipService === id;
      const isAlive = lastDotState.alive.has(id);
      const show = isPlaying || isPip || isAlive;
      dot.classList.toggle("hidden", !show);
      dot.classList.toggle("is-playing", isPlaying);
      dot.classList.toggle("is-pip", !isPlaying && isPip);
      dot.classList.toggle("is-alive", !isPlaying && !isPip && isAlive);
    }
    const unreadEl = btn.querySelector<HTMLElement>("[data-app-unread]");
    if (unreadEl) {
      const count = lastDotState.unread[id] ?? 0;
      unreadEl.textContent = count > 99 ? "99+" : String(count);
      unreadEl.classList.toggle("hidden", count <= 0);
    }
  });
}

/** Opens a right-click context menu for any pinned sidebar icon or Apps Hub card. */
export function showAppContextMenu(x: number, y: number, appId: AppId): void {
  if (S.ctxMenuEl) {
    S.ctxMenuEl.remove();
    S.ctxMenuEl = null;
  }
  const app = appFor(appId);
  if (!app) return;
  const label = appLabel(app);
  const pinned = isAppPinned(app.id);
  const canPip = isPipCapableApp(app.id);
  const canUnload = isUnloadableApp(app.id);
  const isAlive = lastDotState.alive.has(app.id) || lastDotState.playing.has(app.id);

  const items: string[] = [
    `<div class="ctx-head">${esc(label)}</div>`,
    `<button type="button" class="ctx-item" role="menuitem" data-view="${esc(app.view)}">${icon(app.icon, 15)}<span>${esc(t("apps.open"))}</span></button>`,
  ];
  if (canPip) {
    items.push(
      `<button type="button" class="ctx-item" role="menuitem" data-act="app-card-pip" data-app="${esc(app.id)}">${icon("monitor", 15)}<span>${esc(t("music.pip"))}</span></button>`,
    );
  }
  if (canUnload) {
    items.push(
      `<button type="button" class="ctx-item" role="menuitem" data-act="app-open-browser" data-app="${esc(app.id)}">${icon("external", 15)}<span>${esc(t("webapp.openBrowser"))}</span></button>`,
    );
    if (isAlive || S.view === app.id) {
      items.push(
        `<button type="button" class="ctx-item" role="menuitem" data-act="app-card-unload" data-app="${esc(app.id)}">${icon("x", 15)}<span>${esc(t("apps.unloadTab"))}</span></button>`,
      );
    }
  }
  items.push(`<div class="ctx-sep"></div>`);
  items.push(
    `<button type="button" class="ctx-item" role="menuitem" data-act="toggle-app-pin" data-app="${esc(app.id)}">${icon("pin", 15)}<span>${esc(pinned ? t("apps.unpin") : t("apps.pin"))}</span></button>`,
  );
  if (app.custom) {
    items.push(
      `<button type="button" class="ctx-item" role="menuitem" data-act="edit-custom-webapp" data-app="${esc(app.id)}">${icon("edit", 15)}<span>${esc(t("apps.editWebApp"))}</span></button>`,
      `<button type="button" class="ctx-item danger" role="menuitem" data-act="remove-custom-webapp" data-app="${esc(app.id)}">${icon("trash", 15)}<span>${esc(t("apps.removeWebApp"))}</span></button>`,
    );
  }

  const menu = document.createElement("div");
  menu.className = "ctx-menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = items.join("");
  const root = ctxRoot || document.body;
  root.appendChild(menu);
  S.ctxMenuEl = menu;
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
}
