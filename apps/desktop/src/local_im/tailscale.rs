use crate::config::DEFAULT_SOLO_IM_PORT;
use crate::host_server::HostSharedState;
use crate::local_node::configure_hidden_command;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Https443ServeTarget {
    Unconfigured,
    LocalLoopbackPort(u16),
    OtherTarget(String),
}

/// Resolve the local `tailscale` CLI binary (`CREWDEN_TAILSCALE_BIN` -> `PATH` -> standard OS install locations).
pub fn resolve_tailscale_bin() -> Option<PathBuf> {
    if let Some(raw_override) = std::env::var_os("CREWDEN_TAILSCALE_BIN") {
        let trimmed = raw_override.to_string_lossy().trim().to_string();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            return p.is_file().then_some(p);
        }
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        #[cfg(windows)]
        let names = ["tailscale.exe", "tailscale"];
        #[cfg(not(windows))]
        let names = ["tailscale"];
        for dir in std::env::split_paths(&path_var) {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        let mac_app = PathBuf::from("/Applications/Tailscale.app/Contents/MacOS/Tailscale");
        if mac_app.is_file() {
            return Some(mac_app);
        }
    }
    #[cfg(windows)]
    {
        if let Some(pf) = std::env::var_os("ProgramFiles") {
            let candidate = PathBuf::from(pf).join("Tailscale").join("tailscale.exe");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        let default_win = PathBuf::from(r"C:\Program Files\Tailscale\tailscale.exe");
        if default_win.is_file() {
            return Some(default_win);
        }
    }
    None
}

pub(super) async fn run_tailscale_command(
    bin: &Path,
    args: &[&str],
) -> Result<std::process::Output, String> {
    let mut std_cmd = Command::new(bin);
    configure_hidden_command(&mut std_cmd);
    std_cmd
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut cmd = tokio::process::Command::from(std_cmd);
    cmd.kill_on_drop(true);
    match tokio::time::timeout(Duration::from_secs(10), cmd.output()).await {
        Ok(Ok(out)) => Ok(out),
        Ok(Err(e)) => Err(format!("无法执行 tailscale 命令：{}", e)),
        Err(_) => Err("执行 tailscale 命令超时（10 秒）。".to_string()),
    }
}

fn sanitize_tailscale_dns_name(raw: &str) -> Option<String> {
    let cleaned = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if cleaned.is_empty() || !cleaned.contains('.') || cleaned.starts_with('.') {
        return None;
    }
    if !cleaned
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
    {
        return None;
    }
    Some(cleaned)
}

fn parse_single_serve_cfg_443(cfg: &Value) -> Https443ServeTarget {
    let Some(obj) = cfg.as_object() else {
        return Https443ServeTarget::Unconfigured;
    };
    if let Some(tcp443) = obj.get("TCP").and_then(|t| t.get("443")) {
        if let Some(fwd) = tcp443
            .get("TCPForward")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Https443ServeTarget::OtherTarget(format!("TCP 转发 ({})", fwd));
        }
    }
    let web_443: Vec<(&String, &Value)> = obj
        .get("Web")
        .and_then(Value::as_object)
        .map(|web_map| {
            web_map
                .iter()
                .filter(|(k, _)| k.as_str() == "443" || k.ends_with(":443"))
                .collect()
        })
        .unwrap_or_default();

    if web_443.is_empty() {
        if obj.get("TCP").and_then(|t| t.get("443")).is_some() {
            return Https443ServeTarget::OtherTarget("TCP:443".to_string());
        }
        return Https443ServeTarget::Unconfigured;
    }
    if web_443.len() > 1 {
        return Https443ServeTarget::OtherTarget("多个 Web:443 站点".to_string());
    }
    let (_, web_entry) = web_443[0];
    let Some(handlers) = web_entry.get("Handlers").and_then(Value::as_object) else {
        return Https443ServeTarget::OtherTarget("Web:443".to_string());
    };
    if handlers.is_empty() {
        if obj.get("TCP").and_then(|t| t.get("443")).is_some() {
            return Https443ServeTarget::OtherTarget("TCP:443".to_string());
        }
        return Https443ServeTarget::Unconfigured;
    }
    if handlers.len() != 1 || !handlers.contains_key("/") {
        return Https443ServeTarget::OtherTarget("自定义子路径映射".to_string());
    }
    let root_handler = &handlers["/"];
    if let Some(proxy) = root_handler.get("Proxy").and_then(Value::as_str) {
        let trimmed_proxy = proxy.trim().trim_end_matches('/');
        if let Some(port_str) = trimmed_proxy.strip_prefix("http://127.0.0.1:") {
            if let Ok(port) = port_str.parse::<u16>() {
                if port > 0 {
                    return Https443ServeTarget::LocalLoopbackPort(port);
                }
            }
        }
        return Https443ServeTarget::OtherTarget(trimmed_proxy.to_string());
    }
    Https443ServeTarget::OtherTarget("静态文件或文本映射".to_string())
}

/// Inspect `tailscale serve status --json` output to classify whether HTTPS port 443 is unconfigured,
/// serving a local `http://127.0.0.1:<port>` loopback service, or occupied by another user mapping.
pub fn parse_tailscale_serve_https_443(serve_json: &Value) -> Https443ServeTarget {
    if let Some(fg) = serve_json.get("Foreground").and_then(Value::as_object) {
        for (_, fg_cfg) in fg {
            if parse_single_serve_cfg_443(fg_cfg) != Https443ServeTarget::Unconfigured {
                return Https443ServeTarget::OtherTarget("前台 tailscale serve 会话".to_string());
            }
        }
    }
    parse_single_serve_cfg_443(serve_json)
}

#[derive(Debug, Clone)]
pub(super) struct TailscaleDaemonProbe {
    pub(super) installed: bool,
    pub(super) bin: Option<PathBuf>,
    pub(super) running: bool,
    pub(super) dns_name: Option<String>,
    pub(super) origin: Option<String>,
    pub(super) status_error: Option<String>,
}

pub(super) async fn probe_tailscale_daemon() -> TailscaleDaemonProbe {
    let Some(bin) = resolve_tailscale_bin() else {
        return TailscaleDaemonProbe {
            installed: false,
            bin: None,
            running: false,
            dns_name: None,
            origin: None,
            status_error: Some(
                "未检测到本机 Tailscale 客户端，请先安装并登录 Tailscale，或改用局域网访问。"
                    .to_string(),
            ),
        };
    };
    let out = match run_tailscale_command(&bin, &["status", "--json"]).await {
        Ok(o) => o,
        Err(err) => {
            return TailscaleDaemonProbe {
                installed: true,
                bin: Some(bin),
                running: false,
                dns_name: None,
                origin: None,
                status_error: Some(err),
            };
        }
    };
    let raw_stdout = String::from_utf8_lossy(&out.stdout);
    let Ok(status_json) = serde_json::from_str::<Value>(raw_stdout.trim()) else {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return TailscaleDaemonProbe {
            installed: true,
            bin: Some(bin),
            running: false,
            dns_name: None,
            origin: None,
            status_error: Some(if stderr.is_empty() {
                "无法读取本机 Tailscale 运行状态，请确认 Tailscale 客户端已启动并登录。".to_string()
            } else {
                format!("无法读取本机 Tailscale 状态：{}", stderr)
            }),
        };
    };
    let backend_state = status_json["BackendState"].as_str().unwrap_or("");
    if backend_state != "Running" {
        let guidance = match backend_state {
            "NeedsLogin" | "NeedsMachineAuth" => {
                "本机 Tailscale 尚未登录，请先在 Tailscale 客户端完成登录。".to_string()
            }
            "Stopped" => "本机 Tailscale 当前处于已停止状态，请先开启 Tailscale 连接。".to_string(),
            "" => "本机 Tailscale 服务尚未就绪，请先启动并登录 Tailscale。".to_string(),
            other => format!(
                "本机 Tailscale 尚未就绪（当前状态：{}），请先启动并登录 Tailscale。",
                other
            ),
        };
        return TailscaleDaemonProbe {
            installed: true,
            bin: Some(bin),
            running: false,
            dns_name: None,
            origin: None,
            status_error: Some(guidance),
        };
    }
    let raw_dns = status_json["Self"]["DNSName"].as_str().unwrap_or("");
    let Some(dns_name) = sanitize_tailscale_dns_name(raw_dns) else {
        return TailscaleDaemonProbe {
            installed: true,
            bin: Some(bin),
            running: true,
            dns_name: None,
            origin: None,
            status_error: Some(
                "当前 Tailscale 网络未分配 MagicDNS 域名（*.ts.net），请在 Tailscale 管理后台开启 MagicDNS 与 HTTPS 证书。"
                    .to_string(),
            ),
        };
    };
    let origin = format!("https://{}", dns_name);
    TailscaleDaemonProbe {
        installed: true,
        bin: Some(bin),
        running: true,
        dns_name: Some(dns_name),
        origin: Some(origin),
        status_error: None,
    }
}

pub(super) async fn query_tailscale_serve_target(bin: &Path) -> Result<Https443ServeTarget, String> {
    let out = run_tailscale_command(bin, &["serve", "status", "--json"]).await?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "无法查询 tailscale serve 状态。".to_string()
        } else {
            format!("查询 tailscale serve 状态失败：{}", stderr)
        });
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return Ok(Https443ServeTarget::Unconfigured);
    }
    let parsed: Value = serde_json::from_str(trimmed)
        .map_err(|_| "解析 tailscale serve status --json 输出失败。".to_string())?;
    Ok(parse_tailscale_serve_https_443(&parsed))
}

/// Turn off `tailscale serve --https=443 off` if Tailscale was enabled or active for Solo IM
/// and port 443 currently points to one of Crewden's Solo loopback ports.
/// Preserves `tailscale_served_port` and returns `Err` if probing or turning off `serve` fails.
pub async fn disable_tailscale_serve_for_solo(state: &HostSharedState) -> Result<(), String> {
    disable_tailscale_serve_for_solo_explicit(state, false).await
}

/// Turn off `tailscale serve --https=443 off`, optionally forcing the check even when
/// `cfg.solo_tailscale_enabled` has already been toggled to `false` and `tailscale_served_port` is `None`.
pub async fn disable_tailscale_serve_for_solo_explicit(
    state: &HostSharedState,
    force_check: bool,
) -> Result<(), String> {
    let (cfg_ts_enabled, cfg_port) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.solo_tailscale_enabled, cfg.solo_im_port)
    };
    let active_proc_port = state.solo_im.lock().unwrap().as_ref().map(|p| p.port);
    let tracked_port = *state.tailscale_served_port.lock().unwrap();
    if !force_check && !cfg_ts_enabled && tracked_port.is_none() {
        return Ok(());
    }
    let mut owned_ports = Vec::new();
    for p in [
        active_proc_port,
        (cfg_port > 0).then_some(cfg_port),
        tracked_port,
        Some(DEFAULT_SOLO_IM_PORT),
    ]
    .into_iter()
    .flatten()
    {
        if p > 0 && !owned_ports.contains(&p) {
            owned_ports.push(p);
        }
    }
    let Some(bin) = resolve_tailscale_bin() else {
        *state.tailscale_served_port.lock().unwrap() = None;
        return Ok(());
    };
    let target = query_tailscale_serve_target(&bin).await?;
    if let Https443ServeTarget::LocalLoopbackPort(p) = target {
        if owned_ports.contains(&p) {
            let out = run_tailscale_command(&bin, &["serve", "--https=443", "off"]).await?;
            if !out.status.success() {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let detail = if !stderr.is_empty() { stderr } else { stdout };
                *state.tailscale_served_port.lock().unwrap() = Some(p);
                return Err(if detail.is_empty() {
                    "关闭 Tailscale HTTPS 映射失败，请稍后重试。".to_string()
                } else {
                    format!("关闭 Tailscale HTTPS 映射失败：{}", detail)
                });
            }
        }
    }
    *state.tailscale_served_port.lock().unwrap() = None;
    Ok(())
}
