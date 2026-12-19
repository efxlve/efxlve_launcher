//! Epic download, uninstall, and launch.
//!
//! Callers still use `legendary::transfers::epic_install_game` and
//! `EpicDlState`. Each file owns one job:
//!
//! | File | Owns |
//! |---|---|
//! | `parse.rs` | stderr progress lines |
//! | `paths.rs` | install root and `legendary.exe` |
//! | `guard.rs` | folders that may be deleted |
//! | `queue.rs` | the one-at-a-time queue and its monitor |
//! | `tree.rs` | the install process tree and leftovers from earlier runs |
//! | `launch.rs` | start and stop a running game |
//! | `uninstall.rs` | `legendary uninstall` plus a guarded folder delete |

mod guard;
mod launch;
mod parse;
mod paths;
mod queue;
mod tree;
mod uninstall;

// guard.rs: path checks shared with the GOG download and uninstall.
pub(crate) use guard::{force_remove_dir_all, is_safe_game_dir, is_safe_install_base};

// launch.rs: epic_launch_game, epic_stop_game, stop_game_at_path, discover_game_executables, image_inside_install, refresh_main_window, game_process_pids, is_game_process_running
#[allow(unused_imports)]
pub use launch::*;

#[allow(unused_imports)]
pub use parse::{
    parse_eta,
    parse_speed,
};
#[allow(unused_imports)]
pub(crate) use parse::short_error;

// paths.rs: default_install_dir, epic_default_install_dir, epic_set_install_dir
#[allow(unused_imports)]
pub use paths::*;

// queue.rs: EpicDlState, DlProgress, DlPaused, DlQueueStatus, ResumableDownload, emit_progress_full, epic_install_game, epic_install_with_options, epic_resumable_downloads, epic_resume_pending_download, epic_cancel_download, epic_pause_download, epic_resume_download, epic_reorder_queue, epic_get_queue
#[allow(unused_imports)]
pub use queue::*;
pub(crate) use queue::{begin_exclusive, exclusive_active, stop_transfer_on_exit, transfer_active};

// tree.rs: legendary downloads die with the launcher and a boot sweep ends
// leftovers from an earlier run that still hold installed.json.lock.
pub(crate) use tree::kill_stale_transfers;

// uninstall.rs: epic_uninstall_game, plus the guarded folder delete shared with
// the Amazon and Ubisoft uninstalls.
#[allow(unused_imports)]
pub use uninstall::*;
pub(crate) use uninstall::remove_install_folder;

#[cfg(test)]
mod tests;
