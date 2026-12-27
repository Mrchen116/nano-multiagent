use super::*;

#[tokio::test]
async fn enforces_deep_link_confirmation_public_http_rejection_route_preservation_and_seed_preparation_gate() {
    let tmp = tempfile::tempdir().unwrap();
    let fake_repo = tmp.path().join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
    fs::create_dir_all(fake_repo.join("packages/dsh-trajectory-viewer/dist")).unwrap();
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head></head><body>spa-ready</body></html>",
    )
    .unwrap();
    fs::write(
        fake_repo.join("packages/dsh-trajectory-viewer/dist/index.html"),
        "<!doctype html><html><body>traj</body></html>",
    )
    .unwrap();
    fs::write(fake_repo.join("apps/node/lib/cli.js"), "").unwrap();

    let cli = DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        dev_repo_root: Some(fake_repo.clone()),
        ..Default::default()
    };
    let paths = DesktopPaths::resolve(&cli).unwrap();

    // Write preset desktop-defaults.json AND a tampered persisted host-config.json with public cleartext HTTP:
    // Startup must reject `http://im.crewden.work` and fall back to preset `http://10.24.8.15:8011`!
    write_private_json(
        &paths.desktop_defaults_path(),
        &json!({
            "default_im_origin": "http://10.24.8.15:8011",
            "trusted_release_base_url": "http://10.24.8.15:9000/releases",
            "allow_private_http_release_base": true,
        }),
    )
    .unwrap();
    write_private_json(
        &paths.host_config_path(),
        &PersistedHostConfig {
            persisted_port: 0,
            im_origin: "http://im.crewden.work".to_string(),
            context_epoch: 2,
            ..Default::default()
        },
    )
    .unwrap();

    let ui = Arc::new(NoopUiBridge::default());
    ui.update_current_route("/onboarding");

    // Cold-start with cross-origin deep link must stage `pending_server_switch` instead of silently switching!
    let host = start_host_server_full(
        paths.clone(),
        None,
        None,
        Some(fake_repo.clone()),
        Some("crewden-desktop://connect?origin=http%3A%2F%2F192.168.1.50%3A8011"),
        ui.clone(),
    )
    .await
    .unwrap();
    let port = host.port;

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let boot_res = client.get(&host.bootstrap_url).send().await.unwrap();
    let cap_pair = boot_res
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    let ctx1: Value = client
        .get(format!("http://127.0.0.1:{}/desktop/v1/context", port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ctx1["im_origin"], "http://10.24.8.15:8011");
    assert_eq!(
        ctx1["pending_server_switch"],
        json!({
            "target_origin": "http://192.168.1.50:8011",
            "is_cleartext_http": true,
        })
    );

    // Dismiss pending switch -> keeps original server.
    let dismiss_res = client
        .post(format!(
            "http://127.0.0.1:{}/desktop/v1/server/pending/dismiss",
            port
        ))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(dismiss_res.status(), reqwest::StatusCode::OK);

    // Warm deep link with rejected public cleartext HTTP -> sets `deep_link_error` and keeps server unchanged!
    let bad_dl = client
        .post(format!("http://127.0.0.1:{}/desktop/internal/deep-link", port))
        .header("x-crewden-reload-token", &host.state.reload_token)
        .json(&json!({
            "url": "crewden-desktop://connect?origin=http%3A%2F%2Fim.crewden.work",
            "route": null,
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_dl.status(), reqwest::StatusCode::OK);
    let ctx2: Value = client
        .get(format!("http://127.0.0.1:{}/desktop/v1/context", port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ctx2["im_origin"], "http://10.24.8.15:8011");
    assert!(ctx2["pending_server_switch"].is_null());
    assert!(ctx2["deep_link_error"]
        .as_str()
        .unwrap_or("")
        .contains("https://"));

    // Plain shortcut re-launch (`url: null, route: null`) must focus window WITHOUT forcing `/chat`!
    let prev_focus = *ui.focus_count.lock().unwrap();
    let plain_wakeup = client
        .post(format!("http://127.0.0.1:{}/desktop/internal/deep-link", port))
        .header("x-crewden-reload-token", &host.state.reload_token)
        .json(&json!({ "url": null, "route": null }))
        .send()
        .await
        .unwrap();
    assert_eq!(plain_wakeup.status(), reqwest::StatusCode::OK);
    assert_eq!(*ui.focus_count.lock().unwrap(), prev_focus + 1);
    assert_eq!(ui.window_attention().current_route, "/onboarding");
    assert!(ui.activated_routes.lock().unwrap().is_empty());

    // Seed preparation state serves inline splash HTML and gates `/desktop/v1/local-node/*` with 503 `seed_preparing`.
    *host.state.seed_status.write().unwrap() = SeedPreparationState::Preparing;
    let prep_html = client
        .get(format!("http://127.0.0.1:{}/login", port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(prep_html.contains("正在准备运行环境"));
    assert!(!prep_html.contains("spa-ready"));

    let local_gate = client
        .post(format!(
            "http://127.0.0.1:{}/desktop/v1/local-node/connect",
            port
        ))
        .header("Cookie", &cap_pair)
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(local_gate.status(), reqwest::StatusCode::SERVICE_UNAVAILABLE);
    let gate_json: Value = local_gate.json().await.unwrap();
    assert_eq!(gate_json["code"], "seed_preparing");
}
