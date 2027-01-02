use super::activation::previous_ui_pointer;
use super::gc::prune_stale_update_cache;
use super::{
    build_updater_snapshot, next_poller_interval, notify_ui_updater_changed, now_secs,
    read_ui_active_file, write_ui_active_file, DesktopUpdaterSnapshot, VerifiedDesktopManifest,
    POLLER_INITIAL_INTERVAL,
};
use crate::config::{append_host_log, write_private_json, DesktopUiOriginPointer};
use crate::generated_desktop_local::LocalAdminCommand;
use crate::host_server::HostSharedState;
use crate::local_node::{
    resolve_active_bundle, resolve_active_ui_bundle, verify_ready_ui_version_root,
};
use serde_json::{json, Value};
use std::fs;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tokio::sync::watch;

pub(super) struct SoloUpdatePauseGuard<'a>(&'a HostSharedState);

impl<'a> SoloUpdatePauseGuard<'a> {
    pub(super) fn new(state: &'a HostSharedState) -> Self {
        state.solo_update_paused.store(true, Ordering::SeqCst);
        Self(state)
    }
}

impl Drop for SoloUpdatePauseGuard<'_> {
    fn drop(&mut self) {
        self.0.solo_update_paused.store(false, Ordering::SeqCst);
    }
}

pub(super) fn refresh_solo_notification_daemon(state: &HostSharedState) {
    if !state.host_config.read().unwrap().is_solo() {
        return;
    }
    let runtime_origin = state.active_solo_runtime_origin();
    let daemon_session = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(crate::config::SOLO_STORAGE_KEY)
        .cloned()
        .map(|session| crate::notifications::ActiveDaemonSession {
            storage_key: crate::config::SOLO_STORAGE_KEY.to_string(),
            im_origin: runtime_origin,
            session,
        });
    state.set_notification_session(daemon_session);
}

/// Atomically switch Solo workspace (`Solo Node + Solo IM + WebView UI`) to a staged `.ready` bundle,
/// automatically rolling back all pointers and restarting the previous Solo stack if startup fails.
pub(crate) async fn execute_solo_hot_bundle_switch(
    state: &Arc<HostSharedState>,
    expected_epoch: u64,
    target: &VerifiedDesktopManifest,
) -> Result<DesktopUpdaterSnapshot, String> {
    let storage_key = crate::config::SOLO_STORAGE_KEY.to_string();
    let _solo_guard = state.solo_transition_lock.lock().await;
    {
        let cfg = state.host_config.read().unwrap();
        if !cfg.is_solo() || cfg.context_epoch != expected_epoch {
            return Ok(build_updater_snapshot(state));
        }
    }

    let ready_root = state.paths.desktop_home.join("versions").join(&target.sha256);
    if !verify_ready_ui_version_root(&ready_root) {
        return Err("Staged update bundle is not ready".to_string());
    }

    let previous_bundle =
        resolve_active_ui_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())?;
    let prev_ui_active = read_ui_active_file(&state.paths);
    let solo_active_path = state.paths.desktop_active_path(&storage_key)?;
    let prev_active_raw = fs::read_to_string(&solo_active_path).ok();

    {
        let mut map = state.updater.by_origin.lock().unwrap();
        if let Some(rt) = map.get_mut(&storage_key) {
            rt.phase = "switching".to_string();
            rt.active_tasks = 0;
            rt.cancel_tx = None;
        }
    }
    notify_ui_updater_changed(state, &storage_key);

    let _pause = SoloUpdatePauseGuard::new(state);
    crate::host_server::stop_solo_node_only(state)
        .await
        .log_if_not_stopped(&state.paths, "solo_update_switch", crate::config::SOLO_STORAGE_KEY);
    crate::local_im::stop_active_solo_im(state).await;

    let root_str = ready_root.to_string_lossy().to_string();
    let mut next_ui = prev_ui_active.clone();
    if let Some(pointer) = previous_ui_pointer(&previous_bundle) {
        next_ui.previous_ui.insert(storage_key.clone(), pointer);
    }
    next_ui.origins.insert(
        storage_key.clone(),
        DesktopUiOriginPointer {
            version: target.version.clone(),
            sha256: target.sha256.clone(),
            version_root: root_str.clone(),
            updated_at_epoch: now_secs(),
        },
    );
    next_ui.just_updated.remove(&storage_key);
    next_ui.rollback_blocked.remove(&storage_key);
    write_ui_active_file(&state.paths, &next_ui)?;

    if let Some(ref raw) = prev_active_raw {
        if let Ok(mut val) = serde_json::from_str::<Value>(raw) {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("sha256".to_string(), json!(target.sha256));
                obj.insert("version".to_string(), json!(target.version));
                obj.insert("version_root".to_string(), json!(root_str));
                obj.insert("ui_root".to_string(), json!(ready_root.join("ui").to_string_lossy()));
                obj.insert("updated_at_epoch".to_string(), json!(now_secs()));
                let _ = write_private_json(&solo_active_path, &val);
            }
        }
    }

    let target_bundle =
        resolve_active_ui_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())?;
    match crate::local_im::start_and_bootstrap_solo_for_bundle(state, &target_bundle, None).await {
        Ok(()) => {
            state.set_solo_ready();
            refresh_solo_notification_daemon(state);
            {
                let mut map = state.updater.by_origin.lock().unwrap();
                if let Some(rt) = map.get_mut(&storage_key) {
                    rt.phase = "up_to_date".to_string();
                    rt.mode = None;
                    rt.target = None;
                    rt.progress = None;
                    rt.error_code = None;
                    rt.node_operation_id = None;
                }
            }
            prune_stale_update_cache(&state.paths, &[target.sha256.clone()]);
            let _ = crate::local_node::reconcile_webview_ui_cache(
                &state.paths,
                &storage_key,
                state.dev_repo_root.as_deref(),
                state.seed_archives_dir.as_deref(),
            );
            state.updater.reload_generation.fetch_add(1, Ordering::SeqCst);
            state.ui_bridge.reload_webview(None);
            notify_ui_updater_changed(state, &storage_key);
            Ok(build_updater_snapshot(state))
        }
        Err(fail) => {
            let reason = fail.into_message();
            append_host_log(
                Some(&state.paths),
                "WARN",
                &format!(
                    "Solo hot-bundle switch to {} ({}) failed ({}); rolling back to {}",
                    target.version, target.sha256, reason, previous_bundle.version
                ),
            );
            let mut restored_ui = prev_ui_active;
            restored_ui.previous_ui.remove(&storage_key);
            restored_ui.just_updated.remove(&storage_key);
            restored_ui
                .rollback_blocked
                .insert(storage_key.clone(), target.sha256.clone());
            let _ = write_ui_active_file(&state.paths, &restored_ui);
            if let Some(raw) = prev_active_raw {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    let _ = write_private_json(&solo_active_path, &val);
                }
            } else {
                let _ = fs::remove_file(&solo_active_path);
            }

            match crate::local_im::start_and_bootstrap_solo_for_bundle(state, &previous_bundle, None).await {
                Ok(()) => {
                    state.set_solo_ready();
                    refresh_solo_notification_daemon(state);
                }
                Err(rb_err) => {
                    state.set_solo_failed(rb_err.into_message());
                }
            }

            {
                let mut map = state.updater.by_origin.lock().unwrap();
                let rt = map.entry(storage_key.clone()).or_default();
                rt.phase = "failed".to_string();
                rt.error_code = Some("switch_rolled_back".to_string());
                rt.progress = None;
                rt.node_operation_id = None;
                rt.cancel_tx = None;
            }
            let _ = crate::local_node::reconcile_webview_ui_cache(
                &state.paths,
                &storage_key,
                state.dev_repo_root.as_deref(),
                state.seed_archives_dir.as_deref(),
            );
            state.updater.reload_generation.fetch_add(1, Ordering::SeqCst);
            state.ui_bridge.reload_webview(None);
            notify_ui_updater_changed(state, &storage_key);
            Ok(build_updater_snapshot(state))
        }
    }
}

pub(super) fn spawn_solo_task_drain_poller(
    state: Arc<HostSharedState>,
    expected_epoch: u64,
    target: VerifiedDesktopManifest,
    mut cancel_rx: watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        let storage_key = crate::config::SOLO_STORAGE_KEY.to_string();
        let mut poll_interval = POLLER_INITIAL_INTERVAL;
        loop {
            tokio::select! {
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        let mut ui = read_ui_active_file(&state.paths);
                        ui.deferred_auto.insert(storage_key.clone(), target.sha256.clone());
                        let _ = write_ui_active_file(&state.paths, &ui);
                        {
                            let mut map = state.updater.by_origin.lock().unwrap();
                            if let Some(rt) = map.get_mut(&storage_key) {
                                rt.phase = "ready_to_switch".to_string();
                                rt.active_tasks = 0;
                                rt.cancel_tx = None;
                            }
                        }
                        notify_ui_updater_changed(&state, &storage_key);
                        return;
                    }
                }
                _ = tokio::time::sleep(poll_interval) => {}
            }

            if *cancel_rx.borrow() {
                return;
            }
            let cfg = state.host_config.read().unwrap().clone();
            if !cfg.is_solo() || cfg.context_epoch != expected_epoch || state.shutdown_tx.lock().unwrap().is_none() {
                return;
            }
            let owner_opt = state
                .sessions
                .read()
                .unwrap()
                .by_origin
                .get(&storage_key)
                .map(|s| s.owner_id.clone());
            let mut active_tasks: u64 = 0;
            if let (Some(owner_id), Ok(bundle)) = (
                owner_opt,
                resolve_active_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref()),
            ) {
                let paths_cl = state.paths.clone();
                let runtime_cl = state.active_solo_runtime_origin();
                if let Ok(Ok(inspected)) = tokio::task::spawn_blocking(move || {
                    crate::local_node::run_local_admin_sync(
                        &paths_cl,
                        &bundle,
                        &runtime_cl,
                        LocalAdminCommand::Inspect,
                        Some(&owner_id),
                        None,
                        None,
                        Some(crate::config::SOLO_STORAGE_KEY),
                    )
                })
                .await
                {
                    if inspected.ok {
                        active_tasks = inspected.body["active_tasks"].as_u64().unwrap_or(0);
                    }
                }
            }
            if active_tasks > 0 {
                let changed = {
                    let mut map = state.updater.by_origin.lock().unwrap();
                    if let Some(rt) = map.get_mut(&storage_key) {
                        let was_same = rt.phase == "waiting_for_tasks" && rt.active_tasks == active_tasks;
                        rt.phase = "waiting_for_tasks".to_string();
                        rt.active_tasks = active_tasks;
                        !was_same
                    } else {
                        false
                    }
                };
                if changed {
                    notify_ui_updater_changed(&state, &storage_key);
                }
                poll_interval = next_poller_interval(poll_interval, changed);
                continue;
            }

            let _ = execute_solo_hot_bundle_switch(&state, expected_epoch, &target).await;
            return;
        }
    });
}
