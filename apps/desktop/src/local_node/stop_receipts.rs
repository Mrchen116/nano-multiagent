use super::{LocalAdminCommand, LocalAdminResult};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

// Config paths partition workspaces (including Solo and stable LAN identities) and isolated
// desktop homes. Receipts expire with this host process. Lifecycle writes are serialized by
// the workspace lock, including supervisor, tray and background starts.
static STOPPED: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Default::default);

#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn normalize_windows_key(raw: &str) -> PathBuf {
    let stripped = if let Some(unc) = raw
        .strip_prefix(r"\\?\UNC\")
        .or_else(|| raw.strip_prefix(r"\\?\unc\"))
    {
        format!(r"\\{unc}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.to_string()
    };
    PathBuf::from(stripped.replace('/', r"\").to_lowercase())
}

fn receipt_key(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        normalize_windows_key(&path.to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        path.to_owned()
    }
}

pub(crate) fn forget(path: &Path) {
    STOPPED.lock().unwrap().remove(&receipt_key(path));
}

pub(super) fn before_command(path: &Path, command: LocalAdminCommand, action: Option<&str>) {
    if matches!(command, LocalAdminCommand::Connect | LocalAdminCommand::Config)
        || (command == LocalAdminCommand::Lifecycle
            && matches!(action, Some("start" | "restart" | "stop")))
    {
        forget(path);
    }
}

pub(super) fn after_stop(path: &Path, result: &LocalAdminResult) {
    if result.ok && result.body["running"] == false {
        STOPPED.lock().unwrap().insert(receipt_key(path));
    }
}

pub(crate) fn confirmed(path: &Path) -> bool {
    STOPPED.lock().unwrap().contains(&receipt_key(path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stop_requires_confirmation_and_expires_before_restart() {
        let path = Path::new("stop-receipt-test/config.yaml");
        let mut result = LocalAdminResult {
            ok: true,
            status: 200,
            body: json!({"running": false}),
        };
        after_stop(path, &result);
        assert!(confirmed(path));
        assert!(!confirmed(Path::new("other/config.yaml")));
        before_command(path, LocalAdminCommand::Lifecycle, Some("start"));
        assert!(!confirmed(path));
        after_stop(path, &result);
        before_command(path, LocalAdminCommand::Lifecycle, Some("stop"));
        result.ok = false;
        after_stop(path, &result);
        assert!(!confirmed(path));
        result.ok = true;
        result.body = json!({"running": true});
        after_stop(path, &result);
        assert!(!confirmed(path));
    }

    #[test]
    fn windows_receipt_keys_normalize_case_separators_and_verbatim_prefixes() {
        let expected = normalize_windows_key(r"C:\Users\Alice\Solo\config.yaml");
        assert_eq!(
            normalize_windows_key("c:/users/alice/solo/config.yaml"),
            expected
        );
        assert_eq!(
            normalize_windows_key(r"\\?\C:\Users\ALICE\Solo\config.yaml"),
            expected
        );
        assert_eq!(
            normalize_windows_key(r"\\?\UNC\Server\Share\config.yaml"),
            normalize_windows_key(r"\\server\share\config.yaml")
        );
    }
}
