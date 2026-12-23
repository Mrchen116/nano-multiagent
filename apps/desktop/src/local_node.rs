use crate::generated_desktop_local::LocalAdminCommand;
use crate::config::{
    append_host_log, append_private_jsonl, sha256_hex, write_private_json, DesktopPaths,
    DesktopUiActiveFile, DesktopUiOriginPointer, StoredSessionsFile,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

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

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SeedMarker {
    version: String,
    sha256: String,
    runtime_sha256: String,
    version_root: String,
}

#[derive(Debug, Clone, Deserialize)]
struct DesktopActivePointer {
    version_root: Option<String>,
    ui_root: Option<String>,
    version: Option<String>,
    sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct WebviewUiCacheMarker {
    bundle_fingerprint: String,
    version: String,
    updated_at_epoch: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SeedErrorKind {
    DiskFull,
    PermissionOrLocked,
    CorruptArchive,
    Other,
}

/// Return concise, non-misleading user guidance matching a seed preparation failure category.
pub fn seed_error_guidance(err: &str) -> &'static str {
    match classify_seed_error(err) {
        SeedErrorKind::DiskFull => {
            "释放本机应用数据所在分区的可用磁盘空间后即可继续，已有账号与本地数据未受影响。"
        }
        SeedErrorKind::PermissionOrLocked => {
            "请确认当前系统账号对本机数据目录具有读写权限，或排查安全软件的文件占用与拦截。"
        }
        SeedErrorKind::CorruptArchive => {
            "内置运行环境归档校验未通过，建议重新下载官方安装包覆盖安装。"
        }
        SeedErrorKind::Other => {
            "请根据下方诊断详情排查，已有账号与本地数据未受影响。"
        }
    }
}

fn extract_os_error_code(lower: &str) -> Option<i32> {
    let needle = "os error ";
    let idx = lower.find(needle)?;
    let rest = &lower[idx + needle.len()..];
    let digits: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '-')
        .collect();
    if digits.is_empty() {
        return None;
    }
    if rest[digits.len()..]
        .chars()
        .next()
        .is_some_and(|c| c.is_ascii_alphanumeric())
    {
        return None;
    }
    digits.parse::<i32>().ok()
}

/// Classify a seed bundle preparation failure so the host and preparation page surface accurate remediation.
pub fn classify_seed_error(err: &str) -> SeedErrorKind {
    classify_seed_error_for_os(err, cfg!(windows))
}

pub(crate) fn classify_seed_error_for_os(err: &str, is_windows: bool) -> SeedErrorKind {
    let lower = err.to_ascii_lowercase();
    let os_code = extract_os_error_code(&lower);
    let os_disk_full = if is_windows {
        matches!(os_code, Some(112 | 39))
    } else {
        matches!(os_code, Some(28 | 69 | 122))
    };
    if os_disk_full
        || err.contains("磁盘可用空间不足")
        || err.contains("磁盘空间不足")
        || err.contains("磁盘空间已满")
        || lower.contains("no space left on device")
        || lower.contains("enospc")
        || lower.contains("disk full")
        || lower.contains("not enough space")
    {
        return SeedErrorKind::DiskFull;
    }
    let os_perm_or_locked = if is_windows {
        matches!(os_code, Some(5 | 32 | 33))
    } else {
        matches!(os_code, Some(13 | 1))
    };
    if os_perm_or_locked
        || err.contains("目录访问被拒绝")
        || lower.contains("access is denied")
        || lower.contains("permission denied")
        || lower.contains("operation not permitted")
        || lower.contains("eacces")
        || lower.contains("eperm")
    {
        return SeedErrorKind::PermissionOrLocked;
    }
    if lower.contains("sha-256 mismatch")
        || lower.contains("unrecognized archive")
        || lower.contains("unexpected end of file")
        || lower.contains("corrupt")
    {
        return SeedErrorKind::CorruptArchive;
    }
    SeedErrorKind::Other
}

fn annotate_seed_error(raw: String) -> String {
    match classify_seed_error(&raw) {
        SeedErrorKind::DiskFull if !raw.starts_with("磁盘") => {
            format!("解压写入时磁盘空间已满：{}", raw)
        }
        _ => raw,
    }
}

fn existing_ancestor(path: &Path) -> PathBuf {
    for ancestor in path.ancestors() {
        if ancestor.exists() {
            return ancestor.to_path_buf();
        }
    }
    std::env::temp_dir()
}

/// Query free bytes available to the current user on the filesystem backing `path`.
pub fn query_available_disk_bytes(path: &Path) -> Option<u64> {
    let target = existing_ancestor(path);
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        extern "system" {
            fn GetDiskFreeSpaceExW(
                lp_directory_name: *const u16,
                lp_free_bytes_available_to_caller: *mut u64,
                lp_total_number_of_bytes: *mut u64,
                lp_total_number_of_free_bytes: *mut u64,
            ) -> i32;
        }
        let mut wide: Vec<u16> = target.as_os_str().encode_wide().collect();
        wide.push(0);
        let mut free_to_caller = 0u64;
        let mut total = 0u64;
        let mut total_free = 0u64;
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_to_caller,
                &mut total,
                &mut total_free,
            )
        };
        return if ok != 0 { Some(free_to_caller) } else { None };
    }
    #[cfg(unix)]
    {
        let out = Command::new("/bin/df")
            .args(["-Pk"])
            .arg(&target)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let avail_kib: u64 = text
            .lines()
            .nth(1)?
            .split_whitespace()
            .nth(3)?
            .parse()
            .ok()?;
        return Some(avail_kib.saturating_mul(1024));
    }
    #[allow(unreachable_code)]
    None
}

fn estimate_seed_required_bytes(
    rt_bytes: u64,
    app_bytes: u64,
    runtime_ready: bool,
    rt_cached: bool,
    app_cached: bool,
) -> u64 {
    let rt_cache_need = if runtime_ready || rt_cached { 0 } else { rt_bytes };
    let rt_unpack_need = if runtime_ready {
        0
    } else {
        rt_bytes.saturating_mul(5)
    };
    let app_cache_need = if app_cached { 0 } else { app_bytes };
    let app_unpack_need = app_bytes.saturating_mul(5);
    let headroom = if !runtime_ready && rt_bytes >= 32 * 1024 * 1024 {
        384 * 1024 * 1024
    } else if app_bytes >= 8 * 1024 * 1024 {
        64 * 1024 * 1024
    } else {
        4 * 1024 * 1024
    };
    rt_cache_need
        .saturating_add(rt_unpack_need)
        .saturating_add(app_cache_need)
        .saturating_add(app_unpack_need)
        .saturating_add(headroom)
}

fn format_insufficient_disk_space_error(required_bytes: u64, available_bytes: u64) -> String {
    const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MIB: f64 = 1024.0 * 1024.0;
    if required_bytes >= 100 * 1024 * 1024 {
        let mut req_gb = ((required_bytes as f64 / GIB) * 10.0).ceil() / 10.0;
        let avail_gb = ((available_bytes as f64 / GIB) * 10.0).round() / 10.0;
        if req_gb <= avail_gb {
            req_gb = avail_gb + 0.1;
        }
        format!(
            "磁盘可用空间不足：初始化运行环境需要约 {:.1} GB，当前仅剩 {:.1} GB。",
            req_gb, avail_gb
        )
    } else {
        let mut req_mb = ((required_bytes as f64 / MIB) * 10.0).ceil() / 10.0;
        let avail_mb = ((available_bytes as f64 / MIB) * 10.0).round() / 10.0;
        if req_mb <= avail_mb {
            req_mb = avail_mb + 0.1;
        }
        format!(
            "磁盘可用空间不足：初始化运行环境需要约 {:.1} MB，当前仅剩 {:.1} MB。",
            req_mb, avail_mb
        )
    }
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

pub(crate) fn configure_hidden_command(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = cmd;
}

pub(crate) fn node_rel_path() -> &'static str {
    if cfg!(target_os = "windows") {
        "runtime/node.exe"
    } else {
        "runtime/bin/node"
    }
}

pub(crate) fn standalone_node_rel_path() -> &'static str {
    if cfg!(target_os = "windows") {
        "node.exe"
    } else {
        "bin/node"
    }
}

fn plain_metadata(path: &Path) -> io::Result<Option<fs::Metadata>> {
    let meta = match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        other => other?,
    };
    if crate::file_io::is_symlink_or_junction(&meta) {
        return Err(io::Error::other(format!("Unexpected link at {}", path.display())));
    }
    Ok(Some(meta))
}

// Startup GC and installer preparation can run in different processes.
pub(crate) fn lock_versions(paths: &DesktopPaths, cleanup: bool) -> Result<fs::File, String> {
    let file = fs::File::options().create(true).truncate(false).read(true).write(true)
        .open(paths.desktop_home.join("versions.lock")).map_err(|e| e.to_string())?;
    if cleanup {
        file.try_lock().map_err(|e| e.to_string())?;
    } else {
        file.lock().map_err(|e| e.to_string())?;
    }
    plain_metadata(&paths.desktop_home.join("versions")).map_err(|e| e.to_string())?;
    Ok(file)
}

fn seed_version_root(paths: &DesktopPaths, sha: &str) -> Result<PathBuf, String> {
    if sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid seed SHA-256".into());
    }
    Ok(paths.desktop_home.join("versions").join(sha))
}

// Match the proper-lockfile lease used by Node's prepareDesktopUpdate.
pub(crate) fn publication_expired(path: &Path) -> io::Result<bool> {
    let Some(meta) = plain_metadata(path)? else { return Ok(false) };
    expired_directory(&meta)
}

fn expired_directory(meta: &fs::Metadata) -> io::Result<bool> {
    Ok(meta.is_dir() && !crate::file_io::is_symlink_or_junction(meta)
        && meta.modified()?.elapsed().is_ok_and(|age| age > std::time::Duration::from_secs(10)))
}

pub(crate) struct PublicationLock {
    #[cfg(windows)]
    _directory: fs::File,
    #[cfg(unix)]
    path: PathBuf,
    #[cfg(unix)]
    _heartbeat: std::sync::mpsc::Sender<()>,
}

impl PublicationLock {
    pub(crate) fn acquire(target: &Path) -> io::Result<Self> {
        let path = target.with_added_extension("publish-lock");
        #[cfg(windows)]
        {
            use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
            use windows::Win32::{Foundation::HANDLE, Storage::FileSystem::{
                SetFileInformationByHandle, FileDispositionInfo, FILE_DISPOSITION_INFO,
                DELETE, FILE_READ_ATTRIBUTES, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            }};
            let created = match fs::create_dir(&path) {
                Ok(()) => true,
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => false,
                Err(e) => return Err(e),
            };
            // Deny rename/delete and inspect the exact directory we acquired.
            // A stale pathname check followed by rmdir can remove a successor.
            let file = fs::File::options()
                .access_mode(DELETE.0 | FILE_READ_ATTRIBUTES.0)
                .share_mode(3)
                .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
                .open(&path)?;
            let meta = file.metadata()?;
            if !meta.is_dir() || crate::file_io::is_symlink_or_junction(&meta)
                || (!created && !expired_directory(&meta)?)
            {
                return Err(io::Error::other("Version publication already in progress"));
            }
            let info = FILE_DISPOSITION_INFO { DeleteFile: true };
            // NTFS accepts this only for an empty directory, and releases it
            // even if Setup terminates the host before Drop.
            unsafe {
                SetFileInformationByHandle(HANDLE(file.as_raw_handle()), FileDispositionInfo,
                    std::ptr::from_ref(&info).cast(), std::mem::size_of_val(&info) as u32)
            }.map_err(|_| io::Error::last_os_error())?;
            Ok(Self { _directory: file })
        }
        #[cfg(unix)]
        {
            fs::create_dir(&path)?;
            let dir = fs::File::open(&path).inspect_err(|_| { let _ = fs::remove_dir(&path); })?;
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                use std::sync::mpsc::RecvTimeoutError;
                // Match proper-lockfile's default 5s refresh / 10s stale interval.
                while let Err(RecvTimeoutError::Timeout) = rx.recv_timeout(std::time::Duration::from_secs(5)) {
                    if dir.set_modified(SystemTime::now()).is_err() { break; }
                }
            });
            Ok(Self { path, _heartbeat: tx })
        }
    }
}

#[cfg(unix)]
impl Drop for PublicationLock {
    fn drop(&mut self) {
        let _ = fs::remove_dir(&self.path);
    }
}

// Caller holds versions.lock through publication and final verification.
pub(crate) fn publish_version(stage: &Path, target: &Path, paths: &DesktopPaths) -> Result<PublicationLock, String> {
    if !stage.join(node_rel_path()).is_file() || !stage.join("ui/frontend/index.html").is_file() {
        return Err("Staged version bundle is missing ui/frontend/index.html or runtime".into());
    }
    let sha = target.file_name().and_then(|s| s.to_str()).unwrap_or_default();
    if seed_version_root(paths, sha)? != target {
        return Err("Invalid version directory".into());
    }
    let lock = PublicationLock::acquire(target)
        .map_err(|e| format!("Cannot lock version {}: {e}", target.display()))?;
    if let Some(meta) = plain_metadata(target).map_err(|e| e.to_string())? {
        let manifest = target.join(".release-manifest.json");
        if !meta.is_dir() || verify_ready_ui_version_root(target)
        {
            return Err(format!("Refusing to replace version {}", target.display()));
        }
        let empty = fs::read_dir(target).map_err(|e| e.to_string())?.next().is_none();
        if !empty && (!plain_metadata(&manifest).map_err(|e| e.to_string())?.is_some_and(|m| m.is_file())
            || fs::read(&manifest).ok().and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
                .is_none_or(|m| m["sha256"] != sha))
        {
            return Err(format!("Refusing to replace version {}", target.display()));
        }
        // Keep the entire old tree outside versions/ so GC cannot remove user files.
        let saved = paths.desktop_home.join(format!(".incomplete-{}", uuid::Uuid::new_v4()));
        publish_seed_directory(target, &saved)?;
    }
    publish_seed_directory(stage, target)?;
    Ok(lock)
}

/// Verify that a staged or active version root contains `.ready`, Node runtime, and SPA `ui/frontend/index.html`.
pub fn verify_ready_ui_version_root(root: &Path) -> bool {
    root.parent().is_some_and(|dir| plain_metadata(dir).is_ok())
        && matches!(plain_metadata(root), Ok(Some(m)) if m.is_dir())
        && matches!(plain_metadata(&root.join(".ready")), Ok(Some(m)) if m.is_file())
        && root.join(node_rel_path()).is_file()
        && root.join("ui/frontend/index.html").is_file()
}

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

fn seed_manifest_filename() -> &'static str {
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
    }
}

fn read_seed_marker(paths: &DesktopPaths) -> Option<SeedMarker> {
    fs::read_to_string(paths.seed_marker_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<SeedMarker>(&raw).ok())
}

/// Clear stale advertised manifests (`update-offers/`) and `.desktop-switch.json` staging markers
/// so a fresh installer run never immediately promotes a previously cached update on first startup.
pub(crate) fn clear_stale_pending_update_state(paths: &DesktopPaths) {
    let offers_dir = paths.desktop_home.join("update-offers");
    if let Ok(entries) = fs::read_dir(&offers_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                let _ = crate::file_io::remove_file_with_retry(&path);
            } else if path.is_dir() {
                let _ = crate::file_io::remove_dir_all_with_retry(&path);
            }
        }
    }
    if let Ok(entries) = paths.connection_entries() {
        for entry in entries.flatten() {
            let conn_dir = entry.path();
            if !conn_dir.is_dir() {
                continue;
            }
            let switch_marker = conn_dir.join(".desktop-switch.json");
            if switch_marker.exists() {
                let _ = crate::file_io::remove_file_with_retry(&switch_marker);
            }
        }
    }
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

/// Extract upstream IM origin (`im_service.url` or `im.server_url`) from a `js-yaml` or JSON `config.yaml`.
pub(crate) fn read_origin_from_node_config(raw: &str) -> Option<String> {
    if let Some(url) = crate::local_im::read_im_service_url_from_config(raw) {
        return Some(url);
    }
    let trimmed_all = raw.trim();
    if trimmed_all.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed_all) {
        if let Some(url) = val["im"]["server_url"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(url.to_string());
        }
    }
    let mut in_im_block = false;
    let mut child_indent: Option<usize> = None;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed == "---" || trimmed == "..." {
            continue;
        }
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent == 0 {
            if let Some(rest) = trimmed.strip_prefix("im:") {
                let rest_trim = rest.trim();
                if rest_trim.is_empty() || rest_trim.starts_with('#') {
                    in_im_block = true;
                    child_indent = None;
                    continue;
                }
            }
            in_im_block = false;
            child_indent = None;
            continue;
        }
        if !in_im_block {
            continue;
        }
        let expected = *child_indent.get_or_insert(indent);
        if indent != expected {
            continue;
        }
        if let Some(raw_val) = trimmed.strip_prefix("server_url:") {
            let cleaned = raw_val
                .trim()
                .trim_matches('\'')
                .trim_matches('"')
                .trim();
            if !cleaned.is_empty() && cleaned != "~" && cleaned != "null" {
                return Some(cleaned.to_string());
            }
        }
    }
    None
}

fn resolve_bundle_for_connection_dir(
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

/// Stop a managed local node for `storage_key` under its per-workspace lifecycle lock,
/// falling back to `connections/<slug>/config.yaml` (`node.user_id` + `im_service.url`) when logged out.
pub fn stop_managed_node_for_storage_key(
    paths: &DesktopPaths,
    dev_repo_root: Option<&Path>,
    lock: &std::sync::Mutex<()>,
    storage_key: &str,
    runtime_origin_hint: Option<&str>,
    session_owner_hint: Option<&str>,
) -> bool {
    let _guard = lock.lock().unwrap();
    let Ok(conn_dir) = paths.connection_dir(storage_key) else {
        return false;
    };
    let active_path = conn_dir.join(".desktop-active.json");
    if !active_path.is_file() {
        return false;
    }
    let cfg_raw = fs::read_to_string(conn_dir.join("config.yaml")).unwrap_or_default();
    let owner_id = crate::updater::parse_node_owner_id_from_config(&cfg_raw)
        .or_else(|| session_owner_hint.filter(|s| !s.is_empty()).map(str::to_string));
    let runtime_origin = if storage_key == crate::config::SOLO_STORAGE_KEY {
        runtime_origin_hint
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| read_origin_from_node_config(&cfg_raw))
            .unwrap_or_else(|| {
                format!("http://127.0.0.1:{}", crate::config::DEFAULT_SOLO_IM_PORT)
            })
    } else {
        runtime_origin_hint
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| read_origin_from_node_config(&cfg_raw))
            .unwrap_or_else(|| storage_key.to_string())
    };
    let Ok(bundle) =
        resolve_bundle_for_connection_dir(paths, &conn_dir, Some(storage_key), dev_repo_root)
    else {
        return false;
    };
    run_local_admin_sync(
        paths,
        &bundle,
        &runtime_origin,
        LocalAdminCommand::Lifecycle,
        owner_id.as_deref(),
        None,
        Some(&json!({ "action": "stop", "preserve_user_stopped": true })),
        Some(storage_key),
    )
    .is_ok()
}

/// Gracefully stop all managed local node processes across all connections (including logged-out workspaces) without setting `user_stopped`.
pub fn stop_all_managed_local_nodes(paths: &DesktopPaths, dev_repo_root: Option<&Path>) {
    let sessions = fs::read_to_string(paths.sessions_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<StoredSessionsFile>(&raw).ok())
        .unwrap_or_default();
    let host_cfg = fs::read_to_string(paths.host_config_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<crate::config::PersistedHostConfig>(&raw).ok());

    let mut slug_to_origin: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    for key in sessions.by_origin.keys() {
        if key != crate::config::SOLO_STORAGE_KEY {
            if let Ok(norm) = crate::config::normalize_im_origin(key) {
                let slug = sha256_hex(norm.as_bytes())[..16].to_string();
                slug_to_origin.insert(slug, norm);
            }
        }
    }
    if let Some(ref cfg) = host_cfg {
        for ws in &cfg.saved_workspaces {
            if ws.storage_key != crate::config::SOLO_STORAGE_KEY {
                if let Ok(norm) = crate::config::normalize_im_origin(&ws.im_origin) {
                    let slug = sha256_hex(norm.as_bytes())[..16].to_string();
                    slug_to_origin.entry(slug).or_insert(norm);
                }
            }
        }
        if !cfg.is_solo() {
            if let Ok(norm) = crate::config::normalize_im_origin(&cfg.im_origin) {
                let slug = sha256_hex(norm.as_bytes())[..16].to_string();
                slug_to_origin.entry(slug).or_insert(norm);
            }
        }
        if let Some(ref last_rem) = cfg.last_remote_im_origin {
            if let Ok(norm) = crate::config::normalize_im_origin(last_rem) {
                let slug = sha256_hex(norm.as_bytes())[..16].to_string();
                slug_to_origin.entry(slug).or_insert(norm);
            }
        }
    }

    let mut workers = Vec::new();
    if let Ok(entries) = paths.connection_entries() {
        for entry in entries.flatten() {
            let conn_dir = entry.path();
            if !conn_dir.is_dir() || !conn_dir.join(".desktop-active.json").is_file() {
                continue;
            }
            let managed = fs::read(conn_dir.join(".desktop-active.json")).ok()
                .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
                .is_some_and(|v| v["managed_by"] == "crewden-desktop");
            if !managed { continue; }
            let slug = entry.file_name().to_string_lossy().to_string();
            let cfg_raw = fs::read_to_string(conn_dir.join("config.yaml")).unwrap_or_default();
            let (storage_key, runtime_origin) = if slug == "solo-local" {
                let solo_origin = read_origin_from_node_config(&cfg_raw)
                    .or_else(|| host_cfg.as_ref().map(|c| c.solo_runtime_im_origin()))
                    .unwrap_or_else(|| {
                        format!("http://127.0.0.1:{}", crate::config::DEFAULT_SOLO_IM_PORT)
                    });
                (
                    Some(crate::config::SOLO_STORAGE_KEY.to_string()),
                    Some(solo_origin),
                )
            } else if let Some(ws) = host_cfg.as_ref().and_then(|cfg| cfg.saved_workspaces.iter().find(|ws| {
                (crate::config::lan_id(&ws.storage_key).is_some()
                    || ws.lan_im_id.as_deref().is_some_and(crate::config::is_lan_uuid))
                    && sha256_hex(ws.storage_key.as_bytes())[..16] == slug
            })) {
                (Some(ws.storage_key.clone()), Some(ws.im_origin.clone()))
            } else {
                let origin = read_origin_from_node_config(&cfg_raw)
                    .or_else(|| slug_to_origin.get(&slug).cloned());
                (origin.clone(), origin)
            };
            let Some(runtime_origin) = runtime_origin else {
                continue;
            };
            let owner_id = crate::updater::parse_node_owner_id_from_config(&cfg_raw).or_else(|| {
                storage_key
                    .as_ref()
                    .and_then(|k| sessions.by_origin.get(k))
                    .map(|s| s.owner_id.clone())
            });
            if let Ok(bundle) = resolve_bundle_for_connection_dir(
                paths,
                &conn_dir,
                storage_key.as_deref(),
                dev_repo_root,
            ) {
                let paths = paths.clone();
                workers.push(std::thread::spawn(move || {
                    let result = run_local_admin_sync(
                        &paths,
                        &bundle,
                        &runtime_origin,
                        LocalAdminCommand::Lifecycle,
                        owner_id.as_deref(),
                        None,
                        Some(&json!({ "action": "stop", "preserve_user_stopped": true })),
                        storage_key.as_deref(),
                    );
                    if !matches!(result, Ok(ref value) if value.ok) {
                        append_host_log(Some(&paths), "WARN", &format!("quit node {slug} stop failed"));
                    }
                }));
            }
        }
    }
    for worker in workers { let _ = worker.join(); }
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

fn cache_seed_asset(source: &Path, cached: &Path, expected_sha: &str) -> Result<(), String> {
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

fn create_seed_directory(path: &Path) -> Result<(), String> {
    fs::create_dir_all(path).map_err(|e| format!("Create seed directory {}: {e}", path.display()))
}

fn mark_seed_ready(root: &Path, contents: &[u8]) -> Result<(), String> {
    let path = root.join(".ready");
    fs::write(&path, contents).map_err(|e| format!("Write seed marker {}: {e}", path.display()))
}

pub(crate) fn run_bundle_layout(
    node: &Path, layout: &Path, phase: &str, paths: &[&Path],
) -> io::Result<std::process::Output> {
    let mut cmd = Command::new(node);
    configure_hidden_command(&mut cmd);
    cmd.arg(layout).arg(phase).args(paths).output()
}

pub(crate) enum RuntimeArchive {
    InstallerSeed,
    HotUpdate,
}

impl RuntimeArchive {
    pub(crate) fn install(self, archive: &Path, runtimes_dir: &Path, target: &Path) -> Result<(), String> {
        if target.join(".ready").is_file() {
            return Ok(());
        }
        // A published Windows junction owns this backing directory for the lifetime of the runtime.
        let prefix = match self {
            Self::InstallerSeed => "seed-content-",
            Self::HotUpdate => "ota-rt-",
        };
        let backing = tempfile::Builder::new()
            .prefix(prefix)
            .tempdir_in(runtimes_dir)
            .map_err(|e| match self {
                Self::InstallerSeed => format!("Create runtime directory in {}: {e}", runtimes_dir.display()),
                Self::HotUpdate => e.to_string(),
            })?;
        let stage = backing.path();
        extract_tar_gz(archive, stage)?;
        let node = stage.join(standalone_node_rel_path());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if node.is_file() {
                let _ = fs::set_permissions(&node, fs::Permissions::from_mode(0o755));
            }
        }
        let layout = stage.join("layout.mjs");
        if layout.is_file() {
            let out = run_bundle_layout(&node, &layout, "runtime", &[stage, target])
                .map_err(|e| match self {
                    Self::InstallerSeed => format!("Run {} with {}: {e}", layout.display(), node.display()),
                    Self::HotUpdate => e.to_string(),
                })?;
            if !out.status.success() {
                return Err(format!("runtime layout.mjs failed: {}", String::from_utf8_lossy(&out.stderr)));
            }
        }
        match self {
            Self::InstallerSeed => mark_seed_ready(stage, b"")?,
            Self::HotUpdate => fs::write(stage.join(".ready"), b"").map_err(|e| e.to_string())?,
        }
        if !target.join(".ready").is_file() {
            #[cfg(windows)]
            {
                publish_seed_runtime(stage, target)?;
                let _ = backing.keep();
            }
            #[cfg(not(windows))]
            publish_seed_directory(stage, target)?;
        }
        Ok(())
    }
}

pub(crate) fn publish_seed_directory(stage: &Path, target: &Path) -> Result<(), String> {
    crate::file_io::rename_with_retry(stage, target).map_err(|e| {
        format!("Rename seed directory {} to {}: {e}", stage.display(), target.display())
    })
}

#[cfg(windows)]
pub(crate) fn publish_seed_runtime(stage: &Path, target: &Path) -> Result<(), String> {
    // Move only a junction into the content-addressed slot. Open files in the
    // backing directory (including the Node used for layout) can stay open.
    let link = stage.with_added_extension("junction");
    let node = stage.join(standalone_node_rel_path());
    let mut cmd = Command::new(&node);
    configure_hidden_command(&mut cmd);
    let output = cmd
        .args(["-e", "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')", "--"])
        .arg(stage)
        .arg(&link)
        .output()
        .map_err(|e| format!("Run {} to create runtime junction {}: {e}", node.display(), link.display()))?;
    if !output.status.success() {
        return Err(format!("Create runtime junction {} to {}: {}",
            link.display(), stage.display(), String::from_utf8_lossy(&output.stderr)));
    }
    let result = publish_seed_directory(&link, target);
    if result.is_err() {
        let _ = fs::remove_dir(&link);
    }
    result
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

fn ensure_seed_bundle_installed_inner(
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
    if verify_ready_ui_version_root(&final_version_root) {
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
                && paths
                    .desktop_home
                    .join("runtimes")
                    .join(rt_sha)
                    .join(".ready")
                    .is_file();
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
    mark_seed_ready(&version_stage, format!("{target_sha}\n").as_bytes())?;
    let _publication = publish_version(&version_stage, &final_version_root, paths)?;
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

pub(crate) fn extract_tar_gz(archive: &Path, dest: &Path) -> Result<(), String> {
    extract_tar_members(archive, dest, &[])
}

fn extract_tar_members(archive: &Path, dest: &Path, members: &[&str]) -> Result<(), String> {
    let tar_bin = if cfg!(target_os = "windows") {
        PathBuf::from(r"C:\Windows\System32\tar.exe")
    } else {
        PathBuf::from("/usr/bin/tar")
    };
    let program = if tar_bin.is_file() {
        tar_bin
    } else {
        PathBuf::from("tar")
    };
    let mut cmd = Command::new(program);
    configure_hidden_command(&mut cmd);
    let out = cmd
        .arg("-xzf")
        .arg(archive)
        .arg("-C")
        .arg(dest)
        .args(members)
        .output()
        .map_err(|e| format!("Extract {} to {}: {e}", archive.display(), dest.display()))?;
    if !out.status.success() {
        return Err(format!(
            "Extract {} to {}: tar extraction failed: {}",
            archive.display(), dest.display(),
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    Ok(())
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

/// Resolve the active version bundle (UI + Node 24.22.1 + `apps/node/lib/cli.js`) for `im_origin`.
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
    let cached_mac = repo_root
        .join(".cache/desktop-archives/node-v24.22.1-darwin-arm64/bin/node");
    if cached_mac.is_file() {
        return Ok(cached_mac);
    }
    let cached_win = repo_root.join(".cache/desktop-archives/node-v24.22.1-win-x64/node.exe");
    if cached_win.is_file() {
        return Ok(cached_win);
    }
    for candidate in ["/opt/homebrew/bin/node", "/usr/local/bin/node", "node"] {
        let p = PathBuf::from(candidate);
        if p.is_file() || candidate == "node" {
            return Ok(p);
        }
    }
    Err("No Node.js runtime found".to_string())
}

#[derive(Debug)]
pub struct LocalAdminResult {
    pub status: u16,
    pub ok: bool,
    pub body: Value,
}

fn local_admin_runtime_timeout_for_os(subcommand: LocalAdminCommand, is_windows: bool) -> std::time::Duration {
    match subcommand {
        // Connect (up to 45s bindDevice + Gateway cold start), Lifecycle (120s Win / 60s macOS
        // cold start + 15s shutdown grace), and Config (restart + rollback on failure) need a
        // budget exceeding Node's own lifecycle timeout while still bounding wedged subprocesses.
        LocalAdminCommand::Connect | LocalAdminCommand::Lifecycle | LocalAdminCommand::Config => {
            if is_windows {
                std::time::Duration::from_secs(180)
            } else {
                std::time::Duration::from_secs(120)
            }
        }
        _ => std::time::Duration::from_secs(45),
    }
}

/// Invoke `apps/node/lib/cli.js local-admin <subcommand>` using the active managed Node binary.
pub fn run_local_admin_sync(
    paths: &DesktopPaths,
    bundle: &ActiveBundlePaths,
    im_origin: &str,
    subcommand: LocalAdminCommand,
    owner_id: Option<&str>,
    log_query: Option<&str>,
    stdin_payload: Option<&Value>,
    storage_key: Option<&str>,
) -> Result<LocalAdminResult, String> {
    let mut cmd = Command::new(&bundle.node_bin);
    configure_hidden_command(&mut cmd);
    cmd.arg(&bundle.cli_js).arg("local-admin");
    cmd.args(subcommand.argv());
    let empty = json!({});
    let input = stdin_payload.unwrap_or(&empty);
    if !subcommand.valid_input(input) {
        return Err(format!("Invalid local-admin {subcommand:?} request"));
    }
    cmd.arg("--origin").arg(im_origin);
    cmd.env_remove("CREWDEN_LAN_IM_ID");
    let resolved_lan_id = storage_key.and_then(|sk| {
        if let Some(id) = crate::config::lan_id(sk) {
            return Some(id.to_string());
        }
        if sk == crate::config::SOLO_STORAGE_KEY {
            return None;
        }
        fs::read_to_string(paths.host_config_path())
            .ok()
            .and_then(|raw| serde_json::from_str::<crate::config::PersistedHostConfig>(&raw).ok())
            .and_then(|cfg| cfg.lan_id_for_key(sk).map(str::to_string))
    });
    if let Some(id) = resolved_lan_id.as_deref() {
        cmd.arg("--config").arg(paths.connection_config_path(storage_key.unwrap())?);
        cmd.env("CREWDEN_LAN_IM_ID", id);
    } else if storage_key == Some(crate::config::SOLO_STORAGE_KEY) {
        cmd.arg("--config")
            .arg(paths.solo_connection_dir().join("config.yaml"));
    } else if let Some(sk) = storage_key.filter(|sk| *sk != im_origin) {
        cmd.arg("--config").arg(paths.connection_config_path(sk)?);
    } else if let Ok(config) = paths.connection_config_path(im_origin) {
        if !config.starts_with(&paths.nano_install_root) {
            cmd.arg("--config").arg(config);
        }
    }
    if let Some(owner) = owner_id {
        if !owner.is_empty() {
            cmd.arg("--owner-id").arg(owner);
        }
    }
    if let Some(q) = log_query {
        if !q.trim().is_empty() {
            cmd.arg("--log-query").arg(q);
        }
    }
    cmd.env("CREWDEN_DESKTOP_HOME", &paths.desktop_home)
        .env("NANO_INSTALL_ROOT", &paths.nano_install_root)
        .env("CREWDEN_DESKTOP_MANAGED", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Strip inherited parent-shell proxy variables and attach the active Desktop broker descriptor.
    for key in [
        "HTTP_PROXY",
        "http_proxy",
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "NO_PROXY",
        "no_proxy",
        "NODE_USE_ENV_PROXY",
        "CREWDEN_DESKTOP_PROXY_BROKER_URL",
        "CREWDEN_DESKTOP_PROXY_GENERATION",
    ] {
        cmd.env_remove(key);
    }
    if let Ok(raw) = fs::read_to_string(crate::network_proxy::runtime_broker_descriptor_path(paths)) {
        if let Ok(desc) =
            serde_json::from_str::<crate::network_proxy::RuntimeBrokerDescriptor>(&raw)
        {
            if desc.pid == std::process::id() && desc.port > 0 && !desc.token.is_empty() {
                let broker_url = format!("http://crewden:{}@127.0.0.1:{}", desc.token, desc.port);
                let lan_host = resolved_lan_id
                    .as_deref()
                    .and_then(|_| url::Url::parse(im_origin).ok())
                    .and_then(|u| u.host_str().map(str::to_string));
                let no_proxy = match lan_host.as_deref().filter(|h| !h.is_empty()) {
                    Some(h) => format!("{},{h}", crate::network_proxy::MINIMAL_LOOPBACK_NO_PROXY),
                    None => crate::network_proxy::MINIMAL_LOOPBACK_NO_PROXY.to_string(),
                };
                cmd.env("CREWDEN_DESKTOP_PROXY_BROKER_URL", &broker_url)
                    .env("CREWDEN_DESKTOP_PROXY_GENERATION", &desc.generation)
                    .env("NODE_USE_ENV_PROXY", "1")
                    .env("HTTP_PROXY", &broker_url)
                    .env("http_proxy", &broker_url)
                    .env("HTTPS_PROXY", &broker_url)
                    .env("https_proxy", &broker_url)
                    .env("ALL_PROXY", &broker_url)
                    .env("all_proxy", &broker_url)
                    .env("NO_PROXY", &no_proxy)
                    .env("no_proxy", &no_proxy);
            }
        }
    }
    if let Some(ref test_auto) = paths.test_autostart_dir {
        cmd.env("NANO_TEST_AUTOSTART_DIR", test_auto);
    } else {
        cmd.env_remove("NANO_TEST_AUTOSTART_DIR");
    }
    if let Ok(loopback_http) = std::env::var("NANO_ALLOW_LOOPBACK_UPDATE_HTTP") {
        cmd.env("NANO_ALLOW_LOOPBACK_UPDATE_HTTP", loopback_http);
    }
    if let Ok(loopback_origin) = std::env::var("NANO_LOOPBACK_RELEASE_ORIGIN") {
        cmd.env("NANO_LOOPBACK_RELEASE_ORIGIN", loopback_origin);
    }

    cmd.env("CREWDEN_DESKTOP_EXIT_FILE", crate::quit::marker(paths));
    cmd.env_remove("CREWDEN_DESKTOP_EXIT_DEADLINE_MS");
    let quit = crate::quit::started();
    if let Some(start) = quit {
        if subcommand != LocalAdminCommand::Lifecycle || input["action"] != "stop"
            || input["preserve_user_stopped"] != true {
            return Err("Desktop is quitting".into());
        }
        let left = std::time::Duration::from_secs(7).saturating_sub(start.elapsed());
        if left.is_zero() { return Err("Desktop stop deadline expired".into()); }
        let end = (SystemTime::now() + left).duration_since(UNIX_EPOCH).unwrap_or_default();
        cmd.env("CREWDEN_DESKTOP_EXIT_DEADLINE_MS", end.as_millis().to_string());
    }
    let runtime_timeout = local_admin_runtime_timeout_for_os(subcommand, cfg!(windows));
    let output = crate::quit::run(&mut cmd, input, quit.is_some(), runtime_timeout)
        .map_err(|e| format!("Failed waiting for local-admin: {}", e))?;
    let stdout_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr_str = String::from_utf8_lossy(&output.stderr).trim().to_string();

    if let Some(last_line) = stdout_str.lines().rev().find(|l| l.trim_start().starts_with('{')) {
        if let Ok(parsed) = serde_json::from_str::<Value>(last_line) {
            let ok = parsed["ok"] == true;
            let valid = if ok {
                output.status.success() && crate::generated_desktop_local::valid_admin_success(&parsed)
                    && subcommand.valid_output(&parsed["data"])
            } else {
                output.status.code() == Some(2) && crate::generated_desktop_local::valid_admin_failure(&parsed)
            };
            if !valid { return Err(format!("Invalid local-admin {subcommand:?} response")); }
            let status = parsed["status"].as_u64().unwrap() as u16;
            if ok {
                let mut body = parsed["data"].clone();
                if matches!(subcommand, LocalAdminCommand::Inspect | LocalAdminCommand::Supervise) && matches!(body["ownership"].as_str(), Some("managed_online" | "managed_stopped")) {
                    let task = body.as_object_mut().and_then(|obj| obj.remove("scheduled_at_login"));
                    let enabled = task.as_ref().and_then(Value::as_bool) == Some(true)
                        || (body["autostart"] == true && crate::autostart::get_desktop_login_autostart(paths));
                    body["autostart"] = json!(enabled);
                }
                return Ok(LocalAdminResult { status, ok: true, body });
            }
            let message = parsed["message"]
                .as_str()
                .unwrap_or("Local node operation failed")
                .to_string();
            let code = parsed["error_code"].as_str().unwrap_or("local_admin_error");
            let mut body = json!({
                "code": code,
                "detail": message,
            });
            if let Some(config_path) = parsed["config_path"].as_str().filter(|s| !s.is_empty()) {
                body["config_path"] = json!(config_path);
            }
            return Ok(LocalAdminResult {
                status,
                ok: false,
                body,
            });
        }
    }

    Err(if !stderr_str.is_empty() {
        stderr_str
    } else {
        format!("local-admin exited with status {}", output.status)
    })
}

/// Strip Win32 verbatim prefixes (`\\?\C:\...` -> `C:\...`, `\\?\UNC\server\share` -> `\\server\share`)
/// so shell APIs, `.NET Framework 4.0` hosts, and UI payloads receive standard paths.
pub(crate) fn strip_windows_verbatim_prefix(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        if rest.len() > 4
            && rest
                .as_bytes()
                .get(..4)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"UNC\\"))
        {
            return format!(r"\\{}", &rest[4..]);
        }
        if rest.as_bytes().get(1) == Some(&b':')
            && rest.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
            && matches!(rest.as_bytes().get(2), None | Some(b'\\' | b'/'))
        {
            return rest.to_string();
        }
    }
    raw.to_string()
}

pub(crate) fn normalize_windows_verbatim_path(path: PathBuf) -> PathBuf {
    let raw = path.to_string_lossy();
    if raw.starts_with(r"\\?\") {
        let stripped = strip_windows_verbatim_prefix(&raw);
        if stripped != raw.as_ref() {
            return PathBuf::from(stripped);
        }
    }
    path
}

#[cfg(target_os = "windows")]
fn open_or_reveal_windows_path(resolved_path: &Path, reveal: bool) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::{w, HSTRING, PCWSTR},
        Win32::{
            System::SystemInformation::GetWindowsDirectoryW,
            UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        },
    };

    if !reveal {
        let target = HSTRING::from(resolved_path.as_os_str());
        let instance = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                &target,
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (instance.0 as isize) <= 32 {
            return Err(format!(
                "ShellExecuteW failed to open {} (code {})",
                resolved_path.display(),
                instance.0 as isize
            ));
        }
        return Ok(());
    }

    // SHOpenFolderAndSelectItems natively handles spaces, commas, and UNC shares without
    // explorer.exe command-line comma splitting. Run on a short-lived STA thread so COM
    // apartment initialization never conflicts with MTA worker threads.
    let wide: Vec<u16> = resolved_path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let sh_ok = std::thread::spawn(move || -> bool {
        #[link(name = "ole32.dll", kind = "raw-dylib", modifiers = "+verbatim")]
        extern "system" {
            fn CoInitializeEx(pv_reserved: *const core::ffi::c_void, dw_coinit: u32) -> i32;
            fn CoUninitialize();
        }
        #[link(name = "shell32.dll", kind = "raw-dylib", modifiers = "+verbatim")]
        extern "system" {
            fn ILCreateFromPathW(psz_path: *const u16) -> *mut core::ffi::c_void;
            fn ILFree(pidl: *mut core::ffi::c_void);
            fn SHOpenFolderAndSelectItems(
                pidl_folder: *const core::ffi::c_void,
                cidl: u32,
                apidl: *const *const core::ffi::c_void,
                dw_flags: u32,
            ) -> i32;
        }
        const COINIT_APARTMENTTHREADED: u32 = 0x2;
        const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
        unsafe {
            let hr_init = CoInitializeEx(
                std::ptr::null(),
                COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
            );
            if hr_init < 0 {
                return false;
            }
            let pidl = ILCreateFromPathW(wide.as_ptr());
            let opened = if !pidl.is_null() {
                let hr = SHOpenFolderAndSelectItems(pidl, 0, std::ptr::null(), 0);
                ILFree(pidl);
                hr >= 0
            } else {
                false
            };
            CoUninitialize();
            opened
        }
    })
    .join()
    .unwrap_or(false);

    if sh_ok {
        return Ok(());
    }

    // Fallback for root drives (e.g. `C:\`) where no parent item PIDL can be selected.
    let mut win_dir = [0u16; 260];
    let len = unsafe { GetWindowsDirectoryW(Some(&mut win_dir)) } as usize;
    if len == 0 || len >= win_dir.len() {
        return Err("Unable to resolve Windows directory for Explorer".to_string());
    }
    let explorer = HSTRING::from(format!(
        "{}\\explorer.exe",
        String::from_utf16_lossy(&win_dir[..len])
    ));
    let params = HSTRING::from(format!("/select,\"{}\"", resolved_path.display()));
    let instance = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &explorer,
            &params,
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if (instance.0 as isize) <= 32 {
        return Err(format!(
            "Explorer failed to reveal {} (code {})",
            resolved_path.display(),
            instance.0 as isize
        ));
    }
    Ok(())
}

/// Safely open or reveal a verified local path in Finder / Explorer without shell interpolation.
pub fn open_or_reveal_workspace_path(
    paths: &DesktopPaths,
    resolved_path: &Path,
    reveal: bool,
) -> Result<(), String> {
    let normalized_buf = normalize_windows_verbatim_path(resolved_path.to_path_buf());
    let resolved_path = normalized_buf.as_path();
    append_private_jsonl(
        &paths.open_actions_log_path(),
        &json!({
            "action": if reveal { "reveal" } else { "open" },
            "path": resolved_path.to_string_lossy(),
        }),
    );
    if std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() == Ok("1") {
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("/usr/bin/open");
        if reveal {
            cmd.arg("-R");
        }
        cmd.arg(resolved_path);
        cmd.status().map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        return open_or_reveal_windows_path(resolved_path, reveal);
    }

    #[allow(unreachable_code)]
    Ok(())
}

/// Safely open an external `http(s)://` link in the OS default browser with zero IM credentials.
pub fn open_external_url(paths: &DesktopPaths, raw_url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(raw_url.trim()).map_err(|_| "Invalid external URL".to_string())?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Only http:// and https:// URLs may be opened externally".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.host_str().is_none() {
        return Err("External URL must include a valid host without embedded credentials".to_string());
    }
    let clean = parsed.as_str().to_string();
    append_private_jsonl(
        &paths.open_actions_log_path(),
        &json!({
            "action": "external_url",
            "url": &clean,
        }),
    );
    if std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() == Ok("1") {
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("/usr/bin/open")
            .arg(&clean)
            .status()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use windows::{
            core::{w, HSTRING, PCWSTR},
            Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        };
        let target = HSTRING::from(clean.as_str());
        let instance = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                &target,
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (instance.0 as isize) <= 32 {
            return Err(format!(
                "Failed to open external URL in default browser (code {})",
                instance.0 as isize
            ));
        }
        return Ok(());
    }

    #[allow(unreachable_code)]
    Ok(())
}

const BLOCKED_EXTERNAL_APP_SCHEMES: &[&str] = &[
    "http",
    "https",
    "file",
    "javascript",
    "data",
    "blob",
    "vbscript",
    "about",
    "chrome",
    "edge",
    "tauri",
    "asset",
    "ms-msdt",
    "search-ms",
    "smb",
    "ftp",
];

/// Open a user-confirmed external app protocol URL (e.g. `mailto:`, `tel:`, `slack:`) via the OS handler.
/// Strictly blocks dangerous internal/script/file schemes and logs every invocation.
pub fn open_external_scheme_url(paths: &DesktopPaths, raw_url: &str) -> Result<(), String> {
    let trimmed = raw_url.trim();
    let parsed = url::Url::parse(trimmed).map_err(|_| "Invalid external protocol URL".to_string())?;
    let scheme = parsed.scheme().to_ascii_lowercase();
    if scheme.is_empty() || BLOCKED_EXTERNAL_APP_SCHEMES.contains(&scheme.as_str()) {
        return Err(format!("Unsupported or blocked external protocol: {scheme}:"));
    }
    let clean = parsed.as_str().to_string();
    append_private_jsonl(
        &paths.open_actions_log_path(),
        &json!({
            "action": "external_scheme",
            "scheme": &scheme,
            "url": &clean,
        }),
    );
    if std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() == Ok("1") {
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("/usr/bin/open")
            .arg(&clean)
            .status()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use windows::{
            core::{w, HSTRING, PCWSTR},
            Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        };
        let target = HSTRING::from(clean.as_str());
        let instance = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                &target,
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (instance.0 as isize) <= 32 {
            return Err(format!(
                "Failed to open external protocol URL (code {})",
                instance.0 as isize
            ));
        }
        return Ok(());
    }

    #[allow(unreachable_code)]
    Ok(())
}

#[cfg(target_os = "windows")]
fn start_windows_upgrade(installer: &Path, desktop: &Path) -> Result<std::process::Child, String> {
    use std::io::{BufRead, BufReader};

    // Setup closes this host during overwrite. A sibling of Setup can wait for its
    // exit code and reopen the installed executable in the original user context.
    let system_root = std::env::var_os("SystemRoot").ok_or("Missing Windows system directory")?;
    let mut cmd = Command::new(
        PathBuf::from(system_root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"),
    );
    configure_hidden_command(&mut cmd);
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        r#"
$ErrorActionPreference = 'Stop'
$setup = [System.Diagnostics.Process]::Start($env:CREWDEN_UPGRADE_INSTALLER, '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NORESTARTAPPLICATIONS')
[Console]::Out.WriteLine('started')
$setup.WaitForExit()
if ($setup.ExitCode -eq 0) { Start-Process -FilePath $env:CREWDEN_UPGRADE_DESKTOP }
exit $setup.ExitCode
"#,
    ])
    .env("CREWDEN_UPGRADE_INSTALLER", installer)
    .env("CREWDEN_UPGRADE_DESKTOP", desktop)
    .stdin(Stdio::null())
    .stdout(Stdio::piped());
    let mut helper = cmd
        .spawn()
        .map_err(|e| format!("Failed to start upgrade: {e}"))?;
    let mut ack = String::new();
    BufReader::new(helper.stdout.take().expect("piped helper stdout"))
        .read_line(&mut ack)
        .map_err(|e| format!("Failed to confirm installer launch: {e}"))?;
    if ack.trim_end() != "started" {
        return Err("Windows could not open the verified installer".to_string());
    }
    Ok(helper)
}

/// Re-verify SHA-256 of a downloaded Desktop platform installer (`.dmg` or `.exe`) before opening it.
pub(crate) fn verify_downloaded_installer(
    paths: &DesktopPaths,
    installer_path: &Path,
    expected_sha256: &str,
) -> Result<(), String> {
    if !installer_path.is_file() {
        return Err("Installer file does not exist".to_string());
    }
    let actual_sha = file_sha256(installer_path)
        .map_err(|e| format!("Failed to read installer {}: {e}", installer_path.display()))?;
    if actual_sha != expected_sha256 {
        return Err("Installer integrity check failed".to_string());
    }
    append_private_jsonl(
        &paths.open_actions_log_path(),
        &json!({
            "action": "launch_installer",
            "path": installer_path.to_string_lossy(),
            "sha256": expected_sha256,
        }),
    );
    Ok(())
}

pub(crate) fn launch_platform_installer(installer_path: &Path) -> Result<Option<std::process::Child>, String> {
    if std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() == Ok("1") {
        return Ok(None);
    }

    #[cfg(target_os = "macos")]
    {
        let status = Command::new("/usr/bin/open")
            .arg(installer_path)
            .status()
            .map_err(|e| format!("Failed to open disk image: {e}"))?;
        if !status.success() { return Err("Could not open installer".into()); }
        return Ok(None);
    }

    #[cfg(target_os = "windows")]
    {
        let desktop = std::env::current_exe().map_err(|e| e.to_string())?;
        return start_windows_upgrade(installer_path, &desktop).map(Some);
    }

    #[allow(unreachable_code)]
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_upgrade_reopens_desktop_only_after_successful_setup() {
        use std::time::{Duration, Instant};

        let dir = tempdir().unwrap();
        let setup = dir.path().join("Test Setup.cmd");
        let desktop = dir.path().join("Test Desktop.cmd");
        let reopened = dir.path().join("reopened");
        fs::write(&desktop, "@echo off\r\necho opened>\"%~dp0reopened\"\r\n").unwrap();

        for exit_code in [2, 4, 0] {
            fs::write(&setup, format!("@if not \"%*\"==\"/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NORESTARTAPPLICATIONS\" exit /b 99\r\n@exit /b {exit_code}\r\n")).unwrap();
            // A cancelled or failed setup must never try to start a desktop, even
            // if the installed path is missing after an interrupted overwrite.
            let missing = dir.path().join("missing desktop.exe");
            let target = if exit_code == 0 { &desktop } else { &missing };
            let mut helper = start_windows_upgrade(&setup, target).unwrap();
            assert_eq!(helper.wait().unwrap().code(), Some(exit_code));
        }
        let deadline = Instant::now() + Duration::from_secs(10);
        while !reopened.is_file() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(
            reopened.is_file(),
            "successful update did not reopen the desktop"
        );
        fs::remove_file(&setup).unwrap();
        assert!(start_windows_upgrade(&setup, &desktop).is_err());
    }

    #[test]
    fn advances_active_pointers_on_new_installer_seed_while_preserving_ota_updates_and_clearing_stale_defaults() {
        use crate::config::DesktopCliOptions;
        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        let origin = "https://im.crewden.work";

        // 1. Seed v1 with private defaults -> sync copies desktop-defaults.json; official seed without it removes it.
        let seed_v1 = tmp.path().join("seed-v1");
        fs::create_dir_all(&seed_v1).unwrap();
        fs::write(
            seed_v1.join("desktop-defaults.json"),
            r#"{"default_im_origin":"http://10.0.0.8:8011","allow_private_http_release_base":true}"#,
        )
        .unwrap();
        sync_seed_desktop_defaults(&paths, Some(&seed_v1));
        assert!(paths.desktop_defaults_path().is_file());

        let seed_official = tmp.path().join("seed-official");
        fs::create_dir_all(&seed_official).unwrap();
        // An official statistics policy replaces the private IM and updater settings.
        let receiver = "https://stats.example.test/im/v1/usage/ingest";
        let defaults = seed_official.join("desktop-defaults.json");
        let policy = json!({
            "usage_receiver_url": receiver, "usage_channel": "official",
            "usage_allow_private_http": false, "usage_write_token": "candidate-only"
        });
        fs::write(&defaults, policy.to_string()).unwrap();
        sync_seed_desktop_defaults(&paths, Some(&seed_official));
        assert_eq!(
            crate::config::resolve_usage_distribution(&paths, None),
            Some((receiver.into(), "official".into(), false, "candidate-only".into()))
        );
        let trust = crate::updater::load_trusted_release_config(&paths, None);
        assert!(!trust.allow_private_http);
        assert!(!trust.trusted_bases.iter().any(|url| url == receiver));

        fs::remove_file(defaults).unwrap();
        sync_seed_desktop_defaults(&paths, Some(&seed_official));
        assert!(!paths.desktop_defaults_path().exists());

        // 2. Prepare ready versions sha_v1, sha_ota, sha_v2
        let make_ready_version = |sha: &str| {
            let root = paths.desktop_home.join("versions").join(sha);
            let node_path = root.join(node_rel_path());
            fs::create_dir_all(node_path.parent().unwrap()).unwrap();
            fs::create_dir_all(root.join("ui/frontend")).unwrap();
            fs::write(root.join("ui/frontend/index.html"), b"ui").unwrap();
            fs::write(&node_path, b"node").unwrap();
            fs::write(root.join(".ready"), format!("{}\n", sha)).unwrap();
            root
        };
        let sha_v1 = "a".repeat(64);
        let sha_v2 = "b".repeat(64);
        let root_v1 = make_ready_version(&sha_v1);
        let root_ota = make_ready_version("sha_ota");
        let root_v2 = make_ready_version(&sha_v2);

        // Initial seed v1 reconciled and connection bound
        let manifest_name = seed_manifest_filename();
        fs::write(
            seed_official.join(manifest_name),
            json!({ "package": "pkg.json", "version": "1.0.0", "sha256": sha_v1 }).to_string(),
        )
        .unwrap();
        reconcile_ready_seed_bundle(&paths, Some(&seed_official)).unwrap();

        let active_path = paths.desktop_active_path(origin).unwrap();
        write_private_json(
            &active_path,
            &json!({
                "managed_by": "crewden-desktop",
                "sha256": sha_v1,
                "version": "1.0.0",
                "version_root": root_v1.to_string_lossy(),
                "ui_root": root_v1.join("ui").to_string_lossy(),
                "user_stopped": true,
            }),
        )
        .unwrap();

        // Simulate OTA update moving `.desktop-active.json` to `sha_ota` while installer `seed-archives` is still `sha_v1`
        write_private_json(
            &active_path,
            &json!({
                "managed_by": "crewden-desktop",
                "sha256": "sha_ota",
                "version": "1.0.5",
                "version_root": root_ota.to_string_lossy(),
                "ui_root": root_ota.join("ui").to_string_lossy(),
                "user_stopped": true,
            }),
        )
        .unwrap();
        reconcile_ready_seed_bundle(&paths, Some(&seed_official)).unwrap();
        let resolved_ota = resolve_active_bundle(&paths, origin, None).unwrap();
        assert_eq!(resolved_ota.version, "1.0.5");
        assert_eq!(resolved_ota.sha256.as_deref(), Some("sha_ota"));

        // Now simulate over-installing new installer v2.0.0 (`sha_v2`) -> `.desktop-active.json` advances to `sha_v2` & keeps `user_stopped: true`!
        fs::write(
            seed_official.join(manifest_name),
            json!({ "package": "pkg.json", "version": "2.0.0", "sha256": sha_v2 }).to_string(),
        )
        .unwrap();
        reconcile_ready_seed_bundle(&paths, Some(&seed_official)).unwrap();
        let resolved_v2 = resolve_active_bundle(&paths, origin, None).unwrap();
        assert_eq!(resolved_v2.version, "2.0.0");
        assert_eq!(resolved_v2.sha256.as_deref(), Some(sha_v2.as_str()));
        assert_eq!(resolved_v2.version_root, root_v2);
        let updated_ptr: Value =
            serde_json::from_str(&fs::read_to_string(&active_path).unwrap()).unwrap();
        assert_eq!(updated_ptr["user_stopped"], json!(true));
    }

    #[test]
    fn stops_logged_out_managed_nodes_by_scanning_connection_config_yaml() {
        use crate::config::DesktopCliOptions;
        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().join("iso")),
            ..Default::default()
        })
        .unwrap();

        let fake_repo = tmp.path().join("fake-repo");
        fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
        let trace_path = tmp.path().join("stop-trace.jsonl");
        let cli_script = format!(
            r#"const fs = require('node:fs');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {{
  fs.appendFileSync({trace:?}, JSON.stringify({{ argv: process.argv.slice(2), stdin: JSON.parse(raw || '{{}}') }}) + '\n');
  process.stdout.write(JSON.stringify({{ ok: true, status: 200, data: {{ ok: true, autostart: true, running: false, active_tasks: 0 }} }}) + '\n');
}});
"#,
            trace = trace_path.to_string_lossy()
        );
        fs::write(fake_repo.join("apps/node/lib/cli.js"), cli_script).unwrap();

        let remote_origin = "https://team-logged-out.example.com";
        let conn_dir = paths.connection_dir(remote_origin).unwrap();
        fs::create_dir_all(&conn_dir).unwrap();
        write_private_json(
            &conn_dir.join(".desktop-active.json"),
            &json!({ "managed_by": "crewden-desktop" }),
        )
        .unwrap();
        fs::write(
            conn_dir.join("config.yaml"),
            "node:\n  node_id: node-team-1\n  user_id: user-logged-out-99\nim_service:\n  url: https://team-logged-out.example.com\n",
        )
        .unwrap();

        // Notice `sessions.json` is empty (user logged out first)!
        let lock = std::sync::Mutex::new(());
        assert!(stop_managed_node_for_storage_key(
            &paths,
            Some(&fake_repo),
            &lock,
            remote_origin,
            None,
            None,
        ));
        stop_all_managed_local_nodes(&paths, Some(&fake_repo));

        let lines: Vec<Value> = fs::read_to_string(&trace_path)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 2);
        for entry in lines {
            let argv: Vec<String> = serde_json::from_value(entry["argv"].clone()).unwrap();
            assert!(argv.windows(2).any(|w| w == ["--origin", remote_origin]));
            assert!(
                argv.windows(2)
                    .any(|w| w == ["--owner-id", "user-logged-out-99"])
            );
            assert_eq!(entry["stdin"]["action"], "stop");
            assert_eq!(entry["stdin"]["preserve_user_stopped"], true);
        }
    }

    #[test]
    fn strips_windows_verbatim_drive_and_unc_prefixes_while_preserving_standard_paths() {
        use crate::config::DesktopCliOptions;
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\C:\Users\Alice Smith\Q1,Q2\report.md"),
            r"C:\Users\Alice Smith\Q1,Q2\report.md"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\d:\workspace\file.txt"),
            r"d:\workspace\file.txt"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\UNC\fileserver\share\Q1,Q2\report.md"),
            r"\\fileserver\share\Q1,Q2\report.md"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\unc\srv\share\doc.md"),
            r"\\srv\share\doc.md"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(
                r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\data"
            ),
            r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\data"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\D:\软件\Crewden\Q1,Q2\report.md"),
            r"D:\软件\Crewden\Q1,Q2\report.md"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\UNC\文件服\共享\Q1,Q2\report.md"),
            r"\\文件服\共享\Q1,Q2\report.md"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\中文目录\report.md"),
            r"\\?\中文目录\report.md"
        );
        assert_eq!(strip_windows_verbatim_prefix(r"\\?\UNC\"), r"\\?\UNC\");
        assert_eq!(
            strip_windows_verbatim_prefix("/Users/alice/workspace/report.md"),
            "/Users/alice/workspace/report.md"
        );
        assert_eq!(
            normalize_windows_verbatim_path(PathBuf::from(r"\\?\C:\Crewden\repo")),
            PathBuf::from(r"C:\Crewden\repo")
        );

        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().join("iso")),
            ..Default::default()
        })
        .unwrap();
        let dev_repo = tmp.path().join("dev-repo");
        fs::create_dir_all(dev_repo.join(".cache/desktop-archives/node-v24.22.1-win-x64")).unwrap();
        fs::write(
            dev_repo.join(".cache/desktop-archives/node-v24.22.1-win-x64/node.exe"),
            b"node",
        )
        .unwrap();
        let bundle = resolve_active_bundle(&paths, "https://im.example.com", Some(&dev_repo)).unwrap();
        assert!(
            !bundle.version_root.to_string_lossy().starts_with(r"\\?\"),
            "resolve_dev_bundle must never leak Windows verbatim prefixes into version_root: {}",
            bundle.version_root.display()
        );
    }

    #[test]
    fn prepare_installer_seed_clears_stale_pending_updates_and_advertised_manifest() {
        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
            isolated_root: Some(tmp.path().join("iso")),
            ..Default::default()
        })
        .unwrap();

        let seed_sha = "a".repeat(64);
        let old_ota_sha = "b".repeat(64);
        let seed_root = paths.desktop_home.join("versions").join(&seed_sha);
        fs::create_dir_all(seed_root.join(node_rel_path()).parent().unwrap()).unwrap();
        fs::write(seed_root.join(node_rel_path()), b"node").unwrap();
        fs::create_dir_all(seed_root.join("ui/frontend")).unwrap();
        fs::write(seed_root.join("ui/frontend/index.html"), b"ui").unwrap();
        fs::write(seed_root.join(".ready"), format!("{seed_sha}\n")).unwrap();

        // Seed marker already matches the installer's seed SHA (e.g. reinstall / repair flow).
        write_private_json(
            &paths.seed_marker_path(),
            &SeedMarker {
                version: "1.5.0".to_string(),
                sha256: seed_sha.clone(),
                runtime_sha256: "c".repeat(64),
                version_root: seed_root.to_string_lossy().to_string(),
            },
        )
        .unwrap();

        // Plant stale advertised manifest, stale `.desktop-switch.json`, and stale UI/node pointers.
        let offers_dir = paths.desktop_home.join("update-offers");
        fs::create_dir_all(&offers_dir).unwrap();
        let stale_offer = offers_dir.join(sha256_hex(b"https://im.crewden.work"));
        fs::write(&stale_offer, br#"{"version":"1.4.0","sha256":"bbbb"}"#).unwrap();

        let conn_dir = paths.connection_dir("https://im.crewden.work").unwrap();
        fs::create_dir_all(&conn_dir).unwrap();
        let stale_switch = conn_dir.join(".desktop-switch.json");
        fs::write(&stale_switch, br#"{"target_sha256":"bbbb"}"#).unwrap();
        write_private_json(
            &conn_dir.join(".desktop-active.json"),
            &json!({
                "managed_by": "crewden-desktop",
                "version": "1.4.0",
                "sha256": old_ota_sha,
                "version_root": paths.desktop_home.join("versions").join(&old_ota_sha).to_string_lossy(),
            }),
        )
        .unwrap();

        let mut ui_active = DesktopUiActiveFile::default();
        ui_active.origins.insert(
            "https://im.crewden.work".to_string(),
            DesktopUiOriginPointer {
                version: "1.4.0".to_string(),
                sha256: old_ota_sha.clone(),
                version_root: paths.desktop_home.join("versions").join(&old_ota_sha).to_string_lossy().to_string(),
                updated_at_epoch: 1,
            },
        );
        ui_active.previous_ui.insert(
            "https://im.crewden.work".to_string(),
            DesktopUiOriginPointer {
                version: "1.3.0".to_string(),
                sha256: "d".repeat(64),
                version_root: paths.desktop_home.join("versions").join("d".repeat(64)).to_string_lossy().to_string(),
                updated_at_epoch: 1,
            },
        );
        ui_active.rollback_blocked.insert("https://im.crewden.work".to_string(), old_ota_sha.clone());
        ui_active.deferred_auto.insert("https://im.crewden.work".to_string(), old_ota_sha.clone());
        ui_active.just_updated.insert("https://im.crewden.work".to_string(), "1.4.0".to_string());
        write_private_json(&paths.desktop_ui_active_path(), &ui_active).unwrap();

        let seed_dir = tmp.path().join("seed-archives");
        fs::create_dir_all(&seed_dir).unwrap();
        write_private_json(
            &seed_dir.join(seed_manifest_filename()),
            &json!({
                "version": "1.5.0",
                "sha256": seed_sha,
                "package": "desktop.json",
            }),
        )
        .unwrap();

        prepare_installer_seed(&paths, Some(&seed_dir)).unwrap();

        assert!(!stale_offer.exists(), "fresh installer must clear cached advertised_manifest offers");
        assert!(!stale_switch.exists(), "fresh installer must clear stale .desktop-switch.json");

        let refreshed_ui: DesktopUiActiveFile =
            serde_json::from_str(&fs::read_to_string(paths.desktop_ui_active_path()).unwrap()).unwrap();
        assert_eq!(refreshed_ui.origins["https://im.crewden.work"].sha256, seed_sha);
        assert_eq!(refreshed_ui.origins["https://im.crewden.work"].version, "1.5.0");
        assert!(refreshed_ui.previous_ui.is_empty());
        assert!(refreshed_ui.rollback_blocked.is_empty());
        assert!(refreshed_ui.deferred_auto.is_empty());
        assert!(refreshed_ui.just_updated.is_empty());

        let refreshed_node: Value =
            serde_json::from_str(&fs::read_to_string(conn_dir.join(".desktop-active.json")).unwrap()).unwrap();
        assert_eq!(refreshed_node["sha256"], json!(seed_sha));
        assert_eq!(refreshed_node["version"], json!("1.5.0"));
    }

    #[test]
    fn local_admin_runtime_timeout_covers_gateway_cold_start_and_bounds_fast_commands() {
        assert_eq!(
            local_admin_runtime_timeout_for_os(LocalAdminCommand::Inspect, true),
            std::time::Duration::from_secs(45)
        );
        assert_eq!(
            local_admin_runtime_timeout_for_os(LocalAdminCommand::Supervise, false),
            std::time::Duration::from_secs(45)
        );
        assert_eq!(
            local_admin_runtime_timeout_for_os(LocalAdminCommand::Lifecycle, true),
            std::time::Duration::from_secs(180)
        );
        assert_eq!(
            local_admin_runtime_timeout_for_os(LocalAdminCommand::Connect, true),
            std::time::Duration::from_secs(180)
        );
        assert_eq!(
            local_admin_runtime_timeout_for_os(LocalAdminCommand::Config, false),
            std::time::Duration::from_secs(120)
        );
    }
}

#[cfg(test)]
mod seed_tests;
