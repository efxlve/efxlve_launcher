/**
 * Local snapshot of the Epic player profile.
 *
 * The backend already keeps a disk cache, but the frontend still starts each
 * launch with no profile data and paints the skeleton until that IPC answers.
 * This small snapshot lets the profile open on its real numbers and refresh in
 * the background. It is account-scoped: every login, switch and sign-out drops
 * it, and a snapshot older than a week is ignored.
 */

import type { EpicPlayerProfile } from "../epic-commands";
import { PROFILE_SNAPSHOT_KEY } from "./constants";
import { S } from "./state";

const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface ProfileSnapshot {
  savedAt: number;
  profile: EpicPlayerProfile;
}

function forget(): void {
  try {
    localStorage.removeItem(PROFILE_SNAPSHOT_KEY);
  } catch {
    // Storage is optional.
  }
}

/** Restores the previous profile when the current one is not in memory yet. */
export function loadProfileSnapshot(): void {
  if (S.playerProfileData) return;
  // A signed-out launcher must not show the previous account's profile.
  if (!S.epicAccount && S.epicPhase !== "checking") {
    forget();
    return;
  }
  try {
    const raw = localStorage.getItem(PROFILE_SNAPSHOT_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<ProfileSnapshot>;
    const profile = parsed.profile;
    if (
      !profile ||
      typeof profile.account_id !== "string" ||
      !Array.isArray(profile.games) ||
      typeof parsed.savedAt !== "number" ||
      Date.now() - parsed.savedAt > MAX_AGE_MS
    ) {
      forget();
      return;
    }
    // A saved session that points at another account must not reuse this one.
    if (S.epicAccountId && profile.account_id !== S.epicAccountId) {
      forget();
      return;
    }
    S.playerProfileData = profile;
    S.profileFetchedAt = parsed.savedAt;
  } catch {
    forget();
  }
}

/** Persists one fresh answer for the next launch. */
export function saveProfileSnapshot(profile: EpicPlayerProfile): void {
  try {
    localStorage.setItem(
      PROFILE_SNAPSHOT_KEY,
      JSON.stringify({ savedAt: Date.now(), profile } satisfies ProfileSnapshot),
    );
  } catch {
    // Quota or private storage: the backend cache still has the answer.
  }
}

/** Drops the snapshot when the account behind it is replaced. */
export function clearProfileSnapshot(): void {
  forget();
}
