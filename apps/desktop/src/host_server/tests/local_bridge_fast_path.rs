use super::*;
#[cfg(windows)]
use super::super::local_bridge::apply_desktop_autostart_flag;
use super::super::local_bridge::{
    map_local_bridge_error_status, update_runtime_settings_local_bridge, LocalBridgeCallOutcome,
};
use axum::{routing::get, Json, Router};
use std::sync::atomic::{AtomicUsize, Ordering};
use tempfile::tempdir;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

fn mock_inspect_payload(approval_model: Option<&str>) -> Value {
    json!({
        "ownership": "managed_online",
        "node_name": "Fast Test Node",
        "version": "1.2.3",
        "autostart": true,
        "scheduled_at_login": false,
        "node_id": "node-fast-1",
        "owner_id": "owner-fast-1",
        "desktop_managed": true,
        "running": true,
        "ready": true,
        "connected": true,
        "active_tasks": 0,
        "pid": 12345,
        "worker_runtime": "dsh",
        "worker_runtimes": ["dsh"],
        "workers": [
            {
                "runtime": "dsh",
                "enabled": true,
                "available": true,
                "resolved_path": "/usr/bin/node",
                "detail": "ready",
                "model_probe_status": "ready",
                "default_model": "deepseek:deepseek-chat",
                "models": [
                    { "id": "deepseek:deepseek-chat", "display_name": "DeepSeek Chat", "is_default": true }
                ],
                "checked_at": "2026-12-28T00:00:00.000Z"
            }
        ],
        "browser": {
            "supported": true,
            "state": "not_paired",
            "chrome_installed": false,
            "chrome_running": false,
            "chrome_version_ok": false,
            "selected_profile": "Default",
            "extension_installed": false,
            "profiles": []
        },
        "proxy": {
            "enabled": false,
            "url": "",
            "no_proxy": "localhost,127.0.0.1"
        },
        "tool_approval_model": approval_model,
        "guardrail": {
            "enabled": true,
            "source": "explicit",
            "model": approval_model
        },
        "registered_models": [
            { "name": "deepseek:deepseek-chat", "display_name": "DeepSeek Chat" },
            { "name": "deepseek:deepseek-reasoner", "display_name": "DeepSeek Reasoner" }
        ],
        "environment": [{ "key": "FOO", "value": "bar" }],
        "agents": [],
        "logs": ["[gateway] ready"]
    })
}

fn spawn_mock_bridge_ipc<F>(endpoint: String, handler: F) -> tokio::task::JoinHandle<()>
where
    F: Fn(Value) -> Option<Value> + Send + Sync + 'static,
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
                        if let Ok(req) = serde_json::from_str::<Value>(&line) {
                            if let Some(reply) = handler(req) {
                                let _ = wr.write_all(format!("{reply}\n").as_bytes()).await;
                                let _ = wr.flush().await;
                            } else {
                                // Keep socket open without replying to exercise timeout handling.
                                tokio::time::sleep(Duration::from_secs(5)).await;
                            }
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
                        if let Ok(req) = serde_json::from_str::<Value>(&line) {
                            if let Some(reply) = handler(req) {
                                let _ = wr.write_all(format!("{reply}\n").as_bytes()).await;
                                let _ = wr.flush().await;
                            } else {
                                tokio::time::sleep(Duration::from_secs(5)).await;
                            }
                        }
                    }
                });
            }
        })
    }
}

#[tokio::test]
async fn workspace_node_status_requires_live_ipc_and_never_replays_a_stale_snapshot() {
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server(
        paths.clone(),
        Some("https://test.example.com"),
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let key = host.state.host_config.read().unwrap().storage_key();
    let dir = paths.connection_dir(&key).unwrap();
    fs::create_dir_all(&dir).unwrap();
    let config = dir.join("config.yaml");
    fs::write(&config, "node: {}").unwrap();
    fs::write(dir.join(".desktop-active.json"), r#"{"user_stopped":true}"#).unwrap();

    let origin = format!("http://127.0.0.1:{}", host.port);
    let client = reqwest::Client::new();
    let workspace = || async {
        let snapshot: Value = super::desktop_http::WORKSPACES
            .request(&client, &origin)
            .header("Origin", &origin)
            .header("Cookie", format!("{CAP_COOKIE_NAME}={}", host.state.cap_token))
            .send().await.unwrap().json().await.unwrap();
        assert!(super::desktop_http::valid_workspaces_reply(&snapshot));
        snapshot["items"].as_array().unwrap().iter()
            .find(|item| item["storage_key"] == key).unwrap().clone()
    };
    // User intent alone does not acknowledge a successful shutdown.
    assert_eq!(workspace().await["node_state"], "unknown");
    let snapshot = dir.join(".gateway-state.json");
    fs::write(&snapshot, "{").unwrap();
    assert_eq!(workspace().await["node_state"], "unknown");
    fs::write(&snapshot, json!({
        "ready": true, "connected": true, "pid": std::process::id(),
    }).to_string()).unwrap();
    let stale = workspace().await;
    assert_eq!(stale["node_state"], "unknown");
    assert_eq!(stale["node_online"], false);
    let phase = Arc::new(AtomicUsize::new(0));
    let current = phase.clone();
    let endpoint = local_node_bridge_endpoint(&config);
    let bridge = spawn_mock_bridge_ipc(endpoint.clone(), move |req| {
        let stage = current.load(Ordering::SeqCst);
        Some(json!({"id": req["id"], "ok": true, "result": {
            "node_id": "node", "owner_id": "owner", "node_epoch": null,
            "ready": true, "connected": stage >= 2, "pid": 1, "active_tasks": 0,
        }}))
    });
    // A serving bridge with an unrelated snapshot cannot establish readiness.
    assert_eq!(workspace().await["node_state"], "unknown");
    for (index, expected) in ["not_ready", "disconnected", "online", "not_ready"].iter().enumerate() {
        fs::write(&snapshot, json!({"pid": 1, "ready": index == 1 || index == 2}).to_string()).unwrap();
        phase.store(index, Ordering::SeqCst);
        let item = workspace().await;
        assert_eq!(item["node_state"], *expected);
        assert_eq!(item["node_online"], index == 2);
    }
    bridge.abort();
    #[cfg(unix)]
    let _ = fs::remove_file(endpoint);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn desktop_host_serves_online_local_node_routes_via_direct_bridge_without_node_cli() {
    let mock_im = Router::new().route(
        "/im/v1/auth/me",
        get(|| async {
            Json(json!({
                "id": "u-fast-1",
                "username": "alice",
                "display_name": "Alice",
                "owner_id": "owner-fast-1",
                "locale": "zh-CN",
                "default_entry_node_id": null,
                "owned_node_ids": [],
                "created_at": "2026-12-28T00:00:00Z",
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

    // No dev_repo_root and no seed runtime bundle -> any accidental CLI fallback will fail immediately!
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

    let storage_key = host.state.host_config.read().unwrap().storage_key();
    let conn_dir = paths.connection_dir(&storage_key).unwrap();
    fs::create_dir_all(&conn_dir).unwrap();
    let config_path = paths.connection_config_path(&storage_key).unwrap();
    fs::write(&config_path, "node:\n  node_id: node-fast-1\n").unwrap();
    fs::write(conn_dir.join(".desktop-active.json"), "{\"active\":true}").unwrap();

    let current_model = Arc::new(Mutex::new(Some("deepseek:deepseek-chat".to_string())));
    let calls = Arc::new(AtomicUsize::new(0));
    let endpoint = local_node_bridge_endpoint(&config_path);
    let model_ref = current_model.clone();
    let calls_ref = calls.clone();
    let bridge_task = spawn_mock_bridge_ipc(endpoint.clone(), move |req| {
        calls_ref.fetch_add(1, Ordering::SeqCst);
        let id = req["id"].as_str().unwrap_or("");
        let method = req["method"].as_str().unwrap_or("");
        match method {
            "local.inspect" => {
                let model = model_ref.lock().unwrap().clone();
                Some(json!({
                    "id": id,
                    "ok": true,
                    "result": mock_inspect_payload(model.as_deref())
                }))
            }
            "local.runtime_settings.update" => {
                let next = if let Some(raw_model) = req.get("tool_approval_model") {
                    let parsed = raw_model.as_str().map(|s| s.to_string());
                    if parsed.as_deref() == Some("unknown:model") {
                        return Some(json!({
                            "id": id,
                            "ok": false,
                            "code": "unregistered_approval_model",
                            "message": "审核模型未在当前节点注册"
                        }));
                    }
                    *model_ref.lock().unwrap() = parsed.clone();
                    parsed
                } else {
                    model_ref.lock().unwrap().clone()
                };
                Some(json!({
                    "id": id,
                    "ok": true,
                    "result": {
                        "worker_runtimes": mock_inspect_payload(next.as_deref())["workers"],
                        "tool_approval_model": next,
                        "guardrail": { "enabled": true, "source": "explicit", "model": next }
                    }
                }))
            }
            "local.workers.refresh" => Some(json!({
                "id": id,
                "ok": true,
                "result": {
                    "worker_runtimes": mock_inspect_payload(None)["workers"],
                    "workers": mock_inspect_payload(None)["workers"]
                }
            })),
            "local.acp_workers.probe" => Some(json!({
                "id": id,
                "ok": true,
                "result": {
                    "probe": {
                        "outcome": "ready",
                        "available": true,
                        "resolved_path": "/usr/bin/demo",
                        "detail": "ok",
                        "default_model": null,
                        "models": [],
                        "available_modes": [],
                        "default_mode": null,
                        "checked_at": "2026-12-28T00:00:00.000Z"
                    }
                }
            })),
            "local.acp_workers.upsert" => Some(json!({
                "id": id,
                "ok": true,
                "result": {
                    "worker_runtimes": mock_inspect_payload(None)["workers"],
                    "catalog_item": mock_inspect_payload(None)["workers"][0],
                    "workers": mock_inspect_payload(None)["workers"]
                }
            })),
            "local.acp_workers.delete" => {
                if req["runtime_id"].as_str() == Some("acp:in-use") {
                    return Some(json!({
                        "id": id,
                        "ok": false,
                        "code": "acp_worker_in_use_by_main_agent",
                        "message": "仍有助手正在使用该自定义 Worker"
                    }));
                }
                Some(json!({
                    "id": id,
                    "ok": true,
                    "result": {
                        "worker_runtimes": mock_inspect_payload(None)["workers"],
                        "workers": mock_inspect_payload(None)["workers"]
                    }
                }))
            }
            _ => Some(json!({ "id": id, "ok": false, "code": "unknown_method", "message": "unknown" })),
        }
    });

    // 1. GET /desktop/v1/local-node/inspect served directly via local.inspect
    let inspect_resp = client
        .get(format!("{host_origin}/desktop/v1/local-node/inspect"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-fast")
        .send()
        .await
        .unwrap();
    assert_eq!(inspect_resp.status(), StatusCode::OK);
    let inspect_json: Value = inspect_resp.json().await.unwrap();
    assert_eq!(inspect_json["ownership"], "managed_online");
    assert_eq!(inspect_json["tool_approval_model"], "deepseek:deepseek-chat");
    assert!(
        inspect_json.get("scheduled_at_login").is_none(),
        "apply_desktop_autostart_flag must strip internal scheduled_at_login",
    );

    // 2. PUT /desktop/v1/local-node/config hot-applies via bridge without restart and returns restarted: false
    let save_resp = client
        .put(format!("{host_origin}/desktop/v1/local-node/config"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-fast")
        .json(&json!({
            "worker_runtimes": ["dsh"],
            "tool_approval_model": "deepseek:deepseek-reasoner",
            "environment": [{ "key": "FOO", "value": "bar" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(save_resp.status(), StatusCode::OK);
    let save_json: Value = save_resp.json().await.unwrap();
    assert_eq!(save_json["restarted"], false);
    assert_eq!(save_json["tool_approval_model"], "deepseek:deepseek-reasoner");
    assert!(save_json.get("scheduled_at_login").is_none());

    // 2b. Empty PUT /desktop/v1/local-node/config ({}) is rejected explicitly before hitting bridge or CLI.
    let calls_before_malformed = calls.load(Ordering::SeqCst);
    let malformed_resp = client
        .put(format!("{host_origin}/desktop/v1/local-node/config"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-fast")
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert!(malformed_resp.status().is_client_error() || malformed_resp.status().is_server_error());
    let malformed_body = malformed_resp.text().await.unwrap();
    assert!(
        malformed_body.contains("Invalid local-admin Config request"),
        "expected explicit config validation rejection, got: {malformed_body}"
    );
    assert_eq!(calls.load(Ordering::SeqCst), calls_before_malformed);

    // 2c. Partial PATCH with only `worker_runtimes` omits `tool_approval_model` over bridge and preserves saved approval model.
    let partial_runtimes_resp = client
        .put(format!("{host_origin}/desktop/v1/local-node/config"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-fast")
        .json(&json!({ "worker_runtimes": ["dsh"] }))
        .send()
        .await
        .unwrap();
    assert_eq!(partial_runtimes_resp.status(), StatusCode::OK);
    let partial_runtimes_json: Value = partial_runtimes_resp.json().await.unwrap();
    assert_eq!(partial_runtimes_json["restarted"], false);
    assert_eq!(partial_runtimes_json["tool_approval_model"], "deepseek:deepseek-reasoner");

    // 2d. Partial PATCH with explicit `tool_approval_model: null` clears approval model via bridge.
    let clear_model_resp = client
        .put(format!("{host_origin}/desktop/v1/local-node/config"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-fast")
        .json(&json!({ "tool_approval_model": Value::Null }))
        .send()
        .await
        .unwrap();
    assert_eq!(clear_model_resp.status(), StatusCode::OK);
    let clear_model_json: Value = clear_model_resp.json().await.unwrap();
    assert_eq!(clear_model_json["restarted"], false);
    assert!(clear_model_json["tool_approval_model"].is_null());

    // 3. Business error on PUT /desktop/v1/local-node/config returns 422 directly (no restart, no CLI fallback)
    let bad_model_resp = client
        .put(format!("{host_origin}/desktop/v1/local-node/config"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-fast")
        .json(&json!({
            "worker_runtimes": ["dsh"],
            "tool_approval_model": "unknown:model",
            "environment": [{ "key": "FOO", "value": "bar" }]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_model_resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let bad_model_json: Value = bad_model_resp.json().await.unwrap();
    assert_eq!(bad_model_json["code"], "unregistered_approval_model");

    // 4. POST /desktop/v1/local-node/refresh-workers served via bridge
    let refresh_resp = client
        .post(format!("{host_origin}/desktop/v1/local-node/refresh-workers"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-fast")
        .send()
        .await
        .unwrap();
    assert_eq!(refresh_resp.status(), StatusCode::OK);
    let refresh_json: Value = refresh_resp.json().await.unwrap();
    assert_eq!(refresh_json["delegated_to_daemon"], true);
    assert!(refresh_json["workers"].is_array());

    // 5. ACP worker probe / upsert / delete (ok + 409 in-use) served via bridge
    let probe_resp = client
        .post(format!("{host_origin}/desktop/v1/local-node/acp-workers/probe"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-fast")
        .json(&json!({ "command": "demo", "args": [], "mode": "acp", "env_updates": [] }))
        .send()
        .await
        .unwrap();
    assert_eq!(probe_resp.status(), StatusCode::OK);
    assert_eq!(probe_resp.json::<Value>().await.unwrap()["probe"]["outcome"], "ready");

    let upsert_resp = client
        .post(format!("{host_origin}/desktop/v1/local-node/acp-workers/upsert"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-fast")
        .json(&json!({
            "runtime_id": "acp:demo",
            "display_name": "Demo",
            "command": "demo",
            "args": [],
            "mode": "acp",
            "env_updates": [],
            "enable": true
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(upsert_resp.status(), StatusCode::OK);
    let upsert_json: Value = upsert_resp.json().await.unwrap();
    assert_eq!(upsert_json["delegated_to_daemon"], true);
    assert!(upsert_json["workers"].is_array());

    let delete_in_use = client
        .post(format!("{host_origin}/desktop/v1/local-node/acp-workers/delete"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-fast")
        .json(&json!({ "runtime_id": "acp:in-use" }))
        .send()
        .await
        .unwrap();
    assert_eq!(delete_in_use.status(), StatusCode::CONFLICT);
    assert_eq!(delete_in_use.json::<Value>().await.unwrap()["code"], "acp_worker_in_use_by_main_agent");

    let delete_ok = client
        .post(format!("{host_origin}/desktop/v1/local-node/acp-workers/delete"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-fast")
        .json(&json!({ "runtime_id": "acp:demo" }))
        .send()
        .await
        .unwrap();
    assert_eq!(delete_ok.status(), StatusCode::OK);
    let delete_json: Value = delete_ok.json().await.unwrap();
    assert_eq!(delete_json["delegated_to_daemon"], true);
    assert!(delete_json["workers"].is_array());

    assert!(calls.load(Ordering::SeqCst) >= 8);
    bridge_task.abort();
    #[cfg(unix)]
    let _ = fs::remove_file(&endpoint);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn older_daemon_omitting_workers_never_replays_mutating_acp_rpc_and_projects_workers() {
    let mock_im = Router::new().route(
        "/im/v1/auth/me",
        get(|| async {
            Json(json!({
                "id": "u-old-1",
                "username": "bob",
                "display_name": "Bob",
                "owner_id": "owner-old-1",
                "locale": "zh-CN",
                "default_entry_node_id": null,
                "owned_node_ids": [],
                "created_at": "2026-12-28T00:00:00Z",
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

    let storage_key = host.state.host_config.read().unwrap().storage_key();
    let conn_dir = paths.connection_dir(&storage_key).unwrap();
    fs::create_dir_all(&conn_dir).unwrap();
    let config_path = paths.connection_config_path(&storage_key).unwrap();
    fs::write(&config_path, "node:\n  node_id: node-old-1\n").unwrap();

    let upsert_calls = Arc::new(AtomicUsize::new(0));
    let delete_calls = Arc::new(AtomicUsize::new(0));
    let upsert_ref = upsert_calls.clone();
    let delete_ref = delete_calls.clone();
    let endpoint = local_node_bridge_endpoint(&config_path);
    let bridge_task = spawn_mock_bridge_ipc(endpoint.clone(), move |req| {
        let id = req["id"].as_str().unwrap_or("");
        match req["method"].as_str().unwrap_or("") {
            "local.acp_workers.upsert" => {
                upsert_ref.fetch_add(1, Ordering::SeqCst);
                Some(json!({
                    "id": id,
                    "ok": true,
                    "result": {
                        "worker_runtimes": mock_inspect_payload(None)["workers"],
                        "catalog_item": mock_inspect_payload(None)["workers"][0]
                    }
                }))
            }
            "local.acp_workers.delete" => {
                let count = delete_ref.fetch_add(1, Ordering::SeqCst);
                if count > 0 {
                    return Some(json!({
                        "id": id,
                        "ok": false,
                        "code": "acp_worker_not_found",
                        "message": "already deleted"
                    }));
                }
                Some(json!({
                    "id": id,
                    "ok": true,
                    "result": {
                        "worker_runtimes": mock_inspect_payload(None)["workers"]
                    }
                }))
            }
            "local.workers.refresh" => Some(json!({
                "id": id,
                "ok": true,
                "result": {
                    "worker_runtimes": mock_inspect_payload(None)["workers"]
                }
            })),
            _ => Some(json!({ "id": id, "ok": false, "code": "unknown_method", "message": "unknown" })),
        }
    });

    let upsert_resp = client
        .post(format!("{host_origin}/desktop/v1/local-node/acp-workers/upsert"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-old")
        .json(&json!({
            "runtime_id": "acp:legacy",
            "display_name": "Legacy",
            "command": "demo",
            "args": [],
            "mode": "acp",
            "env_updates": [],
            "enable": true
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(upsert_resp.status(), StatusCode::OK);
    let upsert_json: Value = upsert_resp.json().await.unwrap();
    assert_eq!(upsert_calls.load(Ordering::SeqCst), 1);
    assert_eq!(upsert_json["workers"][0].get("enabled"), None);

    let delete_resp = client
        .post(format!("{host_origin}/desktop/v1/local-node/acp-workers/delete"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-old")
        .json(&json!({ "runtime_id": "acp:legacy" }))
        .send()
        .await
        .unwrap();
    assert_eq!(delete_resp.status(), StatusCode::OK);
    let delete_json: Value = delete_resp.json().await.unwrap();
    assert_eq!(delete_calls.load(Ordering::SeqCst), 1);
    assert_eq!(delete_json["workers"][0].get("enabled"), None);

    let refresh_resp = client
        .post(format!("{host_origin}/desktop/v1/local-node/refresh-workers"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-old")
        .send()
        .await
        .unwrap();
    assert_eq!(refresh_resp.status(), StatusCode::OK);
    let refresh_json: Value = refresh_resp.json().await.unwrap();
    assert_eq!(refresh_json["workers"][0].get("enabled"), None);

    bridge_task.abort();
    #[cfg(unix)]
    let _ = fs::remove_file(&endpoint);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_inspect_returns_409_when_context_epoch_changes_during_bridge_ipc() {
    let mock_im = Router::new().route(
        "/im/v1/auth/me",
        get(|| async {
            Json(json!({
                "id": "u-epoch-1",
                "username": "carol",
                "display_name": "Carol",
                "owner_id": "owner-epoch-1",
                "locale": "zh-CN",
                "default_entry_node_id": null,
                "owned_node_ids": [],
                "created_at": "2026-12-28T00:00:00Z",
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

    let storage_key = host.state.host_config.read().unwrap().storage_key();
    let conn_dir = paths.connection_dir(&storage_key).unwrap();
    fs::create_dir_all(&conn_dir).unwrap();
    let config_path = paths.connection_config_path(&storage_key).unwrap();
    fs::write(&config_path, "node:\n  node_id: node-epoch-1\n").unwrap();
    fs::write(conn_dir.join(".desktop-active.json"), "{\"active\":true}").unwrap();

    let state_ref = host.state.clone();
    let endpoint = local_node_bridge_endpoint(&config_path);
    let bridge_task = spawn_mock_bridge_ipc(endpoint.clone(), move |req| {
        let id = req["id"].as_str().unwrap_or("");
        state_ref.host_config.write().unwrap().context_epoch += 1;
        Some(json!({
            "id": id,
            "ok": true,
            "result": mock_inspect_payload(None)
        }))
    });

    let resp = client
        .get(format!("{host_origin}/desktop/v1/local-node/inspect"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-epoch")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    bridge_task.abort();
    #[cfg(unix)]
    let _ = fs::remove_file(&endpoint);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_bridge_timeout_returns_timeout_outcome_and_error_status_mapping_matches_cli() {
    let tmp = tempdir().unwrap();
    let config_path = tmp.path().join("config.yaml");
    fs::write(&config_path, "node:\n  node_id: node-hang\n").unwrap();
    let endpoint = local_node_bridge_endpoint(&config_path);
    let bridge_task = spawn_mock_bridge_ipc(endpoint.clone(), |_req| None);

    let outcome = update_runtime_settings_local_bridge(
        &endpoint,
        "owner-1",
        Some(json!(["dsh"])),
        Some(json!("deepseek:deepseek-chat")),
        Some(json!([])),
        Duration::from_millis(120),
    )
    .await;
    assert!(matches!(outcome, LocalBridgeCallOutcome::Timeout));

    assert_eq!(map_local_bridge_error_status("unregistered_approval_model"), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(map_local_bridge_error_status("invalid_env_var"), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(map_local_bridge_error_status("acp_worker_in_use_by_main_agent"), StatusCode::CONFLICT);
    assert_eq!(map_local_bridge_error_status("node_updating"), StatusCode::CONFLICT);
    assert_eq!(map_local_bridge_error_status("foreign_owner"), StatusCode::FORBIDDEN);
    assert_eq!(map_local_bridge_error_status("acp_worker_not_found"), StatusCode::NOT_FOUND);
    assert_eq!(map_local_bridge_error_status("runtime_settings_update_failed"), StatusCode::INTERNAL_SERVER_ERROR);

    #[cfg(windows)]
    {
        let test_auto_dir = tmp.path().join("autostart");
        fs::create_dir_all(&test_auto_dir).unwrap();
        let mut paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().join("desktop")),
            ..Default::default()
        })
        .unwrap();
        paths.test_autostart_dir = Some(test_auto_dir);
        let mut body = json!({
            "ownership": "managed_online",
            "autostart": false,
            "scheduled_at_login": true
        });
        apply_desktop_autostart_flag(&paths, &config_path, &mut body);
        assert_eq!(body["autostart"], false);
        assert!(body.get("scheduled_at_login").is_none());
    }

    bridge_task.abort();
    #[cfg(unix)]
    let _ = fs::remove_file(&endpoint);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_inspect_forwards_scoped_query_flags_to_local_bridge_and_rejects_invalid_booleans() {
    let mock_im = Router::new().route(
        "/im/v1/auth/me",
        get(|| async {
            Json(json!({
                "id": "u-scope-1",
                "username": "alice",
                "display_name": "Alice",
                "owner_id": "owner-scope-1",
                "locale": "zh-CN",
                "default_entry_node_id": null,
                "owned_node_ids": [],
                "created_at": "2026-12-28T00:00:00Z",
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

    let storage_key = host.state.host_config.read().unwrap().storage_key();
    let conn_dir = paths.connection_dir(&storage_key).unwrap();
    fs::create_dir_all(&conn_dir).unwrap();
    let config_path = paths.connection_config_path(&storage_key).unwrap();
    fs::write(&config_path, "node:\n  node_id: node-scope-1\n").unwrap();
    fs::write(conn_dir.join(".desktop-active.json"), "{\"active\":true}").unwrap();

    let captured = Arc::new(Mutex::new(Vec::<Value>::new()));
    let captured_ref = captured.clone();
    let endpoint = local_node_bridge_endpoint(&config_path);
    let bridge_task = spawn_mock_bridge_ipc(endpoint.clone(), move |req| {
        captured_ref.lock().unwrap().push(req.clone());
        let id = req["id"].as_str().unwrap_or("");
        let mut payload = mock_inspect_payload(None);
        if req.get("includeLogs").and_then(Value::as_bool) == Some(false) {
            payload["logs"] = json!([]);
        }
        if req.get("includeBrowser").and_then(Value::as_bool) == Some(false) {
            payload.as_object_mut().unwrap().remove("browser");
        }
        if req.get("includeWorkers").and_then(Value::as_bool) == Some(false) {
            payload.as_object_mut().unwrap().remove("workers");
        }
        Some(json!({ "id": id, "ok": true, "result": payload }))
    });

    // 1. Scoped query params forward cleanly over local.inspect IPC.
    let scoped = client
        .get(format!(
            "{host_origin}/desktop/v1/local-node/inspect?include_logs=false&include_browser=false&probe_chrome=false&include_workers=false"
        ))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-scope")
        .send()
        .await
        .unwrap();
    assert_eq!(scoped.status(), StatusCode::OK);
    let scoped_json: Value = scoped.json().await.unwrap();
    assert_eq!(scoped_json["logs"], json!([]));
    assert!(scoped_json.get("browser").is_none());
    assert!(scoped_json.get("workers").is_none());

    // 2. Default request without flags omits optional scope fields on IPC.
    let default_resp = client
        .get(format!("{host_origin}/desktop/v1/local-node/inspect"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-scope")
        .send()
        .await
        .unwrap();
    assert_eq!(default_resp.status(), StatusCode::OK);

    // 3. Invalid boolean query value returns 400 before touching IPC.
    let bad = client
        .get(format!("{host_origin}/desktop/v1/local-node/inspect?include_logs=maybe"))
        .header("Cookie", &cap_cookie)
        .bearer_auth("tok-scope")
        .send()
        .await
        .unwrap();
    assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

    let frames = captured.lock().unwrap().clone();
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0]["includeLogs"], json!(false));
    assert_eq!(frames[0]["includeBrowser"], json!(false));
    assert_eq!(frames[0]["probeChrome"], json!(false));
    assert_eq!(frames[0]["includeWorkers"], json!(false));
    assert!(frames[1].get("includeLogs").is_none());
    assert!(frames[1].get("includeBrowser").is_none());
    assert!(frames[1].get("probeChrome").is_none());
    assert!(frames[1].get("includeWorkers").is_none());

    bridge_task.abort();
    #[cfg(unix)]
    let _ = fs::remove_file(&endpoint);
}
