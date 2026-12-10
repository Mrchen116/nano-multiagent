use crate::config::{
    append_host_log, random_hex_token, write_private_json, DesktopPaths, DEFAULT_SOLO_IM_PORT,
    SOLO_STORAGE_KEY,
};
use crate::generated_desktop_local::LocalAdminCommand;
use crate::host_server::{desktop_http, HostSharedState};
use crate::local_node::{
    classify_seed_error, configure_hidden_command, default_seed_archives_dir, resolve_active_bundle,
    run_local_admin_sync, ActiveBundlePaths, SeedErrorKind,
};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::net::TcpListener as StdTcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::watch;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SoloStartupState {
    Ready,
    Starting,
    Failed(String),
}

impl SoloStartupState {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Starting => "starting",
            Self::Failed(_) => "failed",
        }
    }

    pub fn error(&self) -> Option<String> {
        match self {
            Self::Failed(msg) => Some(msg.clone()),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersistedSoloImPid {
    pub pid: u32,
    pub port: u16,
    pub entry_path: String,
    pub started_at: u64,
    pub command_hint: String,
}

#[cfg(windows)]
pub struct WindowsJobObject(*mut std::ffi::c_void);

#[cfg(windows)]
unsafe impl Send for WindowsJobObject {}
#[cfg(windows)]
unsafe impl Sync for WindowsJobObject {}

#[cfg(windows)]
impl Drop for WindowsJobObject {
    fn drop(&mut self) {
        #[link(name = "kernel32")]
        extern "system" {
            fn CloseHandle(h_object: *mut std::ffi::c_void) -> i32;
        }
        if !self.0.is_null() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

#[cfg(windows)]
fn attach_kill_on_close_job(child: &Child) -> Option<WindowsJobObject> {
    use std::os::windows::io::AsRawHandle;

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(
            lp_job_attributes: *const std::ffi::c_void,
            lp_name: *const u16,
        ) -> *mut std::ffi::c_void;
        fn SetInformationJobObject(
            h_job: *mut std::ffi::c_void,
            job_object_info_class: i32,
            lp_job_object_info: *const std::ffi::c_void,
            cb_job_object_info_length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(
            h_job: *mut std::ffi::c_void,
            h_process: *mut std::ffi::c_void,
        ) -> i32;
    }

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: i32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return None;
        }
        let guard = WindowsJobObject(job);
        let mut info = JobObjectExtendedLimitInformation::default();
        info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok_info = SetInformationJobObject(
            job,
            JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
            (&info as *const JobObjectExtendedLimitInformation).cast(),
            std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
        );
        if ok_info == 0 {
            return None;
        }
        let ok_assign = AssignProcessToJobObject(job, child.as_raw_handle() as *mut std::ffi::c_void);
        if ok_assign == 0 {
            return None;
        }
        Some(guard)
    }
}

pub struct ManagedSoloImProcess {
    pub child: Child,
    pub stdin_guard: Option<ChildStdin>,
    pub pid: u32,
    pub port: u16,
    pub runtime_origin: String,
    pub bootstrap_secret: String,
    pub version_root: PathBuf,
    #[cfg(windows)]
    pub job_handle: Option<WindowsJobObject>,
}

#[derive(Debug)]
pub enum SoloStartFailure {
    Cancelled,
    Error(String),
}

impl SoloStartFailure {
    pub fn into_message(self) -> String {
        match self {
            Self::Cancelled => "本机工作区启动已取消。".to_string(),
            Self::Error(msg) => msg,
        }
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Return true when `bundle` packages `apps/im-server/lib/main.js`.
pub fn bundle_supports_solo(bundle: &ActiveBundlePaths) -> bool {
    bundle.version_root.join("apps/im-server/lib/main.js").is_file()
}

/// Return true when the current Desktop installation supports switching into Solo mode.
pub fn is_solo_available(state: &HostSharedState) -> bool {
    if !state.is_seed_ready() {
        return default_seed_archives_dir(state.seed_archives_dir.as_deref()).is_some()
            || state
                .dev_repo_root
                .as_ref()
                .is_some_and(|r| r.join("apps/im-server/lib/main.js").is_file());
    }
    let key = state.host_config.read().unwrap().storage_key();
    resolve_active_bundle(&state.paths, &key, state.dev_repo_root.as_deref())
        .map(|b| bundle_supports_solo(&b))
        .unwrap_or(false)
}

/// Return concise user-facing guidance for a Solo workspace startup failure.
pub fn solo_error_guidance(err: &str) -> &'static str {
    match classify_seed_error(err) {
        SeedErrorKind::DiskFull => {
            "本机磁盘可用空间不足，释放空间后点击「重试启动」即可继续，已有本地数据未受影响。"
        }
        SeedErrorKind::PermissionOrLocked => {
            "本机数据目录无写入权限或数据库文件被占用，请检查目录权限与安全软件拦截后点击「重试启动」，或直接连接团队服务器。"
        }
        SeedErrorKind::CorruptArchive => {
            "内置服务组件不完整或已损坏，建议重新安装官方完整安装包，或先连接团队服务器。"
        }
        SeedErrorKind::Other => {
            "本机工作区启动遇到异常，请查看下方原因与日志文件排查后点击「重试启动」，或直接连接团队服务器。"
        }
    }
}

fn unquote_yaml_scalar(raw: &str) -> String {
    let v = raw.trim();
    if v.starts_with('\'') && v.len() >= 2 {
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
        return out;
    }
    if v.starts_with('"') {
        if let Ok(parsed) = serde_json::from_str::<String>(v) {
            return parsed;
        }
    }
    let without_comment = match v.find(" #") {
        Some(pos) => &v[..pos],
        None => v,
    };
    without_comment.trim().to_string()
}

/// Read `im_service.url` from a `js-yaml` or JSON `config.yaml`.
pub fn read_im_service_url_from_config(raw: &str) -> Option<String> {
    let trimmed_all = raw.trim();
    if trimmed_all.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed_all) {
        return val["im_service"]["url"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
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
            if let Some(rest) = trimmed.strip_prefix("im_service:") {
                let rest_trim = rest.trim();
                if rest_trim.is_empty() || rest_trim.starts_with('#') {
                    in_im_block = true;
                    child_indent = None;
                    continue;
                }
                if let Ok(inline_val) = serde_json::from_str::<Value>(rest_trim) {
                    if let Some(u) = inline_val["url"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        return Some(u.to_string());
                    }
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
        if let Some(raw_val) = trimmed.strip_prefix("url:") {
            let parsed = unquote_yaml_scalar(raw_val);
            if !parsed.is_empty() && parsed != "~" && parsed != "null" {
                return Some(parsed);
            }
        }
    }
    None
}

fn write_private_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Create directory {}: {e}", parent.display()))?;
    }
    let tmp = path.with_extension(format!("tmp-{}-{}", std::process::id(), random_hex_token(4)));
    fs::write(&tmp, bytes).map_err(|e| format!("Write {}: {e}", tmp.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path)
        .map_err(|e| format!("Rename {} to {}: {e}", tmp.display(), path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Atomically synchronize `im_service.url` inside `connections/solo-local/config.yaml` when the loopback Solo IM port changes,
/// preserving `im_service.token` and every other configuration field verbatim.
pub fn sync_solo_connection_config_origin(
    config_path: &Path,
    runtime_origin: &str,
) -> Result<bool, String> {
    if !config_path.is_file() {
        return Ok(false);
    }
    let raw = fs::read_to_string(config_path)
        .map_err(|e| format!("Read {}: {e}", config_path.display()))?;
    let trimmed_all = raw.trim();
    if trimmed_all.is_empty() {
        return Ok(false);
    }

    if let Ok(mut json_val) = serde_json::from_str::<Value>(trimmed_all) {
        if json_val["im_service"]["url"].as_str() == Some(runtime_origin) {
            return Ok(false);
        }
        if let Some(im_obj) = json_val
            .get_mut("im_service")
            .and_then(|v| v.as_object_mut())
        {
            im_obj.insert("url".to_string(), json!(runtime_origin));
            let mut out = serde_json::to_vec_pretty(&json_val).map_err(|e| e.to_string())?;
            out.push(b'\n');
            write_private_bytes(config_path, &out)?;
            return Ok(true);
        }
        return Ok(false);
    }

    let line_ending = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let trailing_newline = raw.ends_with('\n');
    let mut in_im_block = false;
    let mut child_indent: Option<usize> = None;
    let mut changed = false;
    let mut updated_lines: Vec<String> = Vec::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed == "---" || trimmed == "..." {
            updated_lines.push(line.to_string());
            continue;
        }
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent == 0 {
            if let Some(rest) = trimmed.strip_prefix("im_service:") {
                let rest_trim = rest.trim();
                if rest_trim.is_empty() || rest_trim.starts_with('#') {
                    in_im_block = true;
                    child_indent = None;
                    updated_lines.push(line.to_string());
                    continue;
                }
            }
            in_im_block = false;
            child_indent = None;
            updated_lines.push(line.to_string());
            continue;
        }
        if in_im_block {
            let expected = *child_indent.get_or_insert(indent);
            if indent == expected {
                if let Some(raw_val) = trimmed.strip_prefix("url:") {
                    let current = unquote_yaml_scalar(raw_val);
                    if current != runtime_origin {
                        let prefix = &line[..indent];
                        updated_lines.push(format!("{prefix}url: {runtime_origin}"));
                        changed = true;
                        continue;
                    }
                }
            }
        }
        updated_lines.push(line.to_string());
    }

    if !changed {
        return Ok(false);
    }
    let mut next_content = updated_lines.join(line_ending);
    if trailing_newline {
        next_content.push_str(line_ending);
    }
    write_private_bytes(config_path, next_content.as_bytes())?;
    Ok(true)
}

fn verify_solo_im_process_identity(pid: u32, entry_path: &str) -> bool {
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    #[cfg(unix)]
    {
        let Ok(out) = Command::new("/bin/ps")
            .args(["-p", &pid.to_string(), "-o", "command="])
            .output()
        else {
            return false;
        };
        if !out.status.success() {
            return false;
        }
        let cmdline = String::from_utf8_lossy(&out.stdout);
        cmdline.contains("im-server") || (!entry_path.is_empty() && cmdline.contains(entry_path))
    }
    #[cfg(windows)]
    {
        let _ = entry_path;
        let mut cmd = Command::new("tasklist.exe");
        configure_hidden_command(&mut cmd);
        let Ok(out) = cmd
            .args(["/FI", &format!("PID eq {}", pid), "/FO", "CSV", "/NH"])
            .output()
        else {
            return false;
        };
        if !out.status.success() {
            return false;
        }
        let text = String::from_utf8_lossy(&out.stdout).to_ascii_lowercase();
        text.contains("node.exe")
    }
}

fn terminate_os_pid_bounded(pid: u32, grace: Duration) {
    #[cfg(unix)]
    {
        if let Ok(c_pid) = std::os::raw::c_int::try_from(pid) {
            unsafe {
                let _ = libc::kill(c_pid, libc::SIGTERM);
            }
            let deadline = Instant::now() + grace;
            while Instant::now() < deadline {
                if !crate::is_os_pid_alive(pid) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            unsafe {
                let _ = libc::kill(c_pid, libc::SIGKILL);
            }
        }
    }
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill.exe");
        configure_hidden_command(&mut cmd);
        let _ = cmd.args(["/PID", &pid.to_string(), "/T", "/F"]).output();
        let deadline = Instant::now() + grace;
        while Instant::now() < deadline && crate::is_os_pid_alive(pid) {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

/// Inspect `<nano_install_root>/solo-im/.solo-im.pid`, verify PID liveness and `im-server` command identity,
/// terminate any leftover Solo IM process from a prior crash, and clean up the PID marker.
pub fn reap_persisted_solo_im(paths: &DesktopPaths) {
    let pid_path = paths.solo_im_pid_path();
    let Ok(raw) = fs::read_to_string(&pid_path) else {
        return;
    };
    if let Ok(info) = serde_json::from_str::<PersistedSoloImPid>(&raw) {
        if crate::is_os_pid_alive(info.pid)
            && verify_solo_im_process_identity(info.pid, &info.entry_path)
        {
            append_host_log(
                Some(paths),
                "INFO",
                &format!(
                    "Reaping stale Solo IM process pid={} port={}",
                    info.pid, info.port
                ),
            );
            terminate_os_pid_bounded(info.pid, Duration::from_secs(5));
        }
    }
    let _ = fs::remove_file(&pid_path);
}

fn stop_managed_solo_im_blocking(mut proc: ManagedSoloImProcess, paths: &DesktopPaths) {
    // Drop piped stdin first so `IM_SOLO_WATCH_STDIN_EOF=1` initiates clean Fastify + SQLite close immediately.
    let had_stdin_guard = proc.stdin_guard.take().is_some();
    #[cfg(unix)]
    {
        let _ = had_stdin_guard;
        if let Ok(c_pid) = std::os::raw::c_int::try_from(proc.pid) {
            unsafe {
                let _ = libc::kill(c_pid, libc::SIGTERM);
            }
        }
    }
    #[cfg(windows)]
    if !had_stdin_guard {
        let _ = proc.child.kill();
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match proc.child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(40));
            }
            _ => {
                let _ = proc.child.kill();
                let _ = proc.child.wait();
                break;
            }
        }
    }
    #[cfg(windows)]
    drop(proc.job_handle.take());
    let _ = fs::remove_file(paths.solo_im_pid_path());
}

/// Gracefully stop the currently supervised Solo IM child process (if any) and clean `.solo-im.pid`.
pub async fn stop_active_solo_im(state: &HostSharedState) {
    let disconnect_solo_ws = state
        .session_tx
        .borrow()
        .as_ref()
        .is_some_and(|s| s.storage_key == SOLO_STORAGE_KEY);
    if disconnect_solo_ws {
        state.set_notification_session(None);
    }
    let active = state.solo_im.lock().unwrap().take();
    let paths = state.paths.clone();
    let _ = tokio::task::spawn_blocking(move || {
        if let Some(proc) = active {
            stop_managed_solo_im_blocking(proc, &paths);
        } else {
            reap_persisted_solo_im(&paths);
        }
    })
    .await;
}

/// Stop Solo Node (first) and Solo IM (second) cleanly during host shutdown.
pub async fn shutdown_solo_stack_for_exit(state: &HostSharedState) {
    state.set_notification_session(None);
    if let Some(tx) = state.solo_start_cancel.lock().unwrap().as_ref() {
        let _ = tx.send(true);
    }
    let paths = state.paths.clone();
    let dev = state.dev_repo_root.clone();
    let lock = state.node_lifecycle.clone();
    let _ = tokio::task::spawn_blocking(move || {
        let _guard = lock.lock().unwrap();
        crate::local_node::stop_all_managed_local_nodes(&paths, dev.as_deref());
    })
    .await;
    stop_active_solo_im(state).await;
}

fn pick_solo_im_port(preferred: u16, skip_ports: &[u16]) -> Result<u16, String> {
    let first = if preferred >= 1024 {
        preferred
    } else {
        DEFAULT_SOLO_IM_PORT
    };
    let mut candidates = vec![first];
    for p in 18011..=18099 {
        if p != first {
            candidates.push(p);
        }
    }
    candidates.push(0);

    for candidate in candidates {
        if candidate != 0 && skip_ports.contains(&candidate) {
            continue;
        }
        if let Ok(listener) = StdTcpListener::bind(("127.0.0.1", candidate)) {
            if let Ok(addr) = listener.local_addr() {
                return Ok(addr.port());
            }
        }
    }
    Err("无法在本机回环地址 127.0.0.1 分配可用端口，请检查系统防火墙或本地端口限制。".to_string())
}

fn read_log_tail(path: &Path, max_lines: usize) -> String {
    let Ok(raw) = fs::read_to_string(path) else {
        return String::new();
    };
    let lines: Vec<&str> = raw.lines().filter(|l| !l.trim().is_empty()).collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join(" | ")
}

fn format_solo_fs_error(action: &str, path: &Path, err: &std::io::Error) -> String {
    let raw = format!("{action} ({}): {err}", path.display());
    match classify_seed_error(&raw) {
        SeedErrorKind::PermissionOrLocked => format!(
            "无法写入本机工作区数据目录（{}）：权限不足或目录只读（{}）。",
            path.display(),
            err
        ),
        SeedErrorKind::DiskFull => format!(
            "无法写入本机工作区数据目录（{}）：磁盘可用空间不足（{}）。",
            path.display(),
            err
        ),
        _ => format!("无法初始化本机工作区目录（{}）：{}", path.display(), err),
    }
}

fn is_generic_os_account_name(candidate: &str) -> bool {
    matches!(
        candidate.trim().to_ascii_lowercase().as_str(),
        ""
            | "root"
            | "daemon"
            | "nobody"
            | "guest"
            | "system"
            | "administrator"
            | "system administrator"
            | "defaultaccount"
            | "wdagutilityaccount"
            | "本机用户"
            | "local user"
    )
}

/// Best-effort read of the signed-in OS user's human-friendly display name (macOS Full Name or OS username)
/// so the local personal workspace greets the user by their real name rather than a synthetic placeholder.
pub(crate) fn detect_os_user_display_name() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = Command::new("/usr/bin/id").arg("-F").output() {
            if output.status.success() {
                if let Ok(full_name) = String::from_utf8(output.stdout) {
                    let trimmed = full_name.trim();
                    if !is_generic_os_account_name(trimmed) {
                        return Some(trimmed.chars().take(80).collect());
                    }
                }
            }
        }
    }
    for key in ["USER", "USERNAME", "LOGNAME"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !is_generic_os_account_name(trimmed) {
                return Some(trimmed.chars().take(80).collect());
            }
        }
    }
    None
}

/// Re-run `POST /im/v1/auth/solo-bootstrap` against the currently running Solo IM instance
/// using its in-memory `bootstrap_secret` (used for initial bootstrap and 30-day refresh token auto-heal).
pub async fn rebootstrap_active_solo_session(
    state: &HostSharedState,
) -> Result<(Value, String), (StatusCode, String)> {
    let (runtime_origin, secret) = {
        let guard = state.solo_im.lock().unwrap();
        let Some(proc) = guard.as_ref() else {
            return Err((
                StatusCode::SERVICE_UNAVAILABLE,
                "Solo workspace service is not running yet".to_string(),
            ));
        };
        (proc.runtime_origin.clone(), proc.bootstrap_secret.clone())
    };
    let bootstrap_body = match detect_os_user_display_name() {
        Some(display_name) => json!({ "locale": "zh-CN", "display_name": display_name }),
        None => json!({ "locale": "zh-CN" }),
    };
    let res = desktop_http::SOLO_BOOTSTRAP
        .request(&state.http_client, &runtime_origin, &bootstrap_body)
        .header("x-crewden-solo-bootstrap", &secret)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| {
            (
                StatusCode::SERVICE_UNAVAILABLE,
                format!("Solo IM bootstrap unreachable: {e}"),
            )
        })?;
    if !res.status().is_success() {
        let code = StatusCode::from_u16(res.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        let detail = res.text().await.unwrap_or_else(|_| "Solo bootstrap rejected".to_string());
        return Err((code, detail));
    }
    let parsed: Value = res
        .json()
        .await
        .map_err(|_| (StatusCode::BAD_GATEWAY, "Invalid Solo bootstrap JSON".to_string()))?;
    let refresh_token = parsed["refresh_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| (StatusCode::BAD_GATEWAY, "Missing refresh_token in Solo bootstrap".to_string()))?
        .to_string();
    let view = crate::host_server::persist_auth_session_from_im(state, SOLO_STORAGE_KEY, &parsed, None)
        .map_err(|msg| (StatusCode::BAD_GATEWAY, msg))?;
    Ok((view, refresh_token))
}

fn is_cancelled(rx: Option<&watch::Receiver<bool>>) -> bool {
    rx.is_some_and(|r| *r.borrow())
}

/// Start Solo IM from `bundle`, wait for `/health`, bootstrap the `"solo://local"` session,
/// and bind/start the local Solo Node (`connections/solo-local`) unless explicitly `user_stopped`.
pub async fn start_and_bootstrap_solo_for_bundle(
    state: &Arc<HostSharedState>,
    bundle: &ActiveBundlePaths,
    mut cancel_rx: Option<watch::Receiver<bool>>,
) -> Result<(), SoloStartFailure> {
    if is_cancelled(cancel_rx.as_ref()) {
        return Err(SoloStartFailure::Cancelled);
    }
    let im_entry = bundle.version_root.join("apps/im-server/lib/main.js");
    if !im_entry.is_file() {
        return Err(SoloStartFailure::Error(format!(
            "当前运行包缺少本机工作区服务组件（{}），请重新安装官方完整安装包或连接团队服务器。",
            im_entry.display()
        )));
    }

    // Ensure Solo IM data directories and log file are writable before spawning child process.
    let solo_dir = state.paths.solo_im_data_dir();
    let uploads_dir = state.paths.solo_im_uploads_dir();
    fs::create_dir_all(&solo_dir)
        .map_err(|e| SoloStartFailure::Error(format_solo_fs_error("创建目录", &solo_dir, &e)))?;
    fs::create_dir_all(&uploads_dir)
        .map_err(|e| SoloStartFailure::Error(format_solo_fs_error("创建上传目录", &uploads_dir, &e)))?;
    let log_path = state.paths.solo_im_log_path();
    let probe_file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| SoloStartFailure::Error(format_solo_fs_error("打开日志文件", &log_path, &e)))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&log_path, fs::Permissions::from_mode(0o600));
    }
    drop(probe_file);

    // Stop any previous active Solo IM or stale `.solo-im.pid` before probing ports.
    stop_active_solo_im(state).await;

    let preferred_port = state.host_config.read().unwrap().solo_im_port;
    let mut tried_ports: Vec<u16> = Vec::new();
    let mut started_proc: Option<ManagedSoloImProcess> = None;
    let mut last_err = String::new();

    for attempt in 0..3 {
        if is_cancelled(cancel_rx.as_ref()) {
            return Err(SoloStartFailure::Cancelled);
        }
        let port = pick_solo_im_port(
            if attempt == 0 { preferred_port } else { 0 },
            &tried_ports,
        )
        .map_err(SoloStartFailure::Error)?;
        tried_ports.push(port);
        let runtime_origin = format!("http://127.0.0.1:{}", port);
        let bootstrap_secret = random_hex_token(32);

        let stdout_log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|e| SoloStartFailure::Error(format_solo_fs_error("打开日志文件", &log_path, &e)))?;
        let stderr_log = stdout_log
            .try_clone()
            .map_err(|e| SoloStartFailure::Error(format!("复制日志句柄失败：{e}")))?;

        let fallback_env =
            std::env::var("IM_OFFICIAL_RELEASE_FALLBACK").unwrap_or_else(|_| "1".to_string());
        let entry_str = im_entry.to_string_lossy().to_string();
        let mut cmd = Command::new(&bundle.node_bin);
        configure_hidden_command(&mut cmd);
        cmd.arg(&im_entry)
            .args(["serve", "--host", "127.0.0.1", "--port", &port.to_string()])
            .env("IM_SOLO_MODE", "1")
            .env("IM_SOLO_BOOTSTRAP_SECRET", &bootstrap_secret)
            .env("IM_SOLO_WATCH_STDIN_EOF", "1")
            .env("IM_DB_PATH", state.paths.solo_im_db_path())
            .env("IM_UPLOAD_DIR", &uploads_dir)
            .env("IM_PUBLIC_URL", &runtime_origin)
            .env("IM_FRONTEND_DIST_DIR", &bundle.ui_frontend)
            .env("IM_TRAJECTORY_DIST_DIR", &bundle.ui_trajectory)
            .env("IM_REGISTRATION_MODE", "closed")
            .env("IM_OFFICIAL_RELEASE_FALLBACK", fallback_env)
            .env("CREWDEN_DESKTOP_HOME", &state.paths.desktop_home)
            .env("NANO_INSTALL_ROOT", &state.paths.nano_install_root)
            .env_remove("IM_PUBLIC_MODE")
            .env_remove("IM_HOST")
            .stdin(Stdio::piped())
            .stdout(Stdio::from(stdout_log))
            .stderr(Stdio::from(stderr_log));

        let mut child = cmd.spawn().map_err(|e| {
            SoloStartFailure::Error(format!(
                "无法启动本机工作区服务进程（{}）：{}",
                bundle.node_bin.display(),
                e
            ))
        })?;
        let pid = child.id();
        let stdin_guard = child.stdin.take();
        #[cfg(windows)]
        let job_handle = attach_kill_on_close_job(&child);

        write_private_json(
            &state.paths.solo_im_pid_path(),
            &PersistedSoloImPid {
                pid,
                port,
                entry_path: entry_str.clone(),
                started_at: now_secs(),
                command_hint: "im-server".to_string(),
            },
        )
        .map_err(SoloStartFailure::Error)?;

        let mut proc = ManagedSoloImProcess {
            child,
            stdin_guard,
            pid,
            port,
            runtime_origin: runtime_origin.clone(),
            bootstrap_secret,
            version_root: bundle.version_root.clone(),
            #[cfg(windows)]
            job_handle,
        };

        // Poll GET /health up to 15s, racing against cancellation and early child exit.
        let health_deadline = Instant::now() + Duration::from_secs(15);
        let mut healthy = false;
        let mut addr_in_use = false;
        while Instant::now() < health_deadline {
            if is_cancelled(cancel_rx.as_ref()) {
                let paths = state.paths.clone();
                let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
                return Err(SoloStartFailure::Cancelled);
            }
            if let Ok(Some(exit_status)) = proc.child.try_wait() {
                let tail = read_log_tail(&log_path, 6);
                if tail.contains("EADDRINUSE") || tail.contains("address already in use") {
                    addr_in_use = true;
                }
                last_err = if tail.is_empty() {
                    format!("本机工作区服务进程提前退出（状态码 {}）。", exit_status)
                } else {
                    format!("本机工作区服务启动失败：{}", tail)
                };
                let _ = fs::remove_file(state.paths.solo_im_pid_path());
                break;
            }
            let health_fut = desktop_http::HEALTH
                .request(&state.http_client, &runtime_origin)
                .timeout(Duration::from_millis(1200))
                .send();
            let health_res = if let Some(ref mut rx) = cancel_rx {
                tokio::select! {
                    _ = rx.changed() => {
                        if *rx.borrow() {
                            let paths = state.paths.clone();
                            let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
                            return Err(SoloStartFailure::Cancelled);
                        }
                        None
                    }
                    r = health_fut => Some(r),
                }
            } else {
                Some(health_fut.await)
            };
            if let Some(Ok(resp)) = health_res {
                if resp.status().is_success() {
                    healthy = true;
                    break;
                }
            }
            if let Some(ref mut rx) = cancel_rx {
                tokio::select! {
                    _ = rx.changed() => {
                        if *rx.borrow() {
                            let paths = state.paths.clone();
                            let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
                            return Err(SoloStartFailure::Cancelled);
                        }
                    }
                    _ = tokio::time::sleep(Duration::from_millis(80)) => {}
                }
            } else {
                tokio::time::sleep(Duration::from_millis(80)).await;
            }
        }

        if healthy {
            started_proc = Some(proc);
            break;
        }
        if proc.child.try_wait().ok().flatten().is_none() {
            let tail = read_log_tail(&log_path, 6);
            last_err = if tail.is_empty() {
                "等待本机工作区服务就绪超时（15 秒）。".to_string()
            } else {
                format!("等待本机工作区服务就绪超时：{}", tail)
            };
            let paths = state.paths.clone();
            let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
        }
        if !addr_in_use {
            break;
        }
    }

    let Some(proc) = started_proc else {
        return Err(SoloStartFailure::Error(if last_err.is_empty() {
            "本机工作区服务未能启动。".to_string()
        } else {
            last_err
        }));
    };

    let active_port = proc.port;
    let runtime_origin = proc.runtime_origin.clone();
    let solo_config_path = state.paths.solo_connection_dir().join("config.yaml");
    if let Err(err) = sync_solo_connection_config_origin(&solo_config_path, &runtime_origin) {
        let paths = state.paths.clone();
        let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
        return Err(SoloStartFailure::Error(format!(
            "同步本机节点连接配置失败：{}",
            err
        )));
    }

    // Update host_config runtime loopback port & store ManagedSoloImProcess before running solo-bootstrap.
    {
        let mut cfg = state.host_config.write().unwrap();
        if cfg.is_solo() {
            let changed = cfg.solo_im_port != active_port || cfg.im_origin != runtime_origin;
            cfg.solo_im_port = active_port;
            cfg.im_origin = runtime_origin.clone();
            if changed {
                let _ = write_private_json(&state.paths.host_config_path(), &*cfg);
            }
        }
    }
    *state.solo_im.lock().unwrap() = Some(proc);

    // Bootstrap idempotent local personal account session under storage_key = "solo://local".
    let (session_view, _) = match rebootstrap_active_solo_session(state).await {
        Ok(pair) => pair,
        Err((_, detail)) => {
            stop_active_solo_im(state).await;
            return Err(SoloStartFailure::Error(format!(
                "个人空间账号初始化失败：{}",
                detail
            )));
        }
    };
    if is_cancelled(cancel_rx.as_ref()) {
        stop_active_solo_im(state).await;
        return Err(SoloStartFailure::Cancelled);
    }

    let access_token = session_view["access_token"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let user_id = session_view["user"]["id"].as_str().unwrap_or("");
    let owner_id = session_view["user"]["owner_id"]
        .as_str()
        .unwrap_or(user_id)
        .to_string();

    // Respect `user_stopped == true` if the user previously stopped the local node manually.
    let user_stopped = fs::read_to_string(state.paths.solo_connection_dir().join(".desktop-active.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v["user_stopped"].as_bool())
        .unwrap_or(false);

    if !user_stopped {
        let state_for_node = state.clone();
        let bundle_clone = bundle.clone();
        let origin_for_node = runtime_origin.clone();
        let connect_handle = tokio::task::spawn_blocking(move || -> Result<bool, String> {
            let _guard = state_for_node.node_lifecycle.lock().unwrap();
            let active_meta = json!({
                "version": bundle_clone.version,
                "sha256": bundle_clone.sha256,
                "version_root": bundle_clone.version_root.to_string_lossy(),
                "ui_root": bundle_clone.version_root.join("ui").to_string_lossy(),
            });
            let out = run_local_admin_sync(
                &state_for_node.paths,
                &bundle_clone,
                &origin_for_node,
                LocalAdminCommand::Connect,
                Some(&owner_id),
                None,
                Some(&json!({
                    "access_token": access_token,
                    "confirm_transfer": true,
                    "active_metadata": active_meta,
                })),
                Some(SOLO_STORAGE_KEY),
            )?;
            if !out.ok {
                let detail = out.body["detail"]
                    .as_str()
                    .unwrap_or("本机助手节点自动连接失败");
                return Err(format!("本机节点启动失败：{}", detail));
            }
            let desired_autostart = out.body["autostart"].as_bool().unwrap_or(true);
            if !cfg!(test) || state_for_node.paths.is_isolated_autostart() {
                let _ = crate::host_server::register_login(&state_for_node, desired_autostart);
                state_for_node.ui_bridge.login_autostart_changed(
                    crate::autostart::get_desktop_login_autostart(&state_for_node.paths),
                );
            }
            Ok(out.body["ready"].as_bool() == Some(true))
        });

        tokio::pin!(connect_handle);
        let connect_outcome = if let Some(ref mut rx) = cancel_rx {
            tokio::select! {
                _ = rx.changed() => {
                    if *rx.borrow() {
                        crate::host_server::stop_solo_node_only(state).await;
                        stop_active_solo_im(state).await;
                        return Err(SoloStartFailure::Cancelled);
                    }
                    (&mut connect_handle).await.map_err(|e| e.to_string()).and_then(|r| r)
                }
                joined = &mut connect_handle => joined.map_err(|e| e.to_string()).and_then(|r| r),
            }
        } else {
            connect_handle.await.map_err(|e| e.to_string()).and_then(|r| r)
        };

        let already_ready = match connect_outcome {
            Ok(ready) => ready,
            Err(err) => {
                crate::host_server::stop_solo_node_only(state).await;
                stop_active_solo_im(state).await;
                return Err(SoloStartFailure::Error(err));
            }
        };

        // `manageGateway(..., 'ensure-started')` acknowledges process spawn immediately while DSH
        // boots and completes its WebSocket `node.register` handshake with Solo IM (~1-3s).
        let gw_state_path = state.paths.solo_connection_dir().join(".gateway-state.json");
        if !(already_ready && !gw_state_path.exists()) {
            let deadline = std::time::Instant::now() + Duration::from_secs(30);
            let mut node_online = false;
            while std::time::Instant::now() < deadline {
                if is_cancelled(cancel_rx.as_ref()) {
                    crate::host_server::stop_solo_node_only(state).await;
                    stop_active_solo_im(state).await;
                    return Err(SoloStartFailure::Cancelled);
                }
                if let Ok(raw) = fs::read_to_string(&gw_state_path) {
                    if let Ok(gw) = serde_json::from_str::<Value>(&raw) {
                        if gw["ready"].as_bool() == Some(true)
                            && gw["connected"].as_bool() == Some(true)
                        {
                            node_online = true;
                            break;
                        }
                    }
                }
                if let Some(ref mut rx) = cancel_rx {
                    tokio::select! {
                        _ = rx.changed() => {
                            if *rx.borrow() {
                                crate::host_server::stop_solo_node_only(state).await;
                                stop_active_solo_im(state).await;
                                return Err(SoloStartFailure::Cancelled);
                            }
                        }
                        _ = tokio::time::sleep(Duration::from_millis(150)) => {}
                    }
                } else {
                    tokio::time::sleep(Duration::from_millis(150)).await;
                }
            }
            if !node_online {
                crate::host_server::stop_solo_node_only(state).await;
                stop_active_solo_im(state).await;
                return Err(SoloStartFailure::Error(
                    "本机节点未能在预期时间内就绪。".to_string(),
                ));
            }
        }
    }

    Ok(())
}

/// Asynchronously supervise Solo IM + Solo Node startup under `solo_transition_lock`.
pub fn spawn_solo_workspace_startup(state: Arc<HostSharedState>) {
    let (cancel_tx, cancel_rx) = watch::channel(false);
    *state.solo_start_cancel.lock().unwrap() = Some(cancel_tx);
    *state.solo_status.write().unwrap() = SoloStartupState::Starting;
    let _ = crate::host_server::write_host_state_snapshot(&state);

    tokio::spawn(async move {
        let _guard = state.solo_transition_lock.lock().await;
        if *cancel_rx.borrow() || !state.host_config.read().unwrap().is_solo() {
            return;
        }
        let bundle = match resolve_active_bundle(
            &state.paths,
            SOLO_STORAGE_KEY,
            state.dev_repo_root.as_deref(),
        ) {
            Ok(b) => b,
            Err(err) => {
                append_host_log(
                    Some(&state.paths),
                    "ERROR",
                    &format!("Resolve active bundle for Solo failed: {}", err),
                );
                *state.solo_status.write().unwrap() = SoloStartupState::Failed(err);
                let _ = crate::host_server::write_host_state_snapshot(&state);
                state.ui_bridge.notify_host_context_updated();
                return;
            }
        };

        let mut outcome =
            start_and_bootstrap_solo_for_bundle(&state, &bundle, Some(cancel_rx.clone())).await;
        if matches!(outcome, Err(SoloStartFailure::Error(_)))
            && crate::updater::rollback_startup_promotion_if_needed(&state, SOLO_STORAGE_KEY)
        {
            if let Ok(restored_bundle) = resolve_active_bundle(
                &state.paths,
                SOLO_STORAGE_KEY,
                state.dev_repo_root.as_deref(),
            ) {
                outcome = start_and_bootstrap_solo_for_bundle(
                    &state,
                    &restored_bundle,
                    Some(cancel_rx.clone()),
                )
                .await;
            }
        }

        match outcome {
            Ok(()) => {
                crate::updater::clear_startup_promotion_backup(&state, SOLO_STORAGE_KEY);
                *state.solo_status.write().unwrap() = SoloStartupState::Ready;
                let _ = crate::host_server::write_host_state_snapshot(&state);
                state.ui_bridge.notify_host_context_updated();
                state.ui_bridge.reload_webview(None);
            }
            Err(SoloStartFailure::Cancelled) => {}
            Err(SoloStartFailure::Error(msg)) => {
                append_host_log(
                    Some(&state.paths),
                    "ERROR",
                    &format!("Solo workspace startup failed: {}", msg),
                );
                *state.solo_status.write().unwrap() = SoloStartupState::Failed(msg);
                let _ = crate::host_server::write_host_state_snapshot(&state);
                state.ui_bridge.notify_host_context_updated();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn syncs_solo_connection_config_yaml_port_without_touching_token_or_provider_urls() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg_path = tmp.path().join("config.yaml");
        let initial_yaml = "\
node:
  node_id: node_solo_1
  user_id: u_local1
im_service:
  url: http://127.0.0.1:18011
  token: secret-runtime-token-xyz
llm:
  default_model: deepseek-chat
  providers:
    - name: custom
      url: https://api.example.com/v1
gateway:
  autostart: true
";
        fs::write(&cfg_path, initial_yaml).unwrap();
        assert_eq!(
            read_im_service_url_from_config(initial_yaml).as_deref(),
            Some("http://127.0.0.1:18011")
        );

        // No-op when port matches
        assert!(!sync_solo_connection_config_origin(&cfg_path, "http://127.0.0.1:18011").unwrap());

        // Atomic update when active_solo_port changes to 18012
        assert!(sync_solo_connection_config_origin(&cfg_path, "http://127.0.0.1:18012").unwrap());
        let updated = fs::read_to_string(&cfg_path).unwrap();
        assert_eq!(
            read_im_service_url_from_config(&updated).as_deref(),
            Some("http://127.0.0.1:18012")
        );
        assert!(updated.contains("token: secret-runtime-token-xyz"), "{updated}");
        assert!(
            updated.contains("url: https://api.example.com/v1"),
            "Provider URL inside llm.providers must remain untouched:\n{updated}"
        );

        // JSON-formatted config.yaml is also supported atomically
        let json_cfg = tmp.path().join("json-config.yaml");
        fs::write(
            &json_cfg,
            serde_json::to_vec(&json!({
                "node": { "node_id": "n1", "user_id": "u1" },
                "im_service": { "url": "http://127.0.0.1:18011", "token": "tok-1" },
            }))
            .unwrap(),
        )
        .unwrap();
        assert!(sync_solo_connection_config_origin(&json_cfg, "http://127.0.0.1:18019").unwrap());
        let parsed: Value = serde_json::from_slice(&fs::read(&json_cfg).unwrap()).unwrap();
        assert_eq!(parsed["im_service"]["url"], "http://127.0.0.1:18019");
        assert_eq!(parsed["im_service"]["token"], "tok-1");
    }

    #[test]
    fn stale_solo_pid_reaper_ignores_unrelated_process_identity_and_cleans_marker() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
            isolated_root: Some(tmp.path().join("iso")),
            ..Default::default()
        })
        .unwrap();
        // Write current cargo test runner PID into `.solo-im.pid` — identity check MUST recognize
        // it is NOT an `im-server` process, never kill it, and remove `.solo-im.pid`.
        write_private_json(
            &paths.solo_im_pid_path(),
            &PersistedSoloImPid {
                pid: std::process::id(),
                port: 18011,
                entry_path: "/nonexistent/apps/im-server/lib/main.js".to_string(),
                started_at: 1,
                command_hint: "im-server".to_string(),
            },
        )
        .unwrap();
        assert!(paths.solo_im_pid_path().is_file());
        reap_persisted_solo_im(&paths);
        assert!(!paths.solo_im_pid_path().exists());
    }
}
