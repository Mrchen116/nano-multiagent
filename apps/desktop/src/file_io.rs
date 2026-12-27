use std::{fs, io, path::Path};

/// Retry NTFS access and sharing violations while another process releases its handle.
pub(crate) fn rename_with_retry(source: &Path, target: &Path) -> io::Result<()> {
    let mut result = fs::rename(source, target);
    if cfg!(windows) {
        for delay_ms in [25, 50, 100, 200, 400, 800] {
            if !matches!(&result, Err(e) if matches!(e.raw_os_error(), Some(5 | 32 | 33))) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
            result = fs::rename(source, target);
        }
    }
    result
}

fn is_retryable_remove_error(err: &io::Error) -> bool {
    cfg!(windows) && matches!(err.raw_os_error(), Some(5 | 32 | 33 | 145))
}

pub(crate) fn is_symlink_or_junction(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return true;
        }
    }
    false
}

/// Remove a file with brief Windows sharing-violation retries.
pub(crate) fn remove_file_with_retry(path: &Path) -> io::Result<()> {
    let mut result = fs::remove_file(path);
    for delay_ms in [25, 50, 100] {
        match &result {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) if is_retryable_remove_error(e) => {
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                result = fs::remove_file(path);
            }
            Err(_) => break,
        }
    }
    match result {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// Remove a directory tree or symlink/junction without traversing into a junction target,
/// retrying briefly on transient Windows share/access violations.
pub(crate) fn remove_dir_all_with_retry(path: &Path) -> io::Result<()> {
    let remove_once = || -> io::Result<()> {
        let meta = match fs::symlink_metadata(path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e),
        };
        if is_symlink_or_junction(&meta) {
            #[cfg(windows)]
            {
                // Directory junctions/symlinks must be removed via RemoveDirectory, never traversed.
                return fs::remove_dir(path).or_else(|_| fs::remove_file(path));
            }
            #[cfg(not(windows))]
            {
                return fs::remove_file(path);
            }
        }
        if meta.is_file() {
            return fs::remove_file(path);
        }
        fs::remove_dir_all(path)
    };
    let mut result = remove_once();
    for delay_ms in [25, 50, 100] {
        match &result {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) if is_retryable_remove_error(e) => {
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                result = remove_once();
            }
            Err(_) => break,
        }
    }
    match result {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{fs::OpenOptions, os::windows::fs::OpenOptionsExt, time::Duration};

    #[test]
    fn locked_destination_is_preserved_and_transient_lock_can_clear() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("staged");
        let target = dir.path().join("published");
        fs::write(&source, b"new").unwrap();
        fs::write(&target, b"old").unwrap();
        let handle = OpenOptions::new()
            .read(true)
            .share_mode(1) // FILE_SHARE_READ only
            .open(&target)
            .unwrap();
        assert!(rename_with_retry(&source, &target).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"old");
        assert_eq!(fs::read(&source).unwrap(), b"new");

        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            drop(handle);
        });
        rename_with_retry(&source, &target).unwrap();
        release.join().unwrap();
        assert_eq!(fs::read(target).unwrap(), b"new");
    }
}
