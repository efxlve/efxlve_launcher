//! URL validation, fragment parsing and corner placement math for media PiP.

pub(crate) const OPACITY_STEPS: [u8; 3] = [100, 80, 55];

pub(crate) fn is_youtube_service(service: &str) -> bool {
    matches!(service, "youtube" | "ytmusic")
}

pub(crate) fn is_web_app_service(service: &str) -> bool {
    crate::web_apps::is_builtin_web_app(service) || crate::web_apps::is_custom_app_id(service)
}

pub(crate) fn is_supported_service(service: &str) -> bool {
    is_youtube_service(service) || is_web_app_service(service)
}

pub(crate) fn next_opacity_percent(current: u8) -> u8 {
    let idx = OPACITY_STEPS
        .iter()
        .position(|step| *step == current)
        .unwrap_or(0);
    OPACITY_STEPS[(idx + 1) % OPACITY_STEPS.len()]
}

/// Drops the launcher's own state fragment while preserving a site's hash
/// route (Plex, custom SPAs) that the page needs to restore the same view.
pub(crate) fn clean_url_without_fragment(url: &url::Url) -> String {
    let mut copy = url.clone();
    if copy
        .fragment()
        .is_some_and(|fragment| {
            fragment.starts_with("efxlve=") || fragment.starts_with("efxlve-webapp=")
        })
    {
        copy.set_fragment(None);
    }
    copy.to_string()
}

pub(crate) fn infer_service_from_url(url: &url::Url) -> Option<&'static str> {
    let host = url.host_str()?.to_ascii_lowercase();
    if host == "music.youtube.com" {
        Some("ytmusic")
    } else if host == "youtube.com" || host.ends_with(".youtube.com") {
        Some("youtube")
    } else if host == "twitch.tv" || host.ends_with(".twitch.tv") {
        Some("twitch")
    } else if host == "kick.com" || host.ends_with(".kick.com") {
        Some("kick")
    } else if host == "music.apple.com" || host == "beta.music.apple.com" {
        Some("applemusic")
    } else if host == "netflix.com" || host.ends_with(".netflix.com") {
        Some("netflix")
    } else if host == "primevideo.com" || host.ends_with(".primevideo.com") {
        Some("primevideo")
    } else if host == "disneyplus.com" || host.ends_with(".disneyplus.com") {
        Some("disneyplus")
    } else if host == "hbomax.com"
        || host.ends_with(".hbomax.com")
        || host == "max.com"
        || host.ends_with(".max.com")
    {
        Some("hbomax")
    } else if host == "crunchyroll.com" || host.ends_with(".crunchyroll.com") {
        Some("crunchyroll")
    } else if host == "tv.apple.com" || host.ends_with(".tv.apple.com") {
        Some("appletv")
    } else if host == "plex.tv"
        || host.ends_with(".plex.tv")
        || host == "plex.direct"
        || host.ends_with(".plex.direct")
    {
        Some("plex")
    } else if host == "soundcloud.com" || host.ends_with(".soundcloud.com") {
        Some("soundcloud")
    } else if host == "tidal.com" || host.ends_with(".tidal.com") {
        Some("tidal")
    } else if host == "deezer.com" || host.ends_with(".deezer.com") {
        Some("deezer")
    } else if host == "whatsapp.com" || host.ends_with(".whatsapp.com") {
        Some("whatsapp")
    } else if host == "telegram.org" || host.ends_with(".telegram.org") || host == "t.me" {
        Some("telegram")
    } else if host == "x.com" || host.ends_with(".x.com") || host == "twitter.com" || host.ends_with(".twitter.com") {
        Some("x")
    } else if host == "reddit.com" || host.ends_with(".reddit.com") {
        Some("reddit")
    } else if host == "geforcenow.com" || host.ends_with(".geforcenow.com") {
        Some("geforcenow")
    } else if host == "xbox.com"
        || host.ends_with(".xbox.com")
        || host == "xboxlive.com"
        || host.ends_with(".xboxlive.com")
    {
        Some("xboxcloud")
    } else if host == "steamdb.info" || host.ends_with(".steamdb.info") {
        Some("steamdb")
    } else if host == "howlongtobeat.com" || host.ends_with(".howlongtobeat.com") {
        Some("hltb")
    } else if host == "pcgamingwiki.com" || host.ends_with(".pcgamingwiki.com") {
        Some("pcgamingwiki")
    } else if host == "nexusmods.com" || host.ends_with(".nexusmods.com") {
        Some("nexusmods")
    } else {
        None
    }
}

/// Hosts allowed to navigate inside the PiP window (all supported services plus
/// their sign-in/consent/player domains). Clicking any unrelated third-party
/// link opens in the default browser instead of stranding PiP.
pub(crate) fn is_allowed_pip_navigation(url: &url::Url) -> bool {
    if matches!(url.scheme(), "about" | "blob") {
        return true;
    }
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    if infer_service_from_url(url).is_some()
        || crate::web_apps::allows_any_builtin_url(url)
        || crate::web_apps::allows_any_custom_url(url)
    {
        return true;
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    host == "youtu.be"
        || host == "accounts.google.com"
        || host.ends_with(".accounts.google.com")
        || host == "consent.youtube.com"
        || host == "consent.google.com"
        || host == "appleid.apple.com"
        || host == "idmsa.apple.com"
        || host == "authorize.music.apple.com"
        || host == "challenges.cloudflare.com"
}

pub(crate) fn build_pip_url(
    service: &str,
    video_id: &str,
    playlist_id: Option<&str>,
    position_ms: Option<u64>,
) -> Result<url::Url, String> {
    let music = service == "ytmusic";
    if !music && service != "youtube" {
        return Err("bad_service".to_string());
    }
    let video_id = video_id.trim();
    if video_id.is_empty() {
        return Err("bad_video".to_string());
    }
    let base = if music {
        "https://music.youtube.com/watch"
    } else {
        "https://www.youtube.com/watch"
    };
    let mut url = url::Url::parse(base).map_err(|_| "bad_url".to_string())?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("v", video_id);
        if let Some(list) = playlist_id.map(str::trim).filter(|list| !list.is_empty()) {
            query.append_pair("list", list);
        }
        // A fresh page has no user activation of its own; the hint lets
        // YouTube start instead of opening on a black frame.
        query.append_pair("autoplay", "1");
        if let Some(seconds) = position_ms.map(|value| value / 1000).filter(|value| *value > 0) {
            query.append_pair("t", &format!("{seconds}s"));
        }
    }
    Ok(url)
}

pub(crate) fn build_service_pip_url(
    service: &str,
    raw_url: &str,
    position_ms: Option<u64>,
) -> Result<(url::Url, String), String> {
    if !is_supported_service(service) {
        return Err("bad_service".to_string());
    }
    let mut parsed = url::Url::parse(raw_url.trim()).map_err(|_| "bad_url".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("bad_url".to_string());
    }
    if parsed
        .fragment()
        .is_some_and(|fragment| fragment.starts_with("efxlve-webapp="))
    {
        parsed.set_fragment(None);
    }

    if is_youtube_service(service) {
        let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
        if host != "youtube.com" && !host.ends_with(".youtube.com") {
            return Err("bad_url".to_string());
        }
        let video_id = parsed
            .query_pairs()
            .find(|(k, _)| k == "v")
            .map(|(_, v)| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .or_else(|| {
                let p = parsed.path();
                ["/shorts/", "/live/"].into_iter().find_map(|prefix| {
                    p.strip_prefix(prefix)
                        .and_then(|rest| rest.split('/').next())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                })
            })
            .ok_or_else(|| "bad_video".to_string())?;
        let list = parsed
            .query_pairs()
            .find(|(k, _)| k == "list")
            .map(|(_, v)| v.trim().to_string())
            .filter(|v| !v.is_empty());
        let url = build_pip_url(service, &video_id, list.as_deref(), position_ms)?;
        return Ok((url, video_id));
    }

    if !crate::web_apps::allows_service_url(service, &parsed) {
        return Err("bad_url".to_string());
    }
    Ok((parsed, String::new()))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PipFragment {
    #[serde(default)]
    pub service: String,
    #[serde(default)]
    pub video_id: String,
    #[serde(default)]
    pub position_ms: u64,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub art: String,
    #[serde(default)]
    pub playing: bool,
    #[serde(default = "default_vol")]
    pub volume_percent: u8,
    #[serde(default)]
    pub muted: bool,
    #[serde(default = "default_rate")]
    pub rate: f64,
    #[serde(default)]
    pub is_live: bool,
    #[serde(default)]
    pub is_ad: bool,
    #[serde(default)]
    pub can_skip_ad: bool,
    #[serde(default)]
    pub url: String,
}

fn default_vol() -> u8 {
    100
}

fn default_rate() -> f64 {
    1.0
}

pub(crate) fn parse_pip_fragment_json(raw: &str) -> Option<PipFragment> {
    serde_json::from_str::<PipFragment>(raw).ok()
}

pub(crate) fn parse_pip_fragment(url: &url::Url) -> Option<PipFragment> {
    let frag = url.fragment()?;
    url::form_urlencoded::parse(frag.as_bytes())
        .find(|(key, _)| key == "efxlve")
        .and_then(|(_, value)| parse_pip_fragment_json(&value))
}

pub(crate) struct ReturnHint {
    pub service: Option<String>,
    pub video_id: Option<String>,
    pub url: Option<String>,
    pub position_ms: Option<u64>,
}

pub(crate) fn parse_pip_return_query(target: &url::Url) -> ReturnHint {
    let mut hint = ReturnHint {
        service: None,
        video_id: None,
        url: None,
        position_ms: None,
    };
    for (key, value) in target.query_pairs() {
        match key.as_ref() {
            "service" if is_supported_service(value.as_ref()) => {
                hint.service = Some(value.into_owned());
            }
            "videoId" if !value.trim().is_empty() => {
                hint.video_id = Some(value.trim().to_string());
            }
            "url" if !value.trim().is_empty() => {
                hint.url = Some(value.trim().to_string());
            }
            "positionMs" => {
                if let Ok(ms) = value.parse::<u64>() {
                    hint.position_ms = Some(ms);
                }
            }
            _ => {}
        }
    }
    hint
}

pub(crate) fn parse_pip_return(
    url: &url::Url,
    fallback_service: &str,
    fallback_video: &str,
) -> (String, String, u64) {
    let fragment = parse_pip_fragment(url);

    let query_video = url
        .query_pairs()
        .find(|(key, _)| key == "v")
        .map(|(_, value)| value.into_owned())
        .filter(|value| !value.is_empty());

    let host_service = infer_service_from_url(url).unwrap_or_else(|| {
        if is_supported_service(fallback_service) {
            fallback_service
        } else {
            "youtube"
        }
    });

    let service = fragment
        .as_ref()
        .map(|f| f.service.as_str())
        .filter(|s| is_supported_service(s))
        .unwrap_or(host_service)
        .to_string();

    let video_id = fragment
        .as_ref()
        .map(|f| f.video_id.clone())
        .filter(|v| !v.is_empty())
        .or(query_video)
        .unwrap_or_else(|| fallback_video.to_string());

    let seconds = fragment.map(|f| f.position_ms / 1000).unwrap_or(0);
    (service, video_id, seconds)
}

/// Maps a corner index (0 top-right, then clockwise) to a logical position.
pub(crate) fn corner_position(
    corner: usize,
    left: f64,
    top: f64,
    monitor_w: f64,
    monitor_h: f64,
    width: f64,
    height: f64,
    margin: f64,
) -> (f64, f64) {
    let x = if corner == 2 || corner == 3 {
        left + margin
    } else {
        left + monitor_w - width - margin
    };
    let y = if corner == 1 || corner == 2 {
        top + monitor_h - height - margin
    } else {
        top + margin
    };
    (x, y)
}
