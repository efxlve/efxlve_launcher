//! Safe removal of a Steam install's registration and files.
//!
//! Only a folder inside the library's `steamapps/common` that matches the
//! ACF's `installdir` is ever deleted. The ACF is removed only after files are
//! gone (or when the caller asked to keep them).

use std::path::Path;

use super::library;
use super::{steam_error, transfer, CancelToken};

fn clear_readonly(path: &Path) -> std::io::Result<()> {
    if let Ok(meta) = path.symlink_metadata() {
        let mut permissions = meta.permissions();
        if permissions.readonly() {
            permissions.set_readonly(false);
            std::fs::set_permissions(path, permissions)?;
        }
    }
    Ok(())
}

/// Cancellation-aware recursive delete. Unlike `force_remove_dir_all`, this
/// checks the job token between entries so removing a large game folder can be
/// stopped and no symlink target is followed.
pub(crate) fn remove_tree_cancellable(
    path: &Path,
    cancel: Option<&CancelToken>,
) -> Result<(), String> {
    if cancel.map(CancelToken::is_cancelled).unwrap_or(false) {
        return Err("@t:dl.cancelled".to_string());
    }
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(steam_error(error)),
    };
    if meta.file_type().is_symlink() {
        return std::fs::remove_file(path).map_err(steam_error);
    }
    if meta.is_dir() {
        let entries = std::fs::read_dir(path).map_err(steam_error)?;
        for entry in entries {
            if cancel.map(CancelToken::is_cancelled).unwrap_or(false) {
                return Err("@t:dl.cancelled".to_string());
            }
            let entry = entry.map_err(steam_error)?;
            remove_tree_cancellable(&entry.path(), cancel)?;
        }
        clear_readonly(path).map_err(steam_error)?;
        std::fs::remove_dir(path).map_err(steam_error)
    } else {
        clear_readonly(path).map_err(steam_error)?;
        std::fs::remove_file(path).map_err(steam_error)
    }
}

fn remove_staging_dir(game_dir: &Path) -> Result<(), String> {
    let staging = game_dir.join(".DepotDownloader");
    match std::fs::symlink_metadata(&staging) {
        Ok(meta) if meta.file_type().is_symlink() => {
            std::fs::remove_file(&staging).map_err(steam_error)
        }
        Ok(meta) if meta.is_dir() => remove_tree_cancellable(&staging, None),
        Ok(_) => std::fs::remove_file(&staging).map_err(steam_error),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(steam_error(error)),
    }
}

#[cfg(test)]
pub(crate) fn uninstall(app_id: &str, delete_files: bool) -> Result<(), String> {
    uninstall_with_cancel(app_id, delete_files, None)
}

pub(crate) fn uninstall_with_cancel(
    app_id: &str,
    delete_files: bool,
    cancel: Option<&CancelToken>,
) -> Result<(), String> {
    let steam = transfer::ensure_closed()?;
    uninstall_at_with_cancel(&steam, app_id, delete_files, cancel)
}

/// Uninstall from an explicit Steam root; exposed for isolated tests.
#[cfg(test)]
pub(crate) fn uninstall_at(steam: &Path, app_id: &str, delete_files: bool) -> Result<(), String> {
    uninstall_at_with_cancel(steam, app_id, delete_files, None)
}

fn uninstall_at_with_cancel(
    steam: &Path,
    app_id: &str,
    delete_files: bool,
    cancel: Option<&CancelToken>,
) -> Result<(), String> {
    let acf =
        library::find_installed(steam, app_id).ok_or_else(|| "@t:dl.notInstalled".to_string())?;
    let common = library::common_dir(&acf.library_root);
    let game_dir = acf.game_dir()?;
    if delete_files && game_dir.exists() {
        if let Some(other_app) = library::shared_install_dir(steam, app_id, &game_dir) {
            return Err(format!("@t:steamDirect.sharedInstallDir\u{1f}{other_app}"));
        }
        let exes = crate::legendary::transfers::discover_game_executables(&game_dir, None);
        if !exes.is_empty()
            && crate::legendary::transfers::is_game_process_running(Some(&game_dir), &exes)
        {
            return Err("@t:steamDirect.gameRunning".to_string());
        }
        if !library::safe_to_delete(&common, &game_dir) {
            return Err("@t:steamDirect.unsafeDelete".to_string());
        }
        remove_tree_cancellable(&game_dir, cancel)?;
        if game_dir.exists() {
            return Err(format!(
                "@t:dl.uninstallLeftFiles\u{1f}{}",
                game_dir.display()
            ));
        }
    }
    std::fs::remove_file(&acf.path).map_err(steam_error)?;
    // Backups and half-written manifest temps must not outlive the install.
    let _ = std::fs::remove_file(acf.path.with_extension("acf.efxlve-backup"));
    let _ = std::fs::remove_file(acf.path.with_extension("acf.efxlve-new"));
    library::remove_record(app_id)?;
    Ok(())
}

/// Removes staging data left by a cancelled or discarded paused download. For
/// an installed app only `.DepotDownloader` is removed; for a fresh partial
/// install without an ACF the safe game folder itself is removed.
pub(crate) fn cleanup_partial(
    app_id: &str,
    library_path: Option<&str>,
    install_dir: Option<&str>,
) -> Result<(), String> {
    let steam = transfer::ensure_closed()?;
    cleanup_partial_at(&steam, app_id, library_path, install_dir)
}

pub(crate) fn cleanup_partial_at(
    steam: &Path,
    app_id: &str,
    library_path: Option<&str>,
    install_dir: Option<&str>,
) -> Result<(), String> {
    if let Some(acf) = library::find_installed(steam, app_id) {
        let game_dir = acf.game_dir()?;
        if !game_dir.exists() {
            return Ok(());
        }
        return remove_staging_dir(&game_dir);
    }
    let (Some(library_path), Some(install_dir)) = (library_path, install_dir) else {
        return Ok(());
    };
    if library_path.trim().is_empty() || install_dir.trim().is_empty() {
        return Ok(());
    }
    let root = library::resolve_library(steam, Some(library_path))?;
    let common = library::common_dir(&root);
    let game_dir = library::safe_install_path(&common, install_dir)?;
    if !game_dir.exists() {
        return Ok(());
    }
    if let Some(other_app) = library::shared_install_dir(steam, app_id, &game_dir) {
        return Err(format!("@t:steamDirect.sharedInstallDir\u{1f}{other_app}"));
    }
    let exes = crate::legendary::transfers::discover_game_executables(&game_dir, None);
    if !exes.is_empty()
        && crate::legendary::transfers::is_game_process_running(Some(&game_dir), &exes)
    {
        return Err("@t:steamDirect.gameRunning".to_string());
    }
    if !library::safe_to_delete(&common, &game_dir) {
        return Err("@t:steamDirect.unsafeDelete".to_string());
    }
    remove_tree_cancellable(&game_dir, None)?;
    if game_dir.exists() {
        return Err(format!(
            "@t:dl.uninstallLeftFiles\u{1f}{}",
            game_dir.display()
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::steam::direct::test_lock;

    fn write_vdf(steam: &std::path::Path) {
        let escaped = steam
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        let text = format!(
            "\"libraryfolders\"\n{{\n\t\"0\"\n\t{{\n\t\t\"path\"\t\t\"{escaped}\"\n\t\t\"label\"\t\t\"\"\n\t\t\"apps\"\n\t\t{{\n\t\t}}\n\t}}\n}}\n"
        );
        std::fs::create_dir_all(steam.join("steamapps")).unwrap();
        std::fs::write(steam.join("steamapps").join("libraryfolders.vdf"), text).unwrap();
    }

    fn write_acf(steam: &std::path::Path, app_id: &str, install_dir: &str) -> std::path::PathBuf {
        let path = steam
            .join("steamapps")
            .join(format!("appmanifest_{app_id}.acf"));
        let text = format!(
            "\"AppState\"\n{{\n\t\"appid\"\t\t\"{app_id}\"\n\t\"name\"\t\t\"Test Game\"\n\t\"installdir\"\t\t\"{install_dir}\"\n\t\"buildid\"\t\t\"1\"\n\t\"StateFlags\"\t\t\"4\"\n}}\n"
        );
        std::fs::write(&path, text).unwrap();
        path
    }

    #[test]
    fn uninstall_refuses_when_another_manifest_shares_the_folder() {
        let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-uninstall-shared-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let steam = root.join("Steam");
        let game = steam.join("steamapps").join("common").join("Test Game");
        std::fs::create_dir_all(&game).unwrap();
        std::fs::write(game.join("game.exe"), b"binary").unwrap();
        write_vdf(&steam);
        let acf = write_acf(&steam, "480", "Test Game");
        write_acf(&steam, "481", "Test Game");
        let record = root.join("installs.json");
        let previous = std::env::var_os("EFXLVE_STEAM_DIRECT_RECORD");
        std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", &record);
        let error = uninstall_at(&steam, "480", true).unwrap_err();
        assert!(error.starts_with("@t:steamDirect.sharedInstallDir"));
        assert!(game.exists());
        assert!(acf.exists());
        match previous {
            Some(value) => std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", value),
            None => std::env::remove_var("EFXLVE_STEAM_DIRECT_RECORD"),
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn uninstall_removes_the_game_folder_acf_backup_and_temp() {
        let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-uninstall-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let steam = root.join("Steam");
        let game = steam.join("steamapps").join("common").join("Test Game");
        std::fs::create_dir_all(&game).unwrap();
        std::fs::write(game.join("game.exe"), b"binary").unwrap();
        write_vdf(&steam);
        let acf = write_acf(&steam, "480", "Test Game");
        std::fs::write(acf.with_extension("acf.efxlve-backup"), b"backup").unwrap();
        std::fs::write(acf.with_extension("acf.efxlve-new"), b"temp").unwrap();

        let record = root.join("installs.json");
        let previous = std::env::var_os("EFXLVE_STEAM_DIRECT_RECORD");
        std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", &record);

        uninstall_at(&steam, "480", true).unwrap();
        assert!(!game.exists());
        assert!(!acf.exists());
        assert!(!acf.with_extension("acf.efxlve-backup").exists());
        assert!(!acf.with_extension("acf.efxlve-new").exists());

        match previous {
            Some(value) => std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", value),
            None => std::env::remove_var("EFXLVE_STEAM_DIRECT_RECORD"),
        }
        let _ = std::fs::remove_dir_all(root);
    }
}
