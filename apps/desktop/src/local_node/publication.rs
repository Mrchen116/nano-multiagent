use super::archive::run_bundle_layout;
use super::node_rel_path;
use crate::config::DesktopPaths;
use serde_json::Value;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::time::SystemTime;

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

pub(super) fn seed_version_root(paths: &DesktopPaths, sha: &str) -> Result<PathBuf, String> {
    if sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid seed SHA-256".into());
    }
    Ok(paths.desktop_home.join("versions").join(sha))
}

pub(crate) const PUBLICATION_LEASE_STALE_SECS: u64 = 10;

// Match the proper-lockfile lease used by Node's prepareDesktopUpdate.
pub(crate) fn publication_expired(path: &Path) -> io::Result<bool> {
    let Some(meta) = plain_metadata(path)? else { return Ok(false) };
    expired_directory(&meta)
}

fn expired_directory(meta: &fs::Metadata) -> io::Result<bool> {
    Ok(meta.is_dir() && !crate::file_io::is_symlink_or_junction(meta)
        && meta.modified()?.elapsed().is_ok_and(|age| age > std::time::Duration::from_secs(PUBLICATION_LEASE_STALE_SECS)))
}

/// Safely remove an expired empty `*.publish-lock` directory without racing a live publisher.
pub(crate) fn reclaim_expired_publication_lock(lock_path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{
                FileDispositionInfo, SetFileInformationByHandle, DELETE,
                FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
                FILE_READ_ATTRIBUTES,
            },
        };
        let Ok(file) = fs::File::options()
            .access_mode(DELETE.0 | FILE_READ_ATTRIBUTES.0)
            .share_mode(3)
            .custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0)
            .open(lock_path)
        else {
            return false;
        };
        let Ok(meta) = file.metadata() else {
            return false;
        };
        if !matches!(expired_directory(&meta), Ok(true)) {
            return false;
        }
        let info = FILE_DISPOSITION_INFO { DeleteFile: true };
        unsafe {
            SetFileInformationByHandle(
                HANDLE(file.as_raw_handle()),
                FileDispositionInfo,
                std::ptr::from_ref(&info).cast(),
                std::mem::size_of_val(&info) as u32,
            )
            .is_ok()
        }
    }
    #[cfg(unix)]
    {
        if !matches!(publication_expired(lock_path), Ok(true)) {
            return false;
        }
        fs::remove_dir(lock_path).is_ok()
    }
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

fn ensure_staged_bundle_file(stage: &Path, rel: &str) -> Result<(), String> {
    let path = stage.join(rel);
    match fs::metadata(&path) {
        Ok(meta) if meta.is_file() => Ok(()),
        Ok(_) => Err(format!(
            "Staged version bundle is missing required file {} (path exists but is not a regular file)",
            path.display()
        )),
        Err(err) => Err(format!(
            "Staged version bundle is missing required file {} ({err})",
            path.display()
        )),
    }
}

// Caller holds versions.lock through publication and final verification.
pub(crate) fn publish_version(stage: &Path, target: &Path, paths: &DesktopPaths) -> Result<PublicationLock, String> {
    ensure_staged_bundle_file(stage, node_rel_path())?;
    ensure_staged_bundle_file(stage, "ui/frontend/index.html")?;
    let sha = target.file_name().and_then(|s| s.to_str()).unwrap_or_default();
    if seed_version_root(paths, sha)? != target {
        return Err("Invalid version directory".into());
    }
    let lock = PublicationLock::acquire(target)
        .map_err(|e| format!("Cannot lock version {}: {e}", target.display()))?;
    if let Some(meta) = plain_metadata(target).map_err(|e| e.to_string())? {
        let manifest = target.join(".release-manifest.json");
        if !meta.is_dir() || verify_ready_version_bundle_deep(target) {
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

fn is_sha256_dirname(root: &Path) -> Option<&str> {
    let name = root.file_name()?.to_str()?;
    (name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit())).then_some(name)
}

/// Verify that a staged or active version root contains a valid `.ready`, Node runtime,
/// SPA `ui/frontend/index.html`, and `runtime/layout.mjs` when `workspaces.json` is present.
pub fn verify_ready_ui_version_root(root: &Path) -> bool {
    let ready_path = root.join(".ready");
    if !(root.parent().is_some_and(|dir| plain_metadata(dir).is_ok())
        && matches!(plain_metadata(root), Ok(Some(m)) if m.is_dir())
        && matches!(plain_metadata(&ready_path), Ok(Some(m)) if m.is_file())
        && root.join(node_rel_path()).is_file()
        && root.join("ui/frontend/index.html").is_file())
    {
        return false;
    }
    if let Some(expected_sha) = is_sha256_dirname(root) {
        let Ok(raw_ready) = fs::read_to_string(&ready_path) else {
            return false;
        };
        if !raw_ready.trim().eq_ignore_ascii_case(expected_sha) {
            return false;
        }
    }
    if root.join("workspaces.json").is_file() && !root.join("runtime/layout.mjs").is_file() {
        return false;
    }
    true
}

/// Deep integrity check for a published version slot: runs `layout.mjs verify` whenever
/// the full Node app (`apps/node/lib/cli.js`) and `workspaces.json` are present.
pub fn verify_ready_version_bundle_deep(root: &Path) -> bool {
    verify_ready_version_bundle_deep_with_tools(root, None)
}

pub(crate) fn verify_ready_version_bundle_deep_with_tools(
    root: &Path,
    override_tools: Option<(&Path, &Path)>,
) -> bool {
    if !verify_ready_ui_version_root(root) {
        return false;
    }
    if !root.join("apps/node/lib/cli.js").is_file() || !root.join("workspaces.json").is_file() {
        return true;
    }
    let default_node = root.join(node_rel_path());
    let default_layout = root.join("runtime/layout.mjs");
    let (node_bin, layout) = override_tools.unwrap_or((&default_node, &default_layout));
    if !node_bin.is_file() || !layout.is_file() {
        return false;
    }
    run_bundle_layout(node_bin, layout, "verify", &[root])
        .is_ok_and(|out| out.status.success())
}

pub(crate) fn publish_seed_directory(stage: &Path, target: &Path) -> Result<(), String> {
    crate::file_io::rename_with_retry(stage, target).map_err(|e| {
        format!("Rename seed directory {} to {}: {e}", stage.display(), target.display())
    })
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
