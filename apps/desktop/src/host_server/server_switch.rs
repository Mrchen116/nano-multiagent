use super::diagnostics::build_context_payload;
use super::*;

#[derive(Deserialize)]
pub(super) struct SwitchServerBody {
    mode: Option<String>,
    im_origin: Option<String>,
}

pub fn apply_server_switch(
    state: &HostSharedState,
    raw_origin: &str,
) -> Result<PersistedHostConfig, String> {
    let normalized = normalize_im_origin(raw_origin)?;
    let mut config = state.host_config.write().unwrap();
    let mut next_cfg = config.clone();
    if next_cfg.workspace_mode != WorkspaceMode::Remote || next_cfg.im_origin != normalized {
        next_cfg.workspace_mode = WorkspaceMode::Remote;
        next_cfg.im_origin = normalized.clone();
        next_cfg.context_epoch += 1;
    }
    next_cfg.last_remote_im_origin = Some(normalized.clone());
    next_cfg.upsert_workspace(&next_cfg.storage_key(), WorkspaceMode::Remote, &normalized, None, now_secs());
    *state.pending_server_switch.lock().unwrap() = None;
    *state.deep_link_error.lock().unwrap() = None;
    write_private_json(&state.paths.host_config_path(), &next_cfg)?;
    *config = next_cfg.clone();
    state.auth_cache.lock().unwrap().clear();
    state.pending_oauth_flows.lock().unwrap().clear();
    state.trajectory_tickets.lock().unwrap().clear();
    state.work_tickets.lock().unwrap().clear();
    state.workspace_html_tickets.lock().unwrap().clear();
    state.sidebar_events_tickets.lock().unwrap().clear();
    state.sidebar_terminal_tickets.lock().unwrap().clear();
    state.sidebar_browser.teardown_live_all();
    state.sidebar_terminal.teardown_all_async();
    state.close_and_clear_image_viewer();
    let _ = state.session_epoch_tx.send(next_cfg.context_epoch);

    let storage_key = next_cfg.storage_key();
    let daemon_session = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(&storage_key)
        .cloned()
        .map(|session| ActiveDaemonSession {
            storage_key,
            im_origin: next_cfg.runtime_im_origin(),
            session,
        });
    state.set_notification_session(daemon_session);
    drop(config);
    let _ = write_host_state_snapshot(state);
    Ok(next_cfg)
}

pub(super) async fn handle_put_server(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SwitchServerBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let want_solo = match body.mode.as_deref() {
        Some("solo") => true,
        Some("remote") | None => false,
        Some(_) => return json_error(StatusCode::BAD_REQUEST, "Unsupported workspace mode"),
    };

    if want_solo {
        if state.is_seed_ready() && !is_solo_available(&state) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "当前运行包未包含本机工作区组件，请升级至最新官方安装包后再试。",
            );
        }
        let (was_solo, prev_key, prev_keep_alive, already_solo_ready) = {
            let cfg = state.host_config.read().unwrap();
            let key = cfg.storage_key();
            (
                cfg.is_solo(),
                key.clone(),
                cfg.workspace_keep_alive(&key),
                cfg.is_solo() && state.is_solo_ready(),
            )
        };
        if already_solo_ready {
            return Json(build_context_payload(&state)).into_response();
        }
        if !was_solo && !prev_keep_alive {
            let outcome = stop_managed_node_for_storage_key_async(&state, &prev_key).await;
            outcome.log_if_not_stopped(&state.paths, "switch_to_solo", &prev_key);
        }

        // Sub-second hot switch if background ManagedSoloImProcess is already running & healthy!
        let active_bg_origin = if state.is_solo_process_running() {
            let candidate = state.active_solo_runtime_origin();
            let healthy = desktop_http::HEALTH
                .request(&state.http_client(), &candidate)
                .timeout(Duration::from_millis(800))
                .send()
                .await
                .is_ok_and(|r| r.status().is_success());
            if healthy {
                Some(candidate)
            } else {
                None
            }
        } else {
            None
        };

        if let Some(bg_origin) = active_bg_origin {
            let next_cfg = {
                let mut config = state.host_config.write().unwrap();
                let mut next = config.clone();
                if !next.is_solo() {
                    next.last_remote_im_origin = Some(next.im_origin.clone());
                    next.workspace_mode = WorkspaceMode::Solo;
                    next.context_epoch += 1;
                }
                next.im_origin = bg_origin.clone();
                next.upsert_workspace(
                    SOLO_STORAGE_KEY,
                    WorkspaceMode::Solo,
                    &bg_origin,
                    Some(DEFAULT_SOLO_WORKSPACE_LABEL),
                    now_secs(),
                );
                *state.pending_server_switch.lock().unwrap() = None;
                *state.deep_link_error.lock().unwrap() = None;
                if let Err(msg) = write_private_json(&state.paths.host_config_path(), &next) {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
                }
                *config = next.clone();
                next
            };
            state.auth_cache.lock().unwrap().clear();
            state.pending_oauth_flows.lock().unwrap().clear();
            state.trajectory_tickets.lock().unwrap().clear();
            state.work_tickets.lock().unwrap().clear();
            state.workspace_html_tickets.lock().unwrap().clear();
            state.sidebar_events_tickets.lock().unwrap().clear();
            state.sidebar_terminal_tickets.lock().unwrap().clear();
            state.sidebar_browser.teardown_live_all();
            state.sidebar_terminal.teardown_all_async();
            state.close_and_clear_image_viewer();
            let _ = state.session_epoch_tx.send(next_cfg.context_epoch);
            let missing_session = !state
                .sessions
                .read()
                .unwrap()
                .by_origin
                .contains_key(SOLO_STORAGE_KEY);
            if missing_session {
                let _ = rebootstrap_active_solo_session(&state).await;
            }
            let daemon_session = state
                .sessions
                .read()
                .unwrap()
                .by_origin
                .get(SOLO_STORAGE_KEY)
                .cloned()
                .map(|session| ActiveDaemonSession {
                    storage_key: SOLO_STORAGE_KEY.to_string(),
                    im_origin: bg_origin,
                    session,
                });
            state.set_notification_session(daemon_session);
            state.set_solo_ready();
            if !state
                .paths
                .solo_connection_dir()
                .join(".desktop-active.json")
                .is_file()
            {
                ensure_solo_node_connected_background(state.clone());
            }
            crate::updater::on_server_switched(&state, &prev_key, SOLO_STORAGE_KEY);
            return Json(build_context_payload(&state)).into_response();
        }

        let startup_already_in_flight = state.solo_transition_lock.try_lock().is_err()
            && matches!(*state.solo_status.read().unwrap(), SoloStartupState::Starting);
        let _solo_guard = if startup_already_in_flight {
            None
        } else {
            Some(state.solo_transition_lock.lock().await)
        };
        let next_cfg = {
            let mut config = state.host_config.write().unwrap();
            let mut next = config.clone();
            if !next.is_solo() {
                next.last_remote_im_origin = Some(next.im_origin.clone());
                next.workspace_mode = WorkspaceMode::Solo;
                if next.solo_im_port == 0 {
                    next.solo_im_port = DEFAULT_SOLO_IM_PORT;
                }
                next.im_origin = next.solo_runtime_im_origin();
                next.context_epoch += 1;
            }
            let solo_origin = next.solo_runtime_im_origin();
            next.upsert_workspace(
                SOLO_STORAGE_KEY,
                WorkspaceMode::Solo,
                &solo_origin,
                Some(DEFAULT_SOLO_WORKSPACE_LABEL),
                now_secs(),
            );
            *state.pending_server_switch.lock().unwrap() = None;
            *state.deep_link_error.lock().unwrap() = None;
            if let Err(msg) = write_private_json(&state.paths.host_config_path(), &next) {
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
            }
            *config = next.clone();
            next
        };
        state.auth_cache.lock().unwrap().clear();
        state.pending_oauth_flows.lock().unwrap().clear();
        state.trajectory_tickets.lock().unwrap().clear();
        state.work_tickets.lock().unwrap().clear();
        state.workspace_html_tickets.lock().unwrap().clear();
        state.sidebar_events_tickets.lock().unwrap().clear();
        state.sidebar_terminal_tickets.lock().unwrap().clear();
        state.sidebar_browser.teardown_live_all();
        state.sidebar_terminal.teardown_all_async();
        state.close_and_clear_image_viewer();
        let _ = state.session_epoch_tx.send(next_cfg.context_epoch);
        let daemon_session = state
            .sessions
            .read()
            .unwrap()
            .by_origin
            .get(SOLO_STORAGE_KEY)
            .cloned()
            .map(|session| ActiveDaemonSession {
                storage_key: SOLO_STORAGE_KEY.to_string(),
                im_origin: next_cfg.solo_runtime_im_origin(),
                session,
            });
        state.set_notification_session(daemon_session);
        *state.solo_status.write().unwrap() = SoloStartupState::Starting;
        if !startup_already_in_flight {
            state.begin_solo_startup_progress(SoloStartupPhase::PreparingRuntime);
        }
        let _ = write_host_state_snapshot(&state);
        drop(_solo_guard);
        if state.is_seed_ready() && !startup_already_in_flight {
            spawn_solo_workspace_startup(state.clone());
        }
        crate::updater::on_server_switched(&state, &prev_key, SOLO_STORAGE_KEY);
        return Json(build_context_payload(&state)).into_response();
    }

    let Some(ref raw_origin) = body.im_origin else {
        return json_error(StatusCode::BAD_REQUEST, "IM server URL cannot be empty");
    };
    // Validate target remote URL before interrupting any running workspace.
    let normalized_target = match normalize_im_origin(raw_origin) {
        Ok(norm) => norm,
        Err(msg) => return json_error(StatusCode::BAD_REQUEST, msg),
    };

    let (was_solo, prev_key, keep_solo_alive, keep_prev_remote_alive) = {
        let cfg = state.host_config.read().unwrap();
        let key = cfg.storage_key();
        let solo_ready_and_initialized = state.is_solo_ready()
            && (state.is_solo_process_running() || state.paths.solo_im_db_path().is_file());
        (
            cfg.is_solo(),
            key.clone(),
            cfg.workspace_keep_alive(SOLO_STORAGE_KEY) && solo_ready_and_initialized,
            cfg.workspace_keep_alive(&key),
        )
    };

    let _solo_guard = if was_solo && !keep_solo_alive {
        // R2-R2: Cancel any in-flight Solo `/health` or `local-admin connect` wait before acquiring `solo_transition_lock`.
        if let Some(tx) = state.solo_start_cancel.lock().unwrap().as_ref() {
            let _ = tx.send(true);
        }
        let guard = state.solo_transition_lock.lock().await;
        let solo_stop = stop_solo_node_only(&state).await;
        solo_stop.log_if_not_stopped(&state.paths, "switch_from_solo", SOLO_STORAGE_KEY);
        stop_active_solo_im(&state).await;
        if let Err(err) = disable_tailscale_serve_for_solo(&state).await {
            append_host_log(
                Some(&state.paths),
                "WARN",
                &format!("disable_tailscale_serve_for_solo failed during server switch: {err}"),
            );
        }
        Some(guard)
    } else {
        if !was_solo && state.host_config.read().unwrap().origin_for_key(&prev_key) != normalized_target && !keep_prev_remote_alive {
            let outcome = stop_managed_node_for_storage_key_async(&state, &prev_key).await;
            outcome.log_if_not_stopped(&state.paths, "switch_remote", &prev_key);
        }
        None
    };

    match apply_server_switch(&state, &normalized_target) {
        Ok(cfg) => {
            if _solo_guard.is_some() {
                state.set_solo_ready();
            } else {
                let _ = write_host_state_snapshot(&state);
            }
            drop(_solo_guard);
            crate::updater::on_server_switched(&state, &prev_key, &cfg.storage_key());
            Json(build_context_payload(&state)).into_response()
        }
        Err(msg) => json_error(StatusCode::BAD_REQUEST, msg),
    }
}

pub(super) async fn handle_dismiss_pending_server(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    *state.pending_server_switch.lock().unwrap() = None;
    *state.deep_link_error.lock().unwrap() = None;
    Json(json!({ "ok": true })).into_response()
}
