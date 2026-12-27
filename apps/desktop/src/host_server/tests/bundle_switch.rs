use super::*;

#[tokio::test]
async fn static_handler_caches_bundle_invalidates_on_pointer_change_and_stops_failed_splash_poll() {
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    let origin = "https://im.crewden.work";
    let sha_v1 = "1".repeat(64);
    let sha_v2 = "2".repeat(64);
    let make_bundle = |sha: &str, body: &str| {
        let root = paths.desktop_home.join("versions").join(sha);
        let node = root.join(crate::local_node::node_rel_path());
        fs::create_dir_all(node.parent().unwrap()).unwrap();
        fs::create_dir_all(root.join("ui/frontend/assets")).unwrap();
        fs::create_dir_all(root.join("ui/trajectory")).unwrap();
        fs::write(&node, b"node").unwrap();
        fs::write(root.join("ui/frontend/index.html"), format!("<html><head></head><body>{body}</body></html>")).unwrap();
        fs::write(root.join("ui/frontend/assets/app.js"), format!("console.log('{body}');")).unwrap();
        fs::write(root.join("ui/trajectory/index.html"), "<html>traj</html>").unwrap();
        fs::write(root.join(".ready"), format!("{sha}\n")).unwrap();
        root
    };
    let root_v1 = make_bundle(&sha_v1, "bundle-v1");
    let root_v2 = make_bundle(&sha_v2, "bundle-v2");
    write_private_json(
        &paths.seed_marker_path(),
        &json!({
            "version": "1.0.0",
            "sha256": sha_v1,
            "runtime_sha256": "3".repeat(64),
            "version_root": root_v1.to_string_lossy()
        }),
    )
    .unwrap();

    let host = start_host_server_full(
        paths.clone(),
        Some(origin),
        None,
        None,
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let boot_res = client.get(&host.bootstrap_url).send().await.unwrap();
    let cap_pair = boot_res.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    // First asset read populates cache and keeps Cache-Control: no-store.
    let r1 = client
        .get(format!("http://127.0.0.1:{}/assets/app.js", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(r1.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some("no-store"));
    assert_eq!(r1.text().await.unwrap(), "console.log('bundle-v1');");
    assert!(host.state.ui_bundle_cache.lock().unwrap().contains_key(origin));

    // Switching desktop-ui-active.json invalidates cached bundle and serves v2 with no-store.
    let mut ui = crate::config::DesktopUiActiveFile::default();
    ui.origins.insert(
        origin.to_string(),
        crate::config::DesktopUiOriginPointer {
            version: "2.0.0".to_string(),
            sha256: sha_v2.clone(),
            version_root: root_v2.to_string_lossy().to_string(),
            updated_at_epoch: 2,
        },
    );
    crate::updater::write_ui_active_file(&paths, &ui).unwrap();

    let r2 = client
        .get(format!("http://127.0.0.1:{}/assets/app.js", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(r2.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some("no-store"));
    assert_eq!(r2.text().await.unwrap(), "console.log('bundle-v2');");

    // Splash/failure HTML stops polling in terminal failure state while keeping focus/retry refresh.
    *host.state.seed_status.write().unwrap() = SeedPreparationState::Failed("boom".to_string());
    let splash = client
        .get(format!("http://127.0.0.1:{}/chat", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(splash.contains("function isTerminalFailureState()"));
    assert!(splash.contains("stopPolling();"));
    assert!(splash.contains("window.addEventListener(\"focus\""));
}
