/**
 * Application bootstrap and Tauri IPC event listeners.
 *
 * Wires the render/HUD/modal buses, hydrates settings, registers every backend
 * event listener and starts the initial library load. main.ts calls this once
 * from its entry point.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Bell, CircleUserRound, Clapperboard, Download, Globe, Image, LayoutGrid, Monitor, Music, NotebookPen, Package, Settings, ShoppingBag, Store, User, createIcons } from "lucide";
import {
  epicBackupSaveIfChanged,
  epicCreateDesktopShortcut,
  epicDefaultInstallDir,
  epicGetAutoDesktopShortcut,
  epicGetNetworkProfile,
  epicGetSettings,
  epicGetOfflineMode,
  epicGetPlaytimes,
  epicGetQueue,
  epicGetSystemDrives,
  epicListSkipped,
  epicPauseDownload,
  epicPrepareComet,
  epicResumeDownload,
  epicTakePendingLaunch,
  controllerBridgeStart,
  getAntiCheat,
  toEpicSlug,
  type DlProgressEvent,
  type DownloadCancelledEvent,
  type DownloadFailedEvent,
  type GameScreenshotItem,
  type GameStatusEvent,
  type LibraryEvent,
  type MoveGameProgress,
  type SetupEvent,
  type VerifyCompleteEvent,
  type VerifyProgressEvent,
} from "../../epic";
import { localizeMessage, formatSyncStamp, setLanguage, t } from "../../i18n";
import { noteDiscordMessage, setDiscordSdkInCall, setDiscordWebInCall, updatePageHeader } from "../../core/nav";
import { getVersion } from "@tauri-apps/api/app";
import { eglLauncherPresent } from "../../egl-removal";
import { gogCachedLibrary, gogPauseDownload, gogResumeDownload } from "../../gog";
import { loadNotifications, pushNotification } from "../notifications/notifications";
import {
  notifyCloudUploadDone,
  notifyCloudUploadFailed,
  notifyLocalBackupDone,
  notifyLocalBackupFailed,
} from "../cloud-backup/cloud-notify";
import { remindFollowedReleases } from "../library/release-calendar";
import { initAutoUpdate } from "../downloads/auto-update";
import { noteDownloadActivity, noteDownloadFinished, noteDownloadInterrupted } from "../downloads/finish-action";
import { installArtFallback } from "../library/art-fallback";
import { initAppUpdater } from "../updates/update-manager";
import { CONTROLLER_BRIDGE_KEY, AUTOSTART_INIT_KEY, OVERLAY_ENABLED_KEY, OVERLAY_HINT_SEEN_KEY, OVERLAY_HUD_KEY, OVERLAY_DISABLED_KEY, isTauri } from "../../core/constants";
import { overlayAntiCheatOverride, overlayEnabled, overlayHotkey, overlayHotkeyLabel } from "../../core/page-visibility";
import { achGameNotificationsEnabled } from "../../core/ach-game-prefs";
import { clearAchievementAnswer, storeAchievementAnswer } from "../../core/achievement-answer";
import { clearStoreAchievementMemory } from "../../core/achievement-summaries";
import { syncAchievementIcon } from "../../core/achievements";
import { appMinimize, appRestoreWindow, appSetAutostart } from "../../core/window";
import { gamePageRoot } from "../../core/dom";

import {
  steamDirectCleanupPartial,
  steamLaunchPrefs,
  steamLoginAccounts,
  type AchievementNotificationOptions,
  type SteamDirectProgress,
  type SteamDirectSummary,
} from "../../steam";
import { applyEpicQueueSnapshot, clearLaunchStatus, loadEpicResumableDownloads, refreshEpicInstalled, epicPlay, updateLaunchStatus } from "../../core/epic-actions";
import { advanceGogQueue } from "../../core/gog-queue";
import { loadSharedLibrary } from "../library/shared-library";
import { checkAndPollSteamDownloads, loadSteamLibrary, refreshSteamInstalled, startSteamLibraryWatch } from "../library/steam-library";
import { steamDirectRowMeta } from "../downloads/downloads-view";
import { renderInstallDialog } from "../install/install-dialog";
import { clearSteamDirectUpdate, persistSteamDirectPaused, refreshSteamDirectAfterAccountChange, resetSteamDirectSessionState } from "../steam-direct/steam-direct-actions";
import { syncInstalledWatch } from "../library/installed-watch";
import { clearUbiDirectUpdate, companionStoreId, loadCompanionLibrary, syncCompanionAccounts } from "../library/companion-library";
import { loadCustomGamesLibrary } from "../custom-games/custom-games-library";
import { onArchiveProgress, onXtoolProgress } from "../archive/archive-actions";
import type { ArchiveProgress, XtoolProgress } from "../../archive";
import { syncEpicServerPlaytimes } from "../../core/epic-playtime";
import { patchLibraryCardDom, refreshGameActionUi } from "../../core/game-view";
import { clearAchievementSummaryCacheFor, loadCachedAchievementSummaries } from "../../core/achievement-cache";
import { recordAchievementUnlocks, attachAchievementScreenshot } from "../../core/achievement-history";
import { raStatus } from "../../retroachievements";
import { exophaseStatus } from "../../exophase";
import { libraryItemOf, rebuildAllGamesMap, sourceOfKey, summaryOf } from "../../core/selectors";
import { BRAND_ICONS, icon } from "../../core/icons";
import { updateBadge, updateOfflineModeUi } from "../../core/nav";
import { pushRecentInstall, pushRecent } from "../../core/recent";
import {
  registerCloseAllModals,
  registerGamepadHud,
  registerNotify,
  registerOpenEpicModal,
  registerOpenSplitGamePage,
  registerPresenceSync,
  registerRender,
  registerRepaintGameHero,
  render,
  type CloseAllModalsOptions,
} from "../../core/render";
import { S } from "../../core/state";
import { invalidateBackupsPage } from "../../core/backup-utils";
import { toast } from "../../core/toast";
import { esc, fmtBytes, fmtPlaytime, fmtSpeed } from "../../core/utils";
import { updateMaxIcon } from "../../core/window";
import { refreshSidebarToggle } from "../../core/sidebar-layout";
import { bootEpic, epicDoLogin } from "../auth/auth-actions";
import { initGogSession, refreshGogUpdates, syncGogPlaytime } from "../auth/gog-auth-actions";
import { loadAmazonSession, loadAmazonInstallDir, drainAmazonQueue } from "../auth/amazon-auth-actions";
import { applyItchProgress, loadItchInstallDir, loadItchSession } from "../auth/itch-auth-actions";
import { amazonKey, type NileProgressEvent } from "../../nile";
import type { ItchProgressEvent } from "../../itch";
import type { EaContentProgress, UbiDirectProgress, UbiDirectSummary, XboxInstallEvent } from "../../companion";
import { hydrateSteamAuth } from "../auth/steam-auth-actions";
import { unwatchSteamAchievements, watchSteamAchievements } from "../../core/steam-watch";
import { loadSavedAccounts } from "../auth/account-switcher";
import { initCloudBackupSettings, scheduleLocalBackups, uploadGameCloudAction } from "../cloud-backup/cloud-backup-actions";
import { scheduleProfileUploads } from "../cloud-backup/profile-sync-actions";
import { initContextMenu } from "../context-menu/context-menu";
import { initCollectionTabs } from "../library/library-gallery-drag";
import { patchLibraryGridInPlace, refreshLibraryResultsInPlace } from "../library/library-view";
import { initPinnedChipDrag } from "../library/library-toolbar";
import { syncCaseCustomStoreColors } from "../library/case-colors";
import { dlActiveRowMeta, drawSpeedCanvas, fmtEta, fmtPercent, scheduleDrawSpeedCanvas, startSpeedChartTimer, stopSpeedChartTimer, ubiDirectRowMeta } from "../downloads/downloads-view";
import { beginDlTransfer, dlMetricsOf, endDlTransfer, liveDlTransfers, sampleDlSpeed } from "../../core/download-metrics";
import {
  fetchAndRenderAchievements,
  noteStoreUnlockSeen,
  openEpicModal,
  paintGameMeta,
  refreshAchievementsAfterSession,
  repaintGameHero,
  patchGameDownloadButton,
  repaintGameActions,
  startStoreAchievementSession,
} from "../drawer/drawer-view";
import { rememberCloudSync } from "../drawer/drawer-widgets";
import { initGamepadSupport, updateGamepadHud } from "../gamepad/gamepad";
import { resetVerifyInPlace, syncEaDlcAfterInstall, updateManageSyncBar, updateVerifyProgressInPlace } from "../manage/manage-view";
import { checkMtuAfterSyncFailure } from "../manage/mtu-guard";
import { applyMovedGamePath } from "../move-game/move-game-actions";
import { initEosInstall } from "../eos/eos-install";
import { initPresence, syncPresence } from "../presence/presence";
import { applyDiscordAccessStatus, discordAccessStatus, type DiscordAccessStatus } from "../discord/discord-access";
import { renderMoveGameModalFrame, updateMoveProgressInPlace } from "../move-game/move-game-view";
import {
  compressScreenshotItem,
  fetchAndRenderScreenshots,
  playScreenshotShutterSound,
  renderDrawerScreenshots,
  renderMomentsStrip,
} from "../screenshots/screenshots-view";
import { setMediaScanProgress } from "../screenshots/screenshots-page";
import { loadStoreClientStatus, setView } from "../store/store-view";
import { ensureNotesMigration } from "../notes/notes-client";
import { ssCleanupPolicy, ssNotifyOn, ssSetCleanupPolicy, ssSoundOn } from "../screenshots/ss-settings";
import { perfMark } from "../../core/perf";
import { initOfflineMode } from "../../core/offline";
import { pushClipSettings } from "../screenshots/ss-settings";
import { notifyBackgrounded } from "../../core/system-notify";
import { handleImageConnectivityChange, prefetchRecentPicturesWhenIdle } from "../../core/picture-cache";
import { ensureGameRatingsLoaded } from "../../core/game-ratings";
import { syncHltbLengths } from "../library/hltb-lengths";
import { initHoverPrefetch, prefetchGamePagesWhenIdle, prefetchVisibleAchievements, resetProfileAchievementPrefetch } from "../drawer/game-prefetch";
import { feedbackRecoveryPending } from "../../feedback";
import { openFeedback } from "../feedback/feedback-view";

/** A game seen this soon after boot was usually already open before the launcher. */
const GAME_WATCH_BOOT_GRACE_MS = 12_000;
const GAME_WATCH_BOOT_AT = Date.now();

let dlDomRaf = 0;
const pendingDlDomIds = new Set<string>();
/** Last byte sample per transfer id, so concurrent stores never share a rate. */
const lastDlSamples = new Map<string, { bytes: number; at: number }>();

/** Overlay per-game opt-out list (written by the overlay settings tab). */
function overlayDisabledFor(appName: string, title = ""): boolean {
  // Anti-cheat titles never get the overlay unless the reader opted in on the
  // game page, even if they never touched the manual blocklist. The backend
  // enforces the same rule from the install folder.
  if (getAntiCheat(undefined, title, appName) && !overlayAntiCheatOverride(appName, title)) return true;
  try {
    const raw = localStorage.getItem(OVERLAY_DISABLED_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(list)) return false;
    return list.some((item) =>
      typeof item === "string" ? item === appName : (item as { key?: string })?.key === appName,
    );
  } catch {
    return false;
  }
}

/**
 * Boot sync for the overlay service: whether it may run at all and which key
 * opens it. The backend tears the panel window down when this says off.
 */
function syncOverlayService(): void {
  void invoke("overlay_set_enabled", { enabled: overlayEnabled() }).catch(() => {});
  void invoke("overlay_set_hotkey", { spec: overlayHotkey() }).catch(() => {});
}

/** "Shift + Tab" for the hint text, matching the configured hotkey. */

/**
 * Batches bursty download DOM updates into a single animation frame. Every
 * pending id is patched, so two stores reporting in the same frame both land.
 */
function scheduleDlDomUpdate(id: string): void {
  pendingDlDomIds.add(id);
  if (dlDomRaf) return;
  dlDomRaf = requestAnimationFrame(() => {
    dlDomRaf = 0;
    const ids = [...pendingDlDomIds];
    pendingDlDomIds.clear();
    for (const pendingId of ids) applyDlDomUpdate(pendingId);
  });
}

/** Patches the existing download nodes. Do not assign `innerHTML` on this path. */
function applyDlDomUpdate(id: string): void {
  const dl = S.downloads.get(id);
  const metrics = dlMetricsOf(id);
  const progress = dl ? dl.progress : metrics ? metrics.progress : 100;
  updateBadge("progress");
  document.querySelectorAll(`[data-dlbtn="${id}"]`).forEach((b) => {
    b.textContent = t("common.downloading", { p: Math.round(progress) });
  });
  document.querySelectorAll(`[data-dlbar="${id}"]`).forEach((b) => {
    (b as HTMLElement).style.width = `${progress}%`;
  });
  const chip = document.querySelector(".tv-status-chip.is-dl .tv-dl-speed");
  if (chip) {
    // Only the featured transfer feeds the TV chip's speed.
    const speed = S.activeDlMetrics?.id === id ? S.activeDlMetrics.speedBytes : 0;
    chip.textContent = speed > 0 ? `${fmtBytes(speed)}/s` : `%${Math.round(progress)}`;
  }
  // A secondary active row: another store currently owns the featured card.
  document.querySelectorAll<HTMLElement>(`[data-dl-row-meta="${id}"]`).forEach((el) => {
    el.textContent = metrics ? dlActiveRowMeta(metrics) : "";
  });

  if (S.view !== "downloads" && !document.getElementById("tv-dl-list")) return;
  // The hero card belongs to the featured transfer only. An event from another
  // store must never overwrite its numbers; a promoted transfer repaints via
  // render instead of borrowing the outgoing card's title.
  const m = S.activeDlMetrics;
  if (!m || m.id !== id) return;
  const card = document.querySelector<HTMLElement>(".dl-active[data-dl-hero-id]");
  if (!card || card.dataset.dlHeroId !== id) return;
  const heroProgress = Math.max(0, Math.min(100, m.progress));
  const pctEl = document.getElementById("dl-hero-pct");
  if (pctEl) pctEl.textContent = fmtPercent(heroProgress);
  const fillEl = document.getElementById("dl-hero-fill");
  if (fillEl) fillEl.style.width = `${heroProgress}%`;

  const netText = fmtSpeed(m.speedBytes, S.speedInBits);
  const diskText = fmtSpeed(m.diskBytes, S.speedInBits);
  const netEl = document.getElementById("dl-stat-speed");
  if (netEl) netEl.textContent = netText;
  const peakEl = document.getElementById("dl-stat-peak");
  if (peakEl) peakEl.textContent = fmtSpeed(S.peakNetSpeedBytes, S.speedInBits);
  const diskEl = document.getElementById("dl-stat-disk");
  if (diskEl) diskEl.textContent = diskText;
  const etaEl = document.getElementById("dl-stat-eta");
  if (etaEl && m.eta) etaEl.textContent = localizeMessage(m.eta);
  const bytesEl = document.getElementById("dl-stat-bytes");
  // The total is the switch: GOG reports no byte totals, and a stale value must
  // turn into "—" instead of freezing at the first numbers seen.
  if (bytesEl) {
    bytesEl.textContent = m.totalBytes > 0
      ? `${fmtBytes(m.downloadedBytes)} / ${fmtBytes(m.totalBytes)}`
      : "—";
  }
  const netLegend = document.getElementById("dl-legend-net-val");
  if (netLegend) netLegend.textContent = netText;
  const diskLegend = document.getElementById("dl-legend-disk-val");
  if (diskLegend) diskLegend.textContent = diskText;
  scheduleDrawSpeedCanvas();
}

/**
 * Boot listeners register in one parallel batch.
 *
 * Every `listen` is an IPC round trip; 23 of them, awaited one by one, cost
 * ~900 ms of the boot path before the library could paint. They are collected
 * here and flushed together, which keeps the semantics (all registered before
 * the launcher is interactive) without the serial latency.
 */
const bootListeners: Promise<unknown>[] = [];

function listenLater<T>(event: string, handler: (event: { payload: T }) => void): void {
  bootListeners.push(listen<T>(event, handler));
}

/**
 * True when two notification option payloads describe the same settings.
 * A Rust write echoes the saved values back; comparing them keeps the main
 * window from repainting the settings page over its own echo. Store lists are
 * order-insensitive, and `undefined`/`null` mean the same "not set".
 */
function sameAchievementOptions(
  a: AchievementNotificationOptions | null | undefined,
  b: AchievementNotificationOptions | null | undefined,
): boolean {
  if (!a || !b) return a === b;
  const keys = new Set<string>([...Object.keys(a), ...Object.keys(b)]);
  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  for (const key of keys) {
    const l = left[key];
    const r = right[key];
    if (Array.isArray(l) || Array.isArray(r)) {
      const asList = (value: unknown) => (Array.isArray(value) ? value.map(String).sort().join("\u0000") : "");
      if (asList(l) !== asList(r)) return false;
      continue;
    }
    if ((l ?? null) !== (r ?? null)) return false;
  }
  return true;
}

export async function initApp(hooks: {
  render: () => void;
  scheduleRender: () => void;
  closeAllModals: (options?: CloseAllModalsOptions) => void;
}): Promise<void> {
  installArtFallback();
  syncCaseCustomStoreColors();
  updateMaxIcon();
  // The window bar version comes from the bundle, not from a literal that has
  // to be remembered on every release.
  void getVersion()
    .then((version) => {
      if (!version) return;
      S.appVersion = version;
      updatePageHeader();
    })
    .catch(() => {});
  // The overlay must know its switch state before anything else, because the
  // backend tears the panel window down when it is off.
  syncOverlayService();
  createIcons({
    icons: { Store, ShoppingBag, LayoutGrid, Package, Download, CircleUserRound, Settings, Bell, Monitor, Music, NotebookPen, Image, Clapperboard, Globe, User, ...BRAND_ICONS },
  });
  loadNotifications();
  initAutoUpdate();
  // The overlay's old localStorage notes move into `<app_data>/notes.json`
  // once; the overlay itself also runs this, the file guards the race.
  void ensureNotesMigration();
  updateOfflineModeUi();
  initContextMenu();
  initCollectionTabs();
  initPinnedChipDrag();
  registerRender(hooks.render, hooks.scheduleRender);
  registerCloseAllModals(hooks.closeAllModals);
  registerGamepadHud(updateGamepadHud);
  registerOpenEpicModal(openEpicModal);
  registerOpenSplitGamePage((appName, isInitialOpen) => openEpicModal(appName, isInitialOpen));
  registerRepaintGameHero(repaintGameHero);
  registerPresenceSync(syncPresence);
  registerNotify((input) => pushNotification(input));

  // The selected language may lazy-load a small local chunk (non-bundled locales).
  // tr/en are bundled, so this resolves without a real await for most users.
  await setLanguage(S.appLanguage);
  remindFollowedReleases();
  refreshSidebarToggle();

  // FIRST PAINT: paint the shell (skeleton) before any slow IPC so the window is
  // never blank on startup. The per-game achievement answers are read first so
  // their covers keep the last count until the idle pass refreshes it.
  loadCachedAchievementSummaries();
  hooks.render();
  perfMark("paint:shell");
  // The rating sort reads the game page's disk cache; the scan is local and
  // never starts a network lookup for an unopened game.
  ensureGameRatingsLoaded();
  // The story-length sort reads the HLTB disk cache first; a stored sort then
  // fills the rest of the shelf in the background.
  syncHltbLengths(3500);

  // Kick off the library load immediately: it must not wait for listener
  // registration, settings fetches or window-chrome IPC.
  initGamepadSupport();
  // Offline mode gates every network call the boot makes; the flag is read in
  // parallel with the paint above (anything network-bound awaits `offlineReady`),
  // so the disk-cached library still paints without waiting for it.
  void initOfflineMode(epicGetOfflineMode).then(() => {
    updateOfflineModeUi();
    // A stored offline start may have painted a shell card with its store URL
    // before the flag arrived; replace those with disk hits or blanks.
    if (S.offlineMode) handleImageConnectivityChange();
  });
  // The clip recorder lives in Rust and reads its settings from there.
  pushClipSettings();
  // Re-arm the XInput bridge when the user left it on last session.
  // HidApi enumeration races WebView2's own device scan during the first
  // paint and can leave the window on the library skeleton, not responding.
  if (localStorage.getItem(CONTROLLER_BRIDGE_KEY) === "true") {
    window.setTimeout(() => {
      void controllerBridgeStart().catch(() => {});
    }, 4000);
  }
  // Start with Windows defaults to on; the marker keeps a user's choice.
  if (!localStorage.getItem(AUTOSTART_INIT_KEY)) {
    void appSetAutostart(true)
      .then(() => localStorage.setItem(AUTOSTART_INIT_KEY, "true"))
      .catch(() => {});
  }
  void bootEpic();
  void initGogSession();
  void loadAmazonSession();
  void loadAmazonInstallDir();
  void loadItchSession();
  void loadItchInstallDir();
  // The Accounts card hides the EGL session import when the launcher is gone:
  // importing from a missing launcher is how a session got lost before.
  void eglLauncherPresent()
    .then((present) => {
      if (S.eglLauncherPresent === present) return;
      S.eglLauncherPresent = present;
      if (S.view === "accounts") hooks.scheduleRender();
    })
    .catch(() => {});
  void hydrateSteamAuth();
  void loadSavedAccounts();
  // The Stores header offers "Open launcher" only for an installed client.
  // Detection runs beside the other boot reads and repaints the header when done.
  void loadStoreClientStatus();
  void initCloudBackupSettings().then(() => {
    scheduleLocalBackups();
    scheduleProfileUploads();
  });

  if (isTauri) {
    void initEosInstall();
    void initAppUpdater();
    void invoke("app_set_decorations", { decorations: false }).catch(() => {});
    void invoke("app_set_minimize_to_tray", { enabled: S.minimizeToTray }).catch(() => {});
    void invoke("app_set_tray_labels", { show: t("tray.show"), overlay: t("overlay.overlayLabel"), quit: t("tray.quit") }).catch(() => {});
    void initPresence();
    // Settings → Social switch state for the Windows Discord access relay.
    void discordAccessStatus()
      .then((status) => {
        applyDiscordAccessStatus(status);
        if (S.view === "settings") hooks.scheduleRender();
      })
      .catch(() => {});
    // The relay monitor emits after a crash recovery or when it gives up, so an
    // open Settings page reflects the new state without reopening the view.
    listenLater<DiscordAccessStatus>("discord-access-status", (event) => {
      applyDiscordAccessStatus(event.payload);
      if (S.view === "settings") hooks.scheduleRender();
    });
    // Non-Steam games started from their own client are caught by folder.
    syncInstalledWatch();
    window.setTimeout(syncInstalledWatch, 5_000);
    window.setInterval(syncInstalledWatch, 20_000);
    // Warm the Comet binary in the background so a GOG launch never waits for
    // the first download; the call is a no-op when the toggle is off.
    // Offline mode skips the Comet warm-up: it downloads the binary.
    if (!S.offlineMode) void epicPrepareComet().catch(() => {});
    void invoke<string>("library_dir")
      .then((p) => { S.libraryPath = p; })
      .catch(() => { S.libraryPath = t("common.unavailable"); });
    void epicListSkipped()
      .then((s) => { S.epicSkippedCount = s.length; })
      .catch(() => { S.epicSkippedCount = 0; });
    listenLater<SetupEvent>("legendary-setup", (event) => {
      S.setupProgress = event.payload.progress ?? null;
      S.setupMessage = localizeMessage(event.payload.message);
      if (event.payload.state === "error") toast(S.setupMessage, "err");
      // The setup card lives on Accounts and in Settings; repainting only the
      // library left its progress bar frozen at 0 until the download finished.
      if (S.view === "library" || S.view === "accounts" || S.view === "settings") render();
    });
    // The in-app Epic sign-in window hands its authorization code back here;
    // the existing progressive auth path exchanges it and syncs the library.
    listenLater<string>("epic-auth-code", (event) => {
      void epicDoLogin(event.payload);
    });
    listenLater<string>("epic-auth-failed", (event) => {
      toast(localizeMessage(event.payload), "err");
    });
    listenLater<LibraryEvent>("legendary-library", (event) => {
      S.epicBusyMsg = localizeMessage(event.payload.message);
      // The first Epic read reports skips and retries here; without a repaint
      // the library keeps showing the initial "reading" line.
      if (S.view === "library") hooks.scheduleRender();
    });
    // butlerd reports install/update progress over the same event channel; the
    // game card and the downloads row read it from S.itchProgress.
    listenLater<ItchProgressEvent>("itch-progress", (event) => {
      applyItchProgress(event.payload);
    });
    // Amazon installs stream their own progress lines; feed the same active
    // download metrics the Epic/GOG path uses, then patch the card in place.
    listenLater<NileProgressEvent>("nile-progress", (event) => {
      const { id, percent, speed, diskSpeed, eta, downloaded, total } = event.payload;
      const dl = S.downloads.get(id);
      // A late line after the install finished must not revive the card.
      if (!dl) return;
      noteDownloadActivity();
      const speedBytes = Math.round(speed * 1024 * 1024);
      const diskBytes = Math.round((diskSpeed ?? 0) * 1024 * 1024);
      const etaText = eta && eta !== "00:00:00" ? eta : t("common.calculating");
      // Nile reports the download; once it is done only cleanup is left.
      const phase = percent >= 99.9 ? "finishing" : percent <= 0 ? "starting" : "downloading";
      S.amazonProgress.set(id, { percent, speed });
      dl.progress = percent;
      const title = dl.title || S.amazonGames.find((g) => amazonKey(g.id) === id)?.title || id;
      const m = dlMetricsOf(id);
      if (!m || m.done) {
        // First line without an earlier start record: register it like any
        // other store transfer so it never steals the featured card.
        beginDlTransfer({
          id,
          title,
          progress: percent,
          done: false,
          speed: `${speed.toFixed(2)} MiB/s`,
          speedBytes,
          diskSpeed: `${(diskSpeed ?? 0).toFixed(2)} MiB/s`,
          diskBytes,
          eta: etaText,
          downloadedBytes: downloaded,
          totalBytes: total,
          phase,
        });
      } else {
        m.phase = phase;
        m.progress = percent;
        if (speedBytes > 0) {
          m.speed = `${speed.toFixed(2)} MiB/s`;
          m.speedBytes = speedBytes;
        }
        if (diskBytes > 0) {
          m.diskSpeed = `${(diskSpeed ?? 0).toFixed(2)} MiB/s`;
          m.diskBytes = diskBytes;
        }
        m.eta = etaText;
        m.downloadedBytes = downloaded;
        m.totalBytes = total;
      }
      startSpeedChartTimer();
      // Same rule as the Epic/GOG handler: the 1 s sampler fills the history.
      scheduleDlDomUpdate(id);
    });

    listenLater<XboxInstallEvent>("xbox-install", (event) => {
      const { id, state } = event.payload;
      const key = `xbox::${id}`;
      if (state === "waiting") {
        S.xboxWaiting.add(id);
        hooks.scheduleRender();
        if (S.currentModalAppName === key) repaintGameActions(key);
        return;
      }
      S.xboxWaiting.delete(id);
      if (state === "done") {
        // The package is registered, so the row can flip to Play immediately.
        const title = summaryOf(key)?.title || t("common.installed");
        toast(`${title} · ${t("common.installed")}`, "ok");
        void loadCompanionLibrary().finally(() => {
          if (S.currentModalAppName === key) repaintGameActions(key);
        });
        return;
      }
      if (state === "timeout") toast(t("xbox.installStopped"), "err");
      hooks.scheduleRender();
      if (S.currentModalAppName === key) repaintGameActions(key);
    });

    const findUbiCompanionRow = (productId: number) => {
      const trackedKey = S.ubiDirectApps[productId]?.appName;
      if (trackedKey) {
        const mapped = libraryItemOf(trackedKey);
        if (mapped && mapped.source === "ubisoft") return mapped;
      }
      const pid = String(productId);
      const probeTitle = S.ubiDirect?.games.find((game) => game.productId === productId)?.name.toLowerCase();
      return S.companionSummaries.find(
        (game) =>
          game.source === "ubisoft" &&
          (game.id === pid ||
            companionStoreId(game.key) === pid ||
            (Boolean(probeTitle) && game.title.toLowerCase() === probeTitle)),
      );
    };

    listenLater<UbiDirectProgress>("ubi-direct-progress", (event) => {
      const progress = event.payload;
      noteDownloadActivity();
      const wasActive = S.ubiDirectInstalling.has(progress.productId);
      S.ubiDirectInstalling.add(progress.productId);
      S.ubiDirectProgress[progress.productId] = progress;
      const row = findUbiCompanionRow(progress.productId);
      if (row) {
        if (!S.ubiDirectApps[progress.productId]) {
          S.ubiDirectApps[progress.productId] = { appName: row.key, title: row.title };
        }
        row.downloading = true;
        row.bytesDownloaded = progress.doneBytes;
        row.bytesToDownload = progress.totalBytes;
        const mapped = S.allGamesMap.get(row.key);
        if (mapped && mapped !== row) {
          mapped.downloading = true;
          mapped.bytesDownloaded = progress.doneBytes;
          mapped.bytesToDownload = progress.totalBytes;
        }
        patchLibraryCardDom(row.key);
      }
      const pct = progress.totalBytes > 0
        ? Math.min(100, Math.round((progress.doneBytes / progress.totalBytes) * 100))
        : 0;
      const pageButton = document.querySelector<HTMLElement>(
        `[data-ubi-direct-btn="${progress.productId}"]`,
      );
      if (pageButton) {
        pageButton.innerHTML = `${icon("download", 16)} ${esc(t("common.downloading", { p: pct }))}`;
      }
      const bar = document.querySelector<HTMLElement>(
        `[data-ubi-direct-bar="${progress.productId}"]`,
      );
      if (bar) {
        bar.style.width = `${pct}%`;
      }
      const pageBar = document.querySelector<HTMLElement>(
        `[data-ubi-direct-page-bar="${progress.productId}"]`,
      );
      if (pageBar) {
        pageBar.style.width = `${pct}%`;
      }
      const metaEl = document.querySelector<HTMLElement>(
        `[data-ubi-direct-meta="${progress.productId}"]`,
      );
      if (metaEl) {
        metaEl.textContent = ubiDirectRowMeta(progress);
      }
      if (!wasActive) {
        updateBadge("full");
        if (row && S.currentModalAppName === row.key) repaintGameActions(row.key);
      }
      if (!wasActive || (S.view === "downloads" && !bar)) {
        hooks.scheduleRender();
      }
    });

    listenLater<UbiDirectSummary>("ubi-direct-done", (event) => {
      const summary = event.payload;
      noteDownloadFinished();
      const row = findUbiCompanionRow(summary.productId);
      const gameKey = row?.key ?? S.ubiDirectApps[summary.productId]?.appName ?? "";
      S.ubiDirectInstalling.delete(summary.productId);
      delete S.ubiDirectProgress[summary.productId];
      delete S.ubiDirectApps[summary.productId];
      clearUbiDirectUpdate(summary.productId);
      if (row) {
        row.downloading = false;
        const mapped = S.allGamesMap.get(row.key);
        if (mapped && mapped !== row) mapped.downloading = false;
        pushRecentInstall(row.key, summary.bytes);
      }
      updateBadge("full");
      toast(`${summary.name} · ${t("common.installed")}`, "ok");
      void loadCompanionLibrary().finally(() => {
        if (gameKey && S.currentModalAppName === gameKey) repaintGameActions(gameKey);
      });
      hooks.scheduleRender();
    });

    listenLater<{ productId: number; error: string }>("ubi-direct-failed", (event) => {
      const failure = event.payload;
      noteDownloadInterrupted();
      const row = findUbiCompanionRow(failure.productId);
      S.ubiDirectInstalling.delete(failure.productId);
      delete S.ubiDirectProgress[failure.productId];
      delete S.ubiDirectApps[failure.productId];
      if (row) {
        row.downloading = false;
        const mapped = S.allGamesMap.get(row.key);
        if (mapped && mapped !== row) mapped.downloading = false;
        if (S.currentModalAppName === row.key) repaintGameActions(row.key);
      }
      updateBadge("full");
      toast(localizeMessage(failure.error), "err");
      hooks.scheduleRender();
    });

    listenLater<{ productId: number; name: string }>("ubi-direct-update", (event) => {
      const { productId, name } = event.payload;
      const row = findUbiCompanionRow(productId);
      if (row && !row.updateAvailable) {
        row.updateAvailable = true;
        const mapped = S.allGamesMap.get(row.key);
        if (mapped && mapped !== row) mapped.updateAvailable = true;
        S.libraryDataRev++;
        hooks.scheduleRender();
        if (S.currentModalAppName === row.key) repaintGameActions(row.key);
      }
      toast(`${name || "Ubisoft"} · ${t("manage.ubiUpdateAvailable")}`, "");
    });

    // EA content installs run in the launcher; the same progress papers both the
    // Downloads row and the game page's button.
    listenLater<EaContentProgress>("ea-content-progress", (event) => {
      const progress = event.payload;
      noteDownloadActivity();
      const wasTracked = S.eaContentInstalling.has(progress.id);
      S.eaContentInstalling.add(progress.id);
      S.eaContentProgress[progress.id] = progress;
      // The first event of a job started outside the install dialog still has
      // to put the EA install on the sidebar badge.
      if (!wasTracked) updateBadge("full");
      const gameKey = `ea::${progress.id}`;
      const row = S.companionSummaries.find((game) => game.key === gameKey);
      const wasDownloading = Boolean(row?.downloading);
      if (row) {
        row.downloading = true;
        row.bytesDownloaded = progress.doneBytes;
        row.bytesToDownload = progress.totalBytes;
      }
      if (!wasDownloading && S.currentModalAppName === gameKey) repaintGameActions(gameKey);
      const pct = progress.phase === "touchup" || progress.phase === "done"
        ? 100
        : progress.totalBytes > 0
          ? Math.min(100, Math.round((progress.doneBytes / progress.totalBytes) * 100))
          : 0;
      let patched = false;
      for (const selector of [
        `[data-ea-content-bar="${progress.id}"]`,
        `[data-ea-content-page-bar="${progress.id}"]`,
      ]) {
        const bar = document.querySelector<HTMLElement>(selector);
        if (bar) {
          bar.style.width = `${pct}%`;
          patched = true;
        }
      }
      // The row's byte counter changes every tick too; patching it here keeps
      // the whole page from rebuilding once a second while a transfer runs.
      const meta = document.querySelector<HTMLElement>(
        `[data-ea-content-meta="${progress.id}"]`,
      );
      if (meta) {
        meta.textContent =
          progress.phase === "touchup"
            ? t("ea.installing")
            : `${fmtBytes(progress.doneBytes)} / ${fmtBytes(progress.totalBytes)}`;
        patched = true;
      }
      if (row && S.view === "library") patchLibraryCardDom(row.key);
      if (!patched) hooks.scheduleRender();
    });

    listenLater<{ id: string; name: string; touchupError?: string }>("ea-content-done", (event) => {
      const done = event.payload;
      noteDownloadFinished();
      S.eaContentInstalling.delete(done.id);
      delete S.eaContentProgress[done.id];
      updateBadge("full");
      // The files now match the live build; drop the row's Update state.
      delete S.eaContentUpdates[done.id];
      const gameKey = `ea::${done.id}`;
      const row = S.companionSummaries.find((game) => game.key === gameKey);
      if (row) {
        row.downloading = false;
        row.updateAvailable = false;
      }
      if (done.touchupError) {
        toast(`${done.name} · ${t("ea.installedNoRegister")}`, "");
      } else {
        toast(`${done.name || t("common.installed")} · ${t("common.installed")}`, "ok");
      }
      void loadCompanionLibrary().finally(() => {
        if (S.currentModalAppName === gameKey) repaintGameActions(gameKey);
      });
      syncEaDlcAfterInstall(done.id, true);
      hooks.scheduleRender();
    });

    listenLater<{ id: string; name: string; error: string }>("ea-content-failed", (event) => {
      const failure = event.payload;
      noteDownloadInterrupted();
      S.eaContentInstalling.delete(failure.id);
      delete S.eaContentProgress[failure.id];
      updateBadge("full");
      const gameKey = `ea::${failure.id}`;
      const row = S.companionSummaries.find((game) => game.key === gameKey);
      if (row) row.downloading = false;
      if (S.currentModalAppName === gameKey) repaintGameActions(gameKey);
      syncEaDlcAfterInstall(failure.id, false);
      const cancelled = failure.error.includes("cancelled");
      toast(
        cancelled ? t("ea.cancelled") : localizeMessage(failure.error),
        cancelled ? "" : "err",
      );
      hooks.scheduleRender();
    });

    // Steam direct downloads (experimental): progress, completion and failure.
    const findSteamDirectRow = (appId: string) => {
      const key = `steam::${appId}`;
      return (
        S.steamSummariesMap.get(key) ??
        S.steamSummaries.find((row) => row.key === key) ??
        S.allGamesMap.get(key)
      );
    };

    listenLater<SteamDirectProgress>("steam-direct-progress", (event) => {
      const progress = event.payload;
      if (progress.phase === "moving") {
        const moveStatus = document.querySelector<HTMLElement>(
          `[data-steam-direct-move-status="${progress.appId}"]`,
        );
        if (moveStatus) {
          moveStatus.textContent = progress.totalBytes > 0
            ? `${fmtBytes(progress.doneBytes)} / ${fmtBytes(progress.totalBytes)}`
            : t("manage.move");
        }
        return;
      }
      // Plain verify streams hashing progress; keep its status line live but do
      // not create an active download card/cancel row for idempotent hashing.
      if (
        S.steamDirectVerifying.has(progress.appId) &&
        !S.steamDirectInstalling.has(progress.appId)
      ) {
        const statusEl = document.querySelector<HTMLElement>(
          `[data-steam-direct-status="${progress.appId}"]`,
        );
        if (statusEl) {
          statusEl.textContent = steamDirectRowMeta(progress);
          statusEl.title = progress.file || "";
        }
        return;
      }
      // Ignore a late progress tick that arrives after done/failed/repair
      // cleared the row; it must not recreate a ghost download card.
      if (
        !S.steamDirectInstalling.has(progress.appId) &&
        !S.steamDirectVerifying.has(progress.appId)
      ) {
        return;
      }
      noteDownloadActivity();
      const wasActive = S.steamDirectInstalling.has(progress.appId);
      S.steamDirectInstalling.add(progress.appId);
      S.steamDirectProgress[progress.appId] = progress;
      const pct = progress.totalBytes > 0
        ? Math.min(100, Math.round((progress.doneBytes / progress.totalBytes) * 100))
        : 0;
      const row = findSteamDirectRow(progress.appId);
      if (row) {
        if (!S.steamDirectApps[progress.appId]) {
          S.steamDirectApps[progress.appId] = { appName: row.key, title: row.title };
        }
        row.downloading = true;
        row.bytesDownloaded = progress.doneBytes;
        row.bytesToDownload = progress.totalBytes;
        const mapped = S.allGamesMap.get(row.key);
        if (mapped && mapped !== row) {
          mapped.downloading = true;
          mapped.bytesDownloaded = progress.doneBytes;
          mapped.bytesToDownload = progress.totalBytes;
        }
        if (S.view === "library") patchLibraryCardDom(row.key);
      }
      const directKey = `steam::${progress.appId}`;
      if (S.currentModalAppName === directKey && !patchGameDownloadButton(directKey, pct)) {
        // The page was open before the transfer started: rebuild its action
        // row once so Install becomes Downloading, then patch the label.
        repaintGameActions(directKey);
      }
      if (!wasActive) updateBadge("full");
      for (const selector of [
        `[data-steam-direct-bar="${progress.appId}"]`,
        `[data-steam-direct-page-bar="${progress.appId}"]`,
      ]) {
        const bar = document.querySelector<HTMLElement>(selector);
        if (bar) bar.style.width = `${pct}%`;
      }
      const metaEl = document.querySelector<HTMLElement>(
        `[data-steam-direct-meta="${progress.appId}"]`,
      );
      if (metaEl) {
        metaEl.textContent = steamDirectRowMeta(progress);
        metaEl.title = progress.file || "";
      }
      const pageRow = document.querySelector(
        `[data-steam-direct-page-bar="${progress.appId}"]`,
      );
      if (!wasActive || (S.view === "downloads" && !pageRow)) {
        hooks.scheduleRender();
      }
    });

    listenLater<SteamDirectSummary>("steam-direct-done", (event) => {
      const summary = event.payload;
      noteDownloadFinished();
      const row = findSteamDirectRow(summary.appId);
      S.steamDirectInstalling.delete(summary.appId);
      S.steamDirectVerifying.delete(summary.appId);
      S.steamDirectNeedsRepair.delete(summary.appId);
      S.steamDirectPauseRequested.delete(summary.appId);
      S.steamDirectCleanupRequested.delete(summary.appId);
      delete S.steamDirectProgress[summary.appId];
      delete S.steamDirectApps[summary.appId];
      delete S.steamDirectJobMeta[summary.appId];
      delete S.steamDirectPaused[summary.appId];
      persistSteamDirectPaused();
      clearSteamDirectUpdate(summary.appId);
      if (row) {
        row.downloading = false;
        row.updateAvailable = false;
        row.installed = true;
        if (summary.installDir) row.installPath = summary.installDir;
        const mapped = S.allGamesMap.get(row.key);
        if (mapped && mapped !== row) {
          mapped.downloading = false;
          mapped.updateAvailable = false;
          mapped.installed = true;
          if (summary.installDir) mapped.installPath = summary.installDir;
        }
        pushRecentInstall(row.key, summary.bytes);
      }
      if (S.currentModalAppName === `steam::${summary.appId}`) {
        repaintGameActions(`steam::${summary.appId}`);
      }
      updateBadge("full");
      const verb = summary.mode === "update"
        ? t("steamDirect.updated")
        : summary.mode === "repair"
          ? t("steamDirect.repaired")
          : t("common.installed");
      toast(`${summary.name || t("common.installed")} — ${verb}`, "ok");
      void refreshSteamInstalled()
        .then(() => checkAndPollSteamDownloads())
        .catch(() => {});
      hooks.scheduleRender();
    });

    listenLater<{ appId: string; error: string }>("steam-direct-failed", (event) => {
      const failure = event.payload;
      const wasPause = S.steamDirectPauseRequested.delete(failure.appId);
      const cleanupRequested = S.steamDirectCleanupRequested.delete(failure.appId);
      noteDownloadInterrupted();
      const row = findSteamDirectRow(failure.appId);
      const meta = S.steamDirectJobMeta[failure.appId];
      const progress = S.steamDirectProgress[failure.appId];
      S.steamDirectInstalling.delete(failure.appId);
      S.steamDirectVerifying.delete(failure.appId);
      delete S.steamDirectProgress[failure.appId];
      delete S.steamDirectApps[failure.appId];
      delete S.steamDirectJobMeta[failure.appId];
      if (wasPause) {
        // The job is fully stopped now; store the paused entry from the job's
        // own metadata so Resume can run it again after this event returns.
        S.steamDirectPaused[failure.appId] = {
          appId: failure.appId,
          appName: meta?.appName || `steam::${failure.appId}`,
          title: meta?.title || row?.title || failure.appId,
          steamId: S.steamAuth?.steamId || S.steamDirectStatus?.auth.steamId || "",
          library: meta?.library ?? null,
          language: meta?.language ?? null,
          plan: meta?.plan ?? null,
          doneBytes: progress?.doneBytes ?? 0,
          totalBytes: progress?.totalBytes ?? 0,
        };
        persistSteamDirectPaused();
        if (row) {
          row.downloading = false;
          const mapped = S.allGamesMap.get(row.key);
          if (mapped && mapped !== row) mapped.downloading = false;
          if (S.view === "library") patchLibraryCardDom(row.key);
        }
        if (S.currentModalAppName === `steam::${failure.appId}`) {
          repaintGameActions(`steam::${failure.appId}`);
        }
        updateBadge("full");
        toast(t("steamDirect.paused"), "");
        hooks.scheduleRender();
        return;
      }
      // A failed resume keeps its paused entry so the user can retry after
      // fixing the cause (network, Steam reopened); a plain failure has none.
      const pausedEntry = S.steamDirectPaused[failure.appId];
      if (pausedEntry) {
        // A failed resume can fail before any progress tick. A zeroed initial
        // progress snapshot must not erase the saved pause offset.
        if (progress && progress.doneBytes > 0) {
          pausedEntry.doneBytes = progress.doneBytes;
        }
        if (progress && progress.totalBytes > 0) {
          pausedEntry.totalBytes = progress.totalBytes;
        }
        persistSteamDirectPaused();
      }
      if (row) {
        row.downloading = false;
        const mapped = S.allGamesMap.get(row.key);
        if (mapped && mapped !== row) mapped.downloading = false;
        if (S.view === "library") patchLibraryCardDom(row.key);
      }
      if (S.currentModalAppName === `steam::${failure.appId}`) {
        repaintGameActions(`steam::${failure.appId}`);
      }
      // Re-read the manifest now that the direct job stopped: a failed update
      // must show its Update action again instead of leaving the card empty.
      void refreshSteamInstalled()
        .then(() => checkAndPollSteamDownloads())
        .catch(() => {});
      updateBadge("full");
      const cancelled = failure.error.includes("cancelled") || failure.error.includes("dl.cancelled");
      if (cleanupRequested) {
        void steamDirectCleanupPartial(
          failure.appId,
          meta?.library ?? null,
          meta?.plan?.installDir ?? null,
        ).catch(() => {
          // Best effort: a locked leftover can be cleaned from the next cancel attempt.
        });
      }
      toast(
        cancelled ? t("dl.cancelled") : localizeMessage(failure.error),
        cancelled ? "" : "err",
      );
      hooks.scheduleRender();
    });

    // The install dialog paints from the PICS plan first; the manifest probe
    // appends its warnings and, for an installed update, replaces the full
    // depot download size with the delta the new manifest actually needs.
    listenLater<{ appId: string; warnings: string[]; downloadBytes?: number | null }>(
      "steam-direct-plan-warnings",
      (event) => {
        const plan = S.steamDirectPlan;
        if (!plan || plan.appId !== event.payload.appId) return;
        const merged = [...plan.warnings];
        for (const warning of event.payload.warnings ?? []) {
          if (!merged.includes(warning)) merged.push(warning);
        }
        const hasSize = typeof event.payload.downloadBytes === "number";
        const downloadBytes = event.payload.downloadBytes ?? plan.downloadBytes;
        const sizeChanged =
          hasSize &&
          plan.installed &&
          plan.updateAvailable &&
          plan.downloadBytes !== downloadBytes;
        if (merged.length === plan.warnings.length && !sizeChanged) return;
        S.steamDirectPlan = {
          ...plan,
          warnings: merged,
          downloadBytes: sizeChanged ? downloadBytes : plan.downloadBytes,
        };
        if (sizeChanged) S.installDialogDownloadSize = downloadBytes;
        if (S.installDialogAppName === `steam::${plan.appId}`) renderInstallDialog();
      },
    );

    // A transfer can spend minutes in Legendary's analysis or finalization
    // phase with no percentage. The phase event keeps the card honest.
    listenLater<{ id: string; phase: "starting" | "downloading" | "finishing" }>(
      "download-phase",
      (event) => {
        const metrics = dlMetricsOf(event.payload.id);
        if (!metrics) return;
        metrics.phase = event.payload.phase;
        if (S.view === "downloads") {
          if (S.activeDlMetrics?.id === metrics.id) render();
          else applyDlDomUpdate(metrics.id);
        } else if (S.view === "library") {
          patchLibraryCardDom(metrics.id);
        }
      },
    );
    listenLater<DlProgressEvent>("download-progress", (event) => {
      const { id, progress, done, speed, speedBytes, diskSpeed, diskBytes, eta, downloadedBytes, totalBytes } = event.payload;
      noteDownloadActivity();
      // The transfer is live again, so its paused row must not stay behind.
      S.epicResumable.delete(id);
      if (id.startsWith("gog::") && done) S.gogDlPaused = false;
      if (id.startsWith("gog::") && progress === 0 && !done) S.gogDlPaused = false;
      const title = libraryItemOf(id)?.title ?? S.epicSummariesMap.get(id)?.title ?? id;
      const now = performance.now();
      const sampleBytes = downloadedBytes ?? (
        totalBytes && totalBytes > 0
          ? Math.round(totalBytes * Math.max(0, Math.min(100, progress)) / 100)
          : null
      );
      // A missing or zero sample must not wipe the last real rate. Legendary
      // often repeats the same byte total between speed lines. Samples are
      // tracked per id so interleaved store events cannot fake a speed. GOG's
      // written-byte progress is the rate that matches its total and ETA.
      const fromGog = id.startsWith("gog::");
      const measuredSpeedBytes = sampleDlSpeed(
        lastDlSamples,
        id,
        sampleBytes,
        now,
        speedBytes ?? 0,
        fromGog,
      );
      const freshNet = measuredSpeedBytes > 0;
      let nextEta = eta;
      if (fromGog && measuredSpeedBytes > 0 && (totalBytes ?? 0) > (downloadedBytes ?? 0)) {
        nextEta = fmtEta(((totalBytes ?? 0) - (downloadedBytes ?? 0)) / measuredSpeedBytes);
      } else if (fromGog) {
        // Speed and disk lines repeat the same byte count; keep the ETA
        // computed from the last real progress step instead of gogdl's
        // start-to-now average.
        nextEta = dlMetricsOf(id)?.eta ?? eta;
      }
      const measuredDiskBytes = Math.min(diskBytes ?? 0, 1024 * 1024 * 1024);
      const freshDisk = measuredDiskBytes > 0;
      if (!done) startSpeedChartTimer();

      if (!done) {
        // The first line is often 0% while the CLI reads manifests; say
        // "Starting…" instead of "Downloading" until bytes actually move.
        const phase = progress >= 99.9 ? "finishing" : progress <= 0 ? "starting" : "downloading";
        const cur = S.downloads.get(id);
        const wasDownloading = Boolean(cur && !cur.done);
        if (cur) cur.progress = progress;
        else S.downloads.set(id, { progress, done: false, title });

        // Each store keeps its own metrics entry, so a progress line from a
        // second store only updates that store's row and never replaces the
        // featured card's numbers.
        const existing = dlMetricsOf(id);
        const created = !existing || existing.done;
        if (created) {
          beginDlTransfer({
            id,
            title,
            progress,
            done: false,
            speed: speed ?? "—",
            speedBytes: measuredSpeedBytes,
            diskSpeed: diskSpeed ?? "—",
            diskBytes: freshDisk ? measuredDiskBytes : 0,
            eta: nextEta ?? t("common.calculating"),
            downloadedBytes: downloadedBytes ?? 0,
            totalBytes: totalBytes ?? 0,
            phase,
          });
        } else {
          existing.phase = phase;
          existing.progress = progress;
          if (title && title !== id) existing.title = title;
          if (speed) existing.speed = speed;
          if (freshNet) existing.speedBytes = measuredSpeedBytes;
          if (diskSpeed) existing.diskSpeed = diskSpeed;
          if (freshDisk) existing.diskBytes = measuredDiskBytes;
          if (nextEta) existing.eta = nextEta;
          if (downloadedBytes) existing.downloadedBytes = downloadedBytes;
          if (totalBytes) existing.totalBytes = totalBytes;
        }
        // A newly started transfer (e.g. from another store while this page is
        // open) has no mounted row yet; one batched render adds it. Later
        // progress lines only patch the existing nodes.
        if (created && S.view === "downloads"
          && !document.querySelector(`[data-dl-hero-id="${id}"], [data-dl-active-row="${id}"]`)) {
          hooks.scheduleRender();
        }
        // The first progress line is what turns an Install/Update button into
        // Downloading; later lines only patch the percentage. GOG (and any
        // store that relies on this event alone) never pre-sets S.downloads
        // before the backend answers.
        if (!wasDownloading) {
          // Starting excludes a pending update from the badge's update count;
          // refresh the full badge once at the transition, not per tick.
          updateBadge("full");
          if (S.view === "library") patchLibraryCardDom(id);
          if (S.currentModalAppName === id) repaintGameActions(id);
        }
        // The one-second speed sampler owns the chart ring. Progress lines
        // arrive up to four times a second; pushing here advanced the "60 s"
        // window four times too fast and skewed the peak.
        // All DOM writes are batched to one rAF so bursty progress events never
        // cause repeated DOM writes to the sidebar counter and download bars.
        scheduleDlDomUpdate(id);
        return;
      }

      // Download completed
      S.downloads.set(id, { progress: 100, done: true, title });
      // The Completed row shows what this transfer moved: an update downloads a
      // fraction of the install, so the folder size would be misleading. Prefer
      // the bytes actually downloaded; the total is only a fallback.
      const finished = dlMetricsOf(id) ?? null;
      const movedBytes = finished
        ? (finished.downloadedBytes > 0 ? finished.downloadedBytes : finished.totalBytes)
        : 0;
      pushRecentInstall(id, movedBytes);
      lastDlSamples.delete(id);
      pushNotification({ kind: "download", title: t("notif.downloadDone", { title }), appName: id });
      noteDownloadFinished();
      // Per-install shortcut request from the install dialog (deferred until the
      // game files actually exist).
      if (S.pendingShortcutApps.has(id)) {
        S.pendingShortcutApps.delete(id);
        void epicCreateDesktopShortcut(id)
          .then(() => pushNotification({ kind: "info", title: t("manage.shortcutCreated", { a1: title }), appName: id }))
          .catch(() => pushNotification({ kind: "error", title: t("manage.shortcutFailed", { msg: title }) }));
      }
      // Drops this transfer; a still-running store transfer takes over the
      // featured card and keeps its chart ticking.
      endDlTransfer(id);
      if (liveDlTransfers().length > 0) {
        startSpeedChartTimer();
      } else {
        S.speedHistory.fill(0);
        S.diskHistory.fill(0);
        stopSpeedChartTimer();
      }
      updateBadge();
      const repaintGamePage = () => {
        if (S.currentModalAppName === id) repaintGameActions(id);
      };
      void epicGetQueue().then((q) => {
        applyEpicQueueSnapshot(q);
        if (S.view === "downloads") render();
        else if (S.view === "library") patchLibraryCardDom(id);
      }).catch(() => {
        if (S.view === "downloads") render();
        else if (S.view === "library") patchLibraryCardDom(id);
      });
      if (id.startsWith("gog::")) {
        const cleanId = id.slice(5);
        const item = S.gogSummariesMap.get(cleanId) || S.gogSummariesMap.get(id);
        if (item) {
          item.installed = true;
          // The update is gone: leaving the flag set kept the game in the
          // Updates list, where its button started the install again.
          item.updateAvailable = false;
          S.gogUpdates.delete(id);
          rebuildAllGamesMap();
          if (S.view === "library") patchLibraryCardDom(id);
          repaintGamePage();
        }
        // The installed record now has the real folder and version. Re-read the
        // local cache so Open Folder and the game page do not wait for a restart.
        void gogCachedLibrary()
          .then((cached) => {
            const fresh = cached.games.find((g) => g.game_id === cleanId);
            const current = S.gogSummariesMap.get(cleanId);
            if (!fresh || !current) return;
            current.installed = true;
            current.installPath = fresh.install_path ?? current.installPath;
            if (fresh.version) {
              current.version = fresh.version;
              current.installedVersion = fresh.version;
            }
            if (fresh.install_size > 0) current.installSize = fresh.install_size;
            rebuildAllGamesMap();
            if (S.view === "library") patchLibraryCardDom(id);
            if (S.currentModalAppName === id) openEpicModal(id, false);
          })
          .catch(() => {});
        // Re-read the build ids so a following update (or a rollback) shows up.
        void refreshGogUpdates(true);
        void advanceGogQueue();
      } else {
        // DLC app names are not in the summary map (summarize filters DLCs out),
        // so a `summaryOf` gate skipped the installed refresh after every DLC
        // finished. Drop the parent's cached DLC rows too: they still say
        // "not installed" until the tab reads the record again.
        for (const [parent, res] of S.dlcCache) {
          if (res.dlcs.some((dlc) => dlc.appId === id)) {
            S.dlcCache.delete(parent);
            break;
          }
        }
        void refreshEpicInstalled().then(() => {
          if (S.view === "library") patchLibraryCardDom(id);
          if (S.currentModalAppName === id) repaintGameActions(id);
        });
      }
    });
    listenLater<{ id: string }>("download-paused", (event) => {
      const pausedId = event.payload.id;
      noteDownloadInterrupted();
      if (pausedId.startsWith("gog::")) S.gogDlPaused = true;
      // A replaced transfer pauses so the game the player asked for can start.
      // Its late event must not mark the new active download as paused.
      else if (!S.dlQueueStatus.active || S.dlQueueStatus.active === pausedId) {
        S.dlQueueStatus.isPaused = true;
        // Legendary releases the slot as it pauses; keeping the old id as
        // active would make later queue snapshots hide the real running game.
        if (S.dlQueueStatus.active === pausedId) S.dlQueueStatus.active = null;
      }
      lastDlSamples.delete(pausedId);
      // Only the paused transfer loses its speed; a GOG pause must not blank
      // the numbers of an Epic download that is still running.
      const pausedMetrics = dlMetricsOf(pausedId);
      if (pausedMetrics) {
        pausedMetrics.speedBytes = 0;
        pausedMetrics.diskBytes = 0;
      }
      if (S.view === "downloads") render();
    });
    listenLater<{ id: string }>("download-resumed", (event) => {
      const resumedId = event.payload.id;
      if (resumedId.startsWith("gog::")) S.gogDlPaused = false;
      else S.dlQueueStatus.isPaused = false;
      S.epicResumable.delete(resumedId);
      noteDownloadActivity();
      startSpeedChartTimer();
      if (S.view === "downloads") render();
      else if (S.view === "library") patchLibraryCardDom(resumedId);
    });
    listenLater<DownloadFailedEvent>("download-failed", (event) => {
      const failedId = event.payload.id;
      noteDownloadInterrupted();
      if (failedId.startsWith("gog::")) S.gogDlPaused = false;
      if (failedId.startsWith("amazon::")) S.amazonProgress.delete(failedId);
      S.downloads.delete(failedId);
      endDlTransfer(failedId);
      lastDlSamples.delete(failedId);
      // Another store's transfer may still be running: only clear the chart
      // when nothing live remains to take over the featured card.
      if (liveDlTransfers().length > 0) {
        startSpeedChartTimer();
      } else {
        S.speedHistory.fill(0);
        S.diskHistory.fill(0);
        stopSpeedChartTimer();
      }
      updateBadge();
      if (S.currentModalAppName === failedId) repaintGameActions(failedId);
      const failTitle = libraryItemOf(failedId)?.title ?? summaryOf(failedId)?.title ?? failedId;
      pushNotification({
        kind: "error",
        title: t("notif.downloadFailed", { title: failTitle }),
        body: localizeMessage(event.payload.message),
        appName: failedId,
      });
      toast(t("dl.downloadFailed", { msg: localizeMessage(event.payload.message) }), "err");
      // The queue snapshot must land before the resumable list is reloaded:
      // the list skips whatever the snapshot still names as active or queued.
      const refreshResumables = () => {
        if (S.view === "downloads") render();
        else if (S.view === "library") patchLibraryCardDom(failedId);
      };
      void epicGetQueue()
        .then((q) => {
          const released = applyEpicQueueSnapshot(q);
          if (released.includes(failedId)) return;
          return loadEpicResumableDownloads();
        })
        .catch(() => {
          // The failed transfer released the backend slot; do not let a stale
          // active id keep its saved partial row hidden when the refresh fails.
          if (S.dlQueueStatus.active === failedId) S.dlQueueStatus.active = null;
          S.dlQueueStatus.queue = S.dlQueueStatus.queue.filter((id) => id !== failedId);
          return loadEpicResumableDownloads();
        })
        .finally(refreshResumables);
      // A failure can land after the install record was written (a post-install
      // error); re-read it so the card reflects what is on disk.
      if (!failedId.includes("::") && summaryOf(failedId)) {
        void refreshEpicInstalled().then(() => {
          if (S.view === "library") patchLibraryCardDom(failedId);
          if (S.currentModalAppName === failedId) repaintGameActions(failedId);
        });
      }
      if (failedId.startsWith("gog::")) void advanceGogQueue();
    });
    listenLater<DownloadCancelledEvent>("download-cancelled", (event) => {
      const cancelledId = event.payload.id;
      noteDownloadInterrupted();
      if (cancelledId.startsWith("gog::")) S.gogDlPaused = false;
      // The Amazon map also locks account changes; a cancelled install must
      // release it or the sign-in screen stays blocked.
      if (cancelledId.startsWith("amazon::")) S.amazonProgress.delete(cancelledId);
      S.downloads.delete(cancelledId);
      S.epicResumable.delete(cancelledId);
      endDlTransfer(cancelledId);
      lastDlSamples.delete(cancelledId);
      if (liveDlTransfers().length > 0) {
        startSpeedChartTimer();
      } else {
        S.speedHistory.fill(0);
        S.diskHistory.fill(0);
        stopSpeedChartTimer();
      }
      updateBadge();
      if (S.currentModalAppName === cancelledId) repaintGameActions(cancelledId);
      toast(t("dl.cancelled"), "");
      if (cancelledId.startsWith("gog::")) void advanceGogQueue();
      void epicGetQueue()
        .then((q) => {
          applyEpicQueueSnapshot(q);
          if (!cancelledId.includes("::")) void loadEpicResumableDownloads();
          if (S.view === "downloads") render();
          else if (S.view === "library") patchLibraryCardDom(cancelledId);
        })
        .catch(() => {
          if (S.dlQueueStatus.active === cancelledId) S.dlQueueStatus.active = null;
          S.dlQueueStatus.queue = S.dlQueueStatus.queue.filter((id) => id !== cancelledId);
          if (!cancelledId.includes("::")) void loadEpicResumableDownloads();
          if (S.view === "downloads") render();
          else if (S.view === "library") patchLibraryCardDom(cancelledId);
        });
    });
    // Speed chart timer runs on-demand only during active downloads
    window.addEventListener("resize", () => {
      if (S.view === "downloads") drawSpeedCanvas();
    });
    listenLater<VerifyProgressEvent>("verify-progress", (event) => {
      const { id, current, total, percent, speed, detail } = event.payload;
      // Nile reports verified/needed bytes. While nothing has been repaired yet
      // (the normal case) the bar would sit at 0%, so say what is happening.
      const shown = id.startsWith("amazon::") && total > 0
        ? current > 0
          ? `${fmtBytes(current)} / ${fmtBytes(total)}`
          : t("manage.verifying")
        : detail;
      updateVerifyProgressInPlace(id, current, total, percent, speed, shown);
    });
    listenLater<VerifyCompleteEvent>("verify-complete", (event) => {
      const { id, success, message } = event.payload;
      resetVerifyInPlace(id);
      if (success) {
        toast(t("verify.success"), "ok");
      } else {
        toast(t("verify.failed", { msg: localizeMessage(message) }), "err");
      }
      // A verify owns the store's slot until it ends; wake anything queued
      // behind it now that the store can start its next install.
      if (id.startsWith("gog::")) {
        void advanceGogQueue().finally(() => updateBadge("full"));
      } else if (id.startsWith("amazon::")) {
        void drainAmazonQueue();
      }
    });

    listenLater<ArchiveProgress>("archive-progress", (event) => {
      if (event.payload) onArchiveProgress(event.payload);
    });

    listenLater<XtoolProgress>("xtool-progress", (event) => {
      if (event.payload) onXtoolProgress(event.payload);
    });

    listenLater<MoveGameProgress>("move-progress", (event) => {
      const payload = event.payload;
      if (!payload || !S.activeMoveModalAppName) return;
      if (payload.id === S.activeMoveModalAppName) {
        S.activeMoveProgress = payload;
        if (S.isMovingGame) {
          updateMoveProgressInPlace(payload);
        }
      }
    });
    listenLater<{ id?: string; success: boolean; newPath?: string; new_path?: string; message?: string }>(
      "move-complete",
      (event) => {
        const payload = event.payload;
        if (!payload) return;
        if (payload.success && payload.id) {
          const np = payload.newPath || payload.new_path;
          if (np) {
            applyMovedGamePath(payload.id, np);
          }
        } else if (!payload.success && S.isMovingGame) {
          toast(t("move.failed", { msg: payload.message ? localizeMessage(payload.message) : t("common.error") }), "err");
          S.isMovingGame = false;
          renderMoveGameModalFrame();
        }
      }
    );

    listenLater<{ appName?: string; title?: string; slug?: string }>(
      "efxlve-open-game-from-store",
      (event) => {
        const { appName, title, slug } = event.payload;
        setView("library");
        render();

        let targetApp = appName;
        if (!targetApp && (slug || title)) {
          const normTitle = (title || "").toLowerCase().replace(/[^a-z0-9]/g, "");
          const match = S.epicSummaries.find((s) => {
            if (slug && toEpicSlug(s.title) === slug.toLowerCase()) return true;
            if (title && s.title.toLowerCase() === title.toLowerCase()) return true;
            if (normTitle && s.title.toLowerCase().replace(/[^a-z0-9]/g, "") === normTitle) return true;
            return false;
          });
          if (match) targetApp = match.appName;
        }

        if (targetApp) {
          openEpicModal(targetApp);
        } else if (title || slug) {
          const q = title || slug || "";
          S.query = q;
          render();
        }
      },
    );

    // A layered launch spends a few seconds creating its prefix; keep the
    // "Launching…" toast alive and show the elapsed time there.
    listenLater<{ appName: string; phase: string; elapsedSeconds: number }>(
      "compat-prefix-progress",
      (event) => {
        const { appName, phase, elapsedSeconds } = event.payload;
        if (phase === "starting" || phase === "running") {
          updateLaunchStatus(
            appName,
            t("compat.prefixPreparing", { seconds: elapsedSeconds }),
          );
        } else if (phase === "done" || phase === "error") {
          updateLaunchStatus(appName, t("dl.launching"));
        }
      },
    );

    listenLater<GameStatusEvent>("game-status", (event) => {
      const { id, running, initial, sessionSeconds, totalSeconds, sessionCount, lastPlayed, lastPlayedTimestamp } = event.payload;
      const sum = summaryOf(id);
      const title = sum?.title || id;
      const bootQuiet = Date.now() - GAME_WATCH_BOOT_AT < GAME_WATCH_BOOT_GRACE_MS;

      if (running) {
        // Every store and custom title gets its unlock watcher whether the
        // launcher, the store client or the running poll reported it. This sits
        // before the duplicate guard: later reports for the same session return
        // early.
        watchSteamAchievements(id);
        startStoreAchievementSession(id);
        // Two watchers can see the same game (Steam's flag and the process
        // watch); only the first report announces and acts.
        if (S.runningGames.has(id)) return;
        S.runningGames.add(id);
        clearLaunchStatus(id);
        // The backend needs every running title, not only a fresh start: a game
        // that opted out must stop the overlay for its whole session, and an
        // allowed one keeps the panel armed.
        const overlayBlocked = overlayDisabledFor(id, title);
        void invoke("overlay_set_active_game", {
          appName: id,
          title,
          disabled: overlayBlocked,
          installPath: sum?.installPath || "",
          allowAntiCheat: overlayAntiCheatOverride(id, title),
          allowAchievementNotifications: achGameNotificationsEnabled(id, title),
        }).catch(() => {});
        // A game that was already open before the launcher booted is not a
        // fresh start: show its Running state, but do not toast, flash the
        // overlay, or minimize the window the user just opened.
        if (!initial && !bootQuiet) {
          // Point at the Shift+Tab overlay once per install, unless the overlay
          // is off globally or the user opted this game out. Repeating the same
          // five-second card on every launch was noise, not a hint.
          if (
            localStorage.getItem(OVERLAY_ENABLED_KEY) !== "false" &&
            localStorage.getItem(OVERLAY_HINT_SEEN_KEY) !== "true" &&
            S.achievementNotificationOptions.overlay !== false &&
            !overlayBlocked
          ) {
            try {
              localStorage.setItem(OVERLAY_HINT_SEEN_KEY, "true");
            } catch {
              /* private mode */
            }
            void invoke("overlay_flash_hint", {
              title: t("overlay.enabledTitle", { key: overlayHotkeyLabel() }),
              body: t("overlay.startHint", { key: overlayHotkeyLabel() }),
            }).catch(() => {});
          }
          // Opt-in: get the launcher out of the way when a game starts. Full
          // Screen Mode is a couch UI and stays where it is.
          if (S.minimizeOnGame && !S.isFullscreen) {
            void appMinimize().catch(() => {});
          }
        }
        // Opt-in: pause every running launcher-owned download while a game is
        // running so it does not steal bandwidth/disk from gameplay. Covers
        // Epic and GOG slots (Nile has no pause) and never touches a pause the
        // user asked for.
        if (S.pauseOnPlay && S.autoPausedDl.length === 0) {
          for (const live of liveDlTransfers()) {
            if (live.id.startsWith("amazon::")) continue;
            const isGog = live.id.startsWith("gog::");
            if (isGog ? S.gogDlPaused : S.dlQueueStatus.isPaused) continue;
            void (isGog ? gogPauseDownload(live.id) : epicPauseDownload(live.id))
              .then(() => {
                if (!S.autoPausedDl.includes(live.id)) S.autoPausedDl.push(live.id);
                if (isGog) S.gogDlPaused = true;
                else S.dlQueueStatus.isPaused = true;
              })
              .catch(() => {});
          }
        }
        // Recently played covers games started outside the launcher too.
        pushRecent(id);
        // The hero's state chip ("Online") is part of the meta line, which is
        // painted once: without this it would keep saying "Installed" while the
        // game is running.
        if (sum && S.currentModalAppName === id) paintGameMeta(sum);
        if (S.currentModalAppName === id) refreshGameActionUi(id);
        hooks.scheduleRender();
      } else {
        unwatchSteamAchievements(id);
        // The session may have unlocked achievements; refetch before the
        // duplicate-event guard, because a manual stop already cleared the flag
        // and its watcher event would otherwise return early.
        refreshAchievementsAfterSession(id, sessionSeconds);
        // A manual Stop clears the running flag before its game-status event
        // arrives, so the auto-paused download must resume before the duplicate
        // guard. Clearing the marker first keeps a repeated event from resuming
        // the transfer twice.
        const wasRunning = S.runningGames.delete(id);
        if (S.autoPausedDl.length > 0 && S.runningGames.size === 0) {
          const resumeIds = S.autoPausedDl;
          S.autoPausedDl = [];
          for (const resumeId of resumeIds) {
            const isGog = resumeId.startsWith("gog::");
            const stillPaused = isGog ? S.gogDlPaused : S.dlQueueStatus.isPaused;
            // A transfer that finished or was replaced while the game ran must
            // not toggle the pause flag of whatever now owns that store slot.
            const stillLive = liveDlTransfers().some((metrics) => metrics.id === resumeId);
            if (!stillPaused || !stillLive) continue;
            void (isGog ? gogResumeDownload(resumeId) : epicResumeDownload(resumeId))
              .then(() => {
                if (isGog) S.gogDlPaused = false;
                else S.dlQueueStatus.isPaused = false;
              })
              .catch(() => {});
          }
        }
        // A duplicate stop event must not toast again.
        if (!wasRunning) return;
        // Opt-in: bring the launcher back after a game closes. Off by default
        // so a minimized launcher stays in the taskbar.
        if (S.restoreOnGameExit) {
          void appRestoreWindow().catch(() => {});
        }
        if (sum && S.currentModalAppName === id) paintGameMeta(sum);
        if (S.currentModalAppName === id) refreshGameActionUi(id);
        void invoke("overlay_clear_active_game", { appName: id }).catch(() => {});
        // A second title may still be running. Keep the overlay armed for it
        // instead of leaving the service contextless until the next start event.
        const remainingGame = [...S.runningGames].pop();
        if (remainingGame) {
          const nextSummary = summaryOf(remainingGame);
          const nextTitle = nextSummary?.title || remainingGame;
          void invoke("overlay_set_active_game", {
            appName: remainingGame,
            title: nextTitle,
            disabled: overlayDisabledFor(remainingGame, nextTitle),
            installPath: nextSummary?.installPath || "",
            allowAntiCheat: overlayAntiCheatOverride(remainingGame, nextTitle),
            allowAchievementNotifications: achGameNotificationsEnabled(
              remainingGame,
              nextTitle,
            ),
          }).catch(() => {});
        }
        if (totalSeconds !== undefined) {
          // The local counter only knows the sessions this launcher started.
          // Replacing the map with it would drop a 300h game to 1h, so the
          // shown value is the higher of the two (Epic's hours never shrink).
          const shownSeconds = S.playtimeMap.get(id)?.total_seconds ?? 0;
          // Keep the daily history in step without a disk round trip: the
          // backend already wrote the same span, and a later reload replaces
          // this copy with the stored one.
          const sessions = [...(S.playtimeMap.get(id)?.sessions ?? [])];
          if (sessionSeconds && sessionSeconds > 0) {
            const endedAt = lastPlayedTimestamp && lastPlayedTimestamp > 0
              ? lastPlayedTimestamp
              : Math.floor(Date.now() / 1000);
            sessions.push({
              started_at: Math.max(0, endedAt - sessionSeconds),
              seconds: sessionSeconds,
            });
            if (sessions.length > 2000) sessions.splice(0, sessions.length - 2000);
          }
          S.playtimeMap.set(id, {
            total_seconds: Math.max(totalSeconds, shownSeconds),
            session_count: sessionCount || 1,
            last_played: lastPlayed,
            last_played_timestamp: lastPlayedTimestamp,
            sessions,
          });
          // Playtime feeds the library sort, card meta and programme facts.
          S.libraryDataRev++;
          // Pull Epic's fresh total now; max() keeps it safe if Epic lags behind.
          // GOG and Steam hours come from their own local sources below/at boot.
          if (!id.startsWith("gog::") && !id.startsWith("steam::")) void syncEpicServerPlaytimes(true);
          // GOG hours live in Galaxy's local database (read-only import).
          if (id.startsWith("gog::")) void syncGogPlaytime();
        }
        toast(
          sessionSeconds
            ? t("status.closedSession", { title, time: fmtPlaytime(sessionSeconds) })
            : t("status.closed", { title }),
          "",
        );
        // Opt-in: back up local saves when the game closes. The Rust launch
        // watcher owns both local and cloud auto-sync for Epic keys; other
        // stores report their exit here. `SaveIfChanged` keeps an unchanged
        // save from adding a duplicate archive (and a duplicate upload).
        const closedSummary = summaryOf(id);
        const closedInstalled = Boolean(closedSummary?.installed);
        const cloudSettings = S.cloudBackupSettings;
        const rustOwnsExit = !id.includes("::") && Boolean(cloudSettings?.autoSyncOnGameExit);
        const localAuto = S.autoBackupOnExit && closedInstalled && !rustOwnsExit;
        const cloudAuto = Boolean(
          cloudSettings?.enabled &&
            cloudSettings.provider !== "none" &&
            cloudSettings.autoSyncOnGameExit &&
            closedInstalled &&
            id.includes("::"),
        );
        if (localAuto || cloudAuto) {
          void epicBackupSaveIfChanged(id)
            .then((info) => {
              if (!info) return;
              invalidateBackupsPage();
              if (S.view === "settings") render();
              if (localAuto) notifyLocalBackupDone(id);
              if (cloudAuto) void uploadGameCloudAction(id, info.id);
            })
            .catch((err) => {
              const msg = String(err);
              // No recorded save folder is not a failed cloud sync.
              if (msg.includes("backup.noSaveDir") || msg.includes("backup.saveDirMissing")) {
                return;
              }
              if (localAuto) notifyLocalBackupFailed(id, msg);
              else notifyCloudUploadFailed(id, msg);
            });
        }
      }

      // The action row is repainted by refreshGameActionUi above: the game page
      // draws Stop for a running title and the library patches its own cards.

      if (S.view === "library") {
        patchLibraryCardDom(id);
      }

      if (S.currentModalAppName === id && (S.activeDrawerTab === "overview" || S.activeDrawerTab === "manage")) {
        openEpicModal(id, false);
      }
    });

    // The Media Studio scan decodes a thumbnail per capture; the page shows how
    // far along it is instead of an empty grid. The id tells the page which of
    // its scans the event belongs to.
    listenLater<{ scanId: number; phase: string; done: number; total: number }>(
      "media-scan-progress",
      (event) => {
        const { scanId, phase, done, total } = event.payload;
        setMediaScanProgress(scanId, phase, done, total);
      },
    );

    listenLater<{ id: string; count: number }>("screenshots-updated", (event) => {
      const { id, count } = event.payload;
      if (count > 0) {
        if (ssNotifyOn()) toast(t("ss.newCaptures", { count }), "ok");
        const s = summaryOf(id);
        const title = s ? s.title : id;
        void fetchAndRenderScreenshots(id, title, true);
      }
    });

    listenLater<{ id: string; title: string }>(
      "screenshot-shutter",
      (event) => {
        if (ssSoundOn()) playScreenshotShutterSound();
        const sum = summaryOf(event.payload.id);
        const title = sum?.title || event.payload.title || t("common.game");
        if (ssNotifyOn()) toast(t("ss.capturingTitle", { title }), "ok");
      }
    );

    listenLater<{ id: string; title: string; item: GameScreenshotItem }>(
      "screenshot-captured",
      (event) => {
        const { id, item } = event.payload;
        if (ssNotifyOn()) toast(t("ss.saved", { file: item.file_name }), "ok");
        // The launcher window sits behind the game: a system toast is the only
        // feedback the player can actually see.
        void notifyBackgrounded(
          t("ss.notifyCapturedTitle"),
          t("ss.notifyCapturedBody", {
            game: summaryOf(id)?.title || event.payload.title || "",
            file: item.file_name,
          }),
        );

        const existing = S.loadedScreenshots.get(id) || [];
        S.loadedScreenshots.set(id, [item, ...existing.filter((x) => x.file_path !== item.file_path)]);

        if (S.currentModalAppName === id) {
          const badgeEl = gamePageRoot().querySelector('.drawer-tab[data-tab="screenshots"] .drawer-tab-badge');
          if (badgeEl) badgeEl.remove();

          if (S.activeDrawerTab === "screenshots") {
            const contentEl = document.getElementById("drawer-tab-content");
            const curSummary = summaryOf(id);
            if (contentEl && curSummary) {
              contentEl.innerHTML = renderDrawerScreenshots(curSummary);
            }
          } else if (S.activeDrawerTab === "overview") {
            const moments = document.getElementById("gp-moments");
            if (moments) moments.outerHTML = renderMomentsStrip(id);
          }
        }

        // The page view (Settings → Screenshots) keeps its own list and listens
        // for this: without it a capture taken while the page is open is missing
        // until the user reloads.
        window.dispatchEvent(new CustomEvent("screenshots-changed"));

        if (S.screenshotCompressionEnabled) {
          // Compression is on by default now, so the automatic pass stays silent:
          // "capturing" + "saved" toasts are enough feedback for one hotkey press.
          void compressScreenshotItem(id, item, S.screenshotCompressionFormat, S.screenshotCompressionQuality, true);
        }
      }
    );

    listenLater<{ id: string; title: string; message: string }>(
      "screenshot-error",
      (event) => {
        // The shutter already played; without this the player never learns why
        // no file appeared.
        if (ssNotifyOn()) toast(localizeMessage(event.payload.message), "err");
      }
    );

    listenLater<{ appName: string; phase: string; uploaded: number; total: number }>("cloud-sync-progress", (event) => {
      const p = event.payload;
      S.cloudSyncProgress.set(p.appName, { phase: p.phase, uploaded: p.uploaded, total: p.total });
      updateManageSyncBar(p.appName);
    });

    listenLater<{ id: string; success: boolean; message?: string; syncedAt?: string }>("cloud-sync-complete", (event) => {
      const cloudSub = document.getElementById("manage-cloud-subtitle");
      // The transfer is over; the bar folds away and the row shows the result.
      S.cloudSyncProgress.delete(event.payload.id);
      updateManageSyncBar(event.payload.id);
      // The automatic run also created a local backup; refresh a visible list.
      invalidateBackupsPage();
      if (S.view === "settings") render();
      if (event.payload.success) {
        // The automatic run reports its own time so "Last synced" moves without
        // the manual button; an older payload falls back to now.
        const syncedAt = event.payload.syncedAt || String(Date.now());
        rememberCloudSync(event.payload.id, syncedAt);
        if (S.activeManageSettings && S.activeManageSettings.appName === event.payload.id) {
          S.activeManageSettings.lastCloudSync = syncedAt;
        }
        if (cloudSub) cloudSub.textContent = t("manage.lastSync", { time: formatSyncStamp(syncedAt) });
        // A successful upload is an event worth keeping; the toast alone vanishes.
        if (S.cloudBackupSettings?.enabled && S.cloudBackupSettings.provider !== "none") {
          notifyCloudUploadDone(event.payload.id);
        }
        return;
      }
      // A failed automatic cloud upload must not vanish while the game closes.
      const detail = localizeMessage(event.payload.message || "");
      toast(detail || t("backup.failed", { msg: "" }), "err");
      // A failed upload can be the path-MTU black hole; surface it once.
      void checkMtuAfterSyncFailure();
      notifyCloudUploadFailed(event.payload.id, detail);
    });

    // Discord: a message raises the sidebar count, and the overlay's own call
  // raises a dot; opening the page clears the count (like the real client).
  listenLater("discord-sdk-message", () => {
    noteDiscordMessage();
  });
  listenLater<{ state: string }>("discord-sdk-call", (event) => {
    setDiscordSdkInCall(event.payload.state === "active");
  });
  // The embedded client's own calls (guild voice or a DM call) raise the same
  // indicator: it is the primary way people are in voice.
  listenLater<{ inCall: boolean }>("discord-web-voice", (event) => {
    setDiscordWebInCall(event.payload.inCall);
  });

  listenLater("steam-auth-changed", () => {
    const previousId = S.steamAuth?.steamId || "";
    void hydrateSteamAuth().then(() => {
      const nextId = S.steamAuth?.steamId || "";
      if (previousId !== nextId) {
        // The session changed or was invalidated in the background: drop the
        // old account's achievement/library and Steam Direct answers like a
        // normal switch before the new account takes over.
        resetSteamDirectSessionState();
        clearStoreAchievementMemory("steam::");
        clearAchievementSummaryCacheFor("steam::");
        clearAchievementAnswer();
        resetProfileAchievementPrefetch();
        void loadSteamLibrary(true);
      }
      return refreshSteamDirectAfterAccountChange();
    });
  });

  listenLater("steam-library-changed", () => {
      void refreshSteamInstalled();
    });

  listenLater("custom-games-changed", () => {
    void loadCustomGamesLibrary();
  });

  listenLater<{
    appId: string;
    name: string;
    displayName: string;
    description: string;
    iconUrl: string;
    notification?: boolean;
    card?: boolean;
    screenshot?: string | null;
  }>("achievement-unlocked", (event) => {
    const { appId, name, displayName, description, notification = true, card = false, screenshot = null } = event.payload;
    const isDirectKey =
      appId.includes("::") ||
      S.epicSummariesMap.has(appId) ||
      S.loadedAchievements.has(appId);
    const matchingCustomIds = S.customGames
      .filter((g) => g.steamAppId === appId)
      .map((g) => g.id);
    const fallbackRunningCustomIds =
      !isDirectKey && matchingCustomIds.length === 0
        ? [...S.runningGames].filter((k) => k.startsWith("custom::"))
        : [];
    const appKeys = isDirectKey
      ? [appId]
      : [
          `steam::${appId}`,
          ...matchingCustomIds,
          ...fallbackRunningCustomIds,
        ];
    // The watcher can fall back to the raw API name when no schema was
    // available; the cached list still knows the pretty label.
    const cachedItem = appKeys
      .map((key) => S.loadedAchievements.get(key)?.achievements.find((ach) => ach.name === name))
      .find((ach) => Boolean(ach));
    const label = displayName || cachedItem?.display_name || name;
    const gameTitle = summaryOf(appKeys[0])?.title || "";
    // Every store path lands here: the watcher and the store poll both carry
    // the earned picture on the event, and the cached row covers an emulator
    // that only has the grey art (or none) at announce time.
    const achievementIcon =
      event.payload.iconUrl?.trim() ||
      cachedItem?.icon_unlocked?.trim() ||
      cachedItem?.icon_link?.trim() ||
      "";
    if (notification) {
      pushNotification({
        kind: "achievement",
        title: t("ach.unlockedNotification", { name: label }),
        body: description || cachedItem?.description || "",
        context: gameTitle,
        appName: appKeys[0],
        icon: achievementIcon || undefined,
        achName: name,
        // The in-game card already announced it; the bell keeps the history.
        toast: !card,
      });
    }
    for (const key of appKeys) {
      // The native watcher and the store poll can see the same unlock. Mark it
      // here so the poll does not announce a second card for it.
      noteStoreUnlockSeen(key, name);
      const list = S.loadedAchievements.get(key);
      const entry = list?.achievements.find((ach) => ach.name === name);
      const wasUnlocked = entry?.unlocked === true;
      if (entry && !wasUnlocked) {
        entry.unlocked = true;
        entry.progress = 1;
        entry.unlock_date = new Date().toISOString().slice(0, 10);
        syncAchievementIcon(entry);
        // One history row per unlock, whichever store/path announced it.
        if (list) {
          recordAchievementUnlocks(key, list, {
            game: summaryOf(key)?.title || key,
            store: sourceOfKey(key),
          });
          if (screenshot) attachAchievementScreenshot(key, name, screenshot);
        }
        // The panel may open after this event: keep the shared answer current.
        if (list && entry && !wasUnlocked) storeAchievementAnswer(key, list);
      }
      const summary = S.epicAchSummaries[key];
      if (summary && !wasUnlocked) {
        summary.user_unlocked = (summary.user_unlocked || 0) + 1;
        patchLibraryCardDom(key);
      }
      if (S.currentModalAppName === key) {
        void fetchAndRenderAchievements(key, true);
      }
    }
  });

  // The overlay panel can flip the same notification switches. Keep the main
  // window's in-memory copy in step so the next settings render is current.
  listenLater<AchievementNotificationOptions>("achievement-notification-options", (event) => {
    // A payload that is not an options object is a transport hiccup, not a
    // settings reset: keep the in-memory copy instead of overwriting it.
    if (!event.payload || typeof event.payload !== "object") return;
    // The write itself echoes this event back. Repainting on our own echo
    // rebuilt the live preview card in the middle of its entrance (a spring
    // was cut and restarted), so only an actual change from another surface
    // repaints the page.
    const changed = !sameAchievementOptions(S.achievementNotificationOptions, event.payload);
    S.achievementNotificationOptions = event.payload;
    if (changed && S.view === "settings") hooks.scheduleRender();
  });

  // Game clips: the recorder runs in Rust; the UI only mirrors its state.
  listenLater<{ title: string }>("clip-started", (event) => {
    S.clipRecording = true;
    S.clipTitle = event.payload?.title ?? "";
    toast(t("ss.clipStarted", { title: S.clipTitle }), "ok");
    void notifyBackgrounded(t("ss.clipNotifyStartTitle"), t("ss.clipStarted", { title: S.clipTitle }));
    hooks.scheduleRender();
  });
  listenLater("clip-stopping", () => {
    toast(t("ss.clipStopping"), "");
  });
  listenLater<{ path: string; frames: number }>("clip-saved", (event) => {
    S.clipRecording = false;
    S.clipTitle = "";
    const name = event.payload?.path?.split(/[\\/]/).pop() ?? "";
    toast(t("ss.clipSaved", { file: name }), "ok");
    void notifyBackgrounded(t("ss.clipNotifySavedTitle"), t("ss.clipSaved", { file: name }));
    // The clips list on the screenshots page is loaded once; tell it to reload.
    window.dispatchEvent(new CustomEvent("screenshots-changed"));
    hooks.scheduleRender();
  });
  listenLater<string>("clip-error", (event) => {
    S.clipRecording = false;
    S.clipTitle = "";
    toast(localizeMessage(String(event.payload)), "err");
    hooks.scheduleRender();
  });

  // One parallel batch instead of 23 serial `listen` round trips (measured
  // ~900 ms of the boot path). Order never mattered; only that every listener
  // exists before the launcher is interactive.
  perfMark("boot:listeners-start");
  await Promise.all(bootListeners);
  perfMark("boot:listeners-done");

    // Playtimes only decorate the cards, so they load behind the first paint
    // instead of holding up the boot sequence.
    void epicGetPlaytimes()
      .then((pt) => {
        S.playtimeMap = new Map(Object.entries(pt));
        S.libraryDataRev++;
        if (S.view === "library" && S.showCoverStats) hooks.scheduleRender();
        // Epic's server snapshot fills in the hours played outside this launcher.
        void syncEpicServerPlaytimes();
      })
      .catch(() => undefined);
    // The Manage panel's Steam launch rows read these; the reads only touch
    // local client files, so they stay behind the first paint.
    void Promise.all([steamLoginAccounts(), steamLaunchPrefs()])
      .then(([accounts, prefs]) => {
        S.steamLoginAccounts = accounts;
        S.steamLaunchPrefs = prefs;
      })
      .catch(() => undefined);
    // Independent boot reads; running them together removes serial IPC round trips.
    const [networkProfile, settings, autoShortcut, defaultDir, drives, ra, exophase] = await Promise.all([
      epicGetNetworkProfile().catch(() => null),
      epicGetSettings().catch(() => null),
      epicGetAutoDesktopShortcut().catch(() => null),
      epicDefaultInstallDir().catch(() => ""),
      epicGetSystemDrives().catch(() => []),
      raStatus().catch(() => null),
      exophaseStatus().catch(() => null),
    ]);
    if (networkProfile !== null) S.networkProfile = networkProfile ?? "";
    if (settings) {
      S.epicSettingsCache = settings;
      S.preferredCdn = settings.preferred_cdn ?? "";
      S.downloadLimitMbps = settings.download_limit_mbps ?? 0;
    }
    if (ra) {
      S.raConfigured = ra.configured;
      S.raUsername = ra.username;
    }
    if (exophase) {
      S.exophaseConfigured = exophase.configured;
      S.exophaseEnabled = exophase.enabled;
      S.exophaseUsername = exophase.username;
    }
    if (defaultDir) S.epicDefaultDir = defaultDir;
    const nextDrives = Array.isArray(drives) ? drives : [];
    const drivesChanged = JSON.stringify(nextDrives) !== JSON.stringify(S.moveSystemDrives);
    S.moveSystemDrives = nextDrives;
    // The library can paint from the cached list before the drive list lands;
    // patch the visible cards in place when the drive list actually changed
    // instead of innerHTML-rebuilding a grid the player may already be scrolling.
    if (drivesChanged && !patchLibraryGridInPlace()) {
      refreshLibraryResultsInPlace();
    }
    if (autoShortcut !== null) S.autoDesktopShortcut = autoShortcut;

    // Other accounts' games come from disk snapshots (no network) so the shared
    // library is ready as soon as the shell paints.
    void loadSharedLibrary();

    // Steam games come from the Steam client's own manifests on this PC.
    void loadSteamLibrary().then(() => {
      perfMark("library:steam");
      startSteamLibraryWatch();
    });
    void loadCompanionLibrary().then(() => perfMark("library:companion"));
    void loadCustomGamesLibrary().then(() => perfMark("library:custom"));
    // Linked companion accounts refresh in the background (Ubisoft session).
    void syncCompanionAccounts();

    // The overlay settings tab persists these; Rust starts with defaults each run.
    if (localStorage.getItem(OVERLAY_ENABLED_KEY) === "false") {
      void invoke("overlay_set_enabled", { enabled: false }).catch(() => {});
    }
    if (localStorage.getItem(OVERLAY_HUD_KEY) === "true") {
      void invoke("overlay_set_hud", { enabled: true }).catch(() => {});
    }

    // Desktop shortcuts start the launcher with `--launch <app>`: hand it to the
    // same play path as the Play button once the shell is up. A companion row
    // can arrive after the first paint, so wait for the library entry instead
    // of firing into an empty map.
    try {
      const pending = await epicTakePendingLaunch();
      if (pending) {
        const launchWhenReady = (attempt = 0): void => {
          if (!summaryOf(pending) && attempt < 20) {
            window.setTimeout(() => launchWhenReady(attempt + 1), 250);
            return;
          }
          void epicPlay(pending);
        };
        window.setTimeout(() => launchWhenReady(), 600);
      }
    } catch {
      // ignore
    }
    // The pictures the game pages paint are warmed only when the window is idle:
    // the first version started this at boot, which is where it hurt.
    prefetchRecentPicturesWhenIdle();
    // Same idea for the text sources: HLTB, critic, store specs, IGDB and the
    // recent games' screenshots. The disk caches stay warm between runs, so the
    // next visit to a page paints from local data instead of asking again.
    prefetchGamePagesWhenIdle();
    // Covers the player can see get their real achievement progress without
    // opening each game page; the metadata-only rows would otherwise keep
    // showing a false zero.
    prefetchVisibleAchievements();
    // A card the pointer rests on is the next page most of the time; warm it
    // after a short pause so a sweep across the grid does not fire requests.
    initHoverPrefetch();
    // Everything the boot path must do before the launcher is fully usable has
    // been kicked off; this mark is the number to compare between releases.
    perfMark("boot:ready");
    // A marker left by a killed or crashed process means the last run did not
    // finish cleanly. Offer the feedback report automatically, after the shell
    // has painted so the dialog is usable immediately.
    window.setTimeout(() => {
      void feedbackRecoveryPending()
        .then((pending) => {
          if (pending) openFeedback();
        })
        .catch(() => undefined);
    }, 900);
  }
}
