use super::*;
use crate::steam::direct::plan::{SteamDirectPlanDepot, SteamDirectSharedDepot};
use crate::steam::direct::test_lock;

fn sample_plan() -> SteamDirectPlan {
    SteamDirectPlan {
        app_id: "480".into(),
        name: "Spacewar".into(),
        install_dir: "Spacewar".into(),
        library_path: String::new(),
        target_path: String::new(),
        branch: "public".into(),
        language: "english".into(),
        build_id: "3538192".into(),
        download_bytes: 797_632,
        install_bytes: 1_906_055,
        depots: vec![SteamDirectPlanDepot {
            depot_id: "481".into(),
            manifest_id: "3183503801510301321".into(),
            size_bytes: 1_906_055,
            download_bytes: 797_632,
        }],
        shared_depots: vec![SteamDirectSharedDepot {
            depot_id: "229006".into(),
            from_app: "228980".into(),
        }],
        warnings: Vec::new(),
        installed: false,
        installed_library: String::new(),
        installed_dir: String::new(),
        update_available: false,
        stale_depots: Vec::new(),
    }
}

#[test]
fn acf_round_trips_through_the_existing_parser() {
    let plan = sample_plan();
    let text = acf_text(
        &plan,
        "76561199140017878",
        Path::new(r"C:\Program Files (x86)\Steam"),
        None,
        &HashSet::new(),
        100,
    );
    let info = parse_acf(
        &text,
        PathBuf::from(r"C:\Program Files (x86)\Steam\steamapps\appmanifest_480.acf"),
        PathBuf::from(r"C:\Program Files (x86)\Steam\steamapps"),
    )
    .expect("parsed acf");
    assert_eq!(info.app_id, "480");
    assert_eq!(info.name, "Spacewar");
    assert_eq!(info.install_dir, "Spacewar");
    assert_eq!(info.build_id, "3538192");
    assert_eq!(info.state_flags, 4);
    assert_eq!(info.depots.len(), 1);
    assert_eq!(info.depots[0].manifest_id, "3183503801510301321");
    assert_eq!(info.depots[0].size, 1_906_055);
    assert_eq!(info.shared_depots, vec![("229006".into(), "228980".into())]);
    assert!(acf_is_current(&plan, &info));
}

#[test]
fn acf_preserves_extra_depots_and_counts_their_size() {
    let plan = sample_plan();
    let existing_text = "\"AppState\"\n{\n\t\"appid\"\t\t\"480\"\n\t\"name\"\t\t\"Spacewar\"\n\t\"installdir\"\t\t\"Spacewar\"\n\t\"buildid\"\t\t\"1\"\n\t\"StateFlags\"\t\t\"4\"\n\t\"SizeOnDisk\"\t\t\"123\"\n\t\"InstalledDepots\"\n\t{\n\t\t\"999\"\n\t\t{\n\t\t\t\"manifest\"\t\t\"42\"\n\t\t\t\"size\"\t\t\"123\"\n\t\t}\n\t}\n}\n";
    let existing = parse_acf(
        existing_text,
        PathBuf::from("/steam/steamapps/appmanifest_480.acf"),
        PathBuf::from("/steam/steamapps"),
    )
    .unwrap();
    let text = acf_text(
        &plan,
        "1",
        Path::new("/steam"),
        Some(&existing),
        &HashSet::new(),
        2,
    );
    let info = parse_acf(
        &text,
        PathBuf::from("/steam/steamapps/appmanifest_480.acf"),
        PathBuf::from("/steam/steamapps"),
    )
    .unwrap();
    assert!(info.depots.iter().any(|depot| depot.depot_id == "999"));
    assert_eq!(
        info.depots
            .iter()
            .find(|depot| depot.depot_id == "999")
            .unwrap()
            .size,
        123
    );
    assert_eq!(info.size_on_disk, 1_906_055 + 123);
}

#[test]
fn acf_drops_a_managed_depot_removed_from_the_plan() {
    let plan = sample_plan();
    let existing_text = "\"AppState\"\n{\n\t\"appid\"\t\t\"480\"\n\t\"name\"\t\t\"Spacewar\"\n\t\"installdir\"\t\t\"Spacewar\"\n\t\"buildid\"\t\t\"1\"\n\t\"StateFlags\"\t\t\"4\"\n\t\"SizeOnDisk\"\t\t\"123\"\n\t\"InstalledDepots\"\n\t{\n\t\t\"999\"\n\t\t{\n\t\t\t\"manifest\"\t\t\"42\"\n\t\t\t\"size\"\t\t\"123\"\n\t\t}\n\t}\n}\n";
    let existing = parse_acf(
        existing_text,
        PathBuf::from("/steam/steamapps/appmanifest_480.acf"),
        PathBuf::from("/steam/steamapps"),
    )
    .unwrap();
    let removed = HashSet::from(["999".to_string()]);
    let text = acf_text(
        &plan,
        "1",
        Path::new("/steam"),
        Some(&existing),
        &removed,
        2,
    );
    let info = parse_acf(
        &text,
        PathBuf::from("/steam/steamapps/appmanifest_480.acf"),
        PathBuf::from("/steam/steamapps"),
    )
    .unwrap();
    assert!(!info.depots.iter().any(|depot| depot.depot_id == "999"));
    assert_eq!(info.size_on_disk, 1_906_055);
}

#[test]
fn acf_preserves_beta_branch_and_download_settings() {
    let mut plan = sample_plan();
    plan.branch = "public-beta".into();
    plan.language = "turkish".into();
    let existing_text = "\"AppState\"\n{\n\t\"appid\"\t\t\"480\"\n\t\"name\"\t\t\"Spacewar\"\n\t\"installdir\"\t\t\"Spacewar\"\n\t\"buildid\"\t\t\"1\"\n\t\"StateFlags\"\t\t\"4\"\n\t\"AutoUpdateBehavior\"\t\t\"1\"\n\t\"AllowOtherDownloadsWhileRunning\"\t\t\"2\"\n\t\"CompatTool\"\t\t\"proton_experimental\"\n\t\"UserConfig\"\n\t{\n\t\t\"language\"\t\t\"turkish\"\n\t\t\"betakey\"\t\t\"public-beta\"\n\t}\n}\n";
    let existing = parse_acf(
        existing_text,
        PathBuf::from("/steam/steamapps/appmanifest_480.acf"),
        PathBuf::from("/steam/steamapps"),
    )
    .unwrap();
    assert_eq!(existing.branch(), "public-beta");
    let text = acf_text(
        &plan,
        "1",
        Path::new("/steam"),
        Some(&existing),
        &HashSet::new(),
        2,
    );
    let info = parse_acf(
        &text,
        PathBuf::from("/steam/steamapps/appmanifest_480.acf"),
        PathBuf::from("/steam/steamapps"),
    )
    .unwrap();
    assert_eq!(info.branch(), "public-beta");
    assert_eq!(info.auto_update_behavior, "1");
    assert_eq!(info.allow_other_downloads, "2");
    assert_eq!(info.compat_tool, "proton_experimental");
    assert_eq!(info.language, "turkish");
    assert_eq!(text.matches("\"betakey\"").count(), 2);
}

#[test]
fn old_build_marks_plan_outdated() {
    let plan = sample_plan();
    let mut info = parse_acf(
        &acf_text(&plan, "1", Path::new("/steam"), None, &HashSet::new(), 1),
        PathBuf::from("/steam/steamapps/appmanifest_480.acf"),
        PathBuf::from("/steam/steamapps"),
    )
    .unwrap();
    info.build_id = "1".into();
    assert!(!acf_is_current(&plan, &info));
}

#[test]
fn record_round_trips_with_isolated_file() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    let temp = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-record-{}.json",
        std::process::id()
    ));
    let previous = std::env::var_os("EFXLVE_STEAM_DIRECT_RECORD");
    std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", &temp);
    let record = SteamDirectRecord {
        app_id: "480".into(),
        name: "Spacewar".into(),
        install_dir: r"C:\Steam\steamapps\common\Spacewar".into(),
        library_path: r"C:\Steam".into(),
        build_id: "3538192".into(),
        language: "english".into(),
        depots: vec![DepotRecord {
            depot_id: "481".into(),
            manifest_id: "3183503801510301321".into(),
            size_bytes: 1_906_055,
            files: vec!["a.bin".into()],
        }],
        depot_keys: BTreeMap::from([("481".into(), "00".into())]),
        installed_at: 1,
    };
    save_record(&record).unwrap();
    assert_eq!(find_record("480").unwrap().depots.len(), 1);
    remove_record("480").unwrap();
    assert!(find_record("480").is_none());
    match previous {
        Some(value) => std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", value),
        None => std::env::remove_var("EFXLVE_STEAM_DIRECT_RECORD"),
    }
    let _ = std::fs::remove_file(temp);
}

fn sample_record(app_id: &str) -> SteamDirectRecord {
    SteamDirectRecord {
        app_id: app_id.into(),
        name: format!("Game {app_id}"),
        install_dir: format!("/steam/steamapps/common/Game{app_id}"),
        library_path: "/steam".into(),
        build_id: "1".into(),
        language: "english".into(),
        depots: Vec::new(),
        depot_keys: BTreeMap::new(),
        installed_at: 1,
    }
}

#[test]
fn record_load_recovers_from_backup_and_preserves_corrupt_copy() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    let temp = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-record-recover-{}.json",
        std::process::id()
    ));
    let previous = std::env::var_os("EFXLVE_STEAM_DIRECT_RECORD");
    std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", &temp);
    let _ = std::fs::remove_file(&temp);
    let _ = std::fs::remove_file(sibling_path(&temp, "bak"));
    let _ = std::fs::remove_file(sibling_path(&temp, "corrupt"));

    save_record(&sample_record("480")).unwrap();
    save_record(&sample_record("481")).unwrap();
    std::fs::write(&temp, "{ broken").unwrap();
    assert_eq!(load_records().len(), 2);
    save_record(&sample_record("482")).unwrap();
    let saved = load_records();
    assert_eq!(saved.len(), 3);
    assert_eq!(
        std::fs::read_to_string(sibling_path(&temp, "corrupt")).unwrap(),
        "{ broken"
    );

    let _ = std::fs::remove_file(&temp);
    let _ = std::fs::remove_file(sibling_path(&temp, "bak"));
    let _ = std::fs::remove_file(sibling_path(&temp, "corrupt"));
    match previous {
        Some(value) => std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", value),
        None => std::env::remove_var("EFXLVE_STEAM_DIRECT_RECORD"),
    }
}

#[test]
fn record_seals_depot_keys_on_disk_and_reads_legacy_plaintext() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    let temp = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-record-keys-{}.json",
        std::process::id()
    ));
    let previous = std::env::var_os("EFXLVE_STEAM_DIRECT_RECORD");
    std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", &temp);
    let _ = std::fs::remove_file(&temp);
    let _ = std::fs::remove_file(sibling_path(&temp, "bak"));
    let _ = std::fs::remove_file(sibling_path(&temp, "corrupt"));

    let hex = "ab".repeat(32);
    let mut record = sample_record("480");
    record.depot_keys.insert("481".into(), hex.clone());
    save_record(&record).unwrap();
    let on_disk = std::fs::read_to_string(&temp).unwrap();
    assert!(!on_disk.contains(&hex));
    assert!(on_disk.contains("dpapi:"));
    assert_eq!(find_record("480").unwrap().depot_keys["481"], hex);

    // A legacy plaintext file still loads, and the next save seals it.
    let legacy = serde_json::to_string(&vec![record]).unwrap();
    std::fs::write(&temp, legacy).unwrap();
    assert_eq!(find_record("480").unwrap().depot_keys["481"], hex);
    save_record(&sample_record("481")).unwrap();
    let sealed = std::fs::read_to_string(&temp).unwrap();
    assert!(!sealed.contains(&hex));

    let _ = std::fs::remove_file(&temp);
    let _ = std::fs::remove_file(sibling_path(&temp, "bak"));
    let _ = std::fs::remove_file(sibling_path(&temp, "corrupt"));
    match previous {
        Some(value) => std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", value),
        None => std::env::remove_var("EFXLVE_STEAM_DIRECT_RECORD"),
    }
}

#[test]
fn concurrent_record_saves_do_not_drop_games() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    let temp = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-record-concurrent-{}.json",
        std::process::id()
    ));
    let previous = std::env::var_os("EFXLVE_STEAM_DIRECT_RECORD");
    std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", &temp);
    let _ = std::fs::remove_file(&temp);
    let _ = std::fs::remove_file(sibling_path(&temp, "bak"));
    let _ = std::fs::remove_file(sibling_path(&temp, "corrupt"));

    let handles: Vec<_> = (0..8)
        .map(|index| {
            std::thread::spawn(move || {
                save_record(&sample_record(&(500 + index).to_string())).unwrap();
            })
        })
        .collect();
    for handle in handles {
        handle.join().unwrap();
    }
    assert_eq!(load_records().len(), 8);

    let _ = std::fs::remove_file(&temp);
    let _ = std::fs::remove_file(sibling_path(&temp, "bak"));
    let _ = std::fs::remove_file(sibling_path(&temp, "corrupt"));
    match previous {
        Some(value) => std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", value),
        None => std::env::remove_var("EFXLVE_STEAM_DIRECT_RECORD"),
    }
}

#[test]
fn safe_delete_requires_a_child_of_common() {
    let root =
        std::env::temp_dir().join(format!("efxlve-steam-direct-safe-{}", std::process::id()));
    let common = root.join("steamapps").join("common");
    let game = common.join("Spacewar");
    std::fs::create_dir_all(&game).unwrap();
    assert!(safe_to_delete(&common, &game));
    assert!(!safe_to_delete(&common, &common));
    assert!(!safe_to_delete(
        &common,
        &root.join("steamapps").join("appmanifest_480.acf")
    ));
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn install_path_rejects_escape_components() {
    let base = Path::new("/steam/steamapps/common");
    assert!(safe_install_path(base, "Spacewar").is_ok());
    assert!(safe_install_path(base, "../Game").is_err());
    assert!(safe_install_path(base, "/abs").is_err());
    assert!(safe_install_path(base, "").is_err());
}

#[test]
fn manifest_paths_and_symlink_targets_stay_inside_the_game_folder() {
    let root = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-manifest-paths-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let game = root.join("Game");
    std::fs::create_dir_all(game.join("bin")).unwrap();
    assert!(validate_manifest_file(&game, "bin/game.exe", None).is_ok());
    assert!(validate_manifest_file(&game, "../escape.bin", None).is_err());
    assert!(validate_manifest_file(&game, "/absolute.bin", None).is_err());
    assert!(validate_manifest_file(&game, "bin/link", Some("game.exe")).is_ok());
    assert!(validate_manifest_file(&game, "bin/link", Some("../root.bin")).is_ok());
    assert!(validate_manifest_file(&game, "bin/link", Some("../../escape")).is_err());
    assert!(validate_manifest_file(&game, "bin/link", Some("/etc/passwd")).is_err());
    #[cfg(unix)]
    {
        let outside = root.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, game.join("escape")).unwrap();
        assert!(validate_manifest_file(&game, "escape/file.bin", None).is_err());
    }
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn library_vdf_insert_ignores_a_brace_in_a_trailing_comment() {
    let original = "\"libraryfolders\"\n{\n\t\"0\"\n\t{\n\t\t\"path\"\t\t\"C:\\\\Steam\"\n\t\t\"label\"\t\t\"\"\n\t\t\"apps\"\n\t\t{\n\t\t}\n\t}\n}\n// }\n";
    let new_path = Path::new(r"D:\SteamLibrary");
    let updated = insert_library_vdf(original, new_path).unwrap();
    assert_eq!(
        parse_vdf(&updated)
            .get("libraryfolders")
            .unwrap()
            .entries()
            .len(),
        2
    );
    assert!(updated.ends_with("// }\n"));
}

#[test]
fn library_vdf_insert_keeps_existing_entries_and_is_idempotent() {
    let original = r#""libraryfolders"
{
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
		"label"		""
		"apps"
		{
			"480"		"1906055"
		}
	}
}
"#;
    let new_path = Path::new(r"D:\SteamLibrary");
    let updated = insert_library_vdf(original, new_path).unwrap();
    assert!(updated.contains("\"1\""));
    assert!(updated.contains(r"D:\\SteamLibrary"));
    assert!(updated.contains("\"480\"\t\t\"1906055\""));
    let parsed = crate::steam::vdf::parse_vdf(&updated);
    let folders = parsed.get("libraryfolders").unwrap();
    assert_eq!(folders.entries().len(), 2);
    assert_eq!(insert_library_vdf(&updated, new_path).unwrap(), updated);
}

#[test]
fn register_library_creates_steamapps_and_updates_both_vdfs() {
    let root = std::env::temp_dir().join(format!("efxlve-steam-direct-lib-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let steam = root.join("Steam");
    let library = root.join("SteamLibrary");
    std::fs::create_dir_all(steam.join("steamapps")).unwrap();
    std::fs::create_dir_all(steam.join("config")).unwrap();
    let vdf = format!(
            "\"libraryfolders\"\n{{\n\t\"0\"\n\t{{\n\t\t\"path\"\t\t\"{}\"\n\t\t\"label\"\t\t\"\"\n\t\t\"apps\"\n\t\t{{\n\t\t}}\n\t}}\n}}\n",
            escape_vdf(&steam.to_string_lossy())
        );
    std::fs::write(steam.join("steamapps").join("libraryfolders.vdf"), &vdf).unwrap();
    std::fs::write(steam.join("config").join("libraryfolders.vdf"), &vdf).unwrap();
    register_library(&steam, &library.to_string_lossy()).unwrap();
    assert!(library.join("steamapps").join("common").is_dir());
    assert!(library_jfolders_contains(
        &steam.join("steamapps").join("libraryfolders.vdf"),
        &library
    ));
    assert!(library_jfolders_contains(
        &steam.join("config").join("libraryfolders.vdf"),
        &library
    ));
    // The old entry stayed.
    assert!(library_jfolders_contains(
        &steam.join("steamapps").join("libraryfolders.vdf"),
        &steam
    ));
    // The previous file was preserved in the backup.
    assert_eq!(
        std::fs::read_to_string(vdf_backup_path(
            &steam.join("steamapps").join("libraryfolders.vdf")
        ))
        .unwrap(),
        vdf
    );
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn register_library_refuses_unreadable_vdf_without_overwriting() {
    let root = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-lib-bad-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let steam = root.join("Steam");
    let library = root.join("SteamLibrary");
    let main = steam.join("steamapps").join("libraryfolders.vdf");
    std::fs::create_dir_all(main.parent().unwrap()).unwrap();
    let invalid = [b'"', 0xff, 0xfe, b'"', b'\n'];
    std::fs::write(&main, invalid).unwrap();
    std::fs::write(steam.join("steamapps").join("libraryfolders.vdf"), invalid).unwrap();
    let error = register_library(&steam, &library.to_string_lossy()).unwrap_err();
    assert!(error.starts_with("@t:steamDirect.failed"));
    assert_eq!(std::fs::read(&main).unwrap(), invalid);
    assert!(!vdf_backup_path(&main).exists());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn register_library_seeds_main_root_when_vdf_is_missing() {
    let root = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-lib-new-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let steam = root.join("Steam");
    let library = root.join("SteamLibrary");
    std::fs::create_dir_all(steam.join("steamapps")).unwrap();
    std::fs::create_dir_all(steam.join("config")).unwrap();
    register_library(&steam, &library.to_string_lossy()).unwrap();
    let main = steam.join("steamapps").join("libraryfolders.vdf");
    assert!(library_jfolders_contains(&main, &steam));
    assert!(library_jfolders_contains(&main, &library));
    assert!(!vdf_backup_path(&main).exists());
    let _ = std::fs::remove_dir_all(root);
}

#[cfg(not(windows))]
#[test]
fn mount_match_respects_unix_component_boundary() {
    assert!(mount_matches_path(
        Path::new("/mnt/data/SteamLibrary"),
        Path::new("/mnt/data")
    ));
    assert!(!mount_matches_path(
        Path::new("/mnt/database/SteamLibrary"),
        Path::new("/mnt/d")
    ));
    assert!(!mount_matches_path(
        Path::new("/mnt/DATA/SteamLibrary"),
        Path::new("/mnt/data")
    ));
}

#[cfg(windows)]
#[test]
fn mount_match_respects_windows_component_boundary() {
    assert!(mount_matches_path(
        Path::new(r"D:\Games\SteamLibrary"),
        Path::new(r"D:\Games")
    ));
    assert!(mount_matches_path(
        Path::new(r"d:\games\steamlibrary"),
        Path::new(r"D:\Games")
    ));
    assert!(!mount_matches_path(
        Path::new(r"D:\Games2\SteamLibrary"),
        Path::new(r"D:\Games")
    ));
    assert!(mount_matches_path(
        Path::new(r"C:\SteamLibrary"),
        Path::new(r"C:\")
    ));
}

fn library_jfolders_contains(file: &Path, path: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(file) else {
        return false;
    };
    let root = parse_vdf(&text);
    let want = path_key(path);
    root.get("libraryfolders")
        .map(|folders| {
            folders.entries().iter().any(|(_, node)| {
                node.get("path")
                    .and_then(Vdf::as_str)
                    .map(|value| path_key(Path::new(value)) == want)
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false)
}
