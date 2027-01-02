//! Pure cross-platform OS notification dismissal matching, route parsing, and Windows toast tagging.

use super::classification::non_empty_str;
use super::unread::compute_conversation_row_unread;
use crate::config::sha256_hex;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
#[cfg(any(target_os = "windows", test))]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(any(target_os = "windows", test))]
use std::sync::OnceLock;
use url::Url;

#[cfg(any(target_os = "macos", test))]
pub(crate) const MACOS_PRODUCTION_BUNDLE_ID: &str = "work.crewden.desktop";
const MAX_TRACKED_PERMISSION_MESSAGES: usize = 128;

#[cfg(any(target_os = "windows", test))]
static TOAST_BOOT_PREFIX: OnceLock<String> = OnceLock::new();
#[cfg(any(target_os = "windows", test))]
static TOAST_TAG_SEQ: AtomicU64 = AtomicU64::new(1);

/// Determine whether a macOS process is permitted to access `NSUserNotificationCenter`.
///
/// Production bundle IDs under `--isolated-root` are always blocked to protect the installed app,
/// while distinct non-production test bundle IDs remain allowed for isolated end-to-end verification.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn is_macos_bundle_allowed(is_isolated: bool, bundle_id: Option<&str>) -> bool {
    let Some(bid) = bundle_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    if is_isolated && bid == MACOS_PRODUCTION_BUNDLE_ID {
        return false;
    }
    true
}

/// Determine whether a Windows process is permitted to access WinRT `ToastNotificationManager`.
///
/// Windows toasts share the fixed production AUMID, so isolated hosts must never touch it.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn is_windows_notification_allowed(is_isolated: bool) -> bool {
    !is_isolated
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum NotificationRouteTarget {
    ConversationMain { conversation_id: String },
    ConversationThread { conversation_id: String, thread_root_id: String },
    JoinRequests,
    Other,
}

fn percent_decode_segment(segment: &str) -> String {
    let bytes = segment.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| segment.to_string())
}

/// Parse an app-relative notification `route` using `url::Url` with RFC 3986 percent-decoding.
pub(crate) fn parse_notification_route_target(route: &str) -> NotificationRouteTarget {
    let trimmed = route.trim();
    if !trimmed.starts_with('/') || trimmed.starts_with("//") {
        return NotificationRouteTarget::Other;
    }
    let Ok(parsed) = Url::parse(&format!("https://crewden.invalid{trimmed}")) else {
        return NotificationRouteTarget::Other;
    };
    let segments: Vec<String> = parsed
        .path_segments()
        .map(|iter| {
            iter.filter(|s| !s.is_empty())
                .map(percent_decode_segment)
                .collect()
        })
        .unwrap_or_default();

    if segments.first().map(String::as_str) != Some("chat") {
        return NotificationRouteTarget::Other;
    }

    if segments.len() == 1 {
        let is_join_requests = parsed
            .query_pairs()
            .any(|(k, v)| k == "join_requests" && !v.trim().is_empty() && v.trim() != "0");
        return if is_join_requests {
            NotificationRouteTarget::JoinRequests
        } else {
            NotificationRouteTarget::Other
        };
    }

    let cid = segments[1].trim().to_string();
    if cid.is_empty() {
        return NotificationRouteTarget::Other;
    }
    let thread_root = parsed
        .query_pairs()
        .find_map(|(k, v)| (k == "thread").then(|| v.trim().to_string()))
        .filter(|s| !s.is_empty());

    match thread_root {
        Some(thread_root_id) => NotificationRouteTarget::ConversationThread {
            conversation_id: cid,
            thread_root_id,
        },
        None => NotificationRouteTarget::ConversationMain {
            conversation_id: cid,
        },
    }
}

/// Lightweight metadata extracted from a delivered OS notification (never stores message body).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeliveredNotificationMeta {
    pub scope: String,
    pub route: String,
    pub kind: Option<String>,
    pub request_id: Option<String>,
    pub permission_tag: Option<String>,
}

impl DeliveredNotificationMeta {
    /// Return true when this banner represents a pending tool permission approval rather than
    /// a regular unread message/mention/reply notification.
    pub fn is_permission(&self) -> bool {
        self.kind.as_deref() == Some("chat_permission")
            || self.request_id.is_some()
            || self
                .permission_tag
                .as_deref()
                .is_some_and(|tag| tag.starts_with("p-"))
    }
}

/// Authoritative per-conversation unread breakdown from `/im/v1/sync` or `/im/v1/conversations`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConversationUnreadSnapshot {
    pub has_main_unread: bool,
    pub has_thread_unread: bool,
}

/// Declarative OS Notification Center dismissal predicate scoped to one `(storage_key, user_id)`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DismissFilter {
    ConversationAll {
        scope: String,
        conversation_id: String,
    },
    ConversationMain {
        scope: String,
        conversation_id: String,
    },
    ConversationThread {
        scope: String,
        conversation_id: String,
        thread_root_id: String,
    },
    PermissionRequest {
        scope: String,
        conversation_id: String,
        request_id: String,
    },
    JoinRequests {
        scope: String,
    },
    ReconcileUnreadConversations {
        scope: String,
        conversations: HashMap<String, ConversationUnreadSnapshot>,
    },
}

impl DismissFilter {
    /// Return the principal notification scope targeted by this dismissal filter.
    pub fn scope(&self) -> &str {
        match self {
            Self::ConversationAll { scope, .. }
            | Self::ConversationMain { scope, .. }
            | Self::ConversationThread { scope, .. }
            | Self::PermissionRequest { scope, .. }
            | Self::JoinRequests { scope }
            | Self::ReconcileUnreadConversations { scope, .. } => scope,
        }
    }

    /// Return whether `meta` should be dismissed by this filter.
    pub fn matches(&self, meta: &DeliveredNotificationMeta) -> bool {
        if meta.scope != self.scope() {
            return false;
        }
        let target = parse_notification_route_target(&meta.route);
        match self {
            Self::ConversationAll { conversation_id, .. } => {
                if meta.is_permission() {
                    return false;
                }
                match target {
                    NotificationRouteTarget::ConversationMain {
                        conversation_id: cid,
                    }
                    | NotificationRouteTarget::ConversationThread {
                        conversation_id: cid,
                        ..
                    } => cid == *conversation_id,
                    _ => false,
                }
            }
            Self::ConversationMain { conversation_id, .. } => {
                if meta.is_permission() {
                    return false;
                }
                match target {
                    NotificationRouteTarget::ConversationMain {
                        conversation_id: cid,
                    } => cid == *conversation_id,
                    _ => false,
                }
            }
            Self::ConversationThread {
                conversation_id,
                thread_root_id,
                ..
            } => {
                if meta.is_permission() {
                    return false;
                }
                match target {
                    NotificationRouteTarget::ConversationThread {
                        conversation_id: cid,
                        thread_root_id: root,
                    } => cid == *conversation_id && root == *thread_root_id,
                    _ => false,
                }
            }
            Self::PermissionRequest {
                conversation_id,
                request_id,
                ..
            } => {
                let same_conv = match target {
                    NotificationRouteTarget::ConversationMain {
                        conversation_id: cid,
                    }
                    | NotificationRouteTarget::ConversationThread {
                        conversation_id: cid,
                        ..
                    } => cid == *conversation_id,
                    _ => false,
                };
                if !same_conv {
                    return false;
                }
                if meta.request_id.as_deref() == Some(request_id.as_str()) {
                    return true;
                }
                let expected_tag = permission_toast_tag(request_id);
                meta.permission_tag.as_deref() == Some(expected_tag.as_str())
            }
            Self::JoinRequests { .. } => matches!(target, NotificationRouteTarget::JoinRequests),
            Self::ReconcileUnreadConversations { conversations, .. } => match target {
                NotificationRouteTarget::ConversationMain { conversation_id } => {
                    match conversations.get(&conversation_id) {
                        None => true,
                        Some(snap) => !meta.is_permission() && !snap.has_main_unread,
                    }
                }
                NotificationRouteTarget::ConversationThread {
                    conversation_id, ..
                } => match conversations.get(&conversation_id) {
                    None => true,
                    Some(snap) => !meta.is_permission() && !snap.has_thread_unread,
                },
                NotificationRouteTarget::JoinRequests | NotificationRouteTarget::Other => false,
            },
        }
    }
}

#[cfg(any(target_os = "windows", test))]
fn windows_conversation_message_group(scope: &str, conversation_id: &str) -> String {
    let hash = sha256_hex(format!("{scope}\0{conversation_id}").as_bytes());
    format!("c-{}", &hash[..24])
}

#[cfg(any(target_os = "windows", test))]
fn windows_conversation_permission_group(scope: &str, conversation_id: &str) -> String {
    let hash = sha256_hex(format!("{scope}\0perm\0{conversation_id}").as_bytes());
    format!("p-{}", &hash[..24])
}

#[cfg(any(target_os = "windows", test))]
fn windows_join_requests_group(scope: &str) -> String {
    let hash = sha256_hex(format!("{scope}\0join_requests").as_bytes());
    format!("j-{}", &hash[..24])
}

/// Deterministic Windows Toast `Group` (<= 26 ASCII chars) scoped to `(scope, bucket)`.
///
/// Pending permission approvals use a dedicated per-conversation `p-` group so O(1)
/// `RemoveGroupWithId` on message read (`c-` group) never clears still-pending permissions.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn windows_toast_group(
    scope: &str,
    route: &str,
    request_id: Option<&str>,
) -> String {
    let is_perm = request_id.map(str::trim).is_some_and(|s| !s.is_empty());
    match parse_notification_route_target(route) {
        NotificationRouteTarget::ConversationMain { conversation_id }
        | NotificationRouteTarget::ConversationThread {
            conversation_id, ..
        } => {
            if is_perm {
                windows_conversation_permission_group(scope, &conversation_id)
            } else {
                windows_conversation_message_group(scope, &conversation_id)
            }
        }
        NotificationRouteTarget::JoinRequests => windows_join_requests_group(scope),
        NotificationRouteTarget::Other => {
            let hash = sha256_hex(format!("{scope}\0other").as_bytes());
            format!("o-{}", &hash[..24])
        }
    }
}

/// Deterministic Windows Toast `Tag` for a permission request (<= 26 ASCII chars).
pub(crate) fn permission_toast_tag(request_id: &str) -> String {
    let hash = sha256_hex(request_id.as_bytes());
    format!("p-{}", &hash[..24])
}

#[cfg(any(target_os = "windows", test))]
fn boot_prefix() -> &'static str {
    TOAST_BOOT_PREFIX
        .get_or_init(|| format!("{:08x}", rand::random::<u32>()))
        .as_str()
}

/// Unique Windows Toast `Tag` (<= 28 ASCII chars) avoiding post-restart collisions.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn windows_toast_tag(request_id: Option<&str>) -> String {
    if let Some(req) = request_id.map(str::trim).filter(|s| !s.is_empty()) {
        return permission_toast_tag(req);
    }
    let seq = TOAST_TAG_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("n-{}-{seq:x}", boot_prefix())
}

/// Return a direct Windows `RemoveGroupWithId` target when the entire group should be cleared.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn windows_direct_remove_group(filter: &DismissFilter) -> Option<String> {
    match filter {
        DismissFilter::ConversationAll {
            scope,
            conversation_id,
        } => Some(windows_conversation_message_group(scope, conversation_id)),
        DismissFilter::JoinRequests { scope } => Some(windows_join_requests_group(scope)),
        _ => None,
    }
}

/// Return a direct Windows `RemoveGroupedTagWithId` `(tag, group)` pair for permission dismissal.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn windows_direct_remove_permission(filter: &DismissFilter) -> Option<(String, String)> {
    match filter {
        DismissFilter::PermissionRequest {
            scope,
            conversation_id,
            request_id,
        } => Some((
            permission_toast_tag(request_id),
            windows_conversation_permission_group(scope, conversation_id),
        )),
        _ => None,
    }
}

/// Extract permission `request_id` from raw WS payload or `notification_hint.dedupe_key`.
pub(crate) fn extract_permission_request_id(
    payload: &Value,
    hint_dedupe_key: Option<&str>,
) -> Option<String> {
    let req_obj = payload.get("permission_request").unwrap_or(payload);
    non_empty_str(&payload["request_id"])
        .or_else(|| non_empty_str(&req_obj["request_id"]))
        .map(str::to_string)
        .or_else(|| {
            hint_dedupe_key
                .and_then(|key| key.strip_prefix("perm:"))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
}

/// Extract non-pending permission request IDs from a `message.completed` payload.
pub(crate) fn extract_non_pending_permission_ids(payload: &Value) -> Vec<String> {
    let Some(items) = payload["permission_requests"].as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        let status = non_empty_str(&item["status"]).unwrap_or("");
        if status.is_empty() || status == "pending" {
            continue;
        }
        if let Some(req_id) = non_empty_str(&item["request_id"]) {
            if !out.iter().any(|existing| existing == req_id) {
                out.push(req_id.to_string());
            }
        }
    }
    out
}

/// Bounded in-memory index mapping `message_id -> Vec<(conversation_id, request_id)>`
/// so `relay.failed` and `message.discarded` can dismiss invalidated permission banners.
#[derive(Default)]
pub(crate) struct PendingPermissionIndex {
    order: VecDeque<String>,
    by_message: HashMap<String, Vec<(String, String)>>,
}

impl PendingPermissionIndex {
    pub(crate) fn record(&mut self, message_id: &str, conversation_id: &str, request_id: &str) {
        if message_id.is_empty() || conversation_id.is_empty() || request_id.is_empty() {
            return;
        }
        if !self.by_message.contains_key(message_id) {
            while self.order.len() >= MAX_TRACKED_PERMISSION_MESSAGES {
                if let Some(evicted) = self.order.pop_front() {
                    self.by_message.remove(&evicted);
                }
            }
            self.order.push_back(message_id.to_string());
        }
        let entries = self.by_message.entry(message_id.to_string()).or_default();
        if !entries.iter().any(|(_, rid)| rid == request_id) {
            entries.push((conversation_id.to_string(), request_id.to_string()));
        }
    }

    pub(crate) fn take_for_message(&mut self, message_id: &str) -> Vec<(String, String)> {
        if message_id.is_empty() {
            return Vec::new();
        }
        self.order.retain(|id| id != message_id);
        self.by_message.remove(message_id).unwrap_or_default()
    }

    pub(crate) fn remove_request_id(&mut self, request_id: &str) {
        if request_id.is_empty() {
            return;
        }
        let mut emptied = Vec::new();
        for (mid, entries) in self.by_message.iter_mut() {
            entries.retain(|(_, rid)| rid != request_id);
            if entries.is_empty() {
                emptied.push(mid.clone());
            }
        }
        for mid in emptied {
            self.by_message.remove(&mid);
            self.order.retain(|id| id != &mid);
        }
    }
}

/// Map a `conversation.read` payload into a targeted `DismissFilter`, if any unread cleared.
pub(crate) fn dismiss_filter_for_conversation_read(
    scope: &str,
    payload: &Value,
) -> Option<DismissFilter> {
    let cid = non_empty_str(&payload["conversation_id"])
        .or_else(|| non_empty_str(&payload["id"]))?;
    if payload["unread_count"].as_u64() == Some(0) {
        return Some(DismissFilter::ConversationAll {
            scope: scope.to_string(),
            conversation_id: cid.to_string(),
        });
    }
    if let Some(thread_root_id) = non_empty_str(&payload["thread_root_message_id"]) {
        if payload["thread_unread_count"].as_u64() == Some(0) {
            return Some(DismissFilter::ConversationThread {
                scope: scope.to_string(),
                conversation_id: cid.to_string(),
                thread_root_id: thread_root_id.to_string(),
            });
        }
        return None;
    }
    if payload["main_unread_count"].as_u64() == Some(0) {
        return Some(DismissFilter::ConversationMain {
            scope: scope.to_string(),
            conversation_id: cid.to_string(),
        });
    }
    None
}

/// Map a `conversation.updated` payload into a `DismissFilter` only when raw `unread_count == 0`.
pub(crate) fn dismiss_filter_for_conversation_updated(
    scope: &str,
    payload: &Value,
) -> Option<DismissFilter> {
    let cid = non_empty_str(&payload["conversation_id"])
        .or_else(|| non_empty_str(&payload["id"]))?;
    if payload["unread_count"].as_u64() == Some(0) {
        return Some(DismissFilter::ConversationAll {
            scope: scope.to_string(),
            conversation_id: cid.to_string(),
        });
    }
    None
}

/// Build an authoritative reconciliation filter from `/im/v1/sync` or `/im/v1/conversations` items.
///
/// Uses raw unread counts without zeroing muted conversations so unread `@mention` banners in
/// muted chats stay visible until actually read.
pub(crate) fn dismiss_filter_for_sync_items(scope: &str, items: &[Value]) -> DismissFilter {
    let mut conversations = HashMap::with_capacity(items.len());
    for item in items {
        let Some(cid) = non_empty_str(&item["id"]).or_else(|| non_empty_str(&item["conversation_id"]))
        else {
            continue;
        };
        // Removed members retained via `conversation_historical_readers` or read-only observers
        // lose active membership, so omitting them clears any stale message or permission banners.
        if item["is_member"].as_bool() == Some(false) || item["is_observer"].as_bool() == Some(true) {
            continue;
        }
        let row_unread = compute_conversation_row_unread(
            item["unread_count"].as_i64(),
            item["local_unseen"].as_bool().unwrap_or(false),
        );
        let has_any = row_unread > 0;
        let has_main_unread = match item["main_unread_count"].as_i64() {
            Some(v) => v > 0 || item["local_unseen"].as_bool().unwrap_or(false),
            None => has_any,
        };
        let has_thread_unread = match item["unread_thread_count"].as_i64() {
            Some(v) => v > 0,
            None => has_any,
        };
        conversations.insert(
            cid.to_string(),
            ConversationUnreadSnapshot {
                has_main_unread,
                has_thread_unread,
            },
        );
    }
    DismissFilter::ReconcileUnreadConversations {
        scope: scope.to_string(),
        conversations,
    }
}

/// Record a pending permission request from an incoming `permission.request` frame.
pub(crate) fn record_permission_request(
    index: &mut PendingPermissionIndex,
    payload: &Value,
    hint_dedupe_key: Option<&str>,
) {
    let req_obj = payload.get("permission_request").unwrap_or(payload);
    if let (Some(mid), Some(cid), Some(req_id)) = (
        non_empty_str(&payload["message_id"]).or_else(|| non_empty_str(&req_obj["message_id"])),
        non_empty_str(&payload["conversation_id"])
            .or_else(|| non_empty_str(&req_obj["conversation_id"])),
        extract_permission_request_id(payload, hint_dedupe_key),
    ) {
        index.record(mid, cid, &req_id);
    }
}

/// Collect any permission-invalidation `DismissFilter`s produced by an incoming WS event.
pub(crate) fn permission_dismiss_filters_for_event(
    scope: &str,
    event_type: &str,
    payload: &Value,
    pending_permissions: &mut PendingPermissionIndex,
) -> Vec<DismissFilter> {
    let mut filters = Vec::new();
    match event_type {
        "permission.submitted" | "permission.resolved" => {
            let req_obj = payload.get("permission_request").unwrap_or(payload);
            let cid = non_empty_str(&payload["conversation_id"])
                .or_else(|| non_empty_str(&req_obj["conversation_id"]));
            if let (Some(cid), Some(req_id)) = (cid, extract_permission_request_id(payload, None)) {
                pending_permissions.remove_request_id(&req_id);
                filters.push(DismissFilter::PermissionRequest {
                    scope: scope.to_string(),
                    conversation_id: cid.to_string(),
                    request_id: req_id,
                });
            }
        }
        "message.completed" => {
            if let Some(cid) = non_empty_str(&payload["conversation_id"]) {
                for req_id in extract_non_pending_permission_ids(payload) {
                    pending_permissions.remove_request_id(&req_id);
                    filters.push(DismissFilter::PermissionRequest {
                        scope: scope.to_string(),
                        conversation_id: cid.to_string(),
                        request_id: req_id,
                    });
                }
            }
        }
        "relay.failed" | "message.discarded" => {
            if let Some(mid) =
                non_empty_str(&payload["message_id"]).or_else(|| non_empty_str(&payload["id"]))
            {
                let fallback_cid = non_empty_str(&payload["conversation_id"]);
                for (stored_cid, req_id) in pending_permissions.take_for_message(mid) {
                    let cid = fallback_cid.unwrap_or(&stored_cid);
                    filters.push(DismissFilter::PermissionRequest {
                        scope: scope.to_string(),
                        conversation_id: cid.to_string(),
                        request_id: req_id,
                    });
                }
            }
        }
        _ => {}
    }
    filters
}
