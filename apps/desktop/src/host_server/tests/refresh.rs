use super::*;

#[tokio::test]
async fn late_attachment_authorization_cannot_cross_a_connection_change() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let started = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    let responder = {
        let started = started.clone();
        let release = release.clone();
        move || async move {
            started.notify_one();
            release.notified().await;
            Json(json!({"allowed":true}))
        }
    };
    let server = Router::new().route("/im/v1/agents/:id/trajectory/authorize-attachment", post(responder));
    let task = tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root:Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let host = start_host_server(paths,Some(&origin),None,Arc::new(NoopUiBridge::default())).await.unwrap();
    let ticket = LocalTrajectoryTicket {
        storage_key:origin.clone(), im_origin:origin,
        epoch:host.state.host_config.read().unwrap().context_epoch,
        agent_id:"agent".into(), session_id:"test".into(), owner_id:"owner".into(),
        node_epoch:1, access_token:"fixture".into(), bridge_endpoint:String::new(),
        expires_at:Instant::now()+Duration::from_secs(10),
    };
    let sources=json!([]);
    let (allowed,_) = tokio::join!(authorize_chat_attachment(&host.state,&ticket,&sources),async {
        tokio::time::timeout(Duration::from_secs(4),started.notified()).await.unwrap();
        apply_server_switch(&host.state,"http://127.0.0.1:1").unwrap();
        release.notify_one();
    });
    assert!(!allowed);
    task.abort();
}

#[tokio::test]
async fn concurrent_desktop_readers_share_a_refresh_but_later_reads_revalidate() {
    let port = spawn_fake_im(Arc::new(Mutex::new(false)), Arc::new(Mutex::new(false))).await;
    let origin = format!("http://127.0.0.1:{port}");
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let host = start_host_server(paths, Some(&origin), None, Arc::new(NoopUiBridge::default())).await.unwrap();
    host.state.sessions.write().unwrap().by_origin.insert(origin.clone(), StoredSessionEntry {
        user_id:"u-1".into(), owner_id:"u-1".into(), username:"xiaolin".into(),
        refresh_token:"ref-1".into(), updated_at:0, cached_user:None,
    });
    let (notification, window) = tokio::join!(
        refresh_stored_session_serialized(&host.state, &origin),
        refresh_stored_session_serialized(&host.state, &origin)
    );
    assert_eq!(notification.unwrap(), window.unwrap());
    assert_eq!(host.state.sessions.read().unwrap().by_origin[&origin].refresh_token, "ref-2");
    refresh_stored_session_serialized(&host.state, &origin).await.unwrap();
    assert_eq!(host.state.sessions.read().unwrap().by_origin[&origin].refresh_token, "ref-3");
}

#[tokio::test]
async fn previous_service_revocation_does_not_cancel_the_new_windows_refresh() {
    let started = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let origin_a = format!("http://{}", listener.local_addr().unwrap());
    let endpoint = Router::new().route("/im/v1/auth/refresh", post({
        let started = started.clone();
        let release = release.clone();
        move || async move {
            started.notify_one();
            release.notified().await;
            StatusCode::UNAUTHORIZED
        }
    }));
    tokio::spawn(async move { axum::serve(listener, endpoint).await.unwrap(); });
    let port = spawn_fake_im(Arc::new(Mutex::new(false)), Arc::new(Mutex::new(false))).await;
    let origin_b = format!("http://127.0.0.1:{port}");
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root:Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let host = start_host_server(paths, Some(&origin_a), None, Arc::new(NoopUiBridge::default())).await.unwrap();
    for origin in [&origin_a, &origin_b] {
        host.state.sessions.write().unwrap().by_origin.insert(origin.clone(), StoredSessionEntry {
            user_id:"u-1".into(), owner_id:"u-1".into(), username:"xiaolin".into(),
            refresh_token:"ref-1".into(), updated_at:0, cached_user:None,
        });
    }
    let old_caller = tokio::spawn({
        let state = host.state.clone();
        let origin = origin_a.clone();
        async move { refresh_stored_session_serialized(&state, &origin).await }
    });
    started.notified().await;
    // Switching windows can drop the caller while IM is still processing its request.
    old_caller.abort();
    {
        let mut config = host.state.host_config.write().unwrap();
        config.im_origin = origin_b.clone();
        config.context_epoch += 1;
    }
    let active = refresh_stored_session_serialized(&host.state, &origin_b);
    tokio::pin!(active);
    assert!(futures_util::poll!(&mut active).is_pending());
    release.notify_one();
    assert!(active.await.is_ok());
    let sessions = host.state.sessions.read().unwrap();
    assert!(!sessions.by_origin.contains_key(&origin_a));
    assert_eq!(sessions.by_origin[&origin_b].refresh_token, "ref-2");
    let log = std::fs::read_to_string(host.state.paths.host_log_path()).unwrap();
    assert!(log.contains(&format!("Cleared Desktop session for {origin_a}")), "log={log}");
}


#[tokio::test]
async fn refresh_flight_does_not_reuse_settled_flight_for_identical_token_or_after_503() {
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let fail_first = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let endpoint = Router::new().route("/im/v1/auth/refresh", post({
        let calls = calls.clone();
        let fail_first = fail_first.clone();
        move || {
            let calls = calls.clone();
            let fail_first = fail_first.clone();
            async move {
                let n = calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                if fail_first.swap(false, std::sync::atomic::Ordering::SeqCst) {
                    return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "detail": "temp" })));
                }
                // Same-second stable refresh returns the exact same refresh_token string.
                (StatusCode::OK, Json(json!({
                    "access_token": format!("acc-{n}"),
                    "refresh_token": "stable-ref-1",
                    "user": {
                        "id": "u-1", "owner_id": "u-1", "username": "xiaolin", "display_name": "Xiaolin",
                        "locale": "zh-CN", "membership_status": "active", "team_role": "owner",
                        "is_company_admin": true, "default_entry_node_id": null, "owned_node_ids": [],
                        "created_at": "2026-12-12T00:00:00Z"
                    }
                })))
            }
        }
    }));
    let server = tokio::spawn(async move { axum::serve(listener, endpoint).await.unwrap(); });
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let host = start_host_server(paths, Some(&origin), None, Arc::new(NoopUiBridge::default())).await.unwrap();
    host.state.sessions.write().unwrap().by_origin.insert(origin.clone(), StoredSessionEntry {
        user_id: "u-1".into(), owner_id: "u-1".into(), username: "xiaolin".into(),
        refresh_token: "stable-ref-1".into(), updated_at: 0, cached_user: None,
    });

    // 1. First refresh fails with 503; the immediately following refresh must hit IM again.
    let err = refresh_stored_session_serialized(&host.state, &origin).await.unwrap_err();
    assert_eq!(err.0, StatusCode::SERVICE_UNAVAILABLE);
    let first_ok = refresh_stored_session_serialized(&host.state, &origin).await.unwrap();
    assert_eq!(first_ok["access_token"], "acc-2");
    // 2. Even though refresh_token stayed identical ("stable-ref-1"), a subsequent refresh starts a new flight.
    let second_ok = refresh_stored_session_serialized(&host.state, &origin).await.unwrap();
    assert_eq!(second_ok["access_token"], "acc-3");
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 3);
    server.abort();
}

#[tokio::test]
async fn upstream_403_preserves_session_and_does_not_forge_401_while_401_clears_and_logs_sanitized() {
    let refresh_status = Arc::new(std::sync::atomic::AtomicU16::new(403));
    let me_status = Arc::new(std::sync::atomic::AtomicU16::new(403));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let secret_refresh = "eyJhbGciOiJIUzI1NiJ9.secret_refresh_payload.sig123";
    let app = Router::new()
        .route("/im/v1/auth/refresh", post({
            let refresh_status = refresh_status.clone();
            move || {
                let status = StatusCode::from_u16(refresh_status.load(std::sync::atomic::Ordering::SeqCst)).unwrap();
                async move {
                    (status, Json(json!({
                        "detail": format!("proxy rejected Bearer top-secret-access {secret_refresh}\nmultiline")
                    })))
                }
            }
        }))
        .route("/im/v1/auth/me", get({
            let me_status = me_status.clone();
            move || {
                let status = StatusCode::from_u16(me_status.load(std::sync::atomic::Ordering::SeqCst)).unwrap();
                async move { (status, Json(json!({ "detail": "waf blocked" }))) }
            }
        }));
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap(); });
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let log_path = paths.host_log_path();
    let host = start_host_server(paths, Some(&origin), None, Arc::new(NoopUiBridge::default())).await.unwrap();
    host.state.sessions.write().unwrap().by_origin.insert(origin.clone(), StoredSessionEntry {
        user_id: "u-1".into(), owner_id: "u-1".into(), username: "xiaolin".into(),
        refresh_token: secret_refresh.into(), updated_at: 0, cached_user: None,
    });

    // 1. Upstream 403 on refresh returns 503, preserves stored session, and logs sanitized WARN.
    let err403 = refresh_stored_session_serialized(&host.state, &origin).await.unwrap_err();
    assert_eq!(err403.0, StatusCode::SERVICE_UNAVAILABLE);
    assert!(host.state.sessions.read().unwrap().by_origin.contains_key(&origin));

    // 2. Upstream 403 on IM_ME in authenticate_at returns 503 (never forges 401).
    let mut headers = HeaderMap::new();
    headers.insert("authorization", HeaderValue::from_static("Bearer some-access-token"));
    let auth_err_403 = super::super::identity::authenticate_at(&host.state, &headers, &origin, &origin)
        .await
        .err()
        .unwrap();
    assert_eq!(auth_err_403.status(), StatusCode::SERVICE_UNAVAILABLE);
    me_status.store(401, std::sync::atomic::Ordering::SeqCst);
    let auth_err_401 = super::super::identity::authenticate_at(&host.state, &headers, &origin, &origin)
        .await
        .err()
        .unwrap();
    assert_eq!(auth_err_401.status(), StatusCode::UNAUTHORIZED);

    // 3. Upstream 401 on refresh clears stored session and writes sanitized WARN.
    refresh_status.store(401, std::sync::atomic::Ordering::SeqCst);
    let err401 = refresh_stored_session_serialized(&host.state, &origin).await.unwrap_err();
    assert_eq!(err401.0, StatusCode::UNAUTHORIZED);
    assert!(!host.state.sessions.read().unwrap().by_origin.contains_key(&origin));

    let log = std::fs::read_to_string(&log_path).unwrap();
    assert!(log.contains("Preserved Desktop session") && log.contains("HTTP 403"), "log={log}");
    assert!(log.contains("Cleared Desktop session") && log.contains("HTTP 401"), "log={log}");
    assert!(!log.contains(secret_refresh), "refresh token leaked into log: {log}");
    assert!(!log.contains("top-secret-access"), "bearer secret leaked into log: {log}");
    server.abort();
}

#[tokio::test]
async fn real_im_server_fault_proxy_refresh_resilience_journey() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    struct ChildGuard(std::process::Child);
    impl Drop for ChildGuard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent().unwrap()
        .parent().unwrap()
        .to_path_buf();
    let im_entry = repo_root.join("apps/im-server/lib/main.js");
    assert!(
        im_entry.exists(),
        "Build apps/im-server before running this cross-process integration test: missing {}",
        im_entry.display()
    );

    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("im.sqlite3");
    let im_port = {
        let probe = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        probe.local_addr().unwrap().port()
    };
    let node_bin = std::env::var("NODE_BIN").unwrap_or_else(|_| "node".to_string());
    let mut cmd = std::process::Command::new(&node_bin);
    cmd.current_dir(&repo_root)
        .arg(&im_entry)
        .args(["serve", "--host", "127.0.0.1", "--port", &im_port.to_string(), "--db"])
        .arg(&db_path)
        .env("IM_JWT_SECRET", "bugfix-1167-isolated-jwt-secret")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let _im_child = ChildGuard(cmd.spawn().expect("spawn real apps/im-server"));

    let raw_client = reqwest::Client::builder().no_proxy().build().unwrap();
    let im_origin = format!("http://127.0.0.1:{im_port}");
    let mut healthy = false;
    for _ in 0..80 {
        if raw_client.get(format!("{im_origin}/health")).send().await.is_ok_and(|r| r.status().is_success()) {
            healthy = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(healthy, "real apps/im-server did not become healthy on {im_origin}");

    // Fault-injecting loopback HTTP proxy sitting between real Desktop host and real im-server.
    // 0 = PassThrough, 1 = DropRefreshResponseAfterCommit, 2 = Inject403, 3 = Inject503OnMe
    let fault_mode = Arc::new(std::sync::atomic::AtomicU8::new(0));
    let committed_dropped = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let refresh_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let proxy_listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let proxy_origin = format!("http://{}", proxy_listener.local_addr().unwrap());
    let proxy_task = tokio::spawn({
        let fault_mode = fault_mode.clone();
        let committed_dropped = committed_dropped.clone();
        let refresh_hits = refresh_hits.clone();
        let im_origin = im_origin.clone();
        async move {
            let upstream_client = reqwest::Client::builder().no_proxy().build().unwrap();
            loop {
                let Ok((mut sock, _)) = proxy_listener.accept().await else { break; };
                let fault_mode = fault_mode.clone();
                let committed_dropped = committed_dropped.clone();
                let refresh_hits = refresh_hits.clone();
                let upstream_client = upstream_client.clone();
                let im_origin = im_origin.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::with_capacity(4096);
                    let mut tmp = [0u8; 2048];
                    let header_end = loop {
                        let Ok(n) = sock.read(&mut tmp).await else { return; };
                        if n == 0 { return; }
                        buf.extend_from_slice(&tmp[..n]);
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break pos + 4;
                        }
                    };
                    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
                    let mut lines = head.lines();
                    let first = lines.next().unwrap_or("");
                    let mut parts = first.split_whitespace();
                    let method_str = parts.next().unwrap_or("GET");
                    let path = parts.next().unwrap_or("/");
                    let mut content_len = 0usize;
                    let mut req_headers = Vec::new();
                    for line in lines {
                        if let Some((k, v)) = line.split_once(':') {
                            let key = k.trim();
                            let val = v.trim();
                            if key.eq_ignore_ascii_case("content-length") {
                                content_len = val.parse().unwrap_or(0);
                            }
                            if !key.eq_ignore_ascii_case("host") && !key.eq_ignore_ascii_case("connection") {
                                req_headers.push((key.to_string(), val.to_string()));
                            }
                        }
                    }
                    while buf.len() < header_end + content_len {
                        let Ok(n) = sock.read(&mut tmp).await else { return; };
                        if n == 0 { break; }
                        buf.extend_from_slice(&tmp[..n]);
                    }
                    let body = buf[header_end..buf.len().min(header_end + content_len)].to_vec();
                    let mode = fault_mode.load(std::sync::atomic::Ordering::SeqCst);
                    if path == "/im/v1/auth/refresh" {
                        refresh_hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    }
                    if mode == 2 && (path == "/im/v1/auth/refresh" || path == "/im/v1/auth/me") {
                        let payload = r#"{"detail":"proxy waf 403 Bearer leaked-tok eyJhbGciOiJIUzI1NiJ9.dummy.sig"}"#;
                        let resp = format!(
                            "HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            payload.len(), payload
                        );
                        let _ = sock.write_all(resp.as_bytes()).await;
                        return;
                    }
                    if mode == 3 && path == "/im/v1/auth/me" {
                        let resp = "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
                        let _ = sock.write_all(resp.as_bytes()).await;
                        return;
                    }
                    let method = reqwest::Method::from_bytes(method_str.as_bytes()).unwrap();
                    let mut req = upstream_client.request(method, format!("{im_origin}{path}")).body(body);
                    for (k, v) in req_headers {
                        req = req.header(&k, &v);
                    }
                    let Ok(up) = req.send().await else { return; };
                    let status = up.status();
                    let ct = up.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("application/json").to_string();
                    let resp_bytes = up.bytes().await.unwrap_or_default();
                    if mode == 1 && path == "/im/v1/auth/refresh" && status.is_success() {
                        // Real im-server committed the refresh, now drop TCP connection without replying.
                        committed_dropped.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        drop(sock);
                        return;
                    }
                    let head_out = format!(
                        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        status.as_u16(),
                        status.canonical_reason().unwrap_or("OK"),
                        ct,
                        resp_bytes.len()
                    );
                    let _ = sock.write_all(head_out.as_bytes()).await;
                    let _ = sock.write_all(&resp_bytes).await;
                });
            }
        }
    });

    // Start real Desktop host pointed at the fault-injecting proxy.
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("desktop-home")),
        ..Default::default()
    }).unwrap();
    let sessions_path = paths.sessions_path();
    let log_path = paths.host_log_path();
    let host = start_host_server(paths, Some(&proxy_origin), None, Arc::new(NoopUiBridge::default())).await.unwrap();

    // Step 1: Bootstrap initial admin via real im-server & login through real Desktop host.
    let setup_res = raw_client
        .post(format!("{im_origin}/im/v1/auth/setup"))
        .json(&json!({ "username": "owner", "password": "password1234", "display_name": "Owner", "team_name": "TestCrew" }))
        .send()
        .await
        .unwrap();
    assert_eq!(setup_res.status(), reqwest::StatusCode::CREATED);

    // Enable DropRefreshResponseAfterCommit before login so neither the background notification
    // daemon's initial cold-start refresh nor our explicit refresh can race ahead on PassThrough.
    fault_mode.store(1, std::sync::atomic::Ordering::SeqCst);

    let cap_cookie = format!("{}={}", super::super::identity::CAP_COOKIE_NAME, host.state.cap_token);
    let login_res = raw_client
        .post(format!("http://127.0.0.1:{}/im/v1/auth/login", host.port))
        .header("Cookie", &cap_cookie)
        .json(&json!({ "username": "owner", "password": "password1234" }))
        .send()
        .await
        .unwrap();
    assert_eq!(login_res.status(), reqwest::StatusCode::OK);
    let login_json: Value = login_res.json().await.unwrap();
    let initial_access = login_json["access_token"].as_str().unwrap().to_string();
    let stored_before_drop = host.state.sessions.read().unwrap().by_origin[&proxy_origin].refresh_token.clone();

    // Step 2: Drop the refresh response AFTER real im-server commits HTTP 200.
    let dropped_res = raw_client
        .post(format!("http://127.0.0.1:{}/im/v1/auth/refresh", host.port))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(dropped_res.status(), reqwest::StatusCode::SERVICE_UNAVAILABLE);
    assert!(committed_dropped.load(std::sync::atomic::Ordering::SeqCst) >= 1);
    let disk_after_drop: StoredSessionsFile = serde_json::from_str(&std::fs::read_to_string(&sessions_path).unwrap()).unwrap();
    assert!(disk_after_drop.by_origin.contains_key(&proxy_origin));

    // Step 3: Network recovers -> replay original refresh token (including same-second retry) succeeds!
    fault_mode.store(0, std::sync::atomic::Ordering::SeqCst);
    for _ in 0..2 {
        let recovered = raw_client
            .post(format!("http://127.0.0.1:{}/im/v1/auth/refresh", host.port))
            .header("Cookie", &cap_cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(recovered.status(), reqwest::StatusCode::OK);
        let body: Value = recovered.json().await.unwrap();
        assert_eq!(body["user"]["username"], "owner");
    }

    // Step 4: Proxy injects HTTP 403 -> Desktop preserves sessions.json, returns 503, logs sanitized WARN.
    fault_mode.store(2, std::sync::atomic::Ordering::SeqCst);
    let res403 = raw_client
        .post(format!("http://127.0.0.1:{}/im/v1/auth/refresh", host.port))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(res403.status(), reqwest::StatusCode::SERVICE_UNAVAILABLE);
    let disk_after_403: StoredSessionsFile = serde_json::from_str(&std::fs::read_to_string(&sessions_path).unwrap()).unwrap();
    assert!(disk_after_403.by_origin.contains_key(&proxy_origin));
    let mut auth_hdr = HeaderMap::new();
    auth_hdr.insert("authorization", HeaderValue::from_str(&format!("Bearer {initial_access}")).unwrap());
    let me_403 = super::super::identity::authenticate_at(&host.state, &auth_hdr, &proxy_origin, &proxy_origin)
        .await
        .err()
        .unwrap();
    assert_eq!(me_403.status(), StatusCode::SERVICE_UNAVAILABLE);

    // Step 5: Proxy injects 503 on IM_ME -> notification stream_credentials keeps access_token and fires 0 refreshes.
    fault_mode.store(3, std::sync::atomic::Ordering::SeqCst);
    let hits_before_me_503 = refresh_hits.load(std::sync::atomic::Ordering::SeqCst);
    let active_daemon = crate::notifications::ActiveDaemonSession {
        storage_key: proxy_origin.clone(),
        im_origin: proxy_origin.clone(),
        session: host.state.sessions.read().unwrap().by_origin[&proxy_origin].clone(),
    };
    let mut retry_tok = Some(initial_access.clone());
    assert!(crate::notifications::stream_credentials_for_test(&host.state, &active_daemon, &mut retry_tok).await.is_none());
    assert_eq!(retry_tok.as_deref(), Some(initial_access.as_str()));
    assert_eq!(refresh_hits.load(std::sync::atomic::Ordering::SeqCst), hits_before_me_503);

    // Step 6: Explicitly revoke session on real im-server -> Desktop gets real 401, clears sessions.json, logs WARN.
    fault_mode.store(0, std::sync::atomic::Ordering::SeqCst);
    let current_refresh = host.state.sessions.read().unwrap().by_origin[&proxy_origin].refresh_token.clone();
    let logout_res = raw_client
        .post(format!("{im_origin}/im/v1/auth/logout"))
        .json(&json!({ "refresh_token": current_refresh }))
        .send()
        .await
        .unwrap();
    assert_eq!(logout_res.status(), reqwest::StatusCode::OK);

    let after_revoke = raw_client
        .post(format!("http://127.0.0.1:{}/im/v1/auth/refresh", host.port))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(after_revoke.status(), reqwest::StatusCode::UNAUTHORIZED);
    let disk_after_revoke: StoredSessionsFile = serde_json::from_str(&std::fs::read_to_string(&sessions_path).unwrap()).unwrap();
    assert!(!disk_after_revoke.by_origin.contains_key(&proxy_origin));

    let host_log = std::fs::read_to_string(&log_path).unwrap();
    assert!(host_log.contains("Preserved Desktop session") && host_log.contains("HTTP 403"), "log={host_log}");
    assert!(host_log.contains("Cleared Desktop session") && host_log.contains("HTTP 401"), "log={host_log}");
    assert!(!host_log.contains(&stored_before_drop), "refresh token leaked: {host_log}");
    assert!(!host_log.contains(&current_refresh), "refresh token leaked: {host_log}");
    assert!(!host_log.contains("leaked-tok"), "bearer secret leaked: {host_log}");
    assert!(!host_log.contains("eyJhbGciOiJIUzI1NiJ9"), "jwt leaked: {host_log}");
    proxy_task.abort();
}
