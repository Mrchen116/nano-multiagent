use super::*;
use super::retry::TICKET_COOLDOWN_POLL;

pub(super) async fn isolated_session(origin: String) -> (
    tempfile::TempDir,
    crate::host_server::RunningHostServer,
    ActiveDaemonSession,
) {
    use crate::config::{DesktopCliOptions, DesktopPaths, StoredSessionEntry};
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()),
        ..Default::default()
    })
    .unwrap();
    let host = crate::host_server::start_host_server(
        paths,
        Some(&origin),
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let session = StoredSessionEntry {
        user_id: "owner".into(),
        owner_id: "owner".into(),
        username: "owner".into(),
        refresh_token: "valid-refresh".into(),
        updated_at: 0,
        cached_user: None,
    };
    host.state
        .sessions
        .write()
        .unwrap()
        .by_origin
        .insert(origin.clone(), session.clone());
    let active = ActiveDaemonSession {
        storage_key: origin.clone(),
        im_origin: origin,
        session,
    };
    (tmp, host, active)
}
use std::sync::atomic::Ordering;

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
    let mut off_tracker = SessionCursorTracker::new(off_active.storage_key.clone(), "owner".into());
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
    let mut tracker = SessionCursorTracker::new(active.storage_key.clone(), "owner".into());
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
    let mut tracker = SessionCursorTracker::new(active.storage_key.clone(), "owner".into());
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
    let mut tracker = SessionCursorTracker::new(active.storage_key.clone(), "owner".into());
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

#[tokio::test]
async fn stalled_open_ws_disconnects_when_ping_gets_no_pong() {
    use axum::extract::ws::{Message as AxumMsg, WebSocketUpgrade};
    use axum::response::IntoResponse;
    use axum::{routing::{get, post}, Json, Router};
    use std::sync::atomic::AtomicUsize;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let pings_seen = Arc::new(AtomicUsize::new(0));
    let pings_ws = pings_seen.clone();

    let app = Router::new()
        .route("/im/v1/auth/me", get(|| async {
            (axum::http::StatusCode::OK, Json(json!({"id": "owner", "team_role": "member"})))
        }))
        .route("/im/v1/sync", get(|| async {
            (axum::http::StatusCode::OK, Json(json!({"items": [], "max_event_id": 1})))
        }))
        .route("/im/v1/auth/ws-ticket", post(|| async {
            (axum::http::StatusCode::OK, Json(json!({"ticket": "t-stall"})))
        }))
        .route("/im/ws/user", get(move |ws: WebSocketUpgrade| {
            let pings_ws = pings_ws.clone();
            async move {
                ws.on_upgrade(move |mut socket| async move {
                    // Admit stream, then swallow all subsequent pings without replying pong.
                    let _ = socket
                        .send(AxumMsg::Text(
                            "{\"op\":\"event\",\"event_type\":\"stream.ready\",\"data\":{}}".into(),
                        ))
                        .await;
                    while let Some(Ok(msg)) = socket.recv().await {
                        if let AxumMsg::Text(txt) = msg {
                            if txt.contains("\"ping\"") {
                                pings_ws.fetch_add(1, Ordering::SeqCst);
                            }
                        }
                    }
                })
                .into_response()
            }
        }));
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_tmp, host, active) = isolated_session(origin).await;
    let mut tracker = SessionCursorTracker::new(active.storage_key.clone(), "owner".into());
    let mut retry = StreamRetry {
        token: Some("tok-stall".to_string()),
        ..Default::default()
    };

    tokio::time::timeout(
        Duration::from_secs(3),
        run_single_session_stream_with_config(
            &host.state,
            &active,
            &mut tracker,
            &mut retry,
            None,
            WsLivenessConfig {
                ping_interval: Duration::from_millis(60),
                pong_timeout: Duration::from_millis(120),
                write_timeout: Duration::from_millis(500),
                legacy_ready_probe: Duration::from_millis(60),
                healthy_uptime: Duration::from_secs(5),
            },
        ),
    )
    .await
    .expect("half-open WS must break out after pong timeout instead of hanging");
    assert!(pings_seen.load(Ordering::SeqCst) >= 1, "expected at least one ping before timeout");

    server.abort();
}

#[tokio::test]
async fn unadmitted_ws_pong_timeout_records_failure_backoff_even_past_healthy_uptime() {
    use axum::extract::ws::{Message as AxumMsg, WebSocketUpgrade};
    use axum::response::IntoResponse;
    use axum::{routing::{get, post}, Json, Router};
    use std::sync::atomic::AtomicUsize;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let pings_seen = Arc::new(AtomicUsize::new(0));
    let pings_ws = pings_seen.clone();

    let app = Router::new()
        .route("/im/v1/auth/me", get(|| async {
            (axum::http::StatusCode::OK, Json(json!({"id": "owner", "team_role": "member"})))
        }))
        .route("/im/v1/sync", get(|| async {
            (axum::http::StatusCode::OK, Json(json!({"items": [], "max_event_id": 1})))
        }))
        .route("/im/v1/auth/ws-ticket", post(|| async {
            (axum::http::StatusCode::OK, Json(json!({"ticket": "t-unadmitted"})))
        }))
        .route("/im/ws/user", get(move |ws: WebSocketUpgrade| {
            let pings_ws = pings_ws.clone();
            async move {
                ws.on_upgrade(move |mut socket| async move {
                    // Never send stream.ready or pong; black-hole after 101 upgrade.
                    while let Some(Ok(msg)) = socket.recv().await {
                        if let AxumMsg::Text(txt) = msg {
                            if txt.contains("\"ping\"") {
                                pings_ws.fetch_add(1, Ordering::SeqCst);
                            }
                        }
                    }
                })
                .into_response()
            }
        }));
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (_tmp, host, active) = isolated_session(origin).await;
    let mut tracker = SessionCursorTracker::new(active.storage_key.clone(), "owner".into());
    let mut retry = StreamRetry {
        token: Some("tok-unadmitted".to_string()),
        ..Default::default()
    };

    // Total wait (legacy_ready_probe 40ms + pong_timeout 80ms = 120ms) exceeds healthy_uptime (50ms),
    // mirroring production defaults (1.5s + 10s = 11.5s > 5s): MUST increment failure backoff!
    let cfg = WsLivenessConfig {
        ping_interval: Duration::from_secs(10),
        pong_timeout: Duration::from_millis(80),
        write_timeout: Duration::from_millis(500),
        legacy_ready_probe: Duration::from_millis(40),
        healthy_uptime: Duration::from_millis(50),
    };
    tokio::time::timeout(
        Duration::from_secs(3),
        run_single_session_stream_with_config(&host.state, &active, &mut tracker, &mut retry, None, cfg),
    )
    .await
    .expect("unadmitted black-hole WS must time out");
    assert!(pings_seen.load(Ordering::SeqCst) >= 1);
    assert_eq!(retry.consecutive_failures, 1);

    tokio::time::timeout(
        Duration::from_secs(3),
        run_single_session_stream_with_config(&host.state, &active, &mut tracker, &mut retry, None, cfg),
    )
    .await
    .expect("second unadmitted black-hole WS must also time out");
    assert_eq!(retry.consecutive_failures, 2);

    server.abort();
}

#[tokio::test]
async fn stream_locale_fallback_respects_explicit_display_locale() {
    let (_tmp, host, _active) =
        isolated_session("https://im.example.com".to_string()).await;
    let ui = NoopUiBridge::default();

    // When display_locale is None, stream falls back to server user["locale"].
    assert_eq!(host.state.host_config.read().unwrap().display_locale, None);
    apply_stream_locale_if_unset(&host.state, &ui, "en");
    assert_eq!(ui.locale.lock().unwrap().as_deref(), Some("en"));

    // Once user explicitly chooses a local display_locale, server reconnects must not overwrite it.
    host.state.host_config.write().unwrap().display_locale = Some("en".to_string());
    apply_stream_locale_if_unset(&host.state, &ui, "zh");
    assert_eq!(ui.locale.lock().unwrap().as_deref(), Some("en"));
}
