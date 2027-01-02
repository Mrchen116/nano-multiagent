use super::*;
use crate::config::{
    write_private_json, DesktopCliOptions, DesktopPaths, PersistedHostConfig, SavedWorkspaceEntry,
    StoredSessionEntry, StoredSessionsFile, WorkspaceMode,
};
use crate::host_server::{start_host_server_full, RunningHostServer};
use crate::notifications::NoopUiBridge;
use serde_json::json;
use std::fs;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

async fn setup_test_host(
    active_origin: &str,
    bg_origins: &[&str],
) -> (tempfile::TempDir, RunningHostServer, Arc<NoopUiBridge>) {
    let tmp = tempfile::tempdir().unwrap();
    let fake_repo = tmp.path().join("repo");
    for rel in ["src/IM/frontend/dist", "packages/dsh-trajectory-viewer/dist", "apps/node/lib"] {
        fs::create_dir_all(fake_repo.join(rel)).unwrap();
    }
    fs::write(fake_repo.join("src/IM/frontend/dist/index.html"), "<!doctype html><html><body>ok</body></html>").unwrap();
    fs::write(fake_repo.join("packages/dsh-trajectory-viewer/dist/index.html"), "<!doctype html><html><body>traj</body></html>").unwrap();
    fs::write(fake_repo.join("apps/node/lib/cli.js"), "").unwrap();

    let cli = DesktopCliOptions { isolated_root: Some(tmp.path().join("iso")), dev_repo_root: Some(fake_repo), ..Default::default() };
    let paths = DesktopPaths::resolve(&cli).unwrap();
    let mk_ws = |origin: &str, label: String, last_used_at: u64| SavedWorkspaceEntry {
        storage_key: origin.to_string(),
        mode: WorkspaceMode::Remote,
        im_origin: origin.to_string(),
        label,
        keep_alive_in_background: true,
        last_used_at,
        lan_im_id: None,
    };
    let mk_session = |owner: &str| StoredSessionEntry {
        user_id: format!("u-{owner}"),
        owner_id: owner.to_string(),
        username: owner.to_string(),
        refresh_token: "tok".to_string(),
        updated_at: 100,
        cached_user: None,
    };
    let mut saved_workspaces = vec![mk_ws(active_origin, "active".to_string(), 100)];
    let mut sessions = StoredSessionsFile::default();
    sessions.by_origin.insert(active_origin.to_string(), mk_session("owner-1"));
    for (idx, origin) in bg_origins.iter().enumerate() {
        saved_workspaces.push(mk_ws(origin, format!("bg-{idx}"), 90 - idx as u64));
        sessions.by_origin.insert((*origin).to_string(), mk_session("owner-1"));
    }
    write_private_json(
        &paths.host_config_path(),
        &PersistedHostConfig {
            persisted_port: 0,
            im_origin: active_origin.to_string(),
            context_epoch: 1,
            workspaces_initialized: true,
            saved_workspaces,
            ..Default::default()
        },
    )
    .unwrap();
    write_private_json(&paths.sessions_path(), &sessions).unwrap();

    let ui = Arc::new(NoopUiBridge::default());
    let host = start_host_server_full(paths, None, None, cli.dev_repo_root.clone(), None, ui.clone())
        .await
        .unwrap();
    (tmp, host, ui)
}

fn fast_test_config(max_concurrent_workers: usize) -> SupervisorConfig {
    SupervisorConfig {
        max_concurrent_workers,
        scheduler_tick: Duration::from_millis(20),
        poll_interval: Duration::from_millis(40),
        lock_busy_retry: Duration::from_millis(30),
        rollback_retry: Duration::from_millis(20),
        panic_retry: Duration::from_millis(40),
    }
}

fn stop_supervisor(state: &HostSharedState, handle: std::thread::JoinHandle<()>) {
    let _ = state.shutdown_tx.lock().unwrap().take();
    handle.join().unwrap();
}

#[test]
fn supervision_error_backoff_deduplicates_and_caps_gateway_config_mismatch() {
    let mut consecutive = 0u32;
    let mut last_error = None;
    let mismatch = "Gateway state belongs to another config: /other/config.yaml";
    for (expected_secs, expected_log) in [
        (30, true),
        (60, false),
        (120, false),
        (240, false),
        (300, false),
        (300, false),
    ] {
        let (delay, should_log) =
            record_supervision_error(&mut consecutive, &mut last_error, mismatch);
        assert_eq!((delay, should_log), (Duration::from_secs(expected_secs), expected_log));
    }

    let (delay, should_log) =
        record_supervision_error(&mut consecutive, &mut last_error, "transient bridge error");
    assert_eq!((delay, should_log, consecutive), (Duration::from_secs(30), true, 1));
    let (delay, should_log) =
        record_supervision_error(&mut consecutive, &mut last_error, "transient bridge error");
    assert_eq!((delay, should_log), (Duration::from_secs(30), true));
}

#[tokio::test]
async fn supervision_config_mismatch_exposes_to_context_dedupes_notify_and_clears_on_recovery() {
    let active_origin = "http://127.0.0.1:8011";
    let (_tmp, host, ui) = setup_test_host(active_origin, &[]).await;

    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
    let boot_res = client.get(&host.bootstrap_url).send().await.unwrap();
    let cap_pair = boot_res.headers().get("set-cookie").unwrap().to_str().unwrap().split(';').next().unwrap().to_string();
    let fetch_ctx = || async {
        client
            .get(format!("http://127.0.0.1:{}/desktop/v1/context", host.port))
            .header("Cookie", &cap_pair)
            .send().await.unwrap().json::<serde_json::Value>().await.unwrap()
    };

    assert!(fetch_ctx().await["local_node_error"].is_null());
    let base_notify = *ui.context_update_count.lock().unwrap();
    let new_slot = || WorkspaceSupervisionSlot {
        owner: "owner-1".to_string(),
        first_check: true,
        expected_running: true,
        login_pending: false,
        next_check_at: Instant::now(),
        consecutive_errors: 0,
        last_error: None,
    };
    let mut slot = new_slot();
    let failure = SupervisionFailure::from_response(
        Some(GATEWAY_CONFIG_MISMATCH_CODE),
        "Gateway state belongs to another config; refusing to signal it",
        Some("/other/config.yaml"),
    );

    assert_eq!(apply_supervision_failure(&host.state, active_origin, &mut slot, &failure), (Duration::from_secs(30), true));
    assert_eq!(*ui.context_update_count.lock().unwrap(), base_notify + 1);
    assert_eq!(
        fetch_ctx().await["local_node_error"],
        json!({
            "code": "gateway_config_mismatch",
            "message": "Gateway state belongs to another config; refusing to signal it",
            "config_path": "/other/config.yaml",
        })
    );
    assert_eq!(apply_supervision_failure(&host.state, active_origin, &mut slot, &failure), (Duration::from_secs(60), false));
    assert_eq!(*ui.context_update_count.lock().unwrap(), base_notify + 1);

    let mut other_slot = new_slot();
    let other_failure = SupervisionFailure::from_response(
        Some(GATEWAY_CONFIG_MISMATCH_CODE),
        "Gateway state belongs to another config; refusing to signal it",
        Some("/unrelated/config.yaml"),
    );
    apply_supervision_failure(&host.state, "https://other.example.com", &mut other_slot, &other_failure);
    assert_eq!(*ui.context_update_count.lock().unwrap(), base_notify + 1);
    assert_eq!(fetch_ctx().await["local_node_error"]["config_path"], "/other/config.yaml");

    apply_supervision_success(&host.state, active_origin, &mut slot);
    assert_eq!(*ui.context_update_count.lock().unwrap(), base_notify + 2);
    assert!(fetch_ctx().await["local_node_error"].is_null());
    assert!(host.state.node_supervision_error("https://other.example.com").is_some());
}

#[tokio::test]
async fn stuck_workspace_does_not_block_other_workspace_recovery() {
    let (ws_a, ws_b) = ("http://127.0.0.1:18101", "http://127.0.0.1:18102");
    let (_tmp, host, _ui) = setup_test_host(ws_a, &[ws_b]).await;

    let (a_started_tx, a_started_rx) = mpsc::channel();
    let (a_release_tx, a_release_rx) = mpsc::channel();
    let a_release_rx = Arc::new(Mutex::new(a_release_rx));
    let (b_done_tx, b_done_rx) = mpsc::channel();
    let a_blocked_once = Arc::new(AtomicBool::new(false));

    let runner: Arc<SuperviseRunner> = Arc::new(move |req| {
        if req.storage_key == ws_a && !a_blocked_once.swap(true, Ordering::SeqCst) {
            let _ = a_started_tx.send(());
            let _ = a_release_rx.lock().unwrap().recv_timeout(Duration::from_secs(5));
        } else if req.storage_key == ws_b {
            *req.expected_running = true;
            let _ = b_done_tx.send(Instant::now());
        }
        Ok(true)
    });

    let started = Instant::now();
    let handle = spawn_managed_node_supervisor_with(
        host.state.clone(),
        tokio::runtime::Handle::current(),
        false,
        fast_test_config(4),
        runner,
    );
    a_started_rx.recv_timeout(Duration::from_secs(2)).expect("A should start");
    let b_finished_at = b_done_rx
        .recv_timeout(Duration::from_secs(1))
        .expect("workspace B must recover promptly while A is stuck");
    assert!(b_finished_at.duration_since(started) < Duration::from_secs(1));

    let _ = a_release_tx.send(());
    stop_supervisor(&host.state, handle);
}

#[tokio::test]
async fn stuck_background_workspace_does_not_block_foreground_switch_or_priority() {
    let ws_fg = "http://127.0.0.1:18201";
    let ws_bg_stuck = "http://127.0.0.1:18202";
    let ws_bg_queued = "http://127.0.0.1:18203";
    let (_tmp, host, _ui) = setup_test_host(ws_fg, &[ws_bg_stuck, ws_bg_queued]).await;

    let (bg_started_tx, bg_started_rx) = mpsc::channel();
    let (bg_release_tx, bg_release_rx) = mpsc::channel();
    let bg_release_rx = Arc::new(Mutex::new(bg_release_rx));
    let (fg_switched_tx, fg_switched_rx) = mpsc::channel();
    let bg_stuck_once = Arc::new(AtomicBool::new(false));
    let bg_still_blocked = Arc::new(AtomicBool::new(false));
    let bg_queued_ran_while_stuck = Arc::new(AtomicBool::new(false));

    let bg_still_blocked_r = bg_still_blocked.clone();
    let bg_queued_ran_r = bg_queued_ran_while_stuck.clone();
    let runner: Arc<SuperviseRunner> = Arc::new(move |req| {
        if req.storage_key == ws_bg_stuck && !bg_stuck_once.swap(true, Ordering::SeqCst) {
            bg_still_blocked_r.store(true, Ordering::SeqCst);
            let _ = bg_started_tx.send(());
            let _ = bg_release_rx.lock().unwrap().recv_timeout(Duration::from_secs(5));
            bg_still_blocked_r.store(false, Ordering::SeqCst);
        } else if req.storage_key == ws_bg_queued {
            if !req.is_foreground && bg_still_blocked_r.load(Ordering::SeqCst) {
                bg_queued_ran_r.store(true, Ordering::SeqCst);
            }
            if req.is_foreground {
                let _ = fg_switched_tx.send(Instant::now());
            }
        }
        Ok(true)
    });

    // max_concurrent_workers = 2 -> bg_limit = 1, leaving 1 reserved foreground slot.
    let handle = spawn_managed_node_supervisor_with(
        host.state.clone(),
        tokio::runtime::Handle::current(),
        false,
        fast_test_config(2),
        runner,
    );
    bg_started_rx.recv_timeout(Duration::from_secs(2)).expect("stuck bg should start");
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert!(!bg_queued_ran_while_stuck.load(Ordering::SeqCst));

    let switch_at = Instant::now();
    host.state.host_config.write().unwrap().im_origin = ws_bg_queued.to_string();
    let fg_ran_at = fg_switched_rx
        .recv_timeout(Duration::from_secs(1))
        .expect("promoted foreground workspace must run immediately despite stuck background");
    assert!(fg_ran_at.duration_since(switch_at) < Duration::from_secs(1));

    let _ = bg_release_tx.send(());
    stop_supervisor(&host.state, handle);
}

#[tokio::test]
async fn single_flight_and_manual_lock_contention_do_not_stall_other_workspaces() {
    let (ws_a, ws_b) = ("http://127.0.0.1:18301", "http://127.0.0.1:18302");
    let (_tmp, host, _ui) = setup_test_host(ws_a, &[ws_b]).await;

    let lock_a = host.state.node_lifecycle_lock(ws_a);
    let held_guard = lock_a.lock().unwrap();

    let active_per_key: Arc<Mutex<HashMap<String, usize>>> = Arc::new(Mutex::new(HashMap::new()));
    let max_per_key: Arc<Mutex<HashMap<String, usize>>> = Arc::new(Mutex::new(HashMap::new()));
    let a_runs = Arc::new(AtomicUsize::new(0));
    let b_runs = Arc::new(AtomicUsize::new(0));
    let (a_done_tx, a_done_rx) = mpsc::channel();
    let (b_done_tx, b_done_rx) = mpsc::channel();

    let (active_c, max_c, a_c, b_c) =
        (active_per_key.clone(), max_per_key.clone(), a_runs.clone(), b_runs.clone());
    let runner: Arc<SuperviseRunner> = Arc::new(move |req| {
        {
            let mut active = active_c.lock().unwrap();
            let count = active.entry(req.storage_key.to_string()).or_insert(0);
            *count += 1;
            let mut max_map = max_c.lock().unwrap();
            let max_entry = max_map.entry(req.storage_key.to_string()).or_insert(0);
            *max_entry = (*max_entry).max(*count);
        }
        std::thread::sleep(Duration::from_millis(30));
        if req.storage_key == ws_a {
            a_c.fetch_add(1, Ordering::SeqCst);
            let _ = a_done_tx.send(());
        } else if req.storage_key == ws_b {
            b_c.fetch_add(1, Ordering::SeqCst);
            let _ = b_done_tx.send(());
        }
        *active_c.lock().unwrap().get_mut(req.storage_key).unwrap() -= 1;
        Ok(true)
    });

    let handle = spawn_managed_node_supervisor_with(
        host.state.clone(),
        tokio::runtime::Handle::current(),
        false,
        fast_test_config(4),
        runner,
    );
    b_done_rx.recv_timeout(Duration::from_secs(1)).expect("B runs while A lock is held");
    b_done_rx.recv_timeout(Duration::from_secs(1)).expect("B keeps running");
    assert_eq!(a_runs.load(Ordering::SeqCst), 0);

    drop(held_guard);
    a_done_rx.recv_timeout(Duration::from_secs(1)).expect("A resumes after lock release");
    stop_supervisor(&host.state, handle);

    assert!(b_runs.load(Ordering::SeqCst) >= 2);
    for (key, max_seen) in max_per_key.lock().unwrap().iter() {
        assert_eq!(*max_seen, 1, "workspace {key} violated single-flight invariant");
    }
}

#[tokio::test]
async fn intentional_stop_suppresses_supervision_and_worker_panic_recovers_slot() {
    let (ws_stopped, ws_panic) = ("http://127.0.0.1:18401", "http://127.0.0.1:18402");
    let (_tmp, host, _ui) = setup_test_host(ws_stopped, &[ws_panic]).await;

    let conn_dir = host.state.paths.connection_dir(ws_stopped).unwrap();
    fs::create_dir_all(&conn_dir).unwrap();
    write_private_json(&conn_dir.join(".desktop-active.json"), &json!({ "user_stopped": true }))
        .unwrap();

    let mut expected_running = true;
    let res = supervise_node(
        &host.state,
        &tokio::runtime::Handle::current(),
        ws_stopped,
        ws_stopped,
        "owner-1",
        false,
        true,
        false,
        &mut expected_running,
    );
    assert_eq!(res, Ok(true));
    assert!(!expected_running);

    let panic_attempts = Arc::new(AtomicUsize::new(0));
    let panic_attempts_r = panic_attempts.clone();
    let (recovered_tx, recovered_rx) = mpsc::channel();
    let runner: Arc<SuperviseRunner> = Arc::new(move |req| {
        if req.storage_key == ws_panic {
            if panic_attempts_r.fetch_add(1, Ordering::SeqCst) == 0 {
                panic!("simulated worker panic");
            }
            let _ = recovered_tx.send(());
        }
        Ok(true)
    });

    let handle = spawn_managed_node_supervisor_with(
        host.state.clone(),
        tokio::runtime::Handle::current(),
        false,
        fast_test_config(4),
        runner,
    );
    recovered_rx
        .recv_timeout(Duration::from_secs(2))
        .expect("panicked worker must release in_flight slot and retry cleanly");
    stop_supervisor(&host.state, handle);
}
