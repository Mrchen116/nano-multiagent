use super::{LocalAdminCommand, LocalAdminResult};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

// Config paths partition workspaces (including Solo and stable LAN identities) and isolated
// desktop homes. Receipts expire with this host process. Lifecycle writes are serialized by
// the workspace lock, including supervisor, tray and background starts.
static STOPPED: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Default::default);

pub(crate) fn forget(path: &Path) {
    STOPPED.lock().unwrap().remove(path);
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
        STOPPED.lock().unwrap().insert(path.to_owned());
    }
}

pub(crate) fn confirmed(path: &Path) -> bool {
    STOPPED.lock().unwrap().contains(path)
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
}
