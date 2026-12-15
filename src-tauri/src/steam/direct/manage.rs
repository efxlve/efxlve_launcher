//! Safe removal of a Steam install's registration and files.
//!
//! Only a folder inside the library's `steamapps/common` that matches the
//! ACF's `installdir` is ever deleted. The ACF is removed only after files are
//! gone (or when the caller asked to keep them).

use super::library;
use super::{steam_error, transfer};

pub(crate) fn uninstall(app_id: &str, delete_files: bool) -> Result<(), String> {
    let steam = transfer::ensure_closed()?;
    uninstall_at(&steam, app_id, delete_files)
}

/// Uninstall from an explicit Steam root; exposed for isolated tests.
pub(crate) fn uninstall_at(steam: &std::path::Path, app_id: &str, delete_files: bool) -> Result<(), String> {
    let acf = library::find_installed(steam, app_id)
        .ok_or_else(|| "@t:dl.notInstalled".to_string())?;
    let common = library::common_dir(&acf.library_root);
    let game_dir = acf.game_dir()?;
    if delete_files && game_dir.exists() {
        if let Some(other_app) =
            library::shared_install_dir(steam, app_id, &game_dir)
        {
            return Err(format!(
                "@t:steamDirect.sharedInstallDir\u{1f}{other_app}"
            ));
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
        crate::legendary::transfers::force_remove_dir_all(&game_dir)
            .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))?;
        if game_dir.exists() {
            return Err(format!("@t:dl.uninstallLeftFiles\u{1f}{}", game_dir.display()));
        }
    }
    std::fs::remove_file(&acf.path).map_err(steam_error)?;
    // Backups and half-written manifest temps must not outlive the install.
    let _ = std::fs::remove_file(acf.path.with_extension("acf.efxlve-backup"));
    let _ = std::fs::remove_file(acf.path.with_extension("acf.efxlve-new"));
    library::remove_record(app_id);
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
