//! Embedded web apps host: child webview lifecycle, OAuth popup rules,
//! Nexus `nxm://` handoff, LRU silent-tab eviction and idle reaping.
//!
//! Each app runs as a native child webview inside the main window's app slot.
//! A page that is still making sound stays awake off-screen; silent pages are
//! suspended when hidden and evicted past the LRU cap or idle threshold.

mod fullscreen;
mod media;
mod registry;

use std::sync::atomic::Ordering;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewBuilder, WebviewUrl};
use tauri_plugin_opener::OpenerExt;

use crate::{child_webview, webview_power};

pub use media::{WebAppMediaNow, WebAppMediaState};
pub(crate) use media::{media_url_and_position, pause_if_alive, set_volume_if_awake, watch_snapshot};
pub use registry::CustomWebAppInput;
pub(crate) use registry::{
    alive_builtin_ids, alive_custom_ids, alive_extra_ids, allows_any_builtin_url,
    allows_any_custom_url, allows_service_url, is_builtin_web_app, is_custom_app_id,
    is_oauth_popup_url, unread_counts,
};

use media::{fragment_playing, resolve_browse_reply};
use registry::{
    browser_url, parse_nxm_url, parse_unread_query, select_lru_evictions, web_app_target,
    webview_index, ServiceTarget, WebApp, MAX_SILENT_BACKGROUND_WEBVIEWS, PARK_RECT,
};

#[tauri::command]
pub fn web_app_sync_custom(app: AppHandle, apps: Vec<CustomWebAppInput>) {
    registry::sync_custom(app, apps);
}

#[tauri::command]
pub fn web_app_media_snapshot(app: AppHandle) -> Vec<WebAppMediaState> {
    media::snapshot(app)
}

#[tauri::command]
pub fn web_app_media_control(app: AppHandle, service: String, action: String, value: Option<f64>) {
    media::control(app, service, action, value);
}

#[tauri::command]
pub async fn web_app_browse_items(app: AppHandle, service: String) -> Result<Value, String> {
    media::browse_items(app, service).await
}

#[tauri::command]
pub fn web_app_open_in_launcher(app: AppHandle, service: String) -> Result<(), String> {
    media::open_in_launcher(app, service)
}

/// Page script shared by all embedded web apps (`web_app_media.js`).
const WEB_APP_MEDIA_SCRIPT: &str = include_str!("../web_app_media.js");

/// Child webview label for a built-in or custom web app service.
pub(crate) fn web_app_label_for(service: &str) -> Option<String> {
    ServiceTarget::resolve(service).ok().map(|target| target.label())
}

/// Routes a validated `nxm://` download link clicked inside Nexus Mods to the
/// OS-registered mod manager (Vortex / MO2) and notifies the main window.
fn handle_nxm_link(app: &AppHandle, target: &url::Url) {
    let Some(parsed) = parse_nxm_url(target) else {
        return;
    };
    match app.opener().open_url(target.as_str(), None::<&str>) {
        Ok(()) => {
            let _ = app.emit_to(
                "main",
                "nexus-nxm-link",
                json!({
                    "game": parsed.game,
                    "modId": parsed.mod_id,
                    "fileId": parsed.file_id,
                }),
            );
        }
        Err(_) => {
            let _ = app.emit_to(
                "main",
                "nexus-nxm-no-handler",
                json!({
                    "game": parsed.game,
                    "modId": parsed.mod_id,
                    "fileId": parsed.file_id,
                }),
            );
        }
    }
}

async fn create_app(
    app: &AppHandle,
    service: ServiceTarget,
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
    let app_nav = app.clone();
    let app_popup = app.clone();
    let nav_service = service.clone();
    let popup_service = service.clone();
    let is_nexus = matches!(service, ServiceTarget::BuiltIn(WebApp::NexusMods));
    let tracks_unread = matches!(
        service,
        ServiceTarget::BuiltIn(WebApp::WhatsApp | WebApp::Telegram)
    );
    // Never pass `additional_browser_args` to a child webview builder (see the
    // store host). The notifications dropdown arms a click-away on this child,
    // so the app's fake host must never be followed for real.
    let builder = WebviewBuilder::new(service.label(), WebviewUrl::External(url))
        .initialization_script(WEB_APP_MEDIA_SCRIPT)
        .initialization_script(crate::couch_pointer::POINTER_SCRIPT)
        .on_navigation(move |target| {
            if is_nexus && target.scheme().eq_ignore_ascii_case("nxm") {
                handle_nxm_link(&app_nav, &target);
                return false;
            }
            if target.host_str() != Some("efxlve.local") {
                // A real page navigation invalidates any media snapshot the
                // previous page sent through the bridge.
                nav_service.state().clear_media();
                // A child of the main window shares its capability scope. Keep
                // it on web content so a remote page cannot navigate itself
                // into the launcher's local origin or a local file.
                return crate::child_webview::is_allowed_child_scheme(target.scheme());
            }
            if target.path() == "/notif-close" {
                let _ = app_nav.emit(
                    "notif-overlay-act",
                    json!({ "act": "overlay-close" }),
                );
                return false;
            }
            if target.path() == "/webapp-browse" {
                resolve_browse_reply(&target);
                return false;
            }
            if target.path() == "/webapp-media" {
                if let Some(raw) = target
                    .query_pairs()
                    .find(|(key, _)| key == "data")
                    .map(|(_, value)| value.into_owned())
                {
                    if serde_json::from_str::<Value>(&raw).is_ok() {
                        nav_service.state().set_media(raw);
                        nav_service.state().touch();
                    }
                }
                return false;
            }
            if tracks_unread && target.path() == "/webapp-unread" {
                if let Some(count) = parse_unread_query(&target) {
                    nav_service.state().unread.store(count, Ordering::Relaxed);
                }
                return false;
            }
            // Only the notification overlay's own child may carry `/act`
            // actions. Forwarding them from a web app would let any embedded
            // page synthesize a click on an arbitrary `data-act`.
            false
        })
        .on_new_window(move |target_url, _features| {
            if is_nexus && target_url.scheme().eq_ignore_ascii_case("nxm") {
                handle_nxm_link(&app_popup, &target_url);
                return tauri::webview::NewWindowResponse::Deny;
            }
            if !matches!(target_url.scheme(), "http" | "https") {
                return tauri::webview::NewWindowResponse::Deny;
            }
            // Allow real popup windows for OAuth/2FA flows so `window.opener` works.
            if is_oauth_popup_url(&target_url) {
                return tauri::webview::NewWindowResponse::Allow;
            }
            // Same-site popups stay inside the embedded tab; third-party external
            // links open in the default browser so the user is never stranded.
            if popup_service.allows_url(&target_url) {
                if let Some(view) = web_app_target(&app_popup, &popup_service) {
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
        visible,
    )
    .await
    .map(|view| {
        // A player that goes full screen is the child control's job to report;
        // the host then grows the window (see `fullscreen`).
        fullscreen::attach(&view, &service.id(), app);
    })?;
    if visible {
        crate::notif_overlay::raise_if_open_soon(&window);
    }
    Ok(())
}

fn hide_service(app: &AppHandle, service: &ServiceTarget) {
    // A page the user was watching full screen gives the window back before it
    // is parked, or the launcher would stay full screen with a hidden page.
    fullscreen::leave_for(app, &service.id());
    let state = service.state();
    state.want_visible.store(false, Ordering::SeqCst);
    state.touch();
    let Some(view) = web_app_target(app, service) else {
        return;
    };
    state.parked.store(true, Ordering::SeqCst);
    if webview_power::is_playing_audio(&view) || fragment_playing(service, &view) {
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
    url: Option<String>,
    force_navigate: Option<bool>,
    fullscreen: Option<bool>,
) -> Result<(), String> {
    let service = ServiceTarget::resolve(&service)?;
    let start = url.and_then(|raw| raw.parse::<url::Url>().ok());
    let state = service.state();
    // While the page itself is full screen the window is covered by it and the
    // slot rectangle the shell reports is stale; the page keeps the whole
    // client area until it leaves its own full screen.
    let whole_window = fullscreen == Some(true);
    if !whole_window {
        if fullscreen::is_page_fullscreen(&service.id()) {
            state.want_visible.store(true, Ordering::SeqCst);
            return Ok(());
        }
        // The rectangle the page returns to when its full screen ends.
        state.remember(x, y, width, height);
    }
    state.want_visible.store(true, Ordering::SeqCst);
    state.touch();
    if let Some(view) = web_app_target(&app, &service) {
        state.parked.store(false, Ordering::SeqCst);
        if state.suspended.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        if force_navigate == Some(true) {
            if let Some(target_url) = start.filter(|u| service.allows_url(u)) {
                let same_url = view
                    .url()
                    .ok()
                    .and_then(browser_url)
                    .map(|cur| cur == target_url.as_str())
                    .unwrap_or(false);
                if !same_url {
                    let _ = view.navigate(target_url);
                }
            }
        }
        child_webview::show_at(&view, x, y, width.max(100.0), height.max(100.0))?;
        if let Some(window) = app.get_window("main") {
            crate::notif_overlay::raise_if_open_soon(&window);
        }
        fullscreen::flush_pending(&app, &service.id());
        return Ok(());
    }
    if state.creating.swap(true, Ordering::SeqCst) {
        for _ in 0..40 {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            if let Some(view) = web_app_target(&app, &service) {
                if force_navigate == Some(true) {
                    if let Some(target_url) = start.as_ref().filter(|u| service.allows_url(u)) {
                        let same_url = view
                            .url()
                            .ok()
                            .and_then(browser_url)
                            .map(|cur| cur == target_url.as_str())
                            .unwrap_or(false);
                        if !same_url {
                            let _ = view.navigate(target_url.clone());
                        }
                    }
                }
                if state.want_visible.load(Ordering::SeqCst) {
                    let (rx, ry, rw, rh) = if whole_window {
                        (x, y, width, height)
                    } else {
                        state.last()
                    };
                    state.parked.store(false, Ordering::SeqCst);
                    let _ = child_webview::show_at(&view, rx, ry, rw.max(100.0), rh.max(100.0));
                }
                return Ok(());
            }
            if !state.creating.load(Ordering::SeqCst) {
                break;
            }
        }
        return Ok(());
    }
    state.suspended.store(false, Ordering::SeqCst);
    state.parked.store(false, Ordering::SeqCst);
    state.clear_media();
    let result = create_app(&app, service.clone(), x, y, width, height, true, start).await;
    state.creating.store(false, Ordering::SeqCst);
    result?;
    evict_lru_silent(&app, Some(&service.id()), MAX_SILENT_BACKGROUND_WEBVIEWS);
    if !state.want_visible.load(Ordering::SeqCst) {
        hide_service(&app, &service);
    } else if let Some(view) = web_app_target(&app, &service) {
        let (rx, ry, rw, rh) = if whole_window {
            (x, y, width, height)
        } else {
            state.last()
        };
        state.parked.store(false, Ordering::SeqCst);
        let _ = child_webview::show_at(&view, rx, ry, rw.max(100.0), rh.max(100.0));
    }
    fullscreen::flush_pending(&app, &service.id());
    Ok(())
}

/// Hides the page. A page that is still producing sound is parked off-screen
/// and kept awake; every other page is suspended for the next visit.
#[tauri::command]
pub fn web_app_hide(app: AppHandle, service: String) {
    if let Ok(service) = ServiceTarget::resolve(&service) {
        hide_service(&app, &service);
    }
}

/// Closes every web app at startup. A main-webview reload loses the frontend
/// state, so a parked page must not keep playing invisibly behind the shell.
#[tauri::command]
pub fn web_app_destroy_all(app: AppHandle) {
    fullscreen::leave_all(&app);
    for service in ServiceTarget::all_targets() {
        let state = service.state();
        state.suspended.store(false, Ordering::SeqCst);
        state.parked.store(false, Ordering::SeqCst);
        state.creating.store(false, Ordering::SeqCst);
        state.want_visible.store(false, Ordering::SeqCst);
        state.unread.store(0, Ordering::Relaxed);
        state.clear_media();
        if let Some(view) = web_app_target(&app, &service) {
            let _ = view.close();
        }
    }
    if let Some(window) = app.get_window("main") {
        for view in window.webviews() {
            if view.label().starts_with("webapp-custom-") {
                let _ = view.close();
            }
        }
    }
}

/// The page the child is actually showing, for the header's browser fallback.
#[tauri::command]
pub fn web_app_current_url(app: AppHandle, service: String) -> Option<String> {
    let service = ServiceTarget::resolve(&service).ok()?;
    let view = web_app_target(&app, &service)?;
    browser_url(view.url().ok()?)
}

/// Hands a URL back to the embedded web app tab (PiP Return).
pub(crate) async fn resume_media_url(
    app: &AppHandle,
    service: &str,
    target_url: &str,
    seconds: u64,
) -> Result<(), String> {
    let parsed = ServiceTarget::resolve(service)?;
    let url = url::Url::parse(target_url).map_err(|_| "bad_url".to_string())?;
    if !parsed.allows_url(&url) {
        return Err("bad_url".to_string());
    }
    let state = parsed.state();
    if let Some(view) = web_app_target(app, &parsed) {
        if state.suspended.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        if !state.want_visible.load(Ordering::SeqCst) {
            state.parked.store(true, Ordering::SeqCst);
            let (_, _, width, height) = state.last();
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
            let _ = child_webview::show_at(&view, x, y, width.max(100.0), height.max(100.0));
        }
        let same_url = view
            .url()
            .ok()
            .and_then(browser_url)
            .map(|cur| cur == url.as_str())
            .unwrap_or(false);
        if !same_url {
            view.navigate(url).map_err(|error| error.to_string())?;
        }
        let play_app = app.clone();
        let play_target = parsed.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(700)).await;
            if let Some(view) = web_app_target(&play_app, &play_target) {
                let js = format!(
                    "(function(){{let tries=0;const iv=setInterval(()=>{{tries+=1;if(tries>20){{clearInterval(iv);return;}}try{{const mk=window.MusicKit&&window.MusicKit.getInstance&&window.MusicKit.getInstance();if(mk&&mk.nowPlayingItem){{if({seconds}>0&&typeof mk.seekToTime==='function')void mk.seekToTime({seconds});void mk.play&&mk.play();clearInterval(iv);return;}}}}catch(e){{}}const m=document.querySelector('video,audio');if(!m||m.readyState<1)return;if({seconds}>0&&Number.isFinite(m.duration)&&m.duration>{seconds}){{try{{m.currentTime={seconds};}}catch(e){{}}}}window.__efxlveWebAppMediaControl&&window.__efxlveWebAppMediaControl('play',null);clearInterval(iv);}},350);}})()"
                );
                let _ = view.eval(&js);
            }
        });
        return Ok(());
    }
    let (x, y, width, height) = state.last();
    let visible = state.want_visible.load(Ordering::SeqCst);
    state.suspended.store(false, Ordering::SeqCst);
    state.clear_media();
    create_app(app, parsed.clone(), x, y, width, height, visible, Some(url)).await?;
    if !visible {
        if let Some(view) = web_app_target(app, &parsed) {
            state.parked.store(true, Ordering::SeqCst);
            child_webview::park(
                &view,
                -width - 32.0,
                -height - 32.0,
                width.max(100.0),
                height.max(100.0),
            );
        }
    }
    Ok(())
}

/// Goes back one step in the embedded web app's own history.
#[tauri::command]
pub fn web_app_back(app: AppHandle, service: String) {
    let Ok(service) = ServiceTarget::resolve(&service) else {
        return;
    };
    if service.state().suspended.load(Ordering::SeqCst) {
        return;
    }
    if let Some(view) = web_app_target(&app, &service) {
        let _ = view.eval("history.back()");
    }
}

/// Navigates an embedded web app (or opens it in PiP when PiP is active) to a
/// validated same-site URL (e.g. a Twitch or Kick channel entered in overlay).
#[tauri::command]
pub async fn web_app_navigate(
    app: AppHandle,
    service: String,
    url: String,
) -> Result<(), String> {
    let parsed = ServiceTarget::resolve(&service)?;
    let target = url::Url::parse(&url).map_err(|_| "bad_url".to_string())?;
    if !parsed.allows_url(&target) {
        return Err("bad_url".to_string());
    }
    let id = parsed.id();
    if crate::youtube_pip::should_follow_service(&app, &id) {
        return crate::youtube_pip::follow_url(&app, &id, target.as_str()).await;
    }
    resume_media_url(&app, &id, target.as_str(), 0).await
}

/// Reloads the current page (a stuck sign-in or a stale session).
#[tauri::command]
pub fn web_app_reload(app: AppHandle, service: String) {
    let Ok(service) = ServiceTarget::resolve(&service) else {
        return;
    };
    if let Some(view) = web_app_target(&app, &service) {
        let state = service.state();
        if state.suspended.swap(false, Ordering::SeqCst) {
            let _ = webview_power::resume(&view);
        }
        let _ = view.reload();
    }
}

/// True while the page exists (the task manager shows this).
pub fn web_app_alive(app: &AppHandle, service: &str) -> bool {
    ServiceTarget::resolve(service)
        .ok()
        .and_then(|service| web_app_target(app, &service))
        .is_some()
}

/// Closes the page for good; the next visit recreates it.
#[tauri::command]
pub fn web_app_destroy(app: AppHandle, service: String) {
    let Ok(service) = ServiceTarget::resolve(&service) else {
        return;
    };
    fullscreen::leave_for(&app, &service.id());
    fullscreen::forget(&service.id());
    let state = service.state();
    state.suspended.store(false, Ordering::SeqCst);
    state.parked.store(false, Ordering::SeqCst);
    state.creating.store(false, Ordering::SeqCst);
    state.want_visible.store(false, Ordering::SeqCst);
    state.unread.store(0, Ordering::Relaxed);
    state.clear_media();
    if let Some(view) = web_app_target(&app, &service) {
        let _ = view.close();
    }
    let _ = app.emit("webapp-destroyed", json!({ "service": service.id() }));
}

/// Closes hidden, silent web app renderers idle past `max_idle_secs`, emitting
/// their clean URL back to the frontend first so the next visit resumes cleanly.
pub(crate) fn reap_idle(app: &AppHandle, max_idle_secs: u64) {
    if max_idle_secs == 0 {
        return;
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let views = webview_index(app);
    for service in ServiceTarget::all_targets() {
        let Some(view) = views.get(&service.label()) else {
            continue;
        };
        let state = service.state();
        let id = service.id();
        if state.want_visible.load(Ordering::SeqCst) || crate::youtube_pip::owns_service(app, &id) {
            state.touch();
            continue;
        }
        if webview_power::is_playing_audio(view) || fragment_playing(&service, view) {
            state.touch();
            continue;
        }
        let last = state.last_active.load(Ordering::Relaxed);
        if last == 0 {
            state.touch();
            continue;
        }
        if now.saturating_sub(last) >= max_idle_secs {
            if let Some(clean_url) = web_app_current_url(app.clone(), id.clone()) {
                let _ = app.emit(
                    "app-url-remember",
                    json!({ "service": id, "url": clean_url }),
                );
            }
            web_app_destroy(app.clone(), id);
        }
    }
    evict_lru_silent(app, None, MAX_SILENT_BACKGROUND_WEBVIEWS);
}

/// Unloads the least-recently-used hidden, silent web app renderers above
/// `max_keep` (saving each tab's clean URL via `app-url-remember` first).
/// Visible, audible/playing and PiP-owned renderers are never evicted.
pub(crate) fn evict_lru_silent(app: &AppHandle, keep_id: Option<&str>, max_keep: usize) -> usize {
    let views = webview_index(app);
    let mut candidates: Vec<(String, u64)> = Vec::new();
    for service in ServiceTarget::all_targets() {
        let id = service.id();
        if keep_id == Some(id.as_str()) {
            continue;
        }
        let Some(view) = views.get(&service.label()) else {
            continue;
        };
        let state = service.state();
        if state.want_visible.load(Ordering::SeqCst) || crate::youtube_pip::owns_service(app, &id) {
            continue;
        }
        if webview_power::is_playing_audio(view) || fragment_playing(&service, view) {
            continue;
        }
        candidates.push((id, state.last_active.load(Ordering::Relaxed)));
    }
    let to_evict = select_lru_evictions(&candidates, max_keep);
    let count = to_evict.len();
    for id in to_evict {
        if let Some(clean_url) = web_app_current_url(app.clone(), id.clone()) {
            let _ = app.emit(
                "app-url-remember",
                json!({ "service": id, "url": clean_url }),
            );
        }
        web_app_destroy(app.clone(), id);
    }
    count
}

/// Follows the main window's minimized/hidden state. An audible app keeps its
/// renderer; an idle one is suspended until it is shown again.
pub(crate) fn set_idle_suspended(app: &AppHandle, suspended: bool) {
    let views = webview_index(app);
    for service in ServiceTarget::all_targets() {
        let Some(view) = views.get(&service.label()) else {
            continue;
        };
        let state = service.state();
        if suspended {
            if webview_power::is_playing_audio(view) || fragment_playing(&service, view) {
                continue;
            }
            if !state.suspended.load(Ordering::SeqCst) && webview_power::suspend(view) {
                state.suspended.store(true, Ordering::SeqCst);
            }
        } else if state.want_visible.load(Ordering::SeqCst) {
            if state.suspended.swap(false, Ordering::SeqCst) {
                let _ = webview_power::resume(view);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use serde_json::json;

    use super::media::media_now;
    use super::registry::{
        browser_url, is_custom_app_id, is_watch_web_app_url, parse_nxm_url, parse_unread_query,
        select_lru_evictions, AppState, CustomEntry, NxmLink, WebApp, PARK_RECT,
    };

    #[test]
    fn bridged_media_state_can_be_stored_and_cleared() {
        let state = AppState::new();
        assert!(state.media_json().is_none());
        state.set_media(r#"{"hasMedia":true,"playing":true}"#.to_string());
        assert_eq!(
            state.media_json().as_deref(),
            Some(r#"{"hasMedia":true,"playing":true}"#)
        );
        state.clear_media();
        assert!(state.media_json().is_none());
    }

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

    #[test]
    fn the_browser_fallback_strips_only_the_state_fragment() {
        let ours = "https://www.twitch.tv/somechannel#efxlve-webapp=%7B%22title%22%3A%22x%22%7D";
        assert_eq!(
            browser_url(ours.parse().unwrap()).as_deref(),
            Some("https://www.twitch.tv/somechannel")
        );
        let site = "https://music.apple.com/us/browse#section";
        assert_eq!(browser_url(site.parse().unwrap()).as_deref(), Some(site));
        assert!(browser_url("about:blank".parse().unwrap()).is_none());
    }

    #[test]
    fn only_same_site_start_urls_are_accepted() {
        let parse = |value: &str| value.parse::<url::Url>().unwrap();
        assert!(WebApp::AppleMusic.allows_url(&parse("https://music.apple.com/us/album/x")));
        assert!(WebApp::AppleMusic.allows_url(&parse("https://beta.music.apple.com/")));
        assert!(!WebApp::AppleMusic.allows_url(&parse("https://music.apple.com.evil.example/")));

        assert!(WebApp::Twitch.allows_url(&parse("https://www.twitch.tv/somechannel")));
        assert!(WebApp::Twitch.allows_url(&parse("https://clips.twitch.tv/abc")));
        assert!(!WebApp::Twitch.allows_url(&parse("https://passport.twitch.tv/login")));
        assert!(!WebApp::Twitch.allows_url(&parse("https://twitch.tv.evil.example/")));

        assert!(WebApp::Kick.allows_url(&parse("https://kick.com/somechannel")));
        assert!(!WebApp::Kick.allows_url(&parse("https://kick.com.evil.example/")));
        assert!(!WebApp::Kick.allows_url(&parse("javascript:alert(1)")));
    }

    #[test]
    fn a_browsing_page_reports_no_media() {
        assert!(media_now(&json!({ "hasMedia": false, "title": "Twitch" }), false, false).is_none());
        assert!(media_now(&json!({ "hasMedia": true, "title": "   " }), false, false).is_none());
        assert!(media_now(&json!({ "title": "Twitch" }), false, false).is_none());
    }

    #[test]
    fn a_suspended_page_is_not_playing_and_the_card_is_clamped() {
        let value = json!({
            "hasMedia": true,
            "title": "  Stream  ",
            "artist": " channel ",
            "playing": true,
            "positionMs": -20.0,
            "durationMs": 90_000.0,
            "volumePercent": 140.0,
            "rate": 9.0,
        });
        let now = media_now(&value, false, true).unwrap();
        assert_eq!(now.title, "Stream");
        assert_eq!(now.artist, "channel");
        assert!(now.playing);
        assert!(now.audio);
        assert_eq!(now.position_ms, 0.0);
        assert_eq!(now.duration_ms, 90_000.0);
        assert_eq!(now.volume_percent, 100.0);
        assert_eq!(now.rate, 4.0);

        let frozen = media_now(&value, true, true).unwrap();
        assert!(!frozen.playing);
        assert!(!frozen.audio);
    }

    #[test]
    fn watch_url_distinguishes_channels_from_directories() {
        let parse = |raw: &str| raw.parse::<url::Url>().unwrap();
        assert!(is_watch_web_app_url("twitch", &parse("https://www.twitch.tv/elraenn")));
        assert!(is_watch_web_app_url("twitch", &parse("https://www.twitch.tv/videos/123456")));
        assert!(is_watch_web_app_url("twitch", &parse("https://clips.twitch.tv/NiceClip")));
        assert!(!is_watch_web_app_url("twitch", &parse("https://www.twitch.tv/")));
        assert!(!is_watch_web_app_url("twitch", &parse("https://www.twitch.tv/directory/gaming")));

        assert!(is_watch_web_app_url("kick", &parse("https://kick.com/xqc")));
        assert!(is_watch_web_app_url("kick", &parse("https://kick.com/xqc/videos/abc")));
        assert!(!is_watch_web_app_url("kick", &parse("https://kick.com/")));
        assert!(!is_watch_web_app_url("kick", &parse("https://kick.com/browse")));

        assert!(is_watch_web_app_url("applemusic", &parse("https://music.apple.com/us/album/x")));
        assert!(is_watch_web_app_url("netflix", &parse("https://www.netflix.com/watch/80057281")));
        assert!(!is_watch_web_app_url("netflix", &parse("https://www.netflix.com/browse")));
        assert!(is_watch_web_app_url("primevideo", &parse("https://www.primevideo.com/detail/xyz")));
        assert!(is_watch_web_app_url("disneyplus", &parse("https://www.disneyplus.com/play/abc")));
        assert!(WebApp::PrimeVideo.allows_url(&parse("https://www.amazon.com.tr/ap/signin")));
        assert!(WebApp::GeForceNow.allows_url(&parse("https://play.geforcenow.com/")));
        assert!(WebApp::GeForceNow.allows_url(&parse("https://gameplus.com.tr/giris")));
        assert!(WebApp::X.allows_url(&parse("https://x.com/home")));
        assert!(WebApp::WhatsApp.allows_url(&parse("https://web.whatsapp.com/")));
        assert!(WebApp::Reddit.allows_url(&parse("https://www.reddit.com/r/gaming")));
        assert!(WebApp::SoundCloud.allows_url(&parse("https://soundcloud.com/discover")));
        assert!(is_watch_web_app_url("hbomax", &parse("https://play.hbomax.com/video/watch/abc")));
        assert!(is_watch_web_app_url("hbomax", &parse("https://play.max.com/video/watch/abc")));
        assert!(!is_watch_web_app_url("hbomax", &parse("https://www.hbomax.com/")));
        assert!(is_watch_web_app_url("crunchyroll", &parse("https://www.crunchyroll.com/watch/G123/ep-1")));
        assert!(!is_watch_web_app_url("crunchyroll", &parse("https://www.crunchyroll.com/videos/popular")));
        assert!(is_watch_web_app_url("appletv", &parse("https://tv.apple.com/us/episode/pilot/umc.cmc.123")));
        assert!(!is_watch_web_app_url("appletv", &parse("https://tv.apple.com/")));
        assert!(is_watch_web_app_url("plex", &parse("https://app.plex.tv/desktop/")));
        assert!(WebApp::Tidal.allows_url(&parse("https://listen.tidal.com/album/123")));
        assert!(WebApp::Deezer.allows_url(&parse("https://www.deezer.com/us/playlist/123")));
        assert!(WebApp::XboxCloud.allows_url(&parse("https://www.xbox.com/en-US/play")));
        assert!(WebApp::Telegram.allows_url(&parse("https://web.telegram.org/a/")));
        assert!(WebApp::SteamDb.allows_url(&parse("https://steamdb.info/charts/")));
        assert!(WebApp::Hltb.allows_url(&parse("https://howlongtobeat.com/game/123")));
        assert!(WebApp::PcGamingWiki.allows_url(&parse("https://www.pcgamingwiki.com/wiki/Home")));
        assert!(WebApp::NexusMods.allows_url(&parse("https://www.nexusmods.com/skyrimspecialedition")));
    }

    #[test]
    fn custom_web_app_ids_and_hosts_are_validated() {
        assert!(is_custom_app_id("custom:netflix"));
        assert!(is_custom_app_id("custom:prime-video"));
        assert!(is_custom_app_id("custom:x1"));
        assert!(!is_custom_app_id("custom:x"));
        assert!(!is_custom_app_id("custom:-bad"));
        assert!(!is_custom_app_id("custom:bad-"));
        assert!(!is_custom_app_id("custom:BadUpper"));
        assert!(!is_custom_app_id("custom:a/b"));
        assert!(!is_custom_app_id("twitch"));

        let entry = CustomEntry {
            id: "custom:netflix".to_string(),
            label: "webapp-custom-netflix".to_string(),
            home_url: "https://www.netflix.com/".to_string(),
            root_host: "netflix.com".to_string(),
            state: Arc::new(AppState::new()),
        };
        let parse = |raw: &str| raw.parse::<url::Url>().unwrap();
        assert!(entry.allows_url(&parse("https://www.netflix.com/watch/123")));
        assert!(entry.allows_url(&parse("https://netflix.com/browse")));
        assert!(entry.allows_url(&parse("https://help.netflix.com/en")));
        assert!(!entry.allows_url(&parse("https://netflix.com.evil.example/")));
        assert!(!entry.allows_url(&parse("javascript:alert(1)")));
    }

    #[test]
    fn lru_eviction_picks_oldest_silent_tabs_only() {
        let tabs = vec![
            ("reddit".to_string(), 300),
            ("x".to_string(), 100),
            ("plex".to_string(), 500),
            ("steamdb".to_string(), 200),
            ("hltb".to_string(), 400),
            ("nexusmods".to_string(), 100),
        ];
        assert_eq!(
            select_lru_evictions(&tabs, 4),
            vec!["nexusmods".to_string(), "x".to_string()]
        );
        assert!(select_lru_evictions(&tabs, 6).is_empty());
        assert_eq!(select_lru_evictions(&tabs, 0).len(), 6);
    }

    #[test]
    fn nxm_url_parser_validates_strict_format() {
        let parse = |raw: &str| raw.parse::<url::Url>().unwrap();
        assert_eq!(
            parse_nxm_url(&parse("nxm://cyberpunk2077/mods/107/files/98765?key=abc&expires=123")),
            Some(NxmLink {
                game: "cyberpunk2077".to_string(),
                mod_id: 107,
                file_id: 98765,
            })
        );
        assert!(parse_nxm_url(&parse("https://www.nexusmods.com/games/cyberpunk2077")).is_none());
        assert!(parse_nxm_url(&parse("nxm://cyberpunk2077/mods/0/files/12")).is_none());
        assert!(parse_nxm_url(&parse("nxm://cyberpunk2077/mods/abc/files/12")).is_none());
        assert!(parse_nxm_url(&parse("nxm://evil.com/notmods/1/files/2")).is_none());
    }

    #[test]
    fn unread_query_parser_clamps_and_rejects_bad_values() {
        let parse = |raw: &str| raw.parse::<url::Url>().unwrap();
        assert_eq!(parse_unread_query(&parse("https://efxlve.local/webapp-unread?count=0")), Some(0));
        assert_eq!(parse_unread_query(&parse("https://efxlve.local/webapp-unread?count=7")), Some(7));
        assert_eq!(parse_unread_query(&parse("https://efxlve.local/webapp-unread?count=50000")), Some(9999));
        assert_eq!(parse_unread_query(&parse("https://efxlve.local/webapp-unread?count=bad")), None);
        assert_eq!(parse_unread_query(&parse("https://efxlve.local/webapp-unread")), None);
    }
}
