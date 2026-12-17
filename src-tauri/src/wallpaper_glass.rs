//! Blurred desktop wallpaper for the OLED HyperGlass theme.
//!
//! A live DWM backdrop under a transparent WebView2 recomposites the whole
//! window on every scroll frame, which a high-refresh panel on an integrated
//! GPU cannot keep up with. The wallpaper is blurred once here, cached by file
//! identity, and painted by the frontend inside an opaque webview, so the
//! frosted look costs nothing per frame.

use std::hash::{Hash, Hasher};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Manager};

/// Bump when the blur recipe changes so stale caches are rebuilt.
const CACHE_VERSION: u32 = 1;
/// The blurred image is upscaled by the webview; a small source is enough.
const TARGET_WIDTH: u32 = 512;
/// In source pixels; roughly 18-20 physical pixels on a 2560 px wide screen.
const BLUR_SIGMA: f32 = 3.5;
const CACHE_FILE: &str = "wallpaper-glass.cache";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BlurredWallpaper {
    pub key: String,
    /// `None` when the caller already holds the image for `key`.
    pub data_url: Option<String>,
}

static MEMORY: Mutex<Option<(String, String)>> = Mutex::new(None);

/// Returns the blurred wallpaper as a PNG data URL, or `None` when the desktop
/// has no wallpaper image (solid colour) or the platform is not supported.
#[tauri::command]
pub async fn app_blurred_wallpaper(
    app: AppHandle,
    known: Option<String>,
) -> Result<Option<BlurredWallpaper>, String> {
    let cache_dir = app.path().app_cache_dir().ok();
    tauri::async_runtime::spawn_blocking(move || resolve(cache_dir.as_deref(), known.as_deref()))
        .await
        .map_err(|error| error.to_string())
}

fn resolve(cache_dir: Option<&Path>, known: Option<&str>) -> Option<BlurredWallpaper> {
    let source = wallpaper_path()?;
    let meta = std::fs::metadata(&source).ok()?;
    let key = cache_key(&source, meta.len(), modified_ms(&meta));
    if known == Some(key.as_str()) {
        return Some(BlurredWallpaper { key, data_url: None });
    }
    if let Some(url) = memory_get(&key) {
        return Some(BlurredWallpaper { key, data_url: Some(url) });
    }
    if let Some(url) = cache_dir.and_then(|dir| read_disk(dir, &key)) {
        memory_put(&key, &url);
        return Some(BlurredWallpaper { key, data_url: Some(url) });
    }
    let bytes = std::fs::read(&source).ok()?;
    let url = blur_to_data_url(&bytes)?;
    if let Some(dir) = cache_dir {
        write_disk(dir, &key, &url);
    }
    memory_put(&key, &url);
    Some(BlurredWallpaper { key, data_url: Some(url) })
}

fn modified_ms(meta: &std::fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|age| age.as_millis())
        .unwrap_or(0)
}

fn cache_key(path: &Path, len: u64, modified_ms: u128) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut hasher);
    format!("v{CACHE_VERSION}-{:016x}-{len}-{modified_ms}", hasher.finish())
}

fn memory_get(key: &str) -> Option<String> {
    let guard = MEMORY.lock().ok()?;
    guard
        .as_ref()
        .filter(|(cached, _)| cached == key)
        .map(|(_, url)| url.clone())
}

fn memory_put(key: &str, url: &str) {
    if let Ok(mut guard) = MEMORY.lock() {
        *guard = Some((key.to_string(), url.to_string()));
    }
}

/// Cache layout: the key on the first line, the data URL on the second.
fn read_disk(dir: &Path, key: &str) -> Option<String> {
    let text = std::fs::read_to_string(dir.join(CACHE_FILE)).ok()?;
    let (stored, url) = text.split_once('\n')?;
    (stored == key && url.starts_with("data:image/png;base64,")).then(|| url.trim_end().to_string())
}

fn write_disk(dir: &Path, key: &str, url: &str) {
    if std::fs::create_dir_all(dir).is_ok() {
        let _ = std::fs::write(dir.join(CACHE_FILE), format!("{key}\n{url}"));
    }
}

/// Decodes any supported image, shrinks it to `TARGET_WIDTH`, blurs it and
/// returns a PNG data URL.
fn blur_to_data_url(bytes: &[u8]) -> Option<String> {
    let image = image::load_from_memory(bytes).ok()?;
    let (width, height) = (image.width(), image.height());
    if width == 0 || height == 0 {
        return None;
    }
    let target_w = TARGET_WIDTH.min(width);
    let target_h = ((u64::from(height) * u64::from(target_w)) / u64::from(width)).max(1) as u32;
    let small = image.thumbnail_exact(target_w, target_h).to_rgb8();
    let blurred = image::imageops::fast_blur(&small, BLUR_SIGMA);
    let mut png = Vec::new();
    image::DynamicImage::ImageRgb8(blurred)
        .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
        .ok()?;
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    ))
}

/// The image Windows actually paints. `TranscodedWallpaper` also covers
/// Spotlight and slideshow pictures; an empty configured path means a solid
/// colour desktop.
#[cfg(windows)]
fn wallpaper_path() -> Option<PathBuf> {
    use windows::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPI_GETDESKWALLPAPER, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    };
    let mut buf = [0u16; 1024];
    unsafe {
        SystemParametersInfoW(
            SPI_GETDESKWALLPAPER,
            buf.len() as u32,
            Some(buf.as_mut_ptr().cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    }
    .ok()?;
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    let configured = String::from_utf16_lossy(&buf[..len]);
    if configured.trim().is_empty() {
        return None;
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let transcoded =
            PathBuf::from(appdata).join(r"Microsoft\Windows\Themes\TranscodedWallpaper");
        if transcoded.is_file() {
            return Some(transcoded);
        }
    }
    let path = PathBuf::from(configured);
    path.is_file().then_some(path)
}

/// Linux and macOS keep the theme's painted fallback.
#[cfg(not(windows))]
fn wallpaper_path() -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png_bytes(width: u32, height: u32, pixel: impl Fn(u32, u32) -> [u8; 3]) -> Vec<u8> {
        let img = image::RgbImage::from_fn(width, height, |x, y| image::Rgb(pixel(x, y)));
        let mut out = Vec::new();
        image::DynamicImage::ImageRgb8(img)
            .write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png)
            .expect("encode test png");
        out
    }

    fn decode_data_url(url: &str) -> image::RgbImage {
        let b64 = url
            .strip_prefix("data:image/png;base64,")
            .expect("png data url prefix");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .expect("valid base64");
        image::load_from_memory(&bytes).expect("decodable png").to_rgb8()
    }

    #[test]
    fn shrinks_large_wallpapers_and_keeps_aspect() {
        let bytes = png_bytes(1600, 900, |x, _| [(x % 256) as u8, 40, 90]);
        let out = decode_data_url(&blur_to_data_url(&bytes).expect("blurred"));
        assert_eq!(out.width(), TARGET_WIDTH);
        assert_eq!(out.height(), 288);
    }

    #[test]
    fn blur_does_not_darken_the_edges() {
        let bytes = png_bytes(640, 360, |_, _| [120, 120, 120]);
        let out = decode_data_url(&blur_to_data_url(&bytes).expect("blurred"));
        for (x, y) in [(0, 0), (out.width() - 1, out.height() - 1), (out.width() / 2, 0)] {
            let px = out.get_pixel(x, y).0;
            assert!(px.iter().all(|&c| (115..=125).contains(&c)), "edge pixel {px:?}");
        }
    }

    #[test]
    fn rejects_bytes_that_are_not_an_image() {
        assert!(blur_to_data_url(b"not an image").is_none());
    }

    #[test]
    fn disk_cache_only_answers_for_the_same_key() {
        let dir = std::env::temp_dir().join(format!(
            "efxlve-wallpaper-glass-test-{}",
            std::process::id()
        ));
        let key = cache_key(Path::new("C:/wall.png"), 10, 20);
        write_disk(&dir, &key, "data:image/png;base64,AAAA");
        assert_eq!(read_disk(&dir, &key).as_deref(), Some("data:image/png;base64,AAAA"));
        let other = cache_key(Path::new("C:/wall.png"), 10, 21);
        assert!(read_disk(&dir, &other).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cache_key_changes_with_file_identity() {
        let a = cache_key(Path::new("C:/a.png"), 1, 2);
        assert_ne!(a, cache_key(Path::new("C:/b.png"), 1, 2));
        assert_ne!(a, cache_key(Path::new("C:/a.png"), 3, 2));
        assert!(a.starts_with(&format!("v{CACHE_VERSION}-")));
        assert!(!a.contains('\n'));
    }
}
