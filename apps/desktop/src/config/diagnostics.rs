use super::{prev_log_path, DesktopPaths};
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) const MAX_LOG_BYTES: u64 = 10 * 1024 * 1024;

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
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "user32")]
        extern "system" {
            fn MessageBoxW(
                hwnd: *mut core::ffi::c_void,
                lp_text: *const u16,
                lp_caption: *const u16,
                u_type: u32,
            ) -> i32;
        }
        const MB_OK: u32 = 0x0000_0000;
        const MB_ICONERROR: u32 = 0x0000_0010;
        let text: Vec<u16> = std::ffi::OsStr::new(full_msg)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let caption: Vec<u16> = std::ffi::OsStr::new("Crewden Desktop")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            let _ = MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                caption.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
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
}
