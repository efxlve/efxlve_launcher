//! legendary auto-download: fetch from GitHub releases if missing, verify with `-V`.
//!
//! Progress is streamed to the frontend via the `legendary-setup` event:
//! `{ state: "downloading" | "ready" | "error", progress, message }`.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use super::{paths, LegendaryError};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SetupEvent {
    state: String,
    progress: Option<u8>,
    message: String,
}

fn emit(app: &AppHandle, state: &str, progress: Option<u8>, message: String) {
    let _ = app.emit(
        "legendary-setup",
        SetupEvent {
            state: state.into(),
            progress,
            message,
        },
    );
}

/// Resolves the version from `legendary -V` output (`legendary version "0.21.1", ...`).
pub async fn binary_version(bin: &Path) -> Result<String, LegendaryError> {
    let mut cmd = tokio::process::Command::new(bin);
    cmd.arg("-V").stdin(std::process::Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    // A user-picked file is arbitrary: an exe that never exits must not block
    // the setup screen or the settings save forever.
    let out = tokio::time::timeout(std::time::Duration::from_secs(20), cmd.output())
        .await
        .map_err(|_| LegendaryError::Timeout)??;
    if !out.status.success() {
        return Err(LegendaryError::DownloadFailed(
            "@t:dl.binaryNotWorking".into(),
        ));
    }
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let mut parts = text.split('"');
    parts.next();
    parts
        .next()
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| LegendaryError::ParseError("@t:dl.versionReadFailed".into()))
}

/// `legendary -V` with a disk cache.
///
/// Spawning the bundled Python runtime just to read a version string costs about
/// 1.6 s here, and the boot path awaited it before it could paint the library. The
/// answer only changes when the binary is replaced, so it is cached in the legendary
/// config dir, keyed by the binary's path, size and mtime.
pub async fn binary_version_cached(bin: &Path) -> Result<String, LegendaryError> {
    let stamp = binary_stamp(bin);
    if let Some((cached_stamp, version)) = read_version_cache() {
        if cached_stamp == stamp {
            return Ok(version);
        }
    }
    let version = binary_version(bin).await?;
    write_version_cache(&stamp, &version);
    Ok(version)
}

/// Identity of a binary file: a replaced binary changes size and/or mtime.
fn binary_stamp(bin: &Path) -> String {
    let meta = std::fs::metadata(bin).ok();
    let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    // Nanoseconds, not seconds: a rebuilt binary can have the same size, and a
    // replacement inside the same second used to keep the old cached version.
    let mtime = meta
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{}|{len}|{mtime}", bin.to_string_lossy())
}

fn version_cache_path() -> PathBuf {
    super::skip::default_config_dir().join("efxlve_binary_version.json")
}

fn read_version_cache() -> Option<(String, String)> {
    let text = std::fs::read_to_string(version_cache_path()).ok()?;
    let val: serde_json::Value = serde_json::from_str(&text).ok()?;
    let stamp = val.get("stamp")?.as_str()?.to_string();
    let version = val.get("version")?.as_str()?.to_string();
    if version.is_empty() {
        return None;
    }
    Some((stamp, version))
}

fn write_version_cache(stamp: &str, version: &str) {
    let body = serde_json::json!({ "stamp": stamp, "version": version });
    if let Ok(text) = serde_json::to_string(&body) {
        let _ = std::fs::write(version_cache_path(), text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The version cache is only valid while the binary is untouched: replacing it
    /// must change the stamp, otherwise a stale version would be served forever.
    #[test]
    fn binary_stamp_tracks_file_identity() {
        let path = std::env::temp_dir().join(format!("efxlve_stamp_test_{}", std::process::id()));
        std::fs::write(&path, b"first").unwrap();
        let first = binary_stamp(&path);
        assert_eq!(
            first,
            binary_stamp(&path),
            "an untouched file keeps its stamp"
        );

        // Same size, replaced a few milliseconds later: the old second-based
        // stamp could not tell these two files apart.
        std::thread::sleep(std::time::Duration::from_millis(10));
        std::fs::write(&path, b"other").unwrap();
        let second = binary_stamp(&path);
        assert_ne!(first, second, "a replaced binary must invalidate the cache");
        assert!(second.contains(&path.to_string_lossy().to_string()));

        let _ = std::fs::remove_file(&path);
        // A missing binary still yields a stamp (the version probe fails on its own).
        assert!(binary_stamp(&path).ends_with("|0|0"));
    }

    #[test]
    fn a_fresh_download_sends_no_range_and_a_part_resumes() {
        assert_eq!(range_header(0), None);
        assert_eq!(range_header(4096).as_deref(), Some("bytes=4096-"));
    }

    #[test]
    fn a_partial_response_adds_the_part_to_the_total() {
        use reqwest::StatusCode;
        assert_eq!(expected_total(StatusCode::OK, Some(100), 0), Some(100));
        assert_eq!(
            expected_total(StatusCode::PARTIAL_CONTENT, Some(60), 40),
            Some(100)
        );
        assert_eq!(expected_total(StatusCode::OK, None, 0), None);
    }

    async fn read_request(socket: &mut tokio::net::TcpStream) -> String {
        use tokio::io::AsyncReadExt;
        let mut buf = Vec::new();
        let mut chunk = [0u8; 1024];
        loop {
            let read = socket.read(&mut chunk).await.unwrap();
            if read == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..read]);
            if buf.windows(4).any(|window| window == b"\r\n\r\n") {
                break;
            }
        }
        String::from_utf8_lossy(&buf).to_string()
    }

    /// A server that promises 256 bytes, sends 100, drops the socket, then
    /// answers the resumed request with the remaining 156 bytes.
    async fn spawn_flaky_server(payload: Vec<u8>) -> (String, tokio::task::JoinHandle<()>) {
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn({
            let payload = payload.clone();
            async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let request = read_request(&mut socket).await;
                assert!(request.starts_with("GET /legendary "), "{request}");
                socket
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 256\r\n\r\n")
                    .await
                    .unwrap();
                socket.write_all(&payload[..100]).await.unwrap();
                socket.shutdown().await.unwrap();

                // The retry must resume at byte 100 instead of starting over.
                let (mut socket, _) = listener.accept().await.unwrap();
                let request = read_request(&mut socket).await;
                assert!(
                    request.to_ascii_lowercase().contains("range: bytes=100-"),
                    "{request}"
                );
                socket
                    .write_all(
                        b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 100-255/256\r\nContent-Length: 156\r\n\r\n",
                    )
                    .await
                    .unwrap();
                socket.write_all(&payload[100..]).await.unwrap();
                socket.shutdown().await.unwrap();
            }
        });
        (format!("http://{addr}/legendary"), server)
    }

    /// A server that serves the whole body in one reply and rejects a range
    /// request, so a resume attempt fails loudly.
    async fn spawn_full_server(payload: Vec<u8>) -> (String, tokio::task::JoinHandle<()>) {
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn({
            let payload = payload.clone();
            async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let request = read_request(&mut socket).await;
                assert!(
                    !request.to_ascii_lowercase().contains("range:"),
                    "a stale part must not be resumed: {request}"
                );
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
                    payload.len()
                );
                socket.write_all(head.as_bytes()).await.unwrap();
                socket.write_all(&payload).await.unwrap();
                socket.shutdown().await.unwrap();
            }
        });
        (format!("http://{addr}/legendary"), server)
    }

    /// End to end against a local server: a body that stops after 100 of 256
    /// bytes must keep those bytes, and the next request must ask for the rest.
    /// This is the path a dropped connection takes on a real download.
    #[tokio::test]
    async fn a_dropped_transfer_resumes_from_the_part_file() {
        let payload: Vec<u8> = (0..256u32).map(|value| (value % 251) as u8).collect();
        let (url, server) = spawn_flaky_server(payload.clone()).await;
        let part = std::env::temp_dir().join(format!("efxlve_resume_{}.part", std::process::id()));
        let _ = std::fs::remove_file(&part);
        let client = http_client().unwrap();

        let first = transfer_once(&client, &url, &part, &mut |_| {}).await;
        assert!(
            matches!(&first, Err(TransferFailure { retryable: true, .. })),
            "a short body must be retryable: {first:?}"
        );
        assert_eq!(tokio::fs::read(&part).await.unwrap().len(), 100);

        transfer_once(&client, &url, &part, &mut |_| {})
            .await
            .expect("the resumed request finishes the file");
        assert_eq!(tokio::fs::read(&part).await.unwrap(), payload);

        server.await.unwrap();
        let _ = tokio::fs::remove_file(&part);
    }

    /// The retry loop is what a player actually depends on: the first drop must
    /// not abort the download, and a finished file must replace the part file.
    #[tokio::test]
    async fn the_retry_loop_finishes_after_a_dropped_connection() {
        let payload: Vec<u8> = (0..256u32).map(|value| (value % 251) as u8).collect();
        let (url, server) = spawn_flaky_server(payload.clone()).await;
        let dir = std::env::temp_dir().join(format!("efxlve_retry_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("legendary.exe");
        let part = dir.join("legendary.exe.part");

        download_asset(&url, &target, &part, "0.21.1", &mut |_| {})
            .await
            .expect("the retry completes the download");
        assert_eq!(tokio::fs::read(&target).await.unwrap(), payload);
        assert!(!part.exists(), "the part file must be renamed, not left behind");

        server.await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A half-downloaded part from another release must never be appended to
    /// the new asset: its bytes belong to a different build.
    #[tokio::test]
    async fn a_part_from_another_release_starts_over() {
        let payload: Vec<u8> = (0..256u32).map(|value| (value % 251) as u8).collect();
        let (url, server) = spawn_full_server(payload.clone()).await;
        let dir = std::env::temp_dir().join(format!("efxlve_stale_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("legendary.exe");
        let part = dir.join("legendary.exe.part");
        std::fs::write(&part, &payload[..100]).unwrap();
        std::fs::write(part.with_extension("tag"), "0.20.0").unwrap();

        download_asset(&url, &target, &part, "0.21.1", &mut |_| {})
            .await
            .expect("a stale part is dropped, then the full file lands");
        assert_eq!(tokio::fs::read(&target).await.unwrap(), payload);
        assert!(!part.with_extension("tag").exists());

        server.await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Follows the `/releases/latest` redirect and returns the tag name.
async fn fetch_latest_tag() -> Result<String, LegendaryError> {
    let client = http_client()?;
    let resp = client
        .get(paths::RELEASES_LATEST_URL)
        .send()
        .await
        .map_err(|e| LegendaryError::DownloadFailed(e.to_string()))?;
    if !resp.status().is_success() {
        return Err(LegendaryError::DownloadFailed(format!(
            "HTTP {}",
            resp.status()
        )));
    }
    let url = resp.url().clone();
    url.path_segments()
        .and_then(|mut s| s.next_back())
        .map(|s| s.to_string())
        .ok_or_else(|| LegendaryError::DownloadFailed("@t:dl.versionNotFound".into()))
}

/// Tag lookup with the same retry budget as the asset download.
async fn latest_tag() -> Result<String, LegendaryError> {
    let mut last = LegendaryError::Timeout;
    for attempt in 0..ATTEMPTS {
        match fetch_latest_tag().await {
            Ok(tag) => return Ok(tag),
            Err(error) => {
                last = error;
                if attempt + 1 < ATTEMPTS {
                    retry_pause(attempt).await;
                }
            }
        }
    }
    Err(last)
}

/// A release download may run for minutes on a slow line; reqwest's `timeout`
/// is a whole-request budget and the old 60 s cap cut a large binary off
/// halfway. Only a stalled connection fails here, and the part file stays for
/// the next attempt.
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Release downloads are idempotent, so a failed attempt is safe to repeat.
const ATTEMPTS: u32 = 3;

fn http_client() -> Result<reqwest::Client, LegendaryError> {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .build()
        .map_err(|e| LegendaryError::DownloadFailed(e.to_string()))
}

async fn retry_pause(attempt: u32) {
    tokio::time::sleep(Duration::from_millis(600 * (u64::from(attempt) + 1))).await;
}

/// `Range` header for resuming a part file. A fresh download sends none.
fn range_header(offset: u64) -> Option<String> {
    (offset > 0).then(|| format!("bytes={offset}-"))
}

/// Final file size implied by a response. A 206 carries only the remaining
/// bytes, so the part already on disk counts towards the total.
fn expected_total(
    status: reqwest::StatusCode,
    content_length: Option<u64>,
    offset: u64,
) -> Option<u64> {
    content_length.map(|len| {
        if status == reqwest::StatusCode::PARTIAL_CONTENT {
            offset + len
        } else {
            len
        }
    })
}

/// A failed transfer. `retryable` keeps the part file and tries again; a fatal
/// answer (404, 403) cannot change on its own.
#[derive(Debug)]
struct TransferFailure {
    error: LegendaryError,
    retryable: bool,
}

impl TransferFailure {
    fn retry(error: LegendaryError) -> Self {
        Self {
            error,
            retryable: true,
        }
    }

    fn fatal(error: LegendaryError) -> Self {
        Self {
            error,
            retryable: false,
        }
    }
}

/// One GET into `part`, resuming whatever the previous attempt left behind.
async fn transfer_once<F: FnMut(u8)>(
    client: &reqwest::Client,
    url: &str,
    part: &Path,
    on_progress: &mut F,
) -> Result<(), TransferFailure> {
    let resume_from = tokio::fs::metadata(part)
        .await
        .map(|meta| meta.len())
        .unwrap_or(0);
    let mut request = client.get(url);
    if let Some(range) = range_header(resume_from) {
        request = request.header(reqwest::header::RANGE, range);
    }
    let mut resp = request
        .send()
        .await
        .map_err(|e| TransferFailure::retry(LegendaryError::DownloadFailed(e.to_string())))?;

    let status = resp.status();
    if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
        // A leftover part that is already as long as the asset; drop it so the
        // next round asks for the whole file.
        let _ = tokio::fs::remove_file(part).await;
        return Err(TransferFailure::retry(LegendaryError::DownloadFailed(
            format!("HTTP {status}"),
        )));
    }
    if !status.is_success() {
        let failure = LegendaryError::DownloadFailed(format!("HTTP {status}"));
        return Err(
            if status.is_server_error() || status == reqwest::StatusCode::TOO_MANY_REQUESTS {
                TransferFailure::retry(failure)
            } else {
                TransferFailure::fatal(failure)
            },
        );
    }

    let resuming = status == reqwest::StatusCode::PARTIAL_CONTENT && resume_from > 0;
    let (mut file, mut done) = if resuming {
        let file = tokio::fs::OpenOptions::new()
            .append(true)
            .open(part)
            .await
            .map_err(|e| TransferFailure::fatal(LegendaryError::Io(e.to_string())))?;
        (file, resume_from)
    } else {
        // A 200 means the server ignored the range (or none was sent): start
        // over instead of appending to a part from another build.
        let file = tokio::fs::File::create(part)
            .await
            .map_err(|e| TransferFailure::fatal(LegendaryError::Io(e.to_string())))?;
        (file, 0)
    };
    let total = expected_total(status, resp.content_length(), done);

    {
        use tokio::io::AsyncWriteExt;
        let mut last_pct = -1i16;
        loop {
            let bytes = match tokio::time::timeout(IDLE_TIMEOUT, resp.chunk()).await {
                Err(_) => return Err(TransferFailure::retry(LegendaryError::Timeout)),
                Ok(Err(e)) => {
                    return Err(TransferFailure::retry(LegendaryError::DownloadFailed(
                        e.to_string(),
                    )))
                }
                Ok(Ok(None)) => break,
                Ok(Ok(Some(bytes))) => bytes,
            };
            file.write_all(&bytes)
                .await
                .map_err(|e| TransferFailure::fatal(LegendaryError::Io(e.to_string())))?;
            done += bytes.len() as u64;
            if let Some(total) = total.filter(|total| *total > 0) {
                let pct = (done.saturating_mul(100) / total).min(100) as u8;
                if i16::from(pct) != last_pct {
                    last_pct = i16::from(pct);
                    on_progress(pct);
                }
            }
        }
        file.flush()
            .await
            .map_err(|e| TransferFailure::fatal(LegendaryError::Io(e.to_string())))?;
    }
    drop(file);

    // A connection that ends early looks like a clean EOF; the length is the
    // only signal that the asset is incomplete.
    if let Some(total) = total {
        if done != total {
            return Err(TransferFailure::retry(LegendaryError::DownloadFailed(
                format!("short read: {done} of {total} bytes"),
            )));
        }
    }
    Ok(())
}

/// Downloads `url` into `target`, retrying over a flaky connection and
/// resuming from the part file between attempts.
async fn download_asset<F: FnMut(u8)>(
    url: &str,
    target: &Path,
    part: &Path,
    tag: &str,
    on_progress: &mut F,
) -> Result<(), LegendaryError> {
    // A part file left by another release cannot be resumed: its bytes belong
    // to a different build. Without a marker there is no proof it matches, so
    // an unknown part is dropped rather than spliced into the new asset.
    let marker = part.with_extension("tag");
    let previous = tokio::fs::read_to_string(&marker).await.ok();
    if tokio::fs::metadata(part).await.is_ok() && previous.as_deref().map(str::trim) != Some(tag) {
        let _ = tokio::fs::remove_file(part).await;
    }
    let _ = tokio::fs::write(&marker, tag).await;

    let client = http_client()?;
    let mut last = LegendaryError::Timeout;
    for attempt in 0..ATTEMPTS {
        match transfer_once(&client, url, part, on_progress).await {
            Ok(()) => {
                tokio::fs::rename(part, target)
                    .await
                    .map_err(|e| LegendaryError::Io(e.to_string()))?;
                let _ = tokio::fs::remove_file(&marker).await;
                return Ok(());
            }
            Err(failure) => {
                last = failure.error;
                if !failure.retryable {
                    break;
                }
                if attempt + 1 < ATTEMPTS {
                    retry_pause(attempt).await;
                }
            }
        }
    }
    Err(last)
}

/// Returns the binary path if ready, otherwise downloads it. Can take a while.
pub async fn ensure_binary(app: &AppHandle) -> Result<PathBuf, LegendaryError> {
    // A path the user chose replaces every other source. A file that exists but
    // does not answer `-V` is reported instead of silently downloading a
    // second copy the user did not ask for.
    if let Some(custom) = paths::custom_binary(app) {
        if binary_version(&custom).await.is_ok() {
            emit(app, "ready", Some(100), "@t:auth.legendaryReady".into());
            return Ok(custom);
        }
        return Err(LegendaryError::CustomBinaryInvalid);
    }

    let target = paths::downloaded_binary(app);
    if target.is_file() {
        if binary_version(&target).await.is_ok() {
            return Ok(target);
        }
        // Corrupt file: remove it and download again.
        let _ = tokio::fs::remove_file(&target).await;
    }

    // A system-installed legendary (pip, distro package, Homebrew) avoids the
    // download entirely. Heroic accepts it for the same reason.
    if let Some(system) = paths::system_binary() {
        if binary_version(&system).await.is_ok() {
            emit(app, "ready", Some(100), "@t:auth.legendaryReady".into());
            return Ok(system);
        }
    }

    emit(app, "downloading", Some(0), "@t:dl.fetchingVersion".into());
    let tag = latest_tag().await?;
    let asset = paths::current_asset_name()
        .ok_or_else(|| LegendaryError::DownloadFailed("@t:dl.platformUnsupported".into()))?;
    let url = paths::download_url_for_tag(&tag, asset);
    let dir = paths::bin_dir(app);
    tokio::fs::create_dir_all(&dir).await?;
    let part = dir.join(format!("{}.part", paths::binary_name()));

    download_asset(&url, &target, &part, &tag, &mut |pct| {
        emit(
            app,
            "downloading",
            Some(pct),
            format!("@t:dl.binaryDownloadPct\u{1f}{tag}\u{1f}{pct}"),
        );
    })
    .await?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = tokio::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755)).await;
    }
    // A file that does not answer `-V` must not stay: resolve_binary accepts
    // any existing file, so a broken download would surface as random command
    // failures instead of a retryable setup error.
    if let Err(error) = binary_version(&target).await {
        let _ = tokio::fs::remove_file(&target).await;
        return Err(error);
    }

    emit(app, "ready", Some(100), "@t:auth.legendaryReady".into());
    Ok(target)
}
