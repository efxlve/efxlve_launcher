//! Full Screen Mode controller pointer forwarding.
//!
//! The launcher gamepad loop translates stick/button edges into a small fixed
//! action vocabulary and this module evaluates it in the active embedded child
//! webview. The script only draws a pointer and dispatches DOM mouse events;
//! pages never receive launcher IPC.

use serde_json::json;
use tauri::{AppHandle, Manager, Webview};

pub(crate) const POINTER_SCRIPT: &str = include_str!("couch_pointer.js");

/// Runs the pointer command in the child page. Windows uses WebView2's native
/// ExecuteScript because Tauri's `eval` wrapper does not reach a child there.
#[cfg(windows)]
fn eval_child(view: &Webview, script: &str) -> Result<(), String> {
    use webview2_com::ExecuteScriptCompletedHandler;
    use windows::core::PCWSTR;

    let script = script.to_string();
    view.with_webview(move |platform| {
        let controller = platform.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };
        let handler = ExecuteScriptCompletedHandler::create(Box::new(
            |_result: windows::core::Result<()>, _text: String| Ok(()),
        ));
        let wide: Vec<u16> = script.encode_utf16().chain(std::iter::once(0)).collect();
        let _ = unsafe { core.ExecuteScript(PCWSTR(wide.as_ptr()), &handler) };
    })
    .map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn eval_child(view: &Webview, script: &str) -> Result<(), String> {
    view.eval(script).map_err(|e| e.to_string())
}

fn label_for_view(view: &str, store_id: Option<&str>) -> Option<String> {
    match view {
        "spotify" => Some("spotify-player".to_string()),
        "ytmusic" => Some("ytmusic-player".to_string()),
        "youtube" => Some("youtube-player".to_string()),
        "discord" => Some("discord-view".to_string()),
        "store" => store_id
            .and_then(crate::store_host::label_for_store_id)
            .or_else(crate::store_host::active_store_label),
        _ => crate::web_apps::web_app_label_for(view),
    }
}

fn clamp_delta(value: Option<f64>, limit: f64) -> f64 {
    match value {
        Some(v) if v.is_finite() => v.clamp(-limit, limit),
        _ => 0.0,
    }
}

/// Forwards one validated pointer action to the child webview of `view`.
#[tauri::command]
pub fn couch_pointer_action(
    app: AppHandle,
    view: String,
    action: String,
    dx: Option<f64>,
    dy: Option<f64>,
    store: Option<String>,
) -> Result<(), String> {
    if !matches!(
        action.as_str(),
        "show" | "hide" | "center" | "move" | "click" | "scroll" | "back"
    ) {
        return Err("bad_pointer_action".to_string());
    }
    let label =
        label_for_view(&view, store.as_deref()).ok_or_else(|| "no_pointer_view".to_string())?;
    let window = app
        .get_window("main")
        .ok_or_else(|| "no_main_window".to_string())?;
    let target = window
        .webviews()
        .into_iter()
        .find(|candidate| candidate.label() == label)
        .ok_or_else(|| "no_pointer_child".to_string())?;
    let x = clamp_delta(dx, 80.0);
    let y = clamp_delta(dy, 90.0);
    let script = format!(
        "window.__efxlveCouchPointer && window.__efxlveCouchPointer({}, {}, {});",
        json!(action),
        json!(x),
        json!(y)
    );
    eval_child(&target, &script)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_pointer_deltas_and_knows_actions() {
        assert_eq!(clamp_delta(Some(500.0), 80.0), 80.0);
        assert_eq!(clamp_delta(Some(f64::NAN), 80.0), 0.0);
        assert_eq!(clamp_delta(None, 90.0), 0.0);
        assert_eq!(clamp_delta(Some(-42.5), 80.0), -42.5);
    }

    #[test]
    fn pointer_script_has_no_launcher_ipc() {
        assert!(POINTER_SCRIPT.contains("__efxlveCouchPointer"));
        assert!(POINTER_SCRIPT.contains("elementFromPoint"));
        assert!(!POINTER_SCRIPT.contains("__TAURI__"));
        assert!(!POINTER_SCRIPT.contains("invoke("));
    }

    #[test]
    fn store_pointer_targets_are_sanitized_webview_labels() {
        assert_eq!(
            label_for_view("store", Some("Epic")),
            Some("store-view-epic".to_string())
        );
        assert_eq!(
            label_for_view("store", Some("../steam")),
            Some("store-view-steam".to_string())
        );
        assert_eq!(
            crate::store_host::label_for_store_id("hello world"),
            Some("store-view-helloworld".to_string())
        );
        assert_eq!(crate::store_host::label_for_store_id(""), None);
        assert_eq!(crate::store_host::label_for_store_id("../.."), None);
    }
}
