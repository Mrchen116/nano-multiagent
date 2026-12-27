use super::*;

#[tokio::test]
async fn seed_preparation_splash_surfaces_deep_link_confirmation_errors_and_switch_flow() {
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

    let extract_init = |html: &str| -> Value {
        let script_start = html.find("<script>").unwrap() + "<script>".len();
        let script_end = html[script_start..].find("</script>").unwrap() + script_start;
        assert!(
            html[script_end + "</script>".len()..]
                .to_ascii_lowercase()
                .find("</script>")
                .is_none(),
            "inline INIT JSON must not close <script> early"
        );
        let script_body = &html[script_start..script_end];
        let init_prefix = "const INIT = ";
        let init_pos = script_body.find(init_prefix).unwrap() + init_prefix.len();
        let init_end = script_body[init_pos..].find(";\n").unwrap() + init_pos;
        serde_json::from_str(&script_body[init_pos..init_end]).expect("valid splash INIT JSON")
    };

    // 1. Solo failure state: receiving a connect deep link embeds pendingServerSwitch and modal endpoints in splash HTML.
    *host.state.seed_status.write().unwrap() = SeedPreparationState::Ready;
    host.state.host_config.write().unwrap().workspace_mode = WorkspaceMode::Solo;
    host.state
        .set_solo_failed("等待本机工作区服务就绪超时（90 秒）。".to_string());
    handle_deep_link_url(
        &host.state,
        "crewden-desktop://connect?origin=https%3A%2F%2Fteam.example.com",
    );

    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let cap_cookie = format!("{}={}", CAP_COOKIE_NAME, host.state.cap_token);
    let client = reqwest::Client::new();

    let splash_html = client
        .get(format!("{}/", host_origin))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(splash_html.contains("data-testid=\"splash-deep-link-modal\""));
    let init_connect = extract_init(&splash_html);
    assert_eq!(
        init_connect["pendingServerSwitch"]["target_origin"],
        json!("https://team.example.com")
    );
    assert_eq!(
        init_connect["dismissPendingServer"]["path"],
        json!(desktop_http::DISMISS_PENDING_SERVER.path)
    );
    assert_eq!(
        init_connect["contextEventName"],
        json!(desktop_http::WINDOW_CONTEXT)
    );

    // 2. Dismissing via the advertised endpoint clears pending_server_switch and deep_link_error.
    let dismiss_res = desktop_http::DISMISS_PENDING_SERVER
        .request(&client, &host_origin)
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(dismiss_res.status(), StatusCode::OK);
    let ctx_after_dismiss = build_context_payload(&host.state);
    assert!(ctx_after_dismiss["pending_server_switch"].is_null());
    assert!(ctx_after_dismiss["deep_link_error"].is_null());

    // 3. Pairing deep link on private LAN HTTP while seed is Preparing embeds cleartext flag & pairing fields.
    *host.state.seed_status.write().unwrap() = SeedPreparationState::Preparing;
    handle_deep_link_url(
        &host.state,
        "crewden-desktop://pair-node?im=http%3A%2F%2F192.168.1.25%3A8080&code=PAIR-9988",
    );
    let init_pair = extract_init(&render_seed_preparation_html(&host.state));
    assert_eq!(
        init_pair["pendingServerSwitch"],
        json!({
            "target_origin": "http://192.168.1.25:8080",
            "is_cleartext_http": true,
            "pairing_code": "PAIR-9988",
            "pairing_kind": "node"
        })
    );

    // 4. Rejected public cleartext HTTP and breakout-laden invalid deep link surface escaped deepLinkError in splash INIT.
    handle_deep_link_url(
        &host.state,
        "crewden-desktop://connect?origin=http%3A%2F%2Fpublic.example.com",
    );
    let init_rejected = extract_init(&render_seed_preparation_html(&host.state));
    assert!(init_rejected["pendingServerSwitch"].is_null());
    assert!(
        init_rejected["deepLinkError"]
            .as_str()
            .unwrap()
            .contains("已拦截不安全的明文连接请求"),
        "deepLinkError={}",
        init_rejected["deepLinkError"]
    );
    *host.state.deep_link_error.lock().unwrap() =
        Some("Invalid </script><script>pwn()</script>\u{2028}link".to_string());
    let escaped_html = render_seed_preparation_html(&host.state);
    assert!(!escaped_html.contains('\u{2028}'));
    let init_escaped = extract_init(&escaped_html);
    assert_eq!(
        init_escaped["deepLinkError"],
        json!("Invalid </script><script>pwn()</script>\u{2028}link")
    );

    // 5. Confirming switch from Solo Failed state moves workspace to Remote and makes workspace ready.
    *host.state.seed_status.write().unwrap() = SeedPreparationState::Ready;
    handle_deep_link_url(
        &host.state,
        "crewden-desktop://connect?origin=https%3A%2F%2Fteam.example.com",
    );
    let switched: Value = desktop_http::SWITCH_SERVER
        .request(
            &client,
            &host_origin,
            &json!({ "mode": "remote", "im_origin": "https://team.example.com" }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(switched["workspace_mode"], json!("remote"));
    assert_eq!(switched["im_origin"], json!("https://team.example.com"));
    assert_eq!(switched["seed_ready"], json!(true));
    assert!(switched["pending_server_switch"].is_null());
    let cfg = host.state.host_config.read().unwrap().clone();
    assert!(host.state.is_workspace_ready(&cfg));

    // 6. Execute the rendered inline <script> in Node VM to verify the client state machine:
    //    (a) in-flight `dlBusy` blocks concurrent poll redirects so pairing_code is preserved (F1);
    //    (b) confirming a pairing link while seed is unpacking navigates to `/pair?...` once ready;
    //    (c) manual team switch while seed is unpacking clears stale `pendingPostSeedRoute` (F2);
    //    (d) switching modal target/error clears stale `#dl-action-err` (F3).
    let node_out = if cfg!(windows) {
        std::process::Command::new("where.exe").arg("node.exe").output().ok()
    } else {
        std::process::Command::new("which").arg("node").output().ok()
    };
    if let Some(node_bin) = node_out
        .filter(|o| o.status.success())
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty())
                .map(PathBuf::from)
        })
        .filter(|p| p.is_file())
    {
        *host.state.seed_status.write().unwrap() = SeedPreparationState::Preparing;
        host.state.host_config.write().unwrap().workspace_mode = WorkspaceMode::Solo;
        handle_deep_link_url(
            &host.state,
            "crewden-desktop://pair-node?im=https%3A%2F%2Fteam-a.example.com&code=PAIR-9988",
        );
        let pair_html = render_seed_preparation_html(&host.state);
        let s_start = pair_html.find("<script>").unwrap() + "<script>".len();
        let s_end = pair_html[s_start..].find("</script>").unwrap() + s_start;
        let script_file = tmp.path().join("splash-inline.js");
        fs::write(&script_file, &pair_html[s_start..s_end]).unwrap();
        let harness = tmp.path().join("splash-vm-test.cjs");
        fs::write(
            &harness,
            include_str!("deep_link_harness.cjs"),
        )
        .unwrap();
        let vm_out = std::process::Command::new(&node_bin)
            .arg(&harness)
            .arg(&script_file)
            .output()
            .expect("run node splash vm test");
        assert!(
            vm_out.status.success(),
            "splash VM test failed:\nstdout: {}\nstderr: {}",
            String::from_utf8_lossy(&vm_out.stdout),
            String::from_utf8_lossy(&vm_out.stderr)
        );
    }
}
