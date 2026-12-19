/**
 * Library storefront filter and the saved copy of a game owned on more than one store.
 *
 * The menu only offers stores that have at least one visible game in the
 * library; `enabledStores` remembers which of them are checked. The preferred
 * copy is remembered per title so cover playtime and trophies keep coming from
 * the store the player chose.
 */

import { SOURCE_FILTER_KEY, PREFERRED_VERSION_KEY } from "../../core/constants";
import { icon } from "../../core/icons";
import { storeLogo } from "../store/store-logos";
import { canonicalGameTitle, summaryOf, totalLibraryGamesCount } from "../../core/selectors";
import { S } from "../../core/state";
import type { GameSource } from "../../core/types";
import { esc } from "../../core/utils";
import type { EpicSummary } from "../../epic";
import { t } from "../../i18n";

const STORE_ORDER: readonly GameSource[] = ["epic", "gog", "amazon", "itch", "steam", "xbox", "battlenet", "ubisoft", "ea", "riot", "rockstar", "custom"];

/** Stable signature fragment for the visible-library cache. */
export function enabledStoreKey(): string {
  return STORE_ORDER.filter((id) => S.enabledStores.has(id)).join(",");
}

/** Row counts for the store menu: one per source plus the deduped total. */
export type StoreFilterCounts = Record<GameSource, number> & { all: number };

/**
 * Titles the player owns on a primary store. An EA App copy with the same
 * canonical title is the installed backend for that purchase, not a second
 * library entry, even when the EA App filter is the only one enabled.
 */
export function primaryPurchaseTitles(): Set<string> {
  const titles = new Set<string>();
  const add = (title: string): void => {
    const canon = canonicalGameTitle(title);
    if (canon) titles.add(canon);
  };
  for (const s of S.epicSummaries) add(s.title);
  for (const g of S.gogSummaries) add(g.title);
  for (const g of S.amazonSummaries) add(g.title);
  for (const g of S.itchSummaries) add(g.title);
  for (const g of S.steamSummaries) add(g.title);
  return titles;
}

function visibleKeysCount(keys: Iterable<string>): number {
  let count = 0;
  for (const key of keys) if (!S.hiddenGames.has(key)) count++;
  return count;
}

/**
 * Visible library rows per store, matching the cards on screen. A store with
 * no visible games gets a zero count and no menu row, even when its account is
 * linked or its client is installed; that filter could only show an empty
 * library.
 */
export function storeFilterCounts(): StoreFilterCounts {
  let primary: Set<string> | null = null;
  const companionCount = (source: GameSource): number => {
    // Separate-copies mode is the explicit "show every store copy" view; the
    // combined view treats the installed EA App / Rockstar launcher copy as
    // the backend for a purchase on a primary store.
    const hideDelegated = (source === "ea" || source === "rockstar") && !S.separateCopies;
    if (hideDelegated && !primary) primary = primaryPurchaseTitles();
    let count = 0;
    for (const g of S.companionSummaries) {
      if (g.source !== source || S.hiddenGames.has(g.key)) continue;
      if (hideDelegated && primary?.has(canonicalGameTitle(g.title))) continue;
      count++;
    }
    return count;
  };
  return {
    all: totalLibraryGamesCount(),
    epic: visibleKeysCount(S.epicSummaries.map((s) => s.appName)),
    gog: visibleKeysCount(S.gogSummaries.map((g) => g.key)),
    amazon: visibleKeysCount(S.amazonSummaries.map((g) => g.key)),
    itch: visibleKeysCount(S.itchSummaries.map((g) => g.key)),
    steam: visibleKeysCount(S.steamSummaries.map((g) => g.key)),
    custom: visibleKeysCount(S.customSummaries.map((c) => c.key)),
    ea: companionCount("ea"),
    ubisoft: companionCount("ubisoft"),
    xbox: companionCount("xbox"),
    battlenet: companionCount("battlenet"),
    riot: companionCount("riot"),
    rockstar: companionCount("rockstar"),
  };
}

/**
 * Stores the filter menu lists, in menu order. Most stores appear only while
 * they have at least one visible library game; Rockstar Games stays listed at
 * zero because its catalog can consist entirely of games owned on primary
 * stores (hidden as backend copies) and the store row still belongs in the
 * menu with a 0 count.
 */
export function availableStores(): GameSource[] {
  const counts = storeFilterCounts();
  return STORE_ORDER.filter((id) => id === "rockstar" || counts[id] > 0);
}

/**
 * Stores the library should actually filter by: the available stores checked
 * in the menu, or every available store when none of them is checked (the same
 * fallback the filter button shows as "All Stores").
 */
export function effectiveEnabledStores(available: readonly GameSource[] = availableStores()): Set<GameSource> {
  const on = available.filter((id) => S.enabledStores.has(id));
  return new Set(on.length > 0 ? on : available);
}

/**
 * Keeps a saved store selection usable when the stores with games change: if
 * none of the available stores is checked, switch every store back on so the
 * library never opens on a filter with no selectable store.
 */
export function repairStoreFilterSelection(): boolean {
  const available = availableStores();
  if (available.length === 0 || available.some((id) => S.enabledStores.has(id))) return false;
  S.enabledStores = new Set(STORE_ORDER);
  localStorage.setItem(SOURCE_FILTER_KEY, JSON.stringify(enabledStoreKey().split(",").filter(Boolean)));
  return true;
}

/** Brand names are not translated: they read the same in every locale. */
function storeName(id: GameSource, short: boolean): string {
  switch (id) {
    case "epic": return short ? "Epic" : t("source.epic");
    case "gog": return t("source.gog");
    case "amazon": return "Amazon Games";
    case "itch": return "itch.io";
    case "steam": return t("source.steam");
    case "ea": return "EA App";
    case "ubisoft": return "Ubisoft Connect";
    case "xbox": return "Xbox";
    case "battlenet": return "Battle.net";
    case "riot": return "Riot Games";
    case "rockstar": return "Rockstar Games";
    case "custom": return t("customGames.storeLabel");
  }
}

/**
 * Product name for a sentence that already says "games" ("No {store} games").
 * The menu names would read "No Amazon Games games".
 */
export function storeShortName(id: GameSource): string {
  switch (id) {
    case "epic": return "Epic";
    case "gog": return t("source.gog");
    case "amazon": return "Amazon";
    case "itch": return "itch.io";
    case "steam": return t("source.steam");
    case "ea": return "EA";
    case "ubisoft": return "Ubisoft";
    case "xbox": return "Xbox";
    case "battlenet": return "Battle.net";
    case "riot": return "Riot";
    case "rockstar": return "Rockstar";
    case "custom": return t("customGames.storeLabel");
  }
}

/**
 * The one storefront the visible library covers, or null when it mixes several
 * stores. Empty-state copy uses it so a Battle.net filter never explains an
 * Epic account. A single available store counts as on even in "All Stores".
 */
export function singleStoreFilter(): GameSource | null {
  const counts = storeFilterCounts();
  const on = availableStores().filter((id) => counts[id] > 0 && S.enabledStores.has(id));
  return on.length === 1 ? on[0] : null;
}

/** Tooltip describing the current storefront filter state. */
export function storeFilterTooltip(): string {
  const available = availableStores();
  const on = available.filter((id) => S.enabledStores.has(id));
  if (available.length === 0 || on.length === available.length || on.length === 0) {
    return t("source.all");
  }
  return on.map((id) => storeName(id, false)).join(", ");
}

/** Inner markup for the library storefront filter trigger button.
 *  - Scenario 1 (All Stores): generic store icon + "All Stores"
 *  - Scenario 2 (Single store): that store's logo + store name
 *  - Scenario 3 (Multiple stores): only the logos of the selected stores
 */
export function storeFilterButtonContent(): string {
  const available = availableStores();
  const on = available.filter((id) => S.enabledStores.has(id));
  const isAll = available.length === 0 || on.length === available.length || on.length === 0;

  let body = "";
  if (isAll) {
    body = `
      <span class="lib-sort-icon">${icon("store", 13)}</span>
      <span class="sort-btn-label btn-label">${esc(t("source.all"))}</span>
    `;
  } else if (on.length === 1) {
    const id = on[0];
    const logo = storeLogo(id, 14, "lib-store-btn-logo-img") || icon("gamepad-2", 14);
    body = `
      <span class="store-option-logo lib-store-btn-logo lib-store-single-logo">${logo}</span>
      <span class="sort-btn-label btn-label">${esc(storeName(id, false))}</span>
    `;
  } else {
    const logos = on.map((id) => {
      const logo = storeLogo(id, 14, "lib-store-btn-logo-img") || icon("gamepad-2", 14);
      return `<span class="store-option-logo lib-store-btn-logo" title="${esc(storeName(id, false))}">${logo}</span>`;
    }).join("");
    body = `<span class="lib-store-icons-row">${logos}</span>`;
  }

  return `${body}<span class="lib-store-chevron">${icon("chevron-down", 14)}</span>`;
}

/** Button label: "All Stores", one store's name, or "Epic, Steam". */
export function storeFilterLabel(): string {
  const available = availableStores();
  const on = available.filter((id) => S.enabledStores.has(id));
  if (available.length === 0 || on.length === available.length) return t("source.all");
  if (on.length === 0) return t("source.all");
  const short = on.length > 1;
  return on.map((id) => storeName(id, short)).join(", ");
}

/**
 * Toggle one store, or turn every store on. The last remaining available store
 * stays on. Returns false when nothing changed.
 */
export function applyStoreFilter(value: string): boolean {
  const pool = availableStores();
  const selectable = pool.length > 0 ? pool : STORE_ORDER;
  if (value === "all") {
    // "All Stores" switches every store on, including ones the menu does not
    // list yet, so a store connected later starts visible.
    if (STORE_ORDER.every((id) => S.enabledStores.has(id))) return false;
    S.enabledStores = new Set(STORE_ORDER);
  } else if ((STORE_ORDER as readonly string[]).includes(value) && selectable.includes(value as GameSource)) {
    const id = value as GameSource;
    if (S.enabledStores.has(id)) {
      if (selectable.filter((item) => S.enabledStores.has(item)).length <= 1) return false;
      S.enabledStores.delete(id);
    } else {
      S.enabledStores.add(id);
    }
  } else {
    return false;
  }
  localStorage.setItem(SOURCE_FILTER_KEY, JSON.stringify(enabledStoreKey().split(",").filter(Boolean)));
  S.libraryDataRev++;
  return true;
}

/** Remember which store copy should represent this title in the library. */
export function rememberPreferredVersion(appName: string): void {
  const summary = summaryOf(appName);
  if (!summary) return;
  const canon = canonicalGameTitle(summary.title);
  if (!canon || S.preferredVersions[canon] === appName) return;
  S.preferredVersions[canon] = appName;
  localStorage.setItem(PREFERRED_VERSION_KEY, JSON.stringify(S.preferredVersions));
  S.libraryDataRev++;
}

/**
 * One card per title. A saved choice wins. Otherwise an installed GOG copy
 * replaces an uninstalled Epic copy; Steam does not replace an Epic row.
 */
export function pickShownCopy(list: EpicSummary[]): EpicSummary {
  const canon = canonicalGameTitle(list[0].title);
  const saved = canon ? S.preferredVersions[canon] : undefined;
  if (saved) {
    const hit = list.find((item) => item.appName === saved);
    if (hit) return hit;
  }
  let chosen = list[0];
  for (let i = 1; i < list.length; i++) {
    const item = list[i];
    if (!chosen.installed && item.installed && !item.appName.startsWith("steam::")) chosen = item;
  }
  return chosen;
}

/** Store menu. Stays open so several storefronts can be checked. */
export function storeFilterMenuHtml(counts: StoreFilterCounts): string {
  const row = (value: GameSource | "all", label: string, count: number, on: boolean): string => {
    const mark = `<span class="store-option-mark">${on ? icon("check", 14) : ""}</span>`;
    const logo = value === "all" ? `<span class="store-option-logo">${icon("store", 15)}</span>` : `<span class="store-option-logo">${storeLogo(value, 16) || icon("gamepad-2", 16)}</span>`;
    return `<button type="button" class="sort-menu-item-btn store-menu-item${on ? " is-on" : ""}" role="menuitemcheckbox" aria-checked="${on}" data-act="source-filter" data-val="${value}">${mark}${logo}<span class="store-option-label">${esc(label)}</span><span class="store-option-count tabular-nums">${count}</span></button>`;
  };
  const available = availableStores();
  const on = available.filter((id) => S.enabledStores.has(id));
  const allOn = available.length === 0 || on.length === 0 || on.length === available.length;
  // Only stores with visible games get a row; a store the user has no games
  // from would be a dead filter entry.
  const storeRows = available
    .map((id) => row(id, storeName(id, false), counts[id], S.enabledStores.has(id)))
    .join("");
  return `
    <div class="store-dropdown-container" data-lib-menu-root="store">
      <button type="button" class="btn lib-sort-btn lib-store-btn" data-act="toggle-lib-menu" data-menu="store" aria-haspopup="menu" aria-expanded="${S.libOpenMenu === "store"}" title="${esc(storeFilterTooltip())}" aria-label="${esc(storeFilterLabel())}">
        ${storeFilterButtonContent()}
      </button>
      <div id="store-dropdown-menu" class="sort-dropdown-menu store-dropdown-menu ${S.libOpenMenu === "store" ? "show" : ""}" role="menu">
        ${row("all", t("source.all"), counts.all, allOn)}
        <div class="store-menu-sep" role="separator"></div>
        ${storeRows}
      </div>
    </div>`;
}

/** Whether that menu row should show a check. `all` is on only when every available store is. */
export function storeFilterRowOn(value: string): boolean {
  const available = availableStores();
  if (value === "all") {
    const on = available.filter((id) => S.enabledStores.has(id));
    return available.length === 0 || on.length === 0 || on.length === available.length;
  }
  return (STORE_ORDER as readonly string[]).includes(value) && S.enabledStores.has(value as GameSource);
}
