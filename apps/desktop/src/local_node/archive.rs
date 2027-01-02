use super::platform::{
    configure_hidden_command, normalize_windows_verbatim_path, resolve_windows_system_binary,
    standalone_node_rel_path,
};
use super::publish_seed_directory;
use serde_json::Value;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

pub(super) fn create_seed_directory(path: &Path) -> Result<(), String> {
    fs::create_dir_all(path).map_err(|e| format!("Create seed directory {}: {e}", path.display()))
}

pub(super) fn mark_seed_ready(root: &Path, contents: &[u8]) -> Result<(), String> {
    let path = root.join(".ready");
    fs::write(&path, contents).map_err(|e| format!("Write seed marker {}: {e}", path.display()))
}

/// Verify that a cached runtime slot has `.ready`, a Node binary, and intact `dependencies.json` links.
pub(crate) fn is_runtime_slot_healthy(target: &Path) -> bool {
    if !target.join(".ready").is_file() || !target.join(standalone_node_rel_path()).is_file() {
        return false;
    }
    if target.join("NODE-LICENSE").is_file()
        && (!target.join("layout.mjs").is_file() || !target.join("dependencies.json").is_file())
    {
        return false;
    }
    let deps_path = target.join("dependencies.json");
    if deps_path.is_file() {
        let Ok(raw) = fs::read_to_string(&deps_path) else {
            return false;
        };
        let Ok(Value::Object(edges)) = serde_json::from_str::<Value>(&raw) else {
            return false;
        };
        for edge in edges.keys() {
            if !target.join(edge).exists() {
                return false;
            }
        }
    }
    true
}

/// Move aside a broken runtime directory or remove a dangling link/junction before publishing a fresh runtime.
pub(crate) fn retire_broken_runtime_slot(runtimes_dir: &Path, target: &Path) -> Result<(), String> {
    let meta = match fs::symlink_metadata(target) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Ok(m) => m,
        Err(e) => {
            return Err(format!(
                "Inspect broken runtime slot {}: {e}",
                target.display()
            ))
        }
    };
    if crate::file_io::is_symlink_or_junction(&meta) {
        return crate::file_io::remove_dir_all_with_retry(target)
            .map_err(|e| format!("Remove broken runtime link {}: {e}", target.display()));
    }
    let broken = runtimes_dir.join(format!(".broken-runtime-{}", uuid::Uuid::new_v4()));
    crate::file_io::rename_with_retry(target, &broken).map_err(|e| {
        format!(
            "Quarantine broken runtime slot {} to {}: {e}",
            target.display(),
            broken.display()
        )
    })?;
    let _ = crate::file_io::remove_dir_all_with_retry(&broken);
    Ok(())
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
        if is_runtime_slot_healthy(target) {
            return Ok(());
        }
        // Hold the shared `runtimes/<sha>.publish-lock` lease so Node's `update-worker`
        // and background GC never race this extraction or publication.
        let _publication = super::PublicationLock::acquire(target).map_err(|e| match self {
            Self::InstallerSeed if e.kind() != io::ErrorKind::Other => {
                format!("Create runtime directory in {}: {e}", runtimes_dir.display())
            }
            _ => format!("Cannot lock runtime {}: {e}", target.display()),
        })?;
        if is_runtime_slot_healthy(target) {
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
        if !is_runtime_slot_healthy(target) {
            retire_broken_runtime_slot(runtimes_dir, target)?;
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
    if let Some(parent) = target.parent() {
        if !is_runtime_slot_healthy(target) {
            retire_broken_runtime_slot(parent, target)?;
        }
    }
    let result = publish_seed_directory(&link, target);
    if result.is_err() {
        let _ = fs::remove_dir(&link);
    }
    result
}

pub(crate) fn extract_tar_gz(archive: &Path, dest: &Path) -> Result<(), String> {
    extract_tar_members(archive, dest, &[])
}

/// Extract a `.zip` archive using Windows inbox `bsdtar` (`tar.exe -xf`, without `-z`) or POSIX `tar`/`unzip`.
pub(crate) fn extract_zip(archive: &Path, dest: &Path) -> Result<(), String> {
    let work_dir = if cfg!(target_os = "windows") {
        normalize_windows_verbatim_path(dest.to_path_buf())
    } else {
        dest.to_path_buf()
    };
    let archive_arg = if cfg!(target_os = "windows") {
        normalize_windows_verbatim_path(archive.to_path_buf())
    } else {
        archive.to_path_buf()
    };
    let program = if cfg!(target_os = "windows") {
        resolve_windows_system_binary("tar.exe")
    } else {
        let posix_tar = PathBuf::from("/usr/bin/tar");
        if posix_tar.is_file() {
            posix_tar
        } else {
            PathBuf::from("tar")
        }
    };
    let mut cmd = Command::new(program);
    configure_hidden_command(&mut cmd);
    let out = cmd
        .current_dir(&work_dir)
        .arg("-xf")
        .arg(&archive_arg)
        .output()
        .map_err(|e| format!("Extract zip {} to {}: {e}", archive.display(), dest.display()))?;
    if !out.status.success() {
        return Err(format!(
            "Extract zip {} to {}: tar extraction failed: {}",
            archive.display(),
            dest.display(),
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}

pub(super) fn extract_tar_members(archive: &Path, dest: &Path, members: &[&str]) -> Result<(), String> {
    for member in members {
        if member.is_empty()
            || member.starts_with('-')
            || Path::new(member).is_absolute()
            || Path::new(member).components().any(|c| {
                matches!(
                    c,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Err(format!("Refusing unsafe tar member path: {member}"));
        }
    }
    let program = if cfg!(target_os = "windows") {
        resolve_windows_system_binary("tar.exe")
    } else {
        let posix_tar = PathBuf::from("/usr/bin/tar");
        if posix_tar.is_file() {
            posix_tar
        } else {
            PathBuf::from("tar")
        }
    };
    // Stream the archive over stdin and pass `dest` via wide CreateProcessW `current_dir`
    // so Windows inbox `tar.exe` (narrow ANSI argv) handles arbitrary Unicode paths cleanly.
    let file = fs::File::open(archive)
        .map_err(|e| format!("Extract {} to {}: {e}", archive.display(), dest.display()))?;
    let work_dir = if cfg!(target_os = "windows") {
        normalize_windows_verbatim_path(dest.to_path_buf())
    } else {
        dest.to_path_buf()
    };
    let mut cmd = Command::new(program);
    configure_hidden_command(&mut cmd);
    let out = cmd
        .current_dir(&work_dir)
        .stdin(Stdio::from(file))
        .args(["-xzf", "-"])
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
