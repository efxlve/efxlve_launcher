//! Epic Games Account Switcher module.
//!
//! Stores and switches between multiple Epic Games user sessions by archiving
//! each account's `user.json` in `%USERPROFILE%\.config\legendary\accounts\<account_id>\`.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedAccount {
    pub account_id: String,
    pub display_name: String,
    pub last_used: u64,
    pub is_active: bool,
    pub game_count: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct UserJsonMinimal {
    pub account_id: Option<String>,
    #[serde(rename = "displayName")]
    pub display_name: Option<String>,
}

fn current_timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn accounts_dir(config_dir: &Path) -> PathBuf {
    config_dir.join("accounts")
}

/// One path segment inside the vault. Rejects `..`, separators, and absolute paths.
fn account_folder(config_dir: &Path, id: &str) -> Result<PathBuf, String> {
    if !crate::vault_id::is_vault_id(id) {
        return Err("Invalid account id".into());
    }
    Ok(accounts_dir(config_dir).join(id))
}

fn accounts_meta_file(config_dir: &Path) -> PathBuf {
    accounts_dir(config_dir).join("accounts_meta.json")
}

/// Reads the currently active user.json in config_dir and returns (account_id, display_name).
pub fn read_active_user(config_dir: &Path) -> Option<(String, String)> {
    let user_path = config_dir.join("user.json");
    if !user_path.is_file() {
        return None;
    }
    let data = fs::read_to_string(&user_path).ok()?;
    let parsed: UserJsonMinimal = serde_json::from_str(&data).ok()?;
    match (parsed.account_id, parsed.display_name) {
        (Some(id), Some(name)) if !id.trim().is_empty() => {
            Some((id.trim().to_string(), name.trim().to_string()))
        }
        _ => None,
    }
}

/// Ensures the currently active user in config_dir/user.json is safely archived in accounts/<id>/.
pub fn ensure_current_account_saved(config_dir: &Path) {
    let Some((active_id, active_name)) = read_active_user(config_dir) else {
        return;
    };

    let Ok(acc_dir) = account_folder(config_dir, &active_id) else {
        return;
    };
    let _ = fs::create_dir_all(&acc_dir);

    // Copy user.json to accounts/<id>/user.json
    let src_user = config_dir.join("user.json");
    let dst_user = acc_dir.join("user.json");
    let _ = fs::copy(&src_user, &dst_user);

    archive_sidecars(config_dir, &acc_dir);

    // Update metadata list
    let mut list = read_accounts_meta(config_dir);
    let now = current_timestamp();
    if let Some(existing) = list.iter_mut().find(|a| a.account_id == active_id) {
        existing.display_name = active_name.clone();
        existing.last_used = now;
        existing.is_active = true;
    } else {
        list.push(SavedAccount {
            account_id: active_id.clone(),
            display_name: active_name,
            last_used: now,
            is_active: true,
            game_count: None,
        });
    }

    // Set other accounts as not active
    for acc in list.iter_mut() {
        acc.is_active = acc.account_id == active_id;
    }

    write_accounts_meta(config_dir, &list);
}

const LIBRARY_SNAPSHOT: &str = "efxlve_library_snapshot.json";
const PROFILE_CACHE: &str = "profile_cache.json";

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

/// Restores this account's library, or writes an empty snapshot.
/// A missing file would make the next read scan shared metadata from the previous account.
fn restore_library_snapshot(src: &Path, dst: &Path) {
    if src.is_file() {
        let _ = fs::copy(src, dst);
    } else {
        let _ = fs::write(dst, "[]");
    }
}

fn archive_sidecars(config_dir: &Path, acc_dir: &Path) {
    copy_if_file(
        &config_dir.join(LIBRARY_SNAPSHOT),
        &acc_dir.join(LIBRARY_SNAPSHOT),
    );
    copy_if_file(
        &config_dir.join(PROFILE_CACHE),
        &acc_dir.join(PROFILE_CACHE),
    );
}

/// Copies the active library snapshot and profile cache into the signed-in account folder.
pub fn archive_active_sidecars(config_dir: &Path) {
    let Some((active_id, _)) = read_active_user(config_dir) else {
        return;
    };
    let Ok(acc_dir) = account_folder(config_dir, &active_id) else {
        return;
    };
    let _ = fs::create_dir_all(&acc_dir);
    archive_sidecars(config_dir, &acc_dir);

    // Refresh this account's archived game count while the snapshot is current.
    if let Some(count) = snapshot_game_count(&acc_dir) {
        let mut list = read_accounts_meta(config_dir);
        let mut dirty = false;
        for acc in list.iter_mut() {
            if acc.account_id == active_id && acc.game_count != Some(count) {
                acc.game_count = Some(count);
                dirty = true;
            }
        }
        if dirty {
            write_accounts_meta(config_dir, &list);
        }
    }
}

/// Clears the shared library snapshot and profile cache after a new login.
/// The snapshot becomes `[]` so the UI does not scan the previous account's
/// metadata. Archived copies stay in the account folder. The next `list` fills the snapshot.
pub fn discard_shared_session_cache(config_dir: &Path) {
    let _ = fs::write(config_dir.join(LIBRARY_SNAPSHOT), "[]");
    let _ = fs::remove_file(config_dir.join(PROFILE_CACHE));
    super::skip::remove_stub_metadata(config_dir);
}

fn read_accounts_meta(config_dir: &Path) -> Vec<SavedAccount> {
    let path = accounts_meta_file(config_dir);
    if !path.is_file() {
        return Vec::new();
    }
    fs::read_to_string(&path)
        .ok()
        .and_then(|data| serde_json::from_str(&data).ok())
        .unwrap_or_default()
}

fn write_accounts_meta(config_dir: &Path, list: &[SavedAccount]) {
    let dir = accounts_dir(config_dir);
    let _ = fs::create_dir_all(&dir);
    let path = accounts_meta_file(config_dir);
    if let Ok(serialized) = serde_json::to_string_pretty(list) {
        let _ = fs::write(&path, serialized);
    }
}

/// Number of games in an account's archived library snapshot (best effort).
fn snapshot_game_count(acc_dir: &Path) -> Option<usize> {
    let text = fs::read_to_string(acc_dir.join(LIBRARY_SNAPSHOT)).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    value.as_array().map(|games| games.len())
}

/// Returns all saved accounts, ensuring current active user is included.
pub fn list_saved_accounts(config_dir: &Path) -> Vec<SavedAccount> {
    ensure_current_account_saved(config_dir);

    let active_id = read_active_user(config_dir)
        .map(|(id, _)| id)
        .unwrap_or_default();
    let mut list = read_accounts_meta(config_dir);

    // Backfill the archived game count once per account so the profile can show
    // what an inactive account still holds without scanning shared metadata.
    let mut dirty = false;
    for acc in list.iter_mut() {
        if acc.game_count.is_none() {
            let Ok(folder) = account_folder(config_dir, &acc.account_id) else {
                continue;
            };
            let count = snapshot_game_count(&folder);
            if let Some(count) = count {
                acc.game_count = Some(count);
                dirty = true;
            }
        }
    }
    if dirty {
        write_accounts_meta(config_dir, &list);
    }

    for acc in list.iter_mut() {
        acc.is_active = !active_id.is_empty() && acc.account_id == active_id;
    }

    // Sort: active account first, then last_used descending
    list.sort_by(|a, b| {
        b.is_active
            .cmp(&a.is_active)
            .then_with(|| b.last_used.cmp(&a.last_used))
    });

    list
}

/// Restores this account's library and profile into the shared slots, or
/// clears them so the previous account's files are not shown under the new one.
fn restore_account_sidecars(config_dir: &Path, acc_dir: &Path) {
    if acc_dir.join(LIBRARY_SNAPSHOT).is_file() {
        restore_library_snapshot(
            &acc_dir.join(LIBRARY_SNAPSHOT),
            &config_dir.join(LIBRARY_SNAPSHOT),
        );
        restore_or_remove(
            &acc_dir.join(PROFILE_CACHE),
            &config_dir.join(PROFILE_CACHE),
        );
        super::skip::remove_stub_metadata(config_dir);
    } else {
        // A new or never-synced account has no snapshot of its own; the shared
        // one still belongs to the previous session.
        discard_shared_session_cache(config_dir);
    }
}

/// Switches the active account to target_account_id.
pub fn switch_account(config_dir: &Path, target_account_id: &str) -> Result<SavedAccount, String> {
    // 1. First save currently active user
    ensure_current_account_saved(config_dir);

    // 2. Locate target account folder
    let target_dir = account_folder(config_dir, target_account_id)?;
    let target_user = target_dir.join("user.json");
    if !target_user.is_file() {
        return Err(format!(
            "Saved credentials for account {} not found",
            target_account_id
        ));
    }

    // 3. Copy target user.json into active position
    let active_user = config_dir.join("user.json");
    fs::copy(&target_user, &active_user)
        .map_err(|e| format!("Failed to activate account user.json: {e}"))?;

    // 4. Restore this account's library and profile, or clear the shared copies
    // so the previous account's files are not shown under the new session.
    restore_account_sidecars(config_dir, &target_dir);

    // 5. Update last_used in metadata
    let mut list = read_accounts_meta(config_dir);
    let now = current_timestamp();
    let mut switched_acc: Option<SavedAccount> = None;

    for acc in list.iter_mut() {
        if acc.account_id == target_account_id {
            acc.last_used = now;
            acc.is_active = true;
            switched_acc = Some(acc.clone());
        } else {
            acc.is_active = false;
        }
    }

    write_accounts_meta(config_dir, &list);

    switched_acc.ok_or_else(|| "Account not found in registry".to_string())
}

/// Installs the `user.json` written by a throwaway legendary config as the
/// active session. The previous session is archived first, so a failed install
/// leaves the player signed in. Returns the new display name.
pub fn install_active_user(config_dir: &Path, source_config: &Path) -> Result<String, String> {
    let Some((new_id, new_name)) = read_active_user(source_config) else {
        // `legendary auth` exits 0 even when it failed to write a session.
        return Err("@t:err.loginFailed".into());
    };
    let new_dir = account_folder(config_dir, &new_id)?;
    let previous = read_active_user(config_dir).map(|(id, _)| id);
    ensure_current_account_saved(config_dir);

    // The old session must really be in the vault before its live copy is
    // replaced; otherwise a failed swap would sign the player out.
    if let Some(id) = previous.as_deref() {
        let archived = account_folder(config_dir, id)
            .ok()
            .map(|dir| dir.join("user.json"));
        if archived.as_deref().is_none_or(|path| !path.is_file()) {
            return Err("@t:err.loginFailed".into());
        }
    }

    let source = source_config.join("user.json");
    let active = config_dir.join("user.json");
    let staged = config_dir.join("user.json.efxlve-new");
    if let Err(e) = fs::copy(&source, &staged) {
        let _ = fs::remove_file(&staged);
        return Err(format!("@t:err.io\u{1f}{e}"));
    }
    let swapped = (|| -> std::io::Result<()> {
        // std::fs::rename does not replace an existing file on Windows.
        if active.is_file() {
            fs::remove_file(&active)?;
        }
        fs::rename(&staged, &active)
    })();
    if let Err(e) = swapped {
        let _ = fs::remove_file(&staged);
        if !active.is_file() {
            if let Some(id) = previous.as_deref() {
                let _ = switch_account(config_dir, id);
            }
        }
        return Err(format!("@t:err.io\u{1f}{e}"));
    }

    // A different account must not inherit the previous library snapshot or
    // profile cache; a re-login of the same account keeps them.
    if previous.as_deref() != Some(new_id.as_str()) {
        restore_account_sidecars(config_dir, &new_dir);
    }
    ensure_current_account_saved(config_dir);
    Ok(new_name)
}

/// Removes a saved account from the switcher list.
pub fn remove_saved_account(config_dir: &Path, target_account_id: &str) -> Result<(), String> {
    let target_dir = account_folder(config_dir, target_account_id)?;
    if target_dir.is_dir() {
        let _ = fs::remove_dir_all(&target_dir);
    }

    let mut list = read_accounts_meta(config_dir);
    list.retain(|a| a.account_id != target_account_id);
    write_accounts_meta(config_dir, &list);

    // If removing the currently active user, remove active user.json as well
    if let Some((active_id, _)) = read_active_user(config_dir) {
        if active_id == target_account_id {
            let active_user = config_dir.join("user.json");
            let _ = fs::remove_file(&active_user);
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_saved_account_roundtrip() {
        let dir = std::env::temp_dir().join(format!("efxlve-test-acc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // Write a fake user.json
        let fake_user = r#"{"account_id": "test_acc_1", "displayName": "TesterOne"}"#;
        fs::write(dir.join("user.json"), fake_user).unwrap();

        // 1. List accounts should auto-save current
        let list = list_saved_accounts(&dir);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].account_id, "test_acc_1");
        assert_eq!(list[0].display_name, "TesterOne");
        assert!(list[0].is_active);

        // 2. Add second account manually to accounts/test_acc_2/user.json
        let acc2_dir = dir.join("accounts").join("test_acc_2");
        fs::create_dir_all(&acc2_dir).unwrap();
        let fake_user_2 = r#"{"account_id": "test_acc_2", "displayName": "TesterTwo"}"#;
        fs::write(acc2_dir.join("user.json"), fake_user_2).unwrap();

        let mut meta = read_accounts_meta(&dir);
        meta.push(SavedAccount {
            account_id: "test_acc_2".into(),
            display_name: "TesterTwo".into(),
            last_used: 100,
            is_active: false,
            game_count: None,
        });
        write_accounts_meta(&dir, &meta);

        // 3. Switch to account 2
        let switched = switch_account(&dir, "test_acc_2").unwrap();
        assert_eq!(switched.account_id, "test_acc_2");
        assert_eq!(switched.display_name, "TesterTwo");

        let active = read_active_user(&dir).unwrap();
        assert_eq!(active.0, "test_acc_2");
        assert_eq!(active.1, "TesterTwo");
        // No archived library yet: shared snapshot is empty, not the other account's metadata.
        assert_eq!(
            fs::read_to_string(dir.join("efxlve_library_snapshot.json")).unwrap(),
            "[]"
        );

        // Account 2's library stays archived when a new login clears the shared snapshot.
        fs::write(
            dir.join("efxlve_library_snapshot.json"),
            "[{\"app_name\":\"a\"}]",
        )
        .unwrap();
        archive_active_sidecars(&dir);
        discard_shared_session_cache(&dir);
        assert_eq!(
            fs::read_to_string(dir.join("efxlve_library_snapshot.json")).unwrap(),
            "[]"
        );
        let archived = fs::read_to_string(
            dir.join("accounts")
                .join("test_acc_2")
                .join("efxlve_library_snapshot.json"),
        )
        .unwrap();
        assert!(archived.contains("app_name"));

        // The archived game count is backfilled so the dormant profile can show it.
        let list_with_count = list_saved_accounts(&dir);
        let acc2 = list_with_count
            .iter()
            .find(|a| a.account_id == "test_acc_2")
            .unwrap();
        assert_eq!(acc2.game_count, Some(1));

        // 4. Remove account 1
        remove_saved_account(&dir, "test_acc_1").unwrap();
        let list2 = list_saved_accounts(&dir);
        assert_eq!(list2.len(), 1);
        assert_eq!(list2[0].account_id, "test_acc_2");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn installing_a_new_account_keeps_the_old_one() {
        let dir = std::env::temp_dir().join(format!("efxlve-install-acc-{}", std::process::id()));
        let source = dir.join(".efxlve-auth");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&source).unwrap();

        fs::write(
            dir.join("user.json"),
            r#"{"account_id":"old_account","displayName":"Old"}"#,
        )
        .unwrap();
        fs::write(
            dir.join(LIBRARY_SNAPSHOT),
            r#"[{"app_name":"old_game"}]"#,
        )
        .unwrap();
        fs::write(
            source.join("user.json"),
            r#"{"account_id":"new_account","displayName":"New"}"#,
        )
        .unwrap();

        let name = install_active_user(&dir, &source).unwrap();
        assert_eq!(name, "New");
        assert_eq!(read_active_user(&dir).unwrap().0, "new_account");
        // The previous session is still switchable.
        assert!(dir.join("accounts/old_account/user.json").is_file());
        assert!(fs::read_to_string(dir.join("accounts/old_account").join(LIBRARY_SNAPSHOT))
            .unwrap()
            .contains("old_game"));
        // The new account starts empty, not with the old account's library.
        assert_eq!(fs::read_to_string(dir.join(LIBRARY_SNAPSHOT)).unwrap(), "[]");

        let list = list_saved_accounts(&dir);
        assert_eq!(list.len(), 2);
        assert!(list
            .iter()
            .any(|a| a.account_id == "new_account" && a.is_active));
        assert!(list
            .iter()
            .any(|a| a.account_id == "old_account" && !a.is_active));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_source_without_a_session_keeps_the_open_session() {
        let dir = std::env::temp_dir().join(format!("efxlve-install-fail-{}", std::process::id()));
        let source = dir.join(".efxlve-auth");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&source).unwrap();
        fs::write(
            dir.join("user.json"),
            r#"{"account_id":"old_account","displayName":"Old"}"#,
        )
        .unwrap();

        assert!(install_active_user(&dir, &source).is_err());
        assert_eq!(read_active_user(&dir).unwrap().0, "old_account");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn re_signing_in_keeps_the_accounts_library() {
        let dir = std::env::temp_dir().join(format!("efxlve-install-same-{}", std::process::id()));
        let source = dir.join(".efxlve-auth");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&source).unwrap();
        let user = r#"{"account_id":"same_account","displayName":"Same"}"#;
        fs::write(dir.join("user.json"), user).unwrap();
        fs::write(
            dir.join(LIBRARY_SNAPSHOT),
            r#"[{"app_name":"kept"}]"#,
        )
        .unwrap();
        fs::write(source.join("user.json"), user).unwrap();

        install_active_user(&dir, &source).unwrap();
        assert!(fs::read_to_string(dir.join(LIBRARY_SNAPSHOT))
            .unwrap()
            .contains("kept"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_rejects_path_escape() {
        let dir =
            std::env::temp_dir().join(format!("efxlve-test-acc-escape-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("accounts")).unwrap();
        let secret = dir.join("secret.txt");
        fs::write(&secret, "keep").unwrap();

        assert!(remove_saved_account(&dir, r"..\secret.txt").is_err());
        assert!(remove_saved_account(&dir, "../secret.txt").is_err());
        assert!(remove_saved_account(&dir, r"C:\Windows").is_err());
        assert!(switch_account(&dir, "..").is_err());
        let source = dir.join(".efxlve-auth");
        fs::create_dir_all(&source).unwrap();
        fs::write(
            source.join("user.json"),
            r#"{"account_id":"..","displayName":"Escape"}"#,
        )
        .unwrap();
        assert!(install_active_user(&dir, &source).is_err());
        assert_eq!(fs::read_to_string(&secret).unwrap(), "keep");

        let _ = fs::remove_dir_all(&dir);
    }
}
