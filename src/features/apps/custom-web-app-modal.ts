/**
 * Modal for adding a Custom Web App either from 1-click presets (Netflix,
 * Prime Video, Disney+, SoundCloud, WhatsApp Web, X, Reddit, GeForce NOW) or
 * from any HTTPS URL with a chosen icon.
 */

import { paintPinnedApps } from "../../core/apps";
import {
  addCustomWebApp,
  customWebAppById,
  CUSTOM_WEB_APP_ICONS,
  CUSTOM_WEB_APP_PRESETS,
  loadCustomWebApps,
  MAX_CUSTOM_WEB_APPS,
  updateCustomWebApp,
  type CustomWebAppId,
} from "../../core/custom-web-apps";
import { icon, type IconName } from "../../core/icons";
import { render } from "../../core/render";
import { toast } from "../../core/toast";
import { esc } from "../../core/utils";
import { t } from "../../i18n";

const ROOT_ID = "options-root";

let isOpen = false;
let editingId: CustomWebAppId | null = null;
let selectedIcon: IconName = "globe";
let escapeWired = false;

function rootEl(): HTMLElement | null {
  return document.getElementById(ROOT_ID);
}

function wireEscape(): void {
  if (escapeWired) return;
  escapeWired = true;
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isOpen) {
      event.preventDefault();
      closeCustomWebAppModal();
    }
  });
}

export function closeCustomWebAppModal(): void {
  if (!isOpen) return;
  isOpen = false;
  const root = rootEl();
  if (root) root.innerHTML = "";
}

export function openCustomWebAppModal(): void {
  wireEscape();
  isOpen = true;
  editingId = null;
  selectedIcon = "globe";
  paintModal();
}

/** Opens the same form with an existing app's values. */
export function openEditCustomWebApp(id: CustomWebAppId): void {
  const app = customWebAppById(id);
  if (!app) return;
  wireEscape();
  isOpen = true;
  editingId = app.id;
  selectedIcon = app.icon;
  paintModal();
}

export function selectCustomWebAppIcon(next: string): void {
  if (!isOpen) return;
  if (!(CUSTOM_WEB_APP_ICONS as readonly string[]).includes(next)) return;
  selectedIcon = next as IconName;
  const root = rootEl();
  if (!root) return;
  root.querySelectorAll<HTMLElement>("[data-webapp-icon]").forEach((btn) => {
    const active = btn.dataset.webappIcon === selectedIcon;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function showAddError(code: "name" | "url" | "limit" | "duplicate"): void {
  if (code === "name") toast(t("apps.customErrName"), "err");
  else if (code === "url") toast(t("apps.customErrUrl"), "err");
  else if (code === "duplicate") toast(t("apps.customErrDuplicate"), "err");
  else toast(t("apps.customErrLimit", { max: MAX_CUSTOM_WEB_APPS }), "err");
}

export function addPresetWebApp(slug: string): void {
  const preset = CUSTOM_WEB_APP_PRESETS.find((item) => item.slug === slug);
  if (!preset) return;
  const result = addCustomWebApp({
    name: preset.name,
    url: preset.url,
    icon: preset.icon,
    slug: preset.slug,
    description: t(preset.descKey),
  });
  if (!result.ok) {
    showAddError(result.error);
    return;
  }
  toast(t("apps.customAdded", { name: result.app.name }), "ok");
  paintPinnedApps();
  render();
  if (isOpen) paintModal();
}

export function submitCustomWebAppForm(): void {
  const nameInput = document.getElementById("custom-webapp-name") as HTMLInputElement | null;
  const urlInput = document.getElementById("custom-webapp-url") as HTMLInputElement | null;
  const input = {
    name: nameInput?.value ?? "",
    url: urlInput?.value ?? "",
    icon: selectedIcon,
  };
  const editing = editingId;
  const result = editing ? updateCustomWebApp(editing, input) : addCustomWebApp(input);
  if (!result.ok) {
    showAddError(result.error);
    if (result.error === "name") nameInput?.focus();
    else if (result.error === "url" || result.error === "duplicate") urlInput?.focus();
    return;
  }
  toast(
    t(editing ? "apps.customUpdated" : "apps.customAdded", { name: result.app.name }),
    "ok",
  );
  closeCustomWebAppModal();
  paintPinnedApps();
  render();
}

function paintModal(): void {
  const root = rootEl();
  if (!root || !isOpen) return;
  const existing = loadCustomWebApps();
  const existingUrls = new Set(existing.map((item) => item.url));
  const editing = editingId ? customWebAppById(editingId) : undefined;
  const atLimit = existing.length >= MAX_CUSTOM_WEB_APPS;
  const blocked = !editing && atLimit;

  const presetsHtml = CUSTOM_WEB_APP_PRESETS.map((preset) => {
    const added = existingUrls.has(preset.url);
    return `
      <button
        type="button"
        class="webapp-preset-chip${added ? " is-added" : ""}"
        data-act="add-preset-webapp"
        data-slug="${esc(preset.slug)}"
        ${added || blocked ? "disabled" : ""}
        title="${esc(t(preset.descKey))}"
      >
        <span class="webapp-preset-ic">${icon(preset.icon, 15)}</span>
        <span class="webapp-preset-name">${esc(preset.name)}</span>
        ${added ? `<span class="webapp-preset-check">${icon("check", 13)}</span>` : `<span class="webapp-preset-plus">${icon("plus", 13)}</span>`}
      </button>`;
  }).join("");

  const iconsHtml = CUSTOM_WEB_APP_ICONS.map((name) => {
    const active = name === selectedIcon;
    return `
      <button
        type="button"
        class="webapp-icon-opt${active ? " active" : ""}"
        data-act="pick-custom-webapp-icon"
        data-webapp-icon="${esc(name)}"
        aria-label="${esc(name)}"
        aria-pressed="${active ? "true" : "false"}"
        title="${esc(name)}"
      >${icon(name, 16)}</button>`;
  }).join("");

  root.innerHTML = `
    <div class="playtime-overlay" data-act="close-custom-webapp-backdrop">
      <div class="playtime-dialog webapp-modal-dialog" role="dialog" aria-modal="true" aria-labelledby="custom-webapp-title">
        <div class="playtime-header">
          <div class="playtime-header-title">
            <span class="playtime-header-icon">${icon("globe", 18)}</span>
            <div style="min-width:0">
              <h2 id="custom-webapp-title">${esc(t(editing ? "apps.editWebApp" : "apps.addWebAppTitle"))}</h2>
              <div class="playtime-header-sub">${esc(
                editing
                  ? editing.url
                  : t("apps.addWebAppSub", { count: existing.length, max: MAX_CUSTOM_WEB_APPS }),
              )}</div>
            </div>
          </div>
          <button type="button" class="icon-btn" data-act="close-custom-webapp-modal" title="${esc(t("common.close"))}" aria-label="${esc(t("common.close"))}">
            ${icon("x", 16)}
          </button>
        </div>
        <div class="playtime-body webapp-modal-body">
          ${
            editing
              ? ""
              : `<div class="webapp-modal-section">
            <div class="webapp-modal-label">${esc(t("apps.presetsLabel"))}</div>
            <div class="webapp-preset-grid">${presetsHtml}</div>
          </div>
          <div class="webapp-modal-divider"></div>`
          }
          <div class="webapp-modal-section">
            <div class="webapp-modal-label">${esc(t("apps.customFormLabel"))}</div>
            <div class="webapp-form-row">
              <div class="webapp-field">
                <label for="custom-webapp-name">${esc(t("apps.customNameLabel"))}</label>
                <input
                  id="custom-webapp-name"
                  type="text"
                  class="input"
                  maxlength="40"
                  placeholder="${esc(t("apps.customNamePlaceholder"))}"
                  value="${esc(editing?.name ?? "")}"
                  autocomplete="off"
                  spellcheck="false"
                  ${blocked ? "disabled" : ""}
                />
              </div>
              <div class="webapp-field">
                <label for="custom-webapp-url">${esc(t("apps.customUrlLabel"))}</label>
                <input
                  id="custom-webapp-url"
                  type="url"
                  class="input"
                  placeholder="https://example.com"
                  value="${esc(editing?.url ?? "")}"
                  autocomplete="off"
                  spellcheck="false"
                  ${blocked ? "disabled" : ""}
                />
              </div>
            </div>
            <div class="webapp-field">
              <span class="webapp-field-caption">${esc(t("apps.customIconLabel"))}</span>
              <div class="webapp-icon-grid">${iconsHtml}</div>
            </div>
          </div>
        </div>
        <div class="playtime-footer">
          <button type="button" class="btn ghost" data-act="close-custom-webapp-modal">${esc(t("common.cancel"))}</button>
          <button type="button" class="btn primary" data-act="submit-custom-webapp" ${blocked ? "disabled" : ""}>${icon(editing ? "check" : "plus", 14)}<span>${esc(t(editing ? "common.save" : "apps.addWebApp"))}</span></button>
        </div>
      </div>
    </div>`;

  const nameInput = document.getElementById("custom-webapp-name") as HTMLInputElement | null;
  const urlInput = document.getElementById("custom-webapp-url") as HTMLInputElement | null;
  const onEnter = (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submitCustomWebAppForm();
    }
  };
  nameInput?.addEventListener("keydown", onEnter);
  urlInput?.addEventListener("keydown", onEnter);
  if (!blocked) nameInput?.focus();
}
