use super::*;
use crate::config::{DesktopNotificationPopupMode, StoredSessionEntry};
use crate::notifications::{
    deliver_os_notification_for_test, ActiveDaemonSession, DesktopNotificationRecord,
};

#[tokio::test]
async fn notification_preferences_http_boot_context_and_restart_persistence() {
    let tmp = tempfile::tempdir().unwrap();
    let cli = DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    };
    let paths = DesktopPaths::resolve(&cli).unwrap();
    let ui = Arc::new(NoopUiBridge::default());
    let host = start_host_server(paths.clone(), Some("https://im.crewden.work"), None, ui.clone())
        .await
        .unwrap();

    // Boot payload advertises capability and default `all` mode.
    let boot_html = inject_desktop_boot_script(
        "<!doctype html><html><head></head><body></body></html>",
        &host.state,
        &host.state.host_config.read().unwrap(),
        None,
        None,
    );
    assert!(boot_html.contains("\"notificationPreferences\":true"));
    assert!(boot_html.contains("\"notificationPopupMode\":\"all\""));

    let origin = format!("http://127.0.0.1:{}", host.port);
    let cookie = format!("__crewden_desktop_cap={}", host.state.cap_token);
    let client = reqwest::Client::builder().no_proxy().build().unwrap();

    // Unauthenticated PUT is rejected.
    let unauth = client
        .put(format!("{origin}/desktop/v1/notifications/preferences"))
        .json(&json!({ "popup_mode": "important" }))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::FORBIDDEN);

    // Invalid mode returns 400.
    let invalid = client
        .put(format!("{origin}/desktop/v1/notifications/preferences"))
        .header("cookie", &cookie)
        .json(&json!({ "popup_mode": "invalid_mode" }))
        .send()
        .await
        .unwrap();
    assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);

    // Valid mode persists, updates context, and notifies ui_bridge.
    let res = client
        .put(format!("{origin}/desktop/v1/notifications/preferences"))
        .header("cookie", &cookie)
        .json(&json!({ "popup_mode": "important" }))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = res.json().await.unwrap();
    assert_eq!(body, json!({ "popup_mode": "important", "popups_paused": false }));
    assert_eq!(
        *ui.notification_popup_mode.lock().unwrap(),
        Some(DesktopNotificationPopupMode::Important)
    );

    let ctx_res: Value = client
        .get(format!("{origin}/desktop/v1/context"))
        .header("cookie", &cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ctx_res["notification_popup_mode"], "important");

    // Restarting host from same isolated root preserves `important`.
    let cfg_reloaded: PersistedHostConfig =
        serde_json::from_str(&fs::read_to_string(paths.host_config_path()).unwrap()).unwrap();
    assert_eq!(
        cfg_reloaded.notification_popup_mode,
        DesktopNotificationPopupMode::Important
    );
}

#[tokio::test]
async fn popup_modes_filter_os_popups_while_preserving_status_bar_attention_for_all_events() {
    let tmp = tempfile::tempdir().unwrap();
    let cli = DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    };
    let paths = DesktopPaths::resolve(&cli).unwrap();
    let ui = Arc::new(NoopUiBridge::default());
    let host = start_host_server(paths, Some("https://im.crewden.work"), None, ui.clone())
        .await
        .unwrap();
    let active = ActiveDaemonSession {
        storage_key: "https://im.crewden.work".into(),
        im_origin: "https://im.crewden.work".into(),
        session: StoredSessionEntry {
            user_id: "u1".into(),
            owner_id: "o1".into(),
            username: "owner".into(),
            refresh_token: "rt".into(),
            updated_at: 1,
            cached_user: None,
        },
    };
    let _ = host.state.session_tx.send(Some(active.clone()));

    let mk = |kind: &str, route: &str| DesktopNotificationRecord {
        kind: kind.into(),
        title: "t".into(),
        body: "b".into(),
        target_route: route.into(),
        request_id: (kind == "chat_permission").then(|| "req-1".into()),
    };

    // Mode = Important: only `mention` and `chat_permission` produce OS popups,
    // while ALL 5 events still trigger `request_taskbar_attention` (tray/menu bar dot + taskbar highlight).
    crate::notifications::set_notification_popup_mode(
        &host.state,
        DesktopNotificationPopupMode::Important,
    )
    .unwrap();
    for (kind, route) in [
        ("human_message", "/chat/c1"),
        ("message_completed", "/chat/c2"),
        ("join_request", "/chat?join_requests=1"),
        ("mention", "/chat/c3"),
        ("chat_permission", "/chat/c4"),
    ] {
        deliver_os_notification_for_test(&host.state, &active, &mk(kind, route));
    }
    assert_eq!(*ui.taskbar_attention_count.lock().unwrap(), 5);
    let delivered = host.state.notification_center.take_delivered_notifications();
    let delivered_kinds: Vec<&str> = delivered.iter().map(|n| n.kind.as_str()).collect();
    assert_eq!(delivered_kinds, vec!["mention", "chat_permission"]);

    // Mode = None: 0 OS popups even for `mention` and `chat_permission`,
    // yet taskbar/tray/menu-bar attention still increments and tracks the route!
    crate::notifications::set_notification_popup_mode(
        &host.state,
        DesktopNotificationPopupMode::None,
    )
    .unwrap();
    deliver_os_notification_for_test(&host.state, &active, &mk("mention", "/chat/c5"));
    deliver_os_notification_for_test(&host.state, &active, &mk("chat_permission", "/chat/c6"));
    assert_eq!(*ui.taskbar_attention_count.lock().unwrap(), 7);
    assert_eq!(ui.last_attention_route.lock().unwrap().as_deref(), Some("/chat/c6"));
    assert!(host.state.notification_center.take_delivered_notifications().is_empty());
}
