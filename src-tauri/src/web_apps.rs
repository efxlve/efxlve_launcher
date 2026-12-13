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

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Webview, WebviewBuilder, WebviewUrl};
use tauri_plugin_opener::OpenerExt;

use crate::{child_webview, webview_power};

const MAX_CUSTOM_WEB_APPS: usize = 16;

/// Maximum number of hidden, silent web app renderers kept warm in memory at
/// once. Opening another tab evicts the oldest silent parked renderer (saving
/// its URL first) so browsing across 20+ built-in apps cannot exhaust RAM.
const MAX_SILENT_BACKGROUND_WEBVIEWS: usize = 4;

/// Off-screen sliver while the page is suspended.
const PARK_RECT: (f64, f64, f64, f64) = (-400.0, -400.0, 100.0, 100.0);

/// Page script shared by the three web apps (`web_app_media.js`).
const WEB_APP_MEDIA_SCRIPT: &str = include_str!("web_app_media.js");

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(usize)]
enum WebApp {
    AppleMusic = 0,
    Twitch = 1,
    Kick = 2,
    Netflix = 3,
    PrimeVideo = 4,
    DisneyPlus = 5,
    SoundCloud = 6,
    WhatsApp = 7,
    X = 8,
    Reddit = 9,
    GeForceNow = 10,
    Tidal = 11,
    Deezer = 12,
    HboMax = 13,
    Crunchyroll = 14,
    AppleTv = 15,
    Plex = 16,
    XboxCloud = 17,
    Telegram = 18,
    SteamDb = 19,
    Hltb = 20,
    PcGamingWiki = 21,
    NexusMods = 22,
}

pub(crate) fn is_builtin_web_app(raw: &str) -> bool {
    WebApp::parse(raw).is_ok()
}

pub(crate) fn allows_any_builtin_url(url: &url::Url) -> bool {
    WebApp::ALL.iter().any(|app| app.allows_url(url))
}

fn host_matches(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

impl WebApp {
    const ALL: [Self; 23] = [
        Self::AppleMusic,
        Self::Twitch,
        Self::Kick,
        Self::Netflix,
        Self::PrimeVideo,
        Self::DisneyPlus,
        Self::SoundCloud,
        Self::WhatsApp,
        Self::X,
        Self::Reddit,
        Self::GeForceNow,
        Self::Tidal,
        Self::Deezer,
        Self::HboMax,
        Self::Crunchyroll,
        Self::AppleTv,
        Self::Plex,
        Self::XboxCloud,
        Self::Telegram,
        Self::SteamDb,
        Self::Hltb,
        Self::PcGamingWiki,
        Self::NexusMods,
    ];

    fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "applemusic" => Ok(Self::AppleMusic),
            "twitch" => Ok(Self::Twitch),
            "kick" => Ok(Self::Kick),
            "netflix" => Ok(Self::Netflix),
            "primevideo" => Ok(Self::PrimeVideo),
            "disneyplus" => Ok(Self::DisneyPlus),
            "soundcloud" => Ok(Self::SoundCloud),
            "whatsapp" => Ok(Self::WhatsApp),
            "x" => Ok(Self::X),
            "reddit" => Ok(Self::Reddit),
            "geforcenow" => Ok(Self::GeForceNow),
            "tidal" => Ok(Self::Tidal),
            "deezer" => Ok(Self::Deezer),
            "hbomax" => Ok(Self::HboMax),
            "crunchyroll" => Ok(Self::Crunchyroll),
            "appletv" => Ok(Self::AppleTv),
            "plex" => Ok(Self::Plex),
            "xboxcloud" => Ok(Self::XboxCloud),
            "telegram" => Ok(Self::Telegram),
            "steamdb" => Ok(Self::SteamDb),
            "hltb" => Ok(Self::Hltb),
            "pcgamingwiki" => Ok(Self::PcGamingWiki),
            "nexusmods" => Ok(Self::NexusMods),
            _ => Err("bad_web_app".to_string()),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::AppleMusic => "applemusic",
            Self::Twitch => "twitch",
            Self::Kick => "kick",
            Self::Netflix => "netflix",
            Self::PrimeVideo => "primevideo",
            Self::DisneyPlus => "disneyplus",
            Self::SoundCloud => "soundcloud",
            Self::WhatsApp => "whatsapp",
            Self::X => "x",
            Self::Reddit => "reddit",
            Self::GeForceNow => "geforcenow",
            Self::Tidal => "tidal",
            Self::Deezer => "deezer",
            Self::HboMax => "hbomax",
            Self::Crunchyroll => "crunchyroll",
            Self::AppleTv => "appletv",
            Self::Plex => "plex",
            Self::XboxCloud => "xboxcloud",
            Self::Telegram => "telegram",
            Self::SteamDb => "steamdb",
            Self::Hltb => "hltb",
            Self::PcGamingWiki => "pcgamingwiki",
            Self::NexusMods => "nexusmods",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::AppleMusic => "webapp-applemusic",
            Self::Twitch => "webapp-twitch",
            Self::Kick => "webapp-kick",
            Self::Netflix => "webapp-netflix",
            Self::PrimeVideo => "webapp-primevideo",
            Self::DisneyPlus => "webapp-disneyplus",
            Self::SoundCloud => "webapp-soundcloud",
            Self::WhatsApp => "webapp-whatsapp",
            Self::X => "webapp-x",
            Self::Reddit => "webapp-reddit",
            Self::GeForceNow => "webapp-geforcenow",
            Self::Tidal => "webapp-tidal",
            Self::Deezer => "webapp-deezer",
            Self::HboMax => "webapp-hbomax",
            Self::Crunchyroll => "webapp-crunchyroll",
            Self::AppleTv => "webapp-appletv",
            Self::Plex => "webapp-plex",
            Self::XboxCloud => "webapp-xboxcloud",
            Self::Telegram => "webapp-telegram",
            Self::SteamDb => "webapp-steamdb",
            Self::Hltb => "webapp-hltb",
            Self::PcGamingWiki => "webapp-pcgamingwiki",
            Self::NexusMods => "webapp-nexusmods",
        }
    }

    fn home_url(self) -> &'static str {
        match self {
            Self::AppleMusic => "https://music.apple.com/",
            Self::Twitch => "https://www.twitch.tv/",
            Self::Kick => "https://kick.com/",
            Self::Netflix => "https://www.netflix.com/",
            Self::PrimeVideo => "https://www.primevideo.com/",
            Self::DisneyPlus => "https://www.disneyplus.com/",
            Self::SoundCloud => "https://soundcloud.com/",
            Self::WhatsApp => "https://web.whatsapp.com/",
            Self::X => "https://x.com/",
            Self::Reddit => "https://www.reddit.com/",
            Self::GeForceNow => "https://play.geforcenow.com/",
            Self::Tidal => "https://listen.tidal.com/",
            Self::Deezer => "https://www.deezer.com/",
            Self::HboMax => "https://www.hbomax.com/",
            Self::Crunchyroll => "https://www.crunchyroll.com/",
            Self::AppleTv => "https://tv.apple.com/",
            Self::Plex => "https://app.plex.tv/",
            Self::XboxCloud => "https://www.xbox.com/play",
            Self::Telegram => "https://web.telegram.org/",
            Self::SteamDb => "https://steamdb.info/",
            Self::Hltb => "https://howlongtobeat.com/",
            Self::PcGamingWiki => "https://www.pcgamingwiki.com/",
            Self::NexusMods => "https://www.nexusmods.com/",
        }
    }

    /// A saved page is only restored on the app's own site (including regional
    /// login/streaming subdomains for Prime Video, Disney+, HBO Max and GeForce NOW).
    fn allows_url(self, url: &url::Url) -> bool {
        if !matches!(url.scheme(), "http" | "https") {
            return false;
        }
        let Some(host) = url.host_str().map(|host| host.to_ascii_lowercase()) else {
            return false;
        };
        match self {
            Self::AppleMusic => host == "music.apple.com" || host == "beta.music.apple.com",
            Self::Twitch => {
                host == "twitch.tv"
                    || (host.ends_with(".twitch.tv")
                        && !host.starts_with("passport.")
                        && !host.starts_with("id."))
            }
            Self::Kick => host == "kick.com" || host == "www.kick.com",
            Self::Netflix => host_matches(&host, "netflix.com"),
            Self::PrimeVideo => {
                host_matches(&host, "primevideo.com")
                    || host_matches(&host, "amazon.com")
                    || host_matches(&host, "amazon.com.tr")
                    || host_matches(&host, "amazon.de")
                    || host_matches(&host, "amazon.co.uk")
                    || host_matches(&host, "amazon.fr")
                    || host_matches(&host, "amazon.it")
                    || host_matches(&host, "amazon.es")
                    || host_matches(&host, "amazon.co.jp")
            }
            Self::DisneyPlus => {
                host_matches(&host, "disneyplus.com")
                    || host_matches(&host, "disney.com")
                    || host_matches(&host, "go.com")
            }
            Self::SoundCloud => host_matches(&host, "soundcloud.com"),
            Self::WhatsApp => host_matches(&host, "whatsapp.com"),
            Self::X => host_matches(&host, "x.com") || host_matches(&host, "twitter.com"),
            Self::Reddit => host_matches(&host, "reddit.com"),
            Self::GeForceNow => {
                host_matches(&host, "geforcenow.com")
                    || host_matches(&host, "nvidia.com")
                    || host_matches(&host, "gameplus.com.tr")
                    || host_matches(&host, "abya.com")
            }
            Self::Tidal => host_matches(&host, "tidal.com"),
            Self::Deezer => host_matches(&host, "deezer.com"),
            Self::HboMax => host_matches(&host, "hbomax.com") || host_matches(&host, "max.com"),
            Self::Crunchyroll => host_matches(&host, "crunchyroll.com"),
            Self::AppleTv => host == "tv.apple.com" || host.ends_with(".tv.apple.com"),
            Self::Plex => host_matches(&host, "plex.tv") || host_matches(&host, "plex.direct"),
            Self::XboxCloud => {
                host_matches(&host, "xbox.com") || host_matches(&host, "xboxlive.com")
            }
            Self::Telegram => host_matches(&host, "telegram.org") || host == "t.me",
            Self::SteamDb => host_matches(&host, "steamdb.info"),
            Self::Hltb => host_matches(&host, "howlongtobeat.com"),
            Self::PcGamingWiki => host_matches(&host, "pcgamingwiki.com"),
            Self::NexusMods => host_matches(&host, "nexusmods.com"),
        }
    }

    fn state(self) -> &'static AppState {
        &BUILTIN_STATES[self as usize]
    }
}

/// Per-service rectangle and suspension flags; each page is independent.
struct AppState {
    suspended: AtomicBool,
    parked: AtomicBool,
    creating: AtomicBool,
    want_visible: AtomicBool,
    last_active: AtomicU64,
    unread: AtomicU32,
    last_rect: Mutex<Option<(f64, f64, f64, f64)>>,
}

impl AppState {
    const fn new() -> Self {
        Self {
            suspended: AtomicBool::new(false),
            parked: AtomicBool::new(false),
            creating: AtomicBool::new(false),
            want_visible: AtomicBool::new(false),
            last_active: AtomicU64::new(0),
            unread: AtomicU32::new(0),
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

static BUILTIN_STATES: [AppState; 23] = [
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
    AppState::new(),
];

/// Validates a custom web app id (`custom:<slug>`, 2–32 lowercase ASCII alnum/hyphen).
pub(crate) fn is_custom_app_id(raw: &str) -> bool {
    let Some(slug) = raw.strip_prefix("custom:") else {
        return false;
    };
    if slug.len() < 2 || slug.len() > 32 {
        return false;
    }
    let bytes = slug.as_bytes();
    if !bytes[0].is_ascii_alphanumeric() || !bytes[bytes.len() - 1].is_ascii_alphanumeric() {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

#[derive(Clone)]
struct CustomEntry {
    id: String,
    label: String,
    home_url: String,
    root_host: String,
    state: Arc<AppState>,
}

impl CustomEntry {
    fn allows_url(&self, url: &url::Url) -> bool {
        if !matches!(url.scheme(), "http" | "https") {
            return false;
        }
        let Some(host) = url.host_str().map(|h| h.to_ascii_lowercase()) else {
            return false;
        };
        let normalized = host.strip_prefix("www.").unwrap_or(&host);
        normalized == self.root_host || normalized.ends_with(&format!(".{}", self.root_host))
    }
}

static CUSTOM_APPS: Mutex<Option<HashMap<String, CustomEntry>>> = Mutex::new(None);
static BROWSE_SEQ: AtomicU64 = AtomicU64::new(1);
static BROWSE_PENDING: Mutex<Option<HashMap<u64, tokio::sync::oneshot::Sender<Value>>>> =
    Mutex::new(None);

fn resolve_browse_reply(target: &url::Url) {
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

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomWebAppInput {
    pub id: String,
    pub url: String,
}

#[derive(Clone)]
enum ServiceTarget {
    BuiltIn(WebApp),
    Custom(CustomEntry),
}

impl ServiceTarget {
    fn resolve(raw: &str) -> Result<Self, String> {
        if let Ok(built) = WebApp::parse(raw) {
            return Ok(Self::BuiltIn(built));
        }
        if is_custom_app_id(raw) {
            if let Ok(guard) = CUSTOM_APPS.lock() {
                if let Some(entry) = guard.as_ref().and_then(|map| map.get(raw)) {
                    return Ok(Self::Custom(entry.clone()));
                }
            }
        }
        Err("bad_web_app".to_string())
    }

    fn all_targets() -> Vec<Self> {
        let mut out: Vec<Self> = WebApp::ALL.into_iter().map(Self::BuiltIn).collect();
        if let Ok(guard) = CUSTOM_APPS.lock() {
            if let Some(map) = guard.as_ref() {
                out.extend(map.values().cloned().map(Self::Custom));
            }
        }
        out
    }

    fn id(&self) -> String {
        match self {
            Self::BuiltIn(w) => w.as_str().to_string(),
            Self::Custom(c) => c.id.clone(),
        }
    }

    fn label(&self) -> String {
        match self {
            Self::BuiltIn(w) => w.label().to_string(),
            Self::Custom(c) => c.label.clone(),
        }
    }

    fn home_url(&self) -> String {
        match self {
            Self::BuiltIn(w) => w.home_url().to_string(),
            Self::Custom(c) => c.home_url.clone(),
        }
    }

    fn allows_url(&self, url: &url::Url) -> bool {
        match self {
            Self::BuiltIn(w) => w.allows_url(url),
            Self::Custom(c) => c.allows_url(url),
        }
    }

    fn state(&self) -> &AppState {
        match self {
            Self::BuiltIn(w) => w.state(),
            Self::Custom(c) => &c.state,
        }
    }
}

/// Syncs user-defined custom web apps from the frontend into the Rust host
/// registry so they can be hosted, navigated and opened in PiP safely.
#[tauri::command]
pub fn web_app_sync_custom(app: AppHandle, apps: Vec<CustomWebAppInput>) {
    let mut close_targets: Vec<(String, String)> = Vec::new();
    {
        let mut guard = CUSTOM_APPS.lock().unwrap_or_else(|e| e.into_inner());
        let old_map = guard.take().unwrap_or_default();
        let mut next_map: HashMap<String, CustomEntry> = HashMap::new();
        for item in apps.into_iter().take(MAX_CUSTOM_WEB_APPS) {
            if !is_custom_app_id(&item.id) {
                continue;
            }
            let Ok(parsed) = url::Url::parse(item.url.trim()) else {
                continue;
            };
            if parsed.scheme() != "https"
                || !parsed.username().is_empty()
                || parsed.password().is_some()
            {
                continue;
            }
            let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
                continue;
            };
            let root_host = host.strip_prefix("www.").unwrap_or(&host).to_string();
            if root_host.is_empty() || !root_host.contains('.') {
                continue;
            }
            let slug = item.id.strip_prefix("custom:").unwrap_or("app");
            let label = format!("webapp-custom-{slug}");
            let previous = old_map.get(&item.id);
            let state = previous
                .map(|old| Arc::clone(&old.state))
                .unwrap_or_else(|| Arc::new(AppState::new()));
            // An edited URL must not leave the old page on screen. Close it and
            // let the frontend rebuild the slot from the new registry entry.
            if previous.is_some_and(|old| old.home_url != parsed.as_str()) {
                close_targets.push((label.clone(), item.id.clone()));
            }
            next_map.insert(
                item.id.clone(),
                CustomEntry {
                    id: item.id,
                    label,
                    home_url: parsed.to_string(),
                    root_host,
                    state,
                },
            );
        }
        for (old_id, old_entry) in old_map {
            if !next_map.contains_key(&old_id) {
                close_targets.push((old_entry.label, old_id));
            }
        }
        *guard = Some(next_map);
    }
    if let Some(window) = app.get_window("main") {
        for (label, _) in &close_targets {
            if let Some(view) = window.webviews().into_iter().find(|v| v.label() == label) {
                let _ = view.close();
            }
        }
    }
    for (_, id) in close_targets {
        crate::youtube_pip::close_if_service(&app, &id);
        let _ = app.emit("webapp-destroyed", json!({ "service": id }));
    }
}

/// True when `url` matches any registered custom web app's allowed host.
pub(crate) fn allows_any_custom_url(url: &url::Url) -> bool {
    let Ok(guard) = CUSTOM_APPS.lock() else {
        return false;
    };
    guard
        .as_ref()
        .map(|map| map.values().any(|entry| entry.allows_url(url)))
        .unwrap_or(false)
}

/// Ids of the built-in web apps whose child webview is currently alive.
pub(crate) fn alive_builtin_ids(app: &AppHandle) -> Vec<&'static str> {
    let views = webview_index(app);
    WebApp::ALL
        .iter()
        .filter(|item| views.contains_key(item.label()))
        .map(|item| item.as_str())
        .collect()
}

/// Returns the ids of custom web apps whose child webview is currently alive.
pub(crate) fn alive_custom_ids(app: &AppHandle) -> Vec<String> {
    let Some(window) = app.get_window("main") else {
        return Vec::new();
    };
    let views = window.webviews();
    let Ok(guard) = CUSTOM_APPS.lock() else {
        return Vec::new();
    };
    let Some(map) = guard.as_ref() else {
        return Vec::new();
    };
    map.values()
        .filter(|entry| views.iter().any(|v| v.label() == entry.label))
        .map(|entry| entry.id.clone())
        .collect()
}

/// Returns alive built-in apps beyond the legacy three plus any alive custom web apps
/// (used by Task Manager so every open embedded app is inspectable and stoppable).
pub(crate) fn alive_extra_ids(app: &AppHandle) -> Vec<String> {
    let views = webview_index(app);
    let mut out = Vec::new();
    for item in WebApp::ALL {
        if matches!(item, WebApp::AppleMusic | WebApp::Twitch | WebApp::Kick) {
            continue;
        }
        if views.contains_key(item.label()) {
            out.push(item.as_str().to_string());
        }
    }
    out.extend(alive_custom_ids(app));
    out
}

/// OAuth and identity provider popups that require a real popup window so
/// `window.opener.postMessage` can complete sign-in back to the embedded app.
pub(crate) fn is_oauth_popup_url(url: &url::Url) -> bool {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    host == "accounts.google.com"
        || host.ends_with(".accounts.google.com")
        || host == "appleid.apple.com"
        || host == "idmsa.apple.com"
        || host == "authorize.music.apple.com"
        || host == "id.twitch.tv"
        || host == "passport.twitch.tv"
        || host == "auth.kick.com"
        || host == "login.nvidia.com"
        || host == "accounts.nvidia.com"
        || host == "registerdisney.go.com"
        || host == "www.facebook.com"
        || host == "m.facebook.com"
        || host == "login.live.com"
        || host == "login.microsoftonline.com"
        || host == "auth.hbomax.com"
        || host == "auth.max.com"
        || host == "sso.crunchyroll.com"
        || host == "login.tidal.com"
        || host == "auth.tidal.com"
        || host == "connect.deezer.com"
        || host == "steamcommunity.com"
        || host == "users.nexusmods.com"
        || host == "challenges.cloudflare.com"
        || host == "hcaptcha.com"
        || host.ends_with(".hcaptcha.com")
}

fn web_app_by_label(app: &AppHandle, label: &str) -> Option<Webview> {
    app.get_window("main")?
        .webviews()
        .into_iter()
        .find(|view| view.label() == label)
}

fn web_app_target(app: &AppHandle, target: &ServiceTarget) -> Option<Webview> {
    web_app_by_label(app, &target.label())
}

/// One label-indexed snapshot of the main window's children.
///
/// A media poll asks about every registered app; resolving each label by
/// walking `window.webviews()` would scan the same list once per app.
fn webview_index(app: &AppHandle) -> HashMap<String, Webview> {
    let mut map = HashMap::new();
    if let Some(window) = app.get_window("main") {
        for view in window.webviews() {
            map.insert(view.label().to_string(), view);
        }
    }
    map
}

/// Parses the unread count from `https://efxlve.local/webapp-unread?count=<n>`.
fn parse_unread_query(url: &url::Url) -> Option<u32> {
    url.query_pairs()
        .find(|(k, _)| k == "count")
        .and_then(|(_, v)| v.parse::<u32>().ok())
        .map(|n| n.min(9999))
}

/// Returns non-zero unread counts reported by alive messaging web apps
/// (WhatsApp Web, Telegram Web).
pub(crate) fn unread_counts(app: &AppHandle) -> HashMap<String, u32> {
    let views = webview_index(app);
    let mut out = HashMap::new();
    for web_app in [WebApp::WhatsApp, WebApp::Telegram] {
        if views.contains_key(web_app.label()) {
            let count = web_app.state().unread.load(Ordering::Relaxed);
            if count > 0 {
                out.insert(web_app.as_str().to_string(), count);
            }
        }
    }
    out
}

/// Validated Nexus Mods `nxm://` deep link (`nxm://<game>/mods/<modId>/files/<fileId>`).
#[derive(Debug, PartialEq, Eq)]
struct NxmLink {
    game: String,
    mod_id: u64,
    file_id: u64,
}

/// Validates a Nexus Mods `nxm://` URL so arbitrary protocol links or path
/// segments are never forwarded to the OS shell.
fn parse_nxm_url(url: &url::Url) -> Option<NxmLink> {
    if !url.scheme().eq_ignore_ascii_case("nxm") {
        return None;
    }
    let game = url.host_str()?.trim();
    if game.is_empty()
        || game.len() > 64
        || !game
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return None;
    }
    let segs: Vec<&str> = url
        .path_segments()?
        .filter(|s| !s.is_empty())
        .collect();
    if segs.len() < 4 || segs[0] != "mods" || segs[2] != "files" {
        return None;
    }
    let mod_id = segs[1].parse::<u64>().ok()?;
    let file_id = segs[3].parse::<u64>().ok()?;
    if mod_id == 0 || file_id == 0 {
        return None;
    }
    Some(NxmLink {
        game: game.to_ascii_lowercase(),
        mod_id,
        file_id,
    })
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
        .on_navigation(move |target| {
            if is_nexus && target.scheme().eq_ignore_ascii_case("nxm") {
                handle_nxm_link(&app_nav, &target);
                return false;
            }
            if target.host_str() != Some("efxlve.local") {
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
    .await?;
    if visible {
        crate::notif_overlay::raise_if_open_soon(&window);
    }
    Ok(())
}

fn hide_service(app: &AppHandle, service: &ServiceTarget) {
    let state = service.state();
    state.want_visible.store(false, Ordering::SeqCst);
    state.touch();
    let Some(view) = web_app_target(app, service) else {
        return;
    };
    state.parked.store(true, Ordering::SeqCst);
    if webview_power::is_playing_audio(&view) || fragment_playing(&view) {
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
) -> Result<(), String> {
    let service = ServiceTarget::resolve(&service)?;
    let start = url.and_then(|raw| raw.parse::<url::Url>().ok());
    let state = service.state();
    state.remember(x, y, width, height);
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
        return Ok(());
    }
    if state.creating.swap(true, Ordering::SeqCst) {
        for _ in 0..40 {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            if let Some(view) = web_app_target(&app, &service) {
                if state.want_visible.load(Ordering::SeqCst) {
                    let (rx, ry, rw, rh) = state.last();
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
    let result = create_app(&app, service.clone(), x, y, width, height, true, start).await;
    state.creating.store(false, Ordering::SeqCst);
    result?;
    evict_lru_silent(&app, Some(&service.id()), MAX_SILENT_BACKGROUND_WEBVIEWS);
    if !state.want_visible.load(Ordering::SeqCst) {
        hide_service(&app, &service);
    } else if let Some(view) = web_app_target(&app, &service) {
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
    if let Ok(service) = ServiceTarget::resolve(&service) {
        hide_service(&app, &service);
    }
}

/// Closes every web app at startup. A main-webview reload loses the frontend
/// state, so a parked page must not keep playing invisibly behind the shell.
#[tauri::command]
pub fn web_app_destroy_all(app: AppHandle) {
    for service in ServiceTarget::all_targets() {
        let state = service.state();
        state.suspended.store(false, Ordering::SeqCst);
        state.parked.store(false, Ordering::SeqCst);
        state.creating.store(false, Ordering::SeqCst);
        state.want_visible.store(false, Ordering::SeqCst);
        state.unread.store(0, Ordering::Relaxed);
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

/// The URL to hand to the system browser: the current page without the
/// launcher's state fragment, but with any fragment the site set itself.
fn browser_url(mut url: url::Url) -> Option<String> {
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    if url
        .fragment()
        .is_some_and(|fragment| fragment.starts_with("efxlve-webapp="))
    {
        url.set_fragment(None);
    }
    Some(url.to_string())
}

/// The page the child is actually showing, for the header's browser fallback.
#[tauri::command]
pub fn web_app_current_url(app: AppHandle, service: String) -> Option<String> {
    let service = ServiceTarget::resolve(&service).ok()?;
    let view = web_app_target(&app, &service)?;
    browser_url(view.url().ok()?)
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

fn media_state(view: &Webview) -> Option<Value> {
    let url = view.url().ok()?;
    let fragment = url.fragment()?;
    let value = url::form_urlencoded::parse(fragment.as_bytes())
        .find(|(key, _)| key == "efxlve-webapp")
        .map(|(_, value)| value)?;
    serde_json::from_str(value.as_ref()).ok()
}

fn fragment_playing(view: &Webview) -> bool {
    media_state(view)
        .map(|value| bool_field(&value, "playing"))
        .unwrap_or(false)
}

/// Validates that `url` belongs to one of the embedded web app origins.
pub(crate) fn allows_service_url(service: &str, url: &url::Url) -> bool {
    ServiceTarget::resolve(service)
        .map(|app| app.allows_url(url))
        .unwrap_or(false)
}

/// True when a Twitch or Kick URL points at a concrete channel, VOD or clip
/// rather than a browsing directory / home feed.
pub(crate) fn is_watch_web_app_url(service: &str, url: &url::Url) -> bool {
    let Ok(app) = WebApp::parse(service) else {
        return false;
    };
    if !app.allows_url(url) {
        return false;
    }
    match app {
        WebApp::AppleMusic | WebApp::SoundCloud | WebApp::Tidal | WebApp::Deezer => true,
        WebApp::Netflix => url.path().starts_with("/watch"),
        WebApp::PrimeVideo => {
            let p = url.path().to_ascii_lowercase();
            p.contains("/detail/") || p.contains("/watch") || p.contains("/gp/video/")
        }
        WebApp::DisneyPlus => {
            let p = url.path().to_ascii_lowercase();
            p.contains("/play/") || p.contains("/video/")
        }
        WebApp::HboMax => {
            let p = url.path().to_ascii_lowercase();
            p.contains("/video/watch") || p.contains("/player/") || p.contains("/watch")
        }
        WebApp::Crunchyroll => url.path().to_ascii_lowercase().contains("/watch/"),
        WebApp::AppleTv => {
            let p = url.path().to_ascii_lowercase();
            p.contains("/episode/")
                || p.contains("/movie/")
                || p.contains("/show/")
                || p.contains("/sporting-event/")
                || p.contains("/watch")
        }
        WebApp::Plex
        | WebApp::WhatsApp
        | WebApp::X
        | WebApp::Reddit
        | WebApp::GeForceNow
        | WebApp::XboxCloud
        | WebApp::Telegram
        | WebApp::SteamDb
        | WebApp::Hltb
        | WebApp::PcGamingWiki
        | WebApp::NexusMods => true,
        WebApp::Twitch | WebApp::Kick => {
            if url
                .host_str()
                .map(|h| h.eq_ignore_ascii_case("clips.twitch.tv"))
                .unwrap_or(false)
            {
                return url.path().trim_matches('/').len() > 1;
            }
            let first = url
                .path()
                .split('/')
                .find(|seg| !seg.is_empty())
                .unwrap_or("")
                .to_ascii_lowercase();
            if first.is_empty() {
                return false;
            }
            !matches!(
                first.as_str(),
                "directory"
                    | "search"
                    | "settings"
                    | "subscriptions"
                    | "inventory"
                    | "drops"
                    | "wallet"
                    | "downloads"
                    | "jobs"
                    | "turbo"
                    | "following"
                    | "browse"
                    | "categories"
                    | "transactions"
                    | "dashboard"
                    | "terms-of-service"
                    | "privacy-policy"
                    | "community-guidelines"
            )
        }
    }
}

/// Snapshot of a web app tab's current media URL, used by the PiP watcher to
/// follow newly opened streams/tracks across Twitch, Kick and Apple Music.
pub(crate) struct WebAppWatchSnapshot {
    pub key: String,
    pub url: String,
    pub position_ms: u64,
    pub playing: bool,
    pub on_watch_url: bool,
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
    let state = media_state(&view);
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

/// Lightweight snapshot of a web app tab for the PiP follower loop.
pub(crate) fn watch_snapshot(app: &AppHandle, service: &str) -> Option<WebAppWatchSnapshot> {
    let parsed = WebApp::parse(service).ok()?;
    let target = ServiceTarget::BuiltIn(parsed);
    if target.state().suspended.load(Ordering::SeqCst) {
        return None;
    }
    let view = web_app_target(app, &target)?;
    let raw_url = view.url().ok()?;
    let clean = browser_url(raw_url)?;
    let parsed_clean = url::Url::parse(&clean).ok()?;
    if !parsed.allows_url(&parsed_clean) {
        return None;
    }
    let state_val = media_state(&view);
    let playing = state_val
        .as_ref()
        .map(|v| bool_field(v, "playing"))
        .unwrap_or(false)
        || webview_power::is_playing_audio(&view);
    let position_ms = state_val
        .as_ref()
        .map(|v| number_field(v, "positionMs").max(0.0).round() as u64)
        .unwrap_or(0);
    let on_watch_url = is_watch_web_app_url(service, &parsed_clean);
    let key = match parsed {
        WebApp::AppleMusic | WebApp::SoundCloud => {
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
            if on_watch_url {
                clean.clone()
            } else {
                String::new()
            }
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
fn media_now(value: &Value, suspended: bool, audio: bool) -> Option<WebAppMediaNow> {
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
    let value = media_state(view)?;
    let suspended = service.state().suspended.load(Ordering::SeqCst);
    let audio = !suspended && webview_power::is_playing_audio(view);
    media_now(&value, suspended, audio)
}

/// Every web app's state in one round trip (built-in + custom web apps).
#[tauri::command]
pub fn web_app_media_snapshot(app: AppHandle) -> Vec<WebAppMediaState> {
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
#[tauri::command]
pub fn web_app_media_control(app: AppHandle, service: String, action: String, value: Option<f64>) {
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
#[tauri::command]
pub async fn web_app_browse_items(app: AppHandle, service: String) -> Result<Value, String> {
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
#[tauri::command]
pub fn web_app_open_in_launcher(app: AppHandle, service: String) -> Result<(), String> {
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
    let state = service.state();
    state.suspended.store(false, Ordering::SeqCst);
    state.parked.store(false, Ordering::SeqCst);
    state.creating.store(false, Ordering::SeqCst);
    state.want_visible.store(false, Ordering::SeqCst);
    state.unread.store(0, Ordering::Relaxed);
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
        if webview_power::is_playing_audio(view) || fragment_playing(view) {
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

/// Selects the oldest hidden, silent web apps to unload when more than
/// `max_keep` background renderers are alive at once.
fn select_lru_evictions(candidates: &[(String, u64)], max_keep: usize) -> Vec<String> {
    if candidates.len() <= max_keep {
        return Vec::new();
    }
    let mut sorted = candidates.to_vec();
    sorted.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
    sorted
        .into_iter()
        .take(candidates.len() - max_keep)
        .map(|(id, _)| id)
        .collect()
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
        if webview_power::is_playing_audio(view) || fragment_playing(view) {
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
            if webview_power::is_playing_audio(view) || fragment_playing(view) {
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
    use super::{
        browser_url, is_custom_app_id, is_watch_web_app_url, media_now, parse_nxm_url,
        parse_unread_query, select_lru_evictions, AppState, CustomEntry, NxmLink, WebApp,
        PARK_RECT,
    };
    use std::sync::Arc;
    use serde_json::json;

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
