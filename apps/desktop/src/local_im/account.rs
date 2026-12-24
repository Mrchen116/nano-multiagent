#[cfg(target_os = "macos")]
use std::process::Command;

fn is_generic_os_account_name(candidate: &str) -> bool {
    matches!(
        candidate.trim().to_ascii_lowercase().as_str(),
        ""
            | "root"
            | "daemon"
            | "nobody"
            | "guest"
            | "system"
            | "administrator"
            | "system administrator"
            | "defaultaccount"
            | "wdagutilityaccount"
            | "本机用户"
            | "local user"
    )
}

/// Best-effort read of the signed-in OS user's human-friendly display name (macOS Full Name or OS username)
/// so the local personal workspace greets the user by their real name rather than a synthetic placeholder.
pub(crate) fn detect_os_user_display_name() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = Command::new("/usr/bin/id").arg("-F").output() {
            if output.status.success() {
                if let Ok(full_name) = String::from_utf8(output.stdout) {
                    let trimmed = full_name.trim();
                    if !is_generic_os_account_name(trimmed) {
                        return Some(trimmed.chars().take(80).collect());
                    }
                }
            }
        }
    }
    for key in ["USER", "USERNAME", "LOGNAME"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !is_generic_os_account_name(trimmed) {
                return Some(trimmed.chars().take(80).collect());
            }
        }
    }
    None
}
