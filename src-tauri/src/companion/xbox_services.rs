//! The Windows service Xbox achievements depend on.
//!
//! In-game achievements in Store/Xbox titles (Minecraft Bedrock included) are
//! awarded through the Xbox Live SDK. Its PC path needs the Windows "Connected
//! User Experiences and Telemetry" service (`DiagTrack`); when that service is
//! disabled or stopped, achievements silently stop unlocking. This module only
//! reads the state and points at the fix: a privacy setting is never changed
//! here.

use serde::Serialize;

#[cfg(windows)]
const SERVICE_KEY: &str = r"HKLM\SYSTEM\CurrentControlSet\Services\DiagTrack";
/// The same key without the hive, for `RegGetValueW`.
#[cfg(windows)]
const SERVICE_SUBKEY: &str = r"SYSTEM\CurrentControlSet\Services\DiagTrack";
#[cfg(windows)]
const SERVICE_NAME: &str = "DiagTrack";
#[cfg(any(windows, test))]
const FALLBACK_NAME: &str = "Connected User Experiences and Telemetry";

/// What the Accounts page needs to know about the service. Everything is a
/// read: the launcher does not start or reconfigure a privacy service.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XboxServiceStatus {
    /// Windows has this service (false on other platforms).
    pub supported: bool,
    /// The service is registered on this machine.
    pub present: bool,
    /// Disabled or not running: in-game achievements will not unlock.
    pub needs_attention: bool,
    /// The name Windows shows in Services, localized by the OS.
    pub display_name: String,
}

pub(crate) fn diagtrack_status() -> XboxServiceStatus {
    #[cfg(not(windows))]
    {
        return XboxServiceStatus {
            supported: false,
            present: false,
            needs_attention: false,
            display_name: String::new(),
        };
    }
    #[cfg(windows)]
    {
        let configured = crate::winreg::query(SERVICE_KEY, Some("Start"));
        let present = configured.is_some();
        let start_type = configured.as_deref().and_then(parse_start_type);
        let display_name = display_name_from_raw(service_value("DisplayName").as_deref());
        XboxServiceStatus {
            supported: true,
            present,
            needs_attention: needs_attention(start_type, service_running()),
            display_name,
        }
    }
}

/// Reads `DisplayName` through the wide registry API. `reg query` writes to a
/// pipe in the console code page, so a localized name ("Bağlı Kullanıcı
/// Deneyimleri ve Telemetrisi") arrives as replacement characters.
#[cfg(windows)]
fn service_value(value: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };

    let subkey: Vec<u16> = SERVICE_SUBKEY
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let name: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ;
    let mut size = 0u32;
    let measured = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(subkey.as_ptr()),
            PCWSTR(name.as_ptr()),
            flags,
            None,
            None,
            Some(&mut size),
        )
    };
    if measured != ERROR_SUCCESS || size < 2 {
        return None;
    }
    let mut buffer = vec![0u16; size as usize / 2];
    let read = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(subkey.as_ptr()),
            PCWSTR(name.as_ptr()),
            flags,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    if read != ERROR_SUCCESS {
        return None;
    }
    let len = buffer.iter().position(|&unit| unit == 0).unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..len]))
}

/// Windows may store the display name as an indirect resource string
/// (`@%SystemRoot%\system32\diagtrack.dll,-3001`) instead of text. Services
/// resolves it, and so must we: the raw path means nothing in the Services list.
#[cfg(any(windows, test))]
fn display_name_from_raw(raw: Option<&str>) -> String {
    let raw = raw.map(str::trim).filter(|name| !name.is_empty());
    match raw {
        Some(name) if !name.starts_with('@') => name.to_string(),
        Some(name) => resolve_indirect(name).unwrap_or_else(|| FALLBACK_NAME.to_string()),
        None => FALLBACK_NAME.to_string(),
    }
}

#[cfg(windows)]
fn resolve_indirect(raw: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::SHLoadIndirectString;

    let source: Vec<u16> = raw.encode_utf16().chain(std::iter::once(0)).collect();
    let mut buffer = [0u16; 512];
    unsafe { SHLoadIndirectString(PCWSTR(source.as_ptr()), &mut buffer, None).ok()? };
    let len = buffer.iter().position(|&unit| unit == 0).unwrap_or(buffer.len());
    let name = String::from_utf16_lossy(&buffer[..len]);
    (!name.trim().is_empty()).then_some(name)
}

#[cfg(all(test, not(windows)))]
fn resolve_indirect(_raw: &str) -> Option<String> {
    None
}

#[cfg(any(windows, test))]
fn needs_attention(start_type: Option<u32>, running: Option<bool>) -> bool {
    // 4 is SERVICE_DISABLED. A missing answer is not a reason to warn.
    start_type == Some(4) || running == Some(false)
}

/// Reads `Start` from `reg query` output (`reg` prints DWORDs as `0x..`).
#[cfg(any(windows, test))]
fn parse_start_type(output: &str) -> Option<u32> {
    let line = output.lines().find(|line| line.contains("REG_DWORD"))?;
    let raw = line.split("REG_DWORD").nth(1)?.trim();
    let hex = raw.strip_prefix("0x").or_else(|| raw.strip_prefix("0X"))?;
    u32::from_str_radix(hex, 16).ok()
}

/// `Some(true)` for RUNNING, `Some(false)` for any other state, and `None`
/// when the service manager could not answer.
#[cfg(windows)]
fn service_running() -> Option<bool> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Services::{
        CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatusEx, SC_MANAGER_CONNECT,
        SC_STATUS_PROCESS_INFO, SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_STATUS_PROCESS,
    };

    let name: Vec<u16> = SERVICE_NAME
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let manager = OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT).ok()?;
        let service = OpenServiceW(manager, PCWSTR(name.as_ptr()), SERVICE_QUERY_STATUS);
        let _ = CloseServiceHandle(manager);
        let service = service.ok()?;
        let mut status = SERVICE_STATUS_PROCESS::default();
        let mut needed = 0u32;
        let queried = {
            // The API fills a C struct; the byte slice borrows its storage.
            let buffer = std::slice::from_raw_parts_mut(
                (&mut status as *mut SERVICE_STATUS_PROCESS).cast::<u8>(),
                std::mem::size_of::<SERVICE_STATUS_PROCESS>(),
            );
            QueryServiceStatusEx(service, SC_STATUS_PROCESS_INFO, Some(buffer), &mut needed)
        };
        let _ = CloseServiceHandle(service);
        queried.ok()?;
        Some(status.dwCurrentState == SERVICE_RUNNING)
    }
}

#[cfg(not(windows))]
fn service_running() -> Option<bool> {
    None
}

/// Opens the Services console. The shell decides the elevation prompt; the
/// launcher never writes the service configuration itself.
pub(crate) fn open_services() -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::core::{w, PCWSTR};
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
        let path = std::path::PathBuf::from(root)
            .join("System32")
            .join("services.msc");
        if !path.is_file() {
            return Err("Services could not be opened".into());
        }
        let wide: Vec<u16> = path
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let result = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                PCWSTR(wide.as_ptr()),
                None,
                None,
                SW_SHOWNORMAL,
            )
        };
        // The shell returns a value <= 32 when it could not start the process.
        if result.0 as isize > 32 {
            Ok(())
        } else {
            Err("Services could not be opened".into())
        }
    }
    #[cfg(not(windows))]
    {
        Err("Windows only".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn start_type_is_read_from_reg_query_output() {
        let output = "\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\DiagTrack\r\n    Start    REG_DWORD    0x4\r\n\r\n";
        assert_eq!(parse_start_type(output), Some(4));
        assert_eq!(parse_start_type("no value here"), None);
    }

    #[test]
    fn a_disabled_or_stopped_service_needs_attention() {
        assert!(needs_attention(Some(4), Some(false)));
        assert!(needs_attention(Some(2), Some(false)));
        assert!(!needs_attention(Some(2), Some(true)));
        // A failed state read is not proof that the service is down.
        assert!(!needs_attention(Some(2), None));
        assert!(!needs_attention(None, None));
    }

    #[test]
    fn a_plain_display_name_is_kept() {
        assert_eq!(display_name_from_raw(Some("DiagTrack")), "DiagTrack");
        assert_eq!(
            display_name_from_raw(Some("  Connected User Experiences and Telemetry  ")),
            "Connected User Experiences and Telemetry"
        );
    }

    #[test]
    fn a_missing_display_name_uses_the_english_name() {
        assert_eq!(display_name_from_raw(None), FALLBACK_NAME);
        assert_eq!(display_name_from_raw(Some("   ")), FALLBACK_NAME);
    }

    /// The raw registry value is a resource path. Showing it verbatim sent a
    /// player looking for "diagtrack.dll" in a list of service titles.
    #[test]
    fn an_unresolvable_indirect_name_falls_back_to_text() {
        let raw = Some(r"@Z:\missing\missing.dll,-1");
        assert_eq!(display_name_from_raw(raw), FALLBACK_NAME);
    }

    #[cfg(windows)]
    #[test]
    fn an_indirect_display_name_becomes_the_services_console_text() {
        let name = display_name_from_raw(Some(r"@%SystemRoot%\system32\diagtrack.dll,-3001"));
        assert!(!name.starts_with('@'), "still indirect: {name}");
        assert!(!name.contains(".dll"), "still indirect: {name}");
    }
}
