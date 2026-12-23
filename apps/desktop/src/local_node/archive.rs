use super::platform::{configure_hidden_command, standalone_node_rel_path};
use super::publish_seed_directory;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

pub(super) fn create_seed_directory(path: &Path) -> Result<(), String> {
    fs::create_dir_all(path).map_err(|e| format!("Create seed directory {}: {e}", path.display()))
}

pub(super) fn mark_seed_ready(root: &Path, contents: &[u8]) -> Result<(), String> {
    let path = root.join(".ready");
    fs::write(&path, contents).map_err(|e| format!("Write seed marker {}: {e}", path.display()))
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
        if target.join(".ready").is_file() {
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
        if !target.join(".ready").is_file() {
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
    let result = publish_seed_directory(&link, target);
    if result.is_err() {
        let _ = fs::remove_dir(&link);
    }
    result
}

pub(crate) fn extract_tar_gz(archive: &Path, dest: &Path) -> Result<(), String> {
    extract_tar_members(archive, dest, &[])
}

pub(super) fn extract_tar_members(archive: &Path, dest: &Path, members: &[&str]) -> Result<(), String> {
    let tar_bin = if cfg!(target_os = "windows") {
        PathBuf::from(r"C:\Windows\System32\tar.exe")
    } else {
        PathBuf::from("/usr/bin/tar")
    };
    let program = if tar_bin.is_file() {
        tar_bin
    } else {
        PathBuf::from("tar")
    };
    let mut cmd = Command::new(program);
    configure_hidden_command(&mut cmd);
    let out = cmd
        .arg("-xzf")
        .arg(archive)
        .arg("-C")
        .arg(dest)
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
