/**
 * The Apps page: every destination the launcher can host, grouped by kind with
 * one pin control per tile. Opening a card is an ordinary `data-view`, so the
 * back stack, the palette and Full Screen Mode all route it the same way.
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

function card(app: AppDef): string {
  const pinned = isAppPinned(app.id);
  const label = t(app.labelKey);
  const description = t(app.descKey);
  const pinLabel = pinned ? t("apps.unpin") : t("apps.pin");
  return `
    <article class="card app-card${pinned ? " is-pinned" : ""}" data-app="${app.id}">
      <button type="button" class="app-card-open" data-view="${app.view}" title="${esc(label)}">
        <span class="app-mark" aria-hidden="true">${icon(app.icon, 24)}</span>
        <span class="app-card-copy">
          <span class="app-card-name">${esc(label)}</span>
          <span class="app-card-desc">${esc(description)}</span>
        </span>
      </button>
      <button
        type="button"
        class="app-pin${pinned ? " is-pinned" : ""}"
        data-act="toggle-app-pin"
        data-app="${app.id}"
        title="${esc(pinLabel)}"
        aria-label="${esc(pinLabel)}"
        aria-pressed="${pinned ? "true" : "false"}"
      >${icon("pin", 12)}<span>${esc(pinLabel)}</span></button>
    </article>`;
}

export function renderAppsPage(): string {
  const available = APPS.filter(appAvailable);
  const groups = GROUPS.map((group) => {
    const apps = available.filter((app) => app.group === group);
    if (!apps.length) return "";
    const title = t(GROUP_LABELS[group]);
    return `
      <section class="apps-group" aria-label="${esc(title)}">
        <div class="apps-group-head">
          <h2 class="section-title apps-group-title">${esc(title)}</h2>
        </div>
        <div class="apps-grid">${apps.map(card).join("")}</div>
      </section>`;
  }).join("");

  return `
    <div class="page apps-page">
      <p class="page-sub apps-hint">${esc(t("apps.hint"))}</p>
      ${groups || `<div class="card empty-panel apps-empty">
        <span class="empty-panel-mark" aria-hidden="true">${icon("package", 24)}</span>
        <h3 class="empty-panel-title">${esc(t("apps.emptyTitle"))}</h3>
        <p class="empty-panel-desc">${esc(t("apps.emptyHint"))}</p>
      </div>`}
    </div>`;
}
