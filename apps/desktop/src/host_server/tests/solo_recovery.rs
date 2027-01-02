use super::*;

#[tokio::test]
async fn solo_dual_key_read_history_proxy_403_refresh_auto_heal_and_r2_r2_cancel_switch() {
    use axum::{http::HeaderMap as AxumHeaders, routing::post, Json, Router};
    use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrd};
    use tempfile::tempdir;

    let expected_secret = "9f".repeat(32);
    let secret_for_mock = expected_secret.clone();
    let refresh_calls = Arc::new(AtomicUsize::new(0));
    let bootstrap_calls = Arc::new(AtomicUsize::new(0));
    let refresh_c = refresh_calls.clone();
    let boot_c = bootstrap_calls.clone();

    let mock_solo_im = Router::new()
        .route(
            "/im/v1/auth/refresh",
            post(move |Json(body): Json<Value>| {
                let rc = refresh_c.clone();
                async move {
                    rc.fetch_add(1, AtomicOrd::SeqCst);
                    if body["refresh_token"].as_str() == Some("healed-refresh-token") {
                        return (
                            StatusCode::OK,
                            Json(json!({
                                "access_token": "healed-access-token",
                                "refresh_token": "healed-refresh-token",
                                "user": {
                                    "id": "u-solo-1",
                                    "username": "local",
                                    "owner_id": "u-solo-1",
                                    "display_name": "我",
                                    "locale": "zh-CN",
                                    "default_entry_node_id": null,
                                    "owned_node_ids": [],
                                    "created_at": "2026-12-01T00:00:00Z",
                                    "membership_status": "active", "team_role": "member",
                                    "is_company_admin": false,
                                    "personal_space_enabled": true
                                }
                            })),
                        );
                    }
                    // Simulate 30-day refresh token expiration -> 401
                    (
                        StatusCode::UNAUTHORIZED,
                        Json(json!({ "detail": "Refresh token expired" })),
                    )
                }
            }),
        )
        .route(
            "/im/v1/auth/solo-bootstrap",
            post(move |headers: AxumHeaders| {
                let bc = boot_c.clone();
                let expected = secret_for_mock.clone();
                async move {
                    let got = headers
                        .get("x-crewden-solo-bootstrap")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if got != expected {
                        return (
                            StatusCode::FORBIDDEN,
                            Json(json!({ "detail": "Invalid Solo bootstrap secret" })),
                        );
                    }
                    bc.fetch_add(1, AtomicOrd::SeqCst);
                    (
                        StatusCode::OK,
                        Json(json!({
                            "access_token": "healed-access-token",
                            "refresh_token": "healed-refresh-token",
                            "user": {
                                "id": "u-solo-1",
                                "username": "local",
                                "owner_id": "u-solo-1",
                                "display_name": "我",
                                "locale": "zh-CN",
                                "default_entry_node_id": null,
                                "owned_node_ids": [],
                                "created_at": "2026-12-01T00:00:00Z",
                                "membership_status": "active", "team_role": "member",
                                "is_company_admin": false,
                                "personal_space_enabled": true
                            }
                        })),
                    )
                }
            }),
        );
    let im_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let im_port = im_listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let _ = axum::serve(im_listener, mock_solo_im).await;
    });

    let tmp = tempdir().unwrap();
    let fake_repo = tmp.path().join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head></head><body>solo</body></html>",
    )
    .unwrap();
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    fs::write(fake_repo.join("apps/node/lib/cli.js"), "// stub").unwrap();
    fs::create_dir_all(fake_repo.join("apps/im-server/lib")).unwrap();
    fs::write(fake_repo.join("apps/im-server/lib/main.js"), "// stub").unwrap();

    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();
    // Start initially in Remote mode, then put state into ready Solo mode pointing at `mock_solo_im`
    let host = start_host_server_full(
        paths.clone(),
        Some("https://team.example.com"),
        None,
        Some(fake_repo),
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();

    let runtime_origin = format!("http://127.0.0.1:{}", im_port);
    {
        let mut cfg = host.state.host_config.write().unwrap();
        cfg.workspace_mode = WorkspaceMode::Solo;
        cfg.solo_im_port = im_port;
        cfg.im_origin = runtime_origin.clone();
        cfg.last_remote_im_origin = Some("https://team.example.com".to_string());
    }
    host.state.set_solo_ready();

    // Attach a dummy long-lived child process handle with the in-memory bootstrap_secret so `rebootstrap_active_solo_session` works.
    #[cfg(unix)]
    let dummy_child = std::process::Command::new("sleep").arg("30").spawn().unwrap();
    #[cfg(windows)]
    let dummy_child = std::process::Command::new("ping")
        .args(["-n", "30", "127.0.0.1"])
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let dummy_pid = dummy_child.id();
    *host.state.solo_im.lock().unwrap() = Some(crate::local_im::ManagedSoloImProcess {
        child: dummy_child,
        stdin_guard: None,
        pid: dummy_pid,
        port: im_port,
        lan_enabled: false,
        runtime_origin: runtime_origin.clone(),
        bootstrap_secret: expected_secret,
        version_root: tmp.path().to_path_buf(),
        #[cfg(windows)]
        job_handle: None,
    });

    persist_auth_session_from_im(
        &host.state,
        SOLO_STORAGE_KEY,
        &json!({
            "access_token": "old-at",
            "refresh_token": "expired-30d-rt",
            "user": {
                "id": "u-solo-1",
                "username": "local",
                "owner_id": "u-solo-1",
                "display_name": "我",
                "locale": "zh-CN",
                "default_entry_node_id": null,
                "owned_node_ids": [],
                "created_at": "2026-12-01T00:00:00Z",
                "membership_status": "active", "team_role": "member",
                "is_company_admin": false
            }
        }),
        None,
    )
    .unwrap();

    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let cap_cookie = format!("{}={}", CAP_COOKIE_NAME, host.state.cap_token);
    let client = reqwest::Client::new();

    // 1. D4.3: WebView proxy blocks `/im/v1/auth/solo-bootstrap` AND `/im/v1/auth/solo-access-policy` (plus percent-encoded variants) with 403!
    for blocked_path in [
        "/im/v1/auth/solo-bootstrap",
        "/im/v1/auth/%73olo-bootstrap",
        "/im/v1/auth/solo-access-policy",
        "/im/v1/auth/%73olo-access-policy",
    ] {
        let res = client
            .put(format!("{}{}", host_origin, blocked_path))
            .header("Origin", &host_origin)
            .header("Cookie", &cap_cookie)
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::FORBIDDEN, "PUT {blocked_path}");
        let post_res = client
            .post(format!("{}{}", host_origin, blocked_path))
            .header("Origin", &host_origin)
            .header("Cookie", &cap_cookie)
            .json(&json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(post_res.status(), reqwest::StatusCode::FORBIDDEN, "POST {blocked_path}");
    }

    // 2. D4.4: 30-day refresh token 401 auto-heals via in-memory `solo-bootstrap` without clearing `sessions.by_origin["solo://local"]`!
    let refresh_res = client
        .post(format!("{}/im/v1/auth/refresh", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(refresh_res.status(), reqwest::StatusCode::OK);
    let refresh_body: Value = refresh_res.json().await.unwrap();
    assert_eq!(refresh_body["access_token"], json!("healed-access-token"));
    assert!(refresh_body.get("refresh_token").is_none(), "refresh_token must never leak to WebView");
    assert!(refresh_calls.load(AtomicOrd::SeqCst) >= 1);
    assert_eq!(bootstrap_calls.load(AtomicOrd::SeqCst), 1);
    assert_eq!(
        host.state.sessions.read().unwrap().by_origin[SOLO_STORAGE_KEY].refresh_token,
        "healed-refresh-token"
    );

    // 3. Dual-key `read_history`: write history on port `im_port`, then change Solo port to `18098` -> history survives 100%!
    let state_before: Value = client
        .get(format!("{}/desktop/v1/read-history/state", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let gen = state_before["generation"].as_str().unwrap().to_string();
    assert_eq!(state_before["im_origin"], json!(runtime_origin));

    let write_res = client
        .post(format!("{}/desktop/v1/read-history/write", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .json(&json!({
            "generation": gen,
            "action": "read",
            "conversation_id": "conv-solo-keep",
            "title": "本机笔记",
            "role": "member",
            "revision": 1,
            "messages": [{
                "id": "msg-1",
                "root_id": null,
                "author": "小助理",
                "text": "端口变更后历史依然完整保留",
                "created_at": "2026-12-10T00:00:00Z",
                "position": 1
            }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(write_res.status(), reqwest::StatusCode::OK);

    // Drift Solo IM port to 18098 while keeping `workspace_mode = Solo` (`storage_key = "solo://local"`)
    {
        let mut cfg = host.state.host_config.write().unwrap();
        cfg.solo_im_port = 18098;
        cfg.im_origin = "http://127.0.0.1:18098".to_string();
    }
    let state_after: Value = client
        .get(format!("{}/desktop/v1/read-history/state", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(state_after["im_origin"], json!("http://127.0.0.1:18098"));
    assert_eq!(state_after["conversations"].as_array().unwrap().len(), 1);
    assert_eq!(state_after["conversations"][0]["conversation_id"], json!("conv-solo-keep"));

    // 4. R2-R1 & R2-R2: Simulate an in-flight `SoloStarting` task holding `solo_transition_lock` until cancelled,
    // and verify `PUT /desktop/v1/server` fires the cancellation watch channel BEFORE acquiring `solo_transition_lock`!
    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    *host.state.solo_start_cancel.lock().unwrap() = Some(cancel_tx);
    *host.state.solo_status.write().unwrap() = SoloStartupState::Starting;
    let state_for_holder = host.state.clone();
    let holder = tokio::spawn(async move {
        let _guard = state_for_holder.solo_transition_lock.lock().await;
        // Would block for 30s unless R2-R2 sends cancel signal BEFORE waiting on `solo_transition_lock`!
        tokio::select! {
            _ = cancel_rx.changed() => {}
            _ = tokio::time::sleep(Duration::from_secs(30)) => panic!("R2-R2 cancel signal was not fired before acquiring lock!"),
        }
    });
    // Give spawned task a moment to acquire `solo_transition_lock`.
    tokio::time::sleep(Duration::from_millis(30)).await;

    let switch_res = tokio::time::timeout(
        Duration::from_secs(15),
        client
            .put(format!("{}/desktop/v1/server", host_origin))
            .header("Origin", &host_origin)
            .header("Cookie", &cap_cookie)
            .json(&json!({ "mode": "remote", "im_origin": "https://team-next.example.com" }))
            .send(),
    )
    .await
    .expect("PUT /desktop/v1/server should not deadlock behind SoloStarting")
    .unwrap();
    assert_eq!(switch_res.status(), reqwest::StatusCode::OK);
    let switch_ctx: Value = switch_res.json().await.unwrap();
    assert!(super::desktop_http::valid_context_reply(&switch_ctx));
    assert_eq!(switch_ctx["workspace_mode"], json!("remote"));
    assert_eq!(switch_ctx["storage_key"], json!("https://team-next.example.com"));
    assert_eq!(switch_ctx["im_origin"], json!("https://team-next.example.com"));
    holder.await.unwrap();
    // Solo session & history remain preserved on disk under "solo://local" after switching to Remote!
    assert!(host.state.sessions.read().unwrap().by_origin.contains_key(SOLO_STORAGE_KEY));

    // 5. G1-F3 regression: `stop_solo_node_only` must serialize behind `node_lifecycle` BEFORE checking
    // `.desktop-active.json`, so an in-flight first-boot `local-admin connect` never escapes teardown.
    let solo_active_path = host.state.paths.desktop_active_path(SOLO_STORAGE_KEY).unwrap();
    assert!(!solo_active_path.is_file());
    let lock_released = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let lock_for_thread = host.state.node_lifecycle_lock(SOLO_STORAGE_KEY);
    let released_for_thread = lock_released.clone();
    let lock_holder = std::thread::spawn(move || {
        let _g = lock_for_thread.lock().unwrap();
        locked_tx.send(()).unwrap();
        std::thread::sleep(Duration::from_millis(60));
        released_for_thread.store(true, std::sync::atomic::Ordering::SeqCst);
    });
    locked_rx.recv().unwrap();
    let _ = stop_solo_node_only(&host.state).await;
    assert!(
        lock_released.load(std::sync::atomic::Ordering::SeqCst),
        "stop_solo_node_only returned before in-flight node_lifecycle holder finished"
    );
    lock_holder.join().unwrap();
}
