//! Installed Xbox (GDK) titles, from the package registration.
//!
//! `C:\XboxGames` is not a source of truth. An uninstall leaves the folder
//! behind, and a title installed to the default `WindowsApps` location has no
//! folder there at all. The package list is what the Xbox app itself reads, and
//! it carries the family name, the install folder and the game's own
//! executable.

use std::path::{Component, Path};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::{scan, xbox_login::safe_aumid, FoundGame};

/// Short-lived copy of the installed list; the library asks several times per
/// refresh and the package walk is the slow part.
static CACHE: Mutex<Option<(Instant, Vec<FoundGame>)>> = Mutex::new(None);

/// Package family of the Store "Minecraft: Java Edition" stub. It only shows a
/// "use the Launcher to play" splash; the game starts from the Minecraft
/// Launcher package.
const MINECRAFT_JAVA_STUB_FAMILY: &str = "Microsoft.MinecraftJavaEdition_8wekyb3d8bbwe";

/// Store package families of the Minecraft Launcher that starts Java Edition.
const MINECRAFT_LAUNCHER_FAMILIES: &[&str] = &[
    "Microsoft.MinecraftLauncher_8wekyb3d8bbwe",
    "Microsoft.4297127D64EC6_8wekyb3d8bbwe",
];

/// One registered package, free of WinRT types so the conversion stays testable.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct PackageRow {
    /// `Package.id.FamilyName`, the identifier the account list keys on.
    pub family: String,
    /// `Package.id.Name`, for example `HelloGames.NoMansSky`.
    pub identity: String,
    /// `Package.DisplayName`; empty when the package does not answer.
    pub display: String,
    pub install_path: String,
    /// `AppxManifest.xml`, empty when unreadable.
    pub manifest: String,
    /// `MicrosoftGame.config`, present only on GDK titles.
    pub game_config: String,
}

/// Installed titles, cached for a short window: one library refresh asks each
/// store for its games several times in a row.
pub(crate) fn installed_games() -> Vec<FoundGame> {
    const TTL: Duration = Duration::from_secs(20);

    if let Ok(mut guard) = CACHE.lock() {
        if let Some((at, games)) = guard.as_ref() {
            if at.elapsed() < TTL {
                return games.clone();
            }
        }
        let started = Instant::now();
        let games = games_from_rows(&enumerate());
        crate::perf::write_line_global(&format!(
            "{:>6} ms  rust:companion/xbox_packages",
            started.elapsed().as_millis()
        ));
        *guard = Some((Instant::now(), games.clone()));
        return games;
    }
    games_from_rows(&enumerate())
}

/// Drops the cached list after a deploy the launcher itself started, so the
/// next library paint does not show the old install state.
pub(crate) fn invalidate() {
    if let Ok(mut guard) = CACHE.lock() {
        *guard = None;
    }
}

/// Library rows for the packages that are GDK titles.
pub(crate) fn games_from_rows(rows: &[PackageRow]) -> Vec<FoundGame> {
    let mut games: Vec<FoundGame> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for row in rows {
        if row.family.is_empty() || row.game_config.trim().is_empty() {
            continue;
        }
        if !seen.insert(row.family.to_ascii_lowercase()) {
            continue;
        }
        let app = app_id(&row.manifest).unwrap_or_default();
        let aumid = aumid_for(&row.family, &app);
        let name = scan::xbox_display_name(&row.game_config)
            .or_else(|| non_empty(&row.display))
            .unwrap_or_else(|| row.identity.clone());
        // Helper components are not games. Launcher packages stay: the
        // Minecraft Launcher registers as a GDK title and belongs in the
        // library as an installed, launchable row.
        if name.is_empty() || scan::is_component_row(&name.to_lowercase()) {
            continue;
        }
        // The package's own executable starts the game directly. A new Xbox
        // app build takes an AUMID activation as "show me this game's page",
        // so the executable is the launch route; packages whose config names
        // no executable keep the identity fallback.
        let launch_exe = config_executable(&row.game_config)
            .map(|name| exe_under(&row.install_path, &name))
            .unwrap_or_default();
        games.push(FoundGame {
            store: "xbox".into(),
            // The family name is what the account list, playtime and
            // achievements key on, so an installed row and an owned row are the
            // same game without comparing titles.
            id: row.family.clone(),
            name,
            install_path: row.install_path.clone(),
            installed: true,
            store_id: scan::xml_text(&row.game_config, "StoreId").unwrap_or_default(),
            launch_exe,
            launch_uri: if aumid.is_empty() {
                String::new()
            } else {
                format!("aumid:{aumid}")
            },
            install_uri: String::new(),
            uninstall_uri: String::new(),
            cover_url: String::new(),
            hero_url: String::new(),
            description: String::new(),
        });
    }
    games.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    games
}

/// `Id` of the first `<Application>` in the package manifest.
fn app_id(manifest: &str) -> Option<String> {
    let rest = manifest.split("<Application ").nth(1)?;
    let tag = rest.split(['/', '>']).next()?;
    scan::xml_attr(tag, "Id")
}

/// `Name` of the game's `<Executable>` in `MicrosoftGame.config`. Handles
/// multiline tags and prefers `Id="Game"` when multiple executables exist.
fn config_executable(config: &str) -> Option<String> {
    let mut first: Option<String> = None;
    let mut rest = config;
    while let Some(pos) = rest.find("<Executable") {
        rest = &rest[pos + "<Executable".len()..];
        let Some(next_ch) = rest.chars().next() else {
            break;
        };
        if !next_ch.is_ascii_whitespace() {
            continue;
        }
        let Some(tag_end) = rest.find('>') else {
            break;
        };
        let tag = &rest[..tag_end];
        rest = &rest[tag_end..];
        if let Some(name) = scan::xml_attr(tag, "Name") {
            let is_game = scan::xml_attr(tag, "Id")
                .map(|id| id.eq_ignore_ascii_case("game"))
                .unwrap_or(false);
            if is_game {
                return Some(name);
            }
            if first.is_none() {
                first = Some(name);
            }
        }
    }
    first
}

/// The configured executable when it resolves to a real file inside the
/// package folder. A relative path only: an absolute name or a `..` step would
/// leave the game behind.
fn exe_under(install_path: &str, relative: &str) -> String {
    if install_path.is_empty() || relative.is_empty() {
        return String::new();
    }
    // The config writes Windows paths, so a forward slash is a separator too.
    let relative = relative.replace('/', "\\");
    let relative = Path::new(&relative);
    if !relative
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
    {
        return String::new();
    }
    let path = Path::new(install_path).join(relative);
    if path.is_file() {
        path.to_string_lossy().to_string()
    } else {
        String::new()
    }
}

fn aumid_for(family: &str, app: &str) -> String {
    if family.is_empty() || app.is_empty() {
        return String::new();
    }
    let aumid = format!("{family}!{app}");
    if safe_aumid(&aumid) {
        aumid
    } else {
        String::new()
    }
}

fn non_empty(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// A package manager on the calling thread, with the apartment it needs. The
/// blocking pool hands out plain threads, and a second call on a thread that
/// already has one returns S_FALSE.
#[cfg(windows)]
pub(crate) fn manager() -> Option<windows::Management::Deployment::PackageManager> {
    unsafe {
        let _ = windows::Win32::System::Com::CoInitializeEx(
            None,
            windows::Win32::System::Com::COINIT_MULTITHREADED,
        );
    }
    windows::Management::Deployment::PackageManager::new().ok()
}

/// The registration of one family name for the signed-in user, when it exists.
#[cfg(windows)]
pub(crate) fn package_for_family(family: &str) -> Option<windows::ApplicationModel::Package> {
    let manager = manager()?;
    // `FindPackages` reports every user and needs elevation; the empty SID asks
    // the same question for the signed-in user, which is the library's scope.
    let list = manager
        .FindPackagesByUserSecurityIdPackageFamilyName(
            &windows::core::HSTRING::from(""),
            &windows::core::HSTRING::from(family),
        )
        .ok()?;
    let iterator = list.First().ok()?;
    if !iterator.HasCurrent().unwrap_or(false) {
        return None;
    }
    iterator.Current().ok()
}

/// True once the Store has registered the package. Deployment does not publish
/// a package before it is installed, so this is also the finish line.
pub(crate) fn is_installed(family: &str) -> bool {
    #[cfg(windows)]
    {
        return package_for_family(family).is_some();
    }
    #[cfg(not(windows))]
    {
        let _ = family;
        false
    }
}

/// True when this Xbox row is the Store "Minecraft: Java Edition" activation
/// stub rather than a playable game.
pub(crate) fn is_minecraft_java_stub(game: &FoundGame) -> bool {
    game.store == "xbox"
        && (game.id.eq_ignore_ascii_case(MINECRAFT_JAVA_STUB_FAMILY)
            || game.name.eq_ignore_ascii_case("Minecraft: Java Edition"))
}

/// True when this Xbox row is the Minecraft Launcher package that starts Java
/// Edition.
pub(crate) fn is_minecraft_launcher(game: &FoundGame) -> bool {
    game.store == "xbox"
        && (game.name.eq_ignore_ascii_case("Minecraft Launcher")
            || MINECRAFT_LAUNCHER_FAMILIES
                .iter()
                .any(|family| game.id.eq_ignore_ascii_case(family)))
}

/// Installed Minecraft Launcher row that starts Java Edition, when it is in the
/// library list.
pub(crate) fn installed_minecraft_launcher(games: &[FoundGame]) -> Option<FoundGame> {
    games
        .iter()
        .find(|game| {
            is_minecraft_launcher(game)
                && game.installed
                && (!game.launch_exe.is_empty() || !game.launch_uri.is_empty())
        })
        .cloned()
}

/// AUMID of one installed package family, read from its manifest.
pub(crate) fn installed_aumid(family: &str) -> Option<String> {
    #[cfg(windows)]
    {
        let package = package_for_family(family)?;
        let install_path = package.InstalledPath().ok()?.to_string_lossy().to_string();
        let manifest =
            std::fs::read_to_string(Path::new(&install_path).join("AppxManifest.xml")).ok()?;
        let app = app_id(&manifest)?;
        let aumid = aumid_for(family, &app);
        return (!aumid.is_empty()).then_some(aumid);
    }
    #[cfg(not(windows))]
    {
        let _ = family;
        None
    }
}

/// AUMID of the installed Minecraft Launcher package when it is not one of the
/// GDK library rows (the older Store package).
pub(crate) fn minecraft_launcher_aumid() -> Option<String> {
    MINECRAFT_LAUNCHER_FAMILIES
        .iter()
        .find_map(|family| installed_aumid(family))
}

/// `PackageFullName` of one family, the argument the deployment API removes.
pub(crate) fn full_name(family: &str) -> Option<String> {
    #[cfg(windows)]
    {
        let package = package_for_family(family)?;
        return package
            .Id()
            .ok()
            .and_then(|id| id.FullName().ok())
            .map(|text| text.to_string_lossy());
    }
    #[cfg(not(windows))]
    {
        let _ = family;
        None
    }
}

#[cfg(windows)]
fn enumerate() -> Vec<PackageRow> {
    let Some(manager) = manager() else {
        return Vec::new();
    };
    let Ok(packages) = manager.FindPackagesByUserSecurityId(&windows::core::HSTRING::from("")) else {
        return Vec::new();
    };
    let Ok(iterator) = packages.First() else {
        return Vec::new();
    };

    let mut rows = Vec::new();
    while iterator.HasCurrent().unwrap_or(false) {
        let Ok(package) = iterator.Current() else {
            break;
        };
        let _ = iterator.MoveNext();
        if package.IsFramework().unwrap_or(false) || package.IsResourcePackage().unwrap_or(false) {
            continue;
        }
        let Ok(id) = package.Id() else {
            continue;
        };
        let family = id.FamilyName().map(|text| text.to_string_lossy()).unwrap_or_default();
        if family.is_empty() {
            continue;
        }
        let install_path = package
            .InstalledPath()
            .map(|text| text.to_string_lossy())
            .unwrap_or_default();
        // Reading the config first keeps the manifest read to the handful of
        // packages that are actually games.
        let game_config =
            std::fs::read_to_string(Path::new(&install_path).join("MicrosoftGame.config"))
                .unwrap_or_default();
        if game_config.trim().is_empty() {
            continue;
        }
        let manifest =
            std::fs::read_to_string(Path::new(&install_path).join("AppxManifest.xml"))
                .unwrap_or_default();
        rows.push(PackageRow {
            family,
            identity: id.Name().map(|text| text.to_string_lossy()).unwrap_or_default(),
            display: package
                .DisplayName()
                .map(|text| text.to_string_lossy())
                .unwrap_or_default(),
            install_path,
            manifest,
            game_config,
        });
    }
    rows
}

#[cfg(not(windows))]
fn enumerate() -> Vec<PackageRow> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(manifest: &str) -> PackageRow {
        PackageRow {
            family: "HelloGames.NoMansSky_bs190hzg1sesy".into(),
            identity: "HelloGames.NoMansSky".into(),
            display: "No Man's Sky".into(),
            install_path: r"C:\Program Files\WindowsApps\HelloGames.NoMansSky".into(),
            manifest: manifest.into(),
            game_config: r#"<Game>
              <ShellVisuals DefaultDisplayName="No Man's Sky" />
              <StoreId>BQVQTL3PCH05</StoreId>
            </Game>"#
                .into(),
        }
    }

    #[test]
    fn a_gdk_package_becomes_a_library_row() {
        let games = games_from_rows(&[row(
            r#"<Package><Applications><Application Id="NoMansSky" Executable="GameLaunchHelper.exe" /></Applications></Package>"#,
        )]);
        assert_eq!(games.len(), 1);
        let game = &games[0];
        assert_eq!(game.store, "xbox");
        // The family name is the id the account list also uses.
        assert_eq!(game.id, "HelloGames.NoMansSky_bs190hzg1sesy");
        assert_eq!(game.name, "No Man's Sky");
        assert_eq!(game.store_id, "BQVQTL3PCH05");
        assert!(game.installed);
        assert_eq!(
            game.launch_uri,
            "aumid:HelloGames.NoMansSky_bs190hzg1sesy!NoMansSky"
        );
        // No file on disk in this fixture, so the identity fallback stays.
        assert!(game.launch_exe.is_empty());
    }

    #[test]
    fn a_gdk_package_launches_its_own_executable() {
        let dir = std::env::temp_dir().join(format!("efxlve-xbox-exe-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("the scratch folder should be writable");
        let exe = dir.join("Minecraft.Windows.exe");
        std::fs::write(&exe, b"stub").expect("the fixture executable should be writable");
        let mut game_row = row("<Package />");
        game_row.install_path = dir.to_string_lossy().to_string();
        game_row.game_config = r#"<Game>
          <ShellVisuals DefaultDisplayName="Minecraft for Windows" />
          <ExecutableList><Executable Name="Minecraft.Windows.exe" Id="Game" /></ExecutableList>
        </Game>"#
            .into();
        let games = games_from_rows(&[game_row]);
        assert_eq!(games[0].launch_exe, exe.to_string_lossy());
        // The identity route stays as the fallback for a missing file.
        assert_eq!(games[0].launch_uri, "");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_executable_outside_the_package_is_refused() {
        let games = games_from_rows(&[{
            let mut game_row = row("<Package />");
            game_row.install_path = std::env::temp_dir().to_string_lossy().to_string();
            game_row.game_config = r#"<Game>
              <ExecutableList><Executable Name="..\calc.exe" /></ExecutableList>
            </Game>"#
                .into();
            game_row
        }]);
        assert!(games[0].launch_exe.is_empty());
    }

    #[test]
    fn config_executable_handles_multiline_tags_and_prefers_game_id() {
        let cfg = r#"<Game>
          <ExecutableList>
            <Executable
              Name="CrashReporter.exe"
              Id="Helper" />
            <Executable
              Name="Bin/GameMain.exe"
              Id="Game" />
          </ExecutableList>
        </Game>"#;
        assert_eq!(config_executable(cfg).as_deref(), Some("Bin/GameMain.exe"));
    }

    #[test]
    fn a_package_without_a_game_config_is_not_a_game() {
        let mut plain = row(r#"<Package><Applications><Application Id="App" /></Applications></Package>"#);
        plain.game_config.clear();
        assert!(games_from_rows(&[plain]).is_empty());
    }

    #[test]
    fn a_launcher_package_stays_an_installed_library_row() {
        let mut launcher = row(
            r#"<Package><Applications><Application Id="MinecraftLauncher" Executable="Minecraft.exe" /></Applications></Package>"#,
        );
        launcher.family = "Microsoft.MinecraftLauncher_8wekyb3d8bbwe".into();
        launcher.display = "Minecraft Launcher".into();
        launcher.game_config = r#"<Game>
          <ExecutableList><Executable Name="Minecraft.exe" Id="Game" /></ExecutableList>
          <ShellVisuals DefaultDisplayName="Minecraft Launcher" />
        </Game>"#
            .into();
        let games = games_from_rows(&[launcher]);
        assert_eq!(games.len(), 1);
        let game = &games[0];
        assert_eq!(game.name, "Minecraft Launcher");
        assert_eq!(game.id, "Microsoft.MinecraftLauncher_8wekyb3d8bbwe");
        assert!(game.installed);
        assert_eq!(
            game.launch_uri,
            "aumid:Microsoft.MinecraftLauncher_8wekyb3d8bbwe!MinecraftLauncher"
        );
    }

    #[test]
    fn minecraft_java_stub_resolves_to_the_installed_launcher() {
        let mut java = row(
            r#"<Package><Applications><Application Id="MinecraftJava" Executable="Minecraft.Java.exe" /></Applications></Package>"#,
        );
        java.family = MINECRAFT_JAVA_STUB_FAMILY.into();
        java.display = "Minecraft: Java Edition".into();
        java.game_config = r#"<Game>
          <ExecutableList><Executable Name="Minecraft.Java.exe" Id="Game" /></ExecutableList>
          <ShellVisuals DefaultDisplayName="Minecraft: Java Edition" />
        </Game>"#
            .into();
        let mut launcher = row(
            r#"<Package><Applications><Application Id="MinecraftLauncher" Executable="Minecraft.exe" /></Applications></Package>"#,
        );
        launcher.family = MINECRAFT_LAUNCHER_FAMILIES[0].into();
        launcher.display = "Minecraft Launcher".into();
        launcher.game_config = r#"<Game>
          <ExecutableList><Executable Name="Minecraft.exe" Id="Game" /></ExecutableList>
          <ShellVisuals DefaultDisplayName="Minecraft Launcher" />
        </Game>"#
            .into();
        let games = games_from_rows(&[java, launcher]);
        let stub = games
            .iter()
            .find(|game| is_minecraft_java_stub(game))
            .expect("the Java Edition stub should be a library row");
        assert_eq!(stub.id, MINECRAFT_JAVA_STUB_FAMILY);
        let resolved = installed_minecraft_launcher(&games).expect("the launcher row should be found");
        assert_eq!(resolved.id, MINECRAFT_LAUNCHER_FAMILIES[0]);
        assert_eq!(
            resolved.launch_uri,
            format!("aumid:{}!MinecraftLauncher", MINECRAFT_LAUNCHER_FAMILIES[0])
        );
    }

    #[test]
    fn a_missing_application_id_leaves_launch_to_the_client() {
        let games = games_from_rows(&[row("<Package />")]);
        assert_eq!(games.len(), 1);
        assert!(games[0].launch_uri.is_empty());
        assert!(games[0].launch_exe.is_empty());
    }

    #[test]
    fn a_missing_display_name_falls_back_to_the_package_name() {
        let mut unnamed = row("<Package />");
        unnamed.game_config = "<Game />".into();
        unnamed.display.clear();
        let games = games_from_rows(&[unnamed]);
        assert_eq!(games[0].name, "HelloGames.NoMansSky");
    }

    /// The WinRT enumeration is the only part that needs the machine; run it
    /// manually (`cargo test -- --ignored --nocapture`) to see the real rows.
    #[cfg(windows)]
    #[test]
    #[ignore = "reads the real package list; run manually"]
    fn installed_packages_are_gdk_titles() {
        let games = installed_games();
        assert!(!games.is_empty(), "the machine should have GDK packages");
        for game in &games {
            assert!(game.installed);
            assert!(!game.install_path.is_empty(), "{} has no folder", game.name);
            assert!(
                game.launch_uri.starts_with("aumid:") || game.launch_uri.is_empty(),
                "{} has an unexpected launch target",
                game.name
            );
            assert!(
                game.launch_exe.is_empty()
                    || Path::new(&game.launch_exe).is_file(),
                "{} has an unexpected executable",
                game.name
            );
            // The watcher and the remover both ask these of the same id.
            assert!(is_installed(&game.id), "{} is listed but not registered", game.name);
            assert!(
                full_name(&game.id).is_some_and(|full| !full.is_empty()),
                "{} has no package full name",
                game.name
            );
            println!(
                "{} | {} | {} | {} | {}",
                game.name, game.id, game.store_id, game.launch_uri, game.launch_exe
            );
        }
        assert!(!is_installed("Example.NotInstalled_0000000000000"));
    }
}
