use super::activation::on_internal_reload_assets;
use super::gc::prune_stale_update_cache;
use super::{
    next_poller_interval, notify_ui_updater_changed, read_ui_active_file, write_ui_active_file,
    VerifiedDesktopManifest, POLLER_INITIAL_INTERVAL,
};
use crate::host_server::{desktop_http, refresh_stored_session_serialized, HostSharedState};
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

pub(super) async fn obtain_im_access_token(
    state: &Arc<HostSharedState>,
    storage_key: &str,
    runtime_origin: &str,
    bearer_override: Option<String>,
) -> Option<(String, String)> {
    crate::host_server::lan::check(state, storage_key, runtime_origin).await.ok()?;
    if let Some(token) = bearer_override {
        if let Ok(res) = desktop_http::IM_ME
            .request(&state.im_api_client(storage_key), runtime_origin)
            .bearer_auth(&token)
            .send()
            .await
        {
            if res.status().is_success() {
                if let Ok(user) = res.json::<Value>().await {
                    let uid = user["id"].as_str().unwrap_or("");
                    let owner = user["owner_id"].as_str().unwrap_or(uid).to_string();
                    if !owner.is_empty() {
                        return Some((token, owner));
                    }
                }
            }
        }
    }
    if let Ok(refreshed) = refresh_stored_session_serialized(state, storage_key).await {
        let token = refreshed["access_token"].as_str().unwrap_or("").to_string();
        let uid = refreshed["user"]["id"].as_str().unwrap_or("");
        let owner = refreshed["user"]["owner_id"].as_str().unwrap_or(uid).to_string();
        if !token.is_empty() && !owner.is_empty() {
            return Some((token, owner));
        }
    }
    None
}

pub(super) async fn begin_node_update(
    client: &reqwest::Client, origin: &str, node_id: &str, token: &str,
    operation: &desktop_http::BeginNodeUpdate,
) -> Result<desktop_http::UpdateProgress, String> {
    let response = desktop_http::NODE_UPDATE.with_id(client, origin, node_id, operation)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Failed to request node update: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("Node update rejected: {}", response.text().await.unwrap_or_default()));
    }
    response.json().await.map_err(|e| format!("Invalid node update reply: {e}"))
}

pub(super) async fn request_node_cancellation(
    client: &reqwest::Client, origin: &str, node_id: &str, token: &str, operation_id: &str,
) -> Result<desktop_http::UpdateProgress, String> {
    let input = desktop_http::CancelNodeUpdate { operation_id: operation_id.to_owned() };
    let response = desktop_http::CANCEL_NODE_UPDATE.with_id(client, origin, node_id, &input)
        .bearer_auth(token)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?;
    let cancelled: desktop_http::UpdateProgress = response.json().await.map_err(|e| format!("Invalid node cancellation reply: {e}"))?;
    if cancelled.id != operation_id {
        return Err("Node cancellation returned another operation".into());
    }
    Ok(cancelled)
}

#[derive(Deserialize)]
struct NodeUpdateRow {
    node_id: String,
    update: Option<NodeUpdateActivity>,
}

#[derive(Deserialize)]
struct NodeUpdateActivity {
    operation: Option<desktop_http::UpdateProgress>,
}

pub(super) fn spawn_online_node_update_poller(
    state: Arc<HostSharedState>,
    storage_key: String,
    runtime_origin: String,
    context_epoch: u64,
    node_id: String,
    op_id: String,
    target: VerifiedDesktopManifest,
    mut token: String,
) {
    tokio::spawn(async move {
        let mut poll_interval = POLLER_INITIAL_INTERVAL;
        loop {
            tokio::time::sleep(poll_interval).await;
            let cfg = state.host_config.read().unwrap().clone();
            if cfg.storage_key() != storage_key || cfg.context_epoch != context_epoch || state.shutdown_tx.lock().unwrap().is_none() {
                return;
            }
            if !op_id.is_empty() {
                let still_active_op = state
                    .updater
                    .by_origin
                    .lock()
                    .unwrap()
                    .get(&storage_key)
                    .and_then(|rt| rt.node_operation_id.as_deref())
                    == Some(op_id.as_str());
                if !still_active_op {
                    return;
                }
            }
            if crate::host_server::lan::check(&state, &storage_key, &runtime_origin).await.is_err() {
                poll_interval = next_poller_interval(poll_interval, false);
                continue;
            }
            let Ok(res) = desktop_http::NODES
                .request(&state.im_api_client(&storage_key), &runtime_origin)
                .bearer_auth(&token)
                .send()
                .await
            else {
                poll_interval = next_poller_interval(poll_interval, false);
                continue;
            };
            if res.status() == reqwest::StatusCode::UNAUTHORIZED {
                if let Some((renewed, _)) = obtain_im_access_token(&state, &storage_key, &runtime_origin, None).await { token = renewed; }
                poll_interval = next_poller_interval(poll_interval, false);
                continue;
            }
            let Ok(rows) = res.json::<Vec<NodeUpdateRow>>().await else {
                poll_interval = next_poller_interval(poll_interval, false);
                continue;
            };
            let latest = state.host_config.read().unwrap().clone();
            if latest.storage_key() != storage_key || latest.context_epoch != context_epoch { return; }
            let Some(op) = rows.into_iter().find(|row| row.node_id == node_id)
                .and_then(|row| row.update).and_then(|update| update.operation) else {
                poll_interval = next_poller_interval(poll_interval, false);
                continue;
            };
            if op.id != op_id {
                poll_interval = next_poller_interval(poll_interval, false);
                continue;
            }
            let op_state = op.state.as_str();
            match op_state {
                "requested" | "downloading" | "installing" | "waiting" => {
                    if op.cancel_requested {
                        poll_interval = next_poller_interval(poll_interval, false);
                        continue;
                    }
                    let changed = {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            if op_id.is_empty() || rt.node_operation_id.as_deref() == Some(op_id.as_str()) {
                                let was_same = rt.phase == "waiting_for_tasks";
                                rt.phase = "waiting_for_tasks".to_string();
                                !was_same
                            } else {
                                false
                            }
                        } else {
                            false
                        }
                    };
                    if changed {
                        notify_ui_updater_changed(&state, &storage_key);
                    }
                    poll_interval = next_poller_interval(poll_interval, changed);
                }
                "switching" | "verifying" | "rolling_back" => {
                    let changed = {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            let was_same = rt.phase == "switching";
                            rt.phase = "switching".to_string();
                            !was_same
                        } else {
                            false
                        }
                    };
                    if changed {
                        notify_ui_updater_changed(&state, &storage_key);
                    }
                    poll_interval = next_poller_interval(poll_interval, changed);
                }
                "succeeded" => {
                    let ui = read_ui_active_file(&state.paths);
                    if ui.origins.get(&storage_key).map(|p| &p.sha256) != Some(&target.sha256)
                        && ui.rollback_blocked.get(&storage_key) != Some(&target.sha256) {
                        on_internal_reload_assets(&state, &storage_key);
                    }
                    {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            if read_ui_active_file(&state.paths).rollback_blocked.get(&storage_key) == Some(&target.sha256) {
                                rt.phase = "failed".to_string();
                                rt.error_code = Some("switch_rolled_back".to_string());
                            } else {
                                rt.phase = "up_to_date".to_string();
                                rt.mode = None;
                                rt.target = None;
                            }
                            rt.node_operation_id = None;
                        }
                    }
                    prune_stale_update_cache(&state.paths, &[target.sha256]);
                    notify_ui_updater_changed(&state, &storage_key);
                    return;
                }
                "cancelled" => {
                    let mut ui = read_ui_active_file(&state.paths);
                    ui.deferred_auto.insert(storage_key.clone(), target.sha256.clone());
                    let _ = write_ui_active_file(&state.paths, &ui);
                    {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            rt.phase = "ready_to_switch".to_string();
                            rt.node_operation_id = None;
                        }
                    }
                    notify_ui_updater_changed(&state, &storage_key);
                    return;
                }
                "rolled_back" => {
                    let mut ui = read_ui_active_file(&state.paths);
                    ui.rollback_blocked.insert(storage_key.clone(), target.sha256.clone());
                    let _ = write_ui_active_file(&state.paths, &ui);
                    {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            rt.phase = "failed".to_string();
                            rt.error_code = Some("switch_rolled_back".to_string());
                            rt.node_operation_id = None;
                        }
                    }
                    notify_ui_updater_changed(&state, &storage_key);
                    return;
                }
                "failed" | "interrupted" | "recovery_required" => {
                    {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            rt.phase = "failed".to_string();
                            rt.error_code = Some("disk_or_unpack_failed".to_string());
                            rt.node_operation_id = None;
                        }
                    }
                    notify_ui_updater_changed(&state, &storage_key);
                    return;
                }
                _ => {}
            }
        }
    });
}
