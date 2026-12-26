use super::publication::seed_version_root;
use super::publication::verify_ready_ui_version_root;
use crate::config::DesktopPaths;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Locate bundled `seed-archives/` next to the packaged `.app` or Windows install root.
pub fn default_seed_archives_dir(explicit: Option<&Path>) -> Option<PathBuf> {
    if let Some(dir) = explicit {
        if dir.is_dir() {
            return Some(dir.to_path_buf());
        }
    }
    if let Ok(env_dir) = std::env::var("CREWDEN_SEED_ARCHIVES_DIR") {
        let p = PathBuf::from(env_dir);
        if p.is_dir() {
            return Some(p);
        }
    }
    let exe = std::env::current_exe().ok()?;
    // macOS: Crewden.app/Contents/MacOS/crewden-desktop -> Contents/Resources/seed-archives
    if let Some(contents) = exe.parent().and_then(|p| p.parent()) {
        let mac_seed = contents.join("Resources").join("seed-archives");
        if mac_seed.is_dir() {
            return Some(mac_seed);
        }
    }
    // Windows: <install>/CrewdenDesktop.exe -> <install>/seed-archives
    if let Some(dir) = exe.parent() {
        let win_seed = dir.join("seed-archives");
        if win_seed.is_dir() {
            return Some(win_seed);
        }
    }
    None
}

pub(super) fn seed_manifest_filename() -> &'static str {
    if cfg!(target_os = "windows") {
        "manifest.desktop-win32-x64.json"
    } else {
        "manifest.desktop-darwin-arm64.json"
    }
}

/// Copy `seed-archives/desktop-defaults.json` (if bundled) into `<desktop_home>/desktop-defaults.json`
/// before loopback server initialization, or remove stale defaults when an official installer overwrites a private one.
pub fn sync_seed_desktop_defaults(paths: &DesktopPaths, seed_archives_dir: Option<&Path>) {
    let Some(seed_dir) = default_seed_archives_dir(seed_archives_dir) else {
        return;
    };
    let defaults_src = seed_dir.join("desktop-defaults.json");
    let dest = paths.desktop_defaults_path();
    if defaults_src.is_file() {
        if let Some(parent) = dest.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::copy(&defaults_src, &dest);
    } else {
        let _ = fs::remove_file(&dest);
        let _ = fs::remove_file(paths.trusted_release_overrides_path());
    }
}

/// Return true when bundled seed archives exist and have not yet unpacked their target `.ready` marker.
pub fn has_pending_seed_bundle(paths: &DesktopPaths, seed_archives_dir: Option<&Path>) -> bool {
    let Some(seed_dir) = default_seed_archives_dir(seed_archives_dir) else {
        return false;
    };
    let manifest_path = seed_dir.join(seed_manifest_filename());
    if !manifest_path.is_file() {
        return false;
    }
    let Ok(raw) = fs::read_to_string(&manifest_path) else {
        return true;
    };
    let Ok(manifest) = serde_json::from_str::<Value>(&raw) else {
        return true;
    };
    let Some(target_sha) = manifest["sha256"].as_str() else {
        return true;
    };
    !seed_version_root(paths, target_sha).is_ok_and(|root| verify_ready_ui_version_root(&root))
}

pub(crate) fn file_sha256(path: &Path) -> io::Result<String> {
    let mut hasher = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut hasher)?;
    Ok(format!("{:x}", hasher.finalize()))
}

pub(super) fn cache_seed_asset(source: &Path, cached: &Path, expected_sha: &str) -> Result<(), String> {
    if file_sha256(cached).is_ok_and(|sha| sha == expected_sha) {
        return Ok(());
    }

    // The single seed worker reuses this sibling after interruption. OTA readers
    // only see the final name once all bytes have passed verification.
    let stage = cached.with_added_extension("seed-part");
    let replace = || -> Result<(), String> {
        let mut input = fs::File::open(source)
            .map_err(|e| format!("Open bundled seed {}: {e}", source.display()))?;
        let mut output = fs::File::create(&stage)
            .map_err(|e| format!("Create seed cache staging file {}: {e}", stage.display()))?;
        io::copy(&mut input, &mut output)
            .map_err(|e| format!("Copy {} to {}: {e}", source.display(), stage.display()))?;
        drop(output);
        let digest = file_sha256(&stage)
            .map_err(|e| format!("Verify seed cache {}: {e}", stage.display()))?;
        if digest != expected_sha {
            return Err(format!("Bundled seed {}: SHA-256 mismatch", source.display()));
        }
        crate::file_io::rename_with_retry(&stage, cached)
            .map_err(|e| format!("Rename {} to {}: {e}", stage.display(), cached.display()))
    };
    let result = replace();
    if result.is_err() {
        let _ = fs::remove_file(&stage);
    }
    result
}
