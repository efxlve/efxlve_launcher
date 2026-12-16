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
fn foreign_target_folders_block_a_fresh_install_but_staging_is_resumable() {
    let root = std::env::temp_dir().join(format!(
        "efxlve-steam-direct-target-guard-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let game = root.join("Game");
    assert!(!target_folder_has_foreign_files(&game));

    std::fs::create_dir_all(&game).unwrap();
    assert!(!target_folder_has_foreign_files(&game));
    std::fs::write(game.join("other.exe"), b"existing").unwrap();
    assert!(target_folder_has_foreign_files(&game));

    std::fs::create_dir_all(game.join(".DepotDownloader").join("staging")).unwrap();
    assert!(!target_folder_has_foreign_files(&game));

    let file_target = root.join("GameFile");
    std::fs::write(&file_target, b"not a folder").unwrap();
    assert!(target_folder_has_foreign_files(&file_target));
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
fn chunk_progress_advances_before_a_file_completes() {
    let mut progress = DepotProgressTracker::new(2, 4);
    progress.apply(
        &DownloadEvent::DownloadStarted {
            total_bytes: 500,
            total_files: 4,
        },
        2,
    );
    progress.apply(
        &DownloadEvent::FileStarted {
            filename: "big.pak".into(),
        },
        2,
    );
    progress.apply(&DownloadEvent::ChunkCompleted { bytes: 100 }, 2);
    progress.apply(&DownloadEvent::ChunkCompleted { bytes: 50 }, 2);
    assert_eq!(progress.done_bytes(), 150);
    progress.apply(
        &DownloadEvent::FileCompleted {
            filename: "big.pak".into(),
        },
        2,
    );
    progress.apply(
        &DownloadEvent::DepotProgress {
            completed_bytes: 200,
            total_bytes: 500,
        },
        2,
    );
    assert_eq!(progress.done_bytes(), 200);
    assert_eq!(progress.local_files, 1);
    assert_eq!(progress.total_files, 6);
    assert_eq!(progress.file, "big.pak");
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
