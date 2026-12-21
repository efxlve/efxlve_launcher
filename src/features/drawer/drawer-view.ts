/**
 * Game page: orchestration, header, tab renderers and lazy fetches.
 *
 * The page fills the content area next to the sidebar (it is not a side
 * drawer). Achievements, DLC, screenshots and system requirements are fetched
 * on demand. Pure presentational widgets live in drawer-widgets.ts; the Manage
 * tab lives in features/manage; state lives in S.
 * One primary action. A number already on the page is not repeated. Status
 * color only.
 */

import { invoke } from "@tauri-apps/api/core";
import { collectionMarker, isCollectionIcon } from "../../core/collection-icons";
import { isTauri, NO_DESC } from "../../core/constants";
import { currentLanguage, t } from "../../i18n";
import { gamePageRoot, modalRoot, splitGameHost } from "../../core/dom";
import { wireHorizontalWheelStrips } from "../../core/horizontal-wheel";
import { isGamePinned, syncSidebarGameActive } from "../../core/sidebar-games";

import { achSummaryOf, epicDlProgress, installPathIssue, isAppDownloading, isAppPlatinum, isAppQueued, patchLibraryCardDom, xboxAccessOf, xboxStoreActions } from "../../core/game-view";
import { achGameNotificationsEnabled } from "../../core/ach-game-prefs";
import { hasItchQueued } from "../../core/itch-queue";
import {
  clearStoreSteamAppId,
  setStoreDefinitionSource,
  setStoreSteamAppId,
  storeDefinitionSourceEnabled,
  storeSteamAppIdFor,
} from "../../core/store-achievement-prefs";
import { emptyPanel, emptyState, epicPlatinumIcon, filledTrophy, icon, loadingState, platinumCup, type IconName } from "../../core/icons";
import { modSourceLinks } from "../../core/mod-sources";
import { gameToolLinks } from "../../core/game-tools";
import { updateNavHistoryUi, updatePageHeader } from "../../core/nav";
import { cachedImage, warmImages, IMAGE_COVER_WIDTH, IMAGE_HERO_WIDTH, IMAGE_SHOT_WIDTH } from "../../core/picture-cache";
import { recordSessionSummary, sessionSummaryFor, sessionWhen } from "../../core/session-summary";
import { cachedSteamCover, cachedSteamHero, cachedSteamLogo, isFlatSteamArt, rememberSteamCover, rememberSteamHero, rememberSteamLogo } from "../../core/steam-art-cache";
import { steamLibraryArt, steamNews, steamSetAchievementNotifications, steamWatchRunning, type SteamLibraryArt, type SteamNewsItem } from "../../steam";
import { presenceSync, scheduleRender, updateGamepadHud } from "../../core/render";
import { gameStatusOf, gameStatusOptions, statusMenuHtml, type GameStatus } from "../library/game-status";
import { collectionHasGame } from "../../core/game-collections";
import { canonicalGameTitle, clearWideArtCache, delegatedPrimaryCopy, epicWideArt, gameVersionsOf, isCompanionKey, isCompanionSource, libraryPlaytime, rawOf, sharedOwnerOf, sourceOfKey, storeKeysForTitle, summaryOf } from "../../core/selectors";
import { storeVersionLabel } from "./external-versions";
import { sideCard, sortDrawerCards, type DrawerCardId } from "./side-widgets";
import { storeLogo } from "../store/store-logos";
import { holdStoreForCover } from "../store/store-view";
import { customLogoOf, getLogoLayout, initLogoHeroDrag, logoStyleVars, LOGO_ANCHOR_ORDER } from "../cover/logo-layout";
import { recordLiveCritic, recordLiveSteamDetails, syncUncachedLibraryIgdb } from "../../core/game-ratings";
import { recordLiveHltb } from "../../core/hltb-times";
import { setGameSceneArt } from "../../core/game-scene";
import { S } from "../../core/state";
import type { DrawerTab } from "../../core/types";
import { toast } from "../../core/toast";
import { esc, fmtAchDate, fmtBytes, fmtDecimal1, fmtHours, fmtPlaytime } from "../../core/utils";
import { checkInstallPathState, epicDetectEos, epicEosLogUnlocks, epicGetAchievements, epicGetCritic, epicGetGameDlcs, epicGetGameSettings, epicGetHltb, epicGetSystemRequirements, epicGetWikiAbout, epicPortrait, getAntiCheat, getThirdPartyLauncher, requiresThirdPartyLauncher, type CriticData, type EpicAchievementItem, type EpicAchievementSummary, type EpicAchievementsData, type EpicSummary, type HltbData, type SystemDetailItem, type ThirdPartyLauncherInfo } from "../../epic";
import { gogGetAchievements, gogGetGameDlcs, gogGetSystemRequirements } from "../../gog";
import { loadGogDetails } from "./game-details-cache";
import { hydrateGameCompatCard } from "./game-compat";
import { hydrateProtonDbChip } from "./protondb";
import { hydrateAntiCheatChip } from "./awacy";
import { hydrateDeckChip } from "./deck";
import {
  achievementAnnounceStoreUnlocks,
  achievementCaptureSouvenir,
  steamAchievementProbe,
  steamFindStoreApp,
  steamGetAchievementCommunity,
  steamGetAchievementSource,
  steamGetAchievements,
  steamGetEmulatorAchievements,
  steamGetGameDetails,
  steamSetAchievementSource,
  steamStartEmulatorWatcher,
  steamStopAchievementWatcher,
  steamWriteEmulatorAchievements,
  type AchievementSourceConfig,
  type SteamAchievementProbe,
  type StoreUnlockAnnouncement,
} from "../../steam";

export const steamAchSourceCache = new Map<string, AchievementSourceConfig>();
import { companionAchievements, eaDirectProbe, type EaDirectProbe } from "../../companion";
import { companionStoreId } from "../library/companion-library";
import { xboxServiceNotice } from "../accounts/xbox-service-notice";
import { buildSteamRequirements, steamLanguage } from "./steam-details";

import { invalidateLibraryVisibleCache } from "../library/library-view";
import { markSplitSelection } from "../library/library-split-loader";
import { fetchAndRenderScreenshots, forgetGameScreenshots, renderDrawerScreenshots, renderMomentsStrip } from "../screenshots/screenshots-view";
import { overlayAntiCheatOverride, webAppPageVisible } from "../../core/page-visibility";
import { cachedNotes, notesForScope, onNotesChanged } from "../notes/notes-client";
import { notePreview } from "../notes/markdown";
import { ensureDrawerNotes, renderDrawerNotes } from "../notes/drawer-notes";
import { ensureLegacyAchievementNotes } from "./ach-notes";
import { igdbImage, igdbStatus } from "../../igdb";
import { ageOrgOrder, ensureIgdbOverview, gameGenresFor, igdbAboutSettled, igdbGameFor, igdbTagsFor, renderIgdbCredits, renderIgdbMedia, renderIgdbSimilar } from "./igdb-view";
import { cleanStoreDescription, detectGameMode, getAchTier, getHardwareLabel, heroCloudStatus, rememberCloudSync, renderAchievementSections, renderControllerCard, renderCriticCard, renderGameFeatures, renderHltbCard, renderInstalledCopyFacts, renderLastSessionCompact, renderNextAchievements, renderPinnedAchievements, renderSteamNews } from "./drawer-widgets";
import { pinnedAchievements } from "../../core/achievement-pins";
import { renderRequirementPanel, renderSystemTab, repaintSystemRequirements } from "./system-tab";
import { installDriveLabel } from "./system-check";
import { achievementProgress, achievementStats, estimateRemainingHours, isAchievementUnlocked, nextAchievements, syncAchievementIcon } from "../../core/achievements";
import { storeAchievementAnswer } from "../../core/achievement-answer";
import { applyAchievementEdits, stripAchievementEdits } from "../../core/achievement-edits";
import { achievementSummaryFrom, refreshCachedAchievementSummaries, rememberAchievementSummary } from "../../core/achievement-cache";
import { recordAchievementUnlocks, attachAchievementScreenshot } from "../../core/achievement-history";
import { raGameFor } from "../../core/ra-games";
import { raGameProgress } from "../../retroachievements";
import { renderAchievementDetail } from "./ach-detail";
import { renderAchievementEditorCard } from "./ach-editor";
import { renderRaPanel } from "./ra-panel";
import { renderAchSidePanel } from "./ach-side-panel";
import { renderPowerPyxCard } from "./ach-powerpyx";
import { powerpyxGameGuide } from "../../guides";

/** Per-game evidence that a store title reads achievements from a local emulator. */
const achievementProbeCache = new Map<string, SteamAchievementProbe>();
const achievementProbePending = new Map<string, Promise<SteamAchievementProbe>>();
const emulatorSetupBusy = new Set<string>();
/** Steam AppID of a running store game whose unlocks the native watcher reads. */
const storeEmulatorAppIds = new Map<string, string>();

/** True once the open game page has played its one-shot platinum shine sweep. */
let platShineDone = false;

/** Scrolls a tab into view only when it is clipped (narrow windows). */
export function ensureTabVisible(el: HTMLElement, container: HTMLElement): void {
  const left = el.offsetLeft;
  const right = left + el.offsetWidth;
  if (left < container.scrollLeft) container.scrollLeft = left - 16;
  else if (right > container.scrollLeft + container.clientWidth) container.scrollLeft = right - container.clientWidth + 16;
}

function steamStudioHints(appName: string): string {
  const d = S.steamDetails.get(appName);
  if (!d) return "";
  return [...d.developers, ...d.publishers].join(" ");
}

function partnerFromSteamNotice(notice: string): ThirdPartyLauncherInfo | null {
  const n = notice.trim();
  if (!n) return null;
  const lower = n.toLowerCase();
  if (lower.includes("ea app") || lower.includes("origin") || (/\bea\b/.test(lower) && lower.includes("account"))) {
    return { name: "EA App", type: "ea", shortName: "EA App" };
  }
  if (lower.includes("ubisoft")) {
    return { name: "Ubisoft Connect", type: "ubisoft", shortName: "Ubisoft" };
  }
  if (lower.includes("rockstar")) {
    return { name: "Rockstar Games Launcher", type: "rockstar", shortName: "Rockstar" };
  }
  if (lower.includes("gog")) {
    return { name: "GOG GALAXY", type: "gog", shortName: "GOG" };
  }
  return null;
}

function gamePartner(s: EpicSummary, g: ReturnType<typeof rawOf>): ThirdPartyLauncherInfo | null {
  // Companion games are owned and launched by their own client, so the client
  // itself is the external launcher (features, cloud and meta rows).
  switch (sourceOfKey(s.appName)) {
    case "ea": return { name: "EA App", type: "ea", shortName: "EA App" };
    case "ubisoft": return { name: "Ubisoft Connect", type: "ubisoft", shortName: "Ubisoft" };
    case "xbox": return { name: "Xbox", type: "other", shortName: "Xbox" };
    case "battlenet": return { name: "Battle.net", type: "other", shortName: "Battle.net" };
    case "riot": return { name: "Riot Client", type: "other", shortName: "Riot" };
    case "rockstar": return { name: "Rockstar Games Launcher", type: "rockstar", shortName: "Rockstar" };
    default: break;
  }
  const notice = S.steamDetails.get(s.appName)?.extUserAccountNotice || "";
  return partnerFromSteamNotice(notice) || getThirdPartyLauncher(g, s.originalTitle || s.title, steamStudioHints(s.appName));
}

function gameAntiCheat(s: EpicSummary, g: ReturnType<typeof rawOf>): string | null {
  const named = getAntiCheat(g, s.originalTitle || s.title, s.appName);
  if (named) return named;
  const drm = (S.steamDetails.get(s.appName)?.drmNotice || "").toLowerCase();
  if (drm.includes("easy anti-cheat") || drm.includes("easyanticheat")) return "Easy Anti-Cheat";
  if (drm.includes("battleye")) return "BattlEye";
  const cats = S.steamDetails.get(s.appName)?.categories ?? [];
  if (cats.includes(8)) return "VAC";
  return null;
}

function gameDeveloper(s: EpicSummary, g: ReturnType<typeof rawOf>): string {
  // IGDB knows the studio that made the game; the store catalogs often list the
  // publisher or nothing at all. Their fields stay as the fallback.
  const igdbDev = igdbGameFor(s.appName)?.developer ?? "";
  if (igdbDev) return igdbDev;
  if (s.appName.startsWith("gog::")) {
    return S.gogSummariesMap.get(s.appName.slice(5))?.developer || "";
  }
  const epicDev = g?.metadata?.developer;
  if (typeof epicDev === "string" && epicDev.trim()) return epicDev;
  const d = S.steamDetails.get(s.appName);
  return d?.developers[0] || d?.publishers[0] || "";
}

function gameMetaHtml(s: EpicSummary, partner: ThirdPartyLauncherInfo | null, antiCheat: string | null): string {
  const dev = gameDeveloper(s, rawOf(s.appName));
  // IGDB carries the release year; the store catalog often does not. The PC
  // date wins, so a remaster does not show its console release here.
  const igdb = igdbGameFor(s.appName);
  const year = igdb?.pcReleaseYear ?? igdb?.releaseYear ?? null;
  // The publisher is the developer's stand-in, not a second name: "Grove Street
  // Games · Rockstar Games" reads as two studios, and the line is meant to stay
  // calm. It only shows when nothing else names the maker.
  const publisher = !dev && igdb?.publisher ? igdb.publisher : "";
  // One age rating — the one the user's region reads first. The others stay in
  // its tooltip: a "+3" counter is a database habit, and the reader who wants
  // the rest is the reader who hovers.
  const rated = (igdb?.ageRatings ?? []).filter((rating) => rating.rating);
  const preferred =
    ageOrgOrder()
      .map((org) => rated.find((rating) => rating.organization === org))
      .find((rating) => rating !== undefined) ?? rated[0];
  const labelOf = (rating: { organization: string; rating: string }) =>
    rating.organization ? `${rating.organization} ${rating.rating}` : rating.rating;
  // Wrapped, so the meta line's separator dot stays outside the pill.
  const ageChip = preferred
    ? `<span class="gp-meta-item" title="${esc(rated.map(labelOf).join(" · "))}"><span class="igdb-age-chip">${esc(labelOf(preferred))}</span></span>`
    : "";
  const colTags = renderCollectionTags(s.appName);
  const colChip = `<span id="drawer-col-chips-container" class="gp-hero-tags"${!colTags ? ' style="display:none;"' : ""}>${colTags}</span>`;
  // The personal label sits in the same line, so setting it in the menu has a
  // visible result on the page instead of only inside the closed menu.
  const currentStatus = gameStatusOf(s.appName);
  const statusOption = currentStatus ? gameStatusOptions().find((option) => option.value === currentStatus) : undefined;
  const statusChip = statusOption
    ? `<span class="gp-meta-item" title="${esc(t("status.label"))}">${icon(statusOption.ic, 13)} ${esc(statusOption.label)}</span>`
    : "";
  // The one line under the title: who made it, when, for whom.
  // Everything else about the copy lives in the features card.
  return [
    dev ? `<span>${esc(dev)}</span>` : "",
    publisher ? `<span class="gp-meta-item">${esc(publisher)}</span>` : "",
    year ? `<span class="gp-meta-item">${icon("calendar", 13)} ${year}</span>` : "",
    statusChip,
    colChip,
    ageChip,
    s.appName.startsWith("gog::") ? `<span class="gp-meta-item" title="GOG.COM DRM-Free">${icon("unlock", 13)} DRM-Free</span>` : "",
    S.steamSharedIds.has(s.appName)
      ? `<span class="gp-meta-item" title="${esc(t("drawer.familySharingTip"))}">${icon("users", 13)} ${esc(t("drawer.familySharing"))}</span>`
      : "",
  ].filter(Boolean).join("");
}

/** Who owns cloud saves for this copy, and whether the launcher can observe it. */
function cloudProvider(
  s: EpicSummary,
  partner: ThirdPartyLauncherInfo | null,
): { name: string; external: boolean; tip: string } {
  const source = sourceOfKey(s.appName);
  if (partner?.type === "ea" || source === "ea") {
    return { name: t("feat.eaCloud"), external: true, tip: t("feat.eaCloudTip") };
  }
  if (partner?.type === "ubisoft" || source === "ubisoft") {
    return { name: t("feat.ubiCloud"), external: true, tip: t("feat.ubiCloudTip") };
  }
  if (partner?.type === "rockstar" || source === "rockstar") {
    return {
      name: t("cloud.rockstar"),
      external: true,
      tip: t("feat.partnerCloudTip", { name: "Rockstar Games" }),
    };
  }
  if (source === "steam") {
    return { name: t("feat.steamCloud"), external: true, tip: t("feat.steamCloudTip") };
  }
  if (source === "gog") {
    return { name: t("feat.gogCloud"), external: true, tip: t("feat.gogCloudTip") };
  }
  if (source === "xbox") {
    return {
      name: t("cloud.xbox"),
      external: true,
      tip: t("cloud.externalTip", { provider: t("cloud.xbox") }),
    };
  }
  if (source === "battlenet") {
    return {
      name: t("cloud.battlenet"),
      external: true,
      tip: t("cloud.externalTip", { provider: t("cloud.battlenet") }),
    };
  }
  if (source === "riot") {
    return {
      name: t("cloud.riot"),
      external: true,
      tip: t("cloud.externalTip", { provider: t("cloud.riot") }),
    };
  }
  if (partner) {
    const name = t("feat.partnerCloud", { name: partner.name });
    return {
      name,
      external: true,
      tip: t("feat.partnerCloudTip", { name: partner.name }),
    };
  }
  if (source === "epic") return { name: t("cloud.epic"), external: false, tip: "" };
  if (source === "amazon") return { name: t("cloud.amazon"), external: false, tip: "" };
  return { name: "", external: false, tip: "" };
}

function cloudWidgetBody(s: EpicSummary, partner: ThirdPartyLauncherInfo | null): string {
  const g = rawOf(s.appName);
  const status = heroCloudStatus(s, g, partner, S.loadedRequirements.get(s.appName));
  const provider = cloudProvider(s, partner);
  let main = status.label;
  let note = status.tooltip;
  if (provider.external) {
    // Keep the provider itself as the headline; the note explains ownership
    // without repeating the name in a sentence above it.
    main = provider.name;
    note = provider.tip;
  } else {
    if (main === "—") {
      main = t("feat.localSave");
      note = t("feat.localSaveTip");
    } else if (!status.synced && status.label === t("drawer.cloudNotSynced")) {
      main = `${provider.name} · ${status.label}`;
    }
  }
  return `<div class="gp-cloud-main${status.synced ? " ok" : ""}${provider.external ? " is-provider" : ""}">${icon("cloud", 16)}<span>${esc(main)}</span></div>
    <p class="gp-cloud-note">${esc(note)}</p>`;
}

export function renderGameHeaderMeta(
  s: EpicSummary,
  partner: ThirdPartyLauncherInfo | null = null,
): string {
  const g = rawOf(s.appName);
  const status = heroCloudStatus(s, g, partner, S.loadedRequirements.get(s.appName));
  const provider = cloudProvider(s, partner);
  let cloudMain = status.label;
  let cloudNote = status.tooltip;
  if (provider.external) {
    cloudMain = provider.name;
    cloudNote = provider.tip;
  } else {
    if (cloudMain === "—") {
      cloudMain = t("feat.localSave");
      cloudNote = t("feat.localSaveTip");
    } else if (!status.synced && status.label === t("drawer.cloudNotSynced")) {
      cloudMain = `${provider.name} · ${status.label}`;
    }
  }

  const pt = S.playtimeMap.get(s.appName);
  const playtimeStr = pt?.total_seconds ? fmtPlaytime(pt.total_seconds) : "—";
  const lastPlayed = pt?.last_played_timestamp
    ? new Date(pt.last_played_timestamp * 1000).toLocaleDateString(currentLanguage(), {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : "";
  const timeTooltip = lastPlayed
    ? `${t("drawer.editPlaytime")} · ${t("drawer.lastPlayed", { date: lastPlayed })}`
    : t("drawer.editPlaytime");

  const summary = sessionSummaryFor(s.appName);
  let sessionLabel = t("drawer.lastPlayedLabel");
  let sessionVal = "";
  let sessionTooltip = "";

  if (summary) {
    sessionLabel = t("drawer.lastSession");
    const when = sessionWhen(summary.at);
    const whenText =
      when.unit === "minutes"
        ? t("time.minutesAgo", { n: when.n })
        : when.unit === "hours"
          ? t("time.hoursAgo", { n: when.n })
          : t("time.daysAgo", { n: when.n });
    sessionVal = `${fmtPlaytime(summary.seconds)} · ${whenText}`;
    sessionTooltip = t("drawer.lastSession");
  } else if (lastPlayed) {
    sessionLabel = t("drawer.lastPlayedLabel");
    sessionVal = lastPlayed;
    sessionTooltip = lastPlayed;
  } else {
    sessionLabel = t("drawer.lastPlayedLabel");
    sessionVal = "—";
    sessionTooltip = t(pt?.total_seconds ? "playtime.noSession" : "playtime.notPlayedYet");
  }

  const isSynced = Boolean(status.synced);

  return `
    <div class="gp-bar-meta-group">
      <div class="gp-bar-meta-item gp-bar-meta-cloud" title="${esc(cloudNote)}">
        <div class="gp-bar-meta-icon${isSynced ? " is-synced" : ""}">
          ${icon("cloud", 14)}
        </div>
        <div class="gp-bar-meta-text">
          <span class="gp-bar-meta-label">${t("drawer.cloudTitle")}</span>
          <span class="gp-bar-meta-val">${esc(cloudMain)}</span>
        </div>
      </div>
      <div class="gp-bar-meta-sep" aria-hidden="true"></div>
      <div class="gp-bar-meta-item gp-bar-meta-time is-clickable" data-act="open-edit-playtime" data-id="${s.appName}" title="${esc(timeTooltip)}">
        <div class="gp-bar-meta-icon">
          ${icon("clock", 14)}
        </div>
        <div class="gp-bar-meta-text">
          <span class="gp-bar-meta-label">${t("drawer.statTime")}</span>
          <span class="gp-bar-meta-val" id="drawer-stat-playtime">${esc(playtimeStr)}</span>
        </div>
      </div>
      <div class="gp-bar-meta-sep" aria-hidden="true"></div>
      <div class="gp-bar-meta-item gp-bar-meta-session" title="${esc(sessionTooltip)}">
        <div class="gp-bar-meta-icon">
          ${icon("calendar", 14)}
        </div>
        <div class="gp-bar-meta-text">
          <span class="gp-bar-meta-label">${esc(sessionLabel)}</span>
          <span class="gp-bar-meta-val" id="drawer-stat-last-activity">${esc(sessionVal)}</span>
        </div>
      </div>
    </div>`;
}

export function paintGameHeaderMeta(
  s: EpicSummary,
  partner: ThirdPartyLauncherInfo | null = null,
): void {
  const host = document.querySelector(".gp-bar-right");
  if (!host) return;
  host.innerHTML = renderGameHeaderMeta(s, partner ?? gamePartner(s, rawOf(s.appName)));
}

function paintGameCloud(s: EpicSummary): void {
  const partner = gamePartner(s, rawOf(s.appName));
  paintGameHeaderMeta(s, partner);
  const host = document.getElementById("gp-cloud-widget-body");
  if (host) host.innerHTML = cloudWidgetBody(s, partner);
}

/** Repaints the cloud card after a sync/decision elsewhere on the page. */
export function repaintCloudWidget(appName: string): void {
  if (S.currentModalAppName !== appName) return;
  const s = summaryOf(appName);
  if (s) paintGameCloud(s);
}

const cloudStampAsked = new Set<string>();

/** Loads last-sync once so the hero CLOUD chip is a real status, not a guess. */
function ensureCloudSyncStamp(s: EpicSummary): void {
  const appName = s.appName;
  if (cloudStampAsked.has(appName)) return;
  if (appName.startsWith("gog::") || appName.startsWith("steam::") || !s.installed) {
    cloudStampAsked.add(appName);
    return;
  }
  cloudStampAsked.add(appName);
  void epicGetGameSettings(appName)
    .then((st) => {
      if (st.lastCloudSync) {
        rememberCloudSync(appName, st.lastCloudSync);
        if (S.activeManageSettings?.appName === appName) {
          S.activeManageSettings.lastCloudSync = st.lastCloudSync;
        }
      }
      if (S.currentModalAppName === appName) paintGameCloud(s);
    })
    .catch(() => {});
}

function mergeSteamCritic(data: CriticData, appName: string): CriticData {
  // Any store, not just Steam: the store-page lookup that fills this map runs for
  // every game (the specs need it), so an Epic title can carry a Metacritic score
  // it would otherwise never show.
  const details = S.steamDetails.get(appName);
  if (!details?.metacriticScore) return data;
  // Steam's own block is per app id, so it beats the wiki lookup — that one can
  // land on an older game with the same name (that is how "Marvel's Spider-Man
  // 2" picked up a 42 from the 2004 game).
  return {
    ...data,
    supported: true,
    metacritic_score: details.metacriticScore,
    metacritic_url: details.metacriticUrl || data.metacritic_url,
  };
}

/** Release year for the lookups: the summary's, or the Steam store date. */
export function gameReleaseYear(s: EpicSummary): number | null {
  if (s.releaseYear) return s.releaseYear;
  const match = /(19|20)\d{2}/.exec(S.steamDetails.get(s.appName)?.releaseDate ?? "");
  return match ? Number(match[0]) : null;
}

export function paintGameMeta(s: EpicSummary): void {
  const el = document.getElementById("gp-meta");
  if (!el) return;
  const g = rawOf(s.appName);
  el.innerHTML = gameMetaHtml(s, gamePartner(s, g), gameAntiCheat(s, g));
}

/// Detects whether an Epic copy bundles the EOS SDK, once per game (result
/// cached). EOS is Epic's own overlay; scanning Steam or GOG copies would only
/// surface a row that does not apply to them.
function ensureEosSupport(appName: string): void {
  if (sourceOfKey(appName) !== "epic" || appName.startsWith("custom::")) return;
  const s = summaryOf(appName);
  if (!isTauri || !s?.installed || !s.installPath || S.eosSupportMap.has(appName)) return;
  S.eosSupportMap.set(appName, false);
  void epicDetectEos(s.installPath)
    .then((has) => {
      S.eosSupportMap.set(appName, has);
      if (has) repaintCopyFacts(appName);
    })
    .catch(() => {});
}

/** One folder check per drawer visit. A failed check is repeated next time so
 *  a drive that was plugged back in recovers without restarting the app. */
const copyHealthPending = new Set<string>();

export function ensureCopyHealth(appName: string): void {
  const s = summaryOf(appName);
  if (!isTauri || !s?.installed || !s.installPath) return;
  if (S.copyPathStates.get(appName)?.state === "ok" || copyHealthPending.has(appName)) return;
  copyHealthPending.add(appName);
  const path = s.installPath;
  void checkInstallPathState(path)
    .then((state) => {
      S.copyPathStates.set(appName, state);
      patchLibraryCardDom(appName);
      repaintCopyFacts(appName);
      repaintDrawerActions(appName);
    })
    .catch(() => {})
    .finally(() => copyHealthPending.delete(appName));
}

/** The EOS row and the copy-health warning live in the "this copy" card. */
function repaintCopyFacts(appName: string): void {
  if (S.currentModalAppName !== appName) return;
  const s = summaryOf(appName);
  const host = document.getElementById("sys-copy-body");
  if (!s || !host) return;
  host.innerHTML = renderInstalledCopyFacts(
    s,
    gamePartner(s, rawOf(appName)),
    S.copyPathStates.get(appName),
    installDriveLabel(s.installPath),
  );
}

/** Repaints the action row and its More menu for another module. */
export function repaintGameActions(appName: string): void {
  repaintDrawerActions(appName);
}

/** Updates the primary download button's percentage on the open game page. */
export function patchGameDownloadButton(appName: string, percent: number): boolean {
  if (S.currentModalAppName !== appName) return false;
  const button = gamePageRoot().querySelector<HTMLElement>(
    `.gp-actions [data-dlbtn="${appName}"]`,
  );
  if (!button) return false;
  button.innerHTML = `${icon("download", 16)} ${esc(t("common.downloading", { p: percent }))}`;
  return true;
}

/** Repaints only the drawer action row after the copy-health answer. */
function repaintDrawerActions(appName: string): void {
  if (S.currentModalAppName !== appName) return;
  const s = summaryOf(appName);
  const host = document.querySelector<HTMLElement>(".gp-actions");
  if (!s || !host) return;
  host.innerHTML = actionsHtml(s, gamePartner(s, rawOf(appName)));
}

/** A copy on a missing drive/folder cannot play; the System tab says why. */
function unavailableAction(): string {
  return `<button class="btn danger lg is-unavailable" disabled title="${esc(t("sys.copyHealthTip"))}">${icon("alert-triangle", 16)} ${t("lib.copyMissing")}</button>`;
}

function primaryAction(s: EpicSummary, p: number | null, partner: ThirdPartyLauncherInfo | null): string {
  if (isAppQueued(s.appName)) {
    return `<button class="btn primary lg" data-view="downloads" data-dlbtn="${s.appName}">${icon("download", 16)} ${t("dl.queued")}</button>`;
  }
  if (p !== null) {
    return `<button class="btn primary lg" data-view="downloads" data-dlbtn="${s.appName}">${icon("download", 16)} ${t("common.downloading", { p })}</button>`;
  }
  if (isAppDownloading(s.appName)) {
    return `<button class="btn primary lg" data-view="downloads" data-dlbtn="${s.appName}">${icon("download", 16)} ${t("steam.downloading")}</button>`;
  }
  if (S.runningGames.has(s.appName)) {
    return s.appName.startsWith("itch::")
      ? `<button class="btn stop lg" data-act="itch-stop" data-id="${esc(s.appName.slice(6))}">${icon("x", 16)} ${t("common.stop")}</button>`
      : `<button class="btn stop lg" data-act="epic-stop" data-id="${s.appName}">${icon("x", 16)} ${t("common.stop")}</button>`;
  }
  if (installPathIssue(s)) return unavailableAction();
  // Amazon Games: installed and launched by the launcher through Nile.
  if (s.appName.startsWith("amazon::")) {
    const amazonId = s.appName.slice(8);
    const progress = S.amazonProgress.get(s.appName);
    if (progress) {
      return `<button class="btn primary lg" data-view="accounts" data-amazon-btn="${s.appName}" data-dlbtn="${s.appName}">${icon("download", 16)} ${t("common.downloading", { p: Math.round(progress.percent) })}</button>`;
    }
    if (!s.installed) {
      return `<button class="btn install lg" data-act="amazon-install" data-id="${esc(amazonId)}">${icon("download", 16)} ${t("common.install")}</button>`;
    }
    if (s.updateAvailable) {
      return `<button class="btn update lg" data-act="amazon-install" data-id="${esc(amazonId)}">${icon("download", 16)} ${t("common.update")}</button>`;
    }
    return `<button class="btn play lg" data-act="amazon-play" data-id="${esc(amazonId)}">${icon("play", 16)} ${t("common.play")}</button>`;
  }
  // itch.io: installed and launched by the launcher through butlerd.
  if (s.appName.startsWith("itch::")) {
    const itchId = s.appName.slice(6);
    const progress = S.itchProgress.get(s.appName);
    if (progress && !progress.done) {
      return `<button class="btn primary lg" data-act="itch-cancel" data-dlbtn="${esc(s.appName)}">${icon("download", 16)} ${t("common.downloading", { p: Math.round(progress.percent) })}</button>`;
    }
    if (hasItchQueued(Number(itchId))) {
      return `<button class="btn primary lg" data-view="downloads">${icon("download", 16)} ${t("dl.queued")}</button>`;
    }
    if (!s.installed) {
      return `<button class="btn install lg" data-act="itch-install" data-id="${esc(itchId)}">${icon("download", 16)} ${t("common.install")}</button>`;
    }
    if (s.updateAvailable) {
      return `<button class="btn update lg" data-act="itch-update" data-id="${esc(itchId)}">${icon("download", 16)} ${t("common.update")}</button>`;
    }
    return `<button class="btn play lg" data-act="itch-play" data-id="${esc(itchId)}">${icon("play", 16)} ${t("common.play")}</button>`;
  }
  if (isCompanionApp(s.appName)) {
    return s.installed
      ? `<button class="btn play lg" data-act="epic-play" data-id="${s.appName}">${icon("play", 16)} ${t("common.play")}</button>`
      : `<button class="btn install lg" data-act="epic-play" data-id="${s.appName}">${icon("download", 16)} ${t("common.install")}</button>`;
  }
  if (s.appName.startsWith("custom::")) {
    const custom = S.customGames.find((g) => g.id === s.appName);
    const hasExe = Boolean(custom?.exePath && custom.exePath.trim().length > 0);
    if (!hasExe) {
      return `<button class="btn ghost lg" data-act="pick-custom-exe-for" data-id="${s.appName}" title="${esc(t("customGames.setExeHint"))}">${icon("folder", 16)} ${esc(t("customGames.setExe"))}</button>`;
    }
    return `<button class="btn play lg" data-act="epic-play" data-id="${s.appName}">${icon("play", 16)} ${t("common.play")}</button>`;
  }
  if (s.installed) {
    return s.updateAvailable || S.availableUpdates.has(s.appName)
      ? `<button class="btn update lg" data-act="epic-install" data-id="${s.appName}">${icon("download", 16)} ${t("common.update")}</button>`
      : `<button class="btn play lg" data-act="epic-play" data-id="${s.appName}">${icon("play", 16)} ${t("common.play")}</button>`;
  }
  return requiresThirdPartyLauncher(partner)
    ? `<button class="btn play lg" data-act="epic-play" data-id="${s.appName}">${icon("external", 16)} ${t("drawer.launchInstallWith", { name: esc(partner!.name) })}</button>`
    : `<button class="btn install lg" data-act="epic-install" data-id="${s.appName}">${icon("download", 16)} ${t("common.install")}</button>`;
}

/** Store chip in the action row. A dropdown when the game is owned on several stores. */
function sourceChipHtml(appName: string): string {
  const versions = gameVersionsOf(appName);
  const activeSource = versions.find((v) => v.appName === appName)?.source ?? sourceOfKey(appName);
  const label = storeVersionLabel(activeSource);
  const mark = `${storeLogo(activeSource, 18)}<span>${esc(label)}</span>`;
  if (versions.length < 2) {
    return `<div class="gp-source static" title="${esc(`${t("lib.storeBy")} ${label}`)}">${mark}</div>`;
  }
  const row = (v: (typeof versions)[number]): string => {
    const name = storeVersionLabel(v.source);
    const active = v.appName === appName;
    return `<button type="button" class="gp-store-row ${active ? "selected" : ""}" role="option" aria-selected="${active}" data-act="switch-drawer-version" data-id="${esc(v.appName)}">
      ${storeLogo(v.source, 28)}
      <span class="gp-store-text"><span class="gp-store-name">${name}</span><span class="gp-store-sub ${v.installed ? "ok" : ""}">${esc(v.installed ? t("common.installed") : t("common.notInstalled"))}</span></span>
      <span class="gp-store-trail">${active ? icon("check", 14) : ""}</span>
    </button>`;
  };
  return `<div class="gp-version-dropdown">
      <button type="button" class="gp-source gp-version-trigger" data-act="toggle-version-dropdown" aria-haspopup="listbox" aria-expanded="${S.isVersionDropdownOpen}" title="${esc(`${t("lib.storeBy")} ${label}`)}">
        ${mark}${icon("chevron-down", 13)}
      </button>
      <div id="version-dropdown-menu" class="gp-version-menu ${S.isVersionDropdownOpen ? "show" : ""}" role="listbox">
        ${versions.map(row).join("")}
      </div>
    </div>`;
}

/**
 * Games whose store data the launcher reads per game: the companion clients
 * (EA, Ubisoft, Xbox, Battle.net, Riot) and Amazon Games, which resolves its
 * store text and specs through the same Steam lookup.
 */
export function isCompanionApp(appName: string): boolean {
  return isCompanionKey(appName) || appName.startsWith("amazon::");
}

/** Epic app names whose achievement list is read from Ubisoft Connect. */
const ubiAchSource = new Set<string>();
/** Epic app names whose achievement list is read from EA App. */
const eaAchSource = new Set<string>();
/** Epic app names whose achievement list is read from Rockstar Games. */
const rockstarAchSource = new Set<string>();

/** The Ubisoft copy of an Epic title, matched by canonical name. */
function ubisoftCompanionFor(s: EpicSummary): import("../../core/types").LibraryItem | undefined {
  const canon = canonicalGameTitle(s.originalTitle || s.title);
  if (!canon) return undefined;
  return S.companionSummaries.find((g) => g.source === "ubisoft" && canonicalGameTitle(g.title) === canon);
}

/** The EA copy of a primary-store title, matched by the linked key or name. */
function eaCompanionFor(s: EpicSummary): import("../../core/types").LibraryItem | undefined {
  const linked = S.epicEaSource.get(s.appName);
  if (linked) {
    const exact = S.companionSummaries.find((g) => g.key === linked);
    if (exact) return exact;
  }
  const canon = canonicalGameTitle(s.originalTitle || s.title);
  if (!canon) return undefined;
  return S.companionSummaries.find((g) => g.source === "ea" && canonicalGameTitle(g.title) === canon);
}

/** Rockstar catalog id/title for a primary-store copy with no achievement set. */
function rockstarAchTarget(s: EpicSummary): { id: string; title: string } | null {
  const canon = canonicalGameTitle(s.originalTitle || s.title);
  const copy = canon
    ? S.companionSummaries.find((g) => g.source === "rockstar" && canonicalGameTitle(g.title) === canon)
    : undefined;
  if (copy) return { id: copy.id, title: copy.title };
  const linked = S.companionStatus.some((row) => row.store === "rockstar" && row.linked);
  return linked ? { id: "", title: s.originalTitle || s.title } : null;
}

/**
 * The actions that do not belong in the row: managing collections, the store
 * page, the partner client's own window, and the cover picker. The row keeps the
 * play button, the store picker, Manage, the heart and this.
 */

function moreMenuHtml(s: EpicSummary, partner: ThirdPartyLauncherInfo | null): string {
  const open = S.isGameMoreMenuOpen;
  const companion = isCompanionApp(s.appName);
  // A custom entry has no storefront to open; its art comes from the same
  // cover picker, so only the store row is dropped. Amazon Games has no public
  // product page either, so the row would be a dead click.
  const custom = s.appName.startsWith("custom::");
  const amazon = s.appName.startsWith("amazon::");
  const storeTitle = t(
    s.appName.startsWith("gog::")
      ? "drawer.storeTitleGog"
      : s.appName.startsWith("steam::")
        ? "drawer.storeTitleSteam"
        : companion
          ? "ctx.storePage"
          : "drawer.storeTitle",
  );
  const clientItem = companion
    ? `<button type="button" class="ctx-item" role="menuitem" data-act="companion-open" data-id="${esc(sourceOfKey(s.appName))}">${icon("gamepad-2", 15)} <span>${t("accounts.openClient")}</span></button>`
    : "";
  const storeItem = custom || amazon
    ? ""
    : `<button type="button" class="ctx-item" role="menuitem" data-act="epic-store-page" data-id="${esc(s.appName)}">${icon("external", 15)} <span>${storeTitle}</span></button>`;
  const pinned = isGamePinned(s.appName);
  const pinItem = s.installed || pinned
    ? `<button type="button" class="ctx-item" role="menuitem" data-act="toggle-pinned-game" data-id="${esc(s.appName)}" aria-pressed="${pinned}">${icon("pin", 15)} <span>${t(pinned ? "sidebar.unpinGame" : "sidebar.pinGame")}</span></button>`
    : "";
  return `
    <div class="gp-more-wrap">
      <button class="btn ghost lg icon-only gp-more-btn${open ? " active" : ""}" data-act="game-more-menu" data-id="${esc(s.appName)}" title="${esc(t("drawer.moreActions"))}" aria-haspopup="menu" aria-expanded="${open ? "true" : "false"}">${icon("dots", 16)}</button>
      <div id="game-more-menu" class="gp-more-menu${open ? " show" : ""}" role="menu">
        <button type="button" class="ctx-item" role="menuitem" data-act="manage-game-collections" data-id="${esc(s.appName)}">${icon("layers", 15)} <span>${t("drawer.collection")}</span></button>
        ${pinItem}
        ${statusMenuHtml(s.appName)}
        <div class="gp-more-sep"></div>
        ${storeItem}
        ${clientItem}
        ${storeItem || clientItem ? `<div class="gp-more-sep"></div>` : ""}
        <button type="button" class="ctx-item" role="menuitem" data-act="open-match-modal" data-id="${esc(s.appName)}">${icon("search", 15)} <span>${t("drawer.matchMetadata")}</span></button>
        <button type="button" class="ctx-item" role="menuitem" data-act="open-custom-cover" data-target="cover" data-id="${esc(s.appName)}">${icon("image", 15)} <span>${t("manage.coverChange")}</span></button>
      </div>
    </div>`;
}

/** Wires hover and click interaction on the game page More menu's status submenu with a grace buffer. */
export function wireDrawerSubmenu(menuEl: HTMLElement): void {
  const wrap = menuEl.querySelector<HTMLElement>(".ctx-submenu-wrap");
  if (!wrap || wrap.dataset.wired === "true") return;
  wrap.dataset.wired = "true";

  const sub = wrap.querySelector<HTMLElement>(".ctx-submenu");
  const trigger = wrap.querySelector<HTMLElement>(".ctx-submenu-trigger");
  if (!sub || !trigger) return;

  let timer: number | null = null;
  const cancel = (): void => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };
  const close = (): void => {
    cancel();
    timer = window.setTimeout(() => {
      wrap.classList.remove("open");
      trigger.setAttribute("aria-expanded", "false");
    }, 200);
  };
  const open = (): void => {
    cancel();
    wrap.classList.add("open");
    trigger.setAttribute("aria-expanded", "true");
  };

  trigger.addEventListener("mouseenter", open);
  trigger.addEventListener("mouseleave", close);
  sub.addEventListener("mouseenter", cancel);
  sub.addEventListener("mouseleave", close);

  trigger.addEventListener("click", () => {
    if (wrap.classList.contains("open")) {
      wrap.classList.remove("open");
      trigger.setAttribute("aria-expanded", "false");
    } else {
      open();
    }
  });

  menuEl.querySelectorAll(".ctx-item:not(.ctx-submenu-trigger)").forEach((item) => {
    item.addEventListener("mouseenter", () => {
      cancel();
      wrap.classList.remove("open");
      trigger.setAttribute("aria-expanded", "false");
    });
  });
}

/** Primary action + favorite/store/cancel buttons (re-rendered on state changes). */
function actionsHtml(s: EpicSummary, partner: ThirdPartyLauncherInfo | null): string {
  const faved = S.epicFav.has(s.appName);
  const isGog = s.appName.startsWith("gog::");
  const storeTitle = t(isGog ? "drawer.storeTitleGog" : "drawer.storeTitle");

  // Games from another saved account cannot be installed or managed with the
  // active one, so the action bar offers the one-click account switch instead.
  const sharedOwner = sharedOwnerOf(s.appName);
  if (sharedOwner) {
    return `
      <button class="btn primary lg" data-act="shared-switch" data-id="${sharedOwner.ownerKey}" title="${t("shared.detailNote", { name: esc(sharedOwner.ownerName) })}">${icon("arrow-left-right", 16)} ${t("shared.switchTo", { name: esc(sharedOwner.ownerName) })}</button>
      <button class="btn ghost lg icon-only ${faved ? "faved" : ""}" data-act="epic-fav" data-id="${s.appName}" title="${t("drawer.favTitle")}">${icon("heart", 16)}</button>
      ${moreMenuHtml(s, partner)}
      ${sourceChipHtml(s.appName)}`;
  }

  // Amazon Games: the launcher owns install, update and launch.
  if (s.appName.startsWith("amazon::")) {
    const amazonId = s.appName.slice(8);
    const progress = S.amazonProgress.get(s.appName);
    const primary = isAppQueued(s.appName)
      ? `<button class="btn primary lg" data-view="downloads" data-dlbtn="${s.appName}">${icon("download", 16)} ${t("dl.queued")}</button>`
      : progress
      ? `<button class="btn primary lg" data-view="accounts" data-amazon-btn="${s.appName}" data-dlbtn="${s.appName}">${icon("download", 16)} ${t("common.downloading", { p: Math.round(progress.percent) })}</button>`
      : !s.installed
        ? `<button class="btn install lg" data-act="amazon-install" data-id="${esc(amazonId)}">${icon("download", 16)} ${t("common.install")}</button>`
        : s.updateAvailable
          ? `<button class="btn update lg" data-act="amazon-install" data-id="${esc(amazonId)}">${icon("download", 16)} ${t("common.update")}</button>`
          : `<button class="btn play lg" data-act="amazon-play" data-id="${esc(amazonId)}">${icon("play", 16)} ${t("common.play")}</button>`;
    return `${primary}
      <button class="btn ghost lg" data-act="manage-game" data-id="${s.appName}">${icon("settings", 16)} ${t("drawer.manage")}</button>
      <button class="btn ghost lg icon-only ${faved ? "faved" : ""}" data-act="epic-fav" data-id="${s.appName}" title="${t("drawer.favTitle")}">${icon("heart", 16)}</button>
      ${moreMenuHtml(s, partner)}
      ${sourceChipHtml(s.appName)}`;
  }

  // itch.io: the launcher owns install, update and launch through butlerd.
  if (s.appName.startsWith("itch::")) {
    const itchId = s.appName.slice(6);
    const progress = S.itchProgress.get(s.appName);
    const primary = progress && !progress.done
      ? `<button class="btn primary lg" data-act="itch-cancel" data-dlbtn="${esc(s.appName)}">${icon("download", 16)} ${t("common.downloading", { p: Math.round(progress.percent) })}</button>`
      : hasItchQueued(Number(itchId))
        ? `<button class="btn primary lg" data-view="downloads">${icon("download", 16)} ${t("dl.queued")}</button>`
        : S.runningGames.has(s.appName)
        ? `<button class="btn stop lg" data-act="itch-stop" data-id="${esc(itchId)}">${icon("x", 16)} ${t("common.stop")}</button>`
        : !s.installed
          ? `<button class="btn install lg" data-act="itch-install" data-id="${esc(itchId)}">${icon("download", 16)} ${t("common.install")}</button>`
          : s.updateAvailable
            ? `<button class="btn update lg" data-act="itch-update" data-id="${esc(itchId)}">${icon("download", 16)} ${t("common.update")}</button>`
            : `<button class="btn play lg" data-act="itch-play" data-id="${esc(itchId)}">${icon("play", 16)} ${t("common.play")}</button>`;
    return `${primary}
      <button class="btn ghost lg" data-act="manage-game" data-id="${s.appName}">${icon("settings", 16)} ${t("drawer.manage")}</button>
      <button class="btn ghost lg icon-only ${faved ? "faved" : ""}" data-act="epic-fav" data-id="${s.appName}" title="${t("drawer.favTitle")}">${icon("heart", 16)}</button>
      ${moreMenuHtml(s, partner)}
      ${sourceChipHtml(s.appName)}`;
  }

  if (s.appName.startsWith("custom::")) {
    const custom = S.customGames.find((g) => g.id === s.appName);
    const hasExe = Boolean(custom?.exePath && custom.exePath.trim().length > 0);
    const primary = S.runningGames.has(s.appName)
      ? `<button class="btn stop lg" data-act="epic-stop" data-id="${s.appName}">${icon("x", 16)} ${t("common.stop")}</button>`
      : !hasExe
        ? `<button class="btn ghost lg" data-act="pick-custom-exe-for" data-id="${s.appName}" title="${esc(t("customGames.setExeHint"))}">${icon("folder", 16)} ${esc(t("customGames.setExe"))}</button>`
        : `<button class="btn play lg" data-act="epic-play" data-id="${s.appName}">${icon("play", 16)} ${t("common.play")}</button>`;
    return `${primary}
      <button class="btn ghost lg icon-only ${faved ? "faved" : ""}" data-act="epic-fav" data-id="${s.appName}" title="${t("drawer.favTitle")}">${icon("heart", 16)}</button>
      <button class="btn ghost lg icon-only" data-act="edit-custom-game" data-id="${s.appName}" title="${esc(t("common.edit"))}">${icon("edit", 16)}</button>
      <button class="btn ghost lg danger" data-act="custom-game-remove" data-id="${s.appName}" title="${esc(t("customGames.delete"))}">${icon("trash", 16)} ${esc(t("customGames.delete"))}</button>
      ${moreMenuHtml(s, partner)}
      ${sourceChipHtml(s.appName)}`;
  }

  // Companion games stay inside their client: install, uninstall and play all
  // go through that client's protocol handlers. Ubisoft is the exception: the
  // launcher owns its CDN install, so the primary button starts that path.
  if (isCompanionApp(s.appName)) {
    const store = sourceOfKey(s.appName);
    const ubiKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");
    const directProductId = (() => {
      if (store !== "ubisoft") return 0;
      for (const productId of S.ubiDirectInstalling) {
        if (S.ubiDirectApps[productId]?.appName === s.appName) return productId;
      }
      const stored = Number(companionStoreId(s.appName));
      if (stored > 0 && S.ubiDirectInstalling.has(stored)) return stored;
      const rawId = Number(s.appName.slice("ubisoft::".length));
      if (rawId > 0 && S.ubiDirectInstalling.has(rawId)) return rawId;
      const hit = S.ubiDirect?.games.find((game) => ubiKey(game.name) === ubiKey(s.originalTitle || s.title));
      return hit && S.ubiDirectInstalling.has(hit.productId) ? hit.productId : 0;
    })();
    const directProgress = directProductId ? S.ubiDirectProgress[directProductId] : undefined;
    // Xbox titles the Store library does not own offer a purchase or a new
    // Game Pass subscription instead of a download the licence would refuse.
    const storePrimary = store === "xbox" ? xboxStoreActions(s, "lg") : null;
    const xboxWaiting = store === "xbox" && S.xboxWaiting.has(s.appName.slice(6))
      ? `<button class="btn primary lg" data-act="xbox-install-cancel" data-id="${esc(s.appName.slice(6))}" title="${esc(t("xbox.installWaitingHint"))}">${icon("download", 16)} ${t("xbox.installWaiting")}</button>`
      : null;
    const normalPrimary = directProgress
      ? `<button class="btn primary lg" data-act="ubi-direct-open" data-ubi-direct-btn="${directProductId}">${icon("download", 16)} ${t("common.downloading", { p: Math.min(100, Math.round((directProgress.doneBytes / Math.max(1, directProgress.totalBytes)) * 100)) })}</button>`
      : store === "ea" && s.updateAvailable
        // A launcher-managed EA install has a newer live build; the install
        // dialog resolves it and starts the update in place.
        ? `<button class="btn update lg" data-act="companion-install" data-id="${s.appName}" data-store="ea">${icon("download", 16)} ${t("common.update")}</button>`
        : store === "ubisoft" && s.updateAvailable
          ? `<button class="btn update lg" data-act="epic-install" data-id="${s.appName}" data-store="ubisoft">${icon("download", 16)} ${t("common.update")}</button>`
          : s.installed
          ? `<button class="btn play lg" data-act="epic-play" data-id="${s.appName}">${icon("play", 16)} ${t("common.play")}</button>`
          : `<button class="btn install lg" data-act="${store === "ubisoft" ? "epic-install" : "companion-install"}" data-id="${s.appName}" data-store="${store}">${icon("download", 16)} ${t("common.install")}</button>`;
    const primary = S.runningGames.has(s.appName)
      ? `<button class="btn stop lg" data-act="epic-stop" data-id="${s.appName}">${icon("x", 16)} ${t("common.stop")}</button>`
      : s.downloading
        ? `<button class="btn primary lg" disabled>${icon("download", 16)} ${t("common.downloadingNow")}</button>`
        : installPathIssue(s)
          ? unavailableAction()
          : xboxWaiting ?? storePrimary ?? normalPrimary;
    const xboxAccess = store === "xbox" ? xboxAccessOf(s.appName) : null;
    const xboxCloudBtn =
      store === "xbox" &&
      !s.installed &&
      !S.runningGames.has(s.appName) &&
      xboxAccess?.gamePass &&
      webAppPageVisible("xboxcloud")
        ? `<button class="btn ghost lg" data-act="open-game-tool-app" data-app="xboxcloud" data-url="${esc(`https://www.xbox.com/play/search?q=${encodeURIComponent((s.originalTitle || s.title).trim())}`)}" title="${esc(t("xbox.playInCloudHint"))}">${icon("xboxcloud", 16)} ${esc(t("xbox.playInCloud"))}</button>`
        : "";
    return `${primary}
      ${xboxCloudBtn}
      <button class="btn ghost lg" data-act="manage-game" data-id="${s.appName}">${icon("settings", 16)} ${t("drawer.manage")}</button>
      <button class="btn ghost lg icon-only ${faved ? "faved" : ""}" data-act="epic-fav" data-id="${s.appName}" title="${t("drawer.favTitle")}">${icon("heart", 16)}</button>
      ${moreMenuHtml(s, partner)}
      ${sourceChipHtml(s.appName)}`;
  }

  // Steam games are owned by the Steam client: play, update and verify all
  // hand off through it, and nothing is installed by the launcher itself.
  if (s.appName.startsWith("steam::")) {
    const steamId = s.appName.slice(7);
    const isDl = isAppDownloading(s.appName);
    const steamPct = isDl ? epicDlProgress(s.appName) : null;
    // An installed EA App copy is the backend for this Steam purchase.
    const eaBacked = S.epicBackendLaunch.has(s.appName);
    const primary = isDl
      ? `<button class="btn primary lg" data-view="downloads" data-dlbtn="${s.appName}" title="${esc(t("steam.downloadingHint"))}">${icon("download", 16)} ${steamPct !== null ? t("common.downloading", { p: steamPct }) : t("steam.downloading")}</button>`
      : S.runningGames.has(s.appName)
        ? `<button class="btn stop lg" data-act="epic-stop" data-id="${s.appName}">${icon("x", 16)} ${t("common.stop")}</button>`
        : installPathIssue(s)
          ? unavailableAction()
          : eaBacked
            ? `<button class="btn play lg" data-act="epic-play" data-id="${s.appName}">${icon("play", 16)} ${t("common.play")}</button>`
            : !s.installed
              ? `<button class="btn install lg" data-act="steam-action" data-id="${steamId}" data-mode="install">${icon("download", 16)} ${t("common.install")}</button>`
              : s.updateAvailable
                ? `<button class="btn update lg" data-act="steam-action" data-id="${steamId}" data-mode="update">${icon("download", 16)} ${t("common.update")}</button>`
                : `<button class="btn play lg" data-act="steam-action" data-id="${steamId}" data-mode="launch">${icon("play", 16)} ${t("common.play")}</button>`;
    return `${primary}
      <button class="btn ghost lg" data-act="manage-game" data-id="${s.appName}">${icon("settings", 16)} ${t("drawer.manage")}</button>
      <button class="btn ghost lg icon-only ${faved ? "faved" : ""}" data-act="epic-fav" data-id="${s.appName}" title="${t("drawer.favTitle")}">${icon("heart", 16)}</button>
      ${moreMenuHtml(s, partner)}
      ${sourceChipHtml(s.appName)}`;
  }

  const p = epicDlProgress(s.appName);
  const isDl = isAppDownloading(s.appName);
  const queued = isAppQueued(s.appName);
  return `
    ${primaryAction(s, p, partner)}
    ${(p !== null || isDl) && !queued ? `<button class="btn ghost lg danger" data-act="epic-cancel" data-id="${s.appName}">${t("common.cancel")}</button>` : ""}
    <button class="btn ghost lg" data-act="manage-game" data-id="${s.appName}">${icon("settings", 16)} ${t("drawer.manage")}</button>
    <button class="btn ghost lg icon-only ${faved ? "faved" : ""}" data-act="epic-fav" data-id="${s.appName}" title="${t("drawer.favTitle")}">${icon("heart", 16)}</button>
    ${moreMenuHtml(s, partner)}
    ${sourceChipHtml(s.appName)}`;
}

/** The System tab: the verified hardware table is the page, and the practical
 *  facts (this copy, controller, features) move to a quieter side column. */
function renderSpecsTab(
  s: EpicSummary,
  partner: ThirdPartyLauncherInfo | null,
  antiCheat: string | null,
): string {
  return renderSystemTab(s, partner, antiCheat, renderRequirementsBody(s));
}

function renderActiveTab(s: EpicSummary, partner: ThirdPartyLauncherInfo | null, antiCheat: string | null): string {
  switch (S.activeDrawerTab) {
    case "overview": return renderDrawerOverview(s, partner, antiCheat);
    case "achievements": return renderDrawerAchievements(s);
    case "dlcs": return renderDrawerDlcs(s);
    case "screenshots": return renderDrawerScreenshots(s);
    case "notes": return renderDrawerNotes(s.appName);
    case "specs": return renderSpecsTab(s, partner, antiCheat);
    // A session left on a retired tab lands on the overview.
    default: return renderDrawerOverview(s, partner, antiCheat);
  }
}

const TAB_ICON: Record<string, IconName> = {
  overview: "layout-grid",
  achievements: "trophy",
  dlcs: "package",
  screenshots: "camera",
  notes: "edit",
  manage: "settings",
  specs: "cpu",
};

function tabButton(tab: string, label: string, extraClass = "", glyphHtml = ""): string {
  const glyph = glyphHtml || (TAB_ICON[tab] ? icon(TAB_ICON[tab], 14) : "");
  return `<button class="tab drawer-tab ${S.activeDrawerTab === tab ? "active" : ""} ${extraClass}" data-act="drawer-tab" data-tab="${tab}" data-id="${S.currentModalAppName ?? ""}">${glyph}${label}</button>`;
}

/**
 * TIME / TROPHY / CLOUD chips. Re-rendered in place whenever late data (local
 * achievements, service playtime, cloud stamp) arrives, so the open page never
 * keeps a stale dash.
 */
function heroStatsHtml(s: EpicSummary): string {
  const stat = (label: string, value: string, attrs = "", valId = "", valCls = ""): string =>
    `<div class="gp-stat${attrs.includes("data-act") ? " clickable" : ""}" ${attrs}><span class="gp-stat-label">${label}</span><span class="gp-stat-val ${valCls}"${valId ? ` id="${valId}"` : ""}>${value}</span></div>`;
  const isPlat = isAppPlatinum(s.appName);
  const achSum = achSummaryOf(s.appName);
  const pt = S.playtimeMap.get(s.appName);
  const achVal = achSum && achSum.total_achievements > 0
    ? `${achSum.user_unlocked}/${achSum.total_achievements}`
    : "—";
  // The number alone says how much; the tooltip says when — the cheapest way to
  // make a static figure feel like the player's own history.
  const lastPlayed = pt?.last_played_timestamp
    ? new Date(pt.last_played_timestamp * 1000).toLocaleDateString(currentLanguage(), {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : "";
  const timeTooltip = lastPlayed
    ? `${t("drawer.editPlaytime")} · ${t("drawer.lastPlayed", { date: lastPlayed })}`
    : t("drawer.editPlaytime");
  return `
            ${stat(t("drawer.statTime"), esc(pt?.total_seconds ? fmtPlaytime(pt.total_seconds) : "—"), `data-act="open-edit-playtime" data-id="${s.appName}" title="${esc(timeTooltip)}"`, "drawer-stat-playtime")}
            ${stat(isPlat ? t("drawer.statPlat") : t("drawer.statTrophy"), achVal, achSum && achSum.total_achievements > 0 ? `data-act="drawer-tab" data-tab="achievements" data-id="${s.appName}" title="${t("drawer.viewAchievements")}"` : "", "", isPlat ? "plat" : "")}`;
}

/** Split Epic's catalog blurb into readable paragraphs. */
function aboutMarkup(text: string): string {
  const parts = text.split(/\n+/).map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return "";
  return parts.map((part) => `<p>${esc(part)}</p>`).join("");
}

/** Blurbs past this read as a wall; the box shows the opening and a way in. */
const ABOUT_CLAMP_CHARS = 520;
/** Games whose blurb the user opened in full (session-scoped). */
const expandedAbout = new Set<string>();

/** Opens or closes a clamped blurb; the action handler calls this. */
export function toggleAboutExpanded(appName: string): void {
  if (expandedAbout.has(appName)) expandedAbout.delete(appName);
  else expandedAbout.add(appName);
}

/**
 * The About box body: the whole blurb, or its opening plus a "read more". Store
 * catalogs can run twenty lines, and the facts below should not be pushed off
 * the screen by a wall of marketing copy.
 */
function aboutBodyHtml(s: EpicSummary, text: string): { html: string; clamped: boolean } {
  if (!text) return { html: "", clamped: false };
  if (expandedAbout.has(s.appName) || text.length <= ABOUT_CLAMP_CHARS) {
    return { html: aboutMarkup(text), clamped: false };
  }
  const head = text.slice(0, ABOUT_CLAMP_CHARS);
  const sentence = Math.max(head.lastIndexOf(". "), head.lastIndexOf(".\n"));
  const space = head.lastIndexOf(" ");
  const cut = sentence > 200 ? head.slice(0, sentence + 1) : head.slice(0, space > 200 ? space : head.length);
  return { html: aboutMarkup(`${cut}…`), clamped: true };
}

/** The "read more" / "read less" control under a clamped blurb. */
function aboutToggleHtml(s: EpicSummary): string {
  const expanded = expandedAbout.has(s.appName);
  return `<button type="button" class="btn ghost small about-toggle" data-act="toggle-about" data-id="${esc(s.appName)}">${t(expanded ? "drawer.readLess" : "drawer.readMore")}</button>`;
}

/** IGDB's blurb for this game: the About box's first choice. */
function igdbAboutText(s: EpicSummary): string {
  return igdbGameFor(s.appName)?.summary?.trim() || "";
}

/** True when the text is the game's own real blurb, not a store placeholder. */
function isRealDescription(s: EpicSummary, text: string): boolean {
  return Boolean(text && text !== NO_DESC && text !== (s.originalTitle || s.title));
}

/** Epic's catalog description (raw or from the store data); empty when unusable. */
function epicDescription(s: EpicSummary): string {
  const rawDesc = s.description?.trim() ?? "";
  const reqData = S.loadedRequirements.get(s.appName);
  const storeDesc = reqData?.shortDescription || (reqData?.description ? cleanStoreDescription(reqData.description) : "");
  // A custom game's description is written by the player, so a short note is
  // legitimate text: the catalog length filter below would hide it.
  if (s.appName.startsWith("custom::")) return isRealDescription(s, rawDesc) ? rawDesc : "";
  const hasRealDesc = isRealDescription(s, rawDesc) && rawDesc.length > 25;
  // Companion catalogs ship plain text that may still carry store markup.
  if (hasRealDesc) return isCompanionApp(s.appName) ? cleanStoreDescription(rawDesc) : rawDesc;
  return storeDesc || "";
}

/** Wikipedia fallback text per game + language ("" = checked, nothing found). */
const aboutCache = new Map<string, string>();

/** Games whose store-side "about" sources have all settled. */
const storeAboutSettled = new Set<string>();

function aboutKey(appName: string): string {
  return `${appName}|${currentLanguage()}`;
}

/**
 * Order: IGDB first (it is the page's metadata source), then the game's own
 * store (Epic/GOG), then Wikipedia.
 *
 * The wiki fallback is deliberately NOT requested until IGDB and the store
 * lookup have settled. Starting it earlier made Wikipedia appear first and then
 * get replaced by the better text, which read like a wrong description.
 */
function maybeLoadWikiAbout(s: EpicSummary): void {
  if (igdbAboutText(s)) return;
  if (!igdbAboutSettled(s.appName)) return;
  if (epicDescription(s)) return;
  if (!storeAboutSettled.has(s.appName)) return;
  if (!S.loadedRequirements.has(s.appName)) return;
  const key = aboutKey(s.appName);
  if (aboutCache.has(key) || S.loadingAboutFor.has(key)) return;
  S.loadingAboutFor.add(key);
  void loadWikiAbout(s).finally(() => {
    if (S.loadingAboutFor.has(key)) S.loadingAboutFor.delete(key);
  });
}

async function loadWikiAbout(s: EpicSummary): Promise<void> {
  try {
    const wiki = await epicGetWikiAbout(s.originalTitle || s.title, s.appName, currentLanguage());
    aboutCache.set(aboutKey(s.appName), wiki.description?.trim() || "");
  } catch (err) {
    console.warn("Wiki about could not be loaded:", err);
  } finally {
    paintAboutText(s);
  }
}

/** Source note under the description: IGDB, the game's own store, or Wikipedia. */
function aboutSourceText(s: EpicSummary, storeDesc: string, wikiText: string): string {
  // Custom text is shown ahead of IGDB, so the note has to name it first.
  if (s.appName.startsWith("custom::") && epicDescription(s)) return t("drawer.sourceCustom");
  if (igdbAboutText(s)) return t("drawer.sourceIgdb");
  const source = sourceOfKey(s.appName);
  const storeName = source === "gog" ? "GOG" : source === "steam" ? "Steam" : source === "ea" ? "EA App" : source === "ubisoft" ? "Ubisoft Connect" : source === "xbox" ? "Xbox" : source === "battlenet" ? "Battle.net" : source === "riot" ? "Riot Games" : source === "rockstar" ? "Rockstar Games" : source === "amazon" ? "Amazon Games" : "Epic Games Store";
  if (!storeDesc && wikiText) return t("drawer.wikiSource", { store: storeName });
  if (source === "gog") return t("drawer.sourceGog");
  if (source === "steam") return t("drawer.sourceSteam");
  if (source === "amazon" || isCompanionSource(source)) {
    // Amazon and companion clients publish no catalog text; when the Steam
    // store filled the gap, the note names Steam instead of the store.
    const steam = S.steamDetails.get(s.appName);
    if (steam && storeDesc && (steam.description === storeDesc || steam.shortDescription === storeDesc)) {
      return t("drawer.sourceSteam");
    }
    return t("drawer.sourceStore", { store: storeName });
  }
  return t("drawer.sourceEpic");
}

/** Paints the About box and its source note from the current sources. */
function paintAboutText(s: EpicSummary): void {
  if (S.currentModalAppName !== s.appName) return;
  const aboutSec = document.getElementById("hub-about-section");
  if (aboutSec && S.activeDrawerTab === "overview") {
    aboutSec.outerHTML = renderAboutSection(s);
    return;
  }
  const descEl = document.getElementById("hub-desc-text");
  if (!descEl) return;
  const storeDesc = epicDescription(s);
  const wikiText = aboutCache.get(aboutKey(s.appName)) || "";
  const igdbDesc = igdbAboutText(s);
  const customDesc = s.appName.startsWith("custom::") ? storeDesc : "";
  const text = customDesc || igdbDesc || storeDesc || wikiText;
  const pending = !customDesc && !igdbDesc && !igdbAboutSettled(s.appName);
  const body = aboutBodyHtml(s, text);
  descEl.innerHTML = pending
    ? `<div class="hub-desc-loading"><span class="spinner"></span><span>${t("drawer.loadingAbout")}</span></div>`
    : body.html || `<p>${t("drawer.noDescription")}</p>`;
  const toggle = document.querySelector<HTMLElement>(".about-toggle");
  if (toggle) toggle.hidden = text.length <= ABOUT_CLAMP_CHARS;
  const srcEl = document.getElementById("hub-desc-source");
  if (srcEl) {
    srcEl.hidden = pending || !text;
    srcEl.textContent = aboutSourceText(s, storeDesc, wikiText);
  }
}

/** Kicks off the lazy overview fetches (HLTB, critic, store data) once per game. */
function ensureOverviewData(s: EpicSummary): void {
  const appName = s.appName;
  if (S.activeDrawerTab !== "overview") return;
  // A store catalog entry can carry another game's text (an Epic DLC in place
  // of the main title). The library item's own title is what the page header
  // shows, so the score lookups use that one.
  const lookupTitle = S.allGamesMap.get(appName)?.title ?? s.title;
  const year = gameReleaseYear(s);
  if (!S.loadedHltb.has(appName) && !S.loadingHltbFor.has(appName)) {
    S.loadingHltbFor.add(appName);
    epicGetHltb(lookupTitle, appName, false, year)
      .then((data) => {
        S.loadedHltb.set(appName, data);
        recordLiveHltb(appName, lookupTitle, data);
        if (S.currentModalAppName === appName) updateHltbUI(appName, data);
      })
      .catch(() => {
        // A failed lookup is not "still loading": remember an empty answer so
        // the card hides itself instead of keeping placeholder rows.
        const empty: HltbData = { app_name: appName, title: lookupTitle, supported: false };
        S.loadedHltb.set(appName, empty);
        if (S.currentModalAppName === appName) updateHltbUI(appName, empty);
      })
      .finally(() => { S.loadingHltbFor.delete(appName); });
  }
  if (!S.loadedCritic.has(appName) && !S.loadingCriticFor.has(appName)) {
    S.loadingCriticFor.add(appName);
    epicGetCritic(lookupTitle, appName, false, year)
      .then((data) => {
        const merged = mergeSteamCritic(data, appName);
        S.loadedCritic.set(appName, merged);
        recordLiveCritic(appName, lookupTitle, merged);
        if (S.currentModalAppName === appName) updateCriticUI(appName, merged);
      })
      .catch(() => {
        // No scores from the critic services: clear the pending body so the
        // card hides unless IGDB has its own rating to show.
        if (S.currentModalAppName === appName) updateCriticUI(appName);
      })
      .finally(() => { S.loadingCriticFor.delete(appName); });
  }

  // Fetch official GOG metadata on demand. The details answer carries the
  // requirements too, so it is the only store call the page makes: asking for
  // the same payload a second time doubled the wait on the first open.
  if (appName.startsWith("gog::")) {
    const rawId = appName.slice(5);
    // The details call is also the requirements source: keep the specs tab from
    // starting the same fetch while it is in flight.
    const ownsReq = !S.loadingReqFor.has(appName);
    if (ownsReq) S.loadingReqFor.add(appName);
    void loadGogDetails(rawId)
      .then((details) => {
        if (details.requirements) {
          S.loadedRequirements.set(appName, details.requirements);
        } else if (!S.loadedRequirements.has(appName)) {
          S.loadedRequirements.set(appName, { supported: false, systems: [], languages: [], appName });
        }
        if (S.currentModalAppName !== appName) return;
        if (details.description && !s.description) {
          s.description = cleanStoreDescription(details.description);
          paintAboutText(s);
        }
        // A saved custom hero outranks the store banner. The details answer
        // can land after the page painted, and overwriting it here was what
        // made a freshly picked hero revert to the official GOG art.
        if (details.hero_url && !S.customHeroes[appName]) {
          // The store answer is cached, the picture behind it must be too: keep
          // both the image and its blurred backdrop on the same cached URL.
          const heroEl = gamePageRoot().querySelector<HTMLImageElement>(".gp-hero-img");
          if (heroEl) {
            heroEl.dataset.imgUrl = details.hero_url;
            heroEl.dataset.imgWidth = String(IMAGE_HERO_WIDTH);
            heroEl.src = cachedImage(details.hero_url, IMAGE_HERO_WIDTH);
          }
          const bgEl = gamePageRoot().querySelector<HTMLElement>(".gp-hero-backdrop");
          if (bgEl) {
            bgEl.dataset.imgUrl = details.hero_url;
            bgEl.dataset.imgWidth = String(IMAGE_HERO_WIDTH);
            bgEl.style.backgroundImage = `url('${cachedImage(details.hero_url, IMAGE_HERO_WIDTH)}')`;
          }
          warmImages([details.hero_url], IMAGE_HERO_WIDTH);
        }
        if (details.developer) {
          const item = S.gogSummariesMap.get(rawId);
          if (item) item.developer = details.developer;
          paintGameMeta(s);
          paintGameCloud(s);
        }
      })
      .catch(() => {
        if (!S.loadedRequirements.has(appName)) {
          S.loadedRequirements.set(appName, { supported: false, systems: [], languages: [], appName });
        }
      })
      .finally(() => {
        if (ownsReq) S.loadingReqFor.delete(appName);
        storeAboutSettled.add(appName);
        maybeLoadWikiAbout(s);
        // The store page can land after the critic answer: its Metacritic score is
        // worth showing, so the card is merged and painted again.
        const loaded = S.loadedCritic.get(appName);
        if (loaded) {
          const merged = mergeSteamCritic(loaded, appName);
          if (merged !== loaded) {
            S.loadedCritic.set(appName, merged);
            if (S.currentModalAppName === appName) updateCriticUI(appName, merged);
          }
        }
        if (S.currentModalAppName === appName && (S.activeDrawerTab === "specs" || S.activeDrawerTab === "overview")) {
          repaintStoreDetails(appName);
        }
      });
    if (!S.loadedAchievements.has(appName) && !S.loadingAchFor.has(appName)) {
      void fetchAndRenderAchievements(appName);
    }
  } else {
    // Epic: the store description arrives with the requirements call.
    maybeLoadWikiAbout(s);
  }
}

/** The lazily loaded IGDB transport status: `idle` until a game page asks. */
let igdbTransport: "idle" | "loading" | "done" = "idle";
/** A failed status probe is retried after this cooldown, not once per page. */
let igdbTransportFailedAt = 0;
const IGDB_TRANSPORT_RETRY_MS = 60_000;
/** Callbacks waiting for that status, so two game pages can ask at once. */
const igdbTransportWaiters: Array<() => void> = [];

/**
 * Loads the IGDB transport status once per session. Settings loads it too, but a
 * game page can be the first thing the user opens, and without this the page
 * would never ask IGDB at all.
 */
function ensureIgdbTransport(onReady: () => void): void {
  if (S.igdbConfigured || igdbTransport === "done") {
    onReady();
    return;
  }
  // The idle prefetch walks several games; a dead transport must not become
  // one probe per game. A real page open retries after the cooldown.
  if (
    igdbTransport === "idle" &&
    igdbTransportFailedAt > 0 &&
    Date.now() - igdbTransportFailedAt < IGDB_TRANSPORT_RETRY_MS
  ) {
    onReady();
    return;
  }
  igdbTransportWaiters.push(onReady);
  if (igdbTransport === "loading") return;
  igdbTransport = "loading";
  void igdbStatus()
    .then((status) => {
      S.igdbConfigured = status.configured;
      S.igdbMode = status.mode;
      S.igdbProxyUrl = status.proxyUrl;
      igdbTransport = "done";
      // A game page can be the first place the transport status is known;
      // kick off the automatic library enrichment if it is configured.
      if (status.configured) void syncUncachedLibraryIgdb(1200);
    })
    .catch(() => {
      // A later game page gets another try after the cooldown.
      igdbTransport = "idle";
      igdbTransportFailedAt = Date.now();
    })
    .finally(() => {
      for (const waiter of igdbTransportWaiters.splice(0)) waiter();
    });
}

initLogoHeroDrag();

function shortAnchorLabel(anchor: (typeof LOGO_ANCHOR_ORDER)[number]): string {
  switch (anchor) {
    case "top-left":
      return t("cover.anchorTopLeft");
    case "top-center":
      return t("cover.anchorTopCenter");
    case "center":
      return t("cover.anchorCenter");
    case "bottom-left":
      return t("cover.anchorBottomLeft");
    case "bottom-center":
      return t("cover.anchorBottomCenter");
    case "bottom-right":
      return t("cover.anchorBottomRight");
  }
}

/** IGDB key art for one game, when the entry has a wide picture. */
function igdbHeroArt(appName: string): string {
  const artwork = igdbGameFor(appName)?.artworks?.[0];
  return artwork ? igdbImage(artwork, "1080p") : "";
}

/**
 * A store page with no wide banner fell back to its portrait box art, which the
 * hero can only show as a boxed strip. When the IGDB answer lands with key art,
 * replace that fallback in place; a store, Steam or GOG banner that already
 * landed stays, and a custom hero is never touched.
 */
export function paintIgdbHeroArt(appName: string): void {
  if (S.currentModalAppName !== appName || S.customHeroes[appName]) return;
  const s = summaryOf(appName);
  if (!s || epicWideArt(s)) return;
  const art = igdbHeroArt(appName);
  if (!art) return;
  const heroEl = gamePageRoot().querySelector<HTMLImageElement>(".gp-hero-img");
  if (!heroEl) {
    // The page opened before any picture existed, so the hero rendered with no
    // image slot at all. Repaint it now that key art has landed.
    if (!s.cover) repaintGameHero(appName);
    return;
  }
  if (heroEl.dataset.imgUrl !== (s.cover || "")) return;
  heroEl.dataset.imgUrl = art;
  heroEl.dataset.imgWidth = String(IMAGE_HERO_WIDTH);
  heroEl.src = cachedImage(art, IMAGE_HERO_WIDTH);
  const bgEl = gamePageRoot().querySelector<HTMLElement>(".gp-hero-backdrop");
  if (bgEl) {
    bgEl.dataset.imgUrl = art;
    bgEl.dataset.imgWidth = String(IMAGE_HERO_WIDTH);
    bgEl.style.backgroundImage = `url('${cachedImage(art, IMAGE_HERO_WIDTH)}')`;
  }
  warmImages([art], IMAGE_HERO_WIDTH);
}

function renderGameHeroInnerHtml(
  s: EpicSummary,
  partner: ThirdPartyLauncherInfo | null,
  antiCheat: string | null,
): string {
  const appName = s.appName;
  const g = rawOf(appName);
  const art = epicWideArt(s) || igdbHeroArt(appName) || s.cover || (g ? epicPortrait(g) : null);
  const customLogo = customLogoOf(appName, s.title);
  // The logo is a transparent PNG from SteamGridDB, not a store picture: cache
  // the original bytes so the title art survives a blocked or slow CDN, and
  // never ask for a resized rendition (the JPEG path would flatten its alpha).
  const logoPainting = cachedImage(customLogo, 0);
  const logoLayout = getLogoLayout(appName, s.title);
  const logoScalePct = Math.round(logoLayout.scale * 100);
  const adjusting = S.isAdjustingLogo && Boolean(customLogo);
  const meta = gameMetaHtml(s, partner, antiCheat);

  warmImages([art], IMAGE_HERO_WIDTH);
  warmImages([customLogo], 0);

  return `
          ${
            art
              ? `<div class="gp-hero-backdrop" data-img-url="${esc(art)}" data-img-width="${IMAGE_HERO_WIDTH}" style="background-image:url('${esc(cachedImage(art, IMAGE_HERO_WIDTH))}');"></div>
          <img class="gp-hero-img" src="${esc(cachedImage(art, IMAGE_HERO_WIDTH))}" data-img-url="${esc(art)}" data-img-width="${IMAGE_HERO_WIDTH}" alt="" decoding="async" onload="this.classList.remove('is-broken');this.classList.toggle('is-portrait', this.naturalWidth/this.naturalHeight < 1.3);this.classList.add('is-ready')" onerror="this.classList.add('is-broken')" />`
              : ""
          }
          <div class="gp-hero-scrim"></div>
          ${
            customLogo
              ? `<div class="gp-hero-logo-layer" style="${logoStyleVars(logoLayout)}">
                  <img class="gp-hero-logo-img" src="${esc(logoPainting)}" data-img-url="${esc(customLogo)}" data-img-width="0" alt="" draggable="false" onload="this.closest('.gp-hero')?.classList.add('has-custom-logo')" onerror="this.closest('.gp-hero')?.classList.remove('has-custom-logo')" />
                </div>`
              : ""
          }
          <div class="gp-hero-top">
            <div class="gp-hero-nav">
              <button class="icon-btn gp-hero-tool" id="gp-nav-back" data-act="page-back" data-i18n-title="nav.historyBack" title="${t("nav.historyBack")}">${icon("arrow-left", 16)}</button>
            </div>
            <div class="gp-hero-actions">
              <button class="icon-btn gp-hero-tool" data-act="open-rename-game-modal" data-id="${esc(appName)}" title="${esc(t("lib.renameTitle"))}" aria-label="${esc(t("lib.renameTitle"))}">${icon("edit", 16)}</button>
              ${
                customLogo
                  ? `<button class="icon-btn gp-hero-tool${adjusting ? " active" : ""}" data-act="${adjusting ? "finish-logo-hero-adjust" : "start-logo-hero-adjust"}" data-id="${esc(appName)}" title="${esc(t("cover.logoAdjustOnHero"))}">${icon("crosshair", 16)}</button>`
                  : ""
              }
              <button class="icon-btn gp-hero-tool" data-act="open-custom-cover" data-target="logo" data-id="${appName}" title="${t("cover.customizeLogo")}">${icon("sparkles", 16)}</button>
              <button class="icon-btn gp-hero-tool" data-act="open-custom-cover" data-target="hero" data-id="${appName}" title="${t("drawer.customizeCover")}">${icon("image", 16)}</button>
            </div>
          </div>
          ${
            adjusting
              ? `<div class="gp-logo-adjust-bar" role="toolbar" aria-label="${esc(t("cover.logoAdjustOnHero"))}">
                  <span class="gp-logo-adjust-hint">${icon("crosshair", 13)} <span>${esc(t("cover.logoAdjustHint"))}</span></span>
                  <div class="gp-logo-adjust-presets">
                    ${LOGO_ANCHOR_ORDER.map(
                      (anchor) =>
                        `<button type="button" class="gp-logo-preset-btn${logoLayout.anchor === anchor ? " active" : ""}" data-act="set-logo-anchor" data-anchor="${anchor}" data-logo-anchor-btn data-id="${esc(appName)}">${esc(shortAnchorLabel(anchor))}</button>`,
                    ).join("")}
                  </div>
                  <div class="gp-logo-adjust-scale-group">
                    <input id="gp-logo-adjust-scale" type="range" min="40" max="180" step="5" value="${logoScalePct}" data-act="logo-scale-input" data-id="${esc(appName)}" aria-label="${esc(t("cover.logoScale"))}" />
                    <span id="gp-logo-adjust-pct" class="tabular-nums">${logoScalePct}%</span>
                  </div>
                  <button type="button" class="btn ghost small" data-act="reset-logo-layout" data-id="${esc(appName)}">${icon("refresh", 12)} <span>${esc(t("common.reset"))}</span></button>
                  <button type="button" class="btn primary small" data-act="finish-logo-hero-adjust" data-id="${esc(appName)}">${icon("check", 12)} <span>${esc(t("cover.logoDone"))}</span></button>
                </div>`
              : ""
          }
          <div class="gp-hero-bottom">
            <h1 class="gp-title"${customLogo ? ` aria-label="${esc(s.title)}"` : ""}>
              <span class="gp-title-text">${esc(s.title)}</span>
            </h1>
            <div class="gp-meta" id="gp-meta">${meta}</div>
          </div>`;
}

/** Repaints `.gp-hero` and `#game-scene` in place when cover/hero/logo changes. */
export function repaintGameHero(appName: string): void {
  const openApp = S.currentModalAppName;
  if (!openApp) return;
  if (openApp !== appName) {
    if (S.separateCopies) return;
    const sCheck = summaryOf(openApp);
    if (!sCheck || !storeKeysForTitle(sCheck.originalTitle || sCheck.title).includes(appName)) return;
  }
  const s = summaryOf(openApp);
  const heroEl = gamePageRoot().querySelector<HTMLElement>(".gp-hero");
  if (!s || !heroEl) return;
  setGameSceneArt(epicWideArt(s) || s.cover);
  const g = rawOf(openApp);
  const partner = gamePartner(s, g);
  const antiCheat = gameAntiCheat(s, g);
  const customLogo = customLogoOf(openApp, s.title);
  heroEl.classList.toggle("has-custom-logo", Boolean(customLogo));
  heroEl.classList.toggle("is-adjusting-logo", Boolean(S.isAdjustingLogo && customLogo));
  heroEl.innerHTML = renderGameHeroInnerHtml(s, partner, antiCheat);
  updateNavHistoryUi();
}

export function openEpicModal(
  appName: string,
  isInitialOpen = true,
  _animateTabContent = true,
  initialTab?: DrawerTab,
): void {
  // EA App is the delegated backend for a title owned on a primary store: open
  // the primary copy so the library never presents the EA install as a second
  // purchase. In separate-copies mode, or while the store filter hides every
  // primary copy, the EA App copy keeps its own page so it shows and launches
  // the EA App install instead of another store's version.
  if (appName.startsWith("ea::")) {
    const primary = delegatedPrimaryCopy(appName);
    if (primary) appName = primary;
  }
  const s = summaryOf(appName);
  if (!s) return;
  const splitHost = splitGameHost();
  const host = splitHost ?? modalRoot;
  if (splitHost) {
    // Split view embeds the real game page in its right pane: the library
    // header stays visible and the tree keeps the selected row highlighted.
    // Record the embedded page separately so it is never mistaken for a
    // dismissible modal overlay.
    S.splitGameAppName = appName;
    splitHost.dataset.libItem = appName;
    splitHost.setAttribute("aria-label", s.title);
    markSplitSelection(appName);
    document.body.classList.remove("game-hub-open");
  } else {
    S.splitGameAppName = null;
    document.body.classList.add("game-hub-open");
  }
  // The acrylic backdrop follows the page the player just opened.
  setGameSceneArt(epicWideArt(s) || s.cover);
  // The game page lives in the main webview; the storefront is a native child
  // webview that ignores z-index. Park it while the page covers the store.
  holdStoreForCover();
  const isSameApp = S.currentModalAppName === appName;
  if (isInitialOpen || !isSameApp) S.isAdjustingLogo = false;
  // A freshly opened game page celebrates a platinum once: the cup's shine
  // sweep replays only when the page is opened again, not on every re-render.
  if (isInitialOpen) platShineDone = false;
  // A detail belongs to the game page it was opened from; a new page or a new
  // game starts on the list again.
  if (isInitialOpen || !isSameApp) S.achDetail = null;
  // Switching games inside the open drawer must not keep the previous
  // gallery (and its full-size originals) alive.
  if (!isSameApp && S.currentModalAppName) forgetGameScreenshots(S.currentModalAppName);
  S.currentModalAppName = appName;
  // A game started from the Steam client may be running before the periodic
  // watcher reports it; opening the page asks the backend once so the drawer
  // never shows Play for a live session.
  if (appName.startsWith("steam::")) {
    void steamWatchRunning()
      .then((ids) => {
        const id = appName.slice("steam::".length);
        if (ids.includes(id) && !S.runningGames.has(appName)) {
          S.runningGames.add(appName);
          scheduleRender();
        }
      })
      .catch(() => {});
  }
  S.isVersionDropdownOpen = false;
  S.isGameMoreMenuOpen = false;
  if (isInitialOpen) {
    S.activeDrawerTab = initialTab ?? "overview";
    S.activeAchFilter = "all";
    S.achTierFilter = "all";
    S.achSearchQuery = "";
    S.achSortOrder = "default";
  }
  const g = rawOf(appName);
  const partner = gamePartner(s, g);
  const antiCheat = gameAntiCheat(s, g);
  const companion = isCompanionApp(appName);
  // Companion games open on Overview; the rest of the tabs read their own
  // local or store data and are available too.
  if (companion && isInitialOpen && !initialTab) S.activeDrawerTab = "overview";

  ensureOverviewData(s);
  // IGDB is the page's first metadata source: one cached call per game. The
  // transport status is loaded lazily — Settings is not the only way into a game
  // page — and the enrichment starts as soon as it is known. When the answer
  // lands the hero line and the overview are repainted, so the store data only
  // ever fills the gaps.
  ensureIgdbTransport(() => {
    if (S.currentModalAppName !== appName) return;
    ensureIgdbOverview(s, gameReleaseYear(s), () => {
      paintIgdbHeroArt(appName);
      paintGameMeta(s);
      // Only the blocks IGDB feeds are rebuilt: a full repaint of the tab reset
      // the reader's scroll position and rebuilt every strip on the page.
      repaintIgdbBlocks(appName);
    });
  });
  if (companion) {
    // The client catalog often ships its own description; Wikipedia is only
    // the fallback, so the store text does not flash and get replaced.
    if (!S.loadedRequirements.has(appName) && !S.loadingReqFor.has(appName)) void fetchAndRenderRequirements(appName, s.originalTitle || s.title);
    if (!S.loadedScreenshots.has(appName) && !S.loadingScreenshotsFor.has(appName)) void fetchAndRenderScreenshots(appName, s.originalTitle || s.title);
    if (!S.loadedAchievements.has(appName) && !S.loadingAchFor.has(appName)) void fetchAndRenderAchievements(appName);
  } else {
    ensureCloudSyncStamp(s);
    // GOG's details call carries the requirements; `ensureOverviewData` owns it.
    if (!appName.startsWith("gog::") && !S.loadedRequirements.has(appName) && !S.loadingReqFor.has(appName)) void fetchAndRenderRequirements(appName, s.originalTitle || s.title);
    if (!S.loadedScreenshots.has(appName) && !S.loadingScreenshotsFor.has(appName)) void fetchAndRenderScreenshots(appName, s.originalTitle || s.title);
    if (!S.loadedAchievements.has(appName) && !S.loadingAchFor.has(appName)) void fetchAndRenderAchievements(appName);
    ensureEosSupport(appName);
    ensureCopyHealth(appName);
  }
  // The notes tab's list and badge; the client caches, so this is one call.
  ensureDrawerNotes(appName, () => {
    repaintPersonalBlock(appName);
    repaintAchievementsTab(appName);
  });

  const dlcRes = S.dlcCache.get(appName);
  const dlcCount = dlcRes ? dlcRes.dlcs.length : s.dlcCount;
  const ssCount = S.loadedScreenshots.get(appName)?.length ?? 0;
  const notesCount = cachedNotes().filter((note) => note.scope === appName).length;
  const isPlat = isAppPlatinum(appName);

  // Tab switch / live refresh on the SAME game: patch the tab strip and content only.
  const contentEl = document.getElementById("drawer-tab-content");
  if (!isInitialOpen && isSameApp && contentEl && host.querySelector(".game-hub")) {
    const tabs = document.getElementById("drawer-tabs-scrollable");
    host.querySelectorAll<HTMLElement>(".drawer-tab").forEach((btn) => {
      const active = btn.dataset.tab === S.activeDrawerTab;
      btn.classList.toggle("active", active);
      if (active && tabs) ensureTabVisible(btn, tabs);
    });
    // The game page scrolls in `.overlay` as a full page, or in the Split pane
    // host itself. Rebuilding the tab must not throw the reader back to the
    // hero when they pick an achievement.
    const scroller = host.querySelector<HTMLElement>(":scope > .overlay") ?? host;
    const pageScroll = scroller.scrollTop;
    const achList = contentEl.querySelector<HTMLElement>(".ach-list-container");
    const achScroll = achList ? achList.scrollTop : 0;
    contentEl.innerHTML = renderActiveTab(s, partner, antiCheat);
    scroller.scrollTop = pageScroll;
    if (achScroll > 0) {
      const next = contentEl.querySelector<HTMLElement>(".ach-list-container");
      if (next) next.scrollTop = achScroll;
    }
    const dlcTab = host.querySelector('.drawer-tab[data-tab="dlcs"]');
    if (dlcTab) dlcTab.outerHTML = tabButton("dlcs", t("drawer.dlcs"));
    const actions = host.querySelector(".gp-actions");
    if (actions) actions.innerHTML = actionsHtml(s, partner);
    paintGameHeaderMeta(s, partner);
    paintGameMeta(s);
    paintGameCloud(s);
    // The hero does not depend on the active tab; rebuilding it here re-set the
    // <img> and made the picture load again on every tab switch. Cover and logo
    // changes repaint the hero through their own handlers.
    if (S.activeDrawerTab === "specs") {
      void hydrateGameCompatCard(appName);
      void hydrateDeckChip(appName);
      void hydrateProtonDbChip(appName);
      void hydrateAntiCheatChip(appName);
    }
    return;
  }

  const isGog = appName.startsWith("gog::");
  const isSteam = appName.startsWith("steam::");
  const isCustomGame = appName.startsWith("custom::");
  const customLogo = customLogoOf(appName, s.title);
  // A Steam title's wide art only exists under the store's hashed path; resolve
  // it before the hero settles on a low-resolution fallback.
  if (isSteam) void ensureSteamHeroArt(appName);

  const tabs = `${tabButton("overview", t("drawer.overview"))}
       ${tabButton("achievements", t("drawer.achievements"), isPlat ? "plat" : "", isPlat ? filledTrophy(14) : "")}
       ${tabButton("dlcs", t("drawer.dlcs"))}
       ${tabButton("screenshots", t("drawer.screenshots"))}
       ${tabButton("notes", t("drawer.notes"))}
       ${tabButton("specs", t("drawer.specs"))}`;

  const hubHtml = `
      <div class="game-hub">
        <div class="gp-hero${isCustomGame ? " is-custom-game" : ""}${customLogo ? " has-custom-logo" : ""}${S.isAdjustingLogo && customLogo ? " is-adjusting-logo" : ""}">
          ${renderGameHeroInnerHtml(s, partner, antiCheat)}
        </div>

        <div class="gp-bar">
          <div class="gp-bar-left">
            <div class="gp-actions">${actionsHtml(s, partner)}</div>
          </div>
          <div class="gp-bar-right">${renderGameHeaderMeta(s, partner)}</div>
        </div>

        <div class="gp-body">
          <div class="tabs gp-tabs" id="drawer-tabs-scrollable">
            ${tabs}
          </div>
          <div id="drawer-tab-content">${renderActiveTab(s, partner, antiCheat)}</div>
        </div>
      </div>`;
  host.innerHTML = splitHost ? hubHtml : `<div class="overlay">${hubHtml}</div>`;
  if (splitHost && (isInitialOpen || !isSameApp)) splitHost.scrollTop = 0;
  wireHorizontalWheelStrips(host);

  if (!companion && !isGog && !S.dlcCache.has(appName)) {
    epicGetGameDlcs(appName)
      .then((res) => {
        S.dlcCache.set(appName, res);
        const cur = summaryOf(appName);
        if (cur) cur.dlcCount = res.dlcs.length;
        if (S.currentModalAppName !== appName) return;
        const dlcTab = gamePageRoot().querySelector('.drawer-tab[data-tab="dlcs"]');
        if (dlcTab) dlcTab.outerHTML = tabButton("dlcs", t("drawer.dlcs"));
      })
      .catch(() => {});
  }
  if (S.activeDrawerTab === "specs") {
    void hydrateGameCompatCard(appName);
    void hydrateDeckChip(appName);
    void hydrateProtonDbChip(appName);
    void hydrateAntiCheatChip(appName);
  }
  syncSidebarGameActive();
  updatePageHeader();
  updateGamepadHud(S.gamepadPolling);
  presenceSync();
  updateNavHistoryUi();
  // The cached answers decide whether the scores card has anything to frame.
  syncScoresCardVisibility();
}

export function updateHltbUI(appName: string, data?: HltbData): void {
  if (S.currentModalAppName !== appName) return;
  const container = document.getElementById("drawer-hltb-container");
  if (!container) return;
  container.innerHTML = renderHltbCard(data, false);
  syncScoresCardVisibility();
}

/** Hides each sidebar card when its own block came back with nothing: a frame
 *  around an empty body reads as a broken card. While an answer is on its way the
 *  block holds a skeleton, so the card keeps its place. */
function syncScoresCardVisibility(): void {
  const pairs: Array<[string, string]> = [
    [".gp-lengths-card", "drawer-hltb-container"],
    [".gp-critic-card", "drawer-critic-container"],
  ];
  for (const [selector, hostId] of pairs) {
    const card = document.querySelector<HTMLElement>(selector);
    const host = document.getElementById(hostId);
    if (!card || !host) continue;
    const isEmpty = host.children.length === 0 || host.innerHTML.trim() === "";
    card.classList.toggle("is-empty", isEmpty);
  }
}

export function updateCriticUI(appName: string, data?: CriticData): void {
  if (S.currentModalAppName !== appName) return;
  const container = document.getElementById("drawer-critic-container");
  if (container) container.innerHTML = renderCriticCard(data, false, igdbGameFor(appName)?.rating ?? null);
  syncScoresCardVisibility();
}

/** The collections this game belongs to, as chips in the meta row under the title. */
export function renderCollectionTags(appName: string): string {
  const gameCols = S.epicCollections.filter((c) => collectionHasGame(c, appName));
  return gameCols.map((c) => `
    <button type="button" class="chip gp-col-chip" data-act="select-collection" data-col-id="${esc(c.id)}" title="${esc(t("drawer.collectionShow", { name: c.name }))}">
      ${isCollectionIcon(c.emoji) ? collectionMarker(c.emoji, 12) : ""}${esc(c.name)}
    </button>`).join("");
}

/**
 * The About box, its source line and the credits line under it.
 *
 * Everything in here can change when the IGDB answer lands, which is why it is
 * its own function: the page repaints this block alone instead of rebuilding the
 * whole tab (and throwing the reader's scroll position away).
 */
function renderAboutSection(s: EpicSummary): string {
  const epicDesc = epicDescription(s);
  const igdbDesc = igdbAboutText(s);
  const key = aboutKey(s.appName);
  const wikiText = aboutCache.get(key) || "";
  // A custom game's own description wins over every catalog: the player wrote
  // it for this exact entry. Otherwise IGDB first, then the game's own store,
  // then Wikipedia. The note under the box names whichever source won, so a
  // fallback is never silent.
  const customDesc = s.appName.startsWith("custom::") ? epicDesc : "";
  const effectiveDesc = customDesc || igdbDesc || epicDesc || wikiText || null;
  // The box waits for IGDB before showing the store text: replacing the text
  // under the reader's eyes reads like the wrong description. Once IGDB has
  // settled, the spinner only stays while the store or the wiki can still answer.
  const igdbPending = !customDesc && !igdbDesc && !igdbAboutSettled(s.appName);
  const aboutLoading =
    igdbPending ||
    (!effectiveDesc && !(aboutCache.has(key) || S.loadedRequirements.has(s.appName) || Boolean(epicDesc)));
  const sourceText = aboutSourceText(s, epicDesc, wikiText);
  const sourceHidden = aboutLoading || !effectiveDesc;

  // Anti-cheat titles keep the overlay off unless the reader opts in here.
  const antiCheat = gameAntiCheat(s, rawOf(s.appName));
  const antiCheatAllowed = overlayAntiCheatOverride(s.appName, s.originalTitle || s.title);
  const antiCheatNotifications = achGameNotificationsEnabled(s.appName, s.originalTitle || s.title);
  const antiCheatCard = antiCheat
    ? `
    <section class="gp-ac-notice${antiCheatAllowed ? " is-on" : ""}" id="gp-ac-notice">
      <div class="gp-ac-notice-head">
        <span class="gp-ac-notice-badge">${icon("shield", 15)}</span>
        <div class="gp-ac-notice-copy">
          <h4 class="gp-ac-notice-title">${t("drawer.acNoticeTitle")}</h4>
          <p class="gp-ac-notice-body">${t("drawer.acNoticeBody", { name: esc(antiCheat) })}</p>
        </div>
      </div>
      <p class="gp-ac-notice-safety">${t("drawer.acNoticeSafety")}</p>
      <div class="gp-ac-notice-toggles">
        <label class="gp-ac-notice-toggle${antiCheatAllowed ? " is-on" : ""}">
          <span class="switch">
            <input type="checkbox" data-act="toggle-anti-cheat-override"${antiCheatAllowed ? " checked" : ""} />
            <span class="track"></span>
          </span>
          <span class="gp-ac-notice-choice">
            <span class="gp-ac-notice-choice-label">${t("drawer.acNoticeToggle")}</span>
            <span class="gp-ac-notice-state" data-ac-state>${antiCheatAllowed ? t("drawer.acNoticeOn") : t("drawer.acNoticeOff")}</span>
          </span>
        </label>
        <label class="gp-ac-notice-toggle${antiCheatNotifications ? " is-on" : ""}">
          <span class="switch">
            <input type="checkbox" data-act="toggle-ach-game-notif" data-id="${esc(s.appName)}" data-title="${esc(s.title)}" data-steam-appid="${esc(achievementSteamAppIdFor(s.appName) ?? "")}"${antiCheatNotifications ? " checked" : ""} />
            <span class="track"></span>
          </span>
          <span class="gp-ac-notice-choice">
            <span class="gp-ac-notice-choice-label">${t("ach.gameNotifToggle")}</span>
            <span class="gp-ac-notice-state" data-ach-state>${antiCheatNotifications ? t("drawer.acNoticeNotifOn") : t("drawer.acNoticeNotifOff")}</span>
          </span>
        </label>
      </div>
    </section>`
    : "";

  // The EA App requirement is a launch fact, not an overlay setting: keep it in
  // its own card so the anti-cheat controls stay readable.
  const eaKey = isTauri && s.installed ? eaLaunchModeKey(s) : undefined;
  const eaDisabled = Boolean(eaKey && !S.eaDirectEnabled);
  const eaCached = eaKey ? eaLaunchModeCache.get(s.appName) : undefined;
  const eaPending = Boolean(eaKey && !eaDisabled && eaCached === undefined);
  const eaRequired = Boolean(
    eaKey && (eaDisabled || (eaCached && eaLaunchModeRequired(eaCached))),
  );
  const showEa = Boolean(eaKey && (eaPending || eaRequired));
  const eaSource = sourceOfKey(s.appName);
  const eaStore = storeLabelForSource(eaSource);
  const eaCard = showEa
    ? `<section class="gp-ea-notice" id="gp-ea-notice" data-app="${esc(s.appName)}">${eaNoticeContent(
        eaDisabled ? null : eaCached ?? null,
        eaDisabled,
        eaStore,
        eaSource === "ea",
      )}</section>`
    : "";
  if (eaPending && eaKey) void loadEaLaunchMode(s.appName, eaKey);
  const noticeStack = antiCheatCard || eaCard
    ? `<div class="gp-notice-stack">${antiCheatCard}${eaCard}</div>`
    : "";

  const genres = gameGenresFor(s.appName);
  const genresHtml = genres.length > 0
    ? `
    <div class="gp-about-genres">
      <div class="gp-about-genres-label">${icon("hash", 12)} <span>${esc(t("feat.genres"))}</span></div>
      <div class="gp-about-tags">
        ${genres.map((g) => `<span class="gp-tag">${esc(g)}</span>`).join("")}
      </div>
    </div>`
    : "";
  const igdbShotsHtml = renderIgdbMedia(s);
  const creditsHtml = renderIgdbCredits(s);
  const footHtml = (sourceText || creditsHtml)
    ? `
    <div class="gp-about-foot">
      <p class="hub-desc-source" id="hub-desc-source"${sourceHidden ? " hidden" : ""}>${sourceText}</p>
      ${creditsHtml}
    </div>`
    : "";

  return `
    <div id="hub-about-section">
      ${noticeStack}
      <section class="card gp-about-card">
        <h3 class="gp-section-title">${icon("info", 14)} <span>${t("drawer.aboutGame")}</span></h3>
        <div class="hub-desc-text" id="hub-desc-text">${
          aboutLoading
            ? `<div class="hub-desc-loading"><span class="spinner"></span><span>${t("drawer.loadingAbout")}</span></div>`
            : aboutMarkup(effectiveDesc ?? "") || `<p>${t("drawer.noDescription")}</p>`
        }</div>
        ${genresHtml}
        ${igdbShotsHtml}
        ${footHtml}
      </section>
    </div>`;
}

/**
 * Repaints only what IGDB feeds: the About block, similar games and the score
 * card. Called when the answer lands, where a full repaint used to rebuild the
 * whole tab and reset the scroll position for four small changes.
 */
export function repaintIgdbBlocks(appName: string): void {
  if (S.currentModalAppName !== appName) return;
  const s = summaryOf(appName);
  if (!s) return;
  if (S.activeDrawerTab === "specs") {
    const g = rawOf(appName);
    const reqData = S.loadedRequirements.get(appName);
    const featuresEl = document.getElementById("hub-features-list");
    if (featuresEl) {
      featuresEl.innerHTML = renderGameFeatures(s, g, gamePartner(s, g), gameAntiCheat(s, g), reqData, igdbTagsFor(appName));
    }
    const ctrlEl = document.getElementById("sys-ctrl-body");
    if (ctrlEl) {
      ctrlEl.innerHTML = renderControllerCard(s, g, reqData);
    }
    return;
  }
  if (S.activeDrawerTab !== "overview") return;
  const about = document.getElementById("hub-about-section");
  if (about) about.outerHTML = renderAboutSection(s);
  const similar = document.getElementById("hub-igdb-similar");
  if (similar) similar.innerHTML = renderIgdbSimilar(s);
  const critic = document.getElementById("drawer-critic-container");
  if (critic) {
    critic.innerHTML = renderCriticCard(
      S.loadedCritic.get(s.appName),
      S.loadingCriticFor.has(s.appName),
      igdbGameFor(s.appName)?.rating ?? null,
    );
    syncScoresCardVisibility();
  }
}

/** News is asked for once per game per session; the answer is kept so returning
 *  to the page paints it instead of a skeleton that would never fill. */
const newsCache = new Map<string, SteamNewsItem[]>();
const newsRequested = new Set<string>();

async function resolveNewsAppId(s: EpicSummary): Promise<string> {
  if (s.appName.startsWith("steam::")) return s.appName.slice(7);
  const fromDetails = S.steamDetails.get(s.appName)?.appId;
  if (fromDetails) return fromDetails;
  const steamCopy = gameVersionsOf(s.appName).find((v) => v.appName.startsWith("steam::"));
  if (steamCopy) return steamCopy.appName.slice(7);
  try {
    const hit = await steamFindStoreApp(s.originalTitle || s.title, "english");
    return hit?.appId ?? "";
  } catch {
    return "";
  }
}

async function loadGameNews(s: EpicSummary): Promise<void> {
  const appName = s.appName;
  if (newsRequested.has(appName)) return;
  newsRequested.add(appName);
  try {
    const appId = await resolveNewsAppId(s);
    const items = appId ? await steamNews(appId, 3) : [];
    newsCache.set(appName, items);
    if (S.currentModalAppName !== appName) return;
    const host = document.getElementById("gp-news");
    if (host) host.innerHTML = renderSteamNews(items);
  } catch {
    // A feed that cannot be read is not worth an error box: the block goes away,
    // and an empty list is remembered so it does not come back as a skeleton.
    newsCache.set(appName, []);
    if (S.currentModalAppName !== appName) return;
    const host = document.getElementById("gp-news");
    if (host) host.innerHTML = "";
  }
}

function renderOverviewNote(appName: string): string {
  const notes = notesForScope(appName);
  if (notes.length === 0) return "";
  const top = notes[0];
  const title = top.title.trim() || t("notes.untitled");
  const preview = top.body.trim() ? notePreview(top.body, 160) : "";
  return `
    <section class="gp-section gp-overview-note">
      <button type="button" class="card gp-overview-note-card" data-act="drawer-tab" data-tab="notes" data-id="${esc(appName)}" title="${esc(t("drawer.notes"))}">
        <span class="gp-overview-note-icon">${icon(top.pinned ? "pin" : "edit", 14)}</span>
        <span class="gp-overview-note-main">
          <span class="gp-overview-note-title">${esc(title)}</span>
          ${preview ? `<span class="gp-overview-note-body">${esc(preview)}</span>` : ""}
        </span>
        ${notes.length > 1 ? `<span class="gp-overview-note-count num">+${notes.length - 1}</span>` : ""}
      </button>
    </section>`;
}

/**
 * The personal half of the overview main column: the last session, pinned/latest
 * note and, when there is nothing at all, the card that explains the space.
 * Next achievements and Moments live in the right sidebar as dedicated widgets.
 *
 * It is a function of its own because it is the one block that changes while the
 * page is open: a session ends, the recorder writes it down, and the block is
 * painted again in place — repainting the whole tab would throw the reader's
 * scroll position away.
 */
function personalBlockHtml(s: EpicSummary, personalFirst: boolean): string {
  const noteCard = renderOverviewNote(s.appName);
  // Both sidebar widgets hold their place while they load; when they have answered and
  // there is genuinely nothing, the player gets a card that says what this space
  // is for instead of a silent gap. A recorded session or a note is a record
  // too: offering "your record starts here" under a last-session card that just
  // said "+2 trophies" contradicts itself.
  const settledEmpty =
    !sessionSummaryFor(s.appName) &&
    !cachedNotes().some((note) => note.scope === s.appName) &&
    S.loadedScreenshots.has(s.appName) &&
    (S.loadedScreenshots.get(s.appName)?.length ?? 0) === 0 &&
    S.loadedAchievements.has(s.appName) &&
    (S.loadedAchievements.get(s.appName)?.total_achievements ?? 0) === 0;
  const personalEmpty =
    personalFirst && settledEmpty
      ? `
        <section class="gp-section gp-personal-empty">
          <div class="card gp-personal-empty-card">
            <div class="gp-personal-empty-main">
              <div class="gp-personal-empty-title">${t("drawer.personalEmptyTitle")}</div>
              <div class="gp-personal-empty-desc">${t("drawer.personalEmptyDesc")}</div>
            </div>
            <button type="button" class="btn ghost small" data-act="drawer-tab" data-tab="screenshots" data-id="${esc(s.appName)}">${icon("camera", 13)} ${t("drawer.personalEmptyCta")}</button>
          </div>
        </section>`
      : "";
  return `${noteCard}${personalEmpty}`;
}

/** Paints the personal block and personal sidebar widgets again after a session ended or notes changed, if its page is open. */
export function repaintPersonalBlock(appName: string): void {
  if (S.currentModalAppName !== appName || S.activeDrawerTab !== "overview") return;
  const host = document.getElementById("gp-personal-block");
  const s = summaryOf(appName);
  if (!host || !s) return;
  const playtime = S.playtimeMap.get(s.appName)?.total_seconds ?? 0;
  host.innerHTML = personalBlockHtml(s, s.installed || playtime > 0);
  paintGameHeaderMeta(s, gamePartner(s, rawOf(appName)));
  const nextAchEl = document.getElementById("gp-next-ach");
  if (nextAchEl) nextAchEl.outerHTML = renderNextAchievements(appName);
  const momentsEl = document.getElementById("gp-moments");
  if (momentsEl) momentsEl.outerHTML = renderMomentsStrip(appName);
}

const eaLaunchModeCache = new Map<string, EaDirectProbe | null>();
const eaLaunchModeLoading = new Set<string>();

interface EaLaunchModeMeta {
  title: string;
}

function eaLaunchModeMeta(mode: EaDirectProbe["mode"]): EaLaunchModeMeta {
  if (mode === "direct" || mode === "legacy-direct" || mode === "ooa") {
    return { title: t("ea.launchMode.directTitle") };
  }
  if (mode === "legacy") {
    return { title: t("ea.launchMode.legacyTitle") };
  }
  return { title: t("ea.launchMode.eaAppTitle") };
}

function eaLaunchModeDescription(probe: EaDirectProbe): string {
  switch (probe.mode) {
    case "direct":
    case "legacy-direct":
      return t("ea.launchMode.directDesc");
    case "eaac":
      return t("ea.launchMode.eaacDesc");
    case "ooa":
      return t("ea.launchMode.ooaDesc");
    case "legacy":
      return t("ea.launchMode.legacyDesc");
    default:
      return "";
  }
}

function eaLaunchModeKey(s: EpicSummary): string | undefined {
  if (s.appName.startsWith("ea::")) return s.appName;
  return S.epicEaSource.get(s.appName) ?? S.epicBackendLaunch.get(s.appName);
}

/** Human label for the store that sold the primary copy. */
function storeLabelForSource(source: string): string {
  switch (source) {
    case "epic":
      return "Epic Games";
    case "steam":
      return "Steam";
    case "gog":
      return "GOG";
    case "amazon":
      return "Amazon Games";
    case "itch":
      return "itch.io";
    case "ea":
      return "EA App";
    case "ubisoft":
      return "Ubisoft Connect";
    case "xbox":
      return "Xbox";
    case "battlenet":
      return "Battle.net";
    case "riot":
      return "Riot Client";
    case "rockstar":
      return "Rockstar Games";
    default:
      return "Epic Games";
  }
}

function eaLaunchModeRequired(probe: EaDirectProbe): boolean {
  return probe.mode === "eaac" || probe.mode === "legacy";
}

function eaNoticeContent(
  probe: EaDirectProbe | null,
  disabled: boolean,
  storeName: string,
  isEaSource: boolean,
): string {
  const meta = eaLaunchModeMeta(disabled ? "eaac" : probe?.mode ?? "unavailable");
  const title = disabled ? t("ea.launchMode.eaAppTitle") : meta.title;
  const reason = disabled
    ? t("ea.launchMode.disabledDesc")
    : probe
      ? eaLaunchModeDescription(probe)
      : t("ea.launchMode.loading");
  const storeLine = isEaSource
    ? t("ea.launchMode.storeLineEa")
    : t("ea.launchMode.storeLine", { store: storeName });
  const action = disabled
    ? t("ea.launchMode.actionPlay")
    : probe?.mode === "legacy"
      ? t("ea.launchMode.actionInstall")
      : probe
        ? t("ea.launchMode.actionPlay")
        : "";
  const sourceLabel = isEaSource
    ? ""
    : `<span class="gp-ea-notice-source">${esc(t("ea.launchMode.sourceLabel", { store: storeName }))}</span>`;
  return `<span class="gp-ea-notice-badge">${storeLogo("ea", 20, "gp-ea-notice-logo")}</span>
    <div class="gp-ea-notice-copy">
      <div class="gp-ea-notice-head">
        <h4 class="gp-ea-notice-title">${esc(title)}</h4>
        ${sourceLabel}
      </div>
      <p class="gp-ea-notice-body">${esc(reason)}</p>
      <p class="gp-ea-notice-store">${esc(storeLine)}</p>
      ${action ? `<p class="gp-ea-notice-action">${icon("info", 13)}<span>${esc(action)}</span></p>` : ""}
    </div>`;
}

async function loadEaLaunchMode(appName: string, eaKey: string): Promise<void> {
  if (eaLaunchModeLoading.has(appName)) return;
  eaLaunchModeLoading.add(appName);
  try {
    const probe = await eaDirectProbe("ea", eaKey.slice(4));
    eaLaunchModeCache.set(appName, probe);
    const card = document.getElementById("gp-ea-notice");
    if (card?.dataset.app !== appName) return;
    if (!eaLaunchModeRequired(probe)) {
      const stack = card.parentElement;
      card.remove();
      if (stack && stack.children.length === 0) stack.remove();
      return;
    }
    const source = sourceOfKey(appName);
    card.outerHTML = `<section class="gp-ea-notice" id="gp-ea-notice" data-app="${esc(appName)}">${eaNoticeContent(
      probe,
      false,
      storeLabelForSource(source),
      source === "ea",
    )}</section>`;
  } catch {
    eaLaunchModeCache.set(appName, null);
    const card = document.getElementById("gp-ea-notice");
    if (card?.dataset.app !== appName) return;
    const stack = card.parentElement;
    card.remove();
    if (stack && stack.children.length === 0) stack.remove();
  } finally {
    eaLaunchModeLoading.delete(appName);
  }
}

/** Steam's store category for a game that takes workshop items. */
const STEAM_CAT_WORKSHOP = 30;

/** The rows inside the link card; repainted when Steam details arrive late. */
function gameLinkRows(s: EpicSummary): string {
  const storeTitle = s.originalTitle || s.title;
  const steamApp = s.appName.startsWith("steam::") ? s.appName.slice(7) : "";
  // The mod rows come from the shared table, so every store's game page opens
  // the same checked pages instead of a search the site no longer honours.
  // An app id means the game is on Steam, not that it takes workshop items:
  // the store category is the only signal that says the workshop exists.
  const categories = S.steamDetails.get(s.appName)?.categories ?? [];
  const externalModRows = modSourceLinks({
    title: storeTitle,
    steamAppId: steamApp,
    hasWorkshop: categories.includes(STEAM_CAT_WORKSHOP),
  })
    .filter((link) => link.key !== "nexus")
    .map((link) => ({ label: link.label, url: link.url, app: null as string | null }));

  const toolRows = gameToolLinks({ title: storeTitle, steamAppId: steamApp }).map((tool) => ({
    label:
      tool.app === "pcgamingwiki"
        ? t("drawer.pcgamingwiki")
        : tool.app === "steamdb"
          ? t("drawer.steamdb")
          : tool.app === "hltb"
            ? t("apps.hltb")
            : tool.label,
    url: tool.url,
    app: tool.app as string | null,
  }));

  const links = [...externalModRows, ...toolRows];
  return links
    .map((link) =>
      link.app
        ? `<button type="button" class="gp-link-row" data-act="open-game-tool-app" data-app="${esc(link.app)}" data-url="${esc(link.url)}" title="${esc(link.label)}">
            <span>${esc(link.label)}</span>${icon("external", 11)}
          </button>`
        : `<button type="button" class="gp-link-row" data-act="open-external-url" data-url="${esc(link.url)}" title="${esc(link.label)}">
            <span>${esc(link.label)}</span>${icon("external", 11)}
          </button>`,
    )
    .join("");
}

/** Small external-link card: mod sources, wiki and the Steam database. */
function renderGameLinks(s: EpicSummary): string {
  return sideCard(
    s.appName,
    "links",
    t("drawer.linksTitle"),
    "link",
    `<div class="gp-links" id="gp-links-body">${gameLinkRows(s)}</div>`,
  );
}

export function renderDrawerOverview(
  s: EpicSummary,
  partner: ThirdPartyLauncherInfo | null = null,
  antiCheat: string | null = null,
): string {
  const playtime = S.playtimeMap.get(s.appName)?.total_seconds ?? 0;
  const personalFirst = s.installed || playtime > 0;
  const personal = `<div id="gp-personal-block">${personalBlockHtml(s, personalFirst)}</div>`;
  const about = renderAboutSection(s);
  void loadGameNews(s);
  const cachedNews = newsCache.get(s.appName);
  const news = `<div id="gp-news">${renderSteamNews(cachedNews ?? null)}</div>`;
  // The two blocks live in their own containers: the painters that fill them late
  // must not overwrite each other's work.
  const hltbBlock = `<div id="drawer-hltb-container">${renderHltbCard(
    S.loadedHltb.get(s.appName),
    S.loadingHltbFor.has(s.appName),
  )}</div>`;
  const criticBlock = `<div id="drawer-critic-container">${renderCriticCard(
    S.loadedCritic.get(s.appName),
    S.loadingCriticFor.has(s.appName),
    igdbGameFor(s.appName)?.rating ?? null,
  )}</div>`;

  // The sidebar order is a global preference; a card with nothing to say is
  // dropped before sorting so the user never sees an empty slot.
  const sideCardList: Array<{ id: DrawerCardId; html: string }> = [
    { id: "achievements", html: renderNextAchievements(s.appName) },
    {
      id: "lengths",
      html: sideCard(s.appName, "lengths", t("hltb.times"), "clock", hltbBlock, {
        extraClass: "gp-lengths-card",
      }),
    },
    {
      id: "scores",
      html: sideCard(s.appName, "scores", t("critic.scoresTitle"), "star", criticBlock, {
        extraClass: "gp-critic-card",
      }),
    },
    { id: "moments", html: renderMomentsStrip(s.appName) },
    { id: "links", html: renderGameLinks(s) },
  ];
  const sideCards = sideCardList.filter((card) => card.html.trim().length > 0);
  const orderedSideCards = sortDrawerCards(sideCards)
    .map((card) => card.html)
    .join("");

  // Main column order:
  // 1. About Game (top)
  // 2. News
  // 3. Similar games
  // Four dedicated sidebar widgets in order:
  // 1. Next achievements (above estimated lengths)
  // 2. Estimated lengths (HowLongToBeat)
  // 3. Scores (IGDB / OpenCritic / Metacritic)
  // 4. Moments (below scores)
  return `
    <div class="hub-overview-layout">
      <div class="hub-overview-main">
        ${about}
        ${news}
        <div id="hub-igdb-similar">${renderIgdbSimilar(s)}</div>
        ${personal}
      </div>
      <aside class="hub-overview-sidebar">
        ${orderedSideCards}
      </aside>
    </div>`;
}

export function renderDrawerDlcs(s: EpicSummary): string {
  // Companion games: their client lists no add-ons, so the Steam store page of
  // the same title supplies the count and the browsing hand-off.
  if (isCompanionApp(s.appName)) {
    const details = S.steamDetails.get(s.appName);
    if (!details && !S.loadingReqFor.has(s.appName)) {
      void fetchAndRenderRequirements(s.appName, s.originalTitle || s.title);
      return loadingState(t("dlc.scanning"));
    }
    const count = details?.dlc.length ?? 0;
    if (count === 0) return emptyState("package", t("drawer.noDlc"), t("drawer.noDlcDesc"));
    const dlcStoreBtn = s.appName.startsWith("amazon::")
      ? ""
      : `<button class="btn ghost small" data-act="epic-store-page" data-id="${s.appName}">${icon("external", 13)} ${t("ctx.storePage")}</button>`;
    return `
      <div class="dlc-tab-content">
        <div class="row">
          <div class="row-main">
            <div class="row-title">${t("drawer.addonsCount", { count })}</div>
            <div class="row-meta">${t("drawer.addonsDesc")}</div>
          </div>
          <div class="row-actions">
            ${dlcStoreBtn}
          </div>
        </div>
      </div>`;
  }
  // Steam lists DLC ids only; names would need one store call per add-on, so the
  // tab reports the count and hands the browsing over to Steam.
  if (s.appName.startsWith("steam::")) {
    const details = S.steamDetails.get(s.appName);
    if (!details && !S.loadingReqFor.has(s.appName)) {
      void fetchAndRenderRequirements(s.appName, s.originalTitle || s.title);
      return loadingState(t("dlc.scanning"));
    }
    const count = details?.dlc.length ?? 0;
    if (count === 0) return emptyState("package", t("drawer.noDlc"), t("drawer.noDlcDesc"));
    return `
      <div class="dlc-tab-content">
        <div class="row">
          <div class="row-main">
            <div class="row-title">${t("steam.dlcCount", { count })}</div>
            <div class="row-meta">${t("steam.dlcDesc")}</div>
          </div>
          <div class="row-actions">
            <button class="btn ghost small" data-act="epic-store-page" data-id="${s.appName}">${icon("external", 13)} ${t("drawer.storeTitleSteam")}</button>
          </div>
        </div>
      </div>`;
  }
  if (s.appName.startsWith("gog::")) {
    const list = S.gogDlcCache.get(s.appName);
    if (!list) {
      ensureGogDlcs(s.appName);
      return loadingState(t("dlc.scanning"));
    }
    if (list.length === 0) return emptyState("package", t("drawer.noDlc"), t("drawer.noDlcDesc"));
    const storeBtn = `<button class="btn ghost small" data-act="epic-store-page" data-id="${esc(s.appName)}">${icon("external", 13)} ${t("drawer.storeTitleGog")}</button>`;
    const rows = list.map((dlc) => {
      const size = dlc.diskBytes > 0 ? fmtBytes(dlc.diskBytes) : "";
      const owned = dlc.owned
        ? `<span class="chip ok">${icon("check", 12)} ${t("gog.dlcOwned")}</span>`
        : `<span class="chip">${t("gog.dlcNotOwned")}</span>`;
      const installable = dlc.owned && dlc.installable && s.installed;
      const action = installable
        ? `<button class="btn ghost small" data-act="gog-install-dlc" data-id="${esc(s.appName)}" data-dlc="${esc(dlc.gameId)}">${icon("download", 13)} ${t("common.install")}</button>`
        : `<button class="btn ghost small" data-act="epic-store-page" data-id="${esc(s.appName)}">${icon("external", 13)} ${t("drawer.storeTitleGog")}</button>`;
      return `
        <div class="row">
          <div class="row-main">
            <div class="row-title">${esc(dlc.title)}</div>
            <div class="row-meta">${[size, owned].filter(Boolean).join(" • ")}</div>
          </div>
          <div class="row-actions">${action}</div>
        </div>`;
    }).join("");
    return `
      <div class="gp-toolbar">
        <div class="row-title">${t("drawer.addonsCount", { count: list.length })}</div>
        ${storeBtn}
      </div>
      <div class="list">${rows}</div>`;
  }
  const dlcRes = S.dlcCache.get(s.appName);
  if (S.dlcLoading && !dlcRes) return loadingState(t("dlc.scanning"));
  const allDlcs = dlcRes?.dlcs || [];
  const storeBtn = `<button class="btn ghost small" data-act="epic-store-page" data-id="${s.appName}">${icon("external", 13)} ${t("drawer.discoverDlc")}</button>`;
  if (allDlcs.length === 0) return `<div class="dlc-empty-panel">${emptyPanel("package", t("drawer.noDlc"), t("drawer.noDlcDesc"), storeBtn)}</div>`;

  const query = S.dlcSearchQuery.trim().toLowerCase();
  const filtered = query ? allDlcs.filter((d) => d.title.toLowerCase().includes(query)) : allDlcs;
  const rows = filtered.map((dlc) => {
    const downloadable = dlc.downloadable !== false;
    const sizeStr = dlc.size > 0 ? fmtBytes(dlc.size) : downloadable ? "—" : t("dlc.included");
    const thumb = dlc.image
      ? `<img class="row-thumb" src="${esc(dlc.image)}" alt="" loading="lazy" />`
      : `<span class="row-thumb gp-thumb-ph">${icon("layers", 14)}</span>`;
    const action = downloadable
      ? `<label class="switch" title="${dlc.installed ? t("common.uninstall") : t("common.install")}"><input type="checkbox" data-act="dlc-toggle-install" data-app="${esc(s.appName)}" data-dlc="${esc(dlc.appId)}" ${dlc.installed ? "checked" : ""} /><span class="track"></span></label>`
      : `<span class="chip ok" title="${t("drawer.dlcActiveTip")}">${icon("check", 12)} ${t("dlc.activeBadge")}</span>`;
    return `
      <div class="row">
        ${thumb}
        <div class="row-main"><div class="row-title" title="${esc(dlc.title)}">${esc(dlc.title)}</div><div class="row-meta">${esc(sizeStr)}</div></div>
        <div class="row-actions">${action}</div>
      </div>`;
  }).join("");

  return `
    <div class="gp-toolbar">
      <label class="search gp-search">${icon("search", 15)}<input id="dlc-drawer-search" placeholder="${t("drawer.searchDlc")}" value="${esc(S.dlcSearchQuery)}" spellcheck="false" autocomplete="off" /></label>
      ${storeBtn}
    </div>
    ${
      rows
        ? `<div class="list">${rows}</div>`
        : `<div class="list"><div class="row"><div class="row-meta">${t("ach.emptyTitle")}</div></div></div>`
    }`;
}

export function enrichAchievementsData(appName: string, data: EpicAchievementsData): void {
  const g = rawOf(appName);
  const raw = (g?.achievements || (g?.metadata as any)?.achievements) as any;
  const list = raw?.achievements || (Array.isArray(raw) ? raw : undefined);
  if (!Array.isArray(list)) return;
  const byName = new Map(data.achievements.map((a) => [a.name, a]));
  for (const item of list) {
    const meta = (item as any)?.achievement || item;
    if (!meta?.name) continue;
    const target = byName.get(meta.name);
    if (!target) continue;
    if (meta.hidden) target.hidden = true;
    if (typeof meta.isBase === "boolean") target.is_base = meta.isBase;
    else if (typeof meta.is_base === "boolean") target.is_base = meta.is_base;
    if (!target.display_name?.trim() && (meta.unlockedDisplayName || meta.unlocked_display_name)) {
      target.display_name = meta.unlockedDisplayName || meta.unlocked_display_name || "";
    }
    if (!target.description?.trim() && (meta.unlockedDescription || meta.unlocked_description)) {
      target.description = meta.unlockedDescription || meta.unlocked_description || "";
    }
    if (!target.icon_link?.trim() && (meta.unlockedIconLink || meta.unlocked_icon_link)) {
      target.icon_link = meta.unlockedIconLink || meta.unlocked_icon_link || "";
    }
  }
}

/** DLC AppIDs whose store art has already been requested this session. */
const achDlcArtRequested = new Set<string>();

/** Fills a set header after its DLC art arrives; the list itself is not
 *  re-rendered, so open sections and scroll stay where they are. */
function paintAchievementSetArt(dlcAppId: string, url: string): void {
  document.querySelectorAll<HTMLElement>(".ach-set-art[data-dlc-art]").forEach((holder) => {
    if (holder.dataset.dlcArt !== dlcAppId) return;
    let img = holder.querySelector<HTMLImageElement>("img");
    if (!img) {
      img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      holder.prepend(img);
    }
    img.src = url;
    holder.classList.add("has-art");
  });
}

/**
 * Steam Achievement Sets name the DLC but carry no art. The store's appdetails
 * call has the hashed header URL (new DLCs no longer have a stable unhashed
 * path), so prefetch one per DLC while the list renders. Rust caches the
 * payload; a failure leaves the package glyph in place.
 */
function ensureAchievementSetArt(data: EpicAchievementsData): void {
  if (!isTauri) return;
  const ids = [
    ...new Set(
      data.achievements
        .map((item) => Number(item.dlc_app_id) || 0)
        .filter((id) => id > 0)
        .map(String),
    ),
  ].filter((id) => !S.steamDlcArt.has(id) && !achDlcArtRequested.has(id));
  if (ids.length === 0) return;
  for (const id of ids) achDlcArtRequested.add(id);
  void (async () => {
    for (const id of ids) {
      try {
        const details = await steamGetGameDetails(id, steamLanguage(S.appLanguage));
        const url = details.headerImage || "";
        S.steamDlcArt.set(id, url);
        if (url) paintAchievementSetArt(id, url);
      } catch {
        // Keep the package glyph; do not retry on every repaint.
        S.steamDlcArt.set(id, "");
      }
    }
  })();
}

/**
 * Repaints the achievements tab without throwing away the list or detail
 * scroll position. Late notes, community answers and legacy migration data use
 * this instead of a full drawer repaint.
 */
export function repaintAchievementsTab(appName: string, force = false): void {
  if (S.currentModalAppName !== appName || S.activeDrawerTab !== "achievements") return;
  // The reader is typing: leave the textarea and its caret alone. A link add or
  // a note delete passes `force` because the focused field is about to be
  // replaced anyway.
  if (
    !force &&
    (document.activeElement?.id === "ach-note-input" ||
      document.activeElement?.id === "ach-guide-url-input")
  ) return;
  const s = summaryOf(appName);
  const content = document.getElementById("drawer-tab-content");
  if (!s || !content) return;
  const list = content.querySelector<HTMLElement>(".ach-list-container");
  const pane = document.getElementById("ach-detail-pane");
  const overlay = content.closest<HTMLElement>(".overlay");
  const personalWasOpen = Boolean(content.querySelector("details.ach-personal[open]"));
  const guidesWereOpen = Boolean(content.querySelector("details.ach-detail-guides[open]"));
  const listScroll = list?.scrollTop ?? 0;
  const paneScroll = pane?.scrollTop ?? 0;
  const pageScroll = overlay?.scrollTop ?? 0;
  content.innerHTML = renderDrawerAchievements(s);
  const nextList = content.querySelector<HTMLElement>(".ach-list-container");
  const nextPane = document.getElementById("ach-detail-pane");
  const nextPersonal = content.querySelector<HTMLDetailsElement>("details.ach-personal");
  const nextGuides = content.querySelector<HTMLDetailsElement>("details.ach-detail-guides");
  if (overlay) overlay.scrollTop = pageScroll;
  if (nextList) nextList.scrollTop = listScroll;
  if (nextPane) nextPane.scrollTop = paneScroll;
  if (nextPersonal) nextPersonal.open = personalWasOpen;
  if (nextGuides) nextGuides.open = guidesWereOpen;
}

/** A pin taken in the overlay repaints the open game page. */
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== "efxlve-ach-game-pins") return;
    const appName = S.currentModalAppName;
    if (appName && S.activeDrawerTab === "achievements") repaintAchievementsTab(appName);
  });
}

/** Another window wrote a note: the open achievement detail picks it up. */
onNotesChanged(() => {
  const appName = S.currentModalAppName;
  if (!appName) return;
  if (S.activeDrawerTab === "achievements") repaintAchievementsTab(appName);
  else if (S.activeDrawerTab === "overview") repaintPersonalBlock(appName);
});

/**
 * One achievement's Steam Community answers. Called when a detail opens, not
 * for the whole list: a hundred achievements must not become a hundred search
 * requests. The backend caches each query for a day.
 */
export function ensureAchievementCommunity(appName: string, achName: string): void {
  if (!isTauri) return;
  const data = S.loadedAchievements.get(appName);
  const item = data?.achievements.find((achievement) => achievement.name === achName);
  if (!item) return;
  if (
    item.hidden &&
    !isAchievementUnlocked(item) &&
    !S.revealedAchievements.has(`${appName}:${item.name}`)
  ) return;
  const custom = appName.startsWith("custom::")
    ? S.customGames.find((game) => game.id === appName)
    : undefined;
  const appId = appName.startsWith("steam::") ? appName.slice(7) : custom?.steamAppId;
  if (!appId) return;

  const key = `${appName}:${achName}`;
  if (S.achCommunity.has(key) || S.loadingAchCommunity.has(key)) return;
  S.loadingAchCommunity.add(key);
  void steamGetAchievementCommunity(appId, item.display_name || item.name)
    .then((response) => {
      S.achCommunity.set(key, response);
    })
    .catch(() => {
      S.achCommunity.set(key, { guides: [], threads: [], supported: false });
    })
    .finally(() => {
      S.loadingAchCommunity.delete(key);
      if (S.currentModalAppName !== appName || S.achDetail !== achName) return;
      repaintAchievementsTab(appName);
    });
}

/**
 * PowerPyx publishes a roadmap card per game. It is best effort and cached;
 * a miss is kept for a day so a page open does not hammer the site.
 */
export function ensurePowerPyxGuide(appName: string, title: string): void {
  if (!isTauri || S.powerpyxGuides.has(appName) || S.loadingPowerpyx.has(appName)) return;
  S.loadingPowerpyx.add(appName);
  void powerpyxGameGuide(title)
    .then((guide) => {
      S.powerpyxGuides.set(appName, guide);
    })
    .catch(() => {
      S.powerpyxGuides.set(appName, {
        supported: false,
        title: "",
        url: "",
        difficulty: "",
        time: "",
        missables: "",
      });
    })
    .finally(() => {
      S.loadingPowerpyx.delete(appName);
      if (S.currentModalAppName !== appName || S.activeDrawerTab !== "achievements" || S.achDetail) return;
      // Late data patches its own host; a full tab rebuild would throw the
      // reader back to the top of a long achievement list.
      const host = document.getElementById("ach-powerpyx-host");
      if (host) host.innerHTML = renderPowerPyxCard(S.powerpyxGuides.get(appName));
    });
}

/**
 * Store titles whose achievements may come from a local Steam API emulator:
 * the store itself has no set, but the game still imports Steamworks.
 */
function localEmulatorEligible(appName: string): boolean {
  const source = sourceOfKey(appName);
  return source === "epic" || source === "gog" || source === "amazon";
}

/**
 * Cheap local answer for the library's idle pass: whether this installed store
 * copy has an achievement source the page reads without the player asking.
 * That is a local emulator file, a manually enabled Steam definition list, or
 * the EOS SDK (Steam definitions plus the game's own unlock log). A Steamworks
 * game with no emulator still needs the setup card, so it stays out.
 */
export async function hasLocalAchievementSource(appName: string): Promise<boolean> {
  if (!localEmulatorEligible(appName) || !storeInstallDir(appName)) return false;
  const probe = await ensureAchievementProbe(appName);
  return Boolean(probe.emulator) || storeDefinitionSourceEnabled(appName) || (probe.eos && !probe.steamworks);
}

function storeInstallDir(appName: string): string | null {
  return summaryOf(appName)?.installPath ?? null;
}

/** Store name for the achievement copy; brand names are not translated. */
function achievementStoreLabel(appName: string): string {
  switch (sourceOfKey(appName)) {
    case "ea": return "EA App";
    case "ubisoft": return "Ubisoft Connect";
    case "xbox": return "Xbox";
    case "battlenet": return "Battle.net";
    case "riot": return "Riot Client";
    case "rockstar": return "Rockstar Games";
    case "gog": return "GOG";
    case "amazon": return "Amazon Games";
    case "itch": return "itch.io";
    case "steam": return "Steam";
    default: return "Epic Games";
  }
}

/** Short label for the source the list actually came from. */
function achievementSourceLabel(s: EpicSummary, data: EpicAchievementsData): string {
  if (data.data_source === "ra") return t("ach.raTitle");
  if (ubiAchSource.has(s.appName)) return "Ubisoft Connect";
  if (eaAchSource.has(s.appName)) return "EA App";
  if (rockstarAchSource.has(s.appName)) return "Rockstar Games";
  if (data.data_source === "definitions") {
    return eosLogSource.has(s.appName)
      ? t("ach.sourceLocalFile")
      : t("ach.sourceSteamDefinitions");
  }
  if (data.data_source === "local") return t("ach.sourceLocalFile");
  if (s.appName.startsWith("custom::")) return t("ach.sourceEmulator");
  return achievementStoreLabel(s.appName);
}

/**
 * Empty state with numbered setup steps. `emptyState` keeps its sentence in a
 * single paragraph; the Goldberg setup needs a real list so the numbers and
 * the wrapped lines stay readable.
 */
function achSetupState(
  iconName: IconName,
  title: string,
  intro: string,
  steps: string[],
  actions = "",
): string {
  const list = steps.length
    ? `<ol class="ach-setup-steps">${steps.map((step) => `<li>${esc(step)}</li>`).join("")}</ol>`
    : "";
  return `<div class="empty-state">
    <span class="empty-state-mark">${icon(iconName, 26)}</span>
    <h3>${title}</h3>
    <p>${intro}</p>
    ${list}
    ${actions ? `<div class="page-actions">${actions}</div>` : ""}
  </div>`;
}

function emptyAchievementProbe(): SteamAchievementProbe {
  return {
    appId: "",
    steamworks: false,
    dll: null,
    eos: false,
    eosDll: null,
    emulator: null,
  };
}

/** Manual Steam AppID for a store game whose title does not match Steam. */
function renderStoreAppIdEditor(s: EpicSummary): string {
  const current = storeSteamAppIdFor(s.appName);
  return `<div class="ach-source-card">
    <div class="ach-source-header">
      <span class="ach-source-title">${icon("hash", 14)} ${t("ach.appIdLabel")}</span>
      <button class="icon-btn" data-act="ach-appid-close" data-id="${esc(s.appName)}" title="${t("common.close")}">${icon("x", 12)}</button>
    </div>
    <div class="ach-source-desc">${esc(t("ach.appIdHint"))}</div>
    <div class="ach-source-custom-row">
      <input id="ach-store-appid-input" class="ach-custom-input" type="text" inputmode="numeric" autocomplete="off" value="${esc(current)}" placeholder="e.g. 1325200" />
      <button class="btn play small" data-act="ach-appid-save" data-id="${esc(s.appName)}">${t("common.save")}</button>
      ${current ? `<button class="btn ghost small" data-act="ach-appid-clear" data-id="${esc(s.appName)}">${t("common.delete")}</button>` : ""}
    </div>
  </div>`;
}

/**
 * Reads the install once per game: the Steamworks DLL and any emulator file.
 * The empty state paints from this cache; a miss starts one read and repaints
 * the open tab when it lands.
 */
function ensureAchievementProbe(
  appName: string,
  force = false,
): Promise<SteamAchievementProbe> {
  const cached = achievementProbeCache.get(appName);
  if (cached && !force) return Promise.resolve(cached);
  const pending = achievementProbePending.get(appName);
  if (pending) return pending;
  // An uninstalled game has no folder to read, but the probe remembers what it
  // found there, so the page keeps naming the real source.
  const installDir = storeInstallDir(appName);
  const job = steamAchievementProbe("", installDir, appName)
    .catch(() => emptyAchievementProbe())
    .then((probe) => {
      achievementProbeCache.set(appName, probe);
      achievementProbePending.delete(appName);
      // Only an idle tab may repaint: a running fetch paints its own answer.
      if (
        !S.loadingAchFor.has(appName) &&
        S.currentModalAppName === appName &&
        S.activeDrawerTab === "achievements" &&
        !S.achDetail
      ) {
        repaintAchievementsTab(appName);
      }
      return probe;
    });
  achievementProbePending.set(appName, job);
  return job;
}

/**
 * The Steam AppID for a store game: named by the install when a config is
 * already there, otherwise an exact Steam store title match.
 */
async function resolveStoreSteamAppId(
  appName: string,
  probe: SteamAchievementProbe,
): Promise<string> {
  // The player's explicit choice wins over the install file and the title
  // match: it is the only way to correct a delisted or renamed store page.
  const manual = storeSteamAppIdFor(appName);
  if (manual) return manual;
  if (probe.appId) return probe.appId;
  const title = summaryOf(appName)?.title ?? "";
  if (!title) return "";
  const hit = await steamFindStoreApp(title, steamLanguage(currentLanguage())).catch(
    () => null,
  );
  return hit?.appId ?? "";
}

/**
 * A store game whose own API returns no set: when a local emulator file is on
 * disk, the public Steam schema plus that file is the list. No emulator keeps
 * the empty state (which then offers the setup card).
 */
async function localEmulatorAchievements(
  appName: string,
  force: boolean,
): Promise<EpicAchievementsData | null> {
  const installDir = storeInstallDir(appName);
  if (!installDir) return null;
  const current = S.loadedAchievements.get(appName);
  // A running session polls; the native watcher already keeps the list fresh,
  // so an unchanged local answer needs no network call.
  if (!force && current?.data_source === "local" && current.achievements.length > 0) {
    return current;
  }
  let probe = await ensureAchievementProbe(appName, force);
  // A game that neither imports Steamworks nor carries an emulator file has no
  // local source; do not spend a store search on it.
  if (!probe.steamworks && !probe.emulator) return null;
  const steamAppId = await resolveStoreSteamAppId(appName, probe);
  if (!steamAppId) return null;
  if (!probe.emulator && steamAppId !== probe.appId) {
    // The AppID may name a global emulator save the first probe could not.
    probe = await steamAchievementProbe(steamAppId, installDir, appName)
      .then((found) => {
        achievementProbeCache.set(appName, found);
        return found;
      })
      .catch(() => probe);
  }
  if (!probe.emulator) return null;
  // The page uses this AppID for the community links and the source picker.
  if (probe.appId !== steamAppId) {
    probe = { ...probe, appId: steamAppId };
    achievementProbeCache.set(appName, probe);
  }
  const local = await steamGetEmulatorAchievements(
    steamAppId,
    force,
    installDir,
    currentLanguage(),
  ).catch(() => null);
  if (!local || local.achievements.length === 0) return null;
  local.data_source = "local";
  return local;
}

/**
 * EOS-only games write one line per unlock into their own log. The Steam list
 * names the achievements; this folds the log's unlock times into it so the
 * page shows real progress instead of a fully locked definition list.
 */
function applyEosLogUnlocks(
  data: EpicAchievementsData,
  unlocks: Record<string, number>,
): number {
  let changed = 0;
  for (const item of data.achievements) {
    const at = unlocks[item.name];
    if (at == null || item.unlocked) continue;
    const date = new Date(at * 1000);
    const iso = Number.isNaN(date.getTime())
      ? ""
      : date.toISOString().slice(0, 10);
    item.unlocked = true;
    item.progress = 1;
    item.unlock_date = iso || item.unlock_date;
    // The definition list was built while everything was locked, so the row
    // still carries the grey art; put the coloured picture on it.
    syncAchievementIcon(item);
    // An edit already folded the old store facts in; move them with the unlock
    // so re-applying the edit keeps the truth instead of clearing it again.
    if (item.store_unlocked !== undefined) {
      item.store_unlocked = true;
      item.store_progress = 1;
      item.store_unlock_date = iso || null;
    }
    changed += 1;
  }
  if (changed > 0) {
    data.user_unlocked = data.achievements.filter(isAchievementUnlocked).length;
    data.is_platinum =
      data.total_achievements > 0 &&
      data.user_unlocked >= data.total_achievements;
  }
  return changed;
}

/**
 * A game that keeps its achievements in Epic Online Services has no local
 * unlock file the launcher can read. The Steam definition list still names
 * every achievement, and the game's own log supplies the unlocked ones.
 */
async function storeDefinitionAchievements(
  appName: string,
  force: boolean,
): Promise<EpicAchievementsData | null> {
  const installDir = storeInstallDir(appName);
  const current = S.loadedAchievements.get(appName);
  // Definitions do not change during a session; only a manual refresh asks
  // the community page again.
  if (
    !force &&
    current?.data_source === "definitions" &&
    current.achievements.length > 0
  ) {
    return current;
  }
  const probe = await ensureAchievementProbe(appName, force);
  // The game's own EOS log outlives the install: a title that recorded even one
  // unlock is an EOS title with its folder gone. That log is also what names
  // the unlocks below, so it is read once here.
  const title = summaryOf(appName)?.title ?? "";
  const log = title ? await epicEosLogUnlocks(appName, title).catch(() => null) : null;
  const logUnlocks = log?.unlocks ?? {};
  const eos = probe.eos || Object.keys(logUnlocks).length > 0;
  // Automatically this list serves EOS-only titles. A Steamworks game gets it
  // when the player explicitly chose the manual definition source. The list is
  // read from Steam, not from the install folder, so an uninstalled game keeps
  // its page instead of falling back to an empty state.
  if (!storeDefinitionSourceEnabled(appName) && (!eos || probe.steamworks)) {
    return null;
  }
  const steamAppId = await resolveStoreSteamAppId(appName, probe);
  if (!steamAppId) return null;
  if (probe.appId !== steamAppId) {
    achievementProbeCache.set(appName, { ...probe, appId: steamAppId });
  }
  const definitions = await steamGetEmulatorAchievements(
    steamAppId,
    force,
    installDir ?? undefined,
    currentLanguage(),
  ).catch(() => null);
  if (!definitions || definitions.achievements.length === 0) return null;
  definitions.data_source = "definitions";
  // EOS-only titles have no store API to answer with progress. Their game log
  // names the unlocks, and the Rust cache keeps earlier sessions after the log
  // is replaced on the next launch.
  if (eos && !probe.steamworks && log) {
    applyEosLogUnlocks(definitions, logUnlocks);
    if (log.logPath || Object.keys(logUnlocks).length > 0) {
      eosLogSource.set(appName, title);
      // The log is this title's only progress source. Without the flag the
      // cover keeps showing the bare set size while the page shows the count.
      definitions.progress_known = true;
    }
  }
  return definitions;
}

/** Loads the local emulator set after the user accepts the empty-state card. */
export function useLocalAchievementSource(appName: string): void {
  setStoreDefinitionSource(appName, false);
  achievementProbeCache.delete(appName);
  void fetchAndRenderAchievements(appName, true);
}

/** Saves the manual AppID and reloads the page through it. */
export function applyStoreSteamAppId(appName: string, raw: string): boolean {
  if (!raw.trim()) {
    // An empty field means "go back to automatic detection"; the editor's
    // hint says so, and the Delete button does the same thing.
    clearStoreSteamAppIdForGame(appName);
    return true;
  }
  if (!setStoreSteamAppId(appName, raw)) return false;
  S.achStoreAppIdEditor = null;
  achievementProbeCache.delete(appName);
  void fetchAndRenderAchievements(appName, true);
  return true;
}

/** Drops the manual AppID and goes back to automatic detection. */
export function clearStoreSteamAppIdForGame(appName: string): void {
  clearStoreSteamAppId(appName);
  S.achStoreAppIdEditor = null;
  achievementProbeCache.delete(appName);
  void fetchAndRenderAchievements(appName, true);
}

/** Shows the Steam definition list without setting up an emulator. */
export function useStoreDefinitionSource(appName: string): void {
  setStoreDefinitionSource(appName, true);
  achievementProbeCache.delete(appName);
  void fetchAndRenderAchievements(appName, true);
}

/**
 * Writes the emulator definition file from the public Steam schema, then
 * reloads the page from it. The file is the emulator's own; Steam is untouched.
 */
export async function createEmulatorAchievements(appName: string): Promise<void> {
  if (!isTauri || emulatorSetupBusy.has(appName)) return;
  const summary = summaryOf(appName);
  const installDir = summary?.installPath;
  if (!installDir) return;
  emulatorSetupBusy.add(appName);
  try {
    const probe = await ensureAchievementProbe(appName, true);
    const steamAppId = await resolveStoreSteamAppId(appName, probe);
    if (!steamAppId) {
      toast(t("ach.noSupportDesc"), "err");
      return;
    }
    const path = await steamWriteEmulatorAchievements(
      steamAppId,
      installDir,
      currentLanguage(),
    );
    toast(path, "ok");
    achievementProbeCache.delete(appName);
    await fetchAndRenderAchievements(appName, true);
  } catch (error) {
    toast(String(error), "err");
  } finally {
    emulatorSetupBusy.delete(appName);
  }
}

/** Finds the EOS log once at launch; the session poll then reads it live. */
async function primeEosLogSource(appName: string): Promise<void> {
  const title = summaryOf(appName)?.title ?? "";
  if (!title) return;
  const log = await epicEosLogUnlocks(appName, title).catch(() => null);
  if (!log || (!log.logPath && Object.keys(log.unlocks).length === 0)) return;
  eosLogSource.set(appName, title);
  await refreshEosLogUnlocks(appName, title);
}

/** Reads the EOS log while the game runs and paints a newly found unlock. */
async function refreshEosLogUnlocks(appName: string, title: string): Promise<void> {
  const log = await epicEosLogUnlocks(appName, title).catch(() => null);
  const data = S.loadedAchievements.get(appName);
  if (!log || !data || data.data_source !== "definitions") return;
  const known = data.progress_known !== false;
  const source = Boolean(log.logPath || Object.keys(log.unlocks).length > 0);
  if (source) data.progress_known = true;
  const added = applyEosLogUnlocks(data, log.unlocks);
  // A log source that just appeared turns a metadata-only page into a known
  // count, even before the first unlock; repaint the card for it once.
  if (added === 0 && (known || !source)) return;
  applyAchievementEdits(appName, data);
  storeAchievementAnswer(appName, data);
  if (added > 0) {
    recordAchievementUnlocks(appName, data, {
      game: summaryOf(appName)?.title || appName,
      store: sourceOfKey(appName),
    });
    checkAndEmitNewStoreUnlocks(appName);
    recordSessionSummary(appName, { unlocked: added, at: Date.now() });
  }
  const summary = achievementSummaryFrom(appName, data);
  rememberAchievementSummary(appName, stripAchievementEdits(appName, summary));
  refreshAchievementSummary(appName);
}

/** Starts the native watcher for a running store game with an emulator file. */
async function startStoreEmulatorWatch(appName: string): Promise<void> {
  const installDir = storeInstallDir(appName);
  if (!installDir) return;
  const probe = await ensureAchievementProbe(appName, true);
  // A bare Steamworks DLL is not an emulator setup: without an AppID config or
  // an achievement file, a watcher would scan the folders all session for
  // nothing. The file may still appear on the first run after the config is in
  // place, so the watch starts before it exists in that case.
  if (!probe.emulator && !probe.appId) {
    // EOS-only titles have no local file to watch; their log is the live source.
    if (probe.eos && !probe.steamworks) void primeEosLogSource(appName);
    return;
  }
  const steamAppId = await resolveStoreSteamAppId(appName, probe);
  if (!steamAppId || !S.runningGames.has(appName)) return;
  storeEmulatorAppIds.set(appName, steamAppId);
  void steamSetAchievementNotifications(
    appName,
    achGameNotificationsEnabled(appName),
  ).catch(() => {});
  void steamStartEmulatorWatcher(
    steamAppId,
    installDir,
    currentLanguage(),
    appName,
  ).catch(() => {});
}

/** Steam AppID the achievement source panel should write to. */
export function achievementSteamAppIdFor(appName: string): string | null {
  if (appName.startsWith("steam::")) return appName.slice(7);
  if (appName.startsWith("custom::")) {
    return S.customGames.find((game) => game.id === appName)?.steamAppId?.trim() || null;
  }
  return achievementProbeCache.get(appName)?.appId || storeSteamAppIdFor(appName) || null;
}

type AchievementManageTab = "source" | "ra" | "state";

/**
 * One settings surface for the three achievement panels. Only the selected
 * panel is rendered, so source, RetroAchievements and launcher edits can no
 * longer stack into three cards above the list.
 */
function renderAchievementManagePanel(
  s: EpicSummary,
  tab: AchievementManageTab,
  body: string,
  canSource: boolean,
  canRa: boolean,
): string {
  const tabs: Array<{ id: AchievementManageTab; label: string; glyph: IconName }> = [];
  if (canSource) tabs.push({ id: "source", label: t("ach.sourceTitle"), glyph: "settings" });
  if (canRa) tabs.push({ id: "ra", label: t("ach.raTitle"), glyph: "globe" });
  tabs.push({ id: "state", label: t("ach.editorTitle"), glyph: "edit" });
  const title = tabs.length > 1 ? t("ach.manageTitle") : tabs[0].label;
  return `<div class="ach-manage">
    <div class="ach-manage-head">
      <span class="ach-manage-title">${icon("sliders", 14)} ${title}</span>
      <button class="icon-btn" data-act="ach-manage-close" data-id="${esc(s.appName)}" title="${t("common.close")}">${icon("x", 12)}</button>
    </div>
    ${tabs.length > 1
      ? `<div class="ach-manage-tabs" role="tablist">
      ${tabs.map((item) => `<button type="button" role="tab" aria-selected="${item.id === tab}" class="ach-manage-tab${item.id === tab ? " active" : ""}" data-act="ach-manage-tab" data-tab="${item.id}" data-id="${esc(s.appName)}">${icon(item.glyph, 13)}<span>${item.label}</span></button>`).join("")}
    </div>`
      : ""}
    <div class="ach-manage-body">${body}</div>
  </div>`;
}

export function renderDrawerAchievements(s: EpicSummary): string {
  const isPlat = isAppPlatinum(s.appName);
  const partner = gamePartner(s, rawOf(s.appName));
  // RetroAchievements is offered for custom (user-added) games only: those are
  // the emulated titles a store never had a set for.
  const raEnabled = s.appName.startsWith("custom::");
  const raMapping = raEnabled ? raGameFor(s.appName) : undefined;
  const raPanel = raEnabled && S.raPanelOpen === s.appName ? renderRaPanel(s) : "";
  // In-game unlocks fail silently while the Windows service is off; say so
  // right above the Xbox set instead of only on the Accounts page.
  const xboxService = s.appName.startsWith("xbox::") ? xboxServiceNotice() : "";

  if (S.loadingAchFor.has(s.appName)) return loadingState(t("ach.loadingStore"));
  const data = S.loadedAchievements.get(s.appName);
  if (!data) {
    void fetchAndRenderAchievements(s.appName);
    return loadingState(t("ach.checking"));
  }

  if (data.achievements.length === 0) {
    const raAction = raEnabled
      ? `<button class="btn ghost small" data-act="ra-panel" data-id="${esc(s.appName)}">${icon("globe", 13)}<span>${esc(t("ach.raTitle"))}</span></button>`
      : "";
    const appIdEditor =
      S.achStoreAppIdEditor === s.appName ? renderStoreAppIdEditor(s) : "";
    const withPanel = (html: string): string => `${appIdEditor}${raPanel}${html}`;
    // Epic copies of Ubisoft games: Epic ships no achievement set for some of
    // them (Watch Dogs), so the local Ubisoft Connect cache is the source.
    if (sourceOfKey(s.appName) === "epic" && partner?.type === "ubisoft") {
      const openClient = `<button class="btn ghost small" data-act="companion-open" data-id="ubisoft">${icon("external", 13)} ${t("accounts.openClient")}</button>`;
      const install = `<button class="btn play small" data-act="epic-play" data-id="${esc(s.appName)}">${icon("download", 13)} ${t("drawer.launchInstallWith", { name: "Ubisoft Connect" })}</button>`;
      return withPanel(emptyState(
        "gamepad-2",
        t("ach.ubiEpicTitle"),
        s.installed ? t("ach.ubiEpicEmptyInstalled") : t("ach.ubiEpicEmptyNotInstalled"),
        `${s.installed ? openClient : install}${raAction}`,
      ));
    }
    // Ubisoft's list comes from Connect: the local archive when present, or the
    // account's achievement service. A catalog-only title may have neither yet.
    if (s.appName.startsWith("ubisoft::")) {
      const refresh = `<button class="btn ghost small" data-act="ach-refresh" data-id="${esc(s.appName)}">${icon("refresh", 13)} ${t("ach.refreshData")}</button>`;
      return withPanel(emptyState(
        "gamepad-2",
        t("ach.ubiTitle"),
        t("ach.ubiDesc"),
        `<button class="btn ghost small" data-act="companion-open" data-id="ubisoft">${icon("external", 13)} ${t("accounts.openClient")}</button>${refresh}${raAction}`,
      ));
    }
    // EA games ship achievements through the EA account service; a title with
    // no achievement set of its own stays empty here.
    if (s.appName.startsWith("ea::")) {
      return withPanel(emptyState("trophy", t("ach.eaTitle"), t("ach.eaDesc"), raAction));
    }
    // Epic ships no achievement set for some EA titles. The EA App set for the
    // same account is the fallback; this is the state when that set is empty too.
    if (sourceOfKey(s.appName) === "epic" && partner?.type === "ea") {
      const openClient = `<button class="btn ghost small" data-act="companion-open" data-id="ea">${icon("external", 13)} ${t("accounts.openClient")}</button>`;
      const install = `<button class="btn play small" data-act="epic-play" data-id="${esc(s.appName)}">${icon("download", 13)} ${t("drawer.launchInstallWith", { name: "EA App" })}</button>`;
      const refresh = `<button class="btn ghost small" data-act="ach-refresh" data-id="${esc(s.appName)}">${icon("refresh", 13)} ${t("ach.refreshData")}</button>`;
      return withPanel(emptyState(
        "gamepad-2",
        t("ach.eaEpicTitle"),
        t(s.installed ? "ach.eaEpicEmptyInstalled" : "ach.eaEpicEmptyNotInstalled"),
        `${s.installed ? openClient : install}${refresh}${raAction}`,
      ));
    }
    if (partner) {
      return withPanel(emptyState("gamepad-2", t("ach.partnerTitle", { name: esc(partner.name) }), t("ach.partnerDesc", { name: `<strong>${esc(partner.name)}</strong>` }), raAction));
    }
    // A store title can still carry achievements through Steamworks. Read the
    // install once and offer the local source only when a file really exists.
    if (localEmulatorEligible(s.appName)) {
      const store = achievementStoreLabel(s.appName);
      const probe = achievementProbeCache.get(s.appName);
      if (!probe) {
        void ensureAchievementProbe(s.appName);
        return withPanel(emptyState("trophy", t("ach.noSupportTitle"), t("ach.noSupportDesc"), raAction));
      }
      if (probe.emulator) {
        return withPanel(emptyState(
          "hard-drive",
          t("ach.swLocalTitle"),
          esc(t("ach.swLocalDesc", { store })),
          `<button class="btn play small" data-act="ach-use-emulator" data-id="${esc(s.appName)}">${icon("check", 13)} ${t("ach.swUse")}</button>`,
        ));
      }
      if (probe.steamworks) {
        const generate = s.installed
          ? `<button class="btn ghost small" data-act="ach-generate-definitions" data-id="${esc(s.appName)}">${icon("download", 13)} ${t("ach.swGenerate")}</button>`
          : "";
        const showDefinitions = `<button class="btn ghost small" data-act="ach-show-definitions" data-id="${esc(s.appName)}">${icon("list", 13)} ${t("ach.showDefinitions")}</button>`;
        const appIdButton = `<button class="btn ghost small" data-act="ach-appid-open" data-id="${esc(s.appName)}">${icon("hash", 13)} ${t("ach.appIdLabel")}</button>`;
        return withPanel(achSetupState(
          "package",
          t("ach.swMissingTitle", { store }),
          t("ach.swMissingDesc", { store }),
          [t("ach.swStep1"), t("ach.swStep2"), t("ach.swStep3")],
          `${generate}${showDefinitions}${appIdButton}`,
        ));
      }
      if (probe.eos) {
        const appIdButton = `<button class="btn ghost small" data-act="ach-appid-open" data-id="${esc(s.appName)}">${icon("hash", 13)} ${t("ach.appIdLabel")}</button>`;
        return withPanel(emptyState(
          "globe",
          t("ach.eosTitle"),
          esc(t("ach.eosDesc", { store })),
          `${appIdButton}<button class="btn ghost small" data-act="ach-refresh" data-id="${esc(s.appName)}">${icon("refresh", 13)} ${t("ach.refreshData")}</button>${raAction}`,
        ));
      }
      if (s.installed) {
        return withPanel(emptyState(
          "trophy",
          t("ach.swUnsupportedTitle", { store }),
          esc(t("ach.swUnsupportedDesc")),
          raAction,
        ));
      }
    }
    return withPanel(emptyState("trophy", t("ach.noSupportTitle"), t("ach.noSupportDesc"), raAction));
  }

  enrichAchievementsData(s.appName, data);
  ensureAchievementSetArt(data);
  // Move the old per-achievement localStorage notes into the shared notes file
  // once; the repaint shows them as soon as the writes land.
  ensureLegacyAchievementNotes(s.appName, () => repaintAchievementsTab(s.appName));

  const customGame = s.appName.startsWith("custom::") ? S.customGames.find((g) => g.id === s.appName) : undefined;
  // A store set read through a local emulator still points at the Steam app
  // for the community links and the source picker.
  const localSteamAppId =
    data.data_source === "local" || data.data_source === "definitions"
      ? achievementProbeCache.get(s.appName)?.appId || null
      : null;
  const targetSteamAppId = s.appName.startsWith("steam::") ? s.appName.slice(7) : (customGame?.steamAppId || localSteamAppId);
  const isMaskedHidden = (a: (typeof data.achievements)[number]): boolean =>
    Boolean(a.hidden) &&
    !isAchievementUnlocked(a) &&
    !S.revealedAchievements.has(`${s.appName}:${a.name}`);

  ensurePowerPyxGuide(s.appName, s.originalTitle || s.title);
  const hasDlc = data.achievements.some((a) => !a.is_base);
  const effectiveUnlocked = data.user_unlocked;
  const effectiveXp = data.user_xp;
  const pct = data.total_achievements > 0 ? Math.round((effectiveUnlocked / data.total_achievements) * 100) : 0;
  const achStats = achievementStats(data.achievements);
  const nearCount = data.achievements.filter((a) => {
    const progress = achievementProgress(a);
    return !isMaskedHidden(a) && !isAchievementUnlocked(a) && progress >= 0.5 && progress < 1;
  }).length;
  const hiddenCount = data.achievements.filter((a) => Boolean(a.hidden)).length;
  // Only the edits that actually change the answer: an "unlocked" edit the
  // store already agrees with is not a visible difference.
  const editedCount = data.achievements.filter((a) => Boolean(a.user_state)).length;
  if (S.activeAchFilter === "near" && nearCount === 0) S.activeAchFilter = "all";
  if (S.activeAchFilter === "hidden" && hiddenCount === 0) S.activeAchFilter = "all";
  if (S.activeAchFilter === "edited" && editedCount === 0) S.activeAchFilter = "all";
  const playtime = libraryPlaytime(s);
  const hltb = S.loadedHltb.get(s.appName);
  const remainingHours = estimateRemainingHours(achStats, playtime.seconds, hltb?.completionist);
  const estimate = remainingHours != null ? Math.max(1, Math.round(remainingHours)) : null;
  const remaining = Math.max(0, data.total_achievements - effectiveUnlocked);
  // Epic ships the platinum award with the day it was earned; the summary can
  // say when the set was completed instead of only that it is complete.
  const platinumAward = (data.user_awards || []).find(
    (award) => (award.awardType || "").toUpperCase() === "PLATINUM",
  );
  const platinumAwardDate = platinumAward
    ? fmtAchDate(platinumAward.unlockedDateTime)
    : "";
  // Epic ships the share of players who completed the set; a 0 percent answer
  // means "not reported", not "nobody".
  const platinumRarityValue = Number(data.platinum_rarity?.percent);
  const platinumRarity =
    Number.isFinite(platinumRarityValue) && platinumRarityValue > 0
      ? platinumRarityValue
      : null;
  const query = S.achSearchQuery.trim().toLowerCase();

  const filtered = data.achievements.filter((a) => {
    const unlocked = isAchievementUnlocked(a);
    if (S.activeAchFilter === "unlocked" && !unlocked) return false;
    if (S.activeAchFilter === "locked" && unlocked) return false;
    if (S.activeAchFilter === "hidden" && !a.hidden) return false;
    if (S.activeAchFilter === "edited" && !a.user_state) return false;
    if (S.activeAchFilter === "near") {
      const progress = achievementProgress(a);
      if (unlocked || progress < 0.5 || progress >= 1) return false;
    }
    if (S.achTierFilter !== "all" && getAchTier(a) !== S.achTierFilter) return false;
    if (query) {
      const inTitle = (a.display_name || a.name).toLowerCase().includes(query);
      if (!inTitle && !(a.description || "").toLowerCase().includes(query)) return false;
    }
    return true;
  });
  const sorted = [...filtered].sort((a, b) => {
    if (S.achSortOrder === "rarity") return (a.rarity?.percent ?? 100) - (b.rarity?.percent ?? 100);
    if (S.achSortOrder === "xp") return b.xp - a.xp;
    if (S.achSortOrder === "date") {
      return (b.unlock_date ? new Date(b.unlock_date).getTime() : 0) - (a.unlock_date ? new Date(a.unlock_date).getTime() : 0);
    }
    return 0;
  });

  const tiers = { platinum: [0, 0], gold: [0, 0], silver: [0, 0], bronze: [0, 0] } as Record<string, [number, number]>;
  let unlockedCount = 0;
  for (const a of data.achievements) {
    const tier = tiers[getAchTier(a)];
    const u = isAchievementUnlocked(a);
    tier[0]++;
    if (u) { tier[1]++; unlockedCount++; }
  }

  // Unrevealed hidden achievements stay in the normal list as masked rows.
  // Their names, rarity and tier are withheld until the player reveals them.
  const visibleItems = sorted;
  const pinnedNames = new Set(pinnedAchievements(s.appName));
  const unpinnedItems = visibleItems.filter((a) => !pinnedNames.has(a.name));
  const pinnedHtml = renderPinnedAchievements(data.achievements, s);
  // A search with no hits still needs the empty panel; a pinned-only list is
  // already content, so it does not.
  const listHtml =
    unpinnedItems.length > 0 || !pinnedHtml
      ? renderAchievementSections(unpinnedItems, s, hasDlc, data.achievements)
      : "";
  // Opening the tab should land on something useful. The best next target is
  // the default; a filter that hides the open item falls back to the first
  // row on screen, so the rail always matches the list.
  const selectedVisible = S.achDetail
    ? visibleItems.find((a) => a.name === S.achDetail)
      // A pinned achievement stays selectable even when the active filter hides
      // it from the list, because the pinned section still shows its row.
      ?? (pinnedNames.has(S.achDetail)
        ? data.achievements.find((a) => a.name === S.achDetail)
        : undefined)
    : undefined;
  if (!selectedVisible) {
    const next = nextAchievements(visibleItems, 1)[0];
    S.achDetail = next?.name ?? visibleItems[0]?.name ?? null;
  }
  const detailItem = S.achDetail
    ? data.achievements.find((a) => a.name === S.achDetail)
    : undefined;
  if (S.achDetail && !detailItem) S.achDetail = null;
  if (detailItem && !isMaskedHidden(detailItem)) {
    ensureAchievementCommunity(s.appName, detailItem.name);
  }
  const detailIndex = detailItem ? visibleItems.findIndex((a) => a.name === detailItem.name) : -1;
  const neighbourOf = (a: (typeof data.achievements)[number] | undefined) =>
    a
      ? {
          name: a.name,
          title: isMaskedHidden(a) ? t("ach.hiddenName") : a.display_name || a.name,
        }
      : undefined;
  const detailPosition = detailItem && detailIndex >= 0
    ? {
        index: detailIndex + 1,
        total: visibleItems.length,
        prev: neighbourOf(visibleItems[detailIndex - 1]),
        next: neighbourOf(visibleItems[detailIndex + 1]),
      }
    : undefined;
  const showPlat = tiers.platinum[0] > 0 || isPlat || Boolean(data.is_platinum);
  const platTotal = tiers.platinum[0] > 0 ? tiers.platinum[0] : showPlat ? 1 : 0;
  const platUnlocked = tiers.platinum[0] > 0 ? tiers.platinum[1] : isPlat ? 1 : 0;
  // A chip filters only when the tier really holds achievements. The synthetic
  // platinum slot (a game without a platinum trophy) stays a plain indicator,
  // so clicking it cannot filter the list down to nothing.
  const tierChip = (
    tier: "platinum" | "gold" | "silver" | "bronze",
    cls: string,
    label: string,
    glyph: string,
    done: number,
    total: number,
    clickable = true,
  ): string =>
    total > 0
      ? clickable
        ? `<button type="button" class="ach-tier-mini ${cls} ${done >= total ? "complete" : ""} ${S.achTierFilter === tier ? "active" : ""}" data-act="ach-tier-filter" data-tier="${tier}" title="${esc(label)}" aria-pressed="${S.achTierFilter === tier}">${glyph}<span>${esc(label)}</span><strong class="tabular-nums">${done}/${total}</strong></button>`
        : `<span class="ach-tier-mini static ${cls} ${done >= total ? "complete" : ""}" title="${esc(label)}">${glyph}<span>${esc(label)}</span><strong class="tabular-nums">${done}/${total}</strong></span>`
      : "";
  const filterChip = (val: string, label: string, n: number, glyph: IconName, disabled = false): string =>
    `<button class="tab ach-status-chip${S.activeAchFilter === val ? " active" : ""}${disabled ? " is-disabled" : ""}" data-act="ach-filter" data-val="${val}"${disabled ? ' disabled aria-disabled="true"' : ""}>${icon(glyph, 12)}<span>${label}</span><span class="count">${n}</span></button>`;

  const sourceNote = ubiAchSource.has(s.appName)
    ? `<div class="ach-source-note">${icon("info", 13)}<span>${t("ach.ubiEpicDesc")}</span></div>`
    : eaAchSource.has(s.appName)
      ? `<div class="ach-source-note">${icon("info", 13)}<span>${t("ach.eaEpicDesc")}</span></div>`
      : rockstarAchSource.has(s.appName)
        ? `<div class="ach-source-note">${icon("info", 13)}<span>${t("ach.rockstarEpicDesc")}</span></div>`
        : data.data_source === "definitions"
          ? eosLogSource.has(s.appName)
            ? `<div class="ach-source-note">${icon("info", 13)}<span>${esc(t("ach.eosLogNote"))}</span></div>`
            : `<div class="ach-source-note">${icon("list", 13)}<span>${esc(t("ach.definitionsSourceNote"))}</span></div>`
          : "";

  // Platinum celebration: glow, ring, sparkles, particle burst and a one-shot
  // shine sweep (the sweep only runs on the first paint of the page). Xbox's
  // BaseGame completion counts as its platinum, so the same cup is shown.
  const platOverview = isPlat;
  const platCup = platinumCup(28, !platShineDone);
  if (platOverview) platShineDone = true;

  if (targetSteamAppId) {
    if (!steamAchSourceCache.has(s.appName)) {
      void steamGetAchievementSource(targetSteamAppId).then((cfg) => {
        steamAchSourceCache.set(s.appName, cfg);
        if (S.achSourceModalOpen === s.appName) {
          const content = document.getElementById("drawer-tab-content");
          if (content) content.innerHTML = renderDrawerAchievements(s);
        }
      });
    }
  }

  const srcCfg = steamAchSourceCache.get(s.appName) ?? { mode: "auto" };
  const detectedPath = srcCfg.detectedPath;
  const canManageSource = Boolean(targetSteamAppId);
  const sourceBody = S.achSourceModalOpen === s.appName && canManageSource
    ? `<div class="ach-source-desc">${t("ach.sourceDesc")}</div>
        <div class="ach-source-modes">
          <label class="radio-label">
            <input type="radio" name="ach-source-mode" value="auto" ${srcCfg.mode === "auto" ? "checked" : ""} data-act="ach-mode-change" data-id="${s.appName}" />
            <span>${t("ach.modeAuto")}</span>
          </label>
          <label class="radio-label">
            <input type="radio" name="ach-source-mode" value="custom" ${srcCfg.mode === "custom" ? "checked" : ""} data-act="ach-mode-change" data-id="${s.appName}" />
            <span>${t("ach.modeCustom")}</span>
          </label>
          <label class="radio-label">
            <input type="radio" name="ach-source-mode" value="disabled" ${srcCfg.mode === "disabled" ? "checked" : ""} data-act="ach-mode-change" data-id="${s.appName}" />
            <span>${t("ach.modeDisabled")}</span>
          </label>
        </div>
        ${srcCfg.mode === "auto"
          ? (detectedPath
            ? `<div class="ach-source-detected">${icon("check", 12)} <span>${t("ach.detectedPath", { path: esc(detectedPath) })}</span></div>`
            : `<div class="ach-source-not-found">${icon("info", 12)} <span>${t("ach.noPathDetected")}</span></div>`)
          : ""}
        ${srcCfg.mode === "custom"
          ? `<div class="ach-source-custom-row">
              <input type="text" id="ach-custom-path-input" class="ach-custom-input" placeholder="${t("ach.customPathPlaceholder")}" value="${esc(srcCfg.customPath ?? "")}" />
              <button class="btn small play" data-act="ach-source-save" data-id="${s.appName}">${t("ach.saveSource")}</button>
            </div>`
          : ""}`
    : "";

  const manageTab: AchievementManageTab | null =
    S.achSourceModalOpen === s.appName && canManageSource ? "source"
    : S.raPanelOpen === s.appName && raEnabled ? "ra"
    : S.achEditPanelOpen === s.appName ? "state"
    : null;
  const manageBody = manageTab === "source" ? sourceBody
    : manageTab === "ra" ? renderRaPanel(s, false)
    : manageTab === "state" ? renderAchievementEditorCard(s, data, false)
    : "";
  const managePanel = manageTab
    ? renderAchievementManagePanel(s, manageTab, manageBody, canManageSource, raEnabled)
    : "";

  const detailKey = detailItem ? `${s.appName}:${detailItem.name}` : "";
  const detailPane = detailItem
    ? renderAchievementDetail({
        summary: s,
        data,
        item: detailItem,
        steamAppId: targetSteamAppId,
        community: S.achCommunity.get(detailKey) ?? null,
        communityLoading: S.loadingAchCommunity.has(detailKey),
        position: detailPosition,
      })
    : renderAchSidePanel({ summary: s, data, steamAppId: targetSteamAppId });

  const notifEnabled = achGameNotificationsEnabled(s.appName, s.originalTitle || s.title);
  const sourceLabel = achievementSourceLabel(s, data);
  const defaultManageTab: AchievementManageTab = canManageSource
    ? "source"
    : raEnabled
      ? "ra"
      : "state";
  const overview = `
    <section class="ach-overview${platOverview ? " platinum" : ""}">
      <div class="ach-overview-head">
        <div class="ach-summary-percent${platOverview ? " plat" : ""}">${platOverview ? platCup : `${pct}%`}</div>
        <div class="ach-summary-info">
          <div class="ach-summary-count">${effectiveUnlocked} <span>/ ${data.total_achievements}</span></div>
          <div class="ach-summary-label">${platOverview ? t("ach.platinumComplete") : t("drawer.achievements")}</div>
          ${data.total_xp > 0 && !platOverview ? `<div class="ach-summary-xp tabular-nums">${effectiveXp.toLocaleString()} / ${data.total_xp.toLocaleString()} XP</div>` : ""}
          ${platinumAwardDate ? `<div class="ach-summary-award">${icon("crown", 11)}<span>${esc(t("ach.platinumAwarded", { date: platinumAwardDate }))}</span></div>` : ""}
          ${platinumRarity != null ? `<div class="ach-summary-award" title="${esc(t("ach.platRarityHint"))}">${icon("users", 11)}<span>${esc(t("ach.platRarity", { n: fmtDecimal1(platinumRarity) }))}</span></div>` : ""}
        </div>
        <div class="ach-summary-stats">
          ${remaining > 0 ? `<div class="ach-stat"><span class="ach-stat-label">${esc(t("ach.statRemaining"))}</span><strong class="ach-stat-value tabular-nums">${remaining}</strong></div>` : ""}
          ${achStats.rarestUnlocked != null ? `<div class="ach-stat"><span class="ach-stat-label">${esc(t("ach.statRarest"))}</span><strong class="ach-stat-value tabular-nums">%${fmtDecimal1(achStats.rarestUnlocked)}</strong></div>` : ""}
          ${estimate != null ? `<div class="ach-stat" title="${esc(t("ach.insightEstimateHint"))}"><span class="ach-stat-label">${esc(t("ach.statEstimate"))}</span><strong class="ach-stat-value tabular-nums">~${fmtHours(estimate)} ${t("common.hoursShort")}</strong></div>` : ""}
          ${data.user_marked ? `<div class="ach-stat" title="${esc(t("ach.userMarkedHint"))}"><span class="ach-stat-label">${esc(t("ach.statMarked"))}</span><strong class="ach-stat-value tabular-nums">${data.user_marked}</strong></div>` : ""}
          ${data.user_cleared ? `<div class="ach-stat" title="${esc(t("ach.userClearedHint"))}"><span class="ach-stat-label">${esc(t("ach.statCleared"))}</span><strong class="ach-stat-value tabular-nums">${data.user_cleared}</strong></div>` : ""}
        </div>
        <div class="ach-summary-actions">
          <button class="icon-btn${notifEnabled ? "" : " is-off"}" data-act="toggle-ach-game-notif" data-id="${esc(s.appName)}" data-title="${esc(s.title)}" data-steam-appid="${esc(targetSteamAppId ?? "")}" title="${esc(t("ach.gameNotifToggle"))}" aria-pressed="${notifEnabled}">${icon(notifEnabled ? "bell" : "bell-off", 14)}</button>
          <button class="icon-btn" data-act="ach-refresh" data-id="${esc(s.appName)}" title="${esc(t("ach.refreshData"))}">${icon("refresh", 14)}</button>
          <button class="icon-btn" data-act="ach-manage" data-id="${esc(s.appName)}" data-tab="${manageTab ?? defaultManageTab}" title="${esc(t("ach.manageTitle"))}">${icon("sliders", 14)}</button>
          ${data.data_source === "definitions" ? `<button class="icon-btn ${S.achStoreAppIdEditor === s.appName ? "active" : ""}" data-act="ach-appid-open" data-id="${esc(s.appName)}" title="${esc(t("ach.appIdLabel"))}">${icon("hash", 14)}</button>` : ""}
          ${isCompanionApp(s.appName) || ubiAchSource.has(s.appName) || eaAchSource.has(s.appName) || rockstarAchSource.has(s.appName) ? "" : `<button class="icon-btn" data-act="open-store-achievements" data-id="${esc(s.appName)}" title="${esc(t("ach.viewInStore"))}">${icon("external", 14)}</button>`}
        </div>
      </div>
      <div class="ach-overview-progress"><span style="width:${pct}%"></span></div>
      <div class="ach-overview-foot">
        <div class="ach-tier-row">
          ${tierChip("platinum", "plat", t("ach.tierPlatinum"), epicPlatinumIcon(11), platUnlocked, platTotal, tiers.platinum[0] > 0)}
          ${tierChip("gold", "gold", t("ach.tierGold"), icon("trophy", 11), tiers.gold[1], tiers.gold[0])}
          ${tierChip("silver", "silver", t("ach.tierSilver"), icon("trophy", 11), tiers.silver[1], tiers.silver[0])}
          ${tierChip("bronze", "bronze", t("ach.tierBronze"), icon("trophy", 11), tiers.bronze[1], tiers.bronze[0])}
        </div>
        <div class="ach-source-line">
          ${icon("layers", 12)}
          <span class="ach-source-line-label">${esc(t("ach.sourceLabel", { source: sourceLabel }))}</span>
        </div>
      </div>
    </section>`;

  return `
    <div class="ach-workspace${detailItem ? " has-detail" : ""}">
      <div class="ach-list-pane">
    ${xboxService}
    ${overview}
    ${S.achStoreAppIdEditor === s.appName ? renderStoreAppIdEditor(s) : ""}
    ${managePanel}
    ${sourceNote}
    <div class="gp-toolbar">
      <div class="tabs ach-status-strip">
        ${filterChip("all", t("ach.filterAll"), data.achievements.length, "list")}
        ${filterChip("unlocked", t("ach.filterUnlocked"), unlockedCount, "check-circle")}
        ${filterChip("locked", t("ach.filterLocked"), data.achievements.length - unlockedCount, "lock")}
        ${nearCount > 0 ? filterChip("near", t("ach.filterNear"), nearCount, "activity") : ""}
        ${editedCount > 0 ? filterChip("edited", t("ach.filterEdited"), editedCount, "edit") : ""}
        ${filterChip("hidden", t("ach.filterHidden"), hiddenCount, "eye-off", hiddenCount === 0)}
      </div>
      <div class="gp-toolbar-right">
        <label class="search gp-search">${icon("search", 15)}<input type="text" id="ach-search-input" placeholder="${t("ach.searchPlaceholder")}" value="${esc(S.achSearchQuery)}" autocomplete="off" />
          ${S.achSearchQuery ? `<button class="icon-btn ach-search-clear" data-act="clear-ach-search" title="${t("ach.clearSearch")}">${icon("x", 12)}</button>` : ""}
        </label>
        <select id="ach-sort-select" class="ach-sort-select" title="${t("ach.sortTitle")}">
          <option value="default" ${S.achSortOrder === "default" ? "selected" : ""}>${t("ach.sortDefault")}</option>
          <option value="rarity" ${S.achSortOrder === "rarity" ? "selected" : ""}>${t("ach.sortRarity")}</option>
          <option value="xp" ${S.achSortOrder === "xp" ? "selected" : ""}>${t("ach.sortXp")}</option>
          <option value="date" ${S.achSortOrder === "date" ? "selected" : ""}>${t("ach.sortDate")}</option>
        </select>
      </div>
    </div>

    <div class="ach-list-container" id="ach-list-container">
      ${pinnedHtml}
      ${listHtml}
    </div>
      </div>
      <aside class="ach-detail-pane" id="ach-detail-pane">${detailPane}</aside>
    </div>`;
}

/**
 * Last session-end achievement refresh per game: a stop can arrive twice (the
 * stop command and the process watcher), and both must fold into one fetch.
 */
const sessionAchRefreshAt = new Map<string, number>();
const sessionUnlockedBaseline = new Map<string, Set<string>>();
const sessionPollTimers = new Map<string, number>();
/** Last store-backed achievement read per game. The native watcher owns local
 * unlocks, so a running session only needs a slow store sync. */
const storeAchFetchedAt = new Map<string, number>();
/** Epic games whose EOS-only unlocks the game log can answer (app → title). */
const eosLogSource = new Map<string, string>();
const STORE_ACH_POLL_MS = 60_000;
const UBI_ACH_POLL_MS = 30_000;
const EOS_LOG_POLL_MS = 3_000;

async function resolveCustomGameSteamAppId(customGame: {
  id: string;
  title: string;
  steamAppId?: string | null;
  exePath?: string;
}): Promise<string> {
  if (customGame.steamAppId && /^\d+$/.test(customGame.steamAppId.trim())) {
    return customGame.steamAppId.trim();
  }
  try {
    const hit = await steamFindStoreApp(customGame.title);
    if (hit?.appId && /^\d+$/.test(hit.appId)) {
      customGame.steamAppId = hit.appId;
      return hit.appId;
    }
  } catch {
    /* ignore */
  }
  return "";
}

/**
 * Sends one burst to Rust: the card, the chime and the per-achievement events
 * are decided there, so a save load cannot queue one card per achievement.
 */
function announceStoreUnlocks(
  appName: string,
  newly: EpicAchievementItem[],
  unlockedCount: number,
  totalCount: number,
): void {
  if (newly.length === 0) return;
  const unlocks: StoreUnlockAnnouncement[] = newly.map((ach) => ({
    name: ach.name,
    displayName: ach.display_name?.trim() || ach.name,
    description: ach.description || "",
    iconUrl: ach.icon_link || "",
    rarityPercent: ach.rarity?.percent ?? null,
    tierName: ach.tier?.name ?? null,
  }));
  void achievementAnnounceStoreUnlocks(
    appName,
    unlockedCount,
    totalCount,
    unlocks,
  ).catch(() => {});
}

/** Last souvenir per game: a burst shares one frame, and no game floods the folder. */
const souvenirAt = new Map<string, number>();

/**
 * Saves one frame for a non-Steam unlock burst. The game must be in the
 * foreground; the Rust capture refuses otherwise and the gallery simply misses
 * one souvenir.
 */
async function captureStoreSouvenir(appName: string, achievement: string): Promise<void> {
  if (!S.achievementNotificationOptions.unlockScreenshots) return;
  if (!achGameNotificationsEnabled(appName)) return;
  if ((S.achievementNotificationOptions.disabledStores || []).includes(sourceOfKey(appName))) {
    return;
  }
  const now = Date.now();
  if (now - (souvenirAt.get(appName) ?? 0) < 15_000) return;
  souvenirAt.set(appName, now);
  try {
    const path = await achievementCaptureSouvenir(
      appName,
      summaryOf(appName)?.title || appName,
    );
    if (path) attachAchievementScreenshot(appName, achievement, path);
  } catch {
    // A missing souvenir must not interrupt the unlock itself.
  }
}

function checkAndEmitNewStoreUnlocks(appName: string): number {
  const data = S.loadedAchievements.get(appName);
  if (!data || !Array.isArray(data.achievements) || data.achievements.length === 0) {
    return 0;
  }
  let baseline = sessionUnlockedBaseline.get(appName);
  if (!baseline) {
    baseline = new Set(data.achievements.filter((a) => a.unlocked).map((a) => a.name));
    sessionUnlockedBaseline.set(appName, baseline);
    return 0;
  }
  const newly: EpicAchievementItem[] = [];
  const totalCount = Math.max(data.total_achievements || 0, data.achievements.length);
  for (const ach of data.achievements) {
    if (!ach.unlocked || baseline.has(ach.name)) continue;
    baseline.add(ach.name);
    newly.push(ach);
  }
  if (newly.length === 0) return 0;
  // One card, one chime and one set of events for the whole burst.
  announceStoreUnlocks(appName, newly, baseline.size, totalCount);
  // One souvenir per burst, attached to the first unlock of the group.
  void captureStoreSouvenir(appName, newly[0].name);
  return newly.length;
}

/**
 * Marks an unlock another source already announced (the native emulator
 * watcher). The store poll shares this baseline, so the same achievement does
 * not queue a second card, sound or bell entry when both paths are active.
 */
export function noteStoreUnlockSeen(appName: string, achievement: string): void {
  const baseline = sessionUnlockedBaseline.get(appName);
  if (baseline) baseline.add(achievement);
}

function stopStoreAchievementPoll(appName: string): void {
  const timer = sessionPollTimers.get(appName);
  if (timer !== undefined) {
    window.clearInterval(timer);
    sessionPollTimers.delete(appName);
  }
  storeAchFetchedAt.delete(appName);
}

/**
 * Starts live achievement tracking for a running game across non-Steam stores
 * (Epic, GOG, Ubisoft Connect, EA App, Xbox) and custom/emulator games.
 */
export function startStoreAchievementSession(appName: string): void {
  // itch.io has no achievement feed; do not let the generic store poller ask
  // another backend for a title it does not own.
  if (!isTauri || appName.startsWith("steam::") || appName.startsWith("itch::")) return;
  const source = sourceOfKey(appName);
  // Mirror the per-game mute before the store poll or an emulator watcher can
  // announce anything. Rust owns the card decision for the whole burst now.
  void steamSetAchievementNotifications(appName, achGameNotificationsEnabled(appName)).catch(
    () => {},
  );
  if (appName.startsWith("custom::")) {
    const game = S.customGames.find((item) => item.id === appName);
    if (!game) return;
    const exeDir = game.exePath?.replace(/[\\/][^\\/]*$/, "");
    void resolveCustomGameSteamAppId(game).then((appId) => {
      // The wire app id stays the Steam AppID (the cache and emulator file are
      // keyed by it), while the event name and the per-game mute use the
      // launcher key so the overlay and the bell can find the custom game.
      void steamStartEmulatorWatcher(appId, exeDir, currentLanguage(), appName).catch(
        () => {},
      );
    });
    // RetroAchievements keeps its state on the server: poll the mapped game
    // while it runs. The page fetch caches the answer for a minute, so this
    // loop does not hit the API per tick.
    if (!S.raConfigured || !raGameFor(appName)) {
      // The emulator definitions are not part of the native watcher's answer;
      // resolve them once so the panel has a list even if the page never opens.
      if (!S.loadedAchievements.has(appName)) {
        void fetchAndRenderAchievements(appName, false, true).then(() => {
          checkAndEmitNewStoreUnlocks(appName);
        });
      }
      return;
    }
  } else if (source === "battlenet" || source === "riot") {
    return;
  }

  // A store title can read achievements through a local Steam API emulator
  // even when its own store API has no set for it.
  if (source === "epic" || source === "gog" || source === "amazon") {
    void startStoreEmulatorWatch(appName);
  }
  // Amazon publishes no achievement API: the local watcher above is the whole
  // live path, so there is nothing to poll. The definitions still come from the
  // emulator fallback, and the panel needs them without opening the page.
  if (source === "amazon") {
    if (!S.loadedAchievements.has(appName)) {
      void fetchAndRenderAchievements(appName, false, true).then(() => {
        checkAndEmitNewStoreUnlocks(appName);
      });
    }
    return;
  }

  const existing = S.loadedAchievements.get(appName);
  if (existing && existing.achievements.length > 0 && !sessionUnlockedBaseline.has(appName)) {
    sessionUnlockedBaseline.set(
      appName,
      new Set(existing.achievements.filter((a) => a.unlocked).map((a) => a.name)),
    );
  } else if (!sessionUnlockedBaseline.has(appName)) {
    void fetchAndRenderAchievements(appName, false, true).then(() => {
      checkAndEmitNewStoreUnlocks(appName);
    });
  }

  if (sessionPollTimers.has(appName)) return;
  const isUbi = source === "ubisoft" || ubiAchSource.has(appName);
  // The timer only watches the session; the store read itself is slow. Epic's
  // forced answer spawns the legendary CLI, GOG/EA/Xbox hit their APIs, and a
  // local emulator answer is already live through the native watcher. A
  // definition list is fixed, but an EOS log behind it is not.
  const intervalMs = isUbi ? 3_000 : 4_000;
  const refreshMs = isUbi ? UBI_ACH_POLL_MS : STORE_ACH_POLL_MS;
  storeAchFetchedAt.set(appName, Date.now());
  const timer = window.setInterval(() => {
    if (!S.runningGames.has(appName)) {
      stopStoreAchievementPoll(appName);
      return;
    }
    const dataSource = S.loadedAchievements.get(appName)?.data_source;
    if (dataSource === "local") return;
    const now = Date.now();
    // An EOS-only title reads a local log, so it can poll faster than a store.
    if (dataSource === "definitions") {
      const title = eosLogSource.get(appName);
      if (!title) return;
      if (now - (storeAchFetchedAt.get(appName) ?? 0) < EOS_LOG_POLL_MS) return;
      storeAchFetchedAt.set(appName, now);
      void refreshEosLogUnlocks(appName, title);
      return;
    }
    // The store has already told us this title has no achievement set: no
    // amount of polling will change that inside this session.
    if (S.epicAchSummaries[appName]?.supported === false) return;
    if (now - (storeAchFetchedAt.get(appName) ?? 0) < refreshMs) return;
    storeAchFetchedAt.set(appName, now);
    void fetchAndRenderAchievements(appName, true, true).then(() => {
      const unlockedDelta = checkAndEmitNewStoreUnlocks(appName);
      if (unlockedDelta > 0) {
        recordSessionSummary(appName, { unlocked: unlockedDelta, at: Date.now() });
        repaintPersonalBlock(appName);
      }
    });
  }, intervalMs);
  sessionPollTimers.set(appName, timer);
}

/**
 * A finished session can unlock achievements in every store, but the caches
 * keep the pre-session state: Epic's cache has no TTL and Steam's is TTL'd, so
 * the ended game is refetched with a forced refresh (GOG and the companion
 * stores always read live sources). Called on `game-status` end events; the
 * cooldown makes duplicate stop events harmless.
 */
export function refreshAchievementsAfterSession(appName: string, sessionSeconds?: number): void {
  if (!isTauri || appName.startsWith("itch::")) return;
  stopStoreAchievementPoll(appName);
  if (appName.startsWith("custom::")) {
    const game = S.customGames.find((item) => item.id === appName);
    if (game?.steamAppId) {
      const appId = game.steamAppId;
      window.setTimeout(() => {
        if (S.runningGames.has(appName)) return;
        void steamStopAchievementWatcher(appId).catch(() => {});
      }, 8_000);
    }
  }
  const emulatorAppId = storeEmulatorAppIds.get(appName);
  if (emulatorAppId) {
    storeEmulatorAppIds.delete(appName);
    window.setTimeout(() => {
      if (S.runningGames.has(appName)) return;
      void steamStopAchievementWatcher(emulatorAppId).catch(() => {});
    }, 8_000);
  }
  // The length arrives with the stop event; the trophies only once the store has
  // answered, which is why the summary is written in two steps.
  if (sessionSeconds !== undefined && sessionSeconds > 0) {
    recordSessionSummary(appName, { seconds: sessionSeconds, at: Date.now() });
    // The card that shows it is part of the overview, which may be the page the
    // player is looking at right now.
    repaintPersonalBlock(appName);
  }
  const now = Date.now();
  if (now - (sessionAchRefreshAt.get(appName) ?? 0) < 15_000) return;
  sessionAchRefreshAt.set(appName, now);
  // The Steam client and external store backends often flush achievement state a
  // moment after the game process exits. Two passes catch both immediate local
  // writes and slower cloud syncs.
  const delays = appName.startsWith("steam::") ? [2500, 8000] : [1500, 6000];
  for (const delay of delays) {
    window.setTimeout(() => refreshAchievementsNow(appName), delay);
  }
}

function refreshAchievementsNow(appName: string): void {
  // `before` has to be read while the old answer is still here.
  const before = S.loadedAchievements.get(appName)?.user_unlocked ?? 0;
  S.loadedAchievements.delete(appName);
  void fetchAndRenderAchievements(appName, true, true).then(() => {
    if (!appName.startsWith("steam::") && !appName.startsWith("custom::")) {
      checkAndEmitNewStoreUnlocks(appName);
    }
    const after = S.loadedAchievements.get(appName)?.user_unlocked ?? 0;
    // The hero numbers repaint themselves: the fetch ends with a soft repaint of
    // the open page. This delta is written *after* that, so the card that shows it
    // is painted again here — otherwise it would wait for the next repaint.
    if (after > before) {
      recordSessionSummary(appName, { unlocked: after - before, at: Date.now() });
      repaintPersonalBlock(appName);
    }
  });
}

/**
 * RetroAchievements answers are cached for a minute: the live session poll runs
 * every few seconds and the RA API is not a file on disk. The cache is dropped
 * when the mapping changes.
 */
const raProgressCache = new Map<string, { at: number; data: EpicAchievementsData }>();
const RA_PROGRESS_TTL_MS = 60_000;

export function forgetRaProgress(appName?: string): void {
  if (appName) raProgressCache.delete(appName);
  else raProgressCache.clear();
}

export async function fetchAndRenderAchievements(
  appName: string,
  forceRefresh = false,
  silent = false,
): Promise<void> {
  if (!isTauri || S.loadingAchFor.has(appName)) return;
  S.loadingAchFor.add(appName);
  if (!silent && S.currentModalAppName === appName && S.activeDrawerTab === "achievements") {
    // The tab is already open: repaint its body for the spinner instead of
    // rebuilding the hero and every other tab behind it.
    const content = document.getElementById("drawer-tab-content");
    const s = summaryOf(appName);
    if (content && s) content.innerHTML = renderDrawerAchievements(s);
  }
  try {
    const isGog = appName.startsWith("gog::");
    const isSteam = appName.startsWith("steam::");
    const isCustom = appName.startsWith("custom::");
    const source = sourceOfKey(appName);
    const isCompanion = source !== "epic" && source !== "gog" && source !== "steam" && !isCustom;
    const rawId = isGog ? appName.slice(5) : appName;
    const customGame = isCustom ? S.customGames.find((g) => g.id === appName) : undefined;
    // RetroAchievements supplies the page for a mapped custom game; a failed
    // request falls back to the emulator/store answer below.
    const raMapping = appName.startsWith("custom::") ? raGameFor(appName) : undefined;
    let raSet: EpicAchievementsData | null = null;
    if (raMapping && S.raConfigured) {
      const cached = raProgressCache.get(appName);
      if (cached && Date.now() - cached.at < RA_PROGRESS_TTL_MS) {
        raSet = cached.data;
      } else {
        raSet = await raGameProgress(raMapping.gameId).catch(() => null);
        if (raSet) raProgressCache.set(appName, { at: Date.now(), data: raSet });
      }
    }
    const raData = raSet && (raSet.achievements?.length ?? 0) > 0 ? raSet : null;
    const customAppId = !raData && customGame
      ? await resolveCustomGameSteamAppId(customGame)
      : "";
    let data = raData ?? (source === "amazon"
      ? { achievements: [], hidden: [], user_unlocked: 0, user_xp: 0, total_achievements: 0, total_xp: 0, is_platinum: false }
      : isGog
        ? await gogGetAchievements(rawId, forceRefresh)
        : isSteam
          ? await steamGetAchievements(appName.slice(7), forceRefresh, currentLanguage())
          : isCustom
            ? customAppId || customGame?.exePath
              ? await steamGetEmulatorAchievements(
                  customAppId,
                  forceRefresh,
                  customGame?.exePath?.replace(/[\\/][^\\/]*$/, ""),
                  currentLanguage(),
                )
              : { achievements: [], hidden: [], user_unlocked: 0, user_xp: 0, total_achievements: 0, total_xp: 0, is_platinum: false }
            : isCompanion
              ? await companionAchievements(
                  source as "ea" | "ubisoft" | "xbox" | "battlenet" | "riot" | "rockstar",
                  appName.slice(appName.indexOf("::") + 2),
                  summaryOf(appName)?.title || appName,
                  currentLanguage(),
                  forceRefresh,
                )
              : await epicGetAchievements(appName, forceRefresh));
    // Epic copies of Ubisoft, EA or Rockstar games often ship no achievement
    // set (Watch Dogs, Battlefield 2042, RDR2), while the publisher client
    // tracks them for the same account. Read that service as the fallback and
    // flag the page so it can say where the list came from.
    if (source === "epic" && data.achievements.length === 0) {
      const s = summaryOf(appName);
      const ubi = s ? ubisoftCompanionFor(s) : undefined;
      const ea = s ? eaCompanionFor(s) : undefined;
      const rockstar = s ? rockstarAchTarget(s) : null;
      const partner = s ? gamePartner(s, rawOf(appName)) : null;
      if (partner?.type === "ubisoft") {
        const ubiData = await companionAchievements(
          "ubisoft",
          ubi?.id ?? "",
          ubi?.title ?? s?.title ?? appName,
          currentLanguage(),
          forceRefresh,
        );
        if (ubiData.achievements.length > 0) {
          data = ubiData;
          ubiAchSource.add(appName);
        } else {
          ubiAchSource.delete(appName);
        }
        eaAchSource.delete(appName);
        rockstarAchSource.delete(appName);
      } else if (partner?.type === "ea") {
        const eaData = await companionAchievements(
          "ea",
          ea?.key.slice(4) ?? appName,
          ea?.title ?? s?.title ?? appName,
          currentLanguage(),
          forceRefresh,
        );
        if (eaData.achievements.length > 0) {
          data = eaData;
          eaAchSource.add(appName);
        } else {
          eaAchSource.delete(appName);
        }
        ubiAchSource.delete(appName);
        rockstarAchSource.delete(appName);
      } else if (rockstar) {
        const rockstarData = await companionAchievements(
          "rockstar",
          rockstar.id,
          rockstar.title,
          currentLanguage(),
          forceRefresh,
        );
        if (rockstarData.achievements.length > 0) {
          data = rockstarData;
          rockstarAchSource.add(appName);
        } else {
          rockstarAchSource.delete(appName);
        }
        ubiAchSource.delete(appName);
        eaAchSource.delete(appName);
      } else {
        ubiAchSource.delete(appName);
        eaAchSource.delete(appName);
        rockstarAchSource.delete(appName);
      }
    } else {
      ubiAchSource.delete(appName);
      eaAchSource.delete(appName);
      rockstarAchSource.delete(appName);
    }
    // A store title with no set of its own can still read achievements from a
    // local Steam API emulator, or show the Steam definition list for manual
    // marking when it uses EOS instead. Only real data switches the page.
    if (!raData && data.achievements.length === 0 && localEmulatorEligible(appName)) {
      const local =
        (await localEmulatorAchievements(appName, forceRefresh)) ??
        (await storeDefinitionAchievements(appName, forceRefresh));
      if (local) data = local;
    }
    // The page paints provenance from this, so a store answer never claims to
    // be the local set (or the other way round).
    data.data_source = raData
      ? "ra"
      : data.data_source === "local"
        ? "local"
        : data.data_source === "definitions"
          ? "definitions"
          : "store";
    // The store answer is on the page now; fold in the launcher's own edits
    // before anything counts, sorts or paints from it.
    applyAchievementEdits(appName, data);
    // Hand the same resolved list to the overlay; it cannot repeat the source
    // selection (partner client, local emulator, EOS log) on its own.
    storeAchievementAnswer(appName, data);
    // Opening a page also backfills the unlock history for this game.
    recordAchievementUnlocks(appName, data, {
      game: summaryOf(appName)?.title || appName,
      store: sourceOfKey(appName),
    });
    S.loadedAchievements.set(appName, data);
    const summary: EpicAchievementSummary = {
      app_name: appName,
      user_unlocked: data.user_unlocked,
      total_achievements: data.total_achievements,
      user_xp: data.user_xp,
      total_xp: data.total_xp,
      is_platinum: data.is_platinum,
      is_mythic: data.is_mythic,
      base_achievements: data.base_achievements,
      base_unlocked: data.base_unlocked,
      supported: (data.total_achievements ?? 0) > 0,
      progress_known: data.progress_known !== false,
    };
    S.epicAchSummaries[appName] = summary;
    if (isGog) {
      S.epicAchSummaries[rawId] = summary;
      S.epicAchSummaries[`gog::${rawId}`] = summary;
    }
    rememberAchievementSummary(appName, stripAchievementEdits(appName, summary));
    patchLibraryCardDom(appName);
    if (isGog) patchLibraryCardDom(rawId);
    invalidateLibraryVisibleCache();
  } catch (e) {
    console.warn("Achievements could not be fetched or this game has no achievement support:", e);
    // A transient network/schema failure must not erase a list that was already
    // loaded; only a game with no cached answer gets the empty state.
    if (!S.loadedAchievements.has(appName)) {
      S.loadedAchievements.set(appName, { achievements: [], hidden: [], user_unlocked: 0, user_xp: 0, total_achievements: 0, total_xp: 0, is_platinum: false });
    }
  } finally {
    S.loadingAchFor.delete(appName);
    repaintAchievementSummary(appName);
  }
}

/**
 * Repaints the DLC tab after a late answer. Same contract as the achievement
 * tab: patch the open tab, never rebuild the whole page.
 */
/** Loads a GOG game's add-ons once, then repaints the tab that asked for them. */
function ensureGogDlcs(appName: string): void {
  if (S.gogDlcCache.has(appName) || S.gogDlcLoading.has(appName)) return;
  S.gogDlcLoading.add(appName);
  gogGetGameDlcs(appName)
    .then((list) => {
      S.gogDlcCache.set(appName, list);
      const cur = summaryOf(appName);
      if (cur) cur.dlcCount = list.length;
      if (S.currentModalAppName !== appName) return;
      const tab = document.querySelector<HTMLElement>('.drawer-tab[data-tab="dlcs"]');
      if (tab) tab.outerHTML = tabButton("dlcs", t("drawer.dlcs"));
      repaintDlcsTab(appName);
    })
    .catch(() => {
      // A failed lookup keeps the loading row; reopening the tab retries.
    })
    .finally(() => S.gogDlcLoading.delete(appName));
}

export function repaintDlcsTab(appName: string): void {
  if (S.currentModalAppName !== appName || S.activeDrawerTab !== "dlcs") return;
  const s = summaryOf(appName);
  const content = document.getElementById("drawer-tab-content");
  if (!s || !content) return;
  content.innerHTML = renderDrawerDlcs(s);
}

/**
 * Paints the late achievement answer where it is visible: the hero chips, the
 * achievements tab when it is open, and the personal block's next-trophy row.
 * A full `openEpicModal` here rebuilt the overview (and reset its scroll) for
 * three numbers.
 */
function repaintAchievementSummary(appName: string, soft = false): void {
  if (S.currentModalAppName !== appName) return;
  const s = summaryOf(appName);
  if (!s) return;
  const tab = document.querySelector<HTMLElement>('.drawer-tab[data-tab="achievements"]');
  const plat = isAppPlatinum(appName);
  // The platinum answer can land after the page painted: the tab has to pick up
  // the filled cup, not just the class. Replace the glyph alone so the button
  // (and keyboard focus) survives the update.
  if (tab) {
    tab.classList.toggle("plat", plat);
    const glyph = tab.querySelector("svg");
    const isFilled = Boolean(glyph?.classList.contains("trophy-filled-svg"));
    if (plat !== isFilled) {
      const next = plat ? filledTrophy(14) : icon("trophy", 14);
      if (glyph) glyph.outerHTML = next;
      else tab.insertAdjacentHTML("afterbegin", next);
    }
  }
  if (S.activeDrawerTab === "achievements") {
    if (soft) {
      repaintAchievementsTab(appName, true);
      return;
    }
    const content = document.getElementById("drawer-tab-content");
    if (content) content.innerHTML = renderDrawerAchievements(s);
  } else if (S.activeDrawerTab === "overview") {
    repaintPersonalBlock(appName);
  }
}

/**
 * Re-publishes everything that reads one game's counts after a local edit: the
 * library cover badge, the profile summaries and the open page. The store
 * answer is already in `S.loadedAchievements`, so no fetch is needed.
 */
export function refreshAchievementSummary(appName: string): void {
  const data = S.loadedAchievements.get(appName);
  if (!data) return;
  const summary: EpicAchievementSummary = {
    app_name: appName,
    user_unlocked: data.user_unlocked,
    total_achievements: data.total_achievements,
    user_xp: data.user_xp,
    total_xp: data.total_xp,
    is_platinum: data.is_platinum,
    is_mythic: data.is_mythic,
    base_achievements: data.base_achievements,
    base_unlocked: data.base_unlocked,
    supported: (data.total_achievements ?? 0) > 0,
    progress_known: data.progress_known !== false,
  };
  S.epicAchSummaries[appName] = summary;
  if (appName.startsWith("gog::")) {
    const rawId = appName.slice(5);
    S.epicAchSummaries[rawId] = summary;
    S.epicAchSummaries[`gog::${rawId}`] = summary;
  }
  // Every refreshed answer belongs in the card cache too; the profile prefetch
  // and a session-end refresh otherwise refetched the same Steam rows on every
  // launch because only an opened game page wrote the cache.
  rememberAchievementSummary(appName, stripAchievementEdits(appName, summary));
  patchLibraryCardDom(appName);
  invalidateLibraryVisibleCache();
  refreshCachedAchievementSummaries();
  repaintAchievementSummary(appName, true);
}

/* ---------- System requirements ---------- */

/**
 * Starts the store lookup when the page has not asked yet, then paints the
 * panel. The renderer itself lives in `system-tab.ts`; keeping the fetch here
 * avoids a cycle between the pure view and this orchestrator.
 */
export function renderRequirementsBody(s: EpicSummary): string {
  if (!S.loadedRequirements.has(s.appName) && !S.loadingReqFor.has(s.appName)) {
    void fetchAndRenderRequirements(s.appName, s.originalTitle || s.title);
  }
  return renderRequirementPanel(s);
}

export async function fetchAndRenderRequirements(appName: string, title: string, forceRefresh = false): Promise<void> {
  if (!isTauri || S.loadingReqFor.has(appName)) return;
  // Steam: one store call carries the description, the hero art and the specs.
  if (appName.startsWith("steam::")) {
    await loadSteamDetails(appName, forceRefresh);
    return;
  }
  // Companion games: their own client publishes no specs, so the same Steam
  // store lookup supplies the requirements, developer and add-on count.
  if (isCompanionApp(appName)) {
    await loadCompanionStoreDetails(appName, title, forceRefresh);
    return;
  }
  // Custom games have no store requirements API. The Epic slug lookup would
  // otherwise attach another game's table (or offer an Epic store page that
  // does not exist); the empty state points at IGDB or says there is no source.
  if (appName.startsWith("custom::")) {
    if (!S.loadedRequirements.has(appName)) {
      S.loadedRequirements.set(appName, {
        supported: false,
        systems: [],
        languages: [],
        appName,
      });
    }
    if (S.currentModalAppName === appName && S.activeDrawerTab === "specs") {
      const current = summaryOf(appName);
      const content = document.getElementById("drawer-tab-content");
      if (current && content) {
        const g = rawOf(appName);
        content.innerHTML = renderSystemTab(
          current,
          gamePartner(current, g),
          gameAntiCheat(current, g),
          renderRequirementsBody(current),
        );
      }
    }
    return;
  }
  S.loadingReqFor.add(appName);
  try {
    const isGog = appName.startsWith("gog::");
    const rawId = isGog ? appName.slice(5) : appName;
    const data = isGog ? await gogGetSystemRequirements(rawId) : await epicGetSystemRequirements(title, appName, forceRefresh);
    S.loadedRequirements.set(appName, data);

    // Fill in the store description for games that lack one.
    const cur = summaryOf(appName);
    if (cur && (data.shortDescription || data.description)) {
      const sDesc = cur.description?.trim();
      if (!sDesc || sDesc === NO_DESC || sDesc === cur.title || sDesc.length <= 25) {
        cur.description = data.shortDescription || cleanStoreDescription(data.description || "");
      }
    }

    if (cur && S.currentModalAppName === appName) {
      if (S.activeDrawerTab === "overview") {
        const descEl = document.getElementById("hub-desc-text");
        const text = data.shortDescription || cleanStoreDescription(data.description || "");
        if (text) {
          // Recomputes the text and its source note; the note must name the
          // store that actually supplied the description, not always Epic.
          paintAboutText(cur);
        } else if (descEl?.querySelector(".hub-desc-loading") && !S.loadingAboutFor.has(aboutKey(appName))) {
          // Store data arrived without a description and no fallback is pending.
          descEl.innerHTML = `<p>${t("drawer.noDescription")}</p>`;
        }
      }
      const g = rawOf(appName);
      const featuresEl = document.getElementById("hub-features-list");
      if (featuresEl) {
        featuresEl.innerHTML = renderGameFeatures(cur, g, gamePartner(cur, g), gameAntiCheat(cur, g), data, igdbTagsFor(cur.appName));
      }
      const ctrlEl = document.getElementById("sys-ctrl-body");
      if (ctrlEl) {
        ctrlEl.innerHTML = renderControllerCard(cur, g, data);
      }
    }
  } catch (e) {
    console.warn("System requirements could not be fetched:", e);
    S.loadedRequirements.set(appName, { supported: false, systems: [], languages: [], appName });
  } finally {
    S.loadingReqFor.delete(appName);
    // Epic's description arrives with this call: mark the store side settled and
    // only then decide whether the wiki fallback is needed. GOG is marked by the
    // details + requirements pair in `ensureOverviewData`.
    if (!appName.startsWith("gog::")) {
      storeAboutSettled.add(appName);
      const settled = summaryOf(appName);
      if (settled) maybeLoadWikiAbout(settled);
    }
    if (S.currentModalAppName === appName && S.activeDrawerTab === "specs") {
      const body = document.getElementById("sys-req-body");
      const settled = summaryOf(appName);
      if (body && settled) repaintSystemRequirements(appName);
      else if (settled) openEpicModal(appName, false);
    }
  }
}

/**
 * Repaints only the blocks a store-details answer feeds. The old path called
 * `openEpicModal` here, which rebuilt the whole tab (and re-decoded every
 * picture) for a description, a feature row and a requirement grid.
 */
function repaintStoreDetails(appName: string): void {
  if (S.currentModalAppName !== appName) return;
  const s = summaryOf(appName);
  if (!s) return;
  const g = rawOf(appName);
  const reqData = S.loadedRequirements.get(appName);
  const featuresEl = document.getElementById("hub-features-list");
  if (featuresEl) {
    featuresEl.innerHTML = renderGameFeatures(
      s,
      g,
      gamePartner(s, g),
      gameAntiCheat(s, g),
      reqData,
      igdbTagsFor(appName),
    );
  }
  const ctrlEl = document.getElementById("sys-ctrl-body");
  if (ctrlEl) ctrlEl.innerHTML = renderControllerCard(s, g, reqData);
  if (S.activeDrawerTab === "specs") repaintSystemRequirements(appName);
  paintGameMeta(s);
  paintGameCloud(s);
  const critic = S.loadedCritic.get(appName);
  if (critic) {
    const merged = mergeSteamCritic(critic, appName);
    if (merged !== critic) S.loadedCritic.set(appName, merged);
    updateCriticUI(appName, merged);
  }
}

/**
 * Steam store id resolved for a companion title (null = no exact match yet).
 * Session-lived: the store search is the only uncached network step.
 */
const companionSteamApps = new Map<string, string | null>();

/**
 * Companion games have no store API for specs, so the Steam store page of the
 * same title supplies the requirements, developer and add-on count. The title
 * match is exact; anything looser would show another game's data.
 */
async function loadCompanionStoreDetails(appName: string, title: string, force = false): Promise<void> {
  const s = summaryOf(appName);
  if (!s) return;
  S.loadingReqFor.add(appName);
  try {
    const language = steamLanguage(S.appLanguage);
    let hitApp = companionSteamApps.get(appName);
    if (hitApp === undefined || force) {
      const hit = await steamFindStoreApp(title, language);
      hitApp = hit?.appId ?? null;
      companionSteamApps.set(appName, hitApp);
    }
    if (!hitApp) {
      S.loadedRequirements.set(appName, { supported: false, systems: [], languages: [], appName });
      return;
    }
    const details = await steamGetGameDetails(hitApp, language, force);
    S.steamDetails.set(appName, details);
    recordLiveSteamDetails(appName, s.originalTitle || s.title, details);
    S.loadedRequirements.set(appName, buildSteamRequirements(appName, details));
    const item = S.allGamesMap.get(appName);
    if (item) item.dlcCount = details.dlc.length;
    // The client catalog text always wins; Steam only fills the gap.
    const desc = s.description?.trim();
    if (!desc || desc === NO_DESC || desc === (s.originalTitle || s.title) || desc.length <= 25) {
      s.description = details.description || details.shortDescription;
    }
    if (S.currentModalAppName === appName) {
      paintAboutText(s);
      paintGameMeta(s);
      paintGameCloud(s);
      const featuresEl = document.getElementById("hub-features-list");
      if (featuresEl) {
        const g = rawOf(appName);
        featuresEl.innerHTML = renderGameFeatures(s, g, gamePartner(s, g), gameAntiCheat(s, g), S.loadedRequirements.get(appName), igdbTagsFor(appName));
      }
      const dlcTab = gamePageRoot().querySelector('.drawer-tab[data-tab="dlcs"]');
      if (dlcTab) dlcTab.outerHTML = tabButton("dlcs", t("drawer.dlcs"));
    }
  } catch (e) {
    console.warn("Companion store details could not be fetched:", e);
    S.loadedRequirements.set(appName, { supported: false, systems: [], languages: [], appName });
  } finally {
    S.loadingReqFor.delete(appName);
    storeAboutSettled.add(appName);
    maybeLoadWikiAbout(s);
    if (S.currentModalAppName === appName && (S.activeDrawerTab === "specs" || S.activeDrawerTab === "overview")) {
      repaintStoreDetails(appName);
    }
  }
}

/** In-flight official Steam art lookups, one per game page. */
const steamHeroLookups = new Map<string, Promise<void>>();

/**
 * Steam's flat hero path (`/steam/apps/<id>/library_hero.jpg`) 404s for newer
 * titles, and the 460x215 store header is not a banner: stretching it over the
 * hero is the pixelated picture those pages used to show. Resolve the published
 * wide art once, remember it for the library and repaint the hero in place.
 */
function ensureSteamHeroArt(appName: string): Promise<void> {
  if (!appName.startsWith("steam::")) return Promise.resolve();
  const existing = steamHeroLookups.get(appName);
  if (existing) return existing;

  const run = (async () => {
    const appId = appName.slice("steam::".length);
    if (!/^\d+$/.test(appId)) return;
    const known = cachedSteamHero(appId);
    if (known !== undefined && !isFlatSteamArt(known) && cachedSteamLogo(appId) !== undefined) return;
    let art: SteamLibraryArt | undefined;
    try {
      art = (await steamLibraryArt([appId]))[appId];
    } catch {
      return;
    }
    if (!art) return;
    rememberSteamCover(appId, art.cover);
    rememberSteamHero(appId, art.hero);
    rememberSteamLogo(appId, art.logo || "");
    clearWideArtCache(appName);
    const item = S.steamSummariesMap.get(appName);
    if (item && art.hero) item.heroUrl = art.hero;
    // Do not overwrite a user's custom hero banner.
    if (S.customHeroes[appName]) return;
    // A store with no wide art still has its portrait capsule, which the hero
    // renders contained instead of stretching.
    const url = art.hero || art.cover;
    if (!url || S.currentModalAppName !== appName) return;
    setGameSceneArt(url);
    const heroEl = gamePageRoot().querySelector<HTMLImageElement>(".gp-hero-img");
    if (heroEl) {
      heroEl.dataset.imgUrl = url;
      heroEl.dataset.imgWidth = String(IMAGE_HERO_WIDTH);
      heroEl.src = cachedImage(url, IMAGE_HERO_WIDTH);
    }
    const bgEl = gamePageRoot().querySelector<HTMLElement>(".gp-hero-backdrop");
    if (bgEl) {
      bgEl.dataset.imgUrl = url;
      bgEl.dataset.imgWidth = String(IMAGE_HERO_WIDTH);
      bgEl.style.backgroundImage = `url('${cachedImage(url, IMAGE_HERO_WIDTH)}')`;
    }
    warmImages([url], IMAGE_HERO_WIDTH);
  })().finally(() => steamHeroLookups.delete(appName));

  steamHeroLookups.set(appName, run);
  return run;
}

/**
 * Steam store details arrive in a single call: description, developer, hero art
 * and the requirement bullets. The Rust side caches the payload for six hours.
 */
async function loadSteamDetails(appName: string, force = false): Promise<void> {
  const s = summaryOf(appName);
  if (!s) return;
  S.loadingReqFor.add(appName);
  try {
    const details = await steamGetGameDetails(appName.slice(7), steamLanguage(S.appLanguage), force);
    S.steamDetails.set(appName, details);
    recordLiveSteamDetails(appName, s.originalTitle || s.title, details);
    S.loadedRequirements.set(appName, buildSteamRequirements(appName, details));
    // Family-shared games have no local appinfo, so their release year only
    // arrives here: redo the lookups that ran without one, or they keep the
    // older game of the same name.
    if (!s.releaseYear && gameReleaseYear(s) && (S.loadedHltb.has(appName) || S.loadedCritic.has(appName))) {
      S.loadedHltb.delete(appName);
      S.loadedCritic.delete(appName);
      ensureOverviewData(s);
    }    if (S.currentModalAppName === appName) {
      if (details.description || details.shortDescription) {
        s.description = details.description || details.shortDescription;
        paintAboutText(s);
      }
      // Never downgrade the hero: `library_hero.jpg` is 1920×620 while the
      // store header is only 460×215, so swapping it in later looked pixelated.
      // It is used only when the hero art itself fails to load.
      // A failed wide hero falls back to the portrait capsule, never the
      // 460x215 store header: stretched over the banner that header is the
      // pixelated picture this page used to show.
      const fallback = cachedSteamCover(appName.slice("steam::".length));
      const heroEl = gamePageRoot().querySelector<HTMLImageElement>(".gp-hero-img");
      if (heroEl && fallback) {
        heroEl.addEventListener("error", () => {
          // The same disk cache as the hero: the fallback is fetched once.
          heroEl.dataset.imgUrl = fallback;
          heroEl.dataset.imgWidth = String(IMAGE_HERO_WIDTH);
          heroEl.src = cachedImage(fallback, IMAGE_HERO_WIDTH);
          warmImages([fallback], IMAGE_HERO_WIDTH);
        }, { once: true });
        if (heroEl.complete && heroEl.naturalWidth === 0) {
          heroEl.dataset.imgUrl = fallback;
          heroEl.dataset.imgWidth = String(IMAGE_HERO_WIDTH);
          heroEl.src = cachedImage(fallback, IMAGE_HERO_WIDTH);
          warmImages([fallback], IMAGE_HERO_WIDTH);
        }
      }
      const cloud = details.categories.includes(23);
      const item = S.allGamesMap.get(appName) || S.steamSummariesMap.get(appName);
      if (item) {
        item.cloudSavesSupported = cloud;
        item.dlcCount = details.dlc.length;
        if (!item.developer) item.developer = details.developers[0] || details.publishers[0] || "";
      }
      paintGameMeta(s);
      paintGameCloud(s);
      const critic = S.loadedCritic.get(appName);
      if (critic) {
        const merged = mergeSteamCritic(critic, appName);
        S.loadedCritic.set(appName, merged);
        updateCriticUI(appName, merged);
      }
      // The workshop row depends on a store category that only arrived with
      // these details, so the card's rows are rebuilt in place.
      const linksBody = gamePageRoot().querySelector<HTMLElement>("#gp-links-body");
      if (linksBody) linksBody.innerHTML = gameLinkRows(s);
    }
  } catch {
    S.loadedRequirements.set(appName, { supported: false, systems: [], languages: [], appName });
  } finally {
    S.loadingReqFor.delete(appName);
    storeAboutSettled.add(appName);
    maybeLoadWikiAbout(s);
    if (S.currentModalAppName === appName && (S.activeDrawerTab === "specs" || S.activeDrawerTab === "overview")) {
      repaintStoreDetails(appName);
    }
  }
}

/**
 * Fills the metadata caches for one game without opening its page.
 *
 * Every source already writes a disk cache in Rust, but nothing filled those
 * caches until the player opened the page: the first visit still waited for
 * HLTB, the critic service, the store and IGDB. The idle prefetch walks the
 * recent games once and lands the same answers the page would ask for, so a
 * later open paints from memory. It is deliberately sequential (one game at a
 * time, a caller-side pause between games) and skips a game whose page is open.
 */
export async function prefetchGamePage(appName: string): Promise<void> {
  if (!isTauri || S.offlineMode) return;
  if (S.currentModalAppName === appName) return;
  const s = summaryOf(appName);
  if (!s) return;
  const year = gameReleaseYear(s);
  const lookupTitle = S.allGamesMap.get(appName)?.title ?? s.title;
  const jobs: Promise<unknown>[] = [];

  if (!S.loadedHltb.has(appName)) {
    jobs.push(
      epicGetHltb(lookupTitle, appName, false, year)
        .then((data) => {
          S.loadedHltb.set(appName, data);
          recordLiveHltb(appName, lookupTitle, data);
        })
        .catch(() => undefined),
    );
  }
  if (!S.loadedCritic.has(appName)) {
    jobs.push(
      epicGetCritic(lookupTitle, appName, false, year)
        .then((data) => {
          const merged = mergeSteamCritic(data, appName);
          S.loadedCritic.set(appName, merged);
          recordLiveCritic(appName, lookupTitle, merged);
        })
        .catch(() => undefined),
    );
  }
  if (!S.loadedRequirements.has(appName)) {
    jobs.push(fetchAndRenderRequirements(appName, s.originalTitle || s.title).catch(() => undefined));
  }
  if (!S.loadedAchievements.has(appName)) {
    jobs.push(fetchAndRenderAchievements(appName).catch(() => undefined));
  }
  if (!appName.includes("::") && !S.dlcCache.has(appName)) {
    jobs.push(
      epicGetGameDlcs(appName)
        .then((res) => { S.dlcCache.set(appName, res); })
        .catch(() => undefined),
    );
  }
  if (s.installed && !S.loadedScreenshots.has(appName)) {
    // Local folder scan; it paints in its own time and has no promise to await.
    fetchAndRenderScreenshots(appName, s.originalTitle || s.title);
  }
  // The hero is the one picture the page waits for; the rest (IGDB screenshots,
  // similar-game covers) is warmed once the IGDB answer lands. The transparent
  // logo is warmed only when the page actually paints it: a full-size PNG over
  // IPC is too heavy for an idle or hover prefetch of a page nobody opened.
  warmImages([epicWideArt(s) || igdbHeroArt(s.appName) || s.cover], IMAGE_HERO_WIDTH);

  // News is Steam's feed. Asking for a Steam store search on every Epic game
  // would cost a request for nothing, so only titles with a Steam copy do it.
  if (appName.startsWith("steam::") || gameVersionsOf(appName).some((v) => v.appName.startsWith("steam::"))) {
    void loadGameNews(s);
  }

  await Promise.allSettled(jobs);

  ensureIgdbTransport(() => {
    if (S.currentModalAppName === appName) return;
    ensureIgdbOverview({ appName, title: lookupTitle }, year, () => {
      const game = igdbGameFor(appName);
      if (!game) return;
      warmImages(
        game.screenshots.map((id) => igdbImage(id, "screenshot_big")),
        IMAGE_SHOT_WIDTH,
      );
      if (game.artworks[0]) {
        warmImages([igdbImage(game.artworks[0], "1080p")], IMAGE_HERO_WIDTH);
      }
      warmImages(
        game.similar.map((hit) => (hit.coverId ? igdbImage(hit.coverId, "cover_big") : null)),
        IMAGE_COVER_WIDTH,
      );
    });
  });
}

export async function epicOpenFolder(appName: string): Promise<void> {
  const s = summaryOf(appName);
  const targetPath =
    (S.activeManageSettings?.appName === appName ? S.activeManageSettings.installPath : null) || s?.installPath;
  if (!targetPath) {
    toast(t("common.installPathUnknown"), "err");
    return;
  }
  try {
    if (isTauri) toast(await invoke<string>("open_folder", { path: targetPath }), "ok");
    else toast(`(demo) ${targetPath}`, "");
  } catch (e) {
    toast(String(e), "err");
  }
}
