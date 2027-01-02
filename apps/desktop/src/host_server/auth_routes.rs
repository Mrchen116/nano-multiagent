use super::sessions::clear_auth_session_for_origin;
use super::startup::solo_startup_unavailable_detail;
use super::*;

pub(super) async fn forward_im_auth_establish(
    state: Arc<HostSharedState>,
    headers: HeaderMap,
    endpoint: desktop_http::Endpoint<true>,
    body_bytes: bytes::Bytes,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let (storage_key, im_origin) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin())
    };
    if let Some(detail) = solo_startup_unavailable_detail(&state, &storage_key) {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, detail);
    }
    if let Err(e) = lan::check(&state, &storage_key, &im_origin).await {
        return json_error(StatusCode::SERVICE_UNAVAILABLE,e);
    }
    // Deliberately omit X-IM-Session: browser so IM returns JSON { access_token, refresh_token, user }.
    let res = match endpoint.encoded(&state.im_api_client(&storage_key), &im_origin, body_bytes)
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("Cannot reach IM service {}: {}", im_origin, err),
            )
        }
    };
    let status = StatusCode::from_u16(res.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let retry_after = res
        .headers()
        .get("retry-after")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let bytes = res.bytes().await.unwrap_or_default();
    if !status.is_success() {
        let mut out = Response::builder()
            .status(status)
            .header("content-type", "application/json");
        if let Some(ra) = retry_after {
            out = out.header("retry-after", ra);
        }
        return out.body(Body::from(bytes)).unwrap();
    }
    let Ok(parsed) = serde_json::from_slice::<Value>(&bytes) else {
        return json_error(StatusCode::BAD_GATEWAY, "Invalid auth JSON from IM server");
    };
    if state.host_config.read().unwrap().runtime_im_origin() != im_origin {
        return json_error(StatusCode::CONFLICT, "当前团队已切换");
    }
    match persist_auth_session_from_im(&state, &storage_key, &parsed, None) {
        Ok(sanitized) => (status, Json(sanitized)).into_response(),
        Err(msg) => json_error(StatusCode::BAD_GATEWAY, msg),
    }
}

pub(super) async fn handle_im_auth_login(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: bytes::Bytes,
) -> Response {
    forward_im_auth_establish(state, headers, desktop_http::AUTH_LOGIN, body).await
}

pub(super) async fn handle_im_auth_register(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: bytes::Bytes,
) -> Response {
    forward_im_auth_establish(state, headers, desktop_http::AUTH_REGISTER, body).await
}

pub(super) async fn handle_im_auth_setup(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: bytes::Bytes,
) -> Response {
    forward_im_auth_establish(state, headers, desktop_http::AUTH_SETUP, body).await
}

pub(super) async fn handle_im_auth_pair_redeem(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: bytes::Bytes,
) -> Response {
    forward_im_auth_establish(state, headers, desktop_http::AUTH_PAIR_REDEEM, body).await
}

pub(super) async fn handle_im_auth_oauth_exchange(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: bytes::Bytes,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let Ok(parsed) = serde_json::from_slice::<Value>(&body) else {
        return json_error(StatusCode::BAD_REQUEST, "Invalid OAuth exchange payload");
    };
    let valid_client = parsed.get("client").and_then(Value::as_str) == Some("desktop");
    let valid_code = parsed
        .get("code")
        .and_then(Value::as_str)
        .is_some_and(|c| !c.trim().is_empty());
    if !valid_client || !valid_code {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Desktop OAuth exchange requires client='desktop' and a non-empty code",
        );
    }
    forward_im_auth_establish(state, headers, desktop_http::AUTH_OAUTH_EXCHANGE, body).await
}

pub(super) async fn handle_im_auth_refresh(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let storage_key = state.host_config.read().unwrap().storage_key();
    match refresh_stored_session_serialized(&state, &storage_key).await {
        Ok(sanitized) => Json(sanitized).into_response(),
        Err((status, detail)) => json_error(status, detail),
    }
}

pub(super) async fn handle_im_auth_logout(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let (storage_key, runtime_origin) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin())
    };
    let stored = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(&storage_key)
        .cloned();
    clear_auth_session_for_origin(&state, &storage_key, None);
    if let Some(entry) = stored {
        if solo_startup_unavailable_detail(&state, &storage_key).is_some()
            || lan::check(&state, &storage_key, &runtime_origin).await.is_err()
        {
            return Json(json!({"ok": true})).into_response();
        }
        let _ = desktop_http::AUTH_LOGOUT.request(&state.im_api_client(&storage_key), &runtime_origin, &json!({ "refresh_token": entry.refresh_token }))
            .send()
            .await;
    }
    Json(json!({ "ok": true })).into_response()
}
