use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

mod defaults;
mod origin;
mod paths;
mod workspace;

pub use defaults::{
    resolve_default_im_origin, resolve_preset_default_im_origin, resolve_usage_distribution,
    DesktopDefaultsFile,
};
pub(crate) use origin::parse_notification_link;
pub use origin::{
    classify_deep_link_connect, classify_im_origin, normalize_im_origin, parse_deep_link_origin,
    DeepLinkConnectOutcome, ImOriginSecurity, OFFICIAL_IM_ORIGIN,
};
pub(crate) use paths::strip_windows_verbatim_prefix;
pub use paths::{
    home_dir, local_node_bridge_endpoint, local_node_bridge_endpoint_for_platform, DesktopPaths,
};
pub(crate) use workspace::{is_lan_uuid, lan_id};
pub use workspace::{
    DesktopWorkspaceMode, PendingServerSwitch, PersistedHostConfig, SavedWorkspaceEntry,
    WorkspaceMode, DEFAULT_SOLO_IM_PORT, DEFAULT_SOLO_WORKSPACE_LABEL, SOLO_STORAGE_KEY,
};

#[derive(Debug, Clone, Default)]
pub struct DesktopCliOptions {
    pub isolated_root: Option<PathBuf>,
    pub background: bool,
    pub stop: bool,
    pub headless_host: bool,
    pub prepare_seed: bool,
    pub im_origin: Option<String>,
    pub deep_link_url: Option<String>,
    pub seed_archives_dir: Option<PathBuf>,
    pub dev_repo_root: Option<PathBuf>,
}

impl DesktopCliOptions {
    pub fn parse_from<I, S>(args: I) -> Result<Self, String>
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let mut opts = DesktopCliOptions::default();
        let vec: Vec<String> = args.into_iter().map(Into::into).collect();
        let mut idx = 1;
        while idx < vec.len() {
            let arg = &vec[idx];
            match arg.as_str() {
                "--isolated-root" => {
                    idx += 1;
                    let val = vec
                        .get(idx)
                        .ok_or_else(|| "--isolated-root requires a directory path".to_string())?;
                    opts.isolated_root = Some(PathBuf::from(val));
                }
                "--background" => {
                    opts.background = true;
                }
                "--stop" => {
                    opts.stop = true;
                }
                "--prepare-seed" => opts.prepare_seed = true,
                "--headless-host" => {
                    opts.headless_host = true;
                }
                "--im-origin" => {
                    idx += 1;
                    let val = vec
                        .get(idx)
                        .ok_or_else(|| "--im-origin requires an HTTP(S) URL".to_string())?;
                    opts.im_origin = Some(normalize_im_origin(val)?);
                }
                "--seed-archives-dir" => {
                    idx += 1;
                    let val = vec
                        .get(idx)
                        .ok_or_else(|| "--seed-archives-dir requires a path".to_string())?;
                    opts.seed_archives_dir = Some(PathBuf::from(val));
                }
                "--dev-repo-root" => {
                    idx += 1;
                    let val = vec
                        .get(idx)
                        .ok_or_else(|| "--dev-repo-root requires a path".to_string())?;
                    opts.dev_repo_root = Some(PathBuf::from(val));
                }
                other if other.starts_with("crewden-desktop://") => {
                    opts.deep_link_url = Some(other.to_string());
                }
                _ => {}
            }
            idx += 1;
        }
        Ok(opts)
    }
}

pub fn current_desktop_platform_id() -> &'static str {
    if cfg!(target_os = "windows") {
        "win32-x64"
    } else {
        "darwin-arm64"
    }
}

pub fn random_hex_token(bytes_len: usize) -> String {
    let mut buf = vec![0u8; bytes_len];
    rand::thread_rng().fill_bytes(&mut buf);
    hex_encode(&buf)
}

pub fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

pub fn sha256_hex(input: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input);
    hex_encode(&hasher.finalize())
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostRuntimeStateFile {
    pub pid: u32,
    pub port: u16,
    pub ready: bool,
    #[serde(default = "default_true")]
    pub host_ready: bool,
    #[serde(default = "default_true")]
    pub seed_ready: bool,
    pub im_origin: String,
    pub reload_token: String,
    pub boot_nonce: String,
    #[serde(default)]
    pub workspace_mode: WorkspaceMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solo_startup_state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solo_startup_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredSessionEntry {
    pub user_id: String,
    pub owner_id: String,
    pub username: String,
    pub refresh_token: String,
    pub updated_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached_user: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StoredSessionsFile {
    pub by_origin: HashMap<String, StoredSessionEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdaterPrefsFile {
    #[serde(default = "default_true")]
    pub auto_update: bool,
}

impl Default for UpdaterPrefsFile {
    fn default() -> Self {
        Self { auto_update: true }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DesktopUiOriginPointer {
    pub version: String,
    pub sha256: String,
    pub version_root: String,
    pub updated_at_epoch: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DesktopUiActiveFile {
    #[serde(default)]
    pub origins: HashMap<String, DesktopUiOriginPointer>,
    #[serde(default)]
    pub previous_ui: HashMap<String, DesktopUiOriginPointer>,
    #[serde(default)]
    pub just_updated: HashMap<String, String>,
    #[serde(default)]
    pub rollback_blocked: HashMap<String, String>,
    #[serde(default)]
    pub deferred_auto: HashMap<String, String>,
}

pub fn write_private_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Create directory {}: {e}", parent.display()))?;
    }
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("tmp-{}-{}", std::process::id(), random_hex_token(4)));
    if let Err(e) = fs::write(&tmp, &bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Write {}: {e}", tmp.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    crate::file_io::rename_with_retry(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Rename {} to {}: {e}", tmp.display(), path.display())
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn append_private_jsonl<T: Serialize>(path: &Path, value: &T) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut line) = serde_json::to_vec(value) {
        line.push(b'\n');
        use std::io::Write;
        if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = file.write_all(&line);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
    }
}

pub(crate) const MAX_LOG_BYTES: u64 = 10 * 1024 * 1024;

pub(crate) fn prev_log_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(".prev");
    PathBuf::from(name)
}

/// Rotate `path` to `<path>.prev` when its size reaches `max_bytes`, keeping one backup.
pub(crate) fn rotate_log_if_needed(path: &Path, max_bytes: u64) {
    if max_bytes == 0 {
        return;
    }
    let Ok(meta) = fs::metadata(path) else {
        return;
    };
    if !meta.is_file() || meta.len() < max_bytes {
        return;
    }
    let prev = prev_log_path(path);
    let _ = crate::file_io::remove_file_with_retry(&prev);
    let _ = crate::file_io::rename_with_retry(path, &prev);
}

/// Read up to `max_bytes` from the tail of `path` using `SeekFrom::End`,
/// skipping any leading UTF-8 continuation bytes if the seek lands mid-character.
pub(crate) fn read_file_tail_utf8(path: &Path, max_bytes: usize) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    if max_bytes == 0 {
        return None;
    }
    let mut file = fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len == 0 {
        return None;
    }
    let to_read = usize::try_from(len.min(max_bytes as u64)).ok()?;
    let truncated = len > max_bytes as u64;
    if truncated {
        file.seek(SeekFrom::End(-(to_read as i64))).ok()?;
    }
    let mut buf = Vec::with_capacity(to_read);
    file.take(to_read as u64).read_to_end(&mut buf).ok()?;
    if buf.is_empty() {
        return None;
    }
    let mut start = 0usize;
    if truncated {
        while start < buf.len() && start < 4 && (buf[start] & 0b1100_0000) == 0b1000_0000 {
            start += 1;
        }
    }
    Some(String::from_utf8_lossy(&buf[start..]).into_owned())
}

/// Remove stale atomic-write `*.tmp-*` files left behind by prior crashed Desktop processes.
pub fn cleanup_stale_temp_files(paths: &DesktopPaths) {
    let own_prefix = format!(".tmp-{}-", std::process::id());
    let mut dirs = vec![
        paths.desktop_home.clone(),
        paths.solo_im_data_dir(),
        paths.desktop_home.join("update-offers"),
    ];
    if let Ok(entries) = paths.connection_entries() {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                dirs.push(p);
            }
        }
    }
    for dir in dirs {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name.contains(".tmp-") && !name.contains(&own_prefix) {
                let _ = crate::file_io::remove_file_with_retry(&path);
            }
        }
    }
}

pub fn append_host_log(paths: Option<&DesktopPaths>, level: &str, message: &str) -> PathBuf {
    static LOG_LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    let target = paths
        .map(|p| p.host_log_path())
        .unwrap_or_else(|| std::env::temp_dir().join("crewden-desktop-host.log"));
    if let Some(parent) = target.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let line = format!(
        "[{}] [{}] [pid={}] {}\n",
        ts,
        level,
        std::process::id(),
        message.replace('\n', " ")
    );
    use std::io::Write;
    let _guard = LOG_LOCK.get_or_init(|| std::sync::Mutex::new(())).lock();
    rotate_log_if_needed(&target, MAX_LOG_BYTES);
    if let Ok(mut file) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&target)
    {
        let _ = file.write_all(line.as_bytes());
    }
    target
}

/// Show a native OS alert dialog when `windows_subsystem = "windows"` hides stderr on fatal startup errors.
pub fn show_fatal_startup_dialog(message: &str, log_path: &Path) {
    let full_msg = format!(
        "Crewden Desktop 启动失败：{}\n\n诊断日志已写入：\n{}",
        message,
        log_path.display()
    );
    show_error_dialog(&full_msg);
}

/// Show a native OS alert dialog on a detached helper thread so main-thread window/tray callbacks never deadlock.
pub fn show_fatal_startup_dialog_async(message: String, log_path: PathBuf) {
    std::thread::spawn(move || {
        show_fatal_startup_dialog(&message, &log_path);
    });
}

pub(crate) fn show_error_dialog(full_msg: &str) {
    if std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() == Ok("1") {
        return;
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("powershell.exe")
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show($env:CREWDEN_FATAL_MSG, 'Crewden Desktop', 'OK', 'Error') | Out-Null",
            ])
            .env("CREWDEN_FATAL_MSG", &full_msg)
            .status();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("/usr/bin/osascript")
            .args([
                "-e",
                "on run argv",
                "-e",
                "display alert \"Crewden Desktop\" message (item 1 of argv) as critical",
                "-e",
                "end run",
                "--",
                &full_msg,
            ])
            .status();
    }
}

/// Non-blocking OS-exclusive single-instance lock (`flock(LOCK_EX|LOCK_NB)` on Unix, `share_mode(0)` on Windows).
pub struct InstanceLock {
    _file: fs::File,
}

impl InstanceLock {
    pub fn try_acquire(lock_path: &Path) -> Result<Option<Self>, String> {
        if let Some(parent) = lock_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            extern "C" {
                fn flock(fd: std::os::raw::c_int, operation: std::os::raw::c_int) -> std::os::raw::c_int;
            }
            const LOCK_EX: std::os::raw::c_int = 2;
            const LOCK_NB: std::os::raw::c_int = 4;
            let file = fs::OpenOptions::new()
                .create(true)
                .read(true)
                .write(true)
                .truncate(false)
                .open(lock_path)
                .map_err(|e| format!("Cannot open instance lock {}: {}", lock_path.display(), e))?;
            let rc = unsafe { flock(file.as_raw_fd(), LOCK_EX | LOCK_NB) };
            if rc == 0 {
                return Ok(Some(Self { _file: file }));
            }
            let err = std::io::Error::last_os_error();
            if err.kind() == std::io::ErrorKind::WouldBlock
                || matches!(err.raw_os_error(), Some(35) | Some(11))
            {
                return Ok(None);
            }
            Err(format!("Failed to lock {}: {}", lock_path.display(), err))
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            match fs::OpenOptions::new()
                .create(true)
                .read(true)
                .write(true)
                .share_mode(0)
                .open(lock_path)
            {
                Ok(file) => Ok(Some(Self { _file: file })),
                Err(err) if matches!(err.raw_os_error(), Some(32) | Some(33)) => Ok(None),
                Err(err) => Err(format!("Failed to lock {}: {}", lock_path.display(), err)),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_file_tail_utf8_seeks_cleanly_across_multibyte_boundaries() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("tail.log");
        // Each Chinese char is 3 bytes (`中文日志` = 12 bytes) + ASCII suffix.
        let content = format!("{}中文日志-OK", "A".repeat(8192));
        fs::write(&file, &content).unwrap();

        // Seek right into the middle of `中` and `文` bytes: must not emit U+FFFD replacement chars.
        let tail_mid_1 = read_file_tail_utf8(&file, 14).unwrap();
        assert!(!tail_mid_1.contains('\u{FFFD}'));
        assert!(tail_mid_1.ends_with("文日志-OK"));

        let tail_mid_2 = read_file_tail_utf8(&file, 13).unwrap();
        assert!(!tail_mid_2.contains('\u{FFFD}'));
        assert!(tail_mid_2.ends_with("文日志-OK"));

        // Exact boundary includes the full multibyte char.
        let tail_exact = read_file_tail_utf8(&file, 15).unwrap();
        assert_eq!(tail_exact, "中文日志-OK");

        // File smaller than max_bytes returns full content.
        let small = dir.path().join("small.log");
        fs::write(&small, "第一行\n第二行").unwrap();
        assert_eq!(read_file_tail_utf8(&small, 4096).as_deref(), Some("第一行\n第二行"));
    }

    #[test]
    fn rotate_log_if_needed_caps_size_and_keeps_single_prev_backup() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("desktop-host.log");
        let prev = prev_log_path(&log);
        fs::write(&log, vec![b'x'; 64]).unwrap();

        // Below threshold: no rotation.
        rotate_log_if_needed(&log, 128);
        assert!(log.is_file());
        assert!(!prev.exists());

        // At threshold: rotates to .prev.
        rotate_log_if_needed(&log, 64);
        assert!(!log.exists());
        assert_eq!(fs::read(&prev).unwrap().len(), 64);

        // Second rotation overwrites .prev (keeps at most 1 backup).
        fs::write(&log, vec![b'y'; 80]).unwrap();
        rotate_log_if_needed(&log, 64);
        assert!(!log.exists());
        assert_eq!(fs::read(&prev).unwrap(), vec![b'y'; 80]);
    }

    #[test]
    fn cleanup_stale_temp_files_removes_foreign_tmp_and_keeps_regular_and_own_pid() {
        let dir = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(dir.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        fs::create_dir_all(&paths.desktop_home).unwrap();
        fs::create_dir_all(paths.solo_im_data_dir()).unwrap();
        let conn = paths.connection_dir(SOLO_STORAGE_KEY).unwrap();
        fs::create_dir_all(&conn).unwrap();

        let stale_home = paths.desktop_home.join("host-config.tmp-999999-abcd");
        let own_home = paths
            .desktop_home
            .join(format!("host-config.tmp-{}-ef01", std::process::id()));
        let keep_regular = paths.desktop_home.join("host-config.json");
        let stale_conn = conn.join("config.tmp-999999-1234");
        let stale_solo = paths.solo_im_data_dir().join("lan-address.tmp-999999-5678");

        for p in [&stale_home, &own_home, &keep_regular, &stale_conn, &stale_solo] {
            fs::write(p, b"data").unwrap();
        }

        cleanup_stale_temp_files(&paths);

        assert!(!stale_home.exists());
        assert!(!stale_conn.exists());
        assert!(!stale_solo.exists());
        assert!(own_home.is_file());
        assert!(keep_regular.is_file());
    }
}
