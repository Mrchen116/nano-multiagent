//! Windows WebView2 retired profile directory cleanup with brief retries and cold-start persistence.

use crate::sidebar_state::SidebarStore;
use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use uuid::Uuid;

/// Retry deleting retired Windows WebView2 profile directories after `wv.close()`, leaving any
/// still-locked UUIDs persisted in `pending_cleanup_uuids` for the next cold startup sweep.
pub(crate) fn cleanup_retired_profiles(
    store: Arc<Mutex<SidebarStore>>,
    retired_uuids: Vec<Uuid>,
    run_in_background: bool,
) {
    if retired_uuids.is_empty() {
        return;
    }
    let dirs: Vec<_> = {
        let guard = store.lock().unwrap();
        retired_uuids
            .iter()
            .map(|u| guard.profile_dir_for_uuid(*u))
            .collect()
    };
    let sweep = move || {
        let delays: &[u64] = if run_in_background {
            &[100, 250, 500, 1000, 2000]
        } else {
            &[0, 25, 50]
        };
        let mut remaining = dirs;
        for &delay_ms in delays {
            if delay_ms > 0 {
                std::thread::sleep(Duration::from_millis(delay_ms));
            }
            remaining.retain(|dir| dir.exists() && fs::remove_dir_all(dir).is_err());
            if remaining.is_empty() {
                break;
            }
        }
        store.lock().unwrap().prune_cleaned_pending_uuids();
    };
    if run_in_background {
        std::thread::spawn(sweep);
    } else {
        sweep();
    }
}
