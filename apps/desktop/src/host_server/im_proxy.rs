use super::startup::solo_startup_unavailable_detail;
use super::*;

// Kept in sync with inspectionTimeouts(true).rpcMs by im-proxy-budget.test.ts.
pub(super) const WINDOWS_INSPECTION_RPC_SECS: u64 = 210;
pub(super) const WINDOWS_CONFIG_ACK_SECS: u64 = 60;
// Apply, query the durable receipt and replay once.
pub(super) const CREATE_CONFIG_ACKS: u64 = 3;
pub(super) const IM_RESPONSE_MARGIN_SECS: u64 = 20;

pub(super) fn inspection_timeout(config_acks: u64) -> Duration {
    Duration::from_secs(
        WINDOWS_INSPECTION_RPC_SECS + config_acks * WINDOWS_CONFIG_ACK_SECS + IM_RESPONSE_MARGIN_SECS,
    )
}

pub(super) fn im_proxy_request(
    client: &reqwest::Client,
    im_origin: &str,
    method: &Method,
    uri: &Uri,
) -> reqwest::RequestBuilder {
    let path = uri
        .path_and_query()
        .map_or(uri.path(), |value| value.as_str());
    let request = client.request(method.clone(), format!("{im_origin}{path}"));
    let Some(route) = uri.path().strip_prefix("/im/v1/") else {
        return request;
    };
    let parts: Vec<_> = route.split('/').collect();
    if parts.contains(&"") {
        return request;
    }

    // The target node can be Windows regardless of which OS is running this Desktop.
    let config_acks = match (method.as_str(), parts.as_slice()) {
        // A refreshed catalog shares the caller's original inspection deadline.
        ("POST", ["personal-agent"] | ["nodes", _, "agents"]) => CREATE_CONFIG_ACKS,
        ("GET", ["agents", _, "settings"]) => {
            let Ok(query) = Query::<desktop_http::SettingsQuery>::try_from_uri(uri) else {
                // Invalid queries are rejected by IM without an inspection RPC.
                return request;
            };
            if query.view.as_deref() == Some("saved") {
                return request;
            }
            0
        }
        ("GET", ["agents" | "nodes", _, "capabilities"] | ["conversations", _, "commands"])
        | ("POST", ["nodes" | "agents", _, "prompt-preview"]) => 0,
        _ => return request,
    };
    request.timeout(inspection_timeout(config_acks))
}

pub(super) fn percent_decode_ascii(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut idx = 0;
    while idx < bytes.len() {
        if bytes[idx] == b'%' && idx + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[idx + 1..idx + 3]) {
                if let Ok(decoded) = u8::from_str_radix(hex_str, 16) {
                    out.push(decoded);
                    idx += 3;
                    continue;
                }
            }
        }
        out.push(bytes[idx]);
        idx += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn is_blocked_im_proxy_path(raw_path: &str) -> bool {
    let mut normalized = percent_decode_ascii(raw_path);
    let twice = percent_decode_ascii(&normalized);
    if twice != normalized {
        normalized = twice;
    }
    let segments: Vec<&str> = normalized
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .collect();
    segments.len() >= 4
        && segments[0].eq_ignore_ascii_case("im")
        && segments[1].eq_ignore_ascii_case("v1")
        && segments[2].eq_ignore_ascii_case("auth")
        && (segments[3].eq_ignore_ascii_case("solo-bootstrap")
            || segments[3].eq_ignore_ascii_case("solo-access-policy"))
}

pub(super) fn is_valid_im_id_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment.len() <= 100
        && segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Strict raw-path allowlist for single-attachment tokenized HTML preview requests.
/// Never percent-decodes or normalizes `.`/`..` segments to prevent parser differentials.
pub(super) fn is_html_preview_proxy_path(raw_path: &str) -> bool {
    let mut parts = raw_path.split('/');
    matches!(
        (
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
        ),
        (
            Some(""),
            Some("im"),
            Some("v1"),
            Some("conversations"),
            Some(cid),
            Some("attachments"),
            Some(rid),
            Some("html-preview"),
            None,
        ) if is_valid_im_id_segment(cid) && is_valid_im_id_segment(rid)
    )
}

pub(super) fn has_single_nonempty_preview_token(raw_query: Option<&str>) -> bool {
    let Some(q) = raw_query else {
        return false;
    };
    let mut count = 0usize;
    let mut non_empty = false;
    for (k, v) in url::form_urlencoded::parse(q.as_bytes()) {
        if k == "preview_token" {
            count += 1;
            non_empty = !v.trim().is_empty();
        }
    }
    count == 1 && non_empty
}

pub(super) fn verify_html_preview_origin_guard(
    state: &HostSharedState,
    headers: &HeaderMap,
) -> Result<(), Response> {
    let expected_origin = format!("http://127.0.0.1:{}", state.port);
    for raw_origin in headers.get_all("origin") {
        let Ok(origin) = raw_origin.to_str() else {
            return Err(json_error(
                StatusCode::FORBIDDEN,
                "Invalid Origin header on Crewden loopback host",
            ));
        };
        if origin != expected_origin && origin != "null" {
            return Err(json_error(
                StatusCode::FORBIDDEN,
                "Cross-origin access to Crewden loopback host is forbidden",
            ));
        }
    }
    Ok(())
}

/// Strict raw-path allowlist for single-attachment tokenized video stream requests.
/// Never percent-decodes or normalizes `.`/`..` segments to prevent parser differentials.
pub(super) fn is_video_stream_proxy_path(raw_path: &str) -> bool {
    let mut parts = raw_path.split('/');
    matches!(
        (
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
            parts.next(),
        ),
        (
            Some(""),
            Some("im"),
            Some("v1"),
            Some("conversations"),
            Some(cid),
            Some("attachments"),
            Some(rid),
            Some("video-stream"),
            None,
        ) if is_valid_im_id_segment(cid) && is_valid_im_id_segment(rid)
    )
}

pub(super) fn has_only_nonempty_query_param(raw_query: Option<&str>, name: &str) -> bool {
    let Some(q) = raw_query else {
        return false;
    };
    let mut total = 0usize;
    let mut matched = false;
    for (k, v) in url::form_urlencoded::parse(q.as_bytes()) {
        total += 1;
        if total > 1 {
            return false;
        }
        matched = k == name && !v.trim().is_empty();
    }
    total == 1 && matched
}

fn verify_video_stream_origin_guard(
    state: &HostSharedState,
    headers: &HeaderMap,
) -> Result<(), Response> {
    let expected_origin = format!("http://127.0.0.1:{}", state.port);
    for raw_origin in headers.get_all("origin") {
        let Ok(origin) = raw_origin.to_str() else {
            return Err(json_error(
                StatusCode::FORBIDDEN,
                "Invalid Origin header on Crewden loopback host",
            ));
        };
        if origin != expected_origin {
            return Err(json_error(
                StatusCode::FORBIDDEN,
                "Cross-origin access to Crewden loopback host is forbidden",
            ));
        }
    }
    Ok(())
}

pub(super) async fn handle_im_http_proxy(
    State(state): State<Arc<HostSharedState>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: bytes::Bytes,
) -> Response {
    let html_preview_cookie_exempt = method == Method::GET
        && is_html_preview_proxy_path(uri.path())
        && has_single_nonempty_preview_token(uri.query());
    let video_stream_cookie_exempt = (method == Method::GET || method == Method::HEAD)
        && is_video_stream_proxy_path(uri.path())
        && has_only_nonempty_query_param(uri.query(), "media_token");
    let cookie_exempt = html_preview_cookie_exempt || video_stream_cookie_exempt;
    if html_preview_cookie_exempt {
        if let Err(err) = verify_html_preview_origin_guard(&state, &headers) {
            return err;
        }
    } else if video_stream_cookie_exempt {
        if let Err(err) = verify_video_stream_origin_guard(&state, &headers) {
            return err;
        }
    } else if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    if is_blocked_im_proxy_path(uri.path()) {
        return json_error(
            StatusCode::FORBIDDEN,
            "Direct access to internal Solo host auth endpoints through the WebView proxy is forbidden",
        );
    }
    let (im_origin, storage_key, context_epoch, notification_session, mut epoch_rx) = {
        let config = state.host_config.read().unwrap();
        (config.im_origin.clone(), config.storage_key(), config.context_epoch, state.session_tx.subscribe(), state.session_epoch_tx.subscribe())
    };
    if let Some(detail) = solo_startup_unavailable_detail(&state, &storage_key) {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, detail);
    }
    if let Err(e) = lan::check(&state, &storage_key, &im_origin).await {
        return json_error(StatusCode::SERVICE_UNAVAILABLE,e);
    }
    let mut builder = im_proxy_request(&state.im_proxy_client(&storage_key), &im_origin, &method, &uri);

    let forward_headers: &[&str] = if html_preview_cookie_exempt {
        &["accept", "accept-language", "if-none-match"]
    } else if video_stream_cookie_exempt {
        &["accept", "accept-language", "if-none-match", "range", "if-range"]
    } else {
        &[
            "authorization",
            "content-type",
            "accept",
            "accept-language",
            "idempotency-key",
            "x-crewden-usage-installation",
            "x-crewden-history-author",
            "if-none-match",
            "range",
            "if-range",
        ]
    };
    for header_name in forward_headers {
        if let Some(val) = headers.get(*header_name) {
            if let Ok(s) = val.to_str() {
                builder = builder.header(*header_name, s);
            }
        }
    }
    if !body.is_empty() && !cookie_exempt {
        builder = builder.body(body);
    }

    let response = tokio::select! {
        biased;
        _ = epoch_rx.changed() => return json_error(StatusCode::CONFLICT,"团队连接已变更"),
        response = builder.send() => response,
    };
    let res = match response {
        Ok(r) => r,
        Err(err) => {
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("Upstream IM request failed: {}", err),
            )
        }
    };

    let status = StatusCode::from_u16(res.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if state.host_config.read().unwrap().context_epoch != context_epoch {
        return json_error(StatusCode::CONFLICT,"团队连接已变更");
    }
    let mut response_builder = Response::builder().status(status);
    for pass_hdr in [
        "content-type",
        "cache-control",
        "etag",
        "last-modified",
        "retry-after",
        "content-disposition",
        "content-length",
        "content-encoding",
        "accept-ranges",
        "content-range",
        "content-security-policy",
        "x-content-type-options",
        "referrer-policy",
        "x-frame-options",
    ] {
        if let Some(val) = res.headers().get(pass_hdr) {
            if let Ok(hv) = HeaderValue::from_bytes(val.as_bytes()) {
                response_builder = response_builder.header(pass_hdr, hv);
            }
        }
    }
    // Keep the last server-authoritative team name available while offline.
    let body = if method == Method::HEAD {
        Body::empty()
    } else if status.is_success() && method == Method::GET && uri.path() == "/im/v1/auth/me" {
        let Ok(bytes) = res.bytes().await else {
            return json_error(StatusCode::BAD_GATEWAY, "Incomplete response from IM server");
        };
        if let Ok(parsed) = serde_json::from_slice::<Value>(&bytes) {
            let config = state.host_config.read().unwrap();
            if config.context_epoch == context_epoch && config.storage_key() == storage_key {
                let mut sessions = state.sessions.write().unwrap();
                if let Some(entry) = sessions.by_origin.get_mut(&storage_key) {
                    if parsed["id"].as_str() == Some(entry.user_id.as_str()) {
                        if parsed["membership_status"].as_str().is_some_and(|status| status != "active") {
                            state.usage.invalidate(&storage_key);
                        }
                        if let Some(cached) = entry.cached_user.as_mut().and_then(Value::as_object_mut) {
                            if let Some(status) = parsed.get("membership_status") {
                                cached.insert("membership_status".to_string(), status.clone());
                            }
                            cached.insert("team".to_string(), parsed["team"].clone());
                            let _ = write_private_json(&state.paths.sessions_path(), &*sessions);
                        }
                    }
                }
            }
        }
        Body::from(bytes)
    } else if status.is_success()
        && (method == Method::POST || method == Method::PATCH)
        && uri.path().starts_with("/im/v1/conversations/")
    {
        let Ok(bytes) = res.bytes().await else {
            return json_error(StatusCode::BAD_GATEWAY, "Incomplete response from IM server");
        };
        if let Ok(parsed) = serde_json::from_slice::<Value>(&bytes) {
            let session = notification_session.borrow();
            if session.is_some() && !session.has_changed() {
                state.notification_center.upsert_conversation(&parsed, state.ui_bridge.as_ref());
            }
        }
        Body::from(bytes)
    } else {
        Body::from_stream(res.bytes_stream().take_until(async move {let _ = epoch_rx.changed().await;}))
    };
    if state.host_config.read().unwrap().context_epoch != context_epoch {
        return json_error(StatusCode::CONFLICT,"团队连接已变更");
    }
    response_builder.body(body).unwrap()
}
