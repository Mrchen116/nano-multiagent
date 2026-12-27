use super::assets::default_seed_archives_dir;
use super::assets::seed_manifest_filename;
use super::bundle::resolve_active_ui_bundle;
use crate::config::{append_host_log, sha256_hex, write_private_json, DesktopPaths};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct WebviewUiCacheMarker {
    bundle_fingerprint: String,
    version: String,
    updated_at_epoch: u64,
}

/// Remove only WebView HTTP/code/GPU cache directories while preserving Cookies, Local Storage, and IndexedDB.
pub fn purge_webview_http_caches(webview_data_dir: &Path) -> usize {
    let mut removed = 0usize;
    let eb_roots = [webview_data_dir.join("EBWebView"), webview_data_dir.to_path_buf()];
    for root in &eb_roots {
        for rel in [
            "Default/Cache",
            "Default/Code Cache",
            "Default/GPUCache",
            "GrShaderCache",
            "GraphiteDawnCache",
            "ShaderCache",
        ] {
            let candidate = root.join(rel);
            if candidate.exists() && fs::remove_dir_all(&candidate).is_ok() {
                removed += 1;
            }
        }
    }
    for mac_rel in ["WebKit/NetworkCache", "WebKit/OfflineWebApplicationCache"] {
        let candidate = webview_data_dir.join(mac_rel);
        if candidate.exists() && fs::remove_dir_all(&candidate).is_ok() {
            removed += 1;
        }
    }
    removed
}

fn current_ui_bundle_fingerprint(
    paths: &DesktopPaths,
    im_origin: &str,
    dev_repo_root: Option<&Path>,
    seed_archives_dir: Option<&Path>,
) -> (String, String) {
    if let Ok(bundle) = resolve_active_ui_bundle(paths, im_origin, dev_repo_root) {
        let index_sha = fs::read(bundle.ui_frontend.join("index.html"))
            .map(|bytes| sha256_hex(&bytes))
            .unwrap_or_else(|_| "missing-index".to_string());
        let raw = format!(
            "ready|{}|{}|{}|{}",
            bundle.version,
            bundle.sha256.as_deref().unwrap_or(""),
            bundle.ui_frontend.to_string_lossy(),
            index_sha
        );
        return (sha256_hex(raw.as_bytes()), bundle.version);
    }
    let pending_seed = default_seed_archives_dir(seed_archives_dir)
        .and_then(|dir| fs::read_to_string(dir.join(seed_manifest_filename())).ok())
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    let sha = pending_seed
        .as_ref()
        .and_then(|v| v["sha256"].as_str())
        .unwrap_or("pending");
    let ver = pending_seed
        .as_ref()
        .and_then(|v| v["version"].as_str())
        .unwrap_or("preparing")
        .to_string();
    (format!("preparing:{sha}"), ver)
}

/// Purge stale WebView HTTP/code caches when first upgrading to cache-hygiene tracking or when the active UI bundle changes.
pub fn reconcile_webview_ui_cache(
    paths: &DesktopPaths,
    im_origin: &str,
    dev_repo_root: Option<&Path>,
    seed_archives_dir: Option<&Path>,
) -> bool {
    let (fingerprint, version) =
        current_ui_bundle_fingerprint(paths, im_origin, dev_repo_root, seed_archives_dir);
    let marker_path = paths.webview_ui_cache_marker_path();
    if let Ok(raw) = fs::read_to_string(&marker_path) {
        if let Ok(existing) = serde_json::from_str::<WebviewUiCacheMarker>(&raw) {
            if existing.bundle_fingerprint == fingerprint {
                return false;
            }
        }
    }
    let purged = purge_webview_http_caches(&paths.webview_data_dir);
    let now_epoch = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let _ = write_private_json(
        &marker_path,
        &WebviewUiCacheMarker {
            bundle_fingerprint: fingerprint,
            version: version.clone(),
            updated_at_epoch: now_epoch,
        },
    );
    append_host_log(
        Some(paths),
        "INFO",
        &format!(
            "Reconciled WebView HTTP/code cache for UI bundle '{}' (purged {} cache directories)",
            version, purged
        ),
    );
    true
}
