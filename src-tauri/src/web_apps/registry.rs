//! Registry, URL validation, state storage and lookup helpers for embedded web apps.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, Webview};

pub(super) const MAX_CUSTOM_WEB_APPS: usize = 16;

/// Maximum number of hidden, silent web app renderers kept warm in memory at
/// once. Opening another tab evicts the oldest silent parked renderer (saving
/// its URL first) so browsing across 20+ built-in apps cannot exhaust RAM.
pub(super) const MAX_SILENT_BACKGROUND_WEBVIEWS: usize = 4;

/// Off-screen sliver while the page is suspended.
pub(super) const PARK_RECT: (f64, f64, f64, f64) = (-400.0, -400.0, 100.0, 100.0);

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(usize)]
pub(super) enum WebApp {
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
    pub(super) const ALL: [Self; 23] = [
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

    pub(super) fn parse(raw: &str) -> Result<Self, String> {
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

    pub(super) fn as_str(self) -> &'static str {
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

    pub(super) fn label(self) -> &'static str {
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

    pub(super) fn home_url(self) -> &'static str {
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
    pub(super) fn allows_url(self, url: &url::Url) -> bool {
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

    pub(super) fn state(self) -> &'static AppState {
        &BUILTIN_STATES[self as usize]
    }
}

/// Per-service rectangle and suspension flags; each page is independent.
pub(super) struct AppState {
    pub(super) suspended: AtomicBool,
    pub(super) parked: AtomicBool,
    pub(super) creating: AtomicBool,
    pub(super) want_visible: AtomicBool,
    pub(super) last_active: AtomicU64,
    pub(super) unread: AtomicU32,
    pub(super) last_rect: Mutex<Option<(f64, f64, f64, f64)>>,
    /// Last media snapshot sent through the `efxlve.local/webapp-media` bridge.
    /// Used when a site owns the URL fragment (SPA hash routes, anchors) and
    /// the page cannot carry `#efxlve-webapp=` without breaking its route.
    pub(super) media: Mutex<Option<String>>,
}

impl AppState {
    pub(super) const fn new() -> Self {
        Self {
            suspended: AtomicBool::new(false),
            parked: AtomicBool::new(false),
            creating: AtomicBool::new(false),
            want_visible: AtomicBool::new(false),
            last_active: AtomicU64::new(0),
            unread: AtomicU32::new(0),
            last_rect: Mutex::new(None),
            media: Mutex::new(None),
        }
    }

    pub(super) fn clear_media(&self) {
        if let Ok(mut slot) = self.media.lock() {
            *slot = None;
        }
    }

    pub(super) fn set_media(&self, raw: String) {
        if let Ok(mut slot) = self.media.lock() {
            *slot = Some(raw);
        }
    }

    pub(super) fn media_json(&self) -> Option<String> {
        self.media.lock().ok().and_then(|slot| slot.clone())
    }

    pub(super) fn touch(&self) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        self.last_active.store(now, Ordering::Relaxed);
    }

    pub(super) fn remember(&self, x: f64, y: f64, width: f64, height: f64) {
        if let Ok(mut slot) = self.last_rect.lock() {
            *slot = Some((x, y, width, height));
        }
    }

    pub(super) fn last(&self) -> (f64, f64, f64, f64) {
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
pub(super) struct CustomEntry {
    pub(super) id: String,
    pub(super) label: String,
    pub(super) home_url: String,
    pub(super) root_host: String,
    pub(super) state: Arc<AppState>,
}

impl CustomEntry {
    pub(super) fn allows_url(&self, url: &url::Url) -> bool {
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

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomWebAppInput {
    pub id: String,
    pub url: String,
}

#[derive(Clone)]
pub(super) enum ServiceTarget {
    BuiltIn(WebApp),
    Custom(CustomEntry),
}

impl ServiceTarget {
    pub(super) fn resolve(raw: &str) -> Result<Self, String> {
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

    pub(super) fn all_targets() -> Vec<Self> {
        let mut out: Vec<Self> = WebApp::ALL.into_iter().map(Self::BuiltIn).collect();
        if let Ok(guard) = CUSTOM_APPS.lock() {
            if let Some(map) = guard.as_ref() {
                out.extend(map.values().cloned().map(Self::Custom));
            }
        }
        out
    }

    pub(super) fn id(&self) -> String {
        match self {
            Self::BuiltIn(w) => w.as_str().to_string(),
            Self::Custom(c) => c.id.clone(),
        }
    }

    pub(super) fn label(&self) -> String {
        match self {
            Self::BuiltIn(w) => w.label().to_string(),
            Self::Custom(c) => c.label.clone(),
        }
    }

    pub(super) fn home_url(&self) -> String {
        match self {
            Self::BuiltIn(w) => w.home_url().to_string(),
            Self::Custom(c) => c.home_url.clone(),
        }
    }

    pub(super) fn allows_url(&self, url: &url::Url) -> bool {
        match self {
            Self::BuiltIn(w) => w.allows_url(url),
            Self::Custom(c) => c.allows_url(url),
        }
    }

    pub(super) fn state(&self) -> &AppState {
        match self {
            Self::BuiltIn(w) => w.state(),
            Self::Custom(c) => &c.state,
        }
    }
}

/// Syncs user-defined custom web apps from the frontend into the Rust host
/// registry so they can be hosted, navigated and opened in PiP safely.
pub(super) fn sync_custom(app: AppHandle, apps: Vec<CustomWebAppInput>) {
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
            // An edited URL must not leave the old page or its suspended/parked
            // state on screen. Close the old view and give the new address a
            // fresh state so the first show does not start suspended.
            let url_changed = previous.is_some_and(|old| old.home_url != parsed.as_str());
            let state = previous
                .filter(|_| !url_changed)
                .map(|old| Arc::clone(&old.state))
                .unwrap_or_else(|| Arc::new(AppState::new()));
            if url_changed {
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

pub(super) fn web_app_by_label(app: &AppHandle, label: &str) -> Option<Webview> {
    app.get_window("main")?
        .webviews()
        .into_iter()
        .find(|view| view.label() == label)
}

pub(super) fn web_app_target(app: &AppHandle, target: &ServiceTarget) -> Option<Webview> {
    web_app_by_label(app, &target.label())
}

/// One label-indexed snapshot of the main window's children.
///
/// A media poll asks about every registered app; resolving each label by
/// walking `window.webviews()` would scan the same list once per app.
pub(super) fn webview_index(app: &AppHandle) -> HashMap<String, Webview> {
    let mut map = HashMap::new();
    if let Some(window) = app.get_window("main") {
        for view in window.webviews() {
            map.insert(view.label().to_string(), view);
        }
    }
    map
}

/// Parses the unread count from `https://efxlve.local/webapp-unread?count=<n>`.
pub(super) fn parse_unread_query(url: &url::Url) -> Option<u32> {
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
pub(super) struct NxmLink {
    pub(super) game: String,
    pub(super) mod_id: u64,
    pub(super) file_id: u64,
}

/// Validates a Nexus Mods `nxm://` URL so arbitrary protocol links or path
/// segments are never forwarded to the OS shell.
pub(super) fn parse_nxm_url(url: &url::Url) -> Option<NxmLink> {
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

/// The URL to hand to the system browser: the current page without the
/// launcher's state fragment, but with any fragment the site set itself.
pub(super) fn browser_url(mut url: url::Url) -> Option<String> {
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

/// Validates that `url` belongs to one of the embedded web app origins.
pub(crate) fn allows_service_url(service: &str, url: &url::Url) -> bool {
    ServiceTarget::resolve(service)
        .map(|app| app.allows_url(url))
        .unwrap_or(false)
}

/// True when a Twitch, Kick or SVOD URL points at a concrete channel, VOD or
/// watch page rather than a browsing directory / home feed.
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

/// Selects the oldest hidden, silent web apps to unload when more than
/// `max_keep` background renderers are alive at once.
pub(super) fn select_lru_evictions(candidates: &[(String, u64)], max_keep: usize) -> Vec<String> {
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
