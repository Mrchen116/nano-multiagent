//! Stage on the application's volume. Only the waiting copy of the old
//! executable may swap bundles, once the resident host has actually exited.
use std::{
    ffi::CString,
    fs, io,
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::Duration,
};
use tempfile::TempDir;

const HELPER: &str = "--finish-mac-update";
const APP: &str = "Crewden.app";

fn run(cmd: &mut Command) -> io::Result<()> {
    let result = cmd.output()?;
    if result.status.success() {
        Ok(())
    } else {
        Err(io::Error::other(format!(
            "{:?}: {}",
            cmd.get_program(),
            String::from_utf8_lossy(&result.stderr)
        )))
    }
}

fn installed_app() -> io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    if !exe.ends_with("Crewden.app/Contents/MacOS/crewden-desktop") {
        return Err(io::Error::other(
            "Not running from an installed Crewden.app",
        ));
    }
    Ok(exe.ancestors().nth(3).unwrap().to_owned())
}

fn validate(app: &Path, version: &str) -> io::Result<()> {
    if !app.symlink_metadata()?.is_dir()
        || !app
            .join("Contents/MacOS/crewden-desktop")
            .symlink_metadata()?
            .is_file()
    {
        return Err(io::Error::other("Invalid app layout"));
    }
    for (key, expected) in [
        ("CFBundleIdentifier", "work.crewden.desktop"),
        ("CFBundleExecutable", "crewden-desktop"),
        ("CFBundleVersion", &version[..version.len().min(32)]),
    ] {
        let out = Command::new("/usr/bin/plutil")
            .args(["-extract", key, "raw"])
            .arg(app.join("Contents/Info.plist"))
            .output()?;
        if !out.status.success() || out.stdout.trim_ascii_end() != expected.as_bytes() {
            return Err(io::Error::other(format!("Unexpected {key}")));
        }
    }
    run(Command::new("/usr/bin/codesign")
        .args(["--verify", "--strict"])
        .arg(app))
}

// Only a validated application may fall back to a manual install.
pub(crate) enum Prepared {
    Automatic(TempDir),
    Manual(io::Error),
}

fn stage(source: &Path, version: &str) -> io::Result<Prepared> {
    validate(source, version)?;
    let copy = || -> io::Result<TempDir> {
        let app = installed_app()?;
        let dir = tempfile::Builder::new()
            .prefix(".crewden-update-")
            .tempdir_in(app.parent().unwrap())?;
        run(Command::new("/usr/bin/ditto")
            .arg(source)
            .arg(dir.path().join(APP)))?;
        Ok(dir)
    };
    match copy() {
        Ok(dir) => {
            validate(&dir.path().join(APP), version)?;
            Ok(Prepared::Automatic(dir))
        }
        Err(err) => Ok(Prepared::Manual(err)),
    }
}

pub(crate) fn prepare(dmg: &Path, version: &str) -> io::Result<Prepared> {
    let mount = tempfile::tempdir()?;
    run(Command::new("/usr/bin/hdiutil")
        .args([
            "attach",
            "-readonly",
            "-nobrowse",
            "-noautoopen",
            "-mountpoint",
        ])
        .arg(mount.path())
        .arg(dmg))?;
    let staged = stage(&mount.path().join(APP), version);
    run(Command::new("/usr/bin/hdiutil")
        .arg("detach")
        .arg(mount.path()))?;
    staged
}

pub(crate) fn launch(prepared: Prepared, marker: &Path) -> io::Result<()> {
    let dir = match prepared {
        Prepared::Automatic(dir) => dir,
        Prepared::Manual(err) => return Err(err),
    };
    let mut cmd = Command::new(std::env::current_exe()?);
    cmd.arg(HELPER)
        .arg(dir.path())
        .arg(marker)
        .arg(std::process::id().to_string());
    if let Some(root) = crate::config::DesktopCliOptions::parse_from(std::env::args())
        .ok()
        .and_then(|cli| cli.isolated_root)
    {
        cmd.arg(root.canonicalize()?);
    }
    use std::io::Read;
    let mut child = cmd.stdout(std::process::Stdio::piped()).spawn()?;
    let mut ready = [0];
    child.stdout.take().unwrap().read_exact(&mut ready)?;
    if ready != [1] {
        return Err(io::Error::other("Update helper did not start"));
    }
    let _ = dir.keep();
    Ok(())
}

fn swap(a: &Path, b: &Path) -> io::Result<()> {
    let a = CString::new(a.as_os_str().as_bytes())?;
    let b = CString::new(b.as_os_str().as_bytes())?;
    // Both paths are live C strings and the staged directory is on this volume.
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

pub(crate) fn finish_if_requested() -> io::Result<bool> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(HELPER.as_ref()) {
        return Ok(false);
    }
    let app = installed_app()?;
    let dir = PathBuf::from(args.next().ok_or(io::ErrorKind::InvalidInput)?);
    let marker = PathBuf::from(args.next().ok_or(io::ErrorKind::InvalidInput)?);
    let pid: i32 = args
        .next()
        .and_then(|s| s.to_str()?.parse().ok())
        .ok_or(io::ErrorKind::InvalidInput)?;
    let root = args.next();
    if dir.parent() != app.parent()
        || !dir
            .file_name()
            .unwrap()
            .as_bytes()
            .starts_with(b".crewden-update-")
        || !dir.symlink_metadata()?.is_dir()
        || marker.extension().is_none_or(|ext| ext != "manual-install")
        || pid <= 1
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    // Only accept a handoff from the running copy of this executable.
    let mut buf = [0u8; 4096];
    let len = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    if unsafe { libc::getppid() } != pid
        || len <= 0
        || &buf[..len as usize] != std::env::current_exe()?.as_os_str().as_bytes()
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    use std::io::Write;
    io::stdout().write_all(&[1])?;
    io::stdout().flush()?;
    let staged = dir.join(APP);
    let reopen = || {
        let mut cmd = Command::new("/usr/bin/open");
        cmd.arg("-n").arg(&app);
        if let Some(root) = &root {
            cmd.args(["--args", "--isolated-root"]).arg(root);
        }
        run(&mut cmd)
    };
    for _ in 0..600 {
        if unsafe { libc::getppid() } != pid {
            if replace_and_reopen(&app, &staged, reopen)? {
                let _ = fs::remove_file(marker);
            }
            fs::remove_dir_all(dir)?;
            return Ok(true);
        }
        thread::sleep(Duration::from_millis(100));
    }
    fs::remove_dir_all(dir)?;
    Err(io::ErrorKind::TimedOut.into())
}

// On rollback failure propagate the error before the caller cleans up the old bundle.
fn replace_and_reopen(
    app: &Path,
    staged: &Path,
    reopen: impl Fn() -> io::Result<()>,
) -> io::Result<bool> {
    if swap(app, staged).is_ok() {
        if reopen().is_ok() {
            return Ok(true);
        }
        swap(app, staged)?;
    }
    reopen()?;
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn invalid_bundle_never_reaches_manual_install() {
        let tmp = tempfile::tempdir().unwrap();
        let source = tmp.path().join(APP);
        let contents = source.join("Contents");
        fs::create_dir_all(contents.join("MacOS")).unwrap();
        fs::write(contents.join("MacOS/crewden-desktop"), b"unsigned").unwrap();
        fs::write(
            contents.join("Info.plist"),
            r#"<?xml version="1.0"?>
          <plist version="1.0"><dict>
          <key>CFBundleIdentifier</key><string>work.crewden.desktop</string>
          <key>CFBundleExecutable</key><string>crewden-desktop</string>
          <key>CFBundleVersion</key><string>2.9.0</string>
          </dict></plist>"#,
        )
        .unwrap();
        assert!(stage(&source, "2.9.1")
            .err()
            .unwrap()
            .to_string()
            .contains("CFBundleVersion"));
        assert!(stage(&source, "2.9.0")
            .err()
            .unwrap()
            .to_string()
            .contains("codesign"));
    }

    #[test]
    fn rejected_launch_restores_and_reopens_original_bundle() {
        let tmp = tempfile::tempdir().unwrap();
        let app = tmp.path().join(APP);
        let staged = tmp.path().join("new");
        fs::create_dir(&app).unwrap();
        fs::write(app.join("old"), []).unwrap();
        fs::create_dir(&staged).unwrap();
        let attempts = Cell::new(0);
        let installed = replace_and_reopen(&app, &staged, || {
            attempts.set(attempts.get() + 1);
            if app.join("old").is_file() {
                Ok(())
            } else {
                Err(io::ErrorKind::PermissionDenied.into())
            }
        })
        .unwrap();
        assert!(!installed);
        assert_eq!(attempts.get(), 2);
        assert!(app.join("old").is_file());
    }
}
