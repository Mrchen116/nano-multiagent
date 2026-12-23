use super::*;

#[cfg(unix)]
#[tokio::test]
async fn local_work_prepare_and_ws_enforce_read_only_and_remote_fallback() {
    use axum::{routing::get, Json, Router};
    use futures_util::{SinkExt, StreamExt};
    use tempfile::tempdir;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::UnixListener;
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as TungMessage};

    let mock_im = Router::new().route(
        "/im/v1/auth/me",
        get(|| async {
            Json(json!({
                "id": "u-work-1",
                "username": "alice",
                "display_name": "Alice",
                "owner_id": "owner-work-1",
                "locale": "zh-CN",
                "default_entry_node_id": null,
                "owned_node_ids": [],
                "created_at": "2026-12-10T00:00:00Z",
                "membership_status": "active",
                "team_role": "owner",
                "is_company_admin": true
            }))
        }),
    );
    let im_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let im_origin = format!("http://127.0.0.1:{}", im_listener.local_addr().unwrap().port());
    tokio::spawn(async move {
        let _ = axum::serve(im_listener, mock_im).await;
    });

    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server(paths.clone(), Some(&im_origin), None, Arc::new(NoopUiBridge::default()))
        .await
        .unwrap();
    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let client = reqwest::Client::new();
    let cap_cookie = format!("{CAP_COOKIE_NAME}={}", host.state.cap_token);

    // 1. Without a local connection config, prepare falls back cleanly to remote mode.
    let remote_res: Value = desktop_http::WORK_PREPARE
        .request(&client, &host_origin, &json!({ "agent_id": "pa-1" }))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-work")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(remote_res, json!({ "mode": "remote" }));

    // 2. Stand up a mock local-node Unix bridge for this workspace.
    let storage_key = host.state.host_config.read().unwrap().storage_key();
    let conn_dir = paths.connection_dir(&storage_key).unwrap();
    fs::create_dir_all(&conn_dir).unwrap();
    let config_path = paths.connection_config_path(&storage_key).unwrap();
    fs::write(&config_path, "node_id: node-local-1\n").unwrap();
    let endpoint = local_node_bridge_endpoint(&config_path);
    let _ = fs::remove_file(&endpoint);
    let ipc_listener = UnixListener::bind(&endpoint).unwrap();
    let _ipc_task = tokio::spawn(async move {
        while let Ok((stream, _)) = ipc_listener.accept().await {
            tokio::spawn(async move {
                let (rd, mut wr) = stream.into_split();
                let mut lines = BufReader::new(rd).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let Ok(req) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    let method = req["method"].as_str().unwrap_or("");
                    if method == "local.work.check" {
                        let id = req["id"].as_str().unwrap_or("");
                        let available = req["agentId"].as_str() == Some("pa-1")
                            && req["ownerId"].as_str() == Some("owner-work-1");
                        let reply = json!({
                            "id": id,
                            "type": "work_check",
                            "ok": true,
                            "result": {
                                "available": available,
                                "node_id": "node-local-1",
                                "main_session_id": "main-1"
                            }
                        });
                        let _ = wr.write_all(format!("{reply}\n").as_bytes()).await;
                    } else if method == "local.work.prepare" {
                        let observer_id = req["observerId"].as_str().unwrap_or("");
                        let ready = json!({
                            "type": "work_ready",
                            "observerId": observer_id,
                            "snapshot": {
                                "agent_id": "pa-1",
                                "main_session_id": "main-1",
                                "sessions": [],
                                "turns": [],
                                "has_more_turns": false
                            }
                        });
                        let _ = wr.write_all(format!("{ready}\n").as_bytes()).await;
                        let live = json!({
                            "type": "work_event",
                            "observerId": observer_id,
                            "event": { "kind": "stream", "session_id": "main-1", "phase": "start" }
                        });
                        let _ = wr.write_all(format!("{live}\n").as_bytes()).await;
                    } else if method == "local.work.request" {
                        let observer_id = req["observerId"].as_str().unwrap_or("");
                        let request_id = req["requestId"].as_str().unwrap_or("");
                        let reply = json!({
                            "type": "work_result",
                            "observerId": observer_id,
                            "requestId": request_id,
                            "value": { "item_id": "tool:c1", "kind": "tool", "payload": { "tool_name": "bash" } }
                        });
                        let _ = wr.write_all(format!("{reply}\n").as_bytes()).await;
                    }
                }
            });
        }
    });

    // 3. Unknown/remote agent returns remote fallback; owned local agent returns local + ticket.
    let remote_agent: Value = desktop_http::WORK_PREPARE
        .request(&client, &host_origin, &json!({ "agent_id": "other-agent" }))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-work")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(remote_agent, json!({ "mode": "remote" }));

    let local_res: Value = desktop_http::WORK_PREPARE
        .request(&client, &host_origin, &json!({ "agent_id": "pa-1" }))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-work")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(local_res["mode"], json!("local"));
    assert_eq!(local_res["node_id"], json!("node-local-1"));
    let ticket = local_res["ticket"].as_str().unwrap().to_string();
    assert!(!ticket.is_empty());

    // 4. Open WS with ticket, receive work_ready + work_event, allow read item, reject write action.
    let ws_url = format!(
        "ws://127.0.0.1:{}/desktop/ws/work?agent_id=pa-1&ticket={ticket}",
        host.port
    );
    let mut ws_req = ws_url.into_client_request().unwrap();
    ws_req.headers_mut().insert("Cookie", cap_cookie.parse().unwrap());
    ws_req.headers_mut().insert("Origin", host_origin.parse().unwrap());
    let (mut ws, _) = tokio_tungstenite::connect_async(ws_req).await.unwrap();

    let first = ws.next().await.unwrap().unwrap().into_text().unwrap();
    let first_json: Value = serde_json::from_str(&first).unwrap();
    assert_eq!(first_json["type"], json!("work_ready"));

    let second = ws.next().await.unwrap().unwrap().into_text().unwrap();
    let second_json: Value = serde_json::from_str(&second).unwrap();
    assert_eq!(second_json["type"], json!("work_event"));

    // Non-read-only action is rejected by Desktop host before IPC.
    ws.send(TungMessage::Text(
        json!({ "requestId": "req-write", "action": "send", "text": "hello" }).to_string(),
    ))
    .await
    .unwrap();
    let denied = ws.next().await.unwrap().unwrap().into_text().unwrap();
    let denied_json: Value = serde_json::from_str(&denied).unwrap();
    assert_eq!(denied_json["type"], json!("work_error"));
    assert_eq!(denied_json["code"], json!("read_only"));

    // Allowed read-only item action succeeds via IPC.
    ws.send(TungMessage::Text(
        json!({ "requestId": "req-item", "action": "item", "sessionId": "main-1", "turnId": "t1", "itemId": "tool:c1" })
            .to_string(),
    ))
    .await
    .unwrap();
    let item_msg = ws.next().await.unwrap().unwrap().into_text().unwrap();
    let item_json: Value = serde_json::from_str(&item_msg).unwrap();
    assert_eq!(item_json["type"], json!("work_result"));
    assert_eq!(item_json["requestId"], json!("req-item"));
}
