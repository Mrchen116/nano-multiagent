use super::node_lifecycle::start_background_remote_node_if_managed;
use super::*;

async fn probe_workspace_node_online(state: &HostSharedState, storage_key: &str) -> (bool, bool) {
    let Ok(conn_dir) = state.paths.connection_dir(storage_key) else {
        return (false, false);
    };
    let active_path = conn_dir.join(".desktop-active.json");
    let node_managed = active_path.is_file();
    if !node_managed {
        return (false, false);
    }
    let config_path = conn_dir.join("config.yaml");
    if config_path.is_file() {
        let endpoint = local_node_bridge_endpoint(&config_path);
        if let Some(ping) =
            ping_local_bridge_with_timeout(&endpoint, Duration::from_millis(80)).await
        {
            let online = ping["ready"].as_bool() == Some(true)
                && ping["connected"].as_bool() == Some(true);
            return (true, online);
        }
    }
    let gw_state_path = conn_dir.join(".gateway-state.json");
    if let Ok(raw) = fs::read_to_string(&gw_state_path) {
        if let Ok(gw) = serde_json::from_str::<Value>(&raw) {
            let ready = gw["ready"].as_bool() == Some(true);
            let connected = gw["connected"].as_bool() == Some(true);
            let pid_alive = gw["pid"]
                .as_u64()
                .and_then(|p| u32::try_from(p).ok())
                .filter(|p| *p > 0)
                .map(crate::is_os_pid_alive)
                .unwrap_or(false);
            if ready && connected && pid_alive {
                return (true, true);
            }
        }
    }
    (true, false)
}

pub(super) async fn build_workspaces_snapshot(state: &HostSharedState) -> Value {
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
            .map(|entry| probe_workspace_node_online(state, &entry.storage_key)),
    )
    .await;

    let mut items = Vec::with_capacity(entries.len());
    for (entry, (node_managed, node_online)) in entries.into_iter().zip(probes) {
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
            "node_managed": node_managed,
            "node_online": node_online,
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
            let (updated_entry, is_active) = {
                let mut cfg = state.host_config.write().unwrap();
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
                (entry, is_active)
            };

            if !is_active {
                if body.keep_alive_in_background == Some(false) {
                    if updated_entry.storage_key == SOLO_STORAGE_KEY {
                        if let Some(tx) = state.solo_start_cancel.lock().unwrap().as_ref() {
                            let _ = tx.send(true);
                        }
                        let _solo_guard = state.solo_transition_lock.lock().await;
                        stop_solo_node_only(&state).await;
                        stop_active_solo_im(&state).await;
                        if let Err(err) = disable_tailscale_serve_for_solo(&state).await {
                            append_host_log(
                                Some(&state.paths),
                                "WARN",
                                &format!("disable_tailscale_serve_for_solo failed while stopping background Solo: {err}"),
                            );
                        }
                        state.set_solo_ready();
                    } else {
                        stop_managed_node_for_storage_key_async(&state, &updated_entry.storage_key)
                            .await;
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
            {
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
                // Clear background keep-alive BEFORE stopping the managed node so any supervisor
                // or background starter waking on `node_lifecycle_lock` sees it is no longer eligible.
                if entry.keep_alive_in_background {
                    entry.keep_alive_in_background = false;
                    if let Err(msg) = write_private_json(&state.paths.host_config_path(), &*cfg) {
                        return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
                    }
                }
            }

            stop_managed_node_for_storage_key_async(&state, &target_key).await;
            if let Ok(active_path) = state.paths.desktop_active_path(&target_key) {
                let _ = fs::remove_file(active_path);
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
                    let mut uuids = sidebar.forget_origin(&target_key);
                    if let Some(uid) = removed_norm_uid.as_deref() {
                        uuids.extend(sidebar.forget_identity(&target_key, uid));
                    }
                    if target_key != trimmed_raw {
                        uuids.extend(sidebar.forget_origin(trimmed_raw));
                        if let Some(uid) = removed_raw_uid.as_deref() {
                            uuids.extend(sidebar.forget_identity(trimmed_raw, uid));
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
            Json(build_workspaces_snapshot(&state).await).into_response()
        }
        _ => json_error(
            StatusCode::BAD_REQUEST,
            "Unsupported workspace management action",
        ),
    }
}
