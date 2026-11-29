/**
 * Theme showcase grid, Theme Designer modal & Import/Export system.
 *
 * Provides a responsive theme gallery with live miniature launcher mockups,
 * real-time customizable theme creator with frosted glass, wallpaper gallery,
 * dual-tone accent gradients, glow intensity, and .efxtheme/.efxpack import/export.
 */

import { themeModalRoot } from "../../core/dom";
import { icon } from "../../core/icons";
import { render } from "../../core/render";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { esc } from "../../core/utils";
import {
  applySurface,
  builtinThemeInput,
  customThemes,
  customTokens,
  deleteCustomTheme,
  duplicateTheme,
  exportThemeJson,
  exportThemePack,
  getCustomThemeInput,
  importThemeJson,
  importThemePack,
  previewCustomTheme,
  saveCustomTheme,
  sanitizeSceneUrl,
  themeById,
  themes,
  SURFACE_APPLIED_EVENT,
  THEME_PRESETS,
  PRESET_WALLPAPERS,
  type CustomThemeInput,
  type ThemeDef,
} from "../../core/themes";
import { t } from "../../i18n";
import { THEME_FAVORITES_KEY } from "../../core/constants";
import { themeColorFamily, type ThemeColorFamily } from "../../core/theme/colors";

type ThemeFilter = "all" | "favorites" | "dark" | "light" | "custom";
type ThemeColorFilter = ThemeColorFamily | "all";
let currentFilter: ThemeFilter = "all";
let currentColor: ThemeColorFilter = "all";
let themeQuery = "";
let themeSearchWired = false;

interface ThemeColorGroup {
  id: ThemeColorFamily;
  swatch: string;
}

const THEME_COLOR_LABELS: Record<ThemeColorFamily, string> = {
  red: "settings.themeColorRed",
  orange: "settings.themeColorOrange",
  yellow: "settings.themeColorYellow",
  green: "settings.themeColorGreen",
  cyan: "settings.themeColorCyan",
  blue: "settings.themeColorBlue",
  purple: "settings.themeColorPurple",
  pink: "settings.themeColorPink",
  neutral: "settings.themeColorNeutral",
};

/** Hue order, so the chips read like a colour wheel, with neutral last. */
const THEME_COLOR_GROUPS: readonly ThemeColorGroup[] = [
  { id: "red", swatch: "#e5484d" },
  { id: "orange", swatch: "#f97316" },
  { id: "yellow", swatch: "#fcee0a" },
  { id: "green", swatch: "#22c55e" },
  { id: "cyan", swatch: "#22d3ee" },
  { id: "blue", swatch: "#3b82f6" },
  { id: "purple", swatch: "#8b5cf6" },
  { id: "pink", swatch: "#ec4899" },
  { id: "neutral", swatch: "#9ca3af" },
];
const THEME_COLOR_IDS = new Set<string>(THEME_COLOR_GROUPS.map((group) => group.id));

function countThemeColors(list: readonly ThemeDef[]): Record<ThemeColorFamily, number> {
  const counts: Record<ThemeColorFamily, number> = {
    red: 0,
    orange: 0,
    yellow: 0,
    green: 0,
    cyan: 0,
    blue: 0,
    purple: 0,
    pink: 0,
    neutral: 0,
  };
  for (const theme of list) counts[themeColorFamily(theme)] += 1;
  return counts;
}

/**
 * The catalog carries 250 themes. Building every card before the gallery
 * paints costs an older PC thousands of nodes and a large HTML parse, so the
 * grid starts with one batch and appends the next when its sentinel nears the
 * viewport. Searching still covers the whole catalog and re-batches its hits.
 */
const THEME_BATCH = 48;
let galleryCategoryThemes: ThemeDef[] = [];
let galleryThemes: ThemeDef[] = [];
let galleryRendered = 0;
let galleryObserver: IntersectionObserver | null = null;
let themeSearchTimer = 0;

let favoriteCache: Set<string> | null = null;

function themeFavorites(): Set<string> {
  if (favoriteCache) return favoriteCache;
  favoriteCache = new Set();
  try {
    const parsed = JSON.parse(localStorage.getItem(THEME_FAVORITES_KEY) ?? "[]") as unknown;
    if (Array.isArray(parsed)) {
      for (const id of parsed) {
        if (typeof id === "string" && id.length > 0) favoriteCache.add(id);
      }
    }
  } catch {
    /* private mode or a corrupt list: start without favourites */
  }
  return favoriteCache;
}

function persistThemeFavorites(favorites: Set<string>): void {
  favoriteCache = favorites;
  try {
    localStorage.setItem(THEME_FAVORITES_KEY, JSON.stringify([...favorites]));
  } catch {
    /* private mode: the session still reorders the cards */
  }
}

function toggleThemeFavorite(id: string): void {
  if (!id) return;
  const favorites = themeFavorites();
  if (favorites.has(id)) favorites.delete(id);
  else favorites.add(id);
  persistThemeFavorites(favorites);

  // The favorites view only shows starred cards, so removing one has to drop
  // the card and update the filter count. Other views reorder in place.
  if (currentFilter === "favorites") {
    render();
    return;
  }

  const card = [...document.querySelectorAll<HTMLElement>(".theme-card")].find(
    (item) => item.dataset.surface === id,
  );
  const button = card?.querySelector<HTMLButtonElement>(".theme-favorite-btn") ?? null;
  const active = favorites.has(id);
  if (button) {
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    const label = active ? t("settings.themeUnfavorite") : t("settings.themeFavorite");
    button.title = label;
    button.setAttribute("aria-label", label);
  }

  const grid = card?.parentElement;
  if (!grid) return;
  const cards = [...grid.querySelectorAll<HTMLElement>(".theme-card")];
  cards.sort(
    (a, b) =>
      Number(favorites.has(b.dataset.surface ?? "")) -
      Number(favorites.has(a.dataset.surface ?? "")),
  );
  cards.forEach((item) => grid.appendChild(item));
  // The sentinel must stay after the last card, or the next append lands
  // inside the batch the user is already looking at.
  const sentinel = grid.querySelector<HTMLElement>(".theme-gallery-sentinel");
  if (sentinel) grid.appendChild(sentinel);
}

function themeDisplayName(theme: ThemeDef): string {
  return theme.name ?? (theme.labelKey ? t(theme.labelKey) : theme.id);
}

/** The card's searchable text, shared by the renderer and the lazy filter. */
function themeSearchText(theme: ThemeDef): string {
  const tags = theme.tags?.join(" ") ?? "";
  const color = themeColorFamily(theme);
  return `${themeDisplayName(theme)} ${theme.scheme} ${color} ${t(THEME_COLOR_LABELS[color])} ${tags}${theme.custom ? " custom" : ""}`;
}

function sortThemesByFavorites(list: ThemeDef[], favorites: Set<string>): ThemeDef[] {
  return [...list].sort(
    (a, b) => Number(favorites.has(b.id)) - Number(favorites.has(a.id)),
  );
}

function themeEmptyState(): string {
  if (currentFilter === "custom" && customThemes().length === 0) {
    return `<div class="theme-empty-custom">
      <span style="font-size: 24px; opacity: 0.8;">${icon("sparkles", 28)}</span>
      <span>${esc(t("settings.themeEmptyCustom"))}</span>
      <button type="button" class="btn primary small" data-act="theme-add">
        ${icon("plus", 13)} ${t("settings.themeAdd")}
      </button>
    </div>`;
  }
  if (currentFilter === "favorites" && !themes().some((theme) => themeFavorites().has(theme.id))) {
    return `<div class="theme-empty-custom">
      <span style="font-size: 24px; opacity: 0.8;">${icon("star", 28)}</span>
      <span>${esc(t("settings.themeEmptyFavorites"))}</span>
    </div>`;
  }
  if (currentColor !== "all" && !themeQuery.trim()) {
    const group = THEME_COLOR_GROUPS.find((item) => item.id === currentColor);
    return `<div class="theme-empty-custom">
      <span class="theme-empty-color-dot" style="background: ${esc(group?.swatch ?? "#9ca3af")};"></span>
      <span>${esc(t("settings.themeEmptyColor"))}</span>
      <button type="button" class="btn ghost small" data-act="theme-color" data-color="all">
        ${esc(t("settings.themeColorAll"))}
      </button>
    </div>`;
  }
  return `<div class="theme-empty-custom">
    <span style="font-size: 24px; opacity: 0.8;">${icon("search", 28)}</span>
    <span>${esc(t("settings.searchEmpty"))}</span>
  </div>`;
}

function themeSentinelHtml(remaining: number): string {
  return remaining > 0
    ? `<div class="theme-gallery-sentinel" aria-hidden="true"></div>`
    : "";
}

function disconnectThemeGallery(): void {
  galleryObserver?.disconnect();
  galleryObserver = null;
}

function appendThemeBatch(grid: HTMLElement, take = THEME_BATCH): void {
  const sentinel = grid.querySelector<HTMLElement>(".theme-gallery-sentinel");
  if (!sentinel) {
    disconnectThemeGallery();
    return;
  }
  const next = galleryThemes.slice(galleryRendered, galleryRendered + take);
  if (next.length === 0) {
    sentinel.remove();
    disconnectThemeGallery();
    return;
  }
  sentinel.insertAdjacentHTML("beforebegin", next.map(renderThemeCard).join(""));
  galleryRendered += next.length;
  if (galleryRendered >= galleryThemes.length) {
    sentinel.remove();
    disconnectThemeGallery();
  }
}

function observeThemeGallery(): void {
  disconnectThemeGallery();
  const grid = document.querySelector<HTMLElement>(".theme-card-grid");
  const sentinel = grid?.querySelector<HTMLElement>(".theme-gallery-sentinel") ?? null;
  if (!grid || !sentinel) return;
  if (!("IntersectionObserver" in window)) {
    appendThemeBatch(grid, galleryThemes.length);
    return;
  }
  galleryObserver = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      appendThemeBatch(grid);
    },
    { root: document.getElementById("view"), rootMargin: "600px 0px" },
  );
  galleryObserver.observe(sentinel);
}

/** Rebuilds the grid from a complete list; the first batch stays lazy. */
function resetThemeGallery(themes: ThemeDef[]): void {
  galleryThemes = themes;
  galleryRendered = 0;
  disconnectThemeGallery();
  const grid = document.querySelector<HTMLElement>(".theme-card-grid");
  if (!grid) return;
  if (themes.length === 0) {
    grid.innerHTML = themeEmptyState();
    return;
  }
  galleryRendered = Math.min(themes.length, THEME_BATCH);
  grid.innerHTML =
    themes.slice(0, galleryRendered).map(renderThemeCard).join("") +
    themeSentinelHtml(themes.length - galleryRendered);
  observeThemeGallery();
}

function applyThemeSearch(query: string): void {
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? galleryCategoryThemes.filter((theme) =>
        themeSearchText(theme).toLowerCase().includes(needle),
      )
    : galleryCategoryThemes;
  resetThemeGallery(matches);
}

function wireThemeSearch(): void {
  if (themeSearchWired) return;
  themeSearchWired = true;
  document.addEventListener("input", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.id !== "theme-search") return;
    themeQuery = input.value;
    window.clearTimeout(themeSearchTimer);
    themeSearchTimer = window.setTimeout(() => applyThemeSearch(themeQuery), 120);
  });
}

/** Theme designer modal state */
let designerOpen = false;
let designerSourceId: string | null = null;
let harmonizeSurfaces = true;
let previewSubTab: "library" | "hero" | "settings" = "library";
/** Palette fields at open time; untouched fields keep recovered token tables. */
let designerBaseline = "";
/** Whether the opening draft had a wallpaper, so a clear can be explicit. */
let designerHadScene = false;

function paletteSignature(input: CustomThemeInput): string {
  return JSON.stringify({
    bg: input.bg,
    surface: input.surface,
    accent: input.accent,
    accentHover: input.accentHover,
    accent2: input.accent2,
    glow: input.glow,
    cardGlass: Boolean(input.cardGlass),
    borderStyle: input.borderStyle,
    light: input.light,
    radius: input.radius,
    scene: Boolean(input.scene),
  });
}

let designerDraft: CustomThemeInput = {
  name: "",
  bg: "#141418",
  surface: "#1f1f26",
  accent: "#7c3aed",
  accentHover: "#8b5cf6",
  accent2: undefined,
  glow: "none",
  cardGlass: false,
  borderStyle: "subtle",
  light: false,
  scene: undefined,
  sceneBlur: 0,
  sceneOpacity: 0.5,
  radius: "default",
};

/** Theme importer modal state */
let importerOpen = false;

const HEX_TEST = /^#[0-9a-f]{6}$/i;

/** Renders the full modern Theme Section for Settings → Appearance. */
export function renderThemeSection(): string {
  const allThemes = themes();
  const customList = customThemes();
  const favorites = themeFavorites();
  const favoriteThemes = allThemes.filter((th) => favorites.has(th.id));

  let filtered = allThemes;
  if (currentFilter === "favorites") {
    filtered = favoriteThemes;
  } else if (currentFilter === "dark") {
    filtered = allThemes.filter((th) => th.scheme === "dark");
  } else if (currentFilter === "light") {
    filtered = allThemes.filter((th) => th.scheme === "light");
  } else if (currentFilter === "custom") {
    filtered = allThemes.filter((th) => Boolean(th.custom));
  }

  // Counts describe the tone/source filter, so they stay useful while a colour
  // is selected. The colour then narrows that list.
  const colorCounts = countThemeColors(filtered);
  if (currentColor !== "all") {
    filtered = filtered.filter((theme) => themeColorFamily(theme) === currentColor);
  }

  filtered = sortThemesByFavorites(filtered, favorites);

  const themeNames = allThemes.map((theme) => themeDisplayName(theme)).join(" ");

  const needle = themeQuery.trim().toLowerCase();
  const initialThemes = needle
    ? filtered.filter((theme) => themeSearchText(theme).toLowerCase().includes(needle))
    : filtered;
  galleryCategoryThemes = filtered;
  galleryThemes = initialThemes;
  galleryRendered = Math.min(initialThemes.length, THEME_BATCH);
  window.clearTimeout(themeSearchTimer);

  const cardsHtml =
    initialThemes.length > 0
      ? initialThemes.slice(0, galleryRendered).map(renderThemeCard).join("") +
        themeSentinelHtml(initialThemes.length - galleryRendered)
      : themeEmptyState();

  const colorChips = THEME_COLOR_GROUPS.map((group) => {
    const label = t(THEME_COLOR_LABELS[group.id]);
    const active = currentColor === group.id;
    return `<button type="button" class="theme-color-chip${active ? " active" : ""}" data-act="theme-color" data-color="${group.id}" aria-pressed="${active}" title="${esc(`${label} (${colorCounts[group.id]})`)}">
      <span class="theme-color-dot" style="background: ${esc(group.swatch)};" aria-hidden="true"></span>
      <span>${esc(label)}</span>
      <span class="theme-color-count tabular-nums">${colorCounts[group.id]}</span>
    </button>`;
  }).join("");

  wireThemeSearch();
  wireThemeSelection();
  queueMicrotask(observeThemeGallery);

  return `
    <div class="theme-section" data-search="${esc(`${t("settings.secThemes")} ${t("settings.themeTitle")} ${t("settings.themeDesc")} theme surface appearance palette ${themeNames}`)}">
      <div class="theme-section-header">
        <div class="theme-section-titles">
          <p class="page-sub">${esc(t("settings.themeDesc"))}</p>
        </div>
        <div class="theme-section-actions">
          <button type="button" class="btn ghost small" data-act="theme-import-open" title="${esc(t("settings.themeImport"))}">
            ${icon("download", 13)} <span>${esc(t("settings.themeImport"))}</span>
          </button>
          <button type="button" class="btn ghost small" data-act="theme-export-pack" title="${esc(t("settings.themeExportPack"))}">
            ${icon("package", 13)} <span>${esc(t("settings.themeExportPack"))}</span>
          </button>
          <button type="button" class="btn primary small" data-act="theme-add">
            ${icon("plus", 13)} <span>${esc(t("settings.themeAdd"))}</span>
          </button>
        </div>
      </div>

      <div class="theme-filter-bar">
        <div class="theme-filter-row">
          <div class="seg theme-filter-seg">
            <button type="button" class="${currentFilter === "all" ? "active" : ""}" data-act="theme-filter" data-filter="all">
              ${esc(t("settings.themeFilterAll"))} (${allThemes.length})
            </button>
            <button type="button" class="${currentFilter === "favorites" ? "active" : ""}" data-act="theme-filter" data-filter="favorites">
              ${esc(t("settings.themeFilterFavorites"))} (${favoriteThemes.length})
            </button>
            <button type="button" class="${currentFilter === "dark" ? "active" : ""}" data-act="theme-filter" data-filter="dark">
              ${esc(t("settings.themeFilterDark"))}
            </button>
            <button type="button" class="${currentFilter === "light" ? "active" : ""}" data-act="theme-filter" data-filter="light">
              ${esc(t("settings.themeFilterLight"))}
            </button>
            <button type="button" class="${currentFilter === "custom" ? "active" : ""}" data-act="theme-filter" data-filter="custom">
              ${esc(t("settings.themeFilterCustom"))} (${customList.length})
            </button>
          </div>

          <label class="theme-search-box">
            ${icon("search", 13)}
            <input
              id="theme-search"
              class="theme-search-input"
              type="search"
              value="${esc(themeQuery)}"
              placeholder="${esc(t("settings.themeSearchPlaceholder"))}"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              spellcheck="false"
            />
          </label>
        </div>

        <div class="theme-color-bar" role="group" aria-label="${esc(t("settings.themeColor"))}">
          <span class="theme-color-bar-label">${esc(t("settings.themeColor"))}</span>
          <button type="button" class="theme-color-chip${currentColor === "all" ? " active" : ""}" data-act="theme-color" data-color="all" aria-pressed="${currentColor === "all"}">
            ${esc(t("settings.themeColorAll"))}
          </button>
          ${colorChips}
        </div>
      </div>

      <div class="theme-card-grid theme-grid">
        ${cardsHtml}
      </div>
    </div>
  `;
}

/** Toggles the active card without rebuilding the page or losing its scroll. */
function patchThemeSelection(id: string): void {
  document.querySelectorAll<HTMLElement>(".theme-card").forEach((card) => {
    const active = card.dataset.surface === id;
    card.classList.toggle("active", active);
    card.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

let themeSelectionWired = false;
function wireThemeSelection(): void {
  if (themeSelectionWired) return;
  themeSelectionWired = true;
  window.addEventListener(SURFACE_APPLIED_EVENT, (event) => {
    const id = (event as CustomEvent<string>).detail;
    if (typeof id === "string") patchThemeSelection(id);
  });
}

/** Renders a single rich theme preview card with realistic UI elements. */
function renderThemeCard(theme: ThemeDef): string {
  const isActive = S.surface === theme.id;
  const isFavorite = themeFavorites().has(theme.id);
  const displayName = themeDisplayName(theme);
  const favoriteLabel = isFavorite ? t("settings.themeUnfavorite") : t("settings.themeFavorite");

  const previewBg = theme.customInput?.previewBg ?? theme.bg;
  const surface1 = theme.tokens?.["--surface-1"] ?? theme.surface ?? (theme.scheme === "light" ? "#ffffff" : "#181820");
  const surface2 = theme.tokens?.["--surface-2"] ?? (theme.scheme === "light" ? "#f3f4f6" : "#242530");
  const accent = theme.accent;
  const lineColor = theme.tokens?.["--line"] ?? (theme.scheme === "light" ? "rgba(0,0,0,0.08)" : "rgba(255,255,255,0.08)");
  const dotColor = theme.tokens?.["--line-strong"] ?? lineColor;
  const winbarColor = theme.scheme === "light" ? "rgba(15, 23, 42, 0.06)" : "rgba(0, 0, 0, 0.4)";

  const scene = theme.scene;
  const hasScene = Boolean(scene);
  const isHoliday = Boolean(theme.tags?.includes("holiday"));
  const sceneBlur = theme.sceneBlur ?? 0;
  const opacity = theme.sceneOpacity ?? (theme.scheme === "light" ? 0.38 : 0.52);
  const scrimColor = hasScene
    ? theme.scheme === "light"
      ? `rgba(255, 255, 255, ${opacity})`
      : `rgba(0, 0, 0, ${opacity})`
    : "transparent";

  const cardArtGradient = `linear-gradient(135deg, ${accent}33 0%, ${surface2} 100%)`;

  return `
    <div class="theme-card ${isActive ? "active" : ""}" data-act="set-surface" data-surface="${esc(theme.id)}" data-theme-name="${esc(displayName)}" data-search="${esc(themeSearchText(theme))}" role="button" tabindex="0" aria-pressed="${isActive ? "true" : "false"}" aria-label="${esc(displayName)}">
      <div class="theme-card-preview" style="background: ${esc(previewBg)};">
        ${scene ? `<div class="theme-card-preview-scene" style="background-image: url('${esc(scene)}'); filter: blur(${sceneBlur}px);"></div>` : ""}
        <div class="theme-card-preview-scrim" style="background: ${scrimColor};"></div>
        <div class="theme-card-mockup" style="border-color: ${esc(lineColor)};">
          <div class="theme-mock-winbar" style="background: ${winbarColor};">
            <span class="theme-mock-dot" style="background: ${esc(dotColor)};"></span>
            <span class="theme-mock-dot" style="background: ${esc(dotColor)};"></span>
            <span class="theme-mock-dot" style="background: ${esc(dotColor)};"></span>
          </div>
          <div class="theme-mock-body">
            <div class="theme-mock-sidebar" style="background: ${esc(surface1)}; border-color: ${esc(lineColor)};">
              <span class="theme-mock-nav-item active" style="background: ${esc(accent)};"></span>
              <span class="theme-mock-nav-item" style="background: ${esc(lineColor)};"></span>
              <span class="theme-mock-nav-item" style="background: ${esc(lineColor)};"></span>
            </div>
            <div class="theme-mock-content">
              <div class="theme-mock-search" style="background: ${esc(surface2)}; border-color: ${esc(lineColor)};"></div>
              <div class="theme-mock-cards">
                <div class="theme-mock-card" style="background: ${esc(surface1)}; border-color: ${esc(lineColor)};">
                  <div class="theme-mock-card-art" style="background: ${cardArtGradient};"></div>
                  <div class="theme-mock-play" style="background: ${esc(accent)};"></div>
                </div>
                <div class="theme-mock-card" style="background: ${esc(surface1)}; border-color: ${esc(lineColor)};">
                  <div class="theme-mock-card-art" style="background: ${esc(surface2)};"></div>
                  <div class="theme-mock-play" style="background: ${esc(accent)};"></div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="theme-card-badge-active" title="${esc(t("settings.themeActive"))}">${icon("check", 13)}</div>
      </div>

      <div class="theme-card-info">
        <div class="theme-card-header">
          <span class="theme-card-title" title="${esc(displayName)}">${esc(displayName)}</span>
          <div class="theme-card-tags">
            ${theme.custom ? `<span class="chip micro custom">${icon("sparkles", 9)} ${esc(t("settings.themeCustomBadge"))}</span>` : ""}
            ${!theme.custom && isHoliday ? `<span class="chip micro holiday">${icon("sparkles", 9)} ${esc(t("settings.themeHolidayBadge"))}</span>` : ""}
            ${hasScene ? `<span class="chip micro glass" title="${esc(t("settings.themeScene"))}">${icon("image", 9)}</span>` : ""}
            ${theme.scheme === "light" ? `<span class="chip micro light">${esc(t("settings.themeFilterLight"))}</span>` : ""}
          </div>
        </div>

        <div class="theme-card-footer">
          <div class="theme-swatch-cluster" title="${esc(`${previewBg} · ${surface1} · ${accent}`)}">
            <span class="theme-dot" style="background: ${esc(previewBg)};"></span>
            <span class="theme-dot" style="background: ${esc(surface1)};"></span>
            <span class="theme-dot" style="background: ${esc(accent)};"></span>
          </div>

          <div class="theme-card-actions">
            <button type="button" class="theme-action-btn theme-favorite-btn ${isFavorite ? "active" : ""}" data-act="theme-favorite" data-theme-id="${esc(theme.id)}" title="${esc(favoriteLabel)}" aria-label="${esc(favoriteLabel)}" aria-pressed="${isFavorite}">
              ${icon("star", 12)}
            </button>
            ${theme.custom ? `
              <button type="button" class="theme-action-btn" data-act="theme-edit" data-theme-id="${esc(theme.id)}" title="${esc(t("settings.themeEdit"))}">
                ${icon("edit", 12)}
              </button>
              <button type="button" class="theme-action-btn" data-act="theme-clone" data-theme-id="${esc(theme.id)}" title="${esc(t("settings.themeClone"))}">
                ${icon("copy", 12)}
              </button>
              <button type="button" class="theme-action-btn" data-act="theme-download" data-theme-id="${esc(theme.id)}" title="${esc(t("settings.themeExportFile"))}">
                ${icon("download", 12)}
              </button>
              <button type="button" class="theme-action-btn danger" data-act="theme-delete" data-theme-id="${esc(theme.id)}" title="${esc(t("settings.themeDelete"))}">
                ${icon("trash", 12)}
              </button>
            ` : `
              <button type="button" class="theme-action-btn" data-act="theme-clone" data-theme-id="${esc(theme.id)}" title="${esc(t("settings.themeClone"))}">
                ${icon("copy", 12)}
              </button>
              <button type="button" class="theme-action-btn" data-act="theme-download" data-theme-id="${esc(theme.id)}" title="${esc(t("settings.themeExportFile"))}">
                ${icon("download", 12)}
              </button>
            `}
          </div>
        </div>
      </div>
    </div>
  `;
}

/** Opens the Theme Designer Modal to create or edit a custom theme. */
export function openThemeDesigner(themeId?: string): void {
  designerSourceId = themeId ?? null;
  harmonizeSurfaces = true;
  previewSubTab = "library";

  if (themeId) {
    const custom = getCustomThemeInput(themeId);
    if (custom) {
      designerDraft = {
        id: custom.id,
        sourceId: custom.sourceId,
        name: custom.name,
        bg: custom.bg,
        surface: custom.surface ?? "#181822",
        accent: custom.accent,
        accentHover: custom.accentHover ?? custom.accent,
        accent2: custom.accent2,
        glow: custom.glow ?? "none",
        cardGlass: Boolean(custom.cardGlass),
        borderStyle: custom.borderStyle ?? "subtle",
        light: custom.light,
        scene: custom.scene,
        sceneBg: custom.sceneBg,
        previewBg: custom.previewBg,
        sourceSceneOff: custom.sourceSceneOff,
        sceneBlur: custom.sceneBlur ?? 0,
        sceneOpacity: custom.sceneOpacity ?? 0.5,
        radius: custom.radius ?? "default",
        tokens: custom.tokens ? { ...custom.tokens } : undefined,
        createdAt: custom.createdAt,
      };
    } else {
      const source = builtinThemeInput(themeId);
      designerDraft = {
        ...source,
        name: `${source.name} (${t("settings.themeCustomBadge")})`,
      };
      designerSourceId = null;
    }
  } else {
    const active = themeById(S.surface);
    designerDraft = {
      name: "",
      bg: HEX_TEST.test(active.bg) ? active.bg : "#101014",
      surface: active.surface && HEX_TEST.test(active.surface) ? active.surface : (active.scheme === "light" ? "#ffffff" : "#181820"),
      accent: HEX_TEST.test(active.accent) ? active.accent : "#7c3aed",
      accentHover: active.accent,
      accent2: undefined,
      glow: "none",
      cardGlass: false,
      borderStyle: "subtle",
      light: active.scheme === "light",
      scene: undefined,
      sceneBlur: 0,
      sceneOpacity: 0.5,
      radius: "default",
      tokens: active.tokens ? { ...active.tokens } : undefined,
    };
  }

  designerBaseline = paletteSignature(designerDraft);
  designerHadScene = Boolean(designerDraft.scene);
  designerOpen = true;
  renderDesignerModal();
}

/** Closes the Theme Designer Modal and restores active surface. */
export function closeThemeDesigner(): void {
  designerOpen = false;
  designerSourceId = null;
  themeModalRoot.innerHTML = "";
  applySurface(S.surface, false);
}

/** Renders the Designer Modal DOM into `themeModalRoot`. */
function renderDesignerModal(): void {
  const isEditing = Boolean(designerSourceId);
  const title = isEditing ? t("settings.themeEdit") : t("settings.themeDesignerTitle");

  const presetChips = THEME_PRESETS.map((p) => `
    <button type="button" class="theme-preset-chip" data-act="td-preset" data-preset-id="${esc(p.id)}">
      <div class="theme-preset-dots">
        <span class="theme-preset-dot" style="background: ${esc(p.bg)};"></span>
        <span class="theme-preset-dot" style="background: ${esc(p.surface)};"></span>
        <span class="theme-preset-dot" style="background: ${esc(p.accent)};"></span>
      </div>
      <span>${esc(p.name)}</span>
    </button>
  `).join("");

  const wallpaperChips = PRESET_WALLPAPERS.map((wp) => {
    const isSelected = designerDraft.scene === wp.dataUrl;
    return `
      <div class="theme-wp-card ${isSelected ? "active" : ""}" data-act="td-wp-preset" data-wp-id="${esc(wp.id)}" style="background-image: url('${esc(wp.dataUrl)}');" title="${esc(t(wp.nameKey))}">
        <div class="theme-wp-scrim"></div>
        <span class="theme-wp-card-name">${esc(t(wp.nameKey))}</span>
      </div>
    `;
  }).join("");

  const blurVal = designerDraft.sceneBlur ?? 0;
  const opacityVal = Math.round((designerDraft.sceneOpacity ?? 0.5) * 100);

  const hasAccent2 = Boolean(designerDraft.accent2);
  const secAccentColor = designerDraft.accent2 ?? designerDraft.accentHover ?? designerDraft.accent;
  const gradPreview = `linear-gradient(135deg, ${designerDraft.accent} 0%, ${secAccentColor} 100%)`;
  const sourceSceneUrl = designerDraft.sceneBg?.match(/url\("([^"]+)"\)/)?.[1];

  themeModalRoot.innerHTML = `
    <div class="modal-backdrop theme-designer-backdrop" data-act="td-cancel">
      <div class="modal-box theme-designer-dialog" role="dialog" aria-modal="true" data-act="prevent-modal-close">
        <div class="modal-head">
          <div class="modal-head-main">
            <h3 class="modal-title" style="display:flex;align-items:center;gap:8px;">
              ${icon("sparkles", 18)} <span>${esc(title)}</span>
            </h3>
            <span class="modal-sub">${esc(t("settings.themeDesignerDesc"))}</span>
          </div>
          <button type="button" class="win-btn win-close" data-act="td-cancel" title="${esc(t("settings.themeCancel"))}">
            ${icon("x", 14)}
          </button>
        </div>

        <div class="theme-designer-body">
          <!-- Left Controls Column -->
          <div class="theme-designer-form">
            <!-- Basic info -->
            <div class="theme-form-section">
              <span class="theme-form-section-title">${esc(t("settings.themeTitle"))}</span>
              <input id="td-name" class="text-input" maxlength="32" placeholder="${esc(t("settings.themeNamePlaceholder"))}" value="${esc(designerDraft.name)}" />
              
              <div class="seg" style="align-self:flex-start;margin-top:4px;">
                <button type="button" class="${!designerDraft.light ? "active" : ""}" data-act="td-scheme" data-scheme="dark">
                  ${esc(t("settings.themeFilterDark"))}
                </button>
                <button type="button" class="${designerDraft.light ? "active" : ""}" data-act="td-scheme" data-scheme="light">
                  ${esc(t("settings.themeFilterLight"))}
                </button>
              </div>
            </div>

            <!-- Preset Palettes -->
            <div class="theme-form-section">
              <span class="theme-form-section-title">${esc(t("settings.themePresets"))}</span>
              <div class="theme-preset-chips">
                ${presetChips}
              </div>
            </div>

            <!-- Colors & Gradient -->
            <div class="theme-form-section">
              <div style="display:flex;align-items:center;justify-content:space-between;">
                <span class="theme-form-section-title">${esc(t("settings.themeAccent"))}</span>
                <label style="display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--text-2);cursor:pointer;">
                  <input type="checkbox" id="td-harmonize" ${harmonizeSurfaces ? "checked" : ""} />
                  <span>${esc(t("settings.themeHarmonize"))}</span>
                </label>
              </div>

              <div class="theme-color-rows">
                <div class="theme-color-row">
                  <span class="theme-color-label">${esc(t("settings.themeBg"))}</span>
                  <div class="theme-color-controls">
                    <div class="theme-color-picker-wrap">
                      <input type="color" id="td-bg-picker" value="${esc(designerDraft.bg)}" />
                    </div>
                    <input type="text" id="td-bg-hex" class="theme-color-hex" maxlength="7" value="${esc(designerDraft.bg)}" />
                  </div>
                </div>

                <div class="theme-color-row">
                  <span class="theme-color-label">${esc(t("settings.themeSurface"))}</span>
                  <div class="theme-color-controls">
                    <div class="theme-color-picker-wrap">
                      <input type="color" id="td-surface-picker" value="${esc(designerDraft.surface ?? "#181820")}" />
                    </div>
                    <input type="text" id="td-surface-hex" class="theme-color-hex" maxlength="7" value="${esc(designerDraft.surface ?? "#181820")}" />
                  </div>
                </div>

                <div class="theme-color-row">
                  <span class="theme-color-label">${esc(t("settings.themeAccent"))}</span>
                  <div class="theme-color-controls">
                    <div class="theme-color-picker-wrap">
                      <input type="color" id="td-accent-picker" value="${esc(designerDraft.accent)}" />
                    </div>
                    <input type="text" id="td-accent-hex" class="theme-color-hex" maxlength="7" value="${esc(designerDraft.accent)}" />
                  </div>
                </div>

                <div class="theme-color-row">
                  <div style="display:flex;align-items:center;gap:6px;">
                    <input type="checkbox" id="td-enable-gradient" ${hasAccent2 ? "checked" : ""} />
                    <span class="theme-color-label">${esc(t("settings.themeAccent2"))}</span>
                  </div>
                  <div class="theme-color-controls">
                    <div class="theme-color-picker-wrap" style="${hasAccent2 ? "" : "opacity:0.4;pointer-events:none;"}">
                      <input type="color" id="td-accent2-picker" value="${esc(secAccentColor)}" />
                    </div>
                    <input type="text" id="td-accent2-hex" class="theme-color-hex" maxlength="7" value="${esc(secAccentColor)}" ${hasAccent2 ? "" : "disabled"} style="${hasAccent2 ? "" : "opacity:0.4;"}" />
                  </div>
                </div>

                ${hasAccent2 ? `
                  <div class="theme-gradient-wrap">
                    <div class="theme-gradient-bar-preview" style="background: ${gradPreview};"></div>
                  </div>
                ` : ""}
              </div>
            </div>

            <!-- Accent Glow -->
            <div class="theme-form-section">
              <span class="theme-form-section-title">${esc(t("settings.themeGlow"))}</span>
              <div class="seg" style="align-self:flex-start;">
                <button type="button" class="${(!designerDraft.glow || designerDraft.glow === "none") ? "active" : ""}" data-act="td-glow" data-glow="none">
                  ${esc(t("settings.themeGlowNone"))}
                </button>
                <button type="button" class="${designerDraft.glow === "subtle" ? "active" : ""}" data-act="td-glow" data-glow="subtle">
                  ${esc(t("settings.themeGlowSubtle"))}
                </button>
                <button type="button" class="${designerDraft.glow === "radiant" ? "active" : ""}" data-act="td-glow" data-glow="radiant">
                  ${esc(t("settings.themeGlowRadiant"))}
                </button>
                <button type="button" class="${designerDraft.glow === "neon" ? "active" : ""}" data-act="td-glow" data-glow="neon">
                  ${esc(t("settings.themeGlowNeon"))}
                </button>
              </div>
            </div>

            <!-- Border Contrast & Glassmorphism -->
            <div class="theme-form-section">
              <div style="display:flex;align-items:center;justify-content:space-between;">
                <span class="theme-form-section-title">${esc(t("settings.themeBorderStyle"))}</span>
                <label style="display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--text);cursor:pointer;">
                  <input type="checkbox" id="td-card-glass" ${designerDraft.cardGlass ? "checked" : ""} />
                  <span>${esc(t("settings.themeCardGlass"))}</span>
                </label>
              </div>
              <div class="seg" style="align-self:flex-start;margin-top:4px;">
                <button type="button" class="${(!designerDraft.borderStyle || designerDraft.borderStyle === "subtle") ? "active" : ""}" data-act="td-border-style" data-style="subtle">
                  ${esc(t("settings.themeBorderSubtle"))}
                </button>
                <button type="button" class="${designerDraft.borderStyle === "contrast" ? "active" : ""}" data-act="td-border-style" data-style="contrast">
                  ${esc(t("settings.themeBorderContrast"))}
                </button>
                <button type="button" class="${designerDraft.borderStyle === "accent" ? "active" : ""}" data-act="td-border-style" data-style="accent">
                  ${esc(t("settings.themeBorderAccent"))}
                </button>
              </div>
            </div>

            <!-- Curated Wallpapers & Frosted Glass -->
            <div class="theme-form-section">
              <div style="display:flex;align-items:center;justify-content:space-between;">
                <span class="theme-form-section-title">${esc(t("settings.themeWallpapers"))}</span>
                <button type="button" class="btn ghost small" data-act="td-pick-scene" style="padding:2px 8px;font-size:11px;">
                  ${icon("image", 12)} <span>${esc(t("settings.themeWpCustom"))}</span>
                </button>
                <input type="file" id="td-scene-file" accept="image/*" hidden />
              </div>

              <div class="theme-wp-grid">
                ${wallpaperChips}
              </div>

              ${designerDraft.sceneBg && !designerDraft.scene ? `
                <div class="theme-source-scene">
                  <span class="theme-source-scene-label">
                    ${sourceSceneUrl ? `<img class="theme-scene-thumb-preview" src="${esc(sourceSceneUrl)}" alt="" />` : icon("image", 12)}
                    <span>${esc(t("settings.themeSourceScene"))}</span>
                  </span>
                  <button type="button" class="btn ghost small" data-act="td-clear-source-scene" style="color:var(--err);padding:2px 8px;font-size:11px;">
                    ${icon("trash", 12)} ${esc(t("settings.themeSourceSceneClear"))}
                  </button>
                </div>
              ` : ""}

              ${designerDraft.scene ? `
                <div style="display:flex;align-items:center;justify-content:space-between;margin-top:10px;">
                  <div style="display:flex;align-items:center;gap:8px;">
                    <img class="theme-scene-thumb-preview" src="${esc(designerDraft.scene)}" alt="" />
                    <span class="theme-hint" style="font-size:11px;">${icon("check", 11)} ${esc(t("settings.themeScene"))}</span>
                  </div>
                  <button type="button" class="btn ghost small" data-act="td-clear-scene" style="color:var(--err);padding:2px 8px;font-size:11px;">
                    ${icon("trash", 12)} ${esc(t("settings.themeSceneClear"))}
                  </button>
                </div>

                <div class="theme-range-row" style="margin-top:8px;">
                  <label for="td-blur-range">${esc(t("settings.themeBlur"))}</label>
                  <div class="theme-range-wrap">
                    <input type="range" id="td-blur-range" min="0" max="24" step="1" value="${blurVal}" class="settings-range" />
                    <span id="td-blur-val" class="theme-range-val tabular-nums">${blurVal}px</span>
                  </div>
                </div>

                <div class="theme-range-row">
                  <label for="td-opacity-range">${esc(t("settings.themeOpacity"))}</label>
                  <div class="theme-range-wrap">
                    <input type="range" id="td-opacity-range" min="10" max="90" step="5" value="${opacityVal}" class="settings-range" />
                    <span id="td-opacity-val" class="theme-range-val tabular-nums">${opacityVal}%</span>
                  </div>
                </div>
              ` : ""}
            </div>

            <!-- Corner Radius -->
            <div class="theme-form-section">
              <span class="theme-form-section-title">${esc(t("settings.themeRadius"))}</span>
              <div class="seg" style="align-self:flex-start;">
                <button type="button" class="${designerDraft.radius === "sharp" ? "active" : ""}" data-act="td-radius" data-radius="sharp">
                  ${esc(t("settings.themeRadiusSharp"))} (0px)
                </button>
                <button type="button" class="${!designerDraft.radius || designerDraft.radius === "default" ? "active" : ""}" data-act="td-radius" data-radius="default">
                  ${esc(t("settings.themeRadiusDefault"))} (6px)
                </button>
                <button type="button" class="${designerDraft.radius === "round" ? "active" : ""}" data-act="td-radius" data-radius="round">
                  ${esc(t("settings.themeRadiusRound"))} (12px)
                </button>
              </div>
            </div>
          </div>

          <!-- Right Live Interactive Preview Column -->
          <div class="theme-designer-preview-col">
            <div class="theme-preview-head">
              <span class="theme-preview-head-title">
                <span class="theme-pulse-dot"></span>
                <span>${esc(t("settings.themePreview"))}</span>
              </span>
              <button type="button" class="btn ghost small" data-act="td-live-test" style="font-size:11.5px;height:24px;padding:0 8px;">
                ${icon("eye", 12)} ${esc(t("settings.themeLiveTest"))}
              </button>
            </div>

            <div class="theme-preview-tabs" role="tablist">
              <button type="button" class="theme-preview-tab ${previewSubTab === "library" ? "active" : ""}" data-act="td-tab" data-tab="library" role="tab" aria-selected="${previewSubTab === "library"}">
                ${esc(t("settings.themePreviewTabLibrary"))}
              </button>
              <button type="button" class="theme-preview-tab ${previewSubTab === "hero" ? "active" : ""}" data-act="td-tab" data-tab="hero" role="tab" aria-selected="${previewSubTab === "hero"}">
                ${esc(t("settings.themePreviewTabGame"))}
              </button>
              <button type="button" class="theme-preview-tab ${previewSubTab === "settings" ? "active" : ""}" data-act="td-tab" data-tab="settings" role="tab" aria-selected="${previewSubTab === "settings"}">
                ${esc(t("settings.themePreviewTabSettings"))}
              </button>
            </div>

            <div id="theme-designer-preview-window" class="theme-preview-window">
              <!-- Dynamically populated by updateDesignerLivePreview -->
            </div>
          </div>
        </div>

        <div class="modal-foot" style="display:flex;align-items:center;justify-content:space-between;padding:12px 20px;">
          <button type="button" class="btn ghost small" data-act="td-download-file">
            ${icon("download", 13)} <span>${esc(t("settings.themeExportFile"))}</span>
          </button>

          <div style="display:flex;align-items:center;gap:8px;">
            <button type="button" class="btn ghost small" data-act="td-cancel">
              ${esc(t("settings.themeCancel"))}
            </button>
            <button type="button" class="btn primary small" data-act="td-save">
              ${icon("check", 13)} ${esc(t("settings.themeSave"))}
            </button>
          </div>
        </div>
      </div>
    </div>
  `;

  attachDesignerEventListeners();
  updateDesignerLivePreview();
}

/** Updates the live interactive preview frame in the designer dialog. */
function updateDesignerLivePreview(): void {
  const container = document.getElementById("theme-designer-preview-window");
  if (!container) return;

  const bg = designerDraft.bg;
  const surface = designerDraft.surface ?? (designerDraft.light ? "#ffffff" : "#181820");
  const accent = designerDraft.accent;
  const accent2 = designerDraft.accent2 ?? designerDraft.accentHover ?? accent;
  const tokens = customTokens(designerDraft);
  const textColor = tokens["--text"] ?? (designerDraft.light ? "#111318" : "#ffffff");
  const text2 = tokens["--text-2"] ?? textColor;
  const lineColor = tokens["--line"] ?? "rgba(255,255,255,0.08)";
  const accentTint = tokens["--accent-tint"] ?? `${accent}22`;
  const scene = sanitizeSceneUrl(designerDraft.scene);
  const sourceScene = designerDraft.scene && !scene
    ? undefined
    : designerDraft.sceneBg?.match(/url\("([^"]+)"\)/)?.[1];
  const hasScene = Boolean(scene);
  const blur = designerDraft.sceneBlur ?? 0;
  const opacity = designerDraft.sceneOpacity ?? (designerDraft.light ? 0.38 : 0.52);
  const scrimColor = designerDraft.light ? `rgba(255, 255, 255, ${opacity})` : `rgba(0, 0, 0, ${opacity})`;
  const onAccentColor = tokens["--on-accent"] ?? (designerDraft.light ? "#ffffff" : "#000000");

  const buttonBg = designerDraft.accent2 ? `linear-gradient(135deg, ${accent} 0%, ${accent2} 100%)` : accent;

  let glowShadow = "none";
  if (designerDraft.glow === "neon") {
    glowShadow = `0 0 16px ${accent}, 0 0 32px ${accent}66`;
  } else if (designerDraft.glow === "radiant") {
    glowShadow = `0 0 12px ${accent}88`;
  } else if (designerDraft.glow === "subtle") {
    glowShadow = `0 0 6px ${accent}55`;
  }

  container.style.backgroundColor = bg;
  container.style.setProperty("--preview-text", textColor);
  container.style.setProperty("--preview-text-2", text2);
  container.style.setProperty("--preview-line", lineColor);
  container.style.setProperty("--preview-accent", accent);
  container.style.setProperty("--preview-accent-tint", accentTint);
  container.style.setProperty("--preview-on-accent", onAccentColor);
  if (scene) {
    container.style.backgroundImage = `url("${scene}")`;
  } else if (sourceScene) {
    container.style.backgroundImage = `url("${sourceScene}")`;
  } else {
    container.style.backgroundImage = "none";
  }

  const scrimStyle = `background: ${scrimColor}; ${blur > 0 ? `backdrop-filter: blur(${blur}px); -webkit-backdrop-filter: blur(${blur}px);` : ""}`;
  const sidebarStyle = `background: ${surface}; color: ${textColor}; ${designerDraft.cardGlass ? "backdrop-filter: blur(12px);" : ""}`;
  const cardStyle = `background: ${surface}; color: ${textColor}; ${designerDraft.cardGlass ? "backdrop-filter: blur(12px);" : ""}`;
  const playBtnStyle = `background: ${buttonBg}; color: ${onAccentColor}; box-shadow: ${glowShadow};`;

  let mainContentHtml = "";

  if (previewSubTab === "hero") {
    mainContentHtml = `
      <div class="theme-preview-hero" style="background-image: linear-gradient(135deg, ${accent}66 0%, ${surface} 100%);">
        <div class="theme-preview-hero-scrim"></div>
        <div class="theme-preview-hero-content">
          <div>
            <div class="theme-preview-hero-title">Cyberpunk 2077</div>
            <div class="theme-preview-hero-meta">
              <span>${icon("clock", 10)} 142h</span>
              <span>${icon("trophy", 10)} 34/44</span>
            </div>
          </div>
          <button type="button" class="theme-preview-hero-btn" style="${playBtnStyle}">
            ${icon("play", 11)} <span>${esc(t("common.play"))}</span>
          </button>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px;">
        <div class="theme-preview-card" style="${cardStyle};padding:8px;">
          <span class="theme-preview-mini-title" style="color:${textColor};">${esc(t("drawer.dlcs"))}</span>
          <span class="theme-preview-mini-sub" style="color:${text2};">${esc(t("common.installed"))}</span>
        </div>
        <div class="theme-preview-card" style="${cardStyle};padding:8px;">
          <span class="theme-preview-mini-title" style="color:${textColor};">${esc(t("drawer.cloudTitle"))}</span>
          <span class="theme-preview-mini-sub" style="color:${text2};">v1.2.0</span>
        </div>
      </div>
    `;
  } else if (previewSubTab === "settings") {
    mainContentHtml = `
      <div class="theme-preview-settings-group" style="${cardStyle}">
        <div class="theme-preview-setting-item">
          <span class="theme-preview-skel" style="width:42%;background:${text2};opacity:0.3;"></span>
          <div class="theme-preview-mock-toggle" style="background:${accent};"></div>
        </div>
        <div class="theme-preview-setting-item">
          <span class="theme-preview-skel" style="width:33%;background:${text2};opacity:0.3;"></span>
          <div class="theme-preview-mock-toggle" style="background:${accent};"></div>
        </div>
        <div class="theme-preview-setting-item">
          <span class="theme-preview-skel" style="width:48%;background:${text2};opacity:0.3;"></span>
          <div class="theme-preview-mock-toggle" style="background:${accent};"></div>
        </div>
      </div>
      <div class="theme-preview-settings-group" style="${cardStyle};margin-top:6px;">
        <div class="theme-preview-setting-item">
          <span class="theme-preview-skel" style="width:28%;background:${text2};opacity:0.3;"></span>
          <span style="font-size:9px;font-weight:700;color:${accent};">80%</span>
        </div>
      </div>
    `;
  } else {
    mainContentHtml = `
      <div class="theme-preview-search" style="background: ${surface}; border-color: ${lineColor}; color: ${text2};">
        ${esc(t("lib.searchPlaceholder"))}
      </div>

      <div class="theme-preview-cards">
        <div class="theme-preview-card" style="${cardStyle}">
          <div class="theme-preview-card-art" style="background: linear-gradient(135deg, ${accent}44, ${surface} 100%);"></div>
          <div class="theme-preview-card-meta">
            <span class="theme-preview-card-name">Cyberpunk</span>
            <span class="theme-preview-play-btn" style="${playBtnStyle}">${esc(t("common.play"))}</span>
          </div>
        </div>

        <div class="theme-preview-card" style="${cardStyle}">
          <div class="theme-preview-card-art" style="background: linear-gradient(135deg, ${accent}22, ${surface} 100%);"></div>
          <div class="theme-preview-card-meta">
            <span class="theme-preview-card-name">Witcher 3</span>
            <span class="theme-preview-play-btn" style="${playBtnStyle}">${esc(t("common.play"))}</span>
          </div>
        </div>
      </div>
    `;
  }

  container.innerHTML = `
    <div class="theme-preview-scrim" style="${scrimStyle}"></div>
    <div class="theme-preview-shell">
      <div class="theme-preview-winbar" style="background:${designerDraft.light ? "rgba(255,255,255,0.55)" : "rgba(0,0,0,0.35)"};border-color:${lineColor};">
        <span class="theme-preview-win-title" style="color:${text2};">Efxlve Launcher</span>
        <div class="theme-preview-win-dots">
          <span class="theme-preview-win-dot" style="background:${lineColor};"></span>
          <span class="theme-preview-win-dot" style="background:${lineColor};"></span>
          <span class="theme-preview-win-dot" style="background:${lineColor};"></span>
        </div>
      </div>

      <div class="theme-preview-body">
        <div class="theme-preview-sidebar" style="${sidebarStyle};border-color:${lineColor};">
          <div class="theme-preview-nav-item active" style="background: ${accent}26; color: ${accent}; border-left: 2px solid ${accent};">
            ${esc(t("nav.library"))}
          </div>
          <div class="theme-preview-nav-item" style="color:${text2};">${esc(t("nav.store"))}</div>
          <div class="theme-preview-nav-item" style="color:${text2};">${esc(t("nav.downloads"))}</div>
          <div class="theme-preview-nav-item" style="color:${text2};">${esc(t("nav.settings"))}</div>
        </div>

        <div class="theme-preview-main">
          ${mainContentHtml}
        </div>
      </div>
    </div>
  `;
}

/** Attaches input listeners for the theme designer modal. */
function attachDesignerEventListeners(): void {
  const nameInput = document.getElementById("td-name") as HTMLInputElement | null;
  nameInput?.addEventListener("input", (e) => {
    designerDraft.name = (e.target as HTMLInputElement).value;
  });

  const harmonizeCb = document.getElementById("td-harmonize") as HTMLInputElement | null;
  harmonizeCb?.addEventListener("change", (e) => {
    harmonizeSurfaces = (e.target as HTMLInputElement).checked;
  });

  // Background color
  const bgPicker = document.getElementById("td-bg-picker") as HTMLInputElement | null;
  const bgHex = document.getElementById("td-bg-hex") as HTMLInputElement | null;
  bgPicker?.addEventListener("input", (e) => {
    const val = (e.target as HTMLInputElement).value;
    designerDraft.bg = val;
    if (bgHex) bgHex.value = val;
    if (harmonizeSurfaces) autoHarmonizeSurface();
    updateDesignerLivePreview();
  });
  bgHex?.addEventListener("change", (e) => {
    const val = (e.target as HTMLInputElement).value;
    if (HEX_TEST.test(val)) {
      designerDraft.bg = val;
      if (bgPicker) bgPicker.value = val;
      if (harmonizeSurfaces) autoHarmonizeSurface();
      updateDesignerLivePreview();
    }
  });

  // Surface color
  const surfacePicker = document.getElementById("td-surface-picker") as HTMLInputElement | null;
  const surfaceHex = document.getElementById("td-surface-hex") as HTMLInputElement | null;
  surfacePicker?.addEventListener("input", (e) => {
    const val = (e.target as HTMLInputElement).value;
    designerDraft.surface = val;
    if (surfaceHex) surfaceHex.value = val;
    updateDesignerLivePreview();
  });
  surfaceHex?.addEventListener("change", (e) => {
    const val = (e.target as HTMLInputElement).value;
    if (HEX_TEST.test(val)) {
      designerDraft.surface = val;
      if (surfacePicker) surfacePicker.value = val;
      updateDesignerLivePreview();
    }
  });

  // Accent color
  const accentPicker = document.getElementById("td-accent-picker") as HTMLInputElement | null;
  const accentHex = document.getElementById("td-accent-hex") as HTMLInputElement | null;
  accentPicker?.addEventListener("input", (e) => {
    const val = (e.target as HTMLInputElement).value;
    designerDraft.accent = val;
    designerDraft.accentHover = val;
    if (accentHex) accentHex.value = val;
    updateDesignerLivePreview();
  });
  accentHex?.addEventListener("change", (e) => {
    const val = (e.target as HTMLInputElement).value;
    if (HEX_TEST.test(val)) {
      designerDraft.accent = val;
      designerDraft.accentHover = val;
      if (accentPicker) accentPicker.value = val;
      updateDesignerLivePreview();
    }
  });

  // Secondary Accent color & toggle
  const enableGradCb = document.getElementById("td-enable-gradient") as HTMLInputElement | null;
  enableGradCb?.addEventListener("change", (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    if (checked) {
      designerDraft.accent2 = designerDraft.accentHover ?? designerDraft.accent;
    } else {
      designerDraft.accent2 = undefined;
    }
    renderDesignerModal();
  });

  const accent2Picker = document.getElementById("td-accent2-picker") as HTMLInputElement | null;
  const accent2Hex = document.getElementById("td-accent2-hex") as HTMLInputElement | null;
  accent2Picker?.addEventListener("input", (e) => {
    const val = (e.target as HTMLInputElement).value;
    designerDraft.accent2 = val;
    if (accent2Hex) accent2Hex.value = val;
    updateDesignerLivePreview();
  });
  accent2Hex?.addEventListener("change", (e) => {
    const val = (e.target as HTMLInputElement).value;
    if (HEX_TEST.test(val)) {
      designerDraft.accent2 = val;
      if (accent2Picker) accent2Picker.value = val;
      updateDesignerLivePreview();
    }
  });

  // Card Glass toggle
  const cardGlassCb = document.getElementById("td-card-glass") as HTMLInputElement | null;
  cardGlassCb?.addEventListener("change", (e) => {
    designerDraft.cardGlass = (e.target as HTMLInputElement).checked;
    updateDesignerLivePreview();
  });

  // Sliders
  const blurRange = document.getElementById("td-blur-range") as HTMLInputElement | null;
  blurRange?.addEventListener("input", (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    designerDraft.sceneBlur = val;
    const label = document.getElementById("td-blur-val");
    if (label) label.textContent = `${val}px`;
    updateDesignerLivePreview();
  });

  const opacityRange = document.getElementById("td-opacity-range") as HTMLInputElement | null;
  opacityRange?.addEventListener("input", (e) => {
    const val = Number((e.target as HTMLInputElement).value);
    designerDraft.sceneOpacity = val / 100;
    const label = document.getElementById("td-opacity-val");
    if (label) label.textContent = `${val}%`;
    updateDesignerLivePreview();
  });

  // Scene file picker
  const sceneFile = document.getElementById("td-scene-file") as HTMLInputElement | null;
  sceneFile?.addEventListener("change", (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (file) void applyThemeSceneFile(file);
  });
}

function autoHarmonizeSurface(): void {
  const bg = designerDraft.bg;
  if (!HEX_TEST.test(bg)) return;
  const num = Number.parseInt(bg.slice(1), 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;

  let sR: number;
  let sG: number;
  let sB: number;

  if (designerDraft.light) {
    sR = Math.max(0, Math.min(255, Math.round(r * 0.94)));
    sG = Math.max(0, Math.min(255, Math.round(g * 0.94)));
    sB = Math.max(0, Math.min(255, Math.round(b * 0.94)));
  } else {
    sR = Math.max(0, Math.min(255, Math.round(r + (255 - r) * 0.1)));
    sG = Math.max(0, Math.min(255, Math.round(g + (255 - g) * 0.1)));
    sB = Math.max(0, Math.min(255, Math.round(b + (255 - b) * 0.12)));
  }

  const hex = `#${[sR, sG, sB].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
  designerDraft.surface = hex;

  const surfacePicker = document.getElementById("td-surface-picker") as HTMLInputElement | null;
  const surfaceHex = document.getElementById("td-surface-hex") as HTMLInputElement | null;
  if (surfacePicker) surfacePicker.value = hex;
  if (surfaceHex) surfaceHex.value = hex;
}

/** Downscales a picked photo to a JPEG data URL small enough for storage. */
function downscaleImage(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const max = 1600;
      const scale = Math.min(1, max / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext("2d");
      if (!context) {
        URL.revokeObjectURL(url);
        resolve(null);
        return;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      let data = canvas.toDataURL("image/jpeg", 0.78);
      if (data.length > 900_000) data = canvas.toDataURL("image/jpeg", 0.6);
      resolve(data.length < 1_200_000 ? data : null);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    image.src = url;
  });
}

async function applyThemeSceneFile(file: File): Promise<void> {
  const data = await downscaleImage(file);
  if (!data) {
    toast(t("settings.themeSceneTooBig"), "err");
    return;
  }
  designerDraft.scene = data;
  designerDraft.sourceSceneOff = false;
  renderDesignerModal();
}

/** Saves theme from designer and applies it. */
function saveThemeFromDesigner(): void {
  const name = designerDraft.name.trim() || t("settings.themeNamePlaceholder");
  // A cloned theme's exact token table survives a rename. Touching the palette
  // intentionally regenerates it from the new colours, but the source id stays
  // so the clone keeps the built-in's structural CSS.
  const keepTokens = Boolean(designerDraft.tokens) && paletteSignature(designerDraft) === designerBaseline;
  const id = saveCustomTheme({
    id: designerSourceId ?? undefined,
    sourceId: designerDraft.sourceId,
    name,
    bg: designerDraft.bg,
    surface: designerDraft.surface,
    accent: designerDraft.accent,
    accentHover: designerDraft.accentHover ?? designerDraft.accent,
    accent2: designerDraft.accent2,
    glow: designerDraft.glow,
    cardGlass: designerDraft.cardGlass,
    borderStyle: designerDraft.borderStyle,
    light: designerDraft.light,
    scene: designerDraft.scene,
    sceneBg: designerDraft.sceneBg,
    previewBg: keepTokens ? designerDraft.previewBg : undefined,
    sourceSceneOff: designerDraft.sourceSceneOff,
    sceneBlur: designerDraft.sceneBlur,
    sceneOpacity: designerDraft.sceneOpacity,
    radius: designerDraft.radius,
    removeScene: designerHadScene && !designerDraft.scene,
    tokens: keepTokens ? designerDraft.tokens : undefined,
    createdAt: designerDraft.createdAt,
  });

  if (!id) {
    toast(t("settings.themeSceneTooBig"), "err");
    return;
  }

  closeThemeDesigner();
  S.surface = applySurface(id);
  render();
  toast(t("settings.themeSaved", { name }), "ok");
}

/** Downloads theme definition as a standalone .efxtheme file. */
function downloadThemeFile(themeId: string, name: string): void {
  const jsonStr = exportThemeJson(themeId);
  const blob = new Blob([jsonStr], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const safeName = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || "custom-theme";
  a.download = `${safeName}.efxtheme`;
  a.click();
  URL.revokeObjectURL(url);
  toast(t("settings.themeExportSuccess", { name }), "ok");
}

/** Downloads every custom theme as a versioned `.efxpack` with shared scenes. */
function downloadThemePack(): void {
  const pack = exportThemePack();
  if (!pack) {
    toast(t("settings.themePackEmpty"), "err");
    return;
  }
  const blob = new Blob([pack.json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "efxlve-themes.efxpack";
  a.click();
  URL.revokeObjectURL(url);
  toast(t("settings.themePackExported", { count: String(pack.count) }), "ok");
}

/* ==========================================================================
   Theme Importer Modal
   ========================================================================== */

export function openThemeImporter(): void {
  importerOpen = true;
  themeModalRoot.innerHTML = `
    <div class="modal-backdrop theme-import-backdrop" data-act="theme-import-close">
      <div class="modal-box theme-import-dialog" role="dialog" aria-modal="true" data-act="prevent-modal-close">
        <div class="modal-head">
          <div class="modal-head-main">
            <h3 class="modal-title">${esc(t("settings.themeImportTitle"))}</h3>
            <span class="modal-sub">${esc(t("settings.themeImportDesc"))}</span>
          </div>
          <button type="button" class="win-btn win-close" data-act="theme-import-close" title="${esc(t("settings.themeCancel"))}">
            ${icon("x", 14)}
          </button>
        </div>

        <div class="modal-body" style="display:flex;flex-direction:column;gap:12px;padding:16px 20px;">
          <!-- Dropzone -->
          <label for="theme-import-file" class="theme-file-dropzone">
            <span style="font-size:24px;opacity:0.8;">${icon("upload", 28)}</span>
            <span style="font-size:12px;font-weight:600;color:var(--text);">${esc(t("settings.themeImportDrop"))}</span>
            <span style="font-size:11px;color:var(--text-3);">.efxtheme · .json · .efxpack</span>
            <input type="file" id="theme-import-file" accept=".efxtheme,.efxpack,.json,application/json" hidden />
          </label>

          <textarea id="theme-import-text" class="theme-import-textarea" placeholder='{\n  "name": "My Cyberpunk",\n  "bg": "#07080a",\n  "accent": "#fcee0a"\n}'></textarea>
        </div>

        <div class="modal-foot" style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 20px;">
          <button type="button" class="btn ghost small" data-act="theme-import-close">
            ${esc(t("settings.themeCancel"))}
          </button>
          <button type="button" class="btn primary small" data-act="theme-import-submit">
            ${icon("download", 13)} ${esc(t("settings.themeImportBtn"))}
          </button>
        </div>
      </div>
    </div>
  `;

  const fileInput = document.getElementById("theme-import-file") as HTMLInputElement | null;
  fileInput?.addEventListener("change", (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = () => {
        const text = String(reader.result || "");
        const textarea = document.getElementById("theme-import-text") as HTMLTextAreaElement | null;
        if (textarea) textarea.value = text;
      };
      reader.readAsText(file);
    }
  });
}

export function closeThemeImporter(): void {
  importerOpen = false;
  themeModalRoot.innerHTML = "";
}

function submitThemeImport(): void {
  const textarea = document.getElementById("theme-import-text") as HTMLTextAreaElement | null;
  const jsonStr = textarea?.value.trim() ?? "";
  if (!jsonStr) return;

  const pack = importThemePack(jsonStr);
  if (pack) {
    closeThemeImporter();
    render();
    if (pack.imported === 0) {
      toast(t("settings.themePackInvalid"), "err");
    } else if (pack.failed > 0) {
      toast(
        t("settings.themePackPartial", {
          imported: String(pack.imported),
          failed: String(pack.failed),
        }),
        "err",
      );
    } else {
      toast(t("settings.themePackImported", { count: String(pack.imported) }), "ok");
    }
    return;
  }

  const result = importThemeJson(jsonStr);
  if (!result) {
    toast(t("settings.themeImportInvalid"), "err");
    return;
  }

  closeThemeImporter();
  S.surface = applySurface(result.id);
  render();
  toast(t("settings.themeImportSuccess"), "ok");
}

/* ==========================================================================
   Click & Action Handler
   ========================================================================== */

/**
 * Handles all theme-related actions from the global click router.
 * Returns true if the action was handled here.
 */
export function handleThemeSettingsAction(act: string | undefined, el: HTMLElement): boolean {
  if (!act) return false;

  switch (act) {
    case "theme-filter": {
      const filter = el.dataset.filter as ThemeFilter;
      if (filter && ["all", "favorites", "dark", "light", "custom"].includes(filter)) {
        currentFilter = filter;
        render();
      }
      return true;
    }

    case "theme-color": {
      const color = el.dataset.color;
      if (color === "all" || (color && THEME_COLOR_IDS.has(color))) {
        currentColor = color as ThemeColorFilter;
        render();
      }
      return true;
    }

    case "theme-favorite": {
      const id = el.dataset.themeId;
      if (id) toggleThemeFavorite(id);
      return true;
    }

    case "theme-add": {
      openThemeDesigner();
      return true;
    }

    case "theme-edit": {
      const id = el.dataset.themeId;
      if (id) openThemeDesigner(id);
      return true;
    }

    case "theme-clone": {
      const id = el.dataset.themeId;
      if (id) {
        const newId = duplicateTheme(id);
        if (newId) {
          S.surface = applySurface(newId);
          render();
          const copy = themeById(newId);
          toast(t("settings.themeSaved", { name: copy.name ?? t("settings.themeCustomBadge") }), "ok");
        }
      }
      return true;
    }

    case "theme-export": {
      const id = el.dataset.themeId;
      if (id) {
        const json = exportThemeJson(id);
        void navigator.clipboard.writeText(json).then(() => {
          toast(t("settings.themeExportCopied"), "ok");
        }).catch(() => {
          toast(t("settings.themeExportCopied"), "ok");
        });
      }
      return true;
    }

    case "theme-download": {
      const id = el.dataset.themeId;
      if (id) {
        const def = themeById(id);
        downloadThemeFile(id, def.name ?? def.id);
      }
      return true;
    }

    case "theme-delete": {
      const id = el.dataset.themeId;
      if (id) {
        deleteCustomTheme(id);
        if (S.surface === id) {
          S.surface = applySurface("black");
        }
        render();
        toast(t("settings.themeDeleted"), "ok");
      }
      return true;
    }

    case "theme-export-pack": {
      downloadThemePack();
      return true;
    }

    case "theme-import-open": {
      openThemeImporter();
      return true;
    }

    case "theme-import-close": {
      closeThemeImporter();
      return true;
    }

    case "theme-import-submit": {
      submitThemeImport();
      return true;
    }

    case "td-cancel": {
      closeThemeDesigner();
      return true;
    }

    case "td-save": {
      saveThemeFromDesigner();
      return true;
    }

    case "td-download-file": {
      const name = designerDraft.name.trim() || "custom-theme";
      const keepTokens = Boolean(designerDraft.tokens) && paletteSignature(designerDraft) === designerBaseline;
      const jsonStr = JSON.stringify({
        efxlve_theme: 3,
        name,
        author: "User",
        sourceId: designerDraft.sourceId,
        bg: designerDraft.bg,
        surface: designerDraft.surface,
        accent: designerDraft.accent,
        accentHover: designerDraft.accentHover,
        accent2: designerDraft.accent2,
        glow: designerDraft.glow ?? "none",
        cardGlass: Boolean(designerDraft.cardGlass),
        borderStyle: designerDraft.borderStyle ?? "subtle",
        light: designerDraft.light,
        scene: designerDraft.scene,
        sceneBg: designerDraft.sceneBg,
        previewBg: keepTokens ? designerDraft.previewBg : undefined,
        sourceSceneOff: Boolean(designerDraft.sourceSceneOff),
        sceneBlur: designerDraft.sceneBlur,
        sceneOpacity: designerDraft.sceneOpacity,
        radius: designerDraft.radius,
        tokens: keepTokens ? designerDraft.tokens : undefined,
        exportedAt: Date.now(),
      }, null, 2);

      const blob = new Blob([jsonStr], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const safeName = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || "custom-theme";
      a.download = `${safeName}.efxtheme`;
      a.click();
      URL.revokeObjectURL(url);
      toast(t("settings.themeExportSuccess", { name }), "ok");
      return true;
    }

    case "td-scheme": {
      const scheme = el.dataset.scheme === "light";
      designerDraft.light = scheme;
      if (harmonizeSurfaces) autoHarmonizeSurface();
      renderDesignerModal();
      return true;
    }

    case "td-radius": {
      const radius = el.dataset.radius as "sharp" | "default" | "round";
      designerDraft.radius = radius;
      renderDesignerModal();
      return true;
    }

    case "td-glow": {
      const glow = el.dataset.glow as "none" | "subtle" | "radiant" | "neon";
      designerDraft.glow = glow;
      renderDesignerModal();
      return true;
    }

    case "td-border-style": {
      const style = el.dataset.style as "subtle" | "contrast" | "accent";
      designerDraft.borderStyle = style;
      renderDesignerModal();
      return true;
    }

    case "td-wp-preset": {
      const wpId = el.dataset.wpId;
      const wp = PRESET_WALLPAPERS.find((w) => w.id === wpId);
      if (wp) {
        designerDraft.scene = wp.dataUrl;
        designerDraft.sourceSceneOff = false;
        renderDesignerModal();
      }
      return true;
    }

    case "td-tab": {
      const tab = el.dataset.tab as "library" | "hero" | "settings";
      if (tab) {
        previewSubTab = tab;
        document.querySelectorAll<HTMLElement>(".theme-preview-tab").forEach((button) => {
          const active = button.dataset.tab === tab;
          button.classList.toggle("active", active);
          button.setAttribute("aria-selected", String(active));
        });
        updateDesignerLivePreview();
      }
      return true;
    }

    case "td-preset": {
      const presetId = el.dataset.presetId;
      const preset = THEME_PRESETS.find((p) => p.id === presetId);
      if (preset) {
        designerDraft.bg = preset.bg;
        designerDraft.surface = preset.surface;
        designerDraft.accent = preset.accent;
        designerDraft.accentHover = preset.accent;
        designerDraft.light = preset.light;
        renderDesignerModal();
      }
      return true;
    }

    case "td-pick-scene": {
      (document.getElementById("td-scene-file") as HTMLInputElement | null)?.click();
      return true;
    }

    case "td-clear-scene": {
      designerDraft.scene = undefined;
      renderDesignerModal();
      return true;
    }

    case "td-clear-source-scene": {
      designerDraft.sceneBg = undefined;
      designerDraft.sourceSceneOff = true;
      renderDesignerModal();
      return true;
    }

    case "td-live-test": {
      previewCustomTheme(designerDraft);
      toast(t("settings.themeLiveTest"), "ok");
      return true;
    }

    default:
      return false;
  }
}
