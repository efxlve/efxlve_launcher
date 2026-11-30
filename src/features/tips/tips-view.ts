/**
 * Tips page: a searchable, intent-grouped reference for the launcher.
 *
 * The search filters rows in place; it never rebuilds the page, so the caret
 * and the scroll position stay where the reader left them.
 */

import { icon } from "../../core/icons";
import { overlayHotkeyLabel } from "../../core/page-visibility";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { TIP_GROUPS, TIP_SHORTCUTS, type Tip } from "./tips-content";

/** Case- and accent-insensitive fold, matching the settings search. */
function foldForSearch(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[ıi̇]/g, "i")
    .replace(/ş/g, "s")
    .replace(/ğ/g, "g")
    .replace(/ç/g, "c")
    .replace(/ö/g, "o")
    .replace(/ü/g, "u")
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .replace(/ß/g, "ss");
}

function searchText(parts: string[]): string {
  return parts.join(" ");
}

function tipRow(tip: Tip, groupTitle: string): string {
  const action = tip.actionAttrs
    ? `<button type="button" class="btn ghost small tip-open" ${tip.actionAttrs}>${esc(t("tips.open"))}</button>`
    : "";
  return `
    <article class="tip-row" data-tip-search="${esc(searchText([groupTitle, t(tip.titleKey), t(tip.bodyKey), tip.keywords]))}">
      <span class="tip-icon" aria-hidden="true">${icon(tip.icon, 17)}</span>
      <div class="tip-main">
        <h3 class="tip-title">${esc(t(tip.titleKey))}</h3>
        <p class="tip-body">${esc(t(tip.bodyKey))}</p>
      </div>
      ${action}
    </article>`;
}

function shortcutsHtml(): string {
  return TIP_SHORTCUTS.map((shortcut) => {
    const keys =
      shortcut.labelKey === "tips.shortcutOverlay"
        ? overlayHotkeyLabel().split(" + ")
        : shortcut.keys;
    return `
      <div class="tips-shortcut" data-tip-search="${esc(searchText([t("tips.shortcutsTitle"), t(shortcut.labelKey), keys.join(" "), shortcut.keywords]))}">
        <span class="tips-shortcut-label">${esc(t(shortcut.labelKey))}</span>
        <span class="tips-keys">${keys.map((key) => `<kbd class="kbd">${esc(key)}</kbd>`).join("")}</span>
      </div>`;
  }).join("");
}

/** Hides rows and groups that do not match; the empty state follows the count. */
function applyTipsFilter(query: string): void {
  const tokens = foldForSearch(query).trim().split(/\s+/).filter(Boolean);
  const rows = [...document.querySelectorAll<HTMLElement>("[data-tip-search]")];
  let visible = 0;
  for (const row of rows) {
    const match = tokens.every((token) => foldForSearch(row.dataset.tipSearch || "").includes(token));
    row.classList.toggle("tips-hide", !match);
    if (match) visible++;
  }
  document.querySelectorAll<HTMLElement>("[data-tips-group]").forEach((group) => {
    const anyVisible = [...group.querySelectorAll<HTMLElement>("[data-tip-search]")].some(
      (row) => !row.classList.contains("tips-hide"),
    );
    group.classList.toggle("tips-hide", !anyVisible);
  });
  const empty = document.getElementById("tips-empty");
  if (empty) empty.hidden = !query.trim() || visible > 0;
  const reset = document.getElementById("tips-search-reset");
  if (reset) reset.hidden = !query.trim();
}

let tipsSearchWired = false;

function wireTipsSearch(): void {
  if (tipsSearchWired) return;
  tipsSearchWired = true;
  document.addEventListener("input", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.id !== "tips-search") return;
    applyTipsFilter(input.value);
  });
  document.addEventListener("keydown", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.id !== "tips-search") return;
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (!input.value) {
      input.blur();
      return;
    }
    input.value = "";
    applyTipsFilter("");
    input.focus();
  });
}

/** Every tip points at an existing command; the page adds no new navigation. */
export function renderTipsPage(): string {
  wireTipsSearch();
  const groups = TIP_GROUPS.map(
    (group) => `
      <section class="tips-group" data-tips-group>
        <h2 class="tips-group-title">${esc(t(group.titleKey))}</h2>
        <div class="tips-list">${group.tips.map((tip) => tipRow(tip, t(group.titleKey))).join("")}</div>
      </section>`,
  ).join("");

  return `
    <div class="page tips-page">
      <div class="tips-intro">
        <p class="tips-lead">${esc(t("tips.sub"))}</p>
        <div class="search tips-search">
          ${icon("search", 15)}
          <input
            id="tips-search"
            type="text"
            placeholder="${esc(t("tips.searchPlaceholder"))}"
            aria-label="${esc(t("tips.searchPlaceholder"))}"
            autocomplete="off"
            spellcheck="false"
          />
          <button
            type="button"
            class="tips-search-reset"
            id="tips-search-reset"
            data-act="tips-clear-search"
            title="${esc(t("tips.searchPlaceholder"))}"
            aria-label="${esc(t("tips.searchPlaceholder"))}"
            hidden
          >${icon("x", 12)}</button>
        </div>
      </div>
      ${groups}
      <div id="tips-empty" class="empty-state tips-empty" hidden>
        ${icon("search", 36)}
        <h3>${esc(t("tips.empty"))}</h3>
        <p>${esc(t("tips.emptyHint"))}</p>
      </div>
      <section class="tips-group" data-tips-group>
        <h2 class="tips-group-title">${esc(t("tips.shortcutsTitle"))}</h2>
        <div class="tips-shortcuts">${shortcutsHtml()}</div>
      </section>
    </div>`;
}
