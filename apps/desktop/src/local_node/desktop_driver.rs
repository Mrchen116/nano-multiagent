//! Bundled macOS `CuaDriver.app` extraction, reuse, silent launch, and System Settings navigation.
use super::assets::{default_seed_archives_dir, file_sha256};
use crate::config::{append_host_log, append_private_jsonl, write_private_json, DesktopPaths};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

pub const CUA_DRIVER_DESCRIPTOR_NAME: &str = "desktop-cua-driver-darwin-arm64.json";
pub const CUA_DRIVER_APP_NAME: &str = "CuaDriver.app";
const CUA_DRIVER_READY_MARKER: &str = ".cua-driver-ready.json";
const CUA_DRIVER_LOCK_DIR: &str = ".cua-driver-extract.lock";

static ACTIVE_SEED_DIR: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

pub fn record_active_seed_archives_dir(seed_dir: Option<&Path>) {
    let slot = ACTIVE_SEED_DIR.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = seed_dir.filter(|p| p.is_dir()).map(Path::to_path_buf);
    }
}

pub(crate) fn resolved_seed_archives_dir(explicit: Option<&Path>) -> Option<PathBuf> {
    if let Some(dir) = explicit.filter(|p| p.is_dir()) {
        return Some(dir.to_path_buf());
    }
    if let Some(dir) = ACTIVE_SEED_DIR
        .get()
        .and_then(|slot| slot.lock().ok())
        .and_then(|guard| guard.clone())
        .filter(|p| p.is_dir())
    {
        return Some(dir);
    }
    default_seed_archives_dir(None)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CuaDriverReadyMarker {
    version: String,
    sha256: String,
    app_path: String,
}

struct ExtractLockGuard(PathBuf);

impl Drop for ExtractLockGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir(&self.0);
    }
}

fn acquire_extract_lock(helpers_dir: &Path) -> Result<ExtractLockGuard, String> {
    let lock_dir = helpers_dir.join(CUA_DRIVER_LOCK_DIR);
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        match fs::create_dir(&lock_dir) {
            Ok(()) => return Ok(ExtractLockGuard(lock_dir)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                let stale = fs::metadata(&lock_dir)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| SystemTime::now().duration_since(t).ok())
                    .is_some_and(|age| age > Duration::from_secs(60));
                if stale {
                    let _ = fs::remove_dir(&lock_dir);
                    continue;
                }
                if Instant::now() >= deadline {
                    return Err("Timed out waiting for CuaDriver extraction lock".to_string());
                }
                std::thread::sleep(Duration::from_millis(80));
            }
            Err(e) => return Err(format!("Create CuaDriver extraction lock: {e}")),
        }
    }
}

/// Resolve an already-installed system `CuaDriver.app` (`/Applications/CuaDriver.app` by default).
pub fn resolve_existing_system_cua_driver() -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let app_path = std::env::var("CREWDEN_SYSTEM_CUA_DRIVER_APP")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/Applications/CuaDriver.app"));
    if app_path.join("Contents/MacOS/cua-driver").is_file() {
        Some(app_path)
    } else {
        None
    }
}

fn find_extracted_app(stage_root: &Path) -> Option<PathBuf> {
    let direct = stage_root.join(CUA_DRIVER_APP_NAME);
    if direct.join("Contents/MacOS/cua-driver").is_file() {
        return Some(direct);
    }
    let entries = fs::read_dir(stage_root).ok()?;
    for entry in entries.flatten() {
        let candidate = entry.path().join(CUA_DRIVER_APP_NAME);
        if candidate.join("Contents/MacOS/cua-driver").is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Ensure the bundled macOS `CuaDriver.app` is extracted under `<desktop_home>/helpers/`
/// unless an existing `/Applications/CuaDriver.app` is already available to reuse.
pub fn ensure_bundled_cua_driver_extracted(
    paths: &DesktopPaths,
    seed_dir: Option<&Path>,
) -> Result<Option<PathBuf>, String> {
    if !cfg!(target_os = "macos") {
        return Ok(None);
    }
    if let Some(system_app) = resolve_existing_system_cua_driver() {
        return Ok(Some(system_app));
    }
    let Some(seed_root) = resolved_seed_archives_dir(seed_dir) else {
        return Ok(None);
    };
    let descriptor_path = seed_root.join(CUA_DRIVER_DESCRIPTOR_NAME);
    if !descriptor_path.is_file() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&descriptor_path)
        .map_err(|e| format!("Read {}: {e}", descriptor_path.display()))?;
    let desc: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let archive_name = desc["archive"]
        .as_str()
        .filter(|s| !s.is_empty() && *s != "." && *s != ".." && !s.contains('/') && !s.contains('\\'))
        .ok_or_else(|| "CuaDriver descriptor missing archive".to_string())?;
    let expected_sha = desc["sha256"]
        .as_str()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| "CuaDriver descriptor missing sha256".to_string())?;
    let version = desc["version"].as_str().unwrap_or("0.38.0").to_string();
    let archive_path = seed_root.join(archive_name);
    if !archive_path.is_file() {
        return Err(format!("Missing bundled CuaDriver archive {}", archive_path.display()));
    }

    let helpers_dir = paths.desktop_home.join("helpers");
    fs::create_dir_all(&helpers_dir)
        .map_err(|e| format!("Create helpers dir {}: {e}", helpers_dir.display()))?;
    let _lock = acquire_extract_lock(&helpers_dir)?;

    if let Some(system_app) = resolve_existing_system_cua_driver() {
        return Ok(Some(system_app));
    }
    let target_app = helpers_dir.join(CUA_DRIVER_APP_NAME);
    let ready_marker = helpers_dir.join(CUA_DRIVER_READY_MARKER);
    if target_app.join("Contents/MacOS/cua-driver").is_file() {
        if let Ok(marker_raw) = fs::read_to_string(&ready_marker) {
            if let Ok(marker) = serde_json::from_str::<CuaDriverReadyMarker>(&marker_raw) {
                if marker.sha256.eq_ignore_ascii_case(&expected_sha) {
                    return Ok(Some(target_app));
                }
            }
        }
    }

    let actual_sha = file_sha256(&archive_path)
        .map_err(|e| format!("Hash {}: {e}", archive_path.display()))?
        .to_ascii_lowercase();
    if actual_sha != expected_sha {
        return Err(format!(
            "Bundled CuaDriver archive SHA-256 mismatch: expected {expected_sha}, got {actual_sha}"
        ));
    }

    let stage = tempfile::Builder::new()
        .prefix(".cua-driver-stage-")
        .tempdir_in(&helpers_dir)
        .map_err(|e| format!("Create CuaDriver staging dir: {e}"))?;
    let tar_out = Command::new("/usr/bin/tar")
        .arg("-xzf")
        .arg(&archive_path)
        .arg("-C")
        .arg(stage.path())
        .output()
        .map_err(|e| format!("Execute tar for CuaDriver: {e}"))?;
    if !tar_out.status.success() {
        return Err(format!(
            "Extract CuaDriver archive failed: {}",
            String::from_utf8_lossy(&tar_out.stderr).trim()
        ));
    }
    let staged_app = find_extracted_app(stage.path())
        .ok_or_else(|| "Extracted CuaDriver archive missing CuaDriver.app executable".to_string())?;

    // Best-effort clear quarantine so Gatekeeper does not prompt on first silent background launch.
    let _ = Command::new("/usr/bin/xattr")
        .args(["-dr", "com.apple.quarantine"])
        .arg(&staged_app)
        .output();

    let backup_app = stage.path().join("previous.app");
    let had_previous = target_app.exists();
    if had_previous {
        fs::rename(&target_app, &backup_app)
            .map_err(|e| format!("Stage previous CuaDriver.app: {e}"))?;
    }
    if let Err(err) = fs::rename(&staged_app, &target_app) {
        if had_previous {
            let _ = fs::rename(&backup_app, &target_app);
        }
        return Err(format!("Install extracted CuaDriver.app: {err}"));
    }
    write_private_json(
        &ready_marker,
        &CuaDriverReadyMarker {
            version,
            sha256: expected_sha.to_string(),
            app_path: target_app.to_string_lossy().to_string(),
        },
    )?;
    Ok(Some(target_app))
}

/// Silently launch `CuaDriver.app` in background via LaunchServices (`com.trycua.driver` TCC identity).
pub fn start_cua_driver_silently(app_path: &Path) -> Result<(), String> {
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    if std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() == Ok("1") {
        return Ok(());
    }
    let status = Command::new("/usr/bin/open")
        .args(["-g", "-j", "-a"])
        .arg(app_path)
        .args(["--args", "serve", "--no-permissions-gate"])
        .status()
        .map_err(|e| format!("Launch CuaDriver silently: {e}"))?;
    if !status.success() {
        return Err(format!("open CuaDriver exited with {status}"));
    }
    Ok(())
}

/// Map a strict permission target enum to its static macOS System Settings URL.
pub fn macos_desktop_permissions_url(target: &str) -> Option<&'static str> {
    match target {
        "screen_recording" => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        }
        "accessibility" => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        }
        "privacy" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy"),
        _ => None,
    }
}

/// Open the exact macOS System Settings privacy pane (strict static allowlist, zero interpolation).
pub fn open_macos_desktop_permissions(
    paths: &DesktopPaths,
    seed_dir: Option<&Path>,
    target: &str,
    ensure_running: bool,
) -> Result<(), (&'static str, String)> {
    let Some(url) = macos_desktop_permissions_url(target) else {
        return Err((
            "invalid_target",
            "Target must be one of accessibility, screen_recording, or privacy".to_string(),
        ));
    };
    if !cfg!(target_os = "macos") {
        return Err((
            "unsupported_platform",
            "Desktop permissions settings are only available on macOS".to_string(),
        ));
    }
    append_private_jsonl(
        &paths.open_actions_log_path(),
        &json!({
            "action": "open_desktop_permissions",
            "target": target,
            "url": url,
            "ensure_running": ensure_running,
        }),
    );
    if ensure_running {
        match ensure_bundled_cua_driver_extracted(paths, seed_dir) {
            Ok(Some(app_path)) => {
                if let Err(err) = start_cua_driver_silently(&app_path) {
                    append_host_log(Some(paths), "WARN", &format!("ensure CuaDriver before settings open failed: {err}"));
                }
            }
            Ok(None) => {}
            Err(err) => {
                append_host_log(Some(paths), "WARN", &format!("extract bundled CuaDriver failed: {err}"));
            }
        }
    }
    if std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() == Ok("1") {
        return Ok(());
    }
    let status = Command::new("/usr/bin/open")
        .arg(url)
        .status()
        .map_err(|e| ("desktop_launch_failed", format!("Failed to open System Settings: {e}")))?;
    if !status.success() {
        return Err((
            "desktop_launch_failed",
            format!("System Settings exited with status {status}"),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    fn make_paths(root: &Path) -> DesktopPaths {
        DesktopPaths::resolve(&crate::config::DesktopCliOptions {
            isolated_root: Some(root.to_path_buf()),
            ..Default::default()
        })
        .unwrap()
    }

    #[test]
    fn allowlist_maps_only_expected_macos_targets() {
        assert_eq!(
            macos_desktop_permissions_url("screen_recording"),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        );
        assert_eq!(
            macos_desktop_permissions_url("accessibility"),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        );
        assert_eq!(
            macos_desktop_permissions_url("privacy"),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy")
        );
        assert_eq!(macos_desktop_permissions_url("file:///etc/passwd"), None);
        assert_eq!(macos_desktop_permissions_url("arbitrary"), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn extracts_bundled_archive_on_clean_mac_and_reuses_system_app_when_present() {
        let _guard = ENV_LOCK.lock().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let paths = make_paths(&tmp.path().join("home"));
        let seed_dir = tmp.path().join("seed-archives");
        fs::create_dir_all(&seed_dir).unwrap();

        // Build a synthetic CuaDriver.app tarball.
        let src_dir = tmp.path().join("src");
        let bin = src_dir.join("CuaDriver.app/Contents/MacOS/cua-driver");
        fs::create_dir_all(bin.parent().unwrap()).unwrap();
        fs::write(&bin, "#!/bin/sh\necho ok\n").unwrap();
        let archive = seed_dir.join("desktop-cua-driver-darwin-arm64.tar.gz");
        let status = Command::new("/usr/bin/tar")
            .args(["-czf"])
            .arg(&archive)
            .args(["-C"])
            .arg(&src_dir)
            .arg("CuaDriver.app")
            .status()
            .unwrap();
        assert!(status.success());
        let sha = file_sha256(&archive).unwrap();
        fs::write(
            seed_dir.join(CUA_DRIVER_DESCRIPTOR_NAME),
            serde_json::to_vec(&json!({
                "version": "0.38.0",
                "archive": "desktop-cua-driver-darwin-arm64.tar.gz",
                "sha256": sha,
                "size": fs::metadata(&archive).unwrap().len(),
                "bundle_id": "com.trycua.driver",
                "app_name": "Cua Driver",
            }))
            .unwrap(),
        )
        .unwrap();

        // Clean Mac simulation: override system path to nonexistent.
        let nonexistent = tmp.path().join("no-system-cua.app");
        unsafe {
            std::env::set_var("CREWDEN_SYSTEM_CUA_DRIVER_APP", &nonexistent);
            std::env::set_var("CREWDEN_SUPPRESS_OS_OPEN", "1");
        }
        let extracted = ensure_bundled_cua_driver_extracted(&paths, Some(&seed_dir))
            .unwrap()
            .expect("bundled app extracted");
        assert_eq!(extracted, paths.desktop_home.join("helpers/CuaDriver.app"));
        assert!(extracted.join("Contents/MacOS/cua-driver").is_file());

        // Open permissions action records audit log without launching OS window.
        open_macos_desktop_permissions(&paths, Some(&seed_dir), "screen_recording", true).unwrap();
        let log_raw = fs::read_to_string(paths.open_actions_log_path()).unwrap();
        assert!(log_raw.contains("Privacy_ScreenCapture"));

        // Upgrade Mac simulation: system app exists -> reused without unpacking into fresh home.
        let fake_sys = tmp.path().join("sys/CuaDriver.app");
        fs::create_dir_all(fake_sys.join("Contents/MacOS")).unwrap();
        fs::write(fake_sys.join("Contents/MacOS/cua-driver"), "#!/bin/sh\n").unwrap();
        let upgrade_paths = make_paths(&tmp.path().join("upgrade-home"));
        unsafe {
            std::env::set_var("CREWDEN_SYSTEM_CUA_DRIVER_APP", &fake_sys);
        }
        let reused = ensure_bundled_cua_driver_extracted(&upgrade_paths, Some(&seed_dir))
            .unwrap()
            .expect("system app reused");
        assert_eq!(reused, fake_sys);
        assert!(!upgrade_paths.desktop_home.join("helpers/CuaDriver.app").exists());

        unsafe {
            std::env::remove_var("CREWDEN_SYSTEM_CUA_DRIVER_APP");
            std::env::remove_var("CREWDEN_SUPPRESS_OS_OPEN");
        }
    }
}
