
function targetSteamAppIdOf(key: string): string | null {
  return achievementSteamAppIdFor(key);
}
/**
 * Click delegation handlers for the game drawer tabs (achievements, DLCs, specs,
 * screenshots, manage), store URLs and selective install.
 */

import { FAV_KEY, REVEALED_ACH_KEY, saveStrSet } from "../../../core/constants";
import { isSafeExternalUrl } from "../../../core/achievements";
import { updateBadge } from "../../../core/nav";
import {
  applyAchievementEdits,
  clearAchievementEdits,
  replaceAchievementEdits,
  setAchievementEdit,
  storeFactsOf,
  type AchievementEditMeta,
} from "../../../core/achievement-edits";
import { recordAchievementUnlocks } from "../../../core/achievement-history";
import {
  matchAchievementImport,
  parseAchievementImport,
} from "../../../core/achievement-import";
import { moveAchievementPin, toggleAchievementPin } from "../../../core/achievement-pins";
import { toggleAchievementShowcasePin } from "../../../core/achievement-showcase";
import { addAchievementGuide, deleteAchievementNote, flushAchievementNoteSave, removeAchievementGuide } from "../../drawer/ach-notes";
import { setRaGame } from "../../../core/ra-games";
import { raRecentGames } from "../../../retroachievements";
import { repaintRaPanel } from "../../drawer/ra-panel";
import { S } from "../../../core/state";
import { openEpicModal } from "../../../core/render";
import { askConfirm } from "../../../core/confirm-dialog";
import { toggleAboutExpanded, wireDrawerSubmenu } from "../../drawer/drawer-view";
import { closeStoreShot, openStoreShot } from "../../screenshots/store-shot-viewer";
import { gameVersionsOf, isCompanionSource, sourceOfKey, summaryOf } from "../../../core/selectors";
import type { DrawerTab } from "../../../core/types";
import { refreshLibraryResultsInPlace } from "../../library/library-view";
import { rememberPreferredVersion } from "../../library/store-filter";
import { openStoreUrl, storeUrlFor } from "../../store/store-view";
import { applySelectiveInstall, closeSelectiveModal, renderSelectiveModal } from "../../dlc/selective-install";
import { renderInstallDialog } from "../../install/install-dialog";
import { gogGetGameDetails } from "../../../gog";
import { gogInstallOrQueue } from "../../../core/gog-queue";
import { ensureCopyHealth, epicOpenFolder, fetchAndRenderAchievements, fetchAndRenderRequirements, forgetRaProgress, isCompanionApp, refreshAchievementSummary, renderRequirementsBody, repaintAchievementsTab, repaintDlcsTab, renderDrawerAchievements, steamAchSourceCache, createEmulatorAchievements, useLocalAchievementSource, applyStoreSteamAppId, clearStoreSteamAppIdForGame, useStoreDefinitionSource, achievementSteamAppIdFor } from "../../drawer/drawer-view";
import { refreshSystemFacts } from "../../drawer/system-tab";
import { steamSetAchievementSource, steamGetAchievementSource } from "../../../steam";
import { toast } from "../../../core/toast";
import { t as i18n } from "../../../i18n";
import { achievementStoreName } from "../../drawer/ach-editor";
import { openUrl } from "@tauri-apps/plugin-opener";
import { renderBackupListHtml } from "../../drawer/drawer-widgets";
import { toggleSideWidget } from "../../drawer/side-widgets";
import { fetchAndRenderScreenshots } from "../../screenshots/screenshots-view";
import {
  epicAchievementsUrl,
  epicGetGameDlcs,
  epicListBackups,
  epicStorePageUrlForGame,
} from "../../../epic";

/**
 * GOG game pages use the product slug; the numeric id redirects to the home
 * page. The slug comes from the product API, with a title search as fallback.
 */
function openGogStorePage(id: string): void {
  const cleanId = id.replace(/^gog::/, "");
  const title = summaryOf(id)?.title || cleanId;
  const search = () =>
    void openStoreUrl(`https://www.gog.com/en/games?query=${encodeURIComponent(title)}`, "store");
  void gogGetGameDetails(cleanId)
    .then((details) => {
      const slug = details.slug?.trim();
      if (slug) void openStoreUrl(`https://www.gog.com/en/game/${slug}`, "store");
      else search();
    })
    .catch(search);
}

/** Saves the chosen store copy and shows it on the open game page and in the library. */
function selectGameVersion(appName: string): void {
  rememberPreferredVersion(appName);
  const versions = gameVersionsOf(appName);
  if (versions.some((version) => S.epicFav.has(version.appName)) && !S.epicFav.has(appName)) {
    S.epicFav.add(appName);
    localStorage.setItem(FAV_KEY, JSON.stringify([...S.epicFav]));
  }
  const open = S.currentModalAppName;
  if (open && versions.some((version) => version.appName === open)) {
    openEpicModal(appName, false);
  }
  if (S.view === "library") refreshLibraryResultsInPlace();
}

/** The title and store an achievement edit remembers for the profile export. */
function achievementEditMeta(appName: string): AchievementEditMeta {
  return { title: summaryOf(appName)?.title ?? appName, store: sourceOfKey(appName) };
}

/** Re-folds one game's edits and repaints every surface that counts them. */
function applyAchievementEditsNow(appName: string): void {
  const data = S.loadedAchievements.get(appName);
  if (!data) return;
  applyAchievementEdits(appName, data);
  // A mark is part of the player's history too; the row keeps the flag so the
  // profile can say it exists only in this launcher.
  recordAchievementUnlocks(appName, data, {
    game: summaryOf(appName)?.title || appName,
    store: sourceOfKey(appName),
  });
  refreshAchievementSummary(appName);
}

export function handleDrawerAction(act: string | undefined, t: HTMLElement, id?: string, targetEl?: HTMLElement): boolean {
  if (!act) return false;

  switch (act) {
    case "selective-close":
      closeSelectiveModal();
      return true;

    case "selective-overlay-close":
      if (targetEl === t) closeSelectiveModal();
      return true;

    case "selective-apply":
      if (id) {
        const tags = Array.from(S.selectedInstallTags);
        const dlcs = Array.from(S.selectedDlcAppIds);
        void applySelectiveInstall(id, tags, dlcs);
      }
      return true;

    case "selective-bulk": {
      // Section-wide select/clear for the optional language, extra pack and
      // add-on lists. Installed add-ons are always skipped: they are already
      // on disk and must not be queued again.
      const opts = S.selectiveInstallOptions;
      const group = t.dataset.group;
      const selectAll = t.dataset.mode === "all";
      if (!opts || !group) return true;
      if (group === "dlcs") {
        for (const dlc of opts.dlcs) {
          if (dlc.installed) continue;
          if (selectAll) S.selectedDlcAppIds.add(dlc.appId);
          else S.selectedDlcAppIds.delete(dlc.appId);
        }
      } else {
        for (const tag of opts.tags) {
          if (tag.category !== group) continue;
          if (selectAll) S.selectedInstallTags.add(tag.tag);
          else S.selectedInstallTags.delete(tag.tag);
        }
      }
      if (S.installDialogAppName) renderInstallDialog();
      else renderSelectiveModal();
      return true;
    }

    case "gog-install-dlc":
      if (id) {
        const dlcId = t.dataset.dlc;
        if (dlcId) {
          void (async () => {
            try {
              await gogInstallOrQueue(id, undefined, undefined, { dlcIds: [dlcId] });
              updateBadge("progress");
              toast(i18n("dl.dlcQueued"), "ok");
            } catch (err) {
              toast(i18n("dl.dlcInstallFailed", { msg: String(err) }), "err");
            }
          })();
        }
      }
      return true;

    case "epic-open-folder":
      if (id) void epicOpenFolder(id);
      return true;

    case "epic-store-page":
      if (id) {
        const source = sourceOfKey(id);
        // Amazon Games has no storefront in the launcher: nothing to open.
        if (source === "amazon" || source === "custom") return true;
        if (source === "itch") {
          // itch.io keeps one page per game; the cached library item has it.
          const url = S.itchSummariesMap.get(id)?.storeUrl;
          if (url) void openStoreUrl(url, "store");
          return true;
        }
        if (isCompanionSource(source)) {
          // The id is not an Epic app name: open the owning storefront in the
          // embedded store, with Ubisoft's search filtered to the title. Riot
          // has no web storefront (its shop lives in the client), so there is
          // nothing to open.
          if (source === "riot") return true;
          const s = summaryOf(id);
          const title = s ? s.title : id;
          const url = source === "ubisoft"
            ? `https://store.ubi.com/search?q=${encodeURIComponent(title)}`
            : storeUrlFor(source);
          void openStoreUrl(url, "store");
        } else if (id.startsWith("gog::")) {
          openGogStorePage(id);
        } else if (id.startsWith("steam::")) {
          // Steam is a first-class storefront in the embedded store view.
          void openStoreUrl(`https://store.steampowered.com/app/${id.slice(7)}`, "store");
        } else {
          const s = summaryOf(id);
          const title = s ? s.title : id;
          void openStoreUrl(epicStorePageUrlForGame(S.epicGamesRawMap.get(id), title), "store");
        }
      }
      return true;

    case "switch-drawer-version":
    case "prefer-version":
      S.isVersionDropdownOpen = false;
      if (id) selectGameVersion(id);
      return true;

    case "game-more-menu": {
      S.isGameMoreMenuOpen = !S.isGameMoreMenuOpen;
      const menuEl = document.getElementById("game-more-menu");
      menuEl?.classList.toggle("show", S.isGameMoreMenuOpen);
      document
        .querySelector<HTMLElement>('[data-act="game-more-menu"]')
        ?.setAttribute("aria-expanded", String(S.isGameMoreMenuOpen));
      if (S.isGameMoreMenuOpen && menuEl) {
        wireDrawerSubmenu(menuEl);
      }
      return true;
    }

    case "toggle-version-dropdown":
      S.isVersionDropdownOpen = !S.isVersionDropdownOpen;
      document.getElementById("version-dropdown-menu")?.classList.toggle("show", S.isVersionDropdownOpen);
      document.querySelector<HTMLElement>(".gp-version-trigger")?.setAttribute("aria-expanded", String(S.isVersionDropdownOpen));
      return true;

    case "toggle-side-widget": {
      // Folded or open is the reader's choice per game, so it is remembered per
      // game and the card toggles in place: no repaint, no scroll jump.
      const appName = t.dataset.id ?? "";
      const widget = t.dataset.widget ?? "";
      const folded = toggleSideWidget(appName, widget);
      const card = t.closest<HTMLElement>(".gp-foldable");
      card?.classList.toggle("is-folded", folded);
      card?.querySelectorAll<HTMLElement>('[data-act="toggle-side-widget"]').forEach((btn) => {
        btn.setAttribute("aria-expanded", String(!folded));
      });
      return true;
    }

    case "toggle-about": {
      const appName = t.dataset.id ?? S.currentModalAppName ?? "";
      if (!appName) return true;
      toggleAboutExpanded(appName);
      if (S.currentModalAppName) openEpicModal(S.currentModalAppName, false);
      return true;
    }

    case "open-store-shot":
      openStoreShot(t.dataset.src ?? "", t.dataset.title ?? "");
      return true;

    case "close-store-shot":
      closeStoreShot();
      return true;

    case "drawer-tab": {
      const tab = t.dataset.tab as DrawerTab;
      if (tab && S.currentModalAppName) {
        if (tab === S.activeDrawerTab) return true;
        if (tab !== "achievements") S.achDetail = null;
        S.activeDrawerTab = tab;
        if (tab === "achievements") {
          const cached = S.loadedAchievements.get(S.currentModalAppName);
          if (!cached || cached.achievements.length === 0) {
            void fetchAndRenderAchievements(S.currentModalAppName, true);
          }
        } else if (tab === "dlcs") {
          if (!isCompanionApp(S.currentModalAppName) && !S.dlcCache.has(S.currentModalAppName) && !S.dlcLoading) {
            S.dlcLoading = true;
            epicGetGameDlcs(S.currentModalAppName)
              .then((res) => {
                S.dlcCache.set(S.currentModalAppName!, res);
              })
              .catch(() => {})
              .finally(() => {
                S.dlcLoading = false;
                // Only the DLC body changed; rebuilding the whole modal reset the
                // page scroll and re-decoded pictures for one list.
                if (S.currentModalAppName) repaintDlcsTab(S.currentModalAppName);
              });
          }
        } else if (tab === "manage") {
          if (!S.gameBackupsMap.has(S.currentModalAppName)) {
            epicListBackups(S.currentModalAppName)
              .then((b) => {
                S.gameBackupsMap.set(S.currentModalAppName!, b);
                const listEl = document.getElementById("manage-backup-list");
                if (listEl && S.currentModalAppName) {
                  listEl.innerHTML = renderBackupListHtml(S.currentModalAppName);
                }
              })
              .catch(() => {});
          }
        } else if (tab === "screenshots") {
          if (!S.loadedScreenshots.has(S.currentModalAppName)) {
            const s = summaryOf(S.currentModalAppName);
            if (s) void fetchAndRenderScreenshots(S.currentModalAppName, s.title);
          }
        } else if (tab === "specs") {
          if (!S.loadedRequirements.has(S.currentModalAppName)) {
            const s = summaryOf(S.currentModalAppName);
            if (s) void fetchAndRenderRequirements(S.currentModalAppName, s.title);
          }
        }
        openEpicModal(S.currentModalAppName, false, true);
      }
      return true;
    }

    case "sys-plat": {
      const val = t.dataset.val;
      if (val && S.currentModalAppName) {
        if (S.activeSystemPlatform === val) return true;
        S.activeSystemPlatform = val;
        openEpicModal(S.currentModalAppName, false, false);
      }
      return true;
    }

    case "req-tab": {
      // One requirements table at a time; the choice is remembered for every
      // game and only the body is painted again.
      const val = t.dataset.val === "rec" ? "rec" : "min";
      if (S.reqTab === val) return true;
      S.reqTab = val;
      const appName = t.dataset.id ?? S.currentModalAppName ?? "";
      const summary = appName ? summaryOf(appName) : undefined;
      const body = document.getElementById("sys-req-body");
      if (body && summary) body.innerHTML = renderRequirementsBody(summary);
      return true;
    }

    case "req-refresh":
      if (id) {
        const s = summaryOf(id);
        if (s) void fetchAndRenderRequirements(id, s.title, true);
      }
      return true;

    case "pc-refresh": {
      const appName = t.dataset.id ?? S.currentModalAppName ?? "";
      if (!appName) return true;
      // Drives and the copy health both change when a disk is plugged in; read
      // them again and repaint the loading skeleton in place.
      S.copyPathStates.delete(appName);
      refreshSystemFacts(appName);
      ensureCopyHealth(appName);
      return true;
    }

    case "open-store-achievements":
      if (id) {
        if (id.startsWith("gog::")) {
          openGogStorePage(id);
        } else {
          const s = summaryOf(id);
          const title = s ? s.title : id;
          const url = epicAchievementsUrl(title, id);
          void openStoreUrl(url, "store");
        }
      }
      return true;

    case "clear-ach-search":
      S.achSearchQuery = "";
      if (S.currentModalAppName) {
        openEpicModal(S.currentModalAppName, false, false);
      }
      return true;

    case "ach-filter": {
      const val = t.dataset.val as "all" | "unlocked" | "locked" | "hidden" | "near";
      if (val && S.currentModalAppName) {
        if (S.activeAchFilter === val) return true;
        S.activeAchFilter = val;
        openEpicModal(S.currentModalAppName, false, false);
      }
      return true;
    }

    case "ach-tier-filter": {
      const tier = t.dataset.tier as typeof S.achTierFilter | undefined;
      if (tier && S.currentModalAppName) {
        // Clicking the active tier clears the filter again.
        S.achTierFilter = S.achTierFilter === tier ? "all" : tier;
        openEpicModal(S.currentModalAppName, false, false);
      }
      return true;
    }

    case "ach-open": {
      const achName = t.dataset.ach;
      if (achName && S.currentModalAppName) {
        S.achDetail = achName;
        openEpicModal(S.currentModalAppName, false, false);
        const pane = document.getElementById("ach-detail-pane");
        if (pane) pane.scrollTop = 0;
      }
      return true;
    }

    case "ach-back": {
      if (S.currentModalAppName && S.achDetail) {
        S.achDetail = null;
        openEpicModal(S.currentModalAppName, false, false);
      }
      return true;
    }

    case "ach-guide": {
      const url = t.dataset.url;
      if (url && isSafeExternalUrl(url)) void openUrl(url).catch(() => undefined);
      return true;
    }

    case "ach-guide-add": {
      const appName = S.currentModalAppName;
      const achName = t.dataset.ach;
      const input = document.getElementById("ach-guide-url-input") as HTMLInputElement | null;
      const url = input?.value.trim() ?? "";
      if (!appName || !achName || !url) return true;
      void (async () => {
        // A link save rewrites the same note; flush the body first so a pending
        // debounce cannot be replaced by the older cached text.
        const noteInput = document.getElementById("ach-note-input") as HTMLTextAreaElement | null;
        if (noteInput?.dataset.ach === achName) {
          const saved = await flushAchievementNoteSave(appName, achName, noteInput.value);
          const status = document.getElementById("ach-note-status");
          if (status) {
            status.textContent = saved ? i18n("notes.saved") : "";
            status.dataset.state = saved ? "saved" : "";
          }
        }
        const ok = await addAchievementGuide(appName, achName, url);
        if (!ok) {
          toast(i18n("ach.guideInvalid"), "err");
          return;
        }
        if (S.currentModalAppName === appName) {
          repaintAchievementsTab(appName, true);
          // Keep the caret in the add field so several links can be pasted in a row.
          requestAnimationFrame(() => {
            document.getElementById("ach-guide-url-input")?.focus();
          });
        }
      })();
      return true;
    }

    case "ach-guide-remove": {
      const appName = S.currentModalAppName;
      const achName = t.dataset.ach;
      const url = t.dataset.url ?? "";
      if (appName && achName && url) {
        void (async () => {
          const noteInput = document.getElementById("ach-note-input") as HTMLTextAreaElement | null;
          if (noteInput?.dataset.ach === achName) {
            const saved = await flushAchievementNoteSave(appName, achName, noteInput.value);
            const status = document.getElementById("ach-note-status");
            if (status) {
              status.textContent = saved ? i18n("notes.saved") : "";
              status.dataset.state = saved ? "saved" : "";
            }
          }
          await removeAchievementGuide(appName, achName, url);
          if (S.currentModalAppName === appName) repaintAchievementsTab(appName, true);
        })();
      }
      return true;
    }

    case "ach-note-delete": {
      const appName = S.currentModalAppName;
      const achName = t.dataset.ach;
      if (!appName || !achName) return true;
      void askConfirm({
        title: i18n("ach.noteDeleteTitle"),
        body: i18n("ach.noteDeleteBody"),
        confirm: i18n("common.delete"),
        cancel: i18n("common.cancel"),
      }).then((ok) => {
        if (!ok) return;
        void deleteAchievementNote(appName, achName).then(() => {
          if (S.currentModalAppName === appName) repaintAchievementsTab(appName, true);
        });
      });
      return true;
    }

    case "ach-reveal": {
      const achName = t.dataset.ach;
      if (achName && S.currentModalAppName) {
        const key = `${S.currentModalAppName}:${achName}`;
        if (S.revealedAchievements.has(key)) {
          S.revealedAchievements.delete(key);
        } else {
          S.revealedAchievements.add(key);
        }
        // A spoiler the player opened stays open after a restart.
        saveStrSet(REVEALED_ACH_KEY, S.revealedAchievements);
        openEpicModal(S.currentModalAppName, false, false);
      }
      return true;
    }

    case "ach-refresh":
      if (id) void fetchAndRenderAchievements(id, true);
      return true;

    case "ach-source-settings": {
      if (id) {
        S.achSourceModalOpen = S.achSourceModalOpen === id ? null : id;
        if (S.achSourceModalOpen === id) {
          S.raPanelOpen = null;
          S.achEditPanelOpen = null;
          S.achStoreAppIdEditor = null;
        }
        const s = summaryOf(id);
        const content = document.getElementById("drawer-tab-content");
        if (content && s) content.innerHTML = renderDrawerAchievements(s);
      }
      return true;
    }

    case "ach-source-close": {
      S.achSourceModalOpen = null;
      if (S.currentModalAppName) {
        const s = summaryOf(S.currentModalAppName);
        const content = document.getElementById("drawer-tab-content");
        if (content && s) content.innerHTML = renderDrawerAchievements(s);
      }
      return true;
    }

    case "ach-mode-change": {
      if (id) {
        const appId = targetSteamAppIdOf(id);
        if (appId) {
          const input = t as HTMLInputElement;
          const mode = input.value;
          void steamSetAchievementSource(appId, mode).then(() => {
            void steamGetAchievementSource(appId).then((cfg) => {
              steamAchSourceCache.set(id, cfg);
              void fetchAndRenderAchievements(id, true);
            });
          });
        }
      }
      return true;
    }

    case "ach-source-save": {
      if (id) {
        const appId = targetSteamAppIdOf(id);
        if (appId) {
          const input = document.getElementById("ach-custom-path-input") as HTMLInputElement | null;
          const customPath = input?.value?.trim() || "";
          void steamSetAchievementSource(appId, "custom", customPath).then(() => {
            void steamGetAchievementSource(appId).then((cfg) => {
              steamAchSourceCache.set(id, cfg);
              toast(i18n("ach.saveSource"));
              void fetchAndRenderAchievements(id, true);
            });
          });
        }
      }
      return true;
    }

    /* ---------- Local Steam API emulator ---------- */

    case "ach-use-emulator": {
      if (id) useLocalAchievementSource(id);
      return true;
    }

    case "ach-generate-definitions": {
      if (id) void createEmulatorAchievements(id);
      return true;
    }

    case "ach-show-definitions": {
      if (id) useStoreDefinitionSource(id);
      return true;
    }

    /* ---------- Manual Steam AppID for store games ---------- */

    case "ach-appid-open": {
      if (id) {
        const open = S.achStoreAppIdEditor !== id;
        S.achStoreAppIdEditor = open ? id : null;
        if (open) {
          S.achSourceModalOpen = null;
          S.raPanelOpen = null;
          S.achEditPanelOpen = null;
        }
        repaintAchievementsTab(id);
      }
      return true;
    }

    case "ach-appid-close": {
      if (id) {
        S.achStoreAppIdEditor = null;
        repaintAchievementsTab(id);
      }
      return true;
    }

    case "ach-appid-save": {
      if (id) {
        const input = document.getElementById("ach-store-appid-input") as HTMLInputElement | null;
        if (!applyStoreSteamAppId(id, input?.value ?? "")) {
          toast(i18n("ach.appIdInvalid"), "err");
        }
      }
      return true;
    }

    case "ach-appid-clear": {
      if (id) clearStoreSteamAppIdForGame(id);
      return true;
    }

    /* ---------- Achievement management ---------- */

    case "ach-manage": {
      if (id) {
        const open =
          S.achSourceModalOpen === id ||
          S.raPanelOpen === id ||
          S.achEditPanelOpen === id;
        if (open) {
          S.achSourceModalOpen = null;
          S.raPanelOpen = null;
          S.achEditPanelOpen = null;
        } else {
          const tab =
            t.dataset.tab === "state" ? "state"
            : t.dataset.tab === "ra" ? "ra"
            : "source";
          S.achStoreAppIdEditor = null;
          S.achSourceModalOpen = tab === "source" ? id : null;
          S.raPanelOpen = tab === "ra" ? id : null;
          S.achEditPanelOpen = tab === "state" ? id : null;
        }
        repaintAchievementsTab(id);
      }
      return true;
    }

    case "ach-manage-tab": {
      if (id) {
        const tab =
          t.dataset.tab === "state" ? "state"
          : t.dataset.tab === "ra" ? "ra"
          : "source";
        S.achStoreAppIdEditor = null;
        S.achSourceModalOpen = tab === "source" ? id : null;
        S.raPanelOpen = tab === "ra" ? id : null;
        S.achEditPanelOpen = tab === "state" ? id : null;
        repaintAchievementsTab(id);
      }
      return true;
    }

    case "ach-manage-close": {
      if (id) {
        S.achSourceModalOpen = null;
        S.raPanelOpen = null;
        S.achEditPanelOpen = null;
        repaintAchievementsTab(id);
      }
      return true;
    }

    /* ---------- RetroAchievements mapping ---------- */

    case "ra-panel":
    case "ra-panel-close": {
      const appName = id ?? S.currentModalAppName;
      if (!appName) return true;
      const open = act === "ra-panel" && S.raPanelOpen !== appName;
      S.raPanelOpen = open ? appName : null;
      if (open) {
        S.achSourceModalOpen = null;
        S.achEditPanelOpen = null;
        S.achStoreAppIdEditor = null;
      }
      const s = summaryOf(appName);
      const content = document.getElementById("drawer-tab-content");
      if (content && s) content.innerHTML = renderDrawerAchievements(s);
      return true;
    }

    case "ra-recent": {
      const appName = S.raPanelOpen;
      const s = appName ? summaryOf(appName) : undefined;
      if (!appName || !s || S.raRecentLoading) return true;
      S.raRecentLoading = true;
      repaintRaPanel(appName, s);
      void raRecentGames()
        .then((games) => {
          S.raRecent = games;
        })
        .catch((error) => toast(String(error), "err"))
        .finally(() => {
          S.raRecentLoading = false;
          if (S.raPanelOpen === appName && S.currentModalAppName === appName) {
            repaintRaPanel(appName, s);
          }
        });
      return true;
    }

    case "ra-use": {
      const gameId = t.dataset.game || "";
      const input = document.getElementById("ra-game-id") as HTMLInputElement | null;
      if (input && /^\d+$/.test(gameId)) input.value = gameId;
      return true;
    }

    case "ra-save": {
      const appName = id ?? S.raPanelOpen;
      if (!appName) return true;
      const input = document.getElementById("ra-game-id") as HTMLInputElement | null;
      const value = input?.value?.trim() || "";
      if (!/^\d+$/.test(value) || !setRaGame(appName, value)) {
        toast(i18n("ach.raInvalid"), "err");
        return true;
      }
      S.raPanelOpen = null;
      toast(i18n("ach.raSaved"), "ok");
      forgetRaProgress(appName);
      void fetchAndRenderAchievements(appName, true);
      return true;
    }

    case "ra-clear": {
      const appName = id ?? S.raPanelOpen;
      if (!appName) return true;
      setRaGame(appName, "");
      S.raPanelOpen = null;
      toast(i18n("ach.raCleared"), "ok");
      forgetRaProgress(appName);
      void fetchAndRenderAchievements(appName, true);
      return true;
    }

    case "ach-detail-edit": {
      const appName = id ?? S.currentModalAppName;
      const achName = t.dataset.ach;
      if (!appName || !achName) return true;
      const key = `${appName}:${achName}`;
      S.achDetailEditOpen = S.achDetailEditOpen === key ? null : key;
      repaintAchievementsTab(appName, true);
      return true;
    }

    case "ach-pin": {
      const appName = id ?? S.currentModalAppName;
      const achName = t.dataset.ach;
      if (!appName || !achName) return true;
      const result = toggleAchievementPin(appName, achName);
      if (result === "full") {
        toast(i18n("ach.pinLimit"), "err");
        return true;
      }
      toast(i18n(result === "pinned" ? "ach.pinActionToast" : "ach.unpinActionToast"), "ok");
      if (S.currentModalAppName === appName) repaintAchievementsTab(appName, true);
      return true;
    }

    case "ach-pin-move": {
      const appName = id ?? S.currentModalAppName;
      const achName = t.dataset.ach;
      if (!appName || !achName) return true;
      const dir = Number(t.dataset.dir) < 0 ? -1 : 1;
      if (
        moveAchievementPin(appName, achName, dir) &&
        S.currentModalAppName === appName
      ) {
        repaintAchievementsTab(appName, true);
      }
      return true;
    }

    case "ach-showcase-pin": {
      const appName = id ?? S.currentModalAppName;
      const achName = t.dataset.ach;
      const data = appName ? S.loadedAchievements.get(appName) : undefined;
      const item = data?.achievements.find((entry) => entry.name === achName);
      if (!appName || !item) return true;
      const pinned = toggleAchievementShowcasePin(
        appName,
        summaryOf(appName)?.title || appName,
        item,
      );
      toast(i18n(pinned ? "ach.pinToast" : "ach.unpinToast"), "ok");
      if (S.currentModalAppName === appName) repaintAchievementsTab(appName, true);
      return true;
    }

    case "ach-edit-settings":
    case "ach-edit-close": {
      const appName = id ?? S.currentModalAppName;
      if (!appName) return true;
      const open = act !== "ach-edit-close" && S.achEditPanelOpen !== appName;
      S.achEditPanelOpen = open ? appName : null;
      if (open) {
        S.achSourceModalOpen = null;
        S.raPanelOpen = null;
        S.achStoreAppIdEditor = null;
      }
      const s = summaryOf(appName);
      const content = document.getElementById("drawer-tab-content");
      if (content && s) content.innerHTML = renderDrawerAchievements(s);
      return true;
    }

    case "ach-edit-mark":
    case "ach-edit-clear":
    case "ach-edit-restore": {
      const appName = id ?? S.currentModalAppName;
      const achName = t.dataset.ach;
      const data = appName ? S.loadedAchievements.get(appName) : undefined;
      const item = data?.achievements.find((entry) => entry.name === achName);
      if (!appName || !data || !item) return true;
      if (act === "ach-edit-restore") {
        setAchievementEdit(appName, achievementEditMeta(appName), item.name, null);
      } else if (act === "ach-edit-mark") {
        setAchievementEdit(appName, achievementEditMeta(appName), item.name, "unlocked");
      } else {
        const facts = storeFactsOf(item);
        setAchievementEdit(appName, achievementEditMeta(appName), item.name, "locked", facts.date);
      }
      applyAchievementEditsNow(appName);
      return true;
    }

    case "ach-edit-bulk-mark": {
      const appName = id ?? S.currentModalAppName;
      const data = appName ? S.loadedAchievements.get(appName) : undefined;
      if (!appName || !data) return true;
      const input = document.getElementById("ach-bulk-input") as HTMLTextAreaElement | null;
      // A pasted list is one entry per line, but a comma-separated row and the
      // quotes a JSON copy leaves behind are just as common.
      const tokens = parseAchievementImport(input?.value ?? "");
      if (tokens.length === 0) {
        toast(i18n("ach.editorBulkEmpty"), "err");
        return true;
      }
      const { matched, missed } = matchAchievementImport(tokens, data.achievements);
      // Only the achievements the store has not reported yet become edits; a
      // mark the store already agrees with would add an empty edit, and an
      // existing mark keeps the day it was made.
      let added = 0;
      for (const item of matched) {
        if (storeFactsOf(item).unlocked || item.user_state === "unlocked") continue;
        setAchievementEdit(appName, achievementEditMeta(appName), item.name, "unlocked");
        added += 1;
      }
      if (added > 0) applyAchievementEditsNow(appName);
      if (added > 0 && missed > 0) {
        toast(i18n("ach.editorBulkResult", { n: added, missed }), "ok");
      } else if (added > 0) {
        toast(i18n("ach.editorBulkDone", { n: added }), "ok");
      } else if (missed > 0) {
        toast(i18n("ach.editorBulkResult", { n: 0, missed }), "err");
      } else {
        toast(i18n("ach.editorBulkNone"), "ok");
      }
      return true;
    }

    case "ach-edit-mark-all": {
      const appName = id ?? S.currentModalAppName;
      const data = appName ? S.loadedAchievements.get(appName) : undefined;
      if (!appName || !data) return true;
      const pending = data.achievements.filter((item) => !storeFactsOf(item).unlocked);
      if (pending.length === 0) return true;
      void askConfirm({
        title: i18n("ach.editorMarkAll"),
        body: i18n("ach.editorMarkAllBody", { n: pending.length }),
        confirm: i18n("ach.editorMarkAll"),
        cancel: i18n("common.cancel"),
      }).then((ok) => {
        if (!ok) return;
        replaceAchievementEdits(
          appName,
          achievementEditMeta(appName),
          pending.map((item) => ({ name: item.name, state: "unlocked" as const, date: null })),
        );
        applyAchievementEditsNow(appName);
        toast(i18n("ach.editorDone"), "ok");
      });
      return true;
    }

    case "ach-edit-reset-all": {
      const appName = id ?? S.currentModalAppName;
      const data = appName ? S.loadedAchievements.get(appName) : undefined;
      if (!appName || !data) return true;
      const earned = data.achievements
        .map((item) => ({ item, facts: storeFactsOf(item) }))
        .filter((entry) => entry.facts.unlocked);
      if (earned.length === 0) return true;
      void askConfirm({
        title: i18n("ach.editorResetAll"),
        body: i18n("ach.editorResetAllBody", { n: earned.length }),
        confirm: i18n("ach.editorResetAll"),
        cancel: i18n("common.cancel"),
      }).then((ok) => {
        if (!ok) return;
        replaceAchievementEdits(
          appName,
          achievementEditMeta(appName),
          earned.map((entry) => ({
            name: entry.item.name,
            state: "locked" as const,
            date: entry.facts.date,
          })),
        );
        applyAchievementEditsNow(appName);
        toast(i18n("ach.editorDone"), "ok");
      });
      return true;
    }

    case "ach-edit-sync": {
      const appName = id ?? S.currentModalAppName;
      if (!appName) return true;
      const store =
        S.loadedAchievements.get(appName)?.data_source === "ra"
          ? i18n("ach.raTitle")
          : achievementStoreName(appName);
      void askConfirm({
        title: i18n("ach.editorSyncConfirm"),
        body: i18n("ach.editorSyncBody", { store }),
        confirm: i18n("ach.editsSettingsSync"),
        cancel: i18n("common.cancel"),
      }).then((ok) => {
        if (!ok) return;
        clearAchievementEdits(appName);
        // Put the last known store answer on screen before the fetch: an
        // offline refresh must not leave the edited numbers behind.
        applyAchievementEditsNow(appName);
        void fetchAndRenderAchievements(appName, true).then(() => {
          toast(i18n("ach.editorSynced"), "ok");
        });
      });
      return true;
    }

    default:
      return false;
  }
}
