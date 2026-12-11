/**
 * The Apps page: every destination the launcher can host, grouped by kind and
 * one pin action per card. Opening a card is an ordinary `data-view`, so the
 * back stack, the palette and Full Screen Mode all route it the same way.
 *
 * The search filters cards in place; it never rebuilds the grid, so the caret
 * and the scroll position stay put. The query survives a pin toggle because a
 * pin repaint rebuilds the page.
 */

import { APPS, appAvailable, isAppPinned, type AppDef, type AppGroup } from "../../core/apps";
import { icon } from "../../core/icons";
import { esc } from "../../core/utils";
import { t } from "../../i18n";

const GROUPS: readonly AppGroup[] = ["media", "streaming", "social", "tools"];

const GROUP_LABELS: Record<AppGroup, string> = {
  media: "apps.groupMedia",
  streaming: "apps.groupStreaming",
  social: "apps.groupSocial",
  tools: "apps.groupTools",
};

/** Case- and accent-insensitive fold, matching the Tips and Settings search. */
function foldForSearch(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[ıİ]/g, "i");
}

function card(app: AppDef): string {
  const pinned = isAppPinned(app.id);
  const label = t(app.labelKey);
  const description = t(app.descKey);
  const pinLabel = pinned ? t("apps.unpin") : t("apps.pin");
  const search = foldForSearch(
    `${label} ${description} ${t(GROUP_LABELS[app.group])} ${app.keywords}`,
  );
  return `
    <article class="app-card${pinned ? " is-pinned" : ""}" data-app="${app.id}" data-app-search="${esc(search)}">
      <button type="button" class="app-card-main" data-view="${app.view}" title="${esc(label)}">
        <span class="app-mark" aria-hidden="true">${icon(app.icon, 27)}</span>
        <span class="app-card-text">
          <span class="app-card-name">${esc(label)}</span>
          <span class="app-card-desc">${esc(description)}</span>
        </span>
      </button>
      <div class="app-card-foot">
        <button type="button" class="app-open" data-view="${app.view}">${esc(t("apps.open"))} ${icon("arrow-right", 13)}</button>
        <button
          type="button"
          class="app-pin${pinned ? " is-pinned" : ""}"
          data-act="toggle-app-pin"
          data-app="${app.id}"
          title="${esc(pinLabel)}"
          aria-label="${esc(pinLabel)}"
          aria-pressed="${pinned ? "true" : "false"}"
        >${icon("pin", 13)}<span>${esc(pinLabel)}</span></button>
      </div>
    </article>`;
}

export function renderAppsPage(): string {
  const available = APPS.filter(appAvailable);
  const groups = GROUPS.map((group) => {
    const apps = available.filter((app) => app.group === group);
    if (!apps.length) return "";
    return `
      <section class="apps-group" data-apps-group aria-label="${esc(t(GROUP_LABELS[group]))}">
        <h2 class="apps-group-title">${esc(t(GROUP_LABELS[group]))}</h2>
        <div class="apps-grid">${apps.map(card).join("")}</div>
      </section>`;
  }).join("");
  const searchLabel = t("apps.searchPlaceholder");
  const clearLabel = t("lib.clearSearch");

  return `
    <div class="page apps-page">
      <div class="apps-toolbar">
        <p class="page-sub apps-hint">${esc(t("apps.hint"))}</p>
        <div class="apps-search">
          ${icon("search", 15)}
          <input
            id="apps-search"
            type="text"
            value="${esc(appsQuery)}"
            placeholder="${esc(searchLabel)}"
            aria-label="${esc(searchLabel)}"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
          />
          <button
            type="button"
            id="apps-search-reset"
            class="apps-search-reset"
            title="${esc(clearLabel)}"
            aria-label="${esc(clearLabel)}"
            ${appsQuery ? "" : "hidden"}
          >${icon("x", 12)}</button>
        </div>
      </div>
      ${groups || `<div class="empty apps-empty">
        ${icon("package", 36)}
        <h3>${esc(t("apps.emptyTitle"))}</h3>
        <p>${esc(t("apps.emptyHint"))}</p>
      </div>`}
      <div id="apps-search-empty" class="empty apps-empty" hidden>
        ${icon("search", 36)}
        <h3>${esc(t("apps.noResults"))}</h3>
        <p>${esc(t("apps.noResultsHint"))}</p>
      </div>
    </div>`;
}

/* ---------- Search ---------- */

let appsQuery = "";
let appsSearchWired = false;

/** Hides cards and groups that do not match; the empty state follows the count. */
function applyAppsFilter(query: string): void {
  appsQuery = query;
  const tokens = foldForSearch(query).trim().split(/\s+/).filter(Boolean);
  const cards = [...document.querySelectorAll<HTMLElement>("#view [data-app-search]")];
  let visible = 0;
  for (const card of cards) {
    const match = tokens.every((token) => (card.dataset.appSearch || "").includes(token));
    card.classList.toggle("apps-hide", !match);
    if (match) visible += 1;
  }
  document.querySelectorAll<HTMLElement>("#view [data-apps-group]").forEach((group) => {
    const anyVisible = [...group.querySelectorAll<HTMLElement>("[data-app-search]")].some(
      (card) => !card.classList.contains("apps-hide"),
    );
    group.classList.toggle("apps-hide", !anyVisible);
  });
  const empty = document.getElementById("apps-search-empty");
  if (empty) empty.hidden = !query.trim() || visible > 0;
  const reset = document.getElementById("apps-search-reset");
  if (reset) reset.hidden = !query.trim();
}

function wireAppsSearch(): void {
  if (appsSearchWired) return;
  appsSearchWired = true;
  document.addEventListener("input", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.id !== "apps-search") return;
    applyAppsFilter(input.value);
  });
  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (!target.closest("#apps-search-reset")) return;
    const input = document.getElementById("apps-search") as HTMLInputElement | null;
    if (!input) return;
    input.value = "";
    applyAppsFilter("");
    input.focus();
  });
  document.addEventListener("keydown", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.id !== "apps-search") return;
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (!input.value) {
      input.blur();
      return;
    }
    input.value = "";
    applyAppsFilter("");
    input.focus();
  });
}

/** Applies the stored query after the page markup is on screen. */
export function hydrateAppsPage(): void {
  wireAppsSearch();
  const input = document.getElementById("apps-search") as HTMLInputElement | null;
  if (input && input.value !== appsQuery) input.value = appsQuery;
  applyAppsFilter(appsQuery);
}
