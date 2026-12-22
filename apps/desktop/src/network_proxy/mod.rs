//! Unified machine-level Desktop network proxy manager, startup migration,
//! HTTP endpoints (`/desktop/v1/network-proxy`), child env injection, and WS tunneling.

pub mod broker;
pub mod os_proxy;
pub mod parse;
pub mod socks5;

use crate::config::{append_host_log, write_private_json, DesktopPaths, PersistedHostConfig};
use crate::host_server::{verify_capability_guard, HostSharedState};
use crate::notifications::DesktopUiBridge;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::Engine as _;
use os_proxy::{read_system_proxy, spawn_system_proxy_watcher, SystemProxySnapshot};
use parse::{
    is_loopback_host, is_self_proxy, redact_url_credentials, should_bypass_proxy, split_proxy_url,
    validate_credential_component, validate_proxy_origin, ProxyProtocol,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::Request as WsRequest;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

pub const MINIMAL_LOOPBACK_NO_PROXY: &str = "localhost,127.0.0.1,::1,[::1]";
static ACTIVE_BROKER_URL: std::sync::OnceLock<RwLock<Option<String>>> = std::sync::OnceLock::new();

fn active_broker_slot() -> &'static RwLock<Option<String>> {
    ACTIVE_BROKER_URL.get_or_init(|| RwLock::new(None))
}

/// Return the currently active Desktop local proxy broker URL, if a broker is running in this process.
pub fn active_broker_url() -> Option<String> {
    active_broker_slot().read().unwrap().clone()
}
const PROXY_ENV_KEYS_TO_STRIP: &[&str] = &[
    "HTTP_PROXY",
    "http_proxy",
    "HTTPS_PROXY",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
    "NODE_USE_ENV_PROXY",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProxyMode {
    System,
    Manual,
    Direct,
}

impl Default for ProxyMode {
    fn default() -> Self {
        Self::System
    }
}

impl ProxyMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Manual => "manual",
            Self::Direct => "direct",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AuthSource {
    System,
    Manual,
}

impl AuthSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Manual => "manual",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StoredManualProxy {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub no_proxy: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StoredOriginCredential {
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredNetworkProxyConfig {
    #[serde(default = "default_config_version")]
    pub version: u32,
    #[serde(default = "default_revision")]
    pub revision: i64,
    #[serde(default)]
    pub mode: ProxyMode,
    #[serde(default)]
    pub manual: StoredManualProxy,
    #[serde(default)]
    pub system_credentials: HashMap<String, StoredOriginCredential>,
    #[serde(default)]
    pub migrated_from_legacy: bool,
}

fn default_config_version() -> u32 {
    1
}

fn default_revision() -> i64 {
    1
}

impl Default for StoredNetworkProxyConfig {
    fn default() -> Self {
        Self {
            version: 1,
            revision: 1,
            mode: ProxyMode::System,
            manual: StoredManualProxy::default(),
            system_credentials: HashMap::new(),
            migrated_from_legacy: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeBrokerDescriptor {
    pub port: u16,
    pub token: String,
    pub generation: String,
    pub pid: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthRequiredState {
    pub source: AuthSource,
    pub proxy_url: String,
    pub realm: Option<String>,
    pub detected_at_ms: i64,
}

#[derive(Debug, Clone)]
pub enum ResolvedRoute {
    Direct,
    Upstream {
        source: AuthSource,
        protocol: ProxyProtocol,
        origin: String,
        host: String,
        port: u16,
        username: Option<String>,
        password: Option<String>,
    },
}

pub struct ProxyManager {
    paths: DesktopPaths,
    boot_nonce: String,
    broker_port: std::sync::atomic::AtomicU16,
    broker_token: String,
    persisted: RwLock<StoredNetworkProxyConfig>,
    system_observed: RwLock<SystemProxySnapshot>,
    auth_required: RwLock<Option<AuthRequiredState>>,
    extra_direct_hosts: RwLock<Vec<String>>,
    ui_bridge: RwLock<Option<Arc<dyn DesktopUiBridge>>>,
    broker_task: std::sync::Mutex<Option<tokio::task::JoinHandle<()>>>,
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub fn network_proxy_config_path(paths: &DesktopPaths) -> PathBuf {
    paths.desktop_home.join("network-proxy.json")
}

pub fn runtime_broker_descriptor_path(paths: &DesktopPaths) -> PathBuf {
    paths.desktop_home.join("proxy-broker.json")
}

fn random_hex_token(byte_len: usize) -> String {
    use rand::RngCore;
    let mut buf = vec![0u8; byte_len];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

/// Extract legacy `gateway.environment` proxy settings from a `config.yaml` file without modifying it.
fn parse_legacy_proxy_from_config_yaml(path: &Path) -> Option<StoredManualProxy> {
    let raw = fs::read_to_string(path).ok()?;
    let mut in_gateway = false;
    let mut gateway_indent = 0usize;
    let mut in_env = false;
    let mut env_indent = 0usize;
    let mut env_map: HashMap<String, String> = HashMap::new();

    for line in raw.lines() {
        let trimmed_start = line.trim_start();
        if trimmed_start.is_empty() || trimmed_start.starts_with('#') {
            continue;
        }
        let indent = line.len() - trimmed_start.len();
        if in_env && indent <= env_indent {
            in_env = false;
        }
        if in_gateway && indent <= gateway_indent {
            in_gateway = false;
            in_env = false;
        }
        if !in_gateway {
            if trimmed_start == "gateway:" {
                in_gateway = true;
                gateway_indent = indent;
            }
            continue;
        }
        if !in_env {
            if trimmed_start == "environment:" {
                in_env = true;
                env_indent = indent;
            }
            continue;
        }
        if let Some((k, v)) = trimmed_start.split_once(':') {
            let key = k.trim().trim_matches(['"', '\'']).to_string();
            let val_raw = v.trim();
            let val = if val_raw.starts_with('"') && val_raw.ends_with('"') && val_raw.len() >= 2 {
                let inner = &val_raw[1..val_raw.len() - 1];
                let mut unescaped = String::with_capacity(inner.len());
                let mut chars = inner.chars();
                while let Some(c) = chars.next() {
                    if c == '\\' {
                        match chars.next() {
                            Some('\\') => unescaped.push('\\'),
                            Some('"') => unescaped.push('"'),
                            Some('n') => unescaped.push('\n'),
                            Some('r') => unescaped.push('\r'),
                            Some('t') => unescaped.push('\t'),
                            Some(other) => {
                                unescaped.push('\\');
                                unescaped.push(other);
                            }
                            None => unescaped.push('\\'),
                        }
                    } else {
                        unescaped.push(c);
                    }
                }
                unescaped
            } else if val_raw.starts_with('\'') && val_raw.ends_with('\'') && val_raw.len() >= 2 {
                val_raw[1..val_raw.len() - 1].replace("''", "'")
            } else {
                val_raw.to_string()
            };
            env_map.insert(key, val);
        }
    }

    if env_map.get("NODE_USE_ENV_PROXY").map(String::as_str) != Some("1") {
        return None;
    }
    let raw_url = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"]
        .iter()
        .find_map(|k| env_map.get(*k).map(|v| v.trim()).filter(|v| !v.is_empty()))?;
    let parsed = split_proxy_url(raw_url).ok()?;
    let no_proxy = env_map
        .get("NO_PROXY")
        .or_else(|| env_map.get("no_proxy"))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    Some(StoredManualProxy {
        url: parsed.origin,
        username: parsed.username.unwrap_or_default(),
        password: parsed.password.unwrap_or_default(),
        no_proxy,
    })
}

/// Idempotent startup migration from legacy connection `config.yaml` proxy settings.
/// Never modifies existing `config.yaml` files so rollback to older Desktop releases remains safe.
pub fn load_or_migrate_config(
    paths: &DesktopPaths,
    host_cfg: &PersistedHostConfig,
) -> StoredNetworkProxyConfig {
    let path = network_proxy_config_path(paths);
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(mut parsed) = serde_json::from_str::<StoredNetworkProxyConfig>(&raw) {
            if parsed.revision < 1 {
                parsed.revision = 1;
            }
            return parsed;
        }
    }

    let mut candidate_paths: Vec<PathBuf> = Vec::new();
    let active_origin = host_cfg.runtime_im_origin();
    if let Ok(p) = paths.connection_config_path(&active_origin) {
        candidate_paths.push(p);
    }
    for ws in &host_cfg.saved_workspaces {
        if ws.storage_key != crate::config::SOLO_STORAGE_KEY {
            if let Ok(p) = paths.connection_config_path(&ws.im_origin) {
                if !candidate_paths.contains(&p) {
                    candidate_paths.push(p);
                }
            }
        }
    }
    let solo_cfg = paths.solo_connection_dir().join("config.yaml");
    if !candidate_paths.contains(&solo_cfg) {
        candidate_paths.push(solo_cfg);
    }
    if let Ok(entries) = fs::read_dir(paths.nano_install_root.join("connections")) {
        for entry in entries.flatten() {
            let p = entry.path().join("config.yaml");
            if p.is_file() && !candidate_paths.contains(&p) {
                candidate_paths.push(p);
            }
        }
    }

    let migrated = candidate_paths
        .iter()
        .find_map(|p| parse_legacy_proxy_from_config_yaml(p));

    let cfg = if let Some(manual) = migrated {
        append_host_log(
            Some(paths),
            "INFO",
            &format!(
                "Migrated legacy manual proxy {} into network-proxy.json",
                redact_url_credentials(&manual.url)
            ),
        );
        StoredNetworkProxyConfig {
            version: 1,
            revision: 1,
            mode: ProxyMode::Manual,
            manual,
            system_credentials: HashMap::new(),
            migrated_from_legacy: true,
        }
    } else {
        StoredNetworkProxyConfig::default()
    };
    let _ = write_private_json(&path, &cfg);
    cfg
}

impl ProxyManager {
    /// Start `ProxyManager`, bind `LocalProxyBroker`, write `proxy-broker.json`, and start OS watcher.
    pub async fn start(
        paths: DesktopPaths,
        host_cfg: &PersistedHostConfig,
        boot_nonce: String,
        watch_os_proxy: bool,
    ) -> Result<Arc<Self>, String> {
        let persisted = load_or_migrate_config(&paths, host_cfg);
        let initial_system = if watch_os_proxy {
            read_system_proxy()
        } else {
            SystemProxySnapshot::default()
        };
        let broker_token = random_hex_token(32);

        let manager = Arc::new(Self {
            paths: paths.clone(),
            boot_nonce: boot_nonce.clone(),
            broker_port: std::sync::atomic::AtomicU16::new(0),
            broker_token: broker_token.clone(),
            persisted: RwLock::new(persisted),
            system_observed: RwLock::new(initial_system),
            auth_required: RwLock::new(None),
            extra_direct_hosts: RwLock::new(Vec::new()),
            ui_bridge: RwLock::new(None),
            broker_task: std::sync::Mutex::new(None),
        });
        manager.sync_verified_lan_direct_hosts(host_cfg);

        let (port, handle) = broker::start_broker(manager.clone()).await?;
        manager
            .broker_port
            .store(port, std::sync::atomic::Ordering::SeqCst);
        *manager.broker_task.lock().unwrap() = Some(handle);
        *active_broker_slot().write().unwrap() = Some(manager.broker_url());

        let descriptor = RuntimeBrokerDescriptor {
            port,
            token: broker_token,
            generation: boot_nonce,
            pid: std::process::id(),
        };
        let _ = write_private_json(&runtime_broker_descriptor_path(&paths), &descriptor);

        if watch_os_proxy {
            let mgr_weak = Arc::downgrade(&manager);
            spawn_system_proxy_watcher(Arc::new(move |next_snap| {
                if let Some(mgr) = mgr_weak.upgrade() {
                    mgr.apply_system_proxy_snapshot(next_snap);
                }
            }));
        }

        Ok(manager)
    }

    pub fn attach_ui_bridge(&self, bridge: Arc<dyn DesktopUiBridge>) {
        *self.ui_bridge.write().unwrap() = Some(bridge);
    }

    pub fn set_extra_direct_hosts(&self, hosts: Vec<String>) {
        *self.extra_direct_hosts.write().unwrap() = hosts;
    }

    /// Synchronize verified LAN workspace hostnames (`lan://` or backfilled `lan_im_id`) from `PersistedHostConfig` into the broker bypass list.
    pub fn sync_verified_lan_direct_hosts(&self, cfg: &PersistedHostConfig) {
        let mut hosts = Vec::new();
        let mut push_origin = |storage_key: &str, origin: &str| {
            if cfg.lan_id_for_key(storage_key).is_some() {
                if let Ok(url) = url::Url::parse(origin) {
                    if let Some(host) = url.host_str() {
                        let normalized = host.trim_matches(['[', ']']).to_ascii_lowercase();
                        if !normalized.is_empty() && !hosts.contains(&normalized) {
                            hosts.push(normalized);
                        }
                    }
                }
            }
        };
        push_origin(&cfg.storage_key(), &cfg.im_origin);
        for ws in &cfg.saved_workspaces {
            push_origin(&ws.storage_key, &ws.im_origin);
        }
        self.set_extra_direct_hosts(hosts);
    }

    pub fn broker_port(&self) -> u16 {
        self.broker_port.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn boot_nonce(&self) -> &str {
        &self.boot_nonce
    }

    pub fn broker_url(&self) -> String {
        format!(
            "http://crewden:{}@127.0.0.1:{}",
            self.broker_token,
            self.broker_port()
        )
    }

    pub fn expected_local_proxy_auth_header(&self) -> String {
        let raw = format!("crewden:{}", self.broker_token);
        format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(raw.as_bytes())
        )
    }

    /// Cleanly remove `proxy-broker.json` and abort the broker accept loop on Desktop exit.
    pub fn shutdown_and_cleanup(&self) {
        let my_url = self.broker_url();
        {
            let mut slot = active_broker_slot().write().unwrap();
            if slot.as_deref() == Some(my_url.as_str()) {
                *slot = None;
            }
        }
        let _ = fs::remove_file(runtime_broker_descriptor_path(&self.paths));
        if let Some(handle) = self.broker_task.lock().unwrap().take() {
            handle.abort();
        }
    }

    /// Strip inherited proxy variables and inject Desktop Broker environment for managed children.
    pub fn apply_child_env(&self, cmd: &mut std::process::Command, lan_host: Option<&str>) {
        for key in PROXY_ENV_KEYS_TO_STRIP {
            cmd.env_remove(key);
        }
        let broker = self.broker_url();
        let no_proxy = match lan_host.map(str::trim).filter(|h| !h.is_empty()) {
            Some(h) => format!("{MINIMAL_LOOPBACK_NO_PROXY},{h}"),
            None => MINIMAL_LOOPBACK_NO_PROXY.to_string(),
        };
        cmd.env("CREWDEN_DESKTOP_PROXY_BROKER_URL", &broker)
            .env("CREWDEN_DESKTOP_PROXY_GENERATION", &self.boot_nonce)
            .env("NODE_USE_ENV_PROXY", "1")
            .env("HTTP_PROXY", &broker)
            .env("http_proxy", &broker)
            .env("HTTPS_PROXY", &broker)
            .env("https_proxy", &broker)
            .env("ALL_PROXY", &broker)
            .env("all_proxy", &broker)
            .env("NO_PROXY", &no_proxy)
            .env("no_proxy", &no_proxy);
    }

    /// Build a `reqwest::Client` that ignores inherited OS/shell proxy env vars,
    /// connects directly to loopback, and routes all other targets through `LocalProxyBroker`.
    pub fn build_reqwest_client(
        &self,
        redirect: reqwest::redirect::Policy,
        timeout: Duration,
        connect_timeout: Option<Duration>,
    ) -> Result<reqwest::Client, String> {
        let broker_url = self.broker_url();
        let proxy = reqwest::Proxy::custom(move |url| {
            let host = url.host_str().unwrap_or("");
            if is_loopback_host(host) {
                return None;
            }
            Some(broker_url.clone())
        });
        const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
        let builder = reqwest::Client::builder()
            .no_proxy()
            .proxy(proxy)
            .redirect(redirect)
            .connect_timeout(connect_timeout.unwrap_or(DEFAULT_CONNECT_TIMEOUT))
            .timeout(timeout);
        builder.build().map_err(|e| e.to_string())
    }

    /// Establish a WebSocket connection through `LocalProxyBroker` (`CONNECT` + TLS) unless bypassed.
    pub async fn connect_ws(
        &self,
        req: WsRequest<()>,
        bypass_direct: bool,
    ) -> Result<WebSocketStream<MaybeTlsStream<TcpStream>>, WsConnectError> {
        let uri = req.uri().clone();
        let scheme = uri.scheme_str().unwrap_or("wss");
        let host = uri
            .host()
            .ok_or_else(|| WsConnectError::Transport("WebSocket URL missing host".to_string()))?
            .trim_matches(['[', ']'])
            .to_string();
        let port = uri
            .port_u16()
            .unwrap_or(if scheme == "wss" { 443 } else { 80 });

        if bypass_direct || is_loopback_host(&host) {
            let (ws, _) = tokio_tungstenite::connect_async(req)
                .await
                .map_err(|e| map_tungstenite_connect_error("Direct WS connect failed", e))?;
            return Ok(ws);
        }

        let mut tcp = TcpStream::connect(("127.0.0.1", self.broker_port()))
            .await
            .map_err(|e| WsConnectError::Transport(format!("Broker WS TCP connect failed: {e}")))?;
        let _ = tcp.set_nodelay(true);
        let target_auth = if host.contains(':') {
            format!("[{host}]:{port}")
        } else {
            format!("{host}:{port}")
        };
        let connect_frame = format!(
            "CONNECT {target_auth} HTTP/1.1\r\nHost: {target_auth}\r\nProxy-Authorization: {}\r\n\r\n",
            self.expected_local_proxy_auth_header()
        );
        tcp.write_all(connect_frame.as_bytes())
            .await
            .map_err(|e| WsConnectError::Transport(format!("Broker WS CONNECT write failed: {e}")))?;

        let mut buf = Vec::with_capacity(512);
        let mut chunk = [0u8; 512];
        loop {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                let status_line = std::str::from_utf8(&buf[..pos])
                    .unwrap_or("")
                    .lines()
                    .next()
                    .unwrap_or("");
                let status: u16 = status_line
                    .split_whitespace()
                    .nth(1)
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0);
                if !(200..=299).contains(&status) {
                    return Err(WsConnectError::Transport(format!(
                        "Broker WS CONNECT rejected with HTTP {status}"
                    )));
                }
                break;
            }
            if buf.len() > 8192 {
                return Err(WsConnectError::Transport(
                    "Broker WS CONNECT response too large".into(),
                ));
            }
            let n = tcp
                .read(&mut chunk)
                .await
                .map_err(|e| WsConnectError::Transport(format!("Broker WS CONNECT read failed: {e}")))?;
            if n == 0 {
                return Err(WsConnectError::Transport(
                    "Broker closed connection during WS CONNECT".into(),
                ));
            }
            buf.extend_from_slice(&chunk[..n]);
        }

        let (ws, _) = tokio_tungstenite::client_async_tls_with_config(req, tcp, None, None)
            .await
            .map_err(|e| map_tungstenite_connect_error("WS handshake over broker tunnel failed", e))?;
        Ok(ws)
    }

    /// Update observed OS system proxy snapshot (does NOT increment user config `revision`).
    pub fn apply_system_proxy_snapshot(&self, next: SystemProxySnapshot) {
        let (changed, should_notify) = {
            let mut guard = self.system_observed.write().unwrap();
            if *guard == next {
                return;
            }
            let prev_origin = guard.primary_origin().map(str::to_string);
            let next_origin = next.primary_origin().map(str::to_string);
            *guard = next;

            // Clear stale system 407 prompt when OS proxy disables or no longer contains that origin.
            let mut auth_cleared = false;
            let mut auth_guard = self.auth_required.write().unwrap();
            if let Some(ref auth) = *auth_guard {
                if auth.source == AuthSource::System {
                    let still_present = guard.enabled
                        && [
                            guard.http_url.as_deref(),
                            guard.https_url.as_deref(),
                            guard.socks_url.as_deref(),
                        ]
                        .into_iter()
                        .flatten()
                        .any(|origin| origin == auth.proxy_url);
                    if !still_present {
                        *auth_guard = None;
                        auth_cleared = true;
                    }
                }
            }
            (true, prev_origin != next_origin || auth_cleared)
        };
        if changed && should_notify {
            self.notify_context_updated();
        }
    }

    pub fn record_auth_required(&self, source: AuthSource, origin: &str, realm: Option<String>) {
        let should_notify = {
            let mut guard = self.auth_required.write().unwrap();
            let same = guard.as_ref().is_some_and(|a| {
                a.source == source && a.proxy_url == origin && a.realm == realm
            });
            if same {
                false
            } else {
                *guard = Some(AuthRequiredState {
                    source,
                    proxy_url: origin.to_string(),
                    realm,
                    detected_at_ms: now_epoch_ms(),
                });
                true
            }
        };
        if should_notify {
            self.notify_context_updated();
        }
    }

    pub fn clear_auth_required_for_origin(&self, origin: &str) {
        let should_notify = {
            let mut guard = self.auth_required.write().unwrap();
            if guard.as_ref().is_some_and(|a| a.proxy_url == origin) {
                *guard = None;
                true
            } else {
                false
            }
        };
        if should_notify {
            self.notify_context_updated();
        }
    }

    fn notify_context_updated(&self) {
        if let Some(bridge) = self.ui_bridge.read().unwrap().as_ref() {
            bridge.notify_host_context_updated();
        }
    }

    /// Resolve the live upstream route for a target `(scheme, host, port)` on each request.
    pub fn resolve_route(&self, target_scheme: &str, target_host: &str, target_port: u16) -> ResolvedRoute {
        let cfg = self.persisted.read().unwrap().clone();
        let sys = self.system_observed.read().unwrap().clone();
        let extra_direct = self.extra_direct_hosts.read().unwrap().clone();
        let broker_port = self.broker_port();

        match cfg.mode {
            ProxyMode::Direct => ResolvedRoute::Direct,
            ProxyMode::Manual => {
                if should_bypass_proxy(target_host, target_port, &[cfg.manual.no_proxy.as_str()], &extra_direct) {
                    return ResolvedRoute::Direct;
                }
                let Ok(parsed) = validate_proxy_origin(&cfg.manual.url) else {
                    return ResolvedRoute::Direct;
                };
                if is_self_proxy(&parsed.host, parsed.port, broker_port) {
                    return ResolvedRoute::Direct;
                }
                let (username, password) = if cfg.manual.username.is_empty() && cfg.manual.password.is_empty() {
                    (None, None)
                } else {
                    (Some(cfg.manual.username), Some(cfg.manual.password))
                };
                ResolvedRoute::Upstream {
                    source: AuthSource::Manual,
                    protocol: parsed.protocol,
                    origin: parsed.origin,
                    host: parsed.host,
                    port: parsed.port,
                    username,
                    password,
                }
            }
            ProxyMode::System => {
                if !sys.enabled {
                    return ResolvedRoute::Direct;
                }
                if should_bypass_proxy(target_host, target_port, &[sys.bypass_list.as_str()], &extra_direct) {
                    return ResolvedRoute::Direct;
                }
                let chosen_origin = if target_scheme.eq_ignore_ascii_case("http") {
                    sys.http_url
                        .as_deref()
                        .or(sys.https_url.as_deref())
                        .or(sys.socks_url.as_deref())
                } else {
                    sys.https_url
                        .as_deref()
                        .or(sys.http_url.as_deref())
                        .or(sys.socks_url.as_deref())
                };
                let Some(origin) = chosen_origin else {
                    return ResolvedRoute::Direct;
                };
                let Ok(parsed) = validate_proxy_origin(origin) else {
                    return ResolvedRoute::Direct;
                };
                if is_self_proxy(&parsed.host, parsed.port, broker_port) {
                    append_host_log(
                        Some(&self.paths),
                        "WARN",
                        "Ignoring OS system proxy pointing back to Crewden local broker",
                    );
                    return ResolvedRoute::Direct;
                }
                let (username, password) = cfg
                    .system_credentials
                    .get(&parsed.origin)
                    .filter(|c| !c.username.is_empty() || !c.password.is_empty())
                    .map(|c| (Some(c.username.clone()), Some(c.password.clone())))
                    .unwrap_or((None, None));
                ResolvedRoute::Upstream {
                    source: AuthSource::System,
                    protocol: parsed.protocol,
                    origin: parsed.origin,
                    host: parsed.host,
                    port: parsed.port,
                    username,
                    password,
                }
            }
        }
    }

    fn effective_summary(&self, cfg: &StoredNetworkProxyConfig, sys: &SystemProxySnapshot) -> (&'static str, Option<String>, Option<ProxyProtocol>) {
        let broker_port = self.broker_port();
        match cfg.mode {
            ProxyMode::Direct => ("direct", None, None),
            ProxyMode::Manual => {
                if let Ok(parsed) = validate_proxy_origin(&cfg.manual.url) {
                    if !is_self_proxy(&parsed.host, parsed.port, broker_port) {
                        return ("manual_proxy", Some(parsed.origin), Some(parsed.protocol));
                    }
                }
                ("direct", None, None)
            }
            ProxyMode::System => {
                if sys.enabled {
                    if let Some(origin) = sys.primary_origin() {
                        if let Ok(parsed) = validate_proxy_origin(origin) {
                            if !is_self_proxy(&parsed.host, parsed.port, broker_port) {
                                return ("system_proxy", Some(parsed.origin), Some(parsed.protocol));
                            }
                        }
                    }
                }
                ("direct", None, None)
            }
        }
    }

    /// Build sanitized `GET /desktop/v1/network-proxy` JSON snapshot (never includes plaintext password).
    pub fn snapshot_json(&self) -> Value {
        let cfg = self.persisted.read().unwrap().clone();
        let sys = self.system_observed.read().unwrap().clone();
        let auth = self.auth_required.read().unwrap().clone();
        let (route, display_url, protocol) = self.effective_summary(&cfg, &sys);

        let active_origin = sys.primary_origin().map(str::to_string);
        let cred_lookup_origin = auth
            .as_ref()
            .filter(|a| a.source == AuthSource::System)
            .map(|a| a.proxy_url.as_str())
            .or(active_origin.as_deref());
        let saved_sys_cred = cred_lookup_origin
            .and_then(|origin| cfg.system_credentials.get(origin));

        let mut manual_obj = serde_json::Map::new();
        manual_obj.insert("url".into(), json!(cfg.manual.url));
        if !cfg.manual.username.is_empty() {
            manual_obj.insert("username".into(), json!(cfg.manual.username));
        }
        manual_obj.insert("has_password".into(), json!(!cfg.manual.password.is_empty()));
        manual_obj.insert("no_proxy".into(), json!(cfg.manual.no_proxy));

        let mut sys_obj = serde_json::Map::new();
        sys_obj.insert("enabled".into(), json!(sys.enabled));
        sys_obj.insert("http_url".into(), json!(sys.http_url));
        sys_obj.insert("https_url".into(), json!(sys.https_url));
        sys_obj.insert("socks_url".into(), json!(sys.socks_url));
        sys_obj.insert("bypass_list".into(), json!(sys.bypass_list));
        sys_obj.insert("pac_detected".into(), json!(sys.pac_detected));
        sys_obj.insert("active_origin".into(), json!(active_origin));
        if let Some(cred) = saved_sys_cred {
            if !cred.username.is_empty() {
                sys_obj.insert("saved_username".into(), json!(cred.username));
            }
            sys_obj.insert("has_saved_password".into(), json!(!cred.password.is_empty()));
        } else {
            sys_obj.insert("has_saved_password".into(), json!(false));
        }

        let auth_val = match auth {
            Some(a) => json!({
                "source": a.source.as_str(),
                "proxy_url": a.proxy_url,
                "realm": a.realm,
                "detected_at_ms": a.detected_at_ms,
            }),
            None => Value::Null,
        };

        json!({
            "revision": cfg.revision,
            "mode": cfg.mode.as_str(),
            "manual": Value::Object(manual_obj),
            "system_observed": Value::Object(sys_obj),
            "effective": {
                "route": route,
                "display_url": display_url,
                "protocol": protocol.map(|p| p.as_str()),
            },
            "auth_required": auth_val,
        })
    }

    /// Build lightweight summary fields embedded into `GET /desktop/v1/context`.
    pub fn context_fields(&self) -> (Value, Value) {
        let cfg = self.persisted.read().unwrap().clone();
        let sys = self.system_observed.read().unwrap().clone();
        let auth = self.auth_required.read().unwrap().clone();
        let (route, display_url, _) = self.effective_summary(&cfg, &sys);
        let effective = json!({
            "mode": cfg.mode.as_str(),
            "route": route,
            "display_url": display_url,
        });
        let auth_required = match auth {
            Some(a) => json!({
                "source": a.source.as_str(),
                "proxy_url": a.proxy_url,
                "realm": a.realm,
            }),
            None => Value::Null,
        };
        (effective, auth_required)
    }

    /// Apply a user update (`PUT /desktop/v1/network-proxy`), enforce write-only credential rules
    /// and optimistic concurrency, persist atomically, and return the updated sanitized snapshot.
    pub fn update_config(
        &self,
        input: UpdateNetworkProxyBody,
    ) -> Result<Value, (StatusCode, &'static str, String)> {
        let mut cfg = self.persisted.write().unwrap();
        if let Some(expected) = input.expected_revision {
            if expected != cfg.revision {
                return Err((
                    StatusCode::CONFLICT,
                    "proxy_conflict",
                    "Network proxy settings changed in another window. Reload and retry.".into(),
                ));
            }
        }

        let prev_mode = cfg.mode;
        let next_mode = input.mode;
        let mut next_cfg = cfg.clone();
        next_cfg.mode = next_mode;

        match next_mode {
            ProxyMode::Manual => {
                let manual_in = input.manual.ok_or_else(|| {
                    (
                        StatusCode::BAD_REQUEST,
                        "invalid_proxy_url",
                        "Manual proxy settings are required in manual mode".to_string(),
                    )
                })?;
                let parsed = split_proxy_url(&manual_in.url).map_err(|e| {
                    (StatusCode::BAD_REQUEST, e.code, e.message)
                })?;
                if is_self_proxy(&parsed.host, parsed.port, self.broker_port()) {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        "invalid_proxy_url",
                        "Proxy URL cannot point to Crewden's own local proxy port".into(),
                    ));
                }
                let has_separate = manual_in
                    .username
                    .as_deref()
                    .map(|u| !u.trim().is_empty())
                    .unwrap_or(false)
                    || manual_in.password.as_deref().map(|p| !p.is_empty()).unwrap_or(false)
                    || manual_in.clear_password.unwrap_or(false);
                if parsed.has_credentials && has_separate {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        "invalid_proxy_credentials",
                        "Conflicting proxy credentials: provide credentials either in the URL or in separate fields, not both".into(),
                    ));
                }

                let (final_user, final_pass) = if parsed.has_credentials {
                    (
                        parsed.username.unwrap_or_default(),
                        parsed.password.unwrap_or_default(),
                    )
                } else {
                    if let Some(ref u) = manual_in.username {
                        validate_credential_component(u)
                            .map_err(|e| (StatusCode::BAD_REQUEST, e.code, e.message))?;
                    }
                    let raw_pass = manual_in.password.as_deref().unwrap_or("");
                    validate_credential_component(raw_pass)
                        .map_err(|e| (StatusCode::BAD_REQUEST, e.code, e.message))?;

                    let u = match manual_in.username {
                        Some(ref val) => val.trim().to_string(),
                        None => cfg.manual.username.clone(),
                    };
                    let cleared_prev_user = manual_in.username.is_some()
                        && u.is_empty()
                        && !cfg.manual.username.is_empty();
                    let p = if !raw_pass.is_empty() {
                        raw_pass.to_string()
                    } else if manual_in.clear_password.unwrap_or(false) || cleared_prev_user {
                        String::new()
                    } else {
                        cfg.manual.password.clone()
                    };
                    (u, p)
                };

                if manual_in.no_proxy.contains('\0') {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        "invalid_proxy_url",
                        "Invalid NO_PROXY value".into(),
                    ));
                }
                next_cfg.manual = StoredManualProxy {
                    url: parsed.origin,
                    username: final_user,
                    password: final_pass,
                    no_proxy: manual_in.no_proxy.trim().to_string(),
                };
            }
            ProxyMode::System | ProxyMode::Direct => {
                // Leaving manual mode clears saved manual proxy password (spec requirement).
                if prev_mode == ProxyMode::Manual {
                    next_cfg.manual.password.clear();
                }
                if next_mode == ProxyMode::System {
                    if let Some(sys_auth) = input.system_auth {
                        let parsed = validate_proxy_origin(&sys_auth.proxy_url)
                            .map_err(|e| (StatusCode::BAD_REQUEST, e.code, e.message))?;
                        let matches_active_or_407 = {
                            let sys = self.system_observed.read().unwrap();
                            let matches_sys = sys.enabled
                                && [
                                    sys.http_url.as_deref(),
                                    sys.https_url.as_deref(),
                                    sys.socks_url.as_deref(),
                                ]
                                .into_iter()
                                .flatten()
                                .any(|origin| origin == parsed.origin);
                            let matches_auth = self.auth_required.read().unwrap().as_ref().is_some_and(
                                |a| a.source == AuthSource::System && a.proxy_url == parsed.origin,
                            );
                            matches_sys || matches_auth
                        };
                        if !matches_active_or_407 {
                            return Err((
                                StatusCode::BAD_REQUEST,
                                "system_proxy_origin_mismatch",
                                "System proxy origin no longer matches the active OS proxy or pending 407 prompt".into(),
                            ));
                        }
                        let existing_cred = cfg
                            .system_credentials
                            .get(&parsed.origin)
                            .cloned()
                            .unwrap_or_default();
                        if let Some(ref u) = sys_auth.username {
                            validate_credential_component(u)
                                .map_err(|e| (StatusCode::BAD_REQUEST, e.code, e.message))?;
                        }
                        let raw_pass = sys_auth.password.as_deref().unwrap_or("");
                        validate_credential_component(raw_pass)
                            .map_err(|e| (StatusCode::BAD_REQUEST, e.code, e.message))?;

                        let u = match sys_auth.username {
                            Some(ref val) => val.trim().to_string(),
                            None => existing_cred.username.clone(),
                        };
                        let cleared_prev_user = sys_auth.username.is_some()
                            && u.is_empty()
                            && !existing_cred.username.is_empty();
                        let p = if !raw_pass.is_empty() {
                            raw_pass.to_string()
                        } else if sys_auth.clear_password.unwrap_or(false) || cleared_prev_user {
                            String::new()
                        } else {
                            existing_cred.password.clone()
                        };

                        if u.is_empty() && p.is_empty() {
                            next_cfg.system_credentials.remove(&parsed.origin);
                        } else {
                            next_cfg.system_credentials.insert(
                                parsed.origin.clone(),
                                StoredOriginCredential {
                                    username: u,
                                    password: p,
                                },
                            );
                        }
                    }
                }
            }
        }

        next_cfg.revision = cfg.revision + 1;
        write_private_json(&network_proxy_config_path(&self.paths), &next_cfg).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "proxy_save_failed",
                redact_url_credentials(&e),
            )
        })?;
        *cfg = next_cfg;
        drop(cfg);

        // Clear stale 407 banner on mode switch or credential save.
        *self.auth_required.write().unwrap() = None;
        self.notify_context_updated();
        Ok(self.snapshot_json())
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ManualProxyInput {
    pub url: String,
    #[serde(default)]
    pub no_proxy: String,
    pub username: Option<String>,
    pub password: Option<String>,
    pub clear_password: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SystemProxyAuthInput {
    pub proxy_url: String,
    pub username: Option<String>,
    pub password: Option<String>,
    pub clear_password: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateNetworkProxyBody {
    pub expected_revision: Option<i64>,
    pub mode: ProxyMode,
    pub manual: Option<ManualProxyInput>,
    pub system_auth: Option<SystemProxyAuthInput>,
}

/// `GET /desktop/v1/network-proxy`
pub async fn get_network_proxy(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    Json(state.network_proxy.snapshot_json()).into_response()
}

/// `PUT /desktop/v1/network-proxy`
pub async fn put_network_proxy(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<UpdateNetworkProxyBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    match state.network_proxy.update_config(body) {
        Ok(snapshot) => {
            // Rebuild Desktop's pooled HTTP client so idle keep-alive tunnels drop immediately.
            state.rebuild_http_client();
            Json(snapshot).into_response()
        }
        Err((status, code, message)) => {
            let safe_msg = redact_url_credentials(&message);
            (
                status,
                Json(json!({
                    "detail": safe_msg,
                    "code": code,
                    "error_code": code,
                })),
            )
                .into_response()
        }
    }
}

#[derive(Debug, Clone)]
pub enum WsConnectError {
    /// Upstream explicitly rejected the WebSocket upgrade with an HTTP status (e.g., 429 or 503).
    HttpRejected {
        status: u16,
        retry_after: Option<u64>,
        detail: String,
    },
    /// Transport, DNS, TLS, proxy tunnel, or protocol failure.
    Transport(String),
}

impl std::fmt::Display for WsConnectError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::HttpRejected { detail, .. } | Self::Transport(detail) => f.write_str(detail),
        }
    }
}

fn map_tungstenite_connect_error(
    prefix: &str,
    err: tokio_tungstenite::tungstenite::Error,
) -> WsConnectError {
    if let tokio_tungstenite::tungstenite::Error::Http(resp) = err {
        let status = resp.status().as_u16();
        let retry_after = resp
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok()?.trim().parse::<u64>().ok())
            .filter(|s| *s > 0);
        return WsConnectError::HttpRejected {
            status,
            retry_after,
            detail: format!("Upstream rejected WebSocket upgrade with HTTP {status}"),
        };
    }
    WsConnectError::Transport(format!("{prefix}: {err}"))
}

#[allow(dead_code)]
pub fn ws_request_from_url(url: &str, origin: Option<&str>) -> Result<WsRequest<()>, String> {
    let mut req = url
        .into_client_request()
        .map_err(|e| format!("Invalid WebSocket URL: {e}"))?;
    if let Some(orig) = origin {
        if let Ok(hv) = tokio_tungstenite::tungstenite::http::HeaderValue::from_str(orig) {
            req.headers_mut().insert("Origin", hv);
        }
    }
    Ok(req)
}

#[cfg(test)]
mod tests;
