//! Which store clients a launch found already running.
//!
//! Quitting a store client after the game exits must never close a client the
//! player opened themselves. The launch path notes whether the client was
//! running before the hand-off, and the exit watcher only closes a client the
//! launch started. A store with no note keeps the older behaviour, so a path
//! that is not instrumented still closes as it did before.

use std::collections::HashMap;
use std::sync::Mutex;

static FOUND_RUNNING: Mutex<Option<HashMap<String, bool>>> = Mutex::new(None);

/// The process images each store client runs under.
pub(crate) fn client_images(store: &str) -> &'static [&'static str] {
    match store {
        "ea" => &["EADesktop.exe"],
        "ubisoft" => &["upc.exe", "UbisoftConnect.exe"],
        "battlenet" => &["Battle.net.exe"],
        "riot" => &["RiotClientServices.exe", "RiotClient.exe"],
        "epic" => &["EpicGamesLauncher.exe"],
        "gog" => &["GalaxyClient.exe"],
        "amazon" => &["Amazon Games.exe", "AmazonGames.exe"],
        _ => &[],
    }
}

/// Whether this store's client is running right now.
pub(crate) fn client_running(store: &str) -> bool {
    let images = client_images(store);
    if images.is_empty() {
        return false;
    }
    use sysinfo::{ProcessesToUpdate, System};
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::All, true);
    system.processes().values().any(|process| {
        let name = process.name().to_string_lossy();
        images.iter().any(|image| name.eq_ignore_ascii_case(image))
    })
}

/// Remember whether this store's client was already running before the launch.
/// The newest launch wins, so a later launch is judged on its own state.
pub(crate) fn note_launch(store: &str) -> bool {
    let running = client_running(store);
    if let Ok(mut guard) = FOUND_RUNNING.lock() {
        guard
            .get_or_insert_with(HashMap::new)
            .insert(store.to_string(), running);
    }
    running
}

/// `Some(true)` when the launch started the client, `Some(false)` when it was
/// already running, `None` when no launch was noted for this store.
pub(crate) fn started_by_launch(store: &str) -> Option<bool> {
    FOUND_RUNNING
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref()?.get(store).map(|was_running| !*was_running))
}

#[cfg(test)]
mod tests {
    use super::{client_images, started_by_launch};

    #[test]
    fn every_closeable_store_names_its_images() {
        for store in ["ea", "ubisoft", "battlenet", "riot", "epic", "gog", "amazon"] {
            assert!(!client_images(store).is_empty(), "{store} has no image");
        }
        assert!(client_images("ubisoft").contains(&"upc.exe"));
        assert!(client_images("steam").is_empty());
    }

    #[test]
    fn a_store_without_a_noted_launch_is_unknown() {
        assert_eq!(started_by_launch("no-such-store"), None);
    }
}
