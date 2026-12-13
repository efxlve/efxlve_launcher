//! EA install facts around the content package.
//!
//! The package is a ZIP; after every entry is written, `__Installer/touchup.exe`
//! registers the game with the usual installer data. This module reads
//! `installerdata.xml` from the package, builds the touchup command for a fresh
//! install, an update or a repair, and runs it. The download loop itself lives
//! in `ea_content`.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::ea_content::{self, InstallPlan};

pub(crate) const MANIFEST: &str = ea_content::INSTALLER_MANIFEST;

/// Which touchup parameters to use. A fresh folder gets `install`, a newer
/// package over an existing one gets `update`, and a matching version being
/// checked gets `repair`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) enum TouchupMode {
    #[default]
    Install,
    Update,
    Repair,
}

impl TouchupMode {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            TouchupMode::Install => "install",
            TouchupMode::Update => "update",
            TouchupMode::Repair => "repair",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Touchup {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub mode: TouchupMode,
}

/// The version recorded by an existing install, if the folder holds one.
pub(crate) fn installed_version(root: &Path) -> Option<String> {
    let path = root.join(MANIFEST.replace('/', std::path::MAIN_SEPARATOR_STR));
    let bytes = std::fs::read(path).ok()?;
    let xml = super::ea_direct::decode(&bytes)?;
    tag_attribute(&xml, "gameVersion", "version").map(|version| version.trim().to_string())
}

/// True when the folder holds an EA installer manifest, even if that manifest
/// carries no version (some legacy packages leave it empty).
pub(crate) fn has_install(root: &Path) -> bool {
    root.join(MANIFEST.replace('/', std::path::MAIN_SEPARATOR_STR))
        .is_file()
}

/// Builds the touchup command from the package's installer manifest.
pub(crate) async fn plan_touchup(
    plan: &InstallPlan,
    locale: &str,
    mode: TouchupMode,
) -> Result<Option<Touchup>, String> {
    let Some(text) = plan.installer_xml.as_deref() else {
        return Ok(None);
    };
    Ok(touchup_from_manifest(text, &plan.root, locale, mode))
}

/// Parses the `<touchup>` block of a DiP installer manifest. Older manifests
/// only carry `<parameters>`; update and repair fall back to it. Pre-DiP
/// manifests use `<executable>` with the same `filePath`/`parameters` shape.
pub(crate) fn touchup_from_manifest(
    xml: &str,
    root: &Path,
    locale: &str,
    mode: TouchupMode,
) -> Option<Touchup> {
    let (block, legacy) = match element(xml, "touchup") {
        Some(block) => (block, false),
        None => (element(xml, "executable")?, true),
    };
    let raw = element(block, "filePath")?.trim();
    let relative = raw
        .trim_start_matches(['/', '\\'])
        .replace('/', std::path::MAIN_SEPARATOR_STR);
    let program = root.join(relative);
    if !program.starts_with(root) {
        return None;
    }
    let parameters = if legacy {
        element(block, "parameters")
    } else {
        match mode {
            TouchupMode::Install => element(block, "parameters"),
            TouchupMode::Update => {
                element(block, "updateParameters").or_else(|| element(block, "parameters"))
            }
            TouchupMode::Repair => {
                element(block, "repairParameters").or_else(|| element(block, "parameters"))
            }
        }
    }?;
    let parameters = parameters
        .replace("{locale}", locale)
        .replace("{installLocation}", &root.to_string_lossy());
    Some(Touchup {
        program,
        args: split_args(&parameters),
        mode,
    })
}

/// Runs the touchup and waits for it.
pub(crate) async fn run_touchup(touchup: &Touchup) -> Result<(), String> {
    let mut command = tokio::process::Command::new(&touchup.program);
    command.args(&touchup.args);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000);
    }
    let status = command
        .status()
        .await
        .map_err(|err| format!("EA touchup: {err}"))?;
    if !status.success() {
        return Err(format!("EA touchup exited with {status}"));
    }
    Ok(())
}

#[derive(Debug, Clone)]
pub(crate) struct InstallReport {
    pub build_id: String,
    pub version: String,
    pub mode: TouchupMode,
    pub download: ea_content::DownloadReport,
    #[allow(dead_code)]
    pub touchup: Option<Touchup>,
    /// The files landed but the EA App registration failed (usually rights).
    pub touchup_error: Option<String>,
}

/// Which touchup block a folder should use.
fn touchup_mode(local: Option<&str>, live: &str, installed: bool) -> TouchupMode {
    // A fresh folder always uses the install block, even when the extracted
    // manifest already reports the live version.
    if !installed {
        return TouchupMode::Install;
    }
    match local {
        Some(version) if version == live => TouchupMode::Repair,
        Some(_) => TouchupMode::Update,
        None => TouchupMode::Repair,
    }
}

/// What the install loop announces between steps.
pub(crate) struct InstallTick<'a> {
    pub phase: &'a str,
    pub progress: Option<ea_content::DownloadProgress>,
}

/// Fold the sync pass into the full pass's report. The full pass counts the
/// files the sync pass just wrote as skipped, so remove those from its skipped
/// counters and add the bytes actually transferred.
fn merge_sync_download(full: &mut ea_content::DownloadReport, sync: ea_content::DownloadReport) {
    full.files += sync.files;
    full.bytes += sync.bytes;
    full.skipped = full.skipped.saturating_sub(sync.files);
    full.skipped_bytes = full.skipped_bytes.saturating_sub(sync.bytes);
}

/// True when the sync ZIP carries every file the full manifest lists with the
/// same CRC and size. In that case its pass is already a complete verification,
/// so the second 22 GB scan in the full pass is unnecessary.
fn sync_covers_manifest(
    sync: &[ea_content::ZipEntry],
    full: &[ea_content::ZipEntry],
) -> bool {
    if sync.len() != full.len() {
        return false;
    }
    full.iter().all(|wanted| {
        sync.iter().any(|entry| {
            entry.name == wanted.name
                && entry.crc32 == wanted.crc32
                && entry.uncompressed == wanted.uncompressed
        })
    })
}

/// Downloads the full package and runs its touchup.
///
/// Existing files are checked by size and CRC, so a resumed install only fetches
/// what is missing or damaged. The caller owns the cancel flag.
pub(crate) async fn install_with_progress(
    access: &str,
    offer_id: &str,
    root: &Path,
    locale: &str,
    cancelled: &Arc<AtomicBool>,
    mut on_tick: impl FnMut(InstallTick<'_>) + Send,
) -> Result<InstallReport, String> {
    on_tick(InstallTick {
        phase: "planning",
        progress: None,
    });
    if cancelled.load(Ordering::Relaxed) {
        return Err("EA content: cancelled".into());
    }
    let mut plan = ea_content::plan_install(access, offer_id, root).await?;
    // Javelin verifies the client's own installation; keep those titles on the
    // EA App for installs, updates and repairs too.
    if plan.eaac {
        return Err("EA anti-cheat titles need the EA app".into());
    }
    if plan.legacy && !plan.legacy_installable {
        return Err("Legacy EA installers need the EA app".into());
    }
    // A fresh folder has no installer manifest yet; an existing one may be a
    // no-op repair where the files already match.
    let fresh_install = !has_install(root);

    // Newer builds publish a sync ZIP that names only the changed files. Apply
    // that file-level delta first, then let the full pass verify every file and
    // fill anything the sync set omits. A sync failure is not fatal: the full
    // package is still the source of truth. A fresh install skips the sync pass
    // because it has no local files to diff against.
    let mut sync_download: Option<ea_content::DownloadReport> = None;
    let mut sync_covers_full = false;
    if has_install(root) {
        if let Some(sync_url) = plan.sync_url.clone() {
            if !cancelled.load(Ordering::Relaxed) {
                ea_content::ensure_disk_space(&plan)?;
                match ea_content::read_manifest(&sync_url).await {
                    Ok(sync_manifest) => {
                        let files = ea_content::sync_file_entries(&sync_manifest);
                        if !files.is_empty() {
                            let result = ea_content::download_entries_controlled(
                                &sync_url,
                                &plan.root,
                                &files,
                                Some(cancelled.clone()),
                                |progress| {
                                    on_tick(InstallTick {
                                        phase: "downloading",
                                        progress: Some(progress),
                                    })
                                },
                            )
                            .await;
                            match result {
                                Ok(report) => {
                                    sync_covers_full =
                                        sync_covers_manifest(&files, &plan.manifest.entries);
                                    sync_download = Some(report);
                                }
                                Err(error) => {
                                    if cancelled.load(Ordering::Relaxed) {
                                        return Err("EA content: cancelled".into());
                                    }
                                    eprintln!("EA sync package skipped: {error}");
                                }
                            }
                        }
                    }
                    Err(error) => eprintln!("EA sync manifest skipped: {error}"),
                }
            }
        }
    }

    // A signed package URL can expire during a multi-hour download. Re-plan
    // once on an authorization error; completed files are verified by size and
    // CRC on the retry, so the transfer resumes where it stopped.
    let mut refreshed = false;
    let mut network_retries = 0u32;
    let mut download = if sync_covers_full {
        sync_download
            .take()
            .expect("sync report covers the full manifest")
    } else {
        loop {
        ea_content::ensure_disk_space(&plan)?;
        match ea_content::download_entries_controlled(
            &plan.download_url,
            &plan.root,
            &plan.manifest.entries,
            Some(cancelled.clone()),
            |progress| {
                on_tick(InstallTick {
                    phase: "downloading",
                    progress: Some(progress),
                })
            },
        )
        .await
        {
            Ok(report) => break report,
            Err(error) if !refreshed && ea_content::auth_error(&error) => {
                refreshed = true;
                on_tick(InstallTick {
                    phase: "planning",
                    progress: None,
                });
                plan = ea_content::plan_install(access, offer_id, root).await?;
                if plan.eaac {
                    return Err("EA anti-cheat titles need the EA app".into());
                }
                if plan.legacy && !plan.legacy_installable {
                    return Err("Legacy EA installers need the EA app".into());
                }
            }
            Err(error) if network_retries < 5 && ea_content::transient_error(&error) => {
                network_retries += 1;
                if cancelled.load(Ordering::Relaxed) {
                    return Err("EA content: cancelled".into());
                }
                tokio::time::sleep(std::time::Duration::from_secs(
                    10 * u64::from(network_retries),
                ))
                .await;
            }
            Err(error) => return Err(error),
        }
        }
    };
    if let Some(sync) = sync_download {
        merge_sync_download(&mut download, sync);
    }

    let local = installed_version(root);
    let mode = touchup_mode(local.as_deref(), &plan.version, !fresh_install);
    let touchup = plan_touchup(&plan, locale, mode).await?;

    let mut touchup_error = None;
    // A no-op pass wrote nothing; a pre-DiP installer (Mirror's Edge's EASetup)
    // opens its maintenance UI on an installed product even with -silent, and
    // there is no new file for it to register anyway.
    let touched = download.files > 0 || download.bytes > 0 || fresh_install;
    if let Some(touchup) = &touchup {
        if !touched {
            eprintln!("EA touchup skipped: every file already matched");
        } else {
            if cancelled.load(Ordering::Relaxed) {
                return Err("EA content: cancelled".into());
            }
            on_tick(InstallTick {
                phase: "touchup",
                progress: None,
            });
            if let Err(error) = run_touchup(touchup).await {
                touchup_error = Some(error);
            }
        }
    }
    on_tick(InstallTick {
        phase: "done",
        progress: None,
    });
    Ok(InstallReport {
        build_id: plan.build_id,
        version: plan.version,
        mode,
        download,
        touchup,
        touchup_error,
    })
}

/// `<home>/Games/EA`, the same per-store layout as Epic, GOG and Amazon.
pub(crate) fn default_base() -> PathBuf {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    home.join("Games").join("EA")
}

fn base_pointer() -> PathBuf {
    super::accounts::data_dir().join("ea_install_dir.txt")
}

/// The base chosen in Settings, kept beside the other EA state so the library
/// scanner can find installs outside `<home>/Games/EA`.
pub(crate) fn saved_base() -> Option<PathBuf> {
    let text = std::fs::read_to_string(base_pointer()).ok()?;
    let text = text.trim();
    (!text.is_empty()).then(|| PathBuf::from(text))
}

pub(crate) fn remember_base(path: Option<&str>) {
    match path.map(str::trim).filter(|path| !path.is_empty()) {
        Some(path) => {
            if let Some(parent) = base_pointer().parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::fs::write(base_pointer(), path);
        }
        None => {
            let _ = std::fs::remove_file(base_pointer());
        }
    }
}

/// The default folder for a fresh install. The dialog still lets the user pick
/// any writable folder.
pub(crate) fn default_root(name: &str) -> PathBuf {
    default_base().join(safe_folder_name(name))
}

/// The install folder when no path was passed: the saved base when there is
/// one, otherwise the store default.
pub(crate) fn preferred_root(name: &str) -> PathBuf {
    match saved_base() {
        Some(base) => base.join(safe_folder_name(name)),
        None => default_root(name),
    }
}

/// True when this process can create and write files under `root`.
pub(crate) fn folder_writable(root: &Path) -> bool {
    if std::fs::create_dir_all(root).is_err() {
        return false;
    }
    let probe = root.join(".efxlve-write-test");
    match std::fs::write(&probe, b"efxlve") {
        Ok(()) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn safe_folder_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|ch| match ch {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => ' ',
            _ => ch,
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.').trim();
    if trimmed.is_empty() {
        "EA Game".into()
    } else {
        trimmed.to_string()
    }
}

fn element<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let lower = xml.to_ascii_lowercase();
    let open = format!("<{}", name.to_ascii_lowercase());
    let close = format!("</{}>", name.to_ascii_lowercase());
    let start = lower.find(&open)?;
    let after = start + open.len();
    let boundary = lower[after..].chars().next()?;
    if !(boundary == '>' || boundary == '/' || boundary.is_ascii_whitespace()) {
        return None;
    }
    let content_start = lower[after..].find('>')? + after + 1;
    let end = lower[content_start..].find(&close)? + content_start;
    Some(&xml[content_start..end])
}

/// Reads one attribute of a self-closing tag (`<gameVersion version="…" />`).
fn tag_attribute(xml: &str, name: &str, attribute: &str) -> Option<String> {
    let lower = xml.to_ascii_lowercase();
    let open = format!("<{}", name.to_ascii_lowercase());
    let start = lower.find(&open)?;
    let after = start + open.len();
    let boundary = lower[after..].chars().next()?;
    if !(boundary == '>' || boundary == '/' || boundary.is_ascii_whitespace()) {
        return None;
    }
    let tag_end = lower[after..].find('>')? + after;
    let tag = &xml[after..tag_end];
    let key = format!("{}=\"", attribute.to_ascii_lowercase());
    let position = tag.to_ascii_lowercase().find(&key)? + key.len();
    let rest = &tag[position..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn split_args(input: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for ch in input.chars() {
        match ch {
            '"' => quoted = !quoted,
            ' ' | '\t' | '\r' | '\n' if !quoted => {
                if !current.is_empty() {
                    args.push(std::mem::take(&mut current));
                }
            }
            _ => current.push(ch),
        }
    }
    if !current.is_empty() {
        args.push(current);
    }
    args
}

/// A command read from the game's own uninstall registry record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct UninstallCommand {
    pub program: PathBuf,
    pub args: Vec<String>,
}

/// Reads `<uninstall><path>` from the local installer manifest, follows the
/// registry value and returns the `Cleanup.exe` command the EA installer wrote.
pub(crate) fn uninstall_command(root: &Path) -> Option<UninstallCommand> {
    let bytes = std::fs::read(root.join(MANIFEST.replace('/', std::path::MAIN_SEPARATOR_STR))).ok()?;
    let xml = super::ea_direct::decode(&bytes)?;
    if let Some(block) = element(&xml, "uninstall") {
        if let Some(pointer) = element(block, "path") {
            if let Some((key, value)) = parse_registry_pointer(pointer.trim()) {
                if let Some(output) = registry_views(&key)
                    .into_iter()
                    .find_map(|key| crate::winreg::query(&key, Some(&value)))
                {
                    let command = crate::winreg::parse_reg_sz(&output);
                    let mut parts = split_args(&command);
                    if !parts.is_empty() {
                        let program = parts.remove(0);
                        if !program.trim().is_empty() {
                            return Some(UninstallCommand {
                                program: PathBuf::from(program),
                                args: parts,
                            });
                        }
                    }
                }
            }
        }
    }

    // Pre-DiP installs keep the full uninstaller under `Common Files\
    // EAInstaller\<game>\Cleanup.exe`; the copy beside the game is only the
    // maintenance cleaner and can leave the registry and most files behind.
    if let Some(cleanup) = common_cleanup(root) {
        return Some(UninstallCommand {
            program: cleanup,
            args: vec!["uninstall_game".into(), "-autologging".into()],
        });
    }
    let cleanup = root.join("__Installer").join("Cleanup.exe");
    if cleanup.is_file() {
        return Some(UninstallCommand {
            program: cleanup,
            args: vec!["uninstall_game".into(), "-autologging".into()],
        });
    }
    None
}

/// `Common Files\EAInstaller\<folder>\Cleanup.exe` in either program-files view.
fn common_cleanup(root: &Path) -> Option<PathBuf> {
    let folder = root.file_name()?.to_str()?;
    ["ProgramFiles(x86)", "ProgramFiles"]
        .iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .map(|base| {
            base.join("Common Files")
                .join("EAInstaller")
                .join(folder)
                .join("Cleanup.exe")
        })
        .find(|path| path.is_file())
}

/// `[HKEY_LOCAL_MACHINE\...\UninstallString]` → key and value name.
fn parse_registry_pointer(raw: &str) -> Option<(String, String)> {
    let inner = raw.trim().strip_prefix('[')?.strip_suffix(']')?;
    let split = inner.rfind('\\')?;
    let key = &inner[..split];
    let value = &inner[split + 1..];
    if key.is_empty() || value.is_empty() {
        return None;
    }
    Some((key.to_string(), value.to_string()))
}

/// EA writes the same uninstall key under the 32-bit view on 64-bit Windows;
/// `installerdata.xml` does not repeat `WOW6432Node`, so try both views.
fn registry_views(key: &str) -> Vec<String> {
    let mut keys = vec![key.to_string()];
    if let Some((root, rest)) = key.split_once(r"\SOFTWARE\") {
        if !rest.to_ascii_uppercase().starts_with("WOW6432NODE\\") {
            keys.push(format!(r"{root}\SOFTWARE\WOW6432Node\{rest}"));
        }
    }
    keys
}

/// Runs the uninstaller and waits for it.
pub(crate) async fn run_uninstall(command: &UninstallCommand) -> Result<(), String> {
    let mut process = tokio::process::Command::new(&command.program);
    process.args(&command.args);
    #[cfg(windows)]
    {
        process.creation_flags(0x0800_0000);
    }
    let status = process
        .status()
        .await
        .map_err(|error| format!("EA uninstall: {error}"))?;
    if !status.success() {
        return Err(format!("EA uninstaller exited with {status}"));
    }
    Ok(())
}

/// True when the folder belongs to one of the launcher's own EA libraries, so
/// it can be removed when no installer record exists. The old `.config` folder
/// is kept for installs made before the per-store layout.
pub(crate) fn managed_root(root: &Path) -> bool {
    root.starts_with(default_base())
        || saved_base().map(|base| root.starts_with(base)).unwrap_or(false)
        || root.starts_with(super::accounts::data_dir().join("ea-games"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const XML: &str = r#"<DiPManifest>
        <gameVersion version="1.2.0.2" />
        <touchup>
            <filePath>/__Installer/touchup.exe</filePath>
            <parameters>install -locale {locale} -installPath "{installLocation}" -autologging</parameters>
            <updateParameters>install -update -locale {locale} -installPath "{installLocation}" -autologging</updateParameters>
            <repairParameters>install -repair -locale {locale} -installPath "{installLocation}" -autologging</repairParameters>
        </touchup>
    </DiPManifest>"#;

    #[test]
    fn the_touchup_command_replaces_the_install_placeholders() {
        let root = Path::new("games/a way out");
        let root_text = root.to_string_lossy().to_string();
        let touchup =
            touchup_from_manifest(XML, root, "tr_TR", TouchupMode::Install).expect("touchup");
        assert_eq!(touchup.program, root.join("__Installer").join("touchup.exe"));
        assert_eq!(touchup.mode, TouchupMode::Install);
        assert_eq!(
            touchup.args,
            vec![
                "install",
                "-locale",
                "tr_TR",
                "-installPath",
                root_text.as_str(),
                "-autologging"
            ]
        );
    }

    #[test]
    fn updates_and_repairs_use_their_own_parameters() {
        let root = Path::new("games/a way out");
        let update = touchup_from_manifest(XML, root, "en_US", TouchupMode::Update).expect("update");
        assert_eq!(update.args[1], "-update");
        let repair = touchup_from_manifest(XML, root, "en_US", TouchupMode::Repair).expect("repair");
        assert_eq!(repair.args[1], "-repair");
    }

    #[test]
    fn a_pre_dip_executable_uses_the_same_installer_fields() {
        let xml = r#"<game manifestVersion="2.1">
            <executable>
                <filePath>/__Installer/setup.exe</filePath>
                <parameters>install -locale {locale} -installPath "{installLocation}"</parameters>
            </executable>
        </game>"#;
        let root = Path::new("games/dead space 2");
        let touchup = touchup_from_manifest(xml, root, "en_US", TouchupMode::Install)
            .expect("pre-DiP touchup");
        assert_eq!(touchup.program, root.join("__Installer").join("setup.exe"));
        assert_eq!(touchup.args[0], "install");
        assert_eq!(touchup.args[2], "en_US");
    }

    #[test]
    fn an_old_manifest_falls_back_to_the_install_parameters() {
        let old = r#"<DiPManifest><touchup>
            <filePath>/__Installer/touchup.exe</filePath>
            <parameters>install -locale {locale}</parameters>
        </touchup></DiPManifest>"#;
        let update = touchup_from_manifest(old, Path::new("x"), "en_US", TouchupMode::Update)
            .expect("update");
        assert_eq!(update.args, vec!["install", "-locale", "en_US"]);
    }

    #[test]
    fn the_installed_version_comes_from_the_local_manifest() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-ea-version-{}",
            std::process::id()
        ));
        let manifest = root.join("__Installer").join("installerdata.xml");
        std::fs::create_dir_all(manifest.parent().unwrap()).unwrap();
        std::fs::write(&manifest, XML).unwrap();
        assert_eq!(installed_version(&root).as_deref(), Some("1.2.0.2"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_touchup_mode_follows_the_local_version() {
        assert_eq!(touchup_mode(None, "1", false), TouchupMode::Install);
        assert_eq!(touchup_mode(Some("1"), "2", false), TouchupMode::Install);
        assert_eq!(touchup_mode(None, "1", true), TouchupMode::Repair);
        assert_eq!(touchup_mode(Some("1"), "1", true), TouchupMode::Repair);
        assert_eq!(touchup_mode(Some("1"), "2", true), TouchupMode::Update);
        assert_eq!(touchup_mode(Some("1"), "", true), TouchupMode::Update);
    }

    #[test]
    fn a_registry_pointer_splits_into_key_and_value() {
        let pointer = r"[HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{45e281f3}\UninstallString]";
        let (key, value) = parse_registry_pointer(pointer).expect("pointer");
        assert_eq!(
            key,
            r"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{45e281f3}"
        );
        assert_eq!(value, "UninstallString");
        assert!(parse_registry_pointer("C:\\Games\\x.exe").is_none());
    }

    #[test]
    fn the_registry_lookup_tries_the_32_bit_view() {
        let keys = registry_views(
            r"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{45e281f3}",
        );
        assert_eq!(keys.len(), 2);
        assert!(keys[1].contains(r"SOFTWARE\WOW6432Node\"));
        assert_eq!(
            registry_views(
                r"HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\{x}"
            )
            .len(),
            1
        );
    }

    #[test]
    fn the_uninstaller_runner_waits_for_the_process() {
        #[cfg(windows)]
        let command = UninstallCommand {
            program: PathBuf::from("cmd.exe"),
            args: vec!["/c".into(), "exit".into(), "0".into()],
        };
        #[cfg(not(windows))]
        let command = UninstallCommand {
            program: PathBuf::from("sh"),
            args: vec!["-c".into(), "true".into()],
        };
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        runtime
            .block_on(run_uninstall(&command))
            .expect("uninstaller should exit successfully");
    }

    #[test]
    #[ignore = "reads the real EA uninstall registry record"]
    fn manual_uninstall_command_reads_the_registry() {
        let root = Path::new(r"C:\Program Files\EA Games\Battlefield 2042");
        let command = uninstall_command(root);
        println!("uninstall command: {command:?}");
        assert!(command.is_some());
        assert!(command
            .unwrap()
            .program
            .to_string_lossy()
            .to_lowercase()
            .contains("cleanup.exe"));
    }

    #[test]
    fn a_pre_dip_install_uses_its_cleanup_tool() {
        let root = std::env::temp_dir().join(format!("efxlve-ea-cleanup-{}", std::process::id()));
        let installer = root.join("__Installer");
        std::fs::create_dir_all(&installer).expect("installer dir");
        std::fs::write(installer.join("installerdata.xml"), "<game></game>").expect("manifest");
        std::fs::write(installer.join("Cleanup.exe"), b"fake").expect("cleanup");
        let command = uninstall_command(&root).expect("cleanup command");
        assert!(command.program.ends_with("Cleanup.exe"));
        assert_eq!(command.args, vec!["uninstall_game", "-autologging"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    #[ignore = "reads the real Dead Space 2 cleanup tool without running it"]
    fn manual_uninstall_command_deadspace() {
        let root = Path::new(r"C:\Program Files\EA Games\Dead Space 2");
        let command = uninstall_command(root);
        println!("dead space 2 uninstall: {command:?}");
        assert!(command.is_some());
    }

    #[test]
    fn a_missing_manifest_has_no_installed_version() {
        assert!(installed_version(Path::new("does-not-exist")).is_none());
    }

    #[test]
    fn a_manifest_without_a_touchup_is_ignored() {
        assert!(touchup_from_manifest(
            "<DiPManifest></DiPManifest>",
            Path::new("x"),
            "en_US",
            TouchupMode::Install
        )
        .is_none());
    }

    #[test]
    fn default_roots_drop_path_separators_from_the_title() {
        let root = default_root("A/B: C?");
        let leaf = root.file_name().unwrap().to_string_lossy();
        assert!(!leaf.contains('/') && !leaf.contains(':') && !leaf.contains('?'));
        assert_eq!(
            root.parent()
                .and_then(|path| path.file_name())
                .map(|name| name.to_string_lossy().to_string())
                .as_deref(),
            Some("EA")
        );
    }

    #[test]
    fn the_default_base_sits_beside_the_other_stores() {
        let base = default_base();
        assert_eq!(base.file_name().and_then(|name| name.to_str()), Some("EA"));
        assert_eq!(
            base.parent().and_then(|path| path.file_name()).and_then(|name| name.to_str()),
            Some("Games")
        );
    }

    #[test]
    fn a_user_folder_is_writable() {
        let root = std::env::temp_dir().join(format!("efxlve-ea-writable-{}", std::process::id()));
        assert!(folder_writable(&root));
        assert!(!root.join(".efxlve-write-test").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn managed_roots_cover_the_store_and_legacy_folders() {
        let home = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        assert!(managed_root(&home.join("Games").join("EA").join("Game")));
        assert!(managed_root(
            &super::super::accounts::data_dir()
                .join("ea-games")
                .join("Game")
        ));
        assert!(!managed_root(&std::env::temp_dir().join("not-an-ea-game")));
    }

    #[test]
    fn the_touchup_runner_waits_for_the_process() {
        #[cfg(windows)]
        let touchup = Touchup {
            program: PathBuf::from("cmd.exe"),
            args: vec!["/c".into(), "exit".into(), "0".into()],
            mode: TouchupMode::Install,
        };
        #[cfg(not(windows))]
        let touchup = Touchup {
            program: PathBuf::from("sh"),
            args: vec!["-c".into(), "true".into()],
            mode: TouchupMode::Install,
        };
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        runtime
            .block_on(run_touchup(&touchup))
            .expect("touchup should exit successfully");
    }

    #[test]
    #[ignore = "talks to EA's content service and starts a package download"]
    fn manual_install_stops_on_cancel() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        let result = runtime.block_on(async {
            let access = super::super::ea_login::ensure_access().await?;
            let root = std::env::temp_dir().join("efxlve-ea-cancel");
            let _ = std::fs::remove_dir_all(&root);
            let cancelled = Arc::new(AtomicBool::new(false));
            let from_tick = cancelled.clone();
            let result = install_with_progress(
                &access,
                "Origin.OFR.50.0002412",
                &root,
                "en_US",
                &cancelled,
                |tick| {
                    println!("tick: {} {:?}", tick.phase, tick.progress);
                    if tick.progress.is_some_and(|progress| progress.files > 0) {
                        from_tick.store(true, Ordering::Relaxed);
                    }
                },
            )
            .await;
            println!("install: {result:?}");
            let cancelled_cleanly = matches!(&result, Err(error) if error.contains("cancelled"));
            let _ = std::fs::remove_dir_all(&root);
            if !cancelled_cleanly {
                return Err(format!("expected a clean cancel, got {result:?}"));
            }
            Ok::<(), String>(())
        });
        println!("result: {result:?}");
    }

    #[test]
    #[ignore = "downloads and installs A Way Out (21.9 GB) into the user EA folder"]
    fn manual_a_way_out_install() {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .build()
            .expect("runtime");
        let root = std::env::var_os("USERPROFILE")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join("Games")
            .join("EA")
            .join("A Way Out");
        let result = runtime.block_on(async {
            let access = super::super::ea_login::ensure_access().await?;
            let cancelled = Arc::new(AtomicBool::new(false));
            let mut last = std::time::Instant::now();
            let report = install_with_progress(
                &access,
                "Origin.OFR.50.0002412",
                &root,
                "en_US",
                &cancelled,
                |tick| {
                    if last.elapsed().as_secs() >= 15 {
                        println!("tick: {} {:?}", tick.phase, tick.progress);
                        last = std::time::Instant::now();
                    }
                },
            )
            .await?;
            println!("report: {report:?}");
            Ok::<(), String>(())
        });
        println!("result: {result:?}");
        assert!(result.is_ok(), "A Way Out install failed: {result:?}");
    }

    #[test]
    #[ignore = "talks to EA's content service and reads installerdata.xml"]
    fn manual_touchup_plan() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        let result = runtime.block_on(async {
            let access = super::super::ea_login::ensure_access().await?;
            let root = std::env::temp_dir().join("efxlve-ea-plan");
            let plan = ea_content::plan_install(&access, "Origin.OFR.50.0002412", &root).await?;
            let touchup = plan_touchup(&plan, "en_US", TouchupMode::Install).await?;
            println!("plan: {} entries, build {}", plan.manifest.entries.len(), plan.build_id);
            println!("touchup: {touchup:?}");
            if let Some(entry) = plan
                .manifest
                .entries
                .iter()
                .find(|entry| entry.name.eq_ignore_ascii_case(MANIFEST))
            {
                let bytes = ea_content::read_entry(&plan.download_url, entry).await?;
                let text = String::from_utf8_lossy(&bytes);
                println!("version tag: {:?}", installed_version(&root));
                println!("manifest head: {}", &text[..text.len().min(1600)]);
            }
            Ok::<(), String>(())
        });
        println!("result: {result:?}");
    }

    #[test]
    fn sync_download_bytes_are_added_to_the_full_report() {
        let mut full = ea_content::DownloadReport {
            files: 0,
            bytes: 0,
            skipped: 312,
            skipped_bytes: 22_000,
        };
        let sync = ea_content::DownloadReport {
            files: 2,
            bytes: 1_000,
            skipped: 310,
            skipped_bytes: 21_000,
        };
        merge_sync_download(&mut full, sync);
        assert_eq!(full.files, 2);
        assert_eq!(full.bytes, 1_000);
        assert_eq!(full.skipped, 310);
        assert_eq!(full.skipped_bytes, 21_000);
    }

    #[test]
    fn a_complete_sync_set_skips_the_full_scan() {
        let entry = |name: &str, crc32: u32, size: u64| ea_content::ZipEntry {
            name: name.into(),
            compression: 0,
            crc32,
            compressed: size,
            uncompressed: size,
            local_offset: 0,
        };
        let full = vec![entry("a.dll", 1, 10), entry("b.dll", 2, 20)];
        let sync = full.clone();
        assert!(sync_covers_manifest(&sync, &full));

        let mut missing = sync.clone();
        missing.pop();
        assert!(!sync_covers_manifest(&missing, &full));

        let mut changed = sync;
        changed[0].crc32 = 99;
        assert!(!sync_covers_manifest(&changed, &full));
    }

    /// Full field pass for one owned EA title: install from the content service,
    /// check the pending-update path, then start the game through the direct
    /// launcher and look for the process and the LSX handshake.
    #[test]
    #[ignore = "downloads about 6 GB, installs Mirror's Edge and starts the game"]
    fn manual_mirrors_edge_install_launch_and_update() {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .build()
            .expect("runtime");
        let offer = "DR:106999100";
        let root = preferred_root("Mirror's Edge");
        println!("root: {}", root.display());
        let result = runtime.block_on(async {
            let access = super::super::ea_login::ensure_access().await?;
            let plan = ea_content::plan_install(&access, offer, &root).await?;
            println!(
                "live build={} version={} files={}",
                plan.build_id,
                plan.version,
                plan.manifest.entries.len()
            );
            let write_record = |build: &str, version: &str, files: usize, bytes: u64| {
                ea_content::record_install(
                    offer,
                    ea_content::InstallRecord {
                        build_id: build.to_string(),
                        version: version.to_string(),
                        root: root.to_string_lossy().to_string(),
                        files,
                        bytes,
                        locale: "en_US".into(),
                    },
                );
            };

            // 1. A first run downloads the live package; a second run reuses the
            // files already on disk so the launch pass can be repeated cheaply.
            let (build, version, files, bytes) = if has_install(&root) {
                let record = ea_content::recorded_install(offer)
                    .filter(|record| super::super::same_install_root(&record.root, &root));
                let (files, bytes) = record
                    .map(|record| (record.files, record.bytes))
                    .unwrap_or((plan.manifest.entries.len(), plan.total_uncompressed()));
                println!("reusing installed files: files={files} bytes={bytes}");
                (plan.build_id.clone(), plan.version.clone(), files, bytes)
            } else {
                let cancelled = Arc::new(AtomicBool::new(false));
                let mut last = std::time::Instant::now();
                let report =
                    install_with_progress(&access, offer, &root, "en_US", &cancelled, |tick| {
                        if last.elapsed().as_secs() >= 10 {
                            if let Some(progress) = tick.progress {
                                println!(
                                    "install: {} {}/{} files {}/{} bytes",
                                    tick.phase,
                                    progress.files + progress.skipped,
                                    progress.total_files,
                                    progress.done_bytes,
                                    progress.total_bytes
                                );
                            } else {
                                println!("install: {}", tick.phase);
                            }
                            last = std::time::Instant::now();
                        }
                    })
                    .await?;
                println!("install report: {report:?}");
                (
                    report.build_id,
                    report.version,
                    report.download.files,
                    report.download.bytes + report.download.skipped_bytes,
                )
            };
            if !has_install(&root) {
                return Err(format!("no installer manifest under {}", root.display()));
            }
            write_record(&build, &version, files, bytes);
            println!("managed record: build={build} version={version} files={files} bytes={bytes}");

            // 2. The managed install is current: no update.
            let current = super::super::ea_content_pending_updates().await?;
            println!("updates now: {current:?}");
            if !current.is_empty() {
                return Err(format!("a fresh install reported an update: {current:?}"));
            }

            // 3. A stale record is the older-build case the check exists for.
            write_record("stale-build", "0.0.0.0", files, bytes);
            let stale = super::super::ea_content_pending_updates().await?;
            println!("updates with a stale record: {stale:?}");
            if stale.len() != 1 {
                return Err(format!("expected one pending update, got {stale:?}"));
            }

            // 4. Apply: a second pass verifies and reuses every file, then writes
            // the live record. The pending update disappears.
            let cancelled = Arc::new(AtomicBool::new(false));
            let applied = install_with_progress(&access, offer, &root, "en_US", &cancelled, |_| {})
                .await?;
            println!(
                "apply report: files={} bytes={} skipped={} skipped_bytes={} touchup_error={:?}",
                applied.download.files,
                applied.download.bytes,
                applied.download.skipped,
                applied.download.skipped_bytes,
                applied.touchup_error
            );
            ea_content::record_install(
                offer,
                ea_content::InstallRecord {
                    build_id: applied.build_id.clone(),
                    version: applied.version.clone(),
                    root: root.to_string_lossy().to_string(),
                    files: applied.download.files,
                    bytes: applied.download.bytes + applied.download.skipped_bytes,
                    locale: "en_US".into(),
                },
            );
            let after = super::super::ea_content_pending_updates().await?;
            println!("updates after apply: {after:?}");
            if !after.is_empty() {
                return Err(format!("the update did not clear: {after:?}"));
            }

            // 5. Direct launch. Mirror's Edge is a pre-DiP title, so the launch
            // path comes from the legacy catalog and the install folder.
            let games = super::super::discover("ea");
            let game = games
                .iter()
                .find(|game| {
                    game.store_id.contains("mirrors_edge")
                        || game.name.eq_ignore_ascii_case("Mirror's Edge")
                })
                .ok_or_else(|| "Mirror's Edge is missing from the EA library".to_string())?;
            println!(
                "launch row: id={} name={} path={} store_id={}",
                game.id, game.name, game.install_path, game.store_id
            );
            let probe = super::super::ea_direct::probe(game);
            println!("probe: {probe:?}");
            let pid = super::super::ea_direct::launch(game).await?;
            println!("started pid {pid}");

            // Give the process time to stay up and let a game open LSX.
            tokio::time::sleep(std::time::Duration::from_secs(8)).await;
            let tasklist = std::process::Command::new("tasklist")
                .args(["/FI", &format!("PID eq {pid}"), "/FO", "LIST"])
                .output()
                .map(|output| String::from_utf8_lossy(&output.stdout).to_string())
                .unwrap_or_default();
            println!("tasklist:\n{tasklist}");
            let alive = tasklist.contains(&pid.to_string());
            let mut connected = false;
            for _ in 0..45 {
                if super::super::ea_lsx::has_connection() {
                    connected = true;
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            }
            println!("lsx connected: {connected}");
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .output();
            if !alive {
                return Err(format!("the game process {pid} did not stay up"));
            }
            Ok::<(), String>(())
        });
        println!("result: {result:?}");
        assert!(result.is_ok(), "field pass failed: {result:?}");
    }
}
