/**
 * Lazy entry point for the Split (master-detail) library workspace.
 *
 * Static callers stay synchronous: before the chunk arrives they get a small
 * placeholder and a repaint is scheduled once `library-split.ts` loads. Tests
 * and code that already run inside the Split flow import the implementation
 * directly.
 */

import { esc } from "../../core/utils";
import { scheduleRender } from "../../core/render";
import { S } from "../../core/state";
import type { EpicSummary } from "../../epic";
import { t } from "../../i18n";

type SplitModule = typeof import("./library-split");

let splitModule: SplitModule | null = null;
let splitPromise: Promise<SplitModule> | null = null;

function repaintIfSplitVisible(): void {
  if (S.view === "library" && S.epicViewMode === "split") scheduleRender();
}

function loadSplit(): Promise<SplitModule> {
  if (splitModule) return Promise.resolve(splitModule);
  if (!splitPromise) {
    splitPromise = import("./library-split")
      .then((module) => {
        const first = !splitModule;
        splitModule = module;
        if (first) repaintIfSplitVisible();
        return module;
      })
      .catch((error) => {
        splitPromise = null;
        throw error;
      });
  }
  return splitPromise;
}

/** Warms the Split chunk without changing the current view. */
export function preloadSplitView(): Promise<void> {
  return loadSplit().then(() => undefined);
}

function whenLoaded(run: (module: SplitModule) => void): void {
  void loadSplit()
    .then((module) => {
      // The chunk may resolve after the reader left Split; a stale callback must
      // not touch another view's DOM or Split selection state.
      if (S.view === "library" && S.epicViewMode === "split") run(module);
    })
    .catch(() => undefined);
}

/** Placeholder shown for the frame before the Split chunk resolves. */
function splitPlaceholder(contextHtml: string): string {
  return `
    <div class="lib-split" id="lib-split">
      <aside class="lib-split-nav" id="lib-split-nav" aria-label="${esc(t("nav.library"))}"></aside>
      <div class="lib-split-pane" id="lib-split-pane">
        ${contextHtml}
        <section class="lib-split-detail" id="lib-split-detail"></section>
      </div>
    </div>`;
}

export function renderSplitLibrary(visible: EpicSummary[], contextHtml = ""): string {
  if (splitModule) return splitModule.renderSplitLibrary(visible, contextHtml);
  void preloadSplitView();
  return splitPlaceholder(contextHtml);
}

export function refreshSplitTreeInPlace(visible?: EpicSummary[]): void {
  if (splitModule) {
    splitModule.refreshSplitTreeInPlace(visible);
    return;
  }
  whenLoaded((module) => module.refreshSplitTreeInPlace(visible));
}

export function hydrateSplitGamePage(): void {
  if (splitModule) {
    splitModule.hydrateSplitGamePage();
    return;
  }
  whenLoaded((module) => module.hydrateSplitGamePage());
}

export function selectSplitGame(appName: string): void {
  if (splitModule) {
    splitModule.selectSplitGame(appName);
    return;
  }
  whenLoaded((module) => module.selectSplitGame(appName));
}

export function queueSplitTreeFilter(query: string): void {
  if (splitModule) {
    splitModule.queueSplitTreeFilter(query);
    return;
  }
  // Keep the shared query current while the chunk loads so the repaint after
  // resolution renders the text the reader already typed instead of the old
  // value, and a follow-up clear cancels it in the same order as inside Split.
  S.splitSearchQuery = query;
  whenLoaded((module) => module.queueSplitTreeFilter(S.splitSearchQuery));
}

export function syncSplitTreeFilter(query: string): void {
  if (splitModule) {
    splitModule.syncSplitTreeFilter(query);
    return;
  }
  S.splitSearchQuery = query;
  whenLoaded((module) => module.syncSplitTreeFilter(query));
}

export function markSplitSelection(appName: string): void {
  if (splitModule) {
    splitModule.markSplitSelection(appName);
    return;
  }
  whenLoaded((module) => module.markSplitSelection(appName));
}

export function toggleSplitGroup(groupId: string): void {
  if (splitModule) {
    splitModule.toggleSplitGroup(groupId);
    return;
  }
  whenLoaded((module) => module.toggleSplitGroup(groupId));
}

export function expandSplitGroup(groupId: string): void {
  if (splitModule) {
    splitModule.expandSplitGroup(groupId);
    return;
  }
  whenLoaded((module) => module.expandSplitGroup(groupId));
}

export function toggleSplitInstalledOnly(): void {
  if (splitModule) {
    splitModule.toggleSplitInstalledOnly();
    return;
  }
  whenLoaded((module) => module.toggleSplitInstalledOnly());
}
