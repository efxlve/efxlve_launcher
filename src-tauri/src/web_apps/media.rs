//! Media state polling, transport control and browse-bridge IPC for embedded web apps.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Webview};

use crate::{child_webview, webview_power};

use super::registry::{
    browser_url, is_watch_web_app_url, web_app_target, webview_index, ServiceTarget, WebApp,
};

static BROWSE_SEQ: AtomicU64 = AtomicU64::new(1);
static BROWSE_PENDING: Mutex<Option<HashMap<u64, tokio::sync::oneshot::Sender<Value>>>> =
    Mutex::new(None);

pub(super) fn resolve_browse_reply(target: &url::Url) {
    let mut id: Option<u64> = None;
    let mut data: Option<String> = None;
    for (k, v) in target.query_pairs() {
        if k == "id" {
            id = v.parse::<u64>().ok();
        } else if k == "data" {
            data = Some(v.into_owned());
        }
    }
    let Some(req_id) = id else {
        return;
    };
    let parsed = data
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .filter(Value::is_array)
        .unwrap_or_else(|| json!([]));
    if let Ok(mut guard) = BROWSE_PENDING.lock() {
        if let Some(tx) = guard.as_mut().and_then(|map| map.remove(&req_id)) {
            let _ = tx.send(parsed);
        }
    }
}

/// One state tick published by `web_app_media.js`.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebAppMediaNow {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub art: String,
    pub playing: bool,
    pub audio: bool,
    pub position_ms: f64,
    pub duration_ms: f64,
    pub is_live: bool,
    pub volume_percent: f64,
    pub muted: bool,
    pub rate: f64,
    pub url: String,
}

pub(super) fn media_state(view: &Webview, service: &ServiceTarget) -> Option<Value> {
    if let Ok(url) = view.url() {
        if let Some(fragment) = url.fragment() {
            if let Some(value) = url::form_urlencoded::parse(fragment.as_bytes())
                .find(|(key, _)| key == "efxlve-webapp")
                .and_then(|(_, value)| serde_json::from_str::<Value>(value.as_ref()).ok())
            {
                return Some(value);
            }
        }
    }
    // Hash-routed pages cannot carry our state fragment without breaking their
    // own route; they publish through the navigation bridge instead.
    service
        .state()
        .media_json()
        .and_then(|raw| serde_json::from_str(&raw).ok())
}

pub(super) fn fragment_playing(service: &ServiceTarget, view: &Webview) -> bool {
    media_state(view, service)
        .map(|value| bool_field(&value, "playing"))
        .unwrap_or(false)
}

/// Snapshot of a web app tab's current media URL, used by the PiP watcher to
/// follow newly opened streams/tracks across embedded web apps.
pub(crate) struct WebAppWatchSnapshot {
    pub key: String,
    pub url: String,
    pub position_ms: u64,
    pub playing: bool,
    pub on_watch_url: bool,
}

/// Restores volume on an existing awake web app without waking a suspended tab.
pub(crate) fn set_volume_if_awake(app: &AppHandle, service: &str, volume_01: f64) {
    let Ok(target) = ServiceTarget::resolve(service) else {
        return;
    };
    if !volume_01.is_finite() {
        return;
    }
    let clamped = volume_01.clamp(0.0, 1.0);
    let id = target.id();
    if crate::youtube_pip::owns_service(app, &id) {
        let _ = crate::youtube_pip::control_pip(app, "volume", Some((clamped * 100.0).clamp(0.0, 100.0)));
        return;
    }
    if target.state().suspended.load(Ordering::SeqCst) {
        return;
    }
    if let Some(view) = web_app_target(app, &target) {
        let _ = view.eval(&format!(
            "window.__efxlveWebAppMediaControl && window.__efxlveWebAppMediaControl(\"volume\", {clamped})"
        ));
    }
}

/// Pauses an existing web app tab without waking a destroyed or suspended one.
pub(crate) fn pause_if_alive(app: &AppHandle, service: &str) {
    let Ok(service) = ServiceTarget::resolve(service) else {
        return;
    };
    let Some(view) = web_app_target(app, &service) else {
        return;
    };
    if service.state().suspended.load(Ordering::SeqCst) {
        return;
    }
    let _ = view.eval(
        "window.__efxlveWebAppMediaControl && window.__efxlveWebAppMediaControl('pause', null)",
    );
}

/// Current clean page URL and playback position for PiP hand-off.
pub(crate) fn media_url_and_position(app: &AppHandle, service: &str) -> Option<(String, u64)> {
    let parsed = ServiceTarget::resolve(service).ok()?;
    let view = web_app_target(app, &parsed)?;
    let raw_url = view.url().ok()?;
    let clean = browser_url(raw_url)?;
    let parsed_clean = url::Url::parse(&clean).ok()?;
    if !parsed.allows_url(&parsed_clean) {
        return None;
    }
    let state = media_state(&view, &parsed);
    let has_media = state
        .as_ref()
        .map(|val| bool_field(val, "hasMedia"))
        .unwrap_or(false)
        || webview_power::is_playing_audio(&view);
    // A browse/directory page is not a watch target. Custom apps may point at
    // any page (the caller falls back to a home URL), so the guard covers the
    // built-in services only.
    if !matches!(parsed, ServiceTarget::Custom(_))
        && !is_watch_web_app_url(service, &parsed_clean)
        && !has_media
    {
        return None;
    }
    let pos_ms = state
        .map(|val| number_field(&val, "positionMs").max(0.0).round() as u64)
        .unwrap_or(0);
    Some((clean, pos_ms))
}

/// Lightweight snapshot of a web app tab (built-in or custom) for the PiP follower loop.
pub(crate) fn watch_snapshot(app: &AppHandle, service: &str) -> Option<WebAppWatchSnapshot> {
    let target = ServiceTarget::resolve(service).ok()?;
    if target.state().suspended.load(Ordering::SeqCst) {
        return None;
    }
    let view = web_app_target(app, &target)?;
    let raw_url = view.url().ok()?;
    let clean = browser_url(raw_url)?;
    let parsed_clean = url::Url::parse(&clean).ok()?;
    if !target.allows_url(&parsed_clean) {
        return None;
    }
    let state_val = media_state(&view, &target);
    let has_media = state_val
        .as_ref()
        .map(|v| bool_field(v, "hasMedia"))
        .unwrap_or(false);
    let playing = state_val
        .as_ref()
        .map(|v| bool_field(v, "playing"))
        .unwrap_or(false)
        || webview_power::is_playing_audio(&view);
    let position_ms = state_val
        .as_ref()
        .map(|v| number_field(v, "positionMs").max(0.0).round() as u64)
        .unwrap_or(0);
    let (on_watch_url, key) = match target {
        ServiceTarget::BuiltIn(parsed) => {
            let on_watch = is_watch_web_app_url(service, &parsed_clean);
            let k = match parsed {
                WebApp::AppleMusic | WebApp::SoundCloud | WebApp::Tidal | WebApp::Deezer => {
                    let title = state_val
                        .as_ref()
                        .map(|v| text_field(v, "title"))
                        .unwrap_or_default();
                    let artist = state_val
                        .as_ref()
                        .map(|v| text_field(v, "artist"))
                        .unwrap_or_default();
                    if !title.is_empty() {
                        format!("{title}|{artist}")
                    } else {
                        String::new()
                    }
                }
                _ => {
                    if on_watch {
                        clean.clone()
                    } else {
                        String::new()
                    }
                }
            };
            (on_watch, k)
        }
        ServiceTarget::Custom(_) => {
            let on_watch = playing || has_media;
            let k = if on_watch { clean.clone() } else { String::new() };
            (on_watch, k)
        }
    };
    Some(WebAppWatchSnapshot {
        key,
        url: clean,
        position_ms,
        playing,
        on_watch_url,
    })
}

fn text_field(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string()
}

fn number_field(value: &Value, key: &str) -> f64 {
    value
        .get(key)
        .and_then(Value::as_f64)
        .filter(|number| number.is_finite())
        .unwrap_or(0.0)
}

fn bool_field(value: &Value, key: &str) -> bool {
    value.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// One app's state inside a snapshot.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebAppMediaState {
    pub service: String,
    pub now: WebAppMediaNow,
}

/// Turns one published fragment into a card state.
pub(super) fn media_now(value: &Value, suspended: bool, audio: bool) -> Option<WebAppMediaNow> {
    // A browsing page without a media element reports no state; the mini
    // player must not show a card for a site that is only being browsed.
    if !bool_field(value, "hasMedia") && !audio {
        return None;
    }
    let title = text_field(value, "title");
    if title.is_empty() {
        return None;
    }
    Some(WebAppMediaNow {
        title,
        artist: text_field(value, "artist"),
        album: text_field(value, "album"),
        art: text_field(value, "art"),
        // A suspended renderer keeps its last fragment but cannot make sound;
        // the card must not claim a frozen page is still playing.
        playing: (bool_field(value, "playing") || audio) && !suspended,
        audio: audio && !suspended,
        position_ms: number_field(value, "positionMs").max(0.0),
        duration_ms: number_field(value, "durationMs").max(0.0),
        is_live: bool_field(value, "isLive"),
        volume_percent: number_field(value, "volumePercent").clamp(0.0, 100.0),
        muted: bool_field(value, "muted"),
        rate: number_field(value, "rate").clamp(0.25, 4.0),
        url: text_field(value, "url"),
    })
}

/// The current title, artwork and transport state of one web app page.
fn app_media_state(
    app: &AppHandle,
    service: &ServiceTarget,
    views: &HashMap<String, Webview>,
) -> Option<WebAppMediaNow> {
    let id = service.id();
    if crate::youtube_pip::owns_service(app, &id) {
        if let Some(pip_now) = crate::youtube_pip::live_web_app_now(app, &id) {
            return Some(pip_now);
        }
    }
    let view = views.get(&service.label())?;
    let value = media_state(view, service)?;
    let suspended = service.state().suspended.load(Ordering::SeqCst);
    let audio = !suspended && webview_power::is_playing_audio(view);
    media_now(&value, suspended, audio)
}

/// Every web app's state in one round trip (built-in + custom web apps).
pub(super) fn snapshot(app: AppHandle) -> Vec<WebAppMediaState> {
    let views = webview_index(&app);
    ServiceTarget::all_targets()
        .into_iter()
        .filter_map(|service| {
            let now = app_media_state(&app, &service, &views)?;
            Some(WebAppMediaState {
                service: service.id(),
                now,
            })
        })
        .collect()
}

/// Sends one transport command to the page's own media element.
pub(super) fn control(app: AppHandle, service: String, action: String, value: Option<f64>) {
    let Ok(service) = ServiceTarget::resolve(&service) else {
        return;
    };
    if !matches!(
        action.as_str(),
        "play"
            | "pause"
            | "playpause"
            | "next"
            | "previous"
            | "seek"
            | "seekby"
            | "skipintro"
            | "volume"
            | "mute"
            | "rate"
            | "queueindex"
    ) {
        return;
    }
    let id = service.id();
    if action != "queueindex" && crate::youtube_pip::owns_service(&app, &id) {
        let mapped = if action == "volume" {
            value.map(|v| (v * 100.0).clamp(0.0, 100.0))
        } else {
            value
        };
        let _ = crate::youtube_pip::control_pip(&app, &action, mapped);
        return;
    }
    let Some(view) = web_app_target(&app, &service) else {
        return;
    };
    let state = service.state();
    if state.suspended.swap(false, Ordering::SeqCst) {
        let _ = webview_power::resume(&view);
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
    }
    let action = serde_json::to_string(&action).unwrap_or_else(|_| "\"playpause\"".to_string());
    let value = match value.filter(|number| number.is_finite()) {
        Some(number) => number.to_string(),
        None => "null".to_string(),
    };
    let _ = view.eval(&format!(
        "window.__efxlveWebAppMediaControl && window.__efxlveWebAppMediaControl({action}, {value})"
    ));
}

/// Reads live sidebar channels (Twitch / Kick) or the MusicKit Up Next queue
/// (Apple Music) from an already-open embedded web app tab without any API key.
pub(super) async fn browse_items(app: AppHandle, service: String) -> Result<Value, String> {
    let service = ServiceTarget::resolve(&service)?;
    let Some(view) = web_app_target(&app, &service) else {
        return Ok(json!([]));
    };
    if service.state().suspended.load(Ordering::SeqCst) {
        return Ok(json!([]));
    }
    let req_id = BROWSE_SEQ.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = tokio::sync::oneshot::channel::<Value>();
    if let Ok(mut guard) = BROWSE_PENDING.lock() {
        guard.get_or_insert_with(HashMap::new).insert(req_id, tx);
    }
    if view
        .eval(&format!(
            "window.__efxlveWebAppBrowse && window.__efxlveWebAppBrowse({req_id})"
        ))
        .is_err()
    {
        if let Ok(mut guard) = BROWSE_PENDING.lock() {
            if let Some(map) = guard.as_mut() {
                map.remove(&req_id);
            }
        }
        return Ok(json!([]));
    }
    match tokio::time::timeout(std::time::Duration::from_millis(1400), rx).await {
        Ok(Ok(items)) => Ok(items),
        _ => {
            if let Ok(mut guard) = BROWSE_PENDING.lock() {
                if let Some(map) = guard.as_mut() {
                    map.remove(&req_id);
                }
            }
            Ok(json!([]))
        }
    }
}

/// Brings the launcher forward on a web app page (the overlay's Open Player).
pub(super) fn open_in_launcher(app: AppHandle, service: String) -> Result<(), String> {
    let service = ServiceTarget::resolve(&service)?;
    crate::overlay::overlay_hide(app.clone());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    app.emit_to("main", "webapp-open", service.id())
        .map_err(|error| error.to_string())
}
