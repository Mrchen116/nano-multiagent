use super::clear_stale_pending_update_state;
use super::archive::{
    create_seed_directory, extract_tar_gz, extract_tar_members, is_runtime_slot_healthy,
    mark_seed_ready, run_bundle_layout, RuntimeArchive,
};
use super::assets::default_seed_archives_dir;
use super::assets::{cache_seed_asset, seed_manifest_filename};
use super::platform::standalone_node_rel_path;
use super::publication::{
    lock_versions, publish_version, seed_version_root, verify_ready_ui_version_root,
    verify_ready_version_bundle_deep, verify_ready_version_bundle_deep_with_tools,
};
use super::storage::query_available_disk_bytes;
use super::storage::{
    annotate_seed_error, estimate_seed_required_bytes, format_insufficient_disk_space_error,
};
use crate::config::{
    write_private_json, DesktopPaths, DesktopUiActiveFile, DesktopUiOriginPointer,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct SeedMarker {
    pub(super) version: String,
    pub(super) sha256: String,
    pub(super) runtime_sha256: String,
    pub(super) version_root: String,
}

fn read_seed_marker(paths: &DesktopPaths) -> Option<SeedMarker> {
    fs::read_to_string(paths.seed_marker_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<SeedMarker>(&raw).ok())
}

/// Advance existing `.desktop-active.json` and `desktop-ui-active.json` pointers when a new installer seed bundle lands.
fn advance_managed_active_pointers_to_seed(
    paths: &DesktopPaths,
    version: &str,
    target_sha: &str,
    final_version_root: &Path,
) -> Result<(), String> {
    let now_epoch = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let root_str = final_version_root.to_string_lossy().to_string();
    let ui_str = final_version_root.join("ui").to_string_lossy().to_string();

    // Advance pure-chat / per-origin UI pointers first (works even when `connections/` does not exist yet).
    let ui_active_path = paths.desktop_ui_active_path();
    if ui_active_path.is_file() {
        if let Ok(raw) = fs::read_to_string(&ui_active_path) {
            if let Ok(mut ui_active) = serde_json::from_str::<DesktopUiActiveFile>(&raw) {
                for ptr in ui_active.origins.values_mut() {
                    *ptr = DesktopUiOriginPointer {
                        version: version.to_string(),
                        sha256: target_sha.to_string(),
                        version_root: root_str.clone(),
                        updated_at_epoch: now_epoch,
                    };
                }
                ui_active.rollback_blocked.clear();
                ui_active.deferred_auto.clear();
                ui_active.previous_ui.clear();
                ui_active.just_updated.clear();
                let _ = write_private_json(&ui_active_path, &ui_active);
            }
        }
    }

    let entries = paths.connection_entries().map_err(|e| e.to_string())?;
    for entry in entries {
        let connection = entry.map_err(|e| e.to_string())?.path();
        if !connection.is_dir() {
            continue;
        }
        let active_path = connection.join(".desktop-active.json");
        let raw = match fs::read_to_string(&active_path) {
            Ok(raw) => raw,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.to_string()),
        };
        let mut val: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        if val["managed_by"] != "crewden-desktop" {
            continue;
        }
        let obj = val.as_object_mut().ok_or("Invalid desktop active pointer")?;
        obj.insert("sha256".to_string(), json!(target_sha));
        obj.insert("version".to_string(), json!(version));
        obj.insert("version_root".to_string(), json!(root_str));
        obj.insert("ui_root".to_string(), json!(ui_str));
        obj.insert("updated_at_epoch".to_string(), json!(now_epoch));
        write_private_json(&active_path, &val)?;
    }
    clear_stale_pending_update_state(paths);
    Ok(())
}

/// Reconcile `seed-current.json` and `.desktop-active.json` immediately when the bundled seed `.ready` already exists
/// and differs from `seed-current.json` (e.g. re-installing or switching installers while keeping OTA updates untouched).
pub fn reconcile_ready_seed_bundle(paths: &DesktopPaths, seed_archives_dir: Option<&Path>) -> Result<(), String> {
    let _lock = lock_versions(paths, false)?;
    reconcile_ready_seed_locked(paths, seed_archives_dir)
}

fn reconcile_ready_seed_locked(paths: &DesktopPaths, seed_archives_dir: Option<&Path>) -> Result<(), String> {
    let Some(seed_dir) = default_seed_archives_dir(seed_archives_dir) else {
        return Ok(());
    };
    let manifest_path = seed_dir.join(seed_manifest_filename());
    let Ok(manifest_raw) = fs::read_to_string(&manifest_path) else {
        return Ok(());
    };
    let Ok(manifest) = serde_json::from_str::<Value>(&manifest_raw) else {
        return Ok(());
    };
    let Some(target_sha) = manifest["sha256"].as_str() else {
        return Ok(());
    };
    let version = manifest["version"].as_str().unwrap_or("0.1.0");
    let final_version_root = seed_version_root(paths, target_sha)?;
    if !verify_ready_ui_version_root(&final_version_root) {
        return Ok(());
    }
    let prev = read_seed_marker(paths);
    if prev.as_ref().map(|m| m.sha256.as_str()) == Some(target_sha) {
        return Ok(());
    }
    let runtime_sha = manifest["package"]
        .as_str()
        .and_then(|pkg| fs::read_to_string(seed_dir.join(pkg)).ok())
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|d| d["runtime"]["sha256"].as_str().map(str::to_string))
        .or_else(|| prev.map(|m| m.runtime_sha256))
        .unwrap_or_default();
    advance_managed_active_pointers_to_seed(paths, version, target_sha, &final_version_root)?;
    write_private_json(
        &paths.seed_marker_path(),
        &SeedMarker {
            version: version.to_string(),
            sha256: target_sha.to_string(),
            runtime_sha256: runtime_sha,
            version_root: final_version_root.to_string_lossy().to_string(),
        },
    )
}

/// Unpack first-install seed archives into `<desktop_home>/{cache,runtimes,versions}` so
/// managed Node 24.22.1 works with zero global PATH tools and future updates reuse `runtime`.
pub fn ensure_seed_bundle_installed(
    paths: &DesktopPaths,
    seed_archives_dir: Option<&Path>,
) -> Result<Option<PathBuf>, String> {
    ensure_seed_bundle_installed_with_available_bytes(paths, seed_archives_dir, None)
}

/// Prepare an overwriting installer before it replaces the currently installed shell.
pub(crate) fn prepare_installer_seed(
    paths: &DesktopPaths,
    seed_archives_dir: Option<&Path>,
) -> Result<(), String> {
    let _lock = lock_versions(paths, false)?;
    let version_root = ensure_seed_bundle_installed_inner(paths, seed_archives_dir, None, cfg!(windows))
        .map_err(annotate_seed_error)?
        .ok_or_else(|| "Installer seed bundle missing".to_string())?;
    // Even when reinstalling the same seed SHA already on disk, clear any stale pending/staged
    // promotion markers and cached advertised manifests from prior OTA sessions.
    if let Some(seed) = read_seed_marker(paths) {
        advance_managed_active_pointers_to_seed(paths, &seed.version, &seed.sha256, &version_root)?;
    } else {
        clear_stale_pending_update_state(paths);
    }
    Ok(())
}

pub(crate) fn ensure_seed_bundle_installed_with_available_bytes(
    paths: &DesktopPaths,
    seed_archives_dir: Option<&Path>,
    override_available_bytes: Option<u64>,
) -> Result<Option<PathBuf>, String> {
    let _lock = lock_versions(paths, false)?;
    ensure_seed_bundle_installed_inner(paths, seed_archives_dir, override_available_bytes, false)
        .map_err(annotate_seed_error)
}

pub(super) fn ensure_seed_bundle_installed_inner(
    paths: &DesktopPaths,
    seed_archives_dir: Option<&Path>,
    override_available_bytes: Option<u64>,
    preparing_installer: bool,
) -> Result<Option<PathBuf>, String> {
    let Some(seed_dir) = default_seed_archives_dir(seed_archives_dir) else {
        return Ok(None);
    };
    let manifest_name = seed_manifest_filename();
    let manifest_path = seed_dir.join(manifest_name);
    if !manifest_path.is_file() {
        return Ok(None);
    }
    let manifest_raw = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Read seed {}: {e}", manifest_path.display()))?;
    let manifest: Value = serde_json::from_str(&manifest_raw).map_err(|e| e.to_string())?;
    let pkg_name = manifest["package"]
        .as_str()
        .ok_or_else(|| "Seed manifest missing package".to_string())?;
    let target_sha = manifest["sha256"]
        .as_str()
        .ok_or_else(|| "Seed manifest missing sha256".to_string())?;
    let version = manifest["version"].as_str().unwrap_or("0.1.0").to_string();

    let final_version_root = seed_version_root(paths, target_sha)?;
    let ready_fast_path = if preparing_installer {
        verify_ready_ui_version_root(&final_version_root)
            && !(final_version_root.join("apps/node/lib/cli.js").is_file()
                && final_version_root.join("workspaces.json").is_file())
    } else {
        verify_ready_version_bundle_deep(&final_version_root)
    };
    if ready_fast_path {
        reconcile_ready_seed_locked(paths, Some(&seed_dir))?;
        return Ok(Some(final_version_root));
    }

    // Preflight available disk space against archive + extraction peak before copying or extracting bytes.
    if let Ok(src_desc_raw) = fs::read_to_string(seed_dir.join(pkg_name)) {
        if let Ok(src_desc) = serde_json::from_str::<Value>(&src_desc_raw) {
            let rt_name = src_desc["runtime"]["name"].as_str().unwrap_or("");
            let rt_sha = src_desc["runtime"]["sha256"].as_str().unwrap_or("");
            let app_name = src_desc["app"]["name"].as_str().unwrap_or("");
            let app_sha = src_desc["app"]["sha256"].as_str().unwrap_or("");
            let rt_bytes = src_desc["runtime"]["size"]
                .as_u64()
                .unwrap_or(0)
                .max(fs::metadata(seed_dir.join(rt_name)).map(|m| m.len()).unwrap_or(0));
            let app_bytes = src_desc["app"]["size"]
                .as_u64()
                .unwrap_or(0)
                .max(fs::metadata(seed_dir.join(app_name)).map(|m| m.len()).unwrap_or(0));
            let runtime_ready = !rt_sha.is_empty()
                && is_runtime_slot_healthy(&paths.desktop_home.join("runtimes").join(rt_sha));
            let cache_dir_probe = paths.desktop_home.join("cache");
            let rt_cached = !rt_sha.is_empty()
                && fs::metadata(cache_dir_probe.join(format!("{rt_sha}-{rt_name}")))
                    .map(|m| rt_bytes > 0 && m.len() == rt_bytes)
                    .unwrap_or(false);
            let app_cached = !app_sha.is_empty()
                && fs::metadata(cache_dir_probe.join(format!("{app_sha}-{app_name}")))
                    .map(|m| app_bytes > 0 && m.len() == app_bytes)
                    .unwrap_or(false);
            let required = estimate_seed_required_bytes(
                rt_bytes,
                app_bytes,
                runtime_ready,
                rt_cached,
                app_cached,
            );
            if let Some(avail) =
                override_available_bytes.or_else(|| query_available_disk_bytes(&paths.desktop_home))
            {
                if avail < required {
                    return Err(format_insufficient_disk_space_error(required, avail));
                }
            }
        }
    }

    let cache_dir = paths.desktop_home.join("cache");
    create_seed_directory(&cache_dir)?;
    let cached_desc = cache_dir.join(format!("descriptor-{}.json", target_sha));
    cache_seed_asset(&seed_dir.join(pkg_name), &cached_desc, target_sha)?;
    let descriptor_raw = fs::read_to_string(&cached_desc)
        .map_err(|e| format!("Read seed {}: {e}", cached_desc.display()))?;
    let descriptor: Value = serde_json::from_str(&descriptor_raw).map_err(|e| e.to_string())?;
    let runtime_name = descriptor["runtime"]["name"]
        .as_str()
        .ok_or_else(|| "Seed descriptor missing runtime.name".to_string())?;
    let runtime_sha = descriptor["runtime"]["sha256"]
        .as_str()
        .ok_or_else(|| "Seed descriptor missing runtime.sha256".to_string())?;
    let app_name = descriptor["app"]["name"]
        .as_str()
        .ok_or_else(|| "Seed descriptor missing app.name".to_string())?;
    let app_sha = descriptor["app"]["sha256"]
        .as_str()
        .ok_or_else(|| "Seed descriptor missing app.sha256".to_string())?;

    let runtimes_dir = paths.desktop_home.join("runtimes");
    let versions_dir = paths.desktop_home.join("versions");
    create_seed_directory(&runtimes_dir)?;
    create_seed_directory(&versions_dir)?;

    let cached_rt = cache_dir.join(format!("{}-{}", runtime_sha, runtime_name));
    let cached_app = cache_dir.join(format!("{}-{}", app_sha, app_name));
    cache_seed_asset(&seed_dir.join(runtime_name), &cached_rt, runtime_sha)?;
    cache_seed_asset(&seed_dir.join(app_name), &cached_app, app_sha)?;

    let final_runtime_root = runtimes_dir.join(runtime_sha);
    RuntimeArchive::InstallerSeed.install(&cached_rt, &runtimes_dir, &final_runtime_root)?;

    // Setup cannot launch through the previous installation's per-user runtime junction.
    // Run these two files from the verified package and keep the published runtime path for links.
    let installer_tools = if preparing_installer {
        let tools = tempfile::Builder::new()
            .prefix("crewden-setup-")
            .tempdir()
            .map_err(|e| format!("Create installer layout directory: {e}"))?;
        extract_tar_members(&cached_rt, tools.path(), &[standalone_node_rel_path(), "layout.mjs"])?;
        Some(tools)
    } else {
        None
    };
    let tools = installer_tools.as_ref()
        .map_or(final_runtime_root.as_path(), |dir| dir.path());
    let node_bin = tools.join(standalone_node_rel_path());
    let layout = tools.join("layout.mjs");
    if preparing_installer
        && verify_ready_version_bundle_deep_with_tools(
            &final_version_root,
            Some((&node_bin, &layout)),
        )
    {
        reconcile_ready_seed_locked(paths, Some(&seed_dir))?;
        return Ok(Some(final_version_root));
    }
    let temp = tempfile::Builder::new().prefix(".seed-").tempdir_in(&versions_dir)
        .map_err(|e| e.to_string())?;
    let app_extract = temp.path().join("app");
    let version_stage = temp.path().join("version");
    create_seed_directory(&app_extract)?;
    create_seed_directory(&version_stage)?;

    extract_tar_gz(&cached_app, &app_extract)?;
    let out = run_bundle_layout(
        &node_bin, &layout, "version",
        &[&version_stage, &final_version_root, &final_runtime_root, &app_extract],
    ).map_err(|e| format!("Run {} with {}: {e}", layout.display(), node_bin.display()))?;
    let _ = fs::remove_dir_all(&app_extract);
    if !out.status.success() {
        let _ = fs::remove_dir_all(&version_stage);
        return Err(format!(
            "version layout.mjs failed: {}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }

    write_private_json(&version_stage.join(".release-manifest.json"), &manifest)?;
    let _publication = publish_version(&version_stage, &final_version_root, paths)?;
    if final_version_root.join("apps/node/lib/cli.js").is_file()
        && final_version_root.join("workspaces.json").is_file()
        && layout.is_file()
    {
        let verify_out = run_bundle_layout(&node_bin, &layout, "verify", &[&final_version_root])
            .map_err(|e| format!("Run {} verify with {}: {e}", layout.display(), node_bin.display()))?;
        if !verify_out.status.success() {
            return Err(format!(
                "version layout.mjs verify failed: {}",
                String::from_utf8_lossy(&verify_out.stderr)
            ));
        }
    }
    mark_seed_ready(&final_version_root, format!("{target_sha}\n").as_bytes())?;
    if !verify_ready_ui_version_root(&final_version_root) {
        return Err("Installed version failed readiness check".into());
    }

    let seed_changed = read_seed_marker(paths)
        .map(|m| m.sha256 != target_sha)
        .unwrap_or(true);
    if seed_changed {
        advance_managed_active_pointers_to_seed(paths, &version, target_sha, &final_version_root)?;
    }
    write_private_json(
        &paths.seed_marker_path(),
        &SeedMarker {
            version: version.clone(),
            sha256: target_sha.to_string(),
            runtime_sha256: runtime_sha.to_string(),
            version_root: final_version_root.to_string_lossy().to_string(),
        },
    )?;
    Ok(Some(final_version_root))
}
