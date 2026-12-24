//! GOG binary and file system paths.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use super::GogError;

#[allow(dead_code)]
pub const GOGDL_RELEASES_URL: &str =
    "https://github.com/Heroic-Games-Launcher/heroic-gogdl/releases/latest";
/// Pinned gogdl release. Bumping the tag re-downloads the binary because the
/// file on disk no longer matches the pinned digest.
pub const GOGDL_VERSION: &str = "v1.4.1";

/// One release asset: file name on GitHub and its published SHA-256.
#[derive(Debug, Clone, Copy)]
pub struct GogdlAsset {
    pub name: &'static str,
    pub sha256: &'static str,
}

/// Release asset for one platform, or `None` when gogdl publishes none.
pub fn asset_for(os: &str, arch: &str) -> Option<GogdlAsset> {
    let asset = match (os, arch) {
        ("windows", "x86_64") => GogdlAsset {
            name: "gogdl_windows_x86_64.exe",
            sha256: "ae91ff7fd5dab8d1231b374cfe6f4c8802cee26a20016f2f34b527df033f1861",
        },
        ("windows", "aarch64") => GogdlAsset {
            name: "gogdl_windows_arm64.exe",
            sha256: "b11daf5afc18cd4571a2b984c508f5ce98b1e3ad3b6053ccf794c2cce9b22a5b",
        },
        ("linux", "x86_64") => GogdlAsset {
            name: "gogdl_linux_x86_64",
            sha256: "685d550ee0ccc509e368da375822a44226206ffe39c5ed1bb8967014aab3dd2c",
        },
        ("linux", "aarch64") => GogdlAsset {
            name: "gogdl_linux_arm64",
            sha256: "3c7cb0ebda58b1cd13797f422cfe5dcc058df72f5a0d5160ed6c9f9862758428",
        },
        ("macos", "x86_64") => GogdlAsset {
            name: "gogdl_macos_x86_64",
            sha256: "9119a5c938b0734f80cb51d6640bb8c158bcef67059a0445c82f8ade42ce48a2",
        },
        ("macos", "aarch64") => GogdlAsset {
            name: "gogdl_macos_arm64",
            sha256: "5ddf2ae5382c8366ff97a48f7472bc3f60fe9cfb05cc9884282ca0e9bcfdd32f",
        },
        _ => return None,
    };
    Some(asset)
}

/// The asset that matches the running build.
pub fn current_asset() -> Option<GogdlAsset> {
    asset_for(std::env::consts::OS, std::env::consts::ARCH)
}

/// File name of the downloaded binary.
pub fn binary_name() -> &'static str {
    if cfg!(windows) {
        "gogdl.exe"
    } else {
        "gogdl"
    }
}

/// `https://github.com/Heroic-Games-Launcher/heroic-gogdl/releases/download/<tag>/<asset>`
pub fn download_url_for_tag(tag: &str, asset: &str) -> String {
    format!("https://github.com/Heroic-Games-Launcher/heroic-gogdl/releases/download/{tag}/{asset}")
}

/// `<app_data>/bin` directory for external helper binaries.
pub fn bin_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("bin")
}

/// `<app_data>/bin/gogdl.exe` (or `gogdl` elsewhere).
pub fn downloaded_binary(app: &AppHandle) -> PathBuf {
    bin_dir(app).join(binary_name())
}

/// Resolves the executable path for the downloaded gogdl.
pub fn resolve_binary(app: &AppHandle) -> Result<PathBuf, GogError> {
    let dl = downloaded_binary(app);
    if dl.is_file() {
        return Ok(dl);
    }
    Err(GogError::BinaryMissing)
}

/// SHA-256 of a file on disk, streamed so a 12 MB binary is not kept in memory
/// while it is hashed.
fn file_sha256(path: &Path) -> Option<String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buf).ok()?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
    }
    Some(format!("{:x}", hasher.finalize()))
}

/// True when the file on disk is byte-identical to the pinned release asset.
async fn binary_matches(path: &Path, sha256: &str) -> bool {
    let path = path.to_path_buf();
    let expected = sha256.to_string();
    tokio::task::spawn_blocking(move || file_sha256(&path).as_deref() == Some(expected.as_str()))
        .await
        .unwrap_or(false)
}

/// Ensures the pinned gogdl release is on disk, replacing an older or damaged
/// copy, and verifies its published SHA-256.
pub async fn ensure_binary(app: &AppHandle) -> Result<PathBuf, GogError> {
    let asset = current_asset()
        .ok_or_else(|| GogError::DownloadFailed("@t:dl.platformUnsupported".into()))?;
    let target = downloaded_binary(app);
    if target.is_file() && binary_matches(&target, asset.sha256).await {
        return Ok(target);
    }

    let dir = bin_dir(app);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| GogError::Io(e.to_string()))?;
    // A startup prepare and a first transfer can both reach this point. Give
    // each attempt its own part file and let the loser accept the winner's
    // binary instead of failing on the rename.
    static PART_SEQ: AtomicU64 = AtomicU64::new(0);
    let sequence = PART_SEQ.fetch_add(1, Ordering::Relaxed);
    let part = dir.join(format!(
        "{}.{}.{}.part",
        binary_name(),
        std::process::id(),
        sequence
    ));

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| GogError::Http(e.to_string()))?;

    let resp = client
        .get(download_url_for_tag(GOGDL_VERSION, asset.name))
        .send()
        .await
        .map_err(|e| GogError::Http(e.to_string()))?;

    if !resp.status().is_success() {
        return Err(GogError::Http(format!(
            "Failed to download gogdl binary: HTTP {}",
            resp.status()
        )));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| GogError::Http(e.to_string()))?;
    let digest = format!("{:x}", Sha256::digest(&bytes));
    if digest != asset.sha256 {
        return Err(GogError::DownloadFailed(format!(
            "gogdl {GOGDL_VERSION} failed its checksum check"
        )));
    }
    tokio::fs::write(&part, &bytes)
        .await
        .map_err(|e| GogError::Io(e.to_string()))?;
    // Make the temporary executable before it becomes visible at the final
    // path so a concurrent launch cannot hit a non-executable binary.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = tokio::fs::set_permissions(&part, std::fs::Permissions::from_mode(0o755)).await;
    }

    if let Err(error) = tokio::fs::rename(&part, &target).await {
        let _ = tokio::fs::remove_file(&part).await;
        if target.is_file() && binary_matches(&target, asset.sha256).await {
            // Another concurrent prepare finished first; its file is the same
            // pinned release.
            return Ok(target);
        }
        return Err(GogError::Io(error.to_string()));
    }
    Ok(target)
}

/// `<app_data>/gog` configuration and storage directory.
pub fn gog_config_dir(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("gog");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// `<app_data>/gogdl` is passed as `GOGDL_CONFIG_PATH`; gogdl appends its own
/// `heroic_gogdl` folder to it.
pub fn gogdl_config_root(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("gogdl");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// gogdl's actual state directory under the root above.
pub fn gogdl_state_dir(app: &AppHandle) -> PathBuf {
    gogdl_config_root(app).join("heroic_gogdl")
}

/// gogdl stores one build manifest per game; updates diff against it.
pub fn gogdl_manifest_path(app: &AppHandle, game_id: &str) -> PathBuf {
    gogdl_state_dir(app).join("manifests").join(game_id)
}

#[cfg(windows)]
fn legacy_gogdl_config_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(PathBuf::from)
}

#[cfg(target_os = "macos")]
fn legacy_gogdl_config_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|home| {
        PathBuf::from(home)
            .join("Library")
            .join("Application Support")
    })
}

#[cfg(all(unix, not(target_os = "macos")))]
fn legacy_gogdl_config_dir() -> Option<PathBuf> {
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))
}

/// A manifest written before the launcher pinned `GOGDL_CONFIG_PATH`.
pub fn legacy_gogdl_manifest_path(game_id: &str) -> Option<PathBuf> {
    legacy_gogdl_config_dir().map(|dir| {
        dir.join("heroic_gogdl")
            .join("manifests")
            .join(game_id)
    })
}

/// Copies an old manifest into the launcher-owned config so the first update
/// is a diff instead of a full download.
pub fn migrate_legacy_manifest(app: &AppHandle, game_id: &str) {
    let target = gogdl_manifest_path(app, game_id);
    if target.is_file() {
        return;
    }
    let Some(legacy) = legacy_gogdl_manifest_path(game_id) else {
        return;
    };
    if !legacy.is_file() {
        return;
    }
    if let Some(parent) = target.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::copy(legacy, target);
}

/// Legacy plaintext token file. Only read for migration; new tokens live in
/// `auth.vault`.
pub fn auth_json_path(app: &AppHandle) -> PathBuf {
    gog_config_dir(app).join("auth.json")
}

/// DPAPI-sealed OAuth2 tokens (plain bytes with mode 0600 on Unix).
pub fn auth_vault_path(app: &AppHandle) -> PathBuf {
    gog_config_dir(app).join("auth.vault")
}

/// A plaintext auth file handed to gogdl for one child process. On drop it
/// copies a refreshed token back into the sealed vault, then removes itself.
pub struct RuntimeAuthFile {
    path: PathBuf,
    vault: PathBuf,
}

impl RuntimeAuthFile {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for RuntimeAuthFile {
    fn drop(&mut self) {
        // gogdl may refresh and rewrite this file; keep the rotated token
        // instead of silently logging the account out after the next launch.
        if let Some(tokens) = super::cache::load_plain_tokens(&self.path) {
            let _ = super::cache::save_vault_tokens(&self.vault, &tokens);
        }
        let _ = std::fs::remove_file(&self.path);
    }
}

/// Counter that keeps two same-process gogdl runs from sharing one file.
static RUNTIME_AUTH_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Decrypts the vault into a private runtime file for gogdl.
pub fn runtime_auth_file(app: &AppHandle) -> Result<RuntimeAuthFile, String> {
    let tokens = super::cache::load_auth_tokens(app)
        .ok_or_else(|| "@t:err.notAuthenticated".to_string())?;
    let json = super::cache::tokens_json(&tokens).map_err(super::cmd_error)?;
    let seq = RUNTIME_AUTH_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let path = gog_config_dir(app).join(format!(
        "auth.runtime.{}.{seq}.json",
        std::process::id()
    ));
    crate::steam_auth::vault::write_private(&path, &json)
        .map_err(|e| format!("@t:err.io\u{1f}{e}"))?;
    Ok(RuntimeAuthFile {
        path,
        vault: auth_vault_path(app),
    })
}

/// Removes plaintext runtime token files a crash left behind.
pub fn cleanup_runtime_auth(app: &AppHandle) {
    let Ok(entries) = std::fs::read_dir(gog_config_dir(app)) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("auth.runtime.") && name.ends_with(".json") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// `<app_data>/gog/installed.json` containing local installation metadata.
pub fn installed_json_path(app: &AppHandle) -> PathBuf {
    gog_config_dir(app).join("installed.json")
}

/// `<app_data>/gog/efxlve_gog_library_snapshot.json`
pub fn library_snapshot_path(app: &AppHandle) -> PathBuf {
    gog_config_dir(app).join("efxlve_gog_library_snapshot.json")
}

/// `<app_data>/gog/achievements_cache.json` containing cached achievement summaries.
pub fn achievements_cache_path(app: &AppHandle) -> PathBuf {
    gog_config_dir(app).join("achievements_cache.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_supported_platform_picks_its_own_asset() {
        for (os, arch) in [
            ("windows", "x86_64"),
            ("windows", "aarch64"),
            ("linux", "x86_64"),
            ("linux", "aarch64"),
            ("macos", "x86_64"),
            ("macos", "aarch64"),
        ] {
            let asset = asset_for(os, arch).expect("gogdl publishes this platform");
            assert!(asset.name.ends_with(".exe") == (os == "windows"));
            assert_eq!(asset.sha256.len(), 64, "sha256 must be a full digest");
            assert!(
                asset.sha256.chars().all(|c| c.is_ascii_hexdigit()),
                "sha256 must be hex"
            );
        }
        assert!(asset_for("macos", "riscv64").is_none());
    }

    #[test]
    fn url_matches_the_release_layout() {
        assert_eq!(
            download_url_for_tag("v1.4.1", "gogdl_linux_x86_64"),
            "https://github.com/Heroic-Games-Launcher/heroic-gogdl/releases/download/v1.4.1/gogdl_linux_x86_64"
        );
    }

    #[test]
    fn checksum_hashes_file_bytes() {
        let path = std::env::temp_dir().join(format!("efxlve_gogdl_checksum_{}", std::process::id()));
        std::fs::write(&path, b"abc").unwrap();
        assert_eq!(
            file_sha256(&path).as_deref(),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );
        let _ = std::fs::remove_file(path);
    }
}
