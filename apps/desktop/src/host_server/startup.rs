use super::diagnostics::build_context_payload;
use super::*;

pub(super) fn load_or_init_host_config(
    paths: &DesktopPaths,
    seed_archives_dir: Option<&Path>,
    dev_repo_root: Option<&Path>,
    override_origin: Option<&str>,
    initial_deep_link: Option<&str>,
) -> PersistedHostConfig {
    let fallback_origin = resolve_default_im_origin(paths, seed_archives_dir);
    let preset_origin = resolve_preset_default_im_origin(paths, seed_archives_dir);
    let valid_connect_deep_link = initial_deep_link.is_some_and(|dl| {
        matches!(
            classify_deep_link_connect(dl),
            DeepLinkConnectOutcome::Valid { .. }
        )
    });

    let mut cfg = match fs::read_to_string(paths.host_config_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<PersistedHostConfig>(&raw).ok())
    {
        Some(mut disk_cfg) => {
            if disk_cfg.solo_im_port == 0 {
                disk_cfg.solo_im_port = DEFAULT_SOLO_IM_PORT;
            }
            if disk_cfg.is_solo() {
                disk_cfg.im_origin = disk_cfg.runtime_im_origin();
            } else {
                match normalize_im_origin(&disk_cfg.im_origin) {
                    Ok(valid) => disk_cfg.im_origin = valid,
                    Err(reason) => {
                        append_host_log(
                            Some(paths),
                            "WARN",
                            &format!(
                                "Resetting invalid persisted im_origin '{}' to '{}': {}",
                                disk_cfg.im_origin, fallback_origin, reason
                            ),
                        );
                        disk_cfg.im_origin = fallback_origin.clone();
                        disk_cfg.context_epoch = disk_cfg.context_epoch.saturating_add(1);
                    }
                }
            }
            disk_cfg
        }
        None => {
            let can_run_solo = crate::local_node::default_seed_archives_dir(seed_archives_dir)
                .is_some()
                || resolve_active_bundle(paths, SOLO_STORAGE_KEY, dev_repo_root)
                    .map(|b| bundle_supports_solo(&b))
                    .unwrap_or(false);
            if valid_connect_deep_link {
                PersistedHostConfig {
                    persisted_port: 0,
                    im_origin: fallback_origin,
                    context_epoch: 1,
                    workspace_mode: WorkspaceMode::Remote,
                    solo_im_port: DEFAULT_SOLO_IM_PORT,
                    last_remote_im_origin: preset_origin,
                    solo_lan_enabled: false,
                    solo_tailscale_enabled: false,
                    workspaces_initialized: false,
                    saved_workspaces: Vec::new(),
                    display_zoom_percent: crate::display_zoom::DEFAULT_DISPLAY_ZOOM_PERCENT,
                    display_locale: None,
                    notification_popup_mode: crate::config::DesktopNotificationPopupMode::All,
                    last_active_notification_popup_mode: crate::config::DesktopNotificationPopupMode::All,
                }
            } else if let Some(preset) = preset_origin {
                PersistedHostConfig {
                    persisted_port: 0,
                    im_origin: preset.clone(),
                    context_epoch: 1,
                    workspace_mode: WorkspaceMode::Remote,
                    solo_im_port: DEFAULT_SOLO_IM_PORT,
                    last_remote_im_origin: Some(preset),
                    solo_lan_enabled: false,
                    solo_tailscale_enabled: false,
                    workspaces_initialized: false,
                    saved_workspaces: Vec::new(),
                    display_zoom_percent: crate::display_zoom::DEFAULT_DISPLAY_ZOOM_PERCENT,
                    display_locale: None,
                    notification_popup_mode: crate::config::DesktopNotificationPopupMode::All,
                    last_active_notification_popup_mode: crate::config::DesktopNotificationPopupMode::All,
                }
            } else if can_run_solo {
                PersistedHostConfig {
                    persisted_port: 0,
                    im_origin: format!("http://127.0.0.1:{}", DEFAULT_SOLO_IM_PORT),
                    context_epoch: 1,
                    workspace_mode: WorkspaceMode::Solo,
                    solo_im_port: DEFAULT_SOLO_IM_PORT,
                    last_remote_im_origin: None,
                    solo_lan_enabled: false,
                    solo_tailscale_enabled: false,
                    workspaces_initialized: false,
                    saved_workspaces: Vec::new(),
                    display_zoom_percent: crate::display_zoom::DEFAULT_DISPLAY_ZOOM_PERCENT,
                    display_locale: None,
                    notification_popup_mode: crate::config::DesktopNotificationPopupMode::All,
                    last_active_notification_popup_mode: crate::config::DesktopNotificationPopupMode::All,
                }
            } else {
                PersistedHostConfig {
                    persisted_port: 0,
                    im_origin: fallback_origin,
                    context_epoch: 1,
                    workspace_mode: WorkspaceMode::Remote,
                    solo_im_port: DEFAULT_SOLO_IM_PORT,
                    last_remote_im_origin: None,
                    solo_lan_enabled: false,
                    solo_tailscale_enabled: false,
                    workspaces_initialized: false,
                    saved_workspaces: Vec::new(),
                    display_zoom_percent: crate::display_zoom::DEFAULT_DISPLAY_ZOOM_PERCENT,
                    display_locale: None,
                    notification_popup_mode: crate::config::DesktopNotificationPopupMode::All,
                    last_active_notification_popup_mode: crate::config::DesktopNotificationPopupMode::All,
                }
            }
        }
    };
    if let Some(origin) = override_origin {
        if let Ok(norm) = normalize_im_origin(origin) {
            if cfg.workspace_mode != WorkspaceMode::Remote || cfg.im_origin != norm {
                cfg.workspace_mode = WorkspaceMode::Remote;
                cfg.im_origin = norm.clone();
                cfg.context_epoch += 1;
            }
            cfg.last_remote_im_origin = Some(norm.clone());
            if cfg.workspaces_initialized {
                cfg.upsert_workspace(&cfg.storage_key(), WorkspaceMode::Remote, &norm, None, now_secs());
            }
        }
    }
    if cfg.context_epoch == 0 {
        cfg.context_epoch = 1;
    }
    cfg
}

pub fn spawn_seed_unpack_worker(state: Arc<HostSharedState>) {
    let rt_handle = tokio::runtime::Handle::try_current().ok();
    std::thread::spawn(move || {
        match ensure_seed_bundle_installed(&state.paths, state.seed_archives_dir.as_deref()) {
            Ok(_) => {
                *state.seed_status.write().unwrap() = SeedPreparationState::Ready;
                let cfg = state.host_config.read().unwrap().clone();
                let storage_key = cfg.storage_key();
                let _ = reconcile_webview_ui_cache(
                    &state.paths,
                    &storage_key,
                    state.dev_repo_root.as_deref(),
                    state.seed_archives_dir.as_deref(),
                );
                let _ = write_host_state_snapshot(&state);
                if cfg.is_solo() {
                    if let Some(ref handle) = rt_handle {
                        let _enter = handle.enter();
                        spawn_solo_workspace_startup(state.clone());
                    }
                    state.ui_bridge.notify_host_context_updated();
                    if state.can_boot_solo_offline_cache(&cfg) {
                        state.ui_bridge.reload_webview(None);
                    }
                } else {
                    state.ui_bridge.reload_webview(None);
                    if cfg.should_keep_solo_running(state.paths.solo_im_db_path().is_file())
                        && is_solo_available(&state)
                    {
                        if let Some(ref handle) = rt_handle {
                            let _enter = handle.enter();
                            spawn_solo_workspace_startup(state.clone());
                        }
                    }
                }
            }
            Err(err) => {
                append_host_log(
                    Some(&state.paths),
                    "ERROR",
                    &format!("Seed bundle preparation failed: {}", err),
                );
                *state.seed_status.write().unwrap() = SeedPreparationState::Failed(err);
                let _ = write_host_state_snapshot(&state);
            }
        }
    });
}

pub(super) fn load_sessions(paths: &DesktopPaths) -> StoredSessionsFile {
    fs::read_to_string(paths.sessions_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<StoredSessionsFile>(&raw).ok())
        .unwrap_or_default()
}

pub(super) async fn bind_persisted_loopback(preferred_port: u16) -> Result<(TcpListener, u16), String> {
    if preferred_port > 0 {
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", preferred_port)).await {
            let port = listener.local_addr().map_err(|e| e.to_string())?.port();
            return Ok((listener, port));
        }
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| format!("Failed to bind loopback server: {}", e))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    Ok((listener, port))
}

pub(super) async fn handle_solo_retry(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let can_retry = state.is_seed_ready()
        && state.host_config.read().unwrap().is_solo()
        && matches!(
            *state.solo_status.read().unwrap(),
            SoloStartupState::Failed(_) | SoloStartupState::Starting
        );
    if can_retry {
        spawn_solo_workspace_startup(state.clone());
    }
    Json(build_context_payload(&state)).into_response()
}

pub(super) async fn handle_seed_retry(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let should_spawn = {
        let mut guard = state.seed_status.write().unwrap();
        if matches!(*guard, SeedPreparationState::Failed(_)) {
            *guard = SeedPreparationState::Preparing;
            true
        } else {
            false
        }
    };
    if should_spawn {
        spawn_seed_unpack_worker(state.clone());
    }
    Json(build_context_payload(&state)).into_response()
}

pub(super) fn require_seed_ready(state: &HostSharedState) -> Result<(), Response> {
    if !state.is_seed_ready() {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "code": "seed_preparing",
                "detail": state.seed_error().unwrap_or_else(|| "本机运行环境正在初始化，请稍候片刻".to_string()),
            })),
        )
            .into_response());
    }
    Ok(())
}

/// Fast-fail Solo upstream IM/auth/WS traffic with 503 while local Solo IM is starting or failed
/// so returning-user offline-cached SPA boots in <1s without waiting on slow loopback TCP retries.
pub(super) fn solo_startup_unavailable_detail(state: &HostSharedState, storage_key: &str) -> Option<String> {
    if storage_key != SOLO_STORAGE_KEY {
        return None;
    }
    match state.solo_status.read().unwrap().clone() {
        SoloStartupState::Ready => None,
        SoloStartupState::Starting => {
            Some("Local Solo workspace is starting; cached mode active".to_string())
        }
        SoloStartupState::Failed(err) => {
            Some(format!("Local Solo workspace failed to start: {}", err))
        }
    }
}

impl HostSharedState {
    pub fn is_seed_ready(&self) -> bool {
        matches!(*self.seed_status.read().unwrap(), SeedPreparationState::Ready)
    }

    pub fn seed_error(&self) -> Option<String> {
        match &*self.seed_status.read().unwrap() {
            SeedPreparationState::Failed(msg) => Some(msg.clone()),
            _ => None,
        }
    }

    pub fn is_solo_ready(&self) -> bool {
        matches!(*self.solo_status.read().unwrap(), SoloStartupState::Ready)
    }

    pub(crate) fn set_solo_ready(&self) {
        *self.solo_status.write().unwrap() = SoloStartupState::Ready;
        self.clear_solo_startup_progress();
        let _ = write_host_state_snapshot(self);
    }

    pub(crate) fn set_solo_failed(&self, msg: String) {
        *self.solo_status.write().unwrap() = SoloStartupState::Failed(msg);
        self.clear_solo_startup_progress();
        let _ = write_host_state_snapshot(self);
    }

    pub(crate) fn begin_solo_startup_progress(&self, phase: SoloStartupPhase) {
        *self.solo_startup_progress.write().unwrap() = SoloStartupProgress::start(phase);
    }

    pub(crate) fn set_solo_startup_phase(&self, phase: SoloStartupPhase) {
        self.solo_startup_progress.write().unwrap().set_phase(phase);
    }

    pub(crate) fn clear_solo_startup_progress(&self) {
        self.solo_startup_progress.write().unwrap().clear();
    }

    pub fn solo_startup_phase(&self) -> Option<SoloStartupPhase> {
        self.solo_startup_progress.read().unwrap().phase
    }

    pub fn solo_startup_elapsed_ms(&self) -> Option<u64> {
        self.solo_startup_progress.read().unwrap().elapsed_ms()
    }

    pub fn solo_error(&self) -> Option<String> {
        self.solo_status.read().unwrap().error()
    }

    pub fn is_solo_update_paused(&self) -> bool {
        self.solo_update_paused
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn effective_solo_state(&self, cfg: &PersistedHostConfig) -> SoloStartupState {
        if cfg.is_solo() {
            self.solo_status.read().unwrap().clone()
        } else {
            SoloStartupState::Ready
        }
    }

    pub fn is_workspace_ready(&self, cfg: &PersistedHostConfig) -> bool {
        self.is_seed_ready() && (!cfg.is_solo() || self.is_solo_ready())
    }

    /// Return true when `sessions.json` already holds a valid, active persisted Solo user profile
    /// so returning Solo users can boot directly into the cached React SPA while local IM starts.
    pub fn has_returning_solo_session(&self) -> bool {
        let cfg = self.host_config.read().unwrap().clone();
        let sessions = self.sessions.read().unwrap();
        let Some(entry) = sessions.by_origin.get(SOLO_STORAGE_KEY) else {
            return false;
        };
        if entry.refresh_token.trim().is_empty() {
            return false;
        }
        let Some(ref cached_user) = entry.cached_user else {
            return false;
        };
        if cached_user.get("membership_status").and_then(Value::as_str) != Some("active") {
            return false;
        }
        let probe_origin = if cfg.im_origin.trim().is_empty() {
            cfg.solo_runtime_im_origin()
        } else {
            cfg.im_origin.clone()
        };
        generated_desktop_local::valid_desktop_boot(&json!({
            "imOrigin": probe_origin,
            "contextEpoch": cfg.context_epoch,
            "platform": current_desktop_platform_id(),
            "hasStoredSession": true,
            "cachedUser": cached_user,
        }))
    }

    /// Return true when active Solo mode can skip the blocking splash page and serve the React SPA
    /// directly into `offline_cached` mode while local Solo IM finishes starting in the background.
    pub fn can_boot_solo_offline_cache(&self, cfg: &PersistedHostConfig) -> bool {
        cfg.is_solo() && self.is_seed_ready() && self.has_returning_solo_session()
    }

    pub fn is_solo_process_running(&self) -> bool {
        let mut guard = self.solo_im.lock().unwrap();
        if let Some(proc) = guard.as_mut() {
            return proc.child.try_wait().ok().flatten().is_none();
        }
        false
    }

    pub fn active_solo_runtime_origin(&self) -> String {
        if let Some(ref proc) = *self.solo_im.lock().unwrap() {
            return proc.runtime_origin.clone();
        }
        self.host_config.read().unwrap().solo_runtime_im_origin()
    }
}
