use super::*;

#[tokio::test]
async fn ws_proxy_rejects_unreachable_upstream_before_101_and_preserves_upstream_1013_close_code() {
        use axum::extract::ws::{CloseFrame as AxumCloseFrame, Message as AxumMsg, WebSocketUpgrade};
        use axum::routing::get;

        // 1. Unreachable upstream must return HTTP 502 instead of upgrading to 101 first.
        let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_port = dead_listener.local_addr().unwrap().port();
        drop(dead_listener);
        let tmp_dead = tempfile::tempdir().unwrap();
        let paths_dead = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp_dead.path().to_owned()),
            ..Default::default()
        })
        .unwrap();
        let dead_host = start_host_server(
            paths_dead,
            Some(&format!("http://127.0.0.1:{dead_port}")),
            None,
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let mut dead_req = format!("ws://127.0.0.1:{}/im/ws/user?ticket=x", dead_host.state.port)
            .into_client_request()
            .unwrap();
        dead_req.headers_mut().insert(
            "Cookie",
            tokio_tungstenite::tungstenite::http::HeaderValue::from_str(&format!(
                "{}={}",
                CAP_COOKIE_NAME, dead_host.state.cap_token
            ))
            .unwrap(),
        );
        let dead_err = tokio_tungstenite::connect_async(dead_req).await.unwrap_err();
        match dead_err {
            tokio_tungstenite::tungstenite::Error::Http(resp) => {
                assert_eq!(resp.status(), StatusCode::BAD_GATEWAY);
            }
            other => panic!("expected HTTP 502 before upgrade, got {other:?}"),
        }

        // 2. Upstream closing immediately with 1013 must arrive as Close(1013) at the proxy client.
        let upstream_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_origin = format!("http://{}", upstream_listener.local_addr().unwrap());
        let upstream_app = Router::new().route(
            "/im/ws/user",
            get(|ws: WebSocketUpgrade| async move {
                ws.on_upgrade(|mut socket| async move {
                    let _ = socket
                        .send(AxumMsg::Close(Some(AxumCloseFrame {
                            code: 1013,
                            reason: "rate-limited".into(),
                        })))
                        .await;
                })
            }),
        );
        let upstream_task = tokio::spawn(async move {
            axum::serve(upstream_listener, upstream_app).await.unwrap();
        });
        let tmp_live = tempfile::tempdir().unwrap();
        let paths_live = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp_live.path().to_owned()),
            ..Default::default()
        })
        .unwrap();
        let live_host = start_host_server(
            paths_live,
            Some(&upstream_origin),
            None,
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let mut live_req = format!("ws://127.0.0.1:{}/im/ws/user?ticket=x", live_host.state.port)
            .into_client_request()
            .unwrap();
        live_req.headers_mut().insert(
            "Cookie",
            tokio_tungstenite::tungstenite::http::HeaderValue::from_str(&format!(
                "{}={}",
                CAP_COOKIE_NAME, live_host.state.cap_token
            ))
            .unwrap(),
        );
        let (mut client_ws, _) = tokio_tungstenite::connect_async(live_req).await.unwrap();
        let first_msg = tokio::time::timeout(Duration::from_secs(3), client_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        match first_msg {
            TungsteniteMsg::Close(Some(frame)) => {
                assert_eq!(u16::from(frame.code), 1013);
                assert_eq!(frame.reason.as_ref(), "rate-limited");
            }
            other => panic!("expected Close(1013), got {other:?}"),
        }
        upstream_task.abort();

        // 3. Upstream pre-upgrade HTTP 503 with Retry-After must be forwarded as HTTP 503 + Retry-After (not 502 or 101).
        let busy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let busy_origin = format!("http://{}", busy_listener.local_addr().unwrap());
        let busy_app = Router::new().route(
            "/im/ws/user",
            get(|| async {
                (
                    StatusCode::SERVICE_UNAVAILABLE,
                    [("retry-after", "30")],
                    Json(json!({"detail": "too many active realtime connections", "retry_after": 30})),
                )
            }),
        );
        let busy_task = tokio::spawn(async move {
            axum::serve(busy_listener, busy_app).await.unwrap();
        });
        let tmp_busy = tempfile::tempdir().unwrap();
        let paths_busy = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp_busy.path().to_owned()),
            ..Default::default()
        })
        .unwrap();
        let busy_host = start_host_server(
            paths_busy,
            Some(&busy_origin),
            None,
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let mut busy_req = format!("ws://127.0.0.1:{}/im/ws/user?ticket=x", busy_host.state.port)
            .into_client_request()
            .unwrap();
        busy_req.headers_mut().insert(
            "Cookie",
            tokio_tungstenite::tungstenite::http::HeaderValue::from_str(&format!(
                "{}={}",
                CAP_COOKIE_NAME, busy_host.state.cap_token
            ))
            .unwrap(),
        );
        let busy_err = tokio_tungstenite::connect_async(busy_req).await.unwrap_err();
        match busy_err {
            tokio_tungstenite::tungstenite::Error::Http(resp) => {
                assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
                assert_eq!(
                    resp.headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok()),
                    Some("30")
                );
            }
            other => panic!("expected forwarded HTTP 503 + Retry-After, got {other:?}"),
        }
        busy_task.abort();

        // 4. Upstream closing with 4009 ("replaced") must arrive as Close(4009, "replaced") at the proxy client.
        let replaced_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let replaced_origin = format!("http://{}", replaced_listener.local_addr().unwrap());
        let replaced_app = Router::new().route(
            "/im/ws/user",
            get(|ws: WebSocketUpgrade| async move {
                ws.on_upgrade(|mut socket| async move {
                    let _ = socket
                        .send(AxumMsg::Close(Some(AxumCloseFrame {
                            code: 4009,
                            reason: "replaced".into(),
                        })))
                        .await;
                })
            }),
        );
        let replaced_task = tokio::spawn(async move {
            axum::serve(replaced_listener, replaced_app).await.unwrap();
        });
        let tmp_replaced = tempfile::tempdir().unwrap();
        let paths_replaced = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp_replaced.path().to_owned()),
            ..Default::default()
        })
        .unwrap();
        let replaced_host = start_host_server(
            paths_replaced,
            Some(&replaced_origin),
            None,
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let mut replaced_req = format!("ws://127.0.0.1:{}/im/ws/user?ticket=x", replaced_host.state.port)
            .into_client_request()
            .unwrap();
        replaced_req.headers_mut().insert(
            "Cookie",
            tokio_tungstenite::tungstenite::http::HeaderValue::from_str(&format!(
                "{}={}",
                CAP_COOKIE_NAME, replaced_host.state.cap_token
            ))
            .unwrap(),
        );
        let (mut replaced_ws, _) = tokio_tungstenite::connect_async(replaced_req).await.unwrap();
        let replaced_msg = tokio::time::timeout(Duration::from_secs(3), replaced_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        match replaced_msg {
            TungsteniteMsg::Close(Some(frame)) => {
                assert_eq!(u16::from(frame.code), 4009);
                assert_eq!(frame.reason.as_ref(), "replaced");
            }
            other => panic!("expected Close(4009), got {other:?}"),
        }
        replaced_task.abort();
}
