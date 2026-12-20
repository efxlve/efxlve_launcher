/**
 * Click delegation handlers for Epic and GOG authentication and account actions.
 */

import { openUrl } from "@tauri-apps/plugin-opener";
import { toast } from "../../../core/toast";
import { askConfirm } from "../../../core/confirm-dialog";
import { summaryOf } from "../../../core/selectors";
import { EPIC_LOGIN_URL, epicLoginOpen, epicSelectFolderDialog } from "../../../epic";
import {
  epicDoImport,
  epicDoLogin,
  epicDoLogout,
  epicDownload,
  extractAuthCode,
  refreshEpic,
  syncEpicLibrary,
} from "../../auth/auth-actions";
import {
  cancelAddAccount,
  promptAddAccount,
  removeSavedAccount,
  switchAccount,
} from "../../auth/account-switcher";
import { prefetchVisibleAchievements } from "../../drawer/game-prefetch";
import { openInstallDialog } from "../../install/install-dialog";
import {
  extractGogAuthCode,
  gogLoginWithCode,
  gogLogoutAction,
  openGogLoginPage,
  syncGogLibrary,
} from "../../auth/gog-auth-actions";
import {
  cancelAddGogAccount,
  promptAddGogAccount,
  removeSavedGogAccount,
  switchGogAccount,
} from "../../auth/gog-account-switcher";
import {
  amazonLogoutAction,
  beginAmazonLogin,
  cancelAddAmazonAccount,
  finishAmazonLogin,
  importAmazonGame,
  installAmazonGame,
  playAmazonGame,
  promptAddAmazonAccount,
  removeSavedAmazonAccount,
  reopenAmazonLogin,
  stopAmazonGame,
  switchAmazonAccount,
  uninstallAmazonGame,
} from "../../auth/amazon-auth-actions";
import {
  cancelAddItchAccount,
  cancelItchInstall,
  importItchFolder,
  installItchGame,
  loginItchWithApiKey,
  logoutItch,
  openItchApiKeys,
  playItchGame,
  promptAddItchAccount,
  refreshItchSession,
  removeSavedItchAccount,
  repairItchGame,
  stopItchGame,
  switchItchAccount,
  uninstallItchGame,
} from "../../auth/itch-auth-actions";
import { t as i18nT } from "../../../i18n";
import { S } from "../../../core/state";
import { gogDetectGalaxyGames, gogSyncGalaxyInstalled } from "../../../gog";
import { render } from "../../../core/render";
import { pushNavHistory, updateBadge } from "../../../core/nav";
import { setView } from "../../store/store-view";
import { syncUncachedLibraryIgdb } from "../../../core/game-ratings";
import { loadSteamLibrary } from "../../library/steam-library";
import { loadCompanionLibrary } from "../../library/companion-library";
import { removeItchQueuedId } from "../../../core/itch-queue";

export function handleAuthAction(act: string | undefined, _t: HTMLElement, id?: string): boolean {
  if (!act) return false;

  switch (act) {
    case "epic-open-login":
      // The child webview carries Epic's own login page and hands the code
      // back automatically; the external page stays as a fallback when a
      // platform cannot create the child. "Add account" must start from a
      // fresh jar, or Epic silently re-issues the current account's code.
      void epicLoginOpen(S.accountsAddMode).catch((e: unknown) => {
        toast(String(e), "err");
        void openUrl(EPIC_LOGIN_URL).catch((err: unknown) => toast(String(err), "err"));
      });
      return true;

    case "epic-connect":
      setView("accounts");
      pushNavHistory({ view: "accounts" });
      render();
      // The first Epic action needs legendary; start its one-time download
      // instead of asking the player to install a separate tool by hand.
      if (S.setupInfo?.needsDownload || S.epicPhase === "setup") void epicDownload();
      return true;

    case "epic-do-login": {
      const input = document.getElementById("epic-code") as HTMLInputElement | null;
      void epicDoLogin(input?.value ?? "");
      return true;
    }

    case "epic-import":
      void epicDoImport();
      return true;

    case "auth-paste":
      void (async () => {
        try {
          const text = await navigator.clipboard.readText();
          const code = extractAuthCode(text);
          const input = document.getElementById("epic-code") as HTMLInputElement | null;
          if (input && code) {
            input.value = code;
            input.focus();
            toast(i18nT("auth.codePasted"), "ok");
          } else {
            toast(i18nT("auth.pasteFailed"), "err");
          }
        } catch {
          toast(i18nT("auth.pasteFailed"), "err");
        }
      })();
      return true;

    case "auth-cancel":
      cancelAddAccount();
      return true;

    case "epic-logout":
      void epicDoLogout();
      return true;

    case "epic-refresh":
      // One refresh entry point keeps every store library in step.
      void syncEpicLibrary(true);
      if (S.gogAccount) void syncGogLibrary(true);
      // Steam reads its own manifests and the owned list, so it refreshes too.
      // The force flag bypasses the day-long owned-list cache: a purchase made
      // since the last fetch must appear without restarting the launcher.
      void loadSteamLibrary(true);
      // Linked clients keep their own installed set; re-read it so an external
      // uninstall or install shows up without restarting the launcher.
      void loadCompanionLibrary();
      // The visible covers may still be metadata-only; fill them after the
      // refresh has replaced the summary map.
      prefetchVisibleAchievements();
      void syncUncachedLibraryIgdb(2000);
      return true;

    case "epic-retry":
      void refreshEpic();
      return true;

    case "gog-open-login":
      void openGogLoginPage();
      return true;

    case "gog-do-login": {
      const input = document.getElementById("gog-code") as HTMLInputElement | null;
      void gogLoginWithCode(input?.value ?? "");
      return true;
    }

    case "gog-paste":
      void (async () => {
        try {
          const text = await navigator.clipboard.readText();
          const code = extractGogAuthCode(text);
          const input = document.getElementById("gog-code") as HTMLInputElement | null;
          if (input && code) {
            input.value = code;
            input.focus();
            toast(i18nT("auth.codePasted"), "ok");
          } else {
            toast(i18nT("auth.pasteFailed"), "err");
          }
        } catch {
          toast(i18nT("auth.pasteFailed"), "err");
        }
      })();
      return true;

    case "gog-logout":
      void gogLogoutAction();
      return true;

    case "amazon-open-login":
      void beginAmazonLogin();
      return true;

    case "amazon-reopen-login":
      reopenAmazonLogin();
      return true;

    case "amazon-do-login": {
      const input = document.getElementById("amazon-code") as HTMLInputElement | null;
      void finishAmazonLogin(input?.value ?? "");
      return true;
    }

    case "amazon-paste":
      void (async () => {
        try {
          const text = await navigator.clipboard.readText();
          const input = document.getElementById("amazon-code") as HTMLInputElement | null;
          if (input && text.trim()) {
            input.value = text.trim();
            input.focus();
            toast(i18nT("auth.codePasted"), "ok");
          } else {
            toast(i18nT("auth.pasteFailed"), "err");
          }
        } catch {
          toast(i18nT("auth.pasteFailed"), "err");
        }
      })();
      return true;

    case "amazon-logout":
      void amazonLogoutAction();
      return true;

    case "itch-open-keys":
      openItchApiKeys();
      return true;

    case "itch-do-login": {
      const input = document.getElementById("itch-api-key") as HTMLInputElement | null;
      void loginItchWithApiKey(input?.value ?? "");
      return true;
    }

    case "itch-paste":
      void (async () => {
        try {
          const text = await navigator.clipboard.readText();
          const input = document.getElementById("itch-api-key") as HTMLInputElement | null;
          if (input && text.trim()) {
            input.value = text.trim();
            input.focus();
            toast(i18nT("auth.codePasted"), "ok");
          } else {
            toast(i18nT("auth.pasteFailed"), "err");
          }
        } catch {
          toast(i18nT("auth.pasteFailed"), "err");
        }
      })();
      return true;

    case "itch-logout":
      void logoutItch();
      return true;

    case "itch-account-add":
      promptAddItchAccount();
      return true;

    case "itch-cancel-add":
      cancelAddItchAccount();
      return true;

    case "itch-switch":
      if (id) void switchItchAccount(Number(id));
      return true;

    case "itch-remove":
      if (id) void removeSavedItchAccount(Number(id));
      return true;

    case "itch-refresh":
      void refreshItchSession();
      return true;

    case "itch-import":
      void (async () => {
        const chosen = await epicSelectFolderDialog(null, i18nT("itch.importTitle")).catch(() => null);
        if (chosen) await importItchFolder(chosen);
      })();
      return true;

    case "itch-install":
      if (id) void installItchGame(Number(id));
      return true;

    case "itch-update":
      if (id) void installItchGame(Number(id), true);
      return true;

    case "itch-repair":
      if (id) void repairItchGame(Number(id));
      return true;

    case "itch-uninstall":
      if (id) void uninstallItchGame(Number(id));
      return true;

    case "itch-play":
      if (id) void playItchGame(Number(id));
      return true;

    case "itch-stop":
      if (id) void stopItchGame(Number(id));
      return true;

    case "itch-cancel":
      void cancelItchInstall();
      return true;

    case "itch-queue-remove":
      if (id) {
        removeItchQueuedId(Number(id));
        updateBadge("full");
        render();
      }
      return true;

    case "amazon-install":
      if (id) {
        // A new install opens the shared dialog (folder and download size);
        // an update keeps the recorded folder and starts immediately.
        const key = `amazon::${id}`;
        if (summaryOf(key)?.installed) void installAmazonGame(id);
        else void openInstallDialog(key);
      }
      return true;

    case "amazon-import":
      if (id) {
        void (async () => {
          const chosen = await epicSelectFolderDialog(null, i18nT("amazon.importTitle")).catch(() => null);
          if (!chosen) return;
          await importAmazonGame(id, chosen);
        })();
      }
      return true;

    case "amazon-account-add":
      promptAddAmazonAccount();
      return true;

    case "amazon-cancel-add":
      cancelAddAmazonAccount();
      return true;

    case "amazon-account-switch":
      if (id) void switchAmazonAccount(id);
      return true;

    case "amazon-account-remove":
      if (id) void removeSavedAmazonAccount(id);
      return true;

    case "amazon-play":
      if (id) void playAmazonGame(id);
      return true;

    case "amazon-stop":
      if (id) void stopAmazonGame(id);
      return true;

    case "amazon-uninstall":
      if (id) {
        void askConfirm({
          title: i18nT("manage.uninstallTitle"),
          name: summaryOf(id)?.title || summaryOf(`amazon::${id}`)?.title || id,
          body: i18nT("confirm.uninstallBody"),
          confirm: i18nT("common.uninstall"),
          cancel: i18nT("common.cancel"),
        }).then((ok) => {
          if (ok) void uninstallAmazonGame(id);
        });
      }
      return true;

    case "gog-account-switch":
      if (id) void switchGogAccount(id);
      return true;

    case "gog-account-remove":
      if (id) void removeSavedGogAccount(id);
      return true;

    case "gog-account-add":
      promptAddGogAccount();
      return true;

    case "gog-galaxy-scan":
      void (async () => {
        S.gogGalaxyDetected = await gogDetectGalaxyGames().catch(() => []);
        render();
      })();
      return true;

    case "gog-galaxy-import":
      void (async () => {
        S.gogGalaxySyncing = true;
        render();
        try {
          const count = await gogSyncGalaxyInstalled();
          toast(
            count > 0 ? i18nT("settings.gogGalaxyImported", { count }) : i18nT("settings.gogGalaxyNone"),
            count > 0 ? "ok" : "",
          );
          S.gogGalaxyDetected = await gogDetectGalaxyGames().catch(() => []);
          // Re-hydrate the GOG library so the imported games show as installed.
          await syncGogLibrary();
        } catch (e) {
          toast(String(e), "err");
        } finally {
          S.gogGalaxySyncing = false;
          render();
        }
      })();
      return true;

    case "gog-auth-cancel":
      cancelAddGogAccount();
      return true;

    case "account-switch":
      if (id) void switchAccount(id);
      return true;

    case "account-remove":
      if (id) void removeSavedAccount(id);
      return true;

    case "account-add":
      promptAddAccount();
      return true;

    default:
      return false;
  }
}
