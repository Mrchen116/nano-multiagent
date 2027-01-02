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
use std::time::Duration;

const MISSING_OP_CONFIRM_POLLS: u8 = 2;

pub(super) enum CancelRequestOutcome {
    Updated(desktop_http::UpdateProgress),
    NotFound,
    Conflict(String),
}

pub(super) enum ReconcileCancelOutcome {
    StillSwitching,
    Reconciled,
}

pub(super) fn is_terminal_update_state(state: &str) -> bool {
    matches!(
        state,
        "succeeded" | "cancelled" | "failed" | "rolled_back" | "interrupted" | "recovery_required"
    )
}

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

pub(super) async fn request_node_cancellation_detailed(
    client: &reqwest::Client, origin: &str, node_id: &str, token: &str, operation_id: &str,
) -> Result<CancelRequestOutcome, String> {
    let input = desktop_http::CancelNodeUpdate { operation_id: operation_id.to_owned() };
    let response = desktop_http::CANCEL_NODE_UPDATE.with_id(client, origin, node_id, &input)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        return Ok(CancelRequestOutcome::NotFound);
    }
    if status == reqwest::StatusCode::CONFLICT {
        let detail = response.text().await.unwrap_or_default();
        let message = if detail.trim().is_empty() {
            "Computer is already switching versions".to_string()
        } else {
            detail
        };
        return Ok(CancelRequestOutcome::Conflict(message));
    }
    let response = response.error_for_status().map_err(|e| e.to_string())?;
    let cancelled: desktop_http::UpdateProgress = response
        .json()
        .await
        .map_err(|e| format!("Invalid node cancellation reply: {e}"))?;
    if cancelled.id != operation_id {
        return Err("Node cancellation returned another operation".into());
    }
    Ok(CancelRequestOutcome::Updated(cancelled))
}

#[cfg(test)]
pub(super) async fn request_node_cancellation(
    client: &reqwest::Client, origin: &str, node_id: &str, token: &str, operation_id: &str,
) -> Result<desktop_http::UpdateProgress, String> {
    match request_node_cancellation_detailed(client, origin, node_id, token, operation_id).await? {
        CancelRequestOutcome::Updated(op) => Ok(op),
        CancelRequestOutcome::NotFound => Err("Update operation not found".into()),
        CancelRequestOutcome::Conflict(msg) => Err(msg),
    }
}

#[derive(Deserialize)]
struct NodeReleaseSummary {
    #[serde(default)]
    sha256: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    version: Option<String>,
}

#[derive(Deserialize)]
struct PolledNodeUpdateOperation {
    id: String,
    state: desktop_http::UpdateState,
    cancel_requested: bool,
    #[serde(default)]
    target: Option<NodeReleaseSummary>,
}

#[derive(Deserialize)]
struct NodeUpdateRow {
    node_id: String,
    update: Option<NodeUpdateActivity>,
}

#[derive(Deserialize)]
struct NodeUpdateActivity {
    #[serde(default)]
    current: Option<NodeReleaseSummary>,
    operation: Option<PolledNodeUpdateOperation>,
}

pub(super) fn apply_terminal_operation_state(
    state: &Arc<HostSharedState>,
    storage_key: &str,
    op_id: &str,
    op_state: &str,
    target_sha: Option<&str>,
) {
    match op_state {
        "succeeded" => {
            if let Some(sha) = target_sha {
                let ui = read_ui_active_file(&state.paths);
                if ui.origins.get(storage_key).map(|p| p.sha256.as_str()) != Some(sha)
                    && ui.rollback_blocked.get(storage_key).map(String::as_str) != Some(sha)
                {
                    on_internal_reload_assets(state, storage_key);
                }
            }
            {
                let mut map = state.updater.by_origin.lock().unwrap();
                if let Some(rt) = map.get_mut(storage_key) {
                    if op_id.is_empty() || rt.node_operation_id.as_deref() == Some(op_id) {
                        let blocked = target_sha.is_some()
                            && read_ui_active_file(&state.paths)
                                .rollback_blocked
                                .get(storage_key)
                                .map(String::as_str)
                                == target_sha;
                        if blocked {
                            rt.phase = "failed".to_string();
                            rt.error_code = Some("switch_rolled_back".to_string());
                        } else {
                            rt.phase = "up_to_date".to_string();
                            rt.mode = None;
                            rt.target = None;
                            rt.error_code = None;
                        }
                        rt.node_operation_id = None;
                    }
                }
            }
            if let Some(sha) = target_sha {
                prune_stale_update_cache(&state.paths, &[sha.to_owned()]);
            }
            notify_ui_updater_changed(state, storage_key);
        }
        "cancelled" => {
            if let Some(sha) = target_sha {
                let mut ui = read_ui_active_file(&state.paths);
                ui.deferred_auto.insert(storage_key.to_owned(), sha.to_owned());
                let _ = write_ui_active_file(&state.paths, &ui);
            }
            {
                let mut map = state.updater.by_origin.lock().unwrap();
                if let Some(rt) = map.get_mut(storage_key) {
                    if op_id.is_empty() || rt.node_operation_id.as_deref() == Some(op_id) {
                        rt.phase = "ready_to_switch".to_string();
                        rt.node_operation_id = None;
                    }
                }
            }
            notify_ui_updater_changed(state, storage_key);
        }
        "rolled_back" => {
            if let Some(sha) = target_sha {
                let mut ui = read_ui_active_file(&state.paths);
                ui.rollback_blocked.insert(storage_key.to_owned(), sha.to_owned());
                let _ = write_ui_active_file(&state.paths, &ui);
            }
            {
                let mut map = state.updater.by_origin.lock().unwrap();
                if let Some(rt) = map.get_mut(storage_key) {
                    if op_id.is_empty() || rt.node_operation_id.as_deref() == Some(op_id) {
                        rt.phase = "failed".to_string();
                        rt.error_code = Some("switch_rolled_back".to_string());
                        rt.node_operation_id = None;
                    }
                }
            }
            notify_ui_updater_changed(state, storage_key);
        }
        "failed" | "interrupted" | "recovery_required" => {
            {
                let mut map = state.updater.by_origin.lock().unwrap();
                if let Some(rt) = map.get_mut(storage_key) {
                    if op_id.is_empty() || rt.node_operation_id.as_deref() == Some(op_id) {
                        rt.phase = "failed".to_string();
                        rt.error_code = Some("disk_or_unpack_failed".to_string());
                        rt.node_operation_id = None;
                    }
                }
            }
            notify_ui_updater_changed(state, storage_key);
        }
        _ => {}
    }
}

pub(super) fn reconcile_abandoned_operation(
    state: &Arc<HostSharedState>,
    storage_key: &str,
    context_epoch: u64,
    tracked_op_id: &str,
    target_sha: Option<&str>,
    remote_current_sha: Option<&str>,
    remote_succeeded_target: bool,
) {
    let ui_at_target = target_sha.is_some()
        && read_ui_active_file(&state.paths)
            .origins
            .get(storage_key)
            .map(|p| p.sha256.as_str())
            == target_sha;
    let node_at_target = target_sha.is_some()
        && crate::local_node::resolve_active_bundle(
            &state.paths,
            storage_key,
            state.dev_repo_root.as_deref(),
        )
        .ok()
        .and_then(|b| b.sha256)
        .as_deref()
            == target_sha;
    let reached_target = target_sha.is_some()
        && (ui_at_target
            || node_at_target
            || remote_current_sha == target_sha
            || remote_succeeded_target);

    if reached_target {
        apply_terminal_operation_state(state, storage_key, tracked_op_id, "succeeded", target_sha);
        return;
    }

    let cleared = {
        let mut map = state.updater.by_origin.lock().unwrap();
        if let Some(rt) = map.get_mut(storage_key) {
            if tracked_op_id.is_empty() || rt.node_operation_id.as_deref() == Some(tracked_op_id) {
                rt.node_operation_id = None;
                if matches!(rt.phase.as_str(), "waiting_for_tasks" | "switching") {
                    rt.phase = "idle".to_string();
                    rt.mode = None;
                    rt.target = None;
                    rt.progress = None;
                    rt.error_code = None;
                }
                true
            } else {
                false
            }
        } else {
            false
        }
    };
    if !cleared {
        return;
    }
    notify_ui_updater_changed(state, storage_key);

    let state_refresh = state.clone();
    let storage_key_refresh = storage_key.to_owned();
    tokio::spawn(async move {
        let still_same_context = {
            let cfg = state_refresh.host_config.read().unwrap();
            cfg.storage_key() == storage_key_refresh
                && cfg.context_epoch == context_epoch
                && state_refresh.shutdown_tx.lock().unwrap().is_some()
        };
        if still_same_context {
            let _ = super::check_for_updates(state_refresh, false).await;
        }
    });
}

/// Inspect `GET /im/v1/nodes` once after a `409 Conflict` cancellation rejection to distinguish
/// a genuinely in-flight switch from an already-finished or superseded operation.
pub(super) async fn reconcile_node_operation_after_conflict(
    state: &Arc<HostSharedState>,
    storage_key: &str,
    runtime_origin: &str,
    context_epoch: u64,
    node_id: &str,
    op_id: &str,
    target_sha: Option<&str>,
    token: &str,
) -> Option<ReconcileCancelOutcome> {
    if crate::host_server::lan::check(state, storage_key, runtime_origin).await.is_err() {
        return None;
    }
    let res = desktop_http::NODES
        .request(&state.im_api_client(storage_key), runtime_origin)
        .bearer_auth(token)
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let rows = res.json::<Vec<NodeUpdateRow>>().await.ok()?;
    let row = rows.into_iter().find(|r| r.node_id == node_id);
    let remote_current_sha = row
        .as_ref()
        .and_then(|r| r.update.as_ref())
        .and_then(|u| u.current.as_ref())
        .and_then(|c| c.sha256.as_deref())
        .map(str::to_owned);
    let op_opt = row
        .and_then(|r| r.update)
        .and_then(|u| u.operation)
        .filter(|o| !o.id.trim().is_empty());

    if let Some(op) = op_opt {
        let op_state = op.state.as_str();
        if op.id == op_id {
            if is_terminal_update_state(op_state) {
                apply_terminal_operation_state(state, storage_key, op_id, op_state, target_sha);
                return Some(ReconcileCancelOutcome::Reconciled);
            }
            if matches!(op_state, "switching" | "verifying" | "rolling_back") {
                let changed = {
                    let mut map = state.updater.by_origin.lock().unwrap();
                    if let Some(rt) = map.get_mut(storage_key) {
                        if rt.node_operation_id.as_deref() == Some(op_id) {
                            let was_same = rt.phase == "switching";
                            rt.phase = "switching".to_string();
                            !was_same
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                };
                if changed {
                    notify_ui_updater_changed(state, storage_key);
                }
                return Some(ReconcileCancelOutcome::StillSwitching);
            }
            return None;
        }
        let same_target = target_sha.is_some()
            && op.target.as_ref().and_then(|t| t.sha256.as_deref()) == target_sha;
        reconcile_abandoned_operation(
            state,
            storage_key,
            context_epoch,
            op_id,
            target_sha,
            remote_current_sha.as_deref(),
            op_state == "succeeded" && same_target,
        );
        return Some(ReconcileCancelOutcome::Reconciled);
    }

    reconcile_abandoned_operation(
        state,
        storage_key,
        context_epoch,
        op_id,
        target_sha,
        remote_current_sha.as_deref(),
        false,
    );
    Some(ReconcileCancelOutcome::Reconciled)
}

fn next_interval_for_poller(current: Duration, initial: Duration, changed: bool) -> Duration {
    if initial == POLLER_INITIAL_INTERVAL {
        next_poller_interval(current, changed)
    } else {
        initial
    }
}

pub(super) fn spawn_online_node_update_poller(
    state: Arc<HostSharedState>,
    storage_key: String,
    runtime_origin: String,
    context_epoch: u64,
    node_id: String,
    op_id: String,
    target: VerifiedDesktopManifest,
    token: String,
) {
    spawn_online_node_update_poller_with_interval(
        state,
        storage_key,
        runtime_origin,
        context_epoch,
        node_id,
        op_id,
        target,
        token,
        POLLER_INITIAL_INTERVAL,
    );
}

pub(super) fn spawn_online_node_update_poller_with_interval(
    state: Arc<HostSharedState>,
    storage_key: String,
    runtime_origin: String,
    context_epoch: u64,
    node_id: String,
    op_id: String,
    target: VerifiedDesktopManifest,
    mut token: String,
    initial_interval: Duration,
) {
    tokio::spawn(async move {
        let mut poll_interval = initial_interval;
        let mut tracked_op_id = op_id;
        let mut missing_polls: u8 = 0;
        loop {
            tokio::time::sleep(poll_interval).await;
            let cfg = state.host_config.read().unwrap().clone();
            if cfg.storage_key() != storage_key
                || cfg.context_epoch != context_epoch
                || state.shutdown_tx.lock().unwrap().is_none()
            {
                return;
            }
            if !tracked_op_id.is_empty() {
                let still_active_op = state
                    .updater
                    .by_origin
                    .lock()
                    .unwrap()
                    .get(&storage_key)
                    .and_then(|rt| rt.node_operation_id.as_deref())
                    == Some(tracked_op_id.as_str());
                if !still_active_op {
                    return;
                }
            }
            if crate::host_server::lan::check(&state, &storage_key, &runtime_origin).await.is_err() {
                poll_interval = next_interval_for_poller(poll_interval, initial_interval, false);
                continue;
            }
            let Ok(res) = desktop_http::NODES
                .request(&state.im_api_client(&storage_key), &runtime_origin)
                .bearer_auth(&token)
                .send()
                .await
            else {
                poll_interval = next_interval_for_poller(poll_interval, initial_interval, false);
                continue;
            };
            if res.status() == reqwest::StatusCode::UNAUTHORIZED {
                if let Some((renewed, _)) = obtain_im_access_token(&state, &storage_key, &runtime_origin, None).await {
                    token = renewed;
                }
                poll_interval = next_interval_for_poller(poll_interval, initial_interval, false);
                continue;
            }
            let Ok(rows) = res.json::<Vec<NodeUpdateRow>>().await else {
                poll_interval = next_interval_for_poller(poll_interval, initial_interval, false);
                continue;
            };
            let latest = state.host_config.read().unwrap().clone();
            if latest.storage_key() != storage_key || latest.context_epoch != context_epoch {
                return;
            }
            let row_opt = rows.into_iter().find(|row| row.node_id == node_id);
            let remote_current_sha = row_opt
                .as_ref()
                .and_then(|row| row.update.as_ref())
                .and_then(|u| u.current.as_ref())
                .and_then(|c| c.sha256.as_deref())
                .map(str::to_owned);
            let Some(op) = row_opt
                .and_then(|row| row.update)
                .and_then(|update| update.operation)
                .filter(|o| !o.id.trim().is_empty())
            else {
                missing_polls = missing_polls.saturating_add(1);
                if missing_polls < MISSING_OP_CONFIRM_POLLS {
                    poll_interval = next_interval_for_poller(poll_interval, initial_interval, false);
                    continue;
                }
                reconcile_abandoned_operation(
                    &state,
                    &storage_key,
                    context_epoch,
                    &tracked_op_id,
                    Some(&target.sha256),
                    remote_current_sha.as_deref(),
                    false,
                );
                return;
            };
            missing_polls = 0;

            let op_state = op.state.as_str();
            let mut adopted_replacement = false;
            if !tracked_op_id.is_empty() && op.id != tracked_op_id {
                let same_target = op.target.as_ref().and_then(|t| t.sha256.as_deref())
                    == Some(target.sha256.as_str());
                if !is_terminal_update_state(op_state) && same_target {
                    let adopted = {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            if rt.node_operation_id.as_deref() == Some(tracked_op_id.as_str()) {
                                rt.node_operation_id = Some(op.id.clone());
                                true
                            } else {
                                false
                            }
                        } else {
                            false
                        }
                    };
                    if !adopted {
                        return;
                    }
                    tracked_op_id = op.id.clone();
                    adopted_replacement = true;
                } else {
                    reconcile_abandoned_operation(
                        &state,
                        &storage_key,
                        context_epoch,
                        &tracked_op_id,
                        Some(&target.sha256),
                        remote_current_sha.as_deref(),
                        op_state == "succeeded" && same_target,
                    );
                    return;
                }
            }

            match op_state {
                "requested" | "downloading" | "installing" | "waiting" => {
                    if op.cancel_requested {
                        poll_interval = next_interval_for_poller(
                            poll_interval,
                            initial_interval,
                            adopted_replacement,
                        );
                        continue;
                    }
                    let changed = {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            if tracked_op_id.is_empty()
                                || rt.node_operation_id.as_deref() == Some(tracked_op_id.as_str())
                            {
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
                    poll_interval = next_interval_for_poller(
                        poll_interval,
                        initial_interval,
                        changed || adopted_replacement,
                    );
                }
                "switching" | "verifying" | "rolling_back" => {
                    let changed = {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            if tracked_op_id.is_empty()
                                || rt.node_operation_id.as_deref() == Some(tracked_op_id.as_str())
                            {
                                let was_same = rt.phase == "switching";
                                rt.phase = "switching".to_string();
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
                    poll_interval = next_interval_for_poller(
                        poll_interval,
                        initial_interval,
                        changed || adopted_replacement,
                    );
                }
                "succeeded" | "cancelled" | "rolled_back" | "failed" | "interrupted"
                | "recovery_required" => {
                    apply_terminal_operation_state(
                        &state,
                        &storage_key,
                        &tracked_op_id,
                        op_state,
                        Some(&target.sha256),
                    );
                    return;
                }
                _ => {}
            }
        }
    });
}
