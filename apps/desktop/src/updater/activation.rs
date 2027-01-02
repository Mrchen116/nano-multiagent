use super::gc::prune_stale_update_cache;
use super::release::{
    classify_target_release, load_trusted_release_config, parse_desktop_release_manifest,
    parse_strict_semver,
};
use super::solo::{refresh_solo_notification_daemon, SoloUpdatePauseGuard};
use super::{
    notify_ui_updater_changed, now_secs, read_ui_active_file, read_updater_prefs,
    write_ui_active_file, StartupPromotionBackup, UpdaterMode,
};
use crate::config::{
    append_host_log, current_desktop_platform_id, write_private_json, DesktopPaths,
    DesktopUiOriginPointer,
};
use crate::host_server::HostSharedState;
use crate::local_node::{resolve_active_ui_bundle, verify_ready_ui_version_root};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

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

pub(super) fn advertised_manifest_path(paths: &DesktopPaths, origin: &str) -> PathBuf {
    paths.desktop_home.join("update-offers").join(crate::config::sha256_hex(origin.as_bytes()))
}

pub(super) fn previous_ui_pointer(bundle: &crate::local_node::ActiveBundlePaths) -> Option<DesktopUiOriginPointer> {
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
                crate::host_server::stop_solo_node_only(&state_rb)
                    .await
                    .log_if_not_stopped(&state_rb.paths, "solo_update_rollback", crate::config::SOLO_STORAGE_KEY);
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
    let storage_key = {
        let context = state.host_config.read().unwrap();
        let storage_key = context.storage_key();
        if expected_origin != context.im_origin && expected_origin != storage_key {
            return;
        }
        storage_key
    };
    let stored_owner = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(&storage_key)
        .map(|s| s.owner_id.clone());
    let mut activated_sha: Option<String> = None;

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
                            activated_sha = Some(sha.to_string());
                        }
                    }
                }
            }
        }
    }

    if let Some(ref activated) = activated_sha {
        let mut map = state.updater.by_origin.lock().unwrap();
        if let Some(rt) = map.get_mut(&storage_key) {
            if rt.target.as_ref().map(|t| t.sha256.as_str()) == Some(activated.as_str()) {
                rt.phase = "up_to_date".to_string();
                rt.mode = None;
                rt.target = None;
                rt.progress = None;
                rt.error_code = None;
                rt.node_operation_id = None;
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
