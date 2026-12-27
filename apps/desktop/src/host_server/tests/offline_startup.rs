use super::*;

#[tokio::test]
async fn solo_startup_returning_user_serves_spa_immediately_and_fast_fails_im_proxy_with_503() {
    let tmp = tempfile::tempdir().unwrap();
    let fake_repo = tmp.path().join("fake-repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
    fs::create_dir_all(fake_repo.join("apps/node/dist")).unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head><title>Crewden SPA</title></head><body><div id=\"root\">returning-spa</div></body></html>",
    )
    .unwrap();

    let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    // Spin up a mock upstream IM server so we can prove 503 fast-fail occurs BEFORE hitting upstream,
    // and that proxying resumes cleanly once `set_solo_ready()` is called.
    let im_port = spawn_fake_im(Arc::new(Mutex::new(true)), Arc::new(Mutex::new(false))).await;
    let host = start_host_server_full(
        paths.clone(),
        None,
        None,
        Some(fake_repo),
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();

    *host.state.seed_status.write().unwrap() = SeedPreparationState::Ready;
    {
        let mut cfg = host.state.host_config.write().unwrap();
        cfg.workspace_mode = WorkspaceMode::Solo;
        cfg.solo_im_port = im_port;
        cfg.im_origin = format!("http://127.0.0.1:{im_port}");
    }
    *host.state.solo_status.write().unwrap() = SoloStartupState::Starting;
    host.state
        .begin_solo_startup_progress(SoloStartupPhase::WaitingImReady);

    let client = reqwest::Client::new();
    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let cookie = format!("{}={}", CAP_COOKIE_NAME, host.state.cap_token);

    // 1. Brand-new Solo install (no persisted Solo session) still gets the static splash page.
    assert!(!host.state.has_returning_solo_session());
    let fresh_html = client
        .get(format!("{host_origin}/"))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(fresh_html.contains("data-testid=\"solo-startup-meta\""));
    assert!(!fresh_html.contains("returning-spa"));

    // 1b. Corrupt cached_user or non-active membership_status still falls back to splash page.
    host.state.sessions.write().unwrap().by_origin.insert(
        SOLO_STORAGE_KEY.to_string(),
        StoredSessionEntry {
            user_id: "u-solo-bad".into(),
            owner_id: "owner-solo-bad".into(),
            username: "bad".into(),
            refresh_token: "rt-bad".into(),
            updated_at: 1,
            cached_user: Some(json!({ "id": 123, "membership_status": "active" })),
        },
    );
    assert!(!host.state.has_returning_solo_session());
    host.state.sessions.write().unwrap().by_origin.remove(SOLO_STORAGE_KEY);

    // 2. Persist a valid active Solo session (returning user) -> `/` serves React SPA immediately!
    let upstream = json!({
        "user": {
            "id": "u-solo-1",
            "username": "local-owner",
            "owner_id": "owner-solo-1",
            "display_name": "Local Owner",
            "locale": "zh",
            "default_entry_node_id": null,
            "owned_node_ids": [],
            "created_at": "2026-12-01T00:00:00Z",
            "membership_status": "active",
            "team_role": "owner",
            "team": {
                "name": "本机团队",
                "active_member_count": 1,
                "invite_enabled": false,
                "public_application_enabled": false,
                "pending_request_count": 0
            },
            "is_company_admin": true,
            "is_solo_owner": true
        },
        "access_token": "solo-at-1",
        "refresh_token": "solo-rt-1"
    });
    persist_auth_session_from_im(&host.state, SOLO_STORAGE_KEY, &upstream, None).unwrap();

    let returning_html = client
        .get(format!("{host_origin}/"))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(returning_html.contains("returning-spa"));
    assert!(returning_html.contains("window.__CREWDEN_DESKTOP__="));
    assert!(returning_html.contains("\"hasStoredSession\":true"));
    assert!(returning_html.contains("\"soloStartupState\":\"starting\""));
    assert!(!returning_html.contains("data-testid=\"solo-startup-meta\""));

    // 3. While Solo is Starting, `/im/v1/*` proxy & `/im/v1/auth/refresh` fast-fail with 503 JSON
    //    without calling the upstream server and without clearing the stored Solo session.
    let proxy_res = client
        .get(format!("{host_origin}/im/v1/auth/me"))
        .header("Origin", &host_origin)
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(proxy_res.status(), StatusCode::SERVICE_UNAVAILABLE);
    let proxy_body: Value = proxy_res.json().await.unwrap();
    assert!(proxy_body["detail"].as_str().is_some_and(|s| !s.is_empty()));

    let refresh_res = client
        .post(format!("{host_origin}/im/v1/auth/refresh"))
        .header("Origin", &host_origin)
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(refresh_res.status(), StatusCode::SERVICE_UNAVAILABLE);
    let refresh_body: Value = refresh_res.json().await.unwrap();
    assert!(refresh_body["detail"].as_str().is_some_and(|s| !s.is_empty()));
    assert!(
        host.state
            .sessions
            .read()
            .unwrap()
            .by_origin
            .contains_key(SOLO_STORAGE_KEY),
        "503 during Solo startup must preserve stored Solo session"
    );

    // 4. Failed state still serves returning SPA and fast-fails `/im/v1/*` with 503.
    host.state.set_solo_failed("spawn failed".to_string());
    let failed_html = client
        .get(format!("{host_origin}/"))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(failed_html.contains("returning-spa"));
    assert!(failed_html.contains("\"soloStartupState\":\"failed\""));
    let failed_proxy = client
        .get(format!("{host_origin}/im/v1/auth/me"))
        .header("Origin", &host_origin)
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(failed_proxy.status(), StatusCode::SERVICE_UNAVAILABLE);

    // 5. If seed is NOT ready, returning user still gets the seed preparation splash.
    *host.state.seed_status.write().unwrap() = SeedPreparationState::Preparing;
    let unseeded_html = client
        .get(format!("{host_origin}/"))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(!unseeded_html.contains("returning-spa"));
    assert!(unseeded_html.contains("data-testid=\"solo-startup-meta\""));
    *host.state.seed_status.write().unwrap() = SeedPreparationState::Ready;

    // 6. Once Solo transitions to Ready, `/im/v1/auth/me` proxies normally to upstream IM.
    host.state.set_solo_ready();
    let ready_proxy = client
        .get(format!("{host_origin}/im/v1/auth/me"))
        .header("Origin", &host_origin)
        .header("Cookie", &cookie)
        .header("Authorization", "Bearer acc-1")
        .send()
        .await
        .unwrap();
    assert_eq!(ready_proxy.status(), StatusCode::OK);
}

#[tokio::test]
async fn seed_preparation_splash_escapes_script_breakouts_and_exposes_post_failure_logs() {
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server_full(
        paths.clone(),
        None,
        None,
        None,
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();

    // 1. While Preparing / Ready without failure, /desktop/v1/context omits log tails (null).
    *host.state.seed_status.write().unwrap() = SeedPreparationState::Preparing;
    let preparing_ctx = build_context_payload(&host.state);
    assert!(desktop_http::valid_context_reply(&preparing_ctx));
    assert!(preparing_ctx["host_log_tail"].is_null());
    assert!(preparing_ctx["solo_log_tail"].is_null());

    // 2. Simulate post-T=0 failure logs containing case-insensitive `</script>` and JS line separators.
    fs::create_dir_all(paths.host_log_path().parent().unwrap()).unwrap();
    fs::create_dir_all(paths.solo_im_log_path().parent().unwrap()).unwrap();
    fs::write(
        paths.host_log_path(),
        "FATAL: upstream returned <html></SCRIPT><script>window.pwned=1</script>\u{2028}line2\n",
    )
    .unwrap();
    fs::write(
        paths.solo_im_log_path(),
        "Solo IM crashed on port bind <!-- </script> -->\u{2029}tail\n",
    )
    .unwrap();
    {
        let mut cfg = host.state.host_config.write().unwrap();
        cfg.saved_workspaces.push(crate::config::SavedWorkspaceEntry {
            storage_key: "https://team.example.com".to_string(),
            mode: WorkspaceMode::Remote,
            im_origin: "https://team.example.com".to_string(),
            label: "Team </script> Alpha".to_string(),
            keep_alive_in_background: false,
            last_used_at: 1,
            lan_im_id: None,
        });
    }
    *host.state.seed_status.write().unwrap() =
        SeedPreparationState::Failed("Archive corrupt </script>".to_string());

    // 3. Context payload now exposes fresh post-failure `host_log_tail` & `solo_log_tail`.
    let failed_ctx = build_context_payload(&host.state);
    assert!(desktop_http::valid_context_reply(&failed_ctx));
    assert!(
        failed_ctx["host_log_tail"]
            .as_str()
            .unwrap()
            .contains("</SCRIPT><script>window.pwned=1"),
        "post-failure host_log_tail must be included in /desktop/v1/context"
    );
    assert!(
        failed_ctx["solo_log_tail"]
            .as_str()
            .unwrap()
            .contains("Solo IM crashed on port bind"),
        "post-failure solo_log_tail must be included in /desktop/v1/context"
    );

    // 4. Rendered splash HTML escapes `<` and U+2028/U+2029 inside `<script>` and remains valid JSON.
    let html = render_seed_preparation_html(&host.state);
    let script_start = html.find("<script>").unwrap() + "<script>".len();
    let script_end = html[script_start..].find("</script>").unwrap() + script_start;
    assert!(
        html[script_end + "</script>".len()..]
            .to_ascii_lowercase()
            .find("</script>")
            .is_none(),
        "inline INIT JSON must never terminate the <script> block early"
    );
    let script_body = &html[script_start..script_end];
    assert!(!script_body.contains('\u{2028}'));
    assert!(!script_body.contains('\u{2029}'));
    let init_prefix = "const INIT = ";
    let init_pos = script_body.find(init_prefix).unwrap() + init_prefix.len();
    let init_end = script_body[init_pos..].find(";\n").unwrap() + init_pos;
    let parsed_init: Value =
        serde_json::from_str(&script_body[init_pos..init_end]).expect("valid escaped INIT JSON");
    assert_eq!(parsed_init["seedError"], "Archive corrupt </script>");
    assert!(
        parsed_init["savedRemoteWorkspaces"]
            .as_array()
            .unwrap()
            .iter()
            .any(|ws| ws["label"] == "Team </script> Alpha"),
        "savedRemoteWorkspaces={}",
        parsed_init["savedRemoteWorkspaces"]
    );

    // 5. When seed is Ready in Solo mode and Solo startup fails, context also exposes fresh log tails.
    *host.state.seed_status.write().unwrap() = SeedPreparationState::Ready;
    host.state.host_config.write().unwrap().workspace_mode = WorkspaceMode::Solo;
    host.state
        .set_solo_failed("Solo IM bind failed".to_string());
    let solo_failed_ctx = build_context_payload(&host.state);
    assert!(desktop_http::valid_context_reply(&solo_failed_ctx));
    assert!(
        solo_failed_ctx["solo_log_tail"]
            .as_str()
            .unwrap()
            .contains("Solo IM crashed on port bind"),
        "Solo startup failure must expose solo_log_tail in /desktop/v1/context"
    );
}
