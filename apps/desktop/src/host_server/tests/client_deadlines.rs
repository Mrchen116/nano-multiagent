use super::*;

#[tokio::test]
async fn api_and_proxy_client_defaults_survive_rebuild_and_lan_selection() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().route("/", get(|| async {
        tokio::time::sleep(Duration::from_secs(16)).await;
        "complete"
    }));
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let host = start_host_server(paths, Some(&origin), None, Arc::new(NoopUiBridge::default()))
        .await.unwrap();
    let check = |key: &str| {
        let api = host.state.im_api_client(key).get(&origin);
        let proxy = host.state.im_proxy_client(key).get(&origin);
        async move {
            let start = Instant::now();
            let (short, long) = tokio::join!(async {
                let err = api.send().await.unwrap_err();
                assert!(err.is_timeout());
                start.elapsed()
            }, proxy.send());
            assert!(short >= Duration::from_secs(14) && short < Duration::from_secs(19));
            assert_eq!(long.unwrap().text().await.unwrap(), "complete");
        }
    };
    let initial = check(&origin);
    host.state.rebuild_http_client();
    tokio::join!(initial, check(&origin), check("lan://d32caaf7-4858-41b0-8566-f5875a8d9213"));
    server.abort();
}

#[tokio::test]
async fn short_im_requests_time_out_without_inheriting_proxy_default() {
    use axum::routing::patch;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let me_hits = Arc::new(AtomicUsize::new(0));
    let cfg_hits = Arc::new(AtomicUsize::new(0));
    let traj_hits = Arc::new(AtomicUsize::new(0));
    let att_hits = Arc::new(AtomicUsize::new(0));
    let login_hits = Arc::new(AtomicUsize::new(0));
    let logout_hits = Arc::new(AtomicUsize::new(0));

    let hang = |counter: Arc<AtomicUsize>| {
        move || {
            let counter = counter.clone();
            async move {
                counter.fetch_add(1, Ordering::SeqCst);
                std::future::pending::<()>().await;
                StatusCode::OK
            }
        }
    };

    let app = Router::new()
        .route("/im/v1/auth/me", get(hang(me_hits.clone())))
        .route("/im/v1/agents/:agent_id/config", patch(hang(cfg_hits.clone())))
        .route(
            "/im/v1/agents/:agent_id/trajectory/authorize",
            post(hang(traj_hits.clone())),
        )
        .route(
            "/im/v1/agents/:agent_id/trajectory/authorize-attachment",
            post(hang(att_hits.clone())),
        )
        .route("/im/v1/auth/login", post(hang(login_hits.clone())))
        .route("/im/v1/auth/logout", post(hang(logout_hits.clone())));

    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server(paths, Some(&origin), None, Arc::new(NoopUiBridge::default()))
        .await
        .unwrap();
    let (storage_key, epoch) = {
        let cfg = host.state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.context_epoch)
    };
    let cap_cookie = format!("{}={}", CAP_COOKIE_NAME, host.state.cap_token);
    let mut cap_headers = HeaderMap::new();
    cap_headers.insert("cookie", HeaderValue::from_str(&cap_cookie).unwrap());
    cap_headers.insert("authorization", HeaderValue::from_static("Bearer tok-live"));
    let mut cached_headers = HeaderMap::new();
    cached_headers.insert("cookie", HeaderValue::from_str(&cap_cookie).unwrap());
    cached_headers.insert("authorization", HeaderValue::from_static("Bearer tok-cached"));

    // Seed auth_cache for tok-cached so handle_local_trajectory_prepare directly hits TRAJECTORY_AUTHORIZE.
    let cached_key = format!(
        "{storage_key}::{origin}::{}",
        sha256_hex(b"tok-cached")
    );
    host.state.auth_cache.lock().unwrap().insert(
        cached_key,
        VerifiedAuthIdentity {
            user_id: "u1".into(),
            owner_id: "u1".into(),
            cached_at: Instant::now(),
        },
    );
    host.state.sessions.write().unwrap().by_origin.insert(
        storage_key.clone(),
        StoredSessionEntry {
            user_id: "u1".into(),
            owner_id: "u1".into(),
            username: "alice".into(),
            refresh_token: "rt-1".into(),
            updated_at: 1,
            cached_user: None,
        },
    );

    let ticket = LocalTrajectoryTicket {
        storage_key: storage_key.clone(),
        epoch,
        agent_id: "agent-1".into(),
        session_id: "sess-1".into(),
        owner_id: "u1".into(),
        node_epoch: 1,
        access_token: "tok-live".into(),
        im_origin: origin.clone(),
        bridge_endpoint: "http://127.0.0.1:1".into(),
        expires_at: Instant::now() + Duration::from_secs(60),
    };

    let assert_bounded = |label: &str, elapsed: Duration, expected: Duration| {
        assert!(
            elapsed >= expected.saturating_sub(Duration::from_millis(250)),
            "{label} returned too early: {elapsed:?} < {expected:?}"
        );
        assert!(
            elapsed < expected + Duration::from_secs(4),
            "{label} exceeded short timeout budget: {elapsed:?} vs {expected:?}"
        );
    };

    let im_client = host.state.im_api_client(&storage_key);
    let (me, cfg, traj, att, login, logout) = tokio::join!(
        async {
            let start = Instant::now();
            let err = authenticate_at(&host.state, &cap_headers, &origin, &storage_key)
                .await
                .err()
                .unwrap();
            (start.elapsed(), err.status())
        },
        async {
            let start = Instant::now();
            let ok = patch_cloned_agent_config(
                &im_client,
                &origin,
                "agent-1",
                &json!({ "profile_version": 1 }),
                "tok-live",
            )
            .await;
            (start.elapsed(), ok)
        },
        async {
            let start = Instant::now();
            let res = handle_local_trajectory_prepare(
                State(host.state.clone()),
                cached_headers.clone(),
                Json(TrajectoryPrepareBody {
                    agent_id: "agent-1".into(),
                    session_id: "sess-1".into(),
                }),
            )
            .await;
            let status = res.status();
            let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
            let body: Value = serde_json::from_slice(&bytes).unwrap();
            (start.elapsed(), status, body)
        },
        async {
            let start = Instant::now();
            let allowed = authorize_chat_attachment(
                &host.state,
                &ticket,
                &json!([{ "path": "/tmp/a.png" }]),
            )
            .await;
            (start.elapsed(), allowed)
        },
        async {
            let start = Instant::now();
            let res = forward_im_auth_establish(
                host.state.clone(),
                cap_headers.clone(),
                desktop_http::AUTH_LOGIN,
                bytes::Bytes::from_static(br#"{"username":"a","password":"b"}"#),
            )
            .await;
            (start.elapsed(), res.status())
        },
        async {
            let start = Instant::now();
            let res = handle_im_auth_logout(State(host.state.clone()), cap_headers.clone()).await;
            let status = res.status();
            let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
            let body: Value = serde_json::from_slice(&bytes).unwrap();
            (start.elapsed(), status, body)
        },
    );

    assert_eq!(me.1, StatusCode::SERVICE_UNAVAILABLE);
    assert_bounded("IM_ME", me.0, Duration::from_secs(8));
    assert!(!cfg.1);
    assert_bounded("CONFIGURE_AGENT", cfg.0, Duration::from_secs(15));
    assert_eq!(traj.1, StatusCode::OK);
    assert_eq!(traj.2, json!({ "mode": "remote" }));
    assert_bounded("TRAJECTORY_AUTHORIZE", traj.0, Duration::from_secs(8));
    assert!(!att.1);
    assert_bounded("ATTACHMENT_AUTHORIZE", att.0, Duration::from_secs(8));
    assert_eq!(login.1, StatusCode::SERVICE_UNAVAILABLE);
    assert_bounded("AUTH_LOGIN", login.0, Duration::from_secs(15));
    assert_eq!(logout.1, StatusCode::OK);
    assert_eq!(logout.2, json!({ "ok": true }));
    assert_bounded("AUTH_LOGOUT", logout.0, Duration::from_secs(3));

    assert_eq!(me_hits.load(Ordering::SeqCst), 1);
    assert_eq!(cfg_hits.load(Ordering::SeqCst), 1);
    assert_eq!(traj_hits.load(Ordering::SeqCst), 1);
    assert_eq!(att_hits.load(Ordering::SeqCst), 1);
    assert_eq!(login_hits.load(Ordering::SeqCst), 1);
    assert_eq!(logout_hits.load(Ordering::SeqCst), 1);

    let proxy_client = host.state.im_proxy_client(&storage_key);
    // Preserve long timeouts for proxy and agent creation routes.
    let ordinary_proxy = im_proxy_request(
        &proxy_client,
        &origin,
        &Method::GET,
        &"/im/v1/messages".parse().unwrap(),
    )
    .build()
    .unwrap();
    assert_eq!(ordinary_proxy.timeout(), None);
    let create_agent_proxy = im_proxy_request(
        &proxy_client,
        &origin,
        &Method::POST,
        &"/im/v1/nodes/n1/agents".parse().unwrap(),
    )
    .build()
    .unwrap();
    assert_eq!(
        create_agent_proxy.timeout().copied(),
        Some(Duration::from_secs(
            WINDOWS_INSPECTION_RPC_SECS + 3 * WINDOWS_CONFIG_ACK_SECS + IM_RESPONSE_MARGIN_SECS
        ))
    );

    server.abort();
}
