/**
 * Click delegation handlers for game collections, tagging, marker palette,
 * and EGL collections import.
 */

import { toast } from "../../../core/toast";
import { t as i18nT } from "../../../i18n";
import { S } from "../../../core/state";
import { closeGamePage } from "../../../core/nav";
import { render } from "../../../core/render";
import { collectionGameCount } from "../../../core/game-collections";
import { toggleCollectionPin, forgetCollectionPin, movePinnedCollection, MAX_PINNED_COLLECTIONS } from "../../../core/collection-pins";
import { allStoreSummaries } from "../../../core/selectors";
import { resetCardChunk } from "../../library/library-view";
import { loadSettingsView } from "../../settings/settings-view";
import { setView } from "../../store/store-view";
import { epicDeleteCollection, epicImportEglCollections, epicSaveCollection } from "../../../epic";
import { gogImportGalaxyTags } from "../../../gog";
import { steamImportCollections } from "../../../steam";
import { hideGameIds } from "../../library/hide-games";
import {
  closeCollectionGallery,
  closeCollectionModal,
  deleteCollectionFromModal,
  loadEpicCollections,
  openCollectionGallery,
  openCollectionModal,
  openGameCollectionsModal,
  resetCollectionPickerLimit,
  saveCollectionFromModal,
  saveGameCollectionsFromModal,
  showMoreCollectionGames,
  toggleCollectionGame,
  toggleCoverGame,
  updateCedHeroDeckInPlace,
  updateColGamesListInPlace,
  updateCollectionPinUi,
  updateMarkerUi,
} from "../../collections/collections-view";
import {
  clearCollectionRailSearch,
  closeCollectionRail,
  openCollectionRail,
  refreshCollectionRailInPlace,
  setCollectionRailTab,
  setRailSeriesExpanded,
  toggleCollectionRail,
  toggleCollectionRailPin,
  toggleCollectionRailSearch,
  toggleRailSection,
} from "../../collections/collections-rail";
import { syncPinnedToolbarChips } from "../../library/library-toolbar";
import {
  cancelSeriesSync,
  createCollectionFromSeries,
  snapshotSeriesToManual,
  startSeriesSync,
  upgradeManualCollectionToSeries,
} from "../../collections/series-actions";
import {
  openRuleEditorForCollection,
  openRuleEditorForNew,
  saveRuleEditor,
} from "../../collections/collection-rule-editor";
import { snapshotSmartCollection } from "../../collections/smart-actions";
import { isSmartStoredCollection, rulesFromLibFilters } from "../../collections/collection-rule-facts";
import { libFiltersActiveCount } from "../../library/library-filters";

export function handleCollectionAction(act: string | undefined, t: HTMLElement, id?: string, targetEl?: HTMLElement): boolean {
  if (!act) return false;

  switch (act) {
    case "select-collection": {
      const colId = t.dataset.colId;
      if (colId === "all") {
        S.activeCollectionId = null;
        if (S.epicFilter === "fav") S.epicFilter = "all";
      } else if (colId === "fav") {
        S.activeCollectionId = "fav";
        S.epicFilter = "all";
      } else if (colId) {
        S.activeCollectionId = colId;
        if (S.epicFilter === "fav") S.epicFilter = "all";
      }
      // Picking a collection replaces the page under an open game page; the back
      // stack has to land there, not on the page the drawer covered.
      if (S.currentModalAppName) closeGamePage();
      resetCardChunk();
      render();
      return true;
    }

    case "open-col-gallery":
      openCollectionGallery();
      return true;

    case "open-col-rail":
      openCollectionRail();
      return true;

    case "close-col-rail":
      closeCollectionRail();
      return true;

    case "toggle-col-rail":
      toggleCollectionRail();
      return true;

    case "toggle-col-rail-pin":
      toggleCollectionRailPin();
      return true;

    case "col-rail-tab": {
      const tab = t.dataset.tab === "series" ? "series" : "lists";
      setCollectionRailTab(tab);
      return true;
    }

    case "toggle-col-rail-search":
      toggleCollectionRailSearch();
      return true;

    case "col-rail-search-clear":
      clearCollectionRailSearch();
      return true;

    case "toggle-rail-section":
      if (t.dataset.section) toggleRailSection(t.dataset.section);
      return true;

    case "col-rail-series-more":
      setRailSeriesExpanded(true);
      return true;

    case "col-rail-series-less":
      setRailSeriesExpanded(false);
      return true;

    case "series-save":
    case "series-pin": {
      const seriesKey = t.dataset.series;
      if (seriesKey) void createCollectionFromSeries(seriesKey, act === "series-pin");
      return true;
    }

    case "series-sync":
      void startSeriesSync();
      return true;

    case "series-sync-cancel":
      cancelSeriesSync();
      return true;

    case "open-collections":
      // The rail filters the library, so open the page that owns it first.
      if (S.view !== "library") {
        setView("library");
        render();
      }
      openCollectionRail();
      return true;

    case "close-col-gallery":
      closeCollectionGallery();
      return true;

    case "toggle-pinned-collection": {
      const colId = t.dataset.colId;
      if (!colId) return true;
      const res = toggleCollectionPin(colId);
      if (res === "limit_reached") {
        toast(i18nT("col.pinLimitReached", { max: MAX_PINNED_COLLECTIONS }), "err");
        return true;
      }
      const pinned = res === "pinned";
      updateCollectionPinUi(colId);
      refreshCollectionRailInPlace();
      syncPinnedToolbarChips();
      toast(i18nT(pinned ? "col.pinnedToTabs" : "col.unpinnedFromTabs"), "ok");
      return true;
    }

    case "move-pinned-collection": {
      const colId = t.dataset.colId;
      const dir = Number(t.dataset.dir || 0);
      if (colId && dir !== 0) {
        if (movePinnedCollection(colId, dir)) {
          refreshCollectionRailInPlace();
          syncPinnedToolbarChips();
        }
      }
      return true;
    }

    case "col-gallery-panel":
      return true;

    case "open-new-collection-modal": {
      openCollectionModal();
      return true;
    }

    case "edit-collection": {
      const colId = t.dataset.colId;
      if (colId) {
        const col = S.epicCollections.find((c) => c.id === colId);
        if (col && isSmartStoredCollection(col)) openRuleEditorForCollection(colId);
        else openCollectionModal(colId);
      }
      return true;
    }

    case "open-new-smart-collection":
      openRuleEditorForNew();
      return true;

    case "rule-save-btn":
      void saveRuleEditor().then((ok) => {
        if (!ok) return;
        if (S.view === "settings") void loadSettingsView();
      });
      return true;

    case "snapshot-smart-collection": {
      const colId = t.dataset.colId;
      if (S.ruleEditorOpen) closeCollectionModal();
      if (colId) void snapshotSmartCollection(colId);
      return true;
    }

    case "series-upgrade":
      void upgradeManualCollectionToSeries(t.dataset.colId ?? "");
      return true;

    case "series-snapshot":
      void snapshotSeriesToManual(t.dataset.series ?? "");
      return true;

    case "save-filters-as-collection": {
      if (libFiltersActiveCount() === 0) {
        toast(i18nT("col.saveFiltersEmpty"), "");
        return true;
      }
      openRuleEditorForNew(rulesFromLibFilters(S.libFilters));
      return true;
    }

    case "close-col-modal":
      closeCollectionModal();
      return true;

    case "col-modal-backdrop":
      if (targetEl === t) closeCollectionModal();
      return true;

    case "toggle-col-marker-palette": {
      S.isMarkerPaletteOpen = !S.isMarkerPaletteOpen;
      const pal = document.getElementById("col-marker-palette");
      if (pal) pal.classList.toggle("open", S.isMarkerPaletteOpen);
      return true;
    }

    case "pick-col-marker": {
      const marker = t.dataset.icon;
      if (marker) {
        S.colModalMarker = marker;
        S.isMarkerPaletteOpen = false;
        updateMarkerUi();
        updateCedHeroDeckInPlace();
      }
      return true;
    }

    case "clear-col-marker":
      S.colModalMarker = "";
      S.isMarkerPaletteOpen = false;
      updateMarkerUi();
      updateCedHeroDeckInPlace();
      return true;

    case "col-toggle-cover": {
      const app = t.dataset.app || (t.closest(".col-cover-pin-btn") as HTMLElement)?.dataset.app;
      if (app) toggleCoverGame(app);
      return true;
    }

    case "col-delete-ask":
      document.getElementById("col-delete-confirm")?.removeAttribute("hidden");
      document.querySelector(".col-footer-actions")?.setAttribute("hidden", "");
      return true;

    case "col-delete-cancel":
      document.getElementById("col-delete-confirm")?.setAttribute("hidden", "");
      document.querySelector(".col-footer-actions")?.removeAttribute("hidden");
      return true;

    case "col-tab-filter": {
      const filter = t.dataset.filter as "all" | "selected" | "installed";
      if (filter) {
        S.colModalTabFilter = filter;
        resetCollectionPickerLimit();
        document.querySelectorAll(".col-filter-tab").forEach((tab) => {
          tab.classList.toggle("active", (tab as HTMLElement).dataset.filter === filter);
        });
        updateColGamesListInPlace();
      }
      return true;
    }

    case "col-search-clear": {
      S.colModalSearchQuery = "";
      resetCollectionPickerLimit();
      const sInput = document.getElementById("col-search-input") as HTMLInputElement | null;
      if (sInput) {
        sInput.value = "";
        sInput.focus();
      }
      updateColGamesListInPlace();
      return true;
    }

    case "col-toggle-game": {
      const app = t.dataset.app || (t.closest(".col-game-item") as HTMLElement)?.dataset.app;
      if (app) {
        const itemEl = (t.classList.contains("col-game-item") ? t : t.closest(".col-game-item")) as HTMLElement | null;
        toggleCollectionGame(app, itemEl);
      }
      return true;
    }

    case "col-load-more":
      showMoreCollectionGames();
      return true;

    case "col-select-all": {
      const q = S.colModalSearchQuery.toLocaleLowerCase("tr");
      let matches = allStoreSummaries().filter((s) => s.title.toLocaleLowerCase("tr").includes(q));
      if (S.colModalTabFilter === "installed") {
        matches = matches.filter((s) => s.installed);
      }
      matches.forEach((s) => S.colModalSelectedApps.add(s.appName));
      updateColGamesListInPlace();
      return true;
    }

    case "col-deselect-all": {
      if (S.colModalTabFilter === "all" && !S.colModalSearchQuery.trim()) {
        S.colModalSelectedApps.clear();
      } else {
        const q = S.colModalSearchQuery.toLocaleLowerCase("tr");
        let matches = allStoreSummaries().filter((s) => s.title.toLocaleLowerCase("tr").includes(q));
        if (S.colModalTabFilter === "installed") {
          matches = matches.filter((s) => s.installed);
        }
        matches.forEach((s) => S.colModalSelectedApps.delete(s.appName));
      }
      updateColGamesListInPlace();
      return true;
    }

    case "col-save-btn":
      void saveCollectionFromModal().then((ok) => {
        if (ok && S.view === "settings") void loadSettingsView();
      });
      return true;

    case "col-delete-confirm": {
      const colId = t.dataset.colId;
      if (colId) {
        void deleteCollectionFromModal(colId).then((ok) => {
          if (ok && S.view === "settings") void loadSettingsView();
        });
      }
      return true;
    }

    case "manage-game-collections":
      if (id) openGameCollectionsModal(id);
      return true;

    case "save-game-col-btn":
      void saveGameCollectionsFromModal();
      return true;

    case "import-egl-collections":
      toast(i18nT("col.scanningEgl"), "");
      void epicImportEglCollections()
        .then((cols) => {
          toast(i18nT("col.importedCount", { count: cols.length }), "ok");
          void loadEpicCollections();
          if (S.view === "settings") void loadSettingsView();
        })
        .catch((err) => {
          toast(i18nT("col.importFailed", { msg: String(err) }), "err");
        });
      return true;

    case "gog-import-galaxy-tags":
      toast(i18nT("col.scanningGalaxy"), "");
      void gogImportGalaxyTags()
        .then((result) => {
          toast(i18nT("col.importedCount", { count: result.collections.length }), "ok");
          if (result.hidden.length) hideGameIds(result.hidden);
          void loadEpicCollections();
          if (S.view === "settings") void loadSettingsView();
        })
        .catch((err) => {
          toast(i18nT("col.importFailed", { msg: String(err) }), "err");
        });
      return true;

    case "steam-import-collections":
      toast(i18nT("col.scanningSteam"), "");
      void steamImportCollections()
        .then((result) => {
          toast(i18nT("col.importedCount", { count: result.collections.length }), "ok");
          if (result.hidden.length) hideGameIds(result.hidden);
          void loadEpicCollections();
          if (S.view === "settings") void loadSettingsView();
        })
        .catch((err) => {
          toast(i18nT("col.importFailed", { msg: String(err) }), "err");
        });
      return true;

    case "col-merge-ask": {
      const colId = t.dataset.id;
      S.colDeleteConfirm = null;
      S.colMergeSource = S.colMergeSource === colId ? null : colId ?? null;
      render();
      return true;
    }

    case "col-merge-cancel":
      S.colMergeSource = null;
      render();
      return true;

    case "col-merge-into": {
      const sourceId = t.dataset.source;
      const targetId = t.dataset.id;
      S.colMergeSource = null;
      void mergeCollectionsInto(sourceId, targetId);
      return true;
    }

    case "col-settings-delete-ask": {
      const colId = t.dataset.id;
      S.colMergeSource = null;
      S.colDeleteConfirm = S.colDeleteConfirm === colId ? null : colId ?? null;
      render();
      return true;
    }

    case "col-settings-delete-cancel":
      S.colDeleteConfirm = null;
      render();
      return true;

    case "col-settings-delete-confirm": {
      const colId = t.dataset.id;
      S.colDeleteConfirm = null;
      if (colId) {
        void deleteCollectionFromModal(colId).then((ok) => {
          if (ok && S.view === "settings") void loadSettingsView();
        });
      }
      return true;
    }

    default:
      return false;
  }
}

/** Unions the source collection's games into the target and removes the source. */
async function mergeCollectionsInto(sourceId?: string, targetId?: string): Promise<void> {
  const source = S.epicCollections.find((c) => c.id === sourceId);
  const target = S.epicCollections.find((c) => c.id === targetId);
  if (!source || !target) return;
  // Smart collections have no stored members to union; merging stays manual-only.
  if (isSmartStoredCollection(source) || isSmartStoredCollection(target)) return;
  const merged = [...new Set([...target.app_names, ...source.app_names])];
  try {
    await epicSaveCollection(target.name, merged, target.id);
    await epicDeleteCollection(source.id);
    forgetCollectionPin(source.id);
    toast(i18nT("col.merged", { count: collectionGameCount(source), name: target.name }), "ok");
    await loadEpicCollections();
    if (S.view === "settings") void loadSettingsView();
  } catch (e) {
    toast(i18nT("col.mergeFailed", { msg: String(e) }), "err");
  }
}
