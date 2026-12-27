use super::detect_os_user_display_name;
use crate::config::SOLO_STORAGE_KEY;
use crate::host_server::{desktop_http, HostSharedState};
use axum::http::StatusCode;
use serde_json::{json, Value};

/// Re-run `POST /im/v1/auth/solo-bootstrap` against the currently running Solo IM instance
/// using its in-memory `bootstrap_secret` (used for initial bootstrap and 30-day refresh token auto-heal).
pub async fn rebootstrap_active_solo_session(
    state: &HostSharedState,
) -> Result<(Value, String), (StatusCode, String)> {
    let (runtime_origin, secret) = {
        let guard = state.solo_im.lock().unwrap();
        let Some(proc) = guard.as_ref() else {
            return Err((
                StatusCode::SERVICE_UNAVAILABLE,
                "Solo workspace service is not running yet".to_string(),
            ));
        };
        (proc.runtime_origin.clone(), proc.bootstrap_secret.clone())
    };
    let bootstrap_body = match detect_os_user_display_name() {
        Some(display_name) => json!({ "locale": "zh-CN", "display_name": display_name }),
        None => json!({ "locale": "zh-CN" }),
    };
    let res = desktop_http::SOLO_BOOTSTRAP
        .request(&state.http_client(), &runtime_origin, &bootstrap_body)
        .header("x-crewden-solo-bootstrap", &secret)
        .send()
        .await
        .map_err(|e| {
            (
                StatusCode::SERVICE_UNAVAILABLE,
                format!("Solo IM bootstrap unreachable: {e}"),
            )
        })?;
    if !res.status().is_success() {
        let code = StatusCode::from_u16(res.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        let detail = res.text().await.unwrap_or_else(|_| "Solo bootstrap rejected".to_string());
        return Err((code, detail));
    }
    let parsed: Value = res
        .json()
        .await
        .map_err(|_| (StatusCode::BAD_GATEWAY, "Invalid Solo bootstrap JSON".to_string()))?;
    let refresh_token = parsed["refresh_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| (StatusCode::BAD_GATEWAY, "Missing refresh_token in Solo bootstrap".to_string()))?
        .to_string();
    let view = crate::host_server::persist_auth_session_from_im(state, SOLO_STORAGE_KEY, &parsed, None)
        .map_err(|msg| (StatusCode::BAD_GATEWAY, msg))?;
    Ok((view, refresh_token))
}
