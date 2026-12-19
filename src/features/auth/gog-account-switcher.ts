/**
 * GOG multi-account switcher, mirroring the Epic account-switcher pattern.
 */

import { gogGetSavedAccounts, gogSwitchAccount as gogSwitchAccountIpc, gogRemoveSavedAccount as gogRemoveAccountIpc, type SavedGogAccount } from "../../gog";
import { S } from "../../core/state";
import { updateBadge } from "../../core/nav";
import { render, scheduleRender } from "../../core/render";
import { initGogSession, resetGogAccountCaches } from "./gog-auth-actions";
import { clearGogQueue } from "../../core/gog-queue";
import { loadSharedLibrary } from "../library/shared-library";
import { toast } from "../../core/toast";
import { t } from "../../i18n";
import { setGogSummaries } from "../../core/selectors";

export async function loadSavedGogAccounts(): Promise<SavedGogAccount[]> {
  try {
    const list = await gogGetSavedAccounts();
    S.gogSavedAccounts = list;
    return list;
  } catch {
    return [];
  }
}

let switching = false;

export async function switchGogAccount(userId: string): Promise<void> {
  if (switching || !userId || userId === S.gogAccountId) return;
  switching = true;
  try {
    const result = await gogSwitchAccountIpc(userId);
    S.gogAccount = result.username;
    S.gogAccountId = result.user_id;
    S.gogSyncing = true;
    // Profile follows the newly active account.
    S.profileAccount = null;

    // Clear GOG state for fresh hydration; other stores keep their answers.
    setGogSummaries([]);
    // Waiting installs belonged to the account that just left.
    clearGogQueue();
    updateBadge("progress");
    await resetGogAccountCaches();

    await loadSavedGogAccounts();
    render();

    // Background sync
    await initGogSession();
    void loadSharedLibrary();
  } catch (e) {
    toast(String(e), "err");
  } finally {
    switching = false;
  }
}

export async function removeSavedGogAccount(userId: string): Promise<void> {
  try {
    await gogRemoveAccountIpc(userId);
    if (userId === S.gogAccountId) {
      // The backend removed the active auth.json; mirror the signed-out state.
      S.gogAccount = "";
      S.gogAccountId = null;
      S.gogPhase = "login";
      setGogSummaries([]);
      clearGogQueue();
      updateBadge("progress");
      await resetGogAccountCaches();
      void loadSharedLibrary();
    }
    await loadSavedGogAccounts();
    toast(t("settings.accountRemoved"), "ok");
    scheduleRender();
  } catch (e) {
    toast(String(e), "err");
  }
}

export function promptAddGogAccount(): void {
  S.gogAccountsAddMode = true;
  scheduleRender();
}

export function cancelAddGogAccount(): void {
  S.gogAccountsAddMode = false;
  scheduleRender();
}
