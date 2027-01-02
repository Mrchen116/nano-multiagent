use super::*;
use crate::sidebar_terminal::CreateSessionError;

async fn setup_terminal_host() -> (
    tempfile::TempDir,
    RunningHostServer,
    String,
    String,
    reqwest::Client,
    String,
    u64,
) {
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

    let sk = host.state.host_config.read().unwrap().storage_key();
    host.state.sessions.write().unwrap().by_origin.insert(
        sk.clone(),
        crate::config::StoredSessionEntry {
            user_id: "user-flow".into(),
            owner_id: "owner-flow".into(),
            username: "carol".into(),
            refresh_token: "rt-flow".into(),
            updated_at: now_secs(),
            cached_user: None,
        },
    );
    let epoch = host.state.host_config.read().unwrap().context_epoch;
    (tmp, host, host_origin, cap_cookie, client, sk, epoch)
}

#[tokio::test]
async fn sidebar_terminal_ws_pause_resume_and_disconnect_release_backpressure() {
    let (_tmp, host, host_origin, cap_cookie, client, sk, epoch) = setup_terminal_host().await;

    let created: Value = desktop_http::SIDEBAR_TERMINAL_CREATE
        .request(
            &client,
            &host_origin,
            &json!({
                "context_epoch": epoch,
                "tab_id": "term-flow-tab-1",
                "conversation_id": "conv-flow-1",
                "cols": 80,
                "rows": 24,
            }),
        )
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let session_id = created["session_id"].as_str().unwrap().to_string();
    let ticket = created["ticket"].as_str().unwrap().to_string();
    assert_eq!(created["reattached"], json!(false));

    let ws_url = format!(
        "ws://127.0.0.1:{}/desktop/ws/terminal?ticket={ticket}&session_id={session_id}",
        host.port
    );
    let mut ws_req = ws_url.into_client_request().unwrap();
    ws_req.headers_mut().insert("Cookie", cap_cookie.parse().unwrap());
    ws_req.headers_mut().insert("Origin", host_origin.parse().unwrap());
    let (mut ws, _) = tokio_tungstenite::connect_async(ws_req).await.unwrap();

    // Pause increments paused_subscribers; resume clears it.
    ws.send(tokio_tungstenite::tungstenite::Message::Text(
        json!({ "type": "pause" }).to_string(),
    ))
    .await
    .unwrap();
    let mut saw_paused = false;
    for _ in 0..40 {
        if host
            .state
            .sidebar_terminal
            .flow_control_counts(&session_id, &sk, "user-flow")
            == Some((1, 1))
        {
            saw_paused = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(saw_paused, "expected active=1, paused=1 after WS pause frame");

    ws.send(tokio_tungstenite::tungstenite::Message::Text(
        json!({ "type": "resume" }).to_string(),
    ))
    .await
    .unwrap();
    let mut saw_resumed = false;
    for _ in 0..40 {
        if host
            .state
            .sidebar_terminal
            .flow_control_counts(&session_id, &sk, "user-flow")
            == Some((1, 0))
        {
            saw_resumed = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(saw_resumed, "expected active=1, paused=0 after WS resume frame");

    // Pause again and drop WS without sending resume: RAII guard must clear both counts.
    ws.send(tokio_tungstenite::tungstenite::Message::Text(
        json!({ "type": "pause" }).to_string(),
    ))
    .await
    .unwrap();
    for _ in 0..40 {
        if host
            .state
            .sidebar_terminal
            .flow_control_counts(&session_id, &sk, "user-flow")
            == Some((1, 1))
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    drop(ws);

    let mut cleared = false;
    for _ in 0..40 {
        if host
            .state
            .sidebar_terminal
            .flow_control_counts(&session_id, &sk, "user-flow")
            == Some((0, 0))
        {
            cleared = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(cleared, "dropping paused WS must reset active=0, paused=0");
    host.state.sidebar_terminal.teardown_all_sync();
}

#[tokio::test]
async fn sidebar_terminal_ws_lagged_sends_resync_with_nonzero_skipped() {
    let (_tmp, host, host_origin, cap_cookie, client, sk, epoch) = setup_terminal_host().await;

    let created: Value = desktop_http::SIDEBAR_TERMINAL_CREATE
        .request(
            &client,
            &host_origin,
            &json!({
                "context_epoch": epoch,
                "tab_id": "term-lag-tab-1",
                "conversation_id": "conv-lag-1",
                "cols": 80,
                "rows": 24,
            }),
        )
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let session_id = created["session_id"].as_str().unwrap().to_string();
    let ticket = created["ticket"].as_str().unwrap().to_string();

    let ws_url = format!(
        "ws://127.0.0.1:{}/desktop/ws/terminal?ticket={ticket}&session_id={session_id}",
        host.port
    );
    let mut ws_req = ws_url.into_client_request().unwrap();
    ws_req.headers_mut().insert("Cookie", cap_cookie.parse().unwrap());
    ws_req.headers_mut().insert("Origin", host_origin.parse().unwrap());
    let (mut ws, _) = tokio_tungstenite::connect_async(ws_req).await.unwrap();

    // Overflow the 512-slot broadcast channel with synthetic output while client isn't reading.
    for i in 0..700 {
        assert!(host.state.sidebar_terminal.inject_synthetic_output_for_test(
            &session_id,
            &sk,
            "user-flow",
            format!("chunk-{i:04}-TAIL\n"),
        ));
    }

    let mut saw_resync_skipped = None;
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if let Ok(Some(Ok(msg))) =
            tokio::time::timeout(Duration::from_millis(500), ws.next()).await
        {
            if let Ok(txt) = msg.into_text() {
                if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                    if v["type"] == "resync" {
                        if let Some(skipped) = v["skipped"].as_u64() {
                            if skipped > 0
                                && v["data"]
                                    .as_str()
                                    .unwrap_or("")
                                    .contains("chunk-0699-TAIL")
                            {
                                saw_resync_skipped = Some(skipped);
                                break;
                            }
                        }
                    }
                }
            }
        }
    }
    assert!(
        saw_resync_skipped.is_some_and(|n| n > 0),
        "expected lagged WS to emit resync with skipped > 0"
    );
    host.state.sidebar_terminal.teardown_all_sync();
}

#[tokio::test]
async fn sidebar_terminal_concurrent_create_serializes_and_force_new_replaces_atomically() {
    let (_tmp, host, host_origin, cap_cookie, client, _sk, epoch) = setup_terminal_host().await;

    let body = json!({
        "context_epoch": epoch,
        "tab_id": "term-race-tab-1",
        "conversation_id": "conv-race-1",
        "cols": 80,
        "rows": 24,
    });
    let req1 = desktop_http::SIDEBAR_TERMINAL_CREATE
        .request(&client, &host_origin, &body)
        .header("Cookie", &cap_cookie)
        .send();
    let req2 = desktop_http::SIDEBAR_TERMINAL_CREATE
        .request(&client, &host_origin, &body)
        .header("Cookie", &cap_cookie)
        .send();

    let (res1, res2) = tokio::join!(req1, req2);
    let r1: Value = res1.unwrap().json().await.unwrap();
    let r2: Value = res2.unwrap().json().await.unwrap();

    assert_eq!(r1["session_id"], r2["session_id"]);
    let reattached_flags = [
        r1["reattached"].as_bool().unwrap(),
        r2["reattached"].as_bool().unwrap(),
    ];
    assert_eq!(
        reattached_flags.iter().filter(|&&v| !v).count(),
        1,
        "exactly one concurrent create must spawn a new session: {reattached_flags:?}"
    );
    assert_eq!(
        reattached_flags.iter().filter(|&&v| v).count(),
        1,
        "second concurrent create must reattach: {reattached_flags:?}"
    );
    assert_eq!(host.state.sidebar_terminal.session_count(), 1);
    let first_id = r1["session_id"].as_str().unwrap().to_string();

    // force_new: true atomically closes the old session and spawns a brand-new PTY.
    let restarted: Value = desktop_http::SIDEBAR_TERMINAL_CREATE
        .request(
            &client,
            &host_origin,
            &json!({
                "context_epoch": epoch,
                "tab_id": "term-race-tab-1",
                "conversation_id": "conv-race-1",
                "cols": 80,
                "rows": 24,
                "force_new": true,
            }),
        )
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let second_id = restarted["session_id"].as_str().unwrap().to_string();
    assert_ne!(second_id, first_id);
    assert_eq!(restarted["reattached"], json!(false));
    assert_eq!(host.state.sidebar_terminal.session_count(), 1);

    host.state.sidebar_terminal.teardown_all_sync();
}

#[tokio::test]
async fn sidebar_terminal_rejects_late_create_after_teardown_or_epoch_change() {
    let (_tmp, host, host_origin, cap_cookie, client, sk, epoch) = setup_terminal_host().await;

    // 1. Direct manager guard: teardown_generation increment rejects stale create_session_checked.
    let stale_gen = host.state.sidebar_terminal.teardown_generation();
    host.state.sidebar_terminal.teardown_all_async();
    let err = host
        .state
        .sidebar_terminal
        .create_session_checked(
            &sk,
            "user-flow",
            "conv-stale",
            "tab-stale",
            std::env::temp_dir(),
            80,
            24,
            stale_gen,
            || true,
        )
        .unwrap_err();
    assert_eq!(err, CreateSessionError::SessionChanged);
    assert_eq!(host.state.sidebar_terminal.session_count(), 0);

    // 2. HTTP create waiting behind per-tab lock observes context_epoch change + teardown -> 409.
    let lock = host
        .state
        .sidebar_terminal
        .tab_lock(&sk, "user-flow", "conv-epoch", "tab-epoch");
    let guard = lock.lock().await;

    let client_clone = client.clone();
    let origin_clone = host_origin.clone();
    let cookie_clone = cap_cookie.clone();
    let create_task = tokio::spawn(async move {
        desktop_http::SIDEBAR_TERMINAL_CREATE
            .request(
                &client_clone,
                &origin_clone,
                &json!({
                    "context_epoch": epoch,
                    "tab_id": "tab-epoch",
                    "conversation_id": "conv-epoch",
                    "cols": 80,
                    "rows": 24,
                }),
            )
            .header("Cookie", &cookie_clone)
            .send()
            .await
            .unwrap()
    });

    tokio::time::sleep(Duration::from_millis(60)).await;
    host.state.host_config.write().unwrap().context_epoch = epoch + 1;
    host.state.sidebar_terminal.teardown_all_async();
    drop(guard);

    let resp = create_task.await.unwrap();
    assert_eq!(resp.status(), reqwest::StatusCode::CONFLICT);
    let body: Value = resp.json().await.unwrap();
    assert_eq!(body["code"], json!("desktop_session_changed"));
    assert_eq!(host.state.sidebar_terminal.session_count(), 0);
}
