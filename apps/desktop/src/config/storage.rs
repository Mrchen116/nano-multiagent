use super::{random_hex_token, DesktopPaths};
use serde::Serialize;
use std::fs;
use std::path::Path;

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
    use super::super::{DesktopCliOptions, SOLO_STORAGE_KEY};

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
