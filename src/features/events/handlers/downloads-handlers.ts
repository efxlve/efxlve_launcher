/**
 * Click delegation handlers for downloads queue, installer dialogs,
 * CDN selection, cache cleanup, and storage management.
 */

import { toast } from "../../../core/toast";
import { askConfirm } from "../../../core/confirm-dialog";
import { localizeMessage, t as i18nT } from "../../../i18n";
import { S } from "../../../core/state";
import { closeAllModals, render } from "../../../core/render";
import { cdnShortLabel, fmtBytes } from "../../../core/utils";
import { isCompanionKey, rawOf, sourceOfKey, summaryOf } from "../../../core/selectors";
import { isTauri } from "../../../core/constants";
import { clearImageCache } from "../../../core/picture-cache";
import { clearRecentDownloads, removeRecentDownload } from "../../../core/recent";
import { epicOpenFolderPath } from "../../../epic-commands";
import { patchLibraryCardDom } from "../../../core/game-view";
import { pushNavHistory, updateBadge } from "../../../core/nav";
import { setView } from "../../store/store-view";
import { loadSettingsView } from "../../settings/settings-view";
import { epicDownload, refreshEpic } from "../../auth/auth-actions";
import { openFileDialog } from "../../../core/file-picker";
import { applyEpicQueueSnapshot, epicCancel, epicUninstall, loadEpicResumableDownloads, refreshEpicInstalled } from "../../../core/epic-actions";
import { endDlTransfer } from "../../../core/download-metrics";
import { noteDownloadInterrupted } from "../../downloads/finish-action";
import { closeManagePopup } from "../../manage/manage-view";
import {
  gogCancelDownload,
  gogClearResumable,
  gogImportGame,
  gogPauseDownload,
  gogResumeDownload,
  gogResumeInstall,
  gogSetInstallDir,
} from "../../../gog";
import { advanceGogQueue, removeGogQueuedInstall } from "../../../core/gog-queue";
import { removeAmazonQueuedInstall, amazonQueuedInstalls } from "../../../core/amazon-queue";
import { amazonSetInstallDir, nileClearResumable } from "../../../nile";
import { itchSetInstallDir } from "../../../itch";
import {
  browseInstallDir,
  closeInstallDialog,
  closeUbiClientAndContinue,
  confirmInstall,
  openInstallDialog,
  useUbiDirectInstall,
} from "../../install/install-dialog";
import { openMoveGameModal } from "../../move-game/move-game-actions";
import {
  clearStorageSearch,
  clearStorageSelection,
  closeStorageManager,
  moveStorageSelection,
  openStorageManager,
  setStorageDrive,
  setStorageSortMode,
  setStorageStoreFilter,
  toggleStorageMenu,
  toggleStorageSelection,
} from "../../storage/storage-view";
import { toggleIgnoreUpdate } from "../../downloads/downloads-view";
import {
  epicCleanupCache,
  epicGetQueue,
  epicGetSettings,
  epicImportInstalledFolder,
  epicMeasureCdns,
  epicPauseDownload,
  epicReorderQueue,
  epicResumeDownload,
  epicSelectFolderDialog,
  epicSetInstallDir,
  epicSetLegendaryPath,
  epicSetPreferredCdn,
  epicSetupStatus,
  getThirdPartyLauncher,
  requiresThirdPartyLauncher,
  type EpicSettings,
} from "../../../epic";
import { cancelAmazonDownload, drainAmazonQueue, installAmazonGame, uninstallAmazonGame } from "../../auth/amazon-auth-actions";
import { uninstallItchGame } from "../../auth/itch-auth-actions";
import {
  battlenetDirectSetInstallDir,
  companionBrand,
  companionGameAction,
  eaSetInstallDir,
  rockstarDirectSetInstallDir,
  ubiSetInstallDir,
  xboxDirectSetInstallDir,
  xboxUninstall,
  type CompanionStore,
} from "../../../companion";
import { loadCompanionLibrary } from "../../library/companion-library";
import { steamGameAction } from "../../../steam";

export function handleDownloadsAction(act: string | undefined, t: HTMLElement, id?: string, targetEl?: HTMLElement): boolean {
  if (!act) return false;

  switch (act) {
    case "epic-download":
      void epicDownload();
      return true;

    case "epic-install":
      if (id) {
        if (id.startsWith("ubisoft::") && !useUbiDirectInstall()) {
          void companionGameAction("ubisoft", id.slice(9), "install").catch((e: unknown) =>
            toast(localizeMessage(String(e)), "err"),
          );
        } else {
          void openInstallDialog(id);
        }
      }
      return true;

    case "install-browse":
      void browseInstallDir();
      return true;

    case "install-client":
      if (id) {
        const store = id.startsWith("ea::") ? "ea" : id.startsWith("ubisoft::") ? "ubisoft" : "";
        if (store) {
          closeInstallDialog();
          void companionGameAction(store, id.slice(store.length + 2), "install").catch(
            (e: unknown) => toast(localizeMessage(String(e)), "err"),
          );
        }
      }
      return true;

    case "install-confirm":
      if (id) void confirmInstall();
      return true;

    case "install-close-ubi-client":
      void closeUbiClientAndContinue();
      return true;

    case "install-cancel":
      closeInstallDialog();
      return true;

    case "install-overlay-close":
      if (targetEl === t) closeInstallDialog();
      return true;

    case "gog-import-existing":
      if (id) {
        void (async () => {
          const chosen = await epicSelectFolderDialog(null, i18nT("settings.importInstalled")).catch(() => null);
          if (!chosen) return;
          try {
            const info = await gogImportGame(id, chosen);
            toast(i18nT("settings.importInstalledDone", { imported: 1, relinked: 0 }), "ok");
            closeInstallDialog();
            const cleanId = id.replace("gog::", "");
            const g = S.gogSummariesMap.get(cleanId);
            if (g) {
              g.installed = true;
              g.installPath = info.install_path;
              g.installSize = info.install_size;
              if (info.version) {
                g.version = info.version;
                g.installedVersion = info.version;
              }
            }
            const item = S.allGamesMap.get(id);
            if (item) {
              item.installed = true;
              item.installPath = info.install_path;
              item.installSize = info.install_size;
              if (info.version) {
                item.version = info.version;
                item.installedVersion = info.version;
              }
            }
            if (S.view === "library") patchLibraryCardDom(id);
          } catch (err) {
            toast(String(err), "err");
          }
        })();
      }
      return true;

    case "gog-queue-remove": {
      const index = Number(t.dataset.idx);
      if (Number.isInteger(index)) {
        removeGogQueuedInstall(index);
        updateBadge("progress");
        if (S.view === "downloads") render();
      }
      return true;
    }

    case "amazon-queue-remove": {
      const index = Number(t.dataset.idx);
      if (Number.isInteger(index)) {
        removeAmazonQueuedInstall(index);
        updateBadge("progress");
        if (S.view === "downloads") render();
      }
      return true;
    }

    case "amazon-queue-start": {
      const index = Number(t.dataset.idx);
      const row = Number.isInteger(index) ? amazonQueuedInstalls()[index] : undefined;
      if (row) {
        // Remove it first: the start path re-queues the row when the slot is
        // still busy, so it must not appear twice.
        removeAmazonQueuedInstall(index);
        updateBadge("progress");
        void installAmazonGame(row.id, row.basePath ?? undefined);
      }
      return true;
    }

    case "gog-clear-resumable":
      if (id) {
        void gogClearResumable()
          .then(() => {
            S.epicResumable.delete(id);
            if (S.view === "downloads") render();
            else if (S.view === "library") patchLibraryCardDom(id);
            // The slot is free now: a queued GOG game parked behind the
            // discarded partial transfer can start.
            void advanceGogQueue();
          })
          .catch((err) => toast(String(err), "err"));
      }
      return true;

    case "amazon-clear-resumable":
      if (id) {
        void nileClearResumable()
          .then(() => {
            S.epicResumable.delete(id);
            if (S.view === "downloads") render();
            else if (S.view === "library") patchLibraryCardDom(id);
            void drainAmazonQueue();
          })
          .catch((err) => toast(String(err), "err"));
      }
      return true;

    case "epic-cancel":
      if (id) {
        noteDownloadInterrupted();
        if (id.startsWith("gog::")) {
          void gogCancelDownload(id).catch((err: unknown) =>
            toast(localizeMessage(String(err)), "err"),
          );
        } else if (id.startsWith("amazon::")) {
          void cancelAmazonDownload(id.slice(8));
        } else {
          void epicCancel(id);
        }
      }
      return true;

    case "epic-uninstall":
      if (id) {
        void askConfirm({
          title: i18nT("manage.uninstallTitle"),
          name: summaryOf(id)?.title || id,
          body: i18nT("confirm.uninstallBody"),
          confirm: i18nT("common.uninstall"),
          cancel: i18nT("common.cancel"),
        }).then((ok) => {
          if (!ok) return;
          closeManagePopup();
          void epicUninstall(id);
        });
      }
      return true;

    case "dl-pause":
      noteDownloadInterrupted();
      if (id?.startsWith("gog::")) {
        gogPauseDownload(id)
          .then((msg) => {
            S.gogDlPaused = true;
            toast(localizeMessage(msg), "");
            if (S.view === "downloads") render();
          })
          .catch((err) => toast(String(err), "err"));
        return true;
      }
      if (id) {
        epicPauseDownload(id)
          .then((msg) => {
            S.dlQueueStatus.isPaused = true;
            toast(msg, "");
            if (S.view === "downloads") render();
          })
          .catch((err) => toast(String(err), "err"));
      }
      return true;

    case "dl-resume":
      if (id?.startsWith("amazon::") && S.epicResumable.has(id)) {
        // The saved record is the only row; a fresh install overwrites it. Its
        // folder is the one the interrupted run was writing to.
        const row = S.epicResumable.get(id)!;
        S.epicResumable.delete(id);
        if (S.view === "downloads") render();
        void installAmazonGame(id.slice(8), row.installDir || undefined);
        return true;
      }
      if (id?.startsWith("gog::") && S.epicResumable.has(id)) {
        // A row left by a restart has no live process to unpause.
        const row = S.epicResumable.get(id)!;
        S.epicResumable.delete(id);
        if (S.view === "downloads") render();
        void gogResumeInstall()
          .then(() => toast(i18nT("dl.resumed"), ""))
          .catch((err) => {
            S.epicResumable.set(id, row);
            if (S.view === "downloads") render();
            toast(localizeMessage(String(err)), "err");
          });
        return true;
      }
      if (id?.startsWith("gog::")) {
        if (S.autoPausedDl.includes(id)) S.autoPausedDl = S.autoPausedDl.filter((entry) => entry !== id);
        gogResumeDownload(id)
          .then((msg) => {
            S.gogDlPaused = false;
            toast(localizeMessage(msg), "");
            if (S.view === "downloads") render();
          })
          .catch((err) => toast(String(err), "err"));
        return true;
      }
      if (id) {
        if (S.autoPausedDl.includes(id)) S.autoPausedDl = S.autoPausedDl.filter((entry) => entry !== id);
        epicResumeDownload(id)
          .then((msg) => {
            S.dlQueueStatus.isPaused = false;
            // A restored resumable row is now a live transfer.
            S.epicResumable.delete(id);
            toast(msg, "");
            void epicGetQueue()
              .then((q) => {
                applyEpicQueueSnapshot(q);
                if (S.view === "downloads") render();
                else if (S.view === "library") patchLibraryCardDom(id);
              })
              .catch(() => {
                if (S.view === "downloads") render();
                else if (S.view === "library") patchLibraryCardDom(id);
              });
          })
          .catch((err) => {
            toast(String(err), "err");
            // The refusal usually means another transfer already owns the
            // backend. Refresh the queue so its card replaces the stale page.
            void epicGetQueue()
              .then((q) => {
                applyEpicQueueSnapshot(q);
                if (S.view === "downloads") render();
                else if (S.view === "library") patchLibraryCardDom(id);
              })
              .catch(() => {});
          });
      }
      return true;

    case "dl-reorder-up":
      if (id) {
        epicReorderQueue(id, "up")
          .then((q) => {
            applyEpicQueueSnapshot(q);
            if (S.view === "downloads") render();
          })
          .catch((err) => toast(String(err), "err"));
      }
      return true;

    case "dl-reorder-down":
      if (id) {
        epicReorderQueue(id, "down")
          .then((q) => {
            applyEpicQueueSnapshot(q);
            if (S.view === "downloads") render();
          })
          .catch((err) => toast(String(err), "err"));
      }
      return true;

    case "dl-reorder-now":
      if (id) {
        epicReorderQueue(id, "now")
          .then((q) => {
            // The replaced active transfer moved into the queue; reconciling
            // clears its live card so the promoted game can feature itself.
            applyEpicQueueSnapshot(q);
            if (S.view === "downloads") render();
            else if (S.view === "library") patchLibraryCardDom(id);
          })
          .catch((err) => {
            toast(String(err), "err");
            void epicGetQueue()
              .then((q) => {
                applyEpicQueueSnapshot(q);
                if (S.view === "downloads") render();
              })
              .catch(() => {});
          });
      }
      return true;

    case "dl-reorder-remove":
      if (id) {
        epicReorderQueue(id, "remove")
          .then((q) => {
            applyEpicQueueSnapshot(q);
            // The game may have started between the click and this snapshot;
            // only a waiting entry is removed, not the live transfer.
            if (q.active === id) {
              if (S.view === "downloads") render();
              return;
            }
            // Removing a waiting entry is not a cancel event: clean its row
            // here and bring back a saved resume row for that game if any.
            S.downloads.delete(id);
            S.epicResumable.delete(id);
            endDlTransfer(id);
            updateBadge();
            toast(i18nT("dl.removedFromQueue"), "");
            if (S.view === "downloads") render();
            else if (S.view === "library") patchLibraryCardDom(id);
            void loadEpicResumableDownloads();
          })
          .catch((err) => toast(String(err), "err"));
      }
      return true;

    case "epic-save-install-dir": {
      const input = document.getElementById("epic-install-dir") as HTMLInputElement | null;
      const v = input?.value?.trim() ?? "";
      epicSetInstallDir(v ? v : null)
        .then((st: EpicSettings) => {
          S.epicSettingsCache = st;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        })
        .catch((e: unknown) => toast(String(e), "err"));
      return true;
    }

    case "gog-save-install-dir": {
      const input = document.getElementById("gog-install-dir") as HTMLInputElement | null;
      const v = input?.value?.trim() ?? "";
      gogSetInstallDir(v ? v : null)
        .then(() => {
          S.gogInstallDir = v;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        })
        .catch((e: unknown) => toast(String(e), "err"));
      return true;
    }

    case "dl-pick-gog-install-dir":
      void (async () => {
        const input = document.getElementById("gog-install-dir") as HTMLInputElement | null;
        const current = input?.value?.trim() || S.gogInstallDir || S.gogDefaultDir || null;
        const chosen = await epicSelectFolderDialog(current, i18nT("move.pickerTitle")).catch(() => null);
        if (!chosen) return;
        if (input) input.value = chosen;
        try {
          await gogSetInstallDir(chosen);
          S.gogInstallDir = chosen;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;

    case "amazon-save-install-dir": {
      const input = document.getElementById("amazon-install-dir") as HTMLInputElement | null;
      const v = input?.value?.trim() ?? "";
      amazonSetInstallDir(v)
        .then(() => {
          S.amazonInstallDir = v;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        })
        .catch((e: unknown) => toast(String(e), "err"));
      return true;
    }

    case "dl-pick-amazon-install-dir":
      void (async () => {
        const input = document.getElementById("amazon-install-dir") as HTMLInputElement | null;
        const current = input?.value?.trim() || S.amazonInstallDir || null;
        const chosen = await epicSelectFolderDialog(current, i18nT("move.pickerTitle")).catch(() => null);
        if (!chosen) return;
        if (input) input.value = chosen;
        try {
          await amazonSetInstallDir(chosen);
          S.amazonInstallDir = chosen;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;

    case "itch-save-install-dir": {
      const input = document.getElementById("itch-install-dir") as HTMLInputElement | null;
      const value = input?.value?.trim() ?? "";
      itchSetInstallDir(value)
        .then(() => {
          S.itchInstallDir = value;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        })
        .catch((e: unknown) => toast(String(e), "err"));
      return true;
    }

    case "dl-pick-itch-install-dir":
      void (async () => {
        const input = document.getElementById("itch-install-dir") as HTMLInputElement | null;
        const current = input?.value?.trim() || S.itchInstallDir || S.itchDefaultDir || null;
        const chosen = await epicSelectFolderDialog(current, i18nT("move.pickerTitle")).catch(() => null);
        if (!chosen) return;
        if (input) input.value = chosen;
        try {
          await itchSetInstallDir(chosen);
          S.itchInstallDir = chosen;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;

    case "ea-save-install-dir": {
      const input = document.getElementById("ea-install-dir") as HTMLInputElement | null;
      const value = input?.value?.trim() ?? "";
      eaSetInstallDir(value)
        .then(() => {
          S.eaInstallDir = value;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        })
        .catch((e: unknown) => toast(String(e), "err"));
      return true;
    }

    case "dl-pick-ea-install-dir":
      void (async () => {
        const input = document.getElementById("ea-install-dir") as HTMLInputElement | null;
        const current = input?.value?.trim() || S.eaInstallDir || S.eaDefaultDir || null;
        const chosen = await epicSelectFolderDialog(current, i18nT("move.pickerTitle")).catch(() => null);
        if (!chosen) return;
        if (input) input.value = chosen;
        try {
          await eaSetInstallDir(chosen);
          S.eaInstallDir = chosen;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;

    case "ubi-save-install-dir": {
      const input = document.getElementById("ubi-install-dir") as HTMLInputElement | null;
      const value = input?.value?.trim() ?? "";
      ubiSetInstallDir(value)
        .then(() => {
          S.ubiInstallDir = value;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        })
        .catch((e: unknown) => toast(String(e), "err"));
      return true;
    }

    case "dl-pick-ubi-install-dir":
      void (async () => {
        const input = document.getElementById("ubi-install-dir") as HTMLInputElement | null;
        const current = input?.value?.trim() || S.ubiInstallDir || S.ubiDefaultDir || null;
        const chosen = await epicSelectFolderDialog(current, i18nT("move.pickerTitle")).catch(() => null);
        if (!chosen) return;
        if (input) input.value = chosen;
        try {
          await ubiSetInstallDir(chosen);
          S.ubiInstallDir = chosen;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;

    case "xbox-save-install-dir": {
      const input = document.getElementById("xbox-install-dir") as HTMLInputElement | null;
      const value = input?.value?.trim() ?? "";
      xboxDirectSetInstallDir(value || null)
        .then(() => {
          S.xboxInstallDir = value;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        })
        .catch((e: unknown) => toast(String(e), "err"));
      return true;
    }

    case "dl-pick-xbox-install-dir":
      void (async () => {
        const input = document.getElementById("xbox-install-dir") as HTMLInputElement | null;
        const current = input?.value?.trim() || S.xboxInstallDir || S.xboxDefaultDir || null;
        const chosen = await epicSelectFolderDialog(current, i18nT("move.pickerTitle")).catch(() => null);
        if (!chosen) return;
        if (input) input.value = chosen;
        try {
          await xboxDirectSetInstallDir(chosen);
          S.xboxInstallDir = chosen;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;

    case "battlenet-save-install-dir": {
      const input = document.getElementById("battlenet-install-dir") as HTMLInputElement | null;
      const value = input?.value?.trim() ?? "";
      battlenetDirectSetInstallDir(value || null)
        .then(() => {
          S.battlenetInstallDir = value;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        })
        .catch((e: unknown) => toast(String(e), "err"));
      return true;
    }

    case "dl-pick-battlenet-install-dir":
      void (async () => {
        const input = document.getElementById("battlenet-install-dir") as HTMLInputElement | null;
        const current = input?.value?.trim() || S.battlenetInstallDir || S.battlenetDefaultDir || null;
        const chosen = await epicSelectFolderDialog(current, i18nT("move.pickerTitle")).catch(() => null);
        if (!chosen) return;
        if (input) input.value = chosen;
        try {
          await battlenetDirectSetInstallDir(chosen);
          S.battlenetInstallDir = chosen;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;

    case "rockstar-save-install-dir": {
      const input = document.getElementById("rockstar-install-dir") as HTMLInputElement | null;
      const value = input?.value?.trim() ?? "";
      rockstarDirectSetInstallDir(value || null)
        .then(() => {
          S.rockstarInstallDir = value;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        })
        .catch((e: unknown) => toast(String(e), "err"));
      return true;
    }

    case "dl-pick-rockstar-install-dir":
      void (async () => {
        const input = document.getElementById("rockstar-install-dir") as HTMLInputElement | null;
        const current = input?.value?.trim() || S.rockstarInstallDir || S.rockstarDefaultDir || null;
        const chosen = await epicSelectFolderDialog(current, i18nT("move.pickerTitle")).catch(() => null);
        if (!chosen) return;
        if (input) input.value = chosen;
        try {
          await rockstarDirectSetInstallDir(chosen);
          S.rockstarInstallDir = chosen;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;

    case "import-installed-folder":
      void (async () => {
        const chosen = await epicSelectFolderDialog(null, i18nT("settings.importInstalled")).catch(() => null);
        if (!chosen) return;
        toast(i18nT("settings.importInstalledScanning"), "");
        try {
          const res = await epicImportInstalledFolder(chosen);
          if (res.imported === 0 && res.relinked === 0) {
            toast(i18nT("settings.importInstalledNone"), "");
          } else {
            toast(i18nT("settings.importInstalledDone", { imported: res.imported, relinked: res.relinked }), "ok");
            await refreshEpicInstalled();
            render();
          }
        } catch (e) {
          toast(localizeMessage(String(e)), "err");
        }
      })();
      return true;

    case "dl-pick-install-dir":
      void (async () => {
        const input = document.getElementById("epic-install-dir") as HTMLInputElement | null;
        const current = input?.value?.trim() || S.epicSettingsCache?.install_dir || S.epicDefaultDir || null;
        const chosen = await epicSelectFolderDialog(current, i18nT("move.pickerTitle")).catch(() => null);
        if (!chosen) return;
        if (input) input.value = chosen;
        try {
          const st = await epicSetInstallDir(chosen);
          S.epicSettingsCache = st;
          toast(i18nT("dl.installDirSaved"), "ok");
          render();
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;

    case "dl-set-cdn": {
      const host = (t.getAttribute("data-cdn") || "").trim();
      void (async () => {
        try {
          await epicSetPreferredCdn(host || null);
          S.preferredCdn = host;
          if (host) {
            toast(i18nT("downloads.cdnSet", { host: cdnShortLabel(host) }), "ok");
          } else {
            toast(i18nT("downloads.cdnResetDone"), "ok");
          }
          render();
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;
    }

    case "dl-find-fastest-cdn":
      void (async () => {
        const urls = S.epicGamesRaw.flatMap((g) => g.base_urls || []).filter(Boolean);
        toast(i18nT("downloads.cdnTesting"), "");
        try {
          const probes = await epicMeasureCdns(urls);
          if (probes.length === 0) {
            toast(i18nT("downloads.cdnNoResult"), "err");
            return;
          }
          const best = probes[0];
          await epicSetPreferredCdn(best.host);
          S.preferredCdn = best.host;
          toast(i18nT("downloads.cdnPicked", { host: cdnShortLabel(best.host), ms: best.ms }), "ok");
          render();
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;

    case "dl-pick-legendary-bin":
      void (async () => {
        const input = document.getElementById("legendary-bin") as HTMLInputElement | null;
        const current = input?.value?.trim() || S.epicSettingsCache?.legendary_path || "";
        // The native dialog takes the folder to start in, not the file.
        const defaultDir = current.replace(/[\\/][^\\/]*$/, "") || undefined;
        const chosen = await openFileDialog("executable", i18nT("settings.legendaryBinTitle"), defaultDir).catch(() => null);
        if (chosen && input) input.value = chosen;
      })();
      return true;

    case "dl-save-legendary-bin": {
      const input = document.getElementById("legendary-bin") as HTMLInputElement | null;
      const value = input?.value?.trim() ?? "";
      void (async () => {
        try {
          await epicSetLegendaryPath(value || null);
          S.epicSettingsCache = await epicGetSettings();
          S.setupInfo = await epicSetupStatus();
          toast(i18nT("settings.legendaryBinSaved"), "ok");
          // The setup screen is waiting on this binary; a working pick replaces
          // the download prompt with the sign-in flow instead of a stale card.
          if (!S.setupInfo.needsDownload && S.epicPhase === "setup") {
            await refreshEpic();
          } else {
            render();
          }
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;
    }

    case "dl-reset-legendary-bin":
      void (async () => {
        try {
          await epicSetLegendaryPath(null);
          S.epicSettingsCache = await epicGetSettings();
          S.setupInfo = await epicSetupStatus();
          toast(i18nT("settings.legendaryBinCleared"), "ok");
          render();
        } catch (e) {
          toast(String(e), "err");
        }
      })();
      return true;

    case "clear-picture-cache": {
      toast(i18nT("downloads.cacheClearing"), "");
      void clearImageCache()
        .then((bytes) => {
          // The row shows the size, so it must not keep quoting the old one.
          S.pictureCacheBytes = 0;
          render();
          toast(i18nT("settings.pictureCacheCleared", { size: fmtBytes(bytes) }), "ok");
        })
        .catch((error: unknown) => toast(String(error), "err"));
      return true;
    }

    case "dl-cleanup-cache":
      toast(i18nT("downloads.cacheClearing"), "");
      void epicCleanupCache()
        .then((msg) => {
          toast(msg, "ok");
        })
        .catch((e: unknown) => toast(String(e), "err"));
      return true;

    case "open-storage-manager":
      void openStorageManager();
      return true;

    case "close-storage-manager":
      closeStorageManager();
      return true;

    case "storage-overlay-close":
      if (targetEl === t) closeStorageManager();
      return true;

    case "storage-select-drive": {
      const drive = t.dataset.drive;
      if (drive) setStorageDrive(drive);
      return true;
    }

    case "storage-filter-store": {
      const store = t.dataset.store;
      if (store) setStorageStoreFilter(store);
      return true;
    }

    case "storage-store-menu-toggle":
      toggleStorageMenu("store");
      return true;

    case "storage-sort-menu-toggle":
      toggleStorageMenu("sort");
      return true;

    case "storage-sort-option": {
      const mode = t.dataset.mode as "size-desc" | "size-asc" | "title-asc" | undefined;
      if (mode) setStorageSortMode(mode);
      return true;
    }

    case "storage-clear-search":
      clearStorageSearch();
      return true;

    case "blocked-move-tp": {
      const partner = t.dataset.partner || "Ubisoft Connect / EA App";
      toast(i18nT("manage.moveThirdPartyAlert", { name: partner }), "");
      return true;
    }

    case "storage-move-game":
      if (id) {
        const raw = rawOf(id);
        const partner = getThirdPartyLauncher(raw);
        if (requiresThirdPartyLauncher(partner)) {
          toast(i18nT("manage.moveThirdPartyAlert", { name: partner!.name }), "");
          return true;
        }
        closeStorageManager();
        void openMoveGameModal(id);
      }
      return true;

    case "storage-select-game":
      if (id) toggleStorageSelection(id);
      return true;

    case "storage-clear-selection":
      clearStorageSelection();
      return true;

    case "storage-move-selected":
      moveStorageSelection();
      return true;

    case "storage-open-folder": {
      const p = t.getAttribute("data-path") || targetEl?.getAttribute("data-path") || (id ? summaryOf(id)?.installPath : null);
      if (!p) {
        toast(i18nT("common.installPathUnknown"), "err");
        return true;
      }
      if (isTauri) {
        epicOpenFolderPath(p)
          .then((msg) => toast(msg, "ok"))
          .catch((e: unknown) => toast(String(e), "err"));
      } else {
        toast(`(demo) ${p}`, "");
      }
      return true;
    }

    case "storage-uninstall":
      if (id) {
        const title = summaryOf(id)?.title || id;
        void askConfirm({
          title: i18nT("manage.uninstallTitle"),
          name: title,
          body: i18nT("confirm.uninstallBody"),
          confirm: i18nT("common.uninstall"),
          cancel: i18nT("common.cancel"),
        }).then((ok) => {
          if (!ok) return;
          closeStorageManager();
          if (id.startsWith("amazon::")) {
            void uninstallAmazonGame(id.slice(8));
          } else if (id.startsWith("itch::")) {
            // Storage Manager already asked; do not open a second dialog.
            void uninstallItchGame(Number(id.slice(6)), false);
          } else if (id.startsWith("steam::")) {
            void steamGameAction(id.slice(7), "uninstall")
              .then(() => toast(i18nT("steam.opening"), "ok"))
              .catch((e: unknown) => toast(String(e), "err"));
          } else if (isCompanionKey(id)) {
            const store = sourceOfKey(id) as CompanionStore;
            const gameId = id.slice(id.indexOf("::") + 2);
            // Xbox removes the package itself; the other stores hand back.
            if (store === "xbox") {
              void xboxUninstall(gameId)
                .then(() => {
                  toast(i18nT("dl.uninstalled", { a1: title }), "ok");
                  return loadCompanionLibrary();
                })
                .catch((e: unknown) => toast(String(e), "err"));
            } else {
              void companionGameAction(store, gameId, "uninstall")
                .then((removed) => {
                  toast(
                    removed
                      ? i18nT("dl.uninstalled", { a1: title })
                      : i18nT("launchers.delegateOpened", { a1: companionBrand(store) }),
                    "ok",
                  );
                  return loadCompanionLibrary();
                })
                .catch((e: unknown) => toast(String(e), "err"));
            }
          } else {
            void epicUninstall(id);
          }
        });
      }
      return true;

    case "toggle-ignore-update":
      if (id) {
        toggleIgnoreUpdate(id);
        if (S.view === "downloads") {
          render();
        }
      }
      return true;

    case "dl-completed-remove":
      if (id) {
        removeRecentDownload(id);
        if (S.view === "downloads") {
          render();
        }
      }
      return true;

    case "dl-completed-clear":
      clearRecentDownloads();
      if (S.view === "downloads") {
        render();
      }
      return true;

    case "open-download-settings":
      closeAllModals();
      S.settingsSection = "downloads";
      setView("settings");
      pushNavHistory({ view: "settings", settingsSection: "downloads" });
      render();
      void loadSettingsView();
      return true;

    default:
      return false;
  }
}
