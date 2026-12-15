/**
 * Click delegation handlers for the Steam integration: detection hand-off,
 * Settings shortcuts and the account sign-in flow (ROADMAP Â§13).
 */

import { closeAllModals, render, scheduleRender } from "../../../core/render";
import { loadEpicAchSummaries } from "../../../core/achievement-summaries";
import { pushNavHistory, updateBadge } from "../../../core/nav";
import { setView } from "../../store/store-view";
import { S } from "../../../core/state";
import { toast } from "../../../core/toast";
import { askConfirm } from "../../../core/confirm-dialog";
import { summaryOf } from "../../../core/selectors";
import { localizeMessage, t as i18nT } from "../../../i18n";
import {
  steamDirectCancel,
  steamDirectCheckUpdate,
  steamDirectSetEnabled,
  steamDirectUninstall,
  steamDirectVerify,
  steamGameAction,
  steamLaunchGame,
  steamOpenClient,
  steamOpenDownloads,
  steamSetApiKey,
  steamWatchSession,
} from "../../../steam";
import { closeInstallDialog, openInstallDialog, renderInstallDialog } from "../../install/install-dialog";
import { closeManagePopup } from "../../manage/manage-view";
import {
  beginSteamDirectQr,
  cancelSteamDirectQr,
  clearSteamDirectUpdate,
  hydrateSteamDirectStatus,
  loginSteamDirectLocal,
  logoutSteamDirect,
  refreshSteamDirectUpdates,
  setSteamDirectUpdate,
} from "../../steam-direct/steam-direct-actions";
import {
  beginSteamQrLogin,
  cancelSteamLogin,
  logoutSteam,
  promptSteamCodeMode,
  promptSteamLogin,
  submitSteamCredentials,
  submitSteamGuardCode,
  syncSteamOwnedGames,
} from "../../auth/steam-auth-actions";
import {
  checkAndPollSteamDownloads,
  loadSteamLibrary,
  refreshSteamInstalled,
  refreshSteamStatus,
  scheduleSteamLibraryResync,
} from "../../library/steam-library";
import { loadSettingsView } from "../../settings/settings-view";
import {
  removeSavedSteamAccount,
  switchSteamAccount,
} from "../../auth/steam-account-switcher";

export function handleSteamAction(act: string | undefined, target: HTMLElement, id?: string): boolean {
  if (!act) return false;

  switch (act) {
    case "steam-action": {
      const mode = target.dataset.mode === "install"
        || target.dataset.mode === "update"
        || target.dataset.mode === "uninstall"
        || target.dataset.mode === "validate"
        ? target.dataset.mode
        : "launch";
      if (id) {
        // Direct downloads own install/update when the experimental switch is
        // on; launch/uninstall/validate keep their Steam hand-off until the
        // direct Manage actions are used explicitly.
        if (S.steamDirectEnabled && (mode === "install" || mode === "update")) {
          void openInstallDialog(`steam::${id}`);
          return true;
        }
        const run = () =>
          void (mode === "launch" ? steamLaunchGame(id) : steamGameAction(id, mode))
            .then(() => {
              toast(i18nT("steam.opening"), "");
              if (mode === "launch" && S.steamExitAfterPlay) {
                void steamWatchSession(id).catch(() => {});
              }
              if (mode === "update") {
                setTimeout(() => {
                  void steamOpenDownloads().catch(() => {});
                }, 1000);
              }
              if (mode === "update" || mode === "install") {
                setTimeout(() => {
                  void refreshSteamInstalled().then(() => checkAndPollSteamDownloads());
                }, 1200);
              }
              // Install/uninstall/validate finish inside the Steam client, so the
              // grid is re-read once instead of trusting the instant hand-off.
              if (mode !== "launch") scheduleSteamLibraryResync(mode === "update" ? 2500 : 6000);
            })
            .catch((e: unknown) => toast(String(e), "err"));
        // Uninstall asks first: Steam's own flow then removes the files.
        if (mode === "uninstall") {
          void askConfirm({
            title: i18nT("manage.uninstallTitle"),
            name: summaryOf(`steam::${id}`)?.title || id,
            body: i18nT("confirm.uninstallBody"),
            confirm: i18nT("common.uninstall"),
            cancel: i18nT("common.cancel"),
          }).then((ok) => {
            if (ok) run();
          });
        } else {
          run();
        }
      }
      return true;
    }

    case "steam-client-install":
      closeInstallDialog();
      if (id) {
        const steamId = id.startsWith("steam::") ? id.slice(7) : id;
        void steamGameAction(steamId, "install")
          .then(() => {
            toast(i18nT("steam.opening"), "");
            scheduleSteamLibraryResync(6000);
          })
          .catch((e: unknown) => toast(String(e), "err"));
      }
      return true;

    case "steam-install-library": {
      const path = target.dataset.path || "";
      if (path) {
        S.steamDirectLibrary = path;
        renderInstallDialog();
      }
      return true;
    }

    case "toggle-steam-direct": {
      const enabled = (target as HTMLInputElement).checked;
      S.steamDirectEnabled = enabled;
      if (S.steamDirectStatus) S.steamDirectStatus.enabled = enabled;
      void steamDirectSetEnabled(enabled)
        .then(() => (enabled ? hydrateSteamDirectStatus() : undefined))
        .then(() => {
          if (enabled && S.steamDirectStatus?.auth.state === "signed_in") {
            void refreshSteamDirectUpdates();
          }
          render();
        })
        .catch((e: unknown) => toast(String(e), "err"));
      render();
      return true;
    }

    case "steam-direct-qr-start":
      void beginSteamDirectQr();
      return true;

    case "steam-direct-qr-cancel":
      void cancelSteamDirectQr();
      return true;

    case "steam-direct-login-local":
      void loginSteamDirectLocal();
      return true;

    case "steam-direct-logout":
      void logoutSteamDirect();
      return true;

    case "steam-direct-cancel":
      if (id) {
        void steamDirectCancel(id).catch((e: unknown) => toast(localizeMessage(String(e)), "err"));
      }
      return true;

    case "steam-direct-check-update": {
      if (!id) return true;
      const row = target.closest(".row");
      const status = row?.querySelector<HTMLElement>("[data-steam-direct-status]");
      if (status) status.textContent = i18nT("manage.ubiUpdateChecking");
      void steamDirectCheckUpdate(id)
        .then((update) => {
          setSteamDirectUpdate(update);
          if (status) {
            status.textContent = update.updateAvailable
              ? i18nT("manage.ubiUpdateAvailable")
              : i18nT("manage.ubiUpToDate");
          }
          if (update.updateAvailable) {
            const actions = row?.querySelector(".row-actions");
            if (actions && !actions.querySelector("[data-act='steam-direct-update']")) {
              actions.insertAdjacentHTML(
                "beforeend",
                `<button class="btn primary small" data-act="steam-direct-update" data-id="${id}">${i18nT("manage.ubiUpdateApply")}</button>`,
              );
            }
          }
        })
        .catch((e: unknown) => {
          const text = localizeMessage(String(e));
          if (status) status.textContent = text;
          toast(text, "err");
        });
      return true;
    }

    case "steam-direct-update":
      if (id) void openInstallDialog(`steam::${id}`);
      return true;

    case "steam-direct-verify": {
      if (!id) return true;
      const row = target.closest(".row");
      const status = row?.querySelector<HTMLElement>("[data-steam-direct-status]");
      if (status) status.textContent = i18nT("manage.verifying");
      toast(i18nT("manage.verifying"), "");
      void steamDirectVerify(id, false)
        .then((report) => {
          const failed = report.missing + report.corrupt > 0;
          const text = failed
            ? i18nT("steamDirect.verifyProblems", {
                missing: report.missing,
                corrupt: report.corrupt,
              })
            : i18nT("verify.successDetail");
          if (status) status.textContent = text;
          toast(text, failed ? "err" : "ok");
          if (failed) {
            const actions = row?.querySelector(".row-actions");
            if (actions && !actions.querySelector("[data-act='steam-direct-repair']")) {
              actions.insertAdjacentHTML(
                "beforeend",
                `<button class="btn primary small" data-act="steam-direct-repair" data-id="${id}">${i18nT("manage.eaContentRepair")}</button>`,
              );
            }
          }
        })
        .catch((e: unknown) => {
          const text = localizeMessage(String(e));
          if (status) status.textContent = text;
          toast(text, "err");
        });
      return true;
    }

    case "steam-direct-repair": {
      if (!id || S.steamDirectVerifying.has(id)) return true;
      S.steamDirectVerifying.add(id);
      const appName = `steam::${id}`;
      const title = summaryOf(appName)?.title || id;
      S.steamDirectInstalling.add(id);
      S.steamDirectApps[id] = { appName, title };
      S.steamDirectProgress[id] = {
        appId: id,
        name: title,
        phase: "repair",
        doneBytes: 0,
        totalBytes: 0,
        bytesPerSec: 0,
        filesDone: 0,
        totalFiles: 0,
        file: "",
      };
      updateBadge("progress");
      if (S.view !== "downloads") scheduleRender();
      void steamDirectVerify(id, true)
        .then((report) => {
          const text = report.repaired > 0
            ? i18nT("steamDirect.repairedCount", { count: report.repaired })
            : i18nT("manage.ubiUpToDate");
          toast(text, "ok");
          const status = document.querySelector<HTMLElement>("[data-steam-direct-status]");
          if (status) status.textContent = text;
          void refreshSteamInstalled().then(() => loadSteamLibrary(false));
        })
        .catch((e: unknown) => toast(localizeMessage(String(e)), "err"))
        .finally(() => {
          S.steamDirectVerifying.delete(id);
          S.steamDirectInstalling.delete(id);
          delete S.steamDirectApps[id];
          delete S.steamDirectProgress[id];
          updateBadge("full");
          scheduleRender();
        });
      return true;
    }

    case "steam-direct-uninstall": {
      if (!id) return true;
      const appName = target.dataset.app || `steam::${id}`;
      const title = summaryOf(appName)?.title || id;
      void askConfirm({
        title: i18nT("manage.uninstallTitle"),
        name: title,
        body: i18nT("steamDirect.uninstallConfirm"),
        confirm: i18nT("common.uninstall"),
        cancel: i18nT("common.cancel"),
      }).then((ok) => {
        if (!ok) return;
        const button = target instanceof HTMLButtonElement ? target : null;
        if (button) button.disabled = true;
        void steamDirectUninstall(id, true)
          .then(() => {
            clearSteamDirectUpdate(id);
            toast(i18nT("dl.uninstalled", { a1: title }), "ok");
            closeManagePopup();
            return loadSteamLibrary(true);
          })
          .catch((e: unknown) => {
            if (button?.isConnected) button.disabled = false;
            toast(localizeMessage(String(e)), "err");
          });
      });
      return true;
    }

    case "steam-open-client":
      void steamOpenClient().catch((e: unknown) => toast(String(e), "err"));
      return true;

    case "steam-open-downloads":
      void steamOpenDownloads().catch((e: unknown) => toast(String(e), "err"));
      return true;

    case "steam-open-settings":
      closeAllModals();
      S.settingsSection = "integrations";
      setView("settings");
      pushNavHistory({ view: "settings", settingsSection: "integrations" });
      render();
      void loadSettingsView();
      return true;

    case "save-steam-key": {
      const input = document.getElementById("settings-steam-key-input") as HTMLInputElement | null;
      const key = input?.value.trim() || "";
      void steamSetApiKey(key)
        .then(() => {
          S.steamApiKey = key || null;
          // Definitions-only caches were just dropped; repaint the summaries
          // so the library and profile pick up the new credentials.
          void loadEpicAchSummaries(true);
          toast(key ? i18nT("settings.steamKeySaved") : i18nT("settings.steamKeyRemoved"), "ok");
          render();
        })
        .catch((e: unknown) => toast(String(e), "err"));
      return true;
    }

    case "steam-refresh":
      // The Steam hydrator also fills S.steamGames / S.steamStatus for this
      // card, so one light pass keeps the Settings list and the grid in step
      // (a full integrations pass would re-scan EA/Ubisoft/Xbox as well).
      S.steamStatus = null;
      void loadSteamLibrary(true).then(() => render());
      return true;

    case "steam-scan":
      void refreshSteamStatus().then(() => render());
      return true;

    case "steam-login-start":
      promptSteamLogin();
      return true;

    case "steam-login-qr":
      void beginSteamQrLogin();
      return true;

    case "steam-qr-copy":
      if (S.steamQrUrl) {
        void navigator.clipboard
          .writeText(S.steamQrUrl)
          .then(() => toast(i18nT("steam.qrCopy"), "ok"))
          .catch(() => toast(S.steamQrUrl, ""));
      }
      return true;

    case "steam-login-submit":
      void submitSteamCredentials();
      return true;

    case "steam-login-code":
      void submitSteamGuardCode();
      return true;

    case "steam-login-code-mode":
      promptSteamCodeMode();
      return true;

    case "steam-login-cancel":
      cancelSteamLogin();
      return true;

    case "steam-logout":
      void logoutSteam();
      return true;

    case "steam-owned-refresh":
      void syncSteamOwnedGames(true);
      return true;

    case "steam-account-add":
      promptSteamLogin();
      return true;

    case "steam-account-switch":
      if (id) void switchSteamAccount(id);
      return true;

    case "steam-account-remove":
      if (id) void removeSavedSteamAccount(id);
      return true;

    default:
      return false;
  }
}
