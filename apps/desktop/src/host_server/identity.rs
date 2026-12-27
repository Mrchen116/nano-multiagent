use super::startup::require_seed_ready;
use super::*;

pub(super) const CAP_COOKIE_NAME: &str = "__crewden_desktop_cap";

#[derive(Clone)]
pub(super) struct VerifiedAuthIdentity {
    pub(super) user_id: String,
    pub(super) owner_id: String,
    pub(super) cached_at: Instant,
}

pub(super) fn verify_reload_token(state: &HostSharedState, headers: &HeaderMap) -> Result<(), Response> {
    let provided = headers
        .get("x-crewden-reload-token")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if provided.is_empty() || provided != state.reload_token {
        return Err(json_error(StatusCode::FORBIDDEN, "Invalid internal reload token"));
    }
    Ok(())
}

pub(crate) fn verify_capability_guard(state: &HostSharedState, headers: &HeaderMap) -> Result<(), Response> {
    let expected_origin = format!("http://127.0.0.1:{}", state.port);
    if let Some(origin) = headers.get("origin").and_then(|v| v.to_str().ok()) {
        if origin != expected_origin {
            return Err(json_error(
                StatusCode::FORBIDDEN,
                "Cross-origin access to Crewden loopback host is forbidden",
            ));
        }
    }
    let cookie_hdr = headers
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let has_cap = cookie_hdr.split(';').any(|part| {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            k.trim() == CAP_COOKIE_NAME && v.trim() == state.cap_token
        } else {
            false
        }
    });
    if !has_cap {
        return Err(json_error(
            StatusCode::FORBIDDEN,
            "Missing Crewden Desktop capability cookie",
        ));
    }
    Ok(())
}

pub(super) fn extract_bearer_token(headers: &HeaderMap) -> Option<String> {
    let auth = headers.get("authorization")?.to_str().ok()?;
    let rest = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer "))?;
    let trimmed = rest.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub(super) async fn authenticate_caller(
    state: &HostSharedState,
    headers: &HeaderMap,
) -> Result<(String, VerifiedAuthIdentity), Response> {
    let (im_origin, key) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.runtime_im_origin(), cfg.storage_key())
    };
    authenticate_at(state, headers, &im_origin, &key).await
}

pub(super) async fn authenticate_at(
    state: &HostSharedState,
    headers: &HeaderMap,
    im_origin: &str,
    key: &str,
) -> Result<(String, VerifiedAuthIdentity), Response> {
    let token = extract_bearer_token(headers)
        .ok_or_else(|| json_error(StatusCode::UNAUTHORIZED, "Missing Bearer access token"))?;
    let cache_key = format!("{key}::{im_origin}::{}", sha256_hex(token.as_bytes()));
    {
        let cache = state.auth_cache.lock().unwrap();
        if let Some(hit) = cache.get(&cache_key) {
            if hit.cached_at.elapsed() < Duration::from_secs(5) {
                return Ok((token, hit.clone()));
            }
        }
    }

    lan::check(state, key, im_origin).await.map_err(|e| json_error(StatusCode::SERVICE_UNAVAILABLE,e))?;
    let res = desktop_http::IM_ME.request(&state.im_api_client(key), im_origin)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|_| json_error(StatusCode::SERVICE_UNAVAILABLE, "Upstream IM unavailable"))?;
    if res.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(json_error(StatusCode::UNAUTHORIZED, "Invalid or expired session"));
    }
    if res.status() == reqwest::StatusCode::FORBIDDEN {
        return Err(json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Upstream IM identity check rejected by intermediary (HTTP 403)",
        ));
    }
    if !res.status().is_success() {
        return Err(json_error(
            StatusCode::BAD_GATEWAY,
            "Could not verify account identity",
        ));
    }
    let user: Value = res
        .json()
        .await
        .map_err(|_| json_error(StatusCode::BAD_GATEWAY, "Malformed user profile"))?;
    let user_id = user["id"].as_str().unwrap_or("").to_string();
    let owner_id = user["owner_id"]
        .as_str()
        .unwrap_or(&user_id)
        .to_string();
    if user_id.is_empty() || owner_id.is_empty() {
        return Err(json_error(StatusCode::UNAUTHORIZED, "Incomplete account identity"));
    }
    let verified = VerifiedAuthIdentity {
        user_id,
        owner_id,
        cached_at: Instant::now(),
    };
    state
        .auth_cache
        .lock()
        .unwrap()
        .insert(cache_key, verified.clone());
    Ok((token, verified))
}

pub(super) async fn local_node_caller(
    state: &HostSharedState,
    headers: &HeaderMap,
) -> Result<(String, VerifiedAuthIdentity), Response> {
    verify_capability_guard(state, headers)?;
    require_seed_ready(state)?;
    authenticate_caller(state, headers).await
}

/// Authenticate pure-local Desktop loopback operations (`local-node/inspect` and `workspace/*`)
/// against the active workspace's locally persisted Desktop session with zero IM network round-trips,
/// falling back to live `IM_ME` Bearer verification only when no stored Desktop session exists yet.
pub(super) async fn authenticate_local_session_caller(
    state: &HostSharedState,
    headers: &HeaderMap,
) -> Result<(String, String, u64, VerifiedAuthIdentity), Response> {
    verify_capability_guard(state, headers)?;
    require_seed_ready(state)?;
    let (storage_key, im_origin, epoch, local_result) = {
        // Preserve global lock order (`host_config` -> `sessions`) across session commit, logout, and read-history.
        let config = state.host_config.read().unwrap();
        let storage_key = config.storage_key();
        let im_origin = config.runtime_im_origin();
        let epoch = config.context_epoch;
        let sessions = state.sessions.read().unwrap();
        let local_result = sessions.by_origin.get(&storage_key).map(|entry| {
            let user_id = entry.user_id.trim();
            let owner_id = if entry.owner_id.trim().is_empty() {
                user_id
            } else {
                entry.owner_id.trim()
            };
            if user_id.is_empty() || owner_id.is_empty() {
                return Err(json_error(StatusCode::UNAUTHORIZED, "Incomplete account identity"));
            }
            if let Some(status) = entry
                .cached_user
                .as_ref()
                .and_then(|u| u.get("membership_status"))
                .and_then(Value::as_str)
            {
                if status != "active" {
                    return Err(json_error(StatusCode::FORBIDDEN, "Account membership is inactive"));
                }
            }
            Ok(VerifiedAuthIdentity {
                user_id: user_id.to_string(),
                owner_id: owner_id.to_string(),
                cached_at: Instant::now(),
            })
        });
        (storage_key, im_origin, epoch, local_result)
    };
    if let Some(res) = local_result {
        return Ok((storage_key, im_origin, epoch, res?));
    }
    if extract_bearer_token(headers).is_none() {
        return Err(json_error(StatusCode::UNAUTHORIZED, "Desktop login required"));
    }
    let (_, caller) = authenticate_at(state, headers, &im_origin, &storage_key).await?;
    if state.host_config.read().unwrap().context_epoch != epoch {
        return Err(json_error(StatusCode::CONFLICT, "当前团队已切换"));
    }
    Ok((storage_key, im_origin, epoch, caller))
}
