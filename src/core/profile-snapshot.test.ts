import { beforeEach, describe, expect, it } from "vitest";
import type { EpicPlayerProfile } from "../epic-commands";
import { PROFILE_SNAPSHOT_KEY } from "./constants";
import { S } from "./state";
import { clearProfileSnapshot, loadProfileSnapshot, saveProfileSnapshot } from "./profile-snapshot";

const PROFILE: EpicPlayerProfile = {
  account_id: "account-1",
  display_name: "Player",
  total_xp: 1200,
  total_unlocked: 42,
  platinum_count: 3,
  games_count: 9,
  games: [
    {
      sandbox_id: "sandbox-1",
      app_name: "epic-app",
      app_title: "Epic Game",
      cover: null,
      total_unlocked: 10,
      total_achievements: 20,
      total_xp: 500,
      total_product_xp: 1000,
      is_platinum: false,
      unlocked_percent: 50,
      last_unlocked_date: null,
    },
  ],
  last_updated: 1_700_000_000,
};

beforeEach(() => {
  localStorage.clear();
  S.playerProfileData = null;
  S.profileFetchedAt = 0;
  S.epicAccount = "Player";
  S.epicAccountId = null;
  S.epicPhase = "library";
});

describe("profile snapshot", () => {
  it("restores the last profile for the next launch", () => {
    saveProfileSnapshot(PROFILE);
    S.playerProfileData = null;

    loadProfileSnapshot();

    const restored = S.playerProfileData as EpicPlayerProfile | null;
    expect(restored?.account_id).toBe("account-1");
    expect(restored?.games[0]?.app_title).toBe("Epic Game");
    expect(S.profileFetchedAt).toBeGreaterThan(0);
  });

  it("ignores an old snapshot and removes it", () => {
    localStorage.setItem(
      PROFILE_SNAPSHOT_KEY,
      JSON.stringify({ savedAt: 0, profile: PROFILE }),
    );

    loadProfileSnapshot();

    expect(S.playerProfileData).toBeNull();
    expect(localStorage.getItem(PROFILE_SNAPSHOT_KEY)).toBeNull();
  });

  it("never restores a profile after the account signed out", () => {
    saveProfileSnapshot(PROFILE);
    S.playerProfileData = null;
    S.epicAccount = "";
    S.epicPhase = "login";

    loadProfileSnapshot();

    expect(S.playerProfileData).toBeNull();
    expect(localStorage.getItem(PROFILE_SNAPSHOT_KEY)).toBeNull();
  });

  it("does not reuse a snapshot saved for another account", () => {
    saveProfileSnapshot(PROFILE);
    S.playerProfileData = null;
    S.epicAccountId = "another-account";

    loadProfileSnapshot();

    expect(S.playerProfileData).toBeNull();
    expect(localStorage.getItem(PROFILE_SNAPSHOT_KEY)).toBeNull();
    S.epicAccountId = null;
  });

  it("drops a malformed snapshot instead of painting it", () => {
    localStorage.setItem(PROFILE_SNAPSHOT_KEY, "{not json");

    loadProfileSnapshot();

    expect(S.playerProfileData).toBeNull();
    expect(localStorage.getItem(PROFILE_SNAPSHOT_KEY)).toBeNull();
  });

  it("clears the snapshot on sign-out", () => {
    saveProfileSnapshot(PROFILE);
    clearProfileSnapshot();
    expect(localStorage.getItem(PROFILE_SNAPSHOT_KEY)).toBeNull();
  });
});
