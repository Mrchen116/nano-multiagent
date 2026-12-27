use super::classification::{is_viewing_notification_target, non_empty_str};
use super::{DesktopUiBridge, WindowAttentionState};
use crate::generated_contracts::UserStreamNotificationHint;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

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

    #[cfg(test)]
    pub(super) fn record_delivered_notification(&self, record: super::DesktopNotificationRecord) {
        self.delivered_notifications.lock().unwrap().push(record);
    }

    #[cfg(test)]
    pub(super) fn record_dismiss_filter(&self, filter: super::dismiss::DismissFilter) {
        self.dismiss_filters.lock().unwrap().push(filter);
    }

    #[cfg(test)]
    pub(super) fn take_delivered_notifications(&self) -> Vec<super::DesktopNotificationRecord> {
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
