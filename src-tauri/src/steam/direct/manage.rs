//! Safe removal of a Steam install's registration and files.
//!
//! Only a folder inside the library's `steamapps/common` that matches the
//! ACF's `installdir` is ever deleted. The ACF is removed only after files are
//! gone (or when the caller asked to keep them).

use super::library;
use super::{steam_error, transfer};

pub(crate) fn uninstall(app_id: &str, delete_files: bool) -> Result<(), String> {
    let steam = transfer::ensure_closed()?;
    let acf = library::find_installed(&steam, app_id)
        .ok_or_else(|| "@t:dl.notInstalled".to_string())?;
    let common = library::common_dir(&acf.library_root);
    let game_dir = acf.game_dir()?;
    if delete_files && game_dir.exists() {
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
    library::remove_record(app_id);
    Ok(())
}
