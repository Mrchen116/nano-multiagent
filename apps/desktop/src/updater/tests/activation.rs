use super::*;

#[tokio::test]
async fn executes_pure_chat_hot_switch_foreign_owner_isolation_installer_download_and_startup_rollback() {
    use crate::config::sha256_hex;
    use crate::host_server::start_host_server_full;
    use crate::notifications::NoopUiBridge;
    use axum::{routing::get, Router};
    use tokio::net::TcpListener;

    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();

    let make_ready_bundle = |sha: &str, ver: &str, commit: &str, release_base: &str| -> PathBuf {
        let root = paths.desktop_home.join("versions").join(sha);
        let node_path = root.join(crate::local_node::node_rel_path());
        fs::create_dir_all(node_path.parent().unwrap()).unwrap();
        fs::create_dir_all(root.join("ui/frontend")).unwrap();
        fs::create_dir_all(root.join("ui/trajectory")).unwrap();
        fs::write(&node_path, b"#!/bin/sh\necho '{\"ok\":true,\"status\":200,\"data\":{\"ownership\":\"foreign_owner\",\"node_name\":\"ForeignBox\"}}'\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&node_path, fs::Permissions::from_mode(0o755));
        }
        fs::write(root.join("ui/frontend/index.html"), format!("<html><body>v{}</body></html>", ver)).unwrap();
        fs::write(root.join("ui/trajectory/index.html"), "<html></html>").unwrap();
        let plat = format!("desktop-{}", current_desktop_platform_id());
        let pkg = format!("{}.json", plat);
        let inst_name = if plat == "desktop-win32-x64" {
            "Crewden-Desktop-Setup-x64.exe"
        } else {
            "Crewden-Desktop-arm64.dmg"
        };
        write_private_json(
            &root.join(".release-manifest.json"),
            &json!({
                "version": ver,
                "source_commit": commit,
                "sha256": sha,
                "download_url": format!("{}{}", release_base, pkg),
                "release_base_url": release_base,
                "node_major": 24,
                "pnpm_version": "11.7.0",
                "package": pkg,
                "platform": plat,
                "size": 256,
                "updater_protocol": 1,
                "data_epoch": 1,
                "shell_protocol": CURRENT_DESKTOP_SHELL_PROTOCOL,
                "installer": {
                    "download_url": format!("{}{}", release_base, inst_name),
                    "sha256": "d".repeat(64),
                    "size": 128
                }
            }),
        )
        .unwrap();
        fs::write(root.join(".ready"), format!("{}\n", sha)).unwrap();
        root
    };

    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let im_port = listener.local_addr().unwrap().port();
    let im_origin = format!("http://127.0.0.1:{}", im_port);
    let release_base = format!("{}/releases/", im_origin);

    // Configure trusted self-hosted loopback release base in desktop-defaults.json
    write_private_json(
        &paths.desktop_defaults_path(),
        &json!({
            "default_im_origin": im_origin,
            "trusted_release_base_url": release_base,
            "allow_private_http_release_base": true
        }),
    )
    .unwrap();

    let sha_v1 = "1".repeat(64);
    let sha_v2 = "2".repeat(64);
    let root_v1 = make_ready_bundle(&sha_v1, "1.3.2", &"a".repeat(40), &release_base);
    let _root_v2 = make_ready_bundle(&sha_v2, "1.4.0", &"b".repeat(40), &release_base);

    // Seed marker at v1.3.2
    write_private_json(
        &paths.seed_marker_path(),
        &json!({
            "version": "1.3.2",
            "sha256": sha_v1,
            "runtime_sha256": "r".repeat(64),
            "version_root": root_v1.to_string_lossy()
        }),
    )
    .unwrap();

    // Plant a foreign-owner `.desktop-active.json` to ensure pure-chat update NEVER touches it!
    let foreign_conn = paths.connection_dir(&im_origin).unwrap();
    fs::create_dir_all(&foreign_conn).unwrap();
    fs::write(
        foreign_conn.join("config.yaml"),
        r#"{"node":{"node_id":"foreign-1","user_id":"other-user"}}"#,
    )
    .unwrap();
    let foreign_active_path = foreign_conn.join(".desktop-active.json");
    write_private_json(
        &foreign_active_path,
        &json!({
            "managed_by": "crewden-desktop",
            "version": "1.3.2",
            "sha256": sha_v1,
            "version_root": root_v1.to_string_lossy()
        }),
    )
    .unwrap();

    let plat = format!("desktop-{}", current_desktop_platform_id());
    let pkg = format!("{}.json", plat);
    let inst_name = if plat == "desktop-win32-x64" {
        "Crewden-Desktop-Setup-x64.exe"
    } else {
        "Crewden-Desktop-arm64.dmg"
    };
    let fake_installer_bytes = b"verified-installer-binary-payload-v200".to_vec();
    let fake_installer_sha = sha256_hex(&fake_installer_bytes);

    let manifest_state = Arc::new(Mutex::new(json!({
        "version": "1.4.0",
        "source_commit": "b".repeat(40),
        "sha256": sha_v2,
        "download_url": format!("{}{}", release_base, pkg),
        "release_base_url": release_base,
        "node_major": 24,
        "pnpm_version": "11.7.0",
        "package": pkg,
        "platform": plat,
        "size": 256,
        "updater_protocol": 1,
        "data_epoch": 1,
        "shell_protocol": CURRENT_DESKTOP_SHELL_PROTOCOL,
        "release_notes": "Hot switch note",
        "installer": {
            "download_url": format!("{}{}", release_base, inst_name),
            "sha256": fake_installer_sha,
            "size": fake_installer_bytes.len()
        }
    })));

    let ms_clone = manifest_state.clone();
    let inst_bytes_clone = fake_installer_bytes.clone();
    let manifest_route = format!("/install/manifest.{}.json", plat);
    let inst_route = format!("/releases/{}", inst_name);
    let app = Router::new()
        .route(
            &manifest_route,
            get(move || {
                let val = ms_clone.lock().unwrap().clone();
                async move {
                    let body = match val {
                        Value::String(raw_body) => raw_body,
                        manifest => manifest.to_string(),
                    };
                    ([(axum::http::header::CONTENT_TYPE, "application/json")], body)
                }
            }),
        )
        .route(
            &inst_route,
            get(move || {
                let b = inst_bytes_clone.clone();
                async move { b }
            }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let ui = Arc::new(NoopUiBridge::default());
    ui.attention.write().unwrap().window_visible = true;
    ui.attention.write().unwrap().visible_and_focused = false;
    ui.attention.write().unwrap().current_route = "/chat/conv-9".to_string();

    // Temporarily disable auto_update before server boot so startup promotion can be tested deterministically too
    write_updater_prefs(&paths, &UpdaterPrefsFile { auto_update: true }).unwrap();
    // Keep window_visible=true -> unfocused visible window MUST NOT auto-reload, only reach `ready_to_switch`!
    let mut server = start_host_server_full(
        paths.clone(),
        Some(&im_origin),
        None,
        None,
        None,
        ui.clone(),
    )
    .await
    .unwrap();
    // Reset startup promotion to v1.3.2 to exercise online `check_for_updates` -> `apply_desktop_update`
    write_ui_active_file(&paths, &DesktopUiActiveFile::default()).unwrap();
    clear_startup_promotion_backup(&server.state, &im_origin);

    try_promote_staged_update_on_startup(&server.state, &im_origin, None);
    assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");
    let published = manifest_state.lock().unwrap().clone();
    let mut untrusted = published.clone();
    untrusted["version"] = json!("1.3.2");
    untrusted["sha256"] = json!(sha_v1);
    let mirror = format!("{im_origin}/mirror/");
    untrusted["release_base_url"] = json!(mirror);
    untrusted["download_url"] = json!(format!("{mirror}{pkg}"));
    untrusted["installer"]["download_url"] = json!(format!("{mirror}{inst_name}"));
    for (rejected, expected_code) in [
        (json!("{"), "manifest_verification_failed"),
        (untrusted, "release_source_untrusted"),
    ] {
        *manifest_state.lock().unwrap() = rejected;
        let failure = check_for_updates(server.state.clone(), true).await;
        assert_eq!(failure.phase, "failed");
        assert_eq!(failure.error_code.as_deref(), Some(expected_code));
        assert_eq!(failure.current_version, "1.3.2");
    }
    *manifest_state.lock().unwrap() = published;
    let snap1 = check_for_updates(server.state.clone(), true).await;
    assert_eq!(snap1.phase, "ready_to_switch");
    assert_eq!(snap1.current_version, "1.3.2");
    assert_eq!(snap1.target.as_ref().unwrap().version, "1.4.0");
    let gen_before = snap1.reload_generation;
    let hot_offer = fs::read(advertised_manifest_path(&paths, &im_origin)).unwrap();

    // Apply hot switch while foreign_owner node exists on disk -> switches UI to 1.4.0 WITHOUT touching foreign `.desktop-active.json`!
    let snap2 = apply_desktop_update(server.state.clone(), None).await.unwrap();
    assert_eq!(snap2.phase, "switching");
    finish_ui_boot(&server.state, &im_origin, &sha_v2, false);
    assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");
    check_for_updates(server.state.clone(), true).await;
    apply_desktop_update(server.state.clone(), None).await.unwrap();
    finish_ui_boot(&server.state, &im_origin, &sha_v2, true);
    let snap2 = build_updater_snapshot(&server.state);
    assert_eq!(snap2.phase, "up_to_date");
    assert_eq!(snap2.current_version, "1.4.0");
    assert_eq!(snap2.just_updated_version.as_deref(), Some("1.4.0"));
    assert!(snap2.reload_generation > gen_before);
    let foreign_after: Value = serde_json::from_str(&fs::read_to_string(&foreign_active_path).unwrap()).unwrap();
    assert_eq!(foreign_after["version"], json!("1.3.2"), "Foreign node pointer must remain untouched");

    // Now publish shell_protocol=2 installer manifest -> seamless download, SHA-256 verify, and launch log!
    {
        let mut m = manifest_state.lock().unwrap();
        m["version"] = json!("2.0.0");
        m["sha256"] = json!("3".repeat(64));
        m["shell_protocol"] = json!(CURRENT_DESKTOP_SHELL_PROTOCOL + 1);
    }
    let snap3 = check_for_updates(server.state.clone(), true).await;
    assert_eq!(snap3.phase, "available");
    assert_eq!(snap3.mode, Some(UpdaterMode::Installer));

    let _ = apply_desktop_update(server.state.clone(), None).await.unwrap();
    for _ in 0..40 {
        if build_updater_snapshot(&server.state).phase == "installer_ready" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let snap4 = build_updater_snapshot(&server.state);
    assert_eq!(snap4.phase, "installer_ready");

    #[cfg(target_os = "macos")]
    {
        let dmg = paths.desktop_home.join("cache/installers").join(format!("{fake_installer_sha}-{inst_name}"));
        let marker = dmg.with_extension("manual-install");
        fs::write(&marker, []).unwrap();
        let restored = check_for_updates(server.state.clone(), true).await;
        assert_eq!(restored.phase, "installer_ready");
        assert_eq!(restored.error_code.as_deref(), Some("installer_launch_failed"));
        assert_eq!(manual_install_error(&dmg.with_file_name("different.dmg")), None);
        fs::remove_file(marker).unwrap();
        assert!(check_for_updates(server.state.clone(), true).await.error_code.is_none());
    }
    std::env::set_var("CREWDEN_SUPPRESS_OS_OPEN", "1");
    let client = reqwest::Client::new();
    let open_installer = || client.post(format!("http://127.0.0.1:{}/desktop/v1/updater/open-installer", server.port))
        .header("cookie", format!("__crewden_desktop_cap={}", server.state.cap_token));
    let before = fs::read(paths.open_actions_log_path()).unwrap_or_default();
    assert_eq!(open_installer().send().await.unwrap().status(), reqwest::StatusCode::UNSUPPORTED_MEDIA_TYPE);
    assert_eq!(fs::read(paths.open_actions_log_path()).unwrap_or_default(), before);
    let opened = open_installer().json(&json!({})).send().await.unwrap();
    assert!(opened.status().is_success());
    let actions_raw = fs::read_to_string(paths.open_actions_log_path()).unwrap();
    assert!(actions_raw.contains("launch_installer"));
    assert!(actions_raw.contains(&fake_installer_sha));

    // Pause the blocking worker inside the verification window. Poll the same-origin
    // check through admission, keeping any pending request alive until launch returns.
    let pause_verification = || {
        let (entered, verifying) = tokio::sync::oneshot::channel();
        let (resume, gate) = std::sync::mpsc::channel();
        server.state.updater.by_origin.lock().unwrap().get_mut(&im_origin).unwrap()
            .verification_gate = Some((entered, gate));
        (verifying, resume)
    };
    let (verifying, resume) = pause_verification();
    let check = check_for_updates(server.state.clone(), false);
    tokio::pin!(check);
    let (opened, checked) = tokio::join!(
        open_installer_with(server.state.clone(), |_| Ok(None)),
        async {
            verifying.await.unwrap();
            let checked = futures_util::poll!(&mut check);
            resume.send(()).unwrap();
            checked
        }
    );
    assert_eq!(opened.unwrap().phase, "installer_ready");
    let std::task::Poll::Ready(checked) = checked else { panic!("check started during install") };
    assert_eq!(checked.phase, "installer_ready");
    assert_eq!(checked.target.unwrap().version, snap4.target.unwrap().version);

    // Simulate Setup acknowledging launch and returning 4 while the host is still alive.
    let installing = open_installer_with(server.state.clone(), |_| {
        std::process::Command::new("node")
            .args(["-e", "setTimeout(() => process.exit(4), 400)"])
            .spawn().map(Some).map_err(|e| e.to_string())
    }).await.unwrap();
    assert_eq!(installing.phase, "switching");
    assert!(open_downloaded_installer(server.state.clone()).await.is_err());
    tokio::time::timeout(Duration::from_secs(10), async {
        while build_updater_snapshot(&server.state).phase == "switching" {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }).await.unwrap();
    let failed = build_updater_snapshot(&server.state);
    assert_eq!(failed.phase, "failed");
    assert_eq!(failed.error_code.as_deref(), Some("installer_launch_failed"));
    apply_desktop_update(server.state.clone(), None).await.unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        while build_updater_snapshot(&server.state).phase != "installer_ready" {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }).await.unwrap();

    // The file may disappear between verification and the user's install click.
    fs::remove_file(paths.desktop_home.join("cache/installers").join(format!("{fake_installer_sha}-{inst_name}"))).unwrap();
    assert!(open_downloaded_installer(server.state.clone()).await.is_err());
    let failure = build_updater_snapshot(&server.state);
    assert_eq!(failure.phase, "failed");
    assert_eq!(failure.error_code.as_deref(), Some("installer_launch_failed"));
    apply_desktop_update(server.state.clone(), None).await.unwrap();
    for _ in 0..40 {
        if build_updater_snapshot(&server.state).phase == "installer_ready" { break; }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(build_updater_snapshot(&server.state).phase, "installer_ready");

    // Returning to the same origin and manifest must not revive a stale click.
    let (verifying, resume) = pause_verification();
    let (stale, ()) = tokio::join!(
        open_installer_with(server.state.clone(), |_| panic!("launched across contexts")),
        async {
            verifying.await.unwrap();
            crate::host_server::apply_server_switch(&server.state, "https://other.invalid").unwrap();
            crate::host_server::apply_server_switch(&server.state, &im_origin).unwrap();
            resume.send(()).unwrap();
        }
    );
    assert_eq!(stale.unwrap_err(), "Update target changed");
    assert_eq!(check_for_updates(server.state.clone(), true).await.phase, "installer_ready");

    let shutdown = server.state.shutdown_tx.lock().unwrap().take();
    let stopped = open_installer_with(server.state.clone(), |_| panic!("launched during shutdown")).await;
    assert_eq!(stopped.unwrap_err(), "Already shutting down");
    *server.state.shutdown_tx.lock().unwrap() = shutdown;
    assert_eq!(check_for_updates(server.state.clone(), true).await.phase, "installer_ready");

    // Verify startup promotion rollback restores previous bundle and blocks re-promotion of broken sha
    write_ui_active_file(&paths, &DesktopUiActiveFile::default()).unwrap();
    fs::remove_dir_all(&foreign_conn).unwrap();
    fs::write(advertised_manifest_path(&paths, &im_origin), hot_offer).unwrap();
    try_promote_staged_update_on_startup(&server.state, &im_origin, None);
    assert_eq!(
        resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version,
        "1.4.0"
    );
    assert!(rollback_startup_promotion_if_needed(&server.state, &im_origin));
    assert_eq!(
        resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version,
        "1.3.2"
    );
    assert_eq!(
        build_updater_snapshot(&server.state).error_code.as_deref(),
        Some("switch_rolled_back")
    );

    // Verify real multi-line `js-yaml` `config.yaml` startup promotion, rollback, and `on_internal_reload_assets` sync!
    assert_eq!(
        parse_node_owner_id_from_config(
            "agents:\n  - agent_id: a1\n    user_id: wrong-nested\nnode:\n  node_id: computer-1234\n  user_id: owner-alice # comment\n  node_name: Studio-Mac\n"
        ),
        Some("owner-alice".to_string())
    );
    assert_eq!(
        parse_node_owner_id_from_config("node:\n  user_id: 'owner''s-id'\n"),
        Some("owner's-id".to_string())
    );
    assert_eq!(
        parse_node_owner_id_from_config("node:\n  user_id: \"owner-quoted\"\n"),
        Some("owner-quoted".to_string())
    );
    assert_eq!(
        parse_node_owner_id_from_config("node:\n  user_id: ''\n"),
        None
    );

    // Clear rollback_blocked and plant a real YAML `config.yaml` owned by `owner-alice`
    write_ui_active_file(&paths, &DesktopUiActiveFile::default()).unwrap();
    server.state.sessions.write().unwrap().by_origin.insert(
        im_origin.clone(),
        crate::config::StoredSessionEntry {
            refresh_token: "rt-1".to_string(),
            user_id: "owner-alice".to_string(),
            owner_id: "owner-alice".to_string(),
            username: "alice".to_string(),
            updated_at: 1,
            cached_user: None,
        },
    );
    let alice_conn = paths.connection_dir(&im_origin).unwrap();
    fs::create_dir_all(&alice_conn).unwrap();
    fs::write(
        alice_conn.join("config.yaml"),
        "node:\n  node_id: node-alice\n  user_id: owner-alice\n  node_name: Alice-Mac\nim_service:\n  url: http://127.0.0.1\n  token: tok\n",
    )
    .unwrap();
    let alice_active_path = alice_conn.join(".desktop-active.json");
    write_private_json(
        &alice_active_path,
        &json!({
            "managed_by": "crewden-desktop",
            "version": "1.3.2",
            "sha256": sha_v1,
            "version_root": root_v1.to_string_lossy()
        }),
    )
    .unwrap();

    try_promote_staged_update_on_startup(&server.state, &im_origin, Some("owner-alice"));
    assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.4.0");
    assert_eq!(resolve_active_bundle(&paths, &im_origin, None).unwrap().version, "1.4.0");

    // Startup failure rolls back BOTH `desktop-ui-active.json` AND `.desktop-active.json`!
    assert!(rollback_startup_promotion_if_needed(&server.state, &im_origin));
    assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");
    assert_eq!(resolve_active_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");

    // Remote upgrade via `.desktop-active.json` + `on_internal_reload_assets` advances UI to 1.4.0,
    // and subsequent worker rollback to 1.3.2 syncs UI back to 1.3.2 and clears `just_updated`!
    remember_served_ui(&paths, &im_origin, &resolve_active_ui_bundle(&paths, &im_origin, None).unwrap());
    let root_v2 = paths.desktop_home.join("versions").join(&sha_v2);
    write_private_json(
        &alice_active_path,
        &json!({
            "managed_by": "crewden-desktop",
            "version": "1.4.0",
            "sha256": sha_v2,
            "version_root": root_v2.to_string_lossy()
        }),
    )
    .unwrap();
    let generation = server.state.updater.reload_generation.load(Ordering::SeqCst);
    on_internal_reload_assets(&server.state, "https://previous.example");
    assert_eq!(server.state.updater.reload_generation.load(Ordering::SeqCst), generation);
    on_internal_reload_assets(&server.state, &im_origin);
    assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.4.0");
    assert_eq!(build_updater_snapshot(&server.state).phase, "switching");
    finish_ui_boot(&server.state, &im_origin, &sha_v2, true);
    assert_eq!(build_updater_snapshot(&server.state).just_updated_version.as_deref(), Some("1.4.0"));

    write_private_json(
        &alice_active_path,
        &json!({
            "managed_by": "crewden-desktop",
            "version": "1.3.2",
            "sha256": sha_v1,
            "version_root": root_v1.to_string_lossy()
        }),
    )
    .unwrap();
    on_internal_reload_assets(&server.state, &im_origin);
    assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");
    assert_eq!(build_updater_snapshot(&server.state).just_updated_version, None);

    // Verify `capsule` dismiss + `reopen_capsule` host-synced roundtrip
    {
        let mut map = server.state.updater.by_origin.lock().unwrap();
        let rt = map.entry(im_origin.clone()).or_default();
        rt.phase = "ready_to_switch".to_string();
        rt.mode = Some(UpdaterMode::HotBundle);
        let parsed_m = serde_json::from_value::<Value>(manifest_state.lock().unwrap().clone()).unwrap();
        let mut m140 = parsed_m;
        m140["version"] = json!("1.4.0");
        m140["sha256"] = json!(sha_v2);
        m140["shell_protocol"] = json!(CURRENT_DESKTOP_SHELL_PROTOCOL);
        rt.target = parse_desktop_release_manifest(
            &m140,
            &plat,
            &TrustedReleaseConfig {
                trusted_bases: vec![release_base.trim_end_matches('/').to_string()],
                allow_private_http: true,
            },
        );
    }
    let dismissed = dismiss_updater_notice(&server.state, "capsule");
    assert!(dismissed.capsule_dismissed);
    let reopened = dismiss_updater_notice(&server.state, "reopen_capsule");
    assert!(!reopened.capsule_dismissed);

    let _ = server.take_shutdown_receiver();
}

#[tokio::test]
async fn solo_hot_bundle_switch_rolls_back_dual_pointers_and_blocks_broken_bundle() {
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();

    let make_ui_version = |sha: &str, version: &str| -> PathBuf {
        let root = paths.desktop_home.join("versions").join(sha);
        let node_path = root.join(crate::local_node::node_rel_path());
        fs::create_dir_all(node_path.parent().unwrap()).unwrap();
        fs::create_dir_all(root.join("ui/frontend")).unwrap();
        fs::write(&node_path, b"stub-node").unwrap();
        fs::write(
            root.join("ui/frontend/index.html"),
            format!("<!doctype html><html><head><title>{version}</title></head><body>{version}</body></html>"),
        )
        .unwrap();
        fs::write(root.join(".ready"), format!("{sha}\n")).unwrap();
        root
    };

    let sha_v1 = "11".repeat(32);
    let sha_v2_broken = "22".repeat(32);
    let root_v1 = make_ui_version(&sha_v1, "1.0.0");
    // Both v1 and v2_broken omit `apps/im-server/lib/main.js` here so `execute_solo_hot_bundle_switch`
    // deterministically triggers the rollback branch without spawning external Node processes,
    // and records `switch_rolled_back` + restores both `desktop-ui-active.json` and `solo-local/.desktop-active.json`!
    let _root_v2 = make_ui_version(&sha_v2_broken, "1.1.0");

    let mut server = crate::host_server::start_host_server_full(
        paths.clone(),
        Some("https://placeholder.example.com"),
        None,
        None,
        None,
        Arc::new(crate::NoopUiBridge::default()),
    )
    .await
    .unwrap();

    let epoch = {
        let mut cfg = server.state.host_config.write().unwrap();
        cfg.workspace_mode = crate::config::WorkspaceMode::Solo;
        cfg.solo_im_port = crate::config::DEFAULT_SOLO_IM_PORT;
        cfg.im_origin = format!("http://127.0.0.1:{}", crate::config::DEFAULT_SOLO_IM_PORT);
        cfg.context_epoch = 5;
        cfg.context_epoch
    };

    // Seed active pointers for `solo://local` at `v1`
    let mut ui_active = read_ui_active_file(&paths);
    ui_active.origins.insert(
        crate::config::SOLO_STORAGE_KEY.to_string(),
        DesktopUiOriginPointer {
            version: "1.0.0".to_string(),
            sha256: sha_v1.clone(),
            version_root: root_v1.to_string_lossy().to_string(),
            updated_at_epoch: 100,
        },
    );
    write_ui_active_file(&paths, &ui_active).unwrap();

    let solo_active_path = paths.desktop_active_path(crate::config::SOLO_STORAGE_KEY).unwrap();
    write_private_json(
        &solo_active_path,
        &json!({
            "managed_by": "crewden-desktop",
            "version": "1.0.0",
            "sha256": sha_v1,
            "version_root": root_v1.to_string_lossy(),
            "ui_root": root_v1.join("ui").to_string_lossy(),
            "user_stopped": true
        }),
    )
    .unwrap();

    let target = VerifiedDesktopManifest {
        version: "1.1.0".to_string(),
        source_commit: "aa".repeat(20),
        sha256: sha_v2_broken.clone(),
        download_url: "https://github.com/Mrchen116/nano-multiagent/releases/download/v1.1.0/pkg.json".to_string(),
        package: "pkg.json".to_string(),
        platform: format!("desktop-{}", current_desktop_platform_id()),
        size: 512,
        updater_protocol: CURRENT_UPDATER_PROTOCOL,
        data_epoch: CURRENT_DATA_EPOCH,
        shell_protocol: CURRENT_DESKTOP_SHELL_PROTOCOL,
        installer: VerifiedPlatformInstaller {
            download_url: "https://github.com/Mrchen116/nano-multiagent/releases/download/v1.1.0/Crewden.dmg".to_string(),
            filename: "Crewden.dmg".to_string(),
            sha256: "33".repeat(32),
            size: 1024,
        },
        release_notes: None,
        macos_distribution: None,
        release_base_url: None,
    };

    let snap = execute_solo_hot_bundle_switch(&server.state, epoch, &target)
        .await
        .unwrap();
    assert_eq!(snap.phase, "failed");
    assert_eq!(snap.error_code.as_deref(), Some("switch_rolled_back"));
    assert!(!server.state.is_solo_update_paused());

    // Verify both UI pointer and `connections/solo-local/.desktop-active.json` rolled back to v1 (1.0.0)!
    let after_ui = read_ui_active_file(&paths);
    assert_eq!(
        after_ui.origins[crate::config::SOLO_STORAGE_KEY].version,
        "1.0.0"
    );
    assert_eq!(
        after_ui.origins[crate::config::SOLO_STORAGE_KEY].sha256,
        sha_v1
    );
    assert_eq!(
        after_ui
            .rollback_blocked
            .get(crate::config::SOLO_STORAGE_KEY)
            .map(String::as_str),
        Some(sha_v2_broken.as_str())
    );

    let after_node: Value =
        serde_json::from_str(&fs::read_to_string(&solo_active_path).unwrap()).unwrap();
    assert_eq!(after_node["version"], json!("1.0.0"));
    assert_eq!(after_node["sha256"], json!(sha_v1));
    assert_eq!(after_node["user_stopped"], json!(true));

    // G1-F2 regression: if 30s WebView boot watchdog triggers rollback while a concurrent
    // Solo -> Remote switch holds `solo_transition_lock`, the queued rollback task must
    // re-check `is_solo()` after acquiring the lock and never touch Solo state or Remote notification session.
    let mut ui_watchdog = read_ui_active_file(&paths);
    ui_watchdog.previous_ui.insert(
        crate::config::SOLO_STORAGE_KEY.to_string(),
        DesktopUiOriginPointer {
            version: "1.0.0".to_string(),
            sha256: sha_v1.clone(),
            version_root: root_v1.to_string_lossy().to_string(),
            updated_at_epoch: 100,
        },
    );
    ui_watchdog.origins.insert(
        crate::config::SOLO_STORAGE_KEY.to_string(),
        DesktopUiOriginPointer {
            version: "1.1.0".to_string(),
            sha256: sha_v2_broken.clone(),
            version_root: _root_v2.to_string_lossy().to_string(),
            updated_at_epoch: 110,
        },
    );
    write_ui_active_file(&paths, &ui_watchdog).unwrap();

    let solo_lock_guard = server.state.solo_transition_lock.lock().await;
    finish_ui_boot(
        &server.state,
        crate::config::SOLO_STORAGE_KEY,
        &sha_v2_broken,
        false,
    );
    {
        let mut cfg = server.state.host_config.write().unwrap();
        cfg.workspace_mode = crate::config::WorkspaceMode::Remote;
        cfg.im_origin = "https://team.example.com".to_string();
        cfg.context_epoch += 1;
    }
    server.state.set_solo_ready();
    let remote_session = crate::notifications::ActiveDaemonSession {
        storage_key: "https://team.example.com".to_string(),
        im_origin: "https://team.example.com".to_string(),
        session: crate::config::StoredSessionEntry {
            user_id: "u_remote".to_string(),
            owner_id: "u_remote".to_string(),
            username: "team_admin".to_string(),
            refresh_token: "rt_remote".to_string(),
            updated_at: 200,
            cached_user: None,
        },
    };
    server.state.set_notification_session(Some(remote_session));
    drop(solo_lock_guard);
    // Acquire and drop `solo_transition_lock` once more to guarantee the spawned rollback task ran to completion.
    let _drain = server.state.solo_transition_lock.lock().await;
    drop(_drain);
    assert_eq!(
        server
            .state
            .session_tx
            .borrow()
            .as_ref()
            .map(|s| s.storage_key.as_str()),
        Some("https://team.example.com"),
    );
    assert!(matches!(
        *server.state.solo_status.read().unwrap(),
        crate::local_im::SoloStartupState::Ready
    ));

    let _ = server.take_shutdown_receiver();
}
