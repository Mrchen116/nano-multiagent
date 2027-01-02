use super::*;

#[tokio::test]
async fn solo_bridge_endpoints_rollback_on_create_failure_and_docker_export_stdin_security() {
    use axum::{
        extract::Path as AxPath,
        routing::{get, patch, post},
        Json, Router,
    };
    use std::sync::atomic::{AtomicBool, Ordering};
    use tempfile::tempdir;

    let fail_create = Arc::new(AtomicBool::new(true));
    let fail_create_for_route = fail_create.clone();
    let configured_patches = Arc::new(Mutex::new(Vec::<Value>::new()));
    let patches_for_route = configured_patches.clone();

    let mock_team_im = Router::new()
        .route(
            "/im/v1/auth/me",
            get(|| async move {
                Json(json!({
                    "id": "u-team-1",
                    "username": "czj",
                    "display_name": "CZJ",
                    "owner_id": "owner-team-1",
                    "locale": "zh-CN",
                    "default_entry_node_id": "node-team-1",
                    "owned_node_ids": ["node-team-1"],
                    "created_at": "2026-12-10T00:00:00Z",
                    "membership_status": "active", "team_role": "member",
                    "is_company_admin": true
                }))
            }),
        )
        .route(
            "/im/v1/nodes/:node_id/agents",
            post(move |AxPath(node_id): AxPath<String>, Json(body): Json<Value>| {
                let fail = fail_create_for_route.clone();
                async move {
                    assert_eq!(node_id, "node-team-1");
                    if fail.load(Ordering::SeqCst) {
                        return (
                            StatusCode::CONFLICT,
                            Json(json!({ "code": "agent_exists", "detail": "Agent ID conflict" })),
                        )
                            .into_response();
                    }
                    (
                        StatusCode::CREATED,
                        Json(json!({
                            "agent_id": body["agent_id"],
                            "display_name": body["display_name"],
                            "collaboration_scope": body["collaboration_scope"],
                            "workspace_root": body["workspace_root"],
                            "profile_version": 7
                        })),
                    )
                        .into_response()
                }
            }),
        )
        .route(
            "/im/v1/agents/:agent_id/config",
            patch(move |AxPath(agent_id): AxPath<String>, Json(body): Json<Value>| {
                let patches = patches_for_route.clone();
                async move {
                    patches.lock().unwrap().push(json!({ "agent_id": agent_id, "body": body }));
                    (StatusCode::OK, Json(json!({ "ok": true })))
                }
            }),
        );

    let team_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let team_port = team_listener.local_addr().unwrap().port();
    let team_origin = format!("http://127.0.0.1:{}", team_port);
    tokio::spawn(async move {
        let _ = axum::serve(team_listener, mock_team_im).await;
    });

    let tmp = tempdir().unwrap();
    std::env::set_var("CREWDEN_SUPPRESS_OS_OPEN", "1");
    let admin_log = tmp.path().join("admin-calls.jsonl");
    let export_log = tmp.path().join("export-calls.jsonl");

    let fake_repo = transfer_fixture::install(tmp.path(), &admin_log, &export_log);

    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server_full(
        paths.clone(),
        Some(&team_origin),
        None,
        Some(fake_repo),
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();

    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let cap_cookie = format!("{}={}", CAP_COOKIE_NAME, host.state.cap_token);
    let client = reqwest::Client::new();

    // 1. Inspect Solo assets & import Solo models in Remote workspace
    let assets: Value = super::desktop_http::LOCAL_SOLO_ASSETS
        .request(&client, &host_origin)
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .bearer_auth("team-token-1")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(super::desktop_http::valid_local_solo_assets_reply(&assets));
    assert_eq!(assets["solo_initialized"], json!(true));

    let imported: Value = super::desktop_http::LOCAL_IMPORT_SOLO_MODELS
        .request(
            &client,
            &host_origin,
            &json!({ "providers": ["deepseek"] }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .bearer_auth("team-token-1")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(super::desktop_http::valid_local_import_solo_models_reply(&imported));

    // 2. Clone Solo agent when upstream `CREATE_NODE_AGENT` fails -> triggers `cleanup-solo-agent-clone` rollback!
    let clone_fail = super::desktop_http::LOCAL_CLONE_SOLO_AGENT
        .request(
            &client,
            &host_origin,
            &json!({
                "source_agent_id": "writer",
                "collaboration_scope": "project",
                "workspace_strategy": "new_isolated",
                "memory_strategy": "copy_snapshot"
            }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .bearer_auth("team-token-1")
        .send()
        .await
        .unwrap();
    assert_eq!(clone_fail.status(), reqwest::StatusCode::CONFLICT);
    let admin_calls_after_fail = fs::read_to_string(&admin_log).unwrap();
    assert!(
        admin_calls_after_fail.contains("\"cleanup-solo-agent-clone\""),
        "Failed CREATE_NODE_AGENT must trigger cleanup-solo-agent-clone rollback"
    );

    // 3. Clone Solo agent succeeds -> patches `CONFIGURE_AGENT` with `profile_version: 7` & calls `finalize-solo-agent-clone`!
    fail_create.store(false, Ordering::SeqCst);
    let cloned: Value = super::desktop_http::LOCAL_CLONE_SOLO_AGENT
        .request(
            &client,
            &host_origin,
            &json!({
                "source_agent_id": "writer",
                "display_name": "团队写稿专家",
                "collaboration_scope": "project",
                "workspace_strategy": "new_isolated",
                "memory_strategy": "copy_snapshot",
                "auto_import_required_models": true
            }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .bearer_auth("team-token-1")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(super::desktop_http::valid_local_clone_solo_agent_reply(&cloned));
    assert_eq!(cloned["agent_id"], json!("writer-team"));
    assert_eq!(cloned["heartbeat_synced"], json!(true));
    assert_eq!(cloned["memory_copied"], json!(true));
    let patches = configured_patches.lock().unwrap().clone();
    assert_eq!(patches.len(), 1);
    assert_eq!(patches[0]["body"]["profile_version"], json!(7));
    assert!(
        fs::read_to_string(&admin_log)
            .unwrap()
            .contains("\"finalize-solo-agent-clone\"")
    );

    // 4. Docker export: 404 before Solo DB exists; then succeeds with password strictly on `stdin` (never in `argv`)!
    let missing_db_res = super::desktop_http::SOLO_DOCKER_EXPORT
        .request(
            &client,
            &host_origin,
            &json!({
                "admin_username": "admin_czj",
                "admin_password": "SuperSecretPassword!99",
                "public_url": "http://localhost:8011"
            }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(missing_db_res.status(), reqwest::StatusCode::NOT_FOUND);

    fs::create_dir_all(paths.solo_im_data_dir()).unwrap();
    fs::write(paths.solo_im_db_path(), b"sqlite-solo-db").unwrap();

    // Missing Cap Cookie must be rejected (403)
    let unauth_export = super::desktop_http::SOLO_DOCKER_EXPORT
        .request(
            &client,
            &host_origin,
            &json!({
                "admin_username": "admin_czj",
                "admin_password": "SuperSecretPassword!99",
                "public_url": "http://localhost:8011"
            }),
        )
        .send()
        .await
        .unwrap();
    assert_eq!(unauth_export.status(), reqwest::StatusCode::FORBIDDEN);

    let exported: Value = super::desktop_http::SOLO_DOCKER_EXPORT
        .request(
            &client,
            &host_origin,
            &json!({
                "admin_username": "admin_czj",
                "admin_password": "SuperSecretPassword!99",
                "public_url": "http://localhost:8011"
            }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(super::desktop_http::valid_solo_docker_export_reply(&exported));
    assert_eq!(
        exported["file_name"],
        json!("crewden-im-migration-20261211.tar.gz")
    );
    assert!(exported.get("security_notice").is_none());

    let exported_non_ntfs: Value = super::desktop_http::SOLO_DOCKER_EXPORT
        .request(
            &client,
            &host_origin,
            &json!({
                "admin_username": "admin_non_ntfs",
                "admin_password": "SuperSecretPassword!99",
                "public_url": "http://localhost:8011"
            }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(super::desktop_http::valid_solo_docker_export_reply(&exported_non_ntfs));
    assert!(exported_non_ntfs["security_notice"]
        .as_str()
        .unwrap()
        .contains("NTFS"));

    let export_trace: Value = serde_json::from_str(
        fs::read_to_string(&export_log)
            .unwrap()
            .lines()
            .next()
            .unwrap(),
    )
    .unwrap();
    let argv_joined = serde_json::to_string(&export_trace["args"]).unwrap();
    assert!(
        !argv_joined.contains("SuperSecretPassword!99"),
        "admin_password must NEVER appear in process argv: {argv_joined}"
    );
    assert!(export_trace["solo_mode_env"].is_null());
    assert_eq!(
        export_trace["stdin"]["admin_password"],
        json!("SuperSecretPassword!99")
    );

    // 5. Reveal exported archive: rejects path traversal, reveals valid `.tar.gz` inside `<desktop_home>/exports`
    let bad_reveal = super::desktop_http::SOLO_DOCKER_EXPORT_REVEAL
        .request(
            &client,
            &host_origin,
            &json!({ "file_name": "../evil.tar.gz" }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(bad_reveal.status(), reqwest::StatusCode::BAD_REQUEST);

    let ok_reveal: Value = super::desktop_http::SOLO_DOCKER_EXPORT_REVEAL
        .request(
            &client,
            &host_origin,
            &json!({ "file_name": "crewden-im-migration-20261211.tar.gz" }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ok_reveal["ok"], json!(true));
}
