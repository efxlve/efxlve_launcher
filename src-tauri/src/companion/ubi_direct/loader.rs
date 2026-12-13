//! Which Uplay loader a game imports, and the official file behind a backup.
//!
//! Ubisoft titles import one of the `uplay_r1_loader` / `upc_r1_loader` /
//! `upc_r2_loader` / `ubiorbitapi_r2_loader` DLLs. That DLL is the game's own
//! licence check: it asks the Ubisoft runtime whether the signed-in account owns
//! the product before the game continues. The launcher does not answer that
//! check; a title that imports a loader is started by Ubisoft Connect. This
//! module only answers which path a title needs, so the launcher hands the game
//! over instead of starting one that fails its own check.
//!
//! A folder the removed compatibility shim touched still carries the official
//! DLL as `<name>.efxlve-orig`. `restore_originals` puts it back, and every entry
//! point that opens a game folder calls it first.

use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Loader {
    /// The DLL name the game looks for next to itself.
    pub name: String,
    pub is_x64: bool,
}

const ORBIT: &[&str] = &[
    "ubiorbitapi_r2_loader.dll",
    "ubiorbitapi_r2_loader64.dll",
];

/// The loader a game's main executable imports. `None` means the title has no
/// Ubisoft licence check and can start on its own.
pub(crate) fn detect(exe: &Path) -> Option<Loader> {
    let Ok(bytes) = std::fs::read(exe) else {
        return None;
    };
    let is_x64 = pe_is_64(&bytes).unwrap_or(true);
    if let Some(name) = ORBIT.iter().find(|name| contains(&bytes, name.as_bytes())) {
        return Some(Loader {
            name: (*name).to_string(),
            is_x64,
        });
    }
    // Some titles import a small `uplay32.dll`/`uplay64.dll` proxy that loads the
    // real loader, so the proxy name is what the executable actually carries.
    let names: &[&str] = if is_x64 {
        &[
            "uplay_r1_loader64.dll",
            "upc_r1_loader64.dll",
            "uplay_r2_loader64.dll",
            "upc_r2_loader64.dll",
            "uplay64.dll",
            "upc64.dll",
        ]
    } else {
        &[
            "uplay_r1_loader.dll",
            "upc_r1_loader.dll",
            "uplay_r2_loader.dll",
            "upc_r2_loader.dll",
            "uplay32.dll",
            "upc32.dll",
        ]
    };
    if let Some(name) = names.iter().find(|name| contains(&bytes, name.as_bytes())) {
        return Some(Loader {
            name: (*name).to_string(),
            is_x64,
        });
    }
    exe.parent().and_then(|dir| detect_in_dir(dir, is_x64))
}

/// The loader family present in a folder. A game that loads its loader through a
/// companion engine DLL carries no needle in the executable itself.
pub(crate) fn detect_in_dir(directory: &Path, default_x64: bool) -> Option<Loader> {
    if let Some(name) = ORBIT
        .iter()
        .find(|name| directory.join(name).is_file())
    {
        return Some(Loader {
            name: (*name).to_string(),
            is_x64: default_x64,
        });
    }
    const CANDIDATES: &[(&str, bool)] = &[
        ("uplay_r1_loader64.dll", true),
        ("upc_r1_loader64.dll", true),
        ("uplay_r2_loader64.dll", true),
        ("upc_r2_loader64.dll", true),
        ("uplay_r1_loader.dll", false),
        ("upc_r1_loader.dll", false),
        ("uplay_r2_loader.dll", false),
        ("upc_r2_loader.dll", false),
    ];
    for prefer_arch in [true, false] {
        for &(name, is_64) in CANDIDATES {
            if prefer_arch && is_64 != default_x64 {
                continue;
            }
            if !prefer_arch && is_64 == default_x64 {
                continue;
            }
            let path = directory.join(name);
            if path.is_file() {
                let is_x64 = std::fs::read(&path)
                    .ok()
                    .and_then(|bytes| pe_is_64(&bytes))
                    .unwrap_or(is_64);
                return Some(Loader {
                    name: name.to_string(),
                    is_x64,
                });
            }
        }
    }
    None
}

/// True when a loader backup is still in this folder, i.e. a restore either has
/// not run or failed (typically because the game is still running).
pub(crate) fn has_originals(directory: &Path) -> bool {
    std::fs::read_dir(directory)
        .map(|entries| {
            entries.flatten().any(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .ends_with(".efxlve-orig")
            })
        })
        .unwrap_or(false)
}

/// Put every loader the shim replaced back in place. Returns how many files were
/// restored; a folder with no backups is left untouched.
pub(crate) fn restore_originals(directory: &Path) -> usize {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return 0;
    };
    let mut restored = 0;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(original) = name.strip_suffix(".efxlve-orig") else {
            continue;
        };
        let target = directory.join(original);
        if target.exists() && std::fs::remove_file(&target).is_err() {
            continue;
        }
        if std::fs::rename(entry.path(), &target).is_ok() {
            restored += 1;
        }
    }
    restored
}

/// Every folder the launcher looks in for a game's files.
pub(crate) fn candidate_dirs(install_dir: &Path, exe: Option<&Path>) -> Vec<PathBuf> {
    let mut directories = vec![install_dir.to_path_buf()];
    if let Some(parent) = exe.and_then(|exe| exe.parent()) {
        if !directories.iter().any(|dir| dir == parent) {
            directories.push(parent.to_path_buf());
        }
    }
    directories
}

/// Put every loader backup back in both the install root and the executable's
/// subdirectory (for titles whose binary lives under `bin/` or `Binaries/Win64/`).
pub(crate) fn restore_all_originals(install_dir: &Path, exe: Option<&Path>) -> usize {
    candidate_dirs(install_dir, exe)
        .into_iter()
        .map(|directory| restore_originals(&directory))
        .sum()
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() || haystack.len() < needle.len() {
        return false;
    }
    haystack.windows(needle.len()).any(|window| {
        window
            .iter()
            .zip(needle)
            .all(|(left, right)| left.eq_ignore_ascii_case(right))
    })
}

fn pe_is_64(bytes: &[u8]) -> Option<bool> {
    if bytes.len() < 0x40 {
        return None;
    }
    let pe = u32::from_le_bytes(bytes.get(0x3c..0x40)?.try_into().ok()?) as usize;
    if bytes.get(pe..pe + 4)? != b"PE\0\0" {
        return None;
    }
    let machine = u16::from_le_bytes(bytes.get(pe + 4..pe + 6)?.try_into().ok()?);
    Some(machine == 0x8664)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_exe(needle: &str, machine: u16) -> Vec<u8> {
        let mut bytes = vec![0u8; 0x200];
        bytes[0..2].copy_from_slice(b"MZ");
        bytes[0x3c..0x40].copy_from_slice(&0x80u32.to_le_bytes());
        bytes[0x80..0x84].copy_from_slice(b"PE\0\0");
        bytes[0x84..0x86].copy_from_slice(&machine.to_le_bytes());
        bytes.extend_from_slice(needle.as_bytes());
        bytes
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "efxlve-ubi-loader-{}-{tag}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn detects_r1_and_r2_loaders_by_arch() {
        let root = temp_dir("arch");
        let x86 = root.join("x86.exe");
        let x64 = root.join("x64.exe");
        std::fs::write(&x86, fake_exe("uplay_r1_loader.dll", 0x014c)).unwrap();
        std::fs::write(&x64, fake_exe("upc_r2_loader64.dll", 0x8664)).unwrap();
        let r1 = detect(&x86).unwrap();
        assert_eq!(r1.name, "uplay_r1_loader.dll");
        assert!(!r1.is_x64);
        let r2 = detect(&x64).unwrap();
        assert_eq!(r2.name, "upc_r2_loader64.dll");
        assert!(r2.is_x64);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_orbit_title_is_detected_and_handed_to_the_client() {
        let root = temp_dir("orbit");
        let exe = root.join("orbit.exe");
        std::fs::write(&exe, fake_exe("ubiorbitapi_r2_loader64.dll", 0x8664)).unwrap();
        let loader = detect(&exe).expect("Orbit is a loader");
        assert_eq!(loader.name, "ubiorbitapi_r2_loader64.dll");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_game_without_a_loader_starts_on_its_own() {
        let root = temp_dir("noshim");
        let exe = root.join("game.exe");
        std::fs::write(&exe, fake_exe("steam_api64.dll", 0x8664)).unwrap();
        assert!(detect(&exe).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn reports_the_uplay_proxy_a_32_bit_game_imports() {
        let root = temp_dir("proxy");
        let exe = root.join("proxy.exe");
        std::fs::write(&exe, fake_exe("uplay32.dll", 0x014c)).unwrap();
        let loader = detect(&exe).unwrap();
        assert_eq!(loader.name, "uplay32.dll");
        assert!(!loader.is_x64);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn finds_a_loader_dll_beside_an_executable_that_names_no_loader() {
        let root = temp_dir("dirshim");
        let exe = root.join("wrapper.exe");
        std::fs::write(&exe, fake_exe("Dunia.dll", 0x8664)).unwrap();
        std::fs::write(
            root.join("uplay_r1_loader64.dll"),
            fake_exe("UPLAY_Init", 0x8664),
        )
        .unwrap();
        let loader = detect(&exe).unwrap();
        assert_eq!(loader.name, "uplay_r1_loader64.dll");
        assert!(loader.is_x64);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn restores_the_official_loader_from_its_backup() {
        let root = temp_dir("restore");
        std::fs::write(root.join("uplay_r1_loader.dll"), b"shim").unwrap();
        std::fs::write(root.join("uplay_r1_loader.dll.efxlve-orig"), b"official").unwrap();
        assert!(has_originals(&root));
        assert_eq!(restore_originals(&root), 1);
        assert_eq!(
            std::fs::read(root.join("uplay_r1_loader.dll")).unwrap(),
            b"official"
        );
        assert!(!root.join("uplay_r1_loader.dll.efxlve-orig").exists());
        assert!(!has_originals(&root));
        assert_eq!(restore_originals(&root), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn restore_all_originals_covers_exe_subdirectory() {
        let root = temp_dir("restore-sub");
        let bin = root.join("Binaries").join("Win64");
        std::fs::create_dir_all(&bin).unwrap();
        let exe = bin.join("Game.exe");
        std::fs::write(&exe, b"exe").unwrap();
        std::fs::write(bin.join("upc_r2_loader64.dll"), b"shim").unwrap();
        std::fs::write(bin.join("upc_r2_loader64.dll.efxlve-orig"), b"official").unwrap();
        assert_eq!(restore_all_originals(&root, Some(&exe)), 1);
        assert_eq!(
            std::fs::read(bin.join("upc_r2_loader64.dll")).unwrap(),
            b"official"
        );
        assert!(!bin.join("upc_r2_loader64.dll.efxlve-orig").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    #[ignore = "reads the installed Rainbow Six Siege loader without launching it"]
    fn live_rainbow_six_uses_the_r2_loader() {
        let root = Path::new(
            r"C:\Program Files (x86)\Ubisoft\Ubisoft Game Launcher\games\Tom Clancy's Rainbow Six Siege",
        );
        let exe = root.join("RainbowSix.exe");
        if !exe.is_file() {
            return;
        }
        let loader = detect(&exe).expect("a loader");
        assert_eq!(loader.name, "upc_r2_loader64.dll");
        println!("Rainbow Six loader: {} (R2)", loader.name);
    }
}
