//! itch.io's official `butler` binary.
//!
//! butler is downloaded on demand from broth.itch.zone, the same channel the
//! itch.io app uses, into `<app_data>/bin/butler`. The archive carries the
//! executable plus the 7z helper libraries it loads at runtime, so the whole
//! folder is kept together.
//!
//! The download is pinned to one release per launcher build. There is no
//! published checksum for the archive; the official HTTPS host and the signed
//! executable are the trust anchors. Bumping `BUTLER_VERSION` re-downloads.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::{AppHandle, Manager};

/// Pinned butler release. The itch.io API moves; this must be bumped when a
/// newer butler is required (or when `Version.Get` starts failing).
pub const BUTLER_VERSION: &str = "15.32.0";

const MARKER: &str = "version.txt";

/// Go's `os`/`arch` slug used by broth.itch.zone.
fn platform_slug() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Some("windows-amd64"),
        ("linux", "x86_64") => Some("linux-amd64"),
        ("linux", "aarch64") => Some("linux-arm64"),
        ("macos", "x86_64") => Some("darwin-amd64"),
        ("macos", "aarch64") => Some("darwin-arm64"),
        _ => None,
    }
}

/// `<app_data>/bin/butler`.
pub fn bin_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("bin")
        .join("butler")
}

/// Path of the executable inside `bin_dir`.
pub fn binary_path(app: &AppHandle) -> PathBuf {
    bin_dir(app).join(if cfg!(windows) { "butler.exe" } else { "butler" })
}

/// The pinned version recorded next to the binary, if any.
pub fn installed_version(app: &AppHandle) -> Option<String> {
    std::fs::read_to_string(bin_dir(app).join(MARKER))
        .ok()
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

/// Resolves the binary only when the on-disk copy matches the pinned version.
pub fn resolve_binary(app: &AppHandle) -> Option<PathBuf> {
    let path = binary_path(app);
    if !path.is_file() {
        return None;
    }
    (installed_version(app).as_deref() == Some(BUTLER_VERSION)).then_some(path)
}

/// Downloads and unpacks the pinned butler release when it is missing.
pub async fn ensure_binary(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(path) = resolve_binary(app) {
        return Ok(path);
    }

    let slug = platform_slug().ok_or_else(|| {
        format!(
            "butler is not published for {} {}",
            std::env::consts::OS,
            std::env::consts::ARCH
        )
    })?;
    let url = format!(
        "https://broth.itch.zone/butler/{slug}/{BUTLER_VERSION}/archive/default"
    );

    let dir = bin_dir(app);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("could not create {}: {e}", dir.display()))?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("butler download failed: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "butler download failed: HTTP {} from {url}",
            response.status()
        ));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("butler download failed: {e}"))?;

    // Unpack beside the target first. A half-written butler.exe must never
    // look like a valid install.
    let staging = dir.join("staging");
    let _ = tokio::fs::remove_dir_all(&staging).await;
    let staging_for_task = staging.clone();
    let payload = bytes.to_vec();
    tokio::task::spawn_blocking(move || extract(&payload, &staging_for_task))
        .await
        .map_err(|e| format!("butler unpack failed: {e}"))?
        .map_err(|e| format!("butler unpack failed: {e}"))?;

    let expected = if cfg!(windows) { "butler.exe" } else { "butler" };
    if !staging.join(expected).is_file() {
        return Err("butler archive did not contain the expected executable".to_string());
    }

    // Move the whole folder into place. On Windows a previous daemon must be
    // stopped before this point; the caller owns that ordering.
    for entry in std::fs::read_dir(&staging)
        .map_err(|e| format!("could not read {}: {e}", staging.display()))?
    {
        let entry = entry.map_err(|e| e.to_string())?;
        let from = entry.path();
        let to = dir.join(entry.file_name());
        if to.exists() {
            // A future archive may carry a folder; `remove_file` would fail on it.
            let removed = if to.is_dir() {
                tokio::fs::remove_dir_all(&to).await
            } else {
                tokio::fs::remove_file(&to).await
            };
            removed.map_err(|e| format!("could not replace {}: {e}", to.display()))?;
        }
        tokio::fs::rename(&from, &to)
            .await
            .map_err(|e| format!("could not move {}: {e}", from.display()))?;
    }
    let _ = tokio::fs::remove_dir_all(&staging).await;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = tokio::fs::set_permissions(
            binary_path(app),
            std::fs::Permissions::from_mode(0o755),
        )
        .await;
    }

    tokio::fs::write(dir.join(MARKER), BUTLER_VERSION)
        .await
        .map_err(|e| format!("could not record the butler version: {e}"))?;

    let path = binary_path(app);
    if !path.is_file() {
        return Err("butler unpacked without an executable".to_string());
    }
    Ok(path)
}

/// Extracts every entry, refusing any relative path that escapes the target.
fn extract(payload: &[u8], staging: &Path) -> Result<(), String> {
    std::fs::create_dir_all(staging).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(payload))
        .map_err(|e| format!("bad butler archive: {e}"))?;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|e| e.to_string())?;
        let Some(relative) = entry.enclosed_name() else {
            continue;
        };
        let out = staging.join(&relative);
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut file = std::fs::File::create(&out).map_err(|e| e.to_string())?;
        let mut buffer = Vec::new();
        entry
            .read_to_end(&mut buffer)
            .map_err(|e| e.to_string())?;
        std::io::Write::write_all(&mut file, &buffer).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_supported_desktop_has_a_broth_slug() {
        // The lookup depends on the build host, so only assert that the
        // mapping never returns an empty slug when it returns one.
        if let Some(slug) = platform_slug() {
            assert!(slug.contains('-'));
            assert!(slug.starts_with("windows-")
                || slug.starts_with("linux-")
                || slug.starts_with("darwin-"));
        }
    }

    #[test]
    fn the_pinned_version_is_a_plain_release_string() {
        assert!(BUTLER_VERSION.starts_with("15."));
        assert!(BUTLER_VERSION.chars().all(|c| c.is_ascii_digit() || c == '.'));
    }
}
