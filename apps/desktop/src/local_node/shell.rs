use super::platform::normalize_windows_verbatim_path;
#[cfg(any(target_os = "windows", test))]
use super::platform::strip_windows_verbatim_prefix;
use crate::config::{append_private_jsonl, DesktopPaths};
use serde_json::json;
use std::path::Path;
#[cfg(target_os = "macos")]
use std::process::Command;

/// Normalize a local path for Win32 shell APIs (`ILCreateFromPathW`, `ShellExecuteW`, `explorer.exe`):
/// strip `\\?\` verbatim prefixes and convert forward slashes `/` to backslashes `\`.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn normalize_windows_shell_path(raw_path: &Path) -> String {
    strip_windows_verbatim_prefix(&raw_path.to_string_lossy()).replace('/', "\\")
}

/// Invoke `ShellExecuteW` on a short-lived COM STA thread using `PCWSTR::null()` (default registered verb)
/// so MSIX/UWP handlers and non-`"open"` ProgIds resolve reliably without MTA apartment conflicts.
#[cfg(target_os = "windows")]
pub(crate) fn shell_execute_windows_sta(
    target: &str,
    parameters: Option<&str>,
) -> Result<(), isize> {
    use windows::{
        core::{HSTRING, PCWSTR},
        Win32::{
            System::Com::{
                CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
            },
            UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        },
    };

    let target_owned = target.to_string();
    let params_owned = parameters.map(str::to_string);
    std::thread::spawn(move || -> Result<(), isize> {
        unsafe {
            let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            let should_uninit = hr.is_ok();
            let file = HSTRING::from(target_owned.as_str());
            let params_h = params_owned.as_deref().map(HSTRING::from);
            let params_ptr = params_h
                .as_ref()
                .map(|p| PCWSTR::from_raw(p.as_ptr()))
                .unwrap_or(PCWSTR::null());
            let instance = ShellExecuteW(
                None,
                PCWSTR::null(),
                &file,
                params_ptr,
                PCWSTR::null(),
                SW_SHOWNORMAL,
            );
            if should_uninit {
                CoUninitialize();
            }
            let code = instance.0 as isize;
            if code <= 32 {
                Err(code)
            } else {
                Ok(())
            }
        }
    })
    .join()
    .unwrap_or(Err(0))
}

#[cfg(target_os = "windows")]
pub(crate) fn open_or_reveal_windows_path(resolved_path: &Path, reveal: bool) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::System::SystemInformation::GetWindowsDirectoryW;

    let win_path = normalize_windows_shell_path(resolved_path);

    if !reveal {
        return shell_execute_windows_sta(&win_path, None).map_err(|code| {
            format!("ShellExecuteW failed to open {} (code {})", win_path, code)
        });
    }

    // SHOpenFolderAndSelectItems natively handles spaces, commas, and UNC shares without
    // explorer.exe command-line comma splitting. Run on a short-lived STA thread so COM
    // apartment initialization never conflicts with MTA worker threads.
    let wide: Vec<u16> = std::ffi::OsStr::new(&win_path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let sh_ok = std::thread::spawn(move || -> bool {
        #[link(name = "ole32.dll", kind = "raw-dylib", modifiers = "+verbatim")]
        extern "system" {
            fn CoInitializeEx(pv_reserved: *const core::ffi::c_void, dw_coinit: u32) -> i32;
            fn CoUninitialize();
        }
        #[link(name = "shell32.dll", kind = "raw-dylib", modifiers = "+verbatim")]
        extern "system" {
            fn ILCreateFromPathW(psz_path: *const u16) -> *mut core::ffi::c_void;
            fn ILFree(pidl: *mut core::ffi::c_void);
            fn SHOpenFolderAndSelectItems(
                pidl_folder: *const core::ffi::c_void,
                cidl: u32,
                apidl: *const *const core::ffi::c_void,
                dw_flags: u32,
            ) -> i32;
        }
        const COINIT_APARTMENTTHREADED: u32 = 0x2;
        const COINIT_DISABLE_OLE1DDE: u32 = 0x4;
        unsafe {
            let hr_init = CoInitializeEx(
                std::ptr::null(),
                COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
            );
            if hr_init < 0 {
                return false;
            }
            let pidl = ILCreateFromPathW(wide.as_ptr());
            let opened = if !pidl.is_null() {
                let hr = SHOpenFolderAndSelectItems(pidl, 0, std::ptr::null(), 0);
                ILFree(pidl);
                hr >= 0
            } else {
                false
            };
            CoUninitialize();
            opened
        }
    })
    .join()
    .unwrap_or(false);

    if sh_ok {
        return Ok(());
    }

    // Fallback for root drives (e.g. `C:\`) where no parent item PIDL can be selected.
    let mut win_dir = [0u16; 260];
    let len = unsafe { GetWindowsDirectoryW(Some(&mut win_dir)) } as usize;
    if len == 0 || len >= win_dir.len() {
        return Err("Unable to resolve Windows directory for Explorer".to_string());
    }
    let explorer = format!(
        "{}\\explorer.exe",
        String::from_utf16_lossy(&win_dir[..len])
    );
    let params = format!("/select,\"{}\"", win_path);
    shell_execute_windows_sta(&explorer, Some(&params))
        .map_err(|code| format!("Explorer failed to reveal {} (code {})", win_path, code))
}

/// Safely open or reveal a verified local path in Finder / Explorer without shell interpolation.
pub fn open_or_reveal_workspace_path(
    paths: &DesktopPaths,
    resolved_path: &Path,
    reveal: bool,
) -> Result<(), String> {
    let normalized_buf = normalize_windows_verbatim_path(resolved_path.to_path_buf());
    let resolved_path = normalized_buf.as_path();
    append_private_jsonl(
        &paths.open_actions_log_path(),
        &json!({
            "action": if reveal { "reveal" } else { "open" },
            "path": resolved_path.to_string_lossy(),
        }),
    );
    if std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() == Ok("1") {
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("/usr/bin/open");
        if reveal {
            cmd.arg("-R");
        }
        cmd.arg(resolved_path);
        cmd.status().map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        return open_or_reveal_windows_path(resolved_path, reveal);
    }

    #[allow(unreachable_code)]
    Ok(())
}

fn open_external_url_inner(
    paths: &DesktopPaths,
    raw_url: &str,
    redact_query_and_fragment: bool,
) -> Result<(), String> {
    let parsed = url::Url::parse(raw_url.trim()).map_err(|_| "Invalid external URL".to_string())?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Only http:// and https:// URLs may be opened externally".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.host_str().is_none() {
        return Err("External URL must include a valid host without embedded credentials".to_string());
    }
    let clean = parsed.as_str().to_string();
    if redact_query_and_fragment {
        let mut redacted = parsed.clone();
        redacted.set_query(None);
        redacted.set_fragment(None);
        append_private_jsonl(
            &paths.open_actions_log_path(),
            &json!({
                "action": "external_url",
                "url": redacted.as_str(),
                "redacted": true,
            }),
        );
    } else {
        append_private_jsonl(
            &paths.open_actions_log_path(),
            &json!({
                "action": "external_url",
                "url": &clean,
            }),
        );
    }
    if std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() == Ok("1") {
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("/usr/bin/open")
            .arg(&clean)
            .status()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        return shell_execute_windows_sta(&clean, None).map_err(|code| {
            format!(
                "Failed to open external URL in default browser (code {})",
                code
            )
        });
    }

    #[allow(unreachable_code)]
    Ok(())
}

/// Safely open an external `http(s)://` link in the OS default browser with zero IM credentials.
pub fn open_external_url(paths: &DesktopPaths, raw_url: &str) -> Result<(), String> {
    open_external_url_inner(paths, raw_url, false)
}

/// Open an external `http(s)://` link (such as an OAuth URL) while stripping query and fragment from `open-actions.jsonl`.
pub fn open_external_url_redacted(paths: &DesktopPaths, raw_url: &str) -> Result<(), String> {
    open_external_url_inner(paths, raw_url, true)
}

const BLOCKED_EXTERNAL_APP_SCHEMES: &[&str] = &[
    "http",
    "https",
    "file",
    "javascript",
    "data",
    "blob",
    "vbscript",
    "about",
    "chrome",
    "edge",
    "tauri",
    "asset",
    "ms-msdt",
    "search-ms",
    "smb",
    "ftp",
];

/// Open a user-confirmed external app protocol URL (e.g. `mailto:`, `tel:`, `slack:`) via the OS handler.
/// Strictly blocks dangerous internal/script/file schemes and logs every invocation.
pub fn open_external_scheme_url(paths: &DesktopPaths, raw_url: &str) -> Result<(), String> {
    let trimmed = raw_url.trim();
    let parsed = url::Url::parse(trimmed).map_err(|_| "Invalid external protocol URL".to_string())?;
    let scheme = parsed.scheme().to_ascii_lowercase();
    if scheme.is_empty() || BLOCKED_EXTERNAL_APP_SCHEMES.contains(&scheme.as_str()) {
        return Err(format!("Unsupported or blocked external protocol: {scheme}:"));
    }
    let clean = parsed.as_str().to_string();
    append_private_jsonl(
        &paths.open_actions_log_path(),
        &json!({
            "action": "external_scheme",
            "scheme": &scheme,
            "url": &clean,
        }),
    );
    if std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() == Ok("1") {
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("/usr/bin/open")
            .arg(&clean)
            .status()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        return shell_execute_windows_sta(&clean, None).map_err(|code| {
            format!("Failed to open external protocol URL (code {})", code)
        });
    }

    #[allow(unreachable_code)]
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::DesktopCliOptions;

    #[test]
    fn open_external_url_redacted_strips_query_and_fragment_from_open_actions_log() {
        let tmp = tempfile::tempdir().unwrap();
        let cli = DesktopCliOptions {
            isolated_root: Some(tmp.path().join("iso")),
            ..Default::default()
        };
        let paths = DesktopPaths::resolve(&cli).unwrap();
        std::env::set_var("CREWDEN_SUPPRESS_OS_OPEN", "1");

        open_external_url_redacted(
            &paths,
            "https://im.example.test/im/v1/auth/oauth/google/start?client=desktop&desktop_nonce=secret_nonce_123456&invite_code=INV-999#frag",
        )
        .unwrap();

        let log = std::fs::read_to_string(paths.open_actions_log_path()).unwrap();
        assert!(log.contains("https://im.example.test/im/v1/auth/oauth/google/start"));
        assert!(log.contains("\"redacted\":true"));
        assert!(!log.contains("secret_nonce_123456"));
        assert!(!log.contains("INV-999"));
        assert!(!log.contains("#frag"));
    }
}
