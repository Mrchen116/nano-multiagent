use super::lan::build_lan_origins;
use super::tailscale::Https443ServeTarget;
use super::tailscale::{
    probe_tailscale_daemon, query_tailscale_serve_target, run_tailscale_command,
};
use crate::config::DEFAULT_SOLO_IM_PORT;
use crate::host_server::HostSharedState;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SoloNetworkStatus {
    pub lan_enabled: bool,
    pub lan_origins: Vec<String>,
    pub primary_lan_origin: Option<String>,
    pub tailscale_installed: bool,
    pub tailscale_running: bool,
    pub tailscale_enabled: bool,
    pub tailscale_dns_name: Option<String>,
    pub tailscale_origin: Option<String>,
    pub tailscale_error: Option<String>,
    pub active_share_origin: Option<String>,
}

/// Inspect or reconcile Solo LAN + Tailscale HTTPS exposure and return `SoloNetworkStatus`.
pub async fn reconcile_or_inspect_solo_network(
    state: &HostSharedState,
    apply_changes: bool,
    previous_solo_port: Option<u16>,
) -> SoloNetworkStatus {
    reconcile_or_inspect_solo_network_with_intent(state, apply_changes, previous_solo_port, false)
        .await
}

/// Inspect or reconcile Solo LAN + Tailscale HTTPS exposure, surfacing probe/query errors when
/// explicitly disabling a previously enabled or tracked Tailscale mapping.
pub async fn reconcile_or_inspect_solo_network_with_intent(
    state: &HostSharedState,
    apply_changes: bool,
    previous_solo_port: Option<u16>,
    disabling_tailscale: bool,
) -> SoloNetworkStatus {
    let (is_solo, lan_enabled, tailscale_enabled, cfg_port) = {
        let cfg = state.host_config.read().unwrap();
        (
            cfg.is_solo(),
            cfg.solo_lan_enabled,
            cfg.solo_tailscale_enabled,
            cfg.solo_im_port,
        )
    };
    let solo_active = is_solo || state.is_solo_process_running();
    let running_port = state.solo_im.lock().unwrap().as_ref().map(|p| p.port);
    let active_port = running_port.unwrap_or(if cfg_port > 0 {
        cfg_port
    } else {
        DEFAULT_SOLO_IM_PORT
    });
    let (lan_origins, primary_lan_origin) = build_lan_origins(active_port);

    let mut owned_solo_ports = vec![active_port];
    for candidate in [
        (cfg_port > 0).then_some(cfg_port),
        previous_solo_port.filter(|p| *p > 0),
        *state.tailscale_served_port.lock().unwrap(),
    ]
    .into_iter()
    .flatten()
    {
        if !owned_solo_ports.contains(&candidate) {
            owned_solo_ports.push(candidate);
        }
    }

    let probe = probe_tailscale_daemon().await;
    let mut tailscale_error: Option<String> = None;
    let mut tailscale_serve_active = false;

    if !probe.installed || !probe.running || probe.origin.is_none() {
        let tracked = state.tailscale_served_port.lock().unwrap().is_some();
        if tailscale_enabled {
            tailscale_error = probe.status_error.clone();
        } else if probe.installed && apply_changes && (disabling_tailscale || tracked) {
            tailscale_error = probe
                .status_error
                .clone()
                .or_else(|| Some("Tailscale 客户端未运行，无法关闭 HTTPS 映射。".to_string()));
        }
        if !probe.installed {
            *state.tailscale_served_port.lock().unwrap() = None;
        }
    } else if let Some(ref bin) = probe.bin {
        match query_tailscale_serve_target(bin).await {
            Err(err) => {
                if tailscale_enabled
                    || (apply_changes
                        && (disabling_tailscale
                            || state.tailscale_served_port.lock().unwrap().is_some()))
                {
                    tailscale_error = Some(err);
                }
            }
            Ok(target) => {
                if tailscale_enabled && solo_active {
                    match target {
                        Https443ServeTarget::LocalLoopbackPort(p) if p == active_port => {
                            *state.tailscale_served_port.lock().unwrap() = Some(active_port);
                            tailscale_serve_active = true;
                        }
                        Https443ServeTarget::LocalLoopbackPort(other_port)
                            if !owned_solo_ports.contains(&other_port) =>
                        {
                            tailscale_error = Some(format!(
                                "Tailscale HTTPS 443 端口当前已被本机其他服务（http://127.0.0.1:{}）占用，为保护你的既有映射未自动覆盖。请先执行 tailscale serve --https=443 off 后重试，或改用局域网访问。",
                                other_port
                            ));
                        }
                        Https443ServeTarget::Unconfigured
                        | Https443ServeTarget::LocalLoopbackPort(_) => {
                            if apply_changes {
                                let upstream = format!("http://127.0.0.1:{}", active_port);
                                match run_tailscale_command(
                                    bin,
                                    &["serve", "--bg", "--https=443", &upstream],
                                )
                                .await
                                {
                                    Ok(out) if out.status.success() => {
                                        *state.tailscale_served_port.lock().unwrap() =
                                            Some(active_port);
                                        tailscale_serve_active = true;
                                    }
                                    Ok(out) => {
                                        let stderr =
                                            String::from_utf8_lossy(&out.stderr).trim().to_string();
                                        let stdout =
                                            String::from_utf8_lossy(&out.stdout).trim().to_string();
                                        let detail = if !stderr.is_empty() { stderr } else { stdout };
                                        tailscale_error = Some(if detail.is_empty() {
                                            "开启 Tailscale HTTPS 映射失败，请确认已在 Tailscale 管理后台启用 HTTPS Certificates。".to_string()
                                        } else {
                                            format!("开启 Tailscale HTTPS 映射失败：{}", detail)
                                        });
                                    }
                                    Err(err) => {
                                        tailscale_error = Some(err);
                                    }
                                }
                            } else {
                                tailscale_error = Some(
                                    "Tailscale HTTPS 映射尚未生效，请重新开启开关以应用配置。"
                                        .to_string(),
                                );
                            }
                        }
                        Https443ServeTarget::OtherTarget(desc) => {
                            tailscale_error = Some(format!(
                                "Tailscale HTTPS 443 端口当前已被其他映射占用（{}），为保护你的既有映射未自动覆盖。请先清理既有映射或改用局域网访问。",
                                desc
                            ));
                        }
                    }
                } else if apply_changes {
                    let mut cleared = true;
                    if let Https443ServeTarget::LocalLoopbackPort(p) = target {
                        if owned_solo_ports.contains(&p) {
                            match run_tailscale_command(bin, &["serve", "--https=443", "off"]).await
                            {
                                Ok(out) if out.status.success() => {}
                                Ok(out) => {
                                    cleared = false;
                                    let stderr =
                                        String::from_utf8_lossy(&out.stderr).trim().to_string();
                                    let stdout =
                                        String::from_utf8_lossy(&out.stdout).trim().to_string();
                                    let detail = if !stderr.is_empty() { stderr } else { stdout };
                                    tailscale_error = Some(if detail.is_empty() {
                                        "关闭 Tailscale HTTPS 映射失败，请稍后重试。".to_string()
                                    } else {
                                        format!("关闭 Tailscale HTTPS 映射失败：{}", detail)
                                    });
                                    *state.tailscale_served_port.lock().unwrap() = Some(p);
                                }
                                Err(err) => {
                                    cleared = false;
                                    tailscale_error = Some(err);
                                    *state.tailscale_served_port.lock().unwrap() = Some(p);
                                }
                            }
                        }
                    }
                    if cleared {
                        *state.tailscale_served_port.lock().unwrap() = None;
                    }
                }
            }
        }
    }

    let active_share_origin = if solo_active {
        if tailscale_enabled && tailscale_serve_active && probe.origin.is_some() {
            probe.origin.clone()
        } else if lan_enabled {
            primary_lan_origin.clone()
        } else {
            None
        }
    } else {
        None
    };

    SoloNetworkStatus {
        lan_enabled,
        lan_origins,
        primary_lan_origin,
        tailscale_installed: probe.installed,
        tailscale_running: probe.running,
        tailscale_enabled,
        tailscale_dns_name: probe.dns_name,
        tailscale_origin: probe.origin,
        tailscale_error,
        active_share_origin,
    }
}
