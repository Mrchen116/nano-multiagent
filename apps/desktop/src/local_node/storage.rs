use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::Command;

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

pub(super) fn annotate_seed_error(raw: String) -> String {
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

pub(super) fn estimate_seed_required_bytes(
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

pub(super) fn format_insufficient_disk_space_error(required_bytes: u64, available_bytes: u64) -> String {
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
