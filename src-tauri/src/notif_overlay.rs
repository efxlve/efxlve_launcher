//! Notification dropdown drawn above the store child webview.
//!
//! The store is a native WebView2 child, so it paints over the main document.
//! This second child is only the dropdown. It stays the same size as the panel
//! and is raised after every store bounds change, so the store page does not
//! move and does not cover the list.

use tauri::{AppHandle, Emitter, Manager};

const LABEL: &str = "notif-overlay";

static OVERLAY_OPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Bumped on hide so a show that was already in flight does not reopen the panel.
static OVERLAY_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Last logical rect of the open dropdown, used to find its native child window.
static OVERLAY_RECT: std::sync::Mutex<(f64, f64, f64, f64)> = std::sync::Mutex::new((0.0, 0.0, 0.0, 0.0));

/// Puts the notification child above the store, if the panel is open.
pub fn raise_if_open(window: &tauri::Window) {
    if !OVERLAY_OPEN.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    let Some(webview) = window.get_webview(LABEL) else {
        return;
    };
    raise_host(&webview);
}

/// Re-raises the dropdown after another child changed its own bounds. `show`
/// and `set_bounds` can lift that child above the dropdown, and WebView2 may
/// apply the new z-order a beat later, so the raise is repeated once.
pub fn raise_if_open_soon(window: &tauri::Window) {
    raise_if_open(window);
    raise_soon(window, [140, 420]);
}

/// Delayed raises for a dropdown that has just been placed. Every pass asks
/// `raise_if_open` again, so a panel that was closed in the meantime is never
/// brought back to the front. A closed panel must not spawn the task at all:
/// every store and Spotify placement calls this.
fn raise_soon(window: &tauri::Window, delays: [u64; 2]) {
    if !OVERLAY_OPEN.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    let host = window.clone();
    tauri::async_runtime::spawn(async move {
        for delay in delays {
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            raise_if_open(&host);
        }
    });
}

/// Raises the dropdown's native host above its sibling child webviews.
///
/// The host is the WebView2 controller's own parent window, so no rectangle has
/// to be guessed. `SWP_SHOWWINDOW` is deliberately absent: showing a host whose
/// controller is hidden leaves an empty, transparent WebView2 window on top of
/// the shell, and that window still swallows every click inside its rectangle.
fn raise_host(webview: &tauri::Webview) {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        };
        let _ = webview.with_webview(|platform| {
            let mut host = HWND::default();
            if unsafe { platform.controller().ParentWindow(&mut host) }.is_err() || host.0.is_null() {
                return;
            }
            let _ = unsafe {
                SetWindowPos(
                    host,
                    Some(HWND_TOP),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                )
            };
        });
    }
    #[cfg(target_os = "linux")]
    {
        crate::child_webview::raise(webview);
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = webview;
    }
}

/// `act` and `id` from a dropdown click (`https://efxlve.local/act?...`).
pub(crate) fn notif_act_from_url(url: &url::Url) -> Option<(String, String)> {
    if url.host_str() != Some("efxlve.local") || url.path() != "/act" {
        return None;
    }
    let mut act = String::new();
    let mut id = String::new();
    for (key, value) in url.query_pairs() {
        if key == "act" {
            act = value.into_owned();
        } else if key == "id" {
            id = value.into_owned();
        }
    }
    if act.is_empty() {
        None
    } else {
        Some((act, id))
    }
}

static PENDING_HTML: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

fn write_document_js(document: &str) -> String {
    let payload = serde_json::to_string(document).unwrap_or_else(|_| "\"\"".to_string());
    format!("document.open();document.write({payload});document.close();")
}

/// Binds the dropdown's clicks after every document write.
///
/// The host is a local app page (`notif-overlay.html`), so `document.open()`
/// keeps the app origin and the IPC bridge stays usable. A command is the
/// reliable channel: the old fake navigation (`https://efxlve.local/act`) is a
/// cross-origin hop that WebView2 can drop, which left every row dead over the
/// store, Spotify and Discord pages. That navigation remains as a fallback.
const OVERLAY_BIND_SCRIPT: &str = r#"
(() => {
  const send = (act, id) => {
    const ipc = window.__TAURI_INTERNALS__;
    if (ipc && ipc.invoke) {
      ipc.invoke("notif_overlay_act", { act, id: id || "" }).catch(() => {
        location.href = "https://efxlve.local/act?act=" + encodeURIComponent(act) +
          "&id=" + encodeURIComponent(id || "") + "&t=" + Date.now();
      });
      return;
    }
    location.href = "https://efxlve.local/act?act=" + encodeURIComponent(act) +
      "&id=" + encodeURIComponent(id || "") + "&t=" + Date.now();
  };
  document.addEventListener("click", (event) => {
    const node = event.target && event.target.closest ? event.target.closest("[data-act]") : null;
    if (!node) return;
    event.preventDefault();
    send(node.getAttribute("data-act") || "", node.getAttribute("data-id") || "");
  });
  // A broken achievement icon must leave the game cover and the glyph underneath.
  document.addEventListener("error", (event) => {
    const img = event.target;
    if (img && img.classList && img.classList.contains("notif-ach-img")) img.remove();
  }, true);
  // The dropdown owns the keyboard once it is clicked; Escape must still close
  // it (and the changelog card, which shares this host).
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    send("overlay-close", "");
  });
})()
"#;

fn publish_document(webview: &tauri::Webview, document: &str) {
    if let Ok(mut slot) = PENDING_HTML.lock() {
        *slot = document.to_string();
    }
    let _ = webview.eval(&format!("{}{}", write_document_js(document), OVERLAY_BIND_SCRIPT));
}

/// The changelog card shares its stylesheet with the app: `modals.css` imports
/// `src/styles/changelog.css` and this host embeds the same file, so both paint
/// one card.
const CHANGELOG_CSS: &str = include_str!("../../src/styles/changelog.css");

fn overlay_document(panel_html: &str) -> String {
    const CSS: &str = r#"
      html, body { margin: 0; height: 100%; background: #000000; color: #fff; overflow: hidden;
        font-family: "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
      * { scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, 0.14) transparent; }
      button { font-family: inherit; }
      .notif-panel { position: static; width: 100%; height: 100%; max-height: none; box-sizing: border-box;
        display: flex; flex-direction: column; overflow: hidden; background: var(--surface-1, #0a0a0a);
        border: 1px solid var(--line-strong, rgba(255,255,255,0.12)); border-radius: var(--r-md, 10px); }
      .notif-head { display: flex; align-items: center; justify-content: space-between; gap: 10px;
        padding: 12px 14px; border-bottom: 1px solid var(--line, rgba(255,255,255,0.06)); }
      .notif-title { display: inline-flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 600; }
      .notif-head-actions { display: flex; gap: 4px; }
      .notif-action { border: none; background: transparent; color: var(--text-2, #9a9a9a); font-size: 12px;
        padding: 4px 6px; border-radius: 4px; cursor: pointer; }
      .notif-action:hover { background: var(--surface-2, #141414); color: var(--text, #ffffff); }
      .notif-tabs { display: flex; align-items: center; gap: 10px; padding: 0 14px;
        border-bottom: 1px solid var(--line, rgba(255,255,255,0.06)); }
      .notif-tabs .tab { position: relative; height: 35px; padding: 0; border: none; background: none;
        color: var(--text-2, #9a9a9a); font-size: 12px; font-weight: 500; cursor: pointer;
        display: inline-flex; align-items: center; gap: 5px; }
      .notif-tabs .tab svg { width: 13px; height: 13px; opacity: 0.75; }
      .notif-tabs .tab.active svg { opacity: 1; }
      .notif-tabs .tab:hover, .notif-tabs .tab.active { color: var(--text, #ffffff); }
      .notif-tabs .tab.active::after { content: ""; position: absolute; left: 0; right: 0; bottom: -1px;
        height: 2px; background: var(--accent, #ffffff); }
      .notif-tabs .tab .count { display: inline-flex; align-items: center; justify-content: center;
        min-width: 15px; height: 17px; padding: 0 4px; border-radius: 9px;
        background: var(--surface-3, #1e1e1e); color: var(--text-2, #9a9a9a);
        font-size: 10px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .notif-tabs .tab.active .count { color: var(--text, #ffffff); }
      .notif-list { overflow-y: auto; flex: 1; min-height: 0; display: flex; flex-direction: column; }
      .notif-item { display: flex; align-items: flex-start; gap: 10px; width: 100%; padding: 10px 14px;
        text-align: left; border: none; border-bottom: 1px solid var(--line, rgba(255,255,255,0.06));
        background: transparent; color: var(--text, #ffffff); cursor: pointer; }
      .notif-item:hover { background: var(--surface-2, #141414); }
      .notif-item.unread { background: var(--accent-tint, rgba(255,255,255,0.08)); }
      .notif-item-icon { width: 28px; height: 28px; border-radius: 6px; flex-shrink: 0;
        display: grid; place-items: center; background: var(--surface-2, #141414); color: var(--text-2, #9a9a9a); }
      .notif-item-art { position: relative; overflow: hidden; }
      .notif-art { position: absolute; inset: 0; background-position: center; background-size: cover; }
      .notif-ach-img { position: absolute; inset: 0; width: 100%; height: 100%;
        object-fit: cover; background: var(--surface-2, #141414); }
      .notif-item-store { align-self: center; margin-left: auto; flex-shrink: 0; opacity: 0.75; }
      .notif-item-store img { display: block; }
      .notif-item-icon.kind-download { color: var(--ok, #2fb36d); }
      .notif-item-icon.kind-update { color: var(--warn, #e0a32e); }
      .notif-item-icon.kind-app { color: var(--warn, #e0a32e); }
      .notif-item-icon.kind-eos { color: var(--warn, #e0a32e); }
      .notif-item-icon.kind-error { color: var(--err, #e5484d); }
      .notif-item-icon.kind-social { color: var(--accent, #ffffff); }
      .notif-item-icon.kind-achievement { color: var(--warn, #e0a32e); }
      .notif-item-icon.kind-cloud { color: var(--accent, #ffffff); }
      .notif-item-icon.kind-cloud-error { color: var(--err, #e5484d); }
      .notif-item-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
      .notif-item-title { font-size: 13px; font-weight: 500; }
      .notif-item-text { font-size: 12px; color: var(--text-2, #9a9a9a); overflow: hidden;
        display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
      .notif-item-act { display: inline-flex; align-items: center; gap: 4px; align-self: flex-start; margin-top: 2px;
        height: 20px; padding: 0 7px; border-radius: 4px; background: var(--accent, #ffffff);
        color: var(--on-accent, #000000); font-size: 11px; font-weight: 600; }
      .notif-item-act svg { width: 12px; height: 12px; }
      .notif-item-time { font-size: 11px; color: var(--text-3, #5c5c5c); font-variant-numeric: tabular-nums; }
      .notif-empty { display: flex; flex-direction: column; align-items: center; gap: 8px;
        padding: 32px 0; color: var(--text-3, #5c5c5c); font-size: 13px; }
      .notif-empty p { margin: 0; }
    "#;
    // The changelog card fills a host that is already sized to it.
    const FRAME: &str = r#"
      .changelog-backdrop { position: absolute; inset: 0; display: flex; padding: 0; background: transparent; }
      .changelog-dialog { width: 100%; height: 100%; max-width: none; max-height: none; }
    "#;
    format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><style>{CSS}\n{CHANGELOG_CSS}\n{FRAME}</style></head><body>{panel_html}</body></html>"
    )
}

const ARM_STORE_CLICK: &str = r#"
(() => {
  window.__efxlveNotifAway = true;
  if (window.__efxlveNotifAwayBound) return;
  window.__efxlveNotifAwayBound = true;
  document.addEventListener("pointerdown", (ev) => {
    if (!window.__efxlveNotifAway) return;
    window.__efxlveNotifAway = false;
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof window.__efxlveCommand === "function") {
      window.__efxlveCommand("notif-close");
      return;
    }
    location.href = "https://efxlve.local/notif-close?t=" + Date.now();
  }, true);
})()
"#;

/// True for a child that can cover the notification dropdown and therefore
/// has to carry the click-away listener.
fn is_embedded_child_label(label: &str) -> bool {
    label.starts_with("store-view-")
        || label.starts_with("epic-store-view")
        || label == "spotify-player"
        || label == "ytmusic-player"
        || label == "youtube-player"
        || label == "discord-view"
        || label.starts_with("webapp-")
}

fn embedded_children(window: &tauri::Window) -> Vec<tauri::Webview> {
    window
        .webviews()
        .into_iter()
        .filter(|w| is_embedded_child_label(w.label()))
        .collect()
}

fn arm_embedded_clicks(window: &tauri::Window, armed: bool) {
    let script = if armed {
        ARM_STORE_CLICK
    } else {
        "window.__efxlveNotifAway = false;"
    };
    for view in embedded_children(window) {
        let _ = view.eval(script);
    }
}

/// Sizes the host, waits a beat, then shows it: a visible child paints at its
/// previous bounds for a frame (the "opens small, then jumps" flash). Callers
/// hide the host first. Also re-raises it above the storefront/Spotify siblings.
///
/// The epoch is the one read by `show_notif_overlay`: a close that lands during
/// the wait must win, and the panel must not be shown again for a document the
/// person has already dismissed. Returns true only when the panel is on screen,
/// because the caller arms the embedded children for the outside click.
async fn present_overlay(
    webview: &tauri::Webview,
    window: &tauri::Window,
    epoch: u64,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> bool {
    let width = width.max(160.0);
    let height = height.max(72.0);
    if let Ok(mut slot) = OVERLAY_RECT.lock() {
        *slot = (x, y, width, height);
    }
    let _ = crate::child_webview::place(webview, x, y, width, height);
    tokio::time::sleep(std::time::Duration::from_millis(40)).await;
    if OVERLAY_EPOCH.load(std::sync::atomic::Ordering::Relaxed) != epoch {
        return false;
    }
    let _ = crate::child_webview::show(webview);
    raise_host(webview);
    raise_soon(window, [180, 520]);
    true
}

/// Opens the dropdown above the store. `html` is the `.notif-panel` markup.
#[tauri::command]
pub async fn show_notif_overlay(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    html: String,
) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "@t:win.mainWindowNotFound".to_string())?;
    let document = overlay_document(&html);
    // A new generation: a retry still waiting from an earlier panel must not
    // write its list over this document, and a show that was mid-flight must not
    // win. Only a hide used to bump the epoch, so two shows inside one session
    // shared it and the older delayed write could land last.
    let epoch = OVERLAY_EPOCH.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    if let Ok(mut slot) = PENDING_HTML.lock() {
        *slot = document.clone();
    }

    if let Some(webview) = window.get_webview(LABEL) {
        if OVERLAY_EPOCH.load(std::sync::atomic::Ordering::Relaxed) != epoch {
            return Ok(());
        }
        OVERLAY_OPEN.store(true, std::sync::atomic::Ordering::Relaxed);
        let _ = crate::child_webview::hide(&webview);
        publish_document(&webview, &document);
        // Arming the embedded children is the outside click handler: doing it for
        // a panel the epoch check just refused would swallow the next click in the
        // store, Spotify or Discord page with nothing on screen.
        if present_overlay(&webview, &window, epoch, x, y, width, height).await {
            arm_embedded_clicks(&window, true);
        }
        return Ok(());
    }

    let app_nav = app.clone();
    let builder = tauri::webview::WebviewBuilder::new(
        LABEL,
        tauri::WebviewUrl::App("notif-overlay.html".into()),
    )
    .background_color(tauri::webview::Color(0, 0, 0, 255))
    .on_page_load(move |webview, payload| {
        if payload.event() != tauri::webview::PageLoadEvent::Finished {
            return;
        }
        if let Ok(html) = PENDING_HTML.lock() {
            if !html.is_empty() {
                let _ = webview.eval(&format!("{}{}", write_document_js(&html), OVERLAY_BIND_SCRIPT));
            }
        }
        if let Some(host) = webview.app_handle().get_window("main") {
            raise_if_open(&host);
        }
    })
    .on_navigation(move |target| {
        // The host page is the app's own local document: it must load, and
        // keeping it local is what lets the dropdown use the IPC bridge.
        if target.scheme() == "about" || target.path() == "/notif-overlay.html" {
            return true;
        }
        if let Some((act, id)) = notif_act_from_url(target) {
            let _ = app_nav.emit(
                "notif-overlay-act",
                serde_json::json!({ "act": act, "id": id }),
            );
        }
        false
    });

    let clamped_w = width.max(160.0);
    let clamped_h = height.max(72.0);
    let webview =
        crate::child_webview::add_child(&window, builder, x, y, clamped_w, clamped_h, false)
            .await?;
    if OVERLAY_EPOCH.load(std::sync::atomic::Ordering::Relaxed) != epoch {
        let _ = crate::child_webview::hide(&webview);
        return Ok(());
    }
    OVERLAY_OPEN.store(true, std::sync::atomic::Ordering::Relaxed);
    // The local host page can finish loading before an eval is possible, and
    // the page-load write is the only other path: a freshly created host must
    // get its document here or the first open shows a blank panel.
    let _ = crate::child_webview::hide(&webview);
    publish_document(&webview, &document);
    if let Some(host) = app.get_window("main") {
        if present_overlay(&webview, &host, epoch, x, y, clamped_w, clamped_h).await {
            arm_embedded_clicks(&host, true);
        }
    }
    let again = webview.clone();
    let retry_doc = document.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        // A close, or a newer panel, owns this host now: writing the old document
        // would replace the list on screen with a dismissed one.
        if OVERLAY_EPOCH.load(std::sync::atomic::Ordering::Relaxed) != epoch {
            return;
        }
        publish_document(&again, &retry_doc);
    });
    Ok(())
}

/// Moves an open dropdown. Does not reload the list.
#[tauri::command]
pub fn move_notif_overlay(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if !OVERLAY_OPEN.load(std::sync::atomic::Ordering::Relaxed) {
        return Ok(());
    }
    let window = app
        .get_window("main")
        .ok_or_else(|| "@t:win.mainWindowNotFound".to_string())?;
    let Some(webview) = window.get_webview(LABEL) else {
        return Ok(());
    };
    let width = width.max(160.0);
    let height = height.max(72.0);
    // A move while the host is open: no hide/show, that would flicker.
    if let Ok(mut slot) = OVERLAY_RECT.lock() {
        *slot = (x, y, width, height);
    }
    let _ = crate::child_webview::show_at(&webview, x, y, width, height);
    raise_host(&webview);
    Ok(())
}

/// A click inside the dropdown. The overlay document has the app's IPC bridge,
/// so it reports the action here instead of pretending to navigate: a fake
/// navigation is dropped by some WebView2 builds, which left every row dead.
/// Emitting the event keeps the same handler the browser (HTML) panel uses.
#[tauri::command]
pub fn notif_overlay_act(app: AppHandle, act: String, id: Option<String>) -> Result<(), String> {
    app.emit(
        "notif-overlay-act",
        serde_json::json!({ "act": act, "id": id.unwrap_or_default() }),
    )
    .map_err(|error| error.to_string())
}

/// Hides the dropdown without shrinking it to 1×1.
#[tauri::command]
pub fn hide_notif_overlay(app: AppHandle) -> Result<(), String> {
    OVERLAY_EPOCH.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    OVERLAY_OPEN.store(false, std::sync::atomic::Ordering::Relaxed);
    let Some(window) = app.get_window("main") else {
        return Ok(());
    };
    arm_embedded_clicks(&window, false);
    let Some(webview) = window.get_webview(LABEL) else {
        return Ok(());
    };
    // Parked off-screen, but at its last size: shrinking it here made the next
    // open paint a frame at that smaller size before the new bounds landed.
    let (_, _, width, height) = OVERLAY_RECT
        .lock()
        .map(|slot| *slot)
        .unwrap_or((-10000.0, -10000.0, 400.0, 480.0));
    let _ = crate::child_webview::park_hidden(
        &webview,
        -10000.0,
        -10000.0,
        width.max(160.0),
        height.max(72.0),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{is_embedded_child_label, notif_act_from_url, overlay_document, OVERLAY_BIND_SCRIPT};

    #[test]
    fn web_app_children_are_armed_for_the_outside_click() {
        for label in [
            "webapp-twitch",
            "webapp-kick",
            "webapp-custom-plex",
            "store-view-epic",
            "youtube-player",
        ] {
            assert!(is_embedded_child_label(label), "{label}");
        }
        assert!(!is_embedded_child_label("main"));
        assert!(!is_embedded_child_label("notif-overlay"));
    }

    #[test]
    fn a_dropdown_click_carries_the_action() {
        let url = url::Url::parse("https://efxlve.local/act?act=notif-open&id=Sugar").unwrap();
        assert_eq!(
            notif_act_from_url(&url),
            Some(("notif-open".into(), "Sugar".into()))
        );
        let other = url::Url::parse("https://efxlve.local/open-game?app=Sugar").unwrap();
        assert_eq!(notif_act_from_url(&other), None);
    }

    #[test]
    fn the_document_wraps_the_panel() {
        let doc = overlay_document("<p>hello</p>");
        assert!(doc.contains("<p>hello</p>"));
        // The click handler is installed after the write, on the local host
        // page, so it can reach the shell through the IPC bridge.
        assert!(!doc.contains("<script>"));
        assert!(OVERLAY_BIND_SCRIPT.contains("notif_overlay_act"));
        assert!(OVERLAY_BIND_SCRIPT.contains("efxlve.local/"));
    }
}
