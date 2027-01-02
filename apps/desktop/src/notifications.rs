//! Shared resident stream, cursor recovery and notification deduplication.

mod classification;
#[path = "delivery_receipts.rs"]
mod delivery_receipts;
mod dismiss;
mod ui;
mod unread;

pub use classification::{
    classify_from_notification_hint, classify_user_stream_event,
    classify_user_stream_event_localized, classify_user_stream_event_with_senders,
    parse_frame_notification_hint, unwrap_user_stream_frame, DesktopNotificationRecord,
};
use classification::{
    has_interactive_card, is_thread_audience_allowed, is_viewing_notification_target,
    non_empty_str, normalize_user_id,
};
pub use ui::{DesktopUiBridge, NoopUiBridge, WindowAttentionState};
pub(crate) use unread::apply_hint_conversation_unread;
use unread::receipt_badge_update;
pub use unread::{compute_conversation_row_unread, compute_unread_badge_total, NotificationCenterState};

mod delivery;
#[cfg(target_os = "macos")]
pub(crate) mod macos_notify;
#[cfg(any(target_os = "windows", test))]
mod toast;
#[cfg(target_os = "windows")]
mod windows_notify;

pub use delivery::ActiveDaemonSession;
pub(crate) use delivery::{
    apply_stream_locale_if_unset, clear_stale_notifications, delivered_notification_summaries,
};
use delivery::{
    deliver_os_notification, dismiss_notifications, handle_conversation_hidden,
    matches_notification_scope,
};
pub use dismiss::{ConversationUnreadSnapshot, DeliveredNotificationMeta, DismissFilter};
use dismiss::{
    dismiss_filter_for_conversation_read, dismiss_filter_for_conversation_updated,
    dismiss_filter_for_sync_items, extract_permission_request_id,
    permission_dismiss_filters_for_event, record_permission_request, PendingPermissionIndex,
};

mod reads;
mod retry;
use reads::{refresh_stream_credentials, stream_credentials, stream_read, sync_join_requests, JoinRequestTracker};
#[cfg(test)]
pub(crate) use reads::stream_credentials as stream_credentials_for_test;
#[cfg(test)]
use retry::backoff_base_delay;
use retry::{
    send_ws_text_bounded, StreamRetry, WsLivenessConfig, DEFAULT_429_COOLDOWN, WS_1013_COOLDOWN,
};

use crate::host_server::desktop_http;
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message as TungsteniteMsg;

struct SessionCursorTracker {
    storage_key: String,
    user_id: String,
    locale: String,
    cursor: Option<u64>,
    notified_completed_messages: VecDeque<String>,
    notified_dedupe_keys: VecDeque<String>,
    join_requests: JoinRequestTracker,
    pending_permissions: PendingPermissionIndex,
}

impl SessionCursorTracker {
    fn new(storage_key: String, user_id: String) -> Self {
        Self {
            storage_key,
            user_id,
            locale: "zh".to_string(),
            cursor: None,
            notified_completed_messages: VecDeque::with_capacity(64),
            notified_dedupe_keys: VecDeque::with_capacity(128),
            join_requests: JoinRequestTracker::default(),
            pending_permissions: PendingPermissionIndex::default(),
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
                tracker = Some(SessionCursorTracker::new(
                    active.storage_key.clone(),
                    active.session.user_id.clone(),
                ));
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

fn dismiss_permission_events(
    host: &crate::host_server::HostSharedState,
    active: &ActiveDaemonSession,
    scope: &str,
    event_type: &str,
    payload: &Value,
    pending_permissions: &mut PendingPermissionIndex,
) {
    for filter in permission_dismiss_filters_for_event(scope, event_type, payload, pending_permissions) {
        dismiss_notifications(host, active, filter);
    }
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
                    dismiss_notifications(host, active, dismiss_filter_for_sync_items(&active.notification_scope(), items));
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
                    dismiss_notifications(host, active, dismiss_filter_for_sync_items(&active.notification_scope(), list));
                    return (None, true);
                }
            }
        }
    }
    (None, false)
}

#[cfg(test)]
async fn run_single_session_stream(
    host_state: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    tracker: &mut SessionCursorTracker,
    retry: &mut StreamRetry,
) {
    run_single_session_stream_with_config(host_state, active, tracker, retry, None, WsLivenessConfig::default()).await
}

async fn run_single_session_stream_with_receipts(
    host_state: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    tracker: &mut SessionCursorTracker,
    retry: &mut StreamRetry,
    delivery_queue: Option<&delivery_receipts::DeliveryReceiptQueue>,
) {
    run_single_session_stream_with_config(host_state, active, tracker, retry, delivery_queue, WsLivenessConfig::default()).await
}

async fn run_single_session_stream_with_config(
    host_state: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    tracker: &mut SessionCursorTracker,
    retry: &mut StreamRetry,
    delivery_queue: Option<&delivery_receipts::DeliveryReceiptQueue>,
    liveness: WsLivenessConfig,
) {
    let http_client = host_state.im_api_client(&active.storage_key);
    let center = &host_state.notification_center;
    let ui = host_state.ui_bridge.clone();

    let now = tokio::time::Instant::now();
    let credentials = match retry.reusable_cooldown_identity(now, &active.session.user_id) {
        Some(cached) => Some(cached),
        None => stream_credentials(host_state, active, &mut retry.token).await,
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
    apply_stream_locale_if_unset(host_state, ui.as_ref(), &tracker.locale);
    let scope = active.notification_scope();
    let can_review_join_requests = matches!(user["team_role"].as_str(), Some("owner" | "admin"));
    if can_review_join_requests {
        sync_join_requests(host_state, active, tracker, &mut access_token).await;
    } else {
        dismiss_notifications(host_state, active, DismissFilter::JoinRequests { scope: scope.clone() });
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
    if !send_ws_text_bounded(&mut ws_stream, resume_frame, liveness.write_timeout).await {
        retry.record_failure();
        return;
    }
    retry.token = None;
    retry.verified_user = None;
    let connected_at = tokio::time::Instant::now();
    let mut saw_healthy_frame = false;
    let mut liveness_failed = false;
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
    let mut ping_interval = tokio::time::interval(liveness.ping_interval);
    ping_interval.tick().await;
    let legacy_ready_probe = tokio::time::sleep(liveness.legacy_ready_probe);
    tokio::pin!(legacy_ready_probe);
    let mut legacy_probe_sent = false;
    let mut pong_deadline: Option<tokio::time::Instant> = None;

    loop {
        tokio::select! {
            _ = async {
                if let Some(deadline) = pong_deadline {
                    tokio::time::sleep_until(deadline).await;
                }
            }, if pong_deadline.is_some() => {
                liveness_failed = true;
                let _ = tokio::time::timeout(Duration::from_millis(500), ws_stream.close(None)).await;
                break;
            }
            _ = &mut legacy_ready_probe, if !saw_healthy_frame && !legacy_probe_sent => {
                legacy_probe_sent = true;
                if !send_ws_text_bounded(&mut ws_stream, "{\"op\":\"ping\"}".to_string(), liveness.write_timeout).await {
                    liveness_failed = true;
                    break;
                }
                pong_deadline.get_or_insert_with(|| tokio::time::Instant::now() + liveness.pong_timeout);
            }
            _ = ping_interval.tick() => {
                if !send_ws_text_bounded(&mut ws_stream, "{\"op\":\"ping\"}".to_string(), liveness.write_timeout).await {
                    liveness_failed = true;
                    break;
                }
                pong_deadline.get_or_insert_with(|| tokio::time::Instant::now() + liveness.pong_timeout);
            }
            next_msg = ws_stream.next() => {
                let Some(Ok(msg)) = next_msg else {
                    break;
                };
                if let TungsteniteMsg::Close(frame) = msg {
                    if let Some(code) = frame.as_ref().map(|f| u16::from(f.code)) {
                        match code {
                            1013 => ws_cooldown = true,
                            4009 => ws_replaced = true,
                            1008 => policy_close = true,
                            _ => {}
                        }
                    }
                    break;
                }
                pong_deadline = None;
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
                    "conversation.read" => {
                        host_state.with_notification_session(active, || center.upsert_conversation(&payload, ui.as_ref()));
                        if let Some(f) = dismiss_filter_for_conversation_read(&scope, &payload) { dismiss_notifications(host_state, active, f); }
                    }
                    "conversation.updated" => {
                        host_state.with_notification_session(active, || center.upsert_conversation(&payload, ui.as_ref()));
                        if let Some(f) = dismiss_filter_for_conversation_updated(&scope, &payload) { dismiss_notifications(host_state, active, f); }
                    }
                    "conversation.preference_updated" => {
                        host_state.with_notification_session(active, || center.upsert_conversation(&payload, ui.as_ref()));
                    }
                    "conversation.hidden" => {
                        if let Some(cid) = non_empty_str(&payload["conversation_id"]) {
                            handle_conversation_hidden(host_state, active, &scope, cid);
                        }
                    }
                    "conversation.unhidden" => {
                        let _ = sync_conversations_and_cursor_with_receipts(
                            host_state,
                            active,
                            &mut access_token,
                            delivery_queue,
                        )
                        .await;
                    }
                    "permission.submitted" | "permission.resolved" | "relay.failed" => {
                        dismiss_permission_events(host_state, active, &scope, &event_type, &payload, &mut tracker.pending_permissions);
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
                                if let Some(f) = dismiss_filter_for_conversation_updated(&scope, &update) { dismiss_notifications(host_state, active, f); }
                                continue;
                            }
                        }
                        if event_type == "message.discarded" {
                            if let Some(mid) = non_empty_str(&payload["message_id"]) {
                                pending_agent_senders.remove(mid);
                                pending_agent_cards.remove(mid);
                            }
                            dismiss_permission_events(host_state, active, &scope, &event_type, &payload, &mut tracker.pending_permissions);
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
                            if let Some(mid) = delivery_receipts::eligible_ws_delivery_message_id(&payload, &self_user_id) {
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
                        let thread_root = frame_hint
                            .as_ref()
                            .and_then(|h| h.thread_root_message_id.as_deref())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .or_else(|| non_empty_str(&payload["thread_root_message_id"]));
                        let focused_here = attention_now.visible_and_focused
                            && is_viewing_notification_target(&attention_now.current_route, cid, thread_root);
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
                        if event_type == "permission.request" {
                            record_permission_request(&mut tracker.pending_permissions, &payload, frame_hint.as_ref().map(|h| h.dedupe_key.as_str()));
                        } else {
                            dismiss_permission_events(host_state, active, &scope, &event_type, &payload, &mut tracker.pending_permissions);
                        }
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
                    if let Some(mut notif) = classify_from_notification_hint(
                        hint,
                        &muted_by_conv,
                        &titles_by_conv,
                        &attention,
                        &tracker.locale,
                    ) {
                        if notif.kind == "chat_permission" {
                            notif.request_id = extract_permission_request_id(
                                &payload,
                                Some(&hint.dedupe_key),
                            );
                        }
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
    retry.finalize_stream_disconnect(
        access_token,
        user,
        ws_cooldown,
        ws_replaced,
        membership_changed,
        policy_close,
        saw_healthy_frame,
        liveness_failed,
        connected_at.elapsed(),
        liveness.healthy_uptime,
    );
}

#[cfg(test)]
mod classification_tests;
#[cfg(test)]
mod delivery_receipt_tests;
#[cfg(test)]
mod dismiss_stream_tests;
#[cfg(test)]
mod dismiss_tests;
#[cfg(test)]
mod hint_tests;
#[cfg(test)]
mod http_timeout_tests;
#[cfg(test)]
mod stream_tests;
#[cfg(test)]
mod unread_tests;
#[cfg(test)]
use stream_tests::isolated_session;
