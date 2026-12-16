//! On-disk cache for the pictures the game page and the library paint.
//!
//! Every metadata source already caches its answers on disk (IGDB, HLTB, the
//! critic service, Wikipedia, the store specs), so a game page opens without a
//! network round trip. Images were the gap: hero art, IGDB screenshots and
//! similar-game covers were fetched from the network on every open, which is the
//! one thing a slow connection makes visible.
//!
//! This is the second version. The first handed the front end a file path and
//! let it paint through Tauri's asset protocol; that protocol (plus a prefetch
//! that ran at boot) is the prime suspect for the window closing seconds after
//! start on some machines, so it is gone. Here the picture comes back as a
//! `data:` URL instead — the same thing the screenshot gallery already does — and
//! nothing is asked for until a page wants it, while the window is idle.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime};

use base64::Engine;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

/// The largest picture worth carrying over IPC as base64: a 3 MB image becomes a
/// 4 MB string, and the game page shows a dozen of them.
const MAX_FILE_BYTES: usize = 3 * 1024 * 1024;

/// How much base64 one call may return in total, so a page with many pictures
/// cannot hand the WebView hundreds of megabytes at once.
const MAX_CALL_BYTES: u64 = 24 * 1024 * 1024;

/// A source picture may be larger than what is worth carrying after it has been
/// resized to the requested rendition. Refusing a 4 MB hero before decoding it
/// left those pictures uncached; only the stored and returned bytes stay capped.
const MAX_DOWNLOAD_BYTES: usize = 16 * 1024 * 1024;

/// A boot-time library read carries the same budget as a page batch, so the last
/// cached covers of a full first screen are not silently dropped.
const MAX_PRIME_BYTES: u64 = 24 * 1024 * 1024;

/// Some image CDNs reject requests without a browser-like identity.
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 EfxlveLauncher";

/// Rendition widths the frontend asks for. Used only as a fallback when the
/// exact width is not on disk but another rendition of the same URL is.
const VARIANT_WIDTHS: [u32; 4] = [1600, 640, 480, 240];

/// The directory cap, trimmed by age after a download batch.
const MAX_DIR_BYTES: u64 = 512 * 1024 * 1024;

const MAX_URLS_PER_CALL: usize = 64;

const MAX_PARALLEL: usize = 4;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

/// Makes each in-flight `.part` name unique. Two requests for the same URL can
/// finish together; they must not write into one shared temp file.
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CachedImage {
    pub url: String,
    /// The picture as a `data:` URL, or an empty string when it could not be
    /// cached. The page keeps the network URL for those.
    pub data_url: String,
}

fn image_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join("images"))
}

/// A stable file name per URL: the hash, plus the extension the server sends.
fn cache_key(url: &str) -> String {
    let digest = Sha256::digest(url.as_bytes());
    digest.iter().take(16).map(|byte| format!("{byte:02x}")).collect()
}

/// The extension for a content type, or `None` for anything that is not an
/// image (an error page, a redirect body, a video).
fn extension_for(content_type: &str) -> Option<&'static str> {
    let value = content_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    match value.as_str() {
        "image/jpeg" | "image/jpg" | "image/pjpeg" => Some("jpg"),
        "image/png" | "image/x-png" => Some("png"),
        "image/webp" => Some("webp"),
        "image/avif" => Some("avif"),
        "image/gif" => Some("gif"),
        "image/bmp" | "image/x-ms-bmp" => Some("bmp"),
        _ => None,
    }
}

/// The extension implied by the bytes themselves. CDNs sometimes answer with
/// `application/octet-stream` or a wrong image media type; sniffing keeps a
/// valid picture cacheable instead of depending on the server's header.
fn image_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" && (&bytes[8..12] == b"avif" || &bytes[8..12] == b"avis") {
        return Some("avif");
    }
    match image::guess_format(bytes).ok()? {
        image::ImageFormat::Jpeg => Some("jpg"),
        image::ImageFormat::Png => Some("png"),
        image::ImageFormat::WebP => Some("webp"),
        image::ImageFormat::Gif => Some("gif"),
        image::ImageFormat::Bmp => Some("bmp"),
        _ => None,
    }
}

fn http_client() -> Option<reqwest::Client> {
    static CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            let mut headers = reqwest::header::HeaderMap::new();
            headers.insert(
                reqwest::header::ACCEPT,
                reqwest::header::HeaderValue::from_static(
                    // AVIF is not decodable by the image crate build, so do not
                    // invite servers to send it when resize is requested.
                    "image/webp,image/apng,image/*,*/*;q=0.8",
                ),
            );
            reqwest::Client::builder()
                .timeout(REQUEST_TIMEOUT)
                .user_agent(USER_AGENT)
                .default_headers(headers)
                .build()
                .ok()
        })
        .clone()
}

/// The media type for a cached file, by the extension it landed with.
fn mime_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => "image/jpeg",
    }
}

/// Finds an already cached file for this URL, whatever extension it landed with.
fn existing_file(dir: &Path, key: &str) -> Option<PathBuf> {
    for ext in ["jpg", "png", "webp", "avif", "gif", "bmp"] {
        let candidate = dir.join(format!("{key}.{ext}"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// The JPEG rendition the page asked for. `None` means the source is already
/// small enough or its format cannot be decoded here (AVIF); the caller then
/// keeps the original bytes.
fn resize_image(bytes: &[u8], max_width: u32) -> Option<Vec<u8>> {
    if max_width == 0 {
        return None;
    }
    let format = image::guess_format(bytes).ok()?;
    if format == image::ImageFormat::Avif {
        return None;
    }
    let source = image::load_from_memory_with_format(bytes, format).ok()?;
    // An image already at or below the target width stays in its original
    // format unless its bytes are too large to carry over IPC.
    if source.width() <= max_width && bytes.len() <= MAX_FILE_BYTES {
        return None;
    }
    let source_width = source.width().max(1);
    let source_height = source.height();
    let (width, height) = if source_width > max_width {
        let scaled = ((source_height as u64 * max_width as u64) / source_width as u64).max(1) as u32;
        (max_width, scaled)
    } else {
        (source_width, source_height)
    };
    let resized = if width != source_width || height != source_height {
        source.resize_exact(width, height, image::imageops::FilterType::Triangle)
    } else {
        source
    };
    let mut output = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut output, 82)
        .encode_image(&resized.to_rgb8())
        .ok()?;
    Some(output)
}

fn variant_path(dir: &Path, key: &str, max_width: u32) -> PathBuf {
    dir.join(format!("{key}_w{max_width}.jpg"))
}

/// The largest cached rendition of this URL from the standard widths, with the
/// width that names the file. Used as a local fallback when the exact requested
/// width has not been written yet.
fn variant_with_width(dir: &Path, key: &str) -> Option<(PathBuf, u32)> {
    for width in VARIANT_WIDTHS {
        let candidate = variant_path(dir, key, width);
        if candidate.is_file() {
            return Some((candidate, width));
        }
    }
    None
}

fn any_variant(dir: &Path, key: &str) -> Option<PathBuf> {
    variant_with_width(dir, key).map(|(path, _)| path)
}

async fn resize_cached_source(
    dir: &Path,
    key: &str,
    source: PathBuf,
    max_width: u32,
) -> Option<PathBuf> {
    if max_width == 0 {
        return Some(source);
    }
    let bytes = tokio::fs::read(&source).await.ok()?;
    let resized = tokio::task::spawn_blocking(move || resize_image(&bytes, max_width))
        .await
        .ok()
        .flatten()
        .filter(|output| output.len() <= MAX_FILE_BYTES);
    if let Some(resized) = resized {
        let target = variant_path(dir, key, max_width);
        if write_atomic(dir, &target, &resized).await.is_ok() {
            return Some(target);
        }
    }
    Some(source)
}

async fn write_atomic(dir: &Path, target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let sequence = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let name = target
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("image");
    let tmp = dir.join(format!("{name}.{}.{}.part", std::process::id(), sequence));
    tokio::fs::write(&tmp, bytes).await?;
    if tokio::fs::rename(&tmp, target).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp).await;
        // Another request may have won the rename on Windows; use its file.
        if target.is_file() {
            return Ok(());
        }
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/// The file already on disk for this URL and width, without decoding or
/// resizing. Used by the boot-time library pass, which must stay a pure read.
fn read_cached(dir: &Path, url: &str, max_width: u32) -> Option<PathBuf> {
    let key = cache_key(url);
    if max_width > 0 {
        let variant = variant_path(dir, &key, max_width);
        if variant.is_file() {
            return Some(variant);
        }
    }
    existing_file(dir, &key).or_else(|| any_variant(dir, &key))
}

/// Returns a picture already on disk that can satisfy this width. A smaller
/// rendition is not accepted here (an online caller should still try for the
/// sharper one); `cache_one` keeps it as the fallback when the download fails.
/// `None` means the URL has no usable copy on disk.
async fn cached_one(dir: &Path, url: &str, max_width: u32) -> Option<PathBuf> {
    let key = cache_key(url);
    if max_width > 0 {
        let variant = variant_path(dir, &key, max_width);
        if variant.is_file() {
            return Some(variant);
        }
    }
    if let Some(original) = existing_file(dir, &key) {
        return resize_cached_source(dir, &key, original, max_width).await;
    }
    if let Some((variant, width)) = variant_with_width(dir, &key) {
        if max_width == 0 || width >= max_width {
            return resize_cached_source(dir, &key, variant, max_width).await;
        }
    }
    None
}

/// Downloads one URL into the cache. `None` means "keep using the network URL".
/// `max_width` asks for a resized JPEG variant; zero keeps the original bytes.
async fn cache_one(
    client: &reqwest::Client,
    dir: &Path,
    url: &str,
    max_width: u32,
) -> Option<PathBuf> {
    if let Some(hit) = cached_one(dir, url, max_width).await {
        return Some(hit);
    }
    let key = cache_key(url);
    // A smaller rendition is still better than a blank tile when the sharper
    // download fails; online, the download is still attempted first.
    let fallback = variant_with_width(dir, &key).map(|(path, _)| path);
    let response = match client.get(url).send().await {
        Ok(response) => response,
        Err(_) => return fallback,
    };
    if !response.status().is_success() {
        return fallback;
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();
    // Refuse an oversized body before it is pulled into RAM; the length is not
    // always advertised, so the post-read check below stays.
    if response
        .content_length()
        .map(|length| length > MAX_DOWNLOAD_BYTES as u64)
        .unwrap_or(false)
    {
        return fallback;
    }
    let Ok(bytes) = response.bytes().await else {
        return fallback;
    };
    if bytes.is_empty() || bytes.len() > MAX_DOWNLOAD_BYTES {
        return fallback;
    }
    let Some(extension) = image_extension(&bytes).or_else(|| extension_for(&content_type)) else {
        return fallback;
    };
    let resized = if max_width > 0 {
        let source = bytes.clone();
        tokio::task::spawn_blocking(move || resize_image(&source, max_width))
            .await
            .ok()
            .flatten()
            .filter(|output| output.len() <= MAX_FILE_BYTES)
    } else {
        None
    };
    if resized.is_none() && bytes.len() > MAX_FILE_BYTES {
        // No resized rendition was produced (already at the target width and
        // too heavy, or an undecodable format): do not store what IPC refuses.
        return fallback;
    }
    let target = if resized.is_some() {
        variant_path(dir, &key, max_width)
    } else {
        dir.join(format!("{key}.{extension}"))
    };
    let payload: &[u8] = resized.as_deref().unwrap_or(bytes.as_ref());
    if write_atomic(dir, &target, payload).await.is_err() {
        return fallback;
    }
    Some(target)
}

/// One picture for a caller outside the game page (the achievement card): the
/// cached file on disk, downloading it first when needed.
pub(crate) async fn cache_image(app: &AppHandle, url: &str) -> Option<PathBuf> {
    let url = url.trim();
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return None;
    }
    let dir = image_dir(app)?;
    tokio::fs::create_dir_all(&dir).await.ok()?;
    let client = http_client()?;
    cache_one(&client, &dir, url, 0).await
}

/// Keeps the directory under the cap, oldest file first. Runs after a download
/// batch, never on a cache hit.
async fn trim_dir(dir: &Path) {
    let Ok(mut entries) = tokio::fs::read_dir(dir).await else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total = 0u64;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let Ok(meta) = entry.metadata().await else { continue };
        if !meta.is_file() {
            continue;
        }
        let size = meta.len();
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        total += size;
        files.push((entry.path(), size, modified));
    }
    if total <= MAX_DIR_BYTES {
        return;
    }
    files.sort_by_key(|(_, _, modified)| *modified);
    for (path, size, _) in files {
        if total <= MAX_DIR_BYTES {
            break;
        }
        if tokio::fs::remove_file(&path).await.is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

/// A cached file as a `data:` URL. `None` when it grew past what is worth
/// carrying over IPC, or when it cannot be read.
fn file_to_data_url(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    if bytes.is_empty() || bytes.len() > MAX_FILE_BYTES {
        return None;
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{};base64,{}", mime_for(path), encoded))
}

/// The pictures the page asked for, as `data:` URLs. A URL that cannot be cached
/// comes back with an empty string, and the page keeps the network URL for it.
#[tauri::command]
pub async fn cache_images(
    app: AppHandle,
    urls: Vec<String>,
    max_width: Option<u32>,
) -> Vec<CachedImage> {
    let max_width = max_width.unwrap_or(0).min(4096);
    let mut answer: Vec<CachedImage> = urls
        .iter()
        .map(|url| CachedImage {
            url: url.clone(),
            data_url: String::new(),
        })
        .collect();

    let Some(dir) = image_dir(&app) else {
        return answer;
    };
    if tokio::fs::create_dir_all(&dir).await.is_err() {
        return answer;
    }

    // Only http(s) images are worth a slot; a data: or file: URL is already local.
    let wanted: Vec<usize> = urls
        .iter()
        .enumerate()
        .filter(|(_, url)| url.starts_with("https://") || url.starts_with("http://"))
        .map(|(index, _)| index)
        .take(MAX_URLS_PER_CALL)
        .collect();
    if wanted.is_empty() {
        return answer;
    }

    let client = match http_client() {
        Some(client) => client,
        None => return answer,
    };

    let mut downloaded = false;
    let mut carried = 0u64;
    for chunk in wanted.chunks(MAX_PARALLEL) {
        let mut tasks = Vec::new();
        for &index in chunk {
            let url = urls[index].clone();
            let dir = dir.clone();
            let client = client.clone();
            tasks.push(tokio::spawn(async move {
                let key = cache_key(&url);
                let before = existing_file(&dir, &key).is_some()
                    || (max_width > 0 && variant_path(&dir, &key, max_width).is_file());
                let hit = cache_one(&client, &dir, &url, max_width).await;
                (index, hit, before)
            }));
        }
        for task in tasks {
            let Ok((index, hit, before)) = task.await else { continue };
            if let Some(path) = hit {
                if !before {
                    downloaded = true;
                }
                // The base64 copy is what the page actually carries; stop adding
                // to it once the call is already heavy.
                if carried < MAX_CALL_BYTES {
                    if let Some(data_url) = file_to_data_url(&path) {
                        carried += data_url.len() as u64;
                        answer[index].data_url = data_url;
                    }
                }
            }
        }
    }

    if downloaded {
        trim_dir(&dir).await;
    }
    answer
}

/// The pictures already on disk, without touching the network. The library
/// paints its first cards from this answer so a slow connection never re-fetches
/// a cover the user has already seen.
#[tauri::command]
pub async fn cached_images(
    app: AppHandle,
    urls: Vec<String>,
    max_width: Option<u32>,
) -> Vec<CachedImage> {
    let max_width = max_width.unwrap_or(0).min(4096);
    let mut answer: Vec<CachedImage> = urls
        .iter()
        .map(|url| CachedImage {
            url: url.clone(),
            data_url: String::new(),
        })
        .collect();

    let Some(dir) = image_dir(&app) else {
        return answer;
    };

    let mut carried = 0u64;
    for (index, url) in urls.iter().enumerate().take(MAX_URLS_PER_CALL) {
        if !(url.starts_with("https://") || url.starts_with("http://")) {
            continue;
        }
        if carried >= MAX_PRIME_BYTES {
            break;
        }
        let Some(path) = read_cached(&dir, url, max_width) else {
            continue;
        };
        if let Some(data_url) = file_to_data_url(&path) {
            carried += data_url.len() as u64;
            answer[index].data_url = data_url;
        }
    }
    answer
}

/// How much room the cache takes, for the settings row that manages it.
#[tauri::command]
pub async fn image_cache_size(app: AppHandle) -> u64 {
    let Some(dir) = image_dir(&app) else { return 0 };
    let Ok(mut entries) = tokio::fs::read_dir(&dir).await else {
        return 0;
    };
    let mut total = 0u64;
    while let Ok(Some(entry)) = entries.next_entry().await {
        if let Ok(meta) = entry.metadata().await {
            if meta.is_file() {
                total += meta.len();
            }
        }
    }
    total
}

/// Empties the picture cache. The next open fetches the pictures again; the
/// return value is what the directory held, for the settings row's toast.
#[tauri::command]
pub async fn clear_image_cache(app: AppHandle) -> u64 {
    let Some(dir) = image_dir(&app) else { return 0 };
    let before = image_cache_size(app).await;
    let _ = tokio::fs::remove_dir_all(&dir).await;
    before
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_key_is_stable_and_the_same_url_maps_to_one_name() {
        let first = cache_key("https://images.igdb.com/igdb/image/upload/t_cover_big/co1.jpg");
        let second = cache_key("https://images.igdb.com/igdb/image/upload/t_cover_big/co1.jpg");
        let other = cache_key("https://images.igdb.com/igdb/image/upload/t_cover_big/co2.jpg");
        assert_eq!(first, second);
        assert_ne!(first, other);
        assert_eq!(first.len(), 32);
    }

    #[test]
    fn only_image_content_types_get_an_extension() {
        assert_eq!(extension_for("image/jpeg"), Some("jpg"));
        assert_eq!(extension_for("image/JPEG; charset=binary"), Some("jpg"));
        assert_eq!(extension_for("image/webp"), Some("webp"));
        assert_eq!(extension_for("text/html"), None);
        assert_eq!(extension_for(""), None);
    }

    #[test]
    fn bytes_identify_a_picture_when_the_content_type_does_not() {
        let png = [
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
            0x44, 0x52,
        ];
        assert_eq!(image_extension(&png), Some("png"));
        assert_eq!(image_extension(b"<html>not an image</html>"), None);
        // AVIF shares the ISO-BMFF ftyp box; the brand differs from MP4.
        let avif = [0, 0, 0, 0x20, b'f', b't', b'y', b'p', b'a', b'v', b'i', b'f'];
        assert_eq!(image_extension(&avif), Some("avif"));
    }

    /// The page paints from these strings, so the media type has to travel with
    /// them: the WebView cannot guess it from a file name it never sees.
    #[test]
    fn a_cached_file_comes_back_as_a_data_url_with_its_media_type() {
        let dir = std::env::temp_dir().join("efxlve-image-cache-test");
        let _ = std::fs::create_dir_all(&dir);
        let png = dir.join("one.png");
        // A one-pixel PNG's header and body, small enough to be worth carrying.
        let bytes: Vec<u8> = vec![
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
        ];
        std::fs::write(&png, &bytes).expect("write");

        let url = file_to_data_url(&png).expect("a data URL");
        assert!(url.starts_with("data:image/png;base64,"), "got {}", &url[..30]);
        let encoded = url.strip_prefix("data:image/png;base64,").expect("prefix");
        let decoded = base64::engine::general_purpose::STANDARD.decode(encoded).expect("decode");
        assert_eq!(decoded, bytes, "the file's own bytes");

        // A file that is not an image extension still gets a usable type, and a
        // missing file reports nothing rather than an empty picture.
        assert_eq!(mime_for(Path::new("x.jpg")), "image/jpeg");
        assert_eq!(file_to_data_url(&dir.join("missing.png")), None);
        let _ = std::fs::remove_file(&png);
    }

    #[tokio::test]
    async fn a_cached_cover_is_read_without_a_network_client() {
        let dir = std::env::temp_dir().join(format!(
            "efxlve-image-cache-cover-{}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&dir);
        let url = "https://example.com/cover.jpg";
        let path = dir.join(format!("{}.jpg", cache_key(url)));
        std::fs::write(&path, b"cover").expect("write");

        // A width miss still returns the original so the first paint stays local.
        assert_eq!(read_cached(&dir, url, 480), Some(path.clone()));
        assert_eq!(cached_one(&dir, url, 0).await, Some(path));
        assert!(read_cached(&dir, "https://example.com/missing.jpg", 480).is_none());

        // Another width on disk is still usable when the exact rendition is
        // absent (the same URL painted as a cover and later as a hero).
        let other = "https://example.com/shared.jpg";
        let variant = dir.join(format!("{}_w480.jpg", cache_key(other)));
        std::fs::write(&variant, b"cover").expect("write");
        // Disk-only reads and the exact width use the variant; a larger width
        // leaves room for the online download to try for the sharper version.
        assert_eq!(read_cached(&dir, other, 1600), Some(variant.clone()));
        assert_eq!(any_variant(&dir, &cache_key(other)), Some(variant.clone()));
        assert_eq!(cached_one(&dir, other, 480).await, Some(variant));
        assert!(cached_one(&dir, other, 1600).await.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wide_pictures_are_resized_to_the_requested_width() {
        let source = image::RgbImage::from_fn(800, 600, |x, y| image::Rgb([x as u8, y as u8, 128]));
        let mut bytes = Vec::new();
        image::DynamicImage::ImageRgb8(source)
            .write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Png)
            .expect("encode");
        let resized = resize_image(&bytes, 480).expect("resized");
        let decoded = image::load_from_memory(&resized).expect("decode");
        assert_eq!(decoded.width(), 480);
        assert_eq!(decoded.height(), 360);
        // At or below the target width, and a non-image, keep the original.
        assert!(resize_image(&bytes, 800).is_none());
        assert!(resize_image(b"not an image", 480).is_none());
    }
}
