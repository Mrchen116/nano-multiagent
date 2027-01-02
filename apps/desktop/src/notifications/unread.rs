use super::classification::{is_viewing_notification_target, non_empty_str};
use super::{DesktopUiBridge, WindowAttentionState};
use crate::generated_contracts::UserStreamNotificationHint;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

#[derive(Debug, Clone, Default)]
struct ConvSummaryEntry {
    unread: u64,
    muted: bool,
    observer: bool,
    title: String,
    latest_route: Option<String>,
    last_unread_seq: u64,
    recency_key: String,
    list_rank: usize,
}

fn sanitize_local_route(route: &str) -> Option<String> {
    let trimmed = route.trim();
    if trimmed.starts_with('/') && !trimmed.starts_with("//") {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn default_chat_route(cid: &str) -> String {
    format!("/chat/{cid}")
}

fn extract_recency_key(item: &Value) -> String {
    non_empty_str(&item["last_message_at"])
        .or_else(|| non_empty_str(&item["updated_at"]))
        .or_else(|| non_empty_str(&item["created_at"]))
        .unwrap_or("")
        .to_string()
}

fn extract_chat_conversation_id(route: &str) -> Option<&str> {
    let rest = route.trim().strip_prefix("/chat/")?;
    let cid = rest.split(['?', '#', '/']).next().unwrap_or("").trim();
    if cid.is_empty() {
        None
    } else {
        Some(cid)
    }
}

fn pick_latest_unread_route(conversations: &HashMap<String, ConvSummaryEntry>) -> Option<String> {
    conversations
        .iter()
        .filter(|(_, entry)| entry.unread > 0 && !entry.muted && !entry.observer)
        .max_by(|(cid_a, a), (cid_b, b)| {
            (
                a.last_unread_seq,
                a.recency_key.as_str(),
                a.list_rank,
                cid_a.as_str(),
            )
                .cmp(&(
                    b.last_unread_seq,
                    b.recency_key.as_str(),
                    b.list_rank,
                    cid_b.as_str(),
                ))
        })
        .map(|(cid, entry)| {
            entry
                .latest_route
                .clone()
                .unwrap_or_else(|| default_chat_route(cid))
        })
}

pub struct NotificationCenterState {
    unread_total: Mutex<u64>,
    conversations: Mutex<HashMap<String, ConvSummaryEntry>>,
    unread_seq: AtomicU64,
    ws_connected: AtomicBool,
    #[cfg(test)]
    delivered_notifications: Mutex<Vec<super::DesktopNotificationRecord>>,
    #[cfg(test)]
    dismiss_filters: Mutex<Vec<super::dismiss::DismissFilter>>,
}

impl Default for NotificationCenterState {
    fn default() -> Self {
        Self {
            unread_total: Mutex::new(0),
            conversations: Mutex::new(HashMap::new()),
            unread_seq: AtomicU64::new(0),
            ws_connected: AtomicBool::new(false),
            #[cfg(test)]
            delivered_notifications: Mutex::new(Vec::new()),
            #[cfg(test)]
            dismiss_filters: Mutex::new(Vec::new()),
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
    let thread_root = hint
        .thread_root_message_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| non_empty_str(&payload["thread_root_message_id"]));
    let focused_here = attention.visible_and_focused
        && is_viewing_notification_target(&attention.current_route, cid, thread_root);
    if !focused_here {
        if let Some(unread) = hint.conversation_unread {
            center.upsert_conversation_with_route(
                &json!({
                    "conversation_id": cid,
                    "unread_count": unread,
                    "is_muted": hint.is_muted,
                    "title": hint.conversation_title.as_deref().unwrap_or(""),
                }),
                Some(hint.target_route.as_str()),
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

    fn next_unread_seq(&self) -> u64 {
        self.unread_seq.fetch_add(1, Ordering::Relaxed) + 1
    }

    /// Return whether `route` targets an active unmuted, non-observer conversation that currently
    /// has positive unread count (used to distinguish normal unreads from zero-unread alerts).
    pub fn has_unread_for_route(&self, route: &str) -> bool {
        let Some(cid) = extract_chat_conversation_id(route) else {
            return false;
        };
        let guard = self.conversations.lock().unwrap();
        guard
            .get(cid)
            .is_some_and(|entry| entry.unread > 0 && !entry.muted && !entry.observer)
    }

    pub fn clear_conversations(&self, ui: &dyn DesktopUiBridge) {
        self.conversations.lock().unwrap().clear();
        self.set_unread(0);
        ui.update_unread_target(None);
        ui.clear_unread_badge();
    }

    pub fn remove_conversation(&self, cid: &str, ui: &dyn DesktopUiBridge) {
        if cid.is_empty() {
            return;
        }
        let (total, latest_route) = {
            let mut guard = self.conversations.lock().unwrap();
            guard.remove(cid);
            let total: u64 = guard.values().map(|c| c.unread).sum();
            let latest_route = pick_latest_unread_route(&guard);
            (total, latest_route)
        };
        self.set_unread(total);
        ui.update_unread_target(latest_route.as_deref());
        ui.update_unread_badge(total);
    }

    pub fn replace_conversations(&self, items: &[Value], ui: &dyn DesktopUiBridge) {
        let (total, latest_route) = {
            let mut guard = self.conversations.lock().unwrap();
            let had_existing = !guard.is_empty();
            let total_items = items.len();
            let mut next: HashMap<String, ConvSummaryEntry> = HashMap::with_capacity(total_items);
            for (idx, item) in items.iter().enumerate() {
                if let Some(cid) = item["id"].as_str() {
                    let muted = item["is_muted"].as_bool().unwrap_or(false);
                    let observer = item["is_observer"].as_bool().unwrap_or(false);
                    let row_unread = compute_conversation_row_unread(
                        item["unread_count"].as_i64(),
                        item["local_unseen"].as_bool().unwrap_or(false),
                    );
                    let effective_unread = if muted || observer { 0 } else { row_unread };
                    let title = item["title"].as_str().unwrap_or("").to_string();
                    let recency_key = extract_recency_key(item);
                    let prev = guard.get(cid);
                    let (last_unread_seq, latest_route) = if effective_unread == 0 {
                        (0, None)
                    } else if let Some(prev_entry) = prev {
                        let bumped = effective_unread > prev_entry.unread;
                        let seq = if bumped {
                            self.next_unread_seq()
                        } else {
                            prev_entry.last_unread_seq
                        };
                        let route = prev_entry
                            .latest_route
                            .clone()
                            .or_else(|| Some(default_chat_route(cid)));
                        (seq, route)
                    } else {
                        let seq = if had_existing {
                            self.next_unread_seq()
                        } else {
                            0
                        };
                        (seq, Some(default_chat_route(cid)))
                    };
                    next.insert(
                        cid.to_string(),
                        ConvSummaryEntry {
                            unread: effective_unread,
                            muted,
                            observer,
                            title,
                            latest_route,
                            last_unread_seq,
                            recency_key,
                            list_rank: total_items.saturating_sub(idx),
                        },
                    );
                }
            }
            let total: u64 = next.values().map(|c| c.unread).sum();
            let latest_route = pick_latest_unread_route(&next);
            *guard = next;
            (total, latest_route)
        };
        self.set_unread(total);
        ui.update_unread_target(latest_route.as_deref());
        ui.update_unread_badge(total);
    }

    pub fn upsert_conversation(&self, item: &Value, ui: &dyn DesktopUiBridge) {
        self.upsert_conversation_with_route(item, None, ui);
    }

    pub(crate) fn upsert_conversation_with_route(
        &self,
        item: &Value,
        route_override: Option<&str>,
        ui: &dyn DesktopUiBridge,
    ) {
        let Some(cid) = item["id"]
            .as_str()
            .or_else(|| item["conversation_id"].as_str())
        else {
            return;
        };
        let (total, latest_route) = {
            let mut guard = self.conversations.lock().unwrap();
            let entry = guard.entry(cid.to_string()).or_default();
            let prev_unread = entry.unread;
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
            let recency = extract_recency_key(item);
            if !recency.is_empty() {
                entry.recency_key = recency;
            }
            if entry.unread == 0 {
                entry.last_unread_seq = 0;
                entry.latest_route = None;
            } else if entry.unread > prev_unread || entry.latest_route.is_none() {
                if entry.unread > prev_unread {
                    entry.last_unread_seq = self.next_unread_seq();
                }
                entry.latest_route = route_override
                    .and_then(sanitize_local_route)
                    .or_else(|| Some(default_chat_route(cid)));
            } else if let Some(valid_route) = route_override.and_then(sanitize_local_route) {
                entry.latest_route = Some(valid_route);
            }
            let total: u64 = guard.values().map(|c| c.unread).sum();
            let latest_route = pick_latest_unread_route(&guard);
            (total, latest_route)
        };
        self.set_unread(total);
        ui.update_unread_target(latest_route.as_deref());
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
        let update_opt = {
            let mut guard = self.conversations.lock().unwrap();
            let entry = guard.entry(cid.to_string()).or_default();
            if entry.muted || entry.observer {
                None
            } else {
                let prev_unread = entry.unread;
                entry.unread = explicit_unread.unwrap_or_else(|| entry.unread.saturating_add(1));
                if entry.unread == 0 {
                    entry.last_unread_seq = 0;
                    entry.latest_route = None;
                } else {
                    if entry.unread > prev_unread || entry.last_unread_seq == 0 {
                        entry.last_unread_seq = self.next_unread_seq();
                    }
                    entry.latest_route = Some(default_chat_route(cid));
                }
                let total = guard.values().map(|c| c.unread).sum::<u64>();
                let latest_route = pick_latest_unread_route(&guard);
                Some((total, latest_route))
            }
        };
        if let Some((total, latest_route)) = update_opt {
            self.set_unread(total);
            ui.update_unread_target(latest_route.as_deref());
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

    #[cfg(test)]
    pub(super) fn record_delivered_notification(&self, record: super::DesktopNotificationRecord) {
        self.delivered_notifications.lock().unwrap().push(record);
    }

    #[cfg(test)]
    pub(super) fn record_dismiss_filter(&self, filter: super::dismiss::DismissFilter) {
        self.dismiss_filters.lock().unwrap().push(filter);
    }

    #[cfg(test)]
    pub(crate) fn take_delivered_notifications(&self) -> Vec<super::DesktopNotificationRecord> {
        std::mem::take(&mut *self.delivered_notifications.lock().unwrap())
    }

    #[cfg(test)]
    pub(super) fn take_dismiss_filters(&self) -> Vec<super::dismiss::DismissFilter> {
        std::mem::take(&mut *self.dismiss_filters.lock().unwrap())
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

pub(super) fn receipt_badge_update(payload: &Value, hint: Option<&UserStreamNotificationHint>) -> Option<Value> {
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
