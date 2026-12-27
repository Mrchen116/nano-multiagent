use super::WindowAttentionState;
use crate::generated_contracts::{
    UserNotificationKindContract, UserStreamNotificationHint, WireEnum,
};
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopNotificationRecord {
    pub kind: String,
    pub title: String,
    pub body: String,
    pub target_route: String,
    pub request_id: Option<String>,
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

    let thread_root = hint
        .thread_root_message_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if attention.visible_and_focused
        && !cid.is_empty()
        && is_viewing_notification_target(&attention.current_route, cid, thread_root)
    {
        return None;
    }

    let en = locale.trim().to_ascii_lowercase().starts_with("en");
    let thread_title = hint
        .thread_title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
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
            let t = match thread_title {
                Some(tt) => format!("{} · {}", s, tt),
                None => s.to_string(),
            };
            (t, b)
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
            let base = if en {
                format!("{} mentioned you", s)
            } else {
                format!("{} 在会话中 @提及了你", s)
            };
            let t = match thread_title {
                Some(tt) => format!("{} · {}", base, tt),
                None => base,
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
            let t = match thread_title {
                Some(tt) => format!("{} · {}", s, tt),
                None if en => format!("{} · Reply ready", s),
                None => format!("{} · 回复完成", s),
            };
            (t, b)
        }
        UserNotificationKindContract::ChatPermission => {
            let tool = hint
                .tool_name
                .as_deref()
                .unwrap_or(if en { "tool action" } else { "工具执行" });
            let base = if en {
                "Tool approval requested".to_string()
            } else {
                "工具权限待确认".to_string()
            };
            let t = match thread_title {
                Some(tt) => format!("{} · {}", base, tt),
                None => base,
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

    let request_id = if *kind == UserNotificationKindContract::ChatPermission {
        hint.dedupe_key
            .strip_prefix("perm:")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    } else {
        None
    };

    Some(DesktopNotificationRecord {
        kind: kind.as_str().to_string(),
        title,
        body,
        target_route: hint.target_route.clone(),
        request_id,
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

pub(super) fn non_empty_str<'a>(val: &'a Value) -> Option<&'a str> {
    val.as_str().map(str::trim).filter(|s| !s.is_empty())
}

pub(super) fn normalize_user_id(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed.strip_prefix("user:").unwrap_or(trimmed)
}

pub(super) fn is_thread_audience_allowed(payload: &Value, self_user_id: &str) -> bool {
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

pub(super) fn is_viewing_conversation_route(current_route: &str, cid: &str) -> bool {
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

/// Thread-aware focus check: when a notification targets a side thread, only suppress if
/// the active route is on that exact conversation AND its `?thread=` query matches.
pub(super) fn is_viewing_notification_target(
    current_route: &str,
    cid: &str,
    thread_root_id: Option<&str>,
) -> bool {
    if !is_viewing_conversation_route(current_route, cid) {
        return false;
    }
    let Some(target_thread) = thread_root_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    let Some((_, query_and_hash)) = current_route.split_once('?') else {
        return false;
    };
    let query = query_and_hash.split('#').next().unwrap_or("");
    url::form_urlencoded::parse(query.as_bytes()).any(|(k, v)| k == "thread" && v == target_thread)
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

pub(super) fn has_interactive_card(payload: &Value) -> bool {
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
            let thread_root = non_empty_str(&payload["thread_root_message_id"]);
            if attention.visible_and_focused
                && is_viewing_notification_target(&attention.current_route, cid, thread_root)
            {
                return None;
            }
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
                request_id: None,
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
            let thread_root = non_empty_str(&payload["thread_root_message_id"]);
            if attention.visible_and_focused
                && is_viewing_notification_target(&attention.current_route, cid, thread_root)
            {
                return None;
            }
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
                request_id: None,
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
            let thread_root = non_empty_str(&payload["thread_root_message_id"])
                .or_else(|| non_empty_str(&req_obj["thread_root_message_id"]));
            if attention.visible_and_focused
                && is_viewing_notification_target(&attention.current_route, cid, thread_root)
            {
                return None;
            }
            let target_route = build_conversation_target_route(cid, thread_root);
            let tool = non_empty_str(&req_obj["tool_name"])
                .or_else(|| non_empty_str(&req_obj["tool"]))
                .or_else(|| non_empty_str(&payload["tool_name"]))
                .or_else(|| non_empty_str(&payload["tool"]))
                .unwrap_or(if en { "tool action" } else { "工具执行" });
            let request_id = non_empty_str(&req_obj["request_id"])
                .or_else(|| non_empty_str(&payload["request_id"]))
                .map(str::to_string);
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
                request_id,
            })
        }
        _ => None,
    }
}
