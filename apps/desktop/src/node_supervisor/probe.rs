use crate::config::{local_node_bridge_endpoint, write_private_json};
use crate::generated_desktop_local::LocalAdminCommand;
use crate::host_server::{ping_local_bridge, HostSharedState};
use crate::local_node::{resolve_active_bundle, run_local_admin_sync};
use crate::node_supervisor::{SupervisionFailure, GATEWAY_CONFIG_MISMATCH_CODE};
use serde_json::json;
use std::fs;

/// Inputs passed to a single-workspace supervision probe under `node_lifecycle_lock`.
pub(crate) struct SupervisionRequest<'a> {
    pub(crate) state: &'a HostSharedState,
    pub(crate) runtime: &'a tokio::runtime::Handle,
    pub(crate) storage_key: &'a str,
    pub(crate) runtime_origin: &'a str,
    pub(crate) owner: &'a str,
    pub(crate) first_check: bool,
    pub(crate) is_foreground: bool,
    pub(crate) login: bool,
    pub(crate) expected_running: &'a mut bool,
}

pub(crate) type SuperviseRunner =
    dyn Fn(SupervisionRequest<'_>) -> Result<bool, SupervisionFailure> + Send + Sync + 'static;

pub(crate) fn supervise_node_request(req: SupervisionRequest<'_>) -> Result<bool, SupervisionFailure> {
    supervise_node(
        req.state,
        req.runtime,
        req.storage_key,
        req.runtime_origin,
        req.owner,
        req.first_check,
        req.is_foreground,
        req.login,
        req.expected_running,
    )
}

// Check the bundle version once. Afterwards the gateway's own IPC response suffices;
// only a missing bridge needs the CLI's PID/birth and ownership verification.
#[allow(clippy::too_many_arguments)]
pub(crate) fn supervise_node(
    state: &HostSharedState,
    runtime: &tokio::runtime::Handle,
    storage_key: &str,
    runtime_origin: &str,
    owner: &str,
    first_check: bool,
    is_foreground: bool,
    login: bool,
    expected_running: &mut bool,
) -> Result<bool, SupervisionFailure> {
    let paths = &state.paths;
    let dir = paths
        .connection_dir(storage_key)
        .map_err(SupervisionFailure::from_message)?;
    let pointer = dir.join(".desktop-active.json");
    if !pointer.is_file()
        || dir.join(".desktop-switch.json").exists()
        || crate::is_active_gateway_lifecycle_lock(&dir.join(".gateway-lifecycle.lock"))
    {
        return Ok(false);
    }
    let mut active: serde_json::Value = serde_json::from_slice(
        &fs::read(&pointer).map_err(|e| SupervisionFailure::from_message(e.to_string()))?,
    )
    .map_err(|e| SupervisionFailure::from_message(e.to_string()))?;
    let stopped = active["user_stopped"].as_bool() == Some(true);
    if stopped && !first_check {
        *expected_running = false;
        return Ok(true);
    }
    let has_state = dir.join(".gateway-state.json").is_file();
    if !first_check {
        if !has_state && !*expected_running {
            return Ok(true);
        }
        let config = dir.join("config.yaml");
        #[cfg(unix)]
        let config = config.canonicalize().unwrap_or(config);
        let endpoint = local_node_bridge_endpoint(&config);
        if let Some(ping) = runtime.block_on(ping_local_bridge(&endpoint)) {
            *expected_running = ping["owner_id"] == owner;
            return Ok(true);
        }
    }
    let bundle = resolve_active_bundle(paths, storage_key, state.dev_repo_root.as_deref())
        .map_err(SupervisionFailure::from_message)?;
    let inspect = run_local_admin_sync(
        paths,
        &bundle,
        runtime_origin,
        LocalAdminCommand::Supervise,
        Some(owner),
        None,
        None,
        Some(storage_key),
    )
    .map_err(SupervisionFailure::from_message)?;
    if !inspect.ok {
        let fallback = inspect.body["detail"].to_string();
        return Err(SupervisionFailure::from_response(
            inspect.body["code"].as_str(),
            inspect.body["detail"].as_str().unwrap_or(&fallback),
            inspect.body["config_path"].as_str(),
        ));
    }
    if let Some(conflict) = inspect.body.get("state_conflict").filter(|v| v.is_object()) {
        return Err(SupervisionFailure::from_response(
            conflict["code"].as_str().or(Some(GATEWAY_CONFIG_MISMATCH_CODE)),
            conflict["message"]
                .as_str()
                .unwrap_or("Gateway state belongs to another config; refusing to signal it"),
            conflict["config_path"].as_str(),
        ));
    }
    let enabled = inspect.body["autostart"].as_bool() == Some(true);
    let online = inspect.body["ownership"] == "managed_online";
    let offline = inspect.body["ownership"] == "managed_stopped";
    if is_foreground && first_check && (online || offline) {
        state.ui_bridge.login_autostart_changed(enabled);
    }
    if stopped && (!login || !enabled || !(online || offline)) {
        *expected_running = false;
        return Ok(true);
    }
    if stopped && online {
        // The Windows gateway logon task can beat the Desktop logon item.
        active["user_stopped"] = json!(false);
        write_private_json(&pointer, &active).map_err(SupervisionFailure::from_message)?;
    }
    let start = offline && (*expected_running || (enabled && (has_state || first_check)));
    if online || start {
        *expected_running = true;
    }
    let stale_proxy_generation = online
        && inspect.body["desktop_proxy_generation"].as_str() != Some(state.boot_nonce.as_str());
    let action = if (online && stale_proxy_generation)
        || (first_check
            && online
            && bundle.version != "source"
            && inspect.body["version"] != bundle.version)
    {
        "restart"
    } else if start {
        "start"
    } else {
        return Ok(true);
    };
    let result = run_local_admin_sync(
        paths,
        &bundle,
        runtime_origin,
        LocalAdminCommand::Lifecycle,
        Some(owner),
        None,
        Some(&json!({ "action": action })),
        Some(storage_key),
    )
    .map_err(SupervisionFailure::from_message)?;
    if !result.ok {
        let fallback = result.body["detail"].to_string();
        return Err(SupervisionFailure::from_response(
            result.body["code"].as_str(),
            result.body["detail"].as_str().unwrap_or(&fallback),
            result.body["config_path"].as_str(),
        ));
    }
    Ok(true)
}
