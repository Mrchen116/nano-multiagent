use super::*;

#[tokio::test]
async fn pair_redeem_persists_session_without_leaking_refresh_token_and_pair_node_deep_link_stages_confirmation() {
    use axum::{http::HeaderMap as AxumHeaders, routing::post, Json, Router};
    use tempfile::tempdir;

    let mock_im = Router::new().route(
        "/im/v1/auth/pair-redeem",
        post(move |headers: AxumHeaders, Json(body): Json<Value>| async move {
            assert!(
                headers.get("x-im-session").is_none(),
                "Desktop host must request program session tokens, not browser cookies"
            );
            assert_eq!(body["code"], json!("CRWD-NODE-8888-9999"));
            assert_eq!(body["bind_desktop_node"], json!(true));
            (
                StatusCode::OK,
                Json(json!({
                    "access_token": "paired-access-tok",
                    "refresh_token": "paired-refresh-secret-tok",
                    "kind": "node",
                    "user": {
                        "id": "u-owner-1",
                        "username": "local",
                        "owner_id": "u-owner-1",
                        "display_name": "小李",
                        "locale": "zh-CN",
                        "default_entry_node_id": "computer-host-1",
                        "owned_node_ids": ["computer-host-1"],
                        "created_at": "2026-12-10T00:00:00Z",
                        "membership_status": "active", "team_role": "member",
                        "is_company_admin": false,
                        "personal_space_enabled": true,
                        "is_solo_owner": true
                    }
                })),
            )
        }),
    );
    let im_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let im_port = im_listener.local_addr().unwrap().port();
    let im_origin = format!("http://127.0.0.1:{}", im_port);
    tokio::spawn(async move {
        let _ = axum::serve(im_listener, mock_im).await;
    });

    let tmp = tempdir().unwrap();
    let fake_repo = tmp.path().join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head></head><body>pair</body></html>",
    )
    .unwrap();
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    fs::write(fake_repo.join("apps/node/lib/cli.js"), "// stub").unwrap();

    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server_full(
        paths.clone(),
        Some(&im_origin),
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

    // 1. `POST /im/v1/auth/pair-redeem` persists refresh_token in `sessions.json[im_origin]` and strips it from WebView response.
    let redeem_res = client
        .post(format!("{}/im/v1/auth/pair-redeem", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .json(&json!({
            "code": "CRWD-NODE-8888-9999",
            "bind_desktop_node": true,
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(redeem_res.status(), reqwest::StatusCode::OK);
    let redeem_json: Value = redeem_res.json().await.unwrap();
    assert_eq!(redeem_json["access_token"], json!("paired-access-tok"));
    assert_eq!(redeem_json["kind"], json!("node"));
    assert_eq!(redeem_json["user"]["is_solo_owner"], json!(true));
    assert!(
        redeem_json.get("refresh_token").is_none(),
        "refresh_token must never leak to WebView"
    );
    let persisted_sessions: StoredSessionsFile =
        serde_json::from_str(&fs::read_to_string(paths.sessions_path()).unwrap()).unwrap();
    assert_eq!(
        persisted_sessions.by_origin[&im_origin].refresh_token,
        "paired-refresh-secret-tok"
    );

    // 2. `crewden-desktop://pair-node` stages `pending_server_switch` with `pairing_code` & `pairing_kind = "node"`.
    handle_deep_link_url(
        &host.state,
        "crewden-desktop://pair-node?im=https%3A%2F%2Fmacbook.tail99.ts.net&code=CRWD-1111-2222-3333",
    );
    let ctx_node: Value = client
        .get(format!("{}/desktop/v1/context", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(super::desktop_http::valid_context_reply(&ctx_node));
    assert_eq!(ctx_node["im_origin"], json!(im_origin));
    assert_eq!(
        ctx_node["pending_server_switch"],
        json!({
            "target_origin": "https://macbook.tail99.ts.net",
            "is_cleartext_http": false,
            "pairing_code": "CRWD-1111-2222-3333",
            "pairing_kind": "node",
        })
    );

    // 3. Public cleartext HTTP in `pair-node` is rejected into `deep_link_error` and clears `pending_server_switch`.
    handle_deep_link_url(
        &host.state,
        "crewden-desktop://pair-node?im=http%3A%2F%2Fevil.example&code=CRWD-1111-2222-3333",
    );
    let ctx_rejected: Value = client
        .get(format!("{}/desktop/v1/context", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(ctx_rejected["pending_server_switch"].is_null());
    assert!(ctx_rejected["deep_link_error"]
        .as_str()
        .unwrap_or("")
        .contains("https://"));
}
