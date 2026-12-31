use super::assets::default_seed_archives_dir;
use super::platform::{node_rel_path, normalize_windows_verbatim_path};
use super::publication::verify_ready_ui_version_root;
use super::seed::SeedMarker;
use crate::config::{write_private_json, DesktopPaths, DesktopUiActiveFile};
use serde::Deserialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct ActiveBundlePaths {
    pub version_root: PathBuf,
    pub node_bin: PathBuf,
    pub cli_js: PathBuf,
    pub ui_frontend: PathBuf,
    pub ui_trajectory: PathBuf,
    pub version: String,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct DesktopActivePointer {
    version_root: Option<String>,
    ui_root: Option<String>,
    version: Option<String>,
    sha256: Option<String>,
}

pub(super) fn resolve_bundle_for_connection_dir(
    paths: &DesktopPaths,
    conn_dir: &Path,
    storage_key_hint: Option<&str>,
    dev_repo_root: Option<&Path>,
) -> Result<ActiveBundlePaths, String> {
    let active_path = conn_dir.join(".desktop-active.json");
    if let Ok(raw) = fs::read_to_string(&active_path) {
        if let Ok(ptr) = serde_json::from_str::<DesktopActivePointer>(&raw) {
            if let Some(ref vr) = ptr.version_root {
                let root = PathBuf::from(vr);
                if root.join(".ready").is_file() && root.join(node_rel_path()).is_file() {
                    let ui_base = ptr
                        .ui_root
                        .map(PathBuf::from)
                        .unwrap_or_else(|| root.join("ui"));
                    return Ok(ActiveBundlePaths {
                        node_bin: root.join(node_rel_path()),
                        cli_js: root.join("apps/node/lib/cli.js"),
                        ui_frontend: ui_base.join("frontend"),
                        ui_trajectory: ui_base.join("trajectory"),
                        version: ptr.version.unwrap_or_else(|| "managed".to_string()),
                        sha256: ptr.sha256,
                        version_root: root,
                    });
                }
            }
        }
    }
    resolve_active_bundle(
        paths,
        storage_key_hint.unwrap_or(crate::config::SOLO_STORAGE_KEY),
        dev_repo_root,
    )
}

fn resolve_ui_origin_pointer(paths: &DesktopPaths, im_origin: &str) -> Option<ActiveBundlePaths> {
    let ui_active_path = paths.desktop_ui_active_path();
    let raw = fs::read_to_string(&ui_active_path).ok()?;
    let mut parsed = serde_json::from_str::<DesktopUiActiveFile>(&raw).ok()?;
    let ptr = parsed.origins.get(im_origin)?.clone();
    let root = PathBuf::from(&ptr.version_root);
    if verify_ready_ui_version_root(&root) {
        return Some(ActiveBundlePaths {
            node_bin: root.join(node_rel_path()),
            cli_js: root.join("apps/node/lib/cli.js"),
            ui_frontend: root.join("ui/frontend"),
            ui_trajectory: root.join("ui/trajectory"),
            version: ptr.version,
            sha256: Some(ptr.sha256),
            version_root: root,
        });
    }
    // Automatically prune broken or missing pointers on disk.
    parsed.origins.remove(im_origin);
    let _ = write_private_json(&ui_active_path, &parsed);
    None
}

/// Resolve the active WebView SPA bundle for `im_origin` (preferring per-origin `desktop-ui-active.json`
/// so unbound / stopped / foreign-owner Desktop clients can hot-update independently).
pub fn resolve_active_ui_bundle(
    paths: &DesktopPaths,
    im_origin: &str,
    dev_repo_root: Option<&Path>,
) -> Result<ActiveBundlePaths, String> {
    if let Some(ui_bundle) = resolve_ui_origin_pointer(paths, im_origin) {
        return Ok(ui_bundle);
    }
    resolve_active_bundle(paths, im_origin, dev_repo_root)
}

/// Resolve the active version bundle (UI + Node + `apps/node/lib/cli.js`) for `im_origin`.
pub fn resolve_active_bundle(
    paths: &DesktopPaths,
    im_origin: &str,
    dev_repo_root: Option<&Path>,
) -> Result<ActiveBundlePaths, String> {
    // 1. Connection-scoped `.desktop-active.json` written by connect or update-worker
    if let Ok(active_path) = paths.desktop_active_path(im_origin) {
        if let Ok(raw) = fs::read_to_string(&active_path) {
            if let Ok(ptr) = serde_json::from_str::<DesktopActivePointer>(&raw) {
                if let Some(ref vr) = ptr.version_root {
                    let root = PathBuf::from(vr);
                    if root.join(".ready").is_file() && root.join(node_rel_path()).is_file() {
                        let ui_base = ptr
                            .ui_root
                            .map(PathBuf::from)
                            .unwrap_or_else(|| root.join("ui"));
                        return Ok(ActiveBundlePaths {
                            node_bin: root.join(node_rel_path()),
                            cli_js: root.join("apps/node/lib/cli.js"),
                            ui_frontend: ui_base.join("frontend"),
                            ui_trajectory: ui_base.join("trajectory"),
                            version: ptr.version.unwrap_or_else(|| "managed".to_string()),
                            sha256: ptr.sha256,
                            version_root: root,
                        });
                    }
                }
            }
        }
    }

    // 2. Unbound connection inherits any hot-updated UI bundle already staged & activated for `im_origin`.
    if let Some(ui_bundle) = resolve_ui_origin_pointer(paths, im_origin) {
        return Ok(ui_bundle);
    }

    // 3. Installed seed version in `<desktop_home>/seed-current.json`
    if let Ok(raw) = fs::read_to_string(paths.seed_marker_path()) {
        if let Ok(seed) = serde_json::from_str::<SeedMarker>(&raw) {
            let root = PathBuf::from(&seed.version_root);
            if root.join(".ready").is_file() && root.join(node_rel_path()).is_file() {
                return Ok(ActiveBundlePaths {
                    node_bin: root.join(node_rel_path()),
                    cli_js: root.join("apps/node/lib/cli.js"),
                    ui_frontend: root.join("ui/frontend"),
                    ui_trajectory: root.join("ui/trajectory"),
                    version: seed.version,
                    sha256: Some(seed.sha256),
                    version_root: root,
                });
            }
        }
    }

    // 3. Development / test repository fallback (blocked when packaged seed-archives exist without explicit dev_repo_root)
    let explicit_dev = dev_repo_root.map(Path::to_path_buf).or_else(|| {
        std::env::var("CREWDEN_DEV_REPO_ROOT")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from)
    });
    if explicit_dev.is_none() && default_seed_archives_dir(None).is_some() {
        return Err("Seed runtime bundle is still preparing".to_string());
    }
    let repo_root = explicit_dev
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."));
    let repo_root =
        normalize_windows_verbatim_path(fs::canonicalize(&repo_root).unwrap_or(repo_root));
    let node_bin = resolve_dev_node_binary(&repo_root)?;
    Ok(ActiveBundlePaths {
        node_bin,
        cli_js: repo_root.join("apps/node/lib/cli.js"),
        ui_frontend: repo_root.join("src/IM/frontend/dist"),
        ui_trajectory: repo_root.join("packages/dsh-trajectory-viewer/dist"),
        version: "source".to_string(),
        sha256: None,
        version_root: repo_root,
    })
}

fn resolve_dev_node_binary(repo_root: &Path) -> Result<PathBuf, String> {
    if let Ok(explicit) = std::env::var("CREWDEN_NODE_BIN") {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Ok(p);
        }
    }
    let version = include_str!("../../../../packaging/node-version").trim();
    let cache = repo_root.join(".cache/desktop-archives");
    for name in [
        format!("node-v{version}-darwin-arm64/bin/node"),
        format!("node-v{version}-win-x64/node.exe"),
    ] {
        let cached = cache.join(name);
        if cached.is_file() {
            return Ok(cached);
        }
    }
    for candidate in ["/opt/homebrew/bin/node", "/usr/local/bin/node", "node"] {
        let p = PathBuf::from(candidate);
        if p.is_file() || candidate == "node" {
            return Ok(p);
        }
    }
    Err("No Node.js runtime found".to_string())
}
