use super::startup::solo_startup_unavailable_detail;
use super::*;

pub(super) async fn handle_im_ws_proxy(
    State(state): State<Arc<HostSharedState>>,
    AxumPath(subpath): AxumPath<String>,
    uri: Uri,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let (im_origin, key, mut epoch_rx) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.runtime_im_origin(), cfg.storage_key(),state.session_epoch_tx.subscribe())
    };
    if let Some(detail) = solo_startup_unavailable_detail(&state, &key) {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, detail);
    }
    if let Err(e) = lan::check(&state, &key, &im_origin).await {
        return json_error(StatusCode::SERVICE_UNAVAILABLE,e);
    }
    let Ok(mut upstream_url) = url::Url::parse(&im_origin) else {
        return json_error(StatusCode::BAD_GATEWAY, "Invalid IM origin");
    };
    let ws_scheme = if upstream_url.scheme() == "https" {
        "wss"
    } else {
        "ws"
    };
    let _ = upstream_url.set_scheme(ws_scheme);
    upstream_url.set_path(&format!("/im/ws/{}", subpath.trim_start_matches('/')));
    upstream_url.set_query(uri.query());

    let Ok(mut req) = upstream_url.as_str().into_client_request() else {
        return json_error(StatusCode::BAD_GATEWAY, "Invalid upstream WebSocket URL");
    };
    if let Ok(hv) = tokio_tungstenite::tungstenite::http::HeaderValue::from_str(&im_origin) {
        req.headers_mut().insert("Origin", hv);
    }

    let bypass_direct = state.lan_id_for_key(&key).is_some();
    let connected = tokio::select! {
        biased;
        _ = epoch_rx.changed() => {
            return json_error(StatusCode::CONFLICT, "Workspace changed");
        }
        result = state.network_proxy.connect_ws(req, bypass_direct) => result,
    };
    let upstream_ws = match connected {
        Ok(ws) => ws,
        Err(crate::network_proxy::WsConnectError::HttpRejected {
            status,
            retry_after,
            detail,
        }) => {
            let http_status = StatusCode::from_u16(status)
                .ok()
                .filter(|code| code.is_client_error() || code.is_server_error())
                .unwrap_or(StatusCode::BAD_GATEWAY);
            let mut resp = json_error(http_status, detail);
            if let Some(secs) = retry_after {
                if let Ok(hv) = HeaderValue::from_str(&secs.to_string()) {
                    resp.headers_mut().insert(axum::http::header::RETRY_AFTER, hv);
                }
            }
            return resp;
        }
        Err(_) => {
            return json_error(StatusCode::BAD_GATEWAY, "Upstream WebSocket unavailable");
        }
    };

    ws.on_upgrade(move |client_ws| bridge_upstream_ws(client_ws, upstream_ws, epoch_rx))
}

async fn bridge_upstream_ws(
    mut client_ws: WebSocket,
    mut upstream_ws: tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
    mut epoch_rx: watch::Receiver<u64>,
) {
    // Cancel a blocked send as well as the read when the workspace changes.
    let forward = async {
        loop {
            tokio::select! {
                c_msg = client_ws.recv() => {
                    match c_msg {
                        Some(Ok(AxumWsMessage::Text(t))) => {
                            if upstream_ws.send(TungsteniteMsg::Text(t)).await.is_err() { break; }
                        }
                        Some(Ok(AxumWsMessage::Binary(b))) => {
                            if upstream_ws.send(TungsteniteMsg::Binary(b)).await.is_err() { break; }
                        }
                        Some(Ok(AxumWsMessage::Ping(p))) => {
                            if upstream_ws.send(TungsteniteMsg::Ping(p)).await.is_err() { break; }
                        }
                        Some(Ok(AxumWsMessage::Pong(p))) => {
                            if upstream_ws.send(TungsteniteMsg::Pong(p)).await.is_err() { break; }
                        }
                        Some(Ok(AxumWsMessage::Close(_))) | Some(Err(_)) | None => {
                            let _ = upstream_ws.close(None).await;
                            break;
                        }
                    }
                }
                u_msg = upstream_ws.next() => {
                    match u_msg {
                        Some(Ok(TungsteniteMsg::Text(t))) => {
                            if client_ws.send(AxumWsMessage::Text(t)).await.is_err() { break; }
                        }
                        Some(Ok(TungsteniteMsg::Binary(b))) => {
                            if client_ws.send(AxumWsMessage::Binary(b)).await.is_err() { break; }
                        }
                        Some(Ok(TungsteniteMsg::Ping(p))) => {
                            if client_ws.send(AxumWsMessage::Ping(p)).await.is_err() { break; }
                        }
                        Some(Ok(TungsteniteMsg::Pong(p))) => {
                            if client_ws.send(AxumWsMessage::Pong(p)).await.is_err() { break; }
                        }
                        Some(Ok(TungsteniteMsg::Close(frame))) => {
                            let mapped = frame.map(|f| axum::extract::ws::CloseFrame {
                                code: f.code.into(),
                                reason: f.reason.to_string().into(),
                            });
                            let _ = client_ws.send(AxumWsMessage::Close(mapped)).await;
                            // Wait briefly for the WebView to complete RFC 6455 close handshake
                            // so dropping the socket doesn't emit TCP RST and turn 1013/1008 into 1006.
                            let _ = tokio::time::timeout(Duration::from_millis(500), async {
                                while let Some(Ok(msg)) = client_ws.recv().await {
                                    if matches!(msg, AxumWsMessage::Close(_)) {
                                        break;
                                    }
                                }
                            })
                            .await;
                            break;
                        }
                        _ => break,
                    }
                }
            }
        }
    };
    tokio::select! {
        biased;
        _ = epoch_rx.changed() => {},
        _ = forward => {},
    }
}
