use super::*;

#[tokio::test]
async fn sidebar_terminal_http_and_ws_runs_commands_and_tears_down_cleanly() {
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
            user_id: "user-term".into(),
            owner_id: "owner-term".into(),
            username: "bob".into(),
            refresh_token: "rt-term".into(),
            updated_at: now_secs(),
            cached_user: None,
        },
    );
    let epoch = host.state.host_config.read().unwrap().context_epoch;

    // Create terminal with no agent_id -> falls back cleanly to user home directory.
    let created: Value = desktop_http::SIDEBAR_TERMINAL_CREATE
        .request(
            &client,
            &host_origin,
            &json!({
                "context_epoch": epoch,
                "tab_id": "term-tab-1",
                "conversation_id": "conv-term-1",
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
    assert!(!session_id.is_empty());
    assert!(!ticket.is_empty());

    // Connect WS, run an echo command, verify echoed output streams back.
    let ws_url = format!(
        "ws://127.0.0.1:{}/desktop/ws/terminal?ticket={ticket}&session_id={session_id}",
        host.port
    );
    let mut ws_req = ws_url.into_client_request().unwrap();
    ws_req.headers_mut().insert("Cookie", cap_cookie.parse().unwrap());
    ws_req.headers_mut().insert("Origin", host_origin.parse().unwrap());
    let (mut ws, _) = tokio_tungstenite::connect_async(ws_req).await.unwrap();

    let echo_cmd = if cfg!(windows) {
        "echo CREWDEN_WS_TERM_42\r\n"
    } else {
        "echo CREWDEN_WS_TERM_42\n"
    };
    ws.send(tokio_tungstenite::tungstenite::Message::Text(
        json!({ "type": "input", "data": echo_cmd }).to_string(),
    ))
    .await
    .unwrap();

    let mut collected = String::new();
    let deadline = Instant::now() + Duration::from_secs(if cfg!(windows) { 15 } else { 5 });
    while Instant::now() < deadline && !collected.contains("CREWDEN_WS_TERM_42") {
        if let Ok(Some(Ok(msg))) =
            tokio::time::timeout(Duration::from_millis(400), ws.next()).await
        {
            if let Ok(txt) = msg.into_text() {
                if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                    if v["type"] == "output" {
                        if let Some(d) = v["data"].as_str() {
                            collected.push_str(d);
                        }
                    }
                }
            }
        }
    }
    assert!(
        collected.contains("CREWDEN_WS_TERM_42"),
        "expected terminal WS output to include marker, got: {collected:?}"
    );

    // Dropping the WS and calling create with the same tab_id re-attaches to the live PTY
    // without spawning a new shell, issuing a fresh ticket whose first frame is `resync`.
    drop(ws);
    let reattached: Value = desktop_http::SIDEBAR_TERMINAL_CREATE
        .request(
            &client,
            &host_origin,
            &json!({
                "context_epoch": epoch,
                "tab_id": "term-tab-1",
                "conversation_id": "conv-term-1",
                "cols": 90,
                "rows": 28,
            }),
        )
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(reattached["session_id"].as_str(), Some(session_id.as_str()));
    let ticket2 = reattached["ticket"].as_str().unwrap().to_string();
    assert_ne!(ticket2, ticket);

    let ws_url2 = format!(
        "ws://127.0.0.1:{}/desktop/ws/terminal?ticket={ticket2}&session_id={session_id}",
        host.port
    );
    let mut ws_req2 = ws_url2.into_client_request().unwrap();
    ws_req2.headers_mut().insert("Cookie", cap_cookie.parse().unwrap());
    ws_req2.headers_mut().insert("Origin", host_origin.parse().unwrap());
    let (mut ws2, _) = tokio_tungstenite::connect_async(ws_req2).await.unwrap();
    let first_msg = tokio::time::timeout(Duration::from_secs(3), ws2.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let first_val: Value = serde_json::from_str(&first_msg.into_text().unwrap()).unwrap();
    assert_eq!(first_val["type"], "resync");
    assert!(
        first_val["data"]
            .as_str()
            .unwrap_or("")
            .contains("CREWDEN_WS_TERM_42"),
        "expected resync replay to preserve prior output, got: {first_val:?}"
    );
    drop(ws2);

    // Status reports running=true.
    let status: Value = client
        .get(format!(
            "{host_origin}{}?session_id={session_id}&context_epoch={epoch}",
            desktop_http::SIDEBAR_TERMINAL_STATUS.path
        ))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status["running"], json!(true));

    // Closing terminal terminates cleanly and removes session.
    let close_res: Value = desktop_http::SIDEBAR_TERMINAL_CLOSE
        .request(
            &client,
            &host_origin,
            &json!({ "context_epoch": epoch, "session_id": session_id }),
        )
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(close_res["ok"], json!(true));
}
