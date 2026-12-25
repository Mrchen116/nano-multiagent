use super::*;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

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
    let read_hits = Arc::new(AtomicUsize::new(0));
    let receipt_attempts = Arc::new(AtomicUsize::new(0));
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
        pending_permissions: PendingPermissionIndex::default(),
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
