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

const CAP_COOKIE_NAME: &str = "__crewden_desktop_cap";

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
struct VerifiedAuthIdentity {
    user_id: String,
    owner_id: String,
    cached_at: Instant,
}

#[derive(Clone)]
struct LocalTrajectoryTicket {
    storage_key: String,
    epoch: u64,
    agent_id: String,
    session_id: String,
    owner_id: String,
    node_epoch: i64,
    access_token: String,
    im_origin: String,
    bridge_endpoint: String,
    expires_at: Instant,
}

#[derive(Clone)]
pub(crate) struct LocalWorkTicket {
    storage_key: String,
    epoch: u64,
    agent_id: String,
    owner_id: String,
    bridge_endpoint: String,
    expires_at: Instant,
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

type RefreshError = (StatusCode, String);
type RefreshResult = Result<(Value, String), RefreshError>;

struct RefreshFlight {
    storage_key: String,
    runtime_origin: String,
    epoch: u64,
    refresh_token: String,
    result: watch::Receiver<Option<RefreshResult>>,
}

impl RefreshFlight {
    fn matches_session(&self, state: &HostSharedState, token: &str) -> bool {
        let config = state.host_config.read().unwrap();
        config.storage_key() == self.storage_key
            && config.context_epoch == self.epoch
            && state
                .sessions
                .read()
                .unwrap()
                .by_origin
                .get(&self.storage_key)
                .is_some_and(|entry| entry.refresh_token == token)
    }
}

fn session_changed() -> RefreshError {
    (StatusCode::CONFLICT, "Desktop session changed".into())
}

#[derive(Clone, PartialEq, Eq)]
struct FileMetaSignature {
    modified: Option<SystemTime>,
    len: u64,
    inode: u64,
}

#[derive(Clone, PartialEq, Eq)]
struct UiBundleCacheKey {
    ui_active: Option<FileMetaSignature>,
    conn_active: Option<FileMetaSignature>,
    seed_marker: Option<FileMetaSignature>,
    reload_generation: u64,
}

const STATIC_ASSET_CACHE_MAX_BYTES: usize = 32 * 1024 * 1024;
const STATIC_ASSET_CACHE_MAX_ENTRY_BYTES: usize = 4 * 1024 * 1024;
const STATIC_ASSET_CACHE_MAX_ENTRIES: usize = 4096;
const CACHE_CONTROL_NO_STORE: &str = "no-store";
const CACHE_CONTROL_IMMUTABLE_ASSET: &str = "public, max-age=31536000, immutable";

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct StaticAssetBundleKey {
    ui_frontend: PathBuf,
    ui_trajectory: PathBuf,
    version: String,
    sha256: Option<String>,
}

impl StaticAssetBundleKey {
    fn from_bundle(bundle: &ActiveBundlePaths) -> Self {
        Self {
            ui_frontend: bundle.ui_frontend.clone(),
            ui_trajectory: bundle.ui_trajectory.clone(),
            version: bundle.version.clone(),
            sha256: bundle.sha256.clone(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct StaticAssetCacheKey {
    bundle: StaticAssetBundleKey,
    scope: &'static str,
    rel_key: String,
}

struct CachedStaticAsset {
    bytes: Bytes,
    last_used: u64,
    signature: Option<FileMetaSignature>,
}

struct StaticAssetByteCache {
    entries: HashMap<StaticAssetCacheKey, CachedStaticAsset>,
    total_bytes: usize,
    max_bytes: usize,
    max_entry_bytes: usize,
    max_entries: usize,
    clock: u64,
    hits: u64,
    misses: u64,
    evictions: u64,
}

impl Default for StaticAssetByteCache {
    fn default() -> Self {
        Self::with_limits(
            STATIC_ASSET_CACHE_MAX_BYTES,
            STATIC_ASSET_CACHE_MAX_ENTRY_BYTES,
            STATIC_ASSET_CACHE_MAX_ENTRIES,
        )
    }
}

impl StaticAssetByteCache {
    fn with_limits(max_bytes: usize, max_entry_bytes: usize, max_entries: usize) -> Self {
        Self {
            entries: HashMap::new(),
            total_bytes: 0,
            max_bytes,
            max_entry_bytes,
            max_entries,
            clock: 0,
            hits: 0,
            misses: 0,
            evictions: 0,
        }
    }

    fn next_tick(&mut self) -> u64 {
        self.clock = self.clock.wrapping_add(1);
        self.clock
    }

    fn get(&mut self, key: &StaticAssetCacheKey, expected_sig: Option<&FileMetaSignature>) -> Option<Bytes> {
        let tick = self.next_tick();
        if let Some(entry) = self.entries.get_mut(key) {
            if let Some(sig) = expected_sig {
                if entry.signature.as_ref() != Some(sig) {
                    self.misses = self.misses.saturating_add(1);
                    return None;
                }
            }
            entry.last_used = tick;
            self.hits = self.hits.saturating_add(1);
            return Some(entry.bytes.clone());
        }
        self.misses = self.misses.saturating_add(1);
        None
    }

    fn insert(&mut self, key: StaticAssetCacheKey, bytes: Bytes, signature: Option<FileMetaSignature>) {
        if key.rel_key.is_empty() || self.max_bytes == 0 || self.max_entries == 0 {
            return;
        }
        let byte_len = bytes.len();
        if byte_len > self.max_entry_bytes || byte_len > self.max_bytes {
            self.remove(&key);
            return;
        }
        if let Some(prev) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.bytes.len());
        }
        while self.total_bytes.saturating_add(byte_len) > self.max_bytes
            || self.entries.len() >= self.max_entries
        {
            let Some(lru_key) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(evicted) = self.entries.remove(&lru_key) {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.bytes.len());
                self.evictions = self.evictions.saturating_add(1);
            }
        }
        let tick = self.next_tick();
        self.total_bytes = self.total_bytes.saturating_add(byte_len);
        self.entries.insert(
            key,
            CachedStaticAsset {
                bytes,
                last_used: tick,
                signature,
            },
        );
    }

    fn remove(&mut self, key: &StaticAssetCacheKey) {
        if let Some(removed) = self.entries.remove(key) {
            self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
        }
    }

    fn remove_bundle(&mut self, bundle: &StaticAssetBundleKey) {
        let mut freed = 0usize;
        self.entries.retain(|k, v| {
            if &k.bundle == bundle {
                freed = freed.saturating_add(v.bytes.len());
                false
            } else {
                true
            }
        });
        self.total_bytes = self.total_bytes.saturating_sub(freed);
    }
}

struct CachedUiBundleEntry {
    key: UiBundleCacheKey,
    bundle: ActiveBundlePaths,
    bundle_key: StaticAssetBundleKey,
}

fn file_meta_signature(path: &Path) -> Option<FileMetaSignature> {
    let meta = fs::metadata(path).ok()?;
    #[cfg(unix)]
    let inode = {
        use std::os::unix::fs::MetadataExt;
        meta.ino()
    };
    #[cfg(not(unix))]
    let inode = 0;
    Some(FileMetaSignature {
        modified: meta.modified().ok(),
        len: meta.len(),
        inode,
    })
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

    fn compute_ui_bundle_cache_key(&self, storage_key: &str) -> UiBundleCacheKey {
        let conn_active = self
            .paths
            .desktop_active_path(storage_key)
            .ok()
            .and_then(|p| file_meta_signature(&p));
        UiBundleCacheKey {
            ui_active: file_meta_signature(&self.paths.desktop_ui_active_path()),
            conn_active,
            seed_marker: file_meta_signature(&self.paths.seed_marker_path()),
            reload_generation: self
                .updater
                .reload_generation
                .load(std::sync::atomic::Ordering::SeqCst),
        }
    }

    /// Resolve the active UI bundle using a pointer-mtime/inode/generation-validated cache.
    /// Must be called from a blocking thread to keep FS metadata checks off Tokio worker threads.
    pub(crate) fn resolve_cached_ui_bundle(&self, storage_key: &str) -> Result<ActiveBundlePaths, String> {
        let key = self.compute_ui_bundle_cache_key(storage_key);
        if let Some(hit) = self
            .ui_bundle_cache
            .lock()
            .unwrap()
            .get(storage_key)
            .filter(|entry| entry.key == key)
            .map(|entry| entry.bundle.clone())
        {
            return Ok(hit);
        }
        let bundle = resolve_active_ui_bundle(&self.paths, storage_key, self.dev_repo_root.as_deref())?;
        let new_bundle_key = StaticAssetBundleKey::from_bundle(&bundle);
        // Lock ordering invariant: always acquire `ui_bundle_cache` before `static_asset_cache`.
        let mut cache = self.ui_bundle_cache.lock().unwrap();
        let old_bundle_key = cache
            .insert(
                storage_key.to_string(),
                CachedUiBundleEntry {
                    key,
                    bundle: bundle.clone(),
                    bundle_key: new_bundle_key.clone(),
                },
            )
            .map(|entry| entry.bundle_key);
        if let Some(old_key) = old_bundle_key {
            if old_key != new_bundle_key && !cache.values().any(|entry| entry.bundle_key == old_key) {
                self.static_asset_cache.lock().unwrap().remove_bundle(&old_key);
            }
        }
        Ok(bundle)
    }

    fn invalidate_cached_ui_bundle(&self, storage_key: &str) {
        let mut cache = self.ui_bundle_cache.lock().unwrap();
        if let Some(removed) = cache.remove(storage_key) {
            if !cache.values().any(|entry| entry.bundle_key == removed.bundle_key) {
                self.static_asset_cache.lock().unwrap().remove_bundle(&removed.bundle_key);
            }
        }
    }

    fn get_cached_static_bytes(
        &self,
        bundle_key: &StaticAssetBundleKey,
        scope: &'static str,
        rel_key: &str,
    ) -> Option<Bytes> {
        if rel_key.is_empty() {
            return None;
        }
        let cache_key = StaticAssetCacheKey {
            bundle: bundle_key.clone(),
            scope,
            rel_key: rel_key.to_string(),
        };
        self.static_asset_cache.lock().unwrap().get(&cache_key, None)
    }

    pub fn rebuild_http_client(&self) {
        if let Ok(next) = ImClients::via_broker(&self.network_proxy) {
            *self.im_clients.write().unwrap() = next;
        }
    }

    /// Let an accepted rotating-token exchange persist its result within the quit budget.
    pub async fn finish_auth_for_exit(&self, remaining: Duration) -> bool {
        self.finishing_session.store(true, std::sync::atomic::Ordering::SeqCst);
        tokio::time::timeout(remaining, self.refresh_lock.lock()).await.is_ok()
    }

    /// Hold the session read lock through a notification side effect so a switch cannot overtake it.
    pub(crate) fn with_notification_session(&self, expected: &ActiveDaemonSession, action: impl FnOnce()) {
        let current = self.session_tx.borrow();
        if current.as_ref().is_some_and(|s| s.same_principal(expected)) {
            action();
        }
    }

    pub(crate) fn set_notification_session(&self, next: Option<ActiveDaemonSession>) {
        self.session_tx.send_modify(|current| {
            let changed = match (current.as_ref(), next.as_ref()) {
                (Some(old), Some(new)) => !old.same_principal(new),
                (None, None) => false,
                _ => true,
            };
            if changed {
                clear_stale_notifications(&self.paths, None);
                self.ui_bridge.clear_session_navigation();
                self.notification_center.clear_conversations(self.ui_bridge.as_ref());
                self.notification_center.set_ws_connected(false);
            }
            *current = next;
        });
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

    pub fn node_lifecycle_lock(&self, storage_key: &str) -> Arc<Mutex<()>> {
        let key = if storage_key == SOLO_STORAGE_KEY {
            SOLO_STORAGE_KEY.to_string()
        } else {
            normalize_im_origin(storage_key).unwrap_or_else(|_| storage_key.to_string())
        };
        let mut map = self.node_lifecycle_locks.lock().unwrap();
        map.entry(key)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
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

fn verify_reload_token(state: &HostSharedState, headers: &HeaderMap) -> Result<(), Response> {
    let provided = headers
        .get("x-crewden-reload-token")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if provided.is_empty() || provided != state.reload_token {
        return Err(json_error(StatusCode::FORBIDDEN, "Invalid internal reload token"));
    }
    Ok(())
}

pub(crate) fn verify_capability_guard(state: &HostSharedState, headers: &HeaderMap) -> Result<(), Response> {
    let expected_origin = format!("http://127.0.0.1:{}", state.port);
    if let Some(origin) = headers.get("origin").and_then(|v| v.to_str().ok()) {
        if origin != expected_origin {
            return Err(json_error(
                StatusCode::FORBIDDEN,
                "Cross-origin access to Crewden loopback host is forbidden",
            ));
        }
    }
    let cookie_hdr = headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let has_cap = cookie_hdr.split(';').any(|part| {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            k.trim() == CAP_COOKIE_NAME && v.trim() == state.cap_token
        } else {
            false
        }
    });
    if !has_cap {
        return Err(json_error(
            StatusCode::FORBIDDEN,
            "Missing Crewden Desktop capability cookie",
        ));
    }
    Ok(())
}

fn extract_bearer_token(headers: &HeaderMap) -> Option<String> {
    let auth = headers.get("authorization")?.to_str().ok()?;
    let rest = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer "))?;
    let trimmed = rest.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

async fn authenticate_caller(
    state: &HostSharedState,
    headers: &HeaderMap,
) -> Result<(String, VerifiedAuthIdentity), Response> {
    let (im_origin, key) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.runtime_im_origin(), cfg.storage_key())
    };
    authenticate_at(state, headers, &im_origin, &key).await
}

async fn authenticate_at(
    state: &HostSharedState,
    headers: &HeaderMap,
    im_origin: &str,
    key: &str,
) -> Result<(String, VerifiedAuthIdentity), Response> {
    let token = extract_bearer_token(headers)
        .ok_or_else(|| json_error(StatusCode::UNAUTHORIZED, "Missing Bearer access token"))?;
    let cache_key = format!("{key}::{im_origin}::{}", sha256_hex(token.as_bytes()));
    {
        let cache = state.auth_cache.lock().unwrap();
        if let Some(hit) = cache.get(&cache_key) {
            if hit.cached_at.elapsed() < Duration::from_secs(5) {
                return Ok((token, hit.clone()));
            }
        }
    }

    lan::check(state, key, im_origin).await.map_err(|e| json_error(StatusCode::SERVICE_UNAVAILABLE,e))?;
    let res = desktop_http::IM_ME.request(&state.im_api_client(key), im_origin)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|_| json_error(StatusCode::SERVICE_UNAVAILABLE, "Upstream IM unavailable"))?;
    if res.status() == reqwest::StatusCode::UNAUTHORIZED
        || res.status() == reqwest::StatusCode::FORBIDDEN
    {
        return Err(json_error(StatusCode::UNAUTHORIZED, "Invalid or expired session"));
    }
    if !res.status().is_success() {
        return Err(json_error(
            StatusCode::BAD_GATEWAY,
            "Could not verify account identity",
        ));
    }
    let user: Value = res
        .json()
        .await
        .map_err(|_| json_error(StatusCode::BAD_GATEWAY, "Malformed user profile"))?;
    let user_id = user["id"].as_str().unwrap_or("").to_string();
    let owner_id = user["owner_id"]
        .as_str()
        .unwrap_or(&user_id)
        .to_string();
    if user_id.is_empty() || owner_id.is_empty() {
        return Err(json_error(StatusCode::UNAUTHORIZED, "Incomplete account identity"));
    }
    let verified = VerifiedAuthIdentity {
        user_id,
        owner_id,
        cached_at: Instant::now(),
    };
    state
        .auth_cache
        .lock()
        .unwrap()
        .insert(cache_key, verified.clone());
    Ok((token, verified))
}

enum HistoryRequest {
    State,
    Read(HistoryRead),
    Write(HistoryWrite),
}

type HistoryOwner = (String, String, u64);

async fn history_result(state: Arc<HostSharedState>, op: HistoryRequest, owner: Option<HistoryOwner>) -> Result<Value, StatusCode> {
    tokio::task::spawn_blocking(move || {
        // Keep this lock order through disk commit and identity replacement alike.
        let config = state.host_config.read().unwrap();
        let storage_key = config.storage_key();
        let sessions = state.sessions.read().unwrap();
        let Some(user) = sessions.by_origin.get(&storage_key) else {
            return Err(StatusCode::UNAUTHORIZED);
        };
        if let Some((expected_key,user_id,epoch)) = owner {
            if expected_key != storage_key || user_id != user.user_id || epoch != config.context_epoch {
                return Err(StatusCode::CONFLICT);
            }
        }
        let scope = HistoryScope::new(&storage_key, &user.user_id);
        let mut history = state.read_history.lock().unwrap();
        let generation = history.generation(config.context_epoch, &scope);
        let expected = match &op {
            HistoryRequest::Read(r) => Some(&r.generation),
            HistoryRequest::Write(w) => Some(&w.generation),
            HistoryRequest::State => None,
        };
        if expected.is_some_and(|token| token != &generation) {
            return Err(StatusCode::CONFLICT);
        }
        let response = match op {
            HistoryRequest::State => {
                let (usage, conversations) = match history.state(&scope) {
                    Ok((bytes, conversations)) => (Some(bytes), conversations),
                    Err(_) => (history.usage().ok(), Vec::new()),
                };
                Ok(json!({"generation":generation,"user_id":user.user_id,"im_origin":config.im_origin,
                    "bytes":usage.unwrap_or(0), "usage_known":usage.is_some(), "conversations":conversations}))
            },
            HistoryRequest::Read(r) => history.read(&scope,&r.conversation_id,r.root_id.as_deref()).map(|(messages,topics)| json!({
                "generation":generation, "messages":messages, "topics":topics,
            })),
            HistoryRequest::Write(w) => history.apply(&scope,w.action).map(|bytes| json!({
                "generation":history.generation(config.context_epoch,&scope), "bytes":bytes,
            })),
        };
        response.map_err(|_:std::io::Error| StatusCode::SERVICE_UNAVAILABLE)
    }).await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

async fn history_response(state: Arc<HostSharedState>, headers: HeaderMap, op: HistoryRequest) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) { return err; }
    let mut response = match history_result(state, op, None).await {
        Ok(value) => Json(value).into_response(),
        Err(status) => json_error(status, "Desktop history is unavailable in this context"),
    };
    response.headers_mut().insert("cache-control", HeaderValue::from_static("no-store"));
    response
}

#[derive(Deserialize)]
#[serde(tag="action", rename_all="snake_case")]
enum HistorySocketRequest {
    State { seq: u64 },
    Read { seq: u64, #[serde(flatten)] read: HistoryRead },
}

// WebViews limit concurrent HTTP/1 requests per origin. IM proxy requests on slow networks
// can otherwise queue an entirely local text read behind several remote round trips.
async fn handle_history_socket(State(state): State<Arc<HostSharedState>>, headers: HeaderMap, upgrade: WebSocketUpgrade) -> Response {
    if let Err(err) = verify_capability_guard(&state,&headers) { return err; }
    let owner = {
        let cfg = state.host_config.read().unwrap();
        let storage_key = cfg.storage_key();
        let sessions = state.sessions.read().unwrap();
        let Some(session) = sessions.by_origin.get(&storage_key) else {
            return json_error(StatusCode::UNAUTHORIZED, "Desktop login required");
        };
        (storage_key, session.user_id.clone(), cfg.context_epoch)
    };
    upgrade.max_message_size(16 * 1024).on_upgrade(move |mut socket| async move {
        while let Some(Ok(frame)) = socket.recv().await {
            let text = match frame {
                AxumWsMessage::Text(text) => text,
                AxumWsMessage::Close(_) => break,
                _ => continue,
            };
            let (seq, op) = match serde_json::from_str::<HistorySocketRequest>(&text) {
                Ok(HistorySocketRequest::State {seq}) => (seq, HistoryRequest::State),
                Ok(HistorySocketRequest::Read {seq,read}) => (seq, HistoryRequest::Read(read)),
                Err(_) => break,
            };
            let (status,result) = match history_result(state.clone(),op,Some(owner.clone())).await {
                Ok(result) => (StatusCode::OK,result),
                Err(status) => (status,Value::Null),
            };
            let reply = json!({"seq":seq,"status":status.as_u16(),"result":result});
            if socket.send(AxumWsMessage::Text(reply.to_string().into())).await.is_err() { break; }
        }
    })
}

async fn handle_history_state(State(state): State<Arc<HostSharedState>>, headers: HeaderMap) -> Response {
    history_response(state, headers, HistoryRequest::State).await
}
async fn handle_history_read(State(state): State<Arc<HostSharedState>>, headers: HeaderMap, Json(body): Json<HistoryRead>) -> Response {
    history_response(state, headers, HistoryRequest::Read(body)).await
}
async fn handle_history_write(State(state): State<Arc<HostSharedState>>, headers: HeaderMap, Json(body): Json<HistoryWrite>) -> Response {
    history_response(state, headers, HistoryRequest::Write(body)).await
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

#[derive(Deserialize)]
struct SwitchServerBody {
    mode: Option<String>,
    im_origin: Option<String>,
}

pub fn apply_server_switch(
    state: &HostSharedState,
    raw_origin: &str,
) -> Result<PersistedHostConfig, String> {
    let normalized = normalize_im_origin(raw_origin)?;
    let mut config = state.host_config.write().unwrap();
    let mut next_cfg = config.clone();
    if next_cfg.workspace_mode != WorkspaceMode::Remote || next_cfg.im_origin != normalized {
        next_cfg.workspace_mode = WorkspaceMode::Remote;
        next_cfg.im_origin = normalized.clone();
        next_cfg.context_epoch += 1;
    }
    next_cfg.last_remote_im_origin = Some(normalized.clone());
    next_cfg.upsert_workspace(&next_cfg.storage_key(), WorkspaceMode::Remote, &normalized, None, now_secs());
    *state.pending_server_switch.lock().unwrap() = None;
    *state.deep_link_error.lock().unwrap() = None;
    write_private_json(&state.paths.host_config_path(), &next_cfg)?;
    *config = next_cfg.clone();
    state.auth_cache.lock().unwrap().clear();
    state.trajectory_tickets.lock().unwrap().clear();
    state.work_tickets.lock().unwrap().clear();
    state.workspace_html_tickets.lock().unwrap().clear();
    state.sidebar_events_tickets.lock().unwrap().clear();
    state.sidebar_terminal_tickets.lock().unwrap().clear();
    state.sidebar_browser.teardown_live_all();
    state.sidebar_terminal.teardown_all_async();
    let _ = state.session_epoch_tx.send(next_cfg.context_epoch);

    let storage_key = next_cfg.storage_key();
    let daemon_session = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(&storage_key)
        .cloned()
        .map(|session| ActiveDaemonSession {
            storage_key,
            im_origin: next_cfg.runtime_im_origin(),
            session,
        });
    state.set_notification_session(daemon_session);
    drop(config);
    let _ = write_host_state_snapshot(state);
    Ok(next_cfg)
}

pub(crate) async fn stop_managed_node_for_storage_key_async(
    state: &HostSharedState,
    storage_key: &str,
) {
    let owner_hint = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(storage_key)
        .map(|s| s.owner_id.clone());
    let runtime_origin_hint = if storage_key == SOLO_STORAGE_KEY {
        state.active_solo_runtime_origin()
    } else {
        state.host_config.read().unwrap().origin_for_key(storage_key)
    };
    let paths = state.paths.clone();
    let dev = state.dev_repo_root.clone();
    let lock = state.node_lifecycle_lock(storage_key);
    let key = storage_key.to_string();
    let _ = tokio::task::spawn_blocking(move || {
        stop_managed_node_for_storage_key(
            &paths,
            dev.as_deref(),
            &lock,
            &key,
            Some(&runtime_origin_hint),
            owner_hint.as_deref(),
        );
    })
    .await;
}

pub(crate) async fn stop_solo_node_only(state: &HostSharedState) {
    stop_managed_node_for_storage_key_async(state, SOLO_STORAGE_KEY).await;
}

fn start_background_remote_node_if_managed(state: Arc<HostSharedState>, storage_key: String) {
    if !state.is_seed_ready() || storage_key == SOLO_STORAGE_KEY {
        return;
    }
    let owner_opt = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(&storage_key)
        .map(|s| s.owner_id.clone())
        .or_else(|| {
            state
                .paths
                .connection_config_path(&storage_key)
                .ok()
                .and_then(|p| fs::read_to_string(p).ok())
                .and_then(|raw| crate::updater::parse_node_owner_id_from_config(&raw))
        });
    let Some(owner_id) = owner_opt else {
        return;
    };
    std::thread::spawn(move || {
        let Ok(active_path) = state.paths.desktop_active_path(&storage_key) else {
            return;
        };
        let lock = state.node_lifecycle_lock(&storage_key);
        let _guard = lock.lock().unwrap();
        let Ok(active_raw) = fs::read_to_string(&active_path) else {
            return;
        };
        if serde_json::from_str::<Value>(&active_raw)
            .ok()
            .and_then(|v| v["user_stopped"].as_bool())
            == Some(true)
        {
            return;
        }
        let Ok(bundle) =
            resolve_active_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())
        else {
            return;
        };
        let origin = state.host_config.read().unwrap().origin_for_key(&storage_key);
        let _ = run_local_admin_sync(
            &state.paths,
            &bundle,
            &origin,
            LocalAdminCommand::Lifecycle,
            Some(&owner_id),
            None,
            Some(&json!({ "action": "start" })),
            Some(&storage_key),
        );
    });
}

async fn probe_workspace_node_online(state: &HostSharedState, storage_key: &str) -> (bool, bool) {
    let Ok(conn_dir) = state.paths.connection_dir(storage_key) else {
        return (false, false);
    };
    let active_path = conn_dir.join(".desktop-active.json");
    let node_managed = active_path.is_file();
    if !node_managed {
        return (false, false);
    }
    let config_path = conn_dir.join("config.yaml");
    if config_path.is_file() {
        let endpoint = local_node_bridge_endpoint(&config_path);
        if let Some(ping) =
            ping_local_bridge_with_timeout(&endpoint, Duration::from_millis(80)).await
        {
            let online = ping["ready"].as_bool() == Some(true)
                && ping["connected"].as_bool() == Some(true);
            return (true, online);
        }
    }
    let gw_state_path = conn_dir.join(".gateway-state.json");
    if let Ok(raw) = fs::read_to_string(&gw_state_path) {
        if let Ok(gw) = serde_json::from_str::<Value>(&raw) {
            let ready = gw["ready"].as_bool() == Some(true);
            let connected = gw["connected"].as_bool() == Some(true);
            let pid_alive = gw["pid"]
                .as_u64()
                .and_then(|p| u32::try_from(p).ok())
                .filter(|p| *p > 0)
                .map(crate::is_os_pid_alive)
                .unwrap_or(false);
            if ready && connected && pid_alive {
                return (true, true);
            }
        }
    }
    (true, false)
}

async fn build_workspaces_snapshot(state: &HostSharedState) -> Value {
    let (cfg, sessions_map, solo_running) = {
        let cfg = state.host_config.read().unwrap().clone();
        let sessions = state.sessions.read().unwrap().by_origin.clone();
        let solo_running = state.is_solo_process_running();
        (cfg, sessions, solo_running)
    };
    let active_storage_key = cfg.storage_key();
    let mut entries = cfg.saved_workspaces.clone();
    if !entries.iter().any(|w| w.storage_key == active_storage_key) {
        let default_label = if cfg.is_solo() {
            DEFAULT_SOLO_WORKSPACE_LABEL.to_string()
        } else {
            PersistedHostConfig::default_remote_label(&cfg.im_origin)
        };
        entries.push(crate::config::SavedWorkspaceEntry {
            storage_key: active_storage_key.clone(),
            mode: cfg.workspace_mode,
            im_origin: if cfg.is_solo() {
                state.active_solo_runtime_origin()
            } else {
                cfg.im_origin.clone()
            },
            label: default_label,
            keep_alive_in_background: true,
            last_used_at: now_secs(),
            lan_im_id: None,
        });
    }
    entries.sort_by(|a, b| {
        let a_solo = a.storage_key == SOLO_STORAGE_KEY;
        let b_solo = b.storage_key == SOLO_STORAGE_KEY;
        b_solo
            .cmp(&a_solo)
            .then_with(|| {
                let a_active = a.storage_key == active_storage_key;
                let b_active = b.storage_key == active_storage_key;
                b_active.cmp(&a_active)
            })
            .then_with(|| b.last_used_at.cmp(&a.last_used_at))
            .then_with(|| a.storage_key.cmp(&b.storage_key))
    });

    let probes = futures_util::future::join_all(
        entries
            .iter()
            .map(|entry| probe_workspace_node_online(state, &entry.storage_key)),
    )
    .await;

    let mut items = Vec::with_capacity(entries.len());
    for (entry, (node_managed, node_online)) in entries.into_iter().zip(probes) {
        let is_solo_entry = entry.storage_key == SOLO_STORAGE_KEY;
        let session = sessions_map.get(&entry.storage_key);
        let has_session = session.is_some();
        let account_display_name = session
            .and_then(|s| s.cached_user.as_ref())
            .and_then(|u| u["display_name"].as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let account_username = session.and_then(|s| {
            let trimmed = s.username.trim();
            if !trimmed.is_empty() {
                Some(trimmed.to_string())
            } else {
                s.cached_user
                    .as_ref()
                    .and_then(|u| u["username"].as_str())
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_string)
            }
        });
        let im_origin = if is_solo_entry {
            state.active_solo_runtime_origin()
        } else {
            entry.im_origin
        };
        let team_name = session
            .and_then(|s| s.cached_user.as_ref())
            .and_then(|u| u["team"]["name"].as_str())
            .filter(|name| !name.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| if is_solo_entry {
                DEFAULT_SOLO_WORKSPACE_LABEL.to_string()
            } else {
                PersistedHostConfig::default_remote_label(&im_origin)
            });
        let clamped_last_used = entry.last_used_at.min(9_007_199_254_740_991) as i64;
        items.push(json!({
            "storage_key": entry.storage_key,
            "mode": entry.mode.as_str(),
            "im_origin": im_origin,
            "label": team_name,
            "team_name": team_name,
            "keep_alive_in_background": entry.keep_alive_in_background,
            "is_active": entry.storage_key == active_storage_key,
            "has_session": has_session,
            "account_display_name": account_display_name,
            "account_username": account_username,
            "node_managed": node_managed,
            "node_online": node_online,
            "solo_running": if is_solo_entry { solo_running } else { false },
            "last_used_at": clamped_last_used,
        }));
    }

    json!({
        "active_storage_key": active_storage_key,
        "items": items,
    })
}

async fn handle_get_workspaces(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    Json(build_workspaces_snapshot(&state).await).into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ManageWorkspaceBody {
    action: String,
    storage_key: String,
    keep_alive_in_background: Option<bool>,
}

async fn handle_post_workspaces_manage(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<ManageWorkspaceBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    match body.action.as_str() {
        "update" => {
            let (updated_entry, is_active) = {
                let mut cfg = state.host_config.write().unwrap();
                let entry = match cfg.update_workspace(
                    &body.storage_key,
                    body.keep_alive_in_background,
                ) {
                    Ok(e) => e,
                    Err((code, msg)) => {
                        let status =
                            StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST);
                        return json_error(status, msg);
                    }
                };
                if let Err(msg) = write_private_json(&state.paths.host_config_path(), &*cfg) {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
                }
                let is_active = cfg.storage_key() == entry.storage_key;
                (entry, is_active)
            };

            if !is_active {
                if body.keep_alive_in_background == Some(false) {
                    if updated_entry.storage_key == SOLO_STORAGE_KEY {
                        if let Some(tx) = state.solo_start_cancel.lock().unwrap().as_ref() {
                            let _ = tx.send(true);
                        }
                        let _solo_guard = state.solo_transition_lock.lock().await;
                        stop_solo_node_only(&state).await;
                        stop_active_solo_im(&state).await;
                        disable_tailscale_serve_for_solo(&state).await;
                        state.set_solo_ready();
                    } else {
                        stop_managed_node_for_storage_key_async(&state, &updated_entry.storage_key)
                            .await;
                    }
                } else if body.keep_alive_in_background == Some(true) && state.is_seed_ready() {
                    if updated_entry.storage_key == SOLO_STORAGE_KEY {
                        if state.paths.solo_im_db_path().is_file()
                            && !state.is_solo_process_running()
                            && is_solo_available(&state)
                        {
                            spawn_solo_workspace_startup(state.clone());
                        }
                    } else {
                        start_background_remote_node_if_managed(
                            state.clone(),
                            updated_entry.storage_key.clone(),
                        );
                    }
                }
            }
            Json(build_workspaces_snapshot(&state).await).into_response()
        }
        "remove" => {
            let trimmed_raw = body.storage_key.trim();
            if trimmed_raw == SOLO_STORAGE_KEY {
                return json_error(StatusCode::BAD_REQUEST, "本机团队为内置团队，不支持移除");
            }
            let target_key =
                normalize_im_origin(trimmed_raw).unwrap_or_else(|_| trimmed_raw.to_string());
            {
                let cfg = state.host_config.read().unwrap();
                if cfg.storage_key() == target_key || cfg.storage_key() == trimmed_raw {
                    return json_error(
                        StatusCode::CONFLICT,
                        "当前正在使用该空间，请先切换到其他空间后再移除",
                    );
                }
                if !cfg
                    .saved_workspaces
                    .iter()
                    .any(|w| w.storage_key == target_key || w.storage_key == trimmed_raw)
                {
                    return json_error(StatusCode::NOT_FOUND, "未找到该团队");
                }
            }

            stop_managed_node_for_storage_key_async(&state, &target_key).await;
            if let Ok(active_path) = state.paths.desktop_active_path(&target_key) {
                let _ = fs::remove_file(active_path);
            }
            let (removed_norm_uid, removed_raw_uid) = {
                let mut sessions = state.sessions.write().unwrap();
                let removed_norm = sessions.by_origin.remove(&target_key);
                let removed_raw = if target_key != trimmed_raw {
                    sessions.by_origin.remove(trimmed_raw)
                } else {
                    None
                };
                if removed_norm.is_some() || removed_raw.is_some() {
                    let _ = write_private_json(&state.paths.sessions_path(), &*sessions);
                }
                (
                    removed_norm.map(|s| s.user_id),
                    removed_raw.map(|s| s.user_id),
                )
            };
            {
                let mut history = state.read_history.lock().unwrap();
                let _ = history.forget_origin(&target_key);
                if target_key != trimmed_raw {
                    let _ = history.forget_origin(trimmed_raw);
                }
            }
            {
                let mut retired = {
                    let mut sidebar = state.sidebar_store.lock().unwrap();
                    let mut uuids = sidebar.forget_origin(&target_key);
                    if let Some(uid) = removed_norm_uid.as_deref() {
                        uuids.extend(sidebar.forget_identity(&target_key, uid));
                    }
                    if target_key != trimmed_raw {
                        uuids.extend(sidebar.forget_origin(trimmed_raw));
                        if let Some(uid) = removed_raw_uid.as_deref() {
                            uuids.extend(sidebar.forget_identity(trimmed_raw, uid));
                        }
                    }
                    uuids
                };
                retired.sort();
                retired.dedup();
                state
                    .sidebar_browser
                    .teardown_origin_and_wipe_partitions(&target_key, retired);
                state.sidebar_terminal.teardown_storage_key(&target_key);
            }
            crate::updater::forget_origin(&state, &target_key);
            {
                let mut cfg = state.host_config.write().unwrap();
                if let Err((code, msg)) = cfg.remove_remote_workspace(&target_key) {
                    let status = StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST);
                    return json_error(status, msg);
                }
                if let Err(msg) = write_private_json(&state.paths.host_config_path(), &*cfg) {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
                }
            }
            state.usage.invalidate(&target_key);
            let _ = write_host_state_snapshot(&state);
            Json(build_workspaces_snapshot(&state).await).into_response()
        }
        _ => json_error(
            StatusCode::BAD_REQUEST,
            "Unsupported workspace management action",
        ),
    }
}

async fn handle_put_server(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SwitchServerBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let want_solo = match body.mode.as_deref() {
        Some("solo") => true,
        Some("remote") | None => false,
        Some(_) => return json_error(StatusCode::BAD_REQUEST, "Unsupported workspace mode"),
    };

    if want_solo {
        if state.is_seed_ready() && !is_solo_available(&state) {
            return json_error(
                StatusCode::BAD_REQUEST,
                "当前运行包未包含本机工作区组件，请升级至最新官方安装包后再试。",
            );
        }
        let (was_solo, prev_key, prev_keep_alive, already_solo_ready) = {
            let cfg = state.host_config.read().unwrap();
            let key = cfg.storage_key();
            (
                cfg.is_solo(),
                key.clone(),
                cfg.workspace_keep_alive(&key),
                cfg.is_solo() && state.is_solo_ready(),
            )
        };
        if already_solo_ready {
            return Json(build_context_payload(&state)).into_response();
        }
        if !was_solo && !prev_keep_alive {
            stop_managed_node_for_storage_key_async(&state, &prev_key).await;
        }

        // Sub-second hot switch if background ManagedSoloImProcess is already running & healthy!
        let active_bg_origin = if state.is_solo_process_running() {
            let candidate = state.active_solo_runtime_origin();
            let healthy = desktop_http::HEALTH
                .request(&state.http_client(), &candidate)
                .timeout(Duration::from_millis(800))
                .send()
                .await
                .is_ok_and(|r| r.status().is_success());
            if healthy {
                Some(candidate)
            } else {
                None
            }
        } else {
            None
        };

        if let Some(bg_origin) = active_bg_origin {
            let next_cfg = {
                let mut config = state.host_config.write().unwrap();
                let mut next = config.clone();
                if !next.is_solo() {
                    next.last_remote_im_origin = Some(next.im_origin.clone());
                    next.workspace_mode = WorkspaceMode::Solo;
                    next.context_epoch += 1;
                }
                next.im_origin = bg_origin.clone();
                next.upsert_workspace(
                    SOLO_STORAGE_KEY,
                    WorkspaceMode::Solo,
                    &bg_origin,
                    Some(DEFAULT_SOLO_WORKSPACE_LABEL),
                    now_secs(),
                );
                *state.pending_server_switch.lock().unwrap() = None;
                *state.deep_link_error.lock().unwrap() = None;
                if let Err(msg) = write_private_json(&state.paths.host_config_path(), &next) {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
                }
                *config = next.clone();
                next
            };
            state.auth_cache.lock().unwrap().clear();
            state.trajectory_tickets.lock().unwrap().clear();
            state.work_tickets.lock().unwrap().clear();
            state.workspace_html_tickets.lock().unwrap().clear();
            state.sidebar_events_tickets.lock().unwrap().clear();
            state.sidebar_terminal_tickets.lock().unwrap().clear();
            state.sidebar_browser.teardown_live_all();
            state.sidebar_terminal.teardown_all_async();
            let _ = state.session_epoch_tx.send(next_cfg.context_epoch);
            let missing_session = !state
                .sessions
                .read()
                .unwrap()
                .by_origin
                .contains_key(SOLO_STORAGE_KEY);
            if missing_session {
                let _ = rebootstrap_active_solo_session(&state).await;
            }
            let daemon_session = state
                .sessions
                .read()
                .unwrap()
                .by_origin
                .get(SOLO_STORAGE_KEY)
                .cloned()
                .map(|session| ActiveDaemonSession {
                    storage_key: SOLO_STORAGE_KEY.to_string(),
                    im_origin: bg_origin,
                    session,
                });
            state.set_notification_session(daemon_session);
            state.set_solo_ready();
            if !state
                .paths
                .solo_connection_dir()
                .join(".desktop-active.json")
                .is_file()
            {
                ensure_solo_node_connected_background(state.clone());
            }
            crate::updater::on_server_switched(&state, &prev_key, SOLO_STORAGE_KEY);
            return Json(build_context_payload(&state)).into_response();
        }

        let startup_already_in_flight = state.solo_transition_lock.try_lock().is_err()
            && matches!(*state.solo_status.read().unwrap(), SoloStartupState::Starting);
        let _solo_guard = if startup_already_in_flight {
            None
        } else {
            Some(state.solo_transition_lock.lock().await)
        };
        let next_cfg = {
            let mut config = state.host_config.write().unwrap();
            let mut next = config.clone();
            if !next.is_solo() {
                next.last_remote_im_origin = Some(next.im_origin.clone());
                next.workspace_mode = WorkspaceMode::Solo;
                if next.solo_im_port == 0 {
                    next.solo_im_port = DEFAULT_SOLO_IM_PORT;
                }
                next.im_origin = next.solo_runtime_im_origin();
                next.context_epoch += 1;
            }
            let solo_origin = next.solo_runtime_im_origin();
            next.upsert_workspace(
                SOLO_STORAGE_KEY,
                WorkspaceMode::Solo,
                &solo_origin,
                Some(DEFAULT_SOLO_WORKSPACE_LABEL),
                now_secs(),
            );
            *state.pending_server_switch.lock().unwrap() = None;
            *state.deep_link_error.lock().unwrap() = None;
            if let Err(msg) = write_private_json(&state.paths.host_config_path(), &next) {
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
            }
            *config = next.clone();
            next
        };
        state.auth_cache.lock().unwrap().clear();
        state.trajectory_tickets.lock().unwrap().clear();
        state.work_tickets.lock().unwrap().clear();
        state.workspace_html_tickets.lock().unwrap().clear();
        state.sidebar_events_tickets.lock().unwrap().clear();
        state.sidebar_terminal_tickets.lock().unwrap().clear();
        state.sidebar_browser.teardown_live_all();
        state.sidebar_terminal.teardown_all_async();
        let _ = state.session_epoch_tx.send(next_cfg.context_epoch);
        let daemon_session = state
            .sessions
            .read()
            .unwrap()
            .by_origin
            .get(SOLO_STORAGE_KEY)
            .cloned()
            .map(|session| ActiveDaemonSession {
                storage_key: SOLO_STORAGE_KEY.to_string(),
                im_origin: next_cfg.solo_runtime_im_origin(),
                session,
            });
        state.set_notification_session(daemon_session);
        *state.solo_status.write().unwrap() = SoloStartupState::Starting;
        if !startup_already_in_flight {
            state.begin_solo_startup_progress(SoloStartupPhase::PreparingRuntime);
        }
        let _ = write_host_state_snapshot(&state);
        drop(_solo_guard);
        if state.is_seed_ready() && !startup_already_in_flight {
            spawn_solo_workspace_startup(state.clone());
        }
        crate::updater::on_server_switched(&state, &prev_key, SOLO_STORAGE_KEY);
        return Json(build_context_payload(&state)).into_response();
    }

    let Some(ref raw_origin) = body.im_origin else {
        return json_error(StatusCode::BAD_REQUEST, "IM server URL cannot be empty");
    };
    // Validate target remote URL before interrupting any running workspace.
    let normalized_target = match normalize_im_origin(raw_origin) {
        Ok(norm) => norm,
        Err(msg) => return json_error(StatusCode::BAD_REQUEST, msg),
    };

    let (was_solo, prev_key, keep_solo_alive, keep_prev_remote_alive) = {
        let cfg = state.host_config.read().unwrap();
        let key = cfg.storage_key();
        let solo_ready_and_initialized = state.is_solo_ready()
            && (state.is_solo_process_running() || state.paths.solo_im_db_path().is_file());
        (
            cfg.is_solo(),
            key.clone(),
            cfg.workspace_keep_alive(SOLO_STORAGE_KEY) && solo_ready_and_initialized,
            cfg.workspace_keep_alive(&key),
        )
    };

    let _solo_guard = if was_solo && !keep_solo_alive {
        // R2-R2: Cancel any in-flight Solo `/health` or `local-admin connect` wait before acquiring `solo_transition_lock`.
        if let Some(tx) = state.solo_start_cancel.lock().unwrap().as_ref() {
            let _ = tx.send(true);
        }
        let guard = state.solo_transition_lock.lock().await;
        stop_solo_node_only(&state).await;
        stop_active_solo_im(&state).await;
        disable_tailscale_serve_for_solo(&state).await;
        Some(guard)
    } else {
        if !was_solo && state.host_config.read().unwrap().origin_for_key(&prev_key) != normalized_target && !keep_prev_remote_alive {
            stop_managed_node_for_storage_key_async(&state, &prev_key).await;
        }
        None
    };

    match apply_server_switch(&state, &normalized_target) {
        Ok(cfg) => {
            if _solo_guard.is_some() {
                state.set_solo_ready();
            } else {
                let _ = write_host_state_snapshot(&state);
            }
            drop(_solo_guard);
            crate::updater::on_server_switched(&state, &prev_key, &cfg.storage_key());
            Json(build_context_payload(&state)).into_response()
        }
        Err(msg) => json_error(StatusCode::BAD_REQUEST, msg),
    }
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

async fn handle_get_solo_network(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let status = reconcile_or_inspect_solo_network(&state, false, None).await;
    Json(status).into_response()
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct UpdateSoloNetworkBody {
    lan_enabled: Option<bool>,
    tailscale_enabled: Option<bool>,
}

async fn handle_put_solo_network(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<UpdateSoloNetworkBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let _solo_guard = state.solo_transition_lock.lock().await;
    let (is_solo, prev_lan, prev_ts, prev_port) = {
        let cfg = state.host_config.read().unwrap();
        (
            cfg.is_solo(),
            cfg.solo_lan_enabled,
            cfg.solo_tailscale_enabled,
            cfg.solo_im_port,
        )
    };
    let next_lan = body.lan_enabled.unwrap_or(prev_lan);
    let next_ts = body.tailscale_enabled.unwrap_or(prev_ts);
    {
        let mut cfg = state.host_config.write().unwrap();
        cfg.solo_lan_enabled = next_lan;
        cfg.solo_tailscale_enabled = next_ts;
        if let Err(msg) = write_private_json(&state.paths.host_config_path(), &*cfg) {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
        }
    }

    if !next_lan && prev_lan {lan::disable(&state);}
    let mut old_port_opt = Some(prev_port);
    let solo_active = is_solo || state.is_solo_process_running();
    if solo_active && state.is_seed_ready() {
        let need_im_restart = {
            let proc_guard = state.solo_im.lock().unwrap();
            match proc_guard.as_ref() {
                Some(proc) => proc.lan_enabled != next_lan,
                None => next_lan != prev_lan && state.is_solo_ready(),
            }
        };
        if need_im_restart {
            let bundle = match resolve_active_bundle(
                &state.paths,
                SOLO_STORAGE_KEY,
                state.dev_repo_root.as_deref(),
            ) {
                Ok(b) => b,
                Err(err) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
            };
            match start_and_rebootstrap_solo_im_process(&state, &bundle, None).await {
                Ok((session_view, old_p)) => {
                    old_port_opt = Some(old_p);
                    let new_port = state.host_config.read().unwrap().solo_im_port;
                    let runtime_origin = state.active_solo_runtime_origin();
                    if new_port != old_p {
                        let user_stopped = fs::read_to_string(
                            state.paths.solo_connection_dir().join(".desktop-active.json"),
                        )
                        .ok()
                        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                        .and_then(|v| v["user_stopped"].as_bool())
                        .unwrap_or(false);
                        if !user_stopped {
                            let user_id = session_view["user"]["id"].as_str().unwrap_or("");
                            let owner_id = session_view["user"]["owner_id"]
                                .as_str()
                                .unwrap_or(user_id)
                                .to_string();
                            let state_for_node = state.clone();
                            let bundle_for_node = bundle.clone();
                            let _ = tokio::task::spawn_blocking(move || {
                                let lock = state_for_node.node_lifecycle_lock(SOLO_STORAGE_KEY);
                                let _guard = lock.lock().unwrap();
                                let _ = run_local_admin_sync(
                                    &state_for_node.paths,
                                    &bundle_for_node,
                                    &runtime_origin,
                                    LocalAdminCommand::Lifecycle,
                                    Some(&owner_id),
                                    None,
                                    Some(&json!({ "action": "restart" })),
                                    Some(SOLO_STORAGE_KEY),
                                );
                            })
                            .await;
                        }
                    }
                    state.set_solo_ready();
                    state.ui_bridge.notify_host_context_updated();
                }
                Err(fail) => {
                    let msg = fail.into_message();
                    state.set_solo_failed(msg.clone());
                    state.ui_bridge.notify_host_context_updated();
                    return json_error(StatusCode::SERVICE_UNAVAILABLE, msg);
                }
            }
        }
        let net_status = reconcile_or_inspect_solo_network(&state, true, old_port_opt).await;
        if sync_solo_access_policy(&state, &net_status).await && next_lan && !prev_lan {
            if let Err(err) = lan::record(&state, net_status.primary_lan_origin.clone()) {
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, err);
            }
        }
        return Json(net_status).into_response();
    }

    if !next_ts {
        disable_tailscale_serve_for_solo(&state).await;
    }
    let net_status = reconcile_or_inspect_solo_network(&state, false, None).await;
    Json(net_status).into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SoloDockerExportBody {
    admin_username: String,
    admin_password: String,
    public_url: String,
}

async fn handle_solo_docker_export(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SoloDockerExportBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    if let Err(err) = require_seed_ready(&state) {
        return err;
    }
    let db_path = state.paths.solo_im_db_path();
    if !db_path.is_file() {
        return json_error(StatusCode::NOT_FOUND, "尚未初始化本机团队数据");
    }
    let admin_username = body.admin_username.trim().to_string();
    let public_url = body.public_url.trim().to_string();
    let admin_password = body.admin_password;
    if admin_username.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "请填写管理员用户名");
    }
    if admin_password.chars().count() < 8 {
        return json_error(StatusCode::BAD_REQUEST, "管理员登录密码长度至少为 8 位");
    }
    if public_url.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "请填写服务器访问地址");
    }

    let paths = state.paths.clone();
    let dev_root = state.dev_repo_root.clone();
    let outcome = tokio::task::spawn_blocking(move || -> Result<Response, Response> {
        let bundle = resolve_active_bundle(&paths, SOLO_STORAGE_KEY, dev_root.as_deref())
            .map_err(|e| json_error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let im_entry = bundle.version_root.join("apps/im-server/lib/main.js");
        if !im_entry.is_file() {
            return Err(json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("当前运行包缺少迁移包导出组件（{}）", im_entry.display()),
            ));
        }
        let exports_dir = paths.exports_dir();
        fs::create_dir_all(&exports_dir).map_err(|e| {
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("无法创建迁移包导出目录：{}", e),
            )
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&exports_dir, fs::Permissions::from_mode(0o700));
        }

        let mut cmd = std::process::Command::new(&bundle.node_bin);
        configure_hidden_command(&mut cmd);
        cmd.arg(&im_entry)
            .arg("export-migration")
            .arg("--source-db")
            .arg(&db_path)
            .arg("--output-dir")
            .arg(&exports_dir)
            .env("CREWDEN_DESKTOP_HOME", &paths.desktop_home)
            .env("NANO_INSTALL_ROOT", &paths.nano_install_root)
            .env_remove("IM_SOLO_MODE")
            .env_remove("IM_SOLO_BOOTSTRAP_SECRET")
            .env_remove("IM_SOLO_WATCH_STDIN_EOF")
            .env_remove("IM_SOLO_ALLOW_LAN")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());

        let mut child = cmd.spawn().map_err(|e| {
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("无法启动迁移包导出进程：{}", e),
            )
        })?;
        if let Some(mut stdin) = child.stdin.take() {
            let stdin_payload = json!({
                "admin_username": &admin_username,
                "admin_password": &admin_password,
                "public_url": &public_url,
            });
            serde_json::to_writer(&mut stdin, &stdin_payload).map_err(|_| {
                json_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "无法向迁移包导出进程写入配置",
                )
            })?;
        }
        let output = child.wait_with_output().map_err(|e| {
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("等待迁移包导出完成失败：{}", e),
            )
        })?;
        let stdout_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr_str = String::from_utf8_lossy(&output.stderr).trim().to_string();

        if let Some(last_line) = stdout_str
            .lines()
            .rev()
            .find(|l| l.trim_start().starts_with('{'))
        {
            if let Ok(parsed) = serde_json::from_str::<Value>(last_line) {
                if parsed["ok"].as_bool() == Some(true) && output.status.success() {
                    let data = parsed
                        .get("data")
                        .filter(|v| v.is_object())
                        .unwrap_or(&parsed);
                    let reply = json!({
                        "ok": true,
                        "archive_path": data["archive_path"],
                        "file_name": data["file_name"],
                        "size_bytes": data["size_bytes"],
                        "admin_username": data["admin_username"].as_str().unwrap_or(&admin_username),
                        "public_url": data["public_url"].as_str().unwrap_or(&public_url),
                    });
                    if desktop_http::valid_solo_docker_export_reply(&reply) {
                        return Ok(Json(reply).into_response());
                    }
                    return Err(json_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "迁移包导出返回结果格式无效",
                    ));
                }
                if parsed["ok"].as_bool() == Some(false) {
                    let status = parsed["status"]
                        .as_u64()
                        .and_then(|s| u16::try_from(s).ok())
                        .and_then(|s| StatusCode::from_u16(s).ok())
                        .unwrap_or(StatusCode::BAD_REQUEST);
                    let detail = parsed["message"]
                        .as_str()
                        .or_else(|| parsed["detail"].as_str())
                        .unwrap_or("导出 Docker 迁移包失败")
                        .to_string();
                    if let Some(code) = parsed["error_code"]
                        .as_str()
                        .or_else(|| parsed["code"].as_str())
                    {
                        return Err((
                            status,
                            Json(json!({ "code": code, "detail": detail })),
                        )
                            .into_response());
                    }
                    return Err(json_error(status, detail));
                }
            }
        }

        let detail = if !stderr_str.is_empty() {
            stderr_str.lines().last().unwrap_or("导出失败").to_string()
        } else {
            format!("迁移包导出进程异常退出（{}）", output.status)
        };
        Err(json_error(StatusCode::INTERNAL_SERVER_ERROR, detail))
    })
    .await;

    match outcome {
        Ok(Ok(resp)) => resp,
        Ok(Err(err_resp)) => err_resp,
        Err(join_err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, join_err.to_string()),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SoloDockerExportRevealBody {
    file_name: String,
}

fn is_safe_export_archive_filename(file_name: &str) -> bool {
    if file_name.len() <= ".tar.gz".len() || !file_name.ends_with(".tar.gz") {
        return false;
    }
    if file_name.contains('/')
        || file_name.contains('\\')
        || file_name.contains("..")
        || file_name.contains(':')
        || file_name.contains('\0')
    {
        return false;
    }
    let mut comps = Path::new(file_name).components();
    matches!(comps.next(), Some(Component::Normal(_))) && comps.next().is_none()
}

async fn handle_solo_docker_export_reveal(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SoloDockerExportRevealBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    if !is_safe_export_archive_filename(&body.file_name) {
        return json_error(StatusCode::BAD_REQUEST, "无效的迁移包文件名");
    }
    let exports_dir = state.paths.exports_dir();
    let target = exports_dir.join(&body.file_name);
    let is_regular_file = fs::symlink_metadata(&target)
        .map(|meta| meta.file_type().is_file() && !meta.file_type().is_symlink())
        .unwrap_or(false);
    if !is_regular_file {
        return json_error(
            StatusCode::NOT_FOUND,
            "未找到该迁移包文件，可能已被移动或删除",
        );
    }
    let target = crate::local_node::normalize_windows_verbatim_path(target);
    match open_or_reveal_workspace_path(&state.paths, &target, true) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn handle_dismiss_pending_server(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    *state.pending_server_switch.lock().unwrap() = None;
    *state.deep_link_error.lock().unwrap() = None;
    Json(json!({ "ok": true })).into_response()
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

pub(crate) fn register_login(state: &HostSharedState, enabled: bool) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    set_desktop_login_autostart(&state.paths, &exe, enabled)
        .map_err(|e| format!("系统登录自启设置失败，请检查系统登录项后重试 ({e})"))
}

// Serialize this pair of writes with node lifecycle operations. Authorize the
// owner before touching the per-user login item, including on rollback.
pub(crate) fn set_managed_login(
    state: &HostSharedState,
    bundle: &ActiveBundlePaths,
    storage_key: &str,
    runtime_origin: &str,
    owner: &str,
    requested: Option<bool>,
) -> Result<LocalAdminResult, String> {
    let paths = &state.paths;
    let inspect = match run_local_admin_sync(
        paths,
        bundle,
        runtime_origin,
        LocalAdminCommand::Supervise,
        Some(owner),
        None,
        None,
        Some(storage_key),
    ) {
        Ok(res) => res,
        Err(err) => {
            state
                .ui_bridge
                .login_autostart_changed(get_desktop_login_autostart(paths));
            return Err(err);
        }
    };
    if !inspect.ok {
        state
            .ui_bridge
            .login_autostart_changed(get_desktop_login_autostart(paths));
        return Ok(inspect);
    }
    match inspect.body["ownership"].as_str() {
        Some("managed_online" | "managed_stopped") => {}
        ownership => {
            state.ui_bridge.login_autostart_changed(get_desktop_login_autostart(paths));
            let (status, code, detail) = if ownership == Some("foreign_owner") {
                (403, "foreign_owner", "请使用本机节点所属账号更新登录自启")
            } else {
                (409, "not_managed", "请先连接本机节点")
            };
            return Ok(LocalAdminResult {
                status,
                ok: false,
                body: json!({ "code": code, "detail": detail }),
            });
        }
    }
    let effective = inspect.body["autostart"] == true;
    let enabled = requested.unwrap_or(!effective);
    let previous = get_desktop_login_autostart(paths);
    if let Err(error) = register_login(state, enabled) {
        state
            .ui_bridge
            .login_autostart_changed(get_desktop_login_autostart(paths));
        return Err(error);
    }
    let action = if enabled {
        "autostart-on"
    } else {
        "autostart-off"
    };
    let result = run_local_admin_sync(
        paths,
        bundle,
        runtime_origin,
        LocalAdminCommand::Lifecycle,
        Some(owner),
        None,
        Some(&json!({ "action": action })),
        Some(storage_key),
    );
    if !matches!(&result, Ok(out) if out.ok) {
        let rollback = register_login(state, previous);
        state
            .ui_bridge
            .login_autostart_changed(get_desktop_login_autostart(paths));
        rollback?;
    } else {
        state.ui_bridge.login_autostart_changed(enabled);
    }
    result
}

async fn local_node_caller(
    state: &HostSharedState,
    headers: &HeaderMap,
) -> Result<(String, VerifiedAuthIdentity), Response> {
    verify_capability_guard(state, headers)?;
    require_seed_ready(state)?;
    authenticate_caller(state, headers).await
}

/// Authenticate pure-local Desktop loopback operations (`local-node/inspect` and `workspace/*`)
/// against the active workspace's locally persisted Desktop session with zero IM network round-trips,
/// falling back to live `IM_ME` Bearer verification only when no stored Desktop session exists yet.
async fn authenticate_local_session_caller(
    state: &HostSharedState,
    headers: &HeaderMap,
) -> Result<(String, String, u64, VerifiedAuthIdentity), Response> {
    verify_capability_guard(state, headers)?;
    require_seed_ready(state)?;
    let (storage_key, im_origin, epoch, local_result) = {
        // Preserve global lock order (`host_config` -> `sessions`) across session commit, logout, and read-history.
        let config = state.host_config.read().unwrap();
        let storage_key = config.storage_key();
        let im_origin = config.runtime_im_origin();
        let epoch = config.context_epoch;
        let sessions = state.sessions.read().unwrap();
        let local_result = sessions.by_origin.get(&storage_key).map(|entry| {
            let user_id = entry.user_id.trim();
            let owner_id = if entry.owner_id.trim().is_empty() {
                user_id
            } else {
                entry.owner_id.trim()
            };
            if user_id.is_empty() || owner_id.is_empty() {
                return Err(json_error(StatusCode::UNAUTHORIZED, "Incomplete account identity"));
            }
            if let Some(status) = entry
                .cached_user
                .as_ref()
                .and_then(|u| u.get("membership_status"))
                .and_then(Value::as_str)
            {
                if status != "active" {
                    return Err(json_error(StatusCode::FORBIDDEN, "Account membership is inactive"));
                }
            }
            Ok(VerifiedAuthIdentity {
                user_id: user_id.to_string(),
                owner_id: owner_id.to_string(),
                cached_at: Instant::now(),
            })
        });
        (storage_key, im_origin, epoch, local_result)
    };
    if let Some(res) = local_result {
        return Ok((storage_key, im_origin, epoch, res?));
    }
    if extract_bearer_token(headers).is_none() {
        return Err(json_error(StatusCode::UNAUTHORIZED, "Desktop login required"));
    }
    let (_, caller) = authenticate_at(state, headers, &im_origin, &storage_key).await?;
    if state.host_config.read().unwrap().context_epoch != epoch {
        return Err(json_error(StatusCode::CONFLICT, "当前团队已切换"));
    }
    Ok((storage_key, im_origin, epoch, caller))
}

impl IntoResponse for LocalAdminResult {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        (status, Json(self.body)).into_response()
    }
}

async fn local_admin_task(
    operation: impl FnOnce() -> Result<LocalAdminResult, String> + Send + 'static,
) -> Result<LocalAdminResult, Response> {
    let result = tokio::task::spawn_blocking(operation)
        .await
        .map_err(|err| json_error(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()))?;
    result.map_err(|err| json_error(StatusCode::INTERNAL_SERVER_ERROR, err))
}

async fn invoke_local_admin(
    state: Arc<HostSharedState>,
    subcommand: LocalAdminCommand,
    owner_id: String,
    log_query: Option<String>,
    stdin_payload: Option<Value>,
) -> Result<LocalAdminResult, Response> {
    require_seed_ready(&state)?;
    let (storage_key, runtime_origin) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin())
    };
    local_admin_task(move || {
        let bundle = resolve_active_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())?;
        run_local_admin_sync(
            &state.paths,
            &bundle,
            &runtime_origin,
            subcommand,
            Some(&owner_id),
            log_query.as_deref(),
            stdin_payload.as_ref(),
            Some(&storage_key),
        )
    })
    .await
}

async fn handle_local_inspect(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::LocalInspectQuery>,
) -> Result<Response, Response> {
    let (storage_key, runtime_origin, epoch, caller) =
        authenticate_local_session_caller(&state, &headers).await?;
    let owner_id = caller.owner_id;
    let log_query = query.log_query;
    let result = local_admin_task(move || {
        if state.host_config.read().unwrap().context_epoch != epoch {
            return Ok(LocalAdminResult {
                status: StatusCode::CONFLICT.as_u16(),
                ok: false,
                body: json!({ "detail": "当前团队已切换" }),
            });
        }
        let bundle =
            resolve_active_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())?;
        let out = run_local_admin_sync(
            &state.paths,
            &bundle,
            &runtime_origin,
            LocalAdminCommand::Inspect,
            Some(&owner_id),
            log_query.as_deref(),
            None,
            Some(&storage_key),
        )?;
        if state.host_config.read().unwrap().context_epoch != epoch {
            return Ok(LocalAdminResult {
                status: StatusCode::CONFLICT.as_u16(),
                ok: false,
                body: json!({ "detail": "当前团队已切换" }),
            });
        }
        Ok(out)
    })
    .await
    .into_response();
    if result.status().is_success() {
        return Ok(result);
    }
    // Older CLI bundles may echo configuration excerpts to stderr before verifying the owner.
    Err((result.status(), Json(json!({
        "code": "local_inspect_failed",
        "detail": "Could not read this computer’s local status."
    }))).into_response())
}

#[derive(Deserialize)]
struct ProbeWorkersBody {
    extra_path: Option<String>,
    path: Option<String>,
}

async fn handle_local_probe_workers(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<ProbeWorkersBody>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    let candidate = body.extra_path.or(body.path);
    invoke_local_admin(
        state,
        LocalAdminCommand::ProbeWorkers,
        caller.owner_id,
        None,
        Some(json!({ "path": candidate })),
    )
    .await
}

async fn handle_local_refresh_workers(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    _input: Option<Json<EmptyUpdaterBody>>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    invoke_local_admin(state, LocalAdminCommand::RefreshWorkers, caller.owner_id, None, None).await
}

async fn handle_local_upsert_acp_worker(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    invoke_local_admin(state, LocalAdminCommand::AcpWorkerUpsert, caller.owner_id, None, Some(body)).await
}

async fn handle_local_delete_acp_worker(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    invoke_local_admin(state, LocalAdminCommand::AcpWorkerDelete, caller.owner_id, None, Some(body)).await
}

async fn handle_local_browser(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    invoke_local_admin(state, LocalAdminCommand::Browser, caller.owner_id, None, Some(body)).await
}

// Lifecycle, connect and configuration must select their bundle under the same per-workspace lock.
async fn change_local_node(
    state: Arc<HostSharedState>,
    operation: impl FnOnce(&HostSharedState, &ActiveBundlePaths, &str, &str) -> Result<LocalAdminResult, String>
        + Send + 'static,
) -> Result<LocalAdminResult, Response> {
    let storage_key = state.host_config.read().unwrap().storage_key();
    local_admin_task(move || {
        let lock = state.node_lifecycle_lock(&storage_key);
        let _guard = lock.lock().unwrap();
        let runtime_origin = {
            let cfg = state.host_config.read().unwrap();
            if cfg.storage_key()!=storage_key { return Err("当前团队已切换".into()); }
            cfg.runtime_im_origin()
        };
        let bundle = resolve_active_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())?;
        operation(&state, &bundle, &storage_key, &runtime_origin)
    })
    .await
}

async fn handle_local_solo_assets(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    if state.host_config.read().unwrap().is_solo() {
        return Err(json_error(
            StatusCode::CONFLICT,
            "当前已在本机团队，请切换到其他团队后导入",
        ));
    }
    invoke_local_admin(
        state,
        LocalAdminCommand::InspectSoloAssets,
        caller.owner_id,
        None,
        None,
    )
    .await
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct ImportSoloModelsBody {
    providers: Option<Vec<String>>,
}

async fn handle_local_import_solo_models(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: Option<Json<ImportSoloModelsBody>>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    if state.host_config.read().unwrap().is_solo() {
        return Err(json_error(
            StatusCode::CONFLICT,
            "当前已在本机团队，请切换到其他团队后导入",
        ));
    }
    let owner_id = caller.owner_id;
    let stdin_payload = match body.and_then(|Json(b)| b.providers) {
        Some(providers) => json!({ "providers": providers }),
        None => json!({}),
    };
    change_local_node(state, move |state, bundle, storage_key, runtime_origin| {
        run_local_admin_sync(
            &state.paths,
            bundle,
            runtime_origin,
            LocalAdminCommand::ImportSoloModels,
            Some(&owner_id),
            None,
            Some(&stdin_payload),
            Some(storage_key),
        )
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CloneSoloAgentBody {
    source_agent_id: String,
    display_name: Option<String>,
    collaboration_scope: String,
    workspace_strategy: String,
    memory_strategy: String,
    auto_import_required_models: Option<bool>,
}

async fn cleanup_failed_solo_agent_clone(
    state: Arc<HostSharedState>,
    owner_id: String,
    target_agent_id: String,
) {
    let _ = change_local_node(state, move |state, bundle, storage_key, runtime_origin| {
        run_local_admin_sync(
            &state.paths,
            bundle,
            runtime_origin,
            LocalAdminCommand::CleanupSoloAgentClone,
            Some(&owner_id),
            None,
            Some(&json!({ "target_agent_id": target_agent_id })),
            Some(storage_key),
        )
    })
    .await;
}

async fn handle_local_clone_solo_agent(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<CloneSoloAgentBody>,
) -> Response {
    let (access_token, caller) = match local_node_caller(&state, &headers).await {
        Ok(pair) => pair,
        Err(err) => return err,
    };
    let (is_solo, im_origin, storage_key) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.is_solo(), cfg.runtime_im_origin(),cfg.storage_key())
    };
    if is_solo {
        return json_error(
            StatusCode::CONFLICT,
            "当前已在本机团队，请切换到其他团队后导入",
        );
    }
    if !matches!(
        body.collaboration_scope.as_str(),
        "team" | "project" | "owner_only"
    ) {
        return json_error(StatusCode::BAD_REQUEST, "无效的协作可见范围");
    }
    if !matches!(
        body.workspace_strategy.as_str(),
        "reuse_source" | "new_isolated"
    ) {
        return json_error(StatusCode::BAD_REQUEST, "无效的工作目录策略");
    }
    if !matches!(body.memory_strategy.as_str(), "empty" | "copy_snapshot") {
        return json_error(StatusCode::BAD_REQUEST, "无效的知识记忆策略");
    }

    let mut prepare_input = json!({
        "source_agent_id": body.source_agent_id,
        "collaboration_scope": body.collaboration_scope,
        "workspace_strategy": body.workspace_strategy,
        "memory_strategy": body.memory_strategy,
    });
    if let Some(name) = body.display_name {
        prepare_input["display_name"] = json!(name);
    }
    if let Some(auto_import) = body.auto_import_required_models {
        prepare_input["auto_import_required_models"] = json!(auto_import);
    }

    let owner_id = caller.owner_id;
    let owner_for_prepare = owner_id.clone();
    let prepared = match change_local_node(
        state.clone(),
        move |state, bundle, storage_key, runtime_origin| {
            run_local_admin_sync(
                &state.paths,
                bundle,
                runtime_origin,
                LocalAdminCommand::PrepareSoloAgentClone,
                Some(&owner_for_prepare),
                None,
                Some(&prepare_input),
                Some(storage_key),
            )
        },
    )
    .await
    {
        Ok(res) => res,
        Err(err_resp) => return err_resp,
    };
    if !prepared.ok {
        return prepared.into_response();
    }

    let team_node_id = prepared.body["team_node_id"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let target_agent_id = prepared.body["target_agent_id"]
        .as_str()
        .unwrap_or("")
        .to_string();
    if team_node_id.is_empty() || target_agent_id.is_empty() {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "本机节点准备导入助手时缺少节点或目标助手标识",
        );
    }
    let prepared_display_name = prepared.body["display_name"]
        .as_str()
        .unwrap_or(&target_agent_id)
        .to_string();
    let prepared_scope = prepared.body["collaboration_scope"]
        .as_str()
        .unwrap_or("team")
        .to_string();
    let prepared_workspace_root = prepared
        .body
        .get("workspace_root")
        .cloned()
        .unwrap_or(Value::Null);
    let imported_providers = prepared
        .body
        .get("imported_providers")
        .cloned()
        .unwrap_or_else(|| json!([]));
    let imported_models = prepared
        .body
        .get("imported_models")
        .cloned()
        .unwrap_or_else(|| json!([]));
    let memory_copied = prepared.body["memory_copied"].as_bool() == Some(true);
    let create_payload = prepared
        .body
        .get("create_payload")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let update_base_payload = prepared
        .body
        .get("update_base_payload")
        .cloned()
        .unwrap_or(Value::Null);
    let custom_knowledge = prepared
        .body
        .get("custom_knowledge")
        .cloned()
        .unwrap_or(Value::Null);

    if let Err(e)=lan::check(&state,&storage_key,&im_origin).await {
        return json_error(StatusCode::SERVICE_UNAVAILABLE,e);
    }
    let create_resp = match desktop_http::CREATE_NODE_AGENT
        .with_id(&state.im_api_client(&storage_key), &im_origin, &team_node_id, &create_payload)
        .bearer_auth(&access_token)
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(err) => {
            cleanup_failed_solo_agent_clone(
                state.clone(),
                owner_id.clone(),
                target_agent_id.clone(),
            )
            .await;
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("无法连接团队服务器创建助手：{}", err),
            );
        }
    };

    if !create_resp.status().is_success() {
        let status = StatusCode::from_u16(create_resp.status().as_u16())
            .unwrap_or(StatusCode::BAD_GATEWAY);
        let raw_bytes = create_resp.bytes().await.unwrap_or_default();
        cleanup_failed_solo_agent_clone(
            state.clone(),
            owner_id.clone(),
            target_agent_id.clone(),
        )
        .await;
        if let Ok(parsed_err) = serde_json::from_slice::<Value>(&raw_bytes) {
            if desktop_http::valid_http_error(&parsed_err) {
                return (status, Json(parsed_err)).into_response();
            }
            if let Some(detail) = parsed_err["detail"]
                .as_str()
                .or_else(|| parsed_err["message"].as_str())
            {
                return json_error(status, detail);
            }
        }
        let text = String::from_utf8_lossy(&raw_bytes).trim().to_string();
        return json_error(
            status,
            if text.is_empty() {
                "团队服务器拒绝创建该助手".to_string()
            } else {
                text
            },
        );
    }

    let created_json: Value = create_resp.json().await.unwrap_or_else(|_| json!({}));
    let profile_version = created_json
        .get("profile_version")
        .cloned()
        .unwrap_or_else(|| json!(1));
    let final_display_name = created_json["display_name"]
        .as_str()
        .unwrap_or(&prepared_display_name)
        .to_string();
    let final_scope = created_json["collaboration_scope"]
        .as_str()
        .filter(|s| matches!(*s, "team" | "project" | "owner_only"))
        .unwrap_or(&prepared_scope)
        .to_string();
    let final_workspace_root = match created_json.get("workspace_root") {
        Some(v) if v.is_string() || v.is_null() => v.clone(),
        _ => prepared_workspace_root,
    };

    let heartbeat_synced = if let Some(mut patch_obj) = update_base_payload.as_object().cloned() {
        patch_obj.insert("profile_version".to_string(), profile_version);
        if let Err(e)=lan::check(&state,&storage_key,&im_origin).await {
            return json_error(StatusCode::SERVICE_UNAVAILABLE,e);
        }
        patch_cloned_agent_config(
            &state.im_api_client(&storage_key),
            &im_origin,
            &target_agent_id,
            &Value::Object(patch_obj),
            &access_token,
        )
        .await
    } else {
        false
    };

    if !custom_knowledge.is_null() {
        let target_for_finalize = target_agent_id.clone();
        let owner_for_finalize = owner_id.clone();
        if let Err(err_resp) = change_local_node(
            state.clone(),
            move |state, bundle, storage_key, runtime_origin| {
                run_local_admin_sync(
                    &state.paths,
                    bundle,
                    runtime_origin,
                    LocalAdminCommand::FinalizeSoloAgentClone,
                    Some(&owner_for_finalize),
                    None,
                    Some(&json!({
                        "target_agent_id": target_for_finalize,
                        "custom_knowledge": custom_knowledge,
                    })),
                    Some(storage_key),
                )
            },
        )
        .await
        {
            append_host_log(
                Some(&state.paths),
                "WARN",
                &format!(
                    "FinalizeSoloAgentClone returned non-fatal warning (status {})",
                    err_resp.status()
                ),
            );
        }
    }

    Json(json!({
        "ok": true,
        "agent_id": target_agent_id,
        "display_name": final_display_name,
        "collaboration_scope": final_scope,
        "workspace_root": final_workspace_root,
        "imported_providers": imported_providers,
        "imported_models": imported_models,
        "memory_copied": memory_copied,
        "heartbeat_synced": heartbeat_synced,
    }))
    .into_response()
}

async fn patch_cloned_agent_config(
    client: &reqwest::Client,
    im_origin: &str,
    agent_id: &str,
    patch: &Value,
    access_token: &str,
) -> bool {
    match desktop_http::CONFIGURE_AGENT
        .with_id(client, im_origin, agent_id, patch)
        .bearer_auth(access_token)
        .send()
        .await
    {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

#[derive(Deserialize)]
struct ConnectBody {
    confirm_transfer: Option<bool>,
}

async fn handle_local_connect(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<ConnectBody>,
) -> Result<LocalAdminResult, Response> {
    let (access_token, caller) = local_node_caller(&state, &headers).await?;
    let confirm = body.confirm_transfer.unwrap_or(false);
    let owner_id = caller.owner_id;

    let mut out = change_local_node(state, move |state, bundle, storage_key, runtime_origin| {
        let active_meta = json!({
            "version": bundle.version,
            "sha256": bundle.sha256,
            "version_root": bundle.version_root.to_string_lossy(),
            "ui_root": bundle.version_root.join("ui").to_string_lossy(),
        });
        let connect_out = run_local_admin_sync(
            &state.paths,
            bundle,
            runtime_origin,
            LocalAdminCommand::Connect,
            Some(&owner_id),
            None,
            Some(&json!({
                "access_token": access_token,
                "confirm_transfer": confirm,
                "active_metadata": active_meta,
            })),
            Some(storage_key),
        )?;
        if connect_out.ok {
            state.clear_node_supervision_error(storage_key);
            let desired_autostart = connect_out.body["autostart"].as_bool().unwrap_or(true);
            let registered = register_login(state, desired_autostart);
            state.ui_bridge.login_autostart_changed(get_desktop_login_autostart(&state.paths));
            registered.map_err(|error| format!("本机节点已连接。{error}"))?;
        }
        Ok(connect_out)
    })
    .await?;
    if out.ok {
        if let Some(obj) = out.body.as_object_mut() {
            obj.insert("ownership".to_string(), json!("managed_online"));
        }
    }
    Ok(out)
}

#[derive(Deserialize)]
struct LifecycleBody {
    action: String,
    enabled: Option<bool>,
}

async fn handle_local_lifecycle(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<LifecycleBody>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;

    let owner_id = caller.owner_id;

    change_local_node(state, move |state, bundle, storage_key, runtime_origin| {
        let out = if body.action == "autostart" {
            set_managed_login(
                state,
                bundle,
                storage_key,
                runtime_origin,
                &owner_id,
                Some(body.enabled.unwrap_or(true)),
            )?
        } else {
            if !matches!(body.action.as_str(), "start" | "stop" | "restart") {
                return Ok(LocalAdminResult { status: 400, ok: false, body: json!({ "code": "invalid_action", "detail": "Unsupported lifecycle action" }) });
            }
            run_local_admin_sync(
                &state.paths,
                bundle,
                runtime_origin,
                LocalAdminCommand::Lifecycle,
                Some(&owner_id),
                None,
                Some(&json!({ "action": body.action })),
                Some(storage_key),
            )?
        };
        if !out.ok {
            if out.body["code"].as_str() == Some("gateway_config_mismatch") {
                state.set_node_supervision_error(
                    storage_key,
                    LocalNodeSupervisionError {
                        code: "gateway_config_mismatch".to_string(),
                        message: out.body["detail"]
                            .as_str()
                            .unwrap_or("Gateway state belongs to another config; refusing to signal it")
                            .to_string(),
                        config_path: out.body["config_path"].as_str().map(str::to_string),
                    },
                );
            }
            return Ok(out);
        }
        if matches!(body.action.as_str(), "start" | "restart" | "stop") {
            state.clear_node_supervision_error(storage_key);
        }
        run_local_admin_sync(
            &state.paths,
            bundle,
            runtime_origin,
            LocalAdminCommand::Inspect,
            Some(&owner_id),
            None,
            None,
            Some(storage_key),
        )
    })
    .await
}

async fn handle_local_config(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    let owner_id = caller.owner_id;

    change_local_node(state, move |state, bundle, storage_key, runtime_origin| {
        let cfg_res = run_local_admin_sync(
            &state.paths,
            bundle,
            runtime_origin,
            LocalAdminCommand::Config,
            Some(&owner_id),
            None,
            Some(&body),
            Some(storage_key),
        )?;
        if !cfg_res.ok {
            return Ok::<_, String>(cfg_res);
        }
        let mut inspect_res = run_local_admin_sync(
            &state.paths,
            bundle,
            runtime_origin,
            LocalAdminCommand::Inspect,
            Some(&owner_id),
            None,
            None,
            Some(storage_key),
        )?;
        if inspect_res.ok {
            inspect_res.body["restarted"] = cfg_res.body["restarted"].clone();
        }
        Ok(inspect_res)
    })
    .await
}

#[derive(Deserialize)]
struct WorkspaceOpenBody {
    agent_id: String,
    path: String,
    action: String,
}

async fn handle_workspace_open(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<WorkspaceOpenBody>,
) -> Response {
    let (storage_key, im_origin, epoch, caller) =
        match authenticate_local_session_caller(&state, &headers).await {
            Ok(v) => v,
            Err(err) => return err,
        };

    let mode = if body.action == "open" { "open" } else { "reveal" };
    let reveal = mode == "reveal";
    let paths = state.paths.clone();
    let dev_root = state.dev_repo_root.clone();
    let owner_id = caller.owner_id;
    let agent_id = body.agent_id;
    let target_path = body.path;

    let res = tokio::task::spawn_blocking(move || {
        let bundle = resolve_active_bundle(&paths, &storage_key, dev_root.as_deref())?;
        let resolved = run_local_admin_sync(
            &paths,
            &bundle,
            &im_origin,
            LocalAdminCommand::ResolveWorkspace,
            Some(&owner_id),
            None,
            Some(&json!({
                "agent_id": agent_id,
                "target_path": target_path,
                "mode": mode,
            })),
            Some(&storage_key),
        )?;
        if !resolved.ok {
            return Ok::<_, String>(resolved);
        }
        let mut resolved = resolved;
        let normalized_target = {
            let raw_target = resolved.body["resolved_path"]
                .as_str()
                .ok_or_else(|| "Missing resolved_path".to_string())?;
            crate::local_node::strip_windows_verbatim_prefix(raw_target)
        };
        if let Some(obj) = resolved.body.as_object_mut() {
            obj.insert("resolved_path".to_string(), json!(normalized_target));
            if let Some(raw_root) = obj.get("workspace_root").and_then(Value::as_str) {
                let normalized_root = crate::local_node::strip_windows_verbatim_prefix(raw_root);
                obj.insert("workspace_root".to_string(), json!(normalized_root));
            }
        }
        // Keep the authorized workspace current through the local side effect.
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != epoch { return Err("团队连接已变更".to_string()); }
        open_or_reveal_workspace_path(&paths, Path::new(&normalized_target), reveal)?;
        Ok::<_, String>(resolved)
    })
    .await;

    match res {
        Ok(Ok(out)) => {
            let status = StatusCode::from_u16(out.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
            (status, Json(out.body)).into_response()
        }
        Ok(Err(err)) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

const WORKSPACE_FILE_READ_DEFAULT_MAX_BYTES: usize = 512 * 1024;
const WORKSPACE_FILE_READ_HARD_MAX_BYTES: usize = 25 * 1024 * 1024;
const WORKSPACE_HTML_PREVIEW_MAX_BYTES: u64 = 10 * 1024 * 1024;
const WORKSPACE_HTML_TICKET_TTL_SECS: u64 = 300;
const WORKSPACE_HTML_TICKET_MAX_ENTRIES: usize = 64;
const WORKSPACE_HTML_PREVIEW_CSP: &str = "default-src 'none'; sandbox allow-scripts; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'; frame-ancestors 'self'";

/// Static untrusted external-link geometry reporter injected into local HTML previews.
/// Matches `apps/im-server/src/html-preview-bridge.ts` (`nanoHtmlPreviewBridge` v1).
const LOCAL_HTML_PREVIEW_BRIDGE_SCRIPT: &str = r##"<script>(function(){
"use strict";
try{
if(window.parent===window)return;
var qs=new URLSearchParams(window.location.search);
var nonce=qs.get("bridge_nonce");
var rawOrigin=qs.get("bridge_parent_origin");
if(!nonce||!rawOrigin)return;
var parentOrigin="";
try{
var u=new URL(rawOrigin);
if((u.protocol==="http:"||u.protocol==="https:")&&u.origin===rawOrigin)parentOrigin=u.origin;
}catch(_){return;}
if(!parentOrigin)return;
var MARKER="nanoHtmlPreviewBridge";
var MAX_LINKS=64;
var MAX_RECTS=8;
var documentEpoch=null;
var scheduled=0;
function normText(s){return (typeof s==="string"?s:"").replace(/\s+/g," ").trim().slice(0,200);}
function collectLinks(){
var vw=window.innerWidth||0;
var vh=window.innerHeight||0;
if(vw<=0||vh<=0)return[];
var out=[];
var anchors=document.querySelectorAll("a[href]");
for(var i=0;i<anchors.length&&out.length<MAX_LINKS;i++){
var a=anchors[i];
var raw=a.getAttribute("href");
if(!raw)continue;
var href=raw.trim();
if(!href||href.charAt(0)==="#"||href.length>4097||/[\x00-\x1f\x7f]/.test(href))continue;
if(!/^https?:\/\//i.test(href))continue;
var style=window.getComputedStyle?window.getComputedStyle(a):null;
if(style&&(style.display==="none"||style.visibility==="hidden"||parseFloat(style.opacity||"1")===0))continue;
var rawRects=a.getClientRects?a.getClientRects():[];
var rects=[];
for(var j=0;j<rawRects.length&&rects.length<MAX_RECTS;j++){
var r=rawRects[j];
var x1=Math.max(0,r.left);
var y1=Math.max(0,r.top);
var x2=Math.min(vw,r.right);
var y2=Math.min(vh,r.bottom);
var w=x2-x1;
var h=y2-y1;
if(w>=1&&h>=1)rects.push({x:Math.round(x1*10)/10,y:Math.round(y1*10)/10,w:Math.round(w*10)/10,h:Math.round(h*10)/10});
}
if(!rects.length)continue;
out.push({href:href,text:normText(a.textContent||a.getAttribute("aria-label")||""),rects:rects});
}
return out;
}
function sendLinks(){
scheduled=0;
if(!documentEpoch)return;
var msg={nonce:nonce,documentEpoch:documentEpoch,type:"links",links:collectLinks()};
msg[MARKER]=1;
window.parent.postMessage(msg,parentOrigin);
}
function scheduleSend(){
if(!documentEpoch||scheduled)return;
scheduled=window.requestAnimationFrame?window.requestAnimationFrame(sendLinks):window.setTimeout(sendLinks,16);
}
window.addEventListener("message",function(ev){
if(ev.source!==window.parent)return;
var d=ev.data;
if(!d||typeof d!=="object"||d[MARKER]!==1||d.nonce!==nonce)return;
if(d.type==="activate"&&typeof d.documentEpoch==="string"&&d.documentEpoch){
documentEpoch=d.documentEpoch;
sendLinks();
}
});
window.addEventListener("scroll",scheduleSend,true);
window.addEventListener("resize",scheduleSend);
window.addEventListener("load",scheduleSend);
if(typeof MutationObserver==="function"){
var obs=new MutationObserver(scheduleSend);
var observeRoot=function(){if(document.documentElement)obs.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:["href","style","class","hidden"]});};
if(document.documentElement)observeRoot();else window.addEventListener("DOMContentLoaded",observeRoot);
}
}catch(_){}
})();</script>"##;

const DESKTOP_BLOCKED_OPEN_EXTS: &[&str] = &[
    ".app", ".exe", ".bat", ".cmd", ".ps1", ".sh", ".command", ".msi", ".vbs", ".com", ".scr",
];

fn is_blocked_desktop_open_path_rs(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_lowercase();
    let segments: Vec<&str> = lower
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .collect();
    if segments.iter().any(|s| s.ends_with(".app")) {
        return true;
    }
    let leaf = segments.last().copied().unwrap_or("");
    DESKTOP_BLOCKED_OPEN_EXTS.iter().any(|ext| leaf.ends_with(ext))
}

fn infer_workspace_mime_type(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "md" | "markdown" | "mdx" => "text/markdown; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        "csv" => "text/csv; charset=utf-8",
        "tsv" => "text/tab-separated-values; charset=utf-8",
        "json" | "jsonl" | "ndjson" => "application/json; charset=utf-8",
        "yaml" | "yml" => "text/yaml; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "toml" => "application/toml; charset=utf-8",
        "css" | "scss" | "less" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" | "jsx" => "text/javascript; charset=utf-8",
        "ts" | "tsx" => "text/plain; charset=utf-8",
        "diff" | "patch" => "text/x-diff; charset=utf-8",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        "aac" => "audio/aac",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "ogv" => "video/ogg",
        "txt" | "log" | "py" | "rs" | "go" | "java" | "kt" | "swift" | "c" | "cc" | "cpp"
        | "h" | "hpp" | "cs" | "rb" | "php" | "lua" | "r" | "sql" | "sh" | "bash" | "zsh"
        | "fish" | "ini" | "env" | "conf" | "cfg" | "properties" | "graphql" | "gql"
        | "proto" | "dockerfile" | "makefile" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn is_workspace_html_file(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("html" | "htm")
    )
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn find_meta_csp_tag_index(raw: &[u8]) -> Option<usize> {
    let bytes: Vec<u8> = raw.iter().map(|b| b.to_ascii_lowercase()).collect();
    let len = bytes.len();
    let mut i = 0usize;
    while i < len {
        let Some(rel_lt) = bytes[i..].iter().position(|&b| b == b'<') else {
            return None;
        };
        let lt = i + rel_lt;
        if bytes[lt..].starts_with(b"<!--") {
            let Some(end_rel) = find_bytes(&bytes[lt + 4..], b"-->") else {
                return None;
            };
            i = lt + 4 + end_rel + 3;
            continue;
        }
        if bytes[lt..].starts_with(b"<script")
            && matches!(bytes.get(lt + 7), Some(b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>'))
        {
            let Some(end_rel) = find_bytes(&bytes[lt + 7..], b"</script") else {
                return None;
            };
            let end_pos = lt + 7 + end_rel + 8;
            let Some(gt_rel) = bytes[end_pos..].iter().position(|&b| b == b'>') else {
                return None;
            };
            i = end_pos + gt_rel + 1;
            continue;
        }
        if bytes[lt..].starts_with(b"<style")
            && matches!(bytes.get(lt + 6), Some(b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>'))
        {
            let Some(end_rel) = find_bytes(&bytes[lt + 6..], b"</style") else {
                return None;
            };
            let end_pos = lt + 6 + end_rel + 7;
            let Some(gt_rel) = bytes[end_pos..].iter().position(|&b| b == b'>') else {
                return None;
            };
            i = end_pos + gt_rel + 1;
            continue;
        }
        if bytes[lt..].starts_with(b"<meta")
            && matches!(bytes.get(lt + 5), Some(b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>'))
        {
            let mut quote: Option<u8> = None;
            let mut j = lt + 5;
            while j < len {
                let ch = bytes[j];
                if let Some(q) = quote {
                    if ch == q {
                        quote = None;
                    }
                } else if ch == b'"' || ch == b'\'' {
                    quote = Some(ch);
                } else if ch == b'>' {
                    break;
                }
                j += 1;
            }
            if j >= len {
                return None;
            }
            let tag = &bytes[lt..=j];
            if find_bytes(tag, b"http-equiv").is_some()
                && find_bytes(tag, b"content-security-policy").is_some()
            {
                return Some(lt);
            }
            i = j + 1;
            continue;
        }
        i = lt + 1;
    }
    None
}

fn inject_local_html_preview_bridge(raw: &[u8]) -> (Vec<u8>, bool) {
    if raw.len() >= 2 && ((raw[0] == 0xff && raw[1] == 0xfe) || (raw[0] == 0xfe && raw[1] == 0xff)) {
        return (raw.to_vec(), true);
    }
    let scan_len = raw.len().min(64 * 1024);
    let bridge = LOCAL_HTML_PREVIEW_BRIDGE_SCRIPT.as_bytes();
    let mut out = Vec::with_capacity(raw.len() + bridge.len());
    if let Some(idx) = find_meta_csp_tag_index(&raw[..scan_len]) {
        out.extend_from_slice(&raw[..idx]);
        out.extend_from_slice(bridge);
        out.extend_from_slice(&raw[idx..]);
    } else {
        out.extend_from_slice(raw);
        out.extend_from_slice(bridge);
    }
    (out, false)
}

fn metadata_mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

struct AuthorizedWorkspaceTarget {
    storage_key: String,
    epoch: u64,
    canonical_path: PathBuf,
    workspace_root: PathBuf,
    is_directory: bool,
}

async fn authorize_and_resolve_workspace_read(
    state: &Arc<HostSharedState>,
    headers: &HeaderMap,
    agent_id: &str,
    target_path: &str,
) -> Result<AuthorizedWorkspaceTarget, Response> {
    let (storage_key, im_origin, epoch, caller) =
        authenticate_local_session_caller(state, headers).await?;

    let paths = state.paths.clone();
    let dev_root = state.dev_repo_root.clone();
    let owner_id = caller.owner_id;
    let agent_owned = agent_id.to_string();
    let path_owned = target_path.to_string();
    let storage_owned = storage_key.clone();
    let state_bg = state.clone();

    let resolved = tokio::task::spawn_blocking(move || {
        let bundle = resolve_active_bundle(&paths, &storage_owned, dev_root.as_deref())?;
        let out = run_local_admin_sync(
            &paths,
            &bundle,
            &im_origin,
            LocalAdminCommand::ResolveWorkspace,
            Some(&owner_id),
            None,
            Some(&json!({
                "agent_id": agent_owned,
                "target_path": path_owned,
                "mode": "read",
            })),
            Some(&storage_owned),
        )?;
        if !out.ok {
            return Ok::<_, String>(Err(out));
        }
        let cfg = state_bg.host_config.read().unwrap();
        if cfg.context_epoch != epoch {
            return Err("团队连接已变更".to_string());
        }
        let target_str = out.body["resolved_path"]
            .as_str()
            .ok_or_else(|| "Missing resolved_path".to_string())?;
        let root_str = out.body["workspace_root"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "Missing workspace_root".to_string())?;
        let canonical_path = fs::canonicalize(Path::new(target_str))
            .map_err(|_| "Target file no longer exists on this computer".to_string())?;
        let canonical_root = fs::canonicalize(Path::new(root_str))
            .map_err(|_| "Local workspace directory does not exist".to_string())?;
        if !canonical_path.starts_with(&canonical_root) {
            return Ok(Err(LocalAdminResult {
                ok: false,
                status: 403,
                body: json!({
                    "ok": false,
                    "error_code": "outside_workspace",
                    "detail": "Target path is outside the Agent workspace",
                }),
            }));
        }
        let meta = fs::metadata(&canonical_path)
            .map_err(|_| "Target file no longer exists on this computer".to_string())?;
        let canonical_path = crate::local_node::normalize_windows_verbatim_path(canonical_path);
        let canonical_root = crate::local_node::normalize_windows_verbatim_path(canonical_root);
        Ok(Ok((canonical_path, canonical_root, meta.is_dir())))
    })
    .await
    .map_err(|e| json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| json_error(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    match resolved {
        Ok((canonical_path, workspace_root, is_directory)) => Ok(AuthorizedWorkspaceTarget {
            storage_key,
            epoch,
            canonical_path,
            workspace_root,
            is_directory,
        }),
        Err(admin_err) => {
            let status = StatusCode::from_u16(admin_err.status).unwrap_or(StatusCode::BAD_REQUEST);
            Err((status, Json(admin_err.body)).into_response())
        }
    }
}

#[derive(Deserialize)]
struct WorkspaceFileMetaBody {
    agent_id: String,
    path: String,
}

async fn handle_workspace_file_meta(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<WorkspaceFileMetaBody>,
) -> Response {
    let target = match authorize_and_resolve_workspace_read(&state, &headers, &body.agent_id, &body.path).await {
        Ok(v) => v,
        Err(err) => return err,
    };
    let meta_path = target.canonical_path.clone();
    let Ok(Ok(meta)) = tokio::task::spawn_blocking(move || fs::metadata(&meta_path)).await else {
        return json_error(StatusCode::NOT_FOUND, "Target file no longer exists on this computer");
    };
    let is_directory = meta.is_dir();
    let byte_size = if is_directory { 0i64 } else { i64::try_from(meta.len()).unwrap_or(i64::MAX) };
    let mtime_ms = metadata_mtime_ms(&meta);
    let file_name = target
        .canonical_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .to_string();
    let relative_path = target
        .canonical_path
        .strip_prefix(&target.workspace_root)
        .ok()
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| file_name.clone());
    let mime_type = if is_directory {
        "inode/directory"
    } else {
        infer_workspace_mime_type(&target.canonical_path)
    };
    let blocked_external_open = !is_directory && is_blocked_desktop_open_path_rs(&target.canonical_path);

    let mut html_preview_url: Option<String> = None;
    if !is_directory
        && meta.is_file()
        && is_workspace_html_file(&target.canonical_path)
        && meta.len() <= WORKSPACE_HTML_PREVIEW_MAX_BYTES
    {
        let token = random_hex_token(24);
        let now = Instant::now();
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != target.epoch {
            return json_error(StatusCode::CONFLICT, "团队连接已变更");
        }
        let mut tickets = state.workspace_html_tickets.lock().unwrap();
        tickets.retain(|_, v| v.expires_at > now);
        while tickets.len() >= WORKSPACE_HTML_TICKET_MAX_ENTRIES {
            if let Some(oldest_key) = tickets
                .iter()
                .min_by_key(|(_, v)| v.expires_at)
                .map(|(k, _)| k.clone())
            {
                tickets.remove(&oldest_key);
            } else {
                break;
            }
        }
        tickets.insert(
            token.clone(),
            LocalWorkspaceHtmlTicket {
                storage_key: target.storage_key,
                epoch: target.epoch,
                canonical_path: target.canonical_path.clone(),
                workspace_root: target.workspace_root.clone(),
                expires_at: now + Duration::from_secs(WORKSPACE_HTML_TICKET_TTL_SECS),
            },
        );
        html_preview_url = Some(format!(
            "/desktop/v1/workspace/html-preview?preview_token={token}"
        ));
    }

    let mut payload = json!({
        "ok": true,
        "file_name": file_name,
        "relative_path": relative_path,
        "resolved_path": crate::local_node::strip_windows_verbatim_prefix(
            &target.canonical_path.to_string_lossy()
        ),
        "is_directory": is_directory,
        "byte_size": byte_size,
        "mtime_ms": mtime_ms,
        "mime_type": mime_type,
        "blocked_external_open": blocked_external_open,
    });
    if let Some(url) = html_preview_url {
        payload["html_preview_url"] = json!(url);
    }
    Json(payload).into_response()
}

#[derive(Deserialize)]
struct WorkspaceFileReadBody {
    agent_id: String,
    path: String,
    max_bytes: Option<usize>,
}

async fn handle_workspace_file_read(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<WorkspaceFileReadBody>,
) -> Response {
    let target = match authorize_and_resolve_workspace_read(&state, &headers, &body.agent_id, &body.path).await {
        Ok(v) => v,
        Err(err) => return err,
    };
    if target.is_directory {
        return json_error(StatusCode::BAD_REQUEST, "Target path is a directory");
    }
    let limit = body
        .max_bytes
        .unwrap_or(WORKSPACE_FILE_READ_DEFAULT_MAX_BYTES)
        .clamp(1, WORKSPACE_FILE_READ_HARD_MAX_BYTES);
    let canonical_path = target.canonical_path.clone();
    let workspace_root = target.workspace_root.clone();

    let read_res = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, u64, i64, bool, &'static str), (StatusCode, String)> {
        let verified_target = fs::canonicalize(&canonical_path)
            .map_err(|_| (StatusCode::NOT_FOUND, "Target file no longer exists on this computer".to_string()))?;
        let verified_root = fs::canonicalize(&workspace_root)
            .map_err(|_| (StatusCode::NOT_FOUND, "Local workspace directory does not exist".to_string()))?;
        if !verified_target.starts_with(&verified_root) {
            return Err((StatusCode::FORBIDDEN, "Target path is outside the Agent workspace".to_string()));
        }
        let meta = fs::metadata(&verified_target)
            .map_err(|_| (StatusCode::NOT_FOUND, "Target file no longer exists on this computer".to_string()))?;
        if !meta.is_file() {
            return Err((StatusCode::BAD_REQUEST, "Target path is not a regular file".to_string()));
        }
        let total_bytes = meta.len();
        let mtime_ms = metadata_mtime_ms(&meta);
        let mime_type = infer_workspace_mime_type(&verified_target);
        let file = fs::File::open(&verified_target)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to read file: {e}")))?;
        let mut buf = Vec::with_capacity((total_bytes as usize).min(limit + 1));
        use std::io::Read as _;
        file.take((limit + 1) as u64)
            .read_to_end(&mut buf)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to read file: {e}")))?;
        let truncated = buf.len() > limit;
        if truncated {
            buf.truncate(limit);
        }
        Ok((buf, total_bytes, mtime_ms, truncated, mime_type))
    })
    .await;

    match read_res {
        Ok(Ok((bytes, total_bytes, mtime_ms, truncated, mime_type))) => Response::builder()
            .status(StatusCode::OK)
            .header("content-type", mime_type)
            .header("cache-control", "no-store")
            .header("x-content-type-options", "nosniff")
            .header("x-crewden-total-bytes", total_bytes.to_string())
            .header("x-crewden-mtime-ms", mtime_ms.to_string())
            .header("x-crewden-truncated", if truncated { "true" } else { "false" })
            .body(Body::from(bytes))
            .unwrap(),
        Ok(Err((status, detail))) => json_error(status, detail),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

async fn handle_workspace_html_preview(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::WorkspaceHtmlPreviewQuery>,
) -> Response {
    if let Err(err) = verify_html_preview_origin_guard(&state, &headers) {
        return err;
    }
    let _ = (&query.bridge_nonce, &query.bridge_parent_origin);
    if query.preview_token.trim().is_empty() {
        return json_error(StatusCode::UNAUTHORIZED, "Missing preview_token");
    }
    let (active_storage_key, active_epoch) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.context_epoch)
    };
    let ticket = {
        let now = Instant::now();
        let mut tickets = state.workspace_html_tickets.lock().unwrap();
        tickets.retain(|_, v| v.expires_at > now);
        tickets.get(&query.preview_token).cloned()
    };
    let Some(ticket) = ticket else {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or expired HTML preview token");
    };
    if ticket.storage_key != active_storage_key || ticket.epoch != active_epoch {
        return json_error(StatusCode::UNAUTHORIZED, "HTML preview token no longer matches active workspace");
    }

    let read_res = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, bool), (StatusCode, String)> {
        let verified_target = fs::canonicalize(&ticket.canonical_path)
            .map_err(|_| (StatusCode::NOT_FOUND, "Target file no longer exists on this computer".to_string()))?;
        let verified_root = fs::canonicalize(&ticket.workspace_root)
            .map_err(|_| (StatusCode::NOT_FOUND, "Local workspace directory does not exist".to_string()))?;
        if !verified_target.starts_with(&verified_root) {
            return Err((StatusCode::FORBIDDEN, "Target path is outside the Agent workspace".to_string()));
        }
        let meta = fs::metadata(&verified_target)
            .map_err(|_| (StatusCode::NOT_FOUND, "Target file no longer exists on this computer".to_string()))?;
        if !meta.is_file() {
            return Err((StatusCode::BAD_REQUEST, "Target path is not a regular file".to_string()));
        }
        if meta.len() > WORKSPACE_HTML_PREVIEW_MAX_BYTES {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, "HTML file exceeds inline preview size limit".to_string()));
        }
        let file = fs::File::open(&verified_target)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to open HTML file: {e}")))?;
        let mut raw = Vec::new();
        use std::io::Read as _;
        file.take(WORKSPACE_HTML_PREVIEW_MAX_BYTES + 1)
            .read_to_end(&mut raw)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to read HTML file: {e}")))?;
        if (raw.len() as u64) > WORKSPACE_HTML_PREVIEW_MAX_BYTES {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, "HTML file exceeds inline preview size limit".to_string()));
        }
        Ok(inject_local_html_preview_bridge(&raw))
    })
    .await;

    match read_res {
        Ok(Ok((body, is_utf16))) => Response::builder()
            .status(StatusCode::OK)
            .header("content-type", if is_utf16 { "text/html" } else { "text/html; charset=utf-8" })
            .header("content-security-policy", WORKSPACE_HTML_PREVIEW_CSP)
            .header("x-content-type-options", "nosniff")
            .header("referrer-policy", "no-referrer")
            .header("cache-control", "no-store")
            .body(Body::from(body))
            .unwrap(),
        Ok(Err((status, detail))) => json_error(status, detail),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

fn urlencoding_segment(raw: &str) -> String {
    let mut u = url::Url::parse("http://localhost").unwrap();
    u.path_segments_mut().unwrap().push(raw);
    u.path().trim_start_matches('/').to_string()
}

#[derive(Deserialize)]
struct TrajectoryPrepareBody {
    agent_id: String,
    session_id: String,
}

async fn handle_local_trajectory_prepare(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<TrajectoryPrepareBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let (storage_key, im_origin, epoch) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin(),cfg.context_epoch)
    };
    let (access_token, caller) = match authenticate_caller(&state, &headers).await {
        Ok(v) => v,
        Err(err) => return err,
    };
    if lan::check(&state,&storage_key,&im_origin).await.is_err()
        || state.host_config.read().unwrap().context_epoch != epoch {
        return json_error(StatusCode::SERVICE_UNAVAILABLE,"当前团队连接不可用");
    }

    // Step 1: Verify IM Agent-level trajectory authorization first (rejects deleted executions 410 and unauthorized 403)
    let upstream = match desktop_http::TRAJECTORY_AUTHORIZE.with_id(&state.im_api_client(&storage_key), &im_origin, &body.agent_id, &json!({ "session_id": body.session_id }))
        .bearer_auth(&access_token)
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => return Json(json!({ "mode": "remote" })).into_response(),
    };

    if upstream.status() == reqwest::StatusCode::GONE {
        let bytes = upstream.bytes().await.unwrap_or_default();
        return Response::builder()
            .status(StatusCode::GONE)
            .header("content-type", "application/json")
            .body(Body::from(bytes))
            .unwrap();
    }
    if upstream.status() == reqwest::StatusCode::FORBIDDEN
        || upstream.status() == reqwest::StatusCode::NOT_FOUND
        || upstream.status() == reqwest::StatusCode::CONFLICT
    {
        let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::FORBIDDEN);
        let bytes = upstream.bytes().await.unwrap_or_default();
        return Response::builder()
            .status(status)
            .header("content-type", "application/json")
            .body(Body::from(bytes))
            .unwrap();
    }
    if !upstream.status().is_success() {
        return Json(json!({ "mode": "remote" })).into_response();
    }
    let auth_body: Value = match upstream.json().await {
        Ok(v) if desktop_http::valid_trajectory_authorize(&v) => v,
        _ => return Json(json!({ "mode": "remote" })).into_response(),
    };
    let target_node_id = auth_body["node_id"].as_str().unwrap_or("").to_string();
    let target_owner_id = auth_body["owner_id"].as_str().unwrap_or("").to_string();
    let target_epoch = auth_body["node_epoch"].as_i64().unwrap_or(0);

    // Step 2 (R2-R1): Short-circuit to remote if local node does not belong to this caller or isn't target_node_id
    if target_owner_id != caller.owner_id {
        return Json(json!({ "mode": "remote" })).into_response();
    }
    let Ok(config_path) = state.paths.connection_config_path(&storage_key) else {
        return Json(json!({ "mode": "remote" })).into_response();
    };
    if !config_path.is_file() {
        return Json(json!({ "mode": "remote" })).into_response();
    }
    let endpoint = local_node_bridge_endpoint(&config_path);
    let Some(ping) = ping_local_bridge(&endpoint).await else {
        return Json(json!({ "mode": "remote" })).into_response();
    };
    let local_node_id = ping["node_id"].as_str().unwrap_or("");
    let local_owner_id = ping["owner_id"].as_str().unwrap_or("");
    let local_ready = ping["ready"].as_bool().unwrap_or(false);
    if !local_ready || local_node_id != target_node_id || local_owner_id != caller.owner_id {
        return Json(json!({ "mode": "remote" })).into_response();
    }

    let ticket = random_hex_token(24);
    {
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != epoch { return json_error(StatusCode::CONFLICT, "团队连接已变更"); }
        let mut tickets = state.trajectory_tickets.lock().unwrap();
        tickets.retain(|_, v| v.expires_at > Instant::now());
        tickets.insert(
            ticket.clone(),
            LocalTrajectoryTicket {
                storage_key,
                epoch,
                agent_id: body.agent_id,
                session_id: body.session_id,
                owner_id: caller.owner_id,
                node_epoch: target_epoch,
                access_token,
                im_origin,
                bridge_endpoint: endpoint,
                expires_at: Instant::now() + Duration::from_secs(20),
            },
        );
    }
    Json(json!({ "mode": "local", "ticket": ticket })).into_response()
}

type BoxedIpcRead = Pin<Box<dyn AsyncRead + Send>>;
type BoxedIpcWrite = Pin<Box<dyn AsyncWrite + Send>>;

async fn connect_local_bridge_ipc(endpoint: &str) -> Result<(BoxedIpcRead, BoxedIpcWrite), String> {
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

async fn write_local_bridge(writer: &mut BoxedIpcWrite, method: LocalBridgeMethod, mut fields: Value) -> std::io::Result<()> {
    fields["method"] = json!(method.name());
    if !method.valid(&fields) {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "Invalid local bridge request"));
    }
    let mut frame = serde_json::to_vec(&fields)?;
    frame.push(b'\n');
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

async fn handle_local_trajectory_ws(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::TrajectorySocketQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let ticket_entry = {
        let mut guard = state.trajectory_tickets.lock().unwrap();
        guard.remove(&query.ticket)
    };
    let Some(entry) = ticket_entry else {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or expired trajectory ticket");
    };
    if entry.expires_at <= Instant::now()
        || entry.agent_id != query.agent_id
        || entry.session_id != query.session_id
    {
        return json_error(StatusCode::UNAUTHORIZED, "Trajectory ticket mismatch");
    }

    let epoch_rx = {
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != entry.epoch { return json_error(StatusCode::CONFLICT,"团队连接已变更"); }
        state.session_epoch_tx.subscribe()
    };
    ws.on_upgrade(move |socket| run_local_trajectory_ws_bridge(state, socket, entry, epoch_rx))
}

async fn run_local_trajectory_ws_bridge(
    state: Arc<HostSharedState>,
    mut ws_socket: WebSocket,
    ticket: LocalTrajectoryTicket,
    mut epoch_rx: watch::Receiver<u64>,
) {
    // Dropping the IPC stream also releases observers in the node's socket-close handler.
    tokio::select! {
        biased;
        // Drop the old socket without flushing an already buffered frame.
        _ = epoch_rx.changed() => {},
        _ = forward_local_trajectory(&state, &mut ws_socket, ticket) => {}
    }
}

async fn forward_local_trajectory(
    state: &HostSharedState,
    ws_socket: &mut WebSocket,
    ticket: LocalTrajectoryTicket,
) {
    let Ok((ipc_read, mut ipc_write)) = connect_local_bridge_ipc(&ticket.bridge_endpoint).await else {
        let _ = ws_socket
            .send(AxumWsMessage::Text(
                json!({ "type": "failed", "message": "无法连接本机节点 IPC 通道" }).to_string(),
            ))
            .await;
        let _ = ws_socket.close().await;
        return;
    };

    let observer_id = format!("desktop-obs-{}", random_hex_token(10));
    let prepare = json!({
        "id": "prep", "observerId": observer_id, "agentId": ticket.agent_id, "sessionId": ticket.session_id,
        "ownerId": ticket.owner_id, "nodeEpoch": ticket.node_epoch,
    });
    if write_local_bridge(&mut ipc_write, LocalBridgeMethod::Prepare, prepare).await.is_err() {
        let _ = ws_socket.close().await;
        return;
    }

    let mut ipc_lines = BufReader::new(ipc_read).lines();
    let mut pending_attachments: HashMap<String, Value> = HashMap::new();
    let mut attachment_seq: u64 = 0;

    loop {
        tokio::select! {
            ipc_line = ipc_lines.next_line() => {
                match ipc_line {
                    Ok(Some(line)) => {
                        if line.trim().is_empty() {
                            continue;
                        }
                        let Ok(parsed) = serde_json::from_str::<Value>(&line) else { break; };
                        if !generated_desktop_local::valid_local_bridge_reply(&parsed) { break; }
                        {
                            if parsed["ok"].as_bool() == Some(false) && parsed["id"].as_str() == Some("prep") {
                                let msg = parsed["message"].as_str().unwrap_or("该执行不可访问");
                                let _ = ws_socket.send(AxumWsMessage::Text(json!({ "type": "failed", "message": msg }).to_string())).await;
                                break;
                            }
                            if let Some(rpc_id) = parsed["id"].as_str() {
                                if let Some(orig_req) = pending_attachments.remove(rpc_id) {
                                    let req_id = orig_req["requestId"].as_str().unwrap_or("").to_string();
                                    let sources = parsed["sources"].clone();
                                    let non_empty_sources = sources
                                        .as_array()
                                        .map(|arr| !arr.is_empty())
                                        .unwrap_or(false);
                                    let allowed = if LocalBridgeReply::Sources.valid(&parsed) && non_empty_sources {
                                        authorize_chat_attachment(state, &ticket, &sources).await
                                    } else {
                                        false
                                    };
                                    if allowed {
                                        let rpc = json!({
                                            "observerId": observer_id,
                                            "hostAttachmentAuthorized": true,
                                            "request": orig_req,
                                        });
                                        if write_local_bridge(&mut ipc_write, LocalBridgeMethod::Request, rpc).await.is_err() {
                                            break;
                                        }
                                    } else {
                                        let err_frame = json!({
                                            "type": "error",
                                            "requestId": req_id,
                                            "code": "attachment_forbidden",
                                            "message": "无法验证附件访问权限",
                                        });
                                        if ws_socket.send(AxumWsMessage::Text(err_frame.to_string())).await.is_err() {
                                            break;
                                        }
                                    }
                                    continue;
                                }
                            }
                        }
                        if ws_socket.send(AxumWsMessage::Text(line)).await.is_err() {
                            break;
                        }
                    }
                    _ => break,
                }
            }
            ws_msg = ws_socket.recv() => {
                match ws_msg {
                    Some(Ok(AxumWsMessage::Text(text))) => {
                        let Ok(mut req_val) = serde_json::from_str::<Value>(&text) else {
                            continue;
                        };
                        if let Some(obj) = req_val.as_object_mut() {
                            obj.remove("attachmentAuthorized");
                        }
                        // Resolve authoritative attachment provenance from DSH (`trajectory/attachment-source`)
                        // and verify against IM server fail-closed; never trust client-supplied `params.sources`.
                        if req_val["method"].as_str() == Some("session/attachment") {
                            attachment_seq += 1;
                            let src_rpc_id = format!("att-src-{}", attachment_seq);
                            let src_rpc = json!({
                                "id": src_rpc_id,
                                "observerId": observer_id,
                                "params": req_val["params"],
                            });
                            pending_attachments.insert(src_rpc_id, req_val);
                            if write_local_bridge(&mut ipc_write, LocalBridgeMethod::AttachmentSources, src_rpc).await.is_err() {
                                break;
                            }
                            continue;
                        }
                        let rpc = json!({
                            "observerId": observer_id,
                            "request": req_val,
                        });
                        if write_local_bridge(&mut ipc_write, LocalBridgeMethod::Request, rpc).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(AxumWsMessage::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }

    let _ = write_local_bridge(&mut ipc_write, LocalBridgeMethod::Close, json!({"observerId":observer_id})).await;
}

#[derive(Deserialize)]
struct WorkPrepareBody {
    agent_id: String,
}

async fn check_local_work_bridge(
    endpoint: &str,
    agent_id: &str,
    owner_id: &str,
) -> Option<Value> {
    let timeout_dur = Duration::from_millis(600);
    let Ok(Ok((reader, mut writer))) =
        tokio::time::timeout(timeout_dur, connect_local_bridge_ipc(endpoint)).await
    else {
        return None;
    };
    write_local_bridge(
        &mut writer,
        LocalBridgeMethod::WorkCheck,
        json!({ "id": "work-check", "agentId": agent_id, "ownerId": owner_id }),
    )
    .await
    .ok()?;
    let mut lines = BufReader::new(reader).lines();
    let line = tokio::time::timeout(timeout_dur, lines.next_line())
        .await
        .ok()?
        .ok()??;
    let parsed: Value = serde_json::from_str(&line).ok()?;
    if parsed["id"] == "work-check" && LocalBridgeReply::WorkCheck.valid(&parsed) {
        Some(parsed["result"].clone())
    } else {
        None
    }
}

async fn handle_local_work_prepare(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<WorkPrepareBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    if body.agent_id.trim().is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Missing agent_id");
    }
    let (storage_key, im_origin, epoch) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin(), cfg.context_epoch)
    };
    let (_access_token, caller) = match authenticate_caller(&state, &headers).await {
        Ok(v) => v,
        Err(err) => return err,
    };
    if lan::check(&state, &storage_key, &im_origin).await.is_err()
        || state.host_config.read().unwrap().context_epoch != epoch
    {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, "当前团队连接不可用");
    }

    let Ok(config_path) = state.paths.connection_config_path(&storage_key) else {
        return Json(json!({ "mode": "remote" })).into_response();
    };
    if !config_path.is_file() {
        return Json(json!({ "mode": "remote" })).into_response();
    }
    let endpoint = local_node_bridge_endpoint(&config_path);
    let Some(check) = check_local_work_bridge(&endpoint, &body.agent_id, &caller.owner_id).await else {
        return Json(json!({ "mode": "remote" })).into_response();
    };
    let available = check["available"].as_bool().unwrap_or(false);
    let node_id = check["node_id"].as_str().unwrap_or("").to_string();
    if !available || node_id.is_empty() {
        return Json(json!({ "mode": "remote" })).into_response();
    }

    let ticket = random_hex_token(24);
    {
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != epoch {
            return json_error(StatusCode::CONFLICT, "团队连接已变更");
        }
        let mut tickets = state.work_tickets.lock().unwrap();
        tickets.retain(|_, v| v.expires_at > Instant::now());
        tickets.insert(
            ticket.clone(),
            LocalWorkTicket {
                storage_key,
                epoch,
                agent_id: body.agent_id,
                owner_id: caller.owner_id,
                bridge_endpoint: endpoint,
                expires_at: Instant::now() + Duration::from_secs(20),
            },
        );
    }
    Json(json!({ "mode": "local", "ticket": ticket, "node_id": node_id })).into_response()
}

async fn handle_local_work_ws(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::WorkSocketQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let ticket_entry = {
        let mut guard = state.work_tickets.lock().unwrap();
        guard.remove(&query.ticket)
    };
    let Some(entry) = ticket_entry else {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or expired local work ticket");
    };
    if entry.expires_at <= Instant::now() || entry.agent_id != query.agent_id {
        return json_error(StatusCode::UNAUTHORIZED, "Local work ticket mismatch");
    }

    let epoch_rx = {
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != entry.epoch || cfg.storage_key() != entry.storage_key {
            return json_error(StatusCode::CONFLICT, "团队连接已变更");
        }
        state.session_epoch_tx.subscribe()
    };
    ws.on_upgrade(move |socket| run_local_work_ws_bridge(socket, entry, epoch_rx))
}

async fn run_local_work_ws_bridge(
    mut ws_socket: WebSocket,
    ticket: LocalWorkTicket,
    mut epoch_rx: watch::Receiver<u64>,
) {
    tokio::select! {
        biased;
        _ = epoch_rx.changed() => {},
        _ = forward_local_work(&mut ws_socket, ticket) => {}
    }
}

async fn forward_local_work(ws_socket: &mut WebSocket, ticket: LocalWorkTicket) {
    let Ok((ipc_read, mut ipc_write)) = connect_local_bridge_ipc(&ticket.bridge_endpoint).await else {
        let _ = ws_socket
            .send(AxumWsMessage::Text(
                json!({ "type": "work_error", "observerId": "", "code": "bridge_unavailable", "message": "无法连接本机节点 IPC 通道" }).to_string(),
            ))
            .await;
        let _ = ws_socket.close().await;
        return;
    };

    let observer_id = format!("desktop-work-{}", random_hex_token(10));
    let prepare = json!({
        "id": "work-prep",
        "observerId": observer_id,
        "agentId": ticket.agent_id,
        "ownerId": ticket.owner_id,
    });
    if write_local_bridge(&mut ipc_write, LocalBridgeMethod::WorkPrepare, prepare).await.is_err() {
        let _ = ws_socket.close().await;
        return;
    }

    let mut ipc_lines = BufReader::new(ipc_read).lines();

    loop {
        tokio::select! {
            ipc_line = ipc_lines.next_line() => {
                match ipc_line {
                    Ok(Some(line)) => {
                        if line.trim().is_empty() {
                            continue;
                        }
                        let Ok(parsed) = serde_json::from_str::<Value>(&line) else { break; };
                        if !generated_desktop_local::valid_local_bridge_reply(&parsed) { break; }
                        if parsed["ok"].as_bool() == Some(false) && parsed["id"].as_str() == Some("work-prep") {
                            let code = parsed["code"].as_str().unwrap_or("work_unavailable");
                            let msg = parsed["message"].as_str().unwrap_or("该助手工作记录不可访问");
                            let _ = ws_socket
                                .send(AxumWsMessage::Text(
                                    json!({ "type": "work_error", "observerId": observer_id, "code": code, "message": msg }).to_string(),
                                ))
                                .await;
                            break;
                        }
                        if ws_socket.send(AxumWsMessage::Text(line)).await.is_err() {
                            break;
                        }
                    }
                    _ => break,
                }
            }
            ws_msg = ws_socket.recv() => {
                match ws_msg {
                    Some(Ok(AxumWsMessage::Text(text))) => {
                        let Ok(req_val) = serde_json::from_str::<Value>(&text) else {
                            continue;
                        };
                        let Some(req_id) = req_val["requestId"].as_str().filter(|s| !s.is_empty()) else {
                            continue;
                        };
                        let Some(action) = req_val["action"].as_str().filter(|a| matches!(*a, "turns" | "item")) else {
                            let _ = ws_socket
                                .send(AxumWsMessage::Text(
                                    json!({ "type": "work_error", "observerId": observer_id, "requestId": req_id, "code": "read_only", "message": "只允许读取工作记录" }).to_string(),
                                ))
                                .await;
                            continue;
                        };
                        let mut rpc = json!({
                            "observerId": observer_id,
                            "requestId": req_id,
                            "action": action,
                        });
                        if let Some(v) = req_val["sessionId"].as_str() { rpc["sessionId"] = json!(v); }
                        if let Some(v) = req_val["turnId"].as_str() { rpc["turnId"] = json!(v); }
                        if let Some(v) = req_val["itemId"].as_str() { rpc["itemId"] = json!(v); }
                        if let Some(v) = req_val["beforeTurn"].as_str() { rpc["beforeTurn"] = json!(v); }
                        if let Some(v) = req_val["limit"].as_i64() { rpc["limit"] = json!(v); }
                        if write_local_bridge(&mut ipc_write, LocalBridgeMethod::WorkRequest, rpc).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(AxumWsMessage::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }

    let _ = write_local_bridge(&mut ipc_write, LocalBridgeMethod::WorkClose, json!({ "observerId": observer_id })).await;
}

async fn authorize_chat_attachment(
    state: &HostSharedState,
    ticket: &LocalTrajectoryTicket,
    sources: &Value,
) -> bool {
    if lan::check(state,&ticket.storage_key,&ticket.im_origin).await.is_err()
        || state.host_config.read().unwrap().context_epoch != ticket.epoch {return false;}
    let Ok(res) = desktop_http::ATTACHMENT_AUTHORIZE.with_id(&state.im_api_client(&ticket.storage_key), &ticket.im_origin, &ticket.agent_id, &json!({ "sources": sources }))
        .bearer_auth(&ticket.access_token)
        .send()
        .await
    else {
        return false;
    };
    if !res.status().is_success() {
        return false;
    }
    let allowed = res.json::<Value>()
        .await
        .ok()
        .filter(desktop_http::valid_trajectory_attachment)
        .and_then(|v| v["allowed"].as_bool())
        .unwrap_or(false);
    allowed && state.host_config.read().unwrap().context_epoch == ticket.epoch
}

pub(crate) fn persist_auth_session_from_im(
    state: &HostSharedState,
    storage_key: &str,
    upstream_json: &Value,
    refreshing_token: Option<&str>,
) -> Result<Value, String> {
    let session: desktop_http::ProgramSession = serde_json::from_value(upstream_json.clone())
        .map_err(|_| "Invalid program session from IM server".to_string())?;
    let access_token = session.access_token;
    let refresh_token = session.refresh_token;
    let user_id = session.user.id;
    let owner_id = session.user.owner_id;
    let username = session.user.username;
    let user = &upstream_json["user"];
    // Strip any token keys defensively so cached_user only persists non-sensitive profile data.
    let mut cached_user_value = user.clone();
    if let Some(obj) = cached_user_value.as_object_mut() {
        obj.remove("access_token");
        obj.remove("refresh_token");
    }

    let entry = StoredSessionEntry {
        user_id: user_id.clone(),
        owner_id,
        username,
        refresh_token,
        updated_at: now_secs(),
        cached_user: cached_user_value.is_object().then_some(cached_user_value),
    };

    let mut config = state.host_config.write().unwrap();
    let mut sessions = state.sessions.write().unwrap();
    if let Some(token) = refreshing_token {
        let previous = sessions.by_origin.get(storage_key);
        if previous.is_none_or(|s| s.refresh_token != token) {
            return Err("Desktop session changed during refresh".into());
        }
    }
    let mut lan_hosts_changed = false;
    let bound;
    let storage_key = if refreshing_token.is_none() && storage_key != SOLO_STORAGE_KEY {
        if let Some(id) = session.lan_im_id.as_deref() {
            if config.storage_key() != storage_key {
                return Err("当前团队已切换".into());
            }
            if !crate::config::is_lan_uuid(id) || !lan::private_origin(&config.im_origin) {
                return Err("无效的局域网团队标识".into());
            }
            if config.lan_id_for_key(storage_key) == Some(id) {
                storage_key
            } else {
                bound = format!("lan://{id}");
                let mut next = config.clone();
                lan::bind(&mut next, &bound, entry.updated_at)?;
                write_private_json(&state.paths.host_config_path(), &next)?;
                *config = next;
                lan_hosts_changed = true;
                &bound
            }
        } else {
            storage_key
        }
    } else if refreshing_token.is_some() && storage_key != SOLO_STORAGE_KEY {
        if let Some(id) = session.lan_im_id.as_deref() {
            let ws_origin = if config.storage_key() == storage_key {
                config.im_origin.clone()
            } else {
                config.origin_for_key(storage_key)
            };
            if crate::config::is_lan_uuid(id) && lan::private_origin(&ws_origin) {
                if let Some(existing) = config.lan_id_for_key(storage_key) {
                    if existing != id {
                        return Err("团队编号不符".into());
                    }
                } else if !config.has_lan_id(id, Some(storage_key)) {
                    let mut next = config.clone();
                    next.upsert_workspace(
                        storage_key,
                        WorkspaceMode::Remote,
                        &ws_origin,
                        None,
                        entry.updated_at,
                    );
                    if let Some(ws) = next
                        .saved_workspaces
                        .iter_mut()
                        .find(|w| w.storage_key == storage_key)
                    {
                        ws.lan_im_id = Some(id.to_string());
                    }
                    write_private_json(&state.paths.host_config_path(), &next)?;
                    *config = next;
                    lan_hosts_changed = true;
                }
            }
        }
        storage_key
    } else {
        storage_key
    };
    let previous = sessions.by_origin.get(storage_key);
    let mut retired_sidebar_uuids = Vec::new();
    let principal_changed = previous.is_none_or(|s| s.user_id != user_id);
    if principal_changed {
        let mut history = state.read_history.lock().unwrap();
        if let Some(old) = previous {
            let _ = history.forget_identity(&HistoryScope::new(storage_key, &old.user_id));
            retired_sidebar_uuids.extend(
                state
                    .sidebar_store
                    .lock()
                    .unwrap()
                    .forget_identity(storage_key, &old.user_id),
            );
        }
        // A fresh login cannot inherit a previously interrupted logout for this principal.
        let _ = history.forget_identity(&HistoryScope::new(storage_key, &user_id));
    }
    let active_key = config.storage_key();
    let replaces_active = principal_changed && previous.is_some() && active_key == storage_key;
    let mut updated = sessions.clone();
    updated.by_origin.insert(storage_key.to_string(), entry.clone());
    write_private_json(&state.paths.sessions_path(), &updated)?;
    *sessions = updated;
    if user["membership_status"] != "active" { state.usage.invalidate(storage_key); }
    if replaces_active {
        state.work_tickets.lock().unwrap().clear();
        state.sidebar_events_tickets.lock().unwrap().clear();
        state.sidebar_terminal_tickets.lock().unwrap().clear();
        state
            .sidebar_browser
            .teardown_and_wipe_partitions(retired_sidebar_uuids);
        state.sidebar_terminal.teardown_all_async();
        config.context_epoch += 1;
        let _ = state.session_epoch_tx.send(config.context_epoch);
    } else if !retired_sidebar_uuids.is_empty() {
        state
            .sidebar_browser
            .teardown_origin_and_wipe_partitions(storage_key, retired_sidebar_uuids);
        state.sidebar_terminal.teardown_storage_key(storage_key);
    }
    if refreshing_token.is_none() && storage_key != SOLO_STORAGE_KEY {
        if let Ok(norm) = normalize_im_origin(storage_key) {
            let ws_origin = if config.storage_key() == norm {
                config.im_origin.clone()
            } else {
                config.origin_for_key(&norm)
            };
            config.upsert_workspace(&norm, WorkspaceMode::Remote, &ws_origin, None, entry.updated_at);
            let _ = write_private_json(&state.paths.host_config_path(), &*config);
        }
    } else if replaces_active {
        let _ = write_private_json(&state.paths.host_config_path(), &*config);
    }
    if lan_hosts_changed {
        state.network_proxy.sync_verified_lan_direct_hosts(&config);
    }
    if active_key == storage_key && (refreshing_token.is_none() || principal_changed) {
        state.set_notification_session(Some(ActiveDaemonSession {
            storage_key: storage_key.to_string(),
            im_origin: config.runtime_im_origin(),
            session: entry,
        }));
    }

    let mut out = json!({
        "access_token": access_token,
        "user": user,
    });
    if let Some(id) = crate::config::lan_id(storage_key) { out["lan_im_id"] = json!(id); }
    if let Some(kind) = upstream_json
        .get("kind")
        .and_then(Value::as_str)
        .filter(|k| matches!(*k, "client" | "node"))
    {
        out["kind"] = json!(kind);
    }
    Ok(out)
}

fn clear_auth_session_for_origin(state: &HostSharedState, storage_key: &str, expected_token: Option<&str>) -> bool {
    let mut config = state.host_config.write().unwrap();
    let mut sessions = state.sessions.write().unwrap();
    if expected_token.is_some_and(|t| sessions.by_origin.get(storage_key).is_none_or(|s| s.refresh_token != t)) {
        return false;
    }
    let retired_sidebar_uuids = if let Some(old) = sessions.by_origin.get(storage_key) {
        // Revocation proceeds even if the disk is full. The deletion is retried on
        // recovery and again before a fresh login can expose this principal.
        let _ = state.read_history.lock().unwrap().forget_identity(&HistoryScope::new(storage_key, &old.user_id));
        state
            .sidebar_store
            .lock()
            .unwrap()
            .forget_identity(storage_key, &old.user_id)
    } else {
        Vec::new()
    };
    sessions.by_origin.remove(storage_key);
    state.usage.invalidate(storage_key);
    let _ = write_private_json(&state.paths.sessions_path(), &*sessions);
    // A late rejection still removes the old service's credentials, but must
    // leave the newly selected service's WebView and pending refresh intact.
    if config.storage_key() != storage_key {
        if !retired_sidebar_uuids.is_empty() {
            state
                .sidebar_browser
                .teardown_origin_and_wipe_partitions(storage_key, retired_sidebar_uuids);
            state.sidebar_terminal.teardown_storage_key(storage_key);
        }
        return false;
    }
    state.auth_cache.lock().unwrap().clear();
    state.trajectory_tickets.lock().unwrap().clear();
    state.work_tickets.lock().unwrap().clear();
    state.workspace_html_tickets.lock().unwrap().clear();
    state.sidebar_events_tickets.lock().unwrap().clear();
    state.sidebar_terminal_tickets.lock().unwrap().clear();
    state
        .sidebar_browser
        .teardown_and_wipe_partitions(retired_sidebar_uuids);
    state.sidebar_terminal.teardown_all_async();
    config.context_epoch += 1;
    let _ = state.session_epoch_tx.send(config.context_epoch);
    state.set_notification_session(None);
    true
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

async fn forward_im_auth_establish(
    state: Arc<HostSharedState>,
    headers: HeaderMap,
    endpoint: desktop_http::Endpoint<true>,
    body_bytes: bytes::Bytes,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let (storage_key, im_origin) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin())
    };
    if let Some(detail) = solo_startup_unavailable_detail(&state, &storage_key) {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, detail);
    }
    if let Err(e) = lan::check(&state, &storage_key, &im_origin).await {
        return json_error(StatusCode::SERVICE_UNAVAILABLE,e);
    }
    // Deliberately omit X-IM-Session: browser so IM returns JSON { access_token, refresh_token, user }.
    let res = match endpoint.encoded(&state.im_api_client(&storage_key), &im_origin, body_bytes)
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("Cannot reach IM service {}: {}", im_origin, err),
            )
        }
    };
    let status = StatusCode::from_u16(res.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let retry_after = res
        .headers()
        .get("retry-after")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let bytes = res.bytes().await.unwrap_or_default();
    if !status.is_success() {
        let mut out = Response::builder()
            .status(status)
            .header("content-type", "application/json");
        if let Some(ra) = retry_after {
            out = out.header("retry-after", ra);
        }
        return out.body(Body::from(bytes)).unwrap();
    }
    let Ok(parsed) = serde_json::from_slice::<Value>(&bytes) else {
        return json_error(StatusCode::BAD_GATEWAY, "Invalid auth JSON from IM server");
    };
    if state.host_config.read().unwrap().runtime_im_origin() != im_origin {
        return json_error(StatusCode::CONFLICT, "当前团队已切换");
    }
    match persist_auth_session_from_im(&state, &storage_key, &parsed, None) {
        Ok(sanitized) => (status, Json(sanitized)).into_response(),
        Err(msg) => json_error(StatusCode::BAD_GATEWAY, msg),
    }
}

async fn handle_im_auth_login(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: bytes::Bytes,
) -> Response {
    forward_im_auth_establish(state, headers, desktop_http::AUTH_LOGIN, body).await
}

async fn handle_im_auth_register(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: bytes::Bytes,
) -> Response {
    forward_im_auth_establish(state, headers, desktop_http::AUTH_REGISTER, body).await
}

async fn handle_im_auth_setup(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: bytes::Bytes,
) -> Response {
    forward_im_auth_establish(state, headers, desktop_http::AUTH_SETUP, body).await
}

async fn handle_im_auth_pair_redeem(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: bytes::Bytes,
) -> Response {
    forward_im_auth_establish(state, headers, desktop_http::AUTH_PAIR_REDEEM, body).await
}

/// Share one upstream exchange among concurrent consumers of the same rotating credential.
pub async fn refresh_stored_session_serialized(
    state: &Arc<HostSharedState>,
    storage_key: &str,
) -> Result<Value, (StatusCode, String)> {
    let maybe_missing_solo = {
        let config = state.host_config.read().unwrap();
        if config.storage_key() != storage_key {
            return Err(session_changed());
        }
        if let Some(detail) = solo_startup_unavailable_detail(state, storage_key) {
            return Err((StatusCode::SERVICE_UNAVAILABLE, detail));
        }
        let sessions = state.sessions.read().unwrap();
        config.is_solo() && !sessions.by_origin.contains_key(storage_key)
    };
    if maybe_missing_solo {
        let _guard = state.refresh_lock.lock().await;
        if state.finishing_session.load(std::sync::atomic::Ordering::SeqCst) {
            return Err((StatusCode::SERVICE_UNAVAILABLE, "Desktop is closing".into()));
        }
        if !state.host_config.read().unwrap().is_solo() {
            return Err(session_changed());
        }
        let (view, _) = rebootstrap_active_solo_session(state).await?;
        return Ok(view);
    }

    let flight = {
        let config = state.host_config.read().unwrap();
        if config.storage_key() != storage_key { return Err(session_changed()); }
        let runtime_origin = config.runtime_im_origin();
        let sessions = state.sessions.read().unwrap();
        let entry = sessions.by_origin.get(storage_key)
            .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Not signed in".to_string()))?;
        let mut active = state.refresh_flight.lock().unwrap();
        if let Some(flight) = active.upgrade().filter(|f| f.storage_key == storage_key
            && f.epoch == config.context_epoch && f.refresh_token == entry.refresh_token) {
            flight
        } else {
            let (sender, result) = watch::channel(None);
            let flight = Arc::new(RefreshFlight {
                storage_key: storage_key.to_owned(),
                runtime_origin,
                epoch: config.context_epoch,
                refresh_token: entry.refresh_token.clone(),
                result,
            });
            *active = Arc::downgrade(&flight);
            let host = Arc::clone(state);
            let exchange = Arc::clone(&flight);
            // A closed window must not abandon a token rotation already accepted by IM.
            tokio::spawn(async move {
                let _guard = host.refresh_lock.lock().await;
                let result = if host.finishing_session.load(std::sync::atomic::Ordering::SeqCst) {
                    Err((StatusCode::SERVICE_UNAVAILABLE, "Desktop is closing".into()))
                } else if !exchange.matches_session(&host, &exchange.refresh_token) {
                    Err(session_changed())
                } else {
                    exchange_refresh_token(
                        &host,
                        &exchange.storage_key,
                        &exchange.runtime_origin,
                        &exchange.refresh_token,
                    )
                    .await
                };
                sender.send_replace(Some(result));
            });
            flight
        }
    };
    let mut receiver = flight.result.clone();
    let ready = receiver.wait_for(Option::is_some).await
        .map_err(|_| (StatusCode::SERVICE_UNAVAILABLE, "Desktop refresh interrupted".to_owned()))?;
    let (view, rotated) = ready.as_ref().unwrap().as_ref().map_err(Clone::clone)?;
    if !flight.matches_session(state, rotated) { return Err(session_changed()); }
    Ok(view.clone())
}

async fn exchange_refresh_token(
    state: &HostSharedState,
    storage_key: &str,
    runtime_origin: &str,
    token: &str,
) -> RefreshResult {
    lan::check(state, storage_key, runtime_origin).await.map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, e))?;
    let res = match desktop_http::AUTH_REFRESH.request(&state.im_api_client(storage_key), runtime_origin, &json!({ "refresh_token": token }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => {
            return Err((
                StatusCode::SERVICE_UNAVAILABLE,
                "Upstream IM temporarily unreachable; session preserved".to_string(),
            ));
        }
    };

    let code = res.status().as_u16();
    if code == 401 || code == 403 {
        // D4.4: In Solo mode (foreground or background keep-alive), 30-day refresh token expiration
        // auto-heals via in-memory `solo-bootstrap` instead of clearing the local session.
        if storage_key == SOLO_STORAGE_KEY
            && (state.host_config.read().unwrap().is_solo() || state.is_solo_process_running())
        {
            return rebootstrap_active_solo_session(state).await;
        }
        if !clear_auth_session_for_origin(state, storage_key, Some(token)) {
            return Err(session_changed());
        }
        return Err((
            StatusCode::UNAUTHORIZED,
            "Session expired or revoked".to_string(),
        ));
    }
    if code >= 500 {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "Upstream IM returned server error; session preserved".to_string(),
        ));
    }
    if !res.status().is_success() {
        let status = StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_GATEWAY);
        let detail = res.text().await.unwrap_or_else(|_| "Refresh failed".to_string());
        return Err((status, detail));
    }

    let Ok(parsed) = res.json::<Value>().await else {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "Malformed refresh payload".to_string(),
        ));
    };
    let view = persist_auth_session_from_im(state, storage_key, &parsed, Some(token))
        .map_err(|msg| (StatusCode::BAD_GATEWAY, msg))?;
    Ok((view, parsed["refresh_token"].as_str().unwrap().to_owned()))
}

async fn handle_im_auth_refresh(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let storage_key = state.host_config.read().unwrap().storage_key();
    match refresh_stored_session_serialized(&state, &storage_key).await {
        Ok(sanitized) => Json(sanitized).into_response(),
        Err((status, detail)) => json_error(status, detail),
    }
}

async fn handle_im_auth_logout(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let (storage_key, runtime_origin) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin())
    };
    let stored = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(&storage_key)
        .cloned();
    clear_auth_session_for_origin(&state, &storage_key, None);
    if let Some(entry) = stored {
        if solo_startup_unavailable_detail(&state, &storage_key).is_some()
            || lan::check(&state, &storage_key, &runtime_origin).await.is_err()
        {
            return Json(json!({"ok": true})).into_response();
        }
        let _ = desktop_http::AUTH_LOGOUT.request(&state.im_api_client(&storage_key), &runtime_origin, &json!({ "refresh_token": entry.refresh_token }))
            .send()
            .await;
    }
    Json(json!({ "ok": true })).into_response()
}

// Kept in sync with inspectionTimeouts(true).rpcMs by im-proxy-budget.test.ts.
const WINDOWS_INSPECTION_RPC_SECS: u64 = 210;
const WINDOWS_CONFIG_ACK_SECS: u64 = 60;
// Apply, query the durable receipt and replay once.
const CREATE_CONFIG_ACKS: u64 = 3;
const IM_RESPONSE_MARGIN_SECS: u64 = 20;

fn inspection_timeout(config_acks: u64) -> Duration {
    Duration::from_secs(
        WINDOWS_INSPECTION_RPC_SECS + config_acks * WINDOWS_CONFIG_ACK_SECS + IM_RESPONSE_MARGIN_SECS,
    )
}

fn im_proxy_request(
    client: &reqwest::Client,
    im_origin: &str,
    method: &Method,
    uri: &Uri,
) -> reqwest::RequestBuilder {
    let path = uri
        .path_and_query()
        .map_or(uri.path(), |value| value.as_str());
    let request = client.request(method.clone(), format!("{im_origin}{path}"));
    let Some(route) = uri.path().strip_prefix("/im/v1/") else {
        return request;
    };
    let parts: Vec<_> = route.split('/').collect();
    if parts.contains(&"") {
        return request;
    }

    // The target node can be Windows regardless of which OS is running this Desktop.
    let config_acks = match (method.as_str(), parts.as_slice()) {
        // A refreshed catalog shares the caller's original inspection deadline.
        ("POST", ["personal-agent"] | ["nodes", _, "agents"]) => CREATE_CONFIG_ACKS,
        ("GET", ["agents", _, "settings"]) => {
            let Ok(query) = Query::<desktop_http::SettingsQuery>::try_from_uri(uri) else {
                // Invalid queries are rejected by IM without an inspection RPC.
                return request;
            };
            if query.view.as_deref() == Some("saved") {
                return request;
            }
            0
        }
        ("GET", ["agents" | "nodes", _, "capabilities"] | ["conversations", _, "commands"])
        | ("POST", ["nodes" | "agents", _, "prompt-preview"]) => 0,
        _ => return request,
    };
    request.timeout(inspection_timeout(config_acks))
}

fn percent_decode_ascii(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut idx = 0;
    while idx < bytes.len() {
        if bytes[idx] == b'%' && idx + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[idx + 1..idx + 3]) {
                if let Ok(decoded) = u8::from_str_radix(hex_str, 16) {
                    out.push(decoded);
                    idx += 3;
                    continue;
                }
            }
        }
        out.push(bytes[idx]);
        idx += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn is_blocked_im_proxy_path(raw_path: &str) -> bool {
    let mut normalized = percent_decode_ascii(raw_path);
    let twice = percent_decode_ascii(&normalized);
    if twice != normalized {
        normalized = twice;
    }
    let segments: Vec<&str> = normalized
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .collect();
    segments.len() >= 4
        && segments[0].eq_ignore_ascii_case("im")
        && segments[1].eq_ignore_ascii_case("v1")
        && segments[2].eq_ignore_ascii_case("auth")
        && (segments[3].eq_ignore_ascii_case("solo-bootstrap")
            || segments[3].eq_ignore_ascii_case("solo-access-policy"))
}

fn is_valid_im_id_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment.len() <= 100
        && segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Strict raw-path allowlist for single-attachment tokenized HTML preview requests.
/// Never percent-decodes or normalizes `.`/`..` segments to prevent parser differentials.
fn is_html_preview_proxy_path(raw_path: &str) -> bool {
    let mut parts = raw_path.split('/');
    matches!(
        (
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
        ),
        (
            Some(""),
            Some("im"),
            Some("v1"),
            Some("conversations"),
            Some(cid),
            Some("attachments"),
            Some(rid),
            Some("html-preview"),
            None,
        ) if is_valid_im_id_segment(cid) && is_valid_im_id_segment(rid)
    )
}

fn has_single_nonempty_preview_token(raw_query: Option<&str>) -> bool {
    let Some(q) = raw_query else {
        return false;
    };
    let mut count = 0usize;
    let mut non_empty = false;
    for (k, v) in url::form_urlencoded::parse(q.as_bytes()) {
        if k == "preview_token" {
            count += 1;
            non_empty = !v.trim().is_empty();
        }
    }
    count == 1 && non_empty
}

fn verify_html_preview_origin_guard(
    state: &HostSharedState,
    headers: &HeaderMap,
) -> Result<(), Response> {
    let expected_origin = format!("http://127.0.0.1:{}", state.port);
    for raw_origin in headers.get_all("origin") {
        let Ok(origin) = raw_origin.to_str() else {
            return Err(json_error(
                StatusCode::FORBIDDEN,
                "Invalid Origin header on Crewden loopback host",
            ));
        };
        if origin != expected_origin && origin != "null" {
            return Err(json_error(
                StatusCode::FORBIDDEN,
                "Cross-origin access to Crewden loopback host is forbidden",
            ));
        }
    }
    Ok(())
}

/// Strict raw-path allowlist for single-attachment tokenized video stream requests.
/// Never percent-decodes or normalizes `.`/`..` segments to prevent parser differentials.
fn is_video_stream_proxy_path(raw_path: &str) -> bool {
    let mut parts = raw_path.split('/');
    matches!(
        (
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
        ),
        (
            Some(""),
            Some("im"),
            Some("v1"),
            Some("conversations"),
            Some(cid),
            Some("attachments"),
            Some(rid),
            Some("video-stream"),
            None,
        ) if is_valid_im_id_segment(cid) && is_valid_im_id_segment(rid)
    )
}

fn has_only_nonempty_query_param(raw_query: Option<&str>, name: &str) -> bool {
    let Some(q) = raw_query else {
        return false;
    };
    let mut total = 0usize;
    let mut matched = false;
    for (k, v) in url::form_urlencoded::parse(q.as_bytes()) {
        total += 1;
        if total > 1 {
            return false;
        }
        matched = k == name && !v.trim().is_empty();
    }
    total == 1 && matched
}

fn verify_video_stream_origin_guard(
    state: &HostSharedState,
    headers: &HeaderMap,
) -> Result<(), Response> {
    let expected_origin = format!("http://127.0.0.1:{}", state.port);
    for raw_origin in headers.get_all("origin") {
        let Ok(origin) = raw_origin.to_str() else {
            return Err(json_error(
                StatusCode::FORBIDDEN,
                "Invalid Origin header on Crewden loopback host",
            ));
        };
        if origin != expected_origin {
            return Err(json_error(
                StatusCode::FORBIDDEN,
                "Cross-origin access to Crewden loopback host is forbidden",
            ));
        }
    }
    Ok(())
}

async fn handle_im_http_proxy(
    State(state): State<Arc<HostSharedState>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: bytes::Bytes,
) -> Response {
    let html_preview_cookie_exempt = method == Method::GET
        && is_html_preview_proxy_path(uri.path())
        && has_single_nonempty_preview_token(uri.query());
    let video_stream_cookie_exempt = (method == Method::GET || method == Method::HEAD)
        && is_video_stream_proxy_path(uri.path())
        && has_only_nonempty_query_param(uri.query(), "media_token");
    let cookie_exempt = html_preview_cookie_exempt || video_stream_cookie_exempt;
    if html_preview_cookie_exempt {
        if let Err(err) = verify_html_preview_origin_guard(&state, &headers) {
            return err;
        }
    } else if video_stream_cookie_exempt {
        if let Err(err) = verify_video_stream_origin_guard(&state, &headers) {
            return err;
        }
    } else if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    if is_blocked_im_proxy_path(uri.path()) {
        return json_error(
            StatusCode::FORBIDDEN,
            "Direct access to internal Solo host auth endpoints through the WebView proxy is forbidden",
        );
    }
    let (im_origin, storage_key, context_epoch, notification_session, mut epoch_rx) = {
        let config = state.host_config.read().unwrap();
        (config.im_origin.clone(), config.storage_key(), config.context_epoch, state.session_tx.subscribe(), state.session_epoch_tx.subscribe())
    };
    if let Some(detail) = solo_startup_unavailable_detail(&state, &storage_key) {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, detail);
    }
    if let Err(e) = lan::check(&state, &storage_key, &im_origin).await {
        return json_error(StatusCode::SERVICE_UNAVAILABLE,e);
    }
    let mut builder = im_proxy_request(&state.im_proxy_client(&storage_key), &im_origin, &method, &uri);

    let forward_headers: &[&str] = if html_preview_cookie_exempt {
        &["accept", "accept-language", "if-none-match"]
    } else if video_stream_cookie_exempt {
        &["accept", "accept-language", "if-none-match", "range", "if-range"]
    } else {
        &[
            "authorization",
            "content-type",
            "accept",
            "accept-language",
            "idempotency-key",
            "x-crewden-usage-installation",
            "x-crewden-history-author",
            "if-none-match",
            "range",
            "if-range",
        ]
    };
    for header_name in forward_headers {
        if let Some(val) = headers.get(*header_name) {
            if let Ok(s) = val.to_str() {
                builder = builder.header(*header_name, s);
            }
        }
    }
    if !body.is_empty() && !cookie_exempt {
        builder = builder.body(body);
    }

    let response = tokio::select! {
        biased;
        _ = epoch_rx.changed() => return json_error(StatusCode::CONFLICT,"团队连接已变更"),
        response = builder.send() => response,
    };
    let res = match response {
        Ok(r) => r,
        Err(err) => {
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("Upstream IM request failed: {}", err),
            )
        }
    };

    let status = StatusCode::from_u16(res.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if state.host_config.read().unwrap().context_epoch != context_epoch {
        return json_error(StatusCode::CONFLICT,"团队连接已变更");
    }
    let mut response_builder = Response::builder().status(status);
    for pass_hdr in [
        "content-type",
        "cache-control",
        "etag",
        "last-modified",
        "retry-after",
        "content-disposition",
        "content-length",
        "content-encoding",
        "accept-ranges",
        "content-range",
        "content-security-policy",
        "x-content-type-options",
        "referrer-policy",
        "x-frame-options",
    ] {
        if let Some(val) = res.headers().get(pass_hdr) {
            if let Ok(hv) = HeaderValue::from_bytes(val.as_bytes()) {
                response_builder = response_builder.header(pass_hdr, hv);
            }
        }
    }
    // Keep the last server-authoritative team name available while offline.
    let body = if method == Method::HEAD {
        Body::empty()
    } else if status.is_success() && method == Method::GET && uri.path() == "/im/v1/auth/me" {
        let Ok(bytes) = res.bytes().await else {
            return json_error(StatusCode::BAD_GATEWAY, "Incomplete response from IM server");
        };
        if let Ok(parsed) = serde_json::from_slice::<Value>(&bytes) {
            let config = state.host_config.read().unwrap();
            if config.context_epoch == context_epoch && config.storage_key() == storage_key {
                let mut sessions = state.sessions.write().unwrap();
                if let Some(entry) = sessions.by_origin.get_mut(&storage_key) {
                    if parsed["id"].as_str() == Some(entry.user_id.as_str()) {
                        if parsed["membership_status"].as_str().is_some_and(|status| status != "active") {
                            state.usage.invalidate(&storage_key);
                        }
                        if let Some(cached) = entry.cached_user.as_mut().and_then(Value::as_object_mut) {
                            if let Some(status) = parsed.get("membership_status") {
                                cached.insert("membership_status".to_string(), status.clone());
                            }
                            cached.insert("team".to_string(), parsed["team"].clone());
                            let _ = write_private_json(&state.paths.sessions_path(), &*sessions);
                        }
                    }
                }
            }
        }
        Body::from(bytes)
    } else if status.is_success()
        && (method == Method::POST || method == Method::PATCH)
        && uri.path().starts_with("/im/v1/conversations/")
    {
        let Ok(bytes) = res.bytes().await else {
            return json_error(StatusCode::BAD_GATEWAY, "Incomplete response from IM server");
        };
        if let Ok(parsed) = serde_json::from_slice::<Value>(&bytes) {
            let session = notification_session.borrow();
            if session.is_some() && !session.has_changed() {
                state.notification_center.upsert_conversation(&parsed, state.ui_bridge.as_ref());
            }
        }
        Body::from(bytes)
    } else {
        Body::from_stream(res.bytes_stream().take_until(async move {let _ = epoch_rx.changed().await;}))
    };
    if state.host_config.read().unwrap().context_epoch != context_epoch {
        return json_error(StatusCode::CONFLICT,"团队连接已变更");
    }
    response_builder.body(body).unwrap()
}

async fn handle_im_ws_proxy(
    State(state): State<Arc<HostSharedState>>,
    AxumPath(subpath): AxumPath<String>,
    uri: Uri,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let (im_origin, key, mut epoch_rx) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.runtime_im_origin(), cfg.storage_key(),state.session_epoch_tx.subscribe())
    };
    if let Some(detail) = solo_startup_unavailable_detail(&state, &key) {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, detail);
    }
    if let Err(e) = lan::check(&state, &key, &im_origin).await {
        return json_error(StatusCode::SERVICE_UNAVAILABLE,e);
    }
    let Ok(mut upstream_url) = url::Url::parse(&im_origin) else {
        return json_error(StatusCode::BAD_GATEWAY, "Invalid IM origin");
    };
    let ws_scheme = if upstream_url.scheme() == "https" {
        "wss"
    } else {
        "ws"
    };
    let _ = upstream_url.set_scheme(ws_scheme);
    upstream_url.set_path(&format!("/im/ws/{}", subpath.trim_start_matches('/')));
    upstream_url.set_query(uri.query());

    let Ok(mut req) = upstream_url.as_str().into_client_request() else {
        return json_error(StatusCode::BAD_GATEWAY, "Invalid upstream WebSocket URL");
    };
    if let Ok(hv) = tokio_tungstenite::tungstenite::http::HeaderValue::from_str(&im_origin) {
        req.headers_mut().insert("Origin", hv);
    }

    let bypass_direct = state.lan_id_for_key(&key).is_some();
    let connected = tokio::select! {
        biased;
        _ = epoch_rx.changed() => {
            return json_error(StatusCode::CONFLICT, "Workspace changed");
        }
        result = state.network_proxy.connect_ws(req, bypass_direct) => result,
    };
    let upstream_ws = match connected {
        Ok(ws) => ws,
        Err(crate::network_proxy::WsConnectError::HttpRejected {
            status,
            retry_after,
            detail,
        }) => {
            let http_status = StatusCode::from_u16(status)
                .ok()
                .filter(|code| code.is_client_error() || code.is_server_error())
                .unwrap_or(StatusCode::BAD_GATEWAY);
            let mut resp = json_error(http_status, detail);
            if let Some(secs) = retry_after {
                if let Ok(hv) = HeaderValue::from_str(&secs.to_string()) {
                    resp.headers_mut().insert(axum::http::header::RETRY_AFTER, hv);
                }
            }
            return resp;
        }
        Err(_) => {
            return json_error(StatusCode::BAD_GATEWAY, "Upstream WebSocket unavailable");
        }
    };

    ws.on_upgrade(move |client_ws| bridge_upstream_ws(client_ws, upstream_ws, epoch_rx))
}

async fn bridge_upstream_ws(
    mut client_ws: WebSocket,
    mut upstream_ws: tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
    mut epoch_rx: watch::Receiver<u64>,
) {
    // Cancel a blocked send as well as the read when the workspace changes.
    let forward = async {
        loop {
            tokio::select! {
                c_msg = client_ws.recv() => {
                    match c_msg {
                        Some(Ok(AxumWsMessage::Text(t))) => {
                            if upstream_ws.send(TungsteniteMsg::Text(t)).await.is_err() { break; }
                        }
                        Some(Ok(AxumWsMessage::Binary(b))) => {
                            if upstream_ws.send(TungsteniteMsg::Binary(b)).await.is_err() { break; }
                        }
                        Some(Ok(AxumWsMessage::Ping(p))) => {
                            if upstream_ws.send(TungsteniteMsg::Ping(p)).await.is_err() { break; }
                        }
                        Some(Ok(AxumWsMessage::Pong(p))) => {
                            if upstream_ws.send(TungsteniteMsg::Pong(p)).await.is_err() { break; }
                        }
                        Some(Ok(AxumWsMessage::Close(_))) | Some(Err(_)) | None => {
                            let _ = upstream_ws.close(None).await;
                            break;
                        }
                    }
                }
                u_msg = upstream_ws.next() => {
                    match u_msg {
                        Some(Ok(TungsteniteMsg::Text(t))) => {
                            if client_ws.send(AxumWsMessage::Text(t)).await.is_err() { break; }
                        }
                        Some(Ok(TungsteniteMsg::Binary(b))) => {
                            if client_ws.send(AxumWsMessage::Binary(b)).await.is_err() { break; }
                        }
                        Some(Ok(TungsteniteMsg::Ping(p))) => {
                            if client_ws.send(AxumWsMessage::Ping(p)).await.is_err() { break; }
                        }
                        Some(Ok(TungsteniteMsg::Pong(p))) => {
                            if client_ws.send(AxumWsMessage::Pong(p)).await.is_err() { break; }
                        }
                        Some(Ok(TungsteniteMsg::Close(frame))) => {
                            let mapped = frame.map(|f| axum::extract::ws::CloseFrame {
                                code: f.code.into(),
                                reason: f.reason.to_string().into(),
                            });
                            let _ = client_ws.send(AxumWsMessage::Close(mapped)).await;
                            // Wait briefly for the WebView to complete RFC 6455 close handshake
                            // so dropping the socket doesn't emit TCP RST and turn 1013/1008 into 1006.
                            let _ = tokio::time::timeout(Duration::from_millis(500), async {
                                while let Some(Ok(msg)) = client_ws.recv().await {
                                    if matches!(msg, AxumWsMessage::Close(_)) {
                                        break;
                                    }
                                }
                            })
                            .await;
                            break;
                        }
                        _ => break,
                    }
                }
            }
        }
    };
    tokio::select! {
        biased;
        _ = epoch_rx.changed() => {},
        _ = forward => {},
    }
}

fn sanitize_rel_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim_start_matches('/');
    let mut clean = PathBuf::new();
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            _ => return None,
        }
    }
    Some(clean)
}

fn mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn inject_desktop_boot_script(html: &str, state: &HostSharedState, cfg: &PersistedHostConfig, bundle_sha: Option<&str>, app_version: Option<&str>) -> String {
    let storage_key = cfg.storage_key();
    let (has_stored_session, cached_user) = {
        let sessions = state.sessions.read().unwrap();
        match sessions.by_origin.get(&storage_key) {
            Some(entry) => (true, entry.cached_user.clone()),
            None => (false, None),
        }
    };
    let solo_state = state.effective_solo_state(cfg);
    let mut payload = json!({
        "bundleSha": bundle_sha,
        "appVersion": app_version,
        "imOrigin": cfg.im_origin,
        "contextEpoch": cfg.context_epoch,
        "platform": current_desktop_platform_id(),
        "seedReady": state.is_seed_ready(),
        "seedError": state.seed_error(),
        "hostLogPath": state.paths.host_log_path().to_string_lossy(),
        "pendingServerSwitch": state.pending_server_switch.lock().unwrap().clone(),
        "deepLinkError": state.deep_link_error.lock().unwrap().clone(),
        "readHistory": true,
        "readHistorySocket": true,
        "hasStoredSession": has_stored_session,
        "cachedUser": cached_user,
        "workspaceMode": cfg.workspace_mode.as_str(),
        "storageKey": storage_key,
        "soloAvailable": is_solo_available(state),
        "soloStartupState": solo_state.as_str(),
        "soloStartupError": if cfg.is_solo() { solo_state.error() } else { None },
        "lastRemoteImOrigin": cfg.last_remote_im_origin,
    });
    // Legacy or hand-edited sessions.json may contain a partial/corrupt cached_user; drop it cleanly instead of panicking.
    if !generated_desktop_local::valid_desktop_boot(&payload) {
        payload["cachedUser"] = Value::Null;
    }
    assert!(generated_desktop_local::valid_desktop_boot(&payload), "Invalid Desktop boot context");
    let tag = format!(
        "<script>window.{}={};document.documentElement.dataset.crewdenDesktop='true';</script>",
        generated_desktop_local::DESKTOP_BOOT_GLOBAL, payload.to_string().replace('<', "\\u003c")
    );
    if let Some(idx) = html.find("</head>") {
        let mut out = String::with_capacity(html.len() + tag.len() + 1);
        out.push_str(&html[..idx]);
        out.push_str(&tag);
        out.push_str(&html[idx..]);
        out
    } else {
        format!("{}{}", tag, html)
    }
}

fn escape_inline_script_json(value: &Value) -> String {
    value
        .to_string()
        .replace('<', "\\u003c")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

fn read_log_tail(path: &Path, max_bytes: usize) -> Option<String> {
    let text = crate::config::read_file_tail_utf8(path, max_bytes)?;
    let trimmed = text.trim();
    if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
}

fn render_seed_preparation_html(state: &HostSharedState) -> String {
    let cfg = state.host_config.read().unwrap().clone();
    let seed_ready = state.is_seed_ready();
    let seed_err = state.seed_error();
    let seed_guidance = seed_err.as_deref().map(seed_error_guidance);
    let solo_state = state.effective_solo_state(&cfg);
    let solo_starting = cfg.is_solo() && solo_state.as_str() == "starting";
    let solo_err = if cfg.is_solo() { solo_state.error() } else { None };
    let solo_guidance = solo_err.as_deref().map(solo_error_guidance);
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
    let host_log_tail = read_log_tail(&state.paths.host_log_path(), 4096);
    let solo_log_tail = read_log_tail(&state.paths.solo_im_log_path(), 4096);
    let saved_remote_workspaces: Vec<Value> = cfg
        .saved_workspaces
        .iter()
        .filter(|w| w.mode == WorkspaceMode::Remote)
        .map(|w| {
            json!({
                "label": w.label,
                "im_origin": w.im_origin,
            })
        })
        .collect();
    let init = json!({
        "retry": {"path": desktop_http::SEED_RETRY.path, "method": desktop_http::SEED_RETRY.method.as_str()},
        "soloRetry": {"path": desktop_http::SOLO_RETRY.path, "method": desktop_http::SOLO_RETRY.method.as_str()},
        "switchServer": {"path": desktop_http::SWITCH_SERVER.path, "method": desktop_http::SWITCH_SERVER.method.as_str()},
        "dismissPendingServer": {"path": desktop_http::DISMISS_PENDING_SERVER.path, "method": desktop_http::DISMISS_PENDING_SERVER.method.as_str()},
        "context": {"path": desktop_http::CONTEXT.path, "method": desktop_http::CONTEXT.method.as_str()},
        "contextEventName": desktop_http::WINDOW_CONTEXT,
        "seedReady": seed_ready,
        "seedError": seed_err,
        "seedErrorGuidance": seed_guidance,
        "workspaceMode": cfg.workspace_mode.as_str(),
        "soloStartupState": solo_state.as_str(),
        "soloStartupError": solo_err,
        "soloStartupPhase": solo_phase,
        "soloStartupElapsedMs": solo_elapsed_ms,
        "soloStartupTimeoutSecs": solo_im_health_timeout().as_secs(),
        "soloErrorGuidance": solo_guidance,
        "lastRemoteImOrigin": cfg.last_remote_im_origin,
        "officialImOrigin": crate::config::OFFICIAL_IM_ORIGIN,
        "savedRemoteWorkspaces": saved_remote_workspaces,
        "imOrigin": cfg.im_origin,
        "pendingServerSwitch": state.pending_server_switch.lock().unwrap().clone(),
        "deepLinkError": state.deep_link_error.lock().unwrap().clone(),
        "hostLogPath": state.paths.host_log_path().to_string_lossy(),
        "soloLogPath": state.paths.solo_im_log_path().to_string_lossy(),
        "hostLogTail": host_log_tail,
        "soloLogTail": solo_log_tail,
    });
    let template = r##"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Crewden Desktop</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; width: 100%; height: 100%; overflow: auto;
    background: #F6F5FA; color: #241C35;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif;
    display: flex; align-items: center; justify-content: center; padding: 20px;
  }
  .card {
    width: min(472px, 100%);
    background: #FFFFFF;
    border: 1px solid rgba(36, 28, 53, 0.08);
    border-radius: 22px;
    padding: 30px 28px 26px;
    box-shadow: 0 18px 44px -18px rgba(36, 28, 53, 0.14);
  }
  .brand { display: flex; align-items: center; gap: 12px; margin-bottom: 20px; }
  .mark {
    width: 44px; height: 44px; border-radius: 14px; background: #FFF0B5;
    display: grid; place-items: center; flex-shrink: 0;
  }
  .mark svg { width: 26px; height: 26px; }
  .brand-name { font-size: 16px; font-weight: 700; color: #6B43D8; letter-spacing: -0.2px; }
  h1 { margin: 0 0 8px; font-size: 21px; font-weight: 700; line-height: 1.3; }
  p { margin: 0; font-size: 13.5px; line-height: 1.55; color: #655D77; }
  .bar-track {
    margin-top: 22px; height: 7px; border-radius: 999px;
    background: #EEEAF8; overflow: hidden; position: relative;
  }
  .bar-fill {
    position: absolute; inset: 0 auto 0 0; width: 42%; border-radius: 999px;
    background: linear-gradient(90deg, #6B43D8, #8D68F0);
    animation: slide 1.35s ease-in-out infinite;
  }
  @keyframes slide {
    0% { transform: translateX(-85%); }
    100% { transform: translateX(260%); }
  }
  .startup-meta {
    display: none; margin-top: 10px; font-size: 12px; color: #7C7391;
    line-height: 1.45;
  }
  .error-box {
    display: none; margin-top: 18px; padding: 12px 14px; border-radius: 12px;
    background: #FEF2F2; border: 1px solid #FECACA; color: #991B1B; font-size: 12.5px; line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .log-path {
    margin-top: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px; color: #655D77; overflow-wrap: anywhere;
  }
  .log-detail {
    display: none; margin-top: 12px; padding: 10px 12px; border-radius: 10px;
    background: #1E192B; color: #EDE9F8; font-size: 11px; line-height: 1.45;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    max-height: 150px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;
  }
  .actions { display: none; margin-top: 16px; gap: 10px; flex-wrap: wrap; }
  button {
    border: 0; border-radius: 10px; padding: 9px 16px; font-size: 13px; font-weight: 600;
    background: #6B43D8; color: #FFFFFF; cursor: pointer;
  }
  button:hover { background: #5B35C5; }
  button:disabled { opacity: 0.6; cursor: default; }
  .btn-secondary {
    background: #F3EFFC; color: #5433B5; border: 1px solid rgba(107, 67, 216, 0.2);
  }
  .btn-secondary:hover { background: #EAE3FA; }
  .team-divider {
    margin-top: 22px; padding-top: 16px;
    border-top: 1px solid rgba(36, 28, 53, 0.08);
  }
  .team-row {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  }
  .team-hint { font-size: 12.5px; color: #655D77; }
  .team-form { display: none; margin-top: 12px; }
  .team-form label { display: block; font-size: 12px; font-weight: 600; color: #4B435C; margin-bottom: 6px; }
  .team-input-row { display: flex; gap: 8px; }
  .team-input-row input {
    flex: 1; min-width: 0; height: 36px; border-radius: 10px;
    border: 1px solid rgba(36, 28, 53, 0.16); padding: 0 12px; font-size: 13px; color: #241C35;
  }
  .team-input-row input:focus { outline: 2px solid rgba(107, 67, 216, 0.35); border-color: #6B43D8; }
  .team-err { display: none; margin-top: 8px; font-size: 12px; color: #B91C1C; }
  .dl-overlay {
    display: none; position: fixed; inset: 0; z-index: 40;
    background: rgba(24, 18, 38, 0.48); backdrop-filter: blur(2px);
    align-items: center; justify-content: center; padding: 20px;
  }
  .dl-overlay.open { display: flex; }
  .dl-card {
    width: min(460px, 100%); background: #FFFFFF;
    border: 1px solid rgba(36, 28, 53, 0.12); border-radius: 20px;
    padding: 24px 24px 22px; box-shadow: 0 24px 56px -18px rgba(24, 18, 38, 0.32);
  }
  .dl-chip {
    display: inline-block; padding: 3px 10px; border-radius: 999px;
    font-size: 11.5px; font-weight: 600; background: #F3EFFC; color: #5B35C5;
    margin-bottom: 10px;
  }
  .dl-chip.warn { background: #FEF3C7; color: #92400E; }
  .dl-card h2 { margin: 0 0 8px; font-size: 18px; font-weight: 700; color: #241C35; }
  .dl-compare {
    margin-top: 14px; padding: 12px 14px; border-radius: 12px;
    background: #F8F7FC; border: 1px solid rgba(36, 28, 53, 0.08);
    display: grid; gap: 10px;
  }
  .dl-compare-row span { display: block; font-size: 11.5px; color: #655D77; margin-bottom: 2px; }
  .dl-compare-row code {
    display: block; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px; color: #241C35; overflow-wrap: anywhere;
  }
  .dl-http-warn {
    display: none; margin-top: 12px; padding: 10px 12px; border-radius: 10px;
    background: #FFFBEB; border: 1px solid #FDE68A; color: #78350F;
    font-size: 12px; line-height: 1.5;
  }
  .dl-http-warn strong { display: block; margin-bottom: 2px; }
  .dl-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; flex-wrap: wrap; }
</style>
</head>
<body>
  <div class="dl-overlay" id="dl-overlay" data-testid="splash-deep-link-modal">
    <div class="dl-card" id="dl-card" role="dialog" aria-modal="true" aria-labelledby="dl-title">
      <span class="dl-chip" id="dl-chip">外部连接请求</span>
      <h2 id="dl-title">确认切换连接的 IM 服务？</h2>
      <p id="dl-desc"></p>
      <div class="dl-compare">
        <div class="dl-compare-row">
          <span id="dl-current-label">当前服务</span>
          <code id="dl-current-origin"></code>
        </div>
        <div class="dl-compare-row" id="dl-target-row">
          <span>目标服务</span>
          <code id="dl-target-origin"></code>
        </div>
      </div>
      <div class="dl-http-warn" id="dl-http-warn" role="alert">
        <strong>未加密的内网 HTTP 连接</strong>
        <span>目标地址未使用 HTTPS 加密，仅建议在受信任的内网局域网环境连接，请勿在公共网络下输入账号密码或密钥。</span>
      </div>
      <div class="team-err" id="dl-action-err" role="alert"></div>
      <div class="dl-actions">
        <button type="button" class="btn-secondary" id="dl-dismiss-btn">保留原服务</button>
        <button type="button" id="dl-confirm-btn">确认切换</button>
      </div>
    </div>
  </div>
  <main class="card">
    <div class="brand">
      <div class="mark" aria-hidden="true">
        <svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
          <g transform="translate(51 49) rotate(-9) translate(-50 -50)">
            <path fill="#6B43D8" d="M 33,12 H 67 C 82.5,12 91,20.5 91,36 V 52 C 91,67.5 82.5,76 67,76 H 44 L 23.5,90.5 C 20.6,92.5 17,90.4 17,86.9 V 73.2 C 11.2,68.8 9,61.5 9,52 V 36 C 9,20.5 17.5,12 33,12 Z"/>
            <rect x="32.5" y="33" width="12" height="19" rx="6" fill="#FFF0B5"/>
            <path d="M 55.5,44.5 Q 63,34.5 70.5,44.5" fill="none" stroke="#FFF0B5" stroke-width="8.5" stroke-linecap="round"/>
          </g>
        </svg>
      </div>
      <span class="brand-name">crewden desktop</span>
    </div>
    <h1 id="heading">正在准备运行环境…</h1>
    <p id="desc">首次启动正在解压内置运行环境，无需打开命令行，准备完成后将自动进入工作台。</p>
    <div class="bar-track" id="progress"><div class="bar-fill"></div></div>
    <div class="startup-meta" id="startup-meta" data-testid="solo-startup-meta"></div>
    <div class="error-box" id="error-box">
      <div id="error-text"></div>
      <div class="log-path" id="log-path"></div>
    </div>
    <div class="actions" id="actions">
      <button type="button" id="retry-btn">重试</button>
      <button type="button" class="btn-secondary" id="view-log-btn">查看本机日志</button>
    </div>
    <pre class="log-detail" id="log-detail"></pre>
    <div class="team-divider">
      <div class="team-row">
        <span class="team-hint" id="team-status-hint">已有团队账号？</span>
        <button type="button" class="btn-secondary" id="team-toggle-btn" data-testid="prep-connect-team-btn">加入团队</button>
      </div>
      <div id="saved-teams-list" style="display:none; margin-top:10px; gap:8px; flex-wrap:wrap;"></div>
      <form class="team-form" id="team-form" data-testid="prep-connect-team-form">
        <label for="team-origin-input">团队地址</label>
        <div class="team-input-row">
          <input id="team-origin-input" type="url" autocomplete="url" />
          <button type="submit" id="team-submit-btn">前往登录</button>
        </div>
        <div class="team-err" id="team-err"></div>
      </form>
    </div>
  </main>
<script>
  const INIT = __CREWDEN_SEED_INIT__;
  let latestState = { ...INIT };
  let currentMode = INIT.workspaceMode || "solo";
  let retryTarget = "seed";
  let dlBusy = false;
  let ctxSeq = 0;
  let dlModalKey = "";
  let pendingPostSeedRoute = null;

  function buildPostSwitchRoute(pending) {
    const pairCode = pending && typeof pending.pairing_code === "string"
      ? pending.pairing_code.trim()
      : "";
    if (pairCode) {
      const pairKind = (pending && pending.pairing_kind) || "node";
      return "/pair?kind=" + encodeURIComponent(pairKind) + "#code=" + encodeURIComponent(pairCode);
    }
    return "/login";
  }

  function renderDeepLinkModal() {
    const overlay = document.getElementById("dl-overlay");
    const card = document.getElementById("dl-card");
    const chip = document.getElementById("dl-chip");
    const title = document.getElementById("dl-title");
    const desc = document.getElementById("dl-desc");
    const currentLabel = document.getElementById("dl-current-label");
    const currentOriginEl = document.getElementById("dl-current-origin");
    const targetRow = document.getElementById("dl-target-row");
    const targetOriginEl = document.getElementById("dl-target-origin");
    const httpWarn = document.getElementById("dl-http-warn");
    const actionErr = document.getElementById("dl-action-err");
    const dismissBtn = document.getElementById("dl-dismiss-btn");
    const confirmBtn = document.getElementById("dl-confirm-btn");

    const dlError = latestState.deepLinkError || null;
    const pending = latestState.pendingServerSwitch || null;
    const nextModalKey = dlError
      ? ("err:" + dlError)
      : (pending && pending.target_origin
        ? ("sw:" + pending.target_origin + "|" + (pending.pairing_code || "") + "|" + (pending.pairing_kind || ""))
        : "");
    const modalChanged = nextModalKey !== dlModalKey;
    const modalOpened = modalChanged && nextModalKey !== "";
    if (modalChanged) {
      dlModalKey = nextModalKey;
      actionErr.textContent = "";
      actionErr.style.display = "none";
    }
    const currentDisplay = currentMode === "solo"
      ? "本机团队"
      : (latestState.imOrigin || "");

    if (dlError) {
      overlay.classList.add("open");
      card.setAttribute("role", "alertdialog");
      chip.textContent = dlError.includes("明文") ? "安全保护已拦截" : "连接请求无效";
      chip.className = "dl-chip warn";
      title.textContent = dlError.includes("明文")
        ? "已拦截不安全的明文连接请求"
        : "无法识别的服务连接请求";
      desc.textContent = dlError;
      currentLabel.textContent = "当前保持连接的服务";
      currentOriginEl.textContent = currentDisplay;
      targetRow.style.display = "none";
      httpWarn.style.display = "none";
      dismissBtn.textContent = "我知道了";
      dismissBtn.className = "";
      dismissBtn.disabled = dlBusy;
      confirmBtn.style.display = "none";
      if (modalOpened && typeof dismissBtn.focus === "function") dismissBtn.focus();
      return;
    }

    if (pending && pending.target_origin) {
      overlay.classList.add("open");
      card.setAttribute("role", "dialog");
      chip.textContent = "外部连接请求";
      chip.className = "dl-chip";
      const isPair = Boolean(pending.pairing_code && String(pending.pairing_code).trim());
      title.textContent = isPair
        ? "确认连接此本机团队并绑定本机节点？"
        : "确认切换连接的 IM 服务？";
      let bodyText = isPair
        ? "确认后将使用一次性配对码免密登录目标空间，并自动将这台机器作为执行节点绑定上线；当前工作区的本机数据仍会独立保留。"
        : "检测到来自浏览器的服务切换请求。切换后将进入新服务的登录页，原服务的本机配置仍会独立保留。";
      if (!latestState.seedReady) {
        bodyText += " 运行环境准备完成后将自动前往目标团队。";
      }
      desc.textContent = bodyText;
      currentLabel.textContent = "当前服务";
      currentOriginEl.textContent = currentDisplay;
      targetRow.style.display = "block";
      targetOriginEl.textContent = pending.target_origin;
      httpWarn.style.display = pending.is_cleartext_http ? "block" : "none";
      dismissBtn.textContent = "保留原服务";
      dismissBtn.className = "btn-secondary";
      dismissBtn.disabled = dlBusy;
      confirmBtn.style.display = "inline-block";
      confirmBtn.disabled = dlBusy;
      confirmBtn.textContent = dlBusy ? "正在切换…" : "确认切换";
      if (modalOpened && typeof dismissBtn.focus === "function") dismissBtn.focus();
      return;
    }

    overlay.classList.remove("open");
  }

  function formatLogDetail(state) {
    const parts = [];
    if (state.soloLogPath) {
      parts.push("[Solo IM 日志] " + state.soloLogPath + (state.soloLogTail ? "\n" + state.soloLogTail : ""));
    }
    if (state.hostLogPath) {
      parts.push("[Desktop 宿主日志] " + state.hostLogPath + (state.hostLogTail ? "\n" + state.hostLogTail : ""));
    }
    return parts.join("\n\n") || "暂无更多日志输出";
  }

  function soloGuidanceFor(err) {
    if (!err) return "";
    if (err.includes("空间不足") || /no space|enospc|disk full/i.test(err)) {
      return "本机磁盘可用空间不足，释放空间后点击「重试启动」即可继续。";
    }
    if (err.includes("权限") || err.includes("只读") || /permission|access is denied|eacces|eperm|readonly/i.test(err)) {
      return "本机数据目录无写入权限或文件被占用，请检查目录权限后点击「重试启动」，或直接加入团队。";
    }
    return "本机工作区启动遇到异常，请根据下方原因与日志排查后点击「重试启动」，或直接加入团队。";
  }

  let soloStartingSince = null;
  let pollTimer = null;

  function isTerminalFailureState() {
    return (!latestState.seedReady && Boolean(latestState.seedError))
      || (currentMode === "solo" && latestState.soloStartupState === "failed");
  }

  function stopPolling() {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function syncPolling() {
    if (isTerminalFailureState()) {
      stopPolling();
    } else if (pollTimer === null) {
      pollTimer = setInterval(() => { void refreshContext(); }, 600);
    }
  }

  function formatElapsedZh(elapsedMs) {
    const totalSecs = Math.max(0, Math.floor(elapsedMs / 1000));
    if (totalSecs < 60) return totalSecs + " 秒";
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return secs === 0 ? (mins + " 分钟") : (mins + " 分 " + secs + " 秒");
  }

  function formatTimeoutZh(timeoutSecs) {
    const secs = typeof timeoutSecs === "number" && timeoutSecs > 0 ? timeoutSecs : 180;
    return secs >= 60 && secs % 60 === 0 ? ((secs / 60) + " 分钟") : (secs + " 秒");
  }

  function soloPhaseLabel(phase) {
    switch (phase) {
      case "preparing_runtime": return "准备运行环境与数据目录";
      case "launching_im": return "启动本机工作区服务";
      case "waiting_im_ready": return "等待本机工作区服务就绪";
      case "connecting_node": return "连接本机助手节点";
      default: return "初始化本机工作区";
    }
  }

  function soloPhaseHeading(phase) {
    switch (phase) {
      case "preparing_runtime": return "正在准备本机运行环境…";
      case "launching_im": return "正在启动本机工作区服务…";
      case "waiting_im_ready": return "正在等待本机工作区服务就绪…";
      case "connecting_node": return "正在连接本机助手节点…";
      default: return "正在启动本机团队…";
    }
  }

  function soloStartingCopy(elapsedMs, phase, timeoutSecs) {
    const meta = "当前阶段：" + soloPhaseLabel(phase) + " · 已等待 " + formatElapsedZh(elapsedMs);
    if (elapsedMs >= 30000) {
      const cap = formatTimeoutZh(timeoutSecs);
      return {
        heading: "本机团队仍在初始化中…",
        desc: "首次启动或杀毒软件扫描可能耗时较长，服务仍在正常初始化中，请耐心稍候（最多等待 " + cap + "）；也可以查看日志或重试。",
        meta,
        showSecondaryActions: true
      };
    }
    return {
      heading: soloPhaseHeading(phase),
      desc: "正在准备这台电脑上的本机团队，完成后将自动进入引导。",
      meta,
      showSecondaryActions: false
    };
  }

  function applyState(state) {
    latestState = {
      ...latestState,
      ...state,
      hostLogPath: state.hostLogPath || latestState.hostLogPath || INIT.hostLogPath,
      soloLogPath: state.soloLogPath || latestState.soloLogPath || INIT.soloLogPath,
      hostLogTail: state.hostLogTail !== undefined && state.hostLogTail !== null
        ? state.hostLogTail
        : latestState.hostLogTail,
      soloLogTail: state.soloLogTail !== undefined && state.soloLogTail !== null
        ? state.soloLogTail
        : latestState.soloLogTail,
      pendingServerSwitch: dlBusy
        ? latestState.pendingServerSwitch
        : (state.pendingServerSwitch !== undefined ? state.pendingServerSwitch : latestState.pendingServerSwitch),
      deepLinkError: dlBusy
        ? latestState.deepLinkError
        : (state.deepLinkError !== undefined ? state.deepLinkError : latestState.deepLinkError)
    };
    currentMode = latestState.workspaceMode || "solo";
    renderDeepLinkModal();
    const hasFailure = (!latestState.seedReady && Boolean(latestState.seedError))
      || (currentMode === "solo" && latestState.soloStartupState === "failed");
    syncPolling();
    const progress = document.getElementById("progress");
    const startupMeta = document.getElementById("startup-meta");
    const errBox = document.getElementById("error-box");
    const actions = document.getElementById("actions");
    const logDetail = document.getElementById("log-detail");
    const retryBtn = document.getElementById("retry-btn");
    const heading = document.getElementById("heading");
    const desc = document.getElementById("desc");
    const hint = document.getElementById("team-status-hint");

    if (currentMode === "remote") {
      hint.textContent = "目标团队地址：" + (latestState.imOrigin || "");
    } else {
      hint.textContent = "已有团队账号？";
    }

    if (!latestState.seedReady) {
      soloStartingSince = null;
      if (startupMeta) startupMeta.style.display = "none";
      if (logDetail) {
        if (!hasFailure) logDetail.style.display = "none";
        else if (logDetail.style.display === "block") logDetail.textContent = formatLogDetail(latestState);
      }
      if (latestState.seedError) {
        retryTarget = "seed";
        heading.textContent = "运行环境初始化未完成";
        desc.textContent = latestState.seedErrorGuidance || "初始化过程中遇到异常，请根据下方错误说明排查后点击重试。";
        retryBtn.className = "";
        retryBtn.textContent = "重试初始化";
        progress.style.display = "none";
        errBox.style.display = "block";
        actions.style.display = "flex";
        document.getElementById("error-text").textContent = latestState.seedError;
        document.getElementById("log-path").textContent = "日志文件：" + (latestState.hostLogPath || "");
      } else {
        heading.textContent = "正在准备运行环境…";
        desc.textContent = currentMode === "remote"
          ? "正在完成首次运行环境解压，完成后将自动前往团队服务器登录页。"
          : "首次启动正在准备内置运行环境，无需打开命令行，完成后将自动进入本机工作区。";
        progress.style.display = "block";
        errBox.style.display = "none";
        actions.style.display = "none";
      }
      return;
    }

    if (currentMode === "solo" && latestState.soloStartupState === "failed") {
      soloStartingSince = null;
      retryTarget = "solo";
      if (startupMeta) startupMeta.style.display = "none";
      if (logDetail && logDetail.style.display === "block") {
        logDetail.textContent = formatLogDetail(latestState);
      }
      heading.textContent = "本机工作区未能启动";
      desc.textContent = state.soloErrorGuidance || soloGuidanceFor(latestState.soloStartupError);
      retryBtn.className = "";
      retryBtn.textContent = "重试启动";
      progress.style.display = "none";
      errBox.style.display = "block";
      actions.style.display = "flex";
      document.getElementById("error-text").textContent = latestState.soloStartupError || "本机工作区服务启动失败";
      const logs = [latestState.soloLogPath, latestState.hostLogPath].filter(Boolean).join(" / ");
      document.getElementById("log-path").textContent = "本机日志：" + logs;
    } else {
      let showSecondaryActions = false;
      if (currentMode === "solo") {
        if (soloStartingSince === null) soloStartingSince = Date.now();
        const backendElapsed = typeof latestState.soloStartupElapsedMs === "number"
          ? Math.max(0, latestState.soloStartupElapsedMs)
          : 0;
        const elapsedMs = Math.max(backendElapsed, Date.now() - soloStartingSince);
        const copy = soloStartingCopy(elapsedMs, latestState.soloStartupPhase, latestState.soloStartupTimeoutSecs);
        heading.textContent = copy.heading;
        desc.textContent = copy.desc;
        if (startupMeta) {
          startupMeta.textContent = copy.meta;
          startupMeta.style.display = "block";
        }
        showSecondaryActions = copy.showSecondaryActions;
      } else {
        soloStartingSince = null;
        if (startupMeta) startupMeta.style.display = "none";
        heading.textContent = "正在启动本机团队…";
        desc.textContent = "正在准备这台电脑上的本机团队，完成后将自动进入引导。";
      }
      progress.style.display = "block";
      errBox.style.display = "none";
      if (showSecondaryActions) {
        retryTarget = "solo";
        retryBtn.className = "btn-secondary";
        retryBtn.textContent = "重试";
        actions.style.display = "flex";
        if (logDetail && logDetail.style.display === "block") {
          logDetail.textContent = formatLogDetail(latestState);
        }
      } else {
        actions.style.display = "none";
        if (logDetail) logDetail.style.display = "none";
      }
    }
  }

  applyState(INIT);
  const teamInput = document.getElementById("team-origin-input");
  teamInput.placeholder = INIT.officialImOrigin;
  teamInput.value = INIT.lastRemoteImOrigin || INIT.officialImOrigin;

  async function switchToRemoteOrigin(url) {
    const errEl = document.getElementById("team-err");
    errEl.style.display = "none";
    try {
      const res = await fetch(INIT.switchServer.path, {
        method: INIT.switchServer.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "remote", im_origin: url })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        errEl.textContent = data.detail || "服务器地址无效，请检查后重试";
        errEl.style.display = "block";
        return;
      }
      if (data.seed_ready) {
        window.location.replace("/login");
        return;
      }
      ctxSeq += 1;
      pendingPostSeedRoute = "/login";
      document.getElementById("team-form").style.display = "none";
      applyState({
        seedReady: Boolean(data.seed_ready),
        seedError: data.seed_error,
        seedErrorGuidance: data.seed_error_guidance,
        workspaceMode: data.workspace_mode,
        soloStartupState: data.solo_startup_state,
        soloStartupError: data.solo_startup_error,
        soloStartupPhase: data.solo_startup_phase ?? null,
        soloStartupElapsedMs: data.solo_startup_elapsed_ms ?? null,
        soloStartupTimeoutSecs: data.solo_startup_timeout_secs ?? latestState.soloStartupTimeoutSecs,
        imOrigin: data.im_origin,
        pendingServerSwitch: null,
        deepLinkError: null,
        hostLogPath: data.host_log_path,
        soloLogPath: INIT.soloLogPath,
        hostLogTail: data.host_log_tail,
        soloLogTail: data.solo_log_tail
      });
    } catch {
      errEl.textContent = "连接切换失败，请稍后重试";
      errEl.style.display = "block";
    }
  }

  if (Array.isArray(INIT.savedRemoteWorkspaces) && INIT.savedRemoteWorkspaces.length > 0) {
    const savedList = document.getElementById("saved-teams-list");
    savedList.style.display = "flex";
    INIT.savedRemoteWorkspaces.forEach((ws) => {
      if (!ws || !ws.im_origin) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-secondary";
      btn.textContent = "切换到 " + (ws.label || ws.im_origin);
      btn.addEventListener("click", () => { void switchToRemoteOrigin(ws.im_origin); });
      savedList.appendChild(btn);
    });
  }

  document.getElementById("team-toggle-btn").addEventListener("click", () => {
    const form = document.getElementById("team-form");
    const open = form.style.display === "block";
    form.style.display = open ? "none" : "block";
    if (!open) teamInput.focus();
  });

  document.getElementById("team-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const errEl = document.getElementById("team-err");
    const submitBtn = document.getElementById("team-submit-btn");
    const url = (teamInput.value || "").trim();
    if (!url) {
      errEl.textContent = "请输入团队地址";
      errEl.style.display = "block";
      return;
    }
    errEl.style.display = "none";
    submitBtn.disabled = true;
    try {
      const res = await fetch(INIT.switchServer.path, {
        method: INIT.switchServer.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "remote", im_origin: url })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        errEl.textContent = data.detail || "服务器地址无效，请检查后重试";
        errEl.style.display = "block";
        return;
      }
      if (data.seed_ready) {
        window.location.replace("/login");
        return;
      }
      ctxSeq += 1;
      pendingPostSeedRoute = "/login";
      document.getElementById("team-form").style.display = "none";
      applyState({
        seedReady: Boolean(data.seed_ready),
        seedError: data.seed_error,
        seedErrorGuidance: data.seed_error_guidance,
        workspaceMode: data.workspace_mode,
        soloStartupState: data.solo_startup_state,
        soloStartupError: data.solo_startup_error,
        soloStartupPhase: data.solo_startup_phase ?? null,
        soloStartupElapsedMs: data.solo_startup_elapsed_ms ?? null,
        soloStartupTimeoutSecs: data.solo_startup_timeout_secs ?? latestState.soloStartupTimeoutSecs,
        imOrigin: data.im_origin,
        pendingServerSwitch: null,
        deepLinkError: null,
        hostLogPath: data.host_log_path,
        soloLogPath: INIT.soloLogPath,
        hostLogTail: data.host_log_tail,
        soloLogTail: data.solo_log_tail
      });
    } catch {
      errEl.textContent = "连接切换失败，请稍后重试";
      errEl.style.display = "block";
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById("view-log-btn").addEventListener("click", () => {
    const box = document.getElementById("log-detail");
    const open = box.style.display === "block";
    if (open) {
      box.style.display = "none";
      return;
    }
    box.textContent = formatLogDetail(latestState);
    box.style.display = "block";
  });

  document.getElementById("retry-btn").addEventListener("click", async () => {
    const ep = retryTarget === "solo" ? INIT.soloRetry : INIT.retry;
    ctxSeq += 1;
    soloStartingSince = retryTarget === "solo" ? Date.now() : null;
    applyState({
      ...latestState,
      seedReady: retryTarget === "solo",
      seedError: null,
      seedErrorGuidance: null,
      soloStartupState: "starting",
      soloStartupError: null,
      soloStartupPhase: retryTarget === "solo" ? "preparing_runtime" : null,
      soloStartupElapsedMs: retryTarget === "solo" ? 0 : null,
      soloErrorGuidance: null,
      workspaceMode: currentMode
    });
    const seq = ctxSeq;
    try {
      const res = await fetch(ep.path, { method: ep.method });
      if (!res.ok || seq !== ctxSeq) return;
      const ctx = await res.json().catch(() => null);
      if (!ctx || seq !== ctxSeq) return;
      applyState({
        seedReady: Boolean(ctx.seed_ready),
        seedError: ctx.seed_error,
        seedErrorGuidance: ctx.seed_error_guidance,
        workspaceMode: ctx.workspace_mode,
        soloStartupState: ctx.solo_startup_state,
        soloStartupError: ctx.solo_startup_error,
        soloStartupPhase: ctx.solo_startup_phase ?? null,
        soloStartupElapsedMs: ctx.solo_startup_elapsed_ms ?? null,
        soloStartupTimeoutSecs: ctx.solo_startup_timeout_secs ?? latestState.soloStartupTimeoutSecs,
        imOrigin: ctx.im_origin,
        pendingServerSwitch: ctx.pending_server_switch ?? null,
        deepLinkError: ctx.deep_link_error ?? null,
        hostLogPath: ctx.host_log_path,
        soloLogPath: INIT.soloLogPath,
        hostLogTail: ctx.host_log_tail,
        soloLogTail: ctx.solo_log_tail
      });
    } catch {}
  });

  async function dismissDeepLinkModal() {
    if (dlBusy) return;
    dlBusy = true;
    ctxSeq += 1;
    const errEl = document.getElementById("dl-action-err");
    errEl.style.display = "none";
    renderDeepLinkModal();
    try {
      await fetch(INIT.dismissPendingServer.path, { method: INIT.dismissPendingServer.method });
    } catch {
      // Clear local modal state even if host restarted.
    } finally {
      ctxSeq += 1;
      dlBusy = false;
      applyState({ pendingServerSwitch: null, deepLinkError: null });
    }
  }

  document.getElementById("dl-dismiss-btn").addEventListener("click", () => {
    void dismissDeepLinkModal();
  });

  window.addEventListener("keydown", (ev) => {
    if (!ev || ev.key !== "Escape" || dlBusy) return;
    if (latestState.deepLinkError || (latestState.pendingServerSwitch && latestState.pendingServerSwitch.target_origin)) {
      if (typeof ev.preventDefault === "function") ev.preventDefault();
      void dismissDeepLinkModal();
    }
  });

  document.getElementById("dl-confirm-btn").addEventListener("click", async () => {
    const pending = latestState.pendingServerSwitch;
    if (dlBusy || !pending || !pending.target_origin) return;
    dlBusy = true;
    ctxSeq += 1;
    const errEl = document.getElementById("dl-action-err");
    errEl.style.display = "none";
    renderDeepLinkModal();
    const nextRoute = buildPostSwitchRoute(pending);
    try {
      const res = await fetch(INIT.switchServer.path, {
        method: INIT.switchServer.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "remote", im_origin: pending.target_origin })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        ctxSeq += 1;
        dlBusy = false;
        errEl.textContent = data.detail || "切换服务失败，请稍后重试";
        errEl.style.display = "block";
        renderDeepLinkModal();
        return;
      }
      if (data.seed_ready) {
        window.location.replace(nextRoute);
        return;
      }
      ctxSeq += 1;
      pendingPostSeedRoute = nextRoute;
      dlBusy = false;
      applyState({
        seedReady: Boolean(data.seed_ready),
        seedError: data.seed_error,
        seedErrorGuidance: data.seed_error_guidance,
        workspaceMode: data.workspace_mode,
        soloStartupState: data.solo_startup_state,
        soloStartupError: data.solo_startup_error,
        soloStartupPhase: data.solo_startup_phase ?? null,
        soloStartupElapsedMs: data.solo_startup_elapsed_ms ?? null,
        soloStartupTimeoutSecs: data.solo_startup_timeout_secs ?? latestState.soloStartupTimeoutSecs,
        imOrigin: data.im_origin,
        pendingServerSwitch: null,
        deepLinkError: null,
        hostLogPath: data.host_log_path,
        soloLogPath: INIT.soloLogPath,
        hostLogTail: data.host_log_tail,
        soloLogTail: data.solo_log_tail
      });
    } catch {
      ctxSeq += 1;
      dlBusy = false;
      errEl.textContent = "连接切换失败，请稍后重试";
      errEl.style.display = "block";
      renderDeepLinkModal();
    }
  });

  async function refreshContext() {
    if (dlBusy) return;
    const seq = ctxSeq;
    try {
      const res = await fetch(INIT.context.path, { method: INIT.context.method, cache: "no-store" });
      if (!res.ok || dlBusy || seq !== ctxSeq) return;
      const ctx = await res.json();
      if (dlBusy || seq !== ctxSeq) return;
      if (ctx.seed_ready && (ctx.workspace_mode !== "solo" || ctx.solo_startup_state === "ready")) {
        if (pendingPostSeedRoute) {
          window.location.replace(pendingPostSeedRoute);
        } else if (ctx.workspace_mode === "remote" && INIT.workspaceMode === "solo") {
          window.location.replace("/login");
        } else {
          window.location.reload();
        }
        return;
      }
      applyState({
        seedReady: Boolean(ctx.seed_ready),
        seedError: ctx.seed_error,
        seedErrorGuidance: ctx.seed_error_guidance,
        workspaceMode: ctx.workspace_mode,
        soloStartupState: ctx.solo_startup_state,
        soloStartupError: ctx.solo_startup_error,
        soloStartupPhase: ctx.solo_startup_phase ?? null,
        soloStartupElapsedMs: ctx.solo_startup_elapsed_ms ?? null,
        soloStartupTimeoutSecs: ctx.solo_startup_timeout_secs ?? latestState.soloStartupTimeoutSecs,
        imOrigin: ctx.im_origin,
        pendingServerSwitch: ctx.pending_server_switch ?? null,
        deepLinkError: ctx.deep_link_error ?? null,
        hostLogPath: ctx.host_log_path,
        soloLogPath: INIT.soloLogPath,
        hostLogTail: ctx.host_log_tail,
        soloLogTail: ctx.solo_log_tail
      });
    } catch {}
  }

  if (INIT.contextEventName) {
    window.addEventListener(INIT.contextEventName, () => { void refreshContext(); });
  }
  window.addEventListener("focus", () => { void refreshContext(); });
  syncPolling();
</script>
</body>
</html>"##;
    template.replace("__CREWDEN_SEED_INIT__", &escape_inline_script_json(&init))
}

fn is_dev_source_bundle(bundle: &ActiveBundlePaths) -> bool {
    bundle.version == "source" && bundle.sha256.is_none()
}

fn normalize_rel_key(rel: &Path) -> String {
    let mut parts = Vec::new();
    for comp in rel.components() {
        if let Component::Normal(seg) = comp {
            parts.push(seg.to_string_lossy().into_owned());
        }
    }
    parts.join("/")
}

fn is_immutable_asset_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "js" | "mjs"
            | "css"
            | "woff2"
            | "woff"
            | "ttf"
            | "otf"
            | "svg"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "gif"
            | "avif"
            | "ico"
            | "wasm"
    )
}

fn has_ascii_upper_or_digit(bytes: &[u8]) -> bool {
    bytes.iter().any(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

fn is_vite_content_hashed_filename(file_name: &str) -> bool {
    let Some((stem, ext)) = file_name.rsplit_once('.') else {
        return false;
    };
    if stem.is_empty() || !is_immutable_asset_extension(ext) {
        return false;
    }
    let stem_bytes = stem.as_bytes();
    // Vite/Rollup and esbuild emit `<name>-<8 base64url chars>.<ext>`. The 8-char hash
    // may contain `-` (e.g. `book-heart--pZXOps_.js`) and may have no digits, so require
    // an exact 8-char suffix containing at least one ASCII uppercase letter or digit.
    // Hand-named unhashed assets must stay outside `public/assets/`.
    if stem_bytes.len() >= 10 && stem_bytes[stem_bytes.len() - 9] == b'-' {
        let hash = &stem_bytes[stem_bytes.len() - 8..];
        let all_hash_chars = hash
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-');
        if all_hash_chars && has_ascii_upper_or_digit(hash) {
            return true;
        }
    }
    false
}

fn cache_control_for_frontend_asset(rel_key: &str, is_dev_source: bool) -> &'static str {
    if is_dev_source {
        return CACHE_CONTROL_NO_STORE;
    }
    if let Some(file_name) = rel_key.strip_prefix("assets/") {
        if !file_name.contains('/') && is_vite_content_hashed_filename(file_name) {
            return CACHE_CONTROL_IMMUTABLE_ASSET;
        }
    }
    CACHE_CONTROL_NO_STORE
}

fn cache_control_for_trajectory_asset(rel_key: &str, is_dev_source: bool) -> &'static str {
    if is_dev_source || rel_key.contains('/') {
        return CACHE_CONTROL_NO_STORE;
    }
    if is_vite_content_hashed_filename(rel_key) {
        return CACHE_CONTROL_IMMUTABLE_ASSET;
    }
    CACHE_CONTROL_NO_STORE
}

fn read_and_cache_static_file(
    state: &HostSharedState,
    bundle_key: &StaticAssetBundleKey,
    scope: &'static str,
    rel_key: &str,
    full_path: &Path,
) -> Option<Bytes> {
    if rel_key.is_empty() {
        return None;
    }
    let cache_key = StaticAssetCacheKey {
        bundle: bundle_key.clone(),
        scope,
        rel_key: rel_key.to_string(),
    };
    let bytes = Bytes::from(fs::read(full_path).ok()?);
    state
        .static_asset_cache
        .lock()
        .unwrap()
        .insert(cache_key, bytes.clone(), None);
    Some(bytes)
}

fn read_static_file_cached(
    state: &HostSharedState,
    bundle_key: &StaticAssetBundleKey,
    scope: &'static str,
    rel_key: &str,
    full_path: &Path,
    is_dev_source: bool,
) -> Option<Bytes> {
    if rel_key.is_empty() {
        return None;
    }
    let cache_key = StaticAssetCacheKey {
        bundle: bundle_key.clone(),
        scope,
        rel_key: rel_key.to_string(),
    };
    if !is_dev_source {
        if let Some(hit) = state.static_asset_cache.lock().unwrap().get(&cache_key, None) {
            return Some(hit);
        }
        return read_and_cache_static_file(state, bundle_key, scope, rel_key, full_path);
    }

    // Dev/source bundles may rebuild in place; validate mtime/len/inode on every hit
    // and skip caching when mtime is unavailable or changed mid-read.
    let Some(sig_before) = file_meta_signature(full_path) else {
        state.static_asset_cache.lock().unwrap().remove(&cache_key);
        return None;
    };
    if sig_before.modified.is_some() {
        if let Some(hit) = state
            .static_asset_cache
            .lock()
            .unwrap()
            .get(&cache_key, Some(&sig_before))
        {
            return Some(hit);
        }
    }
    let Ok(raw) = fs::read(full_path) else {
        state.static_asset_cache.lock().unwrap().remove(&cache_key);
        return None;
    };
    let bytes = Bytes::from(raw);
    let sig_after = file_meta_signature(full_path);
    if sig_before.modified.is_some() && sig_after.as_ref() == Some(&sig_before) {
        state
            .static_asset_cache
            .lock()
            .unwrap()
            .insert(cache_key, bytes.clone(), Some(sig_before));
    } else {
        state.static_asset_cache.lock().unwrap().remove(&cache_key);
    }
    Some(bytes)
}

enum StaticOrSpaOutcome {
    BundleUnavailable,
    BadRequest,
    NotFound(&'static str),
    TrajectoryFile {
        bytes: Bytes,
        mime: &'static str,
        cache_control: &'static str,
    },
    StaticAsset {
        bytes: Bytes,
        mime: &'static str,
        is_artifact_sandbox: bool,
        cache_control: &'static str,
    },
    SpaIndex {
        injected: String,
        sha256: Option<String>,
        needs_boot_timer: bool,
    },
}

fn read_spa_index_utf8_cached(
    state: &HostSharedState,
    bundle_key: &StaticAssetBundleKey,
    index_path: &Path,
    is_dev_source: bool,
) -> Option<Bytes> {
    let bytes = read_static_file_cached(
        state,
        bundle_key,
        "frontend",
        "index.html",
        index_path,
        is_dev_source,
    )?;
    if std::str::from_utf8(&bytes).is_err() {
        let key = StaticAssetCacheKey {
            bundle: bundle_key.clone(),
            scope: "frontend",
            rel_key: "index.html".to_string(),
        };
        state.static_asset_cache.lock().unwrap().remove(&key);
        return None;
    }
    Some(bytes)
}

fn resolve_and_read_static_or_spa_blocking(
    state: &HostSharedState,
    cfg: &PersistedHostConfig,
    storage_key: &str,
    req_path: &str,
) -> StaticOrSpaOutcome {
    let Ok(mut bundle) = state.resolve_cached_ui_bundle(storage_key) else {
        return StaticOrSpaOutcome::BundleUnavailable;
    };
    let mut bundle_key = StaticAssetBundleKey::from_bundle(&bundle);
    let mut is_dev_source = is_dev_source_bundle(&bundle);

    // Serve isolated `/trajectory/*` viewer bundle without injecting main-window globals
    if req_path == "/trajectory" || req_path.starts_with("/trajectory/") {
        let sub = req_path.strip_prefix("/trajectory").unwrap_or("").trim_start_matches('/');
        let rel = if sub.is_empty() {
            PathBuf::from("index.html")
        } else {
            let Some(clean) = sanitize_rel_path(sub) else {
                return StaticOrSpaOutcome::BadRequest;
            };
            clean
        };
        let rel_key = normalize_rel_key(&rel);
        let can_fast_hit = !is_dev_source
            && !rel_key.is_empty()
            && !sub.ends_with('/')
            && rel.extension().is_some();
        if can_fast_hit {
            if let Some(bytes) = state.get_cached_static_bytes(&bundle_key, "trajectory", &rel_key) {
                return StaticOrSpaOutcome::TrajectoryFile {
                    bytes,
                    mime: mime_for_path(&rel),
                    cache_control: cache_control_for_trajectory_asset(&rel_key, false),
                };
            }
        }
        let target = bundle.ui_trajectory.join(&rel);
        let (file_to_read, resolved_rel_key, resolved_rel_path, already_missed) = if target.is_file() {
            (target, rel_key, rel, can_fast_hit)
        } else {
            (
                bundle.ui_trajectory.join("index.html"),
                "index.html".to_string(),
                PathBuf::from("index.html"),
                false,
            )
        };
        let bytes = if already_missed {
            read_and_cache_static_file(state, &bundle_key, "trajectory", &resolved_rel_key, &file_to_read)
        } else {
            read_static_file_cached(
                state,
                &bundle_key,
                "trajectory",
                &resolved_rel_key,
                &file_to_read,
                is_dev_source,
            )
        };
        if let Some(bytes) = bytes {
            return StaticOrSpaOutcome::TrajectoryFile {
                bytes,
                mime: mime_for_path(&resolved_rel_path),
                cache_control: cache_control_for_trajectory_asset(&resolved_rel_key, is_dev_source),
            };
        }
        return StaticOrSpaOutcome::NotFound("");
    }

    if let Some(rel) = sanitize_rel_path(req_path) {
        if !rel.as_os_str().is_empty() {
            let is_index_html = rel.file_name().and_then(|n| n.to_str()) == Some("index.html");
            if !is_index_html {
                let rel_key = normalize_rel_key(&rel);
                let can_fast_hit = !is_dev_source
                    && !rel_key.is_empty()
                    && !req_path.ends_with('/')
                    && rel.extension().is_some();
                if can_fast_hit {
                    if let Some(bytes) = state.get_cached_static_bytes(&bundle_key, "frontend", &rel_key) {
                        let is_artifact_sandbox =
                            rel.file_name().and_then(|n| n.to_str()) == Some("artifact-sandbox.html");
                        return StaticOrSpaOutcome::StaticAsset {
                            bytes,
                            mime: mime_for_path(&rel),
                            is_artifact_sandbox,
                            cache_control: cache_control_for_frontend_asset(&rel_key, false),
                        };
                    }
                }
                let candidate = bundle.ui_frontend.join(&rel);
                if candidate.is_file() {
                    let bytes = if can_fast_hit {
                        read_and_cache_static_file(state, &bundle_key, "frontend", &rel_key, &candidate)
                    } else {
                        read_static_file_cached(
                            state,
                            &bundle_key,
                            "frontend",
                            &rel_key,
                            &candidate,
                            is_dev_source,
                        )
                    };
                    if let Some(bytes) = bytes {
                        let is_artifact_sandbox =
                            rel.file_name().and_then(|n| n.to_str()) == Some("artifact-sandbox.html");
                        return StaticOrSpaOutcome::StaticAsset {
                            bytes,
                            mime: mime_for_path(&rel),
                            is_artifact_sandbox,
                            cache_control: cache_control_for_frontend_asset(&rel_key, is_dev_source),
                        };
                    }
                }
            }
        }
    }

    // SPA route fallback -> cache raw index.html template bytes, then inject window.__CREWDEN_DESKTOP__
    let mut index_path = bundle.ui_frontend.join("index.html");
    let raw_bytes = match read_spa_index_utf8_cached(state, &bundle_key, &index_path, is_dev_source) {
        Some(bytes) => bytes,
        None => {
            // Re-resolve once in case the cached bundle directory was replaced or removed.
            state.invalidate_cached_ui_bundle(storage_key);
            let Ok(fresh_bundle) = state.resolve_cached_ui_bundle(storage_key) else {
                return StaticOrSpaOutcome::BundleUnavailable;
            };
            bundle = fresh_bundle;
            bundle_key = StaticAssetBundleKey::from_bundle(&bundle);
            is_dev_source = is_dev_source_bundle(&bundle);
            index_path = bundle.ui_frontend.join("index.html");
            let Some(bytes) = read_spa_index_utf8_cached(state, &bundle_key, &index_path, is_dev_source) else {
                return StaticOrSpaOutcome::NotFound("Frontend index.html missing");
            };
            bytes
        }
    };
    let Ok(raw_html) = std::str::from_utf8(&raw_bytes) else {
        return StaticOrSpaOutcome::NotFound("Frontend index.html missing");
    };
    crate::updater::remember_served_ui(&state.paths, storage_key, &bundle);
    let injected = inject_desktop_boot_script(raw_html, state, cfg, bundle.sha256.as_deref(), Some(&bundle.version));
    let needs_boot_timer = crate::updater::read_ui_active_file(&state.paths)
        .previous_ui
        .contains_key(storage_key);
    StaticOrSpaOutcome::SpaIndex {
        injected,
        sha256: bundle.sha256,
        needs_boot_timer,
    }
}

async fn handle_static_or_spa(
    State(state): State<Arc<HostSharedState>>,
    req: Request,
) -> Response {
    let req_path = req.uri().path().to_string();
    let cfg = state.host_config.read().unwrap().clone();
    if !state.is_workspace_ready(&cfg) && !state.can_boot_solo_offline_cache(&cfg) {
        let state_bg = state.clone();
        let html = tokio::task::spawn_blocking(move || render_seed_preparation_html(&state_bg))
            .await
            .unwrap_or_default();
        return Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "text/html; charset=utf-8")
            .header("cache-control", CACHE_CONTROL_NO_STORE)
            .body(Body::from(html))
            .unwrap();
    }
    let storage_key = cfg.storage_key();
    let state_bg = state.clone();
    let cfg_bg = cfg.clone();
    let storage_key_bg = storage_key.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        resolve_and_read_static_or_spa_blocking(&state_bg, &cfg_bg, &storage_key_bg, &req_path)
    })
    .await
    .unwrap_or(StaticOrSpaOutcome::BundleUnavailable);

    match outcome {
        StaticOrSpaOutcome::BundleUnavailable => {
            (StatusCode::SERVICE_UNAVAILABLE, "Desktop UI bundle unavailable").into_response()
        }
        StaticOrSpaOutcome::BadRequest => StatusCode::BAD_REQUEST.into_response(),
        StaticOrSpaOutcome::NotFound("") => StatusCode::NOT_FOUND.into_response(),
        StaticOrSpaOutcome::NotFound(msg) => (StatusCode::NOT_FOUND, msg).into_response(),
        StaticOrSpaOutcome::TrajectoryFile {
            bytes,
            mime,
            cache_control,
        } => Response::builder()
            .status(StatusCode::OK)
            .header("content-type", mime)
            .header("cache-control", cache_control)
            .header("access-control-allow-origin", "*")
            .header("x-frame-options", "SAMEORIGIN")
            .header("x-content-type-options", "nosniff")
            .body(Body::from(bytes))
            .unwrap(),
        StaticOrSpaOutcome::StaticAsset {
            bytes,
            mime,
            is_artifact_sandbox,
            cache_control,
        } => {
            let mut builder = Response::builder()
                .status(StatusCode::OK)
                .header("content-type", mime)
                .header("cache-control", cache_control)
                .header("x-content-type-options", "nosniff");
            if is_artifact_sandbox {
                builder = builder
                    .header("content-security-policy", WORKSPACE_HTML_PREVIEW_CSP)
                    .header("referrer-policy", "no-referrer")
                    .header("x-frame-options", "SAMEORIGIN");
            }
            builder.body(Body::from(bytes)).unwrap()
        }
        StaticOrSpaOutcome::SpaIndex {
            injected,
            sha256,
            needs_boot_timer,
        } => {
            if needs_boot_timer {
                if let Some(sha) = sha256 {
                    let check_state = state.clone();
                    let check_key = storage_key.clone();
                    tokio::spawn(async move {
                        tokio::time::sleep(Duration::from_secs(30)).await;
                        crate::updater::finish_ui_boot(&check_state, &check_key, &sha, false);
                    });
                }
            }
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "text/html; charset=utf-8")
                .header("cache-control", CACHE_CONTROL_NO_STORE)
                .body(Body::from(injected))
                .unwrap()
        }
    }
}

#[derive(Deserialize)]
struct SidebarUpdatePrefsBody {
    link_open_mode: Option<crate::sidebar_state::SidebarLinkOpenMode>,
    search_engine: Option<crate::sidebar_state::SidebarSearchEngine>,
}

#[derive(Deserialize)]
struct SidebarEpochBody {
    context_epoch: u64,
}

#[derive(Deserialize)]
struct SidebarBoundsBody {
    x: i64,
    y: i64,
    width: i64,
    height: i64,
}

#[derive(Deserialize)]
struct SidebarBrowserOpenBody {
    context_epoch: u64,
    tab_id: String,
    conversation_id: String,
    url: String,
    #[allow(dead_code)]
    bounds: SidebarBoundsBody,
}

#[derive(Deserialize)]
struct SidebarBrowserActionBody {
    context_epoch: u64,
    tab_id: String,
    action: String,
    #[allow(dead_code)]
    url: Option<String>,
    muted: Option<bool>,
    zoom_percent: Option<i64>,
    #[allow(dead_code)]
    query: Option<String>,
}

#[derive(Deserialize)]
struct SidebarBrowserSnapshotBody {
    context_epoch: u64,
    #[allow(dead_code)]
    tab_id: String,
    #[allow(dead_code)]
    hide_after: bool,
}

#[derive(Deserialize)]
struct SidebarBrowserDownloadActionBody {
    context_epoch: u64,
    #[allow(dead_code)]
    download_id: String,
    #[allow(dead_code)]
    action: String,
}

#[derive(Deserialize)]
struct SidebarRecentDeleteBody {
    context_epoch: u64,
    url: String,
}

#[derive(Deserialize)]
struct SidebarConversationCloseBody {
    context_epoch: u64,
    conversation_id: String,
    #[allow(dead_code)]
    reason: String,
}

#[derive(Deserialize)]
struct SidebarTerminalCreateBody {
    context_epoch: u64,
    #[allow(dead_code)]
    tab_id: String,
    #[allow(dead_code)]
    conversation_id: String,
    #[allow(dead_code)]
    agent_id: Option<String>,
    #[allow(dead_code)]
    cols: i64,
    #[allow(dead_code)]
    rows: i64,
}

#[derive(Deserialize)]
struct SidebarTerminalCloseBody {
    context_epoch: u64,
    #[allow(dead_code)]
    session_id: String,
}

fn json_error_with_code(status: StatusCode, code: &str, detail: impl Into<String>) -> Response {
    (status, Json(json!({ "code": code, "detail": detail.into() }))).into_response()
}

fn sidebar_session_snapshot(
    state: &HostSharedState,
    headers: &HeaderMap,
    expected_epoch: Option<u64>,
) -> Result<(u64, String, String), Response> {
    verify_capability_guard(state, headers)?;
    let cfg = state.host_config.read().unwrap();
    let storage_key = cfg.storage_key();
    let epoch = cfg.context_epoch;
    if expected_epoch.is_some_and(|e| e != epoch) {
        return Err(json_error_with_code(
            StatusCode::CONFLICT,
            "desktop_session_changed",
            "桌面会话上下文已变更，请重试",
        ));
    }
    let sessions = state.sessions.read().unwrap();
    let user_id = sessions
        .by_origin
        .get(&storage_key)
        .map(|entry| entry.user_id.clone())
        .unwrap_or_default();
    Ok((epoch, storage_key, user_id))
}

pub(crate) fn sidebar_blocked_solo_ports(state: &HostSharedState) -> Vec<u16> {
    let mut ports = Vec::new();
    let cfg_port = state.host_config.read().unwrap().solo_im_port;
    if cfg_port > 0 {
        ports.push(cfg_port);
    }
    if let Some(solo) = state.solo_im.lock().unwrap().as_ref() {
        if solo.port > 0 && !ports.contains(&solo.port) {
            ports.push(solo.port);
        }
    }
    let broker_port = state.network_proxy.broker_port();
    if broker_port > 0 && !ports.contains(&broker_port) {
        ports.push(broker_port);
    }
    ports
}

async fn handle_sidebar_bootstrap(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    let Ok((epoch, storage_key, user_id)) = sidebar_session_snapshot(&state, &headers, None) else {
        return json_error(StatusCode::FORBIDDEN, "Missing desktop capability");
    };
    let store = state.sidebar_store.lock().unwrap();
    let prefs = store.preferences();
    let account = if user_id.is_empty() {
        crate::sidebar_state::SidebarAccountStateFile::default()
    } else {
        store.load_account_state(&storage_key, &user_id)
    };
    let active_audio = state.sidebar_browser.active_audio_items();
    Json(json!({
        "context_epoch": epoch,
        "preferences": prefs,
        "conversations": account.conversations,
        "recent_urls": account.recent_urls,
        "active_audio": active_audio,
    }))
    .into_response()
}

async fn handle_sidebar_update_prefs(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarUpdatePrefsBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let mut store = state.sidebar_store.lock().unwrap();
    match store.update_preferences(body.link_open_mode, body.search_engine) {
        Ok(prefs) => Json(json!({ "ok": true, "preferences": prefs })).into_response(),
        Err(msg) => json_error(StatusCode::INTERNAL_SERVER_ERROR, msg),
    }
}

async fn handle_sidebar_events_prepare(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarEpochBody>,
) -> Response {
    let (epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    let ticket = random_hex_token(24);
    let mut tickets = state.sidebar_events_tickets.lock().unwrap();
    let now = Instant::now();
    tickets.retain(|_, v| v.expires_at > now);
    tickets.insert(
        ticket.clone(),
        crate::sidebar_state::SidebarEventsTicket {
            storage_key,
            user_id,
            epoch,
            expires_at: now + crate::sidebar_state::SIDEBAR_TICKET_TTL,
        },
    );
    Json(json!({ "ticket": ticket })).into_response()
}

async fn handle_sidebar_events_ws(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::SidebarEventsSocketQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let entry = {
        let mut tickets = state.sidebar_events_tickets.lock().unwrap();
        tickets.remove(&query.ticket)
    };
    let Some(entry) = entry else {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or expired sidebar events ticket");
    };
    if entry.expires_at <= Instant::now() {
        return json_error(StatusCode::UNAUTHORIZED, "Sidebar events ticket expired");
    }
    let epoch_rx = {
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != entry.epoch || cfg.storage_key() != entry.storage_key {
            return json_error(StatusCode::CONFLICT, "桌面会话上下文已变更");
        }
        state.session_epoch_tx.subscribe()
    };
    let rx = state.sidebar_store.lock().unwrap().subscribe_events();
    let browser = state.sidebar_browser.clone();
    ws.on_upgrade(move |socket| run_sidebar_events_ws(socket, rx, epoch_rx, browser))
}

async fn run_sidebar_events_ws(
    mut ws: WebSocket,
    mut rx: tokio::sync::broadcast::Receiver<Value>,
    mut epoch_rx: watch::Receiver<u64>,
    browser: Arc<crate::sidebar_browser::SidebarBrowserManager>,
) {
    loop {
        tokio::select! {
            biased;
            _ = epoch_rx.changed() => {
                let _ = ws.send(AxumWsMessage::Text(json!({"type": "revoked", "reason": "session_changed"}).to_string())).await;
                break;
            }
            ev = rx.recv() => {
                match ev {
                    Ok(payload) => {
                        if ws.send(AxumWsMessage::Text(payload.to_string())).await.is_err() {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                }
            }
            incoming = ws.recv() => {
                match incoming {
                    Some(Ok(AxumWsMessage::Close(_))) | None => break,
                    Some(Ok(AxumWsMessage::Text(text))) => {
                        if let Ok(msg) = serde_json::from_str::<Value>(&text) {
                            match msg["type"].as_str() {
                                Some("bounds") => {
                                    if let (Some(tab_id), Some(x), Some(y), Some(w), Some(h)) = (
                                        msg["tab_id"].as_str(),
                                        msg["x"].as_f64(),
                                        msg["y"].as_f64(),
                                        msg["width"].as_f64(),
                                        msg["height"].as_f64(),
                                    ) {
                                        browser.set_bounds(
                                            tab_id,
                                            crate::sidebar_browser::LogicalBounds {
                                                x,
                                                y,
                                                width: w,
                                                height: h,
                                            },
                                        );
                                    }
                                }
                                Some("sidebar_focus") => {
                                    if let Some(focused) = msg["focused"].as_bool() {
                                        browser.set_sidebar_focus(focused);
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
        }
    }
}

async fn handle_sidebar_browser_open(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarBrowserOpenBody>,
) -> Response {
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    let blocked_ports = sidebar_blocked_solo_ports(&state);
    state.sidebar_browser.update_blocked_solo_ports(blocked_ports.clone());
    match crate::sidebar_state::validate_sidebar_url(&body.url, state.port, &blocked_ports) {
        crate::sidebar_state::SidebarUrlDecision::Allow(parsed) => {
            let bounds = crate::sidebar_browser::LogicalBounds {
                x: body.bounds.x as f64,
                y: body.bounds.y as f64,
                width: body.bounds.width as f64,
                height: body.bounds.height as f64,
            };
            match state.sidebar_browser.open_or_activate_tab(
                &storage_key,
                &user_id,
                &body.conversation_id,
                &body.tab_id,
                parsed.clone(),
                bounds,
            ) {
                Ok(evicted_tab_ids) => {
                    // Persist into recent_urls and lazy-restore ONLY upon confirmed successful navigation (< 400)
                    // in SidebarBrowserManager::record_nav_update — never eagerly on open (blocks failed/404 leaks).
                    Json(json!({ "ok": true, "evicted_tab_ids": evicted_tab_ids })).into_response()
                }
                Err(msg) => json_error(StatusCode::INTERNAL_SERVER_ERROR, msg),
            }
        }
        crate::sidebar_state::SidebarUrlDecision::BlockedInternalPort(_) => json_error_with_code(
            StatusCode::FORBIDDEN,
            "blocked_internal_port",
            "无法在侧边栏浏览应用内部受保护端口",
        ),
        crate::sidebar_state::SidebarUrlDecision::ExternalScheme { scheme, .. } => json_error_with_code(
            StatusCode::BAD_REQUEST,
            "external_scheme",
            format!("外部协议 {scheme}: 需由系统应用打开"),
        ),
        crate::sidebar_state::SidebarUrlDecision::RejectedScheme(scheme) => json_error_with_code(
            StatusCode::BAD_REQUEST,
            "invalid_scheme",
            format!("不支持在侧边栏打开 {scheme}: 协议"),
        ),
        crate::sidebar_state::SidebarUrlDecision::InvalidUrl(msg) => {
            json_error_with_code(StatusCode::BAD_REQUEST, "invalid_scheme", msg)
        }
    }
}

async fn handle_sidebar_browser_action(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarBrowserActionBody>,
) -> Response {
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    let blocked_ports = sidebar_blocked_solo_ports(&state);
    state.sidebar_browser.update_blocked_solo_ports(blocked_ports);
    if body.action == "close" && !user_id.is_empty() {
        let store = state.sidebar_store.lock().unwrap();
        let _ = store.remove_persisted_tab(&storage_key, &user_id, &body.tab_id);
    }
    match state.sidebar_browser.perform_action(
        &body.tab_id,
        &body.action,
        body.url.as_deref(),
        body.muted,
        body.zoom_percent,
        body.query.as_deref(),
    ) {
        Ok((zoom_opt, muted_opt)) => {
            let mut out = json!({ "ok": true });
            if let Some(zoom) = zoom_opt {
                out["zoom_percent"] = json!(zoom);
            }
            if let Some(muted) = muted_opt {
                out["muted"] = json!(muted);
            }
            Json(out).into_response()
        }
        Err((status, code, detail)) => json_error_with_code(
            StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST),
            code,
            detail,
        ),
    }
}

async fn handle_sidebar_browser_snapshot(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarBrowserSnapshotBody>,
) -> Response {
    if let Err(err) = sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        return err;
    }
    let (snapshot_seq, timed_out) = state
        .sidebar_browser
        .capture_snapshot(&body.tab_id, body.hide_after)
        .await;
    Json(json!({ "ok": true, "snapshot_seq": snapshot_seq, "timed_out": timed_out })).into_response()
}

async fn handle_sidebar_browser_snapshot_bytes(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::SidebarBrowserSnapshotBytesQuery>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let Ok(seq) = query.v.parse::<u64>() else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    match state.sidebar_browser.get_snapshot_bytes(&query.tab_id, seq) {
        Some(png) => (
            StatusCode::OK,
            [
                (axum::http::header::CONTENT_TYPE, "image/png"),
                (axum::http::header::CACHE_CONTROL, "no-store"),
            ],
            png,
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn handle_sidebar_browser_download_action(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarBrowserDownloadActionBody>,
) -> Response {
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    match state.sidebar_browser.handle_download_action(
        &body.download_id,
        &body.action,
        &storage_key,
        &user_id,
    ) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err((status, code, detail)) => json_error_with_code(
            StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST),
            code,
            detail,
        ),
    }
}

async fn handle_sidebar_recent_delete(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarRecentDeleteBody>,
) -> Response {
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    if !user_id.is_empty() {
        let store = state.sidebar_store.lock().unwrap();
        if let Err(msg) = store.delete_recent_url(&storage_key, &user_id, &body.url) {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
        }
    }
    Json(json!({ "ok": true })).into_response()
}

async fn handle_sidebar_conversation_close(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarConversationCloseBody>,
) -> Response {
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    state.sidebar_browser.teardown_conversation(&body.conversation_id);
    state.sidebar_terminal.teardown_conversation(&body.conversation_id);
    if !user_id.is_empty() {
        let store = state.sidebar_store.lock().unwrap();
        let _ = store.remove_conversation_tabs(&storage_key, &user_id, &body.conversation_id);
    }
    Json(json!({ "ok": true })).into_response()
}

/// Resolve an optional local Agent workspace directory through the host's pure-local
/// session auth (`authenticate_local_session_caller`) + `ResolveWorkspace` check,
/// falling back gracefully to user home.
async fn resolve_terminal_cwd(
    state: &Arc<HostSharedState>,
    headers: &HeaderMap,
    storage_key: &str,
    agent_id: Option<&str>,
) -> PathBuf {
    let home = crate::sidebar_terminal::default_home_dir();
    let Some(agent_id) = agent_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return home;
    };
    let Ok((resolved_sk, im_origin, epoch, caller)) =
        authenticate_local_session_caller(state, headers).await
    else {
        return home;
    };
    if resolved_sk != storage_key || state.host_config.read().unwrap().context_epoch != epoch {
        return home;
    }

    let paths = state.paths.clone();
    let dev_root = state.dev_repo_root.clone();
    let owner_id = caller.owner_id.clone();
    let sk = storage_key.to_string();
    let aid = agent_id.to_string();
    let resolved = tokio::task::spawn_blocking(move || {
        let bundle = resolve_active_bundle(&paths, &sk, dev_root.as_deref()).ok()?;
        let res = run_local_admin_sync(
            &paths,
            &bundle,
            &im_origin,
            LocalAdminCommand::ResolveWorkspace,
            Some(&owner_id),
            None,
            Some(&json!({
                "agent_id": aid,
                "target_path": ".",
                "mode": "open",
            })),
            Some(&sk),
        )
        .ok()?;
        if !res.ok {
            return None;
        }
        let path_str = res.body["resolved_path"].as_str()?;
        let candidate =
            crate::local_node::normalize_windows_verbatim_path(PathBuf::from(path_str));
        if candidate.is_dir() {
            Some(candidate)
        } else {
            None
        }
    })
    .await
    .ok()
    .flatten();

    resolved.unwrap_or(home)
}

async fn handle_sidebar_terminal_create(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarTerminalCreateBody>,
) -> Response {
    let (epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    let cwd = resolve_terminal_cwd(&state, &headers, &storage_key, body.agent_id.as_deref()).await;
    let cols = body.cols.clamp(10, 500) as u16;
    let rows = body.rows.clamp(4, 500) as u16;
    let created = match state.sidebar_terminal.create_session(
        &storage_key,
        &user_id,
        &body.conversation_id,
        cwd,
        cols,
        rows,
    ) {
        Ok(info) => info,
        Err(msg) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg),
    };

    let ticket = random_hex_token(24);
    let now = Instant::now();
    {
        let mut tickets = state.sidebar_terminal_tickets.lock().unwrap();
        tickets.retain(|_, v| v.expires_at > now);
        tickets.insert(
            ticket.clone(),
            crate::sidebar_state::SidebarTerminalTicket {
                session_id: created.session_id.clone(),
                storage_key,
                user_id,
                epoch,
                expires_at: now + crate::sidebar_state::SIDEBAR_TICKET_TTL,
            },
        );
    }

    Json(json!({
        "session_id": created.session_id,
        "ticket": ticket,
        "cwd": created.cwd,
        "cwd_label": created.cwd_label,
        "shell_name": created.shell,
    }))
    .into_response()
}

async fn handle_sidebar_terminal_ws(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::SidebarTerminalSocketQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let entry = {
        let mut tickets = state.sidebar_terminal_tickets.lock().unwrap();
        tickets.remove(&query.ticket)
    };
    let Some(entry) = entry else {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or expired terminal ticket");
    };
    if entry.expires_at <= Instant::now() || entry.session_id != query.session_id {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or expired terminal ticket");
    }
    let epoch_rx = {
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != entry.epoch || cfg.storage_key() != entry.storage_key {
            return json_error(StatusCode::CONFLICT, "桌面会话上下文已变更");
        }
        state.session_epoch_tx.subscribe()
    };
    let Some((replay, running, exit_code, rx)) = state.sidebar_terminal.subscribe_session(
        &entry.session_id,
        &entry.storage_key,
        &entry.user_id,
    ) else {
        return json_error(StatusCode::NOT_FOUND, "Terminal session not found");
    };
    let mgr = state.sidebar_terminal.clone();
    ws.on_upgrade(move |socket| {
        run_sidebar_terminal_ws(
            socket,
            mgr,
            entry.session_id,
            entry.storage_key,
            entry.user_id,
            replay,
            running,
            exit_code,
            rx,
            epoch_rx,
        )
    })
}

#[allow(clippy::too_many_arguments)]
async fn run_sidebar_terminal_ws(
    mut ws: WebSocket,
    mgr: Arc<crate::sidebar_terminal::SidebarTerminalManager>,
    session_id: String,
    storage_key: String,
    user_id: String,
    replay: String,
    running: bool,
    exit_code: Option<i32>,
    mut rx: tokio::sync::broadcast::Receiver<crate::sidebar_terminal::TerminalStreamEvent>,
    mut epoch_rx: watch::Receiver<u64>,
) {
    if !replay.is_empty() {
        if ws
            .send(AxumWsMessage::Text(
                json!({ "type": "output", "data": replay }).to_string(),
            ))
            .await
            .is_err()
        {
            return;
        }
    }
    if !running {
        let _ = ws
            .send(AxumWsMessage::Text(
                json!({ "type": "exit", "exit_code": exit_code }).to_string(),
            ))
            .await;
    }

    loop {
        tokio::select! {
            biased;
            _ = epoch_rx.changed() => {
                let _ = ws.send(AxumWsMessage::Text(json!({ "type": "revoked", "reason": "session_changed" }).to_string())).await;
                break;
            }
            ev = rx.recv() => {
                match ev {
                    Ok(crate::sidebar_terminal::TerminalStreamEvent::Output(data)) => {
                        if ws.send(AxumWsMessage::Text(json!({ "type": "output", "data": data }).to_string())).await.is_err() {
                            break;
                        }
                    }
                    Ok(crate::sidebar_terminal::TerminalStreamEvent::Exit(code)) => {
                        if ws.send(AxumWsMessage::Text(json!({ "type": "exit", "exit_code": code }).to_string())).await.is_err() {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                }
            }
            incoming = ws.recv() => {
                match incoming {
                    Some(Ok(AxumWsMessage::Close(_))) | None => break,
                    Some(Ok(AxumWsMessage::Text(text))) => {
                        if let Ok(msg) = serde_json::from_str::<Value>(&text) {
                            match msg["type"].as_str() {
                                Some("input") => {
                                    if let Some(data) = msg["data"].as_str() {
                                        let _ = mgr.write_input(&session_id, &storage_key, &user_id, data.as_bytes());
                                    }
                                }
                                Some("resize") => {
                                    if let (Some(cols), Some(rows)) = (msg["cols"].as_u64(), msg["rows"].as_u64()) {
                                        let _ = mgr.resize(&session_id, &storage_key, &user_id, cols.min(500) as u16, rows.min(500) as u16);
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
        }
    }
}

async fn handle_sidebar_terminal_status(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::SidebarTerminalStatusQuery>,
) -> Response {
    let Ok(epoch) = query.context_epoch.parse::<u64>() else {
        return json_error(StatusCode::BAD_REQUEST, "Invalid context_epoch");
    };
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    let status = state
        .sidebar_terminal
        .status(&query.session_id, &storage_key, &user_id)
        .unwrap_or(crate::sidebar_terminal::TerminalStatusSnapshot {
            running: false,
            exit_code: None,
            has_active_child: false,
            active_process_name: None,
        });
    Json(status).into_response()
}

async fn handle_sidebar_terminal_close(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarTerminalCloseBody>,
) -> Response {
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    state
        .sidebar_terminal
        .close_session(&body.session_id, &storage_key, &user_id);
    Json(json!({ "ok": true })).into_response()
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
