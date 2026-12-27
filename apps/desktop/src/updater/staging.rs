use super::download::download_verified_file;
use super::release::is_hex_len;
use super::{
    UpdaterProgress, VerifiedDesktopManifest, CURRENT_DATA_EPOCH, CURRENT_DESKTOP_SHELL_PROTOCOL,
    CURRENT_UPDATER_PROTOCOL,
};
use crate::config::{random_hex_token, write_private_json, DesktopPaths};
use crate::host_server::HostSharedState;
use crate::local_node::{
    extract_tar_gz, is_runtime_slot_healthy, lock_versions, publish_version, run_bundle_layout,
    standalone_node_rel_path, verify_ready_ui_version_root, verify_ready_version_bundle_deep,
    RuntimeArchive,
};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::watch;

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
    if verify_ready_version_bundle_deep(&final_version_root) {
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

pub(super) async fn stage_hot_bundle(
    state: Arc<HostSharedState>,
    im_origin: String,
    context_epoch: u64,
    target: VerifiedDesktopManifest,
    cancel_rx: watch::Receiver<bool>,
) -> Result<PathBuf, (String, &'static str)> {
    let final_version_root = state.paths.desktop_home.join("versions").join(&target.sha256);
    if verify_ready_version_bundle_deep(&final_version_root) {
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
    if !is_runtime_slot_healthy(&final_rt_root) {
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
