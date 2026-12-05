//! Embedded Spotify web player (child WebView2) for the launcher's Spotify page.
//!
//! The page loads the normal `open.spotify.com` interface: search, library,
//! playlists, queue — everything Spotify ships, no custom UI. WebView2 has no
//! Widevine CDM, so the embedded player cannot decrypt audio itself; pressing
//! play in the page targets the launcher's librespot Connect receiver
//! ("Efxlve Launcher"), which plays locally. That keeps the normal UI and
//! working audio at the same time.
//!
//! The child webview is positioned by the frontend (slot rectangle) and hidden
//! whenever the user leaves the page or a modal covers it. A page that is
//! playing its own audio is parked off-screen instead of suspended: WebView2
//! suspension stops the renderer, and with it the sound.
//!
//! `spotify_open_in_launcher` lets the in-game overlay open a link here instead
//! of in the browser; it only claims the link when the embedded page already
//! has a Spotify session (`sp_dc` cookie), so callers can fall back otherwise.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Position, Size, WebviewBuilder,
    WebviewUrl,
};

use crate::webview_power;

const LABEL: &str = "spotify-player";
const HOME_URL: &str = "https://open.spotify.com/";
/// Off-screen sliver while the page is suspended; a delayed platform call
/// must not leave the full-size child covering the next page.
const PARK_RECT: (f64, f64, f64, f64) = (-400.0, -400.0, 1.0, 1.0);

/// Page script for the embedded player (`spotify_extension.js`): hides the
/// desktop-app promos Spotify puts in the header and the right rail.
const SPOTIFY_EXTENSION_SCRIPT: &str = include_str!("spotify_extension.js");

/// Initial URL for the next player creation (`spotify_open_in_launcher` on a
/// not-yet-created player).
static PENDING_URL: Mutex<Option<String>> = Mutex::new(None);

/// The page is hidden and suspended by WebView2; `Resume` brings the same DOM
/// and playback UI back without loading the web client again.
static SUSPENDED: AtomicBool = AtomicBool::new(false);

/// The page is parked off-screen because the Music page is not active. A
/// transport press must wake it and give it a full-size layout before the
/// page's own buttons exist to click.
static PARKED: AtomicBool = AtomicBool::new(false);

/// The last rectangle the frontend placed the page at. A parked page that is
/// playing sound keeps that size off-screen so the player UI does not reflow.
static LAST_RECT: Mutex<Option<(f64, f64, f64, f64)>> = Mutex::new(None);

fn remember_rect(x: f64, y: f64, width: f64, height: f64) {
    if let Ok(mut slot) = LAST_RECT.lock() {
        *slot = Some((x, y, width, height));
    }
}

fn last_rect() -> (f64, f64, f64, f64) {
    LAST_RECT
        .lock()
        .ok()
        .and_then(|guard| *guard)
        .unwrap_or((0.0, 0.0, 1024.0, 640.0))
}

fn player(app: &AppHandle) -> Option<tauri::Webview> {
    app.get_window("main")?
        .webviews()
        .into_iter()
        .find(|view| view.label() == LABEL)
}

fn rect_of(x: f64, y: f64, width: f64, height: f64) -> tauri::Rect {
    tauri::Rect {
        position: Position::Logical(LogicalPosition::new(x, y)),
        size: Size::Logical(LogicalSize::new(width.max(100.0), height.max(100.0))),
    }
}

/// Wakes a parked page for a transport/volume command. A suspended page is
/// resumed at its last full-size rectangle, because the player's buttons are
/// not in the DOM while the viewport is the 100x100 park sliver.
fn wake_parked(app: &AppHandle) -> Option<tauri::Webview> {
    let view = player(app)?;
    if SUSPENDED.swap(false, Ordering::SeqCst) {
        let _ = webview_power::resume(&view);
    }
    if PARKED.load(Ordering::SeqCst) {
        let (_, _, width, height) = last_rect();
        let _ = view.set_bounds(rect_of(-width - 32.0, -height - 32.0, width, height));
        let _ = view.show();
    }
    Some(view)
}

/// Creates the child webview at `url` and the given rectangle.
async fn create_player(
    app: &AppHandle,
    url: url::Url,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "no_main_window".to_string())?;
    // Never pass `additional_browser_args` to a child webview builder.
    // Any navigation to the app's fake host is intercepted: the notifications
    // dropdown arms a click-away on this child, and the page must never follow
    // that URL for real.
    let app_nav = app.clone();
    let builder = WebviewBuilder::new(LABEL, WebviewUrl::External(url))
        .initialization_script(SPOTIFY_EXTENSION_SCRIPT)
        .on_navigation(move |target| {
        if target.host_str() != Some("efxlve.local") {
            return true;
        }
        if target.path() == "/notif-close" {
            let _ = app_nav.emit("notif-overlay-act", serde_json::json!({ "act": "overlay-close" }));
            return false;
        }
        if let Some((act, id)) = crate::notif_overlay::notif_act_from_url(target) {
            let _ = app_nav.emit("notif-overlay-act", serde_json::json!({ "act": act, "id": id }));
        }
        false
    });
    let position = Position::Logical(LogicalPosition::new(x, y));
    let size = Size::Logical(LogicalSize::new(width.max(100.0), height.max(100.0)));

    // `add_child` posts to the main thread and waits; run it off the async
    // runtime so the UI never blocks on creation.
    let target = window.clone();
    let created = tokio::task::spawn_blocking(move || target.add_child(builder, position, size));
    created
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Creates the player on first use, then positions and shows it.
#[tauri::command]
pub async fn spotify_player_show(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    remember_rect(x, y, width, height);
    if let Some(view) = player(&app) {
        PARKED.store(false, Ordering::SeqCst);
        if SUSPENDED.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        view.set_bounds(rect_of(x, y, width, height))
            .map_err(|error| error.to_string())?;
        view.show().map_err(|error| error.to_string())?;
        return Ok(());
    }

    let pending = PENDING_URL.lock().ok().and_then(|mut slot| slot.take());
    let url = pending
        .and_then(|raw| raw.parse::<url::Url>().ok())
        .or_else(|| HOME_URL.parse::<url::Url>().ok())
        .ok_or_else(|| "bad_url".to_string())?;
    create_player(&app, url, x, y, width, height).await
}

/// Hides the player. A page that is making sound is parked off-screen and left
/// awake, because WebView2 suspends a hidden renderer and a suspended renderer
/// stops its own audio; every other page is suspended for the next visit.
#[tauri::command]
pub fn spotify_player_hide(app: AppHandle) {
    let Some(view) = player(&app) else {
        return;
    };
    PARKED.store(true, Ordering::SeqCst);
    if webview_power::is_playing_audio(&view) {
        if SUSPENDED.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        let (_, _, width, height) = last_rect();
        // Fully outside the window, at the size it was shown: shrinking the
        // page would reflow the player bar and lose its position readout.
        let _ = view.set_bounds(rect_of(-width - 32.0, -height - 32.0, width, height));
        let _ = view.show();
        return;
    }
    let _ = view.set_bounds(rect_of(PARK_RECT.0, PARK_RECT.1, PARK_RECT.2, PARK_RECT.3));
    let _ = view.show();
    if webview_power::suspend(&view) {
        SUSPENDED.store(true, Ordering::SeqCst);
    } else {
        let _ = view.hide();
    }
}

/// Closes the player page for good; the next visit recreates it. Used by the
/// task manager to hand the renderer's memory back.
#[tauri::command]
pub fn spotify_player_destroy(app: AppHandle) {
    SUSPENDED.store(false, Ordering::SeqCst);
    PARKED.store(false, Ordering::SeqCst);
    if let Some(view) = player(&app) {
        let _ = view.close();
    }
}

/// True while the player page exists (the task manager shows this).
pub fn player_alive(app: &AppHandle) -> bool {
    player(app).is_some()
}

/// Reloads the player page (a stuck sign-in or a stale session).
#[tauri::command]
pub fn spotify_player_reload(app: AppHandle) {
    if let Some(view) = player(&app) {
        if SUSPENDED.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        if let Ok(url) = HOME_URL.parse::<url::Url>() {
            let _ = view.navigate(url);
        }
    }
}

/// Drives the page's own player, for when it plays through its own engine
/// instead of the Connect receiver (`playpause` | `next` | `previous`).
#[tauri::command]
pub fn spotify_page_control(app: AppHandle, action: String) {
    let Some(view) = wake_parked(&app) else {
        return;
    };
    let js = format!(
        "window.__efxlveControl && window.__efxlveControl({})",
        serde_json::to_string(&action).unwrap_or_else(|_| "\"\"".to_string())
    );
    let _ = view.eval(&js);
}

/// Sets the embedded page's own volume (0–100), waking a parked page first.
/// Local page audio is controlled on the WebView2 audio session instead: it is
/// the value that actually reaches the speakers, independent of Spotify's own
/// media graph. A Connect sender (no local audio) still uses the page slider.
#[tauri::command]
pub async fn spotify_page_volume(app: AppHandle, value: i64) {
    let value = value.clamp(0, 100);
    let volume = value as f32 / 100.0;
    let view = player(&app);
    let local = view
        .as_ref()
        .map(|view| webview_power::is_playing_audio(view))
        .unwrap_or(false);
    if local {
        let applied = tauri::async_runtime::spawn_blocking(move || {
            crate::overlay::audio::set_webview_volume(volume)
        })
        .await
        .map(|result| result.is_ok())
        .unwrap_or(false);
        if applied {
            if let Some(view) = &view {
                // The session is the only attenuation for local page audio;
                // reset Spotify's internal volume so the two do not multiply.
                let _ = view.eval("window.__efxlveVolume && window.__efxlveVolume(100)");
            }
            return;
        }
    }
    let Some(view) = view.or_else(|| wake_parked(&app)) else {
        return;
    };
    let js = format!("window.__efxlveVolume && window.__efxlveVolume({value})");
    let _ = view.eval(&js);
}

/// Seeks the embedded page to a fraction of its track (0–1).
#[tauri::command]
pub fn spotify_page_seek(app: AppHandle, ratio: f64) {
    let Some(view) = wake_parked(&app) else {
        return;
    };
    let ratio = ratio.clamp(0.0, 1.0);
    let js = format!("window.__efxlveSeek && window.__efxlveSeek({ratio})");
    let _ = view.eval(&js);
}

/// The page's own playback, published in its URL fragment by
/// `spotify_extension.js` (`history.replaceState`, so no navigation).
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpotifyPageNow {
    title: String,
    artist: String,
    album: String,
    art: String,
    playing: bool,
    /// The renderer itself is producing sound. Spotify's web player keeps its
    /// Media Session paused while protected playback runs in WebView2, so the
    /// `playing` flag alone hides the sidebar player during real playback.
    #[serde(default)]
    audio: bool,
    /// The page's media element volume (0–100), when it exposes one.
    #[serde(default)]
    volume: Option<u32>,
    position_ms: u32,
    duration_ms: u32,
    /// A button press waiting for the launcher (its `id` runs each press once).
    command: Option<PageCommand>,
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageCommand {
    name: String,
    id: u64,
}

#[tauri::command]
pub fn spotify_page_now(app: AppHandle) -> Option<SpotifyPageNow> {
    // A suspended page's fragment is the last state before it went to sleep;
    // returning it would report a stale `playing` flag or replay a command.
    if SUSPENDED.load(Ordering::SeqCst) {
        return None;
    }
    let view = player(&app)?;
    let url = view.url().ok()?;
    let fragment = url.fragment()?;
    let raw = url::form_urlencoded::parse(fragment.as_bytes())
        .find(|(key, _)| key == "efxlve")
        .map(|(_, value)| value.into_owned())?;
    let mut now: SpotifyPageNow = serde_json::from_str(&raw).ok()?;
    // Media Session can stay paused while the renderer is actually making
    // sound; the WebView2 state is the authoritative answer for the sidebar
    // player and its equalizer.
    now.audio = webview_power::is_playing_audio(&view);
    Some(now)
}

/// Goes back one step in the player's own history (album -> artist -> search).
#[tauri::command]
pub fn spotify_player_back(app: AppHandle) {
    if SUSPENDED.load(Ordering::SeqCst) {
        return;
    }
    if let Some(view) = player(&app) {
        let _ = view.eval("history.back()");
    }
}

/// True when the embedded page already has a signed-in Spotify session.
///
/// The WebView2 cookie query pumps the window's message queue while it waits,
/// so it must not run on the main thread: Tauri documents the call as a
/// deadlock in synchronous commands and event handlers on Windows. Run it on
/// a blocking worker instead, and ask the main webview: it shares the
/// profile's cookie store with the player page and outlives it, while asking a
/// destroyed player page made Tauri's reply channel panic into `crash.log`.
pub(crate) async fn has_spotify_session(app: &AppHandle) -> bool {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || session_in_profile(&handle))
        .await
        .unwrap_or(false)
}

/// Worker-thread only; see [`has_spotify_session`].
fn session_in_profile(app: &AppHandle) -> bool {
    let Ok(url) = HOME_URL.parse::<url::Url>() else {
        return false;
    };
    let Some(webview) = app.get_webview("main") else {
        return false;
    };
    webview
        .cookies_for_url(url)
        .map(|cookies| {
            cookies
                .iter()
                .any(|cookie| cookie.name() == "sp_dc" && !cookie.value().is_empty())
        })
        .unwrap_or(false)
}

/// `spotify:track:<id>` / bare links -> an `open.spotify.com` URL.
fn spotify_web_url(url: &str) -> String {
    if let Some(rest) = url.strip_prefix("spotify:") {
        if rest.is_empty() {
            return HOME_URL.to_string();
        }
        return format!("https://open.spotify.com/{}", rest.replace(':', "/"));
    }
    if url.starts_with("https://open.spotify.com/") || url.starts_with("http://open.spotify.com/") {
        return url.to_string();
    }
    HOME_URL.to_string()
}

/// True when the embedded Spotify page is signed in (drives the sidebar
/// player's visibility).
#[tauri::command]
pub async fn spotify_signed_in(app: AppHandle) -> bool {
    has_spotify_session(&app).await
}

/// Opens a Spotify link in the launcher's embedded player and brings the
/// launcher forward. Returns `false` when the embedded player has no Spotify
/// session yet, so the caller can fall back to the browser.
#[tauri::command]
pub async fn spotify_open_in_launcher(app: AppHandle, url: String) -> Result<bool, String> {
    if !has_spotify_session(&app).await {
        return Ok(false);
    }
    let target = spotify_web_url(&url);

    // The launcher takes over: drop the overlay and pull the window forward.
    crate::overlay::overlay_hide(app.clone());
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
    // The launcher frontend switches to the Spotify page and repositions the
    // child webview.
    let _ = app.emit_to("main", "spotify-open", target.clone());

    if let Some(view) = player(&app) {
        PARKED.store(false, Ordering::SeqCst);
        if SUSPENDED.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        if let Ok(parsed) = target.parse::<url::Url>() {
            let _ = view.navigate(parsed);
        }
        let _ = view.show();
    } else if let Ok(mut slot) = PENDING_URL.lock() {
        // Created on the next `spotify_player_show` with this URL.
        *slot = Some(target);
    }
    Ok(true)
}
