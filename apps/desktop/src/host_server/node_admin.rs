use super::identity::{local_node_caller, authenticate_local_session_caller};
use super::local_bridge::{
    apply_desktop_autostart_flag, delete_acp_worker_local_bridge, desktop_active_file_for_config,
    inspect_local_bridge, is_bridge_fallback_code, probe_acp_worker_local_bridge,
    refresh_workers_local_bridge, resolve_workspace_config_path, upsert_acp_worker_local_bridge,
    LocalBridgeCallOutcome,
};
use super::startup::require_seed_ready;
use super::*;

impl IntoResponse for LocalAdminResult {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        (status, Json(self.body)).into_response()
    }
}

pub(super) async fn local_admin_task(
    operation: impl FnOnce() -> Result<LocalAdminResult, String> + Send + 'static,
) -> Result<LocalAdminResult, Response> {
    let result = tokio::task::spawn_blocking(operation)
        .await
        .map_err(|err| json_error(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()))?;
    result.map_err(|err| json_error(StatusCode::INTERNAL_SERVER_ERROR, err))
}

pub(super) async fn invoke_local_admin(
    state: Arc<HostSharedState>,
    subcommand: LocalAdminCommand,
    owner_id: String,
    log_query: Option<String>,
    stdin_payload: Option<Value>,
) -> Result<LocalAdminResult, Response> {
    require_seed_ready(&state)?;
    let (storage_key, runtime_origin) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin())
    };
    local_admin_task(move || {
        let bundle = resolve_active_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())?;
        run_local_admin_sync(
            &state.paths,
            &bundle,
            &runtime_origin,
            subcommand,
            Some(&owner_id),
            log_query.as_deref(),
            stdin_payload.as_ref(),
            Some(&storage_key),
        )
    })
    .await
}

fn parse_optional_bool_query(name: &str, raw: Option<&str>) -> Result<Option<bool>, Response> {
    let Some(val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match val.to_ascii_lowercase().as_str() {
        "1" | "true" => Ok(Some(true)),
        "0" | "false" => Ok(Some(false)),
        _ => Err(json_error(
            StatusCode::BAD_REQUEST,
            format!("Invalid boolean query parameter: {name}"),
        )),
    }
}

pub(super) async fn handle_local_inspect(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::LocalInspectQuery>,
) -> Result<Response, Response> {
    let (storage_key, runtime_origin, epoch, caller) =
        authenticate_local_session_caller(&state, &headers).await?;
    let owner_id = caller.owner_id;
    let log_query = query.log_query;
    let inspect_options = crate::local_node::LocalInspectOptions {
        include_logs: parse_optional_bool_query("include_logs", query.include_logs.as_deref())?,
        include_browser: parse_optional_bool_query("include_browser", query.include_browser.as_deref())?,
        probe_chrome: parse_optional_bool_query("probe_chrome", query.probe_chrome.as_deref())?,
        include_workers: parse_optional_bool_query("include_workers", query.include_workers.as_deref())?,
    };

    // Fast-path: query the running daemon directly over LocalNodeBridge (0 child processes on 10s polls).
    if state.host_config.read().unwrap().context_epoch != epoch {
        return Ok(LocalAdminResult {
            status: StatusCode::CONFLICT.as_u16(),
            ok: false,
            body: json!({ "detail": "当前团队已切换" }),
        }
        .into_response());
    }
    if let Some(config_path) = resolve_workspace_config_path(&state.paths, &storage_key) {
        let desktop_active = desktop_active_file_for_config(&config_path)
            .is_some_and(|path| path.is_file());
        if config_path.is_file() && desktop_active {
            let endpoint = local_node_bridge_endpoint(&config_path);
            if let LocalBridgeCallOutcome::Ok(mut inspect_body) = inspect_local_bridge(
                &endpoint,
                &owner_id,
                log_query.as_deref(),
                inspect_options,
                Duration::from_secs(3),
            )
            .await
            {
                if LocalAdminCommand::Inspect.valid_output(&inspect_body) {
                    if state.host_config.read().unwrap().context_epoch != epoch {
                        return Ok(LocalAdminResult {
                            status: StatusCode::CONFLICT.as_u16(),
                            ok: false,
                            body: json!({ "detail": "当前团队已切换" }),
                        }
                        .into_response());
                    }
                    apply_desktop_autostart_flag(&state.paths, &config_path, &mut inspect_body);
                    return Ok(LocalAdminResult {
                        status: StatusCode::OK.as_u16(),
                        ok: true,
                        body: inspect_body,
                    }
                    .into_response());
                }
            }
        }
    }

    let result = local_admin_task(move || {
        if state.host_config.read().unwrap().context_epoch != epoch {
            return Ok(LocalAdminResult {
                status: StatusCode::CONFLICT.as_u16(),
                ok: false,
                body: json!({ "detail": "当前团队已切换" }),
            });
        }
        let bundle =
            resolve_active_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())?;
        let out = crate::local_node::run_local_admin_inspect_sync(
            &state.paths,
            &bundle,
            &runtime_origin,
            Some(&owner_id),
            log_query.as_deref(),
            inspect_options,
            Some(&storage_key),
        )?;
        if state.host_config.read().unwrap().context_epoch != epoch {
            return Ok(LocalAdminResult {
                status: StatusCode::CONFLICT.as_u16(),
                ok: false,
                body: json!({ "detail": "当前团队已切换" }),
            });
        }
        Ok(out)
    })
    .await
    .into_response();
    if result.status().is_success() {
        return Ok(result);
    }
    // Older CLI bundles may echo configuration excerpts to stderr before verifying the owner.
    Err((result.status(), Json(json!({
        "code": "local_inspect_failed",
        "detail": "Could not read this computer’s local status."
    }))).into_response())
}

#[derive(Deserialize)]
pub(super) struct ProbeWorkersBody {
    extra_path: Option<String>,
    path: Option<String>,
}

pub(super) async fn handle_local_probe_workers(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<ProbeWorkersBody>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    let candidate = body.extra_path.or(body.path);
    invoke_local_admin(
        state,
        LocalAdminCommand::ProbeWorkers,
        caller.owner_id,
        None,
        Some(json!({ "path": candidate })),
    )
    .await
}

fn workers_from_bridge_result(res: &Value) -> Option<Value> {
    if let Some(workers) = res.get("workers").filter(|v| v.is_array()) {
        return Some(workers.clone());
    }
    let catalog = res.get("worker_runtimes")?.as_array()?;
    let projected: Vec<Value> = catalog
        .iter()
        .map(|item| {
            let mut next = item.clone();
            if let Some(obj) = next.as_object_mut() {
                obj.remove("enabled");
            }
            next
        })
        .collect();
    Some(Value::Array(projected))
}

pub(super) async fn handle_local_refresh_workers(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    _input: Option<Json<EmptyUpdaterBody>>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    require_seed_ready(&state)?;
    let storage_key = state.host_config.read().unwrap().storage_key();
    if let Some(config_path) = resolve_workspace_config_path(&state.paths, &storage_key) {
        if config_path.is_file() {
            let endpoint = local_node_bridge_endpoint(&config_path);
            match refresh_workers_local_bridge(&endpoint, &caller.owner_id, Duration::from_secs(20)).await {
                LocalBridgeCallOutcome::Ok(res) => {
                    let workers = workers_from_bridge_result(&res).unwrap_or_else(|| json!([]));
                    let body = json!({
                        "worker_runtimes": res["worker_runtimes"],
                        "workers": workers,
                        "delegated_to_daemon": true,
                    });
                    if LocalAdminCommand::RefreshWorkers.valid_output(&body) {
                        return Ok(LocalAdminResult { status: StatusCode::OK.as_u16(), ok: true, body });
                    }
                    return Err(json_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Invalid local-bridge refresh-workers response",
                    ));
                }
                LocalBridgeCallOutcome::Error { code, .. } if is_bridge_fallback_code(&code) => {}
                LocalBridgeCallOutcome::Error { status, code, message } => {
                    return Ok(LocalAdminResult { status, ok: false, body: json!({ "code": code, "detail": message }) });
                }
                LocalBridgeCallOutcome::Timeout => {
                    return Ok(LocalAdminResult {
                        status: StatusCode::GATEWAY_TIMEOUT.as_u16(),
                        ok: false,
                        body: json!({ "code": "local_node_bridge_timeout", "detail": "本机节点刷新执行引擎超时，请稍后重试" }),
                    });
                }
                LocalBridgeCallOutcome::ReceiptLost | LocalBridgeCallOutcome::Unreachable => {}
            }
        }
    }
    invoke_local_admin(state, LocalAdminCommand::RefreshWorkers, caller.owner_id, None, None).await
}

pub(super) async fn handle_local_probe_acp_worker(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    require_seed_ready(&state)?;
    if !LocalAdminCommand::AcpWorkerProbe.valid_input(&body) {
        return Err(json_error(StatusCode::INTERNAL_SERVER_ERROR, "Invalid local-admin AcpWorkerProbe request".to_string()));
    }
    let storage_key = state.host_config.read().unwrap().storage_key();
    if let Some(config_path) = resolve_workspace_config_path(&state.paths, &storage_key) {
        if config_path.is_file() {
            let endpoint = local_node_bridge_endpoint(&config_path);
            match probe_acp_worker_local_bridge(&endpoint, &caller.owner_id, &body, Duration::from_secs(40)).await {
                LocalBridgeCallOutcome::Ok(res) => {
                    let out = json!({ "probe": res["probe"], "delegated_to_daemon": true });
                    if LocalAdminCommand::AcpWorkerProbe.valid_output(&out) {
                        return Ok(LocalAdminResult { status: StatusCode::OK.as_u16(), ok: true, body: out });
                    }
                }
                LocalBridgeCallOutcome::Error { code, .. } if is_bridge_fallback_code(&code) => {}
                LocalBridgeCallOutcome::Error { status, code, message } => {
                    return Ok(LocalAdminResult { status, ok: false, body: json!({ "code": code, "detail": message }) });
                }
                LocalBridgeCallOutcome::Timeout => {
                    return Ok(LocalAdminResult {
                        status: StatusCode::GATEWAY_TIMEOUT.as_u16(),
                        ok: false,
                        body: json!({ "code": "acp_worker_bridge_timeout", "detail": "本机节点探测自定义 ACP 引擎超时，请稍后重试" }),
                    });
                }
                LocalBridgeCallOutcome::ReceiptLost | LocalBridgeCallOutcome::Unreachable => {}
            }
        }
    }
    invoke_local_admin(state, LocalAdminCommand::AcpWorkerProbe, caller.owner_id, None, Some(body)).await
}

pub(super) async fn handle_local_upsert_acp_worker(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    require_seed_ready(&state)?;
    if !LocalAdminCommand::AcpWorkerUpsert.valid_input(&body) {
        return Err(json_error(StatusCode::INTERNAL_SERVER_ERROR, "Invalid local-admin AcpWorkerUpsert request".to_string()));
    }
    let storage_key = state.host_config.read().unwrap().storage_key();
    if let Some(config_path) = resolve_workspace_config_path(&state.paths, &storage_key) {
        if config_path.is_file() {
            let endpoint = local_node_bridge_endpoint(&config_path);
            match upsert_acp_worker_local_bridge(&endpoint, &caller.owner_id, &body, Duration::from_secs(40)).await {
                LocalBridgeCallOutcome::Ok(res) => {
                    // Never replay a committed mutation through CLI when an older daemon omits `workers`.
                    let workers = workers_from_bridge_result(&res).unwrap_or_else(|| json!([]));
                    let out = json!({
                        "worker_runtimes": res["worker_runtimes"],
                        "workers": workers,
                        "catalog_item": res["catalog_item"],
                        "delegated_to_daemon": true,
                    });
                    if LocalAdminCommand::AcpWorkerUpsert.valid_output(&out) {
                        return Ok(LocalAdminResult { status: StatusCode::OK.as_u16(), ok: true, body: out });
                    }
                    return Err(json_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Invalid local-bridge acp-worker-upsert response",
                    ));
                }
                LocalBridgeCallOutcome::Error { code, .. } if is_bridge_fallback_code(&code) => {}
                LocalBridgeCallOutcome::Error { status, code, message } => {
                    return Ok(LocalAdminResult { status, ok: false, body: json!({ "code": code, "detail": message }) });
                }
                LocalBridgeCallOutcome::Timeout => {
                    return Ok(LocalAdminResult {
                        status: StatusCode::GATEWAY_TIMEOUT.as_u16(),
                        ok: false,
                        body: json!({ "code": "acp_worker_bridge_timeout", "detail": "本机节点保存并探测自定义 ACP 引擎超时，请稍后重试" }),
                    });
                }
                LocalBridgeCallOutcome::ReceiptLost => {
                    return Ok(LocalAdminResult {
                        status: StatusCode::SERVICE_UNAVAILABLE.as_u16(),
                        ok: false,
                        body: json!({
                            "code": "acp_worker_bridge_receipt_lost",
                            "detail": "本机节点保存自定义 ACP 引擎回执中断，未能确认是否已生效，未重复写入，请刷新状态后确认或重试",
                        }),
                    });
                }
                LocalBridgeCallOutcome::Unreachable => {}
            }
        }
    }
    invoke_local_admin(state, LocalAdminCommand::AcpWorkerUpsert, caller.owner_id, None, Some(body)).await
}

pub(super) async fn handle_local_delete_acp_worker(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    require_seed_ready(&state)?;
    if !LocalAdminCommand::AcpWorkerDelete.valid_input(&body) {
        return Err(json_error(StatusCode::INTERNAL_SERVER_ERROR, "Invalid local-admin AcpWorkerDelete request".to_string()));
    }
    let storage_key = state.host_config.read().unwrap().storage_key();
    if let Some(config_path) = resolve_workspace_config_path(&state.paths, &storage_key) {
        if config_path.is_file() {
            let endpoint = local_node_bridge_endpoint(&config_path);
            match delete_acp_worker_local_bridge(&endpoint, &caller.owner_id, &body, Duration::from_secs(10)).await {
                LocalBridgeCallOutcome::Ok(res) => {
                    // Never replay a committed delete through CLI when an older daemon omits `workers`.
                    let workers = workers_from_bridge_result(&res).unwrap_or_else(|| json!([]));
                    let out = json!({
                        "worker_runtimes": res["worker_runtimes"],
                        "workers": workers,
                        "delegated_to_daemon": true,
                    });
                    if LocalAdminCommand::AcpWorkerDelete.valid_output(&out) {
                        return Ok(LocalAdminResult { status: StatusCode::OK.as_u16(), ok: true, body: out });
                    }
                    return Err(json_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Invalid local-bridge acp-worker-delete response",
                    ));
                }
                LocalBridgeCallOutcome::Error { code, .. } if is_bridge_fallback_code(&code) => {}
                LocalBridgeCallOutcome::Error { status, code, message } => {
                    return Ok(LocalAdminResult { status, ok: false, body: json!({ "code": code, "detail": message }) });
                }
                LocalBridgeCallOutcome::Timeout => {
                    return Ok(LocalAdminResult {
                        status: StatusCode::GATEWAY_TIMEOUT.as_u16(),
                        ok: false,
                        body: json!({ "code": "acp_worker_bridge_timeout", "detail": "本机节点删除自定义 ACP 引擎超时，请稍后重试" }),
                    });
                }
                LocalBridgeCallOutcome::ReceiptLost => {
                    return Ok(LocalAdminResult {
                        status: StatusCode::SERVICE_UNAVAILABLE.as_u16(),
                        ok: false,
                        body: json!({
                            "code": "acp_worker_bridge_receipt_lost",
                            "detail": "本机节点删除自定义 ACP 引擎回执中断，未能确认是否已生效，未重复修改配置，请刷新状态后确认或重试",
                        }),
                    });
                }
                LocalBridgeCallOutcome::Unreachable => {}
            }
        }
    }
    invoke_local_admin(state, LocalAdminCommand::AcpWorkerDelete, caller.owner_id, None, Some(body)).await
}

pub(super) async fn handle_local_browser(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    invoke_local_admin(state, LocalAdminCommand::Browser, caller.owner_id, None, Some(body)).await
}
