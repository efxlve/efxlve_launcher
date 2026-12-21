/**
 * Shared game presentation helpers used by library cards and the detail drawer.
 *
 * These read shared state (S) and return HTML fragments. They are used by more
 * than one feature module, so they live in `core` rather than inside a single
 * feature.
 */

import { epicPortrait, getThirdPartyLauncher, requiresThirdPartyLauncher, type EpicAchievementSummary, type EpicSummary } from "../epic";
import { cachedSteamCover, steamCdnPortrait } from "./steam-art-cache";
import { cachedImage, IMAGE_COVER_WIDTH } from "./picture-cache";
import { t } from "../i18n";
import { FAV_KEY } from "./constants";
import { icon, epicPlatinumIcon } from "./icons";
import { openEpicModal, render } from "./render";
import { isCompanionKey, libraryItemOf, libraryPlaytime, rawOf, sharedOwnerOf, storeKeysForTitle, summaryOf } from "./selectors";
import { hasAmazonQueued } from "./amazon-queue";
import { hasGogQueued } from "./gog-queue";
import { hasItchQueued } from "./itch-queue";
import { S } from "./state";
import type { LibraryItem } from "./types";
import { esc, fmtPlaytime } from "./utils";

/** A row that carries a real set, not just the definition list. */
function hasRealSet(summary: EpicAchievementSummary | undefined): boolean {
  return Boolean(summary?.supported && (summary.total_achievements ?? 0) > 0);
}

/** A real set whose unlocked count is known, not a metadata-only row. */
function hasKnownProgress(summary: EpicAchievementSummary | undefined): boolean {
  return hasRealSet(summary) && summary?.progress_known !== false;
}

/**
 * The best real answer wins. A metadata-only or unsupported row must not hide
 * the same game's known progress from another store, the EA/EOS answer, or the
 * last persisted result.
 */
function pickSummary(
  ...summaries: Array<EpicAchievementSummary | undefined>
): EpicAchievementSummary | undefined {
  return summaries.find(hasKnownProgress) ?? summaries.find(hasRealSet) ?? summaries.find(Boolean);
}

/** O(1) achievement lookup supporting both composite (`gog::id`) and raw (`id`) keys. */
export function achSummaryOf(appName: string) {
  const cached = S.cachedAchSummaries;
  if (appName.startsWith("custom::")) {
    // A custom game owns its achievement file; the Steam client summary is
    // only a fallback until that game's own page has loaded. Preferring Steam
    // first showed a different (older) count on the card.
    const custom = S.customGames.find((g) => g.id === appName);
    const steamKeys = custom?.steamAppId
      ? [`steam::${custom.steamAppId}`, custom.steamAppId]
      : [];
    const own = pickSummary(
      S.epicAchSummaries[appName],
      ...steamKeys.map((key) => S.epicAchSummaries[key]),
      cached[appName],
      ...steamKeys.map((key) => cached[key]),
    );
    if (own) return own;
  }
  const backend = S.epicBackendLaunch.get(appName);
  const gogKeys = appName.startsWith("gog::") ? [appName.slice(5)] : [`gog::${appName}`];
  return pickSummary(
    S.epicAchSummaries[appName],
    S.companionAchSummaries[appName],
    backend ? S.companionAchSummaries[backend] : undefined,
    backend ? S.epicAchSummaries[backend] : undefined,
    ...gogKeys.map((key) => S.epicAchSummaries[key]),
    cached[appName],
    backend ? cached[backend] : undefined,
    ...gogKeys.map((key) => cached[key]),
  );
}

/** Games whose list-row platinum shine already played this session. */
const listPlatShineDone = new Set<string>();

/**
 * A finished set: Epic's platinum, Xbox's BaseGame Mythic state, or an answer
 * whose unlocked count already equals its total. Xbox totals include add-ons,
 * so Mythic is the only flag that marks a complete base game.
 */
export function isAchievementSetComplete(ach: EpicAchievementSummary | undefined): boolean {
  if (!ach || ach.progress_known === false) return false;
  return Boolean(
    ach.is_platinum ||
      ach.is_mythic ||
      (ach.total_achievements > 0 && ach.user_unlocked >= ach.total_achievements),
  );
}

/**
 * Achievement glyph for a list row: the game page's platinum cup celebrates a
 * completed set, the plain trophy marks the rest. The list wrapper is a
 * self-contained fixed-size box in normal flow (no absolute children), so the
 * cup can never overlap the count text. It paints its own gradient and glow,
 * so the not-installed dimming (text tint only) cannot mute it — it keeps
 * shining on uninstalled rows. The bloom plays once per session per game.
 */
function achievementGlyph(appName: string, done: boolean): string {
  if (!done) return icon("trophy", 13);
  const shine = listPlatShineDone.has(appName) ? "" : " shine";
  listPlatShineDone.add(appName);
  return `<span class="lrow-plat-cup${shine}" aria-hidden="true">${epicPlatinumIcon(15)}</span>`;
}

/** Achievement progress for a library list row. Dash when the game has no tracked set. */
export function listAchievementCell(appName: string): string {
  const ach = achSummaryOf(appName);
  const known = ach?.progress_known !== false;
  const done = isAchievementSetComplete(ach);
  if (ach?.supported && ach.total_achievements > 0) {
    const total = ach.total_achievements;
    // A metadata-only row knows the list but not the player's progress yet.
    // Start from zero and let the live answer replace it, instead of showing a
    // bare total that read like a broken unlock count.
    if (!known) {
      return `<span class="lrow-ach">${achievementGlyph(appName, false)}<span class="tabular-nums">0 / ${total}</span></span>`;
    }
    const unlocked = ach.user_unlocked;
    // Count, percentage and a thin track in one cell. Compact windows hide the
    // track through CSS and fall back to the plain count.
    const pct = Math.round((unlocked / total) * 100);
    return `<span class="lrow-ach lrow-ach-progress${done ? " done" : ""}">
        <span class="lrow-ach-line">${achievementGlyph(appName, done)}<span class="tabular-nums">${unlocked} / ${total}</span><span class="lrow-ach-pct tabular-nums">${pct}%</span></span>
        <span class="lrow-ach-track"><span class="lrow-ach-fill" style="width:${pct}%"></span></span>
      </span>`;
  }
  return `<span class="lrow-ach">—</span>`;
}

/** Compact playtime + achievement chips for a library cover. Empty when the setting is off or there is nothing to show. */
export function libraryCoverStats(appName: string): string {
  if (!S.showCoverStats) return "";
  const chips: string[] = [];
  const secs = libraryPlaytime({ appName, title: summaryOf(appName)?.title ?? appName }).seconds;
  if (secs > 0) {
    chips.push(`<span class="cover-stat" data-cover-stat="playtime">${icon("clock", 12)}<span>${esc(fmtPlaytime(secs))}</span></span>`);
  }
  const ach = achSummaryOf(appName);
  const known = ach?.progress_known !== false;
  const done = isAchievementSetComplete(ach);
  if (ach?.supported && ach.total_achievements > 0) {
    // Until the player's progress is known, show a zero rather than a bare
    // total; the live answer replaces it as soon as it lands.
    const label = known ? `${ach.user_unlocked}/${ach.total_achievements}` : `0/${ach.total_achievements}`;
    chips.push(
      `<span class="cover-stat${done ? " done" : ""}" data-cover-stat="ach">${icon("trophy", 12)}<span>${label}</span></span>`,
    );
  } else if (done) {
    chips.push(`<span class="cover-stat done" data-cover-stat="ach">${icon("trophy", 12)}</span>`);
  }
  if (chips.length === 0) return "";
  return `<div class="cover-stats" data-cover-stats>${chips.join("")}</div>`;
}

/** True when this installed copy's drive is missing or its folder is known gone. */
export function installPathIssue(s: EpicSummary): boolean {
  if (!s.installed || !s.installPath) return false;
  const known = S.copyPathStates.get(s.appName)?.state;
  if (known === "missing" || known === "driveMissing") return true;
  if (S.moveSystemDrives.length === 0) return false;
  const match = /^([A-Za-z]):(?:[\\/]|$)/.exec(s.installPath);
  if (!match) return false;
  return !S.moveSystemDrives.some(
    (drive) => drive.letter.toUpperCase() === match[1].toUpperCase(),
  );
}

/** Live state on a library tile. Updates stay on the downloads page. */
export function libraryCardBadge(s: EpicSummary): string {
  if (S.runningGames.has(s.appName)) {
    return `<span class="pbadge running">${t("lib.running")}</span>`;
  }
  if (installPathIssue(s)) {
    return `<span class="pbadge missing" title="${esc(t("sys.copyHealthTip"))}">${icon("alert-triangle", 9)}<span>${t("lib.copyMissing")}</span></span>`;
  }
  return "";
}

/** Thin download bar shown on a library cover / list thumbnail. */
export function libraryDlBar(appName: string, p: number | null): string {
  return p !== null
    ? `<div class="card-dl-track"><div class="card-dl-bar" data-dlbar="${appName}" style="width:${p}%"></div></div>`
    : "";
}

function storeHasPendingUpdate(appName: string): boolean {
  const s = summaryOf(appName);
  if (!s || s.downloading) return false;
  return Boolean(s.updateAvailable || S.availableUpdates.has(s.appName) || S.gogUpdates.has(s.appName));
}

/** Store copy that should receive the cover Update chip, including cross-store siblings. */
function libraryUpdateTarget(appName: string): string | null {
  if (storeHasPendingUpdate(appName)) return appName;
  const s = summaryOf(appName);
  if (!s) return null;
  for (const key of storeKeysForTitle(s.title)) {
    if (key !== appName && storeHasPendingUpdate(key)) return key;
  }
  return null;
}

/** True when the game is already waiting in any store's download queue. */
export function isAppQueued(appName: string): boolean {
  if (S.dlQueueStatus.queue.includes(appName)) return true;
  if (appName.startsWith("gog::") && hasGogQueued(appName)) return true;
  if (appName.startsWith("amazon::") && hasAmazonQueued(appName.slice(8))) return true;
  if (appName.startsWith("itch::") && hasItchQueued(Number(appName.slice(6)))) return true;
  return false;
}

/** True when the game has an active download, queue entry, or Steam downloading state. */
export function isAppDownloading(appName: string): boolean {
  if (epicDlProgress(appName) !== null) return true;
  if (isAppQueued(appName)) return true;
  const dl = S.downloads.get(appName);
  if (dl && !dl.done) return true;
  const s = summaryOf(appName);
  if (s?.downloading) return true;
  if (appName.startsWith("steam::")) {
    // The summary map is O(1); the old array scan ran once per rendered card.
    const sg = S.steamSummariesMap.get(appName);
    if (sg?.downloading) return true;
  }
  return false;
}

/** Play chip next to the cover title; swaps to Downloading or Update when active. */
export function libraryInstalledIcon(appName: string, installed: boolean): string {
  if (!S.showInstalledIcon) return "";

  if (S.epicResumable.has(appName)) {
    const label = t("downloads.resume");
    return `<button type="button" class="pcard-play-btn is-downloading" data-act="dl-resume" data-id="${esc(appName)}" aria-label="${esc(label)}" title="${esc(label)}">${icon("download", 9)}</button>`;
  }

  if (isAppDownloading(appName)) {
    const p = epicDlProgress(appName);
    const label = isAppQueued(appName)
      ? t("dl.queued")
      : p !== null
        ? t("common.downloading", { p })
        : t("steam.downloading");
    const glyph = icon("download", 9);
    return `<button type="button" class="pcard-play-btn is-downloading" data-view="downloads" data-id="${esc(appName)}" aria-label="${esc(label)}" title="${esc(label)}">${glyph}</button>`;
  }

  if (!installed) return "";

  // A copy whose drive or folder is gone cannot launch. Keep the play chip in
  // place as a warning so the card still reads as a game, but make it inert and
  // let the cover badge and tooltip explain why.
  const summary = summaryOf(appName);
  if (summary && installPathIssue(summary)) {
    const label = t("lib.copyMissing");
    return `<button type="button" class="pcard-play-btn is-unavailable" disabled aria-label="${esc(label)}" title="${esc(label)}">${icon("alert-triangle", 9)}</button>`;
  }

  if (S.runningGames.has(appName)) {
    const stopLabel = t("common.stop");
    if (appName.startsWith("itch::")) {
      return `<button type="button" class="pcard-play-btn is-running" data-act="itch-stop" data-id="${esc(appName.slice(6))}" aria-label="${esc(stopLabel)}" title="${esc(stopLabel)}">${icon("x", 8)}</button>`;
    }
    return `<button type="button" class="pcard-play-btn is-running" data-act="epic-stop" data-id="${esc(appName)}" aria-label="${esc(stopLabel)}" title="${esc(stopLabel)}">${icon("x", 8)}</button>`;
  }

  const updateId = libraryUpdateTarget(appName);
  if (updateId) {
    const label = t("common.update");
    const glyph = icon("download", 9);
    if (updateId.startsWith("steam::")) {
      return `<button type="button" class="pcard-play-btn is-update" data-act="steam-action" data-id="${esc(updateId.slice(7))}" data-mode="update" aria-label="${esc(label)}" title="${esc(label)}">${glyph}</button>`;
    }
    if (updateId.startsWith("itch::")) {
      return `<button type="button" class="pcard-play-btn is-update" data-act="itch-update" data-id="${esc(updateId.slice(6))}" aria-label="${esc(label)}" title="${esc(label)}">${glyph}</button>`;
    }
    return `<button type="button" class="pcard-play-btn is-update" data-act="epic-install" data-id="${esc(updateId)}" aria-label="${esc(label)}" title="${esc(label)}">${glyph}</button>`;
  }
  const playLabel = t("palette.play");
  // Steam games are launched by the client, never by our own launch path.
  if (appName.startsWith("steam::")) {
    // An EA App-backed purchase launches the EA App copy, not a Steam install.
    if (S.epicBackendLaunch.has(appName)) {
      return `<button type="button" class="pcard-play-btn" data-act="epic-play" data-id="${esc(appName)}" aria-label="${esc(playLabel)}" title="${esc(playLabel)}">${icon("play", 9)}</button>`;
    }
    return `<button type="button" class="pcard-play-btn" data-act="steam-action" data-id="${esc(appName.slice(7))}" data-mode="launch" aria-label="${esc(playLabel)}" title="${esc(playLabel)}">${icon("play", 9)}</button>`;
  }
  if (appName.startsWith("itch::")) {
    return `<button type="button" class="pcard-play-btn" data-act="itch-play" data-id="${esc(appName.slice(6))}" aria-label="${esc(playLabel)}" title="${esc(playLabel)}">${icon("play", 9)}</button>`;
  }
  return `<button type="button" class="pcard-play-btn" data-act="epic-play" data-id="${esc(appName)}" aria-label="${esc(playLabel)}" title="${esc(playLabel)}">${icon("play", 9)}</button>`;
}

function patchCoverPlayChip(item: HTMLElement, cardAppName: string, installed: boolean): void {
  const titleRow = item.querySelector<HTMLElement>(".pcard-title-row");
  if (!titleRow) return;
  const playBtn = titleRow.querySelector<HTMLElement>(".pcard-play-btn");
  const playBtnHtml = libraryInstalledIcon(cardAppName, installed);
  if (playBtnHtml) {
    if (playBtn) playBtn.outerHTML = playBtnHtml;
    else titleRow.insertAdjacentHTML("beforeend", playBtnHtml);
  } else if (playBtn) {
    playBtn.remove();
  }
}

/**
 * Patches one mounted card or list row. The grid calls this directly for every
 * rendered card, so the hot path must not query the whole document.
 *
 * The cheap fingerprint is the guard that matters: a data arrival (playtime,
 * achievements, a cover resolver answer) repaints the grid, but most cards have
 * nothing new to show. Comparing the markup this card would get to the markup
 * it already has turns the repaint into a string compare instead of four DOM
 * writes per card.
 */
export function patchLibraryCardElement(item: HTMLElement, appName: string): boolean {
  const s = summaryOf(appName);
  if (!s) return false;
  const p = epicDlProgress(appName);
  const isDl = isAppDownloading(appName);
  const badgeHtml = libraryCardBadge(s);
  const actions = epicActionButtons(s, "full", { primaryOnly: true });
  const dim = !isDl && (item.classList.contains("lrow") ? libraryListDimmed(s) : !s.installed);
  const statsHtml = libraryCoverStats(appName);
  const achHtml = listAchievementCell(appName);
  const secs = libraryPlaytime({ appName, title: s.title }).seconds;
  const playText = secs > 0 ? fmtPlaytime(secs) : "-";
  const artKey = epicArtKey(s);
  const signature = [
    appName,
    badgeHtml,
    statsHtml,
    achHtml,
    actions,
    playText,
    p === null ? "" : String(p),
    dim ? "1" : "0",
    artKey,
  ].join("\u001f");
  if (item.dataset.patchSig === signature) return true;
  item.dataset.patchSig = signature;

  item.classList.toggle("not-installed", dim);
  // A cover change is a picture swap, not a card rebuild: replace only the
  // cover node the card already mounted.
  const cover = item.querySelector<HTMLElement>("[data-cover-art]");
  if (cover && cover.dataset.coverKey !== artKey) cover.outerHTML = epicArt(s);
  const badgeHost = item.querySelector<HTMLElement>("[data-badge-host]");
  const badge = badgeHost?.querySelector(".pbadge");
  if (badgeHtml) {
    if (badge) badge.outerHTML = badgeHtml;
    else badgeHost?.insertAdjacentHTML("beforeend", badgeHtml);
  } else if (badge) {
    badge.remove();
  }
  const art = item.querySelector<HTMLElement>(".pcard-art");
  const stats = art?.querySelector<HTMLElement>("[data-cover-stats]");
  if (art && statsHtml) {
    if (stats) stats.outerHTML = statsHtml;
    else art.insertAdjacentHTML("afterbegin", statsHtml);
  } else if (stats) {
    stats.remove();
  }
  patchCoverPlayChip(item, appName, s.installed);
  const achHost = item.querySelector<HTMLElement>("[data-lib-ach]");
  if (achHost) achHost.innerHTML = achHtml;
  // List view shows playtime as its own column; the grid shows the cover badge.
  const playHost = item.querySelector<HTMLElement>("[data-lib-playtime]");
  if (playHost) playHost.textContent = playText;
  const actionHost = item.querySelector<HTMLElement>("[data-card-action]");
  if (actionHost) actionHost.innerHTML = actions;
  const cardArt = item.querySelector<HTMLElement>("[data-card-art]");
  const track = cardArt?.querySelector(".card-dl-track");
  if (p !== null) {
    const bar = track?.querySelector<HTMLElement>(".card-dl-bar");
    if (bar) bar.style.width = `${p}%`;
    else cardArt?.insertAdjacentHTML("beforeend", libraryDlBar(appName, p));
  } else if (track) {
    track.remove();
  }
  return true;
}

/**
 * Patch visible library items (grid cards and list rows) in place: badge,
 * installed dimming, primary action and download bar. Never rebuilds the
 * grid — a full library innerHTML is treated as a bug.
 */
export function patchLibraryCardDom(appName: string): boolean {
  const s = summaryOf(appName);
  if (!s) return false;
  const clean = appName.replace(/^gog::/, "");
  const items = document.querySelectorAll<HTMLElement>(
    `[data-lib-item="${appName}"], [data-lib-item="gog::${clean}"], [data-lib-item="${clean}"]`
  );
  items.forEach((item) => {
    // The Split pane's host carries data-lib-item for the embedded game page,
    // not a card; the game page patches its own action row.
    if (item.id === "lib-split-detail") return;
    patchLibraryCardElement(item, appName);
  });
  // Merged tiles keep the other store's key; refresh their cover chip without rewriting the card.
  const seen = new Set(items);
  for (const key of storeKeysForTitle(s.title)) {
    document.querySelectorAll<HTMLElement>(`[data-lib-item="${key}"]`).forEach((item) => {
      if (seen.has(item)) return;
      seen.add(item);
      patchCoverPlayChip(item, key, Boolean(summaryOf(key)?.installed));
    });
  }
  return seen.size > 0;
}

/**
 * Repaints the action for a game after its download / running state changes.
 * Library cards are patched in place; the downloads view still needs a full paint.
 */
export function refreshGameActionUi(appName: string): void {
  if (S.view === "library") patchLibraryCardDom(appName);
  else if (S.view === "downloads") render();
  if (S.currentModalAppName === appName) openEpicModal(appName, false);
}

/**
 * True when the game has the platinum trophy. Xbox has no platinum tier; a
 * finished BaseGame set is its equivalent, so the same cup and completed state
 * are used everywhere the app shows a completed set.
 */
export function isAppPlatinum(appName: string): boolean {
  const summary = achSummaryOf(appName);
  return Boolean(summary?.is_platinum || summary?.is_mythic);
}

/** Active download progress for a game, or null when not downloading. */
export function epicDlProgress(appName: string): number | null {
  if (appName.startsWith("itch::")) {
    const itch = S.itchProgress.get(appName);
    return itch && !itch.done ? Math.round(itch.percent) : null;
  }
  const dl = S.downloads.get(appName);
  if (dl && !dl.done) return dl.progress;
  if (S.dlQueueStatus.active === appName || isAppQueued(appName)) return 0;
  if (appName.startsWith("steam::")) {
    const id = appName.slice(7);
    // A launcher-owned direct install knows its progress before the first
    // manifest tick, so cards and the game page switch to Downloading at once.
    if (S.steamDirectInstalling.has(id)) {
      const direct = S.steamDirectProgress[id];
      if (!direct || direct.totalBytes <= 0) return 0;
      return Math.min(100, Math.round((direct.doneBytes / direct.totalBytes) * 100));
    }
  }
  if (appName.startsWith("steam::") || appName.startsWith("ubisoft::") || appName.startsWith("ea::")) {
    const item = S.steamSummariesMap.get(appName) || S.allGamesMap.get(appName);
    if (!item?.downloading) return null;
    const total = item.bytesToDownload ?? 0;
    const got = item.bytesDownloaded ?? 0;
    if (total > 0) return Math.min(100, Math.round((got / total) * 100));
    return null;
  }
  return null;
}

/**
 * Stable key for the cover source a card should show. A custom cover, a
 * custom game's own art, a resolved Steam cover and the store art each get a
 * different key, so an in-place card patch can tell that the picture changed
 * without storing a full data URL in the DOM.
 */
export function epicArtKey(s: EpicSummary): string {
  const custom = S.customCovers[s.appName];
  if (custom) return `c:${hashCover(custom)}`;
  if (s.appName.startsWith("custom::")) {
    const game = S.customGames.find((item) => item.id === s.appName);
    return `g:${hashCover(game?.coverUrl || game?.headerUrl || game?.heroUrl || "")}`;
  }
  if (s.appName.startsWith("steam::")) {
    return `s:${hashCover(cachedSteamCover(s.appName.slice("steam::".length)) || "")}`;
  }
  const g = rawOf(s.appName);
  return `e:${hashCover((g ? epicPortrait(g) : s.cover) || "")}`;
}

/** FNV-1a, short enough for a DOM attribute. */
function hashCover(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Portrait cover markup with custom cover -> Epic key art -> fallback.
 * Library cards already skip off-screen work with content-visibility. Adding
 * loading="lazy" on top of that makes WebView2 leave the image blank: the
 * lazy observer never hears that the card became visible.
 */
export function epicArt(s: EpicSummary): string {
  const key = epicArtKey(s);
  const mark = (markup: string, source = "") =>
    markup.replace(
      /^<(img|div)\b/,
      `<$1 data-cover-art data-cover-key="${key}"${source.startsWith("http") ? ` data-img-url="${esc(source)}" data-img-width="${IMAGE_COVER_WIDTH}"` : ""}`,
    );
  const custom = S.customCovers[s.appName];
  if (custom) return mark(`<img src="${esc(custom)}" alt="" decoding="async" />`);
  if (s.appName.startsWith("custom::")) {
    const game = S.customGames.find((item) => item.id === s.appName);
    const cover = game?.coverUrl || game?.headerUrl || game?.heroUrl;
    if (cover) {
      const fallback = game?.headerUrl || game?.heroUrl;
      const attr = fallback && fallback !== cover ? ` data-art-fallback="${esc(fallback)}"` : "";
      return mark(`<img src="${esc(cachedImage(cover, IMAGE_COVER_WIDTH))}"${attr} alt="" decoding="async" />`, cover);
    }
    return mark(`<div class="pcover">${icon("gamepad-2", 32)}</div>`);
  }
  if (s.appName.startsWith("steam::")) {
    const appId = s.appName.slice("steam::".length);
    return mark(steamPortraitImg(appId), steamPortraitSource(appId));
  }
  const g = rawOf(s.appName);
  let url = g ? epicPortrait(g) : s.cover;
  if (url && url.includes("_product_card_v2_mobile_slider_639.jpg")) {
    const original = url;
    url = url.replace("_product_card_v2_mobile_slider_639.jpg", "_glx_vertical_cover.jpg");
    return mark(`<img src="${esc(cachedImage(url, IMAGE_COVER_WIDTH))}" data-art-fallback="${esc(original)}" alt="" decoding="async" />`, url);
  }
  if (url) {
    const steamApp = url.match(/\/apps\/(\d+)\//);
    if (steamApp) {
      return mark(`<img src="${esc(cachedImage(url, IMAGE_COVER_WIDTH))}" data-steam-app="${esc(steamApp[1])}" data-art-step="0" alt="" decoding="async" />`, url);
    }
    return mark(`<img src="${esc(cachedImage(url, IMAGE_COVER_WIDTH))}" alt="" decoding="async" />`, url);
  }
  return mark(`<div class="pcover">${icon("gamepad-2", 32)}</div>`);
}

/**
 * A list-row portrait thumb that reuses the card art fallback chain.
 *
 * `epicArt` owns the custom cover, the Steam resolver, the Epic URL rewrite and
 * the placeholder. Wrapping the same markup with a row-sized class keeps every
 * list (downloads, hidden games, hidden achievements) on the one resolve path;
 * a flat Steam capsule that 404s is repaired by `art-fallback` instead of
 * leaving an empty tile.
 */
export function coverThumb(s: EpicSummary, className: string): string {
  const html = epicArt(s);
  if (html.startsWith("<img")) {
    return html.replace(/^<img\b/, `<img class="${className}"`);
  }
  return `<span class="${className} art-thumb-placeholder">${icon("gamepad-2", 16)}</span>`;
}

/**
 * The cover URL a card would use, without the markup around it. The idle
 * prefetch warms these while nothing else is happening, so scrolling into the
 * next chunk of cards shows pictures instead of empty boxes. `""` when the game
 * has no cover of its own — a Steam game only knows its URL after its first
 * lookup, and guessing one would be a wasted request.
 */
export function epicArtUrl(s: EpicSummary): string {
  const custom = S.customCovers[s.appName];
  if (custom) return custom;
  if (s.appName.startsWith("custom::")) {
    const game = S.customGames.find((item) => item.id === s.appName);
    return game?.coverUrl || game?.headerUrl || game?.heroUrl || "";
  }
  if (s.appName.startsWith("steam::")) {
    const appId = s.appName.slice("steam::".length);
    return steamPortraitSource(appId);
  }
  const g = rawOf(s.appName);
  const url = g ? epicPortrait(g) : s.cover;
  if (!url) return "";
  return url.includes("_product_card_v2_mobile_slider_639.jpg")
    ? url.replace("_product_card_v2_mobile_slider_639.jpg", "_glx_vertical_cover.jpg")
    : url;
}

/** The portrait URL a Steam card would paint: resolved, guessed, or empty when
 * the store confirmed the game has no cover. */
function steamPortraitSource(appId: string): string {
  const cached = cachedSteamCover(appId);
  if (cached === "") return "";
  return cached || steamCdnPortrait(appId);
}

function steamPortraitImg(appId: string): string {
  const cached = cachedSteamCover(appId);
  if (cached === "") return `<div class="pcover">${icon("gamepad-2", 32)}</div>`;
  const src = cached || steamCdnPortrait(appId);
  const step = cached ? "resolved" : "0";
  return `<img src="${esc(cachedImage(src, IMAGE_COVER_WIDTH))}" data-steam-app="${esc(appId)}" data-art-step="${step}" alt="" decoding="async" />`;
}

/**
 * Toggle a game's favorite state, persist it and update every visible favorite
 * button in place. Deliberately does NOT re-render the view: rebuilding a
 * 500-game library just to flip a heart is the single most expensive
 * interaction in the app.
 */
export function toggleFav(appName: string): void {
  const isNowFaved = !S.epicFav.has(appName);
  if (isNowFaved) S.epicFav.add(appName);
  else S.epicFav.delete(appName);
  localStorage.setItem(FAV_KEY, JSON.stringify([...S.epicFav]));
  // Favorites are part of the library filter signature; force the cache to miss.
  S.libraryDataRev++;

  document
    .querySelectorAll<HTMLElement>(`button[data-act="epic-fav"][data-id="${appName}"]`)
    .forEach((btn) => {
      btn.classList.toggle("faved", isNowFaved);
      if (btn.classList.contains("btn") && !btn.classList.contains("icon-only")) {
        btn.innerHTML = `${icon("heart", 14)} ${isNowFaved ? t("common.favorited") : t("common.favorite")}`;
      }
    });
}

/** Uninstalled Epic titles are dimmed in the list. EA and Ubisoft stay full color. */
export function libraryListDimmed(s: EpicSummary): boolean {
  if (s.installed) return false;
  return !requiresThirdPartyLauncher(getThirdPartyLauncher(rawOf(s.appName)));
}

/** Entitlement facts the Xbox backend attaches to one library row. */
export type XboxAccess = NonNullable<LibraryItem["access"]>;

export function xboxAccessOf(appName: string): XboxAccess | null {
  if (!appName.startsWith("xbox::")) return null;
  return libraryItemOf(appName)?.access ?? null;
}

/**
 * Buy/subscribe buttons for an Xbox title the Store account does not own.
 * Null means the normal install or play action still applies.
 */
export function xboxStoreActions(
  s: EpicSummary,
  size: "full" | "small" | "lg" | "",
  primaryOnly = false,
): string | null {
  if (s.installed) return null;
  const access = xboxAccessOf(s.appName);
  if (!access || access.ownership !== "none" || !access.productId) return null;
  const btn = size ? ` ${size}` : "";
  const buy = `<button class="btn${access.gamePass ? " ghost" : " primary"}${btn}" data-act="xbox-buy" data-id="${esc(access.productId)}" title="${esc(t("xbox.buyHint"))}">${icon("store", 14)} ${t("xbox.buy")}</button>`;
  if (!access.gamePass) return buy;
  const subscribe = `<button class="btn primary${btn}" data-act="xbox-subscribe" title="${esc(t("xbox.subscribeHint"))}">${icon("gamepad-2", 14)} ${t("xbox.subscribe")}</button>`;
  return primaryOnly ? subscribe : `${subscribe} ${buy}`;
}

/** Primary action buttons (play/install/update/cancel) for a game card. */
export function epicActionButtons(
  s: EpicSummary,
  size: "full" | "small" | "",
  opts: { primaryOnly?: boolean } = {},
): string {
  const btn = size ? ` ${size}` : "";
  // Games from another saved account cannot be installed with the active one:
  // the card offers the one-click account switch instead.
  const sharedOwner = sharedOwnerOf(s.appName);
  if (sharedOwner) {
    return `<button class="btn ghost${btn}" data-act="shared-switch" data-id="${sharedOwner.ownerKey}" title="${t("shared.switchTo", { name: esc(sharedOwner.ownerName) })}">${icon("arrow-left-right", 14)} ${t("shared.switch")}</button>`;
  }
  // A running game always announces itself: stop where the launcher can stop it,
  // a status chip for the client-owned stores it cannot (Steam, Xbox, EA...).
  if (S.runningGames.has(s.appName)) {
    if (s.appName.startsWith("amazon::")) {
      return `<button class="btn stop${btn}" data-act="amazon-stop" data-id="${esc(s.appName.slice(8))}" title="${t("common.stop")}">${icon("x", 12)} ${t("common.stop")}</button>`;
    }
    if (s.appName.startsWith("itch::")) {
      return `<button class="btn stop${btn}" data-act="itch-stop" data-id="${esc(s.appName.slice(6))}" title="${t("common.stop")}">${icon("x", 12)} ${t("common.stop")}</button>`;
    }
    return `<button class="btn stop${btn}" data-act="epic-stop" data-id="${esc(s.appName)}" title="${t("common.stop")}">${icon("x", 12)} ${t("common.stop")}</button>`;
  }
  // Manage verification reads and writes the files a download would touch;
  // the card must not offer install, update or play while it runs.
  if (S.verifyingMap.has(s.appName)) {
    return `<button class="btn ghost${btn} is-unavailable" disabled title="${esc(t("manage.verifying"))}">${icon("shield", 14)} ${t("manage.verifying")}</button>`;
  }
  if (installPathIssue(s)) {
    return `<button class="btn danger${btn} is-unavailable" disabled title="${esc(t("sys.copyHealthTip"))}">${icon("alert-triangle", 14)} ${t("lib.copyMissing")}</button>`;
  }
  // Steam games belong to the Steam client: play/install/update all go through it.
  if (s.appName.startsWith("steam::")) {
    const steamId = s.appName.slice(7);
    if (isAppDownloading(s.appName)) {
      const p = epicDlProgress(s.appName);
      const label = p !== null ? t("common.downloading", { p }) : t("steam.downloading");
      return `<button class="btn primary${btn}" data-view="downloads" data-dlbtn="${s.appName}" title="${esc(t("steam.downloadingHint"))}">${icon("download", 12)} ${label}</button>`;
    }
    // An installed EA App copy is the backend for this purchase: Play must open
    // that copy instead of handing the launch to Steam (which would install
    // and start the separate Steam version).
    if (S.epicBackendLaunch.has(s.appName)) {
      return `<button class="btn play${btn}" data-act="epic-play" data-id="${esc(s.appName)}" title="${t("common.play")}">${icon("play", 14)} ${t("common.play")}</button>`;
    }
    if (!s.installed) {
      return `<button class="btn install${btn}" data-act="steam-action" data-id="${steamId}" data-mode="install" title="${t("steam.install")}">${icon("download", 14)} ${t("common.install")}</button>`;
    }
    if (s.updateAvailable) {
      return `<button class="btn update${btn}" data-act="steam-action" data-id="${steamId}" data-mode="update" title="${t("steam.updateRequired")}">${icon("download", 14)} ${t("common.update")}</button>`;
    }
    return `<button class="btn play${btn}" data-act="steam-action" data-id="${steamId}" data-mode="launch" title="${t("steam.launch")}">${icon("play", 14)} ${t("common.play")}</button>`;
  }
  // itch.io is installed and launched by the launcher through butlerd.
  if (s.appName.startsWith("itch::")) {
    const itchId = s.appName.slice(6);
    const progress = S.itchProgress.get(s.appName);
    if (progress && !progress.done) {
      return `<button class="btn primary${btn}" data-act="itch-cancel" data-dlbtn="${esc(s.appName)}" title="${t("itch.cancelHint")}">${icon("download", 12)} ${t("common.downloading", { p: Math.round(progress.percent) })}</button>`;
    }
    if (hasItchQueued(Number(itchId))) {
      return `<button class="btn ghost${btn} is-unavailable" disabled title="${t("dl.queued")}">${icon("download", 12)} ${t("dl.queued")}</button>`;
    }
    if (!s.installed) {
      return `<button class="btn install${btn}" data-act="itch-install" data-id="${esc(itchId)}">${icon("download", 14)} ${t("common.install")}</button>`;
    }
    if (s.updateAvailable) {
      return `<button class="btn update${btn}" data-act="itch-update" data-id="${esc(itchId)}" title="${t("common.updateDownload")}">${icon("download", 14)} ${t("common.update")}</button>`;
    }
    return `<button class="btn play${btn}" data-act="itch-play" data-id="${esc(itchId)}">${icon("play", 14)} ${t("common.play")}</button>`;
  }
  // Amazon Games is installed and launched by the launcher itself through Nile.
  if (s.appName.startsWith("amazon::")) {
    const amazonId = s.appName.slice(8);
    const progress = S.amazonProgress.get(s.appName);
    if (progress) {
      return `<button class="btn primary${btn}" data-view="accounts" data-amazon-btn="${s.appName}" data-dlbtn="${s.appName}">${icon("download", 12)} ${t("common.downloading", { p: Math.round(progress.percent) })}</button>`;
    }
    if (hasAmazonQueued(amazonId)) {
      return `<button class="btn ghost${btn} is-unavailable" disabled title="${t("dl.queued")}">${icon("download", 12)} ${t("dl.queued")}</button>`;
    }
    if (!s.installed) {
      return `<button class="btn install${btn}" data-act="amazon-install" data-id="${esc(amazonId)}">${icon("download", 14)} ${t("common.install")}</button>`;
    }
    if (s.updateAvailable) {
      return `<button class="btn update${btn}" data-act="amazon-install" data-id="${esc(amazonId)}" title="${t("common.updateDownload")}">${icon("download", 14)} ${t("common.update")}</button>`;
    }
    return `<button class="btn play${btn}" data-act="amazon-play" data-id="${esc(amazonId)}">${icon("play", 14)} ${t("common.play")}</button>`;
  }
  if (s.appName.startsWith("xbox::")) {
    const family = s.appName.slice(6);
    const storeActions = xboxStoreActions(s, size, opts.primaryOnly === true);
    if (storeActions) return storeActions;
    if (S.xboxWaiting.has(family)) {
      return `<button class="btn primary${btn}" data-act="xbox-install-cancel" data-id="${esc(family)}" title="${esc(t("xbox.installWaitingHint"))}">${icon("download", 12)} ${t("xbox.installWaiting")}</button>`;
    }
    if (!s.installed) {
      return `<button class="btn install${btn}" data-act="companion-install" data-id="${s.appName}" data-store="xbox">${icon("download", 14)} ${t("common.install")}</button>`;
    }
    return `<button class="btn play${btn}" data-act="epic-play" data-id="${s.appName}">${icon("play", 14)} ${t("common.play")}</button>`;
  }
  if (isCompanionKey(s.appName)) {
    const store = s.appName.slice(0, s.appName.indexOf("::"));
    if (s.downloading) {
      return `<button class="btn primary${btn}" disabled>${icon("download", 12)} ${t("common.downloadingNow")}</button>`;
    }
    if (!s.installed) {
      // Ubisoft installs run through the launcher's own CDN path. The client
      // handoff stays available from the game's client button.
      if (store === "ubisoft") {
        return `<button class="btn install${btn}" data-act="epic-install" data-id="${s.appName}" data-store="ubisoft">${icon("download", 14)} ${t("common.install")}</button>`;
      }
      return `<button class="btn install${btn}" data-act="companion-install" data-id="${s.appName}" data-store="${store}">${icon("download", 14)} ${t("common.install")}</button>`;
    }
    // A launcher-managed EA or Ubisoft copy with a newer live build; the
    // install dialog resolves it and starts the update in place.
    if (store === "ea" && s.updateAvailable) {
      return `<button class="btn update${btn}" data-act="companion-install" data-id="${s.appName}" data-store="ea">${icon("download", 14)} ${t("common.update")}</button>`;
    }
    if (store === "ubisoft" && s.updateAvailable) {
      return `<button class="btn update${btn}" data-act="epic-install" data-id="${s.appName}" data-store="ubisoft">${icon("download", 14)} ${t("common.update")}</button>`;
    }
    return `<button class="btn play${btn}" data-act="epic-play" data-id="${s.appName}">${icon("play", 14)} ${t("common.play")}</button>`;
  }
  if (s.appName.startsWith("custom::")) {
    const custom = S.customGames.find((g) => g.id === s.appName);
    const hasExe = Boolean(custom?.exePath && custom.exePath.trim().length > 0);
    if (!hasExe) {
      return `<button class="btn ghost${btn}" data-act="pick-custom-exe-for" data-id="${s.appName}" title="${esc(t("customGames.setExeHint"))}">${icon("folder", 14)} ${esc(t("customGames.setExe"))}</button>`;
    }
    return `<button class="btn play${btn}" data-act="epic-play" data-id="${s.appName}">${icon("play", 14)} ${t("common.play")}</button>`;
  }
  if (s.appName.startsWith("gog::") && hasGogQueued(s.appName)) {
    return `<button class="btn ghost${btn} is-unavailable" disabled title="${t("dl.queued")}">${icon("download", 12)} ${t("dl.queued")}</button>`;
  }
  const resumable = S.epicResumable.get(s.appName);
  if (resumable) {
    const pct = resumable.progress > 0 ? ` %${resumable.progress}` : "";
    const main = `<button class="btn primary${btn}" data-act="dl-resume" data-id="${esc(s.appName)}" title="${esc(t("downloads.resume"))}">${icon("play", 14)} ${t("downloads.resume")}${pct}</button>`;
    if (opts.primaryOnly) return main;
    return `${main}
      <button class="btn danger small" data-act="epic-cancel" data-id="${esc(s.appName)}">${t("common.cancelShort")}</button>`;
  }
  if (isAppDownloading(s.appName)) {
    const p = epicDlProgress(s.appName);
    const label = isAppQueued(s.appName)
      ? t("dl.queued")
      : p !== null
        ? t("common.downloading", { p })
        : t("steam.downloading");
    const main = `<button class="btn primary${btn}" data-view="downloads" data-dlbtn="${s.appName}">${icon("download", 12)} ${label}</button>`;
    if (opts.primaryOnly) return main;
    return `${main}
      <button class="btn danger small" data-act="epic-cancel" data-id="${s.appName}">${t("common.cancelShort")}</button>`;
  }
  if (s.installed) {
    const hasUpdate = s.updateAvailable || S.availableUpdates.has(s.appName) || S.gogUpdates.has(s.appName);
    if (hasUpdate) {
      return `<button class="btn update${btn}" data-act="epic-install" data-id="${s.appName}" title="${t("common.updateDownload")}">${icon("download", 14)} ${t("common.update")}</button>`;
    }
    return `<button class="btn play${btn}" data-act="epic-play" data-id="${s.appName}">${icon("play", 14)} ${t("common.play")}</button>`;
  }
  const g = rawOf(s.appName);
  const partner = getThirdPartyLauncher(g);
  if (requiresThirdPartyLauncher(partner)) {
    return `<button class="btn play${btn}" data-act="epic-play" data-id="${s.appName}" title="${t("common.launchWith", { name: esc(partner!.name) })}">${icon("external", 14)} ${esc(partner!.shortName)}</button>`;
  }
  return `<button class="btn install${btn}" data-act="epic-install" data-id="${s.appName}">${icon("download", 14)} ${t("common.install")}</button>`;
}
