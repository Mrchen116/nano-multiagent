use crate::generated_desktop_local::{self, LocalAdminCommand, LocalBridgeMethod, LocalBridgeReply};
use crate::autostart::{get_desktop_login_autostart, set_desktop_login_autostart};
use crate::config::{
    append_host_log, classify_deep_link_connect, current_desktop_platform_id,
    local_node_bridge_endpoint, normalize_im_origin, random_hex_token, resolve_default_im_origin,
    resolve_preset_default_im_origin, sha256_hex, write_private_json, DeepLinkConnectOutcome,
    DesktopPaths, HostRuntimeStateFile, PendingServerSwitch, PersistedHostConfig,
    StoredSessionEntry, StoredSessionsFile, WorkspaceMode, DEFAULT_SOLO_IM_PORT,
    DEFAULT_SOLO_WORKSPACE_LABEL, SOLO_STORAGE_KEY,
};
use crate::local_im::{
    bundle_supports_solo, disable_tailscale_serve_for_solo, ensure_solo_node_connected_background,
    is_solo_available, rebootstrap_active_solo_session, reconcile_or_inspect_solo_network,
    solo_error_guidance, solo_im_health_timeout, spawn_solo_workspace_startup,
    start_and_rebootstrap_solo_im_process, stop_active_solo_im, sync_solo_access_policy,
    ManagedSoloImProcess, SoloStartupPhase, SoloStartupProgress, SoloStartupState,
};
use crate::local_node::{
    configure_hidden_command, ensure_seed_bundle_installed, has_pending_seed_bundle,
    open_external_url, open_or_reveal_workspace_path, reconcile_ready_seed_bundle,
    reconcile_webview_ui_cache, resolve_active_bundle, resolve_active_ui_bundle,
    run_local_admin_sync, seed_error_guidance, stop_managed_node_for_storage_key,
    sync_seed_desktop_defaults, ActiveBundlePaths, LocalAdminResult,
};
use crate::network_proxy;
use crate::read_history::{ReadRequest as HistoryRead, Scope as HistoryScope, Store as HistoryStore, WriteRequest as HistoryWrite};
use crate::notifications::{
    clear_stale_notifications, spawn_notification_daemon, ActiveDaemonSession, DesktopUiBridge, NotificationCenterState,
};
use axum::body::{Body, Bytes};
use axum::extract::ws::{Message as AxumWsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path as AxumPath, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{any, get, post, put};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex, RwLock, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, watch};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message as TungsteniteMsg;

#[allow(dead_code)]
#[path = "generated_desktop_http.rs"]
pub(crate) mod desktop_http;
#[path = "usage.rs"]
mod usage;
#[path = "system_actions.rs"]
mod system_actions;
#[path = "lan.rs"]
pub(crate) mod lan;

mod asset_cache;
mod auth_routes;
mod boot_context;
mod history;
mod html_preview;
mod identity;
mod im_proxy;
mod im_websocket;
mod local_bridge;
mod node_admin;
mod node_lifecycle;
mod server_switch;
mod sessions;
mod sidebar;
mod sidebar_terminal;
mod solo_clone;
mod solo_export;
mod solo_network;
mod startup_page;
mod startup_script;
mod static_files;
mod trajectory;
mod work;
mod workspace_files;
mod workspaces;

pub(crate) use identity::verify_capability_guard;
pub(crate) use local_bridge::{ping_local_bridge_with_timeout, ping_local_bridge};
pub(crate) use node_lifecycle::{
    stop_managed_node_for_storage_key_async, stop_solo_node_only, register_login,
    set_managed_login,
};
pub use server_switch::apply_server_switch;
pub use sessions::refresh_stored_session_serialized;
pub(crate) use sessions::persist_auth_session_from_im;
pub(crate) use sidebar::sidebar_blocked_solo_ports;
pub(crate) use work::LocalWorkTicket;

use asset_cache::{
    StaticAssetBundleKey, StaticAssetCacheKey, StaticAssetByteCache, CachedUiBundleEntry,
    read_and_cache_static_file, read_static_file_cached,
};
use auth_routes::{
    handle_im_auth_login, handle_im_auth_register, handle_im_auth_setup,
    handle_im_auth_pair_redeem, handle_im_auth_refresh, handle_im_auth_logout,
};
use boot_context::{inject_desktop_boot_script, escape_inline_script_json};
use history::{
    handle_history_socket, handle_history_state, handle_history_read, handle_history_write,
};
use html_preview::{
    WORKSPACE_HTML_PREVIEW_MAX_BYTES, WORKSPACE_HTML_TICKET_TTL_SECS,
    WORKSPACE_HTML_TICKET_MAX_ENTRIES, WORKSPACE_HTML_PREVIEW_CSP,
    handle_workspace_html_preview,
};
use identity::{
    CAP_COOKIE_NAME, VerifiedAuthIdentity, verify_reload_token, extract_bearer_token,
    authenticate_caller, authenticate_at, local_node_caller, authenticate_local_session_caller,
};
use im_proxy::{
    CREATE_CONFIG_ACKS, inspection_timeout, im_proxy_request, percent_decode_ascii,
    is_valid_im_id_segment, verify_html_preview_origin_guard, handle_im_http_proxy,
};
use im_websocket::handle_im_ws_proxy;
use local_bridge::{BoxedIpcRead, BoxedIpcWrite, connect_local_bridge_ipc, write_local_bridge};
use node_admin::{
    local_admin_task, invoke_local_admin, handle_local_inspect, handle_local_probe_workers,
    handle_local_refresh_workers, handle_local_upsert_acp_worker,
    handle_local_delete_acp_worker, handle_local_browser,
};
use node_lifecycle::{
    start_background_remote_node_if_managed, change_local_node, handle_local_connect,
    handle_local_lifecycle, handle_local_config,
};
use server_switch::{handle_put_server, handle_dismiss_pending_server};
use sessions::{RefreshFlight, clear_auth_session_for_origin};
use sidebar::{
    sidebar_session_snapshot, handle_sidebar_bootstrap, handle_sidebar_update_prefs,
    handle_sidebar_events_prepare, handle_sidebar_events_ws, handle_sidebar_browser_open,
    handle_sidebar_browser_action, handle_sidebar_browser_snapshot,
    handle_sidebar_browser_snapshot_bytes, handle_sidebar_browser_download_action,
    handle_sidebar_recent_delete, handle_sidebar_conversation_close,
};
use sidebar_terminal::{
    handle_sidebar_terminal_create, handle_sidebar_terminal_ws, handle_sidebar_terminal_status,
    handle_sidebar_terminal_close,
};
use solo_clone::{
    handle_local_solo_assets, handle_local_import_solo_models, handle_local_clone_solo_agent,
};
use solo_export::{handle_solo_docker_export, handle_solo_docker_export_reveal};
use solo_network::{handle_get_solo_network, handle_put_solo_network};
use startup_page::render_seed_preparation_html;
use static_files::handle_static_or_spa;
use trajectory::{
    LocalTrajectoryTicket, handle_local_trajectory_prepare, handle_local_trajectory_ws,
};
use work::{handle_local_work_prepare, handle_local_work_ws};
use workspace_files::{
    handle_workspace_open, handle_workspace_file_meta, handle_workspace_file_read,
};
use workspaces::{handle_get_workspaces, handle_post_workspaces_manage};

#[cfg(test)]
use auth_routes::forward_im_auth_establish;
#[cfg(test)]
use html_preview::inject_local_html_preview_bridge;
#[cfg(test)]
use im_proxy::{
    WINDOWS_INSPECTION_RPC_SECS, WINDOWS_CONFIG_ACK_SECS, IM_RESPONSE_MARGIN_SECS,
    is_html_preview_proxy_path, has_single_nonempty_preview_token, is_video_stream_proxy_path,
    has_only_nonempty_query_param,
};
#[cfg(test)]
use solo_clone::patch_cloned_agent_config;
#[cfg(test)]
use static_files::{
    CACHE_CONTROL_NO_STORE, CACHE_CONTROL_IMMUTABLE_ASSET, cache_control_for_frontend_asset,
    cache_control_for_trajectory_asset,
};
#[cfg(test)]
use trajectory::{TrajectoryPrepareBody, authorize_chat_attachment};
#[cfg(test)]
use workspaces::build_workspaces_snapshot;

const API_TIMEOUT: Duration = Duration::from_secs(15);
const PROXY_TIMEOUT: Duration = Duration::from_secs(150);

struct ImClients {
    api: reqwest::Client,
    proxy: reqwest::Client,
}

impl ImClients {
    fn via_broker(manager: &network_proxy::ProxyManager) -> Result<Self, String> {
        let build = |timeout| manager.build_reqwest_client(reqwest::redirect::Policy::none(), timeout, None);
        Ok(Self { api: build(API_TIMEOUT)?, proxy: build(PROXY_TIMEOUT)? })
    }
}

#[derive(Clone)]
pub(crate) struct LocalWorkspaceHtmlTicket {
    storage_key: String,
    epoch: u64,
    canonical_path: PathBuf,
    workspace_root: PathBuf,
    expires_at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SeedPreparationState {
    Ready,
    Preparing,
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct LocalNodeSupervisionError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config_path: Option<String>,
}

pub struct HostSharedState {
    pub paths: DesktopPaths,
    pub seed_archives_dir: Option<PathBuf>,
    pub dev_repo_root: Option<PathBuf>,
    pub port: u16,
    pub cap_token: String,
    pub boot_nonce: String,
    pub reload_token: String,
    pub host_config: RwLock<PersistedHostConfig>,
    pub sessions: RwLock<StoredSessionsFile>,
    read_history: Mutex<HistoryStore>,
    pub seed_status: RwLock<SeedPreparationState>,
    pub solo_status: RwLock<SoloStartupState>,
    pub solo_startup_progress: RwLock<SoloStartupProgress>,
    pub solo_im: Mutex<Option<ManagedSoloImProcess>>,
    pub(crate) usage: usage::Usage,
    pub tailscale_served_port: Mutex<Option<u16>>,
    pub solo_transition_lock: tokio::sync::Mutex<()>,
    pub solo_start_cancel: Mutex<Option<watch::Sender<bool>>>,
    pub solo_update_paused: std::sync::atomic::AtomicBool,
    pub pending_server_switch: Mutex<Option<PendingServerSwitch>>,
    pub deep_link_error: Mutex<Option<String>>,
    pub network_proxy: Arc<crate::network_proxy::ProxyManager>,
    im_clients: RwLock<ImClients>,
    lan: lan::LanState,
    downloads: Mutex<system_actions::Downloads>,
    auth_cache: Mutex<HashMap<String, VerifiedAuthIdentity>>,
    trajectory_tickets: Mutex<HashMap<String, LocalTrajectoryTicket>>,
    pub(crate) work_tickets: Mutex<HashMap<String, LocalWorkTicket>>,
    pub(crate) workspace_html_tickets: Mutex<HashMap<String, LocalWorkspaceHtmlTicket>>,
    pub(crate) sidebar_store: Arc<Mutex<crate::sidebar_state::SidebarStore>>,
    pub(crate) sidebar_browser: Arc<crate::sidebar_browser::SidebarBrowserManager>,
    pub(crate) sidebar_terminal: Arc<crate::sidebar_terminal::SidebarTerminalManager>,
    pub(crate) sidebar_events_tickets: Mutex<HashMap<String, crate::sidebar_state::SidebarEventsTicket>>,
    pub(crate) sidebar_terminal_tickets: Mutex<HashMap<String, crate::sidebar_state::SidebarTerminalTicket>>,
    pub session_tx: watch::Sender<Option<ActiveDaemonSession>>,
    pub session_epoch_tx: watch::Sender<u64>,
    pub notification_center: Arc<NotificationCenterState>,
    pub ui_bridge: Arc<dyn DesktopUiBridge>,
    pub shutdown_tx: Mutex<Option<oneshot::Sender<()>>>,
    node_lifecycle_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    node_supervision_errors: RwLock<HashMap<String, LocalNodeSupervisionError>>,
    refresh_lock: tokio::sync::Mutex<()>,
    refresh_flight: Mutex<Weak<RefreshFlight>>,
    finishing_session: std::sync::atomic::AtomicBool,
    ui_bundle_cache: Mutex<HashMap<String, CachedUiBundleEntry>>,
    static_asset_cache: Mutex<StaticAssetByteCache>,
    pub updater: crate::updater::DesktopUpdaterController,
}

impl HostSharedState {
    pub fn http_client(&self) -> reqwest::Client {
        self.im_clients.read().unwrap().api.clone()
    }

    pub fn rebuild_http_client(&self) {
        if let Ok(next) = ImClients::via_broker(&self.network_proxy) {
            *self.im_clients.write().unwrap() = next;
        }
    }

    pub fn is_seed_ready(&self) -> bool {
        matches!(*self.seed_status.read().unwrap(), SeedPreparationState::Ready)
    }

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

pub struct RunningHostServer {
    pub state: Arc<HostSharedState>,
    pub port: u16,
    pub bootstrap_url: String,
    shutdown_rx: Option<oneshot::Receiver<()>>,
}

impl RunningHostServer {
    pub fn bootstrap_url_for(&self, next_path: &str) -> String {
        let next = if next_path.starts_with('/') {
            next_path
        } else {
            "/chat"
        };
        let mut u = url::Url::parse(&format!("http://127.0.0.1:{}{}", self.port, desktop_http::BOOTSTRAP.path))
            .expect("valid loopback url");
        desktop_http::BootstrapQuery { nonce: self.state.boot_nonce.clone(), next: Some(next.into()), _cb: None }.append_to(&mut u);
        u.to_string()
    }

    pub fn take_shutdown_receiver(&mut self) -> Option<oneshot::Receiver<()>> {
        self.shutdown_rx.take()
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn load_or_init_host_config(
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

/// Evaluate a `crewden-desktop://...` deep link uniformly across cold start, Windows forward, and macOS `Opened`.
pub fn handle_deep_link_url(state: &HostSharedState, raw_url: &str) {
    match classify_deep_link_connect(raw_url) {
        DeepLinkConnectOutcome::Valid {
            origin,
            is_cleartext_http,
            pairing_code,
            pairing_kind,
        } => {
            *state.deep_link_error.lock().unwrap() = None;
            let cfg = state.host_config.read().unwrap().clone();
            if pairing_code.is_some() || cfg.is_solo() || origin != cfg.im_origin {
                *state.pending_server_switch.lock().unwrap() = Some(PendingServerSwitch {
                    target_origin: origin,
                    is_cleartext_http,
                    pairing_code,
                    pairing_kind,
                });
                state.ui_bridge.focus_window();
                state.ui_bridge.notify_host_context_updated();
            } else {
                *state.pending_server_switch.lock().unwrap() = None;
                state.ui_bridge.focus_window();
            }
        }
        DeepLinkConnectOutcome::RejectedPublicHttp { attempted_origin } => {
            *state.pending_server_switch.lock().unwrap() = None;
            let msg = format!(
                "已拦截不安全的明文连接请求（{}）。官方与公网 IM 服务必须使用 https:// 加密连接，当前服务保持不变。",
                attempted_origin
            );
            append_host_log(Some(&state.paths), "WARN", &msg);
            *state.deep_link_error.lock().unwrap() = Some(msg);
            state.ui_bridge.focus_window();
            state.ui_bridge.notify_host_context_updated();
        }
        DeepLinkConnectOutcome::Invalid(reason) => {
            let msg = format!("无法识别的服务连接请求：{}", reason);
            append_host_log(Some(&state.paths), "WARN", &msg);
            *state.deep_link_error.lock().unwrap() = Some(msg);
            state.ui_bridge.focus_window();
            state.ui_bridge.notify_host_context_updated();
        }
        DeepLinkConnectOutcome::NotConnectUrl => {
            if let Ok(Some((scope, route))) = crate::config::parse_notification_link(raw_url) {
                let active = state.session_tx.borrow();
                if active.as_ref().is_some_and(|session| session.notification_scope() == scope) {
                    state.ui_bridge.activate_route(&route);
                }
            } else {
                state.ui_bridge.focus_window();
            }
        }
    }
}

fn load_sessions(paths: &DesktopPaths) -> StoredSessionsFile {
    fs::read_to_string(paths.sessions_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<StoredSessionsFile>(&raw).ok())
        .unwrap_or_default()
}

async fn bind_persisted_loopback(preferred_port: u16) -> Result<(TcpListener, u16), String> {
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

/// Start the resident loopback server (`127.0.0.1:<persisted_port>`) and background notification daemon.
pub async fn start_host_server(
    paths: DesktopPaths,
    override_origin: Option<&str>,
    dev_repo_root: Option<PathBuf>,
    ui_bridge: Arc<dyn DesktopUiBridge>,
) -> Result<RunningHostServer, String> {
    start_host_server_full(paths, override_origin, None, dev_repo_root, None, ui_bridge).await
}

/// Start the resident loopback server with optional seed preparation and cold-start deep-link evaluation.
pub async fn start_host_server_full(
    paths: DesktopPaths,
    override_origin: Option<&str>,
    seed_archives_dir: Option<PathBuf>,
    dev_repo_root: Option<PathBuf>,
    initial_deep_link: Option<&str>,
    ui_bridge: Arc<dyn DesktopUiBridge>,
) -> Result<RunningHostServer, String> {
    sync_seed_desktop_defaults(&paths, seed_archives_dir.as_deref());
    reconcile_ready_seed_bundle(&paths, seed_archives_dir.as_deref())?;
    let mut host_cfg = load_or_init_host_config(
        &paths,
        seed_archives_dir.as_deref(),
        dev_repo_root.as_deref(),
        override_origin,
        initial_deep_link,
    );
    let sessions = load_sessions(&paths);
    let solo_avail_on_boot = crate::local_node::default_seed_archives_dir(seed_archives_dir.as_deref())
        .is_some()
        || resolve_active_bundle(&paths, SOLO_STORAGE_KEY, dev_repo_root.as_deref())
            .map(|b| bundle_supports_solo(&b))
            .unwrap_or(false);
    host_cfg.ensure_workspaces_initialized(
        solo_avail_on_boot,
        paths.solo_im_db_path().is_file(),
        &sessions,
        now_secs(),
    );
    let initial_storage_key = host_cfg.storage_key();
    let _ = reconcile_webview_ui_cache(
        &paths,
        &initial_storage_key,
        dev_repo_root.as_deref(),
        seed_archives_dir.as_deref(),
    );
    let (listener, port) = bind_persisted_loopback(host_cfg.persisted_port).await?;
    host_cfg.persisted_port = port;
    write_private_json(&paths.host_config_path(), &host_cfg)?;

    // The retired diagnostic log contains private previews and has no product reader.
    match fs::remove_file(paths.notifications_log_path()) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("Cannot remove legacy desktop notification previews: {e}")),
    }
    let initial_daemon_session = sessions
        .by_origin
        .get(&initial_storage_key)
        .cloned()
        .map(|s| ActiveDaemonSession {
            storage_key: initial_storage_key.clone(),
            im_origin: host_cfg.runtime_im_origin(),
            session: s,
        });

    clear_stale_notifications(&paths, initial_daemon_session.as_ref());
    let (session_tx, session_rx) = watch::channel(initial_daemon_session);
    let (session_epoch_tx, _) = watch::channel(host_cfg.context_epoch);
    let (shutdown_tx, shutdown_rx) = oneshot::channel();

    let cap_token = random_hex_token(32);
    let boot_nonce = random_hex_token(24);
    let reload_token = random_hex_token(24);

    let network_proxy = crate::network_proxy::ProxyManager::start(
        paths.clone(),
        &host_cfg,
        boot_nonce.clone(),
        !cfg!(test),
    )
    .await?;
    network_proxy.attach_ui_bridge(ui_bridge.clone());

    let im_clients = ImClients::via_broker(&network_proxy)?;

    let notification_center = Arc::new(NotificationCenterState::default());
    let needs_seed_unpack = dev_repo_root.is_none()
        && std::env::var("CREWDEN_DEV_REPO_ROOT")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .is_none()
        && has_pending_seed_bundle(&paths, seed_archives_dir.as_deref());
    let initial_seed_state = if needs_seed_unpack {
        SeedPreparationState::Preparing
    } else {
        SeedPreparationState::Ready
    };
    let initial_solo_state = if host_cfg.is_solo() {
        SoloStartupState::Starting
    } else {
        SoloStartupState::Ready
    };

    let initial_solo_progress = if host_cfg.is_solo() {
        SoloStartupProgress::start(SoloStartupPhase::PreparingRuntime)
    } else {
        SoloStartupProgress::default()
    };

    let sidebar_store = Arc::new(Mutex::new(crate::sidebar_state::SidebarStore::load(&paths)));
    let sidebar_browser = Arc::new(crate::sidebar_browser::SidebarBrowserManager::new(
        paths.clone(),
        sidebar_store.clone(),
    ));
    let sidebar_terminal = Arc::new(crate::sidebar_terminal::SidebarTerminalManager::new());
    let state = Arc::new(HostSharedState {
        paths: paths.clone(),
        usage: usage::Usage::load(&paths, seed_archives_dir.as_deref(), &host_cfg, &sessions, dev_repo_root.as_deref()),
        seed_archives_dir,
        dev_repo_root,
        port,
        cap_token,
        boot_nonce: boot_nonce.clone(),
        reload_token: reload_token.clone(),
        host_config: RwLock::new(host_cfg.clone()),
        sessions: RwLock::new(sessions),
        read_history: Mutex::new(HistoryStore::new(paths.desktop_home.join("read-history"))),
        seed_status: RwLock::new(initial_seed_state),
        solo_status: RwLock::new(initial_solo_state),
        solo_startup_progress: RwLock::new(initial_solo_progress),
        solo_im: Mutex::new(None),
        tailscale_served_port: Mutex::new(None),
        solo_transition_lock: tokio::sync::Mutex::new(()),
        solo_start_cancel: Mutex::new(None),
        solo_update_paused: std::sync::atomic::AtomicBool::new(false),
        pending_server_switch: Mutex::new(None),
        deep_link_error: Mutex::new(None),
        network_proxy,
        im_clients: RwLock::new(im_clients),
        lan: lan::LanState::load(&paths),
        downloads: Mutex::default(),
        auth_cache: Mutex::new(HashMap::new()),
        trajectory_tickets: Mutex::new(HashMap::new()),
        work_tickets: Mutex::new(HashMap::new()),
        workspace_html_tickets: Mutex::new(HashMap::new()),
        sidebar_store,
        sidebar_browser,
        sidebar_terminal,
        sidebar_events_tickets: Mutex::new(HashMap::new()),
        sidebar_terminal_tickets: Mutex::new(HashMap::new()),
        session_tx,
        session_epoch_tx,
        notification_center: notification_center.clone(),
        ui_bridge: ui_bridge.clone(),
        shutdown_tx: Mutex::new(Some(shutdown_tx)),
        node_lifecycle_locks: Mutex::new(HashMap::new()),
        node_supervision_errors: RwLock::new(HashMap::new()),
        refresh_lock: tokio::sync::Mutex::new(()),
        refresh_flight: Mutex::new(Weak::new()),
        finishing_session: std::sync::atomic::AtomicBool::new(false),
        ui_bundle_cache: Mutex::new(HashMap::new()),
        static_asset_cache: Mutex::new(StaticAssetByteCache::default()),
        updater: crate::updater::DesktopUpdaterController::default(),
    });

    if state.is_seed_ready() {
        let initial_owner = state
            .sessions
            .read()
            .unwrap()
            .by_origin
            .get(&initial_storage_key)
            .map(|s| s.owner_id.clone());
        crate::updater::try_promote_staged_update_on_startup(
            &state,
            &initial_storage_key,
            initial_owner.as_deref(),
        );
        let _ = reconcile_webview_ui_cache(
            &state.paths,
            &initial_storage_key,
            state.dev_repo_root.as_deref(),
            state.seed_archives_dir.as_deref(),
        );
    }

    #[cfg(target_os = "macos")]
    crate::notifications::macos_notify::install_click_handler(Arc::downgrade(&state));

    if let Some(dl) = initial_deep_link {
        handle_deep_link_url(&state, dl);
    }

    write_host_state_snapshot(&state)?;

    if needs_seed_unpack {
        spawn_seed_unpack_worker(state.clone());
    } else if host_cfg.is_solo()
        || (host_cfg.should_keep_solo_running(state.paths.solo_im_db_path().is_file())
            && is_solo_available(&state))
    {
        spawn_solo_workspace_startup(state.clone());
    }

    lan::observe(&state);
    state.usage.resume(&state);
    spawn_notification_daemon(state.clone(), session_rx);
    crate::updater::spawn_updater_daemon(state.clone());

    let router = build_router(state.clone());
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    let mut url = url::Url::parse(&format!("http://127.0.0.1:{}{}", port, desktop_http::BOOTSTRAP.path))
        .expect("valid loopback URL");
    desktop_http::BootstrapQuery { nonce: boot_nonce, next: Some("/chat".into()), _cb: None }.append_to(&mut url);
    let bootstrap_url = url.to_string();
    Ok(RunningHostServer {
        state,
        port,
        bootstrap_url,
        shutdown_rx: Some(shutdown_rx),
    })
}

fn build_router(state: Arc<HostSharedState>) -> Router {
    desktop_http::routes()
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024))
        .with_state(state)
}

// The declared JSON routes already return buffered payloads. Check the exact serialized bytes before the WebView receives them.
async fn checked_json_response(response: Response, valid: fn(&Value) -> bool) -> Response {
    let status = response.status();
    let failure = status.is_client_error() || status.is_server_error();
    if !status.is_success() && !failure {
        return response;
    }
    let (parts, body) = response.into_parts();
    if let Ok(bytes) = axum::body::to_bytes(body, usize::MAX).await {
        if failure {
            // Axum extractors reject invalid input before entering the handler, sometimes with plain text.
            if parts.headers.get("content-type").and_then(|h| h.to_str().ok()).is_none_or(|h| !h.starts_with("application/json")) {
                return json_error(status, status.canonical_reason().unwrap_or("Desktop request failed"));
            }
            if serde_json::from_slice::<Value>(&bytes).is_ok_and(|value| desktop_http::valid_http_error(&value)) {
                return Response::from_parts(parts, Body::from(bytes));
            }
        } else if serde_json::from_slice::<Value>(&bytes).is_ok_and(|value| valid(&value)) {
            return Response::from_parts(parts, Body::from(bytes));
        }
    }
    json_error(StatusCode::INTERNAL_SERVER_ERROR, "Invalid Desktop operation response")
}

fn json_error(status: StatusCode, detail: impl Into<String>) -> Response {
    (status, Json(json!({ "detail": detail.into() }))).into_response()
}

async fn handle_bootstrap(
    State(state): State<Arc<HostSharedState>>,
    Query(query): Query<desktop_http::BootstrapQuery>,
) -> Response {
    if query.nonce != state.boot_nonce {
        return json_error(StatusCode::FORBIDDEN, "Invalid bootstrap nonce");
    }
    let next = query
        .next
        .as_deref()
        .filter(|p| p.starts_with('/') && !p.starts_with("//"))
        .unwrap_or("/chat");
    let cookie = format!(
        "{}={}; HttpOnly; SameSite=Strict; Path=/",
        CAP_COOKIE_NAME, state.cap_token
    );
    let mut res = Redirect::temporary(next).into_response();
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        res.headers_mut().insert(axum::http::header::SET_COOKIE, val);
    }
    res.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    res
}

async fn handle_internal_status(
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
        "window_visible": attn.window_visible,
        "window_focused": attn.visible_and_focused,
        "has_unsaved_form": attn.has_unsaved_form,
        "current_route": attn.current_route,
        "active_ui_version": bundle.as_ref().map(|b| &b.version),
        "active_node_bin": bundle.as_ref().map(|b| b.node_bin.to_string_lossy()),
    }))
    .into_response()
}

async fn handle_internal_reload(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_reload_token(&state, &headers) {
        return err;
    }
    let origin = headers.get("x-crewden-im-origin").and_then(|header| header.to_str().ok());
    if let Some(origin) = origin {
        crate::updater::on_internal_reload_assets(&state, origin);
    }
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
struct DeepLinkBody {
    url: Option<String>,
    route: Option<String>,
}

async fn handle_internal_deep_link(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<DeepLinkBody>,
) -> Response {
    if let Err(err) = verify_reload_token(&state, &headers) {
        return err;
    }
    if let Some(ref raw_url) = body.url {
        handle_deep_link_url(&state, raw_url);
        return Json(json!({
            "ok": true,
            "im_origin": state.host_config.read().unwrap().im_origin,
            "pending_server_switch": state.pending_server_switch.lock().unwrap().clone(),
            "deep_link_error": state.deep_link_error.lock().unwrap().clone(),
        }))
        .into_response();
    }
    if let Some(ref target) = body.route {
        if !target.trim().is_empty() {
            state.ui_bridge.activate_route(target);
            return Json(json!({ "ok": true, "route": target })).into_response();
        }
    }
    state.ui_bridge.focus_window();
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
struct AttentionBody {
    #[serde(default)]
    current_route: String,
    has_unsaved_form: Option<bool>,
    window_visible: Option<bool>,
    loaded_ui_sha: Option<String>,
}

async fn handle_internal_attention(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<AttentionBody>,
) -> Response {
    if let Err(err) = verify_reload_token(&state, &headers) {
        return err;
    }
    if let Some(visible) = body.window_visible {
        state.ui_bridge.set_window_visibility(visible);
    }
    if let Some(dirty) = body.has_unsaved_form {
        state.ui_bridge.set_unsaved_form(dirty);
    }
    let redirect = if body.current_route.is_empty() {
        None
    } else {
        state.ui_bridge.update_current_route(&body.current_route)
    };
    crate::updater::maybe_auto_apply_when_hidden(&state);
    Json(json!({ "ok": true, "route": redirect.as_deref().unwrap_or(&body.current_route), "navigate_to": redirect })).into_response()
}

async fn handle_v1_attention(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<AttentionBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    if let Some(sha) = &body.loaded_ui_sha {
        let storage_key = state.host_config.read().unwrap().storage_key();
        crate::updater::finish_ui_boot(&state, &storage_key, sha, true);
    }
    if let Some(dirty) = body.has_unsaved_form {
        state.ui_bridge.set_unsaved_form(dirty);
    }
    let redirect = state.ui_bridge.update_current_route(&body.current_route);
    crate::updater::maybe_auto_apply_when_hidden(&state);
    Json(json!({ "ok": true, "route": redirect.as_deref().unwrap_or(&body.current_route), "navigate_to": redirect })).into_response()
}

#[derive(Deserialize, Default)]
struct UpdaterCheckBody {
    #[serde(default)]
    manual: bool,
}

#[derive(Deserialize)]
struct UpdaterPrefsBody {
    auto_update: bool,
}

#[derive(Deserialize)]
struct UpdaterDismissBody {
    kind: String,
}

async fn handle_get_updater(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    Json(crate::updater::build_updater_snapshot(&state)).into_response()
}

async fn handle_post_updater_check(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: Option<Json<UpdaterCheckBody>>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let manual = body.map(|Json(b)| b.manual).unwrap_or(true);
    Json(crate::updater::check_for_updates(state, manual).await).into_response()
}

async fn handle_put_updater_preferences(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<UpdaterPrefsBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    match crate::updater::set_auto_update_preference(state, body.auto_update).await {
        Ok(snap) => Json(snap).into_response(),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

#[derive(Deserialize)]
struct EmptyUpdaterBody {}

async fn handle_post_updater_apply(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(_body): Json<EmptyUpdaterBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let bearer = extract_bearer_token(&headers);
    match crate::updater::apply_desktop_update(state, bearer).await {
        Ok(snap) => Json(snap).into_response(),
        Err(err) => json_error(StatusCode::CONFLICT, err),
    }
}

async fn handle_post_updater_cancel(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(_body): Json<EmptyUpdaterBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let bearer = extract_bearer_token(&headers);
    match crate::updater::cancel_desktop_update(state, bearer).await {
        Ok(snap) => Json(snap).into_response(),
        Err(err) => json_error(StatusCode::CONFLICT, err),
    }
}

async fn handle_post_updater_open_installer(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(_body): Json<EmptyUpdaterBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    match crate::updater::open_downloaded_installer(state).await {
        Ok(snap) => Json(snap).into_response(),
        Err(err) => json_error(StatusCode::BAD_REQUEST, err),
    }
}

async fn handle_post_updater_dismiss(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<UpdaterDismissBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    Json(crate::updater::dismiss_updater_notice(&state, &body.kind)).into_response()
}

async fn handle_internal_shutdown(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_reload_token(&state, &headers) {
        return err;
    }
    let shutdown = state.shutdown_tx.lock().unwrap().take();

    if let Some(tx) = shutdown { let _ = tx.send(()); }
    Json(json!({ "ok": true })).into_response()
}

fn build_context_payload(state: &HostSharedState) -> Value {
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
    })
}

async fn handle_get_context(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    Json(build_context_payload(&state)).into_response()
}

async fn handle_solo_retry(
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

async fn handle_seed_retry(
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

#[derive(Deserialize)]
struct OpenExternalBody {
    url: String,
}

async fn handle_open_external(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<OpenExternalBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    match open_external_url(&state.paths, &body.url) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(msg) => json_error(StatusCode::BAD_REQUEST, msg),
    }
}

fn require_seed_ready(state: &HostSharedState) -> Result<(), Response> {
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

fn urlencoding_segment(raw: &str) -> String {
    let mut u = url::Url::parse("http://localhost").unwrap();
    u.path_segments_mut().unwrap().push(raw);
    u.path().trim_start_matches('/').to_string()
}

/// Fast-fail Solo upstream IM/auth/WS traffic with 503 while local Solo IM is starting or failed
/// so returning-user offline-cached SPA boots in <1s without waiting on slow loopback TCP retries.
fn solo_startup_unavailable_detail(state: &HostSharedState, storage_key: &str) -> Option<String> {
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

fn read_log_tail(path: &Path, max_bytes: usize) -> Option<String> {
    let text = crate::config::read_file_tail_utf8(path, max_bytes)?;
    let trimmed = text.trim();
    if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
}

pub async fn wait_for_addr_ready(addr: SocketAddr) -> bool {
    for _ in 0..30 {
        if tokio::net::TcpStream::connect(addr).await.is_ok() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

#[cfg(test)]
#[path = "local_wire_tests.rs"]
mod local_wire_tests;

#[cfg(test)]
mod tests;
