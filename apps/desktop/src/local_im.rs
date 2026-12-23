mod access;
mod account;
mod bootstrap;
mod configuration;
mod lan;
mod network;
mod process;
mod readiness;
mod startup;
mod tailscale;

use crate::config::{append_host_log, DesktopPaths, SOLO_STORAGE_KEY};
use crate::generated_desktop_local::LocalAdminCommand;
use crate::host_server::HostSharedState;
use crate::local_node::{
    classify_seed_error, configure_hidden_command, default_seed_archives_dir,
    resolve_active_bundle, run_local_admin_sync, ActiveBundlePaths, SeedErrorKind,
};
#[cfg(windows)]
use crate::win_job::WindowsJobObject;
pub use access::sync_solo_access_policy;
pub(crate) use account::detect_os_user_display_name;
pub use bootstrap::rebootstrap_active_solo_session;
pub use configuration::{
    read_im_service_url_from_config, read_node_id_from_config, read_primary_solo_host_node_id,
    sync_solo_connection_config_origin,
};
pub use lan::{build_lan_origins, detect_lan_ipv4_addresses, is_rfc1918_private_ipv4};
pub use network::{reconcile_or_inspect_solo_network, SoloNetworkStatus};
use process::{
    stop_managed_solo_im_blocking, terminate_os_pid_bounded, verify_solo_im_process_identity,
};
pub use readiness::solo_im_health_timeout;
use readiness::{solo_node_ready_poll_interval, solo_node_ready_timeout};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
pub use startup::start_and_rebootstrap_solo_im_process;
use std::fs;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
pub use tailscale::{
    disable_tailscale_serve_for_solo, parse_tailscale_serve_https_443, resolve_tailscale_bin,
    Https443ServeTarget,
};
use tokio::sync::watch;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SoloStartupState {
    Ready,
    Starting,
    Failed(String),
}

impl SoloStartupState {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Starting => "starting",
            Self::Failed(_) => "failed",
        }
    }

    pub fn error(&self) -> Option<String> {
        match self {
            Self::Failed(msg) => Some(msg.clone()),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SoloStartupPhase {
    PreparingRuntime,
    LaunchingIm,
    WaitingImReady,
    ConnectingNode,
}

impl SoloStartupPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PreparingRuntime => "preparing_runtime",
            Self::LaunchingIm => "launching_im",
            Self::WaitingImReady => "waiting_im_ready",
            Self::ConnectingNode => "connecting_node",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct SoloStartupProgress {
    pub phase: Option<SoloStartupPhase>,
    pub started_at: Option<Instant>,
}

impl SoloStartupProgress {
    pub fn start(phase: SoloStartupPhase) -> Self {
        Self {
            phase: Some(phase),
            started_at: Some(Instant::now()),
        }
    }

    pub fn set_phase(&mut self, phase: SoloStartupPhase) {
        self.phase = Some(phase);
        if self.started_at.is_none() {
            self.started_at = Some(Instant::now());
        }
    }

    pub fn clear(&mut self) {
        self.phase = None;
        self.started_at = None;
    }

    pub fn elapsed_ms(&self) -> Option<u64> {
        self.started_at
            .map(|started| started.elapsed().as_millis().min(u64::MAX as u128) as u64)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersistedSoloImPid {
    pub pid: u32,
    pub port: u16,
    pub entry_path: String,
    pub started_at: u64,
    pub command_hint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub process_start: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub process_image: Option<String>,
}

pub struct ManagedSoloImProcess {
    pub child: Child,
    pub stdin_guard: Option<ChildStdin>,
    pub pid: u32,
    pub port: u16,
    pub lan_enabled: bool,
    pub runtime_origin: String,
    pub bootstrap_secret: String,
    pub version_root: PathBuf,
    #[cfg(windows)]
    pub job_handle: Option<WindowsJobObject>,
}

#[derive(Debug)]
pub enum SoloStartFailure {
    Cancelled,
    Error(String),
}

impl SoloStartFailure {
    pub fn into_message(self) -> String {
        match self {
            Self::Cancelled => "本机工作区启动已取消。".to_string(),
            Self::Error(msg) => msg,
        }
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Return true when `bundle` packages `apps/im-server/lib/main.js`.
pub fn bundle_supports_solo(bundle: &ActiveBundlePaths) -> bool {
    bundle.version_root.join("apps/im-server/lib/main.js").is_file()
}

/// Return true when the current Desktop installation supports switching into Solo mode.
pub fn is_solo_available(state: &HostSharedState) -> bool {
    if !state.is_seed_ready() {
        return default_seed_archives_dir(state.seed_archives_dir.as_deref()).is_some()
            || state
                .dev_repo_root
                .as_ref()
                .is_some_and(|r| r.join("apps/im-server/lib/main.js").is_file());
    }
    let key = state.host_config.read().unwrap().storage_key();
    resolve_active_bundle(&state.paths, &key, state.dev_repo_root.as_deref())
        .map(|b| bundle_supports_solo(&b))
        .unwrap_or(false)
}

/// Return concise user-facing guidance for a Solo workspace startup failure.
pub fn solo_error_guidance(err: &str) -> &'static str {
    match classify_seed_error(err) {
        SeedErrorKind::DiskFull => {
            "本机磁盘可用空间不足，释放空间后点击「重试启动」即可继续，已有本地数据未受影响。"
        }
        SeedErrorKind::PermissionOrLocked => {
            "本机数据目录无写入权限或数据库文件被占用，请检查目录权限与安全软件拦截后点击「重试启动」，或直接连接团队服务器。"
        }
        SeedErrorKind::CorruptArchive => {
            "内置服务组件不完整或已损坏，建议重新安装官方完整安装包，或先连接团队服务器。"
        }
        SeedErrorKind::Other => {
            "本机工作区启动遇到异常，请查看下方原因与日志文件排查后点击「重试启动」，或直接连接团队服务器。"
        }
    }
}

/// Inspect `<nano_install_root>/solo-im/.solo-im.pid`, verify PID liveness and `im-server` command identity,
/// terminate any leftover Solo IM process from a prior crash, and clean up the PID marker.
pub fn reap_persisted_solo_im(paths: &DesktopPaths) {
    let pid_path = paths.solo_im_pid_path();
    let Ok(raw) = fs::read_to_string(&pid_path) else {
        return;
    };
    if let Ok(info) = serde_json::from_str::<PersistedSoloImPid>(&raw) {
        if crate::is_os_pid_alive(info.pid) && verify_solo_im_process_identity(&info, paths) {
            append_host_log(
                Some(paths),
                "INFO",
                &format!(
                    "Reaping stale Solo IM process pid={} port={}",
                    info.pid, info.port
                ),
            );
            terminate_os_pid_bounded(info.pid, Duration::from_secs(5));
        }
        if let Ok(cfg_raw) = fs::read_to_string(paths.host_config_path()) {
            if let Ok(cfg) = serde_json::from_str::<crate::config::PersistedHostConfig>(&cfg_raw) {
                if cfg.solo_tailscale_enabled {
                    if let Some(bin) = resolve_tailscale_bin() {
                        let mut cmd = Command::new(&bin);
                        configure_hidden_command(&mut cmd);
                        if let Ok(out) = cmd.args(["serve", "status", "--json"]).output() {
                            if out.status.success() {
                                if let Ok(v) = serde_json::from_slice::<Value>(&out.stdout) {
                                    if let Https443ServeTarget::LocalLoopbackPort(p) =
                                        parse_tailscale_serve_https_443(&v)
                                    {
                                        if p == info.port || p == cfg.solo_im_port {
                                            let mut off_cmd = Command::new(&bin);
                                            configure_hidden_command(&mut off_cmd);
                                            let _ = off_cmd
                                                .args(["serve", "--https=443", "off"])
                                                .output();
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    let _ = fs::remove_file(&pid_path);
}

/// Gracefully stop the currently supervised Solo IM child process (if any) and clean `.solo-im.pid`.
pub async fn stop_active_solo_im(state: &HostSharedState) {
    let disconnect_solo_ws = state
        .session_tx
        .borrow()
        .as_ref()
        .is_some_and(|s| s.storage_key == SOLO_STORAGE_KEY);
    if disconnect_solo_ws {
        state.set_notification_session(None);
    }
    let active = state.solo_im.lock().unwrap().take();
    let paths = state.paths.clone();
    let _ = tokio::task::spawn_blocking(move || {
        if let Some(proc) = active {
            stop_managed_solo_im_blocking(proc, &paths);
        } else {
            reap_persisted_solo_im(&paths);
        }
    })
    .await;
}

fn is_cancelled(rx: Option<&watch::Receiver<bool>>) -> bool {
    crate::quit::started().is_some() || rx.is_some_and(|r| *r.borrow())
}

/// Start Solo IM from `bundle`, wait for `/health`, bootstrap the `"solo://local"` session,
/// bind/start the local Solo Node (`connections/solo-local`) unless explicitly `user_stopped`,
/// and reconcile Tailscale `serve` + `PUT /im/v1/auth/solo-access-policy`.
pub async fn start_and_bootstrap_solo_for_bundle(
    state: &Arc<HostSharedState>,
    bundle: &ActiveBundlePaths,
    mut cancel_rx: Option<watch::Receiver<bool>>,
) -> Result<(), SoloStartFailure> {
    let (session_view, old_port) =
        start_and_rebootstrap_solo_im_process(state, bundle, cancel_rx.clone()).await?;
    let runtime_origin = state.active_solo_runtime_origin();

    let access_token = session_view["access_token"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let user_id = session_view["user"]["id"].as_str().unwrap_or("");
    let owner_id = session_view["user"]["owner_id"]
        .as_str()
        .unwrap_or(user_id)
        .to_string();

    // Respect `user_stopped == true` if the user previously stopped the local node manually.
    let user_stopped = fs::read_to_string(state.paths.solo_connection_dir().join(".desktop-active.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v["user_stopped"].as_bool())
        .unwrap_or(false);

    if !user_stopped {
        if !is_cancelled(cancel_rx.as_ref()) {
            state.set_solo_startup_phase(SoloStartupPhase::ConnectingNode);
        }
        let state_for_node = state.clone();
        let bundle_clone = bundle.clone();
        let origin_for_node = runtime_origin.clone();
        let connect_handle = tokio::task::spawn_blocking(move || -> Result<bool, String> {
            let lock = state_for_node.node_lifecycle_lock(SOLO_STORAGE_KEY);
            let _guard = lock.lock().unwrap();
            let active_meta = json!({
                "version": bundle_clone.version,
                "sha256": bundle_clone.sha256,
                "version_root": bundle_clone.version_root.to_string_lossy(),
                "ui_root": bundle_clone.version_root.join("ui").to_string_lossy(),
            });
            let out = run_local_admin_sync(
                &state_for_node.paths,
                &bundle_clone,
                &origin_for_node,
                LocalAdminCommand::Connect,
                Some(&owner_id),
                None,
                Some(&json!({
                    "access_token": access_token,
                    "confirm_transfer": true,
                    "active_metadata": active_meta,
                })),
                Some(SOLO_STORAGE_KEY),
            )?;
            if !out.ok {
                let detail = out.body["detail"]
                    .as_str()
                    .unwrap_or("本机助手节点自动连接失败");
                return Err(format!("本机节点启动失败：{}", detail));
            }
            let desired_autostart = out.body["autostart"].as_bool().unwrap_or(true);
            if !cfg!(test) || state_for_node.paths.is_isolated_autostart() {
                let _ = crate::host_server::register_login(&state_for_node, desired_autostart);
                state_for_node.ui_bridge.login_autostart_changed(
                    crate::autostart::get_desktop_login_autostart(&state_for_node.paths),
                );
            }
            Ok(out.body["ready"].as_bool() == Some(true))
        });

        tokio::pin!(connect_handle);
        let connect_outcome = if let Some(ref mut rx) = cancel_rx {
            tokio::select! {
                _ = rx.changed() => {
                    if *rx.borrow() {
                        crate::host_server::stop_solo_node_only(state).await;
                        stop_active_solo_im(state).await;
                        return Err(SoloStartFailure::Cancelled);
                    }
                    (&mut connect_handle).await.map_err(|e| e.to_string()).and_then(|r| r)
                }
                joined = &mut connect_handle => joined.map_err(|e| e.to_string()).and_then(|r| r),
            }
        } else {
            connect_handle.await.map_err(|e| e.to_string()).and_then(|r| r)
        };

        let already_ready = match connect_outcome {
            Ok(ready) => ready,
            Err(err) => {
                crate::host_server::stop_solo_node_only(state).await;
                stop_active_solo_im(state).await;
                return Err(SoloStartFailure::Error(err));
            }
        };

        // `manageGateway(..., 'ensure-started')` acknowledges process spawn immediately while DSH
        // boots and completes its WebSocket `node.register` handshake with Solo IM (~1-3s, longer on slow disks/AV).
        let gw_state_path = state.paths.solo_connection_dir().join(".gateway-state.json");
        if !(already_ready && !gw_state_path.exists()) {
            let node_ready_timeout = solo_node_ready_timeout();
            let node_ready_started = std::time::Instant::now();
            let deadline = node_ready_started + node_ready_timeout;
            let mut node_online = false;
            while let Some(remaining) = deadline.checked_duration_since(std::time::Instant::now()) {
                if remaining.is_zero() {
                    break;
                }
                if is_cancelled(cancel_rx.as_ref()) {
                    crate::host_server::stop_solo_node_only(state).await;
                    stop_active_solo_im(state).await;
                    return Err(SoloStartFailure::Cancelled);
                }
                if let Ok(raw) = fs::read_to_string(&gw_state_path) {
                    if let Ok(gw) = serde_json::from_str::<Value>(&raw) {
                        if gw["ready"].as_bool() == Some(true)
                            && gw["connected"].as_bool() == Some(true)
                        {
                            node_online = true;
                            break;
                        }
                    }
                }
                let poll_delay = solo_node_ready_poll_interval(node_ready_started.elapsed()).min(remaining);
                if let Some(ref mut rx) = cancel_rx {
                    tokio::select! {
                        _ = rx.changed() => {
                            if *rx.borrow() {
                                crate::host_server::stop_solo_node_only(state).await;
                                stop_active_solo_im(state).await;
                                return Err(SoloStartFailure::Cancelled);
                            }
                        }
                        _ = tokio::time::sleep(poll_delay) => {}
                    }
                } else {
                    tokio::time::sleep(poll_delay).await;
                }
            }
            if !node_online {
                crate::host_server::stop_solo_node_only(state).await;
                stop_active_solo_im(state).await;
                return Err(SoloStartFailure::Error(format!(
                    "本机节点未能在预期时间内就绪（{} 秒）。",
                    node_ready_timeout.as_secs()
                )));
            }
        }
    }

    let net_status = reconcile_or_inspect_solo_network(state, true, Some(old_port)).await;
    sync_solo_access_policy(state, &net_status).await;

    Ok(())
}

/// Idempotently connect `Solo Node` in the background when switching back to an already-running Solo IM
/// whose `connections/solo-local/.desktop-active.json` was not yet bound (e.g. switched away mid-initial-setup).
pub fn ensure_solo_node_connected_background(state: Arc<HostSharedState>) {
    tokio::spawn(async move {
        if !state.is_solo_process_running() {
            return;
        }
        let active_path = state.paths.solo_connection_dir().join(".desktop-active.json");
        if active_path.is_file() {
            return;
        }
        let Ok((session_view, _)) = rebootstrap_active_solo_session(&state).await else {
            return;
        };
        let access_token = session_view["access_token"]
            .as_str()
            .unwrap_or("")
            .to_string();
        let user_id = session_view["user"]["id"].as_str().unwrap_or("");
        let owner_id = session_view["user"]["owner_id"]
            .as_str()
            .unwrap_or(user_id)
            .to_string();
        if access_token.is_empty() || owner_id.is_empty() {
            return;
        }
        let Ok(bundle) = resolve_active_bundle(
            &state.paths,
            SOLO_STORAGE_KEY,
            state.dev_repo_root.as_deref(),
        ) else {
            return;
        };
        let runtime_origin = state.active_solo_runtime_origin();
        let state_for_node = state.clone();
        let connected = tokio::task::spawn_blocking(move || {
            let lock = state_for_node.node_lifecycle_lock(SOLO_STORAGE_KEY);
            let _guard = lock.lock().unwrap();
            if state_for_node
                .paths
                .solo_connection_dir()
                .join(".desktop-active.json")
                .is_file()
            {
                return true;
            }
            let active_meta = json!({
                "version": bundle.version,
                "sha256": bundle.sha256,
                "version_root": bundle.version_root.to_string_lossy(),
                "ui_root": bundle.version_root.join("ui").to_string_lossy(),
            });
            run_local_admin_sync(
                &state_for_node.paths,
                &bundle,
                &runtime_origin,
                LocalAdminCommand::Connect,
                Some(&owner_id),
                None,
                Some(&json!({
                    "access_token": access_token,
                    "confirm_transfer": true,
                    "active_metadata": active_meta,
                })),
                Some(SOLO_STORAGE_KEY),
            )
            .is_ok_and(|out| out.ok)
        })
        .await
        .unwrap_or(false);
        if connected {
            let net_status = reconcile_or_inspect_solo_network(&state, true, None).await;
            sync_solo_access_policy(&state, &net_status).await;
        }
    });
}

/// Asynchronously supervise Solo IM + Solo Node startup under `solo_transition_lock` (foreground or background keep-alive).
pub fn spawn_solo_workspace_startup(state: Arc<HostSharedState>) {
    let had_returning_solo_session = state.has_returning_solo_session();
    let (cancel_tx, cancel_rx) = watch::channel(false);
    if let Some(prev_cancel) = state.solo_start_cancel.lock().unwrap().replace(cancel_tx) {
        let _ = prev_cancel.send(true);
    }
    *state.solo_status.write().unwrap() = SoloStartupState::Starting;
    state.begin_solo_startup_progress(SoloStartupPhase::PreparingRuntime);
    let _ = crate::host_server::write_host_state_snapshot(&state);

    tokio::spawn(async move {
        let _guard = state.solo_transition_lock.lock().await;
        let solo_db_exists = state.paths.solo_im_db_path().is_file();
        if *cancel_rx.borrow()
            || !state
                .host_config
                .read()
                .unwrap()
                .should_keep_solo_running(solo_db_exists)
        {
            return;
        }
        *state.solo_status.write().unwrap() = SoloStartupState::Starting;
        state.begin_solo_startup_progress(SoloStartupPhase::PreparingRuntime);
        let _ = crate::host_server::write_host_state_snapshot(&state);
        let bundle = match resolve_active_bundle(
            &state.paths,
            SOLO_STORAGE_KEY,
            state.dev_repo_root.as_deref(),
        ) {
            Ok(b) => b,
            Err(err) => {
                if *cancel_rx.borrow() {
                    return;
                }
                append_host_log(
                    Some(&state.paths),
                    "ERROR",
                    &format!("Resolve active bundle for Solo failed: {}", err),
                );
                *state.solo_status.write().unwrap() = SoloStartupState::Failed(err);
                state.clear_solo_startup_progress();
                let _ = crate::host_server::write_host_state_snapshot(&state);
                state.ui_bridge.notify_host_context_updated();
                return;
            }
        };

        let mut outcome =
            start_and_bootstrap_solo_for_bundle(&state, &bundle, Some(cancel_rx.clone())).await;
        if !*cancel_rx.borrow()
            && matches!(outcome, Err(SoloStartFailure::Error(_)))
            && crate::updater::rollback_startup_promotion_if_needed(&state, SOLO_STORAGE_KEY)
        {
            if let Ok(restored_bundle) = resolve_active_bundle(
                &state.paths,
                SOLO_STORAGE_KEY,
                state.dev_repo_root.as_deref(),
            ) {
                outcome = start_and_bootstrap_solo_for_bundle(
                    &state,
                    &restored_bundle,
                    Some(cancel_rx.clone()),
                )
                .await;
            }
        }

        if *cancel_rx.borrow() {
            return;
        }

        match outcome {
            Ok(()) => {
                crate::updater::clear_startup_promotion_backup(&state, SOLO_STORAGE_KEY);
                *state.solo_status.write().unwrap() = SoloStartupState::Ready;
                state.clear_solo_startup_progress();
                let _ = crate::host_server::write_host_state_snapshot(&state);
                let foreground_is_solo = state.host_config.read().unwrap().is_solo();
                if foreground_is_solo {
                    let runtime_origin = state.active_solo_runtime_origin();
                    let daemon_session = state
                        .sessions
                        .read()
                        .unwrap()
                        .by_origin
                        .get(SOLO_STORAGE_KEY)
                        .cloned()
                        .map(|session| crate::notifications::ActiveDaemonSession {
                            storage_key: SOLO_STORAGE_KEY.to_string(),
                            im_origin: runtime_origin,
                            session,
                        });
                    state.set_notification_session(daemon_session);
                    state.ui_bridge.notify_host_context_updated();
                    // Returning Solo users are already browsing the live React SPA in `offline_cached`
                    // mode; skip hard webview reload so the SPA upgrades in-place without losing drafts.
                    if !had_returning_solo_session {
                        state.ui_bridge.reload_webview(None);
                    }
                } else {
                    state.ui_bridge.notify_host_context_updated();
                }
            }
            Err(SoloStartFailure::Cancelled) => {}
            Err(SoloStartFailure::Error(msg)) => {
                append_host_log(
                    Some(&state.paths),
                    "ERROR",
                    &format!("Solo workspace startup failed: {}", msg),
                );
                *state.solo_status.write().unwrap() = SoloStartupState::Failed(msg);
                state.clear_solo_startup_progress();
                let _ = crate::host_server::write_host_state_snapshot(&state);
                state.ui_bridge.notify_host_context_updated();
            }
        }
    });
}


#[cfg(test)]
mod tests;
