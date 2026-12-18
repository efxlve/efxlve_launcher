//! Rockstar Games Launcher: local install detection, the owned-title catalogue
//! and hand-off helpers.
//!
//! Rockstar has no documented public API. The launcher's own ROS endpoints and
//! the installed-folder metadata (`title.rgl`, registry, `launcher.log`) are
//! read the same way community integrations read them. Nothing here bypasses
//! ownership, DRM or anti-cheat: games start through Rockstar's own redirector
//! or `Launcher.exe`, and an install is only reported as owned when the
//! account's package list or a local install proves it.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use serde::{Deserialize, Serialize};

use super::scan::slug;
use super::FoundGame;

type Aes256CbcDec = cbc::Decryptor<aes::Aes256>;

pub(crate) const USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

#[derive(Debug, Clone, Copy)]
pub(crate) struct TitleDef {
    pub id: &'static str,
    pub ros_title_id: u32,
    pub name: &'static str,
    pub exe: &'static str,
    pub registry_key: &'static str,
    pub steam_app_id: u32,
    pub achievement_id: Option<&'static str>,
    pub description: &'static str,
}

/// PC titles Rockstar delivers through the Rockstar Games Launcher. The list
/// mirrors the launcher's supported-titles page plus the Enhanced edition;
/// unknown future packages still get a library row through the dynamic
/// fallback in `owned_from_account` and `scan_installed`.
pub(crate) const TITLES: &[TitleDef] = &[
    TitleDef {
        id: "gta5_gen9",
        ros_title_id: 11,
        name: "Grand Theft Auto V Enhanced",
        exe: "GTA5_Enhanced.exe",
        registry_key: "GTAV Enhanced",
        steam_app_id: 3240220,
        achievement_id: Some("gtav"),
        description: "Story mode and GTA Online with ray-traced visuals, faster loading and DualSense support.",
    },
    TitleDef {
        id: "gta5",
        ros_title_id: 11,
        name: "Grand Theft Auto V Legacy",
        exe: "GTA5.exe",
        registry_key: "Grand Theft Auto V",
        steam_app_id: 271590,
        achievement_id: Some("gtav"),
        description: "Three criminals, one city: the original PC release of Grand Theft Auto V.",
    },
    TitleDef {
        id: "rdr2",
        ros_title_id: 13,
        name: "Red Dead Redemption 2",
        exe: "RDR2.exe",
        registry_key: "Red Dead Redemption 2",
        steam_app_id: 1174180,
        achievement_id: Some("rdr2"),
        description: "Arthur Morgan and the Van der Linde gang on the run at the end of the outlaw era.",
    },
    TitleDef {
        id: "rdr",
        ros_title_id: 8,
        name: "Red Dead Redemption",
        exe: "RDR.exe",
        registry_key: "Red Dead Redemption",
        steam_app_id: 2668510,
        achievement_id: None,
        description: "John Marston's story, with the Undead Nightmare expansion.",
    },
    TitleDef {
        id: "gta4",
        ros_title_id: 1,
        name: "Grand Theft Auto IV: The Complete Edition",
        exe: "GTAIV.exe",
        registry_key: "Grand Theft Auto IV",
        steam_app_id: 12210,
        achievement_id: Some("gtaiv"),
        description: "Niko Bellic's Liberty City, with The Lost and Damned and The Ballad of Gay Tony.",
    },
    TitleDef {
        id: "lanoire",
        ros_title_id: 9,
        name: "L.A. Noire",
        exe: "LANoire.exe",
        registry_key: "LANoireMTL",
        steam_app_id: 110800,
        achievement_id: Some("lan"),
        description: "A detective story in 1947 Los Angeles.",
    },
    TitleDef {
        id: "lanoirevr",
        ros_title_id: 24,
        name: "L.A. Noire: The VR Case Files",
        exe: "LANoireVR.exe",
        registry_key: "LANoireVR",
        steam_app_id: 722230,
        achievement_id: Some("lanvr"),
        description: "Seven cases from L.A. Noire rebuilt for virtual reality.",
    },
    TitleDef {
        id: "mp3",
        ros_title_id: 10,
        name: "Max Payne 3",
        exe: "MaxPayne3.exe",
        registry_key: "MP3MTL",
        steam_app_id: 204100,
        achievement_id: Some("mp3"),
        description: "Max Payne, years after New York, working private security in Sao Paulo.",
    },
    TitleDef {
        id: "bully",
        ros_title_id: 23,
        name: "Bully: Scholarship Edition",
        exe: "Bully.exe",
        registry_key: "Bully",
        steam_app_id: 12200,
        achievement_id: None,
        description: "Jimmy Hopkins against the bullies, teachers and cliques of Bullworth Academy.",
    },
    TitleDef {
        id: "gta3unreal",
        ros_title_id: 28,
        name: "Grand Theft Auto III - The Definitive Edition",
        exe: "Gameface\\Binaries\\Win64\\LibertyCity.exe",
        registry_key: "GTA III - DE",
        steam_app_id: 1546970,
        achievement_id: Some("gta3unreal"),
        description: "Liberty City, remastered with new lighting, controls and visual detail.",
    },
    TitleDef {
        id: "gtavcunreal",
        ros_title_id: 29,
        name: "Grand Theft Auto: Vice City - The Definitive Edition",
        exe: "Gameface\\Binaries\\Win64\\ViceCity.exe",
        registry_key: "GTA Vice City - DE",
        steam_app_id: 1546990,
        achievement_id: Some("gtavcunreal"),
        description: "Tommy Vercetti's 1980s Vice City, remastered.",
    },
    TitleDef {
        id: "gtasaunreal",
        ros_title_id: 30,
        name: "Grand Theft Auto: San Andreas - The Definitive Edition",
        exe: "Gameface\\Binaries\\Win64\\SanAndreas.exe",
        registry_key: "GTA San Andreas - DE",
        steam_app_id: 1547000,
        achievement_id: Some("gtasaunreal"),
        description: "CJ's return to San Andreas, remastered.",
    },
    TitleDef {
        id: "gtasa",
        ros_title_id: 18,
        name: "Grand Theft Auto: San Andreas",
        exe: "gta_sa.exe",
        registry_key: "GTA: San Andreas",
        steam_app_id: 12120,
        achievement_id: None,
        description: "Carl Johnson's return to Los Santos and the state of San Andreas.",
    },
    TitleDef {
        id: "gtavc",
        ros_title_id: 27,
        name: "Grand Theft Auto: Vice City",
        exe: "gta-vc.exe",
        registry_key: "Grand Theft Auto: Vice City",
        steam_app_id: 12110,
        achievement_id: None,
        description: "Tommy Vercetti's rise through 1980s Vice City.",
    },
    TitleDef {
        id: "gta3",
        ros_title_id: 26,
        name: "Grand Theft Auto III",
        exe: "gta3.exe",
        registry_key: "Grand Theft Auto III",
        steam_app_id: 12100,
        achievement_id: None,
        description: "Claude's revenge in Liberty City, the game that took the series into 3D.",
    },
];

fn parent_title(raw: &str) -> Option<&'static str> {
    match raw.to_ascii_lowercase().as_str() {
        "rdr2_sp" | "rdr2_rdo" | "rdr2_sp_rgl" | "rdr2_sp_steam" | "rdr2_sp_epic" => Some("rdr2"),
        "gtatrilogy" => Some("gtatrilogy"),
        _ => None,
    }
}

/// Titles a package name unlocks. The Definitive trilogy bundle expands to its
/// three games, while sub-apps such as `rdr2_sp_rgl` collapse to the base game.
pub(crate) fn titles_for_name(name: &str) -> Vec<&'static TitleDef> {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return Vec::new();
    }
    if lower == "gtatrilogy" || lower == "grand theft auto: the trilogy - the definitive edition" {
        return ["gta3unreal", "gtavcunreal", "gtasaunreal"]
            .iter()
            .filter_map(|id| title_by_id(id))
            .collect();
    }
    let key = parent_title(&lower).unwrap_or(lower.as_str());
    if key == "gtatrilogy" {
        return titles_for_name("gtatrilogy");
    }
    title_by_id(key).into_iter().collect()
}

pub(crate) fn title_by_id(id: &str) -> Option<&'static TitleDef> {
    let lower = id.trim().to_ascii_lowercase();
    TITLES.iter().find(|title| title.id.eq_ignore_ascii_case(&lower))
}

pub(crate) fn title_by_ros_id(ros_title_id: u32) -> Option<&'static TitleDef> {
    // GTA V Enhanced and Legacy share the same ROS id; the registry key and
    // `title.rgl` distinguish them, so callers prefer id matching first.
    TITLES.iter().find(|title| title.ros_title_id == ros_title_id)
}

pub(crate) fn normalize_name(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn slug_id(raw: &str) -> String {
    let id = slug(raw);
    if id.is_empty() {
        format!("title-{}", raw.chars().filter(|c| c.is_ascii_alphanumeric()).take(12).collect::<String>())
    } else {
        id
    }
}

/* ---------- Owned catalogue cache ---------- */

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct RockstarOwned {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub ros_title_id: u32,
    #[serde(default)]
    pub app_name: String,
    #[serde(default)]
    pub exe: String,
    #[serde(default)]
    pub cover_url: String,
    #[serde(default)]
    pub hero_url: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub developer: String,
}

fn owned_cache_path() -> PathBuf {
    super::accounts::data_dir().join("companion_rockstar_owned.json")
}

pub(crate) fn cached_owned() -> Vec<RockstarOwned> {
    let Ok(text) = std::fs::read_to_string(owned_cache_path()) else {
        return Vec::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

pub(crate) fn save_owned(games: &[RockstarOwned]) {
    let path = owned_cache_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(games) {
        let _ = std::fs::write(path, text);
    }
}

pub(crate) fn clear_owned() {
    let _ = std::fs::remove_file(owned_cache_path());
}

fn art_urls(steam_app_id: u32) -> (String, String) {
    if steam_app_id == 0 {
        return (String::new(), String::new());
    }
    (
        format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{steam_app_id}/library_600x900.jpg"),
        format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{steam_app_id}/library_hero.jpg"),
    )
}

/* ---------- Minimal XML reader for the ROS asmx replies ---------- */

fn xml_unescape(text: &str) -> String {
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn is_name_boundary(byte: Option<u8>) -> bool {
    matches!(byte, Some(b' ' | b'\t' | b'\r' | b'\n' | b'>' | b'/'))
}

/// Slices every `<tag ...>...</tag>` (or self-closing `<tag .../>`) element.
/// The ROS XML is flat for the elements we read; nested same-name tags are not
/// used by the app/package, branch, file or chunk lists.
pub(crate) fn xml_elements<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}>");
    let mut out = Vec::new();
    let mut pos = 0usize;
    while let Some(rel) = xml[pos..].find(&open_pat) {
        let start = pos + rel;
        let after = start + open_pat.len();
        if !is_name_boundary(xml.as_bytes().get(after).copied()) {
            pos = after;
            continue;
        }
        let Some(open_rel) = xml[start..].find('>') else {
            break;
        };
        let open_end = start + open_rel + 1;
        if xml[start..open_end].ends_with("/>") {
            out.push(&xml[start..open_end]);
            pos = open_end;
            continue;
        }
        let Some(close_rel) = xml[open_end..].find(&close_pat) else {
            break;
        };
        let end = open_end + close_rel + close_pat.len();
        out.push(&xml[start..end]);
        pos = end;
    }
    out
}

fn xml_attrs(element: &str) -> Vec<(String, String)> {
    let head = match element.find('>') {
        Some(pos) => &element[..pos],
        None => element,
    };
    // Work on bytes so a non-ASCII byte inside an attribute name or value can
    // never slice the string off a UTF-8 boundary.
    let bytes = head.as_bytes();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] != b'=' {
            i += 1;
            continue;
        }
        let mut name_start = i;
        while name_start > 0 {
            let prev = bytes[name_start - 1];
            if prev.is_ascii_whitespace() || prev == b'<' {
                break;
            }
            name_start -= 1;
        }
        let mut j = i + 1;
        while j < bytes.len() && bytes[j].is_ascii_whitespace() {
            j += 1;
        }
        let Some(quote) = bytes.get(j).copied().filter(|b| *b == b'"' || *b == b'\'') else {
            i += 1;
            continue;
        };
        j += 1;
        let value_start = j;
        while j < bytes.len() && bytes[j] != quote {
            j += 1;
        }
        if j >= bytes.len() {
            break;
        }
        let name = String::from_utf8_lossy(&bytes[name_start..i]);
        let name = name.trim();
        if !name.is_empty() {
            let value = String::from_utf8_lossy(&bytes[value_start..j]);
            out.push((name.to_string(), xml_unescape(&value)));
        }
        i = j + 1;
    }
    out
}

pub(crate) fn xml_attr(element: &str, name: &str) -> Option<String> {
    xml_attrs(element)
        .into_iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value)
        .filter(|value| !value.trim().is_empty())
}

pub(crate) fn xml_text_of(element: &str, tag: &str) -> Option<String> {
    let first = *xml_elements(element, tag).first()?;
    let open_end = first.find('>')? + 1;
    let close = format!("</{tag}>");
    let end = first.rfind(&close)?;
    if open_end > end {
        return None;
    }
    let text = xml_unescape(first[open_end..end].trim());
    (!text.is_empty()).then_some(text)
}

fn xml_inner(element: &str, tag: &str) -> Option<String> {
    let first = *xml_elements(element, tag).first()?;
    let open_end = first.find('>')? + 1;
    let close = format!("</{tag}>");
    let end = first.rfind(&close)?;
    (open_end <= end).then(|| first[open_end..end].trim().to_string())
}

/* ---------- GetAppsAndPackages ---------- */

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct RockstarBranch {
    pub id: String,
    pub name: String,
    pub build_id: String,
    pub is_default: bool,
    pub access_token: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct RockstarApp {
    pub id: String,
    pub name: String,
    pub title_id: String,
    pub branches: Vec<RockstarBranch>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct RockstarPackage {
    pub title: String,
    pub featured: bool,
    pub package_type: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct AccountApps {
    pub apps: Vec<RockstarApp>,
    pub packages: Vec<RockstarPackage>,
}

fn next_app_start(xml: &str, from: usize) -> Option<usize> {
    let mut pos = from;
    while let Some(rel) = xml[pos..].find("<App") {
        let start = pos + rel;
        let after = start + 4;
        if is_name_boundary(xml.as_bytes().get(after).copied()) {
            return Some(start);
        }
        pos = after;
    }
    None
}

pub(crate) fn parse_apps(xml: &str) -> Vec<RockstarApp> {
    let mut apps = Vec::new();
    let mut pos = 0usize;
    while let Some(start) = next_app_start(xml, pos) {
        let Some(open_rel) = xml[start..].find('>') else {
            break;
        };
        let open_end = start + open_rel + 1;
        let open_tag = &xml[start..open_end];
        // Sub-apps can be nested inside a parent `<App>`. Read this tag's own
        // attributes and the `<Branches>` block that belongs to it, stopping at
        // the next `<App` opening or its closing tag.
        let close_rel = xml[open_end..].find("</App>").map(|rel| open_end + rel);
        let next_open = next_app_start(xml, open_end);
        let body_end = match (close_rel, next_open) {
            (Some(close), Some(next)) => close.min(next),
            (Some(close), None) => close,
            (None, Some(next)) => next,
            (None, None) => xml.len(),
        };
        let body = &xml[open_end..body_end.max(open_end)];
        pos = open_end;
        let id = xml_attr(open_tag, "Id").unwrap_or_default();
        let name = xml_attr(open_tag, "Name").unwrap_or_default();
        let title_id = xml_attr(open_tag, "TitleId").unwrap_or_default();
        if name.is_empty() {
            continue;
        }
        let mut branches = Vec::new();
        if let Some(branches_xml) = xml_elements(body, "Branches").first().copied() {
            for branch in xml_elements(branches_xml, "Branch") {
                branches.push(RockstarBranch {
                    id: xml_attr(branch, "Id").unwrap_or_default(),
                    name: xml_attr(branch, "Name").unwrap_or_default(),
                    build_id: xml_attr(branch, "BuildId").unwrap_or_default(),
                    is_default: xml_attr(branch, "IsDefault")
                        .map(|value| value.eq_ignore_ascii_case("true"))
                        .unwrap_or(false),
                    access_token: xml_text_of(branch, "AccessToken").unwrap_or_default(),
                });
            }
        }
        apps.push(RockstarApp {
            id,
            name,
            title_id,
            branches,
        });
    }
    apps
}

pub(crate) fn parse_packages(xml: &str) -> Vec<RockstarPackage> {
    let mut packages = Vec::new();
    for element in xml_elements(xml, "PackageJson") {
        let Some(inner) = xml_inner(element, "PackageJson") else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&inner) else {
            continue;
        };
        let title = value
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if title.is_empty() {
            continue;
        }
        packages.push(RockstarPackage {
            title,
            featured: value.get("isFeatured").and_then(|v| v.as_bool()).unwrap_or(false),
            package_type: value
                .get("packageType")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
        });
    }
    packages
}

pub(crate) fn parse_account(xml: &str) -> AccountApps {
    AccountApps {
        apps: parse_apps(xml),
        packages: parse_packages(xml),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct TicketReply {
    pub ticket: String,
    pub session_key: String,
    pub session_ticket: String,
    pub rockstar_id: String,
    pub nickname: String,
    pub email: String,
    pub secs_until_expiration: u64,
}

pub(crate) fn parse_ticket(xml: &str) -> Option<TicketReply> {
    let ticket = xml_text_of(xml, "Ticket")?;
    let account = xml_elements(xml, "RockstarAccount").first().copied();
    let account_text = |tag: &str| {
        account
            .and_then(|node| xml_text_of(node, tag))
            .unwrap_or_default()
    };
    Some(TicketReply {
        ticket,
        session_key: xml_text_of(xml, "SessionKey").unwrap_or_default(),
        session_ticket: xml_text_of(xml, "SessionTicket").unwrap_or_default(),
        rockstar_id: {
            let id = account_text("RockstarId");
            if id.is_empty() {
                xml_text_of(xml, "RockstarId").unwrap_or_default()
            } else {
                id
            }
        },
        nickname: account_text("Nickname"),
        email: account_text("Email"),
        secs_until_expiration: xml_text_of(xml, "SecsUntilExpiration")
            .and_then(|value| value.trim().parse::<u64>().ok())
            .unwrap_or(3600),
    })
}

pub(crate) fn branch_with_build(app: &RockstarApp) -> Option<&RockstarBranch> {
    let usable = |branch: &&RockstarBranch| {
        branch.build_id.parse::<u64>().unwrap_or(0) > 0 && !branch.access_token.is_empty()
    };
    app.branches
        .iter()
        .filter(usable)
        .find(|branch| branch.is_default)
        .or_else(|| app.branches.iter().find(usable))
}

fn app_is_other_store(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with("_steam") || lower.ends_with("_epic")
}

fn app_title_id(app: &RockstarApp) -> Option<String> {
    let name = app.name.trim().to_ascii_lowercase();
    if name == "gtav" {
        return Some("gta5".to_string());
    }
    if let Some(title) = title_by_id(&name) {
        return Some(title.id.to_string());
    }
    if let Some(parent) = parent_title(&name) {
        if parent != "gtatrilogy" {
            return Some(parent.to_string());
        }
    }
    // Some apps carry a suffix such as `_sp_rgl`; collapse known prefixes.
    for title in TITLES {
        if name == title.id || name.starts_with(&format!("{}_", title.id)) {
            return Some(title.id.to_string());
        }
    }
    None
}

fn deliverer_for<'a>(account: &'a AccountApps, id: &str) -> Option<&'a RockstarApp> {
    let exact = account
        .apps
        .iter()
        .filter(|app| !app_is_other_store(&app.name))
        .filter(|app| {
            app_title_id(app).as_deref() == Some(id)
                || app.name.eq_ignore_ascii_case(id)
                || app
                    .name
                    .to_ascii_lowercase()
                    .starts_with(&format!("{}_", id.to_ascii_lowercase()))
        })
        .filter(|app| branch_with_build(app).is_some())
        .min_by_key(|app| if app.name.eq_ignore_ascii_case(id) { 0 } else { 1 });
    if exact.is_some() {
        return exact;
    }
    // A renamed launcher app (for example `gtav` for one GTA V edition) still
    // carries the title's ROS id. Use it only when the exact name missed.
    let ros_id = title_by_id(id).map(|title| title.ros_title_id)?;
    account
        .apps
        .iter()
        .filter(|app| !app_is_other_store(&app.name))
        .filter(|app| {
            app.title_id
                .trim()
                .parse::<u32>()
                .map(|value| value == ros_id)
                .unwrap_or(false)
        })
        .filter(|app| branch_with_build(app).is_some())
        .min_by_key(|app| if app.name.eq_ignore_ascii_case(id) { 0 } else { 1 })
}

/// The beta/default branch with a real build and access token for a title the
/// account owns on the Rockstar Games Launcher.
pub(crate) fn deliverer_branch<'a>(
    account: &'a AccountApps,
    id: &str,
) -> Option<(&'a RockstarApp, &'a RockstarBranch)> {
    let app = deliverer_for(account, id)?;
    let branch = branch_with_build(app)?;
    Some((app, branch))
}

/// The account's owned Rockstar Games Launcher titles. Packages owned through
/// Steam or Epic have no RGL deliverer and stay in those stores.
pub(crate) fn owned_from_account(account: &AccountApps) -> Vec<RockstarOwned> {
    let mut owned_titles: Vec<(String, Option<&'static TitleDef>, String)> = Vec::new();
    let mut seen_ids = HashSet::new();
    for package in account.packages.iter().filter(|package| !package.featured) {
        let known = titles_for_name(&package.title);
        if !known.is_empty() {
            for title in known {
                if seen_ids.insert(title.id.to_string()) {
                    owned_titles.push((title.id.to_string(), Some(title), package.title.clone()));
                }
            }
        } else if package.package_type.eq_ignore_ascii_case("bundle") || package.package_type.eq_ignore_ascii_case("title") {
            // Unknown future title (for example a new launcher release before
            // this table is updated). Keep it if a matching RGL app exists.
            let candidate = package.title.to_ascii_lowercase();
            if let Some(app) = account
                .apps
                .iter()
                .find(|app| {
                    !app_is_other_store(&app.name)
                        && (app.name.eq_ignore_ascii_case(&package.title)
                            || app.name.to_ascii_lowercase().starts_with(&format!("{candidate}_")))
                        && branch_with_build(app).is_some()
                })
            {
                let id = if app.name.to_ascii_lowercase().starts_with(&format!("{candidate}_")) {
                    candidate
                } else {
                    app.name.to_ascii_lowercase()
                };
                if seen_ids.insert(id.clone()) {
                    owned_titles.push((id, None, package.title.clone()));
                }
            }
        }
    }
    let mut out = Vec::new();
    for (id, def, package_title) in owned_titles {
        let Some(_app) = deliverer_for(account, &id).or_else(|| {
            account.apps.iter().find(|app| {
                !app_is_other_store(&app.name) && app.name.eq_ignore_ascii_case(&package_title)
            })
        }) else {
            continue;
        };
        if let Some(def) = def {
            let (cover, hero) = art_urls(def.steam_app_id);
            out.push(RockstarOwned {
                id: def.id.to_string(),
                name: def.name.to_string(),
                ros_title_id: def.ros_title_id,
                app_name: _app.name.clone(),
                exe: def.exe.to_string(),
                cover_url: cover,
                hero_url: hero,
                description: def.description.to_string(),
                developer: "Rockstar Games".to_string(),
            });
        } else {
            let pretty = package_title
                .split(['_', '-'])
                .filter(|part| !part.is_empty())
                .map(|part| {
                    let mut chars = part.chars();
                    match chars.next() {
                        Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                        None => String::new(),
                    }
                })
                .collect::<Vec<_>>()
                .join(" ");
            out.push(RockstarOwned {
                id: id.clone(),
                name: if pretty.is_empty() { id.clone() } else { pretty },
                ros_title_id: _app
                    .title_id
                    .parse::<u32>()
                    .ok()
                    .filter(|id| *id > 0 && *id < 9000)
                    .unwrap_or(0),
                app_name: _app.name.clone(),
                exe: String::new(),
                cover_url: String::new(),
                hero_url: String::new(),
                description: String::new(),
                developer: "Rockstar Games".to_string(),
            });
        }
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

/* ---------- Installed-title detection ---------- */

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct TitleRgl {
    pub title_id: String,
    pub ros_title_id: u32,
    pub principal_file: String,
}

/// Decodes the small encrypted `title.rgl` JSON header next to a game.
pub(crate) fn decode_title_rgl(bytes: &[u8]) -> Option<TitleRgl> {
    if bytes.len() < 112 || bytes.len() > 1_048_576 || &bytes[0..4] != b"RGLM" {
        return None;
    }
    let version = u32::from_le_bytes(bytes[4..8].try_into().ok()?);
    let marker = u32::from_le_bytes(bytes[8..12].try_into().ok()?);
    if version != 1 || marker as usize != bytes.len() - 80 || (bytes.len() - 80) % 16 != 0 {
        return None;
    }
    let mut buffer = bytes[96..].to_vec();
    let cipher = Aes256CbcDec::new(&[0u8; 32].into(), bytes[80..96].into());
    let clear = cipher.decrypt_padded_mut::<Pkcs7>(&mut buffer).ok()?;
    let text = String::from_utf8_lossy(clear);
    let text = text.trim_start_matches('\u{feff}');
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let title_id = value.get("titleId")?.as_str()?.trim().to_ascii_lowercase();
    let ros_title_id = match value.get("rosTitleId") {
        Some(serde_json::Value::Number(number)) => number.as_u64()? as u32,
        Some(serde_json::Value::String(text)) => text.trim().parse::<u32>().ok()?,
        _ => return None,
    };
    if title_id.is_empty() || !(1..=65535).contains(&ros_title_id) {
        return None;
    }
    let principal_file = value
        .get("principalFileName")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .replace('\\', "/");
    Some(TitleRgl {
        title_id,
        ros_title_id,
        principal_file,
    })
}

fn read_title_rgl(path: &Path) -> Option<TitleRgl> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() < 112 || meta.len() > 1_048_576 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    decode_title_rgl(&bytes)
}

/// Looks for `title.rgl` in a game folder, one level deep.
pub(crate) fn find_title_rgl(folder: &Path) -> Option<TitleRgl> {
    let direct = folder.join("title.rgl");
    if let Some(parsed) = read_title_rgl(&direct) {
        return Some(parsed);
    }
    let entries = std::fs::read_dir(folder).ok()?;
    let mut checked = 0usize;
    for entry in entries.flatten() {
        if checked >= 16 {
            break;
        }
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        checked += 1;
        if let Some(parsed) = read_title_rgl(&path.join("title.rgl")) {
            return Some(parsed);
        }
    }
    None
}

pub(crate) fn parse_registry(text: &str) -> Vec<(String, String, String)> {
    let mut key_name = String::new();
    let mut out = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("HKEY_") {
            key_name = trimmed
                .rsplit('\\')
                .next()
                .unwrap_or("")
                .trim()
                .to_string();
            continue;
        }
        let value_name = match trimmed.find("REG_SZ") {
            Some(pos) => trimmed[..pos].trim(),
            None => continue,
        };
        if !matches!(
            value_name,
            "InstallFolder" | "InstallFolderSteam" | "InstallFolderEpic"
        ) {
            continue;
        }
        let data = trimmed[trimmed.find("REG_SZ").unwrap() + "REG_SZ".len()..]
            .trim()
            .to_string();
        if !data.is_empty() && !key_name.is_empty() {
            out.push((key_name.clone(), value_name.to_string(), data));
        }
    }
    out
}

/// Splits a fixed-width launcher-log row on runs of two or more spaces, which
/// keeps the title and the Windows path (single spaces) intact.
fn split_log_columns(content: &str) -> Vec<&str> {
    let bytes = content.as_bytes();
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_whitespace() {
            let run_start = i;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i - run_start >= 2 {
                let part = content[start..run_start].trim();
                if !part.is_empty() {
                    out.push(part);
                }
                start = i;
            }
        } else {
            i += 1;
        }
    }
    let tail = content[start..].trim();
    if !tail.is_empty() {
        out.push(tail);
    }
    out
}

/// Parse the launcher's `[titlestorage] Installed titles` table.
pub(crate) fn parse_launcher_log(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut in_table = false;
    for line in text.lines() {
        if !line.contains("[titlestorage]") {
            if in_table && !line.trim().is_empty() {
                in_table = false;
            }
            continue;
        }
        let Some(content) = line.split_once("[titlestorage]").map(|(_, rest)| rest.trim()) else {
            continue;
        };
        if content.contains("Installed titles:") {
            in_table = true;
            continue;
        }
        if !in_table || content.is_empty() {
            continue;
        }
        let columns = split_log_columns(content);
        if columns.len() < 4 || columns[0].eq_ignore_ascii_case("Title") {
            continue;
        }
        let location = columns[columns.len() - 1].trim();
        if !location.is_empty() {
            out.push((columns[0].to_string(), location.to_string()));
        }
    }
    out
}

fn registry_game_dirs() -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for root in [
        r"HKLM\SOFTWARE\WOW6432Node\Rockstar Games",
        r"HKLM\SOFTWARE\Rockstar Games",
    ] {
        if let Some(text) = crate::winreg::query(root, None) {
            for (key, _value, path) in parse_registry(&text) {
                let lower = key.to_ascii_lowercase();
                if lower == "launcher" || lower.contains("social club") || lower.contains("launcher") {
                    continue;
                }
                let path = PathBuf::from(path.replace('"', "").trim());
                if path.is_dir() {
                    let key_l = path.to_string_lossy().to_ascii_lowercase();
                    if seen.insert(key_l) {
                        out.push((key, path));
                    }
                }
            }
        }
    }
    out
}

fn log_game_dirs() -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    let docs = crate::legendary::screenshots::get_user_documents_dir();
    let launcher = docs.join("Rockstar Games").join("Launcher");
    let mut names = vec!["launcher.log".to_string()];
    for index in 1..=9 {
        names.push(format!("launcher.{index:02}.log"));
        names.push(format!("launcher.0{index}.log"));
    }
    for name in names {
        let path = launcher.join(&name);
        let Ok(text) = std::fs::read(&path) else {
            continue;
        };
        let rows = parse_launcher_log(&String::from_utf8_lossy(&text));
        let existing: Vec<_> = rows
            .into_iter()
            .filter(|(_, dir)| Path::new(dir).is_dir())
            .collect();
        if !existing.is_empty() {
            out.extend(existing.into_iter().map(|(title, dir)| (title, PathBuf::from(dir))));
            break;
        }
    }
    out
}

/// One installed Rockstar title found on disk.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct InstalledTitle {
    pub id: String,
    pub name: String,
    pub ros_title_id: u32,
    pub install_path: String,
    pub exe: String,
}

/// Joins `raw` under `folder` only when every component is a plain name:
/// no drive prefix, colon, parent component, reserved device name or trailing
/// dot/space that Windows would normalise into a different path.
pub(crate) fn safe_child(folder: &Path, raw: &str) -> Option<PathBuf> {
    let normalized = raw.replace('\\', "/");
    let mut target = folder.to_path_buf();
    let mut any = false;
    for part in normalized.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".."
            || part.contains(':')
            || part.ends_with('.') || part.ends_with(' ')
            || part.chars().any(|c| c.is_control() || matches!(c, '<' | '>' | '"' | '|' | '?' | '*'))
            || is_reserved_name(part)
        {
            return None;
        }
        target.push(part);
        any = true;
    }
    any.then_some(target)
}

/// Windows device names cannot be used as ordinary file components.
pub(crate) fn is_reserved_name(part: &str) -> bool {
    let stem = part.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit()
            && stem.as_bytes()[3] != b'0')
}

fn inside_folder(folder: &Path, candidate: &Path) -> bool {
    match (folder.canonicalize(), candidate.canonicalize()) {
        (Ok(root), Ok(real)) => real.starts_with(&root),
        _ => false,
    }
}

fn exe_in_folder(folder: &Path, configured: &str) -> Option<PathBuf> {
    let clean = configured.replace('\\', "/");
    if !clean.is_empty() {
        if let Some(candidate) = safe_child(folder, &clean) {
            if candidate.is_file() && inside_folder(folder, &candidate) {
                return Some(candidate);
            }
        }
        // Some titles keep the executable in a nested folder named after the
        // title metadata's principal file.
        if let Some(name) = safe_child(Path::new(""), &clean).and_then(|path| path.file_name().map(|n| n.to_os_string())) {
            if let Ok(entries) = std::fs::read_dir(folder) {
                for entry in entries.flatten() {
                    if !entry.path().is_dir() {
                        continue;
                    }
                    let nested = entry.path().join(&name);
                    if nested.is_file() && inside_folder(folder, &nested) {
                        return Some(nested);
                    }
                }
            }
        }
    }
    None
}

fn play_wrapper(folder: &Path) -> Option<PathBuf> {
    let preferred = [
        "PlayGTAV.exe",
        "PlayRDR2.exe",
        "PlayGTAIV.exe",
        "PlayMaxPayne3.exe",
        "PlayGTA3.exe",
        "PlayGTAVC.exe",
        "PlayGTASA.exe",
        "PlayLANoire.exe",
    ];
    for name in preferred {
        let candidate = folder.join(name);
        if candidate.is_file() && inside_folder(folder, &candidate) {
            return Some(candidate);
        }
    }
    let entries = std::fs::read_dir(folder).ok()?;
    let mut play: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_file()
                && inside_folder(folder, path)
                && path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .map(|name| {
                        let lower = name.to_ascii_lowercase();
                        lower.starts_with("play") && lower.ends_with(".exe")
                    })
                    .unwrap_or(false)
        })
        .collect();
    play.sort();
    play.into_iter().next()
}

fn match_title(key: &str, folder: &Path, rgl: Option<&TitleRgl>) -> Option<&'static TitleDef> {
    if let Some(rgl) = rgl {
        if let Some(title) = title_by_id(&rgl.title_id) {
            return Some(title);
        }
        // GTA V Enhanced and Legacy share ros 11; the registry/log name tells
        // them apart before falling back to the first match.
        let hint = format!("{} {}", key, folder.file_name().and_then(|n| n.to_str()).unwrap_or(""));
        if rgl.ros_title_id == 11 && hint.to_ascii_lowercase().contains("enhanc") {
            return title_by_id("gta5_gen9");
        }
        if let Some(title) = title_by_ros_id(rgl.ros_title_id) {
            return Some(title);
        }
    }
    let key_norm = normalize_name(key);
    let folder_norm = folder
        .file_name()
        .and_then(|name| name.to_str())
        .map(normalize_name)
        .unwrap_or_default();
    TITLES.iter().find(|title| {
        normalize_name(title.id) == key_norm
            || normalize_name(title.registry_key) == key_norm
            || normalize_name(title.name) == key_norm
            || normalize_name(title.name) == folder_norm
            || normalize_name(title.exe) == key_norm
    })
}

/// Finds installed Rockstar titles from the registry, launcher logs and the
/// experimental direct-install records.
pub(crate) fn scan_installed() -> Vec<InstalledTitle> {
    let mut candidates: Vec<(String, PathBuf)> = Vec::new();
    let mut seen = HashSet::new();
    for (key, path) in registry_game_dirs()
        .into_iter()
        .chain(log_game_dirs())
    {
        let text = path.to_string_lossy().to_ascii_lowercase();
        if seen.insert(text) {
            candidates.push((key, path));
        }
    }
    for record in super::rockstar_direct::installed_records() {
        let path = PathBuf::from(&record.install_dir);
        if path.is_dir() {
            let text = path.to_string_lossy().to_ascii_lowercase();
            if seen.insert(text) {
                candidates.push((record.name, path));
            }
        }
    }
    let mut out = Vec::new();
    let mut seen_ids = HashSet::new();
    for (key, folder) in candidates {
        let rgl = find_title_rgl(&folder);
        let def = match_title(&key, &folder, rgl.as_ref());
        let id = def
            .map(|title| title.id.to_string())
            .or_else(|| rgl.as_ref().map(|rgl| slug_id(&rgl.title_id)))
            .unwrap_or_else(|| slug_id(&key));
        if id.is_empty() || !seen_ids.insert(id.clone()) {
            continue;
        }
        let exe = def
            .map(|title| exe_in_folder(&folder, title.exe))
            .flatten()
            .or_else(|| rgl.as_ref().map(|rgl| exe_in_folder(&folder, &rgl.principal_file)).flatten())
            .unwrap_or_default();
        let name = def
            .map(|title| title.name.to_string())
            .or_else(|| {
                rgl.as_ref()
                    .map(|_| folder.file_name().and_then(|n| n.to_str()).unwrap_or(&key).to_string())
            })
            .unwrap_or_else(|| key.clone());
        let ros_title_id = rgl
            .as_ref()
            .map(|rgl| rgl.ros_title_id)
            .or_else(|| def.map(|title| title.ros_title_id))
            .unwrap_or(0);
        out.push(InstalledTitle {
            id,
            name,
            ros_title_id,
            install_path: folder.to_string_lossy().to_string(),
            exe: exe.to_string_lossy().to_string(),
        });
    }
    out
}

/// Installed titles joined with the cached owned catalogue. Installed games
/// stay visible even when no account is linked (the same rule as the other
/// companion stores).
pub(crate) fn discover() -> Vec<FoundGame> {
    let installed = scan_installed();
    let owned = cached_owned();
    let mut games = Vec::new();
    let mut seen = HashSet::new();
    for row in owned {
        let hit = installed.iter().find(|title| {
            title.id.eq_ignore_ascii_case(&row.id)
                || normalize_name(&title.name) == normalize_name(&row.name)
        });
        let path = hit.map(|title| title.install_path.clone()).unwrap_or_default();
        let installed_now = !path.is_empty() && Path::new(&path).is_dir();
        let exe = hit
            .and_then(|title| {
                if !title.exe.is_empty() {
                    Some(title.exe.clone())
                } else if installed_now {
                    play_wrapper(Path::new(&path))
                        .or_else(|| {
                            TITLES
                                .iter()
                                .find(|def| def.id == row.id)
                                .and_then(|def| exe_in_folder(Path::new(&path), def.exe))
                        })
                        .map(|p| p.to_string_lossy().to_string())
                } else {
                    None
                }
            })
            .unwrap_or_default();
        let _ = seen.insert(row.id.clone());
        if let Some(hit) = hit {
            seen.insert(hit.id.clone());
        }
        games.push(FoundGame {
            store: "rockstar".into(),
            id: row.id,
            name: row.name,
            install_path: path,
            installed: installed_now,
            store_id: row.ros_title_id.to_string(),
            launch_exe: exe,
            launch_uri: String::new(),
            install_uri: String::new(),
            uninstall_uri: String::new(),
            cover_url: row.cover_url,
            hero_url: row.hero_url,
            description: row.description,
        });
    }
    for hit in installed {
        if seen.contains(&hit.id) {
            continue;
        }
        let def = title_by_id(&hit.id);
        let (cover, hero) = def.map(|title| art_urls(title.steam_app_id)).unwrap_or_default();
        let exe = if !hit.exe.is_empty() {
            hit.exe
        } else {
            play_wrapper(Path::new(&hit.install_path))
                .map(|path| path.to_string_lossy().to_string())
                .unwrap_or_default()
        };
        games.push(FoundGame {
            store: "rockstar".into(),
            id: hit.id,
            name: hit.name,
            install_path: hit.install_path,
            installed: true,
            store_id: hit.ros_title_id.to_string(),
            launch_exe: exe,
            launch_uri: String::new(),
            install_uri: String::new(),
            uninstall_uri: String::new(),
            cover_url: cover,
            hero_url: hero,
            description: def.map(|title| title.description.to_string()).unwrap_or_default(),
        });
    }
    games.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    games
}

/* ---------- Launch, install and uninstall hand-off ---------- */

fn spawn_in(exe: &Path, args: &[String], cwd: Option<&Path>) -> Result<(), String> {
    if !exe.is_file() {
        return Err("@t:accounts.clientMissing".into());
    }
    let mut command = std::process::Command::new(exe);
    command.args(args);
    if let Some(dir) = cwd {
        command.current_dir(dir);
    }
    command.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// The Rockstar Games Launcher app name for a library id, when the account
/// catalogue recorded it (for example `gtav` for `gta5`).
fn launcher_app_name(id: &str) -> Option<String> {
    cached_owned()
        .into_iter()
        .find(|row| row.id.eq_ignore_ascii_case(id))
        .map(|row| row.app_name.trim().to_string())
        .filter(|name| {
            !name.is_empty()
                && name.len() <= 64
                && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        })
}

/// Starts an installed title through Rockstar's own redirector or the launcher
/// in mini mode. Directly starting GTA V/RDR2 bypasses RGL's launch handshake
/// and fails with ownership errors, so it is only the last resort for legacy
/// titles whose wrapper is missing.
pub(crate) fn launch_game(game: &FoundGame) -> Result<(), String> {
    let folder = Path::new(&game.install_path);
    if !game.install_path.is_empty() && folder.is_dir() {
        if let Some(wrapper) = play_wrapper(folder) {
            let mut args = vec![
                "-launchTitleInFolder".to_string(),
                folder.to_string_lossy().to_string(),
            ];
            if folder.join("@commandline.txt").is_file() {
                args.push("@commandline.txt".to_string());
            }
            if spawn_in(&wrapper, &args, Some(folder)).is_ok() {
                return Ok(());
            }
        }
        let launcher = super::launch::client_path("rockstar");
        if let Some(launcher) = launcher {
            let app = launcher_app_name(&game.id).unwrap_or_else(|| game.id.clone());
            let args = vec![format!("-minmodeapp={app}")];
            if spawn_in(&launcher, &args, None).is_ok() {
                return Ok(());
            }
        }
        if !game.launch_exe.is_empty() {
            let exe = PathBuf::from(&game.launch_exe);
            if exe.is_file() && spawn_in(&exe, &[], Some(folder)).is_ok() {
                return Ok(());
            }
        }
    }
    super::launch::open_client("rockstar")
}

/// Hands install or uninstall to the Launcher's full-mode command. These flags
/// are the ones community integrations use; when the launcher is missing or
/// refuses, the caller falls back to opening the client.
pub(crate) fn launcher_action(game_id: &str, action: &str) -> Result<(), String> {
    if game_id.is_empty() || !game_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err("Unknown game".into());
    }
    let Some(launcher) = super::launch::client_path("rockstar") else {
        return Err("@t:accounts.clientMissing".into());
    };
    let app = launcher_app_name(game_id).unwrap_or_else(|| game_id.to_string());
    let flag = if action == "uninstall" {
        format!("-uninstall={app}")
    } else {
        format!("-install={app}")
    };
    spawn_in(&launcher, &["-enableFullMode".to_string(), flag], None)
}

/// True when a title has a Social Club achievement set mapped.
pub(crate) fn achievement_id_for(id: &str, title: &str) -> Option<&'static str> {
    if let Some(def) = title_by_id(id) {
        return def.achievement_id;
    }
    let wanted = normalize_name(title);
    TITLES
        .iter()
        .find(|def| normalize_name(def.name) == wanted)
        .and_then(|def| def.achievement_id)
}

/// The `platform` parameter SCAPI expects for a title. GTA V Enhanced keeps
/// its unlocks under the alt platform; every other PC title uses `pc`.
pub(crate) fn scapi_platform_for(id: &str, title: &str) -> &'static str {
    let lower = title.to_ascii_lowercase();
    if id.eq_ignore_ascii_case("gta5_gen9")
        || (lower.contains("grand theft auto v") && lower.contains("enhanced"))
    {
        return "pcalt";
    }
    "pc"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_apps() -> &'static str {
        r#"<Response><Result><Apps>
          <App Id="20" Name="gtav" TitleId="11">
            <Branches>
              <Branch Id="31" Name="default" BuildId="8" IsDefault="true" AppId="11"><AccessToken>BRANCHACCESS</AccessToken></Branch>
            </Branches>
          </App>
          <App Id="21" Name="gta4" TitleId="1">
            <Branches>
              <Branch Id="41" Name="default" BuildId="12" IsDefault="true"><AccessToken>TOKEN4</AccessToken></Branch>
            </Branches>
          </App>
          <App Id="22" Name="rdr2_sp_steam" TitleId="13">
            <Branches>
              <Branch Id="51" Name="default" BuildId="1" IsDefault="true"><AccessToken>STEAMTOKEN</AccessToken></Branch>
            </Branches>
          </App>
          <App Id="30" Name="gta3unreal" TitleId="28">
            <Branches><Branch Id="61" Name="default" BuildId="3" IsDefault="true"><AccessToken>T3</AccessToken></Branch></Branches>
          </App>
          <App Id="31" Name="gtavcunreal" TitleId="29">
            <Branches><Branch Id="62" Name="default" BuildId="4" IsDefault="true"><AccessToken>TV</AccessToken></Branch></Branches>
          </App>
          <App Id="32" Name="gtasaunreal" TitleId="30">
            <Branches><Branch Id="63" Name="default" BuildId="5" IsDefault="true"><AccessToken>TS</AccessToken></Branch></Branches>
          </App>
        </Apps>
        <RglUiPackages>
          <Package><PackageJson>{"title":"gta5","isFeatured":false,"packageType":"title"}</PackageJson></Package>
          <Package><PackageJson>{"title":"gta4","isFeatured":false,"packageType":"title"}</PackageJson></Package>
          <Package><PackageJson>{"title":"rdr2","isFeatured":true,"packageType":"bundle"}</PackageJson></Package>
          <Package><PackageJson>{"title":"gtatrilogy","isFeatured":false,"packageType":"bundle"}</PackageJson></Package>
        </RglUiPackages></Result></Response>"#
    }

    #[test]
    fn apps_and_packages_are_parsed_and_filtered_by_owned_packages() {
        let account = parse_account(sample_apps());
        assert_eq!(account.apps.len(), 6);
        let gta = account.apps.iter().find(|app| app.name == "gtav").unwrap();
        assert_eq!(branch_with_build(gta).unwrap().build_id, "8");
        let owned = owned_from_account(&account);
        let ids: Vec<&str> = owned.iter().map(|game| game.id.as_str()).collect();
        assert!(ids.contains(&"gta5"));
        assert!(ids.contains(&"gta4"));
        assert!(ids.contains(&"gta3unreal"));
        assert!(ids.contains(&"gtavcunreal"));
        assert!(ids.contains(&"gtasaunreal"));
        // Featured RDR2 and Steam-only RDR2 do not become RGL library rows.
        assert!(!ids.contains(&"rdr2"));
        assert_eq!(owned.iter().find(|game| game.id == "gta5").unwrap().ros_title_id, 11);
    }

    #[test]
    fn deliverer_prefers_the_real_app_and_rejects_other_store_variants() {
        let account = parse_account(sample_apps());
        let (app, branch) = deliverer_branch(&account, "gta5").unwrap();
        assert_eq!(app.name, "gtav");
        assert_eq!(branch.access_token, "BRANCHACCESS");
        let (_, gta4) = deliverer_branch(&account, "gta4").unwrap();
        assert_eq!(gta4.access_token, "TOKEN4");
    }

    #[test]
    fn launcher_log_installed_table_reads_paths_with_spaces() {
        let text = "\
[2026-12-17 10:00:00] [titlestorage] Installed titles:
[titlestorage] Title   Progress   Version   Location
[titlestorage] Red Dead Redemption 2   Up-to-date   1.0.1491.50   C:\\Program Files\\Rockstar Games\\Red Dead Redemption 2
";
        let rows = parse_launcher_log(text);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].0, "Red Dead Redemption 2");
        assert_eq!(rows[0].1, r"C:\Program Files\Rockstar Games\Red Dead Redemption 2");
    }

    #[test]
    fn registry_values_prefer_install_folder_entries_and_skip_launcher() {
        let text = "\
HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Rockstar Games\\Launcher
    InstallFolder    REG_SZ    C:\\Program Files\\Rockstar Games\\Launcher
HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Rockstar Games\\Grand Theft Auto V
    InstallFolder    REG_SZ    D:\\Games\\GTA V
HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Rockstar Games\\Red Dead Redemption 2
    InstallFolderSteam    REG_SZ    D:\\Games\\RDR2
";
        let rows = parse_registry(text);
        assert_eq!(rows.len(), 3);
        let filtered: Vec<_> = rows
            .into_iter()
            .filter(|(key, _, _)| !key.eq_ignore_ascii_case("Launcher"))
            .collect();
        assert_eq!(filtered.len(), 2);
        assert_eq!(filtered[0].2, "D:\\Games\\GTA V");
    }

    #[test]
    fn title_rgl_reads_the_principal_exe_and_ros_id() {
        // Build a tiny valid RGLM blob using AES-256-CBC with the zero key and
        // a random IV stored at bytes 80..96.
        use aes::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};
        type Aes256CbcEnc = cbc::Encryptor<aes::Aes256>;
        let json = r#"{"titleId":"rdr2","rosTitleId":13,"principalFileName":"RDR2.exe"}"#;
        let mut input = json.as_bytes().to_vec();
        let msg_len = input.len();
        input.resize(msg_len + 16, 0);
        let iv = [7u8; 16];
        let cipher = Aes256CbcEnc::new(&[0u8; 32].into(), &iv.into());
        let encrypted = cipher.encrypt_padded_mut::<Pkcs7>(&mut input, msg_len).unwrap().to_vec();
        let total_len = 96 + encrypted.len();
        let mut blob = vec![0u8; total_len];
        blob[0..4].copy_from_slice(b"RGLM");
        blob[4..8].copy_from_slice(&1u32.to_le_bytes());
        blob[8..12].copy_from_slice(&((total_len - 80) as u32).to_le_bytes());
        blob[80..96].copy_from_slice(&iv);
        blob[96..].copy_from_slice(&encrypted);
        let parsed = decode_title_rgl(&blob).expect("title.rgl");
        assert_eq!(parsed.title_id, "rdr2");
        assert_eq!(parsed.ros_title_id, 13);
        assert_eq!(parsed.principal_file, "RDR2.exe");
        assert!(decode_title_rgl(&blob[..40]).is_none());
    }

    #[test]
    fn achievement_ids_follow_the_title_table() {
        assert_eq!(achievement_id_for("gta5_gen9", ""), Some("gtav"));
        assert_eq!(achievement_id_for("rdr2", ""), Some("rdr2"));
        assert_eq!(achievement_id_for("bully", ""), None);
        assert_eq!(achievement_id_for("", "Red Dead Redemption 2"), Some("rdr2"));
    }

    #[test]
    fn metadata_executable_paths_stay_inside_the_game_folder() {
        let root = std::env::temp_dir().join(format!("efxlve-rockstar-exe-{}", std::process::id()));
        let game = root.join("game");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&game).unwrap();
        std::fs::write(game.join("RDR2.exe"), b"exe").unwrap();
        std::fs::write(root.join("outside.exe"), b"exe").unwrap();
        assert!(exe_in_folder(&game, "RDR2.exe").is_some());
        assert!(exe_in_folder(&game, "../outside.exe").is_none());
        assert!(exe_in_folder(&game, "C:/Windows/System32/cmd.exe").is_none());
        assert!(safe_child(&game, "CON").is_none());
        assert!(safe_child(&game, "folder./x.exe").is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn malformed_attribute_bytes_do_not_panic() {
        let attrs = xml_attrs("<App Naïve=\"ok\" Broken=\"unterminated");
        assert!(attrs.iter().any(|(name, value)| name == "Naïve" && value == "ok"));
        assert!(xml_attrs("<App Name=\"x\">").iter().any(|(name, value)| name == "Name" && value == "x"));
    }
}
