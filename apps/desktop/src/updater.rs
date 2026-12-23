mod download;
mod installer_download;
mod release;
mod staging;
#[cfg(test)]
mod tests;

use crate::config::{
    append_host_log, current_desktop_platform_id, random_hex_token, write_private_json,
    DesktopPaths, DesktopUiActiveFile, DesktopUiOriginPointer, UpdaterPrefsFile,
};
use crate::generated_desktop_local::LocalAdminCommand;
use crate::host_server::{desktop_http, refresh_stored_session_serialized, HostSharedState};
use crate::local_node::{
    file_sha256, launch_platform_installer, lock_versions, resolve_active_bundle,
    resolve_active_ui_bundle, verify_downloaded_installer, verify_ready_ui_version_root,
};
pub use download::{build_download_http_client, validate_https_redirect_hop};
use release::is_hex_len;
pub use release::{
    classify_target_release, load_trusted_release_config, parse_desktop_release_manifest,
    parse_strict_semver, TrustedReleaseConfig,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use staging::stage_hot_bundle;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::watch;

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
        if matches!(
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
    let (path, target, manual) = {
        let map = state.updater.by_origin.lock().unwrap();
        let rt = map.get(&storage_key).ok_or("No installer ready")?;
        let target = rt.target.clone().ok_or("No target manifest")?;
        if rt.phase != "installer_ready" || rt.mode != Some(UpdaterMode::Installer) {
            return Err("No installer ready".into());
        }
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
            if shutdown.is_none() { return Err("Already shutting down".into()); }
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
        verify_downloaded_installer(&worker.paths, &path, &target.installer.sha256)?;
        let key = cfg.storage_key();
        let active = worker.host_config.read().unwrap();
        let mut map = worker.updater.by_origin.lock().unwrap();
        let rt = map.get_mut(&key).filter(|rt| active.context_epoch == cfg.context_epoch
            && active.storage_key() == key && rt.phase == "installer_ready" && rt.target.as_ref() == Some(&target))
            .ok_or("Update target changed")?;
        if let Some(mut helper) = launch(&path)? {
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
