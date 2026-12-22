use crate::config::{
    append_host_log, random_hex_token, write_private_json, DesktopPaths, DEFAULT_SOLO_IM_PORT,
    SOLO_STORAGE_KEY,
};
use crate::generated_desktop_local::LocalAdminCommand;
use crate::host_server::{desktop_http, HostSharedState};
use crate::local_node::{
    classify_seed_error, configure_hidden_command, default_seed_archives_dir, resolve_active_bundle,
    run_local_admin_sync, ActiveBundlePaths, SeedErrorKind,
};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::net::TcpListener as StdTcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::watch;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SoloStartupState {
    Ready,
    Starting,
    Failed(String),
}

impl SoloStartupState {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Starting => "starting",
            Self::Failed(_) => "failed",
        }
    }

    pub fn error(&self) -> Option<String> {
        match self {
            Self::Failed(msg) => Some(msg.clone()),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SoloStartupPhase {
    PreparingRuntime,
    LaunchingIm,
    WaitingImReady,
    ConnectingNode,
}

impl SoloStartupPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PreparingRuntime => "preparing_runtime",
            Self::LaunchingIm => "launching_im",
            Self::WaitingImReady => "waiting_im_ready",
            Self::ConnectingNode => "connecting_node",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct SoloStartupProgress {
    pub phase: Option<SoloStartupPhase>,
    pub started_at: Option<Instant>,
}

impl SoloStartupProgress {
    pub fn start(phase: SoloStartupPhase) -> Self {
        Self {
            phase: Some(phase),
            started_at: Some(Instant::now()),
        }
    }

    pub fn set_phase(&mut self, phase: SoloStartupPhase) {
        self.phase = Some(phase);
        if self.started_at.is_none() {
            self.started_at = Some(Instant::now());
        }
    }

    pub fn clear(&mut self) {
        self.phase = None;
        self.started_at = None;
    }

    pub fn elapsed_ms(&self) -> Option<u64> {
        self.started_at
            .map(|started| started.elapsed().as_millis().min(u64::MAX as u128) as u64)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersistedSoloImPid {
    pub pid: u32,
    pub port: u16,
    pub entry_path: String,
    pub started_at: u64,
    pub command_hint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub process_start: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub process_image: Option<String>,
}

#[cfg(windows)]
use crate::win_job::{attach_kill_on_close_job, WindowsJobObject};

pub struct ManagedSoloImProcess {
    pub child: Child,
    pub stdin_guard: Option<ChildStdin>,
    pub pid: u32,
    pub port: u16,
    pub lan_enabled: bool,
    pub runtime_origin: String,
    pub bootstrap_secret: String,
    pub version_root: PathBuf,
    #[cfg(windows)]
    pub job_handle: Option<WindowsJobObject>,
}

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

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Https443ServeTarget {
    Unconfigured,
    LocalLoopbackPort(u16),
    OtherTarget(String),
}

#[derive(Debug)]
pub enum SoloStartFailure {
    Cancelled,
    Error(String),
}

impl SoloStartFailure {
    pub fn into_message(self) -> String {
        match self {
            Self::Cancelled => "本机工作区启动已取消。".to_string(),
            Self::Error(msg) => msg,
        }
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Return true when `bundle` packages `apps/im-server/lib/main.js`.
pub fn bundle_supports_solo(bundle: &ActiveBundlePaths) -> bool {
    bundle.version_root.join("apps/im-server/lib/main.js").is_file()
}

/// Return true when the current Desktop installation supports switching into Solo mode.
pub fn is_solo_available(state: &HostSharedState) -> bool {
    if !state.is_seed_ready() {
        return default_seed_archives_dir(state.seed_archives_dir.as_deref()).is_some()
            || state
                .dev_repo_root
                .as_ref()
                .is_some_and(|r| r.join("apps/im-server/lib/main.js").is_file());
    }
    let key = state.host_config.read().unwrap().storage_key();
    resolve_active_bundle(&state.paths, &key, state.dev_repo_root.as_deref())
        .map(|b| bundle_supports_solo(&b))
        .unwrap_or(false)
}

/// Return concise user-facing guidance for a Solo workspace startup failure.
pub fn solo_error_guidance(err: &str) -> &'static str {
    match classify_seed_error(err) {
        SeedErrorKind::DiskFull => {
            "本机磁盘可用空间不足，释放空间后点击「重试启动」即可继续，已有本地数据未受影响。"
        }
        SeedErrorKind::PermissionOrLocked => {
            "本机数据目录无写入权限或数据库文件被占用，请检查目录权限与安全软件拦截后点击「重试启动」，或直接连接团队服务器。"
        }
        SeedErrorKind::CorruptArchive => {
            "内置服务组件不完整或已损坏，建议重新安装官方完整安装包，或先连接团队服务器。"
        }
        SeedErrorKind::Other => {
            "本机工作区启动遇到异常，请查看下方原因与日志文件排查后点击「重试启动」，或直接连接团队服务器。"
        }
    }
}

fn unquote_yaml_scalar(raw: &str) -> String {
    let v = raw.trim();
    if v.starts_with('\'') && v.len() >= 2 {
        let bytes = v.as_bytes();
        let mut idx = 1;
        let mut out = String::new();
        while idx < bytes.len() {
            if bytes[idx] == b'\'' {
                if idx + 1 < bytes.len() && bytes[idx + 1] == b'\'' {
                    out.push('\'');
                    idx += 2;
                    continue;
                }
                break;
            }
            if let Some(ch) = v[idx..].chars().next() {
                out.push(ch);
                idx += ch.len_utf8();
            } else {
                break;
            }
        }
        return out;
    }
    if v.starts_with('"') {
        if let Ok(parsed) = serde_json::from_str::<String>(v) {
            return parsed;
        }
    }
    let without_comment = match v.find(" #") {
        Some(pos) => &v[..pos],
        None => v,
    };
    without_comment.trim().to_string()
}

/// Read `im_service.url` from a `js-yaml` or JSON `config.yaml`.
pub fn read_im_service_url_from_config(raw: &str) -> Option<String> {
    let trimmed_all = raw.trim();
    if trimmed_all.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed_all) {
        return val["im_service"]["url"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }

    let mut in_im_block = false;
    let mut child_indent: Option<usize> = None;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed == "---" || trimmed == "..." {
            continue;
        }
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent == 0 {
            if let Some(rest) = trimmed.strip_prefix("im_service:") {
                let rest_trim = rest.trim();
                if rest_trim.is_empty() || rest_trim.starts_with('#') {
                    in_im_block = true;
                    child_indent = None;
                    continue;
                }
                if let Ok(inline_val) = serde_json::from_str::<Value>(rest_trim) {
                    if let Some(u) = inline_val["url"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        return Some(u.to_string());
                    }
                }
            }
            in_im_block = false;
            child_indent = None;
            continue;
        }
        if !in_im_block {
            continue;
        }
        let expected = *child_indent.get_or_insert(indent);
        if indent != expected {
            continue;
        }
        if let Some(raw_val) = trimmed.strip_prefix("url:") {
            let parsed = unquote_yaml_scalar(raw_val);
            if !parsed.is_empty() && parsed != "~" && parsed != "null" {
                return Some(parsed);
            }
        }
    }
    None
}

/// Read `node.node_id` from a `js-yaml` or JSON `config.yaml`.
pub fn read_node_id_from_config(raw: &str) -> Option<String> {
    let trimmed_all = raw.trim();
    if trimmed_all.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed_all) {
        return val["node"]["node_id"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }

    let mut in_node_block = false;
    let mut child_indent: Option<usize> = None;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed == "---" || trimmed == "..." {
            continue;
        }
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent == 0 {
            if let Some(rest) = trimmed.strip_prefix("node:") {
                let rest_trim = rest.trim();
                if rest_trim.is_empty() || rest_trim.starts_with('#') {
                    in_node_block = true;
                    child_indent = None;
                    continue;
                }
                if let Ok(inline_val) = serde_json::from_str::<Value>(rest_trim) {
                    if let Some(n) = inline_val["node_id"]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        return Some(n.to_string());
                    }
                }
            }
            in_node_block = false;
            child_indent = None;
            continue;
        }
        if !in_node_block {
            continue;
        }
        let expected = *child_indent.get_or_insert(indent);
        if indent != expected {
            continue;
        }
        if let Some(raw_val) = trimmed.strip_prefix("node_id:") {
            let parsed = unquote_yaml_scalar(raw_val);
            if !parsed.is_empty() && parsed != "~" && parsed != "null" {
                return Some(parsed);
            }
        }
    }
    None
}

/// Read `node.node_id` from `<nano_install_root>/connections/solo-local/config.yaml` when present.
pub fn read_primary_solo_host_node_id(paths: &DesktopPaths) -> Option<String> {
    let cfg_path = paths.solo_connection_dir().join("config.yaml");
    let raw = fs::read_to_string(cfg_path).ok()?;
    read_node_id_from_config(&raw)
}

/// Return true strictly for RFC1918 private IPv4 addresses (`10/8`, `172.16/12`, `192.168/16`),
/// excluding loopback (`127/8`), link-local (`169.254/16`), CGNAT (`100.64/10`), and unspecified/public IPs.
pub fn is_rfc1918_private_ipv4(ip: std::net::Ipv4Addr) -> bool {
    !ip.is_loopback()
        && !ip.is_link_local()
        && !ip.is_unspecified()
        && !ip.is_broadcast()
        && !ip.is_multicast()
        && ip.is_private()
}

#[cfg(any(windows, test))]
#[derive(Debug, Clone)]
struct WindowsLanCandidate {
    ip: std::net::Ipv4Addr,
    if_type: u32,
    oper_up: bool,
    ip_row_flags: u32,
    has_default_gateway: bool,
    description: String,
    interface_name: String,
}

#[cfg(any(windows, test))]
fn c_char_slice_to_string(buf: &[i8]) -> String {
    let bytes: Vec<u8> = buf
        .iter()
        .take_while(|&&ch| ch != 0)
        .map(|&ch| ch as u8)
        .collect();
    String::from_utf8_lossy(&bytes).trim().to_string()
}

#[cfg(any(windows, test))]
fn has_valid_ipv4_gateway_str(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed != "0.0.0.0"
        && trimmed
            .parse::<std::net::Ipv4Addr>()
            .map(|ip| !ip.is_unspecified())
            .unwrap_or(false)
}

#[cfg(any(windows, test))]
fn is_windows_host_virtual_switch_label(label_lower: &str) -> bool {
    const HOST_VIRTUAL_KEYWORDS: &[&str] = &[
        "vethernet",
        "hyper-v virtual ethernet",
        "wsl",
        "host-only",
        "vboxnet",
        "vmnet",
        "docker",
        "tap-windows",
        "wintun",
        "tailscale",
        "zerotier",
        "npcap",
        "loopback",
    ];
    HOST_VIRTUAL_KEYWORDS
        .iter()
        .any(|kw| label_lower.contains(kw))
}

#[cfg(any(windows, test))]
fn rank_windows_lan_ipv4_candidates(
    candidates: &[WindowsLanCandidate],
) -> Vec<std::net::Ipv4Addr> {
    // Win32 IpHelper constants: MIB_IPADDR_DISCONNECTED (8) | MIB_IPADDR_DELETED (64) | MIB_IPADDR_TRANSIENT (128).
    const INACTIVE_IPADDR_MASK: u32 = 8 | 64 | 128;
    // MIB_IF_TYPE_ETHERNET (6), IF_TYPE_IEEE80211 (71), MIB_IF_TYPE_LOOPBACK (24).
    const IF_TYPE_ETHERNET: u32 = 6;
    const IF_TYPE_WIFI: u32 = 71;
    const IF_TYPE_LOOPBACK: u32 = 24;

    let mut ranked: Vec<(u8, usize, std::net::Ipv4Addr)> = Vec::new();
    for (idx, cand) in candidates.iter().enumerate() {
        if !cand.oper_up
            || cand.if_type == IF_TYPE_LOOPBACK
            || (cand.ip_row_flags & INACTIVE_IPADDR_MASK) != 0
            || !is_rfc1918_private_ipv4(cand.ip)
        {
            continue;
        }
        let label = format!("{} {}", cand.description, cand.interface_name).to_ascii_lowercase();
        let is_virtual_switch = is_windows_host_virtual_switch_label(&label);
        if is_virtual_switch && !cand.has_default_gateway {
            // Host-side virtual switches (WSL2, Hyper-V Default/Internal Switch, VirtualBox
            // Host-Only, VMware VMnet, VPN tunnels) have no default gateway and are unreachable
            // from phones/tablets on the physical LAN.
            continue;
        }
        let is_physical = matches!(cand.if_type, IF_TYPE_ETHERNET | IF_TYPE_WIFI);
        let tier = if is_virtual_switch {
            // External Hyper-V bridged switches carry the host's real LAN IP + default gateway.
            2
        } else {
            match (cand.has_default_gateway, is_physical) {
                (true, true) => 0,
                (true, false) => 1,
                (false, true) => 3,
                (false, false) => 4,
            }
        };
        ranked.push((tier, idx, cand.ip));
    }
    ranked.sort_by_key(|(tier, idx, _)| (*tier, *idx));
    let mut out = Vec::with_capacity(ranked.len());
    for (_, _, ip) in ranked {
        if !out.contains(&ip) {
            out.push(ip);
        }
    }
    out
}

/// Detect active RFC1918 private IPv4 addresses on this host without probing network destinations.
pub fn detect_lan_ipv4_addresses() -> Vec<std::net::Ipv4Addr> {
    if let Ok(override_raw) = std::env::var("CREWDEN_TEST_LAN_IPS") {
        let mut out = Vec::new();
        for token in override_raw.split(',') {
            if let Ok(ip) = token.trim().parse::<std::net::Ipv4Addr>() {
                if is_rfc1918_private_ipv4(ip) && !out.contains(&ip) {
                    out.push(ip);
                }
            }
        }
        return out;
    }

    #[cfg(unix)]
    let mut ips: Vec<std::net::Ipv4Addr> = Vec::new();
    #[cfg(unix)]
    unsafe {
        let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut ifap) == 0 && !ifap.is_null() {
            let mut cur = ifap;
            while !cur.is_null() {
                let ifa = &*cur;
                let flags = ifa.ifa_flags as i32;
                let is_up = (flags & libc::IFF_UP) != 0;
                let is_loopback = (flags & libc::IFF_LOOPBACK) != 0;
                if is_up && !is_loopback && !ifa.ifa_addr.is_null() {
                    let family = (*ifa.ifa_addr).sa_family as i32;
                    if family == libc::AF_INET {
                        let sin = &*(ifa.ifa_addr as *const libc::sockaddr_in);
                        let ip = std::net::Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr));
                        if is_rfc1918_private_ipv4(ip) && !ips.contains(&ip) {
                            ips.push(ip);
                        }
                    }
                }
                cur = ifa.ifa_next;
            }
            libc::freeifaddrs(ifap);
        }
    }
    #[cfg(unix)]
    return ips;

    #[cfg(windows)]
    unsafe {
        // Query the local IPv4 table, operational interface status, and adapter gateways without
        // launching a shell or binding a socket.
        use windows::Win32::NetworkManagement::IpHelper::{
            GetAdaptersInfo, GetIfEntry, GetIpAddrTable, IF_OPER_STATUS_CONNECTED,
            IF_OPER_STATUS_OPERATIONAL, IP_ADAPTER_INFO, IP_ADDR_STRING, MIB_IFROW,
            MIB_IF_TYPE_LOOPBACK, MIB_IPADDRTABLE, MIB_IPADDR_DELETED, MIB_IPADDR_DISCONNECTED,
            MIB_IPADDR_TRANSIENT,
        };
        const ERROR_BUFFER_OVERFLOW: u32 = 111;
        const ERROR_INSUFFICIENT_BUFFER: u32 = 122;

        let mut adapter_meta: std::collections::HashMap<u32, (bool, String)> =
            std::collections::HashMap::new();
        let mut adapter_bytes: u32 = 0;
        let first_rc = GetAdaptersInfo(None, &mut adapter_bytes);
        if first_rc == ERROR_BUFFER_OVERFLOW && adapter_bytes > 0 {
            for _ in 0..4 {
                let mut adapter_buf = vec![0u64; (adapter_bytes as usize).div_ceil(8)];
                let head = adapter_buf.as_mut_ptr().cast::<IP_ADAPTER_INFO>();
                let rc = GetAdaptersInfo(Some(head), &mut adapter_bytes);
                if rc == 0 {
                    let mut cur = head;
                    while !cur.is_null() {
                        let desc = c_char_slice_to_string(&(*cur).Description);
                        let mut has_gw = false;
                        let mut gw: *const IP_ADDR_STRING = &(*cur).GatewayList;
                        while !gw.is_null() {
                            if has_valid_ipv4_gateway_str(&c_char_slice_to_string(
                                &(*gw).IpAddress.String,
                            )) {
                                has_gw = true;
                                break;
                            }
                            gw = (*gw).Next;
                        }
                        adapter_meta.insert((*cur).Index, (has_gw, desc));
                        cur = (*cur).Next;
                    }
                    break;
                }
                if rc != ERROR_BUFFER_OVERFLOW || adapter_bytes == 0 {
                    break;
                }
            }
        }

        let mut candidates: Vec<WindowsLanCandidate> = Vec::new();
        let mut table_bytes: u32 = 0;
        let table_rc = GetIpAddrTable(None, &mut table_bytes, false);
        if (table_rc == ERROR_INSUFFICIENT_BUFFER || table_rc == 0) && table_bytes > 0 {
            for _ in 0..4 {
                let mut buf = vec![0u32; (table_bytes as usize).div_ceil(4)];
                let table = buf.as_mut_ptr().cast::<MIB_IPADDRTABLE>();
                let rc = GetIpAddrTable(Some(table), &mut table_bytes, false);
                if rc == 0 {
                    let rows = std::slice::from_raw_parts(
                        (*table).table.as_ptr(),
                        (*table).dwNumEntries as usize,
                    );
                    for row in rows {
                        let ip = std::net::Ipv4Addr::from(row.dwAddr.to_ne_bytes());
                        if !is_rfc1918_private_ipv4(ip) {
                            continue;
                        }
                        let row_flags = row.wType as u32;
                        let mut if_row = MIB_IFROW {
                            dwIndex: row.dwIndex,
                            ..Default::default()
                        };
                        let (if_type, oper_up, interface_name) = if GetIfEntry(&mut if_row) == 0 {
                            if if_row.dwType == MIB_IF_TYPE_LOOPBACK {
                                continue;
                            }
                            let up = if_row.dwOperStatus == IF_OPER_STATUS_OPERATIONAL
                                || if_row.dwOperStatus == IF_OPER_STATUS_CONNECTED;
                            let end = if_row
                                .wszName
                                .iter()
                                .position(|&c| c == 0)
                                .unwrap_or(if_row.wszName.len());
                            let name = String::from_utf16_lossy(&if_row.wszName[..end])
                                .trim()
                                .to_string();
                            (if_row.dwType, up, name)
                        } else {
                            let up = (row_flags
                                & (MIB_IPADDR_DISCONNECTED
                                    | MIB_IPADDR_DELETED
                                    | MIB_IPADDR_TRANSIENT))
                                == 0;
                            (0, up, String::new())
                        };
                        let (has_default_gateway, description) = adapter_meta
                            .get(&row.dwIndex)
                            .cloned()
                            .unwrap_or((false, String::new()));
                        candidates.push(WindowsLanCandidate {
                            ip,
                            if_type,
                            oper_up,
                            ip_row_flags: row_flags,
                            has_default_gateway,
                            description,
                            interface_name,
                        });
                    }
                    break;
                }
                if rc != ERROR_INSUFFICIENT_BUFFER || table_bytes == 0 {
                    break;
                }
            }
        }
        return rank_windows_lan_ipv4_candidates(&candidates);
    }

    #[allow(unreachable_code)]
    Vec::new()
}

pub fn build_lan_origins(port: u16) -> (Vec<String>, Option<String>) {
    let origins: Vec<String> = detect_lan_ipv4_addresses()
        .into_iter()
        .map(|ip| format!("http://{}:{}", ip, port))
        .collect();
    let primary = origins.first().cloned();
    (origins, primary)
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

async fn run_tailscale_command(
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
struct TailscaleDaemonProbe {
    installed: bool,
    bin: Option<PathBuf>,
    running: bool,
    dns_name: Option<String>,
    origin: Option<String>,
    status_error: Option<String>,
}

async fn probe_tailscale_daemon() -> TailscaleDaemonProbe {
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

async fn query_tailscale_serve_target(bin: &Path) -> Result<Https443ServeTarget, String> {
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
pub async fn disable_tailscale_serve_for_solo(state: &HostSharedState) {
    let (cfg_ts_enabled, cfg_port) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.solo_tailscale_enabled, cfg.solo_im_port)
    };
    let active_proc_port = state.solo_im.lock().unwrap().as_ref().map(|p| p.port);
    let tracked_port = *state.tailscale_served_port.lock().unwrap();
    if !cfg_ts_enabled && tracked_port.is_none() {
        return;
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
    if let Some(bin) = resolve_tailscale_bin() {
        if let Ok(Https443ServeTarget::LocalLoopbackPort(p)) =
            query_tailscale_serve_target(&bin).await
        {
            if owned_ports.contains(&p) {
                let _ = run_tailscale_command(&bin, &["serve", "--https=443", "off"]).await;
            }
        }
    }
    *state.tailscale_served_port.lock().unwrap() = None;
}

/// Inspect or reconcile Solo LAN + Tailscale HTTPS exposure and return `SoloNetworkStatus`.
pub async fn reconcile_or_inspect_solo_network(
    state: &HostSharedState,
    apply_changes: bool,
    previous_solo_port: Option<u16>,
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
        if tailscale_enabled {
            tailscale_error = probe.status_error.clone();
        }
        if !probe.installed {
            *state.tailscale_served_port.lock().unwrap() = None;
        }
    } else if let Some(ref bin) = probe.bin {
        match query_tailscale_serve_target(bin).await {
            Err(err) => {
                if tailscale_enabled {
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
                    if let Https443ServeTarget::LocalLoopbackPort(p) = target {
                        if owned_solo_ports.contains(&p) {
                            let _ =
                                run_tailscale_command(bin, &["serve", "--https=443", "off"]).await;
                        }
                    }
                    *state.tailscale_served_port.lock().unwrap() = None;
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
        .timeout(Duration::from_secs(8))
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

fn write_private_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Create directory {}: {e}", parent.display()))?;
    }
    let tmp = path.with_extension(format!("tmp-{}-{}", std::process::id(), random_hex_token(4)));
    if let Err(e) = fs::write(&tmp, bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Write {}: {e}", tmp.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    if let Err(e) = crate::file_io::rename_with_retry(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Rename {} to {}: {e}", tmp.display(), path.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Atomically synchronize `im_service.url` inside `connections/solo-local/config.yaml` when the loopback Solo IM port changes,
/// preserving `im_service.token` and every other configuration field verbatim.
pub fn sync_solo_connection_config_origin(
    config_path: &Path,
    runtime_origin: &str,
) -> Result<bool, String> {
    if !config_path.is_file() {
        return Ok(false);
    }
    let raw = fs::read_to_string(config_path)
        .map_err(|e| format!("Read {}: {e}", config_path.display()))?;
    let trimmed_all = raw.trim();
    if trimmed_all.is_empty() {
        return Ok(false);
    }

    if let Ok(mut json_val) = serde_json::from_str::<Value>(trimmed_all) {
        if json_val["im_service"]["url"].as_str() == Some(runtime_origin) {
            return Ok(false);
        }
        if let Some(im_obj) = json_val
            .get_mut("im_service")
            .and_then(|v| v.as_object_mut())
        {
            im_obj.insert("url".to_string(), json!(runtime_origin));
            let mut out = serde_json::to_vec_pretty(&json_val).map_err(|e| e.to_string())?;
            out.push(b'\n');
            write_private_bytes(config_path, &out)?;
            return Ok(true);
        }
        return Ok(false);
    }

    let line_ending = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let trailing_newline = raw.ends_with('\n');
    let mut in_im_block = false;
    let mut child_indent: Option<usize> = None;
    let mut changed = false;
    let mut updated_lines: Vec<String> = Vec::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed == "---" || trimmed == "..." {
            updated_lines.push(line.to_string());
            continue;
        }
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent == 0 {
            if let Some(rest) = trimmed.strip_prefix("im_service:") {
                let rest_trim = rest.trim();
                if rest_trim.is_empty() || rest_trim.starts_with('#') {
                    in_im_block = true;
                    child_indent = None;
                    updated_lines.push(line.to_string());
                    continue;
                }
            }
            in_im_block = false;
            child_indent = None;
            updated_lines.push(line.to_string());
            continue;
        }
        if in_im_block {
            let expected = *child_indent.get_or_insert(indent);
            if indent == expected {
                if let Some(raw_val) = trimmed.strip_prefix("url:") {
                    let current = unquote_yaml_scalar(raw_val);
                    if current != runtime_origin {
                        let prefix = &line[..indent];
                        updated_lines.push(format!("{prefix}url: {runtime_origin}"));
                        changed = true;
                        continue;
                    }
                }
            }
        }
        updated_lines.push(line.to_string());
    }

    if !changed {
        return Ok(false);
    }
    let mut next_content = updated_lines.join(line_ending);
    if trailing_newline {
        next_content.push_str(line_ending);
    }
    write_private_bytes(config_path, next_content.as_bytes())?;
    Ok(true)
}

#[cfg(windows)]
fn query_windows_process_identity(pid: u32) -> Option<(u64, String)> {
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct FileTime {
        dw_low_date_time: u32,
        dw_high_date_time: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            dw_process_id: u32,
        ) -> *mut std::ffi::c_void;
        fn GetProcessTimes(
            h_process: *mut std::ffi::c_void,
            lp_creation_time: *mut FileTime,
            lp_exit_time: *mut FileTime,
            lp_kernel_time: *mut FileTime,
            lp_user_time: *mut FileTime,
        ) -> i32;
        fn QueryFullProcessImageNameW(
            h_process: *mut std::ffi::c_void,
            dw_flags: u32,
            lp_exe_name: *mut u16,
            lpdw_size: *mut u32,
        ) -> i32;
        fn CloseHandle(h_object: *mut std::ffi::c_void) -> i32;
    }

    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut creation = FileTime::default();
        let mut exit = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        let times_ok =
            GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user) != 0;

        let mut buf = vec![0u16; 1024];
        let mut size = buf.len() as u32;
        let image_ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size) != 0;
        let _ = CloseHandle(handle);

        if !times_ok || !image_ok || size == 0 {
            return None;
        }
        let creation_ticks =
            ((creation.dw_high_date_time as u64) << 32) | (creation.dw_low_date_time as u64);
        let image_path = String::from_utf16_lossy(&buf[..size as usize]);
        Some((creation_ticks, image_path))
    }
}

#[cfg(any(windows, test))]
fn normalize_windows_identity_path(raw: &str) -> String {
    crate::config::strip_windows_verbatim_prefix(raw.trim())
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

#[cfg(any(windows, test))]
fn is_windows_subpath(child_norm: &str, root_norm: &str) -> bool {
    !root_norm.is_empty()
        && (child_norm == root_norm
            || (child_norm.starts_with(root_norm)
                && child_norm.as_bytes().get(root_norm.len()) == Some(&b'/')))
}

#[cfg(any(windows, test))]
fn matches_windows_solo_im_identity(
    info: &PersistedSoloImPid,
    desktop_home: &Path,
    actual_creation_ticks: u64,
    actual_image_path: &str,
) -> bool {
    // 100-nanosecond ticks between 1601-01-01T00:00:00Z and 1970-01-01T00:00:00Z.
    const WINDOWS_TO_UNIX_EPOCH_TICKS: u64 = 116_444_736_000_000_000;

    let actual_norm = normalize_windows_identity_path(actual_image_path);
    if actual_norm != "node.exe" && !actual_norm.ends_with("/node.exe") {
        return false;
    }

    if let Some(expected_ticks) = info.process_start {
        if actual_creation_ticks != expected_ticks {
            return false;
        }
        if let Some(ref expected_image) = info.process_image {
            let expected_norm = normalize_windows_identity_path(expected_image);
            if !expected_norm.is_empty() && actual_norm != expected_norm {
                return false;
            }
        }
        return true;
    }

    // Legacy `.solo-im.pid` fallback (written before `process_start` was persisted): require
    // creation timestamp within +/-5s of `started_at` AND a `node.exe` binary inside Crewden's
    // managed desktop runtime/version directory.
    if info.started_at == 0 {
        return false;
    }
    let Some(created_unix_secs) = actual_creation_ticks
        .checked_sub(WINDOWS_TO_UNIX_EPOCH_TICKS)
        .map(|ticks| ticks / 10_000_000)
    else {
        return false;
    };
    if created_unix_secs < info.started_at.saturating_sub(5)
        || created_unix_secs > info.started_at.saturating_add(5)
    {
        return false;
    }
    let home_norm = normalize_windows_identity_path(&desktop_home.to_string_lossy());
    if is_windows_subpath(&actual_norm, &home_norm) {
        return true;
    }
    let entry_norm = normalize_windows_identity_path(&info.entry_path);
    if let Some(bundle_root) = entry_norm.strip_suffix("/apps/im-server/lib/main.js") {
        if is_windows_subpath(&actual_norm, bundle_root) {
            return true;
        }
    }
    false
}

fn verify_solo_im_process_identity(info: &PersistedSoloImPid, paths: &DesktopPaths) -> bool {
    let pid = info.pid;
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    #[cfg(unix)]
    {
        let _ = paths;
        let entry_path = info.entry_path.as_str();
        let Ok(out) = Command::new("/bin/ps")
            .args(["-p", &pid.to_string(), "-o", "command="])
            .output()
        else {
            return false;
        };
        if !out.status.success() {
            return false;
        }
        let cmdline = String::from_utf8_lossy(&out.stdout);
        cmdline.contains("im-server") || (!entry_path.is_empty() && cmdline.contains(entry_path))
    }
    #[cfg(windows)]
    {
        let Some((creation_ticks, image_path)) = query_windows_process_identity(pid) else {
            return false;
        };
        matches_windows_solo_im_identity(info, &paths.desktop_home, creation_ticks, &image_path)
    }
}

fn terminate_os_pid_bounded(pid: u32, grace: Duration) {
    #[cfg(unix)]
    {
        if let Ok(c_pid) = std::os::raw::c_int::try_from(pid) {
            unsafe {
                let _ = libc::kill(c_pid, libc::SIGTERM);
            }
            let deadline = Instant::now() + grace;
            while Instant::now() < deadline {
                if !crate::is_os_pid_alive(pid) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            unsafe {
                let _ = libc::kill(c_pid, libc::SIGKILL);
            }
        }
    }
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill.exe");
        configure_hidden_command(&mut cmd);
        let _ = cmd.args(["/PID", &pid.to_string(), "/T", "/F"]).output();
        let deadline = Instant::now() + grace;
        while Instant::now() < deadline && crate::is_os_pid_alive(pid) {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

/// Inspect `<nano_install_root>/solo-im/.solo-im.pid`, verify PID liveness and `im-server` command identity,
/// terminate any leftover Solo IM process from a prior crash, and clean up the PID marker.
pub fn reap_persisted_solo_im(paths: &DesktopPaths) {
    let pid_path = paths.solo_im_pid_path();
    let Ok(raw) = fs::read_to_string(&pid_path) else {
        return;
    };
    if let Ok(info) = serde_json::from_str::<PersistedSoloImPid>(&raw) {
        if crate::is_os_pid_alive(info.pid) && verify_solo_im_process_identity(&info, paths) {
            append_host_log(
                Some(paths),
                "INFO",
                &format!(
                    "Reaping stale Solo IM process pid={} port={}",
                    info.pid, info.port
                ),
            );
            terminate_os_pid_bounded(info.pid, Duration::from_secs(5));
        }
        if let Ok(cfg_raw) = fs::read_to_string(paths.host_config_path()) {
            if let Ok(cfg) = serde_json::from_str::<crate::config::PersistedHostConfig>(&cfg_raw) {
                if cfg.solo_tailscale_enabled {
                    if let Some(bin) = resolve_tailscale_bin() {
                        let mut cmd = Command::new(&bin);
                        configure_hidden_command(&mut cmd);
                        if let Ok(out) = cmd.args(["serve", "status", "--json"]).output() {
                            if out.status.success() {
                                if let Ok(v) = serde_json::from_slice::<Value>(&out.stdout) {
                                    if let Https443ServeTarget::LocalLoopbackPort(p) =
                                        parse_tailscale_serve_https_443(&v)
                                    {
                                        if p == info.port || p == cfg.solo_im_port {
                                            let mut off_cmd = Command::new(&bin);
                                            configure_hidden_command(&mut off_cmd);
                                            let _ = off_cmd
                                                .args(["serve", "--https=443", "off"])
                                                .output();
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    let _ = fs::remove_file(&pid_path);
}

fn stop_managed_solo_im_blocking(mut proc: ManagedSoloImProcess, paths: &DesktopPaths) {
    // Drop piped stdin first so `IM_SOLO_WATCH_STDIN_EOF=1` initiates clean Fastify + SQLite close immediately.
    let had_stdin_guard = proc.stdin_guard.take().is_some();
    #[cfg(unix)]
    {
        let _ = had_stdin_guard;
        if let Ok(c_pid) = std::os::raw::c_int::try_from(proc.pid) {
            unsafe {
                let _ = libc::kill(c_pid, libc::SIGTERM);
            }
        }
    }
    #[cfg(windows)]
    if !had_stdin_guard {
        let _ = proc.child.kill();
    }
    let deadline = crate::quit::started().map(|t| t + Duration::from_millis(9200))
        .unwrap_or_else(|| Instant::now() + Duration::from_secs(5));
    loop {
        match proc.child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(40));
            }
            _ => {
                let _ = proc.child.kill();
                let _ = proc.child.wait();
                break;
            }
        }
    }
    #[cfg(windows)]
    drop(proc.job_handle.take());
    let _ = fs::remove_file(paths.solo_im_pid_path());
}

/// Gracefully stop the currently supervised Solo IM child process (if any) and clean `.solo-im.pid`.
pub async fn stop_active_solo_im(state: &HostSharedState) {
    let disconnect_solo_ws = state
        .session_tx
        .borrow()
        .as_ref()
        .is_some_and(|s| s.storage_key == SOLO_STORAGE_KEY);
    if disconnect_solo_ws {
        state.set_notification_session(None);
    }
    let active = state.solo_im.lock().unwrap().take();
    let paths = state.paths.clone();
    let _ = tokio::task::spawn_blocking(move || {
        if let Some(proc) = active {
            stop_managed_solo_im_blocking(proc, &paths);
        } else {
            reap_persisted_solo_im(&paths);
        }
    })
    .await;
}

fn pick_solo_im_port(
    preferred: u16,
    skip_ports: &[u16],
    bind_all_interfaces: bool,
) -> Result<u16, String> {
    let bind_host = if bind_all_interfaces {
        "0.0.0.0"
    } else {
        "127.0.0.1"
    };
    let first = if preferred >= 1024 {
        preferred
    } else {
        DEFAULT_SOLO_IM_PORT
    };
    let mut candidates = vec![first];
    for p in 18011..=18099 {
        if p != first {
            candidates.push(p);
        }
    }
    candidates.push(0);

    for candidate in candidates {
        if candidate != 0 && skip_ports.contains(&candidate) {
            continue;
        }
        if let Ok(listener) = StdTcpListener::bind((bind_host, candidate)) {
            if let Ok(addr) = listener.local_addr() {
                return Ok(addr.port());
            }
        }
    }
    Err(format!(
        "无法在本机地址 {} 分配可用端口，请检查系统防火墙或本地端口限制。",
        bind_host
    ))
}

fn read_log_tail(path: &Path, max_lines: usize) -> String {
    let Some(raw) = crate::config::read_file_tail_utf8(path, 4096) else {
        return String::new();
    };
    let lines: Vec<&str> = raw.lines().filter(|l| !l.trim().is_empty()).collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join(" | ")
}

fn format_solo_fs_error(action: &str, path: &Path, err: &std::io::Error) -> String {
    let raw = format!("{action} ({}): {err}", path.display());
    match classify_seed_error(&raw) {
        SeedErrorKind::PermissionOrLocked => format!(
            "无法写入本机工作区数据目录（{}）：权限不足或目录只读（{}）。",
            path.display(),
            err
        ),
        SeedErrorKind::DiskFull => format!(
            "无法写入本机工作区数据目录（{}）：磁盘可用空间不足（{}）。",
            path.display(),
            err
        ),
        _ => format!("无法初始化本机工作区目录（{}）：{}", path.display(), err),
    }
}

fn is_generic_os_account_name(candidate: &str) -> bool {
    matches!(
        candidate.trim().to_ascii_lowercase().as_str(),
        ""
            | "root"
            | "daemon"
            | "nobody"
            | "guest"
            | "system"
            | "administrator"
            | "system administrator"
            | "defaultaccount"
            | "wdagutilityaccount"
            | "本机用户"
            | "local user"
    )
}

/// Best-effort read of the signed-in OS user's human-friendly display name (macOS Full Name or OS username)
/// so the local personal workspace greets the user by their real name rather than a synthetic placeholder.
pub(crate) fn detect_os_user_display_name() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = Command::new("/usr/bin/id").arg("-F").output() {
            if output.status.success() {
                if let Ok(full_name) = String::from_utf8(output.stdout) {
                    let trimmed = full_name.trim();
                    if !is_generic_os_account_name(trimmed) {
                        return Some(trimmed.chars().take(80).collect());
                    }
                }
            }
        }
    }
    for key in ["USER", "USERNAME", "LOGNAME"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !is_generic_os_account_name(trimmed) {
                return Some(trimmed.chars().take(80).collect());
            }
        }
    }
    None
}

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
        .timeout(Duration::from_secs(10))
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

const DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS: u64 = 180;
const DEFAULT_SOLO_NODE_READY_TIMEOUT_SECS: u64 = 60;
const MIN_SOLO_STARTUP_TIMEOUT_SECS: u64 = 1;
const MAX_SOLO_STARTUP_TIMEOUT_SECS: u64 = 600;

fn parse_solo_startup_timeout(raw: Option<&str>, default_secs: u64) -> Duration {
    let secs = raw
        .and_then(|value| value.trim().parse::<u64>().ok())
        .map(|value| value.clamp(MIN_SOLO_STARTUP_TIMEOUT_SECS, MAX_SOLO_STARTUP_TIMEOUT_SECS))
        .unwrap_or(default_secs);
    Duration::from_secs(secs)
}

/// Resolve the Solo IM startup readiness hard cap (default 180s, overridable via `CREWDEN_SOLO_IM_HEALTH_TIMEOUT_SECS`).
pub fn solo_im_health_timeout() -> Duration {
    let raw = std::env::var("CREWDEN_SOLO_IM_HEALTH_TIMEOUT_SECS").ok();
    parse_solo_startup_timeout(raw.as_deref(), DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS)
}

fn solo_node_ready_timeout() -> Duration {
    let raw = std::env::var("CREWDEN_SOLO_NODE_READY_TIMEOUT_SECS").ok();
    parse_solo_startup_timeout(raw.as_deref(), DEFAULT_SOLO_NODE_READY_TIMEOUT_SECS)
}

/// Keep fast-machine health checks snappy while avoiding socket/CPU thrash during slow cold boots.
fn solo_health_poll_interval(elapsed: Duration) -> Duration {
    if elapsed < Duration::from_secs(2) {
        Duration::from_millis(80)
    } else {
        Duration::from_millis(250)
    }
}

fn solo_node_ready_poll_interval(elapsed: Duration) -> Duration {
    if elapsed < Duration::from_secs(2) {
        Duration::from_millis(150)
    } else {
        Duration::from_millis(300)
    }
}

fn is_cancelled(rx: Option<&watch::Receiver<bool>>) -> bool {
    crate::quit::started().is_some() || rx.is_some_and(|r| *r.borrow())
}

/// Spawn (or gracefully restart) the managed `apps/im-server` Solo IM child process with the
/// configured `--host` (`127.0.0.1` vs `0.0.0.0` + `IM_SOLO_ALLOW_LAN=1`), wait for `/health`,
/// sync `connections/solo-local/config.yaml`, and re-bootstrap the `"solo://local"` session.
pub async fn start_and_rebootstrap_solo_im_process(
    state: &Arc<HostSharedState>,
    bundle: &ActiveBundlePaths,
    cancel_rx: Option<watch::Receiver<bool>>,
) -> Result<(Value, u16), SoloStartFailure> {
    start_and_rebootstrap_solo_im_process_with_timeout(
        state,
        bundle,
        cancel_rx,
        solo_im_health_timeout(),
    )
    .await
}

async fn start_and_rebootstrap_solo_im_process_with_timeout(
    state: &Arc<HostSharedState>,
    bundle: &ActiveBundlePaths,
    mut cancel_rx: Option<watch::Receiver<bool>>,
    health_timeout: Duration,
) -> Result<(Value, u16), SoloStartFailure> {
    if is_cancelled(cancel_rx.as_ref()) {
        return Err(SoloStartFailure::Cancelled);
    }
    let im_entry = bundle.version_root.join("apps/im-server/lib/main.js");
    if !im_entry.is_file() {
        return Err(SoloStartFailure::Error(format!(
            "当前运行包缺少本机工作区服务组件（{}），请重新安装官方完整安装包或连接团队服务器。",
            im_entry.display()
        )));
    }

    // Ensure Solo IM data directories and log file are writable before spawning child process.
    if !is_cancelled(cancel_rx.as_ref()) {
        state.set_solo_startup_phase(SoloStartupPhase::PreparingRuntime);
    }
    let solo_dir = state.paths.solo_im_data_dir();
    let uploads_dir = state.paths.solo_im_uploads_dir();
    fs::create_dir_all(&solo_dir)
        .map_err(|e| SoloStartFailure::Error(format_solo_fs_error("创建目录", &solo_dir, &e)))?;
    fs::create_dir_all(&uploads_dir)
        .map_err(|e| SoloStartFailure::Error(format_solo_fs_error("创建上传目录", &uploads_dir, &e)))?;
    let log_path = state.paths.solo_im_log_path();
    let probe_file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| SoloStartFailure::Error(format_solo_fs_error("打开日志文件", &log_path, &e)))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&log_path, fs::Permissions::from_mode(0o600));
    }
    drop(probe_file);

    // Stop any previous active Solo IM or stale `.solo-im.pid` before probing ports.
    stop_active_solo_im(state).await;
    crate::config::rotate_log_if_needed(&log_path, crate::config::MAX_LOG_BYTES);

    let (preferred_port, lan_enabled) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.solo_im_port, cfg.solo_lan_enabled)
    };
    let bind_host = if lan_enabled { "0.0.0.0" } else { "127.0.0.1" };
    let mut tried_ports: Vec<u16> = Vec::new();
    let mut started_proc: Option<ManagedSoloImProcess> = None;
    let mut last_err = String::new();

    for attempt in 0..3 {
        if is_cancelled(cancel_rx.as_ref()) {
            return Err(SoloStartFailure::Cancelled);
        }
        if !is_cancelled(cancel_rx.as_ref()) {
            state.set_solo_startup_phase(SoloStartupPhase::LaunchingIm);
        }
        let port = pick_solo_im_port(
            if attempt == 0 { preferred_port } else { 0 },
            &tried_ports,
            lan_enabled,
        )
        .map_err(SoloStartFailure::Error)?;
        tried_ports.push(port);
        let runtime_origin = format!("http://127.0.0.1:{}", port);
        let bootstrap_secret = random_hex_token(32);

        let stdout_log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|e| SoloStartFailure::Error(format_solo_fs_error("打开日志文件", &log_path, &e)))?;
        let stderr_log = stdout_log
            .try_clone()
            .map_err(|e| SoloStartFailure::Error(format!("复制日志句柄失败：{e}")))?;

        let fallback_env =
            std::env::var("IM_OFFICIAL_RELEASE_FALLBACK").unwrap_or_else(|_| "1".to_string());
        let entry_str = im_entry.to_string_lossy().to_string();
        let mut cmd = Command::new(&bundle.node_bin);
        configure_hidden_command(&mut cmd);
        cmd.arg(&im_entry)
            .args(["serve", "--host", bind_host, "--port", &port.to_string()])
            .env("IM_SOLO_MODE", "1")
            .env("IM_SOLO_BOOTSTRAP_SECRET", &bootstrap_secret)
            .env("IM_SOLO_WATCH_STDIN_EOF", "1")
            .env("IM_DB_PATH", state.paths.solo_im_db_path())
            .env("IM_UPLOAD_DIR", &uploads_dir)
            .env("IM_PUBLIC_URL", &runtime_origin)
            .env("IM_FRONTEND_DIST_DIR", &bundle.ui_frontend)
            .env("IM_TRAJECTORY_DIST_DIR", &bundle.ui_trajectory)
            .env("IM_OFFICIAL_RELEASE_FALLBACK", fallback_env)
            .env("CREWDEN_DESKTOP_HOME", &state.paths.desktop_home)
            .env("NANO_INSTALL_ROOT", &state.paths.nano_install_root)
            .env_remove("IM_PUBLIC_MODE")
            .env_remove("IM_HOST")
            .stdin(Stdio::piped())
            .stdout(Stdio::from(stdout_log))
            .stderr(Stdio::from(stderr_log));
        // A parent shell's reporting configuration must not leak into a distributed app.
        cmd.env_remove("IM_USAGE_RECEIVER_URL").env_remove("IM_USAGE_CHANNEL")
            .env_remove("IM_USAGE_ALLOW_PRIVATE_HTTP").env_remove("IM_USAGE_TOKEN")
            .env_remove("IM_USAGE_ACCEPT_TOKEN");
        if let Some((receiver, channel, private_http, token)) = &state.usage.distribution {
            cmd.env("IM_USAGE_RECEIVER_URL", receiver).env("IM_USAGE_CHANNEL", channel).env("IM_USAGE_TOKEN", token)
                .env("IM_USAGE_ALLOW_PRIVATE_HTTP", if *private_http { "1" } else { "0" });
        }
        if lan_enabled {
            cmd.env("IM_SOLO_ALLOW_LAN", "1");
        } else {
            cmd.env_remove("IM_SOLO_ALLOW_LAN");
        }
        state.network_proxy.apply_child_env(&mut cmd, None);

        if is_cancelled(cancel_rx.as_ref()) { return Err(SoloStartFailure::Cancelled); }
        let mut child = cmd.spawn().map_err(|e| {
            SoloStartFailure::Error(format!(
                "无法启动本机工作区服务进程（{}）：{}",
                bundle.node_bin.display(),
                e
            ))
        })?;
        let pid = child.id();
        let stdin_guard = child.stdin.take();
        #[cfg(windows)]
        let job_handle = attach_kill_on_close_job(&child);
        #[cfg(windows)]
        let (process_start, process_image) = query_windows_process_identity(pid)
            .map(|(ticks, img)| (Some(ticks), Some(img)))
            .unwrap_or((None, None));
        #[cfg(not(windows))]
        let (process_start, process_image): (Option<u64>, Option<String>) = (None, None);

        write_private_json(
            &state.paths.solo_im_pid_path(),
            &PersistedSoloImPid {
                pid,
                port,
                entry_path: entry_str.clone(),
                started_at: now_secs(),
                command_hint: "im-server".to_string(),
                process_start,
                process_image,
            },
        )
        .map_err(SoloStartFailure::Error)?;

        let mut proc = ManagedSoloImProcess {
            child,
            stdin_guard,
            pid,
            port,
            lan_enabled,
            runtime_origin: runtime_origin.clone(),
            bootstrap_secret,
            version_root: bundle.version_root.clone(),
            #[cfg(windows)]
            job_handle,
        };

        // Poll GET /health up to `health_timeout` (default 180s), racing against cancellation and early child exit.
        if !is_cancelled(cancel_rx.as_ref()) {
            state.set_solo_startup_phase(SoloStartupPhase::WaitingImReady);
        }
        let health_started = Instant::now();
        let health_deadline = health_started + health_timeout;
        let mut healthy = false;
        let mut addr_in_use = false;
        let check_early_exit = |child: &mut Child, log_path: &Path| -> Option<(bool, String)> {
            let exit_status = child.try_wait().ok().flatten()?;
            let tail = read_log_tail(log_path, 24);
            let in_use = tail.contains("EADDRINUSE")
                || tail.contains("address already in use")
                || (tail.contains("syscall: 'listen'") && tail.contains("errno:"));
            let err = if tail.is_empty() {
                format!("本机工作区服务进程提前退出（状态码 {}）。", exit_status)
            } else {
                format!("本机工作区服务启动失败：{}", tail)
            };
            Some((in_use, err))
        };
        while let Some(remaining) = health_deadline.checked_duration_since(Instant::now()) {
            if remaining.is_zero() {
                break;
            }
            if is_cancelled(cancel_rx.as_ref()) {
                let paths = state.paths.clone();
                let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
                return Err(SoloStartFailure::Cancelled);
            }
            if let Some((in_use, err)) = check_early_exit(&mut proc.child, &log_path) {
                addr_in_use = in_use;
                last_err = err;
                let _ = fs::remove_file(state.paths.solo_im_pid_path());
                break;
            }
            let probe_timeout = remaining.min(Duration::from_millis(1200));
            let health_fut = desktop_http::HEALTH
                .request(&state.http_client(), &runtime_origin)
                .timeout(probe_timeout)
                .send();
            let health_res = if let Some(ref mut rx) = cancel_rx {
                tokio::select! {
                    _ = rx.changed() => {
                        if *rx.borrow() {
                            let paths = state.paths.clone();
                            let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
                            return Err(SoloStartFailure::Cancelled);
                        }
                        None
                    }
                    r = health_fut => Some(r),
                }
            } else {
                Some(health_fut.await)
            };
            if let Some(Ok(resp)) = health_res {
                if resp.status().is_success() {
                    healthy = true;
                    break;
                }
            }
            if let Some((in_use, err)) = check_early_exit(&mut proc.child, &log_path) {
                addr_in_use = in_use;
                last_err = err;
                let _ = fs::remove_file(state.paths.solo_im_pid_path());
                break;
            }
            let Some(sleep_remaining) = health_deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            if sleep_remaining.is_zero() {
                break;
            }
            let poll_delay = solo_health_poll_interval(health_started.elapsed()).min(sleep_remaining);
            if let Some(ref mut rx) = cancel_rx {
                tokio::select! {
                    _ = rx.changed() => {
                        if *rx.borrow() {
                            let paths = state.paths.clone();
                            let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
                            return Err(SoloStartFailure::Cancelled);
                        }
                    }
                    _ = tokio::time::sleep(poll_delay) => {}
                }
            } else {
                tokio::time::sleep(poll_delay).await;
            }
        }

        if healthy {
            started_proc = Some(proc);
            break;
        }
        if proc.child.try_wait().ok().flatten().is_none() {
            let tail = read_log_tail(&log_path, 6);
            let timeout_secs = health_timeout.as_secs();
            last_err = if tail.is_empty() {
                format!("等待本机工作区服务就绪超时（{} 秒）。", timeout_secs)
            } else {
                format!("等待本机工作区服务就绪超时（{} 秒）：{}", timeout_secs, tail)
            };
            let paths = state.paths.clone();
            let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
        }
        if !addr_in_use {
            break;
        }
    }

    let Some(proc) = started_proc else {
        return Err(SoloStartFailure::Error(if last_err.is_empty() {
            "本机工作区服务未能启动。".to_string()
        } else {
            last_err
        }));
    };

    let active_port = proc.port;
    let runtime_origin = proc.runtime_origin.clone();
    let solo_config_path = state.paths.solo_connection_dir().join("config.yaml");
    if let Err(err) = sync_solo_connection_config_origin(&solo_config_path, &runtime_origin) {
        let paths = state.paths.clone();
        let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
        return Err(SoloStartFailure::Error(format!(
            "同步本机节点连接配置失败：{}",
            err
        )));
    }

    // Update host_config runtime loopback port & store ManagedSoloImProcess before running solo-bootstrap.
    // Always persist `solo_im_port` and update `solo://local` in `saved_workspaces`; only overwrite foreground `im_origin` when `cfg.is_solo()`.
    {
        let mut cfg = state.host_config.write().unwrap();
        let mut changed = cfg.solo_im_port != active_port;
        cfg.solo_im_port = active_port;
        if cfg.sync_solo_workspace_origin() {
            changed = true;
        }
        if cfg.is_solo() && cfg.im_origin != runtime_origin {
            cfg.im_origin = runtime_origin.clone();
            changed = true;
        }
        if changed {
            let _ = write_private_json(&state.paths.host_config_path(), &*cfg);
        }
    }
    {
        let mut slot = state.solo_im.lock().unwrap();
        if crate::quit::started().is_some() {
            drop(slot);
            stop_managed_solo_im_blocking(proc, &state.paths);
            return Err(SoloStartFailure::Cancelled);
        }
        *slot = Some(proc);
    }
    state.usage.sync_solo(state);

    // Bootstrap idempotent local personal account session under storage_key = "solo://local".
    let (session_view, _) = match rebootstrap_active_solo_session(state).await {
        Ok(pair) => pair,
        Err((_, detail)) => {
            stop_active_solo_im(state).await;
            return Err(SoloStartFailure::Error(format!(
                "本机团队账号初始化失败：{}",
                detail
            )));
        }
    };
    if is_cancelled(cancel_rx.as_ref()) {
        stop_active_solo_im(state).await;
        return Err(SoloStartFailure::Cancelled);
    }

    Ok((session_view, preferred_port))
}

/// Start Solo IM from `bundle`, wait for `/health`, bootstrap the `"solo://local"` session,
/// bind/start the local Solo Node (`connections/solo-local`) unless explicitly `user_stopped`,
/// and reconcile Tailscale `serve` + `PUT /im/v1/auth/solo-access-policy`.
pub async fn start_and_bootstrap_solo_for_bundle(
    state: &Arc<HostSharedState>,
    bundle: &ActiveBundlePaths,
    mut cancel_rx: Option<watch::Receiver<bool>>,
) -> Result<(), SoloStartFailure> {
    let (session_view, old_port) =
        start_and_rebootstrap_solo_im_process(state, bundle, cancel_rx.clone()).await?;
    let runtime_origin = state.active_solo_runtime_origin();

    let access_token = session_view["access_token"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let user_id = session_view["user"]["id"].as_str().unwrap_or("");
    let owner_id = session_view["user"]["owner_id"]
        .as_str()
        .unwrap_or(user_id)
        .to_string();

    // Respect `user_stopped == true` if the user previously stopped the local node manually.
    let user_stopped = fs::read_to_string(state.paths.solo_connection_dir().join(".desktop-active.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v["user_stopped"].as_bool())
        .unwrap_or(false);

    if !user_stopped {
        if !is_cancelled(cancel_rx.as_ref()) {
            state.set_solo_startup_phase(SoloStartupPhase::ConnectingNode);
        }
        let state_for_node = state.clone();
        let bundle_clone = bundle.clone();
        let origin_for_node = runtime_origin.clone();
        let connect_handle = tokio::task::spawn_blocking(move || -> Result<bool, String> {
            let lock = state_for_node.node_lifecycle_lock(SOLO_STORAGE_KEY);
            let _guard = lock.lock().unwrap();
            let active_meta = json!({
                "version": bundle_clone.version,
                "sha256": bundle_clone.sha256,
                "version_root": bundle_clone.version_root.to_string_lossy(),
                "ui_root": bundle_clone.version_root.join("ui").to_string_lossy(),
            });
            let out = run_local_admin_sync(
                &state_for_node.paths,
                &bundle_clone,
                &origin_for_node,
                LocalAdminCommand::Connect,
                Some(&owner_id),
                None,
                Some(&json!({
                    "access_token": access_token,
                    "confirm_transfer": true,
                    "active_metadata": active_meta,
                })),
                Some(SOLO_STORAGE_KEY),
            )?;
            if !out.ok {
                let detail = out.body["detail"]
                    .as_str()
                    .unwrap_or("本机助手节点自动连接失败");
                return Err(format!("本机节点启动失败：{}", detail));
            }
            let desired_autostart = out.body["autostart"].as_bool().unwrap_or(true);
            if !cfg!(test) || state_for_node.paths.is_isolated_autostart() {
                let _ = crate::host_server::register_login(&state_for_node, desired_autostart);
                state_for_node.ui_bridge.login_autostart_changed(
                    crate::autostart::get_desktop_login_autostart(&state_for_node.paths),
                );
            }
            Ok(out.body["ready"].as_bool() == Some(true))
        });

        tokio::pin!(connect_handle);
        let connect_outcome = if let Some(ref mut rx) = cancel_rx {
            tokio::select! {
                _ = rx.changed() => {
                    if *rx.borrow() {
                        crate::host_server::stop_solo_node_only(state).await;
                        stop_active_solo_im(state).await;
                        return Err(SoloStartFailure::Cancelled);
                    }
                    (&mut connect_handle).await.map_err(|e| e.to_string()).and_then(|r| r)
                }
                joined = &mut connect_handle => joined.map_err(|e| e.to_string()).and_then(|r| r),
            }
        } else {
            connect_handle.await.map_err(|e| e.to_string()).and_then(|r| r)
        };

        let already_ready = match connect_outcome {
            Ok(ready) => ready,
            Err(err) => {
                crate::host_server::stop_solo_node_only(state).await;
                stop_active_solo_im(state).await;
                return Err(SoloStartFailure::Error(err));
            }
        };

        // `manageGateway(..., 'ensure-started')` acknowledges process spawn immediately while DSH
        // boots and completes its WebSocket `node.register` handshake with Solo IM (~1-3s, longer on slow disks/AV).
        let gw_state_path = state.paths.solo_connection_dir().join(".gateway-state.json");
        if !(already_ready && !gw_state_path.exists()) {
            let node_ready_timeout = solo_node_ready_timeout();
            let node_ready_started = std::time::Instant::now();
            let deadline = node_ready_started + node_ready_timeout;
            let mut node_online = false;
            while let Some(remaining) = deadline.checked_duration_since(std::time::Instant::now()) {
                if remaining.is_zero() {
                    break;
                }
                if is_cancelled(cancel_rx.as_ref()) {
                    crate::host_server::stop_solo_node_only(state).await;
                    stop_active_solo_im(state).await;
                    return Err(SoloStartFailure::Cancelled);
                }
                if let Ok(raw) = fs::read_to_string(&gw_state_path) {
                    if let Ok(gw) = serde_json::from_str::<Value>(&raw) {
                        if gw["ready"].as_bool() == Some(true)
                            && gw["connected"].as_bool() == Some(true)
                        {
                            node_online = true;
                            break;
                        }
                    }
                }
                let poll_delay = solo_node_ready_poll_interval(node_ready_started.elapsed()).min(remaining);
                if let Some(ref mut rx) = cancel_rx {
                    tokio::select! {
                        _ = rx.changed() => {
                            if *rx.borrow() {
                                crate::host_server::stop_solo_node_only(state).await;
                                stop_active_solo_im(state).await;
                                return Err(SoloStartFailure::Cancelled);
                            }
                        }
                        _ = tokio::time::sleep(poll_delay) => {}
                    }
                } else {
                    tokio::time::sleep(poll_delay).await;
                }
            }
            if !node_online {
                crate::host_server::stop_solo_node_only(state).await;
                stop_active_solo_im(state).await;
                return Err(SoloStartFailure::Error(format!(
                    "本机节点未能在预期时间内就绪（{} 秒）。",
                    node_ready_timeout.as_secs()
                )));
            }
        }
    }

    let net_status = reconcile_or_inspect_solo_network(state, true, Some(old_port)).await;
    sync_solo_access_policy(state, &net_status).await;

    Ok(())
}

/// Idempotently connect `Solo Node` in the background when switching back to an already-running Solo IM
/// whose `connections/solo-local/.desktop-active.json` was not yet bound (e.g. switched away mid-initial-setup).
pub fn ensure_solo_node_connected_background(state: Arc<HostSharedState>) {
    tokio::spawn(async move {
        if !state.is_solo_process_running() {
            return;
        }
        let active_path = state.paths.solo_connection_dir().join(".desktop-active.json");
        if active_path.is_file() {
            return;
        }
        let Ok((session_view, _)) = rebootstrap_active_solo_session(&state).await else {
            return;
        };
        let access_token = session_view["access_token"]
            .as_str()
            .unwrap_or("")
            .to_string();
        let user_id = session_view["user"]["id"].as_str().unwrap_or("");
        let owner_id = session_view["user"]["owner_id"]
            .as_str()
            .unwrap_or(user_id)
            .to_string();
        if access_token.is_empty() || owner_id.is_empty() {
            return;
        }
        let Ok(bundle) = resolve_active_bundle(
            &state.paths,
            SOLO_STORAGE_KEY,
            state.dev_repo_root.as_deref(),
        ) else {
            return;
        };
        let runtime_origin = state.active_solo_runtime_origin();
        let state_for_node = state.clone();
        let connected = tokio::task::spawn_blocking(move || {
            let lock = state_for_node.node_lifecycle_lock(SOLO_STORAGE_KEY);
            let _guard = lock.lock().unwrap();
            if state_for_node
                .paths
                .solo_connection_dir()
                .join(".desktop-active.json")
                .is_file()
            {
                return true;
            }
            let active_meta = json!({
                "version": bundle.version,
                "sha256": bundle.sha256,
                "version_root": bundle.version_root.to_string_lossy(),
                "ui_root": bundle.version_root.join("ui").to_string_lossy(),
            });
            run_local_admin_sync(
                &state_for_node.paths,
                &bundle,
                &runtime_origin,
                LocalAdminCommand::Connect,
                Some(&owner_id),
                None,
                Some(&json!({
                    "access_token": access_token,
                    "confirm_transfer": true,
                    "active_metadata": active_meta,
                })),
                Some(SOLO_STORAGE_KEY),
            )
            .is_ok_and(|out| out.ok)
        })
        .await
        .unwrap_or(false);
        if connected {
            let net_status = reconcile_or_inspect_solo_network(&state, true, None).await;
            sync_solo_access_policy(&state, &net_status).await;
        }
    });
}

/// Asynchronously supervise Solo IM + Solo Node startup under `solo_transition_lock` (foreground or background keep-alive).
pub fn spawn_solo_workspace_startup(state: Arc<HostSharedState>) {
    let had_returning_solo_session = state.has_returning_solo_session();
    let (cancel_tx, cancel_rx) = watch::channel(false);
    if let Some(prev_cancel) = state.solo_start_cancel.lock().unwrap().replace(cancel_tx) {
        let _ = prev_cancel.send(true);
    }
    *state.solo_status.write().unwrap() = SoloStartupState::Starting;
    state.begin_solo_startup_progress(SoloStartupPhase::PreparingRuntime);
    let _ = crate::host_server::write_host_state_snapshot(&state);

    tokio::spawn(async move {
        let _guard = state.solo_transition_lock.lock().await;
        let solo_db_exists = state.paths.solo_im_db_path().is_file();
        if *cancel_rx.borrow()
            || !state
                .host_config
                .read()
                .unwrap()
                .should_keep_solo_running(solo_db_exists)
        {
            return;
        }
        *state.solo_status.write().unwrap() = SoloStartupState::Starting;
        state.begin_solo_startup_progress(SoloStartupPhase::PreparingRuntime);
        let _ = crate::host_server::write_host_state_snapshot(&state);
        let bundle = match resolve_active_bundle(
            &state.paths,
            SOLO_STORAGE_KEY,
            state.dev_repo_root.as_deref(),
        ) {
            Ok(b) => b,
            Err(err) => {
                if *cancel_rx.borrow() {
                    return;
                }
                append_host_log(
                    Some(&state.paths),
                    "ERROR",
                    &format!("Resolve active bundle for Solo failed: {}", err),
                );
                *state.solo_status.write().unwrap() = SoloStartupState::Failed(err);
                state.clear_solo_startup_progress();
                let _ = crate::host_server::write_host_state_snapshot(&state);
                state.ui_bridge.notify_host_context_updated();
                return;
            }
        };

        let mut outcome =
            start_and_bootstrap_solo_for_bundle(&state, &bundle, Some(cancel_rx.clone())).await;
        if !*cancel_rx.borrow()
            && matches!(outcome, Err(SoloStartFailure::Error(_)))
            && crate::updater::rollback_startup_promotion_if_needed(&state, SOLO_STORAGE_KEY)
        {
            if let Ok(restored_bundle) = resolve_active_bundle(
                &state.paths,
                SOLO_STORAGE_KEY,
                state.dev_repo_root.as_deref(),
            ) {
                outcome = start_and_bootstrap_solo_for_bundle(
                    &state,
                    &restored_bundle,
                    Some(cancel_rx.clone()),
                )
                .await;
            }
        }

        if *cancel_rx.borrow() {
            return;
        }

        match outcome {
            Ok(()) => {
                crate::updater::clear_startup_promotion_backup(&state, SOLO_STORAGE_KEY);
                *state.solo_status.write().unwrap() = SoloStartupState::Ready;
                state.clear_solo_startup_progress();
                let _ = crate::host_server::write_host_state_snapshot(&state);
                let foreground_is_solo = state.host_config.read().unwrap().is_solo();
                if foreground_is_solo {
                    let runtime_origin = state.active_solo_runtime_origin();
                    let daemon_session = state
                        .sessions
                        .read()
                        .unwrap()
                        .by_origin
                        .get(SOLO_STORAGE_KEY)
                        .cloned()
                        .map(|session| crate::notifications::ActiveDaemonSession {
                            storage_key: SOLO_STORAGE_KEY.to_string(),
                            im_origin: runtime_origin,
                            session,
                        });
                    state.set_notification_session(daemon_session);
                    state.ui_bridge.notify_host_context_updated();
                    // Returning Solo users are already browsing the live React SPA in `offline_cached`
                    // mode; skip hard webview reload so the SPA upgrades in-place without losing drafts.
                    if !had_returning_solo_session {
                        state.ui_bridge.reload_webview(None);
                    }
                } else {
                    state.ui_bridge.notify_host_context_updated();
                }
            }
            Err(SoloStartFailure::Cancelled) => {}
            Err(SoloStartFailure::Error(msg)) => {
                append_host_log(
                    Some(&state.paths),
                    "ERROR",
                    &format!("Solo workspace startup failed: {}", msg),
                );
                *state.solo_status.write().unwrap() = SoloStartupState::Failed(msg);
                state.clear_solo_startup_progress();
                let _ = crate::host_server::write_host_state_snapshot(&state);
                state.ui_bridge.notify_host_context_updated();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn syncs_solo_connection_config_yaml_port_without_touching_token_or_provider_urls() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg_path = tmp.path().join("config.yaml");
        let initial_yaml = "\
node:
  node_id: node_solo_1
  user_id: u_local1
im_service:
  url: http://127.0.0.1:18011
  token: secret-runtime-token-xyz
llm:
  default_model: deepseek-chat
  providers:
    - name: custom
      url: https://api.example.com/v1
gateway:
  autostart: true
";
        fs::write(&cfg_path, initial_yaml).unwrap();
        assert_eq!(
            read_im_service_url_from_config(initial_yaml).as_deref(),
            Some("http://127.0.0.1:18011")
        );

        // No-op when port matches
        assert!(!sync_solo_connection_config_origin(&cfg_path, "http://127.0.0.1:18011").unwrap());

        // Atomic update when active_solo_port changes to 18012
        assert!(sync_solo_connection_config_origin(&cfg_path, "http://127.0.0.1:18012").unwrap());
        let updated = fs::read_to_string(&cfg_path).unwrap();
        assert_eq!(
            read_im_service_url_from_config(&updated).as_deref(),
            Some("http://127.0.0.1:18012")
        );
        assert!(updated.contains("token: secret-runtime-token-xyz"), "{updated}");
        assert!(
            updated.contains("url: https://api.example.com/v1"),
            "Provider URL inside llm.providers must remain untouched:\n{updated}"
        );

        // JSON-formatted config.yaml is also supported atomically
        let json_cfg = tmp.path().join("json-config.yaml");
        fs::write(
            &json_cfg,
            serde_json::to_vec(&json!({
                "node": { "node_id": "n1", "user_id": "u1" },
                "im_service": { "url": "http://127.0.0.1:18011", "token": "tok-1" },
            }))
            .unwrap(),
        )
        .unwrap();
        assert!(sync_solo_connection_config_origin(&json_cfg, "http://127.0.0.1:18019").unwrap());
        let parsed: Value = serde_json::from_slice(&fs::read(&json_cfg).unwrap()).unwrap();
        assert_eq!(parsed["im_service"]["url"], "http://127.0.0.1:18019");
        assert_eq!(parsed["im_service"]["token"], "tok-1");
    }

    #[test]
    fn stale_solo_pid_reaper_ignores_unrelated_process_identity_and_cleans_marker() {
        let tmp = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
            isolated_root: Some(tmp.path().join("iso")),
            ..Default::default()
        })
        .unwrap();
        // Write current cargo test runner PID into `.solo-im.pid` — identity check MUST recognize
        // it is NOT an `im-server` process, never kill it, and remove `.solo-im.pid`.
        write_private_json(
            &paths.solo_im_pid_path(),
            &PersistedSoloImPid {
                pid: std::process::id(),
                port: 18011,
                entry_path: "/nonexistent/apps/im-server/lib/main.js".to_string(),
                started_at: 1,
                command_hint: "im-server".to_string(),
                process_start: None,
                process_image: None,
            },
        )
        .unwrap();
        assert!(paths.solo_im_pid_path().is_file());
        reap_persisted_solo_im(&paths);
        assert!(!paths.solo_im_pid_path().exists());
    }

    #[test]
    fn windows_solo_im_identity_rejects_recycled_pids_and_preserves_legacy_upgrade_fallback() {
        let desktop_home = Path::new(r"C:\Users\Alice\AppData\Local\CrewdenDesktop");
        let managed_node =
            r"C:\Users\Alice\AppData\Local\CrewdenDesktop\runtimes\abc123\node.exe";
        let foreign_node = r"C:\Program Files\nodejs\node.exe";
        let started_unix = 1_750_000_000u64;
        let exact_ticks = 116_444_736_000_000_000u64 + started_unix * 10_000_000 + 42;

        let modern = PersistedSoloImPid {
            pid: 4242,
            port: 18011,
            entry_path: r"C:\Users\Alice\AppData\Local\CrewdenDesktop\versions\v1\apps\im-server\lib\main.js".into(),
            started_at: started_unix,
            command_hint: "im-server".into(),
            process_start: Some(exact_ticks),
            process_image: Some(managed_node.into()),
        };

        assert!(matches_windows_solo_im_identity(
            &modern,
            desktop_home,
            exact_ticks,
            &format!(r"\\?\{managed_node}"),
        ));
        let cjk_home = Path::new(r"D:\软件\CrewdenDesktop");
        let cjk_node = r"D:\软件\CrewdenDesktop\runtimes\abc123\node.exe";
        let cjk_modern = PersistedSoloImPid {
            process_image: Some(cjk_node.into()),
            ..modern.clone()
        };
        assert!(matches_windows_solo_im_identity(
            &cjk_modern,
            cjk_home,
            exact_ticks,
            &format!(r"\\?\{cjk_node}"),
        ));
        // Recycled PID spawned 1ms later with the exact same managed node.exe binary must be rejected.
        assert!(!matches_windows_solo_im_identity(
            &modern,
            desktop_home,
            exact_ticks + 10_000,
            managed_node,
        ));
        // Recycled PID running an unrelated node.exe or non-node executable must be rejected.
        assert!(!matches_windows_solo_im_identity(
            &modern,
            desktop_home,
            exact_ticks,
            foreign_node,
        ));
        assert!(!matches_windows_solo_im_identity(
            &modern,
            desktop_home,
            exact_ticks,
            r"C:\Windows\System32\svchost.exe",
        ));

        // Legacy `.solo-im.pid` without `process_start` accepts managed node.exe within +/-5s,
        // but rejects foreign node.exe or recycled PIDs created later.
        let legacy: PersistedSoloImPid = serde_json::from_value(json!({
            "pid": 4242,
            "port": 18011,
            "entry_path": r"C:\Users\Alice\AppData\Local\CrewdenDesktop\versions\v1\apps\im-server\lib\main.js",
            "started_at": started_unix,
            "command_hint": "im-server"
        }))
        .unwrap();
        assert!(matches_windows_solo_im_identity(
            &legacy,
            desktop_home,
            exact_ticks + 20_000_000,
            managed_node,
        ));
        assert!(!matches_windows_solo_im_identity(
            &legacy,
            desktop_home,
            exact_ticks,
            foreign_node,
        ));
        assert!(!matches_windows_solo_im_identity(
            &legacy,
            desktop_home,
            exact_ticks + 300_000_000,
            managed_node,
        ));
    }

    #[test]
    fn windows_lan_candidates_exclude_gatewayless_virtual_switches_and_prioritize_physical_gateways()
    {
        use std::net::Ipv4Addr;

        let raw_c_str = [b'1' as i8, b'9' as i8, b'2' as i8, b'.' as i8, b'1' as i8, b'6' as i8, b'8' as i8, b'.' as i8, b'1' as i8, b'.' as i8, b'1' as i8, 0, b'x' as i8];
        assert_eq!(c_char_slice_to_string(&raw_c_str), "192.168.1.1");
        assert!(has_valid_ipv4_gateway_str("192.168.1.1"));
        assert!(!has_valid_ipv4_gateway_str("0.0.0.0"));
        assert!(!has_valid_ipv4_gateway_str(""));

        let wsl = WindowsLanCandidate {
            ip: Ipv4Addr::new(172, 24, 16, 1),
            if_type: 6,
            oper_up: true,
            ip_row_flags: 1,
            has_default_gateway: false,
            description: "Hyper-V Virtual Ethernet Adapter".into(),
            interface_name: "vEthernet (WSL (Hyper-V firewall))".into(),
        };
        let vbox = WindowsLanCandidate {
            ip: Ipv4Addr::new(192, 168, 56, 1),
            if_type: 6,
            oper_up: true,
            ip_row_flags: 1,
            has_default_gateway: false,
            description: "VirtualBox Host-Only Ethernet Adapter".into(),
            interface_name: "Ethernet 2".into(),
        };
        let wifi = WindowsLanCandidate {
            ip: Ipv4Addr::new(192, 168, 1, 42),
            if_type: 71,
            oper_up: true,
            ip_row_flags: 1,
            has_default_gateway: true,
            description: "Intel(R) Wi-Fi 6E AX211 160MHz".into(),
            interface_name: "Wi-Fi".into(),
        };
        let disconnected_eth = WindowsLanCandidate {
            ip: Ipv4Addr::new(10, 0, 0, 99),
            if_type: 6,
            oper_up: true,
            ip_row_flags: 8, // MIB_IPADDR_DISCONNECTED
            has_default_gateway: true,
            description: "Realtek PCIe GbE Family Controller".into(),
            interface_name: "Ethernet".into(),
        };

        assert_eq!(
            rank_windows_lan_ipv4_candidates(&[
                wsl.clone(),
                vbox.clone(),
                disconnected_eth,
                wifi.clone()
            ]),
            vec![Ipv4Addr::new(192, 168, 1, 42)]
        );

        // During a brief Wi-Fi drop, returning empty rather than latching onto WSL2 prevents
        // `lan.rs` from falsely disabling Solo LAN access with "内网地址已改变".
        let mut dropped_wifi = wifi;
        dropped_wifi.oper_up = false;
        assert_eq!(
            rank_windows_lan_ipv4_candidates(&[wsl, vbox, dropped_wifi]),
            Vec::<Ipv4Addr>::new()
        );

        // Hyper-V External Switch (or Hyper-V guest NIC) WITH a default gateway and offline
        // physical Ethernet LANs must both remain reachable.
        let hyperv_external = WindowsLanCandidate {
            ip: Ipv4Addr::new(192, 168, 10, 18),
            if_type: 6,
            oper_up: true,
            ip_row_flags: 1,
            has_default_gateway: true,
            description: "Hyper-V Virtual Ethernet Adapter #2".into(),
            interface_name: "vEthernet (External)".into(),
        };
        let airgapped_eth = WindowsLanCandidate {
            ip: Ipv4Addr::new(10, 10, 0, 5),
            if_type: 6,
            oper_up: true,
            ip_row_flags: 1,
            has_default_gateway: false,
            description: "Intel(R) Ethernet Connection".into(),
            interface_name: "Ethernet".into(),
        };
        assert_eq!(
            rank_windows_lan_ipv4_candidates(&[airgapped_eth, hyperv_external]),
            vec![
                Ipv4Addr::new(192, 168, 10, 18),
                Ipv4Addr::new(10, 10, 0, 5)
            ]
        );
    }

    #[test]
    fn write_private_bytes_cleans_up_temp_file_when_target_is_a_directory() {
        let dir = tempfile::tempdir().unwrap();
        let target_file = dir.path().join("config.yaml");
        write_private_bytes(&target_file, b"im_service:\n  url: http://127.0.0.1:18011\n")
            .unwrap();
        assert_eq!(
            fs::read_to_string(&target_file).unwrap(),
            "im_service:\n  url: http://127.0.0.1:18011\n"
        );

        let dir_collision = dir.path().join("occupied-dir");
        fs::create_dir_all(&dir_collision).unwrap();
        assert!(write_private_bytes(&dir_collision, b"invalid").is_err());

        let leaked_tmps: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains("tmp-"))
            .collect();
        assert!(
            leaked_tmps.is_empty(),
            "Expected zero leaked temp files after failed rename, found {leaked_tmps:?}"
        );
    }

    #[test]
    fn filters_rfc1918_lan_ips_reads_node_id_and_parses_tailscale_serve_status() {
        use std::net::Ipv4Addr;

        assert!(is_rfc1918_private_ipv4(Ipv4Addr::new(10, 0, 1, 25)));
        assert!(is_rfc1918_private_ipv4(Ipv4Addr::new(172, 16, 0, 1)));
        assert!(is_rfc1918_private_ipv4(Ipv4Addr::new(172, 31, 255, 254)));
        assert!(is_rfc1918_private_ipv4(Ipv4Addr::new(192, 168, 31, 88)));

        for non_lan in [
            Ipv4Addr::new(127, 0, 0, 1),
            Ipv4Addr::new(169, 254, 10, 20),
            Ipv4Addr::new(100, 64, 1, 2),
            Ipv4Addr::new(172, 15, 0, 1),
            Ipv4Addr::new(172, 32, 0, 1),
            Ipv4Addr::new(8, 8, 8, 8),
            Ipv4Addr::new(0, 0, 0, 0),
        ] {
            assert!(
                !is_rfc1918_private_ipv4(non_lan),
                "Non-RFC1918 IP {} must be excluded",
                non_lan
            );
        }

        let yaml_cfg = "node:\n  node_id: 'computer-host-01'\n  user_id: u1\nim_service:\n  url: http://127.0.0.1:18011\n";
        assert_eq!(
            read_node_id_from_config(yaml_cfg).as_deref(),
            Some("computer-host-01")
        );
        let json_cfg = r#"{"node":{"node_id":"computer-json-02","user_id":"u1"}}"#;
        assert_eq!(
            read_node_id_from_config(json_cfg).as_deref(),
            Some("computer-json-02")
        );

        assert_eq!(
            parse_tailscale_serve_https_443(&json!({})),
            Https443ServeTarget::Unconfigured
        );
        assert_eq!(
            parse_tailscale_serve_https_443(&json!({
                "TCP": { "443": { "HTTPS": true } },
                "Web": {
                    "macbook.tail1234.ts.net:443": {
                        "Handlers": {
                            "/": { "Proxy": "http://127.0.0.1:18011" }
                        }
                    }
                }
            })),
            Https443ServeTarget::LocalLoopbackPort(18011)
        );
        assert_eq!(
            parse_tailscale_serve_https_443(&json!({
                "TCP": { "443": { "HTTPS": true } },
                "Web": {
                    "macbook.tail1234.ts.net:443": {
                        "Handlers": {
                            "/": { "Proxy": "http://127.0.0.1:3000" }
                        }
                    }
                }
            })),
            Https443ServeTarget::LocalLoopbackPort(3000)
        );
        assert!(matches!(
            parse_tailscale_serve_https_443(&json!({
                "TCP": { "443": { "TCPForward": "127.0.0.1:5432" } }
            })),
            Https443ServeTarget::OtherTarget(_)
        ));
    }

    #[test]
    fn solo_startup_timeout_defaults_clamping_and_poll_backoff() {
        assert_eq!(
            parse_solo_startup_timeout(None, DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS),
            Duration::from_secs(180)
        );
        assert_eq!(
            parse_solo_startup_timeout(None, DEFAULT_SOLO_NODE_READY_TIMEOUT_SECS),
            Duration::from_secs(60)
        );
        assert_eq!(
            parse_solo_startup_timeout(Some(" 90 "), DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS),
            Duration::from_secs(90)
        );
        assert_eq!(
            parse_solo_startup_timeout(Some("0"), DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS),
            Duration::from_secs(MIN_SOLO_STARTUP_TIMEOUT_SECS)
        );
        assert_eq!(
            parse_solo_startup_timeout(Some("9999"), DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS),
            Duration::from_secs(MAX_SOLO_STARTUP_TIMEOUT_SECS)
        );
        assert_eq!(
            parse_solo_startup_timeout(Some("not-a-number"), DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS),
            Duration::from_secs(180)
        );
        assert_eq!(
            solo_health_poll_interval(Duration::from_millis(0)),
            Duration::from_millis(80)
        );
        assert_eq!(
            solo_health_poll_interval(Duration::from_millis(1999)),
            Duration::from_millis(80)
        );
        assert_eq!(
            solo_health_poll_interval(Duration::from_secs(2)),
            Duration::from_millis(250)
        );
        assert_eq!(
            solo_node_ready_poll_interval(Duration::from_millis(500)),
            Duration::from_millis(150)
        );
        assert_eq!(
            solo_node_ready_poll_interval(Duration::from_secs(3)),
            Duration::from_millis(300)
        );

        let mut progress = SoloStartupProgress::default();
        assert_eq!(progress.phase, None);
        assert_eq!(progress.elapsed_ms(), None);
        progress.set_phase(SoloStartupPhase::PreparingRuntime);
        assert_eq!(progress.phase.map(SoloStartupPhase::as_str), Some("preparing_runtime"));
        assert!(progress.elapsed_ms().is_some());
        progress.set_phase(SoloStartupPhase::LaunchingIm);
        assert_eq!(progress.phase.map(SoloStartupPhase::as_str), Some("launching_im"));
        progress.set_phase(SoloStartupPhase::WaitingImReady);
        assert_eq!(progress.phase.map(SoloStartupPhase::as_str), Some("waiting_im_ready"));
        progress.set_phase(SoloStartupPhase::ConnectingNode);
        assert_eq!(progress.phase.map(SoloStartupPhase::as_str), Some("connecting_node"));
        progress.clear();
        assert_eq!(progress.phase, None);
        assert_eq!(progress.elapsed_ms(), None);
    }

    #[tokio::test]
    async fn solo_im_startup_waits_for_slow_boot_fails_fast_on_crash_and_cleans_up_on_timeout() {
        use crate::config::{DesktopCliOptions, DesktopPaths};
        use crate::host_server::start_host_server_full;
        use crate::NoopUiBridge;

        let node_out = if cfg!(windows) {
            Command::new("where.exe").arg("node.exe").output().ok()
        } else {
            Command::new("which").arg("node").output().ok()
        };
        let Some(node_bin) = node_out
            .filter(|o| o.status.success())
            .and_then(|o| {
                String::from_utf8_lossy(&o.stdout)
                    .lines()
                    .map(str::trim)
                    .find(|line| !line.is_empty())
                    .map(PathBuf::from)
            })
            .filter(|p| p.is_file())
        else {
            return;
        };

        let tmp = tempfile::tempdir().unwrap();
        let fake_repo = tmp.path().join("fake-repo");
        fs::create_dir_all(fake_repo.join("apps/im-server/lib")).unwrap();
        fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
        fs::create_dir_all(fake_repo.join("ui/frontend")).unwrap();
        fs::create_dir_all(fake_repo.join("ui/trajectory")).unwrap();
        fs::write(fake_repo.join("apps/node/lib/cli.js"), "// stub\n").unwrap();

        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().join("iso")),
            ..Default::default()
        })
        .unwrap();
        let host = start_host_server_full(
            paths.clone(),
            Some("https://remote.example.test"),
            None,
            Some(fake_repo.clone()),
            None,
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        // Reserve an ephemeral loopback port so parallel Solo tests on default 18011 cannot collide.
        let free_port = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap().port()
        };
        host.state.host_config.write().unwrap().solo_im_port = free_port;

        let bundle = ActiveBundlePaths {
            version_root: fake_repo.clone(),
            node_bin,
            cli_js: fake_repo.join("apps/node/lib/cli.js"),
            ui_frontend: fake_repo.join("ui/frontend"),
            ui_trajectory: fake_repo.join("ui/trajectory"),
            version: "0.1.0-test".to_string(),
            sha256: None,
        };

        // 1. A hanging Solo IM (never listens) fails after a 1s budget, reports the dynamic timeout
        //    seconds, removes `.solo-im.pid`, and stops the real spawned child process.
        let im_entry = fake_repo.join("apps/im-server/lib/main.js");
        let spawned_pid_file = tmp.path().join("hanging-child.pid");
        fs::write(
            &im_entry,
            format!(
                r#"
const fs = require('node:fs');
fs.writeFileSync({pid_file:?}, String(process.pid));
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
setInterval(() => {{}}, 60000);
"#,
                pid_file = spawned_pid_file.to_string_lossy()
            ),
        )
        .unwrap();

        let err_short = start_and_rebootstrap_solo_im_process_with_timeout(
            &host.state,
            &bundle,
            None,
            Duration::from_secs(1),
        )
        .await
        .unwrap_err();
        match err_short {
            SoloStartFailure::Error(msg) => {
                assert!(
                    msg.contains("等待本机工作区服务就绪超时（1 秒）"),
                    "unexpected timeout error: {msg}"
                );
            }
            SoloStartFailure::Cancelled => panic!("unexpected cancellation"),
        }
        assert!(
            !paths.solo_im_pid_path().exists(),
            "timed-out Solo IM must clean up .solo-im.pid"
        );
        let pid_raw = fs::read_to_string(&spawned_pid_file)
            .expect("hanging Solo IM child should have recorded its PID before 1s timeout");
        let child_pid: u32 = pid_raw.trim().parse().expect("valid child pid");
        assert!(
            !crate::is_os_pid_alive(child_pid),
            "timed-out Solo IM child process {child_pid} must be terminated"
        );

        // 2. A slow-starting Solo IM (delays listening by 600ms) succeeds once the budget exceeds its boot delay.
        fs::write(
            &im_entry,
            r#"
const http = require('node:http');
const args = process.argv.slice(2);
const portIdx = args.indexOf('--port');
const port = Number(args[portIdx + 1]);
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
setTimeout(() => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/im/v1/auth/solo-bootstrap') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        access_token: 'tok-1',
        refresh_token: 'ref-1',
        user: {
          id: 'u1',
          username: 'owner',
          owner_id: 'u1',
          display_name: 'Owner',
          locale: 'zh-CN',
          default_entry_node_id: null,
          owned_node_ids: [],
          created_at: '2026-12-21T00:00:00Z',
          membership_status: 'active',
          team_role: 'owner',
          is_company_admin: false,
          personal_space_enabled: true,
          is_solo_owner: true
        }
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  srv.listen(port, '127.0.0.1');
}, 600);
"#,
        )
        .unwrap();

        let (session_view, _) = start_and_rebootstrap_solo_im_process_with_timeout(
            &host.state,
            &bundle,
            None,
            Duration::from_secs(8),
        )
        .await
        .expect("slow Solo IM should succeed with adequate timeout");
        assert_eq!(session_view["user"]["id"], json!("u1"));
        stop_active_solo_im(&host.state).await;

        // 3. An early-crashing child fails immediately without waiting for the 90s default timeout.
        fs::write(&im_entry, "process.exit(42);\n").unwrap();
        let crash_started = Instant::now();
        let err_crash = start_and_rebootstrap_solo_im_process_with_timeout(
            &host.state,
            &bundle,
            None,
            Duration::from_secs(DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS),
        )
        .await
        .unwrap_err();
        assert!(
            crash_started.elapsed() < Duration::from_secs(5),
            "early child exit should fail fast, took {:?}",
            crash_started.elapsed()
        );
        match err_crash {
            SoloStartFailure::Error(msg) => {
                assert!(
                    msg.contains("提前退出"),
                    "unexpected early-exit message: {msg}"
                );
            }
            SoloStartFailure::Cancelled => panic!("unexpected cancellation"),
        }
    }
}
