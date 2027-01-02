use super::assets::file_sha256;
#[cfg(windows)]
use super::platform::configure_hidden_command;
use crate::config::{append_private_jsonl, DesktopPaths};
use serde_json::json;
use std::path::Path;
#[cfg(windows)]
use std::{path::PathBuf, process::Stdio};
use std::process::Command;

#[cfg(target_os = "windows")]
pub(super) fn start_windows_upgrade(installer: &Path, desktop: &Path) -> Result<std::process::Child, String> {
    start_windows_upgrade_with_parent_pid(installer, desktop, std::process::id())
}

#[cfg(target_os = "windows")]
pub(super) fn start_windows_upgrade_with_parent_pid(
    installer: &Path,
    desktop: &Path,
    parent_pid: u32,
) -> Result<std::process::Child, String> {
    use std::io::{BufRead, BufReader};

    // Setup closes this host during overwrite. A sibling of Setup can wait for its
    // exit code and reopen the installed executable in the original user context.
    // If Setup exits non-zero only after stopping this host, Inno Setup rolls back
    // the previous executable; reopen it so the user is not left without a running app.
    let system_root = std::env::var_os("SystemRoot").ok_or("Missing Windows system directory")?;
    let mut cmd = Command::new(
        PathBuf::from(system_root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"),
    );
    configure_hidden_command(&mut cmd);
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        r#"
$ErrorActionPreference = 'Stop'
$parent = $null
$setup = $null
if ($env:CREWDEN_UPGRADE_PARENT_PID) {
    try {
        $parent = [System.Diagnostics.Process]::GetProcessById([int]$env:CREWDEN_UPGRADE_PARENT_PID)
        # Eagerly open the OS process handle before Setup runs so PID reuse cannot alias another process.
        $null = $parent.Handle
    } catch {
        if ($parent) { $parent.Dispose() }
        $parent = $null
    }
}
try {
    $setup = [System.Diagnostics.Process]::Start($env:CREWDEN_UPGRADE_INSTALLER, '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NORESTARTAPPLICATIONS')
    [Console]::Out.WriteLine('started')
    $setup.WaitForExit()
    if ($setup.ExitCode -eq 0) {
        Start-Process -FilePath $env:CREWDEN_UPGRADE_DESKTOP
    } else {
        $parentExited = if ($null -eq $parent) { $true } else { try { $parent.HasExited } catch { $true } }
        if ($parentExited -and (Test-Path -LiteralPath $env:CREWDEN_UPGRADE_DESKTOP -PathType Leaf)) {
            try { Start-Process -FilePath $env:CREWDEN_UPGRADE_DESKTOP } catch {}
        }
    }
    exit $setup.ExitCode
} finally {
    if ($setup) { $setup.Dispose() }
    if ($parent) { $parent.Dispose() }
}
"#,
    ])
    .env("CREWDEN_UPGRADE_INSTALLER", installer)
    .env("CREWDEN_UPGRADE_DESKTOP", desktop)
    .env("CREWDEN_UPGRADE_PARENT_PID", parent_pid.to_string())
    .stdin(Stdio::null())
    .stdout(Stdio::piped());
    let mut helper = cmd
        .spawn()
        .map_err(|e| format!("Failed to start upgrade: {e}"))?;
    let mut ack = String::new();
    BufReader::new(helper.stdout.take().expect("piped helper stdout"))
        .read_line(&mut ack)
        .map_err(|e| format!("Failed to confirm installer launch: {e}"))?;
    if ack.trim_end() != "started" {
        return Err("Windows could not open the verified installer".to_string());
    }
    Ok(helper)
}

/// Re-verify SHA-256 of a downloaded Desktop platform installer (`.dmg` or `.exe`) before opening it.
pub(crate) fn verify_downloaded_installer(
    paths: &DesktopPaths,
    installer_path: &Path,
    expected_sha256: &str,
) -> Result<(), String> {
    if !installer_path.is_file() {
        return Err("Installer file does not exist".to_string());
    }
    let actual_sha = file_sha256(installer_path)
        .map_err(|e| format!("Failed to read installer {}: {e}", installer_path.display()))?;
    if actual_sha != expected_sha256 {
        return Err("Installer integrity check failed".to_string());
    }
    append_private_jsonl(
        &paths.open_actions_log_path(),
        &json!({
            "action": "launch_installer",
            "path": installer_path.to_string_lossy(),
            "sha256": expected_sha256,
        }),
    );
    Ok(())
}

pub(crate) fn launch_platform_installer(installer_path: &Path) -> Result<Option<std::process::Child>, String> {
    if std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() == Ok("1") {
        return Ok(None);
    }

    #[cfg(target_os = "macos")]
    {
        let status = Command::new("/usr/bin/open")
            .arg(installer_path)
            .status()
            .map_err(|e| format!("Failed to open disk image: {e}"))?;
        if !status.success() { return Err("Could not open installer".into()); }
        return Ok(None);
    }

    #[cfg(target_os = "windows")]
    {
        let desktop = std::env::current_exe().map_err(|e| e.to_string())?;
        return start_windows_upgrade(installer_path, &desktop).map(Some);
    }

    #[allow(unreachable_code)]
    Ok(None)
}
