use super::DesktopNotificationRecord;
use crate::config::{sha256_hex, DesktopPaths, StoredSessionEntry};
#[cfg(target_os = "macos")]
use super::macos_notify;
#[cfg(target_os = "windows")]
use super::windows_notify;

#[derive(Debug, Clone)]
pub struct ActiveDaemonSession {
    pub storage_key: String,
    pub im_origin: String,
    pub session: StoredSessionEntry,
}

impl ActiveDaemonSession {
    pub(crate) fn same_principal(&self, other: &Self) -> bool {
        self.storage_key == other.storage_key && self.session.user_id == other.session.user_id
    }

    pub(crate) fn notification_link(&self, route: &str) -> url::Url {
        let mut link = url::Url::parse("crewden-desktop://open").unwrap();
        link.query_pairs_mut()
            .append_pair("notification_scope", &self.notification_scope())
            .append_pair("route", route);
        link
    }

    pub(crate) fn notification_scope(&self) -> String {
        sha256_hex(format!("{}\0{}", self.storage_key, self.session.user_id).as_bytes())
    }
}

pub(super) fn matches_notification_scope(link: Option<&str>, expected: Option<&str>) -> bool {
    link.and_then(|raw| crate::config::parse_notification_link(raw).ok().flatten())
        .is_some_and(|(scope, _)| Some(scope.as_str()) == expected)
}

pub(crate) fn clear_stale_notifications(paths: &DesktopPaths, current: Option<&ActiveDaemonSession>) {
    // Isolated hosts must not modify the installed application's Notification Center.
    if paths.is_isolated_autostart() {
        return;
    }
    let scope = current.map(ActiveDaemonSession::notification_scope);
    #[cfg(target_os = "macos")]
    macos_notify::clear_stale(scope.as_deref());
    #[cfg(target_os = "windows")]
    if let Err(e) = windows_notify::clear_stale(paths, scope.as_deref()) {
        crate::config::append_host_log(Some(paths), "WARN", &format!("Could not clear desktop toast history: {e}"));
    }
}

pub(super) fn deliver_os_notification(
    host: &crate::host_server::HostSharedState,
    active: &ActiveDaemonSession,
    item: &DesktopNotificationRecord,
) {
    if std::env::var("CREWDEN_SUPPRESS_OS_NOTIFICATIONS").as_deref() == Ok("1") {
        return;
    }
    host.with_notification_session(active, || {
        let link = active.notification_link(&item.target_route);
        #[cfg(target_os = "macos")]
        macos_notify::send_native_notification(&item.title, &item.body, link.as_str());
        #[cfg(target_os = "windows")]
        windows_notify::send_native_toast(&host.paths, &item.title, &item.body, link.as_str());
    });
}
