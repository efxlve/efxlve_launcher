/**
 * Console/Steam-style custom right-click context menu.
 *
 * Replaces the default browser context menu on game cards/rows with a console
 * action menu. Menu items reuse the global `data-act` delegation router in
 * `main.ts`, so clicking an item triggers the same handlers as the UI buttons.
 */

import { ctxRoot } from "../../core/dom";
import type { AppId } from "../../core/apps";
import { showAppContextMenu } from "../apps/pinned-strip";
import { icon } from "../../core/icons";
import { isCollectionPinned } from "../../core/collection-pins";
import { IS_WINDOWS } from "../../core/platform";
import { gameVersionsOf, sourceOfKey, summaryOf, sharedOwnerOf } from "../../core/selectors";
import { storeVersionLabel } from "../drawer/external-versions";
import { storeLogo } from "../store/store-logos";
import { S } from "../../core/state";
import { isGamePinned } from "../../core/sidebar-games";
import { statusSubmenuHtml } from "../library/game-status";
import { t } from "../../i18n";
import { esc } from "../../core/utils";

let activeSubmenuEl: HTMLElement | null = null;

/** Remove the open menu and any open submenu, if any. */
export function hideContextMenu(): void {
  if (activeSubmenuEl) {
    activeSubmenuEl.remove();
    activeSubmenuEl = null;
  }
  if (S.ctxMenuEl) {
    S.ctxMenuEl.remove();
    S.ctxMenuEl = null;
  }
}

/** Position cascading submenu relative to trigger button with viewport edge awareness. */
function positionSubmenu(trigger: HTMLElement, sub: HTMLElement): void {
  sub.style.display = "block";
  trigger.setAttribute("aria-expanded", "true");
  const tRect = trigger.getBoundingClientRect();
  const sRect = sub.getBoundingClientRect();

  // Prefer opening on the right side:
  let left = tRect.right + 2;
  // If not enough room on the right, flip to the left of the main menu
  if (left + sRect.width > window.innerWidth - 8) {
    left = tRect.left - sRect.width - 2;
  }
  left = Math.max(8, Math.min(left, window.innerWidth - sRect.width - 8));

  // Align vertical top with trigger top, offset slightly for padding match
  let top = tRect.top - 4;
  if (top + sRect.height > window.innerHeight - 8) {
    top = window.innerHeight - sRect.height - 8;
  }
  top = Math.max(8, top);

  sub.style.left = `${Math.round(left)}px`;
  sub.style.top = `${Math.round(top)}px`;
}

/** Build and position the context menu at the given viewport coordinates. */
export function showContextMenu(x: number, y: number, appName: string): void {
  hideContextMenu();
  const s = summaryOf(appName);
  if (!s) return;
  const installed = !!s.installed;
  const faved = S.epicFav.has(appName);
  const pinned = isGamePinned(appName);

  const item = (
    act: string,
    label: string,
    iconName: Parameters<typeof icon>[0],
    danger = false,
  ): string =>
    `<button class="ctx-item${danger ? " danger" : ""}" role="menuitem" data-act="${act}" data-id="${esc(appName)}">${icon(iconName, 15)}<span>${label}</span></button>`;

  const menu = document.createElement("div");
  menu.className = "ctx-menu";
  menu.setAttribute("role", "menu");
  // Games from another saved account: no install/manage, only the switch.
  const shared = sharedOwnerOf(appName);
  // Steam games: direct actions follow the Steam Direct switch; launch stays with the client.
  const isSteam = appName.startsWith("steam::");
  // Companion games: install/uninstall go through their own client. Amazon
  // Games is launcher-managed (Nile), so it gets its own items below.
  const source = sourceOfKey(appName);
  const isAmazon = source === "amazon";
  const isItch = source === "itch";
  const isCustom = source === "custom";
  const isCompanion = source !== "epic" && source !== "gog" && source !== "steam" && !isAmazon && !isItch && !isCustom;
/** Riot games have no web storefront: the client owns its shop. */
const isRiot = source === "riot";
  const companionItem = (act: string, label: string, iconName: Parameters<typeof icon>[0], danger = false): string =>
    `<button class="ctx-item${danger ? " danger" : ""}" role="menuitem" data-act="${act}" data-id="${esc(appName)}" data-store="${source}">${icon(iconName, 15)}<span>${label}</span></button>`;
  // Amazon items carry the bare product id the Nile commands take.
  const amazonItem = (act: string, label: string, iconName: Parameters<typeof icon>[0], danger = false): string =>
    `<button class="ctx-item${danger ? " danger" : ""}" role="menuitem" data-act="${act}" data-id="${esc(appName.slice(8))}">${icon(iconName, 15)}<span>${label}</span></button>`;
  // itch.io items carry the bare game id the butlerd commands take.
  const itchItem = (act: string, label: string, iconName: Parameters<typeof icon>[0], danger = false): string =>
    `<button class="ctx-item${danger ? " danger" : ""}" role="menuitem" data-act="${act}" data-id="${esc(appName.slice(6))}">${icon(iconName, 15)}<span>${label}</span></button>`;
  const steamItem = (mode: string, label: string, iconName: Parameters<typeof icon>[0], danger = false): string =>
    `<button class="ctx-item${danger ? " danger" : ""}" role="menuitem" data-act="steam-action" data-id="${esc(appName.slice(7))}" data-mode="${mode}">${icon(iconName, 15)}<span>${label}</span></button>`;
  const versions = gameVersionsOf(appName);
  const versionBlock = versions.length < 2
    ? ""
    : `${versions.map((version) => {
        const active = version.appName === appName;
        return `<button class="ctx-item${active ? " is-current" : ""}" role="menuitemradio" aria-checked="${active}" data-act="prefer-version" data-id="${esc(version.appName)}">${storeLogo(version.source, 15)}<span>${esc(storeVersionLabel(version.source))}</span><span class="ctx-check">${active ? icon("check", 14) : ""}</span></button>`;
      }).join("")}<div class="ctx-sep"></div>`;

  const { triggerHtml, submenuHtml } = statusSubmenuHtml(appName);

  menu.innerHTML = `
    <div class="ctx-head" title="${esc(s.title)}">${esc(s.title)}</div>
    ${versionBlock}
    ${shared
      ? `<button class="ctx-item" role="menuitem" data-act="shared-switch" data-id="${esc(shared.ownerKey)}">${icon("arrow-left-right", 15)}<span>${t("shared.switchTo", { name: esc(shared.ownerName) })}</span></button>`
      : isSteam
        ? `${!s.installed ? steamItem("install", t("common.install"), "download") : s.updateAvailable ? steamItem("update", t("common.update"), "download") : S.epicBackendLaunch.has(appName) ? item("epic-play", t("common.play"), "play") : steamItem("launch", t("common.play"), "play")}
    ${s.installed ? steamItem("validate", t("steam.validate"), "shield") : ""}
    ${item("manage-game", t("common.manage"), "settings")}`
        : isAmazon
          ? `${!installed ? amazonItem("amazon-install", t("common.install"), "download") : s.updateAvailable ? amazonItem("amazon-install", t("common.update"), "download") : amazonItem("amazon-play", t("common.play"), "play")}
    ${item("manage-game", t("common.manage"), "settings")}`
          : isItch
            ? `${S.runningGames.has(appName)
                ? itchItem("itch-stop", t("common.stop"), "square")
                : !installed
                  ? itchItem("itch-install", t("common.install"), "download")
                  : s.updateAvailable
                    ? itchItem("itch-update", t("common.update"), "download")
                    : itchItem("itch-play", t("common.play"), "play")}
    ${item("manage-game", t("common.manage"), "settings")}`
          : isCustom
            ? `${S.runningGames.has(appName)
                ? item("epic-stop", t("common.stop"), "square")
                : installed
                  ? item("epic-play", t("common.play"), "play")
                  : item("pick-custom-exe-for", t("customGames.setExe"), "folder")}
    ${item("edit-custom-game", t("common.edit"), "edit")}`
            : `${installed
                ? isCompanion && (source === "ea" || source === "ubisoft") && s.updateAvailable
                  ? companionItem(source === "ubisoft" ? "epic-install" : "companion-install", t("common.update"), "download")
                  : item("epic-play", t("common.play"), "play")
                : isCompanion
                  ? companionItem(source === "ubisoft" ? "epic-install" : "companion-install", t("common.install"), "download")
                  : item("epic-install", t("common.install"), "download")}
    ${!isCustom ? item("manage-game", t("common.manage"), "settings") : ""}`}
    ${!shared && !isSteam && installed && (s.updateAvailable || S.availableUpdates.has(appName))
      ? item("toggle-ignore-update", S.ignoredUpdates.has(appName) ? t("ctx.restoreIndicator") : t("ctx.ignoreIndicator"), S.ignoredUpdates.has(appName) ? "bell" : "bell-off")
      : ""}
    <div class="ctx-sep"></div>
    ${!shared && !isSteam && !isCustom && !isItch && installed && IS_WINDOWS ? item("manage-create-shortcut", t("ctx.shortcut"), "external") : ""}
    ${!shared && installed ? item("epic-open-folder", t("ctx.openFolder"), "folder") : ""}
    ${!shared && !isSteam && !isCustom && !isItch && installed ? item("manage-create-backup", t("ctx.backup"), "cloud") : ""}
    ${item("epic-fav", faved ? t("ctx.favRemove") : t("ctx.favAdd"), "heart")}
    ${!shared && (installed || pinned) ? item("toggle-pinned-game", pinned ? t("sidebar.unpinGame") : t("sidebar.pinGame"), "pin") : ""}
    ${!shared ? item("manage-game-collections", t("ctx.addToCollection"), "layers") : ""}
    ${triggerHtml}
    ${!isRiot && !isAmazon && !isCustom ? item("epic-store-page", t("ctx.storePage"), "globe") : ""}
    ${item("open-rename-game-modal", t("ctx.rename"), "edit")}
    ${item("open-sort-name-modal", t("ctx.sortName"), "arrow-down-a-z")}
    ${item("hide-game", t("ctx.hide"), "eye-off")}
    ${!shared && (installed || isCustom)
      ? `<div class="ctx-sep"></div>${isSteam
          ? S.steamDirectEnabled
            ? `<button class="ctx-item danger" role="menuitem" data-act="steam-direct-uninstall" data-id="${esc(appName.slice(7))}" data-app="${esc(appName)}">${icon("trash", 15)}<span>${t("steam.uninstall")}</span></button>`
            : steamItem("uninstall", t("steam.uninstall"), "trash", true)
          : isAmazon
            ? amazonItem("amazon-uninstall", t("common.uninstall"), "trash", true)
            : isItch
              ? itchItem("itch-uninstall", t("common.uninstall"), "trash", true)
            : isCompanion
              ? companionItem("companion-uninstall", t("common.uninstall"), "trash", true)
              : isCustom
                ? item("custom-game-remove", t("customGames.delete"), "trash", true)
                : item("epic-uninstall", t("common.uninstall"), "trash", true)}`
      : ""}
  `;

  const root = ctxRoot || document.body;
  root.appendChild(menu);
  S.ctxMenuEl = menu;

  const subWrap = document.createElement("div");
  subWrap.innerHTML = submenuHtml.trim();
  const submenu = (subWrap.firstElementChild as HTMLElement) || document.createElement("div");
  submenu.style.display = "none";
  root.appendChild(submenu);
  activeSubmenuEl = submenu;

  const triggerEl = menu.querySelector<HTMLElement>(".ctx-submenu-trigger");
  if (triggerEl) {
    let closeTimer: number | null = null;
    const cancelClose = (): void => {
      if (closeTimer !== null) {
        window.clearTimeout(closeTimer);
        closeTimer = null;
      }
    };
    const scheduleClose = (): void => {
      cancelClose();
      closeTimer = window.setTimeout(() => {
        submenu.style.display = "none";
        triggerEl.setAttribute("aria-expanded", "false");
      }, 160);
    };
    const showSub = (): void => {
      cancelClose();
      positionSubmenu(triggerEl, submenu);
    };

    triggerEl.addEventListener("mouseenter", showSub);
    triggerEl.addEventListener("mouseleave", scheduleClose);
    triggerEl.addEventListener("click", () => {
      if (submenu.style.display === "block") {
        submenu.style.display = "none";
        triggerEl.setAttribute("aria-expanded", "false");
      } else {
        showSub();
      }
    });

    submenu.addEventListener("mouseenter", cancelClose);
    submenu.addEventListener("mouseleave", scheduleClose);

    menu.querySelectorAll(".ctx-item:not(.ctx-submenu-trigger)").forEach((otherItem) => {
      otherItem.addEventListener("mouseenter", () => {
        cancelClose();
        submenu.style.display = "none";
        triggerEl.setAttribute("aria-expanded", "false");
      });
    });
  }

  // Clamp to the viewport. Measure once to avoid layout thrashing.
  const rect = menu.getBoundingClientRect();
  const px = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const py = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = `${px}px`;
  menu.style.top = `${py}px`;
  menu.querySelector<HTMLElement>(".ctx-item")?.focus({ preventScroll: true });
}

/** Right-click a collection tab to edit it or pin it to the strip. */
function showCollectionTabMenu(x: number, y: number, colId: string): void {
  hideContextMenu();
  const col = S.epicCollections.find((c) => c.id === colId);
  if (!col) return;
  const pinned = isCollectionPinned(colId);
  const pinnedList = [...S.pinnedCollections];
  const pinIdx = pinnedList.indexOf(colId);
  const canMoveLeft = pinIdx > 0;
  const canMoveRight = pinIdx >= 0 && pinIdx < pinnedList.length - 1;

  const menu = document.createElement("div");
  menu.className = "ctx-menu";
  menu.setAttribute("role", "menu");
  menu.innerHTML = `<button class="ctx-item" role="menuitem" data-act="edit-collection" data-col-id="${esc(colId)}">${icon("edit", 15)}<span>${t("col.edit")}</span></button>
    ${canMoveLeft ? `<button class="ctx-item" role="menuitem" data-act="move-pinned-collection" data-col-id="${esc(colId)}" data-dir="-1">${icon("arrow-left", 15)}<span>${t("col.moveLeft")}</span></button>` : ""}
    ${canMoveRight ? `<button class="ctx-item" role="menuitem" data-act="move-pinned-collection" data-col-id="${esc(colId)}" data-dir="1">${icon("arrow-right", 15)}<span>${t("col.moveRight")}</span></button>` : ""}
    <button class="ctx-item" role="menuitem" data-act="toggle-pinned-collection" data-col-id="${esc(colId)}" aria-pressed="${pinned}">${icon("pin", 15)}<span>${esc(pinned ? t("col.unpinFromTabs") : t("col.pinToTabs"))}</span></button>`;
  const root = ctxRoot || document.body;
  root.appendChild(menu);
  S.ctxMenuEl = menu;
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
}

/** Register the global listeners that open and dismiss the context menu. */
export function initContextMenu(): void {
  document.addEventListener(
    "contextmenu",
    (e) => {
      // Disables default Chromium/Edge context menu across the desktop app.
      e.preventDefault();
      const colRow = (e.target as HTMLElement).closest<HTMLElement>(
        ".col-gallery-card, .col-rail-row-wrap[data-col-id], .lib-pinned-chip[data-col-id]",
      );
      if (colRow?.dataset.colId) {
        showCollectionTabMenu(e.clientX, e.clientY, colRow.dataset.colId);
        return;
      }
      const appTile = (e.target as HTMLElement).closest<HTMLElement>("#sb-pinned .sb-app[data-app], .app-card[data-app]");
      if (appTile?.dataset.app) {
        showAppContextMenu(e.clientX, e.clientY, appTile.dataset.app as AppId);
        return;
      }
      const splitRow = (e.target as HTMLElement).closest<HTMLElement>(".lib-split-row-wrap[data-split-row]");
      if (splitRow?.dataset.splitRow) {
        showContextMenu(e.clientX, e.clientY, splitRow.dataset.splitRow);
        return;
      }
      // The embedded Split game page is not a library tile: right-clicking its
      // text, notes or art must not open the card menu for the whole pane.
      if ((e.target as HTMLElement).closest("#lib-split-detail")) {
        hideContextMenu();
        return;
      }
      const target = (e.target as HTMLElement).closest<HTMLElement>('[data-act="epic-detail"][data-id], [data-lib-item]');
      if (!target) {
        hideContextMenu();
        return;
      }
      // The click action and the item key normally live on the same tile, but a
      // patched or future tile may only carry `data-lib-item`; read either.
      const id = target.dataset.id || target.dataset.libItem;
      if (id) showContextMenu(e.clientX, e.clientY, id);
    },
    true,
  );

  // Clicking outside closes the menu. Clicking a menu item lets the global
  // `data-act` router run first, then closes on the next tick.
  document.addEventListener(
    "click",
    (e) => {
      const target = e.target as HTMLElement;
      if (target.closest(".ctx-menu")) {
        if (target.closest(".ctx-submenu-trigger")) {
          return;
        }
        window.setTimeout(hideContextMenu, 0);
        return;
      }
      hideContextMenu();
    },
    true,
  );

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (S.ctxMenuEl || activeSubmenuEl)) {
      hideContextMenu();
    }
  });

  window.addEventListener("scroll", hideContextMenu, true);
  window.addEventListener("resize", hideContextMenu, { passive: true });
}
