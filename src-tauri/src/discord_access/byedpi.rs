//! ByeDPI helper download, checksum pinning and relay process lifecycle.

use std::path::Path;

/// ByeDPI release fetched on demand when the setting is enabled. The
/// archive and the extracted executable are both pinned by SHA-256.
const BYEDPI_VERSION: &str = "v0.17.3";
const BYEDPI_ZIP_NAME: &str = "byedpi-17.3-x86_64-w64.zip";
pub(super) const BYEDPI_ZIP_SHA256: &str = "70d2c94147193cb915f9c6eb5144b8d404dacbcfa90bda2383b6b211afafa456";
pub(super) const CIADPI_SHA256: &str = "eb53ceeeb981cc6735ac24bb1e51e725280b86630e80fdf19ddc4ee4a5b54ef4";
const BYEDPI_DOWNLOAD_LIMIT: usize = 2 * 1024 * 1024;

/// An ephemeral port on 127.0.0.1 for a loopback listener.
pub(crate) fn free_loopback_port() -> Result<u16, String> {
    let listener =
        std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(|error| error.to_string())?;
    listener
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|error| error.to_string())
}

pub(super) fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

fn ciadpi_hash_matches(bytes: &[u8]) -> bool {
    sha256_hex(bytes).eq_ignore_ascii_case(CIADPI_SHA256)
}

pub(super) fn verify_installed_ciadpi(exe_path: &Path) -> Result<(), String> {
    let bytes = std::fs::read(exe_path)
        .map_err(|_| super::translated_error("settings.discordAccessNeedRepair", None))?;
    if !ciadpi_hash_matches(&bytes) {
        return Err(super::translated_error("settings.discordAccessNeedRepair", None));
    }
    Ok(())
}

pub(super) fn extract_ciadpi_from_zip(bytes: &[u8]) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let archive_error = |detail: String| {
        super::translated_error("settings.discordAccessErrArchive", Some(&detail))
    };
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|error| archive_error(format!("archive is unreadable: {error}")))?;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| archive_error(format!("archive entry is unreadable: {error}")))?;
        let name = entry.name().replace('\\', "/");
        let file_name = name.rsplit('/').next().unwrap_or("");
        if !file_name.eq_ignore_ascii_case("ciadpi.exe") {
            continue;
        }
        if entry.size() as usize > BYEDPI_DOWNLOAD_LIMIT {
            return Err(archive_error("executable is too large".to_string()));
        }
        let mut out = Vec::with_capacity(entry.size() as usize);
        entry
            .read_to_end(&mut out)
            .map_err(|error| archive_error(format!("reading executable: {error}")))?;
        if out.len() > BYEDPI_DOWNLOAD_LIMIT {
            return Err(archive_error("executable is too large".to_string()));
        }
        return Ok(out);
    }
    Err(archive_error("archive does not contain ciadpi.exe".to_string()))
}

#[cfg(windows)]
mod imp {
    use super::super::{pac, relay};
    use super::super::{discord_access_status, translated_error, ACTIVE, STARTUP_ERROR};
    use super::{
        ciadpi_hash_matches, extract_ciadpi_from_zip, free_loopback_port, sha256_hex,
        verify_installed_ciadpi, BYEDPI_DOWNLOAD_LIMIT, BYEDPI_VERSION, BYEDPI_ZIP_NAME,
        BYEDPI_ZIP_SHA256,
    };
    use std::io;
    use std::net::{SocketAddr, TcpStream as StdTcpStream, TcpListener as StdTcpListener};
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use tauri::Manager;
    use tokio::net::TcpListener;

    const CIADPI_LICENSE: &str = include_str!("../../assets/byedpi/LICENSE");
    static DOWNLOAD_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    /// ByeDPI desync parameters proven for Discord behind Turkish ISPs: split
    /// and reorder the first TLS/HTTP packet, with `--auto=torst` trying the
    /// listed group after a reset or timeout trigger.
    const CIADPI_ARGS: &[&str] = &[
        "--split",
        "1",
        "--disorder",
        "3+s",
        "--mod-http=h,d",
        "--auto=torst",
        "--tlsrec",
        "1+s",
    ];
    static CHILD: Mutex<Option<Child>> = Mutex::new(None);
    static PID_FILE: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);

    pub(crate) fn start(app: &tauri::AppHandle) -> Result<(std::path::PathBuf, u16), String> {
        let start_error =
            |detail: String| translated_error("settings.discordAccessErrStart", Some(&detail));
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|error| start_error(format!("data folder: {error}")))?
            .join("discord-access");
        std::fs::create_dir_all(&dir)
            .map_err(|error| start_error(format!("create {}: {error}", dir.display())))?;
        let exe_path = dir.join("ciadpi.exe");
        write_license_file(&dir);
        verify_installed_ciadpi(&exe_path)?;
    
        let byedpi_port = free_loopback_port().map_err(&start_error)?;
        spawn_ciadpi(&exe_path, byedpi_port).map_err(&start_error)?;
    
        let started = (|| -> Result<(), String> {
            wait_for_port(byedpi_port, Duration::from_secs(3)).map_err(&start_error)?;
    
            let relay_listener = StdTcpListener::bind(("127.0.0.1", 0))
                .map_err(|error| start_error(format!("relay bind: {error}")))?;
            let relay_port = relay_listener
                .local_addr()
                .map_err(|error| start_error(format!("relay addr: {error}")))?
                .port();
            relay_listener
                .set_nonblocking(true)
                .map_err(|error| start_error(format!("relay nonblocking: {error}")))?;
    
            let pac_listener = StdTcpListener::bind(("127.0.0.1", 0))
                .map_err(|error| start_error(format!("PAC bind: {error}")))?;
            let pac_port = pac_listener
                .local_addr()
                .map_err(|error| start_error(format!("PAC addr: {error}")))?
                .port();
            pac_listener
                .set_nonblocking(true)
                .map_err(|error| start_error(format!("PAC nonblocking: {error}")))?;
    
            // Publish the PAC argument before spawning the relay/PAC tasks so
            // no task starts while the process environment is being mutated.
            let existing = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").ok();
            std::env::set_var(
                "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                pac::with_pac_arg(existing.as_deref(), pac_port),
            );
    
            tauri::async_runtime::spawn(async move {
                match TcpListener::from_std(relay_listener) {
                    Ok(listener) => relay::serve_relay(listener, byedpi_port).await,
                    Err(error) => crate::perf::write_line_global(&format!(
                        "discord-access: relay listener failed: {error}"
                    )),
                }
            });
            tauri::async_runtime::spawn(async move {
                match TcpListener::from_std(pac_listener) {
                    Ok(listener) => pac::serve_pac(listener, relay_port).await,
                    Err(error) => crate::perf::write_line_global(&format!(
                        "discord-access: PAC listener failed: {error}"
                    )),
                }
            });
    
            crate::perf::write_line_global(&format!(
                "boot: discord access relay active (byedpi 127.0.0.1:{byedpi_port}, relay 127.0.0.1:{relay_port}, pac 127.0.0.1:{pac_port})"
            ));
            Ok(())
        })();

        if let Err(error) = started {
            shutdown();
            return Err(error);
        }
        Ok((exe_path, byedpi_port))
    }

    fn kill_current_child() {
        if let Ok(mut slot) = CHILD.lock() {
            if let Some(mut child) = slot.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Ok(mut slot) = PID_FILE.lock() {
            if let Some(path) = slot.take() {
                let _ = std::fs::remove_file(path);
            }
        }
    }

    pub(crate) fn shutdown() {
        ACTIVE.store(false, std::sync::atomic::Ordering::SeqCst);
        kill_current_child();
    }

    /// Watches the relay process after startup. If ByeDPI exits on its own
    /// (antivirus, crash), it is restarted on the same loopback port up to a
    /// small fixed number of times; only when every attempt fails does the
    /// status drop to inactive with an error. Status changes are emitted so an
    /// open Settings page reflects them without a manual refresh.
    pub(crate) fn spawn_monitor(app: tauri::AppHandle, exe_path: std::path::PathBuf, byedpi_port: u16) {
        use std::sync::atomic::Ordering;
        use tauri::Emitter;
        const MAX_RESTARTS: u32 = 2;
        tauri::async_runtime::spawn(async move {
            let mut restarts: u32 = 0;
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                if !ACTIVE.load(Ordering::SeqCst) {
                    break;
                }
                let exit = match CHILD.lock() {
                    Ok(mut slot) => match slot.as_mut() {
                        Some(child) => match child.try_wait() {
                            Ok(Some(status)) => Some(status.to_string()),
                            Ok(None) => None,
                            Err(error) => Some(format!("status error: {error}")),
                        },
                        None => Some("process handle missing".to_string()),
                    },
                    Err(_) => None,
                };
                let Some(reason) = exit else { continue };
                // Reap the dead process before a replacement takes its port.
                kill_current_child();
                if !ACTIVE.load(Ordering::SeqCst) {
                    break;
                }
                crate::perf::write_line_global(&format!(
                    "discord-access: ByeDPI exited unexpectedly: {reason}"
                ));
                let mut recovered = false;
                let mut last_error = reason;
                while restarts < MAX_RESTARTS {
                    // Give a transient port release or antivirus scan a moment
                    // to settle before spending the next restart attempt.
                    if restarts > 0 {
                        tokio::time::sleep(Duration::from_millis(500)).await;
                    }
                    restarts += 1;
                    let exe_for_spawn = exe_path.clone();
                    let attempt = tokio::task::spawn_blocking(move || -> Result<(), String> {
                        if !ACTIVE.load(Ordering::SeqCst) {
                            return Err("launcher is shutting down".to_string());
                        }
                        spawn_ciadpi(&exe_for_spawn, byedpi_port)?;
                        wait_for_port(byedpi_port, Duration::from_secs(3))
                    })
                    .await
                    .unwrap_or_else(|error| Err(format!("restart task failed: {error}")));
                    match attempt {
                        Ok(()) => {
                            recovered = true;
                            break;
                        }
                        Err(error) => {
                            crate::perf::write_line_global(&format!(
                                "discord-access: ByeDPI restart attempt {restarts}/{MAX_RESTARTS} failed: {error}"
                            ));
                            last_error = error;
                            kill_current_child();
                        }
                    }
                }
                if recovered {
                    if !ACTIVE.load(Ordering::SeqCst) {
                        // Shutdown raced the restart; do not leave a new child behind.
                        kill_current_child();
                        break;
                    }
                    if let Ok(mut slot) = STARTUP_ERROR.lock() {
                        *slot = None;
                    }
                    crate::perf::write_line_global(&format!(
                        "discord-access: ByeDPI restarted (attempt {restarts}/{MAX_RESTARTS})"
                    ));
                    let _ = app.emit("discord-access-status", discord_access_status(app.clone()));
                    continue;
                }
                ACTIVE.store(false, Ordering::SeqCst);
                let stopped = translated_error(
                    "settings.discordAccessErrStopped",
                    Some(&last_error),
                );
                if let Ok(mut slot) = STARTUP_ERROR.lock() {
                    *slot = Some(stopped);
                }
                crate::perf::write_line_global(&format!(
                    "discord-access: relay stopped after {MAX_RESTARTS} restart attempts: {last_error}"
                ));
                let _ = app.emit("discord-access-status", discord_access_status(app.clone()));
                break;
            }
        });
    }

    /// Kills the relay process an earlier run left behind (crash, updater exit,
    /// dev reload) before deciding whether this run starts a new one.
    pub(crate) fn cleanup_stale(app: &tauri::AppHandle) {
        if let Ok(dir) = app.path().app_data_dir() {
            kill_stale(&dir.join("discord-access").join("ciadpi.exe"));
        }
    }

    /// Stops a `ciadpi.exe` left by an earlier run. Only the PID recorded by our
    /// own launch is inspected, so a cold start with the feature unused does no
    /// process scan, and other tools' ByeDPI processes are never touched.
    fn kill_stale(exe_path: &Path) {
        if !exe_path.exists() {
            return;
        }
        let pid_path = exe_path.with_file_name("ciadpi.pid");
        let Ok(text) = std::fs::read_to_string(&pid_path) else {
            return;
        };
        let Ok(pid) = text.trim().parse::<u32>() else {
            let _ = std::fs::remove_file(&pid_path);
            return;
        };
        let target = exe_path.to_string_lossy().to_ascii_lowercase();
        let pid = sysinfo::Pid::from_u32(pid);
        let mut system = sysinfo::System::new();
        system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
        if let Some(process) = system.process(pid) {
            let matches = process
                .exe()
                .map(|exe| exe.to_string_lossy().to_ascii_lowercase() == target)
                .unwrap_or(false);
            if matches {
                let _ = process.kill();
            }
        }
        let _ = std::fs::remove_file(&pid_path);
    }

    fn write_license_file(dir: &Path) {
        let license_path = dir.join("LICENSE-byedpi.txt");
        if std::fs::read_to_string(&license_path).ok().as_deref() != Some(CIADPI_LICENSE) {
            let _ = std::fs::write(&license_path, CIADPI_LICENSE);
        }
    }

    fn install_ciadpi(dir: &Path, exe_path: &Path, bytes: &[u8]) -> Result<(), String> {
        let install_error = |detail: String| {
            translated_error("settings.discordAccessErrInstall", Some(&detail))
        };
        // Unique staging file per attempt so two callers (or a stale process)
        // can never share the same temporary path.
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        let tmp = dir.join(format!("ciadpi.exe.download.{}.{stamp}", std::process::id()));
        std::fs::write(&tmp, bytes)
            .map_err(|error| install_error(format!("write staging file: {error}")))?;
        let mut last_error = String::new();
        for _ in 0..10 {
            if std::fs::rename(&tmp, exe_path).is_ok() {
                return Ok(());
            }
            let _ = std::fs::remove_file(exe_path);
            if std::fs::rename(&tmp, exe_path).is_ok() {
                return Ok(());
            }
            last_error = io::Error::last_os_error().to_string();
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = std::fs::remove_file(&tmp);
        Err(install_error(last_error))
    }

    /// Downloads the pinned ByeDPI release archive, verifies its SHA-256,
    /// extracts `ciadpi.exe`, verifies the executable's own SHA-256 and stores
    /// it in the app data folder. Nothing executable ships inside the launcher.
    pub(crate) async fn ensure_ciadpi(app: &tauri::AppHandle) -> Result<(), String> {
        let _download = DOWNLOAD_LOCK.lock().await;
        let download_error = |detail: String| {
            translated_error("settings.discordAccessErrDownload", Some(&detail))
        };
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|error| {
                translated_error(
                    "settings.discordAccessErrInstall",
                    Some(&format!("data folder: {error}")),
                )
            })?
            .join("discord-access");
        std::fs::create_dir_all(&dir).map_err(|error| {
            translated_error(
                "settings.discordAccessErrInstall",
                Some(&format!("create {}: {error}", dir.display())),
            )
        })?;
        let exe_path = dir.join("ciadpi.exe");
        write_license_file(&dir);
        if let Ok(bytes) = std::fs::read(&exe_path) {
            if ciadpi_hash_matches(&bytes) {
                return Ok(());
            }
        }
        let url = format!(
            "https://github.com/hufrea/byedpi/releases/download/{BYEDPI_VERSION}/{BYEDPI_ZIP_NAME}"
        );
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|error| download_error(format!("client: {error}")))?;
        let mut response = client
            .get(&url)
            .send()
            .await
            .map_err(|error| download_error(error.to_string()))?;
        if !response.status().is_success() {
            return Err(download_error(format!("HTTP {}", response.status())));
        }
        if response
            .content_length()
            .is_some_and(|length| length as usize > BYEDPI_DOWNLOAD_LIMIT)
        {
            return Err(download_error("archive is too large".to_string()));
        }
        let mut bytes: Vec<u8> = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| download_error(error.to_string()))?
        {
            if bytes.len() + chunk.len() > BYEDPI_DOWNLOAD_LIMIT {
                return Err(download_error("archive is too large".to_string()));
            }
            bytes.extend_from_slice(&chunk);
        }
        if !sha256_hex(&bytes).eq_ignore_ascii_case(BYEDPI_ZIP_SHA256) {
            return Err(translated_error("settings.discordAccessErrChecksum", None));
        }
        let exe = extract_ciadpi_from_zip(&bytes)?;
        if !ciadpi_hash_matches(&exe) {
            return Err(translated_error("settings.discordAccessErrChecksum", None));
        }
        let dir_for_install = dir.clone();
        let exe_for_install = exe_path.clone();
        tokio::task::spawn_blocking(move || install_ciadpi(&dir_for_install, &exe_for_install, &exe))
            .await
            .unwrap_or_else(|error| {
                Err(translated_error(
                    "settings.discordAccessErrInstall",
                    Some(&format!("install task failed: {error}")),
                ))
            })
    }

    fn spawn_ciadpi(exe_path: &Path, port: u16) -> Result<(), String> {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // ByeDPI v0.17.3 stops desyncing the first TLS packet when stdout and
        // stderr are the NUL device (`Stdio::null()`); a real file handle (or
        // a pipe) works. Keep its output in a log file next to the binary.
        // Keep a bounded log: start fresh instead of appending forever across
        // every launch of the launcher.
        let log_path = exe_path.with_file_name("ciadpi.log");
        let log = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&log_path)
            .map_err(|error| format!("open {}: {error}", log_path.display()))?;
        let log_err = log
            .try_clone()
            .map_err(|error| format!("clone {} handle: {error}", log_path.display()))?;
        let port_text = port.to_string();
        let mut command = Command::new(exe_path);
        command
            .arg("--ip")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(&port_text)
            .args(CIADPI_ARGS)
            .stdin(Stdio::null())
            .stdout(Stdio::from(log))
            .stderr(Stdio::from(log_err))
            .creation_flags(CREATE_NO_WINDOW);
        let child = command
            .spawn()
            .map_err(|error| format!("start {}: {error}", exe_path.display()))?;
        let pid_path = exe_path.with_file_name("ciadpi.pid");
        let _ = std::fs::write(&pid_path, child.id().to_string());
        if let Ok(mut slot) = PID_FILE.lock() {
            *slot = Some(pid_path);
        }
        if let Ok(mut slot) = CHILD.lock() {
            if let Some(mut old) = slot.take() {
                let _ = old.kill();
                let _ = old.wait();
            }
            *slot = Some(child);
        }
        Ok(())
    }

    /// Waits until ByeDPI accepts connections on its loopback port; an early
    /// exit (antivirus block, missing runtime) fails startup instead of leaving
    /// a dead proxy in the webview configuration.
    fn wait_for_port(port: u16, limit: Duration) -> Result<(), String> {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let deadline = Instant::now() + limit;
        loop {
            if let Ok(mut slot) = CHILD.lock() {
                if let Some(child) = slot.as_mut() {
                    if let Ok(Some(status)) = child.try_wait() {
                        return Err(format!("ByeDPI exited before listening: {status}"));
                    }
                }
            }
            if StdTcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok() {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err("ByeDPI did not start listening".to_string());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

#[cfg(windows)]
pub(super) use imp::{cleanup_stale, ensure_ciadpi, shutdown, spawn_monitor, start};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pinned_byedpi_digests_are_full_sha256_hex() {
        for digest in [BYEDPI_ZIP_SHA256, CIADPI_SHA256] {
            assert_eq!(digest.len(), 64);
            assert!(digest.chars().all(|ch| ch.is_ascii_hexdigit()));
        }
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn release_zip_extraction_finds_ciadpi_and_rejects_others() {
        use std::io::Write;
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        writer.start_file("ciadpi.exe", options).unwrap();
        writer.write_all(b"fake-exe").unwrap();
        writer.start_file("README.txt", options).unwrap();
        writer.write_all(b"readme").unwrap();
        let archive = writer.finish().unwrap().into_inner();
        assert_eq!(extract_ciadpi_from_zip(&archive).unwrap(), b"fake-exe");

        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        writer.start_file("other.exe", options).unwrap();
        writer.write_all(b"other").unwrap();
        let archive = writer.finish().unwrap().into_inner();
        let error = extract_ciadpi_from_zip(&archive).unwrap_err();
        assert!(error.starts_with("@t:settings.discordAccessErrArchive\u{1f}"), "{error}");
    }

    #[test]
    fn installed_ciadpi_must_match_the_pinned_digest() {
        let path = std::env::temp_dir().join(format!(
            "efxlve-ciadpi-test-{}-{}.exe",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let missing = verify_installed_ciadpi(&path).unwrap_err();
        assert_eq!(missing, "@t:settings.discordAccessNeedRepair");
        std::fs::write(&path, b"corrupted").unwrap();
        let corrupted = verify_installed_ciadpi(&path).unwrap_err();
        assert_eq!(corrupted, "@t:settings.discordAccessNeedRepair");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn free_loopback_port_returns_a_usable_ephemeral_port() {
        let port = free_loopback_port().expect("ephemeral port");
        assert!(port > 0);
    }

}
