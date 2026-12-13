//! Start a game the launcher installed.
//!
//! The install already wrote Ubisoft's own records, so the Connect client sees
//! the game as installed. A title that imports a Uplay loader is started by that
//! client, because the loader is the game's licence check and the launcher does
//! not answer it. A title without a loader starts on its own, which keeps the
//! client closed for the games that do not need it.

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::companion::ubi_installs;

use super::loader;

/// Whether the launcher started the game directly or handed it to Ubisoft Connect.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LaunchTarget {
    Direct,
    Client,
}

pub(crate) async fn launch(product_id: u32) -> Result<LaunchTarget, String> {
    let game = ubi_installs::find(product_id)
        .ok_or_else(|| format!("product {product_id} is not installed by the launcher"))?;
    let install_dir = PathBuf::from(&game.install_dir);
    if !install_dir.is_dir() {
        return Err(format!(
            "install folder is missing: {}",
            install_dir.display()
        ));
    }
    // A folder the removed compatibility shim touched still keeps the official
    // loader as `<name>.efxlve-orig`. Put it back in both the root and the
    // executable subdirectory before anything reads it.
    let exe_hint = (!game.exe.trim().is_empty())
        .then(|| super::manifest::safe_install_path(&install_dir, &game.exe).ok())
        .flatten()
        .or_else(|| resolve_exe(&install_dir, &game.exe).ok());
    loader::restore_all_originals(&install_dir, exe_hint.as_deref());

    // Always write the install-path registry keys before either launch path so
    // Ubisoft Connect locates CDN-installed folders even when `client_launch` is set.
    seed_install_registry(&game, &install_dir);

    if game.client_launch {
        return launch_via_client(&game).map(|()| LaunchTarget::Client);
    }

    let exe = resolve_exe(&install_dir, &game.exe)?;

    let detected = match loader::detect(&exe) {
        Some(loader) => Some(loader),
        None if exe.parent() != Some(install_dir.as_path()) => {
            loader::detect_in_dir(&install_dir, true)
        }
        None => None,
    };
    if let Some(loader) = detected {
        println!(
            "[ubi-direct] {} imports {}; Ubisoft Connect starts it",
            game.name, loader.name
        );
        return launch_via_client(&game).map(|()| LaunchTarget::Client);
    }
    // An anti-cheat title needs the client even when it imports no loader.
    if crate::overlay::anti_cheat::game_has_anti_cheat(&game.name, Some(&game.install_dir)) {
        println!(
            "[ubi-direct] {} uses an anti-cheat service; Ubisoft Connect starts it",
            game.name
        );
        return launch_via_client(&game).map(|()| LaunchTarget::Client);
    }

    let mut command = Command::new(&exe);
    command.current_dir(working_dir(&install_dir, &exe, &game.working_dir));
    let args = crate::companion::ubisoft::split_launch_arguments(&game.launch_args);
    if !args.is_empty() {
        command.args(&args);
    }
    command
        .spawn()
        .map(|_| LaunchTarget::Direct)
        .map_err(|e| format!("starting {}: {e}", exe.display()))
}

/// Prefer the working directory from `start_game` in the product configuration.
/// Otherwise Ubisoft's Unreal titles keep the exe under `Binaries\Win32`/`Win64`
/// or `System\` and resolve their data from there, while everything else runs
/// from the install root.
fn working_dir(install_dir: &Path, exe: &Path, configured: &str) -> PathBuf {
    let configured = configured.trim();
    if !configured.is_empty() {
        if let Ok(custom) = super::manifest::safe_install_path(install_dir, configured) {
            if custom.is_dir() || !install_dir.exists() {
                return custom;
            }
        }
    }
    if let Some(parent) = exe.parent() {
        let name = parent
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if name == "system" || name == "win32" || name == "win64" {
            return parent.to_path_buf();
        }
    }
    install_dir.to_path_buf()
}

fn client_launch_uri(game: &ubi_installs::InstalledGame) -> String {
    let launch_id = if game.uplay_id != 0 {
        game.uplay_id
    } else {
        game.product_id
    };
    format!("uplay://launch/{launch_id}/0")
}

fn launch_via_client(game: &ubi_installs::InstalledGame) -> Result<(), String> {
    if !crate::companion::client_installed("ubisoft") {
        return Err("@t:accounts.clientMissing".to_string());
    }
    // Note Ubisoft Connect only on the client hand-off path so direct launches
    // never overwrite client-diet state or close a client opened by the player.
    crate::companion::note_client_launch("ubisoft");
    crate::companion::launch::open_game(&client_launch_uri(game), "")
}

fn resolve_exe(install_dir: &Path, recorded: &str) -> Result<PathBuf, String> {
    if !recorded.trim().is_empty() {
        let path = install_dir.join(recorded.replace('\\', std::path::MAIN_SEPARATOR_STR));
        if path.is_file() {
            return Ok(path);
        }
    }
    // The record can be stale after an update changed the binary name. Pick the
    // largest plausible game exe instead of making the user reinstall.
    let mut best: Option<(u64, PathBuf)> = None;
    let mut stack = vec![install_dir.to_path_buf()];
    while let Some(directory) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("")
                .to_lowercase();
            if !name.ends_with(".exe") {
                continue;
            }
            let path_text = path.to_string_lossy().to_lowercase();
            if path_text.contains("/support/") || path_text.contains("\\support\\") {
                continue;
            }
            if [
                "vcredist", "vc_redist", "dxsetup", "directx", "redist", "unins", "setup",
                "install", "crash", "helper", "uplayinstaller", "dotnet", "netfx",
            ]
            .iter()
            .any(|junk| name.contains(junk))
            {
                continue;
            }
            let size = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
            if best.as_ref().map(|(current, _)| size > *current).unwrap_or(true) {
                best = Some((size, path));
            }
        }
    }
    best.map(|(_, path)| path)
        .ok_or_else(|| format!("no game executable found under {}", install_dir.display()))
}

/// Every Ubisoft install registry id that may identify this game (`product_id`
/// and `uplay_id` when distinct, e.g. Far Cry 3: product 599, Uplay 46).
fn registry_install_ids(product_id: u32, uplay_id: u32) -> Vec<u32> {
    let mut ids = Vec::new();
    for id in [product_id, uplay_id] {
        if id != 0 && !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

/// Seed both Ubisoft's `Launcher\Installs\<id>` keys (for `product_id` and
/// `uplay_id` when distinct) and the game's own `install_reg` value.
pub(crate) fn seed_install_registry(game: &ubi_installs::InstalledGame, install_dir: &Path) {
    for id in registry_install_ids(game.product_id, game.uplay_id) {
        seed_registry(id, install_dir);
    }
    seed_game_registry(game, install_dir);
}

/// Ubisoft titles resolve their install folder from these keys. Per-machine
/// keys need elevation, so per-user and UAC VirtualStore mirrors are written
/// alongside them for non-elevated launches.
pub(crate) fn seed_registry(product_id: u32, install_dir: &Path) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let value = install_dir.display().to_string();
        let keys = [
            format!(r"HKCU\Software\Ubisoft\Launcher\Installs\{product_id}"),
            format!(r"HKCU\Software\Wow6432Node\Ubisoft\Launcher\Installs\{product_id}"),
            format!(
                r"HKCU\Software\Classes\VirtualStore\MACHINE\SOFTWARE\Wow6432Node\Ubisoft\Launcher\Installs\{product_id}"
            ),
            format!(r"HKLM\SOFTWARE\Ubisoft\Launcher\Installs\{product_id}"),
            format!(r"HKLM\SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs\{product_id}"),
        ];
        for key in keys {
            for (name, data) in [("InstallDir", value.as_str()), ("Language", "en-US")] {
                let mut command = Command::new("reg");
                command.args(["add", &key, "/v", name, "/t", "REG_SZ", "/d", data, "/f"]);
                command.creation_flags(CREATE_NO_WINDOW);
                let _ = command.status();
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (product_id, install_dir);
    }
}

/// The game's own install-path value (for example Beyond Good & Evil's
/// `HKLM\SOFTWARE\Ubisoft\Beyond Good & Evil\Install path`). Without it the
/// game or its settings app can report "not properly installed".
pub(crate) fn seed_game_registry(game: &ubi_installs::InstalledGame, install_dir: &Path) {
    let Some((key, value_name)) = split_register(&game.install_reg) else {
        return;
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let data = install_dir.display().to_string();
        for key in registry_key_variants(&key) {
            let mut command = Command::new("reg");
            command.args(["add", &key, "/v", &value_name, "/t", "REG_SZ", "/d", &data, "/f"]);
            command.creation_flags(CREATE_NO_WINDOW);
            let _ = command.status();
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (key, value_name, install_dir);
    }
}

fn split_register(register: &str) -> Option<(String, String)> {
    let register = register
        .trim()
        .replace("HKEY_LOCAL_MACHINE", "HKLM")
        .replace("HKEY_CURRENT_USER", "HKCU");
    let index = register.rfind('\\')?;
    let key = register[..index].trim();
    let value = register[index + 1..].trim();
    if key.is_empty() || value.is_empty() {
        return None;
    }
    Some((key.to_string(), value.to_string()))
}

#[cfg(any(windows, test))]
fn wow64_key(key: &str) -> Option<String> {
    let upper = key.to_uppercase();
    if upper.contains("WOW6432NODE") {
        return None;
    }
    let prefix = "HKLM\\SOFTWARE\\";
    if upper.starts_with(prefix) {
        Some(format!(
            "HKLM\\SOFTWARE\\Wow6432Node\\{}",
            &key[prefix.len()..]
        ))
    } else {
        None
    }
}

#[cfg(any(windows, test))]
fn registry_key_variants(key: &str) -> Vec<String> {
    let mut keys = vec![key.to_string()];
    if let Some(wow64) = wow64_key(key) {
        keys.push(wow64);
    }
    let upper = key.to_uppercase();
    let hklm_prefix = "HKLM\\SOFTWARE\\";
    if upper.starts_with(hklm_prefix) {
        let tail = &key[hklm_prefix.len()..];
        let tail_no_wow = if tail.to_uppercase().starts_with("WOW6432NODE\\") {
            &tail["WOW6432NODE\\".len()..]
        } else {
            tail
        };
        for extra in [
            format!("HKCU\\Software\\{tail_no_wow}"),
            format!("HKCU\\Software\\Wow6432Node\\{tail_no_wow}"),
            format!(
                "HKCU\\Software\\Classes\\VirtualStore\\MACHINE\\SOFTWARE\\Wow6432Node\\{tail_no_wow}"
            ),
        ] {
            if !keys.iter().any(|existing| existing.eq_ignore_ascii_case(&extra)) {
                keys.push(extra);
            }
        }
    }
    keys
}

#[cfg(test)]
mod tests {
    use super::{
        client_launch_uri, registry_install_ids, registry_key_variants, resolve_exe,
        split_register, wow64_key, working_dir,
    };
    use crate::companion::ubi_installs::InstalledGame;

    #[test]
    fn resolves_the_recorded_exe_then_falls_back_to_the_largest_one() {
        let root = std::env::temp_dir().join(format!("efxlve-ubi-launch-{}", std::process::id()));
        let bin = root.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let game = bin.join("game.exe");
        let helper = root.join("helper.exe");
        std::fs::write(&game, vec![0u8; 32]).unwrap();
        std::fs::write(&helper, vec![0u8; 8]).unwrap();

        assert_eq!(resolve_exe(&root, r"bin\game.exe").unwrap(), game);
        assert_eq!(resolve_exe(&root, "").unwrap(), game);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn splits_the_games_registry_value_and_adds_the_wow64_view() {
        assert_eq!(
            split_register(r"HKEY_LOCAL_MACHINE\SOFTWARE\Ubisoft\Game\Install path"),
            Some((
                r"HKLM\SOFTWARE\Ubisoft\Game".to_string(),
                "Install path".to_string()
            ))
        );
        assert_eq!(
            wow64_key(r"HKLM\SOFTWARE\Ubisoft\Game"),
            Some(r"HKLM\SOFTWARE\Wow6432Node\Ubisoft\Game".to_string())
        );
        assert_eq!(wow64_key(r"HKCU\Software\Ubisoft"), None);
        let variants = registry_key_variants(r"HKLM\SOFTWARE\Ubisoft\Game");
        assert!(variants.contains(&r"HKCU\Software\Ubisoft\Game".to_string()));
        assert!(variants.contains(
            &r"HKCU\Software\Classes\VirtualStore\MACHINE\SOFTWARE\Wow6432Node\Ubisoft\Game"
                .to_string()
        ));
    }

    #[test]
    fn unreal_binaries_run_from_their_own_folder() {
        let root = std::path::Path::new("Game");
        let win32 = root.join("Binaries").join("Win32").join("ACCGame.exe");
        assert_eq!(
            working_dir(root, &win32, ""),
            root.join("Binaries").join("Win32")
        );
        assert_eq!(
            working_dir(root, &root.join("Rayman Origins.exe"), ""),
            root.to_path_buf()
        );
        assert_eq!(
            working_dir(root, &root.join("Rayman Origins.exe"), "bin\\x64"),
            root.join("bin").join("x64")
        );
    }

    #[test]
    fn client_launch_uri_prefers_the_uplay_id_then_the_product_id() {
        let mut game = InstalledGame {
            product_id: 80,
            name: "Game".into(),
            install_dir: "C:\\Game".into(),
            exe: "game.exe".into(),
            uplay_id: 1651,
            client_launch: true,
            ..Default::default()
        };
        assert_eq!(client_launch_uri(&game), "uplay://launch/1651/0");
        game.uplay_id = 0;
        assert_eq!(client_launch_uri(&game), "uplay://launch/80/0");
    }

    #[test]
    fn registry_install_ids_includes_distinct_uplay_id() {
        assert_eq!(registry_install_ids(599, 46), vec![599, 46]);
        assert_eq!(registry_install_ids(80, 80), vec![80]);
        assert_eq!(registry_install_ids(80, 0), vec![80]);
    }
}
