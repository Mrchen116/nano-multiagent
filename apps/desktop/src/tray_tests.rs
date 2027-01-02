use super::*;

#[test]
fn main_window_minimum_fits_the_usable_display_at_its_scale() {
    let inner = PhysicalSize::new(1200, 800);
    let outer = PhysicalSize::new(1216, 839);
    assert_eq!(
        minimum_content_size(PhysicalSize::new(1920, 1040), 1.0, outer, inner),
        PhysicalSize::new(900, 600)
    );
    assert_eq!(
        minimum_content_size(PhysicalSize::new(1920, 1040), 1.5, outer, inner),
        PhysicalSize::new(1350, 900)
    );
    assert_eq!(
        minimum_content_size(PhysicalSize::new(1280, 720), 1.5, outer, inner),
        PhysicalSize::new(1264, 681)
    );
}

#[test]
fn windows_tray_icon_uses_colorful_brand_rgba_while_macos_keeps_template() {
    let (mac_bytes, mac_template) = tray_icon_bytes_and_template("macos");
    assert!(mac_template);
    let mac_img = Image::from_bytes(mac_bytes).unwrap();
    assert!(mac_img.width() > 0 && mac_img.height() > 0);

    let (win_bytes, win_template) = tray_icon_bytes_and_template("windows");
    assert!(!win_template);
    let win_img = Image::from_bytes(win_bytes).unwrap();
    let colorful_pixels = win_img
        .rgba()
        .chunks_exact(4)
        .filter(|px| px[3] > 32 && (px[0] != px[1] || px[1] != px[2]))
        .count();
    assert!(
        colorful_pixels > 100,
        "Windows tray icon must use colorful brand RGBA pixels instead of pure black monochrome silhouette, got {colorful_pixels} colorful pixels"
    );
}

#[test]
fn bootstrap_url_supports_cache_bust_nonce_while_preserving_target_route() {
    let coord = TauriUiCoordinator::default();
    *coord.bootstrap_base.lock().unwrap() = Some((19876, "boot-nonce-1".to_string()));
    let normal = coord.build_bootstrap_url("/settings/nodes").unwrap();
    assert_eq!(
        normal.as_str(),
        "http://127.0.0.1:19876/desktop/bootstrap?nonce=boot-nonce-1&next=%2Fsettings%2Fnodes"
    );
    let busted = coord
        .build_bootstrap_url_with_cache_bust("/settings/nodes", Some("reload123"))
        .unwrap();
    assert!(busted.as_str().contains("_cb=reload123"), "{busted}");
    assert!(
        busted.as_str().contains("next=%2Fsettings%2Fnodes"),
        "{busted}"
    );
}

#[test]
fn missing_webview2_runtime_errors_translate_to_actionable_install_guidance() {
    for raw in [
        "WebView2 error: WindowsError(Error { code: HRESULT(0x80070002), message: \"The system cannot find the file specified.\" })",
        "ERROR_FILE_NOT_FOUND while launching browser host",
        "WebView2 runtime not found on this machine",
    ] {
        let msg = format_main_webview_init_error(raw);
        assert!(
            msg.contains("Microsoft Edge WebView2 Runtime"),
            "expected actionable WebView2 Runtime guidance for {raw:?}, got {msg:?}"
        );
        assert!(msg.contains("https://developer.microsoft.com/microsoft-edge/webview2/"));
    }

    let generic = format_main_webview_init_error("window already destroyed");
    assert!(generic.contains("WebView 初始化失败"));
    assert!(!generic.contains("Evergreen Bootstrapper"));
}

#[derive(Default)]
struct RecordingTrayBridge {
    autostart_updates: Mutex<Vec<bool>>,
    context_updates: Mutex<u64>,
}

impl DesktopUiBridge for RecordingTrayBridge {
    fn login_autostart_changed(&self, enabled: bool) {
        self.autostart_updates.lock().unwrap().push(enabled);
    }

    fn notify_host_context_updated(&self) {
        *self.context_updates.lock().unwrap() += 1;
    }

    fn window_attention(&self) -> WindowAttentionState {
        WindowAttentionState::default()
    }

    fn update_current_route(&self, _route: &str) -> Option<String> {
        None
    }

    fn update_unread_badge(&self, _total_unread: u64) {}

    fn activate_route(&self, _target_route: &str) {}

    fn reload_webview(&self, _target_route: Option<&str>) {}
}

#[tokio::test]
async fn tray_lifecycle_and_login_toggle_surface_errors_revert_checkmark_and_notify_context() {
    use crate::config::{
        write_private_json, DesktopCliOptions, DesktopPaths, StoredSessionEntry,
    };
    use crate::host_server::start_host_server_full;

    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    let fake_repo = tmp.path().join("fake-repo");
    std::fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    let mode_file = tmp.path().join("cli-mode.txt");
    let cli_script = format!(
        r#"const fs = require('node:fs');
const mode = fs.existsSync({mode:?}) ? fs.readFileSync({mode:?}, 'utf8').trim() : 'ok';
const sub = process.argv[3];
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {{
  if (mode === 'supervise_fail' && sub === 'inspect') {{
    process.stdout.write(JSON.stringify({{ ok: false, status: 409, error_code: 'node_locked', message: '本机节点正在切换中' }}) + '\n');
    process.exit(2);
  }}
  if (mode === 'lifecycle_fail' && sub === 'lifecycle') {{
    process.stdout.write(JSON.stringify({{ ok: false, status: 409, error_code: 'not_managed', message: '请先连接本机节点' }}) + '\n');
    process.exit(2);
  }}
  if (sub === 'lifecycle') {{
    process.stdout.write(JSON.stringify({{ ok: true, status: 200, data: {{ ok: true, autostart: true, running: true, active_tasks: 0 }} }}) + '\n');
    return;
  }}
  process.stdout.write(JSON.stringify({{ ok: true, status: 200, data: {{ ownership: 'managed_online', node_id: 'n1', autostart: false, running: true, active_tasks: 0 }} }}) + '\n');
}});
"#,
        mode = mode_file.to_string_lossy()
    );
    std::fs::write(fake_repo.join("apps/node/lib/cli.js"), cli_script).unwrap();

    let origin = "https://team.example.com";
    let bridge = Arc::new(RecordingTrayBridge::default());
    let host = start_host_server_full(
        paths.clone(),
        Some(origin),
        None,
        Some(fake_repo),
        None,
        bridge.clone(),
    )
    .await
    .unwrap();

    // 1. Signed-out tray lifecycle returns explicit prompt instead of silent no-op.
    let signed_out_err = execute_tray_lifecycle_action(&host.state, "start").unwrap_err();
    assert_eq!(signed_out_err, "请先登录本机节点所属账号");

    // 2. Managed active pointer exists while signed out -> login toggle reverts CheckMenuItem checkmark.
    let active_path = paths.desktop_active_path(origin).unwrap();
    std::fs::create_dir_all(active_path.parent().unwrap()).unwrap();
    write_private_json(&active_path, &json!({ "managed_by": "crewden-desktop" })).unwrap();
    let toggle_signed_out = execute_tray_login_toggle(&host.state).unwrap_err();
    assert_eq!(toggle_signed_out, "请先登录本机节点所属账号");
    assert_eq!(*bridge.autostart_updates.lock().unwrap(), vec![false]);

    // 3. Sign in owner: failed Supervise precheck reverts CheckMenuItem checkmark and surfaces message.
    host.state.sessions.write().unwrap().by_origin.insert(
        origin.to_string(),
        StoredSessionEntry {
            user_id: "u-owner".to_string(),
            owner_id: "u-owner".to_string(),
            username: "owner".to_string(),
            refresh_token: "rt".to_string(),
            cached_user: None,
            updated_at: 1,
        },
    );
    bridge.autostart_updates.lock().unwrap().clear();
    std::fs::write(&mode_file, "supervise_fail").unwrap();
    let supervise_err = execute_tray_login_toggle(&host.state).unwrap_err();
    assert_eq!(supervise_err, "本机节点正在切换中");
    assert!(
        bridge
            .autostart_updates
            .lock()
            .unwrap()
            .iter()
            .all(|&v| !v)
            && !bridge.autostart_updates.lock().unwrap().is_empty(),
        "failed Supervise precheck must revert tray CheckMenuItem to actual autostart state"
    );

    // 4. Lifecycle failure surfaces detail & notifies context; success notifies context.
    std::fs::write(&mode_file, "lifecycle_fail").unwrap();
    let life_err = execute_tray_lifecycle_action(&host.state, "restart").unwrap_err();
    assert_eq!(life_err, "请先连接本机节点");
    assert_eq!(*bridge.context_updates.lock().unwrap(), 1);

    std::fs::write(&mode_file, "ok").unwrap();
    execute_tray_lifecycle_action(&host.state, "start").unwrap();
    assert_eq!(*bridge.context_updates.lock().unwrap(), 2);
}

#[test]
fn tray_tooltip_uses_crewden_brand_without_desktop_suffix() {
    assert_eq!(format_tray_tooltip(true, 0), "Crewden");
    assert_eq!(format_tray_tooltip(false, 0), "Crewden");
    assert_eq!(format_tray_tooltip(true, 3), "Crewden（3 条未读）");
    assert_eq!(format_tray_tooltip(false, 3), "Crewden (3 unread)");
}

#[test]
fn tray_click_target_route_prefers_pending_alert_falls_back_to_latest_unread_and_clears_on_session_reset() {
    let coord = TauriUiCoordinator::default();
    assert_eq!(coord.take_tray_click_target_route(), None);

    // Rejects non-local / protocol-relative routes.
    coord.update_unread_target(Some("https://evil.example/chat"));
    assert_eq!(coord.take_tray_click_target_route(), None);
    coord.update_unread_target(Some("//evil.example/chat"));
    assert_eq!(coord.take_tray_click_target_route(), None);

    // Valid latest unread route is returned on tray click.
    coord.update_unread_target(Some("/chat/conv-1"));
    assert_eq!(
        coord.take_tray_click_target_route().as_deref(),
        Some("/chat/conv-1")
    );

    // Normal unmuted alert (`is_zero_unread_alert = false`) must NOT pollute pending alert ledger,
    // so remote read clearing latest_unread_route leaves tray click idle (None).
    coord.request_taskbar_attention(Some("/chat/conv-1"), false, None);
    coord.update_unread_target(None);
    assert_eq!(coord.take_tray_click_target_route(), None);

    // Zero-unread alert (`is_zero_unread_alert = true`, e.g. muted @mention) is prioritized and consumed once.
    coord.update_unread_target(Some("/chat/conv-1"));
    coord.request_taskbar_attention(Some("/chat/conv-muted?thread=m1"), true, None);
    assert_eq!(
        coord.take_tray_click_target_route().as_deref(),
        Some("/chat/conv-muted?thread=m1")
    );
    assert_eq!(
        coord.take_tray_click_target_route().as_deref(),
        Some("/chat/conv-1")
    );

    // Navigating to the matching route clears that alert from the ledger.
    coord.request_taskbar_attention(Some("/settings/team"), true, None);
    let _ = coord.update_current_route("/settings/team");
    assert_eq!(
        coord.take_tray_click_target_route().as_deref(),
        Some("/chat/conv-1")
    );

    // Session reset clears both latest_unread_route and zero-unread alert ledger.
    coord.request_taskbar_attention(Some("/settings/team"), true, None);
    coord.clear_session_navigation();
    assert_eq!(coord.take_tray_click_target_route(), None);
}

#[test]
fn tray_coordinator_dismisses_zero_unread_alerts_selectively_and_updates_dot() {
    use crate::notifications::{DeliveredNotificationMeta, DismissFilter};

    let coord = TauriUiCoordinator::default();
    coord.update_unread_badge(0);
    assert!(!coord.show_tray_unread_dot());

    let perm_meta = DeliveredNotificationMeta {
        scope: "scope-1".to_string(),
        route: "/chat/c-perm".to_string(),
        kind: Some("chat_permission".to_string()),
        request_id: Some("req-1".to_string()),
        permission_tag: None,
    };
    let mention_meta = DeliveredNotificationMeta {
        scope: "scope-1".to_string(),
        route: "/chat/c-muted?thread=t9".to_string(),
        kind: Some("mention".to_string()),
        request_id: None,
        permission_tag: None,
    };

    // Mention arrives first, approval arrives second -> dot ON, click target = approval route.
    coord.request_taskbar_attention(Some(&mention_meta.route), true, Some(&mention_meta));
    coord.request_taskbar_attention(Some(&perm_meta.route), true, Some(&perm_meta));
    assert!(coord.show_tray_unread_dot());

    // Remote permission.resolved dismisses approval only -> dot stays ON, route falls back to muted mention.
    coord.dismiss_taskbar_attention(&DismissFilter::PermissionRequest {
        scope: "scope-1".to_string(),
        conversation_id: "c-perm".to_string(),
        request_id: "req-1".to_string(),
    });
    assert!(coord.show_tray_unread_dot());

    // Remote muted conversation read/hidden clears last alert -> dot OFF and click route cleared.
    coord.dismiss_taskbar_attention(&DismissFilter::ConversationAll {
        scope: "scope-1".to_string(),
        conversation_id: "c-muted".to_string(),
    });
    assert!(!coord.show_tray_unread_dot());
    assert_eq!(coord.take_tray_click_target_route(), None);

    // Join requests alert clears cleanly on DismissFilter::JoinRequests, while unread > 0 keeps dot lit.
    let join_meta = DeliveredNotificationMeta {
        scope: "scope-1".to_string(),
        route: "/chat?join_requests=1".to_string(),
        kind: Some("join_request".to_string()),
        request_id: None,
        permission_tag: None,
    };
    coord.update_unread_badge(2);
    coord.update_unread_target(Some("/chat/c-normal"));
    coord.request_taskbar_attention(Some(&join_meta.route), true, Some(&join_meta));
    coord.dismiss_taskbar_attention(&DismissFilter::JoinRequests {
        scope: "scope-1".to_string(),
    });
    assert!(coord.show_tray_unread_dot());
    assert_eq!(
        coord.take_tray_click_target_route().as_deref(),
        Some("/chat/c-normal")
    );
}
