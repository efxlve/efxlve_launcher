//! Embedded YouTube and YouTube Music pages for the launcher's media center.
//!
//! Both services play through a normal HTML5 `<video>` element with MSE, so the
//! webview itself is the player: no Widevine, no extra audio engine and no
//! Premium requirement. The child webview is positioned by the frontend (slot
//! rectangle) and hidden whenever the user leaves the media page or a modal
//! covers it.
//!
//! A page that keeps making sound is parked off-screen instead of suspended:
//! WebView2 suspension stops the renderer, and with it the audio. The page
//! script publishes its state in the URL fragment (`#efxlve=<json>`), the same
//! channel the Spotify page uses, because a remote page must never get the
//! launcher's IPC bridge.
//!
//! YouTube's own popups (channel links and the account chooser) stay denied: a
//! child webview cannot host a second window, and YouTube's main sign-in button
//! navigates in place.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Webview, WebviewBuilder, WebviewUrl};

use crate::{child_webview, webview_power};

/// Off-screen sliver while the page is suspended; a delayed platform call must
/// not leave the full-size child covering the next page.
const PARK_RECT: (f64, f64, f64, f64) = (-400.0, -400.0, 100.0, 100.0);

/// Page script shared by both services (`media_extension.js`).
const MEDIA_EXTENSION_SCRIPT: &str = include_str!("media_extension.js");

#[derive(Clone, Copy, PartialEq, Eq)]
enum Service {
    YouTubeMusic,
    YouTube,
}

impl Service {
    fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "ytmusic" => Ok(Self::YouTubeMusic),
            "youtube" => Ok(Self::YouTube),
            _ => Err("bad_media_service".to_string()),
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::YouTubeMusic => "ytmusic-player",
            Self::YouTube => "youtube-player",
        }
    }

    fn home_url(self) -> &'static str {
        match self {
            Self::YouTubeMusic => "https://music.youtube.com/",
            Self::YouTube => "https://www.youtube.com/",
        }
    }

    fn state(self) -> &'static PageState {
        match self {
            Self::YouTubeMusic => &YTMUSIC_STATE,
            Self::YouTube => &YOUTUBE_STATE,
        }
    }
}

/// Per-service visibility state. Two pages share the same code but keep their
/// own rectangle and suspension flags.
struct PageState {
    suspended: AtomicBool,
    parked: AtomicBool,
    creating: AtomicBool,
    last_rect: Mutex<Option<(f64, f64, f64, f64)>>,
}

impl PageState {
    const fn new() -> Self {
        Self {
            suspended: AtomicBool::new(false),
            parked: AtomicBool::new(false),
            creating: AtomicBool::new(false),
            last_rect: Mutex::new(None),
        }
    }

    fn remember(&self, x: f64, y: f64, width: f64, height: f64) {
        if let Ok(mut slot) = self.last_rect.lock() {
            *slot = Some((x, y, width, height));
        }
    }

    fn last(&self) -> (f64, f64, f64, f64) {
        self.last_rect
            .lock()
            .ok()
            .and_then(|guard| *guard)
            .unwrap_or((0.0, 0.0, 1024.0, 640.0))
    }
}

static YTMUSIC_STATE: PageState = PageState::new();
static YOUTUBE_STATE: PageState = PageState::new();

fn player(app: &AppHandle, service: Service) -> Option<Webview> {
    app.get_window("main")?
        .webviews()
        .into_iter()
        .find(|view| view.label() == service.label())
}

/// Wakes a parked page for a transport/volume command. A suspended page is
/// resumed at its last full-size rectangle, because the player's buttons are
/// not in the DOM while the viewport is the park sliver.
fn wake_parked(app: &AppHandle, service: Service) -> Option<Webview> {
    let view = player(app, service)?;
    let state = service.state();
    if state.suspended.swap(false, Ordering::SeqCst) {
        let _ = webview_power::resume(&view);
    }
    if state.parked.load(Ordering::SeqCst) {
        let (_, _, width, height) = state.last();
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

/// Lowers or restores the DASH video quality while the page is parked.
fn set_parked_quality(view: &Webview, parked: bool) {
    let js = format!("window.__efxlveMediaPark && window.__efxlveMediaPark({parked})");
    let _ = view.eval(&js);
}

/// Creates the child webview at the service's home page and the given rectangle.
async fn create_player(
    app: &AppHandle,
    service: Service,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "no_main_window".to_string())?;
    let url = service
        .home_url()
        .parse::<url::Url>()
        .map_err(|_| "bad_url".to_string())?;
    // Never pass `additional_browser_args` to a child webview builder. Any
    // navigation to the app's fake host is intercepted: the notifications
    // dropdown arms a click-away on this child, and the page must never follow
    // that URL for real.
    let app_nav = app.clone();
    let builder = WebviewBuilder::new(service.label(), WebviewUrl::External(url))
        .initialization_script(MEDIA_EXTENSION_SCRIPT)
        .on_navigation(move |target| {
            if target.host_str() != Some("efxlve.local") {
                return true;
            }
            if target.path() == "/notif-close" {
                let _ = app_nav.emit(
                    "notif-overlay-act",
                    serde_json::json!({ "act": "overlay-close" }),
                );
                return false;
            }
            if let Some((act, id)) = crate::notif_overlay::notif_act_from_url(target) {
                let _ = app_nav.emit(
                    "notif-overlay-act",
                    serde_json::json!({ "act": act, "id": id }),
                );
            }
            false
        })
        .on_new_window(|_url, _features| tauri::webview::NewWindowResponse::Deny);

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

/// Creates the page on first use, then positions and shows it.
#[tauri::command]
pub async fn youtube_player_show(
    app: AppHandle,
    service: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let service = Service::parse(&service)?;
    let state = service.state();
    state.remember(x, y, width, height);
    if let Some(view) = player(&app, service) {
        state.parked.store(false, Ordering::SeqCst);
        if state.suspended.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        if service == Service::YouTube {
            set_parked_quality(&view, false);
        }
        child_webview::show_at(&view, x, y, width.max(100.0), height.max(100.0))?;
        if let Some(window) = app.get_window("main") {
            crate::notif_overlay::raise_if_open_soon(&window);
        }
        return Ok(());
    }
    // Two frames can ask for the same page before the first creation lands;
    // the second call must not try to add a second child with the same label.
    if state.creating.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let result = create_player(&app, service, x, y, width, height).await;
    state.creating.store(false, Ordering::SeqCst);
    result
}

/// Hides the page. A page that is making sound is parked off-screen and left
/// awake, because WebView2 suspends a hidden renderer and a suspended renderer
/// stops its own audio; every other page is suspended for the next visit.
#[tauri::command]
pub fn youtube_player_hide(app: AppHandle, service: String) {
    let Ok(service) = Service::parse(&service) else {
        return;
    };
    let Some(view) = player(&app, service) else {
        return;
    };
    let state = service.state();
    state.parked.store(true, Ordering::SeqCst);
    if webview_power::is_playing_audio(&view) || fragment_playing(&view) {
        if state.suspended.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        let (_, _, width, height) = state.last();
        // Fully outside the window, at the size it was shown: shrinking the
        // page would reflow the player bar and lose its position readout.
        if service == Service::YouTube {
            set_parked_quality(&view, true);
        }
        child_webview::park(
            &view,
            -width - 32.0,
            -height - 32.0,
            width.max(100.0),
            height.max(100.0),
        );
        return;
    }
    if service == Service::YouTube {
        set_parked_quality(&view, false);
    }
    child_webview::park(
        &view,
        PARK_RECT.0,
        PARK_RECT.1,
        PARK_RECT.2.max(100.0),
        PARK_RECT.3.max(100.0),
    );
    if webview_power::suspend(&view) {
        state.suspended.store(true, Ordering::SeqCst);
    } else {
        let _ = child_webview::hide(&view);
    }
}

/// Closes the page for good; the next visit recreates it. Used by the task
/// manager to hand the renderer's memory back.
#[tauri::command]
pub fn youtube_player_destroy(app: AppHandle, service: String) {
    let Ok(service) = Service::parse(&service) else {
        return;
    };
    let state = service.state();
    state.suspended.store(false, Ordering::SeqCst);
    state.parked.store(false, Ordering::SeqCst);
    if let Some(view) = player(&app, service) {
        let _ = view.close();
    }
}

/// True while the page exists (the task manager shows this).
pub fn player_alive(app: &AppHandle, service: &str) -> bool {
    Service::parse(service)
        .ok()
        .and_then(|service| player(app, service))
        .is_some()
}

/// Reloads the page (a stuck sign-in or a stale session).
#[tauri::command]
pub fn youtube_player_reload(app: AppHandle, service: String) {
    let Ok(service) = Service::parse(&service) else {
        return;
    };
    if let Some(view) = player(&app, service) {
        let state = service.state();
        if state.suspended.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        if let Ok(url) = service.home_url().parse::<url::Url>() {
            let _ = view.navigate(url);
        }
    }
}

/// Goes back one step in the page's own history.
#[tauri::command]
pub fn youtube_player_back(app: AppHandle, service: String) {
    let Ok(service) = Service::parse(&service) else {
        return;
    };
    if service.state().suspended.load(Ordering::SeqCst) {
        return;
    }
    if let Some(view) = player(&app, service) {
        let _ = view.eval("history.back()");
    }
}

/// What the page published in its URL fragment, plus the renderer's own audio
/// flag (Media Session can report paused while the page still makes sound).
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaPageNow {
    #[serde(default)]
    title: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    album: String,
    #[serde(default)]
    art: String,
    #[serde(default)]
    playing: bool,
    /// Filled in by the backend; the page cannot see the renderer state.
    #[serde(default)]
    audio: bool,
    #[serde(default)]
    position_ms: u64,
    #[serde(default)]
    duration_ms: u64,
    #[serde(default)]
    volume_percent: u8,
    #[serde(default)]
    muted: bool,
    #[serde(default = "one")]
    rate: f64,
    #[serde(default)]
    is_live: bool,
    #[serde(default)]
    is_ad: bool,
    #[serde(default)]
    can_skip_ad: bool,
    #[serde(default)]
    url: String,
}

fn one() -> f64 {
    1.0
}

/// The fragment payload, if the page has published one.
fn fragment_now(view: &Webview) -> Option<MediaPageNow> {
    let url = view.url().ok()?;
    let fragment = url.fragment()?;
    let raw = url::form_urlencoded::parse(fragment.as_bytes())
        .find(|(key, _)| key == "efxlve")
        .map(|(_, value)| value.into_owned())?;
    serde_json::from_str(&raw).ok()
}

/// True while the page state says a video is playing (Linux has no WebView2
/// audio probe, so the page's own flag is the fallback there).
fn fragment_playing(view: &Webview) -> bool {
    fragment_now(view).map(|now| now.playing).unwrap_or(false)
}

#[tauri::command]
pub fn youtube_page_now(app: AppHandle, service: String) -> Option<MediaPageNow> {
    let service = Service::parse(&service).ok()?;
    let suspended = service.state().suspended.load(Ordering::SeqCst);
    let view = player(&app, service)?;
    // A suspended page is paused, and its fragment is the pause point. Keep
    // returning it so the mini player and the overlay can show the track and
    // wake the renderer when the user presses play. The audio probe is skipped
    // because a suspended renderer has no active audio.
    let mut now = fragment_now(&view)?;
    now.audio = !suspended && webview_power::is_playing_audio(&view);
    now.url = now.url.split('#').next().unwrap_or("").to_string();
    Some(now)
}

/// Drives the page's own player (`playpause`, `next`, `previous`, `skipad`,
/// `seek`, `volume`, `mute`, `rate`, `like`).
#[tauri::command]
pub fn youtube_page_control(
    app: AppHandle,
    service: String,
    action: String,
    value: Option<f64>,
) -> Result<(), String> {
    let service = Service::parse(&service)?;
    let allowed = matches!(
        action.as_str(),
        "playpause"
            | "play"
            | "pause"
            | "next"
            | "previous"
            | "skipad"
            | "seek"
            | "volume"
            | "mute"
            | "rate"
            | "like"
    );
    if !allowed {
        return Err("bad_media_action".to_string());
    }
    let view = wake_parked(&app, service).ok_or_else(|| "no_media_page".to_string())?;
    let js = format!(
        "window.__efxlveMediaControl && window.__efxlveMediaControl({}, {})",
        serde_json::to_string(&action).unwrap_or_else(|_| "\"\"".to_string()),
        value
            .map(|value| value.to_string())
            .unwrap_or_else(|| "null".to_string())
    );
    view.eval(&js).map_err(|error| error.to_string())
}

/// Seeks the page to a fraction of the current video (0–1).
#[tauri::command]
pub fn youtube_page_seek(app: AppHandle, service: String, ratio: f64) -> Result<(), String> {
    let service = Service::parse(&service)?;
    let view = wake_parked(&app, service).ok_or_else(|| "no_media_page".to_string())?;
    let ratio = ratio.clamp(0.0, 1.0);
    view.eval(&format!(
        "window.__efxlveMediaSeek && window.__efxlveMediaSeek({ratio})"
    ))
    .map_err(|error| error.to_string())
}

/// Brings the launcher forward on a service's tab (the overlay's Open Player).
#[tauri::command]
pub fn media_open_in_launcher(app: AppHandle, service: String) -> Result<(), String> {
    let service = Service::parse(&service)?;
    crate::overlay::overlay_hide(app.clone());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    let service = match service {
        Service::YouTubeMusic => "ytmusic",
        Service::YouTube => "youtube",
    };
    app.emit_to("main", "media-open", service)
        .map_err(|error| error.to_string())
}
