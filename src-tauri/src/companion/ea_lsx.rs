//! A minimal EA LSX server.
//!
//! EA games do not stop at the license file: while they run they open a TCP
//! connection to `EALsxPort` and speak a small XML protocol with the EA client.
//! The client answers the challenge, derives an AES key and then serves
//! entitlements, auth codes and — for Denuvo titles — the `RequestLicense`
//! ticket. Without this server the game falls back to starting the EA app.
//!
//! This module is the beginning of our own implementation: the handshake and a
//! transparent request log. Handlers are added one by one as the games reveal
//! which requests they need. The message shapes and service list follow Maxima
//! (GPL-3.0), the reference implementation of the EA client; no Maxima binary
//! is used at runtime.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyInit};

/// The locale the games fall back to: every package ships English.
const DEFAULT_LOCALE: &str = "en_US";

/// EA names locales `tr_TR`-style. An install that never recorded one keeps the
/// English default instead of an empty attribute the game cannot parse.
fn locale_or_default(value: &str) -> &str {
    let value = value.trim();
    if value.is_empty() {
        DEFAULT_LOCALE
    } else {
        value
    }
}

/// Escapes the four characters that would end an attribute value. A library
/// name is the first value the responses carry that can hold them.
fn xml_attribute(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            other => out.push(other),
        }
    }
    out
}

/// The facts a direct launch reports about itself.
///
/// Read per request so a later launch with a different game or language
/// replaces them without rebinding the port.
#[derive(Debug, Clone, Default)]
pub(crate) struct LaunchFacts {
    /// The locale the installed files carry, `tr_TR`-style.
    pub locale: String,
    /// The library name the game page shows.
    pub name: String,
    /// The version in the game's own installer manifest, empty when unknown.
    pub version: String,
    /// The release date the library row carries, empty when unknown.
    pub release_date: String,
    /// The store the entitlement came from, empty when unknown.
    pub entitlement: String,
}

/// The date the response carries when the library row knows none. It is the
/// same zero sentinel `Expiration` already uses, so the attribute stays a
/// date-shaped string instead of a title that is not this game.
const UNKNOWN_RELEASE_DATE: &str = "0000-00-00T00:00:00";

/// The store a direct launch belongs to when the caller states none. Appended
/// copies are EA entitlements: the licence comes from EA's own service with
/// this account's token, and the launch environment already says so.
const DEFAULT_ENTITLEMENT: &str = "EA";

/// The facts the running launch recorded, for the response builders.
fn current_facts() -> LaunchFacts {
    let read = |slot: &Mutex<Option<String>>| {
        slot.lock()
            .ok()
            .and_then(|value| value.clone())
            .unwrap_or_default()
    };
    LaunchFacts {
        locale: read(&LANGUAGE),
        name: read(&GAME_NAME),
        version: read(&GAME_VERSION),
        release_date: read(&GAME_RELEASE_DATE),
        entitlement: read(&GAME_ENTITLEMENT),
    }
}

const CHALLENGE: &str = "cacf897a20b6d612ad0c05e011df52bb";
const CHALLENGE_VERSION: &str = "10,5,30,15625";
/// The fixed key the challenge response is encrypted with.
const CHALLENGE_KEY: [u8; 16] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

static ACCESS_TOKEN: Mutex<Option<String>> = Mutex::new(None);
/// Account ids the running launch reports in `GetProfile`.
static IDENTITY: Mutex<Option<super::ea_login::EaIdentity>> = Mutex::new(None);
/// The locale the installed files carry, reported in `GetGameInfo`/`GetSetting`.
static LANGUAGE: Mutex<Option<String>> = Mutex::new(None);
/// The library name the game page shows, reported in `GetAllGameInfo`.
static GAME_NAME: Mutex<Option<String>> = Mutex::new(None);
/// The version in the game's own installer manifest, reported in `GetAllGameInfo`.
static GAME_VERSION: Mutex<Option<String>> = Mutex::new(None);
/// The release date the library row carries, reported in `GetAllGameInfo`.
static GAME_RELEASE_DATE: Mutex<Option<String>> = Mutex::new(None);
/// The store the entitlement came from, reported in `GetAllGameInfo`.
static GAME_ENTITLEMENT: Mutex<Option<String>> = Mutex::new(None);
/// Set before a release joins the accept loop.
static STOP: AtomicBool = AtomicBool::new(false);
/// Direct launches that still need the listener; zero releases the port.
static SESSIONS: AtomicU32 = AtomicU32::new(0);
/// At least one game has opened its LSX connection on this listener.
static CONNECTED: AtomicBool = AtomicBool::new(false);
/// The running accept loop. `None` means the port is free.
static LISTENER: Mutex<Option<std::thread::JoinHandle<()>>> = Mutex::new(None);

type Aes128EcbEnc = ecb::Encryptor<aes::Aes128>;
type Aes128EcbDec = ecb::Decryptor<aes::Aes128>;

/// The services the EA client advertises in `GetConfig`.
const SERVICES: &[(&str, &str)] = &[
    ("EbisuSDK", "SDK"),
    ("EbisuSDK", "PROFILE"),
    ("XMPP", "PRESENCE"),
    ("XMPP", "FRIENDS"),
    ("Commerce", "COMMERCE"),
    ("EbisuSDK", "RECENTPLAYER"),
    ("EbisuSDK", "IGO"),
    ("EbisuSDK", "MISC"),
    ("EALS", "LOGIN"),
    ("EbisuSDK", "UTILITY"),
    ("XMPP", "XMPP"),
    ("XMPP", "CHAT"),
    ("EbisuSDK", "IGO_EVENT"),
    ("EALS", "EALS_EVENTS"),
    ("EbisuSDK", "LOGIN_EVENT"),
    ("XMPP", "INVITE_EVENT"),
    ("EbisuSDK", "PROFILE_EVENT"),
    ("XMPP", "PRESENCE_EVENT"),
    ("XMPP", "FRIENDS_EVENT"),
    ("Commerce", "COMMERCE_EVENT"),
    ("XMPP", "CHAT_EVENT"),
    ("EbisuSDK", "DOWNLOAD_EVENT"),
    ("EbisuSDK", "PERMISSION"),
    ("EbisuSDK", "RESOURCES"),
    ("EbisuSDK", "BLOCKED_USERS"),
    ("EbisuSDK", "BLOCKED_USER_EVENT"),
    ("EbisuSDK", "GET_USERID"),
    ("EbisuSDK", "ONLINE_STATUS_EVENT"),
    ("EbisuSDK", "ACHIEVEMENT"),
    ("EbisuSDK", "ACHIEVEMENT_EVENT"),
    ("EbisuSDK", "BROADCAST_EVENT"),
    ("PI", "PROGRESSIVE_INSTALLATION"),
    ("PI", "PROGRESSIVE_INSTALLATION_EVENT"),
    ("EbisuSDK", "CONTENT"),
];

/// Keeps the listener alive for one direct launch.
///
/// The port is only ours while a game we started is running. An EA App started
/// later binds the same port, and a listener left behind in a background
/// launcher makes it fail with `EC:10701`, so the last lease releases the port.
pub(crate) struct Lease(());

impl Drop for Lease {
    fn drop(&mut self) {
        if SESSIONS.fetch_sub(1, Ordering::SeqCst) == 1 {
            release();
        }
    }
}

/// True once a game has opened its LSX connection on the current listener.
pub(crate) fn has_connection() -> bool {
    CONNECTED.load(Ordering::SeqCst)
}

/// Starts or joins the listener for one direct launch.
///
/// The game connects to `EALsxPort` (3216) while it runs. One listener serves
/// every launch in this process, and the returned lease holds it open. A port
/// that another process already owns is an error, so the caller can fall back
/// to the EA app instead of starting a game that cannot reach its client.
pub(crate) fn ensure_started(
    port: u16,
    access: &str,
    identity: super::ea_login::EaIdentity,
    facts: LaunchFacts,
) -> Result<Lease, String> {
    if let Ok(mut slot) = ACCESS_TOKEN.lock() {
        *slot = Some(access.to_string());
    }
    if let Ok(mut slot) = IDENTITY.lock() {
        *slot = Some(identity);
    }
    if let Ok(mut slot) = LANGUAGE.lock() {
        *slot = Some(locale_or_default(&facts.locale).to_string());
    }
    if let Ok(mut slot) = GAME_NAME.lock() {
        *slot = Some(facts.name.trim().to_string());
    }
    if let Ok(mut slot) = GAME_VERSION.lock() {
        *slot = Some(facts.version.trim().to_string());
    }
    if let Ok(mut slot) = GAME_RELEASE_DATE.lock() {
        *slot = Some(facts.release_date.trim().to_string());
    }
    if let Ok(mut slot) = GAME_ENTITLEMENT.lock() {
        *slot = Some(facts.entitlement.trim().to_string());
    }
    let mut listener = LISTENER
        .lock()
        .map_err(|_| "LSX listener state is poisoned".to_string())?;
    if listener.is_none() {
        STOP.store(false, Ordering::SeqCst);
        let thread = start(port).map_err(|err| format!("LSX listener on {port}: {err}"))?;
        *listener = Some(thread);
    }
    SESSIONS.fetch_add(1, Ordering::SeqCst);
    Ok(Lease(()))
}

/// Stops the accept loop and frees the port.
///
/// The accept loop never touches `LISTENER`, so holding the lock while it
/// joins cannot deadlock; a later launch waits here and then binds fresh.
fn release() {
    let Ok(mut listener) = LISTENER.lock() else {
        return;
    };
    // A launch can join between this lease's decrement and the lock; the
    // increment happens under the same lock, so this check is the decision.
    if SESSIONS.load(Ordering::SeqCst) > 0 {
        return;
    }
    let Some(thread) = listener.take() else {
        return;
    };
    STOP.store(true, Ordering::SeqCst);
    let _ = thread.join();
    eprintln!("LSX listener released");
}

/// Starts the listener on `127.0.0.1:<port>` and returns its thread.
pub(crate) fn start(port: u16) -> std::io::Result<std::thread::JoinHandle<()>> {
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    // A blocking accept cannot notice a release; a short poll keeps the port
    // free within a moment of the last game exiting.
    listener.set_nonblocking(true)?;
    CONNECTED.store(false, Ordering::SeqCst);
    eprintln!("LSX listening on 127.0.0.1:{port}");
    Ok(std::thread::spawn(move || loop {
        if STOP.load(Ordering::SeqCst) {
            break;
        }
        match listener.accept() {
            Ok((stream, _)) => {
                let _ = stream.set_nonblocking(false);
                CONNECTED.store(true, Ordering::SeqCst);
                eprintln!("LSX connect: {:?}", stream.peer_addr());
                std::thread::spawn(move || {
                    if let Err(err) = serve(stream) {
                        eprintln!("LSX: {err}");
                    }
                });
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(err) => {
                eprintln!("LSX accept: {err}");
                std::thread::sleep(Duration::from_millis(250));
            }
        }
    }))
}

fn serve(mut stream: TcpStream) -> Result<(), String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(120)))
        .map_err(|e| e.to_string())?;
    stream
        .set_nodelay(true)
        .map_err(|e| e.to_string())?;

    send_plain(
        &mut stream,
        &format!(
            r#"<LSX><Event sender="EALS"><Challenge build="release" key="{CHALLENGE}" version="{CHALLENGE_VERSION}"/></Event></LSX>"#
        ),
    )?;

    let mut encryption: Option<[u8; 16]> = None;
    let mut content_id = String::new();
    let mut buffer = [0u8; 16 * 1024];

    loop {
        let read = stream.read(&mut buffer).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        let raw = String::from_utf8_lossy(&buffer[..read]).to_string();
        let text = if let Some(key) = encryption {
            match decrypt_hex(&raw, &key) {
                Ok(text) => text,
                Err(err) => {
                    eprintln!("LSX decrypt: {err} (raw {} bytes)", raw.len());
                    continue;
                }
            }
        } else {
            raw
        };

        for message in text.split('\0').map(str::trim).filter(|m| !m.is_empty()) {
            eprintln!("LSX << {message}");

            if encryption.is_none() {
                if let Some(tag) = tag(message, "ChallengeResponse") {
                    let response = attribute(&tag, "response").unwrap_or_default();
                    let key = attribute(&tag, "key").unwrap_or_default();
                    let version = attribute(&tag, "version").unwrap_or_default();
                    let id = attribute(message, "id").unwrap_or_else(|| "1".into());

                    let plain = decrypt_hex(&response, &CHALLENGE_KEY)?;
                    if plain != CHALLENGE {
                        return Err("challenge response did not match".into());
                    }
                    content_id = tag_text(message, "ContentId").unwrap_or_default();
                    let accept = encrypt_hex(&key, &CHALLENGE_KEY)?;
                    let seed = match version.as_str() {
                        "2" => 0,
                        "3" => ((accept.as_bytes()[0] as u16) << 8) | accept.as_bytes()[1] as u16,
                        other => return Err(format!("unknown LSX encryption version {other}")),
                    };
                    let key = make_lsx_key(seed);
                    encryption = Some(key);
                    send_plain(
                        &mut stream,
                        &format!(
                            r#"<LSX><Response sender="EALS" id="{id}"><ChallengeAccepted response="{accept}"/></Response></LSX>"#
                        ),
                    )?;
                    eprintln!(
                        "LSX handshake: version={version} key={}",
                        key.iter().map(|b| format!("{b:02x}")).collect::<String>()
                    );
                }
            } else if let Some(response) = handle_request(message, &content_id, &current_facts()) {
                let key = encryption.expect("the handshake set the key");
                send_encrypted(&mut stream, &response, &key)?;
                eprintln!("LSX >> {response}");
            }
        }
    }

    Ok(())
}

fn send_plain(stream: &mut TcpStream, message: &str) -> Result<(), String> {
    let mut bytes = message.as_bytes().to_vec();
    bytes.push(0);
    stream.write_all(&bytes).map_err(|e| e.to_string())
}

fn send_encrypted(stream: &mut TcpStream, message: &str, key: &[u8; 16]) -> Result<(), String> {
    let mut bytes = encrypt_hex(message, key)?.into_bytes();
    bytes.push(0);
    stream.write_all(&bytes).map_err(|e| e.to_string())
}

/// The `GetProfileResponse` for one account.
///
/// `UserId` and `PersonaId` are different account values. A game that binds
/// its save to the profile treats a wrong pair as another player, so the
/// account service values win; the JWT persona id is only the fallback when
/// that lookup did not run.
fn profile_response(
    recipient: &str,
    id: &str,
    identity: &super::ea_login::EaIdentity,
    fallback_persona: &str,
) -> String {
    let persona = if identity.name.trim().is_empty() {
        super::ea_vault::load()
            .map(|tokens| tokens.name)
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| "Player".to_string())
    } else {
        identity.name.trim().to_string()
    };
    let mut persona_id = if identity.persona_id.is_empty() {
        fallback_persona.to_string()
    } else {
        identity.persona_id.clone()
    };
    let mut user_id = if identity.player_id.is_empty() {
        persona_id.clone()
    } else {
        identity.player_id.clone()
    };
    if user_id.is_empty() {
        user_id = "0".to_string();
    }
    if persona_id.is_empty() {
        persona_id = user_id.clone();
    }
    format!(
        r#"<LSX><Response sender="{recipient}" id="{id}"><GetProfileResponse Persona="{persona}" SubscriberLevel="0" CommerceCurrency="USD" IsTrialSubscriber="false" Country="US" UserId="{user_id}" GeoCountry="US" AvatarId="" IsSubscriber="false" IsSteamSubscriber="false" PersonaId="{persona_id}" IsUnderAge="false" UserIndex="0"/></Response></LSX>"#
    )
}

/// The request envelope: recipient, id, inner tag name and start tag.
fn request_parts(message: &str) -> Option<(String, String, String, String)> {
    let request_tag = tag(message, "Request")?;
    let recipient = attribute(&request_tag, "recipient")?;
    let id = attribute(&request_tag, "id")?;
    let start = message.find(&request_tag)? + request_tag.len();
    let rest = &message[start..];
    let open = rest.find('<')?;
    let name_start = open + 1;
    let name_end = rest[name_start..]
        .find(|c: char| c.is_whitespace() || c == '/' || c == '>')?
        + name_start;
    let name = rest[name_start..name_end].to_string();
    let tag_end = rest[name_start..].find('>')? + name_start;
    let inner = rest[open..=tag_end].to_string();
    Some((recipient, id, name, inner))
}

fn handle_request(message: &str, content_id: &str, facts: &LaunchFacts) -> Option<String> {
    let locale = locale_or_default(&facts.locale);
    let (recipient, id, name, inner) = request_parts(message)?;
    match name.as_str() {
        "GetConfig" => {
            let mut xml = format!(
                r#"<LSX><Response sender="{recipient}" id="{id}"><GetConfigResponse>"#
            );
            for (service, facility) in SERVICES {
                xml.push_str(&format!(
                    r#"<Service Name="{service}" Facility="{facility}"/>"#
                ));
            }
            xml.push_str("</GetConfigResponse></Response></LSX>");
            Some(xml)
        }
        "GetProfile" => {
            let identity = IDENTITY
                .lock()
                .ok()
                .and_then(|slot| slot.clone())
                .unwrap_or_default();
            let fallback = ACCESS_TOKEN
                .lock()
                .ok()
                .and_then(|slot| slot.clone())
                .and_then(|token| super::ea_login::persona_id(&token))
                .unwrap_or_default();
            Some(profile_response(&recipient, &id, &identity, &fallback))
        }
        "GetSetting" => {
            let key = attribute(&inner, "SettingId").unwrap_or_default();
            let value = match key.as_str() {
                "IS_IGO_ENABLED" | "IS_IGO_AVAILABLE" => "false",
                "ENVIRONMENT" => "production",
                // NFS Heat asks for the installed language as a setting
                // instead of only through `GetGameInfo`.
                "LANGUAGE" => locale,
                _ => "",
            };
            Some(format!(
                r#"<LSX><Response sender="{recipient}" id="{id}"><GetSettingResponse Setting="{value}"/></Response></LSX>"#
            ))
        }
        "GetGameInfo" => {
            let key = attribute(&inner, "GameInfoId").unwrap_or_default();
            let value = match key.as_str() {
                "FREETRIAL" => "false",
                // NFS Heat checks ownership before it leaves its boot screen.
                "FULLGAME_PURCHASED" => "true",
                "LANGUAGES" => "ar_SA,de_DE,en_US,es_ES,es_MX,fr_FR,it_IT,ja_JP,ko_KR,pl_PL,pt_BR,ru_RU,zh_CN,zh_TW",
                "INSTALLED_LANGUAGE" => locale,
                _ => "",
            };
            Some(format!(
                r#"<LSX><Response sender="{recipient}" id="{id}"><GetGameInfoResponse GameInfo="{value}"/></Response></LSX>"#
            ))
        }
        "GetAllGameInfo" => {
            // Report the title this launch belongs to, not one reference game's
            // values. The version comes from the game's own installer manifest;
            // a copy without one keeps the `0` this response always carried.
            let name = if facts.name.trim().is_empty() {
                "EA Game".to_string()
            } else {
                xml_attribute(facts.name.trim())
            };
            let version = if facts.version.trim().is_empty() {
                "0".to_string()
            } else {
                xml_attribute(facts.version.trim())
            };
            let released = if facts.release_date.trim().is_empty() {
                UNKNOWN_RELEASE_DATE.to_string()
            } else {
                xml_attribute(facts.release_date.trim())
            };
            let entitlement = if facts.entitlement.trim().is_empty() {
                DEFAULT_ENTITLEMENT.to_string()
            } else {
                xml_attribute(facts.entitlement.trim())
            };
            Some(format!(
                r#"<LSX><Response sender="{recipient}" id="{id}"><GetAllGameInfoResponse FullGamePurchased="true" FullGameReleased="true" InstalledVersion="{version}" MaxGroupSize="16" Languages="ar_SA,de_DE,en_US,es_ES,es_MX,fr_FR,it_IT,ja_JP,ko_KR,pl_PL,pt_BR,ru_RU,zh_CN,zh_TW" Expiration="0000-00-00T00:00:00" UpToDate="true" HasExpiration="false" InstalledLanguage="{locale}" EntitlementSource="{entitlement}" FullGameReleaseDate="{released}" AvailableVersion="{version}" DisplayName="{name}" FreeTrial="false" SystemTime="2026-11-02T00:00:00"/></Response></LSX>"#
            ))
        }
        "GetInternetConnectedState" => Some(format!(
            r#"<LSX><Response sender="{recipient}" id="{id}"><InternetConnectedState connected="1"/></Response></LSX>"#
        )),
        "GetBlockList" => Some(format!(
            r#"<LSX><Response sender="{recipient}" id="{id}"><GetBlockListResponse Return="0"/></Response></LSX>"#
        )),
        "IsProgressiveInstallationAvailable" => {
            let item = attribute(&inner, "ItemId").unwrap_or_default();
            Some(format!(
                r#"<LSX><Response sender="{recipient}" id="{id}"><IsProgressiveInstallationAvailableResponse ItemId="{item}" Available="false"/></Response></LSX>"#
            ))
        }
        "AreChunksInstalled" => {
            let item = attribute(&inner, "ItemId").unwrap_or_default();
            Some(format!(
                r#"<LSX><Response sender="{recipient}" id="{id}"><AreChunksInstalledResponse ItemId="{item}" Installed="true"/></Response></LSX>"#
            ))
        }
        "GetPresence" => {
            let user = attribute(&inner, "UserId").unwrap_or_default();
            Some(format!(
                r#"<LSX><Response sender="{recipient}" id="{id}"><GetPresenceResponse UserId="{user}" Presence="ONLINE"/></Response></LSX>"#
            ))
        }
        "QueryEntitlements" => Some(format!(
            r#"<LSX><Response sender="{recipient}" id="{id}"><QueryEntitlementsResponse/></Response></LSX>"#
        )),
        "QueryOffers" => Some(format!(
            r#"<LSX><Response sender="{recipient}" id="{id}"><QueryOffersResponse/></Response></LSX>"#
        )),
        "QueryFriends" | "QueryPresence" => Some(format!(
            r#"<LSX><Response sender="{recipient}" id="{id}"><{name}Response/></Response></LSX>"#
        )),
        "RequestLicense" => {
            let ticket = attribute(&inner, "RequestTicket").unwrap_or_default();
            let engine = attribute(&inner, "TicketEngine").unwrap_or_default();
            let access = ACCESS_TOKEN
                .lock()
                .ok()
                .and_then(|slot| slot.clone())
                .unwrap_or_default();
            if access.is_empty() || content_id.is_empty() {
                eprintln!("LSX RequestLicense without a session");
                return None;
            }
            let hash = super::ea_machine::hardware_hash(2).ok()?;
            let token = match block_on(super::ea_license::game_token(
                &access,
                content_id,
                &hash,
                &ticket,
                &engine,
            )) {
                Some(Ok(token)) => token,
                Some(Err(err)) => {
                    eprintln!("LSX RequestLicense failed: {err}");
                    return None;
                }
                None => return None,
            };
            Some(format!(
                r#"<LSX><Response sender="{recipient}" id="{id}"><RequestLicenseResponse License="{token}"/></Response></LSX>"#
            ))
        }
        "GetAuthCode" => {
            let client_id = attribute(&inner, "ClientId").unwrap_or_default();
            let access = ACCESS_TOKEN
                .lock()
                .ok()
                .and_then(|slot| slot.clone())
                .unwrap_or_default();
            let code = if access.is_empty() || client_id.is_empty() {
                "invalid".to_string()
            } else {
                block_on(super::ea_login::auth_code(&access, &client_id))
                    .and_then(|result| result.ok())
                    .unwrap_or_else(|| "invalid".to_string())
            };
            Some(format!(
                r#"<LSX><Response sender="{recipient}" id="{id}"><AuthCode value="{code}"/></Response></LSX>"#
            ))
        }
        "SetPresence" => Some(format!(
            r#"<LSX><Response sender="{recipient}" id="{id}"><ErrorSuccess Code="0" Description=""/></Response></LSX>"#
        )),
        "GetVoipStatus" => Some(format!(
            r#"<LSX><Response sender="{recipient}" id="{id}"><GetVoipStatusResponse Available="false" Active="false"/></Response></LSX>"#
        )),
        "ShowIGOWindow" | "SetDownloaderUtilization" => None,
        _ => {
            eprintln!("LSX unhandled request: {name}");
            None
        }
    }
}

fn tag_text(xml: &str, name: &str) -> Option<String> {
    let open = format!("<{name}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&format!("</{name}>"))? + start;
    Some(xml[start..end].to_string())
}

fn block_on<F: std::future::Future>(future: F) -> Option<F::Output> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .ok()?;
    Some(runtime.block_on(future))
}

/// The complete `<name ...>` start tag, including attributes.
fn tag<'a>(xml: &'a str, name: &str) -> Option<String> {
    let open = format!("<{name}");
    let start = xml.find(&open)?;
    let end = xml[start..].find('>')? + start;
    Some(xml[start..=end].to_string())
}

fn attribute(tag: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=\"");
    let start = tag.find(&needle)? + needle.len();
    let end = tag[start..].find('"')? + start;
    Some(tag[start..end].to_string())
}

fn decrypt_hex(text: &str, key: &[u8; 16]) -> Result<String, String> {
    let bytes = decode_hex(text)?;
    let cipher = Aes128EcbDec::new_from_slice(key).map_err(|_| "bad AES key".to_string())?;
    let mut buffer = bytes;
    let plain = cipher
        .decrypt_padded_mut::<Pkcs7>(&mut buffer)
        .map_err(|_| "bad AES block".to_string())?;
    String::from_utf8(plain.to_vec()).map_err(|_| "LSX text is not UTF-8".to_string())
}

fn encrypt_hex(text: &str, key: &[u8; 16]) -> Result<String, String> {
    let cipher = Aes128EcbEnc::new_from_slice(key).map_err(|_| "bad AES key".to_string())?;
    let data = text.as_bytes();
    let mut buffer = vec![0u8; data.len() + 16];
    buffer[..data.len()].copy_from_slice(data);
    let encrypted = cipher
        .encrypt_padded_mut::<Pkcs7>(&mut buffer, data.len())
        .map_err(|_| "AES buffer too small".to_string())?;
    Ok(encrypted
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

fn decode_hex(text: &str) -> Result<Vec<u8>, String> {
    let clean: String = text.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if clean.len() % 2 != 0 {
        return Err("odd hex length".into());
    }
    let bytes = clean.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks_exact(2) {
        let text = std::str::from_utf8(pair).map_err(|_| "bad hex".to_string())?;
        out.push(u8::from_str_radix(text, 16).map_err(|_| "bad hex".to_string())?);
    }
    Ok(out)
}

/// EA's small C `rand` sequence, used to derive the LSX AES key from a seed.
struct CRandom {
    seed: u32,
}

impl CRandom {
    fn new(seed: u32) -> Self {
        Self { seed }
    }

    fn next(&mut self) -> i32 {
        self.seed = self.seed.wrapping_mul(214_013).wrapping_add(2_531_011);
        ((self.seed >> 16) & 0xFFFF) as i32
    }
}

fn make_lsx_key(seed: u16) -> [u8; 16] {
    if seed == 0 {
        return CHALLENGE_KEY;
    }
    let mut crand = CRandom::new(7);
    let seed = (crand.next() as u32) + (seed as u32);
    let mut crand = CRandom::new(seed);
    let mut key = [0u8; 16];
    for byte in &mut key {
        *byte = crand.next() as u8;
    }
    key
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A launch that only states its language; the remaining facts keep the
    /// values a caller without a library row has.
    fn with_locale(locale: &str) -> LaunchFacts {
        LaunchFacts {
            locale: locale.to_string(),
            ..LaunchFacts::default()
        }
    }

    #[test]
    fn the_challenge_key_round_trips() {
        let encrypted = encrypt_hex(CHALLENGE, &CHALLENGE_KEY).expect("encrypt");
        assert_ne!(encrypted, CHALLENGE);
        assert_eq!(decrypt_hex(&encrypted, &CHALLENGE_KEY).expect("decrypt"), CHALLENGE);
    }

    #[test]
    fn attributes_are_read_from_the_start_tag() {
        let xml = r#"<LSX><Request recipient="EALS" id="7"><ChallengeResponse response="aa" key="bb" version="3"/></Request></LSX>"#;
        let tag = tag(xml, "ChallengeResponse").expect("tag");
        assert_eq!(attribute(&tag, "response").as_deref(), Some("aa"));
        assert_eq!(attribute(&tag, "key").as_deref(), Some("bb"));
        assert_eq!(attribute(xml, "id").as_deref(), Some("7"));
    }

    #[test]
    fn the_c_random_sequence_is_stable() {
        let mut random = CRandom::new(7);
        let first = random.next();
        let second = random.next();
        assert_eq!(first, 61);
        assert_eq!(second, 50_190);
    }

    #[test]
    fn the_last_lease_releases_the_port() {
        let port = {
            let probe = TcpListener::bind(("127.0.0.1", 0)).expect("probe bind");
            probe.local_addr().expect("probe addr").port()
        };
        let first = ensure_started(
            port,
            "first",
            super::super::ea_login::EaIdentity::default(),
            with_locale("en_US"),
        )
        .expect("listener");
        let second = ensure_started(
            port,
            "second",
            super::super::ea_login::EaIdentity::default(),
            with_locale("tr_TR"),
        )
        .expect("second lease");
        assert!(
            TcpListener::bind(("127.0.0.1", port)).is_err(),
            "the listener owns the port while a game runs"
        );
        drop(first);
        assert!(
            TcpListener::bind(("127.0.0.1", port)).is_err(),
            "one running game keeps the listener open"
        );
        drop(second);
        TcpListener::bind(("127.0.0.1", port)).expect("the port is free after the last game");
    }

    #[test]
    fn the_profile_reports_the_account_and_persona_ids_separately() {
        let identity = super::super::ea_login::EaIdentity {
            name: "PlayerOne".into(),
            player_id: "1001".into(),
            persona_id: "1002".into(),
        };
        let response = profile_response("EALS", "4", &identity, "");
        assert!(response.contains(r#"Persona="PlayerOne""#), "{response}");
        assert!(response.contains(r#"UserId="1001""#), "{response}");
        assert!(response.contains(r#"PersonaId="1002""#), "{response}");
    }

    #[test]
    fn the_profile_falls_back_to_the_token_persona() {
        let identity = super::super::ea_login::EaIdentity::default();
        let response = profile_response("EALS", "4", &identity, "1003");
        assert!(response.contains(r#"UserId="1003""#), "{response}");
        assert!(response.contains(r#"PersonaId="1003""#), "{response}");
    }

    #[test]
    fn presence_and_voice_requests_are_answered() {
        let presence =
            r#"<LSX><Request recipient="XMPP" id="9"><SetPresence UserId="1" Presence="ONLINE"/></Request></LSX>"#;
        let response =
            handle_request(presence, "1026480", &with_locale("en_US")).expect("presence response");
        assert!(response.contains("ErrorSuccess"), "{response}");
        let voip =
            r#"<LSX><Request recipient="EALS" id="10"><GetVoipStatus/></Request></LSX>"#;
        let response =
            handle_request(voip, "1026480", &with_locale("en_US")).expect("voip response");
        assert!(response.contains(r#"Available="false""#), "{response}");
    }

    #[test]
    fn the_game_reports_its_own_name_and_version() {
        let facts = LaunchFacts {
            locale: "en_US".into(),
            name: "Battlefield 2042".into(),
            version: "1.2.3".into(),
            ..LaunchFacts::default()
        };
        let all = r#"<LSX><Request recipient="EALS" id="7"><GetAllGameInfo/></Request></LSX>"#;
        let response = handle_request(all, "1026480", &facts).expect("all game info");
        assert!(
            response.contains(r#"DisplayName="Battlefield 2042""#),
            "{response}"
        );
        assert!(response.contains(r#"InstalledVersion="1.2.3""#), "{response}");
        assert!(response.contains(r#"AvailableVersion="1.2.3""#), "{response}");
        assert!(!response.contains("Mirror's Edge"), "{response}");
        // The reference title's provenance must not reach another game.
        assert!(!response.contains("2016-06-07"), "{response}");
        assert!(
            response.contains(r#"FullGameReleaseDate="0000-00-00T00:00:00""#),
            "{response}"
        );
        assert!(response.contains(r#"EntitlementSource="EA""#), "{response}");
    }

    #[test]
    fn a_known_release_date_travels_to_the_game() {
        let facts = LaunchFacts {
            name: "Dead Space 2".into(),
            release_date: "2011-01-25T00:00:00".into(),
            ..LaunchFacts::default()
        };
        let all = r#"<LSX><Request recipient="EALS" id="7"><GetAllGameInfo/></Request></LSX>"#;
        let response = handle_request(all, "1026480", &facts).expect("all game info");
        assert!(
            response.contains(r#"FullGameReleaseDate="2011-01-25T00:00:00""#),
            "{response}"
        );
        assert!(response.contains(r#"EntitlementSource="EA""#), "{response}");
    }

    #[test]
    fn a_name_with_markup_cannot_end_the_attribute() {
        let facts = LaunchFacts {
            name: "Harry Potter & the \"Chamber\"".into(),
            ..LaunchFacts::default()
        };
        let all = r#"<LSX><Request recipient="EALS" id="7"><GetAllGameInfo/></Request></LSX>"#;
        let response = handle_request(all, "1026480", &facts).expect("all game info");
        assert!(
            response.contains(r#"DisplayName="Harry Potter &amp; the &quot;Chamber&quot;""#),
            "{response}"
        );
    }

    #[test]
    fn the_installed_locale_is_reported_to_the_game() {
        let setting =
            r#"<LSX><Request recipient="EALS" id="5"><GetSetting SettingId="LANGUAGE"/></Request></LSX>"#;
        let response =
            handle_request(setting, "1026480", &with_locale("tr_TR")).expect("setting response");
        assert!(response.contains(r#"Setting="tr_TR""#), "{response}");
        let info = r#"<LSX><Request recipient="EALS" id="6"><GetGameInfo GameInfoId="INSTALLED_LANGUAGE"/></Request></LSX>"#;
        let response =
            handle_request(info, "1026480", &with_locale("tr_TR")).expect("game info response");
        assert!(response.contains(r#"GameInfo="tr_TR""#), "{response}");
        let all = r#"<LSX><Request recipient="EALS" id="7"><GetAllGameInfo/></Request></LSX>"#;
        let response =
            handle_request(all, "1026480", &with_locale("tr_TR")).expect("all game info response");
        assert!(response.contains(r#"InstalledLanguage="tr_TR""#), "{response}");
    }

    #[test]
    fn a_missing_locale_falls_back_to_english() {
        let setting =
            r#"<LSX><Request recipient="EALS" id="5"><GetSetting SettingId="LANGUAGE"/></Request></LSX>"#;
        let response =
            handle_request(setting, "1026480", &with_locale("")).expect("setting response");
        assert!(response.contains(r#"Setting="en_US""#), "{response}");
    }
}
