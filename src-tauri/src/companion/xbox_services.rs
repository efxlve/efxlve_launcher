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
#[cfg(windows)]
const SERVICE_NAME: &str = "DiagTrack";
#[cfg(windows)]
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
        let display_name = crate::winreg::query(SERVICE_KEY, Some("DisplayName"))
            .map(|text| crate::winreg::parse_reg_sz(&text))
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| FALLBACK_NAME.to_string());
        XboxServiceStatus {
            supported: true,
            present,
            needs_attention: needs_attention(start_type, service_running()),
            display_name,
        }
    }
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
}
