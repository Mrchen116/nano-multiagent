mod activation;
mod apply;
mod download;
mod gc;
mod installer;
mod installer_download;
mod online;
mod release;
mod solo;
mod staging;
#[cfg(test)]
mod tests;

use crate::config::{
    append_host_log, current_desktop_platform_id, write_private_json, DesktopPaths,
    DesktopUiActiveFile, DesktopUiOriginPointer, UpdaterPrefsFile,
};
use crate::host_server::{desktop_http, HostSharedState};
use crate::local_node::{file_sha256, resolve_active_ui_bundle, verify_ready_ui_version_root};
use activation::advertised_manifest_path;
pub(crate) use activation::parse_node_owner_id_from_config;
pub use activation::{
    clear_startup_promotion_backup, finish_ui_boot, on_internal_reload_assets, remember_served_ui,
    rollback_startup_promotion_if_needed, try_promote_staged_update_on_startup,
};
pub use apply::{apply_desktop_update, cancel_desktop_update, maybe_auto_apply_when_hidden};
pub use download::{build_download_http_client, validate_https_redirect_hop};
pub use gc::{
    prune_stale_desktop_artifacts_on_startup, prune_stale_update_cache, spawn_startup_artifact_gc,
};
use installer::manual_install_error;
pub use installer::open_downloaded_installer;
pub use release::{
    classify_target_release, load_trusted_release_config, migrate_same_origin_trusted_release_base,
    parse_desktop_release_manifest, parse_desktop_release_manifest_detailed, parse_strict_semver,
    ManifestVerifyError, TrustedReleaseConfig,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
pub(crate) use solo::execute_solo_hot_bundle_switch;
use staging::stage_hot_bundle;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::watch;

// Generated from packages/product-contracts/src/desktop-shell-protocol.json so Rust and packaging never drift.
pub use crate::generated_desktop_local::CURRENT_DESKTOP_SHELL_PROTOCOL;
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

#[cfg(test)]
impl DesktopUpdaterController {
    pub(crate) fn seed_failed_error_for_test(&self, storage_key: &str, code: &str) {
        let mut map = self.by_origin.lock().unwrap();
        let rt = map.entry(storage_key.to_owned()).or_default();
        rt.phase = "failed".to_owned();
        rt.error_code = Some(code.to_owned());
    }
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

/// Cancel stale update checks for a relocated LAN workspace and clear verification/trust errors
/// so the next check evaluates the migrated release source cleanly.
pub(crate) fn clear_relocated_origin_error(state: &HostSharedState, storage_key: &str) {
    cancel_origin_tasks(state, storage_key);
    let updated = {
        let mut map = state.updater.by_origin.lock().unwrap();
        if let Some(rt) = map.get_mut(storage_key) {
            rt.check_generation = rt.check_generation.wrapping_add(1);
            rt.checking_started_at = None;
            let clearable = rt.phase == "checking"
                || (rt.phase == "failed"
                    && matches!(
                        rt.error_code.as_deref(),
                        Some(
                            "manifest_verification_failed"
                                | "release_source_untrusted"
                                | "network_unreachable"
                        )
                    ));
            if clearable {
                rt.phase = "idle".to_owned();
                rt.mode = None;
                rt.target = None;
                rt.progress = None;
                rt.error_code = None;
                true
            } else {
                false
            }
        } else {
            false
        }
    };
    if updated {
        notify_ui_updater_changed(state, storage_key);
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

    let manifest_error = |code: &'static str| {
        finish_update_check(&state, &storage_key, Some(my_generation), |rt| {
            rt.phase = "failed".to_owned();
            rt.error_code = Some(code.to_owned());
        })
    };
    let Ok(raw_json) = response.json::<Value>().await else {
        return manifest_error("manifest_verification_failed");
    };
    let trusted = load_trusted_release_config(&state.paths, Some(&current_bundle.version_root));
    let manifest = match parse_desktop_release_manifest_detailed(&raw_json, &expected_platform, &trusted) {
        Ok(m) => m,
        Err(ManifestVerifyError::UntrustedReleaseSource) => {
            return manifest_error("release_source_untrusted");
        }
        Err(ManifestVerifyError::InvalidManifest) => {
            return manifest_error("manifest_verification_failed");
        }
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

fn next_poller_interval(current: Duration, changed: bool) -> Duration {
    if changed {
        POLLER_INITIAL_INTERVAL
    } else {
        (current + Duration::from_secs(2)).min(POLLER_MAX_INTERVAL)
    }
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
