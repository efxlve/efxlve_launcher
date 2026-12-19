/**
 * Install location dialog (Epic-style).
 *
 * Shown before a game install starts so the user can pick the base folder and
 * decide on auto-updates and the desktop shortcut. For games with optional
 * language/extra tags or DLC the flow chains into the selective install modal
 * with the chosen folder already remembered.
 */

import { epicInstall, epicPlay } from "../../core/epic-actions";
import { clientName, delegateClientAction, delegateEnabled, delegatedStoreOf, installHandoffAction } from "../../core/client-delegation";
import { installRoot } from "../../core/dom";
import { epicArt, epicDlProgress } from "../../core/game-view";
import { icon } from "../../core/icons";
import { updateBadge } from "../../core/nav";
import { IS_MACOS, IS_WINDOWS } from "../../core/platform";
import { rawOf, summaryOf } from "../../core/selectors";
import { S } from "../../core/state";
import { esc, fmtBytes } from "../../core/utils";
import { toast } from "../../core/toast";
import { scheduleRender } from "../../core/render";
import { currentLanguage, localizeMessage, t } from "../../i18n";
import { gogInstallSize } from "../../gog";
import { amazonDefaultInstallDir, nileInstallInfo } from "../../nile";
import { steamDirectInstall, steamDirectLibraries, steamDirectPlan, steamGameAction } from "../../steam";
import { steamDepotLanguage } from "../steam-direct/steam-direct-actions";
import { installAmazonGame } from "../auth/amazon-auth-actions";
import { gogInstallOrQueue } from "../../core/gog-queue";
import { companionGameAction, companionRunningClients, eaContentInstall, eaContentPlan, eaDefaultInstallDir, eaInstallDir, isTransientUbisoftError, ubiCloseClient, ubiDefaultInstallDir, ubiDirectInstall, ubiDirectLaunchMode, ubiDirectPlan, ubiDirectProbe, ubiInstallDir } from "../../companion";
import { setView } from "../store/store-view";
import {
  epicDefaultInstallDir,
  epicGetAutoDesktopShortcut,
  epicGetGameSettings,
  epicGetInstallOptions,
  epicGetSettings,
  epicInstallFolderName,
  epicPendingInstallDir,
  epicSaveGameSettings,
  epicSelectFolderDialog,
  getThirdPartyLauncher,
  requiresThirdPartyLauncher,
  type GameInstallOptions,
  type InstallOptionTag,
} from "../../epic";
import { applySelectiveInstall, openSelectiveModal } from "../dlc/selective-install";
import { companionStoreId } from "../library/companion-library";

/** Joins the base folder and the game folder using the platform separator. */
function joinPath(base: string, folder: string): string {
  const trimmed = (base || "").replace(/[\\/]+$/, "");
  if (!trimmed) return folder;
  const sep = trimmed.includes("\\") || !trimmed.includes("/") ? "\\" : "/";
  return `${trimmed}${sep}${folder}`;
}

/** Default base folder: saved setting first, then the backend default. */
async function resolveDefaultDir(): Promise<string> {
  try {
    const st = await epicGetSettings();
    if (st.install_dir) return st.install_dir;
  } catch {
    // Fall through to the backend default.
  }
  try {
    return await epicDefaultInstallDir();
  } catch {
    return "";
  }
}

/**
 * Single source of truth for Ubisoft install mode (hydrated at boot from
 * `ubiDirectStatus()` in `main.ts`). True = launcher CDN download + Connect
 * launch (A2); false = Ubisoft Connect owns download and launch (A1).
 */
export function useUbiDirectInstall(): boolean {
  return S.ubiDirectEnabled;
}

/** Opens the dialog and hydrates sizes, folder name and per-game preferences. */
export async function openInstallDialog(appName: string): Promise<void> {
  const isGog = appName.startsWith("gog::");
  const isAmazon = appName.startsWith("amazon::");
  const s = summaryOf(appName);
  if (!s || epicDlProgress(appName) !== null) return;

  // A new game belongs to the official client as soon as the switch is on; an
  // existing copy is only handed over when the client owns it. Launcher-owned
  // copies answer `false` and keep the dialog below.
  if (isGog && delegateEnabled("gog")) {
    const handoff = installHandoffAction(true, Boolean(s.installed));
    try {
      if (handoff === "install") {
        if (await delegateClientAction("gog", appName.slice(5), "install")) {
          toast(t("launchers.delegateInstallOpened", { a1: clientName("gog") }), "ok");
          return;
        }
      } else if (handoff === "check") {
        if (await delegateClientAction("gog", appName.slice(5), "check")) {
          await delegateClientAction("gog", appName.slice(5), "open");
          toast(t("launchers.delegateOpened", { a1: clientName("gog") }), "ok");
          return;
        }
      }
    } catch (e) {
      toast(localizeMessage(String(e)), "err");
      return;
    }
  }
  if (delegatedStoreOf(appName) === "epic" && !s.installed && delegateEnabled("epic")) {
    try {
      if (await delegateClientAction("epic", appName, "install")) {
        toast(t("launchers.delegateInstallOpened", { a1: clientName("epic") }), "ok");
        return;
      }
    } catch (e) {
      toast(localizeMessage(String(e)), "err");
      return;
    }
  }

  if (appName.startsWith("steam::")) {
    if (!S.steamDirectEnabled) {
      const steamId = appName.slice(7);
      void steamGameAction(steamId, s.installed ? "update" : "install").catch((e: unknown) =>
        toast(localizeMessage(String(e)), "err"),
      );
      return;
    }
    await openSteamInstallDialog(appName);
    return;
  }

  if (appName.startsWith("ea::")) {
    // Turning the direct path off hands installs back to the EA App, the same
    // way the library card's install action already routes them.
    if (!S.eaDirectEnabled) {
      void companionGameAction("ea", appName.slice(4), "install").catch((e: unknown) =>
        toast(localizeMessage(String(e)), "err"),
      );
      return;
    }
    await openEaInstallDialog(appName);
    return;
  }

  if (appName.startsWith("ubisoft::")) {
    if (!useUbiDirectInstall()) {
      void companionGameAction("ubisoft", appName.slice(9), "install").catch((e: unknown) =>
        toast(localizeMessage(String(e)), "err"),
      );
      return;
    }
    await openUbiInstallDialog(appName);
    return;
  }

  if (isGog) {
    // Updates reuse the existing folder; skip the dialog (mirrors the Epic path).
    if (s.installed && s.installPath) {
      try {
        await gogInstallOrQueue(appName, s.installPath);
      } catch (e) {
        toast(localizeMessage(String(e)), "err");
      }
      // A request parked behind the active GOG transfer changes the badge's
      // queued count even before its first progress line arrives.
      updateBadge("full");
      return;
    }
    S.installDialogAppName = appName;
    S.installDialogFolder = s.title.replace(/[<>:"/\\|?*]+/g, "").trim() || appName.replace("gog::", "");
    S.installDialogDownloadSize = 0;
    S.installDialogDiskSize = 0;
    S.installDialogAutoUpdate = false;
    S.installDialogShortcut = true;
    S.installDialogHasOptions = false;
    S.installDialogLanguage = "en-US";
    S.installDialogLanguages = [];
    S.installDialogWithDlcs = true;
    S.installDialogLoading = true;
    S.installDialogDir = S.gogInstallDir || S.gogDefaultDir || "C:\\Games\\GOG";
    renderInstallDialog();
    // GOG's own build feed is the only source for an uninstalled title's size
    // and for the languages this build actually ships.
    if (!S.offlineMode) {
      try {
        const size = await gogInstallSize(appName, S.installDialogLanguage);
        if (S.installDialogAppName !== appName) return;
        if (size) {
          S.installDialogDownloadSize = size.downloadBytes;
          S.installDialogDiskSize = size.diskBytes;
          S.installDialogLanguages = size.languages ?? [];
        }
      } catch {
        // Best effort: an offline or stale feed keeps the dashes.
      }
    }
    if (S.installDialogAppName !== appName) return;
    S.installDialogLoading = false;
    renderInstallDialog();
    return;
  }

  if (isAmazon) {
    // The official client owns new installs while the switch is on; the shared
    // action performs that hand-off before any dialog can open.
    if (delegateEnabled("amazon")) {
      void installAmazonGame(appName.slice(8));
      return;
    }
    // Updates reuse the recorded folder; Nile resolves it from its own record.
    if (s.installed && s.installPath) {
      void installAmazonGame(appName.slice(8));
      return;
    }
    S.installDialogAppName = appName;
    S.installDialogFolder = s.title.replace(/[<>:"/\\|?*]+/g, "").trim() || appName.replace("amazon::", "");
    S.installDialogDownloadSize = 0;
    S.installDialogDiskSize = 0;
    S.installDialogAutoUpdate = false;
    S.installDialogShortcut = false;
    S.installDialogHasOptions = false;
    S.installDialogLanguages = [];
    S.installDialogWithDlcs = false;
    S.selectiveInstallOptions = null;
    S.installDialogLoading = true;
    S.installDialogDir =
      S.amazonInstallDir || S.amazonDefaultDir || (await amazonDefaultInstallDir().catch(() => ""));
    renderInstallDialog();
    // Nile's `install --info --json` is the only source for the download size.
    if (!S.offlineMode) {
      try {
        const bytes = await nileInstallInfo(appName.slice(8));
        if (S.installDialogAppName !== appName) return;
        S.installDialogDownloadSize = bytes;
        S.installDialogDiskSize = bytes;
      } catch {
        // Best effort: an offline or rate-limited account keeps the dashes.
      }
    }
    if (S.installDialogAppName !== appName) return;
    S.installDialogLoading = false;
    renderInstallDialog();
    return;
  }

  const g = rawOf(appName);
  const partner = getThirdPartyLauncher(g);
  if (requiresThirdPartyLauncher(partner)) {
    void epicPlay(appName);
    return;
  }
  if (s.installed) {
    // Updates and repairs reuse the existing install path; no dialog needed.
    void epicInstall(appName);
    return;
  }

  S.installDialogAppName = appName;
  S.installDialogFolder = epicInstallFolderName(g) || s.title;
  S.installDialogDownloadSize = s.installSize;
  S.installDialogDiskSize = s.installSize;
  S.installDialogAutoUpdate = true;
  S.installDialogShortcut = true;
  S.installDialogHasOptions = false;
  S.installDialogLoading = true;
  S.installDialogDir = S.epicSettingsCache?.install_dir || S.epicDefaultDir || "";
  S.selectiveInstallOptions = null;
  S.selectiveInstalled = false;
  S.selectedInstallTags.clear();
  S.selectedDlcAppIds.clear();
  renderInstallDialog();

  const [dirDefault, autoShortcut, pendingDir] = await Promise.all([
    S.installDialogDir ? Promise.resolve(S.installDialogDir) : resolveDefaultDir(),
    epicGetAutoDesktopShortcut().catch(() => true),
    epicPendingInstallDir(appName).catch(() => null),
  ]);
  if (S.installDialogAppName !== appName) return;
  // A paused/crashed transfer continues in its own folder. Only apply it while
  // the user has not edited the field.
  const dirInput = document.getElementById("install-dir-input") as HTMLInputElement | null;
  const untouched = !dirInput || dirInput.value === S.installDialogDir;
  if (pendingDir && untouched) {
    S.installDialogDir = pendingDir;
    if (dirInput) dirInput.value = pendingDir;
    updateInstallFinalPath();
  } else if (!S.installDialogDir) {
    S.installDialogDir = dirDefault;
  }
  S.installDialogShortcut = autoShortcut;

  try {
    const [opts, st] = await Promise.all([
      epicGetInstallOptions(appName),
      epicGetGameSettings(appName),
    ]);
    if (S.installDialogAppName !== appName) return;
    S.selectiveInstallOptions = opts;
    // Epic preselects Fortnite's modes, and the confirmation shows the same
    // selection the dialog is about to display.
    for (const tag of opts.tags) {
      if (tag.defaultSelected) S.selectedInstallTags.add(tag.tag);
    }
    S.installDialogDownloadSize = opts.baseDownloadSize || opts.baseSize || S.installDialogDownloadSize;
    S.installDialogDiskSize = opts.baseSize || S.installDialogDiskSize;
    S.installDialogHasOptions = opts.hasOptions;
    S.installDialogAutoUpdate = st.autoUpdate;
  } catch {
    // Sizes and preferences are best-effort; the dialog still works with summary data.
  }
  if (S.installDialogAppName !== appName) return;
  S.installDialogLoading = false;
  renderInstallDialog();
}

/** Splits a final folder path into the dialog's base and game folder. */
function splitInstallRoot(path: string): { dir: string; folder: string } {
  const clean = path.replace(/[\\/]+$/, "");
  const index = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
  if (index <= 0) return { dir: "", folder: clean };
  return { dir: clean.slice(0, index), folder: clean.slice(index + 1) };
}

/** EA's installer locale names, from the launcher's language codes. */
export function eaLocale(language: string): string {
  const map: Record<string, string> = {
    ar: "ar_SA",
    de: "de_DE",
    en: "en_US",
    es: "es_ES",
    fr: "fr_FR",
    hi: "hi_IN",
    it: "it_IT",
    ja: "ja_JP",
    ko: "ko_KR",
    pl: "pl_PL",
    "pt-BR": "pt_BR",
    ru: "ru_RU",
    th: "th_TH",
    tr: "tr_TR",
    "zh-Hans": "zh_CN",
    "zh-Hant": "zh_TW",
  };
  return map[language] || map[language.split("-")[0]] || "en_US";
}

/**
 * The Steam direct install/update dialog. The PICS plan resolves the live
 * public branch, selected depots and library folder before the user commits.
 */
async function openSteamInstallDialog(appName: string): Promise<void> {
  const s = summaryOf(appName);
  if (!s) return;
  const appId = appName.slice(7);
  if (S.steamDirectInstalling.has(appId)) {
    setView("downloads");
    return;
  }
  if (
    S.steamDirectInstalling.size > 0 ||
    S.steamDirectMoving.size > 0 ||
    S.steamDirectVerifying.size > 0 ||
    S.steamDirectBusy
  ) {
    toast(t("steamDirect.busy"), "");
    return;
  }
  S.installDialogAppName = appName;
  S.installDialogFolder = s.title.replace(/[<>:"/\\|?*]+/g, "").trim() || appId;
  S.installDialogDownloadSize = 0;
  S.installDialogDiskSize = 0;
  S.installDialogAutoUpdate = false;
  S.installDialogShortcut = false;
  S.installDialogHasOptions = false;
  S.installDialogLoading = true;
  S.installDialogDir = "";
  S.steamDirectPlan = null;
  S.steamDirectLibraries = [];
  S.steamDirectLibrary = "";
  S.steamDirectLanguage = steamDepotLanguage(currentLanguage());
  renderInstallDialog();
  try {
    // The library list is local and paints at once; only the remote plan keeps
    // the sizes and the library selection pending.
    const librariesPromise = steamDirectLibraries().catch(() => []);
    void librariesPromise.then((libraries) => {
      if (S.installDialogAppName !== appName) return;
      S.steamDirectLibraries = libraries;
      renderInstallDialog();
    });
    const plan = await steamDirectPlan(appId, null, S.steamDirectLanguage);
    if (S.installDialogAppName !== appName) return;
    const libraries = await librariesPromise;
    if (S.installDialogAppName !== appName) return;
    S.steamDirectLibraries = libraries;
    S.steamDirectPlan = plan;
    S.steamDirectLanguage = plan.language || S.steamDirectLanguage;
    S.installDialogFolder = plan.installDir || S.installDialogFolder;
    S.installDialogDownloadSize = plan.downloadBytes || plan.installBytes;
    S.installDialogDiskSize = plan.installBytes;
    const pathKey = (value: string): string => {
      const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "");
      return IS_WINDOWS || IS_MACOS ? normalized.toLowerCase() : normalized;
    };
    const existing = plan.installed ? pathKey(plan.libraryPath) : "";
    const chosen =
      libraries.find((lib) => pathKey(lib.path) === existing) ||
      libraries.find((lib) => lib.isDefault) ||
      libraries[0];
    // An existing install stays in its Steam library; do not offer a choice
    // that the backend would ignore for the update.
    S.steamDirectLibraries = plan.installed
      ? libraries.filter((lib) => pathKey(lib.path) === existing)
      : libraries;
    S.steamDirectLibrary = chosen?.path || plan.libraryPath || "";
    S.installDialogLoading = false;
    renderInstallDialog();
  } catch (e) {
    if (S.installDialogAppName !== appName) return;
    closeInstallDialog();
    toast(localizeMessage(String(e)), "err");
  }
}

/**
 * The EA direct install dialog. The content service resolves the live build and
 * the package sizes before the user commits; a title it cannot serve (pre-DiP)
 * falls back to the EA App handoff.
 */
async function openEaInstallDialog(appName: string): Promise<void> {
  const s = summaryOf(appName);
  if (!s) return;
  const gameId = appName.slice(4);
  if (S.eaContentInstalling.has(gameId)) {
    setView("downloads");
    return;
  }
  S.installDialogAppName = appName;
  S.installDialogFolder = s.title.replace(/[<>:"/\\|?*]+/g, "").trim() || gameId;
  S.installDialogDownloadSize = 0;
  S.installDialogDiskSize = 0;
  S.installDialogAutoUpdate = false;
  S.installDialogShortcut = false;
  S.installDialogHasOptions = false;
  S.installDialogLoading = true;
  S.installDialogEaOoa = false;
  S.installDialogEaLegacy = false;
  S.installDialogEaUpdate = false;
  S.installDialogDir = "";
  renderInstallDialog();
  try {
    const plan = await eaContentPlan(gameId);
    if (S.installDialogAppName !== appName) return;
    if (plan.eaac) {
      closeInstallDialog();
      toast(t("ea.needClient"), "");
      void companionGameAction("ea", gameId, "install").catch(() => {});
      return;
    }
    if (plan.legacy && !plan.legacyInstallable) {
      closeInstallDialog();
      toast(t("ea.legacyPackage"), "");
      void companionGameAction("ea", gameId, "install").catch(() => {});
      return;
    }
    S.installDialogEaOoa = plan.ooa && !plan.legacy;
    S.installDialogEaLegacy = plan.legacy && plan.legacyInstallable;
    S.installDialogEaUpdate = plan.updateAvailable;
    const split = splitInstallRoot(plan.root);
    S.installDialogFolder = split.folder || S.installDialogFolder;
    if (plan.installed) {
      S.installDialogDir = split.dir;
    } else {
      const saved = (await eaInstallDir().catch(() => null))?.trim() || "";
      const base = saved || (await eaDefaultInstallDir().catch(() => "")) || split.dir;
      if (S.installDialogAppName !== appName) return;
      S.installDialogDir = base;
    }
    S.installDialogDownloadSize = plan.downloadBytes;
    S.installDialogDiskSize = plan.installBytes;
    S.installDialogLoading = false;
    renderInstallDialog();
  } catch (e) {
    closeInstallDialog();
    toast(localizeMessage(String(e)), "err");
    void companionGameAction("ea", gameId, "install").catch(() => {});
  }
}

const ubiTitleKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Resolve a library row to the numeric Ubisoft product id. */
async function resolveUbiProductId(appName: string, title: string): Promise<number> {
  const stored = Number(companionStoreId(appName));
  if (stored > 0) return stored;
  if (!S.ubiDirect) S.ubiDirect = await ubiDirectProbe().catch(() => null);
  const key = ubiTitleKey(title);
  const candidates = (S.ubiDirect?.games ?? []).filter((game) => game.installable);
  const match =
    candidates.find((game) => ubiTitleKey(game.name) === key) ||
    candidates.find((game) => ubiTitleKey(game.name).includes(key)) ||
    candidates.find((game) => key.includes(ubiTitleKey(game.name)));
  return match?.productId ?? 0;
}

/** Show the "Ubisoft Connect is running" prompt inside the install modal instead of opening Demux. */
function showUbiClientRunningDialog(appName: string, title: string): void {
  S.installDialogAppName = appName;
  S.installDialogFolder = title.replace(/[<>:"/\\|?*]+/g, "").trim() || appName.slice(9);
  S.installDialogDownloadSize = 0;
  S.installDialogDiskSize = 0;
  S.installDialogAutoUpdate = false;
  S.installDialogShortcut = false;
  S.installDialogHasOptions = false;
  S.installDialogLoading = false;
  S.installDialogUbiClientRunning = true;
  S.installDialogUbiClosingClient = false;
  S.installDialogDir = "";
  renderInstallDialog();
}

/** Close Ubisoft Connect (when no Ubisoft game is running) and continue into the CDN install plan. */
export async function closeUbiClientAndContinue(): Promise<void> {
  const appName = S.installDialogAppName;
  if (!appName || !appName.startsWith("ubisoft::") || S.installDialogUbiClosingClient) return;
  S.installDialogUbiClosingClient = true;
  renderInstallDialog();
  try {
    await ubiCloseClient();
    if (S.installDialogAppName !== appName) return;
    S.installDialogUbiClientRunning = false;
    S.installDialogUbiClosingClient = false;
    await openUbiInstallDialog(appName);
  } catch (e) {
    if (S.installDialogAppName !== appName) return;
    S.installDialogUbiClosingClient = false;
    renderInstallDialog();
    toast(localizeMessage(String(e)), "err");
  }
}

/**
 * The direct Ubisoft install dialog. The manifest resolves the live build and
 * the compressed download size before the user commits; anti-cheat titles hand
 * off to Ubisoft Connect instead of downloading a copy that cannot launch.
 */
async function openUbiInstallDialog(appName: string): Promise<void> {
  const s = summaryOf(appName);
  if (!s) return;
  const title = s.title;
  S.installDialogUbiClientRunning = false;
  S.installDialogUbiClosingClient = false;
  // Never open a Demux socket while Ubisoft Connect (`upc.exe`) is running:
  // Ubisoft's Demux server allows only one live socket per account and kicks
  // Connect out immediately with MultipleLogin.
  const running = await companionRunningClients().catch(() => [] as string[]);
  if (running.includes("ubisoft")) {
    showUbiClientRunningDialog(appName, title);
    return;
  }
  const productId = await resolveUbiProductId(appName, title);
  if (!productId) {
    // Catalog-only row: no CDN product came back for this account, so the
    // client's own install handler is the only path. Never leave the click on
    // a dead "no games" toast.
    closeInstallDialog();
    void companionGameAction("ubisoft", appName.slice(9), "install").catch((e: unknown) =>
      toast(localizeMessage(String(e)), "err"),
    );
    return;
  }
  // A catalog-only row has an id the store reports but no CDN row in the
  // ownership probe. Ubisoft Connect is the only install path for it. An
  // installed copy keeps its own record and is not sent away by a stale probe.
  const directGame = S.ubiDirect?.games?.find((game) => game.productId === productId);
  if (!s.installed && S.ubiDirect && !directGame?.installable) {
    closeInstallDialog();
    void companionGameAction("ubisoft", appName.slice(9), "install").catch((e: unknown) =>
      toast(localizeMessage(String(e)), "err"),
    );
    return;
  }
  // Updates reuse the existing folder. A launcher-managed install goes back
  // through the CDN; a client-managed copy stays with Ubisoft Connect.
  if (s.installed && s.installPath) {
    const mode = await ubiDirectLaunchMode(s.installPath).catch(() => null);
    if (mode === null) {
      void companionGameAction("ubisoft", appName.slice(9), "install").catch((e: unknown) =>
        toast(String(e), "err"),
      );
      return;
    }
    if (S.ubiDirectInstalling.has(productId)) {
      setView("downloads");
      return;
    }
    S.ubiInstallProductId = productId;
    S.ubiInstallName = title;
    S.ubiDirectInstalling.add(productId);
    S.ubiDirectApps[productId] = { appName, title };
    S.ubiDirectProgress[productId] = {
      productId,
      doneBytes: 0,
      totalBytes: 0,
      bytesPerSecond: 0,
      etaSeconds: 0,
      filesDone: 0,
      totalFiles: 0,
      file: "",
    };
    updateBadge("full");
    setView("downloads");
    void ubiDirectInstall(productId, s.installPath).catch((e: unknown) => {
      S.ubiDirectInstalling.delete(productId);
      delete S.ubiDirectProgress[productId];
      delete S.ubiDirectApps[productId];
      updateBadge("full");
      toast(localizeMessage(String(e)), "err");
      scheduleRender();
    });
    return;
  }
  S.ubiInstallProductId = productId;
  S.ubiInstallName = title;
  S.installDialogAppName = appName;
  S.installDialogFolder = title.replace(/[<>:"/\\|?*]+/g, "").trim() || String(productId);
  S.installDialogDownloadSize = 0;
  S.installDialogDiskSize = 0;
  S.installDialogAutoUpdate = false;
  S.installDialogShortcut = false;
  S.installDialogHasOptions = false;
  S.installDialogLoading = true;
  S.installDialogDir = "";
  renderInstallDialog();
  try {
    const plan = await ubiDirectPlan(productId);
    if (S.installDialogAppName !== appName) return;
    S.ubiInstallName = plan.name || title;
    S.installDialogFolder =
      (plan.name || title).replace(/[<>:"/\\|?*]+/g, "").trim() || S.installDialogFolder;
    S.installDialogDownloadSize = plan.downloadBytes || plan.bytes;
    S.installDialogDiskSize = plan.bytes;
    const saved = (await ubiInstallDir().catch(() => null))?.trim() || "";
    const fallback = (await ubiDefaultInstallDir().catch(() => "")) || splitInstallRoot(plan.installDir).dir;
    if (S.installDialogAppName !== appName) return;
    S.installDialogDir = saved || fallback;
    S.installDialogLoading = false;
    renderInstallDialog();
  } catch (e) {
    const message = String(e);
    if (message.startsWith("@t:accounts.ubiClientRunning")) {
      showUbiClientRunningDialog(appName, title);
      return;
    }
    closeInstallDialog();
    // The plan already retried a transient service reset. Fall back to the
    // client without putting a raw socket error in front of the user.
    if (!isTransientUbisoftError(message)) {
      toast(localizeMessage(message), "err");
    }
    void companionGameAction("ubisoft", appName.slice(9), "install").catch(() => {});
  }
}

/** Options loaded for this dialog's game; null for other stores or stale state. */
function dialogOptions(appName: string): GameInstallOptions | null {
  return S.selectiveInstallOptions?.appName === appName ? S.selectiveInstallOptions : null;
}

/** Required base plus the option rows and DLCs the user has checked. */
function selectedSizes(opts: GameInstallOptions): { download: number; disk: number } {
  let download = opts.baseDownloadSize || opts.baseSize;
  let disk = opts.baseSize;
  for (const tag of opts.tags) {
    if (!S.selectedInstallTags.has(tag.tag)) continue;
    download += tag.downloadSize || tag.size;
    disk += tag.size;
  }
  for (const dlc of opts.dlcs) {
    if (!S.selectedDlcAppIds.has(dlc.appId)) continue;
    download += dlc.size;
    disk += dlc.size;
  }
  return { download, disk };
}

/** One install-option group (extras, languages). */
function optionSection(label: string, rows: InstallOptionTag[], grid = false): string {
  if (rows.length === 0) return "";
  const selected = rows.filter((tag) => S.selectedInstallTags.has(tag.tag)).length;
  return `
    <div class="install-opt-group">
      <div class="install-opt-head"><span>${label}</span><span class="install-opt-count">${selected}/${rows.length}</span></div>
      <div class="install-opt-list${grid ? " is-grid" : ""}">
        ${rows
          .map(
            (tag) => `
        <label class="install-opt-row">
          <input type="checkbox" class="selective-checkbox" data-act="selective-toggle-tag" data-tag="${esc(tag.tag)}" ${S.selectedInstallTags.has(tag.tag) ? "checked" : ""} />
          <span class="install-opt-label">${esc(localizeMessage(tag.label))}</span>
          <span class="install-opt-size">${fmtBytes(tag.size)}</span>
        </label>`,
          )
          .join("")}
      </div>
    </div>`;
}

/** The required core row: always installed, never optional. */
function baseRow(opts: GameInstallOptions): string {
  if (opts.baseSize === 0) return "";
  return `
    <label class="install-opt-row is-installed">
      <input type="checkbox" class="selective-checkbox" checked disabled />
      <span class="install-opt-label">${esc(opts.title)} <span class="muted-sub">${t("selective.required")}</span></span>
      <span class="install-opt-size">${fmtBytes(opts.baseSize)}</span>
    </label>`;
}

/**
 * The add-on list. Rows without a size are separate catalog entries (often a
 * mode that is already in the list above), not something legendary can install
 * here; the old modal keeps the full list for account-bound records.
 */
function dlcSection(opts: GameInstallOptions): string {
  const rows = opts.dlcs.filter((dlc) => dlc.size > 0);
  if (rows.length === 0) return "";
  return `
    <div class="install-opt-group">
      <div class="install-opt-head"><span>${t("selective.dlcs")}</span></div>
      <div class="install-opt-list">
        ${rows
          .map((dlc) =>
            dlc.installed
              ? `
        <label class="install-opt-row is-installed">
          <input type="checkbox" class="selective-checkbox" checked disabled />
          <span class="install-opt-label">${esc(dlc.title)} <span class="chip ok">${t("selective.installed")}</span></span>
          <span class="install-opt-size">${fmtBytes(dlc.size)}</span>
        </label>`
              : `
        <label class="install-opt-row">
          <input type="checkbox" class="selective-checkbox" data-act="selective-toggle-dlc" data-dlc="${esc(dlc.appId)}" ${S.selectedDlcAppIds.has(dlc.appId) ? "checked" : ""} />
          <span class="install-opt-label">${esc(dlc.title)}</span>
          <span class="install-opt-size">${fmtBytes(dlc.size)}</span>
        </label>`,
          )
          .join("")}
      </div>
    </div>`;
}

/** Renders the dialog markup into #install-root. */
export function renderInstallDialog(): void {
  const appName = S.installDialogAppName;
  if (!installRoot || !appName) return;
  const isGog = appName.startsWith("gog::");
  const isAmazon = appName.startsWith("amazon::");
  const isEa = appName.startsWith("ea::");
  const isUbi = appName.startsWith("ubisoft::");
  const isSteam = appName.startsWith("steam::");
  // The direct dialog is the default, but a first-time user may want the
  // official client to own the install. Keep that path one click away.
  const clientInstall = isSteam
    ? `<button type="button" class="btn ghost" data-act="steam-client-install" data-id="${esc(appName)}">${icon("external", 14)} ${t("steamDirect.clientInstall")}</button>`
    : isUbi
      ? `<button type="button" class="btn ghost" data-act="install-client" data-id="${esc(appName)}">${icon("external", 14)} ${t("accounts.ubiClientInstall")}</button>`
      : isEa
        ? `<button type="button" class="btn ghost" data-act="install-client" data-id="${esc(appName)}">${icon("external", 14)} ${t("accounts.eaClientInstall")}</button>`
        : "";
  const s = summaryOf(appName);
  if (!s) return;

  const ubiBlocked = isUbi && S.installDialogUbiClientRunning;
  const loading = S.installDialogLoading;
  const finalPath = joinPath(S.installDialogDir, S.installDialogFolder);
  const opts = dialogOptions(appName);
  const sizes = opts ? selectedSizes(opts) : null;
  const downloadBytes = sizes?.download ?? S.installDialogDownloadSize;
  const diskBytes = sizes?.disk ?? S.installDialogDiskSize;
  const sizeValue = (bytes: number) =>
    loading
      ? `<span class="install-size-pending" aria-hidden="true"></span>`
      : `<strong>${fmtBytes(bytes)}</strong>`;
  const requiredSection = opts && opts.hasOptions && opts.baseSize > 0
    ? `<div class="install-opt-group"><div class="install-opt-list">${baseRow(opts)}</div></div>`
    : "";
  const sections = opts && opts.hasOptions
    ? [
        requiredSection,
        optionSection(t("selective.extraPacks"), opts.tags.filter((tag) => tag.category === "extras")),
        optionSection(t("selective.extraLanguages"), opts.tags.filter((tag) => tag.category === "languages"), true),
        dlcSection(opts),
      ].join("")
    : "";
  const options = sections ? `<div class="install-options">${sections}</div>` : "";
  const gogImportBtn = isGog
    ? `<button type="button" class="btn ghost" data-act="gog-import-existing" data-id="${esc(appName)}">${t("settings.importInstalled")}</button>`
    : "";
  const footerAlt = ubiBlocked ? "" : gogImportBtn || clientInstall;
  const dialogTitle = ubiBlocked
    ? esc(t("external.ubisoftTitle"))
    : opts?.hasOptions
      ? esc(t("install.titleWithGame", { game: s.title }))
      : t("install.title");
  installRoot.innerHTML = `
    <div class="selective-overlay" data-act="install-overlay-close">
      <div class="selective-dialog install-dialog">
        <div class="selective-header">
          <h2>${dialogTitle}</h2>
          <button class="manage-head-close" data-act="install-cancel" title="${t("common.close")}">${icon("x", 16)}</button>
        </div>
        <div class="install-body">
          <div class="install-game-row">
            <div class="install-cover">${epicArt(s)}</div>
            <div class="install-game-info">
              <div class="install-game-title">${esc(s.title)}</div>
              ${ubiBlocked
                ? `<div class="install-game-sub">${esc(t("accounts.ubiDirectInstallHint"))}</div>`
                : `<div class="install-game-stats${loading ? " is-loading" : ""}">
                    <span>${t("selective.downloadSize")}: ${sizeValue(downloadBytes)}</span>
                    <span>${t("selective.storageSize")}: ${sizeValue(diskBytes)}</span>
                  </div>`}
            </div>
          </div>

          ${isEa && S.installDialogEaOoa ? `<div class="install-ea-note is-direct">${icon("check", 14)}<span>${esc(t("ea.launchNeedsClient"))}</span></div>` : ""}
          ${isEa && S.installDialogEaLegacy ? `<div class="install-ea-note is-direct">${icon("check", 14)}<span>${esc(t("ea.launchMode.directDesc"))}</span></div>` : ""}
          ${ubiBlocked
            ? `<div class="install-ea-note">${icon("alert-triangle", 14)}<span>${esc(t("accounts.ubiClientRunning"))}</span></div>`
            : ""}

          ${isSteam
            ? `<div class="steam-install-setup">
                <div class="steam-install-section">
                  <div class="steam-install-section-head">
                    <span class="install-field-label">${t("steamDirect.libraryLabel")}</span>
                    ${S.steamDirectPlan?.installed ? "" : `<button type="button" class="steam-install-add" data-act="steam-library-add" ${loading || S.steamDirectBusy ? "disabled" : ""}>${icon("plus", 12)} ${t("steamDirect.addLibrary")}</button>`}
                  </div>
                  <div class="steam-install-libraries" role="group" aria-label="${t("steamDirect.libraryLabel")}">
                    ${S.steamDirectLibraries.map((lib) => {
                      const selected = lib.path === S.steamDirectLibrary;
                      const folder = lib.path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || lib.path;
                      const rawName = lib.label || folder;
                      const name = rawName ? rawName.charAt(0).toUpperCase() + rawName.slice(1) : rawName;
                      return `<button type="button" class="steam-install-lib${selected ? " is-selected" : ""}" data-act="steam-install-library" data-path="${esc(lib.path)}" aria-pressed="${selected ? "true" : "false"}" ${loading ? "disabled" : ""}>
                        <span class="steam-install-lib-icon">${icon("hard-drive", 15)}</span>
                        <span class="steam-install-lib-text">
                          <span class="steam-install-lib-title"><span class="steam-install-lib-name">${esc(name)}</span>${lib.isDefault ? `<span class="steam-install-lib-tag">${esc(t("steamDirect.defaultLibrary"))}</span>` : ""}</span>
                          <span class="steam-install-lib-path" title="${esc(lib.path)}">${esc(lib.path)}</span>
                          <span class="steam-install-lib-free tabular-nums">${esc(t("archive.freeSpace"))}: ${esc(lib.freeBytes == null ? t("move.unknown") : fmtBytes(lib.freeBytes))}</span>
                        </span>
                        <span class="steam-install-lib-check">${selected ? icon("check", 14) : ""}</span>
                      </button>`;
                    }).join("")}
                  </div>
                </div>
                <div class="steam-install-path">
                  <span class="steam-install-path-label">${icon("folder", 12)} ${t("install.finalPath")}</span>
                  <span class="steam-install-path-value" id="install-final-path">${esc(joinPath(joinPath(S.steamDirectLibrary || S.installDialogDir, "steamapps"), joinPath("common", S.installDialogFolder)))}</span>
                </div>
                <div class="steam-install-notes">
                  ${(S.steamDirectPlan?.warnings ?? []).map((warning) => `<div class="steam-install-note">${icon("info", 13)}<span>${esc(localizeMessage(warning))}</span></div>`).join("")}
                  <div class="steam-install-note">${icon("info", 13)}<span>${esc(t("steamDirect.installNote"))}</span></div>
                </div>
              </div>`
            : ubiBlocked ? "" : `<div class="install-field-label">${t("install.pathLabel")}</div>
          <div class="install-path-row">
            <div class="install-path-input-wrap">
              ${icon("folder", 14)}
              <input id="install-dir-input" class="install-path-input" value="${esc(S.installDialogDir)}" spellcheck="false" autocomplete="off" />
            </div>
            <button type="button" class="btn ghost" data-act="install-browse">${t("common.browse")}</button>
          </div>
          ${isGog
            ? `<div class="install-final-path">${t("gog.folderNote")}</div>`
            : `<div class="install-final-path">${t("install.finalPath")}: <span id="install-final-path">${esc(finalPath)}</span></div>`}`}

          ${options}

          ${isGog
            ? `<div class="install-prefs">
                ${S.installDialogLanguages.length > 1
                  ? `<label class="install-check-row">
                      <span>${t("settings.language")}</span>
                      <select class="input" data-act="install-select-language" style="max-width: 220px">
                        ${S.installDialogLanguages.map((code) => `<option value="${esc(code)}" ${code === S.installDialogLanguage ? "selected" : ""}>${esc(code)}</option>`).join("")}
                      </select>
                    </label>`
                  : ""}
                ${s.dlcCount
                  ? `<label class="install-check-row">
                      <input type="checkbox" class="selective-checkbox" data-act="install-toggle-dlcs" ${S.installDialogWithDlcs ? "checked" : ""} />
                      <span>${t("drawer.dlcs")}</span>
                    </label>`
                  : ""}
              </div>`
            : isEa || isUbi || isAmazon || isSteam ? "" : `<div class="install-prefs">
            <label class="install-check-row">
              <input type="checkbox" class="selective-checkbox" data-act="install-toggle-autoupdate" ${S.installDialogAutoUpdate ? "checked" : ""} />
              <span>${t("install.autoUpdate")}</span>
            </label>
            ${IS_WINDOWS
              ? `<label class="install-check-row">
                <input type="checkbox" class="selective-checkbox" data-act="install-toggle-shortcut" ${S.installDialogShortcut ? "checked" : ""} />
                <span>${t("manage.createShortcut")}</span>
              </label>`
              : ""}
          </div>`}
        </div>
        ${ubiBlocked
          ? `<div class="install-footer is-stacked">
          <button type="button" class="btn primary install-choice-btn" data-act="install-close-ubi-client" data-id="${esc(appName)}" data-gp-default ${S.installDialogUbiClosingClient ? "disabled" : ""}>
            ${icon("download", 14)} ${t("accounts.ubiCloseAndContinue")}
          </button>
          <button type="button" class="btn ghost install-choice-btn" data-act="install-client" data-id="${esc(appName)}">
            ${icon("external", 14)} ${t("accounts.ubiClientInstall")}
          </button>
        </div>`
          : `<div class="install-footer">
          ${footerAlt ? `<div class="install-footer-alt">${footerAlt}</div>` : ""}
          <div class="install-footer-main">
            <button type="button" class="btn primary" data-act="install-confirm" data-id="${esc(appName)}" data-gp-default ${loading ? "disabled" : ""}>
              ${icon("download", 14)} ${(isEa && S.installDialogEaUpdate) || (appName.startsWith("steam::") && S.steamDirectPlan?.installed) ? t("common.update") : t("common.install")}
            </button>
          </div>
        </div>`}
      </div>
    </div>`;
}

/** Live preview of the final folder while the user edits the path input. */
export function updateInstallFinalPath(): void {
  const input = document.getElementById("install-dir-input") as HTMLInputElement | null;
  const el = document.getElementById("install-final-path");
  if (!el) return;
  const dir = input ? input.value : S.installDialogDir;
  el.textContent = joinPath(dir, S.installDialogFolder);
}

/** Native folder picker for the base install directory. */
export async function browseInstallDir(): Promise<void> {
  const input = document.getElementById("install-dir-input") as HTMLInputElement | null;
  const current = input?.value || S.installDialogDir;
  try {
    const picked = await epicSelectFolderDialog(current || null);
    if (!picked) return;
    S.installDialogDir = picked;
    if (input) input.value = picked;
    updateInstallFinalPath();
  } catch {
    // User cancelled or the picker failed; keep the current value.
  }
}

/** Confirms the dialog: persists preferences and starts the install flow. */
export async function confirmInstall(): Promise<void> {
  const appName = S.installDialogAppName;
  if (!appName) return;
  const input = document.getElementById("install-dir-input") as HTMLInputElement | null;
  const dir = (input?.value ?? S.installDialogDir).trim() || null;
  const hasOptions = S.installDialogHasOptions;

  if (appName.startsWith("steam::")) {
    const appId = appName.slice(7);
    const plan = S.steamDirectPlan;
    const name = plan?.name || summaryOf(appName)?.title || appId;
    const library = S.steamDirectLibrary || plan?.libraryPath || null;
    const language = S.steamDirectLanguage || plan?.language || null;
    const meta = { appName, title: name, library, language, plan };
    closeInstallDialog();
    if (S.steamDirectInstalling.has(appId)) {
      setView("downloads");
      return;
    }
    S.steamDirectJobMeta[appId] = meta;
    S.steamDirectInstalling.add(appId);
    S.steamDirectApps[appId] = { appName, title: name };
    S.steamDirectProgress[appId] = {
      appId,
      name,
      phase: "downloading",
      doneBytes: 0,
      // An installed update's delta is only known once the backend compares
      // manifests; do not flash the full install size before the first event.
      totalBytes: plan?.installed ? 0 : plan?.installBytes || 0,
      bytesPerSec: 0,
      filesDone: 0,
      totalFiles: 0,
      file: "",
    };
    updateBadge("full");
    setView("downloads");
    try {
      // Keep any paused entry until the job actually succeeds: a failed run
      // emits steam-direct-failed, where Resume must still be available.
      await steamDirectInstall(appId, library, language);
    } catch (e) {
      S.steamDirectInstalling.delete(appId);
      delete S.steamDirectProgress[appId];
      delete S.steamDirectApps[appId];
      delete S.steamDirectJobMeta[appId];
      updateBadge("full");
      toast(localizeMessage(String(e)), "err");
      scheduleRender();
    }
    return;
  }

  if (appName.startsWith("ubisoft::")) {
    const running = await companionRunningClients().catch(() => [] as string[]);
    if (running.includes("ubisoft")) {
      showUbiClientRunningDialog(appName, S.ubiInstallName || summaryOf(appName)?.title || appName.slice(9));
      return;
    }
    const productId = S.ubiInstallProductId;
    const name = S.ubiInstallName;
    const totalBytes = S.installDialogDiskSize;
    const finalDir = dir ? joinPath(dir, S.installDialogFolder) : null;
    closeInstallDialog();
    if (!productId) return;
    if (S.ubiDirectInstalling.has(productId)) {
      setView("downloads");
      return;
    }
    S.ubiDirectInstalling.add(productId);
    S.ubiDirectApps[productId] = { appName, title: name || summaryOf(appName)?.title || `#${productId}` };
    S.ubiDirectProgress[productId] = {
      productId,
      doneBytes: 0,
      totalBytes,
      bytesPerSecond: 0,
      etaSeconds: 0,
      filesDone: 0,
      totalFiles: 0,
      file: "",
    };
    updateBadge("full");
    setView("downloads");
    try {
      await ubiDirectInstall(productId, finalDir || undefined);
    } catch (e) {
      S.ubiDirectInstalling.delete(productId);
      delete S.ubiDirectProgress[productId];
      delete S.ubiDirectApps[productId];
      updateBadge("full");
      toast(localizeMessage(`${name}: ${String(e)}`), "err");
      scheduleRender();
    }
    return;
  }

  if (appName.startsWith("ea::")) {
    const gameId = appName.slice(4);
    const s = summaryOf(appName);
    const finalDir = dir ? joinPath(dir, S.installDialogFolder) : null;
    closeInstallDialog();
    if (S.eaContentInstalling.has(gameId)) {
      setView("downloads");
      return;
    }
    S.eaContentInstalling.add(gameId);
    S.eaContentProgress[gameId] = {
      id: gameId,
      offerId: "",
      name: s?.title || gameId,
      phase: "planning",
      files: 0,
      bytes: 0,
      skipped: 0,
      skippedBytes: 0,
      doneBytes: 0,
      totalFiles: 0,
      totalBytes: 0,
    };
    updateBadge("full");
    setView("downloads");
    try {
      await eaContentInstall(gameId, finalDir, eaLocale(currentLanguage()));
    } catch (e) {
      S.eaContentInstalling.delete(gameId);
      delete S.eaContentProgress[gameId];
      updateBadge("full");
      toast(localizeMessage(String(e)), "err");
      scheduleRender();
    }
    return;
  }

  if (appName.startsWith("gog::")) {
    const language = S.installDialogLanguage;
    closeInstallDialog();
    // gogdl appends the game's own install folder to this base.
    try {
      await gogInstallOrQueue(appName, dir ?? undefined, language, {
        withDlcs: S.installDialogWithDlcs,
      });
    } catch (e) {
      toast(localizeMessage(String(e)), "err");
    }
    updateBadge("full");
    return;
  }

  if (appName.startsWith("amazon::")) {
    closeInstallDialog();
    // The dialog's base is this install's folder; the Settings value stays as
    // the default for every other Amazon game.
    await installAmazonGame(appName.slice(8), dir || undefined);
    return;
  }

  try {
    const st = await epicGetGameSettings(appName);
    if (st.autoUpdate !== S.installDialogAutoUpdate) {
      st.autoUpdate = S.installDialogAutoUpdate;
      await epicSaveGameSettings(st);
    }
  } catch {
    // Preferences are best-effort; never block the install.
  }
  if (IS_WINDOWS && S.installDialogShortcut) S.pendingShortcutApps.add(appName);
  S.selectiveInstallDir = dir;
  if (hasOptions) {
    const opts = dialogOptions(appName);
    if (opts) {
      // The dialog already holds the selection; applySelectiveInstall reads it
      // from state before closing the dialog.
      const tags = Array.from(S.selectedInstallTags);
      const dlcs = Array.from(S.selectedDlcAppIds);
      await applySelectiveInstall(appName, tags, dlcs);
    } else {
      // Options failed to load after the first check: the standalone modal can
      // retry them instead of starting an install with an empty selection.
      closeInstallDialog();
      await openSelectiveModal(appName);
      return;
    }
  } else {
    await epicInstall(appName, dir);
  }
  closeInstallDialog();
}

/** Closes the dialog and resets its state. */
export function closeInstallDialog(): void {
  S.installDialogAppName = null;
  S.installDialogLoading = false;
  S.installDialogUbiClientRunning = false;
  S.installDialogUbiClosingClient = false;
  S.installDialogHasOptions = false;
  S.installDialogLanguages = [];
  S.steamDirectPlan = null;
  S.steamDirectLibraries = [];
  S.steamDirectLibrary = "";
  S.selectiveInstallOptions = null;
  S.selectiveInstallDir = null;
  S.selectedInstallTags.clear();
  S.selectedDlcAppIds.clear();
  if (installRoot) installRoot.innerHTML = "";
}
