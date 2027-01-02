#[cfg(windows)]
use super::installer::{start_windows_upgrade, start_windows_upgrade_with_parent_pid};
use super::{node_rel_path, publish_version};
use crate::config::{DesktopCliOptions, DesktopPaths};
use std::fs;
use tempfile::tempdir;

#[cfg(target_os = "windows")]
#[test]
fn windows_upgrade_reopens_desktop_only_after_successful_setup() {
    use std::time::{Duration, Instant};

    let dir = tempdir().unwrap();
    let setup = dir.path().join("Test Setup.cmd");
    let desktop = dir.path().join("Test Desktop.cmd");
    let reopened = dir.path().join("reopened");
    fs::write(&desktop, "@echo off\r\necho opened>\"%~dp0reopened\"\r\n").unwrap();

    for exit_code in [2, 4, 0] {
        fs::write(&setup, format!("@if not \"%*\"==\"/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NORESTARTAPPLICATIONS\" exit /b 99\r\n@exit /b {exit_code}\r\n")).unwrap();
        // A cancelled or failed setup must never try to start a desktop, even
        // if the installed path is missing after an interrupted overwrite.
        let missing = dir.path().join("missing desktop.exe");
        let target = if exit_code == 0 { &desktop } else { &missing };
        let mut helper = start_windows_upgrade(&setup, target).unwrap();
        assert_eq!(helper.wait().unwrap().code(), Some(exit_code));
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    while !reopened.is_file() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(25));
    }
    assert!(
        reopened.is_file(),
        "successful update did not reopen the desktop"
    );
    fs::remove_file(&setup).unwrap();
    assert!(start_windows_upgrade(&setup, &desktop).is_err());
}

#[cfg(target_os = "windows")]
#[test]
fn windows_upgrade_recovers_rolled_back_desktop_only_when_parent_host_already_exited() {
    use std::process::Command;
    use std::time::{Duration, Instant};

    let dir = tempdir().unwrap();
    let setup = dir.path().join("Fail Setup.cmd");
    // Start-Process does not wait for the restored desktop. Each case needs
    // its own marker so we never delete a file while cmd.exe is writing it.
    let restored_desktop = |scenario: &str| {
        let root = dir.path().join(scenario);
        fs::create_dir(&root).unwrap();
        let desktop = root.join("Restored Desktop.cmd");
        fs::write(&desktop, "@echo off\r\necho opened>\"%~dp0reopened\"\r\n").unwrap();
        (desktop, root.join("reopened"))
    };
    fs::write(&setup, "@exit /b 4\r\n").unwrap();

    // 1. Parent host still alive -> failed setup must NOT launch desktop even when file exists.
    let (desktop, alive_marker) = restored_desktop("alive");
    let mut alive_helper =
        start_windows_upgrade_with_parent_pid(&setup, &desktop, std::process::id()).unwrap();
    assert_eq!(alive_helper.wait().unwrap().code(), Some(4));
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        !alive_marker.is_file(),
        "failed setup must not launch desktop while initiating host is still running"
    );

    // 2. Parent host is alive when the helper starts (pinning its OS handle) and is stopped
    // by Setup before Setup exits non-zero -> helper observes `$parent.HasExited == true` and
    // reopens the rolled-back desktop while still reporting Setup's non-zero exit code.
    let mut live_parent = Command::new("cmd.exe")
        .args(["/C", "ping -n 30 127.0.0.1 >nul"])
        .spawn()
        .unwrap();
    let live_pid = live_parent.id();
    let stop_and_fail_setup = dir.path().join("Stop And Fail Setup.cmd");
    fs::write(
        &stop_and_fail_setup,
        format!("@taskkill /PID {live_pid} /T /F >nul 2>&1\r\n@exit /b 4\r\n"),
    )
    .unwrap();
    let (desktop, reopened) = restored_desktop("stopped");
    let mut stopped_helper =
        start_windows_upgrade_with_parent_pid(&stop_and_fail_setup, &desktop, live_pid).unwrap();
    assert_eq!(stopped_helper.wait().unwrap().code(), Some(4));
    let _ = live_parent.wait();

    let deadline = Instant::now() + Duration::from_secs(10);
    while !reopened.is_file() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(25));
    }
    assert!(
        reopened.is_file(),
        "failed setup after stopping parent host did not reopen rolled-back desktop"
    );

    // 3. Parent host already exited before helper could open its handle (`$parent -eq $null`).
    let (desktop, reopened) = restored_desktop("exited");
    let mut dead_helper =
        start_windows_upgrade_with_parent_pid(&setup, &desktop, live_pid).unwrap();
    assert_eq!(dead_helper.wait().unwrap().code(), Some(4));
    let deadline = Instant::now() + Duration::from_secs(10);
    while !reopened.is_file() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(25));
    }
    assert!(
        reopened.is_file(),
        "failed setup with already-exited parent host did not reopen rolled-back desktop"
    );
}

#[test]
fn publish_version_reports_exact_missing_file_and_os_error() {
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    fs::create_dir_all(paths.desktop_home.join("versions")).unwrap();
    let target = paths.desktop_home.join("versions").join("a".repeat(64));

    // Missing runtime node binary while index.html exists.
    let stage_no_rt = tmp.path().join("stage-no-rt");
    fs::create_dir_all(stage_no_rt.join("ui/frontend")).unwrap();
    fs::write(stage_no_rt.join("ui/frontend/index.html"), b"<html></html>").unwrap();
    let err_rt = publish_version(&stage_no_rt, &target, &paths)
        .err()
        .expect("expected publish_version to fail when runtime is missing");
    assert!(
        err_rt.contains("Staged version bundle is missing required file")
            && err_rt.contains(node_rel_path()),
        "expected missing runtime path in error, got: {err_rt}"
    );
    assert!(
        !err_rt.contains("ui/frontend/index.html"),
        "missing runtime error should not misreport index.html: {err_rt}"
    );

    // Missing ui/frontend/index.html while runtime node binary exists.
    let stage_no_ui = tmp.path().join("stage-no-ui");
    let node_path = stage_no_ui.join(node_rel_path());
    fs::create_dir_all(node_path.parent().unwrap()).unwrap();
    fs::write(&node_path, b"node").unwrap();
    let err_ui = publish_version(&stage_no_ui, &target, &paths)
        .err()
        .expect("expected publish_version to fail when index.html is missing");
    assert!(
        err_ui.contains("Staged version bundle is missing required file")
            && err_ui.contains("ui/frontend/index.html"),
        "expected missing index.html path in error, got: {err_ui}"
    );
}
