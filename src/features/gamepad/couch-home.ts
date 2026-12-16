/**
 * Full Screen Mode Home: a console landing surface built from shared state.
 *
 * It adds no second library model: games come from the same summaries and
 * recent comparator as the library, apps from the Apps registry and pins, and
 * the download card from the badge arithmetic the shell already uses.
 */

import { allStoreSummaries, canonicalGameTitle, compareLibraryRecent, epicWideArt, libraryPlaytime } from "../../core/selectors";
import { appAvailable, appFor, appLabel, availableApps, pinnedApps, type AppDef } from "../../core/apps";
import { downloadBadgeCounts } from "../../core/download-badge";
import { epicArt, epicArtUrl } from "../../core/game-view";
import { icon } from "../../core/icons";
import {
  cachedImage,
  IMAGE_COVER_WIDTH,
  IMAGE_HERO_WIDTH,
  warmImages,
} from "../../core/picture-cache";
import { recentApps } from "../../core/recent-apps";
import { S } from "../../core/state";
import { esc, fmtPlaytime } from "../../core/utils";
import { t } from "../../i18n";
import type { EpicSummary } from "../../epic";

function appCard(app: AppDef, extraClass = ""): string {
  return `<button type="button" class="couch-home-app${extraClass}" data-view="${esc(app.view)}" data-gp-key="home:app:${esc(app.id)}">
    <span class="couch-home-app-mark">${icon(app.icon, 22)}</span>
    <span class="couch-home-app-name">${esc(appLabel(app))}</span>
  </button>`;
}

function gameCard(game: EpicSummary, index: number): string {
  const meta = game.installed ? t("common.installed") : t("apps.open");
  return `<button type="button" class="couch-home-game" data-act="epic-detail" data-id="${esc(game.appName)}" data-gp-key="home:game:${esc(game.appName)}" aria-label="${esc(game.title)}">
    <span class="couch-home-game-cover">${epicArt(game)}</span>
    <span class="couch-home-game-copy">
      <b>${esc(game.title)}</b>
      <small>${esc(meta)}</small>
    </span>
    <span class="couch-home-game-index tabular-nums">${String(index + 1).padStart(2, "0")}</span>
  </button>`;
}

function heroHtml(game: EpicSummary): string {
  const wide = epicWideArt(game);
  const pt = libraryPlaytime(game);
  const status = game.installed ? t("common.installed") : t("apps.open");
  const playtime = pt.seconds > 0 ? ` · ${fmtPlaytime(pt.seconds)}` : "";
  const primaryAct = game.installed ? "epic-play" : "epic-detail";
  const primaryLabel = game.installed ? t("upscaler.continue") : t("apps.open");
  const heroImgAttrs = wide?.startsWith("http")
    ? ` data-img-url="${esc(wide)}" data-img-width="${IMAGE_HERO_WIDTH}"`
    : "";
  return `<section class="couch-home-hero card">
    ${wide ? `<img class="couch-home-hero-art" src="${esc(cachedImage(wide, IMAGE_HERO_WIDTH))}"${heroImgAttrs} alt="" decoding="async" />` : ""}
    <div class="couch-home-hero-scrim" aria-hidden="true"></div>
    <div class="couch-home-hero-cover">${epicArt(game)}</div>
    <div class="couch-home-hero-copy">
      <span class="couch-home-eyebrow">${esc(t("upscaler.continue"))}</span>
      <h2 class="couch-home-hero-title">${esc(game.title)}</h2>
      <p class="couch-home-hero-meta">${esc(status)}${esc(playtime)}</p>
      <div class="couch-home-hero-actions">
        <button type="button" class="btn primary" data-act="${primaryAct}" data-id="${esc(game.appName)}" data-gp-default data-gp-key="home:hero:${esc(game.appName)}">${icon("play", 15)}<span>${esc(primaryLabel)}</span></button>
        <button type="button" class="btn ghost" data-view="library" data-gp-key="home:library">${icon("layout-grid", 15)}<span>${esc(t("nav.library"))}</span></button>
      </div>
    </div>
  </section>`;
}

function emptyHtml(): string {
  return `<section class="card empty-panel couch-home-empty">
    <span class="empty-panel-mark" aria-hidden="true">${icon("gamepad-2", 28)}</span>
    <h2 class="empty-panel-title">${esc(t("couch.homeEmptyTitle"))}</h2>
    <p class="empty-panel-desc">${esc(t("couch.homeEmptyDesc"))}</p>
    <div class="apps-empty-actions">
      <button type="button" class="btn primary small" data-view="accounts" data-gp-default data-gp-key="home:accounts">${icon("users", 14)}<span>${esc(t("accounts.title"))}</span></button>
      <button type="button" class="btn ghost small" data-act="open-store" data-gp-key="home:store">${icon("store", 14)}<span>${esc(t("nav.store"))}</span></button>
    </div>
  </section>`;
}

export function renderCouchHome(): string {
  const rawGames = allStoreSummaries()
    .filter((game) => !S.hiddenGames.has(game.appName))
    .sort(compareLibraryRecent);
  // The combined library shows one cover per game title; prefer an installed
  // copy over a more recent uninstalled one so a removed copy cannot hide the
  // copy on another store.
  const byTitle = new Map<string, EpicSummary>();
  for (const game of rawGames) {
    if (S.separateCopies) break;
    const key = canonicalGameTitle(game.title) || game.title.toLowerCase();
    const existing = byTitle.get(key);
    if (!existing || (!existing.installed && game.installed)) {
      byTitle.set(key, game);
    }
  }
  const games = S.separateCopies ? rawGames : [...byTitle.values()];
  const installed = games.filter((game) => game.installed);
  const recentGames = (installed.length ? installed : games).slice(0, 10);
  const hero = recentGames[0];
  // Prime hero and shelf art through the shared disk cache so a cold start in
  // Full Screen Home paints cached covers offline without visiting Library.
  const heroArt = hero ? epicWideArt(hero) : null;
  if (heroArt?.startsWith("http")) warmImages([heroArt], IMAGE_HERO_WIDTH);
  const coverUrls = recentGames
    .map((game) => epicArtUrl(game))
    .filter((url): url is string => Boolean(url?.startsWith("http")));
  if (coverUrls.length > 0) warmImages(coverUrls, IMAGE_COVER_WIDTH);

  const pins = pinnedApps()
    .map((id) => appFor(id))
    .filter((app): app is AppDef => app !== undefined && appAvailable(app));
  const pinnedSet = new Set(pins.map((app) => app.id));
  const recent = recentApps().filter((app) => !pinnedSet.has(app.id)).slice(0, 6);
  const suggestions = availableApps().filter((app) => !pinnedSet.has(app.id) && !recent.some((r) => r.id === app.id)).slice(0, 6);
  const counts = downloadBadgeCounts("progress");

  const gamesSection = recentGames.length
    ? `<section class="couch-home-section" aria-label="${esc(t("profile.recentGamesTitle"))}">
        <header class="couch-home-section-head">
          <h2 class="couch-home-section-title">${icon("clock", 17)}<span>${esc(t("profile.recentGamesTitle"))}</span></h2>
          <button type="button" class="couch-home-link" data-view="library" data-gp-key="home:allgames">${esc(t("profile.viewAll"))}</button>
        </header>
        <div class="couch-home-games">${recentGames.map(gameCard).join("")}</div>
      </section>`
    : "";

  const pinnedSection = pins.length
    ? `<section class="couch-home-section" aria-label="${esc(t("nav.pinnedApps"))}">
        <header class="couch-home-section-head">
          <h2 class="couch-home-section-title">${icon("pin", 17)}<span>${esc(t("nav.pinnedApps"))}</span></h2>
          <button type="button" class="couch-home-link" data-view="apps" data-gp-key="home:apps">${esc(t("profile.viewAll"))}</button>
        </header>
        <div class="couch-home-apps">${pins.map((app) => appCard(app, " is-pinned")).join("")}</div>
      </section>`
    : "";

  const appsToShow = recent.length ? recent : suggestions;
  const appsTitle = recent.length ? t("couch.homeRecentApps") : t("nav.apps");
  const appsSection = appsToShow.length
    ? `<section class="couch-home-section" aria-label="${esc(appsTitle)}">
        <header class="couch-home-section-head">
          <h2 class="couch-home-section-title">${icon("package", 17)}<span>${esc(appsTitle)}</span></h2>
          <button type="button" class="couch-home-link" data-view="apps" data-gp-key="home:moreapps">${esc(t("profile.viewAll"))}</button>
        </header>
        <div class="couch-home-apps">${appsToShow.map((app) => appCard(app)).join("")}</div>
      </section>`
    : "";

  const downloadsLine = counts.downloads > 0
    ? `${counts.downloads} ${t("nav.downloads")}`
    : t("couch.homeNoDownloads");
  const updatesLine = counts.updates > 0
    ? t("downloads.updatesReady", { count: counts.updates })
    : "";
  const statusSection = `<section class="couch-home-status">
    <button type="button" class="couch-home-tile" data-view="downloads" data-gp-key="home:downloads">
      <span class="couch-home-tile-icon">${icon("download", 22)}</span>
      <span class="couch-home-tile-copy">
        <b>${esc(t("nav.downloads"))}</b>
        <small>${esc(downloadsLine)}${updatesLine ? ` · ${esc(updatesLine)}` : ""}</small>
      </span>
      <span class="couch-home-tile-arrow">${icon("chevron-right", 18)}</span>
    </button>
    <button type="button" class="couch-home-tile" data-view="apps" data-gp-key="home:apps-tile">
      <span class="couch-home-tile-icon">${icon("package", 22)}</span>
      <span class="couch-home-tile-copy">
        <b>${esc(t("nav.apps"))}</b>
        <small>${esc(t("apps.hint"))}</small>
      </span>
      <span class="couch-home-tile-arrow">${icon("chevron-right", 18)}</span>
    </button>
  </section>`;

  return `<div class="page couch-home-page">
    ${hero ? heroHtml(hero) : emptyHtml()}
    ${gamesSection}
    ${pinnedSection}
    ${appsSection}
    ${statusSection}
  </div>`;
}
