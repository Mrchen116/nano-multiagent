use super::identity::{local_node_caller, authenticate_local_session_caller};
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

pub(super) async fn handle_local_inspect(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::LocalInspectQuery>,
) -> Result<Response, Response> {
    let (storage_key, runtime_origin, epoch, caller) =
        authenticate_local_session_caller(&state, &headers).await?;
    let owner_id = caller.owner_id;
    let log_query = query.log_query;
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
        let out = run_local_admin_sync(
            &state.paths,
            &bundle,
            &runtime_origin,
            LocalAdminCommand::Inspect,
            Some(&owner_id),
            log_query.as_deref(),
            None,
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

pub(super) async fn handle_local_refresh_workers(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    _input: Option<Json<EmptyUpdaterBody>>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    invoke_local_admin(state, LocalAdminCommand::RefreshWorkers, caller.owner_id, None, None).await
}

pub(super) async fn handle_local_probe_acp_worker(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    invoke_local_admin(state, LocalAdminCommand::AcpWorkerProbe, caller.owner_id, None, Some(body)).await
}

pub(super) async fn handle_local_upsert_acp_worker(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    invoke_local_admin(state, LocalAdminCommand::AcpWorkerUpsert, caller.owner_id, None, Some(body)).await
}

pub(super) async fn handle_local_delete_acp_worker(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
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
