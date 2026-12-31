use super::*;

pub(super) type BoxedIpcRead = Pin<Box<dyn AsyncRead + Send>>;
pub(super) type BoxedIpcWrite = Pin<Box<dyn AsyncWrite + Send>>;

pub(super) async fn connect_local_bridge_ipc(endpoint: &str) -> Result<(BoxedIpcRead, BoxedIpcWrite), String> {
    #[cfg(unix)]
    {
        let stream = tokio::net::UnixStream::connect(endpoint)
            .await
            .map_err(|e| e.to_string())?;
        let (r, w) = tokio::io::split(stream);
        return Ok((Box::pin(r), Box::pin(w)));
    }
    #[cfg(windows)]
    {
        let mut attempts = 0;
        let client = loop {
            match tokio::net::windows::named_pipe::ClientOptions::new().open(endpoint) {
                Ok(c) => break c,
                Err(e) if e.raw_os_error() == Some(231) && attempts < 20 => {
                    attempts += 1;
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
                Err(e) => return Err(e.to_string()),
            }
        };
        let (r, w) = tokio::io::split(client);
        return Ok((Box::pin(r), Box::pin(w)));
    }
    #[allow(unreachable_code)]
    Err("Unsupported platform".to_string())
}

fn prepare_local_bridge_frame(method: LocalBridgeMethod, mut fields: Value) -> std::io::Result<Vec<u8>> {
    fields["method"] = json!(method.name());
    if !method.valid(&fields) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Invalid local bridge request",
        ));
    }
    let mut frame = serde_json::to_vec(&fields)?;
    frame.push(b'\n');
    Ok(frame)
}

pub(super) async fn write_local_bridge(writer: &mut BoxedIpcWrite, method: LocalBridgeMethod, fields: Value) -> std::io::Result<()> {
    let frame = prepare_local_bridge_frame(method, fields)?;
    writer.write_all(&frame).await
}

pub(crate) async fn ping_local_bridge_with_timeout(
    endpoint: &str,
    timeout_dur: Duration,
) -> Option<Value> {
    let Ok(Ok((reader, mut writer))) =
        tokio::time::timeout(timeout_dur, connect_local_bridge_ipc(endpoint)).await
    else {
        return None;
    };
    write_local_bridge(&mut writer, LocalBridgeMethod::Ping, json!({"id":"ping"}))
        .await
        .ok()?;
    let mut lines = BufReader::new(reader).lines();
    let line = tokio::time::timeout(timeout_dur, lines.next_line())
        .await
        .ok()?
        .ok()??;
    let parsed: Value = serde_json::from_str(&line).ok()?;
    if parsed["id"] == "ping" && LocalBridgeReply::Ping.valid(&parsed) {
        Some(parsed["result"].clone())
    } else {
        None
    }
}

pub(crate) async fn ping_local_bridge(endpoint: &str) -> Option<Value> {
    ping_local_bridge_with_timeout(endpoint, Duration::from_millis(600)).await
}

pub(super) enum LocalBridgeCallOutcome {
    Ok(Value),
    Error { status: u16, code: String, message: String },
    Timeout,
    ReceiptLost,
    Unreachable,
}

pub(super) fn map_local_bridge_error_status(code: &str) -> u16 {
    match code {
        "foreign_owner" => StatusCode::FORBIDDEN.as_u16(),
        "acp_worker_not_found" => StatusCode::NOT_FOUND.as_u16(),
        "node_updating"
        | "node_busy"
        | "cannot_delete_last_enabled_runtime"
        | "acp_worker_in_use_by_main_agent" => StatusCode::CONFLICT.as_u16(),
        "invalid_env_var"
        | "invalid_worker_runtimes"
        | "unregistered_approval_model"
        | "invalid_node_runtime_settings"
        | "invalid_acp_worker"
        | "acp_worker_probe_failed" => StatusCode::UNPROCESSABLE_ENTITY.as_u16(),
        _ => StatusCode::INTERNAL_SERVER_ERROR.as_u16(),
    }
}

pub(super) fn is_bridge_fallback_code(code: &str) -> bool {
    matches!(code, "unknown_method" | "unsupported" | "invalid_params")
}

pub(super) fn resolve_workspace_config_path(
    paths: &DesktopPaths,
    storage_key: &str,
) -> Option<PathBuf> {
    paths.connection_config_path(storage_key).ok()
}

pub(super) fn desktop_active_file_for_config(config_path: &Path) -> Option<PathBuf> {
    Some(config_path.parent()?.join(".desktop-active.json"))
}

#[cfg(windows)]
fn test_windows_scheduled_at_login(paths: &DesktopPaths, config_path: &Path) -> Option<bool> {
    let test_dir = paths.test_autostart_dir.as_ref()?;
    let canonical = fs::canonicalize(config_path).unwrap_or_else(|_| config_path.to_path_buf());
    let normalized = crate::config::strip_windows_verbatim_prefix(&canonical.to_string_lossy());
    let digest = &crate::config::sha256_hex(normalized.as_bytes())[..16];
    let marker = test_dir.join(format!(
        "io.github.mrchen116.nano-multiagent.gateway.{digest}.win-autostart"
    ));
    Some(marker.is_file())
}

pub(super) fn apply_desktop_autostart_flag(
    paths: &DesktopPaths,
    config_path: &Path,
    body: &mut Value,
) {
    if matches!(
        body["ownership"].as_str(),
        Some("managed_online" | "managed_stopped")
    ) {
        let task = body
            .as_object_mut()
            .and_then(|obj| obj.remove("scheduled_at_login"));
        #[cfg(windows)]
        let scheduled_at_login = test_windows_scheduled_at_login(paths, config_path)
            .unwrap_or_else(|| task.as_ref().and_then(Value::as_bool) == Some(true));
        #[cfg(not(windows))]
        let scheduled_at_login = {
            let _ = config_path;
            task.as_ref().and_then(Value::as_bool) == Some(true)
        };
        let enabled = scheduled_at_login
            || (body["autostart"] == true && crate::autostart::get_desktop_login_autostart(paths));
        body["autostart"] = json!(enabled);
    }
}

async fn connect_bridge_for_rpc(
    endpoint: &str,
    deadline: tokio::time::Instant,
) -> Result<(BoxedIpcRead, BoxedIpcWrite), LocalBridgeCallOutcome> {
    match tokio::time::timeout_at(deadline, connect_local_bridge_ipc(endpoint)).await {
        Ok(Ok(streams)) => Ok(streams),
        Ok(Err(_)) => Err(LocalBridgeCallOutcome::Unreachable),
        Err(_) => Err(LocalBridgeCallOutcome::Timeout),
    }
}

async fn read_local_bridge_rpc_reply(
    reader: BoxedIpcRead,
    expected_id: &str,
    expected_reply: LocalBridgeReply,
    deadline: tokio::time::Instant,
) -> LocalBridgeCallOutcome {
    let mut lines = BufReader::new(reader).lines();
    let line = match tokio::time::timeout_at(deadline, lines.next_line()).await {
        Ok(Ok(Some(line))) => line,
        Ok(Ok(None)) | Ok(Err(_)) => return LocalBridgeCallOutcome::ReceiptLost,
        Err(_) => return LocalBridgeCallOutcome::Timeout,
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&line) else {
        return LocalBridgeCallOutcome::ReceiptLost;
    };
    if parsed["id"].as_str() != Some(expected_id) {
        return LocalBridgeCallOutcome::ReceiptLost;
    }
    if expected_reply.valid(&parsed) {
        return LocalBridgeCallOutcome::Ok(parsed["result"].clone());
    }
    if LocalBridgeReply::Failure.valid(&parsed) {
        let code = parsed["code"]
            .as_str()
            .unwrap_or("local_bridge_error")
            .to_string();
        let message = parsed["message"]
            .as_str()
            .unwrap_or("Local node operation failed")
            .to_string();
        return LocalBridgeCallOutcome::Error {
            status: map_local_bridge_error_status(&code),
            code,
            message,
        };
    }
    LocalBridgeCallOutcome::ReceiptLost
}

async fn call_local_bridge_rpc(
    endpoint: &str,
    method: LocalBridgeMethod,
    expected_id: &str,
    expected_reply: LocalBridgeReply,
    fields: Value,
    timeout_dur: Duration,
) -> LocalBridgeCallOutcome {
    let Ok(frame) = prepare_local_bridge_frame(method, fields) else {
        return LocalBridgeCallOutcome::Unreachable;
    };
    let deadline = tokio::time::Instant::now() + timeout_dur;
    let (reader, mut writer) = match connect_bridge_for_rpc(endpoint, deadline).await {
        Ok(streams) => streams,
        Err(outcome) => return outcome,
    };
    match tokio::time::timeout_at(deadline, writer.write_all(&frame)).await {
        Ok(Ok(())) => {}
        Ok(Err(_)) => return LocalBridgeCallOutcome::ReceiptLost,
        Err(_) => return LocalBridgeCallOutcome::Timeout,
    }
    read_local_bridge_rpc_reply(reader, expected_id, expected_reply, deadline).await
}

/// Verify via read-only `local.inspect` readback whether a hot runtime-settings patch already converged.
/// Compares only fields explicitly present in `requested_body` so partial PATCHes verify accurately.
pub(super) fn runtime_settings_converged(requested_body: &Value, inspect_body: &Value) -> bool {
    let parse_runtimes = |val: Option<&Value>| -> Option<std::collections::BTreeSet<String>> {
        let arr = val?.as_array()?;
        let mut set = std::collections::BTreeSet::new();
        for item in arr {
            let rt = item.as_str()?.trim();
            if rt.is_empty() {
                return None;
            }
            set.insert(rt.to_string());
        }
        (!set.is_empty()).then_some(set)
    };
    let normalize_model = |val: Option<&Value>| -> Option<Option<String>> {
        match val {
            None | Some(Value::Null) => Some(None),
            Some(Value::String(s)) => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    Some(None)
                } else {
                    Some(Some(trimmed.to_string()))
                }
            }
            _ => None,
        }
    };
    let parse_env = |val: Option<&Value>| -> Option<std::collections::BTreeMap<String, String>> {
        let arr = val?.as_array()?;
        let mut map = std::collections::BTreeMap::new();
        for entry in arr {
            let key = entry.get("key")?.as_str()?.trim();
            let value = entry.get("value")?.as_str()?;
            if key.is_empty() || map.contains_key(key) {
                return None;
            }
            map.insert(key.to_string(), value.to_string());
        }
        Some(map)
    };

    let mut compared_any = false;

    if let Some(raw_runtimes) = requested_body.get("worker_runtimes") {
        compared_any = true;
        let Some(req_runtimes) = parse_runtimes(Some(raw_runtimes)) else {
            return false;
        };
        let Some(actual_runtimes) = parse_runtimes(inspect_body.get("worker_runtimes")) else {
            return false;
        };
        if req_runtimes != actual_runtimes {
            return false;
        }
    }

    if let Some(raw_model) = requested_body.get("tool_approval_model") {
        compared_any = true;
        let Some(req_model) = normalize_model(Some(raw_model)) else {
            return false;
        };
        let Some(actual_model) = normalize_model(inspect_body.get("tool_approval_model")) else {
            return false;
        };
        if req_model != actual_model {
            return false;
        }
    }

    if let Some(raw_env) = requested_body.get("environment") {
        compared_any = true;
        let Some(req_env) = parse_env(Some(raw_env)) else {
            return false;
        };
        let Some(actual_env) = parse_env(inspect_body.get("environment")) else {
            return false;
        };
        if req_env != actual_env {
            return false;
        }
    }

    compared_any
}

pub(super) async fn inspect_local_bridge(
    endpoint: &str,
    owner_id: &str,
    log_query: Option<&str>,
    inspect_options: crate::local_node::LocalInspectOptions,
    timeout_dur: Duration,
) -> LocalBridgeCallOutcome {
    let mut fields = json!({ "id": "inspect", "ownerId": owner_id });
    if let Some(q) = log_query.filter(|s| !s.trim().is_empty()) {
        fields["logQuery"] = json!(q);
    }
    if let Some(v) = inspect_options.include_logs {
        fields["includeLogs"] = json!(v);
    }
    if let Some(v) = inspect_options.include_browser {
        fields["includeBrowser"] = json!(v);
    }
    if let Some(v) = inspect_options.probe_chrome {
        fields["probeChrome"] = json!(v);
    }
    if let Some(v) = inspect_options.include_workers {
        fields["includeWorkers"] = json!(v);
    }
    call_local_bridge_rpc(
        endpoint,
        LocalBridgeMethod::Inspect,
        "inspect",
        LocalBridgeReply::Inspect,
        fields,
        timeout_dur,
    )
    .await
}

pub(super) async fn update_runtime_settings_local_bridge(
    endpoint: &str,
    owner_id: &str,
    worker_runtimes: Option<Value>,
    tool_approval_model: Option<Value>,
    environment: Option<Value>,
    timeout_dur: Duration,
) -> LocalBridgeCallOutcome {
    let mut fields = json!({
        "id": "update-runtime-settings",
        "ownerId": owner_id,
    });
    if let Some(runtimes) = worker_runtimes {
        fields["worker_runtimes"] = runtimes;
    }
    if let Some(model) = tool_approval_model {
        fields["tool_approval_model"] = model;
    }
    if let Some(env) = environment {
        fields["environment"] = env;
    }
    call_local_bridge_rpc(
        endpoint,
        LocalBridgeMethod::UpdateRuntimeSettings,
        "update-runtime-settings",
        LocalBridgeReply::UpdateRuntimeSettings,
        fields,
        timeout_dur,
    )
    .await
}

pub(super) async fn refresh_workers_local_bridge(
    endpoint: &str,
    owner_id: &str,
    timeout_dur: Duration,
) -> LocalBridgeCallOutcome {
    let fields = json!({ "id": "refresh-workers", "ownerId": owner_id });
    call_local_bridge_rpc(
        endpoint,
        LocalBridgeMethod::RefreshWorkers,
        "refresh-workers",
        LocalBridgeReply::RefreshWorkers,
        fields,
        timeout_dur,
    )
    .await
}

pub(super) async fn probe_acp_worker_local_bridge(
    endpoint: &str,
    owner_id: &str,
    body: &Value,
    timeout_dur: Duration,
) -> LocalBridgeCallOutcome {
    let mut fields = body.clone();
    if let Some(obj) = fields.as_object_mut() {
        obj.insert("id".to_string(), json!("probe-acp-worker"));
        obj.insert("ownerId".to_string(), json!(owner_id));
    }
    call_local_bridge_rpc(
        endpoint,
        LocalBridgeMethod::ProbeAcpWorker,
        "probe-acp-worker",
        LocalBridgeReply::ProbeAcpWorker,
        fields,
        timeout_dur,
    )
    .await
}

pub(super) async fn upsert_acp_worker_local_bridge(
    endpoint: &str,
    owner_id: &str,
    body: &Value,
    timeout_dur: Duration,
) -> LocalBridgeCallOutcome {
    let mut fields = body.clone();
    if let Some(obj) = fields.as_object_mut() {
        obj.insert("id".to_string(), json!("upsert-acp-worker"));
        obj.insert("ownerId".to_string(), json!(owner_id));
    }
    call_local_bridge_rpc(
        endpoint,
        LocalBridgeMethod::UpsertAcpWorker,
        "upsert-acp-worker",
        LocalBridgeReply::UpsertAcpWorker,
        fields,
        timeout_dur,
    )
    .await
}

pub(super) async fn delete_acp_worker_local_bridge(
    endpoint: &str,
    owner_id: &str,
    body: &Value,
    timeout_dur: Duration,
) -> LocalBridgeCallOutcome {
    let mut fields = body.clone();
    if let Some(obj) = fields.as_object_mut() {
        obj.insert("id".to_string(), json!("delete-acp-worker"));
        obj.insert("ownerId".to_string(), json!(owner_id));
    }
    call_local_bridge_rpc(
        endpoint,
        LocalBridgeMethod::DeleteAcpWorker,
        "delete-acp-worker",
        LocalBridgeReply::DeleteAcpWorker,
        fields,
        timeout_dur,
    )
    .await
}
