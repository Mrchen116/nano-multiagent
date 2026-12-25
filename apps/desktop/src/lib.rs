pub mod generated_desktop_local;
use crate::generated_desktop_local::LocalAdminCommand;
pub mod autostart;
pub mod config;
pub mod display_zoom;
mod file_io;
mod image_viewer_window;
pub mod generated_contracts;
pub mod host_server;
pub mod local_im;
pub mod local_node;
#[cfg(target_os = "macos")]
mod mac_update;
#[cfg(target_os = "macos")]
pub(crate) mod macos_window_host;
pub mod network_proxy;
pub mod notifications;
mod read_history;
mod quit;
pub mod sidebar_browser;
pub mod sidebar_state;
pub mod sidebar_terminal;
pub mod tray;
pub mod updater;
pub mod win_job;

use crate::config::{
    append_host_log, local_node_bridge_endpoint, write_private_json, DesktopCliOptions,
    DesktopPaths, HostRuntimeStateFile, InstanceLock,
};
#[cfg(any(target_os = "macos", target_os = "ios"))]
use crate::host_server::handle_deep_link_url;
use crate::host_server::{ping_local_bridge, start_host_server_full};
use crate::local_node::{resolve_active_bundle, run_local_admin_sync, stop_all_managed_local_nodes};
use crate::notifications::NoopUiBridge;
use crate::tray::{install_system_tray, TauriUiCoordinator};
use serde_json::json;
use std::fs;
use std::path::Path;
#[cfg(target_os = "macos")]
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

const DESKTOP_QUIT_GRACE: Duration = Duration::from_secs(10);
#[cfg(target_os = "macos")]
use tauri::Manager;
use tauri::RunEvent;

#[cfg(target_os = "windows")]
fn allow_foreground_activation(pid: u32) {
    #[link(name = "user32")]
    extern "system" {
        fn AllowSetForegroundWindow(dw_process_id: u32) -> i32;
    }
    if pid > 0 {
        unsafe {
            let _ = AllowSetForegroundWindow(pid);
        }
    }
}

pub(crate) fn is_os_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(unix)]
    {
        extern "C" {
            fn kill(pid: std::os::raw::c_int, sig: std::os::raw::c_int) -> std::os::raw::c_int;
        }
        let Ok(c_pid) = std::os::raw::c_int::try_from(pid) else {
            return false;
        };
        let rc = unsafe { kill(c_pid, 0) };
        if rc == 0 {
            return true;
        }
        std::io::Error::last_os_error().raw_os_error() == Some(1)
    }
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(
                dw_desired_access: u32,
                b_inherit_handle: i32,
                dw_process_id: u32,
            ) -> *mut std::ffi::c_void;
            fn WaitForSingleObject(h_handle: *mut std::ffi::c_void, dw_milliseconds: u32) -> u32;
            fn CloseHandle(h_object: *mut std::ffi::c_void) -> i32;
        }
        const SYNCHRONIZE_AND_QUERY_LIMITED: u32 = 0x0010_1000;
        const WAIT_TIMEOUT: u32 = 258;
        unsafe {
            let handle = OpenProcess(SYNCHRONIZE_AND_QUERY_LIMITED, 0, pid);
            if handle.is_null() {
                return false;
            }
            let wait_rc = WaitForSingleObject(handle, 0);
            let _ = CloseHandle(handle);
            wait_rc == WAIT_TIMEOUT
        }
    }
}

fn lock_owner_metadata_dir(lock_dir: &Path) -> std::path::PathBuf {
    lock_dir
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(".gateway-owner")
}

fn lock_owner_sidecar_path(lock_dir: &Path) -> std::path::PathBuf {
    let base = lock_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(".gateway-lifecycle.lock");
    lock_owner_metadata_dir(lock_dir).join(format!("{base}.json"))
}

fn lock_transition_guard_path(lock_dir: &Path) -> std::path::PathBuf {
    let base = lock_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(".gateway-lifecycle.lock");
    lock_owner_metadata_dir(lock_dir).join(format!("{base}.guard"))
}

/// Read-only check returning true only when `.gateway-lifecycle.lock` is actively transitioning
/// or held by a live process with a fresh heartbeat. Never mutates lock directories from Rust;
/// `apps/node` reaps dead locks atomically under `.gateway-owner/<lock>.guard`.
pub(crate) fn is_active_gateway_lifecycle_lock(lock_dir: &Path) -> bool {
    let guard_dir = lock_transition_guard_path(lock_dir);
    if let Ok(g_meta) = fs::metadata(&guard_dir) {
        let g_age = g_meta
            .modified()
            .ok()
            .and_then(|t| t.elapsed().ok())
            .unwrap_or(Duration::ZERO);
        if g_age <= Duration::from_secs(5) {
            return true;
        }
    }
    let Ok(meta) = fs::metadata(lock_dir) else {
        return false;
    };
    let age = meta
        .modified()
        .ok()
        .and_then(|t| t.elapsed().ok())
        .unwrap_or(Duration::ZERO);
    let owner_path = lock_owner_sidecar_path(lock_dir);
    if let Ok(raw) = fs::read_to_string(&owner_path) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(pid) = val["pid"]
                .as_u64()
                .and_then(|p| u32::try_from(p).ok())
                .filter(|p| *p > 0)
            {
                if !is_os_pid_alive(pid) {
                    return false;
                }
                // `proper-lockfile` refreshes directory mtime every 1s; if mtime stalled for >15s
                // (e.g. zombie or reassigned PID), let `manageGateway` verify `process_start` and reap.
                return age <= Duration::from_secs(15);
            }
        }
        return age <= Duration::from_secs(5);
    }
    age <= Duration::from_secs(5)
}

fn ensure_foreground_startup_window<T>(
    start_in_background: bool,
    host_state_path: &Path,
    open_window: impl FnOnce() -> Result<T, String>,
) -> Result<(), String> {
    if start_in_background {
        return Ok(());
    }
    if let Err(err) = open_window() {
        let _ = fs::remove_file(host_state_path);
        return Err(err);
    }
    Ok(())
}

fn try_read_live_host_state(paths: &DesktopPaths) -> Option<HostRuntimeStateFile> {
    let raw = fs::read_to_string(paths.host_state_path()).ok()?;
    serde_json::from_str::<HostRuntimeStateFile>(&raw).ok()
}

fn forward_to_running_instance(
    paths: &DesktopPaths,
    cli: &DesktopCliOptions,
    stop_deadline: Option<std::time::Instant>,
) -> Result<bool, String> {
    let Some(existing) = try_read_live_host_state(paths) else {
        return Ok(false);
    };
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;

    rt.block_on(async move {
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| e.to_string())?;

        let origin = format!("http://127.0.0.1:{}", existing.port);
        if let Some(deadline) = stop_deadline {
            return Ok(host_server::desktop_http::INTERNAL_SHUTDOWN.request(&client, &origin)
                .header("x-crewden-reload-token", &existing.reload_token)
                .timeout(deadline.saturating_duration_since(std::time::Instant::now()).min(Duration::from_secs(1)))
                .send()
                .await
                .is_ok_and(|response| response.status().is_success()));
        }

        let Ok(status_res) = host_server::desktop_http::INTERNAL_STATUS.request(&client, &origin)
            .header("x-crewden-reload-token", &existing.reload_token)
            .send()
            .await
        else {
            return Ok(false);
        };
        if !status_res.status().is_success() {
            return Ok(false);
        }
        let status_json = status_res.json::<serde_json::Value>().await.ok();
        let _live_pid = status_json
            .as_ref()
            .and_then(|v| v["pid"].as_u64())
            .and_then(|p| u32::try_from(p).ok())
            .unwrap_or(existing.pid);
        #[cfg(target_os = "windows")]
        allow_foreground_activation(_live_pid);

        let _ = host_server::desktop_http::INTERNAL_DEEP_LINK.request(&client, &origin, &json!({
                "url": cli.deep_link_url,
            }))
            .header("x-crewden-reload-token", &existing.reload_token)
            .send()
            .await;
        Ok(true)
    })
}

struct WorkspaceSupervisionSlot {
    owner: String,
    first_check: bool,
    expected_running: bool,
    login_pending: bool,
    next_check_at: std::time::Instant,
    consecutive_errors: u32,
    last_error: Option<String>,
}

const SUPERVISE_BASE_RETRY_SECS: u64 = 30;
const SUPERVISE_MISMATCH_MAX_BACKOFF_SECS: u64 = 300;
const GATEWAY_CONFIG_MISMATCH_CODE: &str = "gateway_config_mismatch";

#[derive(Debug, Clone, PartialEq, Eq)]
struct SupervisionFailure {
    code: String,
    message: String,
    config_path: Option<String>,
}

impl SupervisionFailure {
    fn from_message(message: impl Into<String>) -> Self {
        let message = message.into();
        let code = if is_gateway_config_mismatch_error(&message) {
            GATEWAY_CONFIG_MISMATCH_CODE
        } else {
            "supervision_failed"
        };
        Self {
            code: code.to_string(),
            message,
            config_path: None,
        }
    }

    fn from_response(code: Option<&str>, message: &str, config_path: Option<&str>) -> Self {
        let resolved_code = if code == Some(GATEWAY_CONFIG_MISMATCH_CODE)
            || is_gateway_config_mismatch_error(message)
        {
            GATEWAY_CONFIG_MISMATCH_CODE
        } else {
            code.unwrap_or("supervision_failed")
        };
        Self {
            code: resolved_code.to_string(),
            message: message.to_string(),
            config_path: config_path.filter(|s| !s.is_empty()).map(str::to_string),
        }
    }

    fn to_host_error(&self) -> crate::host_server::LocalNodeSupervisionError {
        crate::host_server::LocalNodeSupervisionError {
            code: self.code.clone(),
            message: self.message.clone(),
            config_path: self.config_path.clone(),
        }
    }
}

fn is_gateway_config_mismatch_error(error: &str) -> bool {
    error.contains("Gateway state belongs to another config")
}

fn apply_supervision_failure(
    state: &crate::host_server::HostSharedState,
    storage_key: &str,
    slot: &mut WorkspaceSupervisionSlot,
    failure: &SupervisionFailure,
) -> (Duration, bool) {
    let (backoff, should_log) = record_supervision_error(
        &mut slot.consecutive_errors,
        &mut slot.last_error,
        &failure.message,
    );
    state.set_node_supervision_error(storage_key, failure.to_host_error());
    (backoff, should_log)
}

fn apply_supervision_success(
    state: &crate::host_server::HostSharedState,
    storage_key: &str,
    slot: &mut WorkspaceSupervisionSlot,
) {
    slot.first_check = false;
    slot.login_pending = false;
    slot.consecutive_errors = 0;
    slot.last_error = None;
    state.clear_node_supervision_error(storage_key);
}

/// Compute the retry delay and whether to emit a WARN log for a supervision failure.
/// Deterministic config-mismatch errors back off exponentially up to 5 minutes and deduplicate WARN spam.
fn record_supervision_error(
    consecutive_errors: &mut u32,
    last_error: &mut Option<String>,
    error: &str,
) -> (Duration, bool) {
    let same_error = last_error.as_deref() == Some(error);
    if same_error {
        *consecutive_errors = consecutive_errors.saturating_add(1);
    } else {
        *consecutive_errors = 1;
        *last_error = Some(error.to_string());
    }
    if is_gateway_config_mismatch_error(error) {
        let shift = consecutive_errors.saturating_sub(1).min(4);
        let secs = SUPERVISE_BASE_RETRY_SECS
            .saturating_mul(1u64 << shift)
            .min(SUPERVISE_MISMATCH_MAX_BACKOFF_SECS);
        (Duration::from_secs(secs), !same_error)
    } else {
        (Duration::from_secs(SUPERVISE_BASE_RETRY_SECS), true)
    }
}

fn spawn_managed_node_supervisor(
    state: Arc<crate::host_server::HostSharedState>,
    background_login: bool,
) {
    let runtime = tokio::runtime::Handle::current();
    let mut initial_login_owners: std::collections::HashMap<String, String> = if background_login {
        state
            .sessions
            .read()
            .unwrap()
            .by_origin
            .iter()
            .map(|(k, v)| (k.clone(), v.owner_id.clone()))
            .collect()
    } else {
        std::collections::HashMap::new()
    };
    std::thread::spawn(move || {
        let mut slots: std::collections::HashMap<String, WorkspaceSupervisionSlot> =
            std::collections::HashMap::new();
        let mut waiting_session_logged: std::collections::HashSet<String> =
            std::collections::HashSet::new();
        let mut foreground_context: Option<(String, Option<String>)> = None;
        let mut solo_bg_retry_after = std::time::Instant::now();
        loop {
            if state.shutdown_tx.lock().unwrap().is_none() {
                return;
            }
            let mut delay = Duration::from_secs(3);
            if state.is_seed_ready() {
                let cfg = state.host_config.read().unwrap().clone();
                let sessions = state.sessions.read().unwrap().clone();
                let active_key = cfg.storage_key();
                let active_owner = sessions
                    .by_origin
                    .get(&active_key)
                    .map(|s| s.owner_id.clone());
                let next_fg = (active_key.clone(), active_owner);
                if foreground_context.as_ref() != Some(&next_fg) {
                    if let Some((prev_key, _)) = foreground_context.as_ref() {
                        if prev_key != &active_key {
                            initial_login_owners.remove(prev_key);
                        }
                    }
                    foreground_context = Some(next_fg);
                    state.ui_bridge.login_autostart_changed(
                        autostart::get_desktop_login_autostart(&state.paths),
                    );
                }

                // Keep Background Solo IM + Node alive when `solo://local` has `keep_alive_in_background == true` and Solo DB exists.
                let solo_db_exists = state.paths.solo_im_db_path().is_file();
                if !cfg.is_solo()
                    && cfg.should_keep_solo_running(solo_db_exists)
                    && !state.is_solo_update_paused()
                    && std::time::Instant::now() >= solo_bg_retry_after
                    && !state.is_solo_process_running()
                    && crate::local_im::is_solo_available(&state)
                {
                    let solo_starting = matches!(
                        *state.solo_status.read().unwrap(),
                        crate::local_im::SoloStartupState::Starting
                    );
                    if !solo_starting {
                        solo_bg_retry_after = std::time::Instant::now() + Duration::from_secs(30);
                        let _enter = runtime.enter();
                        crate::local_im::spawn_solo_workspace_startup(state.clone());
                    }
                }

                let mut targets: Vec<(String, bool)> = vec![(active_key.clone(), true)];
                for ws in &cfg.saved_workspaces {
                    if ws.keep_alive_in_background && ws.storage_key != active_key {
                        if !targets.iter().any(|(k, _)| k == &ws.storage_key) {
                            targets.push((ws.storage_key.clone(), false));
                        }
                    }
                }

                slots.retain(|k, _| targets.iter().any(|(tk, _)| tk == k));
                waiting_session_logged.retain(|k| targets.iter().any(|(tk, _)| tk == k));

                let now = std::time::Instant::now();
                for (storage_key, is_foreground) in targets {
                    if storage_key == crate::config::SOLO_STORAGE_KEY {
                        if !state.is_solo_ready()
                            || !state.is_solo_process_running()
                            || state.is_solo_update_paused()
                        {
                            continue;
                        }
                    }
                    let Some(owner) = sessions
                        .by_origin
                        .get(&storage_key)
                        .map(|s| s.owner_id.clone())
                    else {
                        if waiting_session_logged.insert(storage_key.clone()) {
                            append_host_log(
                                Some(&state.paths),
                                "INFO",
                                &format!(
                                    "Node supervisor waiting for active sign-in session on {storage_key}"
                                ),
                            );
                        }
                        slots.remove(&storage_key);
                        state.clear_node_supervision_error(&storage_key);
                        continue;
                    };
                    waiting_session_logged.remove(&storage_key);

                    let slot = match slots.entry(storage_key.clone()) {
                        std::collections::hash_map::Entry::Occupied(mut occ) => {
                            if occ.get().owner != owner {
                                initial_login_owners.remove(&storage_key);
                                state.clear_node_supervision_error(&storage_key);
                                occ.insert(WorkspaceSupervisionSlot {
                                    owner: owner.clone(),
                                    first_check: true,
                                    expected_running: false,
                                    login_pending: false,
                                    next_check_at: now,
                                    consecutive_errors: 0,
                                    last_error: None,
                                });
                            }
                            occ.into_mut()
                        }
                        std::collections::hash_map::Entry::Vacant(vac) => {
                            let login_pending =
                                initial_login_owners.get(&storage_key) == Some(&owner);
                            vac.insert(WorkspaceSupervisionSlot {
                                owner: owner.clone(),
                                first_check: true,
                                expected_running: false,
                                login_pending,
                                next_check_at: now,
                                consecutive_errors: 0,
                                last_error: None,
                            })
                        }
                    };

                    if std::time::Instant::now() < slot.next_check_at {
                        continue;
                    }

                    let lock = state.node_lifecycle_lock(&storage_key);
                    let _guard = lock.lock().unwrap();
                    let runtime_origin = if storage_key == crate::config::SOLO_STORAGE_KEY {
                        state.active_solo_runtime_origin()
                    } else {
                        state.host_config.read().unwrap().origin_for_key(&storage_key)
                    };
                    if state.shutdown_tx.lock().unwrap().is_none() {
                        return;
                    }

                    let login = slot.login_pending && slot.first_check;
                    match supervise_node(
                        &state,
                        &runtime,
                        &storage_key,
                        &runtime_origin,
                        &owner,
                        slot.first_check,
                        is_foreground,
                        login,
                        &mut slot.expected_running,
                    ) {
                        Ok(true) => {
                            crate::updater::clear_startup_promotion_backup(&state, &storage_key);
                            apply_supervision_success(&state, &storage_key, slot);
                            initial_login_owners.remove(&storage_key);
                        }
                        Ok(false) => {}
                        Err(failure) => {
                            let (backoff, should_log) =
                                apply_supervision_failure(&state, &storage_key, slot, &failure);
                            if should_log {
                                append_host_log(Some(&state.paths), "WARN", &failure.message);
                            }
                            if slot.first_check
                                && crate::updater::rollback_startup_promotion_if_needed(
                                    &state,
                                    &storage_key,
                                )
                            {
                                slot.next_check_at = std::time::Instant::now();
                                slot.consecutive_errors = 0;
                                slot.last_error = None;
                                state.clear_node_supervision_error(&storage_key);
                                delay = Duration::from_millis(200);
                            } else {
                                slot.next_check_at = std::time::Instant::now() + backoff;
                            }
                        }
                    }
                }
            }
            std::thread::sleep(delay);
        }
    });
}

// Check the bundle version once. Afterwards the gateway's own IPC response suffices;
// only a missing bridge needs the CLI's PID/birth and ownership verification.
#[allow(clippy::too_many_arguments)]
fn supervise_node(
    state: &crate::host_server::HostSharedState,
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
        || is_active_gateway_lifecycle_lock(&dir.join(".gateway-lifecycle.lock"))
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

/// Acquire single-instance OS lock or forward wakeup to a concurrently starting instance.
fn acquire_instance_or_forward(
    paths: &DesktopPaths,
    cli: &DesktopCliOptions,
) -> Result<Option<InstanceLock>, String> {
    if cli.stop {
        let mut accepted = false;
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while std::time::Instant::now() < deadline {
            if let Ok(Some(lock)) = InstanceLock::try_acquire(&paths.instance_lock_path()) {
                stop_all_managed_local_nodes(paths, cli.dev_repo_root.as_deref());
                crate::local_im::reap_persisted_solo_im(paths);
                drop(lock);
                return Ok(None);
            }
            // The lock can precede both host-state publication and HTTP readiness.
            if !accepted {
                accepted = forward_to_running_instance(paths, cli, Some(deadline)).unwrap_or(false);
            }
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            std::thread::sleep(remaining.min(Duration::from_millis(100)));
        }
        return Err("Desktop did not finish stopping before the deadline".into());
    }
    if forward_to_running_instance(paths, cli, None)? {
        return Ok(None);
    }
    if let Some(lock) = InstanceLock::try_acquire(&paths.instance_lock_path())? {
        return Ok(Some(lock));
    }
    // Another instance holds `instance.lock` (e.g. launched milliseconds ago before writing host-state.json).
    for _ in 0..50 {
        std::thread::sleep(Duration::from_millis(100));
        if forward_to_running_instance(paths, cli, None)? {
            return Ok(None);
        }
        if let Some(lock) = InstanceLock::try_acquire(&paths.instance_lock_path())? {
            return Ok(Some(lock));
        }
    }
    Err("另一个 Crewden Desktop 实例正在启动中，请稍候片刻重试。".to_string())
}

/// Entrypoint for Crewden Desktop (`crewden-desktop`).
pub fn run_from_env() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if mac_update::finish_if_requested().map_err(|e| e.to_string())? {
        return Ok(());
    }
    let cli = DesktopCliOptions::parse_from(std::env::args())?;
    let paths = DesktopPaths::resolve(&cli)?;

    if cli.prepare_seed {
        return local_node::prepare_installer_seed(&paths, cli.seed_archives_dir.as_deref());
    }
    let Some(_instance_lock) = acquire_instance_or_forward(&paths, &cli)? else {
        return Ok(());
    };
    quit::cleanup_stale_exit_markers(&paths);
    config::cleanup_stale_temp_files(&paths);
    append_host_log(Some(&paths), "INFO", "Starting Crewden Desktop host");

    if cli.headless_host {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        return rt.block_on(async move {
            let ui = Arc::new(NoopUiBridge::with_window_visible(!cli.background));
            let mut running = start_host_server_full(
                paths.clone(),
                cli.im_origin.as_deref(),
                cli.seed_archives_dir.clone(),
                cli.dev_repo_root.clone(),
                cli.deep_link_url.as_deref(),
                ui,
            )
            .await?;
            if running.state.is_seed_ready() {
                updater::spawn_startup_artifact_gc(running.state.clone());
            }
            spawn_managed_node_supervisor(running.state.clone(), cli.background);
            if let Some(rx) = running.take_shutdown_receiver() {
                let _ = rx.await;
            }
            quit::finish(&running.state, async {}).await;
            Ok(())
        });
    }

    let coord = Arc::new(TauriUiCoordinator::with_window_visible(!cli.background));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    let _guard = rt.enter();

    let mut running = rt.block_on(start_host_server_full(
        paths.clone(),
        cli.im_origin.as_deref(),
        cli.seed_archives_dir.clone(),
        cli.dev_repo_root.clone(),
        cli.deep_link_url.as_deref(),
        coord.clone(),
    ))?;
    if running.state.is_seed_ready() {
        updater::spawn_startup_artifact_gc(running.state.clone());
    }

    let host_state = running.state.clone();
    let port = running.port;
    let boot_nonce = host_state.boot_nonce.clone();
    let shutdown_rx = running.take_shutdown_receiver();

    let start_in_background = cli.background;
    let coord_setup = coord.clone();
    let state_setup = host_state.clone();

    let app = tauri::Builder::default()
        .manage(coord.clone())
        .manage(host_state.clone())
        .setup(move |app| {
            let handle = app.handle().clone();
            let (initial_zoom, initial_locale) = {
                let cfg = state_setup.host_config.read().unwrap();
                (
                    crate::display_zoom::clamp_display_zoom(cfg.display_zoom_percent),
                    cfg.display_locale.clone(),
                )
            };
            coord_setup.set_initial_display_preferences(initial_zoom, initial_locale.as_deref());
            #[cfg(target_os = "macos")]
            {
                let initial_zh = initial_locale.as_deref() != Some("en");
                // The default AppKit Quit item calls terminate: directly, bypassing our drain,
                // and default Cmd+W closes the window instead of closing a focused sidebar tab.
                let menu = tauri::menu::Menu::default(&handle)?;
                if let Some(tauri::menu::MenuItemKind::Submenu(application)) = menu.items()?.first() {
                    application.remove_at(application.items()?.len() - 1)?;
                    application.append(&tauri::menu::MenuItem::with_id(
                        &handle, "application-quit", "退出 Crewden", true, Some("Cmd+Q")
                    )?)?;
                }
                for top_item in menu.items()? {
                    if let tauri::menu::MenuItemKind::Submenu(sub) = top_item {
                        let sub_items = sub.items()?;
                        for (idx, item) in sub_items.iter().enumerate() {
                            if let tauri::menu::MenuItemKind::Predefined(pre) = item {
                                let text = pre.text().unwrap_or_default();
                                if text == "Close Window" || text == "关闭窗口" {
                                    let _ = sub.remove_at(idx);
                                    let custom_close = tauri::menu::MenuItem::with_id(
                                        &handle,
                                        "window-close",
                                        "关闭",
                                        true,
                                        Some("Cmd+W"),
                                    )?;
                                    let _ = sub.insert(&custom_close, idx);
                                    break;
                                }
                            }
                        }
                    }
                }
                let zoom_handles = crate::display_zoom::install_view_zoom_menu(
                    &handle,
                    &menu,
                    initial_zh,
                    initial_zoom,
                )?;
                coord_setup.set_display_zoom_menu(zoom_handles);
                handle.set_menu(menu)?;
                let coord = coord_setup.clone();
                let state = state_setup.clone();
                handle.on_menu_event(move |app, event| {
                    match event.id().as_ref() {
                        "application-quit" => {
                            coord.quit_after_history(app, state.clone());
                        }
                        "window-close" => {
                            if crate::image_viewer_window::is_image_viewer_key_window() {
                                if let Some(iv_win) = app.get_webview_window(crate::image_viewer_window::IMAGE_VIEWER_WINDOW_LABEL) {
                                    let _ = iv_win.close();
                                    return;
                                }
                            }
                            match crate::sidebar_browser::macos::resolve_cmd_w_action(app, &state.sidebar_browser) {
                                crate::sidebar_browser::macos::MacosCmdWAction::ClosedPopup => {}
                                crate::sidebar_browser::macos::MacosCmdWAction::CloseSidebarTab => {
                                    state.sidebar_browser.emit_event(json!({
                                        "type": "shortcut",
                                        "action": "close_tab",
                                    }));
                                }
                                crate::sidebar_browser::macos::MacosCmdWAction::HideMainWindow => {
                                    if let Some(win) = app.get_window(crate::tray::MAIN_WINDOW_LABEL) {
                                        let _ = win.hide();
                                    }
                                    coord.set_window_hidden();
                                    crate::updater::maybe_auto_apply_when_hidden(&state);
                                }
                            }
                        }
                        crate::display_zoom::MENU_ID_ZOOM_IN => {
                            let _ = crate::display_zoom::update_display_preferences(
                                &state,
                                None,
                                Some("zoom_in"),
                                None,
                            );
                        }
                        crate::display_zoom::MENU_ID_ZOOM_OUT => {
                            let _ = crate::display_zoom::update_display_preferences(
                                &state,
                                None,
                                Some("zoom_out"),
                                None,
                            );
                        }
                        crate::display_zoom::MENU_ID_ZOOM_RESET => {
                            let _ = crate::display_zoom::update_display_preferences(
                                &state,
                                None,
                                Some("zoom_reset"),
                                None,
                            );
                        }
                        _ => {}
                    }
                });
            }
            coord_setup.bind_app(handle.clone(), port, boot_nonce);
            state_setup.sidebar_browser.bind_app(
                handle.clone(),
                port,
                crate::host_server::sidebar_blocked_solo_ports(&state_setup),
            );
            if let Err(err) =
                install_system_tray(&handle, coord_setup.clone(), state_setup.clone())
            {
                let _ = fs::remove_file(state_setup.paths.host_state_path());
                return Err(std::io::Error::other(err).into());
            }

            #[cfg(target_os = "macos")]
            if start_in_background {
                let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }

            ensure_foreground_startup_window(
                start_in_background,
                &state_setup.paths.host_state_path(),
                || coord_setup.ensure_main_window(&handle, Some("/chat")),
            )
            .map_err(std::io::Error::other)?;

            spawn_managed_node_supervisor(state_setup.clone(), start_in_background);

            if let Some(rx) = shutdown_rx {
                let exit_handle = handle.clone();
                let exit_coord = coord_setup.clone();
                let exit_state = state_setup.clone();
                tokio::spawn(async move {
                    if rx.await.is_ok() {
                        exit_coord.quit_after_history(&exit_handle,exit_state);
                    }
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .map_err(|e| format!("Failed to build Tauri application: {}", e))?;

    let coord_run = coord.clone();
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let state_run = host_state.clone();
    app.run(move |_app_handle, event| match event {
        RunEvent::Exit if quit::started().is_none() => quit::system_exit(host_state.clone()),
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() {
                api.prevent_exit();
                coord_run.quit_after_history(_app_handle, host_state.clone());
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows && !coord_run.explicit_quit.load(Ordering::SeqCst) {
                coord_run.ensure_main_window_or_report(_app_handle, None);
            }
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        RunEvent::Opened { urls } => {
            for url in urls {
                handle_deep_link_url(&state_run, url.as_str());
            }
        }
        _ => {}
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn stop_retries_delayed_host_until_accepted_then_waits_for_lock() {
        use axum::{http::{HeaderMap, StatusCode}, routing::post, Router};

        let tmp = tempfile::tempdir().unwrap();
        let cli = DesktopCliOptions {
            isolated_root: Some(tmp.path().to_owned()),
            stop: true,
            ..Default::default()
        };
        let paths = DesktopPaths::resolve(&cli).unwrap();
        let lock = InstanceLock::try_acquire(&paths.instance_lock_path()).unwrap().unwrap();
        let state_path = paths.host_state_path();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (tx, mut calls) = tokio::sync::mpsc::unbounded_channel();
        let (published, live) = tokio::sync::watch::channel(false);
        let app = Router::new().route("/desktop/internal/shutdown", post(move |headers: HeaderMap| {
            let token = headers["x-crewden-reload-token"].clone();
            tx.send(token.clone()).unwrap();
            let mut live = live.clone();
            async move {
                if token == "live" {
                    return StatusCode::OK;
                }
                // A retry can read the state as soon as the rejection reaches the client.
                tokio::time::timeout(Duration::from_secs(1), live.wait_for(|ready| *ready))
                    .await.expect("live state publication timed out").unwrap();
                StatusCode::FORBIDDEN
            }
        }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let stop = tokio::task::spawn_blocking(move || acquire_instance_or_forward(&paths, &cli));
        tokio::time::sleep(Duration::from_millis(350)).await;
        for token in ["stale", "live"] {
            write_private_json(&state_path, &json!({
                "pid": std::process::id(), "port": port, "ready": true,
                "im_origin": "", "reload_token": token, "boot_nonce": "test"
            })).unwrap();
            if token == "live" {
                published.send(true).unwrap();
            }
            let received = tokio::time::timeout(Duration::from_secs(5), calls.recv()).await.unwrap();
            assert_eq!(received.unwrap(), token);
        }
        tokio::time::sleep(Duration::from_millis(350)).await;
        assert!(!stop.is_finished());
        assert!(calls.is_empty());
        drop(lock);
        assert!(stop.await.unwrap().unwrap().is_none());
        server.abort();
    }

    #[test]
    fn reaps_dead_gateway_lifecycle_lock_while_respecting_live_owner() {
        let tmp = tempfile::tempdir().unwrap();
        let lock_dir = tmp.path().join(".gateway-lifecycle.lock");
        let owner_dir = tmp.path().join(".gateway-owner");
        let owner_sidecar = owner_dir.join(".gateway-lifecycle.lock.json");
        fs::create_dir_all(&lock_dir).unwrap();
        fs::create_dir_all(&owner_dir).unwrap();
        fs::write(
            &owner_sidecar,
            serde_json::to_vec(&json!({
                "pid": std::process::id(),
                "process_start": "current",
                "acquired_at": 1,
            }))
            .unwrap(),
        )
        .unwrap();
        assert!(
            is_active_gateway_lifecycle_lock(&lock_dir),
            "Live current process holding fresh lifecycle lock must be respected"
        );

        // Dead owner PID is immediately recognized as inactive without mutating files from Rust.
        fs::write(
            &owner_sidecar,
            serde_json::to_vec(&json!({
                "pid": 999_999_991u32,
                "process_start": "dead",
                "acquired_at": 1,
            }))
            .unwrap(),
        )
        .unwrap();
        assert!(!is_active_gateway_lifecycle_lock(&lock_dir));
        assert!(
            lock_dir.exists() && owner_sidecar.exists(),
            "Rust check must remain read-only so Node reaps atomically under its transition guard"
        );
    }

    #[test]
    fn foreground_window_creation_failure_aborts_startup_and_cleans_host_state() {
        let tmp = tempfile::tempdir().unwrap();
        let host_state = tmp.path().join("host-state.json");
        fs::write(&host_state, b"{\"ready\":true}").unwrap();

        // `--background` skips opening main window and keeps host-state.json intact.
        ensure_foreground_startup_window::<()>(true, &host_state, || {
            panic!("background mode must not open main window on cold start")
        })
        .unwrap();
        assert!(host_state.is_file());

        // Foreground startup MUST propagate window creation errors and clean up host-state.json.
        let err = ensure_foreground_startup_window::<()>(false, &host_state, || {
            Err("无法创建主窗口（WebView 初始化失败）：WebView2 runtime error".to_string())
        })
        .unwrap_err();
        assert!(err.contains("无法创建主窗口"));
        assert!(!host_state.exists());
    }

    #[test]
    fn supervision_error_backoff_deduplicates_and_caps_gateway_config_mismatch() {
        let mut consecutive = 0u32;
        let mut last_error = None;
        let mismatch = "Gateway state belongs to another config: /other/config.yaml";

        let expected = [
            (30, true),
            (60, false),
            (120, false),
            (240, false),
            (300, false),
            (300, false),
        ];
        for (expected_secs, expected_log) in expected {
            let (delay, should_log) =
                record_supervision_error(&mut consecutive, &mut last_error, mismatch);
            assert_eq!(delay, Duration::from_secs(expected_secs));
            assert_eq!(should_log, expected_log);
        }

        // A distinct transient error resets streak, logs, and uses normal 30s retry.
        let (delay, should_log) =
            record_supervision_error(&mut consecutive, &mut last_error, "transient bridge error");
        assert_eq!(delay, Duration::from_secs(30));
        assert!(should_log);
        assert_eq!(consecutive, 1);

        // Repeated transient error continues logging and retrying at 30s.
        let (delay, should_log) =
            record_supervision_error(&mut consecutive, &mut last_error, "transient bridge error");
        assert_eq!(delay, Duration::from_secs(30));
        assert!(should_log);
    }

    #[tokio::test]
    async fn supervision_config_mismatch_exposes_to_context_dedupes_notify_and_clears_on_recovery() {
        let tmp = tempfile::tempdir().unwrap();
        let fake_repo = tmp.path().join("repo");
        fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
        fs::create_dir_all(fake_repo.join("packages/dsh-trajectory-viewer/dist")).unwrap();
        fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
        fs::write(
            fake_repo.join("src/IM/frontend/dist/index.html"),
            "<!doctype html><html><head></head><body>ok</body></html>",
        )
        .unwrap();
        fs::write(
            fake_repo.join("packages/dsh-trajectory-viewer/dist/index.html"),
            "<!doctype html><html><body>traj</body></html>",
        )
        .unwrap();
        fs::write(fake_repo.join("apps/node/lib/cli.js"), "").unwrap();

        let cli = DesktopCliOptions {
            isolated_root: Some(tmp.path().join("iso")),
            dev_repo_root: Some(fake_repo),
            ..Default::default()
        };
        let paths = DesktopPaths::resolve(&cli).unwrap();
        let active_origin = "http://127.0.0.1:8011".to_string();
        write_private_json(
            &paths.host_config_path(),
            &crate::config::PersistedHostConfig {
                persisted_port: 0,
                im_origin: active_origin.clone(),
                context_epoch: 1,
                ..Default::default()
            },
        )
        .unwrap();

        let ui = Arc::new(NoopUiBridge::default());
        let host = start_host_server_full(
            paths,
            None,
            None,
            cli.dev_repo_root.clone(),
            None,
            ui.clone(),
        )
        .await
        .unwrap();

        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let boot_res = client.get(&host.bootstrap_url).send().await.unwrap();
        let cap_pair = boot_res
            .headers()
            .get("set-cookie")
            .unwrap()
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();

        let fetch_ctx = || async {
            client
                .get(format!("http://127.0.0.1:{}/desktop/v1/context", host.port))
                .header("Cookie", &cap_pair)
                .send()
                .await
                .unwrap()
                .json::<serde_json::Value>()
                .await
                .unwrap()
        };

        let initial_ctx = fetch_ctx().await;
        assert!(initial_ctx["local_node_error"].is_null());
        let initial_notifications = *ui.context_update_count.lock().unwrap();

        let mut slot = WorkspaceSupervisionSlot {
            owner: "owner-1".to_string(),
            first_check: true,
            expected_running: true,
            login_pending: false,
            next_check_at: std::time::Instant::now(),
            consecutive_errors: 0,
            last_error: None,
        };
        let failure = SupervisionFailure::from_response(
            Some(GATEWAY_CONFIG_MISMATCH_CODE),
            "Gateway state belongs to another config; refusing to signal it",
            Some("/other/config.yaml"),
        );

        let (backoff1, log1) =
            apply_supervision_failure(&host.state, &active_origin, &mut slot, &failure);
        assert_eq!(backoff1, Duration::from_secs(30));
        assert!(log1);
        assert_eq!(
            *ui.context_update_count.lock().unwrap(),
            initial_notifications + 1
        );

        let conflict_ctx = fetch_ctx().await;
        assert_eq!(
            conflict_ctx["local_node_error"],
            json!({
                "code": "gateway_config_mismatch",
                "message": "Gateway state belongs to another config; refusing to signal it",
                "config_path": "/other/config.yaml",
            })
        );

        // Repeating the identical failure backs off and must not spam host-context notifications.
        let (backoff2, log2) =
            apply_supervision_failure(&host.state, &active_origin, &mut slot, &failure);
        assert_eq!(backoff2, Duration::from_secs(60));
        assert!(!log2);
        assert_eq!(
            *ui.context_update_count.lock().unwrap(),
            initial_notifications + 1
        );

        // An unrelated workspace's failure must not leak into the active context or trigger a notify.
        let mut other_slot = WorkspaceSupervisionSlot {
            owner: "owner-1".to_string(),
            first_check: true,
            expected_running: true,
            login_pending: false,
            next_check_at: std::time::Instant::now(),
            consecutive_errors: 0,
            last_error: None,
        };
        let other_failure = SupervisionFailure::from_response(
            Some(GATEWAY_CONFIG_MISMATCH_CODE),
            "Gateway state belongs to another config; refusing to signal it",
            Some("/unrelated/config.yaml"),
        );
        apply_supervision_failure(
            &host.state,
            "https://other.example.com",
            &mut other_slot,
            &other_failure,
        );
        assert_eq!(
            *ui.context_update_count.lock().unwrap(),
            initial_notifications + 1
        );
        assert_eq!(fetch_ctx().await["local_node_error"]["config_path"], "/other/config.yaml");

        // Recovery clears the active workspace's error and emits one context notification.
        apply_supervision_success(&host.state, &active_origin, &mut slot);
        assert_eq!(
            *ui.context_update_count.lock().unwrap(),
            initial_notifications + 2
        );
        assert!(fetch_ctx().await["local_node_error"].is_null());
        // The unrelated workspace entry remains isolated until that workspace recovers.
        assert!(host
            .state
            .node_supervision_error("https://other.example.com")
            .is_some());
    }
}
