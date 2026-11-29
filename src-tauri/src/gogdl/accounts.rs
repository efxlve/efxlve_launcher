//! GOG Account Switcher module.
//!
//! Stores and switches between multiple GOG user sessions by archiving
//! each account's data in `<app_data>/gog/accounts/<user_id>/`.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedGogAccount {
    pub user_id: String,
    pub username: String,
    pub last_used: u64,
    pub is_active: bool,
    pub game_count: Option<usize>,
    #[serde(default)]
    pub avatar_url: Option<String>,
}

fn current_timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn accounts_dir(gog_dir: &Path) -> PathBuf {
    gog_dir.join("accounts")
}

/// One path segment inside the vault. Rejects `..`, separators, and absolute paths.
fn account_folder(gog_dir: &Path, id: &str) -> Result<PathBuf, String> {
    if !crate::vault_id::is_vault_id(id) {
        return Err("Invalid account id".into());
    }
    Ok(accounts_dir(gog_dir).join(id))
}

fn accounts_meta_file(gog_dir: &Path) -> PathBuf {
    accounts_dir(gog_dir).join("gog_accounts_meta.json")
}

const AUTH_JSON: &str = "auth.json";
const AUTH_VAULT: &str = "auth.vault";
const LIBRARY_SNAPSHOT: &str = "efxlve_gog_library_snapshot.json";
const ACHIEVEMENTS_CACHE: &str = "achievements_cache.json";

fn copy_if_file(src: &Path, dst: &Path) {
    if src.is_file() {
        let _ = fs::copy(src, dst);
    }
}

fn restore_or_remove(src: &Path, dst: &Path) {
    if src.is_file() {
        let _ = fs::copy(src, dst);
    } else if dst.is_file() {
        let _ = fs::remove_file(dst);
    }
}

/// Reads the active account from the sealed vault, or a legacy auth.json.
fn read_active_gog_user(gog_dir: &Path) -> Option<String> {
    let tokens = super::cache::load_tokens_from_dir(gog_dir)?;
    (!tokens.user_id.is_empty()).then_some(tokens.user_id)
}

fn dedup_saved_accounts(list: &mut Vec<SavedGogAccount>) {
    const GOG_OAUTH_CLIENT_ID: &str = "46899977096215655";
    let mut seen = std::collections::HashSet::new();
    list.retain(|acc| {
        if acc.user_id.is_empty() || acc.user_id == GOG_OAUTH_CLIENT_ID {
            return false;
        }
        seen.insert(acc.user_id.clone())
    });
}

fn read_accounts_meta(gog_dir: &Path) -> Vec<SavedGogAccount> {
    let path = accounts_meta_file(gog_dir);
    if !path.is_file() {
        return Vec::new();
    }
    let mut list: Vec<SavedGogAccount> = fs::read_to_string(&path)
        .ok()
        .and_then(|data| serde_json::from_str(&data).ok())
        .unwrap_or_default();
    dedup_saved_accounts(&mut list);
    list
}

fn write_accounts_meta(gog_dir: &Path, list: &[SavedGogAccount]) {
    let dir = accounts_dir(gog_dir);
    let _ = fs::create_dir_all(&dir);
    let path = accounts_meta_file(gog_dir);
    let mut unique = list.to_vec();
    dedup_saved_accounts(&mut unique);
    if let Ok(serialized) = serde_json::to_string_pretty(&unique) {
        let _ = fs::write(&path, serialized);
    }
}

fn archive_sidecars(gog_dir: &Path, acc_dir: &Path) {
    copy_if_file(
        &gog_dir.join(LIBRARY_SNAPSHOT),
        &acc_dir.join(LIBRARY_SNAPSHOT),
    );
    copy_if_file(
        &gog_dir.join(ACHIEVEMENTS_CACHE),
        &acc_dir.join(ACHIEVEMENTS_CACHE),
    );
}

/// Ensures the current active GOG user is saved in accounts/<user_id>/.
pub fn ensure_current_gog_account_saved(gog_dir: &Path, username: Option<&str>) {
    let Some(active_id) = read_active_gog_user(gog_dir) else {
        return;
    };

    let Ok(acc_dir) = account_folder(gog_dir, &active_id) else {
        return;
    };
    let _ = fs::create_dir_all(&acc_dir);

    // Archive the sealed tokens for this account, converting a legacy copy.
    if let Some(tokens) = super::cache::load_tokens_from_dir(gog_dir) {
        let _ = super::cache::save_vault_tokens(&acc_dir.join(AUTH_VAULT), &tokens);
        let _ = fs::remove_file(acc_dir.join(AUTH_JSON));
    }
    archive_sidecars(gog_dir, &acc_dir);

    // Update metadata
    let mut list = read_accounts_meta(gog_dir);
    let now = current_timestamp();
    let name = username.unwrap_or("GOG User").to_string();
    if let Some(existing) = list.iter_mut().find(|a| a.user_id == active_id) {
        if !name.is_empty() && name != "GOG User" {
            existing.username = name;
        }
        existing.last_used = now;
        existing.is_active = true;
    } else {
        list.push(SavedGogAccount {
            user_id: active_id.clone(),
            username: name,
            last_used: now,
            is_active: true,
            game_count: None,
            avatar_url: None,
        });
    }

    for acc in list.iter_mut() {
        acc.is_active = acc.user_id == active_id;
    }

    write_accounts_meta(gog_dir, &list);
}

/// Removes the library and achievement snapshots shared by every account.
/// Each account keeps its own copy under `accounts/<user_id>/`.
pub fn clear_global_sidecars(gog_dir: &Path) {
    let _ = fs::remove_file(gog_dir.join(LIBRARY_SNAPSHOT));
    let _ = fs::remove_file(gog_dir.join(ACHIEVEMENTS_CACHE));
}

/// Finishes a fresh OAuth login: the new sealed token vault is copied into its
/// account folder without touching that folder's snapshots, and the folder's
/// own library and achievement snapshots become the global ones. A brand-new
/// account therefore starts empty instead of inheriting the previous user.
pub fn adopt_logged_in_account(gog_dir: &Path, user_id: &str, username: &str) {
    let Ok(acc_dir) = account_folder(gog_dir, user_id) else {
        return;
    };
    let _ = fs::create_dir_all(&acc_dir);
    if let Some(tokens) = super::cache::load_tokens_from_dir(gog_dir) {
        let _ = super::cache::save_vault_tokens(&acc_dir.join(AUTH_VAULT), &tokens);
    }
    let _ = fs::remove_file(acc_dir.join(AUTH_JSON));
    restore_or_remove(
        &acc_dir.join(LIBRARY_SNAPSHOT),
        &gog_dir.join(LIBRARY_SNAPSHOT),
    );
    restore_or_remove(
        &acc_dir.join(ACHIEVEMENTS_CACHE),
        &gog_dir.join(ACHIEVEMENTS_CACHE),
    );

    let mut list = read_accounts_meta(gog_dir);
    let now = current_timestamp();
    let name = if username.trim().is_empty() {
        "GOG User".to_string()
    } else {
        username.trim().to_string()
    };
    if let Some(existing) = list.iter_mut().find(|a| a.user_id == user_id) {
        if name != "GOG User" {
            existing.username = name;
        }
        existing.last_used = now;
    } else {
        list.push(SavedGogAccount {
            user_id: user_id.to_string(),
            username: name,
            last_used: now,
            is_active: true,
            game_count: None,
            avatar_url: None,
        });
    }
    for acc in list.iter_mut() {
        acc.is_active = acc.user_id == user_id;
    }
    write_accounts_meta(gog_dir, &list);
}

/// Keeps the saved account's GOG avatar in step with the profile fetch.
pub fn set_saved_account_avatar(gog_dir: &Path, user_id: &str, avatar_url: Option<&str>) {
    let Some(avatar_url) = avatar_url.map(str::trim).filter(|url| !url.is_empty()) else {
        return;
    };
    let mut list = read_accounts_meta(gog_dir);
    let Some(account) = list.iter_mut().find(|account| account.user_id == user_id) else {
        return;
    };
    if account.avatar_url.as_deref() == Some(avatar_url) {
        return;
    }
    account.avatar_url = Some(avatar_url.to_string());
    write_accounts_meta(gog_dir, &list);
}

/// Keeps the saved account's owned-game count in step with the library cache.
pub fn set_saved_account_game_count(gog_dir: &Path, user_id: &str, game_count: usize) {
    let mut list = read_accounts_meta(gog_dir);
    let Some(account) = list.iter_mut().find(|account| account.user_id == user_id) else {
        return;
    };
    if account.game_count == Some(game_count) {
        return;
    }
    account.game_count = Some(game_count);
    write_accounts_meta(gog_dir, &list);
}

/// Returns all saved GOG accounts, sorted by active first then last_used descending.
pub fn list_saved_gog_accounts(
    gog_dir: &Path,
    current_username: Option<&str>,
) -> Vec<SavedGogAccount> {
    ensure_current_gog_account_saved(gog_dir, current_username);

    let active_id = read_active_gog_user(gog_dir).unwrap_or_default();
    let mut list = read_accounts_meta(gog_dir);

    for acc in list.iter_mut() {
        acc.is_active = !active_id.is_empty() && acc.user_id == active_id;
    }

    list.sort_by(|a, b| {
        b.is_active
            .cmp(&a.is_active)
            .then_with(|| b.last_used.cmp(&a.last_used))
    });

    list
}

/// Switches the active GOG account to the target user_id.
pub fn switch_gog_account(
    gog_dir: &Path,
    target_user_id: &str,
    current_username: Option<&str>,
) -> Result<SavedGogAccount, String> {
    // 1. Save current
    ensure_current_gog_account_saved(gog_dir, current_username);

    // 2. Locate target and read its sealed tokens (legacy auth.json migrates)
    let target_dir = account_folder(gog_dir, target_user_id)?;
    let target_tokens = super::cache::load_tokens_from_dir(&target_dir).ok_or_else(|| {
        format!(
            "Saved credentials for GOG account {} not found",
            target_user_id
        )
    })?;

    // 3. Restore the target's vault as the global token file
    super::cache::save_vault_tokens(&gog_dir.join(AUTH_VAULT), &target_tokens)
        .map_err(|error| error.to_string())?;
    let _ = fs::remove_file(gog_dir.join(AUTH_JSON));

    // 4. Restore sidecars
    restore_or_remove(
        &target_dir.join(LIBRARY_SNAPSHOT),
        &gog_dir.join(LIBRARY_SNAPSHOT),
    );
    restore_or_remove(
        &target_dir.join(ACHIEVEMENTS_CACHE),
        &gog_dir.join(ACHIEVEMENTS_CACHE),
    );

    // 5. Update metadata
    let mut list = read_accounts_meta(gog_dir);
    let now = current_timestamp();
    let mut switched_acc: Option<SavedGogAccount> = None;

    for acc in list.iter_mut() {
        if acc.user_id == target_user_id {
            acc.last_used = now;
            acc.is_active = true;
            switched_acc = Some(acc.clone());
        } else {
            acc.is_active = false;
        }
    }

    write_accounts_meta(gog_dir, &list);
    switched_acc.ok_or_else(|| "GOG account not found in registry".to_string())
}

/// Removes a saved GOG account.
pub fn remove_saved_gog_account(gog_dir: &Path, target_user_id: &str) -> Result<(), String> {
    let target_dir = account_folder(gog_dir, target_user_id)?;
    if target_dir.is_dir() {
        let _ = fs::remove_dir_all(&target_dir);
    }

    let mut list = read_accounts_meta(gog_dir);
    list.retain(|a| a.user_id != target_user_id);
    write_accounts_meta(gog_dir, &list);

    // If removing the currently active user, remove the token vault and the
    // global snapshots too; they belong to the account that no longer exists.
    if let Some(active_id) = read_active_gog_user(gog_dir) {
        if active_id == target_user_id {
            let _ = fs::remove_file(gog_dir.join(AUTH_VAULT));
            let _ = fs::remove_file(gog_dir.join(AUTH_JSON));
            clear_global_sidecars(gog_dir);
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_gog_account_roundtrip() {
        let dir = std::env::temp_dir().join(format!("efxlve-test-gog-acc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // Write a fake GOG auth.json
        let fake_auth = r#"{"46899977096215655": {"access_token": "test", "refresh_token": "test", "user_id": "gog_user_1"}}"#;
        fs::write(dir.join("auth.json"), fake_auth).unwrap();

        // List should auto-save
        let list = list_saved_gog_accounts(&dir, Some("TestGogUser"));
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].user_id, "gog_user_1");
        assert_eq!(list[0].username, "TestGogUser");
        assert!(list[0].is_active);
        set_saved_account_game_count(&dir, "gog_user_1", 42);
        let list = list_saved_gog_accounts(&dir, Some("TestGogUser"));
        assert_eq!(list[0].game_count, Some(42));

        // Add second account
        let acc2_dir = dir.join("accounts").join("gog_user_2");
        fs::create_dir_all(&acc2_dir).unwrap();
        let fake_auth_2 = r#"{"46899977096215655": {"access_token": "test2", "refresh_token": "test2", "user_id": "gog_user_2"}}"#;
        fs::write(acc2_dir.join("auth.json"), fake_auth_2).unwrap();

        let mut meta = read_accounts_meta(&dir);
        meta.push(SavedGogAccount {
            user_id: "gog_user_2".into(),
            username: "SecondGogUser".into(),
            last_used: 100,
            is_active: false,
            game_count: None,
            avatar_url: None,
        });
        write_accounts_meta(&dir, &meta);

        // Switch to account 2
        let switched = switch_gog_account(&dir, "gog_user_2", Some("TestGogUser")).unwrap();
        assert_eq!(switched.user_id, "gog_user_2");

        // Remove account 1
        remove_saved_gog_account(&dir, "gog_user_1").unwrap();
        let list2 = list_saved_gog_accounts(&dir, Some("SecondGogUser"));
        assert_eq!(list2.len(), 1);
        assert_eq!(list2[0].user_id, "gog_user_2");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_new_login_does_not_inherit_the_previous_snapshot() {
        let dir =
            std::env::temp_dir().join(format!("efxlve-test-gog-adopt-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // Account A is active and its snapshots are the global ones.
        fs::write(
            dir.join("auth.json"),
            r#"{"46899977096215655": {"access_token": "a", "refresh_token": "a", "user_id": "user_a"}}"#,
        )
        .unwrap();
        fs::write(dir.join(LIBRARY_SNAPSHOT), "a-library").unwrap();
        fs::write(dir.join(ACHIEVEMENTS_CACHE), "a-achievements").unwrap();
        let list = list_saved_gog_accounts(&dir, Some("UserA"));
        assert_eq!(list.len(), 1);

        // A different account completes OAuth: nothing of A may survive.
        fs::write(
            dir.join("auth.json"),
            r#"{"46899977096215655": {"access_token": "b", "refresh_token": "b", "user_id": "user_b"}}"#,
        )
        .unwrap();
        adopt_logged_in_account(&dir, "user_b", "UserB");
        assert!(!dir.join(LIBRARY_SNAPSHOT).exists());
        assert!(!dir.join(ACHIEVEMENTS_CACHE).exists());
        let list = list_saved_gog_accounts(&dir, Some("UserB"));
        let active = list.iter().find(|a| a.is_active).unwrap();
        assert_eq!(active.user_id, "user_b");

        // A returning account gets its own snapshots back, not B's empty ones.
        fs::write(dir.join(LIBRARY_SNAPSHOT), "b-library").unwrap();
        fs::write(
            dir.join("auth.json"),
            r#"{"46899977096215655": {"access_token": "a2", "refresh_token": "a2", "user_id": "user_a"}}"#,
        )
        .unwrap();
        adopt_logged_in_account(&dir, "user_a", "UserA");
        assert_eq!(fs::read_to_string(dir.join(LIBRARY_SNAPSHOT)).unwrap(), "a-library");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_rejects_path_escape() {
        let dir =
            std::env::temp_dir().join(format!("efxlve-test-gog-escape-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("accounts")).unwrap();
        let secret = dir.join("secret.txt");
        fs::write(&secret, "keep").unwrap();

        assert!(remove_saved_gog_account(&dir, r"..\secret.txt").is_err());
        assert!(remove_saved_gog_account(&dir, "../secret.txt").is_err());
        assert!(switch_gog_account(&dir, r"C:\Windows", None).is_err());
        assert_eq!(fs::read_to_string(&secret).unwrap(), "keep");

        let _ = fs::remove_dir_all(&dir);
    }
}
