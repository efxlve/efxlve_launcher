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

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewBuilder, WebviewUrl};
use tauri_plugin_opener::OpenerExt;

use crate::{child_webview, webview_power};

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
static CREATING: AtomicBool = AtomicBool::new(false);
static WANT_VISIBLE: AtomicBool = AtomicBool::new(false);
static LAST_ACTIVE: AtomicU64 = AtomicU64::new(0);

fn touch_active() {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    LAST_ACTIVE.store(now, Ordering::Relaxed);
}

fn is_spotify_auth_popup(url: &url::Url) -> bool {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    host == "accounts.spotify.com"
        || host == "accounts.google.com"
        || host.ends_with(".accounts.google.com")
        || host == "appleid.apple.com"
        || host == "www.facebook.com"
        || host == "m.facebook.com"
}

fn is_spotify_host(url: &url::Url) -> bool {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    host == "open.spotify.com" || host == "spotify.com" || host.ends_with(".spotify.com")
}

fn fragment_playing(view: &tauri::Webview) -> bool {
    let Ok(url) = view.url() else {
        return false;
    };
    let Some(fragment) = url.fragment() else {
        return false;
    };
    url::form_urlencoded::parse(fragment.as_bytes())
        .find(|(key, _)| key == "efxlve")
        .and_then(|(_, value)| serde_json::from_str::<serde_json::Value>(&value).ok())
        .and_then(|val| val.get("playing").and_then(serde_json::Value::as_bool))
        .unwrap_or(false)
}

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
        child_webview::park(
            &view,
            -width - 32.0,
            -height - 32.0,
            width.max(100.0),
            height.max(100.0),
        );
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
    let app_popup = app.clone();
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
        })
        .on_new_window(move |target_url, _features| {
            if !matches!(target_url.scheme(), "http" | "https") {
                return tauri::webview::NewWindowResponse::Deny;
            }
            if is_spotify_auth_popup(&target_url) {
                return tauri::webview::NewWindowResponse::Allow;
            }
            if is_spotify_host(&target_url) {
                if let Some(view) = player(&app_popup) {
                    let _ = view.navigate(target_url);
                }
            } else {
                let _ = app_popup.opener().open_url(target_url.as_str(), None::<&str>);
            }
            tauri::webview::NewWindowResponse::Deny
        });

    child_webview::add_child(
        &window,
        builder,
        x,
        y,
        width.max(100.0),
        height.max(100.0),
        true,
    )
    .await?;
    crate::notif_overlay::raise_if_open_soon(&window);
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
    WANT_VISIBLE.store(true, Ordering::SeqCst);
    touch_active();
    if let Some(view) = player(&app) {
        PARKED.store(false, Ordering::SeqCst);
        if SUSPENDED.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        child_webview::show_at(&view, x, y, width.max(100.0), height.max(100.0))?;
        if let Some(window) = app.get_window("main") {
            crate::notif_overlay::raise_if_open_soon(&window);
        }
        return Ok(());
    }
    if CREATING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }

    let pending = PENDING_URL.lock().ok().and_then(|mut slot| slot.take());
    let url = pending
        .and_then(|raw| raw.parse::<url::Url>().ok())
        .or_else(|| HOME_URL.parse::<url::Url>().ok())
        .ok_or_else(|| "bad_url".to_string())?;
    let result = create_player(&app, url, x, y, width, height).await;
    CREATING.store(false, Ordering::SeqCst);
    result?;
    if !WANT_VISIBLE.load(Ordering::SeqCst) {
        spotify_player_hide(app);
    } else if let Some(view) = player(&app) {
        let (rx, ry, rw, rh) = last_rect();
        PARKED.store(false, Ordering::SeqCst);
        let _ = child_webview::show_at(&view, rx, ry, rw.max(100.0), rh.max(100.0));
    }
    Ok(())
}

/// Hides the player. A page that is making sound is parked off-screen and left
/// awake, because WebView2 suspends a hidden renderer and a suspended renderer
/// stops its own audio; every other page is suspended for the next visit.
#[tauri::command]
pub fn spotify_player_hide(app: AppHandle) {
    WANT_VISIBLE.store(false, Ordering::SeqCst);
    touch_active();
    let Some(view) = player(&app) else {
        return;
    };
    PARKED.store(true, Ordering::SeqCst);
    if webview_power::is_playing_audio(&view) || fragment_playing(&view) {
        if SUSPENDED.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        let (_, _, width, height) = last_rect();
        // Fully outside the window, at the size it was shown: shrinking the
        // page would reflow the player bar and lose its position readout.
        child_webview::park(
            &view,
            -width - 32.0,
            -height - 32.0,
            width.max(100.0),
            height.max(100.0),
        );
        return;
    }
    child_webview::park(
        &view,
        PARK_RECT.0,
        PARK_RECT.1,
        PARK_RECT.2.max(100.0),
        PARK_RECT.3.max(100.0),
    );
    if webview_power::suspend(&view) {
        SUSPENDED.store(true, Ordering::SeqCst);
    } else {
        let _ = child_webview::hide(&view);
    }
}

/// Closes the player page for good; the next visit recreates it. Used by the
/// task manager to hand the renderer's memory back.
#[tauri::command]
pub fn spotify_player_destroy(app: AppHandle) {
    SUSPENDED.store(false, Ordering::SeqCst);
    PARKED.store(false, Ordering::SeqCst);
    CREATING.store(false, Ordering::SeqCst);
    WANT_VISIBLE.store(false, Ordering::SeqCst);
    if let Some(view) = player(&app) {
        let _ = view.close();
    }
    let _ = app.emit("media-destroyed", serde_json::json!({ "service": "spotify" }));
}

/// Suspends a silent Spotify web player when the main window hides or minimizes
/// to the tray; an audible page stays awake.
pub(crate) fn set_idle_suspended(app: &AppHandle, suspended: bool) {
    let Some(view) = player(app) else {
        return;
    };
    if suspended {
        if webview_power::is_playing_audio(&view) || fragment_playing(&view) {
            return;
        }
        if !SUSPENDED.load(Ordering::SeqCst) && webview_power::suspend(&view) {
            SUSPENDED.store(true, Ordering::SeqCst);
        }
    } else if WANT_VISIBLE.load(Ordering::SeqCst) {
        if SUSPENDED.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
    }
}

/// Returns the current Spotify web page URL without our `#efxlve=` state fragment.
#[tauri::command]
pub fn spotify_current_url(app: AppHandle) -> Option<String> {
    let view = player(&app)?;
    let mut url = view.url().ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    if url
        .fragment()
        .is_some_and(|fragment| fragment.starts_with("efxlve="))
    {
        url.set_fragment(None);
    }
    Some(url.to_string())
}

/// Closes a hidden, silent Spotify web renderer that has been idle past
/// `max_idle_secs` to hand its WebView2 memory back to the OS.
pub(crate) fn reap_idle(app: &AppHandle, max_idle_secs: u64) {
    if max_idle_secs == 0 {
        return;
    }
    let Some(view) = player(app) else {
        return;
    };
    if WANT_VISIBLE.load(Ordering::SeqCst)
        || webview_power::is_playing_audio(&view)
        || fragment_playing(&view)
    {
        touch_active();
        return;
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let last = LAST_ACTIVE.load(Ordering::Relaxed);
    if last == 0 {
        touch_active();
        return;
    }
    if now.saturating_sub(last) >= max_idle_secs {
        spotify_player_destroy(app.clone());
    }
}

/// True while the player page exists (the task manager shows this).
pub fn player_alive(app: &AppHandle) -> bool {
    player(app).is_some()
}

/// Reloads the current page in place (a stuck sign-in or stale session).
#[tauri::command]
pub fn spotify_player_reload(app: AppHandle) {
    if let Some(view) = player(&app) {
        if SUSPENDED.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        let _ = view.reload();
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
    pub(crate) title: String,
    pub(crate) artist: String,
    pub(crate) album: String,
    pub(crate) art: String,
    pub(crate) playing: bool,
    /// The renderer itself is producing sound. Spotify's web player keeps its
    /// Media Session paused while protected playback runs in WebView2, so the
    /// `playing` flag alone hides the sidebar player during real playback.
    #[serde(default)]
    pub(crate) audio: bool,
    pub(crate) position_ms: u32,
    pub(crate) duration_ms: u32,
    /// A button press waiting for the launcher (its `id` runs each press once).
    pub(crate) command: Option<PageCommand>,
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

/// True when the embedded Spotify page is signed in or the Connect receiver is
/// paired (drives the sidebar player's visibility).
#[tauri::command]
pub async fn spotify_signed_in(app: AppHandle) -> bool {
    has_spotify_session(&app).await || crate::spotify::playback::status(&app).paired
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
        let _ = child_webview::show(&view);
    } else if let Ok(mut slot) = PENDING_URL.lock() {
        // Created on the next `spotify_player_show` with this URL.
        *slot = Some(target);
    }
    Ok(true)
}
