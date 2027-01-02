use super::*;
use tempfile::TempDir;

fn make_manager() -> (TempDir, Arc<SidebarBrowserManager>, Arc<Mutex<SidebarStore>>) {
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

fn default_bounds() -> LogicalBounds {
    LogicalBounds {
        x: 0.0,
        y: 0.0,
        width: 420.0,
        height: 640.0,
    }
}

#[test]
fn creation_gen_survives_show_and_reactivation_lru_bumps_and_supports_rollback() {
    let (_dir, mgr, _store) = make_manager();
    let url1 = Url::parse("https://first.example/").unwrap();
    let url2 = Url::parse("https://second.example/").unwrap();

    mgr.open_or_activate_tab("sk", "u1", "c1", "tab-race", url1, default_bounds(), true)
        .unwrap();

    let (initial_gen, initial_lru) = {
        let guard = mgr.inner.lock().unwrap();
        let tab = guard.live_tabs.get("tab-race").unwrap();
        (tab.creation_gen, tab.last_used_seq)
    };
    assert_eq!(initial_gen, initial_lru);
    assert!(mgr.is_tab_live_with_creation_gen("tab-race", initial_gen));

    // A concurrent `show` bumps LRU `last_used_seq` but MUST NOT alter `creation_gen`.
    mgr.perform_action("tab-race", "show", None, None, None, None)
        .unwrap();
    let after_show_lru = {
        let guard = mgr.inner.lock().unwrap();
        let tab = guard.live_tabs.get("tab-race").unwrap();
        assert_eq!(tab.creation_gen, initial_gen);
        assert!(tab.last_used_seq > initial_lru);
        tab.last_used_seq
    };
    assert!(
        mgr.is_tab_live_with_creation_gen("tab-race", initial_gen),
        "show during native webview creation must not invalidate creation_gen"
    );

    // A concurrent second `open_or_activate_tab` also bumps LRU `last_used_seq` without altering `creation_gen`.
    mgr.open_or_activate_tab("sk", "u1", "c1", "tab-race", url2, default_bounds(), true)
        .unwrap();
    {
        let guard = mgr.inner.lock().unwrap();
        let tab = guard.live_tabs.get("tab-race").unwrap();
        assert_eq!(tab.creation_gen, initial_gen);
        assert!(tab.last_used_seq > after_show_lru);
        assert_eq!(tab.url, "https://second.example/");
    }
    assert!(
        mgr.is_tab_live_with_creation_gen("tab-race", initial_gen),
        "second open_or_activate_tab during creation must not trigger orphan wv.close()"
    );

    // Conversely, if creation times out or fails after LRU bumps, rollback MUST still match `creation_gen`.
    mgr.rollback_pending_tab("tab-race", initial_gen);
    assert!(!mgr.is_tab_live_with_creation_gen("tab-race", initial_gen));
    assert!(mgr.tab_url("tab-race").is_none());
}

#[test]
fn open_or_activate_tab_preserves_spa_without_force_navigate_and_navigates_with_force_navigate() {
    let (_dir, mgr, store) = make_manager();
    let mut rx = store.lock().unwrap().subscribe_events();
    let root_url = Url::parse("https://first.example/app").unwrap();
    let second_url = Url::parse("https://second.example/docs").unwrap();

    mgr.open_or_activate_tab("sk", "u1", "c1", "tab-nav", root_url.clone(), default_bounds(), true)
        .unwrap();

    // Simulate SPA pushState navigation + loaded metadata on the live tab.
    mgr.record_nav_update(
        "tab-nav",
        Some("https://first.example/app/dashboard".into()),
        Some("Dashboard".into()),
        Some("https://first.example/favicon.ico".into()),
        Some(false),
        Some(true),
        Some(false),
        Some(200),
    );
    let _ = rx.try_recv();

    // Passive reactivation (`force_navigate = false`, e.g. switching back to an existing healthy tab)
    // preserves the SPA URL/title/favicon and does not re-navigate.
    mgr.open_or_activate_tab("sk", "u1", "c1", "tab-nav", root_url, default_bounds(), false)
        .unwrap();
    let passive_ev = rx.try_recv().unwrap();
    assert_eq!(passive_ev["type"], "nav_state");
    assert_eq!(passive_ev["url"], "https://first.example/app/dashboard");
    assert_eq!(passive_ev["title"], "Dashboard");
    assert_eq!(passive_ev["favicon_url"], "https://first.example/favicon.ico");
    assert_eq!(passive_ev["is_loading"], false);
    assert_eq!(
        mgr.tab_url("tab-nav").as_deref(),
        Some("https://first.example/app/dashboard")
    );

    // Explicit user navigation (`force_navigate = true`) to a different URL updates tab state and triggers loading.
    mgr.open_or_activate_tab(
        "sk",
        "u1",
        "c1",
        "tab-nav",
        second_url.clone(),
        default_bounds(),
        true,
    )
    .unwrap();
    let forced_ev = rx.try_recv().unwrap();
    assert_eq!(forced_ev["type"], "nav_state");
    assert_eq!(forced_ev["url"], "https://second.example/docs");
    assert_eq!(forced_ev["title"], "second.example");
    assert!(forced_ev["favicon_url"].is_null());
    assert_eq!(forced_ev["is_loading"], true);
    assert_eq!(
        mgr.tab_url("tab-nav").as_deref(),
        Some("https://second.example/docs")
    );

    // Repeating `force_navigate = true` with the exact same URL on a healthy tab does not redundantly reload.
    mgr.open_or_activate_tab("sk", "u1", "c1", "tab-nav", second_url, default_bounds(), true)
        .unwrap();
    let same_url_ev = rx.try_recv().unwrap();
    assert_eq!(same_url_ev["type"], "nav_state");
    assert_eq!(same_url_ev["url"], "https://second.example/docs");
    assert_eq!(same_url_ev["is_loading"], false);
}
