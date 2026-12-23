use crate::host_server::desktop_http;
#[path = "delivery_receipts.rs"]
mod delivery_receipts;
use crate::config::{sha256_hex, DesktopPaths, StoredSessionEntry};
use crate::generated_contracts::{
    UserNotificationKindContract, UserStreamNotificationHint, WireEnum,
};
use futures_util::{SinkExt, StreamExt};
#[cfg(test)]
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message as TungsteniteMsg;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopNotificationRecord {
    pub kind: String,
    pub title: String,
    pub body: String,
    pub target_route: String,
}

#[derive(Debug, Clone, Default)]
pub struct WindowAttentionState {
    pub window_visible: bool,
    pub visible_and_focused: bool,
    pub has_unsaved_form: bool,
    pub current_route: String,
}

pub trait DesktopUiBridge: Send + Sync {
    fn login_autostart_changed(&self, _enabled: bool) {}
    fn updater_state_changed(&self, _phase: &str, _target_version: Option<&str>, _auto_update: bool) {}
    fn set_unsaved_form(&self, _dirty: bool) {}
    fn set_window_visibility(&self, _visible: bool) {}
    fn window_attention(&self) -> WindowAttentionState;
    fn update_current_route(&self, route: &str) -> Option<String>;
    fn update_unread_badge(&self, total_unread: u64);
    fn activate_route(&self, target_route: &str);
    fn clear_session_navigation(&self) {}
    fn focus_window(&self) {}
    fn notify_host_context_updated(&self) {}
    fn reload_webview(&self, target_route: Option<&str>);
    fn set_locale(&self, _locale: &str) {}
}

#[derive(Default)]
pub struct NoopUiBridge {
    pub badge_count: Mutex<u64>,
    pub activated_routes: Mutex<Vec<String>>,
    pub focus_count: Mutex<u64>,
    pub context_update_count: Mutex<u64>,
    pub attention: RwLock<WindowAttentionState>,
    pub pending_route: Mutex<Option<String>>,
}

impl NoopUiBridge {
    pub fn with_window_visible(window_visible: bool) -> Self {
        let bridge = Self::default();
        bridge.attention.write().unwrap().window_visible = window_visible;
        bridge
    }
}

impl DesktopUiBridge for NoopUiBridge {
    fn window_attention(&self) -> WindowAttentionState {
        self.attention.read().unwrap().clone()
    }

    fn set_unsaved_form(&self, dirty: bool) {
        self.attention.write().unwrap().has_unsaved_form = dirty;
    }

    fn set_window_visibility(&self, visible: bool) {
        let mut attn = self.attention.write().unwrap();
        attn.window_visible = visible;
        if !visible {
            attn.visible_and_focused = false;
        }
    }

    fn update_current_route(&self, route: &str) -> Option<String> {
        if let Some(target) = self.pending_route.lock().unwrap().take() {
            if target != route {
                self.attention.write().unwrap().current_route = target.clone();
                return Some(target);
            }
        }
        self.attention.write().unwrap().current_route = route.to_string();
        None
    }

    fn update_unread_badge(&self, total_unread: u64) {
        *self.badge_count.lock().unwrap() = total_unread;
    }

    fn activate_route(&self, target_route: &str) {
        *self.pending_route.lock().unwrap() = Some(target_route.to_string());
        self.attention.write().unwrap().current_route = target_route.to_string();
        self.activated_routes
            .lock()
            .unwrap()
            .push(target_route.to_string());
    }

    fn clear_session_navigation(&self) {
        self.pending_route.lock().unwrap().take();
        self.attention.write().unwrap().current_route.clear();
    }

    fn focus_window(&self) {
        *self.focus_count.lock().unwrap() += 1;
    }

    fn notify_host_context_updated(&self) {
        *self.context_update_count.lock().unwrap() += 1;
    }

    fn reload_webview(&self, _target_route: Option<&str>) {}
}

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

#[derive(Debug, Clone, Default)]
struct ConvSummaryEntry {
    unread: u64,
    muted: bool,
    observer: bool,
    title: String,
}

pub struct NotificationCenterState {
    unread_total: Mutex<u64>,
    conversations: Mutex<HashMap<String, ConvSummaryEntry>>,
    ws_connected: AtomicBool,
}

impl Default for NotificationCenterState {
    fn default() -> Self {
        Self {
            unread_total: Mutex::new(0),
            conversations: Mutex::new(HashMap::new()),
            ws_connected: AtomicBool::new(false),
        }
    }
}

pub(crate) fn apply_hint_conversation_unread(
    center: &NotificationCenterState,
    ui: &dyn DesktopUiBridge,
    attention: &WindowAttentionState,
    payload: &Value,
    hint: &UserStreamNotificationHint,
) {
    let cid = non_empty_str(&payload["conversation_id"])
        .or(hint.conversation_id.as_deref())
        .unwrap_or("");
    if cid.is_empty() {
        return;
    }
    let focused_here =
        attention.visible_and_focused && is_viewing_conversation_route(&attention.current_route, cid);
    if !focused_here {
        if let Some(unread) = hint.conversation_unread {
            center.upsert_conversation(
                &json!({
                    "conversation_id": cid,
                    "unread_count": unread,
                    "is_muted": hint.is_muted,
                    "title": hint.conversation_title.as_deref().unwrap_or(""),
                }),
                ui,
            );
        }
    }
}

impl NotificationCenterState {
    pub fn set_unread(&self, total: u64) {
        *self.unread_total.lock().unwrap() = total;
    }

    pub fn unread(&self) -> u64 {
        *self.unread_total.lock().unwrap()
    }

    pub fn set_ws_connected(&self, connected: bool) {
        self.ws_connected.store(connected, Ordering::SeqCst);
    }

    pub fn is_ws_connected(&self) -> bool {
        self.ws_connected.load(Ordering::SeqCst)
    }

    pub fn clear_conversations(&self, ui: &dyn DesktopUiBridge) {
        self.conversations.lock().unwrap().clear();
        self.set_unread(0);
        ui.update_unread_badge(0);
    }

    pub fn replace_conversations(&self, items: &[Value], ui: &dyn DesktopUiBridge) {
        let mut next: HashMap<String, ConvSummaryEntry> = HashMap::with_capacity(items.len());
        for item in items {
            if let Some(cid) = item["id"].as_str() {
                let muted = item["is_muted"].as_bool().unwrap_or(false);
                let observer = item["is_observer"].as_bool().unwrap_or(false);
                let row_unread = compute_conversation_row_unread(
                    item["unread_count"].as_i64(),
                    item["local_unseen"].as_bool().unwrap_or(false),
                );
                let title = item["title"].as_str().unwrap_or("").to_string();
                next.insert(
                    cid.to_string(),
                    ConvSummaryEntry {
                        unread: if muted || observer { 0 } else { row_unread },
                        muted,
                        observer,
                        title,
                    },
                );
            }
        }
        let total: u64 = next.values().map(|c| c.unread).sum();
        *self.conversations.lock().unwrap() = next;
        self.set_unread(total);
        ui.update_unread_badge(total);
    }

    pub fn upsert_conversation(&self, item: &Value, ui: &dyn DesktopUiBridge) {
        let Some(cid) = item["id"]
            .as_str()
            .or_else(|| item["conversation_id"].as_str())
        else {
            return;
        };
        let total: u64 = {
            let mut guard = self.conversations.lock().unwrap();
            let entry = guard.entry(cid.to_string()).or_default();
            if let Some(muted) = item["is_muted"].as_bool() {
                entry.muted = muted;
                if muted {
                    entry.unread = 0;
                }
            }
            if let Some(observer) = item["is_observer"].as_bool() {
                entry.observer = observer;
                if observer {
                    entry.unread = 0;
                }
            }
            if let Some(unread) = item["unread_count"].as_u64() {
                entry.unread = if entry.muted || entry.observer { 0 } else { unread };
            }
            if let Some(title) = item["title"].as_str() {
                if !title.is_empty() {
                    entry.title = title.to_string();
                }
            }
            guard.values().map(|c| c.unread).sum()
        };
        self.set_unread(total);
        ui.update_unread_badge(total);
    }

    pub fn on_message_created(
        &self,
        cid: &str,
        is_self: bool,
        explicit_unread: Option<u64>,
        ui: &dyn DesktopUiBridge,
    ) {
        if cid.is_empty() || is_self {
            return;
        }
        let total_opt = {
            let mut guard = self.conversations.lock().unwrap();
            let entry = guard.entry(cid.to_string()).or_default();
            if entry.muted || entry.observer {
                None
            } else {
                entry.unread = explicit_unread.unwrap_or_else(|| entry.unread.saturating_add(1));
                Some(guard.values().map(|c| c.unread).sum::<u64>())
            }
        };
        if let Some(total) = total_opt {
            self.set_unread(total);
            ui.update_unread_badge(total);
        }
    }

    pub fn snapshot_maps(&self) -> (HashMap<String, bool>, HashMap<String, String>) {
        let guard = self.conversations.lock().unwrap();
        let mut muted = HashMap::with_capacity(guard.len());
        let mut titles = HashMap::with_capacity(guard.len());
        for (cid, entry) in guard.iter() {
            muted.insert(cid.clone(), entry.muted);
            if !entry.title.is_empty() {
                titles.insert(cid.clone(), entry.title.clone());
            }
        }
        (muted, titles)
    }
}

pub fn compute_conversation_row_unread(unread_count: Option<i64>, local_unseen: bool) -> u64 {
    let base = unread_count.filter(|v| *v > 0).map(|v| v as u64).unwrap_or(0);
    if local_unseen {
        base.max(1)
    } else {
        base
    }
}

pub fn compute_unread_badge_total(items: &[Value]) -> u64 {
    items
        .iter()
        .filter(|item| {
            !item["is_muted"].as_bool().unwrap_or(false)
                && !item["is_observer"].as_bool().unwrap_or(false)
        })
        .map(|item| {
            compute_conversation_row_unread(
                item["unread_count"].as_i64(),
                item["local_unseen"].as_bool().unwrap_or(false),
            )
        })
        .sum()
}

pub fn parse_frame_notification_hint(frame: &Value) -> Option<UserStreamNotificationHint> {
    let raw = frame.get("notification_hint")?;
    serde_json::from_value(raw.clone()).ok()
}

fn resolve_hint_message_body(hint: &UserStreamNotificationHint, en: bool, fallback: &str) -> String {
    if let Some(preview) = hint.preview_text.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return preview.chars().take(90).collect();
    }
    if hint.has_interactive_card == Some(true) {
        return if en {
            "[Interactive card]".to_string()
        } else {
            "[交互卡片]".to_string()
        };
    }
    if let Some(att) = hint.attachment_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return att.to_string();
    }
    fallback.to_string()
}

/// Pure classifier driven by server-projected `notification_hint` with exhaustive contract matching.
pub fn classify_from_notification_hint(
    hint: &UserStreamNotificationHint,
    muted_conversations: &HashMap<String, bool>,
    conv_titles: &HashMap<String, String>,
    attention: &WindowAttentionState,
    locale: &str,
) -> Option<DesktopNotificationRecord> {
    if !hint.eligible || hint.replayed == Some(true) {
        return None;
    }
    let Some(WireEnum::Known(kind)) = hint.kind.as_ref() else {
        return None;
    };
    let cid = hint.conversation_id.as_deref().unwrap_or("");
    let is_muted = muted_conversations.get(cid).copied().unwrap_or(hint.is_muted);
    if is_muted && !hint.mentions_viewer {
        return None;
    }

    if attention.visible_and_focused
        && !cid.is_empty()
        && is_viewing_conversation_route(&attention.current_route, cid)
    {
        return None;
    }

    let en = locale.trim().to_ascii_lowercase().starts_with("en");
    let sender = hint
        .sender_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| conv_titles.get(cid).map(String::as_str))
        .or_else(|| hint.conversation_title.as_deref().filter(|s| !s.is_empty()));

    let (title, body) = match *kind {
        UserNotificationKindContract::HumanMessage => {
            let s = sender.unwrap_or(if en { "New message" } else { "新消息" });
            let b = resolve_hint_message_body(
                hint,
                en,
                if en {
                    "Sent a new message"
                } else {
                    "发来一条新消息"
                },
            );
            (s.to_string(), b)
        }
        UserNotificationKindContract::Mention => {
            let s = sender.unwrap_or(if en { "New message" } else { "新消息" });
            let b = resolve_hint_message_body(
                hint,
                en,
                if en {
                    "Mentioned you"
                } else {
                    "在会话中 @提及了你"
                },
            );
            let t = if en {
                format!("{} mentioned you", s)
            } else {
                format!("{} 在会话中 @提及了你", s)
            };
            (t, b)
        }
        UserNotificationKindContract::MessageCompleted => {
            let s = sender.unwrap_or(if en { "Assistant" } else { "助手" });
            let fallback = if hint.has_interactive_card == Some(true) {
                if en {
                    "[Interactive card]"
                } else {
                    "[交互卡片]"
                }
            } else if en {
                "Reply completed"
            } else {
                "已完成本轮回复"
            };
            let b = resolve_hint_message_body(hint, en, fallback);
            let t = if en {
                format!("{} · Reply ready", s)
            } else {
                format!("{} · 回复完成", s)
            };
            (t, b)
        }
        UserNotificationKindContract::ChatPermission => {
            let tool = hint
                .tool_name
                .as_deref()
                .unwrap_or(if en { "tool action" } else { "工具执行" });
            let t = if en {
                "Tool approval requested".to_string()
            } else {
                "工具权限待确认".to_string()
            };
            let b = hint
                .preview_text
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(90).collect())
                .unwrap_or_else(|| {
                    if en {
                        format!("Conversation requested approval for {}", tool)
                    } else {
                        format!("会话请求授权执行 {}", tool)
                    }
                });
            (t, b)
        }
    };

    Some(DesktopNotificationRecord {
        kind: kind.as_str().to_string(),
        title,
        body,
        target_route: hint.target_route.clone(),
    })
}

fn strip_mention_xml(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(start) = rest.find("<mention") {
        out.push_str(&rest[..start]);
        if let Some(end) = rest[start..].find("/>") {
            out.push_str("@提及 ");
            rest = &rest[start + end + 2..];
        } else {
            out.push_str(&rest[start..]);
            return out;
        }
    }
    out.push_str(rest);
    out.trim().to_string()
}

fn mentions_user(content: &str, self_user_id: &str) -> bool {
    if self_user_id.is_empty() {
        return false;
    }
    let needle_double = format!("target_id=\"{}\"", self_user_id);
    let needle_single = format!("target_id='{}'", self_user_id);
    content.contains("<mention")
        && (content.contains(&needle_double) || content.contains(&needle_single))
}

/// Unwrap canonical `/im/ws/user` frame `{ op: "event", event_type, event_id?, conversation_id?, data: { ... } }`
/// (or direct test envelopes with `payload` / flat fields) into `(event_type, normalized_payload, event_id)`.
pub fn unwrap_user_stream_frame(frame: &Value) -> Option<(String, Value, Option<u64>)> {
    let event_type = frame["event_type"]
        .as_str()
        .or_else(|| frame["type"].as_str())
        .unwrap_or("")
        .to_string();
    if event_type.is_empty() {
        return None;
    }
    let raw_body = frame
        .get("data")
        .or_else(|| frame.get("payload"))
        .unwrap_or(frame);
    let mut body = raw_body.clone();
    if let Some(obj) = body.as_object_mut() {
        if !obj.contains_key("conversation_id") {
            if let Some(cid) = frame["conversation_id"].as_str() {
                obj.insert("conversation_id".to_string(), json!(cid));
            }
        }
    }
    let event_id = frame["event_id"]
        .as_u64()
        .or_else(|| body["event_id"].as_u64())
        .filter(|id| *id > 0);
    Some((event_type, body, event_id))
}

fn non_empty_str<'a>(val: &'a Value) -> Option<&'a str> {
    val.as_str().map(str::trim).filter(|s| !s.is_empty())
}

fn normalize_user_id(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed.strip_prefix("user:").unwrap_or(trimmed)
}

fn is_thread_audience_allowed(payload: &Value, self_user_id: &str) -> bool {
    let Some(_thread_root) = non_empty_str(&payload["thread_root_message_id"]) else {
        return true;
    };
    let Some(notify_ids) = payload["thread_notify_user_ids"].as_array() else {
        return true;
    };
    let target = normalize_user_id(self_user_id);
    if target.is_empty() {
        return false;
    }
    notify_ids
        .iter()
        .filter_map(|v| v.as_str())
        .any(|uid| normalize_user_id(uid) == target)
}

fn is_viewing_conversation_route(current_route: &str, cid: &str) -> bool {
    if cid.is_empty() {
        return false;
    }
    let base = format!("/chat/{}", cid);
    if current_route == base {
        return true;
    }
    let Some(rest) = current_route.strip_prefix(&base) else {
        return false;
    };
    rest.starts_with('?') || rest.starts_with('#') || rest.starts_with('/')
}

fn build_conversation_target_route(cid: &str, thread_root_id: Option<&str>) -> String {
    let mut base = format!("/chat/{}", cid);
    if let Some(root) = thread_root_id.map(str::trim).filter(|s| !s.is_empty()) {
        let mut serializer = url::form_urlencoded::Serializer::new(String::new());
        serializer.append_pair("thread", root);
        base.push('?');
        base.push_str(&serializer.finish());
    }
    base
}

fn has_interactive_card(payload: &Value) -> bool {
    non_empty_str(&payload["interactive"]["source"]).is_some()
        || payload["has_interactive_card"].as_bool().unwrap_or(false)
}

fn extract_attachment_preview(payload: &Value, en: bool) -> Option<String> {
    if let Some(name) = non_empty_str(&payload["file_name"]) {
        return Some(name.to_string());
    }
    if let Some(arr) = payload["attachments"].as_array() {
        if let Some(first_name) = arr.first().and_then(|item| non_empty_str(&item["file_name"])) {
            return Some(first_name.to_string());
        }
        if !arr.is_empty() {
            return Some(if en {
                "Attachment".to_string()
            } else {
                "[附件]".to_string()
            });
        }
    }
    None
}

/// Pure classifier for `/im/ws/user` canonical events covering the 4 required Desktop notification types.
pub fn classify_user_stream_event(
    event_type: &str,
    payload: &Value,
    self_user_id: &str,
    muted_conversations: &HashMap<String, bool>,
    conv_titles: &HashMap<String, String>,
    attention: &WindowAttentionState,
) -> Option<DesktopNotificationRecord> {
    classify_user_stream_event_with_senders(
        event_type,
        payload,
        self_user_id,
        muted_conversations,
        conv_titles,
        &HashMap::new(),
        attention,
    )
}

pub fn classify_user_stream_event_with_senders(
    event_type: &str,
    payload: &Value,
    self_user_id: &str,
    muted_conversations: &HashMap<String, bool>,
    conv_titles: &HashMap<String, String>,
    pending_agent_senders: &HashMap<String, String>,
    attention: &WindowAttentionState,
) -> Option<DesktopNotificationRecord> {
    classify_user_stream_event_localized(
        event_type,
        payload,
        self_user_id,
        muted_conversations,
        conv_titles,
        pending_agent_senders,
        attention,
        "zh",
    )
}

pub fn classify_user_stream_event_localized(
    event_type: &str,
    payload: &Value,
    self_user_id: &str,
    muted_conversations: &HashMap<String, bool>,
    conv_titles: &HashMap<String, String>,
    pending_agent_senders: &HashMap<String, String>,
    attention: &WindowAttentionState,
    locale: &str,
) -> Option<DesktopNotificationRecord> {
    let en = locale.trim().to_ascii_lowercase().starts_with("en");
    match event_type {
        "message.completed" => {
            if payload["delivery_status"].as_str() == Some("failed") {
                return None;
            }
            if payload["sender_type"].as_str() == Some("user") {
                return None;
            }
            if let Some(uid) = non_empty_str(&payload["sender_user_id"]) {
                if normalize_user_id(uid) == normalize_user_id(self_user_id) {
                    return None;
                }
            }
            if !is_thread_audience_allowed(payload, self_user_id) {
                return None;
            }
            let cid = payload["conversation_id"].as_str().unwrap_or("");
            if cid.is_empty() || muted_conversations.get(cid).copied().unwrap_or(false) {
                return None;
            }
            if attention.visible_and_focused
                && is_viewing_conversation_route(&attention.current_route, cid)
            {
                return None;
            }
            let thread_root = non_empty_str(&payload["thread_root_message_id"]);
            let target_route = build_conversation_target_route(cid, thread_root);
            let msg_id = payload["message_id"].as_str().unwrap_or("");
            let sender = non_empty_str(&payload["sender"]["display_name"])
                .or_else(|| non_empty_str(&payload["sender_display_name"]))
                .or_else(|| non_empty_str(&payload["sender_name"]))
                .or_else(|| pending_agent_senders.get(msg_id).map(String::as_str))
                .or_else(|| conv_titles.get(cid).map(String::as_str))
                .unwrap_or(if en { "Assistant" } else { "助手" });
            let fallback_done = if has_interactive_card(payload) {
                if en { "[Interactive card]" } else { "[交互卡片]" }
            } else if en {
                "Reply completed"
            } else {
                "已完成本轮回复"
            };
            let raw_content = payload["content"].as_str().unwrap_or("");
            let preview = strip_mention_xml(raw_content);
            let body: String = preview.chars().take(90).collect();
            let resolved_body = if !body.is_empty() {
                body
            } else if has_interactive_card(payload) {
                fallback_done.to_string()
            } else if let Some(att) = extract_attachment_preview(payload, en) {
                att
            } else {
                fallback_done.to_string()
            };
            Some(DesktopNotificationRecord {
                kind: "message_completed".to_string(),
                title: if en {
                    format!("{} · Reply ready", sender)
                } else {
                    format!("{} · 回复完成", sender)
                },
                body: resolved_body,
                target_route,
            })
        }
        "message.created" => {
            let cid = payload["conversation_id"].as_str().unwrap_or("");
            if cid.is_empty() || !is_thread_audience_allowed(payload, self_user_id) {
                return None;
            }
            let sender_type = non_empty_str(&payload["sender_type"])
                .or_else(|| non_empty_str(&payload["sender"]["type"]))
                .unwrap_or("");
            // Explicit card publications (`publishAgent`) emit a terminal `message.created`
            // with `delivery_status == "completed"` and no follow-up `message.completed`.
            if sender_type == "agent"
                && payload["delivery_status"].as_str() == Some("completed")
                && has_interactive_card(payload)
            {
                return classify_user_stream_event_localized(
                    "message.completed",
                    payload,
                    self_user_id,
                    muted_conversations,
                    conv_titles,
                    pending_agent_senders,
                    attention,
                    locale,
                );
            }
            let sender_user_id = non_empty_str(&payload["sender_user_id"])
                .or_else(|| non_empty_str(&payload["sender"]["id"]))
                .unwrap_or("");
            if sender_type != "user"
                || sender_user_id.is_empty()
                || normalize_user_id(sender_user_id) == normalize_user_id(self_user_id)
            {
                return None;
            }
            let content = payload["content"].as_str().unwrap_or("");
            let is_mention = mentions_user(content, self_user_id);
            if !is_mention && muted_conversations.get(cid).copied().unwrap_or(false) {
                return None;
            }
            if attention.visible_and_focused
                && is_viewing_conversation_route(&attention.current_route, cid)
            {
                return None;
            }
            let thread_root = non_empty_str(&payload["thread_root_message_id"]);
            let target_route = build_conversation_target_route(cid, thread_root);
            let sender_name = non_empty_str(&payload["sender_display_name"])
                .or_else(|| non_empty_str(&payload["sender"]["display_name"]))
                .or_else(|| non_empty_str(&payload["sender_name"]))
                .or_else(|| conv_titles.get(cid).map(String::as_str))
                .unwrap_or(if en { "New message" } else { "新消息" });
            let clean = strip_mention_xml(content);
            let body: String = clean.chars().take(90).collect();
            let resolved_body = if !body.is_empty() {
                body
            } else if has_interactive_card(payload) {
                if en {
                    "[Interactive card]".to_string()
                } else {
                    "[交互卡片]".to_string()
                }
            } else if let Some(att) = extract_attachment_preview(payload, en) {
                att
            } else if en {
                "Sent a new message".to_string()
            } else {
                "发来一条新消息".to_string()
            };
            Some(DesktopNotificationRecord {
                kind: if is_mention {
                    "mention".to_string()
                } else {
                    "human_message".to_string()
                },
                title: if is_mention {
                    if en {
                        format!("{} mentioned you", sender_name)
                    } else {
                        format!("{} 在会话中 @提及了你", sender_name)
                    }
                } else {
                    sender_name.to_string()
                },
                body: resolved_body,
                target_route,
            })
        }
        "permission.request" => {
            let req_obj = payload.get("permission_request").unwrap_or(payload);
            let status = req_obj["status"]
                .as_str()
                .or_else(|| payload["status"].as_str())
                .unwrap_or("pending");
            if status != "pending" || !is_thread_audience_allowed(payload, self_user_id) {
                return None;
            }
            let cid = payload["conversation_id"]
                .as_str()
                .or_else(|| req_obj["conversation_id"].as_str())
                .unwrap_or("");
            if cid.is_empty() || muted_conversations.get(cid).copied().unwrap_or(false) {
                return None;
            }
            if attention.visible_and_focused
                && is_viewing_conversation_route(&attention.current_route, cid)
            {
                return None;
            }
            let thread_root = non_empty_str(&payload["thread_root_message_id"])
                .or_else(|| non_empty_str(&req_obj["thread_root_message_id"]));
            let target_route = build_conversation_target_route(cid, thread_root);
            let tool = non_empty_str(&req_obj["tool_name"])
                .or_else(|| non_empty_str(&req_obj["tool"]))
                .or_else(|| non_empty_str(&payload["tool_name"]))
                .or_else(|| non_empty_str(&payload["tool"]))
                .unwrap_or(if en { "tool action" } else { "工具执行" });
            Some(DesktopNotificationRecord {
                kind: "chat_permission".to_string(),
                title: if en {
                    "Tool approval requested".to_string()
                } else {
                    "工具权限待确认".to_string()
                },
                body: if en {
                    format!("Conversation requested approval for {}", tool)
                } else {
                    format!("会话请求授权执行 {}", tool)
                },
                target_route,
            })
        }
        _ => None,
    }
}

#[cfg(target_os = "macos")]
pub(crate) mod macos_notify {
    #![allow(deprecated)]
    use crate::host_server::{handle_deep_link_url, HostSharedState};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, ProtocolObject};
    use objc2::{define_class, msg_send, sel, ClassType};
    use objc2_app_kit::{NSApplicationDidFinishLaunchingNotification, NSApplicationLaunchUserNotificationKey};
    use objc2_foundation::{
        NSBundle, NSDictionary, NSNotification, NSNotificationCenter, NSObject, NSObjectProtocol, NSString, NSUserNotification,
        NSUserNotificationCenter, NSUserNotificationCenterDelegate,
    };
    use std::sync::{OnceLock, RwLock, Weak};

    static HOST: OnceLock<RwLock<Weak<HostSharedState>>> = OnceLock::new();
    static MAC_DELEGATE_INIT: OnceLock<()> = OnceLock::new();

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "CrewdenDesktopNotificationDelegate"]
        struct CrewdenNotificationDelegate;

        impl CrewdenNotificationDelegate {
            // AppKit supplies cold clicks in the launch notification before regular activations.
            #[unsafe(method(applicationLaunched:))]
            fn application_launched(&self, launch: &NSNotification) {
                if let Some(info) = launch.userInfo() {
                    if let Some(value) = info.objectForKey(unsafe { NSApplicationLaunchUserNotificationKey }) {
                        if let Some(notification) = value.downcast_ref::<NSUserNotification>() {
                            activate(notification);
                        }
                    }
                }
            }
        }

        unsafe impl NSObjectProtocol for CrewdenNotificationDelegate {}

        unsafe impl NSUserNotificationCenterDelegate for CrewdenNotificationDelegate {
            #[unsafe(method(userNotificationCenter:didActivateNotification:))]
            fn did_activate(
                &self,
                center: &NSUserNotificationCenter,
                notification: &NSUserNotification,
            ) {
                activate(notification);
                center.removeDeliveredNotification(notification);
            }
        }
    );

    impl CrewdenNotificationDelegate {
        fn new() -> Retained<Self> {
            unsafe { msg_send![Self::class(), new] }
        }
    }

    fn notification_link(notification: &NSUserNotification) -> Option<String> {
        let value = notification.userInfo()?.objectForKey(&NSString::from_str("notification_link"))?;
        Some(value.downcast_ref::<NSString>()?.to_string())
    }

    fn activate(notification: &NSUserNotification) {
        if let (Some(link), Some(host)) = (
            notification_link(notification),
            HOST.get().and_then(|h| h.read().unwrap().upgrade()),
        ) {
            handle_deep_link_url(&host, &link);
        }
    }

    pub fn clear_stale(scope: Option<&str>) {
        if NSBundle::mainBundle().bundleIdentifier().is_none() {
            return;
        }
        let center = NSUserNotificationCenter::defaultUserNotificationCenter();
        if scope.is_none() {
            center.removeAllDeliveredNotifications();
            return;
        }
        let delivered = center.deliveredNotifications();
        for i in 0..delivered.count() {
            let notification = delivered.objectAtIndex(i);
            if !super::matches_notification_scope(notification_link(&notification).as_deref(), scope) {
                center.removeDeliveredNotification(&notification);
            }
        }
    }

    pub fn install_click_handler(host: Weak<HostSharedState>) {
        // Never swizzle NSBundle: only post native Notification Center banners when running inside
        // a real `.app` bundle (where CFBundleIdentifier is `work.crewden.desktop`).
        let main_bundle = NSBundle::mainBundle();
        if main_bundle.bundleIdentifier().is_none() {
            return;
        }
        *HOST.get_or_init(RwLock::default).write().unwrap() = host;
        MAC_DELEGATE_INIT.get_or_init(|| {
            let delegate = CrewdenNotificationDelegate::new();
            unsafe {
                NSNotificationCenter::defaultCenter().addObserver_selector_name_object(
                    &delegate, sel!(applicationLaunched:), Some(NSApplicationDidFinishLaunchingNotification), None,
                );
            }
            let proto = ProtocolObject::from_retained(delegate);
            let center = NSUserNotificationCenter::defaultUserNotificationCenter();
            unsafe {
                center.setDelegate(Some(&proto));
            }
            // Intentionally leak the singleton delegate so unretained NSUserNotificationCenter.delegate stays valid for process lifetime.
            std::mem::forget(proto);
        });
    }

    pub fn send_native_notification(title: &str, body: &str, link: &str) {
        if NSBundle::mainBundle().bundleIdentifier().is_none() {
            return;
        }
        let notif = NSUserNotification::new();
        let ns_title = NSString::from_str(title);
        let ns_body = NSString::from_str(body);
        let key_route = NSString::from_str("notification_link");
        let val_route = NSString::from_str(link);
        notif.setTitle(Some(&ns_title));
        notif.setInformativeText(Some(&ns_body));
        let val_any: Retained<AnyObject> = Retained::into_super(Retained::into_super(val_route));
        let dict = NSDictionary::from_retained_objects(&[&*key_route], &[val_any]);
        unsafe {
            notif.setUserInfo(Some(&dict));
        }
        NSUserNotificationCenter::defaultUserNotificationCenter().deliverNotification(&notif);
    }
}

fn is_valid_xml10_char(ch: char) -> bool {
    !((ch < '\u{20}' && !matches!(ch, '\t' | '\n' | '\r'))
        || matches!(ch, '\u{FFFE}' | '\u{FFFF}'))
}

fn escape_toast_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for ch in input.chars() {
        if !is_valid_xml10_char(ch) {
            continue;
        }
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

#[cfg(target_os = "windows")]
mod windows_notify {
    use crate::config::DesktopPaths;
    use std::sync::OnceLock;
    use windows::core::HSTRING;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    pub const WINDOWS_AUMID: &str = "work.crewden.desktop";
    const TOAST_ICON_PNG: &[u8] = include_bytes!("../icons/128x128.png");
    static AUMID_REGISTERED: OnceLock<()> = OnceLock::new();

    fn xml_escape(input: &str) -> String {
        super::escape_toast_xml(input)
    }

    fn ensure_windows_aumid_and_protocol(paths: &DesktopPaths) {
        if paths.is_isolated_autostart() {
            return;
        }
        AUMID_REGISTERED.get_or_init(|| {
            let icon_path = paths.desktop_home.join("crewden-toast-icon.png");
            let _ = std::fs::create_dir_all(&paths.desktop_home);
            let _ = std::fs::write(&icon_path, TOAST_ICON_PNG);

            let hkcu = RegKey::predef(HKEY_CURRENT_USER);
            if let Ok((aumid_key, _)) =
                hkcu.create_subkey(format!(r"Software\Classes\AppUserModelId\{}", WINDOWS_AUMID))
            {
                let _ = aumid_key.set_value("DisplayName", &"Crewden");
                let _ = aumid_key.set_value("IconBackgroundColor", &"0");
                let _ = aumid_key.set_value("IconUri", &icon_path.to_string_lossy().to_string());
            }
            if let Ok(exe) = std::env::current_exe() {
                if let Ok((proto_key, _)) = hkcu.create_subkey(r"Software\Classes\crewden-desktop") {
                    let _ = proto_key.set_value("", &"URL:Crewden Desktop");
                    let _ = proto_key.set_value("URL Protocol", &"");
                }
                if let Ok((cmd_key, _)) =
                    hkcu.create_subkey(r"Software\Classes\crewden-desktop\shell\open\command")
                {
                    let cmd = format!("\"{}\" \"%1\"", exe.display());
                    let _ = cmd_key.set_value("", &cmd);
                }
            }
        });
    }

    pub fn clear_stale(paths: &DesktopPaths, scope: Option<&str>) -> windows::core::Result<()> {
        let id = HSTRING::from(WINDOWS_AUMID);
        let history = ToastNotificationManager::History()?;
        if scope.is_some() {
            let delivered = history.GetHistoryWithId(&id)?;
            let count = delivered.Size()?;
            let stale = super::has_stale_toast_entry(
                count,
                |i| {
                    let toast = delivered.GetAt(i)?;
                    let link = toast
                        .Content()?
                        .DocumentElement()?
                        .GetAttribute(&HSTRING::from("launch"))?;
                    Ok(link.to_string_lossy())
                },
                |i, err: windows::core::Error| {
                    crate::config::append_host_log(
                        Some(paths),
                        "WARN",
                        &format!("Skipping unreadable Windows toast #{i} during stale check: {err}"),
                    );
                },
                scope,
            );
            if !stale {
                return Ok(());
            }
        }
        // Legacy toasts have no tag. Windows can only withdraw them by clearing this app's history.
        history.ClearWithId(&id)
    }

    pub fn send_native_toast(paths: &DesktopPaths, title: &str, body: &str, link: &str) -> bool {
        ensure_windows_aumid_and_protocol(paths);
        let xml_str = format!(
            "<toast activationType=\"protocol\" launch=\"{}\"><visual><binding template=\"ToastGeneric\"><text id=\"1\">{}</text><text id=\"2\">{}</text></binding></visual></toast>",
            xml_escape(link),
            xml_escape(title),
            xml_escape(body),
        );
        let Ok(doc) = XmlDocument::new() else {
            return false;
        };
        if doc.LoadXml(&HSTRING::from(xml_str)).is_err() {
            return false;
        }
        let Ok(toast) = ToastNotification::CreateToastNotification(&doc) else {
            return false;
        };
        if let Ok(notifier) =
            ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(WINDOWS_AUMID))
        {
            return notifier.Show(&toast).is_ok();
        }
        false
    }
}

fn matches_notification_scope(link: Option<&str>, expected: Option<&str>) -> bool {
    link.and_then(|raw| crate::config::parse_notification_link(raw).ok().flatten())
        .is_some_and(|(scope, _)| Some(scope.as_str()) == expected)
}

#[cfg(any(target_os = "windows", test))]
fn has_stale_toast_entry<E>(
    count: u32,
    mut read_launch: impl FnMut(u32) -> Result<String, E>,
    mut on_error: impl FnMut(u32, E),
    scope: Option<&str>,
) -> bool {
    for i in 0..count {
        match read_launch(i) {
            Ok(link) => {
                if !matches_notification_scope(Some(&link), scope) {
                    return true;
                }
            }
            Err(err) => {
                on_error(i, err);
                continue;
            }
        }
    }
    false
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

fn deliver_os_notification(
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

struct SessionCursorTracker {
    storage_key: String,
    user_id: String,
    locale: String,
    cursor: Option<u64>,
    notified_completed_messages: VecDeque<String>,
    notified_dedupe_keys: VecDeque<String>,
    join_requests: JoinRequestTracker,
}

#[derive(Default)]
struct JoinRequestTracker {
    initialized: bool,
    seen_ids: HashSet<String>,
}

impl JoinRequestTracker {
    fn observe(&mut self, members: &[Value], focused: bool, locale: &str) -> Vec<DesktopNotificationRecord> {
        let mut notifications = Vec::new();
        for member in members {
            let Some(id) = member["id"].as_str().filter(|id| !id.is_empty()) else { continue; };
            if member["membership_status"].as_str() != Some("pending") { continue; }
            if self.seen_ids.insert(id.to_owned()) && self.initialized && !focused {
                let name = member["display_name"].as_str().filter(|name| !name.trim().is_empty())
                    .or_else(|| member["username"].as_str()).unwrap_or("");
                let zh = locale.starts_with("zh");
                notifications.push(DesktopNotificationRecord {
                    kind: "join_request".to_string(),
                    title: if zh { "新的团队加入申请" } else { "New crew join request" }.to_string(),
                    body: if zh { format!("{name} 申请加入团队") } else { format!("{name} requested to join your crew") },
                    target_route: "/chat?join_requests=1".to_string(),
                });
            }
        }
        // Initial snapshots are a baseline, including after switching accounts.
        self.initialized = true;
        notifications
    }
}

// A failed upgrade consumes a ticket, not the access token. Recheck the role
// on each attempt without rotating the persisted session on every network error.
async fn stream_credentials(
    host: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    retry_token: Option<String>,
) -> Option<(String, Value)> {
    crate::host_server::lan::check(host, &active.storage_key, &active.im_origin).await.ok()?;
    if let Some(token) = retry_token {
        if let Ok(response) = desktop_http::IM_ME.request(&host.im_api_client(&active.storage_key), &active.im_origin)
            .bearer_auth(&token).send().await
        {
            if response.status().is_success() {
                if let Ok(user) = response.json::<Value>().await {
                    return (user["id"] == active.session.user_id).then_some((token, user));
                }
            }
        }
        // A failed profile lookup must not consume the whole reconnect attempt.
    }
    let session = crate::host_server::refresh_stored_session_serialized(host, &active.storage_key).await.ok()?;
    if session["user"]["id"] != active.session.user_id { return None; }
    Some((session["access_token"].as_str()?.to_owned(), session["user"].clone()))
}

// Resident streams outlive access tokens. Retry a rejected read once through
// the same serialized rotation as the WebView, then keep the new credential.
async fn stream_read(
    host: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    token: &mut String,
    request: impl Fn() -> reqwest::RequestBuilder,
) -> Result<reqwest::Response, String> {
    crate::host_server::lan::check(host, &active.storage_key,&active.im_origin).await?;
    let response = request().bearer_auth(&*token).send().await.map_err(|e|e.to_string())?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        if let Some((fresh, _)) = stream_credentials(host, active, None).await {
            *token = fresh;
            return request().bearer_auth(&*token).send().await.map_err(|e|e.to_string());
        }
    }
    Ok(response)
}

async fn pending_join_requests(
    host: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    token: &mut String,
) -> Option<Vec<Value>> {
    let mut members = Vec::new();
    let mut cursor = String::new();
    loop {
        let response = stream_read(host, active, token, || {
            desktop_http::TEAM_MEMBERS.request(&host.im_api_client(&active.storage_key), &active.im_origin)
                .query(&[("status", "pending"), ("cursor", cursor.as_str())])
        }).await.ok()?;
        if !response.status().is_success() { return None; }
        let page = response.json::<Value>().await.ok()?;
        members.extend(page["members"].as_array()?.iter().cloned());
        match page["next_cursor"].as_str().filter(|value| !value.is_empty()) {
            Some(next) if next != cursor => cursor = next.to_owned(),
            Some(_) => return None,
            None => return Some(members),
        }
    }
}

async fn sync_join_requests(host: &Arc<crate::host_server::HostSharedState>, active: &ActiveDaemonSession,
    tracker: &mut SessionCursorTracker, token: &mut String) {
    if let Some(members) = pending_join_requests(host, active, token).await {
        let attention = host.ui_bridge.window_attention();
        let notifications = tracker.join_requests.observe(&members, attention.visible_and_focused, &tracker.locale);
        for notification in notifications {
            deliver_os_notification(host, active, &notification);
        }
    }
}

/// Spawn the resident Rust background `/im/ws/user` notification & badge daemon.
pub fn spawn_notification_daemon(
    host_state: Arc<crate::host_server::HostSharedState>,
    mut session_rx: watch::Receiver<Option<ActiveDaemonSession>>,
) {
    tokio::spawn(async move {
        let mut tracker: Option<SessionCursorTracker> = None;
        loop {
            let current = session_rx.borrow_and_update().clone();
            let Some(active) = current else {
                tracker = None;
                host_state.notification_center.set_ws_connected(false);
                if session_rx.changed().await.is_err() {
                    return;
                }
                continue;
            };

            let same_principal = tracker
                .as_ref()
                .map(|t| t.storage_key == active.storage_key && t.user_id == active.session.user_id)
                .unwrap_or(false);
            if !same_principal {
                tracker = Some(SessionCursorTracker {
                    storage_key: active.storage_key.clone(),
                    user_id: active.session.user_id.clone(),
                    locale: "zh".to_string(),
                    cursor: None,
                    notified_completed_messages: VecDeque::with_capacity(64),
                    notified_dedupe_keys: VecDeque::with_capacity(128),
                    join_requests: JoinRequestTracker::default(),
                });
            }
            let tracker_ref = tracker.as_mut().unwrap();

            // Limit token reuse to this watch value. A switch also cancels
            // the retry delay so the next team need not wait for the old one.
            tokio::select! {
                changed = session_rx.changed() => {
                    host_state.notification_center.set_ws_connected(false);
                    if changed.is_err() { return; }
                }
                _ = async {
                    let delivery_queue = delivery_receipts::spawn_delivery_receipt_worker(
                        host_state.clone(),
                        active.clone(),
                        None,
                    );
                    let mut retry = StreamRetry::default();
                    loop {
                        run_single_session_stream_with_receipts(
                            &host_state,
                            &active,
                            tracker_ref,
                            &mut retry,
                            Some(&delivery_queue),
                        )
                        .await;
                        host_state.notification_center.set_ws_connected(false);
                        tokio::time::sleep(retry.delay()).await;
                    }
                } => return,
            }
        }
    });
}

fn receipt_badge_update(payload: &Value, hint: Option<&UserStreamNotificationHint>) -> Option<Value> {
    let hint = hint?;
    let cid = non_empty_str(&payload["conversation_id"])?;
    if hint.conversation_id.as_deref() != Some(cid) {
        return None;
    }
    Some(json!({
        "conversation_id": cid,
        "unread_count": hint.conversation_unread?,
        "is_muted": hint.is_muted,
    }))
}

#[cfg(test)]
async fn sync_conversations_and_cursor(
    host: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    access_token: &mut String,
) -> (Option<u64>, bool) {
    sync_conversations_and_cursor_with_receipts(host, active, access_token, None).await
}

async fn sync_conversations_and_cursor_with_receipts(
    host: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    access_token: &mut String,
    delivery_queue: Option<&delivery_receipts::DeliveryReceiptQueue>,
) -> (Option<u64>, bool) {
    let center = &host.notification_center;
    let ui = host.ui_bridge.as_ref();
    let http_client = host.im_api_client(&active.storage_key);
    let im_origin = &active.im_origin;
    if let Ok(res) = stream_read(host, active, access_token, || {
        desktop_http::SYNC
            .request(&http_client, im_origin)
    }).await {
        if matches!(res.status().as_u16(), 401 | 403) { return (None, false); }
        if res.status().is_success() {
            if let Ok(sync_json) = res.json::<Value>().await {
                if let Some(items) = sync_json["items"].as_array() {
                    host.with_notification_session(active, || center.replace_conversations(items, ui));
                }
                if let Some(queue) = delivery_queue {
                    queue.update_token(access_token.clone());
                    queue.enqueue(delivery_receipts::extract_sync_pending_receipt_ids(&sync_json));
                }
                return (sync_json["max_event_id"].as_u64(), true);
            }
        }
    }

    // Fallback to GET /im/v1/conversations if /im/v1/sync is unavailable
    if let Ok(conv_res) = stream_read(host, active, access_token, || {
        desktop_http::CONVERSATIONS
            .request(&http_client, im_origin)
    }).await {
        if conv_res.status().is_success() {
            if let Ok(conv_json) = conv_res.json::<Value>().await {
                if let Some(list) = conv_json["items"]
                    .as_array()
                    .or_else(|| conv_json.as_array())
                {
                    host.with_notification_session(active, || center.replace_conversations(list, ui));
                    return (None, true);
                }
            }
        }
    }
    (None, false)
}

const STREAM_RETRY_BASE_SECS: u64 = 2;
const STREAM_RETRY_MAX_SECS: u64 = 30;
const TICKET_COOLDOWN_POLL: Duration = Duration::from_secs(10);
const DEFAULT_429_COOLDOWN: Duration = Duration::from_secs(10);
const WS_1013_COOLDOWN: Duration = Duration::from_secs(30);
const WS_4009_REPLACED_COOLDOWN: Duration = Duration::from_secs(60);
const HEALTHY_STREAM_UPTIME: Duration = Duration::from_secs(5);

fn backoff_base_delay(consecutive_failures: u32) -> Duration {
    if consecutive_failures == 0 {
        return Duration::from_secs(STREAM_RETRY_BASE_SECS);
    }
    let shift = (consecutive_failures - 1).min(4);
    let secs = (STREAM_RETRY_BASE_SECS << shift).min(STREAM_RETRY_MAX_SECS);
    Duration::from_secs(secs)
}

#[derive(Default)]
struct StreamRetry {
    token: Option<String>,
    verified_user: Option<Value>,
    ticket_after: Option<tokio::time::Instant>,
    consecutive_failures: u32,
}

impl StreamRetry {
    fn record_failure(&mut self) {
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        self.verified_user = None;
    }

    fn reset_failures(&mut self) {
        self.consecutive_failures = 0;
    }

    fn delay_at(&self, now: tokio::time::Instant, jitter_factor: f64) -> Duration {
        let clamped_jitter = jitter_factor.clamp(0.85, 1.15);
        if self.consecutive_failures == 0 {
            if let Some(at) = self.ticket_after.filter(|at| *at > now) {
                return (at - now).min(TICKET_COOLDOWN_POLL);
            }
        }
        let base = backoff_base_delay(self.consecutive_failures);
        let jittered = base.mul_f64(clamped_jitter);
        if let Some(at) = self.ticket_after.filter(|at| *at > now) {
            return jittered.max((at - now).min(TICKET_COOLDOWN_POLL));
        }
        jittered
    }

    fn delay(&self) -> Duration {
        use rand::Rng;
        let jitter = rand::thread_rng().gen_range(0.85..=1.15);
        self.delay_at(tokio::time::Instant::now(), jitter)
    }

    fn reusable_cooldown_identity(
        &mut self,
        now: tokio::time::Instant,
        expected_user_id: &str,
    ) -> Option<(String, Value)> {
        if !self.ticket_after.is_some_and(|at| at > now) {
            self.verified_user = None;
            return None;
        }
        let user = self.verified_user.take()?;
        if user["id"].as_str() != Some(expected_user_id) {
            return None;
        }
        let token = self.token.take()?;
        Some((token, user))
    }
}

#[cfg(test)]
async fn run_single_session_stream(
    host_state: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    tracker: &mut SessionCursorTracker,
    retry: &mut StreamRetry,
) {
    run_single_session_stream_with_receipts(host_state, active, tracker, retry, None).await
}

async fn run_single_session_stream_with_receipts(
    host_state: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    tracker: &mut SessionCursorTracker,
    retry: &mut StreamRetry,
    delivery_queue: Option<&delivery_receipts::DeliveryReceiptQueue>,
) {
    let http_client = host_state.im_api_client(&active.storage_key);
    let center = &host_state.notification_center;
    let ui = host_state.ui_bridge.clone();

    let now = tokio::time::Instant::now();
    let credentials = match retry.reusable_cooldown_identity(now, &active.session.user_id) {
        Some(cached) => Some(cached),
        None => stream_credentials(host_state, active, retry.token.take()).await,
    };
    let Some((mut access_token, user)) = credentials else {
        retry.record_failure();
        return;
    };
    if let Some(queue) = delivery_queue {
        queue.update_token(access_token.clone());
    }
    let initial_token = access_token.clone();
    let self_user_id = active.session.user_id.clone();
    tracker.locale = user["locale"].as_str().unwrap_or("zh").to_string();
    ui.set_locale(&tracker.locale);
    let can_review_join_requests = matches!(user["team_role"].as_str(), Some("owner" | "admin"));
    if can_review_join_requests {
        sync_join_requests(host_state, active, tracker, &mut access_token).await;
    }

    // 2. Seed initial unread counts, mute preferences, and baseline max_event_id from GET /im/v1/sync
    let (synced_max, sync_ok) = sync_conversations_and_cursor_with_receipts(
        host_state,
        active,
        &mut access_token,
        delivery_queue,
    )
    .await;
    let resume_cursor = match tracker.cursor {
        Some(existing) => existing,
        None => {
            let baseline = synced_max.unwrap_or(0);
            tracker.cursor = Some(baseline);
            baseline
        }
    };

    // 3. Mint WS ticket and connect to /im/ws/user
    retry.token = Some(access_token.clone());
    // IM limits tickets per session. Keep the HTTP snapshots current even
    // while another upgrade would be rejected by the server.
    if retry.ticket_after.is_some_and(|at| at > tokio::time::Instant::now()) {
        if sync_ok {
            retry.reset_failures();
            if access_token == initial_token {
                retry.verified_user = Some(user);
            }
        } else {
            retry.record_failure();
        }
        return;
    }
    retry.ticket_after = None;
    retry.verified_user = None;
    if crate::host_server::lan::check(&host_state, &active.storage_key, &active.im_origin).await.is_err() {
        retry.record_failure();
        return;
    }
    let Ok(ticket_res) = desktop_http::WS_TICKET.request(&http_client, &active.im_origin, &json!({}))
        .bearer_auth(&access_token)
        .send()
        .await
    else {
        retry.record_failure();
        return;
    };
    let ticket_retry_after = ticket_res
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok()?.trim().parse::<u64>().ok())
        .filter(|s| *s > 0);
    if ticket_res.status() == reqwest::StatusCode::TOO_MANY_REQUESTS
        || (ticket_res.status() == reqwest::StatusCode::SERVICE_UNAVAILABLE
            && ticket_retry_after.is_some())
    {
        let cooldown = ticket_retry_after
            .map(|s| Duration::from_secs(s.min(60)))
            .unwrap_or(DEFAULT_429_COOLDOWN);
        retry.ticket_after = Some(tokio::time::Instant::now() + cooldown);
        retry.verified_user = Some(user);
        retry.reset_failures();
        return;
    }
    if !ticket_res.status().is_success() {
        retry.record_failure();
        return;
    }
    let Ok(ticket_json) = ticket_res.json::<Value>().await else {
        retry.record_failure();
        return;
    };
    let Some(ticket) = ticket_json["ticket"].as_str() else {
        retry.record_failure();
        return;
    };

    let Ok(mut ws_url) = url::Url::parse(&active.im_origin) else {
        retry.record_failure();
        return;
    };
    let ws_scheme = if ws_url.scheme() == "https" {
        "wss"
    } else {
        "ws"
    };
    let _ = ws_url.set_scheme(ws_scheme);
    ws_url.set_path(desktop_http::USER_SOCKET.path);
    desktop_http::UserSocketQuery { ticket: ticket.to_owned() }.append_to(&mut ws_url);

    let Ok(mut req) = ws_url.as_str().into_client_request() else {
        retry.record_failure();
        return;
    };
    if let Ok(origin_hdr) = HeaderValue::from_str(&active.im_origin) {
        req.headers_mut().insert("Origin", origin_hdr);
    }

    let bypass_direct = host_state.lan_id_for_key(&active.storage_key).is_some();
    let mut ws_stream = match host_state.network_proxy.connect_ws(req, bypass_direct).await {
        Ok(ws) => ws,
        Err(crate::network_proxy::WsConnectError::HttpRejected {
            status: 429 | 503,
            retry_after,
            ..
        }) => {
            let cooldown = retry_after
                .map(|s| Duration::from_secs(s.min(60)))
                .unwrap_or(WS_1013_COOLDOWN);
            retry.token = Some(access_token);
            retry.verified_user = Some(user);
            retry.ticket_after = Some(tokio::time::Instant::now() + cooldown);
            retry.reset_failures();
            return;
        }
        Err(_) => {
            retry.record_failure();
            return;
        }
    };

    // 4. Complete `/im/ws/user` handshake immediately with `{ op: "resume", after_event_id }`
    //    so IM marks this subscriber `ready = true` without waiting for the 30s fallback timer!
    let resume_frame = json!({
        "op": "resume",
        "after_event_id": resume_cursor,
    })
    .to_string();
    if ws_stream
        .send(TungsteniteMsg::Text(resume_frame))
        .await
        .is_err()
    {
        retry.record_failure();
        return;
    }
    retry.token = None;
    retry.verified_user = None;
    let connected_at = tokio::time::Instant::now();
    let mut saw_healthy_frame = false;
    let mut ws_cooldown = false;
    let mut ws_replaced = false;
    let mut policy_close = false;
    let mut membership_changed = false;
    if can_review_join_requests {
        // Cover requests arriving between the baseline read and the WS handshake.
        sync_join_requests(host_state, active, tracker, &mut access_token).await;
    }

    let mut pending_agent_senders: HashMap<String, String> = HashMap::new();
    let mut pending_agent_cards: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut ping_interval = tokio::time::interval(Duration::from_secs(25));
    ping_interval.tick().await;
    let legacy_ready_probe = tokio::time::sleep(Duration::from_millis(1500));
    tokio::pin!(legacy_ready_probe);
    let mut legacy_probe_sent = false;

    loop {
        tokio::select! {
            _ = &mut legacy_ready_probe, if !saw_healthy_frame && !legacy_probe_sent => {
                legacy_probe_sent = true;
                if ws_stream
                    .send(TungsteniteMsg::Text("{\"op\":\"ping\"}".to_string()))
                    .await
                    .is_err()
                {
                    break;
                }
            }
            _ = ping_interval.tick() => {
                if ws_stream
                    .send(TungsteniteMsg::Text("{\"op\":\"ping\"}".to_string()))
                    .await
                    .is_err()
                {
                    break;
                }
            }
            next_msg = ws_stream.next() => {
                let Some(Ok(msg)) = next_msg else {
                    break;
                };
                if let TungsteniteMsg::Close(frame) = msg {
                    if let Some(code) = frame.as_ref().map(|f| u16::from(f.code)) {
                        if code == 1013 {
                            ws_cooldown = true;
                        } else if code == 4009 {
                            ws_replaced = true;
                        } else if code == 1008 {
                            policy_close = true;
                        }
                    }
                    break;
                }
                let Ok(text) = msg.into_text() else {
                    continue;
                };
                let Ok(frame) = serde_json::from_str::<Value>(&text) else {
                    continue;
                };
                if !saw_healthy_frame {
                    saw_healthy_frame = true;
                    host_state.with_notification_session(active, || center.set_ws_connected(true));
                }

                match frame["op"].as_str() {
                    Some("pong") => continue,
                    Some("event") if frame["event_type"].as_str() == Some("stream.ready") => continue,
                    Some("membership_changed") => {
                        membership_changed = true;
                        break;
                    }
                    Some("resync_required") => {
                        let (latest_max, _) = sync_conversations_and_cursor_with_receipts(
                            host_state,
                            active,
                            &mut access_token,
                            delivery_queue,
                        )
                        .await;
                        if let Some(latest_max) = latest_max {
                            tracker.cursor = Some(latest_max);
                        }
                        break;
                    }
                    _ => {}
                }

                let Some((event_type, mut payload, event_id)) = unwrap_user_stream_frame(&frame) else {
                    continue;
                };
                let frame_hint = parse_frame_notification_hint(&frame);
                if let Some(eid) = event_id {
                    let prev = tracker.cursor.unwrap_or(0);
                    if eid <= prev {
                        continue;
                    }
                    tracker.cursor = Some(eid);
                }

                // Synchronize unread badge and conversation mute/title cache
                match event_type.as_str() {
                    "team.join_requests_changed" if can_review_join_requests => {
                        sync_join_requests(host_state, active, tracker, &mut access_token).await;
                    }
                    "conversation.updated" | "conversation.preference_updated" | "conversation.read" => {
                        host_state.with_notification_session(active, || center.upsert_conversation(&payload, ui.as_ref()));
                    }
                    "conversation.membership_changed"
                    | "conversation.deleted"
                    | "message.receipts_changed"
                    | "message.discarded" => {
                        // A replay can lack the live-only conversation.read frame.
                        // Without the viewer's count, use the same authoritative sync as membership changes.
                        let receipt = event_type == "message.receipts_changed";
                        if receipt {
                            if let Some(update) = receipt_badge_update(&payload, frame_hint.as_ref()) {
                                host_state.with_notification_session(active, || center.upsert_conversation(&update, ui.as_ref()));
                                continue;
                            }
                        }
                        if event_type == "message.discarded" {
                            if let Some(mid) = non_empty_str(&payload["message_id"]) {
                                pending_agent_senders.remove(mid);
                                pending_agent_cards.remove(mid);
                            }
                        }
                        let _ = sync_conversations_and_cursor_with_receipts(
                            host_state,
                            active,
                            &mut access_token,
                            delivery_queue,
                        )
                        .await;
                        if receipt {
                            continue;
                        }
                    }
                    "message.created" => {
                        if let Some(queue) = delivery_queue {
                            if let Some(mid) =
                                delivery_receipts::eligible_ws_delivery_message_id(&payload, &self_user_id)
                            {
                                queue.enqueue(vec![mid]);
                            }
                        }
                        let cid = payload["conversation_id"].as_str().unwrap_or("");
                        let sender_uid = non_empty_str(&payload["sender_user_id"])
                            .or_else(|| non_empty_str(&payload["sender"]["id"]))
                            .unwrap_or("");
                        let sender_type = non_empty_str(&payload["sender_type"])
                            .or_else(|| non_empty_str(&payload["sender"]["type"]))
                            .unwrap_or("");
                        if sender_type == "agent" {
                            if let Some(mid) =
                                non_empty_str(&payload["message_id"]).or_else(|| non_empty_str(&payload["id"]))
                            {
                                if let Some(sname) = non_empty_str(&payload["sender"]["display_name"])
                                    .or_else(|| non_empty_str(&payload["sender_display_name"]))
                                    .or_else(|| non_empty_str(&payload["sender_name"]))
                                {
                                    if pending_agent_senders.len() >= 128 {
                                        pending_agent_senders.clear();
                                    }
                                    pending_agent_senders.insert(mid.to_string(), sname.to_string());
                                }
                                if has_interactive_card(&payload) {
                                    if pending_agent_cards.len() >= 128 {
                                        pending_agent_cards.clear();
                                    }
                                    pending_agent_cards.insert(mid.to_string());
                                }
                            }
                        }
                        let attention_now = ui.window_attention();
                        let focused_here = attention_now.visible_and_focused
                            && is_viewing_conversation_route(&attention_now.current_route, cid);
                        if let Some(ref hint) = frame_hint {
                            host_state.with_notification_session(active, || apply_hint_conversation_unread(
                                center,
                                ui.as_ref(),
                                &attention_now,
                                &payload,
                                hint,
                            ));
                        } else {
                            let allowed_in_thread = is_thread_audience_allowed(&payload, &self_user_id);
                            let is_self_author = !sender_uid.is_empty()
                                && normalize_user_id(sender_uid) == normalize_user_id(&self_user_id);
                            if non_empty_str(&payload["thread_root_message_id"]).is_some() {
                                if allowed_in_thread && !is_self_author {
                                    let _ = sync_conversations_and_cursor_with_receipts(
                                        host_state,
                                        active,
                                        &mut access_token,
                                        delivery_queue,
                                    )
                                    .await;
                                }
                            } else if allowed_in_thread && !focused_here {
                                host_state.with_notification_session(active, || center.on_message_created(
                                    cid,
                                    is_self_author,
                                    payload["unread_count"].as_u64(),
                                    ui.as_ref(),
                                ));
                            }
                        }
                    }
                    "message.completed" | "permission.request" => {
                        if let Some(ref hint) = frame_hint {
                            let attention_now = ui.window_attention();
                            host_state.with_notification_session(active, || apply_hint_conversation_unread(
                                center,
                                ui.as_ref(),
                                &attention_now,
                                &payload,
                                hint,
                            ));
                        }
                    }
                    _ => {}
                }

                if let Some(ref hint) = frame_hint {
                    if !hint.eligible || hint.replayed == Some(true) {
                        continue;
                    }
                    if tracker
                        .notified_dedupe_keys
                        .iter()
                        .any(|seen| seen == &hint.dedupe_key)
                    {
                        continue;
                    }
                    let (muted_by_conv, titles_by_conv) = center.snapshot_maps();
                    let attention = ui.window_attention();
                    if let Some(notif) = classify_from_notification_hint(
                        hint,
                        &muted_by_conv,
                        &titles_by_conv,
                        &attention,
                        &tracker.locale,
                    ) {
                        if tracker.notified_dedupe_keys.len() >= 128 {
                            tracker.notified_dedupe_keys.pop_front();
                        }
                        tracker.notified_dedupe_keys.push_back(hint.dedupe_key.clone());
                        deliver_os_notification(host_state, active, &notif);
                    }
                    continue;
                }

                let is_terminal_agent_card_create = event_type == "message.created"
                    && non_empty_str(&payload["sender_type"])
                        .or_else(|| non_empty_str(&payload["sender"]["type"]))
                        == Some("agent")
                    && payload["delivery_status"].as_str() == Some("completed")
                    && has_interactive_card(&payload);
                if event_type == "message.completed" || is_terminal_agent_card_create {
                    if let Some(mid) = non_empty_str(&payload["message_id"]).map(str::to_string) {
                        if pending_agent_cards.remove(&mid) {
                            if let Some(obj) = payload.as_object_mut() {
                                obj.insert("has_interactive_card".to_string(), json!(true));
                            }
                        }
                        if tracker.notified_completed_messages.iter().any(|x| x == &mid) {
                            continue;
                        }
                        if tracker.notified_completed_messages.len() >= 64 {
                            tracker.notified_completed_messages.pop_front();
                        }
                        tracker.notified_completed_messages.push_back(mid);
                    }
                }

                let (muted_by_conv, titles_by_conv) = center.snapshot_maps();
                let attention = ui.window_attention();
                if let Some(notif) = classify_user_stream_event_localized(
                    &event_type,
                    &payload,
                    &self_user_id,
                    &muted_by_conv,
                    &titles_by_conv,
                    &pending_agent_senders,
                    &attention,
                    &tracker.locale,
                ) {
                    deliver_os_notification(host_state, active, &notif);
                }
            }
        }
    }
    if ws_cooldown || ws_replaced {
        let cooldown = if ws_replaced {
            WS_4009_REPLACED_COOLDOWN
        } else {
            WS_1013_COOLDOWN
        };
        retry.token = Some(access_token);
        retry.verified_user = Some(user);
        retry.ticket_after = Some(tokio::time::Instant::now() + cooldown);
        retry.reset_failures();
        return;
    }
    if !membership_changed && !policy_close {
        retry.token = Some(access_token);
    }
    if saw_healthy_frame || connected_at.elapsed() >= HEALTHY_STREAM_UPTIME {
        retry.reset_failures();
    } else {
        retry.record_failure();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    async fn isolated_session(origin: String) -> (
        tempfile::TempDir, crate::host_server::RunningHostServer, ActiveDaemonSession,
    ) {
        use crate::config::{DesktopCliOptions, DesktopPaths, StoredSessionEntry};
        let tmp = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {isolated_root:Some(tmp.path().to_owned()),..Default::default()}).unwrap();
        let host = crate::host_server::start_host_server(paths, Some(&origin), None, Arc::new(NoopUiBridge::default())).await.unwrap();
        let session = StoredSessionEntry {user_id:"owner".into(),owner_id:"owner".into(),username:"owner".into(),refresh_token:"valid-refresh".into(),updated_at:0,cached_user:None};
        host.state.sessions.write().unwrap().by_origin.insert(origin.clone(),session.clone());
        let active = ActiveDaemonSession {storage_key:origin.clone(),im_origin:origin,session};
        (tmp, host, active)
    }

    #[tokio::test]
    async fn notification_reads_refresh_expired_access_and_reuse_the_rotation() {
        use axum::{http::HeaderMap, routing::{get, post}, Json, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let rotations = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = rotations.clone();
        let tickets = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let requests = tickets.clone();
        let app = Router::new()
            .route("/im/v1/auth/ws-ticket", post(move || {
                requests.fetch_add(1, Ordering::SeqCst);
                async { (axum::http::StatusCode::TOO_MANY_REQUESTS, [("retry-after", "30")]) }
            }))
            .route("/im/v1/auth/me", get(|headers: HeaderMap| async move {
                if headers["authorization"] == "Bearer unavailable" {
                    return (axum::http::StatusCode::SERVICE_UNAVAILABLE, Json(json!({})));
                }
                (axum::http::StatusCode::OK, Json(json!({"id":"owner","team_role":"admin"})))
            }))
            .route("/im/v1/auth/refresh", post(move || {
                count.fetch_add(1, Ordering::SeqCst);
                async { Json(json!({
                "access_token":"fresh", "refresh_token":"rotated", "user":{
                    "id":"owner", "owner_id":"owner", "username":"owner", "display_name":"Owner",
                    "locale":"en", "membership_status":"active", "team_role":"owner", "is_company_admin":true,
                    "default_entry_node_id":null, "owned_node_ids":[], "created_at":"2026-12-12T00:00:00Z"
                }
            })) } }))
            .route("/im/v1/sync", get(|headers: HeaderMap| async move {
                if headers.get("authorization").and_then(|v| v.to_str().ok()) != Some("Bearer fresh") {
                    return (axum::http::StatusCode::UNAUTHORIZED, Json(json!({})));
                }
                (axum::http::StatusCode::OK, Json(json!({"items":[], "max_event_id":42})))
            }))
            .route("/im/v1/company/members", get(|headers: HeaderMap| async move {
                if headers.get("authorization").and_then(|v| v.to_str().ok()) != Some("Bearer fresh") {
                    return (axum::http::StatusCode::UNAUTHORIZED, Json(json!({"detail":"expired"})));
                }
                (axum::http::StatusCode::OK, Json(json!({"members":[{"id":"new-request","membership_status":"pending"}],"next_cursor":null})))
            }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap(); });
        let (_tmp, host, active) = isolated_session(origin).await;
        let mut tracker = SessionCursorTracker {storage_key:active.storage_key.clone(),user_id:"owner".into(),locale:"en".into(),cursor:None,notified_completed_messages:VecDeque::new(),notified_dedupe_keys:VecDeque::new(),join_requests:JoinRequestTracker::default()};
        let mut token = "expired".to_string();
        assert_eq!(sync_conversations_and_cursor(&host.state, &active, &mut token).await, (Some(42), true));
        assert_eq!(token, "fresh");
        sync_join_requests(&host.state, &active, &mut tracker, &mut token).await;
        assert!(tracker.join_requests.seen_ids.contains("new-request"));
        let (_, user) = stream_credentials(&host.state, &active, Some(token)).await.unwrap();
        assert_eq!(user["team_role"], "admin");
        assert_eq!(rotations.load(Ordering::SeqCst), 1);
        let mut expired = "expired".to_owned();
        sync_join_requests(&host.state, &active, &mut tracker, &mut expired).await;
        assert_eq!(expired, "fresh");
        assert_eq!(rotations.load(Ordering::SeqCst), 2);
        let (renewed, _) = stream_credentials(&host.state, &active, Some("unavailable".into())).await.unwrap();
        assert_eq!(renewed, "fresh");
        assert_eq!(rotations.load(Ordering::SeqCst), 3);
        let mut retry = StreamRetry { token: Some(renewed), ..Default::default() };
        for _ in 0..2 {
            tracker.cursor = None;
            run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;
            assert_eq!(tracker.cursor, Some(42));
        }
        assert_eq!(tickets.load(Ordering::SeqCst), 1);
        assert_eq!(host.state.sessions.read().unwrap().by_origin[&active.storage_key].refresh_token,"rotated");
        server.abort();
    }

    #[test]
    fn join_requests_notify_only_new_unfocused_ids_and_do_not_replay_after_reconnect() {
        let pending = |id: &str| json!({"id":id,"username":id,"display_name":id,"membership_status":"pending"});
        let mut tracker = JoinRequestTracker::default();
        assert!(tracker.observe(&[pending("old")], false, "zh-CN").is_empty());
        let notifications = tracker.observe(&[pending("old"), pending("new")], false, "zh-CN");
        assert_eq!(notifications.len(), 1);
        assert_eq!(notifications[0].body, "new 申请加入团队");
        assert_eq!(notifications[0].target_route, "/chat?join_requests=1");
        assert!(tracker.observe(&[pending("old"), pending("new")], false, "zh-CN").is_empty());
        assert!(tracker.observe(&[pending("focused")], true, "en").is_empty());
        assert!(tracker.observe(&[pending("focused")], false, "en").is_empty());
        assert!(tracker.observe(&[], false, "en").is_empty());
        assert!(tracker.observe(&[pending("new")], false, "en").is_empty());
        let mut other_principal = JoinRequestTracker::default();
        assert!(other_principal.observe(&[pending("new")], false, "en").is_empty());
    }

    #[tokio::test]
    async fn join_request_snapshot_reads_every_pending_page_and_rejects_forbidden_reads() {
        use axum::{extract::Query, http::HeaderMap, routing::get, Json, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/im/v1/company/members", get(|headers: HeaderMap, Query(query): Query<HashMap<String,String>>| async move {
            if headers.get("authorization").and_then(|value| value.to_str().ok()) != Some("Bearer admin") {
                return (axum::http::StatusCode::FORBIDDEN, Json(json!({"detail":"forbidden"})));
            }
            assert_eq!(query.get("status").map(String::as_str), Some("pending"));
            let (id, next) = if query.get("cursor").is_some_and(|cursor| cursor == "next") { ("second", Value::Null) } else { ("first", json!("next")) };
            (axum::http::StatusCode::OK, Json(json!({"members":[{"id":id,"membership_status":"pending"}],"next_cursor":next})))
        }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap(); });
        let (_tmp, host, active) = isolated_session(origin).await;
        let members = pending_join_requests(&host.state, &active, &mut "admin".to_string()).await.unwrap();
        assert_eq!(members.iter().map(|member| member["id"].as_str().unwrap()).collect::<Vec<_>>(), vec!["first","second"]);
        assert!(pending_join_requests(&host.state, &active, &mut "ordinary-member".to_string()).await.is_none());
        server.abort();
    }

    #[test]
    fn classifies_canonical_im_ws_user_data_envelopes_and_respects_mute_and_focus() {
        let mut muted = HashMap::new();
        muted.insert("muted-conv".to_string(), true);
        let mut titles = HashMap::new();
        titles.insert("c1".to_string(), "研发群".to_string());
        let mut pending_agents = HashMap::new();
        pending_agents.insert("m-agent-1".to_string(), "研发助手 PA".to_string());

        let hidden = WindowAttentionState {
            visible_and_focused: false,
            current_route: "/chat/c1".to_string(),
            ..Default::default()
        };
        let focused_same = WindowAttentionState {
            window_visible: true,
            visible_and_focused: true,
            current_route: "/chat/c1".to_string(),
            ..Default::default()
        };

        // 1. Canonical non-streaming `message.completed` (where `sender` came from earlier `message.created` in `data`)
        let completed_frame = json!({
            "op": "event",
            "event_type": "message.completed",
            "event_id": 12,
            "conversation_id": "c1",
            "data": {
                "message_id": "m-agent-1",
                "content": "整理完毕",
                "token_usage": null,
                "delivery_status": "completed"
            }
        });
        let (et, body, eid) = unwrap_user_stream_frame(&completed_frame).unwrap();
        assert_eq!(eid, Some(12));
        let completed = classify_user_stream_event_with_senders(
            &et,
            &body,
            "u-self",
            &muted,
            &titles,
            &pending_agents,
            &hidden,
        )
        .unwrap();
        assert_eq!(completed.kind, "message_completed");
        assert_eq!(completed.title, "研发助手 PA · 回复完成");
        assert_eq!(completed.target_route, "/chat/c1");
        assert!(classify_user_stream_event(
            "message.completed",
            &json!({ "conversation_id": "c1", "content": "整理完毕" }),
            "u-self",
            &muted,
            &titles,
            &focused_same,
        )
        .is_none());
        assert!(classify_user_stream_event(
            "message.completed",
            &json!({ "conversation_id": "muted-conv", "content": "quiet" }),
            "u-self",
            &muted,
            &titles,
            &hidden,
        )
        .is_none());

        // 2. Canonical `message.created` with top-level `sender_type` + `sender_user_id` inside `data`
        let self_frame = json!({
            "op": "event",
            "event_type": "message.created",
            "conversation_id": "c1",
            "data": {
                "message_id": "m-self",
                "sender_type": "user",
                "sender_user_id": "u-self",
                "content": "mine"
            }
        });
        let (et_self, body_self, _) = unwrap_user_stream_frame(&self_frame).unwrap();
        assert!(classify_user_stream_event(
            &et_self,
            &body_self,
            "u-self",
            &muted,
            &titles,
            &hidden,
        )
        .is_none());

        let mention_frame = json!({
            "op": "event",
            "event_type": "message.created",
            "conversation_id": "muted-conv",
            "data": {
                "message_id": "m-mention",
                "sender_type": "user",
                "sender_user_id": "u-peer",
                "sender": { "type": "user", "id": "u-peer", "display_name": "小林" },
                "content": "请看下 <mention type=\"user\" target_id=\"u-self\" /> 这个构建"
            }
        });
        let (et_men, body_men, _) = unwrap_user_stream_frame(&mention_frame).unwrap();
        let mention = classify_user_stream_event(
            &et_men,
            &body_men,
            "u-self",
            &muted,
            &titles,
            &hidden,
        )
        .unwrap();
        assert_eq!(mention.kind, "mention");
        assert_eq!(mention.target_route, "/chat/muted-conv");

        // 3. Canonical `permission.request` (`permission_request` nested inside `data`) -> /chat/<id>
        let perm_frame = json!({
            "op": "event",
            "event_type": "permission.request",
            "conversation_id": "c1",
            "data": {
                "message_id": "m-perm",
                "permission_request": {
                    "request_id": "req-1",
                    "tool_name": "bash",
                    "tool_input": { "command": "ls" },
                    "question": "Allow bash?",
                    "options": ["allow", "deny"],
                    "status": "pending"
                }
            }
        });
        let (et_perm, body_perm, _) = unwrap_user_stream_frame(&perm_frame).unwrap();
        let chat_perm = classify_user_stream_event(
            &et_perm,
            &body_perm,
            "u-self",
            &muted,
            &titles,
            &hidden,
        )
        .unwrap();
        assert_eq!(chat_perm.kind, "chat_permission");
        assert_eq!(chat_perm.target_route, "/chat/c1");

        // 4. `agent.work.updated` never triggers native OS notifications (active approvals live in chat)
        assert!(classify_user_stream_event(
            "agent.work.updated",
            &json!({ "agent_id": "eng-1", "display_name": "研发助手 E1", "main_execution": "waiting_permission" }),
            "u-self",
            &muted,
            &titles,
            &hidden,
        )
        .is_none());

        // 5. Muted conversation suppresses `permission.request`, and English locale formats localized copy
        assert!(classify_user_stream_event(
            "permission.request",
            &json!({ "conversation_id": "muted-conv", "permission_request": { "tool_name": "bash", "status": "pending" } }),
            "u-self",
            &muted,
            &titles,
            &hidden,
        )
        .is_none());

        let en_done = classify_user_stream_event_localized(
            "message.completed",
            &json!({ "conversation_id": "c1", "message_id": "m-agent-1", "content": "All done" }),
            "u-self",
            &muted,
            &titles,
            &pending_agents,
            &hidden,
            "en-US",
        )
        .unwrap();
        assert_eq!(en_done.title, "研发助手 PA · Reply ready");
    }

    #[test]
    fn filters_unfollowed_group_threads_and_deep_links_followed_threads_and_interactive_cards() {
        let muted = HashMap::new();
        let mut titles = HashMap::new();
        titles.insert("c-group".to_string(), "产品讨论群".to_string());
        let mut pending_agents = HashMap::new();
        pending_agents.insert("m-card-done".to_string(), "交互助手".to_string());

        let hidden = WindowAttentionState {
            visible_and_focused: false,
            current_route: "/chat".to_string(),
            ..Default::default()
        };
        let focused_prefix_neighbor = WindowAttentionState {
            window_visible: true,
            visible_and_focused: true,
            current_route: "/chat/c-group-2".to_string(),
            ..Default::default()
        };

        // 1. Unfollowed group thread reply (`thread_notify_user_ids` excludes `u-self`) is suppressed
        assert!(classify_user_stream_event(
            "message.created",
            &json!({
                "conversation_id": "c-group",
                "message_id": "m-t1",
                "thread_root_message_id": "root-42",
                "thread_notify_user_ids": ["u-other"],
                "sender_type": "user",
                "sender_user_id": "u-peer",
                "sender_display_name": "阿杰",
                "content": "这个话题里继续讨论"
            }),
            "u-self",
            &muted,
            &titles,
            &hidden,
        )
        .is_none());

        // 2. Followed group thread reply (`thread_notify_user_ids` includes `u-self`) deep-links to `?thread=root-42`
        //    and is NOT falsely suppressed when focused on a prefix-neighbor route `/chat/c-group-2`
        let followed_thread = classify_user_stream_event(
            "message.created",
            &json!({
                "conversation_id": "c-group",
                "message_id": "m-t2",
                "thread_root_message_id": "root-42",
                "thread_notify_user_ids": ["u-other", "u-self"],
                "sender_type": "user",
                "sender_user_id": "u-peer",
                "sender_display_name": "阿杰",
                "content": "已同步给你"
            }),
            "u-self",
            &muted,
            &titles,
            &focused_prefix_neighbor,
        )
        .unwrap();
        assert_eq!(followed_thread.kind, "human_message");
        assert_eq!(followed_thread.target_route, "/chat/c-group?thread=root-42");

        // 3. Thread-scoped `permission.request` respects `thread_notify_user_ids` and deep-links to `?thread=`
        assert!(classify_user_stream_event(
            "permission.request",
            &json!({
                "conversation_id": "c-group",
                "thread_root_message_id": "root-42",
                "thread_notify_user_ids": ["u-other"],
                "permission_request": { "tool_name": "bash", "status": "pending" }
            }),
            "u-self",
            &muted,
            &titles,
            &hidden,
        )
        .is_none());
        let thread_perm = classify_user_stream_event(
            "permission.request",
            &json!({
                "conversation_id": "c-group",
                "thread_root_message_id": "root-42",
                "thread_notify_user_ids": ["u-self"],
                "permission_request": { "tool_name": "bash", "status": "pending" }
            }),
            "u-self",
            &muted,
            &titles,
            &hidden,
        )
        .unwrap();
        assert_eq!(thread_perm.target_route, "/chat/c-group?thread=root-42");

        // 4. Card-only Agent completion (`has_interactive_card` or terminal `publishAgent` `message.created`)
        let card_completed = classify_user_stream_event_with_senders(
            "message.completed",
            &json!({
                "conversation_id": "c-group",
                "message_id": "m-card-done",
                "content": "",
                "has_interactive_card": true,
                "delivery_status": "completed"
            }),
            "u-self",
            &muted,
            &titles,
            &pending_agents,
            &hidden,
        )
        .unwrap();
        assert_eq!(card_completed.kind, "message_completed");
        assert_eq!(card_completed.body, "[交互卡片]");

        let publish_card_created = classify_user_stream_event_localized(
            "message.created",
            &json!({
                "conversation_id": "c-group",
                "message_id": "m-pub-card",
                "thread_root_message_id": "root-99",
                "thread_notify_user_ids": ["u-self"],
                "sender_type": "agent",
                "sender_user_id": "agent:pa",
                "sender_display_name": "PA",
                "content": "",
                "delivery_status": "completed",
                "interactive": { "format": "openui", "source": "root = Text(\"Hi\")" }
            }),
            "u-self",
            &muted,
            &titles,
            &pending_agents,
            &hidden,
            "en",
        )
        .unwrap();
        assert_eq!(publish_card_created.kind, "message_completed");
        assert_eq!(publish_card_created.title, "PA · Reply ready");
        assert_eq!(publish_card_created.body, "[Interactive card]");
        assert_eq!(publish_card_created.target_route, "/chat/c-group?thread=root-99");
    }

    #[test]
    fn receipt_badge_is_viewer_scoped_and_requires_an_authoritative_count() {
        let center = NotificationCenterState::default();
        let ui = NoopUiBridge::default();
        center.replace_conversations(&[
            json!({"id":"one","unread_count":3}),
            json!({"id":"two","unread_count":2}),
            json!({"id":"watch","is_observer":true}),
        ], &ui);
        for (cid, muted, total) in [("one",false,3), ("watch",false,3), ("two",true,1)] {
            let payload = json!({"conversation_id":cid});
            let mut hint = parse_frame_notification_hint(&json!({"notification_hint":{
                "conversation_id":cid, "eligible":false, "replayed":true, "dedupe_key":"receipt:8",
                "is_muted":muted, "mentions_viewer":false, "conversation_unread":1, "target_route":"/chat"
            }})).unwrap();
            let update = receipt_badge_update(&payload, Some(&hint)).unwrap();
            center.upsert_conversation(&update, &ui);
            assert_eq!(center.unread(), total);
            assert!(receipt_badge_update(&json!({"conversation_id":"other"}), Some(&hint)).is_none());
            hint.conversation_unread = None;
            assert!(receipt_badge_update(&payload, Some(&hint)).is_none());
        }
        assert!(receipt_badge_update(&json!({}), None).is_none());
    }

    #[test]
    fn matches_shared_unread_badge_golden_vectors_and_syncs_read_and_mute_frames() {
        #[derive(Deserialize)]
        struct VectorFile {
            cases: Vec<UnreadCase>,
        }
        #[derive(Deserialize)]
        struct UnreadCase {
            id: String,
            conversations: Vec<Value>,
            expected_row_unread: HashMap<String, u64>,
            expected_badge_total: u64,
        }

        let raw = include_str!("../../../src/IM/shared/unread-badge-test-cases.json");
        let parsed: VectorFile = serde_json::from_str(raw).expect("valid unread vector json");
        let center = NotificationCenterState::default();
        let ui = NoopUiBridge::default();

        for case in parsed.cases {
            for item in &case.conversations {
                let cid = item["id"].as_str().unwrap();
                let row = compute_conversation_row_unread(
                    item["unread_count"].as_i64(),
                    item["local_unseen"].as_bool().unwrap_or(false),
                );
                assert_eq!(row, case.expected_row_unread[cid], "{}:{}", case.id, cid);
            }
            assert_eq!(
                compute_unread_badge_total(&case.conversations),
                case.expected_badge_total,
                "pure {}",
                case.id
            );
            center.replace_conversations(&case.conversations, &ui);
            assert_eq!(center.unread(), case.expected_badge_total, "center {}", case.id);
            assert_eq!(
                *ui.badge_count.lock().unwrap(),
                case.expected_badge_total,
                "badge {}",
                case.id
            );
        }

        // Verify live `conversation.read` and `conversation.preference_updated` badge sync
        center.replace_conversations(
            &[
                json!({ "id": "c-agent", "unread_count": 4, "is_muted": false }),
                json!({ "id": "c-team", "unread_count": 2, "is_muted": false }),
            ],
            &ui,
        );
        assert_eq!(center.unread(), 6);

        center.upsert_conversation(
            &json!({ "conversation_id": "c-agent", "unread_count": 0, "is_muted": false }),
            &ui,
        );
        assert_eq!(center.unread(), 2);
        assert_eq!(*ui.badge_count.lock().unwrap(), 2);

        center.upsert_conversation(
            &json!({ "conversation_id": "c-team", "unread_count": 2, "is_muted": true }),
            &ui,
        );
        assert_eq!(center.unread(), 0);
        assert_eq!(*ui.badge_count.lock().unwrap(), 0);

        // Verify `message.completed` (e.g. streaming Agent @mention in a group thread) and
        // `permission.request` materialize `conversation_unread` on the Desktop badge unless focused
        let unfocused = WindowAttentionState {
            window_visible: true,
            visible_and_focused: false,
            current_route: "/chat/other".to_string(),
            ..Default::default()
        };
        let completed_hint = parse_frame_notification_hint(&json!({
            "notification_hint": {
                "eligible": true,
                "kind": "mention",
                "dedupe_key": "message:m-stream-men",
                "is_muted": false,
                "mentions_viewer": true,
                "conversation_id": "c-agent",
                "conversation_title": "Agent Thread",
                "conversation_unread": 1,
                "target_route": "/chat/c-agent?thread=root-1"
            }
        }))
        .unwrap();
        apply_hint_conversation_unread(
            &center,
            &ui,
            &unfocused,
            &json!({ "conversation_id": "c-agent" }),
            &completed_hint,
        );
        assert_eq!(center.unread(), 1);
        assert_eq!(*ui.badge_count.lock().unwrap(), 1);

        let focused_same_chat = WindowAttentionState {
            window_visible: true,
            visible_and_focused: true,
            current_route: "/chat/c-agent?thread=root-1".to_string(),
            ..Default::default()
        };
        let perm_hint = parse_frame_notification_hint(&json!({
            "notification_hint": {
                "eligible": true,
                "kind": "chat_permission",
                "dedupe_key": "perm:req-1",
                "is_muted": false,
                "mentions_viewer": false,
                "conversation_id": "c-agent",
                "conversation_unread": 3,
                "target_route": "/chat/c-agent?thread=root-1"
            }
        }))
        .unwrap();
        apply_hint_conversation_unread(
            &center,
            &ui,
            &focused_same_chat,
            &json!({ "conversation_id": "c-agent" }),
            &perm_hint,
        );
        assert_eq!(center.unread(), 1, "focused active chat must not inflate badge");
        apply_hint_conversation_unread(
            &center,
            &ui,
            &unfocused,
            &json!({}),
            &perm_hint,
        );
        assert_eq!(center.unread(), 3);
        assert_eq!(*ui.badge_count.lock().unwrap(), 3);
    }

    #[test]
    fn consumes_notification_hint_for_external_shadow_work_short_circuit_and_mute_override() {
        let mut muted = HashMap::new();
        muted.insert("muted-grp".to_string(), true);
        let titles = HashMap::new();
        let hidden = WindowAttentionState {
            visible_and_focused: false,
            current_route: "/chat".to_string(),
            ..Default::default()
        };

        // 1. Owner's own Feishu/WeChat mirror message (`eligible: false`) is suppressed
        let self_mirror_frame = json!({
            "op": "event",
            "event_type": "message.created",
            "notification_hint": {
                "eligible": false,
                "dedupe_key": "message:m-self-wx",
                "is_muted": false,
                "mentions_viewer": false,
                "conversation_id": "wx-shadow",
                "target_route": "/chat/wx-shadow"
            }
        });
        let self_hint = parse_frame_notification_hint(&self_mirror_frame).unwrap();
        assert!(classify_from_notification_hint(&self_hint, &muted, &titles, &hidden, "zh").is_none());

        // 2. External peer inbound message (`eligible: true`) notifies even though `sender_user_id == owner`
        let peer_frame = json!({
            "op": "event",
            "event_type": "message.created",
            "notification_hint": {
                "eligible": true,
                "kind": "human_message",
                "dedupe_key": "message:m-peer-wx",
                "is_muted": false,
                "mentions_viewer": false,
                "conversation_id": "wx-shadow",
                "conversation_title": "客户微信",
                "sender_name": "张客户",
                "preview_text": "合同已发你",
                "target_route": "/chat/wx-shadow"
            }
        });
        let peer_hint = parse_frame_notification_hint(&peer_frame).unwrap();
        let peer_notif = classify_from_notification_hint(&peer_hint, &muted, &titles, &hidden, "zh").unwrap();
        assert_eq!(peer_notif.kind, "human_message");
        assert_eq!(peer_notif.title, "张客户");
        assert_eq!(peer_notif.body, "合同已发你");
        assert_eq!(peer_notif.target_route, "/chat/wx-shadow");

        // 3. Muted @mention passes while ordinary muted message is suppressed
        let muted_mention_hint = parse_frame_notification_hint(&json!({
            "notification_hint": {
                "eligible": true,
                "kind": "mention",
                "dedupe_key": "message:m-men",
                "is_muted": true,
                "mentions_viewer": true,
                "conversation_id": "muted-grp",
                "sender_name": "小林",
                "preview_text": "@Owner 请确认",
                "target_route": "/chat/muted-grp?thread=root-1"
            }
        }))
        .unwrap();
        let men_notif =
            classify_from_notification_hint(&muted_mention_hint, &muted, &titles, &hidden, "zh").unwrap();
        assert_eq!(men_notif.kind, "mention");
        assert_eq!(men_notif.target_route, "/chat/muted-grp?thread=root-1");

        // 4. Retired `work_permission` wire hint decodes as Unknown and is safely ignored
        let retired_work_perm = parse_frame_notification_hint(&json!({
            "notification_hint": {
                "eligible": true,
                "kind": "work_permission",
                "dedupe_key": "work-perm:pa_main:s1:t1",
                "is_muted": false,
                "mentions_viewer": false,
                "agent_id": "pa_main",
                "sender_name": "PA Main",
                "target_route": "/settings/agents/pa_main?view=work"
            }
        }))
        .unwrap();
        assert!(classify_from_notification_hint(&retired_work_perm, &muted, &titles, &hidden, "en").is_none());

        // 5. Read-only observer conversations (`eligible: false` and `is_observer: true`) never notify or increment unread
        let observer_hint = parse_frame_notification_hint(&json!({
            "notification_hint": {
                "eligible": false,
                "dedupe_key": "message:m-obs",
                "is_muted": false,
                "mentions_viewer": false,
                "conversation_id": "bob-pa",
                "conversation_unread": 0,
                "target_route": "/chat/bob-pa"
            }
        }))
        .unwrap();
        assert!(classify_from_notification_hint(&observer_hint, &muted, &titles, &hidden, "zh").is_none());

        let center = NotificationCenterState::default();
        let ui = NoopUiBridge::default();
        center.replace_conversations(
            &[
                json!({ "id": "member-1", "title": "Alice", "unread_count": 2, "is_muted": false, "is_observer": false }),
                json!({ "id": "bob-pa", "title": "Bob ↔ PA", "unread_count": 5, "is_muted": false, "is_observer": true }),
            ],
            &ui,
        );
        assert_eq!(center.unread(), 2);
        center.on_message_created("bob-pa", false, Some(1), &ui);
        assert_eq!(center.unread(), 2);
    }

    #[test]
    fn escape_toast_xml_strips_xml10_illegal_control_chars_and_preserves_valid_markup() {
        let raw = "\x1b[32mBuild & <Deploy>\x1b[0m\x00\x07\x08\x0b\x0c\x1f\u{FFFE}\u{FFFF}\nLine 2\t'\"quoted\"'\r\n中文 🚀";
        let escaped = escape_toast_xml(raw);
        assert_eq!(
            escaped,
            "[32mBuild &amp; &lt;Deploy&gt;[0m\nLine 2\t&apos;&quot;quoted&quot;&apos;\r\n中文 🚀"
        );
        assert!(!escaped.chars().any(|ch| !is_valid_xml10_char(ch)));
    }

    #[tokio::test]
    async fn stream_retry_backs_off_exponentially_offline_and_caches_profile_during_429_cooldown() {
        use axum::{http::HeaderMap, routing::{get, post}, Json, Router};

        // 1. Deterministic exponential backoff schedule & jitter bounds.
        assert_eq!(backoff_base_delay(0), Duration::from_secs(2));
        assert_eq!(backoff_base_delay(1), Duration::from_secs(2));
        assert_eq!(backoff_base_delay(2), Duration::from_secs(4));
        assert_eq!(backoff_base_delay(3), Duration::from_secs(8));
        assert_eq!(backoff_base_delay(4), Duration::from_secs(16));
        assert_eq!(backoff_base_delay(5), Duration::from_secs(30));
        assert_eq!(backoff_base_delay(99), Duration::from_secs(30));

        let t0 = tokio::time::Instant::now();
        let mut r = StreamRetry::default();
        assert_eq!(r.delay_at(t0, 1.0), Duration::from_secs(2));
        r.record_failure();
        r.record_failure();
        r.record_failure();
        assert_eq!(r.delay_at(t0, 1.0), Duration::from_secs(8));
        assert_eq!(r.delay_at(t0, 0.5), Duration::from_millis(6800));
        assert_eq!(r.delay_at(t0, 2.0), Duration::from_millis(9200));

        // Ensure reusable_cooldown_identity never drops `token` when `verified_user` is absent.
        let mut partial_cooldown = StreamRetry {
            token: Some("keep-me".to_string()),
            verified_user: None,
            ticket_after: Some(t0 + Duration::from_secs(10)),
            consecutive_failures: 0,
        };
        assert!(partial_cooldown.reusable_cooldown_identity(t0, "owner").is_none());
        assert_eq!(partial_cooldown.token.as_deref(), Some("keep-me"));

        // 2. Offline endpoint increments consecutive_failures instead of flat 2s spin.
        let (_off_tmp, off_host, off_active) =
            isolated_session("http://127.0.0.1:1".to_string()).await;
        let mut off_tracker = SessionCursorTracker {
            storage_key: off_active.storage_key.clone(),
            user_id: "owner".into(),
            locale: "zh".into(),
            cursor: None,
            notified_completed_messages: VecDeque::new(),
            notified_dedupe_keys: VecDeque::new(),
            join_requests: JoinRequestTracker::default(),
        };
        let mut off_retry = StreamRetry::default();
        for expected in 1..=3 {
            run_single_session_stream(&off_host.state, &off_active, &mut off_tracker, &mut off_retry).await;
            assert_eq!(off_retry.consecutive_failures, expected);
        }

        // 3. During WS 429 cooldown (even on empty DB `max_event_id: null` and missing `Retry-After` header),
        //    `/im/v1/auth/me` is fetched only once while `/im/v1/sync` continues without failure backoff.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let me_calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let me_cnt = me_calls.clone();
        let sync_calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let sync_cnt = sync_calls.clone();
        let ticket_calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let ticket_cnt = ticket_calls.clone();

        let app = Router::new()
            .route("/im/v1/auth/me", get(move |headers: HeaderMap| {
                let me_cnt = me_cnt.clone();
                async move {
                    assert_eq!(headers["authorization"], "Bearer tok-1");
                    me_cnt.fetch_add(1, Ordering::SeqCst);
                    (axum::http::StatusCode::OK, Json(json!({"id": "owner", "team_role": "member"})))
                }
            }))
            .route("/im/v1/sync", get(move || {
                let sync_cnt = sync_cnt.clone();
                async move {
                    sync_cnt.fetch_add(1, Ordering::SeqCst);
                    (axum::http::StatusCode::OK, Json(json!({"items": [], "max_event_id": null})))
                }
            }))
            .route("/im/v1/auth/ws-ticket", post(move || {
                let ticket_cnt = ticket_cnt.clone();
                async move {
                    ticket_cnt.fetch_add(1, Ordering::SeqCst);
                    axum::http::StatusCode::TOO_MANY_REQUESTS
                }
            }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap(); });
        let (_tmp, host, active) = isolated_session(origin).await;
        let mut tracker = SessionCursorTracker {
            storage_key: active.storage_key.clone(),
            user_id: "owner".into(),
            locale: "zh".into(),
            cursor: None,
            notified_completed_messages: VecDeque::new(),
            notified_dedupe_keys: VecDeque::new(),
            join_requests: JoinRequestTracker::default(),
        };
        let mut retry = StreamRetry {
            token: Some("tok-1".to_string()),
            ..Default::default()
        };
        for _ in 0..3 {
            run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;
        }
        assert_eq!(me_calls.load(Ordering::SeqCst), 1, "cached verified_user must skip /auth/me during 429 cooldown");
        assert_eq!(sync_calls.load(Ordering::SeqCst), 3, "/sync must continue updating unread snapshots during cooldown");
        assert_eq!(ticket_calls.load(Ordering::SeqCst), 1, "default 10s cooldown must prevent 2s WS ticket hammering");
        assert_eq!(retry.consecutive_failures, 0, "empty-DB 200 OK /sync must not be treated as failure");
        let delay = retry.delay_at(tokio::time::Instant::now(), 1.0);
        assert!(delay > Duration::from_secs(5) && delay <= TICKET_COOLDOWN_POLL, "cooldown delay={delay:?}");
        server.abort();
    }

    #[tokio::test]
    async fn ws_close_1013_enters_cooldown_and_normal_close_preserves_access_token() {
        use axum::extract::ws::{CloseFrame as AxumCloseFrame, Message as AxumMsg, WebSocketUpgrade};
        use axum::{http::HeaderMap, routing::{get, post}, Json, Router};
        use std::sync::atomic::AtomicUsize;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let me_calls = Arc::new(AtomicUsize::new(0));
        let ticket_calls = Arc::new(AtomicUsize::new(0));
        let close_mode = Arc::new(std::sync::atomic::AtomicU16::new(1013));

        let me_cnt = me_calls.clone();
        let ticket_cnt = ticket_calls.clone();
        let mode_ws = close_mode.clone();

        let app = Router::new()
            .route("/im/v1/auth/me", get(move |headers: HeaderMap| {
                let me_cnt = me_cnt.clone();
                async move {
                    assert_eq!(headers["authorization"], "Bearer tok-live");
                    me_cnt.fetch_add(1, Ordering::SeqCst);
                    (axum::http::StatusCode::OK, Json(json!({"id": "owner", "team_role": "member"})))
                }
            }))
            .route("/im/v1/sync", get(|| async {
                (axum::http::StatusCode::OK, Json(json!({"items": [], "max_event_id": 1})))
            }))
            .route("/im/v1/auth/ws-ticket", post(move || {
                let ticket_cnt = ticket_cnt.clone();
                async move {
                    ticket_cnt.fetch_add(1, Ordering::SeqCst);
                    (axum::http::StatusCode::OK, Json(json!({"ticket": "t-1"})))
                }
            }))
            .route("/im/ws/user", get(move |ws: WebSocketUpgrade| {
                let mode_ws = mode_ws.clone();
                async move {
                    ws.on_upgrade(move |mut socket| async move {
                        let code = mode_ws.load(Ordering::SeqCst);
                        if code == 1013 {
                            let _ = socket.send(AxumMsg::Close(Some(AxumCloseFrame {
                                code: 1013,
                                reason: "busy".into(),
                            }))).await;
                        } else if code == 4009 {
                            let _ = socket
                                .send(AxumMsg::Text(
                                    "{\"op\":\"event\",\"event_type\":\"stream.ready\",\"data\":{}}".into(),
                                ))
                                .await;
                            let _ = socket.send(AxumMsg::Close(Some(AxumCloseFrame {
                                code: 4009,
                                reason: "replaced".into(),
                            }))).await;
                        } else {
                            let _ = socket.send(AxumMsg::Text("{\"op\":\"pong\"}".into())).await;
                            let _ = socket.send(AxumMsg::Close(Some(AxumCloseFrame {
                                code: 1012,
                                reason: "restart".into(),
                            }))).await;
                        }
                    })
                }
            }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let (_tmp, host, active) = isolated_session(origin).await;
        host.state.session_tx.send_if_modified(|cur| {
            *cur = Some(active.clone());
            false
        });
        let mut tracker = SessionCursorTracker {
            storage_key: active.storage_key.clone(),
            user_id: "owner".into(),
            locale: "zh".into(),
            cursor: None,
            notified_completed_messages: VecDeque::new(),
            notified_dedupe_keys: VecDeque::new(),
            join_requests: JoinRequestTracker::default(),
        };
        let mut retry = StreamRetry {
            token: Some("tok-live".to_string()),
            ..Default::default()
        };

        // 1. Server closes WS with 1013 -> enters ~30s cooldown, keeps ws_connected false, preserves token & verified_user, no failure backoff.
        run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;
        assert!(!host.state.notification_center.is_ws_connected());
        assert_eq!(retry.consecutive_failures, 0);
        assert_eq!(retry.token.as_deref(), Some("tok-live"));
        assert!(retry.verified_user.is_some());
        assert!(retry.ticket_after.is_some_and(|at| at > tokio::time::Instant::now() + Duration::from_secs(20)));
        // Immediate second call during cooldown must reuse identity and skip /ws-ticket.
        run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;
        assert_eq!(me_calls.load(Ordering::SeqCst), 1);
        assert_eq!(ticket_calls.load(Ordering::SeqCst), 1);

        // 2. Normal 1012 close after healthy frame preserves access token instead of forcing refresh rotation.
        retry.ticket_after = None;
        close_mode.store(1012, Ordering::SeqCst);
        run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;
        assert_eq!(retry.consecutive_failures, 0);
        assert_eq!(retry.token.as_deref(), Some("tok-live"));

        // 3. Server closes WS with 4009 ("replaced") -> enters calm ~60s cooldown, preserves token & verified_user, skips /ws-ticket.
        retry.ticket_after = None;
        close_mode.store(4009, Ordering::SeqCst);
        let tickets_before_4009 = ticket_calls.load(Ordering::SeqCst);
        run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;
        assert_eq!(retry.consecutive_failures, 0);
        assert_eq!(retry.token.as_deref(), Some("tok-live"));
        assert!(retry.verified_user.is_some());
        assert!(retry.ticket_after.is_some_and(|at| at > tokio::time::Instant::now() + Duration::from_secs(50)));
        run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;
        assert_eq!(ticket_calls.load(Ordering::SeqCst), tickets_before_4009 + 1);

        server.abort();
    }

    #[tokio::test]
    async fn ws_pre_upgrade_503_enters_cooldown_and_stream_ready_marks_connected() {
        use axum::extract::ws::{CloseFrame as AxumCloseFrame, Message as AxumMsg, WebSocketUpgrade};
        use axum::response::IntoResponse;
        use axum::{http::HeaderMap, routing::{get, post}, Json, Router};
        use std::sync::atomic::AtomicUsize;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let ticket_calls = Arc::new(AtomicUsize::new(0));
        let ws_mode = Arc::new(AtomicUsize::new(0)); // 0 = HTTP 503, 1 = stream.ready then close 1012

        let ticket_cnt = ticket_calls.clone();
        let mode_ws = ws_mode.clone();

        let app = Router::new()
            .route("/im/v1/auth/me", get(|headers: HeaderMap| async move {
                assert_eq!(headers["authorization"], "Bearer tok-ready");
                (axum::http::StatusCode::OK, Json(json!({"id": "owner", "team_role": "member"})))
            }))
            .route("/im/v1/sync", get(|| async {
                (axum::http::StatusCode::OK, Json(json!({"items": [], "max_event_id": 1})))
            }))
            .route("/im/v1/auth/ws-ticket", post(move || {
                let ticket_cnt = ticket_cnt.clone();
                async move {
                    ticket_cnt.fetch_add(1, Ordering::SeqCst);
                    (axum::http::StatusCode::OK, Json(json!({"ticket": "t-ready"})))
                }
            }))
            .route("/im/ws/user", get(move |ws: WebSocketUpgrade| {
                let mode_ws = mode_ws.clone();
                async move {
                    if mode_ws.load(Ordering::SeqCst) == 0 {
                        return (
                            axum::http::StatusCode::SERVICE_UNAVAILABLE,
                            [("retry-after", "25")],
                            Json(json!({"detail": "too many active realtime connections", "retry_after": 25})),
                        )
                            .into_response();
                    }
                    ws.on_upgrade(|mut socket| async move {
                        let _ = socket
                            .send(AxumMsg::Text(
                                "{\"op\":\"event\",\"event_type\":\"stream.ready\",\"data\":{}}".into(),
                            ))
                            .await;
                        let _ = socket
                            .send(AxumMsg::Close(Some(AxumCloseFrame {
                                code: 1012,
                                reason: "restart".into(),
                            })))
                            .await;
                    })
                    .into_response()
                }
            }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let (_tmp, host, active) = isolated_session(origin).await;
        host.state.session_tx.send_if_modified(|cur| {
            *cur = Some(active.clone());
            false
        });
        let mut tracker = SessionCursorTracker {
            storage_key: active.storage_key.clone(),
            user_id: "owner".into(),
            locale: "zh".into(),
            cursor: None,
            notified_completed_messages: VecDeque::new(),
            notified_dedupe_keys: VecDeque::new(),
            join_requests: JoinRequestTracker::default(),
        };
        let mut retry = StreamRetry {
            token: Some("tok-ready".to_string()),
            ..Default::default()
        };

        // 1. Pre-upgrade HTTP 503 + Retry-After: 25 enters cooldown, keeps ws_connected false, and skips next /ws-ticket.
        run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;
        assert!(!host.state.notification_center.is_ws_connected());
        assert_eq!(retry.consecutive_failures, 0);
        assert_eq!(retry.token.as_deref(), Some("tok-ready"));
        assert!(retry.verified_user.is_some());
        assert!(retry.ticket_after.is_some_and(|at| at > tokio::time::Instant::now() + Duration::from_secs(18)));
        run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;
        assert_eq!(ticket_calls.load(Ordering::SeqCst), 1);

        // 2. Once admitted with `stream.ready`, ws_connected flips true cleanly and failure counter stays 0.
        retry.ticket_after = None;
        ws_mode.store(1, Ordering::SeqCst);
        run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;
        assert!(host.state.notification_center.is_ws_connected());
        assert_eq!(retry.consecutive_failures, 0);
        assert_eq!(retry.token.as_deref(), Some("tok-ready"));

        server.abort();
    }

    #[test]
    fn has_stale_toast_entry_continues_past_xml_errors_to_detect_stale_toasts() {
        let mut logged_errors: Vec<(u32, &'static str)> = Vec::new();
        let active_scope = "0".repeat(64);
        let stale_scope = "1".repeat(64);
        let make_link = |scope: &str, route: &str| {
            let mut link = url::Url::parse("crewden-desktop://open").unwrap();
            link.query_pairs_mut()
                .append_pair("notification_scope", scope)
                .append_pair("route", route);
            link.to_string()
        };
        let matching_link = make_link(&active_scope, "/chat/c1");
        let stale_link = make_link(&stale_scope, "/chat/c2");

        // Toast #0 throws COM/XML error, Toast #1 matches, Toast #2 is stale -> must continue and detect staleness.
        let stale = has_stale_toast_entry(
            3,
            |i| match i {
                0 => Err("missing launch attribute"),
                1 => Ok(matching_link.clone()),
                _ => Ok(stale_link.clone()),
            },
            |i, err| logged_errors.push((i, err)),
            Some(&active_scope),
        );
        assert!(stale);
        assert_eq!(logged_errors, vec![(0, "missing launch attribute")]);

        // If every readable toast matches scope, unreadable entries are skipped without falsely triggering clear.
        logged_errors.clear();
        let not_stale = has_stale_toast_entry(
            2,
            |i| match i {
                0 => Err("corrupt xml"),
                _ => Ok(matching_link.clone()),
            },
            |i, err| logged_errors.push((i, err)),
            Some(&active_scope),
        );
        assert!(!not_stale);
        assert_eq!(logged_errors, vec![(0, "corrupt xml")]);
    }

    #[tokio::test]
    async fn hung_notification_http_calls_time_out_without_waiting_150s() {
        use axum::{routing::{get, post}, Json, Router};
        use std::sync::atomic::AtomicUsize;

        let sync_hits = Arc::new(AtomicUsize::new(0));
        let conv_hits = Arc::new(AtomicUsize::new(0));
        let ticket_hits = Arc::new(AtomicUsize::new(0));

        let hang = |counter: Arc<AtomicUsize>| {
            move || {
                let counter = counter.clone();
                async move {
                    counter.fetch_add(1, Ordering::SeqCst);
                    std::future::pending::<()>().await;
                    axum::http::StatusCode::OK
                }
            }
        };

        let sync_app = Router::new()
            .route("/im/v1/sync", get(hang(sync_hits.clone())))
            .route("/im/v1/conversations", get(hang(conv_hits.clone())));
        let sync_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let sync_origin = format!("http://{}", sync_listener.local_addr().unwrap());
        let sync_server = tokio::spawn(async move { axum::serve(sync_listener, sync_app).await.unwrap() });

        let ticket_app = Router::new()
            .route("/im/v1/auth/me", get(|| async {
                (axum::http::StatusCode::OK, Json(json!({"id": "owner", "team_role": "member"})))
            }))
            .route("/im/v1/sync", get(|| async {
                (axum::http::StatusCode::OK, Json(json!({"items": [], "max_event_id": 1})))
            }))
            .route("/im/v1/auth/ws-ticket", post(hang(ticket_hits.clone())));
        let ticket_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ticket_origin = format!("http://{}", ticket_listener.local_addr().unwrap());
        let ticket_server = tokio::spawn(async move { axum::serve(ticket_listener, ticket_app).await.unwrap() });

        let (_tmp_sync, host_sync, active_sync) = isolated_session(sync_origin).await;
        let (_tmp_ticket, host_ticket, active_ticket) = isolated_session(ticket_origin).await;

        let (sync_res, ticket_res) = tokio::join!(
            async {
                let mut token = "tok-sync".to_string();
                let start = tokio::time::Instant::now();
                let out = sync_conversations_and_cursor(&host_sync.state, &active_sync, &mut token).await;
                (start.elapsed(), out)
            },
            async {
                let mut tracker = SessionCursorTracker {
                    storage_key: active_ticket.storage_key.clone(),
                    user_id: "owner".into(),
                    locale: "zh".into(),
                    cursor: None,
                    notified_completed_messages: VecDeque::new(),
                    notified_dedupe_keys: VecDeque::new(),
                    join_requests: JoinRequestTracker::default(),
                };
                let mut retry = StreamRetry {
                    token: Some("tok-ticket".into()),
                    ..Default::default()
                };
                let start = tokio::time::Instant::now();
                run_single_session_stream(&host_ticket.state, &active_ticket, &mut tracker, &mut retry).await;
                (start.elapsed(), retry.consecutive_failures)
            },
        );

        let expected_sync_total = Duration::from_secs(10) * 2;
        assert_eq!(sync_res.1, (None, false));
        assert!(sync_res.0 >= expected_sync_total.saturating_sub(Duration::from_millis(250)));
        assert!(sync_res.0 < expected_sync_total + Duration::from_secs(6));
        assert_eq!(sync_hits.load(Ordering::SeqCst), 1);
        assert_eq!(conv_hits.load(Ordering::SeqCst), 1);

        let expected_ticket = Duration::from_secs(8);
        assert_eq!(ticket_res.1, 1);
        assert!(!host_ticket.state.notification_center.is_ws_connected());
        assert!(ticket_res.0 >= expected_ticket.saturating_sub(Duration::from_millis(250)));
        assert!(ticket_res.0 < expected_ticket + Duration::from_secs(4));
        assert_eq!(ticket_hits.load(Ordering::SeqCst), 1);

        sync_server.abort();
        ticket_server.abort();
    }

    #[test]
    fn delivery_receipt_filters_ws_and_sync_ids() {
        assert_eq!(
            delivery_receipts::eligible_ws_delivery_message_id(
                &json!({
                    "message_id": "m-main",
                    "sender_user_id": "peer-1",
                    "receipts_requested": true
                }),
                "owner"
            ),
            Some("m-main".to_string())
        );
        assert_eq!(
            delivery_receipts::eligible_ws_delivery_message_id(
                &json!({
                    "message_id": "m-thread",
                    "thread_root_message_id": "root-1",
                    "sender_user_id": "peer-1",
                    "receipts_requested": true
                }),
                "owner"
            ),
            Some("m-thread".to_string())
        );
        // Self-authored, non-requested, or relay mirror IDs are never confirmed.
        assert_eq!(
            delivery_receipts::eligible_ws_delivery_message_id(
                &json!({
                    "message_id": "m-self",
                    "sender_user_id": "user:owner",
                    "receipts_requested": true
                }),
                "owner"
            ),
            None
        );
        assert_eq!(
            delivery_receipts::eligible_ws_delivery_message_id(
                &json!({
                    "message_id": "m-no-flag",
                    "sender_user_id": "peer-1"
                }),
                "owner"
            ),
            None
        );
        assert_eq!(
            delivery_receipts::eligible_ws_delivery_message_id(
                &json!({
                    "message_id": "m-1:relay:task-9",
                    "sender_user_id": "peer-1",
                    "receipts_requested": true
                }),
                "owner"
            ),
            None
        );
        assert_eq!(
            delivery_receipts::extract_sync_pending_receipt_ids(&json!({
                "pending_receipt_message_ids": ["s-1", " ", "s-2:relay:t1", "s-3"]
            })),
            vec!["s-1".to_string(), "s-3".to_string()]
        );
    }

    #[tokio::test]
    async fn delivery_receipt_worker_confirms_ws_and_sync_ids_with_401_refresh_and_batching_without_calling_read() {
        use axum::{
            extract::ws::{Message as AxumWsMsg, WebSocketUpgrade},
            http::HeaderMap,
            routing::{get, post},
            Json, Router,
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let confirmed_batches: Arc<Mutex<Vec<Vec<String>>>> = Arc::new(Mutex::new(Vec::new()));
        let read_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let receipt_attempts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let saw_read_ids_field = Arc::new(AtomicBool::new(false));

        let batches_clone = confirmed_batches.clone();
        let attempts_clone = receipt_attempts.clone();
        let saw_read_clone = saw_read_ids_field.clone();
        let read_hits_clone = read_hits.clone();

        let app = Router::new()
            .route(
                "/im/v1/auth/me",
                get(|| async {
                    (
                        axum::http::StatusCode::OK,
                        Json(json!({"id":"owner","team_role":"member","locale":"en"})),
                    )
                }),
            )
            .route(
                "/im/v1/auth/refresh",
                post(|| async {
                    Json(json!({
                        "access_token":"fresh",
                        "refresh_token":"rotated",
                        "user":{
                            "id":"owner", "owner_id":"owner", "username":"owner", "display_name":"Owner",
                            "locale":"en", "membership_status":"active", "team_role":"member", "is_company_admin":false,
                            "default_entry_node_id":null, "owned_node_ids":[], "created_at":"2026-12-12T00:00:00Z"
                        }
                    }))
                }),
            )
            .route(
                "/im/v1/sync",
                get(|| async {
                    Json(json!({
                        "items": [],
                        "max_event_id": 10,
                        "pending_receipt_message_ids": ["m-sync-1", "m-sync-2"]
                    }))
                }),
            )
            .route(
                "/im/v1/auth/ws-ticket",
                post(|| async { Json(json!({"ticket":"t-rcpt","expires_in":60})) }),
            )
            .route(
                "/im/ws/user",
                get(|ws: WebSocketUpgrade| async move {
                    ws.on_upgrade(|mut socket| async move {
                        let _ = socket.recv().await;
                        let _ = socket
                            .send(AxumWsMsg::Text(
                                json!({"op":"event","event_type":"stream.ready","data":{}}).to_string(),
                            ))
                            .await;
                        let _ = socket
                            .send(AxumWsMsg::Text(
                                json!({
                                    "op": "event",
                                    "event_type": "message.created",
                                    "event_id": 11,
                                    "conversation_id": "c-1",
                                    "data": {
                                        "message_id": "m-ws-main",
                                        "sender_type": "user",
                                        "sender_user_id": "peer-1",
                                        "content": "hello",
                                        "receipts_requested": true
                                    }
                                })
                                .to_string(),
                            ))
                            .await;
                        let _ = socket
                            .send(AxumWsMsg::Text(
                                json!({
                                    "op": "event",
                                    "event_type": "message.created",
                                    "event_id": 12,
                                    "conversation_id": "c-1",
                                    "data": {
                                        "message_id": "m-ws-thread",
                                        "thread_root_message_id": "root-1",
                                        "sender_type": "user",
                                        "sender_user_id": "peer-2",
                                        "content": "thread reply",
                                        "receipts_requested": true
                                    }
                                })
                                .to_string(),
                            ))
                            .await;
                        let _ = socket
                            .send(AxumWsMsg::Text(
                                json!({
                                    "op": "event",
                                    "event_type": "message.created",
                                    "event_id": 13,
                                    "conversation_id": "c-1",
                                    "data": {
                                        "message_id": "m-ws-self",
                                        "sender_type": "user",
                                        "sender_user_id": "owner",
                                        "content": "my own msg",
                                        "receipts_requested": true
                                    }
                                })
                                .to_string(),
                            ))
                            .await;
                        let _ = socket.close().await;
                    })
                }),
            )
            .route(
                "/im/v1/message-receipts",
                post(move |headers: HeaderMap, Json(body): Json<Value>| {
                    let batches = batches_clone.clone();
                    let attempts = attempts_clone.clone();
                    let saw_read = saw_read_clone.clone();
                    async move {
                        if body.get("read_message_ids").is_some() {
                            saw_read.store(true, Ordering::SeqCst);
                        }
                        if headers.get("authorization").and_then(|v| v.to_str().ok())
                            != Some("Bearer fresh")
                        {
                            return (axum::http::StatusCode::UNAUTHORIZED, Json(json!({})));
                        }
                        let attempt = attempts.fetch_add(1, Ordering::SeqCst);
                        if attempt == 0 {
                            return (axum::http::StatusCode::SERVICE_UNAVAILABLE, Json(json!({})));
                        }
                        let ids: Vec<String> = body["message_ids"]
                            .as_array()
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|v| v.as_str().map(str::to_owned))
                                    .collect()
                            })
                            .unwrap_or_default();
                        batches.lock().unwrap().push(ids);
                        (axum::http::StatusCode::OK, Json(json!({"ok": true})))
                    }
                }),
            )
            .route(
                "/im/v1/conversations/:id/read",
                post(move || {
                    let hits = read_hits_clone.clone();
                    async move {
                        hits.fetch_add(1, Ordering::SeqCst);
                        (axum::http::StatusCode::OK, Json(json!({})))
                    }
                }),
            );

        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let (_tmp, host, active) = isolated_session(origin).await;

        let queue = delivery_receipts::spawn_delivery_receipt_worker_with_backoff(
            host.state.clone(),
            active.clone(),
            Some("expired".to_string()),
            Duration::from_millis(15),
            Duration::from_millis(60),
        );
        let mut tracker = SessionCursorTracker {
            storage_key: active.storage_key.clone(),
            user_id: "owner".into(),
            locale: "en".into(),
            cursor: None,
            notified_completed_messages: VecDeque::new(),
            notified_dedupe_keys: VecDeque::new(),
            join_requests: JoinRequestTracker::default(),
        };
        let mut retry = StreamRetry {
            token: Some("expired".to_string()),
            ..Default::default()
        };

        run_single_session_stream_with_receipts(
            &host.state,
            &active,
            &mut tracker,
            &mut retry,
            Some(&queue),
        )
        .await;

        // Wait for sync + WS delivery IDs to settle after 401 refresh + 503 retry.
        let expected_stream_ids: HashSet<String> = ["m-sync-1", "m-sync-2", "m-ws-main", "m-ws-thread"]
            .into_iter()
            .map(str::to_owned)
            .collect();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        loop {
            let confirmed: HashSet<String> = confirmed_batches
                .lock()
                .unwrap()
                .iter()
                .flat_map(|b| b.iter().cloned())
                .collect();
            if expected_stream_ids.is_subset(&confirmed) {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "timed out waiting for delivery receipts; got {:?}",
                confirmed
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }

        // Verify batching >100 deduplicated IDs into chunks of <=100 without blocking.
        let mut bulk: Vec<String> = (0..125).map(|i| format!("bulk-{i}")).collect();
        bulk.push("bulk-0".to_string());
        bulk.push("bulk-42".to_string());
        queue.enqueue(bulk);

        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        loop {
            let confirmed: HashSet<String> = confirmed_batches
                .lock()
                .unwrap()
                .iter()
                .flat_map(|b| b.iter().cloned())
                .collect();
            if confirmed.len() >= 129 {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "timed out waiting for bulk batches; got {} ids",
                confirmed.len()
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }

        let batches = confirmed_batches.lock().unwrap().clone();
        assert!(batches.iter().all(|b| !b.is_empty() && b.len() <= 100));
        let all_ids: Vec<String> = batches.into_iter().flatten().collect();
        let unique_ids: HashSet<String> = all_ids.iter().cloned().collect();
        assert_eq!(all_ids.len(), unique_ids.len(), "expected deduplicated IDs");
        assert!(!unique_ids.contains("m-ws-self"));
        assert!(!saw_read_ids_field.load(Ordering::SeqCst));
        assert_eq!(read_hits.load(Ordering::SeqCst), 0);

        drop(queue);
        server.abort();
    }
}
