use crate::generated_desktop_local::LocalAdminCommand;
mod installer_download;

use crate::config::{
    append_host_log, classify_im_origin, current_desktop_platform_id, random_hex_token,
    write_private_json, DesktopDefaultsFile, DesktopPaths, DesktopUiActiveFile,
    DesktopUiOriginPointer, ImOriginSecurity, UpdaterPrefsFile,
};
use crate::host_server::{desktop_http, refresh_stored_session_serialized, HostSharedState};
use crate::local_node::{
    extract_tar_gz, file_sha256, launch_platform_installer, verify_downloaded_installer, run_bundle_layout, RuntimeArchive,
    lock_versions, publish_version, resolve_active_bundle, resolve_active_ui_bundle,
    standalone_node_rel_path, verify_ready_ui_version_root,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::watch;
use url::Url;

// Older shells cannot perform the install-and-restart action advertised by this UI.
pub const CURRENT_DESKTOP_SHELL_PROTOCOL: u64 = if cfg!(target_os = "windows") { 7 } else { 6 };
pub const CURRENT_UPDATER_PROTOCOL: u64 = 1;
pub const CURRENT_DATA_EPOCH: u64 = 1;
const GITHUB_RELEASE_PREFIX: &str = "https://github.com/Mrchen116/nano-multiagent/releases/download/";
const MAX_HTTPS_REDIRECTS: usize = 10;
const STALE_CHECKING_THRESHOLD: Duration = Duration::from_secs(20);
const POLLER_INITIAL_INTERVAL: Duration = Duration::from_secs(3);
const POLLER_MAX_INTERVAL: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VerifiedPlatformInstaller {
    pub download_url: String,
    pub sha256: String,
    pub size: u64,
    pub filename: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VerifiedDesktopManifest {
    pub version: String,
    pub source_commit: String,
    pub sha256: String,
    pub download_url: String,
    pub release_base_url: Option<String>,
    pub package: String,
    pub platform: String,
    pub size: u64,
    pub updater_protocol: u64,
    pub data_epoch: u64,
    pub shell_protocol: u64,
    pub macos_distribution: Option<String>,
    pub release_notes: Option<String>,
    pub installer: VerifiedPlatformInstaller,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum UpdaterMode {
    HotBundle,
    Installer,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct UpdaterProgress {
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub stage: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopUpdaterTargetInfo {
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub macos_distribution: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopUpdaterSnapshot {
    pub current_version: String,
    pub platform: String,
    pub auto_update: bool,
    pub phase: String,
    pub mode: Option<UpdaterMode>,
    pub target: Option<DesktopUpdaterTargetInfo>,
    pub progress: Option<UpdaterProgress>,
    pub active_tasks: u64,
    pub just_updated_version: Option<String>,
    pub capsule_dismissed: bool,
    pub active_ui_sha256: Option<String>,
    pub reload_generation: u64,
    pub error_code: Option<String>,
    pub last_checked_at: Option<String>,
}

#[derive(Debug, Clone)]
pub struct StartupPromotionBackup {
    pub im_origin: String,
    pub promoted_sha256: String,
    pub prev_ui_ptr: Option<DesktopUiOriginPointer>,
    pub prev_node_ptr: Option<Value>,
}

#[derive(Default)]
struct OriginUpdaterRuntime {
    phase: String,
    mode: Option<UpdaterMode>,
    target: Option<VerifiedDesktopManifest>,
    progress: Option<UpdaterProgress>,
    active_tasks: u64,
    error_code: Option<String>,
    last_checked_at: Option<String>,
    dismissed_version: Option<String>,
    installer_path: Option<PathBuf>,
    // Observe this origin's launch without extending the shared task lock's lifetime.
    installer_launch: std::sync::Weak<tokio::sync::OwnedMutexGuard<()>>,
    #[cfg(test)]
    verification_gate: Option<(tokio::sync::oneshot::Sender<()>, std::sync::mpsc::Receiver<()>)>,
    node_operation_id: Option<String>,
    node_id: Option<String>,
    cancel_tx: Option<watch::Sender<bool>>,
    check_generation: u64,
    checking_started_at: Option<Instant>,
}

pub struct DesktopUpdaterController {
    by_origin: Mutex<HashMap<String, OriginUpdaterRuntime>>,
    task_lock: Arc<tokio::sync::Mutex<()>>,
    pub reload_generation: AtomicU64,
    startup_backups: Mutex<HashMap<String, StartupPromotionBackup>>,
}

impl Default for DesktopUpdaterController {
    fn default() -> Self {
        Self {
            by_origin: Mutex::new(HashMap::new()),
            task_lock: Arc::default(),
            reload_generation: AtomicU64::new(1),
            startup_backups: Mutex::new(HashMap::new()),
        }
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn now_iso_string() -> String {
    format!("{}", now_secs())
}

pub fn read_updater_prefs(paths: &DesktopPaths) -> UpdaterPrefsFile {
    fs::read_to_string(paths.updater_prefs_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<UpdaterPrefsFile>(&raw).ok())
        .unwrap_or_default()
}

pub fn write_updater_prefs(paths: &DesktopPaths, prefs: &UpdaterPrefsFile) -> Result<(), String> {
    write_private_json(&paths.updater_prefs_path(), prefs)
}

pub fn read_ui_active_file(paths: &DesktopPaths) -> DesktopUiActiveFile {
    fs::read_to_string(paths.desktop_ui_active_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<DesktopUiActiveFile>(&raw).ok())
        .unwrap_or_default()
}

pub fn write_ui_active_file(paths: &DesktopPaths, data: &DesktopUiActiveFile) -> Result<(), String> {
    write_private_json(&paths.desktop_ui_active_path(), data)
}

fn is_hex_len(s: &str, expected: usize) -> bool {
    s.len() == expected && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

pub fn parse_strict_semver(v: &str) -> Option<(u64, u64, u64)> {
    let parts: Vec<&str> = v.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let parse_seg = |seg: &str| -> Option<u64> {
        if seg.is_empty() || (seg.len() > 1 && seg.starts_with('0')) || !seg.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        seg.parse::<u64>().ok()
    };
    Some((parse_seg(parts[0])?, parse_seg(parts[1])?, parse_seg(parts[2])?))
}

fn normalize_release_base_url(raw: &str, allow_private_http: bool) -> Option<String> {
    let parsed = Url::parse(raw.trim()).ok()?;
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.query().is_some() || parsed.fragment().is_some() {
        return None;
    }
    let port_suffix = parsed.port().map(|p| format!(":{}", p)).unwrap_or_default();
    let origin_candidate = format!("{}://{}{}", parsed.scheme(), parsed.host_str()?, port_suffix);
    let (norm_origin, security) = classify_im_origin(&origin_candidate).ok()?;
    let allowed = matches!(security, ImOriginSecurity::Https | ImOriginSecurity::LoopbackHttp)
        || (allow_private_http && security == ImOriginSecurity::PrivateHttp);
    if !allowed {
        return None;
    }
    let clean_path = parsed.path().trim_end_matches('/');
    Some(format!("{}{}/", norm_origin, clean_path))
}

#[derive(Debug, Clone, Default)]
pub struct TrustedReleaseConfig {
    pub trusted_bases: Vec<String>,
    pub allow_private_http: bool,
}

pub fn load_trusted_release_config(paths: &DesktopPaths, active_version_root: Option<&Path>) -> TrustedReleaseConfig {
    let mut trusted_bases = Vec::new();
    let mut allow_private_http = false;

    if let Some(root) = active_version_root {
        if let Ok(raw) = fs::read_to_string(root.join(".nano-release.json")) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                if val["allow_private_http_release_base"].as_bool() == Some(true) {
                    allow_private_http = true;
                }
                if let Some(u) = val["trusted_release_base_url"].as_str().or_else(|| val["release_base_url"].as_str()) {
                    trusted_bases.push(u.to_string());
                }
            }
        }
    }

    if let Ok(raw) = fs::read_to_string(paths.desktop_defaults_path()) {
        if let Ok(defaults) = serde_json::from_str::<DesktopDefaultsFile>(&raw) {
            if defaults.allow_private_http_release_base == Some(true) {
                allow_private_http = true;
            }
            if let Some(u) = defaults.trusted_release_base_url {
                trusted_bases.push(u);
            }
        }
    }

    if let Ok(loopback) = std::env::var("NANO_LOOPBACK_RELEASE_ORIGIN") {
        let trimmed = loopback.trim();
        if !trimmed.is_empty() {
            trusted_bases.push(trimmed.to_string());
        }
    }

    TrustedReleaseConfig {
        trusted_bases,
        allow_private_http,
    }
}

/// Parse and verify a Desktop release manifest identically to `@nano/product-contracts` `parseReleaseManifest`.
pub fn parse_desktop_release_manifest(
    input: &Value,
    expected_desktop_platform: &str,
    trusted: &TrustedReleaseConfig,
) -> Option<VerifiedDesktopManifest> {
    let obj = input.as_object()?;
    let version = obj.get("version")?.as_str()?;
    let sha256 = obj.get("sha256")?.as_str()?;
    if !is_hex_len(sha256, 64) {
        return None;
    }
    let source_commit = obj.get("source_commit")?.as_str()?;
    if !is_hex_len(source_commit, 40) {
        return None;
    }
    let tag = if is_hex_len(version, 40) {
        if source_commit != version {
            return None;
        }
        format!("node-{}", version)
    } else if parse_strict_semver(version).is_some() {
        format!("v{}", version)
    } else {
        return None;
    };

    if obj.get("node_major")?.as_u64() != Some(24) || obj.get("pnpm_version")?.as_str() != Some("11.7.0") {
        return None;
    }
    let updater_protocol = obj.get("updater_protocol")?.as_u64().filter(|&n| n >= 1)?;
    let data_epoch = obj.get("data_epoch")?.as_u64().filter(|&n| n >= 1)?;
    let shell_protocol = obj.get("shell_protocol")?.as_u64().filter(|&n| n >= 1)?;
    let size = obj.get("size")?.as_u64().filter(|&n| n >= 1)?;

    let release_notes = match obj.get("release_notes") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let s = v.as_str()?;
            if s.encode_utf16().count() > 2000 {
                return None;
            }
            Some(s.to_string())
        }
    };

    let (expected_pkg, expected_installer) = match expected_desktop_platform {
        "desktop-darwin-arm64" => ("desktop-darwin-arm64.json", "Crewden-Desktop-arm64.dmg"),
        "desktop-win32-x64" => ("desktop-win32-x64.json", "Crewden-Desktop-Setup-x64.exe"),
        _ => return None,
    };

    let package = obj.get("package")?.as_str()?;
    let platform = obj.get("platform")?.as_str()?;
    if package != expected_pkg || platform != expected_desktop_platform {
        return None;
    }

    let macos_distribution = match obj.get("macos_distribution") {
        None | Some(Value::Null) => None,
        Some(v) => {
            if expected_desktop_platform != "desktop-darwin-arm64" {
                return None;
            }
            let s = v.as_str()?;
            if !matches!(s, "unsigned-test" | "unnotarized" | "developer-id-notarized") {
                return None;
            }
            Some(s.to_string())
        }
    };

    let mut base = format!("{}{}/", GITHUB_RELEASE_PREFIX, tag);
    let mut normalized_release_base_url = None;
    if let Some(raw_base_val) = obj.get("release_base_url") {
        if !raw_base_val.is_null() {
            let raw_base = raw_base_val.as_str()?;
            let candidate = normalize_release_base_url(raw_base, trusted.allow_private_http)?;
            let matched = trusted
                .trusted_bases
                .iter()
                .filter_map(|item| normalize_release_base_url(item, trusted.allow_private_http))
                .any(|t| candidate == t || candidate == format!("{}{}/", t, tag));
            if !matched {
                return None;
            }
            base = candidate.clone();
            normalized_release_base_url = Some(candidate);
        }
    }

    let download_url = obj.get("download_url")?.as_str()?;
    if download_url != format!("{}{}", base, expected_pkg) {
        return None;
    }

    let inst_obj = obj.get("installer")?.as_object()?;
    let inst_url = inst_obj.get("download_url")?.as_str()?;
    let inst_sha = inst_obj.get("sha256")?.as_str()?;
    let inst_size = inst_obj.get("size")?.as_u64().filter(|&n| n >= 1)?;
    if inst_url != format!("{}{}", base, expected_installer) || !is_hex_len(inst_sha, 64) {
        return None;
    }

    Some(VerifiedDesktopManifest {
        version: version.to_string(),
        source_commit: source_commit.to_string(),
        sha256: sha256.to_string(),
        download_url: download_url.to_string(),
        release_base_url: normalized_release_base_url,
        package: package.to_string(),
        platform: platform.to_string(),
        size,
        updater_protocol,
        data_epoch,
        shell_protocol,
        macos_distribution,
        release_notes,
        installer: VerifiedPlatformInstaller {
            download_url: inst_url.to_string(),
            sha256: inst_sha.to_string(),
            size: inst_size,
            filename: expected_installer.to_string(),
        },
    })
}

/// Classify whether a verified target manifest is already current, eligible for `hot_bundle`, or requires `installer`.
pub fn classify_target_release(
    current_version: &str,
    current_sha256: Option<&str>,
    target: &VerifiedDesktopManifest,
) -> Option<UpdaterMode> {
    if target.shell_protocol < CURRENT_DESKTOP_SHELL_PROTOCOL
        || target.updater_protocol < CURRENT_UPDATER_PROTOCOL
        || target.data_epoch < CURRENT_DATA_EPOCH
    {
        return None;
    }
    if let (Some(cur_sem), Some(tgt_sem)) = (parse_strict_semver(current_version), parse_strict_semver(&target.version)) {
        if tgt_sem < cur_sem {
            return None;
        }
    }
    if current_sha256 == Some(target.sha256.as_str())
        && current_version == target.version
        && target.shell_protocol == CURRENT_DESKTOP_SHELL_PROTOCOL
        && target.updater_protocol == CURRENT_UPDATER_PROTOCOL
        && target.data_epoch == CURRENT_DATA_EPOCH
    {
        return None;
    }
    if target.shell_protocol == CURRENT_DESKTOP_SHELL_PROTOCOL
        && target.updater_protocol == CURRENT_UPDATER_PROTOCOL
        && target.data_epoch == CURRENT_DATA_EPOCH
    {
        Some(UpdaterMode::HotBundle)
    } else {
        Some(UpdaterMode::Installer)
    }
}

fn resolve_effective_download_url(url: &str) -> String {
    if let Ok(override_origin) = std::env::var("NANO_LOOPBACK_RELEASE_ORIGIN") {
        let trimmed = override_origin.trim().trim_end_matches('/');
        if !trimmed.is_empty() && url.starts_with(GITHUB_RELEASE_PREFIX) {
            if let Ok(parsed) = Url::parse(trimmed) {
                if parsed.scheme() == "http"
                    && matches!(parsed.host_str(), Some("127.0.0.1") | Some("localhost"))
                {
                    return format!("{}/{}", trimmed, &url[GITHUB_RELEASE_PREFIX.len()..]);
                }
            }
        }
    }
    url.to_string()
}

/// Pure validation helper for HTTPS CDN redirect hops (e.g. GitHub Releases -> `objects.githubusercontent.com`).
pub fn validate_https_redirect_hop(next_url: &Url, hop_count: usize) -> Result<(), &'static str> {
    if hop_count >= MAX_HTTPS_REDIRECTS {
        return Err("Too many redirects");
    }
    if next_url.scheme() != "https" {
        return Err("Refusing protocol downgrade redirect from https:// to non-https");
    }
    if !next_url.username().is_empty() || next_url.password().is_some() {
        return Err("Refusing redirect URL with embedded credentials");
    }
    Ok(())
}

fn download_http_builder(effective_url: &str) -> Result<reqwest::ClientBuilder, String> {
    let parsed = Url::parse(effective_url).map_err(|_| "Invalid download URL".to_string())?;
    let policy = if parsed.scheme() == "https" {
        reqwest::redirect::Policy::custom(|attempt| {
            match validate_https_redirect_hop(attempt.url(), attempt.previous().len()) {
                Ok(()) => attempt.follow(),
                Err(reason) => attempt.error(reason),
            }
        })
    } else {
        // Cleartext trusted LAN / loopback sources strictly forbid redirects.
        reqwest::redirect::Policy::none()
    };
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .redirect(policy)
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(600));
    if let Some(broker_url) = crate::network_proxy::active_broker_url() {
        builder = builder.proxy(reqwest::Proxy::custom(move |url| {
            let host = url.host_str().unwrap_or("");
            if crate::network_proxy::parse::is_loopback_host(host) {
                None
            } else {
                Some(broker_url.clone())
            }
        }));
    }
    Ok(builder)
}

pub fn build_download_http_client(effective_url: &str) -> Result<reqwest::Client, String> {
    download_http_builder(effective_url)?
        .build()
        .map_err(|e| e.to_string())
}

fn notify_ui_updater_changed(state: &HostSharedState, im_origin: &str) {
    let prefs = read_updater_prefs(&state.paths);
    let (phase, target_ver) = {
        let map = state.updater.by_origin.lock().unwrap();
        let entry = map.get(im_origin);
        (
            entry.map(|e| {
                if e.phase == "installer_ready" && e.error_code.is_some() { "manual_install".to_string() }
                else { e.phase.clone() }
            }).filter(|p| !p.is_empty()).unwrap_or_else(|| "idle".to_string()),
            entry.and_then(|e| e.target.as_ref().map(|t| t.version.clone())),
        )
    };
    state
        .ui_bridge
        .updater_state_changed(&phase, target_ver.as_deref(), prefs.auto_update);
}

/// Cancel any in-flight check/download task for `im_origin` (used on cancel, auto_update=false, or server switch).
pub fn cancel_origin_tasks(state: &HostSharedState, im_origin: &str) {
    let tx = {
        let map = state.updater.by_origin.lock().unwrap();
        map.get(im_origin).and_then(|rt| rt.cancel_tx.clone())
    };
    if let Some(tx) = tx {
        let _ = tx.send(true);
    }
}

pub fn on_server_switched(state: &Arc<HostSharedState>, previous_origin: &str, next_origin: &str) {
    if previous_origin != next_origin {
        cancel_origin_tasks(state, previous_origin);
        state.updater.by_origin.lock().unwrap().remove(previous_origin);
    }
    let state_clone = state.clone();
    tokio::spawn(async move {
        let _ = check_for_updates(state_clone, false).await;
    });
}

/// Completely purge updater runtime state, UI origin pointers, and cached manifest offer for a removed workspace.
pub fn forget_origin(state: &HostSharedState, storage_key: &str) {
    cancel_origin_tasks(state, storage_key);
    state.updater.by_origin.lock().unwrap().remove(storage_key);
    state
        .updater
        .startup_backups
        .lock()
        .unwrap()
        .remove(storage_key);
    let mut ui = read_ui_active_file(&state.paths);
    let removed = ui.origins.remove(storage_key).is_some()
        | ui.previous_ui.remove(storage_key).is_some()
        | ui.just_updated.remove(storage_key).is_some()
        | ui.rollback_blocked.remove(storage_key).is_some()
        | ui.deferred_auto.remove(storage_key).is_some();
    if removed {
        let _ = write_ui_active_file(&state.paths, &ui);
    }
    let _ = fs::remove_file(advertised_manifest_path(&state.paths, storage_key));
}

pub fn build_updater_snapshot(state: &HostSharedState) -> DesktopUpdaterSnapshot {
    let cfg = state.host_config.read().unwrap().clone();
    let storage_key = cfg.storage_key();
    let prefs = read_updater_prefs(&state.paths);
    let ui_active = read_ui_active_file(&state.paths);
    let bundle = resolve_active_ui_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref()).ok();
    let current_version = bundle
        .as_ref()
        .map(|b| b.version.clone())
        .unwrap_or_else(|| "0.1.0".to_string());
    let active_ui_sha256 = bundle.as_ref().and_then(|b| b.sha256.clone());
    let is_source = current_version == "source" && state.seed_archives_dir.is_none();

    let map = state.updater.by_origin.lock().unwrap();
    let rt = map.get(&storage_key);

    let mut phase = rt
        .map(|r| r.phase.as_str())
        .filter(|p| !p.is_empty())
        .unwrap_or(if is_source { "source_mode" } else { "idle" })
        .to_string();
    let mut mode = rt.and_then(|r| r.mode);
    let mut target_info = rt.and_then(|r| {
        r.target.as_ref().map(|t| DesktopUpdaterTargetInfo {
            version: t.version.clone(),
            release_notes: t.release_notes.clone(),
            size_bytes: Some(if r.mode == Some(UpdaterMode::Installer) {
                t.installer.size
            } else {
                t.size
            }),
            macos_distribution: t.macos_distribution.clone(),
        })
    });

    // If our active bundle has already caught up to the target sha256, clear stale ready/available state.
    if let (Some(cur_sha), Some(tgt_sha)) = (
        active_ui_sha256.as_deref(),
        rt.and_then(|r| r.target.as_ref().map(|t| t.sha256.as_str())),
    ) {
        if cur_sha == tgt_sha && matches!(phase.as_str(), "available" | "preparing" | "ready_to_switch" | "switching") {
            phase = "up_to_date".to_string();
            mode = None;
            target_info = None;
        }
    }

    if ui_active.previous_ui.contains_key(&storage_key) { phase = "switching".into(); }

    let capsule_dismissed = match (rt.and_then(|r| r.dismissed_version.as_deref()), target_info.as_ref()) {
        (Some(d), Some(t)) => d == t.version,
        _ => false,
    };

    DesktopUpdaterSnapshot {
        current_version,
        platform: current_desktop_platform_id().to_string(),
        auto_update: prefs.auto_update,
        phase,
        mode,
        target: target_info,
        progress: rt.and_then(|r| r.progress.clone()),
        active_tasks: rt.map(|r| r.active_tasks).unwrap_or(0),
        just_updated_version: ui_active.just_updated.get(&storage_key).cloned(),
        capsule_dismissed,
        active_ui_sha256,
        reload_generation: state.updater.reload_generation.load(Ordering::SeqCst),
        error_code: rt.and_then(|r| r.error_code.clone()),
        last_checked_at: rt.and_then(|r| r.last_checked_at.clone()),
    }
}

async fn download_verified_file(
    raw_url: &str,
    dest_path: &Path,
    expected_sha256: &str,
    expected_size: Option<u64>,
    mut cancel_rx: watch::Receiver<bool>,
    state: &HostSharedState,
    expected_origin: &str,
    expected_epoch: u64,
    on_progress: impl Fn(u64, Option<u64>),
) -> Result<bool, (String, &'static str)> {
    let dest_check = dest_path.to_path_buf();
    let expected_sha_check = expected_sha256.to_string();
    let already_cached = tokio::task::spawn_blocking(move || -> Result<bool, String> {
        if let Ok(meta) = fs::metadata(&dest_check) {
            if meta.is_file() && expected_size.map(|exp| meta.len() == exp).unwrap_or(true) {
                if let Ok(existing_sha) = file_sha256(&dest_check) {
                    if existing_sha == expected_sha_check {
                        return Ok(true);
                    }
                }
            }
        }
        if let Some(parent) = dest_check.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        Ok(false)
    })
    .await
    .map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?
    .map_err(|e| (e, "disk_or_unpack_failed"))?;
    if already_cached {
        return Ok(true);
    }

    let effective_url = resolve_effective_download_url(raw_url);
    let client = build_download_http_client(&effective_url).map_err(|e| (e, "network_unreachable"))?;
    let res = client
        .get(&effective_url)
        .send()
        .await
        .map_err(|e| (format!("Download request failed: {e}"), "network_unreachable"))?;
    if !res.status().is_success() {
        return Err((format!("Download HTTP {}", res.status()), "network_unreachable"));
    }
    let total = expected_size.or_else(|| res.content_length());
    let part_path = dest_path.with_extension(format!("part-{}-{}", std::process::id(), random_hex_token(4)));

    enum WriteCmd {
        Chunk(bytes::Bytes, tokio::sync::oneshot::Sender<Result<(), String>>),
        Finalize(tokio::sync::oneshot::Sender<Result<(), (String, &'static str)>>),
    }

    let (cmd_tx, mut cmd_rx) = tokio::sync::mpsc::channel::<WriteCmd>(16);
    let part_writer = part_path.clone();
    let dest_writer = dest_path.to_path_buf();
    let expected_sha_writer = expected_sha256.to_string();
    let writer_task = tokio::task::spawn_blocking(move || -> Result<(), (String, &'static str)> {
        let mut file_opt = Some(
            fs::File::create(&part_writer).map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?,
        );
        let mut hasher = Sha256::new();
        let mut promoted = false;

        while let Some(cmd) = cmd_rx.blocking_recv() {
            match cmd {
                WriteCmd::Chunk(chunk, ack) => {
                    hasher.update(&chunk);
                    let res = file_opt
                        .as_mut()
                        .unwrap()
                        .write_all(&chunk)
                        .map_err(|e| e.to_string());
                    let failed = res.is_err();
                    let _ = ack.send(res);
                    if failed {
                        break;
                    }
                }
                WriteCmd::Finalize(done) => {
                    let finish_res = (|| -> Result<(), (String, &'static str)> {
                        if let Some(mut file) = file_opt.take() {
                            file.flush()
                                .map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?;
                        }
                        let digest = format!("{:x}", hasher.finalize());
                        if digest != expected_sha_writer {
                            return Err((
                                "SHA-256 verification mismatch".to_string(),
                                "verification_failed",
                            ));
                        }
                        crate::file_io::rename_with_retry(&part_writer, &dest_writer)
                            .map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?;
                        promoted = true;
                        Ok(())
                    })();
                    let _ = done.send(finish_res);
                    break;
                }
            }
        }
        drop(file_opt);
        if !promoted {
            let _ = fs::remove_file(&part_writer);
        }
        Ok(())
    });

    let mut downloaded: u64 = 0;
    let mut stream = res.bytes_stream();
    let cancel_probe = cancel_rx.clone();

    let stream_res: Result<(), (String, &'static str)> = async {
        if *cancel_probe.borrow() {
            return Err(("Cancelled".to_string(), "cancelled"));
        }
        loop {
            tokio::select! {
                biased;
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        return Err(("Cancelled".to_string(), "cancelled"));
                    }
                }
                chunk_opt = stream.next() => {
                    let Some(chunk_res) = chunk_opt else { break; };
                    let cfg = state.host_config.read().unwrap().clone();
                    if (cfg.storage_key() != expected_origin && cfg.im_origin != expected_origin)
                        || cfg.context_epoch != expected_epoch
                    {
                        return Err(("Server switched".to_string(), "cancelled"));
                    }
                    let chunk = chunk_res.map_err(|e| (e.to_string(), "network_unreachable"))?;
                    downloaded += chunk.len() as u64;
                    if let Some(max_sz) = expected_size {
                        if downloaded > max_sz {
                            return Err(("Downloaded size exceeded manifest size".to_string(), "verification_failed"));
                        }
                    }
                    let (ack_tx, ack_rx) = tokio::sync::oneshot::channel();
                    cmd_tx
                        .send(WriteCmd::Chunk(chunk, ack_tx))
                        .await
                        .map_err(|_| ("Download writer closed".to_string(), "disk_or_unpack_failed"))?;
                    ack_rx
                        .await
                        .map_err(|_| ("Download writer aborted".to_string(), "disk_or_unpack_failed"))?
                        .map_err(|e| (e, "disk_or_unpack_failed"))?;
                    on_progress(downloaded, total);
                    if *cancel_probe.borrow() {
                        return Err(("Cancelled".to_string(), "cancelled"));
                    }
                }
            }
        }
        if *cancel_probe.borrow() {
            return Err(("Cancelled".to_string(), "cancelled"));
        }
        if let Some(exp_sz) = expected_size {
            if downloaded != exp_sz {
                return Err(("Incomplete download length".to_string(), "verification_failed"));
            }
        }
        let (done_tx, done_rx) = tokio::sync::oneshot::channel();
        cmd_tx
            .send(WriteCmd::Finalize(done_tx))
            .await
            .map_err(|_| ("Download writer closed".to_string(), "disk_or_unpack_failed"))?;
        done_rx
            .await
            .map_err(|_| ("Download writer aborted".to_string(), "disk_or_unpack_failed"))?
    }
    .await;

    drop(cmd_tx);
    let writer_init = writer_task
        .await
        .map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?;
    if let Err(init_err) = writer_init {
        return Err(init_err);
    }
    stream_res?;
    Ok(false)
}

fn unpack_staged_hot_bundle_blocking(
    paths: &DesktopPaths,
    target: &VerifiedDesktopManifest,
    cached_rt: &Path,
    runtime_sha: &str,
    cached_app: &Path,
) -> Result<PathBuf, String> {
    let _lock = lock_versions(paths, false)?;
    let runtimes_dir = paths.desktop_home.join("runtimes");
    let versions_dir = paths.desktop_home.join("versions");
    fs::create_dir_all(&runtimes_dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(&versions_dir).map_err(|e| e.to_string())?;

    let final_version_root = versions_dir.join(&target.sha256);
    if verify_ready_ui_version_root(&final_version_root) {
        return Ok(final_version_root);
    }

    let final_runtime_root = runtimes_dir.join(runtime_sha);
    RuntimeArchive::HotUpdate.install(cached_rt, &runtimes_dir, &final_runtime_root)?;

    let node_bin = final_runtime_root.join(standalone_node_rel_path());
    let layout = final_runtime_root.join("layout.mjs");
    let token = random_hex_token(6);
    let app_extract = versions_dir.join(format!(".ota-app-extract-{}", token));
    let version_stage = versions_dir.join(format!(".ota-ver-stage-{}", token));
    fs::create_dir_all(&app_extract).map_err(|e| e.to_string())?;
    fs::create_dir_all(&version_stage).map_err(|e| e.to_string())?;

    let unpack_res = (|| -> Result<(), String> {
        extract_tar_gz(cached_app, &app_extract)?;
        if layout.is_file() {
            let out = run_bundle_layout(
                &node_bin, &layout, "version",
                &[&version_stage, &final_version_root, &final_runtime_root, &app_extract],
            ).map_err(|e| e.to_string())?;
            if !out.status.success() {
                return Err(format!("version layout.mjs failed: {}", String::from_utf8_lossy(&out.stderr)));
            }
        } else {
            let _ = fs::remove_dir_all(&version_stage);
            crate::file_io::rename_with_retry(&app_extract, &version_stage)
                .map_err(|e| e.to_string())?;
        }
        let mut manifest_json = json!({
            "version": target.version,
            "source_commit": target.source_commit,
            "sha256": target.sha256,
            "download_url": target.download_url,
            "node_major": 24,
            "pnpm_version": "11.7.0",
            "package": target.package,
            "platform": target.platform,
            "size": target.size,
            "updater_protocol": target.updater_protocol,
            "data_epoch": target.data_epoch,
            "shell_protocol": target.shell_protocol,
            "installer": {
                "download_url": target.installer.download_url,
                "sha256": target.installer.sha256,
                "size": target.installer.size,
            },
            "release_notes": target.release_notes,
            "macos_distribution": target.macos_distribution,
            "release_base_url": target.release_base_url,
        });
        // Node's release parser distinguishes an absent optional field from JSON null.
        manifest_json.as_object_mut().unwrap().retain(|_, value| !value.is_null());
        write_private_json(&version_stage.join(".release-manifest.json"), &manifest_json)?;
        let _publication = publish_version(&version_stage, &final_version_root, paths)?;
        // Workspace links resolve against the published path. Keep a failed tree
        // unready so the next verified stage can recover it.
        if layout.is_file() && final_version_root.join("workspaces.json").is_file() {
            let out = run_bundle_layout(&node_bin, &layout, "verify", &[&final_version_root])
                .map_err(|e| e.to_string())?;
            if !out.status.success() {
                return Err("layout.mjs verify failed".to_string());
            }
        }
        fs::write(final_version_root.join(".ready"), format!("{}\n", target.sha256))
            .map_err(|e| e.to_string())?;
        if !verify_ready_ui_version_root(&final_version_root) {
            return Err("Verified version bundle failed final readiness check".to_string());
        }
        Ok(())
    })();

    let _ = fs::remove_dir_all(&app_extract);
    let _ = fs::remove_dir_all(&version_stage);
    unpack_res?;
    Ok(final_version_root)
}

async fn stage_hot_bundle(
    state: Arc<HostSharedState>,
    im_origin: String,
    context_epoch: u64,
    target: VerifiedDesktopManifest,
    cancel_rx: watch::Receiver<bool>,
) -> Result<PathBuf, (String, &'static str)> {
    let final_version_root = state.paths.desktop_home.join("versions").join(&target.sha256);
    if verify_ready_ui_version_root(&final_version_root) {
        return Ok(final_version_root);
    }

    let cache_dir = state.paths.desktop_home.join("cache");
    fs::create_dir_all(&cache_dir).map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?;

    let desc_path = cache_dir.join(format!("descriptor-{}.json", target.sha256));
    download_verified_file(
        &target.download_url,
        &desc_path,
        &target.sha256,
        Some(target.size),
        cancel_rx.clone(),
        &state,
        &im_origin,
        context_epoch,
        |_, _| {},
    )
    .await?;

    let desc_raw = fs::read_to_string(&desc_path).map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?;
    let desc: Value = serde_json::from_str(&desc_raw).map_err(|e| (e.to_string(), "verification_failed"))?;
    let base = match target.download_url.rfind('/') {
        Some(idx) => &target.download_url[..=idx],
        None => return Err(("Invalid descriptor download_url".to_string(), "verification_failed")),
    };

    let rt_name = desc["runtime"]["name"].as_str().unwrap_or("");
    let rt_sha = desc["runtime"]["sha256"].as_str().unwrap_or("");
    let rt_url = desc["runtime"]["download_url"].as_str().unwrap_or("");
    let rt_size = desc["runtime"]["size"].as_u64();
    let app_name = desc["app"]["name"].as_str().unwrap_or("");
    let app_sha = desc["app"]["sha256"].as_str().unwrap_or("");
    let app_url = desc["app"]["download_url"].as_str().unwrap_or("");
    let app_size = desc["app"]["size"].as_u64();

    if desc["version"].as_str() != Some(target.version.as_str())
        || desc["source_commit"].as_str() != Some(target.source_commit.as_str())
        || desc["updater_protocol"].as_u64() != Some(CURRENT_UPDATER_PROTOCOL)
        || desc["data_epoch"].as_u64() != Some(CURRENT_DATA_EPOCH)
        || desc["shell_protocol"].as_u64() != Some(CURRENT_DESKTOP_SHELL_PROTOCOL)
        || rt_name.is_empty()
        || rt_name.contains('/')
        || rt_name.contains('\\')
        || !is_hex_len(rt_sha, 64)
        || rt_url != format!("{}{}", base, rt_name)
        || app_name.is_empty()
        || app_name.contains('/')
        || app_name.contains('\\')
        || !is_hex_len(app_sha, 64)
        || app_url != format!("{}{}", base, app_name)
    {
        return Err(("Invalid desktop descriptor metadata".to_string(), "verification_failed"));
    }

    let final_rt_root = state.paths.desktop_home.join("runtimes").join(rt_sha);
    let cached_rt = cache_dir.join(format!("{}-{}", rt_sha, rt_name));
    if !final_rt_root.join(".ready").is_file() {
        let state_p = state.clone();
        let origin_p = im_origin.clone();
        download_verified_file(
            rt_url,
            &cached_rt,
            rt_sha,
            rt_size,
            cancel_rx.clone(),
            &state,
            &im_origin,
            context_epoch,
            move |dl, tot| {
                if let Some(rt) = state_p.updater.by_origin.lock().unwrap().get_mut(&origin_p) {
                    rt.progress = Some(UpdaterProgress {
                        downloaded_bytes: dl,
                        total_bytes: tot,
                        stage: "downloading".to_string(),
                    });
                }
            },
        )
        .await?;
    }

    let cached_app = cache_dir.join(format!("{}-{}", app_sha, app_name));
    {
        let state_p = state.clone();
        let origin_p = im_origin.clone();
        download_verified_file(
            app_url,
            &cached_app,
            app_sha,
            app_size,
            cancel_rx.clone(),
            &state,
            &im_origin,
            context_epoch,
            move |dl, tot| {
                if let Some(rt) = state_p.updater.by_origin.lock().unwrap().get_mut(&origin_p) {
                    rt.progress = Some(UpdaterProgress {
                        downloaded_bytes: dl,
                        total_bytes: tot,
                        stage: "downloading".to_string(),
                    });
                }
            },
        )
        .await?;
    }

    if *cancel_rx.borrow() {
        return Err(("Cancelled".to_string(), "cancelled"));
    }
    {
        if let Some(rt) = state.updater.by_origin.lock().unwrap().get_mut(&im_origin) {
            rt.progress = Some(UpdaterProgress {
                downloaded_bytes: 0,
                total_bytes: None,
                stage: "unpacking".to_string(),
            });
        }
    }

    let paths = state.paths.clone();
    let rt_sha_owned = rt_sha.to_string();
    let target_clone = target.clone();
    tokio::task::spawn_blocking(move || {
        unpack_staged_hot_bundle_blocking(&paths, &target_clone, &cached_rt, &rt_sha_owned, &cached_app)
    })
    .await
    .map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?
    .map_err(|e| (e, "disk_or_unpack_failed"))
}

fn normalize_gc_name_for_os(name: &str, case_insensitive: bool) -> String {
    if case_insensitive {
        name.to_ascii_lowercase()
    } else {
        name.to_string()
    }
}

fn normalize_windows_path_string(path: &Path) -> String {
    crate::local_node::normalize_windows_verbatim_path(path.to_path_buf())
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

fn record_direct_child_name_for_os(
    candidate: &Path,
    parent_raw: &Path,
    parent_canon: &Path,
    case_insensitive: bool,
    out: &mut HashSet<String>,
) {
    if case_insensitive {
        let cand_norm = normalize_windows_path_string(candidate);
        for parent in [parent_raw, parent_canon] {
            let parent_norm = normalize_windows_path_string(parent);
            if parent_norm.is_empty() {
                continue;
            }
            if let Some(rest) = cand_norm.strip_prefix(&parent_norm) {
                if let Some(after_sep) = rest.strip_prefix('\\') {
                    if let Some(child) = after_sep.split('\\').next().filter(|s| !s.is_empty()) {
                        out.insert(child.to_string());
                    }
                    break;
                }
            }
        }
        return;
    }
    let normalized = crate::local_node::normalize_windows_verbatim_path(candidate.to_path_buf());
    for ancestor in normalized.ancestors() {
        let Some(parent) = ancestor.parent() else {
            continue;
        };
        if parent == parent_raw || parent == parent_canon {
            if let Some(name) = ancestor.file_name().and_then(|n| n.to_str()) {
                if !name.is_empty() {
                    out.insert(name.to_string());
                }
            }
            break;
        }
    }
}

fn record_direct_child_name(
    candidate: &Path,
    parent_raw: &Path,
    parent_canon: &Path,
    out: &mut HashSet<String>,
) {
    record_direct_child_name_for_os(candidate, parent_raw, parent_canon, cfg!(windows), out);
}

fn collect_runtime_link_targets(
    link_path: &Path,
    runtimes_raw: &Path,
    runtimes_canon: &Path,
    keep_runtime_names: &mut HashSet<String>,
) {
    if let Ok(target) = fs::read_link(link_path) {
        let resolved = if target.is_absolute() {
            target
        } else if let Some(parent) = link_path.parent() {
            parent.join(target)
        } else {
            target
        };
        record_direct_child_name(&resolved, runtimes_raw, runtimes_canon, keep_runtime_names);
    }
    if let Ok(canon) = fs::canonicalize(link_path) {
        record_direct_child_name(&canon, runtimes_raw, runtimes_canon, keep_runtime_names);
    }
}

/// Conservatively remove unreferenced archives, cache subdirectories, old `versions/`,
/// old `runtimes/`, and orphaned `seed-content-*` / `ota-rt-*` backing directories.
pub fn prune_stale_update_cache(paths: &DesktopPaths, extra_keep_shas: &[String]) {
    prune_stale_update_cache_inner(paths, extra_keep_shas, false);
}

/// Startup garbage collection that also sweeps orphaned staging directories and partial downloads.
pub fn prune_stale_desktop_artifacts_on_startup(paths: &DesktopPaths) {
    prune_stale_update_cache_inner(paths, &[], true);
}

/// Run startup artifact GC serialized against `updater.task_lock` so it never races with
/// `spawn_updater_daemon` / `stage_hot_bundle` staging a new hot bundle or runtime.
pub fn spawn_startup_artifact_gc(state: Arc<HostSharedState>) {
    tokio::spawn(async move {
        let _guard = state.updater.task_lock.lock().await;
        let paths = state.paths.clone();
        let _ = tokio::task::spawn_blocking(move || {
            prune_stale_desktop_artifacts_on_startup(&paths);
        })
        .await;
    });
}

fn prune_stale_update_cache_inner(
    paths: &DesktopPaths,
    extra_keep_shas: &[String],
    clean_stale_temps: bool,
) {
    let Ok(_lock) = lock_versions(paths, true) else { return };
    let versions_dir = paths.desktop_home.join("versions");
    let mut keep_shas: HashSet<String> = extra_keep_shas
        .iter()
        .filter(|s| !s.is_empty())
        .cloned()
        .collect();
    if let Ok(entries) = fs::read_dir(&versions_dir) {
        for entry in entries.flatten() {
            let file = entry.file_name();
            let Some(sha) = file.to_str().and_then(|n| n.strip_suffix(".publish-lock"))
                .filter(|s| is_hex_len(s, 64)) else { continue };
            if matches!(crate::local_node::publication_expired(&entry.path()), Ok(false)) {
                return;
            }
            // A crashed publisher may have left recoverable data here.
            keep_shas.insert(sha.to_owned());
        }
    }
    let mut keep_version_roots: HashSet<PathBuf> = HashSet::new();

    if let Ok(raw) = fs::read_to_string(paths.seed_marker_path()) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(s) = val["sha256"].as_str().filter(|s| !s.is_empty()) {
                keep_shas.insert(s.to_string());
            }
            if let Some(s) = val["runtime_sha256"].as_str().filter(|s| !s.is_empty()) {
                keep_shas.insert(s.to_string());
            }
            if let Some(root) = val["version_root"].as_str().filter(|s| !s.is_empty()) {
                keep_version_roots.insert(PathBuf::from(root));
            }
        }
    }

    let runtimes_dir = paths.desktop_home.join("runtimes");
    let cache_dir = paths.desktop_home.join("cache");

    if let Ok(offers) = fs::read_dir(paths.desktop_home.join("update-offers")) {
        for entry in offers.flatten() {
            if let Some(offer) = fs::read(entry.path())
                .ok()
                .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
            {
                if let Some(sha) = offer["installer"]["sha256"]
                    .as_str()
                    .filter(|s| is_hex_len(s, 64))
                {
                    keep_shas.insert(sha.to_owned());
                }
                if let Some(sha) = offer["sha256"].as_str().filter(|s| is_hex_len(s, 64)) {
                    if versions_dir.join(sha).join(".ready").is_file() {
                        keep_shas.insert(sha.to_owned());
                    }
                }
            }
        }
    }

    let ui_active = read_ui_active_file(paths);
    for ptr in ui_active.origins.values().chain(ui_active.previous_ui.values()) {
        if !ptr.sha256.is_empty() {
            keep_shas.insert(ptr.sha256.clone());
        }
        if !ptr.version_root.is_empty() {
            keep_version_roots.insert(PathBuf::from(&ptr.version_root));
        }
    }

    if let Ok(entries) = paths.connection_entries() {
        for entry in entries.flatten() {
            let dir = entry.path();
            for fname in [
                ".desktop-active.json",
                ".desktop-switch.json",
                ".windows-active.json",
                ".windows-switch.json",
            ] {
                if let Ok(raw) = fs::read_to_string(dir.join(fname)) {
                    if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                        for key in ["sha256", "previous_sha256", "target_sha256"] {
                            if let Some(s) = val[key].as_str().filter(|s| !s.is_empty()) {
                                keep_shas.insert(s.to_string());
                            }
                        }
                        if let Some(root) = val["version_root"].as_str().filter(|s| !s.is_empty()) {
                            keep_version_roots.insert(PathBuf::from(root));
                        }
                    }
                }
            }
        }
    }

    // Expand kept descriptor files and `.release-manifest.json` so referenced runtime/app/installer shas are retained.
    let current_shas: Vec<String> = keep_shas.iter().cloned().collect();
    for sha in current_shas {
        if let Ok(raw) = fs::read_to_string(cache_dir.join(format!("descriptor-{}.json", sha))) {
            if let Ok(desc) = serde_json::from_str::<Value>(&raw) {
                if let Some(rt_sha) = desc["runtime"]["sha256"].as_str().filter(|s| !s.is_empty()) {
                    keep_shas.insert(rt_sha.to_string());
                }
                if let Some(app_sha) = desc["app"]["sha256"].as_str().filter(|s| !s.is_empty()) {
                    keep_shas.insert(app_sha.to_string());
                }
            }
        }
        if let Ok(raw) = fs::read_to_string(versions_dir.join(&sha).join(".release-manifest.json")) {
            if let Ok(manifest) = serde_json::from_str::<Value>(&raw) {
                if let Some(inst_sha) = manifest["installer"]["sha256"]
                    .as_str()
                    .filter(|s| is_hex_len(s, 64))
                {
                    keep_shas.insert(inst_sha.to_string());
                }
            }
        }
    }

    // Build retention set for `versions/` and `runtimes/` (including junction/symlink targets and backing dirs).
    let versions_raw = crate::local_node::normalize_windows_verbatim_path(versions_dir.clone());
    let versions_canon = fs::canonicalize(&versions_dir)
        .map(crate::local_node::normalize_windows_verbatim_path)
        .unwrap_or_else(|_| versions_raw.clone());
    let mut keep_version_names: HashSet<String> = keep_shas
        .iter()
        .map(|s| normalize_gc_name_for_os(s, cfg!(windows)))
        .collect();
    for root in &keep_version_roots {
        record_direct_child_name(root, &versions_raw, &versions_canon, &mut keep_version_names);
    }

    let runtimes_raw = crate::local_node::normalize_windows_verbatim_path(runtimes_dir.clone());
    let runtimes_canon = fs::canonicalize(&runtimes_dir)
        .map(crate::local_node::normalize_windows_verbatim_path)
        .unwrap_or_else(|_| runtimes_raw.clone());
    let mut keep_runtime_names: HashSet<String> = keep_shas
        .iter()
        .map(|s| normalize_gc_name_for_os(s, cfg!(windows)))
        .collect();
    if let Ok(entries) = fs::read_dir(&versions_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !keep_version_names.contains(&normalize_gc_name_for_os(name, cfg!(windows))) {
                continue;
            }
            let ver_rt = path.join("runtime");
            if ver_rt.exists() || fs::symlink_metadata(&ver_rt).is_ok() {
                collect_runtime_link_targets(&ver_rt, &runtimes_raw, &runtimes_canon, &mut keep_runtime_names);
            }
        }
    }
    // Follow junction/symlink indirection inside `runtimes/` (e.g. `runtimes/<sha>` -> `runtimes/seed-content-*`).
    for _ in 0..2 {
        let before = keep_runtime_names.len();
        if let Ok(entries) = fs::read_dir(&runtimes_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if keep_runtime_names.contains(&normalize_gc_name_for_os(name, cfg!(windows))) {
                    collect_runtime_link_targets(
                        &path,
                        &runtimes_raw,
                        &runtimes_canon,
                        &mut keep_runtime_names,
                    );
                }
            }
        }
        if keep_runtime_names.len() == before {
            break;
        }
    }

    // Prune unreferenced `versions/` entries.
    if let Ok(entries) = fs::read_dir(&versions_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if keep_version_names.contains(&normalize_gc_name_for_os(name, cfg!(windows))) {
                continue;
            }
            if (name.starts_with(".seed-") || name.starts_with(".ota-")) && !clean_stale_temps {
                continue;
            }
            if name.ends_with(".publish-lock") || name.starts_with(".version-stage-") || name.starts_with(".app-extract-") {
                continue;
            }
            let _publication = if is_hex_len(name, 64) {
                let Ok(lock) = crate::local_node::PublicationLock::acquire(&path) else { continue };
                Some(lock)
            } else { None };
            let _ = crate::file_io::remove_dir_all_with_retry(&path);
        }
    }

    // Prune unreferenced `runtimes/` entries (`<old_sha>`, orphaned `seed-content-*`, `ota-rt-*`).
    if let Ok(entries) = fs::read_dir(&runtimes_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if keep_runtime_names.contains(&normalize_gc_name_for_os(name, cfg!(windows))) {
                continue;
            }
            if (name.starts_with("seed-content-") || name.starts_with("ota-rt-"))
                && !clean_stale_temps
            {
                continue;
            }
            let _ = crate::file_io::remove_dir_all_with_retry(&path);
        }
    }

    // Prune unreferenced files and subdirectories under `cache/` and `cache/installers/`.
    for sub in [&cache_dir, &cache_dir.join("installers")] {
        let Ok(entries) = fs::read_dir(sub) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if sub == &cache_dir && name == "installers" {
                continue;
            }
            if name.contains(".part-") || name.ends_with(".seed-part") {
                if !clean_stale_temps {
                    continue;
                }
            } else if name.ends_with(".part") {
                if !clean_stale_temps
                    || keep_shas.iter().any(|sha| !sha.is_empty() && name.contains(sha))
                {
                    continue;
                }
            } else if keep_shas.iter().any(|sha| !sha.is_empty() && name.contains(sha)) {
                continue;
            }
            let _ = crate::file_io::remove_dir_all_with_retry(&path);
        }
    }
}

/// Trigger background auto-switch when the window is hidden (`!window_visible && !has_unsaved_form`) and an update is ready.
pub fn maybe_auto_apply_when_hidden(state: &Arc<HostSharedState>) {
    let attn = state.ui_bridge.window_attention();
    if attn.window_visible || attn.has_unsaved_form {
        return;
    }
    let prefs = read_updater_prefs(&state.paths);
    if !prefs.auto_update {
        return;
    }
    let cfg = state.host_config.read().unwrap().clone();
    if !state.is_workspace_ready(&cfg) {
        return;
    }
    let storage_key = cfg.storage_key();
    let ui_active = read_ui_active_file(&state.paths);
    let should_apply = {
        let map = state.updater.by_origin.lock().unwrap();
        map.get(&storage_key)
            .filter(|rt| rt.phase == "ready_to_switch" && rt.mode == Some(UpdaterMode::HotBundle))
            .and_then(|rt| rt.target.as_ref())
            .map(|t| ui_active.rollback_blocked.get(&storage_key) != Some(&t.sha256) && ui_active.deferred_auto.get(&storage_key) != Some(&t.sha256))
            .unwrap_or(false)
    };
    if should_apply {
        let state_clone = state.clone();
        tauri::async_runtime::spawn(async move {
            let _ = apply_desktop_update_internal(state_clone, None, true).await;
        });
    }
}

/// Extract `node.user_id` from a real multi-line `js-yaml` `config.yaml` (or JSON fallback).
pub(crate) fn parse_node_owner_id_from_config(raw: &str) -> Option<String> {
    let trimmed_all = raw.trim();
    if trimmed_all.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed_all) {
        return val["node"]["user_id"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }

    let mut in_node_block = false;
    let mut node_child_indent: Option<usize> = None;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed == "---" || trimmed == "..." {
            continue;
        }
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent == 0 {
            if let Some(rest) = trimmed.strip_prefix("node:") {
                let rest_trim = rest.trim();
                if rest_trim.is_empty() || rest_trim.starts_with('#') {
                    in_node_block = true;
                    node_child_indent = None;
                    continue;
                }
                if let Ok(inline_val) = serde_json::from_str::<Value>(rest_trim) {
                    if let Some(uid) = inline_val["user_id"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        return Some(uid.to_string());
                    }
                }
            }
            in_node_block = false;
            node_child_indent = None;
            continue;
        }
        if !in_node_block {
            continue;
        }
        let expected_indent = *node_child_indent.get_or_insert(indent);
        if indent != expected_indent {
            continue;
        }
        let Some(raw_val) = trimmed.strip_prefix("user_id:") else {
            continue;
        };
        let v = raw_val.trim();
        if v.is_empty() || v == "~" || v == "null" {
            return None;
        }
        let unquoted = if v.starts_with('\'') && v.len() >= 2 {
            // Single-quoted YAML scalar: find closing single quote ('' escapes a literal ').
            let bytes = v.as_bytes();
            let mut idx = 1;
            let mut out = String::new();
            while idx < bytes.len() {
                if bytes[idx] == b'\'' {
                    if idx + 1 < bytes.len() && bytes[idx + 1] == b'\'' {
                        out.push('\'');
                        idx += 2;
                        continue;
                    }
                    break;
                }
                if let Some(ch) = v[idx..].chars().next() {
                    out.push(ch);
                    idx += ch.len_utf8();
                } else {
                    break;
                }
            }
            out
        } else if v.starts_with('"') {
            serde_json::from_str::<String>(v)
                .ok()
                .or_else(|| v.strip_prefix('"')?.split('"').next().map(str::to_string))?
        } else {
            let without_comment = match v.find(" #") {
                Some(pos) => &v[..pos],
                None => v,
            };
            without_comment.trim().to_string()
        };
        let cleaned = unquoted.trim();
        return if cleaned.is_empty() { None } else { Some(cleaned.to_string()) };
    }
    None
}

fn advertised_manifest_path(paths: &DesktopPaths, origin: &str) -> PathBuf {
    paths.desktop_home.join("update-offers").join(crate::config::sha256_hex(origin.as_bytes()))
}

fn previous_ui_pointer(bundle: &crate::local_node::ActiveBundlePaths) -> Option<DesktopUiOriginPointer> {
    Some(DesktopUiOriginPointer {
        version: bundle.version.clone(),
        sha256: bundle.sha256.clone()?,
        version_root: bundle.version_root.to_string_lossy().into_owned(),
        updated_at_epoch: now_secs(),
    })
}

/// Keep the last served bundle as the fallback for updates initiated remotely by a node.
pub fn remember_served_ui(paths: &DesktopPaths, origin: &str, bundle: &crate::local_node::ActiveBundlePaths) {
    let mut ui = read_ui_active_file(paths);
    if !ui.origins.contains_key(origin) {
        if let Some(pointer) = previous_ui_pointer(bundle) {
            ui.origins.insert(origin.to_string(), pointer);
            let _ = write_ui_active_file(paths, &ui);
        }
    }
}

/// Finish a provisional WebView switch only if this document still belongs to that switch.
pub fn finish_ui_boot(state: &Arc<HostSharedState>, storage_key: &str, sha: &str, loaded: bool) {
    let cfg = state.host_config.read().unwrap();
    if cfg.storage_key() != storage_key { return; }
    let mut ui = read_ui_active_file(&state.paths);
    let Some(active) = ui.origins.get(storage_key) else { return; };
    if active.sha256 != sha { return; }
    let version = active.version.clone();
    let Some(previous) = ui.previous_ui.remove(storage_key) else { return; };
    if loaded {
        ui.just_updated.insert(storage_key.to_string(), version);
    } else {
        ui.origins.insert(storage_key.to_string(), previous.clone());
        ui.just_updated.remove(storage_key);
        ui.rollback_blocked.insert(storage_key.to_string(), sha.to_string());
    }
    if write_ui_active_file(&state.paths, &ui).is_err() { return; }
    drop(cfg);
    if !loaded {
        let mut map = state.updater.by_origin.lock().unwrap();
        let rt = map.entry(storage_key.to_string()).or_default();
        rt.phase = "failed".into();
        rt.error_code = Some("switch_rolled_back".into());
        drop(map);
        if storage_key == crate::config::SOLO_STORAGE_KEY {
            if let Ok(active_path) = state.paths.desktop_active_path(storage_key) {
                if let Ok(raw) = fs::read_to_string(&active_path) {
                    if let Ok(mut val) = serde_json::from_str::<Value>(&raw) {
                        if let Some(obj) = val.as_object_mut() {
                            obj.insert("sha256".to_string(), json!(previous.sha256));
                            obj.insert("version".to_string(), json!(previous.version));
                            obj.insert("version_root".to_string(), json!(previous.version_root));
                            obj.insert(
                                "ui_root".to_string(),
                                json!(Path::new(&previous.version_root).join("ui").to_string_lossy()),
                            );
                            obj.insert("updated_at_epoch".to_string(), json!(now_secs()));
                            let _ = write_private_json(&active_path, &val);
                        }
                    }
                }
            }
            let state_rb = state.clone();
            tokio::spawn(async move {
                let _solo_guard = state_rb.solo_transition_lock.lock().await;
                if !state_rb.host_config.read().unwrap().is_solo() {
                    return;
                }
                let _pause = SoloUpdatePauseGuard::new(&state_rb);
                crate::host_server::stop_solo_node_only(&state_rb).await;
                crate::local_im::stop_active_solo_im(&state_rb).await;
                if let Ok(prev_bundle) = resolve_active_ui_bundle(
                    &state_rb.paths,
                    crate::config::SOLO_STORAGE_KEY,
                    state_rb.dev_repo_root.as_deref(),
                ) {
                    match crate::local_im::start_and_bootstrap_solo_for_bundle(&state_rb, &prev_bundle, None).await {
                        Ok(()) => {
                            state_rb.set_solo_ready();
                            refresh_solo_notification_daemon(&state_rb);
                        }
                        Err(err) => {
                            state_rb.set_solo_failed(err.into_message());
                        }
                    }
                }
            });
        }
        state.updater.reload_generation.fetch_add(1, Ordering::SeqCst);
        state.ui_bridge.reload_webview(None);
    }
    notify_ui_updater_changed(state, storage_key);
}

/// Safely promote an already-staged `.ready` hot update on startup ONLY when the local node is NOT already online,
/// saving a rollback backup in case `supervise_node`'s initial `start` fails.
pub fn try_promote_staged_update_on_startup(state: &HostSharedState, im_origin: &str, owner_id: Option<&str>) {
    let prefs = read_updater_prefs(&state.paths);
    if !prefs.auto_update {
        return;
    }
    let Ok(current_bundle) = resolve_active_ui_bundle(&state.paths, im_origin, state.dev_repo_root.as_deref()) else {
        return;
    };
    if current_bundle.version == "source" {
        return;
    }
    let ui_active = read_ui_active_file(&state.paths);
    let trusted = load_trusted_release_config(&state.paths, Some(&current_bundle.version_root));
    let expected_platform = format!("desktop-{}", current_desktop_platform_id());

    // Content-addressed bundles are shared. Only this service's last verified offer
    // authorizes a startup switch, including when multiple IMs use the official CDN.
    let Ok(raw) = fs::read(advertised_manifest_path(&state.paths, im_origin)) else { return; };
    let Ok(offer) = serde_json::from_slice(&raw) else { return; };
    let Some(target) = parse_desktop_release_manifest(&offer, &expected_platform, &trusted) else { return; };
    let target_root = state.paths.desktop_home.join("versions").join(&target.sha256);
    if ui_active.rollback_blocked.get(im_origin) == Some(&target.sha256) || ui_active.deferred_auto.get(im_origin) == Some(&target.sha256)
        || classify_target_release(&current_bundle.version, current_bundle.sha256.as_deref(), &target) != Some(UpdaterMode::HotBundle)
        || !verify_ready_ui_version_root(&target_root)
    {
        return;
    }

    // Inspect local connection state: NEVER overwrite `.desktop-active.json` if a live node is already running or foreign-owned!
    let mut prev_node_ptr: Option<Value> = None;
    let mut update_node_ptr_path: Option<PathBuf> = None;
    if let Ok(conn_dir) = state.paths.connection_dir(im_origin) {
        if conn_dir.join(".gateway-state.json").is_file() {
            // A node may already be alive; let normal runtime `NodeUpdates` coordinate task-draining switch instead.
            return;
        }
        let active_path = conn_dir.join(".desktop-active.json");
        let cfg_path = conn_dir.join("config.yaml");
        if active_path.is_file() && cfg_path.is_file() {
            let same_owner = owner_id.and_then(|oid| {
                let raw_cfg = fs::read_to_string(&cfg_path).ok()?;
                let cfg_owner = parse_node_owner_id_from_config(&raw_cfg)?;
                Some(cfg_owner == oid)
            }) == Some(true);
            if same_owner {
                if let Ok(raw_ptr) = fs::read_to_string(&active_path) {
                    prev_node_ptr = serde_json::from_str::<Value>(&raw_ptr).ok();
                    update_node_ptr_path = Some(active_path);
                }
            }
        }
    }

    let mut next_ui = ui_active;
    let prev_ui_ptr = next_ui.origins.get(im_origin).cloned();
    let root_str = target_root.to_string_lossy().to_string();
    next_ui.origins.insert(
        im_origin.to_string(),
        DesktopUiOriginPointer {
            version: target.version.clone(),
            sha256: target.sha256.clone(),
            version_root: root_str.clone(),
            updated_at_epoch: now_secs(),
        },
    );
    if let Some(previous) = previous_ui_pointer(&current_bundle) { next_ui.previous_ui.insert(im_origin.to_string(), previous); }
    next_ui.just_updated.remove(im_origin);
    if write_ui_active_file(&state.paths, &next_ui).is_err() {
        return;
    }

    if let (Some(path), Some(mut node_ptr)) = (update_node_ptr_path, prev_node_ptr.clone()) {
        if let Some(obj) = node_ptr.as_object_mut() {
            obj.insert("sha256".to_string(), json!(target.sha256));
            obj.insert("version".to_string(), json!(target.version));
            obj.insert("version_root".to_string(), json!(root_str));
            obj.insert("ui_root".to_string(), json!(target_root.join("ui").to_string_lossy()));
            obj.insert("updated_at_epoch".to_string(), json!(now_secs()));
            let _ = write_private_json(&path, &node_ptr);
        }
    }

    state.updater.startup_backups.lock().unwrap().insert(
        im_origin.to_string(),
        StartupPromotionBackup {
            im_origin: im_origin.to_string(),
            promoted_sha256: target.sha256,
            prev_ui_ptr,
            prev_node_ptr,
        },
    );
}

pub fn clear_startup_promotion_backup(state: &HostSharedState, im_origin: &str) {
    state.updater.startup_backups.lock().unwrap().remove(im_origin);
}

/// Roll back startup-promoted pointers if `supervise_node`'s initial `start` fails, restoring the previous working bundle.
pub fn rollback_startup_promotion_if_needed(state: &HostSharedState, im_origin: &str) -> bool {
    let Some(backup) = state.updater.startup_backups.lock().unwrap().remove(im_origin) else {
        return false;
    };
    let mut ui_active = read_ui_active_file(&state.paths);
    if let Some(prev_ui) = backup.prev_ui_ptr {
        ui_active.origins.insert(im_origin.to_string(), prev_ui);
    } else {
        ui_active.origins.remove(im_origin);
    }
    ui_active.just_updated.remove(im_origin);
    ui_active.previous_ui.remove(im_origin);
    ui_active.rollback_blocked.insert(im_origin.to_string(), backup.promoted_sha256.clone());
    let _ = write_ui_active_file(&state.paths, &ui_active);

    if let (Ok(active_path), Some(prev_node)) = (state.paths.desktop_active_path(im_origin), backup.prev_node_ptr) {
        let _ = write_private_json(&active_path, &prev_node);
    }

    {
        let mut map = state.updater.by_origin.lock().unwrap();
        let rt = map.entry(im_origin.to_string()).or_default();
        rt.phase = "failed".to_string();
        rt.error_code = Some("switch_rolled_back".to_string());
    }
    let _ = crate::local_node::reconcile_webview_ui_cache(
        &state.paths,
        im_origin,
        state.dev_repo_root.as_deref(),
        state.seed_archives_dir.as_deref(),
    );
    state.updater.reload_generation.fetch_add(1, Ordering::SeqCst);
    if state.host_config.read().unwrap().storage_key() == im_origin {
        state.ui_bridge.reload_webview(None);
    }
    notify_ui_updater_changed(state, im_origin);
    append_host_log(
        Some(&state.paths),
        "WARN",
        &format!("Rolled back failed startup promotion {} for {}", backup.promoted_sha256, im_origin),
    );
    true
}

/// Synchronize `desktop-ui-active.json` when `update-worker.ts` completes or rolls back and hits `/desktop/internal/reload-assets`.
pub fn on_internal_reload_assets(state: &HostSharedState, expected_origin: &str) {
    let context = state.host_config.read().unwrap();
    let storage_key = context.storage_key();
    if expected_origin != context.im_origin && expected_origin != storage_key { return; }
    let stored_owner = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(&storage_key)
        .map(|s| s.owner_id.clone());

    if let (Some(owner_id), Ok(conn_dir)) = (stored_owner, state.paths.connection_dir(&storage_key)) {
        let cfg_path = conn_dir.join("config.yaml");
        let active_path = conn_dir.join(".desktop-active.json");
        let same_owner = fs::read_to_string(&cfg_path)
            .ok()
            .and_then(|raw| parse_node_owner_id_from_config(&raw))
            .map(|uid| uid == owner_id)
            .unwrap_or(false);

        if same_owner && active_path.is_file() {
            if let Ok(raw_ptr) = fs::read_to_string(&active_path) {
                if let Ok(ptr_val) = serde_json::from_str::<Value>(&raw_ptr) {
                    if let (Some(ver), Some(sha), Some(vroot)) = (
                        ptr_val["version"].as_str(),
                        ptr_val["sha256"].as_str(),
                        ptr_val["version_root"].as_str(),
                    ) {
                        if verify_ready_ui_version_root(Path::new(vroot)) {
                            let mut ui_active = read_ui_active_file(&state.paths);
                            let prev_ptr = ui_active.origins.get(&storage_key).cloned();
                            let prev_sha = prev_ptr.as_ref().map(|p| p.sha256.clone());
                            let is_forward_upgrade = match prev_ptr.as_ref() {
                                Some(prev) => match (parse_strict_semver(ver), parse_strict_semver(&prev.version)) {
                                    (Some(next_v), Some(prev_v)) => next_v > prev_v,
                                    _ => prev.sha256 != sha,
                                },
                                None => true,
                            };
                            ui_active.origins.insert(
                                storage_key.clone(),
                                DesktopUiOriginPointer {
                                    version: ver.to_string(),
                                    sha256: sha.to_string(),
                                    version_root: vroot.to_string(),
                                    updated_at_epoch: now_secs(),
                                },
                            );
                            if prev_sha.as_deref() != Some(sha) {
                                ui_active.just_updated.remove(&storage_key);
                                if let Some(previous) = prev_ptr.filter(|_| is_forward_upgrade) {
                                    ui_active.previous_ui.insert(storage_key.clone(), previous);
                                } else {
                                    ui_active.previous_ui.remove(&storage_key);
                                }
                            }
                            let _ = write_ui_active_file(&state.paths, &ui_active);
                            prune_stale_update_cache(&state.paths, &[sha.to_string()]);
                        }
                    }
                }
            }
        }
    }

    let _ = crate::local_node::reconcile_webview_ui_cache(
        &state.paths,
        &storage_key,
        state.dev_repo_root.as_deref(),
        state.seed_archives_dir.as_deref(),
    );
    state.updater.reload_generation.fetch_add(1, Ordering::SeqCst);
    state.ui_bridge.reload_webview(None);
    notify_ui_updater_changed(state, &storage_key);
}

fn is_current_check_generation(state: &HostSharedState, origin: &str, expected_gen: u64) -> bool {
    state
        .updater
        .by_origin
        .lock()
        .unwrap()
        .get(origin)
        .is_some_and(|rt| rt.check_generation == expected_gen)
}

fn finish_update_check(
    state: &HostSharedState,
    origin: &str,
    expected_gen: Option<u64>,
    update: impl FnOnce(&mut OriginUpdaterRuntime),
) -> DesktopUpdaterSnapshot {
    let updated = {
        let mut map = state.updater.by_origin.lock().unwrap();
        let rt = map.entry(origin.to_owned()).or_default();
        if let Some(gen) = expected_gen {
            if rt.check_generation != gen {
                false
            } else {
                rt.checking_started_at = None;
                update(rt);
                rt.last_checked_at = Some(now_iso_string());
                true
            }
        } else {
            rt.checking_started_at = None;
            update(rt);
            rt.last_checked_at = Some(now_iso_string());
            true
        }
    };
    if updated {
        notify_ui_updater_changed(state, origin);
    }
    build_updater_snapshot(state)
}

fn finish_hot_bundle_stage(
    state: &HostSharedState,
    origin: &str,
    result: Result<PathBuf, (String, &'static str)>,
    source: &str,
) -> bool {
    let staged = result.is_ok();
    let (phase, error) = match result {
        Ok(_) => ("ready_to_switch", None),
        Err((_, "cancelled")) => ("available", None),
        Err((detail, code)) => {
            append_host_log(Some(&state.paths), "WARN", &format!("{source} stage failed: {detail}"));
            ("failed", Some(code))
        }
    };
    if let Some(rt) = state.updater.by_origin.lock().unwrap().get_mut(origin) {
        rt.phase = phase.to_owned();
        rt.progress = None;
        rt.cancel_tx = None;
        if let Some(code) = error {
            rt.error_code = Some(code.to_owned());
        }
    }
    notify_ui_updater_changed(state, origin);
    staged
}

pub async fn check_for_updates(state: Arc<HostSharedState>, manual: bool) -> DesktopUpdaterSnapshot {
    let cfg = state.host_config.read().unwrap().clone();
    if !state.is_workspace_ready(&cfg) || (!manual && !read_updater_prefs(&state.paths).auto_update) {
        return build_updater_snapshot(&state);
    }
    let storage_key = cfg.storage_key();
    let runtime_origin = cfg.runtime_im_origin();
    let context_epoch = cfg.context_epoch;

    let Ok(current_bundle) = resolve_active_ui_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref()) else {
        return build_updater_snapshot(&state);
    };
    if current_bundle.version == "source" && state.seed_archives_dir.is_none() {
        return finish_update_check(&state, &storage_key, None, |rt| {
            rt.phase = "source_mode".to_owned();
        });
    }

    // Avoid clobbering an active download/switch. Allow manual retries (or stale checks past timeout)
    // to supersede a dead or hung `checking` attempt cleanly via `check_generation`.
    let my_generation = {
        let mut map = state.updater.by_origin.lock().unwrap();
        let rt = map.entry(storage_key.clone()).or_default();
        if rt.installer_launch.strong_count() != 0 || matches!(
            rt.phase.as_str(),
            "preparing" | "downloading_installer" | "waiting_for_tasks" | "switching"
        ) {
            drop(map);
            return build_updater_snapshot(&state);
        }
        if rt.phase == "checking" {
            let still_fresh = rt
                .checking_started_at
                .is_some_and(|started| started.elapsed() < STALE_CHECKING_THRESHOLD);
            if !manual && still_fresh {
                drop(map);
                return build_updater_snapshot(&state);
            }
        }
        rt.check_generation = rt.check_generation.wrapping_add(1);
        rt.checking_started_at = Some(Instant::now());
        rt.phase = "checking".to_string();
        rt.error_code = None;
        rt.check_generation
    };
    if manual {
        notify_ui_updater_changed(&state, &storage_key);
    }

    let expected_platform = format!("desktop-{}", current_desktop_platform_id());
    let client = state.im_api_client(&storage_key);
    let res = if cfg!(target_os = "windows") {
        desktop_http::WINDOWS_MANIFEST.request(&client, &runtime_origin)
    } else {
        desktop_http::MAC_MANIFEST.request(&client, &runtime_origin)
    }
    .send()
    .await;

    // Ensure server did not switch while fetching manifest.
    {
        let latest_cfg = state.host_config.read().unwrap().clone();
        if latest_cfg.storage_key() != storage_key || latest_cfg.context_epoch != context_epoch {
            let mut map = state.updater.by_origin.lock().unwrap();
            if let Some(rt) = map.get_mut(&storage_key) {
                if rt.check_generation == my_generation && rt.phase == "checking" {
                    rt.phase.clear();
                    rt.checking_started_at = None;
                }
            }
            return build_updater_snapshot(&state);
        }
    }
    if !is_current_check_generation(&state, &storage_key, my_generation) {
        return build_updater_snapshot(&state);
    }

    let network_failure = |include_empty_phase: bool| {
        finish_update_check(&state, &storage_key, Some(my_generation), |rt| {
            if manual || rt.phase == "checking" || (include_empty_phase && rt.phase.is_empty()) {
                rt.phase = "failed".to_owned();
                rt.error_code = Some("network_unreachable".to_owned());
            }
        })
    };
    let no_target = |phase: &str| {
        finish_update_check(&state, &storage_key, Some(my_generation), |rt| {
            rt.phase = phase.to_owned();
            rt.mode = None;
            rt.target = None;
            rt.progress = None;
            rt.error_code = None;
        })
    };
    let response = match res {
        Ok(r) => r,
        Err(err) => {
            append_host_log(Some(&state.paths), "WARN", &format!("Update check failed ({} {}): {}", runtime_origin, expected_platform, err));
            return network_failure(true);
        }
    };
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let unpublished = match status {
            404 => true,
            503 => response.text().await.unwrap_or_default().to_ascii_lowercase().contains("not published"),
            _ => false,
        };
        if unpublished {
            if !is_current_check_generation(&state, &storage_key, my_generation) {
                return build_updater_snapshot(&state);
            }
            let _ = fs::remove_file(advertised_manifest_path(&state.paths, &storage_key));
            return no_target("unpublished");
        }
        return network_failure(status == 503);
    }

    let invalid_manifest = || {
        finish_update_check(&state, &storage_key, Some(my_generation), |rt| {
            rt.phase = "failed".to_owned();
            rt.error_code = Some("manifest_verification_failed".to_owned());
        })
    };
    let Ok(raw_json) = response.json::<Value>().await else {
        return invalid_manifest();
    };
    let trusted = load_trusted_release_config(&state.paths, Some(&current_bundle.version_root));
    let Some(manifest) = parse_desktop_release_manifest(&raw_json, &expected_platform, &trusted) else {
        return invalid_manifest();
    };

    if !is_current_check_generation(&state, &storage_key, my_generation) {
        return build_updater_snapshot(&state);
    }
    let _ = write_private_json(&advertised_manifest_path(&state.paths, &storage_key), &raw_json);
    let Some(mode) = classify_target_release(&current_bundle.version, current_bundle.sha256.as_deref(), &manifest) else {
        return no_target("up_to_date");
    };

    let prefs = read_updater_prefs(&state.paths);
    if mode == UpdaterMode::HotBundle {
        let ready_root = state.paths.desktop_home.join("versions").join(&manifest.sha256);
        let already_staged = verify_ready_ui_version_root(&ready_root);
        let mut spawn_bg_stage = false;
        let mut cancel_rx_opt = None;
        {
            let mut map = state.updater.by_origin.lock().unwrap();
            let rt = map.entry(storage_key.clone()).or_default();
            if rt.check_generation != my_generation {
                drop(map);
                return build_updater_snapshot(&state);
            }
            rt.checking_started_at = None;
            rt.mode = Some(UpdaterMode::HotBundle);
            rt.target = Some(manifest.clone());
            rt.error_code = None;
            rt.last_checked_at = Some(now_iso_string());
            if manual {
                rt.dismissed_version = None;
            }
            if !manual && read_ui_active_file(&state.paths).rollback_blocked.get(&storage_key) == Some(&manifest.sha256) {
                rt.phase = "failed".to_string();
                rt.error_code = Some("switch_rolled_back".to_string());
            } else if already_staged {
                rt.phase = "ready_to_switch".to_string();
                rt.progress = None;
            } else if prefs.auto_update {
                rt.phase = "preparing".to_string();
                rt.progress = Some(UpdaterProgress {
                    downloaded_bytes: 0,
                    total_bytes: Some(manifest.size),
                    stage: "downloading".to_string(),
                });
                let (tx, rx) = watch::channel(false);
                rt.cancel_tx = Some(tx);
                cancel_rx_opt = Some(rx);
                spawn_bg_stage = true;
            } else {
                rt.phase = "available".to_string();
                rt.progress = None;
            }
        }
        notify_ui_updater_changed(&state, &storage_key);

        if already_staged {
            maybe_auto_apply_when_hidden(&state);
        } else if spawn_bg_stage {
            if let Some(cancel_rx) = cancel_rx_opt {
                let state_bg = state.clone();
                let key_bg = storage_key.clone();
                let manifest_bg = manifest.clone();
                tokio::spawn(async move {
                    let _guard = state_bg.updater.task_lock.lock().await;
                    let result = stage_hot_bundle(state_bg.clone(), key_bg.clone(), context_epoch, manifest_bg, cancel_rx).await;
                    if finish_hot_bundle_stage(&state_bg, &key_bg, result, "Background") {
                        maybe_auto_apply_when_hidden(&state_bg);
                    }
                });
            }
        }
    } else {
        // Outer Tauri shell / installer upgrade
        let installer_file = state
            .paths
            .desktop_home
            .join("cache/installers")
            .join(format!("{}-{}", manifest.installer.sha256, manifest.installer.filename));
        let installer_file_chk = installer_file.clone();
        let expected_inst_sha = manifest.installer.sha256.clone();
        let expected_inst_size = manifest.installer.size;
        let installer_verified = tokio::task::spawn_blocking(move || {
            let Ok(meta) = fs::metadata(&installer_file_chk) else {
                return false;
            };
            if !meta.is_file() || (expected_inst_size > 0 && meta.len() != expected_inst_size) {
                return false;
            }
            file_sha256(&installer_file_chk).ok().as_deref() == Some(expected_inst_sha.as_str())
        })
        .await
        .unwrap_or(false);
        {
            let mut map = state.updater.by_origin.lock().unwrap();
            let rt = map.entry(storage_key.clone()).or_default();
            if rt.check_generation != my_generation {
                drop(map);
                return build_updater_snapshot(&state);
            }
            rt.checking_started_at = None;
            rt.mode = Some(UpdaterMode::Installer);
            rt.target = Some(manifest.clone());
            rt.error_code = None;
            rt.progress = None;
            rt.last_checked_at = Some(now_iso_string());
            if manual {
                rt.dismissed_version = None;
            }
            if installer_verified {
                rt.phase = "installer_ready".to_string();
                rt.error_code = manual_install_error(&installer_file);
                rt.installer_path = Some(installer_file);
            } else {
                rt.phase = "available".to_string();
                rt.installer_path = None;
            }
        }
        notify_ui_updater_changed(&state, &storage_key);
    }

    build_updater_snapshot(&state)
}

pub async fn set_auto_update_preference(state: Arc<HostSharedState>, auto_update: bool) -> Result<DesktopUpdaterSnapshot, String> {
    write_updater_prefs(&state.paths, &UpdaterPrefsFile { auto_update })?;
    let storage_key = state.host_config.read().unwrap().storage_key();
    if !auto_update {
        let should_cancel = {
            let map = state.updater.by_origin.lock().unwrap();
            map.get(&storage_key).map(|rt| rt.phase == "preparing").unwrap_or(false)
        };
        if should_cancel {
            cancel_origin_tasks(&state, &storage_key);
        }
        notify_ui_updater_changed(&state, &storage_key);
        return Ok(build_updater_snapshot(&state));
    }

    notify_ui_updater_changed(&state, &storage_key);
    // When re-enabling auto_update, kick off background check/preparation immediately.
    let state_clone = state.clone();
    tokio::spawn(async move {
        let _ = check_for_updates(state_clone, false).await;
    });
    Ok(build_updater_snapshot(&state))
}

pub fn dismiss_updater_notice(state: &HostSharedState, kind: &str) -> DesktopUpdaterSnapshot {
    let storage_key = state.host_config.read().unwrap().storage_key();
    if kind == "just_updated" {
        let mut ui_active = read_ui_active_file(&state.paths);
        ui_active.just_updated.remove(&storage_key);
        let _ = write_ui_active_file(&state.paths, &ui_active);
    } else if kind == "capsule" {
        let mut map = state.updater.by_origin.lock().unwrap();
        if let Some(rt) = map.get_mut(&storage_key) {
            rt.dismissed_version = rt.target.as_ref().map(|t| t.version.clone());
        }
    } else if kind == "reopen_capsule" {
        let mut map = state.updater.by_origin.lock().unwrap();
        if let Some(rt) = map.get_mut(&storage_key) {
            rt.dismissed_version = None;
        }
    }
    notify_ui_updater_changed(state, &storage_key);
    build_updater_snapshot(state)
}

async fn obtain_im_access_token(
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

struct SoloUpdatePauseGuard<'a>(&'a HostSharedState);

impl<'a> SoloUpdatePauseGuard<'a> {
    fn new(state: &'a HostSharedState) -> Self {
        state.solo_update_paused.store(true, Ordering::SeqCst);
        Self(state)
    }
}

impl Drop for SoloUpdatePauseGuard<'_> {
    fn drop(&mut self) {
        self.0.solo_update_paused.store(false, Ordering::SeqCst);
    }
}

fn refresh_solo_notification_daemon(state: &HostSharedState) {
    if !state.host_config.read().unwrap().is_solo() {
        return;
    }
    let runtime_origin = state.active_solo_runtime_origin();
    let daemon_session = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(crate::config::SOLO_STORAGE_KEY)
        .cloned()
        .map(|session| crate::notifications::ActiveDaemonSession {
            storage_key: crate::config::SOLO_STORAGE_KEY.to_string(),
            im_origin: runtime_origin,
            session,
        });
    state.set_notification_session(daemon_session);
}

/// Atomically switch Solo workspace (`Solo Node + Solo IM + WebView UI`) to a staged `.ready` bundle,
/// automatically rolling back all pointers and restarting the previous Solo stack if startup fails.
pub(crate) async fn execute_solo_hot_bundle_switch(
    state: &Arc<HostSharedState>,
    expected_epoch: u64,
    target: &VerifiedDesktopManifest,
) -> Result<DesktopUpdaterSnapshot, String> {
    let storage_key = crate::config::SOLO_STORAGE_KEY.to_string();
    let _solo_guard = state.solo_transition_lock.lock().await;
    {
        let cfg = state.host_config.read().unwrap();
        if !cfg.is_solo() || cfg.context_epoch != expected_epoch {
            return Ok(build_updater_snapshot(state));
        }
    }

    let ready_root = state.paths.desktop_home.join("versions").join(&target.sha256);
    if !verify_ready_ui_version_root(&ready_root) {
        return Err("Staged update bundle is not ready".to_string());
    }

    let previous_bundle =
        resolve_active_ui_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())?;
    let prev_ui_active = read_ui_active_file(&state.paths);
    let solo_active_path = state.paths.desktop_active_path(&storage_key)?;
    let prev_active_raw = fs::read_to_string(&solo_active_path).ok();

    {
        let mut map = state.updater.by_origin.lock().unwrap();
        if let Some(rt) = map.get_mut(&storage_key) {
            rt.phase = "switching".to_string();
            rt.active_tasks = 0;
            rt.cancel_tx = None;
        }
    }
    notify_ui_updater_changed(state, &storage_key);

    let _pause = SoloUpdatePauseGuard::new(state);
    crate::host_server::stop_solo_node_only(state).await;
    crate::local_im::stop_active_solo_im(state).await;

    let root_str = ready_root.to_string_lossy().to_string();
    let mut next_ui = prev_ui_active.clone();
    if let Some(pointer) = previous_ui_pointer(&previous_bundle) {
        next_ui.previous_ui.insert(storage_key.clone(), pointer);
    }
    next_ui.origins.insert(
        storage_key.clone(),
        DesktopUiOriginPointer {
            version: target.version.clone(),
            sha256: target.sha256.clone(),
            version_root: root_str.clone(),
            updated_at_epoch: now_secs(),
        },
    );
    next_ui.just_updated.remove(&storage_key);
    next_ui.rollback_blocked.remove(&storage_key);
    write_ui_active_file(&state.paths, &next_ui)?;

    if let Some(ref raw) = prev_active_raw {
        if let Ok(mut val) = serde_json::from_str::<Value>(raw) {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("sha256".to_string(), json!(target.sha256));
                obj.insert("version".to_string(), json!(target.version));
                obj.insert("version_root".to_string(), json!(root_str));
                obj.insert("ui_root".to_string(), json!(ready_root.join("ui").to_string_lossy()));
                obj.insert("updated_at_epoch".to_string(), json!(now_secs()));
                let _ = write_private_json(&solo_active_path, &val);
            }
        }
    }

    let target_bundle =
        resolve_active_ui_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())?;
    match crate::local_im::start_and_bootstrap_solo_for_bundle(state, &target_bundle, None).await {
        Ok(()) => {
            state.set_solo_ready();
            refresh_solo_notification_daemon(state);
            {
                let mut map = state.updater.by_origin.lock().unwrap();
                if let Some(rt) = map.get_mut(&storage_key) {
                    rt.phase = "up_to_date".to_string();
                    rt.mode = None;
                    rt.target = None;
                    rt.progress = None;
                    rt.error_code = None;
                    rt.node_operation_id = None;
                }
            }
            prune_stale_update_cache(&state.paths, &[target.sha256.clone()]);
            let _ = crate::local_node::reconcile_webview_ui_cache(
                &state.paths,
                &storage_key,
                state.dev_repo_root.as_deref(),
                state.seed_archives_dir.as_deref(),
            );
            state.updater.reload_generation.fetch_add(1, Ordering::SeqCst);
            state.ui_bridge.reload_webview(None);
            notify_ui_updater_changed(state, &storage_key);
            Ok(build_updater_snapshot(state))
        }
        Err(fail) => {
            let reason = fail.into_message();
            append_host_log(
                Some(&state.paths),
                "WARN",
                &format!(
                    "Solo hot-bundle switch to {} ({}) failed ({}); rolling back to {}",
                    target.version, target.sha256, reason, previous_bundle.version
                ),
            );
            let mut restored_ui = prev_ui_active;
            restored_ui.previous_ui.remove(&storage_key);
            restored_ui.just_updated.remove(&storage_key);
            restored_ui
                .rollback_blocked
                .insert(storage_key.clone(), target.sha256.clone());
            let _ = write_ui_active_file(&state.paths, &restored_ui);
            if let Some(raw) = prev_active_raw {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    let _ = write_private_json(&solo_active_path, &val);
                }
            } else {
                let _ = fs::remove_file(&solo_active_path);
            }

            match crate::local_im::start_and_bootstrap_solo_for_bundle(state, &previous_bundle, None).await {
                Ok(()) => {
                    state.set_solo_ready();
                    refresh_solo_notification_daemon(state);
                }
                Err(rb_err) => {
                    state.set_solo_failed(rb_err.into_message());
                }
            }

            {
                let mut map = state.updater.by_origin.lock().unwrap();
                let rt = map.entry(storage_key.clone()).or_default();
                rt.phase = "failed".to_string();
                rt.error_code = Some("switch_rolled_back".to_string());
                rt.progress = None;
                rt.node_operation_id = None;
                rt.cancel_tx = None;
            }
            let _ = crate::local_node::reconcile_webview_ui_cache(
                &state.paths,
                &storage_key,
                state.dev_repo_root.as_deref(),
                state.seed_archives_dir.as_deref(),
            );
            state.updater.reload_generation.fetch_add(1, Ordering::SeqCst);
            state.ui_bridge.reload_webview(None);
            notify_ui_updater_changed(state, &storage_key);
            Ok(build_updater_snapshot(state))
        }
    }
}

fn next_poller_interval(current: Duration, changed: bool) -> Duration {
    if changed {
        POLLER_INITIAL_INTERVAL
    } else {
        (current + Duration::from_secs(2)).min(POLLER_MAX_INTERVAL)
    }
}

fn spawn_solo_task_drain_poller(
    state: Arc<HostSharedState>,
    expected_epoch: u64,
    target: VerifiedDesktopManifest,
    mut cancel_rx: watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        let storage_key = crate::config::SOLO_STORAGE_KEY.to_string();
        let mut poll_interval = POLLER_INITIAL_INTERVAL;
        loop {
            tokio::select! {
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        let mut ui = read_ui_active_file(&state.paths);
                        ui.deferred_auto.insert(storage_key.clone(), target.sha256.clone());
                        let _ = write_ui_active_file(&state.paths, &ui);
                        {
                            let mut map = state.updater.by_origin.lock().unwrap();
                            if let Some(rt) = map.get_mut(&storage_key) {
                                rt.phase = "ready_to_switch".to_string();
                                rt.active_tasks = 0;
                                rt.cancel_tx = None;
                            }
                        }
                        notify_ui_updater_changed(&state, &storage_key);
                        return;
                    }
                }
                _ = tokio::time::sleep(poll_interval) => {}
            }

            if *cancel_rx.borrow() {
                return;
            }
            let cfg = state.host_config.read().unwrap().clone();
            if !cfg.is_solo() || cfg.context_epoch != expected_epoch || state.shutdown_tx.lock().unwrap().is_none() {
                return;
            }
            let owner_opt = state
                .sessions
                .read()
                .unwrap()
                .by_origin
                .get(&storage_key)
                .map(|s| s.owner_id.clone());
            let mut active_tasks: u64 = 0;
            if let (Some(owner_id), Ok(bundle)) = (
                owner_opt,
                resolve_active_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref()),
            ) {
                let paths_cl = state.paths.clone();
                let runtime_cl = state.active_solo_runtime_origin();
                if let Ok(Ok(inspected)) = tokio::task::spawn_blocking(move || {
                    crate::local_node::run_local_admin_sync(
                        &paths_cl,
                        &bundle,
                        &runtime_cl,
                        LocalAdminCommand::Inspect,
                        Some(&owner_id),
                        None,
                        None,
                        Some(crate::config::SOLO_STORAGE_KEY),
                    )
                })
                .await
                {
                    if inspected.ok {
                        active_tasks = inspected.body["active_tasks"].as_u64().unwrap_or(0);
                    }
                }
            }
            if active_tasks > 0 {
                let changed = {
                    let mut map = state.updater.by_origin.lock().unwrap();
                    if let Some(rt) = map.get_mut(&storage_key) {
                        let was_same = rt.phase == "waiting_for_tasks" && rt.active_tasks == active_tasks;
                        rt.phase = "waiting_for_tasks".to_string();
                        rt.active_tasks = active_tasks;
                        !was_same
                    } else {
                        false
                    }
                };
                if changed {
                    notify_ui_updater_changed(&state, &storage_key);
                }
                poll_interval = next_poller_interval(poll_interval, changed);
                continue;
            }

            let _ = execute_solo_hot_bundle_switch(&state, expected_epoch, &target).await;
            return;
        }
    });
}

pub async fn apply_desktop_update(
    state: Arc<HostSharedState>,
    bearer_override: Option<String>,
) -> Result<DesktopUpdaterSnapshot, String> {
    apply_desktop_update_internal(state, bearer_override, false).await
}

async fn apply_desktop_update_internal(
    state: Arc<HostSharedState>,
    bearer_override: Option<String>,
    silent_auto: bool,
) -> Result<DesktopUpdaterSnapshot, String> {
    let cfg = state.host_config.read().unwrap().clone();
    let storage_key = cfg.storage_key();
    let runtime_origin = cfg.runtime_im_origin();
    let context_epoch = cfg.context_epoch;

    let (mode, target_opt, current_phase) = {
        let map = state.updater.by_origin.lock().unwrap();
        let rt = map.get(&storage_key);
        (
            rt.and_then(|r| r.mode),
            rt.and_then(|r| r.target.clone()),
            rt.map(|r| r.phase.clone()).unwrap_or_default(),
        )
    };

    let (Some(mode), Some(target)) = (mode, target_opt) else {
        return Ok(check_for_updates(state, !silent_auto).await);
    };

    if mode == UpdaterMode::Installer {
        let dest = state
            .paths
            .desktop_home
            .join("cache/installers")
            .join(format!("{}-{}", target.installer.sha256, target.installer.filename));
        let (tx, rx) = watch::channel(false);
        {
            let mut map = state.updater.by_origin.lock().unwrap();
            let Some(rt) = map.get_mut(&storage_key) else {
                drop(map);
                return Ok(build_updater_snapshot(&state));
            };
            let retry_installer = rt.phase == "failed"
                && rt.error_code.as_deref().is_some_and(|code| code.starts_with("installer_"));
            if (rt.phase != "available" && !retry_installer)
                || rt.target.as_ref() != Some(&target) || rt.mode != Some(UpdaterMode::Installer)
            {
                drop(map);
                return Ok(build_updater_snapshot(&state));
            }
            rt.phase = "downloading_installer".into();
            rt.error_code = None;
            rt.progress = Some(UpdaterProgress {
                downloaded_bytes: 0,
                total_bytes: Some(target.installer.size),
                stage: "downloading".into(),
            });
            rt.cancel_tx = Some(tx.clone());
        }
        notify_ui_updater_changed(&state, &storage_key);

        let state_bg = state.clone();
        let key_bg = storage_key.clone();
        tokio::spawn(async move {
            // Shares the writer lock with cache staging. A cancelled task cannot publish over its successor.
            let _guard = state_bg.updater.task_lock.lock().await;
            let result = installer_download::download(
                &target.installer, &dest, rx, &state_bg, &key_bg, context_epoch, |downloaded| {
                    let mut map = state_bg.updater.by_origin.lock().unwrap();
                    if let Some(rt) = map.get_mut(&key_bg) {
                        if rt.cancel_tx.as_ref().is_some_and(|active| active.same_channel(&tx)) {
                            rt.progress = Some(UpdaterProgress {
                                downloaded_bytes: downloaded,
                                total_bytes: Some(target.installer.size),
                                stage: "downloading".into(),
                            });
                        }
                    }
                },
            ).await;
            let ready = {
                let mut map = state_bg.updater.by_origin.lock().unwrap();
                let Some(rt) = map.get_mut(&key_bg) else { return; };
                if !rt.cancel_tx.as_ref().is_some_and(|active| active.same_channel(&tx)) {
                    return;
                }
                let ready = result.is_ok() && !*tx.borrow();
                rt.progress = None;
                rt.cancel_tx = None;
                match result {
                    Ok(()) if ready => {
                        rt.phase = "installer_ready".into();
                        rt.error_code = manual_install_error(&dest);
                        rt.installer_path = Some(dest);
                    }
                    Ok(()) | Err((_, "cancelled")) => rt.phase = "available".into(),
                    Err((detail, code)) => {
                        append_host_log(Some(&state_bg.paths), "WARN", &format!("Installer download failed: {detail}"));
                        rt.phase = "failed".into();
                        rt.error_code = Some(code.into());
                    }
                }
                ready
            };
            if ready {
                prune_stale_update_cache(&state_bg.paths, &[target.installer.sha256]);
            }
            notify_ui_updater_changed(&state_bg, &key_bg);
        });
        return Ok(build_updater_snapshot(&state));
    }

    // `mode == HotBundle`
    let ready_root = state.paths.desktop_home.join("versions").join(&target.sha256);
    if !verify_ready_ui_version_root(&ready_root) {
        if current_phase == "preparing" {
            return Ok(build_updater_snapshot(&state));
        }
        let (tx, rx) = watch::channel(false);
        {
            let mut map = state.updater.by_origin.lock().unwrap();
            let rt = map.entry(storage_key.clone()).or_default();
            rt.phase = "preparing".to_string();
            rt.error_code = None;
            rt.progress = Some(UpdaterProgress {
                downloaded_bytes: 0,
                total_bytes: Some(target.size),
                stage: "downloading".to_string(),
            });
            rt.cancel_tx = Some(tx);
        }
        notify_ui_updater_changed(&state, &storage_key);
        let _guard = state.updater.task_lock.lock().await;
        let result = stage_hot_bundle(state.clone(), storage_key.clone(), context_epoch, target.clone(), rx).await;
        if !finish_hot_bundle_stage(&state, &storage_key, result, "On-demand") {
            return Ok(build_updater_snapshot(&state));
        }
    }

    // Re-verify server did not switch during staging.
    {
        let latest_cfg = state.host_config.read().unwrap().clone();
        if latest_cfg.storage_key() != storage_key || latest_cfg.context_epoch != context_epoch {
            return Ok(build_updater_snapshot(&state));
        }
    }

    // Determine local node ownership for `storage_key`.
    let auth_pair = obtain_im_access_token(&state, &storage_key, &runtime_origin, bearer_override).await;
    let session_owner = auth_pair
        .as_ref()
        .map(|(_, o)| o.clone())
        .or_else(|| {
            state
                .sessions
                .read()
                .unwrap()
                .by_origin
                .get(&storage_key)
                .map(|s| s.owner_id.clone())
        });

    let mut ownership = "unbound".to_string();
    let mut local_node_id: Option<String> = None;
    let mut node_at_target = false;
    let mut local_active_tasks: u64 = 0;

    if let (Some(owner_id), Ok(bundle)) = (
        session_owner.clone(),
        resolve_active_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref()),
    ) {
        node_at_target = bundle.sha256.as_ref() == Some(&target.sha256);
        let paths_cl = state.paths.clone();
        let runtime_cl = runtime_origin.clone();
        let key_cl = storage_key.clone();
        if let Ok(Ok(inspected)) = tokio::task::spawn_blocking(move || {
            crate::local_node::run_local_admin_sync(
                &paths_cl,
                &bundle,
                &runtime_cl,
                LocalAdminCommand::Inspect,
                Some(&owner_id),
                None,
                None,
                Some(&key_cl),
            )
        })
        .await
        {
            if inspected.ok {
                ownership = inspected.body["ownership"].as_str().unwrap_or("unbound").to_string();
                local_node_id = inspected.body["node_id"].as_str().map(str::to_string);
                local_active_tasks = inspected.body["active_tasks"].as_u64().unwrap_or(0);
            }
        }
    }

    let current = state.host_config.read().unwrap().clone();
    let attention = state.ui_bridge.window_attention();
    if current.storage_key() != storage_key || current.context_epoch != context_epoch
        || silent_auto && (attention.window_visible || attention.has_unsaved_form || !read_updater_prefs(&state.paths).auto_update)
    {
        return Ok(build_updater_snapshot(&state));
    }

    // D7.2: Solo mode coordinates `Solo Node + Solo IM + WebView UI` atomically inside Desktop host.
    if current.is_solo() {
        if silent_auto && local_active_tasks > 0 {
            return Ok(build_updater_snapshot(&state));
        }
        if local_active_tasks > 0 {
            let (tx, rx) = watch::channel(false);
            {
                let mut map = state.updater.by_origin.lock().unwrap();
                if let Some(rt) = map.get_mut(&storage_key) {
                    rt.phase = "waiting_for_tasks".to_string();
                    rt.active_tasks = local_active_tasks;
                    rt.node_operation_id = None;
                    rt.cancel_tx = Some(tx);
                }
            }
            notify_ui_updater_changed(&state, &storage_key);
            spawn_solo_task_drain_poller(state.clone(), context_epoch, target, rx);
            return Ok(build_updater_snapshot(&state));
        }
        return execute_solo_hot_bundle_switch(&state, context_epoch, &target).await;
    }

    if ownership == "managed_online" && !node_at_target {
        if silent_auto && local_active_tasks > 0 {
            // In silent background auto-mode, never gate new incoming messages while tasks are still running.
            return Ok(build_updater_snapshot(&state));
        }
        let Some((access_token, _)) = auth_pair else {
            return Err("Authentication required to coordinate online computer update".to_string());
        };
        let Some(node_id) = local_node_id else {
            return Err("Local computer node_id missing".to_string());
        };
        let req_id = format!("desktop-upd-{}", random_hex_token(8));
        let update = desktop_http::BeginNodeUpdate {
            request_id: req_id, version:target.version.clone(), sha256:target.sha256.clone(),
        };
        let op = begin_node_update(&state.im_api_client(&storage_key), &runtime_origin, &node_id, &access_token, &update).await?;
        let op_id = op.id;
        let op_state = op.state.as_str();

        {
            let mut map = state.updater.by_origin.lock().unwrap();
            if let Some(rt) = map.get_mut(&storage_key) {
                rt.node_id = Some(node_id.clone());
                rt.node_operation_id = Some(op_id.clone());
                rt.active_tasks = local_active_tasks;
                rt.phase = if local_active_tasks > 0 || op_state == "waiting" {
                    "waiting_for_tasks".to_string()
                } else {
                    "switching".to_string()
                };
            }
        }
        notify_ui_updater_changed(&state, &storage_key);
        spawn_online_node_update_poller(state.clone(), storage_key, runtime_origin, context_epoch, node_id, op_id, target, access_token);
        return Ok(build_updater_snapshot(&state));
    }

    // Instant local pointer switch (`unbound`, `managed_stopped`, `takeover_available`, or `foreign_owner`).
    let root_str = ready_root.to_string_lossy().to_string();
    let mut ui_active = read_ui_active_file(&state.paths);
    let previous = resolve_active_ui_bundle(&state.paths, &storage_key, state.dev_repo_root.as_deref())?;
    if let Some(pointer) = previous_ui_pointer(&previous) { ui_active.previous_ui.insert(storage_key.clone(), pointer); }
    ui_active.origins.insert(
        storage_key.clone(),
        DesktopUiOriginPointer {
            version: target.version.clone(),
            sha256: target.sha256.clone(),
            version_root: root_str.clone(),
            updated_at_epoch: now_secs(),
        },
    );
    ui_active.just_updated.remove(&storage_key);
    ui_active.rollback_blocked.remove(&storage_key);
    write_ui_active_file(&state.paths, &ui_active)?;

    // ONLY update `.desktop-active.json` when `managed_stopped` for the SAME owner (never touch `foreign_owner`).
    if ownership == "managed_stopped" {
        if let Ok(active_path) = state.paths.desktop_active_path(&storage_key) {
            if let Ok(raw) = fs::read_to_string(&active_path) {
                if let Ok(mut val) = serde_json::from_str::<Value>(&raw) {
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert("sha256".to_string(), json!(target.sha256));
                        obj.insert("version".to_string(), json!(target.version));
                        obj.insert("version_root".to_string(), json!(root_str));
                        obj.insert("ui_root".to_string(), json!(ready_root.join("ui").to_string_lossy()));
                        obj.insert("updated_at_epoch".to_string(), json!(now_secs()));
                        let _ = write_private_json(&active_path, &val);
                    }
                }
            }
        }
    }

    {
        let mut map = state.updater.by_origin.lock().unwrap();
        if let Some(rt) = map.get_mut(&storage_key) {
            rt.phase = "up_to_date".to_string();
            rt.mode = None;
            rt.target = None;
            rt.progress = None;
            rt.error_code = None;
        }
    }
    prune_stale_update_cache(&state.paths, &[target.sha256]);
    let _ = crate::local_node::reconcile_webview_ui_cache(
        &state.paths,
        &storage_key,
        state.dev_repo_root.as_deref(),
        state.seed_archives_dir.as_deref(),
    );
    state.updater.reload_generation.fetch_add(1, Ordering::SeqCst);
    state.ui_bridge.reload_webview(None);
    notify_ui_updater_changed(&state, &storage_key);
    Ok(build_updater_snapshot(&state))
}

async fn begin_node_update(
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

async fn request_node_cancellation(
    client: &reqwest::Client, origin: &str, node_id: &str, token: &str, operation_id: &str,
) -> Result<desktop_http::UpdateProgress, String> {
    let input = desktop_http::CancelNodeUpdate { operation_id: operation_id.to_owned() };
    let response = desktop_http::CANCEL_NODE_UPDATE.with_id(client, origin, node_id, &input)
        .bearer_auth(token)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?;
    let cancelled: desktop_http::UpdateProgress = response.json().await.map_err(|e| format!("Invalid node cancellation reply: {e}"))?;
    if cancelled.id != operation_id {
        return Err("Node cancellation returned another operation".into());
    }
    Ok(cancelled)
}

#[derive(Deserialize)]
struct NodeUpdateRow {
    node_id: String,
    update: Option<NodeUpdateActivity>,
}

#[derive(Deserialize)]
struct NodeUpdateActivity {
    operation: Option<desktop_http::UpdateProgress>,
}

fn spawn_online_node_update_poller(
    state: Arc<HostSharedState>,
    storage_key: String,
    runtime_origin: String,
    context_epoch: u64,
    node_id: String,
    op_id: String,
    target: VerifiedDesktopManifest,
    mut token: String,
) {
    tokio::spawn(async move {
        let mut poll_interval = POLLER_INITIAL_INTERVAL;
        loop {
            tokio::time::sleep(poll_interval).await;
            let cfg = state.host_config.read().unwrap().clone();
            if cfg.storage_key() != storage_key || cfg.context_epoch != context_epoch || state.shutdown_tx.lock().unwrap().is_none() {
                return;
            }
            if !op_id.is_empty() {
                let still_active_op = state
                    .updater
                    .by_origin
                    .lock()
                    .unwrap()
                    .get(&storage_key)
                    .and_then(|rt| rt.node_operation_id.as_deref())
                    == Some(op_id.as_str());
                if !still_active_op {
                    return;
                }
            }
            if crate::host_server::lan::check(&state, &storage_key, &runtime_origin).await.is_err() {
                poll_interval = next_poller_interval(poll_interval, false);
                continue;
            }
            let Ok(res) = desktop_http::NODES
                .request(&state.im_api_client(&storage_key), &runtime_origin)
                .bearer_auth(&token)
                .send()
                .await
            else {
                poll_interval = next_poller_interval(poll_interval, false);
                continue;
            };
            if res.status() == reqwest::StatusCode::UNAUTHORIZED {
                if let Some((renewed, _)) = obtain_im_access_token(&state, &storage_key, &runtime_origin, None).await { token = renewed; }
                poll_interval = next_poller_interval(poll_interval, false);
                continue;
            }
            let Ok(rows) = res.json::<Vec<NodeUpdateRow>>().await else {
                poll_interval = next_poller_interval(poll_interval, false);
                continue;
            };
            let latest = state.host_config.read().unwrap().clone();
            if latest.storage_key() != storage_key || latest.context_epoch != context_epoch { return; }
            let Some(op) = rows.into_iter().find(|row| row.node_id == node_id)
                .and_then(|row| row.update).and_then(|update| update.operation) else {
                poll_interval = next_poller_interval(poll_interval, false);
                continue;
            };
            if op.id != op_id {
                poll_interval = next_poller_interval(poll_interval, false);
                continue;
            }
            let op_state = op.state.as_str();
            match op_state {
                "requested" | "downloading" | "installing" | "waiting" => {
                    if op.cancel_requested {
                        poll_interval = next_poller_interval(poll_interval, false);
                        continue;
                    }
                    let changed = {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            if op_id.is_empty() || rt.node_operation_id.as_deref() == Some(op_id.as_str()) {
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
                    poll_interval = next_poller_interval(poll_interval, changed);
                }
                "switching" | "verifying" | "rolling_back" => {
                    let changed = {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            let was_same = rt.phase == "switching";
                            rt.phase = "switching".to_string();
                            !was_same
                        } else {
                            false
                        }
                    };
                    if changed {
                        notify_ui_updater_changed(&state, &storage_key);
                    }
                    poll_interval = next_poller_interval(poll_interval, changed);
                }
                "succeeded" => {
                    let ui = read_ui_active_file(&state.paths);
                    if ui.origins.get(&storage_key).map(|p| &p.sha256) != Some(&target.sha256)
                        && ui.rollback_blocked.get(&storage_key) != Some(&target.sha256) {
                        on_internal_reload_assets(&state, &storage_key);
                    }
                    {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            if read_ui_active_file(&state.paths).rollback_blocked.get(&storage_key) == Some(&target.sha256) {
                                rt.phase = "failed".to_string();
                                rt.error_code = Some("switch_rolled_back".to_string());
                            } else {
                                rt.phase = "up_to_date".to_string();
                                rt.mode = None;
                                rt.target = None;
                            }
                            rt.node_operation_id = None;
                        }
                    }
                    prune_stale_update_cache(&state.paths, &[target.sha256]);
                    notify_ui_updater_changed(&state, &storage_key);
                    return;
                }
                "cancelled" => {
                    let mut ui = read_ui_active_file(&state.paths);
                    ui.deferred_auto.insert(storage_key.clone(), target.sha256.clone());
                    let _ = write_ui_active_file(&state.paths, &ui);
                    {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            rt.phase = "ready_to_switch".to_string();
                            rt.node_operation_id = None;
                        }
                    }
                    notify_ui_updater_changed(&state, &storage_key);
                    return;
                }
                "rolled_back" => {
                    let mut ui = read_ui_active_file(&state.paths);
                    ui.rollback_blocked.insert(storage_key.clone(), target.sha256.clone());
                    let _ = write_ui_active_file(&state.paths, &ui);
                    {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            rt.phase = "failed".to_string();
                            rt.error_code = Some("switch_rolled_back".to_string());
                            rt.node_operation_id = None;
                        }
                    }
                    notify_ui_updater_changed(&state, &storage_key);
                    return;
                }
                "failed" | "interrupted" | "recovery_required" => {
                    {
                        let mut map = state.updater.by_origin.lock().unwrap();
                        if let Some(rt) = map.get_mut(&storage_key) {
                            rt.phase = "failed".to_string();
                            rt.error_code = Some("disk_or_unpack_failed".to_string());
                            rt.node_operation_id = None;
                        }
                    }
                    notify_ui_updater_changed(&state, &storage_key);
                    return;
                }
                _ => {}
            }
        }
    });
}

pub async fn cancel_desktop_update(
    state: Arc<HostSharedState>,
    bearer_override: Option<String>,
) -> Result<DesktopUpdaterSnapshot, String> {
    let (storage_key, runtime_origin) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin())
    };
    cancel_origin_tasks(&state, &storage_key);

    let (node_id_opt, op_id_opt) = {
        let map = state.updater.by_origin.lock().unwrap();
        let rt = map.get(&storage_key);
        (
            rt.and_then(|r| r.node_id.clone()),
            rt.and_then(|r| r.node_operation_id.clone()),
        )
    };

    if let (Some(node_id), Some(op_id)) = (node_id_opt, op_id_opt) {
        let (token, _) = obtain_im_access_token(&state, &storage_key, &runtime_origin, bearer_override).await
            .ok_or_else(|| "Sign in to cancel the update".to_string())?;
        request_node_cancellation(&state.im_api_client(&storage_key), &runtime_origin, &node_id, &token, &op_id).await?;
        // Keep tracking the operation until the node confirms cancellation or a competing switch.

    }

    notify_ui_updater_changed(&state, &storage_key);
    Ok(build_updater_snapshot(&state))
}

fn manual_install_error(path: &Path) -> Option<String> {
    (cfg!(target_os = "macos") && path.with_extension("manual-install").is_file())
        .then(|| "installer_launch_failed".to_owned())
}

/// Install the verified package without blocking the UI or the host server.
pub async fn open_downloaded_installer(state: Arc<HostSharedState>) -> Result<DesktopUpdaterSnapshot, String> {
    open_installer_with(state, launch_platform_installer).await
}

async fn open_installer_with(
    state: Arc<HostSharedState>,
    launch: fn(&Path) -> Result<Option<std::process::Child>, String>,
) -> Result<DesktopUpdaterSnapshot, String> {
    let guard = state.updater.task_lock.clone().try_lock_owned().map_err(|_| "Update already in progress")?;
    let cfg = state.host_config.read().unwrap().clone();
    let storage_key = cfg.storage_key();
    // Keep admission closed through failure publication, even if the worker finishes first.
    let launch_guard = Arc::new(guard);
    let guard = launch_guard.clone();
    let (path, target, manual) = {
        let mut map = state.updater.by_origin.lock().unwrap();
        let rt = map.get_mut(&storage_key).ok_or("No installer ready")?;
        let target = rt.target.clone().ok_or("No target manifest")?;
        if rt.phase != "installer_ready" || rt.mode != Some(UpdaterMode::Installer) {
            return Err("No installer ready".into());
        }
        rt.installer_launch = Arc::downgrade(&guard);
        (rt.installer_path.clone().ok_or("No installer path")?, target, rt.error_code.is_some())
    };
    let expected = target.clone();
    let worker = state.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<(), String> {
        #[cfg(target_os = "macos")]
        if !manual && std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() != Ok("1") {
            if file_sha256(&path).ok().as_deref() != Some(&target.installer.sha256) {
                return Err("Installer integrity check failed".to_owned());
            }
            let staged = crate::mac_update::prepare(&path, &target.version)
                .map_err(|err| format!("Installer verification failed: {err}"))?;
            let active = worker.host_config.read().unwrap();
            let key = cfg.storage_key();
            let mut map = worker.updater.by_origin.lock().unwrap();
            let rt = map.get_mut(&key).filter(|rt| active.context_epoch == cfg.context_epoch
                && active.storage_key() == key && rt.phase == "installer_ready" && rt.target.as_ref() == Some(&target))
                .ok_or("Update target changed")?;
            let mut shutdown = worker.shutdown_tx.lock().unwrap();
            if shutdown.is_none() || crate::quit::started().is_some() { return Err("Already shutting down".into()); }
            // Keep the marker until the helper has successfully relaunched.
            let marker = path.with_extension("manual-install");
            let install = fs::write(&marker, []).and_then(|_| crate::mac_update::launch(staged, &marker));
            match install {
                Ok(()) => { let _ = shutdown.take().unwrap().send(()); }
                Err(e) => {
                    append_host_log(Some(&worker.paths), "WARN", &format!("Manual installation required: {e}"));
                    rt.error_code = Some("installer_launch_failed".into());
                }
            }
            return Ok(());
        }
        let _ = manual;
        #[cfg(test)]
        {
            let gate = worker.updater.by_origin.lock().unwrap()
                .get_mut(&cfg.storage_key()).unwrap().verification_gate.take();
            if let Some((entered, resume)) = gate {
                entered.send(()).unwrap();
                resume.recv().unwrap();
            }
        }
        verify_downloaded_installer(&worker.paths, &path, &target.installer.sha256)?;
        let key = cfg.storage_key();
        let active = worker.host_config.read().unwrap();
        let mut map = worker.updater.by_origin.lock().unwrap();
        let rt = map.get_mut(&key).filter(|rt| active.context_epoch == cfg.context_epoch
            && active.storage_key() == key && rt.phase == "installer_ready" && rt.target.as_ref() == Some(&target))
            .ok_or("Update target changed")?;
        let shutdown = worker.shutdown_tx.lock().unwrap();
        if shutdown.is_none() || crate::quit::started().is_some() {
            return Err("Already shutting down".into());
        }
        if let Some(mut helper) = launch(&path)? {
            drop(shutdown);
            rt.phase = "switching".into();
            rt.error_code = None;
            drop(map);
            drop(active);
            // Setup asks this host to stop. A Tokio blocking worker waiting for
            // Setup would keep the runtime alive during shutdown.
            std::thread::spawn(move || {
                let _guard = guard;
                let result = helper.wait();
                if !matches!(&result, Ok(status) if status.success()) {
                    installer_failed(&worker, &key, &target, "switching", &format!("Setup: {result:?}"));
                }
            });
        }
        Ok(())
    }).await.map_err(|e| e.to_string())?;
    if let Err(detail) = result {
        installer_failed(&state, &storage_key, &expected, "installer_ready", &detail);
        return Err(detail);
    }
    notify_ui_updater_changed(&state, &storage_key);
    Ok(build_updater_snapshot(&state))
}

fn installer_failed(state: &HostSharedState, key: &str, target: &VerifiedDesktopManifest, phase: &str, detail: &str) {
    append_host_log(Some(&state.paths), "WARN", &format!("Installer launch failed: {detail}"));
    let mut map = state.updater.by_origin.lock().unwrap();
    let Some(rt) = map.get_mut(key).filter(|rt| rt.mode == Some(UpdaterMode::Installer)
        && rt.phase == phase && rt.target.as_ref() == Some(target)) else { return };
    rt.phase = "failed".into();
    rt.error_code = Some("installer_launch_failed".into());
    rt.installer_path = None;
    drop(map);
    notify_ui_updater_changed(state, key);
}

pub fn spawn_updater_daemon(state: Arc<HostSharedState>) {
    tokio::spawn(async move {
        // Initial startup check shortly after boot / seed unpack / Solo ready.
        tokio::time::sleep(Duration::from_millis(1200)).await;
        loop {
            if state.shutdown_tx.lock().unwrap().is_none() {
                return;
            }
            let ready = {
                let cfg = state.host_config.read().unwrap();
                state.is_workspace_ready(&cfg)
            };
            if ready {
                let _ = check_for_updates(state.clone(), false).await;
                tokio::time::sleep(Duration::from_secs(30 * 60)).await;
            } else {
                // Initial seed extraction or Solo IM startup can outlast the startup delay.
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::DesktopCliOptions;
    use tempfile::tempdir;

    #[tokio::test]
    #[ignore = "requires the matching built IM listener"]
    async fn real_im_node_update_requests() {
        use axum::{routing::post, Json, Router};
        use std::process::Stdio;
        use tokio::io::{AsyncBufReadExt, BufReader};
        use tokio::net::TcpListener;

        let root = tempdir().unwrap();
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/identity-im-fixture.mjs");
        let mut child = tokio::process::Command::new("node")
            .arg(fixture).arg(root.path()).arg("node-update")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).kill_on_drop(true).spawn().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let line = tokio::time::timeout(Duration::from_secs(25), lines.next_line()).await.unwrap().unwrap().unwrap();
        let peer: Value = serde_json::from_str(&line).unwrap();
        let origin = peer["origin"].as_str().unwrap();
        let token = peer["token"].as_str().unwrap();
        let client = reqwest::Client::new();
        let start = desktop_http::BeginNodeUpdate {
            version:"1.2.3".into(), sha256:"b".repeat(64), request_id:"retry-request".into(),
        };
        let current = begin_node_update(&client, origin, "workstation", token, &start).await.unwrap();
        assert_eq!(current.id, "queued-operation");
        assert_eq!(current.state.as_str(), "waiting");
        assert!(!current.cancel_requested);
        let cancelled = request_node_cancellation(&client, origin, "workstation", token, &current.id).await.unwrap();
        assert_eq!(cancelled.id, current.id);
        assert!(cancelled.cancel_requested);
        drop(child.stdin.take());
        assert!(tokio::time::timeout(Duration::from_secs(10), child.wait()).await.unwrap().unwrap().success());

        let app = Router::new()
            .route("/im/v1/nodes/workstation/update", post(|| async { Json(json!({"id":"op", "cancel_requested":false})) }))
            .route("/im/v1/nodes/workstation/update/cancel", post(|| async { Json(json!({"id":"another-operation", "state":"waiting", "cancel_requested":true})) }));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap(); });
        let invalid = begin_node_update(&client, &origin, "workstation", "fixture", &start).await;
        assert!(matches!(invalid, Err(error) if error.starts_with("Invalid node update reply")));
        let wrong_id = request_node_cancellation(&client, &origin, "workstation", "fixture", "op").await;
        assert!(matches!(wrong_id, Err(error) if error.contains("another operation")));
        server.abort();
    }

    #[tokio::test]
    async fn updater_actions_require_a_body_before_changing_state() {
        use crate::host_server::start_host_server;
        use crate::notifications::NoopUiBridge;
        let root = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(root.path().to_owned()), ..Default::default()
        }).unwrap();
        let origin = "http://127.0.0.1:1";
        let host = start_host_server(paths, Some(origin), None, Arc::new(NoopUiBridge::default())).await.unwrap();
        let (tx, cancelled) = watch::channel(false);
        host.state.updater.by_origin.lock().unwrap().entry(origin.to_owned()).or_default().cancel_tx = Some(tx);
        let before = serde_json::to_value(build_updater_snapshot(&host.state)).unwrap();
        let client = reqwest::Client::new();
        let call = |op: &str| client.post(format!("http://127.0.0.1:{}/desktop/v1/updater/{op}", host.port))
            .header("cookie", format!("__crewden_desktop_cap={}", host.state.cap_token));
        for op in ["apply", "cancel", "open-installer"] {
            let missing = call(op).send().await.unwrap();
            assert_eq!(missing.status(), reqwest::StatusCode::UNSUPPORTED_MEDIA_TYPE, "{op}");
            let empty_json = call(op).header("content-type", "application/json").send().await.unwrap();
            assert_eq!(empty_json.status(), reqwest::StatusCode::BAD_REQUEST, "{op}");
            assert_eq!(serde_json::to_value(build_updater_snapshot(&host.state)).unwrap(), before);
            assert!(!*cancelled.borrow());
        }
        let installer = call("open-installer").json(&json!({})).send().await.unwrap();
        assert_eq!(installer.status(), reqwest::StatusCode::BAD_REQUEST);
        assert_eq!(installer.json::<Value>().await.unwrap()["detail"], "No target manifest");
        let valid = call("cancel").json(&json!({})).send().await.unwrap();
        assert!(valid.status().is_success());
        assert!(*cancelled.borrow());
        assert!(call("apply").json(&json!({})).send().await.unwrap().status().is_success());
    }

    fn sample_manifest(platform: &str, pkg: &str, inst_name: &str, shell_protocol: u64) -> Value {
        let tag = "v1.4.0";
        let base = format!("https://github.com/Mrchen116/nano-multiagent/releases/download/{}/", tag);
        json!({
            "version": "1.4.0",
            "source_commit": "a".repeat(40),
            "sha256": "b".repeat(64),
            "download_url": format!("{}{}", base, pkg),
            "node_major": 24,
            "pnpm_version": "11.7.0",
            "package": pkg,
            "platform": platform,
            "size": 512,
            "updater_protocol": 1,
            "data_epoch": 1,
            "shell_protocol": shell_protocol,
            "release_notes": "Faster startup and seamless updates",
            "installer": {
                "download_url": format!("{}{}", base, inst_name),
                "sha256": "c".repeat(64),
                "size": 102400
            }
        })
    }

    #[test]
    fn validates_manifests_and_classifies_hot_bundle_vs_installer_across_platforms() {
        assert_eq!(
            CURRENT_DESKTOP_SHELL_PROTOCOL,
            if cfg!(target_os = "windows") { 7 } else { 6 }
        );
        let trusted = TrustedReleaseConfig::default();
        let mac_v1 = sample_manifest("desktop-darwin-arm64", "desktop-darwin-arm64.json", "Crewden-Desktop-arm64.dmg", CURRENT_DESKTOP_SHELL_PROTOCOL);
        let parsed_v1 = parse_desktop_release_manifest(&mac_v1, "desktop-darwin-arm64", &trusted).expect("valid v1");
        assert_eq!(
            classify_target_release("1.3.2", Some(&"0".repeat(64)), &parsed_v1),
            Some(UpdaterMode::HotBundle)
        );
        // Same release -> None (`up_to_date`), semver downgrade -> None
        assert_eq!(classify_target_release("1.4.0", Some(&"b".repeat(64)), &parsed_v1), None);
        assert_eq!(classify_target_release("1.5.0", Some(&"9".repeat(64)), &parsed_v1), None);

        // shell_protocol = 2 -> valid manifest classified as `Installer`!
        let win_v2 = sample_manifest("desktop-win32-x64", "desktop-win32-x64.json", "Crewden-Desktop-Setup-x64.exe", CURRENT_DESKTOP_SHELL_PROTOCOL + 1);
        let parsed_v2 = parse_desktop_release_manifest(&win_v2, "desktop-win32-x64", &trusted).expect("valid shell_protocol=2");
        assert_eq!(
            classify_target_release("1.3.2", Some(&"0".repeat(64)), &parsed_v2),
            Some(UpdaterMode::Installer)
        );

        // Private self-hosted base rejected unless explicitly trusted + allow_private_http
        let mut private_manifest = mac_v1.clone();
        let priv_base = "http://10.24.8.15:9000/releases/v1.4.0/";
        private_manifest["release_base_url"] = json!(priv_base);
        private_manifest["download_url"] = json!(format!("{}desktop-darwin-arm64.json", priv_base));
        private_manifest["installer"]["download_url"] = json!(format!("{}Crewden-Desktop-arm64.dmg", priv_base));
        assert!(parse_desktop_release_manifest(&private_manifest, "desktop-darwin-arm64", &trusted).is_none());
        let trusted_priv = TrustedReleaseConfig {
            trusted_bases: vec!["http://10.24.8.15:9000/releases".to_string()],
            allow_private_http: true,
        };
        assert!(parse_desktop_release_manifest(&private_manifest, "desktop-darwin-arm64", &trusted_priv).is_some());
    }

    #[test]
    fn enforces_https_redirect_anti_downgrade_and_hop_limit() {
        let cdn = Url::parse("https://objects.githubusercontent.com/github-production-release-asset/file.dmg").unwrap();
        assert!(validate_https_redirect_hop(&cdn, 0).is_ok());
        assert!(validate_https_redirect_hop(&cdn, 9).is_ok());
        assert!(validate_https_redirect_hop(&cdn, 10).is_err());

        let downgrade = Url::parse("http://objects.githubusercontent.com/file.dmg").unwrap();
        assert!(validate_https_redirect_hop(&downgrade, 0).is_err());

        let creds = Url::parse("https://user:secret@objects.githubusercontent.com/file.dmg").unwrap();
        assert!(validate_https_redirect_hop(&creds, 0).is_err());
    }

    #[test]
    fn persists_prefs_isolates_ui_pointers_and_prunes_unreferenced_cache() {
        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();

        assert!(read_updater_prefs(&paths).auto_update);
        write_updater_prefs(&paths, &UpdaterPrefsFile { auto_update: false }).unwrap();
        assert!(!read_updater_prefs(&paths).auto_update);

        let keep_sha = "1".repeat(64);
        let stale_sha = "2".repeat(64);
        let cache_dir = paths.desktop_home.join("cache");
        let inst_dir = cache_dir.join("installers");
        fs::create_dir_all(&inst_dir).unwrap();
        fs::write(cache_dir.join(format!("descriptor-{}.json", keep_sha)), b"{}").unwrap();
        fs::write(cache_dir.join(format!("descriptor-{}.json", stale_sha)), b"{}").unwrap();
        fs::write(inst_dir.join(format!("{}-Crewden.dmg", stale_sha)), b"old-dmg").unwrap();

        let mut ui_file = DesktopUiActiveFile::default();
        ui_file.origins.insert(
            "https://im.crewden.work".to_string(),
            DesktopUiOriginPointer {
                version: "1.4.0".to_string(),
                sha256: keep_sha.clone(),
                version_root: paths.desktop_home.join("versions").join(&keep_sha).to_string_lossy().to_string(),
                updated_at_epoch: 1,
            },
        );
        write_ui_active_file(&paths, &ui_file).unwrap();

        prune_stale_update_cache(&paths, &[]);
        assert!(cache_dir.join(format!("descriptor-{}.json", keep_sha)).is_file());
        assert!(!cache_dir.join(format!("descriptor-{}.json", stale_sha)).exists());
        assert!(!inst_dir.join(format!("{}-Crewden.dmg", stale_sha)).exists());
    }

    #[test]
    fn preserves_route_and_query_when_appending_reload_cache_buster() {
        let busted = crate::tray::append_reload_cache_buster("/chat/conv-42?thread=msg-9&_desktop_reload=1");
        assert!(busted.starts_with("/chat/conv-42?thread=msg-9&_desktop_reload="));
        assert!(!busted.ends_with("&_desktop_reload=1"));
        assert!(crate::tray::append_reload_cache_buster("invalid").starts_with("/chat?_desktop_reload="));
    }

    #[tokio::test]
    async fn executes_pure_chat_hot_switch_foreign_owner_isolation_installer_download_and_startup_rollback() {
        use crate::config::sha256_hex;
        use crate::host_server::start_host_server_full;
        use crate::notifications::NoopUiBridge;
        use axum::{routing::get, Router};
        use tokio::net::TcpListener;

        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();

        let make_ready_bundle = |sha: &str, ver: &str, commit: &str, release_base: &str| -> PathBuf {
            let root = paths.desktop_home.join("versions").join(sha);
            let node_path = root.join(crate::local_node::node_rel_path());
            fs::create_dir_all(node_path.parent().unwrap()).unwrap();
            fs::create_dir_all(root.join("ui/frontend")).unwrap();
            fs::create_dir_all(root.join("ui/trajectory")).unwrap();
            fs::write(&node_path, b"#!/bin/sh\necho '{\"ok\":true,\"status\":200,\"data\":{\"ownership\":\"foreign_owner\",\"node_name\":\"ForeignBox\"}}'\n").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&node_path, fs::Permissions::from_mode(0o755));
            }
            fs::write(root.join("ui/frontend/index.html"), format!("<html><body>v{}</body></html>", ver)).unwrap();
            fs::write(root.join("ui/trajectory/index.html"), "<html></html>").unwrap();
            let plat = format!("desktop-{}", current_desktop_platform_id());
            let pkg = format!("{}.json", plat);
            let inst_name = if plat == "desktop-win32-x64" {
                "Crewden-Desktop-Setup-x64.exe"
            } else {
                "Crewden-Desktop-arm64.dmg"
            };
            write_private_json(
                &root.join(".release-manifest.json"),
                &json!({
                    "version": ver,
                    "source_commit": commit,
                    "sha256": sha,
                    "download_url": format!("{}{}", release_base, pkg),
                    "release_base_url": release_base,
                    "node_major": 24,
                    "pnpm_version": "11.7.0",
                    "package": pkg,
                    "platform": plat,
                    "size": 256,
                    "updater_protocol": 1,
                    "data_epoch": 1,
                    "shell_protocol": CURRENT_DESKTOP_SHELL_PROTOCOL,
                    "installer": {
                        "download_url": format!("{}{}", release_base, inst_name),
                        "sha256": "d".repeat(64),
                        "size": 128
                    }
                }),
            )
            .unwrap();
            fs::write(root.join(".ready"), format!("{}\n", sha)).unwrap();
            root
        };

        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let im_port = listener.local_addr().unwrap().port();
        let im_origin = format!("http://127.0.0.1:{}", im_port);
        let release_base = format!("{}/releases/", im_origin);

        // Configure trusted self-hosted loopback release base in desktop-defaults.json
        write_private_json(
            &paths.desktop_defaults_path(),
            &json!({
                "default_im_origin": im_origin,
                "trusted_release_base_url": release_base,
                "allow_private_http_release_base": true
            }),
        )
        .unwrap();

        let sha_v1 = "1".repeat(64);
        let sha_v2 = "2".repeat(64);
        let root_v1 = make_ready_bundle(&sha_v1, "1.3.2", &"a".repeat(40), &release_base);
        let _root_v2 = make_ready_bundle(&sha_v2, "1.4.0", &"b".repeat(40), &release_base);

        // Seed marker at v1.3.2
        write_private_json(
            &paths.seed_marker_path(),
            &json!({
                "version": "1.3.2",
                "sha256": sha_v1,
                "runtime_sha256": "r".repeat(64),
                "version_root": root_v1.to_string_lossy()
            }),
        )
        .unwrap();

        // Plant a foreign-owner `.desktop-active.json` to ensure pure-chat update NEVER touches it!
        let foreign_conn = paths.connection_dir(&im_origin).unwrap();
        fs::create_dir_all(&foreign_conn).unwrap();
        fs::write(
            foreign_conn.join("config.yaml"),
            r#"{"node":{"node_id":"foreign-1","user_id":"other-user"}}"#,
        )
        .unwrap();
        let foreign_active_path = foreign_conn.join(".desktop-active.json");
        write_private_json(
            &foreign_active_path,
            &json!({
                "managed_by": "crewden-desktop",
                "version": "1.3.2",
                "sha256": sha_v1,
                "version_root": root_v1.to_string_lossy()
            }),
        )
        .unwrap();

        let plat = format!("desktop-{}", current_desktop_platform_id());
        let pkg = format!("{}.json", plat);
        let inst_name = if plat == "desktop-win32-x64" {
            "Crewden-Desktop-Setup-x64.exe"
        } else {
            "Crewden-Desktop-arm64.dmg"
        };
        let fake_installer_bytes = b"verified-installer-binary-payload-v200".to_vec();
        let fake_installer_sha = sha256_hex(&fake_installer_bytes);

        let manifest_state = Arc::new(Mutex::new(json!({
            "version": "1.4.0",
            "source_commit": "b".repeat(40),
            "sha256": sha_v2,
            "download_url": format!("{}{}", release_base, pkg),
            "release_base_url": release_base,
            "node_major": 24,
            "pnpm_version": "11.7.0",
            "package": pkg,
            "platform": plat,
            "size": 256,
            "updater_protocol": 1,
            "data_epoch": 1,
            "shell_protocol": CURRENT_DESKTOP_SHELL_PROTOCOL,
            "release_notes": "Hot switch note",
            "installer": {
                "download_url": format!("{}{}", release_base, inst_name),
                "sha256": fake_installer_sha,
                "size": fake_installer_bytes.len()
            }
        })));

        let ms_clone = manifest_state.clone();
        let inst_bytes_clone = fake_installer_bytes.clone();
        let manifest_route = format!("/install/manifest.{}.json", plat);
        let inst_route = format!("/releases/{}", inst_name);
        let app = Router::new()
            .route(
                &manifest_route,
                get(move || {
                    let val = ms_clone.lock().unwrap().clone();
                    async move {
                        let body = match val {
                            Value::String(raw_body) => raw_body,
                            manifest => manifest.to_string(),
                        };
                        ([(axum::http::header::CONTENT_TYPE, "application/json")], body)
                    }
                }),
            )
            .route(
                &inst_route,
                get(move || {
                    let b = inst_bytes_clone.clone();
                    async move { b }
                }),
            );
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let ui = Arc::new(NoopUiBridge::default());
        ui.attention.write().unwrap().window_visible = true;
        ui.attention.write().unwrap().visible_and_focused = false;
        ui.attention.write().unwrap().current_route = "/chat/conv-9".to_string();

        // Temporarily disable auto_update before server boot so startup promotion can be tested deterministically too
        write_updater_prefs(&paths, &UpdaterPrefsFile { auto_update: true }).unwrap();
        // Keep window_visible=true -> unfocused visible window MUST NOT auto-reload, only reach `ready_to_switch`!
        let mut server = start_host_server_full(
            paths.clone(),
            Some(&im_origin),
            None,
            None,
            None,
            ui.clone(),
        )
        .await
        .unwrap();
        // Reset startup promotion to v1.3.2 to exercise online `check_for_updates` -> `apply_desktop_update`
        write_ui_active_file(&paths, &DesktopUiActiveFile::default()).unwrap();
        clear_startup_promotion_backup(&server.state, &im_origin);

        try_promote_staged_update_on_startup(&server.state, &im_origin, None);
        assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");
        let published = manifest_state.lock().unwrap().clone();
        let mut untrusted = published.clone();
        untrusted["version"] = json!("1.3.2");
        untrusted["sha256"] = json!(sha_v1);
        let mirror = format!("{im_origin}/mirror/");
        untrusted["release_base_url"] = json!(mirror);
        untrusted["download_url"] = json!(format!("{mirror}{pkg}"));
        untrusted["installer"]["download_url"] = json!(format!("{mirror}{inst_name}"));
        for rejected in [json!("{"), untrusted] {
            *manifest_state.lock().unwrap() = rejected;
            let failure = check_for_updates(server.state.clone(), true).await;
            assert_eq!(failure.phase, "failed");
            assert_eq!(failure.error_code.as_deref(), Some("manifest_verification_failed"));
            assert_eq!(failure.current_version, "1.3.2");
        }
        *manifest_state.lock().unwrap() = published;
        let snap1 = check_for_updates(server.state.clone(), true).await;
        assert_eq!(snap1.phase, "ready_to_switch");
        assert_eq!(snap1.current_version, "1.3.2");
        assert_eq!(snap1.target.as_ref().unwrap().version, "1.4.0");
        let gen_before = snap1.reload_generation;
        let hot_offer = fs::read(advertised_manifest_path(&paths, &im_origin)).unwrap();

        // Apply hot switch while foreign_owner node exists on disk -> switches UI to 1.4.0 WITHOUT touching foreign `.desktop-active.json`!
        let snap2 = apply_desktop_update(server.state.clone(), None).await.unwrap();
        assert_eq!(snap2.phase, "switching");
        finish_ui_boot(&server.state, &im_origin, &sha_v2, false);
        assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");
        check_for_updates(server.state.clone(), true).await;
        apply_desktop_update(server.state.clone(), None).await.unwrap();
        finish_ui_boot(&server.state, &im_origin, &sha_v2, true);
        let snap2 = build_updater_snapshot(&server.state);
        assert_eq!(snap2.phase, "up_to_date");
        assert_eq!(snap2.current_version, "1.4.0");
        assert_eq!(snap2.just_updated_version.as_deref(), Some("1.4.0"));
        assert!(snap2.reload_generation > gen_before);
        let foreign_after: Value = serde_json::from_str(&fs::read_to_string(&foreign_active_path).unwrap()).unwrap();
        assert_eq!(foreign_after["version"], json!("1.3.2"), "Foreign node pointer must remain untouched");

        // Now publish shell_protocol=2 installer manifest -> seamless download, SHA-256 verify, and launch log!
        {
            let mut m = manifest_state.lock().unwrap();
            m["version"] = json!("2.0.0");
            m["sha256"] = json!("3".repeat(64));
            m["shell_protocol"] = json!(CURRENT_DESKTOP_SHELL_PROTOCOL + 1);
        }
        let snap3 = check_for_updates(server.state.clone(), true).await;
        assert_eq!(snap3.phase, "available");
        assert_eq!(snap3.mode, Some(UpdaterMode::Installer));

        let _ = apply_desktop_update(server.state.clone(), None).await.unwrap();
        for _ in 0..40 {
            if build_updater_snapshot(&server.state).phase == "installer_ready" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        let snap4 = build_updater_snapshot(&server.state);
        assert_eq!(snap4.phase, "installer_ready");

        #[cfg(target_os = "macos")]
        {
            let dmg = paths.desktop_home.join("cache/installers").join(format!("{fake_installer_sha}-{inst_name}"));
            let marker = dmg.with_extension("manual-install");
            fs::write(&marker, []).unwrap();
            let restored = check_for_updates(server.state.clone(), true).await;
            assert_eq!(restored.phase, "installer_ready");
            assert_eq!(restored.error_code.as_deref(), Some("installer_launch_failed"));
            assert_eq!(manual_install_error(&dmg.with_file_name("different.dmg")), None);
            fs::remove_file(marker).unwrap();
            assert!(check_for_updates(server.state.clone(), true).await.error_code.is_none());
        }
        std::env::set_var("CREWDEN_SUPPRESS_OS_OPEN", "1");
        let client = reqwest::Client::new();
        let open_installer = || client.post(format!("http://127.0.0.1:{}/desktop/v1/updater/open-installer", server.port))
            .header("cookie", format!("__crewden_desktop_cap={}", server.state.cap_token));
        let before = fs::read(paths.open_actions_log_path()).unwrap_or_default();
        assert_eq!(open_installer().send().await.unwrap().status(), reqwest::StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert_eq!(fs::read(paths.open_actions_log_path()).unwrap_or_default(), before);
        let opened = open_installer().json(&json!({})).send().await.unwrap();
        assert!(opened.status().is_success());
        let actions_raw = fs::read_to_string(paths.open_actions_log_path()).unwrap();
        assert!(actions_raw.contains("launch_installer"));
        assert!(actions_raw.contains(&fake_installer_sha));

        // Pause the blocking worker inside the verification window. Poll the same-origin
        // check through admission, keeping any pending request alive until launch returns.
        let pause_verification = || {
            let (entered, verifying) = tokio::sync::oneshot::channel();
            let (resume, gate) = std::sync::mpsc::channel();
            server.state.updater.by_origin.lock().unwrap().get_mut(&im_origin).unwrap()
                .verification_gate = Some((entered, gate));
            (verifying, resume)
        };
        let (verifying, resume) = pause_verification();
        let check = check_for_updates(server.state.clone(), false);
        tokio::pin!(check);
        let (opened, checked) = tokio::join!(
            open_installer_with(server.state.clone(), |_| Ok(None)),
            async {
                verifying.await.unwrap();
                let checked = futures_util::poll!(&mut check);
                resume.send(()).unwrap();
                checked
            }
        );
        assert_eq!(opened.unwrap().phase, "installer_ready");
        let std::task::Poll::Ready(checked) = checked else { panic!("check started during install") };
        assert_eq!(checked.phase, "installer_ready");
        assert_eq!(checked.target.unwrap().version, snap4.target.unwrap().version);

        // Simulate Setup acknowledging launch and returning 4 while the host is still alive.
        let installing = open_installer_with(server.state.clone(), |_| {
            std::process::Command::new("node")
                .args(["-e", "setTimeout(() => process.exit(4), 400)"])
                .spawn().map(Some).map_err(|e| e.to_string())
        }).await.unwrap();
        assert_eq!(installing.phase, "switching");
        assert!(open_downloaded_installer(server.state.clone()).await.is_err());
        tokio::time::timeout(Duration::from_secs(10), async {
            while build_updater_snapshot(&server.state).phase == "switching" {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }).await.unwrap();
        let failed = build_updater_snapshot(&server.state);
        assert_eq!(failed.phase, "failed");
        assert_eq!(failed.error_code.as_deref(), Some("installer_launch_failed"));
        apply_desktop_update(server.state.clone(), None).await.unwrap();
        tokio::time::timeout(Duration::from_secs(10), async {
            while build_updater_snapshot(&server.state).phase != "installer_ready" {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }).await.unwrap();

        // The file may disappear between verification and the user's install click.
        fs::remove_file(paths.desktop_home.join("cache/installers").join(format!("{fake_installer_sha}-{inst_name}"))).unwrap();
        assert!(open_downloaded_installer(server.state.clone()).await.is_err());
        let failure = build_updater_snapshot(&server.state);
        assert_eq!(failure.phase, "failed");
        assert_eq!(failure.error_code.as_deref(), Some("installer_launch_failed"));
        apply_desktop_update(server.state.clone(), None).await.unwrap();
        for _ in 0..40 {
            if build_updater_snapshot(&server.state).phase == "installer_ready" { break; }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert_eq!(build_updater_snapshot(&server.state).phase, "installer_ready");

        // Returning to the same origin and manifest must not revive a stale click.
        let (verifying, resume) = pause_verification();
        let (stale, ()) = tokio::join!(
            open_installer_with(server.state.clone(), |_| panic!("launched across contexts")),
            async {
                verifying.await.unwrap();
                crate::host_server::apply_server_switch(&server.state, "https://other.invalid").unwrap();
                crate::host_server::apply_server_switch(&server.state, &im_origin).unwrap();
                resume.send(()).unwrap();
            }
        );
        assert_eq!(stale.unwrap_err(), "Update target changed");
        assert_eq!(check_for_updates(server.state.clone(), true).await.phase, "installer_ready");

        let shutdown = server.state.shutdown_tx.lock().unwrap().take();
        let stopped = open_installer_with(server.state.clone(), |_| panic!("launched during shutdown")).await;
        assert_eq!(stopped.unwrap_err(), "Already shutting down");
        *server.state.shutdown_tx.lock().unwrap() = shutdown;
        assert_eq!(check_for_updates(server.state.clone(), true).await.phase, "installer_ready");

        // Verify startup promotion rollback restores previous bundle and blocks re-promotion of broken sha
        write_ui_active_file(&paths, &DesktopUiActiveFile::default()).unwrap();
        fs::remove_dir_all(&foreign_conn).unwrap();
        fs::write(advertised_manifest_path(&paths, &im_origin), hot_offer).unwrap();
        try_promote_staged_update_on_startup(&server.state, &im_origin, None);
        assert_eq!(
            resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version,
            "1.4.0"
        );
        assert!(rollback_startup_promotion_if_needed(&server.state, &im_origin));
        assert_eq!(
            resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version,
            "1.3.2"
        );
        assert_eq!(
            build_updater_snapshot(&server.state).error_code.as_deref(),
            Some("switch_rolled_back")
        );

        // Verify real multi-line `js-yaml` `config.yaml` startup promotion, rollback, and `on_internal_reload_assets` sync!
        assert_eq!(
            parse_node_owner_id_from_config(
                "agents:\n  - agent_id: a1\n    user_id: wrong-nested\nnode:\n  node_id: computer-1234\n  user_id: owner-alice # comment\n  node_name: Studio-Mac\n"
            ),
            Some("owner-alice".to_string())
        );
        assert_eq!(
            parse_node_owner_id_from_config("node:\n  user_id: 'owner''s-id'\n"),
            Some("owner's-id".to_string())
        );
        assert_eq!(
            parse_node_owner_id_from_config("node:\n  user_id: \"owner-quoted\"\n"),
            Some("owner-quoted".to_string())
        );
        assert_eq!(
            parse_node_owner_id_from_config("node:\n  user_id: ''\n"),
            None
        );

        // Clear rollback_blocked and plant a real YAML `config.yaml` owned by `owner-alice`
        write_ui_active_file(&paths, &DesktopUiActiveFile::default()).unwrap();
        server.state.sessions.write().unwrap().by_origin.insert(
            im_origin.clone(),
            crate::config::StoredSessionEntry {
                refresh_token: "rt-1".to_string(),
                user_id: "owner-alice".to_string(),
                owner_id: "owner-alice".to_string(),
                username: "alice".to_string(),
                updated_at: 1,
                cached_user: None,
            },
        );
        let alice_conn = paths.connection_dir(&im_origin).unwrap();
        fs::create_dir_all(&alice_conn).unwrap();
        fs::write(
            alice_conn.join("config.yaml"),
            "node:\n  node_id: node-alice\n  user_id: owner-alice\n  node_name: Alice-Mac\nim_service:\n  url: http://127.0.0.1\n  token: tok\n",
        )
        .unwrap();
        let alice_active_path = alice_conn.join(".desktop-active.json");
        write_private_json(
            &alice_active_path,
            &json!({
                "managed_by": "crewden-desktop",
                "version": "1.3.2",
                "sha256": sha_v1,
                "version_root": root_v1.to_string_lossy()
            }),
        )
        .unwrap();

        try_promote_staged_update_on_startup(&server.state, &im_origin, Some("owner-alice"));
        assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.4.0");
        assert_eq!(resolve_active_bundle(&paths, &im_origin, None).unwrap().version, "1.4.0");

        // Startup failure rolls back BOTH `desktop-ui-active.json` AND `.desktop-active.json`!
        assert!(rollback_startup_promotion_if_needed(&server.state, &im_origin));
        assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");
        assert_eq!(resolve_active_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");

        // Remote upgrade via `.desktop-active.json` + `on_internal_reload_assets` advances UI to 1.4.0,
        // and subsequent worker rollback to 1.3.2 syncs UI back to 1.3.2 and clears `just_updated`!
        remember_served_ui(&paths, &im_origin, &resolve_active_ui_bundle(&paths, &im_origin, None).unwrap());
        let root_v2 = paths.desktop_home.join("versions").join(&sha_v2);
        write_private_json(
            &alice_active_path,
            &json!({
                "managed_by": "crewden-desktop",
                "version": "1.4.0",
                "sha256": sha_v2,
                "version_root": root_v2.to_string_lossy()
            }),
        )
        .unwrap();
        let generation = server.state.updater.reload_generation.load(Ordering::SeqCst);
        on_internal_reload_assets(&server.state, "https://previous.example");
        assert_eq!(server.state.updater.reload_generation.load(Ordering::SeqCst), generation);
        on_internal_reload_assets(&server.state, &im_origin);
        assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.4.0");
        assert_eq!(build_updater_snapshot(&server.state).phase, "switching");
        finish_ui_boot(&server.state, &im_origin, &sha_v2, true);
        assert_eq!(build_updater_snapshot(&server.state).just_updated_version.as_deref(), Some("1.4.0"));

        write_private_json(
            &alice_active_path,
            &json!({
                "managed_by": "crewden-desktop",
                "version": "1.3.2",
                "sha256": sha_v1,
                "version_root": root_v1.to_string_lossy()
            }),
        )
        .unwrap();
        on_internal_reload_assets(&server.state, &im_origin);
        assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");
        assert_eq!(build_updater_snapshot(&server.state).just_updated_version, None);

        // Verify `capsule` dismiss + `reopen_capsule` host-synced roundtrip
        {
            let mut map = server.state.updater.by_origin.lock().unwrap();
            let rt = map.entry(im_origin.clone()).or_default();
            rt.phase = "ready_to_switch".to_string();
            rt.mode = Some(UpdaterMode::HotBundle);
            let parsed_m = serde_json::from_value::<Value>(manifest_state.lock().unwrap().clone()).unwrap();
            let mut m140 = parsed_m;
            m140["version"] = json!("1.4.0");
            m140["sha256"] = json!(sha_v2);
            m140["shell_protocol"] = json!(CURRENT_DESKTOP_SHELL_PROTOCOL);
            rt.target = parse_desktop_release_manifest(
                &m140,
                &plat,
                &TrustedReleaseConfig {
                    trusted_bases: vec![release_base.trim_end_matches('/').to_string()],
                    allow_private_http: true,
                },
            );
        }
        let dismissed = dismiss_updater_notice(&server.state, "capsule");
        assert!(dismissed.capsule_dismissed);
        let reopened = dismiss_updater_notice(&server.state, "reopen_capsule");
        assert!(!reopened.capsule_dismissed);

        let _ = server.take_shutdown_receiver();
    }

    #[tokio::test]
    async fn solo_hot_bundle_switch_rolls_back_dual_pointers_and_blocks_broken_bundle() {
        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();

        let make_ui_version = |sha: &str, version: &str| -> PathBuf {
            let root = paths.desktop_home.join("versions").join(sha);
            let node_path = root.join(crate::local_node::node_rel_path());
            fs::create_dir_all(node_path.parent().unwrap()).unwrap();
            fs::create_dir_all(root.join("ui/frontend")).unwrap();
            fs::write(&node_path, b"stub-node").unwrap();
            fs::write(
                root.join("ui/frontend/index.html"),
                format!("<!doctype html><html><head><title>{version}</title></head><body>{version}</body></html>"),
            )
            .unwrap();
            fs::write(root.join(".ready"), format!("{sha}\n")).unwrap();
            root
        };

        let sha_v1 = "11".repeat(32);
        let sha_v2_broken = "22".repeat(32);
        let root_v1 = make_ui_version(&sha_v1, "1.0.0");
        // Both v1 and v2_broken omit `apps/im-server/lib/main.js` here so `execute_solo_hot_bundle_switch`
        // deterministically triggers the rollback branch without spawning external Node processes,
        // and records `switch_rolled_back` + restores both `desktop-ui-active.json` and `solo-local/.desktop-active.json`!
        let _root_v2 = make_ui_version(&sha_v2_broken, "1.1.0");

        let mut server = crate::host_server::start_host_server_full(
            paths.clone(),
            Some("https://placeholder.example.com"),
            None,
            None,
            None,
            Arc::new(crate::NoopUiBridge::default()),
        )
        .await
        .unwrap();

        let epoch = {
            let mut cfg = server.state.host_config.write().unwrap();
            cfg.workspace_mode = crate::config::WorkspaceMode::Solo;
            cfg.solo_im_port = crate::config::DEFAULT_SOLO_IM_PORT;
            cfg.im_origin = format!("http://127.0.0.1:{}", crate::config::DEFAULT_SOLO_IM_PORT);
            cfg.context_epoch = 5;
            cfg.context_epoch
        };

        // Seed active pointers for `solo://local` at `v1`
        let mut ui_active = read_ui_active_file(&paths);
        ui_active.origins.insert(
            crate::config::SOLO_STORAGE_KEY.to_string(),
            DesktopUiOriginPointer {
                version: "1.0.0".to_string(),
                sha256: sha_v1.clone(),
                version_root: root_v1.to_string_lossy().to_string(),
                updated_at_epoch: 100,
            },
        );
        write_ui_active_file(&paths, &ui_active).unwrap();

        let solo_active_path = paths.desktop_active_path(crate::config::SOLO_STORAGE_KEY).unwrap();
        write_private_json(
            &solo_active_path,
            &json!({
                "managed_by": "crewden-desktop",
                "version": "1.0.0",
                "sha256": sha_v1,
                "version_root": root_v1.to_string_lossy(),
                "ui_root": root_v1.join("ui").to_string_lossy(),
                "user_stopped": true
            }),
        )
        .unwrap();

        let target = VerifiedDesktopManifest {
            version: "1.1.0".to_string(),
            source_commit: "aa".repeat(20),
            sha256: sha_v2_broken.clone(),
            download_url: "https://github.com/Mrchen116/nano-multiagent/releases/download/v1.1.0/pkg.json".to_string(),
            package: "pkg.json".to_string(),
            platform: format!("desktop-{}", current_desktop_platform_id()),
            size: 512,
            updater_protocol: CURRENT_UPDATER_PROTOCOL,
            data_epoch: CURRENT_DATA_EPOCH,
            shell_protocol: CURRENT_DESKTOP_SHELL_PROTOCOL,
            installer: VerifiedPlatformInstaller {
                download_url: "https://github.com/Mrchen116/nano-multiagent/releases/download/v1.1.0/Crewden.dmg".to_string(),
                filename: "Crewden.dmg".to_string(),
                sha256: "33".repeat(32),
                size: 1024,
            },
            release_notes: None,
            macos_distribution: None,
            release_base_url: None,
        };

        let snap = execute_solo_hot_bundle_switch(&server.state, epoch, &target)
            .await
            .unwrap();
        assert_eq!(snap.phase, "failed");
        assert_eq!(snap.error_code.as_deref(), Some("switch_rolled_back"));
        assert!(!server.state.is_solo_update_paused());

        // Verify both UI pointer and `connections/solo-local/.desktop-active.json` rolled back to v1 (1.0.0)!
        let after_ui = read_ui_active_file(&paths);
        assert_eq!(
            after_ui.origins[crate::config::SOLO_STORAGE_KEY].version,
            "1.0.0"
        );
        assert_eq!(
            after_ui.origins[crate::config::SOLO_STORAGE_KEY].sha256,
            sha_v1
        );
        assert_eq!(
            after_ui
                .rollback_blocked
                .get(crate::config::SOLO_STORAGE_KEY)
                .map(String::as_str),
            Some(sha_v2_broken.as_str())
        );

        let after_node: Value =
            serde_json::from_str(&fs::read_to_string(&solo_active_path).unwrap()).unwrap();
        assert_eq!(after_node["version"], json!("1.0.0"));
        assert_eq!(after_node["sha256"], json!(sha_v1));
        assert_eq!(after_node["user_stopped"], json!(true));

        // G1-F2 regression: if 30s WebView boot watchdog triggers rollback while a concurrent
        // Solo -> Remote switch holds `solo_transition_lock`, the queued rollback task must
        // re-check `is_solo()` after acquiring the lock and never touch Solo state or Remote notification session.
        let mut ui_watchdog = read_ui_active_file(&paths);
        ui_watchdog.previous_ui.insert(
            crate::config::SOLO_STORAGE_KEY.to_string(),
            DesktopUiOriginPointer {
                version: "1.0.0".to_string(),
                sha256: sha_v1.clone(),
                version_root: root_v1.to_string_lossy().to_string(),
                updated_at_epoch: 100,
            },
        );
        ui_watchdog.origins.insert(
            crate::config::SOLO_STORAGE_KEY.to_string(),
            DesktopUiOriginPointer {
                version: "1.1.0".to_string(),
                sha256: sha_v2_broken.clone(),
                version_root: _root_v2.to_string_lossy().to_string(),
                updated_at_epoch: 110,
            },
        );
        write_ui_active_file(&paths, &ui_watchdog).unwrap();

        let solo_lock_guard = server.state.solo_transition_lock.lock().await;
        finish_ui_boot(
            &server.state,
            crate::config::SOLO_STORAGE_KEY,
            &sha_v2_broken,
            false,
        );
        {
            let mut cfg = server.state.host_config.write().unwrap();
            cfg.workspace_mode = crate::config::WorkspaceMode::Remote;
            cfg.im_origin = "https://team.example.com".to_string();
            cfg.context_epoch += 1;
        }
        server.state.set_solo_ready();
        let remote_session = crate::notifications::ActiveDaemonSession {
            storage_key: "https://team.example.com".to_string(),
            im_origin: "https://team.example.com".to_string(),
            session: crate::config::StoredSessionEntry {
                user_id: "u_remote".to_string(),
                owner_id: "u_remote".to_string(),
                username: "team_admin".to_string(),
                refresh_token: "rt_remote".to_string(),
                updated_at: 200,
                cached_user: None,
            },
        };
        server.state.set_notification_session(Some(remote_session));
        drop(solo_lock_guard);
        // Acquire and drop `solo_transition_lock` once more to guarantee the spawned rollback task ran to completion.
        let _drain = server.state.solo_transition_lock.lock().await;
        drop(_drain);
        assert_eq!(
            server
                .state
                .session_tx
                .borrow()
                .as_ref()
                .map(|s| s.storage_key.as_str()),
            Some("https://team.example.com"),
        );
        assert!(matches!(
            *server.state.solo_status.read().unwrap(),
            crate::local_im::SoloStartupState::Ready
        ));

        let _ = server.take_shutdown_receiver();
    }

    #[tokio::test]
    async fn download_verified_file_offloads_io_reuses_cache_and_cleans_part_on_cancel() {
        use crate::config::sha256_hex;
        use axum::{routing::get, Router};

        let payload = b"verified-hot-bundle-archive-bytes";
        let sha = sha256_hex(payload);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/bundle.tar.gz", get(|| async { payload.as_slice() }));
        let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap(); });

        let tmp = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
            isolated_root: Some(tmp.path().join("iso")),
            ..Default::default()
        })
        .unwrap();
        let host = crate::host_server::start_host_server_full(
            paths,
            Some(&origin),
            None,
            None,
            None,
            Arc::new(crate::notifications::NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let epoch = host.state.host_config.read().unwrap().context_epoch;
        let dest = tmp.path().join("cache/bundle.tar.gz");

        // 1. Mid-stream cancel removes `.part-*` cleanly before returning.
        let (tx_cancel, rx_cancel) = watch::channel(false);
        let url = format!("{origin}/bundle.tar.gz");
        let cancel_err = download_verified_file(
            &url,
            &dest,
            &sha,
            Some(payload.len() as u64),
            rx_cancel,
            &host.state,
            &origin,
            epoch,
            |_, _| {
                let _ = tx_cancel.send(true);
            },
        )
        .await
        .unwrap_err();
        assert_eq!(cancel_err.1, "cancelled");
        assert!(!dest.exists());
        let lingering_parts = fs::read_dir(dest.parent().unwrap())
            .unwrap()
            .flatten()
            .count();
        assert_eq!(lingering_parts, 0, "cancelled download must close and delete .part file before returning");

        // 2. Full download writes, verifies SHA-256, and promotes via rename_with_retry; repeat hits cache.
        let (_tx_ok, rx_ok) = watch::channel(false);
        let cached_first = download_verified_file(
            &url,
            &dest,
            &sha,
            Some(payload.len() as u64),
            rx_ok.clone(),
            &host.state,
            &origin,
            epoch,
            |_, _| {},
        )
        .await
        .unwrap();
        assert!(!cached_first);
        assert_eq!(fs::read(&dest).unwrap(), payload);

        let cached_second = download_verified_file(
            &url,
            &dest,
            &sha,
            Some(payload.len() as u64),
            rx_ok,
            &host.state,
            &origin,
            epoch,
            |_, _| {},
        )
        .await
        .unwrap();
        assert!(cached_second);
        srv.abort();
    }

    #[test]
    fn startup_gc_retains_active_rollback_and_linked_backing_dirs_while_pruning_orphans() {
        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();

        let active_ver = "1".repeat(64);
        let rollback_ver = "2".repeat(64);
        let orphan_ver = "3".repeat(64);
        let active_rt = "4".repeat(64);
        let orphan_rt = "5".repeat(64);

        let versions_dir = paths.desktop_home.join("versions");
        let runtimes_dir = paths.desktop_home.join("runtimes");
        let cache_dir = paths.desktop_home.join("cache");
        let installers_dir = cache_dir.join("installers");
        fs::create_dir_all(&versions_dir).unwrap();
        fs::create_dir_all(&runtimes_dir).unwrap();
        fs::create_dir_all(&installers_dir).unwrap();

        // Backing runtime dir referenced via symlink/junction from `runtimes/<active_rt>`.
        let live_backing = runtimes_dir.join("seed-content-live");
        let orphan_seed_backing = runtimes_dir.join("seed-content-orphan");
        let orphan_ota_backing = runtimes_dir.join("ota-rt-orphan");
        let orphan_rt_dir = runtimes_dir.join(&orphan_rt);
        for d in [&live_backing, &orphan_seed_backing, &orphan_ota_backing, &orphan_rt_dir] {
            fs::create_dir_all(d).unwrap();
            fs::write(d.join(".ready"), b"").unwrap();
        }

        let active_rt_link = runtimes_dir.join(&active_rt);
        #[cfg(unix)]
        std::os::unix::fs::symlink(&live_backing, &active_rt_link).unwrap();
        #[cfg(not(unix))]
        fs::create_dir_all(&active_rt_link).unwrap();

        // Create active, rollback, orphan, and leftover staging dirs under `versions/`.
        for ver in [&active_ver, &rollback_ver, &orphan_ver] {
            let vdir = versions_dir.join(ver);
            fs::create_dir_all(&vdir).unwrap();
            fs::write(vdir.join(".ready"), format!("{ver}\n")).unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&active_rt_link, versions_dir.join(&active_ver).join("runtime")).unwrap();

        let stale_stage_dir = versions_dir.join(".ota-ver-stage-deadbeef");
        fs::create_dir_all(&stale_stage_dir).unwrap();
        fs::write(stale_stage_dir.join("partial"), b"x").unwrap();

        // Stale cache subdirectory and file (previously skipped by `if !path.is_file()`).
        let stale_cache_subdir = cache_dir.join("stale-extract-dir");
        fs::create_dir_all(&stale_cache_subdir).unwrap();
        fs::write(stale_cache_subdir.join("blob"), b"junk").unwrap();
        let stale_part = cache_dir.join("old.tar.gz.part-123");
        fs::write(&stale_part, b"partial").unwrap();
        let kept_desc = cache_dir.join(format!("descriptor-{active_ver}.json"));
        fs::write(
            &kept_desc,
            serde_json::to_vec(&json!({
                "runtime": { "sha256": active_rt },
                "app": { "sha256": active_ver }
            }))
            .unwrap(),
        )
        .unwrap();

        let mut ui_file = DesktopUiActiveFile::default();
        ui_file.origins.insert(
            "https://im.crewden.work".to_string(),
            DesktopUiOriginPointer {
                version: "1.4.0".to_string(),
                sha256: active_ver.clone(),
                version_root: versions_dir.join(&active_ver).to_string_lossy().to_string(),
                updated_at_epoch: 2,
            },
        );
        ui_file.previous_ui.insert(
            "https://im.crewden.work".to_string(),
            DesktopUiOriginPointer {
                version: "1.3.0".to_string(),
                sha256: rollback_ver.clone(),
                version_root: versions_dir.join(&rollback_ver).to_string_lossy().to_string(),
                updated_at_epoch: 1,
            },
        );
        write_ui_active_file(&paths, &ui_file).unwrap();

        // Runtime GC (`clean_stale_temps = false`) must NOT delete in-flight `seed-content-*` / `ota-rt-*`
        // or `.ota-*` staging dirs while a concurrent install may be extracting into them.
        prune_stale_update_cache(&paths, &[]);
        assert!(orphan_seed_backing.is_dir(), "runtime GC must preserve in-flight seed-content-* dir");
        assert!(orphan_ota_backing.is_dir(), "runtime GC must preserve in-flight ota-rt-* dir");
        assert!(stale_stage_dir.is_dir(), "runtime GC must preserve in-flight .ota-* stage dir");
        assert!(!versions_dir.join(&orphan_ver).exists(), "runtime GC still prunes unreferenced old versions");
        assert!(!orphan_rt_dir.exists(), "runtime GC still prunes unreferenced old runtime shas");
        assert!(!stale_cache_subdir.exists(), "runtime GC still prunes unreferenced cache subdirs");

        // Startup GC (`clean_stale_temps = true`) sweeps orphaned backing dirs, staging dirs, and .part-* files.
        prune_stale_desktop_artifacts_on_startup(&paths);

        // Retained: active version, rollback version, active runtime + linked backing dir, kept descriptor, installers dir.
        assert!(versions_dir.join(&active_ver).is_dir());
        assert!(versions_dir.join(&rollback_ver).is_dir());
        assert!(active_rt_link.exists());
        #[cfg(unix)]
        assert!(live_backing.is_dir(), "junction/symlink backing dir must be retained");
        assert!(kept_desc.is_file());
        assert!(installers_dir.is_dir());

        // Pruned: orphan version, staging dir, orphan runtimes & backings, stale cache subdir & part file.
        assert!(!versions_dir.join(&orphan_ver).exists());
        assert!(!stale_stage_dir.exists());
        assert!(!orphan_rt_dir.exists());
        assert!(!orphan_seed_backing.exists());
        assert!(!orphan_ota_backing.exists());
        assert!(!stale_cache_subdir.exists());
        assert!(!stale_part.exists());

        // Windows case-insensitive path matching retains intermediate runtime junctions despite drive/dir casing differences.
        let mut win_keep = HashSet::new();
        record_direct_child_name_for_os(
            Path::new(r"c:\users\alice\crewden\runtimes\44444444\bin\node.exe"),
            Path::new(r"C:\Users\Alice\Crewden\runtimes"),
            Path::new(r"C:\Users\Alice\Crewden\runtimes"),
            true,
            &mut win_keep,
        );
        assert!(win_keep.contains("44444444"));
    }

    #[tokio::test]
    async fn manual_update_check_supersedes_stuck_checking_attempt() {
        use crate::host_server::start_host_server_full;
        use crate::notifications::NoopUiBridge;
        use axum::{routing::get, Router};
        use tokio::net::TcpListener;

        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();

        let sha_v1 = "a".repeat(64);
        let root_v1 = paths.desktop_home.join("versions").join(&sha_v1);
        let node_path = root_v1.join(crate::local_node::node_rel_path());
        fs::create_dir_all(node_path.parent().unwrap()).unwrap();
        fs::create_dir_all(root_v1.join("ui/frontend")).unwrap();
        fs::create_dir_all(root_v1.join("ui/trajectory")).unwrap();
        fs::write(&node_path, b"#!/bin/sh\necho '{}'\n").unwrap();
        fs::write(root_v1.join("ui/frontend/index.html"), "<html>v1</html>").unwrap();
        fs::write(root_v1.join("ui/trajectory/index.html"), "<html></html>").unwrap();
        fs::write(root_v1.join(".ready"), format!("{sha_v1}\n")).unwrap();
        write_private_json(
            &paths.seed_marker_path(),
            &json!({
                "version": "1.0.0",
                "sha256": sha_v1,
                "runtime_sha256": "b".repeat(64),
                "version_root": root_v1.to_string_lossy()
            }),
        )
        .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let plat = format!("desktop-{}", current_desktop_platform_id());
        let route = format!("/install/manifest.{plat}.json");
        let calls = Arc::new(AtomicU64::new(0));
        let calls_srv = calls.clone();
        let slow_release = Arc::new(tokio::sync::Notify::new());
        let slow_release_srv = slow_release.clone();
        let app = Router::new().route(
            &route,
            get(move || {
                let n = calls_srv.fetch_add(1, Ordering::SeqCst);
                let notify = slow_release_srv.clone();
                async move {
                    if n == 0 {
                        // First check hangs until manual retry completes, then returns 404 (unpublished).
                        notify.notified().await;
                        (axum::http::StatusCode::NOT_FOUND, "not published")
                    } else {
                        // Second (manual) check returns 500 -> distinct failure state so we can verify gen-1 cannot clobber it.
                        (axum::http::StatusCode::INTERNAL_SERVER_ERROR, "manual probe failed")
                    }
                }
            }),
        );
        let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let host = start_host_server_full(
            paths.clone(),
            Some(&origin),
            None,
            None,
            None,
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();

        // Plant a sentinel offer file so we can prove superseded gen-1 (returning 404) does NOT delete it on disk.
        let offer_path = advertised_manifest_path(&paths, &origin);
        fs::create_dir_all(offer_path.parent().unwrap()).unwrap();
        fs::write(&offer_path, br#"{"sentinel":true}"#).unwrap();

        // Start a hung background check, wait briefly until it enters `checking`.
        let bg_state = host.state.clone();
        let bg_task = tokio::spawn(async move { check_for_updates(bg_state, false).await });
        for _ in 0..40 {
            if build_updater_snapshot(&host.state).phase == "checking" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(build_updater_snapshot(&host.state).phase, "checking");

        // Manual retry MUST supersede the hung `checking` attempt and complete with gen-2's result.
        let manual_snap = check_for_updates(host.state.clone(), true).await;
        assert_eq!(manual_snap.phase, "failed");
        assert_eq!(manual_snap.error_code.as_deref(), Some("network_unreachable"));
        assert!(calls.load(Ordering::SeqCst) >= 2);

        // Now let the superseded gen-1 404 response finish: it must neither clobber phase nor delete offer_path!
        slow_release.notify_one();
        let _ = bg_task.await.unwrap();
        let after_snap = build_updater_snapshot(&host.state);
        assert_eq!(after_snap.phase, "failed");
        assert_eq!(after_snap.error_code.as_deref(), Some("network_unreachable"));
        assert!(offer_path.is_file(), "superseded check must not remove advertised_manifest on disk");

        srv.abort();
    }

    #[test]
    fn poller_backoff_scales_when_unchanged_and_resets_on_change() {
        assert_eq!(next_poller_interval(POLLER_INITIAL_INTERVAL, false), Duration::from_secs(5));
        assert_eq!(next_poller_interval(Duration::from_secs(5), false), Duration::from_secs(7));
        assert_eq!(next_poller_interval(Duration::from_secs(9), false), POLLER_MAX_INTERVAL);
        assert_eq!(next_poller_interval(POLLER_MAX_INTERVAL, true), POLLER_INITIAL_INTERVAL);
    }

    #[tokio::test]
    async fn hung_updater_im_calls_time_out_without_waiting_150s() {
        use crate::config::DesktopCliOptions;
        use crate::host_server::start_host_server_full;
        use crate::notifications::NoopUiBridge;
        use axum::response::IntoResponse;
        use axum::routing::{get, post};
        use axum::{Json, Router};
        use tokio::net::TcpListener;

        let me_hits = Arc::new(AtomicU64::new(0));
        let begin_hits = Arc::new(AtomicU64::new(0));
        let cancel_hits = Arc::new(AtomicU64::new(0));
        let nodes_hits = Arc::new(AtomicU64::new(0));

        let hang = |counter: Arc<AtomicU64>| {
            move || {
                let counter = counter.clone();
                async move {
                    counter.fetch_add(1, Ordering::SeqCst);
                    std::future::pending::<()>().await;
                    axum::http::StatusCode::OK
                }
            }
        };

        let nodes_hits_srv = nodes_hits.clone();
        let app = Router::new()
            .route("/im/v1/auth/me", get(hang(me_hits.clone())))
            .route("/im/v1/auth/refresh", post(|| async {
                (axum::http::StatusCode::UNAUTHORIZED, Json(json!({"detail": "expired"})))
            }))
            .route("/im/v1/nodes/:node_id/update", post(hang(begin_hits.clone())))
            .route("/im/v1/nodes/:node_id/update/cancel", post(hang(cancel_hits.clone())))
            .route("/im/v1/nodes", get(move || {
                let counter = nodes_hits_srv.clone();
                async move {
                    let n = counter.fetch_add(1, Ordering::SeqCst);
                    if n == 0 {
                        std::future::pending::<()>().await;
                    }
                    (
                        axum::http::StatusCode::OK,
                        Json(json!([{
                            "node_id": "node-1",
                            "update": {
                                "operation": {
                                    "id": "op-1",
                                    "state": "cancelled",
                                    "cancel_requested": false
                                }
                            }
                        }])),
                    )
                        .into_response()
                }
            }));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let tmp = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_owned()),
            ..Default::default()
        })
        .unwrap();
        let host = start_host_server_full(
            paths,
            Some(&origin),
            None,
            None,
            None,
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let (storage_key, context_epoch) = {
            let cfg = host.state.host_config.read().unwrap();
            (cfg.storage_key(), cfg.context_epoch)
        };
        host.state.updater.by_origin.lock().unwrap().insert(
            storage_key.clone(),
            OriginUpdaterRuntime {
                phase: "waiting_for_tasks".into(),
                node_id: Some("node-1".into()),
                node_operation_id: Some("op-1".into()),
                ..Default::default()
            },
        );
        let client = host.state.im_api_client(&storage_key);
        let begin_req = desktop_http::BeginNodeUpdate {
            request_id: "req-1".into(),
            version: "2.0.0".into(),
            sha256: "a".repeat(64),
        };
        let target = VerifiedDesktopManifest {
            version: "2.0.0".into(),
            source_commit: "b".repeat(40),
            sha256: "a".repeat(64),
            download_url: "https://example.invalid/app.tar.gz".into(),
            release_base_url: None,
            package: "crewden".into(),
            platform: format!("desktop-{}", current_desktop_platform_id()),
            macos_distribution: None,
            updater_protocol: 1,
            data_epoch: 1,
            shell_protocol: CURRENT_DESKTOP_SHELL_PROTOCOL,
            size: 1,
            release_notes: None,
            installer: VerifiedPlatformInstaller {
                download_url: "https://example.invalid/app.dmg".into(),
                sha256: "c".repeat(64),
                size: 1,
                filename: "app.dmg".into(),
            },
        };

        let assert_bounded = |label: &str, elapsed: Duration, expected: Duration| {
            assert!(
                elapsed >= expected.saturating_sub(Duration::from_millis(250)),
                "{label} returned too early: {elapsed:?} < {expected:?}"
            );
            assert!(
                elapsed < expected + Duration::from_secs(4),
                "{label} exceeded short timeout budget: {elapsed:?} vs {expected:?}"
            );
        };

        let poller_start = Instant::now();
        spawn_online_node_update_poller(
            host.state.clone(),
            storage_key.clone(),
            origin.clone(),
            context_epoch,
            "node-1".into(),
            "op-1".into(),
            target,
            "tok-upd".into(),
        );

        let (me, begin, cancel, recovered) = tokio::join!(
            async {
                let start = Instant::now();
                let out = obtain_im_access_token(&host.state, &storage_key, &origin, Some("tok-upd".into())).await;
                (start.elapsed(), out)
            },
            async {
                let start = Instant::now();
                let out = begin_node_update(&client, &origin, "node-1", "tok-upd", &begin_req).await;
                (start.elapsed(), out)
            },
            async {
                let start = Instant::now();
                let out = request_node_cancellation(&client, &origin, "node-1", "tok-upd", "op-1").await;
                (start.elapsed(), out)
            },
            async {
                let deadline = Instant::now() + POLLER_INITIAL_INTERVAL + Duration::from_secs(10) + Duration::from_secs(12);
                while Instant::now() < deadline {
                    if build_updater_snapshot(&host.state).phase == "ready_to_switch" {
                        return Some(poller_start.elapsed());
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                None
            },
        );

        assert_eq!(me.1, None);
        assert_bounded("IM_ME", me.0, Duration::from_secs(8));
        assert!(begin.1.is_err());
        assert_bounded("NODE_UPDATE", begin.0, Duration::from_secs(15));
        assert!(cancel.1.is_err());
        assert_bounded("CANCEL_NODE_UPDATE", cancel.0, Duration::from_secs(15));
        let poller_elapsed = recovered.expect("poller must time out on hung NODES and recover on next poll");
        assert!(
            poller_elapsed >= POLLER_INITIAL_INTERVAL + Duration::from_secs(10) - Duration::from_millis(250),
            "poller finished too early: {poller_elapsed:?}"
        );
        assert!(
            poller_elapsed < POLLER_INITIAL_INTERVAL + Duration::from_secs(10) + Duration::from_secs(12),
            "poller took too long: {poller_elapsed:?}"
        );

        assert_eq!(me_hits.load(Ordering::SeqCst), 1);
        assert_eq!(begin_hits.load(Ordering::SeqCst), 1);
        assert_eq!(cancel_hits.load(Ordering::SeqCst), 1);
        assert_eq!(nodes_hits.load(Ordering::SeqCst), 2);

        srv.abort();
    }
}
