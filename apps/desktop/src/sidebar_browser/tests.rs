use super::*;
use std::fs;
use tempfile::TempDir;

fn make_test_manager() -> (TempDir, Arc<SidebarBrowserManager>, Arc<Mutex<SidebarStore>>) {
    let dir = TempDir::new().unwrap();
    let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
        isolated_root: Some(dir.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();
    let store = Arc::new(Mutex::new(SidebarStore::load(&paths)));
    let mgr = Arc::new(SidebarBrowserManager::new(paths, store.clone()));
    (dir, mgr, store)
}

#[test]
fn logical_bounds_with_top_inset_shifts_only_y_and_guards_invalid_offsets() {
    let b = LogicalBounds {
        x: 870.0,
        y: 74.0,
        width: 600.0,
        height: 759.0,
    };
    let shifted = b.with_top_inset(28.0);
    assert_eq!(shifted.x, 870.0);
    assert_eq!(shifted.y, 102.0);
    assert_eq!(shifted.width, 600.0);
    assert_eq!(shifted.height, 759.0);

    let unchanged = b.with_top_inset(-12.0);
    assert_eq!(unchanged.y, 74.0);
    let nan_safe = b.with_top_inset(f64::NAN);
    assert_eq!(nan_safe.y, 74.0);
}

#[test]
fn oauth_popup_classifier_distinguishes_normal_target_blank_from_login_popups() {
    let doc = Url::parse("https://v2.tauri.app/develop/").unwrap();
    assert!(!is_oauth_popup_request(&doc, false));
    assert!(is_oauth_popup_request(&doc, true));

    let google = Url::parse("https://accounts.google.com/o/oauth2/v2/auth?client_id=1").unwrap();
    assert!(is_oauth_popup_request(&google, false));

    let gh = Url::parse("https://github.com/login/oauth/authorize?client_id=1").unwrap();
    assert!(is_oauth_popup_request(&gh, false));

    let blank = Url::parse("about:blank").unwrap();
    assert!(is_oauth_popup_request(&blank, false));
}

#[test]
fn unique_path_in_dir_numbers_duplicates_and_blocks_traversal() {
    let dir = TempDir::new().unwrap();
    let (n1, p1) = unique_path_in_dir(dir.path(), "../../report.pdf").unwrap();
    assert_eq!(n1, "report.pdf");
    assert_eq!(p1, dir.path().join("report.pdf"));
    fs::write(&p1, b"first").unwrap();

    let (n2, p2) = unique_path_in_dir(dir.path(), "report.pdf").unwrap();
    assert_eq!(n2, "report (1).pdf");
    assert_eq!(p2, dir.path().join("report (1).pdf"));
}

#[test]
fn lru_eviction_prefers_oldest_non_audible_before_audible() {
    let mut map = HashMap::new();
    for (idx, (id, audible)) in [("a", true), ("b", false), ("c", false)].into_iter().enumerate() {
        map.insert(
            id.to_string(),
            LiveBrowserTab {
                tab_id: id.to_string(),
                label: format!("sidebar-web-{id}"),
                conversation_id: "c1".into(),
                storage_key: "sk".into(),
                user_id: "u1".into(),
                url: "https://example.com".into(),
                title: id.into(),
                favicon_url: None,
                creation_gen: idx as u64,
                last_used_seq: idx as u64,
                visible: false,
                is_playing_audio: audible,
                is_muted: false,
                zoom_percent: 100,
                can_go_back: false,
                can_go_forward: false,
                last_http_status: Some(200),
                last_nav_failed: false,
                visibility_gen: 0,
                last_bounds: None,
            },
        );
    }
    assert_eq!(pick_lru_eviction_candidate(&map, "c").as_deref(), Some("b"));
    map.remove("b");
    assert_eq!(pick_lru_eviction_candidate(&map, "c").as_deref(), Some("a"));
}

#[test]
fn open_external_scheme_allows_mailto_and_rejects_dangerous_schemes() {
    let dir = TempDir::new().unwrap();
    let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
        isolated_root: Some(dir.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();
    std::env::set_var("CREWDEN_SUPPRESS_OS_OPEN", "1");
    assert!(open_external_scheme_url(&paths, "mailto:test@example.com").is_ok());
    assert!(open_external_scheme_url(&paths, "file:///etc/passwd").is_err());
    assert!(open_external_scheme_url(&paths, "javascript:alert(1)").is_err());
    assert!(open_external_scheme_url(&paths, "https://example.com").is_err());
}

#[test]
fn failed_navigation_suppresses_passive_nav_state_and_retry_re_enters_loading() {
    let (_dir, mgr, store) = make_test_manager();
    let mut rx = store.lock().unwrap().subscribe_events();
    let url = Url::parse("https://unreachable.example.test/").unwrap();
    let bounds = LogicalBounds {
        x: 0.0,
        y: 0.0,
        width: 400.0,
        height: 600.0,
    };

    mgr.open_or_activate_tab("sk", "u1", "c1", "tab-fail", url.clone(), bounds, false)
        .unwrap();
    mgr.record_nav_failure(
        "tab-fail",
        "c1",
        url.to_string(),
        0,
        "页面加载失败".into(),
        false,
    );
    let failed_ev = rx.try_recv().unwrap();
    assert_eq!(failed_ev["type"], "navigation_failed");

    // Passive error-page title/history/favicon callbacks MUST NOT clear failure or emit nav_state.
    mgr.record_nav_update(
        "tab-fail",
        None,
        Some("Error Page".into()),
        None,
        None,
        Some(false),
        Some(false),
        None,
    );
    assert!(rx.try_recv().is_err(), "passive nav_state must be suppressed while failed");

    // Retrying via open_or_activate_tab clears failure and emits is_loading = true (not false).
    mgr.open_or_activate_tab("sk", "u1", "c1", "tab-fail", url, bounds, true)
        .unwrap();
    let retry_ev = rx.try_recv().unwrap();
    assert_eq!(retry_ev["type"], "nav_state");
    assert_eq!(retry_ev["is_loading"], true);

    // Rejected navigate must NOT clear last_nav_failed, whereas reload DOES clear it.
    mgr.record_nav_failure(
        "tab-fail",
        "c1",
        "https://unreachable.example.test/".into(),
        0,
        "页面加载失败".into(),
        false,
    );
    assert!(mgr.inner.lock().unwrap().live_tabs.get("tab-fail").unwrap().last_nav_failed);
    assert!(mgr
        .perform_action("tab-fail", "navigate", Some("javascript:alert(1)"), None, None, None)
        .is_err());
    assert!(
        mgr.inner.lock().unwrap().live_tabs.get("tab-fail").unwrap().last_nav_failed,
        "rejected navigate must not clear last_nav_failed"
    );
    mgr.perform_action("tab-fail", "reload", None, None, None, None)
        .unwrap();
    assert!(
        !mgr.inner.lock().unwrap().live_tabs.get("tab-fail").unwrap().last_nav_failed,
        "reload on failed tab must clear last_nav_failed"
    );
}

#[test]
fn rollback_pending_tab_removes_failed_entry_without_clobbering_newer_seq() {
    let (_dir, mgr, _store) = make_test_manager();
    let url = Url::parse("https://example.com/").unwrap();
    let bounds = LogicalBounds {
        x: 0.0,
        y: 0.0,
        width: 400.0,
        height: 600.0,
    };

    mgr.open_or_activate_tab("sk", "u1", "c1", "tab-1", url.clone(), bounds, false)
        .unwrap();
    let first_gen = mgr
        .inner
        .lock()
        .unwrap()
        .live_tabs
        .get("tab-1")
        .unwrap()
        .creation_gen;

    // Matching creation_gen rolls back the entry cleanly.
    mgr.rollback_pending_tab("tab-1", first_gen);
    assert!(!mgr.is_tab_live_with_creation_gen("tab-1", first_gen));
    assert!(mgr.tab_url("tab-1").is_none());

    // Re-opening allocates a newer creation_gen; rolling back the old gen does NOT remove the new entry.
    mgr.open_or_activate_tab("sk", "u1", "c1", "tab-1", url, bounds, false)
        .unwrap();
    let second_gen = mgr
        .inner
        .lock()
        .unwrap()
        .live_tabs
        .get("tab-1")
        .unwrap()
        .creation_gen;
    assert_ne!(first_gen, second_gen);
    mgr.rollback_pending_tab("tab-1", first_gen);
    assert!(mgr.is_tab_live_with_creation_gen("tab-1", second_gen));
}

#[test]
fn download_cancel_preserves_completed_file_and_blocks_terminal_overwrites() {
    let (dir, mgr, _store) = make_test_manager();
    let completed_path = dir.path().join("finished.pdf");
    fs::write(&completed_path, b"important-bytes").unwrap();

    mgr.register_download(TrackedDownload {
        download_id: "dl-done".into(),
        storage_key: "sk".into(),
        user_id: "u1".into(),
        tab_id: "t1".into(),
        source_url: "https://example.com/finished.pdf".into(),
        file_name: "finished.pdf".into(),
        dest_path: completed_path.clone(),
        status: "downloading".into(),
        received_bytes: 0,
        total_bytes: Some(15),
    });
    mgr.update_download_progress("dl-done", "completed", 15, Some(15), None);

    // Late progress updates or cancel requests MUST NOT overwrite completed status or delete the file.
    mgr.update_download_progress("dl-done", "downloading", 10, Some(15), None);
    let err = mgr
        .handle_download_action("dl-done", "cancel", "sk", "u1")
        .unwrap_err();
    assert_eq!(err.0, 409);
    assert_eq!(err.1, "download_already_finished");
    assert!(completed_path.exists(), "completed download file must never be deleted on cancel");
    assert_eq!(
        mgr.inner.lock().unwrap().downloads.get("dl-done").unwrap().status,
        "completed"
    );

    // Cancelling an active download in headless mode removes the partial file and transitions to cancelled.
    let partial_path = dir.path().join("partial.bin");
    fs::write(&partial_path, b"partial").unwrap();
    mgr.register_download(TrackedDownload {
        download_id: "dl-active".into(),
        storage_key: "sk".into(),
        user_id: "u1".into(),
        tab_id: "t1".into(),
        source_url: "https://example.com/partial.bin".into(),
        file_name: "partial.bin".into(),
        dest_path: partial_path.clone(),
        status: "downloading".into(),
        received_bytes: 7,
        total_bytes: Some(100),
    });
    mgr.handle_download_action("dl-active", "cancel", "sk", "u1")
        .unwrap();
    assert!(!partial_path.exists(), "cancelled partial download should be cleaned up");
    assert_eq!(
        mgr.inner.lock().unwrap().downloads.get("dl-active").unwrap().status,
        "cancelled"
    );
}

#[cfg(target_os = "macos")]
#[test]
fn macos_sidebar_shortcut_whitelist_forwards_workspace_and_search_keys() {
    assert_eq!(
        macos::match_macos_sidebar_shortcut(true, false, false, false, "k"),
        Some(json!({ "type": "shortcut", "action": "global_search" }))
    );
    assert_eq!(
        macos::match_macos_sidebar_shortcut(true, false, true, false, "s"),
        Some(json!({ "type": "shortcut", "action": "toggle_conversation_list" }))
    );
    assert_eq!(
        macos::match_macos_sidebar_shortcut(true, false, true, false, "e"),
        Some(json!({ "type": "shortcut", "action": "toggle_thread_focus" }))
    );
    assert_eq!(
        macos::match_macos_sidebar_shortcut(true, false, false, false, "\\"),
        Some(json!({ "type": "shortcut", "action": "toggle_sidebar" }))
    );
    assert_eq!(
        macos::match_macos_sidebar_shortcut(true, false, false, false, "w"),
        Some(json!({ "type": "shortcut", "action": "close_tab" }))
    );
    assert_eq!(macos::match_macos_sidebar_shortcut(true, false, false, false, "s"), None);
    assert_eq!(macos::match_macos_sidebar_shortcut(true, false, false, false, "e"), None);
}

#[test]
fn logical_bounds_to_physical_rect_scales_coordinates_for_mixed_dpi_moves() {
    let bounds = LogicalBounds {
        x: 400.0,
        y: 80.0,
        width: 320.0,
        height: 480.0,
    };
    let rect = bounds.to_physical_rect(1.5);
    assert_eq!(rect.position, tauri::PhysicalPosition::new(600, 120).into());
    assert_eq!(rect.size, tauri::PhysicalSize::new(480, 720).into());

    // Invalid scale factor falls back safely to 1.0.
    let fallback = bounds.to_physical_rect(f64::NAN);
    assert_eq!(fallback.position, tauri::PhysicalPosition::new(400, 80).into());
    assert_eq!(fallback.size, tauri::PhysicalSize::new(320, 480).into());
}

#[cfg(target_os = "windows")]
#[test]
fn windows_process_failed_filter_only_tears_down_fatal_browser_or_main_render_exits() {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
        COREWEBVIEW2_PROCESS_FAILED_KIND_SANDBOX_HELPER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED,
    };

    assert!(windows::is_fatal_webview2_process_failure(
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
    ));
    assert!(windows::is_fatal_webview2_process_failure(
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
    ));
    for recoverable in [
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_SANDBOX_HELPER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
        COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED,
    ] {
        assert!(
            !windows::is_fatal_webview2_process_failure(recoverable),
            "recoverable process exit {recoverable:?} must not tear down sidebar tab"
        );
    }
}

#[cfg(target_os = "windows")]
#[test]
fn windows_teardown_wipes_retired_profiles_and_persists_locked_uuids_for_cold_restart() {
    use std::fs::OpenOptions;
    use std::os::windows::fs::OpenOptionsExt;

    let (dir, mgr, store) = make_test_manager();
    let unlocked_uuid = store
        .lock()
        .unwrap()
        .ensure_partition_uuid("https://team-a", "u1")
        .unwrap();
    let locked_uuid = store
        .lock()
        .unwrap()
        .ensure_partition_uuid("https://team-b", "u2")
        .unwrap();

    let unlocked_dir = store.lock().unwrap().profile_dir_for_uuid(unlocked_uuid);
    let locked_dir = store.lock().unwrap().profile_dir_for_uuid(locked_uuid);
    fs::create_dir_all(&unlocked_dir).unwrap();
    fs::write(unlocked_dir.join("Cookies"), b"session-a").unwrap();
    fs::create_dir_all(&locked_dir).unwrap();
    let locked_cookies = locked_dir.join("Cookies");
    fs::write(&locked_cookies, b"session-b").unwrap();

    let lock_handle = OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(0)
        .open(&locked_cookies)
        .unwrap();

    let mut retired = store.lock().unwrap().retire_identity("https://team-a", "u1");
    retired.extend(store.lock().unwrap().retire_identity("https://team-b", "u2"));
    assert!(unlocked_dir.exists(), "retire_identity must defer deletion until after teardown");

    mgr.teardown_and_wipe_partitions(retired);
    assert!(!unlocked_dir.exists(), "unlocked retired profile must be wiped after teardown");
    assert!(locked_dir.exists(), "locked profile remains until handle closes");

    // Release the lock and simulate next cold startup: SidebarStore::load sweeps pending_cleanup_uuids.
    drop(lock_handle);
    let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
        isolated_root: Some(dir.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();
    let _cold_reloaded = SidebarStore::load(&paths);
    assert!(
        !locked_dir.exists(),
        "cold startup must sweep persisted pending_cleanup_uuids before any WebView2 opens"
    );
}
