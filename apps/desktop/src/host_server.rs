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
    StopManagedNodeOutcome,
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
mod diagnostics;
mod directory_picker;
mod history;
mod host_control;
mod html_preview;
mod identity;
mod image_viewer;
mod im_proxy;
mod im_websocket;
mod local_bridge;
mod node_admin;
mod node_lifecycle;
mod oauth;
mod server_switch;
mod sessions;
mod sidebar;
mod sidebar_terminal;
mod solo_clone;
mod solo_export;
mod solo_network;
mod startup;
mod startup_page;
mod startup_script;
mod static_files;
mod trajectory;
mod work;
mod workspace_files;
mod workspaces;

pub use diagnostics::write_host_state_snapshot;
pub use host_control::handle_deep_link_url;
pub(crate) use identity::verify_capability_guard;
pub(crate) use local_bridge::{ping_local_bridge_with_timeout, ping_local_bridge};
pub(crate) use node_lifecycle::{
    register_login, set_managed_login, should_supervise_workspace_now,
    stop_managed_node_for_storage_key_async, stop_solo_node_only,
};
pub use server_switch::apply_server_switch;
pub use sessions::refresh_stored_session_serialized;
pub(crate) use sessions::persist_auth_session_from_im;
pub(crate) use sidebar::sidebar_blocked_solo_ports;
pub use startup::spawn_seed_unpack_worker;
pub(crate) use work::LocalWorkTicket;

use asset_cache::{StaticAssetByteCache, CachedUiBundleEntry};
use auth_routes::{
    handle_im_auth_login, handle_im_auth_register, handle_im_auth_setup,
    handle_im_auth_pair_redeem, handle_im_auth_oauth_exchange, handle_im_auth_refresh,
    handle_im_auth_logout,
};
use diagnostics::{handle_internal_status, handle_get_context};
use history::{
    handle_history_socket, handle_history_state, handle_history_read, handle_history_write,
};
use host_control::{
    handle_bootstrap, handle_internal_reload, handle_internal_deep_link,
    handle_internal_attention, handle_v1_attention, handle_get_updater,
    handle_post_updater_check, handle_put_display_preferences, handle_put_notification_preferences,
    handle_put_updater_preferences,
    handle_post_updater_apply, handle_post_updater_cancel, handle_post_updater_open_installer,
    handle_post_updater_dismiss, handle_internal_shutdown, handle_open_external,
    handle_open_desktop_permissions,
};
use html_preview::handle_workspace_html_preview;
use identity::{CAP_COOKIE_NAME, VerifiedAuthIdentity, extract_bearer_token, authenticate_at};
use im_proxy::{
    CREATE_CONFIG_ACKS, inspection_timeout, im_proxy_request, percent_decode_ascii,
    is_valid_im_id_segment, handle_im_http_proxy,
};
use im_websocket::handle_im_ws_proxy;
use local_bridge::{BoxedIpcRead, BoxedIpcWrite, connect_local_bridge_ipc, write_local_bridge};
use node_admin::{
    handle_local_inspect, handle_local_probe_workers, handle_local_refresh_workers,
    handle_local_probe_acp_worker, handle_local_upsert_acp_worker, handle_local_delete_acp_worker,
    handle_local_browser,
};
use node_lifecycle::{handle_local_connect, handle_local_lifecycle, handle_local_config};
use server_switch::{handle_put_server, handle_dismiss_pending_server};
use sessions::RefreshFlight;
#[cfg(test)]
use sessions::clear_auth_session_for_origin;
use sidebar::{
    handle_sidebar_bootstrap, handle_sidebar_update_prefs, handle_sidebar_events_prepare,
    handle_sidebar_events_ws, handle_sidebar_browser_open, handle_sidebar_browser_action,
    handle_sidebar_browser_snapshot, handle_sidebar_browser_snapshot_bytes,
    handle_sidebar_browser_download_action, handle_sidebar_recent_delete,
    handle_sidebar_conversation_close,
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
use startup::{
    load_or_init_host_config, load_sessions, bind_persisted_loopback, handle_solo_retry,
    handle_seed_retry,
};
use static_files::handle_static_or_spa;
use trajectory::{
    LocalTrajectoryTicket, handle_local_trajectory_prepare, handle_local_trajectory_ws,
};
use work::{handle_local_work_prepare, handle_local_work_ws};
use workspace_files::{
    handle_workspace_open, handle_workspace_file_meta, handle_workspace_file_read,
};
use workspaces::{handle_get_workspaces, handle_post_workspaces_manage};

#[derive(Deserialize)]
struct EmptyUpdaterBody {}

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
    pub(crate) display_prefs_lock: Mutex<()>,
    pub(crate) notification_prefs_lock: Mutex<()>,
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
    pub(crate) pending_oauth_flows: Mutex<HashMap<String, oauth::PendingOAuthFlow>>,
    trajectory_tickets: Mutex<HashMap<String, LocalTrajectoryTicket>>,
    pub(crate) work_tickets: Mutex<HashMap<String, LocalWorkTicket>>,
    pub(crate) workspace_html_tickets: Mutex<HashMap<String, LocalWorkspaceHtmlTicket>>,
    pub(crate) sidebar_store: Arc<Mutex<crate::sidebar_state::SidebarStore>>,
    pub(crate) sidebar_browser: Arc<crate::sidebar_browser::SidebarBrowserManager>,
    pub(crate) sidebar_terminal: Arc<crate::sidebar_terminal::SidebarTerminalManager>,
    pub(crate) sidebar_events_tickets: Mutex<HashMap<String, crate::sidebar_state::SidebarEventsTicket>>,
    pub(crate) sidebar_terminal_tickets: Mutex<HashMap<String, crate::sidebar_state::SidebarTerminalTicket>>,
    pub(crate) image_viewer_store: Mutex<image_viewer::ImageViewerStore>,
    pub(crate) directory_picker_active: Arc<std::sync::atomic::AtomicBool>,
    pub(crate) solo_export_active: Arc<std::sync::atomic::AtomicBool>,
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

    /// Clear in-memory image viewer state and close any open independent native image viewer window.
    pub fn close_and_clear_image_viewer(&self) {
        self.image_viewer_store.lock().unwrap().clear();
        self.ui_bridge.close_image_viewer_window();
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
    crate::local_node::record_active_seed_archives_dir(seed_archives_dir.as_deref());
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
        display_prefs_lock: Mutex::new(()),
        notification_prefs_lock: Mutex::new(()),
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
        pending_oauth_flows: Mutex::new(HashMap::new()),
        trajectory_tickets: Mutex::new(HashMap::new()),
        work_tickets: Mutex::new(HashMap::new()),
        workspace_html_tickets: Mutex::new(HashMap::new()),
        sidebar_store,
        sidebar_browser,
        sidebar_terminal,
        sidebar_events_tickets: Mutex::new(HashMap::new()),
        sidebar_terminal_tickets: Mutex::new(HashMap::new()),
        image_viewer_store: Mutex::new(image_viewer::ImageViewerStore::default()),
        directory_picker_active: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        solo_export_active: Arc::new(std::sync::atomic::AtomicBool::new(false)),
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

    // Best-effort non-fatal extraction of bundled macOS / Windows desktop helper (Cua Driver)
    // so clean Macs and Windows PCs have it ready without blocking chat or browser readiness.
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let bg_paths = state.paths.clone();
        let bg_seed = state.seed_archives_dir.clone();
        tokio::task::spawn_blocking(move || {
            if let Err(err) =
                crate::local_node::ensure_bundled_cua_driver_extracted(&bg_paths, bg_seed.as_deref())
            {
                append_host_log(
                    Some(&bg_paths),
                    "WARN",
                    &format!("Bundled CuaDriver extraction skipped/failed: {err}"),
                );
            }
        });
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

fn json_error_code(status: StatusCode, code: &str, detail: impl Into<String>) -> Response {
    (status, Json(json!({ "code": code, "detail": detail.into() }))).into_response()
}

fn urlencoding_segment(raw: &str) -> String {
    let mut u = url::Url::parse("http://localhost").unwrap();
    u.path_segments_mut().unwrap().push(raw);
    u.path().trim_start_matches('/').to_string()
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
