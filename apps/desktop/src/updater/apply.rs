use super::activation::previous_ui_pointer;
use super::gc::prune_stale_update_cache;
use super::installer::manual_install_error;
use super::online::{
    apply_terminal_operation_state, begin_node_update, is_terminal_update_state,
    obtain_im_access_token, reconcile_abandoned_operation, reconcile_node_operation_after_conflict,
    request_node_cancellation_detailed, spawn_online_node_update_poller, CancelRequestOutcome,
    ReconcileCancelOutcome,
};
use super::installer_download;
use super::solo::spawn_solo_task_drain_poller;
use super::staging::stage_hot_bundle;
use super::{
    build_updater_snapshot, cancel_origin_tasks, check_for_updates, execute_solo_hot_bundle_switch,
    finish_hot_bundle_stage,
    notify_ui_updater_changed, now_secs, read_ui_active_file, read_updater_prefs,
    write_ui_active_file, DesktopUpdaterSnapshot, UpdaterMode, UpdaterProgress,
};
use crate::config::{
    append_host_log, random_hex_token, write_private_json, DesktopUiOriginPointer,
};
use crate::generated_desktop_local::LocalAdminCommand;
use crate::host_server::{desktop_http, HostSharedState};
use crate::local_node::{
    resolve_active_bundle, resolve_active_ui_bundle, verify_ready_ui_version_root,
};
use serde_json::{json, Value};
use std::fs;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tokio::sync::watch;

/// Trigger background auto-switch when the window is hidden (`!window_visible && !has_unsaved_form`) and an update is ready.
pub fn maybe_auto_apply_when_hidden(state: &Arc<HostSharedState>) {
    let attn = state.ui_bridge.window_attention();
    if attn.window_visible || attn.has_unsaved_form {
        return;
    }
    let prefs = read_updater_prefs(&state.paths);
    if !prefs.auto_update {
        return;
    }
    let cfg = state.host_config.read().unwrap().clone();
    if !state.is_workspace_ready(&cfg) {
        return;
    }
    let storage_key = cfg.storage_key();
    let ui_active = read_ui_active_file(&state.paths);
    let should_apply = {
        let map = state.updater.by_origin.lock().unwrap();
        map.get(&storage_key)
            .filter(|rt| rt.phase == "ready_to_switch" && rt.mode == Some(UpdaterMode::HotBundle))
            .and_then(|rt| rt.target.as_ref())
            .map(|t| ui_active.rollback_blocked.get(&storage_key) != Some(&t.sha256) && ui_active.deferred_auto.get(&storage_key) != Some(&t.sha256))
            .unwrap_or(false)
    };
    if should_apply {
        let state_clone = state.clone();
        tauri::async_runtime::spawn(async move {
            let _ = apply_desktop_update_internal(state_clone, None, true).await;
        });
    }
}

pub async fn apply_desktop_update(
    state: Arc<HostSharedState>,
    bearer_override: Option<String>,
) -> Result<DesktopUpdaterSnapshot, String> {
    apply_desktop_update_internal(state, bearer_override, false).await
}

async fn apply_desktop_update_internal(
    state: Arc<HostSharedState>,
    bearer_override: Option<String>,
    silent_auto: bool,
) -> Result<DesktopUpdaterSnapshot, String> {
    let cfg = state.host_config.read().unwrap().clone();
    let storage_key = cfg.storage_key();
    let runtime_origin = cfg.runtime_im_origin();
    let context_epoch = cfg.context_epoch;

    let (mode, target_opt, current_phase) = {
        let map = state.updater.by_origin.lock().unwrap();
        let rt = map.get(&storage_key);
        (
            rt.and_then(|r| r.mode),
            rt.and_then(|r| r.target.clone()),
            rt.map(|r| r.phase.clone()).unwrap_or_default(),
        )
    };

    let (Some(mode), Some(target)) = (mode, target_opt) else {
        return Ok(check_for_updates(state, !silent_auto).await);
    };

    if mode == UpdaterMode::Installer {
        let dest = state
            .paths
            .desktop_home
            .join("cache/installers")
            .join(format!("{}-{}", target.installer.sha256, target.installer.filename));
        let (tx, rx) = watch::channel(false);
        {
            let mut map = state.updater.by_origin.lock().unwrap();
            let Some(rt) = map.get_mut(&storage_key) else {
                drop(map);
                return Ok(build_updater_snapshot(&state));
            };
            let retry_installer = rt.phase == "failed"
                && rt.error_code.as_deref().is_some_and(|code| code.starts_with("installer_"));
            if (rt.phase != "available" && !retry_installer)
                || rt.target.as_ref() != Some(&target) || rt.mode != Some(UpdaterMode::Installer)
            {
                drop(map);
                return Ok(build_updater_snapshot(&state));
            }
            rt.phase = "downloading_installer".into();
            rt.error_code = None;
            rt.progress = Some(UpdaterProgress {
                downloaded_bytes: 0,
                total_bytes: Some(target.installer.size),
                stage: "downloading".into(),
            });
            rt.cancel_tx = Some(tx.clone());
        }
        notify_ui_updater_changed(&state, &storage_key);

        let state_bg = state.clone();
        let key_bg = storage_key.clone();
        tokio::spawn(async move {
            // Shares the writer lock with cache staging. A cancelled task cannot publish over its successor.
            let _guard = state_bg.updater.task_lock.lock().await;
            let result = installer_download::download(
                &target.installer, &dest, rx, &state_bg, &key_bg, context_epoch, |downloaded| {
                    let mut map = state_bg.updater.by_origin.lock().unwrap();
                    if let Some(rt) = map.get_mut(&key_bg) {
                        if rt.cancel_tx.as_ref().is_some_and(|active| active.same_channel(&tx)) {
                            rt.progress = Some(UpdaterProgress {
                                downloaded_bytes: downloaded,
                                total_bytes: Some(target.installer.size),
                                stage: "downloading".into(),
                            });
                        }
                    }
                },
            ).await;
            let ready = {
                let mut map = state_bg.updater.by_origin.lock().unwrap();
                let Some(rt) = map.get_mut(&key_bg) else { return; };
                if !rt.cancel_tx.as_ref().is_some_and(|active| active.same_channel(&tx)) {
                    return;
                }
                let ready = result.is_ok() && !*tx.borrow();
                rt.progress = None;
                rt.cancel_tx = None;
                match result {
                    Ok(()) if ready => {
                        rt.phase = "installer_ready".into();
                        rt.error_code = manual_install_error(&dest);
                        rt.installer_path = Some(dest);
                    }
                    Ok(()) | Err((_, "cancelled")) => rt.phase = "available".into(),
                    Err((detail, code)) => {
                        append_host_log(Some(&state_bg.paths), "WARN", &format!("Installer download failed: {detail}"));
                        rt.phase = "failed".into();
                        rt.error_code = Some(code.into());
                    }
                }
                ready
            };
            if ready {
                prune_stale_update_cache(&state_bg.paths, &[target.installer.sha256]);
            }
            notify_ui_updater_changed(&state_bg, &key_bg);
        });
        return Ok(build_updater_snapshot(&state));
    }

    // `mode == HotBundle`
    let ready_root = state.paths.desktop_home.join("versions").join(&target.sha256);
    if !verify_ready_ui_version_root(&ready_root) {
        if current_phase == "preparing" {
            return Ok(build_updater_snapshot(&state));
        }
        let (tx, rx) = watch::channel(false);
        {
            let mut map = state.updater.by_origin.lock().unwrap();
            let rt = map.entry(storage_key.clone()).or_default();
            rt.phase = "preparing".to_string();
            rt.error_code = None;
            rt.progress = Some(UpdaterProgress {
                downloaded_bytes: 0,
                total_bytes: Some(target.size),
                stage: "downloading".to_string(),
            });
            rt.cancel_tx = Some(tx);
        }
        notify_ui_updater_changed(&state, &storage_key);
        let _guard = state.updater.task_lock.lock().await;
        let result = stage_hot_bundle(state.clone(), storage_key.clone(), context_epoch, target.clone(), rx).await;
        if !finish_hot_bundle_stage(&state, &storage_key, result, "On-demand") {
            return Ok(build_updater_snapshot(&state));
        }
    }

    // Re-verify server did not switch during staging.
    {
        let latest_cfg = state.host_config.read().unwrap().clone();
        if latest_cfg.storage_key() != storage_key || latest_cfg.context_epoch != context_epoch {
            return Ok(build_updater_snapshot(&state));
        }
    }

    // Determine local node ownership for `storage_key`.
    let auth_pair = obtain_im_access_token(&state, &storage_key, &runtime_origin, bearer_override).await;
    let session_owner = auth_pair
        .as_ref()
        .map(|(_, o)| o.clone())
        .or_else(|| {
            state
                .sessions
                .read()
                .unwrap()
                .by_origin
                .get(&storage_key)
                .map(|s| s.owner_id.clone())
        });

    let mut ownership = "unbound".to_string();
    let mut local_node_id: Option<String> = None;
    let mut node_at_target = false;
    let mut local_active_tasks: u64 = 0;

    if let (Some(owner_id), Ok(bundle)) = (
        session_owner.clone(),
        resolve_active_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref()),
    ) {
        node_at_target = bundle.sha256.as_ref() == Some(&target.sha256);
        let paths_cl = state.paths.clone();
        let runtime_cl = runtime_origin.clone();
        let key_cl = storage_key.clone();
        if let Ok(Ok(inspected)) = tokio::task::spawn_blocking(move || {
            crate::local_node::run_local_admin_sync(
                &paths_cl,
                &bundle,
                &runtime_cl,
                LocalAdminCommand::Inspect,
                Some(&owner_id),
                None,
                None,
                Some(&key_cl),
            )
        })
        .await
        {
            if inspected.ok {
                ownership = inspected.body["ownership"].as_str().unwrap_or("unbound").to_string();
                local_node_id = inspected.body["node_id"].as_str().map(str::to_string);
                local_active_tasks = inspected.body["active_tasks"].as_u64().unwrap_or(0);
            }
        }
    }

    let current = state.host_config.read().unwrap().clone();
    let attention = state.ui_bridge.window_attention();
    if current.storage_key() != storage_key || current.context_epoch != context_epoch
        || silent_auto && (attention.window_visible || attention.has_unsaved_form || !read_updater_prefs(&state.paths).auto_update)
    {
        return Ok(build_updater_snapshot(&state));
    }

    // D7.2: Solo mode coordinates `Solo Node + Solo IM + WebView UI` atomically inside Desktop host.
    if current.is_solo() {
        if silent_auto && local_active_tasks > 0 {
            return Ok(build_updater_snapshot(&state));
        }
        if local_active_tasks > 0 {
            let (tx, rx) = watch::channel(false);
            {
                let mut map = state.updater.by_origin.lock().unwrap();
                if let Some(rt) = map.get_mut(&storage_key) {
                    rt.phase = "waiting_for_tasks".to_string();
                    rt.active_tasks = local_active_tasks;
                    rt.node_operation_id = None;
                    rt.cancel_tx = Some(tx);
                }
            }
            notify_ui_updater_changed(&state, &storage_key);
            spawn_solo_task_drain_poller(state.clone(), context_epoch, target, rx);
            return Ok(build_updater_snapshot(&state));
        }
        return execute_solo_hot_bundle_switch(&state, context_epoch, &target).await;
    }

    if ownership == "managed_online" && !node_at_target {
        if silent_auto && local_active_tasks > 0 {
            // In silent background auto-mode, never gate new incoming messages while tasks are still running.
            return Ok(build_updater_snapshot(&state));
        }
        let Some((access_token, _)) = auth_pair else {
            return Err("Authentication required to coordinate online computer update".to_string());
        };
        let Some(node_id) = local_node_id else {
            return Err("Local computer node_id missing".to_string());
        };
        let req_id = format!("desktop-upd-{}", random_hex_token(8));
        let update = desktop_http::BeginNodeUpdate {
            request_id: req_id, version:target.version.clone(), sha256:target.sha256.clone(),
        };
        let op = begin_node_update(&state.im_api_client(&storage_key), &runtime_origin, &node_id, &access_token, &update).await?;
        let op_id = op.id;
        let op_state = op.state.as_str();

        {
            let mut map = state.updater.by_origin.lock().unwrap();
            if let Some(rt) = map.get_mut(&storage_key) {
                rt.node_id = Some(node_id.clone());
                rt.node_operation_id = Some(op_id.clone());
                rt.active_tasks = local_active_tasks;
                rt.phase = if local_active_tasks > 0 || op_state == "waiting" {
                    "waiting_for_tasks".to_string()
                } else {
                    "switching".to_string()
                };
            }
        }
        notify_ui_updater_changed(&state, &storage_key);
        spawn_online_node_update_poller(state.clone(), storage_key, runtime_origin, context_epoch, node_id, op_id, target, access_token);
        return Ok(build_updater_snapshot(&state));
    }

    // Instant local pointer switch (`unbound`, `managed_stopped`, `takeover_available`, or `foreign_owner`).
    let root_str = ready_root.to_string_lossy().to_string();
    let mut ui_active = read_ui_active_file(&state.paths);
    let previous = resolve_active_ui_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())?;
    if let Some(pointer) = previous_ui_pointer(&previous) { ui_active.previous_ui.insert(storage_key.clone(), pointer); }
    ui_active.origins.insert(
        storage_key.clone(),
        DesktopUiOriginPointer {
            version: target.version.clone(),
            sha256: target.sha256.clone(),
            version_root: root_str.clone(),
            updated_at_epoch: now_secs(),
        },
    );
    ui_active.just_updated.remove(&storage_key);
    ui_active.rollback_blocked.remove(&storage_key);
    write_ui_active_file(&state.paths, &ui_active)?;

    // ONLY update `.desktop-active.json` when `managed_stopped` for the SAME owner (never touch `foreign_owner`).
    if ownership == "managed_stopped" {
        if let Ok(active_path) = state.paths.desktop_active_path(&storage_key) {
            if let Ok(raw) = fs::read_to_string(&active_path) {
                if let Ok(mut val) = serde_json::from_str::<Value>(&raw) {
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert("sha256".to_string(), json!(target.sha256));
                        obj.insert("version".to_string(), json!(target.version));
                        obj.insert("version_root".to_string(), json!(root_str));
                        obj.insert("ui_root".to_string(), json!(ready_root.join("ui").to_string_lossy()));
                        obj.insert("updated_at_epoch".to_string(), json!(now_secs()));
                        let _ = write_private_json(&active_path, &val);
                    }
                }
            }
        }
    }

    {
        let mut map = state.updater.by_origin.lock().unwrap();
        if let Some(rt) = map.get_mut(&storage_key) {
            rt.phase = "up_to_date".to_string();
            rt.mode = None;
            rt.target = None;
            rt.progress = None;
            rt.error_code = None;
        }
    }
    prune_stale_update_cache(&state.paths, &[target.sha256]);
    let _ = crate::local_node::reconcile_webview_ui_cache(
        &state.paths,
        &storage_key,
        state.dev_repo_root.as_deref(),
        state.seed_archives_dir.as_deref(),
    );
    state.updater.reload_generation.fetch_add(1, Ordering::SeqCst);
    state.ui_bridge.reload_webview(None);
    notify_ui_updater_changed(&state, &storage_key);
    Ok(build_updater_snapshot(&state))
}

pub async fn cancel_desktop_update(
    state: Arc<HostSharedState>,
    bearer_override: Option<String>,
) -> Result<DesktopUpdaterSnapshot, String> {
    let (storage_key, runtime_origin, context_epoch) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin(), cfg.context_epoch)
    };
    cancel_origin_tasks(&state, &storage_key);

    let (node_id_opt, op_id_opt, target_sha_opt) = {
        let map = state.updater.by_origin.lock().unwrap();
        let rt = map.get(&storage_key);
        (
            rt.and_then(|r| r.node_id.clone()),
            rt.and_then(|r| r.node_operation_id.clone()),
            rt.and_then(|r| r.target.as_ref().map(|t| t.sha256.clone())),
        )
    };

    if let (Some(node_id), Some(op_id)) = (node_id_opt, op_id_opt) {
        let (token, _) = obtain_im_access_token(&state, &storage_key, &runtime_origin, bearer_override).await
            .ok_or_else(|| "Sign in to cancel the update".to_string())?;
        match request_node_cancellation_detailed(
            &state.im_api_client(&storage_key),
            &runtime_origin,
            &node_id,
            &token,
            &op_id,
        )
        .await?
        {
            CancelRequestOutcome::Updated(cancelled) => {
                let op_state = cancelled.state.as_str();
                if is_terminal_update_state(op_state) {
                    apply_terminal_operation_state(
                        &state,
                        &storage_key,
                        &op_id,
                        op_state,
                        target_sha_opt.as_deref(),
                    );
                    return Ok(build_updater_snapshot(&state));
                }
                // Keep tracking the operation until the node confirms cancellation or a competing switch.
            }
            CancelRequestOutcome::NotFound => {
                reconcile_abandoned_operation(
                    &state,
                    &storage_key,
                    context_epoch,
                    &op_id,
                    target_sha_opt.as_deref(),
                    None,
                    false,
                );
                return Ok(build_updater_snapshot(&state));
            }
            CancelRequestOutcome::Conflict(detail) => {
                match reconcile_node_operation_after_conflict(
                    &state,
                    &storage_key,
                    &runtime_origin,
                    context_epoch,
                    &node_id,
                    &op_id,
                    target_sha_opt.as_deref(),
                    &token,
                )
                .await
                {
                    Some(ReconcileCancelOutcome::Reconciled) => {
                        return Ok(build_updater_snapshot(&state));
                    }
                    Some(ReconcileCancelOutcome::StillSwitching) | None => {
                        return Err(detail);
                    }
                }
            }
        }
    }

    notify_ui_updater_changed(&state, &storage_key);
    Ok(build_updater_snapshot(&state))
}
