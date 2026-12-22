use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use url::Url;

#[derive(Debug, Clone, Default)]
pub struct DesktopCliOptions {
    pub isolated_root: Option<PathBuf>,
    pub background: bool,
    pub stop: bool,
    pub headless_host: bool,
    pub prepare_seed: bool,
    pub im_origin: Option<String>,
    pub deep_link_url: Option<String>,
    pub seed_archives_dir: Option<PathBuf>,
    pub dev_repo_root: Option<PathBuf>,
}

impl DesktopCliOptions {
    pub fn parse_from<I, S>(args: I) -> Result<Self, String>
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let mut opts = DesktopCliOptions::default();
        let vec: Vec<String> = args.into_iter().map(Into::into).collect();
        let mut idx = 1;
        while idx < vec.len() {
            let arg = &vec[idx];
            match arg.as_str() {
                "--isolated-root" => {
                    idx += 1;
                    let val = vec
                        .get(idx)
                        .ok_or_else(|| "--isolated-root requires a directory path".to_string())?;
                    opts.isolated_root = Some(PathBuf::from(val));
                }
                "--background" => {
                    opts.background = true;
                }
                "--stop" => {
                    opts.stop = true;
                }
                "--prepare-seed" => opts.prepare_seed = true,
                "--headless-host" => {
                    opts.headless_host = true;
                }
                "--im-origin" => {
                    idx += 1;
                    let val = vec
                        .get(idx)
                        .ok_or_else(|| "--im-origin requires an HTTP(S) URL".to_string())?;
                    opts.im_origin = Some(normalize_im_origin(val)?);
                }
                "--seed-archives-dir" => {
                    idx += 1;
                    let val = vec
                        .get(idx)
                        .ok_or_else(|| "--seed-archives-dir requires a path".to_string())?;
                    opts.seed_archives_dir = Some(PathBuf::from(val));
                }
                "--dev-repo-root" => {
                    idx += 1;
                    let val = vec
                        .get(idx)
                        .ok_or_else(|| "--dev-repo-root requires a path".to_string())?;
                    opts.dev_repo_root = Some(PathBuf::from(val));
                }
                other if other.starts_with("crewden-desktop://") => {
                    opts.deep_link_url = Some(other.to_string());
                }
                _ => {}
            }
            idx += 1;
        }
        Ok(opts)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImOriginSecurity {
    Https,
    LoopbackHttp,
    PrivateHttp,
    RejectedPublicHttp,
}

impl ImOriginSecurity {
    pub fn is_cleartext_http(self) -> bool {
        matches!(self, Self::LoopbackHttp | Self::PrivateHttp | Self::RejectedPublicHttp)
    }
}

/// Classify an IM server origin using strict IPv4/IPv6 literal parsing and reserved-domain rules.
///
/// Official and other public hosts always reject cleartext `http://`.
pub fn classify_im_origin(raw: &str) -> Result<(String, ImOriginSecurity), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("IM server URL cannot be empty".to_string());
    }
    // Reject non-standard leading-zero IPv4 octets before `Url::parse` normalizes them as octal.
    if let Some(after_scheme) = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"))
    {
        let authority = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
        let host_part = authority.split(':').next().unwrap_or("");
        if !host_part.is_empty()
            && host_part.split('.').count() == 4
            && host_part.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            && host_part
                .split('.')
                .any(|seg| seg.len() > 1 && seg.starts_with('0'))
        {
            return Err("IPv4 octets must not use leading zeros".to_string());
        }
    }
    let parsed = Url::parse(trimmed).map_err(|_| "Invalid IM server URL".to_string())?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Only http:// and https:// IM server URLs are supported".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("IM server URL must not embed credentials".to_string());
    }
    if parsed.query().is_some()
        || parsed.fragment().is_some()
        || (parsed.path() != "/" && !parsed.path().is_empty())
    {
        return Err("IM server URL must not include a subpath, query, or fragment".to_string());
    }
    let host_str = parsed
        .host_str()
        .ok_or_else(|| "IM server URL must include a host".to_string())?;
    let lower_host = host_str.to_ascii_lowercase();
    let mut origin = format!("{}://{}", parsed.scheme(), lower_host);
    if let Some(port) = parsed.port() {
        origin.push_str(&format!(":{}", port));
    }

    if parsed.scheme() == "https" {
        return Ok((origin, ImOriginSecurity::Https));
    }
    if lower_host == "crewden.work" || lower_host.ends_with(".crewden.work") {
        return Ok((origin, ImOriginSecurity::RejectedPublicHttp));
    }

    match parsed.host() {
        Some(url::Host::Ipv4(ipv4)) => {
            if ipv4.is_loopback() {
                Ok((origin, ImOriginSecurity::LoopbackHttp))
            } else if ipv4.is_private() {
                Ok((origin, ImOriginSecurity::PrivateHttp))
            } else {
                Ok((origin, ImOriginSecurity::RejectedPublicHttp))
            }
        }
        Some(url::Host::Ipv6(ipv6)) => {
            if ipv6.is_loopback() {
                Ok((origin, ImOriginSecurity::LoopbackHttp))
            } else {
                let seg0 = ipv6.segments()[0];
                if (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80 {
                    Ok((origin, ImOriginSecurity::PrivateHttp))
                } else {
                    Ok((origin, ImOriginSecurity::RejectedPublicHttp))
                }
            }
        }
        Some(url::Host::Domain(domain)) => {
            let d = domain.to_ascii_lowercase();
            if d == "localhost" {
                Ok((origin, ImOriginSecurity::LoopbackHttp))
            } else if d.ends_with(".local") && d.len() > ".local".len() && !d.starts_with('.') {
                Ok((origin, ImOriginSecurity::PrivateHttp))
            } else {
                Ok((origin, ImOriginSecurity::RejectedPublicHttp))
            }
        }
        None => Err("IM server URL must include a host".to_string()),
    }
}

/// Normalize and validate an IM server origin (`https://...`, loopback `http://...`, or RFC1918/RFC4193/`.local` private `http://...`).
pub fn normalize_im_origin(raw: &str) -> Result<String, String> {
    let (origin, security) = classify_im_origin(raw)?;
    if security == ImOriginSecurity::RejectedPublicHttp {
        return Err(
            "官方与公网 IM 服务必须使用 https:// 加密连接（仅本机回环或局域网私有地址允许 http://）"
                .to_string(),
        );
    }
    Ok(origin)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeepLinkConnectOutcome {
    NotConnectUrl,
    Valid {
        origin: String,
        is_cleartext_http: bool,
        pairing_code: Option<String>,
        pairing_kind: Option<String>,
    },
    RejectedPublicHttp {
        attempted_origin: String,
    },
    Invalid(String),
}

/// Classify `crewden-desktop://connect?origin=<encoded>` or `crewden-desktop://pair(-node)?im=<encoded>&code=<code>` without mutating saved configuration.
pub fn classify_deep_link_connect(raw: &str) -> DeepLinkConnectOutcome {
    let Ok(parsed) = Url::parse(raw.trim()) else {
        return DeepLinkConnectOutcome::Invalid("Malformed crewden-desktop:// URL".to_string());
    };
    if parsed.scheme() != "crewden-desktop" {
        return DeepLinkConnectOutcome::NotConnectUrl;
    }
    let host_action = parsed.host_str().unwrap_or("");
    let path_action = parsed.path().trim_matches('/');
    let action = if !host_action.is_empty() {
        host_action
    } else {
        path_action
    };

    if action == "connect" {
        for (k, v) in parsed.query_pairs() {
            if k == "origin" {
                return match classify_im_origin(&v) {
                    Ok((origin, ImOriginSecurity::RejectedPublicHttp)) => {
                        DeepLinkConnectOutcome::RejectedPublicHttp {
                            attempted_origin: origin,
                        }
                    }
                    Ok((origin, security)) => DeepLinkConnectOutcome::Valid {
                        origin,
                        is_cleartext_http: security.is_cleartext_http(),
                        pairing_code: None,
                        pairing_kind: None,
                    },
                    Err(reason) => DeepLinkConnectOutcome::Invalid(reason),
                };
            }
        }
        return DeepLinkConnectOutcome::Invalid("Missing origin parameter".to_string());
    }

    if action == "pair-node" || action == "pair" {
        let mut im_param: Option<String> = None;
        let mut code_param: Option<String> = None;
        let mut kind_param: Option<String> = None;
        for (k, v) in parsed.query_pairs() {
            match k.as_ref() {
                "im" => im_param = Some(v.into_owned()),
                "origin" if im_param.is_none() => im_param = Some(v.into_owned()),
                "code" => code_param = Some(v.into_owned()),
                "kind" => kind_param = Some(v.into_owned()),
                _ => {}
            }
        }
        let Some(raw_im) = im_param else {
            return DeepLinkConnectOutcome::Invalid("Missing im parameter".to_string());
        };
        let (origin, security) = match classify_im_origin(&raw_im) {
            Ok((origin, ImOriginSecurity::RejectedPublicHttp)) => {
                return DeepLinkConnectOutcome::RejectedPublicHttp {
                    attempted_origin: origin,
                };
            }
            Ok(pair) => pair,
            Err(reason) => return DeepLinkConnectOutcome::Invalid(reason),
        };
        let Some(raw_code) = code_param else {
            return DeepLinkConnectOutcome::Invalid("Missing code parameter".to_string());
        };
        let trimmed_code = raw_code.trim();
        let code_chars = trimmed_code.chars().count();
        if !(4..=128).contains(&code_chars) || trimmed_code.chars().any(char::is_control) {
            return DeepLinkConnectOutcome::Invalid("Invalid pairing code parameter".to_string());
        }
        let resolved_kind = if action == "pair-node" {
            "node".to_string()
        } else if let Some(ref k) = kind_param {
            match k.trim() {
                "node" => "node".to_string(),
                "client" | "" => "client".to_string(),
                _ => {
                    return DeepLinkConnectOutcome::Invalid(
                        "Invalid pairing kind parameter".to_string(),
                    );
                }
            }
        } else {
            "client".to_string()
        };
        return DeepLinkConnectOutcome::Valid {
            origin,
            is_cleartext_http: security.is_cleartext_http(),
            pairing_code: Some(trimmed_code.to_string()),
            pairing_kind: Some(resolved_kind),
        };
    }

    DeepLinkConnectOutcome::NotConnectUrl
}

/// Parse `crewden-desktop://connect?origin=<encoded>` safely, rejecting public cleartext HTTP or bad schemes.
pub fn parse_deep_link_origin(raw: &str) -> Result<Option<String>, String> {
    match classify_deep_link_connect(raw) {
        DeepLinkConnectOutcome::NotConnectUrl => Ok(None),
        DeepLinkConnectOutcome::Valid { origin, .. } => Ok(Some(origin)),
        DeepLinkConnectOutcome::RejectedPublicHttp { attempted_origin } => Err(format!(
            "Deep-link origin {} must use https://",
            attempted_origin
        )),
        DeepLinkConnectOutcome::Invalid(reason) => Err(reason),
    }
}

/// Extract the account/service scope and app-relative destination of a native notification.
pub(crate) fn parse_notification_link(raw: &str) -> Result<Option<(String, String)>, String> {
    let parsed = Url::parse(raw.trim()).map_err(|_| "Malformed crewden-desktop:// URL".to_string())?;
    if parsed.scheme() != "crewden-desktop" {
        return Ok(None);
    }
    let action = parsed.host_str().unwrap_or("");
    if action != "open" && parsed.path().trim_matches('/') != "open" {
        return Ok(None);
    }
    let mut scope = None;
    let mut route = None;
    for (key, value) in parsed.query_pairs() {
        match key.as_ref() {
            "notification_scope" => scope = Some(value.into_owned()),
            "route" => {
                let path = value.trim();
                if !path.starts_with('/') || path.starts_with("//") || path.contains('\\') || path.chars().any(char::is_control) {
                    return Err("Deep-link route must be a safe app-relative path".to_string());
                }
                route = Some(path.to_owned());
            }
            _ => {}
        }
    }
    // Legacy Windows toasts carried a bare route. Its original account cannot be recovered.
    Ok(scope.zip(route))
}

pub fn current_desktop_platform_id() -> &'static str {
    if cfg!(target_os = "windows") {
        "win32-x64"
    } else {
        "darwin-arm64"
    }
}

pub fn random_hex_token(bytes_len: usize) -> String {
    let mut buf = vec![0u8; bytes_len];
    rand::thread_rng().fill_bytes(&mut buf);
    hex_encode(&buf)
}

pub fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

pub fn sha256_hex(input: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input);
    hex_encode(&hasher.finalize())
}

#[cfg(windows)]
fn installed_data_root() -> Result<Option<PathBuf>, String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let result = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Crewden\Desktop")
        .and_then(|key| key.get_value::<std::ffi::OsString, _>("DataRoot"));
    match result {
        Ok(root) => Ok(Some(PathBuf::from(root))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Cannot read Crewden Desktop storage location: {e}")),
    }
}

#[derive(Debug, Clone)]
pub struct DesktopPaths {
    pub desktop_home: PathBuf,
    pub nano_install_root: PathBuf,
    legacy_connections: Option<PathBuf>,
    pub webview_data_dir: PathBuf,
    pub test_autostart_dir: Option<PathBuf>,
}

impl DesktopPaths {
    pub fn resolve(cli: &DesktopCliOptions) -> Result<Self, String> {
        if let Some(ref root) = cli.isolated_root {
            let abs = if root.is_absolute() {
                root.clone()
            } else {
                std::env::current_dir()
                    .map_err(|e| e.to_string())?
                    .join(root)
            };
            let desktop_home = abs.join("desktop");
            let nano_install_root = abs.join("nano");
            let webview_data_dir = abs.join("webview");
            let autostart_dir = abs.join("autostart");
            fs::create_dir_all(&desktop_home).map_err(|e| e.to_string())?;
            fs::create_dir_all(&nano_install_root).map_err(|e| e.to_string())?;
            fs::create_dir_all(&autostart_dir).map_err(|e| e.to_string())?;
            return Ok(Self {
                desktop_home,
                nano_install_root,
                webview_data_dir,
                legacy_connections: None,
                test_autostart_dir: Some(autostart_dir),
            });
        }

        let home = home_dir().ok_or_else(|| "Cannot determine user home directory".to_string())?;
        #[cfg(windows)]
        let data = installed_data_root()?;
        #[cfg(not(windows))]
        let data: Option<PathBuf> = None;
        let local_app_data = if cfg!(target_os = "windows") {
            Some(
                std::env::var("LOCALAPPDATA")
                    .map(PathBuf::from)
                    .unwrap_or_else(|_| home.join("AppData").join("Local")),
            )
        } else {
            None
        };
        let desktop_home = if let Ok(env_home) = std::env::var("CREWDEN_DESKTOP_HOME") {
            PathBuf::from(env_home)
        } else if let Some(ref root) = data {
            root.join("desktop")
        } else if let Some(ref lad) = local_app_data {
            lad.join("CrewdenDesktop")
        } else {
            home.join("Library")
                .join("Application Support")
                .join("CrewdenDesktop")
        };

        let webview_data_dir = if let Some(env_wv) = std::env::var("CREWDEN_WEBVIEW_DATA_DIR")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
        {
            PathBuf::from(env_wv)
        } else if let Some(ref root) = data {
            root.join("webview")
        } else if let Some(ref lad) = local_app_data {
            lad.join("work.crewden.desktop")
        } else {
            home.join("Library")
                .join("Caches")
                .join("work.crewden.desktop")
        };

        let default_nano = home.join(".nanoassistant");
        let (nano_install_root, legacy_connections) = match (std::env::var_os("NANO_INSTALL_ROOT"), data) {
            (Some(root), _) => (PathBuf::from(root), None),
            (None, Some(root)) => (root.join("nano"), Some(default_nano.join("connections"))),
            (None, None) => (default_nano, None),
        };

        let test_autostart_dir = std::env::var("NANO_TEST_AUTOSTART_DIR")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from);

        fs::create_dir_all(&desktop_home).map_err(|e| e.to_string())?;
        if let Some(ref d) = test_autostart_dir {
            fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        Ok(Self {
            desktop_home,
            nano_install_root,
            legacy_connections,
            webview_data_dir,
            test_autostart_dir,
        })
    }

    pub fn host_config_path(&self) -> PathBuf {
        self.desktop_home.join("host-config.json")
    }

    pub fn host_state_path(&self) -> PathBuf {
        self.desktop_home.join("host-state.json")
    }

    pub fn sessions_path(&self) -> PathBuf {
        self.desktop_home.join("sessions.json")
    }

    pub fn open_actions_log_path(&self) -> PathBuf {
        self.desktop_home.join("open-actions.jsonl")
    }

    pub fn notifications_log_path(&self) -> PathBuf {
        self.desktop_home.join("notifications.jsonl")
    }

    pub fn seed_marker_path(&self) -> PathBuf {
        self.desktop_home.join("seed-current.json")
    }

    pub fn desktop_defaults_path(&self) -> PathBuf {
        self.desktop_home.join("desktop-defaults.json")
    }

    pub fn instance_lock_path(&self) -> PathBuf {
        self.desktop_home.join("instance.lock")
    }

    pub fn host_log_path(&self) -> PathBuf {
        self.desktop_home.join("desktop-host.log")
    }

    pub fn updater_prefs_path(&self) -> PathBuf {
        self.desktop_home.join("updater-prefs.json")
    }

    pub fn desktop_ui_active_path(&self) -> PathBuf {
        self.desktop_home.join("desktop-ui-active.json")
    }

    pub fn webview_ui_cache_marker_path(&self) -> PathBuf {
        self.desktop_home.join("webview-ui-cache.json")
    }

    pub fn exports_dir(&self) -> PathBuf {
        self.desktop_home.join("exports")
    }

    pub fn is_isolated_autostart(&self) -> bool {
        self.test_autostart_dir.is_some()
    }

    pub fn solo_im_data_dir(&self) -> PathBuf {
        self.nano_install_root.join("solo-im")
    }

    pub fn solo_im_db_path(&self) -> PathBuf {
        self.solo_im_data_dir().join("im_service.sqlite3")
    }

    pub fn solo_im_uploads_dir(&self) -> PathBuf {
        self.solo_im_data_dir().join("uploads")
    }

    pub fn solo_im_pid_path(&self) -> PathBuf {
        self.solo_im_data_dir().join(".solo-im.pid")
    }

    pub fn solo_im_log_path(&self) -> PathBuf {
        self.solo_im_data_dir().join("im-server.log")
    }

    pub fn solo_connection_dir(&self) -> PathBuf {
        self.nano_install_root.join("connections").join("solo-local")
    }

    pub fn connection_dir_for_key(&self, storage_key: &str) -> Result<PathBuf, String> {
        self.connection_dir(storage_key)
    }

    pub fn connection_dir(&self, key_or_origin: &str) -> Result<PathBuf, String> {
        if key_or_origin == SOLO_STORAGE_KEY {
            return Ok(self.solo_connection_dir());
        }
        let normalized = if lan_id(key_or_origin).is_some() {
            key_or_origin.to_string()
        } else {
            normalize_im_origin(key_or_origin)?
        };
        let hash = &sha256_hex(normalized.as_bytes())[..16];
        let selected = self.nano_install_root.join("connections").join(&hash);
        if let Some(legacy) = &self.legacy_connections {
            let old = legacy.join(hash);
            if !selected.join("config.yaml").is_file() && old.join("config.yaml").is_file() {
                return Ok(old);
            }
        }
        Ok(selected)
    }

    /// Include taken-over remote nodes, never an unrelated installation's Solo or active pointers.
    pub(crate) fn connection_entries(&self) -> std::io::Result<impl Iterator<Item = std::io::Result<fs::DirEntry>>> {
        let current = self.nano_install_root.join("connections");
        let entries = match fs::read_dir(&current) {
            Ok(entries) => Some(entries),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        let mut all: Vec<_> = entries.into_iter().flatten().collect();
        if let Some(legacy) = &self.legacy_connections {
            let versions = self.desktop_home.join("versions");
            for entry in fs::read_dir(legacy).into_iter().flatten().flatten() {
                let name = entry.file_name();
                if name == "solo-local" || current.join(&name).join("config.yaml").is_file() {
                    continue;
                }
                let Some(ptr) = fs::read(entry.path().join(".desktop-active.json")).ok()
                    .and_then(|raw| serde_json::from_slice::<serde_json::Value>(&raw).ok()) else { continue };
                if ptr["managed_by"] == "crewden-desktop" &&
                    ptr["version_root"].as_str().and_then(|v| Path::new(v).parent()) == Some(&versions) {
                    all.push(Ok(entry));
                }
            }
        }
        Ok(all.into_iter())
    }

    pub fn connection_config_path(&self, key_or_origin: &str) -> Result<PathBuf, String> {
        Ok(self.connection_dir(key_or_origin)?.join("config.yaml"))
    }

    pub fn desktop_active_path(&self, key_or_origin: &str) -> Result<PathBuf, String> {
        Ok(self.connection_dir(key_or_origin)?.join(".desktop-active.json"))
    }
}

/// Platform-parameterized local IPC endpoint resolver verified against `src/IM/shared/local-ipc-endpoint-test-cases.json`.
pub fn local_node_bridge_endpoint_for_platform(
    config_str: &str,
    is_windows: bool,
    tmpdir: &str,
) -> String {
    if is_windows {
        let digest = &sha256_hex(config_str.to_lowercase().as_bytes())[..24];
        return format!(r"\\.\pipe\crewden-desktop-node-{}", digest);
    }
    let digest = &sha256_hex(config_str.as_bytes())[..20];
    let parent = config_str
        .rsplit_once('/')
        .map(|(dir, _)| if dir.is_empty() { "/" } else { dir })
        .unwrap_or("/tmp");
    let candidate = if parent == "/" {
        "/.desktop-node.sock".to_string()
    } else {
        format!("{}/.desktop-node.sock", parent)
    };
    if candidate.as_bytes().len() <= 96 {
        return candidate;
    }
    format!(
        "{}/crewden-node-{}.sock",
        tmpdir.trim_end_matches('/'),
        digest
    )
}

/// Strip Windows extended-length verbatim path prefixes (`\\?\UNC\server\share\...` ->
/// `\\server\share\...`, `\\?\C:\...` -> `C:\...`) returned by `std::fs::canonicalize`
/// so path hashing matches Node.js `fs.promises.realpath`.
pub(crate) fn strip_windows_verbatim_prefix(raw: &str) -> String {
    if raw
        .as_bytes()
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(br"\\?\UNC\"))
    {
        return format!(r"\\{}", &raw[8..]);
    }
    if raw.starts_with(r"\\?\") && raw.as_bytes().get(5) == Some(&b':') {
        return raw[4..].to_string();
    }
    raw.to_string()
}

fn canonicalize_config_path_for_bridge(config_path: &Path) -> PathBuf {
    if let Ok(canonical) = fs::canonicalize(config_path) {
        return canonical;
    }
    if let (Some(parent), Some(file_name)) = (config_path.parent(), config_path.file_name()) {
        if let Ok(canonical_parent) = fs::canonicalize(parent) {
            return canonical_parent.join(file_name);
        }
    }
    config_path.to_path_buf()
}

/// Exact counterpart to `localNodeBridgeEndpoint` in `apps/node/src/platform-io.ts`.
pub fn local_node_bridge_endpoint(config_path: &Path) -> String {
    let resolved = canonicalize_config_path_for_bridge(config_path);
    let raw = resolved.to_string_lossy();
    let config_str = if cfg!(target_os = "windows") {
        strip_windows_verbatim_prefix(&raw)
    } else {
        raw.into_owned()
    };
    let tmp = std::env::var("TMPDIR").unwrap_or_else(|_| "/tmp".to_string());
    local_node_bridge_endpoint_for_platform(&config_str, cfg!(target_os = "windows"), &tmp)
}

pub fn home_dir() -> Option<PathBuf> {
    if cfg!(target_os = "windows") {
        std::env::var("USERPROFILE").ok().map(PathBuf::from)
    } else {
        std::env::var("HOME").ok().map(PathBuf::from)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DesktopDefaultsFile {
    #[serde(default)]
    pub default_im_origin: Option<String>,
    #[serde(default)]
    pub trusted_release_base_url: Option<String>,
    #[serde(default)]
    pub allow_private_http_release_base: Option<bool>,
    #[serde(default)]
    pub usage_receiver_url: Option<String>,
    #[serde(default)]
    pub usage_channel: Option<String>,
    #[serde(default)]
    pub usage_write_token: Option<String>,
    #[serde(default)]
    pub usage_allow_private_http: Option<bool>,
}

/// Resolve only explicit statistics metadata; malformed configuration disables reporting.
/// This does not grant consent and never derives a receiver from a connected workspace.
pub fn resolve_usage_distribution(paths: &DesktopPaths, seed_dir: Option<&Path>) -> Option<(String, String, bool, String)> {
    let mut candidates = vec![paths.desktop_defaults_path()];
    if let Some(dir) = seed_dir { candidates.push(dir.join("desktop-defaults.json")); }
    for path in candidates {
        let Ok(raw) = fs::read_to_string(path) else { continue };
        let Ok(defaults) = serde_json::from_str::<DesktopDefaultsFile>(&raw) else { return None };
        let Some(receiver) = defaults.usage_receiver_url else { continue };
        let url = url::Url::parse(receiver.trim()).ok()?;
        if url.path() != crate::host_server::desktop_http::USAGE_INGEST.path { return None; }
        if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() { return None; }
        let (_, security) = classify_im_origin(url.origin().ascii_serialization().as_str()).ok()?;
        let private_http = matches!(security, ImOriginSecurity::LoopbackHttp | ImOriginSecurity::PrivateHttp);
        if security != ImOriginSecurity::Https && !(private_http && defaults.usage_allow_private_http == Some(true)) { return None; }
        let channel = defaults.usage_channel.unwrap_or_else(|| "official".to_string());
        if channel.is_empty() || channel.len() > 80 || !channel.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)) { return None; }
        let token = defaults.usage_write_token.unwrap_or_default();
        if token.len() > 512 || token.chars().any(char::is_control) { return None; }
        return Some((url.to_string(), channel, private_http, token));
    }
    None
}

/// Resolve an explicitly preset IM origin from `<desktop_home>/desktop-defaults.json`,
/// bundled `seed-archives/desktop-defaults.json`, or `CREWDEN_DEFAULT_IM_ORIGIN` (returning `None` for generic official installs).
pub fn resolve_preset_default_im_origin(paths: &DesktopPaths, seed_dir: Option<&Path>) -> Option<String> {
    let mut candidate_paths = vec![paths.desktop_defaults_path()];
    if let Some(dir) = seed_dir {
        candidate_paths.push(dir.join("desktop-defaults.json"));
    }
    for p in candidate_paths {
        if let Ok(raw) = fs::read_to_string(&p) {
            if let Ok(defaults) = serde_json::from_str::<DesktopDefaultsFile>(&raw) {
                if let Some(ref origin) = defaults.default_im_origin {
                    if let Ok(normalized) = normalize_im_origin(origin) {
                        return Some(normalized);
                    }
                }
            }
        }
    }
    std::env::var("CREWDEN_DEFAULT_IM_ORIGIN")
        .ok()
        .and_then(|v| normalize_im_origin(&v).ok())
}

pub const OFFICIAL_IM_ORIGIN: &str = "https://im.nanoim.win";

/// Resolve the default IM origin from `<desktop_home>/desktop-defaults.json`,
/// bundled `seed-archives/desktop-defaults.json`, `CREWDEN_DEFAULT_IM_ORIGIN`, or the official IM.
pub fn resolve_default_im_origin(paths: &DesktopPaths, seed_dir: Option<&Path>) -> String {
    resolve_preset_default_im_origin(paths, seed_dir)
        .unwrap_or_else(|| OFFICIAL_IM_ORIGIN.to_string())
}

pub const SOLO_STORAGE_KEY: &str = "solo://local";
pub const DEFAULT_SOLO_IM_PORT: u16 = 18011;
pub const DEFAULT_SOLO_WORKSPACE_LABEL: &str = "本机团队";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceMode {
    #[default]
    Remote,
    Solo,
}

pub type DesktopWorkspaceMode = WorkspaceMode;

impl WorkspaceMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Solo => "solo",
            Self::Remote => "remote",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedWorkspaceEntry {
    pub storage_key: String,
    pub mode: DesktopWorkspaceMode,
    pub im_origin: String,
    pub label: String,
    pub keep_alive_in_background: bool,
    pub last_used_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lan_im_id: Option<String>,
}

fn default_solo_im_port() -> u16 {
    DEFAULT_SOLO_IM_PORT
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PendingServerSwitch {
    pub target_origin: String,
    pub is_cleartext_http: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pairing_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pairing_kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersistedHostConfig {
    pub persisted_port: u16,
    pub im_origin: String,
    pub context_epoch: u64,
    #[serde(default)]
    pub workspace_mode: WorkspaceMode,
    #[serde(default = "default_solo_im_port")]
    pub solo_im_port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_remote_im_origin: Option<String>,
    #[serde(default)]
    pub solo_lan_enabled: bool,
    #[serde(default)]
    pub solo_tailscale_enabled: bool,
    #[serde(default)]
    pub workspaces_initialized: bool,
    #[serde(default)]
    pub saved_workspaces: Vec<SavedWorkspaceEntry>,
}

pub(crate) fn is_lan_uuid(id: &str) -> bool {
    uuid::Uuid::parse_str(id)
        .ok()
        .is_some_and(|parsed| parsed.get_version_num() == 4 && parsed.to_string() == id)
}

pub(crate) fn lan_id(key: &str) -> Option<&str> {
    let id = key.strip_prefix("lan://")?;
    is_lan_uuid(id).then_some(id)
}

impl PersistedHostConfig {
    /// Return the verified LAN IM UUID for `key`, whether encoded in `lan://<id>` or backfilled on a legacy workspace entry.
    pub(crate) fn lan_id_for_key<'a>(&'a self, key: &'a str) -> Option<&'a str> {
        if let Some(id) = lan_id(key) {
            return Some(id);
        }
        self.saved_workspaces
            .iter()
            .find(|w| w.storage_key == key)
            .and_then(|w| w.lan_im_id.as_deref())
            .filter(|id| is_lan_uuid(id))
    }

    /// Check whether any saved workspace (optionally excluding `exclude_key`) already owns `id`.
    pub(crate) fn has_lan_id(&self, id: &str, exclude_key: Option<&str>) -> bool {
        self.saved_workspaces.iter().any(|w| {
            exclude_key.is_none_or(|ex| w.storage_key != ex)
                && (lan_id(&w.storage_key) == Some(id) || w.lan_im_id.as_deref() == Some(id))
        })
    }

    pub(crate) fn origin_for_key(&self, key: &str) -> String {
        self.saved_workspaces.iter().find(|w| w.storage_key == key)
            .map(|w| w.im_origin.clone()).unwrap_or_else(|| key.to_string())
    }

    pub fn is_solo(&self) -> bool {
        self.workspace_mode == WorkspaceMode::Solo
    }

    pub fn storage_key(&self) -> String {
        if self.is_solo() {
            SOLO_STORAGE_KEY.to_string()
        } else {
            self.saved_workspaces
                .iter()
                .find(|w| {
                    w.mode == WorkspaceMode::Remote
                        && w.im_origin == self.im_origin
                        && (lan_id(&w.storage_key).is_some()
                            || w.lan_im_id.as_deref().is_some_and(is_lan_uuid))
                })
                .map(|w| w.storage_key.clone())
                .unwrap_or_else(|| self.im_origin.clone())
        }
    }

    /// Always return `http://127.0.0.1:<solo_im_port>`, completely decoupled from foreground `workspace_mode`.
    pub fn solo_runtime_im_origin(&self) -> String {
        let port = if self.solo_im_port > 0 {
            self.solo_im_port
        } else {
            DEFAULT_SOLO_IM_PORT
        };
        format!("http://127.0.0.1:{}", port)
    }

    pub fn runtime_im_origin(&self) -> String {
        if self.is_solo() {
            self.solo_runtime_im_origin()
        } else {
            self.im_origin.clone()
        }
    }

    pub fn default_remote_label(origin: &str) -> String {
        if let Ok(parsed) = Url::parse(origin) {
            if let Some(host) = parsed.host_str() {
                return match parsed.port() {
                    Some(port) => format!("{}:{}", host, port),
                    None => host.to_string(),
                };
            }
        }
        origin.to_string()
    }

    /// Keep `solo://local`'s `im_origin` in `saved_workspaces` synchronized with `solo_im_port`.
    pub fn sync_solo_workspace_origin(&mut self) -> bool {
        let solo_origin = self.solo_runtime_im_origin();
        let mut changed = false;
        for entry in &mut self.saved_workspaces {
            if entry.storage_key == SOLO_STORAGE_KEY && entry.im_origin != solo_origin {
                entry.im_origin = solo_origin.clone();
                changed = true;
            }
        }
        changed
    }

    /// Insert or update a saved workspace entry while preserving its cached name and `keep_alive_in_background`.
    pub fn upsert_workspace(
        &mut self,
        storage_key: &str,
        mode: DesktopWorkspaceMode,
        im_origin: &str,
        default_label: Option<&str>,
        last_used_at: u64,
    ) {
        if let Some(existing) = self
            .saved_workspaces
            .iter_mut()
            .find(|w| w.storage_key == storage_key)
        {
            existing.mode = mode;
            existing.im_origin = im_origin.to_string();
            if last_used_at > existing.last_used_at {
                existing.last_used_at = last_used_at;
            }
            return;
        }
        let label = default_label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                if mode == WorkspaceMode::Solo {
                    DEFAULT_SOLO_WORKSPACE_LABEL.to_string()
                } else {
                    Self::default_remote_label(im_origin)
                }
            });
        let entry = SavedWorkspaceEntry {
            storage_key: storage_key.to_string(),
            mode,
            im_origin: im_origin.to_string(),
            label,
            keep_alive_in_background: true,
            last_used_at,
            lan_im_id: None,
        };
        if mode == WorkspaceMode::Solo {
            self.saved_workspaces.insert(0, entry);
        } else {
            self.saved_workspaces.push(entry);
        }
    }

    /// Perform one-time migration backfill ONLY when `!self.workspaces_initialized`.
    /// Once `workspaces_initialized == true`, removed remote workspaces are never re-added on restart.
    pub fn ensure_workspaces_initialized(
        &mut self,
        solo_available: bool,
        solo_has_data: bool,
        sessions: &StoredSessionsFile,
        now_epoch: u64,
    ) -> bool {
        if self.workspaces_initialized {
            let mut changed = self.sync_solo_workspace_origin();
            if (self.is_solo() || solo_available || solo_has_data)
                && !self
                    .saved_workspaces
                    .iter()
                    .any(|w| w.storage_key == SOLO_STORAGE_KEY)
            {
                let solo_origin = self.solo_runtime_im_origin();
                let ts = if self.is_solo() {
                    now_epoch
                } else {
                    sessions
                        .by_origin
                        .get(SOLO_STORAGE_KEY)
                        .map(|s| s.updated_at)
                        .unwrap_or(1)
                };
                self.upsert_workspace(
                    SOLO_STORAGE_KEY,
                    WorkspaceMode::Solo,
                    &solo_origin,
                    Some(DEFAULT_SOLO_WORKSPACE_LABEL),
                    ts,
                );
                changed = true;
            }
            return changed;
        }

        let now = now_epoch.max(10);
        if self.is_solo()
            || solo_available
            || solo_has_data
            || sessions.by_origin.contains_key(SOLO_STORAGE_KEY)
        {
            let solo_origin = self.solo_runtime_im_origin();
            let ts = if self.is_solo() {
                now
            } else {
                sessions
                    .by_origin
                    .get(SOLO_STORAGE_KEY)
                    .map(|s| s.updated_at)
                    .unwrap_or(now.saturating_sub(1))
            };
            self.upsert_workspace(
                SOLO_STORAGE_KEY,
                WorkspaceMode::Solo,
                &solo_origin,
                Some(DEFAULT_SOLO_WORKSPACE_LABEL),
                ts,
            );
        }

        if !self.is_solo() {
            if let Ok(norm) = normalize_im_origin(&self.im_origin) {
                self.upsert_workspace(&norm, WorkspaceMode::Remote, &norm, None, now);
            }
        }

        if let Some(last_rem) = self.last_remote_im_origin.clone() {
            if let Ok(norm) = normalize_im_origin(&last_rem) {
                let ts = sessions
                    .by_origin
                    .get(&norm)
                    .map(|s| s.updated_at)
                    .unwrap_or(now.saturating_sub(2));
                self.upsert_workspace(&norm, WorkspaceMode::Remote, &norm, None, ts);
            }
        }

        let mut session_remotes: Vec<(String, u64)> = sessions
            .by_origin
            .iter()
            .filter(|(k, _)| k.as_str() != SOLO_STORAGE_KEY)
            .filter_map(|(k, v)| normalize_im_origin(k).ok().map(|norm| (norm, v.updated_at)))
            .collect();
        session_remotes.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        for (norm, updated_at) in session_remotes {
            self.upsert_workspace(&norm, WorkspaceMode::Remote, &norm, None, updated_at.max(1));
        }

        self.workspaces_initialized = true;
        true
    }

    pub fn update_workspace(
        &mut self,
        storage_key: &str,
        keep_alive_in_background: Option<bool>,
    ) -> Result<SavedWorkspaceEntry, (u16, String)> {
        let key = if lan_id(storage_key).is_some() { storage_key.to_string() } else if storage_key == SOLO_STORAGE_KEY {
            SOLO_STORAGE_KEY.to_string()
        } else {
            normalize_im_origin(storage_key).map_err(|msg| (400, msg))?
        };
        if !self.saved_workspaces.iter().any(|w| w.storage_key == key) {
            if key == SOLO_STORAGE_KEY {
                let solo_origin = self.solo_runtime_im_origin();
                self.upsert_workspace(
                    SOLO_STORAGE_KEY,
                    WorkspaceMode::Solo,
                    &solo_origin,
                    Some(DEFAULT_SOLO_WORKSPACE_LABEL),
                    1,
                );
            } else if self.storage_key() == key {
                self.upsert_workspace(&key, WorkspaceMode::Remote, &key, None, 1);
            } else {
                return Err((404, "未找到该团队".to_string()));
            }
        }
        let entry = self
            .saved_workspaces
            .iter_mut()
            .find(|w| w.storage_key == key)
            .ok_or_else(|| (404, "未找到该团队".to_string()))?;
        if let Some(keep_alive) = keep_alive_in_background {
            entry.keep_alive_in_background = keep_alive;
        }
        Ok(entry.clone())
    }

    pub fn remove_remote_workspace(&mut self, storage_key: &str) -> Result<(), (u16, String)> {
        if storage_key.trim() == SOLO_STORAGE_KEY {
            return Err((400, "本机团队为内置团队，不支持移除".to_string()));
        }
        let key = normalize_im_origin(storage_key)
            .unwrap_or_else(|_| storage_key.trim().to_string());
        if self.storage_key() == key || self.storage_key() == storage_key.trim() {
            return Err((409, "当前正在使用该空间，请先切换到其他空间后再移除".to_string()));
        }
        let prev_len = self.saved_workspaces.len();
        self.saved_workspaces
            .retain(|w| w.storage_key != key && w.storage_key != storage_key.trim());
        if self.saved_workspaces.len() == prev_len {
            return Err((404, "未找到该团队".to_string()));
        }
        if !self.is_solo() {
            self.last_remote_im_origin = Some(self.im_origin.clone());
        } else {
            self.last_remote_im_origin = self
                .saved_workspaces
                .iter()
                .filter(|w| w.mode == WorkspaceMode::Remote)
                .max_by_key(|w| w.last_used_at)
                .map(|w| w.im_origin.clone());
        }
        Ok(())
    }

    pub fn workspace_keep_alive(&self, storage_key: &str) -> bool {
        self.saved_workspaces
            .iter()
            .find(|w| w.storage_key == storage_key)
            .map(|w| w.keep_alive_in_background)
            .unwrap_or(true)
    }

    pub fn should_keep_solo_running(&self, solo_db_exists: bool) -> bool {
        self.is_solo()
            || (solo_db_exists
                && self
                    .saved_workspaces
                    .iter()
                    .any(|w| w.storage_key == SOLO_STORAGE_KEY && w.keep_alive_in_background))
    }
}

impl Default for PersistedHostConfig {
    fn default() -> Self {
        let preset = std::env::var("CREWDEN_DEFAULT_IM_ORIGIN")
            .ok()
            .and_then(|v| normalize_im_origin(&v).ok());
        let default_origin = preset
            .clone()
            .unwrap_or_else(|| OFFICIAL_IM_ORIGIN.to_string());
        Self {
            persisted_port: 0,
            im_origin: default_origin,
            context_epoch: 1,
            workspace_mode: WorkspaceMode::Remote,
            solo_im_port: DEFAULT_SOLO_IM_PORT,
            last_remote_im_origin: preset,
            solo_lan_enabled: false,
            solo_tailscale_enabled: false,
            workspaces_initialized: false,
            saved_workspaces: Vec::new(),
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostRuntimeStateFile {
    pub pid: u32,
    pub port: u16,
    pub ready: bool,
    #[serde(default = "default_true")]
    pub host_ready: bool,
    #[serde(default = "default_true")]
    pub seed_ready: bool,
    pub im_origin: String,
    pub reload_token: String,
    pub boot_nonce: String,
    #[serde(default)]
    pub workspace_mode: WorkspaceMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solo_startup_state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solo_startup_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredSessionEntry {
    pub user_id: String,
    pub owner_id: String,
    pub username: String,
    pub refresh_token: String,
    pub updated_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached_user: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StoredSessionsFile {
    pub by_origin: HashMap<String, StoredSessionEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdaterPrefsFile {
    #[serde(default = "default_true")]
    pub auto_update: bool,
}

impl Default for UpdaterPrefsFile {
    fn default() -> Self {
        Self { auto_update: true }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DesktopUiOriginPointer {
    pub version: String,
    pub sha256: String,
    pub version_root: String,
    pub updated_at_epoch: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DesktopUiActiveFile {
    #[serde(default)]
    pub origins: HashMap<String, DesktopUiOriginPointer>,
    #[serde(default)]
    pub previous_ui: HashMap<String, DesktopUiOriginPointer>,
    #[serde(default)]
    pub just_updated: HashMap<String, String>,
    #[serde(default)]
    pub rollback_blocked: HashMap<String, String>,
    #[serde(default)]
    pub deferred_auto: HashMap<String, String>,
}

pub fn write_private_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Create directory {}: {e}", parent.display()))?;
    }
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("tmp-{}-{}", std::process::id(), random_hex_token(4)));
    if let Err(e) = fs::write(&tmp, &bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Write {}: {e}", tmp.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    crate::file_io::rename_with_retry(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Rename {} to {}: {e}", tmp.display(), path.display())
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn append_private_jsonl<T: Serialize>(path: &Path, value: &T) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut line) = serde_json::to_vec(value) {
        line.push(b'\n');
        use std::io::Write;
        if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = file.write_all(&line);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
    }
}

pub(crate) const MAX_LOG_BYTES: u64 = 10 * 1024 * 1024;

pub(crate) fn prev_log_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(".prev");
    PathBuf::from(name)
}

/// Rotate `path` to `<path>.prev` when its size reaches `max_bytes`, keeping one backup.
pub(crate) fn rotate_log_if_needed(path: &Path, max_bytes: u64) {
    if max_bytes == 0 {
        return;
    }
    let Ok(meta) = fs::metadata(path) else {
        return;
    };
    if !meta.is_file() || meta.len() < max_bytes {
        return;
    }
    let prev = prev_log_path(path);
    let _ = crate::file_io::remove_file_with_retry(&prev);
    let _ = crate::file_io::rename_with_retry(path, &prev);
}

/// Read up to `max_bytes` from the tail of `path` using `SeekFrom::End`,
/// skipping any leading UTF-8 continuation bytes if the seek lands mid-character.
pub(crate) fn read_file_tail_utf8(path: &Path, max_bytes: usize) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    if max_bytes == 0 {
        return None;
    }
    let mut file = fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len == 0 {
        return None;
    }
    let to_read = usize::try_from(len.min(max_bytes as u64)).ok()?;
    let truncated = len > max_bytes as u64;
    if truncated {
        file.seek(SeekFrom::End(-(to_read as i64))).ok()?;
    }
    let mut buf = Vec::with_capacity(to_read);
    file.take(to_read as u64).read_to_end(&mut buf).ok()?;
    if buf.is_empty() {
        return None;
    }
    let mut start = 0usize;
    if truncated {
        while start < buf.len() && start < 4 && (buf[start] & 0b1100_0000) == 0b1000_0000 {
            start += 1;
        }
    }
    Some(String::from_utf8_lossy(&buf[start..]).into_owned())
}

/// Remove stale atomic-write `*.tmp-*` files left behind by prior crashed Desktop processes.
pub fn cleanup_stale_temp_files(paths: &DesktopPaths) {
    let own_prefix = format!(".tmp-{}-", std::process::id());
    let mut dirs = vec![
        paths.desktop_home.clone(),
        paths.solo_im_data_dir(),
        paths.desktop_home.join("update-offers"),
    ];
    if let Ok(entries) = paths.connection_entries() {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                dirs.push(p);
            }
        }
    }
    for dir in dirs {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name.contains(".tmp-") && !name.contains(&own_prefix) {
                let _ = crate::file_io::remove_file_with_retry(&path);
            }
        }
    }
}

pub fn append_host_log(paths: Option<&DesktopPaths>, level: &str, message: &str) -> PathBuf {
    static LOG_LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    let target = paths
        .map(|p| p.host_log_path())
        .unwrap_or_else(|| std::env::temp_dir().join("crewden-desktop-host.log"));
    if let Some(parent) = target.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let line = format!(
        "[{}] [{}] [pid={}] {}\n",
        ts,
        level,
        std::process::id(),
        message.replace('\n', " ")
    );
    use std::io::Write;
    let _guard = LOG_LOCK.get_or_init(|| std::sync::Mutex::new(())).lock();
    rotate_log_if_needed(&target, MAX_LOG_BYTES);
    if let Ok(mut file) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&target)
    {
        let _ = file.write_all(line.as_bytes());
    }
    target
}

/// Show a native OS alert dialog when `windows_subsystem = "windows"` hides stderr on fatal startup errors.
pub fn show_fatal_startup_dialog(message: &str, log_path: &Path) {
    let full_msg = format!(
        "Crewden Desktop 启动失败：{}\n\n诊断日志已写入：\n{}",
        message,
        log_path.display()
    );
    show_error_dialog(&full_msg);
}

/// Show a native OS alert dialog on a detached helper thread so main-thread window/tray callbacks never deadlock.
pub fn show_fatal_startup_dialog_async(message: String, log_path: PathBuf) {
    std::thread::spawn(move || {
        show_fatal_startup_dialog(&message, &log_path);
    });
}

pub(crate) fn show_error_dialog(full_msg: &str) {
    if std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() == Ok("1") {
        return;
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("powershell.exe")
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show($env:CREWDEN_FATAL_MSG, 'Crewden Desktop', 'OK', 'Error') | Out-Null",
            ])
            .env("CREWDEN_FATAL_MSG", &full_msg)
            .status();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("/usr/bin/osascript")
            .args([
                "-e",
                "on run argv",
                "-e",
                "display alert \"Crewden Desktop\" message (item 1 of argv) as critical",
                "-e",
                "end run",
                "--",
                &full_msg,
            ])
            .status();
    }
}

/// Non-blocking OS-exclusive single-instance lock (`flock(LOCK_EX|LOCK_NB)` on Unix, `share_mode(0)` on Windows).
pub struct InstanceLock {
    _file: fs::File,
}

impl InstanceLock {
    pub fn try_acquire(lock_path: &Path) -> Result<Option<Self>, String> {
        if let Some(parent) = lock_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            extern "C" {
                fn flock(fd: std::os::raw::c_int, operation: std::os::raw::c_int) -> std::os::raw::c_int;
            }
            const LOCK_EX: std::os::raw::c_int = 2;
            const LOCK_NB: std::os::raw::c_int = 4;
            let file = fs::OpenOptions::new()
                .create(true)
                .read(true)
                .write(true)
                .truncate(false)
                .open(lock_path)
                .map_err(|e| format!("Cannot open instance lock {}: {}", lock_path.display(), e))?;
            let rc = unsafe { flock(file.as_raw_fd(), LOCK_EX | LOCK_NB) };
            if rc == 0 {
                return Ok(Some(Self { _file: file }));
            }
            let err = std::io::Error::last_os_error();
            if err.kind() == std::io::ErrorKind::WouldBlock
                || matches!(err.raw_os_error(), Some(35) | Some(11))
            {
                return Ok(None);
            }
            Err(format!("Failed to lock {}: {}", lock_path.display(), err))
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            match fs::OpenOptions::new()
                .create(true)
                .read(true)
                .write(true)
                .share_mode(0)
                .open(lock_path)
            {
                Ok(file) => Ok(Some(Self { _file: file })),
                Err(err) if matches!(err.raw_os_error(), Some(32) | Some(33)) => Ok(None),
                Err(err) => Err(format!("Failed to lock {}: {}", lock_path.display(), err)),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_storage_preserves_only_existing_remote_connections() {
        let tmp = tempfile::tempdir().unwrap();
        let mut paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().join("selected drive")), ..Default::default()
        }).unwrap();
        let legacy = tmp.path().join("old/connections");
        paths.legacy_connections = Some(legacy.clone());
        let team = "https://one.example.com";
        let new = paths.connection_dir(team).unwrap();
        let old = legacy.join(new.file_name().unwrap());
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("config.yaml"), "old team").unwrap();
        assert_eq!(paths.connection_dir(team).unwrap(), old);
        assert!(paths.connection_dir("https://two.example.com").unwrap().starts_with(&paths.nano_install_root));
        assert!(paths.solo_im_db_path().starts_with(&paths.nano_install_root));
        assert!(paths.solo_im_uploads_dir().starts_with(&paths.nano_install_root));
        let ptr = old.join(".desktop-active.json");
        for (root, count) in [(tmp.path().join("other"), 0), (paths.desktop_home.clone(), 1)] {
            fs::write(&ptr, serde_json::json!({"managed_by":"crewden-desktop","version_root":root.join("versions/release")}).to_string()).unwrap();
            assert_eq!(paths.connection_entries().unwrap().count(), count);
        }
        fs::create_dir_all(&new).unwrap();
        fs::write(new.join("config.yaml"), "new team").unwrap();
        assert_eq!(paths.connection_dir(team).unwrap(), new);
        assert_eq!(paths.connection_entries().unwrap().count(), 1);
    }

    #[test]
    fn usage_distribution_is_explicit_and_rejects_unsafe_receivers() {
        let root = tempfile::tempdir().unwrap();
        let paths = DesktopPaths { legacy_connections:None, desktop_home:root.path().into(), nano_install_root:root.path().join("nano"), webview_data_dir:root.path().join("web"), test_autostart_dir:None };
        assert!(resolve_usage_distribution(&paths,None).is_none());
        fs::write(paths.desktop_defaults_path(), r#"{"default_im_origin":"https://im.example.com"}"#).unwrap();
        assert!(resolve_usage_distribution(&paths,None).is_none());
        fs::write(paths.desktop_defaults_path(), r#"{"usage_receiver_url":"http://10.0.0.2:8011/im/v1/usage/ingest","usage_channel":"internal"}"#).unwrap();
        assert!(resolve_usage_distribution(&paths,None).is_none());
        fs::write(paths.desktop_defaults_path(), r#"{"usage_receiver_url":"http://10.0.0.2:8011/im/v1/usage/ingest","usage_channel":"internal","usage_allow_private_http":true}"#).unwrap();
        assert_eq!(resolve_usage_distribution(&paths,None),Some(("http://10.0.0.2:8011/im/v1/usage/ingest".into(),"internal".into(),true,String::new())));
        for receiver in ["https://example.com/other", "http://public.example.com/ingest", "https://secret@example.com/ingest", "https://example.com/ingest?token=x"] {
            fs::write(paths.desktop_defaults_path(), serde_json::json!({"usage_receiver_url":receiver,"usage_allow_private_http":true}).to_string()).unwrap();
            assert!(resolve_usage_distribution(&paths,None).is_none());
        }
    }

    #[test]
    fn parses_deep_link_and_enforces_strict_origin_security() {
        let ok = parse_deep_link_origin(
            "crewden-desktop://connect?origin=https%3A%2F%2Fim.crewden.work%2F",
        )
        .unwrap();
        assert_eq!(ok.as_deref(), Some("https://im.crewden.work"));

        let loopback = parse_deep_link_origin(
            "crewden-desktop://connect?origin=http%3A%2F%2F127.0.0.1%3A18080",
        )
        .unwrap();
        assert_eq!(loopback.as_deref(), Some("http://127.0.0.1:18080"));

        // Private RFC1918 LAN HTTP is allowed as cleartext HTTP with confirmation.
        assert_eq!(
            classify_deep_link_connect(
                "crewden-desktop://connect?origin=http%3A%2F%2F10.24.8.15%3A8011"
            ),
            DeepLinkConnectOutcome::Valid {
                origin: "http://10.24.8.15:8011".to_string(),
                is_cleartext_http: true,
                pairing_code: None,
                pairing_kind: None,
            }
        );

        // `crewden-desktop://pair-node` and `crewden-desktop://pair` parse origin + pairing metadata and reject public cleartext HTTP.
        assert_eq!(
            classify_deep_link_connect(
                "crewden-desktop://pair-node?im=https%3A%2F%2Fmacbook.tail1234.ts.net&code=CRWD-1234-5678-9ABC"
            ),
            DeepLinkConnectOutcome::Valid {
                origin: "https://macbook.tail1234.ts.net".to_string(),
                is_cleartext_http: false,
                pairing_code: Some("CRWD-1234-5678-9ABC".to_string()),
                pairing_kind: Some("node".to_string()),
            }
        );
        assert_eq!(
            classify_deep_link_connect(
                "crewden-desktop://pair?im=http%3A%2F%2F192.168.1.25%3A18011&code=CRWD-AAAA-BBBB-CCCC"
            ),
            DeepLinkConnectOutcome::Valid {
                origin: "http://192.168.1.25:18011".to_string(),
                is_cleartext_http: true,
                pairing_code: Some("CRWD-AAAA-BBBB-CCCC".to_string()),
                pairing_kind: Some("client".to_string()),
            }
        );
        assert!(matches!(
            classify_deep_link_connect(
                "crewden-desktop://pair-node?im=http%3A%2F%2Fevil.example&code=CRWD-1234-5678-9ABC"
            ),
            DeepLinkConnectOutcome::RejectedPublicHttp { .. }
        ));
        assert!(matches!(
            classify_deep_link_connect(
                "crewden-desktop://pair-node?im=https%3A%2F%2Fmacbook.tail1234.ts.net"
            ),
            DeepLinkConnectOutcome::Invalid(_)
        ));

        // Public domains, official *.crewden.work, 10.evil.com, and CGNAT 100.64.x MUST reject cleartext HTTP!
        for bad in [
            "http://im.crewden.work",
            "http://sub.crewden.work:8080",
            "http://10.evil.com",
            "http://192.168.evil.com",
            "http://100.64.0.1:8011",
            "http://evil.example",
        ] {
            assert!(
                normalize_im_origin(bad).is_err(),
                "Expected {} to be rejected",
                bad
            );
            let dl = format!(
                "crewden-desktop://connect?origin={}",
                url::form_urlencoded::byte_serialize(bad.as_bytes()).collect::<String>()
            );
            assert!(matches!(
                classify_deep_link_connect(&dl),
                DeepLinkConnectOutcome::RejectedPublicHttp { .. }
            ));
        }

        // CLI parse_from must preserve deep_link_url without overwriting opts.im_origin or crashing on rejected HTTP!
        let cli = DesktopCliOptions::parse_from([
            "crewden-desktop",
            "crewden-desktop://connect?origin=http%3A%2F%2Fim.crewden.work",
        ])
        .unwrap();
        assert!(cli.im_origin.is_none());
        assert_eq!(
            cli.deep_link_url.as_deref(),
            Some("crewden-desktop://connect?origin=http%3A%2F%2Fim.crewden.work")
        );

        assert!(parse_deep_link_origin(
            "crewden-desktop://connect?origin=https%3A%2F%2Fuser%3Apass%40im.example"
        )
        .is_err());

        let target = parse_notification_link(
            "crewden-desktop://open?notification_scope=test&route=%2Fsettings%2Fagents%2Feng-1%3Fview%3Dwork",
        )
        .unwrap();
        assert_eq!(target, Some(("test".to_owned(), "/settings/agents/eng-1?view=work".to_owned())));
        assert_eq!(parse_notification_link("crewden-desktop://open?route=%2Fchat%2Fold").unwrap(), None);
        assert!(parse_notification_link("crewden-desktop://open?route=%2F%2Fevil.example").is_err());
        assert!(parse_notification_link("crewden-desktop://open?route=https%3A%2F%2Fevil.example").is_err());
    }

    #[test]
    fn matches_shared_local_ipc_endpoint_golden_vectors() {
        #[derive(Deserialize)]
        struct VectorFile {
            cases: Vec<VectorCase>,
        }
        #[derive(Deserialize)]
        struct VectorCase {
            id: String,
            platform: String,
            config_path: String,
            tmpdir: String,
            expected_endpoint: String,
        }
        let raw = include_str!("../../../src/IM/shared/local-ipc-endpoint-test-cases.json");
        let parsed: VectorFile = serde_json::from_str(raw).expect("valid ipc vector json");
        assert!(parsed.cases.len() >= 6);
        for case in parsed.cases {
            let actual = local_node_bridge_endpoint_for_platform(
                &case.config_path,
                case.platform == "win32",
                &case.tmpdir,
            );
            assert_eq!(actual, case.expected_endpoint, "case {}", case.id);
        }
    }

    #[test]
    fn workspaces_migration_backfills_once_and_never_resurrects_removed_remotes() {
        let mut sessions = StoredSessionsFile::default();
        sessions.by_origin.insert(
            "https://team-a.example.com".to_string(),
            StoredSessionEntry {
                user_id: "u-a".into(),
                owner_id: "u-a".into(),
                username: "alice".into(),
                refresh_token: "ref-a".into(),
                updated_at: 100,
                cached_user: None,
            },
        );
        sessions.by_origin.insert(
            "https://team-b.example.com".to_string(),
            StoredSessionEntry {
                user_id: "u-b".into(),
                owner_id: "u-b".into(),
                username: "bob".into(),
                refresh_token: "ref-b".into(),
                updated_at: 200,
                cached_user: None,
            },
        );

        let mut cfg = PersistedHostConfig {
            persisted_port: 19000,
            im_origin: "http://127.0.0.1:18019".into(),
            context_epoch: 1,
            workspace_mode: WorkspaceMode::Solo,
            solo_im_port: 18019,
            last_remote_im_origin: Some("https://team-b.example.com".into()),
            solo_lan_enabled: false,
            solo_tailscale_enabled: false,
            workspaces_initialized: false,
            saved_workspaces: Vec::new(),
        };

        assert!(cfg.ensure_workspaces_initialized(true, true, &sessions, 300));
        assert!(cfg.workspaces_initialized);
        assert_eq!(cfg.saved_workspaces.len(), 3);
        assert_eq!(cfg.saved_workspaces[0].storage_key, SOLO_STORAGE_KEY);
        assert_eq!(cfg.saved_workspaces[0].label, "本机团队");
        assert!(cfg.saved_workspaces.iter().all(|w| w.keep_alive_in_background));

        // Cannot remove built-in Solo workspace or currently active foreground workspace.
        assert_eq!(
            cfg.remove_remote_workspace(SOLO_STORAGE_KEY).unwrap_err().0,
            400
        );

        // Removing team-b updates last_remote_im_origin to most recent remaining remote (team-a).
        cfg.remove_remote_workspace("https://team-b.example.com").unwrap();
        assert_eq!(
            cfg.last_remote_im_origin.as_deref(),
            Some("https://team-a.example.com")
        );

        // Even if sessions still contained team-b on a hypothetical crash before session flush,
        // restarting with `workspaces_initialized == true` MUST NEVER resurrect team-b!
        assert!(!cfg.ensure_workspaces_initialized(true, true, &sessions, 400));
        assert!(
            !cfg.saved_workspaces
                .iter()
                .any(|w| w.storage_key == "https://team-b.example.com")
        );

        // Removing the last remaining remote workspace clears `last_remote_im_origin` to None.
        cfg.remove_remote_workspace("https://team-a.example.com").unwrap();
        assert_eq!(cfg.last_remote_im_origin, None);

        // Switch foreground to Remote -> `solo_runtime_im_origin()` stays decoupled from foreground `im_origin`!
        cfg.workspace_mode = WorkspaceMode::Remote;
        cfg.im_origin = "https://team-c.example.com".into();
        cfg.upsert_workspace(
            "https://team-c.example.com",
            WorkspaceMode::Remote,
            "https://team-c.example.com",
            None,
            500,
        );
        assert_eq!(cfg.solo_runtime_im_origin(), "http://127.0.0.1:18019");
        assert_eq!(cfg.runtime_im_origin(), "https://team-c.example.com");
        assert_eq!(
            cfg.remove_remote_workspace("https://team-c.example.com")
                .unwrap_err()
                .0,
            409
        );
        assert!(cfg.should_keep_solo_running(true));
        assert!(!cfg.should_keep_solo_running(false));
        cfg.update_workspace(SOLO_STORAGE_KEY, Some(false)).unwrap();
        assert!(!cfg.should_keep_solo_running(true));
    }

    #[test]
    fn strip_windows_verbatim_prefix_and_bridge_endpoint_canonicalize_symlinks() {
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\C:\Users\Alice\AppData\Local\Crewden\config.yaml"),
            r"C:\Users\Alice\AppData\Local\Crewden\config.yaml"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\unc\FileServer\Share\Crewden\config.yaml"),
            r"\\FileServer\Share\Crewden\config.yaml"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"C:\Users\Alice\config.yaml"),
            r"C:\Users\Alice\config.yaml"
        );
        // Non-ASCII / CJK paths where byte index 8 lands inside a multi-byte UTF-8 code point
        // (`\\?\D:\` is 7 bytes; `D:\` + two 3-byte chars spans bytes 6..9) must never panic.
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\D:\软件\Crewden\config.yaml"),
            r"D:\软件\Crewden\config.yaml"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"D:\测试目录\config.yaml"),
            r"D:\测试目录\config.yaml"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\UNC\文件服\共享\Crewden\config.yaml"),
            r"\\文件服\共享\Crewden\config.yaml"
        );
        assert_eq!(
            local_node_bridge_endpoint_for_platform(
                &strip_windows_verbatim_prefix(r"\\?\C:\Users\RUNNER~1\conn\config.yaml"),
                true,
                r"C:\Temp",
            ),
            local_node_bridge_endpoint_for_platform(
                r"c:\users\runner~1\conn\config.yaml",
                true,
                r"C:\Temp",
            )
        );

        #[cfg(unix)]
        {
            let dir = tempfile::tempdir().unwrap();
            let real_dir = dir.path().join("real-connection");
            fs::create_dir_all(&real_dir).unwrap();
            let link_dir = dir.path().join("linked-connection");
            std::os::unix::fs::symlink(&real_dir, &link_dir).unwrap();

            // Before config.yaml exists on disk, parent directory canonicalization still aligns both paths.
            let pre_create_real = local_node_bridge_endpoint(&real_dir.join("config.yaml"));
            let pre_create_link = local_node_bridge_endpoint(&link_dir.join("config.yaml"));
            assert_eq!(pre_create_real, pre_create_link);

            // Once config.yaml exists, full file canonicalization produces the exact same endpoint.
            let real_cfg = real_dir.join("config.yaml");
            fs::write(&real_cfg, "node: {}\n").unwrap();
            let post_create_link = local_node_bridge_endpoint(&link_dir.join("config.yaml"));
            assert_eq!(post_create_link, pre_create_real);
        }
    }

    #[test]
    fn read_file_tail_utf8_seeks_cleanly_across_multibyte_boundaries() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("tail.log");
        // Each Chinese char is 3 bytes (`中文日志` = 12 bytes) + ASCII suffix.
        let content = format!("{}中文日志-OK", "A".repeat(8192));
        fs::write(&file, &content).unwrap();

        // Seek right into the middle of `中` and `文` bytes: must not emit U+FFFD replacement chars.
        let tail_mid_1 = read_file_tail_utf8(&file, 14).unwrap();
        assert!(!tail_mid_1.contains('\u{FFFD}'));
        assert!(tail_mid_1.ends_with("文日志-OK"));

        let tail_mid_2 = read_file_tail_utf8(&file, 13).unwrap();
        assert!(!tail_mid_2.contains('\u{FFFD}'));
        assert!(tail_mid_2.ends_with("文日志-OK"));

        // Exact boundary includes the full multibyte char.
        let tail_exact = read_file_tail_utf8(&file, 15).unwrap();
        assert_eq!(tail_exact, "中文日志-OK");

        // File smaller than max_bytes returns full content.
        let small = dir.path().join("small.log");
        fs::write(&small, "第一行\n第二行").unwrap();
        assert_eq!(read_file_tail_utf8(&small, 4096).as_deref(), Some("第一行\n第二行"));
    }

    #[test]
    fn rotate_log_if_needed_caps_size_and_keeps_single_prev_backup() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("desktop-host.log");
        let prev = prev_log_path(&log);
        fs::write(&log, vec![b'x'; 64]).unwrap();

        // Below threshold: no rotation.
        rotate_log_if_needed(&log, 128);
        assert!(log.is_file());
        assert!(!prev.exists());

        // At threshold: rotates to .prev.
        rotate_log_if_needed(&log, 64);
        assert!(!log.exists());
        assert_eq!(fs::read(&prev).unwrap().len(), 64);

        // Second rotation overwrites .prev (keeps at most 1 backup).
        fs::write(&log, vec![b'y'; 80]).unwrap();
        rotate_log_if_needed(&log, 64);
        assert!(!log.exists());
        assert_eq!(fs::read(&prev).unwrap(), vec![b'y'; 80]);
    }

    #[test]
    fn cleanup_stale_temp_files_removes_foreign_tmp_and_keeps_regular_and_own_pid() {
        let dir = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(dir.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        fs::create_dir_all(&paths.desktop_home).unwrap();
        fs::create_dir_all(paths.solo_im_data_dir()).unwrap();
        let conn = paths.connection_dir(SOLO_STORAGE_KEY).unwrap();
        fs::create_dir_all(&conn).unwrap();

        let stale_home = paths.desktop_home.join("host-config.tmp-999999-abcd");
        let own_home = paths
            .desktop_home
            .join(format!("host-config.tmp-{}-ef01", std::process::id()));
        let keep_regular = paths.desktop_home.join("host-config.json");
        let stale_conn = conn.join("config.tmp-999999-1234");
        let stale_solo = paths.solo_im_data_dir().join("lan-address.tmp-999999-5678");

        for p in [&stale_home, &own_home, &keep_regular, &stale_conn, &stale_solo] {
            fs::write(p, b"data").unwrap();
        }

        cleanup_stale_temp_files(&paths);

        assert!(!stale_home.exists());
        assert!(!stale_conn.exists());
        assert!(!stale_solo.exists());
        assert!(own_home.is_file());
        assert!(keep_regular.is_file());
    }
}
