use super::release::is_hex_len;
use super::read_ui_active_file;
use crate::config::DesktopPaths;
use crate::host_server::HostSharedState;
use crate::local_node::{
    lock_versions, publication_expired, reclaim_expired_publication_lock, PublicationLock,
    PUBLICATION_LEASE_STALE_SECS,
};
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

const STALE_TEMP_GRACE: Duration = Duration::from_secs(PUBLICATION_LEASE_STALE_SECS);

fn is_stale_entry(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .ok()
        .and_then(|meta| meta.modified().ok())
        .and_then(|mtime| mtime.elapsed().ok())
        .is_some_and(|age| age > STALE_TEMP_GRACE)
}

/// Inspect all `*.publish-lock` leases in `dir`.
/// Returns `None` if any lease is live or ambiguous so the caller aborts the GC pass safely;
/// otherwise returns all expired `(optional_64hex_sha, lock_path)` pairs.
fn scan_publish_locks(dir: &Path) -> Option<Vec<(Option<String>, PathBuf)>> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Some(Vec::new());
    };
    let mut expired = Vec::new();
    for entry in entries.flatten() {
        let file = entry.file_name();
        let Some(stem) = file.to_str().and_then(|n| n.strip_suffix(".publish-lock")) else {
            continue;
        };
        let path = entry.path();
        if !matches!(publication_expired(&path), Ok(true)) {
            return None;
        }
        let sha = is_hex_len(stem, 64).then(|| stem.to_owned());
        expired.push((sha, path));
    }
    Some(expired)
}

fn has_recent_unready_version_slot(versions_dir: &Path, sha: &str) -> bool {
    let slot = versions_dir.join(sha);
    fs::symlink_metadata(&slot).ok().is_some_and(|meta| {
        meta.is_dir()
            && !crate::file_io::is_symlink_or_junction(&meta)
            && !slot.join(".ready").is_file()
            && !is_stale_entry(&slot)
    })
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

pub(super) fn record_direct_child_name_for_os(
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
    let runtimes_dir = paths.desktop_home.join("runtimes");
    let cache_dir = paths.desktop_home.join("cache");
    let mut keep_shas: HashSet<String> = extra_keep_shas
        .iter()
        .filter(|s| !s.is_empty())
        .cloned()
        .collect();

    // Abort the entire GC pass whenever any version, runtime, or preparation lease is live.
    let Some(expired_version_locks) = scan_publish_locks(&versions_dir) else {
        return;
    };
    let Some(expired_runtime_locks) = scan_publish_locks(&runtimes_dir) else {
        return;
    };
    let Some(expired_cache_locks) = scan_publish_locks(&cache_dir) else {
        return;
    };

    for (sha_opt, lock_path) in &expired_version_locks {
        if let Some(sha) = sha_opt {
            if !clean_stale_temps || has_recent_unready_version_slot(&versions_dir, sha) {
                // Defer expired-lock cleanup to startup GC and keep recently crashed unready slots.
                keep_shas.insert(sha.clone());
                continue;
            }
        }
        if clean_stale_temps {
            let _ = reclaim_expired_publication_lock(lock_path);
        }
    }
    if clean_stale_temps {
        for (_, lock_path) in expired_runtime_locks.iter().chain(expired_cache_locks.iter()) {
            let _ = reclaim_expired_publication_lock(lock_path);
        }
    } else {
        for (sha_opt, _) in &expired_runtime_locks {
            if let Some(sha) = sha_opt {
                keep_shas.insert(sha.clone());
            }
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
            if name.ends_with(".publish-lock") {
                continue;
            }
            if name.starts_with(".version-stage-") || name.starts_with(".app-extract-") {
                if !clean_stale_temps || !is_stale_entry(&path) {
                    continue;
                }
            } else if (name.starts_with(".seed-") || name.starts_with(".ota-"))
                && !clean_stale_temps
            {
                continue;
            }
            let _publication = if is_hex_len(name, 64) {
                let Ok(lock) = PublicationLock::acquire(&path) else { continue };
                Some(lock)
            } else { None };
            let _ = crate::file_io::remove_dir_all_with_retry(&path);
        }
    }

    // Prune unreferenced `runtimes/` entries (`<old_sha>`, orphaned `seed-content-*`, `ota-rt-*`, `.runtime-stage-*`).
    if let Ok(entries) = fs::read_dir(&runtimes_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if keep_runtime_names.contains(&normalize_gc_name_for_os(name, cfg!(windows))) {
                continue;
            }
            if name.ends_with(".publish-lock") {
                continue;
            }
            if name.starts_with(".runtime-stage-") {
                if !clean_stale_temps || !is_stale_entry(&path) {
                    continue;
                }
            } else if (name.starts_with("seed-content-") || name.starts_with("ota-rt-"))
                && !clean_stale_temps
            {
                continue;
            }
            let _publication = if is_hex_len(name, 64) {
                let Ok(lock) = PublicationLock::acquire(&path) else { continue };
                Some(lock)
            } else { None };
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
            if sub == &cache_dir && (name == "installers" || name.ends_with(".publish-lock")) {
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
