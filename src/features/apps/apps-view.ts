/**
 * The Live Apps Hub: every destination the launcher can host, grouped by kind
 * with live running/playing/PiP indicators, instant search, an inline Manage
 * Apps drawer, Custom Web Apps, and one-click PiP/Unload/Pin controls.
 */

import {
  APPS,
  allApps,
  appAvailable,
  appDesc,
  appLabel,
  isAppPinned,
  isWebAppId,
  MAX_PINNED_APPS,
  pinnedApps,
  type AppDef,
  type AppGroup,
  type AppId,
} from "../../core/apps";
import { isTauri } from "../../core/constants";
import { icon } from "../../core/icons";
import { getDiscordBadgeState } from "../../core/nav";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import {
  appsRuntimeStatus,
  type AppsRuntimeStatus,
} from "../music/media-client";
import { isPipCapableApp, isUnloadableApp } from "./app-actions";
import { paintPinnedAppDots } from "./pinned-strip";

const GROUPS: readonly AppGroup[] = ["music", "media", "streaming", "social", "custom", "tools"];

const GROUP_LABELS: Record<AppGroup, string> = {
  music: "apps.groupMusic",
  media: "apps.groupMedia",
  streaming: "apps.groupStreaming",
  social: "apps.groupSocial",
  custom: "apps.groupCustom",
  tools: "apps.groupTools",
};

const MANAGE_ACTIONS: Partial<Record<AppId, string>> = {
  spotify: "toggle-spotify-page",
  ytmusic: "toggle-ytmusic-page",
  youtube: "toggle-youtube-page",
  discord: "toggle-discord-page",
  notes: "toggle-notes-sidebar",
  screenshots: "toggle-screenshots-sidebar",
};

let searchQuery = "";
let manageOpen = false;
let lastStatus: AppsRuntimeStatus | null = null;
let pollTimer: number | null = null;

export function toggleAppsManageDrawer(): void {
  manageOpen = !manageOpen;
}

export function clearAppsSearch(): void {
  searchQuery = "";
  const input = document.getElementById("apps-search-input") as HTMLInputElement | null;
  if (input) {
    input.value = "";
    input.focus();
  }
  applyAppsSearchFilter();
}

function manageDrawerHtml(): string {
  if (!manageOpen) return "";
  const items = APPS.map((app) => {
    const isWeb = isWebAppId(app.id);
    const act = isWeb ? "toggle-webapp-page" : MANAGE_ACTIONS[app.id];
    if (!act) return "";
    const enabled = appAvailable(app);
    const appAttr = isWeb ? ` data-app="${esc(app.id)}"` : "";
    return `
      <div class="apps-manage-item">
        <span class="apps-manage-ic" aria-hidden="true">${icon(app.icon, 16)}</span>
        <span class="apps-manage-name">${esc(appLabel(app))}</span>
        <label class="switch">
          <input
            type="checkbox"
            data-act="${act}"${appAttr}
            ${enabled ? "checked" : ""}
            aria-label="${esc(appLabel(app))}"
          />
          <span class="track"></span>
        </label>
      </div>`;
  }).join("");

  return `
    <section class="card apps-manage-drawer" id="apps-manage-drawer" aria-label="${esc(t("apps.manageApps"))}">
      <div class="apps-manage-head">
        <div>
          <h3 class="apps-manage-title">${esc(t("apps.manageApps"))}</h3>
          <p class="apps-manage-desc">${esc(t("apps.manageAppsDesc"))}</p>
        </div>
        <button type="button" class="icon-btn" data-act="toggle-apps-manage" title="${esc(t("common.close"))}" aria-label="${esc(t("common.close"))}">
          ${icon("x", 15)}
        </button>
      </div>
      <div class="apps-manage-grid">${items}</div>
    </section>`;
}

function card(app: AppDef, atPinLimit: boolean): string {
  const pinned = isAppPinned(app.id);
  const label = appLabel(app);
  const description = appDesc(app);
  const pinLabel = pinned ? t("apps.unpin") : t("apps.pin");
  const pinTitle = !pinned && atPinLimit ? t("apps.pinLimit", { count: MAX_PINNED_APPS }) : pinLabel;
  const canPip = isPipCapableApp(app.id);
  const canUnload = isUnloadableApp(app.id);
  const searchIndex = `${label} ${description} ${app.keywords} ${app.customUrl ?? ""}`.toLowerCase();

  const pipBtn = canPip
    ? `<button type="button" class="app-quick-btn app-pip-btn" data-act="app-card-pip" data-app="${esc(app.id)}" title="${esc(t("music.pip"))}" aria-label="${esc(t("music.pip"))}">${icon("monitor", 12)}</button>`
    : "";
  const unloadBtn = canUnload
    ? `<button type="button" class="app-quick-btn app-unload-btn" data-act="app-card-unload" data-app="${esc(app.id)}" title="${esc(t("apps.unloadTab"))}" aria-label="${esc(t("apps.unloadTab"))}" hidden>${icon("x", 12)}</button>`
    : "";
  const editBtn = app.custom
    ? `<button type="button" class="app-quick-btn" data-act="edit-custom-webapp" data-app="${esc(app.id)}" title="${esc(t("apps.editWebApp"))}" aria-label="${esc(t("apps.editWebApp"))}">${icon("edit", 12)}</button>`
    : "";
  const removeBtn = app.custom
    ? `<button type="button" class="app-remove-btn" data-act="remove-custom-webapp" data-app="${esc(app.id)}" title="${esc(t("apps.removeWebApp"))}" aria-label="${esc(t("apps.removeWebApp"))}">${icon("trash", 12)}</button>`
    : "";
  const dcBadge =
    app.id === "discord"
      ? `<span id="apps-card-dc-badge" class="app-card-dc-badge tabular-nums" hidden></span>`
      : app.id === "whatsapp" || app.id === "telegram"
        ? `<span class="app-card-dc-badge app-card-unread-badge tabular-nums" hidden></span>`
        : "";

  return `
    <article class="card app-card${pinned ? " is-pinned" : ""}" data-app="${esc(app.id)}" data-search="${esc(searchIndex)}">
      <button type="button" class="app-card-open" data-view="${esc(app.view)}" title="${esc(label)}">
        <span class="app-mark" aria-hidden="true">
          ${icon(app.icon, 24)}
          <span class="app-mark-dot hidden"></span>
          ${dcBadge}
        </span>
        <span class="app-card-copy">
          <span class="app-card-title-row">
            <span class="app-card-name">${esc(label)}</span>
            <span class="app-live-pill hidden"></span>
          </span>
          <span class="app-card-now hidden"></span>
          <span class="app-card-desc">${esc(description)}</span>
        </span>
      </button>
      <div class="app-card-top-actions">
        ${unloadBtn}
        ${pipBtn}
        ${editBtn}
        ${removeBtn}
        <button
          type="button"
          class="app-pin${pinned ? " is-pinned" : ""}"
          data-act="toggle-app-pin"
          data-app="${esc(app.id)}"
          title="${esc(pinTitle)}"
          aria-label="${esc(pinTitle)}"
          aria-pressed="${pinned ? "true" : "false"}"
        >${icon("pin", 12)}<span>${esc(pinLabel)}</span></button>
      </div>
    </article>`;
}

export function renderAppsPage(): string {
  const available = allApps().filter(appAvailable);
  const atPinLimit = pinnedApps().length >= MAX_PINNED_APPS;
  const groups = GROUPS.map((group) => {
    const apps = available.filter((app) => app.group === group);
    if (!apps.length) return "";
    const title = t(GROUP_LABELS[group]);
    return `
      <section class="apps-group" data-apps-group="${group}" aria-label="${esc(title)}">
        <div class="apps-group-head">
          <h2 class="section-title apps-group-title">${esc(title)}</h2>
        </div>
        <div class="apps-grid">${apps.map((app) => card(app, atPinLimit)).join("")}</div>
      </section>`;
  }).join("");

  return `
    <div class="page apps-page">
      <div class="apps-head-bar">
        <p class="page-sub apps-hint">${esc(t("apps.hint"))}</p>
        <div class="apps-toolbar">
          <div class="apps-search-box">
            <span class="apps-search-ic" aria-hidden="true">${icon("search", 14)}</span>
            <input
              id="apps-search-input"
              type="search"
              class="apps-search-input"
              value="${esc(searchQuery)}"
              placeholder="${esc(t("apps.searchPlaceholder"))}"
              autocomplete="off"
              spellcheck="false"
            />
            <button
              type="button"
              id="apps-search-clear"
              class="apps-search-clear"
              data-act="clear-apps-search"
              title="${esc(t("common.clear"))}"
              aria-label="${esc(t("common.clear"))}"
              ${searchQuery ? "" : "hidden"}
            >${icon("x", 12)}</button>
          </div>
          <button
            type="button"
            class="btn ghost small${manageOpen ? " active" : ""}"
            data-act="toggle-apps-manage"
            aria-expanded="${manageOpen ? "true" : "false"}"
          >${icon("sliders", 14)}<span>${esc(t("apps.manageApps"))}</span></button>
          <button type="button" class="btn primary small" data-act="open-add-webapp">
            ${icon("plus", 14)}<span>${esc(t("apps.addWebApp"))}</span>
          </button>
        </div>
      </div>
      ${manageDrawerHtml()}
      ${groups || `<div class="card empty-panel apps-empty">
        <span class="empty-panel-mark" aria-hidden="true">${icon("package", 24)}</span>
        <h3 class="empty-panel-title">${esc(t("apps.emptyTitle"))}</h3>
        <p class="empty-panel-desc">${esc(t("apps.emptyHint"))}</p>
        <div class="apps-empty-actions">
          <button type="button" class="btn primary small" data-act="toggle-apps-manage">${icon("sliders", 14)}<span>${esc(t("apps.manageApps"))}</span></button>
          <button type="button" class="btn ghost small" data-view="settings" data-settings-section="appearance">${icon("settings", 14)}<span>${esc(t("nav.settings"))}</span></button>
        </div>
      </div>`}
      <div class="card empty-panel apps-empty" id="apps-no-results" hidden>
        <span class="empty-panel-mark" aria-hidden="true">${icon("search", 24)}</span>
        <h3 class="empty-panel-title">${esc(t("apps.noResults"))}</h3>
        <p class="empty-panel-desc">${esc(t("apps.noResultsHint"))}</p>
        <div class="apps-empty-actions">
          <button type="button" class="btn ghost small" data-act="clear-apps-search">${icon("x", 14)}<span>${esc(t("common.clear"))}</span></button>
        </div>
      </div>
    </div>`;
}

function applyAppsSearchFilter(): void {
  const q = searchQuery.trim().toLowerCase();
  const clearBtn = document.getElementById("apps-search-clear");
  if (clearBtn) clearBtn.hidden = !q;

  const groups = document.querySelectorAll<HTMLElement>(".apps-page .apps-group");
  let visibleCards = 0;
  groups.forEach((group) => {
    let groupVisible = 0;
    group.querySelectorAll<HTMLElement>(".app-card").forEach((el) => {
      const hay = el.dataset.search ?? "";
      const match = !q || hay.includes(q);
      el.hidden = !match;
      if (match) {
        groupVisible += 1;
        visibleCards += 1;
      }
    });
    group.hidden = groupVisible === 0;
  });

  const noResults = document.getElementById("apps-no-results");
  if (noResults) {
    noResults.hidden = !(q.length > 0 && groups.length > 0 && visibleCards === 0);
  }
}

function patchAppsRuntimeDom(status: AppsRuntimeStatus): void {
  const aliveSet = new Set(status.alive ?? []);
  const playingSet = new Set(status.playing ?? []);
  const dcState = getDiscordBadgeState();
  if (dcState.inCall) playingSet.add("discord");
  const pipService = status.pipService || null;
  const unread = status.unread ?? {};

  paintPinnedAppDots({ playing: playingSet, alive: aliveSet, pipService, unread });

  document.querySelectorAll<HTMLElement>(".apps-page .app-card[data-app]").forEach((el) => {
    const id = el.dataset.app;
    if (!id) return;
    const isPlaying = playingSet.has(id);
    const isAlive = aliveSet.has(id);
    const isPip = pipService === id;
    const track = status.tracks?.[id];

    el.classList.toggle("is-playing", isPlaying);
    el.classList.toggle("is-alive", isAlive);
    el.classList.toggle("is-pip", isPip);

    const dot = el.querySelector<HTMLElement>(".app-mark-dot");
    if (dot) {
      const showDot = isPlaying || isPip || isAlive;
      dot.classList.toggle("hidden", !showDot);
      dot.classList.toggle("is-playing", isPlaying);
      dot.classList.toggle("is-pip", !isPlaying && isPip);
      dot.classList.toggle("is-alive", !isPlaying && !isPip && isAlive);
    }

    const pill = el.querySelector<HTMLElement>(".app-live-pill");
    if (pill) {
      if (isPip) {
        pill.textContent = t("music.pip");
        pill.className = "app-live-pill is-pip";
      } else if (id === "discord" && dcState.inCall) {
        pill.textContent = t("apps.statusInCall");
        pill.className = "app-live-pill is-playing";
      } else if (isPlaying) {
        pill.textContent = track?.isLive ? t("music.live") : t("apps.statusPlaying");
        pill.className = "app-live-pill is-playing";
      } else if (isAlive) {
        pill.textContent = t("apps.statusRunning");
        pill.className = "app-live-pill is-alive";
      } else {
        pill.textContent = "";
        pill.className = "app-live-pill hidden";
      }
    }

    const nowEl = el.querySelector<HTMLElement>(".app-card-now");
    if (nowEl) {
      let line = "";
      if (track?.title) {
        line = track.artist ? `${track.title} · ${track.artist}` : track.title;
      } else if (id === "discord" && dcState.inCall) {
        line = t("overlay.discordVoiceTitle");
      }
      nowEl.textContent = line;
      nowEl.classList.toggle("hidden", !line);
    }

    const unloadBtn = el.querySelector<HTMLElement>(".app-unload-btn");
    if (unloadBtn) unloadBtn.hidden = !isAlive;

    const pipBtn = el.querySelector<HTMLElement>(".app-pip-btn");
    if (pipBtn) {
      pipBtn.classList.toggle("is-active", isPip);
      const pipTitle = isPip ? t("music.pipReturn") : t("music.pip");
      pipBtn.title = pipTitle;
      pipBtn.setAttribute("aria-label", pipTitle);
    }

    if (id === "discord") {
      const dcBadge = el.querySelector<HTMLElement>("#apps-card-dc-badge");
      if (dcBadge) {
        dcBadge.textContent = dcState.unread > 99 ? "99+" : String(dcState.unread);
        dcBadge.hidden = dcState.unread === 0;
      }
    } else if (id === "whatsapp" || id === "telegram") {
      const badge = el.querySelector<HTMLElement>(".app-card-unread-badge");
      if (badge) {
        const count = unread[id] ?? 0;
        badge.textContent = count > 99 ? "99+" : String(count);
        badge.hidden = count <= 0;
      }
    }
  });
}

/** Fetches the latest runtime status from Rust and patches cards in place. */
export async function refreshAppsRuntime(): Promise<void> {
  if (!isTauri) return;
  const status = await appsRuntimeStatus().catch(() => null);
  if (!status) return;
  lastStatus = status;
  patchAppsRuntimeDom(status);
}

/** Wires search input and starts lightweight live status polling on the Apps page. */
export function hydrateAppsPage(): void {
  const input = document.getElementById("apps-search-input") as HTMLInputElement | null;
  if (input && input.dataset.wired !== "1") {
    input.dataset.wired = "1";
    input.addEventListener("input", () => {
      searchQuery = input.value;
      applyAppsSearchFilter();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && searchQuery) {
        event.preventDefault();
        clearAppsSearch();
      }
    });
  }
  applyAppsSearchFilter();
  if (lastStatus) patchAppsRuntimeDom(lastStatus);
  void refreshAppsRuntime();
  if (pollTimer === null && isTauri) {
    pollTimer = window.setInterval(() => {
      if (!document.hidden && document.querySelector(".apps-page")) {
        void refreshAppsRuntime();
      }
    }, 2500);
  }
}

/** Stops Apps Hub polling when navigating to another screen. */
export function leaveAppsPage(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}
