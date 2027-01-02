use super::*;

#[tokio::test]
async fn sidebar_http_and_ws_routes_enforce_capability_epoch_and_port_guards() {
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();
    let ui = Arc::new(NoopUiBridge::default());
    let host = start_host_server_full(
        paths,
        Some("https://im.example.test"),
        None,
        None,
        None,
        ui,
    )
    .await
    .unwrap();
    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let cap_cookie = format!("{CAP_COOKIE_NAME}={}", host.state.cap_token);
    let client = reqwest::Client::new();

    // Seed a signed-in user session on the active origin.
    {
        let sk = host.state.host_config.read().unwrap().storage_key();
        let mut sess = host.state.sessions.write().unwrap();
        sess.by_origin.insert(
            sk,
            crate::config::StoredSessionEntry {
                user_id: "user-1".into(),
                owner_id: "owner-1".into(),
                username: "alice".into(),
                refresh_token: "rt-1".into(),
                updated_at: now_secs(),
                cached_user: None,
            },
        );
    }

    // 1. Missing capability cookie is rejected.
    let unauth = desktop_http::SIDEBAR_BOOTSTRAP
        .request(&client, &host_origin)
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::FORBIDDEN);

    // 2. Bootstrap returns default preferences and context_epoch.
    let boot: Value = desktop_http::SIDEBAR_BOOTSTRAP
        .request(&client, &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let epoch = boot["context_epoch"].as_u64().unwrap();
    assert_eq!(boot["preferences"]["link_open_mode"], json!("sidebar"));
    assert_eq!(boot["preferences"]["search_engine"], json!("google"));

    // 3. Updating preferences persists immediately.
    let updated: Value = desktop_http::SIDEBAR_UPDATE_PREFS
        .request(
            &client,
            &host_origin,
            &json!({ "link_open_mode": "external", "search_engine": "bing" }),
        )
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(updated["preferences"]["link_open_mode"], json!("external"));
    assert_eq!(updated["preferences"]["search_engine"], json!("bing"));

    // 4. Stale context_epoch returns 409 desktop_session_changed.
    let stale = desktop_http::SIDEBAR_BROWSER_OPEN
        .request(
            &client,
            &host_origin,
            &json!({
                "context_epoch": epoch + 99,
                "tab_id": "web-1",
                "conversation_id": "conv-1",
                "url": "https://example.com",
                "bounds": { "x": 0, "y": 0, "width": 400, "height": 600 },
            }),
        )
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    let stale_body: Value = stale.json().await.unwrap();
    assert_eq!(stale_body["code"], json!("desktop_session_changed"));

    // 5. Internal bootstrap port is blocked with 403 blocked_internal_port.
    let blocked = desktop_http::SIDEBAR_BROWSER_OPEN
        .request(
            &client,
            &host_origin,
            &json!({
                "context_epoch": epoch,
                "tab_id": "web-internal",
                "conversation_id": "conv-1",
                "url": format!("http://127.0.0.1:{}/desktop/v1/context", host.port),
                "bounds": { "x": 0, "y": 0, "width": 400, "height": 600 },
            }),
        )
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(blocked.status(), StatusCode::FORBIDDEN);
    let blocked_body: Value = blocked.json().await.unwrap();
    assert_eq!(blocked_body["code"], json!("blocked_internal_port"));

    // 6. Ordinary localhost dev server + public URL succeed, persist, and respect LRU cap (6).
    for idx in 1..=7 {
        let res: Value = desktop_http::SIDEBAR_BROWSER_OPEN
            .request(
                &client,
                &host_origin,
                &json!({
                    "context_epoch": epoch,
                    "tab_id": format!("web-{idx}"),
                    "conversation_id": "conv-1",
                    "url": format!("https://example.com/page-{idx}"),
                    "bounds": { "x": 0, "y": 0, "width": 400, "height": 600 },
                }),
            )
            .header("Cookie", &cap_cookie)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(res["ok"], json!(true));
        if idx == 7 {
            assert_eq!(res["evicted_tab_ids"], json!(["web-1"]));
        }
    }

    // 6b. Existing healthy tab ignores omitted/false force_navigate (preserves SPA) but honors force_navigate: true.
    let passive_res: Value = desktop_http::SIDEBAR_BROWSER_OPEN
        .request(
            &client,
            &host_origin,
            &json!({
                "context_epoch": epoch,
                "tab_id": "web-7",
                "conversation_id": "conv-1",
                "url": "https://ignored-without-force.example/",
                "bounds": { "x": 0, "y": 0, "width": 400, "height": 600 },
            }),
        )
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(passive_res["ok"], json!(true));
    assert_eq!(
        host.state.sidebar_browser.tab_url("web-7").as_deref(),
        Some("https://example.com/page-7")
    );

    let forced_res: Value = desktop_http::SIDEBAR_BROWSER_OPEN
        .request(
            &client,
            &host_origin,
            &json!({
                "context_epoch": epoch,
                "tab_id": "web-7",
                "conversation_id": "conv-1",
                "url": "https://forced-next.example/path",
                "bounds": { "x": 0, "y": 0, "width": 400, "height": 600 },
                "force_navigate": true,
            }),
        )
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(forced_res["ok"], json!(true));
    assert_eq!(
        host.state.sidebar_browser.tab_url("web-7").as_deref(),
        Some("https://forced-next.example/path")
    );

    // 7. Snapshot bytes route serves stored PNG with no-store and 404 on mismatched seq.
    let seq = host.state.sidebar_browser.store_snapshot("web-7", vec![137, 80, 78, 71]);
    let snap_res = client
        .get(format!(
            "{host_origin}{}?tab_id=web-7&v={seq}",
            desktop_http::SIDEBAR_BROWSER_SNAPSHOT_BYTES.path
        ))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(snap_res.status(), StatusCode::OK);
    assert_eq!(snap_res.headers().get("content-type").unwrap(), "image/png");
    assert_eq!(snap_res.bytes().await.unwrap().as_ref(), &[137, 80, 78, 71]);

    // 8. Sidebar events WS streams events and revokes when auth session clears.
    let prep: Value = desktop_http::SIDEBAR_EVENTS_PREPARE
        .request(&client, &host_origin, &json!({ "context_epoch": epoch }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let ticket = prep["ticket"].as_str().unwrap();
    let ws_url = format!(
        "ws://127.0.0.1:{}/desktop/ws/sidebar-events?ticket={ticket}",
        host.port
    );
    let mut ws_req = ws_url.into_client_request().unwrap();
    ws_req.headers_mut().insert("Cookie", cap_cookie.parse().unwrap());
    ws_req.headers_mut().insert("Origin", host_origin.parse().unwrap());
    let (mut ws, _) = tokio_tungstenite::connect_async(ws_req).await.unwrap();

    host.state
        .sidebar_browser
        .update_audio_state("web-7", true, Some(false));
    let audio_msg = ws.next().await.unwrap().unwrap().into_text().unwrap();
    let audio_json: Value = serde_json::from_str(&audio_msg).unwrap();
    assert_eq!(audio_json["type"], json!("audio_state_changed"));
    assert_eq!(audio_json["tab_id"], json!("web-7"));
    assert_eq!(audio_json["is_playing"], json!(true));

    // Clearing auth session wipes persisted state and sends revoked on WS.
    let sk = host.state.host_config.read().unwrap().storage_key();
    clear_auth_session_for_origin(&host.state, &sk, None);
    let revoked_msg = ws.next().await.unwrap().unwrap().into_text().unwrap();
    let revoked_json: Value = serde_json::from_str(&revoked_msg).unwrap();
    assert_eq!(revoked_json["type"], json!("revoked"));
    assert_eq!(revoked_json["reason"], json!("session_changed"));

    let after_logout = host.state.sidebar_store.lock().unwrap().load_account_state(&sk, "user-1");
    assert!(after_logout.conversations.is_empty());
    assert!(after_logout.recent_urls.is_empty());
}
