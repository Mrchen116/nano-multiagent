use super::*;

#[tokio::test]
async fn manual_update_check_supersedes_stuck_checking_attempt() {
    use crate::host_server::start_host_server_full;
    use crate::notifications::NoopUiBridge;
    use axum::{routing::get, Router};
    use tokio::net::TcpListener;

    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();

    let sha_v1 = "a".repeat(64);
    let root_v1 = paths.desktop_home.join("versions").join(&sha_v1);
    let node_path = root_v1.join(crate::local_node::node_rel_path());
    fs::create_dir_all(node_path.parent().unwrap()).unwrap();
    fs::create_dir_all(root_v1.join("ui/frontend")).unwrap();
    fs::create_dir_all(root_v1.join("ui/trajectory")).unwrap();
    fs::write(&node_path, b"#!/bin/sh\necho '{}'\n").unwrap();
    fs::write(root_v1.join("ui/frontend/index.html"), "<html>v1</html>").unwrap();
    fs::write(root_v1.join("ui/trajectory/index.html"), "<html></html>").unwrap();
    fs::write(root_v1.join(".ready"), format!("{sha_v1}\n")).unwrap();
    write_private_json(
        &paths.seed_marker_path(),
        &json!({
            "version": "1.0.0",
            "sha256": sha_v1,
            "runtime_sha256": "b".repeat(64),
            "version_root": root_v1.to_string_lossy()
        }),
    )
    .unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let plat = format!("desktop-{}", current_desktop_platform_id());
    let route = format!("/install/manifest.{plat}.json");
    let calls = Arc::new(AtomicU64::new(0));
    let calls_srv = calls.clone();
    let slow_release = Arc::new(tokio::sync::Notify::new());
    let slow_release_srv = slow_release.clone();
    let app = Router::new().route(
        &route,
        get(move || {
            let n = calls_srv.fetch_add(1, Ordering::SeqCst);
            let notify = slow_release_srv.clone();
            async move {
                if n == 0 {
                    // First check hangs until manual retry completes, then returns 404 (unpublished).
                    notify.notified().await;
                    (axum::http::StatusCode::NOT_FOUND, "not published")
                } else {
                    // Second (manual) check returns 500 -> distinct failure state so we can verify gen-1 cannot clobber it.
                    (axum::http::StatusCode::INTERNAL_SERVER_ERROR, "manual probe failed")
                }
            }
        }),
    );
    let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let host = start_host_server_full(
        paths.clone(),
        Some(&origin),
        None,
        None,
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();

    // Plant a sentinel offer file so we can prove superseded gen-1 (returning 404) does NOT delete it on disk.
    let offer_path = advertised_manifest_path(&paths, &origin);
    fs::create_dir_all(offer_path.parent().unwrap()).unwrap();
    fs::write(&offer_path, br#"{"sentinel":true}"#).unwrap();

    // Start a hung background check, wait briefly until it enters `checking`.
    let bg_state = host.state.clone();
    let bg_task = tokio::spawn(async move { check_for_updates(bg_state, false).await });
    for _ in 0..40 {
        if build_updater_snapshot(&host.state).phase == "checking" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(build_updater_snapshot(&host.state).phase, "checking");

    // Manual retry MUST supersede the hung `checking` attempt and complete with gen-2's result.
    let manual_snap = check_for_updates(host.state.clone(), true).await;
    assert_eq!(manual_snap.phase, "failed");
    assert_eq!(manual_snap.error_code.as_deref(), Some("network_unreachable"));
    assert!(calls.load(Ordering::SeqCst) >= 2);

    // Now let the superseded gen-1 404 response finish: it must neither clobber phase nor delete offer_path!
    slow_release.notify_one();
    let _ = bg_task.await.unwrap();
    let after_snap = build_updater_snapshot(&host.state);
    assert_eq!(after_snap.phase, "failed");
    assert_eq!(after_snap.error_code.as_deref(), Some("network_unreachable"));
    assert!(offer_path.is_file(), "superseded check must not remove advertised_manifest on disk");

    srv.abort();
}

#[test]
fn poller_backoff_scales_when_unchanged_and_resets_on_change() {
    assert_eq!(next_poller_interval(POLLER_INITIAL_INTERVAL, false), Duration::from_secs(5));
    assert_eq!(next_poller_interval(Duration::from_secs(5), false), Duration::from_secs(7));
    assert_eq!(next_poller_interval(Duration::from_secs(9), false), POLLER_MAX_INTERVAL);
    assert_eq!(next_poller_interval(POLLER_MAX_INTERVAL, true), POLLER_INITIAL_INTERVAL);
}

#[tokio::test]
async fn hung_updater_im_calls_time_out_without_waiting_150s() {
    use crate::config::DesktopCliOptions;
    use crate::host_server::start_host_server_full;
    use crate::notifications::NoopUiBridge;
    use axum::response::IntoResponse;
    use axum::routing::{get, post};
    use axum::{Json, Router};
    use tokio::net::TcpListener;

    let me_hits = Arc::new(AtomicU64::new(0));
    let begin_hits = Arc::new(AtomicU64::new(0));
    let cancel_hits = Arc::new(AtomicU64::new(0));
    let nodes_hits = Arc::new(AtomicU64::new(0));

    let hang = |counter: Arc<AtomicU64>| {
        move || {
            let counter = counter.clone();
            async move {
                counter.fetch_add(1, Ordering::SeqCst);
                std::future::pending::<()>().await;
                axum::http::StatusCode::OK
            }
        }
    };

    let nodes_hits_srv = nodes_hits.clone();
    let app = Router::new()
        .route("/im/v1/auth/me", get(hang(me_hits.clone())))
        .route("/im/v1/auth/refresh", post(|| async {
            (axum::http::StatusCode::UNAUTHORIZED, Json(json!({"detail": "expired"})))
        }))
        .route("/im/v1/nodes/:node_id/update", post(hang(begin_hits.clone())))
        .route("/im/v1/nodes/:node_id/update/cancel", post(hang(cancel_hits.clone())))
        .route("/im/v1/nodes", get(move || {
            let counter = nodes_hits_srv.clone();
            async move {
                let n = counter.fetch_add(1, Ordering::SeqCst);
                if n == 0 {
                    std::future::pending::<()>().await;
                }
                (
                    axum::http::StatusCode::OK,
                    Json(json!([{
                        "node_id": "node-1",
                        "update": {
                            "operation": {
                                "id": "op-1",
                                "state": "cancelled",
                                "cancel_requested": false
                            }
                        }
                    }])),
                )
                    .into_response()
            }
        }));

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let tmp = tempfile::tempdir().unwrap();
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
    host.state.updater.by_origin.lock().unwrap().insert(
        storage_key.clone(),
        OriginUpdaterRuntime {
            phase: "waiting_for_tasks".into(),
            node_id: Some("node-1".into()),
            node_operation_id: Some("op-1".into()),
            ..Default::default()
        },
    );
    let client = host.state.im_api_client(&storage_key);
    let begin_req = desktop_http::BeginNodeUpdate {
        request_id: "req-1".into(),
        version: "2.0.0".into(),
        sha256: "a".repeat(64),
    };
    let target = VerifiedDesktopManifest {
        version: "2.0.0".into(),
        source_commit: "b".repeat(40),
        sha256: "a".repeat(64),
        download_url: "https://example.invalid/app.tar.gz".into(),
        release_base_url: None,
        package: "crewden".into(),
        platform: format!("desktop-{}", current_desktop_platform_id()),
        macos_distribution: None,
        updater_protocol: 1,
        data_epoch: 1,
        shell_protocol: CURRENT_DESKTOP_SHELL_PROTOCOL,
        size: 1,
        release_notes: None,
        installer: VerifiedPlatformInstaller {
            download_url: "https://example.invalid/app.dmg".into(),
            sha256: "c".repeat(64),
            size: 1,
            filename: "app.dmg".into(),
        },
    };

    let assert_bounded = |label: &str, elapsed: Duration, expected: Duration| {
        assert!(
            elapsed >= expected.saturating_sub(Duration::from_millis(250)),
            "{label} returned too early: {elapsed:?} < {expected:?}"
        );
        assert!(
            elapsed < expected + Duration::from_secs(4),
            "{label} exceeded short timeout budget: {elapsed:?} vs {expected:?}"
        );
    };

    let poller_start = Instant::now();
    spawn_online_node_update_poller(
        host.state.clone(),
        storage_key.clone(),
        origin.clone(),
        context_epoch,
        "node-1".into(),
        "op-1".into(),
        target,
        "tok-upd".into(),
    );

    let (me, begin, cancel, recovered) = tokio::join!(
        async {
            let start = Instant::now();
            let out = obtain_im_access_token(&host.state, &storage_key, &origin, Some("tok-upd".into())).await;
            (start.elapsed(), out)
        },
        async {
            let start = Instant::now();
            let out = begin_node_update(&client, &origin, "node-1", "tok-upd", &begin_req).await;
            (start.elapsed(), out)
        },
        async {
            let start = Instant::now();
            let out = request_node_cancellation(&client, &origin, "node-1", "tok-upd", "op-1").await;
            (start.elapsed(), out)
        },
        async {
            let deadline = Instant::now() + POLLER_INITIAL_INTERVAL + Duration::from_secs(10) + Duration::from_secs(12);
            while Instant::now() < deadline {
                if build_updater_snapshot(&host.state).phase == "ready_to_switch" {
                    return Some(poller_start.elapsed());
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            None
        },
    );

    assert_eq!(me.1, None);
    assert_bounded("IM_ME", me.0, Duration::from_secs(8));
    assert!(begin.1.is_err());
    assert_bounded("NODE_UPDATE", begin.0, Duration::from_secs(15));
    assert!(cancel.1.is_err());
    assert_bounded("CANCEL_NODE_UPDATE", cancel.0, Duration::from_secs(15));
    let poller_elapsed = recovered.expect("poller must time out on hung NODES and recover on next poll");
    assert!(
        poller_elapsed >= POLLER_INITIAL_INTERVAL + Duration::from_secs(10) - Duration::from_millis(250),
        "poller finished too early: {poller_elapsed:?}"
    );
    assert!(
        poller_elapsed < POLLER_INITIAL_INTERVAL + Duration::from_secs(10) + Duration::from_secs(12),
        "poller took too long: {poller_elapsed:?}"
    );

    assert_eq!(me_hits.load(Ordering::SeqCst), 1);
    assert_eq!(begin_hits.load(Ordering::SeqCst), 1);
    assert_eq!(cancel_hits.load(Ordering::SeqCst), 1);
    assert_eq!(nodes_hits.load(Ordering::SeqCst), 2);

    srv.abort();
}
