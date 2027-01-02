use super::delivery_receipts;
use super::dismiss::{dismiss_filter_for_sync_items, DismissFilter};
use super::{
    deliver_os_notification, dismiss_notifications, ActiveDaemonSession, DesktopNotificationRecord,
    SessionCursorTracker,
};
use crate::host_server::desktop_http;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::Arc;

#[derive(Default)]
pub(super) struct JoinRequestTracker {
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
                    request_id: None,
                });
            }
        }
        // Initial snapshots are a baseline, including after switching accounts.
        self.initialized = true;
        notifications
    }
}

/// Refresh stream credentials through the shared serialized host refresh flight.
///
/// Only called on cold start (no access token yet) or after an explicit HTTP 401.
pub(super) async fn refresh_stream_credentials(
    host: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
) -> Option<(String, Value)> {
    crate::host_server::lan::check(host, &active.storage_key, &active.im_origin).await.ok()?;
    let session = crate::host_server::refresh_stored_session_serialized(host, &active.storage_key).await.ok()?;
    if session["user"]["id"] != active.session.user_id { return None; }
    Some((session["access_token"].as_str()?.to_owned(), session["user"].clone()))
}

/// Revalidate an existing access token via `GET /im/v1/auth/me` without refreshing on
/// transient transport errors, 5xx, 403, or truncated 2xx bodies.
///
/// Preserves `retry_token` across transient failures and only clears/refreshes on HTTP 401
/// or when no access token is held yet.
pub(crate) async fn stream_credentials(
    host: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    retry_token: &mut Option<String>,
) -> Option<(String, Value)> {
    crate::host_server::lan::check(host, &active.storage_key, &active.im_origin).await.ok()?;
    if let Some(token) = retry_token.clone() {
        let Ok(response) = desktop_http::IM_ME
            .request(&host.im_api_client(&active.storage_key), &active.im_origin)
            .bearer_auth(&token)
            .send()
            .await
        else {
            return None;
        };
        if response.status().is_success() {
            let Ok(user) = response.json::<Value>().await else {
                return None;
            };
            return (user["id"] == active.session.user_id).then_some((token, user));
        }
        if response.status() != reqwest::StatusCode::UNAUTHORIZED {
            return None;
        }
        *retry_token = None;
    }
    let (fresh, user) = refresh_stream_credentials(host, active).await?;
    *retry_token = Some(fresh.clone());
    Some((fresh, user))
}

// Resident streams outlive access tokens. Retry a rejected read once through
// the same serialized refresh as the WebView, then keep the new credential.
pub(super) async fn stream_read(
    host: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    token: &mut String,
    request: impl Fn() -> reqwest::RequestBuilder,
) -> Result<reqwest::Response, String> {
    crate::host_server::lan::check(host, &active.storage_key,&active.im_origin).await?;
    let response = request().bearer_auth(&*token).send().await.map_err(|e|e.to_string())?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        if let Some((fresh, _)) = refresh_stream_credentials(host, active).await {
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

pub(super) async fn sync_join_requests(host: &Arc<crate::host_server::HostSharedState>, active: &ActiveDaemonSession,
    tracker: &mut SessionCursorTracker, token: &mut String) {
    if let Some(members) = pending_join_requests(host, active, token).await {
        let has_pending = members
            .iter()
            .any(|m| m["membership_status"].as_str() == Some("pending"));
        if !has_pending {
            dismiss_notifications(
                host,
                active,
                DismissFilter::JoinRequests {
                    scope: active.notification_scope(),
                },
            );
        }
        let attention = host.ui_bridge.window_attention();
        let notifications = tracker.join_requests.observe(&members, attention.visible_and_focused, &tracker.locale);
        for notification in notifications {
            deliver_os_notification(host, active, &notification);
        }
    }
}

#[cfg(test)]
pub(super) async fn sync_conversations_and_cursor(
    host: &Arc<crate::host_server::HostSharedState>,
    active: &ActiveDaemonSession,
    access_token: &mut String,
) -> (Option<u64>, bool) {
    sync_conversations_and_cursor_with_receipts(host, active, access_token, None).await
}

pub(super) async fn sync_conversations_and_cursor_with_receipts(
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
mod tests {
    use super::*;
    use crate::notifications::{
        isolated_session, run_single_session_stream, StreamRetry,
    };
    use std::collections::HashMap;
    use serde_json::json;
    use std::sync::atomic::Ordering;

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
                match headers["authorization"].to_str().unwrap_or("") {
                    "Bearer unavailable" => (axum::http::StatusCode::SERVICE_UNAVAILABLE, Json(json!({}))),
                    "Bearer forbidden" => (axum::http::StatusCode::FORBIDDEN, Json(json!({"detail":"waf"}))),
                    "Bearer expired-me" => (axum::http::StatusCode::UNAUTHORIZED, Json(json!({"detail":"expired"}))),
                    "Bearer wrong-user" => (axum::http::StatusCode::OK, Json(json!({"id":"other-user","team_role":"member"}))),
                    _ => (axum::http::StatusCode::OK, Json(json!({"id":"owner","team_role":"admin"}))),
                }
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
        let mut tracker = SessionCursorTracker::new(active.storage_key.clone(), "owner".into());
        tracker.locale = "en".into();
        let mut token = "expired".to_string();
        assert_eq!(sync_conversations_and_cursor(&host.state, &active, &mut token).await, (Some(42), true));
        assert_eq!(token, "fresh");
        sync_join_requests(&host.state, &active, &mut tracker, &mut token).await;
        assert!(tracker.join_requests.seen_ids.contains("new-request"));
        let mut cached = Some(token);
        let (_, user) = stream_credentials(&host.state, &active, &mut cached).await.unwrap();
        assert_eq!(user["team_role"], "admin");
        assert_eq!(rotations.load(Ordering::SeqCst), 1);
        let mut expired = "expired".to_owned();
        sync_join_requests(&host.state, &active, &mut tracker, &mut expired).await;
        assert_eq!(expired, "fresh");
        assert_eq!(rotations.load(Ordering::SeqCst), 2);
        // Transient 503, intermediary 403, and mismatched principal on IM_ME must preserve retry_token and never refresh.
        let mut transient_tok = Some("unavailable".to_string());
        assert!(stream_credentials(&host.state, &active, &mut transient_tok).await.is_none());
        assert_eq!(transient_tok.as_deref(), Some("unavailable"));
        assert_eq!(rotations.load(Ordering::SeqCst), 2);
        let mut forbidden_tok = Some("forbidden".to_string());
        assert!(stream_credentials(&host.state, &active, &mut forbidden_tok).await.is_none());
        assert_eq!(forbidden_tok.as_deref(), Some("forbidden"));
        assert_eq!(rotations.load(Ordering::SeqCst), 2);
        let mut wrong_user_tok = Some("wrong-user".to_string());
        assert!(stream_credentials(&host.state, &active, &mut wrong_user_tok).await.is_none());
        assert_eq!(rotations.load(Ordering::SeqCst), 2);
        // Explicit 401 on IM_ME clears the expired token and triggers a single refresh.
        let mut expired_tok = Some("expired-me".to_string());
        let (renewed, _) = stream_credentials(&host.state, &active, &mut expired_tok).await.unwrap();
        assert_eq!(renewed, "fresh");
        assert_eq!(expired_tok.as_deref(), Some("fresh"));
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

    #[tokio::test]
    async fn stream_credentials_preserves_token_on_truncated_200_body_without_refreshing() {
        use axum::{body::Body, http::{Response, StatusCode}, routing::{get, post}, Json, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let refreshes = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = refreshes.clone();
        let app = Router::new()
            .route("/im/v1/auth/me", get(|| async {
                Response::builder()
                    .status(StatusCode::OK)
                    .header("content-type", "application/json")
                    .body(Body::from("{\"id\":\"owner\""))
                    .unwrap()
            }))
            .route("/im/v1/auth/refresh", post(move || {
                count.fetch_add(1, Ordering::SeqCst);
                async { Json(json!({})) }
            }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap(); });
        let (_tmp, host, active) = isolated_session(origin).await;
        let mut tok = Some("still-valid".to_string());
        assert!(stream_credentials(&host.state, &active, &mut tok).await.is_none());
        assert_eq!(tok.as_deref(), Some("still-valid"));
        assert_eq!(refreshes.load(Ordering::SeqCst), 0);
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

}
