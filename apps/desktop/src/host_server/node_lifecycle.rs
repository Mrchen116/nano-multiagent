use super::identity::local_node_caller;
use super::local_bridge::{
    apply_desktop_autostart_flag, desktop_active_file_for_config, inspect_local_bridge,
    is_bridge_fallback_code, resolve_workspace_config_path, runtime_settings_converged,
    update_runtime_settings_local_bridge, LocalBridgeCallOutcome,
};
use super::node_admin::local_admin_task;
use super::*;

#[must_use]
pub(crate) async fn stop_managed_node_for_storage_key_async(
    state: &HostSharedState,
    storage_key: &str,
) -> StopManagedNodeOutcome {
    let owner_hint = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(storage_key)
        .map(|s| s.owner_id.clone());
    let runtime_origin_hint = if storage_key == SOLO_STORAGE_KEY {
        state.active_solo_runtime_origin()
    } else {
        state.host_config.read().unwrap().origin_for_key(storage_key)
    };
    let paths = state.paths.clone();
    let dev = state.dev_repo_root.clone();
    let lock = state.node_lifecycle_lock(storage_key);
    let key = storage_key.to_string();
    match tokio::task::spawn_blocking(move || {
        stop_managed_node_for_storage_key(
            &paths,
            dev.as_deref(),
            &lock,
            &key,
            Some(&runtime_origin_hint),
            owner_hint.as_deref(),
        )
    })
    .await
    {
        Ok(outcome) => outcome,
        Err(err) => StopManagedNodeOutcome::Failed {
            status: 500,
            code: "node_stop_failed".to_string(),
            message: format!("Failed joining local-admin stop task: {err}"),
        },
    }
}

#[must_use]
pub(crate) async fn stop_solo_node_only(state: &HostSharedState) -> StopManagedNodeOutcome {
    stop_managed_node_for_storage_key_async(state, SOLO_STORAGE_KEY).await
}

/// Re-verify under `node_lifecycle_lock` whether `storage_key` is still eligible for supervision/startup.
/// Returns `Some((runtime_origin, is_foreground, current_owner))` only when Desktop is not shutting down,
/// `storage_key` is still the active foreground workspace or has `keep_alive_in_background == true`,
/// Solo readiness gates pass (for Solo), and the session/config owner still matches `expected_owner`.
pub(crate) fn should_supervise_workspace_now(
    state: &HostSharedState,
    storage_key: &str,
    expected_owner: Option<&str>,
    require_session_owner: bool,
) -> Option<(String, bool, String)> {
    if state.shutdown_tx.lock().unwrap().is_none() || !state.is_seed_ready() {
        return None;
    }
    let cfg = state.host_config.read().unwrap().clone();
    let active_key = cfg.storage_key();
    let is_foreground = active_key == storage_key;
    let keep_alive = cfg
        .saved_workspaces
        .iter()
        .find(|ws| ws.storage_key == storage_key)
        .is_some_and(|ws| ws.keep_alive_in_background);
    if !is_foreground && !keep_alive {
        return None;
    }
    if storage_key == SOLO_STORAGE_KEY
        && (!state.is_solo_ready()
            || !state.is_solo_process_running()
            || state.is_solo_update_paused())
    {
        return None;
    }
    let session_owner = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(storage_key)
        .map(|s| s.owner_id.clone());
    let resolved_owner = if require_session_owner {
        session_owner?
    } else {
        session_owner.or_else(|| {
            state
                .paths
                .connection_config_path(storage_key)
                .ok()
                .and_then(|p| fs::read_to_string(p).ok())
                .and_then(|raw| crate::updater::parse_node_owner_id_from_config(&raw))
        })?
    };
    if let Some(expected) = expected_owner {
        if resolved_owner != expected {
            return None;
        }
    }
    let runtime_origin = if storage_key == SOLO_STORAGE_KEY {
        state.active_solo_runtime_origin()
    } else {
        cfg.origin_for_key(storage_key)
    };
    Some((runtime_origin, is_foreground, resolved_owner))
}

pub(super) fn start_background_remote_node_if_managed(state: Arc<HostSharedState>, storage_key: String) {
    if !state.is_seed_ready() || storage_key == SOLO_STORAGE_KEY {
        return;
    }
    let owner_opt = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(&storage_key)
        .map(|s| s.owner_id.clone())
        .or_else(|| {
            state
                .paths
                .connection_config_path(&storage_key)
                .ok()
                .and_then(|p| fs::read_to_string(p).ok())
                .and_then(|raw| crate::updater::parse_node_owner_id_from_config(&raw))
        });
    let Some(owner_id) = owner_opt else {
        return;
    };
    std::thread::spawn(move || {
        let Ok(active_path) = state.paths.desktop_active_path(&storage_key) else {
            return;
        };
        let lock = state.node_lifecycle_lock(&storage_key);
        let _guard = lock.lock().unwrap();
        // Re-check live keep_alive/foreground/owner/shutdown state under the lifecycle lock
        // so disabling background keep-alive or removing the workspace can never be undone.
        let Some((origin, _, live_owner)) =
            should_supervise_workspace_now(&state, &storage_key, Some(&owner_id), false)
        else {
            return;
        };
        let Ok(active_raw) = fs::read_to_string(&active_path) else {
            return;
        };
        if serde_json::from_str::<Value>(&active_raw)
            .ok()
            .and_then(|v| v["user_stopped"].as_bool())
            == Some(true)
        {
            return;
        }
        let Ok(bundle) =
            resolve_active_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())
        else {
            return;
        };
        let _ = run_local_admin_sync(
            &state.paths,
            &bundle,
            &origin,
            LocalAdminCommand::Lifecycle,
            Some(&live_owner),
            None,
            Some(&json!({ "action": "start" })),
            Some(&storage_key),
        );
    });
}

pub(crate) fn register_login(state: &HostSharedState, enabled: bool) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    set_desktop_login_autostart(&state.paths, &exe, enabled)
        .map_err(|e| format!("系统登录自启设置失败，请检查系统登录项后重试 ({e})"))
}

// Serialize this pair of writes with node lifecycle operations. Authorize the
// owner before touching the per-user login item, including on rollback.
pub(crate) fn set_managed_login(
    state: &HostSharedState,
    bundle: &ActiveBundlePaths,
    storage_key: &str,
    runtime_origin: &str,
    owner: &str,
    requested: Option<bool>,
) -> Result<LocalAdminResult, String> {
    let paths = &state.paths;
    let inspect = match run_local_admin_sync(
        paths,
        bundle,
        runtime_origin,
        LocalAdminCommand::Supervise,
        Some(owner),
        None,
        None,
        Some(storage_key),
    ) {
        Ok(res) => res,
        Err(err) => {
            state
                .ui_bridge
                .login_autostart_changed(get_desktop_login_autostart(paths));
            return Err(err);
        }
    };
    if !inspect.ok {
        state
            .ui_bridge
            .login_autostart_changed(get_desktop_login_autostart(paths));
        return Ok(inspect);
    }
    match inspect.body["ownership"].as_str() {
        Some("managed_online" | "managed_stopped") => {}
        ownership => {
            state.ui_bridge.login_autostart_changed(get_desktop_login_autostart(paths));
            let (status, code, detail) = if ownership == Some("foreign_owner") {
                (403, "foreign_owner", "请使用本机节点所属账号更新登录自启")
            } else {
                (409, "not_managed", "请先连接本机节点")
            };
            return Ok(LocalAdminResult {
                status,
                ok: false,
                body: json!({ "code": code, "detail": detail }),
            });
        }
    }
    let effective = inspect.body["autostart"] == true;
    let enabled = requested.unwrap_or(!effective);
    let previous = get_desktop_login_autostart(paths);
    if let Err(error) = register_login(state, enabled) {
        state
            .ui_bridge
            .login_autostart_changed(get_desktop_login_autostart(paths));
        return Err(error);
    }
    let action = if enabled {
        "autostart-on"
    } else {
        "autostart-off"
    };
    let result = run_local_admin_sync(
        paths,
        bundle,
        runtime_origin,
        LocalAdminCommand::Lifecycle,
        Some(owner),
        None,
        Some(&json!({ "action": action })),
        Some(storage_key),
    );
    if !matches!(&result, Ok(out) if out.ok) {
        let rollback = register_login(state, previous);
        state
            .ui_bridge
            .login_autostart_changed(get_desktop_login_autostart(paths));
        rollback?;
    } else {
        state.ui_bridge.login_autostart_changed(enabled);
    }
    result
}

// Lifecycle, connect and configuration must select their bundle under the same per-workspace lock.
pub(super) async fn change_local_node(
    state: Arc<HostSharedState>,
    operation: impl FnOnce(&HostSharedState, &ActiveBundlePaths, &str, &str) -> Result<LocalAdminResult, String>
        + Send + 'static,
) -> Result<LocalAdminResult, Response> {
    let storage_key = state.host_config.read().unwrap().storage_key();
    local_admin_task(move || {
        let lock = state.node_lifecycle_lock(&storage_key);
        let _guard = lock.lock().unwrap();
        let runtime_origin = {
            let cfg = state.host_config.read().unwrap();
            if cfg.storage_key()!=storage_key { return Err("当前团队已切换".into()); }
            cfg.runtime_im_origin()
        };
        let bundle = resolve_active_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())?;
        operation(&state, &bundle, &storage_key, &runtime_origin)
    })
    .await
}

#[derive(Deserialize)]
pub(super) struct ConnectBody {
    confirm_transfer: Option<bool>,
}

pub(super) async fn handle_local_connect(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<ConnectBody>,
) -> Result<LocalAdminResult, Response> {
    let (access_token, caller) = local_node_caller(&state, &headers).await?;
    let confirm = body.confirm_transfer.unwrap_or(false);
    let owner_id = caller.owner_id;

    let mut out = change_local_node(state, move |state, bundle, storage_key, runtime_origin| {
        let active_meta = json!({
            "version": bundle.version,
            "sha256": bundle.sha256,
            "version_root": bundle.version_root.to_string_lossy(),
            "ui_root": bundle.version_root.join("ui").to_string_lossy(),
        });
        let connect_out = run_local_admin_sync(
            &state.paths,
            bundle,
            runtime_origin,
            LocalAdminCommand::Connect,
            Some(&owner_id),
            None,
            Some(&json!({
                "access_token": access_token,
                "confirm_transfer": confirm,
                "active_metadata": active_meta,
            })),
            Some(storage_key),
        )?;
        if connect_out.ok {
            state.clear_node_supervision_error(storage_key);
            let desired_autostart = connect_out.body["autostart"].as_bool().unwrap_or(true);
            let registered = register_login(state, desired_autostart);
            state.ui_bridge.login_autostart_changed(get_desktop_login_autostart(&state.paths));
            registered.map_err(|error| format!("本机节点已连接。{error}"))?;
        }
        Ok(connect_out)
    })
    .await?;
    if out.ok {
        if let Some(obj) = out.body.as_object_mut() {
            obj.insert("ownership".to_string(), json!("managed_online"));
        }
    }
    Ok(out)
}

#[derive(Deserialize)]
pub(super) struct LifecycleBody {
    action: String,
    enabled: Option<bool>,
}

pub(super) async fn handle_local_lifecycle(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<LifecycleBody>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;

    let owner_id = caller.owner_id;

    change_local_node(state, move |state, bundle, storage_key, runtime_origin| {
        let out = if body.action == "autostart" {
            set_managed_login(
                state,
                bundle,
                storage_key,
                runtime_origin,
                &owner_id,
                Some(body.enabled.unwrap_or(true)),
            )?
        } else {
            if !matches!(body.action.as_str(), "start" | "stop" | "restart") {
                return Ok(LocalAdminResult { status: 400, ok: false, body: json!({ "code": "invalid_action", "detail": "Unsupported lifecycle action" }) });
            }
            run_local_admin_sync(
                &state.paths,
                bundle,
                runtime_origin,
                LocalAdminCommand::Lifecycle,
                Some(&owner_id),
                None,
                Some(&json!({ "action": body.action })),
                Some(storage_key),
            )?
        };
        if !out.ok {
            if out.body["code"].as_str() == Some("gateway_config_mismatch") {
                state.set_node_supervision_error(
                    storage_key,
                    LocalNodeSupervisionError {
                        code: "gateway_config_mismatch".to_string(),
                        message: out.body["detail"]
                            .as_str()
                            .unwrap_or("Gateway state belongs to another config; refusing to signal it")
                            .to_string(),
                        config_path: out.body["config_path"].as_str().map(str::to_string),
                    },
                );
            }
            return Ok(out);
        }
        if matches!(body.action.as_str(), "start" | "restart" | "stop") {
            state.clear_node_supervision_error(storage_key);
        }
        run_local_admin_sync(
            &state.paths,
            bundle,
            runtime_origin,
            LocalAdminCommand::Inspect,
            Some(&owner_id),
            None,
            None,
            Some(storage_key),
        )
    })
    .await
}

pub(super) async fn handle_local_config(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    let owner_id = caller.owner_id;
    let runtime_handle = tokio::runtime::Handle::current();

    change_local_node(state, move |state, bundle, storage_key, runtime_origin| {
        let has_configurable_field = body.get("worker_runtime").is_some()
            || body.get("worker_runtimes").is_some()
            || body.get("proxy").is_some()
            || body.get("tool_approval_model").is_some()
            || body.get("environment").is_some();
        if !LocalAdminCommand::Config.valid_input(&body) || !has_configurable_field {
            return Err("Invalid local-admin Config request".into());
        }

        // Fast-path: when proxy is omitted and a runtime/guardrail patch is present (without legacy
        // single-value `worker_runtime` alone), try hot-applying directly over LocalNodeBridge.
        let legacy_single_runtime_only =
            body.get("worker_runtime").is_some() && body.get("worker_runtimes").is_none();
        let eligible_fast_path = body.get("proxy").is_none()
            && !legacy_single_runtime_only
            && (body.get("worker_runtimes").is_some() || body.get("tool_approval_model").is_some());
        if eligible_fast_path {
            if let Some(config_path) = resolve_workspace_config_path(&state.paths, storage_key) {
                let desktop_active = desktop_active_file_for_config(&config_path)
                    .is_some_and(|path| path.is_file());
                if config_path.is_file() && desktop_active {
                    let endpoint = local_node_bridge_endpoint(&config_path);
                    let outcome = runtime_handle.block_on(update_runtime_settings_local_bridge(
                        &endpoint,
                        &owner_id,
                        body.get("worker_runtimes").cloned(),
                        body.get("tool_approval_model").cloned(),
                        body.get("environment").cloned(),
                        Duration::from_secs(20),
                    ));
                    match outcome {
                        LocalBridgeCallOutcome::Ok(_) => {
                            if let LocalBridgeCallOutcome::Ok(mut inspect_body) = runtime_handle
                                .block_on(inspect_local_bridge(
                                    &endpoint,
                                    &owner_id,
                                    None,
                                    crate::local_node::LocalInspectOptions::default(),
                                    Duration::from_secs(5),
                                ))
                            {
                                if LocalAdminCommand::Inspect.valid_output(&inspect_body) {
                                    apply_desktop_autostart_flag(&state.paths, &config_path, &mut inspect_body);
                                    inspect_body["restarted"] = json!(false);
                                    return Ok::<_, String>(LocalAdminResult {
                                        status: StatusCode::OK.as_u16(),
                                        ok: true,
                                        body: inspect_body,
                                    });
                                }
                            }
                            // Hot-apply succeeded; fall back to CLI inspect only if bridge inspect did not validate.
                            let mut inspect_res = run_local_admin_sync(
                                &state.paths,
                                bundle,
                                runtime_origin,
                                LocalAdminCommand::Inspect,
                                Some(&owner_id),
                                None,
                                None,
                                Some(storage_key),
                            )?;
                            if inspect_res.ok {
                                inspect_res.body["restarted"] = json!(false);
                            }
                            return Ok(inspect_res);
                        }
                        LocalBridgeCallOutcome::Error { code, .. }
                            if code == "restart_required" || is_bridge_fallback_code(&code) =>
                        {
                            // Fall through to CLI config + restart gate below.
                        }
                        LocalBridgeCallOutcome::Error {
                            status,
                            code,
                            message,
                        } => {
                            return Ok(LocalAdminResult {
                                status,
                                ok: false,
                                body: json!({ "code": code, "detail": message }),
                            });
                        }
                        LocalBridgeCallOutcome::Timeout => {
                            return Ok(LocalAdminResult {
                                status: StatusCode::GATEWAY_TIMEOUT.as_u16(),
                                ok: false,
                                body: json!({
                                    "code": "runtime_settings_bridge_timeout",
                                    "detail": "本机节点热更新设置超时，未重启本机服务，请稍候刷新状态或重试",
                                }),
                            });
                        }
                        LocalBridgeCallOutcome::ReceiptLost => {
                            if let LocalBridgeCallOutcome::Ok(mut inspect_body) = runtime_handle
                                .block_on(inspect_local_bridge(
                                    &endpoint,
                                    &owner_id,
                                    None,
                                    crate::local_node::LocalInspectOptions::default(),
                                    Duration::from_secs(5),
                                ))
                            {
                                if LocalAdminCommand::Inspect.valid_output(&inspect_body)
                                    && runtime_settings_converged(&body, &inspect_body)
                                {
                                    apply_desktop_autostart_flag(
                                        &state.paths,
                                        &config_path,
                                        &mut inspect_body,
                                    );
                                    inspect_body["restarted"] = json!(false);
                                    return Ok::<_, String>(LocalAdminResult {
                                        status: StatusCode::OK.as_u16(),
                                        ok: true,
                                        body: inspect_body,
                                    });
                                }
                            }
                            return Ok(LocalAdminResult {
                                status: StatusCode::SERVICE_UNAVAILABLE.as_u16(),
                                ok: false,
                                body: json!({
                                    "code": "runtime_settings_bridge_receipt_lost",
                                    "detail": "本机节点热更新回执中断，未能确认设置是否已生效，未重启本机服务，请刷新状态后确认或重试",
                                }),
                            });
                        }
                        LocalBridgeCallOutcome::Unreachable => {
                            // Node stopped or bridge unavailable; fall through to CLI config path below.
                        }
                    }
                }
            }
        }

        let cfg_res = run_local_admin_sync(
            &state.paths,
            bundle,
            runtime_origin,
            LocalAdminCommand::Config,
            Some(&owner_id),
            None,
            Some(&body),
            Some(storage_key),
        )?;
        if !cfg_res.ok {
            return Ok::<_, String>(cfg_res);
        }
        let mut inspect_res = run_local_admin_sync(
            &state.paths,
            bundle,
            runtime_origin,
            LocalAdminCommand::Inspect,
            Some(&owner_id),
            None,
            None,
            Some(storage_key),
        )?;
        if inspect_res.ok {
            inspect_res.body["restarted"] = cfg_res.body["restarted"].clone();
        }
        Ok(inspect_res)
    })
    .await
}

impl HostSharedState {
    pub fn node_lifecycle_lock(&self, storage_key: &str) -> Arc<Mutex<()>> {
        let key = if storage_key == SOLO_STORAGE_KEY {
            SOLO_STORAGE_KEY.to_string()
        } else {
            normalize_im_origin(storage_key).unwrap_or_else(|_| storage_key.to_string())
        };
        let mut map = self.node_lifecycle_locks.lock().unwrap();
        map.entry(key)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }
}
