use super::node_lifecycle::start_background_remote_node_if_managed;
use super::*;

use crate::local_node::stop_receipts;

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum WorkspaceNodeState {
    Stopped,
    NotReady,
    Disconnected,
    Online,
    Unknown,
}

fn bridge_state(ping: &Value) -> WorkspaceNodeState {
    use WorkspaceNodeState::*;
    match (ping["ready"].as_bool(), ping["connected"].as_bool()) {
        (Some(false), _) => NotReady,
        (Some(true), Some(false)) => Disconnected,
        (Some(true), Some(true)) => Online,
        _ => Unknown,
    }
}

async fn probe_workspace_node(state: &HostSharedState, storage_key: &str) -> Option<WorkspaceNodeState> {
    let conn_dir = state.paths.connection_dir(storage_key).ok()?;
    let config = conn_dir.join("config.yaml");
    if !conn_dir.join(".desktop-active.json").is_file() {
        stop_receipts::forget(&config);
        return None;
    }
    if !config.is_file() {
        stop_receipts::forget(&config);
        return Some(WorkspaceNodeState::Unknown);
    }
    let endpoint = local_node_bridge_endpoint(&config);
    if let Some(ping) = ping_local_bridge_with_timeout(&endpoint, Duration::from_millis(80)).await {
        stop_receipts::forget(&config);
        // Ping confirms the bridge is serving, not that the execution runtime is ready.
        // Only trust readiness published by the process that just answered this probe.
        let snapshot = fs::read(conn_dir.join(".gateway-state.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
        let Some(state) = snapshot.filter(|s| s["pid"] == ping["pid"]) else {
            return Some(WorkspaceNodeState::Unknown);
        };
        return Some(match state["ready"].as_bool() {
            Some(false) => WorkspaceNodeState::NotReady,
            Some(true) => bridge_state(&ping),
            None => WorkspaceNodeState::Unknown,
        });
    }
    // Snapshot flags survive crashes and PID reuse. Even a corrupt or unreadable snapshot
    // conflicts with the clean shutdown expected after an acknowledged stop.
    if !matches!(conn_dir.join(".gateway-state.json").try_exists(), Ok(false)) {
        stop_receipts::forget(&config);
    }
    Some(if stop_receipts::confirmed(&config) {
        WorkspaceNodeState::Stopped
    } else {
        WorkspaceNodeState::Unknown
    })
}

pub(super) async fn build_workspaces_snapshot(state: &HostSharedState) -> Value {
    build_workspaces_snapshot_with_notice(state, None).await
}

pub(super) async fn build_workspaces_snapshot_with_notice(
    state: &HostSharedState,
    notice: Option<&str>,
) -> Value {
    let mut snapshot = build_workspaces_snapshot_inner(state).await;
    if let Some(msg) = notice.filter(|s| !s.trim().is_empty()) {
        if let Some(obj) = snapshot.as_object_mut() {
            obj.insert("notice".to_string(), json!(msg));
        }
    }
    snapshot
}

async fn build_workspaces_snapshot_inner(state: &HostSharedState) -> Value {
    let (cfg, sessions_map, solo_running) = {
        let cfg = state.host_config.read().unwrap().clone();
        let sessions = state.sessions.read().unwrap().by_origin.clone();
        let solo_running = state.is_solo_process_running();
        (cfg, sessions, solo_running)
    };
    let active_storage_key = cfg.storage_key();
    let mut entries = cfg.saved_workspaces.clone();
    if !entries.iter().any(|w| w.storage_key == active_storage_key) {
        let default_label = if cfg.is_solo() {
            DEFAULT_SOLO_WORKSPACE_LABEL.to_string()
        } else {
            PersistedHostConfig::default_remote_label(&cfg.im_origin)
        };
        entries.push(crate::config::SavedWorkspaceEntry {
            storage_key: active_storage_key.clone(),
            mode: cfg.workspace_mode,
            im_origin: if cfg.is_solo() {
                state.active_solo_runtime_origin()
            } else {
                cfg.im_origin.clone()
            },
            label: default_label,
            keep_alive_in_background: true,
            last_used_at: now_secs(),
            lan_im_id: None,
        });
    }
    entries.sort_by(|a, b| {
        let a_solo = a.storage_key == SOLO_STORAGE_KEY;
        let b_solo = b.storage_key == SOLO_STORAGE_KEY;
        b_solo
            .cmp(&a_solo)
            .then_with(|| {
                let a_active = a.storage_key == active_storage_key;
                let b_active = b.storage_key == active_storage_key;
                b_active.cmp(&a_active)
            })
            .then_with(|| b.last_used_at.cmp(&a.last_used_at))
            .then_with(|| a.storage_key.cmp(&b.storage_key))
    });

    let probes = futures_util::future::join_all(
        entries
            .iter()
            .map(|entry| probe_workspace_node(state, &entry.storage_key)),
    )
    .await;

    let mut items = Vec::with_capacity(entries.len());
    for (entry, node_state) in entries.into_iter().zip(probes) {
        let is_solo_entry = entry.storage_key == SOLO_STORAGE_KEY;
        let session = sessions_map.get(&entry.storage_key);
        let has_session = session.is_some();
        let account_display_name = session
            .and_then(|s| s.cached_user.as_ref())
            .and_then(|u| u["display_name"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let account_username = session.and_then(|s| {
            let trimmed = s.username.trim();
            if !trimmed.is_empty() {
                Some(trimmed.to_string())
            } else {
                s.cached_user
                    .as_ref()
                    .and_then(|u| u["username"].as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_string)
            }
        });
        let im_origin = if is_solo_entry {
            state.active_solo_runtime_origin()
        } else {
            entry.im_origin
        };
        let team_name = session
            .and_then(|s| s.cached_user.as_ref())
            .and_then(|u| u["team"]["name"].as_str())
            .filter(|name| !name.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| if is_solo_entry {
                DEFAULT_SOLO_WORKSPACE_LABEL.to_string()
            } else {
                PersistedHostConfig::default_remote_label(&im_origin)
            });
        let clamped_last_used = entry.last_used_at.min(9_007_199_254_740_991) as i64;
        items.push(json!({
            "storage_key": entry.storage_key,
            "mode": entry.mode.as_str(),
            "im_origin": im_origin,
            "label": team_name,
            "team_name": team_name,
            "keep_alive_in_background": entry.keep_alive_in_background,
            "is_active": entry.storage_key == active_storage_key,
            "has_session": has_session,
            "account_display_name": account_display_name,
            "account_username": account_username,
            "node_managed": node_state.is_some(),
            "node_online": node_state == Some(WorkspaceNodeState::Online),
            "node_state": node_state.unwrap_or(WorkspaceNodeState::Unknown),
            "solo_running": if is_solo_entry { solo_running } else { false },
            "last_used_at": clamped_last_used,
        }));
    }

    json!({
        "active_storage_key": active_storage_key,
        "items": items,
    })
}

pub(super) async fn handle_get_workspaces(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    Json(build_workspaces_snapshot(&state).await).into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ManageWorkspaceBody {
    action: String,
    storage_key: String,
    keep_alive_in_background: Option<bool>,
    force: Option<bool>,
}

fn restore_workspace_keep_alive(state: &HostSharedState, storage_key: &str, previous: bool) {
    let mut cfg = state.host_config.write().unwrap();
    if cfg.update_workspace(storage_key, Some(previous)).is_ok() {
        let _ = write_private_json(&state.paths.host_config_path(), &*cfg);
    }
}

pub(super) async fn handle_post_workspaces_manage(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<ManageWorkspaceBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    match body.action.as_str() {
        "update" => {
            let (updated_entry, is_active, prev_keep_alive) = {
                let mut cfg = state.host_config.write().unwrap();
                let raw_key = body.storage_key.trim();
                let normalized_key = if raw_key == SOLO_STORAGE_KEY {
                    SOLO_STORAGE_KEY.to_string()
                } else {
                    normalize_im_origin(raw_key).unwrap_or_else(|_| raw_key.to_string())
                };
                let prev_keep_alive = cfg
                    .saved_workspaces
                    .iter()
                    .find(|w| w.storage_key == normalized_key || w.storage_key == raw_key)
                    .map(|w| w.keep_alive_in_background)
                    .unwrap_or(true);
                let entry = match cfg.update_workspace(
                    &body.storage_key,
                    body.keep_alive_in_background,
                ) {
                    Ok(e) => e,
                    Err((code, msg)) => {
                        let status =
                            StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST);
                        return json_error(status, msg);
                    }
                };
                if let Err(msg) = write_private_json(&state.paths.host_config_path(), &*cfg) {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
                }
                let is_active = cfg.storage_key() == entry.storage_key;
                (entry, is_active, prev_keep_alive)
            };

            if !is_active {
                if body.keep_alive_in_background == Some(false) {
                    if updated_entry.storage_key == SOLO_STORAGE_KEY {
                        if let Some(tx) = state.solo_start_cancel.lock().unwrap().as_ref() {
                            let _ = tx.send(true);
                        }
                        let _solo_guard = state.solo_transition_lock.lock().await;
                        let stop_outcome = stop_solo_node_only(&state).await;
                        stop_outcome.log_if_not_stopped(
                            &state.paths,
                            "workspaces_update_keep_alive_off",
                            SOLO_STORAGE_KEY,
                        );
                        match stop_outcome {
                            StopManagedNodeOutcome::Stopped => {
                                stop_active_solo_im(&state).await;
                                if let Err(err) = disable_tailscale_serve_for_solo(&state).await {
                                    append_host_log(
                                        Some(&state.paths),
                                        "WARN",
                                        &format!("disable_tailscale_serve_for_solo failed while stopping background Solo: {err}"),
                                    );
                                }
                                state.set_solo_ready();
                            }
                            StopManagedNodeOutcome::ForeignOwner { message } => {
                                restore_workspace_keep_alive(
                                    &state,
                                    &updated_entry.storage_key,
                                    prev_keep_alive,
                                );
                                return json_error_code(
                                    StatusCode::FORBIDDEN,
                                    "foreign_owner",
                                    message,
                                );
                            }
                            StopManagedNodeOutcome::ConfigMismatch { message, .. } => {
                                restore_workspace_keep_alive(
                                    &state,
                                    &updated_entry.storage_key,
                                    prev_keep_alive,
                                );
                                return json_error_code(
                                    StatusCode::CONFLICT,
                                    "gateway_config_mismatch",
                                    message,
                                );
                            }
                            StopManagedNodeOutcome::Failed {
                                status,
                                message,
                                ..
                            } => {
                                restore_workspace_keep_alive(
                                    &state,
                                    &updated_entry.storage_key,
                                    prev_keep_alive,
                                );
                                let http_status = StatusCode::from_u16(status)
                                    .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
                                return json_error_code(http_status, "node_stop_failed", message);
                            }
                        }
                    } else {
                        let stop_outcome = stop_managed_node_for_storage_key_async(
                            &state,
                            &updated_entry.storage_key,
                        )
                        .await;
                        stop_outcome.log_if_not_stopped(
                            &state.paths,
                            "workspaces_update_keep_alive_off",
                            &updated_entry.storage_key,
                        );
                        match stop_outcome {
                            StopManagedNodeOutcome::Stopped => {}
                            StopManagedNodeOutcome::ForeignOwner { message } => {
                                restore_workspace_keep_alive(
                                    &state,
                                    &updated_entry.storage_key,
                                    prev_keep_alive,
                                );
                                return json_error_code(
                                    StatusCode::FORBIDDEN,
                                    "foreign_owner",
                                    message,
                                );
                            }
                            StopManagedNodeOutcome::ConfigMismatch { message, .. } => {
                                restore_workspace_keep_alive(
                                    &state,
                                    &updated_entry.storage_key,
                                    prev_keep_alive,
                                );
                                return json_error_code(
                                    StatusCode::CONFLICT,
                                    "gateway_config_mismatch",
                                    message,
                                );
                            }
                            StopManagedNodeOutcome::Failed {
                                status,
                                message,
                                ..
                            } => {
                                restore_workspace_keep_alive(
                                    &state,
                                    &updated_entry.storage_key,
                                    prev_keep_alive,
                                );
                                let http_status = StatusCode::from_u16(status)
                                    .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
                                return json_error_code(http_status, "node_stop_failed", message);
                            }
                        }
                    }
                } else if body.keep_alive_in_background == Some(true) && state.is_seed_ready() {
                    if updated_entry.storage_key == SOLO_STORAGE_KEY {
                        if state.paths.solo_im_db_path().is_file()
                            && !state.is_solo_process_running()
                            && is_solo_available(&state)
                        {
                            spawn_solo_workspace_startup(state.clone());
                        }
                    } else {
                        start_background_remote_node_if_managed(
                            state.clone(),
                            updated_entry.storage_key.clone(),
                        );
                    }
                }
            }
            Json(build_workspaces_snapshot(&state).await).into_response()
        }
        "remove" => {
            let trimmed_raw = body.storage_key.trim();
            if trimmed_raw == SOLO_STORAGE_KEY {
                return json_error(StatusCode::BAD_REQUEST, "本机团队为内置团队，不支持移除");
            }
            let target_key =
                normalize_im_origin(trimmed_raw).unwrap_or_else(|_| trimmed_raw.to_string());
            let prev_keep_alive = {
                let mut cfg = state.host_config.write().unwrap();
                if cfg.storage_key() == target_key || cfg.storage_key() == trimmed_raw {
                    return json_error(
                        StatusCode::CONFLICT,
                        "当前正在使用该空间，请先切换到其他空间后再移除",
                    );
                }
                let Some(entry) = cfg
                    .saved_workspaces
                    .iter_mut()
                    .find(|w| w.storage_key == target_key || w.storage_key == trimmed_raw)
                else {
                    return json_error(StatusCode::NOT_FOUND, "未找到该团队");
                };
                let prev = entry.keep_alive_in_background;
                // Clear background keep-alive BEFORE stopping the managed node so any supervisor
                // or background starter waking on `node_lifecycle_lock` sees it is no longer eligible.
                if entry.keep_alive_in_background {
                    entry.keep_alive_in_background = false;
                    if let Err(msg) = write_private_json(&state.paths.host_config_path(), &*cfg) {
                        return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
                    }
                }
                prev
            };

            let force_remove = body.force == Some(true);
            let (remove_active_pointer, notice): (bool, Option<&'static str>) = if force_remove {
                (
                    false,
                    Some("已从列表移除；残留的后台节点进程未被关闭，请手动处理"),
                )
            } else {
                let stop_outcome =
                    stop_managed_node_for_storage_key_async(&state, &target_key).await;
                stop_outcome.log_if_not_stopped(&state.paths, "workspaces_remove", &target_key);
                match stop_outcome {
                    StopManagedNodeOutcome::Stopped => (true, None),
                    StopManagedNodeOutcome::ForeignOwner { .. } => (
                        false,
                        Some("已从列表移除；未停止其他账号管理的本机节点"),
                    ),
                    StopManagedNodeOutcome::ConfigMismatch { .. } => (
                        false,
                        Some("已从列表移除；未关闭独立运行的外部节点"),
                    ),
                    StopManagedNodeOutcome::Failed { message, .. } => {
                        restore_workspace_keep_alive(&state, &target_key, prev_keep_alive);
                        return json_error_code(
                            StatusCode::CONFLICT,
                            "workspace_node_stop_failed",
                            message,
                        );
                    }
                }
            };

            // Re-verify `target_key` did not become the active foreground workspace while stopping.
            {
                let is_now_active = {
                    let cfg = state.host_config.read().unwrap();
                    cfg.storage_key() == target_key || cfg.storage_key() == trimmed_raw
                };
                if is_now_active {
                    restore_workspace_keep_alive(&state, &target_key, prev_keep_alive);
                    return json_error(
                        StatusCode::CONFLICT,
                        "当前正在使用该空间，请先切换到其他空间后再移除",
                    );
                }
            }

            if remove_active_pointer {
                if let Ok(active_path) = state.paths.desktop_active_path(&target_key) {
                    let _ = fs::remove_file(active_path);
                }
            }
            let (removed_norm_uid, removed_raw_uid) = {
                let mut sessions = state.sessions.write().unwrap();
                let removed_norm = sessions.by_origin.remove(&target_key);
                let removed_raw = if target_key != trimmed_raw {
                    sessions.by_origin.remove(trimmed_raw)
                } else {
                    None
                };
                if removed_norm.is_some() || removed_raw.is_some() {
                    let _ = write_private_json(&state.paths.sessions_path(), &*sessions);
                }
                (
                    removed_norm.map(|s| s.user_id),
                    removed_raw.map(|s| s.user_id),
                )
            };
            {
                let mut history = state.read_history.lock().unwrap();
                let _ = history.forget_origin(&target_key);
                if target_key != trimmed_raw {
                    let _ = history.forget_origin(trimmed_raw);
                }
            }
            {
                let mut retired = {
                    let mut sidebar = state.sidebar_store.lock().unwrap();
                    let mut uuids = sidebar.retire_origin(&target_key);
                    if let Some(uid) = removed_norm_uid.as_deref() {
                        uuids.extend(sidebar.retire_identity(&target_key, uid));
                    }
                    if target_key != trimmed_raw {
                        uuids.extend(sidebar.retire_origin(trimmed_raw));
                        if let Some(uid) = removed_raw_uid.as_deref() {
                            uuids.extend(sidebar.retire_identity(trimmed_raw, uid));
                        }
                    }
                    uuids
                };
                retired.sort();
                retired.dedup();
                state
                    .sidebar_browser
                    .teardown_origin_and_wipe_partitions(&target_key, retired);
                state.sidebar_terminal.teardown_storage_key(&target_key);
            }
            crate::updater::forget_origin(&state, &target_key);
            {
                let mut cfg = state.host_config.write().unwrap();
                if let Err((code, msg)) = cfg.remove_remote_workspace(&target_key) {
                    let status = StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST);
                    return json_error(status, msg);
                }
                if let Err(msg) = write_private_json(&state.paths.host_config_path(), &*cfg) {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
                }
            }
            state.usage.invalidate(&target_key);
            let _ = write_host_state_snapshot(&state);
            Json(build_workspaces_snapshot_with_notice(&state, notice).await).into_response()
        }
        _ => json_error(
            StatusCode::BAD_REQUEST,
            "Unsupported workspace management action",
        ),
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_bridge_requires_readiness_and_explicit_connectivity() {
        use WorkspaceNodeState::*;
        assert_eq!(bridge_state(&json!({"ready":false, "connected":true})), NotReady);
        assert_eq!(bridge_state(&json!({"ready":true, "connected":false})), Disconnected);
        assert_eq!(bridge_state(&json!({"ready":true, "connected":true})), Online);
        assert_eq!(bridge_state(&json!({"ready":true})), Unknown);
        assert_eq!(bridge_state(&json!({"connected":false})), Unknown);
    }
}
