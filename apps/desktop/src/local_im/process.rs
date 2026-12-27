use super::{ManagedSoloImProcess, PersistedSoloImPid};
use crate::config::{append_host_log, DesktopPaths};
#[cfg(windows)]
use crate::local_node::{configure_hidden_command, resolve_windows_system_binary};
use std::fs;
#[cfg(any(windows, test))]
use std::path::Path;
#[cfg(not(target_os = "macos"))]
use std::process::Command;
use std::time::{Duration, Instant};

#[cfg(windows)]
pub(super) fn query_windows_process_identity(pid: u32) -> Option<(u64, String)> {
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct FileTime {
        dw_low_date_time: u32,
        dw_high_date_time: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            dw_process_id: u32,
        ) -> *mut std::ffi::c_void;
        fn GetProcessTimes(
            h_process: *mut std::ffi::c_void,
            lp_creation_time: *mut FileTime,
            lp_exit_time: *mut FileTime,
            lp_kernel_time: *mut FileTime,
            lp_user_time: *mut FileTime,
        ) -> i32;
        fn QueryFullProcessImageNameW(
            h_process: *mut std::ffi::c_void,
            dw_flags: u32,
            lp_exe_name: *mut u16,
            lpdw_size: *mut u32,
        ) -> i32;
        fn CloseHandle(h_object: *mut std::ffi::c_void) -> i32;
    }

    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut creation = FileTime::default();
        let mut exit = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        let times_ok =
            GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user) != 0;

        let mut buf = vec![0u16; 1024];
        let mut size = buf.len() as u32;
        let image_ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size) != 0;
        let _ = CloseHandle(handle);

        if !times_ok || !image_ok || size == 0 {
            return None;
        }
        let creation_ticks =
            ((creation.dw_high_date_time as u64) << 32) | (creation.dw_low_date_time as u64);
        let image_path = String::from_utf16_lossy(&buf[..size as usize]);
        Some((creation_ticks, image_path))
    }
}

#[cfg(any(windows, test))]
fn normalize_windows_identity_path(raw: &str) -> String {
    crate::config::strip_windows_verbatim_prefix(raw.trim())
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

#[cfg(any(windows, test))]
fn is_windows_subpath(child_norm: &str, root_norm: &str) -> bool {
    !root_norm.is_empty()
        && (child_norm == root_norm
            || (child_norm.starts_with(root_norm)
                && child_norm.as_bytes().get(root_norm.len()) == Some(&b'/')))
}

#[cfg(any(windows, test))]
pub(super) fn matches_windows_solo_im_identity(
    info: &PersistedSoloImPid,
    desktop_home: &Path,
    actual_creation_ticks: u64,
    actual_image_path: &str,
) -> bool {
    // 100-nanosecond ticks between 1601-01-01T00:00:00Z and 1970-01-01T00:00:00Z.
    const WINDOWS_TO_UNIX_EPOCH_TICKS: u64 = 116_444_736_000_000_000;

    let actual_norm = normalize_windows_identity_path(actual_image_path);
    if actual_norm != "node.exe" && !actual_norm.ends_with("/node.exe") {
        return false;
    }

    if let Some(expected_ticks) = info.process_start {
        if actual_creation_ticks != expected_ticks {
            return false;
        }
        if let Some(ref expected_image) = info.process_image {
            let expected_norm = normalize_windows_identity_path(expected_image);
            if !expected_norm.is_empty() && actual_norm != expected_norm {
                return false;
            }
        }
        return true;
    }

    // Legacy `.solo-im.pid` fallback (written before `process_start` was persisted): require
    // creation timestamp within +/-5s of `started_at` AND a `node.exe` binary inside Crewden's
    // managed desktop runtime/version directory.
    if info.started_at == 0 {
        return false;
    }
    let Some(created_unix_secs) = actual_creation_ticks
        .checked_sub(WINDOWS_TO_UNIX_EPOCH_TICKS)
        .map(|ticks| ticks / 10_000_000)
    else {
        return false;
    };
    if created_unix_secs < info.started_at.saturating_sub(5)
        || created_unix_secs > info.started_at.saturating_add(5)
    {
        return false;
    }
    let home_norm = normalize_windows_identity_path(&desktop_home.to_string_lossy());
    if is_windows_subpath(&actual_norm, &home_norm) {
        return true;
    }
    let entry_norm = normalize_windows_identity_path(&info.entry_path);
    if let Some(bundle_root) = entry_norm.strip_suffix("/apps/im-server/lib/main.js") {
        if is_windows_subpath(&actual_norm, bundle_root) {
            return true;
        }
    }
    false
}

// macOS sandboxed workers cannot execute setuid /bin/ps. Read only the
// target's argv, never matching the environment that can follow it.
#[cfg(target_os = "macos")]
fn mac_process_args(pid: u32) -> Option<Vec<u8>> {
    let mut mib = [
        libc::CTL_KERN,
        libc::KERN_PROCARGS2,
        i32::try_from(pid).ok()?,
    ];
    // SAFETY: sysconf takes a constant. sysctl receives the exact writable
    // buffer lengths and a null new-value pointer for a read-only query.
    let mut size = usize::try_from(unsafe { libc::sysconf(libc::_SC_ARG_MAX) }).ok()?;
    let mut data = vec![0u8; size];
    let status = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            mib.len() as u32,
            data.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if status != 0 {
        return None;
    }
    parse_mac_args(data.get(..size)?)
}

#[cfg(target_os = "macos")]
fn parse_mac_args(data: &[u8]) -> Option<Vec<u8>> {
    // KERN_PROCARGS2 returns argc, the executable path, padding, then argv.
    let argc = i32::from_ne_bytes(data.get(..4)?.try_into().ok()?);
    let path = data.get(4..)?;
    let padding = &path[path.iter().position(|&b| b == 0)?..];
    let args = &padding[padding.iter().position(|&b| b != 0)?..];
    let end = args
        .iter()
        .enumerate()
        .filter(|(_, b)| **b == 0)
        .nth(usize::try_from(argc).ok()?.checked_sub(1)?)?
        .0;
    Some(args[..end].to_vec())
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn mac_args_exclude_executable_and_environment_and_reject_truncation() {
    let mut data = 3i32.to_ne_bytes().to_vec();
    data.extend_from_slice(b"/im-server/node\0\0node\0\0script.js\0KEY=im-server\0");
    assert_eq!(parse_mac_args(&data).unwrap(), b"node\0\0script.js");
    assert!(parse_mac_args(b"").is_none());
    assert!(parse_mac_args(&data[..data.len() - b"\0KEY=im-server\0".len()]).is_none());
}

pub(super) fn verify_solo_im_process_identity(
    info: &PersistedSoloImPid,
    paths: &DesktopPaths,
) -> bool {
    let pid = info.pid;
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    #[cfg(unix)]
    {
        let _ = paths;
        let entry_path = info.entry_path.as_str();
        #[cfg(target_os = "macos")]
        let Some(args) = mac_process_args(pid) else {
            return false;
        };
        #[cfg(not(target_os = "macos"))]
        let args = {
            let Ok(out) = Command::new("/bin/ps")
                .args(["-p", &pid.to_string(), "-o", "command="])
                .output()
            else {
                return false;
            };
            if !out.status.success() {
                return false;
            }
            out.stdout
        };
        let cmdline = String::from_utf8_lossy(&args);
        cmdline.contains("im-server") || (!entry_path.is_empty() && cmdline.contains(entry_path))
    }
    #[cfg(windows)]
    {
        let Some((creation_ticks, image_path)) = query_windows_process_identity(pid) else {
            return false;
        };
        matches_windows_solo_im_identity(info, &paths.desktop_home, creation_ticks, &image_path)
    }
}

/// Terminate `pid` within `grace` and return `true` only once the OS confirms it is no longer alive.
pub(super) fn terminate_os_pid_bounded(pid: u32, grace: Duration) -> bool {
    if !crate::is_os_pid_alive(pid) {
        return true;
    }
    #[cfg(unix)]
    {
        let Ok(c_pid) = std::os::raw::c_int::try_from(pid) else {
            return false;
        };
        unsafe {
            let _ = libc::kill(c_pid, libc::SIGTERM);
        }
        let deadline = Instant::now() + grace;
        while Instant::now() < deadline {
            if !crate::is_os_pid_alive(pid) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        unsafe {
            let _ = libc::kill(c_pid, libc::SIGKILL);
        }
        let kill_deadline = Instant::now() + Duration::from_secs(1);
        while Instant::now() < kill_deadline {
            if !crate::is_os_pid_alive(pid) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        !crate::is_os_pid_alive(pid)
    }
    #[cfg(windows)]
    {
        let taskkill = resolve_windows_system_binary("taskkill.exe");
        let mut cmd = Command::new(taskkill);
        configure_hidden_command(&mut cmd);
        let _ = cmd.args(["/PID", &pid.to_string(), "/T", "/F"]).output();
        let deadline = Instant::now() + grace;
        while Instant::now() < deadline {
            if !crate::is_os_pid_alive(pid) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        !crate::is_os_pid_alive(pid)
    }
}

pub(super) fn stop_managed_solo_im_blocking(mut proc: ManagedSoloImProcess, paths: &DesktopPaths) {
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
    let deadline = crate::quit::started().map(|t| t + Duration::from_millis(9200))
        .unwrap_or_else(|| Instant::now() + Duration::from_secs(5));
    let exited = loop {
        match proc.child.try_wait() {
            Ok(Some(_)) => break true,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(40));
            }
            _ => {
                let _ = proc.child.kill();
                break proc.child.wait().is_ok();
            }
        }
    };
    #[cfg(windows)]
    drop(proc.job_handle.take());
    if exited || !crate::is_os_pid_alive(proc.pid) {
        let _ = fs::remove_file(paths.solo_im_pid_path());
    } else {
        append_host_log(
            Some(paths),
            "WARN",
            &format!(
                "Could not confirm exit of Solo IM pid={}; preserving .solo-im.pid for recovery",
                proc.pid
            ),
        );
    }
}
