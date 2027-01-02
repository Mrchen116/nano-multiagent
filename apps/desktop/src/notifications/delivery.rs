use super::dismiss::{permission_toast_tag, DeliveredNotificationMeta, DismissFilter};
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

/// Unified OS Notification Center access guard shared by delivery, dismissal, and stale cleanup.
pub(crate) fn os_notification_center_allowed(
    paths: &DesktopPaths,
    respect_suppress_env: bool,
) -> bool {
    if respect_suppress_env
        && std::env::var("CREWDEN_SUPPRESS_OS_NOTIFICATIONS").as_deref() == Ok("1")
    {
        return false;
    }
    let isolated = paths.is_isolated_autostart();
    #[cfg(target_os = "macos")]
    {
        let bundle_id = macos_notify::bundle_identifier();
        super::dismiss::is_macos_bundle_allowed(isolated, bundle_id.as_deref())
    }
    #[cfg(target_os = "windows")]
    {
        super::dismiss::is_windows_notification_allowed(isolated)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = isolated;
        false
    }
}

pub(crate) fn delivered_notification_summaries(paths: &DesktopPaths) -> Vec<serde_json::Value> {
    if !os_notification_center_allowed(paths, false) {
        return Vec::new();
    }
    #[cfg(target_os = "macos")]
    {
        macos_notify::delivered_notification_summaries()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Vec::new()
    }
}

pub(crate) fn clear_stale_notifications(paths: &DesktopPaths, current: Option<&ActiveDaemonSession>) {
    if !os_notification_center_allowed(paths, false) {
        return;
    }
    let scope = current.map(ActiveDaemonSession::notification_scope);
    #[cfg(target_os = "macos")]
    macos_notify::clear_stale(scope.as_deref());
    #[cfg(target_os = "windows")]
    if let Err(e) = windows_notify::clear_stale(paths, scope.as_deref()) {
        crate::config::append_host_log(
            Some(paths),
            "WARN",
            &format!("Could not clear desktop toast history: {e}"),
        );
    }
}

fn delivered_notification_meta(
    active: &ActiveDaemonSession,
    item: &DesktopNotificationRecord,
) -> DeliveredNotificationMeta {
    let request_id = item
        .request_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let permission_tag = request_id.as_deref().map(permission_toast_tag);
    DeliveredNotificationMeta {
        scope: active.notification_scope(),
        route: item.target_route.clone(),
        kind: (!item.kind.trim().is_empty()).then(|| item.kind.clone()),
        request_id,
        permission_tag,
    }
}

pub(super) fn deliver_os_notification(
    host: &crate::host_server::HostSharedState,
    active: &ActiveDaemonSession,
    item: &DesktopNotificationRecord,
) {
    let is_zero_unread_alert = !host
        .notification_center
        .has_unread_for_route(&item.target_route);
    let meta = delivered_notification_meta(active, item);
    host.with_notification_session(active, || {
        host.ui_bridge.request_taskbar_attention(
            Some(item.target_route.as_str()),
            is_zero_unread_alert,
            Some(&meta),
        );
    });
    let popup_mode = super::preferences::effective_notification_popup_mode(host);
    if !popup_mode.allows_os_popup(&item.kind) {
        return;
    }
    #[cfg(test)]
    host.notification_center.record_delivered_notification(item.clone());
    if !os_notification_center_allowed(&host.paths, true) {
        return;
    }
    host.with_notification_session(active, || {
        let link = active.notification_link(&item.target_route);
        #[cfg(target_os = "macos")]
        macos_notify::send_native_notification(
            &item.title,
            &item.body,
            link.as_str(),
            &item.kind,
            item.request_id.as_deref(),
        );
        #[cfg(target_os = "windows")]
        windows_notify::send_native_toast(
            &host.paths,
            &item.title,
            &item.body,
            link.as_str(),
            &active.notification_scope(),
            &item.target_route,
            item.request_id.as_deref(),
        );
    });
}

pub(super) fn dismiss_notifications(
    host: &crate::host_server::HostSharedState,
    active: &ActiveDaemonSession,
    filter: DismissFilter,
) {
    #[cfg(test)]
    host.notification_center.record_dismiss_filter(filter.clone());
    host.with_notification_session(active, || {
        host.ui_bridge.dismiss_taskbar_attention(&filter);
    });
    if !os_notification_center_allowed(&host.paths, true) {
        return;
    }
    host.with_notification_session(active, || {
        #[cfg(target_os = "macos")]
        macos_notify::dismiss_matching(&filter);
        #[cfg(target_os = "windows")]
        if let Err(e) = windows_notify::dismiss_matching(&host.paths, &filter) {
            crate::config::append_host_log(
                Some(&host.paths),
                "WARN",
                &format!("Could not dismiss desktop toast history: {e}"),
            );
        }
    });
}

/// Remove a hidden conversation from the unread badge total and withdraw all its OS banners.
pub(super) fn handle_conversation_hidden(
    host: &crate::host_server::HostSharedState,
    active: &ActiveDaemonSession,
    scope: &str,
    cid: &str,
) {
    host.with_notification_session(active, || {
        host.notification_center
            .remove_conversation(cid, host.ui_bridge.as_ref());
    });
    dismiss_notifications(
        host,
        active,
        DismissFilter::ConversationAll {
            scope: scope.to_string(),
            conversation_id: cid.to_string(),
        },
    );
}

/// Respect an explicit client-side language choice persisted on this machine so
/// notification stream reconnects never overwrite the native menu language.
pub(crate) fn apply_stream_locale_if_unset(
    host_state: &crate::host_server::HostSharedState,
    ui: &dyn super::DesktopUiBridge,
    server_locale: &str,
) {
    let explicit_display_locale = host_state
        .host_config
        .read()
        .unwrap()
        .display_locale
        .clone();
    if explicit_display_locale.is_none() {
        ui.set_locale(server_locale);
    }
}
