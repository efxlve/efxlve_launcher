//! Move a Steam install between two registered libraries.
//!
//! The file tree moves inside `steamapps/common` and the ACF moves to the
//! destination library's `steamapps` folder. Steam reconciles the library
//! `apps` maps on its next start, so the VDF is not rewritten here. Both
//! libraries must belong to the local Steam installation and Steam must be
//! closed while the move runs.

use std::path::Path;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::super::runtime::{path_key, steam_client_running_now};
use super::{library, transfer};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectMove {
    pub app_id: String,
    pub name: String,
    pub from_library: String,
    pub to_library: String,
    pub install_dir: String,
    /// A locked file can stop source cleanup after the destination copy is
    /// already complete. The move still succeeded; this path is left for the
    /// user to remove before moving the game back.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leftover_source: Option<String>,
}

fn io_error(error: std::io::Error) -> String {
    format!("@t:steamDirect.failed\u{1f}{error}")
}

fn copy_tree_checked(
    source: &Path,
    destination: &Path,
    check: &dyn Fn() -> Result<(), String>,
) -> Result<(), String> {
    check()?;
    std::fs::create_dir_all(destination).map_err(io_error)?;
    let entries = std::fs::read_dir(source).map_err(io_error)?;
    for entry in entries {
        check()?;
        let entry = entry.map_err(io_error)?;
        let file_type = entry.file_type().map_err(io_error)?;
        let from = entry.path();
        let to = destination.join(entry.file_name());
        if file_type.is_dir() {
            copy_tree_checked(&from, &to, check)?;
        } else if file_type.is_symlink() {
            #[cfg(unix)]
            {
                let target = std::fs::read_link(&from).map_err(io_error)?;
                std::os::unix::fs::symlink(target, &to).map_err(io_error)?;
            }
            #[cfg(not(unix))]
            {
                if from.is_file() {
                    std::fs::copy(&from, &to).map_err(io_error)?;
                } else {
                    return Err(format!(
                        "@t:steamDirect.failed\u{1f}symlink directory cannot be copied: {}",
                        from.display()
                    ));
                }
            }
        } else {
            std::fs::copy(&from, &to).map_err(io_error)?;
        }
    }
    Ok(())
}

fn copy_tree(source: &Path, destination: &Path) -> Result<(), String> {
    copy_tree_checked(source, destination, &|| Ok(()))
}

fn tree_size(path: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            total = total.saturating_add(tree_size(&entry.path()));
        } else if !file_type.is_symlink() {
            if let Ok(meta) = entry.metadata() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("acf.efxlve-new");
    std::fs::write(&tmp, bytes).map_err(io_error)?;
    if std::fs::rename(&tmp, path).is_err() {
        if let Err(error) = std::fs::copy(&tmp, path) {
            let _ = std::fs::remove_file(&tmp);
            let _ = std::fs::remove_file(path);
            return Err(io_error(error));
        }
        let _ = std::fs::remove_file(&tmp);
    }
    Ok(())
}

fn move_tree_back(from: &Path, to: &Path) {
    if from.exists() && !to.exists() {
        if std::fs::rename(from, to).is_err() {
            if copy_tree(from, to).is_ok() {
                let _ = crate::legendary::transfers::force_remove_dir_all(from);
            }
        }
    }
}

fn cleanup_source_after_copy(source_dir: &Path) -> Result<(), String> {
    match crate::legendary::transfers::force_remove_dir_all(source_dir) {
        Ok(()) if !source_dir.exists() => Ok(()),
        Ok(()) => Err("source folder remained after move".to_string()),
        Err(error) => Err(error.to_string()),
    }
}

/// Moves one installed app to another registered Steam library. `steam` is the
/// Steam install root; exposed separately so tests run on an isolated tree.
#[cfg(test)]
pub(crate) fn move_game_at(
    steam: &Path,
    app_id: &str,
    destination_library: &str,
) -> Result<SteamDirectMove, String> {
    move_game_with(steam, app_id, destination_library, false, &cleanup_source_after_copy)
}

#[cfg(test)]
fn move_game_with(
    steam: &Path,
    app_id: &str,
    destination_library: &str,
    force_copy: bool,
    cleanup_source: &dyn Fn(&Path) -> Result<(), String>,
) -> Result<SteamDirectMove, String> {
    move_game_inner(
        steam,
        app_id,
        destination_library,
        force_copy,
        cleanup_source,
        &|| Ok(()),
    )
}

fn move_game_inner(
    steam: &Path,
    app_id: &str,
    destination_library: &str,
    force_copy: bool,
    cleanup_source: &dyn Fn(&Path) -> Result<(), String>,
    check_copy: &dyn Fn() -> Result<(), String>,
) -> Result<SteamDirectMove, String> {
    let acf = library::find_installed(steam, app_id)
        .ok_or_else(|| "@t:dl.notInstalled".to_string())?;
    let destination_root = library::resolve_library(steam, Some(destination_library))?;
    if path_key(&destination_root) == path_key(&acf.library_root) {
        return Err("@t:steamDirect.sameLibrary".to_string());
    }
    let source_common = library::common_dir(&acf.library_root);
    let source_dir = acf.game_dir()?;
    if !source_dir.is_dir() {
        return Err("@t:dl.notInstalled".to_string());
    }
    if !library::safe_to_delete(&source_common, &source_dir) {
        return Err("@t:steamDirect.unsafeMove".to_string());
    }
    let destination_common = library::common_dir(&destination_root);
    let destination_steamapps = destination_root.join("steamapps");
    if !destination_steamapps.is_dir() {
        return Err("@t:steamDirect.badLibrary".to_string());
    }
    std::fs::create_dir_all(&destination_common).map_err(io_error)?;
    let destination_dir = library::safe_install_path(&destination_common, &acf.install_dir)?;
    if destination_dir.exists() {
        return Err("@t:steamDirect.moveTargetExists".to_string());
    }
    let acf_bytes = std::fs::read(&acf.path).map_err(io_error)?;

    let moved_by_rename = !force_copy && std::fs::rename(&source_dir, &destination_dir).is_ok();
    // Roll back a move that failed before the source manifest was removed.
    // A cross-drive copy still has its complete source, so only the partial
    // destination copy is discarded; a same-volume rename moves files back.
    let rollback_before_source_removed = |destination_acf: &Path| {
        let _ = std::fs::remove_file(destination_acf);
        if moved_by_rename {
            move_tree_back(&destination_dir, &source_dir);
        } else {
            let _ = crate::legendary::transfers::force_remove_dir_all(&destination_dir);
        }
    };

    if !moved_by_rename {
        let needed = tree_size(&source_dir);
        if let Some(free) = library::available_space_checked(&destination_root) {
            if needed > free {
                return Err("@t:dl.diskFull".to_string());
            }
        }
        if let Err(error) = copy_tree_checked(&source_dir, &destination_dir, check_copy) {
            // A full disk or an abort mid-copy must not leave a partial
            // destination folder that makes the next move fail "target exists".
            let _ = crate::legendary::transfers::force_remove_dir_all(&destination_dir);
            return Err(error);
        }
    }

    let destination_acf = destination_steamapps.join(format!("appmanifest_{app_id}.acf"));
    if let Err(error) = write_atomic(&destination_acf, &acf_bytes) {
        rollback_before_source_removed(&destination_acf);
        return Err(error);
    }
    let verified = library::read_acf_file(&destination_acf, &destination_steamapps)
        .map(|info| info.app_id == app_id && info.install_dir == acf.install_dir)
        .unwrap_or(false);
    if !verified {
        rollback_before_source_removed(&destination_acf);
        return Err("@t:steamDirect.moveVerify".to_string());
    }

    // The destination ACF was read back successfully; the source manifest can
    // now be removed without leaving a stale backup in the old library.
    if let Err(error) = std::fs::remove_file(&acf.path) {
        rollback_before_source_removed(&destination_acf);
        return Err(io_error(error));
    }

    // At this point the destination copy and ACF are the only complete install;
    // a locked file during source cleanup must never roll that back.
    let leftover_source = if moved_by_rename {
        None
    } else {
        match cleanup_source(&source_dir) {
            Ok(()) if !source_dir.exists() => None,
            _ => Some(source_dir.to_string_lossy().to_string()),
        }
    };

    if let Some(mut record) = library::find_record(app_id) {
        record.library_path = destination_root.to_string_lossy().to_string();
        record.install_dir = destination_dir.to_string_lossy().to_string();
        library::save_record(&record);
    }

    Ok(SteamDirectMove {
        app_id: app_id.to_string(),
        name: acf.name,
        from_library: acf.library_root.to_string_lossy().to_string(),
        to_library: destination_root.to_string_lossy().to_string(),
        install_dir: destination_dir.to_string_lossy().to_string(),
        leftover_source,
    })
}

/// Moves one installed app; the caller already verified Steam is closed and no
/// direct job is running.
pub(crate) fn move_game(
    app_id: &str,
    destination_library: &str,
) -> Result<SteamDirectMove, String> {
    let steam = transfer::ensure_closed()?;
    // A cross-drive copy can take minutes; stop before Steam writes the same
    // library if the client is opened during the copy.
    let last_check = std::cell::Cell::new(Instant::now());
    let check_copy = || {
        if last_check.get().elapsed() >= Duration::from_secs(2) {
            last_check.set(Instant::now());
            if steam_client_running_now(&steam) {
                return Err("@t:steamDirect.closeSteam".to_string());
            }
        }
        Ok(())
    };
    move_game_inner(
        &steam,
        app_id,
        destination_library,
        false,
        &cleanup_source_after_copy,
        &check_copy,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::steam::vdf::parse_vdf;

    fn write_vdf(steam: &Path, root: &Path) -> String {
        let escaped = root.to_string_lossy().replace('\\', "\\\\");
        let text = format!(
            "\"libraryfolders\"\n{{\n\t\"0\"\n\t{{\n\t\t\"path\"\t\t\"{escaped}\"\n\t\t\"label\"\t\t\"\"\n\t\t\"apps\"\n\t\t{{\n\t\t}}\n\t}}\n}}\n"
        );
        std::fs::create_dir_all(steam.join("steamapps")).unwrap();
        std::fs::create_dir_all(steam.join("config")).unwrap();
        std::fs::write(steam.join("steamapps").join("libraryfolders.vdf"), &text).unwrap();
        std::fs::write(steam.join("config").join("libraryfolders.vdf"), &text).unwrap();
        text
    }

    fn move_fixture(tag: &str) -> (std::path::PathBuf, std::path::PathBuf, std::path::PathBuf, std::path::PathBuf, std::path::PathBuf) {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-move-{tag}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let steam = root.join("Steam");
        let second = root.join("SecondLibrary");
        let main_apps = steam.join("steamapps");
        let game_dir = main_apps.join("common").join("TestGame");
        std::fs::create_dir_all(&game_dir).unwrap();
        std::fs::write(game_dir.join("game.exe"), b"binary").unwrap();
        std::fs::write(
            main_apps.join("appmanifest_480.acf"),
            "\"AppState\"\n{\n\t\"appid\"\t\t\"480\"\n\t\"name\"\t\t\"Test Game\"\n\t\"installdir\"\t\t\"TestGame\"\n\t\"buildid\"\t\t\"1\"\n\t\"StateFlags\"\t\t\"4\"\n\t\"InstalledDepots\"\n\t{\n\t\t\"481\"\n\t\t{\n\t\t\t\"manifest\"\t\t\"2\"\n\t\t\t\"size\"\t\t\"6\"\n\t\t}\n\t}\n}\n",
        )
        .unwrap();
        write_vdf(&steam, &steam);
        library::register_library(&steam, &second.to_string_lossy()).unwrap();
        (root, steam, second, main_apps, game_dir)
    }

    #[test]
    fn copy_move_keeps_verified_destination_when_source_cleanup_fails() {
        let (_root, steam, second, main_apps, game_dir) = move_fixture("copy-leftover");
        let destination = second.join("steamapps").join("common").join("TestGame");
        let moved = move_game_with(&steam, "480", &second.to_string_lossy(), true, &|_| {
            Err("file is locked".to_string())
        })
        .unwrap();
        assert_eq!(moved.leftover_source.as_deref(), Some(game_dir.to_string_lossy().as_ref()));
        assert!(destination.join("game.exe").is_file());
        assert!(second.join("steamapps").join("appmanifest_480.acf").is_file());
        assert!(!main_apps.join("appmanifest_480.acf").exists());
        // The locked source leftover exists, but the destination is intact and
        // is the install Steam finds.
        assert!(game_dir.join("game.exe").is_file());
        let installed = library::find_installed(&steam, "480").unwrap();
        assert_eq!(path_key(&installed.library_root), path_key(&second));
        let _ = std::fs::remove_dir_all(_root);
    }

    #[test]
    fn copy_move_removes_source_after_verified_destination() {
        let (_root, steam, second, main_apps, game_dir) = move_fixture("copy-clean");
        let moved = move_game_with(
            &steam,
            "480",
            &second.to_string_lossy(),
            true,
            &cleanup_source_after_copy,
        )
        .unwrap();
        assert!(moved.leftover_source.is_none());
        assert!(!game_dir.exists());
        assert!(second
            .join("steamapps")
            .join("common")
            .join("TestGame")
            .join("game.exe")
            .is_file());
        assert!(second.join("steamapps").join("appmanifest_480.acf").is_file());
        assert!(!main_apps.join("appmanifest_480.acf").exists());
        let _ = std::fs::remove_dir_all(_root);
    }

    #[test]
    fn copy_move_abort_removes_partial_destination_and_keeps_source() {
        let (_root, steam, second, main_apps, game_dir) = move_fixture("copy-abort");
        let destination = second.join("steamapps").join("common").join("TestGame");
        let checks = std::cell::Cell::new(0usize);
        let error = move_game_inner(
            &steam,
            "480",
            &second.to_string_lossy(),
            true,
            &cleanup_source_after_copy,
            &|| {
                checks.set(checks.get() + 1);
                if checks.get() >= 2 {
                    Err("@t:steamDirect.closeSteam".to_string())
                } else {
                    Ok(())
                }
            },
        )
        .unwrap_err();
        assert_eq!(error, "@t:steamDirect.closeSteam");
        assert!(!destination.exists());
        assert!(game_dir.join("game.exe").is_file());
        assert!(main_apps.join("appmanifest_480.acf").is_file());
        assert!(!second.join("steamapps").join("appmanifest_480.acf").exists());
        let _ = std::fs::remove_dir_all(_root);
    }

    #[test]
    fn move_between_libraries_moves_files_and_acf() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-move-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let steam = root.join("Steam");
        let second = root.join("SecondLibrary");
        let main_apps = steam.join("steamapps");
        let game_dir = main_apps.join("common").join("TestGame");
        std::fs::create_dir_all(&game_dir).unwrap();
        std::fs::write(game_dir.join("game.exe"), b"binary").unwrap();
        std::fs::write(
            main_apps.join("appmanifest_480.acf"),
            "\"AppState\"\n{\n\t\"appid\"\t\t\"480\"\n\t\"name\"\t\t\"Test Game\"\n\t\"installdir\"\t\t\"TestGame\"\n\t\"buildid\"\t\t\"1\"\n\t\"StateFlags\"\t\t\"4\"\n\t\"InstalledDepots\"\n\t{\n\t\t\"481\"\n\t\t{\n\t\t\t\"manifest\"\t\t\"2\"\n\t\t\t\"size\"\t\t\"6\"\n\t\t}\n\t}\n}\n",
        )
        .unwrap();
        write_vdf(&steam, &steam);
        library::register_library(&steam, &second.to_string_lossy()).unwrap();
        let moved = move_game_at(&steam, "480", &second.to_string_lossy()).unwrap();
        assert!(!game_dir.exists());
        assert!(second.join("steamapps").join("common").join("TestGame").join("game.exe").is_file());
        assert!(second.join("steamapps").join("appmanifest_480.acf").is_file());
        assert!(!main_apps.join("appmanifest_480.acf").exists());
        assert_eq!(moved.app_id, "480");
        let parsed = parse_vdf(
            &std::fs::read_to_string(steam.join("steamapps").join("libraryfolders.vdf")).unwrap(),
        );
        assert_eq!(parsed.get("libraryfolders").unwrap().entries().len(), 2);
        // Move it back to prove the reverse path is symmetric.
        let back = move_game_at(&steam, "480", &steam.to_string_lossy()).unwrap();
        assert!(game_dir.join("game.exe").is_file());
        assert_eq!(back.install_dir, game_dir.to_string_lossy());
        let _ = std::fs::remove_dir_all(root);
    }
}
