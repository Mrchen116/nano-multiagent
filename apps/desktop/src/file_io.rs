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
