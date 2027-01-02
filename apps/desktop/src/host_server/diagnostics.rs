use super::identity::verify_reload_token;
use super::*;

pub fn write_host_state_snapshot(state: &HostSharedState) -> Result<(), String> {
    let cfg = state.host_config.read().unwrap().clone();
    state.network_proxy.sync_verified_lan_direct_hosts(&cfg);
    let seed_ready = state.is_seed_ready();
    let ready = state.is_workspace_ready(&cfg);
    let solo_state = state.effective_solo_state(&cfg);
    write_private_json(
        &state.paths.host_state_path(),
        &HostRuntimeStateFile {
            pid: std::process::id(),
            port: state.port,
            ready,
            host_ready: true,
            seed_ready,
            im_origin: cfg.im_origin.clone(),
            reload_token: state.reload_token.clone(),
            boot_nonce: state.boot_nonce.clone(),
            workspace_mode: cfg.workspace_mode,
            solo_startup_state: Some(solo_state.as_str().to_string()),
            solo_startup_error: if cfg.is_solo() {
                solo_state.error()
            } else {
                None
            },
        },
    )
}

pub(super) async fn handle_internal_status(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_reload_token(&state, &headers) {
        return err;
    }
    let cfg = state.host_config.read().unwrap().clone();
    let storage_key = cfg.storage_key();
    let seed_ready = state.is_seed_ready();
    let ready = state.is_workspace_ready(&cfg);
    let solo_state = state.effective_solo_state(&cfg);
    let bundle = if seed_ready {
        resolve_active_ui_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref()).ok()
    } else {
        None
    };
    let attn = state.ui_bridge.window_attention();
    Json(json!({
        "ready": ready,
        "host_ready": true,
        "seed_ready": seed_ready,
        "seed_error": state.seed_error(),
        "workspace_mode": cfg.workspace_mode.as_str(),
        "storage_key": storage_key,
        "solo_startup_state": solo_state.as_str(),
        "solo_startup_error": if cfg.is_solo() { solo_state.error() } else { None },
        "pid": std::process::id(),
        "port": state.port,
        "im_origin": cfg.im_origin,
        "context_epoch": cfg.context_epoch,
        "pending_server_switch": state.pending_server_switch.lock().unwrap().clone(),
        "deep_link_error": state.deep_link_error.lock().unwrap().clone(),
        "ws_connected": state.notification_center.is_ws_connected(),
        "unread_total": state.notification_center.unread(),
        "delivered_notifications": crate::notifications::delivered_notification_summaries(&state.paths),
        "window_visible": attn.window_visible,
        "window_focused": attn.visible_and_focused,
        "has_unsaved_form": attn.has_unsaved_form,
        "current_route": attn.current_route,
        "active_ui_version": bundle.as_ref().map(|b| &b.version),
        "active_node_bin": bundle.as_ref().map(|b| b.node_bin.to_string_lossy()),
    }))
    .into_response()
}

pub(super) fn build_context_payload(state: &HostSharedState) -> Value {
    let cfg = state.host_config.read().unwrap().clone();
    let seed_err = state.seed_error();
    let seed_guidance = seed_err.as_deref().map(seed_error_guidance);
    let solo_state = state.effective_solo_state(&cfg);
    let solo_starting = cfg.is_solo() && solo_state.as_str() == "starting";
    let solo_failed = cfg.is_solo() && solo_state.as_str() == "failed";
    let solo_phase = if solo_starting {
        state.solo_startup_phase().map(SoloStartupPhase::as_str)
    } else {
        None
    };
    let solo_elapsed_ms = if solo_starting {
        state.solo_startup_elapsed_ms()
    } else {
        None
    };
    let solo_slow = solo_starting && solo_elapsed_ms.unwrap_or(0) >= 30_000;
    let include_logs = seed_err.is_some() || solo_failed || solo_slow;
    let host_log_tail = if include_logs {
        read_log_tail(&state.paths.host_log_path(), 4096)
    } else {
        None
    };
    let solo_log_tail = if include_logs {
        read_log_tail(&state.paths.solo_im_log_path(), 4096)
    } else {
        None
    };
    let (network_proxy_effective, network_proxy_auth_required) =
        state.network_proxy.context_fields();
    let local_node_error = state.node_supervision_error(&cfg.storage_key());
    json!({
        "im_origin": cfg.im_origin,
        "context_epoch": cfg.context_epoch,
        "platform": current_desktop_platform_id(),
        "seed_ready": state.is_seed_ready(),
        "seed_error": seed_err,
        "seed_error_guidance": seed_guidance,
        "host_log_path": state.paths.host_log_path().to_string_lossy(),
        "host_log_tail": host_log_tail,
        "solo_log_path": state.paths.solo_im_log_path().to_string_lossy(),
        "solo_log_tail": solo_log_tail,
        "pending_server_switch": state.pending_server_switch.lock().unwrap().clone(),
        "deep_link_error": state.deep_link_error.lock().unwrap().clone(),
        "workspace_mode": cfg.workspace_mode.as_str(),
        "storage_key": cfg.storage_key(),
        "solo_available": is_solo_available(state),
        "solo_startup_state": solo_state.as_str(),
        "solo_startup_error": if cfg.is_solo() { solo_state.error() } else { None },
        "solo_startup_phase": solo_phase,
        "solo_startup_elapsed_ms": solo_elapsed_ms,
        "solo_startup_timeout_secs": solo_im_health_timeout().as_secs(),
        "last_remote_im_origin": cfg.last_remote_im_origin,
        "network_proxy_effective": network_proxy_effective,
        "network_proxy_auth_required": network_proxy_auth_required,
        "local_node_error": local_node_error,
        "display_zoom_percent": crate::display_zoom::clamp_display_zoom(cfg.display_zoom_percent),
        "notification_popup_mode": cfg.notification_popup_mode.as_str(),
    })
}

pub(super) async fn handle_get_context(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    Json(build_context_payload(&state)).into_response()
}

pub(super) fn read_log_tail(path: &Path, max_bytes: usize) -> Option<String> {
    let text = crate::config::read_file_tail_utf8(path, max_bytes)?;
    let trimmed = text.trim();
    if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
}

impl HostSharedState {
    pub fn node_supervision_error(&self, storage_key: &str) -> Option<LocalNodeSupervisionError> {
        self.node_supervision_errors
            .read()
            .unwrap()
            .get(storage_key)
            .cloned()
    }

    /// Persist a workspace supervision error and notify the active window only when it changes.
    pub fn set_node_supervision_error(
        &self,
        storage_key: &str,
        error: LocalNodeSupervisionError,
    ) -> bool {
        let changed = {
            let mut errors = self.node_supervision_errors.write().unwrap();
            if errors.get(storage_key) == Some(&error) {
                false
            } else {
                errors.insert(storage_key.to_string(), error);
                true
            }
        };
        if changed && self.host_config.read().unwrap().storage_key() == storage_key {
            self.ui_bridge.notify_host_context_updated();
        }
        changed
    }

    /// Clear a workspace supervision error and notify the active window only if an error existed.
    pub fn clear_node_supervision_error(&self, storage_key: &str) -> bool {
        let removed = self
            .node_supervision_errors
            .write()
            .unwrap()
            .remove(storage_key)
            .is_some();
        if removed && self.host_config.read().unwrap().storage_key() == storage_key {
            self.ui_bridge.notify_host_context_updated();
        }
        removed
    }
}
