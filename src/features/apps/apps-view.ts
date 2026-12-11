/**
 * The Apps page: every destination the launcher can host, grouped by kind and
 * one pin action per card. Opening a card is an ordinary `data-view`, so the
 * back stack, the palette and Full Screen Mode all route it the same way.
 */

import { APPS, appAvailable, isAppPinned, type AppDef, type AppGroup } from "../../core/apps";
import { icon } from "../../core/icons";
import { esc } from "../../core/utils";
import { t } from "../../i18n";

const GROUPS: readonly AppGroup[] = ["media", "social", "tools"];

const GROUP_LABELS: Record<AppGroup, string> = {
  media: "apps.groupMedia",
  social: "apps.groupSocial",
  tools: "apps.groupTools",
};

function card(app: AppDef): string {
  const pinned = isAppPinned(app.id);
  const label = t(app.labelKey);
  const pinLabel = pinned ? t("apps.unpin") : t("apps.pin");
  return `
    <article class="app-card${pinned ? " is-pinned" : ""}" data-app="${app.id}">
      <button type="button" class="app-card-main" data-view="${app.view}" title="${esc(label)}">
        <span class="app-mark" aria-hidden="true">${icon(app.icon, 26)}</span>
        <span class="app-card-text">
          <span class="app-card-name">${esc(label)}</span>
          <span class="app-card-desc">${esc(t(app.descKey))}</span>
        </span>
      </button>
      <div class="app-card-foot">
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
      <section class="apps-group" aria-label="${esc(t(GROUP_LABELS[group]))}">
        <h2 class="apps-group-title">${esc(t(GROUP_LABELS[group]))}</h2>
        <div class="apps-grid">${apps.map(card).join("")}</div>
      </section>`;
  }).join("");

  return `
    <div class="page apps-page">
      <p class="page-sub apps-hint">${esc(t("apps.hint"))}</p>
      ${groups || `<div class="empty apps-empty">
        ${icon("package", 36)}
        <h3>${esc(t("apps.emptyTitle"))}</h3>
        <p>${esc(t("apps.emptyHint"))}</p>
      </div>`}
    </div>`;
}
