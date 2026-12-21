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
import { askChoice, askConfirm } from "../../../core/confirm-dialog";
import { summaryOf } from "../../../core/selectors";
import { patchLibraryCardDom, refreshGameActionUi } from "../../../core/game-view";
import { localizeMessage, t as i18nT } from "../../../i18n";
import { noteDownloadInterrupted } from "../../downloads/finish-action";
import { epicPlay } from "../../../core/epic-actions";
import { esc } from "../../../core/utils";
import { icon } from "../../../core/icons";
import { IS_MACOS, IS_WINDOWS } from "../../../core/platform";

/** Path identity for comparing registered library folders on this host. */
function steamPathKey(value: string): string {
  const cleaned = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return IS_WINDOWS || IS_MACOS ? cleaned.toLowerCase() : cleaned;
}

/** True while any Steam Direct transfer, move or verification is active. */
function steamDirectBusyNow(): boolean {
  return (
    S.steamDirectBusy ||
    S.steamDirectInstalling.size > 0 ||
    S.steamDirectVerifying.size > 0 ||
    S.steamDirectMoving.size > 0
  );
}
import { epicSelectFolderDialog } from "../../../epic";
import {
  steamDirectCancel,
  steamDirectCheckUpdate,
  steamDirectCleanupPartial,
  steamDirectInstall,
  steamDirectLibraries,
  steamDirectMove,
  steamDirectRegisterLibrary,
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
  applySteamDirectUpdates,
  clearSteamDirectUpdate,
  hydrateSteamDirectStatus,
  persistSteamDirectPaused,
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
        // A Steam purchase whose installed copy lives in the EA App launches
        // through that backend. Handing the launch to Steam would install and
        // start the separate Steam version instead of the EA App copy.
        if (mode === "launch" && S.epicBackendLaunch.has(`steam::${id}`)) {
          void epicPlay(`steam::${id}`);
          return true;
        }
        // Direct downloads own install/update when the switch is on, and the
        // launcher's uninstall action uses the direct path too; launch and
        // validate keep their Steam hand-off.
        if (IS_WINDOWS && S.steamDirectEnabled && (mode === "install" || mode === "update")) {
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

    case "steam-library-add": {
      if (S.steamDirectBusy) return true;
      S.steamDirectBusy = true;
      if (S.installDialogAppName) renderInstallDialog();
      void (async () => {
        try {
          const picked = await epicSelectFolderDialog(null, i18nT("steamDirect.addLibraryTitle")).catch(
            () => null,
          );
          if (!picked) return;
          const libraries = await steamDirectRegisterLibrary(picked);
          S.steamDirectLibraries = libraries;
          const wanted = steamPathKey(picked);
          const match = libraries.find((lib) => steamPathKey(lib.path) === wanted);
          if (match) S.steamDirectLibrary = match.path;
          toast(i18nT("steamDirect.libraryAdded"), "ok");
        } catch (e) {
          toast(localizeMessage(String(e)), "err");
        } finally {
          S.steamDirectBusy = false;
          if (S.installDialogAppName) renderInstallDialog();
        }
      })();
      return true;
    }

    case "toggle-steam-direct": {
      if (!IS_WINDOWS) {
        render();
        return true;
      }
      const enabled = (target as HTMLInputElement).checked;
      S.steamDirectEnabled = enabled;
      if (S.steamDirectStatus) S.steamDirectStatus.enabled = enabled;
      if (!enabled) {
        applySteamDirectUpdates([]);
      }
      void steamDirectSetEnabled(enabled)
        .then(() => (enabled ? hydrateSteamDirectStatus() : undefined))
        .then(() => {
          if (enabled && S.steamDirectStatus?.auth.state === "signed_in") {
            void refreshSteamDirectUpdates();
          }
          render();
        })
        .catch((e: unknown) => {
          S.steamDirectEnabled = !enabled;
          if (S.steamDirectStatus) S.steamDirectStatus.enabled = !enabled;
          toast(localizeMessage(String(e)), "err");
          render();
        });
      render();
      return true;
    }

    case "steam-direct-cancel":
      if (id) {
        const moving = S.steamDirectMoving.has(id);
        // Cancel overrides a pause request: a paused row must not appear after
        // the user explicitly cancelled the job. A move keeps its paused row.
        // Cancelling a plain verify or repair only stops verification; it must
        // not touch a paused install/update row for the same app.
        const repairOnly =
          S.steamDirectVerifying.has(id) && S.steamDirectProgress[id]?.phase === "repair";
        const verifyOnly =
          S.steamDirectVerifying.has(id) && !S.steamDirectInstalling.has(id);
        if (!moving && !verifyOnly && !repairOnly) {
          S.steamDirectPauseRequested.delete(id);
          if (S.steamDirectInstalling.has(id)) S.steamDirectCleanupRequested.add(id);
          delete S.steamDirectPaused[id];
          persistSteamDirectPaused();
        }
        void steamDirectCancel(id).catch((e: unknown) => {
          S.steamDirectCleanupRequested.delete(id);
          toast(localizeMessage(String(e)), "err");
        });
      }
      return true;

    case "steam-direct-pause": {
      if (
        !id ||
        S.steamDirectVerifying.has(id) ||
        S.steamDirectPauseRequested.has(id) ||
        !S.steamDirectInstalling.has(id)
      ) {
        return true;
      }
      // The paused entry is created once the backend stops the job and emits
      // `steam-direct-failed`, so Resume cannot race the cancelled job.
      S.steamDirectPauseRequested.add(id);
      scheduleRender();
      void steamDirectCancel(id).catch((e: unknown) => {
        S.steamDirectPauseRequested.delete(id);
        toast(localizeMessage(String(e)), "err");
        scheduleRender();
      });
      return true;
    }

    case "steam-direct-resume": {
      if (!id) return true;
      const paused = S.steamDirectPaused[id];
      if (!paused || steamDirectBusyNow()) {
        return true;
      }
      if (!S.steamDirectEnabled) {
        toast(i18nT("steamDirect.disabled"), "");
        return true;
      }
      S.steamDirectJobMeta[id] = {
        appName: paused.appName,
        title: paused.title,
        library: paused.library,
        language: paused.language,
        plan: paused.plan,
      };
      S.steamDirectPauseRequested.delete(id);
      S.steamDirectInstalling.add(id);
      S.steamDirectApps[id] = { appName: paused.appName, title: paused.title };
      S.steamDirectProgress[id] = {
        appId: id,
        name: paused.title,
        phase: "downloading",
        doneBytes: 0,
        totalBytes: paused.totalBytes || (paused.plan?.installed ? 0 : paused.plan?.installBytes || 0),
        bytesPerSec: 0,
        filesDone: 0,
        totalFiles: 0,
        file: "",
      };
      updateBadge("full");
      setView("downloads");
      scheduleRender();
      // Keep the paused entry while the job runs; the Downloads view hides it
      // until the job succeeds or fails. A failure can then offer Resume again.
      void steamDirectInstall(id, paused.library, paused.language).catch((e: unknown) => {
        noteDownloadInterrupted();
        S.steamDirectInstalling.delete(id);
        delete S.steamDirectProgress[id];
        delete S.steamDirectApps[id];
        delete S.steamDirectJobMeta[id];
        updateBadge("full");
        toast(localizeMessage(String(e)), "err");
        scheduleRender();
      });
      return true;
    }

    case "steam-direct-paused-remove":
      if (id) {
        const paused = S.steamDirectPaused[id];
        void askConfirm({
          title: i18nT("steamDirect.removePaused"),
          name: paused?.title || id,
          body: i18nT("steamDirect.cleanupPartialConfirm"),
          confirm: i18nT("common.delete"),
          cancel: i18nT("common.cancel"),
        }).then((ok) => {
          if (!ok) return;
          void steamDirectCleanupPartial(
            id,
            paused?.library || paused?.plan?.libraryPath || null,
            paused?.plan?.installDir || null,
          )
            .then(() => {
              delete S.steamDirectPaused[id];
              S.steamDirectPauseRequested.delete(id);
              persistSteamDirectPaused();
              scheduleRender();
            })
            .catch((e: unknown) => toast(localizeMessage(String(e)), "err"));
        });
      }
      return true;

    case "steam-direct-move": {
      if (!id) return true;
      if (steamDirectBusyNow()) {
        toast(i18nT("steamDirect.busy"), "");
        return true;
      }
      S.steamDirectMoving.add(id);
      const moveButton = target.closest<HTMLButtonElement>("button");
      if (moveButton) moveButton.disabled = true;
      void (async () => {
        try {
          const libraries = await steamDirectLibraries();
          const game = S.steamGames.find((entry) => entry.appId === id);
          const normalize = steamPathKey;
          const current = normalize(
            (game?.library || "").replace(/[\\/]steamapps[\\/]?$/i, ""),
          );
          const options = libraries.filter((lib) => normalize(lib.path) !== current);
          const ADD_LIBRARY = "__efxlve_add_library__";
          const destination = await askChoice({
            title: i18nT("manage.moveTitle"),
            body: i18nT("steamDirect.moveChoose"),
            options: [
              ...options.map((lib) => ({
                value: lib.path,
                label: lib.label || lib.path,
                hint: lib.label ? lib.path : undefined,
                primary: lib.isDefault,
              })),
              {
                value: ADD_LIBRARY,
                label: i18nT("steamDirect.addLibrary"),
                hint: i18nT("steamDirect.addLibraryHint"),
                primary: options.length === 0,
              },
            ],
            cancel: i18nT("common.cancel"),
          });
          if (!destination) return;
          let target = destination;
          if (destination === ADD_LIBRARY) {
            const picked = await epicSelectFolderDialog(
              null,
              i18nT("steamDirect.addLibraryTitle"),
            ).catch(() => null);
            if (!picked) return;
            const refreshed = await steamDirectRegisterLibrary(picked);
            S.steamDirectLibraries = refreshed;
            const match = refreshed.find((lib) => normalize(lib.path) === normalize(picked));
            if (!match) {
              toast(i18nT("steamDirect.badLibrary"), "err");
              return;
            }
            toast(i18nT("steamDirect.libraryAdded"), "ok");
            target = match.path;
            if (normalize(target) === current) {
              toast(i18nT("steamDirect.sameLibrary"), "");
              return;
            }
          }
          const moved = await steamDirectMove(id, target);
          toast(
            i18nT("steamDirect.moveDone", { name: moved.name, library: moved.toLibrary }),
            "ok",
          );
          if (moved.leftoverSource) {
            toast(
              i18nT("steamDirect.moveLeftover", {
                name: moved.name,
                path: moved.leftoverSource,
              }),
              "",
            );
          }
          const paused = S.steamDirectPaused[id];
          if (paused) {
            paused.library = moved.toLibrary;
            if (paused.plan) {
              paused.plan = {
                ...paused.plan,
                libraryPath: moved.toLibrary,
                targetPath: moved.installDir,
                installedLibrary: moved.toLibrary,
                installedDir: moved.installDir,
              };
            }
            persistSteamDirectPaused();
          }
          closeManagePopup();
          await loadSteamLibrary(true);
        } catch (e) {
          toast(localizeMessage(String(e)), "err");
        } finally {
          S.steamDirectMoving.delete(id);
          if (moveButton?.isConnected) moveButton.disabled = false;
        }
      })();
      return true;
    }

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
                `<button class="btn primary small" data-act="steam-direct-update" data-id="${esc(id)}">${i18nT("manage.ubiUpdateApply")}</button>`,
              );
            }
          } else {
            row?.querySelector("[data-act='steam-direct-update']")?.remove();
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
      if (steamDirectBusyNow()) {
        toast(i18nT("steamDirect.busy"), "");
        return true;
      }
      S.steamDirectVerifying.add(id);
      const verifyRow = target.closest(".row");
      const verifyStatus = verifyRow?.querySelector<HTMLElement>("[data-steam-direct-status]");
      const verifyButton = target instanceof HTMLButtonElement ? target : null;
      if (verifyButton) verifyButton.disabled = true;
      const verifyActions = verifyRow?.querySelector<HTMLElement>(".row-actions");
      const verifyCancel = verifyActions?.querySelector<HTMLElement>(
        "[data-act='steam-direct-cancel']",
      ) ?? null;
      let verifyCancelButton: HTMLButtonElement | null = null;
      if (verifyActions && !verifyCancel) {
        verifyActions.insertAdjacentHTML(
          "beforeend",
          `<button class="btn ghost small" data-act="steam-direct-cancel" data-id="${esc(id)}">${icon("x", 13)} ${i18nT("common.cancel")}</button>`,
        );
        verifyCancelButton = verifyActions.querySelector<HTMLButtonElement>(
          "[data-act='steam-direct-cancel']",
        );
      }
      if (verifyStatus) verifyStatus.textContent = i18nT("manage.verifying");
      toast(i18nT("manage.verifying"), "");
      void steamDirectVerify(id, false)
        .then((report) => {
          const failed = report.missing + report.corrupt > 0;
          const badFiles = report.badFiles ?? [];
          const badPreview = badFiles.length
            ? ` · ${badFiles.slice(0, 3).join(", ")}${badFiles.length > 3 ? "…" : ""}`
            : "";
          const text = failed
            ? i18nT("steamDirect.verifyProblems", {
                missing: report.missing,
                corrupt: report.corrupt,
              }) + badPreview
            : i18nT("verify.successDetail");
          if (verifyStatus) {
            verifyStatus.textContent = text;
            verifyStatus.title = badFiles.join("\n");
          }
          toast(text, failed ? "err" : "ok");
          if (failed) {
            S.steamDirectNeedsRepair.add(id);
            const actions = verifyRow?.querySelector(".row-actions");
            if (actions && !actions.querySelector("[data-act='steam-direct-repair']")) {
              actions.insertAdjacentHTML(
                "beforeend",
                `<button class="btn primary small" data-act="steam-direct-repair" data-id="${esc(id)}">${i18nT("manage.eaContentRepair")}</button>`,
              );
            }
          } else {
            S.steamDirectNeedsRepair.delete(id);
            verifyRow?.querySelector("[data-act='steam-direct-repair']")?.remove();
          }
        })
        .catch((e: unknown) => {
          const text = localizeMessage(String(e));
          if (verifyStatus) verifyStatus.textContent = text;
          toast(text, "err");
        })
        .finally(() => {
          S.steamDirectVerifying.delete(id);
          S.steamDirectInstalling.delete(id);
          S.steamDirectPauseRequested.delete(id);
          delete S.steamDirectProgress[id];
          delete S.steamDirectApps[id];
          delete S.steamDirectJobMeta[id];
          const verifiedApp = `steam::${id}`;
          const verifiedRow = summaryOf(verifiedApp);
          if (verifiedRow) verifiedRow.downloading = false;
          const mappedRow = S.allGamesMap.get(verifiedApp);
          if (mappedRow) mappedRow.downloading = false;
          if (S.view === "library") patchLibraryCardDom(verifiedApp);
          if (verifyButton?.isConnected) verifyButton.disabled = false;
          if (verifyCancelButton?.isConnected) verifyCancelButton.remove();
          S.steamDirectCleanupRequested.delete(id);
          updateBadge("full");
          scheduleRender();
        });
      return true;
    }

    case "steam-direct-repair": {
      if (!id) return true;
      if (steamDirectBusyNow()) {
        toast(i18nT("steamDirect.busy"), "");
        return true;
      }
      S.steamDirectVerifying.add(id);
      const repairRow = target.closest(".row");
      const repairButton = target instanceof HTMLButtonElement ? target : null;
      if (repairButton) repairButton.disabled = true;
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
      updateBadge("full");
      if (S.view !== "downloads") scheduleRender();
      void steamDirectVerify(id, true)
        .then((report) => {
          const text = report.repaired > 0
            ? i18nT("steamDirect.repairedCount", { count: report.repaired })
            : i18nT("manage.ubiUpToDate");
          toast(text, "ok");
          const status = repairRow?.querySelector<HTMLElement>("[data-steam-direct-status]");
          if (status) status.textContent = text;
          if (
            report.repaired > 0 ||
            (report.missing === 0 && report.corrupt === 0)
          ) {
            S.steamDirectNeedsRepair.delete(id);
          }
          void refreshSteamInstalled().then(() => loadSteamLibrary(false));
        })
        .catch((e: unknown) => {
          noteDownloadInterrupted();
          toast(localizeMessage(String(e)), "err");
        })
        .finally(() => {
          S.steamDirectVerifying.delete(id);
          S.steamDirectInstalling.delete(id);
          S.steamDirectPauseRequested.delete(id);
          // Repair cancels don't emit steam-direct-failed; drop the cleanup
          // marker here so a later failed job cannot consume a stale flag.
          S.steamDirectCleanupRequested.delete(id);
          if (repairButton?.isConnected) repairButton.disabled = false;
          delete S.steamDirectApps[id];
          delete S.steamDirectProgress[id];
          // A repair emits progress but not a done event; clear the library
          // card once here so it cannot keep a stale downloading state.
          const repaired = summaryOf(appName);
          if (repaired) repaired.downloading = false;
          const mapped = S.allGamesMap.get(appName);
          if (mapped) mapped.downloading = false;
          if (S.view === "library") patchLibraryCardDom(appName);
          updateBadge("full");
          scheduleRender();
        });
      return true;
    }

    case "steam-direct-uninstall": {
      if (!id) return true;
      if (steamDirectBusyNow()) {
        toast(i18nT("steamDirect.busy"), "");
        return true;
      }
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
        S.steamDirectMoving.add(id);
        void steamDirectUninstall(id, true)
          .then(() => {
            S.steamDirectNeedsRepair.delete(id);
            delete S.steamDirectPaused[id];
            S.steamDirectPauseRequested.delete(id);
            persistSteamDirectPaused();
            clearSteamDirectUpdate(id);
            // Reflect the removed copy at once; the library reload below is
            // authoritative but the open game page must not keep showing Play.
            const item = S.steamSummariesMap.get(appName);
            const mapped = S.allGamesMap.get(appName);
            for (const entry of [item, mapped]) {
              if (!entry) continue;
              entry.installed = false;
              entry.installPath = null;
              entry.updateAvailable = false;
              entry.downloading = false;
              entry.bytesDownloaded = 0;
              entry.bytesToDownload = 0;
            }
            refreshGameActionUi(appName);
            toast(i18nT("dl.uninstalled", { a1: title }), "ok");
            closeManagePopup();
            return loadSteamLibrary(true);
          })
          .catch((e: unknown) => {
            const raw = String(e);
            if (raw === "@t:steamDirect.closeSteam") {
              // Steam is open and owns the delete path; hand the uninstall
              // back to the client instead of leaving the menu item dead.
              void steamGameAction(id, "uninstall").catch((err: unknown) =>
                toast(localizeMessage(String(err)), "err"),
              );
              return;
            }
            if (button?.isConnected) button.disabled = false;
            toast(localizeMessage(raw), "err");
          })
          .finally(() => {
            S.steamDirectMoving.delete(id);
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
