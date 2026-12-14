/**
 * The sidebar's game block: pinned games followed by recently played games.
 *
 * One shared capacity keeps the sidebar predictable. A pinned game takes one of
 * the five slots and leaves the rest to recent games, so five pins close the
 * recent list entirely. The game block is the flexible part of the sidebar and
 * scrolls on short windows instead of growing the rail.
 */

import { PINNED_GAMES_KEY } from "./constants";
import { icon } from "./icons";
import { canonicalGameTitle, compareLibraryRecent, displayTitleOf, rawOf } from "./selectors";
import { cachedSteamCover } from "./steam-art-cache";
import { S } from "./state";
import { t } from "../i18n";
import { epicPortrait } from "../epic";
import { esc } from "./utils";

/** Pinned and recent games share this many rows. */
export const SIDEBAR_GAME_SLOTS = 5;

interface SidebarGame {
  appName: string;
  title: string;
  cover: string;
}

let lastInputs = "";
let lastSig = "";

/** Pinned game keys in pin order, repaired against the stored JSON. */
export function pinnedGameKeys(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_GAMES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed.filter((entry): entry is string => typeof entry === "string" && entry.length > 0),
      ),
    ];
  } catch {
    return [];
  }
}

function savePinnedGameKeys(keys: readonly string[]): void {
  try {
    localStorage.setItem(PINNED_GAMES_KEY, JSON.stringify(keys));
  } catch {
    // Storage is best-effort; the session list still applies.
  }
}

export function isGamePinned(appName: string): boolean {
  return pinnedGameKeys().includes(appName);
}

/** Installed game keys; no covers resolved, so it stays cheap. */
function installedKeyList(): string[] {
  const keys: string[] = [];
  const add = (key: string, installed: boolean): void => {
    if (installed && !S.hiddenGames.has(key)) keys.push(key);
  };
  for (const s of S.epicSummaries) {
    add(s.appName, Boolean(s.installed || S.epicCopyOverrides.get(s.appName)?.installed));
  }
  for (const g of S.gogSummaries) add(g.key, g.installed);
  for (const g of S.amazonSummaries) add(g.key, g.installed);
  for (const g of S.itchSummaries) add(g.key, g.installed);
  for (const g of S.steamSummaries) add(g.key, g.installed);
  for (const g of S.companionSummaries) add(g.key, g.installed);
  for (const g of S.customSummaries) add(g.key, g.installed);
  return keys;
}

function installedGameKeys(): Set<string> {
  return new Set(installedKeyList());
}

export type GamePinResult = "pinned" | "unpinned" | "limit";

/**
 * Pins or unpins one game. Adding prunes pins for games that are no longer
 * installed, so a stale pin never blocks the five visible slots.
 */
export function toggleGamePin(appName: string, installed?: ReadonlySet<string>): GamePinResult {
  const current = pinnedGameKeys();
  if (current.includes(appName)) {
    savePinnedGameKeys(current.filter((key) => key !== appName));
    return "unpinned";
  }
  const live = installed ?? installedGameKeys();
  const alive = current.filter((key) => live.has(key));
  if (alive.length >= SIDEBAR_GAME_SLOTS) {
    if (alive.length !== current.length) savePinnedGameKeys(alive);
    return "limit";
  }
  savePinnedGameKeys([...alive, appName]);
  return "pinned";
}

/** Membership stamp, checked before any cover is resolved. */
function membershipStamp(): string {
  return installedKeyList().join("\n");
}

/** Installed games from every store, hidden ones dropped, covers resolved. */
function installedGameEntries(): SidebarGame[] {
  const out: SidebarGame[] = [];
  const add = (
    appName: string,
    title: string,
    cover: string | null | undefined,
  ): void => {
    if (S.hiddenGames.has(appName)) return;
    out.push({
      appName,
      title: displayTitleOf(appName, title),
      cover: S.customCovers[appName] || cover || "",
    });
  };
  for (const s of S.epicSummaries) {
    if (!s.installed && !S.epicCopyOverrides.get(s.appName)?.installed) continue;
    const raw = rawOf(s.appName);
    add(s.appName, s.title, (raw ? epicPortrait(raw) : null) || s.cover);
  }
  for (const g of S.gogSummaries) if (g.installed) add(g.key, g.title, g.coverUrl);
  for (const g of S.amazonSummaries) if (g.installed) add(g.key, g.title, g.coverUrl);
  for (const g of S.itchSummaries) if (g.installed) add(g.key, g.title, g.coverUrl);
  for (const g of S.steamSummaries) {
    if (g.installed) add(g.key, g.title, cachedSteamCover(g.id) || g.coverUrl);
  }
  for (const g of S.companionSummaries) {
    if (g.installed) add(g.key, g.title, g.coverUrl);
  }
  for (const g of S.customSummaries) {
    if (g.installed) add(g.key, g.title, g.coverUrl);
  }
  return out;
}

function rowHtml(game: SidebarGame, pinned: boolean): string {
  const active = game.appName === S.currentModalAppName;
  const pinLabel = t(pinned ? "sidebar.unpinGame" : "sidebar.pinGame");
  const steamApp = game.appName.startsWith("steam::")
    ? ` data-steam-app="${esc(game.appName.slice(7))}"`
    : "";
  const thumb = game.cover
    ? `<img${steamApp} data-cover-art src="${esc(game.cover)}" alt="" loading="lazy" decoding="async" />`
    : `<span class="sb-game-ph">${esc((game.title[0] || "?").toUpperCase())}</span>`;
  return `
    <div class="sb-game-row${pinned ? " is-pinned" : ""}${active ? " is-active" : ""}" data-id="${esc(game.appName)}">
      <button class="sb-game${active ? " active" : ""}" data-act="epic-detail" data-id="${esc(game.appName)}" title="${esc(game.title)}">${thumb}<span class="sb-game-title">${esc(game.title)}</span></button>
      <button
        type="button"
        class="sb-game-pin"
        data-act="toggle-pinned-game"
        data-id="${esc(game.appName)}"
        title="${esc(pinLabel)}"
        aria-label="${esc(pinLabel)}"
        aria-pressed="${pinned}"
      >${icon("pin", 13)}</button>
    </div>`;
}

/** Mark the open game's row without rebuilding covers or labels. */
export function syncSidebarGameActive(): void {
  document.querySelectorAll<HTMLElement>("#sb-games .sb-game-row").forEach((row) => {
    const active = row.dataset.id === S.currentModalAppName;
    row.classList.toggle("is-active", active);
    row.querySelector<HTMLElement>(".sb-game")?.classList.toggle("active", active);
  });
}

/** Repaint the game block from state, with a cheap stamp before covers. */
export function updateSidebarGames(): void {
  const host = document.getElementById("sb-games");
  if (!host) return;
  const pins = pinnedGameKeys();
  const stamp = `${S.appLanguage}\0${S.currentModalAppName ?? ""}\0${S.libraryDataRev}\0${S.epicRecent.join("\n")}\0${membershipStamp()}\0${pins.join("\n")}`;
  if (stamp === lastInputs) return;
  lastInputs = stamp;

  const entries = installedGameEntries();
  const byKey = new Map(entries.map((game) => [game.appName, game]));
  const pinned = pins
    .map((key) => byKey.get(key))
    .filter((game): game is SidebarGame => Boolean(game))
    .slice(0, SIDEBAR_GAME_SLOTS);
  const pinnedKeys = new Set(pinned.map((game) => game.appName));
  const seenTitles = new Set<string>(
    pinned.map((game) => canonicalGameTitle(game.title)).filter(Boolean),
  );
  const recentLimit = Math.max(0, SIDEBAR_GAME_SLOTS - pinned.length);
  const recent: SidebarGame[] = [];
  if (recentLimit > 0) {
    for (const game of entries.filter((entry) => !pinnedKeys.has(entry.appName)).sort(compareLibraryRecent)) {
      const canon = canonicalGameTitle(game.title);
      if (canon && seenTitles.has(canon)) continue;
      if (canon) seenTitles.add(canon);
      recent.push(game);
      if (recent.length >= recentLimit) break;
    }
  }

  const sig =
    pinned.map((g) => `p:${g.appName}:${g.title}:${g.cover}`).join("|") +
    "||" +
    recent.map((g) => `r:${g.appName}:${g.title}:${g.cover}`).join("|") +
    `|${S.appLanguage}|${S.currentModalAppName ?? ""}`;
  if (sig === lastSig) return;
  lastSig = sig;

  if (pinned.length === 0 && recent.length === 0) {
    host.hidden = true;
    host.innerHTML = "";
    return;
  }
  host.hidden = false;
  host.innerHTML = [
    pinned.length
      ? `<div class="sb-games-label">${esc(t("nav.pinnedGames"))}</div>${pinned.map((g) => rowHtml(g, true)).join("")}`
      : "",
    recent.length
      ? `<div class="sb-games-label">${esc(t("sidebar.recent"))}</div>${recent.map((g) => rowHtml(g, false)).join("")}`
      : "",
  ].join("");
}
