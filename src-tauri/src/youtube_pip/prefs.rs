//! Persistent Picture-in-Picture preferences (`app_data_dir/pip-prefs.json`).
//!
//! Keeps the user's chosen PiP size, dragged position, opacity, corner and
//! auto-follow setting across launcher restarts.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

static LOADED: AtomicBool = AtomicBool::new(false);
/// Serializes disk writes so rapid resize/drag saves never collide on the
/// temporary file.
static SAVE_LOCK: Mutex<()> = Mutex::new(());
/// Latest queued save sequence; an older task that reaches the lock after a
/// newer save was queued drops its stale snapshot instead of overwriting it.
static SAVE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PipPrefs {
    #[serde(default = "default_opacity")]
    pub opacity_percent: u8,
    #[serde(default = "default_auto_follow")]
    pub auto_follow: bool,
    #[serde(default)]
    pub corner: usize,
    #[serde(default)]
    pub saved_size: Option<(f64, f64)>,
    #[serde(default)]
    pub saved_pos: Option<(f64, f64)>,
}

fn default_opacity() -> u8 {
    100
}

fn default_auto_follow() -> bool {
    true
}

impl Default for PipPrefs {
    fn default() -> Self {
        Self {
            opacity_percent: 100,
            auto_follow: true,
            corner: 0,
            saved_size: None,
            saved_pos: None,
        }
    }
}

impl PipPrefs {
    pub(crate) fn sanitize(mut self) -> Self {
        if !matches!(self.opacity_percent, 100 | 80 | 55) {
            self.opacity_percent = 100;
        }
        self.corner %= 4;
        self.saved_size = self.saved_size.filter(|(w, h)| {
            w.is_finite() && h.is_finite() && *w >= 280.0 && *h >= 158.0 && *w <= 1280.0 && *h <= 800.0
        });
        self.saved_pos = self.saved_pos.filter(|(x, y)| {
            x.is_finite() && y.is_finite() && *x > -16_000.0 && *y > -16_000.0 && *x < 32_000.0 && *y < 32_000.0
        });
        self
    }
}

fn prefs_path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_data_dir().ok()?.join("pip-prefs.json"))
}

/// Loads saved preferences once per process into the PiP module statics.
pub(crate) fn ensure_loaded(app: &AppHandle) {
    if LOADED.swap(true, Ordering::SeqCst) {
        return;
    }
    let Some(path) = prefs_path(app) else {
        return;
    };
    let Ok(raw) = std::fs::read_to_string(path) else {
        return;
    };
    let Ok(prefs) = serde_json::from_str::<PipPrefs>(&raw) else {
        return;
    };
    let clean = prefs.sanitize();
    super::apply_loaded_prefs(clean);
}

/// Persists the current PiP preferences asynchronously without blocking UI.
pub(crate) fn save_async(app: &AppHandle, prefs: PipPrefs) {
    let Some(path) = prefs_path(app) else {
        return;
    };
    let clean = prefs.sanitize();
    let seq = SAVE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(async move {
        let _ = tokio::task::spawn_blocking(move || {
            let _guard = SAVE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            if SAVE_SEQ.load(Ordering::SeqCst) != seq {
                return;
            }
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(text) = serde_json::to_string_pretty(&clean) {
                let tmp = path.with_extension("json.tmp");
                if std::fs::write(&tmp, text).is_ok() {
                    if std::fs::rename(&tmp, &path).is_err() {
                        let _ = std::fs::remove_file(&tmp);
                    }
                }
            }
        })
        .await;
    });
}

#[cfg(test)]
mod tests {
    use super::PipPrefs;

    #[test]
    fn pip_prefs_sanitize_rejects_bad_values_and_keeps_valid_ones() {
        let bad = PipPrefs {
            opacity_percent: 42,
            auto_follow: false,
            corner: 9,
            saved_size: Some((50.0, 50.0)),
            saved_pos: Some((f64::NAN, 10.0)),
        }
        .sanitize();
        assert_eq!(bad.opacity_percent, 100);
        assert!(!bad.auto_follow);
        assert_eq!(bad.corner, 1);
        assert_eq!(bad.saved_size, None);
        assert_eq!(bad.saved_pos, None);

        let good = PipPrefs {
            opacity_percent: 80,
            auto_follow: false,
            corner: 2,
            saved_size: Some((520.0, 300.0)),
            saved_pos: Some((120.0, 48.0)),
        }
        .sanitize();
        assert_eq!(good.opacity_percent, 80);
        assert!(!good.auto_follow);
        assert_eq!(good.corner, 2);
        assert_eq!(good.saved_size, Some((520.0, 300.0)));
        assert_eq!(good.saved_pos, Some((120.0, 48.0)));
    }
}
