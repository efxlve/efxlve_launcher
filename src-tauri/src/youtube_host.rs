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

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Webview, WebviewBuilder, WebviewUrl};

use crate::{child_webview, webview_power};

/// Off-screen sliver while the page is suspended; a delayed platform call must
/// not leave the full-size child covering the next page.
const PARK_RECT: (f64, f64, f64, f64) = (-400.0, -400.0, 100.0, 100.0);

/// Page script shared by both services (`media_extension.js`).
const MEDIA_EXTENSION_SCRIPT: &str = include_str!("media_extension.js");
/// Page script for the overlay's library/search (`media_library.js`).
const MEDIA_LIBRARY_SCRIPT: &str = include_str!("media_library.js");

/// Request ids for the library bridge, and the results the page sent back.
static NEXT_LIBRARY_REQUEST: AtomicU64 = AtomicU64::new(1);
static LIBRARY_RESULTS: Mutex<Vec<(u64, Value)>> = Mutex::new(Vec::new());

fn store_library_result(id: u64, value: Value) {
    if let Ok(mut results) = LIBRARY_RESULTS.lock() {
        // A timed-out request may answer late; keep the table small.
        if results.len() >= 8 {
            results.remove(0);
        }
        results.push((id, value));
    }
}

fn take_library_result(id: u64) -> Option<Value> {
    let mut results = LIBRARY_RESULTS.lock().ok()?;
    let index = results.iter().position(|(request, _)| *request == id)?;
    Some(results.remove(index).1)
}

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

    fn as_str(self) -> &'static str {
        match self {
            Self::YouTubeMusic => "ytmusic",
            Self::YouTube => "youtube",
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

    /// Validates that a restored URL belongs to this service's own origin.
    fn allows_url(self, url: &url::Url) -> bool {
        if !matches!(url.scheme(), "http" | "https") {
            return false;
        }
        let Some(host) = url.host_str().map(|h| h.to_ascii_lowercase()) else {
            return false;
        };
        match self {
            Self::YouTubeMusic => host == "music.youtube.com",
            Self::YouTube => host == "youtube.com" || host == "www.youtube.com" || host == "m.youtube.com",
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
    /// True while the Player page wants this service shown on screen.
    want_visible: AtomicBool,
    /// Bumped on every `open_media_at` so a delayed play/seek never hits a newer track.
    play_gen: AtomicU64,
    /// Unix epoch seconds when the tab was last shown or heard making audio.
    last_active: AtomicU64,
    last_rect: Mutex<Option<(f64, f64, f64, f64)>>,
}

impl PageState {
    const fn new() -> Self {
        Self {
            suspended: AtomicBool::new(false),
            parked: AtomicBool::new(false),
            creating: AtomicBool::new(false),
            want_visible: AtomicBool::new(false),
            play_gen: AtomicU64::new(0),
            last_active: AtomicU64::new(0),
            last_rect: Mutex::new(None),
        }
    }

    fn touch(&self) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        self.last_active.store(now, Ordering::Relaxed);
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

/// Google account chooser / 2FA popups that should navigate in place instead
/// of being silently dropped by `NewWindowResponse::Deny`.
pub(crate) fn is_google_auth_url(url: &url::Url) -> bool {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    host == "accounts.google.com"
        || host.ends_with(".accounts.google.com")
        || host == "myaccount.google.com"
}

/// Formats an optional JS numeric argument, rejecting NaN and Infinity.
fn format_js_number(value: Option<f64>) -> String {
    match value.filter(|v| v.is_finite()) {
        Some(v) => v.to_string(),
        None => "null".to_string(),
    }
}

/// Clamps a seek ratio to `[0.0, 1.0]`, falling back to `0.0` for NaN/Infinity.
fn safe_ratio(ratio: f64) -> f64 {
    if ratio.is_finite() {
        ratio.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Creates the child webview at the service's start/home page and the given rectangle.
async fn create_player(
    app: &AppHandle,
    service: Service,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
    start: Option<url::Url>,
) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "no_main_window".to_string())?;
    let url = match start {
        Some(url) if service.allows_url(&url) => url,
        _ => service
            .home_url()
            .parse::<url::Url>()
            .map_err(|_| "bad_url".to_string())?,
    };
    // Never pass `additional_browser_args` to a child webview builder. Any
    // navigation to the app's fake host is intercepted: the notifications
    // dropdown arms a click-away on this child, and the page must never follow
    // that URL for real. `/media-result` carries the overlay's library answer.
    let app_nav = app.clone();
    let app_popup = app.clone();
    let builder = WebviewBuilder::new(service.label(), WebviewUrl::External(url))
        .initialization_script(MEDIA_EXTENSION_SCRIPT)
        .initialization_script(MEDIA_LIBRARY_SCRIPT)
        .initialization_script(crate::couch_pointer::POINTER_SCRIPT)
        .on_navigation(move |target| {
            if target.host_str() != Some("efxlve.local") {
                return crate::child_webview::is_allowed_child_scheme(target.scheme());
            }
            if target.path() == "/media-result" {
                let mut id = 0u64;
                let mut data = String::new();
                for (key, value) in target.query_pairs() {
                    if key == "id" {
                        id = value.parse().unwrap_or(0);
                    } else if key == "data" {
                        data = value.into_owned();
                    }
                }
                if id > 0 && !data.is_empty() {
                    if let Ok(value) = serde_json::from_str::<Value>(&data) {
                        store_library_result(id, value);
                    }
                }
                return false;
            }
            if target.path() == "/notif-close" {
                let _ = app_nav.emit(
                    "notif-overlay-act",
                    serde_json::json!({ "act": "overlay-close" }),
                );
                return false;
            }
            // `/act` is owned by the notification overlay's local child. A
            // remote media page must not be able to synthesize launcher clicks.
            false
        })
        .on_new_window(move |target_url, _features| {
            // Google 2FA / account-chooser popups cannot open a child window,
            // so route them into the same page instead of dropping sign-in.
            if is_google_auth_url(&target_url) {
                if let Some(view) = player(&app_popup, service) {
                    let _ = view.navigate(target_url);
                }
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
        visible,
    )
    .await?;
    if visible {
        crate::notif_overlay::raise_if_open_soon(&window);
    }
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
    url: Option<String>,
) -> Result<(), String> {
    let service = Service::parse(&service)?;
    let start = url.and_then(|raw| raw.parse::<url::Url>().ok());
    let state = service.state();
    state.remember(x, y, width, height);
    state.want_visible.store(true, Ordering::SeqCst);
    state.touch();
    if let Some(view) = player(&app, service) {
        state.parked.store(false, Ordering::SeqCst);
        // The flag can lag behind the controller after a library request or a
        // crashed wake; resuming unconditionally keeps the renderer visible.
        state.suspended.store(false, Ordering::SeqCst);
        let _ = webview_power::resume(&view);
        if service == Service::YouTube {
            set_parked_quality(&view, false);
        }
        child_webview::show_at(&view, x, y, width.max(100.0), height.max(100.0))?;
        if let Some(window) = app.get_window("main") {
            crate::notif_overlay::raise_if_open_soon(&window);
        }
        return Ok(());
    }
    // Two frames (or a background library creation) can race on the same page;
    // the creator checks `want_visible` as soon as creation lands.
    if state.creating.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let result = create_player(&app, service, x, y, width, height, true, start).await;
    state.creating.store(false, Ordering::SeqCst);
    result?;
    if !state.want_visible.load(Ordering::SeqCst) {
        youtube_player_hide(app, match service {
            Service::YouTubeMusic => "ytmusic".to_string(),
            Service::YouTube => "youtube".to_string(),
        });
    } else if let Some(view) = player(&app, service) {
        let (rx, ry, rw, rh) = state.last();
        state.parked.store(false, Ordering::SeqCst);
        let _ = child_webview::show_at(&view, rx, ry, rw.max(100.0), rh.max(100.0));
    }
    Ok(())
}

/// Hides the page. A page that is making sound is parked off-screen and left
/// awake, because WebView2 suspends a hidden renderer and a suspended renderer
/// stops its own audio; every other page is suspended for the next visit.
#[tauri::command]
pub fn youtube_player_hide(app: AppHandle, service: String) {
    let Ok(service) = Service::parse(&service) else {
        return;
    };
    let state = service.state();
    state.want_visible.store(false, Ordering::SeqCst);
    state.touch();
    let Some(view) = player(&app, service) else {
        return;
    };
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

/// Suspends silent media pages when the main window hides or minimizes to the
/// tray; pages that are actively producing audio stay awake (and YouTube drops
/// to 144p while hidden to protect game FPS).
pub(crate) fn set_idle_suspended(app: &AppHandle, suspended: bool) {
    for service in [Service::YouTubeMusic, Service::YouTube] {
        let Some(view) = player(app, service) else {
            continue;
        };
        let state = service.state();
        if suspended {
            if webview_power::is_playing_audio(&view) || fragment_playing(&view) {
                if service == Service::YouTube {
                    set_parked_quality(&view, true);
                }
                continue;
            }
            if !state.suspended.load(Ordering::SeqCst) && webview_power::suspend(&view) {
                state.suspended.store(true, Ordering::SeqCst);
            }
        } else if state.want_visible.load(Ordering::SeqCst) {
            if state.suspended.swap(false, Ordering::SeqCst) {
                let _ = webview_power::resume(&view);
            }
            if service == Service::YouTube {
                set_parked_quality(&view, false);
            }
        }
    }
}

/// Pauses an existing media page without waking a destroyed one (used when PiP
/// takes over playback so audio never doubles).
pub(crate) fn pause_if_alive(app: &AppHandle, service: &str) {
    let Ok(service) = Service::parse(service) else {
        return;
    };
    let Some(view) = player(app, service) else {
        return;
    };
    if service.state().suspended.load(Ordering::SeqCst) {
        return;
    }
    let _ = view.eval("window.__efxlveMediaControl && window.__efxlveMediaControl('pause', null)");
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
    state.want_visible.store(false, Ordering::SeqCst);
    state.play_gen.fetch_add(1, Ordering::SeqCst);
    if let Some(view) = player(&app, service) {
        let _ = view.close();
    }
    let _ = app.emit("media-destroyed", serde_json::json!({ "service": service.as_str() }));
}

/// Returns the current page URL without our `#efxlve=` state fragment, for
/// "Open in browser" and last-page restore.
#[tauri::command]
pub fn youtube_current_url(app: AppHandle, service: String) -> Option<String> {
    let service = Service::parse(&service).ok()?;
    let view = player(&app, service)?;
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

/// Closes hidden, silent YouTube / YT Music webviews that have been idle longer
/// than `max_idle_secs`, emitting their last clean URL so the next visit resumes.
pub(crate) fn reap_idle(app: &AppHandle, max_idle_secs: u64) {
    if max_idle_secs == 0 {
        return;
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    for service in [Service::YouTubeMusic, Service::YouTube] {
        let Some(view) = player(app, service) else {
            continue;
        };
        let state = service.state();
        if state.want_visible.load(Ordering::SeqCst)
            || crate::youtube_pip::owns_service(app, service.as_str())
        {
            state.touch();
            continue;
        }
        if webview_power::is_playing_audio(&view) || fragment_playing(&view) {
            state.touch();
            continue;
        }
        let last = state.last_active.load(Ordering::Relaxed);
        if last == 0 {
            state.touch();
            continue;
        }
        if now.saturating_sub(last) >= max_idle_secs {
            if let Some(clean_url) = youtube_current_url(app.clone(), service.as_str().to_string()) {
                let _ = app.emit(
                    "app-url-remember",
                    serde_json::json!({ "service": service.as_str(), "url": clean_url }),
                );
            }
            youtube_player_destroy(app.clone(), service.as_str().to_string());
        }
    }
}

/// True while the page exists (the task manager shows this).
pub fn player_alive(app: &AppHandle, service: &str) -> bool {
    Service::parse(service)
        .ok()
        .and_then(|service| player(app, service))
        .is_some()
}

/// Reloads the current page in place without losing the active video or playlist.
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
        let _ = view.reload();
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
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) artist: String,
    #[serde(default)]
    pub(crate) album: String,
    #[serde(default)]
    pub(crate) art: String,
    #[serde(default)]
    pub(crate) playing: bool,
    /// Filled in by the backend; the page cannot see the renderer state.
    #[serde(default)]
    pub(crate) audio: bool,
    #[serde(default)]
    pub(crate) position_ms: u64,
    #[serde(default)]
    pub(crate) duration_ms: u64,
    #[serde(default)]
    pub(crate) video_id: String,
    #[serde(default)]
    pub(crate) volume_percent: u8,
    #[serde(default)]
    pub(crate) muted: bool,
    #[serde(default = "one")]
    pub(crate) rate: f64,
    #[serde(default)]
    pub(crate) is_live: bool,
    #[serde(default)]
    pub(crate) is_ad: bool,
    #[serde(default)]
    pub(crate) can_skip_ad: bool,
    #[serde(default)]
    pub(crate) url: String,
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

/// Snapshot of what a Player tab currently has open, used by the PiP watcher
/// to follow newly clicked videos without hijacking home-feed hover previews.
pub(crate) struct WatchSnapshot {
    pub video_id: String,
    pub playlist_id: Option<String>,
    pub position_ms: u64,
    pub playing: bool,
    pub on_watch_url: bool,
}

fn video_id_from_url(url: &url::Url) -> Option<String> {
    if let Some((_, value)) = url.query_pairs().find(|(key, _)| key == "v") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    let path = url.path();
    for prefix in ["/shorts/", "/live/"] {
        if let Some(rest) = path.strip_prefix(prefix) {
            if let Some(segment) = rest.split('/').next().map(str::trim).filter(|s| !s.is_empty()) {
                return Some(segment.to_string());
            }
        }
    }
    None
}

fn playlist_id_from_url(url: &url::Url) -> Option<String> {
    url.query_pairs()
        .find(|(key, _)| key == "list")
        .map(|(_, value)| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Current video id, optional playlist id, position and normalized service for
/// the PiP hand-off.
pub(crate) fn media_url_and_position(
    app: &AppHandle,
    service: &str,
) -> Option<(String, Option<String>, u64, String)> {
    let service = Service::parse(service).ok()?;
    let view = player(app, service)?;
    let url = view.url().ok();
    let now = fragment_now(&view);
    let url_video = url.as_ref().and_then(video_id_from_url);
    let video_id = url_video.or_else(|| {
        now.as_ref()
            .map(|now| now.video_id.clone())
            .filter(|value| !value.is_empty())
    })?;
    let playlist_id = url.as_ref().and_then(playlist_id_from_url);
    let position = now
        .filter(|now| now.video_id == video_id)
        .map(|now| now.position_ms)
        .unwrap_or(0);
    Some((video_id, playlist_id, position, service.as_str().to_string()))
}

/// Reads the Player tab's current watch state without evaluating JS inside it.
pub(crate) fn watch_snapshot(app: &AppHandle, service: &str) -> Option<WatchSnapshot> {
    let service = Service::parse(service).ok()?;
    if service.state().suspended.load(Ordering::SeqCst) {
        return None;
    }
    let view = player(app, service)?;
    let url = view.url().ok()?;
    let now = fragment_now(&view);
    let url_video = video_id_from_url(&url);
    let playlist_id = playlist_id_from_url(&url);
    let playing = now.as_ref().map(|n| n.playing).unwrap_or(false)
        || webview_power::is_playing_audio(&view);

    match service {
        Service::YouTube => {
            let Some(video_id) = url_video else {
                return Some(WatchSnapshot {
                    video_id: String::new(),
                    playlist_id: None,
                    position_ms: 0,
                    playing: false,
                    on_watch_url: false,
                });
            };
            // Only use the fragment's timestamp when it already belongs to this
            // video; right after an SPA click it still carries the previous one.
            let position_ms = now
                .as_ref()
                .filter(|n| n.video_id == video_id)
                .map(|n| n.position_ms)
                .unwrap_or(0);
            Some(WatchSnapshot {
                video_id,
                playlist_id,
                position_ms,
                playing,
                on_watch_url: true,
            })
        }
        Service::YouTubeMusic => {
            if let Some(video_id) = url_video {
                let position_ms = now
                    .as_ref()
                    .filter(|n| n.video_id == video_id)
                    .map(|n| n.position_ms)
                    .unwrap_or(0);
                return Some(WatchSnapshot {
                    video_id,
                    playlist_id,
                    position_ms,
                    playing,
                    on_watch_url: true,
                });
            }
            let frag_video = now
                .as_ref()
                .map(|n| n.video_id.trim().to_string())
                .filter(|v| !v.is_empty())
                .unwrap_or_default();
            let position_ms = if playing && !frag_video.is_empty() {
                now.as_ref().map(|n| n.position_ms).unwrap_or(0)
            } else {
                0
            };
            Some(WatchSnapshot {
                video_id: frag_video,
                playlist_id,
                position_ms,
                playing,
                on_watch_url: false,
            })
        }
    }
}

#[tauri::command]
pub fn youtube_page_now(app: AppHandle, service: String) -> Option<MediaPageNow> {
    let service = Service::parse(&service).ok()?;
    if crate::youtube_pip::owns_service(&app, service.as_str()) {
        if let Some(pip_now) = crate::youtube_pip::live_media_now(&app, service.as_str()) {
            return Some(pip_now);
        }
    }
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

/// Restores volume on an existing awake YouTube/YT Music page without waking a suspended tab.
pub(crate) fn set_volume_if_awake(app: &AppHandle, service: &str, volume_pct: f64) {
    let Ok(parsed) = Service::parse(service) else {
        return;
    };
    if !volume_pct.is_finite() {
        return;
    }
    let clamped = volume_pct.clamp(0.0, 100.0);
    if crate::youtube_pip::owns_service(app, parsed.as_str()) {
        let _ = crate::youtube_pip::control_pip(app, "volume", Some(clamped));
        return;
    }
    if parsed.state().suspended.load(Ordering::SeqCst) {
        return;
    }
    if let Some(view) = player(app, parsed) {
        let _ = view.eval(&format!(
            "window.__efxlveMediaControl && window.__efxlveMediaControl(\"volume\", {clamped})"
        ));
    }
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
    if crate::youtube_pip::owns_service(&app, service.as_str()) {
        return crate::youtube_pip::control_pip(&app, &action, value);
    }
    let view = wake_parked(&app, service).ok_or_else(|| "no_media_page".to_string())?;
    let js = format!(
        "window.__efxlveMediaControl && window.__efxlveMediaControl({}, {})",
        serde_json::to_string(&action).unwrap_or_else(|_| "\"\"".to_string()),
        format_js_number(value)
    );
    view.eval(&js).map_err(|error| error.to_string())
}

/// Seeks the page to a fraction of the current video (0–1).
#[tauri::command]
pub fn youtube_page_seek(app: AppHandle, service: String, ratio: f64) -> Result<(), String> {
    let service = Service::parse(&service)?;
    let ratio = safe_ratio(ratio);
    if crate::youtube_pip::owns_service(&app, service.as_str()) {
        return crate::youtube_pip::seek_pip(&app, ratio);
    }
    let view = wake_parked(&app, service).ok_or_else(|| "no_media_page".to_string())?;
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

/// Creates the page in the background when the overlay asks for its library.
async fn ensure_library_page(app: &AppHandle, service: Service) -> Result<Webview, String> {
    let state = service.state();
    if let Some(view) = player(app, service) {
        // The Player tab may have parked or suspended this page. A suspended
        // renderer cannot run the request script, and a parked one may sit in a
        // tiny sliver, so wake it and keep it fully sized off-screen.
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
        return Ok(view);
    }
    if state.creating.swap(true, Ordering::SeqCst) {
        // A foreground or another library request is creating the same page.
        for _ in 0..40 {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            if let Some(view) = player(app, service) {
                return Ok(view);
            }
        }
        return Err("media_page_busy".to_string());
    }
    let (x, y, width, height) = state.last();
    let result = create_player(app, service, x, y, width, height, false, None).await;
    state.creating.store(false, Ordering::SeqCst);
    result?;
    if let Some(view) = player(app, service) {
        // The user may have switched to this Player tab while the background
        // library request was creating the child; honor that instead of parking.
        if state.want_visible.load(Ordering::SeqCst) {
            let (rx, ry, rw, rh) = state.last();
            state.parked.store(false, Ordering::SeqCst);
            let _ = child_webview::show_at(&view, rx, ry, rw.max(100.0), rh.max(100.0));
            return Ok(view);
        }
        // A hidden WebView2 renderer is suspended, and a suspended page cannot
        // run the fetch that answers the request. Park the page off-screen and
        // shown so its timers keep their normal pace; Linux hides it instead.
        child_webview::park(
            &view,
            -width - 32.0,
            -height - 32.0,
            width.max(100.0),
            height.max(100.0),
        );
    }
    state.parked.store(true, Ordering::SeqCst);
    player(app, service).ok_or_else(|| "no_media_page".to_string())
}

/// Sends one library/search request to the page and waits for its answer.
async fn request_media(
    app: &AppHandle,
    service: Service,
    kind: &str,
    arg: Value,
) -> Result<Value, String> {
    let view = ensure_library_page(app, service).await?;
    let id = NEXT_LIBRARY_REQUEST.fetch_add(1, Ordering::SeqCst);
    let kind = serde_json::to_string(kind).map_err(|error| error.to_string())?;
    let arg = serde_json::to_string(&arg).map_err(|error| error.to_string())?;
    let js = format!(
        "window.__efxlveMediaRequest && window.__efxlveMediaRequest({id}, {kind}, {arg})"
    );
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        if let Some(value) = take_library_result(id) {
            if let Some(error) = value.get("error").and_then(Value::as_str) {
                return Err(error.to_string());
            }
            return Ok(value);
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("media_library_timeout".to_string());
        }
        // The init script may not own the document yet; repeating the call is
        // a no-op until it does, and the page ignores duplicate request ids.
        let _ = view.eval(&js);
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }
}

/// The user's YouTube Music / YouTube library: playlists, liked items, etc.
#[tauri::command]
pub async fn youtube_library(
    app: AppHandle,
    service: String,
    section: String,
) -> Result<Value, String> {
    let service = Service::parse(&service)?;
    request_media(
        &app,
        service,
        "library",
        serde_json::json!({ "section": section }),
    )
    .await
}

/// Searches the full YouTube Music / YouTube catalog from the page's session.
#[tauri::command]
pub async fn youtube_search(
    app: AppHandle,
    service: String,
    query: String,
) -> Result<Value, String> {
    let service = Service::parse(&service)?;
    request_media(&app, service, "search", serde_json::json!({ "query": query })).await
}

/// Loads the tracks of a playlist, album or channel page.
#[tauri::command]
pub async fn youtube_library_items(
    app: AppHandle,
    service: String,
    browse_id: String,
    kind: Option<String>,
) -> Result<Value, String> {
    let service = Service::parse(&service)?;
    request_media(
        &app,
        service,
        "items",
        serde_json::json!({ "browseId": browse_id, "kind": kind }),
    )
    .await
}

/// Plays a video from the overlay; updates the open PiP window directly when
/// one is active so audio never doubles, or keeps the Player page visible /
/// parked off-screen otherwise.
#[tauri::command]
pub async fn youtube_play_media(
    app: AppHandle,
    service: String,
    video_id: String,
    playlist_id: Option<String>,
) -> Result<(), String> {
    let parsed = Service::parse(&service)?;
    if crate::youtube_pip::should_follow_service(&app, parsed.as_str()) {
        return crate::youtube_pip::follow_media(
            &app,
            parsed.as_str(),
            &video_id,
            playlist_id.as_deref(),
        )
        .await;
    }
    let _ = ensure_library_page(&app, parsed).await?;
    open_media_at(&app, parsed, &video_id, playlist_id.as_deref(), 0)
}

/// Plays a video at a known second (the PiP hand-back). Creates the page in
/// the background if the user closed it while PiP was open.
pub(crate) async fn resume_media_at(
    app: &AppHandle,
    service: &str,
    video_id: &str,
    seconds: u64,
) -> Result<(), String> {
    let service = Service::parse(service)?;
    let _ = ensure_library_page(app, service).await?;
    open_media_at(app, service, video_id, None, seconds)
}

fn watch_url(
    service: Service,
    video_id: &str,
    playlist_id: Option<&str>,
    start_seconds: u64,
) -> Result<url::Url, String> {
    let base = match service {
        Service::YouTubeMusic => "https://music.youtube.com/watch",
        Service::YouTube => "https://www.youtube.com/watch",
    };
    let mut url = url::Url::parse(base).map_err(|_| "bad_url".to_string())?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("v", video_id);
        if let Some(list) = playlist_id.filter(|list| !list.is_empty()) {
            query.append_pair("list", list);
        }
        if start_seconds > 0 {
            query.append_pair("t", &format!("{start_seconds}s"));
        }
    }
    Ok(url)
}

fn open_media_at(
    app: &AppHandle,
    service: Service,
    video_id: &str,
    playlist_id: Option<&str>,
    start_seconds: u64,
) -> Result<(), String> {
    let view = player(app, service).ok_or_else(|| "no_media_page".to_string())?;
    let state = service.state();
    if state.suspended.swap(false, Ordering::SeqCst) {
        let _ = webview_power::resume(&view);
    }
    // Preserve visibility when the user is already viewing this Player tab;
    // only park pages that are currently hidden/off-screen.
    if !state.want_visible.load(Ordering::SeqCst) {
        state.parked.store(true, Ordering::SeqCst);
        let (_, _, width, height) = state.last();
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
    } else {
        let (x, y, width, height) = state.last();
        state.parked.store(false, Ordering::SeqCst);
        if service == Service::YouTube {
            set_parked_quality(&view, false);
        }
        let _ = child_webview::show_at(&view, x, y, width.max(100.0), height.max(100.0));
    }
    let url = watch_url(service, video_id, playlist_id, start_seconds)?;
    let gen = state.play_gen.fetch_add(1, Ordering::SeqCst) + 1;
    view.navigate(url).map_err(|error| error.to_string())?;
    // The navigation is a user action in the overlay, not a gesture inside the
    // page; press play after the player exists in case autoplay stays paused.
    // The generation guard stops an older request from seeking a newer track.
    let play_app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(900)).await;
        if service.state().play_gen.load(Ordering::SeqCst) != gen {
            return;
        }
        if let Some(view) = player(&play_app, service) {
            // Poll briefly inside the page so slow connections finish loading
            // and pre-roll ads are never mistakenly seeked.
            let _ = view.eval(&format!(
                "(function(){{let tries=0;const iv=setInterval(()=>{{tries+=1;if(tries>20){{clearInterval(iv);return;}}const ad=document.querySelector('#movie_player.ad-showing, ytmusic-player.ad-showing');if(ad)return;const v=document.querySelector('video');if(!v||v.readyState<1)return;if({start_seconds}>0&&Number.isFinite(v.duration)&&v.duration>{start_seconds}){{try{{v.currentTime={start_seconds};}}catch(e){{}}}}window.__efxlveMediaControl&&window.__efxlveMediaControl('play', null);clearInterval(iv);}},350);}})()"
            ));
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        format_js_number, is_google_auth_url, playlist_id_from_url, safe_ratio,
        video_id_from_url, watch_url, Service,
    };

    #[test]
    fn finite_numbers_are_formatted_and_non_finite_become_null() {
        assert_eq!(format_js_number(Some(42.5)), "42.5");
        assert_eq!(format_js_number(None), "null");
        assert_eq!(format_js_number(Some(f64::NAN)), "null");
        assert_eq!(format_js_number(Some(f64::INFINITY)), "null");
        assert_eq!(format_js_number(Some(f64::NEG_INFINITY)), "null");
    }

    #[test]
    fn seek_ratio_clamps_and_handles_nan() {
        assert_eq!(safe_ratio(-0.5), 0.0);
        assert_eq!(safe_ratio(0.45), 0.45);
        assert_eq!(safe_ratio(2.0), 1.0);
        assert_eq!(safe_ratio(f64::NAN), 0.0);
        assert_eq!(safe_ratio(f64::INFINITY), 0.0);
    }

    #[test]
    fn google_auth_popups_are_recognised() {
        let auth = url::Url::parse("https://accounts.google.com/v3/signin").unwrap();
        let myacct = url::Url::parse("https://myaccount.google.com/security").unwrap();
        let yt = url::Url::parse("https://www.youtube.com/watch?v=abc").unwrap();
        let evil = url::Url::parse("https://accounts.google.com.evil.example/").unwrap();
        assert!(is_google_auth_url(&auth));
        assert!(is_google_auth_url(&myacct));
        assert!(!is_google_auth_url(&yt));
        assert!(!is_google_auth_url(&evil));
    }

    #[test]
    fn watch_url_builds_youtube_and_music_queries() {
        let yt = watch_url(Service::YouTube, "dQw4w9WgXcQ", Some("PL123"), 90).unwrap();
        assert_eq!(
            yt.as_str(),
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=90s"
        );
        let ytm = watch_url(Service::YouTubeMusic, "abc123", None, 0).unwrap();
        assert_eq!(ytm.as_str(), "https://music.youtube.com/watch?v=abc123");
    }

    #[test]
    fn video_id_from_url_handles_watch_shorts_live_and_ignores_home() {
        let watch = url::Url::parse("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1").unwrap();
        assert_eq!(video_id_from_url(&watch).as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(playlist_id_from_url(&watch).as_deref(), Some("PL1"));

        let shorts = url::Url::parse("https://www.youtube.com/shorts/shortId99?feature=share").unwrap();
        assert_eq!(video_id_from_url(&shorts).as_deref(), Some("shortId99"));

        let live = url::Url::parse("https://www.youtube.com/live/liveId77").unwrap();
        assert_eq!(video_id_from_url(&live).as_deref(), Some("liveId77"));

        let home = url::Url::parse("https://www.youtube.com/").unwrap();
        assert_eq!(video_id_from_url(&home), None);
        assert_eq!(playlist_id_from_url(&home), None);
    }
}
