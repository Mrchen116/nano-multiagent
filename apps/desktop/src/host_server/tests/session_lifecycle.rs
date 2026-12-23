use super::*;

#[tokio::test]
async fn notification_clicks_and_late_updates_follow_the_active_service_and_user() {
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    fs::write(paths.notifications_log_path(), r#"{"title":"A","body":"synthetic preview"}"#).unwrap();
    let ui = Arc::new(NoopUiBridge::default());
    let origin = "http://127.0.0.1:1";
    let host = start_host_server(paths.clone(), Some(origin), None, ui.clone()).await.unwrap();
    assert!(!paths.notifications_log_path().exists());

    let login = |user: &str| json!({
        "user": {"id":user,"username":user,"owner_id":user,"display_name":user,"locale":"en",
            "default_entry_node_id":null,"owned_node_ids":[],"created_at":"now","membership_status":"active","team_role":"member","is_company_admin":false},
        "access_token":"access","refresh_token":user
    });
    let mut bad = login("A");
    bad["refresh_token"] = json!("");
    assert!(persist_auth_session_from_im(&host.state, origin, &bad, None).is_err());
    let mut bad = login("A");
    bad["user"].as_object_mut().unwrap().remove("default_entry_node_id");
    assert!(persist_auth_session_from_im(&host.state, origin, &bad, None).is_err());
    assert!(host.state.sessions.read().unwrap().by_origin.is_empty());
    persist_auth_session_from_im(&host.state, origin, &login("A"), None).unwrap();
    let a = host.state.session_tx.borrow().clone().unwrap();
    let link = a.notification_link("/chat/thread?thread=root");
    handle_deep_link_url(&host.state, link.as_str());
    assert_eq!(ui.pending_route.lock().unwrap().as_deref(), Some("/chat/thread?thread=root"));
    host.state.notification_center.upsert_conversation(
        &json!({"id":"old","title":"A title","unread_count":3}), ui.as_ref()
    );

    persist_auth_session_from_im(&host.state, origin, &login("B"), None).unwrap();
    handle_deep_link_url(&host.state, link.as_str());
    handle_deep_link_url(&host.state, "crewden-desktop://open?route=%2Fchat%2Flegacy-A");
    host.state.with_notification_session(&a, || panic!("late A notification"));
    assert!(ui.pending_route.lock().unwrap().is_none());
    assert!(host.state.notification_center.snapshot_maps().1.is_empty());
    assert_eq!(host.state.notification_center.unread(), 0);
    assert!(persist_auth_session_from_im(&host.state, origin, &login("A"), Some("A")).is_err());
    clear_auth_session_for_origin(&host.state, origin, Some("A"));
    let b = host.state.session_tx.borrow().clone().unwrap();
    assert_eq!(b.session.user_id, "B");

    let other = "http://127.0.0.1:2";
    persist_auth_session_from_im(&host.state, other, &login("B"), None).unwrap();
    apply_server_switch(&host.state, other).unwrap();
    handle_deep_link_url(&host.state, b.notification_link("/chat/b").as_str());
    assert!(ui.pending_route.lock().unwrap().is_none());
    let other_b = host.state.session_tx.borrow().clone().unwrap();
    let other_link = other_b.notification_link("/chat/new");
    handle_deep_link_url(&host.state, other_link.as_str());
    assert_eq!(ui.pending_route.lock().unwrap().as_deref(), Some("/chat/new"));

    clear_auth_session_for_origin(&host.state, other, None);
    handle_deep_link_url(&host.state, other_link.as_str());
    assert!(ui.pending_route.lock().unwrap().is_none());
    assert!(!paths.notifications_log_path().exists());
}

#[tokio::test]
async fn enforces_capability_cookie_origin_persists_port_preserves_503_and_hot_swaps_active_ui() {
    let tmp = tempfile::tempdir().unwrap();
    let fake_repo = tmp.path().join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
    fs::create_dir_all(fake_repo.join("packages/dsh-trajectory-viewer/dist")).unwrap();
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head></head><body>seed-v1</body></html>",
    )
    .unwrap();
    fs::write(
        fake_repo.join("packages/dsh-trajectory-viewer/dist/index.html"),
        "<!doctype html><html><body>traj-v1</body></html>",
    )
    .unwrap();
    fs::write(fake_repo.join("apps/node/lib/cli.js"), "").unwrap();

    let fail_503 = Arc::new(Mutex::new(false));
    let revoke_401 = Arc::new(Mutex::new(false));
    let im_port = spawn_fake_im(fail_503.clone(), revoke_401.clone()).await;
    let im_origin = format!("http://127.0.0.1:{}", im_port);

    let cli = DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        im_origin: Some(im_origin.clone()),
        dev_repo_root: Some(fake_repo.clone()),
        ..Default::default()
    };
    let paths = DesktopPaths::resolve(&cli).unwrap();
    let ui = Arc::new(NoopUiBridge::default());
    let host = start_host_server(paths.clone(), Some(&im_origin), Some(fake_repo.clone()), ui).await.unwrap();
    let port = host.port;

    let persisted: PersistedHostConfig =
        serde_json::from_str(&fs::read_to_string(paths.host_config_path()).unwrap()).unwrap();
    assert_eq!(persisted.persisted_port, port);

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();

    // 1. Missing capability cookie -> 403
    let no_cookie = client
        .get(format!("http://127.0.0.1:{}/desktop/v1/context", port))
        .send()
        .await
        .unwrap();
    assert_eq!(no_cookie.status(), reqwest::StatusCode::FORBIDDEN);

    // 2. Bootstrap issues HttpOnly; SameSite=Strict capability cookie
    let boot_res = client.get(&host.bootstrap_url).send().await.unwrap();
    assert_eq!(boot_res.status(), reqwest::StatusCode::TEMPORARY_REDIRECT);
    let set_cookie = boot_res
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    assert!(set_cookie.contains("HttpOnly"));
    assert!(set_cookie.contains("SameSite=Strict"));
    let cap_pair = set_cookie.split(';').next().unwrap().to_string();

    // 3. Foreign Origin header is rejected even WITH valid capability cookie!
    let bad_origin = client
        .get(format!("http://127.0.0.1:{}/desktop/v1/context", port))
        .header("Cookie", &cap_pair)
        .header("Origin", "https://evil.example")
        .send()
        .await
        .unwrap();
    assert_eq!(bad_origin.status(), reqwest::StatusCode::FORBIDDEN);

    // 4. Valid same-origin request succeeds and index.html injects window.__CREWDEN_DESKTOP__
    let html = client
        .get(format!("http://127.0.0.1:{}/chat", port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(html.contains("window.__CREWDEN_DESKTOP__="));
    assert!(html.contains("seed-v1"));

    // 5. Non-browser JSON login stores refresh_token on disk without leaking refresh_token to WebView
    let login_res = client
        .post(format!("http://127.0.0.1:{}/im/v1/auth/login", port))
        .header("Cookie", &cap_pair)
        .header("X-IM-Session", "browser")
        .json(&json!({ "username": "xiaolin", "password": "pw" }))
        .send()
        .await
        .unwrap();
    assert_eq!(login_res.status(), reqwest::StatusCode::OK);
    let login_body: Value = login_res.json().await.unwrap();
    assert_eq!(login_body["access_token"], "acc-1");
    assert!(login_body.get("refresh_token").is_none());

    // A previously installed CLI can fail parsing another owner's YAML before it identifies the owner.
    fs::write(fake_repo.join("apps/node/lib/cli.js"), "console.error('YAML error near token: SYNTHETIC_INSPECT_SECRET'); process.exit(1)").unwrap();
    let inspect_error = client
        .get(format!("http://127.0.0.1:{port}/desktop/v1/local-node/inspect"))
        .header("Cookie", &cap_pair)
        .bearer_auth("acc-1")
        .send()
        .await
        .unwrap();
    assert_eq!(inspect_error.status(), reqwest::StatusCode::INTERNAL_SERVER_ERROR);
    let error_body: Value = inspect_error.json().await.unwrap();
    assert_eq!(error_body["code"], "local_inspect_failed");
    assert!(!error_body.to_string().contains("SYNTHETIC_INSPECT_SECRET"));

    // 6. Upstream 5xx / network failure returns 503 AND preserves stored refresh_token!
    *fail_503.lock().unwrap() = true;
    let transient = client
        .post(format!("http://127.0.0.1:{}/im/v1/auth/refresh", port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(transient.status(), reqwest::StatusCode::SERVICE_UNAVAILABLE);

    *fail_503.lock().unwrap() = false;
    let recovered = client
        .post(format!("http://127.0.0.1:{}/im/v1/auth/refresh", port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(recovered.status(), reqwest::StatusCode::OK);

    // 7. Explicit 401 revokes stored refresh_token
    *revoke_401.lock().unwrap() = true;
    let revoked = client
        .post(format!("http://127.0.0.1:{}/im/v1/auth/refresh", port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(revoked.status(), reqwest::StatusCode::UNAUTHORIZED);
    *revoke_401.lock().unwrap() = false;
    let after_revoke = client
        .post(format!("http://127.0.0.1:{}/im/v1/auth/refresh", port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(after_revoke.status(), reqwest::StatusCode::UNAUTHORIZED);

    // 8. Hot-switching `.desktop-active.json` immediately serves v2 UI assets without restarting host!
    let v2_root = paths.desktop_home.join("versions/v2sha");
    fs::create_dir_all(v2_root.join("runtime/bin")).unwrap();
    fs::create_dir_all(v2_root.join("ui/frontend")).unwrap();
    fs::create_dir_all(v2_root.join("ui/trajectory")).unwrap();
    let node_marker = if cfg!(target_os = "windows") {
        v2_root.join("runtime/node.exe")
    } else {
        v2_root.join("runtime/bin/node")
    };
    fs::create_dir_all(node_marker.parent().unwrap()).unwrap();
    fs::write(&node_marker, b"").unwrap();
    fs::write(v2_root.join(".ready"), b"").unwrap();
    fs::write(
        v2_root.join("ui/frontend/index.html"),
        "<!doctype html><html><head></head><body>upgraded-v2</body></html>",
    )
    .unwrap();
    write_private_json(
        &paths.desktop_active_path(&im_origin).unwrap(),
        &json!({
            "managed_by": "crewden-desktop",
            "version": "2.0.0",
            "sha256": "v2sha",
            "version_root": v2_root.to_string_lossy(),
            "ui_root": v2_root.join("ui").to_string_lossy(),
        }),
    )
    .unwrap();

    let html_v2 = client
        .get(format!("http://127.0.0.1:{}/chat", port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(html_v2.contains("upgraded-v2"));
}

#[tokio::test]
async fn initial_setup_persists_session_and_strips_refresh_token_from_webview() {
    let tmp = tempfile::tempdir().unwrap();
    let fake_repo = tmp.path().join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
    fs::create_dir_all(fake_repo.join("packages/dsh-trajectory-viewer/dist")).unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head></head><body>setup-ready</body></html>",
    )
    .unwrap();

    let fail_503 = Arc::new(Mutex::new(false));
    let revoke_401 = Arc::new(Mutex::new(false));
    let im_port = spawn_fake_im(fail_503, revoke_401).await;
    let im_origin = format!("http://127.0.0.1:{im_port}");

    let cli = DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        im_origin: Some(im_origin.clone()),
        dev_repo_root: Some(fake_repo.clone()),
        ..Default::default()
    };
    let paths = DesktopPaths::resolve(&cli).unwrap();
    let ui = Arc::new(NoopUiBridge::default());
    let host = start_host_server(paths, Some(&im_origin), Some(fake_repo), ui).await.unwrap();
    let port = host.port;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();

    let boot_res = client.get(&host.bootstrap_url).send().await.unwrap();
    let cap_pair = boot_res
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    let setup_res = client
        .post(format!("http://127.0.0.1:{port}/im/v1/auth/setup"))
        .header("Cookie", &cap_pair)
        .header("X-IM-Session", "browser")
        .json(&json!({ "username": "root", "password": "strong-password-123", "display_name": "Root" }))
        .send()
        .await
        .unwrap();
    assert_eq!(setup_res.status(), reqwest::StatusCode::CREATED);
    let setup_body: Value = setup_res.json().await.unwrap();
    assert_eq!(setup_body["access_token"], "acc-setup-1");
    assert_eq!(setup_body["user"]["is_company_admin"], true);
    assert!(setup_body.get("refresh_token").is_none());

    // Stored refresh_token allows subsequent Desktop-managed session refresh.
    let refreshed = client
        .post(format!("http://127.0.0.1:{port}/im/v1/auth/refresh"))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(refreshed.status(), reqwest::StatusCode::OK);
    let refreshed_body: Value = refreshed.json().await.unwrap();
    assert_eq!(refreshed_body["user"]["id"], "u-admin");
    assert_eq!(refreshed_body["user"]["is_company_admin"], true);
    assert!(refreshed_body.get("refresh_token").is_none());
}
