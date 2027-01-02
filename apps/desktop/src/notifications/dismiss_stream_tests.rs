use super::dismiss::{ConversationUnreadSnapshot, DismissFilter};
use super::*;
use axum::extract::ws::{CloseFrame as AxumCloseFrame, Message as AxumMsg, WebSocketUpgrade};
use axum::{
    routing::{get, post},
    Json, Router,
};
use std::sync::atomic::{AtomicUsize, Ordering};

#[tokio::test]
async fn stream_dispatches_read_thread_permission_join_request_and_reconcile_dismissals() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let pending_step = Arc::new(AtomicUsize::new(0));
    let pending_step_route = pending_step.clone();

    let ws_frames: Vec<String> = vec![
        // 1. Live permission.request via production notification_hint path (request_id in payload + dedupe_key)
        json!({
            "op": "event",
            "event_type": "permission.request",
            "event_id": 11,
            "conversation_id": "c-main",
            "data": {
                "conversation_id": "c-main",
                "message_id": "m-perm-1",
                "request_id": "req-live-1",
                "tool_name": "bash",
                "status": "pending",
            },
            "notification_hint": {
                "eligible": true,
                "kind": "chat_permission",
                "dedupe_key": "perm:req-live-1",
                "is_muted": false,
                "mentions_viewer": false,
                "conversation_id": "c-main",
                "conversation_unread": 2,
                "target_route": "/chat/c-main",
                "tool_name": "bash",
            }
        })
        .to_string(),
        // 2. Second permission.request bound to message m-watchdog (later invalidated via relay.failed)
        json!({
            "op": "event",
            "event_type": "permission.request",
            "event_id": 12,
            "conversation_id": "c-main",
            "data": {
                "conversation_id": "c-main",
                "message_id": "m-watchdog",
                "request_id": "req-wd-2",
                "tool_name": "bash",
                "status": "pending",
            },
            "notification_hint": {
                "eligible": true,
                "kind": "chat_permission",
                "dedupe_key": "perm:req-wd-2",
                "is_muted": false,
                "mentions_viewer": false,
                "conversation_id": "c-main",
                "conversation_unread": 2,
                "target_route": "/chat/c-main",
                "tool_name": "bash",
            }
        })
        .to_string(),
        // 3. Mute toggle ONLY -> MUST NOT emit any dismiss filter
        json!({
            "op": "event",
            "event_type": "conversation.preference_updated",
            "event_id": 13,
            "conversation_id": "c-muted",
            "data": {
                "conversation_id": "c-muted",
                "is_muted": true,
                "unread_count": 2,
            }
        })
        .to_string(),
        // 4. Partial read (unread still > 0, main_unread still > 0) -> MUST NOT dismiss
        json!({
            "op": "event",
            "event_type": "conversation.read",
            "event_id": 14,
            "conversation_id": "c-main",
            "data": {
                "conversation_id": "c-main",
                "unread_count": 3,
                "main_unread_count": 2,
                "unread_thread_count": 1,
            }
        })
        .to_string(),
        // 5. Thread T1 read while main still unread -> ConversationThread(c-main, t1)
        json!({
            "op": "event",
            "event_type": "conversation.read",
            "event_id": 15,
            "conversation_id": "c-main",
            "data": {
                "conversation_id": "c-main",
                "unread_count": 2,
                "main_unread_count": 2,
                "unread_thread_count": 0,
                "thread_root_message_id": "t1",
                "thread_unread_count": 0,
            }
        })
        .to_string(),
        // 6. Main read while another thread still unread -> ConversationMain(c-main)
        json!({
            "op": "event",
            "event_type": "conversation.read",
            "event_id": 16,
            "conversation_id": "c-main",
            "data": {
                "conversation_id": "c-main",
                "unread_count": 1,
                "main_unread_count": 0,
                "unread_thread_count": 1,
            }
        })
        .to_string(),
        // 7. Full conversation read -> ConversationAll(c-main)
        json!({
            "op": "event",
            "event_type": "conversation.read",
            "event_id": 17,
            "conversation_id": "c-main",
            "data": {
                "conversation_id": "c-main",
                "unread_count": 0,
                "main_unread_count": 0,
                "unread_thread_count": 0,
            }
        })
        .to_string(),
        // 8. Permission submitted -> PermissionRequest(c-main, req-live-1)
        json!({
            "op": "event",
            "event_type": "permission.submitted",
            "event_id": 18,
            "conversation_id": "c-main",
            "data": {
                "conversation_id": "c-main",
                "request_id": "req-live-1",
                "status": "submitted",
                "decision": "allow",
            }
        })
        .to_string(),
        // 9. Agent disabled / collaboration restricted invalidation via message.completed
        json!({
            "op": "event",
            "event_type": "message.completed",
            "event_id": 19,
            "conversation_id": "c-main",
            "data": {
                "conversation_id": "c-main",
                "message_id": "m-disabled",
                "delivery_status": "failed",
                "permission_requests": [
                    { "request_id": "req-disabled-3", "status": "invalidated" }
                ],
            }
        })
        .to_string(),
        // 10. Relay watchdog timeout invalidation via relay.failed (no request_id in frame)
        json!({
            "op": "event",
            "event_type": "relay.failed",
            "event_id": 20,
            "conversation_id": "c-main",
            "data": {
                "conversation_id": "c-main",
                "message_id": "m-watchdog",
            }
        })
        .to_string(),
        // 11. Join requests cleared to 0 via team.join_requests_changed
        json!({
            "op": "event",
            "event_type": "team.join_requests_changed",
            "event_id": 21,
            "data": { "pending_count": 0 }
        })
        .to_string(),
    ];

    let app = Router::new()
        .route(
            "/im/v1/auth/me",
            get(|| async {
                (
                    axum::http::StatusCode::OK,
                    Json(json!({ "id": "owner", "team_role": "owner", "locale": "zh" })),
                )
            }),
        )
        .route(
            "/im/v1/company/members",
            get(move || {
                let step = pending_step_route.fetch_add(1, Ordering::SeqCst);
                async move {
                    let members = if step < 2 {
                        json!([{ "id": "u-pending", "username": "alice", "membership_status": "pending" }])
                    } else {
                        json!([])
                    };
                    (axum::http::StatusCode::OK, Json(json!({ "members": members })))
                }
            }),
        )
        .route(
            "/im/v1/sync",
            get(|| async {
                (
                    axum::http::StatusCode::OK,
                    Json(json!({
                        "items": [
                            { "id": "c-main", "unread_count": 2, "main_unread_count": 1, "unread_thread_count": 1, "is_muted": false },
                            { "id": "c-muted", "unread_count": 1, "main_unread_count": 1, "unread_thread_count": 0, "is_muted": true }
                        ],
                        "max_event_id": 10
                    })),
                )
            }),
        )
        .route(
            "/im/v1/auth/ws-ticket",
            post(|| async { (axum::http::StatusCode::OK, Json(json!({ "ticket": "t-dismiss" }))) }),
        )
        .route(
            "/im/ws/user",
            get(move |ws: WebSocketUpgrade| {
                let frames = ws_frames.clone();
                async move {
                    ws.on_upgrade(move |mut socket| async move {
                        for frame in frames {
                            let _ = socket.send(AxumMsg::Text(frame)).await;
                        }
                        let _ = socket
                            .send(AxumMsg::Close(Some(AxumCloseFrame {
                                code: 1012,
                                reason: "done".into(),
                            })))
                            .await;
                    })
                }
            }),
        );

    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_tmp, host, active) = isolated_session(origin).await;
    host.state.session_tx.send_if_modified(|cur| {
        *cur = Some(active.clone());
        false
    });
    let mut tracker = SessionCursorTracker::new(active.storage_key.clone(), "owner".into());
    let mut retry = StreamRetry {
        token: Some("tok-dismiss".into()),
        ..Default::default()
    };

    run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;

    let scope = active.notification_scope();
    let delivered = host.state.notification_center.take_delivered_notifications();
    assert_eq!(delivered.len(), 2);
    assert_eq!(delivered[0].kind, "chat_permission");
    assert_eq!(delivered[0].request_id.as_deref(), Some("req-live-1"));
    assert_eq!(delivered[1].request_id.as_deref(), Some("req-wd-2"));

    let filters = host.state.notification_center.take_dismiss_filters();
    assert_eq!(
        filters,
        vec![
            // From initial /im/v1/sync reconciliation (preserves muted raw unread!)
            DismissFilter::ReconcileUnreadConversations {
                scope: scope.clone(),
                conversations: HashMap::from([
                    (
                        "c-main".into(),
                        ConversationUnreadSnapshot {
                            has_main_unread: true,
                            has_thread_unread: true,
                        },
                    ),
                    (
                        "c-muted".into(),
                        ConversationUnreadSnapshot {
                            has_main_unread: true,
                            has_thread_unread: false,
                        },
                    ),
                ]),
            },
            // Step 5: thread t1 read
            DismissFilter::ConversationThread {
                scope: scope.clone(),
                conversation_id: "c-main".into(),
                thread_root_id: "t1".into(),
            },
            // Step 6: main read while another thread unread
            DismissFilter::ConversationMain {
                scope: scope.clone(),
                conversation_id: "c-main".into(),
            },
            // Step 7: full conversation read
            DismissFilter::ConversationAll {
                scope: scope.clone(),
                conversation_id: "c-main".into(),
            },
            // Step 8: permission.submitted
            DismissFilter::PermissionRequest {
                scope: scope.clone(),
                conversation_id: "c-main".into(),
                request_id: "req-live-1".into(),
            },
            // Step 9: message.completed invalidated permission
            DismissFilter::PermissionRequest {
                scope: scope.clone(),
                conversation_id: "c-main".into(),
                request_id: "req-disabled-3".into(),
            },
            // Step 10: relay.failed watchdog timeout permission
            DismissFilter::PermissionRequest {
                scope: scope.clone(),
                conversation_id: "c-main".into(),
                request_id: "req-wd-2".into(),
            },
            // Step 11: join requests cleared to 0
            DismissFilter::JoinRequests { scope },
        ]
    );

    server.abort();
}

#[tokio::test]
async fn demoted_member_dismisses_stale_join_request_banners_on_reconnect() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new()
        .route(
            "/im/v1/auth/me",
            get(|| async {
                (
                    axum::http::StatusCode::OK,
                    Json(json!({ "id": "owner", "team_role": "member" })),
                )
            }),
        )
        .route(
            "/im/v1/sync",
            get(|| async {
                (
                    axum::http::StatusCode::OK,
                    Json(json!({ "items": [], "max_event_id": 1 })),
                )
            }),
        )
        .route(
            "/im/v1/auth/ws-ticket",
            post(|| async { axum::http::StatusCode::TOO_MANY_REQUESTS }),
        );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_tmp, host, active) = isolated_session(origin).await;
    host.state.session_tx.send_if_modified(|cur| {
        *cur = Some(active.clone());
        false
    });
    let mut tracker = SessionCursorTracker::new(active.storage_key.clone(), "owner".into());
    let mut retry = StreamRetry {
        token: Some("tok-member".into()),
        ..Default::default()
    };

    run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;

    let filters = host.state.notification_center.take_dismiss_filters();
    assert!(
        filters.contains(&DismissFilter::JoinRequests {
            scope: active.notification_scope(),
        }),
        "demoted member must clear stale join_requests banners: {filters:?}"
    );
    server.abort();
}

#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires execution inside a temporary macOS .app bundle with non-production CFBundleIdentifier"]
async fn macos_app_bundle_real_notification_center_selective_dismissal() {
    #![allow(deprecated)]
    use objc2_foundation::{NSString, NSUserNotificationCenter};
    use tokio::sync::mpsc;

    let Some(bundle_id) = super::macos_notify::bundle_identifier() else {
        if std::env::var_os("CREWDEN_REQUIRE_APP_BUNDLE_TEST").is_some() {
            panic!("must run inside a .app bundle with CFBundleIdentifier");
        }
        eprintln!(
            "skipping macos_app_bundle_real_notification_center_selective_dismissal: requires .app bundle with CFBundleIdentifier"
        );
        return;
    };
    assert_ne!(
        bundle_id,
        super::dismiss::MACOS_PRODUCTION_BUNDLE_ID,
        "must never run with production Crewden bundle id"
    );

    let center = NSUserNotificationCenter::defaultUserNotificationCenter();
    center.removeAllDeliveredNotifications();

    let read_delivered = || -> Vec<(String, Option<String>)> {
        let delivered = center.deliveredNotifications();
        let mut out = Vec::new();
        for i in 0..delivered.count() {
            let n = delivered.objectAtIndex(i);
            let link = n
                .userInfo()
                .and_then(|u| u.objectForKey(&NSString::from_str("notification_link")))
                .and_then(|v| v.downcast_ref::<NSString>().map(|s| s.to_string()))
                .unwrap_or_default();
            let req = n
                .userInfo()
                .and_then(|u| u.objectForKey(&NSString::from_str("permission_request_id")))
                .and_then(|v| v.downcast_ref::<NSString>().map(|s| s.to_string()));
            out.push((link, req));
        }
        out
    };

    let (tx, rx) = mpsc::unbounded_channel::<String>();
    let rx_slot = Arc::new(tokio::sync::Mutex::new(Some(rx)));
    let pending_empty = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let pending_flag = pending_empty.clone();

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new()
        .route(
            "/im/v1/auth/me",
            get(|| async {
                (
                    axum::http::StatusCode::OK,
                    Json(json!({ "id": "owner", "team_role": "owner", "locale": "zh" })),
                )
            }),
        )
        .route(
            "/im/v1/company/members",
            get(move || {
                let flag = pending_flag.clone();
                async move {
                    let members = if flag.load(Ordering::SeqCst) {
                        json!([])
                    } else {
                        json!([{ "id": "u-join-1", "username": "alice", "membership_status": "pending" }])
                    };
                    (axum::http::StatusCode::OK, Json(json!({ "members": members })))
                }
            }),
        )
        .route(
            "/im/v1/sync",
            get(|| async {
                (
                    axum::http::StatusCode::OK,
                    Json(json!({
                        "items": [
                            { "id": "conv-a", "unread_count": 2, "main_unread_count": 1, "unread_thread_count": 1 },
                            { "id": "conv-b", "unread_count": 1, "main_unread_count": 1, "unread_thread_count": 0 }
                        ],
                        "max_event_id": 100
                    })),
                )
            }),
        )
        .route(
            "/im/v1/auth/ws-ticket",
            post(|| async { (axum::http::StatusCode::OK, Json(json!({ "ticket": "t-mac" }))) }),
        )
        .route(
            "/im/ws/user",
            get(move |ws: WebSocketUpgrade| {
                let rx_slot = rx_slot.clone();
                async move {
                    ws.on_upgrade(move |mut socket| async move {
                        let mut rx = rx_slot.lock().await.take().unwrap();
                        while let Some(frame) = rx.recv().await {
                            if frame == "__CLOSE__" {
                                let _ = socket
                                    .send(AxumMsg::Close(Some(AxumCloseFrame {
                                        code: 1012,
                                        reason: "done".into(),
                                    })))
                                    .await;
                                break;
                            }
                            let _ = socket.send(AxumMsg::Text(frame)).await;
                        }
                    })
                }
            }),
        );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_tmp, host, active) = isolated_session(origin).await;
    host.state.session_tx.send_if_modified(|cur| {
        *cur = Some(active.clone());
        false
    });
    let host_state = host.state.clone();
    let active_clone = active.clone();
    let stream_task = tokio::spawn(async move {
        let mut tracker = SessionCursorTracker::new(active_clone.storage_key.clone(), "owner".into());
        let mut retry = StreamRetry {
            token: Some("tok-mac".into()),
            ..Default::default()
        };
        run_single_session_stream(&host_state, &active_clone, &mut tracker, &mut retry).await;
    });

    // Wait for WS handshake
    for _ in 0..50 {
        if host.state.notification_center.is_ws_connected() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    // Deliver 4 notifications across conv-a (main, thread t1, permission req-mac-1) and conv-b
    for frame in [
        json!({
            "op": "event", "event_type": "message.created", "event_id": 101, "conversation_id": "conv-a",
            "data": { "conversation_id": "conv-a", "message_id": "m-a1", "sender_type": "user", "sender_user_id": "bob", "content": "Hello A" },
            "notification_hint": { "eligible": true, "kind": "human_message", "dedupe_key": "msg:m-a1", "is_muted": false, "mentions_viewer": false, "conversation_id": "conv-a", "conversation_unread": 1, "target_route": "/chat/conv-a", "sender_name": "Bob", "preview_text": "Hello A" }
        }),
        json!({
            "op": "event", "event_type": "message.created", "event_id": 102, "conversation_id": "conv-a",
            "data": { "conversation_id": "conv-a", "message_id": "m-a-t1", "thread_root_message_id": "t1", "sender_type": "user", "sender_user_id": "bob", "content": "Thread T1" },
            "notification_hint": { "eligible": true, "kind": "human_message", "dedupe_key": "msg:m-a-t1", "is_muted": false, "mentions_viewer": false, "conversation_id": "conv-a", "conversation_unread": 2, "target_route": "/chat/conv-a?thread=t1", "sender_name": "Bob", "preview_text": "Thread T1" }
        }),
        json!({
            "op": "event", "event_type": "permission.request", "event_id": 103, "conversation_id": "conv-a",
            "data": { "conversation_id": "conv-a", "message_id": "m-perm", "request_id": "req-mac-1", "tool_name": "bash", "status": "pending" },
            "notification_hint": { "eligible": true, "kind": "chat_permission", "dedupe_key": "perm:req-mac-1", "is_muted": false, "mentions_viewer": false, "conversation_id": "conv-a", "conversation_unread": 2, "target_route": "/chat/conv-a", "tool_name": "bash" }
        }),
        json!({
            "op": "event", "event_type": "message.created", "event_id": 104, "conversation_id": "conv-b",
            "data": { "conversation_id": "conv-b", "message_id": "m-b1", "sender_type": "user", "sender_user_id": "carol", "content": "Hello B" },
            "notification_hint": { "eligible": true, "kind": "human_message", "dedupe_key": "msg:m-b1", "is_muted": false, "mentions_viewer": false, "conversation_id": "conv-b", "conversation_unread": 1, "target_route": "/chat/conv-b", "sender_name": "Carol", "preview_text": "Hello B" }
        }),
    ] {
        tx.send(frame.to_string()).unwrap();
    }

    let mut stage0 = Vec::new();
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        stage0 = read_delivered();
        if stage0.len() == 4 {
            break;
        }
    }
    eprintln!("MACOS_NATIVE_STAGE_0_DELIVERED={:?}", stage0);
    assert_eq!(stage0.len(), 4, "expected 4 delivered notifications in macOS Notification Center");

    // Step 1: resolve permission req-mac-1 -> only req-mac-1 removed, 3 remain
    tx.send(json!({
        "op": "event", "event_type": "permission.resolved", "event_id": 105, "conversation_id": "conv-a",
        "data": { "conversation_id": "conv-a", "request_id": "req-mac-1", "status": "resolved", "decision": "allow" }
    }).to_string()).unwrap();
    let mut stage1 = Vec::new();
    for _ in 0..30 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        stage1 = read_delivered();
        if stage1.len() == 3 {
            break;
        }
    }
    eprintln!("MACOS_NATIVE_STAGE_1_AFTER_PERM_RESOLVED={:?}", stage1);
    assert_eq!(stage1.len(), 3);
    assert!(stage1.iter().all(|(_, req)| req.as_deref() != Some("req-mac-1")));

    // Step 2: read thread t1 only -> only conv-a?thread=t1 removed, 2 remain (conv-a main + conv-b)
    tx.send(json!({
        "op": "event", "event_type": "conversation.read", "event_id": 106, "conversation_id": "conv-a",
        "data": { "conversation_id": "conv-a", "unread_count": 1, "main_unread_count": 1, "unread_thread_count": 0, "thread_root_message_id": "t1", "thread_unread_count": 0 }
    }).to_string()).unwrap();
    let mut stage2 = Vec::new();
    for _ in 0..30 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        stage2 = read_delivered();
        if stage2.len() == 2 {
            break;
        }
    }
    eprintln!("MACOS_NATIVE_STAGE_2_AFTER_THREAD_READ={:?}", stage2);
    assert_eq!(stage2.len(), 2);
    assert!(stage2.iter().all(|(link, _)| !link.contains("thread%3Dt1") && !link.contains("thread=t1")));

    // Step 3: read conv-a completely -> conv-a removed, ONLY conv-b remains!
    tx.send(json!({
        "op": "event", "event_type": "conversation.read", "event_id": 107, "conversation_id": "conv-a",
        "data": { "conversation_id": "conv-a", "unread_count": 0, "main_unread_count": 0, "unread_thread_count": 0 }
    }).to_string()).unwrap();
    let mut stage3 = Vec::new();
    for _ in 0..30 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        stage3 = read_delivered();
        if stage3.len() == 1 {
            break;
        }
    }
    eprintln!("MACOS_NATIVE_STAGE_3_AFTER_CONVA_READ={:?}", stage3);
    assert_eq!(stage3.len(), 1);
    assert!(stage3[0].0.contains("conv-b"), "conv-b must remain untouched: {:?}", stage3);

    // Cleanup test bundle notifications and close WS
    pending_empty.store(true, Ordering::SeqCst);
    tx.send("__CLOSE__".into()).unwrap();
    let _ = stream_task.await;
    center.removeAllDeliveredNotifications();
    assert_eq!(read_delivered().len(), 0);
    server.abort();
}

#[tokio::test]
async fn stream_handles_conversation_hidden_and_unhidden_events() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let sync_calls = Arc::new(AtomicUsize::new(0));
    let sync_calls_route = sync_calls.clone();

    let ws_frames: Vec<String> = vec![
        json!({
            "op": "event",
            "event_type": "conversation.hidden",
            "event_id": 31,
            "conversation_id": "c-hide",
            "data": { "conversation_id": "c-hide" }
        })
        .to_string(),
        json!({
            "op": "event",
            "event_type": "conversation.unhidden",
            "event_id": 32,
            "conversation_id": "c-hide",
            "data": { "conversation_id": "c-hide" }
        })
        .to_string(),
    ];

    let app = Router::new()
        .route(
            "/im/v1/auth/me",
            get(|| async {
                (
                    axum::http::StatusCode::OK,
                    Json(json!({ "id": "owner", "team_role": "member", "locale": "zh" })),
                )
            }),
        )
        .route(
            "/im/v1/sync",
            get(move || {
                let count = sync_calls_route.fetch_add(1, Ordering::SeqCst);
                async move {
                    let items = if count == 0 {
                        json!([
                            { "id": "c-hide", "unread_count": 3, "is_muted": false },
                            { "id": "c-keep", "unread_count": 1, "is_muted": false }
                        ])
                    } else {
                        json!([
                            { "id": "c-hide", "unread_count": 1, "is_muted": false },
                            { "id": "c-keep", "unread_count": 1, "is_muted": false }
                        ])
                    };
                    (
                        axum::http::StatusCode::OK,
                        Json(json!({ "items": items, "max_event_id": 30 })),
                    )
                }
            }),
        )
        .route(
            "/im/v1/auth/ws-ticket",
            post(|| async { (axum::http::StatusCode::OK, Json(json!({ "ticket": "t-hide" }))) }),
        )
        .route(
            "/im/ws/user",
            get(move |ws: WebSocketUpgrade| {
                let frames = ws_frames.clone();
                async move {
                    ws.on_upgrade(move |mut socket| async move {
                        for frame in frames {
                            let _ = socket.send(AxumMsg::Text(frame)).await;
                        }
                        let _ = socket
                            .send(AxumMsg::Close(Some(AxumCloseFrame {
                                code: 1012,
                                reason: "done".into(),
                            })))
                            .await;
                    })
                }
            }),
        );

    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_tmp, host, active) = isolated_session(origin).await;
    host.state.session_tx.send_if_modified(|cur| {
        *cur = Some(active.clone());
        false
    });
    let mut tracker = SessionCursorTracker::new(active.storage_key.clone(), "owner".into());
    let mut retry = StreamRetry {
        token: Some("tok-hide".into()),
        ..Default::default()
    };

    run_single_session_stream(&host.state, &active, &mut tracker, &mut retry).await;

    let scope = active.notification_scope();
    let filters = host.state.notification_center.take_dismiss_filters();
    assert!(
        filters.contains(&DismissFilter::ConversationAll {
            scope: scope.clone(),
            conversation_id: "c-hide".into(),
        }),
        "expected ConversationAll dismiss filter for hidden conversation: {:?}",
        filters
    );
    assert!(
        sync_calls.load(Ordering::SeqCst) >= 2,
        "expected conversation.unhidden to trigger authoritative sync"
    );
    assert_eq!(host.state.notification_center.unread(), 2);

    server.abort();
}
