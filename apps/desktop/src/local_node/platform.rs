use std::path::PathBuf;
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
