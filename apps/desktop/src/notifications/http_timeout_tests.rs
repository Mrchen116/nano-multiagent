use super::*;
use std::sync::atomic::Ordering;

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
