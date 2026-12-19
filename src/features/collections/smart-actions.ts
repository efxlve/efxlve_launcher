/**
 * Freezes a smart collection (built-in or saved) into a manual collection the
 * player can edit freely: the snapshot keeps the current members and stops
 * following the rule.
 */

import { isCollectionIcon } from "../../core/collection-icons";
import { render } from "../../core/render";
import { uniqueStoreSummaries } from "../../core/selectors";
import { S, applyTabSort } from "../../core/state";
import { toast } from "../../core/toast";
import { epicSaveCollection } from "../../epic";
import { t } from "../../i18n";
import { smartCollection } from "../library/smart-collections";
import { resetCardChunk, syncPinnedCollectionTabs } from "../library/library-view";
import { loadEpicCollections } from "./collections-view";
import { collectionRulesOf, isSmartStoredCollection, smartCollectionGames, uniqueCollectionName } from "./collection-rule-facts";

export async function snapshotSmartCollection(id: string): Promise<void> {
  let baseName = "";
  let members: string[] = [];
  let emoji = "layers";
  const builtin = smartCollection(id);
  if (builtin) {
    baseName = builtin.label();
    members = uniqueStoreSummaries().filter((summary) => builtin.test(summary)).map((summary) => summary.appName);
  } else {
    const col = S.epicCollections.find((c) => c.id === id && isSmartStoredCollection(c));
    if (!col) return;
    baseName = col.name;
    emoji = isCollectionIcon(col.emoji) ? col.emoji : "layers";
    members = [...smartCollectionGames(collectionRulesOf(col))];
  }
  if (members.length === 0) {
    toast(t("col.snapshotEmpty"), "");
    return;
  }
  try {
    const name = uniqueCollectionName(t("col.snapshotName", { name: baseName }));
    const saved = await epicSaveCollection(name, members, undefined, emoji, "manual", null, "snapshot");
    toast(t("col.snapshotDone", { name: saved.name }), "ok");
    S.activeCollectionId = saved.id;
    S.epicFilter = "all";
    applyTabSort();
    await loadEpicCollections();
    resetCardChunk();
    syncPinnedCollectionTabs();
    render();
  } catch (e) {
    toast(t("col.saveFailed", { msg: String(e) }), "err");
  }
}
