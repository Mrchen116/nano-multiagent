use super::super::apply::cancel_desktop_update;
use super::operation_reconcile::{make_target, seed_ready_version};
use super::*;
use crate::host_server::start_host_server_full;
use crate::notifications::NoopUiBridge;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use tokio::net::TcpListener;

#[tokio::test]
async fn reload_assets_and_cancel_reconcile_clear_stale_operation_state() {
    let sha_v1 = "1".repeat(64);
    let sha_v2 = "2".repeat(64);
    let cancel_mode = Arc::new(Mutex::new("cancelled_200"));
    let cancel_mode_srv = cancel_mode.clone();
    let nodes_state = Arc::new(Mutex::new(json!({
        "id": "op-1",
        "state": "succeeded",
        "cancel_requested": false
    })));
    let nodes_state_srv = nodes_state.clone();

    let app = Router::new()
        .route(
            "/im/v1/auth/me",
            get(|| async { Json(json!({ "id": "owner-1", "owner_id": "owner-1" })) }),
        )
        .route(
            "/im/v1/nodes/node-1/update/cancel",
            post(move || {
                let mode = *cancel_mode_srv.lock().unwrap();
                async move {
                    match mode {
                        "cancelled_200" => (
                            StatusCode::OK,
                            Json(json!({ "id": "op-1", "state": "cancelled", "cancel_requested": true })),
                        ),
                        "not_found_404" => (
                            StatusCode::NOT_FOUND,
                            Json(json!({ "detail": "Update operation not found" })),
                        ),
                        _ => (
                            StatusCode::CONFLICT,
                            Json(json!({ "detail": "Computer is already switching versions" })),
                        ),
                    }
                }
            }),
        )
        .route(
            "/im/v1/nodes",
            get(move || {
                let op = nodes_state_srv.lock().unwrap().clone();
                async move {
                    Json(json!([{
                        "node_id": "node-1",
                        "update": { "operation": op }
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
    let root_v1 = seed_ready_version(&paths, &sha_v1, "1.0.0");
    let root_v2 = seed_ready_version(&paths, &sha_v2, "2.0.0");
    write_updater_prefs(&paths, &UpdaterPrefsFile { auto_update: false }).unwrap();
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
    let storage_key = host.state.host_config.read().unwrap().storage_key();
    let target_v2 = make_target("2.0.0", &sha_v2);

    let seed_waiting = |op_id: &str| {
        host.state.updater.by_origin.lock().unwrap().insert(
            storage_key.clone(),
            OriginUpdaterRuntime {
                phase: "waiting_for_tasks".into(),
                mode: Some(UpdaterMode::HotBundle),
                target: Some(target_v2.clone()),
                node_id: Some("node-1".into()),
                node_operation_id: Some(op_id.into()),
                ..Default::default()
            },
        );
    };

    // 1. Cancel returns terminal `cancelled` -> immediately clears op_id and moves to ready_to_switch.
    seed_waiting("op-1");
    let snap = cancel_desktop_update(host.state.clone(), Some("tok".into()))
        .await
        .unwrap();
    assert_eq!(snap.phase, "ready_to_switch");
    assert!(host.state.updater.by_origin.lock().unwrap()[&storage_key]
        .node_operation_id
        .is_none());

    // 2. Cancel returns 404 -> clears op_id and unblocks phase.
    *cancel_mode.lock().unwrap() = "not_found_404";
    seed_waiting("op-1");
    let snap = cancel_desktop_update(host.state.clone(), Some("tok".into()))
        .await
        .unwrap();
    assert_eq!(snap.phase, "idle");
    assert!(host.state.updater.by_origin.lock().unwrap()[&storage_key]
        .node_operation_id
        .is_none());

    // 3. Cancel returns 409 while op-1 is already `succeeded` -> converges to `up_to_date`.
    *cancel_mode.lock().unwrap() = "conflict_409";
    seed_waiting("op-1");
    let snap = cancel_desktop_update(host.state.clone(), Some("tok".into()))
        .await
        .unwrap();
    assert_eq!(snap.phase, "up_to_date");
    assert!(host.state.updater.by_origin.lock().unwrap()[&storage_key]
        .node_operation_id
        .is_none());

    // 4. Cancel returns 409 while op-1 is still genuinely `switching` -> preserves op_id and returns Err.
    *nodes_state.lock().unwrap() = json!({
        "id": "op-1",
        "state": "switching",
        "cancel_requested": false
    });
    seed_waiting("op-1");
    assert!(cancel_desktop_update(host.state.clone(), Some("tok".into()))
        .await
        .is_err());
    {
        let map = host.state.updater.by_origin.lock().unwrap();
        assert_eq!(map[&storage_key].node_operation_id.as_deref(), Some("op-1"));
        assert_eq!(map[&storage_key].phase, "switching");
    }

    // 5. `on_internal_reload_assets` reaching `target.sha256` clears `node_operation_id` and converges to `up_to_date`.
    host.state.sessions.write().unwrap().by_origin.insert(
        storage_key.clone(),
        crate::config::StoredSessionEntry {
            refresh_token: "rt".into(),
            user_id: "owner-1".into(),
            owner_id: "owner-1".into(),
            username: "u".into(),
            updated_at: 1,
            cached_user: None,
        },
    );
    let conn_dir = paths.connection_dir(&storage_key).unwrap();
    fs::create_dir_all(&conn_dir).unwrap();
    fs::write(conn_dir.join("config.yaml"), "node:\n  user_id: owner-1\n").unwrap();
    write_private_json(
        &conn_dir.join(".desktop-active.json"),
        &json!({
            "managed_by": "crewden-desktop",
            "version": "2.0.0",
            "sha256": sha_v2,
            "version_root": root_v2.to_string_lossy()
        }),
    )
    .unwrap();
    seed_waiting("op-1");
    on_internal_reload_assets(&host.state, &origin);
    assert!(host.state.updater.by_origin.lock().unwrap()[&storage_key]
        .node_operation_id
        .is_none());
    finish_ui_boot(&host.state, &origin, &sha_v2, true);
    assert_eq!(build_updater_snapshot(&host.state).phase, "up_to_date");

    srv.abort();
}
