use super::*;

#[cfg(unix)]
#[tokio::test]
async fn solo_network_lan_toggle_restarts_im_and_mock_tailscale_serve_enable_conflict_and_switch_cleanup() {
    use tempfile::tempdir;

    struct ScopedEnvReset;
    impl Drop for ScopedEnvReset {
        fn drop(&mut self) {
            std::env::remove_var("CREWDEN_TEST_LAN_IPS");
            std::env::remove_var("CREWDEN_TAILSCALE_BIN");
        }
    }
    let _env_guard = ScopedEnvReset;

    let tmp = tempdir().unwrap();
    let spawns_log = tmp.path().join("im-spawns.jsonl");
    let policies_log = tmp.path().join("im-policies.jsonl");
    let ts_state_path = tmp.path().join("ts-state.json");
    let ts_args_log = tmp.path().join("ts-args.jsonl");

    let (mock_ts_path, fake_repo) = network_fixture::install(
        tmp.path(), &ts_state_path, &ts_args_log, &spawns_log, &policies_log,
    );

    std::env::set_var("CREWDEN_TEST_LAN_IPS", "192.168.50.10");
    std::env::set_var("CREWDEN_TAILSCALE_BIN", &mock_ts_path);

    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    // Concurrent Desktop slots restart their fake IMs on the same host.
    // Give each fixture its own preferred port across the LAN toggle.
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    write_private_json(
        &paths.host_config_path(),
        &PersistedHostConfig {
            im_origin: format!("http://127.0.0.1:{port}"),
            workspace_mode: WorkspaceMode::Solo,
            solo_im_port: port,
            last_remote_im_origin: None,
            ..Default::default()
        },
    )
    .unwrap();
    // Pre-seed `solo-local` node config with `node_id: computer-primary-host` and `user_stopped: true`
    // so `start_and_bootstrap_solo_for_bundle` exercises Solo IM boot + policy sync directly.
    fs::create_dir_all(paths.solo_connection_dir()).unwrap();
    fs::write(
        paths.solo_connection_dir().join("config.yaml"),
        format!("node:\n  node_id: computer-primary-host\n  user_id: u-solo-1\nim_service:\n  url: http://127.0.0.1:{port}\n  token: t1\n"),
    )
    .unwrap();
    fs::write(
        paths.solo_connection_dir().join(".desktop-active.json"),
        r#"{"user_stopped":true}"#,
    )
    .unwrap();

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

    // Wait for Solo workspace startup to reach Ready.
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if host.state.is_solo_ready() {
            break;
        }
        if let Some(err) = host.state.solo_error() {
            panic!("Solo startup failed unexpectedly: {}", err);
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(host.state.is_solo_ready());
    let active_solo_port = host.state.host_config.read().unwrap().solo_im_port;
    let expected_lan_origin = format!("http://192.168.50.10:{}", active_solo_port);

    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let cap_cookie = format!("{}={}", CAP_COOKIE_NAME, host.state.cap_token);
    let client = reqwest::Client::new();

    // 1. Initial GET `/desktop/v1/solo/network`: LAN & Tailscale both off, trailing `.` stripped from DNSName.
    let init_net: Value = super::desktop_http::SOLO_NETWORK
        .request(&client, &host_origin)
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(super::desktop_http::valid_solo_network_reply(&init_net));
    assert_eq!(init_net["lan_enabled"], json!(false));
    assert_eq!(init_net["primary_lan_origin"], json!(expected_lan_origin));
    assert_eq!(init_net["tailscale_installed"], json!(true));
    assert_eq!(init_net["tailscale_running"], json!(true));
    assert_eq!(init_net["tailscale_enabled"], json!(false));
    assert_eq!(init_net["tailscale_dns_name"], json!("macbook.tail99.ts.net"));
    assert_eq!(init_net["tailscale_origin"], json!("https://macbook.tail99.ts.net"));
    assert!(init_net["active_share_origin"].is_null());

    let read_jsonl = |p: &Path| -> Vec<Value> {
        fs::read_to_string(p)
            .unwrap_or_default()
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .collect()
    };
    let spawns_initial = read_jsonl(&spawns_log);
    assert_eq!(spawns_initial.len(), 1);
    assert_eq!(spawns_initial[0]["host"], json!("127.0.0.1"));
    assert!(spawns_initial[0]["allow_lan"].is_null());
    let policies_initial = read_jsonl(&policies_log);
    assert_eq!(
        policies_initial.last().unwrap(),
        &json!({
            "allowed_origins": [],
            "share_origin": null,
            "primary_host_node_id": "computer-primary-host",
        })
    );

    // 2. Enable LAN (`PUT /desktop/v1/solo/network` `{ "lan_enabled": true }`): restarts Solo IM on `0.0.0.0` + `IM_SOLO_ALLOW_LAN=1`.
    let lan_on: Value = super::desktop_http::UPDATE_SOLO_NETWORK
        .request(&client, &host_origin, &json!({ "lan_enabled": true }))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(lan_on["lan_enabled"], json!(true), "LAN response: {lan_on}");
    let active_solo_port = host.state.host_config.read().unwrap().solo_im_port;
    let expected_lan_origin = format!("http://192.168.50.10:{}", active_solo_port);
    assert_eq!(lan_on["active_share_origin"], json!(expected_lan_origin));
    let spawns_after_lan = read_jsonl(&spawns_log);
    assert_eq!(spawns_after_lan.len(), 2);
    assert_eq!(spawns_after_lan[1]["host"], json!("0.0.0.0"));
    assert_eq!(spawns_after_lan[1]["allow_lan"], json!("1"));
    assert_eq!(
        read_jsonl(&policies_log).last().unwrap(),
        &json!({
            "allowed_origins": [expected_lan_origin],
            "share_origin": expected_lan_origin,
            "primary_host_node_id": "computer-primary-host",
        })
    );

    // The stub advertises LAN IPs but listens only on loopback. No test traffic leaves this host.
    let status = || client.get(format!("{host_origin}/desktop/v1/lan/status")).header("Cookie", &cap_cookie);
    let before: Value = status().send().await.unwrap().json().await.unwrap();
    assert_eq!(before["role"],"owner");
    assert_eq!(before["pending"],false);
    std::env::set_var("CREWDEN_TEST_LAN_IPS", "192.168.50.22");
    let changed = tokio::time::timeout(Duration::from_secs(20),async {
        loop {
            let now: Value = status().send().await.unwrap().json().await.unwrap();
            if now["pending"] == true { break now; }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }).await.unwrap();
    assert_eq!(changed["previous_origin"],expected_lan_origin);
    let post_lan = |op: &str, version: &Value| client.post(format!("{host_origin}/desktop/v1/lan/{op}"))
        .header("Cookie", &cap_cookie).json(&json!({"version":version}));
    assert_eq!(post_lan("notice",&before["version"]).send().await.unwrap().status(),StatusCode::CONFLICT);
    let notice:Value=post_lan("notice",&changed["version"]).send().await.unwrap().json().await.unwrap();
    assert!(notice["text"].as_str().unwrap().ends_with(&format!("http://192.168.50.22:{active_solo_port}")));
    assert!(post_lan("acknowledge",&changed["version"]).send().await.unwrap().status().is_success());
    assert_eq!(status().send().await.unwrap().json::<Value>().await.unwrap()["pending"],false);
    std::env::set_var("CREWDEN_TEST_LAN_IPS", "192.168.50.10");

    // 3. Simulate existing foreign `tailscale serve` on port 443 (`http://127.0.0.1:3000`): enabling Tailscale leaves it untouched and reports `tailscale_error`.
    fs::write(
        &ts_state_path,
        serde_json::to_vec(&json!({
            "backend_state": "Running",
            "dns_name": "macbook.tail99.ts.net.",
            "serve": {
                "TCP": { "443": { "HTTPS": true } },
                "Web": {
                    "macbook.tail99.ts.net:443": {
                        "Handlers": { "/": { "Proxy": "http://127.0.0.1:3000" } }
                    }
                }
            }
        }))
        .unwrap(),
    )
    .unwrap();
    let ts_conflict: Value = client
        .put(format!("{}/desktop/v1/solo/network", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .json(&json!({ "tailscale_enabled": true }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ts_conflict["tailscale_enabled"], json!(true));
    assert!(ts_conflict["tailscale_error"]
        .as_str()
        .unwrap_or("")
        .contains("3000"));
    assert_eq!(ts_conflict["active_share_origin"], json!(expected_lan_origin));
    // Turning `tailscale_enabled` off while port 443 belongs to port 3000 MUST NOT run `serve --https=443 off`!
    let _ = client
        .put(format!("{}/desktop/v1/solo/network", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .json(&json!({ "tailscale_enabled": false }))
        .send()
        .await
        .unwrap();
    let ts_calls_so_far = read_jsonl(&ts_args_log);
    assert!(
        !ts_calls_so_far.iter().any(|a| a.as_array().unwrap().iter().any(|x| x == "off" || x == "--bg")),
        "Foreign port 443 mapping must never be overwritten or turned off: {:?}",
        ts_calls_so_far
    );

    // 4. Clear port 443 conflict -> enabling Tailscale configures `serve --bg --https=443` and prefers `https://macbook.tail99.ts.net`!
    fs::write(
        &ts_state_path,
        serde_json::to_vec(&json!({
            "backend_state": "Running",
            "dns_name": "macbook.tail99.ts.net.",
            "serve": {}
        }))
        .unwrap(),
    )
    .unwrap();
    let ts_ok: Value = client
        .put(format!("{}/desktop/v1/solo/network", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .json(&json!({ "tailscale_enabled": true }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(ts_ok["tailscale_error"].is_null());
    assert_eq!(
        ts_ok["active_share_origin"],
        json!("https://macbook.tail99.ts.net")
    );
    assert_eq!(
        read_jsonl(&policies_log).last().unwrap(),
        &json!({
            "allowed_origins": ["https://macbook.tail99.ts.net", expected_lan_origin],
            "share_origin": "https://macbook.tail99.ts.net",
            "primary_host_node_id": "computer-primary-host",
        })
    );

    // 5. Disable LAN while keeping Tailscale on -> Solo IM restarts on `127.0.0.1` without `IM_SOLO_ALLOW_LAN`, Tailscale stays active!
    let lan_off: Value = client
        .put(format!("{}/desktop/v1/solo/network", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .json(&json!({ "lan_enabled": false }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(lan_off["lan_enabled"], json!(false));
    assert_eq!(
        lan_off["active_share_origin"],
        json!("https://macbook.tail99.ts.net")
    );
    let spawns_after_lan_off = read_jsonl(&spawns_log);
    assert_eq!(spawns_after_lan_off.len(), 3);
    assert_eq!(spawns_after_lan_off[2]["host"], json!("127.0.0.1"));
    assert!(spawns_after_lan_off[2]["allow_lan"].is_null());
    assert_eq!(
        read_jsonl(&policies_log).last().unwrap(),
        &json!({
            "allowed_origins": ["https://macbook.tail99.ts.net"],
            "share_origin": "https://macbook.tail99.ts.net",
            "primary_host_node_id": "computer-primary-host",
        })
    );

    // 6. Switch `Solo -> Remote` (`D1.2`): with default `keep_alive_in_background: true`, Solo IM + `tailscale serve` stay running in background!
    let switch_res = client
        .put(format!("{}/desktop/v1/server", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .json(&json!({ "mode": "remote", "im_origin": "https://team.example.com" }))
        .send()
        .await
        .unwrap();
    assert_eq!(switch_res.status(), reqwest::StatusCode::OK);
    assert!(
        host.state.is_solo_process_running(),
        "Background Solo IM must stay alive when keep_alive_in_background is true"
    );
    let bg_ts_state: Value =
        serde_json::from_str(&fs::read_to_string(&ts_state_path).unwrap()).unwrap();
    assert!(
        bg_ts_state["serve"].as_object().is_some_and(|o| !o.is_empty()),
        "Background Solo keep-alive must preserve tailscale serve"
    );

    // 7. Turning `keep_alive_in_background: false` on background `solo://local` stops Solo IM and runs `tailscale serve --https=443 off`!
    let manage_res: Value = super::desktop_http::MANAGE_WORKSPACES
        .request(
            &client,
            &host_origin,
            &json!({
                "action": "update",
                "storage_key": SOLO_STORAGE_KEY,
                "keep_alive_in_background": false,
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
    assert!(super::desktop_http::valid_workspaces_reply(&manage_res));
    assert!(!host.state.is_solo_process_running());
    let final_ts_state: Value =
        serde_json::from_str(&fs::read_to_string(&ts_state_path).unwrap()).unwrap();
    assert_eq!(
        final_ts_state["serve"],
        json!({}),
        "Disabling background keep-alive on Solo must clean up tailscale serve --https=443 off"
    );

    // 8. Verify External 03: lock-time `should_supervise_workspace_now` blocks stale background supervision
    // after `keep_alive_in_background` is disabled or owner changes.
    assert!(
        crate::host_server::should_supervise_workspace_now(
            &host.state,
            SOLO_STORAGE_KEY,
            Some("u-solo-1"),
            true,
        )
        .is_none(),
        "Disabled background Solo workspace must not be eligible for supervision"
    );
    let active_remote_key = host.state.host_config.read().unwrap().storage_key();
    assert!(
        crate::host_server::should_supervise_workspace_now(
            &host.state,
            &active_remote_key,
            Some("wrong-owner"),
            true,
        )
        .is_none(),
        "Mismatched owner must not be eligible for supervision"
    );

    // 9. Verify External 15: failing `tailscale serve --https=443 off` or failing `solo-access-policy`
    // rolls back persisted flags, preserves `tailscale_served_port`, and returns 502 instead of false 200!
    // Switch back to Solo and enable Tailscale.
    let back_to_solo = client
        .put(format!("{}/desktop/v1/server", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .json(&json!({ "mode": "solo" }))
        .send()
        .await
        .unwrap();
    assert_eq!(back_to_solo.status(), reqwest::StatusCode::OK);
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline && !host.state.is_solo_ready() {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(host.state.is_solo_ready());
    let solo_port_now = host.state.host_config.read().unwrap().solo_im_port;

    // Arm mock tailscale to fail `serve --https=443 off` while serving our port.
    let mut ts_fail_off = serde_json::from_str::<Value>(&fs::read_to_string(&ts_state_path).unwrap()).unwrap();
    ts_fail_off["fail_off"] = json!(true);
    fs::write(&ts_state_path, serde_json::to_vec(&ts_fail_off).unwrap()).unwrap();
    let ts_off_fail = client
        .put(format!("{}/desktop/v1/solo/network", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .json(&json!({ "tailscale_enabled": false }))
        .send()
        .await
        .unwrap();
    assert_eq!(ts_off_fail.status(), reqwest::StatusCode::BAD_GATEWAY);
    assert!(
        host.state.host_config.read().unwrap().solo_tailscale_enabled,
        "solo_tailscale_enabled must roll back to true when serve off fails"
    );
    assert_eq!(
        *host.state.tailscale_served_port.lock().unwrap(),
        Some(solo_port_now),
        "tailscale_served_port ownership must be preserved when serve off fails"
    );

    // Clear `fail_off`, then force `solo-access-policy` 500 -> PUT /desktop/v1/solo/network returns 502 and rolls back!
    ts_fail_off["fail_off"] = json!(false);
    fs::write(&ts_state_path, serde_json::to_vec(&ts_fail_off).unwrap()).unwrap();
    let fail_policy_flag = tmp.path().join("fail-policy.flag");
    fs::write(&fail_policy_flag, "1").unwrap();
    let policy_fail = client
        .put(format!("{}/desktop/v1/solo/network", host_origin))
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .json(&json!({ "tailscale_enabled": false }))
        .send()
        .await
        .unwrap();
    assert_eq!(policy_fail.status(), reqwest::StatusCode::BAD_GATEWAY);
    assert!(
        host.state.host_config.read().unwrap().solo_tailscale_enabled,
        "solo_tailscale_enabled must roll back when sync_solo_access_policy fails"
    );
    let ts_after_policy_rollback: Value =
        serde_json::from_str(&fs::read_to_string(&ts_state_path).unwrap()).unwrap();
    assert!(
        ts_after_policy_rollback["serve"]
            .as_object()
            .is_some_and(|o| !o.is_empty()),
        "Tailscale serve must be restored back ON when policy sync rollback reverts tailscale_enabled=false"
    );
    let _ = fs::remove_file(&fail_policy_flag);
}
