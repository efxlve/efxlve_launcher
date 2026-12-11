//! Small always-on-top YouTube player surface (the overlay's PiP).
//!
//! YouTube's player is a normal page, so this is a borderless webview window
//! rather than a child of the transparent overlay. The injected script hides
//! YouTube's own chrome and adds a slim close / back bar. Returning to the
//! Player hands the current second back to the parked media page.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

const WINDOW_LABEL: &str = "youtube-pip";
const PIP_SCRIPT: &str = include_str!("youtube_pip.js");

#[tauri::command]
pub fn youtube_pip_open(
    app: AppHandle,
    service: String,
    video_id: String,
    position_ms: Option<u64>,
) -> Result<(), String> {
    open_pip(app, service, video_id, position_ms)
}

/// Opens the PiP for the page's current video (Player header button).
#[tauri::command]
pub fn youtube_pip_current(app: AppHandle, service: String) -> Result<(), String> {
    let (video_id, position_ms, service) =
        crate::youtube_host::media_url_and_position(&app, &service)
            .ok_or_else(|| "no_media_video".to_string())?;
    open_pip(app, service, video_id, Some(position_ms))
}

fn open_pip(
    app: AppHandle,
    service: String,
    video_id: String,
    position_ms: Option<u64>,
) -> Result<(), String> {
    let music = service == "ytmusic";
    if !music && service != "youtube" {
        return Err("bad_service".to_string());
    }
    let video_id = video_id.trim();
    if video_id.is_empty() {
        return Err("bad_video".to_string());
    }
    let base = if music {
        "https://music.youtube.com/watch"
    } else {
        "https://www.youtube.com/watch"
    };
    let mut url = url::Url::parse(base).map_err(|_| "bad_url".to_string())?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("v", video_id);
        if let Some(seconds) = position_ms.map(|value| value / 1000).filter(|value| *value > 0) {
            query.append_pair("t", &format!("{seconds}s"));
        }
    }

    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        window.navigate(url).map_err(|error| error.to_string())?;
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_always_on_top(true);
        let _ = window.set_focus();
        schedule_script(app.clone());
        return Ok(());
    }

    let (x, y) = pip_position(&app);
    let nav_app = app.clone();
    let window = WebviewWindowBuilder::new(&app, WINDOW_LABEL, WebviewUrl::External(url))
        .title("Efxlve PiP")
        .inner_size(480.0, 270.0)
        .min_inner_size(280.0, 158.0)
        .position(x, y)
        .decorations(false)
        .resizable(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .background_color(tauri::webview::Color(0, 0, 0, 255))
        .initialization_script(PIP_SCRIPT)
        .on_navigation(move |target| {
            if target.host_str() != Some("efxlve.local") {
                return true;
            }
            if target.path() == "/pip-close" {
                close_window(&nav_app);
                return false;
            }
            if target.path() == "/pip-return" {
                let mut target_url = String::new();
                let mut seconds = 0u64;
                let mut service = "youtube".to_string();
                for (key, value) in target.query_pairs() {
                    match key.as_ref() {
                        "url" => target_url = value.into_owned(),
                        "t" => seconds = value.parse().unwrap_or(0),
                        "service" => service = value.into_owned(),
                        _ => {}
                    }
                }
                let video_id = url::Url::parse(&target_url)
                    .ok()
                    .and_then(|parsed| {
                        parsed
                            .query_pairs()
                            .find(|(key, _)| key == "v")
                            .map(|(_, value)| value.into_owned())
                    })
                    .unwrap_or_default();
                close_window(&nav_app);
                if !video_id.is_empty() {
                    let _ = crate::youtube_host::resume_media_at(
                        &nav_app,
                        &service,
                        &video_id,
                        seconds,
                    );
                }
                return false;
            }
            false
        })
        .build()
        .map_err(|error| error.to_string())?;
    let _ = window.eval(PIP_SCRIPT);
    schedule_script(app.clone());
    Ok(())
}

/// Initialization scripts can beat YouTube's own app boot; re-run the small
/// injector after the page has painted its first watch screen.
fn schedule_script(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        for delay in [2_500u64, 6_000, 12_000] {
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
                let _ = window.eval(PIP_SCRIPT);
            }
        }
    });
}

fn close_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.close();
    }
}

/// Top-right of the monitor the Player is on, in logical units.
fn pip_position(app: &AppHandle) -> (f64, f64) {
    let Some(main) = app.get_window("main") else {
        return (48.0, 48.0);
    };
    let Ok(Some(monitor)) = main.current_monitor() else {
        return (48.0, 48.0);
    };
    let scale = monitor.scale_factor().max(0.1);
    let position = monitor.position();
    let size = monitor.size();
    let right = (position.x as f64 + size.width as f64) / scale;
    let top = position.y as f64 / scale;
    (right - 480.0 - 24.0, top + 24.0)
}
