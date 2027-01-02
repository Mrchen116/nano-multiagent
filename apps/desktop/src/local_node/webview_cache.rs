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

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct CachePurgeReport {
    existing: usize,
    purged: usize,
    failed: usize,
}

fn purge_webview_http_caches_detailed(webview_data_dir: &Path) -> CachePurgeReport {
    let mut report = CachePurgeReport::default();
    let eb_roots = [webview_data_dir.join("EBWebView"), webview_data_dir.to_path_buf()];
    let mut check_and_remove = |candidate: &Path| {
        if !candidate.exists() {
            return;
        }
        report.existing += 1;
        match fs::remove_dir_all(candidate) {
            Ok(()) => report.purged += 1,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => report.purged += 1,
            Err(_) => report.failed += 1,
        }
    };
    for root in &eb_roots {
        for rel in [
            "Default/Cache",
            "Default/Code Cache",
            "Default/GPUCache",
            "GrShaderCache",
            "GraphiteDawnCache",
            "ShaderCache",
        ] {
            check_and_remove(&root.join(rel));
        }
    }
    for mac_rel in ["WebKit/NetworkCache", "WebKit/OfflineWebApplicationCache"] {
        check_and_remove(&webview_data_dir.join(mac_rel));
    }
    report
}

/// Remove only WebView HTTP/code/GPU cache directories while preserving Cookies, Local Storage, and IndexedDB.
pub fn purge_webview_http_caches(webview_data_dir: &Path) -> usize {
    purge_webview_http_caches_detailed(webview_data_dir).purged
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
    let report = purge_webview_http_caches_detailed(&paths.webview_data_dir);
    if report.failed > 0 {
        append_host_log(
            Some(paths),
            "WARN",
            &format!(
                "Deferred WebView HTTP/code cache marker for UI bundle '{}' (purged {} of {} cache directories, {} locked/failed; will retry before next WebView start)",
                version, report.purged, report.existing, report.failed
            ),
        );
        return false;
    }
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
            version, report.purged
        ),
    );
    true
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::config::DesktopCliOptions;
    use std::fs::OpenOptions;
    use std::os::windows::fs::OpenOptionsExt;

    #[test]
    fn locked_webview2_cache_dir_defers_marker_until_next_cold_start() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        let cache_dir = paths.webview_data_dir.join("EBWebView/Default/Cache");
        fs::create_dir_all(&cache_dir).unwrap();
        let locked_file = cache_dir.join("data_0");
        fs::write(&locked_file, b"stale-ui-cache").unwrap();

        // Hold an exclusive handle simulating a live WebView2 process locking the HTTP cache.
        let lock_handle = OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&locked_file)
            .unwrap();

        assert!(
            !reconcile_webview_ui_cache(&paths, "https://im.example.test", None, None),
            "locked cache purge failure must return false"
        );
        assert!(
            !paths.webview_ui_cache_marker_path().exists(),
            "marker must NOT advance while cache directories failed to purge"
        );
        assert!(cache_dir.exists());

        // Release the handle (simulating next cold restart before WebView2 opens).
        drop(lock_handle);
        assert!(
            reconcile_webview_ui_cache(&paths, "https://im.example.test", None, None),
            "subsequent cold start must purge unlocked cache and advance marker"
        );
        assert!(!cache_dir.exists());
        assert!(paths.webview_ui_cache_marker_path().exists());
        assert!(
            !reconcile_webview_ui_cache(&paths, "https://im.example.test", None, None),
            "unchanged bundle with reconciled marker must be a no-op"
        );
    }
}
