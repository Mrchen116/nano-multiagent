use std::path::{Path, PathBuf};
use std::process::Command;

pub(crate) fn configure_hidden_command(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = cmd;
}

pub(crate) fn node_rel_path() -> &'static str {
    if cfg!(target_os = "windows") {
        "runtime/node.exe"
    } else {
        "runtime/bin/node"
    }
}

pub(crate) fn standalone_node_rel_path() -> &'static str {
    if cfg!(target_os = "windows") {
        "node.exe"
    } else {
        "bin/node"
    }
}

/// Resolve an inbox Windows `System32` utility via `%SystemRoot%` / `%WINDIR%` instead of hardcoded `C:\Windows`.
pub(crate) fn resolve_windows_system_binary_with_env(
    name: &str,
    system_root: Option<&str>,
    windir: Option<&str>,
    exists: impl Fn(&Path) -> bool,
) -> PathBuf {
    let exe_name = if name.to_ascii_lowercase().ends_with(".exe") {
        name.to_string()
    } else {
        format!("{name}.exe")
    };
    let root = system_root
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| windir.map(str::trim).filter(|s| !s.is_empty()))
        .unwrap_or(r"C:\Windows");
    let trimmed = root.trim_end_matches(['\\', '/']);
    let candidate = PathBuf::from(format!(r"{trimmed}\System32\{exe_name}"));
    if exists(&candidate) {
        candidate
    } else {
        PathBuf::from(exe_name)
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn resolve_windows_system_binary(name: &str) -> PathBuf {
    let system_root = std::env::var("SystemRoot").ok();
    let windir = std::env::var("WINDIR").ok();
    resolve_windows_system_binary_with_env(
        name,
        system_root.as_deref(),
        windir.as_deref(),
        |p| p.is_file(),
    )
}

/// Strip Win32 verbatim prefixes (`\\?\C:\...` -> `C:\...`, `\\?\UNC\server\share` -> `\\server\share`)
/// so shell APIs, `.NET Framework 4.0` hosts, and UI payloads receive standard paths.
pub(crate) fn strip_windows_verbatim_prefix(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        if rest.len() > 4
            && rest
                .as_bytes()
                .get(..4)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"UNC\\"))
        {
            return format!(r"\\{}", &rest[4..]);
        }
        if rest.as_bytes().get(1) == Some(&b':')
            && rest.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
            && matches!(rest.as_bytes().get(2), None | Some(b'\\' | b'/'))
        {
            return rest.to_string();
        }
    }
    raw.to_string()
}

pub(crate) fn normalize_windows_verbatim_path(path: PathBuf) -> PathBuf {
    let raw = path.to_string_lossy();
    if raw.starts_with(r"\\?\") {
        let stripped = strip_windows_verbatim_prefix(&raw);
        if stripped != raw.as_ref() {
            return PathBuf::from(stripped);
        }
    }
    path
}
