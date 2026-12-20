/**
 * Lazy entry point for the smart-collection rule builder.
 *
 * The editor is only opened on demand, so the handler graph imports these
 * lightweight wrappers and Vite keeps `collection-rule-editor.ts` and its
 * template code in a separate chunk.
 */

import type { CollectionRules } from "../../core/collection-rules";
import { toast } from "../../core/toast";

type RuleEditorModule = typeof import("./collection-rule-editor");

let editorModule: RuleEditorModule | null = null;
let editorPromise: Promise<RuleEditorModule> | null = null;

function loadRuleEditor(): Promise<RuleEditorModule> {
  if (editorModule) return Promise.resolve(editorModule);
  if (!editorPromise) {
    editorPromise = import("./collection-rule-editor")
      .then((module) => {
        editorModule = module;
        return module;
      })
      .catch((error) => {
        editorPromise = null;
        throw error;
      });
  }
  return editorPromise;
}

export function openRuleEditorForNew(prefill?: CollectionRules | null): void {
  void loadRuleEditor()
    .then((module) => module.openRuleEditorForNew(prefill))
    .catch((error) => toast(String(error), "err"));
}

export function openRuleEditorForCollection(colId: string): void {
  void loadRuleEditor()
    .then((module) => module.openRuleEditorForCollection(colId))
    .catch((error) => toast(String(error), "err"));
}

export async function saveRuleEditor(): Promise<boolean> {
  try {
    const module = await loadRuleEditor();
    return await module.saveRuleEditor();
  } catch (error) {
    toast(String(error), "err");
    return false;
  }
}
