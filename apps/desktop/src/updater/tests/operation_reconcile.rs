use super::super::online::spawn_online_node_update_poller_with_interval;
use super::*;
use crate::host_server::start_host_server_full;
use crate::notifications::NoopUiBridge;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use tokio::net::TcpListener;

pub(super) fn make_target(version: &str, sha256: &str) -> VerifiedDesktopManifest {
    VerifiedDesktopManifest {
        version: version.to_string(),
        source_commit: "b".repeat(40),
        sha256: sha256.to_string(),
        download_url: "https://example.invalid/app.tar.gz".into(),
        release_base_url: None,
        package: "crewden".into(),
        platform: format!("desktop-{}", current_desktop_platform_id()),
        macos_distribution: None,
        updater_protocol: CURRENT_UPDATER_PROTOCOL,
        data_epoch: CURRENT_DATA_EPOCH,
        shell_protocol: CURRENT_DESKTOP_SHELL_PROTOCOL,
        size: 1,
        release_notes: None,
        installer: VerifiedPlatformInstaller {
            download_url: "https://example.invalid/app.dmg".into(),
            sha256: "c".repeat(64),
            size: 1,
            filename: "app.dmg".into(),
        },
    }
}

pub(super) fn seed_ready_version(paths: &DesktopPaths, sha: &str, version: &str) -> PathBuf {
    let root = paths.desktop_home.join("versions").join(sha);
    let node_path = root.join(crate::local_node::node_rel_path());
    fs::create_dir_all(node_path.parent().unwrap()).unwrap();
    fs::create_dir_all(root.join("ui/frontend")).unwrap();
    fs::create_dir_all(root.join("ui/trajectory")).unwrap();
    fs::write(&node_path, b"stub-node").unwrap();
    fs::write(root.join("ui/frontend/index.html"), format!("<html>{version}</html>")).unwrap();
    fs::write(root.join("ui/trajectory/index.html"), "<html></html>").unwrap();
    fs::write(root.join(".ready"), format!("{sha}\n")).unwrap();
    root
}

#[tokio::test]
async fn poller_exits_and_unblocks_check_when_superseded_by_different_target_operation() {
    let sha_v1 = "1".repeat(64);
    let sha_v2 = "2".repeat(64);
    let sha_v3 = "3".repeat(64);

    let plat = format!("desktop-{}", current_desktop_platform_id());
    let manifest_route = format!("/install/manifest.{plat}.json");
    let manifest_hits = Arc::new(AtomicU64::new(0));
    let manifest_hits_srv = manifest_hits.clone();
    let sha_v1_srv = sha_v1.clone();
    let sha_v3_srv = sha_v3.clone();

    let app = Router::new()
        .route(
            "/im/v1/nodes",
            get(move || {
                let current_sha = sha_v1_srv.clone();
                let other_sha = sha_v3_srv.clone();
                async move {
                    Json(json!([{
                        "node_id": "node-1",
                        "update": {
                            "current": { "version": "1.0.0", "sha256": current_sha },
                            "operation": {
                                "id": "op-2",
                                "state": "downloading",
                                "cancel_requested": false,
                                "target": { "version": "3.0.0", "sha256": other_sha }
                            }
                        }
                    }]))
                }
            }),
        )
        .route(
            &manifest_route,
            get(move || {
                let hits = manifest_hits_srv.clone();
                async move {
                    hits.fetch_add(1, Ordering::SeqCst);
                    (StatusCode::NOT_FOUND, "not published")
                }
            }),
        );

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()),
        ..Default::default()
    })
    .unwrap();
    let root_v1 = seed_ready_version(&paths, &sha_v1, "1.0.0");
    write_private_json(
        &paths.seed_marker_path(),
        &json!({
            "version": "1.0.0",
            "sha256": sha_v1,
            "runtime_sha256": "r".repeat(64),
            "version_root": root_v1.to_string_lossy()
        }),
    )
    .unwrap();
    write_updater_prefs(&paths, &UpdaterPrefsFile { auto_update: false }).unwrap();

    let host = start_host_server_full(
        paths,
        Some(&origin),
        None,
        None,
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let (storage_key, context_epoch) = {
        let cfg = host.state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.context_epoch)
    };
    let target_v2 = make_target("2.0.0", &sha_v2);
    host.state.updater.by_origin.lock().unwrap().insert(
        storage_key.clone(),
        OriginUpdaterRuntime {
            phase: "waiting_for_tasks".into(),
            mode: Some(UpdaterMode::HotBundle),
            target: Some(target_v2.clone()),
            node_id: Some("node-1".into()),
            node_operation_id: Some("op-1".into()),
            ..Default::default()
        },
    );

    spawn_online_node_update_poller_with_interval(
        host.state.clone(),
        storage_key.clone(),
        origin.clone(),
        context_epoch,
        "node-1".into(),
        "op-1".into(),
        target_v2,
        "tok".into(),
        Duration::from_millis(20),
    );

    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let cleared = host
                .state
                .updater
                .by_origin
                .lock()
                .unwrap()
                .get(&storage_key)
                .is_some_and(|rt| rt.node_operation_id.is_none() && rt.phase == "idle");
            if cleared {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .expect("poller must exit and clear waiting_for_tasks on different-target op-2");

    // Manual update check gate must now be unlocked and actually probe the manifest endpoint.
    let snap = check_for_updates(host.state.clone(), true).await;
    assert_eq!(snap.phase, "unpublished");
    assert!(manifest_hits.load(Ordering::SeqCst) >= 1);

    srv.abort();
}

#[tokio::test]
async fn poller_adopts_same_target_replacement_and_converges_when_completed() {
    let sha_v2 = "2".repeat(64);
    let poll_count = Arc::new(AtomicU64::new(0));
    let poll_count_srv = poll_count.clone();
    let sha_v2_srv = sha_v2.clone();

    let app = Router::new().route(
        "/im/v1/nodes",
        get(move || {
            let n = poll_count_srv.fetch_add(1, Ordering::SeqCst);
            let target_sha = sha_v2_srv.clone();
            async move {
                let state = if n == 0 { "switching" } else { "cancelled" };
                Json(json!([{
                    "node_id": "node-1",
                    "update": {
                        "operation": {
                            "id": "op-2",
                            "state": state,
                            "cancel_requested": false,
                            "target": { "version": "2.0.0", "sha256": target_sha }
                        }
                    }
                }]))
            }
        }),
    );

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server_full(
        paths,
        Some(&origin),
        None,
        None,
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let (storage_key, context_epoch) = {
        let cfg = host.state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.context_epoch)
    };
    let target_v2 = make_target("2.0.0", &sha_v2);
    host.state.updater.by_origin.lock().unwrap().insert(
        storage_key.clone(),
        OriginUpdaterRuntime {
            phase: "waiting_for_tasks".into(),
            mode: Some(UpdaterMode::HotBundle),
            target: Some(target_v2.clone()),
            node_id: Some("node-1".into()),
            node_operation_id: Some("op-1".into()),
            ..Default::default()
        },
    );

    spawn_online_node_update_poller_with_interval(
        host.state.clone(),
        storage_key.clone(),
        origin.clone(),
        context_epoch,
        "node-1".into(),
        "op-1".into(),
        target_v2,
        "tok".into(),
        Duration::from_millis(25),
    );

    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let done = {
                let map = host.state.updater.by_origin.lock().unwrap();
                map.get(&storage_key).is_some_and(|rt| {
                    rt.node_operation_id.is_none() && rt.phase == "ready_to_switch"
                })
            };
            if done {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .expect("poller must adopt same-target op-2 and converge on op-2 cancellation");
    assert_eq!(poll_count.load(Ordering::SeqCst), 2);

    srv.abort();
}

#[tokio::test]
async fn poller_confirms_missing_operation_across_two_polls_and_reconciles() {
    let sha_v2 = "2".repeat(64);
    let poll_count = Arc::new(AtomicU64::new(0));
    let poll_count_srv = poll_count.clone();
    let sha_v2_srv = sha_v2.clone();

    let app = Router::new().route(
        "/im/v1/nodes",
        get(move || {
            poll_count_srv.fetch_add(1, Ordering::SeqCst);
            let cur = sha_v2_srv.clone();
            async move {
                Json(json!([{
                    "node_id": "node-1",
                    "update": {
                        "current": { "version": "2.0.0", "sha256": cur },
                        "operation": null
                    }
                }]))
            }
        }),
    );

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server_full(
        paths,
        Some(&origin),
        None,
        None,
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let (storage_key, context_epoch) = {
        let cfg = host.state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.context_epoch)
    };
    let target_v2 = make_target("2.0.0", &sha_v2);
    host.state.updater.by_origin.lock().unwrap().insert(
        storage_key.clone(),
        OriginUpdaterRuntime {
            phase: "waiting_for_tasks".into(),
            mode: Some(UpdaterMode::HotBundle),
            target: Some(target_v2.clone()),
            node_id: Some("node-1".into()),
            node_operation_id: Some("op-1".into()),
            ..Default::default()
        },
    );

    spawn_online_node_update_poller_with_interval(
        host.state.clone(),
        storage_key.clone(),
        origin.clone(),
        context_epoch,
        "node-1".into(),
        "op-1".into(),
        target_v2,
        "tok".into(),
        Duration::from_millis(25),
    );

    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let done = {
                let map = host.state.updater.by_origin.lock().unwrap();
                map.get(&storage_key)
                    .is_some_and(|rt| rt.node_operation_id.is_none() && rt.phase == "up_to_date")
            };
            if done {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .expect("poller must confirm missing operation on 2nd poll and converge to up_to_date");
    assert_eq!(poll_count.load(Ordering::SeqCst), 2);

    srv.abort();
}
