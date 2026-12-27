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
pub(super) struct WindowsLanCandidate {
    pub(super) ip: std::net::Ipv4Addr,
    pub(super) if_type: u32,
    pub(super) oper_up: bool,
    pub(super) ip_row_flags: u32,
    pub(super) has_default_gateway: bool,
    pub(super) description: String,
    pub(super) interface_name: String,
}

#[cfg(any(windows, test))]
pub(super) fn c_char_slice_to_string(buf: &[i8]) -> String {
    let bytes: Vec<u8> = buf
        .iter()
        .take_while(|&&ch| ch != 0)
        .map(|&ch| ch as u8)
        .collect();
    String::from_utf8_lossy(&bytes).trim().to_string()
}

#[cfg(any(windows, test))]
pub(super) fn has_valid_ipv4_gateway_str(raw: &str) -> bool {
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
pub(super) fn rank_windows_lan_ipv4_candidates(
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
