use super::*;

fn manifest_file(name: &str) -> steamroom::depot::manifest::ManifestFile {
    steamroom::depot::manifest::ManifestFile::new(name.to_string(), 12)
}

#[test]
fn install_script_detection_matches_nested_and_os_variants() {
    assert!(is_install_script_file(&manifest_file("installscript.vdf")));
    assert!(is_install_script_file(&manifest_file(
        "_CommonRedist\\vcredist\\installscript_win.vdf"
    )));
    assert!(!is_install_script_file(&manifest_file(
        "Data/installscript.txt"
    )));
    assert!(!is_install_script_file(&manifest_file("game.exe")));
}

#[test]
fn installed_language_wins_over_the_requested_language() {
    let acf = crate::steam::direct::library::AcfInfo {
        path: PathBuf::new(),
        steamapps: PathBuf::new(),
        library_root: PathBuf::new(),
        app_id: "480".into(),
        name: "Spacewar".into(),
        install_dir: "Spacewar".into(),
        build_id: "1".into(),
        state_flags: 4,
        size_on_disk: 0,
        last_owner: String::new(),
        last_played: 0,
        language: "french".into(),
        beta_key: String::new(),
        auto_update_behavior: "0".into(),
        allow_other_downloads: "0".into(),
        compat_tool: String::new(),
        depots: Vec::new(),
        shared_depots: Vec::new(),
    };
    assert_eq!(resolve_language(Some(&acf), Some("turkish")), "french");
    assert_eq!(resolve_language(None, Some(" Turkish ")), "turkish");
    assert_eq!(resolve_language(None, None), "english");
}

struct FailingFetcher {
    started: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    calls: Arc<std::sync::atomic::AtomicUsize>,
}

impl ChunkFetcher for FailingFetcher {
    async fn fetch_chunk(
        &self,
        _depot_id: DepotId,
        _chunk_id: &ChunkId,
    ) -> Result<Bytes, BoxError> {
        self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if let Some(sender) = self.started.lock().unwrap().take() {
            let _ = sender.send(());
        }
        Err(Box::new(std::io::Error::new(
            std::io::ErrorKind::Other,
            "transient chunk failure",
        )))
    }
}

#[test]
fn update_space_uses_changed_files_not_full_download() {
    let gb = 1024u64 * 1024 * 1024;
    let mb = 1024u64 * 1024;
    // 100 GB install with a 1 MB changed file is not rejected for 75 GB.
    assert_eq!(update_required_space(mb, mb, mb), mb);
    // Replacing a large file needs room for the staged new copy beside it.
    assert_eq!(update_required_space(50 * gb, 50 * gb, 50 * gb), 50 * gb);
    // A renamed 50 GB file keeps the stale old copy until pruning.
    assert_eq!(update_required_space(50 * gb, 0, 0), 50 * gb);
    // Many replaced files only need one staged replacement at a time.
    assert_eq!(update_required_space(100 * gb, 100 * gb, gb), gb);
    // New growth plus a replaced file's staged copy.
    assert_eq!(update_required_space(9 * gb, 4 * gb, 4 * gb), 9 * gb);
}

#[test]
fn resumed_install_space_counts_only_missing_files_and_staging() {
    let root = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-resume-space-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let game = root.join("Game");
    std::fs::create_dir_all(&game).unwrap();
    let mut done = ManifestFile::new("done.bin".into(), 5);
    done.sha_content = Some([0u8; 20]);
    let missing = ManifestFile::new("missing.bin".into(), 7);
    std::fs::write(game.join("done.bin"), b"hello").unwrap();
    let manifest = DepotManifest::new(vec![done, missing]);
    let root_manifest = [&manifest];
    assert_eq!(required_install_space(&root_manifest, &game), 7);
    let staging = game.join(".DepotDownloader").join("staging");
    std::fs::create_dir_all(&staging).unwrap();
    std::fs::write(staging.join("missing.bin"), vec![0u8; 4]).unwrap();
    assert_eq!(required_install_space(&root_manifest, &game), 3);
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn cancel_during_chunk_retry_backoff_stops_immediately() {
    let cancel = Arc::new(CancelToken::new());
    let (started_tx, started_rx) = tokio::sync::oneshot::channel();
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let inner = Arc::new(FailingFetcher {
        started: std::sync::Mutex::new(Some(started_tx)),
        calls: calls.clone(),
    });
    let fetcher = Arc::new(CancellableChunkFetcher::new(inner, cancel.clone()));
    let task = {
        let fetcher = fetcher.clone();
        tokio::spawn(async move {
            let chunk = ChunkId([0u8; 20]);
            fetcher.fetch_chunk(DepotId(1), &chunk).await
        })
    };
    started_rx.await.unwrap();
    cancel.cancel();
    let result = tokio::time::timeout(Duration::from_millis(250), task)
        .await
        .expect("cancelled retry backoff resolves promptly")
        .unwrap();
    assert!(result.is_err());
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
}

struct PendingFetcher {
    started: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    calls: Arc<std::sync::atomic::AtomicUsize>,
}

impl ChunkFetcher for PendingFetcher {
    async fn fetch_chunk(
        &self,
        _depot_id: DepotId,
        _chunk_id: &ChunkId,
    ) -> Result<Bytes, BoxError> {
        self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if let Some(sender) = self.started.lock().unwrap().take() {
            let _ = sender.send(());
        }
        std::future::pending::<Result<Bytes, BoxError>>().await
    }
}

#[tokio::test]
async fn cancelled_chunk_fetcher_stops_in_flight_fetches_promptly() {
    let cancel = Arc::new(CancelToken::new());
    let (started_tx, started_rx) = tokio::sync::oneshot::channel();
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let inner = Arc::new(PendingFetcher {
        started: std::sync::Mutex::new(Some(started_tx)),
        calls: calls.clone(),
    });
    let fetcher = Arc::new(CancellableChunkFetcher::new(inner, cancel.clone()));
    let task = {
        let fetcher = fetcher.clone();
        tokio::spawn(async move {
            let chunk = ChunkId([0u8; 20]);
            fetcher.fetch_chunk(DepotId(1), &chunk).await
        })
    };
    started_rx.await.unwrap();
    cancel.cancel();
    let result = tokio::time::timeout(Duration::from_millis(500), task)
        .await
        .expect("cancelled chunk fetch resolves promptly")
        .unwrap();
    assert!(result.is_err());
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[tokio::test]
async fn pre_cancelled_chunk_fetcher_never_calls_the_cdn() {
    let cancel = Arc::new(CancelToken::new());
    cancel.cancel();
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let inner = Arc::new(PendingFetcher {
        started: std::sync::Mutex::new(None),
        calls: calls.clone(),
    });
    let fetcher = CancellableChunkFetcher::new(inner, cancel);
    let result = fetcher.fetch_chunk(DepotId(1), &ChunkId([0u8; 20])).await;
    assert!(result.is_err());
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 0);
}

#[test]
fn leftover_files_in_a_game_folder_do_not_block_a_fresh_install() {
    let root = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-target-guard-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let game = root.join("Game");
    assert!(!target_folder_blocks_install(&game));

    std::fs::create_dir_all(&game).unwrap();
    assert!(!target_folder_blocks_install(&game));
    std::fs::write(game.join("other.exe"), b"existing").unwrap();
    assert!(!target_folder_blocks_install(&game));

    std::fs::create_dir_all(game.join(".DepotDownloader").join("staging")).unwrap();
    assert!(!target_folder_blocks_install(&game));

    let file_target = root.join("GameFile");
    std::fs::write(&file_target, b"not a folder").unwrap();
    assert!(target_folder_blocks_install(&file_target));
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn staging_guard_preserves_partial_files_until_success() {
    let root = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-staging-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let game = root.join("Game");
    let staged = game.join(".DepotDownloader").join("staging");
    std::fs::create_dir_all(&staged).unwrap();
    std::fs::write(staged.join("partial.bin"), b"partial").unwrap();

    drop(StagingGuard::new(&game));
    assert!(staged.join("partial.bin").is_file());

    StagingGuard::new(&game).finish();
    assert!(!game.join(".DepotDownloader").exists());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn update_work_plan_counts_only_changed_files() {
    let mut same_old = ManifestFile::new("data\\base.pak".into(), 1_000);
    same_old.sha_content = Some([1u8; 20]);
    let same_new = same_old.clone();
    let mut changed_old = ManifestFile::new("TheDivision2.exe".into(), 500);
    changed_old.sha_content = Some([2u8; 20]);
    let mut changed_new = ManifestFile::new("TheDivision2.exe".into(), 600);
    changed_new.sha_content = Some([3u8; 20]);
    let added = ManifestFile::new("patch\\new.bin".into(), 40);
    let old = DepotManifest::new(vec![same_old, changed_old]);
    let new = DepotManifest::new(vec![same_new, changed_new, added]);

    let (work, total) = depot_work_files(&new, Some(&old));
    assert_eq!(total, 640);
    assert_eq!(work.len(), 2);
    assert_eq!(work.get("TheDivision2.exe"), Some(&600));
    assert_eq!(work.get("patch\\new.bin"), Some(&40));
    assert!(!work.contains_key("data\\base.pak"));

    // Without an old manifest every file is planned so verification skips
    // still advance progress instead of leaving it stuck at zero.
    let (all, total_all) = depot_work_files(&new, None);
    assert_eq!(all.len(), 3);
    assert_eq!(total_all, 1_640);
}

#[test]
fn update_download_estimate_counts_only_new_chunks() {
    use steamroom::depot::manifest::ManifestChunk;

    let same_old = ManifestFile::new("data\\base.pak".into(), 100);
    let same_new = same_old.clone();

    let chunk = |id: u8, uncompressed: u32, compressed: Option<u32>| {
        let mut value = ManifestChunk::new(ChunkId([id; 20]), 0, uncompressed);
        value.compressed_size = compressed;
        value
    };
    let mut changed_old = ManifestFile::new("TheDivision2.exe".into(), 300);
    changed_old.chunks = vec![chunk(1, 100, Some(40)), chunk(2, 200, Some(90))];
    let mut changed_new = ManifestFile::new("TheDivision2.exe".into(), 250);
    changed_new.chunks = vec![chunk(1, 100, Some(40)), chunk(3, 150, Some(60))];
    let mut added = ManifestFile::new("patch\\new.bin".into(), 70);
    added.chunks = vec![chunk(4, 70, None)];

    let old = DepotManifest::new(vec![same_old, changed_old]);
    let new = DepotManifest::new(vec![same_new, changed_new, added]);
    // Chunk 1 is copied from the old install; chunk 3 (compressed 60) and the
    // added file's chunk (fallback to its 70-byte uncompressed size) are new.
    assert_eq!(depot_update_download_bytes(&new, &old), 130);
}

#[test]
fn chunk_progress_advances_before_a_file_completes() {
    let mut work = HashMap::new();
    work.insert("big.pak".to_string(), 200);
    let mut progress = DepotProgressTracker::new(2, work, None);
    progress.apply(&DownloadEvent::FileStarted {
        filename: "big.pak".into(),
    });
    progress.apply(&DownloadEvent::ChunkCompleted { bytes: 100 });
    progress.apply(&DownloadEvent::ChunkCompleted { bytes: 50 });
    assert_eq!(progress.done_bytes(), 150);
    progress.apply(&DownloadEvent::FileCompleted {
        filename: "big.pak".into(),
    });
    progress.apply(&DownloadEvent::DepotProgress {
        completed_bytes: 200,
        total_bytes: 500,
    });
    assert_eq!(progress.done_bytes(), 200);
    assert_eq!(progress.local_files, 1);
    assert_eq!(progress.total_files, 3);
    assert_eq!(progress.file, "big.pak");
}

#[test]
fn update_progress_ignores_unchanged_files_and_full_depot_totals() {
    let mut work = HashMap::new();
    work.insert("TheDivision2.exe".to_string(), 150);
    let mut progress = DepotProgressTracker::new(0, work, None);
    progress.apply(&DownloadEvent::FileSkipped {
        filename: "big\\base.pak".into(),
    });
    assert_eq!(progress.done_bytes(), 0);

    progress.apply(&DownloadEvent::FileStarted {
        filename: "TheDivision2.exe".into(),
    });
    progress.apply(&DownloadEvent::ChunkCompleted { bytes: 100 });
    assert_eq!(progress.done_bytes(), 100);
    progress.apply(&DownloadEvent::FileCompleted {
        filename: "TheDivision2.exe".into(),
    });
    assert_eq!(progress.done_bytes(), 150);

    // steamroom's DepotProgress still reports the whole manifest's bytes; it
    // must not jump a small update to the full install size.
    progress.apply(&DownloadEvent::DepotProgress {
        completed_bytes: 99_000,
        total_bytes: 100_000,
    });
    assert_eq!(progress.done_bytes(), 150);
    assert_eq!(progress.local_files, 1);
}

#[test]
fn update_progress_counts_a_planned_file_already_current_on_disk() {
    let mut work = HashMap::new();
    work.insert("patch.bin".to_string(), 80);
    let mut progress = DepotProgressTracker::new(0, work, None);
    progress.apply(&DownloadEvent::FileSkipped {
        filename: "patch.bin".into(),
    });
    assert_eq!(progress.done_bytes(), 80);
    assert_eq!(progress.local_files, 1);
}

#[test]
fn user_config_files_are_preserved_only_until_a_versioned_change_arrives() {
    let root = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-userconfig-job-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let game = root.join("Game");
    std::fs::create_dir_all(&game).unwrap();
    std::fs::write(game.join("user.ini"), b"user edit").unwrap();
    std::fs::write(game.join("versioned.ini"), b"local edit").unwrap();
    std::fs::write(game.join("stable.ini"), b"local edit").unwrap();

    let mut user = ManifestFile::new("user.ini".into(), 30);
    user.flags = DepotFileFlags::USER_CONFIG.bits();
    user.sha_content = Some([9u8; 20]);
    let mut versioned = ManifestFile::new("versioned.ini".into(), 40);
    versioned.flags = DepotFileFlags::VERSIONED_USER_CONFIG.bits();
    versioned.sha_content = Some([2u8; 20]);
    let mut stable = ManifestFile::new("stable.ini".into(), 20);
    stable.flags = DepotFileFlags::VERSIONED_USER_CONFIG.bits();
    stable.sha_content = Some([1u8; 20]);
    let mut old_versioned = versioned.clone();
    old_versioned.size = 20;
    old_versioned.sha_content = Some([1u8; 20]);
    let new = DepotManifest::new(vec![user.clone(), versioned, stable.clone()]);
    let old = DepotManifest::new(vec![user.clone(), old_versioned, stable]);

    let job = job_manifest(&new, Some(&old), &game, true);
    let names: Vec<&str> = job
        .files
        .iter()
        .map(|file| file.filename.as_str())
        .collect();
    assert_eq!(names, ["versioned.ini"]);
    assert_eq!(job_manifest(&new, Some(&old), &game, false).files.len(), 3);
    assert_eq!(depot_update_download_bytes(&new, &old), 0);

    // A default that is not on disk yet is still installed.
    std::fs::remove_file(game.join("user.ini")).unwrap();
    let fresh = job_manifest(&new, Some(&old), &game, true);
    let names: Vec<&str> = fresh
        .files
        .iter()
        .map(|file| file.filename.as_str())
        .collect();
    assert_eq!(names, ["user.ini", "versioned.ini"]);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn disk_update_plan_reuses_matching_chunks_and_skips_unchanged_files() {
    use sha1::{Digest, Sha1};
    use steamroom::depot::manifest::ManifestChunk;

    fn sha1_bytes(data: &[u8]) -> [u8; 20] {
        let mut hasher = Sha1::new();
        hasher.update(data);
        hasher.finalize().into()
    }
    let chunk = |data: &[u8]| {
        ManifestChunk::new(ChunkId(sha1_bytes(data)), 0, data.len() as u32)
    };

    let root = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-disk-plan-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let game = root.join("Game");
    std::fs::create_dir_all(&game).unwrap();
    std::fs::write(game.join("same.bin"), b"helloworld").unwrap();
    std::fs::write(game.join("changed.bin"), b"AAAAAAAAAA").unwrap();

    let mut same = ManifestFile::new("same.bin".into(), 10);
    same.sha_content = Some(sha1_bytes(b"helloworld"));
    same.chunks = vec![chunk(b"hello"), chunk(b"world")];

    let mut changed = ManifestFile::new("changed.bin".into(), 10);
    changed.sha_content = Some(sha1_bytes(b"AAAAABBBBB"));
    changed.chunks = vec![chunk(b"AAAAA"), chunk(b"BBBBB")];

    let mut added = ManifestFile::new("new.bin".into(), 3);
    added.sha_content = Some(sha1_bytes(b"XYZ"));
    added.chunks = vec![chunk(b"XYZ")];

    let manifest = DepotManifest::new(vec![same, changed, added]);
    let plan =
        depot_disk_update_plan_sync(&manifest, &game, &CancelToken::new()).unwrap();
    assert_eq!(plan.total_bytes, 8);
    assert_eq!(plan.work.get("changed.bin"), Some(&5));
    assert_eq!(plan.work.get("new.bin"), Some(&3));
    assert!(!plan.work.contains_key("same.bin"));
    assert_eq!(plan.chunk_sizes.get(&sha1_bytes(b"BBBBB")), Some(&5));
    assert_eq!(plan.chunk_sizes.get(&sha1_bytes(b"XYZ")), Some(&3));
    assert!(!plan.chunk_sizes.contains_key(&sha1_bytes(b"AAAAA")));
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn update_progress_charges_only_new_chunks_in_a_huge_changed_file() {
    use steamroom::depot::manifest::ManifestChunk;

    let chunk = |id: u8, size: u32| ManifestChunk::new(ChunkId([id; 20]), 0, size);
    let mut old_file = ManifestFile::new("data\\world.pak".into(), 300);
    old_file.chunks = vec![chunk(1, 100), chunk(2, 200)];
    let mut new_file = ManifestFile::new("data\\world.pak".into(), 350);
    new_file.chunks = vec![chunk(1, 100), chunk(2, 200), chunk(3, 50)];
    let old = DepotManifest::new(vec![old_file]);
    let new = DepotManifest::new(vec![new_file]);

    let plan = depot_update_plan(&new, &old);
    assert_eq!(plan.total_bytes, 50);
    assert_eq!(plan.work.get("data\\world.pak"), Some(&50));
    assert_eq!(plan.work.len(), 1);
    assert!(!plan.chunk_sizes.contains_key(&[1u8; 20]));
    assert_eq!(plan.chunk_sizes.get(&[3u8; 20]), Some(&50));

    let meter = ChunkProgressMeter::new(plan.chunk_sizes);
    let mut progress = DepotProgressTracker::new(0, plan.work, Some(meter.clone()));
    progress.apply(&DownloadEvent::FileStarted {
        filename: "data\\world.pak".into(),
    });
    meter.add(&ChunkId([3; 20]), 9_999);
    assert_eq!(progress.done_bytes(), 50);
    progress.apply(&DownloadEvent::FileCompleted {
        filename: "data\\world.pak".into(),
    });
    assert_eq!(progress.done_bytes(), 50);
    assert_eq!(progress.local_files, 1);
    assert_eq!(progress.total_files, 1);
}

#[test]
fn update_plan_meters_compressed_chunk_bytes_like_the_dialog_estimate() {
    use steamroom::depot::manifest::ManifestChunk;

    let chunk = |id: u8, uncompressed: u32, compressed: Option<u32>| {
        let mut value = ManifestChunk::new(ChunkId([id; 20]), 0, uncompressed);
        value.compressed_size = compressed;
        value
    };
    let mut old_file = ManifestFile::new("data\\world.pak".into(), 300);
    old_file.chunks = vec![chunk(1, 100, Some(40)), chunk(2, 200, Some(90))];
    let mut new_file = ManifestFile::new("data\\world.pak".into(), 350);
    new_file.chunks = vec![
        chunk(1, 100, Some(40)),
        chunk(2, 200, Some(90)),
        chunk(3, 50, Some(20)),
    ];
    let old = DepotManifest::new(vec![old_file]);
    let new = DepotManifest::new(vec![new_file]);
    let plan = depot_update_plan(&new, &old);
    assert_eq!(plan.total_bytes, 20);
    assert_eq!(plan.total_bytes, depot_update_download_bytes(&new, &old));
}

#[test]
fn recorded_files_are_used_when_the_old_manifest_is_gone() {
    let record = crate::steam::direct::library::SteamDirectRecord {
        app_id: "480".into(),
        name: "Spacewar".into(),
        install_dir: "Spacewar".into(),
        library_path: "/steam".into(),
        build_id: "1".into(),
        language: "english".into(),
        depots: vec![crate::steam::direct::library::DepotRecord {
            depot_id: "481".into(),
            manifest_id: "2".into(),
            size_bytes: 10,
            files: vec!["old.bin".into(), "data/removed.bin".into()],
        }],
        depot_keys: std::collections::BTreeMap::new(),
        installed_at: 1,
    };
    assert_eq!(
        recorded_old_files(Some(&record), "481"),
        Some(vec!["old.bin".into(), "data/removed.bin".into()])
    );
    assert_eq!(recorded_old_files(Some(&record), "999"), None);
    assert_eq!(recorded_old_files(None, "481"), None);
}

#[test]
fn recorded_old_files_remove_paths_missing_from_the_new_manifest() {
    let root =
        std::env::temp_dir().join(format!("efxlve-steam-direct-prune-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let game = root.join("Game");
    std::fs::create_dir_all(game.join("data")).unwrap();
    std::fs::create_dir_all(game.join("keep")).unwrap();
    std::fs::write(game.join("stale.bin"), b"stale").unwrap();
    std::fs::write(game.join("data").join("removed.bin"), b"stale").unwrap();
    std::fs::write(game.join("keep").join("kept.bin"), b"keep").unwrap();
    std::fs::write(game.join("current.bin"), b"current").unwrap();

    std::fs::create_dir_all(game.join("moved")).unwrap();
    std::fs::write(game.join("moved").join("from-b.bin"), b"moved").unwrap();
    let old = vec![
        "stale.bin".to_string(),
        "data/removed.bin".to_string(),
        "data".to_string(),
        "keep/kept.bin".to_string(),
        "current.bin".to_string(),
        "moved/from-b.bin".to_string(),
        "../outside.bin".to_string(),
    ];
    let new: HashSet<String> = ["keep/kept.bin", "current.bin", "moved/from-b.bin"]
        .iter()
        .map(|value| value.to_string())
        .collect();
    let removed = prune_stale_files(&game, &old, &new);
    assert_eq!(removed, 3);
    assert!(!game.join("stale.bin").exists());
    assert!(!game.join("data").join("removed.bin").exists());
    assert!(!game.join("data").exists());
    assert!(game.join("keep").join("kept.bin").exists());
    assert!(game.join("current.bin").exists());
    // A file that moved from another depot's old manifest to this depot's
    // new manifest is not stale.
    assert!(game.join("moved").join("from-b.bin").exists());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn stale_realm_depots_are_flagged_for_cleanup() {
    use crate::steam::direct::plan::{AppDetails, DepotConfigInfo, DepotInfo};
    let depot = |id: u32, realm: Option<&str>| DepotInfo {
        id,
        name: None,
        config: DepotConfigInfo {
            realm: realm.map(str::to_string),
            ..Default::default()
        },
        depot_from_app: None,
        shared_install: false,
        dlc_app_id: None,
        optional: false,
        system_defined: false,
        manifests: Vec::new(),
    };
    let details = AppDetails {
        app_id: 431960,
        name: "Wallpaper Engine".into(),
        app_type: "application".into(),
        install_dir: "wallpaper_engine".into(),
        depots: vec![
            depot(431961, None),
            depot(431966, Some("steamchina")),
            depot(431968, Some("steamglobal")),
        ],
        branches: Vec::new(),
        dlc_ids: Vec::new(),
    };
    let acf = |depots: &[&str]| crate::steam::direct::library::AcfInfo {
        path: PathBuf::new(),
        steamapps: PathBuf::new(),
        library_root: PathBuf::new(),
        app_id: "431960".into(),
        name: "Wallpaper Engine".into(),
        install_dir: "wallpaper_engine".into(),
        build_id: "27537750".into(),
        state_flags: 4,
        size_on_disk: 0,
        last_owner: String::new(),
        last_played: 0,
        language: "english".into(),
        beta_key: String::new(),
        auto_update_behavior: "0".into(),
        allow_other_downloads: "0".into(),
        compat_tool: String::new(),
        depots: depots
            .iter()
            .map(|id| crate::steam::direct::library::AcfDepot {
                depot_id: (*id).into(),
                manifest_id: "1".into(),
                size: 1,
            })
            .collect(),
        shared_depots: Vec::new(),
    };

    // The Steam China depot an older launcher build installed is stale; the
    // global depot stays.
    assert_eq!(
        stale_realm_depots(&details, &acf(&["431961", "431966"])),
        vec!["431966".to_string()]
    );
    assert_eq!(
        stale_realm_depots(&details, &acf(&["431961", "431966", "431968"])),
        vec!["431966".to_string()]
    );
    // A clean global install has nothing to clean up.
    assert!(stale_realm_depots(&details, &acf(&["431961", "431968"])).is_empty());
}

#[test]
fn dropped_realm_depot_marks_overlapping_kept_depots_for_reverification() {
    let manifest = DepotManifest::new(vec![
        ManifestFile::new("locale\\ui_en-us.json".into(), 10),
        ManifestFile::new("wallpaper32.exe".into(), 20),
    ]);
    let prepared_depot = |changed: bool| PreparedDepot {
        depot_id: 431961,
        manifest_id: 1,
        manifest: manifest.clone(),
        key: DepotKey([0u8; 32]),
        old_manifest: None,
        changed,
    };
    let mut prepared = vec![prepared_depot(false)];
    let mut dropped = HashSet::new();
    dropped.insert(path_compare_key("locale/ui_en-us.json"));
    mark_realm_overlap(&mut prepared, &dropped);
    assert!(prepared[0].changed);

    // A dropped depot whose files do not overlap leaves the kept depot alone.
    let mut prepared = vec![prepared_depot(false)];
    let mut dropped = HashSet::new();
    dropped.insert(path_compare_key("sc.flag"));
    mark_realm_overlap(&mut prepared, &dropped);
    assert!(!prepared[0].changed);
}

#[test]
fn stale_prune_keeps_a_file_renamed_only_by_case() {
    let root = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-prune-case-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let game = root.join("Game");
    std::fs::create_dir_all(game.join("data")).unwrap();
    std::fs::write(game.join("data").join("foo.dll"), b"new").unwrap();
    let old = vec!["Data/Foo.dll".to_string()];
    let new: HashSet<String> = ["data/foo.dll"]
        .iter()
        .map(|value| value.to_string())
        .collect();
    let removed = prune_stale_files(&game, &old, &new);
    assert_eq!(removed, 0);
    assert!(game.join("data").join("foo.dll").is_file());
    let _ = std::fs::remove_dir_all(root);
}
