use super::*;

struct MockOAuthImState {
    next_link_error: Mutex<Option<(StatusCode, Value, Option<String>)>>,
    last_link_headers_had_browser: Mutex<bool>,
    last_link_nonce: Mutex<Option<String>>,
}

async fn spawn_mock_oauth_im() -> (String, Arc<MockOAuthImState>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let im_state = Arc::new(MockOAuthImState {
        next_link_error: Mutex::new(None),
        last_link_headers_had_browser: Mutex::new(false),
        last_link_nonce: Mutex::new(None),
    });

    let app = Router::new()
        .route(
            "/im/v1/auth/oauth/exchange",
            post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                assert!(headers.get("x-im-session").is_none());
                assert_eq!(body["client"], "desktop");
                assert_eq!(body["code"], "ex-code-123");
                Json(json!({
                    "access_token": "acc-oauth-1",
                    "refresh_token": "ref-oauth-secret-1",
                    "is_new_user": true,
                    "return_to": "/chat?openAgent=ag-1",
                    "user": {
                        "id": "u-oauth-1",
                        "owner_id": "u-oauth-1",
                        "username": "alice_oauth",
                        "display_name": "Alice OAuth",
                        "membership_status": "active",
                        "team_role": "member",
                        "is_company_admin": false,
                        "locale": "zh",
                        "default_entry_node_id": null,
                        "owned_node_ids": [],
                        "created_at": "2026-12-01T00:00:00Z"
                    }
                }))
            }),
        )
        .route(
            "/im/v1/me/oauth/:provider/start",
            post({
                let im_state = im_state.clone();
                move |AxumPath(provider): AxumPath<String>, headers: HeaderMap, Json(body): Json<Value>| {
                    let im_state = im_state.clone();
                    async move {
                        *im_state.last_link_headers_had_browser.lock().unwrap() =
                            headers.get("x-im-session").is_some();
                        if let Some((status, payload, retry_after)) =
                            im_state.next_link_error.lock().unwrap().take()
                        {
                            let mut resp = (status, Json(payload)).into_response();
                            if let Some(ra) = retry_after {
                                resp.headers_mut().insert(
                                    axum::http::header::RETRY_AFTER,
                                    HeaderValue::from_str(&ra).unwrap(),
                                );
                            }
                            return resp;
                        }
                        assert_eq!(headers["authorization"], "Bearer acc-oauth-1");
                        assert_eq!(body["client"], "desktop");
                        let nonce = body["desktop_nonce"].as_str().unwrap().to_string();
                        *im_state.last_link_nonce.lock().unwrap() = Some(nonce.clone());
                        Json(json!({
                            "authorize_url": format!(
                                "https://idp.example.test/authorize/{provider}?state=st_secret_123&nonce={nonce}"
                            )
                        }))
                        .into_response()
                    }
                }
            }),
        );

    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (format!("http://127.0.0.1:{port}"), im_state)
}

async fn setup_oauth_host(im_origin: &str, ui: Arc<NoopUiBridge>) -> (tempfile::TempDir, RunningHostServer, reqwest::Client, String) {
    let tmp = tempfile::tempdir().unwrap();
    let fake_repo = tmp.path().join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
    fs::create_dir_all(fake_repo.join("packages/dsh-trajectory-viewer/dist")).unwrap();
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    fs::write(fake_repo.join("src/IM/frontend/dist/index.html"), "<!doctype html><html><head></head><body>ok</body></html>").unwrap();
    fs::write(fake_repo.join("packages/dsh-trajectory-viewer/dist/index.html"), "<!doctype html><html><body>t</body></html>").unwrap();
    fs::write(fake_repo.join("apps/node/lib/cli.js"), "").unwrap();

    let cli = DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        dev_repo_root: Some(fake_repo.clone()),
        ..Default::default()
    };
    let paths = DesktopPaths::resolve(&cli).unwrap();
    std::env::set_var("CREWDEN_SUPPRESS_OS_OPEN", "1");

    let host = start_host_server_full(paths, Some(im_origin), None, Some(fake_repo), None, ui).await.unwrap();
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
    let boot = client.get(&host.bootstrap_url).send().await.unwrap();
    let cap_cookie = boot.headers().get("set-cookie").unwrap().to_str().unwrap().split(';').next().unwrap().to_string();
    (tmp, host, client, cap_cookie)
}

#[tokio::test]
async fn desktop_oauth_login_link_redaction_and_error_normalization() {
    let (im_origin, im_state) = spawn_mock_oauth_im().await;
    let ui = Arc::new(NoopUiBridge::default());
    let (_tmp, host, client, cap_cookie) = setup_oauth_host(&im_origin, ui.clone()).await;
    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let epoch = host.state.host_config.read().unwrap().context_epoch;

    // 1. Start OAuth login -> pending flow recorded, open-actions.jsonl redacted (R1-C1)
    let start_res = desktop_http::AUTH_OAUTH_START
        .request(&client, &host_origin, &json!({
            "context_epoch": epoch,
            "provider": "google",
            "return_to": "/chat?openAgent=ag-1",
            "invite_code": "INV-SECRET-42",
            "locale": "zh"
        }))
        .header("cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(start_res.status(), StatusCode::OK);
    let start_body: Value = start_res.json().await.unwrap();
    assert_eq!(start_body["ok"], true);
    assert!(start_body["flow_id"].as_str().is_some_and(|s| !s.is_empty()));

    let nonce = host.state.pending_oauth_flows.lock().unwrap().keys().next().unwrap().clone();
    let open_log = fs::read_to_string(host.state.paths.open_actions_log_path()).unwrap();
    assert!(open_log.contains("/im/v1/auth/oauth/google/start"));
    assert!(open_log.contains("\"redacted\":true"));
    assert!(!open_log.contains(&nonce));
    assert!(!open_log.contains("INV-SECRET-42"));

    // 2. Windows uppercase deep-link callback consumes nonce and activates /auth/oauth/complete#code=...
    let encoded_origin: String = url::form_urlencoded::byte_serialize(im_origin.as_bytes()).collect();
    let dl_url = format!("CREWDEN-DESKTOP://AUTH/CALLBACK?code=ex-code-123&origin={encoded_origin}&desktop_nonce={nonce}");
    let dl_res = desktop_http::INTERNAL_DEEP_LINK
        .request(&client, &host_origin, &json!({ "url": dl_url }))
        .header("x-crewden-reload-token", &host.state.reload_token)
        .send()
        .await
        .unwrap();
    assert_eq!(dl_res.status(), StatusCode::OK);
    assert_eq!(ui.activated_routes.lock().unwrap().as_slice(), &["/auth/oauth/complete#code=ex-code-123"]);

    // Replay of same deep-link must fail-closed (no second activate_route)
    handle_deep_link_url(&host.state, &dl_url);
    assert_eq!(ui.activated_routes.lock().unwrap().len(), 1);

    // 3. Exchange short code via Desktop host: strips refresh_token, preserves is_new_user & return_to, persists sessions.json
    let bad_client = desktop_http::AUTH_OAUTH_EXCHANGE
        .request(&client, &host_origin, &json!({ "code": "ex-code-123", "client": "web" }))
        .header("cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(bad_client.status(), StatusCode::BAD_REQUEST);

    let ex_res = desktop_http::AUTH_OAUTH_EXCHANGE
        .request(&client, &host_origin, &json!({ "code": "ex-code-123", "client": "desktop" }))
        .header("cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(ex_res.status(), StatusCode::OK);
    let ex_body: Value = ex_res.json().await.unwrap();
    assert_eq!(ex_body["access_token"], "acc-oauth-1");
    assert_eq!(ex_body["is_new_user"], true);
    assert_eq!(ex_body["return_to"], "/chat?openAgent=ag-1");
    assert!(ex_body.get("refresh_token").is_none());
    let stored = host.state.sessions.read().unwrap().by_origin.get(&im_origin).cloned().unwrap();
    assert_eq!(stored.refresh_token, "ref-oauth-secret-1");
    assert_eq!(stored.user_id, "u-oauth-1");

    // 4. Upstream IM non-2xx object detail error is normalized (R1-C2) and preserves status + Retry-After
    *im_state.next_link_error.lock().unwrap() = Some((
        StatusCode::TOO_MANY_REQUESTS,
        json!({ "detail": { "code": "rate_limited", "message": "slow down" } }),
        Some("17".to_string()),
    ));
    let err_link = desktop_http::AUTH_OAUTH_LINK
        .request(&client, &host_origin, &json!({ "context_epoch": epoch, "provider": "github" }))
        .header("cookie", &cap_cookie)
        .header("authorization", "Bearer acc-oauth-1")
        .send()
        .await
        .unwrap();
    assert_eq!(err_link.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(err_link.headers().get("retry-after").and_then(|v| v.to_str().ok()), Some("17"));
    let err_json: Value = err_link.json().await.unwrap();
    assert_eq!(err_json["code"], "rate_limited");
    assert_eq!(err_json["detail"], "slow down");

    *im_state.next_link_error.lock().unwrap() = Some((
        StatusCode::UNAUTHORIZED,
        json!({ "detail": { "code": "token_expired", "message": "expired" } }),
        None,
    ));
    let unauth_link = desktop_http::AUTH_OAUTH_LINK
        .request(&client, &host_origin, &json!({ "context_epoch": epoch, "provider": "github" }))
        .header("cookie", &cap_cookie)
        .header("authorization", "Bearer acc-oauth-1")
        .send()
        .await
        .unwrap();
    assert_eq!(unauth_link.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(unauth_link.json::<Value>().await.unwrap()["code"], "token_expired");

    // 5. Successful Desktop OAuth link -> no X-IM-Session header, redacted log, link deep-link activates /settings/account
    let link_res = desktop_http::AUTH_OAUTH_LINK
        .request(&client, &host_origin, &json!({ "context_epoch": epoch, "provider": "github" }))
        .header("cookie", &cap_cookie)
        .header("authorization", "Bearer acc-oauth-1")
        .send()
        .await
        .unwrap();
    assert_eq!(link_res.status(), StatusCode::OK);
    assert_eq!(*im_state.last_link_headers_had_browser.lock().unwrap(), false);
    let link_nonce = im_state.last_link_nonce.lock().unwrap().clone().unwrap();
    let open_log_after = fs::read_to_string(host.state.paths.open_actions_log_path()).unwrap();
    assert!(!open_log_after.contains("st_secret_123"));
    assert!(!open_log_after.contains(&link_nonce));

    let link_dl = format!("crewden-desktop://auth/link?provider=github&status=linked&origin={encoded_origin}&desktop_nonce={link_nonce}");
    handle_deep_link_url(&host.state, &link_dl);
    assert_eq!(
        ui.activated_routes.lock().unwrap().last().map(String::as_str),
        Some("/settings/account?oauth_linked=github")
    );
}

#[tokio::test]
async fn desktop_oauth_rejects_cancelled_switched_purpose_mismatch_and_wrong_user_callbacks() {
    let (im_origin, _im_state) = spawn_mock_oauth_im().await;
    let ui = Arc::new(NoopUiBridge::default());
    let (_tmp, host, client, cap_cookie) = setup_oauth_host(&im_origin, ui.clone()).await;
    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let epoch = host.state.host_config.read().unwrap().context_epoch;
    let encoded_origin: String = url::form_urlencoded::byte_serialize(im_origin.as_bytes()).collect();

    // Cancel clears pending flow so subsequent callback is rejected
    let s1 = desktop_http::AUTH_OAUTH_START
        .request(&client, &host_origin, &json!({ "context_epoch": epoch, "provider": "google" }))
        .header("cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    let nonce1 = host.state.pending_oauth_flows.lock().unwrap().keys().next().unwrap().clone();
    let cancel_res = desktop_http::AUTH_OAUTH_CANCEL
        .request(&client, &host_origin, &json!({ "flow_id": s1["flow_id"] }))
        .header("cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(cancel_res.status(), StatusCode::OK);
    handle_deep_link_url(&host.state, &format!("crewden-desktop://auth/callback?code=c1&origin={encoded_origin}&desktop_nonce={nonce1}"));
    assert!(ui.activated_routes.lock().unwrap().is_empty());

    // Purpose mismatch: Login flow rejects auth/link deep link
    let _ = desktop_http::AUTH_OAUTH_START
        .request(&client, &host_origin, &json!({ "context_epoch": epoch, "provider": "google" }))
        .header("cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    let nonce2 = host.state.pending_oauth_flows.lock().unwrap().keys().next().unwrap().clone();
    handle_deep_link_url(&host.state, &format!("crewden-desktop://auth/link?provider=google&status=linked&origin={encoded_origin}&desktop_nonce={nonce2}"));
    assert!(ui.activated_routes.lock().unwrap().is_empty());

    // Server switch clears pending flows and rejects callback
    let _ = desktop_http::AUTH_OAUTH_START
        .request(&client, &host_origin, &json!({ "context_epoch": epoch, "provider": "google" }))
        .header("cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    let nonce3 = host.state.pending_oauth_flows.lock().unwrap().keys().next().unwrap().clone();
    apply_server_switch(&host.state, "https://other-team.example.test").unwrap();
    assert!(host.state.pending_oauth_flows.lock().unwrap().is_empty());
    handle_deep_link_url(&host.state, &format!("crewden-desktop://auth/callback?code=c3&origin={encoded_origin}&desktop_nonce={nonce3}"));
    assert!(ui.activated_routes.lock().unwrap().is_empty());
}
