use crate::config::{
    append_host_log, is_valid_desktop_oauth_nonce, random_hex_token, sanitize_oauth_return_to,
    DeepLinkOAuthOutcome,
};
use crate::local_node::open_external_url_redacted;
use super::*;

const PENDING_OAUTH_TTL: Duration = Duration::from_secs(600);
const MAX_PENDING_OAUTH_FLOWS: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PendingOAuthPurpose {
    Login,
    Link,
}

#[derive(Debug, Clone)]
pub(crate) struct PendingOAuthFlow {
    pub flow_id: String,
    pub desktop_nonce: String,
    pub provider: String,
    pub purpose: PendingOAuthPurpose,
    pub storage_key: String,
    pub im_origin: String,
    pub context_epoch: u64,
    pub expected_user_id: Option<String>,
    pub expires_at: Instant,
}

#[derive(Deserialize)]
pub(super) struct StartOAuthBody {
    context_epoch: u64,
    provider: String,
    #[serde(default)]
    return_to: Option<String>,
    #[serde(default)]
    invite_code: Option<String>,
    #[serde(default)]
    locale: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct LinkOAuthBody {
    context_epoch: u64,
    provider: String,
    #[serde(default)]
    return_to: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct CancelOAuthBody {
    #[serde(default)]
    flow_id: Option<String>,
}

fn insert_pending_flow(state: &HostSharedState, flow: PendingOAuthFlow) {
    let mut map = state.pending_oauth_flows.lock().unwrap();
    let now = Instant::now();
    map.retain(|_, existing| {
        existing.expires_at > now
            && !(existing.storage_key == flow.storage_key && existing.purpose == flow.purpose)
    });
    while map.len() >= MAX_PENDING_OAUTH_FLOWS {
        if let Some(oldest_key) = map
            .iter()
            .min_by_key(|(_, existing)| existing.expires_at)
            .map(|(k, _)| k.clone())
        {
            map.remove(&oldest_key);
        } else {
            break;
        }
    }
    map.insert(flow.desktop_nonce.clone(), flow);
}

fn remove_pending_nonce(state: &HostSharedState, desktop_nonce: &str) {
    state.pending_oauth_flows.lock().unwrap().remove(desktop_nonce);
}

fn valid_provider(raw: &str) -> bool {
    matches!(raw, "google" | "github")
}

fn is_loopback_host(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

fn is_safe_authorize_url(raw_url: &str, im_origin: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw_url.trim()) else {
        return false;
    };
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.host_str().is_none() {
        return false;
    }
    if parsed.scheme() == "https" {
        return true;
    }
    if parsed.scheme() == "http" && is_loopback_host(&parsed) {
        if cfg!(test) {
            return true;
        }
        return url::Url::parse(im_origin)
            .ok()
            .is_some_and(|im| im.scheme() == "http" && is_loopback_host(&im));
    }
    false
}

/// Normalize upstream IM non-2xx JSON errors into `desktopHttpError` (`{ detail: string, code?: string }`)
/// so `checked_json_response` preserves status codes (including 401/403/404/422/429) and `Retry-After`.
pub(super) fn normalize_upstream_im_error(
    status: StatusCode,
    bytes: &[u8],
    retry_after: Option<&str>,
) -> Response {
    let fallback = status
        .canonical_reason()
        .unwrap_or("OAuth link failed")
        .to_string();
    let mut response = if let Ok(parsed) = serde_json::from_slice::<Value>(bytes) {
        let top_code = parsed
            .get("code")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        match parsed.get("detail") {
            Some(Value::Object(obj)) => {
                let code = obj
                    .get("code")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .or(top_code);
                let message = obj
                    .get("message")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .or(code)
                    .unwrap_or(&fallback);
                match code {
                    Some(c) => json_error_code(status, c, message),
                    None => json_error(status, message),
                }
            }
            Some(Value::String(detail)) if !detail.trim().is_empty() => match top_code {
                Some(c) => json_error_code(status, c, detail.trim()),
                None => json_error(status, detail.trim()),
            },
            _ => match top_code {
                Some(c) => json_error_code(status, c, &fallback),
                None => json_error(status, &fallback),
            },
        }
    } else {
        json_error(status, &fallback)
    };

    if let Some(ra) = retry_after {
        if let Ok(val) = HeaderValue::from_str(ra) {
            response
                .headers_mut()
                .insert(axum::http::header::RETRY_AFTER, val);
        }
    }
    response
}

pub(super) async fn handle_oauth_start(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<StartOAuthBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    if !valid_provider(&body.provider) {
        return json_error(StatusCode::BAD_REQUEST, "Unsupported OAuth provider");
    }
    let (storage_key, im_origin, context_epoch) = {
        let cfg = state.host_config.read().unwrap();
        if cfg.is_solo() {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Solo local workspace does not support third-party OAuth",
            );
        }
        if body.context_epoch != cfg.context_epoch {
            return json_error_code(
                StatusCode::CONFLICT,
                "context_epoch_mismatch",
                "Desktop server context changed; retry OAuth login",
            );
        }
        (cfg.storage_key(), cfg.im_origin.clone(), cfg.context_epoch)
    };
    if let Err(err) = lan::check(&state, &storage_key, &im_origin).await {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, err);
    }

    let safe_return_to = match body.return_to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => match sanitize_oauth_return_to(raw) {
            Some(safe) => Some(safe),
            None => return json_error(StatusCode::BAD_REQUEST, "Invalid return_to path"),
        },
        None => None,
    };
    let safe_invite = match body.invite_code.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            if raw.chars().count() > 128 || raw.chars().any(char::is_control) {
                return json_error(StatusCode::BAD_REQUEST, "Invalid invite_code");
            }
            Some(raw.to_string())
        }
        None => None,
    };
    let safe_locale = match body.locale.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            if raw.chars().count() > 8 || raw.chars().any(char::is_control) {
                return json_error(StatusCode::BAD_REQUEST, "Invalid locale");
            }
            Some(raw.to_string())
        }
        None => None,
    };

    let flow_id = random_hex_token(16);
    let desktop_nonce = random_hex_token(24);
    let Ok(mut target_url) = url::Url::parse(&format!(
        "{}/im/v1/auth/oauth/{}/start",
        im_origin, body.provider
    )) else {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Invalid IM OAuth URL");
    };
    {
        let mut pairs = target_url.query_pairs_mut();
        pairs.append_pair("client", "desktop");
        pairs.append_pair("desktop_nonce", &desktop_nonce);
        if let Some(ref rt) = safe_return_to {
            pairs.append_pair("return_to", rt);
        }
        if let Some(ref code) = safe_invite {
            pairs.append_pair("invite_code", code);
        }
        if let Some(ref loc) = safe_locale {
            pairs.append_pair("locale", loc);
        }
    }

    insert_pending_flow(
        &state,
        PendingOAuthFlow {
            flow_id: flow_id.clone(),
            desktop_nonce: desktop_nonce.clone(),
            provider: body.provider,
            purpose: PendingOAuthPurpose::Login,
            storage_key,
            im_origin,
            context_epoch,
            expected_user_id: None,
            expires_at: Instant::now() + PENDING_OAUTH_TTL,
        },
    );

    if let Err(err) = open_external_url_redacted(&state.paths, target_url.as_str()) {
        remove_pending_nonce(&state, &desktop_nonce);
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, err);
    }

    Json(json!({ "ok": true, "flow_id": flow_id })).into_response()
}

pub(super) async fn handle_oauth_link(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<LinkOAuthBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let Some(bearer_token) = extract_bearer_token(&headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Missing authorization bearer token");
    };
    if !valid_provider(&body.provider) {
        return json_error(StatusCode::BAD_REQUEST, "Unsupported OAuth provider");
    }
    let return_to = match body.return_to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => match sanitize_oauth_return_to(raw) {
            Some(safe) => safe,
            None => return json_error(StatusCode::BAD_REQUEST, "Invalid return_to path"),
        },
        None => "/settings/account".to_string(),
    };

    let (storage_key, im_origin, context_epoch, expected_user_id) = {
        let cfg = state.host_config.read().unwrap();
        if cfg.is_solo() {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Solo local workspace does not support third-party OAuth",
            );
        }
        if body.context_epoch != cfg.context_epoch {
            return json_error_code(
                StatusCode::CONFLICT,
                "context_epoch_mismatch",
                "Desktop server context changed; retry OAuth link",
            );
        }
        let key = cfg.storage_key();
        let sessions = state.sessions.read().unwrap();
        let Some(entry) = sessions.by_origin.get(&key) else {
            return json_error(StatusCode::UNAUTHORIZED, "Not signed in");
        };
        (
            key,
            cfg.im_origin.clone(),
            cfg.context_epoch,
            entry.user_id.clone(),
        )
    };

    if let Err(err) = lan::check(&state, &storage_key, &im_origin).await {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, err);
    }

    let flow_id = random_hex_token(16);
    let desktop_nonce = random_hex_token(24);
    let client = state.im_api_client(&storage_key);
    let res = match desktop_http::START_OAUTH_LINK
        .with_id(
            &client,
            &im_origin,
            &body.provider,
            &json!({
                "client": "desktop",
                "return_to": return_to,
                "desktop_nonce": desktop_nonce,
            }),
        )
        .bearer_auth(bearer_token)
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("Cannot reach IM service {}: {}", im_origin, err),
            );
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
        return normalize_upstream_im_error(status, &bytes, retry_after.as_deref());
    }
    let Ok(parsed) = serde_json::from_slice::<Value>(&bytes) else {
        return json_error(StatusCode::BAD_GATEWAY, "Invalid OAuth link response from IM");
    };
    let Some(authorize_url) = parsed
        .get("authorize_url")
        .and_then(Value::as_str)
        .filter(|u| is_safe_authorize_url(u, &im_origin))
    else {
        return json_error(
            StatusCode::BAD_GATEWAY,
            "IM returned an invalid OAuth authorize_url",
        );
    };

    // Re-verify active context and principal did not drift while awaiting upstream IM.
    {
        let cfg = state.host_config.read().unwrap();
        let sessions = state.sessions.read().unwrap();
        let still_same_user = sessions
            .by_origin
            .get(&storage_key)
            .is_some_and(|s| s.user_id == expected_user_id);
        if cfg.is_solo()
            || cfg.storage_key() != storage_key
            || cfg.im_origin != im_origin
            || cfg.context_epoch != context_epoch
            || !still_same_user
        {
            return json_error_code(
                StatusCode::CONFLICT,
                "context_epoch_mismatch",
                "Desktop context changed while starting OAuth link",
            );
        }
    }

    insert_pending_flow(
        &state,
        PendingOAuthFlow {
            flow_id: flow_id.clone(),
            desktop_nonce: desktop_nonce.clone(),
            provider: body.provider,
            purpose: PendingOAuthPurpose::Link,
            storage_key,
            im_origin,
            context_epoch,
            expected_user_id: Some(expected_user_id),
            expires_at: Instant::now() + PENDING_OAUTH_TTL,
        },
    );

    if let Err(err) = open_external_url_redacted(&state.paths, authorize_url) {
        remove_pending_nonce(&state, &desktop_nonce);
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, err);
    }

    Json(json!({ "ok": true, "flow_id": flow_id })).into_response()
}

pub(super) async fn handle_oauth_cancel(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<CancelOAuthBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let mut map = state.pending_oauth_flows.lock().unwrap();
    if let Some(flow_id) = body.flow_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        map.retain(|_, flow| flow.flow_id != flow_id);
    } else {
        map.clear();
    }
    Json(json!({ "ok": true })).into_response()
}

pub(super) fn handle_oauth_deep_link(state: &HostSharedState, outcome: DeepLinkOAuthOutcome) {
    match outcome {
        DeepLinkOAuthOutcome::NotOAuthUrl => {}
        DeepLinkOAuthOutcome::Invalid(reason) => {
            append_host_log(
                Some(&state.paths),
                "WARN",
                &format!("Rejected invalid OAuth deep link: {reason}"),
            );
            state.ui_bridge.focus_window();
        }
        DeepLinkOAuthOutcome::Callback {
            origin,
            desktop_nonce,
            code,
            error,
            provider,
            return_to,
        } => {
            let Some(flow) = consume_pending_flow(state, &desktop_nonce) else {
                append_host_log(
                    Some(&state.paths),
                    "WARN",
                    "Rejected OAuth callback deep link: unknown, expired, or already consumed nonce",
                );
                state.ui_bridge.focus_window();
                return;
            };
            if flow.purpose != PendingOAuthPurpose::Login {
                append_host_log(
                    Some(&state.paths),
                    "WARN",
                    "Rejected OAuth callback deep link: flow purpose mismatch",
                );
                state.ui_bridge.focus_window();
                return;
            }
            if let Some(ref p) = provider {
                if p != &flow.provider {
                    append_host_log(
                        Some(&state.paths),
                        "WARN",
                        "Rejected OAuth callback deep link: provider mismatch",
                    );
                    state.ui_bridge.focus_window();
                    return;
                }
            }
            if !matches_active_context(state, &flow, &origin, false) {
                append_host_log(
                    Some(&state.paths),
                    "WARN",
                    "Rejected OAuth callback deep link: server origin or context epoch changed",
                );
                state.ui_bridge.focus_window();
                return;
            }

            let target = if let Some(raw_code) = code {
                let mut ser = url::form_urlencoded::Serializer::new(String::new());
                ser.append_pair("code", &raw_code);
                format!("/auth/oauth/complete#{}", ser.finish())
            } else {
                let err_code = error.as_deref().unwrap_or("provider_error");
                let mut ser = url::form_urlencoded::Serializer::new(String::new());
                ser.append_pair("error", err_code);
                ser.append_pair("provider", provider.as_deref().unwrap_or(&flow.provider));
                if let Some(ref rt) = return_to {
                    ser.append_pair("return_to", rt);
                }
                format!("/auth/oauth/complete#{}", ser.finish())
            };
            *state.deep_link_error.lock().unwrap() = None;
            state.ui_bridge.activate_route(&target);
        }
        DeepLinkOAuthOutcome::Link {
            origin,
            desktop_nonce,
            provider,
            linked,
            error,
        } => {
            let Some(flow) = consume_pending_flow(state, &desktop_nonce) else {
                append_host_log(
                    Some(&state.paths),
                    "WARN",
                    "Rejected OAuth link deep link: unknown, expired, or already consumed nonce",
                );
                state.ui_bridge.focus_window();
                return;
            };
            if flow.purpose != PendingOAuthPurpose::Link || flow.provider != provider {
                append_host_log(
                    Some(&state.paths),
                    "WARN",
                    "Rejected OAuth link deep link: flow purpose or provider mismatch",
                );
                state.ui_bridge.focus_window();
                return;
            }
            if !matches_active_context(state, &flow, &origin, true) {
                append_host_log(
                    Some(&state.paths),
                    "WARN",
                    "Rejected OAuth link deep link: server context or signed-in principal changed",
                );
                state.ui_bridge.focus_window();
                return;
            }

            let mut ser = url::form_urlencoded::Serializer::new(String::new());
            if linked {
                ser.append_pair("oauth_linked", &provider);
            } else {
                ser.append_pair("oauth_error", error.as_deref().unwrap_or("provider_error"));
                ser.append_pair("provider", &provider);
            }
            let target = format!("/settings/account?{}", ser.finish());
            *state.deep_link_error.lock().unwrap() = None;
            state.ui_bridge.activate_route(&target);
        }
    }
}

fn consume_pending_flow(state: &HostSharedState, desktop_nonce: &str) -> Option<PendingOAuthFlow> {
    if !is_valid_desktop_oauth_nonce(desktop_nonce) {
        return None;
    }
    let mut map = state.pending_oauth_flows.lock().unwrap();
    let now = Instant::now();
    map.retain(|_, flow| flow.expires_at > now);
    map.remove(desktop_nonce)
        .filter(|flow| flow.expires_at > now)
}

fn matches_active_context(
    state: &HostSharedState,
    flow: &PendingOAuthFlow,
    callback_origin: &str,
    require_matching_user: bool,
) -> bool {
    let cfg = state.host_config.read().unwrap();
    if cfg.is_solo()
        || cfg.storage_key() != flow.storage_key
        || cfg.im_origin != flow.im_origin
        || callback_origin != flow.im_origin
        || cfg.context_epoch != flow.context_epoch
    {
        return false;
    }
    if require_matching_user {
        let Some(expected_user) = flow.expected_user_id.as_deref() else {
            return false;
        };
        let sessions = state.sessions.read().unwrap();
        return sessions
            .by_origin
            .get(&flow.storage_key)
            .is_some_and(|s| s.user_id == expected_user);
    }
    true
}
