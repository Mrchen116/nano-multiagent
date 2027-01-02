use super::*;

#[tokio::test]
async fn static_handler_serves_from_byte_cache_sets_immutable_for_hashed_assets_and_invalidates_cleanly() {
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    let origin = "https://im.crewden.work";
    let sha_v1 = "a".repeat(64);
    let sha_v2 = "b".repeat(64);
    let make_bundle = |sha: &str, tag: &str| {
        let root = paths.desktop_home.join("versions").join(sha);
        let node = root.join(crate::local_node::node_rel_path());
        fs::create_dir_all(node.parent().unwrap()).unwrap();
        fs::create_dir_all(root.join("ui/frontend/assets")).unwrap();
        fs::create_dir_all(root.join("ui/trajectory")).unwrap();
        fs::write(&node, b"node").unwrap();
        fs::write(
            root.join("ui/frontend/index.html"),
            format!("<html><head></head><body>{tag}</body></html>"),
        )
        .unwrap();
        fs::write(
            root.join("ui/frontend/artifact-sandbox.html"),
            format!("<html><body>sandbox-{tag}</body></html>"),
        )
        .unwrap();
        fs::write(
            root.join("ui/frontend/assets/app.js"),
            format!("console.log('unhashed-{tag}');"),
        )
        .unwrap();
        fs::write(
            root.join("ui/frontend/assets/chunk-AbCd1234.js"),
            format!("console.log('hashed-{tag}');"),
        )
        .unwrap();
        fs::write(
            root.join("ui/trajectory/index.html"),
            format!("<html>traj-{tag}</html>"),
        )
        .unwrap();
        fs::write(
            root.join("ui/trajectory/KaTeX_AMS-Regular-CYEKBG2K.woff"),
            format!("font-{tag}"),
        )
        .unwrap();
        fs::write(root.join(".ready"), format!("{sha}\n")).unwrap();
        root
    };
    let root_v1 = make_bundle(&sha_v1, "v1");
    let root_v2 = make_bundle(&sha_v2, "v2");
    write_private_json(
        &paths.seed_marker_path(),
        &json!({
            "version": "1.0.0",
            "sha256": sha_v1,
            "runtime_sha256": "c".repeat(64),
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

    // 1. Packaged hashed asset returns immutable long cache and hits byte cache without re-reading disk.
    let h1 = client
        .get(format!("http://127.0.0.1:{}/assets/chunk-AbCd1234.js", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(h1.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some(CACHE_CONTROL_IMMUTABLE_ASSET));
    assert_eq!(h1.text().await.unwrap(), "console.log('hashed-v1');");

    let misses_after_h1 = host.state.static_asset_cache.lock().unwrap().misses;
    let hits_after_h1 = host.state.static_asset_cache.lock().unwrap().hits;
    assert_eq!(misses_after_h1, 1);
    assert_eq!(hits_after_h1, 0);
    // Remove the file on disk to prove the second request serves purely from memory bytes.
    fs::remove_file(root_v1.join("ui/frontend/assets/chunk-AbCd1234.js")).unwrap();
    let h2 = client
        .get(format!("http://127.0.0.1:{}/assets/chunk-AbCd1234.js", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(h2.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some(CACHE_CONTROL_IMMUTABLE_ASSET));
    assert_eq!(h2.text().await.unwrap(), "console.log('hashed-v1');");
    assert_eq!(host.state.static_asset_cache.lock().unwrap().misses, misses_after_h1);
    assert_eq!(host.state.static_asset_cache.lock().unwrap().hits, hits_after_h1 + 1);

    // 2. Unhashed asset, artifact-sandbox.html, trajectory index, and SPA index stay strictly no-store
    //    while hashed trajectory font gets immutable; all reuse cached raw bytes.
    let u1 = client
        .get(format!("http://127.0.0.1:{}/assets/app.js", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(u1.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some(CACHE_CONTROL_NO_STORE));
    assert_eq!(u1.text().await.unwrap(), "console.log('unhashed-v1');");

    let sb = client
        .get(format!("http://127.0.0.1:{}/artifact-sandbox.html", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(sb.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some(CACHE_CONTROL_NO_STORE));
    assert_eq!(sb.headers().get("referrer-policy").and_then(|v| v.to_str().ok()), Some("no-referrer"));
    assert_eq!(sb.text().await.unwrap(), "<html><body>sandbox-v1</body></html>");

    let traj_idx = client
        .get(format!("http://127.0.0.1:{}/trajectory/index.html", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(traj_idx.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some(CACHE_CONTROL_NO_STORE));
    assert_eq!(traj_idx.text().await.unwrap(), "<html>traj-v1</html>");

    let traj_font = client
        .get(format!("http://127.0.0.1:{}/trajectory/KaTeX_AMS-Regular-CYEKBG2K.woff", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(traj_font.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some(CACHE_CONTROL_IMMUTABLE_ASSET));
    assert_eq!(traj_font.text().await.unwrap(), "font-v1");

    // Missing trajectory route falls back to trajectory index.html with no-store without caching the missing key.
    let traj_missing = client
        .get(format!("http://127.0.0.1:{}/trajectory/session-missing-route", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(traj_missing.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some(CACHE_CONTROL_NO_STORE));
    assert_eq!(traj_missing.text().await.unwrap(), "<html>traj-v1</html>");
    assert!(host
        .state
        .static_asset_cache
        .lock()
        .unwrap()
        .entries
        .keys()
        .all(|k| k.rel_key != "session-missing-route"));

    // Trailing slash on a cached asset path must NOT bypass `is_file()` via the byte-cache fast path.
    let trailing_slash = client
        .get(format!("http://127.0.0.1:{}/assets/chunk-AbCd1234.js/", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(trailing_slash.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some(CACHE_CONTROL_NO_STORE));
    assert!(trailing_slash.text().await.unwrap().contains("<body>v1</body>"));

    let spa1 = client
        .get(format!("http://127.0.0.1:{}/chat", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(spa1.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some(CACHE_CONTROL_NO_STORE));
    let spa1_html = spa1.text().await.unwrap();
    assert!(spa1_html.contains("<body>v1</body>"));
    assert!(spa1_html.contains(&sha_v1));

    // Raw index.html template is cached; dynamic boot script still reflects updated context_epoch.
    {
        let mut cfg = host.state.host_config.write().unwrap();
        cfg.context_epoch += 7;
    }
    let expected_epoch = host.state.host_config.read().unwrap().context_epoch;
    let spa2_html = client
        .get(format!("http://127.0.0.1:{}/chat", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(spa2_html.contains("<body>v1</body>"));
    assert!(spa2_html.contains(&format!("\"contextEpoch\":{expected_epoch}")));

    // 3. Switching active bundle pointer purges v1 cached bytes and serves v2 immediately.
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
    fs::write(root_v1.join("ui/frontend/assets/models-AbCd1234.js"), "old-models").unwrap();
    fs::write(root_v1.join("ui/frontend/assets/only-old.js"), "unversioned").unwrap();
    ui.previous_ui.insert(origin.to_string(), crate::config::DesktopUiOriginPointer {
        version: "1.0.0".to_string(),
        sha256: sha_v1.clone(),
        version_root: root_v1.to_string_lossy().to_string(),
        updated_at_epoch: 1,
    });
    crate::updater::write_ui_active_file(&paths, &ui).unwrap();

    let v2_hashed = client
        .get(format!("http://127.0.0.1:{}/assets/chunk-AbCd1234.js", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(v2_hashed.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some(CACHE_CONTROL_IMMUTABLE_ASSET));
    assert_eq!(v2_hashed.text().await.unwrap(), "console.log('hashed-v2');");
    assert!(host
        .state
        .static_asset_cache
        .lock()
        .unwrap()
        .entries
        .keys()
        .all(|k| k.bundle.sha256.as_deref() == Some(sha_v2.as_str())));

    // A document opened before activation may still import its first lazy chunk.
    for (name, expected) in [("models-AbCd1234.js", true), ("only-old.js", false)] {
        let body = client.get(format!("http://127.0.0.1:{}/assets/{name}", host.port))
            .header("Cookie", &cap_pair).send().await.unwrap().text().await.unwrap();
        assert_eq!(body == "old-models", expected);
        assert_ne!(body, "unversioned");
    }

    let v2_spa = client
        .get(format!("http://127.0.0.1:{}/chat", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(v2_spa.contains("<body>v2</body>"));
    assert!(v2_spa.contains(&sha_v2));

    // Multi-origin shared bundle_key: invalidating one origin retains bytes while another origin still references the bundle.
    {
        let mut ui_cache = host.state.ui_bundle_cache.lock().unwrap();
        let existing = ui_cache.get(origin).unwrap();
        let shared_entry = CachedUiBundleEntry {
            key: existing.key.clone(),
            bundle: existing.bundle.clone(),
            bundle_key: existing.bundle_key.clone(),
        };
        ui_cache.insert("https://other.crewden.work".to_string(), shared_entry);
    }
    host.state.invalidate_cached_ui_bundle(origin);
    assert!(host.state.static_asset_cache.lock().unwrap().total_bytes > 0);
    // Invalidating the last referencing origin clears the bundle's cached bytes.
    host.state.invalidate_cached_ui_bundle("https://other.crewden.work");
    assert_eq!(host.state.static_asset_cache.lock().unwrap().total_bytes, 0);
    assert!(host.state.static_asset_cache.lock().unwrap().entries.is_empty());
}

#[tokio::test]
async fn static_handler_dev_source_bundle_stays_no_store_and_refreshes_on_file_change() {
    let tmp = tempfile::tempdir().unwrap();
    let fake_repo = tmp.path().join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist/assets")).unwrap();
    fs::create_dir_all(fake_repo.join("packages/dsh-trajectory-viewer/dist")).unwrap();
    let hashed_path = fake_repo.join("src/IM/frontend/dist/assets/index-AnViYfjU.js");
    fs::write(fake_repo.join("src/IM/frontend/dist/index.html"), "<html><body>dev-v1</body></html>").unwrap();
    fs::write(&hashed_path, "console.log('dev-v1');").unwrap();
    fs::write(fake_repo.join("packages/dsh-trajectory-viewer/dist/index.html"), "<html>traj-dev</html>").unwrap();

    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server(
        paths,
        Some("https://im.crewden.work"),
        Some(fake_repo.clone()),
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

    let r1 = client
        .get(format!("http://127.0.0.1:{}/assets/index-AnViYfjU.js", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(r1.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some(CACHE_CONTROL_NO_STORE));
    assert_eq!(r1.text().await.unwrap(), "console.log('dev-v1');");

    // Second identical read hits cache via file metadata signature.
    let hits_before = host.state.static_asset_cache.lock().unwrap().hits;
    let r2 = client
        .get(format!("http://127.0.0.1:{}/assets/index-AnViYfjU.js", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(r2.text().await.unwrap(), "console.log('dev-v1');");
    assert_eq!(host.state.static_asset_cache.lock().unwrap().hits, hits_before + 1);

    // In-place rebuild (different length/mtime) immediately serves new bytes with no-store.
    fs::write(&hashed_path, "console.log('dev-v2-updated');").unwrap();
    let r3 = client
        .get(format!("http://127.0.0.1:{}/assets/index-AnViYfjU.js", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(r3.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some(CACHE_CONTROL_NO_STORE));
    assert_eq!(r3.text().await.unwrap(), "console.log('dev-v2-updated');");
}
