#[cfg(target_os = "macos")]
use crate::config::home_dir;
use crate::config::{write_private_json, DesktopPaths};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
#[cfg(target_os = "macos")]
use std::path::PathBuf;

#[cfg(target_os = "macos")]
const MACOS_PLIST_LABEL: &str = "work.crewden.desktop";

#[cfg(any(target_os = "windows", test))]
const WINDOWS_RUN_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(any(target_os = "windows", test))]
const WINDOWS_STARTUP_APPROVED_RUN_SUBKEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
#[cfg(any(target_os = "windows", test))]
const WINDOWS_RUN_VALUE_NAME: &str = "CrewdenDesktop";

/// Decode Windows `Explorer\StartupApproved\Run` status bytes.
///
/// Windows preserves the `CurrentVersion\Run` entry when a user disables login startup in Task
/// Manager or Settings and writes an odd status byte (`0x01`, `0x03`, `0x07`, ...) at index 0.
#[cfg(any(target_os = "windows", test))]
fn is_windows_startup_approved_bytes(bytes: &[u8]) -> bool {
    bytes.first().map(|status| (status & 1) == 0).unwrap_or(true)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TestAutostartMarker {
    enabled: bool,
    executable: String,
    args: Vec<String>,
}

#[cfg(target_os = "macos")]
fn macos_plist_path(paths: &DesktopPaths) -> Option<PathBuf> {
    if let Some(ref test_dir) = paths.test_autostart_dir {
        return Some(test_dir.join(format!("{}.plist", MACOS_PLIST_LABEL)));
    }
    home_dir().map(|h| {
        h.join("Library")
            .join("LaunchAgents")
            .join(format!("{}.plist", MACOS_PLIST_LABEL))
    })
}

#[cfg(target_os = "macos")]
fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn ignore_missing(result: std::io::Result<()>) -> Result<(), String> {
    match result {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => other.map_err(|err| err.to_string()),
    }
}

/// Configure or remove the Crewden Desktop `--background` login item without interrupting live tasks.
pub fn set_desktop_login_autostart(
    paths: &DesktopPaths,
    exe_path: &Path,
    enabled: bool,
) -> Result<(), String> {
    if let Some(ref test_dir) = paths.test_autostart_dir {
        let marker_path = test_dir.join("desktop-login-autostart.json");
        if enabled {
            write_private_json(
                &marker_path,
                &TestAutostartMarker {
                    enabled: true,
                    executable: exe_path.to_string_lossy().to_string(),
                    args: vec!["--background".to_string()],
                },
            )?;
        } else {
            ignore_missing(fs::remove_file(&marker_path))?;
        }
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let plist_path =
            macos_plist_path(paths).ok_or_else(|| "Cannot resolve LaunchAgents path".to_string())?;
        if enabled {
            if let Some(parent) = plist_path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let plist = format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{exe}</string>
    <string>--background</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
"#,
                label = MACOS_PLIST_LABEL,
                exe = xml_escape(&exe_path.to_string_lossy()),
            );
            fs::write(&plist_path, plist).map_err(|e| e.to_string())?;
        } else {
            ignore_missing(fs::remove_file(&plist_path))?;
        }
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (run_key, _) = hkcu
            .create_subkey(WINDOWS_RUN_SUBKEY)
            .map_err(|e| e.to_string())?;
        if enabled {
            let cmd = format!("\"{}\" --background", exe_path.to_string_lossy());
            run_key
                .set_value(WINDOWS_RUN_VALUE_NAME, &cmd)
                .map_err(|e| e.to_string())?;
        } else {
            ignore_missing(run_key.delete_value(WINDOWS_RUN_VALUE_NAME))?;
        }
        match hkcu.open_subkey_with_flags(WINDOWS_STARTUP_APPROVED_RUN_SUBKEY, KEY_SET_VALUE) {
            Ok(approved_key) => {
                ignore_missing(approved_key.delete_value(WINDOWS_RUN_VALUE_NAME))?;
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(err.to_string()),
        }
        return Ok(());
    }

    #[allow(unreachable_code)]
    Ok(())
}

/// Read whether Crewden Desktop `--background` login autostart is currently registered.
pub fn get_desktop_login_autostart(paths: &DesktopPaths) -> bool {
    if let Some(ref test_dir) = paths.test_autostart_dir {
        return test_dir.join("desktop-login-autostart.json").is_file();
    }

    #[cfg(target_os = "macos")]
    {
        return macos_plist_path(paths)
            .map(|p| p.is_file())
            .unwrap_or(false);
    }

    #[cfg(target_os = "windows")]
    {
        use winreg::enums::*;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let has_run_entry = hkcu
            .open_subkey(WINDOWS_RUN_SUBKEY)
            .and_then(|run_key| run_key.get_value::<String, _>(WINDOWS_RUN_VALUE_NAME))
            .map(|cmd| !cmd.trim().is_empty())
            .unwrap_or(false);
        if !has_run_entry {
            return false;
        }
        if let Ok(approved_key) = hkcu.open_subkey(WINDOWS_STARTUP_APPROVED_RUN_SUBKEY) {
            if let Ok(raw) = approved_key.get_raw_value(WINDOWS_RUN_VALUE_NAME) {
                if !is_windows_startup_approved_bytes(&raw.bytes) {
                    return false;
                }
            }
        }
        return true;
    }

    #[allow(unreachable_code)]
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_startup_approved_bytes_respect_even_enabled_and_odd_disabled_flags() {
        assert_eq!(
            WINDOWS_RUN_SUBKEY,
            r"Software\Microsoft\Windows\CurrentVersion\Run"
        );
        assert_eq!(
            WINDOWS_STARTUP_APPROVED_RUN_SUBKEY,
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
        );
        assert_eq!(WINDOWS_RUN_VALUE_NAME, "CrewdenDesktop");
        assert!(is_windows_startup_approved_bytes(&[]));
        assert!(is_windows_startup_approved_bytes(&[0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
        assert!(is_windows_startup_approved_bytes(&[0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
        assert!(is_windows_startup_approved_bytes(&[0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
        assert!(!is_windows_startup_approved_bytes(&[
            0x03, 0, 0, 0, 0x80, 0x51, 0x01, 0x99, 0x10, 0x20, 0xdb, 0x01
        ]));
        assert!(!is_windows_startup_approved_bytes(&[0x01, 0, 0, 0]));
        assert!(!is_windows_startup_approved_bytes(&[0x07, 0, 0, 0]));
    }

    #[test]
    fn test_autostart_marker_roundtrip_toggles_cleanly() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
            isolated_root: Some(dir.path().join("iso")),
            ..Default::default()
        })
        .expect("resolve paths");
        paths.test_autostart_dir = Some(dir.path().to_path_buf());
        let fake_exe = dir.path().join("CrewdenDesktop.exe");

        assert!(!get_desktop_login_autostart(&paths));
        set_desktop_login_autostart(&paths, &fake_exe, true).expect("enable autostart");
        assert!(get_desktop_login_autostart(&paths));
        set_desktop_login_autostart(&paths, &fake_exe, false).expect("disable autostart");
        assert!(!get_desktop_login_autostart(&paths));
        // Disabling a second time must remain idempotent when marker is already absent.
        set_desktop_login_autostart(&paths, &fake_exe, false).expect("idempotent disable");
    }
}
