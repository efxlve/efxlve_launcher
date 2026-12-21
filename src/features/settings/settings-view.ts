/**
 * Settings page renderer.
 *
 * Two-pane layout: a plain text sub-navigation (left) selects one focused
 * panel (right) built from the shared list-row component. It only reads shared
 * state (S); every action is routed through the global data-act delegation.
 */

import launcherIcon from "../../../src-tauri/icons/128x128@2x.png";
import { invoke } from "@tauri-apps/api/core";
import { CUSTOM_CSS_LIMIT, DISCORD_INVITE_URL, LIB_PAGE_SIZES, OVERLAY_ENABLED_KEY, OVERLAY_HOTKEY_KEY, SS_DENSITY_KEY, SS_NOTIFY_KEY, SS_SORT_KEY, SS_SOUND_KEY, isSteamDeckDevice, isTauri } from "../../core/constants";
import { createLazyPanel, panelLoadingState } from "./lazy-panel";
import { coverSizeSelectHtml, listDensitySelectHtml } from "../library/library-options";
import { measuredSize } from "../../core/folder-size";
import { imageCacheSize, IMAGE_THUMB_WIDTH } from "../../core/picture-cache";
import { emptyState, icon, type IconName } from "../../core/icons";
import { discordPageVisible, hotkeyLabel, isValidHotkey, DEFAULT_OVERLAY_HOTKEY, miniPlayerVisible, notesSidebarVisible, overlayBlockedGames, overlayEnabled, overlayHotkey, screenshotsSidebarVisible, spotifyPageVisible, webAppPageVisible, youtubeMusicPageVisible, youtubePageVisible } from "../../core/page-visibility";
import { appGetAutostart } from "../../core/window";
import { render } from "../../core/render";
import { syncUncachedLibraryIgdb } from "../../core/game-ratings";
import { isOffline } from "../../core/offline";
import { loadSettingsSnapshot, saveSettingsSnapshot } from "../../core/settings-snapshot";
import { ensureThemeCatalog, isThemeCatalogLoaded } from "../../core/themes";
import { collectionMemberCount, collectionMemberGames, collectionRulesOf, isSmartStoredCollection } from "../collections/collection-rule-facts";
import { describeCollectionRules } from "../collections/collection-rule-text";
import { canonicalGameTitle, rawOf, summaryOf } from "../../core/selectors";
import { S } from "../../core/state";
import { HAS_NATIVE_CAPTURE, IS_WINDOWS } from "../../core/platform";
import { classicIcon } from "../../core/app-icon";
import { cachedImage } from "../../core/picture-cache";
import { collectionMarker, isCollectionIcon } from "../../core/collection-icons";
import type { GameSource, SettingsSection } from "../../core/types";
import {
  CASE_COVERS_KEY,
  CASE_COVER_STYLE_KEY,
  CASE_SHOW_LOGO_KEY,
  CASE_SHOW_NAME_KEY,
  CASE_SHOW_OS_KEY,
  CASE_SHOW_HEADER_KEY,
  CASE_GLARE_KEY,
  CASE_TILT_KEY,
  CASE_SHELF_SHADOW_KEY,
  CASE_GLOSS_KEY,
  CASE_COLOR_MODE_KEY,
  CASE_STORE_COLORS_KEY,
  normalizeCaseCoverStyle,
  normalizeCaseGloss,
  normalizeCaseColorMode,
  type CaseCoverStyle,
} from "../../core/constants";
import { refreshLibraryResultsInPlace } from "../library/library-view";
import { DEFAULT_STORE_COLORS, syncCaseCustomStoreColors } from "../library/case-colors";
import { cdnShortLabel, esc, fmtBytes } from "../../core/utils";
import { toast } from "../../core/toast";
import { raSetCredentials, raTest } from "../../retroachievements";
import { saveExophaseUsername } from "../profile/exophase-actions";
import { LANGUAGES, localizeMessage, t } from "../../i18n";
import { renderAccountSettings } from "../accounts/accounts-view";
import { loadSavedAccounts } from "../auth/account-switcher";
import { appUpdateBlockedBy, appUpdateInstallBlocked } from "../updates/update-manager";
import { renderEosSettingsRow, syncEosNotice } from "../eos/eos-install";
import {
  controllerSupportStatus,
  launchersStatus,
  eosOverlayStatus,
  epicDefaultInstallDir,
  epicDetectEglGames,
  epicGetScreenshotDir,
  epicGetScreenshotScanAll,
  epicGetScreenshotScanSubfolders,
  epicGetScreenshotScanRoots,
  epicAddScreenshotRoot,
  epicRemoveScreenshotRoot,
  epicSetScreenshotScanAll,
  epicSetScreenshotScanSubfolders,
  epicGetScreenshotMoveInfo,
  epicGetSettings,
  epicGetSteamGridKey,
  epicOpenFolderPath,
  clipFolderPath,
  clipSetOptions,
  clipStop,
  epicOpenScreenshotDir,
  epicPortrait,
  epicSelectFolderDialog,
  epicSetScreenshotDir,
  epicSetScreenshotDisabledGames,
  epicGetAllScreenshots,
  epicDeleteGameScreenshot,
  type EglDetectedGame,
  type GameScreenshotItem,
  type ScreenshotMoveInfo,
} from "../../epic";
import { eglLauncherPresent } from "../../egl-removal";
import { gogDefaultInstallDir, gogGetInstallDir } from "../../gog";
import { amazonDefaultInstallDir, amazonGetInstallDir } from "../../nile";
import { itchDefaultInstallDir, itchGetInstallDir } from "../../itch";
import { closeScreenshotMoveConfirm, openScreenshotMoveConfirm, takePendingScreenshotMove } from "../screenshots/screenshots-view";
import { reloadScreenshotsPage } from "../screenshots/screenshots-page";
import { ssClearFavorites, ssCleanupPolicy, ssDensity, ssFavorites, ssNotifyOn, ssProfileClipboardOn, ssProfileCustomDir, ssProfileOpenFolderOn, ssProfileSaveFileOn, ssSetCleanupPolicy, ssSetProfileCustomDir, ssSort, ssSoundOn } from "../screenshots/ss-settings";
import { CLIP_ENABLED_KEY, CLIP_FPS_KEY, CLIP_HEIGHT_KEY, CLIP_HOTKEY_KEY, CLIP_HOTKEY_NAME_KEY, CLIP_MAX_MIN_KEY, SS_PROFILE_CLIPBOARD_KEY, SS_PROFILE_OPEN_FOLDER_KEY, SS_PROFILE_SAVE_FILE_KEY } from "../../core/constants";
import { CLIP_FPS_SUPPORTED, clipFps as clipFpsSetting, clipHeight as clipHeightSetting, pushClipSettings } from "../screenshots/ss-settings";
import { ssAddWebhook, ssRemoveWebhook, ssWebhooks } from "../screenshots/ss-settings";
import { openProfileScreenshotsFolder, screenshotWebhookInfo } from "../../epic";
import { cachedNotes, exportNotes, importNotesText, LAUNCHER_SCOPE, loadNotes, notesFontSize, restoreLastNote, setNotesFontSize } from "../notes/notes-client";
import {
  drawerCardOrder,
  moveDrawerCard,
  resetDrawerCardOrder,
  type DrawerCardId,
} from "../drawer/side-widgets";
import { renderCloudBackupSettingsGroup } from "../cloud-backup/cloud-backup-view";
import { renderBackupsSection } from "../backups/backups-page";
import { renderArchiveSection } from "../archive/archive-view";
import { handleCompatAction, loadCompatView, renderCompatSection } from "./compat-view";
import { keepDiscordOpen } from "../discord/discord-view";
import { pcCheckResultHtml } from "./pc-check";
import { storeLogo } from "../store/store-logos";
import { APP_IDLE_DISCARD_OPTIONS, savedAppIdleDiscardMins } from "../../core/app-idle";
import { loadGameAutomation } from "../../core/game-automation";
import { suggestStoreSiteIcon } from "../store/store-icon";
import { MAX_CUSTOM_STORES, customStores, moveStoreOrder, resetStoreOrder, storeIdleTimeout, storeLabel, storeMark, storeOrder, storePrewarmEnabled, storeWarmLimit, storeEpicAssistantEnabled, storeSteamCurrencyEnabled, getSteamTryRate } from "../store/store-view";
import {
  battlenetDirectDefaultInstallDir,
  battlenetDirectInstallDir,
  companionGetClientSettings,
  eaDefaultInstallDir,
  eaDirectStatus,
  eaInstallDir,
  rockstarDirectDefaultInstallDir,
  rockstarDirectInstallDir,
  ubiDefaultInstallDir,
  ubiDirectStatus,
  ubiInstallDir,
  xboxDirectDefaultInstallDir,
  xboxDirectInstallDir,
} from "../../companion";
import { steamDirectStatus } from "../../steam";
import { controllerKind, refreshConnectedControllers } from "../gamepad/gamepad";
import {
  achievementClearCustomSound,
  achievementGetNotificationOptions,
  achievementPickCustomSound,
  achievementSetNotificationOptions,

  steamGetApiKey,
  steamStatus,
} from "../../steam";
import type { ControllerKind } from "../../core/types";
import { gogDetectGalaxyGames, type GalaxyDetectedGame } from "../../gog";
import { igdbProbeProxy, igdbStatus } from "../../igdb";

/** Heavy panels load when their section opens; see lazy-panel.ts. */
const taskPanel = createLazyPanel(() => import("./task-manager"));
const achievementsPanel = createLazyPanel(() => import("./achievements-settings"));
const themePanel = createLazyPanel(() => import("./theme-settings"));

const SECTIONS: { id: SettingsSection; labelKey: string; icon: IconName }[] = [
  { id: "account", labelKey: "settings.secAccount", icon: "user" },
  { id: "downloads", labelKey: "settings.secDownloads", icon: "download" },
  { id: "stores", labelKey: "settings.secStores", icon: "package" },
  { id: "cloud", labelKey: "settings.secCloud", icon: "cloud" },
  { id: "integrations", labelKey: "settings.secIntegrations", icon: "link" },
  { id: "social", labelKey: "settings.secSocial", icon: "users" },
  { id: "launchers", labelKey: "settings.secLaunchers", icon: "rocket" },
  { id: "compat", labelKey: "settings.secCompat", icon: "cpu" },
  { id: "collections", labelKey: "settings.secCollections", icon: "folder" },
  { id: "cases", labelKey: "settings.secCases", icon: "layers" },
  { id: "archive", labelKey: "settings.secArchive", icon: "package" },
  { id: "controller", labelKey: "settings.secController", icon: "gamepad-2" },
  { id: "themes", labelKey: "settings.secThemes", icon: "palette" },
  { id: "appearance", labelKey: "settings.secAppearance", icon: "sparkles" },
  { id: "screenshots", labelKey: "settings.secScreenshots", icon: "camera" },
  { id: "achievements", labelKey: "settings.secAchievements", icon: "trophy" },
  { id: "notes", labelKey: "settings.secNotes", icon: "clipboard" },
  { id: "system", labelKey: "settings.secSystem", icon: "monitor" },
  { id: "tasks", labelKey: "settings.secTasks", icon: "activity" },
  { id: "hidden", labelKey: "settings.secHidden", icon: "eye-off" },
  { id: "about", labelKey: "settings.secAbout", icon: "info" },
];

/**
 * The nav in three labelled clusters. A flat list of thirteen items was a place
 * to get lost in, and the search is the other way out of that.
 */
const NAV_GROUPS: { labelKey: string; sections: SettingsSection[] }[] = [
  {
    labelKey: "settings.navAccount",
    sections: ["account", "cloud", "integrations", "social", "launchers"],
  },
  {
    labelKey: "settings.navLibrary",
    sections: ["downloads", "stores", "collections", "cases", "archive", "hidden"],
  },
  {
    labelKey: "settings.navApp",
    sections: ["compat", "controller", "themes", "appearance", "screenshots", "achievements", "notes", "system", "tasks", "about"],
  },
];

/** A single setting line: title/description on the left, a control on the right.
 * The plain text lands in `data-search`, which is what the settings search
 * filters on. */
function row(title: string, desc: string | null, control: string, stacked = false): string {
  const search = `${title} ${desc ?? ""}`.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return `
    <div class="row settings-row${stacked ? " stacked" : ""}" data-search="${esc(search)}">
      <div class="row-main">
        <div class="settings-row-title">${title}</div>
        ${desc ? `<div class="settings-row-desc">${desc}</div>` : ""}
      </div>
      ${control ? `<div class="settings-row-control">${control}</div>` : ""}
    </div>`;
}

/** A toggle switch bound to a data-act handler. */
function toggle(act: string, checked: boolean, extraAttrs = ""): string {
  return `<label class="switch"><input type="checkbox" data-act="${act}"${extraAttrs ? ` ${extraAttrs}` : ""} ${checked ? "checked" : ""} /><span class="track"></span></label>`;
}

function group(rows: string, title = "", note = ""): string {
  return `${title ? `<h3 class="section-title">${title}</h3>` : ""}${note}<div class="list settings-group">${rows}</div>`;
}

/** One-line explanation box (shared component, see DESIGN_SYSTEM.md). */
function infoBox(key: string): string {
  return `<div class="info-box">${icon("info", 14)}<span>${t(key)}</span></div>`;
}

/**
 * Collapsible settings row for keys that are set once: the summary shows the
 * title, an optional hint and the current status, the body holds the fields.
 * `key` is what remembers whether the row was open, so an async re-render does
 * not close the row under the user's cursor.
 */
function detailsRow(key: string, title: string, desc: string, chip: string, control: string, hint = ""): string {
  const search = `${title} ${desc} ${hint}`.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return `
    <details class="settings-details" data-details-key="${esc(key)}" data-search="${esc(search)}"${openDetails.has(key) ? " open" : ""}>
      <summary>
        <span class="settings-details-main">
          <span class="settings-row-title">${title}</span>
          ${hint ? `<span class="settings-row-desc">${hint}</span>` : ""}
        </span>
        ${chip}
      </summary>
      <div class="settings-details-body">
        <div class="settings-row-desc">${desc}</div>
        <div class="settings-row-control">${control}</div>
      </div>
    </details>`;
}

/** Collapsible rows the user opened, by key, so a repaint does not close them. */
const openDetails = new Set<string>();

/** Opens a collapsible details group and smoothly scrolls to it. */
export function openSettingsDetail(key: string): void {
  openDetails.add(key);
  setTimeout(() => {
    const details = document.querySelector<HTMLDetailsElement>(`[data-details-key="${key}"]`);
    if (details) {
      details.open = true;
      details.scrollIntoView({ behavior: "smooth", block: "center" });
      const input = details.querySelector<HTMLInputElement>("input");
      if (input) input.focus();
    }
  }, 120);
}

/** Reads the open rows out of the mounted panel before it is replaced. */
function captureOpenDetails(): void {
  const panel = document.querySelector<HTMLElement>(".settings-panel");
  if (!panel) return;
  openDetails.clear();
  panel.querySelectorAll<HTMLDetailsElement>(".settings-details[data-details-key]").forEach((el) => {
    const key = el.dataset.detailsKey;
    if (key && el.open) openDetails.add(key);
  });
}

function renderDownloads(): string {
  const savedDir = S.epicSettingsCache?.install_dir?.trim() || "";
  const shownDir = savedDir || S.epicDefaultDir || "—";
  const dir = row(
    t("settings.epicInstallDirTitle"),
    `${t("settings.epicInstallDirHint")} <code>${esc(shownDir)}</code>`,
    `<input id="epic-install-dir" class="input settings-path-input" value="${esc(savedDir)}" placeholder="${esc(S.epicDefaultDir || t("downloads.defaultPlaceholder"))}" autocomplete="off" spellcheck="false" />
     <button type="button" class="btn ghost small" data-act="dl-pick-install-dir">${t("common.browse")}</button>
     <button type="button" class="btn primary small" data-act="epic-save-install-dir">${t("common.save")}</button>`,
  );

  const gogSavedDir = S.gogInstallDir.trim();
  const gogShownDir = gogSavedDir || S.gogDefaultDir || "—";
  const gogDir = row(
    t("settings.gogInstallDirTitle"),
    `${t("settings.gogInstallDirHint")} <code>${esc(gogShownDir)}</code>`,
    `<input id="gog-install-dir" class="input settings-path-input" value="${esc(gogSavedDir)}" placeholder="${esc(S.gogDefaultDir || t("downloads.defaultPlaceholder"))}" autocomplete="off" spellcheck="false" />
     <button type="button" class="btn ghost small" data-act="dl-pick-gog-install-dir">${t("common.browse")}</button>
     <button type="button" class="btn primary small" data-act="gog-save-install-dir">${t("common.save")}</button>`,
  );

  const amazonSavedDir = S.amazonInstallDir.trim();
  const amazonShownDir = amazonSavedDir || S.amazonDefaultDir || "—";
  const amazonDir = row(
    t("settings.amazonInstallDirTitle"),
    `${t("settings.amazonInstallDirHint")} <code>${esc(amazonShownDir)}</code>`,
    `<input id="amazon-install-dir" class="input settings-path-input" value="${esc(amazonSavedDir)}" placeholder="${esc(S.amazonDefaultDir || t("downloads.defaultPlaceholder"))}" autocomplete="off" spellcheck="false" />
     <button type="button" class="btn ghost small" data-act="dl-pick-amazon-install-dir">${t("common.browse")}</button>
     <button type="button" class="btn primary small" data-act="amazon-save-install-dir">${t("common.save")}</button>`,
  );

  const itchSavedDir = S.itchInstallDir.trim();
  const itchShownDir = itchSavedDir || S.itchDefaultDir || "—";
  const itchDir = row(
    t("settings.itchInstallDirTitle"),
    `${t("settings.itchInstallDirHint")} <code>${esc(itchShownDir)}</code>`,
    `<input id="itch-install-dir" class="input settings-path-input" value="${esc(itchSavedDir)}" placeholder="${esc(S.itchDefaultDir || t("downloads.defaultPlaceholder"))}" autocomplete="off" spellcheck="false" />
     <button type="button" class="btn ghost small" data-act="dl-pick-itch-install-dir">${t("common.browse")}</button>
     <button type="button" class="btn primary small" data-act="itch-save-install-dir">${t("common.save")}</button>`,
  );

  const eaSavedDir = S.eaInstallDir.trim();
  const eaShownDir = eaSavedDir || S.eaDefaultDir || "—";
  const eaDir = row(
    t("settings.eaInstallDirTitle"),
    `${t("settings.eaInstallDirHint")} <code>${esc(eaShownDir)}</code>`,
    `<input id="ea-install-dir" class="input settings-path-input" value="${esc(eaSavedDir)}" placeholder="${esc(S.eaDefaultDir || t("downloads.defaultPlaceholder"))}" autocomplete="off" spellcheck="false" />
     <button type="button" class="btn ghost small" data-act="dl-pick-ea-install-dir">${t("common.browse")}</button>
     <button type="button" class="btn primary small" data-act="ea-save-install-dir">${t("common.save")}</button>`,
  );

  const ubiSavedDir = S.ubiInstallDir.trim();
  const ubiShownDir = ubiSavedDir || S.ubiDefaultDir || "—";
  const ubiDir = row(
    t("settings.ubiInstallDirTitle"),
    `${t("settings.ubiInstallDirHint")} <code>${esc(ubiShownDir)}</code>`,
    `<input id="ubi-install-dir" class="input settings-path-input" value="${esc(ubiSavedDir)}" placeholder="${esc(S.ubiDefaultDir || t("downloads.defaultPlaceholder"))}" autocomplete="off" spellcheck="false" />
     <button type="button" class="btn ghost small" data-act="dl-pick-ubi-install-dir">${t("common.browse")}</button>
     <button type="button" class="btn primary small" data-act="ubi-save-install-dir">${t("common.save")}</button>`,
  );

  const xboxSavedDir = S.xboxInstallDir.trim();
  const xboxShownDir = xboxSavedDir || S.xboxDefaultDir || "—";
  const xboxDir = row(
    t("settings.xboxDownloadDirTitle"),
    `${t("settings.xboxDownloadDirHint")} <code>${esc(xboxShownDir)}</code>`,
    `<input id="xbox-install-dir" class="input settings-path-input" value="${esc(xboxSavedDir)}" placeholder="${esc(S.xboxDefaultDir || t("downloads.defaultPlaceholder"))}" autocomplete="off" spellcheck="false" />
     <button type="button" class="btn ghost small" data-act="dl-pick-xbox-install-dir">${t("common.browse")}</button>
     <button type="button" class="btn primary small" data-act="xbox-save-install-dir">${t("common.save")}</button>`,
  );

  const bnetSavedDir = S.battlenetInstallDir.trim();
  const bnetShownDir = bnetSavedDir || S.battlenetDefaultDir || "—";
  const bnetDir = row(
    t("settings.battlenetInstallDirTitle"),
    `${t("settings.battlenetInstallDirHint")} <code>${esc(bnetShownDir)}</code>`,
    `<input id="battlenet-install-dir" class="input settings-path-input" value="${esc(bnetSavedDir)}" placeholder="${esc(S.battlenetDefaultDir || t("downloads.defaultPlaceholder"))}" autocomplete="off" spellcheck="false" />
     <button type="button" class="btn ghost small" data-act="dl-pick-battlenet-install-dir">${t("common.browse")}</button>
     <button type="button" class="btn primary small" data-act="battlenet-save-install-dir">${t("common.save")}</button>`,
  );

  const rockstarSavedDir = S.rockstarInstallDir.trim();
  const rockstarShownDir = rockstarSavedDir || S.rockstarDefaultDir || "—";
  const rockstarDir = row(
    t("settings.rockstarInstallDirTitle"),
    `${t("settings.rockstarInstallDirHint")} <code>${esc(rockstarShownDir)}</code>`,
    `<input id="rockstar-install-dir" class="input settings-path-input" value="${esc(rockstarSavedDir)}" placeholder="${esc(S.rockstarDefaultDir || t("downloads.defaultPlaceholder"))}" autocomplete="off" spellcheck="false" />
     <button type="button" class="btn ghost small" data-act="dl-pick-rockstar-install-dir">${t("common.browse")}</button>
     <button type="button" class="btn primary small" data-act="rockstar-save-install-dir">${t("common.save")}</button>`,
  );

  const profileDesc = S.networkProfile === "max" ? t("settings.netMaxDesc") : S.networkProfile === "low" ? t("settings.netLowDesc") : t("settings.netBalancedDesc");
  const profile = row(t("settings.netCardsTitle"), profileDesc, `
    <div class="seg" role="radiogroup">
      <button class="${S.networkProfile === "max" ? "active" : ""}" data-act="set-net-profile" data-profile="max">${t("settings.netMax")}</button>
      <button class="${S.networkProfile === "balanced" ? "active" : ""}" data-act="set-net-profile" data-profile="balanced">${t("settings.netBalanced")}</button>
      <button class="${S.networkProfile === "low" ? "active" : ""}" data-act="set-net-profile" data-profile="low">${t("settings.netLow")}</button>
    </div>`);

  // A hard cap, unlike the worker-count profile above. The CLI stores and
  // butlerd honour the loopback proxy; every in-process direct installer pays
  // into the same bucket from its own download loop.
  const limit = row(
    t("settings.bandwidthLimit"),
    t("settings.bandwidthLimitDesc"),
    `<input id="download-limit" class="input settings-limit-input" type="number" min="0" max="10000" step="0.1" inputmode="decimal" value="${S.downloadLimitMbps > 0 ? S.downloadLimitMbps : 0}" aria-label="${esc(t("settings.bandwidthLimit"))}" /> <span class="settings-value">Mbit/s</span><span class="settings-value" id="download-limit-mb">${S.downloadLimitMbps > 0 ? `≈ ${(S.downloadLimitMbps / 8).toFixed(2)} MB/s` : ""}</span>`,
  );

  const cdnHost = S.preferredCdn ? cdnShortLabel(S.preferredCdn) : "";
  const cdn = row(
    t("downloads.cdnLabel"),
    cdnHost ? t("downloads.cdnHintPicked", { host: cdnHost }) : t("downloads.cdnHint"),
    `<button type="button" class="btn ghost small ${cdnHost ? "" : "active"}" data-act="dl-set-cdn" data-cdn="">${t("downloads.cdnAutoShort")}</button>
     <button type="button" class="btn ghost small" data-act="dl-find-fastest-cdn">${t("downloads.cdnFind")}</button>`,
  );

  // Escape hatch for a network that cannot reach GitHub: the launcher normally
  // downloads its own legendary.exe, and this row replaces that copy.
  const legendarySaved = S.epicSettingsCache?.legendary_path?.trim() || "";
  const legendary = row(
    t("settings.legendaryBinTitle"),
    `${t("settings.legendaryBinHint")} <code>${esc(legendarySaved || t("settings.legendaryBinAuto"))}</code>`,
    `<input id="legendary-bin" class="input settings-path-input" value="${esc(legendarySaved)}" placeholder="${esc(t("settings.legendaryBinAuto"))}" autocomplete="off" spellcheck="false" />
     <button type="button" class="btn ghost small" data-act="dl-pick-legendary-bin">${t("common.browse")}</button>
     <button type="button" class="btn primary small" data-act="dl-save-legendary-bin">${t("common.save")}</button>
     <button type="button" class="btn ghost small" data-act="dl-reset-legendary-bin">${t("common.reset")}</button>`,
  );

  const updates = group(
    row(t("settings.autoUpdate"), t("settings.autoUpdateDesc"), toggle("toggle-auto-update", S.autoUpdateEnabled)) +
    row(
      t("settings.autoUpdateTime"),
      t("settings.autoUpdateTimeDesc"),
      `<input id="auto-update-time" class="input settings-time-input" value="${esc(S.autoUpdateTime)}" maxlength="5" placeholder="03:00" spellcheck="false" autocomplete="off" ${S.autoUpdateEnabled ? "" : "disabled"} aria-label="${esc(t("settings.autoUpdateTime"))}" />`,
    ),
    t("settings.updatesTitle"),
  );

  return (
    infoBox("downloads.scopeInfo") +
    group(dir + gogDir + amazonDir + itchDir + eaDir + ubiDir + xboxDir + bnetDir + rockstarDir + row(
      t("settings.importInstalled"),
      t("settings.importInstalledDesc"),
      `<button type="button" class="btn ghost small" data-act="import-installed-folder">${t("settings.importInstalledBtn")}</button>`,
    ) + profile + limit + cdn + legendary, t("downloads.settingsTitle")) +
    updates +
    group(
      row(t("downloads.speedBits"), t("downloads.speedBitsDesc"), toggle("toggle-speed-bits", S.speedInBits)) +
      row(t("downloads.pauseOnPlay"), t("downloads.pauseOnPlayDesc"), toggle("toggle-pause-on-play", S.pauseOnPlay)) +
      row(
        t("settings.finishActionTitle"),
        t("settings.finishActionDesc"),
        `<select class="settings-select" data-act="set-download-finish-action" aria-label="${esc(t("settings.finishActionTitle"))}">
          <option value="none"${S.downloadFinishAction === "none" ? " selected" : ""}>${esc(t("feat.none"))}</option>
          <option value="notify"${S.downloadFinishAction === "notify" ? " selected" : ""}>${esc(t("settings.finishActionNotify"))}</option>
          <option value="sleep"${S.downloadFinishAction === "sleep" ? " selected" : ""}>${esc(t("settings.finishActionSleep"))}</option>
          <option value="shutdown"${S.downloadFinishAction === "shutdown" ? " selected" : ""}>${esc(t("settings.finishActionShutdown"))}</option>
        </select>`,
      ) +
      (IS_WINDOWS
        ? row(t("settings.autoDesktopShortcut"), t("settings.autoDesktopShortcutDesc"), toggle("toggle-auto-desktop-shortcut", S.autoDesktopShortcut))
        : "") +
      row(t("settings.offlineTitle"), t("settings.offlineDesc"), toggle("toggle-offline-mode", S.offlineMode)) +
      row(t("downloads.cacheClear"), t("settings.netCacheDesc"), `<button type="button" class="btn ghost small" data-act="dl-cleanup-cache">${t("downloads.cacheClearBtn")}</button>`) +
      row(t("settings.pictureCache"), t("settings.pictureCacheDesc"), `<span class="settings-value tabular-nums">${S.pictureCacheBytes != null ? fmtBytes(S.pictureCacheBytes) : ""}</span><button type="button" class="btn ghost small" data-act="clear-picture-cache">${t("downloads.cacheClearBtn")}</button>`),
      t("settings.netAdvTitle"),
    )
  );
}

/** Cloud saves page: its own top-level section instead of an Integrations block. */
function renderCloud(): string {
  return renderCloudBackupSettingsGroup() + renderBackupsSection();
}

/**
 * Collections page: import from each client, then review, edit, merge or
 * delete the result. Imports union members by name; the merge action does the
 * same for differently named collections.
 */
function renderCollections(): string {
  const sources: Array<{ id: string; name: string; desc: string; act: string }> = [];
  // Only the Windows Epic Games Launcher keeps importable collections.
  if (IS_WINDOWS) {
    sources.push({
      id: "epic",
      name: t("col.importEpic"),
      desc: t("col.importEpicDesc"),
      act: "import-egl-collections",
    });
  }
  sources.push(
    {
      id: "gog",
      name: t("col.importGalaxy"),
      desc: t("col.importGalaxyDesc"),
      act: "gog-import-galaxy-tags",
    },
    {
      id: "steam",
      name: t("col.importSteam"),
      desc: t("col.importSteamDesc"),
      act: "steam-import-collections",
    },
  );
  const importCards = sources.map((source) => `
    <div class="card col-import-card" data-search="${esc(`${source.name} ${source.desc}`)}">
      <div class="col-import-head">
        <span class="col-import-logo">${storeLogo(source.id, 24) || icon("layers", 24)}</span>
        <span class="col-import-title">${esc(source.name)}</span>
      </div>
      <div class="col-import-desc">${esc(source.desc)}</div>
      <button type="button" class="btn ghost small" data-act="${source.act}">${icon("download", 13)} ${t("col.importBtn")}</button>
    </div>`).join("");

  // Unique games, not memberships: a title in two collections still counts once.
  const uniqueGames = new Set<string>();
  for (const collection of S.epicCollections) {
    for (const key of collectionMemberGames(collection)) {
      const title = summaryOf(key)?.title;
      uniqueGames.add(title ? canonicalGameTitle(title) || key.toLowerCase() : key.toLowerCase());
    }
  }
  const summary = S.epicCollections.length > 0
    ? `<span class="col-settings-summary">${esc(t("col.settingsSummary", { count: S.epicCollections.length, games: uniqueGames.size }))}</span>`
    : "";
  const newButton = `<button type="button" class="btn primary small" data-act="open-new-collection-modal">${icon("plus", 13)} ${t("col.newCollection")}</button>`;
  const newSmartButton = `<button type="button" class="btn ghost small" data-act="open-new-smart-collection">${icon("sparkles", 13)} ${t("col.newSmart")}</button>`;
  const overviewButton = `<button type="button" class="btn ghost small" data-act="open-col-gallery">${icon("layout-grid", 13)} ${t("col.openOverview")}</button>`;
  // Empty lists get one centered call to action, not a second copy in the header.
  const headButtons = S.epicCollections.length > 0
    ? `<div class="col-settings-head-actions">${overviewButton}${newSmartButton}${newButton}</div>`
    : "";

  const cards = S.epicCollections.length === 0
    ? `<div class="card col-settings-empty">
         <span class="col-settings-empty-icon">${icon("folder", 26)}</span>
         <div class="col-settings-empty-title">${t("col.noCollectionsLong")}</div>
         <div class="col-settings-empty-actions">${newButton}${newSmartButton}</div>
       </div>`
    : S.epicCollections.map((c) => {
        const smart = isSmartStoredCollection(c);
        const merging = S.colMergeSource === c.id && !smart;
        const deleting = S.colDeleteConfirm === c.id;
        // Smart collections have no stored members to merge; only manual targets remain.
        const targets = S.epicCollections.filter((other) => other.id !== c.id && !isSmartStoredCollection(other));
        const gameKeys = collectionMemberGames(c);
        const count = gameKeys.length;
        const ruleText = smart ? describeCollectionRules(collectionRulesOf(c)).join(" · ") : "";
        const mergePanel = merging
          ? `<div class="col-merge-panel">
               <span class="settings-row-desc">${t("col.mergeInto")}</span>
               ${targets.map((other) => `<button type="button" class="btn ghost small" data-act="col-merge-into" data-id="${esc(other.id)}" data-source="${esc(c.id)}">${esc(other.name)} <span class="tabular-nums">${collectionMemberCount(other)}</span></button>`).join("")}
               <button type="button" class="btn ghost danger small" data-act="col-merge-cancel">${t("common.cancelShort")}</button>
             </div>`
          : "";
        const deletePanel = deleting
          ? `<div class="col-merge-panel">
               <span class="settings-row-desc"><strong>${t("col.deleteAsk", { name: esc(c.name) })}</strong> ${t("col.deleteHint")}</span>
               <button type="button" class="btn danger small" data-act="col-settings-delete-confirm" data-id="${esc(c.id)}">${t("common.delete")}</button>
               <button type="button" class="btn ghost danger small" data-act="col-settings-delete-cancel">${t("common.cancelShort")}</button>
             </div>`
          : "";
        const thumbs: string[] = [];
        for (let i = 0; i < gameKeys.length && thumbs.length < 3; i++) {
          const cover = summaryOf(gameKeys[i])?.cover;
          if (cover) thumbs.push(cover);
        }
        const cardMarker = smart && !isCollectionIcon(c.emoji) ? icon("sparkles", 16) : collectionMarker(c.emoji, 16);
        const visualHtml = thumbs.length > 0
          ? `<div class="col-settings-mini-strip">${thumbs.map((img) => `<div class="col-settings-mini-thumb"><img src="${esc(cachedImage(img, IMAGE_THUMB_WIDTH))}" alt="" loading="lazy" /></div>`).join("")}</div>`
          : `<span class="col-settings-marker">${cardMarker}</span>`;
        const kindLabel = smart ? t("col.smartTag") : t("col.kindManual");

        return `
          <div class="card col-settings-card" data-search="${esc(`${c.name} ${kindLabel} ${ruleText} ${t("col.gameCount", { count })}`)}">
            <div class="col-settings-card-head">
              ${visualHtml}
              <div class="col-settings-copy">
                <div class="col-settings-name" title="${esc(c.name)}">${cardMarker} <span class="col-settings-name-text">${esc(c.name)}</span> <span class="chip col-settings-kind">${esc(kindLabel)}</span></div>
                <div class="col-settings-count">${t("col.gameCount", { count })}${ruleText ? ` · ${esc(ruleText)}` : ""}</div>
              </div>
            </div>
            <div class="col-settings-actions">
              <button type="button" class="btn ghost small" data-act="edit-collection" data-col-id="${esc(c.id)}">${icon(smart ? "sparkles" : "edit", 12)} ${t("col.edit")}</button>
              ${smart ? "" : `<button type="button" class="btn ghost small" data-act="col-merge-ask" data-id="${esc(c.id)}" ${targets.length === 0 ? "disabled" : ""}>${icon("arrow-left-right", 12)} ${t("col.merge")}</button>`}
              <button type="button" class="btn ghost danger small col-settings-delete" data-act="col-settings-delete-ask" data-id="${esc(c.id)}">${icon("trash", 12)} ${t("common.delete")}</button>
            </div>
            ${mergePanel}${deletePanel}
          </div>`;
      }).join("");

  return (
    infoBox("col.settingsInfo") +
    `<div class="settings-section-head">
       <h3 class="section-title">${t("col.importTitle")}</h3>
     </div>
     <div class="col-import-grid">${importCards}</div>
     <div class="settings-section-head col-settings-head">
       <div class="col-settings-heading">
         <h3 class="section-title">${t("col.allCollections")}</h3>
         ${summary}
       </div>
       ${headButtons}
     </div>
     ${S.epicCollections.length === 0 ? cards : `<div class="col-settings-grid">${cards}</div>`}`
  );
}

/** Hand-back actions per store id (missing entries have no open command). */
const LAUNCHER_OPEN: Record<string, { act: string; withId: boolean }> = {
  steam: { act: "steam-open-client", withId: false },
  xbox: { act: "companion-open", withId: true },
  battlenet: { act: "companion-open", withId: true },
  ubisoft: { act: "companion-open", withId: true },
  ea: { act: "companion-open", withId: true },
  rockstar: { act: "companion-open", withId: true },
  riot: { act: "companion-open", withId: true },
};

/** Stores Efxlve installs, updates and launches on its own; their clients are optional. */
const MANAGED_LAUNCHERS = new Set(["epic", "gog", "amazon", "itch"]);

/** One info box per category: what the launcher manages, what the clients do. */
function launcherInfoBox(): string {
  return `${infoBox("launchers.infoManaged")}${infoBox("launchers.infoDelegated")}`;
}

/**
 * Launchers page: which store clients are installed, where they live, and
 * where to get the missing ones. The launcher never installs a client itself.
 */
function renderLaunchers(): string {
  const refresh = `<button type="button" class="btn ghost small" data-act="refresh-launchers" ${S.launchersLoading ? "disabled" : ""}>${icon("refresh", 13)} ${S.launchersLoading ? t("settings.scanning") : t("settings.rescan")}</button>`;
  if (S.launchers.length === 0) {
    return S.launchersLoading
      ? `<div class="empty-state"><span class="spinner"></span></div>`
      : `<div class="settings-section-head"><h3 class="section-title">${t("launchers.managedTitle")}</h3>${refresh}</div>` +
        launcherInfoBox();
  }
  const managed: string[] = [];
  const delegated: string[] = [];
  const handoff: string[] = [];
  for (const l of S.launchers) {
    const open = LAUNCHER_OPEN[l.id];
    const chip = l.installed
      ? `<span class="chip ok">${t("launchers.detected")}</span>`
      : `<span class="chip warn">${t("launchers.missing")}</span>`;
    const openBtn = l.installed && open
      ? `<button type="button" class="btn ghost small" data-act="${open.act}"${open.withId ? ` data-id="${l.id}"` : ""}>${t("accounts.openClient")}</button>`
      : "";
    const downloadBtn = l.installed
      ? ""
      : `<button type="button" class="btn ghost small" data-act="open-external-url" data-url="${esc(l.downloadUrl)}">${t("launchers.download")}</button>`;
    // Epic, GOG, Amazon Games and itch.io are fully managed by the launcher;
    // their clients are only needed to import what those clients installed.
    const note = l.id === "epic"
      ? t("launchers.epicNote", { section: t("settings.secIntegrations") })
      : l.id === "gog"
        ? t("launchers.gogNote", { section: t("settings.secIntegrations") })
        : l.id === "amazon"
          ? t("launchers.amazonNote")
          : l.id === "itch"
            ? t("launchers.itchNote")
            : "";
    const rowHtml = `
      <div class="row settings-row">
        <span class="acc-store-mark">${storeLogo(l.id, 24) || icon("layers", 24)}</span>
        <div class="row-main">
          <div class="settings-row-title">${esc(l.name)}</div>
          ${l.path ? `<div class="settings-row-desc"><code>${esc(l.path)}</code></div>` : ""}
          ${note ? `<div class="settings-row-desc">${note}</div>` : ""}
        </div>
        <div class="settings-row-control">${chip}${openBtn}${downloadBtn}</div>
      </div>`;
    // Managed stores are handled here; Steam and the companion clients own the play.
    if (MANAGED_LAUNCHERS.has(l.id)) managed.push(rowHtml);
    else delegated.push(rowHtml);
    // The optional handoff gets its own labelled row: a bare switch in the
    // store row did not say what it would do.
    if (l.installed && (l.id === "epic" || l.id === "gog" || l.id === "amazon")) {
      const on = l.id === "epic"
        ? S.delegateEpic
        : l.id === "gog"
          ? S.delegateGog
          : S.delegateAmazon;
      handoff.push(`
        <div class="row settings-row">
          <span class="acc-store-mark">${storeLogo(l.id, 24) || icon("layers", 24)}</span>
          <div class="row-main">
            <div class="settings-row-title">${esc(l.name)}</div>
            <div class="settings-row-desc">${t("launchers.delegateDesc")}</div>
          </div>
          <div class="settings-row-control">
            <span class="settings-value">${t("launchers.delegate")}</span>
            <label class="switch"><input type="checkbox" data-act="toggle-delegate-store" data-store="${l.id}" ${on ? "checked" : ""} /><span class="track"></span></label>
          </div>
        </div>`);
    }
  }
  const managedHead = `<div class="settings-section-head"><h3 class="section-title">${t("launchers.managedTitle")}</h3>${refresh}</div>`;
  return (
    managedHead +
    infoBox("launchers.infoManaged") +
    `<div class="list settings-group">${managed.join("")}</div>` +
    (handoff.length > 0
      ? group(handoff.join(""), t("launchers.handoffTitle"), infoBox("launchers.handoffInfo"))
      : "") +
    group(delegated.join(""), t("launchers.delegatedTitle"), infoBox("launchers.infoDelegated"))
  );
}

function renderUbiDirect(): string {
  return row(
    t("settings.ubiDirectTitle"),
    t("settings.ubiDirectDesc"),
    toggle("toggle-ubi-direct", S.ubiDirectEnabled),
  );
}

function renderRockstarDirect(): string {
  return row(
    t("settings.rockstarDirectTitle"),
    t("settings.rockstarDirectDesc"),
    toggle("toggle-rockstar-direct", S.rockstarDirectEnabled),
  );
}

function renderBattlenetDirect(): string {
  return row(
    t("settings.battlenetDirectTitle"),
    t("settings.battlenetDirectDesc"),
    toggle("toggle-battlenet-direct", S.battlenetDirectEnabled),
  );
}

function renderXboxDirect(): string {
  return row(
    t("settings.xboxDirectTitle"),
    t("settings.xboxDirectDesc"),
    toggle("toggle-xbox-direct", S.xboxDirectEnabled),
  );
}

/**
 * Detection lists can hold every game on the PC (a full EGL install reports
 * hundreds), so their rows stay behind one disclosure instead of stretching the
 * settings page. The body scrolls in place once it grows past a few rows.
 */
function detectedGamesDetails(key: string, count: number, rows: string): string {
  if (!rows) return "";
  return `
    <details class="settings-details" data-details-key="${esc(key)}">
      <summary>
        <span class="settings-details-main"><span class="settings-row-title">${esc(t("settings.detectedGames"))}</span></span>
        <span class="chip tabular-nums">${count}</span>
      </summary>
      <div class="settings-details-body"><div class="list settings-detected-games">${rows}</div></div>
    </details>`;
}

function renderIntegrations(): string {
  if (S.settingsIntegrationsLoading && !S.settingsIntegrationsLoaded) {
    return `<div class="empty-state"><span class="spinner"></span><p>${t("settings.scanning")}</p></div>`;
  }
  const egl = S.eglDetectedList ?? [];
  // The sync writes install records to installed.json; the library grid comes
  // from the signed-in account's owned catalog. Keep the account step next to
  // the import: the records are useful now, the cards appear after connecting.
  const epicReady = S.epicPhase === "library" && Boolean(S.epicAccount);
  // The import writes Legendary's install records and needs no account, so it
  // stays available next to the account step. Connecting is what makes the
  // owned catalog appear in the library.
  const eglImport = `<button class="btn ${epicReady ? "primary" : "ghost"} small" data-act="epic-sync-egl" ${S.eglSyncing ? "disabled" : ""}>${S.eglSyncing ? t("settings.eglSyncing") : t("settings.eglSync")}</button>`;
  const eglAction = egl.length > 0
    ? epicReady
      ? eglImport
      : `<button class="btn primary small" data-act="epic-connect">${icon("user", 13)} ${t("accounts.connectCta")}</button>${eglImport}`
    : `<button class="btn ghost small" data-act="epic-refresh-egl">${t("settings.rescan")}</button>`;
  const eglDesc = egl.length > 0 && !epicReady
    ? `${t("settings.eglDesc")} ${t("settings.eglNeedsEpic")}`
    : t("settings.eglDesc");
  const eglRows = egl.map((g: EglDetectedGame) => `
    <div class="row">
      <div class="row-main"><div class="row-title">${esc(g.title)}</div><div class="row-meta" title="${esc(g.installPath)}">${esc(g.installPath)}</div></div>
      <span class="row-meta">${fmtBytes(measuredSize(g.appName) ?? g.installSize)}</span>
    </div>`).join("");

  const eglGroup =
    row(egl.length > 0 ? `${egl.length} ${t("settings.eglDetected")}` : t("settings.eglNone"), eglDesc, eglAction) +
    detectedGamesDetails("egl-games", egl.length, eglRows) +
    // Epic's own uninstaller deletes the games together with the launcher; this
    // removes only launcher-owned files and migrates the games into Legendary first.
    // The button is hidden when the launcher is not installed, with a rescan in
    // case the detection missed it.
    (S.eglLauncherPresent
      ? row(t("settings.eglRemoveTitle"), t("settings.eglRemoveDesc"),
          `<button class="btn danger small" data-act="egl-remove-open">${icon("trash", 13)} ${t("settings.eglRemove")}</button>`)
      : row(t("settings.eglRemoveTitle"), t("settings.eglRemoveMissing"),
          `<button class="btn ghost small" data-act="egl-remove-rescan">${t("settings.rescan")}</button>`));

  // GOG Galaxy parity: games installed by the official client are detected from
  // its registry entries and can be imported with full launcher support.
  const galaxy = S.gogGalaxyDetected ?? [];
  const galaxyAction = galaxy.length > 0
    ? `<button class="btn primary small" data-act="gog-galaxy-import" ${S.gogGalaxySyncing ? "disabled" : ""}>${S.gogGalaxySyncing ? t("settings.eglSyncing") : t("settings.gogGalaxyImport")}</button>`
    : `<button class="btn ghost small" data-act="gog-galaxy-scan">${t("settings.rescan")}</button>`;
  const galaxyRows = galaxy.map((g: GalaxyDetectedGame) => `
    <div class="row">
      <div class="row-main"><div class="row-title">${esc(g.title)}</div><div class="row-meta" title="${esc(g.installPath)}">${esc(g.installPath)}</div></div>
      ${g.version ? `<span class="row-meta">v${esc(g.version)}</span>` : ""}
    </div>`).join("");
  const galaxyGroup =
    row(
      galaxy.length > 0 ? t("settings.gogGalaxyFound", { count: galaxy.length }) : t("settings.gogGalaxyNone"),
      t("settings.gogGalaxyDesc"),
      galaxyAction,
    ) + detectedGamesDetails("gog-galaxy-games", galaxy.length, galaxyRows) +
    // Comet stands in for Galaxy's Communication Service while a GOG game
    // plays, so in-game achievements unlock without the official client.
    row(t("settings.cometTitle"), t("settings.cometDesc"), toggle("toggle-gog-comet", S.gogCometEnabled));

  const sgdb = detailsRow(
    "sgdb",    t("settings.sgdbTitle"),
    t("settings.sgdbDesc"),
    `<span class="chip ${S.steamGridApiKey ? "ok" : ""}">${S.steamGridApiKey ? t("settings.connected") : t("settings.keyMissing")}</span>`,
    `<input id="settings-sgdb-key-input" type="${S.showSettingsSgdbKey ? "text" : "password"}" class="input settings-path-input" placeholder="${t("settings.sgdbPlaceholder")}" value="${esc(S.steamGridApiKey || "")}" spellcheck="false" autocomplete="off" />
     <button class="icon-btn" data-act="toggle-sgdb-key-visibility" title="${t("settings.showHide")}">${icon(S.showSettingsSgdbKey ? "eye-off" : "eye", 15)}</button>
     <button class="btn primary small" data-act="save-sgdb-key">${t("common.save")}</button>
     <button class="btn ghost small" data-act="test-sgdb-key">${t("settings.test")}</button>
     <button class="btn ghost small" data-act="open-external-url" data-url="https://www.steamgriddb.com/profile/preferences/api">${t("settings.getFreeKey")}</button>`,
  );

  const eos = renderEosSettingsRow();

  // IGDB (Twitch): the shared proxy is the default, so nobody has to register a
  // Twitch app. Own credentials stay possible — the secret is write-only here,
  // sealed on disk and only ever read back by Rust.
  const igdbProxyDown = S.igdbMode === "proxy" && S.igdbProxyReachable === false;
  const igdbModeLine = igdbProxyDown
    ? t("igdb.proxyMissing")
    : S.igdbMode === "direct"
      ? t("igdb.modeDirect")
      : S.igdbMode === "proxy"
        ? t("igdb.modeProxy")
        : t("igdb.modeOff");
  const igdb = detailsRow(
    "igdb",    t("settings.igdbTitle"),
    t("settings.igdbDesc"),
    igdbProxyDown
      ? `<span class="chip warn">${t("igdb.proxyDown")}</span>`
      : `<span class="chip ${S.igdbConfigured ? "ok" : ""}">${S.igdbConfigured ? t("settings.connected") : t("settings.keyMissing")}</span>`,
    `<div class="settings-row-desc" style="flex-basis:100%">${esc(igdbModeLine)}</div>
     <input id="settings-igdb-proxy" class="input settings-path-input" placeholder="${esc(t("settings.igdbProxyPlaceholder"))}" value="${esc(S.igdbProxyUrl)}" spellcheck="false" autocomplete="off" />
     <input id="settings-igdb-id" class="input settings-path-input" placeholder="${esc(t("settings.igdbIdPlaceholder"))}" value="${esc(S.igdbClientId)}" spellcheck="false" autocomplete="off" />
     <input id="settings-igdb-secret" type="${S.showSettingsIgdbSecret ? "text" : "password"}" class="input settings-path-input" placeholder="${esc(t(S.igdbConfigured ? "settings.igdbSecretStored" : "settings.igdbSecretPlaceholder"))}" value="" spellcheck="false" autocomplete="off" />
     <button class="icon-btn" data-act="toggle-igdb-secret-visibility" title="${t("settings.showHide")}">${icon(S.showSettingsIgdbSecret ? "eye-off" : "eye", 15)}</button>
     <button class="btn primary small" data-act="save-igdb-credentials">${t("common.save")}</button>
     <button class="btn ghost small" data-act="test-igdb">${t("settings.test")}</button>
     <button class="btn ghost small" data-act="open-external-url" data-url="https://dev.twitch.tv/console/apps/create">${t("settings.getFreeKey")}</button>
     ${S.igdbMode === "direct" ? `<button class="btn ghost small" data-act="clear-igdb-credentials">${t("common.delete")}</button>` : ""}`,
  );

  // RetroAchievements: the official web API key is write-only; the row only
  // learns whether one is stored and which username it belongs to.
  const ra = detailsRow(
    "ra",
    t("settings.raTitle"),
    t("settings.raDesc"),
    `<span class="chip ${S.raConfigured ? "ok" : ""}">${S.raConfigured ? t("settings.connected") : t("settings.keyMissing")}</span>`,
    `<input id="settings-ra-username" class="input settings-path-input" placeholder="${esc(t("settings.raUsernamePlaceholder"))}" value="${esc(S.raUsername)}" spellcheck="false" autocomplete="off" />
     <input id="settings-ra-key" type="password" class="input settings-path-input" placeholder="${esc(t("settings.raKeyPlaceholder"))}" value="" spellcheck="false" autocomplete="off" />
     <button class="btn primary small" data-act="save-ra-credentials">${t("common.save")}</button>
     <button class="btn ghost small" data-act="test-ra">${t("settings.test")}</button>
     <button class="btn ghost small" data-act="open-external-url" data-url="https://retroachievements.org/controlpanel.php">${esc(t("settings.raGetKey"))}</button>`,
  );

  // Exophase: public cross-platform mirror. No key and no token; a username,
  // profile URL or numeric player id is enough.
  const exophase = detailsRow(
    "exophase",
    t("settings.exophaseTitle"),
    t("settings.exophaseDesc"),
    `<span class="chip ${S.exophaseEnabled && S.exophaseConfigured ? "ok" : ""}">${
      S.exophaseEnabled
        ? S.exophaseConfigured
          ? t("settings.connected")
          : t("accounts.notConnected")
        : t("settings.storeNotifOff")
    }</span>`,
    `<div class="settings-exophase-enable"><span>${esc(t("profile.exophaseShowTab"))}</span>${toggle("exophase-enabled", S.exophaseEnabled)}</div>
     <input id="settings-exophase-username" class="input settings-path-input" placeholder="${esc(t("settings.exophasePlaceholder"))}" value="${esc(S.exophaseUsername)}" spellcheck="false" autocomplete="off" />
     <button class="btn primary small" data-act="save-exophase-username">${t("common.save")}</button>
     <button class="btn ghost small" data-act="open-external-url" data-url="https://www.exophase.com/">exophase.com</button>`,
  );

  // Amazon Games runs through the open-source Nile helper; the row reports
  // whether it is already on disk and links to the account card.
  const nileReady = Boolean(S.amazonStatus?.binary);
  const nileGroup = row(
    t("settings.nileTitle"),
    t("settings.nileDesc"),
    `<span class="chip ${nileReady ? "ok" : ""}">${nileReady ? t("settings.nileReady") : t("settings.nilePending")}</span>
     <button class="btn ghost small" data-view="accounts">${icon("user", 13)} ${t("settings.nileAccount")}</button>`,
  );

  // Opt-in per client: quit it once the game it launched closes. Steam keeps
  // its own localStorage toggle; Epic, GOG, Amazon and the companion clients
  // read the Rust settings.
  const exitToggle = (store: string) =>
    `<label class="switch"><input type="checkbox" data-act="toggle-client-exit" data-store="${store}" ${S.companionCloseAfterPlay[store] ? "checked" : ""} /><span class="track"></span></label>`;
  const afterPlaying = group(
    row(t("settings.steamExitAfterPlay"), t("settings.steamExitAfterPlayDesc"), toggle("toggle-steam-exit-after-play", S.steamExitAfterPlay)) +
    row(t("settings.epicExitAfterPlay"), t("settings.clientExitAfterPlayDesc"), exitToggle("epic")) +
    row(t("settings.gogExitAfterPlay"), t("settings.clientExitAfterPlayDesc"), exitToggle("gog")) +
    row(t("settings.amazonExitAfterPlay"), t("settings.clientExitAfterPlayDesc"), exitToggle("amazon")) +
    row(t("settings.eaExitAfterPlay"), t("settings.clientExitAfterPlayDesc"), exitToggle("ea")) +
    row(t("settings.ubiExitAfterPlay"), t("settings.clientExitAfterPlayDesc"), exitToggle("ubisoft")) +
    row(t("settings.bnetExitAfterPlay"), t("settings.clientExitAfterPlayDesc"), exitToggle("battlenet")) +
    row(t("settings.riotExitAfterPlay"), t("settings.clientExitAfterPlayDesc"), exitToggle("riot")) +
    row(t("settings.rockstarExitAfterPlay"), t("settings.clientExitAfterPlayDesc"), exitToggle("rockstar")),
    t("settings.afterPlayingTitle"),
  );

  // EA direct launch: our LSX server answers the game and the EA background
  // service is stopped only for the session, then restored.
  const eaDirectGroup = group(
    row(
      `${t("settings.eaDirectTitle")}`,
      `${t("settings.eaDirectDesc")}${S.eaDirectLastError ? ` <span class="row-meta">${esc(t("settings.eaDirectFailed", { error: S.eaDirectLastError }))}</span>` : ""}`,
      toggle("toggle-ea-direct", S.eaDirectEnabled),
    ),
    t("settings.eaDirectGroup"),
  );

  return (
    infoBox("settings.integrationsInfo") +
    // The Epic Games Launcher scan/removal and the EOS overlay are Windows
    // surfaces; on Linux/macOS the rebuilt Epic client is a separate app and
    // legendary owns installs, so neither group applies.
    (IS_WINDOWS
      ? group(eglGroup, t("settings.eglTitle")) + group(eos, t("settings.eosGroupTitle"))
      : "") +
    group(galaxyGroup, t("settings.gogGalaxyTitle")) +
    group(nileGroup, t("settings.nileTitle")) +
    group(renderUbiDirect(), t("external.ubisoftTitle")) +
    group(renderXboxDirect(), t("external.xboxTitle")) +
    group(renderBattlenetDirect(), t("external.battlenetTitle")) +
    group(renderRockstarDirect(), t("external.rockstarTitle")) +
    renderSteamGroup() +
    eaDirectGroup +
    afterPlaying +
    group(sgdb, t("settings.coverArtTitle")) +
    group(igdb, t("settings.igdbGroup")) +
    group(ra, t("settings.raGroup")) +
    group(exophase, t("settings.exophaseGroup"))
  );
}

/**
 * The Social section: Discord itself — the page, Rich Presence and staying
 * open. It used to live inside Integrations, where nobody found it.
 */
function renderSocial(): string {
  // Discord lives in the launcher: the real web client opens as a page, and
  // the community server stays one click away.
  const discord = row(
    t("settings.aboutDiscord"),
    t("settings.discordDesc"),
    `<button class="btn ghost small" data-view="discord">${icon("discord", 13)} ${t("overlay.openDiscord")}</button>
     <button class="btn ghost small" data-act="open-external-url" data-url="${DISCORD_INVITE_URL}">${icon("external", 13)} ${t("settings.discordJoin")}</button>`,
  );

  const presence = row(
    t("settings.presenceTitle"),
    t("settings.presenceDesc"),
    toggle("toggle-presence", S.presenceEnabled),
  );

  // The Discord page is the message channel: keeping it loaded is what lets
  // messages and calls arrive while a game runs. Off by default (the first
  // visit is prewarmed); turning it on keeps the page parked after that.
  const discordAlways = row(
    t("settings.discordAlwaysTitle"),
    t("settings.discordAlwaysDesc"),
    toggle("toggle-discord-always", keepDiscordOpen()),
  );

  // Windows only: the Discord page goes through a local ByeDPI relay (DoH +
  // TLS desync) when the network blocks Discord. WebView2 reads the proxy
  // switches at startup, so a change shows a restart note until relaunch.
  const repairButton = S.discordAccessActive
    ? ""
    : ` <button type="button" class="btn ghost small" data-act="repair-discord-access"${S.discordAccessBusy ? " disabled" : ""}>${icon("download", 12)} <span>${esc(t("settings.discordAccessRepair"))}</span></button>`;
  const accessNotes =
    (S.discordAccessBusy
      ? `<div class="settings-note-warn">${esc(t("common.downloadingNow"))}</div>`
      : "") +
    (S.discordAccessEnabled !== S.discordAccessActive
      ? `<div class="settings-note-warn">${esc(t("settings.discordAccessRestart"))}</div>`
      : "") +
    (S.discordAccessEnabled && S.discordAccessError
      ? `<div class="settings-note-warn">${esc(t("settings.discordAccessError").replace("{0}", localizeMessage(S.discordAccessError)))}${repairButton}</div>`
      : "");
  const discordAccess = IS_WINDOWS
    ? row(
        t("settings.discordAccessTitle"),
        t("settings.discordAccessDesc") + accessNotes,
        toggle("toggle-discord-access", S.discordAccessEnabled, S.discordAccessBusy ? "disabled" : ""),
      )
    : "";

  return group(discord + discordAccess + presence + discordAlways, t("settings.secSocial"));
}

/** Localized controller family names (kept literal so the key audit sees them). */
const CONTROLLER_KIND_KEYS: Record<ControllerKind, string> = {
  playstation: "controller.kindPlaystation",
  xbox: "controller.kindXbox",
  switch: "controller.kindSwitch",
  steamdeck: "controller.kindSteamDeck",
  generic: "controller.kindGeneric",
};

/**
 * Controller section: what is plugged in right now, plus the XInput bridge
 * status. Windows shows PlayStation pads as DirectInput devices, so games that
 * only read XInput (Dead by Daylight and friends) need ViGEmBus/DS4Windows or
 * Steam Input; we detect both and point at the official downloads.
 */
function renderController(): string {
  const pads = (navigator.getGamepads ? navigator.getGamepads() : []).filter(
    (g): g is Gamepad => g !== null && g.connected,
  );
  const status = S.controllerBridge;
  // A running bridge presents the physical pad to the WebView as a virtual
  // Xbox pad, so the PlayStation pad behind it is active too. Until the worker
  // has actually opened that pad it is still pending, not active.
  const activeKinds = new Set(pads.map((g) => controllerKind(g.id)));
  if (status?.bridgeRunning && status.bridgeDevice) activeKinds.add("playstation");
  // Chromium hides a connected pad from the Gamepad API until one of its
  // buttons is pressed; the HID list still shows it, one press short of active.
  const pendingPads = S.connectedControllers.filter((pad) => !activeKinds.has(pad.kind));
  const rows = [
    ...pads.map((g) => {
      const name = g.id.split("(")[0].trim();
      return row(
        esc(name),
        t(CONTROLLER_KIND_KEYS[controllerKind(g.id)]),
        `<span class="chip ok">${t("controller.connected")}</span>`,
      );
    }),
    ...pendingPads.map((pad) =>
      row(
        esc(pad.name || t(CONTROLLER_KIND_KEYS[pad.kind])),
        t(CONTROLLER_KIND_KEYS[pad.kind]),
        `<span class="chip">${t("controller.pressToActivate")}</span>`,
      ),
    ),
  ];
  const padRows = rows.length > 0
    ? rows.join("")
    : row(
        t("controller.none"),
        t("controller.noneDesc"),
        `<button class="btn ghost small" data-act="controller-refresh">${t("controller.refresh")}</button>`,
      );

  const bridgeRunning = status?.bridgeRunning ?? false;
  const bridgeChip = status === null
    ? `<span class="chip">${t("controller.checking")}</span>`
    : !status.viEmBus
      ? `<span class="chip warn">${t("controller.bridgeMissing")}</span>`
      : bridgeRunning
        ? `<span class="chip ok">${status.bridgeDevice ? t("controller.bridgeRunningWith", { name: status.bridgeDevice }) : t("controller.bridgeWaiting")}</span>`
        : `<span class="chip">${t("controller.bridgeStopped")}</span>`;
  const bridgeControls = status === null
    ? ""
    : !status.viEmBus
      ? `${bridgeChip}
         <button class="btn ghost small" data-act="open-external-url" data-url="https://github.com/nefarius/ViGEmBus/releases">${t("controller.downloadVigem")}</button>
         <button class="btn ghost small" data-act="controller-refresh">${t("controller.refresh")}</button>`
      : `${bridgeChip}${toggle("toggle-controller-bridge", bridgeRunning)}`;
  const deckNote = isSteamDeckDevice() || pads.some((g) => controllerKind(g.id) === "steamdeck")
    ? `<p class="page-sub">${t("controller.deckNote")}</p>`
    : "";
  const fullscreenMaster = row(
    t("fullscreen.allowTitle"),
    t("fullscreen.allowDesc"),
    toggle("toggle-fullscreen-enabled", S.fullscreenModeEnabled),
  );
  // The auto-enter preference cannot do anything while the mode itself is off.
  const fullscreenAuto = S.fullscreenModeEnabled
    ? row(
        t("controller.fullscreenAutoTitle"),
        t("controller.fullscreenAutoDesc"),
        toggle("toggle-fullscreen-auto", S.fullscreenAutoEnter),
      )
    : "";
  const fullscreenOptions = S.fullscreenModeEnabled
    ? row(t("couch.swapAB"), t("couch.swapABDesc"), toggle("toggle-fullscreen-swap-ab", S.fullscreenSwapAB)) +
      row(t("couch.haptics"), t("couch.hapticsDesc"), toggle("toggle-fullscreen-haptics", S.fullscreenHaptics)) +
      row(t("couch.keyboardToggle"), t("couch.keyboardToggleDesc"), toggle("toggle-fullscreen-keyboard", S.fullscreenKeyboard)) +
      row(t("couch.hints"), t("couch.hintsDesc"), toggle("toggle-fullscreen-hints", S.fullscreenHints)) +
      row(
        t("couch.controls"),
        t("couch.controlsHint"),
        `<button class="btn ghost small" data-act="open-couch-controls">${icon("gamepad-2", 14)} ${t("couch.controls")}</button>`,
      )
    : "";
  const bridge = row(
    t("controller.bridgeTitle"),
    t("controller.bridgeDesc"),
    bridgeControls,
    true,
  );

  const virtualNote = IS_WINDOWS && status?.bridgeRunning
    ? infoBox("controller.bridgeVirtualNote")
    : "";
  const pendingNote = pendingPads.length > 0 ? infoBox("controller.pressToActivateDesc") : "";
  return group(padRows, t("controller.padsTitle")) + pendingNote + virtualNote + group(fullscreenMaster + fullscreenAuto + fullscreenOptions, t("fullscreen.mode")) + deckNote + (IS_WINDOWS ? group(bridge, t("settings.secController")) : "");
}

/** Steam Direct card: the shared Accounts session plus transfer options. */
function renderSteamDirectGroup(): string {
  if (!IS_WINDOWS || !S.steamStatus?.installed) return "";
  const status = S.steamDirectStatus;
  const auth = status?.auth;
  const signedIn = auth?.state === "signed_in";
  const reauth = auth?.state === "reauth";
  const chip = signedIn
    ? `<span class="chip ok">${esc(auth?.accountName || t("settings.connected"))}</span>`
    : reauth
      ? `<span class="chip warn">${esc(auth?.accountName || t("settings.connected"))}</span>`
      : `<span class="chip">${t("accounts.notConnected")}</span>`;
  const accountAction = `<button class="btn ${signedIn ? "ghost" : "primary"} small" data-view="accounts">${icon("user", 13)} ${t("accounts.manageAccounts")}</button>`;
  const clientNote = status?.clientRunning
    ? `<div class="row-meta">${icon("info", 12)} ${t("steamDirect.closeSteamNote")}</div>`
    : "";
  const noteRow = (content: string, search: string) =>
    `<div class="row settings-row settings-row-note" data-search="${esc(search)}"><div class="row-main">${content}</div></div>`;
  const steamClientNote = t("steamDirect.steamClientNote");
  const extras: string[] = [];
  if (reauth) {
    const reauthNote = t("steamDirect.reauthNotice");
    extras.push(noteRow(`<div class="mg-note">${icon("alert-triangle", 12)} ${esc(reauthNote)}</div>`, reauthNote));
  }
  if (clientNote) extras.push(noteRow(clientNote, t("steamDirect.closeSteamNote")));
  extras.push(noteRow(`<div class="mg-info">${icon("info", 12)} ${steamClientNote}</div>`, steamClientNote));
  const rows = [
    row(
      t("settings.steamDirectTitle"),
      `${t("settings.steamDirectDesc")}`,
      toggle("toggle-steam-direct", S.steamDirectEnabled),
    ),
    ...(S.steamDirectEnabled
      ? [
          row(
            t("steamDirect.sessionTitle"),
            `${t("steamDirect.sessionDesc")}`,
            `${chip} ${accountAction}`,
          ),
          ...extras,
        ]
      : []),
  ].join("");
  return group(rows, t("steamDirect.settingsGroup"));
}

function renderSteamGroup(): string {
  const status = S.steamStatus;
  if (!status) return "";
  const rescan = `<button class="btn ghost small" data-act="steam-refresh">${t("settings.rescan")}</button>`;
  if (!status.installed) {
    return group(row(t("steam.notFound"), t("steam.desc"), rescan), "Steam");
  }
  const apiKey = detailsRow(
    "steam-api-key",    t("settings.steamApiTitle"),
    t("settings.steamApiDesc"),
    `<span class="chip ${S.steamApiKey ? "ok" : ""}">${S.steamApiKey ? t("settings.connected") : t("settings.keyMissing")}</span>`,
    `<input id="settings-steam-key-input" type="password" class="input settings-path-input" placeholder="${t("settings.steamApiPlaceholder")}" value="${esc(S.steamApiKey || "")}" spellcheck="false" autocomplete="off" />
     <button class="btn primary small" data-act="save-steam-key">${t("common.save")}</button>
     <button class="btn ghost small" data-act="open-external-url" data-url="https://steamcommunity.com/dev/apikey">${t("settings.getFreeKey")}</button>`,
    t("settings.steamApiHint"),
  );
  return group(apiKey, "Steam") + renderSteamDirectGroup();
}

/** Page-size picker shared by Settings and the library pagination bar. */
/** Startup library tab/view preference picker. */
function startupTabSelect(): string {
  const current = S.startupTab;
  const stdOpts = [
    { id: "all", label: t("library.all") },
    { id: "installed", label: t("library.installed") },
    { id: "fav", label: t("library.favorites") },
    { id: "recent", label: t("sidebar.recent") },
  ];

  let html = `<select class="settings-select" data-act="startup-tab" aria-label="${t("settings.startupTabTitle")}">`;
  html += `<optgroup label="${t("settings.startupTabGroupStandard")}">`;
  for (const opt of stdOpts) {
    html += `<option value="${opt.id}" ${current === opt.id ? "selected" : ""}>${esc(opt.label)}</option>`;
  }
  html += `</optgroup>`;

  const cols = S.epicCollections;
  if (cols.length > 0) {
    html += `<optgroup label="${t("col.allCollections")}">`;
    for (const c of cols) {
      const val = `col:${c.id}`;
      const count = Array.isArray(c.app_names) ? ` (${collectionMemberCount(c)})` : "";
      html += `<option value="${val}" ${current === val ? "selected" : ""}>${esc(c.name)}${count}</option>`;
    }
    html += `<option value="uncategorized" ${current === "uncategorized" ? "selected" : ""}>${t("settings.startupTabUncategorized")}</option>`;
    html += `</optgroup>`;
  } else if (current === "uncategorized" || current.startsWith("col:")) {
    // Retain selected collection if collections have not loaded yet
    html += `<optgroup label="${t("col.allCollections")}">`;
    html += `<option value="${esc(current)}" selected>${current === "uncategorized" ? t("settings.startupTabUncategorized") : t("col.defaultName")}</option>`;
    html += `</optgroup>`;
  }

  html += `</select>`;
  return html;
}

function uiScaleSelect(): string {
  const values = [80, 90, 100, 110, 125, 150];
  return `<select class="settings-select" data-act="set-ui-scale" aria-label="${t("settings.uiScaleTitle")}">
    ${values.map((n) => `<option value="${n}" ${n === S.uiScale ? "selected" : ""}>${n}%</option>`).join("")}
  </select>`;
}

function pageSizeSelect(): string {
  return `<select class="settings-select" data-act="lib-page-size" aria-label="${t("settings.libPageSizeTitle")}">
    ${LIB_PAGE_SIZES.map((n) => `<option value="${n}" ${n === S.libPageSize ? "selected" : ""}>${n}</option>`).join("")}
  </select>`;
}


export function loadStoreExtensionsState(): void {
  if (!isTauri) return;
  invoke<Record<string, { id: string; name: string; version: string; installed: boolean; enabled: boolean; sizeBytes: number }>>("get_store_extensions_state")
    .then(st => {
      S.storeExtensionsState = st;
      if (S.view === "settings") render();
    })
    .catch(() => {});
}

function renderStores(): string {
  const warmLimit = storeWarmLimit();
  const idleTimeout = storeIdleTimeout();
  const prewarm = storePrewarmEnabled();

  const warmLimitSelect = `<select class="settings-select" data-act="change-store-warm-limit" aria-label="${t("settings.storeWarmLimitTitle")}">
    <option value="1" ${warmLimit === 1 ? "selected" : ""}>1 · ${t("settings.storeWarmLimit1")}</option>
    <option value="2" ${warmLimit === 2 ? "selected" : ""}>2 · ${t("settings.storeWarmLimit2")}</option>
    <option value="3" ${warmLimit === 3 ? "selected" : ""}>3 · ${t("settings.storeWarmLimit3")}</option>
    <option value="5" ${warmLimit === 5 ? "selected" : ""}>5 · ${t("settings.storeWarmLimit5")}</option>
  </select>`;

  const idleTimeoutSelect = `<select class="settings-select" data-act="change-store-idle-timeout" aria-label="${t("settings.storeIdleTimeoutTitle")}">
    <option value="2" ${idleTimeout === 2 ? "selected" : ""}>2 ${t("settings.storeIdle2m")}</option>
    <option value="5" ${idleTimeout === 5 ? "selected" : ""}>5 ${t("settings.storeIdle5m")}</option>
    <option value="15" ${idleTimeout === 15 ? "selected" : ""}>15 ${t("settings.storeIdle15m")}</option>
    <option value="0" ${idleTimeout === 0 ? "selected" : ""}>${t("settings.storeIdleNever")}</option>
  </select>`;

  const purgeBtn = `<button class="btn ghost small" data-act="purge-store-views">${icon("trash", 13)} ${t("settings.storePurgeBtn")}</button>`;

  const epicAssistant = storeEpicAssistantEnabled();
  const steamCurrency = storeSteamCurrencyEnabled();
  const steamRate = getSteamTryRate();

  const epicDesc = `${t("settings.storeEpicAssistantDesc")}<div style="margin-top:4px;font-size:11.5px;color:var(--text-3);opacity:0.75;">${t("settings.storeAuthorEfxlve")}</div>`;

  const currencyDesc = `
    ${t("settings.storeSteamCurrencyDesc", { rate: String(steamRate) })}
    <div style="margin-top:5px;font-size:11.5px;color:var(--text-3);line-height:1.4;">${t("settings.storeSteamCurrencyRegionNote")}</div>
    <div style="margin-top:3px;font-size:11px;color:var(--text-3);opacity:0.75;">${t("settings.storeAuthorEfxlve")}</div>`;

  if (S.storeExtensionsState === null && isTauri) {
    loadStoreExtensionsState();
  }

  const sdbExt = S.storeExtensionsState?.steamdb;
  const sdbInstalled = sdbExt ? sdbExt.installed : false;
  const steamDb = sdbExt?.enabled ?? false;
  const sdbDownloading = S.storeExtensionDownloading === "steamdb";

  let sdbControl: string;
  if (!sdbInstalled) {
    sdbControl = `
      <div style="display:flex;align-items:center;gap:8px;">
        <span class="chip">${t("settings.storeExtensionNotInstalled")}</span>
        <button type="button" class="btn primary small" data-act="download-store-extension" data-id="steamdb" ${sdbDownloading ? "disabled" : ""}>
          ${sdbDownloading ? `<span class="spinner" style="width:12px;height:12px;"></span> <span>${t("settings.storeExtensionDownloading")}</span>` : `${icon("download", 12)} <span>${t("settings.storeExtensionDownload")}</span>`}
        </button>
      </div>`;
  } else {
    sdbControl = `
      <div style="display:flex;align-items:center;gap:8px;">
        <span class="chip ok">${t("settings.storeExtensionInstalled")} (v${sdbExt?.version || ""})</span>
        <button type="button" class="btn ghost small" data-act="download-store-extension" data-id="steamdb" title="${t("settings.storeExtensionCheckUpdate")}">${icon("refresh", 12)}</button>
        <button type="button" class="btn ghost small danger" data-act="uninstall-store-extension" data-id="steamdb" title="${t("settings.storeExtensionUninstall")}">${icon("trash", 12)}</button>
        ${toggle("toggle-store-steamdb", steamDb)}
      </div>`;
  }

  const steamDbDesc = `
    ${t("settings.storeSteamDbDesc")}
    <div style="margin-top:6px;font-size:11.5px;color:var(--text-3);display:flex;flex-wrap:wrap;align-items:center;gap:12px;">
      <span>${t("settings.storeSteamDbAuthor")}</span>
      <a href="https://github.com/SteamDatabase/BrowserExtension" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:none;display:inline-flex;align-items:center;gap:4px;opacity:0.85;">${icon("github", 12)} GitHub ${icon("external", 10)}</a>
      <a href="https://steamdb.info/extension/" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:none;display:inline-flex;align-items:center;gap:4px;opacity:0.85;">${icon("globe", 12)} steamdb.info ${icon("external", 10)}</a>
    </div>`;

  const asExt = S.storeExtensionsState?.augmentedSteam;
  const asInstalled = asExt ? asExt.installed : false;
  const augmentedSteam = asExt?.enabled ?? false;
  const asDownloading = S.storeExtensionDownloading === "augmented_steam";

  let asControl: string;
  if (!asInstalled) {
    asControl = `
      <div style="display:flex;align-items:center;gap:8px;">
        <span class="chip">${t("settings.storeExtensionNotInstalled")}</span>
        <button type="button" class="btn primary small" data-act="download-store-extension" data-id="augmented_steam" ${asDownloading ? "disabled" : ""}>
          ${asDownloading ? `<span class="spinner" style="width:12px;height:12px;"></span> <span>${t("settings.storeExtensionDownloading")}</span>` : `${icon("download", 12)} <span>${t("settings.storeExtensionDownload")}</span>`}
        </button>
      </div>`;
  } else {
    asControl = `
      <div style="display:flex;align-items:center;gap:8px;">
        <span class="chip ok">${t("settings.storeExtensionInstalled")} (v${asExt?.version || ""})</span>
        <button type="button" class="btn ghost small" data-act="download-store-extension" data-id="augmented_steam" title="${t("settings.storeExtensionCheckUpdate")}">${icon("refresh", 12)}</button>
        <button type="button" class="btn ghost small danger" data-act="uninstall-store-extension" data-id="augmented_steam" title="${t("settings.storeExtensionUninstall")}">${icon("trash", 12)}</button>
        ${toggle("toggle-store-augmented-steam", augmentedSteam)}
      </div>`;
  }

  const augmentedSteamDesc = `
    ${t("settings.storeAugmentedSteamDesc")}
    <div style="margin-top:6px;font-size:11.5px;color:var(--text-3);display:flex;flex-wrap:wrap;align-items:center;gap:12px;">
      <span>${t("settings.storeAugmentedSteamAuthor")}</span>
      <a href="https://github.com/IsThereAnyDeal/AugmentedSteam" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:none;display:inline-flex;align-items:center;gap:4px;opacity:0.85;">${icon("github", 12)} GitHub ${icon("external", 10)}</a>
      <a href="https://augmentedsteam.com/" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:none;display:inline-flex;align-items:center;gap:4px;opacity:0.85;">${icon("globe", 12)} augmentedsteam.com ${icon("external", 10)}</a>
    </div>`;

  const extRows =
    row(t("settings.storeEpicAssistantTitle"), epicDesc, toggle("toggle-store-epic-assistant", epicAssistant)) +
    row(t("settings.storeSteamCurrencyTitle"), currencyDesc, toggle("toggle-store-steam-currency", steamCurrency)) +
    row(t("settings.storeSteamDbTitle"), steamDbDesc, sdbControl) +
    row(t("settings.storeAugmentedSteamTitle"), augmentedSteamDesc, asControl);

  const perfRows =
    row(t("settings.storePrewarmTitle"), t("settings.storePrewarmDesc"), toggle("toggle-store-prewarm", prewarm)) +
    row(t("settings.storeWarmLimitTitle"), t("settings.storeWarmLimitDesc"), warmLimitSelect) +
    row(t("settings.storeIdleTimeoutTitle"), t("settings.storeIdleTimeoutDesc"), idleTimeoutSelect) +
    row(t("settings.storePurgeTitle"), t("settings.storePurgeDesc"), purgeBtn);

  const order = storeOrder();
  const userStores = customStores();
  const addDisabled = userStores.length >= MAX_CUSTOM_STORES;
  // A store added before the icon picker existed (or one whose favicon was not
  // published yet) gets its site mark here, once per session.
  for (const store of userStores) {
    if (!store.icon) void suggestStoreSiteIcon(store.id);
  }

  const tabsRows = order.map((id, idx) => {
    const hidden = S.hiddenStores.has(id);
    const lastVisible = !hidden && order.every((store) => store === id || S.hiddenStores.has(store));
    const isFirst = idx === 0;
    const isLast = idx === order.length - 1;
    const label = storeLabel(id);
    const userStore = userStores.find((store) => store.id === id);

    const controls = `
      <div class="store-order-controls">
        ${userStore ? `<button type="button" class="btn icon-only ghost tiny danger" data-act="remove-custom-store" data-store="${id}" title="${t("settings.storeRemove")}" aria-label="${t("settings.storeRemove")}">${icon("trash", 13)}</button><span class="store-order-divider" aria-hidden="true"></span>` : ""}
        <button type="button" class="btn icon-only ghost tiny" data-act="store-order-up" data-store="${id}" ${isFirst ? "disabled" : ""} title="${t("settings.storeMoveUp")}" aria-label="${t("settings.storeMoveUp")}">
          ${icon("chevron-up", 13)}
        </button>
        <button type="button" class="btn icon-only ghost tiny" data-act="store-order-down" data-store="${id}" ${isLast ? "disabled" : ""} title="${t("settings.storeMoveDown")}" aria-label="${t("settings.storeMoveDown")}">
          ${icon("chevron-down", 13)}
        </button>
        <label class="switch">
          <input type="checkbox" data-act="toggle-store-visible" data-store="${id}" ${hidden ? "" : "checked"} ${lastVisible ? "disabled" : ""} />
          <span class="track"></span>
        </label>
      </div>`;

    // Changing the mark belongs on the mark itself; the title row stays clean.
    const mark = `<span class="settings-store-mark-slot" data-store-row-mark="${id}">${storeMark(id, 18, "settings-store-logo")}</span>`;
    const markEl = userStore
      ? `<button type="button" class="settings-store-mark-btn" data-act="store-change-icon" data-store="${id}" title="${t("settings.storeIconTitle")}" aria-label="${t("settings.storeIconTitle")}">${mark}</button>`
      : mark;
    const desc = userStore
      ? `<span class="custom-store-url" title="${esc(userStore.url)}">${esc(userStore.url)}</span>`
      : null;

    const statusBadge = hidden ? ` <span class="badge muted" style="margin-left:8px;font-size:11px;opacity:0.75;">${t("settings.storeHiddenBadge")}</span>` : "";

    return row(
      `<div class="settings-store-title${hidden ? " is-hidden" : ""}">
        ${markEl}
        <span class="settings-store-name">${esc(label)}</span>
        ${statusBadge}
      </div>`,
      desc,
      controls,
    );
  }).join("") +
  row(
    t("settings.storeThirdPartyTitle"),
    t("settings.storeThirdPartyNote", { customMax: MAX_CUSTOM_STORES }) +
      (addDisabled ? `<div class="custom-store-limit">${t("settings.storeCustomLimit", { max: MAX_CUSTOM_STORES })}</div>` : ""),
    `<div class="custom-store-form">
      <input id="custom-store-name" class="input settings-path-input" maxlength="48" placeholder="${esc(t("settings.storeAddName"))}" aria-label="${esc(t("settings.storeAddName"))}" autocomplete="off" spellcheck="false" />
      <input id="custom-store-url" class="input settings-path-input" maxlength="2048" placeholder="${esc(t("settings.storeAddUrl"))}" aria-label="${esc(t("settings.storeAddUrl"))}" autocomplete="off" spellcheck="false" />
      <button type="button" class="btn primary small" data-act="add-custom-store" ${addDisabled ? "disabled" : ""}>${icon("plus", 13)} ${t("settings.storeAdd")}</button>
    </div>`,
    true,
  );

  const orderNote = `<div class="info-box store-tabs-note">
    ${icon("info", 14)}
    <span class="store-tabs-note-text">${t("settings.storeOrderNote")}</span>
    <button type="button" class="store-tabs-reset" data-act="store-order-reset">
      ${icon("refresh", 12)} ${t("settings.storeResetOrder")}
    </button>
  </div>`;

  return (
    group(extRows, t("settings.storeExtGroupTitle"), infoBox("settings.storeExtNote")) +
    group(perfRows, t("settings.storePerfGroupTitle"), infoBox("settings.storePerfNote")) +
    group(tabsRows, t("settings.secStoreTabs"), orderNote) +
    group(
      row(t("settings.storeCacheTitle"), t("settings.storeCacheDesc"), ""),
      t("settings.storeCacheGroupTitle"),
      infoBox("settings.storeCacheNote"),
    )
  );
}


const CASE_STORE_NAMES: Partial<Record<GameSource, string>> = {
  steam: "Steam",
  epic: "Epic Games",
  gog: "GOG",
  xbox: "Xbox",
  ea: "EA App",
  ubisoft: "Ubisoft Connect",
  battlenet: "Battle.net",
  riot: "Riot Games",
  rockstar: "Rockstar Games",
  amazon: "Amazon Games",
  itch: "itch.io",
};

function caseStoreName(store: GameSource): string {
  if (store === "custom") return t("customGames.storeLabel");
  return CASE_STORE_NAMES[store] || store.toUpperCase();
}

function renderCasesSection(): string {
  const styles: { id: CaseCoverStyle; titleKey: string; descKey: string; badgeKey: string }[] = [
    { id: "retail", titleKey: "settings.caseStyleRetail", descKey: "settings.caseStyleRetailDesc", badgeKey: "settings.caseBadgeRetail" },
    { id: "clear", titleKey: "settings.caseStyleClear", descKey: "settings.caseStyleClearDesc", badgeKey: "settings.caseBadgeClear" },
    { id: "steelbook", titleKey: "settings.caseStyleSteelbook", descKey: "settings.caseStyleSteelbookDesc", badgeKey: "settings.caseBadgeSteelbook" },
    { id: "jewel", titleKey: "settings.caseStyleJewel", descKey: "settings.caseStyleJewelDesc", badgeKey: "settings.caseBadgeJewel" },
    { id: "holo", titleKey: "settings.caseStyleHolo", descKey: "settings.caseStyleHoloDesc", badgeKey: "settings.caseBadgeHolo" },
    { id: "gold", titleKey: "settings.caseStyleGold", descKey: "settings.caseStyleGoldDesc", badgeKey: "settings.caseBadgeGold" },
    { id: "retro", titleKey: "settings.caseStyleRetro", descKey: "settings.caseStyleRetroDesc", badgeKey: "settings.caseBadgeRetro" },
    { id: "neon", titleKey: "settings.caseStyleNeon", descKey: "settings.caseStyleNeonDesc", badgeKey: "settings.caseBadgeNeon" },
    { id: "acrylic", titleKey: "settings.caseStyleAcrylic", descKey: "settings.caseStyleAcrylicDesc", badgeKey: "settings.caseBadgeAcrylic" },
    { id: "aero", titleKey: "settings.caseStyleAero", descKey: "settings.caseStyleAeroDesc", badgeKey: "settings.caseBadgeAero" },
    { id: "slipcase", titleKey: "settings.caseStyleSlipcase", descKey: "settings.caseStyleSlipcaseDesc", badgeKey: "settings.caseBadgeSlipcase" },
    { id: "titanium", titleKey: "settings.caseStyleTitanium", descKey: "settings.caseStyleTitaniumDesc", badgeKey: "settings.caseBadgeTitanium" },
    { id: "carbon", titleKey: "settings.caseStyleCarbon", descKey: "settings.caseStyleCarbonDesc", badgeKey: "settings.caseBadgeCarbon" },
    { id: "leather", titleKey: "settings.caseStyleLeather", descKey: "settings.caseStyleLeatherDesc", badgeKey: "settings.caseBadgeLeather" },
    { id: "vhs", titleKey: "settings.caseStyleVhs", descKey: "settings.caseStyleVhsDesc", badgeKey: "settings.caseBadgeVhs" },
    { id: "eco", titleKey: "settings.caseStyleEco", descKey: "settings.caseStyleEcoDesc", badgeKey: "settings.caseBadgeEco" },
    { id: "digipak", titleKey: "settings.caseStyleDigipak", descKey: "settings.caseStyleDigipakDesc", badgeKey: "settings.caseBadgeDigipak" },
    { id: "laserdisc", titleKey: "settings.caseStyleLaserdisc", descKey: "settings.caseStyleLaserdiscDesc", badgeKey: "settings.caseBadgeLaserdisc" },
    { id: "arcade", titleKey: "settings.caseStyleArcade", descKey: "settings.caseStyleArcadeDesc", badgeKey: "settings.caseBadgeArcade" },
    { id: "bubble", titleKey: "settings.caseStyleBubble", descKey: "settings.caseStyleBubbleDesc", badgeKey: "settings.caseBadgeBubble" },
    { id: "cartridge", titleKey: "settings.caseStyleCartridge", descKey: "settings.caseStyleCartridgeDesc", badgeKey: "settings.caseBadgeCartridge" },
    { id: "graded", titleKey: "settings.caseStyleGraded", descKey: "settings.caseStyleGradedDesc", badgeKey: "settings.caseBadgeGraded" },
    { id: "floppy", titleKey: "settings.caseStyleFloppy", descKey: "settings.caseStyleFloppyDesc", badgeKey: "settings.caseBadgeFloppy" },
    { id: "tinbox", titleKey: "settings.caseStyleTinbox", descKey: "settings.caseStyleTinboxDesc", badgeKey: "settings.caseBadgeTinbox" },
    { id: "foilpack", titleKey: "settings.caseStyleFoilpack", descKey: "settings.caseStyleFoilpackDesc", badgeKey: "settings.caseBadgeFoilpack" },
    { id: "cyberdeck", titleKey: "settings.caseStyleCyberdeck", descKey: "settings.caseStyleCyberdeckDesc", badgeKey: "settings.caseBadgeCyberdeck" },
    { id: "walnut", titleKey: "settings.caseStyleWalnut", descKey: "settings.caseStyleWalnutDesc", badgeKey: "settings.caseBadgeWalnut" },
    { id: "phosphor", titleKey: "settings.caseStylePhosphor", descKey: "settings.caseStylePhosphorDesc", badgeKey: "settings.caseBadgePhosphor" },
  ];

  const styleCards = styles.map((st) => {
    const isAct = S.caseCoverStyle === st.id;
    return `
      <div class="case-style-card ${isAct ? "active" : ""}" data-act="set-case-cover-style" data-style="${st.id}" role="button" tabindex="0">
        <div class="case-style-card-header">
          <span class="case-style-badge">${t(st.badgeKey)}</span>
          <span class="case-style-radio ${isAct ? "checked" : ""}"></span>
        </div>
        <div class="case-style-title">${t(st.titleKey)}</div>
        <div class="case-style-desc">${t(st.descKey)}</div>
      </div>
    `;
  }).join("");

  const activeStyle = styles.find((style) => style.id === S.caseCoverStyle) ?? styles[0];
  const previewHead = S.caseShowHeader && (S.caseShowLogo || S.caseShowName || S.caseShowOs)
    ? `<div class="pcard-case-head" aria-hidden="true">
        <span class="pcard-case-slot is-left"></span>
        <span class="pcard-case-brand">${S.caseShowLogo ? storeLogo("epic", 13, "pcard-case-logo") : ""}${S.caseShowName ? `<span class="pcard-case-name">Epic Games</span>` : ""}</span>
        <span class="pcard-case-slot is-right">${S.caseShowOs ? `<span class="pcard-case-os" data-os="windows">${icon("monitor", 8)}<span>Windows</span></span>` : ""}</span>
      </div>`
    : "";
  const preview = `
    <div class="case-preview-stage">
      <div class="pcard is-case case-preview-card${previewHead ? "" : " case-no-head"}" data-case-style="${S.caseCoverStyle}" data-case-gloss="${S.caseGloss}" data-case-color="${S.caseColorMode}" data-source="epic" aria-hidden="true">
        <div class="pcard-art">
          ${previewHead}
          <div class="case-preview-cover"><img src="${launcherIcon}" alt="" /></div>
          <span class="pcard-case-fx"></span>
        </div>
      </div>
      <div class="case-preview-caption">
        <span class="case-preview-kicker">${t("settings.casePreviewLabel")}</span>
        <strong>${t(activeStyle.titleKey)}</strong>
        <span>${t(activeStyle.descKey)}</span>
      </div>
    </div>
  `;

  const mainGroup = group(
    row(t("settings.caseCoversTitle"), t("settings.caseCoversDesc"), toggle("toggle-case-covers", S.showCaseCovers)),
    t("settings.secCases"),
  );

  const disabledBanner = !S.showCaseCovers ? `
    <div class="case-disabled-banner">
      ${icon("info", 16)}
      <span>${t("settings.caseDisabledNote")}</span>
    </div>
  ` : "";

  const galleryGroup = group(
    preview + `<div class="case-styles-gallery">${styleCards}</div>`,
    t("settings.caseStyleTitle"),
  );

  const headerGroup = group(
    row(
      t("settings.caseColorMode"),
      t("settings.caseColorModeDesc"),
      `<div class="seg" role="radiogroup">
        <button type="button" class="${S.caseColorMode === "store" ? "active" : ""}" data-act="set-case-color-mode" data-mode="store">${t("settings.caseColorStore")}</button>
        <button type="button" class="${S.caseColorMode === "monochrome" ? "active" : ""}" data-act="set-case-color-mode" data-mode="monochrome">${t("settings.caseColorMonochrome")}</button>
        <button type="button" class="${S.caseColorMode === "accent" ? "active" : ""}" data-act="set-case-color-mode" data-mode="accent">${t("settings.caseColorAccent")}</button>
      </div>`
    ) +
    row(t("settings.caseShowHeader"), t("settings.caseShowHeaderDesc"), toggle("toggle-case-show-header", S.caseShowHeader)) +
    row(t("settings.caseShowLogo"), t("settings.caseShowLogoDesc"), toggle("toggle-case-show-logo", S.caseShowLogo)) +
    row(t("settings.caseShowName"), t("settings.caseShowNameDesc"), toggle("toggle-case-show-name", S.caseShowName)) +
    row(t("settings.caseShowOs"), t("settings.caseShowOsDesc"), toggle("toggle-case-show-os", S.caseShowOs)),
    t("settings.caseHeaderGroup"),
  );

  const effectsGroup = group(
    row(t("settings.caseGlare"), t("settings.caseGlareDesc"), toggle("toggle-case-glare", S.caseGlare)) +
    row(t("settings.caseTilt"), t("settings.caseTiltDesc"), toggle("toggle-case-tilt", S.caseTilt)) +
    row(t("settings.caseShelfShadow"), t("settings.caseShelfShadowDesc"), toggle("toggle-case-shelf-shadow", S.caseShelfShadow)) +
    row(
      t("settings.caseGloss"),
      t("settings.caseGlossDesc"),
      `<div class="seg" role="radiogroup">
        <button type="button" class="${S.caseGloss === "high" ? "active" : ""}" data-act="set-case-gloss" data-gloss="high">${t("settings.caseGlossHigh")}</button>
        <button type="button" class="${S.caseGloss === "satin" ? "active" : ""}" data-act="set-case-gloss" data-gloss="satin">${t("settings.caseGlossSatin")}</button>
        <button type="button" class="${S.caseGloss === "matte" ? "active" : ""}" data-act="set-case-gloss" data-gloss="matte">${t("settings.caseGlossMatte")}</button>
      </div>`
    ),
    t("settings.caseEffectsGroup"),
  );

  const storeRows = (["steam", "epic", "gog", "xbox", "ea", "ubisoft", "battlenet", "riot", "rockstar", "amazon"] as GameSource[]).map((store) => {
    const defaultColor = DEFAULT_STORE_COLORS[store];
    const currentColor = S.caseStoreColors?.[store] || defaultColor;
    const isCustom = Boolean(S.caseStoreColors?.[store]);
    const storeLabel = caseStoreName(store);
    const logo = storeLogo(store, 18, "settings-store-logo case-store-row-logo");
    return `
      <div class="case-store-color-row">
        <div class="case-store-info">
          ${logo}
          <span class="case-store-name">${esc(storeLabel)}</span>
        </div>
        <div class="case-store-ctrls">
          <label class="case-color-picker-wrap">
            <input type="color" class="case-color-input" data-act="set-case-store-color" data-store="${store}" value="${currentColor}" />
            <span class="case-color-swatch" style="background-color: ${currentColor};"></span>
          </label>
          <span class="case-color-hex">${currentColor.toUpperCase()}</span>
          <button type="button" class="btn ghost small case-store-reset-btn" data-act="reset-case-store-color" data-store="${store}" title="${t("settings.caseStoreReset")}" ${isCustom ? "" : "disabled"}>
            ${icon("refresh", 12)}
          </button>
        </div>
      </div>
    `;
  }).join("");

  const hasAnyCustom = Object.keys(S.caseStoreColors || {}).length > 0;
  const storeColorsGroup = group(
    `<div class="case-store-colors-desc">${t("settings.caseStoreColorsDesc")}</div>
     <div class="case-store-color-list">${storeRows}</div>
     <div class="case-store-color-actions">
       <button type="button" class="btn ghost small" data-act="reset-all-case-store-colors" ${hasAnyCustom ? "" : "disabled"}>
         ${icon("refresh", 13)} <span>${t("settings.caseStoreResetAll")}</span>
       </button>
     </div>`,
    t("settings.caseStoreColorsTitle"),
  );

  const subOptionsClass = S.showCaseCovers ? "" : " case-settings-disabled";

  return infoBox("settings.casesScopeInfo") +
    mainGroup +
    disabledBanner +
    `<div class="case-settings-body${subOptionsClass}">` +
    galleryGroup +
    headerGroup +
    effectsGroup +
    storeColorsGroup +
    `</div>`;
}

function renderAppIconPicker(): string {
  const isCustomActive = S.appIcon === "custom";
  const customImg = S.customAppIcon ? `<img src="${esc(S.customAppIcon)}" class="app-icon-thumb" alt="" />` : icon("image", 13);
  return `<div class="seg theme-seg" style="display:inline-flex;align-items:center;gap:4px;">
    <button type="button" class="${S.appIcon === "classic" ? "active" : ""}" data-act="set-app-icon" data-icon="classic">
      <img src="${classicIcon}" class="app-icon-thumb" alt="" />
      <span>${esc(t("settings.appIconClassic"))}</span>
    </button>
    <button type="button" class="${isCustomActive ? "active" : ""}" data-act="set-app-icon" data-icon="custom">
      ${customImg}
      <span>${esc(t("settings.appIconCustom"))}</span>
    </button>
    <button type="button" class="btn ghost small" data-act="upload-app-icon" style="height:26px;padding:0 8px;display:inline-flex;align-items:center;gap:4px;font-size:11.5px;margin-left:4px;">
      ${icon("upload", 12)}
      <span>${esc(t("settings.appIconUploadBtn"))}</span>
    </button>
    <input type="file" id="app-icon-file-input" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/x-icon" style="display:none;" />
  </div>`;
}

/** Hotkey recorder: click, press a combination, it is saved. */
function renderOverlayHotkeyPicker(): string {
  const label = hotkeyRecording ? t("settings.overlayHotkeyRecording") : hotkeyLabel(overlayHotkey());
  return `<div class="settings-inline-control">
    <button type="button" class="btn ${hotkeyRecording ? "primary" : "ghost"} small" data-act="record-overlay-hotkey">${esc(label)}</button>
    <button type="button" class="btn ghost small" data-act="reset-overlay-hotkey">${t("settings.overlayHotkeyReset")}</button>
  </div>`;
}

/** Named keys and punctuation the backend understands, keyed by `event.code`. */
const HOTKEY_KEY_BY_CODE: Record<string, string> = {
  Tab: "tab",
  Space: "space",
  Enter: "enter",
  Backspace: "backspace",
  Insert: "insert",
  Delete: "delete",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  ArrowLeft: "left",
  ArrowUp: "up",
  ArrowRight: "right",
  ArrowDown: "down",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Backquote: "`",
};

/** The same keys keyed by the character in `event.key`, shifted forms included. */
const HOTKEY_KEY_BY_CHAR: Record<string, string> = {
  " ": "space",
  Tab: "tab",
  Enter: "enter",
  Backspace: "backspace",
  Insert: "insert",
  Delete: "delete",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  ArrowLeft: "left",
  ArrowUp: "up",
  ArrowRight: "right",
  ArrowDown: "down",
  "-": "-", _: "-", "=": "=", "+": "=",
  "[": "[", "{": "[", "]": "]", "}": "]",
  ";": ";", ":": ";", "'": "'", "\"": "'",
  ",": ",", "<": ",", ".": ".", ">": ".",
  "/": "/", "?": "/", "\\": "\\", "|": "\\",
  "`": "`", "~": "`",
  "!": "1", "@": "2", "#": "3", "$": "4", "%": "5",
  "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
};

/** The key the user pressed, as the backend vocabulary names it. */
function hotkeyKeyFromEvent(event: KeyboardEvent): string | null {
  const code = event.code;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code.toLowerCase();
  const byCode = HOTKEY_KEY_BY_CODE[code];
  if (byCode) return byCode;
  // A physical key the backend has no name for (numpad, IntlBackslash): ignore
  // it instead of recording a key that could never fire.
  if (code && code !== "Unidentified") return null;
  // WebView2 leaves `code` empty for some layouts and synthetic inputs, which
  // used to swallow every key and leave the button on "Press the keys…".
  const raw = event.key;
  if (/^[a-zA-Z0-9]$/.test(raw)) return raw.toLowerCase();
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(raw)) return raw.toLowerCase();
  return HOTKEY_KEY_BY_CHAR[raw] ?? null;
}

function hotkeyModifiers(event: KeyboardEvent): string[] {
  const modifiers: string[] = [];
  if (event.ctrlKey) modifiers.push("ctrl");
  if (event.altKey) modifiers.push("alt");
  if (event.shiftKey) modifiers.push("shift");
  return modifiers;
}

let hotkeyRecording = false;

/** The button text is the whole state: no page repaint is needed per key. */
function paintOverlayHotkeyButton(): void {
  const btn = document.querySelector<HTMLElement>('[data-act="record-overlay-hotkey"]');
  if (!btn) return;
  btn.textContent = hotkeyRecording
    ? t("settings.overlayHotkeyRecording")
    : hotkeyLabel(overlayHotkey());
  btn.classList.toggle("primary", hotkeyRecording);
  btn.classList.toggle("ghost", !hotkeyRecording);
}

function onHotkeyCaptureOutside(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  // Clicks on the picker's own buttons are the picker's business.
  if (target?.closest(".settings-inline-control")?.querySelector('[data-act="record-overlay-hotkey"]')) return;
  stopHotkeyRecording();
}

function onHotkeyCaptureBlur(): void {
  stopHotkeyRecording();
}

function stopHotkeyRecording(): void {
  if (!hotkeyRecording) return;
  hotkeyRecording = false;
  window.removeEventListener("keydown", onHotkeyCapture, true);
  window.removeEventListener("blur", onHotkeyCaptureBlur);
  document.removeEventListener("click", onHotkeyCaptureOutside, true);
  // Let the global shortcut work again.
  void invoke("overlay_set_hotkey_capture", { capturing: false }).catch(() => {});
  paintOverlayHotkeyButton();
}

function onHotkeyCapture(event: KeyboardEvent): void {
  // Swallow the combination: it must not reach a menu, a modal or a shortcut.
  event.preventDefault();
  event.stopPropagation();
  if (event.key === "Escape") {
    stopHotkeyRecording();
    return;
  }
  const key = hotkeyKeyFromEvent(event);
  if (!key) return;
  const modifiers = hotkeyModifiers(event);
  if (!modifiers.length) {
    // A lone key is not a shortcut: say why instead of silently swallowing it.
    toast(t("settings.overlayHotkeyInvalid"), "err");
    return;
  }
  void applyOverlayHotkey([...modifiers, key].join("+"));
}

function startHotkeyRecording(): void {
  if (hotkeyRecording) return;
  hotkeyRecording = true;
  window.addEventListener("keydown", onHotkeyCapture, true);
  window.addEventListener("blur", onHotkeyCaptureBlur);
  document.addEventListener("click", onHotkeyCaptureOutside, true);
  // The old combination must not open the overlay while the reader types.
  void invoke("overlay_set_hotkey_capture", { capturing: true }).catch(() => {});
  paintOverlayHotkeyButton();
}

/** Saves the combination and hands it to the backend. */
async function applyOverlayHotkey(spec: string): Promise<void> {
  stopHotkeyRecording();
  if (!isValidHotkey(spec)) {
    toast(t("settings.overlayHotkeyInvalid"), "err");
    paintOverlayHotkeyButton();
    return;
  }
  const previous = overlayHotkey();
  try {
    localStorage.setItem(OVERLAY_HOTKEY_KEY, spec);
  } catch {
    /* private mode */
  }
  try {
    await invoke("overlay_set_hotkey", { spec });
  } catch (error) {
    try {
      localStorage.setItem(OVERLAY_HOTKEY_KEY, previous);
    } catch {
      /* private mode */
    }
    toast(String(error), "err");
    paintOverlayHotkeyButton();
    return;
  }
  toast(t("settings.overlayHotkeySaved", { key: hotkeyLabel(spec) }), "ok");
  paintOverlayHotkeyButton();
}

/** User stylesheet editor: applied live on save, never on every keystroke. */
function renderCustomCssRow(): string {
  const limit = `${S.customCss.length} / ${CUSTOM_CSS_LIMIT}`;
  return row(
    t("settings.customCssTitle"),
    t("settings.customCssDesc"),
    `<textarea id="custom-css-input" class="settings-css-area" spellcheck="false" placeholder="${esc(t("settings.customCssPlaceholder"))}">${esc(S.customCss)}</textarea>
     <div class="settings-css-actions">
       <button type="button" class="btn primary small" data-act="custom-css-save">${t("settings.customCssSave")}</button>
       <button type="button" class="btn ghost small" data-act="custom-css-clear">${t("settings.customCssClear")}</button>
       <span class="settings-css-count tabular-nums">${limit}</span>
     </div>`,
    true,
  );
}

/** Order controls for the five game-page sidebar cards. */
function drawerOrderRow(): string {
  const labels: Record<DrawerCardId, string> = {
    achievements: t("drawer.nextAchievements"),
    lengths: t("hltb.times"),
    scores: t("critic.scoresTitle"),
    moments: t("drawer.moments"),
    links: t("drawer.linksTitle"),
  };
  const glyphs: Record<DrawerCardId, IconName> = {
    achievements: "trophy",
    lengths: "clock",
    scores: "star",
    moments: "image",
    links: "external",
  };
  const order = drawerCardOrder();
  const rows = order
    .map(
      (id, index) => `<div class="drawer-order-row">
        <span class="drawer-order-icon" aria-hidden="true">${icon(glyphs[id], 14)}</span>
        <span class="drawer-order-label">${esc(labels[id])}</span>
        <span class="drawer-order-arrows">
          <button type="button" class="icon-btn" data-act="drawer-order-up" data-id="${id}" title="${esc(t("dl.moveUp"))}" ${index === 0 ? "disabled" : ""}>${icon("chevron-up", 13)}</button>
          <button type="button" class="icon-btn" data-act="drawer-order-down" data-id="${id}" title="${esc(t("dl.moveDown"))}" ${index === order.length - 1 ? "disabled" : ""}>${icon("chevron-down", 13)}</button>
        </span>
      </div>`,
    )
    .join("");
  return row(
    t("settings.drawerOrderTitle"),
    t("settings.drawerOrderDesc"),
    `<div class="drawer-order">${rows}<button type="button" class="btn ghost small drawer-order-reset" data-act="drawer-order-reset">${icon("refresh", 12)} ${t("settings.drawerOrderReset")}</button></div>`,
  );
}

let themesCatalogRequested = false;

function renderThemes(): string {
  const theme = themePanel.get();
  if (!theme) {
    themePanel.ensure();
    return panelLoadingState();
  }
  if (!isThemeCatalogLoaded()) {
    if (!themesCatalogRequested) {
      themesCatalogRequested = true;
      void ensureThemeCatalog().then(() => {
        themesCatalogRequested = false;
        if (S.view === "settings" && S.settingsSection === "themes") render();
      });
    }
    return panelLoadingState();
  }
  return theme.renderThemeSection() + group(renderCustomCssRow());
}

function renderAppearance(): string {
  const languages = LANGUAGES.map((l) => `
    <button class="lang-option-btn ${S.appLanguage === l.code ? "active" : ""}" data-act="set-app-language" data-lang="${esc(l.code)}">
      <span class="lang-flag">${esc(l.code.toUpperCase())}</span>
      <span class="lang-name">${esc(l.label)}</span>
    </button>`).join("");

  const interfaceRows =
    row(t("settings.gameSceneTitle"), t("settings.gameSceneDesc"), toggle("toggle-game-scene", S.gameScene)) +
    row(t("settings.storeLauncherTitle"), t("settings.storeLauncherDesc"), toggle("toggle-store-launcher", S.showStoreLauncher)) +
    row(t("settings.appIconTitle"), t("settings.appIconDesc"), renderAppIconPicker()) +
    row(t("settings.uiScaleTitle"), t("settings.uiScaleDesc"), uiScaleSelect()) +
    row(t("settings.reduceEffectsTitle"), t("settings.reduceEffectsDesc"), toggle("toggle-reduce-effects", S.reduceEffects));

  const coverRows =
    row(t("settings.coverStatsTitle"), t("settings.coverStatsDesc"), toggle("toggle-cover-stats", S.showCoverStats)) +
    row(t("settings.coverTitlesTitle"), t("settings.coverTitlesDesc"), toggle("toggle-cover-titles", S.showCoverTitles)) +
    row(t("settings.storeBadgeTitle"), t("settings.storeBadgeDesc"), toggle("toggle-store-badge", S.showStoreBadge)) +
    row(t("settings.storeIconsTitle"), t("settings.storeIconsDesc"), toggle("toggle-store-icons", S.showStoreIcons)) +
    row(
      t("settings.caseCoversTitle"),
      `${t("settings.caseCoversDesc")}${S.showCaseCovers ? `<div style="margin-top:6px;"><button type="button" class="btn ghost small" data-act="settings-section" data-section="cases" style="display:inline-flex;align-items:center;gap:6px;font-size:11.5px;padding:3px 10px;height:26px;">${icon("sliders", 12)} <span>${t("settings.caseCustomizeBtn")}</span> →</button></div>` : ""}`,
      toggle("toggle-case-covers", S.showCaseCovers),
    ) +
    row(t("settings.highlightInstalledTitle"), t("settings.highlightInstalledDesc"), toggle("toggle-highlight-installed", S.highlightInstalled));

  const layoutRows =
    row(t("lib.coverSize"), t("settings.coverSizeDesc"), coverSizeSelectHtml()) +
    row(t("lib.listDensity"), t("settings.listDensityDesc"), listDensitySelectHtml()) +
    row(t("settings.separateCopiesTitle"), t("settings.separateCopiesDesc"), toggle("toggle-separate-copies", S.separateCopies)) +
    row(t("settings.libPaginationTitle"), t("settings.libPaginationDesc"), toggle("toggle-lib-pagination", S.libPagination)) +
    (S.libPagination ? row(t("settings.libPageSizeTitle"), t("settings.libPageSizeDesc"), pageSizeSelect()) : "");

  const behaviorRows =
    row(t("settings.installedIconTitle"), t("settings.installedIconDesc"), toggle("toggle-installed-icon", S.showInstalledIcon)) +
    row(t("settings.sharedLibraryTitle"), t("settings.sharedLibraryDesc"), toggle("toggle-shared-library", S.showSharedLibrary)) +
    row(t("settings.startupTabTitle"), t("settings.startupTabDesc"), startupTabSelect()) +
    drawerOrderRow();

  const overlayRows =
    (S.fullscreenModeEnabled
      ? row(t("fullscreen.mode"), t("controller.fullscreenModeDesc"), `<button class="btn ghost small" data-act="toggle-fullscreen-mode">${icon("maximize-2", 14)} ${t("fullscreen.toggle")}</button>`)
      : "") +
    row(
      t("overlay.overlayLabel"),
      t("settings.overlayToggleDesc"),
      `<div class="settings-inline-control"><button type="button" class="btn ghost small" data-act="open-overlay">${icon("layers", 14)} ${t("overlay.overlayLabel")}</button>${toggle("toggle-overlay", overlayEnabled())}</div>`,
    ) +
    (overlayEnabled()
      ? IS_WINDOWS
        ? row(t("settings.overlayHotkeyTitle"), t("settings.overlayHotkeyDesc"), renderOverlayHotkeyPicker())
        : infoBox("settings.overlayLauncherNote")
      : "") +
    (overlayBlockedGames().length > 0
      ? row(
          `${t("overlay.disabledListTitle")} (${overlayBlockedGames().length})`,
          t("overlay.disabledListDesc"),
          `<button class="btn ghost small" data-act="overlay-restore-disabled">${icon("refresh", 13)} ${t("overlay.restoreAll")}</button>`,
        )
      : "");

  const appIdleMins = savedAppIdleDiscardMins();
  const gameAuto = loadGameAutomation();
  const appIdleOptions = APP_IDLE_DISCARD_OPTIONS.includes(
    appIdleMins as (typeof APP_IDLE_DISCARD_OPTIONS)[number],
  )
    ? [...APP_IDLE_DISCARD_OPTIONS]
    : [...APP_IDLE_DISCARD_OPTIONS, appIdleMins].sort((a, b) => a - b);
  const appIdleSelect = `<select class="settings-select" data-act="change-app-idle-discard" aria-label="${esc(t("settings.appIdleDiscardTitle"))}">
    ${appIdleOptions.map((mins) =>
      `<option value="${mins}" ${appIdleMins === mins ? "selected" : ""}>${esc(
        mins === 0 ? t("settings.storeIdleNever") : t("settings.appIdleMinutes", { count: mins }),
      )}</option>`,
    ).join("")}
  </select>`;

  return (
    group(interfaceRows, t("settings.appearanceInterface")) +
    group(coverRows, t("settings.appearanceLibraryCovers")) +
    group(layoutRows, t("settings.appearanceLibraryLayout")) +
    group(behaviorRows, t("settings.appearanceLibraryBehavior")) +
    group(overlayRows, t("settings.appearanceOverlay")) +
    group(
      row(t("settings.showSpotifyTitle"), t("settings.showSpotifyDesc"), toggle("toggle-spotify-page", spotifyPageVisible())) +
      row(t("settings.showAppleMusicTitle"), t("settings.showAppleMusicDesc"), toggle("toggle-applemusic-page", webAppPageVisible("applemusic"))) +
      row(t("settings.showYtMusicTitle"), t("settings.showYtMusicDesc"), toggle("toggle-ytmusic-page", youtubeMusicPageVisible())) +
      row(t("settings.showYoutubeTitle"), t("settings.showYoutubeDesc"), toggle("toggle-youtube-page", youtubePageVisible())) +
      row(t("settings.showTwitchTitle"), t("settings.showTwitchDesc"), toggle("toggle-twitch-page", webAppPageVisible("twitch"))) +
      row(t("settings.showKickTitle"), t("settings.showKickDesc"), toggle("toggle-kick-page", webAppPageVisible("kick"))) +
      row(t("apps.netflix"), t("apps.presetNetflix"), toggle("toggle-webapp-page", webAppPageVisible("netflix"), 'data-app="netflix"')) +
      row(t("apps.primeVideo"), t("apps.presetPrimeVideo"), toggle("toggle-webapp-page", webAppPageVisible("primevideo"), 'data-app="primevideo"')) +
      row(t("apps.disneyPlus"), t("apps.presetDisneyPlus"), toggle("toggle-webapp-page", webAppPageVisible("disneyplus"), 'data-app="disneyplus"')) +
      row(t("apps.hboMax"), t("apps.presetMax"), toggle("toggle-webapp-page", webAppPageVisible("hbomax"), 'data-app="hbomax"')) +
      row(t("apps.crunchyroll"), t("apps.presetCrunchyroll"), toggle("toggle-webapp-page", webAppPageVisible("crunchyroll"), 'data-app="crunchyroll"')) +
      row(t("apps.appleTv"), t("apps.presetAppleTv"), toggle("toggle-webapp-page", webAppPageVisible("appletv"), 'data-app="appletv"')) +
      row(t("apps.plex"), t("apps.presetPlex"), toggle("toggle-webapp-page", webAppPageVisible("plex"), 'data-app="plex"')) +
      row(t("apps.soundcloud"), t("apps.presetSoundCloud"), toggle("toggle-webapp-page", webAppPageVisible("soundcloud"), 'data-app="soundcloud"')) +
      row(t("apps.tidal"), t("apps.presetTidal"), toggle("toggle-webapp-page", webAppPageVisible("tidal"), 'data-app="tidal"')) +
      row(t("apps.deezer"), t("apps.presetDeezer"), toggle("toggle-webapp-page", webAppPageVisible("deezer"), 'data-app="deezer"')) +
      row(t("apps.whatsapp"), t("apps.presetWhatsApp"), toggle("toggle-webapp-page", webAppPageVisible("whatsapp"), 'data-app="whatsapp"')) +
      row(t("apps.telegram"), t("apps.presetTelegram"), toggle("toggle-webapp-page", webAppPageVisible("telegram"), 'data-app="telegram"')) +
      row(t("apps.x"), t("apps.presetX"), toggle("toggle-webapp-page", webAppPageVisible("x"), 'data-app="x"')) +
      row(t("apps.reddit"), t("apps.presetReddit"), toggle("toggle-webapp-page", webAppPageVisible("reddit"), 'data-app="reddit"')) +
      row(t("apps.geforceNow"), t("apps.presetGeForceNow"), toggle("toggle-webapp-page", webAppPageVisible("geforcenow"), 'data-app="geforcenow"')) +
      row(t("apps.xboxCloud"), t("apps.presetXboxCloud"), toggle("toggle-webapp-page", webAppPageVisible("xboxcloud"), 'data-app="xboxcloud"')) +
      row(t("apps.steamDb"), t("apps.presetSteamDb"), toggle("toggle-webapp-page", webAppPageVisible("steamdb"), 'data-app="steamdb"')) +
      row(t("apps.hltb"), t("apps.presetHltb"), toggle("toggle-webapp-page", webAppPageVisible("hltb"), 'data-app="hltb"')) +
      row(t("apps.pcGamingWiki"), t("apps.presetPcGamingWiki"), toggle("toggle-webapp-page", webAppPageVisible("pcgamingwiki"), 'data-app="pcgamingwiki"')) +
      row(t("apps.nexusMods"), t("apps.presetNexusMods"), toggle("toggle-webapp-page", webAppPageVisible("nexusmods"), 'data-app="nexusmods"')) +
      row(t("settings.showMiniPlayerTitle"), t("settings.showMiniPlayerDesc"), toggle("toggle-mini-player", miniPlayerVisible())) +
      row(t("settings.showDiscordTitle"), t("settings.showDiscordDesc"), toggle("toggle-discord-page", discordPageVisible())) +
      row(t("notes.sidebarTitle"), t("notes.sidebarDesc"), toggle("toggle-notes-sidebar", notesSidebarVisible())) +
      row(t("ss.sidebarTitle"), t("ss.sidebarDesc"), toggle("toggle-screenshots-sidebar", screenshotsSidebarVisible())) +
      row(t("settings.appIdleDiscardTitle"), t("settings.appIdleDiscardDesc"), appIdleSelect) +
      row(t("settings.gameUnloadIdleTitle"), t("settings.gameUnloadIdleDesc"), toggle("toggle-game-unload-idle", gameAuto.unloadIdleOnGame)) +
      row(t("settings.gamePauseVideoTitle"), t("settings.gamePauseVideoDesc"), toggle("toggle-game-pause-video", gameAuto.pauseVideoOnGame)) +
      row(t("settings.gameDuckMusicTitle"), t("settings.gameDuckMusicDesc", { percent: gameAuto.duckVolumePercent }), toggle("toggle-game-duck-music", gameAuto.duckMusicOnGame)),
      t("settings.secPages"),
      infoBox("settings.pagesNote"),
    ) +
    `<h3 class="section-title">${t("settings.language")}</h3><p class="page-sub settings-lang-desc">${t("settings.languageDesc")}</p><div class="lang-selection-group" data-search="${esc(LANGUAGES.map((l) => l.label).join(" "))}">${languages}</div>`
  );
}

function renderAchievementsSettings(): string {
  const panel = achievementsPanel.get();
  if (!panel) {
    achievementsPanel.ensure();
    return panelLoadingState();
  }
  const html = panel.renderAchievementsSettingsView();
  // The card no longer carries a CSS entry animation; the shared motion runs
  // after the section is attached but before the frame is painted, so the
  // settled card never flashes for one frame first. A replay scheduled in the
  // same task owns the card and this entry is skipped.
  panel.scheduleStagePreviewEntry();
  return html;
}

function renderNotes(): string {
  // The list is needed for the stats; one cached call, then a single repaint.
  if (!notesSettingsLoaded) {
    void loadNotes().then(() => {
      notesSettingsLoaded = true;
      if (S.settingsSection === "notes") render();
    });
  }
  const notes = cachedNotes();
  const games = new Set(
    notes.filter((note) => note.scope !== LAUNCHER_SCOPE).map((note) => note.scope),
  ).size;
  const font = notesFontSize();
  const fontSizes: ("s" | "m" | "l")[] = ["s", "m", "l"];
  const fontRow = row(
    t("notes.fontSize"),
    t("notes.fontSizeDesc"),
    `<div class="seg">${fontSizes
      .map(
        (size) =>
          `<button type="button" class="${font === size ? "active" : ""}" data-act="notes-font" data-size="${size}">${t(size === "s" ? "notes.fontSmall" : size === "m" ? "notes.fontMedium" : "notes.fontLarge")}</button>`,
      )
      .join("")}</div>`,
  );
  const statsRow = row(
    t("notes.statsTitle"),
    t("notes.statsDesc"),
    `<span class="settings-value">${t("notes.statsNotes", { count: String(notes.length) })} · ${t("notes.statsGames", { count: String(games) })}</span>`,
  );
  const openRow = row(
    t("notes.openPage"),
    t("notes.openPageDesc"),
    `<button type="button" class="btn ghost small" data-view="notes">${icon("external", 13)} ${t("notes.openPage")}</button>`,
  );
  const sidebarRow = row(
    t("notes.sidebarTitle"),
    t("notes.sidebarDesc"),
    toggle("toggle-notes-sidebar", notesSidebarVisible()),
  );
  const exportRow = row(
    t("notes.exportTitle"),
    t("notes.exportDesc"),
    `<button type="button" class="btn ghost small" data-act="notes-export" data-format="json">${icon("download", 13)} JSON</button>
     <button type="button" class="btn ghost small" data-act="notes-export" data-format="markdown">${icon("download", 13)} Markdown</button>`,
  );
  const importRow = row(
    t("notes.importTitle"),
    t("notes.importDesc"),
    `<textarea id="notes-import-json" class="notes-import-area" placeholder="${esc(t("notes.importPlaceholder"))}" spellcheck="false"></textarea>
     <button type="button" class="btn primary small" data-act="notes-import-text">${icon("upload", 13)} ${t("notes.importBtn")}</button>`,
    true,
  );
  const restoreRow = row(
    t("notes.restoreTitle"),
    t("notes.restoreDesc"),
    `<button type="button" class="btn ghost small" data-act="notes-restore-last">${icon("refresh", 13)} ${t("notes.restoreBtn")}</button>`,
  );
  return (
    group(openRow + sidebarRow + statsRow + fontRow, t("settings.secNotes"), infoBox("notes.settingsInfo")) +
    group(exportRow + importRow + restoreRow, t("notes.backupTitle"))
  );
}

function renderScreenshots(): string {
  const folder = row(
    t("settings.ssDirTitle"),
    `${t("settings.ssDirDesc")} <code>${esc(S.screenshotDir || "—")}</code>`,
    `<button type="button" class="btn ghost small" data-act="ss-open-dir">${t("ss.openFolder")}</button>
     <button type="button" class="btn ghost small" data-act="ss-pick-dir">${t("common.browse")}</button>
     <button type="button" class="btn ghost small" data-act="ss-reset-dir">${t("settings.ssDirReset")}</button>`,
    true,
  );

  // The gallery reads more than the chosen folder; say so, with the paths, so
  // nobody has to guess where a picture came from. The switch above the list
  // narrows it to the chosen folder for anyone who wants that.
  const scanAll = row(
    t("settings.ssScanAllTitle"),
    t("settings.ssScanAllDesc"),
    toggle("ss-toggle-scan-all", S.screenshotScanAll),
    true,
  );
  const scanSubfolders = row(
    t("settings.ssSubfoldersTitle"),
    t("settings.ssSubfoldersDesc"),
    toggle("ss-toggle-scan-subfolders", S.screenshotScanSubfolders),
    true,
  );
  const rootPaths = (S.screenshotScanRoots.length
    ? S.screenshotScanRoots
    : [S.screenshotDir]
  ).filter(Boolean);
  const rootsControl = `<div class="ss-roots">
    ${rootPaths
      .map(
        (path, index) => `<div class="ss-root-row">
          <code class="ss-root-path" title="${esc(path)}">${esc(path)}</code>
          ${
            index === 0
              ? `<span class="ss-root-lock" title="${esc(t("settings.ssDirTitle"))}">${icon("lock", 11)}</span>`
              : `<button type="button" class="icon-btn ss-root-remove" data-act="ss-root-remove" data-path="${esc(path)}" title="${esc(t("settings.themeSceneClear"))}" aria-label="${esc(t("settings.themeSceneClear"))}">${icon("x", 13)}</button>`
          }
        </div>`,
      )
      .join("")}
    <button type="button" class="btn ghost small ss-root-add" data-act="ss-root-add" title="${esc(t("settings.ssRootsTitle"))}">${icon("plus", 13)} ${t("common.browse")}</button>
  </div>`;
  const roots = row(
    t("settings.ssRootsTitle"),
    t("settings.ssRootsDesc"),
    rootsControl,
    true,
  );

  const hotkey = row(
    t("settings.hotkeyLabel"),
    `${t("settings.activeKey")}: <strong>${esc(S.screenshotHotkeyName)}</strong>`,
    `<select id="ss-hotkey-select" class="settings-select" data-act="change-ss-hotkey">
      ${S.PRESET_HOTKEYS.map((k) => `<option value="${k.code}" ${k.code === S.screenshotHotkey ? "selected" : ""}>${k.name}${k.code === 0x7b ? ` (${t("settings.defaultKey")})` : ""}</option>`).join("")}
      ${!S.PRESET_HOTKEYS.some((k) => k.code === S.screenshotHotkey) ? `<option value="${S.screenshotHotkey}" selected>${t("settings.customKey")}: ${esc(S.screenshotHotkeyName)} (${S.screenshotHotkey})</option>` : ""}
    </select>
    <button type="button" class="btn ghost small ${S.isRecordingScreenshotHotkey ? "active" : ""}" data-act="record-screenshot-hotkey">${S.isRecordingScreenshotHotkey ? t("settings.pressKey") : t("settings.assignKey")}</button>`,
  );

  const compression = row(
    t("settings.compressionLabel"),
    S.screenshotCompressionEnabled ? t("settings.compressionDesc") : t("settings.compressionOffDesc"),
    toggle("toggle-screenshot-compression", S.screenshotCompressionEnabled),
  );

  const formats: [string, string][] = [["avif", t("settings.avifBest")], ["webp", t("settings.webpBalanced")], ["jpg", t("settings.jpegUniversal")]];
  // The description follows the selected format instead of always praising AVIF.
  const formatInfo = S.screenshotCompressionFormat === "webp"
    ? t("settings.webpInfo")
    : S.screenshotCompressionFormat === "jpg"
      ? t("settings.jpgInfo")
      : t("settings.avifInfo");
  const options = S.screenshotCompressionEnabled
    ? row(t("settings.format"), formatInfo, `<div class="seg">${formats.map(([f, label]) => `<button type="button" class="${S.screenshotCompressionFormat === f ? "active" : ""}" data-act="set-ss-format" data-format="${f}">${label}</button>`).join("")}</div>`) +
      row(t("settings.quality"), null, `<input type="range" min="0.70" max="0.95" step="0.05" value="${S.screenshotCompressionQuality}" data-act="set-ss-quality" id="ss-quality-slider" class="settings-range" /><span id="ss-quality-val" class="settings-range-val">%${Math.round(S.screenshotCompressionQuality * 100)}</span>`)
    : "";

  /* Capture feedback: the shutter sound and the saved notice. */
  const sound = row(t("ss.soundTitle"), t("ss.soundDesc"), toggle("toggle-ss-sound", ssSoundOn()));
  const notify = row(t("ss.notifyTitle"), t("ss.notifyDesc"), toggle("toggle-ss-notify", ssNotifyOn()));

  /* Gallery defaults the drawer and the overlay read. */
  const sort = ssSort();
  const sortRow = row(
    t("ss.sortTitle"),
    t("ss.sortDesc"),
    `<div class="seg">${([["newest", "ss.sortNewest"], ["oldest", "ss.sortOldest"], ["name", "ss.sortName"], ["size", "ss.sortSize"]] as const)
      .map(([value, key]) => `<button type="button" class="${sort === value ? "active" : ""}" data-act="ss-sort" data-sort="${value}">${t(key)}</button>`)
      .join("")}</div>`,
  );
  const density = ssDensity();
  const densityRow = row(
    t("ss.densityTitle"),
    t("ss.densityDesc"),
    `<div class="seg">${([["s", "ss.densitySmall"], ["m", "ss.densityMedium"], ["l", "ss.densityLarge"]] as const)
      .map(([value, key]) => `<button type="button" class="${density === value ? "active" : ""}" data-act="ss-density" data-density="${value}">${t(key)}</button>`)
      .join("")}</div>`,
  );

  /* Games with capture turned off (the game page toggles them). */
  const disabled = S.epicSettingsCache?.screenshot_disabled_games ?? [];
  const disabledRows = disabled.length
    ? disabled
        .map((key) =>
          row(
            esc(summaryOf(key)?.title || key),
            null,
            `<button type="button" class="btn ghost small" data-act="ss-enable-game" data-key="${esc(key)}">${t("overlay.restore")}</button>`,
          ),
        )
        .join("")
    : row(t("ss.disabledEmpty"), null, "");

  /* Favorites and the auto-cleanup policy. */
  const favorites = ssFavorites();
  const favoritesRow = row(
    t("ss.favoritesTitle"),
    t("ss.favoritesDesc", { count: String(favorites.size) }),
    favorites.size
      ? `<button type="button" class="btn ghost small" data-act="ss-clear-favorites">${t("ss.favoritesClear")}</button>`
      : "",
  );
  const policy = ssCleanupPolicy();
  const policyRow = row(
    t("ss.cleanupTitle"),
    t("ss.cleanupDesc"),
    `<div class="seg">${([["off", "ss.cleanupOff"], ["size", "ss.cleanupSize"], ["age", "ss.cleanupAge"]] as const)
      .map(([value, key]) => `<button type="button" class="${policy.mode === value ? "active" : ""}" data-act="ss-cleanup-mode" data-mode="${value}">${t(key)}</button>`)
      .join("")}</div>`,
  );
  const sizeRow = policy.mode === "size"
    ? row(
        t("ss.cleanupSizeTitle"),
        t("ss.cleanupSizeDesc"),
        `<input type="number" min="1" max="2000" id="ss-cleanup-size" class="input settings-time-input" value="${policy.sizeGb}" /><span class="settings-value">GB</span>`,
      )
    : "";
  const ageRow = policy.mode === "age"
    ? row(
        t("ss.cleanupAgeTitle"),
        t("ss.cleanupAgeDesc"),
        `<input type="number" min="1" max="3650" id="ss-cleanup-days" class="input settings-time-input" value="${policy.days}" /><span class="settings-value">${esc(t("ss.daysUnit"))}</span>`,
      )
    : "";
  const cleanupActions = policy.mode !== "off"
    ? `<div class="task-foot"><button type="button" class="btn ghost small" data-act="ss-cleanup-preview">${icon("search", 13)} ${t("ss.cleanupPreview")}</button></div>
       <div id="ss-cleanup-report"></div>`
    : "";

  const sidebar = row(
    t("ss.sidebarTitle"),
    t("ss.sidebarDesc"),
    toggle("toggle-screenshots-sidebar", screenshotsSidebarVisible()),
  );

  /* Sharing: one-click Discord needs the user's own webhooks; the rest copy the
     image and open the compose page. */
  const webhooks = ssWebhooks();
  const maskWebhook = (url: string): string => {
    const tail = url.split("/").pop() ?? "";
    return `${url.replace(/\/[^/]*$/, "/")}${tail.slice(0, 6)}…`;
  };
  const webhookList = webhooks.length
    ? webhooks
        .map((hook) =>
          row(
            `${icon("discord", 14)} ${esc(hook.name)}`,
            `<code>${esc(maskWebhook(hook.url))}</code>`,
            `<button type="button" class="btn ghost danger small" data-act="ss-webhook-remove" data-id="${esc(hook.id)}">${icon("trash", 12)} ${t("common.delete")}</button>`,
          ),
        )
        .join("")
    : row(t("ss.webhookEmpty"), t("ss.webhookEmptyDesc"), "");
  const webhookRow = row(
    t("ss.webhookAddTitle"),
    `${t("ss.webhookDesc")}
     <div class="ss-webhook-howto">
       <div class="ss-webhook-howto-head">
         <span class="ss-webhook-howto-title">${t("ss.webhookHowTo")}</span>
         <button type="button" class="btn ghost small" data-act="open-external-url" data-url="https://support.discord.com/hc/articles/228383668">${icon("external", 12)} ${t("ss.webhookDocs")}</button>
       </div>
       <ol>
         <li>${t("ss.webhookStep1")}</li>
         <li>${t("ss.webhookStep2")}</li>
         <li>${t("ss.webhookStep3")}</li>
       </ol>
       <div class="ss-webhook-safe">${icon("shield", 12)} ${t("ss.webhookSafe")}</div>
     </div>`,
    `<input id="ss-webhook-name" class="input settings-path-input" placeholder="${esc(t("ss.webhookNamePlaceholder"))}" value="" spellcheck="false" autocomplete="off" />
     <input id="ss-webhook-input" class="input settings-path-input" placeholder="https://discord.com/api/webhooks/…" value="" spellcheck="false" autocomplete="off" />
     <button type="button" class="btn primary small" data-act="add-ss-webhook">${icon("plus", 13)} ${t("ss.webhookAdd")}</button>`,
    true,
  );

  /* Video: the MJPEG recorder runs in Rust and is driven by a hotkey. */
  const clipEnabled = localStorage.getItem(CLIP_ENABLED_KEY) === "true";
  const clipHotkey = Number(localStorage.getItem(CLIP_HOTKEY_KEY) ?? "0x78");
  const clipHotkeyCode = Number.isFinite(clipHotkey) && clipHotkey > 0 ? clipHotkey : 0x78;
  const clipHotkeyName = localStorage.getItem(CLIP_HOTKEY_NAME_KEY) || "F9";
  // Read through the helpers, not localStorage: they clamp a rate that was
  // stored before its button was disabled.
  const clipFps = clipFpsSetting();
  const clipHeight = clipHeightSetting();
  const clipMaxMin = Number(localStorage.getItem(CLIP_MAX_MIN_KEY) ?? "5");
  const clipToggle = row(
    t("ss.clipTitle"),
    t("ss.clipDesc"),
    toggle("toggle-clip-recording", clipEnabled),
  );
  const clipHotkeyRow = row(
    t("ss.clipHotkey"),
    `${t("settings.activeKey")}: <strong>${esc(clipHotkeyName)}</strong>`,
    `<select id="clip-hotkey-select" class="settings-select" data-act="change-clip-hotkey">
      ${S.PRESET_HOTKEYS.map((k) => `<option value="${k.code}" ${k.code === clipHotkeyCode ? "selected" : ""}>${k.name}${k.code === 0x78 ? ` (${t("settings.defaultKey")})` : ""}</option>`).join("")}
    </select>`,
  );
  const clipOptions = clipEnabled
    ? row(
        t("ss.clipFps"),
        t("ss.clipFpsDesc"),
        `<div class="seg">${[15, 30, 60, 120]
          .map((fps) => {
            const supported = CLIP_FPS_SUPPORTED.includes(fps);
            const state = supported ? "" : ' disabled aria-disabled="true"';
            return `<button type="button" class="${clipFps === fps ? "active" : ""}" data-act="set-clip-fps" data-fps="${fps}"${state}>${fps}</button>`;
          })
          .join("")}</div><span class="settings-hint">${esc(t("ss.clipFpsNote"))}</span>`,
      ) +
      row(
        t("ss.clipRes"),
        t("ss.clipResDesc"),
        `<div class="seg">${[
          [0, t("ss.clipResNative")],
          [720, "720p"],
          [1080, "1080p"],
          [1440, "1440p"],
        ]
          .map(([height, label]) => `<button type="button" class="${clipHeight === height ? "active" : ""}" data-act="set-clip-height" data-height="${height}">${esc(String(label))}</button>`)
          .join("")}</div>`,
      ) +
      row(
        t("ss.clipMax"),
        t("ss.clipMaxDesc"),
        `<input type="number" min="1" max="60" id="clip-max-min" class="input settings-time-input" value="${clipMaxMin}" /><span class="settings-value">${esc(t("ss.minutesUnit"))}</span>`,
      ) +
      row(
        t("ss.clipFolder"),
        t("ss.clipFolderDesc"),
        `<button type="button" class="btn ghost small" data-act="clip-open-folder">${icon("folder", 13)} ${t("ss.openFolder")}</button>`,
      )
    : "";

  /* Profile screenshot: clipboard, custom save folder, and auto-open options. */
  const customProfileDir = ssProfileCustomDir();
  const effectiveProfileDir = customProfileDir || (S.screenshotDir ? `${S.screenshotDir}\\Profile` : "Pictures\\Efxlve Screenshots\\Profile");
  const profileDirLabel = customProfileDir
    ? `<code>${esc(customProfileDir)}</code>`
    : `<code>${esc(effectiveProfileDir)}</code> <span class="settings-hint">(${t("settings.defaultKey")})</span>`;

  const profileFolderRow = row(
    t("settings.ssProfileDirTitle"),
    `${t("settings.ssProfileDirDesc")} ${profileDirLabel}`,
    `<button type="button" class="btn ghost small" data-act="ss-profile-open-dir">${t("ss.openFolder")}</button>
     <button type="button" class="btn ghost small" data-act="ss-profile-pick-dir">${t("common.browse")}</button>
     ${customProfileDir ? `<button type="button" class="btn ghost small" data-act="ss-profile-reset-dir">${t("settings.ssDirReset")}</button>` : ""}`,
    true,
  );

  const profileClipboardRow = row(
    t("settings.ssProfileClipboardTitle"),
    t("settings.ssProfileClipboardDesc"),
    toggle("toggle-ss-profile-clipboard", ssProfileClipboardOn()),
  );

  const profileSaveFileRow = row(
    t("settings.ssProfileSaveFileTitle"),
    t("settings.ssProfileSaveFileDesc"),
    toggle("toggle-ss-profile-save-file", ssProfileSaveFileOn()),
  );

  const profileOpenFolderRow = row(
    t("settings.ssProfileOpenFolderTitle"),
    t("settings.ssProfileOpenFolderDesc"),
    toggle("toggle-ss-profile-open-folder", ssProfileOpenFolderOn()),
  );

  const profileSection = group(
    profileFolderRow + profileClipboardRow + profileSaveFileRow + profileOpenFolderRow,
    t("settings.ssProfileSectionTitle"),
    infoBox("settings.ssProfileInfoBox"),
  );

  return (
    (!HAS_NATIVE_CAPTURE ? infoBox("settings.ssPlatformNote") : "") +
    group(
      folder +
        scanAll +
        scanSubfolders +
        roots +
        (HAS_NATIVE_CAPTURE ? hotkey + sound + notify : "") +
        sidebar,
      t("settings.screenshotsTitle"),
    ) +
    (HAS_NATIVE_CAPTURE ? profileSection : "") +
    (HAS_NATIVE_CAPTURE ? group(compression + options, t("ss.compressionSection")) : "") +
    group(sortRow + densityRow, t("ss.gallerySection")) +
    (HAS_NATIVE_CAPTURE ? group(disabledRows, t("ss.disabledTitle"), infoBox("ss.disabledHint")) : "") +
    group(favoritesRow + policyRow + sizeRow + ageRow + cleanupActions, t("ss.cleanupSection")) +
    group(webhookRow + webhookList, t("ss.shareSection")) +
    (HAS_NATIVE_CAPTURE ? group(clipToggle + clipHotkeyRow + clipOptions, t("ss.clipSection")) : "")
  );
}

function renderSystem(): string {
  const blocked = appUpdateInstallBlocked();
  const blockedBy = blocked ? appUpdateBlockedBy() : "";
  const statusText =
    S.appUpdateStatus === "checking" ? t("appUpdate.checking")
    : S.appUpdateStatus === "available" ? t("appUpdate.availableShort", { version: S.appUpdateVersion })
    : S.appUpdateStatus === "downloading" ? t("appUpdate.downloading", { p: S.appUpdateProgress })
    : S.appUpdateStatus === "ready" ? t("appUpdate.readyShort", { version: S.appUpdateVersion })
    : S.appUpdateStatus === "error" ? t("appUpdate.errorShort")
    : t("appUpdate.upToDateShort");

  const updateControl =
    S.appUpdateStatus === "ready"
      ? `<button type="button" class="btn primary small" data-act="app-update-install" ${blocked ? "disabled" : ""}>${t("appUpdate.installNow")}</button>`
      : S.appUpdateStatus === "downloading"
      ? `<span class="settings-value tabular-nums" id="app-update-pct">${S.appUpdateProgress}%</span>`
      : S.appUpdateStatus === "available" && !S.appAutoUpdate
      ? `<button type="button" class="btn primary small" data-act="app-update-download">${t("appUpdate.downloadNow")}</button>`
      : `<button type="button" class="btn ghost small" data-act="app-update-check" ${S.appUpdateStatus === "checking" ? "disabled" : ""}>${t("appUpdate.checkBtn")}</button>`;

  const blockedHint = blockedBy
    ? `${t("appUpdate.blockedHint")} (${esc(blockedBy)})`
    : t("appUpdate.blockedHint");
  const updateDesc = [t("appUpdate.desc"), `<span class="app-update-status" id="app-update-status">${statusText}</span>`, S.appUpdateStatus === "ready" && blocked ? blockedHint : ""]
    .filter(Boolean)
    .join(" ");
  const progress = S.appUpdateStatus === "downloading" || S.appUpdateStatus === "ready"
    ? `<div class="row"><div class="progress app-update-progress"><span class="app-update-progress-bar" id="app-update-bar" style="width:${S.appUpdateProgress}%"></span></div></div>`
    : "";

  return (
    group(
      row(`${t("appUpdate.current")} <code>v${esc(S.appVersion)}</code>`, updateDesc, updateControl) + progress +
      row(t("appUpdate.auto"), t("appUpdate.autoDesc"), toggle("toggle-app-auto-update", S.appAutoUpdate)),
      t("appUpdate.title"),
    ) +
    group(
      row(t("settings.minimizeToTray"), t("settings.minimizeToTrayDesc"), toggle("toggle-minimize-tray", S.minimizeToTray)) +
      (IS_WINDOWS ? row(t("settings.startWithWindows"), t("settings.startWithWindowsDesc"), toggle("toggle-autostart", S.startWithWindows)) : "") +
      row(t("settings.minimizeOnGame"), t("settings.minimizeOnGameDesc"), toggle("toggle-minimize-on-game", S.minimizeOnGame)) +
      row(t("settings.restoreOnGameExit"), t("settings.restoreOnGameExitDesc"), toggle("toggle-restore-on-game-exit", S.restoreOnGameExit)) +
      row(t("settings.autoBackup"), t("settings.autoBackupDesc"), toggle("toggle-auto-backup", S.autoBackupOnExit)),
      t("settings.secSystem"),
    ) +
    group(
      row(t("settings.backend"), null, `<span class="settings-value">${isTauri ? t("settings.backendRust") : t("settings.backendBrowser")}</span>`) +
      row(t("settings.libraryFolder"), `<code>${esc(S.libraryPath)}</code>`, "") +
      row(
        t("settings.pcCheckTitle"),
        t("settings.pcCheckDesc"),
        `<button type="button" class="btn ghost small" data-act="run-pc-check">${icon("cpu", 13)} ${t("settings.pcCheckRun")}</button>`,
      ) +
      `<div id="pc-check-result" class="pc-check-result" aria-live="polite">${pcCheckResultHtml()}</div>`,
      t("settings.secDiagnostics"),
    )
  );
}

function renderAbout(): string {
  const link = (url: string, leading: string, label: string, text: string): string =>
    row(
      `<span class="about-link-title">${leading} <span>${esc(label)}</span></span>`,
      esc(text),
      `<button type="button" class="btn ghost small" data-act="open-external-url" data-url="${url}">${icon("external", 13)}</button>`,
    );
  return `
    <div class="card settings-about">
      <img class="settings-about-logo" src="${launcherIcon}" alt="" />
      <div class="settings-about-copy">
        <div class="settings-identity-name">Efxlve Launcher <span class="settings-value">v${esc(S.appVersion)}</span></div>
        <div class="settings-row-desc">${t("settings.aboutTagline")}</div>
        <div style="margin-top: 10px;">
          <button type="button" class="btn ghost small" data-view="tips">${icon("info", 13)} <span>${t("tips.title")}</span></button>
          <button type="button" class="btn ghost small" data-act="open-changelog">${icon("clock", 13)} <span>${t("settings.viewChangelog")}</span></button>
          <button type="button" class="btn ghost small" data-act="open-feedback">${icon("mail", 13)} <span>${t("settings.feedbackOpen")}</span></button>
        </div>
      </div>
    </div>
    ${group(
      link("mailto:hi@efxlve.com", icon("mail", 14), t("settings.aboutEmail"), "hi@efxlve.com") +
      link("https://x.com/efxlvelauncher", icon("twitter", 14), t("settings.aboutTwitter"), "x.com/efxlvelauncher") +
      link("https://github.com/efxlve/efxlve_launcher", icon("github", 14), t("settings.aboutGithub"), "github.com/efxlve/efxlve_launcher") +
      link("https://efxlve.com/", icon("globe", 14), t("settings.aboutWebsite"), "efxlve.com") +
      link(DISCORD_INVITE_URL, storeLogo("discord", 14, "about-link-logo"), t("settings.aboutDiscord"), "discord.gg/3TY8hNTx5M"),
      t("settings.aboutLinksTitle"),
    )}
    <div class="settings-about-legal" data-search="about legal disclaimer trademark copyright dmca takedown privacy drm licenses gpl mit apps webview streaming netflix disney prime hbo crunchyroll apple plex spotify tidal deezer soundcloud youtube twitch kick geforce xbox discord whatsapp telegram reddit nexus steamdb hltb pcgamingwiki itch butler legendary gogdl nile comet librespot ludusavi rclone xtool dlss fsr xess exophase retroachievements powerpyx steam epic gog amazon igdb">
      <h3 class="section-title">${icon("shield-check", 14)} ${t("settings.aboutDisclaimerTitle")}</h3>
      <div class="about-legal-grid">
        <div class="card about-legal-card">
          <div class="about-legal-card-head">
            <span class="about-legal-card-icon">${icon("shield", 14)}</span>
            <h4 class="about-legal-card-title">${t("settings.aboutTrademarksTitle")}</h4>
          </div>
          <p class="about-legal-card-text">${t("settings.aboutDisclaimer")}</p>
          <p class="about-legal-card-text">${t("settings.aboutMarks")}</p>
        </div>
        <div class="card about-legal-card">
          <div class="about-legal-card-head">
            <span class="about-legal-card-icon">${icon("monitor", 14)}</span>
            <h4 class="about-legal-card-title">${t("settings.aboutWebAppsTitle")}</h4>
          </div>
          <p class="about-legal-card-text">${t("settings.aboutWebAppsNotice")}</p>
          <p class="about-legal-card-text">${t("settings.aboutCustomWebAppsNotice")}</p>
        </div>
        <div class="card about-legal-card">
          <div class="about-legal-card-head">
            <span class="about-legal-card-icon">${icon("lock", 14)}</span>
            <h4 class="about-legal-card-title">${t("settings.aboutDrmTitle")}</h4>
          </div>
          <p class="about-legal-card-text">${t("settings.aboutDrmNotice")}</p>
          <p class="about-legal-card-text">${t("settings.aboutBinariesNotice")}</p>
        </div>
        <div class="card about-legal-card">
          <div class="about-legal-card-head">
            <span class="about-legal-card-icon">${icon("server", 14)}</span>
            <h4 class="about-legal-card-title">${t("settings.aboutPrivacyTitle")}</h4>
          </div>
          <p class="about-legal-card-text">${t("settings.aboutPrivacy")}</p>
        </div>
        <div class="card about-legal-card">
          <div class="about-legal-card-head">
            <span class="about-legal-card-icon">${icon("globe", 14)}</span>
            <h4 class="about-legal-card-title">${t("settings.aboutServicesTitle")}</h4>
          </div>
          <p class="about-legal-card-text">${t("settings.aboutExophaseNotice")}</p>
          <p class="about-legal-card-text">${t("settings.aboutStoreExtensions")}</p>
          <p class="about-legal-card-text">${t("settings.aboutLogos")}</p>
        </div>
        <div class="card about-legal-card">
          <div class="about-legal-card-head">
            <span class="about-legal-card-icon">${icon("package", 14)}</span>
            <h4 class="about-legal-card-title">${t("settings.aboutLicensesTitle")}</h4>
          </div>
          <p class="about-legal-card-text">${t("settings.aboutThirdParty")}</p>
          <p class="about-legal-card-text">${t("settings.aboutThemes")}</p>
          <p class="about-legal-card-text">${t("settings.aboutOpenSource")}</p>
          <p class="about-legal-card-text">${t("settings.aboutTakedownNotice")}</p>
        </div>
      </div>
    </div>`;
}

function hiddenCover(id: string): string {
  const custom = S.customCovers[id];
  if (custom) return custom;
  if (id.startsWith("gog::")) return summaryOf(id)?.cover || "";
  const raw = rawOf(id);
  return (raw ? epicPortrait(raw) : null) || S.epicSummariesMap.get(id)?.cover || "";
}

/** Catalog developer only. Missing metadata stays a blank second line. */
function catalogDeveloper(id: string): string {
  if (id.startsWith("gog::")) {
    const rawId = id.slice(5);
    return S.gogSummariesMap.get(rawId)?.developer || "";
  }
  const value = rawOf(id)?.metadata?.developer;
  if (typeof value === "string" && value.trim()) return value.trim();
  // Steam and companion items carry the studio on the unified item.
  return S.allGamesMap.get(id)?.developer || "";
}

/**
 * One row per app id. Two catalog products can share a title; those stay
 * separate. The second line is the developer, never a platform or id.
 * The row selects. Only Details opens the game page. Show only unhides.
 */
function renderHidden(): string {
  const seen = new Set<string>();
  const games: { id: string; title: string; developer: string }[] = [];
  for (const id of S.hiddenGames) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const raw = rawOf(id);
    const sum = summaryOf(id);
    games.push({
      id,
      title: sum?.title || S.epicSummariesMap.get(id)?.title || raw?.app_title || id,
      developer: catalogDeveloper(id),
    });
  }
  if (games.length === 0) {
    return emptyState("ghost", t("settings.hiddenEmpty"), t("settings.hiddenEmptyDesc"));
  }
  const collator = new Intl.Collator(S.appLanguage || "en", { sensitivity: "base", numeric: true });
  games.sort((a, b) => collator.compare(a.title, b.title) || collator.compare(a.developer, b.developer) || collator.compare(a.id, b.id));
  const rows = games.map((g) => {
    const url = hiddenCover(g.id);
    const thumb = url
      ? `<img class="hide-game-thumb" src="${esc(url)}" alt="" width="32" height="42" loading="lazy" decoding="async" />`
      : `<span class="hide-game-thumb placeholder">${icon("gamepad-2", 14)}</span>`;
    return `
      <div class="row settings-hidden-row" data-hidden-row data-id="${esc(g.id)}">
        <label class="settings-hidden-pick">
          <input type="checkbox" class="selective-checkbox" aria-label="${esc(g.title)}" />
          <span class="settings-hidden-open">
            ${thumb}
            <span class="row-main">
              <span class="row-title">${esc(g.title)}</span>
              <span class="row-meta">${esc(g.developer)}</span>
            </span>
          </span>
        </label>
        <div class="settings-hidden-actions">
          <button type="button" class="btn ghost small" data-act="epic-detail" data-id="${esc(g.id)}">${t("trophy.detail")}</button>
          <button type="button" class="btn ghost small" data-act="unhide-game" data-id="${esc(g.id)}">${t("settings.hiddenShow")}</button>
        </div>
      </div>`;
  }).join("");
  return `
    <div class="settings-section-head settings-hidden-head">
      <h3 class="section-title">${t("settings.secHidden")}</h3>
      <button type="button" class="btn ghost small" id="hidden-show-selected" data-act="unhide-selected" disabled>${t("settings.hiddenShowSelected")}</button>
    </div>
    <div class="list settings-group settings-hidden-list">${rows}</div>`;
}

function renderSection(section: SettingsSection): string {
  switch (section) {
    case "account": return renderAccountSettings();
    case "downloads": return renderDownloads();
    case "stores": return renderStores();
    case "cloud": return renderCloud();
    case "integrations": return renderIntegrations();
    case "social": return renderSocial();
    case "launchers": return renderLaunchers();
    case "compat": return renderCompatSection();
    case "collections": return renderCollections();
    case "cases": return renderCasesSection();
    case "archive": return renderArchiveSection();
    case "controller": return renderController();
    case "themes": return renderThemes();
    case "appearance": return renderAppearance();
    case "screenshots": return renderScreenshots();
    case "achievements": return renderAchievementsSettings();
    case "notes": return renderNotes();
    case "tasks": {
      const panel = taskPanel.get();
      if (!panel) {
        taskPanel.ensure();
        return panelLoadingState();
      }
      return panel.renderTasks();
    }
    case "system": return renderSystem();
    case "hidden": return renderHidden();
    case "about": return renderAbout();
    default: return renderDownloads();
  }
}

/** The settings search: a query shows every section, filtered to the matches. */
let settingsQuery = "";
let settingsSearching = false;
/** The notes section's stats need the list once; the flag stops re-render loops. */
let notesSettingsLoaded = false;

/** Called when the user leaves the search for a section (nav click, deep link). */
export function resetSettingsSearch(): void {
  settingsQuery = "";
  settingsSearching = false;
}

/** "No results" placeholder, toggled by {@link applySettingsSearch}. */
function searchEmptyHtml(): string {
  return `
    <div class="settings-search-empty" id="settings-search-empty" hidden>
      ${icon("search", 28)}
      <div class="settings-search-empty-title">${esc(t("settings.searchEmpty"))}</div>
      <div class="settings-search-empty-desc">${esc(t("settings.searchEmptyDesc"))}</div>
    </div>`;
}

export function renderSettings(): string {
  const active = SECTIONS.find((s) => s.id === S.settingsSection) ?? SECTIONS[0];
  const activeGroup = NAV_GROUPS.find((cluster) => cluster.sections.includes(active.id)) ?? NAV_GROUPS[0];
  captureOpenDetails();
  const nav = NAV_GROUPS.map(
    (cluster) => `
      <div class="settings-nav-group">
        <div class="settings-nav-group-label">${esc(t(cluster.labelKey))}</div>
        ${cluster.sections
          .map((id) => {
            const section = SECTIONS.find((s) => s.id === id);
            if (!section) return "";
            const isActive = section.id === active.id && !settingsSearching;
            return `<button class="settings-nav-item ${isActive ? "active" : ""}" data-act="settings-section" data-section="${section.id}"${isActive ? ' aria-current="page"' : ""}>
              <span class="settings-nav-icon">${icon(section.icon, 15)}</span>
              <span class="settings-nav-label">${t(section.labelKey)}</span>
            </button>`;
          })
          .join("")}
      </div>`,
  ).join("");
  wireSettingsSearch();
  // The paint applies the filter to the fresh DOM; the call also restores the
  // match state after any in-page re-render (a toggle, a section switch).
  queueMicrotask(() => {
    applySettingsSearch(settingsQuery);
    const activeItem = document.querySelector<HTMLElement>(".settings-nav-item.active");
    activeItem?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  return `
    <div class="page settings-page">
      <div class="settings-layout">
        <nav class="settings-nav">
          <div class="settings-nav-header">
            <div class="settings-nav-search">
              ${icon("search", 13)}
              <input
                id="settings-search"
                class="settings-search"
                type="search"
                value="${esc(settingsQuery)}"
                placeholder="${esc(t("settings.searchPlaceholder"))}"
                autocomplete="off"
                autocorrect="off"
                autocapitalize="off"
                spellcheck="false"
                name="settings-search-field"
                data-form-type="other"
                data-lpignore="true"
              />
              ${settingsQuery ? `<button type="button" class="settings-search-clear" data-act="settings-search-clear">${icon("x", 12)}</button>` : ""}
            </div>
            <span class="settings-search-count" id="settings-search-count" hidden></span>
          </div>
          <div class="settings-nav-scroll">
            ${nav}
          </div>
        </nav>
        <div class="settings-panel">
          ${
            settingsSearching
              ? SECTIONS.map(
                  (s) => `<section class="settings-search-section" data-section-id="${s.id}">
                    <h2 class="settings-search-head">${t(s.labelKey)}</h2>
                    ${renderSection(s.id)}
                  </section>`,
                ).join("") + searchEmptyHtml()
              : `<div class="settings-panel-head">
                   <span class="settings-panel-crumb">${esc(t(activeGroup.labelKey))}</span>
                   <div class="settings-panel-title-row">
                     <span class="settings-panel-icon">${icon(active.icon, 16)}</span>
                     <h2 class="settings-panel-title">${esc(t(active.labelKey))}</h2>
                   </div>
                 </div>
                 <div class="settings-panel-body" data-settings-section="${active.id}">${renderSection(active.id)}</div>`
          }
        </div>
      </div>
    </div>`;
}

/**
 * The blocks a search treats as one result: rows, collapsible rows, info boxes,
 * cards and the custom list rows a few sections still hand-write.
 */
const SEARCH_UNIT_SELECTOR =
  "[data-search], .settings-row, .settings-details, .info-box, .card, .row, .empty-state";

/** Marks a block the current query filtered out. A class, not the `hidden`
 * attribute: other code sets `hidden` on its own nodes (`.account-switch`),
 * and the search must not put those back on screen. */
const SEARCH_HIDE_CLASS = "settings-search-hide";

function isSearchHidden(el: HTMLElement): boolean {
  return el.classList.contains(SEARCH_HIDE_CLASS);
}

/** Case- and accent-insensitive fold: Turkish users type "sayfasi" for
 * "sayfası", and the accented locales have the same habit. */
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

function searchMatches(text: string, tokens: string[]): boolean {
  const hay = foldForSearch(text);
  return tokens.every((token) => hay.includes(token));
}

/**
 * Hides every block that does not match, then the groups, headings and whole
 * sections left without a match. Multi-word queries are AND: every word has to
 * appear somewhere in the block.
 */
function applySettingsSearch(query: string): void {
  const panel = document.querySelector<HTMLElement>(".settings-panel");
  if (!panel) return;
  const tokens = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(foldForSearch);
  const searching = tokens.length > 0;

  panel.querySelectorAll<HTMLElement>(SEARCH_UNIT_SELECTOR).forEach((unit) => {
    // The attribute text is the hand-written part; the rest comes from the DOM,
    // so custom markup is searchable without being tagged.
    const text = `${unit.dataset.search ?? ""} ${unit.textContent ?? ""}`;
    unit.classList.toggle(SEARCH_HIDE_CLASS, searching && !searchMatches(text, tokens));
  });

  panel.querySelectorAll<HTMLElement>(".settings-group").forEach((group) => {
    const anyVisible = [...group.querySelectorAll<HTMLElement>(SEARCH_UNIT_SELECTOR)].some(
      (el) => !isSearchHidden(el),
    );
    group.classList.toggle(SEARCH_HIDE_CLASS, searching && !anyVisible);
  });

  panel.querySelectorAll<HTMLElement>(".settings-search-section").forEach((section) => {
    const anyVisible = [...section.querySelectorAll<HTMLElement>(SEARCH_UNIT_SELECTOR)].some(
      (el) => !isSearchHidden(el),
    );
    section.classList.toggle(SEARCH_HIDE_CLASS, searching && !anyVisible);
  });

  // A heading goes with its content: walk the following siblings until the next
  // heading and keep the heading only when something readable is left.
  panel.querySelectorAll<HTMLElement>(".section-title").forEach((title) => {
    const head = title.closest<HTMLElement>(".settings-section-head, .settings-hidden-head") ?? title;
    let sibling = head.nextElementSibling;
    let anyVisible = false;
    while (sibling instanceof HTMLElement) {
      if (sibling.matches(".section-title") || sibling.querySelector(":scope > .section-title")) break;
      if (!isSearchHidden(sibling) && (sibling.matches(SEARCH_UNIT_SELECTOR) || sibling.querySelector(SEARCH_UNIT_SELECTOR))) {
        anyVisible = true;
        break;
      }
      sibling = sibling.nextElementSibling;
    }
    head.classList.toggle(SEARCH_HIDE_CLASS, searching && !anyVisible);
    // The language page keeps its description between the title and the grid.
    const desc = head.nextElementSibling;
    if (desc instanceof HTMLElement && desc.classList.contains("settings-lang-desc")) {
      desc.classList.toggle(SEARCH_HIDE_CLASS, searching && !anyVisible);
    }
  });

  const visibleSections = [
    ...panel.querySelectorAll<HTMLElement>(".settings-search-section"),
  ].filter((section) => !isSearchHidden(section)).length;
  // The counter sits in the nav, next to the box the query was typed into.
  const count = document.getElementById("settings-search-count");
  if (count) {
    count.hidden = !searching || visibleSections === 0;
    count.textContent = searching ? t("settings.searchResults", { count: String(visibleSections) }) : "";
  }
  const empty = panel.querySelector<HTMLElement>("#settings-search-empty");
  if (empty) empty.hidden = !searching || visibleSections > 0;
}

/** Enter jumps the caret to the first match, so a long page does not hide it. */
function jumpToFirstMatch(): void {
  const first = document.querySelector<HTMLElement>(
    `.settings-search-section:not(.${SEARCH_HIDE_CLASS}) [data-search]:not(.${SEARCH_HIDE_CLASS}), .settings-search-section:not(.${SEARCH_HIDE_CLASS}) .settings-row:not(.${SEARCH_HIDE_CLASS})`,
  );
  if (!first) return;
  first.scrollIntoView({ block: "center" });
  first.classList.add("settings-search-jump");
  window.setTimeout(() => first.classList.remove("settings-search-jump"), 1000);
}

/** Wires the search box once; typing filters in place, and the first character
 * re-renders so matches from every section are on screen. */
let settingsSearchWired = false;

function wireSettingsSearch(): void {
  if (settingsSearchWired) return;
  settingsSearchWired = true;
  document.addEventListener("input", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.id !== "settings-search") return;
    const query = input.value;
    const searching = query.trim().length > 0;
    settingsQuery = query;
    if (searching !== settingsSearching) {
      settingsSearching = searching;
      render();
      const fresh = document.getElementById("settings-search") as HTMLInputElement | null;
      if (fresh) {
        fresh.focus();
        fresh.setSelectionRange(query.length, query.length);
      }
      applySettingsSearch(query);
      return;
    }
    applySettingsSearch(query);
  });
  document.addEventListener("keydown", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.id !== "settings-search") return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (!input.value) {
        input.blur();
        return;
      }
      resetSettingsSearch();
      render();
      document.getElementById("settings-search")?.focus();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      jumpToFirstMatch();
    }
  });
}

/**
 * Asks the shared IGDB proxy whether it answers with JSON at all. The settings
 * row shows the answer, so an undeployed server stops looking like a working
 * setup — nothing else in the launcher waits for this.
 */
export function refreshIgdbProxyProbe(): void {
  if (S.igdbMode !== "proxy" || isOffline()) {
    // Offline mode must not probe the network from a settings row; leave the
    // state unknown instead of claiming the server is down.
    S.igdbProxyReachable = null;
    return;
  }
  void igdbProbeProxy()
    .then((probe) => {
      S.igdbProxyReachable = probe.reachable;
      if (S.view === "settings") render();
    })
    .catch(() => undefined);
}

/**
 * Loads the cheap settings data (settings.json, default dir, SteamGrid key).
 * Heavy integration scans are deferred to {@link loadIntegrationsView} so the
 * page paints instantly and the launcher never appears to freeze.
 *
 * The batch is cached for the session: re-entering Settings used to repeat the
 * whole 21-command read (install dirs, screenshot roots, cache size) even when
 * nothing had changed. Call with `force` after an external change.
 *
 * The last answer also lives in localStorage, so a restart paints the page from
 * disk and skips the batch entirely while the snapshot is trusted.
 */
const SETTINGS_FRESH_MS = 5 * 60_000;
const SETTINGS_SNAPSHOT_TRUST_MS = 24 * 60 * 60_000;
let settingsSnapshotAt = loadSettingsSnapshot();
let settingsLoadedAt = settingsSnapshotAt;
let settingsLoading = false;

export async function loadSettingsView(force = false): Promise<void> {
  const snapshotFresh =
    settingsSnapshotAt > 0 && Date.now() - settingsSnapshotAt < SETTINGS_SNAPSHOT_TRUST_MS;
  const fresh =
    snapshotFresh ||
    (settingsLoadedAt > 0 && Date.now() - settingsLoadedAt < SETTINGS_FRESH_MS);
  if (isTauri && !settingsLoading && (force || !fresh)) {
    settingsLoading = true;
    try {
      const [st, dir, sgdbKey, , ssDir, steamKey, gogDir, gogDefault, autostart, amazonDir, amazonDefault, itchDir, itchDefault, eaDir, eaDefault, ubiDir, ubiDefault, igdb, ssRoots, ssScanAll, ssSubfolders, cacheBytes, achOptions, rockstarDir, rockstarDefault, battlenetDir, battlenetDefault, xboxDir, xboxDefault] = await Promise.all([
        epicGetSettings(),
        epicDefaultInstallDir(),
        epicGetSteamGridKey().catch(() => null),
        loadSavedAccounts().catch(() => []),
        epicGetScreenshotDir().catch(() => ""),
        steamGetApiKey().catch(() => null),
        gogGetInstallDir().catch(() => null),
        gogDefaultInstallDir().catch(() => ""),
        appGetAutostart().catch(() => false),
        amazonGetInstallDir().catch(() => null),
        amazonDefaultInstallDir().catch(() => ""),
        itchGetInstallDir().catch(() => null),
        itchDefaultInstallDir().catch(() => ""),
        eaInstallDir().catch(() => null),
        eaDefaultInstallDir().catch(() => ""),
        ubiInstallDir().catch(() => null),
        ubiDefaultInstallDir().catch(() => ""),
        igdbStatus().catch(() => null),
        epicGetScreenshotScanRoots().catch(() => [] as string[]),
        epicGetScreenshotScanAll().catch(() => true),
        epicGetScreenshotScanSubfolders().catch(() => true),
        imageCacheSize().catch(() => null),
        achievementGetNotificationOptions().catch(() => null),
        rockstarDirectInstallDir().catch(() => null),
        rockstarDirectDefaultInstallDir().catch(() => ""),
        battlenetDirectInstallDir().catch(() => null),
        battlenetDirectDefaultInstallDir().catch(() => ""),
        xboxDirectInstallDir().catch(() => null),
        xboxDirectDefaultInstallDir().catch(() => ""),
      ]);
      S.epicSettingsCache = st ?? S.epicSettingsCache;
      S.epicDefaultDir = dir ?? "";
      S.steamGridApiKey = sgdbKey;
      S.screenshotDir = ssDir || "";
      S.steamApiKey = steamKey;
      S.gogInstallDir = gogDir || "";
      S.gogDefaultDir = gogDefault || "";
      S.startWithWindows = autostart;
      S.gogCometEnabled = st?.gog_comet_enabled ?? true;
      S.amazonInstallDir = amazonDir || "";
      S.amazonDefaultDir = amazonDefault || "";
      S.itchInstallDir = itchDir || "";
      S.itchDefaultDir = itchDefault || "";
      S.eaInstallDir = eaDir || "";
      S.eaDefaultDir = eaDefault || "";
      S.ubiInstallDir = ubiDir || "";
      S.ubiDefaultDir = ubiDefault || "";
      S.rockstarInstallDir = rockstarDir || "";
      S.rockstarDefaultDir = rockstarDefault || "";
      S.battlenetInstallDir = battlenetDir || "";
      S.battlenetDefaultDir = battlenetDefault || "";
      S.xboxInstallDir = xboxDir || "";
      S.xboxDefaultDir = xboxDefault || "";
      S.screenshotScanRoots = Array.isArray(ssRoots) ? ssRoots : [];
      S.screenshotScanAll = ssScanAll !== false;
      S.screenshotScanSubfolders = ssSubfolders !== false;
      S.pictureCacheBytes = cacheBytes ?? null;
      if (achOptions) S.achievementNotificationOptions = achOptions;
      if (igdb) {
        S.igdbConfigured = igdb.configured;
        S.igdbClientId = igdb.clientId;
        S.igdbMode = igdb.mode;
        S.igdbProxyUrl = igdb.proxyUrl;
        // The proxy is the default transport, so the row has to say when the
        // server is not deployed: otherwise the chip claims a working setup.
        refreshIgdbProxyProbe();
        if (igdb.configured) void syncUncachedLibraryIgdb(1200);
      }
      settingsLoadedAt = Date.now();
    } catch {
      // Silent: keep the last cached values.
    } finally {
      settingsLoading = false;
    }
  }
  render();
  // Re-add the EOS notice if it was cleared. Uses the status already in memory.
  syncEosNotice();
  applySettingsSearch(settingsQuery);
  if (S.settingsSection === "integrations") void loadIntegrationsView();
  if (S.settingsSection === "controller") void loadControllerView(true);
  if (S.settingsSection === "launchers") void loadLaunchersView(true);
  if (S.settingsSection === "compat") void loadCompatView();
  // Keep the disk copy in step with values changed elsewhere in the session.
  const savedAt = Date.now();
  saveSettingsSnapshot(savedAt);
  settingsSnapshotAt = savedAt;
}

/**
 * Refreshes the controller section: the HID pad list (what the OS reports) and
 * the XInput bridge probe, which is one cheap registry query.
 */
export async function loadControllerView(force = false): Promise<void> {
  if (!isTauri) {
    render();
    return;
  }
  if (S.controllerBridge && !force) {
    render();
    return;
  }
  S.controllerBridge = await controllerSupportStatus().catch(() => ({
    viEmBus: false,
    steam: false,
    steamPath: "",
    bridgeRunning: false,
    bridgeDevice: "",
  }));
  await refreshConnectedControllers(force);
  render();
}

let bridgeRefreshTimer = 0;

/**
 * Re-reads the bridge fields after the worker has had time to open or drop the
 * pad. Starting the bridge returns before HidApi hands over the physical pad,
 * so an immediate read would keep the chip on "waiting for controller" even
 * though the virtual pad is already live.
 */
export function scheduleControllerBridgeRefresh(delay = 1200, forcePadList = false): void {
  if (!isTauri) return;
  if (bridgeRefreshTimer) window.clearTimeout(bridgeRefreshTimer);
  bridgeRefreshTimer = window.setTimeout(() => {
    bridgeRefreshTimer = 0;
    void refreshControllerBridgeStatus(forcePadList);
  }, delay);
}

/**
 * Re-reads the bridge fields and, when the worker changed the pad, the HID
 * list. `forcePadList` covers a toggle, where the caller has already written
 * the new bridge state and a plain comparison would look unchanged.
 */
async function refreshControllerBridgeStatus(forcePadList = false): Promise<void> {
  if (!isTauri || S.view !== "settings" || S.settingsSection !== "controller") return;
  const status = await controllerSupportStatus().catch(() => null);
  if (!status) return;
  // The section can change while the IPC call is in flight.
  if (S.view !== "settings" || S.settingsSection !== "controller") return;
  const current = S.controllerBridge;
  const deviceChanged = current ? current.bridgeDevice !== status.bridgeDevice : true;
  const statusChanged =
    !current ||
    current.viEmBus !== status.viEmBus ||
    current.bridgeRunning !== status.bridgeRunning ||
    deviceChanged;
  if (!statusChanged && !forcePadList) return;
  S.controllerBridge = status;
  // The worker can pick up a pad that the 15-second HID watch has not seen yet,
  // and a stopped worker leaves the virtual pad in the list until a fresh read.
  if (deviceChanged || forcePadList) await refreshConnectedControllers(true);
  if (S.view !== "settings" || S.settingsSection !== "controller") return;
  render();
}

/**
 * Repaints the section when the pad list changes, and when the Gamepad API
 * flips a pad from "press a button" to active.
 */
function repaintControllerSection(): void {
  if (S.view !== "settings" || S.settingsSection !== "controller") return;
  render();
}

window.addEventListener("gamepadconnected", () => {
  repaintControllerSection();
  // The virtual pad appears when the worker opens the physical one; read the
  // bridge again so a slow open still names the pad.
  scheduleControllerBridgeRefresh(600);
});
window.addEventListener("gamepaddisconnected", () => {
  repaintControllerSection();
  scheduleControllerBridgeRefresh(600);
});
window.addEventListener("controller-list-changed", () => {
  repaintControllerSection();
  scheduleControllerBridgeRefresh();
});

/** Loads the store client rows for Settings > Launchers. */
export async function loadLaunchersView(force = false): Promise<void> {
  if (!isTauri || S.launchersLoading) return;
  if (S.launchers.length > 0 && !force) {
    render();
    return;
  }
  S.launchersLoading = true;
  render();
  try {
    S.launchers = (await launchersStatus()) ?? [];
  } catch {
    S.launchers = [];
  } finally {
    S.launchersLoading = false;
    render();
  }
}

/**
 * Loads the slow integration data (EGL scan, GOG Galaxy, Steam, EOS).
 * Runs only when the Integrations section is shown and is cached afterwards.
 */
export async function loadIntegrationsView(force = false): Promise<void> {
  if (!isTauri || S.settingsIntegrationsLoading) return;
  if (S.settingsIntegrationsLoaded && !force) {
    syncEosNotice();
    return;
  }
  S.settingsIntegrationsLoading = true;
  render();
  try {
    const [eglList, eglPresent, eos, galaxyList, steamState, clientSettings, ubiDirectState, eaDirect, steamDirect] = await Promise.all([
      epicDetectEglGames().catch(() => [] as EglDetectedGame[]),
      eglLauncherPresent().catch(() => false),
      eosOverlayStatus().catch(() => null),
      gogDetectGalaxyGames().catch(() => [] as GalaxyDetectedGame[]),
      steamStatus().catch(() => null),
      companionGetClientSettings().catch(() => null),
      ubiDirectStatus().catch(() => null),
      eaDirectStatus().catch(() => null),
      steamDirectStatus().catch(() => null),
    ]);
    // A null from the backend (older binary, shape change) must not white-screen
    // the page: the lists are read with .length right after this.
    S.eglDetectedList = eglList ?? [];
    S.eglLauncherPresent = eglPresent ?? false;
    S.eosOverlay = eos;
    S.gogGalaxyDetected = galaxyList ?? [];
    S.steamStatus = steamState;
    S.companionCloseAfterPlay = clientSettings?.closeAfterPlay ?? {};
    S.ubiDirectEnabled = ubiDirectState?.enabled ?? S.ubiDirectEnabled;
    S.eaDirectEnabled = eaDirect?.enabled ?? S.eaDirectEnabled;
    S.eaDirectLastError = eaDirect?.lastError ?? "";
    if (steamDirect) {
      S.steamDirectStatus = steamDirect;
      S.steamDirectEnabled = steamDirect.enabled;
    }
    syncEosNotice();
    S.settingsIntegrationsLoaded = true;
  } catch {
    // Silent: keep the last cached values.
  } finally {
    S.settingsIntegrationsLoading = false;
    render();
  }
  if (!S.ubiDirectEnabled) {
    S.ubiDirect = null;
  }
}

/** Applies a new screenshots root and reports how many files were moved. */
async function applyScreenshotDir(target: string | null, moveExisting: boolean): Promise<void> {
  try {
    const res = await epicSetScreenshotDir(target, moveExisting);
    S.screenshotDir = res.dir;
    if (res.moved > 0 && res.skipped > 0) toast(t("ss.movedPartial", { count: res.moved, skipped: res.skipped }), "ok");
    else if (res.moved > 0) toast(t("ss.moved", { count: res.moved }), "ok");
    else toast(target ? t("ss.dirSaved") : t("ss.dirReset"), "ok");
    render();
  } catch (e) {
    toast(localizeMessage(String(e)), "err");
  }
}

/** Current screenshots stats; empty stats when the backend cannot answer. */
async function screenshotMoveInfo(): Promise<ScreenshotMoveInfo> {
  try {
    return await epicGetScreenshotMoveInfo();
  } catch {
    return { count: 0, bytes: 0, dir: "" };
  }
}

/** Opens the folder picker; when files exist, asks whether to move them. */
async function pickScreenshotsFolder(): Promise<void> {
  const chosen = await epicSelectFolderDialog(S.screenshotDir || null, t("settings.ssDirPicker")).catch(() => null);
  if (!chosen || chosen.toLowerCase() === S.screenshotDir.toLowerCase()) return;
  const info = await screenshotMoveInfo();
  if (info.count > 0) {
    openScreenshotMoveConfirm(chosen, info.count, info.bytes);
    return;
  }
  await applyScreenshotDir(chosen, false);
}

/** Opens the effective screenshots root in Explorer (created when missing). */
async function openScreenshotsFolder(): Promise<void> {
  try {
    await epicOpenScreenshotDir();
  } catch (e) {
    toast(localizeMessage(String(e)), "err");
  }
}

/** Restores the default folder; existing files follow only with confirmation. */
async function resetScreenshotsFolder(): Promise<void> {
  const info = await screenshotMoveInfo();
  if (info.count > 0) {
    openScreenshotMoveConfirm(null, info.count, info.bytes);
    return;
  }
  await applyScreenshotDir(null, false);
}

/* ---------- Screenshot cleanup (favorites never get deleted) ---------- */

/** The shots the policy would delete right now. */
async function cleanupCandidates(): Promise<GameScreenshotItem[]> {
  const policy = ssCleanupPolicy();
  if (policy.mode === "off") return [];
  const all = await epicGetAllScreenshots().catch(() => [] as GameScreenshotItem[]);
  const favorites = ssFavorites();
  const pool = all.filter((item) => !favorites.has(item.file_path));
  if (policy.mode === "age") {
    const cutoff = Date.now() - policy.days * 86_400_000;
    return pool.filter((item) => item.timestamp > 0 && item.timestamp < cutoff);
  }
  // Size cap: keep the newest shots until the cap is reached, the rest goes.
  const cap = policy.sizeGb * 1024 * 1024 * 1024;
  const sorted = [...pool].sort((a, b) => b.timestamp - a.timestamp);
  let kept = 0;
  const doomed: GameScreenshotItem[] = [];
  for (const item of sorted) {
    kept += item.size_bytes || 0;
    if (kept > cap) doomed.push(item);
  }
  return doomed;
}

async function previewCleanup(): Promise<void> {
  const host = document.getElementById("ss-cleanup-report");
  if (host) {
    host.innerHTML = `<div class="hub-desc-loading"><span class="spinner"></span><span>${esc(t("common.calculating"))}</span></div>`;
  }
  const candidates = await cleanupCandidates();
  const bytes = candidates.reduce((sum, item) => sum + (item.size_bytes || 0), 0);
  if (!host) return;
  host.innerHTML =
    candidates.length === 0
      ? `<div class="settings-row-desc">${esc(t("ss.cleanupNothing"))}</div>`
      : `<div class="ss-cleanup-report">
          <span>${esc(t("ss.cleanupReport", { count: String(candidates.length), size: fmtBytes(bytes) }))}</span>
          <button type="button" class="btn danger small" data-act="ss-cleanup-apply">${icon("trash", 13)} ${esc(t("ss.cleanupApply"))}</button>
        </div>`;
}

async function applyCleanup(): Promise<void> {
  const host = document.getElementById("ss-cleanup-report");
  const candidates = await cleanupCandidates();
  let removed = 0;
  for (const item of candidates) {
    try {
      if (await epicDeleteGameScreenshot(item.file_path)) removed += 1;
    } catch {
      // One locked file must not stop the rest.
    }
  }
  if (host) {
    host.innerHTML = `<div class="settings-row-desc">${esc(t("ss.cleanupDone", { count: String(removed) }))}</div>`;
  }
}

/**
 * Screenshot-folder actions routed here from click-router so the shared router
 * does not grow. Returns true when the action was handled.
 */
export function handleSettingsAction(act: string | undefined, _el: HTMLElement, _targetEl?: HTMLElement): boolean {
  // A <select> is answered by the document's `change` listener. Handling it
  // here on click re-rendered the page while the native dropdown was opening,
  // which made the platform picker appear dead.
  if (_el.tagName !== "SELECT" && handleCompatAction(act, _el)) return true;
  const theme = themePanel.get();
  if (theme && theme.handleThemeSettingsAction(act, _el)) return true;
  const achievements = achievementsPanel.get();
  if (achievements && achievements.handleAchievementsSettingsAction(act, _el)) return true;
  switch (act) {
    case "toggle-overlay": {
      const enabled = (_el as HTMLInputElement).checked;
      try {
        localStorage.setItem(OVERLAY_ENABLED_KEY, enabled ? "true" : "false");
      } catch {
        /* private mode */
      }
      // Off is a real stop: the backend destroys the panel window and parks the
      // hotkey listener, so nothing of the overlay runs behind a game.
      void invoke("overlay_set_enabled", { enabled }).catch(() => {});
      render();
      return true;
    }
    case "record-overlay-hotkey": {
      startHotkeyRecording();
      return true;
    }
    case "reset-overlay-hotkey": {
      void applyOverlayHotkey(DEFAULT_OVERLAY_HOTKEY);
      return true;
    }
    case "add-ss-webhook": {
      const nameInput = document.getElementById("ss-webhook-name") as HTMLInputElement | null;
      const urlInput = document.getElementById("ss-webhook-input") as HTMLInputElement | null;
      const url = urlInput?.value.trim() ?? "";
      if (!/^https:\/\/(canary\.|ptb\.)?discord(app)?\.com\/api\/webhooks\//.test(url)) {
        toast(t("ss.badWebhook"), "err");
        return true;
      }
      void (async () => {
        toast(t("ss.webhookChecking"), "");
        let name = nameInput?.value.trim() ?? "";
        try {
          // The webhook's own name from Discord doubles as the validity check.
          const info = await screenshotWebhookInfo(url);
          if (!name) name = info || "Discord";
        } catch (error) {
          toast(String(error), "err");
          return;
        }
        ssAddWebhook(name, url);
        toast(t("ss.webhookAdded", { name }), "ok");
        render();
      })();
      return true;
    }
    case "ss-webhook-remove": {
      const id = _el.dataset.id ?? "";
      if (id) {
        ssRemoveWebhook(id);
        render();
      }
      return true;
    }
    case "toggle-clip-recording": {
      const enabled = (_el as HTMLInputElement).checked;
      localStorage.setItem(CLIP_ENABLED_KEY, String(enabled));
      // The recorder reads its settings from Rust, so they travel with the
      // toggle; off sends a zero hotkey and disarms the recorder poll.
      pushClipSettings();
      if (!enabled) void clipStop().catch(() => undefined);
      render();
      return true;
    }
    case "set-clip-fps": {
      const fps = Number(_el.dataset.fps ?? "30");
      if (CLIP_FPS_SUPPORTED.includes(fps)) {
        localStorage.setItem(CLIP_FPS_KEY, String(fps));
        void clipSetOptions({ fps });
        render();
      }
      return true;
    }
    case "set-clip-height": {
      const height = Number(_el.dataset.height ?? "0");
      if ([0, 720, 1080, 1440].includes(height)) {
        localStorage.setItem(CLIP_HEIGHT_KEY, String(height));
        void clipSetOptions({ height });
        render();
      }
      return true;
    }
    case "clip-open-folder":
      void clipFolderPath()
        .then((path) => epicOpenFolderPath(path))
        .catch(() => undefined);
      return true;
    case "settings-search-clear":
      resetSettingsSearch();
      render();
      document.getElementById("settings-search")?.focus();
      return true;
    case "toggle-ss-sound":
      localStorage.setItem(SS_SOUND_KEY, String((_el as HTMLInputElement).checked));
      return true;
    case "ss-toggle-scan-all": {
      const on = (_el as HTMLInputElement).checked;
      S.screenshotScanAll = on;
      void epicSetScreenshotScanAll(on)
        .then(() => epicGetScreenshotScanRoots())
        .then((list) => {
          // The list below the switch shows what the new setting scans.
          S.screenshotScanRoots = list;
          // Drop the previous scan so the media tab cannot keep showing files
          // from roots the user just turned off.
          reloadScreenshotsPage();
          render();
        })
        .catch(() => undefined);
      return true;
    }
    case "ss-toggle-scan-subfolders": {
      const on = (_el as HTMLInputElement).checked;
      S.screenshotScanSubfolders = on;
      void epicSetScreenshotScanSubfolders(on)
        .then(() => {
          // The gallery keeps the previous listing until it is told to re-read.
          reloadScreenshotsPage();
          render();
        })
        .catch(() => undefined);
      return true;
    }
    case "toggle-ss-notify":
      localStorage.setItem(SS_NOTIFY_KEY, String((_el as HTMLInputElement).checked));
      return true;
    case "ss-sort": {
      const sort = _el.dataset.sort;
      if (sort === "newest" || sort === "oldest" || sort === "name" || sort === "size") {
        localStorage.setItem(SS_SORT_KEY, sort);
        render();
      }
      return true;
    }
    case "ss-density": {
      const density = _el.dataset.density;
      if (density === "s" || density === "m" || density === "l") {
        localStorage.setItem(SS_DENSITY_KEY, density);
        render();
      }
      return true;
    }
    case "ss-enable-game": {
      const key = _el.dataset.key ?? "";
      if (!key) return true;
      const next = (S.epicSettingsCache?.screenshot_disabled_games ?? []).filter((item) => item !== key);
      void epicSetScreenshotDisabledGames(next)
        .then(() => {
          if (S.epicSettingsCache) S.epicSettingsCache.screenshot_disabled_games = next;
          render();
        })
        .catch((error) => toast(String(error), "err"));
      return true;
    }
    case "ss-clear-favorites":
      ssClearFavorites();
      render();
      return true;
    case "ss-cleanup-mode": {
      const mode = _el.dataset.mode;
      if (mode === "off" || mode === "size" || mode === "age") {
        const policy = ssCleanupPolicy();
        ssSetCleanupPolicy({ ...policy, mode });
        render();
      }
      return true;
    }
    case "ss-cleanup-preview":
      void previewCleanup();
      return true;
    case "ss-cleanup-apply":
      void applyCleanup();
      return true;
    case "notes-font": {
      const size = _el.dataset.size;
      if (size === "s" || size === "m" || size === "l") {
        setNotesFontSize(size);
        render();
      }
      return true;
    }
    case "drawer-order-up":
    case "drawer-order-down": {
      const id = _el.dataset.id as DrawerCardId | undefined;
      if (id) {
        moveDrawerCard(id, act === "drawer-order-up" ? -1 : 1);
        render();
      }
      return true;
    }
    case "drawer-order-reset":
      resetDrawerCardOrder();
      render();
      return true;
    case "notes-export": {
      const format = _el.dataset.format === "markdown" ? "markdown" : "json";
      void exportNotes(format).then((path) => {
        if (!path) {
          toast(t("notes.exportFailed"), "err");
          return;
        }
        toast(t("notes.exportDone", { path }), "ok");
      });
      return true;
    }
    case "notes-open-export-folder": {
      const path = _el.dataset.path;
      if (!path) return true;
      const dir = path.replace(/[\\/][^\\/]*$/, "");
      void epicOpenFolderPath(dir).catch(() => undefined);
      return true;
    }
    case "notes-import-text": {
      const area = document.getElementById("notes-import-json") as HTMLTextAreaElement | null;
      const json = area?.value.trim() ?? "";
      if (!json) return true;
      void importNotesText(json).then((count) => {
        if (count === null) {
          toast(t("notes.importFailed"), "err");
          return;
        }
        toast(t("notes.importDone", { count: String(count) }), "ok");
        if (area) area.value = "";
        render();
      });
      return true;
    }
    case "notes-restore-last":
      void restoreLastNote()
        .then((note) => {
          if (!note) {
            toast(t("notes.restoreNone"), "");
            return;
          }
          toast(t("notes.restoreDone", { title: note.title || t("notes.untitled") }), "ok");
          render();
        })
        .catch((error: unknown) => toast(String(error), "err"));
      return true;
    case "task-stop":
    case "task-refresh":
    case "task-sort":
    case "task-toggle-group":
    case "task-toggle-idle":
    case "task-toggle-pause":
    case "task-interval":
    case "task-close-game":
    case "task-end-process":
    case "task-detail":
    case "task-detail-close":
    case "task-detail-backdrop":
    case "task-detail-copy-path":
    case "task-detail-copy-cmd":
    case "task-detail-reveal":
      return taskPanel.get()?.handleTaskAction(act, _el, _targetEl) ?? false;
    case "ss-open-dir":
      void openScreenshotsFolder();
      return true;
    case "ss-pick-dir":
      void pickScreenshotsFolder();
      return true;
    case "ss-reset-dir":
      void resetScreenshotsFolder();
      return true;
    case "ss-profile-open-dir":
      void openProfileScreenshotsFolder(ssProfileCustomDir() || null);
      return true;
    case "ss-profile-pick-dir": {
      void (async () => {
        try {
          const chosen = await epicSelectFolderDialog(
            ssProfileCustomDir() || null,
            t("settings.ssProfileDirPicker"),
          );
          if (chosen) {
            ssSetProfileCustomDir(chosen);
            render();
          }
        } catch (error) {
          toast(String(error), "err");
        }
      })();
      return true;
    }
    case "ss-profile-reset-dir":
      ssSetProfileCustomDir(null);
      render();
      return true;
    case "toggle-ss-profile-clipboard":
      localStorage.setItem(SS_PROFILE_CLIPBOARD_KEY, String(!ssProfileClipboardOn()));
      render();
      return true;
    case "toggle-ss-profile-save-file":
      localStorage.setItem(SS_PROFILE_SAVE_FILE_KEY, String(!ssProfileSaveFileOn()));
      render();
      return true;
    case "toggle-ss-profile-open-folder":
      localStorage.setItem(SS_PROFILE_OPEN_FOLDER_KEY, String(!ssProfileOpenFolderOn()));
      render();
      return true;
    case "ss-root-add": {
      void (async () => {
        try {
          const path = await epicSelectFolderDialog(
            null,
            t("settings.ssRootsTitle"),
          );
          if (!path) return;
          const roots = await epicAddScreenshotRoot(path);
          S.screenshotScanRoots = roots;
          reloadScreenshotsPage();
          render();
        } catch (error) {
          toast(String(error), "err");
        }
      })();
      return true;
    }
    case "ss-root-remove": {
      const path = _el.dataset.path ?? "";
      if (!path) return true;
      void epicRemoveScreenshotRoot(path)
        .then((roots) => {
          S.screenshotScanRoots = roots;
          reloadScreenshotsPage();
          render();
        })
        .catch((error) => toast(String(error), "err"));
      return true;
    }
    case "ss-move-confirm": {
      const pending = takePendingScreenshotMove();
      if (pending) void applyScreenshotDir(pending.targetDir, true);
      return true;
    }
    case "ss-move-keep": {
      const pending = takePendingScreenshotMove();
      if (pending) void applyScreenshotDir(pending.targetDir, false);
      return true;
    }
    case "ss-move-cancel":
    case "ss-move-backdrop":
      closeScreenshotMoveConfirm();
      return true;
    case "toggle-case-covers": {
      const isInput = _el instanceof HTMLInputElement;
      S.showCaseCovers = isInput ? _el.checked : !S.showCaseCovers;
      localStorage.setItem(CASE_COVERS_KEY, String(S.showCaseCovers));
      if (!refreshLibraryResultsInPlace()) render();
      return true;
    }
    case "set-case-cover-style": {
      const style = normalizeCaseCoverStyle(_el.dataset.style);
      S.caseCoverStyle = style;
      S.showCaseCovers = true;
      localStorage.setItem(CASE_COVER_STYLE_KEY, style);
      localStorage.setItem(CASE_COVERS_KEY, "true");
      if (!refreshLibraryResultsInPlace()) render();
      return true;
    }
    case "set-case-color-mode": {
      const mode = normalizeCaseColorMode(_el.dataset.mode);
      S.caseColorMode = mode;
      localStorage.setItem(CASE_COLOR_MODE_KEY, mode);
      if (!refreshLibraryResultsInPlace()) render();
      return true;
    }
    case "toggle-case-show-logo": {
      const isInput = _el instanceof HTMLInputElement;
      S.caseShowLogo = isInput ? _el.checked : !S.caseShowLogo;
      localStorage.setItem(CASE_SHOW_LOGO_KEY, String(S.caseShowLogo));
      if (!refreshLibraryResultsInPlace()) render();
      return true;
    }
    case "toggle-case-show-header": {
      const isInput = _el instanceof HTMLInputElement;
      S.caseShowHeader = isInput ? _el.checked : !S.caseShowHeader;
      localStorage.setItem(CASE_SHOW_HEADER_KEY, String(S.caseShowHeader));
      if (!refreshLibraryResultsInPlace()) render();
      return true;
    }
    case "toggle-case-show-name": {
      const isInput = _el instanceof HTMLInputElement;
      S.caseShowName = isInput ? _el.checked : !S.caseShowName;
      localStorage.setItem(CASE_SHOW_NAME_KEY, String(S.caseShowName));
      if (!refreshLibraryResultsInPlace()) render();
      return true;
    }
    case "toggle-case-show-os": {
      const isInput = _el instanceof HTMLInputElement;
      S.caseShowOs = isInput ? _el.checked : !S.caseShowOs;
      localStorage.setItem(CASE_SHOW_OS_KEY, String(S.caseShowOs));
      if (!refreshLibraryResultsInPlace()) render();
      return true;
    }
    case "toggle-case-glare": {
      const isInput = _el instanceof HTMLInputElement;
      S.caseGlare = isInput ? _el.checked : !S.caseGlare;
      localStorage.setItem(CASE_GLARE_KEY, String(S.caseGlare));
      if (!refreshLibraryResultsInPlace()) render();
      return true;
    }
    case "toggle-case-tilt": {
      const isInput = _el instanceof HTMLInputElement;
      S.caseTilt = isInput ? _el.checked : !S.caseTilt;
      localStorage.setItem(CASE_TILT_KEY, String(S.caseTilt));
      if (!refreshLibraryResultsInPlace()) render();
      return true;
    }
    case "toggle-case-shelf-shadow": {
      const isInput = _el instanceof HTMLInputElement;
      S.caseShelfShadow = isInput ? _el.checked : !S.caseShelfShadow;
      localStorage.setItem(CASE_SHELF_SHADOW_KEY, String(S.caseShelfShadow));
      if (!refreshLibraryResultsInPlace()) render();
      return true;
    }
    case "set-case-gloss": {
      const gloss = normalizeCaseGloss(_el.dataset.gloss);
      S.caseGloss = gloss;
      localStorage.setItem(CASE_GLOSS_KEY, gloss);
      if (!refreshLibraryResultsInPlace()) render();
      return true;
    }
    case "reset-case-store-color": {
      const store = _el.dataset.store;
      if (store && S.caseStoreColors?.[store]) {
        delete S.caseStoreColors[store];
        try {
          if (Object.keys(S.caseStoreColors).length === 0) {
            localStorage.removeItem(CASE_STORE_COLORS_KEY);
          } else {
            localStorage.setItem(CASE_STORE_COLORS_KEY, JSON.stringify(S.caseStoreColors));
          }
        } catch {
          /* ignore */
        }
        syncCaseCustomStoreColors();
        render();
      }
      return true;
    }
    case "reset-all-case-store-colors": {
      S.caseStoreColors = {};
      try {
        localStorage.removeItem(CASE_STORE_COLORS_KEY);
      } catch {
        /* ignore */
      }
      syncCaseCustomStoreColors();
      render();
      return true;
    }
    case "save-ra-credentials": {
      const username =
        (document.getElementById("settings-ra-username") as HTMLInputElement | null)?.value ?? "";
      const key =
        (document.getElementById("settings-ra-key") as HTMLInputElement | null)?.value ?? "";
      void raSetCredentials(username, key)
        .then((status) => {
          S.raConfigured = status.configured;
          S.raUsername = status.username;
          toast(t(status.configured ? "settings.raSaved" : "settings.raCleared"), "ok");
          render();
        })
        .catch((error) => toast(String(error), "err"));
      return true;
    }
    case "test-ra": {
      void raTest()
        .then((user) => toast(t("settings.raConnected", { user }), "ok"))
        .catch((error) => toast(String(error), "err"));
      return true;
    }
    case "save-exophase-username": {
      const username =
        (document.getElementById("settings-exophase-username") as HTMLInputElement | null)?.value ?? "";
      void saveExophaseUsername(username)
        .then((status) => {
          S.exophaseConfigured = status.configured;
          S.exophaseUsername = status.username;
          toast(t(status.configured ? "settings.exophaseSaved" : "settings.exophaseCleared"), "ok");
          render();
        })
        .catch((error) => toast(String(error), "err"));
      return true;
    }
    default:
      return false;
  }
}
