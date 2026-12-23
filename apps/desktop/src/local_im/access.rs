use super::configuration::read_primary_solo_host_node_id;
use super::network::SoloNetworkStatus;
use crate::config::append_host_log;
use crate::host_server::{desktop_http, HostSharedState};
use serde_json::json;

/// Push exact `{ allowed_origins, share_origin, primary_host_node_id }` to the active Solo IM
/// via `PUT /im/v1/auth/solo-access-policy` with `x-crewden-solo-bootstrap` (tolerating 404 on legacy stubs).
pub async fn sync_solo_access_policy(state: &HostSharedState, net_status: &SoloNetworkStatus) -> bool {
    let (runtime_origin, secret) = {
        let guard = state.solo_im.lock().unwrap();
        let Some(proc) = guard.as_ref() else {
            return false;
        };
        (proc.runtime_origin.clone(), proc.bootstrap_secret.clone())
    };
    let mut allowed_origins: Vec<String> = Vec::new();
    if net_status.tailscale_enabled && net_status.tailscale_error.is_none() {
        if let Some(ref ts_origin) = net_status.tailscale_origin {
            if !ts_origin.is_empty() {
                allowed_origins.push(ts_origin.clone());
            }
        }
    }
    if net_status.lan_enabled {
        for lan_orig in &net_status.lan_origins {
            if allowed_origins.len() < 32 && !allowed_origins.contains(lan_orig) {
                allowed_origins.push(lan_orig.clone());
            }
        }
    }
    let primary_host_node_id = read_primary_solo_host_node_id(&state.paths);
    let body = json!({
        "allowed_origins": allowed_origins,
        "share_origin": net_status.active_share_origin,
        "primary_host_node_id": primary_host_node_id,
    });

    match desktop_http::SOLO_ACCESS_POLICY
        .request(&state.http_client(), &runtime_origin, &body)
        .header("x-crewden-solo-bootstrap", &secret)
        .send()
        .await
    {
        Ok(res)
            if res.status().is_success() => return true,
        Ok(res) => {
            let status = res.status();
            let detail = res.text().await.unwrap_or_default();
            append_host_log(
                Some(&state.paths),
                "WARN",
                &format!(
                    "Solo access policy sync returned status {}: {}",
                    status, detail
                ),
            );
        }
        Err(err) => {
            append_host_log(
                Some(&state.paths),
                "WARN",
                &format!("Solo access policy sync unreachable: {}", err),
            );
        }
    }
    false
}
