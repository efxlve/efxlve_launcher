//! Embedded web apps: Apple Music, Twitch and Kick.
//!
//! Unlike the YouTube pages these sites do not publish a transport state and do
//! not need a launcher-side player: the page owns playback. The launcher only
//! creates one child webview per service, places it in the app slot and parks
//! it off-screen when another page takes over. A page that is still making
//! sound stays awake so music and streams continue in the background.
//!
//! Every popup (sign-in, channel links) navigates in the same child: a child
//! webview cannot host a second window, and dropping an OAuth popup would break
//! sign-in.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, Webview, WebviewBuilder, WebviewUrl};

use crate::{child_webview, webview_power};

/// Off-screen sliver while the page is suspended.
const PARK_RECT: (f64, f64, f64, f64) = (-400.0, -400.0, 100.0, 100.0);

#[derive(Clone, Copy, PartialEq, Eq)]
enum WebApp {
    AppleMusic,
    Twitch,
    Kick,
}

impl WebApp {
    fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "applemusic" => Ok(Self::AppleMusic),
            "twitch" => Ok(Self::Twitch),
            "kick" => Ok(Self::Kick),
            _ => Err("bad_web_app".to_string()),
        }
    }

    #[cfg(test)]
    fn as_str(self) -> &'static str {
        match self {
            Self::AppleMusic => "applemusic",
            Self::Twitch => "twitch",
            Self::Kick => "kick",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::AppleMusic => "webapp-applemusic",
            Self::Twitch => "webapp-twitch",
            Self::Kick => "webapp-kick",
        }
    }

    fn home_url(self) -> &'static str {
        match self {
            Self::AppleMusic => "https://music.apple.com/",
            Self::Twitch => "https://www.twitch.tv/",
            Self::Kick => "https://kick.com/",
        }
    }

    fn state(self) -> &'static AppState {
        match self {
            Self::AppleMusic => &APPLE_MUSIC_STATE,
            Self::Twitch => &TWITCH_STATE,
            Self::Kick => &KICK_STATE,
        }
    }
}

/// Per-service rectangle and suspension flags; each page is independent.
struct AppState {
    suspended: AtomicBool,
    parked: AtomicBool,
    creating: AtomicBool,
    want_visible: AtomicBool,
    last_rect: Mutex<Option<(f64, f64, f64, f64)>>,
}

impl AppState {
    const fn new() -> Self {
        Self {
            suspended: AtomicBool::new(false),
            parked: AtomicBool::new(false),
            creating: AtomicBool::new(false),
            want_visible: AtomicBool::new(false),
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

static APPLE_MUSIC_STATE: AppState = AppState::new();
static TWITCH_STATE: AppState = AppState::new();
static KICK_STATE: AppState = AppState::new();

fn web_app(app: &AppHandle, service: WebApp) -> Option<Webview> {
    app.get_window("main")?
        .webviews()
        .into_iter()
        .find(|view| view.label() == service.label())
}

async fn create_app(
    app: &AppHandle,
    service: WebApp,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "no_main_window".to_string())?;
    let url = service
        .home_url()
        .parse::<url::Url>()
        .map_err(|_| "bad_url".to_string())?;
    let app_nav = app.clone();
    let app_popup = app.clone();
    // Never pass `additional_browser_args` to a child webview builder (see the
    // store host). The notifications dropdown arms a click-away on this child,
    // so the app's fake host must never be followed for real.
    let builder = WebviewBuilder::new(service.label(), WebviewUrl::External(url))
        .on_navigation(move |target| {
            if target.host_str() != Some("efxlve.local") {
                return true;
            }
            if target.path() == "/notif-close" {
                let _ = app_nav.emit(
                    "notif-overlay-act",
                    json!({ "act": "overlay-close" }),
                );
                return false;
            }
            if let Some((act, id)) = crate::notif_overlay::notif_act_from_url(&target) {
                let _ = app_nav.emit(
                    "notif-overlay-act",
                    json!({ "act": act, "id": id }),
                );
            }
            false
        })
        .on_new_window(move |target_url, _features| {
            // Sign-in popups and external channel links cannot open a second
            // child window; move the same page instead of dropping them.
            if matches!(target_url.scheme(), "http" | "https") {
                if let Some(view) = web_app(&app_popup, service) {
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

fn hide_service(app: &AppHandle, service: WebApp) {
    let state = service.state();
    state.want_visible.store(false, Ordering::SeqCst);
    let Some(view) = web_app(app, service) else {
        return;
    };
    state.parked.store(true, Ordering::SeqCst);
    if webview_power::is_playing_audio(&view) {
        if state.suspended.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        let (_, _, width, height) = state.last();
        // A playing page stays full-size off-screen; shrinking it would reflow
        // the site's player bar and lose its video/audio stream.
        child_webview::park(
            &view,
            -width - 32.0,
            -height - 32.0,
            width.max(100.0),
            height.max(100.0),
        );
        return;
    }
    if webview_power::suspend(&view) {
        state.suspended.store(true, Ordering::SeqCst);
    }
    child_webview::park(
        &view,
        PARK_RECT.0,
        PARK_RECT.1,
        PARK_RECT.2.max(100.0),
        PARK_RECT.3.max(100.0),
    );
}

/// Creates the page on first use, then positions and shows it.
#[tauri::command]
pub async fn web_app_show(
    app: AppHandle,
    service: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let service = WebApp::parse(&service)?;
    let state = service.state();
    state.remember(x, y, width, height);
    state.want_visible.store(true, Ordering::SeqCst);
    if let Some(view) = web_app(&app, service) {
        state.parked.store(false, Ordering::SeqCst);
        if state.suspended.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        child_webview::show_at(&view, x, y, width.max(100.0), height.max(100.0))?;
        if let Some(window) = app.get_window("main") {
            crate::notif_overlay::raise_if_open_soon(&window);
        }
        return Ok(());
    }
    if state.creating.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let result = create_app(&app, service, x, y, width, height, true).await;
    state.creating.store(false, Ordering::SeqCst);
    result?;
    if !state.want_visible.load(Ordering::SeqCst) {
        hide_service(&app, service);
    } else if let Some(view) = web_app(&app, service) {
        let (rx, ry, rw, rh) = state.last();
        state.parked.store(false, Ordering::SeqCst);
        let _ = child_webview::show_at(&view, rx, ry, rw.max(100.0), rh.max(100.0));
    }
    Ok(())
}

/// Hides the page. A page that is still producing sound is parked off-screen
/// and kept awake; every other page is suspended for the next visit.
#[tauri::command]
pub fn web_app_hide(app: AppHandle, service: String) {
    if let Ok(service) = WebApp::parse(&service) {
        hide_service(&app, service);
    }
}

/// Closes every web app at startup. A main-webview reload loses the frontend
/// state, so a parked page must not keep playing invisibly behind the shell.
#[tauri::command]
pub fn web_app_destroy_all(app: AppHandle) {
    for service in [WebApp::AppleMusic, WebApp::Twitch, WebApp::Kick] {
        let state = service.state();
        state.suspended.store(false, Ordering::SeqCst);
        state.parked.store(false, Ordering::SeqCst);
        state.creating.store(false, Ordering::SeqCst);
        state.want_visible.store(false, Ordering::SeqCst);
        if let Some(view) = web_app(&app, service) {
            let _ = view.close();
        }
    }
}

/// The page the child is actually showing, for the header's browser fallback.
#[tauri::command]
pub fn web_app_current_url(app: AppHandle, service: String) -> Option<String> {
    let service = WebApp::parse(&service).ok()?;
    let view = web_app(&app, service)?;
    let url = view.url().ok()?;
    if matches!(url.scheme(), "http" | "https") {
        Some(url.to_string())
    } else {
        None
    }
}

/// Reloads the current page (a stuck sign-in or a stale session).
#[tauri::command]
pub fn web_app_reload(app: AppHandle, service: String) {
    let Ok(service) = WebApp::parse(&service) else {
        return;
    };
    if let Some(view) = web_app(&app, service) {
        let state = service.state();
        if state.suspended.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        let _ = view.reload();
    }
}

/// Goes back one step in the site's own history.
#[tauri::command]
pub fn web_app_back(app: AppHandle, service: String) {
    let Ok(service) = WebApp::parse(&service) else {
        return;
    };
    if service.state().suspended.load(Ordering::SeqCst) {
        return;
    }
    if let Some(view) = web_app(&app, service) {
        let _ = view.eval("history.back()");
    }
}

/// Closes the page for good; the next visit recreates it.
#[tauri::command]
pub fn web_app_destroy(app: AppHandle, service: String) {
    let Ok(service) = WebApp::parse(&service) else {
        return;
    };
    let state = service.state();
    state.suspended.store(false, Ordering::SeqCst);
    state.parked.store(false, Ordering::SeqCst);
    state.creating.store(false, Ordering::SeqCst);
    state.want_visible.store(false, Ordering::SeqCst);
    if let Some(view) = web_app(&app, service) {
        let _ = view.close();
    }
}

/// Follows the main window's minimized/hidden state. An audible app keeps its
/// renderer; an idle one is suspended until it is shown again.
pub(crate) fn set_idle_suspended(app: &AppHandle, suspended: bool) {
    for service in [WebApp::AppleMusic, WebApp::Twitch, WebApp::Kick] {
        let Some(view) = web_app(app, service) else {
            continue;
        };
        let state = service.state();
        if suspended {
            if webview_power::is_playing_audio(&view) {
                continue;
            }
            if !state.suspended.load(Ordering::SeqCst) && webview_power::suspend(&view) {
                state.suspended.store(true, Ordering::SeqCst);
            }
        } else if state.want_visible.load(Ordering::SeqCst) {
            if state.suspended.swap(false, Ordering::SeqCst) {
                let _ = webview_power::resume(&view);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{WebApp, PARK_RECT};

    #[test]
    fn services_parse_and_use_distinct_labels() {
        let apps = [
            WebApp::parse("applemusic").unwrap(),
            WebApp::parse("twitch").unwrap(),
            WebApp::parse("kick").unwrap(),
        ];
        assert_eq!(apps[0].as_str(), "applemusic");
        assert_eq!(apps[1].as_str(), "twitch");
        assert_eq!(apps[2].as_str(), "kick");
        assert!(WebApp::parse("youtube").is_err());
        let labels = apps.map(WebApp::label);
        assert_eq!(labels[0], "webapp-applemusic");
        assert_eq!(labels[1], "webapp-twitch");
        assert_eq!(labels[2], "webapp-kick");
    }

    #[test]
    fn home_urls_are_the_expected_sites() {
        for (app, host) in [
            (WebApp::AppleMusic, "music.apple.com"),
            (WebApp::Twitch, "www.twitch.tv"),
            (WebApp::Kick, "kick.com"),
        ] {
            let url = app.home_url().parse::<url::Url>().unwrap();
            assert_eq!(url.host_str(), Some(host));
        }
        assert!(PARK_RECT.0 < 0.0);
    }
}
