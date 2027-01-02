use super::*;
use super::super::local_bridge::{
    delete_acp_worker_local_bridge, runtime_settings_converged,
    update_runtime_settings_local_bridge, upsert_acp_worker_local_bridge, LocalBridgeCallOutcome,
};
use axum::{routing::get, Json, Router};
use std::sync::atomic::{AtomicUsize, Ordering};
use tempfile::tempdir;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

enum MockReplyAction {
    Reply(Value),
    RawLine(String),
    DropAfterRead,
}

fn receipt_inspect_payload(runtimes: &[&str], approval_model: Option<&str>) -> Value {
    json!({
        "ownership": "managed_online", "node_name": "Receipt Test Node", "version": "1.2.3",
        "autostart": true, "scheduled_at_login": false, "node_id": "node-rcpt-1",
        "owner_id": "owner-rcpt-1", "desktop_managed": true, "running": true, "ready": true,
        "connected": true, "active_tasks": 2, "pid": 23456,
        "worker_runtime": runtimes.first().copied().unwrap_or("dsh"), "worker_runtimes": runtimes,
        "workers": [{
            "runtime": "dsh", "enabled": true, "available": true, "resolved_path": "/usr/bin/node",
            "detail": "ready", "model_probe_status": "ready", "default_model": "deepseek:deepseek-chat",
            "models": [{ "id": "deepseek:deepseek-chat", "display_name": "DeepSeek Chat", "is_default": true }],
            "checked_at": "2026-12-29T00:00:00.000Z"
        }],
        "browser": {
            "supported": true, "state": "not_paired", "chrome_installed": false,
            "chrome_running": false, "chrome_version_ok": false, "selected_profile": "Default",
            "extension_installed": false, "profiles": []
        },
        "proxy": { "enabled": false, "url": "", "no_proxy": "localhost,127.0.0.1" },
        "tool_approval_model": approval_model,
        "guardrail": { "enabled": true, "source": "explicit", "model": approval_model },
        "registered_models": [
            { "name": "deepseek:deepseek-chat", "display_name": "DeepSeek Chat" },
            { "name": "deepseek:deepseek-reasoner", "display_name": "DeepSeek Reasoner" }
        ],
        "environment": [{ "key": "FOO", "value": "bar" }], "agents": [], "logs": ["[gateway] ready"]
    })
}

fn spawn_receipt_mock_bridge<F>(endpoint: String, handler: F) -> tokio::task::JoinHandle<()>
where
    F: Fn(Value) -> MockReplyAction + Send + Sync + 'static,
{
    let handler = Arc::new(handler);
    #[cfg(unix)]
    {
        let _ = fs::remove_file(&endpoint);
        let listener = tokio::net::UnixListener::bind(&endpoint).expect("bind unix bridge");
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let handler = handler.clone();
                tokio::spawn(async move {
                    let (rd, mut wr) = stream.into_split();
                    let mut lines = BufReader::new(rd).lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        let Ok(req) = serde_json::from_str::<Value>(&line) else { break };
                        match handler(req) {
                            MockReplyAction::Reply(reply) => {
                                let _ = wr.write_all(format!("{reply}\n").as_bytes()).await;
                                let _ = wr.flush().await;
                            }
                            MockReplyAction::RawLine(raw) => {
                                let _ = wr.write_all(format!("{raw}\n").as_bytes()).await;
                                let _ = wr.flush().await;
                            }
                            MockReplyAction::DropAfterRead => break,
                        }
                    }
                });
            }
        })
    }
    #[cfg(windows)]
    {
        use tokio::net::windows::named_pipe::ServerOptions;
        let first_server = ServerOptions::new()
            .first_pipe_instance(true)
            .create(&endpoint)
            .expect("create first named pipe instance");
        tokio::spawn(async move {
            let mut server = first_server;
            loop {
                if server.connect().await.is_err() {
                    break;
                }
                let connected = server;
                server = match ServerOptions::new().create(&endpoint) {
                    Ok(next) => next,
                    Err(_) => break,
                };
                let handler = handler.clone();
                tokio::spawn(async move {
                    let (rd, mut wr) = tokio::io::split(connected);
                    let mut lines = BufReader::new(rd).lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        let Ok(req) = serde_json::from_str::<Value>(&line) else { break };
                        match handler(req) {
                            MockReplyAction::Reply(reply) => {
                                let _ = wr.write_all(format!("{reply}\n").as_bytes()).await;
                                let _ = wr.flush().await;
                            }
                            MockReplyAction::RawLine(raw) => {
                                let _ = wr.write_all(format!("{raw}\n").as_bytes()).await;
                                let _ = wr.flush().await;
                            }
                            MockReplyAction::DropAfterRead => break,
                        }
                    }
                });
            }
        })
    }
}

async fn setup_receipt_host() -> (tempfile::TempDir, RunningHostServer, PathBuf, String) {
    let mock_im = Router::new().route(
        "/im/v1/auth/me",
        get(|| async {
            Json(json!({
                "id": "u-rcpt-1",
                "username": "alice",
                "display_name": "Alice",
                "owner_id": "owner-rcpt-1",
                "locale": "zh-CN",
                "default_entry_node_id": null,
                "owned_node_ids": [],
                "created_at": "2026-12-29T00:00:00Z",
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
    // No dev_repo_root and no seed runtime bundle -> any CLI fallback immediately fails with 500.
    let host = start_host_server(paths.clone(), Some(&im_origin), None, Arc::new(NoopUiBridge::default()))
        .await
        .unwrap();
    let storage_key = host.state.host_config.read().unwrap().storage_key();
    let conn_dir = paths.connection_dir(&storage_key).unwrap();
    fs::create_dir_all(&conn_dir).unwrap();
    let config_path = paths.connection_config_path(&storage_key).unwrap();
    fs::write(&config_path, "node:\n  node_id: node-rcpt-1\n").unwrap();
    fs::write(conn_dir.join(".desktop-active.json"), "{\"active\":true}").unwrap();
    let host_origin = format!("http://127.0.0.1:{}", host.port);
    (tmp, host, config_path, host_origin)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_bridge_distinguishes_pre_connect_unreachable_from_post_write_receipt_lost() {
    let tmp = tempdir().unwrap();
    let absent_cfg = tmp.path().join("absent-config.yaml");
    let absent_endpoint = local_node_bridge_endpoint(&absent_cfg);

    let unreachable = update_runtime_settings_local_bridge(
        &absent_endpoint,
        "owner-rcpt-1",
        Some(json!(["dsh"])),
        Some(json!("deepseek:deepseek-chat")),
        Some(json!([])),
        Duration::from_secs(2),
    )
    .await;
    assert!(matches!(unreachable, LocalBridgeCallOutcome::Unreachable));

    let cfg = tmp.path().join("drop-config.yaml");
    let endpoint = local_node_bridge_endpoint(&cfg);
    let mode = Arc::new(AtomicUsize::new(0));
    let mode_ref = mode.clone();
    let bridge_task = spawn_receipt_mock_bridge(endpoint.clone(), move |_req| {
        match mode_ref.load(Ordering::SeqCst) {
            0 => MockReplyAction::DropAfterRead,
            1 => MockReplyAction::RawLine("{not-json".to_string()),
            2 => MockReplyAction::Reply(json!({ "id": "wrong-id", "ok": true, "result": {} })),
            _ => MockReplyAction::Reply(json!({ "id": "update-runtime-settings", "ok": true, "result": {} })),
        }
    });

    for (idx, label) in [(0, "eof"), (1, "malformed json"), (2, "wrong id"), (3, "schema mismatch")] {
        mode.store(idx, Ordering::SeqCst);
        let outcome = update_runtime_settings_local_bridge(
            &endpoint,
            "owner-rcpt-1",
            Some(json!(["dsh"])),
            Some(json!("deepseek:deepseek-chat")),
            Some(json!([])),
            Duration::from_secs(2),
        )
        .await;
        assert!(
            matches!(outcome, LocalBridgeCallOutcome::ReceiptLost),
            "expected ReceiptLost for {label}"
        );
    }

    mode.store(0, Ordering::SeqCst);
    let upsert = upsert_acp_worker_local_bridge(
        &endpoint,
        "owner-rcpt-1",
        &json!({
            "runtime_id": "acp:demo",
            "display_name": "Demo",
            "command": "demo",
            "args": [],
            "mode": "acp",
            "env_updates": [],
            "enable": true
        }),
        Duration::from_secs(2),
    )
    .await;
    assert!(matches!(upsert, LocalBridgeCallOutcome::ReceiptLost));

    let del = delete_acp_worker_local_bridge(
        &endpoint,
        "owner-rcpt-1",
        &json!({ "runtime_id": "acp:demo" }),
        Duration::from_secs(2),
    )
    .await;
    assert!(matches!(del, LocalBridgeCallOutcome::ReceiptLost));

    let req = json!({
        "worker_runtimes": ["codex", "dsh"],
        "tool_approval_model": "deepseek:deepseek-reasoner",
        "environment": [{ "key": "FOO", "value": "bar" }]
    });
    assert!(runtime_settings_converged(
        &req,
        &receipt_inspect_payload(&["dsh", "codex"], Some("deepseek:deepseek-reasoner"))
    ));
    assert!(!runtime_settings_converged(
        &req,
        &receipt_inspect_payload(&["dsh"], Some("deepseek:deepseek-reasoner"))
    ));
    assert!(!runtime_settings_converged(
        &req,
        &receipt_inspect_payload(&["dsh", "codex"], Some("deepseek:deepseek-chat"))
    ));
    // Partial PATCH convergence: omitted fields must not block convergence; explicit null requires None; empty {} is false.
    assert!(runtime_settings_converged(
        &json!({ "worker_runtimes": ["dsh", "codex"] }),
        &receipt_inspect_payload(&["dsh", "codex"], Some("deepseek:deepseek-reasoner"))
    ));
    assert!(runtime_settings_converged(
        &json!({ "tool_approval_model": "deepseek:deepseek-reasoner" }),
        &receipt_inspect_payload(&["dsh"], Some("deepseek:deepseek-reasoner"))
    ));
    assert!(runtime_settings_converged(
        &json!({ "tool_approval_model": Value::Null }),
        &receipt_inspect_payload(&["dsh"], None)
    ));
    assert!(!runtime_settings_converged(
        &json!({ "tool_approval_model": Value::Null }),
        &receipt_inspect_payload(&["dsh"], Some("deepseek:deepseek-reasoner"))
    ));
    assert!(!runtime_settings_converged(
        &json!({}),
        &receipt_inspect_payload(&["dsh"], None)
    ));

    bridge_task.abort();
    #[cfg(unix)]
    let _ = fs::remove_file(&endpoint);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handle_local_config_converges_on_applied_receipt_lost_and_fails_closed_otherwise() {
    let (_tmp, host, config_path, host_origin) = setup_receipt_host().await;
    let client = reqwest::Client::new();
    let cap_cookie = format!("{CAP_COOKIE_NAME}={}", host.state.cap_token);
    let endpoint = local_node_bridge_endpoint(&config_path);

    let applied_model = Arc::new(Mutex::new(Some("deepseek:deepseek-chat".to_string())));
    let applied_runtimes = Arc::new(Mutex::new(vec!["dsh".to_string()]));
    let should_apply = Arc::new(std::sync::atomic::AtomicBool::new(true));

    let model_ref = applied_model.clone();
    let runtimes_ref = applied_runtimes.clone();
    let apply_ref = should_apply.clone();
    let bridge_task = spawn_receipt_mock_bridge(endpoint.clone(), move |req| {
        let id = req["id"].as_str().unwrap_or("");
        match req["method"].as_str().unwrap_or("") {
            "local.runtime_settings.update" => {
                if apply_ref.load(Ordering::SeqCst) {
                    *model_ref.lock().unwrap() = req["tool_approval_model"].as_str().map(str::to_string);
                    if let Some(arr) = req["worker_runtimes"].as_array() {
                        *runtimes_ref.lock().unwrap() = arr
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect();
                    }
                }
                // Drop connection right after mutating (or failing to mutate) without sending reply.
                MockReplyAction::DropAfterRead
            }
            "local.inspect" => {
                let model = model_ref.lock().unwrap().clone();
                let rts = runtimes_ref.lock().unwrap().clone();
                let rt_refs: Vec<&str> = rts.iter().map(String::as_str).collect();
                MockReplyAction::Reply(json!({
                    "id": id,
                    "ok": true,
                    "result": receipt_inspect_payload(&rt_refs, model.as_deref())
                }))
            }
            "local.acp_workers.upsert" | "local.acp_workers.delete" => MockReplyAction::DropAfterRead,
            _ => MockReplyAction::Reply(json!({ "id": id, "ok": false, "code": "unknown_method", "message": "unknown" })),
        }
    });

    // 1. Write applied then connection dropped -> readback confirms convergence, 200 OK with restarted: false (0 CLI fallback).
    let converged_resp = client
        .put(format!("{host_origin}/desktop/v1/local-node/config"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-rcpt")
        .json(&json!({
            "worker_runtimes": ["dsh", "codex"],
            "tool_approval_model": "deepseek:deepseek-reasoner",
            "environment": [{ "key": "FOO", "value": "bar" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(converged_resp.status(), StatusCode::OK);
    let converged_json: Value = converged_resp.json().await.unwrap();
    assert_eq!(converged_json["restarted"], false);
    assert_eq!(converged_json["tool_approval_model"], "deepseek:deepseek-reasoner");
    assert_eq!(converged_json["worker_runtimes"], json!(["dsh", "codex"]));

    // 2. Connection dropped WITHOUT applying write -> fails closed with 503 (never falls through to CLI).
    should_apply.store(false, Ordering::SeqCst);
    let unapplied_resp = client
        .put(format!("{host_origin}/desktop/v1/local-node/config"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-rcpt")
        .json(&json!({
            "worker_runtimes": ["dsh"],
            "tool_approval_model": null,
            "environment": [{ "key": "FOO", "value": "bar" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(unapplied_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(unapplied_resp.json::<Value>().await.unwrap()["code"], "runtime_settings_bridge_receipt_lost");

    // 3. ACP upsert/delete post-write drop fails closed with 503 (never falls through to CLI replay).
    let upsert_resp = client
        .post(format!("{host_origin}/desktop/v1/local-node/acp-workers/upsert"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-rcpt")
        .json(&json!({
            "runtime_id": "acp:demo", "display_name": "Demo", "command": "demo",
            "args": [], "mode": "acp", "env_updates": [], "enable": true
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(upsert_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(upsert_resp.json::<Value>().await.unwrap()["code"], "acp_worker_bridge_receipt_lost");

    let delete_resp = client
        .post(format!("{host_origin}/desktop/v1/local-node/acp-workers/delete"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-rcpt")
        .json(&json!({ "runtime_id": "acp:demo" }))
        .send()
        .await
        .unwrap();
    assert_eq!(delete_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(delete_resp.json::<Value>().await.unwrap()["code"], "acp_worker_bridge_receipt_lost");

    bridge_task.abort();
    #[cfg(unix)]
    let _ = fs::remove_file(&endpoint);

    // 4. Genuine pre-connect Unreachable (bridge gone) falls through to CLI path (403 foreign_owner from CLI or 500 missing bundle, NEVER 503 receipt_lost).
    tokio::time::sleep(Duration::from_millis(50)).await;
    let fallback_resp = client
        .put(format!("{host_origin}/desktop/v1/local-node/config"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-rcpt")
        .json(&json!({ "worker_runtimes": ["dsh"], "tool_approval_model": null, "environment": [{ "key": "FOO", "value": "bar" }] }))
        .send()
        .await
        .unwrap();
    let fallback_status = fallback_resp.status();
    let fallback_text = fallback_resp.text().await.unwrap();
    assert!(
        fallback_status == StatusCode::FORBIDDEN || fallback_status == StatusCode::INTERNAL_SERVER_ERROR,
        "expected Unreachable to fall through to CLI (403/500), got {fallback_status}: {fallback_text}"
    );
    assert!(!fallback_text.contains("runtime_settings_bridge_receipt_lost"));
}
